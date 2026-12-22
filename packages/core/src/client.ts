import {
  type Bridge,
  MAX_FRAME,
  type Notice,
  notice,
  type Query,
  type Request,
  type Response,
  type Result,
  response,
  results,
} from "./protocol";

// Adapted from T3 Code's connection supervisor. See third-party/T3-Code.txt.
export function retryDelayMs(failureCount: number, random: number): number {
  const ceiling = Math.min(8000, 250 * 2 ** (failureCount + 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

type Socket = Pick<WebSocket, "send" | "close" | "readyState" | "addEventListener">;
type Pending = {
  input: string;
  resolve: (value: Response) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class Connection implements Bridge {
  private readonly pending = new Map<string, Pending>();
  private readonly handlers = new Set<(event: Notice) => void>();
  private socket?: Socket;
  private stopped = false;
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;

  constructor(private open: () => Socket | Promise<Socket>) {
    this.connect();
  }

  listen(handler: (event: Notice) => void) {
    this.handlers.add(handler);
    handler({ type: "connection", online: this.socket?.readyState === 1 });
    return () => {
      this.handlers.delete(handler);
    };
  }
  private notify(event: Notice) {
    for (const handler of this.handlers) handler(event);
  }
  private retryLater() {
    if (this.stopped) return;
    this.notify({ type: "connection", online: false });
    this.retry = setTimeout(() => this.connect(), retryDelayMs(this.failures++, Math.random()));
  }
  private async connect() {
    if (this.stopped) return;
    let socket: Socket;
    try {
      const opened = this.open();
      socket = opened instanceof Promise ? await opened : opened;
    } catch {
      this.retryLater();
      return;
    }
    if (this.stopped) {
      socket.close();
      return;
    }
    this.socket = socket;
    const timeout = setTimeout(() => socket.close(), 8000);
    socket.addEventListener("open", () => {
      clearTimeout(timeout);
      if (this.stopped || this.socket !== socket) return;
      this.failures = 0;
      for (const item of this.pending.values()) socket.send(item.input);
      this.notify({ type: "connection", online: true });
    });
    socket.addEventListener("message", ({ data }) => {
      if (this.socket !== socket) return;
      try {
        if (typeof data !== "string" || data.length > MAX_FRAME) throw new Error();
        const value: unknown = JSON.parse(data);
        const update = notice.safeParse(value);
        if (update.success) {
          if (update.data.type !== "connection") this.notify(update.data);
          return;
        }
        const answer = response.parse(value);
        const item = this.pending.get(answer.requestId);
        if (!item) return;
        clearTimeout(item.timer);
        this.pending.delete(answer.requestId);
        item.resolve(answer);
      } catch {
        socket.close(4002, "Unexpected message");
      }
    });
    socket.addEventListener("error", () => socket.close());
    socket.addEventListener("close", () => {
      clearTimeout(timeout);
      if (this.stopped || this.socket !== socket) return;
      this.retryLater();
    });
  }
  async request(input: Request) {
    if (this.stopped || this.pending.size >= 64 || this.pending.has(input.requestId))
      throw new Error("Connection busy. Please retry.");
    const data = JSON.stringify(input);
    if (new TextEncoder().encode(data).length > MAX_FRAME) throw new Error("Request exceeds 16 MB.");
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(input.requestId);
        reject(new Error("Bookbind could not confirm the operation. Check your connection."));
      }, 25000);
      this.pending.set(input.requestId, { input: data, resolve, reject, timer });
      if (this.socket?.readyState === 1) this.socket.send(data);
    });
  }
  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.socket?.close();
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("Bookbind disconnected."));
    }
    this.pending.clear();
    this.handlers.clear();
  }
}

export async function call<Q extends Query>(bridge: Bridge, query: Q): Promise<Result<Q>> {
  const requestId = crypto.randomUUID();
  const result = await bridge.request({ requestId, query });
  if (result.requestId !== requestId) throw new Error("Unexpected server reply.");
  if (!result.ok) throw new Error(result.error);
  const data = results[query.method].safeParse(result.result);
  if (!data.success) throw new Error("Incompatible Bookbind server response.");
  return data.data as Result<Q>;
}
