import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Backend } from "../apps/desktop/src/backend";
import { call } from "../packages/core/src/client";
import type { Bridge } from "../packages/core/src/protocol";

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

const cert = readFileSync(requiredEnv("BOOKBIND_TEST_CERT"));
const key = readFileSync(requiredEnv("BOOKBIND_TEST_KEY"));
const work = requiredEnv("BOOKBIND_TEST_WORK");

function accessToken() {
  return randomBytes(32).toString("base64url");
}

function privateFile(path: string, value: string) {
  writeFileSync(path, value, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

async function waitFor(condition: () => boolean, timeout: number, message: string) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(message);
    await delay(10);
  }
}

async function withTimeout<T>(promise: Promise<T>, timeout: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<"timeout">((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout("timeout"), timeout);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type Standalone = {
  child: ChildProcess;
  port: number;
  stderr: () => string;
  stop: () => Promise<void>;
};

async function startStandalone(overrides: Record<string, string>): Promise<Standalone> {
  const child = spawn(process.execPath, [resolve("apps/server/src/main.ts")], {
    env: { ...process.env, ...overrides },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (data: Buffer) => {
    stderr += data.toString("utf8");
  });
  let exited = false;
  const exit = new Promise<number | null>((resolveExit) => {
    child.once("close", (code) => {
      exited = true;
      resolveExit(code);
    });
  });
  let port: number | undefined;
  await new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      cleanup();
      rejectReady(new Error(`Timed out starting standalone server.\n${stdout}\n${stderr}`));
    }, 10000);
    const onData = (data: Buffer) => {
      stdout += data.toString("utf8");
      const match = /Bookbind is listening at ws:\/\/127\.0\.0\.1:(\d+)\/rpc/.exec(stdout);
      if (!match) return;
      port = Number(match[1]);
      cleanup();
      resolveReady();
    };
    const onClose = (code: number | null) => {
      cleanup();
      rejectReady(new Error(`Standalone server exited with ${code}.\n${stdout}\n${stderr}`));
    };
    const onError = (error: Error) => {
      cleanup();
      rejectReady(error);
    };
    function cleanup() {
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.off("close", onClose);
      child.off("error", onError);
    }
    child.stdout?.on("data", onData);
    child.once("close", onClose);
    child.once("error", onError);
  });
  if (!port) throw new Error(`Standalone server did not report a port.\n${stdout}\n${stderr}`);
  const stop = async () => {
    if (exited) return;
    child.kill("SIGTERM");
    const outcome = await withTimeout(
      exit.then(() => "closed" as const),
      5000,
    );
    if (outcome === "timeout") {
      child.kill("SIGKILL");
      await exit;
    }
  };
  return { child, port, stderr: () => stderr, stop };
}

type ProxyStats = {
  downstream: number;
  upstreamAttempts: number;
  upstreamOpened: number;
  upstreamFailed: number;
  upstreamClosed: number;
  errors: string[];
};

type ProxyData = {
  upstream?: WebSocket;
  queued?: string[];
  opened?: boolean;
};

type BunSocketConstructor = new (url: string, options: { headers: Record<string, string> }) => WebSocket;

function openUpstream(url: string, headers: Record<string, string>) {
  return new (WebSocket as unknown as BunSocketConstructor)(url, { headers });
}

