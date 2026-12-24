import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { MAX_FRAME, type Response as Reply, request } from "@bookbind/core/protocol";
import type { Provider } from "./agents/types";
import { Rejected } from "./library";
import { Studio } from "./studio";

export interface ServerOptions {
  path: string;
  token: string;
  port?: number;
  browser?: boolean;
  assets?: string;
  provider?: Provider;
  localAdmin?: boolean;
}
function same(a: string, b: string) {
  const provided = Buffer.from(a);
  const expected = Buffer.from(b);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
export function serveStudio(options: ServerOptions) {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(options.token)) throw new Error("Invalid server credentials.");
  const ticket = randomBytes(32).toString("base64url");
  const browserKey = randomBytes(32);
  const challenges = new Map<string, number>();
  function verifyBrowser(header: string | null) {
    const [, nonce, proof] = /^bookbind\.([a-f0-9]{48})\.([a-f0-9]{64})$/.exec(header ?? "") ?? [];
    if (!nonce || !proof) return false;
    const expiry = challenges.get(nonce);
    challenges.delete(nonce);
    if (!expiry || expiry < Date.now()) return false;
    return same(proof, createHmac("sha256", browserKey).update(nonce).digest("hex"));
  }
  const joinPath = `/join/${ticket}`;
  let canJoin = options.browser === true;
  const clients = new Set<Bun.ServerWebSocket<{ pending: number }>>();
  const studio = new Studio(
    options.path,
    options.provider,
    (notice) => {
      const data = JSON.stringify(notice);
      for (const ws of clients) ws.send(data);
    },
    options.localAdmin === true,
  );
  const denied = () => new Response(null, { status: 403 });
  const server = Bun.serve<{ pending: number }>({
    port: options.port ?? 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: 1024,
    fetch(req, server) {
      const host = `127.0.0.1:${server.port}`;
      const { pathname, search } = new URL(req.url);
      if (req.headers.get("host") !== host || search) return denied();
      if (
        options.browser &&
        pathname === "/challenge" &&
        req.method === "POST" &&
        req.headers.get("origin") === `http://${host}`
      ) {
        const now = Date.now();
        for (const [key, expiry] of challenges) if (expiry < now) challenges.delete(key);
        if (canJoin || challenges.size >= 64) return denied();
        const nonce = randomBytes(24).toString("hex");
        challenges.set(nonce, now + 15000);
        return new Response(nonce, { headers: { "Cache-Control": "no-store" } });
      }
      if (req.method !== "GET") return denied();
      if (pathname === "/rpc") {
        const origin = req.headers.get("origin");
        const auth = req.headers.get("authorization") ?? "";
        const bearer = origin === null && same(auth, `Bearer ${options.token}`);
        const session =
          options.browser &&
          origin === `http://${host}` &&
          verifyBrowser(req.headers.get("sec-websocket-protocol"));
        if (!(bearer || session) || clients.size >= 16) return denied();
        if (server.upgrade(req, { data: { pending: 0 } })) return;
        return denied();
      }
      if (!options.browser) return denied();
      if (canJoin && same(pathname, joinPath)) {
        canJoin = false;
        return new Response(null, {
          status: 303,
          headers: {
            "Cache-Control": "no-store",
            Location: `/#${browserKey.toString("hex")}`,
            "Referrer-Policy": "no-referrer",
          },
        });
      }
      if (
        !options.assets ||
        !(pathname === "/" || /^\/assets\/[\w.-]+\.(?:js|css|woff2|svg|png)$/.test(pathname))
      )
        return denied();
      const asset = Bun.file(join(options.assets, pathname === "/" ? "index.html" : pathname));
      return new Response(asset, {
        headers: {
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store",
          "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src ws://${host}/rpc http://${host}/challenge; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
        },
      });
    },
    websocket: {
      maxPayloadLength: MAX_FRAME,
      backpressureLimit: MAX_FRAME * 2,
      closeOnBackpressureLimit: true,
      perMessageDeflate: false,
      idleTimeout: 90,
      sendPings: true,
      open(ws) {
        clients.add(ws);
      },
      close(ws) {
        clients.delete(ws);
      },
      async message(ws, data) {
        if (typeof data !== "string" || ws.data.pending >= 64) {
          ws.close(1008, "Invalid frame");
          return;
        }
        let decoded: unknown;
        try {
          decoded = JSON.parse(data);
        } catch {
          ws.close(1007, "Invalid JSON");
          return;
        }
        const parsed = request.safeParse(decoded);
        if (!parsed.success) {
          const key =
            typeof decoded === "object" && decoded && "requestId" in decoded
              ? decoded.requestId
              : undefined;
          if (typeof key === "string" && request.shape.requestId.safeParse(key).success) {
            ws.send(
              JSON.stringify({
                requestId: key,
                ok: false,
                error: "Invalid request. Check input size, format and required fields.",
              }),
            );
          } else ws.close(1008, "Invalid request");
          return;
        }
        ws.data.pending++;
        const { requestId, query } = parsed.data;
        try {
          const result = await studio.query(query, requestId);
          const reply = JSON.stringify({ requestId, ok: true, result } satisfies Reply);
          if (Buffer.byteLength(reply) > MAX_FRAME)
            throw new Rejected("This project exceeds the response limit. Use the local backup command.");
          ws.send(reply);
        } catch (e) {
          const error =
            e instanceof Rejected
              ? e.message
              : "Bookbind could not complete this operation. Check available space and try again.";
          ws.send(JSON.stringify({ requestId, ok: false, error } satisfies Reply));
        } finally {
          ws.data.pending--;
        }
      },
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    url,
    port: server.port,
    loginUrl: url + joinPath,
    close() {
      server.stop(true);
      studio.close();
    },
  };
}
