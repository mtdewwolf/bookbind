import { expect, test } from "bun:test";
import { buildStoryMap, type StoryEdge, storyMap } from "./graph";
import { type Canon, type Fact, wordCount } from "./index";
import type { Scene, Snapshot } from "./protocol";

type Exception = Snapshot["exceptions"][number];

function canon(options: {
  id?: string;
  kind?: Canon["kind"];
  name: string;
  status?: Canon["status"];
  facts?: Fact[];
  description?: string;
  version?: number;
}): Canon {
  return {
    id: options.id ?? crypto.randomUUID(),
    version: options.version ?? 1,
    status: options.status ?? "approved",
    sourceId: null,
    createdAt: 0,
    origin: "author",
    kind: options.kind ?? "character",
    name: options.name,
    description: options.description ?? "An entity.",
    facts: options.facts ?? [],
    quote: options.name,
  };
}

function scene(options: { sceneId?: string; revisionId?: string; title?: string; text: string }): Scene {
  const revisionId = options.revisionId ?? crypto.randomUUID();
  return {
    id: revisionId,
    sceneId: options.sceneId ?? crypto.randomUUID(),
    parentId: null,
    sourceId: null,
    createdAt: 0,
    title: options.title ?? "Scene",
    reason: "created",
    changeId: null,
    words: wordCount(options.text),
    doc: { text: options.text, marks: [] },
  };
}