function startProxy(backendPort: number) {
  const stats: ProxyStats = {
    downstream: 0,
    upstreamAttempts: 0,
    upstreamOpened: 0,
    upstreamFailed: 0,
    upstreamClosed: 0,
    errors: [],
  };
  const server = Bun.serve<ProxyData>({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    async fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname !== "/rpc" || url.search) return new Response(null, { status: 404 });
      stats.upstreamAttempts++;
      const upstream = openUpstream(`ws://127.0.0.1:${backendPort}/rpc`, {
        Authorization: req.headers.get("authorization") ?? "",
      });
      const outcome = await new Promise<"open" | "failed">((resolveOutcome) => {
        let settled = false;
        const settle = (value: "open" | "failed") => {
          if (settled) return;
          settled = true;
          upstream.removeEventListener("open", onOpen);
          upstream.removeEventListener("error", onError);
          upstream.removeEventListener("close", onClose);
          resolveOutcome(value);
        };
        const onOpen = () => settle("open");
        const onError = () => {
          stats.errors.push("error");
          settle("failed");
        };
        const onClose = () => {
          stats.errors.push("closed");
          settle("failed");
        };
        upstream.addEventListener("open", onOpen);
        upstream.addEventListener("error", onError);
        upstream.addEventListener("close", onClose);
      });
      if (outcome === "failed") {
        stats.upstreamFailed++;
        if (upstream.readyState <= 1) upstream.close();
        return new Response(null, { status: 403 });
      }
      stats.upstreamOpened++;
      if (!server.upgrade(req, { data: { upstream, queued: [], opened: true } })) {
        upstream.close();
        return new Response(null, { status: 400 });
      }
    },
    websocket: {
      open(ws) {
        stats.downstream++;
        const upstream = ws.data.upstream;
        if (!upstream) {
          ws.close(1011, "Missing upstream");
          return;
        }
        upstream.addEventListener("message", (event) => {
          const data: unknown = event.data;
          if (typeof data === "string") ws.send(data);
          else ws.close(1011, "Unexpected upstream message");
        });
        upstream.addEventListener("error", (event) => {
          stats.upstreamFailed++;
          stats.errors.push(event.type);
          if (ws.readyState === 1) ws.close(1011, "Upstream error");
        });
        upstream.addEventListener("close", () => {
          stats.upstreamClosed++;
          if (ws.readyState === 1) ws.close(1011, "Upstream closed");
        });
      },
      message(ws, message) {
        if (typeof message !== "string") {
          ws.close(1003, "Text only");
          return;
        }
        if (ws.data.opened && ws.data.upstream?.readyState === 1) ws.data.upstream.send(message);
        else ws.data.queued?.push(message);
      },
      close(ws) {
        const upstream = ws.data.upstream;
        if (upstream && upstream.readyState <= 1) upstream.close();
      },
    },
  });
  const port = server.port;
  if (port === undefined) throw new Error("TLS terminator did not get a port.");
  return {
    stats,
    url: `wss://127.0.0.1:${port}/rpc`,
    async stop() {
      await withTimeout(Promise.resolve(server.stop(true)), 5000);
    },
  };
}

function startRedirect(target: string) {
  const stats = { attempts: 0 };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/rpc" || url.search) return new Response(null, { status: 404 });
      stats.attempts++;
      return new Response(null, { status: 302, headers: { Location: target } });
    },
  });
  const port = server.port;
  if (port === undefined) throw new Error("Redirect terminator did not get a port.");
  return {
    stats,
    url: `wss://127.0.0.1:${port}/rpc`,
    async stop() {
      await withTimeout(Promise.resolve(server.stop(true)), 5000);
    },
  };
}

function startRemoteBackend(remote: string, tokenFile: string, home: string) {
  const notices: boolean[] = [];
  const failures: string[] = [];
  const backend = new Backend({
    root: work,
    runtime: process.execPath,
    home,
    notify: (notice) => {
      if (notice.type === "connection") notices.push(notice.online);
    },
    failed: (message) => failures.push(message),
  });
  const previousRemote = process.env.BOOKBIND_REMOTE;
  const previousToken = process.env.BOOKBIND_TOKEN_FILE;
  try {
    process.env.BOOKBIND_REMOTE = remote;
    process.env.BOOKBIND_TOKEN_FILE = tokenFile;
    backend.start();
  } finally {
    if (previousRemote === undefined) delete process.env.BOOKBIND_REMOTE;
    else process.env.BOOKBIND_REMOTE = previousRemote;
    if (previousToken === undefined) delete process.env.BOOKBIND_TOKEN_FILE;
    else process.env.BOOKBIND_TOKEN_FILE = previousToken;
  }
  const bridge: Bridge = {
    request: (input) => backend.request(input),
    listen: () => () => {},
  };
  return { backend, bridge, notices, failures };
}

