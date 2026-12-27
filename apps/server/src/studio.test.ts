import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentCanon } from "@bookbind/core";
import { encodeBase64Bytes } from "@bookbind/core/artwork";
import { bookCbz } from "@bookbind/core/cbz";
import { diagnose } from "@bookbind/core/compiler";
import type { Command, Scene } from "@bookbind/core/protocol";
import { seriesReport } from "@bookbind/core/series";
import { extract, Providers } from "./agents/providers";
import type { Provider } from "./agents/types";
import { Studio } from "./studio";

const modelId = "local:rules";
const engine: Provider = {
  async catalog() {
    return { providers: [], models: [{ id: modelId, name: "Rules", provider: "local" }] };
  },
  async generate(_model, { task }) {
    if (
      task.skill === "discover" ||
      task.skill === "story-architect" ||
      task.skill === "worldbuild" ||
      task.skill === "character-forge" ||
      task.skill === "reader-simulation"
    )
      return extract(task.text);
    if (task.skill === "continuity-check")
      return { replacement: task.diagnostic.expected, rationale: "This matches the approved fact." };
    if (task.skill === "prose-refine" || task.skill === "dialogue-review")
      return {
        summary: `Editorial review of ${task.title}.`,
        strengths: ["Clear imagery."],
        suggestions: [],
        question: "",
      };
    throw new Error(`Unexpected skill in mock provider: ${task.skill}`);
  },
};
const studios: Studio[] = [];
afterEach(() => {
  for (const studio of studios.splice(0)) studio.close();
});
async function setup(provider = engine) {
  const studio = new Studio(":memory:", provider);
  studios.push(studio);
  const send = (input: Command) => studio.dispatch(input);
  const projectId = (await send({ type: "project.create", format: "Picture book", title: "Moth Wing" }))
    .id;
  const threadId = (await send({ type: "thread.create", projectId, title: "First ideas" })).id;
  const context = { projectId, threadId, modelId };
  await send({ type: "thread.model", ...context });
  const read = () => studio.library.snapshot(projectId);
  return { studio, send, read, context };
}
async function draft() {
  const f = await setup();
  const { context, read, send, studio } = f;
  const { projectId } = context;
  const text = "  Mira has amber eyes. Maybe a night train?\n";
  await send({ type: "idea.submit", ...context, text });
  await studio.idle();
  expect(read().messages[0]?.text).toBe(text);
  const item = read().canon[0];
  if (!item) throw Error("missing character");
  expect(item.status).toBe("proposed");
  const doc = {
    text: "Mira’s eyes were green.",
    marks: [{ type: "italic" as const, from: 17, to: 22 }],
  };
  await send({ type: "scene.create", title: "Departure", projectId, doc });
  const scene = read().scenes[0] as Scene;
  expect(diagnose(doc.text, read().canon)).toEqual([]);
  await send({
    type: "canon.decide",
    projectId,
    entityId: item.id,
    version: item.version,
    status: "approved",
  });
  const issue = diagnose(doc.text, currentCanon(read().canon))[0];
  if (!issue) throw Error("missing issue");
  expect(issue.evidence).toContain("Mira");
  const request = {
    type: "correction.request" as const,
    ...context,
    sceneId: scene.sceneId,
    baseId: scene.id,
    entityId: item.id,
    version: 2,
    from: issue.from,
  };
  const propose = async () => {
    await send(request);
    await studio.idle();
    const change = read().changes.at(-1);
    if (!change) throw Error("missing correction");
    return change.id;
  };
  return { ...f, scene, item, request, propose };
}

test("only the author can accept a correction and restore a prior formatted revision", async () => {
  const { send, read, context, propose, scene } = await draft();
  const { projectId } = context;
  const changeId = await propose();
  expect(read().scenes[0]).toEqual(scene);
  await send({ type: "change.decide", projectId, changeId, decision: "reject" });
  expect(read().scenes[0]).toEqual(scene);
  await expect(
    send({ type: "change.decide", projectId, changeId, decision: "accept" }),
  ).rejects.toThrow();
  const next = await propose();
  await send({ type: "change.decide", projectId, changeId: next, decision: "accept" });
  const corrected = read().scenes[0] as Scene;
  expect(corrected.doc).toEqual({ text: "Mira’s eyes were amber.", marks: scene.doc.marks });
  expect(corrected.changeId).toBe(next);
  await send({
    type: "scene.restore",
    projectId,
    sceneId: scene.sceneId,
    baseId: corrected.id,
    sourceId: scene.id,
  });
  expect(read().scenes[0]?.doc).toEqual(scene.doc);
  expect(read().revisions).toHaveLength(3);
});

test("stale corrections and stale saves cannot replace newer prose", async () => {
  const { send, read, context, scene, propose } = await draft();
  const { projectId } = context;
  const changeId = await propose();
  const edit = {
    type: "scene.save" as const,
    projectId,
    sceneId: scene.sceneId,
    baseId: scene.id,
    title: scene.title,
    doc: { text: "A new story", marks: [] },
  };
  await send(edit);
  await expect(send(edit)).rejects.toThrow();
  await expect(
    send({ type: "change.decide", projectId, changeId, decision: "accept" }),
  ).rejects.toThrow();
  expect(read().scenes[0]?.doc).toEqual(edit.doc);
  expect(read().changes[0]?.status).toBe("outdated");
});