function snapshot(options: { canon?: Canon[]; scenes?: Scene[]; exceptions?: Exception[] }): Snapshot {
  return {
    project: {
      id: crypto.randomUUID(),
      title: "Test",
      format: "Novel",
      createdAt: 0,
      updatedAt: 0,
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

test("empty project produces an empty, valid story map", () => {
  const result = buildStoryMap(snapshot({}));
  expect(storyMap.safeParse(result).success).toBe(true);
  expect(result.nodes).toEqual([]);
  expect(result.edges).toEqual([]);
  expect(result.timeline).toEqual([]);
  expect(result.summary).toEqual({
    establishedEntities: 0,
    totalScenes: 0,
    totalWords: 0,
    unresolvedIssues: 0,
  });
});

test("sorts nodes: established first, then character > location > other, then name", () => {
  const ada = canon({ name: "Ada", kind: "character", status: "approved" });
  const bram = canon({ name: "Bram", kind: "character", status: "locked" });
  const cove = canon({ name: "Cove", kind: "location", status: "approved" });
  const dirk = canon({ name: "Dirk", kind: "object", status: "approved" });
  const zed = canon({ name: "Zed", kind: "character", status: "proposed" });
  const result = buildStoryMap(snapshot({ canon: [zed, dirk, cove, ada, bram] }));
  expect(result.nodes.map((node) => node.name)).toEqual(["Ada", "Bram", "Cove", "Dirk", "Zed"]);
});

test("uses the latest canon version and drops deprecated entries", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const v1 = canon({ id, name: "Old Name", version: 1, status: "approved" });
  const v2 = canon({ id, name: "New Name", version: 2, status: "approved" });
  const gone = canon({ name: "Gone", status: "deprecated" });
  const s = scene({ text: "New Name and Gone met." });
  const result = buildStoryMap(snapshot({ canon: [v1, v2, gone], scenes: [s] }));
  expect(result.nodes.map((node) => node.name)).toEqual(["New Name"]);
  expect(result.timeline[0]?.entityIds).toEqual([id]);
});

test("assigns clean, non-overlapping coordinates inside the viewport with margin", () => {
  const entities = Array.from({ length: 12 }, (_, i) =>
    canon({ name: `Entity ${i}`, kind: i % 2 === 0 ? "character" : "location" }),
  );
  const result = buildStoryMap(snapshot({ canon: entities }));
  const points = new Set<string>();
  for (const node of result.nodes) {
    expect(Number.isInteger(node.x)).toBe(true);
    expect(Number.isInteger(node.y)).toBe(true);
    expect(node.x).toBeGreaterThanOrEqual(64);
    expect(node.x).toBeLessThanOrEqual(656);
    expect(node.y).toBeGreaterThanOrEqual(64);
    expect(node.y).toBeLessThanOrEqual(356);
    points.add(`${node.x},${node.y}`);
  }
  expect(points.size).toBe(result.nodes.length);

  const again = buildStoryMap(snapshot({ canon: entities }));
  expect(again.nodes.map((node) => [node.x, node.y])).toEqual(
    result.nodes.map((node) => [node.x, node.y]),
  );
});

test("counts scene mentions with Unicode-safe whole-word boundaries", () => {
  const mira = canon({ name: "Mira" });
  const miranda = canon({ name: "Miranda" });
  const result = buildStoryMap(
    snapshot({
      canon: [mira, miranda],
      scenes: [
        scene({ text: "Mira walked home. Miranda followed." }),
        scene({ text: "Miranda waited, but Mira never came." }),
      ],
    }),
  );
  expect(result.nodes.find((node) => node.name === "Mira")?.sceneCount).toBe(2);
  expect(result.nodes.find((node) => node.name === "Miranda")?.sceneCount).toBe(2);
});

test("does not count a name inside a longer word or a different case", () => {
  const mira = canon({ name: "Mira" });
  const result = buildStoryMap(
    snapshot({
      canon: [mira],
      scenes: [scene({ text: "Miranda and Samira argued, then mira left." })],
    }),
  );
  expect(result.nodes[0]?.sceneCount).toBe(0);
});

test("matches accented names without matching their extensions", () => {
  const jose = canon({ name: "José" });
  const result = buildStoryMap(
    snapshot({
      canon: [jose],
      scenes: [scene({ text: "José arrived. Joséphine left." })],
    }),
  );
  expect(result.nodes[0]?.sceneCount).toBe(1);
});

test("handles names with regex metacharacters and apostrophes", () => {
  const cpp = canon({ name: "C++" });
  const oconnor = canon({ name: "O'Connor" });
  const result = buildStoryMap(
    snapshot({
      canon: [cpp, oconnor],
      scenes: [scene({ text: "C++ and O’Connor compiled the notes." })],
    }),
  );
  expect(result.nodes.find((node) => node.name === "C++")?.sceneCount).toBe(1);
  expect(result.nodes.find((node) => node.name === "O'Connor")?.sceneCount).toBe(1);
  expect(result.edges).toHaveLength(1);
  expect((result.edges[0] as StoryEdge).kind).toBe("co-occurrence");
});

test("emits a fact edge labeled with the fact key when a fact mentions another entity", () => {
  const mira = canon({ name: "Mira", facts: [{ key: "location", value: "North Tower" }] });
  const tower = canon({ name: "North Tower", kind: "location" });
  const result = buildStoryMap(snapshot({ canon: [mira, tower] }));
  expect(result.edges).toHaveLength(1);
  const edge = result.edges[0] as StoryEdge;
  expect(edge.kind).toBe("fact");
  expect(edge.label).toBe("location");
  expect(edge.weight).toBe(1);
  expect([edge.source, edge.target].sort()).toEqual([mira.id, tower.id].sort());
});

test("emits a linked fact edge when a description mentions another entity", () => {
  const mira = canon({ name: "Mira", description: "A pilot stationed at North Tower." });
  const tower = canon({ name: "North Tower", kind: "location" });
  const result = buildStoryMap(snapshot({ canon: [mira, tower] }));
  expect(result.edges).toHaveLength(1);
  expect(result.edges[0] as StoryEdge).toMatchObject({ kind: "fact", label: "linked" });
});

test("prefers a tracked fact key over 'linked' for the same pair", () => {
  const mira = canon({
    name: "Mira",
    facts: [{ key: "location", value: "North Tower" }],
    description: "A pilot stationed at North Tower.",
  });
  const tower = canon({ name: "North Tower", kind: "location" });
  const result = buildStoryMap(snapshot({ canon: [mira, tower] }));
  expect(result.edges).toHaveLength(1);
  expect((result.edges[0] as StoryEdge).label).toBe("location");
});

test("emits a co-occurrence edge weighted by shared scenes", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const result = buildStoryMap(
    snapshot({
      canon: [mira, kai],
      scenes: [scene({ text: "Mira and Kai rowed." }), scene({ text: "Mira searched for Kai." })],
    }),
  );
  expect(result.edges).toHaveLength(1);
  const edge = result.edges[0] as StoryEdge;
  expect(edge.kind).toBe("co-occurrence");
  expect(edge.weight).toBe(2);
  expect(edge.label).toBe("2 scenes");
});

test("labels a single shared scene '1 scene'", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const result = buildStoryMap(
    snapshot({ canon: [mira, kai], scenes: [scene({ text: "Mira met Kai." })] }),
  );
  const edge = result.edges[0] as StoryEdge;
  expect(edge.kind).toBe("co-occurrence");
  expect(edge.weight).toBe(1);
  expect(edge.label).toBe("1 scene");
});

test("does not emit a co-occurrence edge when a fact edge already connects the pair", () => {
  const mira = canon({ name: "Mira", facts: [{ key: "location", value: "North Tower" }] });
  const tower = canon({ name: "North Tower", kind: "location" });
  const result = buildStoryMap(
    snapshot({
      canon: [mira, tower],
      scenes: [scene({ text: "Mira visited North Tower." })],
    }),
  );
  expect(result.edges).toHaveLength(1);
  expect((result.edges[0] as StoryEdge).kind).toBe("fact");
});

