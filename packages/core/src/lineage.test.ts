import { expect, test } from "bun:test";
import { diagnose } from "./compiler";
import type { Canon, Diagnostic } from "./index";
import { established, wordCount } from "./index";
import {
  buildDelegationBatches,
  buildThreadLineage,
  compactionBrief,
  delegationBatch,
  summarizeThreadContext,
  threadBranchNode,
  threadLineage,
} from "./lineage";
import type { Change, Message, Run, Scene, Snapshot, Thread } from "./protocol";

type Exception = Snapshot["exceptions"][number];

const uuid = () => crypto.randomUUID();

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: uuid(),
    title: "Thread",
    createdAt: 0,
    modelId: null,
    parentId: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<Run> & { threadId: string }): Run {
  return {
    id: uuid(),
    modelId: "local:rules",
    skill: "discover",
    createdAt: 0,
    status: "completed",
    error: null,
    finishedAt: null,
    inputId: uuid(),
    ...overrides,
  };
}

function makeMessage(overrides: Partial<Message> & { threadId: string; runId: string }): Message {
  return {
    id: uuid(),
    role: "author",
    text: "Hello.",
    createdAt: 0,
    ...overrides,
  };
}

function makeCanon(overrides: Partial<Canon> = {}): Canon {
  return {
    id: uuid(),
    version: 1,
    status: "approved",
    sourceId: null,
    createdAt: 0,
    origin: "author",
    kind: "character",
    name: "Mira",
    description: "A character.",
    facts: [],
    quote: "",
    ...overrides,
  };
}

function makeDiagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
  return {
    entityId: uuid(),
    version: 1,
    key: "eyes",
    from: 10,
    to: 14,
    actual: "blue",
    expected: "green",
    evidence: "Mira had blue eyes.",
    message: "Mira — canon eye color is “green”, but the text says “blue”.",
    resolution: "Replace “blue” with “green”.",
    severity: "warning",
    confidence: 0.95,
    ...overrides,
  };
}

function makeChange(overrides: Partial<Change> & { sceneId: string; runId: string }): Change {
  return {
    id: uuid(),
    baseId: uuid(),
    createdAt: 0,
    diagnostic: makeDiagnostic(),
    replacement: "green",
    rationale: "Restores canon eye color.",
    status: "accepted",
    decidedAt: 10,
    ...overrides,
  };
}

function makeScene(overrides: Partial<Scene> = {}): Scene {
  const text = overrides.doc?.text ?? "Mira had blue eyes.";
  return {
    id: uuid(),
    sceneId: uuid(),
    parentId: null,
    sourceId: null,
    createdAt: 0,
    title: "Scene",
    reason: "created",
    changeId: null,
    words: wordCount(text),
    doc: { text, marks: [] },
    ...overrides,
  };
}

