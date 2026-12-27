import { describe, expect, test } from "bun:test";
import type { Book, Scene } from "@bookbind/core/protocol";
import { buildManuscriptContext } from "./context";
import { isRateLimitError, KeyedLock, ProviderRateGovernor, RunScheduler } from "./scheduler";

const uuid = () => crypto.randomUUID();

describe("KeyedLock", () => {
  test("serializes work on the same key while allowing distinct keys in parallel", async () => {
    const lock = new KeyedLock<string>();
    const order: string[] = [];

    const a1 = lock.run("thread-a", async () => {
      order.push("a1:start");
      await Bun.sleep(25);
      order.push("a1:end");
    });
    const a2 = lock.run("thread-a", async () => {
      order.push("a2:start");
      order.push("a2:end");
    });
    const b1 = lock.run("thread-b", async () => {
      order.push("b1:start");
      order.push("b1:end");
    });

    await Promise.all([a1, a2, b1]);
    expect(order.indexOf("a1:end")).toBeLessThan(order.indexOf("a2:start"));
    expect(order.indexOf("b1:end")).toBeLessThan(order.indexOf("a1:end"));
  });
});

describe("ProviderRateGovernor", () => {
  test("backs off exponentially on 429 and resets after window clears", () => {
    let now = 1000;
    const gov = new ProviderRateGovernor(() => now, 1000, 8000);
    expect(isRateLimitError(new Error("HTTP 429 Too Many Requests"))).toBe(true);
    expect(isRateLimitError(new Error("syntax error"))).toBe(false);

    expect(gov.delayMs("codex")).toBe(0);
    gov.recordRateLimit("codex");
    expect(gov.delayMs("codex")).toBe(1000);
    expect(gov.delayMs("antigravity")).toBe(0);

    gov.recordRateLimit("codex");
    expect(gov.delayMs("codex")).toBe(2000);

    now += 2500;
    expect(gov.delayMs("codex")).toBe(0);
    gov.recordSuccess("codex");
    gov.recordRateLimit("codex");
    expect(gov.delayMs("codex")).toBe(1000);
  });
});

describe("RunScheduler", () => {
  test("prioritizes synthesis over author over task lanes and cancels queued items cleanly", async () => {
    const scheduler = new RunScheduler(1);
    const ran: string[] = [];

    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = scheduler.enqueue("first", "task", async () => {
      ran.push("first");
      await gate;
    });
    const pTask = scheduler.enqueue("task-1", "task", async () => {
      ran.push("task-1");
    });
    const pCancelled = scheduler.enqueue("cancelled-1", "task", async () => {
      ran.push("cancelled-1");
    });
    const pAuthor = scheduler.enqueue("author-1", "author", async () => {
      ran.push("author-1");
    });
    const pSynth = scheduler.enqueue("synth-1", "synthesis", async () => {
      ran.push("synth-1");
    });

    expect(scheduler.activeCount).toBe(1);
    expect(scheduler.queuedCount).toBe(4);
    expect(scheduler.cancel("cancelled-1")).toBe(true);

    releaseFirst();
    await Promise.all([p1, pTask, pCancelled, pAuthor, pSynth]);
    expect(ran).toEqual(["first", "synth-1", "author-1", "task-1"]);
  });
});

