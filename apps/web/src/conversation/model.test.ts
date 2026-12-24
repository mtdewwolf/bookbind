import { describe, expect, test } from "bun:test";
import type { Canon } from "@bookbind/core";
import type { Catalog, Change, Message, Run, Snapshot, Thread } from "@bookbind/core/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Conversation } from "./Conversation.tsx";
import { buildProviderTabs } from "./ModelPicker.tsx";
import {
  buildThreadTimeline,
  buildThreadTree,
  describeContextNotice,
  formatCanonStatus,
  formatFact,
  formatGroupedModelLabel,
  formatModelBadge,
  formatModelOptionLabel,
  formatNestedThreadLabel,
  groupCatalogModels,
  resolveActivityStage,
  resolveRunFailureCopy,
  resolveSelectedModel,
  sceneTitleForChange,
} from "./model.ts";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const THREAD_A = "00000000-0000-4000-8000-000000000010";
const THREAD_B = "00000000-0000-4000-8000-000000000011";
const SCENE_1 = "00000000-0000-4000-8000-000000000020";
const REV_1 = "00000000-0000-4000-8000-000000000021";

function makeSnapshot(partial: Partial<Snapshot> = {}): Snapshot {
  return {
    project: {
      id: PROJECT_ID,
      title: "Glass Harbor",
      format: "Novel",
      createdAt: 1000,
      updatedAt: 1000,
    },
    threads: [
      { id: THREAD_A, title: "Main plot", createdAt: 1000, modelId: null, parentId: null },
      { id: THREAD_B, title: "Side notes", createdAt: 1100, modelId: "local:rules", parentId: null },
    ],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: [
      {
        id: REV_1,
        sceneId: SCENE_1,
        parentId: null,
        sourceId: null,
        createdAt: 1000,
        title: "Chapter 1: Pier Four",
        reason: "created",
        changeId: null,
        words: 12,
        doc: { text: "Mara had blue eyes.", marks: [] },
      },
    ],
    revisions: [],
    sequence: 1,
    ...partial,
  };
}

const CATALOG: Catalog = {
  models: [
    { id: "codex:gpt-5.4", provider: "codex", name: "GPT-5.4" },
    { id: "gemini:gemini-2.5-pro", provider: "gemini", name: "Gemini 2.5 Pro" },
    { id: "local:rules", provider: "local", name: "Local rules" },
  ],
  providers: [
    { provider: "codex", detail: "codex-cli 0.179.0 · Signed in" },
    { provider: "local", detail: "Offline rules" },
  ],
};

