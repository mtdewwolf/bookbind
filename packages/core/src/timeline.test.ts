import { expect, test } from "bun:test";
import type { Canon, Fact } from "./index";
import type { Scene, Snapshot } from "./protocol";
import {
  analyzeTimelineContinuity,
  characterTrace,
  timelineIssue,
  timelineIssueKinds,
  timelineReport,
} from "./timeline";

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
    words: options.text.match(/\S+/gu)?.length ?? 0,
    doc: { text: options.text, marks: [] },
  };
}

function snapshot(options: { canon?: Canon[]; scenes?: Scene[] }): Snapshot {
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
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: options.scenes ?? [],
    revisions: [],
    sequence: 0,
  };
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

test("empty book produces an empty report that satisfies the schemas", () => {
  const result = analyzeTimelineContinuity(snapshot({}));
  expect(result).toEqual({ issues: [], traces: [] });
  expect(timelineReport.safeParse(result).success).toBe(true);
  expect(timelineIssueKinds).toEqual(["location-jump", "injury-reset", "dropped-character"]);

  const entityId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  expect(
    timelineIssue.safeParse({
      id: "issue-1",
      kind: "location-jump",
      severity: "warning",
      entityId,
      entityName: "Mira",
      fromSceneId: sceneId,
      toSceneId: sceneId,
      fromOrder: 1,
      toOrder: 2,
      message: "Message",
      evidence: "Evidence",
      suggestion: "Suggestion",
    }).success,
  ).toBe(true);
  expect(
    characterTrace.safeParse({
      entityId,
      entityName: "Mira",
      appearances: [
        {
          sceneId,
          order: 1,
          sceneTitle: "Scene",
          location: null,
          injured: false,
        },
      ],
    }).success,
  ).toBe(true);
});

test("one-scene book has no continuity issues and records a trace", () => {
  const mira = canon({ name: "Mira" });
  const first = scene({ title: "Arrival", text: "Mira was in North Tower." });
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira], scenes: [first] }));

  expect(result.issues).toEqual([]);
  expect(result.traces).toEqual([
    {
      entityId: mira.id,
      entityName: "Mira",
      appearances: [
        {
          sceneId: first.sceneId,
          order: 1,
          sceneTitle: "Arrival",
          location: "North Tower",
          injured: false,
        },
      ],
    },
  ]);
  expect(timelineReport.parse(result)).toEqual(result);
});

test("ignores unestablished canon and non-character entries", () => {
  const approved = canon({ name: "Mira", status: "approved" });
  const locked = canon({ name: "Kai", status: "locked" });
  const proposed = canon({ name: "Idea", status: "proposed" });
  const disputed = canon({ name: "Disputed", status: "disputed" });
  const idea = canon({ name: "Draft", status: "idea" });
  const place = canon({ name: "Place", kind: "location", status: "approved" });
  const first = scene({
    text: "Mira was in North Tower. Kai was in Oakhaven. Idea was in Harbor Tavern. Disputed was in Harbor Tavern. Draft was in Harbor Tavern. Place was in Harbor Tavern.",
  });
  const second = scene({
    text: "Mira was in Harbor Tavern. Kai was in North Tower. Idea was in North Tower. Disputed was in North Tower. Draft was in North Tower.",
  });
  const result = analyzeTimelineContinuity(
    snapshot({ canon: [approved, locked, proposed, disputed, idea, place], scenes: [first, second] }),
  );

  expect(result.traces.map((trace) => trace.entityName).sort()).toEqual(["Kai", "Mira"]);
  expect(result.issues.map((issue) => issue.entityId).sort()).toEqual([approved.id, locked.id].sort());
  for (const issue of result.issues) {
    expect(["Mira", "Kai"]).toContain(issue.entityName);
  }
});

test("uses the latest canon version and drops deprecated entries", () => {
  const entityId = "11111111-1111-4111-8111-111111111111";
  const oldVersion = canon({ id: entityId, name: "Old", version: 1, status: "approved" });
  const newVersion = canon({ id: entityId, name: "New", version: 2, status: "approved" });
  const goneId = "22222222-2222-4222-8222-222222222222";
  const gone = canon({ id: goneId, name: "Gone", version: 2, status: "deprecated" });
  const goneOld = canon({ id: goneId, name: "Gone", version: 1, status: "approved" });
  const scenes = [
    scene({ text: "New was in North Tower. Gone was in North Tower." }),
    scene({ text: "New was in Harbor Tavern. Gone was in Harbor Tavern." }),
  ];
  const result = analyzeTimelineContinuity(
    snapshot({ canon: [oldVersion, newVersion, goneOld, gone], scenes }),
  );

  expect(result.traces.map((trace) => trace.entityName)).toEqual(["New"]);
  expect(result.issues).toHaveLength(1);
  expect(result.issues[0]?.entityName).toBe("New");
});

