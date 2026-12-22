import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmod, link, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import {
  CredentialStore,
  isKeychainEncryptionAvailable,
  type SafeStorageAdapter,
  validateGeminiKey,
} from "./secrets";

function mockStorage(available = true, backend = "gnome_libsecret"): SafeStorageAdapter {
  const prefix = Buffer.from("ENC:v1:");
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (plain) => Buffer.concat([prefix, Buffer.from(plain, "utf8").reverse()]),
    decryptString: (buf) => {
      if (!buf.subarray(0, prefix.length).equals(prefix)) throw new Error("bad ciphertext");
      return Buffer.from(buf.subarray(prefix.length)).reverse().toString("utf8");
    },
  };
}

test("CredentialStore encrypts keys at rest with 0600 permissions and never exposes secrets in status", async () => {
  const home = await mkdtemp(join(tmpdir(), "bookbind-secrets-"));
  try {
    const store = new CredentialStore(home, mockStorage(true, "gnome_libsecret"));
    const sampleKey = "AIzaSyBookbindSyntheticTestKey1234567890";

    expect(await store.loadGeminiKey()).toBeNull();
    expect(await store.status({ remote: false })).toEqual({
      encryptionAvailable: true,
      gemini: "none",
      hasStoredKey: false,
      remote: false,
    });
    expect(await store.status({ remote: false, envGeminiKey: sampleKey })).toEqual({
      encryptionAvailable: true,
      gemini: "env",
      hasStoredKey: false,
      remote: false,
    });
    expect(await store.status({ remote: true, envGeminiKey: sampleKey })).toEqual({
      encryptionAvailable: true,
      gemini: "none",
      hasStoredKey: false,
      remote: true,
    });

    await store.saveGeminiKey(`  ${sampleKey}  `);
    const files = await readdir(home);
    expect(files).toEqual(["credentials.v1.json"]);

    const raw = await readFile(join(home, "credentials.v1.json"), "utf8");
    expect(raw).not.toContain(sampleKey);
    if (process.platform !== "win32") {
      expect((await stat(join(home, "credentials.v1.json"))).mode & 0o777).toBe(0o600);
    }

    expect(await store.loadGeminiKey()).toBe(sampleKey);
    const status = await store.status({ remote: false });
    expect(status).toEqual({
      encryptionAvailable: true,
      gemini: "keychain",
      hasStoredKey: true,
      remote: false,
    });
    expect(JSON.stringify(status)).not.toContain(sampleKey);

    // If the OS keychain later becomes unavailable, hasStoredKey stays true so the UI can remove it.
    const degraded = new CredentialStore(home, mockStorage(true, "basic_text"), "linux");
    expect(await degraded.loadGeminiKey()).toBeNull();
    expect(await degraded.status({ remote: false })).toEqual({
      encryptionAvailable: false,
      gemini: "none",
      hasStoredKey: true,
      remote: false,
    });

    await degraded.clearGeminiKey();
    expect(await store.loadGeminiKey()).toBeNull();
    expect(await store.status({ remote: false })).toEqual({
      encryptionAvailable: true,
      gemini: "none",
      hasStoredKey: false,
      remote: false,
    });
    // Clearing when absent is a safe no-op.
    await store.clearGeminiKey();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CredentialStore rejects Linux basic_text/unknown backends and validates key format", async () => {
  expect(isKeychainEncryptionAvailable(mockStorage(true, "basic_text"), "linux")).toBe(false);
  expect(isKeychainEncryptionAvailable(mockStorage(true, "unknown"), "linux")).toBe(false);
  expect(isKeychainEncryptionAvailable(mockStorage(true, "gnome_libsecret"), "linux")).toBe(true);
  expect(isKeychainEncryptionAvailable(mockStorage(true, "kwallet6"), "linux")).toBe(true);
  expect(isKeychainEncryptionAvailable(mockStorage(true, "basic_text"), "darwin")).toBe(true);

  const home = await mkdtemp(join(tmpdir(), "bookbind-secrets-unavail-"));
  try {
    for (const adapter of [mockStorage(false), mockStorage(true, "basic_text")]) {
      const store = new CredentialStore(home, adapter, "linux");
      await expect(store.saveGeminiKey("AIzaSyBookbindSyntheticTestKey1234567890")).rejects.toThrow(
        /keychain encryption is unavailable/i,
      );
    }
    expect(await readdir(home)).toEqual([]);

    for (const bad of ["", "   ", "short", "has space in key", "line\nbreak12345", "x".repeat(513)]) {
      expect(() => validateGeminiKey(bad)).toThrow();
    }
    expect(validateGeminiKey("  AIzaSyValidKey_012345  ")).toBe("AIzaSyValidKey_012345");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CredentialStore refuses symlinks, hardlinks, and overly permissive credential files on POSIX", async () => {
  if (process.platform === "win32") return;
  const home = await mkdtemp(join(tmpdir(), "bookbind-secrets-guard-"));
  const outside = join(home, "outside.txt");
  const target = join(home, "credentials.v1.json");
  try {
    const store = new CredentialStore(home, mockStorage(true, "gnome_libsecret"), "linux");
    await writeFile(outside, "sensitive", { mode: 0o600 });

    // Symlink refusal on save/read/clear
    await symlink(outside, target);
    await expect(store.saveGeminiKey("AIzaSyBookbindSyntheticTestKey1234567890")).rejects.toThrow(
      /linked or non-regular/i,
    );
    await expect(store.loadGeminiKey()).rejects.toThrow(/linked or non-regular/i);
    await expect(store.clearGeminiKey()).rejects.toThrow(/linked or non-regular/i);
    await rm(target);

    // Hardlink refusal on save/read
    await link(outside, target);
    await expect(store.saveGeminiKey("AIzaSyBookbindSyntheticTestKey1234567890")).rejects.toThrow(
      /linked or non-regular/i,
    );
    await expect(store.loadGeminiKey()).rejects.toThrow(/linked or non-regular/i);
    await rm(target);

    // World/group-readable file refusal on read
    await store.saveGeminiKey("AIzaSyBookbindSyntheticTestKey1234567890");
    await chmod(target, 0o644);
    await expect(store.loadGeminiKey()).rejects.toThrow(/permissions are too open/i);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("desktop server accepts JSON stdin bootstrap with token and geminiKey and serves authenticated RPC", async () => {
  const home = await mkdtemp(join(tmpdir(), "bookbind-bootstrap-"));
  const token = randomBytes(32).toString("base64url");
  const serverEntry = resolve("apps/server/src/main.ts");
  const proc = Bun.spawn([process.execPath, serverEntry, "--desktop"], {
    cwd: home,
    env: {
      HOME: process.env.HOME ?? home,
      PATH: process.env.PATH ?? "",
      USERPROFILE: process.env.USERPROFILE ?? home,
      SystemRoot: process.env.SystemRoot ?? "",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    proc.stdin.write(`${JSON.stringify({ token, geminiKey: "AIzaSySyntheticBootstrapKey12345" })}\n`);
    const reader = proc.stdout.getReader();
    let line = "";
    while (!line.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      line += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    const port = Number(/^BOOKBIND (\d+)\r?\n/.exec(line)?.[1]);
    expect(Number.isInteger(port) && port > 0).toBe(true);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const reply = await new Promise<{ ok: boolean; result?: unknown }>((resolveReply, reject) => {
      const timer = setTimeout(() => reject(new Error("RPC timeout")), 8000);
      ws.once("open", () => {
        ws.send(JSON.stringify({ requestId: crypto.randomUUID(), query: { method: "library" } }));
      });
      ws.once("message", (data) => {
        clearTimeout(timer);
        resolveReply(JSON.parse(String(data)));
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    ws.close();
    expect(reply.ok).toBe(true);
    expect(reply.result).toEqual([]);
  } finally {
    proc.stdin.end();
    await proc.exited;
    await rm(home, { recursive: true, force: true });
  }
});
