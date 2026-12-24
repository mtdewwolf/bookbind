import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { Providers } from "./agents/providers";
import { serveStudio } from "./http";

process.umask(0o077);
const desktop = process.argv.includes("--desktop");
const browser = !desktop && process.argv.includes("--browser");
const home = desktop
  ? process.cwd()
  : resolve(process.env.BOOKBIND_HOME || join(homedir(), ".bookbind"));
mkdirSync(home, { recursive: true, mode: 0o700 });

const desktopBootstrap = z.strictObject({
  token: z.string().min(43).max(128),
  geminiKey: z.string().min(10).max(512).optional(),
});

function standaloneToken() {
  const path = process.env.BOOKBIND_TOKEN_FILE || join(home, "access-token");
  if (!existsSync(path))
    writeFileSync(path, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
  if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0)
    throw new Error("Token file must be private.");
  return readFileSync(path, "utf8").trim();
}
function start(token: string, geminiKey?: string) {
  const instance = serveStudio({
    path: join(home, "library.sqlite"),
    token,
    port: desktop ? 0 : Number(process.env.BOOKBIND_PORT ?? 0),
    browser,
    assets: browser ? resolve("apps/web/dist") : undefined,
    provider: new Providers({ geminiKey, home }),
    localAdmin: desktop,
  });
  if (desktop) console.log(`BOOKBIND ${instance.port}`);
  else
    console.log(
      browser
        ? `Open once on this computer: ${instance.loginUrl}`
        : `Bookbind is listening at ${instance.url.replace("http:", "ws:")}/rpc`,
    );
  const stop = () => {
    instance.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (desktop) process.stdin.once("end", stop);
}
if (desktop) {
  const input = createInterface({ input: process.stdin });
  input.once("line", (line) => {
    if (line.startsWith("{")) {
      const parsed = desktopBootstrap.parse(JSON.parse(line));
      start(parsed.token, parsed.geminiKey);
    } else {
      start(line.trim());
    }
  });
} else start(standaloneToken());