describe("buildManuscriptContext", () => {
  test("includes scene summaries, targeted excerpts, and live continuity diagnostics", () => {
    const sceneId = uuid();
    const revId = uuid();
    const book: Book = {
      project: { id: uuid(), title: "Salt Harbor", format: "Novel", createdAt: 1, updatedAt: 1 },
      threads: [],
      messages: [],
      runs: [],
      canon: [
        {
          id: uuid(),
          version: 1,
          kind: "character",
          name: "Mara",
          description: "Harbor pilot.",
          facts: [{ key: "eyes", value: "green" }],
          quote: "",
          status: "locked",
          origin: "author",
          sourceId: null,
          createdAt: 1,
        },
      ],
      changes: [],
      exceptions: [],
      voice: { preferences: "", sample: "" },
    };
    const scenes: Scene[] = [
      {
        id: revId,
        sceneId,
        parentId: null,
        sourceId: null,
        createdAt: 10,
        title: "Fog at the Pier",
        reason: "created",
        changeId: null,
        words: 12,
        doc: { text: "Mara had blue eyes as she checked the lantern on the pier.", marks: [] },
      },
    ];

    const withDiag = buildManuscriptContext({
      book,
      scenes,
      queryText: "Revise the pier lantern beat.",
      targetSceneIds: [sceneId],
      includeDiagnostics: true,
    });
    expect(withDiag.totalScenes).toBe(1);
    expect(withDiag.sceneSummaries[0]?.unresolvedIssues).toBe(1);
    expect(withDiag.relevantScenes[0]?.sceneId).toBe(sceneId);
    expect(withDiag.continuityIssues).toHaveLength(1);
    expect(withDiag.continuityIssues[0]?.expected).toBe("green");

    // Beta reader spoiler-free mode omits diagnostics completely.
    const spoilerFree = buildManuscriptContext({
      book,
      scenes,
      queryText: "React to the pier opening.",
      targetSceneIds: [sceneId],
      includeDiagnostics: false,
    });
    expect(spoilerFree.continuityIssues).toEqual([]);
    expect(spoilerFree.sceneSummaries[0]?.unresolvedIssues).toBe(0);
  });

  test("prioritizes focused scene, immediate neighbors, and Story Bible entity matches in 24-chapter books", () => {
    const projectId = crypto.randomUUID();
    const book: Book = {
      project: {
        id: projectId,
        title: "Long Maritime Novel",
        format: "Novel",
        createdAt: 1,
        updatedAt: 1,
      },
      threads: [],
      messages: [],
      runs: [],
      canon: [
        {
          id: crypto.randomUUID(),
          version: 1,
          kind: "character",
          name: "Captain Vey",
          description: "Smuggling guild harbor master.",
          facts: [],
          quote: "",
          status: "locked",
          sourceId: null,
          createdAt: 1,
          origin: "author",
        },
      ],
      changes: [],
      exceptions: [],
      voice: { preferences: "", sample: "" },
    };

    const scenes: Scene[] = Array.from({ length: 24 }, (_, idx) => {
      const sid = crypto.randomUUID();
      const text =
        idx === 21
          ? "Captain Vey unlocked the brass ledger beneath the tide-lock."
          : idx === 10
            ? "Focus chapter at Salt Pier."
            : `Filler chapter ${idx + 1} with unrelated coastal errands.`;
      return {
        id: crypto.randomUUID(),
        sceneId: sid,
        parentId: null,
        sourceId: null,
        createdAt: idx + 1,
        title: `Chapter ${idx + 1}`,
        reason: "created",
        changeId: null,
        words: 10,
        doc: { text, marks: [] },
      };
    });

    const targetId = scenes[10]?.sceneId;
    if (!targetId) throw new Error("Expected focused scene");
    const ctx = buildManuscriptContext({
      book,
      scenes,
      queryText: "How does Captain Vey affect the Salt Pier standoff?",
      targetSceneIds: [targetId],
      includeDiagnostics: true,
    });
    expect(ctx.totalScenes).toBe(24);
    expect(ctx.sceneSummaries.length).toBeLessThanOrEqual(16);
    const summaryTitles = ctx.sceneSummaries.map((s) => s.title);
    // Focused chapter (11), adjacent neighbors (10 & 12), AND distant entity match (22) must be included in book order!
    expect(summaryTitles).toContain("Chapter 10");
    expect(summaryTitles).toContain("Chapter 11");
    expect(summaryTitles).toContain("Chapter 12");
    expect(summaryTitles).toContain("Chapter 22");
    expect(summaryTitles.indexOf("Chapter 11")).toBeLessThan(summaryTitles.indexOf("Chapter 22"));
    expect(ctx.relevantScenes.map((s) => s.title)).toContain("Chapter 11");
    expect(ctx.relevantScenes.map((s) => s.title)).toContain("Chapter 22");
  });
});