describe("buildThreadTimeline", () => {
  test("links currentCanon versions via sourceId to author message matched through run", () => {
    const runId = "00000000-0000-4000-8000-000000000100";
    const authorMsgId = "00000000-0000-4000-8000-000000000101";
    const agentMsgId = "00000000-0000-4000-8000-000000000102";
    const entityId = "00000000-0000-4000-8000-000000000201";
    const otherEntityId = "00000000-0000-4000-8000-000000000202";
    const manualEntityId = "00000000-0000-4000-8000-000000000203";

    const v1: Canon = {
      id: entityId,
      version: 1,
      kind: "character",
      name: "Mara Vance",
      description: "Harbor pilot with a scarred thumb.",
      facts: [{ key: "eyes", value: "gray" }],
      quote: "Mara Vance has gray eyes and a scarred thumb.",
      status: "proposed",
      sourceId: authorMsgId,
      createdAt: 2005,
      origin: "agent",
    };
    const v2: Canon = { ...v1, version: 2, status: "approved", createdAt: 2050 };
    const otherThreadCanon: Canon = {
      ...v1,
      id: otherEntityId,
      name: "Other Thread Person",
      sourceId: "00000000-0000-4000-8000-000000000999",
    };
    const manualCanon: Canon = {
      ...v1,
      id: manualEntityId,
      name: "Manual Entry",
      sourceId: null,
      origin: "author",
    };

    const book = makeSnapshot({
      runs: [
        {
          id: runId,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 2000,
          status: "completed",
          error: null,
          finishedAt: 2010,
          inputId: authorMsgId,
        },
      ],
      messages: [
        {
          id: authorMsgId,
          threadId: THREAD_A,
          role: "author",
          text: "Mara Vance has gray eyes and a scarred thumb.",
          createdAt: 2000,
          runId,
        },
        {
          id: agentMsgId,
          threadId: THREAD_A,
          role: "agent",
          text: "Captured Mara Vance as a character proposal.",
          createdAt: 2010,
          runId,
        },
      ],
      canon: [v1, v2, otherThreadCanon, manualCanon],
    });

    const timeline = buildThreadTimeline(book, THREAD_A);
    expect(timeline).toHaveLength(2);
    expect(timeline[0]?.kind).toBe("author-message");
    expect(timeline[1]?.kind).toBe("agent-message");
    if (timeline[1]?.kind === "agent-message") {
      expect(timeline[1].proposals).toHaveLength(1);
      expect(timeline[1].proposals[0]?.id).toBe(entityId);
      expect(timeline[1].proposals[0]?.version).toBe(2);
      expect(timeline[1].proposals[0]?.status).toBe("approved");
    }
  });

  test("preserves turn pairing when multiple fast local runs share the same timestamp", () => {
    const r1 = "00000000-0000-4000-8000-000000000301";
    const r2 = "00000000-0000-4000-8000-000000000302";
    const m1 = "00000000-0000-4000-8000-000000000311";
    const m2 = "00000000-0000-4000-8000-000000000312";
    const m3 = "00000000-0000-4000-8000-000000000313";
    const m4 = "00000000-0000-4000-8000-000000000314";

    const runs: Run[] = [
      {
        id: r1,
        threadId: THREAD_A,
        modelId: "local:rules",
        skill: "discover",
        createdAt: 5000,
        status: "completed",
        error: null,
        finishedAt: 5000,
        inputId: m1,
      },
      {
        id: r2,
        threadId: THREAD_A,
        modelId: "local:rules",
        skill: "discover",
        createdAt: 5000,
        status: "completed",
        error: null,
        finishedAt: 5000,
        inputId: m3,
      },
    ];
    const messages: Message[] = [
      { id: m1, threadId: THREAD_A, role: "author", text: "First idea", createdAt: 5000, runId: r1 },
      { id: m2, threadId: THREAD_A, role: "agent", text: "First reply", createdAt: 5000, runId: r1 },
      { id: m3, threadId: THREAD_A, role: "author", text: "Second idea", createdAt: 5000, runId: r2 },
      { id: m4, threadId: THREAD_A, role: "agent", text: "Second reply", createdAt: 5000, runId: r2 },
    ];

    const timeline = buildThreadTimeline(makeSnapshot({ runs, messages }), THREAD_A);
    expect(timeline.map((item) => item.id)).toEqual([m1, m2, m3, m4]);
  });

  test("surfaces running, failed, and continuity-change runs accurately", () => {
    const activeRunId = "00000000-0000-4000-8000-000000000401";
    const failedRunId = "00000000-0000-4000-8000-000000000402";
    const checkRunId = "00000000-0000-4000-8000-000000000403";
    const msgFailed = "00000000-0000-4000-8000-000000000411";
    const msgActive = "00000000-0000-4000-8000-000000000412";
    const changeId = "00000000-0000-4000-8000-000000000420";
    const entityId = "00000000-0000-4000-8000-000000000421";

    const change: Change = {
      id: changeId,
      sceneId: SCENE_1,
      baseId: REV_1,
      runId: checkRunId,
      createdAt: 3500,
      diagnostic: {
        entityId,
        version: 1,
        key: "eyes",
        from: 9,
        to: 13,
        actual: "blue",
        expected: "gray",
        evidence: "Mara had blue eyes.",
        message: "Eye color conflicts with approved canon.",
        resolution: "Change blue to gray.",
        severity: "warning",
        confidence: 0.9,
      },
      replacement: "gray",
      rationale: "Matches approved canon for Mara.",
      status: "pending",
      decidedAt: null,
    };

    const book = makeSnapshot({
      runs: [
        {
          id: failedRunId,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 3000,
          status: "failed",
          error: "Codex sign-in expired.",
          finishedAt: 3005,
          inputId: msgFailed,
        },
        {
          id: checkRunId,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "continuity-check",
          createdAt: 3400,
          status: "completed",
          error: null,
          finishedAt: 3500,
          inputId: entityId,
        },
        {
          id: activeRunId,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 4000,
          status: "running",
          error: null,
          finishedAt: null,
          inputId: msgActive,
        },
      ],
      messages: [
        {
          id: msgFailed,
          threadId: THREAD_A,
          role: "author",
          text: "The harbor freezes in July.",
          createdAt: 3000,
          runId: failedRunId,
        },
        {
          id: msgActive,
          threadId: THREAD_A,
          role: "author",
          text: "Add a lighthouse keeper.",
          createdAt: 4000,
          runId: activeRunId,
        },
      ],
      changes: [change],
    });

    const timeline = buildThreadTimeline(book, THREAD_A);
    expect(timeline.map((item) => item.kind)).toEqual([
      "author-message",
      "run-state",
      "run-state",
      "author-message",
      "run-state",
    ]);

    const failedItem = timeline[1];
    expect(failedItem?.kind).toBe("run-state");
    if (failedItem?.kind === "run-state") {
      expect(failedItem.run.status).toBe("failed");
      expect(failedItem.sourceMessage?.text).toBe("The harbor freezes in July.");
      expect(resolveRunFailureCopy(failedItem.run)).toBe("Codex sign-in expired.");
    }

    const changeItem = timeline[2];
    expect(changeItem?.kind).toBe("run-state");
    if (changeItem?.kind === "run-state") {
      expect(changeItem.changes).toHaveLength(1);
      expect(sceneTitleForChange(book, change)).toBe("Chapter 1: Pier Four");
    }

    const activeItem = timeline[4];
    expect(activeItem?.kind).toBe("run-state");
    if (activeItem?.kind === "run-state") {
      expect(
        resolveActivityStage(activeItem.run, { [activeRunId]: "Reading the selected context" }),
      ).toBe("Reading the selected context");
      expect(resolveActivityStage(activeItem.run, {})).toBe("Reading your note…");
    }
  });
});

