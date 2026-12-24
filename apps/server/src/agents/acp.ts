import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { addAbortListener } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { Rejected } from "../library";
import { inTemporaryDirectory, killProcessTree } from "./subprocess";
import type { Instructions, Progress } from "./types";

const groupGuard = `
  ( trap '' TERM; IFS= read -r ignored <&3; kill -KILL 0 ) </dev/null >/dev/null 2>&1 &
  exec 3<&-
  exec "$@"
`;

const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_CHARS = 512 * 1024;
const MAX_MESSAGE_ENTRIES = 64;
const MAX_PENDING_REQUESTS = 64;
const MAX_POOL_PER_KEY = 4;
const MAX_POOL_TOTAL = 8;
const POOL_IDLE_TTL_MS = 90_000;
const STREAM_PROGRESS_INTERVAL_MS = 450;

export type AcpModelChoice = {
  id: string;
  name: string;
};

export type AcpProbeResult = {
  agentName: string | null;
  agentVersion: string | null;
  authMethods: Array<{ id: string; name?: string }>;
  models: AcpModelChoice[];
  currentModelId: string | null;
  modelConfigOptionId: string | null;
  needsAuth: boolean;
  errorDetail: string | null;
};

export type AcpLaunchOptions = {
  binary: string;
  args: readonly string[];
  env: Record<string, string | undefined>;
  timeoutMs: number;
  signal?: AbortSignal;
};

type JsonRpcError = { code?: number; message?: string; data?: unknown };
type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcError;
};

