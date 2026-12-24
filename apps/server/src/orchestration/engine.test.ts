import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "@bookbind/core/protocol";
import type { Job, Provider } from "../agents/types";
import { Studio } from "../studio";

function makeTempDb(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "bookbind-orch-"));
  return {
    path: join(dir, "library.db"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("Creative Orchestration Layer V1", () => {
  test("Lead Editor plans distinct briefs, enforces hard canon ownership, deduplicates, surfaces conflicts, and synthesizes", async () => {
    const seenPrompts = new Map<string, { modelId: string; data: Record<string, unknown> }>();

    const mockProvider: Provider = {
      async catalog() {
        return {
          models: [
            { id: "antigravity:gemini-3-pro", provider: "antigravity", name: "Gemini 3 Pro" },
            { id: "codex:gpt-5", provider: "codex", name: "GPT-5" },
            { id: "opencode:sonnet", provider: "opencode", name: "OpenCode Sonnet" },
          ],
          providers: [
            { provider: "antigravity", detail: "ready", status: "ready" },
            { provider: "codex", detail: "ready", status: "ready" },
            { provider: "opencode", detail: "ready", status: "ready" },
          ],
        };
      },
      async generate(model, job: Job, prompt) {
        seenPrompts.set(job.task.skill, {
          modelId: model.id,
          data: JSON.parse(prompt.data) as Record<string, unknown>,
        });
        switch (job.task.skill) {
          case "lead-editor-plan":
            return {
              planSummary:
                "Split lighthouse scene into structure, maritime world rules, character dynamics, and unspoiled reader check.",
              assignments: [
                {
                  role: "story-architect",
                  focus: "Design the causal turning point when the foghorn stops.",
                  deliverable: "Structural beat escalation and plot/conflict canon only.",
                  questionsToResolve: ["What forces Mira to climb the tower tonight?"],
                  outOfScope: ["Do not propose character profiles or harbor lore."],
                },
                {
                  role: "worldbuild",
                  focus: "Define the tide-lock mechanism and Salt Harbor guild rules.",
                  deliverable: "Location and rule canon with physical costs.",
                  questionsToResolve: ["What fails when the tide-lock jams?"],
                  outOfScope: ["Do not invent character backstories."],
                },
                {
                  role: "character-forge",
                  focus: "Sharpen Mira's contradiction between duty and loyalty.",
                  deliverable: "Character traits and tracked state proposals only.",
                  questionsToResolve: ["What secret does Mira hide from the harbor master?"],
                  outOfScope: ["Do not redesign world rules."],
                },
                {
                  role: "reader-simulation",
                  focus: "React strictly to clarity and dread on the page.",
                  deliverable: "Unspoiled first-time reader feedback.",
                  questionsToResolve: [],
                  outOfScope: ["No canon proposals."],
                },
              ],
            };
          case "story-architect":
            return {
              reply: "The foghorn silence should force an irreversible launch decision.",
              question: "Does Mira warn the fleet or save her brother first?",
              proposals: [
                // Allowed kind for story-architect:
                {
                  kind: "conflict",
                  name: "The Silent Foghorn Dilemma",
                  description: "Warning the fleet reveals her brother's smuggling skiff.",
                  facts: [{ key: "detail", value: "Occurs at slack tide" }],
                  quote: "",
                },
                // Disallowed kind for story-architect (owned by character-forge):
                // Must be blocked from raw canon and routed to crossRoleNotes!
                {
                  kind: "character",
                  name: "Mira",
                  description: "Harbor pilot trying to sneak in as duplicate.",
                  facts: [{ key: "eyes", value: "blue" }],
                  quote: "",
                },
              ],
              concreteOptions: ["Delay the flare until the skiff clears the reef."],
              risks: ["Too much exposition before the bell stops will flatten dread."],
              crossRoleNotes: ["Confirm with Worldbuilder how long the foghorn takes to restart."],
            };
          case "worldbuild":
            return {
              reply: "The tide-lock runs on counterweighted brine cisterns that freeze below zero.",
              question: "Who holds the secondary override key?",
              proposals: [
                {
                  kind: "location",
                  name: "Salt Pier Tide-Lock",
                  description: "Brine-weighted iron sluice guarding the inner harbor.",
                  facts: [{ key: "detail", value: "Takes twelve minutes to cycle" }],
                  quote: "",
                },
              ],
              concreteOptions: ["Have salt crust jam the bronze pawl."],
              risks: ["Avoid hand-waving the restart delay."],
              crossRoleNotes: [],
            };
          case "character-forge":
            return {
              reply: "Mira keeps a spare brass key sewn into her oilskin collar.",
              question: "Who taught her to splice the harbor signal cables?",
              proposals: [
                {
                  kind: "character",
                  name: "Mira",
                  description: "Seasoned harbor pilot torn between guild oath and blood.",
                  facts: [
                    { key: "eyes", value: "green" },
                    { key: "possession", value: "brass override key" },
                  ],
                  quote: "",
                },
              ],
              concreteOptions: ["Show her testing the key's teeth by touch in the dark."],
              risks: ["Keep her competence unsentimental."],
              crossRoleNotes: [],
            };
          case "reader-simulation":
            return {
              reply: "The sudden quiet after the foghorn hooked me immediately.",
              question: "Why did nobody else on the dock look up when the horn died?",
              proposals: [
                // Beta reader proposals must ALWAYS be dropped.
                {
                  kind: "event",
                  name: "Should Be Ignored",
                  description: "Beta readers never write canon.",
                  facts: [],
                  quote: "",
                },
              ],
              concreteOptions: ["Anchor the opening sound cue in physical vibration."],
              risks: ["The geography of the reef feels slightly vague."],
              crossRoleNotes: [],
            };
          case "lead-editor-critique":
            return {
              tensions: ["Twelve-minute tide-lock cycle tightens Mira's smuggling window."],
              blindSpots: ["Clarify whether the harbor master is watching from the customs house."],
              continuityRisks: ["Scene 1 says Mara had blue eyes—check against locked canon."],
            };
          case "lead-editor-synthesize":
            return {
              ...(job.task.includeCritique
                ? {
                    tensions: ["Twelve-minute tide-lock cycle tightens Mira's smuggling window."],
                    blindSpots: [
                      "Clarify whether the harbor master is watching from the customs house.",
                    ],
                    continuityRisks: ["Scene 1 says Mara had blue eyes—check against locked canon."],
                  }
                : {}),
              summary:
                "All four partners converge on a taut 12-minute slack-tide dilemma centered on the Salt Pier Tide-Lock and Mira's hidden override key.",
              openDecisions: [
                "Choose whether Mira delays the flare or sacrifices the skiff.",
                "Fix the eye-color mismatch flagged in Scene 1.",
              ],
              conflicts: [
                {
                  title: "Restart timing vs. immediate panic",
                  roles: ["story-architect", "worldbuild"],
                  summary:
                    "A twelve-minute brine cycle slows immediate mechanical payoff unless tension moves to human confrontation.",
                  options: [
                    "Cut cycle to four minutes",
                    "Use the twelve minutes for a dockside confrontation",
                  ],
                },
              ],
            };
          default:
            throw new Error(`Unexpected skill: ${job.task.skill}`);
        }
      },
    };

    const studio = new Studio(":memory:", mockProvider);
    const send = (cmd: Command) => studio.dispatch(cmd);
    const projectId = (await send({ type: "project.create", title: "Salt Harbor", format: "Novel" })).id;
    const sceneId = (
      await send({
        type: "scene.create",
        projectId,
        title: "Fog at Salt Pier",
        doc: { text: "Mira checked the lantern by the pier as the harbor bell went dead.", marks: [] },
      })
    ).id;
    const threadId = (await send({ type: "thread.create", projectId, title: "Act 1 Storm" })).id;
    await send({
      type: "thread.model",
      projectId,
      threadId,
      modelId: "antigravity:gemini-3-pro",
    });

    const batchId = (
      await send({
        type: "orchestration.start",
        projectId,
        parentThreadId: threadId,
        coordinatorModelId: "antigravity:gemini-3-pro",
        roles: ["story-architect", "worldbuild", "character-forge", "reader-simulation"],
        depth: "deep",
        roleModels: {
          "story-architect": "codex:gpt-5",
          worldbuild: "opencode:sonnet",
        },
        targetSceneIds: [sceneId],
        goal: "Pressure-test the silent foghorn dilemma at Salt Pier.",
      })
    ).id;

    await studio.idle();
    const snap = studio.library.snapshot(projectId);
    const batch = snap.batches?.find((b) => b.id === batchId);
    expect(batch).toBeDefined();
    expect(batch?.status).toBe("completed");
    expect(batch?.depth).toBe("deep");
    expect(batch?.critique?.status).toBe("completed");
    expect(batch?.critique?.tensions).toHaveLength(1);
    expect(batch?.synthesis?.status).toBe("completed");
    expect(batch?.synthesis?.conflicts).toHaveLength(1);

    // Per-partner model routing verified:
    expect(seenPrompts.get("story-architect")?.modelId).toBe("codex:gpt-5");
    expect(seenPrompts.get("worldbuild")?.modelId).toBe("opencode:sonnet");
    expect(seenPrompts.get("character-forge")?.modelId).toBe("antigravity:gemini-3-pro");

    // Manuscript-aware context passed to specialists, while beta reader stays spoiler-free:
    const archCtx = seenPrompts.get("story-architect")?.data.manuscriptContext as
      | { totalScenes: number; relevantScenes: Array<{ sceneId: string }> }
      | undefined;
    expect(archCtx?.totalScenes).toBe(1);
    expect(archCtx?.relevantScenes[0]?.sceneId).toBe(sceneId);
    expect(seenPrompts.get("reader-simulation")?.data.establishedCanon).toBeUndefined();

    // Hard canon ownership + zero duplicates:
    // Only 3 owned proposals enter book.canon (conflict, location, character Mira with green eyes).
    // Story Architect's illegal Mira (blue eyes) and Beta Reader's event were blocked!
    expect(snap.canon).toHaveLength(3);
    expect(snap.canon.map((c) => `${c.kind}:${c.name}`).sort()).toEqual([
      "character:Mira",
      "conflict:The Silent Foghorn Dilemma",
      "location:Salt Pier Tide-Lock",
    ]);
    const mira = snap.canon.find((c) => c.name === "Mira");
    expect(mira?.facts.find((f) => f.key === "eyes")?.value).toBe("green");
    const archTask = batch?.tasks.find((t) => t.role === "story-architect");
    expect(archTask?.crossRoleNotes.some((n) => n.includes("outside Story architect ownership"))).toBe(
      true,
    );

    // Archive export + import preserves batches cleanly:
    const exported = studio.library.export(projectId);
    const restoredId = (await send({ type: "project.import", archive: exported })).id;
    const restored = studio.library.snapshot(restoredId);
    expect(restored.batches).toHaveLength(1);
    expect(restored.batches?.[0]?.synthesis?.status).toBe("completed");
    studio.close();
  });

  test("author-directed manuscript writing supports both staged draft diff/accept/fork and direct versioned commit with immutable rollback", async () => {
    const studio = new Studio(":memory:");
    const send = (cmd: Command) => studio.dispatch(cmd);
    const projectId = (await send({ type: "project.create", title: "Harbor Drafts", format: "Novel" }))
      .id;

    // Lock Mara's eye color to green so deterministic continuity warnings trigger if mismatched.
    const canonId = (
      await send({
        type: "canon.create",
        projectId,
        concept: {
          kind: "character",
          name: "Mara",
          description: "Harbor pilot.",
          facts: [{ key: "eyes", value: "green" }],
          quote: "",
        },
      })
    ).id;
    await send({ type: "canon.decide", projectId, entityId: canonId, version: 1, status: "approved" });
    await send({ type: "canon.decide", projectId, entityId: canonId, version: 2, status: "locked" });

    const originalText = "Mara leaned on the rail and watched the fog swallow the harbor.";
    const sceneId = (
      await send({
        type: "scene.create",
        projectId,
        title: "Chapter 1 · Fog",
        doc: { text: originalText, marks: [] },
      })
    ).id;
    const originalHead = studio.library.head(projectId, sceneId);
    const threadId = (await send({ type: "thread.create", projectId, title: "Drafting" })).id;
    await send({ type: "thread.model", projectId, threadId, modelId: "local:rules" });

    // Mode 1: Staged Draft Proposal (default)
    await send({
      type: "draft.request",
      projectId,
      threadId,
      modelId: "local:rules",
      skill: "scene-reviser",
      mode: "revise-scene",
      sceneId,
      baseId: originalHead.id,
      writingMode: "propose",
      instruction: "Mara had blue eyes as the bell tower fell silent.",
    });
    await studio.idle();

    let snap = studio.library.snapshot(projectId);
    expect(snap.scenes.find((s) => s.sceneId === sceneId)?.id).toBe(originalHead.id);
    expect(snap.draftProposals).toHaveLength(1);
    const staged = snap.draftProposals?.[0];
    if (!staged) throw new Error("Expected staged draft proposal");
    expect(staged.status).toBe("pending");
    // Deterministic pre-flight continuity warning catches Mara's blue eyes against locked green canon!
    expect(staged.continuityWarnings.some((w) => w.expected === "green")).toBe(true);

    // Accept staged proposal -> creates immutable provenance-tagged revision!
    const acceptedRevId = (
      await send({
        type: "draft.decide",
        projectId,
        proposalId: staged.id,
        decision: "accept",
      })
    ).id;
    snap = studio.library.snapshot(projectId);
    const revisedHead = snap.scenes.find((s) => s.sceneId === sceneId);
    expect(revisedHead?.id).toBe(acceptedRevId);
    expect(revisedHead?.parentId).toBe(originalHead.id);
    expect(revisedHead?.reason).toBe("agent-revision");
    expect(revisedHead?.provenance?.origin).toBe("agent");
    expect(revisedHead?.provenance?.skill).toBe("scene-reviser");

    // One-click rollback restores exact original author text:
    await send({
      type: "scene.restore",
      projectId,
      sceneId,
      baseId: acceptedRevId,
      sourceId: originalHead.id,
    });
    const restoredHead = studio.library.head(projectId, sceneId);
    expect(restoredHead.doc.text).toBe(originalText);

    // Mode 2: Direct Versioned Commit (author explicitly opts in)
    await send({
      type: "draft.request",
      projectId,
      threadId,
      modelId: "local:rules",
      skill: "scene-writer",
      mode: "expand-scene",
      sceneId,
      baseId: restoredHead.id,
      writingMode: "direct-commit",
      instruction: "Expand with the salt-crusted chain groaning below the pier.",
    });
    await studio.idle();

    snap = studio.library.snapshot(projectId);
    const directHead = snap.scenes.find((s) => s.sceneId === sceneId);
    if (!directHead) throw new Error("Expected directHead scene");
    expect(directHead.parentId).toBe(restoredHead.id);
    expect(directHead.reason).toBe("agent-expansion");
    expect(directHead.provenance?.origin).toBe("agent");
    expect(directHead.doc.text).toContain("salt-crusted chain");

    // Stale-base safety: fork still works on an outdated staged proposal!
    await send({
      type: "draft.request",
      projectId,
      threadId,
      modelId: "local:rules",
      skill: "scene-reviser",
      mode: "revise-scene",
      sceneId,
      baseId: directHead.id,
      writingMode: "propose",
      instruction: "Try an alternate ending where the lighthouse stays dark.",
    });
    await studio.idle();
    const pendingAlt = studio.library
      .snapshot(projectId)
      .draftProposals?.find((p) => p.status === "pending");
    if (!pendingAlt) throw new Error("Expected pending alt draft proposal");

    // Author edits scene concurrently -> pending proposal becomes outdated
    await send({
      type: "scene.save",
      projectId,
      sceneId,
      baseId: directHead.id,
      title: directHead.title,
      doc: { text: `${directHead.doc.text}\n\nAuthor manual edit.`, marks: [] },
    });
    await expect(
      send({
        type: "draft.decide",
        projectId,
        proposalId: pendingAlt.id,
        decision: "accept",
      }),
    ).rejects.toThrow(/no longer pending/i);

    // Forking the outdated draft preserves it as a brand new scene without touching the author's edit!
    const forkedRevId = (
      await send({
        type: "draft.decide",
        projectId,
        proposalId: pendingAlt.id,
        decision: "fork",
        title: "Chapter 1 · Dark Lighthouse Alt",
      })
    ).id;
    const afterFork = studio.library.snapshot(projectId);
    expect(afterFork.scenes).toHaveLength(2);
    expect(afterFork.scenes.some((s) => s.id === forkedRevId)).toBe(true);

    // Archive export + import round-trip passes verification:
    const archive = studio.library.export(projectId);
    const importedId = (await send({ type: "project.import", archive })).id;
    expect(studio.library.snapshot(importedId).draftProposals?.length).toBeGreaterThanOrEqual(3);
    studio.close();
  });

  test("partial failure, single-task retry, rate-limit backoff, and crash restart recovery", async () => {
    let failWorldbuildOnce = true;
    let rateLimitArchOnce = true;
    const flakyProvider: Provider = {
      async catalog() {
        return {
          models: [
            { id: "codex:gpt-5", provider: "codex", name: "GPT-5" },
            { id: "local:rules", provider: "local", name: "Offline rules" },
          ],
          providers: [{ provider: "codex", detail: "ready", status: "ready" }],
        };
      },
      async generate(_model, job) {
        if (job.task.skill === "lead-editor-plan") {
          return {
            planSummary: "Run architect and worldbuilder in parallel.",
            assignments: [
              {
                role: "story-architect",
                focus: "Structure",
                deliverable: "Beats",
                questionsToResolve: [],
                outOfScope: [],
              },
              {
                role: "worldbuild",
                focus: "Setting",
                deliverable: "Rules",
                questionsToResolve: [],
                outOfScope: [],
              },
            ],
          };
        }
        if (job.task.skill === "story-architect") {
          if (rateLimitArchOnce) {
            rateLimitArchOnce = false;
            throw new Error("HTTP 429 Too Many Requests");
          }
          return {
            reply: "Recovered cleanly after 429 backoff.",
            question: "",
            proposals: [],
            concreteOptions: [],
            risks: [],
            crossRoleNotes: [],
          };
        }
        if (job.task.skill === "worldbuild") {
          if (failWorldbuildOnce) {
            failWorldbuildOnce = false;
            throw new Error("Provider crashed");
          }
          return {
            reply: "Worldbuilder succeeded on single-task retry.",
            question: "",
            proposals: [],
            concreteOptions: [],
            risks: [],
            crossRoleNotes: [],
          };
        }
        if (job.task.skill === "lead-editor-synthesize") {
          return {
            summary: `Synthesized ${job.task.reports.filter((r) => r.status === "completed").length} completed reports.`,
            openDecisions: [],
            conflicts: [],
          };
        }
        throw new Error(`Unexpected skill ${job.task.skill}`);
      },
    };

    const studio = new Studio(":memory:", flakyProvider);
    const send = (cmd: Command) => studio.dispatch(cmd);
    const projectId = (await send({ type: "project.create", title: "Retry Book", format: "Novel" })).id;
    const threadId = (await send({ type: "thread.create", projectId, title: "Root" })).id;
    await send({ type: "thread.model", projectId, threadId, modelId: "codex:gpt-5" });

    const batchId = (
      await send({
        type: "orchestration.start",
        projectId,
        parentThreadId: threadId,
        coordinatorModelId: "codex:gpt-5",
        roles: ["story-architect", "worldbuild"],
        goal: "Test backoff and single-task retry.",
      })
    ).id;
    await studio.idle();

    let batch = studio.library.snapshot(projectId).batches?.find((b) => b.id === batchId);
    expect(batch?.status).toBe("partial");
    const arch = batch?.tasks.find((t) => t.role === "story-architect");
    const world = batch?.tasks.find((t) => t.role === "worldbuild");
    if (!world) throw new Error("Expected worldbuild task");
    expect(arch?.status).toBe("completed");
    expect(world.status).toBe("failed");

    // Retry ONLY the failed worldbuild branch -> re-synthesizes to completed!
    await send({
      type: "orchestration.retryTask",
      projectId,
      batchId,
      taskId: world.taskId,
      modelId: "local:rules",
    });
    await studio.idle();
    batch = studio.library.snapshot(projectId).batches?.find((b) => b.id === batchId);
    expect(batch?.status).toBe("completed");
    expect(batch?.tasks.find((t) => t.role === "worldbuild")?.modelId).toBe("local:rules");
    studio.close();

    // Crash/restart recovery test on a real SQLite file:
    const temp = makeTempDb();
    try {
      const gate = Promise.withResolvers<unknown>();
      const hangingProvider: Provider = {
        async catalog() {
          return {
            models: [{ id: "local:rules", provider: "local", name: "Offline rules" }],
            providers: [{ provider: "local", detail: "ready", status: "ready" }],
          };
        },
        generate() {
          return gate.promise;
        },
      };
      const first = new Studio(temp.path, hangingProvider);
      const pid = (
        await first.dispatch({ type: "project.create", title: "Restart Test", format: "Novel" })
      ).id;
      const tid = (await first.dispatch({ type: "thread.create", projectId: pid, title: "Main" })).id;
      await first.dispatch({
        type: "thread.model",
        projectId: pid,
        threadId: tid,
        modelId: "local:rules",
      });
      const bid = (
        await first.dispatch({
          type: "orchestration.start",
          projectId: pid,
          parentThreadId: tid,
          coordinatorModelId: "local:rules",
          roles: ["story-architect", "worldbuild"],
          goal: "Interrupted on app quit.",
        })
      ).id;
      await Bun.sleep(20);
      first.close();

      // Reopen database -> Library.recover() must mark the batch and runs interrupted!
      const second = new Studio(temp.path);
      const recovered = second.library.snapshot(pid);
      const recoveredBatch = recovered.batches?.find((b) => b.id === bid);
      expect(recoveredBatch?.status).toBe("interrupted");
      expect(recovered.runs.every((r) => r.status === "interrupted")).toBe(true);
      second.close();
    } finally {
      temp.cleanup();
    }
  });

  test("regressions: retry never duplicates canon, staged proposals survive restart, beta reader sees zero future scenes, and formatting/truncation are protected", async () => {
    const temp = makeTempDb();
    try {
      let failWorldOnce = true;
      const seenReaderPayloads: Record<string, unknown>[] = [];
      let readerBriefFocus = "";

      const provider: Provider = {
        async catalog() {
          return {
            models: [{ id: "codex:gpt-5", provider: "codex", name: "GPT-5" }],
            providers: [{ provider: "codex", detail: "ready", status: "ready" }],
          };
        },
        async generate(_model, job, prompt) {
          if (job.task.skill === "lead-editor-plan") {
            return {
              planSummary: "Coordinate architect, worldbuilder, and unspoiled reader.",
              assignments: [
                {
                  role: "story-architect",
                  focus: "Plot heist escalation.",
                  deliverable: "Plot canon.",
                  questionsToResolve: [],
                  outOfScope: [],
                },
                {
                  role: "worldbuild",
                  focus: "Map the sunken harbor.",
                  deliverable: "Location canon.",
                  questionsToResolve: [],
                  outOfScope: [],
                },
                {
                  role: "reader-simulation",
                  // Attempted spoiler injection from Lead Editor must be ignored!
                  focus: "SPOILER: Mira betrays the guild in Chapter 9.",
                  deliverable: "React.",
                  questionsToResolve: [],
                  outOfScope: [],
                },
              ],
            };
          }
          if (job.task.skill === "story-architect") {
            return {
              reply: "Heist beat ready.",
              question: "",
              proposals: [
                {
                  kind: "plot",
                  name: "Salt Heist",
                  description: "Midnight bell tower heist.",
                  facts: [],
                  quote: "",
                },
              ],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          }
          if (job.task.skill === "worldbuild") {
            if (failWorldOnce) {
              failWorldOnce = false;
              throw new Error("Simulated worldbuild outage");
            }
            return {
              reply: "Harbor rules ready.",
              question: "",
              proposals: [
                {
                  kind: "location",
                  name: "Sunken Harbor",
                  description: "Flooded stone docks.",
                  facts: [],
                  quote: "",
                },
              ],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          }
          if (job.task.skill === "reader-simulation") {
            const parsed = JSON.parse(prompt.data) as Record<string, unknown>;
            seenReaderPayloads.push(parsed);
            readerBriefFocus = (parsed.brief as { focus?: string } | undefined)?.focus ?? "";
            return {
              reply: "Strong opening atmosphere.",
              question: "",
              proposals: [],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          }
          if (job.task.skill === "lead-editor-synthesize") {
            return {
              summary: "Synthesized completed partner branches cleanly.",
              openDecisions: [],
              conflicts: [],
            };
          }
          throw new Error(`Unexpected skill ${job.task.skill}`);
        },
      };

      const first = new Studio(temp.path, provider);
      const pid = (
        await first.dispatch({ type: "project.create", title: "Regression", format: "Novel" })
      ).id;
      const scene1Id = (
        await first.dispatch({
          type: "scene.create",
          projectId: pid,
          title: "Chapter 1 · Pier",
          doc: {
            text: "Mira checked her lantern on the stone pier.",
            marks: [{ type: "italic", from: 0, to: 4 }],
          },
        })
      ).id;
      // Future unpublished scene that beta reader MUST NOT see!
      await first.dispatch({
        type: "scene.create",
        projectId: pid,
        title: "Chapter 9 · Secret Betrayal",
        doc: { text: "SECRET_FUTURE_SPOILER_TOKEN: Mira burns the guild ledger.", marks: [] },
      });
      const tid = (await first.dispatch({ type: "thread.create", projectId: pid, title: "Team" })).id;
      await first.dispatch({
        type: "thread.model",
        projectId: pid,
        threadId: tid,
        modelId: "codex:gpt-5",
      });

      const bid = (
        await first.dispatch({
          type: "orchestration.start",
          projectId: pid,
          parentThreadId: tid,
          coordinatorModelId: "codex:gpt-5",
          roles: ["story-architect", "worldbuild", "reader-simulation"],
          targetSceneIds: [scene1Id],
          goal: "Refine Chapter 1 opening tension.",
        })
      ).id;
      await first.idle();

      // Verify strict beta-reader spoiler isolation:
      const readerDataSeen = seenReaderPayloads[0];
      expect(readerDataSeen).toBeDefined();
      expect(readerBriefFocus).not.toContain("SPOILER");
      expect(JSON.stringify(readerDataSeen)).not.toContain("SECRET_FUTURE_SPOILER_TOKEN");
      expect(
        (readerDataSeen?.manuscriptContext as { sceneSummaries?: unknown[] } | undefined)
          ?.sceneSummaries,
      ).toEqual([]);

      // Verify stagedProposals persisted on Story Architect task in SQLite!
      let snap = first.library.snapshot(pid);
      expect(snap.canon.map((c) => c.name)).toEqual(["Salt Heist"]);
      const batch1 = snap.batches?.find((b) => b.id === bid);
      expect(batch1?.status).toBe("partial");
      const worldTask = batch1?.tasks.find((t) => t.role === "worldbuild");
      if (!worldTask) throw new Error("Missing worldbuild task");
      first.close();

      // Simulate full server restart before retrying the failed Worldbuilder branch!
      const second = new Studio(temp.path, provider);
      await second.dispatch({
        type: "orchestration.retryTask",
        projectId: pid,
        batchId: bid,
        taskId: worldTask.taskId,
      });
      await second.idle();

      // After restart + retry: BOTH Salt Heist (not duplicated!) and Sunken Harbor exist once!
      snap = second.library.snapshot(pid);
      expect(snap.canon.map((c) => c.name).sort()).toEqual(["Salt Heist", "Sunken Harbor"]);
      expect(snap.batches?.find((b) => b.id === bid)?.status).toBe("completed");
      second.close();

      // Verify >12,000 char whole-scene revision is rejected instead of silently truncating prose,
      // and direct-commit on a formatted scene with unmappable marks stages instead of stripping marks!
      const studio3 = new Studio(":memory:");
      const p3 = (await studio3.dispatch({ type: "project.create", title: "Safety", format: "Novel" }))
        .id;
      const longSceneId = (
        await studio3.dispatch({
          type: "scene.create",
          projectId: p3,
          title: "Long Chapter",
          doc: { text: "A".repeat(13_000), marks: [] },
        })
      ).id;
      const t3 = (await studio3.dispatch({ type: "thread.create", projectId: p3, title: "Revise" })).id;
      await studio3.dispatch({
        type: "thread.model",
        projectId: p3,
        threadId: t3,
        modelId: "local:rules",
      });
      // Whole-scene expansion via scene-writer on > 12,000-char scene is still rejected
      // to protect against truncation, while scene-reviser uses targeted span patches losslessly!
      await expect(
        studio3.dispatch({
          type: "draft.request",
          projectId: p3,
          threadId: t3,
          modelId: "local:rules",
          skill: "scene-writer",
          mode: "expand-scene",
          sceneId: longSceneId,
          writingMode: "direct-commit",
          instruction: "Tighten the opening.",
        }),
      ).rejects.toThrow(/whole-scene revision limit/i);

      // Long formatted scene (> 12,000 chars) revised cleanly via scene-reviser span patches
      const longBody = `Opening paragraph at Salt Pier.\n\n${"Middle harbor rain paragraph. ".repeat(440)}\n\nClosing bell paragraph.`;
      const italicStart = longBody.indexOf("Closing bell");
      const longFmtSceneId = (
        await studio3.dispatch({
          type: "scene.create",
          projectId: p3,
          title: "Long Formatted Chapter",
          doc: {
            text: longBody,
            marks: [{ type: "italic", from: italicStart, to: italicStart + 12 }],
          },
        })
      ).id;
      await studio3.dispatch({
        type: "draft.request",
        projectId: p3,
        threadId: t3,
        modelId: "local:rules",
        skill: "scene-reviser",
        mode: "revise-scene",
        sceneId: longFmtSceneId,
        writingMode: "direct-commit",
        instruction: "Add a crisp foghorn cue after the opening.",
      });
      await studio3.idle();
      const patchedHead = studio3.library.head(p3, longFmtSceneId);
      expect(patchedHead.doc.text).toContain("Add a crisp foghorn cue");
      expect(patchedHead.doc.text).toContain("Closing bell paragraph.");
      // Untouched italic mark on the closing paragraph must be remapped losslessly!
      expect(patchedHead.doc.marks).toHaveLength(1);
      const remapped = patchedHead.doc.marks[0];
      if (!remapped) throw new Error("Expected remapped mark");
      expect(patchedHead.doc.text.slice(remapped.from, remapped.to)).toBe("Closing bell");

      // Formatted scene whose marked text survives -> marks preserved on direct-commit!
      const fmtSceneId = (
        await studio3.dispatch({
          type: "scene.create",
          projectId: p3,
          title: "Formatted Scene",
          doc: {
            text: "Mara heard the bell.",
            marks: [{ type: "italic", from: 0, to: 4 }],
          },
        })
      ).id;
      await studio3.dispatch({
        type: "draft.request",
        projectId: p3,
        threadId: t3,
        modelId: "local:rules",
        skill: "scene-writer",
        mode: "expand-scene",
        sceneId: fmtSceneId,
        writingMode: "direct-commit",
        instruction: "Add fog rolling across the planks.",
      });
      await studio3.idle();
      const headAfter = studio3.library.head(p3, fmtSceneId);
      expect(headAfter.doc.marks).toEqual([{ type: "italic", from: 0, to: 4 }]);
      studio3.close();
    } finally {
      temp.cleanup();
    }
  });

  test("V2 optimizations: 3-wave DAG handoff, quota fallback model, duration telemetry, and 1-click conflict resolution -> redraft", async () => {
    const order: string[] = [];
    let writerSawConstraints: string[] = [];
    let betaSawDraftTitle: string | null = null;
    let redraftInstruction = "";

    const v2Provider: Provider = {
      async catalog() {
        return {
          models: [
            {
              id: "antigravity:gemini-4-neon-medium",
              provider: "antigravity",
              name: "Gemini Neon (Medium)",
            },
            { id: "antigravity:gemini-4-neon-low", provider: "antigravity", name: "Gemini Neon (Low)" },
            { id: "codex:gpt-5", provider: "codex", name: "GPT-5" },
          ],
          providers: [
            { provider: "antigravity", detail: "ready", status: "ready" },
            { provider: "codex", detail: "ready", status: "ready" },
          ],
        };
      },
      async generate(model, job: Job, prompt) {
        const data = JSON.parse(prompt.data) as Record<string, unknown>;
        if (model.id === "codex:gpt-5") {
          throw new Error("You have hit your ChatGPT usage limit.");
        }
        order.push(`${job.task.skill}@${model.id}`);
        switch (job.task.skill) {
          case "lead-editor-plan":
            return {
              planSummary: "Run Worldbuilder in Wave 1, Scene Writer in Wave 2, Beta Reader in Wave 3.",
              assignments: [
                {
                  role: "worldbuild",
                  focus: "Pin the exact foghorn cadence.",
                  deliverable: "Foghorn mechanical rule.",
                  questionsToResolve: ["How long is each blast?"],
                  outOfScope: ["Do not write prose."],
                },
                {
                  role: "scene-writer",
                  focus: "Expand Chapter 1 honoring Wave 1 foghorn cadence.",
                  deliverable: "Expanded scene.",
                  questionsToResolve: [],
                  outOfScope: ["Do not invent new canon rules."],
                },
                {
                  role: "reader-simulation",
                  focus: "React to the drafted scene unspoiled.",
                  deliverable: "Reader notes.",
                  questionsToResolve: [],
                  outOfScope: ["No canon."],
                },
              ],
            };
          case "worldbuild":
            return {
              reply: "The pier-root compressed-air foghorn sounds a 4-second blast every 30 seconds.",
              question: "",
              proposals: [
                {
                  kind: "technology",
                  name: "Salt Pier Foghorn",
                  description: "Compressed-air horn at pier root sounding 4s every 30s.",
                  facts: [{ key: "detail", value: "4-second blast every 30 seconds" }],
                  quote: "",
                },
              ],
              concreteOptions: ["Drop pressure mid-blast on beat twelve."],
              risks: [],
              crossRoleNotes: [],
            };
          case "scene-writer":
            writerSawConstraints = (data.teamConstraints as string[] | undefined) ?? [];
            return {
              title: "Chapter 1 · Fog at Salt Pier",
              text: "Mara stood on Salt Pier. Every thirty seconds the compressed-air foghorn sounded for four seconds—until it choked mid-blast.",
              rationale: "Aligned with Wave 1 foghorn cadence.",
              beatSummary: "Foghorn dies mid-blast at 30-second interval.",
              suggestedCanonNotes: [],
            };
          case "reader-simulation":
            betaSawDraftTitle = (data.draftPassage as { title?: string } | undefined)?.title ?? null;
            return {
              reply: "That sudden silence after the thirty-second cadence hooked me right away.",
              question: "Who cut the air valve?",
              proposals: [],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          case "lead-editor-synthesize":
            return {
              tensions: ["Choose whether the blackout is sabotage or mechanical failure."],
              blindSpots: [],
              continuityRisks: [],
              summary: "All 3 waves aligned around the 30-second compressed-air foghorn cutout.",
              openDecisions: ["Confirm sabotage vs mechanical failure."],
              conflicts: [
                {
                  title: "Cause of foghorn cutout",
                  roles: ["worldbuild", "scene-writer"],
                  summary: "Sabotage hints vs pure mechanical valve blow-out.",
                  options: ["Pure mechanical failure", "Subtle valve tampering"],
                },
              ],
            };
          case "scene-reviser":
            redraftInstruction = String(data.instruction ?? "");
            return {
              title: "Chapter 1 · Fog at Salt Pier",
              text: "Mara stood on Salt Pier. The brass bleed-cock had been turned half-open—subtle valve tampering choked the foghorn mid-blast.",
              rationale: "Incorporated resolved author decision (Subtle valve tampering).",
              beatSummary: "Reveals subtle valve tampering.",
              suggestedCanonNotes: [],
            };
          default:
            throw new Error(`Unexpected skill: ${job.task.skill}`);
        }
      },
    };

    const studio = new Studio(":memory:", v2Provider);
    const send = (cmd: Command) => studio.dispatch(cmd);
    const pid = (await send({ type: "project.create", title: "V2 Book", format: "Novel" })).id;
    const sid = (
      await send({
        type: "scene.create",
        projectId: pid,
        title: "Chapter 1 · Fog at Salt Pier",
        doc: { text: "Mara stood on Salt Pier.", marks: [] },
      })
    ).id;
    const tid = (await send({ type: "thread.create", projectId: pid, title: "Act 1" })).id;
    await send({
      type: "thread.model",
      projectId: pid,
      threadId: tid,
      modelId: "antigravity:gemini-4-neon-medium",
    });

    const batchId = (
      await send({
        type: "orchestration.start",
        projectId: pid,
        parentThreadId: tid,
        coordinatorModelId: "antigravity:gemini-4-neon-medium",
        fallbackModelId: "antigravity:gemini-4-neon-low",
        roles: ["worldbuild", "scene-writer", "reader-simulation"],
        depth: "deep",
        roleModels: {
          worldbuild: "codex:gpt-5", // Quota exhausted -> must fall back to Gemini Neon (Low)!
        },
        targetSceneIds: [sid],
        goal: "Expand Chapter 1 with the foghorn cutout.",
      })
    ).id;

    await studio.idle();
    const snap = studio.library.snapshot(pid);
    const batch = snap.batches?.find((b) => b.id === batchId);
    expect(batch?.status).toBe("completed");
    // Strict wave ordering: plan -> Wave 1 (worldbuild) -> Wave 2 (scene-writer) -> Wave 3 (reader-simulation) -> combined Deep synthesis!
    expect(order).toEqual([
      "lead-editor-plan@antigravity:gemini-4-neon-medium",
      "worldbuild@antigravity:gemini-4-neon-low",
      "scene-writer@antigravity:gemini-4-neon-medium",
      "reader-simulation@antigravity:gemini-4-neon-medium",
      "lead-editor-synthesize@antigravity:gemini-4-neon-medium",
    ]);
    // Wave 2 Scene Writer received Wave 1 Worldbuilder constraints!
    expect(writerSawConstraints.some((c) => c.includes("4-second blast every 30 seconds"))).toBe(true);
    // Wave 3 Beta Reader evaluated Wave 2's drafted passage!
    expect(String(betaSawDraftTitle)).toBe("Chapter 1 · Fog at Salt Pier");
    // Quota fallback & elapsed telemetry recorded on TaskBrief!
    const wbTask = batch?.tasks.find((t) => t.role === "worldbuild");
    expect(wbTask?.fallbackFromModelId).toBe("codex:gpt-5");
    expect(wbTask?.modelId).toBe("antigravity:gemini-4-neon-low");
    expect(typeof wbTask?.durationMs).toBe("number");
    // Combined Deep pass populated both critique and synthesis in one call!
    expect(batch?.critique?.status).toBe("completed");
    expect(batch?.critique?.tensions).toHaveLength(1);

    // Interactive 1-click conflict resolution -> Redraft with decisions!
    const conflict = batch?.synthesis?.conflicts[0];
    if (!conflict) throw new Error("Expected surfaced conflict");
    await send({
      type: "orchestration.resolveConflict",
      projectId: pid,
      batchId,
      conflictId: conflict.id,
      option: "Subtle valve tampering",
    });
    const resolvedBatch = studio.library.snapshot(pid).batches?.find((b) => b.id === batchId);
    expect(resolvedBatch?.synthesis?.conflicts[0]?.resolvedOption).toBe("Subtle valve tampering");

    await send({
      type: "orchestration.redraft",
      projectId: pid,
      batchId,
    });
    await studio.idle();
    expect(redraftInstruction).toContain("Subtle valve tampering");
    expect(studio.library.snapshot(pid).draftProposals?.length).toBe(2);
    studio.close();
  });

  test("V3 orchestration: chapter-writer multi-scene arc drafting, bulk accept, authorVoiceProfile injection, and streaming preview notices", async () => {
    let seenVoiceSummary = "";
    const seenPreviews: string[] = [];

    const arcProvider: Provider = {
      async catalog() {
        return {
          models: [
            { id: "antigravity:gemini-4-neon-medium", provider: "antigravity", name: "Gemini Neon" },
          ],
          providers: [{ provider: "antigravity", detail: "ready", status: "ready" }],
        };
      },
      async generate(_model, job: Job, prompt, _signal, progress) {
        const data = JSON.parse(prompt.data) as Record<string, unknown>;
        switch (job.task.skill) {
          case "lead-editor-plan":
            return {
              planSummary: "Draft a 2-scene chapter arc matching the author's close-third voice.",
              assignments: [
                {
                  role: "chapter-writer",
                  focus: "Write a 2-scene storm sequence with tight continuity handoff.",
                  deliverable: "Two ordered scenes.",
                  questionsToResolve: [],
                  outOfScope: [],
                },
              ],
            };
          case "chapter-writer": {
            const vp = data.authorVoiceProfile as { summary?: string } | undefined;
            seenVoiceSummary = vp?.summary ?? "";
            progress(
              "Streaming from Antigravity (0.4k chars)",
              "Mara climbed the slick iron ladder as the wind tore at her hood.",
            );
            return {
              chapterTitle: "Chapter 2 · The Lockhouse",
              scenes: [
                {
                  title: "Chapter 2 · Scene 1: The Broken Valve",
                  text: "Mara climbed the slick iron ladder as the wind tore at her hood. Below her, the brine cistern groaned.",
                  beatSummary: "Mara discovers the tampered bleed valve.",
                  handoffNote: "Mara is soaked, holding the brass wrench, alarm bell ringing.",
                },
                {
                  title: "Chapter 2 · Scene 2: The Collier's Bow",
                  text: "Still gripping the brass wrench, Mara ran down the wet planks as the collier's bow lantern broke through the fog.",
                  beatSummary: "Mara races to signal the inbound collier.",
                  handoffNote: "Ends on her flare shot into the storm.",
                },
              ],
              rationale:
                "Maintained close-third past tense cadence and carried the brass wrench across scenes.",
              suggestedCanonNotes: ["Track the brass wrench in Mara's possession."],
            };
          }
          case "lead-editor-synthesize":
            return {
              summary: "Staged a cohesive 2-scene chapter arc ready for review or bulk acceptance.",
              openDecisions: ["Accept both scenes in order or tweak Scene 2's ending beat."],
              conflicts: [],
            };
          default:
            throw new Error(`Unexpected skill: ${job.task.skill}`);
        }
      },
    };

    const studio = new Studio(":memory:", arcProvider, (notice) => {
      if (notice.type === "progress" && notice.preview) seenPreviews.push(notice.preview);
    });
    const send = (cmd: Command) => studio.dispatch(cmd);
    const pid = (await send({ type: "project.create", title: "Salt Harbor", format: "Novel" })).id;
    // Seed an author scene (>= 25 words) so automatic Author Voice profiling triggers!
    await send({
      type: "scene.create",
      projectId: pid,
      title: "Chapter 1 · Salt Pier",
      doc: {
        text: "Mara stood on the wet planks of Salt Pier. Rain hammered her oilskin coat—cold, relentless, blinding. She watched the harbor lantern drown in fog while the bronze bell tolled twelve slow beats across the basin.",
        marks: [],
      },
    });
    const tid = (await send({ type: "thread.create", projectId: pid, title: "Chapter 2 Arc" })).id;
    await send({
      type: "thread.model",
      projectId: pid,
      threadId: tid,
      modelId: "antigravity:gemini-4-neon-medium",
    });

    const batchId = (
      await send({
        type: "orchestration.start",
        projectId: pid,
        parentThreadId: tid,
        coordinatorModelId: "antigravity:gemini-4-neon-medium",
        roles: ["chapter-writer"],
        depth: "quick",
        writingMode: "propose",
        goal: "Draft Chapter 2 as a two-scene storm arc.",
      })
    ).id;

    await studio.idle();
    // Automatic Author Voice profile was injected into chapter-writer!
    expect(seenVoiceSummary).toContain("Close-third past tense");
    // Live streaming prose preview flowed through the progress notice pipeline!
    expect(seenPreviews.some((p) => p.includes("Mara climbed the slick iron ladder"))).toBe(true);

    const snap = studio.library.snapshot(pid);
    const proposals = (snap.draftProposals ?? []).filter((d) => d.batchId === batchId);
    expect(proposals).toHaveLength(2);
    expect(proposals.map((p) => p.sequenceOrder)).toEqual([1, 2]);
    expect(proposals[0]?.chapterGroupId).toBeDefined();
    expect(proposals[0]?.chapterGroupId).toBe(proposals[1]?.chapterGroupId);

    // 1-click bulk accept commits both scenes in exact sequence order!
    await send({
      type: "draft.decideBatch",
      projectId: pid,
      batchId,
      decision: "accept",
    });
    const afterAccept = studio.library.snapshot(pid);
    expect(afterAccept.scenes).toHaveLength(3);
    expect(afterAccept.scenes[1]?.title).toBe("Chapter 2 · Scene 1: The Broken Valve");
    expect(afterAccept.scenes[2]?.title).toBe("Chapter 2 · Scene 2: The Collier's Bow");
    expect(afterAccept.scenes[1]?.provenance?.skill).toBe("chapter-writer");
    studio.close();
  });

  test("requirePlanApproval pauses before Wave 1, applies author focus edits (keeping Beta Reader unspoiled), and supports surgical selectedText patch revision", async () => {
    let seenArchitectFocus = "";
    let seenSelectedPassage = "";
    let seenSelectionInstruction = "";

    const approvalProvider: Provider = {
      async catalog() {
        return {
          models: [{ id: "local:rules", provider: "local", name: "Local rules" }],
          providers: [{ provider: "local", detail: "ready", status: "ready" }],
        };
      },
      async generate(_model, job: Job, prompt) {
        const data = JSON.parse(prompt.data) as Record<string, unknown>;
        switch (job.task.skill) {
          case "lead-editor-plan":
            return {
              planSummary: "Initial plan for Act 1 storm scene.",
              assignments: [
                {
                  role: "story-architect",
                  focus: "Initial architect focus.",
                  deliverable: "Plot beats.",
                  questionsToResolve: ["What triggers the turn?"],
                  outOfScope: [],
                },
                {
                  role: "reader-simulation",
                  focus: "Should never be overwritten.",
                  deliverable: "Unspoiled reaction.",
                  questionsToResolve: [],
                  outOfScope: [],
                },
              ],
            };
          case "story-architect": {
            const brief = data.brief as { focus?: string } | undefined;
            seenArchitectFocus = brief?.focus ?? "";
            return {
              reply: "Raised stakes around the harbor lock timer.",
              question: "",
              proposals: [],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          }
          case "reader-simulation":
            return {
              reply: "The opening fog image pulled me straight into the pier.",
              question: "",
              proposals: [],
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };
          case "lead-editor-synthesize":
            return {
              summary: "Approved plan executed cleanly.",
              openDecisions: [],
              conflicts: [],
            };
          case "scene-reviser": {
            seenSelectedPassage = String(data.selectedPassage ?? "");
            seenSelectionInstruction = String(data.instruction ?? "");
            return {
              title: "Chapter 1 · Salt Pier",
              patches: [
                {
                  findText: "The lantern sputtered weakly in the rain.",
                  replaceText: "The brass lantern hissed and guttered as sleet lashed the glass.",
                },
              ],
              rationale: "Sharpened sensory specificity in the selected sentence only.",
              beatSummary: "Elevated lantern imagery without touching surrounding paragraphs.",
              suggestedCanonNotes: [],
            };
          }
          default:
            throw new Error(`Unexpected skill: ${job.task.skill}`);
        }
      },
    };

    const studio = new Studio(":memory:", approvalProvider);
    const send = (cmd: Command) => studio.dispatch(cmd);
    const pid = (await send({ type: "project.create", title: "Plan & Patch Book", format: "Novel" })).id;
    const text =
      "Opening paragraph with Mara watching the harbor.\n\nThe lantern sputtered weakly in the rain.\n\nClosing bell rang twelve times.";
    const closingBellStart = text.indexOf("Closing bell");
    const sid = (
      await send({
        type: "scene.create",
        projectId: pid,
        title: "Chapter 1 · Salt Pier",
        doc: {
          text,
          marks: [{ type: "italic", from: closingBellStart, to: closingBellStart + 12 }],
        },
      })
    ).id;
    const tid = (await send({ type: "thread.create", projectId: pid, title: "Act 1" })).id;
    await send({ type: "thread.model", projectId: pid, threadId: tid, modelId: "local:rules" });

    // 1. Start with requirePlanApproval: true -> pauses in awaiting-approval before Wave 1!
    const batchId = (
      await send({
        type: "orchestration.start",
        projectId: pid,
        parentThreadId: tid,
        coordinatorModelId: "local:rules",
        roles: ["story-architect", "reader-simulation"],
        depth: "quick",
        requirePlanApproval: true,
        goal: "Tighten the opening harbor beat.",
      })
    ).id;
    await studio.idle();

    const paused = studio.library.snapshot(pid).batches?.find((b) => b.id === batchId);
    expect(paused?.status).toBe("awaiting-approval");
    expect(paused?.tasks.every((t) => t.runId === null)).toBe(true);
    const archTask = paused?.tasks.find((t) => t.role === "story-architect");
    const betaTask = paused?.tasks.find((t) => t.role === "reader-simulation");
    if (!archTask || !betaTask) throw new Error("Expected architect and beta reader tasks");
    const originalBetaFocus = betaTask.focus;

    // 2. Approve plan with edited focus (and confirm Beta Reader focus cannot be spoiled/overwritten)
    await send({
      type: "orchestration.approvePlan",
      projectId: pid,
      batchId,
      edits: [
        { taskId: archTask.taskId, focus: "Focus strictly on the 90-second harbor lock timer." },
        { taskId: betaTask.taskId, focus: "SPOILER: The villain is Mara's brother." },
      ],
    });
    await studio.idle();

    const completed = studio.library.snapshot(pid).batches?.find((b) => b.id === batchId);
    expect(completed?.status).toBe("completed");
    expect(seenArchitectFocus).toBe("Focus strictly on the 90-second harbor lock timer.");
    expect(completed?.tasks.find((t) => t.role === "reader-simulation")?.focus).toBe(originalBetaFocus);

    // 3. Selection revision rejects unmatched passage and non-reviser skills
    const head = studio.library.head(pid, sid);
    await expect(
      send({
        type: "draft.request",
        projectId: pid,
        threadId: tid,
        modelId: "local:rules",
        skill: "scene-reviser",
        mode: "revise-scene",
        sceneId: sid,
        baseId: head.id,
        selectedText: "This passage does not exist in the scene.",
        instruction: "Make it punchier.",
      }),
    ).rejects.toThrow("highlighted passage was not found");

    // 4. Surgical selectedText revision passes clean untrusted selectedPassage and preserves surrounding marks!
    await send({
      type: "draft.request",
      projectId: pid,
      threadId: tid,
      modelId: "local:rules",
      skill: "scene-reviser",
      mode: "revise-scene",
      sceneId: sid,
      baseId: head.id,
      writingMode: "propose",
      selectedText: "The lantern sputtered weakly in the rain.",
      instruction: "Sharpen the sensory tension.",
    });
    await studio.idle();

    expect(seenSelectedPassage).toBe("The lantern sputtered weakly in the rain.");
    expect(seenSelectionInstruction).toBe("Sharpen the sensory tension.");
    const proposal = studio.library.snapshot(pid).draftProposals?.[0];
    expect(proposal?.status).toBe("pending");
    expect(proposal?.proposedDoc.text).toContain("Opening paragraph with Mara watching the harbor.");
    expect(proposal?.proposedDoc.text).toContain(
      "The brass lantern hissed and guttered as sleet lashed the glass.",
    );
    expect(proposal?.proposedDoc.marks).toHaveLength(1);
    const mark = proposal?.proposedDoc.marks[0];
    if (!mark) throw new Error("Expected preserved italic mark");
    expect(proposal.proposedDoc.text.slice(mark.from, mark.to)).toBe("Closing bell");

    studio.close();
  });
});