test("whole-word boundaries prevent substring matches", () => {
  const mira = canon({ name: "Mira" });
  const miranda = canon({ name: "Miranda" });
  const first = scene({
    text: "Mira was in North Tower. Miranda was in Harbor Tavern.",
  });
  const second = scene({ text: "Miranda was in North Tower." });
  const result = analyzeTimelineContinuity(
    snapshot({ canon: [mira, miranda], scenes: [first, second] }),
  );

  expect(result.traces.find((trace) => trace.entityId === mira.id)?.appearances).toHaveLength(1);
  expect(result.issues).toHaveLength(1);
  expect(result.issues[0]).toMatchObject({
    kind: "location-jump",
    entityId: miranda.id,
    entityName: "Miranda",
    fromOrder: 1,
    toOrder: 2,
  });
});

test("handles apostrophes, regex metacharacters, and accented names", () => {
  const oconnor = canon({ name: "O'Connor" });
  const cpp = canon({ name: "C++" });
  const jose = canon({ name: "José" });
  const first = scene({
    text: "O’Connor was in North Tower. C++ stood inside Oakhaven. José sat at Harbor Tavern. Joséphine watched.",
  });
  const second = scene({
    text: "O’Connor sat at Harbor Tavern. C++ waited at Harbor Tavern. José waited inside North Tower.",
  });
  const result = analyzeTimelineContinuity(
    snapshot({ canon: [oconnor, cpp, jose], scenes: [first, second] }),
  );

  const byId = new Map(result.traces.map((trace) => [trace.entityId, trace]));
  expect(byId.get(oconnor.id)?.appearances).toHaveLength(2);
  expect(byId.get(oconnor.id)?.appearances[0]?.location).toBe("North Tower");
  expect(byId.get(cpp.id)?.appearances).toHaveLength(2);
  expect(byId.get(cpp.id)?.appearances[0]?.location).toBe("Oakhaven");
  expect(byId.get(jose.id)?.appearances).toHaveLength(2);
  expect(byId.get(jose.id)?.appearances[0]?.location).toBe("Harbor Tavern");
  expect(result.issues.map((issue) => issue.entityId).sort()).toEqual(
    [cpp.id, jose.id, oconnor.id].sort(),
  );
  expect(result.issues.every((issue) => issue.kind === "location-jump")).toBe(true);
});

test("counts possessive mentions and detects possessive injury", () => {
  const oconnor = canon({ name: "O'Connor" });
  const first = scene({ text: "O’Connor’s broken wrist ached." });
  const second = scene({ text: "O’Connor was uninjured." });
  const result = analyzeTimelineContinuity(snapshot({ canon: [oconnor], scenes: [first, second] }));

  expect(result.traces).toHaveLength(1);
  expect(result.traces[0]?.appearances).toEqual([
    {
      sceneId: first.sceneId,
      order: 1,
      sceneTitle: "Scene",
      location: null,
      injured: true,
    },
    {
      sceneId: second.sceneId,
      order: 2,
      sceneTitle: "Scene",
      location: null,
      injured: false,
    },
  ]);
  expect(result.issues).toHaveLength(1);
  expect(result.issues[0]?.kind).toBe("injury-reset");
});

test("ignores quoted dialogue for state assertions", () => {
  const mira = canon({ name: "Mira" });
  const scenes = [
    scene({ text: 'Mira was in North Tower. "Mira was in Harbor Tavern," she said.' }),
    scene({ text: "“Mira was wounded,” he said. Mira was in North Tower." }),
    scene({ text: "“Mira was uninjured,” she said. Mira was in North Tower." }),
  ];
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira], scenes }));

  expect(result.issues).toEqual([]);
  const appearances = result.traces[0]?.appearances ?? [];
  expect(appearances.map((appearance) => appearance.location)).toEqual([
    "North Tower",
    "North Tower",
    "North Tower",
  ]);
  expect(appearances.map((appearance) => appearance.injured)).toEqual([false, false, false]);
});