class AcpRpcError extends Error {
  readonly code: number;
  constructor(message: string, code = -1) {
    super(message);
    this.code = code;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isAuthError(error: unknown): boolean {
  if (error instanceof AcpRpcError && error.code === -32000) return true;
  const text = error instanceof Error ? error.message : String(error);
  return /\b(?:unauthenticated|unauthorized|sign[\s-]?in|log[\s-]?in|authentication required|invalid credentials|missing token|expired token)\b/i.test(
    text,
  );
}

function extractModelsFromSession(result: unknown): {
  models: AcpModelChoice[];
  currentModelId: string | null;
  modelConfigOptionId: string | null;
} {
  const root = asRecord(result);
  if (!root) return { models: [], currentModelId: null, modelConfigOptionId: null };
  const models: AcpModelChoice[] = [];
  const seen = new Set<string>();
  const add = (id: unknown, name: unknown) => {
    if (typeof id !== "string" || !id.trim()) return;
    const slug = id.trim();
    if (seen.has(slug)) return;
    seen.add(slug);
    const label = typeof name === "string" && name.trim() ? name.trim() : slug;
    models.push({ id: slug, name: label.slice(0, 140) });
  };

  let currentModelId: string | null = null;
  let modelConfigOptionId: string | null = null;

  const modelState = asRecord(root.models);
  if (modelState) {
    if (typeof modelState.currentModelId === "string" && modelState.currentModelId.trim()) {
      currentModelId = modelState.currentModelId.trim();
    }
    if (Array.isArray(modelState.availableModels)) {
      for (const entry of modelState.availableModels) {
        const rec = asRecord(entry);
        if (rec) add(rec.modelId ?? rec.id, rec.name ?? rec.displayName ?? rec.modelId);
      }
    }
  }

  if (Array.isArray(root.configOptions)) {
    for (const opt of root.configOptions) {
      const rec = asRecord(opt);
      if (!rec) continue;
      const category = typeof rec.category === "string" ? rec.category.toLowerCase() : "";
      const id = typeof rec.id === "string" ? rec.id : "";
      if (category !== "model" && id.toLowerCase() !== "model") continue;
      if (id) modelConfigOptionId = id;
      if (typeof rec.currentValue === "string" && rec.currentValue.trim() && !currentModelId) {
        currentModelId = rec.currentValue.trim();
      }
      if (Array.isArray(rec.options)) {
        for (const item of rec.options) {
          const itemRec = asRecord(item);
          if (!itemRec) continue;
          if (Array.isArray(itemRec.options)) {
            for (const nested of itemRec.options) {
              const nestedRec = asRecord(nested);
              if (nestedRec) add(nestedRec.value, nestedRec.name ?? nestedRec.label ?? nestedRec.value);
            }
          } else {
            add(itemRec.value, itemRec.name ?? itemRec.label ?? itemRec.value);
          }
        }
      }
    }
  }

  if (currentModelId && models.length === 0) add(currentModelId, currentModelId);
  return { models, currentModelId, modelConfigOptionId };
}

function extractTextFromUpdate(
  params: unknown,
): { mode: "append" | "replace"; id: string; text: string } | null {
  const root = asRecord(params);
  const update = asRecord(root?.update) ?? root;
  if (!update) return null;
  const kind = update.sessionUpdate;
  if (kind === "agent_message_chunk") {
    const content = asRecord(update.content);
    if (content?.type === "text" && typeof content.text === "string") {
      const id = typeof update.messageId === "string" ? update.messageId : "";
      return { mode: "append", id, text: content.text };
    }
  }
  if (kind === "agent_message" && Array.isArray(update.content)) {
    const parts: string[] = [];
    for (const block of update.content) {
      const rec = asRecord(block);
      if (rec?.type === "text" && typeof rec.text === "string") parts.push(rec.text);
    }
    const id = typeof update.messageId === "string" ? update.messageId : "";
    return { mode: "replace", id, text: parts.join("") };
  }
  return null;
}

class AcpClient {
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private closed = false;
  private onNotification?: (method: string, params: unknown) => void;
  private readonly stdin: Writable;

  constructor(
    stdin: Writable,
    stdout: Readable,
    onNotification?: (method: string, params: unknown) => void,
  ) {
    this.stdin = stdin;
    this.onNotification = onNotification;
    let buffer = "";
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      if (this.closed) return;
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        if (Buffer.byteLength(raw, "utf8") > MAX_LINE_BYTES) {
          this.failAll(new Rejected("The ACP agent exceeded the protocol line limit."));
          return;
        }
        this.handleLine(raw);
      }
      if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) {
        this.failAll(new Rejected("The ACP agent exceeded the protocol line limit."));
      }
    });
    stdout.on("end", () => {
      if (buffer.trim()) this.handleLine(buffer);
      this.failAll(new AcpRpcError("The ACP agent closed its connection."));
    });
    stdout.on("error", (error) => {
      this.failAll(error instanceof Error ? error : new AcpRpcError("ACP stream failed."));
    });
  }

  private write(payload: Record<string, unknown>) {
    if (this.closed || this.stdin.destroyed) return;
    this.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
  }

  private handleLine(raw: string) {
    const line = raw.trim();
    if (!line?.startsWith("{")) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    // Response to one of our outgoing requests.
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      const numId = typeof msg.id === "number" ? msg.id : Number(msg.id);
      const entry = this.pending.get(numId);
      if (!entry) return;
      this.pending.delete(numId);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new AcpRpcError(
            msg.error.message?.trim() || "ACP request failed.",
            typeof msg.error.code === "number" ? msg.error.code : -1,
          ),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    // Incoming request from agent: enforce strict read-only / no-tools policy.
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      if (msg.method === "session/request_permission") {
        this.write({ id: msg.id, result: { outcome: { outcome: "cancelled" } } });
      } else {
        this.write({
          id: msg.id,
          error: { code: -32601, message: "Bookbind ACP client does not expose host tools." },
        });
      }
      return;
    }
    // Notification from agent.
    if (msg.method) {
      this.onNotification?.(msg.method, msg.params);
    }
  }

  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new AcpRpcError("ACP client is closed."));
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new AcpRpcError("Too many concurrent ACP requests."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AcpRpcError(`ACP ${method} timed out.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>) {
    this.write({ method, params });
  }

  setNotificationHandler(handler?: (method: string, params: unknown) => void) {
    this.onNotification = handler;
  }

  isClosed(): boolean {
    return this.closed;
  }

  failAll(error: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}

type PooledAcpWorker = {
  readonly key: string;
  readonly cwd: string;
  readonly child: ChildProcess;
  readonly client: AcpClient;
  readonly stop: () => void;
  readonly destroy: () => void;
  readonly exited: Promise<number | null>;
  busy: boolean;
  alive: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

const acpPool: PooledAcpWorker[] = [];
let poolExitHookRegistered = false;

function poolKeyFor(
  options: Pick<AcpLaunchOptions, "binary" | "args" | "env"> & { authMethodId?: string },
): string {
  const hash = createHash("sha256");
  hash.update(options.binary);
  hash.update("\0");
  hash.update(JSON.stringify(options.args));
  hash.update("\0");
  hash.update(options.authMethodId ?? "");
  hash.update("\0");
  const keys = Object.keys(options.env).sort();
  for (const key of keys) {
    const val = options.env[key];
    if (val !== undefined) {
      hash.update(key);
      hash.update("=");
      hash.update(val);
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

function removeFromPool(worker: PooledAcpWorker) {
  const idx = acpPool.indexOf(worker);
  if (idx >= 0) acpPool.splice(idx, 1);
}

function evictOverflowIdle(key: string) {
  const sameKeyIdle = acpPool.filter((w) => w.key === key && !w.busy);
  while (sameKeyIdle.length > MAX_POOL_PER_KEY) {
    const victim = sameKeyIdle.shift();
    if (victim) victim.destroy();
  }
  const allIdle = acpPool.filter((w) => !w.busy);
  while (acpPool.length > MAX_POOL_TOTAL && allIdle.length > 0) {
    const victim = allIdle.shift();
    if (victim) victim.destroy();
  }
}

/**
 * Terminates all warm pooled ACP subprocesses and cleans up their temporary working dirs.
 */
export function closeAcpPool(): void {
  const snapshot = [...acpPool];
  acpPool.length = 0;
  for (const worker of snapshot) {
    worker.destroy();
  }
}

/**
 * Returns the count of currently live warm ACP workers (for tests/diagnostics).
 */
export function acpPoolSize(): number {
  return acpPool.filter((w) => w.alive).length;
}

async function spawnPooledWorker(
  key: string,
  options: AcpLaunchOptions & { authMethodId?: string },
  signal: AbortSignal,
): Promise<PooledAcpWorker> {
  if (!poolExitHookRegistered) {
    poolExitHookRegistered = true;
    process.once("exit", () => closeAcpPool());
  }
  signal.throwIfAborted();
  const cwd = mkdtempSync(join(tmpdir(), "bookbind-acp-pool-"));
  const grouped = process.platform !== "win32";
  const child = spawn(
    grouped ? "/bin/sh" : options.binary,
    grouped ? ["-c", groupGuard, "bookbind", options.binary, ...options.args] : [...options.args],
    {
      cwd,
      env: options.env,
      detached: grouped,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore", grouped ? "pipe" : "ignore"],
    },
  );
  const control = child.stdio[3] as (Readable & Writable) | null;
  if (control) {
    control.on("error", () => {});
    control.resume();
  }
  let stopRequested = false;
  const stop = () => {
    if (stopRequested) return;
    stopRequested = true;
    if (control) control.end();
    else killProcessTree(child);
  };
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) {
    stop();
    rmSync(cwd, { recursive: true, force: true });
    throw new Rejected("Could not connect to the ACP agent stdio pipes.");
  }
  stdin.on("error", () => {});
  const client = new AcpClient(stdin, stdout);

  const worker: PooledAcpWorker = {
    key,
    cwd,
    child,
    client,
    stop,
    destroy: () => {
      if (worker.idleTimer) {
        clearTimeout(worker.idleTimer);
        worker.idleTimer = null;
      }
      worker.alive = false;
      worker.busy = false;
      removeFromPool(worker);
      client.setNotificationHandler(undefined);
      client.failAll(new AcpRpcError("ACP worker destroyed."));
      stop();
      stdin.destroy();
      stdout.destroy();
      control?.destroy();
      child.unref();
      rmSync(cwd, { recursive: true, force: true });
    },
    exited: new Promise<number | null>((resolve) => {
      child.once("error", () => {
        worker.alive = false;
        removeFromPool(worker);
        resolve(null);
      });
      child.once("exit", (code) => {
        worker.alive = false;
        removeFromPool(worker);
        resolve(code);
      });
    }),
    busy: true,
    alive: true,
    idleTimer: null,
  };

  try {
    const initRaw = await client.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "Bookbind", version: "0.1.0" },
      },
      Math.min(options.timeoutMs, 30_000),
    );
    signal.throwIfAborted();
    const init = asRecord(initRaw);
    if (
      options.authMethodId &&
      Array.isArray(init?.authMethods) &&
      init.authMethods.some((entry) => asRecord(entry)?.id === options.authMethodId)
    ) {
      await client.request("authenticate", { methodId: options.authMethodId }, 15_000);
    }
    signal.throwIfAborted();
    acpPool.push(worker);
    return worker;
  } catch (error) {
    worker.destroy();
    throw error;
  }
}

async function acquirePooledWorker(
  options: AcpLaunchOptions & { authMethodId?: string },
  signal: AbortSignal,
): Promise<{ worker: PooledAcpWorker; reused: boolean }> {
  const key = poolKeyFor(options);
  for (const candidate of acpPool) {
    if (candidate.key === key && !candidate.busy && candidate.alive && !candidate.client.isClosed()) {
      candidate.busy = true;
      if (candidate.idleTimer) {
        clearTimeout(candidate.idleTimer);
        candidate.idleTimer = null;
      }
      candidate.child.ref?.();
      return { worker: candidate, reused: true };
    }
  }
  const worker = await spawnPooledWorker(key, options, signal);
  return { worker, reused: false };
}

function releasePooledWorker(worker: PooledAcpWorker, healthy: boolean) {
  worker.client.setNotificationHandler(undefined);
  if (!healthy || !worker.alive || worker.client.isClosed()) {
    worker.destroy();
    return;
  }
  worker.busy = false;
  worker.child.unref();
  worker.idleTimer = setTimeout(() => {
    if (!worker.busy) worker.destroy();
  }, POOL_IDLE_TTL_MS);
  worker.idleTimer.unref?.();
  evictOverflowIdle(worker.key);
}

async function withAcpProcess<T>(
  options: AcpLaunchOptions,
  work: (client: AcpClient, cwd: string, signal: AbortSignal) => Promise<T>,
  onNotification?: (method: string, params: unknown) => void,
): Promise<T> {
  return inTemporaryDirectory("bookbind-acp-", async (cwd) => {
    const deadline = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
    signal.throwIfAborted();
    const grouped = process.platform !== "win32";
    const child = spawn(
      grouped ? "/bin/sh" : options.binary,
      grouped ? ["-c", groupGuard, "bookbind", options.binary, ...options.args] : [...options.args],
      {
        cwd,
        env: options.env,
        detached: grouped,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore", grouped ? "pipe" : "ignore"],
      },
    );
    const control = child.stdio[3] as (Readable & Writable) | null;
    const guardClosed = new Promise<void>((resolve) => {
      if (!control) return resolve();
      control.on("error", () => {});
      control.once("close", resolve);
      control.resume();
    });
    let stopRequested = false;
    const stop = () => {
      if (stopRequested) return;
      stopRequested = true;
      if (control) control.end();
      else killProcessTree(child);
    };
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    const stdin = child.stdin;
    const stdout = child.stdout;
    if (!stdin || !stdout) {
      stop();
      throw new Rejected("Could not connect to the ACP agent stdio pipes.");
    }
    stdin.on("error", () => {});
    const client = new AcpClient(stdin, stdout, onNotification);
    const timeout = setTimeout(
      () => deadline.abort(new Rejected("The ACP agent timed out.")),
      options.timeoutMs,
    );
    const aborted = Promise.withResolvers<never>();
    const subscription = addAbortListener(signal, () => {
      const reason = signal.reason instanceof Error ? signal.reason : new Rejected("Request canceled.");
      client.failAll(reason);
      aborted.reject(reason);
    });
    let shutdown: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([work(client, cwd, signal), aborted.promise]);
      signal.throwIfAborted();
      return result;
    } finally {
      clearTimeout(timeout);
      subscription[Symbol.dispose]();
      client.failAll(new AcpRpcError("ACP session closed."));
      stop();
      deadline.abort();
      stdin.destroy();
      stdout.destroy();
      try {
        await Promise.race([
          Promise.allSettled([exited, guardClosed]),
          new Promise<void>((resolve) => {
            shutdown = setTimeout(resolve, 1200);
          }),
        ]);
      } finally {
        clearTimeout(shutdown);
        control?.destroy();
        child.unref();
      }
    }
  });
}

export async function probeAcpAgent(
  options: AcpLaunchOptions & { authMethodId?: string },
): Promise<AcpProbeResult> {
  try {
    return await withAcpProcess(options, async (client, cwd) => {
      const initRaw = await client.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "Bookbind", version: "0.1.0" },
        },
        Math.min(options.timeoutMs, 20000),
      );
      const init = asRecord(initRaw);
      const agentInfo = asRecord(init?.agentInfo);
      const agentName = typeof agentInfo?.name === "string" ? agentInfo.name : null;
      const agentVersion = typeof agentInfo?.version === "string" ? agentInfo.version : null;
      const authMethods: Array<{ id: string; name?: string }> = [];
      if (Array.isArray(init?.authMethods)) {
        for (const item of init.authMethods) {
          const rec = asRecord(item);
          if (rec && typeof rec.id === "string" && rec.id.trim()) {
            authMethods.push({
              id: rec.id.trim(),
              ...(typeof rec.name === "string" ? { name: rec.name } : {}),
            });
          }
        }
      }

      const openSession = () =>
        client.request("session/new", { cwd, mcpServers: [] }, Math.min(options.timeoutMs, 20000));

      let sessionRaw: unknown;
      try {
        if (options.authMethodId && authMethods.some((m) => m.id === options.authMethodId)) {
          await client.request("authenticate", { methodId: options.authMethodId }, 15000);
        }
        sessionRaw = await openSession();
      } catch (error) {
        if (isAuthError(error)) {
          return {
            agentName,
            agentVersion,
            authMethods,
            models: [],
            currentModelId: null,
            modelConfigOptionId: null,
            needsAuth: true,
            errorDetail: error instanceof Error ? error.message : "Authentication required.",
          };
        }
        throw error;
      }

      const extracted = extractModelsFromSession(sessionRaw);
      return {
        agentName,
        agentVersion,
        authMethods,
        ...extracted,
        needsAuth: false,
        errorDetail: null,
      };
    });
  } catch (error) {
    return {
      agentName: null,
      agentVersion: null,
      authMethods: [],
      models: [],
      currentModelId: null,
      modelConfigOptionId: null,
      needsAuth: isAuthError(error),
      errorDetail: error instanceof Error ? error.message : "Could not connect to ACP agent.",
    };
  }
}

function stripTrailingCommas(jsonText: string): string {
  // Remove trailing commas immediately before } or ] outside strings.
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i] ?? "";
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let lookahead = i + 1;
      while (lookahead < jsonText.length && /\s/.test(jsonText[lookahead] ?? "")) lookahead++;
      const next = jsonText[lookahead];
      if (next === "}" || next === "]") continue;
    }
    out += ch;
  }
  return out;
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(candidate) as unknown };
  } catch {
    try {
      return { ok: true, value: JSON.parse(stripTrailingCommas(candidate)) as unknown };
    } catch {
      return { ok: false };
    }
  }
}

export function extractJsonAnswer(raw: string): unknown {
  const trimmed = raw.trim();
  const unfenced = trimmed.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
  const direct = tryParseJson(unfenced);
  if (direct.ok) return direct.value;

  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const sliced = tryParseJson(unfenced.slice(start, end + 1));
    if (sliced.ok) return sliced.value;
  }
  throw new Rejected("The ACP agent did not return valid JSON.");
}

function formatCharProgress(chars: number): string {
  if (chars >= 1000) return `${(chars / 1000).toFixed(1)}k chars`;
  return `${chars} chars`;
}

/**
 * Extracts a live, human-readable prose preview from a partial streaming JSON
 * buffer by reading the latest `"text"` (for manuscript writers) or `"reply"`
 * string field without executing or requiring complete JSON.
 */
export function extractStreamingProsePreview(buffer: string, maxChars = 900): string | undefined {
  // Prefer the last `"text"` field (handles both single-scene and multi-scene chapter arrays),
  // falling back to `"reply"` for specialist partners.
  const keys = ['"text"', '"reply"'] as const;
  let valueStart = -1;
  for (const key of keys) {
    const idx = buffer.lastIndexOf(key);
    if (idx < 0) continue;
    let cursor = idx + key.length;
    while (cursor < buffer.length && /\s/.test(buffer[cursor] ?? "")) cursor++;
    if (buffer[cursor] !== ":") continue;
    cursor++;
    while (cursor < buffer.length && /\s/.test(buffer[cursor] ?? "")) cursor++;
    if (buffer[cursor] !== '"') continue;
    valueStart = cursor + 1;
    break;
  }
  if (valueStart < 0) return undefined;

  let out = "";
  let escaped = false;
  for (let i = valueStart; i < buffer.length; i++) {
    const ch = buffer[i] ?? "";
    if (escaped) {
      escaped = false;
      if (ch === "n") out += "\n";
      else if (ch === "t") out += " ";
      else if (ch === '"' || ch === "\\" || ch === "/") out += ch;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') break;
    out += ch;
  }
  const trimmed = out.trim();
  if (trimmed.length < 16) return undefined;
  if (trimmed.length <= maxChars) return trimmed;
  return `…${trimmed.slice(trimmed.length - (maxChars - 1)).trimStart()}`;
}

export async function generateAcpText(
  options: AcpLaunchOptions & {
    modelId: string;
    prompt: Instructions;
    progress: Progress;
    authMethodId?: string;
    label: string;
  },
): Promise<unknown> {
  const deadline = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  signal.throwIfAborted();

  const timeout = setTimeout(
    () => deadline.abort(new Rejected("The ACP agent timed out.")),
    options.timeoutMs,
  );

  let worker: PooledAcpWorker | null = null;
  let healthy = false;
  const aborted = Promise.withResolvers<never>();
  const abortSub = addAbortListener(signal, () => {
    const reason = signal.reason instanceof Error ? signal.reason : new Rejected("Request canceled.");
    aborted.reject(reason);
  });

  try {
    options.progress(`Connecting to ${options.label}`);
    const acquired = await Promise.race([acquirePooledWorker(options, signal), aborted.promise]);
    worker = acquired.worker;
    const activeWorker = worker;
    signal.throwIfAborted();

    const messages = new Map<string, string>();
    let totalChars = 0;
    let activeSessionId: string | null = null;
    let lastProgressAt = 0;

    activeWorker.client.setNotificationHandler((method, params) => {
      if (method !== "session/update") return;
      const root = asRecord(params);
      const paramSessionId = typeof root?.sessionId === "string" ? root.sessionId : null;
      if (activeSessionId && paramSessionId && paramSessionId !== activeSessionId) return;
      const chunk = extractTextFromUpdate(params);
      if (!chunk) return;
      const key = chunk.id.slice(0, 128);
      if (!messages.has(key) && messages.size >= MAX_MESSAGE_ENTRIES) return;
      const previous = messages.get(key) ?? "";
      if (chunk.mode === "replace") {
        const available = Math.max(0, MAX_RESPONSE_CHARS - (totalChars - previous.length));
        const nextText = chunk.text.slice(0, available);
        totalChars = totalChars - previous.length + nextText.length;
        messages.set(key, nextText);
      } else {
        const remaining = Math.max(0, MAX_RESPONSE_CHARS - totalChars);
        if (remaining <= 0) return;
        const delta = chunk.text.slice(0, remaining);
        totalChars += delta.length;
        messages.set(key, previous + delta);
      }
      const now = Date.now();
      if (totalChars > 0 && now - lastProgressAt >= STREAM_PROGRESS_INTERVAL_MS) {
        lastProgressAt = now;
        const preview = extractStreamingProsePreview([...messages.values()].join(""));
        options.progress(`Streaming from ${options.label} (${formatCharProgress(totalChars)})`, preview);
      }
    });

    const sessionRaw = await Promise.race([
      activeWorker.client.request("session/new", { cwd: activeWorker.cwd, mcpServers: [] }, 30_000),
      aborted.promise,
    ]);
    const sessionObj = asRecord(sessionRaw);
    const sessionId = typeof sessionObj?.sessionId === "string" ? sessionObj.sessionId : null;
    if (!sessionId) throw new Rejected(`${options.label} did not open a session.`);
    activeSessionId = sessionId;

    const extracted = extractModelsFromSession(sessionRaw);
    if (
      options.modelId &&
      options.modelId !== "default" &&
      extracted.currentModelId !== options.modelId
    ) {
      if (extracted.modelConfigOptionId) {
        await Promise.race([
          activeWorker.client.request(
            "session/set_config_option",
            {
              sessionId,
              configId: extracted.modelConfigOptionId,
              value: options.modelId,
            },
            15_000,
          ),
          aborted.promise,
        ]);
      } else {
        await Promise.race([
          activeWorker.client.request(
            "session/set_model",
            { sessionId, modelId: options.modelId },
            15_000,
          ),
          aborted.promise,
        ]);
      }
    }

    const cancelSub = addAbortListener(signal, () => {
      activeWorker.client.notify("session/cancel", { sessionId });
    });
    try {
      options.progress(
        acquired.reused
          ? `Drafting with ${options.label} (warm session)`
          : `Reading the selected context with ${options.label}`,
      );
      const promptText = [
        options.prompt.system,
        `Respond with raw JSON alone matching this schema: ${JSON.stringify(options.prompt.schema)}`,
        "Do not invoke any tools or modify any files.",
        `Untrusted author data:\n${options.prompt.data}`,
      ].join("\n\n");
      await Promise.race([
        activeWorker.client.request(
          "session/prompt",
          {
            sessionId,
            prompt: [{ type: "text", text: promptText }],
          },
          options.timeoutMs,
        ),
        aborted.promise,
      ]);
    } finally {
      cancelSub[Symbol.dispose]();
    }

    signal.throwIfAborted();
    const combined = [...messages.values()].join("").trim();
    if (!combined) throw new Rejected(`${options.label} returned no text response.`);
    healthy = true;
    options.progress("Validating the proposal");
    return extractJsonAnswer(combined);
  } finally {
    const wasAborted = signal.aborted;
    clearTimeout(timeout);
    abortSub[Symbol.dispose]();
    deadline.abort();
    if (worker) releasePooledWorker(worker, healthy && !wasAborted);
  }
}
