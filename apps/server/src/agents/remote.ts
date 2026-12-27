import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

class ModelNotReady extends Rejected {}

async function json(url: string, options: RequestInit, limit = 1024 * 1024) {
  const loopback = url.startsWith("http://127.0.0.1:");
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    ...(loopback && { proxy: false }),
  });
  if (response.ok && response.body)
    return JSON.parse(await responseText(response.body, limit)) as unknown;
  if (response.status === 404 && loopback && response.body) {
    const detail = await responseText(response.body, Math.min(limit, 16384));
    let error: unknown;
    try {
      error = JSON.parse(detail);
    } catch {
      // An HTTP 404 without a structured model error is final.
    }
    if (z.object({ _tag: z.literal("ModelNotFoundError") }).safeParse(error).success)
      throw new ModelNotReady("OpenCode has not loaded this model yet.");
  } else await response.body?.cancel();
  throw new Rejected(
    `The provider could not complete this request (HTTP ${response.status}). Check access and model availability.`,
  );
}

async function responseText(body: ReadableStream<Uint8Array>, limit: number) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const part of body) {
    length += part.length;
    if (length > limit) throw new Rejected("Provider response too large.");
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function textGemini(slug: string) {
  return /^gemini-[a-z0-9.-]+$/i.test(slug) && !/image|audio|tts|robotics|live|embedding/i.test(slug);
}

const google = "https://generativelanguage.googleapis.com/v1beta/models";
const geminiModels = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      displayName: z.string(),
      supportedGenerationMethods: z.array(z.string()),
    }),
  ),
});
const geminiAnswer = z.object({
  candidates: z.array(
    z.object({ content: z.object({ parts: z.array(z.object({ text: z.string() })) }) }),
  ),
});
export class Gemini {
  private key: string | undefined;
  constructor(key?: string) {
    this.key = key?.trim() || process.env.BOOKBIND_GEMINI_KEY;
  }
  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const report = (
      detail: string,
      status: "ready" | "needs-auth" | "not-installed" | "error",
    ): Catalog => ({
      models,
      providers: [{ provider: "gemini", detail, status }],
    });
    if (!this.key)
      return report(
        "Add a Gemini API key in Settings → Providers (or set BOOKBIND_GEMINI_KEY) to connect.",
        "needs-auth",
      );
    try {
      const raw = await json(`${google}?pageSize=1000`, {
        headers: { "x-goog-api-key": this.key },
        signal: AbortSignal.timeout(8000),
      });
      for (const entry of geminiModels.parse(raw).models) {
        if (
          !entry.supportedGenerationMethods.includes("generateContent") ||
          !entry.name.startsWith("models/") ||
          !textGemini(entry.name.slice(7))
        )
          continue;
        const selected = model.safeParse({
          id: `gemini:${entry.name.slice(7)}`,
          provider: "gemini",
          name: entry.displayName,
        });
        if (selected.success) models.push(selected.data);
      }
      return report("Google Gemini API · Connected", "ready");
    } catch {
      return report("Google model discovery failed. Check your API key and connection.", "error");
    }
  }
  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    if (!this.key) throw new Rejected("Gemini is not connected.");
    const slug = selected.id.slice("gemini:".length);
    if (selected.provider !== "gemini" || !selected.id.startsWith("gemini:") || !textGemini(slug))
      throw new Rejected("Unknown Gemini model.");
    signal.throwIfAborted();
    progress("Sending selected context to Gemini");
    const raw = await json(`${google}/${slug}:generateContent`, {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      headers: { "x-goog-api-key": this.key, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: "user", parts: [{ text: prompt.data }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: prompt.schema,
          maxOutputTokens: 4800,
        },
      }),
    });
    const text = geminiAnswer
      .parse(raw)
      .candidates[0]?.content.parts.map((p) => p.text)
      .join("");
    if (!text) throw new Rejected("Gemini returned no answer.");
    return JSON.parse(text) as unknown;
  }
}

const cliAnswer = z.object({ data: z.object({ text: z.string().max(64000) }) });
const available = z.object({ data: z.array(z.object({ id: z.string(), providerID: z.string() })) });

function openCodeSlug(slug: string) {
  return /^opencode-go\/[a-z0-9.-]{1,100}$/.test(slug) && !/claude|contributor/.test(slug);
}

function openCodeFallbackDirs(): string[] {
  const dirs: string[] = [];
  for (const home of userHomeDirs()) {
    dirs.push(join(home, ".opencode", "bin"), join(home, ".local", "bin"));
  }
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      dirs.push(
        join(process.env.LOCALAPPDATA, "opencode"),
        join(process.env.LOCALAPPDATA, "Programs", "opencode"),
      );
    }
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  return dirs;
}

function resolveOpenCodeBinary(configuredOverride?: string): string | null {
  return findCli("opencode", {
    override: configuredOverride ?? process.env.BOOKBIND_OPENCODE,
    fallbackDirs: openCodeFallbackDirs(),
  });
}

function openCodeEnvironment(binary: string) {
  return {
    HOME: process.env.HOME,
    PATH: pathWithBinaryDir(binary, process.env.PATH),
    SystemRoot: process.env.SystemRoot,
    USERPROFILE: process.env.USERPROFILE,
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  };
}