describe("model selection and context disclosure", () => {
  const unsetThread: Thread = {
    id: THREAD_A,
    title: "Main plot",
    createdAt: 1000,
    modelId: null,
    parentId: null,
  };

  test("never auto-selects a paid model when thread.modelId is null", () => {
    const resolved = resolveSelectedModel(unsetThread, undefined, CATALOG);
    expect(resolved.activeModelId).toBe("");
    expect(resolved.selectedModel).toBeUndefined();
    expect(resolved.isUnavailable).toBe(false);

    const notice = describeContextNotice(
      unsetThread,
      resolved.activeModelId,
      resolved.selectedModel,
      CATALOG,
    );
    expect(notice.tone).toBe("unselected");
    expect(notice.text).toContain("never selected automatically");
  });

  test("marks local:rules explicitly offline and non-AI, and discloses external context for AI providers", () => {
    expect(formatModelOptionLabel({ id: "local:rules", provider: "local", name: "Local rules" })).toBe(
      "Offline rules (non-AI)",
    );
    expect(formatModelOptionLabel({ id: "codex:gpt-5.4", provider: "codex", name: "GPT-5.4" })).toBe(
      "Codex · GPT-5.4",
    );
    expect(
      formatModelOptionLabel({
        id: "gemini:gemini-2.5-pro",
        provider: "gemini",
        name: "Gemini 2.5 Pro",
      }),
    ).toBe("Gemini 2.5 Pro");
    expect(formatModelBadge("local:rules", CATALOG)).toBe("Offline rules (non-AI)");

    const localResolved = resolveSelectedModel(
      { ...unsetThread, modelId: "local:rules" },
      undefined,
      CATALOG,
    );
    const localNotice = describeContextNotice(
      unsetThread,
      localResolved.activeModelId,
      localResolved.selectedModel,
      CATALOG,
    );
    expect(localNotice.tone).toBe("local");
    expect(localNotice.text.toLowerCase()).toContain("non-ai");

    const codexResolved = resolveSelectedModel(unsetThread, "codex:gpt-5.4", CATALOG);
    expect(codexResolved.selectedModel?.id).toBe("codex:gpt-5.4");
    const externalNotice = describeContextNotice(
      unsetThread,
      codexResolved.activeModelId,
      codexResolved.selectedModel,
      CATALOG,
    );
    expect(externalNotice.tone).toBe("external");
    expect(externalNotice.text).toContain("Codex");
    expect(externalNotice.text).toContain("approved canon");
  });

  test("detects unavailable saved models without silently replacing them", () => {
    const resolved = resolveSelectedModel(
      { ...unsetThread, modelId: "codex:gpt-old" },
      undefined,
      CATALOG,
    );
    expect(resolved.activeModelId).toBe("codex:gpt-old");
    expect(resolved.selectedModel).toBeUndefined();
    expect(resolved.isUnavailable).toBe(true);

    const notice = describeContextNotice(
      unsetThread,
      resolved.activeModelId,
      resolved.selectedModel,
      CATALOG,
    );
    expect(notice.tone).toBe("unavailable");
    expect(notice.showSettings).toBe(true);
  });

  test("formats canon statuses and facts cleanly", () => {
    expect(formatCanonStatus("deprecated")).toBe("Dismissed");
    expect(formatCanonStatus("approved")).toBe("Approved");
    expect(formatFact({ key: "eyes", value: "gray" })).toEqual({ label: "Eyes", value: "gray" });
    expect(formatFact({ key: "detail", value: "Carries a compass" })).toEqual({
      label: null,
      value: "Carries a compass",
    });
  });
});