test("an intentional exception invalidates pending edits and fences late checks", async () => {
  const { send, read, context, propose, request } = await draft();
  const changeId = await propose();
  const { projectId } = context;
  await send({
    type: "exception.add",
    projectId,
    sceneId: request.sceneId,
    baseId: request.baseId,
    entityId: request.entityId,
    version: request.version,
    from: request.from,
    reason: "A dream",
  });
  await expect(send(request)).rejects.toThrow();
  await expect(
    send({ type: "change.decide", projectId, changeId, decision: "accept" }),
  ).rejects.toThrow();
  expect(read().revisions).toHaveLength(1);
});
test("cancellation fences late replies and prevents speculative canon", async () => {
  const delay = Promise.withResolvers<unknown>();
  const { send, read, studio, context } = await setup({ ...engine, generate: () => delay.promise });
  const { id: runId } = await send({ type: "idea.submit", ...context, text: "Mira has green eyes." });
  await send({ type: "run.cancel", projectId: context.projectId, runId });
  delay.resolve(extract("Mira has green eyes."));
  await studio.idle();
  expect(read().runs[0]?.status).toBe("cancelled");
  expect(read().messages).toHaveLength(1);
  expect(read().canon).toEqual([]);
});
test("malformed output fails safely and leaves original input recoverable", async () => {
  const { send, read, studio, context } = await setup({
    ...engine,
    async generate() {
      return { status: "approved", path: "/tmp/other" };
    },
  });
  await send({ type: "idea.submit", ...context, text: "Explore this." });
  await studio.idle();
  expect(read().runs[0]?.status).toBe("failed");
  expect(read().messages[0]?.text).toBe("Explore this.");
  expect(read().canon).toEqual([]);
});

test("cancel during slow discovery releases run capacity immediately", async () => {
  const { studio, send, context } = await setup({ ...engine, catalog: () => new Promise(() => {}) });
  for (let i = 0; i < 5; i++) {
    const { id } = await send({ type: "idea.submit", ...context, text: "Hold this thought." });
    await send({ type: "run.cancel", projectId: context.projectId, runId: id });
  }
  await studio.idle();
}, 1000);

test("fork history is pinned at creation even with the same millisecond timestamp", async () => {
  const data: string[] = [];
  const { context, send, studio } = await setup({
    ...engine,
    generate: async (model, job, prompt, signal, progress) => {
      data.push(prompt.data);
      return engine.generate(model, job, prompt, signal, progress);
    },
  });
  const now = Date.now;
  try {
    Date.now = () => 1700012345678;
    await send({ type: "idea.submit", ...context, text: "First idea." });
    await studio.idle();
    const { id: child } = await send({
      type: "thread.create",
      projectId: context.projectId,
      title: "An alternative",
      parentId: context.threadId,
    });
    await send({ type: "idea.submit", ...context, text: "Private later turn." });
    await studio.idle();
    await send({ type: "idea.submit", ...context, threadId: child, text: "In my branch." });
    await studio.idle();
    expect(data.at(-1)).toContain("First idea.");
    expect(data.at(-1)).not.toContain("Private later turn.");
  } finally {
    Date.now = now;
  }
});

test("a deliberate contradiction survives an unrelated edit and snapshot, not a changed assertion", async () => {
  const {
    scene,
    send,
    read,
    request,
    context: { projectId },
  } = await draft();
  const { sceneId } = scene;
  const { id: exceptionId } = await send({
    type: "exception.add",
    projectId,
    sceneId,
    baseId: scene.id,
    entityId: request.entityId,
    version: request.version,
    from: request.from,
    reason: "Disguise",
  });
  const edit = async (baseId: string, text: string) =>
    (
      await send({
        type: "scene.save",
        title: scene.title,
        baseId,
        sceneId,
        projectId,
        doc: { text, marks: [] },
      })
    ).id;
  const changed = `The station was empty. ${scene.doc.text}`;
  const edited = await edit(scene.id, changed);
  const { id: head } = await send({ type: "scene.snapshot", projectId, sceneId, baseId: edited });
  expect(read().exceptions[0]).toMatchObject({
    id: exceptionId,
    from: changed.indexOf("green"),
    baseId: head,
  });
  await expect(send({ ...request, from: changed.indexOf("green"), baseId: head })).rejects.toThrow(
    /intentional/,
  );
  const revised = await edit(head, changed.replace("green", "brown"));
  expect(read().exceptions[0]?.baseId).not.toBe(revised);
});

test("unsent ideas are private, version checked, archived and consumed only on explicit submission", async () => {
  const payloads: string[] = [];
  const { context, send, read, studio } = await setup({
    ...engine,
    generate: async (model, job, prompt, signal, progress) => {
      payloads.push(prompt.data);
      return engine.generate(model, job, prompt, signal, progress);
    },
  });
  const { modelId, projectId, threadId } = context;
  const text = "  Some scattered words…\nThe sound of a drawer.\n";
  const initial = { type: "thread.note" as const, projectId, threadId, baseId: null, text };
  const { id } = await send(initial);
  expect(read().threads[0]?.note).toEqual({ id, text });
  expect(read().runs).toHaveLength(0);
  await expect(send({ ...initial, text: "accidental overwrite" })).rejects.toThrow(/draft/);
  const copy = await send({ type: "project.import", archive: studio.library.export(projectId) });
  expect(studio.library.snapshot(copy.id).threads[0]?.note?.text).toBe(text);
  const { id: other } = await send({
    type: "thread.create",
    projectId,
    title: "Another thread",
    parentId: threadId,
  });
  await send({ type: "idea.submit", projectId, threadId: other, modelId, text: "Mira has gray eyes." });
  await studio.idle();
  expect(payloads[0]).not.toContain("drawer");
  await send({ type: "idea.submit", ...context, text });
  await studio.idle();
  expect(read().threads[0]?.note).toBeUndefined();
  expect(read().messages.some((message) => message.text === text)).toBe(true);
});