async function authScenario() {
  const home = join(work, "home");
  const tokenFile = privateFile(join(work, "token"), accessToken());
  const serverEnv = { BOOKBIND_HOME: home, BOOKBIND_TOKEN_FILE: tokenFile, BOOKBIND_PORT: "0" };
  let server: Standalone | undefined;
  let proxy: ReturnType<typeof startProxy> | undefined;
  let remote: ReturnType<typeof startRemoteBackend> | undefined;
  try {
    server = await startStandalone(serverEnv);
    proxy = startProxy(server.port);
    remote = startRemoteBackend(proxy.url, tokenFile, home);
    await waitFor(
      () => remote?.notices.includes(true) ?? false,
      10000,
      `Remote backend did not connect through WSS. Notices: ${remote?.notices.join(",")}; failures: ${remote?.failures.join("; ")}; upstream: ${JSON.stringify(proxy?.stats)}`,
    );
    assert.deepEqual(remote.failures, []);
    const created = await call(remote.bridge, {
      method: "dispatch",
      command: { type: "project.create", title: "Remote Persistence", format: "Poetry" },
    });
    const projectId = created.id;
    const thread = await call(remote.bridge, {
      method: "dispatch",
      command: { type: "thread.create", projectId, title: "Remote thread" },
    });
    assert.equal(thread.sequence, 2);
    const snapshot = await call(remote.bridge, { method: "snapshot", projectId });
    assert.equal(snapshot.project.title, "Remote Persistence");
    assert.equal(snapshot.threads.length, 1);
    assert.equal(snapshot.threads[0]?.title, "Remote thread");
    const library = await call(remote.bridge, { method: "library" });
    assert.deepEqual(
      library.map((project) => project.title),
      ["Remote Persistence"],
    );
    const events = await call(remote.bridge, { method: "events", after: 0 });
    assert.deepEqual(
      events.map((event) => event.kind),
      ["project.create", "thread.create"],
    );
    remote.backend.stop();
    remote = undefined;
    await proxy.stop();
    proxy = undefined;
    await server.stop();
    server = undefined;

    server = await startStandalone(serverEnv);
    proxy = startProxy(server.port);
    remote = startRemoteBackend(proxy.url, tokenFile, home);
    await waitFor(
      () => remote?.notices.includes(true) ?? false,
      10000,
      `Remote backend did not reconnect after restart. Notices: ${remote?.notices.join(",")}; failures: ${remote?.failures.join("; ")}; upstream: ${JSON.stringify(proxy?.stats)}`,
    );
    const restored = await call(remote.bridge, { method: "snapshot", projectId });
    assert.equal(restored.project.title, "Remote Persistence");
    assert.equal(restored.threads[0]?.title, "Remote thread");
  } finally {
    remote?.backend.stop();
    if (proxy) await proxy.stop();
    if (server) await server.stop();
  }
}

async function badTokenScenario() {
  const home = join(work, "home");
  const serverToken = privateFile(join(work, "server-token"), accessToken());
  const clientToken = privateFile(join(work, "client-token"), accessToken());
  let server: Standalone | undefined;
  let proxy: ReturnType<typeof startProxy> | undefined;
  let remote: ReturnType<typeof startRemoteBackend> | undefined;
  try {
    server = await startStandalone({
      BOOKBIND_HOME: home,
      BOOKBIND_TOKEN_FILE: serverToken,
      BOOKBIND_PORT: "0",
    });
    proxy = startProxy(server.port);
    remote = startRemoteBackend(proxy.url, clientToken, home);
    await waitFor(
      () => (proxy?.stats.upstreamFailed ?? 0) + (proxy?.stats.upstreamClosed ?? 0) > 0,
      10000,
      `Expected the server to reject the bad token. Upstream: ${JSON.stringify(proxy?.stats)}; notices: ${remote?.notices.join(",")}`,
    );
    await delay(500);
    assert.ok(proxy.stats.upstreamAttempts >= 1);
    assert.equal(proxy.stats.upstreamOpened, 0);
    assert.ok(proxy.stats.upstreamFailed >= 1);
    assert.equal(proxy.stats.downstream, 0);
    assert.equal(remote.notices.includes(true), false);
    assert.deepEqual(remote.failures, []);
  } finally {
    remote?.backend.stop();
    if (proxy) await proxy.stop();
    if (server) await server.stop();
  }
}

async function redirectScenario() {
  const home = join(work, "home");
  const tokenFile = privateFile(join(work, "token"), accessToken());
  let server: Standalone | undefined;
  let target: ReturnType<typeof startProxy> | undefined;
  let redirector: ReturnType<typeof startRedirect> | undefined;
  let remote: ReturnType<typeof startRemoteBackend> | undefined;
  try {
    server = await startStandalone({
      BOOKBIND_HOME: home,
      BOOKBIND_TOKEN_FILE: tokenFile,
      BOOKBIND_PORT: "0",
    });
    target = startProxy(server.port);
    redirector = startRedirect(target.url);
    remote = startRemoteBackend(redirector.url, tokenFile, home);
    await waitFor(
      () => (redirector?.stats.attempts ?? 0) > 0,
      10000,
      `Remote backend never attempted the redirecting endpoint. Notices: ${remote?.notices.join(",")}`,
    );
    await delay(1000);
    assert.equal(target.stats.downstream, 0);
    assert.equal(target.stats.upstreamAttempts, 0);
    assert.equal(remote.notices.includes(true), false);
    assert.deepEqual(remote.failures, []);
  } finally {
    remote?.backend.stop();
    if (redirector) await redirector.stop();
    if (target) await target.stop();
    if (server) await server.stop();
  }
}

