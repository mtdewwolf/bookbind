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
  notify: (notice: Notice) => void;
  failed: (message: string) => void;
};

export class Backend {
  private process?: ChildProcess;
  private connection?: Connection;
  private stopped = false;
  private failures = 0;
  private timer?: ReturnType<typeof setTimeout>;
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
    } else this.launch();
  }
  private launch() {
    if (this.stopped) return;
    const { runtime, root, home, failed, notify } = this.options;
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
      "BOOKBIND_CODEX",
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
    const startup = setTimeout(() => {
      if (!ready) child.kill();
    }, 15000);
    child.stdout.on("data", (data: Buffer) => {
      if (ready || this.stopped) return;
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
    });
    child.stderr.resume();
    child.once("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.write(`${token}\n`);
    const started = Date.now();
    child.once("close", () => {
      clearTimeout(startup);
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
      this.timer = setTimeout(() => this.launch(), retryDelayMs(this.failures - 1, Math.random()));
    });
  }
  async request(input: Request) {
    if (!this.connection) throw new Error("Book server reconnecting.");
    return this.connection.request(input);
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.connection?.close();
    this.process?.stdin?.end();
    this.process?.kill();
  }
}
