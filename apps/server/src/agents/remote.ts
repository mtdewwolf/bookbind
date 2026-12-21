import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Catalog, type Model, model } from "@bookbind/core/protocol";
import { z } from "zod";
import { Rejected } from "../library";
import type { Instructions, Progress } from "./types";

class ModelNotReady extends Rejected {}

async function json(url: string, options: RequestInit, limit = 1024 * 1024) {
  const response = await fetch(url, { ...options, redirect: "error" });
  if (!response.ok || !response.body) {
    if (response.status === 404 && url.startsWith("http://127.0.0.1:")) {
      const error = await response.json().catch(() => null);
      if (z.object({ _tag: z.literal("ModelNotFoundError") }).safeParse(error).success)
        throw new ModelNotReady("OpenCode has not loaded this model yet.");
    } else await response.body?.cancel();
    throw new Rejected(
      `The provider could not complete this request (HTTP ${response.status}). Check access and model availability.`,
    );
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    if (length > limit) throw new Rejected("Provider response too large.");
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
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
  private key = process.env.BOOKBIND_GEMINI_KEY;
  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const report = (detail: string): Catalog => ({
      models,
      providers: [{ provider: "gemini", detail }],
    });
    if (!this.key) return report("Set BOOKBIND_GEMINI_KEY in the server environment to connect.");
    try {
      const raw = await json(`${google}?pageSize=1000`, {
        headers: { "x-goog-api-key": this.key },
        signal: AbortSignal.timeout(8000),
      });
      for (const entry of geminiModels.parse(raw).models) {
        if (
          !entry.supportedGenerationMethods.includes("generateContent") ||
          !/^models\/gemini-[a-z0-9.-]+$/i.test(entry.name) ||
          /image|audio|tts|robotics|live|embedding/i.test(entry.name)
        )
          continue;
        const selected = model.safeParse({
          id: `gemini:${entry.name.slice(7)}`,
          provider: "gemini",
          name: entry.displayName,
        });
        if (selected.success) models.push(selected.data);
      }
      return report("Google Gemini API · Connected");
    } catch {
      return report("Google model discovery failed. Check your API key and connection.");
    }
  }
  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    if (!this.key) throw new Rejected("Gemini is not connected.");
    const slug = selected.id.slice("gemini:".length);
    if (!/^gemini-[a-z0-9.-]+$/i.test(slug)) throw new Rejected("Unknown Gemini model.");
    progress("Sending selected context to Gemini");
    const raw = await json(`${google}/${slug}:generateContent`, {
      method: "POST",
      signal,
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
export class OpenCode {
  private binary = Bun.which("opencode");
  async catalog(): Promise<Catalog> {
    const models: Model[] = [];
    const report = (detail: string): Catalog => ({
      models,
      providers: [{ provider: "opencode", detail }],
    });
    if (!this.binary) return report("Install OpenCode 2 and sign in to use its text-only model.");
    const cwd = await mkdtemp(join(tmpdir(), "bookbind-models-"));
    try {
      const cli = Bun.spawn([this.binary, "models", "--standalone"], {
        cwd,
        env: this.environment(),
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        timeout: 8000,
      });
      const text = await new Response(cli.stdout).text();
      if ((await cli.exited) !== 0) throw new Error("probe failed");
      for (const slug of text.split(/\r?\n/)) {
        if (!/^opencode-go\/[a-z0-9.-]{1,100}$/.test(slug) || /claude|contributor/.test(slug)) continue;
        models.push({ provider: "opencode", id: `opencode:${slug}`, name: slug.slice(12) });
      }
      return report(
        models.length ? "OpenCode Go · Isolated text generation" : "No connected OpenCode Go models.",
      );
    } catch {
      return report("OpenCode is unavailable.");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
  private environment() {
    return {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: process.env.USERPROFILE,
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    };
  }
  async generate(selected: Model, prompt: Instructions, signal: AbortSignal, progress: Progress) {
    if (!this.binary) throw new Rejected("OpenCode is unavailable.");
    const cwd = await mkdtemp(join(tmpdir(), "bookbind-opencode-"));
    try {
      signal.throwIfAborted();
      const password = randomBytes(32).toString("base64url");
      const child = Bun.spawn([this.binary, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
        cwd,
        env: { ...this.environment(), OPENCODE_PASSWORD: password },
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        timeout: 120000,
      });
      const stop = () => child.kill("SIGTERM");
      signal.addEventListener("abort", stop, { once: true });
      const startup = setTimeout(stop, 12000);
      try {
        const reader = child.stdout.getReader();
        let line = "";
        while (!line.includes("\n") && line.length < 500) {
          const { done, value } = await reader.read();
          if (done) break;
          line += new TextDecoder().decode(value);
        }
        const port = /^server listening on http:\/\/127\.0\.0\.1:(\d+)\s/.exec(line)?.[1];
        if (!port) throw new Rejected("Could not start the OpenCode text service.");
        clearTimeout(startup);
        progress("Reading the selected context with OpenCode");
        const url = `http://127.0.0.1:${port}/api`;
        const headers = {
          Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          "Content-Type": "application/json",
        };
        const [providerID, id] = selected.id.slice("opencode:".length).split("/");
        const ready = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        const available = z.object({
          data: z.array(z.object({ id: z.string(), providerID: z.string() })),
        });
        while (true) {
          const list = available.parse(
            await json(`${url}/model`, { headers, signal: ready }, 4 * 1024 * 1024),
          );
          if (list.data.some((entry) => entry.id === id && entry.providerID === providerID)) break;
          await Bun.sleep(200);
        }
        const generate = () =>
          json(`${url}/experimental/generate/text`, {
            method: "POST",
            signal,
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
            await Bun.sleep(250 * (i + 1));
            signal.throwIfAborted();
          }
        }
        return JSON.parse(
          cliAnswer
            .parse(raw)
            .data.text.trim()
            .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ""),
        ) as unknown;
      } finally {
        signal.removeEventListener("abort", stop);
        clearTimeout(startup);
        stop();
        const force = setTimeout(() => child.kill("SIGKILL"), 1200);
        await child.exited;
        clearTimeout(force);
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
