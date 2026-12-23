import { type AcpRegistryEntry, acpRegistryEntry } from "@bookbind/core/protocol";
import { z } from "zod";

const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const CACHE_TTL_MS = 5 * 60_000;
const MAX_REGISTRY_BYTES = 1024 * 1024;

const rawDistribution = z.record(z.string(), z.unknown());
const rawAgent = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  version: z.string().max(80).optional().default(""),
  description: z.string().max(500).optional().default(""),
  repository: z.string().max(512).optional(),
  distribution: rawDistribution.optional(),
});
const rawRegistry = z.object({
  agents: z.array(rawAgent).max(500),
});

const VALID_NPX_PACKAGE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9][a-z0-9._+-]*)?$/i;
const VALID_UVX_PACKAGE = /^[a-z0-9][a-z0-9._-]*(?:(?:==|@)[a-z0-9][a-z0-9._+-]*)?$/i;

function safeRegistryArgs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is string => typeof item === "string" && item.length <= 256 && !/[\r\n\0]/.test(item),
    )
    .slice(0, 12);
}

export function inferSuggestedCommand(agent: z.infer<typeof rawAgent>): {
  command?: string;
  args?: string[];
  distributions: string[];
} {
  const dist = agent.distribution;
  if (!dist) return { distributions: [] };
  const distributions = Object.keys(dist).slice(0, 8);
  const npx = dist.npx as { package?: unknown; args?: unknown } | undefined;
  if (npx && typeof npx.package === "string") {
    const pkg = npx.package.trim();
    if (VALID_NPX_PACKAGE.test(pkg)) {
      return {
        distributions,
        command: "npx",
        args: ["-y", pkg, ...safeRegistryArgs(npx.args)],
      };
    }
  }
  const uvx = dist.uvx as { package?: unknown; args?: unknown } | undefined;
  if (uvx && typeof uvx.package === "string") {
    const pkg = uvx.package.trim();
    if (VALID_UVX_PACKAGE.test(pkg)) {
      return {
        distributions,
        command: "uvx",
        args: [pkg, ...safeRegistryArgs(uvx.args)],
      };
    }
  }
  return { distributions };
}

let cachedEntries: AcpRegistryEntry[] | null = null;
let cachedAt = 0;
let inflightFetch: Promise<AcpRegistryEntry[]> | null = null;

async function fetchRegistryEntries(): Promise<AcpRegistryEntry[]> {
  if (cachedEntries && Date.now() - cachedAt < CACHE_TTL_MS) return cachedEntries;
  if (inflightFetch) return inflightFetch;
  const request = (async () => {
    const response = await fetch(ACP_REGISTRY_URL, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/json" },
    });
    if (!response.ok || !response.body) {
      throw new Error(`ACP Registry returned HTTP ${response.status}.`);
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MAX_REGISTRY_BYTES) throw new Error("ACP Registry response exceeded size limit.");
      chunks.push(chunk);
    }
    const json = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    const parsed = rawRegistry.parse(json);
    const entries: AcpRegistryEntry[] = [];
    for (const agent of parsed.agents) {
      // Respect Bookbind's engineering policy: skip Claude Code registry entries.
      if (/claude/i.test(agent.id) || /claude code/i.test(agent.name)) continue;
      const suggested = inferSuggestedCommand(agent);
      const valid = acpRegistryEntry.safeParse({
        id: agent.id,
        name: agent.name,
        version: agent.version,
        description: agent.description,
        ...(agent.repository?.startsWith("https://") ? { repository: agent.repository } : {}),
        distributions: suggested.distributions,
        ...(suggested.command ? { command: suggested.command } : {}),
        ...(suggested.args ? { args: suggested.args } : {}),
      });
      if (valid.success) entries.push(valid.data);
    }
    cachedEntries = entries;
    cachedAt = Date.now();
    return entries;
  })().finally(() => {
    if (inflightFetch === request) inflightFetch = null;
  });
  inflightFetch = request;
  return request;
}

export async function searchAcpRegistry(search?: string): Promise<AcpRegistryEntry[]> {
  const all = await fetchRegistryEntries();
  const q = search?.trim().toLowerCase() ?? "";
  if (!q) return all.slice(0, 40);
  return all
    .filter(
      (item) =>
        item.id.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    )
    .slice(0, 40);
}

export function clearAcpRegistryCache() {
  cachedEntries = null;
  cachedAt = 0;
}
