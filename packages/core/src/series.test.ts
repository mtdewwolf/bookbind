import { expect, test } from "bun:test";
import { diagnose } from "./compiler";
import type { Canon, Fact } from "./index";
import type { Scene, Snapshot } from "./protocol";
import {
  analyzeSeries,
  crossBookIssue,
  inheritableCanonEntry,
  seriesCanonConflict,
  seriesCharacterProgression,
  seriesReport,
  seriesSharedEntity,
  seriesTimelineIssue,
  seriesVolumeSummary,
} from "./series";

type Exception = Snapshot["exceptions"][number];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function uuid(): string {
  return crypto.randomUUID();
}

function fixed(suffix: string): string {
  return `00000000-0000-4000-8000-${"0".repeat(12 - suffix.length)}${suffix}`;
}

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`missing item at ${index}`);
  return value;
}

function entry(options: {
  id?: string;
  name: string;
  kind?: Canon["kind"];
  status?: Canon["status"];
  facts?: Fact[];
  version?: number;
}): Canon {
  return {
    id: options.id ?? uuid(),
    version: options.version ?? 1,
    status: options.status ?? "approved",
    sourceId: null,
    createdAt: 0,
    origin: "author",
    kind: options.kind ?? "character",
    name: options.name,
    description: `A ${options.kind ?? "character"} named ${options.name}.`,
    facts: options.facts ?? [],
    quote: options.name,
  };
}

function scene(options: { id?: string; sceneId?: string; title?: string; text: string }): Scene {
  return {
    id: options.id ?? uuid(),
    sceneId: options.sceneId ?? uuid(),
    parentId: null,
    sourceId: null,
    createdAt: 0,
    title: options.title ?? "Scene",
    reason: "created",
    changeId: null,
    words: options.text.match(/\S+/gu)?.length ?? 0,
    doc: { text: options.text, marks: [] },
  };
}