test("one atomic settings command cannot silently overwrite newer book or voice decisions", async () => {
  const { context, send, read } = await setup();
  const before = read();
  const settings = {
    type: "project.settings" as const,
    projectId: context.projectId,
    base: { title: before.project.title, format: before.project.format, voice: before.voice },
    title: "A Better Title",
    format: "Short story" as const,
    voice: { sample: "Wind in a bottle.", preferences: "Short phrases." },
  };
  await send(settings);
  await expect(send({ ...settings, title: "Stale" })).rejects.toThrow(/settings/);
  expect(read().project).toMatchObject({ title: settings.title, format: settings.format });
  expect(read().voice).toEqual(settings.voice);
});

test("editorial prose and dialogue reviews require the latest non-empty scene and never mutate prose", async () => {
  const { studio, context, send, read } = await setup(new Providers());
  const emptyId = (await send({ type: "scene.create", projectId: context.projectId, title: "Blank" }))
    .id;
  const emptyHead = read().scenes.find((s) => s.sceneId === emptyId);
  if (!emptyHead) throw new Error("Missing blank scene.");
  await expect(
    send({
      type: "editorial.review",
      ...context,
      sceneId: emptyId,
      baseId: emptyHead.id,
      skill: "prose-refine",
    }),
  ).rejects.toThrow(/at least a few words/i);

  const originalText = "Mira saw that the tide was rising.\n\n“Leave the lantern,” she said.";
  const sceneId = (
    await send({
      type: "scene.create",
      projectId: context.projectId,
      title: "Tidewall",
      doc: { text: originalText, marks: [] },
    })
  ).id;
  const head = read().scenes.find((s) => s.sceneId === sceneId);
  if (!head) throw new Error("Missing scene.");

  await expect(
    send({
      type: "editorial.review",
      ...context,
      sceneId,
      baseId: emptyHead.id,
      skill: "prose-refine",
    }),
  ).rejects.toThrow(/changed/i);

  await send({
    type: "editorial.review",
    ...context,
    sceneId,
    baseId: head.id,
    skill: "prose-refine",
  });
  await studio.idle();
  await send({
    type: "editorial.review",
    ...context,
    sceneId,
    baseId: head.id,
    skill: "dialogue-review",
  });
  await studio.idle();

  const after = read();
  expect(after.scenes.find((s) => s.sceneId === sceneId)?.doc.text).toBe(originalText);
  expect(after.runs.map((r) => [r.skill, r.status])).toEqual([
    ["prose-refine", "completed"],
    ["dialogue-review", "completed"],
  ]);
  expect(after.messages.some((m) => m.role === "agent" && m.text.includes("Offline prose scan"))).toBe(
    true,
  );
  expect(
    after.messages.some((m) => m.role === "agent" && m.text.includes("Offline dialogue scan")),
  ).toBe(true);
});

test("specialized creative skills record their role and beta reader never mutates canon proposals", async () => {
  const { studio, context, send, read } = await setup(new Providers());
  await send({
    type: "idea.submit",
    ...context,
    skill: "story-architect",
    text: "Mira has amber eyes and must cross the frozen river before dawn.",
  });
  await studio.idle();
  await send({
    type: "idea.submit",
    ...context,
    skill: "reader-simulation",
    text: "Sable has blue eyes. The lantern flickered as the pier doors slammed.",
  });
  await studio.idle();
  const snap = read();
  expect(snap.runs.map((r) => [r.skill, r.status])).toEqual([
    ["story-architect", "completed"],
    ["reader-simulation", "completed"],
  ]);
  expect(snap.canon.some((c) => c.name === "Mira")).toBe(true);
  expect(snap.canon.some((c) => c.name === "Sable")).toBe(false);
});

