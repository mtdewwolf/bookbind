import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Catalog, type Model, model } from "@bookbind/core/protocol";
import { z } from "zod";
import { Rejected } from "../library";
import {
  findCli,
  inTemporaryDirectory,
  isExecutableFile,
  pathWithBinaryDir,
  readCliText,
  runCli,
  userHomeDirs,
} from "./subprocess";
import type { Instructions, Progress } from "./types";

const disabled = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "browser_use",
  "view_image",
  "image_generation",
  "code_mode_host",
  "multi_agent",
  "goals",
];
export function codexArguments(slug: string, schema: string, catalog: string) {
  return [
    "exec",
    "--json",
    "--strict-config",
    "--ignore-user-config",
    "--ignore-rules",
    "--ephemeral",
    "--skip-git-repo-check",
    "--no-subagents",
    "--sandbox",
    "read-only",
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    ...disabled.flatMap((flag) => ["--disable", flag]),
    "--enable",
    "skip_host_skill_discovery",
    "-c",
    `model_catalog_json=${JSON.stringify(catalog)}`,
    "--model",
    slug,
    "--output-schema",
    schema,
    "-",
  ];
}

export function restrictedCatalog(entry: Record<string, unknown>, instructions: string) {
  return {
    models: [
      {
        ...entry,
        shell_type: "disabled",
        node_repl_disabled: true,
        tool_mode: null,
        apply_patch_tool_type: null,
        experimental_supported_tools: [],
        supports_search_tool: false,
        model_messages: null,
        include_skills_usage_instructions: false,
        include_plugin_usage_instructions: false,
        include_apps_usage_instructions: false,
        base_instructions: instructions,
      },
    ],
  };
}

const packet = z.object({
  type: z.string(),
  item: z
    .object({ type: z.string(), text: z.string().optional(), phase: z.string().optional() })
    .optional(),
});
export async function parseEvents(body: AsyncIterable<Uint8Array>, progress: Progress) {
  const decoder = new TextDecoder();
  let pending = "";
  let total = 0;
  let answer: string | undefined;
  let success = false;
  function read(line: string) {
    if (!line.trim()) return;
    const { type, item } = packet.parse(JSON.parse(line));
    if (type === "turn.started") progress("Reading the selected context");
    if (type === "turn.failed" || type === "error")
      throw new Rejected("Codex could not finish. Check your selected model, sign-in and usage limits.");
    if (type === "turn.completed") success = true;
    if (!item) return;
    if (!["agent_message", "reasoning", "error"].includes(item.type))
      throw new Rejected("Stopped an unexpected Codex action.");
    if (type === "item.completed" && item.type === "agent_message" && item.phase === "final_answer") {
      answer = item.text;
      progress("Validating the proposal");
    }
  }
  for await (const bytes of body) {
    total += bytes.length;
    if (total > 1024 * 1024) throw new Rejected("Codex exceeded the response limit.");
    const lines = (pending + decoder.decode(bytes, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) read(line);
  }
  read(pending + decoder.decode());
  if (!answer || !success)
    throw new Rejected("Codex returned no complete answer. Check your CLI sign-in and model.");
  return JSON.parse(answer) as unknown;
}

const manifest = z.object({
  models: z.array(z.looseObject({ slug: z.string(), visibility: z.string(), display_name: z.string() })),
});
function codexFallbackDirs(): string[] {
  const dirs: string[] = [];
  for (const home of userHomeDirs()) {
    dirs.push(join(home, ".local", "bin"), join(home, ".npm-global", "bin"));
  }
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, "Programs", "codex"));
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  return dirs;
}

function resolveCodexBinary(configuredOverride?: string): string | null {
  return findCli("codex", {
    override: configuredOverride ?? process.env.BOOKBIND_CODEX,
    fallbackDirs: codexFallbackDirs(),
  });
}

