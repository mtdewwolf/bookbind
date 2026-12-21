import { expect, spyOn, test } from "bun:test";
import type { Catalog, Model } from "@bookbind/core/protocol";
import { extract, Providers } from "./providers";
import { discovery, type Job } from "./types";

test("offline capture preserves source wording and separates named characters", () => {
  const note = "Mira has green eyes and black hair. Sol is 19 years old. Sol's eyes are brown.";
  const result = discovery.parse(extract(note));
  expect(result.proposals.map((x) => x.name)).toEqual(["Mira", "Sol"]);
  expect(result.proposals[0]?.facts).toContainEqual({ key: "eyes", value: "green" });
  expect(result.proposals[0]?.facts).toContainEqual({ key: "hair", value: "black" });
  expect(result.proposals[1]?.facts).toContainEqual({ key: "age", value: "19" });
  for (const proposal of result.proposals) expect(note).toContain(proposal.quote);
});
test("ambiguous input prompts a question instead of invented character facts", () => {
  expect(extract("Everything is disappearing. What remains?").proposals).toEqual([]);
  expect(extract("Mira has no green eyes.").proposals).toEqual([]);
});

const model = { provider: "local", id: "local:rules", name: "Offline rules" } as const;
const prompt = { data: "", system: "", schema: {} };
const job = {
  book: {
    project: {
      id: crypto.randomUUID(),
      title: "Synthetic",
      format: "Novel",
      createdAt: 0,
      updatedAt: 0,
    },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
  },
  run: {
    id: crypto.randomUUID(),
    threadId: crypto.randomUUID(),
    modelId: model.id,
    skill: "discover",
    createdAt: 0,
    status: "running",
    error: null,
    finishedAt: null,
    inputId: crypto.randomUUID(),
  },
  task: { skill: "discover", text: "Mira has green eyes." },
} satisfies Job;
const catalog: Catalog = { models: [model], providers: [] };

test("dispatch requires a matching pair of discovered model ID and provider", async () => {
  const providers = new Providers();
  spyOn(providers, "catalog").mockResolvedValue(catalog);
  const signal = new AbortController().signal;
  const mismatch: Model = { ...model, provider: "gemini" };
  await expect(providers.generate(mismatch, job, prompt, signal, () => {})).rejects.toThrow(
    "This model is unavailable.",
  );
  await expect(providers.generate(model, job, prompt, signal, () => {})).resolves.toEqual(
    extract(job.task.text),
  );
});

test("a generation can cancel while another caller is awaiting shared discovery", async () => {
  const providers = new Providers();
  const pending = Promise.withResolvers<Catalog>();
  spyOn(providers, "catalog").mockReturnValue(pending.promise);
  const controller = new AbortController();
  const cancelled = providers
    .generate(model, job, prompt, controller.signal, () => {})
    .catch((error) => error);
  const other = providers.generate(model, job, prompt, new AbortController().signal, () => {});
  controller.abort();
  try {
    expect(await Promise.race([cancelled, Bun.sleep(100).then(() => "waiting for discovery")])).toBe(
      controller.signal.reason,
    );
  } finally {
    pending.resolve(catalog);
    await other;
  }
});