test("illustrated spreads persist, pass preflight, re-key on archive restore, and delete cleanly", async () => {
  const { studio, context, send, read } = await setup();
  const sceneId = (
    await send({
      type: "scene.create",
      projectId: context.projectId,
      title: "Harbor Dawn",
      doc: { text: "Fog rolled over the stone pier.", marks: [] },
    })
  ).id;
  const spreadId = (
    await send({
      type: "spread.create",
      projectId: context.projectId,
      title: "Opening Spread",
      kind: "comic",
      sceneId,
    })
  ).id;
  const created = read().spreads?.find((item) => item.id === spreadId);
  expect(created?.title).toBe("Opening Spread");
  expect(created?.links.scenes[0]?.sceneId).toBe(sceneId);
  if (!created) throw new Error("Missing created spread.");

  await send({
    type: "spread.save",
    projectId: context.projectId,
    spread: { ...created, direction: "rtl" },
    base: created,
  });
  const updated = read().spreads?.find((item) => item.id === spreadId);
  expect(updated?.direction).toBe("rtl");

  // Stale base must fail closed instead of silently clobbering newer edits.
  await expect(
    send({
      type: "spread.save",
      projectId: context.projectId,
      spread: { ...created, title: "Stale write" },
      base: created,
    }),
  ).rejects.toThrow(/changed elsewhere/i);

  // Forged internal references must fail closed.
  if (!updated) throw new Error("Missing updated spread.");
  await expect(
    send({
      type: "spread.save",
      projectId: context.projectId,
      spread: {
        ...updated,
        readingOrder: [...updated.readingOrder, { targetType: "panel", targetId: crypto.randomUUID() }],
      },
      base: updated,
    }),
  ).rejects.toThrow(/unknown item/i);

  const copyId = (
    await send({
      type: "project.import",
      archive: studio.library.export(context.projectId),
    })
  ).id;
  const copiedSpread = studio.library.snapshot(copyId).spreads?.[0];
  expect(copiedSpread?.projectId).toBe(copyId);
  expect(copiedSpread?.direction).toBe("rtl");

  await send({ type: "spread.delete", projectId: context.projectId, spreadId });
  expect(read().spreads).toEqual([]);
});

test("series query detects cross-book continuity issues and canon.inherit imports established entries safely", async () => {
  const { studio, send } = await setup();
  const book1Id = (
    await send({
      type: "project.create",
      title: "The Amber Bell",
      format: "Novel",
      series: "Lantern Cycle",
      volume: 1,
    })
  ).id;
  const book2Id = (
    await send({
      type: "project.create",
      title: "The Iron Tide",
      format: "Novel",
      series: "Lantern Cycle",
      volume: 2,
    })
  ).id;
  const outsideId = (
    await send({
      type: "project.create",
      title: "Standalone Story",
      format: "Novel",
      series: "Other World",
      volume: 1,
    })
  ).id;

  const miraId = (
    await send({
      type: "canon.create",
      projectId: book1Id,
      concept: {
        kind: "character",
        name: "Mira",
        description: "Night courier with amber eyes.",
        facts: [{ key: "eyes", value: "amber" }],
        quote: "",
      },
    })
  ).id;
  await send({
    type: "canon.decide",
    projectId: book1Id,
    entityId: miraId,
    version: 1,
    status: "approved",
  });
  await send({
    type: "canon.decide",
    projectId: book1Id,
    entityId: miraId,
    version: 2,
    status: "locked",
  });

  await send({
    type: "scene.create",
    projectId: book2Id,
    title: "Storm Harbor",
    doc: { text: "Mira stood on the pier. Mira's eyes were green.", marks: [] },
  });

  const before = seriesReport
    .nullable()
    .parse(await studio.query({ method: "series", projectId: book2Id }, crypto.randomUUID()));
  expect(before).not.toBeNull();
  expect(before?.seriesName).toBe("Lantern Cycle");
  expect(before?.volumes.map((v) => [v.title, v.volume])).toEqual([
    ["The Amber Bell", 1],
    ["The Iron Tide", 2],
  ]);
  expect(before?.inheritable.map((e) => e.name)).toEqual(["Mira"]);
  expect(before?.crossBookIssues).toHaveLength(1);
  expect(before?.crossBookIssues[0]?.diagnostic.actual).toBe("green");
  expect(before?.crossBookIssues[0]?.diagnostic.expected).toBe("amber");

  // Cross-series inheritance must fail closed.
  await expect(
    send({
      type: "canon.inherit",
      projectId: outsideId,
      sourceProjectId: book1Id,
      sourceEntityId: miraId,
      sourceVersion: 3,
    }),
  ).rejects.toThrow(/same series/i);

  // Explicit author inheritance copies Mira into Book 2 as an independent approved entry.
  const inheritedId = (
    await send({
      type: "canon.inherit",
      projectId: book2Id,
      sourceProjectId: book1Id,
      sourceEntityId: miraId,
      sourceVersion: 3,
    })
  ).id;
  expect(inheritedId).not.toBe(miraId);
  const book2 = studio.library.snapshot(book2Id);
  const inherited = book2.canon.find((c) => c.id === inheritedId);
  expect(inherited?.status).toBe("approved");
  expect(inherited?.inheritedFrom?.title).toBe("The Amber Bell");

  // Re-inheriting the same name fails closed.
  await expect(
    send({
      type: "canon.inherit",
      projectId: book2Id,
      sourceProjectId: book1Id,
      sourceEntityId: miraId,
      sourceVersion: 3,
    }),
  ).rejects.toThrow(/already uses this name/i);

  // Once inherited, Mira is no longer listed as missing/inheritable.
  const after = seriesReport
    .nullable()
    .parse(await studio.query({ method: "series", projectId: book2Id }, crypto.randomUUID()));
  expect(after?.inheritable).toEqual([]);
});