test("emits location-jump warning between adjacent scenes without a transition cue", () => {
  const mira = canon({ name: "Mira" });
  const first = scene({ title: "Tower", text: "Mira was in North Tower." });
  const second = scene({ title: "Tavern", text: "Mira sat at Harbor Tavern." });
  const input = snapshot({ canon: [mira], scenes: [first, second] });
  const result = analyzeTimelineContinuity(input);
  const again = analyzeTimelineContinuity(input);

  expect(result).toEqual(again);
  expect(result.issues).toHaveLength(1);
  const issue = result.issues[0];
  expect(issue).toMatchObject({
    kind: "location-jump",
    severity: "warning",
    entityId: mira.id,
    entityName: "Mira",
    fromSceneId: first.sceneId,
    toSceneId: second.sceneId,
    fromOrder: 1,
    toOrder: 2,
  });
  expect(issue?.id.length).toBeGreaterThan(0);
  expect(issue?.id.length).toBeLessThanOrEqual(160);
  expect(issue?.message).toContain("Mira");
  expect(issue?.message).toContain("North Tower");
  expect(issue?.message).toContain("Harbor Tavern");
  expect(issue?.evidence).toContain("North Tower");
  expect(issue?.evidence).toContain("Harbor Tavern");
  expect(issue?.suggestion.length).toBeGreaterThan(0);
  expect(timelineReport.parse(result)).toEqual(result);
});

test("normalizes places by lowercasing and stripping a leading 'the'", () => {
  const mira = canon({ name: "Mira" });
  const scenes = [
    scene({ text: "Mira was in the North Tower." }),
    scene({ text: "Mira stood inside North Tower." }),
  ];
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira], scenes }));
  expect(result.issues).toEqual([]);
});

test("guards location extraction against memories, origins, direction, and denial", () => {
  const mira = canon({ name: "Mira" });
  const pairs: Array<[string, string]> = [
    ["Mira was in North Tower, she remembered.", "Mira was in Harbor Tavern."],
    ["Mira was in North Tower in a dream.", "Mira was in Harbor Tavern."],
    ["Mira was in North Tower, then left.", "Mira was in Harbor Tavern."],
    ["Mira was not in North Tower.", "Mira was in Harbor Tavern."],
    ["Mira was in North Tower.", "Mira was in Harbor Tavern toward evening."],
    ["Mira was in North Tower, far from Harbor Tavern.", "Mira was in Harbor Tavern."],
  ];
  for (const [before, after] of pairs) {
    const result = analyzeTimelineContinuity(
      snapshot({ canon: [mira], scenes: [scene({ text: before }), scene({ text: after })] }),
    );
    expect({ before, after, issues: result.issues }).toEqual({ before, after, issues: [] });
  }
});

test("suppresses location-jump when the next scene has a travel or time-skip cue", () => {
  const mira = canon({ name: "Mira" });
  const cues = [
    "hours later",
    "days later",
    "next morning",
    "next day",
    "later that evening",
    "meanwhile",
    "she traveled",
    "she travelled",
    "she arrived",
    "she returned",
    "she crossed",
    "she journeyed",
    "she sailed",
    "she rode",
    "she walked to",
    "she drove",
    "she flew",
    "she reached",
  ];
  for (const cue of cues) {
    const result = analyzeTimelineContinuity(
      snapshot({
        canon: [mira],
        scenes: [
          scene({ text: "Mira was in North Tower." }),
          scene({ text: `Mira was in Harbor Tavern. ${cue} the gate.` }),
        ],
      }),
    );
    expect({ cue, issues: result.issues }).toEqual({ cue, issues: [] });
  }
});

test("only compares adjacent scenes for location-jump", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const scenes = [
    scene({ text: "Mira was in North Tower." }),
    scene({ text: "Kai waited." }),
    scene({ text: "Mira was in Harbor Tavern." }),
  ];
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira, kai], scenes }));

  expect(result.issues).toEqual([]);
  expect(
    result.traces.find((trace) => trace.entityId === mira.id)?.appearances.map((item) => item.order),
  ).toEqual([1, 3]);
});

test("emits injury-reset warning for explicit injury followed by uninjured", () => {
  const mira = canon({ name: "Mira" });
  const pairs: Array<[string, string]> = [
    ["Mira broke her wrist.", "Mira was uninjured."],
    ["Mira had broken her wrist.", "Mira was uninjured."],
    ["Mira's broken wrist ached.", "Mira stood uninjured."],
    ["Mira was wounded.", "Mira looked uninjured."],
    ["Mira was injured.", "Mira remained uninjured."],
    ["Mira limped across the room.", "Mira was uninjured."],
  ];
  for (const [before, after] of pairs) {
    const first = scene({ title: "First", text: before });
    const second = scene({ title: "Second", text: after });
    const result = analyzeTimelineContinuity(snapshot({ canon: [mira], scenes: [first, second] }));
    expect(result.issues).toHaveLength(1);
    const issue = result.issues[0];
    expect(issue).toMatchObject({
      kind: "injury-reset",
      severity: "warning",
      entityId: mira.id,
      entityName: "Mira",
      fromSceneId: first.sceneId,
      toSceneId: second.sceneId,
      fromOrder: 1,
      toOrder: 2,
    });
    expect(issue?.message).toContain("Mira");
    expect(issue?.evidence.length).toBeGreaterThan(0);
    expect(issue?.suggestion.length).toBeGreaterThan(0);
    expect(timelineReport.safeParse(result).success).toBe(true);
  }
});

