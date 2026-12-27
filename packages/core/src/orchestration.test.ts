import { expect, test } from "bun:test";
import { entityKinds } from "./index";
import {
  deduplicateCanonProposals,
  isListedThread,
  ownedCanonKindsFor,
  ROLE_OWNED_CANON_KINDS,
} from "./orchestration";
import { command, revision } from "./protocol";

test("specialist canon ownership disjointly partitions all 17 entityKinds", () => {
  const specialistSets = [
    ROLE_OWNED_CANON_KINDS["story-architect"],
    ROLE_OWNED_CANON_KINDS.worldbuild,
    ROLE_OWNED_CANON_KINDS["character-forge"],
  ];
  const seen = new Set<string>();
  for (const set of specialistSets) {
    for (const kind of set) {
      expect(seen.has(kind)).toBe(false);
      seen.add(kind);
    }
  }
  expect(seen.size).toBe(entityKinds.length);
  for (const kind of entityKinds) expect(seen.has(kind)).toBe(true);
  expect(ROLE_OWNED_CANON_KINDS["reader-simulation"]).toEqual([]);
  expect(ROLE_OWNED_CANON_KINDS["scene-writer"]).toEqual([]);
  expect(ROLE_OWNED_CANON_KINDS["chapter-writer"]).toEqual([]);
  expect(ROLE_OWNED_CANON_KINDS["scene-reviser"]).toEqual([]);
});

test("discover yields kinds already claimed by peer specialists", () => {
  const owned = ownedCanonKindsFor("discover", ["discover", "character-forge", "worldbuild"]);
  expect(owned).toEqual(["event", "plot", "theme", "decision", "conflict"]);
});

test("deduplicateCanonProposals merges duplicates, skips unchanged canon, and flags trait conflicts", () => {
  const msg1 = crypto.randomUUID();
  const msg2 = crypto.randomUUID();
  const establishedCanon = [
    {
      id: crypto.randomUUID(),
      version: 1,
      kind: "location" as const,
      name: "Salt Pier",
      description: "Weathered timber pier.",
      facts: [{ key: "detail" as const, value: "Fog horn sounds at dusk" }],
      quote: "",
      status: "approved" as const,
      origin: "author" as const,
      sourceId: null,
      createdAt: 1,
    },
  ];
  const result = deduplicateCanonProposals(
    [
      {
        role: "worldbuild",
        sourceId: msg1,
        concept: {
          kind: "location",
          name: "  salt  pier ",
          description: "Same pier",
          facts: [{ key: "detail", value: "fog horn sounds at dusk" }],
          quote: "",
        },
      },
      {
        role: "character-forge",
        sourceId: msg1,
        concept: {
          kind: "character",
          name: "Mira",
          description: "Harbor pilot.",
          facts: [
            { key: "eyes", value: "green" },
            { key: "age", value: "34" },
          ],
          quote: "Mira had green eyes",
        },
      },
      {
        role: "discover",
        sourceId: msg2,
        concept: {
          kind: "character",
          name: "mira",
          description: "Experienced harbor pilot who knows the reef currents.",
          facts: [
            { key: "eyes", value: "amber" },
            { key: "hair", value: "black" },
          ],
          quote: "",
        },
      },
    ],
    establishedCanon,
  );

  expect(result.unique).toHaveLength(1);
  expect(result.duplicateCount).toBe(2);
  expect(result.unique[0]?.roles).toEqual(["character-forge", "discover"]);
  expect(result.unique[0]?.concept.description).toContain("reef currents");
  expect(result.unique[0]?.concept.quote).toBe("Mira had green eyes");
  expect(result.conflicts).toHaveLength(1);
  expect(result.conflicts[0]?.factKey).toBe("eyes");
  expect(result.conflicts[0]?.values).toEqual([
    { role: "character-forge", value: "green" },
    { role: "discover", value: "amber" },
  ]);
});

test("orchestration and draft commands validate strictly", () => {
  const projectId = crypto.randomUUID();
  const parentThreadId = crypto.randomUUID();
  const validStart = {
    type: "orchestration.start" as const,
    projectId,
    parentThreadId,
    coordinatorModelId: "local:rules",
    roles: ["story-architect", "worldbuild", "scene-writer"] as const,
    depth: "deep" as const,
    writingMode: "propose" as const,
    roleModels: {
      "story-architect": "codex:gpt-5",
      "scene-writer": "antigravity:gemini-3-pro",
    },
    goal: "Outline and draft the lighthouse confrontation.",
  };
  expect(command.safeParse(validStart).success).toBe(true);
  expect(command.safeParse({ ...validStart, roles: [] }).success).toBe(false);
  expect(command.safeParse({ ...validStart, roles: ["worldbuild", "worldbuild"] }).success).toBe(false);

  const validDraft = {
    type: "draft.request" as const,
    projectId,
    threadId: parentThreadId,
    modelId: "local:rules",
    skill: "scene-writer" as const,
    mode: "create-scene" as const,
    writingMode: "direct-commit" as const,
    instruction: "Draft Chapter 1 opening in the fog.",
  };
  expect(command.safeParse(validDraft).success).toBe(true);

  const agentRevision = {
    id: crypto.randomUUID(),
    sceneId: crypto.randomUUID(),
    parentId: null,
    sourceId: null,
    createdAt: 100,
    title: "Chapter 1",
    reason: "agent-draft" as const,
    changeId: null,
    words: 420,
    provenance: {
      origin: "agent" as const,
      runId: crypto.randomUUID(),
      skill: "scene-writer" as const,
      modelId: "antigravity:gemini-3-pro",
      summary: "Drafted opening scene from beat brief.",
    },
  };
  expect(revision.safeParse(agentRevision).success).toBe(true);
  expect(isListedThread({ delegated: undefined })).toBe(true);
  expect(isListedThread({ delegated: { batchId: crypto.randomUUID(), role: "worldbuild" } })).toBe(
    false,
  );
});
