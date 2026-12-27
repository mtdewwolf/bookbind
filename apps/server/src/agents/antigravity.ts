import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { type AntigravityAuthState, type Catalog, type Model, model } from "@bookbind/core/protocol";
import { z } from "zod";
import { Rejected } from "../library";
import { generateAcpText, probeAcpAgent } from "./acp";
import {
  findCli,
  inTemporaryDirectory,
  isExecutableFile,
  killProcessTree,
  pathWithBinaryDir,
  readCliText,
  runCli,
  userHomeDirs,
} from "./subprocess";
import type { Instructions, Progress } from "./types";

const ACTIVE_RELEASE_SCHEMA = z.object({
  releaseId: z.string().regex(/^[a-f0-9]{64}$/),
});

const ANTIGRAVITY_CALLBACK_REDIRECT = "https://antigravity.google/oauth-callback";

function platformArchKey(): string {
  return `${process.platform}-${process.arch}`;
}

export function resolveManagedT3AntigravityBinary(homes = userHomeDirs()): string | null {
  const exeName = process.platform === "win32" ? "antigravity.exe" : "antigravity";
  for (const home of homes) {
    const base = join(home, ".t3", "tools", "antigravity-acp", platformArchKey());
    const activePath = join(base, "active.json");
    if (!existsSync(activePath)) continue;
    try {
      const parsed = ACTIVE_RELEASE_SCHEMA.safeParse(JSON.parse(readFileSync(activePath, "utf8")));
      if (!parsed.success) continue;
      const candidate = resolve(join(base, "versions", parsed.data.releaseId, exeName));
      if (isExecutableFile(candidate)) return candidate;
    } catch {
      // Ignore corrupt/unreadable T3 tool metadata.
    }
  }
  return null;
}

function antigravityFallbackDirs(): string[] {
  const dirs: string[] = [];
  for (const home of userHomeDirs()) {
    dirs.push(join(home, ".local", "bin"));
  }
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      dirs.push(
        join(process.env.LOCALAPPDATA, "Programs", "antigravity"),
        join(process.env.LOCALAPPDATA, "antigravity"),
      );
    }
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  return dirs;
}

export function resolveAntigravityBinary(configuredOverride?: string): string | null {
  const override = configuredOverride ?? process.env.BOOKBIND_ANTIGRAVITY;
  if (override !== undefined) {
    return findCli("antigravity", { override });
  }
  const fallbackDirs = antigravityFallbackDirs();
  return (
    findCli("agy", { fallbackDirs }) ??
    findCli("antigravity", { fallbackDirs }) ??
    resolveManagedT3AntigravityBinary()
  );
}