describe("Conversation component markup", () => {
  const noop = () => {};
  const noopDispatch = async () => ({ id: PROJECT_ID, sequence: 1 });

  test("renders required accessible names, explicit non-AI option, and no auto-selected paid model", () => {
    const book = makeSnapshot();
    const html = renderToStaticMarkup(
      createElement(Conversation, {
        book,
        thread: book.threads[0],
        catalog: CATALOG,
        progress: {},
        dispatch: noopDispatch,
        onNew: noop,
        onSelect: noop,
        onCanon: noop,
        onChangeReview: noop,
        onSettings: noop,
      }),
    );
    expect(html).toContain(">Story idea</label>");
    expect(html).toContain(">Model</label>");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Model"');
    expect(html).toContain("Select a model…");
    expect(html).toContain(">Send idea</button>");
    expect(html).toContain('aria-label="New thread"');
    expect(html).toContain("never selected automatically");
    expect(html).toContain("What’s on your mind?");
    expect(html.match(/aria-label="New thread"/g)?.length).toBe(1);
  });

  test("buildProviderTabs includes Antigravity, built-in providers, and custom ACP agents in order", () => {
    const richCatalog: Catalog = {
      models: [
        { id: "antigravity:gemini-4-neon", provider: "antigravity", name: "Gemini Neon" },
        { id: "codex:gpt-6.3-astra", provider: "codex", name: "GPT-6.3-Astra" },
        {
          id: "acp:kimi/k2",
          provider: "acp",
          name: "Kimi K2",
          agentId: "kimi",
          agentName: "Kimi ACP",
        },
        { id: "local:rules", provider: "local", name: "Offline rules" },
      ],
      providers: [
        { provider: "antigravity", detail: "Antigravity 1.6.2 · Signed in", status: "ready" },
        { provider: "codex", detail: "Signed in", status: "ready" },
        { provider: "gemini", detail: "Add API key", status: "needs-auth" },
        {
          provider: "acp",
          agentId: "kimi",
          agentName: "Kimi ACP",
          detail: "ACP connected",
          status: "ready",
        },
        { provider: "local", detail: "Offline rules", status: "ready" },
      ],
    };
    const tabs = buildProviderTabs(richCatalog, false);
    expect(tabs.map((tab) => tab.key)).toEqual(["antigravity", "codex", "gemini", "local", "acp:kimi"]);
    expect(tabs[0]?.models.map((item) => item.id)).toEqual(["antigravity:gemini-4-neon"]);
    expect(tabs[4]?.label).toBe("ACP · Kimi ACP");
  });

  test("renders proposals, changes, active progress, failed recovery, and external context notice", () => {
    const runDone = "00000000-0000-4000-8000-000000000501";
    const runLive = "00000000-0000-4000-8000-000000000502";
    const runFail = "00000000-0000-4000-8000-000000000503";
    const msgDone = "00000000-0000-4000-8000-000000000511";
    const msgAgent = "00000000-0000-4000-8000-000000000512";
    const msgFail = "00000000-0000-4000-8000-000000000513";
    const msgLive = "00000000-0000-4000-8000-000000000514";
    const entityId = "00000000-0000-4000-8000-000000000520";
    const changeId = "00000000-0000-4000-8000-000000000521";

    const activeThread: Thread = {
      id: THREAD_A,
      title: "Main plot",
      createdAt: 1000,
      modelId: "codex:gpt-5.4",
      parentId: null,
    };
    const book = makeSnapshot({
      threads: [activeThread],
      runs: [
        {
          id: runDone,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 2000,
          status: "completed",
          error: null,
          finishedAt: 2010,
          inputId: msgDone,
        },
        {
          id: runFail,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 3000,
          status: "failed",
          error: "Provider timed out.",
          finishedAt: 3010,
          inputId: msgFail,
        },
        {
          id: runLive,
          threadId: THREAD_A,
          modelId: "codex:gpt-5.4",
          skill: "discover",
          createdAt: 4000,
          status: "running",
          error: null,
          finishedAt: null,
          inputId: msgLive,
        },
      ],
      messages: [
        {
          id: msgDone,
          threadId: THREAD_A,
          role: "author",
          text: "Mara has gray eyes.",
          createdAt: 2000,
          runId: runDone,
        },
        {
          id: msgAgent,
          threadId: THREAD_A,
          role: "agent",
          text: "Noted Mara.",
          createdAt: 2010,
          runId: runDone,
        },
        {
          id: msgFail,
          threadId: THREAD_A,
          role: "author",
          text: "Storm at noon.",
          createdAt: 3000,
          runId: runFail,
        },
        {
          id: msgLive,
          threadId: THREAD_A,
          role: "author",
          text: "Add a ferryman.",
          createdAt: 4000,
          runId: runLive,
        },
      ],
      canon: [
        {
          id: entityId,
          version: 1,
          kind: "character",
          name: "Mara",
          description: "Harbor pilot.",
          facts: [{ key: "eyes", value: "gray" }],
          quote: "Mara has gray eyes.",
          status: "proposed",
          sourceId: msgDone,
          createdAt: 2010,
          origin: "agent",
        },
      ],
      changes: [
        {
          id: changeId,
          sceneId: SCENE_1,
          baseId: REV_1,
          runId: runDone,
          createdAt: 2010,
          diagnostic: {
            entityId,
            version: 1,
            key: "eyes",
            from: 9,
            to: 13,
            actual: "blue",
            expected: "gray",
            evidence: "Mara had blue eyes.",
            message: "Mismatch",
            resolution: "Use gray",
            severity: "warning",
            confidence: 0.9,
          },
          replacement: "gray",
          rationale: "Keep eye color consistent.",
          status: "pending",
          decidedAt: null,
        },
      ],
    });

    const html = renderToStaticMarkup(
      createElement(Conversation, {
        book,
        thread: activeThread,
        catalog: CATALOG,
        progress: { [runLive]: "Validating the proposal" },
        dispatch: noopDispatch,
        onNew: noop,
        onSelect: noop,
        onCanon: noop,
        onChangeReview: noop,
        onSettings: noop,
      }),
    );

    expect(html).toContain("Mara");
    expect(html).toContain("Harbor pilot.");
    expect(html).toContain("Mara has gray eyes.");
    expect(html).toContain(">Approve</button>");
    expect(html).toContain(">Dismiss</button>");
    expect(html).toContain(">Review</button>");
    expect(html).toContain("View diff");
    expect(html).toContain("Validating the proposal");
    expect(html).toContain(">Cancel</button>");
    expect(html).toContain("Provider timed out.");
    expect(html).toContain("Retry");
    expect(html).toContain("Edit note");
    expect(html).toContain("Codex receives your note");
  });
});