async function volumes() {
  const { studio, send } = await setup();
  const create = async (volume: number) =>
    (
      await send({
        type: "project.create",
        title: `Book ${volume}`,
        format: "Novel",
        series: "Lantern Cycle",
        volume,
      })
    ).id;
  const source = await create(1),
    target = await create(2);
  const concept = {
    kind: "character" as const,
    name: "Mira Rose",
    description: "Courier",
    facts: [{ key: "eyes" as const, value: "amber" }],
    quote: "",
  };
  const entityId = (await send({ type: "canon.create", projectId: source, concept })).id;
  await send({ type: "canon.decide", projectId: source, entityId, version: 1, status: "approved" });
  const inherit = {
    type: "canon.inherit" as const,
    projectId: target,
    sourceEntityId: entityId,
    sourceProjectId: source,
    sourceVersion: 2,
  };
  const report = async (projectId = target) =>
    seriesReport
      .nullable()
      .parse(await studio.query({ method: "series", projectId }, crypto.randomUUID()));
  return { studio, send, source, target, create, concept, entityId, inherit, report };
}

test("a stale series request cannot revive a deprecated local entity or duplicate an idea", async () => {
  const { send, target, concept, inherit, report } = await volumes();
  expect((await report())?.inheritable).toHaveLength(1);
  const { id: entityId } = await send({
    type: "canon.create",
    projectId: target,
    concept: { ...concept, name: "Mira   Rose" },
  });
  await expect(send(inherit)).rejects.toThrow(/already uses this name/i);
  await send({ type: "canon.decide", projectId: target, entityId, version: 1, status: "deprecated" });
  await expect(send(inherit)).rejects.toThrow(/already uses this name/i);
});
test("restoring an older volume cannot change the live series or feed stale canon to a sequel", async () => {
  const { studio, send, source, entityId, inherit, report } = await volumes();
  const archive = studio.library.export(source);
  await send({ type: "canon.decide", projectId: source, entityId, version: 2, status: "deprecated" });
  const copy = (await send({ type: "project.import", archive })).id;
  expect((await report())?.inheritable).toHaveLength(0);
  expect(await report(copy)).toBeNull();
  await expect(send({ ...inherit, sourceProjectId: copy })).rejects.toThrow(/series/i);
  const { project, voice } = studio.library.snapshot(copy);
  expect(project.series).toBe("Lantern Cycle");
  expect(project.seriesPaused).toBe(true);
  const base = {
    title: project.title,
    format: project.format,
    series: project.series,
    volume: project.volume,
    seriesPaused: true,
    voice,
  };
  await send({ type: "project.settings", projectId: copy, base, ...base, seriesPaused: false });
  expect((await report())?.inheritable[0]?.sourceProjectId).toBe(copy);
});
test("a copy records immutable source identity and survives a backup and a source rename", async () => {
  const { studio, send, source, target, entityId, inherit } = await volumes();
  const { id } = await send(inherit);
  const ref = {
    projectId: source,
    title: "Book 1",
    volume: 1,
    entityId,
    version: 2,
    status: "approved",
    origin: "author",
  } as const;
  const { project, voice } = studio.library.snapshot(source);
  const base = {
    title: project.title,
    format: project.format,
    series: project.series,
    volume: project.volume,
    voice,
  };
  await send({ type: "project.settings", projectId: source, base, ...base, title: "Revised" });
  await send({ type: "canon.decide", projectId: target, entityId: id, version: 1, status: "locked" });
  const archive = studio.library.export(target);
  const copy = await send({ type: "project.import", archive });
  expect(studio.library.snapshot(copy.id).canon.map((entry) => entry.inheritedFrom)).toEqual([ref, ref]);
  const ref2 = archive.book.canon[1]?.inheritedFrom;
  if (!ref2) throw Error("missing provenance");
  ref2.version++;
  await expect(send({ type: "project.import", archive })).rejects.toThrow(/source/i);
});
test("malformed established traits in an archive cannot be used to bypass approval", async () => {
  const { studio, send, source } = await volumes();
  const archive = studio.library.export(source);
  archive.book.canon[1]?.facts.push({ key: "eyes", value: "grey" });
  await expect(send({ type: "project.import", archive })).rejects.toThrow(/one value/);
});
test("a series with over fifty volumes always analyzes the requested target and reports bounds", async () => {
  const { target, create, report } = await volumes();
  for (let n = 3; n <= 51; n++) await create(n);
  const result = await report();
  expect(result?.volumes.some((v) => v.projectId === target)).toBe(true);
  expect(result?.summary.truncated).toBe(true);
  expect(result?.volumes.length).toBe(50);
});
test("series query tracks per-book character progression and clears cross-volume warnings with a transition", async () => {
  const { studio, send, source, target, report } = await volumes();
  await send({
    type: "scene.create",
    projectId: source,
    title: "Storm Pier",
    doc: {
      text: "Mira Rose waited in Lantern Pier. Mira Rose broke her wrist on the rail.",
      marks: [],
    },
  });
  const opening = await send({
    type: "scene.create",
    projectId: target,
    title: "Cold Wake",
    doc: {
      text: "Mira Rose sat in North Harbor. Mira Rose was uninjured at the desk.",
      marks: [],
    },
  });

  const before = await report();
  expect(before?.progression).toHaveLength(1);
  expect(
    before?.progression[0]?.volumes.map((v) => ({ vol: v.volume, injured: v.endsInjured })),
  ).toEqual([
    { vol: 1, injured: true },
    { vol: 2, injured: false },
  ]);
  expect(before?.timelineIssues.map((i) => i.kind)).toEqual([
    "cross-volume-location-jump",
    "cross-volume-injury-reset",
  ]);
  expect(before?.summary.timelineIssueCount).toBe(2);

  const head = studio.library.head(target, opening.id);
  await send({
    type: "scene.save",
    projectId: target,
    sceneId: head.sceneId,
    baseId: head.id,
    title: "Cold Wake",
    doc: {
      text: "Months later, Mira Rose arrived and sat in North Harbor. Mira Rose was uninjured at the desk.",
      marks: [],
    },
  });
  const after = await report();
  expect(after?.timelineIssues).toEqual([]);
  expect(after?.summary.timelineIssueCount).toBe(0);
});
test("binary raster artwork attaches atomically, round-trips through archives, and prunes on removal", async () => {
  const { studio, send } = await setup();
  const projectId = (
    await send({ type: "project.create", title: "Illustrated", format: "Picture book" })
  ).id;
  const spreadId = (
    await send({
      type: "spread.create",
      projectId,
      title: "Opening Harbor",
      kind: "picture-book",
    })
  ).id;

  // Build a genuine valid PNG via bookCbz's cover encoder (zero external fixtures).
  const snap0 = studio.library.snapshot(projectId);
  const spread0 = snap0.spreads?.[0];
  if (!spread0) throw Error("missing spread");
  const coverCbz = bookCbz(snap0);
  // Extract the first PNG inside the STORE ZIP (starts at PNG signature).
  const sigOffset = Buffer.from(coverCbz).indexOf(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const iendOffset = Buffer.from(coverCbz).indexOf(Buffer.from("IEND"), sigOffset);
  const realPng = coverCbz.subarray(sigOffset, iendOffset + 8);
  const dataBase64 = encodeBase64Bytes(realPng);

  // Reject SVG disguised as artwork before touching SQLite.
  await expect(
    send({
      type: "spread.attachAsset",
      projectId,
      spreadId,
      base: spread0,
      panelId: spread0.panels[0]?.id ?? null,
      label: "Bad SVG",
      kind: "artwork",
      origin: "author-original",
      creator: "Author",
      rights: null,
      dataBase64: encodeBase64Bytes(new TextEncoder().encode("<svg><script>alert(1)</script></svg>")),
    }),
  ).rejects.toThrow(/PNG, JPEG, or WebP/);

  // Attach genuine PNG to Panel 1.
  const assetId = (
    await send({
      type: "spread.attachAsset",
      projectId,
      spreadId,
      base: spread0,
      panelId: spread0.panels[0]?.id ?? null,
      label: "Harbor Dusk",
      kind: "artwork",
      origin: "author-original",
      creator: "Author",
      rights: {
        status: "cleared",
        holder: "Author",
        license: "Author original",
        commercialUse: true,
        territories: ["worldwide"],
        attributionRequired: false,
        attributionText: null,
      },
      dataBase64,
    })
  ).id;

  const snap1 = studio.library.snapshot(projectId);
  expect(snap1.assets).toHaveLength(1);
  const attached = snap1.spreads?.[0]?.assets.find((item) => item.id === assetId);
  expect(attached?.mediaType).toBe("image/png");
  expect(attached?.dimensions).toEqual({ widthPx: 480, heightPx: 640 });
  expect(snap1.spreads?.[0]?.layers.some((layer) => layer.assetId === assetId)).toBe(true);

  const hash = attached?.source.contentHash ?? "";
  const fetched = await studio.query(
    { method: "asset", projectId, contentHash: hash },
    crypto.randomUUID(),
  );
  expect(fetched).toMatchObject({
    contentHash: hash,
    mediaType: "image/png",
    widthPx: 480,
    heightPx: 640,
    dataBase64,
  });

  // Archive export & restore preserves binary artwork under the new independent book.
  const exported = studio.library.export(projectId);
  expect(exported.assets).toHaveLength(1);
  const restoredId = (await send({ type: "project.import", archive: exported })).id;
  const restoredAsset = await studio.query(
    { method: "asset", projectId: restoredId, contentHash: hash },
    crypto.randomUUID(),
  );
  expect(restoredAsset).toEqual(fetched);

  // Removing the artwork from the spread prunes the unreferenced binary blob.
  const spread1 = snap1.spreads?.[0];
  if (!spread1) throw Error("missing spread1");
  await send({
    type: "spread.save",
    projectId,
    base: spread1,
    spread: { ...spread1, assets: [], layers: [] },
  });
  expect(studio.library.snapshot(projectId).assets).toBeUndefined();
  await expect(
    studio.query({ method: "asset", projectId, contentHash: hash }, crypto.randomUUID()),
  ).rejects.toThrow(/not found/i);
  // Restored book still owns its independent copy of the blob.
  expect(
    await studio.query(
      { method: "asset", projectId: restoredId, contentHash: hash },
      crypto.randomUUID(),
    ),
  ).toEqual(fetched);

  // spread.save refuses dangling asset references not backed by stored blobs.
  const spread2 = studio.library.snapshot(projectId).spreads?.[0];
  if (!spread2) throw Error("missing spread2");
  await expect(
    send({
      type: "spread.save",
      projectId,
      base: spread2,
      spread: {
        ...spread2,
        assets: [
          {
            id: crypto.randomUUID(),
            kind: "artwork",
            label: "Ghost Art",
            mediaType: "image/png",
            dimensions: { widthPx: 100, heightPx: 100 },
            source: {
              origin: "author-original",
              contentHash: `sha256:${"f".repeat(64)}`,
              creator: "Author",
            },
            rights: null,
          },
        ],
      },
    }),
  ).rejects.toThrow(/not stored/i);
});

test("thread.delegate launches parallel specialist child branches, enforces run caps, and round-trips archives", async () => {
  const { studio, send } = await setup();
  const projectId = (await send({ type: "project.create", title: "Delegated", format: "Novel" })).id;
  const parentId = (await send({ type: "thread.create", projectId, title: "Main brain dump" })).id;
  await send({ type: "thread.model", projectId, threadId: parentId, modelId: "local:rules" });

  // Confirm model mismatch is rejected before creating any child threads.
  await expect(
    send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId: "codex:gpt-6.3-astra",
      roles: ["story-architect", "worldbuild"],
      text: "Mira guards the sunken bell tower.",
    }),
  ).rejects.toThrow(/confirm your selected model/i);

  const batchId = (
    await send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId: "local:rules",
      roles: ["story-architect", "worldbuild", "reader-simulation"],
      text: "Mira has amber eyes and guards the sunken bell tower.",
    })
  ).id;
  await studio.idle();

  const snap = studio.library.snapshot(projectId);
  const children = snap.threads.filter((t) => t.delegated?.batchId === batchId);
  expect(children).toHaveLength(3);
  expect(children.map((t) => t.delegated?.role)).toEqual([
    "story-architect",
    "worldbuild",
    "reader-simulation",
  ]);
  for (const child of children) {
    expect(child.parentId).toBe(parentId);
    expect(child.forkAt).toBe(0);
    const childRuns = snap.runs.filter((r) => r.threadId === child.id);
    expect(childRuns).toHaveLength(1);
    expect(childRuns[0]?.status).toBe("completed");
    const replies = snap.messages.filter((m) => m.threadId === child.id && m.role === "agent");
    expect(replies).toHaveLength(1);
  }
  // Reader simulation never emits canon proposals; other roles remain proposed (never auto-approved).
  const readerChild = children.find((c) => c.delegated?.role === "reader-simulation");
  const readerInput = snap.messages.find((m) => m.threadId === readerChild?.id && m.role === "author");
  expect(snap.canon.some((c) => c.sourceId === readerInput?.id)).toBe(false);
  expect(snap.canon.every((c) => c.status === "proposed")).toBe(true);

  // Archive export and restore preserves the delegated tree cleanly.
  const exported = studio.library.export(projectId);
  const restoredId = (await send({ type: "project.import", archive: exported })).id;
  const restored = studio.library.snapshot(restoredId);
  expect(restored.threads.filter((t) => t.delegated?.batchId === batchId)).toHaveLength(3);
});