function makeException(overrides: Partial<Exception> & { sceneId: string; baseId: string }): Exception {
  return {
    id: uuid(),
    from: 10,
    entityId: uuid(),
    version: 1,
    reason: "Intentional disguise.",
    createdAt: 0,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    project: {
      id: uuid(),
      title: "Test Book",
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
    scenes: [],
    revisions: [],
    sequence: 0,
    ...overrides,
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

test("builds deterministic depth-first lineage for root and multi-level branches", () => {
  const root = makeThread({ title: "Root", createdAt: 10, modelId: "local:rules" });
  const childOne = makeThread({ title: "Child One", parentId: root.id, createdAt: 20 });
  const childTwo = makeThread({ title: "Child Two", parentId: root.id, createdAt: 30 });
  const grandchild = makeThread({ title: "Grandchild", parentId: childOne.id, createdAt: 40 });

  const rootRun1 = makeRun({ threadId: root.id, skill: "worldbuild", createdAt: 15, finishedAt: 25 });
  const rootRun2 = makeRun({ threadId: root.id, skill: "discover", createdAt: 26, finishedAt: 45 });
  const childRun = makeRun({ threadId: childOne.id, skill: "story-architect", createdAt: 50 });

  const rootMessage = makeMessage({ threadId: root.id, runId: rootRun1.id, createdAt: 12 });
  const rootMessage2 = makeMessage({ threadId: root.id, runId: rootRun2.id, createdAt: 27 });
  const childMessage = makeMessage({ threadId: childOne.id, runId: childRun.id, createdAt: 55 });

  const rootProposal = makeCanon({
    name: "Proposal Root",
    sourceId: rootMessage.id,
    status: "proposed",
  });
  const rootProposalV2 = makeCanon({
    id: rootProposal.id,
    version: 2,
    name: "Proposal Root",
    sourceId: rootMessage.id,
    status: "proposed",
  });
  const childProposal = makeCanon({
    name: "Proposal Child",
    sourceId: childMessage.id,
    status: "proposed",
  });

  const book = makeSnapshot({
    threads: [root, childOne, childTwo, grandchild],
    runs: [rootRun1, rootRun2, childRun],
    messages: [rootMessage, rootMessage2, childMessage],
    canon: [rootProposal, rootProposalV2, childProposal],
  });
  const lineage = buildThreadLineage(book);

  expect(lineage.nodes.map((node) => node.title)).toEqual([
    "Root",
    "Child One",
    "Grandchild",
    "Child Two",
  ]);
  expect(lineage.nodes.map((node) => node.depth)).toEqual([0, 1, 2, 1]);
  expect(lineage.roots).toEqual([root.id]);
  expect(lineage.totalBranches).toBe(4);
  expect(threadLineage.parse(lineage)).toEqual(lineage);
  expect(buildThreadLineage(book)).toEqual(lineage);

  const [rootNode, childOneNode, grandchildNode, childTwoNode] = lineage.nodes;
  expect(rootNode).toMatchObject({
    threadId: root.id,
    parentId: null,
    depth: 0,
    modelId: "local:rules",
    messageCount: 2,
    runCount: 2,
    skillsUsed: ["discover", "worldbuild"],
    proposalCount: 1,
    hasUnsentDraft: false,
    lastActivityAt: 45,
  });
  expect(childOneNode).toMatchObject({
    threadId: childOne.id,
    parentId: root.id,
    depth: 1,
    messageCount: 1,
    runCount: 1,
    skillsUsed: ["story-architect"],
    proposalCount: 1,
    lastActivityAt: 55,
  });
  expect(grandchildNode).toMatchObject({
    threadId: grandchild.id,
    depth: 2,
    messageCount: 0,
    runCount: 0,
    proposalCount: 0,
    lastActivityAt: 40,
  });
  expect(childTwoNode).toMatchObject({
    threadId: childTwo.id,
    parentId: root.id,
    depth: 1,
    lastActivityAt: 30,
  });
  expect(rootNode).toBeDefined();
  if (!rootNode) throw new Error("Expected root node");
  expect(threadBranchNode.parse(rootNode)).toEqual(rootNode);
});

test("supports branching threads with unsent drafts and ignores whitespace-only drafts", () => {
  const root = makeThread({ title: "Root", createdAt: 0 });
  const draftThread = makeThread({
    title: "Draft",
    parentId: root.id,
    createdAt: 5,
    note: { id: uuid(), text: "  A new direction  " },
  });
  const blankDraftThread = makeThread({
    title: "Blank",
    parentId: root.id,
    createdAt: 6,
    note: { id: uuid(), text: "   \n\t " },
  });
  const lineage = buildThreadLineage(makeSnapshot({ threads: [root, draftThread, blankDraftThread] }));
  const byTitle = new Map(lineage.nodes.map((node) => [node.title, node]));
  expect(byTitle.get("Draft")?.hasUnsentDraft).toBe(true);
  expect(byTitle.get("Blank")?.hasUnsentDraft).toBe(false);
  expect(byTitle.get("Root")?.hasUnsentDraft).toBe(false);
});

test("guards against cycles and dangling parent ids without losing threads", () => {
  const danglingParentId = uuid();
  const dangling = makeThread({ title: "Dangling", parentId: danglingParentId, createdAt: 1 });
  const cycleA = makeThread({ title: "Cycle A", createdAt: 2 });
  const cycleB = makeThread({ title: "Cycle B", parentId: cycleA.id, createdAt: 3 });
  cycleA.parentId = cycleB.id;
  const cycleChild = makeThread({ title: "Cycle Child", parentId: cycleA.id, createdAt: 4 });

  const selfCycle = makeThread({ title: "Self Cycle", createdAt: 5 });
  selfCycle.parentId = selfCycle.id;

  const threads = [cycleA, cycleB, cycleChild, dangling, selfCycle];
  const book = makeSnapshot({ threads });
  const lineage = buildThreadLineage(book);

  expect(lineage.nodes).toHaveLength(threads.length);
  expect(new Set(lineage.nodes.map((node) => node.threadId)).size).toBe(threads.length);
  expect(lineage.nodes.map((node) => node.threadId).sort()).toEqual(
    threads.map((thread) => thread.id).sort(),
  );
  expect(new Set(lineage.roots).size).toBe(lineage.roots.length);
  expect(lineage.totalBranches).toBe(threads.length);
  expect(lineage.nodes.every((node) => node.depth >= 0)).toBe(true);
  expect(threadLineage.parse(lineage)).toEqual(lineage);
  expect(buildThreadLineage(book)).toEqual(lineage);

  const danglingNode = lineage.nodes.find((node) => node.threadId === dangling.id);
  expect(danglingNode?.depth).toBe(0);
  expect(danglingNode?.parentId).toBe(danglingParentId);
  expect(lineage.roots).toContain(dangling.id);

  const briefs = threads.map((thread) => summarizeThreadContext(book, thread.id));
  for (const brief of briefs) {
    expect(compactionBrief.parse(brief)).toEqual(brief);
  }
  const childBrief = summarizeThreadContext(book, cycleChild.id);
  expect(childBrief.ancestorTitles).toEqual(["Cycle B", "Cycle A"]);
  expect(summarizeThreadContext(book, dangling.id).ancestorTitles).toEqual([]);
  expect(summarizeThreadContext(book, selfCycle.id).ancestorTitles).toEqual([]);
});

test("respects forkAt and only extracts open questions from completed lineage messages", () => {
  const parent = makeThread({ title: "Parent Thread", createdAt: 100 });
  const child = makeThread({
    title: "Child Thread",
    parentId: parent.id,
    forkAt: 2,
    createdAt: 200,
  });

  const parentRun = makeRun({ threadId: parent.id, status: "completed", createdAt: 100 });
  const failedRun = makeRun({
    threadId: parent.id,
    status: "failed",
    createdAt: 120,
    finishedAt: 130,
  });
  const childRun = makeRun({ threadId: child.id, status: "completed", createdAt: 230 });

  const beforeFork = makeMessage({
    threadId: parent.id,
    runId: parentRun.id,
    text: "Before the fork?",
    createdAt: 105,
  });
  const failedBeforeFork = makeMessage({
    threadId: parent.id,
    runId: failedRun.id,
    text: "Failed run question?",
    createdAt: 125,
  });
  const afterFork = makeMessage({
    threadId: parent.id,
    runId: parentRun.id,
    text: "After the fork?",
    createdAt: 300,
  });
  const childQuestion = makeMessage({
    threadId: child.id,
    runId: childRun.id,
    text: "We need a decision. In the child?\nA statement follows.",
    createdAt: 235,
  });

  const book = makeSnapshot({
    threads: [parent, child],
    messages: [beforeFork, failedBeforeFork, afterFork, childQuestion],
    runs: [parentRun, failedRun, childRun],
  });

  const parentBrief = summarizeThreadContext(book, parent.id);
  expect(parentBrief.openQuestions).toEqual(["After the fork?", "Before the fork?"]);

  const childBrief = summarizeThreadContext(book, child.id);
  expect(childBrief.ancestorTitles).toEqual(["Parent Thread"]);
  expect(childBrief.openQuestions).toEqual(["In the child?", "Before the fork?"]);
  expect(childBrief.openQuestions).not.toContain("After the fork?");
  expect(childBrief.openQuestions).not.toContain("Failed run question?");
});

test("deduplicates recent open questions and caps them at eight", () => {
  const thread = makeThread({ title: "Many Questions", createdAt: 0 });
  const runs: Run[] = [];
  const messages: Message[] = [];
  for (let index = 1; index <= 10; index++) {
    const run = makeRun({ threadId: thread.id, createdAt: index });
    runs.push(run);
    messages.push(
      makeMessage({
        threadId: thread.id,
        runId: run.id,
        text: `Question ${index}?`,
        createdAt: index,
      }),
    );
  }
  const duplicateRun = makeRun({ threadId: thread.id, createdAt: 20 });
  runs.push(duplicateRun);
  messages.push(
    makeMessage({
      threadId: thread.id,
      runId: duplicateRun.id,
      text: "Question 10?",
      createdAt: 20,
    }),
  );

  const brief = summarizeThreadContext(makeSnapshot({ threads: [thread], runs, messages }), thread.id);
  expect(brief.openQuestions).toHaveLength(8);
  expect(new Set(brief.openQuestions).size).toBe(8);
  expect(brief.openQuestions).toEqual([
    "Question 10?",
    "Question 9?",
    "Question 8?",
    "Question 7?",
    "Question 6?",
    "Question 5?",
    "Question 4?",
    "Question 3?",
  ]);
});

test("orders established canon locked-first then by name and excludes unestablished entries", () => {
  const zeta = makeCanon({
    name: "Zeta",
    kind: "location",
    status: "approved",
    description: "  A   distant   city. ",
  });
  const alpha = makeCanon({
    name: "Alpha",
    kind: "character",
    status: "locked",
    description: "The  protagonist.",
  });
  const beta = makeCanon({
    name: "Beta",
    kind: "object",
    status: "approved",
    description: `A${"😀".repeat(200)}`,
  });
  const proposed = makeCanon({ name: "Proposed", status: "proposed" });
  const disputed = makeCanon({ name: "Disputed", status: "disputed" });
  const idea = makeCanon({ name: "Idea", status: "idea" });
  const deprecated = makeCanon({ name: "Deprecated", status: "deprecated" });
  const supersededId = uuid();
  const oldApproved = makeCanon({
    id: supersededId,
    version: 1,
    name: "Old Name",
    status: "approved",
  });
  const newDeprecated = makeCanon({
    id: supersededId,
    version: 2,
    name: "New Name",
    status: "deprecated",
  });
  const thread = makeThread({ title: "Canon Thread" });
  const book = makeSnapshot({
    threads: [thread],
    canon: [zeta, alpha, beta, proposed, disputed, idea, deprecated, oldApproved, newDeprecated],
  });

  const brief = summarizeThreadContext(book, thread.id);
  expect(brief.establishedCanon.map((item) => item.name)).toEqual(["Alpha", "Beta", "Zeta"]);
  expect(brief.establishedCanon.map((item) => item.status)).toEqual(["locked", "approved", "approved"]);
  expect(brief.establishedCanon[0]).toEqual({
    id: alpha.id,
    name: "Alpha",
    kind: "character",
    status: "locked",
    summary: "The protagonist.",
  });
  expect(brief.establishedCanon[2]?.summary).toBe("A distant city.");
  const betaSummary = brief.establishedCanon[1]?.summary ?? "";
  expect(betaSummary.length).toBeLessThanOrEqual(240);
  expect(hasUnpairedSurrogate(betaSummary)).toBe(false);
  expect(betaSummary.startsWith("A")).toBe(true);
  expect(compactionBrief.parse(brief)).toEqual(brief);
});

test("caps established canon at 24 entries after locking and name ordering", () => {
  const thread = makeThread({ title: "Many Canon" });
  const canon = Array.from({ length: 30 }, (_, index) =>
    makeCanon({
      name: `Entry ${String(index).padStart(2, "0")}`,
      status: index === 29 ? "locked" : "approved",
    }),
  );
  const brief = summarizeThreadContext(makeSnapshot({ threads: [thread], canon }), thread.id);
  expect(brief.establishedCanon).toHaveLength(24);
  expect(brief.establishedCanon[0]?.name).toBe("Entry 29");
  expect(brief.establishedCanon[0]?.status).toBe("locked");
  expect(compactionBrief.parse(brief)).toEqual(brief);
});

test("recent decisions include established canon and accepted or rejected changes", () => {
  const thread = makeThread({ title: "Decisions" });
  const scene = makeScene({ title: "The Gate" });
  const run = makeRun({ threadId: thread.id });
  const accepted = makeChange({
    sceneId: scene.sceneId,
    baseId: scene.id,
    runId: run.id,
    status: "accepted",
    decidedAt: 50,
    createdAt: 40,
    replacement: "green",
  });
  const rejected = makeChange({
    sceneId: scene.sceneId,
    baseId: scene.id,
    runId: run.id,
    status: "rejected",
    decidedAt: 60,
    createdAt: 41,
    replacement: "amber",
  });
  const pending = makeChange({
    sceneId: scene.sceneId,
    baseId: scene.id,
    runId: run.id,
    status: "pending",
    decidedAt: null,
    createdAt: 70,
    replacement: "violet",
  });
  const outdated = makeChange({
    sceneId: scene.sceneId,
    baseId: scene.id,
    runId: run.id,
    status: "outdated",
    decidedAt: null,
    createdAt: 75,
    replacement: "silver",
  });
  const locked = makeCanon({
    name: "Locked Lore",
    kind: "rule",
    status: "locked",
    createdAt: 80,
  });
  const approved = makeCanon({
    name: "Approved Lore",
    kind: "plot",
    status: "approved",
    createdAt: 55,
  });
  const proposed = makeCanon({ name: "Not Decided", status: "proposed", createdAt: 90 });

  const book = makeSnapshot({
    threads: [thread],
    runs: [run],
    scenes: [scene],
    changes: [accepted, rejected, pending, outdated],
    canon: [locked, approved, proposed],
  });

  const brief = summarizeThreadContext(book, thread.id);
  expect(brief.recentDecisions).toHaveLength(4);
  expect(brief.recentDecisions[0]).toContain("Locked Lore");
  expect(brief.recentDecisions.join("\n")).toContain("Rejected");
  expect(brief.recentDecisions.join("\n")).toContain("Accepted");
  expect(brief.recentDecisions.join("\n")).toContain("The Gate");
  expect(brief.recentDecisions.join("\n")).toContain("Approved Lore");
  expect(brief.recentDecisions.join("\n")).not.toContain("Not Decided");
  expect(brief.recentDecisions.join("\n")).not.toContain("violet");
  expect(brief.recentDecisions.join("\n")).not.toContain("silver");
  expect(brief.recentDecisions.every((item) => item.length <= 240)).toBe(true);
  expect(compactionBrief.parse(brief)).toEqual(brief);
});

test("counts unresolved issues across scenes using diagnose and matched exceptions", () => {
  const mira = makeCanon({
    name: "Mira",
    kind: "character",
    status: "approved",
    version: 1,
    facts: [{ key: "eyes", value: "green" }],
  });
  const firstText = "Mira had blue eyes.";
  const firstScene = makeScene({ title: "First", doc: { text: firstText, marks: [] } });
  const secondScene = makeScene({
    title: "Second",
    doc: { text: "Mira had blue eyes again.", marks: [] },
  });
  const findings = diagnose(firstText, [mira]);
  expect(findings).toHaveLength(1);
  const finding = findings[0];
  expect(finding).toBeDefined();

  const exception = makeException({
    sceneId: firstScene.sceneId,
    baseId: firstScene.id,
    from: finding?.from ?? 0,
    entityId: mira.id,
    version: mira.version,
  });

  const thread = makeThread({ title: "Continuity" });
  const withoutException = summarizeThreadContext(
    makeSnapshot({
      threads: [thread],
      canon: [mira],
      scenes: [firstScene, secondScene],
    }),
    thread.id,
  );
  expect(withoutException.unresolvedIssues).toBe(2);

  const withException = summarizeThreadContext(
    makeSnapshot({
      threads: [thread],
      canon: [mira],
      scenes: [firstScene, secondScene],
      exceptions: [exception],
    }),
    thread.id,
  );
  expect(withException.unresolvedIssues).toBe(1);
  expect(compactionBrief.parse(withException)).toEqual(withException);
});

test("throws for an unknown thread id", () => {
  const book = makeSnapshot({ threads: [makeThread({ title: "Only Thread" })] });
  expect(() => summarizeThreadContext(book, uuid())).toThrow("Thread not found in this book.");
});

test("renders a deterministic, schema-valid, UTF-16-safe markdown brief", () => {
  const ancestor = makeThread({ title: "Ancestor Draft", createdAt: 0 });
  const thread = makeThread({
    title: "Current Branch",
    parentId: ancestor.id,
    forkAt: 1,
    createdAt: 10,
  });
  const ancestorRun = makeRun({ threadId: ancestor.id, createdAt: 1 });
  const threadRun = makeRun({ threadId: thread.id, createdAt: 11 });
  const ancestorMessage = makeMessage({
    threadId: ancestor.id,
    runId: ancestorRun.id,
    text: "Should the gate stay locked?",
    createdAt: 2,
  });
  const threadMessage = makeMessage({
    threadId: thread.id,
    runId: threadRun.id,
    text: "Is the key hidden?",
    createdAt: 12,
  });
  const scene = makeScene({ title: "The Gate", doc: { text: "Mira had blue eyes.", marks: [] } });
  const canon = makeCanon({
    name: "Mira",
    status: "locked",
    description: "A sharp-eyed scout.",
    facts: [{ key: "eyes", value: "green" }],
  });
  const change = makeChange({
    sceneId: scene.sceneId,
    baseId: scene.id,
    runId: threadRun.id,
    status: "accepted",
    decidedAt: 20,
    replacement: "green",
  });

  const book = makeSnapshot({
    threads: [ancestor, thread],
    runs: [ancestorRun, threadRun],
    messages: [ancestorMessage, threadMessage],
    canon: [canon],
    scenes: [scene],
    changes: [change],
  });

  const brief = summarizeThreadContext(book, thread.id);
  expect(compactionBrief.parse(brief)).toEqual(brief);
  expect(summarizeThreadContext(book, thread.id)).toEqual(brief);
  expect(brief.threadId).toBe(thread.id);
  expect(brief.threadTitle).toBe("Current Branch");
  expect(brief.ancestorTitles).toEqual(["Ancestor Draft"]);
  expect(brief.unresolvedIssues).toBe(1);
  expect(brief.markdown).toContain("Current Branch");
  expect(brief.markdown).toContain("Ancestor Draft");
  expect(brief.markdown).toContain("Mira");
  expect(brief.markdown).toContain("Should the gate stay locked?");
  expect(brief.markdown).toContain("Is the key hidden?");
  expect(brief.markdown).toContain("The Gate");
  expect(brief.markdown).toContain("Unresolved");
  expect(brief.markdown.length).toBeLessThanOrEqual(12000);

  const snapshotBefore = JSON.stringify(book);
  summarizeThreadContext(book, thread.id);
  buildThreadLineage(book);
  expect(JSON.stringify(book)).toBe(snapshotBefore);
  for (const value of collectStrings(brief)) {
    expect(hasUnpairedSurrogate(value)).toBe(false);
  }
});

test("truncates oversized markdown and fields without splitting UTF-16 surrogate pairs", () => {
  const thread = makeThread({ title: "Huge Brief" });
  const canon = Array.from({ length: 24 }, (_, index) =>
    makeCanon({
      name: `${String(index).padStart(2, "0")}${"😀".repeat(69)}`,
      status: index % 2 === 0 ? "locked" : "approved",
      description: "𐐀".repeat(120),
    }),
  );
  const runs: Run[] = [];
  const messages: Message[] = [];
  for (let index = 0; index < 8; index++) {
    const run = makeRun({ threadId: thread.id, createdAt: index });
    runs.push(run);
    messages.push(
      makeMessage({
        threadId: thread.id,
        runId: run.id,
        text: `${"😀".repeat(150)} question ${index}?`,
        createdAt: index,
      }),
    );
  }
  const book = makeSnapshot({ threads: [thread], canon, runs, messages });
  const brief = summarizeThreadContext(book, thread.id);

  expect(compactionBrief.safeParse(brief).success).toBe(true);
  expect(brief.markdown.length).toBeLessThanOrEqual(12000);
  expect(hasUnpairedSurrogate(brief.markdown)).toBe(false);
  for (const item of brief.establishedCanon) {
    expect(item.summary.length).toBeLessThanOrEqual(240);
    expect(item.name.length).toBeLessThanOrEqual(140);
  }
  for (const question of brief.openQuestions) {
    expect(question.length).toBeGreaterThanOrEqual(1);
    expect(question.length).toBeLessThanOrEqual(240);
  }
  for (const decision of brief.recentDecisions) {
    expect(decision.length).toBeGreaterThanOrEqual(1);
    expect(decision.length).toBeLessThanOrEqual(240);
  }
  for (const value of collectStrings(brief)) {
    expect(hasUnpairedSurrogate(value)).toBe(false);
  }
});

test("schemas validate valid shapes and reject malformed or extra fields", () => {
  const threadId = uuid();
  const validNode = {
    threadId,
    parentId: null,
    title: "Root",
    depth: 0,
    modelId: null,
    messageCount: 0,
    runCount: 0,
    skillsUsed: ["discover"],
    proposalCount: 0,
    hasUnsentDraft: false,
    lastActivityAt: 0,
  };
  expect(threadBranchNode.safeParse(validNode).success).toBe(true);
  expect(threadBranchNode.safeParse({ ...validNode, extra: true }).success).toBe(false);
  expect(threadBranchNode.safeParse({ ...validNode, depth: -1 }).success).toBe(false);
  expect(threadBranchNode.safeParse({ ...validNode, messageCount: 1.5 }).success).toBe(false);
  expect(
    threadBranchNode.safeParse({ ...validNode, skillsUsed: Array.from({ length: 13 }, () => "a") })
      .success,
  ).toBe(false);
  expect(threadBranchNode.safeParse({ ...validNode, skillsUsed: ["x".repeat(41)] }).success).toBe(false);

  const validLineage = { nodes: [validNode], roots: [threadId], totalBranches: 1 };
  expect(threadLineage.safeParse(validLineage).success).toBe(true);
  expect(threadLineage.safeParse({ ...validLineage, extra: 1 }).success).toBe(false);
  expect(threadLineage.safeParse({ ...validLineage, totalBranches: -1 }).success).toBe(false);

  const validBrief = {
    threadId,
    threadTitle: "Root",
    ancestorTitles: [],
    establishedCanon: [
      { id: uuid(), name: "Mira", kind: "character", status: "approved", summary: "Scout." },
    ],
    openQuestions: ["Why?"],
    recentDecisions: ["Approved character “Mira”"],
    unresolvedIssues: 0,
    markdown: "# Brief",
  };
  expect(compactionBrief.safeParse(validBrief).success).toBe(true);
  expect(compactionBrief.safeParse({ ...validBrief, extra: true }).success).toBe(false);
  expect(
    compactionBrief.safeParse({
      ...validBrief,
      establishedCanon: [
        { id: uuid(), name: "Mira", kind: "character", status: "proposed", summary: "Scout." },
      ],
    }).success,
  ).toBe(false);
  expect(compactionBrief.safeParse({ ...validBrief, markdown: "x".repeat(12001) }).success).toBe(false);
  expect(compactionBrief.safeParse({ ...validBrief, openQuestions: ["x".repeat(241)] }).success).toBe(
    false,
  );
  const tooManyQuestions = Array.from({ length: 9 }, (_, index) => `Question ${index}?`);
  expect(compactionBrief.safeParse({ ...validBrief, openQuestions: tooManyQuestions }).success).toBe(
    false,
  );
  expect(
    compactionBrief.safeParse({
      ...validBrief,
      establishedCanon: Array.from({ length: 25 }, () => ({
        id: uuid(),
        name: "Mira",
        kind: "character",
        status: "approved",
        summary: "Scout.",
      })),
    }).success,
  ).toBe(false);
});

test("uses only established canon for unresolved diagnostics", () => {
  const miraApproved = makeCanon({
    name: "Mira",
    status: "approved",
    version: 1,
    facts: [{ key: "eyes", value: "green" }],
  });
  const miraProposed = makeCanon({
    id: miraApproved.id,
    name: "Mira",
    status: "proposed",
    version: 2,
    facts: [{ key: "eyes", value: "green" }],
  });
  const scene = makeScene({ doc: { text: "Mira had blue eyes.", marks: [] } });
  const thread = makeThread({ title: "Canon Check" });
  expect(established(miraApproved)).toBe(true);
  expect(established(miraProposed)).toBe(false);
  const brief = summarizeThreadContext(
    makeSnapshot({ threads: [thread], canon: [miraApproved, miraProposed], scenes: [scene] }),
    thread.id,
  );
  expect(brief.unresolvedIssues).toBe(0);
});

test("handles deep thread chains iteratively without stack overflow and caps ancestorTitles at 16", () => {
  const depth = 3000;
  const threads: Thread[] = [];
  let parentId: string | null = null;
  for (let i = 0; i < depth; i++) {
    const t = makeThread({
      title: `Branch ${i}`,
      parentId,
      createdAt: 1_700_000_000_000 + i,
    });
    threads.push(t);
    parentId = t.id;
  }
  const book = makeSnapshot({ threads });
  const lineage = buildThreadLineage(book);
  expect(lineage.totalBranches).toBe(depth);
  expect(lineage.nodes[depth - 1]?.depth).toBe(depth - 1);

  const leaf = threads[depth - 1];
  expect(leaf).toBeDefined();
  if (!leaf) return;
  const brief = summarizeThreadContext(book, leaf.id);
  expect(brief.ancestorTitles).toHaveLength(16);
  expect(brief.ancestorTitles[0]).toBe(`Branch ${depth - 17}`);
  expect(brief.ancestorTitles[15]).toBe(`Branch ${depth - 2}`);
});

test("buildDelegationBatches groups parallel child branches and computes aggregate status and proposals", () => {
  const parent = makeThread({ title: "Main plot", createdAt: 100 });
  const batchId = uuid();
  const childA = makeThread({
    title: "Story architect · Harbor",
    parentId: parent.id,
    forkAt: 0,
    createdAt: 200,
    delegated: { batchId, role: "story-architect" },
  });
  const childB = makeThread({
    title: "Worldbuilder · Harbor",
    parentId: parent.id,
    forkAt: 0,
    createdAt: 201,
    delegated: { batchId, role: "worldbuild" },
  });
  const childC = makeThread({
    title: "Beta reader · Harbor",
    parentId: parent.id,
    forkAt: 0,
    createdAt: 202,
    delegated: { batchId, role: "reader-simulation" },
  });
  const inputA = uuid();
  const inputB = uuid();
  const inputC = uuid();
  const runA = makeRun({
    threadId: childA.id,
    skill: "story-architect",
    status: "completed",
    inputId: inputA,
    createdAt: 200,
    finishedAt: 250,
  });
  const runB = makeRun({
    threadId: childB.id,
    skill: "worldbuild",
    status: "running",
    inputId: inputB,
    createdAt: 201,
  });
  const runC = makeRun({
    threadId: childC.id,
    skill: "reader-simulation",
    status: "failed",
    error: "Timed out.",
    inputId: inputC,
    createdAt: 202,
    finishedAt: 260,
  });
  const book = makeSnapshot({
    threads: [parent, childA, childB, childC],
    runs: [runA, runB, runC],
    messages: [
      makeMessage({
        id: inputA,
        threadId: childA.id,
        runId: runA.id,
        role: "author",
        text: "Why do the harbor clocks stop at dusk?",
        createdAt: 200,
      }),
      makeMessage({
        threadId: childA.id,
        runId: runA.id,
        role: "agent",
        text: "Tie the clocks to the tide bell.",
        createdAt: 250,
      }),
      makeMessage({
        id: inputB,
        threadId: childB.id,
        runId: runB.id,
        role: "author",
        text: "Why do the harbor clocks stop at dusk?",
        createdAt: 201,
      }),
      makeMessage({
        id: inputC,
        threadId: childC.id,
        runId: runC.id,
        role: "author",
        text: "Why do the harbor clocks stop at dusk?",
        createdAt: 202,
      }),
    ],
    canon: [makeCanon({ sourceId: inputA, origin: "agent", status: "proposed", name: "Tide Bell" })],
  });

  const lineage = buildThreadLineage(book);
  expect(lineage.nodes.find((n) => n.threadId === childA.id)?.delegated).toEqual({
    batchId,
    role: "story-architect",
  });

  const batches = buildDelegationBatches(book, parent.id);
  expect(batches).toHaveLength(1);
  const batch = batches[0];
  if (!batch) throw new Error("missing batch");
  expect(delegationBatch.safeParse(batch).success).toBe(true);
  expect(batch.status).toBe("running");
  expect(batch.prompt).toBe("Why do the harbor clocks stop at dusk?");
  expect(batch.totalProposals).toBe(1);
  expect(batch.activeRunIds).toEqual([runB.id]);
  expect(batch.branches.map((b) => [b.role, b.runStatus, b.proposalCount])).toEqual([
    ["story-architect", "completed", 1],
    ["worldbuild", "running", 0],
    ["reader-simulation", "failed", 0],
  ]);

  // Once the running branch finishes with a failure/cancel while another succeeded, aggregate is "partial".
  runB.status = "cancelled";
  const partial = buildDelegationBatches(book, parent.id)[0];
  expect(partial?.status).toBe("partial");
  expect(partial?.activeRunIds).toEqual([]);
  expect(partial?.forkAt).toBe(0);
});

test("buildDelegationBatches tracks latest run and reply after retrying a failed delegated branch", () => {
  const parent = makeThread({ title: "Main plot", createdAt: 100 });
  const batchId = uuid();
  const childA = makeThread({
    title: "Story architect · Harbor",
    parentId: parent.id,
    forkAt: 2,
    createdAt: 200,
    delegated: { batchId, role: "story-architect" },
  });
  const childB = makeThread({
    title: "Worldbuilder · Harbor",
    parentId: parent.id,
    forkAt: 2,
    createdAt: 201,
    delegated: { batchId, role: "worldbuild" },
  });
  const inputA = uuid();
  const inputB1 = uuid();
  const inputB2 = uuid();
  const runA = makeRun({
    threadId: childA.id,
    skill: "story-architect",
    status: "completed",
    inputId: inputA,
    createdAt: 200,
    finishedAt: 220,
  });
  const failedRunB = makeRun({
    threadId: childB.id,
    skill: "worldbuild",
    status: "failed",
    error: "Upstream timeout.",
    inputId: inputB1,
    createdAt: 201,
    finishedAt: 230,
  });
  const retryRunB = makeRun({
    threadId: childB.id,
    skill: "worldbuild",
    status: "running",
    error: null,
    inputId: inputB2,
    createdAt: 300,
    finishedAt: null,
  });

  const book = makeSnapshot({
    threads: [parent, childA, childB],
    runs: [runA, failedRunB, retryRunB],
    messages: [
      makeMessage({
        id: inputA,
        threadId: childA.id,
        runId: runA.id,
        role: "author",
        text: "Why did the lantern piers freeze?",
        createdAt: 200,
      }),
      makeMessage({
        threadId: childA.id,
        runId: runA.id,
        role: "agent",
        text: "Make the frost a debt marker.",
        createdAt: 220,
      }),
      makeMessage({
        id: inputB1,
        threadId: childB.id,
        runId: failedRunB.id,
        role: "author",
        text: "Why did the lantern piers freeze?",
        createdAt: 201,
      }),
      makeMessage({
        id: inputB2,
        threadId: childB.id,
        runId: retryRunB.id,
        role: "author",
        text: "Retry the worldbuilding notes.",
        createdAt: 300,
      }),
    ],
  });

  const runningBatch = buildDelegationBatches(book, parent.id)[0];
  expect(runningBatch?.status).toBe("running");
  expect(runningBatch?.forkAt).toBe(2);
  expect(runningBatch?.activeRunIds).toEqual([retryRunB.id]);
  const runningBranch = runningBatch?.branches.find((b) => b.threadId === childB.id);
  expect(runningBranch).toMatchObject({
    runId: retryRunB.id,
    runStatus: "running",
    error: null,
    replyExcerpt: null,
  });

  // Completing the retry run promotes the branch and batch to "completed" with the new excerpt.
  retryRunB.status = "completed";
  retryRunB.finishedAt = 340;
  book.messages.push(
    makeMessage({
      threadId: childB.id,
      runId: retryRunB.id,
      role: "agent",
      text: "Salt-glass pilings trap winter tides beneath the dock.",
      createdAt: 340,
    }),
  );

  const doneBatch = buildDelegationBatches(book, parent.id)[0];
  expect(doneBatch?.status).toBe("completed");
  expect(doneBatch?.activeRunIds).toEqual([]);
  const doneBranch = doneBatch?.branches.find((b) => b.threadId === childB.id);
  expect(doneBranch).toMatchObject({
    runId: retryRunB.id,
    runStatus: "completed",
    error: null,
    finishedAt: 340,
    replyExcerpt: "Salt-glass pilings trap winter tides beneath the dock.",
  });
});
