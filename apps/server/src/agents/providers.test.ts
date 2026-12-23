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

test("catalog(true) bypasses the 60-second discovery cache for live refreshes", async () => {
  const providers = new Providers();
  const internal = providers as unknown as {
    antigravity: { catalog: () => Promise<Catalog> };
    codex: { catalog: () => Promise<Catalog> };
    gemini: { catalog: () => Promise<Catalog> };
    opencode: { catalog: () => Promise<Catalog> };
  };
  let probes = 0;
  spyOn(internal.antigravity, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "antigravity", detail: "none" }],
  });
  spyOn(internal.codex, "catalog").mockImplementation(async () => {
    probes++;
    return {
      models:
        probes > 1 ? [{ id: "codex:gpt-6.3-astra", provider: "codex", name: "gpt-6.3-astra" }] : [],
      providers: [{ provider: "codex", detail: `probe-${probes}` }],
    };
  });
  spyOn(internal.gemini, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "gemini", detail: "none" }],
  });
  spyOn(internal.opencode, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "opencode", detail: "none" }],
  });

  const first = await providers.catalog();
  expect(probes).toBe(1);
  expect(first.models.map((item) => item.id)).toEqual(["local:rules"]);

  const cached = await providers.catalog();
  expect(probes).toBe(1);
  expect(cached).toEqual(first);

  const refreshed = await providers.catalog(true);
  expect(probes).toBe(2);
  expect(refreshed.models.map((item) => item.id)).toEqual(["codex:gpt-6.3-astra", "local:rules"]);
});

test("overlapping forced catalog refreshes coalesce onto a single in-flight probe", async () => {
  const providers = new Providers();
  const internal = providers as unknown as {
    antigravity: { catalog: () => Promise<Catalog> };
    codex: { catalog: () => Promise<Catalog> };
    gemini: { catalog: () => Promise<Catalog> };
    opencode: { catalog: () => Promise<Catalog> };
  };
  let probes = 0;
  const gate = Promise.withResolvers<Catalog>();
  spyOn(internal.antigravity, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "antigravity", detail: "none" }],
  });
  spyOn(internal.codex, "catalog").mockImplementation(() => {
    probes++;
    return gate.promise;
  });
  spyOn(internal.gemini, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "gemini", detail: "none" }],
  });
  spyOn(internal.opencode, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "opencode", detail: "none" }],
  });

  const a = providers.catalog(true);
  const b = providers.catalog(true);
  expect(probes).toBe(1);
  gate.resolve({
    models: [{ id: "codex:gpt-6.3-astra", provider: "codex", name: "gpt-6.3-astra" }],
    providers: [{ provider: "codex", detail: "ok" }],
  });
  const [resA, resB] = await Promise.all([a, b]);
  expect(resA).toEqual(resB);
  expect(probes).toBe(1);
});

test("setConfig invalidates an in-flight catalog probe so newer queries observe updated settings", async () => {
  const providers = new Providers();
  const internal = providers as unknown as {
    antigravity: { catalog: () => Promise<Catalog> };
    codex: { catalog: () => Promise<Catalog> };
    gemini: { catalog: () => Promise<Catalog> };
    opencode: { catalog: () => Promise<Catalog> };
  };
  let probes = 0;
  const firstGate = Promise.withResolvers<Catalog>();
  spyOn(internal.antigravity, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "antigravity", detail: "none" }],
  });
  spyOn(internal.codex, "catalog").mockImplementation(async () => {
    probes++;
    if (probes === 1) return firstGate.promise;
    return {
      models: [{ id: "codex:gpt-6.3-astra", provider: "codex", name: "gpt-6.3-astra" }],
      providers: [{ provider: "codex", detail: "fresh" }],
    };
  });
  spyOn(internal.gemini, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "gemini", detail: "none" }],
  });
  spyOn(internal.opencode, "catalog").mockResolvedValue({
    models: [],
    providers: [{ provider: "opencode", detail: "none" }],
  });

  const stale = providers.catalog(true);
  expect(probes).toBe(1);
  providers.setConfig({ acpAgents: [] });
  const fresh = await providers.catalog(true);
  expect(probes).toBe(2);
  expect(fresh.models.map((item) => item.id)).toEqual(["codex:gpt-6.3-astra", "local:rules"]);
  firstGate.resolve({ models: [], providers: [{ provider: "codex", detail: "stale" }] });
  await stale;
});
