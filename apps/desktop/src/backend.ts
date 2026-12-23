import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Connection, retryDelayMs } from "@bookbind/core/client";
import { MAX_FRAME, type Notice, type Request } from "@bookbind/core/protocol";
import WebSocket from "ws";
import { remoteEndpoint } from "./policy";

type Options = {
  root: string;
  runtime: string;
  home: string;
  loadGeminiKey?: () => Promise<string | null>;
  notify: (notice: Notice) => void;
  failed: (message: string) => void;
};

export class Backend {
  private process?: ChildProcess;
  private connection?: Connection;
  private stopped = false;
  private failures = 0;
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private remoteMode = false;
  private restarting?: Promise<void>;
  constructor(private options: Options) {}
  private connect(url: string, token: string) {
    this.connection = new Connection(
      () =>
        new WebSocket(url, {
          headers: { Authorization: `Bearer ${token}` },
          maxPayload: MAX_FRAME,
          perMessageDeflate: false,
          handshakeTimeout: 6000,
          followRedirects: false,
        }),
    );
    this.connection.listen(this.options.notify);
  }
  start() {
    const remote = process.env.BOOKBIND_REMOTE;
    if (remote) {
      this.remoteMode = true;
      const path = process.env.BOOKBIND_TOKEN_FILE;
      if (
        !path ||
        !statSync(path).isFile() ||
        (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0)
      )
        throw new Error("Set BOOKBIND_TOKEN_FILE to a private file readable only by your account.");
      const token = readFileSync(path, "utf8").trim();
      if (!/^[a-zA-Z0-9_-]{43,128}$/.test(token)) throw new Error("Invalid Bookbind access token.");
      this.connect(remoteEndpoint(remote), token);
    } else void this.launch().catch(() => {});
  }
  async restart(): Promise<void> {
    if (this.remoteMode) throw new Error("Credentials are managed on the remote library server.");
    if (this.stopped) return;
    // Wait for any in-flight restart to settle, then always perform a fresh restart
    // so newly saved/cleared credentials are guaranteed to take effect.
    const previous = this.restarting;
    const run = (async () => {
      if (previous) await previous.catch(() => {});
      if (this.stopped) return;
      clearTimeout(this.timer);
      const gen = ++this.generation;
      this.failures = 0;
      const prev = this.process;
      this.process = undefined;
      this.connection?.close();
      this.connection = undefined;
      if (prev && prev.exitCode === null && prev.signalCode === null) {
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(escalate);
            clearTimeout(giveUp);
            resolve();
          };
          const escalate = setTimeout(() => {
            try {
              prev.kill("SIGKILL");
            } catch {
              done();
            }
          }, 3000);
          const giveUp = setTimeout(done, 5000);
          prev.once("close", done);
          prev.stdin?.end();
          try {
            prev.kill();
          } catch {
            done();
          }
        });
      }
      await this.launch(gen);
    })();
    this.restarting = run;
    try {
      await run;
    } finally {
      if (this.restarting === run) this.restarting = undefined;
    }
  }
  private async launch(gen = ++this.generation): Promise<void> {
    if (this.stopped || gen !== this.generation) return;
    const { runtime, root, home, failed, notify, loadGeminiKey } = this.options;
    let geminiKey: string | null = null;
    if (loadGeminiKey) {
      try {
        geminiKey = await loadGeminiKey();
      } catch {
        geminiKey = null;
      }
    }
    if (this.stopped || gen !== this.generation) return;
    const token = randomBytes(32).toString("base64url");
    const env: Record<string, string> = {};
    for (const name of [
      "HOME",
      "PATH",
      "USERPROFILE",
      "SystemRoot",
      "LOCALAPPDATA",
      "APPDATA",
      "TMPDIR",
      "TEMP",
      "LANG",
      "CODEX_HOME",
      "BOOKBIND_ANTIGRAVITY",
      "BOOKBIND_CODEX",
      "BOOKBIND_OPENCODE",
      "BOOKBIND_GEMINI_KEY",
      "BOOKBIND_OPENCODE_KEY",
      "BOOKBIND_OPENCODE_MODELS",
    ]) {
      const value = process.env[name];
      if (value) env[name] = value;
    }
    const child = spawn(runtime, ["--no-env-file", join(root, "server.js"), "--desktop"], {
      cwd: home,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.process = child;
    let line = "";
    let ready = false;
    const readyWait = Promise.withResolvers<void>();
    const startup = setTimeout(() => {
      if (!ready) {
        child.kill();
        readyWait.reject(new Error("Book server did not start in time."));
      }
    }, 15000);
    child.stdout.on("data", (data: Buffer) => {
      if (ready || this.stopped || gen !== this.generation) return;
      line += data.toString("utf8");
      if (line.length > 512) {
        child.kill();
        return;
      }
      if (!line.includes("\n")) return;
      const port = Number(/^BOOKBIND (\d+)\n/.exec(line)?.[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        child.kill();
        return;
      }
      ready = true;
      clearTimeout(startup);
      this.connect(`ws://127.0.0.1:${port}/rpc`, token);
      readyWait.resolve();
    });
    child.stderr.resume();
    child.once("error", () => {});
    child.stdin.on("error", () => {});
    const bootstrap = JSON.stringify({ token, ...(geminiKey ? { geminiKey } : {}) });
    child.stdin.write(`${bootstrap}\n`);
    const started = Date.now();
    child.once("close", () => {
      clearTimeout(startup);
      if (!ready) readyWait.reject(new Error("Book server exited before becoming ready."));
      if (gen !== this.generation) return;
      this.connection?.close();
      this.connection = undefined;
      if (this.stopped) return;
      notify({ type: "connection", online: false });
      if (ready && Date.now() - started > 30000) this.failures = 0;
      if (++this.failures > 4) {
        failed(
          "The book server stopped repeatedly. Check that your library is writable and no other instance has it open.",
        );
        return;
      }
      this.timer = setTimeout(
        () => void this.launch().catch(() => {}),
        retryDelayMs(this.failures - 1, Math.random()),
      );
    });
    return readyWait.promise;
  }
  async request(input: Request) {
    if (!this.connection) throw new Error("Book server reconnecting.");
    return this.connection.request(input);
  }
  stop() {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.timer);
    this.connection?.close();
    this.process?.stdin?.end();
    this.process?.kill();
  }
}