test("remote rules never promise on-device privacy", () => {
  const rules = CATALOG.models.find((m) => m.id === "local:rules");
  if (!rules) throw Error("Missing rules");
  const thread: Thread = {
    id: crypto.randomUUID(),
    createdAt: 1,
    title: "Voice",
    parentId: null,
    modelId: rules.id,
  };
  const remote = describeContextNotice(thread, rules.id, rules, CATALOG, true);
  expect(remote.text).toContain("remote server");
  expect(remote.text).not.toContain("this device");
  expect(formatModelOptionLabel(rules, true)).not.toContain("Offline");
});

test("groupCatalogModels orders providers consistently and labels local vs remote cleanly", () => {
  const local = { id: "local:rules", provider: "local" as const, name: "Offline rules" };
  const gemini = { id: "gemini:gemini-2.5-pro", provider: "gemini" as const, name: "Gemini 2.5 Pro" };
  const opencode = { id: "opencode:opencode-go/glm-5", provider: "opencode" as const, name: "glm-5" };
  const codex = { id: "codex:gpt-5.4", provider: "codex" as const, name: "GPT-5.4" };
  const models = [local, gemini, opencode, codex];
  const localGroups = groupCatalogModels(models, false);
  expect(localGroups.map((group) => [group.provider, group.label])).toEqual([
    ["codex", "Codex · ChatGPT subscription"],
    ["opencode", "OpenCode Go"],
    ["gemini", "Google Gemini"],
    ["local", "On-device (non-AI)"],
  ]);
  expect(formatGroupedModelLabel(codex, false)).toBe("GPT-5.4");
  expect(formatGroupedModelLabel(local, false)).toBe("Offline rules (non-AI)");
  expect(formatGroupedModelLabel(local, true)).toBe("Server rules (non-AI)");
  expect(groupCatalogModels(models, true)[3]?.label).toBe("Server rules (non-AI)");
});