test("thread.delegate enforces remaining active run slots and allows cancelling one sibling independently", async () => {
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>();
  const slowProvider = {
    async catalog() {
      return {
        models: [{ id: "local:rules", provider: "local" as const, name: "Offline rules" }],
        providers: [{ provider: "local" as const, detail: "ok" }],
      };
    },
    async generate(_model: unknown, job: { run: { id: string } }, _inst: unknown, signal: AbortSignal) {
      const gate = Promise.withResolvers<unknown>();
      gates.set(job.run.id, gate);
      signal.addEventListener("abort", () => gate.reject(new Error("aborted")), { once: true });
      return gate.promise;
    },
  };
  const { studio, send } = await setup(slowProvider);
  const projectId = (await send({ type: "project.create", title: "Concurrent", format: "Novel" })).id;
  const parentId = (await send({ type: "thread.create", projectId, title: "Root" })).id;
  await send({ type: "thread.model", projectId, threadId: parentId, modelId: "local:rules" });

  // Launch 3 parallel branches (3 of 4 slots taken).
  const batchId = (
    await send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId: "local:rules",
      roles: ["story-architect", "worldbuild", "character-forge"],
      text: "Explore the drowned clockworks.",
    })
  ).id;

  // Trying to launch 2 more branches while 3 are active exceeds the 4-run cap.
  await expect(
    send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId: "local:rules",
      roles: ["discover", "reader-simulation"],
      text: "Second batch.",
    }),
  ).rejects.toThrow(/not enough run slots/i);

  const runningRuns = studio.library.snapshot(projectId).runs.filter((r) => r.status === "running");
  expect(runningRuns).toHaveLength(3);
  const [firstRun, secondRun, thirdRun] = runningRuns;
  if (!firstRun || !secondRun || !thirdRun) throw new Error("missing runs");

  // Cancel only the first sibling; resolve the other two cleanly.
  await send({ type: "run.cancel", projectId, runId: firstRun.id });
  for (const run of [secondRun, thirdRun]) {
    gates.get(run.id)?.resolve({
      reply: `Finished ${run.skill}`,
      question: "What next?",
      proposals: [],
    });
  }
  await studio.idle();

  const finalRuns = studio.library.snapshot(projectId).runs;
  expect(finalRuns.find((r) => r.id === firstRun.id)?.status).toBe("cancelled");
  expect(finalRuns.find((r) => r.id === secondRun.id)?.status).toBe("completed");
  expect(finalRuns.find((r) => r.id === thirdRun.id)?.status).toBe("completed");
  expect(
    studio.library.snapshot(projectId).threads.filter((t) => t.delegated?.batchId === batchId),
  ).toHaveLength(3);
});

