import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type ProviderConfig, providerConfig } from "@bookbind/core/protocol";

const EMPTY_CONFIG: ProviderConfig = { acpAgents: [] };

export function normalizeProviderConfig(input: ProviderConfig): ProviderConfig {
  const parsed = providerConfig.parse(input);
  const seen = new Set<string>();
  const acpAgents = [];
  for (const agent of parsed.acpAgents) {
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    acpAgents.push({
      ...agent,
      args: agent.args.map((arg) => arg.trim()).filter(Boolean),
    });
  }
  const antigravityBinary = parsed.antigravityBinary?.trim() || undefined;
  const codexBinary = parsed.codexBinary?.trim() || undefined;
  const opencodeBinary = parsed.opencodeBinary?.trim() || undefined;
  return {
    ...(antigravityBinary ? { antigravityBinary } : {}),
    ...(codexBinary ? { codexBinary } : {}),
    ...(opencodeBinary ? { opencodeBinary } : {}),
    acpAgents,
  };
}

export class ProviderConfigStore {
  private readonly filePath: string | null;
  private current: ProviderConfig;

  constructor(home?: string) {
    this.filePath = home ? join(home, "providers.json") : null;
    this.current = this.load();
  }

  private load(): ProviderConfig {
    if (!this.filePath || !existsSync(this.filePath)) return { ...EMPTY_CONFIG, acpAgents: [] };
    try {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 128 * 1024) {
        return { ...EMPTY_CONFIG, acpAgents: [] };
      }
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
      const parsed = providerConfig.safeParse(raw);
      return parsed.success ? normalizeProviderConfig(parsed.data) : { ...EMPTY_CONFIG, acpAgents: [] };
    } catch {
      return { ...EMPTY_CONFIG, acpAgents: [] };
    }
  }

  get(): ProviderConfig {
    return {
      ...this.current,
      acpAgents: this.current.acpAgents.map((agent) => ({ ...agent, args: [...agent.args] })),
    };
  }

  set(next: ProviderConfig): ProviderConfig {
    const normalized = normalizeProviderConfig(next);
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      if (existsSync(this.filePath) && lstatSync(this.filePath).isSymbolicLink()) {
        throw new Error("Refusing to write provider settings through a symbolic link.");
      }
      const tmp = `${this.filePath}.${randomBytes(8).toString("hex")}.tmp`;
      let fd: number | null = null;
      try {
        fd = openSync(tmp, "wx", 0o600);
        writeFileSync(fd, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
        fsyncSync(fd);
        closeSync(fd);
        fd = null;
        renameSync(tmp, this.filePath);
      } catch (error) {
        if (fd !== null) closeSync(fd);
        rmSync(tmp, { force: true });
        throw error;
      }
    }
    this.current = normalized;
    return this.get();
  }
}