test("Conversation renders Lead Editor orchestration card, hides delegated children from top selector, and surfaces draft diffs", () => {
  const batchId = crypto.randomUUID();
  const childId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const planRunId = crypto.randomUUID();
  const taskRunId = crypto.randomUUID();
  const synthRunId = crypto.randomUUID();
  const proposalId = crypto.randomUUID();
  const parentThread: Thread = {
    id: THREAD_A,
    title: "Harbor outline",
    createdAt: 1000,
    modelId: "local:rules",
    parentId: null,
  };
  const childThread: Thread = {
    id: childId,
    title: "Story architect · Harbor storm",
    createdAt: 1010,
    modelId: "codex:gpt-5.4",
    parentId: THREAD_A,
    forkAt: 0,
    delegated: { batchId, role: "story-architect" },
  };
  const book = makeSnapshot({
    threads: [parentThread, childThread],
    batches: [
      {
        id: batchId,
        parentThreadId: THREAD_A,
        forkAt: 0,
        goal: "Pressure-test the foghorn confrontation.",
        depth: "deep",
        writingMode: "propose",
        coordinatorModelId: "local:rules",
        planRunId,
        planSummary: "Split structure and drafting into non-overlapping briefs.",
        status: "completed",
        tasks: [
          {
            taskId,
            role: "story-architect",
            modelId: "codex:gpt-5.4",
            childThreadId: childId,
            runId: taskRunId,
            focus: "Shape causal beats for the silent foghorn turn.",
            deliverable: "Structural beats only.",
            questionsToResolve: [],
            ownedKinds: ["plot", "event", "conflict", "theme", "decision"],
            outOfScope: [],
            targetSceneIds: [],
            status: "completed",
            deliveryState: "delivered",
            summary: "Delaying the flare raises the stakes.",
            crossRoleNotes: [],
            error: null,
            startedAt: 1010,
            finishedAt: 1020,
          },
        ],
        critique: {
          runId: null,
          status: "completed",
          tensions: ["Timing tension between tide-lock and signal flare."],
          blindSpots: [],
          continuityRisks: [],
          error: null,
          finishedAt: 1025,
        },
        synthesis: {
          runId: synthRunId,
          messageId: null,
          status: "completed",
          summary: "Converged on the silent foghorn dilemma.",
          deduplicatedCount: 1,
          proposalIds: [],
          conflicts: [
            {
              id: crypto.randomUUID(),
              title: "Signal timing trade-off",
              roles: ["story-architect", "worldbuild"],
              summary: "Fast vs slow tide-lock cycle.",
              options: ["Fast cycle", "Slow confrontation"],
            },
          ],
          openDecisions: ["Pick the tide-lock duration."],
          error: null,
          finishedAt: 1030,
        },
        createdAt: 1005,
        updatedAt: 1030,
        finishedAt: 1030,
      },
    ],
    draftProposals: [
      {
        id: proposalId,
        batchId,
        runId: taskRunId,
        threadId: childId,
        skill: "scene-writer",
        modelId: "local:rules",
        mode: "create-scene",
        sceneId: null,
        baseRevisionId: null,
        proposedTitle: "Fog at Salt Pier",
        proposedDoc: { text: "The foghorn stopped mid-breath.", marks: [] },
        rationale: "Opens directly on the sensory break.",
        beatSummary: "Foghorn dies and Mira reacts.",
        continuityWarnings: [],
        status: "pending",
        createdAt: 1022,
        decidedAt: null,
        appliedSceneId: null,
        appliedRevisionId: null,
      },
    ],
  });

  const html = renderToStaticMarkup(
    createElement(Conversation, {
      book,
      thread: parentThread,
      catalog: CATALOG,
      progress: {},
      dispatch: async () => ({ id: "r1", sequence: 1 }),
      onNew: () => {},
      onSelect: () => {},
      onCanon: () => {},
      onChangeReview: () => {},
      onDraftReview: () => {},
      onSettings: () => {},
    }),
  );

  expect(html).toContain("Lead Editor team");
  expect(html).toContain("Deep");
  expect(html).toContain("Shape causal beats for the silent foghorn turn.");
  expect(html).toContain("Signal timing trade-off");
  expect(html).toContain("Fog at Salt Pier");
  expect(html).toContain("Review diff");
  // Delegated child branch should not clutter the primary thread dropdown options.
  expect(html).not.toContain(">Story architect · Harbor storm</option>");
});