test("thread.delegate isolates sibling context, keeps reader-simulation spoiler-free, enforces 200-thread cap, and recovers after restart", async () => {
  // 1. Context isolation + spoiler-free reader simulation.
  const seenPrompts = new Map<string, string>();
  const spyProvider: Provider = {
    async catalog() {
      return { providers: [], models: [{ id: modelId, name: "Rules", provider: "local" }] };
    },
    async generate(_model, job, prompt, signal, progress) {
      seenPrompts.set(job.task.skill, prompt.data);
      return engine.generate(_model, job, prompt, signal, progress);
    },
  };
  const { studio, send, context } = await setup(spyProvider);
  const { projectId, threadId: parentId } = context;

  await send({
    type: "canon.create",
    projectId,
    concept: {
      kind: "character",
      name: "Secret Warden",
      description: "Guards the hidden cellar vault.",
      facts: [{ key: "eyes", value: "violet" }],
      quote: "Secret Warden",
    },
  });
  const warden = studio.library.snapshot(projectId).canon[0];
  if (!warden) throw new Error("missing canon");
  await send({
    type: "canon.decide",
    projectId,
    entityId: warden.id,
    version: warden.version,
    status: "approved",
  });
  await send({
    type: "idea.submit",
    projectId,
    threadId: parentId,
    modelId,
    text: "Parent opening clue before delegation.",
  });
  await studio.idle();

  const batchId1 = (
    await send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId,
      roles: ["story-architect", "worldbuild", "reader-simulation"],
      text: "Inspect the frozen dock scene.",
    })
  ).id;
  await studio.idle();

  const architectData = seenPrompts.get("story-architect") ?? "";
  const readerData = seenPrompts.get("reader-simulation") ?? "";
  expect(architectData).toContain("Parent opening clue before delegation.");
  expect(architectData).toContain("Secret Warden");
  expect(readerData).not.toContain("Secret Warden");
  expect(readerData).not.toContain("Parent opening clue before delegation.");

  // Follow-up turns on sibling branches remain isolated from each other.
  const siblings = studio.library
    .snapshot(projectId)
    .threads.filter((t) => t.delegated?.batchId === batchId1);
  const archChild = siblings.find((t) => t.delegated?.role === "story-architect");
  const worldChild = siblings.find((t) => t.delegated?.role === "worldbuild");
  if (!archChild || !worldChild) throw new Error("missing delegated children");
  await send({
    type: "idea.submit",
    projectId,
    threadId: archChild.id,
    modelId,
    skill: "story-architect",
    text: "Architect-only twist about the iron lighthouse.",
  });
  await studio.idle();
  await send({
    type: "idea.submit",
    projectId,
    threadId: worldChild.id,
    modelId,
    skill: "worldbuild",
    text: "Worldbuilder follow-up on sea salt.",
  });
  await studio.idle();
  expect(seenPrompts.get("worldbuild") ?? "").toContain("Parent opening clue before delegation.");
  expect(seenPrompts.get("worldbuild") ?? "").not.toContain(
    "Architect-only twist about the iron lighthouse.",
  );

  // 2. 200-thread cap rejects a delegation batch atomically before creating any child threads.
  for (let i = studio.library.snapshot(projectId).threads.length; i < 199; i++) {
    await send({ type: "thread.create", projectId, title: `Thread ${i}` });
  }
  expect(studio.library.snapshot(projectId).threads).toHaveLength(199);
  await expect(
    send({
      type: "thread.delegate",
      projectId,
      parentThreadId: parentId,
      modelId,
      roles: ["story-architect", "worldbuild"],
      text: "Would exceed 200 threads.",
    }),
  ).rejects.toThrow(/200-thread limit/i);
  expect(studio.library.snapshot(projectId).threads).toHaveLength(199);

  // 3. Cold-start SQLite restart marks in-flight delegated runs as interrupted.
  const dir = mkdtempSync(join(tmpdir(), "bookbind-delegate-crash-"));
  const dbPath = join(dir, "studio.sqlite");
  try {
    const hanging: Provider = {
      async catalog() {
        return { providers: [], models: [{ id: modelId, name: "Rules", provider: "local" }] };
      },
      async generate() {
        return new Promise(() => {});
      },
    };
    const before = new Studio(dbPath, hanging);
    const pId = (await before.dispatch({ type: "project.create", title: "Crash", format: "Novel" })).id;
    const tId = (await before.dispatch({ type: "thread.create", projectId: pId, title: "Root" })).id;
    await before.dispatch({ type: "thread.model", projectId: pId, threadId: tId, modelId });
    const batchId = (
      await before.dispatch({
        type: "thread.delegate",
        projectId: pId,
        parentThreadId: tId,
        modelId,
        roles: ["story-architect", "worldbuild"],
        text: "Mid-flight before crash.",
      })
    ).id;
    expect(before.library.snapshot(pId).runs.every((r) => r.status === "running")).toBe(true);
    before.close();

    const after = new Studio(dbPath, engine);
    try {
      const recovered = after.library.snapshot(pId);
      const recoveredChildren = recovered.threads.filter((t) => t.delegated?.batchId === batchId);
      expect(recoveredChildren).toHaveLength(2);
      expect(recovered.runs).toHaveLength(2);
      expect(recovered.runs.every((r) => r.status === "interrupted")).toBe(true);
      expect(recovered.messages.filter((m) => m.role === "author")).toHaveLength(2);
    } finally {
      after.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