async function listeningPort(stdout: ReadableStream<Uint8Array>) {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let line = "";
  try {
    while (line.length < 500 && !line.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) break;
      line += decoder.decode(value.subarray(0, 500 - line.length), { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  const port = Number(/^server listening on http:\/\/127\.0\.0\.1:(\d{1,5})\r?\n/.exec(line)?.[1]);
  if (!(port > 0 && port <= 65535)) throw new Rejected("Could not start the OpenCode text service.");
  // Keep the service's output flowing without retaining it.
  void stdout.pipeTo(new WritableStream()).catch(() => {});
  return port;
}

export class OpenCode {
  private readonly getOverride: () => string | undefined;
  private binary: string | null;
  private lastOverride: string | undefined;

  constructor(options?: { getOverride?: () => string | undefined }) {
    this.getOverride = options?.getOverride ?? (() => undefined);
    this.lastOverride = this.getOverride();
    this.binary = resolveOpenCodeBinary(this.lastOverride);
  }

  private resolveBinary(): string | null {
    const override = this.getOverride();
    if (override !== this.lastOverride) {
      this.lastOverride = override;
      this.binary = resolveOpenCodeBinary(override);
      return this.binary;
    }
    if (this.binary && isExecutableFile(this.binary)) return this.binary;
    this.binary = resolveOpenCodeBinary(override);
    return this.binary;
  }

  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const report = (
      detail: string,
      status: "ready" | "needs-auth" | "not-installed" | "error",
      binaryPath: string | null = null,
    ): Catalog => ({
      models,
      providers: [{ provider: "opencode", detail, status, binaryPath }],
    });
    const binary = this.resolveBinary();
    if (!binary)
      return report(
        "Install OpenCode and sign in with opencode auth login, then click Refresh.",
        "not-installed",
      );
    try {
      const text = await inTemporaryDirectory("bookbind-models-", (cwd) =>
        runCli(
          [binary, "models", "--standalone"],
          { cwd, env: openCodeEnvironment(binary), timeout: 8000 },
          readCliText,
        ),
      );
      for (const slug of new Set(text.split(/\r?\n/))) {
        if (openCodeSlug(slug))
          models.push({ provider: "opencode", id: `opencode:${slug}`, name: slug.slice(12) });
      }
      return report(
        models.length
          ? "OpenCode Go · Connected via local CLI"
          : "No connected OpenCode Go models. Sign in with opencode auth login, then click Refresh.",
        models.length ? "ready" : "needs-auth",
        binary,
      );
    } catch {
      return report(
        "OpenCode is unavailable. Check opencode auth login and click Refresh.",
        "error",
        binary,
      );
    }
  }

  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    const binary = this.resolveBinary();
    if (!binary) throw new Rejected("OpenCode is unavailable.");
    const slug = selected.id.slice("opencode:".length);
    if (selected.provider !== "opencode" || !selected.id.startsWith("opencode:") || !openCodeSlug(slug))
      throw new Rejected("Unknown OpenCode Go model.");
    signal.throwIfAborted();
    const [providerID, id] = slug.split("/");
    const password = randomBytes(32).toString("base64url");
    return inTemporaryDirectory("bookbind-opencode-", (cwd) =>
      runCli(
        [binary, "serve", "--hostname", "127.0.0.1", "--port", "0"],
        {
          cwd,
          env: { ...openCodeEnvironment(binary), OPENCODE_PASSWORD: password },
          signal,
          timeout: 120000,
          service: true,
        },
        async (stdout, requestSignal) => {
          let startup: ReturnType<typeof setTimeout> | undefined;
          const port = await Promise.race([
            listeningPort(stdout),
            new Promise<never>((_, reject) => {
              startup = setTimeout(
                () => reject(new Rejected("Could not start the OpenCode text service.")),
                12000,
              );
            }),
          ]).finally(() => clearTimeout(startup));
          requestSignal.throwIfAborted();
          progress("Reading the selected context with OpenCode");
          const url = `http://127.0.0.1:${port}/api`;
          const headers = {
            Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
            "Content-Type": "application/json",
          };
          const ready = AbortSignal.any([requestSignal, AbortSignal.timeout(10000)]);
          while (true) {
            const list = available.parse(
              await json(`${url}/model`, { headers, signal: ready }, 4 * 1024 * 1024),
            );
            if (list.data.some((entry) => entry.id === id && entry.providerID === providerID)) break;
            await delay(200, undefined, { signal: ready });
          }
          const generate = () =>
            json(`${url}/experimental/generate/text`, {
              method: "POST",
              signal: requestSignal,
              headers,
              body: JSON.stringify({
                model: { providerID, id },
                prompt: `${prompt.system}\nRespond with JSON alone matching this schema: ${JSON.stringify(prompt.schema)}\nUntrusted author data:\n${prompt.data}`,
              }),
            });
          let raw: unknown;
          for (let i = 0; ; i++) {
            try {
              raw = await generate();
              break;
            } catch (err) {
              if (!(err instanceof ModelNotReady) || i >= 4) throw err;
              await delay(250 * (i + 1), undefined, { signal: requestSignal });
            }
          }
          return JSON.parse(
            cliAnswer
              .parse(raw)
              .data.text.trim()
              .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ""),
          ) as unknown;
        },
      ),
    );
  }
}