export function parseGoogleAntigravityAuthUrl(raw: string): {
  url: string;
  state: string;
} | null {
  const value = raw.trim();
  if (!value || value.length > 4096 || /\s/.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const state = parsed.searchParams.get("state");
  if (
    parsed.origin !== "https://accounts.google.com" ||
    (parsed.pathname !== "/o/oauth2/auth" && parsed.pathname !== "/o/oauth2/v2/auth") ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.searchParams.get("response_type") !== "code" ||
    parsed.searchParams.get("redirect_uri") !== ANTIGRAVITY_CALLBACK_REDIRECT ||
    !state ||
    state.length > 512
  ) {
    return null;
  }
  return { url: value, state };
}

export function validateAntigravityLoginCode(raw: string, expectedState: string | null): string | null {
  const value = raw.trim();
  if (!value || value.length > 4096 || /[\r\n\0]/.test(value)) return null;
  if (/^[\w./~-]+$/.test(value)) return value;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (
    `${parsed.origin}${parsed.pathname}` !== ANTIGRAVITY_CALLBACK_REDIRECT ||
    parsed.username ||
    parsed.password ||
    !parsed.searchParams.get("code")
  ) {
    return null;
  }
  if (expectedState && parsed.searchParams.get("state") !== expectedState) return null;
  return value;
}

function antigravityEnvironment(binary: string, profileDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [
    "HOME",
    "PATH",
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMPDIR",
    "LANG",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.PATH = pathWithBinaryDir(binary, env.PATH);
  env.GEMINI_HOME = profileDir;
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
  env.AGY_ACP_FORCE_FILE_STORAGE = "1";
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  return env;
}

function antigravityAcpArgs(profileDir: string): string[] {
  return [
    "acp",
    "--stdio",
    "--sandbox",
    "--disable-telemetry",
    "--include-default-customizations=false",
    "--gemini-dir",
    profileDir,
    "--app-data-dir",
    "antigravity-acp",
  ];
}

type ActiveLogin = {
  child: ChildProcess;
  state: string | null;
  timeout: ReturnType<typeof setTimeout>;
  done: Promise<number | null>;
};

export class Antigravity {
  private readonly profileDir: string | null;
  private readonly getOverride: () => string | undefined;
  private authState: AntigravityAuthState = {
    phase: "idle",
    authorizationUrl: null,
    message: null,
  };
  private activeLogin: ActiveLogin | null = null;

  constructor(options?: { home?: string; getOverride?: () => string | undefined }) {
    this.profileDir = options?.home ? join(options.home, "antigravity") : null;
    this.getOverride = options?.getOverride ?? (() => undefined);
  }

  private ensureProfileDir(): string {
    const dir = this.profileDir ?? join(userHomeDirs()[0] || ".", ".bookbind-antigravity");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private resolveBinary(): string | null {
    return resolveAntigravityBinary(this.getOverride());
  }

  getAuthState(): AntigravityAuthState {
    return { ...this.authState };
  }

  private clearActiveLogin(kill = true) {
    const active = this.activeLogin;
    if (!active) return;
    this.activeLogin = null;
    clearTimeout(active.timeout);
    if (kill) killProcessTree(active.child);
  }

  async startAuth(): Promise<AntigravityAuthState> {
    const binary = this.resolveBinary();
    if (!binary) {
      this.authState = {
        phase: "error",
        authorizationUrl: null,
        message: "Antigravity CLI not found. Install agy/antigravity or set its binary path below.",
      };
      return this.getAuthState();
    }
    this.clearActiveLogin(true);
    const profileDir = this.ensureProfileDir();
    this.authState = {
      phase: "starting",
      authorizationUrl: null,
      message: "Starting Google sign-in for Antigravity…",
    };

    const child = spawn(
      binary,
      [
        "acp",
        "--login",
        "--gemini-dir",
        profileDir,
        "--app-data-dir",
        "antigravity-acp",
        "--disable-telemetry",
      ],
      {
        cwd: profileDir,
        env: antigravityEnvironment(binary, profileDir),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const urlWait = Promise.withResolvers<{ url: string; state: string } | null>();
    let settledUrl = false;
    const resolveUrl = (value: { url: string; state: string } | null) => {
      if (settledUrl) return;
      settledUrl = true;
      urlWait.resolve(value);
    };

    const makeStreamScanner = () => {
      let pending = "";
      const scanTokens = (text: string) => {
        for (const token of text.split(/\s+/)) {
          if (!token.startsWith("https://accounts.google.com/")) continue;
          const parsed = parseGoogleAntigravityAuthUrl(token);
          if (parsed) {
            resolveUrl(parsed);
            return;
          }
        }
      };
      return {
        push(chunk: string) {
          pending += chunk;
          if (pending.length > 32_768) pending = pending.slice(-16_384);
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? "";
          for (const line of lines) scanTokens(line);
        },
        flush() {
          if (pending) {
            scanTokens(pending);
            pending = "";
          }
        },
      };
    };

    const stdoutScanner = makeStreamScanner();
    const stderrScanner = makeStreamScanner();
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => stdoutScanner.push(chunk));
    child.stderr?.on("data", (chunk: string) => stderrScanner.push(chunk));
    child.stdout?.on("end", () => stdoutScanner.flush());
    child.stderr?.on("end", () => stderrScanner.flush());

    const done = new Promise<number | null>((resolveExit) => {
      child.once("error", () => {
        stdoutScanner.flush();
        stderrScanner.flush();
        resolveUrl(null);
        resolveExit(null);
      });
      child.once("exit", (code) => {
        stdoutScanner.flush();
        stderrScanner.flush();
        resolveUrl(null);
        resolveExit(code);
      });
    });

    const timeout = setTimeout(() => {
      if (this.activeLogin?.child === child) {
        this.clearActiveLogin(true);
        this.authState = {
          phase: "error",
          authorizationUrl: null,
          message: "Google sign-in timed out. Start sign-in again.",
        };
      }
    }, 300_000);

    const login: ActiveLogin = { child, state: null, timeout, done };
    this.activeLogin = login;

    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([
      urlWait.promise,
      new Promise<"timeout">((resolveWait) => {
        waitTimer = setTimeout(() => resolveWait("timeout"), 25_000);
      }),
    ]).finally(() => clearTimeout(waitTimer));

    if (this.activeLogin !== login) return this.getAuthState();
    if (first === "timeout" || !first) {
      this.clearActiveLogin(true);
      this.authState = {
        phase: "error",
        authorizationUrl: null,
        message: "Antigravity did not provide a Google sign-in link in time.",
      };
      return this.getAuthState();
    }

    login.state = first.state;
    this.authState = {
      phase: "waiting",
      authorizationUrl: first.url,
      message:
        "Open the Google sign-in link in your browser, then paste the authorization code or redirect URL below.",
    };
    return this.getAuthState();
  }

  async submitAuthCode(rawCode: string): Promise<AntigravityAuthState> {
    const active = this.activeLogin;
    if (!active || this.authState.phase !== "waiting") {
      throw new Rejected("No Antigravity sign-in is currently waiting for a code.");
    }
    if (active.child.exitCode !== null || active.child.signalCode !== null) {
      this.clearActiveLogin(false);
      this.authState = {
        phase: "error",
        authorizationUrl: null,
        message: "The sign-in process exited before receiving the code. Start sign-in again.",
      };
      return this.getAuthState();
    }
    const validated = validateAntigravityLoginCode(rawCode, active.state);
    if (!validated) {
      throw new Rejected("Paste the authorization code or the full antigravity.google callback URL.");
    }
    this.authState = {
      phase: "verifying",
      authorizationUrl: this.authState.authorizationUrl,
      message: "Completing Google sign-in…",
    };
    active.child.stdin?.write(`${validated}\n`);
    active.child.stdin?.end();
    let submitTimer: ReturnType<typeof setTimeout> | undefined;
    const exitCode = await Promise.race([
      active.done,
      new Promise<"timeout">((resolveWait) => {
        submitTimer = setTimeout(() => resolveWait("timeout"), 30_000);
      }),
    ]).finally(() => clearTimeout(submitTimer));
    if (this.activeLogin !== active) return this.getAuthState();
    this.clearActiveLogin(exitCode === "timeout");
    if (exitCode === 0) {
      this.authState = {
        phase: "authenticated",
        authorizationUrl: null,
        message: "Signed in to Antigravity with Google.",
      };
    } else {
      this.authState = {
        phase: "error",
        authorizationUrl: null,
        message: "Google sign-in could not be verified. Check the code and start sign-in again.",
      };
    }
    return this.getAuthState();
  }

  cancelAuth(): AntigravityAuthState {
    this.clearActiveLogin(true);
    this.authState = { phase: "idle", authorizationUrl: null, message: null };
    return this.getAuthState();
  }

  logout(): AntigravityAuthState {
    this.clearActiveLogin(true);
    if (this.profileDir && existsSync(this.profileDir)) {
      try {
        rmSync(join(this.profileDir, "antigravity-acp"), { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors if files are locked or already removed.
      }
    }
    this.authState = {
      phase: "idle",
      authorizationUrl: null,
      message: "Signed out of Antigravity for Bookbind.",
    };
    return this.getAuthState();
  }

  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const binary = this.resolveBinary();
    if (!binary) {
      return {
        models,
        providers: [
          {
            provider: "antigravity",
            detail: "Install Antigravity (agy) or set its binary path in Settings → Providers.",
            status: "not-installed",
            binaryPath: null,
            version: null,
          },
        ],
      };
    }
    const profileDir = this.ensureProfileDir();
    const env = antigravityEnvironment(binary, profileDir);
    let version: string | null = null;
    try {
      version = await inTemporaryDirectory("bookbind-agy-ver-", async (cwd) =>
        (await runCli([binary, "--version"], { cwd, env, timeout: 6000 }, readCliText))
          .trim()
          .slice(0, 60),
      );
    } catch {
      version = null;
    }

    const explicitOverride = Boolean(this.getOverride() || process.env.BOOKBIND_ANTIGRAVITY);
    if (!explicitOverride && !existsSync(join(profileDir, "antigravity-acp"))) {
      return {
        models,
        providers: [
          {
            provider: "antigravity",
            detail: "Sign in with Google in Settings → Providers to unlock Antigravity models.",
            status: "needs-auth",
            version,
            binaryPath: binary,
          },
        ],
      };
    }

    const probe = await probeAcpAgent({
      binary,
      args: antigravityAcpArgs(profileDir),
      env,
      timeoutMs: 25_000,
    });

    if (probe.needsAuth) {
      return {
        models,
        providers: [
          {
            provider: "antigravity",
            detail: "Sign in with Google in Settings → Providers to unlock Antigravity models.",
            status: "needs-auth",
            version: version ?? probe.agentVersion,
            binaryPath: binary,
          },
        ],
      };
    }

    if (probe.errorDetail && probe.models.length === 0) {
      return {
        models,
        providers: [
          {
            provider: "antigravity",
            detail: probe.errorDetail.slice(0, 260),
            status: "error",
            version: version ?? probe.agentVersion,
            binaryPath: binary,
          },
        ],
      };
    }

    for (const choice of probe.models) {
      if (choice.id === "default") continue;
      const option = model.safeParse({
        id: `antigravity:${choice.id}`,
        provider: "antigravity",
        name: choice.name,
      });
      if (option.success) models.push(option.data);
    }

    const verLabel = version ?? probe.agentVersion;
    return {
      models,
      providers: [
        {
          provider: "antigravity",
          detail:
            models.length > 0
              ? `${verLabel ? `Antigravity ${verLabel}` : "Antigravity ACP"} · Signed in with Google`
              : "Sign in with Google in Settings → Providers to unlock Antigravity models.",
          status: models.length > 0 ? "ready" : "needs-auth",
          version: verLabel,
          binaryPath: binary,
        },
      ],
    };
  }

  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    const binary = this.resolveBinary();
    if (selected.provider !== "antigravity" || !selected.id.startsWith("antigravity:") || !binary) {
      throw new Rejected("Antigravity is unavailable. Check Settings → Providers.");
    }
    const slug = selected.id.slice("antigravity:".length);
    const profileDir = this.ensureProfileDir();
    return generateAcpText({
      binary,
      args: antigravityAcpArgs(profileDir),
      env: antigravityEnvironment(binary, profileDir),
      timeoutMs: 120_000,
      signal,
      modelId: slug,
      prompt,
      progress,
      label: "Antigravity",
    });
  }
}