test("suppresses injury-reset when the next scene has a healing or time-skip cue", () => {
  const mira = canon({ name: "Mira" });
  const cues = ["healed", "recovered", "weeks later", "months later", "years later"];
  for (const cue of cues) {
    const result = analyzeTimelineContinuity(
      snapshot({
        canon: [mira],
        scenes: [scene({ text: "Mira was wounded." }), scene({ text: `Mira was uninjured. ${cue}.` })],
      }),
    );
    expect({ cue, issues: result.issues }).toEqual({ cue, issues: [] });
  }
});

test("ignores negated, conditional, and quoted injury assertions", () => {
  const mira = canon({ name: "Mira" });
  const pairs: Array<[string, string]> = [
    ["Mira was not injured.", "Mira was uninjured."],
    ["Mira did not limp.", "Mira was uninjured."],
    ["If Mira was injured, she hid it.", "Mira was uninjured."],
    ['"Mira was injured," he said.', "Mira was uninjured."],
    ["Mira was injured.", '"Mira was uninjured," he said.'],
  ];
  for (const [before, after] of pairs) {
    const result = analyzeTimelineContinuity(
      snapshot({ canon: [mira], scenes: [scene({ text: before }), scene({ text: after })] }),
    );
    expect({ before, after, issues: result.issues }).toEqual({ before, after, issues: [] });
  }
});

test("emits a dropped-character info note for a character dormant through final scenes", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const scenes = [
    scene({ title: "One", text: "Mira and Kai met." }),
    scene({ title: "Two", text: "Mira waited." }),
    scene({ title: "Three", text: "Kai walked." }),
    scene({ title: "Four", text: "Kai stood guard." }),
    scene({ title: "Five", text: "Kai slept." }),
  ];
  const input = snapshot({ canon: [mira, kai], scenes });
  const result = analyzeTimelineContinuity(input);
  const again = analyzeTimelineContinuity(input);

  expect(result).toEqual(again);
  expect(result.issues).toHaveLength(1);
  const issue = result.issues[0];
  expect(issue).toMatchObject({
    kind: "dropped-character",
    severity: "info",
    entityId: mira.id,
    entityName: "Mira",
    fromSceneId: scenes[1]?.sceneId,
    toSceneId: null,
    fromOrder: 2,
    toOrder: null,
  });
  expect(issue?.message).toContain("Mira");
  expect(issue?.evidence.length).toBeGreaterThan(0);
  expect(issue?.suggestion.length).toBeGreaterThan(0);
  expect(timelineReport.parse(result)).toEqual(result);
});

test("does not emit dropped-character notes for books with fewer than five scenes", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const scenes = [
    scene({ text: "Mira waited." }),
    scene({ text: "Mira slept." }),
    scene({ text: "Kai walked." }),
    scene({ text: "Kai stood guard." }),
  ];
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira, kai], scenes }));
  expect(result.issues).toEqual([]);
});

test("dropped-character requires two first-half appearances and three final absences", () => {
  const mira = canon({ name: "Mira" });

  const onlyOnce = analyzeTimelineContinuity(
    snapshot({
      canon: [mira],
      scenes: [
        scene({ text: "Mira waited." }),
        scene({ text: "Kai walked." }),
        scene({ text: "Kai walked." }),
        scene({ text: "Kai walked." }),
        scene({ text: "Kai walked." }),
      ],
    }),
  );
  expect(onlyOnce.issues).toEqual([]);

  const onlyTwoFinalAbsences = analyzeTimelineContinuity(
    snapshot({
      canon: [mira],
      scenes: [
        scene({ text: "Mira waited." }),
        scene({ text: "Mira waited." }),
        scene({ text: "Kai walked." }),
        scene({ text: "Mira walked." }),
        scene({ text: "Kai walked." }),
        scene({ text: "Kai walked." }),
      ],
    }),
  );
  expect(onlyTwoFinalAbsences.issues).toEqual([]);

  const droppedFromMiddle = analyzeTimelineContinuity(
    snapshot({
      canon: [mira],
      scenes: [
        scene({ title: "One", text: "Mira waited." }),
        scene({ title: "Two", text: "Kai walked." }),
        scene({ title: "Three", text: "Mira walked." }),
        scene({ title: "Four", text: "Kai walked." }),
        scene({ title: "Five", text: "Kai walked." }),
        scene({ title: "Six", text: "Kai walked." }),
      ],
    }),
  );
  expect(droppedFromMiddle.issues).toHaveLength(1);
  expect(droppedFromMiddle.issues[0]).toMatchObject({
    kind: "dropped-character",
    severity: "info",
    fromOrder: 3,
    toOrder: null,
  });
});

