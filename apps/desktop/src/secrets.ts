import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export type CredentialSource = "keychain" | "env" | "none";

export interface CredentialStatus {
  encryptionAvailable: boolean;
  gemini: CredentialSource;
  hasStoredKey: boolean;
  remote: boolean;
}

interface StoredRecord {
  version: 1;
  geminiKey?: string;
}

const GEMINI_KEY_PATTERN = /^[\x21-\x7e]{10,512}$/;

export function isKeychainEncryptionAvailable(
  storage: SafeStorageAdapter,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!storage.isEncryptionAvailable()) return false;
  if (platform === "linux" && typeof storage.getSelectedStorageBackend === "function") {
    const backend = storage.getSelectedStorageBackend();
    if (!backend || backend === "basic_text" || backend === "unknown") return false;
  }
  return true;
}

export function validateGeminiKey(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Enter a valid Gemini API key.");
  const trimmed = raw.trim();
  if (!GEMINI_KEY_PATTERN.test(trimmed))
    throw new Error("API keys must be 10–512 printable ASCII characters with no spaces or line breaks.");
  return trimmed;
}

function parseStoredRecord(raw: unknown): StoredRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid credential file.");
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== "version" && k !== "geminiKey"))
    throw new Error("Invalid credential file.");
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) throw new Error("Unsupported credential file version.");
  if (obj.geminiKey !== undefined) {
    if (typeof obj.geminiKey !== "string" || obj.geminiKey.length < 1 || obj.geminiKey.length > 8192)
      throw new Error("Invalid stored credential entry.");
    return { version: 1, geminiKey: obj.geminiKey };
  }
  return { version: 1 };
}

export class CredentialStore {
  private readonly filePath: string;
  constructor(
    private readonly home: string,
    private readonly storage: SafeStorageAdapter,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly posix: boolean = process.platform !== "win32",
  ) {
    this.filePath = join(home, "credentials.v1.json");
  }

  private async readRecord(): Promise<StoredRecord | null> {
    if (!this.posix) {
      try {
        const pre = await lstat(this.filePath);
        if (pre.isSymbolicLink() || !pre.isFile() || pre.nlink !== 1)
          throw new Error("Refusing to read a linked or non-regular credential file.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    }
    const flags = constants.O_RDONLY | (this.posix && constants.O_NOFOLLOW ? constants.O_NOFOLLOW : 0);
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(this.filePath, flags);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      if (code === "ELOOP") throw new Error("Refusing to read a linked or non-regular credential file.");
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1)
        throw new Error("Refusing to read a linked or non-regular credential file.");
      if (this.posix && (info.mode & 0o077) !== 0)
        throw new Error("Credential file permissions are too open. Restrict it to owner-only (0600).");
      if (info.size > 16384) throw new Error("Credential file is unexpectedly large.");
      const text = await handle.readFile("utf8");
      return parseStoredRecord(JSON.parse(text));
    } finally {
      await handle.close();
    }
  }

  async loadGeminiKey(): Promise<string | null> {
    const record = await this.readRecord();
    if (!record?.geminiKey) return null;
    if (!isKeychainEncryptionAvailable(this.storage, this.platform)) return null;
    try {
      const cipher = Buffer.from(record.geminiKey, "base64");
      const plain = this.storage.decryptString(cipher).trim();
      return GEMINI_KEY_PATTERN.test(plain) ? plain : null;
    } catch {
      return null;
    }
  }

  async hasStoredGeminiKey(): Promise<boolean> {
    try {
      const record = await this.readRecord();
      return Boolean(record?.geminiKey);
    } catch {
      return false;
    }
  }

  async status(options: { remote: boolean; envGeminiKey?: string }): Promise<CredentialStatus> {
    const encryptionAvailable = isKeychainEncryptionAvailable(this.storage, this.platform);
    if (options.remote) {
      return { encryptionAvailable, gemini: "none", hasStoredKey: false, remote: true };
    }
    const hasStoredKey = await this.hasStoredGeminiKey();
    const gemini: CredentialSource =
      encryptionAvailable && hasStoredKey ? "keychain" : options.envGeminiKey?.trim() ? "env" : "none";
    return { encryptionAvailable, gemini, hasStoredKey, remote: false };
  }

  async saveGeminiKey(raw: unknown): Promise<void> {
    if (!isKeychainEncryptionAvailable(this.storage, this.platform))
      throw new Error(
        "OS keychain encryption is unavailable in this desktop session. Set BOOKBIND_GEMINI_KEY in your environment instead.",
      );
    const key = validateGeminiKey(raw);
    const homeInfo = await lstat(this.home);
    if (homeInfo.isSymbolicLink() || !homeInfo.isDirectory())
      throw new Error("Refusing to store credentials in a non-directory or symlinked library folder.");
    try {
      const existing = await lstat(this.filePath);
      if (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)
        throw new Error("Refusing to overwrite a linked or non-regular credential file.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const encrypted = this.storage.encryptString(key).toString("base64");
    const payload = JSON.stringify({ version: 1, geminiKey: encrypted });
    const tmp = join(this.home, `.credentials-${randomUUID()}.tmp`);
    const handle = await open(tmp, "wx", 0o600);
    try {
      await handle.writeFile(payload, "utf8");
      await handle.datasync();
    } catch (error) {
      await handle.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      throw error;
    }
    await handle.close();
    try {
      await rename(tmp, this.filePath);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
  }

  async clearGeminiKey(): Promise<void> {
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isFile())
      throw new Error("Refusing to remove a linked or non-regular credential file.");
    await unlink(this.filePath);
  }
}