test("builds an ordered timeline with words, mentions, and issue accounting", () => {
  const mira = canon({ name: "Mira", facts: [{ key: "location", value: "North Tower" }] });
  const kai = canon({ name: "Kai" });
  const first = scene({ title: "One", text: "Mira was in Harbor Tavern." });
  const second = scene({ title: "Two", text: "Kai waited." });
  const result = buildStoryMap(snapshot({ canon: [mira, kai], scenes: [first, second] }));

  expect(result.timeline).toHaveLength(2);
  expect(result.timeline.map((entry) => entry.order)).toEqual([1, 2]);

  const one = result.timeline[0];
  expect(one?.sceneId).toBe(first.sceneId);
  expect(one?.revisionId).toBe(first.id);
  expect(one?.words).toBe(5);
  expect(one?.entityIds).toEqual([mira.id]);
  expect(one?.issueCount).toBe(1);
  expect(one?.exceptionCount).toBe(0);

  expect(result.timeline[1]).toMatchObject({ entityIds: [kai.id], issueCount: 0 });
});

test("cleans the first-line excerpt and truncates with an ellipsis", () => {
  const mira = canon({ name: "Mira" });
  const short = scene({ text: "  Mira   walked\ninto the room.  " });
  const long = scene({ text: "Word ".repeat(200) });
  const result = buildStoryMap(snapshot({ canon: [mira], scenes: [short, long] }));
  expect(result.timeline[0]?.excerpt).toBe("Mira walked");
  const longExcerpt = result.timeline[1]?.excerpt ?? "";
  expect(longExcerpt.length).toBeLessThanOrEqual(180);
  expect(longExcerpt.endsWith("…")).toBe(true);
});

test("subtracts matched intentional exceptions from unresolved issues", () => {
  const mira = canon({ name: "Mira", facts: [{ key: "location", value: "North Tower" }] });
  const text = "Mira was in Harbor Tavern.";
  const s = scene({ text });
  const exception: Exception = {
    id: crypto.randomUUID(),
    sceneId: s.sceneId,
    baseId: s.id,
    from: text.indexOf("Harbor Tavern"),
    entityId: mira.id,
    version: mira.version,
    reason: "Intentional.",
    createdAt: 0,
  };
  const result = buildStoryMap(snapshot({ canon: [mira], scenes: [s], exceptions: [exception] }));
  const entry = result.timeline[0];
  expect(entry?.issueCount).toBe(0);
  expect(entry?.exceptionCount).toBe(1);
  expect(result.summary.unresolvedIssues).toBe(0);
});

test("summarizes established entities, scenes, words, and unresolved issues", () => {
  const mira = canon({
    name: "Mira",
    status: "locked",
    facts: [{ key: "location", value: "North Tower" }],
  });
  const draft = canon({ name: "Draft", status: "idea" });
  const result = buildStoryMap(
    snapshot({
      canon: [mira, draft],
      scenes: [scene({ text: "Mira was in Harbor Tavern." })],
    }),
  );
  expect(result.summary).toEqual({
    establishedEntities: 1,
    totalScenes: 1,
    totalWords: 5,
    unresolvedIssues: 1,
  });
});

test("caps dense edge sets by fact > co-occurrence priority and weight", () => {
  const entities: Canon[] = [];
  // 30 characters, all co-occurring, with no facts.
  for (let i = 0; i < 30; i++) entities.push(canon({ name: `Char ${i}` }));
  const text = entities.map((entry) => entry.name).join(" and ");
  const result = buildStoryMap(
    snapshot({ canon: entities, scenes: [scene({ text }), scene({ text })] }),
  );
  expect(result.edges.length).toBeLessThanOrEqual(80);
  for (const edge of result.edges) {
    expect(edge.kind).toBe("co-occurrence");
    expect(edge.weight).toBe(2);
  }
});

test("projects 30 scenes x 40 entities in under 50 ms", () => {
  const entities: Canon[] = [];
  for (let i = 0; i < 40; i++) {
    entities.push(
      canon({
        name: `Char ${i}`,
        kind: i % 2 === 0 ? "character" : "location",
        facts: i % 2 === 0 ? [{ key: "detail", value: `Detail ${i}` }] : [],
      }),
    );
  }
  const scenes: Scene[] = [];
  for (let i = 0; i < 30; i++) {
    scenes.push(
      scene({
        text: `Char ${i % 40} walked into the room with Char ${(i + 2) % 40} and Char ${(i + 5) % 40}.`,
      }),
    );
  }

  const start = performance.now();
  const result = buildStoryMap(snapshot({ canon: entities, scenes }));
  const elapsed = performance.now() - start;

  expect(result.nodes).toHaveLength(40);
  expect(result.timeline).toHaveLength(30);
  expect(elapsed).toBeLessThan(50);
});

test("never splits a UTF-16 surrogate pair when truncating a timeline excerpt", () => {
  const boundary = `${"a".repeat(178)}😀tail`;
  const result = buildStoryMap(snapshot({ scenes: [scene({ text: boundary })] }));
  const excerpt = result.timeline[0]?.excerpt ?? "";
  expect(excerpt.endsWith("…")).toBe(true);
  const beforeEllipsis = excerpt.charCodeAt(excerpt.length - 2);
  expect(beforeEllipsis < 0xd800 || beforeEllipsis > 0xdbff).toBe(true);
});