test("builds ordered character traces only for established characters that appear", () => {
  const mira = canon({ name: "Mira" });
  const kai = canon({ name: "Kai" });
  const draft = canon({ name: "Draft", status: "proposed" });
  const first = scene({ title: "One", text: "Mira was in North Tower." });
  const second = scene({
    title: "Two",
    text: "Mira was in Harbor Tavern. Mira was wounded.",
  });
  const third = scene({ title: "Three", text: "Kai waited." });
  const result = analyzeTimelineContinuity(
    snapshot({ canon: [mira, kai, draft], scenes: [first, second, third] }),
  );

  const trace = (entityId: string) => result.traces.find((item) => item.entityId === entityId);
  expect(trace(mira.id)?.appearances).toEqual([
    {
      sceneId: first.sceneId,
      order: 1,
      sceneTitle: "One",
      location: "North Tower",
      injured: false,
    },
    {
      sceneId: second.sceneId,
      order: 2,
      sceneTitle: "Two",
      location: "Harbor Tavern",
      injured: true,
    },
  ]);
  expect(trace(kai.id)?.appearances).toEqual([
    {
      sceneId: third.sceneId,
      order: 3,
      sceneTitle: "Three",
      location: null,
      injured: false,
    },
  ]);
  expect(trace(draft.id)).toBeUndefined();
});

test("caps issues at 60 while satisfying the report schema", () => {
  const characters = Array.from({ length: 65 }, (_, index) =>
    canon({ name: `Hero ${String.fromCharCode(65 + (index % 26))}${Math.floor(index / 26)}` }),
  );
  const firstText = characters.map((character) => `${character.name} was in North Tower.`).join(" ");
  const secondText = characters.map((character) => `${character.name} was in Harbor Tavern.`).join(" ");
  const result = analyzeTimelineContinuity(
    snapshot({
      canon: characters,
      scenes: [scene({ text: firstText }), scene({ text: secondText })],
    }),
  );

  expect(result.issues).toHaveLength(60);
  expect(timelineReport.safeParse(result).success).toBe(true);
});

test("truncates long values safely without splitting UTF-16 surrogate pairs", () => {
  const mira = canon({ name: "Mira" });
  const longPlace = "𐐀".repeat(150);
  const longTitle = `A${"😀".repeat(69)}`;
  const first = scene({
    title: longTitle,
    text: `Mira was in ${longPlace}. ${"😀".repeat(200)}`,
  });
  const second = scene({ title: "Two", text: "Mira was in North Tower." });
  const result = analyzeTimelineContinuity(snapshot({ canon: [mira], scenes: [first, second] }));

  expect(timelineReport.safeParse(result).success).toBe(true);
  const location = result.traces[0]?.appearances[0]?.location ?? "";
  expect(location.length).toBeLessThanOrEqual(120);
  expect(hasUnpairedSurrogate(location)).toBe(false);
  for (const value of collectStrings(result)) {
    expect(hasUnpairedSurrogate(value)).toBe(false);
  }
});

test("analyzes 40 scenes x 25 characters in under 50 ms", () => {
  const characters = Array.from({ length: 25 }, (_, index) =>
    canon({ name: `Character ${String.fromCharCode(65 + index)}` }),
  );
  const scenes: Scene[] = [];
  for (let sceneIndex = 0; sceneIndex < 40; sceneIndex++) {
    const sentences: string[] = [];
    for (let characterIndex = 0; characterIndex < 25; characterIndex++) {
      const character = characters[characterIndex];
      if (!character) continue;
      const place = `Place ${String.fromCharCode(65 + ((sceneIndex + characterIndex) % 26))}`;
      sentences.push(`${character.name} was in ${place}.`);
    }
    scenes.push(scene({ text: sentences.join(" ") }));
  }

  const start = performance.now();
  const result = analyzeTimelineContinuity(snapshot({ canon: characters, scenes }));
  const elapsed = performance.now() - start;

  expect(result.traces).toHaveLength(25);
  expect(result.issues.length).toBeLessThanOrEqual(60);
  expect(timelineReport.safeParse(result).success).toBe(true);
  expect(elapsed).toBeLessThan(50);
});