test("buildThreadTree nests partner threads inside the parent thread that started them", () => {
  const parent: Thread = {
    id: THREAD_A,
    title: "Act 1 Storm",
    parentId: null,
    modelId: "local:rules",
    createdAt: 1000,
  };
  const standalone: Thread = {
    id: THREAD_B,
    title: "Epilogue notes",
    parentId: null,
    modelId: "local:rules",
    createdAt: 1005,
  };
  const child1: Thread = {
    id: "00000000-0000-4000-8000-000000000031",
    title: "Story architect · Deepen Chapter 1",
    parentId: THREAD_A,
    forkAt: 1,
    modelId: "local:rules",
    createdAt: 1010,
    delegated: {
      batchId: "00000000-0000-4000-8000-000000000099",
      role: "story-architect",
    },
  };
  const child2: Thread = {
    id: "00000000-0000-4000-8000-000000000032",
    title: "Worldbuilder · Deepen Chapter 1",
    parentId: THREAD_A,
    forkAt: 1,
    modelId: "local:rules",
    createdAt: 1011,
    delegated: {
      batchId: "00000000-0000-4000-8000-000000000099",
      role: "worldbuild",
    },
  };

  const tree = buildThreadTree([parent, standalone, child1, child2]);
  expect(tree).toHaveLength(2);
  expect(tree[0]?.thread.id).toBe(THREAD_A);
  expect(tree[0]?.children.map((c) => c.id)).toEqual([child1.id, child2.id]);
  expect(tree[0]?.children.map(formatNestedThreadLabel)).toEqual(["Story architect", "Worldbuilder"]);
  expect(tree[1]?.thread.id).toBe(THREAD_B);
  expect(tree[1]?.children).toEqual([]);
});

