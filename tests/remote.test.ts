import { afterAll, beforeAll, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

let certDir = "";
let cert = "";
let key = "";
let ca = "";

function openssl(args: string[], cwd: string) {
  const result = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`openssl ${args[0]} failed: ${result.stderr}`);
  }
}

beforeAll(() => {
  certDir = mkdtempSync(join(tmpdir(), "bookbind-remote-certs-"));
  try {
    openssl(
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
        "-days",
        "1",
        "-subj",
        "/CN=Bookbind Test CA",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
      ],
      certDir,
    );
    openssl(
      [
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "server.key",
        "-out",
        "server.csr",
        "-subj",
        "/CN=127.0.0.1",
      ],
      certDir,
    );
    writeFileSync(
      join(certDir, "server.ext"),
      [
        "subjectAltName=IP:127.0.0.1",
        "extendedKeyUsage=serverAuth",
        "basicConstraints=critical,CA:FALSE",
        "keyUsage=critical,digitalSignature,keyEncipherment",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    openssl(
      [
        "x509",
        "-req",
        "-in",
        "server.csr",
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-out",
        "server.crt",
        "-days",
        "1",
        "-sha256",
        "-extfile",
        "server.ext",
      ],
      certDir,
    );
    ca = join(certDir, "ca.crt");
    cert = join(certDir, "server.crt");
    key = join(certDir, "server.key");
  } catch (error) {
    rmSync(certDir, { recursive: true, force: true });
    throw error;
  }
});

afterAll(() => {
  if (certDir) rmSync(certDir, { recursive: true, force: true });
});

async function scenario(mode: string) {
  const work = mkdtempSync(join(tmpdir(), "bookbind-remote-work-"));
  let child: ReturnType<typeof spawn> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    child = spawn(process.execPath, [resolve("tests/remote-scenario.ts"), mode], {
      cwd: resolve("."),
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: ca,
        BOOKBIND_TEST_CERT: cert,
        BOOKBIND_TEST_KEY: key,
        BOOKBIND_TEST_WORK: work,
      },
      detached: process.platform !== "win32",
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
      child?.once("close", resolveExit);
    });
    const timeout = new Promise<"timeout">((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout("timeout"), 30000);
    });
    const outcome = await Promise.race([closed, timeout]);
    if (outcome === "timeout") {
      if (child.pid && process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      } else child.kill("SIGKILL");
      await closed;
      throw new Error(`Remote scenario ${mode} timed out.\n${stdout}\n${stderr}`);
    }
    if (outcome !== 0) {
      throw new Error(`Remote scenario ${mode} failed with exit ${outcome}.\n${stdout}\n${stderr}`);
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
    rmSync(work, { recursive: true, force: true });
  }
}

test("authenticated remote WSS query and mutation persist across standalone restarts", async () => {
  await scenario("auth");
}, 30000);

test("a bad bearer token cannot connect through the WSS terminator", async () => {
  await scenario("bad-token");
}, 30000);

test("a remote WSS redirect is not followed", async () => {
  await scenario("redirect");
}, 30000);

test("invalid token files and remote endpoints fail before connecting", async () => {
  await scenario("config");
}, 30000);