async function runStandaloneToExit(overrides: Record<string, string>, timeoutMs = 5000) {
  const child = spawn(process.execPath, [resolve("apps/server/src/main.ts")], {
    env: { ...process.env, ...overrides },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (data: Buffer) => {
    stdout += data.toString("utf8");
  });
  child.stderr?.on("data", (data: Buffer) => {
    stderr += data.toString("utf8");
  });
  const closed = new Promise<number | null>((resolveExit) => {
    child.once("close", resolveExit);
  });
  const outcome = await withTimeout(closed, timeoutMs);
  if (outcome === "timeout") {
    child.kill("SIGKILL");
    await closed;
    throw new Error(`Timed out waiting for standalone server to exit.\n${stdout}\n${stderr}`);
  }
  return { code: outcome, stdout, stderr };
}

async function configScenario() {
  const home = join(work, "home");
  const goodToken = privateFile(join(work, "good-token"), accessToken());
  const openToken = privateFile(join(work, "open-token"), accessToken());
  chmodSync(openToken, 0o644);
  const badToken = privateFile(join(work, "bad-token"), "short");
  const missingToken = join(work, "missing-token");
  const startError = (remote: string, tokenFile: string | undefined) => {
    const backend = new Backend({
      root: work,
      runtime: process.execPath,
      home,
      notify: () => {},
      failed: () => {},
    });
    const previousRemote = process.env.BOOKBIND_REMOTE;
    const previousToken = process.env.BOOKBIND_TOKEN_FILE;
    try {
      process.env.BOOKBIND_REMOTE = remote;
      if (tokenFile === undefined) delete process.env.BOOKBIND_TOKEN_FILE;
      else process.env.BOOKBIND_TOKEN_FILE = tokenFile;
      let error: Error | undefined;
      try {
        backend.start();
      } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
      }
      if (!error) {
        backend.stop();
        throw new Error(`Expected remote startup to fail for ${remote}.`);
      }
      return error;
    } finally {
      if (previousRemote === undefined) delete process.env.BOOKBIND_REMOTE;
      else process.env.BOOKBIND_REMOTE = previousRemote;
      if (previousToken === undefined) delete process.env.BOOKBIND_TOKEN_FILE;
      else process.env.BOOKBIND_TOKEN_FILE = previousToken;
    }
  };

  if (process.platform !== "win32") {
    assert.match(
      startError("wss://127.0.0.1:1/rpc", openToken).message,
      /Set BOOKBIND_TOKEN_FILE to a private file readable only by your account\./,
    );
  }
  assert.match(
    startError("wss://127.0.0.1:1/rpc", undefined).message,
    /Set BOOKBIND_TOKEN_FILE to a private file readable only by your account\./,
  );
  assert.match(startError("wss://127.0.0.1:1/rpc", missingToken).message, /ENOENT|no such file/i);
  assert.match(startError("wss://127.0.0.1:1/rpc", badToken).message, /Invalid Bookbind access token\./);
  for (const remote of [
    "ws://127.0.0.1:1/rpc",
    "wss://user:pass@127.0.0.1:1/rpc",
    "wss://127.0.0.1:1/rpc?token=x",
    "https://127.0.0.1:1/rpc",
    "wss://127.0.0.1:1/not-rpc",
    "wss://127.0.0.1:1/rpc#fragment",
  ]) {
    assert.match(
      startError(remote, goodToken).message,
      /The remote address must be wss:\/\/<host>\/rpc with no query, fragment or credentials\./,
    );
  }

  if (process.platform !== "win32") {
    const insecureToken = privateFile(join(work, "insecure-token"), accessToken());
    chmodSync(insecureToken, 0o644);
    const failed = await runStandaloneToExit({
      BOOKBIND_HOME: join(work, "insecure-home"),
      BOOKBIND_TOKEN_FILE: insecureToken,
      BOOKBIND_PORT: "0",
    });
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /Token file must be private\./);
  }
}

const mode = process.argv[2];
if (mode === "auth") await authScenario();
else if (mode === "bad-token") await badTokenScenario();
else if (mode === "redirect") await redirectScenario();
else if (mode === "config") await configScenario();
else throw new Error(`Unknown scenario: ${mode}`);