function book(options: {
  projectId?: string;
  title?: string;
  createdAt?: number;
  canon?: Canon[];
  scenes?: Scene[];
  exceptions?: Exception[];
}): Snapshot {
  const createdAt = options.createdAt ?? 0;
  return {
    project: {
      id: options.projectId ?? uuid(),
      title: options.title ?? "Book",
      format: "Novel",
      createdAt,
      updatedAt: createdAt,
    },
    threads: [],
    messages: [],
    runs: [],
    canon: options.canon ?? [],
    changes: [],
    exceptions: options.exceptions ?? [],
    voice: { preferences: "", sample: "" },
    scenes: options.scenes ?? [],
    revisions: [],
    sequence: 0,
  };
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Volume ordering
// ---------------------------------------------------------------------------

test("sorts volumes by number ascending with nulls last and deterministic tie-breaks", () => {
  const v1 = book({ projectId: fixed("1"), createdAt: 100 });
  const v1Later = book({ projectId: fixed("4"), createdAt: 500 });
  const v2 = book({ projectId: fixed("2"), createdAt: 100 });
  const v3 = book({ projectId: fixed("3"), createdAt: 50 });
  const nullA = book({ projectId: fixed("a"), createdAt: 10 });
  const nullB = book({ projectId: fixed("b"), createdAt: 10 });
  const nullC = book({ projectId: fixed("c"), createdAt: 10 });
  const nullLate = book({ projectId: fixed("d"), createdAt: 90 });

  const report = analyzeSeries(
    "Ties",
    [
      { book: v3, volume: 3 },
      { book: nullLate, volume: null },
      { book: v1, volume: 1 },
      { book: nullC, volume: 0 },
      { book: v2, volume: 2 },
      { book: nullA, volume: null },
      { book: nullB, volume: 2.5 },
      { book: v1Later, volume: 1 },
    ],
    uuid(),
  );

  // volume 1 tie broken by createdAt (100 before 500), then nulls by
  // createdAt and project id; volume 0 and 2.5 count as null.
  expect(report.volumes.map((volume) => volume.projectId)).toEqual([
    fixed("1"),
    fixed("4"),
    fixed("2"),
    fixed("3"),
    fixed("a"),
    fixed("b"),
    fixed("c"),
    fixed("d"),
  ]);
  expect(report.volumes.map((volume) => volume.volume)).toEqual([1, 1, 2, 3, null, null, null, null]);
});

test("summarizes each volume with scenes, words and established canon counts", () => {
  const miraId = uuid();
  const miraV1 = entry({ id: miraId, name: "Mira", status: "idea", version: 1 });
  const miraV2 = entry({
    id: miraId,
    name: "Mira",
    status: "locked",
    version: 2,
    facts: [{ key: "eyes", value: "green" }],
  });
  const rook = entry({ name: "Rook", status: "approved" });
  const vane = entry({ name: "Vane", status: "deprecated" });

  const report = analyzeSeries(
    "Counts",
    [
      {
        volume: 1,
        book: book({
          canon: [miraV1, miraV2, rook, vane],
          scenes: [scene({ text: "Alpha beta gamma" }), scene({ text: "Delta" })],
        }),
      },
    ],
    uuid(),
  );

  expect(report.volumes).toHaveLength(1);
  const volume = at(report.volumes, 0);
  expect(volume.sceneCount).toBe(2);
  expect(volume.wordCount).toBe(4);
  expect(volume.establishedCount).toBe(2); // current Mira v2 (locked) + Rook; Vane deprecated
  expect(report.summary.volumeCount).toBe(1);
  expect(report.summary.totalWords).toBe(4);
});

// ---------------------------------------------------------------------------
// Shared entities
// ---------------------------------------------------------------------------

test("merges shared entities with locked precedence, deduplicated facts and volume ids", () => {
  const amberApproved = entry({
    name: "Amber",
    status: "approved",
    facts: [{ key: "eyes", value: "green" }],
  });
  const amberLocked = entry({
    name: "AMBER",
    status: "locked",
    facts: [
      { key: "eyes", value: "GREEN" },
      { key: "hair", value: "black" },
    ],
  });

  const report = analyzeSeries(
    "Shared",
    [
      { volume: 1, book: book({ projectId: fixed("1"), canon: [amberApproved] }) },
      { volume: 2, book: book({ projectId: fixed("2"), canon: [amberLocked] }) },
    ],
    uuid(),
  );

  expect(report.sharedEntities).toHaveLength(1);
  const shared = at(report.sharedEntities, 0);
  expect(shared.name).toBe("AMBER"); // locked entry in the later volume wins
  expect(shared.kind).toBe("character");
  expect(shared.locked).toBe(true);
  expect(shared.volumeIds).toEqual([fixed("1"), fixed("2")]);
  expect(shared.facts).toEqual([
    { key: "eyes", value: "GREEN" }, // locked facts first
    { key: "hair", value: "black" },
    // approved "green" is a case-insensitive duplicate and is dropped
  ]);
});

test("caps merged shared facts at twelve", () => {
  const facts: Fact[] = Array.from({ length: 12 }, (_, index) => ({
    key: "detail",
    value: `fact ${index + 1}`,
  }));
  const first = entry({ name: "Factsy", status: "locked", facts });
  const second = entry({
    name: "factsy",
    status: "approved",
    facts: [{ key: "detail", value: "fact 13" }],
  });

  const report = analyzeSeries(
    "Capped",
    [
      { volume: 1, book: book({ canon: [first] }) },
      { volume: 2, book: book({ canon: [second] }) },
    ],
    uuid(),
  );

  const shared = at(report.sharedEntities, 0);
  expect(shared.facts).toHaveLength(12);
  expect(shared.facts.every((fact) => fact.value.startsWith("fact "))).toBe(true);
  expect(shared.facts.some((fact) => fact.value === "fact 13")).toBe(false);
});

test("sorts shared entities locked first, then by volume count, then name", () => {
  const ada = entry({ name: "Ada", status: "locked", facts: [{ key: "eyes", value: "green" }] });
  const bree1 = entry({ name: "Bree", facts: [{ key: "eyes", value: "green" }] });
  const bree2 = entry({ name: "bree", facts: [{ key: "eyes", value: "green" }] });
  const bree3 = entry({ name: "BREE", facts: [{ key: "eyes", value: "green" }] });
  const cleo1 = entry({ name: "Cleo", facts: [{ key: "hair", value: "black" }] });
  const cleo2 = entry({ name: "cleo", facts: [{ key: "hair", value: "black" }] });

  const report = analyzeSeries(
    "Order",
    [
      { volume: 1, book: book({ canon: [bree1, cleo1] }) },
      { volume: 2, book: book({ canon: [bree2, cleo2, ada] }) },
      { volume: 3, book: book({ canon: [bree3] }) },
    ],
    uuid(),
  );

  expect(report.sharedEntities.map((entity) => entity.name)).toEqual(["Ada", "Bree", "Cleo"]);
  expect(at(report.sharedEntities, 1).volumeIds).toHaveLength(3);
  expect(report.conflicts).toHaveLength(0); // identical normalized values everywhere
});

test("keeps same-name entities of different kinds in separate groups", () => {
  const character = entry({ name: "Haven", kind: "character", facts: [{ key: "age", value: "30" }] });
  const place = entry({
    name: "haven",
    kind: "location",
    facts: [{ key: "detail", value: "a port city" }],
  });

  const report = analyzeSeries(
    "Kinds",
    [
      { volume: 1, book: book({ canon: [character] }) },
      { volume: 2, book: book({ canon: [place] }) },
    ],
    uuid(),
  );

  expect(report.sharedEntities).toHaveLength(2);
  expect(report.sharedEntities.some((entity) => entity.kind === "location")).toBe(true);
  expect(report.conflicts).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// Cross-book canon conflicts
// ---------------------------------------------------------------------------

test("flags locked-versus-approved fact conflicts as errors", () => {
  const one = entry({
    name: "Mira",
    status: "locked",
    facts: [{ key: "eyes", value: "green" }],
  });
  const two = entry({
    name: "mira",
    status: "approved",
    facts: [{ key: "eyes", value: "blue" }],
  });
  const first = book({ projectId: fixed("1"), title: "Book One", canon: [one] });
  const second = book({ projectId: fixed("2"), title: "Book Two", canon: [two] });

  const report = analyzeSeries(
    "Conflict",
    [
      { volume: 1, book: first },
      { volume: 2, book: second },
    ],
    uuid(),
  );

  expect(report.conflicts).toHaveLength(1);
  const conflict = at(report.conflicts, 0);
  expect(conflict.entityName).toBe("Mira");
  expect(conflict.kind).toBe("character");
  expect(conflict.factKey).toBe("eyes");
  expect(conflict.severity).toBe("error");
  expect(conflict.volumes).toEqual([
    { projectId: fixed("1"), bookTitle: "Book One", entityId: one.id, status: "locked", value: "green" },
    {
      projectId: fixed("2"),
      bookTitle: "Book Two",
      entityId: two.id,
      status: "approved",
      value: "blue",
    },
  ]);
});

test("flags approved-only fact conflicts as warnings, and locked on either side as errors", () => {
  const warnA = entry({ name: "Nell", facts: [{ key: "hair", value: "brown" }] });
  const warnB = entry({ name: "nell", facts: [{ key: "hair", value: "hazel" }] });
  const errA = entry({ name: "Rill", facts: [{ key: "age", value: "16" }] });
  const errB = entry({ name: "rill", status: "locked", facts: [{ key: "age", value: "19" }] });

  const report = analyzeSeries(
    "Mixed",
    [
      { volume: 1, book: book({ canon: [warnA, errA] }) },
      { volume: 2, book: book({ canon: [warnB, errB] }) },
    ],
    uuid(),
  );

  expect(report.conflicts).toHaveLength(2);
  // errors first, then entityName asc; the display name comes from the
  // highest-authority entry, which is the locked "rill" in volume 2
  expect(at(report.conflicts, 0).entityName).toBe("rill");
  expect(at(report.conflicts, 0).severity).toBe("error");
  expect(at(report.conflicts, 1).entityName).toBe("Nell");
  expect(at(report.conflicts, 1).severity).toBe("warning");
});

test("does not conflict on case or whitespace differences in values", () => {
  const one = entry({ name: "Mira", facts: [{ key: "eyes", value: "Amber" }] });
  const two = entry({ name: "MIRA", facts: [{ key: "eyes", value: "  amber  " }] });

  const report = analyzeSeries(
    "Same",
    [
      { volume: 1, book: book({ canon: [one] }) },
      { volume: 2, book: book({ canon: [two] }) },
    ],
    uuid(),
  );

  expect(report.conflicts).toHaveLength(0); // conflict comparison trims and lowercases
  const shared = at(report.sharedEntities, 0);
  expect(shared.name).toBe("Mira"); // earliest volume wins at equal authority
  // fact merging is case-insensitive but character-exact, so the whitespace
  // variant survives as its own (trimmed) fact
  expect(shared.facts).toEqual([
    { key: "eyes", value: "Amber" },
    { key: "eyes", value: "amber" },
  ]);
});

// ---------------------------------------------------------------------------
// Inheritable canon
// ---------------------------------------------------------------------------

test("suggests locked canon over approved and excludes entities the target already has", () => {
  const miraApproved = entry({
    name: "Mira",
    status: "approved",
    facts: [{ key: "eyes", value: "green" }],
  });
  const miraLocked = entry({
    name: "Mira",
    status: "locked",
    facts: [{ key: "eyes", value: "green" }],
  });
  const rook = entry({ name: "Rook", status: "approved" });
  const sable = entry({ name: "Sable", status: "approved" });
  const rookDeprecated = entry({ name: "Rook", status: "deprecated" });
  const thornProposed = entry({ name: "Thorn", status: "proposed" });

  const target = book({
    projectId: fixed("9"),
    title: "Book Three",
    canon: [sable, rookDeprecated, thornProposed],
  });

  const report = analyzeSeries(
    "Inherit",
    [
      // volume 1 (earliest) has only the approved Mira; the locked Mira lives
      // in volume 2 and must still win the source selection.
      { volume: 1, book: book({ projectId: fixed("1"), canon: [miraApproved, rook] }) },
      { volume: 2, book: book({ projectId: fixed("2"), title: "Book Two", canon: [miraLocked] }) },
      { volume: 3, book: target },
    ],
    fixed("9"),
  );

  expect(report.inheritable).toHaveLength(1);
  const inheritable = at(report.inheritable, 0);
  expect(inheritable.name).toBe("Mira");
  expect(inheritable.status).toBe("locked");
  expect(inheritable.entityId).toBe(miraLocked.id);
  expect(inheritable.sourceProjectId).toBe(fixed("2"));
  expect(inheritable.sourceBookTitle).toBe("Book Two");
  expect(inheritable.sourceVolume).toBe(2);
  expect(inheritable.facts).toEqual([{ key: "eyes", value: "green" }]);
  // Rook is deprecated in the target, Sable and Thorn are already defined there
  expect(report.inheritable.some((item) => item.name === "Rook")).toBe(false);
  expect(report.inheritable.some((item) => item.name === "Sable")).toBe(false);
  expect(report.inheritable.some((item) => item.name === "Thorn")).toBe(false);
});

test("treats every established group as inheritable when the target book is absent", () => {
  const mira = entry({ name: "Mira", status: "locked" });
  const rook = entry({ name: "Rook", status: "approved" });

  const report = analyzeSeries(
    "New Book",
    [
      { volume: 1, book: book({ projectId: fixed("1"), canon: [mira, rook] }) },
      { volume: 2, book: book({ projectId: fixed("2"), canon: [] }) },
    ],
    fixed("f"), // not part of the series yet
  );

  expect(report.inheritable.map((item) => item.name)).toEqual(["Mira", "Rook"]);
  expect(report.crossBookIssues).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// Cross-book continuity issues
// ---------------------------------------------------------------------------

const CONTINUITY_TEXT = "Mira's eyes were blue. Mira sat in Ironhaven. Mira's right wrist was sprained.";

function continuityFixture() {
  const mira = entry({
    name: "Mira",
    status: "locked",
    facts: [
      { key: "eyes", value: "green" },
      { key: "location", value: "Ravenmoor" },
      { key: "injury", value: "left wrist" },
    ],
  });
  const sourceBook = book({
    projectId: fixed("1"),
    title: "Book One",
    canon: [mira],
  });
  const targetScene = scene({
    sceneId: fixed("5"),
    id: fixed("6"),
    title: "Arrival",
    text: CONTINUITY_TEXT,
  });
  const targetBook = book({
    projectId: fixed("2"),
    title: "Book Two",
    canon: [],
    scenes: [targetScene],
  });
  return { mira, sourceBook, targetBook, targetScene };
}

test("detects Book 2 contradictions against Book 1's locked canon", () => {
  const { mira, sourceBook, targetBook } = continuityFixture();

  const report = analyzeSeries(
    "Continuity",
    [
      { volume: 1, book: sourceBook },
      { volume: 2, book: targetBook },
    ],
    fixed("2"),
  );

  expect(report.inheritable).toHaveLength(1);
  expect(at(report.inheritable, 0).name).toBe("Mira");

  expect(report.crossBookIssues).toHaveLength(3);
  const keys = report.crossBookIssues.map((issue) => issue.diagnostic.key);
  expect(keys).toEqual(["eyes", "location", "injury"]); // diagnose order is by offset
  for (const issue of report.crossBookIssues) {
    expect(issue.targetProjectId).toBe(fixed("2"));
    expect(issue.targetBookTitle).toBe("Book Two");
    expect(issue.sceneId).toBe(fixed("5"));
    expect(issue.sceneTitle).toBe("Arrival");
    expect(issue.sourceProjectId).toBe(fixed("1"));
    expect(issue.sourceBookTitle).toBe("Book One");
    expect(issue.entityName).toBe("Mira");
    expect(issue.diagnostic.severity).toBe("error"); // locked canon
    expect(issue.diagnostic.entityId).toBe(mira.id);
  }
  const eyes = at(report.crossBookIssues, 0);
  expect(eyes.diagnostic.actual).toBe("blue");
  expect(eyes.diagnostic.expected).toBe("green");
  const location = at(report.crossBookIssues, 1);
  expect(location.diagnostic.actual).toBe("Ironhaven");
  expect(location.diagnostic.expected).toBe("Ravenmoor");
  const injury = at(report.crossBookIssues, 2);
  expect(injury.diagnostic.actual).toBe("right");
  expect(injury.diagnostic.expected).toBe("left");

  expect(report.summary.volumeCount).toBe(2);
  expect(report.summary.sharedEntityCount).toBe(report.sharedEntities.length);
  expect(report.summary.conflictCount).toBe(0); // Mira exists only in Book 1
  expect(report.summary.inheritableCount).toBe(1);
  expect(report.summary.crossBookIssueCount).toBe(3);
});

test("honors target-book exceptions when surfacing cross-book issues", () => {
  const { mira, sourceBook, targetBook, targetScene } = continuityFixture();
  const findings = diagnose(CONTINUITY_TEXT, [mira]);
  const eyes = findings.find((finding) => finding.key === "eyes");
  if (!eyes) throw new Error("expected an eyes finding");

  const exception: Exception = {
    id: uuid(),
    sceneId: targetScene.sceneId,
    baseId: targetScene.id,
    from: eyes.from,
    entityId: mira.id,
    version: mira.version,
    reason: "Flashback dream sequence",
    createdAt: 0,
  };
  const withException = { ...targetBook, exceptions: [exception] };

  const report = analyzeSeries(
    "Excepted",
    [
      { volume: 1, book: sourceBook },
      { volume: 2, book: withException },
    ],
    fixed("2"),
  );

  expect(report.crossBookIssues).toHaveLength(2);
  expect(report.crossBookIssues.some((issue) => issue.diagnostic.key === "eyes")).toBe(false);
  expect(report.crossBookIssues.map((issue) => issue.diagnostic.key)).toEqual(["location", "injury"]);
});

// ---------------------------------------------------------------------------
// Empty and single-volume series
// ---------------------------------------------------------------------------

test("empty series yields an empty, schema-valid report", () => {
  const report = analyzeSeries("Empty", [], uuid());
  expect(report.volumes).toEqual([]);
  expect(report.sharedEntities).toEqual([]);
  expect(report.conflicts).toEqual([]);
  expect(report.inheritable).toEqual([]);
  expect(report.crossBookIssues).toEqual([]);
  expect(report.progression).toEqual([]);
  expect(report.timelineIssues).toEqual([]);
  expect(report.summary).toEqual({
    volumeCount: 0,
    totalWords: 0,
    sharedEntityCount: 0,
    conflictCount: 0,
    inheritableCount: 0,
    crossBookIssueCount: 0,
    timelineIssueCount: 0,
    truncated: false,
  });
  expect(seriesReport.safeParse(report).success).toBe(true);
});

test("reports truncation only when a display limit hid volumes or findings", () => {
  // Volume cap: fifty-one volumes in, fifty reported, and the author is told.
  const many = Array.from({ length: 51 }, (_, index) => ({
    volume: index + 1,
    book: book({
      projectId: fixed(String(100 + index)),
      canon: [entry({ name: `Hero ${index}` })],
    }),
  }));
  const capped = analyzeSeries("Long", many, fixed("100"));
  expect(capped.summary.volumeCount).toBe(50);
  expect(capped.volumes).toHaveLength(50);
  expect(capped.summary.truncated).toBe(true);
  expect(capped.volumes.some((volume) => volume.projectId === fixed("100"))).toBe(true);
  expect(seriesReport.safeParse(capped).success).toBe(true);

  // One volume fewer fits exactly, so nothing was hidden.
  const fits = analyzeSeries("Long", many.slice(0, 50), fixed("100"));
  expect(fits.summary.volumeCount).toBe(50);
  expect(fits.summary.truncated).toBe(false);

  // Finding cap: each continuity scene yields three findings. Seventy-eight fit;
  // eighty-one stop the scan at eighty and later scenes go uncompared.
  const { sourceBook, targetBook } = continuityFixture();
  const scenes = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      scene({
        id: fixed(String(200 + index)),
        sceneId: fixed(String(300 + index)),
        text: CONTINUITY_TEXT,
      }),
    );
  const against = (count: number) =>
    analyzeSeries(
      "Capped",
      [
        { volume: 1, book: sourceBook },
        { volume: 2, book: { ...targetBook, scenes: scenes(count) } },
      ],
      fixed("2"),
    );
  const under = against(26);
  expect(under.summary.crossBookIssueCount).toBe(78);
  expect(under.summary.truncated).toBe(false);
  const over = against(27);
  expect(over.summary.crossBookIssueCount).toBe(80);
  expect(over.crossBookIssues).toHaveLength(80);
  expect(over.summary.truncated).toBe(true);
});

test("single-volume series shares within one volume and inherits nothing", () => {
  const mira = entry({ name: "Mira", status: "locked", facts: [{ key: "eyes", value: "green" }] });
  const rook = entry({ name: "Rook", status: "approved" });
  const solo = book({ projectId: fixed("1"), canon: [mira, rook] });

  const report = analyzeSeries("Solo", [{ volume: 1, book: solo }], fixed("1"));

  expect(report.sharedEntities.map((entity) => entity.name)).toEqual(["Mira", "Rook"]);
  expect(at(report.sharedEntities, 0).volumeIds).toEqual([fixed("1")]);
  expect(report.conflicts).toEqual([]); // a conflict needs two or more volumes
  expect(report.inheritable).toEqual([]); // no other volumes to inherit from
  expect(report.crossBookIssues).toEqual([]);
});

// ---------------------------------------------------------------------------
// Determinism, immutability and UTF-16 safety
// ---------------------------------------------------------------------------

test("is deterministic regardless of input order and never mutates its inputs", () => {
  const mira = entry({ name: "Mira", status: "locked", facts: [{ key: "eyes", value: "green" }] });
  const nell = entry({ name: "Nell", status: "approved", facts: [{ key: "hair", value: "black" }] });
  const one = book({ projectId: fixed("1"), createdAt: 10, canon: [mira] });
  const two = book({
    projectId: fixed("2"),
    createdAt: 20,
    canon: [nell],
    scenes: [scene({ text: "Nell shook her red hair." })],
  });
  const inputs = [
    { volume: 1, book: one },
    { volume: 2, book: two },
  ];
  const before = structuredClone(inputs);

  const first = analyzeSeries("Stable", inputs, fixed("3"));
  const second = analyzeSeries("Stable", inputs, fixed("3"));
  const reversed = analyzeSeries(
    "Stable",
    [
      { volume: 2, book: two },
      { volume: 1, book: one },
    ],
    fixed("3"),
  );

  expect(first).toEqual(second);
  expect(first).toEqual(reversed);
  expect(inputs).toEqual(before);
});

test("keeps astral-plane names and fact values intact (UTF-16 safe)", () => {
  const name = "Amber 🐉";
  const one = entry({
    name,
    status: "locked",
    facts: [{ key: "detail", value: "wields the dawnblade ✨" }],
  });
  const two = entry({
    name: "amber 🐉",
    status: "approved",
    facts: [{ key: "detail", value: "WIELDS THE DAWNBLADE ✨" }],
  });

  const report = analyzeSeries(
    "Astral",
    [
      { volume: 1, book: book({ canon: [one] }) },
      { volume: 2, book: book({ canon: [two] }) },
    ],
    uuid(),
  );

  const shared = at(report.sharedEntities, 0);
  expect(shared.name).toBe(name);
  expect(shared.facts).toEqual([{ key: "detail", value: "wields the dawnblade ✨" }]);
  expect(report.conflicts).toHaveLength(0); // case-insensitive duplicate fact
  for (const value of collectStrings(report)) {
    expect(hasUnpairedSurrogate(value)).toBe(false);
  }
});

// ---------------------------------------------------------------------------
// Schema validation
// ---------------------------------------------------------------------------

test("schemas enforce strict shapes and bounds", () => {
  const validSummary = {
    projectId: uuid(),
    title: "Book One",
    volume: 1,
    sceneCount: 2,
    wordCount: 100,
    establishedCount: 1,
  };
  expect(seriesVolumeSummary.safeParse(validSummary).success).toBe(true);
  expect(seriesVolumeSummary.safeParse({ ...validSummary, volume: 0 }).success).toBe(false);
  expect(seriesVolumeSummary.safeParse({ ...validSummary, volume: null }).success).toBe(true);
  expect(seriesVolumeSummary.safeParse({ ...validSummary, sceneCount: -1 }).success).toBe(false);
  expect(seriesVolumeSummary.safeParse({ ...validSummary, extra: true }).success).toBe(false);

  const validConflict = {
    entityName: "Mira",
    kind: "character",
    factKey: "eyes",
    severity: "warning",
    volumes: [
      { projectId: uuid(), bookTitle: "One", entityId: uuid(), status: "approved", value: "green" },
      { projectId: uuid(), bookTitle: "Two", entityId: uuid(), status: "locked", value: "blue" },
    ],
  };
  expect(seriesCanonConflict.safeParse(validConflict).success).toBe(true);
  expect(
    seriesCanonConflict.safeParse({ ...validConflict, volumes: validConflict.volumes.slice(0, 1) })
      .success,
  ).toBe(false);
  expect(seriesCanonConflict.safeParse({ ...validConflict, severity: "info" }).success).toBe(false);

  const validShared = {
    name: "Mira",
    kind: "character",
    locked: false,
    volumeIds: [uuid()],
    facts: [],
  };
  expect(seriesSharedEntity.safeParse(validShared).success).toBe(true);
  expect(seriesSharedEntity.safeParse({ ...validShared, volumeIds: [] }).success).toBe(false);

  const validInheritable = {
    sourceProjectId: uuid(),
    sourceBookTitle: "One",
    sourceVolume: null,
    entityId: uuid(),
    version: 1,
    name: "Mira",
    kind: "character",
    status: "approved",
    description: "A character.",
    facts: [],
  };
  expect(inheritableCanonEntry.safeParse(validInheritable).success).toBe(true);
  expect(inheritableCanonEntry.safeParse({ ...validInheritable, version: 0 }).success).toBe(false);
  expect(inheritableCanonEntry.safeParse({ ...validInheritable, status: "deprecated" }).success).toBe(
    false,
  );

  const validIssue = {
    targetProjectId: uuid(),
    targetBookTitle: "Two",
    sceneId: uuid(),
    sceneTitle: "Arrival",
    sourceProjectId: uuid(),
    sourceBookTitle: "One",
    entityName: "Mira",
    diagnostic: {
      entityId: uuid(),
      version: 1,
      key: "eyes",
      from: 0,
      to: 4,
      actual: "blue",
      expected: "green",
      evidence: "Mira's eyes were blue.",
      message: "Contradiction.",
      resolution: "Replace blue with green.",
      severity: "error",
      confidence: 0.95,
    },
  };
  expect(crossBookIssue.safeParse(validIssue).success).toBe(true);
  expect(crossBookIssue.safeParse({ ...validIssue, extra: 1 }).success).toBe(false);

  const emptyReport = analyzeSeries("Empty", [], uuid());
  expect(seriesReport.safeParse(emptyReport).success).toBe(true);
  expect(seriesReport.safeParse({ ...emptyReport, extra: true }).success).toBe(false);
});

// ---------------------------------------------------------------------------
// Per-book timeline progression
// ---------------------------------------------------------------------------

test("tracks per-book character progression across volumes and flags age regressions", () => {
  const miraV1 = entry({
    name: "Mira",
    status: "locked",
    facts: [
      { key: "age", value: "24 years old" },
      { key: "location", value: "Lantern Pier" },
    ],
  });
  const miraV2 = entry({
    name: "Mira",
    status: "approved",
    facts: [
      { key: "age", value: "26" },
      { key: "location", value: "North Harbor" },
    ],
  });
  const miraV3 = entry({
    name: "Mira",
    status: "approved",
    facts: [{ key: "age", value: "21" }],
  });

  const b1 = book({
    projectId: fixed("1"),
    title: "Tide One",
    canon: [miraV1],
    scenes: [scene({ text: "Mira waited in Lantern Pier until dawn." })],
  });
  const b2 = book({
    projectId: fixed("2"),
    title: "Tide Two",
    canon: [miraV2],
    scenes: [scene({ text: "Mira stood in North Harbor watching the boats." })],
  });
  const b3 = book({
    projectId: fixed("3"),
    title: "Tide Three",
    canon: [miraV3],
    scenes: [scene({ text: "Mira sat in North Harbor with her satchel." })],
  });

  const report = analyzeSeries(
    "Tide Cycle",
    [
      { volume: 3, book: b3 },
      { volume: 1, book: b1 },
      { volume: 2, book: b2 },
    ],
    fixed("3"),
  );

  expect(report.progression).toHaveLength(1);
  const arc = at(report.progression, 0);
  expect(seriesCharacterProgression.safeParse(arc).success).toBe(true);
  expect(arc.entityName).toBe("Mira");
  expect(
    arc.volumes.map((v) => ({ vol: v.volume, ageYears: v.ageYears, last: v.lastLocation })),
  ).toEqual([
    { vol: 1, ageYears: 24, last: "Lantern Pier" },
    { vol: 2, ageYears: 26, last: "North Harbor" },
    { vol: 3, ageYears: 21, last: "North Harbor" },
  ]);

  // Vol. 1 -> Vol. 2 aged 24 -> 26, so neither age regression nor location jump fires.
  // Vol. 2 -> Vol. 3 regressed 26 -> 21, which flags age-regression.
  expect(report.timelineIssues).toHaveLength(1);
  const issue = at(report.timelineIssues, 0);
  expect(seriesTimelineIssue.safeParse(issue).success).toBe(true);
  expect(issue.kind).toBe("age-regression");
  expect(issue.fromVolume).toBe(2);
  expect(issue.toVolume).toBe(3);
  expect(issue.message).toContain("age 26");
  expect(issue.message).toContain("age 21");
  expect(report.summary.timelineIssueCount).toBe(1);
});

test("ignores unnumbered volumes and approximate age strings for age progression", () => {
  const v1 = book({
    projectId: fixed("1"),
    canon: [
      entry({ name: "Mira", facts: [{ key: "age", value: "24" }] }),
      entry({ name: "Rook", facts: [{ key: "age", value: "around 40" }] }),
    ],
  });
  const prequel = book({
    projectId: fixed("2"),
    canon: [
      entry({ name: "Mira", facts: [{ key: "age", value: "16" }] }),
      entry({ name: "Rook", facts: [{ key: "age", value: "20-25" }] }),
    ],
  });
  const report = analyzeSeries(
    "Chronicles",
    [
      { volume: 1, book: v1 },
      { volume: null, book: prequel },
    ],
    fixed("1"),
  );
  expect(report.timelineIssues).toEqual([]);
  const rook = report.progression.find((p) => p.entityName === "Rook");
  expect(rook?.volumes.every((v) => v.ageYears === null)).toBe(true);
});

test("detects cross-volume location jumps and injury resets, and honors travel, healing and time-skip cues", () => {
  const mira = entry({ name: "Mira", status: "locked" });
  const endVol1 = scene({
    sceneId: fixed("a1"),
    title: "Stormfall",
    text: "Mira stood in Lantern Pier. Mira broke her wrist on the wet stone.",
  });
  const abruptVol2 = scene({
    sceneId: fixed("b1"),
    title: "Cold Wake",
    text: "Mira sat in North Harbor. Mira was uninjured as she sorted the mail.",
  });
  const b1 = book({ projectId: fixed("1"), title: "Book One", canon: [mira], scenes: [endVol1] });
  const b2 = book({ projectId: fixed("2"), title: "Book Two", scenes: [abruptVol2] });

  const abrupt = analyzeSeries(
    "Harbor",
    [
      { volume: 1, book: b1 },
      { volume: 2, book: b2 },
    ],
    fixed("2"),
  );
  expect(abrupt.timelineIssues.map((i) => i.kind)).toEqual([
    "cross-volume-location-jump",
    "cross-volume-injury-reset",
  ]);
  expect(at(abrupt.timelineIssues, 0).fromSceneId).toBe(fixed("a1"));
  expect(at(abrupt.timelineIssues, 0).toSceneId).toBe(fixed("b1"));
  expect(at(abrupt.progression, 0).volumes[0]?.endsInjured).toBe(true);
  expect(at(abrupt.progression, 0).volumes[1]?.endsInjured).toBe(false);

  // Adding a prologue time-skip clears both cross-volume warnings cleanly.
  const prologue = scene({
    sceneId: fixed("b0"),
    title: "Prologue",
    text: "Months later, winter broke.",
  });
  const transitioned = analyzeSeries(
    "Harbor",
    [
      { volume: 1, book: b1 },
      {
        volume: 2,
        book: book({ projectId: fixed("2"), title: "Book Two", scenes: [prologue, abruptVol2] }),
      },
    ],
    fixed("2"),
  );
  expect(transitioned.timelineIssues).toEqual([]);

  // Healing inside Vol. 1 before it ends also clears the injury reset.
  const healedEnd = scene({
    sceneId: fixed("a2"),
    title: "Spring",
    text: "Weeks later, Mira recovered. Mira waited in Lantern Pier.",
  });
  const healed = analyzeSeries(
    "Harbor",
    [
      {
        volume: 1,
        book: book({
          projectId: fixed("1"),
          title: "Book One",
          canon: [mira],
          scenes: [endVol1, healedEnd],
        }),
      },
      { volume: 2, book: b2 },
    ],
    fixed("2"),
  );
  expect(healed.timelineIssues.map((i) => i.kind)).toEqual(["cross-volume-location-jump"]);
  expect(at(healed.progression, 0).volumes[0]?.endsInjured).toBe(false);
});

test("handles maximum-length character names in timeline issues without schema failure", () => {
  const longName = "A".repeat(140);
  const b1 = book({
    projectId: fixed("1"),
    canon: [entry({ name: longName, facts: [{ key: "age", value: "30" }] })],
  });
  const b2 = book({
    projectId: fixed("2"),
    canon: [entry({ name: longName, facts: [{ key: "age", value: "20" }] })],
  });
  const report = analyzeSeries(
    "LongNames",
    [
      { volume: 1, book: b1 },
      { volume: 2, book: b2 },
    ],
    fixed("2"),
  );
  expect(report.timelineIssues).toHaveLength(1);
  expect(seriesReport.safeParse(report).success).toBe(true);
});

test("honors tail-of-volume travel, multi-location scenes, short vs long prologue skips, and same-scene healing", () => {
  const mira = entry({ name: "Mira", status: "locked" });

  // Tail-of-volume travel suppresses false location jump.
  const traveledEnd = book({
    projectId: fixed("1"),
    canon: [mira],
    scenes: [scene({ text: "Mira waited in Lantern Pier. Mira traveled to North Harbor." })],
  });
  const harborOpen = book({
    projectId: fixed("2"),
    scenes: [scene({ text: "Mira sat in North Harbor." })],
  });
  expect(
    analyzeSeries(
      "TailTravel",
      [
        { volume: 1, book: traveledEnd },
        { volume: 2, book: harborOpen },
      ],
      fixed("2"),
    ).timelineIssues,
  ).toEqual([]);

  // Multiple locations in one scene record both first and last accurately.
  const twoLocs = book({
    projectId: fixed("1"),
    canon: [mira],
    scenes: [scene({ text: "Mira waited in Lantern Pier. Hours later, Mira stood in North Harbor." })],
  });
  const twoLocReport = analyzeSeries(
    "TwoLocs",
    [
      { volume: 1, book: twoLocs },
      { volume: 2, book: harborOpen },
    ],
    fixed("2"),
  );
  expect(at(twoLocReport.progression, 0).volumes[0]?.firstLocation).toBe("Lantern Pier");
  expect(at(twoLocReport.progression, 0).volumes[0]?.lastLocation).toBe("North Harbor");
  expect(twoLocReport.timelineIssues).toEqual([]);

  // Short non-character prologue ("The next morning...") clears location jump but NOT injury reset.
  const injuredEnd = book({
    projectId: fixed("1"),
    canon: [mira],
    scenes: [scene({ text: "Mira stood in Lantern Pier. Mira broke her wrist." })],
  });
  const shortPrologueVol2 = book({
    projectId: fixed("2"),
    scenes: [
      scene({ title: "Prologue", text: "The next morning, snow covered the roofs." }),
      scene({ title: "Chapter 1", text: "Mira sat in North Harbor. Mira was uninjured." }),
    ],
  });
  const shortPrologue = analyzeSeries(
    "ShortSkip",
    [
      { volume: 1, book: injuredEnd },
      { volume: 2, book: shortPrologueVol2 },
    ],
    fixed("2"),
  );
  expect(shortPrologue.timelineIssues.map((i) => i.kind)).toEqual(["cross-volume-injury-reset"]);

  // Plain "recovered" clears injury reset without suppressing a location jump.
  const recoveredOnlyVol2 = book({
    projectId: fixed("2"),
    scenes: [
      scene({
        title: "Chapter 1",
        text: "Mira recovered quickly. Mira sat in North Harbor. Mira was uninjured.",
      }),
    ],
  });
  const recoveredOnly = analyzeSeries(
    "RecoveredOnly",
    [
      { volume: 1, book: injuredEnd },
      { volume: 2, book: recoveredOnlyVol2 },
    ],
    fixed("2"),
  );
  expect(recoveredOnly.timelineIssues.map((i) => i.kind)).toEqual(["cross-volume-location-jump"]);

  // Same-scene injury followed by healing clears endsInjured.
  const sameSceneHealed = book({
    projectId: fixed("1"),
    canon: [mira],
    scenes: [scene({ text: "Mira broke her wrist in Lantern Pier. Weeks later, she recovered." })],
  });
  const uninjuredOpen = book({
    projectId: fixed("2"),
    scenes: [
      scene({ title: "Scene 1", text: "Mira poured tea quietly." }),
      scene({ title: "Scene 2", text: "Mira walked uninjured past Lantern Pier." }),
    ],
  });
  const sameSceneReport = analyzeSeries(
    "SameSceneHeal",
    [
      { volume: 1, book: sameSceneHealed },
      { volume: 2, book: uninjuredOpen },
    ],
    fixed("2"),
  );
  expect(at(sameSceneReport.progression, 0).volumes[0]?.endsInjured).toBe(false);
  expect(sameSceneReport.timelineIssues).toEqual([]);

  // Multi-scene Vol. 2 opening still catches injury reset in scene 2 when Vol. 1 ended injured.
  const multiSceneReset = analyzeSeries(
    "Scene2Reset",
    [
      { volume: 1, book: injuredEnd },
      { volume: 2, book: uninjuredOpen },
    ],
    fixed("2"),
  );
  expect(multiSceneReset.timelineIssues.map((i) => i.kind)).toEqual(["cross-volume-injury-reset"]);
});

test("preserves age baseline across duplicate volume numbers and ignores unnumbered books for scene arcs", () => {
  const v2a = book({
    projectId: fixed("21"),
    title: "Vol Two A",
    createdAt: 10,
    canon: [entry({ name: "Mira", facts: [{ key: "age", value: "30" }] })],
  });
  const v2b = book({
    projectId: fixed("22"),
    title: "Vol Two B",
    createdAt: 20,
    canon: [entry({ name: "Mira", facts: [{ key: "age", value: "20" }] })],
  });
  const v3 = book({
    projectId: fixed("31"),
    title: "Vol Three",
    createdAt: 30,
    canon: [entry({ name: "Mira", facts: [{ key: "age", value: "25" }] })],
  });
  const unnumbered = book({
    projectId: fixed("99"),
    title: "Side Story",
    scenes: [scene({ text: "Mira sat in North Harbor. Mira was uninjured." })],
  });
  const v1 = book({
    projectId: fixed("11"),
    title: "Vol One",
    canon: [entry({ name: "Mira" })],
    scenes: [scene({ text: "Mira stood in Lantern Pier. Mira broke her wrist." })],
  });

  const report = analyzeSeries(
    "Dupes",
    [
      { volume: 1, book: v1 },
      { volume: 2, book: v2a },
      { volume: 2, book: v2b },
      { volume: 3, book: v3 },
      { volume: null, book: unnumbered },
    ],
    fixed("31"),
  );
  // Vol 2a (age 30) -> Vol 3 (age 25) is NOT masked by Vol 2b (age 20);
  // unnumbered side story never triggers location/injury cross-volume warnings.
  expect(report.timelineIssues.map((i) => i.kind)).toEqual(["age-regression"]);
  expect(at(report.timelineIssues, 0).fromVolume).toBe(2);
  expect(at(report.timelineIssues, 0).toVolume).toBe(3);
});

test("reports truncation on progression and timeline issue caps and stays fast at 50 volumes", () => {
  const chars81 = Array.from({ length: 81 }, (_, i) =>
    entry({ name: `Hero${i}`, facts: [{ key: "age", value: "30" }] }),
  );
  const chars81Younger = Array.from({ length: 81 }, (_, i) =>
    entry({ name: `Hero${i}`, facts: [{ key: "age", value: "20" }] }),
  );
  const cappedChars = analyzeSeries(
    "ManyChars",
    [
      { volume: 1, book: book({ projectId: fixed("1"), canon: chars81 }) },
      { volume: 2, book: book({ projectId: fixed("2"), canon: chars81Younger }) },
    ],
    fixed("2"),
  );
  expect(cappedChars.progression).toHaveLength(80);
  expect(cappedChars.timelineIssues).toHaveLength(80);
  expect(cappedChars.summary.truncated).toBe(true);
  expect(seriesReport.safeParse(cappedChars).success).toBe(true);

  // Trigger timelineIssues truncation independently (41 characters x 2 regressions = 82 issues > 80).
  const chars41v1 = Array.from({ length: 41 }, (_, i) =>
    entry({ name: `Arc${i}`, facts: [{ key: "age", value: "40" }] }),
  );
  const chars41v2 = Array.from({ length: 41 }, (_, i) =>
    entry({ name: `Arc${i}`, facts: [{ key: "age", value: "30" }] }),
  );
  const chars41v3 = Array.from({ length: 41 }, (_, i) =>
    entry({ name: `Arc${i}`, facts: [{ key: "age", value: "20" }] }),
  );
  const cappedIssuesOnly = analyzeSeries(
    "ManyIssues",
    [
      { volume: 1, book: book({ projectId: fixed("71"), canon: chars41v1 }) },
      { volume: 2, book: book({ projectId: fixed("72"), canon: chars41v2 }) },
      { volume: 3, book: book({ projectId: fixed("73"), canon: chars41v3 }) },
    ],
    fixed("73"),
  );
  expect(cappedIssuesOnly.progression).toHaveLength(41);
  expect(cappedIssuesOnly.timelineIssues).toHaveLength(80);
  expect(cappedIssuesOnly.summary.timelineIssueCount).toBe(80);
  expect(cappedIssuesOnly.summary.truncated).toBe(true);
  expect(seriesReport.safeParse(cappedIssuesOnly).success).toBe(true);

  // 50 volumes x 80 characters x 2 scenes must complete comfortably within budget.
  const fifty = Array.from({ length: 50 }, (_, index) => ({
    volume: index + 1,
    book: book({
      projectId: fixed(String(500 + index)),
      canon: index === 0 ? chars81.slice(0, 80) : [],
      scenes: [
        scene({ text: "The harbor mist rolled across the cobblestones at midnight." }),
        scene({ text: "Hero0 waited in Lantern Pier while lanterns swayed overhead." }),
      ],
    }),
  }));
  const start = Date.now();
  const perf = analyzeSeries("FiftyVols", fifty, fixed("500"));
  const elapsed = Date.now() - start;
  expect(perf.volumes).toHaveLength(50);
  expect(perf.progression).toHaveLength(80);
  expect(elapsed).toBeLessThan(500);
});