test("OrchestrationBatchCard renders plan approval, inline canon fold, and retry model switcher", () => {
  const parentThread: Thread = {
    id: THREAD_A,
    title: "Plan & Canon Test",
    createdAt: 1000,
    modelId: "codex:gpt-5.4",
    parentId: null,
  };
  const approvalBatchId = "00000000-0000-4000-8000-000000000801";
  const failedBatchId = "00000000-0000-4000-8000-000000000802";
  const child1 = "00000000-0000-4000-8000-000000000811";
  const child2 = "00000000-0000-4000-8000-000000000812";
  const canonId = "00000000-0000-4000-8000-000000000821";
  const canonId2 = "00000000-0000-4000-8000-000000000822";
  const msgId = "00000000-0000-4000-8000-000000000831";
  const runId = "00000000-0000-4000-8000-000000000841";

  const book = makeSnapshot({
    threads: [
      parentThread,
      {
        id: child1,
        title: "Story architect · Plan check",
        createdAt: 1010,
        modelId: "codex:gpt-5.4",
        parentId: THREAD_A,
        forkAt: 0,
        delegated: { batchId: approvalBatchId, role: "story-architect" },
      },
      {
        id: child2,
        title: "Worldbuilder · Retry check",
        createdAt: 1020,
        modelId: "codex:gpt-5.4",
        parentId: THREAD_A,
        forkAt: 0,
        delegated: { batchId: failedBatchId, role: "worldbuild" },
      },
    ],
    runs: [
      {
        id: runId,
        threadId: THREAD_A,
        modelId: "codex:gpt-5.4",
        skill: "lead-editor-plan",
        createdAt: 1005,
        status: "completed",
        error: null,
        finishedAt: 1008,
        inputId: msgId,
        batchId: approvalBatchId,
      },
    ],
    messages: [
      {
        id: msgId,
        threadId: THREAD_A,
        role: "author",
        text: "Review the plan before running.",
        createdAt: 1005,
        runId,
      },
    ],
    canon: [
      {
        id: canonId,
        version: 1,
        kind: "location",
        name: "Salt Pier Lockhouse",
        description: "Stone lockhouse guarding the inner tide gate.",
        facts: [{ key: "detail", value: "Brass pressure valve on east wall" }],
        quote: "",
        status: "proposed",
        sourceId: msgId,
        createdAt: 1030,
        origin: "agent",
      },
      {
        id: canonId2,
        version: 1,
        kind: "rule",
        name: "Tide-Lock Pressure Rule",
        description: "Air valves cannot reset until the outer basin levels.",
        facts: [{ key: "detail", value: "90-second reset cycle" }],
        quote: "",
        status: "proposed",
        sourceId: msgId,
        createdAt: 1031,
        origin: "agent",
      },
    ],
    batches: [
      {
        id: approvalBatchId,
        parentThreadId: THREAD_A,
        forkAt: 0,
        goal: "Review the plan before running.",
        depth: "quick",
        writingMode: "propose",
        coordinatorModelId: "codex:gpt-5.4",
        requirePlanApproval: true,
        planRunId: runId,
        planSummary: "Draft the harbor lock beats before writing.",
        planError: null,
        status: "awaiting-approval",
        tasks: [
          {
            taskId: "00000000-0000-4000-8000-000000000851",
            role: "story-architect",
            modelId: "codex:gpt-5.4",
            childThreadId: child1,
            runId: null,
            focus: "Editable architect focus.",
            deliverable: "Plot beats.",
            questionsToResolve: [],
            ownedKinds: ["plot", "event", "conflict", "theme", "decision"],
            outOfScope: [],
            targetSceneIds: [],
            status: "queued",
            deliveryState: "pending",
            summary: null,
            crossRoleNotes: [],
            error: null,
            startedAt: null,
            finishedAt: null,
          },
        ],
        synthesis: {
          runId: null,
          messageId: null,
          status: "pending",
          summary: null,
          deduplicatedCount: 0,
          proposalIds: [],
          conflicts: [],
          openDecisions: [],
          error: null,
          finishedAt: null,
        },
        createdAt: 1005,
        updatedAt: 1008,
        finishedAt: null,
      },
      {
        id: failedBatchId,
        parentThreadId: THREAD_A,
        forkAt: 0,
        goal: "Verify inline canon and retry model switcher.",
        depth: "quick",
        writingMode: "propose",
        coordinatorModelId: "codex:gpt-5.4",
        planRunId: null,
        planSummary: null,
        planError: null,
        status: "partial",
        tasks: [
          {
            taskId: "00000000-0000-4000-8000-000000000852",
            role: "worldbuild",
            modelId: "codex:gpt-5.4",
            childThreadId: child2,
            runId: null,
            focus: "Check lockhouse mechanics.",
            deliverable: "World rules.",
            questionsToResolve: [],
            ownedKinds: ["location", "rule", "organization", "technology", "magic", "language"],
            outOfScope: [],
            targetSceneIds: [],
            status: "failed",
            deliveryState: "disposed",
            summary: null,
            crossRoleNotes: [],
            error: "Rate limited.",
            startedAt: 1021,
            finishedAt: 1022,
          },
        ],
        synthesis: {
          runId: null,
          messageId: null,
          status: "completed",
          summary: "Staged Salt Pier Lockhouse canon.",
          deduplicatedCount: 0,
          proposalIds: [canonId, canonId2],
          conflicts: [],
          openDecisions: [],
          error: null,
          finishedAt: 1030,
        },
        createdAt: 1020,
        updatedAt: 1030,
        finishedAt: 1030,
      },
    ],
  });

  const html = renderToStaticMarkup(
    createElement(Conversation, {
      book,
      thread: parentThread,
      catalog: CATALOG,
      progress: {},
      dispatch: async () => ({ id: "r1", sequence: 1 }),
      onNew: () => {},
      onSelect: () => {},
      onCanon: () => {},
      onChangeReview: () => {},
      onDraftReview: () => {},
      onSettings: () => {},
    }),
  );

  expect(html).toContain("Review plan");
  expect(html).toContain("Approve &amp; run team");
  expect(html).toContain("Editable architect focus.");
  expect(html).toContain("Proposed canon");
  expect(html).toContain("Salt Pier Lockhouse");
  expect(html).toContain("Approve all");
  expect(html).toContain("Retry model for Worldbuilder");
  expect(html).toContain("Gemini 2.5 Pro");
});
