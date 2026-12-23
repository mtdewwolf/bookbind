import { type ChildProcess, spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { Readable, type Writable } from "node:stream";
import { Rejected } from "../library";

export function killProcessTree(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const fallbackKill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore already-exited process races.
    }
  };
  if (process.platform === "win32" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.once("error", fallbackKill);
      killer.once("exit", (code) => {
        if (code !== 0) fallbackKill();
      });
      killer.unref();
      return;
    } catch {
      fallbackKill();
      return;
    }
  }
  fallbackKill();
}

export function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    // runCli spawns directly without a shell, so Windows requires a directly spawnable .exe.
    if (process.platform === "win32") return /\.exe$/i.test(candidate);
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findCli(
  name: string,
  options?: { override?: string; fallbackDirs?: readonly string[] },
): string | null {
  if (options?.override !== undefined) {
    const override = options.override.trim();
    if (!override) return null;
    const resolved = Bun.which(override);
    if (resolved && isExecutableFile(resolved)) return resolve(resolved);
    const absolute = resolve(override);
    return isExecutableFile(absolute) ? absolute : null;
  }
  const onPath = Bun.which(name);
  if (onPath && isExecutableFile(onPath)) return resolve(onPath);
  const filenames = process.platform === "win32" ? [`${name}.exe`] : [name];
  for (const dir of options?.fallbackDirs ?? []) {
    if (!dir) continue;
    for (const file of filenames) {
      const candidate = resolve(join(dir, file));
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function userHomeDirs(): string[] {
  const dirs = new Set<string>();
  for (const raw of [process.env.HOME, process.env.USERPROFILE, homedir()]) {
    if (raw?.trim()) dirs.add(raw.trim());
  }
  return [...dirs];
}

export function pathWithBinaryDir(binary: string, currentPath = process.env.PATH): string {
  const dir = dirname(resolve(binary));
  if (!currentPath) return dir;
  const parts = currentPath.split(delimiter).filter(Boolean);
  const exists =
    process.platform === "win32"
      ? parts.some((part) => part.toLowerCase() === dir.toLowerCase())
      : parts.includes(dir);
  if (exists) return currentPath;
  // Append rather than prepend so custom binary directories cannot shadow system utilities.
  return `${currentPath}${delimiter}${dir}`;
}

// The guard stays in the new process group after the CLI exits. EOF asks it to signal its own
// group, so cleanup also works after the leader is reaped or the Bookbind server exits.
const groupGuard = `
  ( trap '' TERM; IFS= read -r ignored <&3; kill -KILL 0 ) </dev/null >/dev/null 2>&1 &
  exec 3<&-
  exec "$@"
`;

type Options = {
  cwd: string;
  env: Record<string, string | undefined>;
  input?: string;
  signal?: AbortSignal;
  timeout: number;
  service?: boolean;
};

export async function inTemporaryDirectory<T>(prefix: string, run: (cwd: string) => Promise<T>) {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function runCli<T>(
  [binary, ...args]: [string, ...string[]],
  options: Options,
  consume: (stdout: ReadableStream<Uint8Array>, signal: AbortSignal) => Promise<T>,
) {
  const deadline = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  signal.throwIfAborted();
  const grouped = process.platform !== "win32";
  const child = spawn(
    grouped ? "/bin/sh" : binary,
    grouped ? ["-c", groupGuard, "bookbind", binary, ...args] : args,
    {
      cwd: options.cwd,
      env: options.env,
      detached: grouped,
      windowsHide: true,
      stdio: [
        options.input === undefined ? "ignore" : "pipe",
        "pipe",
        "ignore",
        grouped ? "pipe" : "ignore",
      ],
    },
  );
  const output = child.stdout;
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
  const cliResult = exited.then((code) => {
    stop();
    if (code !== 0) throw new Rejected("The provider CLI stopped before completing the request.");
  });
  const timeout = setTimeout(
    () => deadline.abort(new Rejected("The provider CLI timed out.")),
    options.timeout,
  );
  const aborted = Promise.withResolvers<never>();
  const subscription = addAbortListener(signal, () => aborted.reject(signal.reason));
  child.stdin?.on("error", (error) => {
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") deadline.abort(error);
  });
  child.stdin?.end(options.input);
  let shutdown: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = Promise.resolve().then(() =>
      // Bun's Node adapter returns a web stream. The Node and DOM declarations disagree on BYOB.
      consume(Readable.toWeb(output as Readable) as unknown as ReadableStream<Uint8Array>, signal),
    );
    const complete = options.service
      ? Promise.race([
          work,
          cliResult.then(() => {
            throw new Rejected("The provider service stopped before completing the request.");
          }),
        ])
      : Promise.all([work, cliResult]).then(([value]) => value);
    const result = await Promise.race([complete, aborted.promise]);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timeout);
    subscription[Symbol.dispose]();
    stop();
    deadline.abort();
    child.stdin?.destroy();
    output?.destroy();
    try {
      await Promise.race([
        Promise.allSettled([exited, guardClosed]),
        new Promise<never>((_, reject) => {
          shutdown = setTimeout(() => reject(new Rejected("The provider CLI did not shut down.")), 1200);
        }),
      ]);
    } finally {
      clearTimeout(shutdown);
      control?.destroy();
      child.unref();
    }
  }
}

export async function readCliText(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const bytes of stdout) {
    size += bytes.length;
    if (size > 1024 * 1024) throw new Rejected("The provider CLI exceeded the response limit.");
    text += decoder.decode(bytes, { stream: true });
  }
  return text + decoder.decode();
}