function environment(binary: string) {
  const env: Record<string, string> = {};
  for (const key of [
    "HOME",
    "PATH",
    "CODEX_HOME",
    "SystemRoot",
    "USERPROFILE",
    "TEMP",
    "TMPDIR",
    "LANG",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.PATH = pathWithBinaryDir(binary, env.PATH);
  return env;
}
export class Codex {
  private readonly getOverride: () => string | undefined;
  private binary: string | null;
  private lastOverride: string | undefined;
  private entries = new Map<string, Record<string, unknown>>();

  constructor(options?: { getOverride?: () => string | undefined }) {
    this.getOverride = options?.getOverride ?? (() => undefined);
    this.lastOverride = this.getOverride();
    this.binary = resolveCodexBinary(this.lastOverride);
  }

  private resolveBinary(): string | null {
    const override = this.getOverride();
    if (override !== this.lastOverride) {
      this.lastOverride = override;
      this.binary = resolveCodexBinary(override);
      return this.binary;
    }
    if (this.binary && isExecutableFile(this.binary)) return this.binary;
    this.binary = resolveCodexBinary(override);
    return this.binary;
  }

  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const report = (
      detail: string,
      status: "ready" | "needs-auth" | "not-installed" | "error",
      extra?: { version?: string | null; binaryPath?: string | null },
    ): Catalog => ({
      models,
      providers: [{ provider: "codex", detail, status, ...extra }],
    });
    const binary = this.resolveBinary();
    if (!binary) {
      this.entries = new Map();
      return report("Install the Codex CLI and sign in with codex login.", "not-installed", {
        binaryPath: null,
      });
    }
    return inTemporaryDirectory("bookbind-probe-", async (cwd) => {
      try {
        const probe = (...args: string[]) =>
          runCli([binary, ...args], { cwd, env: environment(binary), timeout: 9000 }, readCliText);
        const version = (await probe("--version")).trim();
        if (!/^codex-cli 0\.179\.\d+$/.test(version)) {
          this.entries = new Map();
          return report(
            "Bookbind has verified text-only access with Codex CLI 0.179.x. Other versions are disabled.",
            "error",
            { version, binaryPath: binary },
          );
        }
        try {
          await probe("login", "status");
        } catch {
          this.entries = new Map();
          return report("Codex is not signed in. Run codex login, then click Refresh.", "needs-auth", {
            version,
            binaryPath: binary,
          });
        }
        const data = manifest.parse(JSON.parse(await probe("debug", "models")));
        const entries = new Map<string, Record<string, unknown>>();
        for (const entry of data.models) {
          if (entry.visibility !== "list" || !/^gpt-[a-z0-9.-]+$/i.test(entry.slug)) continue;
          const option = model.safeParse({
            id: `codex:${entry.slug}`,
            provider: "codex",
            name: entry.display_name,
          });
          if (!option.success) continue;
          models.push(option.data);
          entries.set(option.data.id, entry);
        }
        this.entries = entries;
        return report(`${version} · Signed in via ChatGPT subscription`, "ready", {
          version,
          binaryPath: binary,
        });
      } catch {
        this.entries = new Map();
        return report(
          "Codex discovery failed. Check your Codex installation and click Refresh.",
          "error",
          {
            binaryPath: binary,
          },
        );
      }
    });
  }

  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    const entry = this.entries.get(selected.id);
    const binary = this.resolveBinary();
    if (selected.provider !== "codex" || !entry || !binary)
      throw new Rejected("Refresh the model list and select an available Codex model.");
    signal.throwIfAborted();
    return inTemporaryDirectory("bookbind-run-", async (cwd) => {
      const schema = join(cwd, "output.json");
      const catalog = join(cwd, "models.json");
      await writeFile(schema, JSON.stringify(prompt.schema), { mode: 0o600 });
      await writeFile(catalog, JSON.stringify(restrictedCatalog(entry, prompt.system)), { mode: 0o600 });
      return runCli(
        [binary, ...codexArguments(selected.id.slice("codex:".length), schema, catalog)],
        { cwd, env: environment(binary), input: prompt.data, signal, timeout: 120000 },
        (stdout) => parseEvents(stdout, progress),
      );
    });
  }
}
