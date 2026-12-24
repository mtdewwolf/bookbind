import { randomUUID as uuid } from "node:crypto";
import { addAbortListener } from "node:events";
import {
  type DelegatableRole,
  deduplicateCanonProposals,
  isWritingRole,
  type OrchestrationBatch,
  type OrchestrationConflict,
  orchestrationWaveForRole,
  ownedCanonKindsFor,
  type StagedCanonCandidate,
  type TaskBrief,
} from "@bookbind/core/orchestration";
import type {
  Book,
  Command,
  DraftProposalMode,
  Model,
  Notice,
  Run,
  WritingSkill,
} from "@bookbind/core/protocol";
import { instructions, skills } from "../agents/skills";
import {
  chapterArcOutput,
  discovery,
  type Job,
  leadEditorDeepSynthesisOutput,
  manuscriptPatchOutput,
  type Provider,
  type SpecialistDiscovery,
  specialistDiscovery,
} from "../agents/types";
import { type Library, Rejected, requireValue } from "../library";
import {
  isRateLimitError,
  KeyedLock,
  ProviderRateGovernor,
  parseRetryAfterMs,
  RunScheduler,
  sleepAbortable,
} from "./scheduler";
import {
  applyTextPatches,
  formatChapterArcSummaryMessage,
  formatDraftSummaryMessage,
  MAX_WHOLE_SCENE_REVISION_CHARS,
  stageOrCommitChapterArc,
  stageOrCommitDraft,
} from "./writing";

const MAX_RATE_LIMIT_RETRIES = 3;
const COMBINED_DEEP_MAX_REPORT_CHARS = 8_000;

function isQuotaOrFallbackError(error: unknown): boolean {
  if (isRateLimitError(error)) return true;
  const text = error instanceof Error ? error.message : String(error);
  return /\b(?:quota|usage limit|limit reached|insufficient_quota|unavailable|billing|credits?)\b/i.test(
    text,
  );
}

function buildWave1TeamConstraints(batch: OrchestrationBatch): string[] {
  const constraints: string[] = [];
  for (const task of batch.tasks) {
    if ((task.wave ?? 1) !== 1 || task.status !== "completed") continue;
    const label = ROLE_LABELS[task.role];
    if (task.summary) {
      constraints.push(clip(`[${label}] ${task.summary}`, 420));
    }
    for (const staged of task.stagedProposals ?? []) {
      const factStr = staged.concept.facts.map((f) => `${f.key}=${f.value}`).join("; ");
      constraints.push(
        clip(
          `[${label} canon · ${staged.concept.kind}] ${staged.concept.name}: ${staged.concept.description}${factStr ? ` (${factStr})` : ""}`,
          360,
        ),
      );
      if (constraints.length >= 20) break;
    }
    if (constraints.length >= 20) break;
  }
  for (const conflict of batch.synthesis?.conflicts ?? []) {
    if (conflict.resolvedOption) {
      constraints.push(clip(`[Author decision] ${conflict.title}: ${conflict.resolvedOption}`, 360));
    }
  }
  return constraints.slice(0, 24);
}

const ROLE_LABELS: Record<DelegatableRole, string> = {
  discover: "Story partner",
  "story-architect": "Story architect",
  worldbuild: "Worldbuilder",
  "character-forge": "Character dev",
  "reader-simulation": "Beta reader",
  "scene-writer": "Scene writer",
  "chapter-writer": "Chapter writer",
  "scene-reviser": "Scene reviser",
};

function clampTitle(prefix: string, body: string): string {
  const collapsed = body.replace(/\s+/g, " ").trim();
  const budget = Math.min(64, 140 - prefix.length);
  if (collapsed.length <= budget) return `${prefix}${collapsed}`;
  let end = budget - 1;
  const code = collapsed.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${prefix}${collapsed.slice(0, end).trimEnd()}…`;
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function clipList(items: readonly string[], maxItems: number, maxChars: number): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (out.length >= maxItems) break;
    const clipped = clip(item, maxChars);
    if (clipped) out.push(clipped);
  }
  return out;
}

function defaultBriefForRole(
  role: DelegatableRole,
  allRoles: readonly DelegatableRole[],
  goal: string,
): {
  focus: string;
  deliverable: string;
  questionsToResolve: string[];
  outOfScope: string[];
} {
  const peerLabels = allRoles.filter((item) => item !== role).map((item) => ROLE_LABELS[item]);
  const outOfScope = peerLabels.length
    ? [`Leave ${peerLabels.join(", ")} concerns to those assigned partners.`]
    : [];
  const snippet = goal.replace(/\s+/g, " ").trim().slice(0, 140);
  switch (role) {
    case "story-architect":
      return {
        focus: `Shape causal plot structure, stakes, and turning points for: ${snippet}`,
        deliverable: "Concrete structural beats, causal risks, and plot/conflict proposals only.",
        questionsToResolve: ["What irreversible turn escalates the stakes?"],
        outOfScope,
      };
    case "worldbuild":
      return {
        focus: `Develop setting rules, institutions, physical constraints, and sensory grounding for: ${snippet}`,
        deliverable: "Grounded world constraints, consequences, and setting/rule proposals only.",
        questionsToResolve: ["What rule or cost constrains characters here?"],
        outOfScope,
      };
    case "character-forge":
      return {
        focus: `Deepen character motives, contradictions, relationships, and tracked states for: ${snippet}`,
        deliverable:
          "Distinct character dynamics, emotional friction, and character/relationship proposals only.",
        questionsToResolve: ["What contradiction drives the key character's choice?"],
        outOfScope,
      };
    case "reader-simulation":
      return {
        focus: `React honestly as an unspoiled first-time reader to: ${snippet}`,
        deliverable: "Candid clarity, tension, pacing, and curiosity feedback (no canon proposals).",
        questionsToResolve: ["Where does curiosity peak or dip on the page?"],
        outOfScope: ["No story-bible spoilers or canon proposals."],
      };
    case "scene-writer":
      return {
        focus: `Draft a vivid, voice-consistent manuscript scene realizing: ${snippet}`,
        deliverable: "Complete manuscript scene draft aligned with established canon and author voice.",
        questionsToResolve: [],
        outOfScope,
      };
    case "chapter-writer":
      return {
        focus: `Draft a multi-beat chapter section realizing: ${snippet}`,
        deliverable: "Complete chapter prose with clear scene turns aligned with canon and voice.",
        questionsToResolve: [],
        outOfScope,
      };
    case "scene-reviser":
      return {
        focus: `Revise or expand the targeted manuscript scene for: ${snippet}`,
        deliverable: "Full revised scene prose preserving author voice for diff review and rollback.",
        questionsToResolve: [],
        outOfScope,
      };
    case "discover":
      return {
        focus: `Develop story angles and editorial opportunities for: ${snippet}`,
        deliverable: "Sharp editorial feedback and non-overlapping canon proposals.",
        questionsToResolve: ["Which story thread deserves focus next?"],
        outOfScope,
      };
  }
}

function formatSpecialistMessage(data: SpecialistDiscovery): string {
  const parts: string[] = [data.reply];
  if (data.concreteOptions.length > 0) {
    parts.push(`Concrete options:\n${data.concreteOptions.map((o) => `• ${o}`).join("\n")}`);
  }
  if (data.risks.length > 0) {
    parts.push(`Risks & tensions:\n${data.risks.map((r) => `• ${r}`).join("\n")}`);
  }
  if (data.crossRoleNotes.length > 0) {
    parts.push(`Handoff notes for Lead Editor:\n${data.crossRoleNotes.map((n) => `• ${n}`).join("\n")}`);
  }
  if (data.question) parts.push(data.question);
  return parts.join("\n\n");
}

function formatSynthesisMessage(input: {
  readonly summary: string;
  readonly deduplicatedCount: number;
  readonly proposedCount: number;
  readonly conflicts: readonly OrchestrationConflict[];
  readonly openDecisions: readonly string[];
}): string {
  const parts: string[] = [input.summary];
  if (input.proposedCount > 0 || input.deduplicatedCount > 0) {
    parts.push(
      `Story bible proposals: ${input.proposedCount} unique ${input.proposedCount === 1 ? "candidate" : "candidates"}${input.deduplicatedCount > 0 ? ` (${input.deduplicatedCount} duplicate/existing skipped or merged)` : ""}.`,
    );
  }
  if (input.conflicts.length > 0) {
    parts.push(
      `Conflicts for author decision:\n${input.conflicts
        .map((c) => `• ${c.title} (${c.roles.map((r) => ROLE_LABELS[r]).join(" vs. ")}): ${c.summary}`)
        .join("\n")}`,
    );
  }
  if (input.openDecisions.length > 0) {
    parts.push(`Next decisions:\n${input.openDecisions.map((d) => `• ${d}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

function isTerminalTaskStatus(status: TaskBrief["status"]): boolean {
  return (
    status === "completed" || status === "failed" || status === "cancelled" || status === "interrupted"
  );
}

function isInFlightBatchStatus(status: OrchestrationBatch["status"]): boolean {
  return (
    status === "planning" ||
    status === "awaiting-approval" ||
    status === "executing" ||
    status === "critiquing" ||
    status === "synthesizing"
  );
}

function collectStagedProposals(batch: OrchestrationBatch): StagedCanonCandidate[] {
  const all: StagedCanonCandidate[] = [];
  for (const task of batch.tasks) {
    if (task.status !== "completed" || !task.stagedProposals?.length) continue;
    all.push(...task.stagedProposals);
  }
  return all;
}

function authorGoalMessageId(book: Book, batch: OrchestrationBatch): string | null {
  if (!batch.planRunId) return null;
  return book.runs.find((r) => r.id === batch.planRunId)?.inputId ?? null;
}

/**
 * Coordinates Bookbind's multi-stage Creative Orchestration Layer:
 *   1. Lead Editor Planning -> distinct non-overlapping TaskBriefs
 *   2. Parallel Specialist Execution -> hard canon ownership, persisted staged
 *      proposals, manuscript-aware context, optional per-role model routing,
 *      queued concurrency & provider rate backoff
 *   3. Optional Deep Pressure-Test Critique pass
 *   4. Cohort-coalesced Lead Editor Synthesis -> parent-thread memo, deduplicated canon,
 *      and explicit conflict surfacing
 */
export class OrchestrationEngine {
  readonly scheduler: RunScheduler;
  private readonly governor = new ProviderRateGovernor();
  private readonly batchLock = new KeyedLock<string>();
  private closed = false;

  constructor(
    private readonly library: Library,
    private readonly provider: Provider,
    private readonly publish: (event: Notice) => void,
    maxConcurrent = 4,
  ) {
    this.scheduler = new RunScheduler(maxConcurrent);
  }

  get activeCount(): number {
    return this.scheduler.activeCount;
  }

  get pendingCount(): number {
    return this.scheduler.pendingCount;
  }

  /**
   * Starts a coordinated orchestration batch inside the caller's active SQLite transaction
   * (`Studio.dispatch`), returning the `after` hook that enqueues Stage 1 planning.
   */
  prepareStart(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.start" }>,
  ): { batchId: string; after: () => void } {
    const parent = requireValue(
      book.threads.find((t) => t.id === cmd.parentThreadId),
      "Thread not found in this project.",
    );
    if (parent.modelId !== cmd.coordinatorModelId) {
      throw new Rejected("Confirm your selected model before starting an orchestration team.");
    }
    if (
      book.runs.some(
        (r) => r.threadId === parent.id && (r.status === "running" || r.status === "queued"),
      ) ||
      book.batches?.some((b) => b.parentThreadId === parent.id && isInFlightBatchStatus(b.status))
    ) {
      throw new Rejected(
        "This thread already has an active run or team session. Wait for it to finish or cancel it first.",
      );
    }
    if (book.threads.length + cmd.roles.length > 200) {
      throw new Rejected("This book has reached the 200-thread limit.");
    }
    const targetSceneIds = cmd.targetSceneIds ?? [];
    const hasRevisingWriter = cmd.roles.some(
      (role) => role === "scene-reviser" || role === "scene-writer",
    );
    for (const sceneId of targetSceneIds) {
      const head = this.library.head(book.project.id, sceneId);
      if (hasRevisingWriter && head.doc.text.length > MAX_WHOLE_SCENE_REVISION_CHARS) {
        throw new Rejected(
          `“${head.title}” exceeds the ${MAX_WHOLE_SCENE_REVISION_CHARS.toLocaleString()}-character whole-scene revision limit. Split or fork a shorter section before revising.`,
        );
      }
    }

    const now = Date.now();
    const batchId = uuid();
    const forkAt = book.messages.length;
    if (parent.note?.text === cmd.goal) delete parent.note;

    const planRunId = uuid();
    const planInputId = uuid();
    book.messages.push({
      id: planInputId,
      threadId: parent.id,
      text: cmd.goal,
      createdAt: now,
      role: "author",
      runId: planRunId,
    });
    const planRun: Run = {
      id: planRunId,
      threadId: parent.id,
      modelId: cmd.coordinatorModelId,
      skill: "lead-editor-plan",
      inputId: planInputId,
      status: "queued",
      createdAt: now,
      error: null,
      finishedAt: null,
      batchId,
    };
    book.runs.push(planRun);

    const tasks: TaskBrief[] = cmd.roles.map((role) => {
      const childThreadId = uuid();
      const roleModelId = cmd.roleModels?.[role] ?? cmd.coordinatorModelId;
      const defaults = defaultBriefForRole(role, cmd.roles, cmd.goal);
      book.threads.push({
        id: childThreadId,
        title: clampTitle(`${ROLE_LABELS[role]} · `, cmd.goal),
        createdAt: now,
        modelId: roleModelId,
        parentId: parent.id,
        forkAt,
        delegated: { batchId, role },
      });
      return {
        taskId: uuid(),
        role,
        modelId: roleModelId,
        childThreadId,
        runId: null,
        focus: defaults.focus,
        deliverable: defaults.deliverable,
        questionsToResolve: defaults.questionsToResolve,
        ownedKinds: ownedCanonKindsFor(role, cmd.roles),
        outOfScope: defaults.outOfScope,
        targetSceneIds: [...targetSceneIds],
        status: "queued",
        deliveryState: "pending",
        summary: null,
        crossRoleNotes: [],
        stagedProposals: [],
        wave: orchestrationWaveForRole(role, cmd.roles),
        error: null,
        startedAt: null,
        finishedAt: null,
      };
    });

    const depth = cmd.depth ?? "quick";
    const batch: OrchestrationBatch = {
      id: batchId,
      parentThreadId: parent.id,
      forkAt,
      goal: cmd.goal,
      depth,
      writingMode: cmd.writingMode ?? "propose",
      coordinatorModelId: cmd.coordinatorModelId,
      ...(cmd.fallbackModelId ? { fallbackModelId: cmd.fallbackModelId } : {}),
      ...(cmd.requirePlanApproval ? { requirePlanApproval: true } : {}),
      planRunId,
      planSummary: null,
      planError: null,
      status: "planning",
      tasks,
      ...(depth === "deep"
        ? {
            critique: {
              runId: null,
              status: "pending",
              tensions: [],
              blindSpots: [],
              continuityRisks: [],
              error: null,
              finishedAt: null,
            },
          }
        : {}),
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
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    };

    book.batches ??= [];
    if (book.batches.length >= 200) book.batches = book.batches.slice(-199);
    book.batches.push(batch);

    const projectId = book.project.id;
    return {
      batchId,
      after: () => {
        this.enqueuePlanRun(projectId, batchId, planRunId);
      },
    };
  }

  /**
   * Prepares a standalone author-directed manuscript writing run (`draft.request`).
   */
  prepareDraftRequest(
    book: Book,
    cmd: Extract<Command, { type: "draft.request" }>,
  ): { runId: string; after: () => void } {
    const thread = requireValue(
      book.threads.find((t) => t.id === cmd.threadId),
      "Thread not found in this project.",
    );
    if (thread.modelId !== cmd.modelId) {
      throw new Rejected("Confirm your selected model before requesting a manuscript draft.");
    }
    if (
      book.runs.some(
        (run) => run.threadId === thread.id && (run.status === "running" || run.status === "queued"),
      ) ||
      book.batches?.some((b) => b.parentThreadId === thread.id && isInFlightBatchStatus(b.status))
    ) {
      throw new Rejected("This thread already has a run in progress.");
    }

    let sceneId: string | null = null;
    let baseId: string | null = null;
    let sceneTitle: string | null = null;
    let sceneText: string | null = null;

    if (cmd.mode !== "create-scene") {
      if (!cmd.sceneId) {
        throw new Rejected("Select a scene to revise or expand.");
      }
      const head = this.library.head(book.project.id, cmd.sceneId);
      if (cmd.baseId && head.id !== cmd.baseId) {
        throw new Rejected("This scene has changed. Save or refresh before requesting a revision.");
      }
      if (head.doc.text.length > MAX_WHOLE_SCENE_REVISION_CHARS && cmd.skill !== "scene-reviser") {
        throw new Rejected(
          `“${head.title}” exceeds the ${MAX_WHOLE_SCENE_REVISION_CHARS.toLocaleString()}-character whole-scene revision limit. Use Scene reviser for targeted span patches or split the scene.`,
        );
      }
      sceneId = head.sceneId;
      baseId = head.id;
      sceneTitle = head.title;
      sceneText = head.doc.text;
    }

    if (cmd.selectedText) {
      if (cmd.mode === "create-scene" || cmd.skill !== "scene-reviser") {
        throw new Rejected("Selection revision requires Scene reviser on an existing scene.");
      }
      if (!sceneText?.includes(cmd.selectedText)) {
        throw new Rejected(
          "The highlighted passage was not found in the current scene. Re-select it and try again.",
        );
      }
    }

    const now = Date.now();
    const runId = uuid();
    const inputId = uuid();
    if (thread.note?.text === cmd.instruction) delete thread.note;
    book.messages.push({
      id: inputId,
      threadId: thread.id,
      text: cmd.instruction,
      createdAt: now,
      role: "author",
      runId,
    });
    const run: Run = {
      id: runId,
      threadId: thread.id,
      modelId: cmd.modelId,
      skill: cmd.skill,
      inputId,
      status: "queued",
      createdAt: now,
      error: null,
      finishedAt: null,
    };
    book.runs.push(run);

    const projectId = book.project.id;
    const mode = cmd.mode;
    const writingMode = cmd.writingMode ?? "propose";
    const skill = cmd.skill;
    const selectedText = cmd.selectedText;
    const instruction = cmd.instruction;

    return {
      runId,
      after: () => {
        void this.scheduler.enqueue(runId, "author", async (signal) => {
          await this.executeStandaloneDraft({
            projectId,
            runId,
            skill,
            mode,
            writingMode,
            instruction,
            sceneId,
            baseId,
            sceneTitle,
            sceneText,
            ...(selectedText ? { selectedText } : {}),
            signal,
          });
        });
      },
    };
  }

  /**
   * Approves a paused Lead Editor plan (with optional author focus edits) and launches Wave 1.
   */
  prepareApprovePlan(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.approvePlan" }>,
  ): { id: string; after: () => void } {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    if (batch.status !== "awaiting-approval") {
      throw new Rejected("This orchestration batch is not waiting for plan approval.");
    }
    const now = Date.now();
    const editsByTask = new Map((cmd.edits ?? []).map((e) => [e.taskId, e.focus]));
    const activeTasks = batch.tasks.filter((t) => t.status !== "cancelled");
    if (activeTasks.length === 0) {
      throw new Rejected("All partner tasks in this plan were canceled.");
    }
    const firstWave = Math.min(...activeTasks.map((t) => t.wave ?? 1));
    const tasksToLaunch: Array<{ taskId: string; runId: string }> = [];

    batch.status = "executing";
    batch.updatedAt = now;
    for (const task of activeTasks) {
      const editedFocus = editsByTask.get(task.taskId);
      if (editedFocus && task.role !== "reader-simulation") {
        task.focus = clip(editedFocus, 600);
      }
      task.status = "queued";
      if ((task.wave ?? 1) === firstWave) {
        const runId = uuid();
        const inputId = uuid();
        book.messages.push({
          id: inputId,
          threadId: task.childThreadId,
          text: batch.goal,
          createdAt: now,
          role: "author",
          runId,
        });
        book.runs.push({
          id: runId,
          threadId: task.childThreadId,
          modelId: task.modelId,
          skill: task.role,
          inputId,
          status: "queued",
          createdAt: now,
          error: null,
          finishedAt: null,
          batchId: batch.id,
          taskId: task.taskId,
        });
        task.runId = runId;
        tasksToLaunch.push({ taskId: task.taskId, runId });
      } else {
        task.runId = null;
      }
    }

    const projectId = book.project.id;
    const batchId = batch.id;
    return {
      id: batchId,
      after: () => {
        for (const item of tasksToLaunch) {
          this.enqueueSpecialistRun(projectId, batchId, item.taskId, item.runId);
        }
      },
    };
  }

  /**
   * Cancels either one task inside a batch or the entire batch cohort.
   */
  prepareCancel(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.cancel" }>,
  ): { id: string; after: () => void } {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    const now = Date.now();
    const runIdsToCancel: string[] = [];

    if (cmd.taskId) {
      const task = requireValue(
        batch.tasks.find((item) => item.taskId === cmd.taskId),
        "Orchestration task not found.",
      );
      if (task.status !== "queued" && task.status !== "running") {
        throw new Rejected("This partner task has already ended.");
      }
      task.status = "cancelled";
      task.deliveryState = "disposed";
      task.finishedAt = now;
      task.error = "Canceled by the author.";
      if (task.runId) {
        const run = book.runs.find((r) => r.id === task.runId);
        if (run && (run.status === "queued" || run.status === "running")) {
          run.status = "cancelled";
          run.finishedAt = now;
        }
        runIdsToCancel.push(task.runId);
      }
      batch.updatedAt = now;
      const projectId = book.project.id;
      const batchId = batch.id;
      return {
        id: task.taskId,
        after: () => {
          for (const runId of runIdsToCancel) this.scheduler.cancel(runId);
          void this.onCohortProgress(projectId, batchId);
        },
      };
    }

    if (!isInFlightBatchStatus(batch.status)) {
      throw new Rejected("This orchestration batch has already finished.");
    }

    batch.status = "cancelled";
    batch.updatedAt = now;
    batch.finishedAt = now;
    if (batch.planRunId) {
      const run = book.runs.find((r) => r.id === batch.planRunId);
      if (run && (run.status === "queued" || run.status === "running")) {
        run.status = "cancelled";
        run.finishedAt = now;
        runIdsToCancel.push(run.id);
      }
    }
    for (const task of batch.tasks) {
      if (task.status === "queued" || task.status === "running") {
        task.status = "cancelled";
        task.deliveryState = "disposed";
        task.finishedAt = now;
      }
      if (task.runId) {
        const run = book.runs.find((r) => r.id === task.runId);
        if (run && (run.status === "queued" || run.status === "running")) {
          run.status = "cancelled";
          run.finishedAt = now;
          runIdsToCancel.push(run.id);
        }
      }
    }
    if (batch.critique && (batch.critique.status === "pending" || batch.critique.status === "running")) {
      batch.critique.status = "cancelled";
      batch.critique.finishedAt = now;
      if (batch.critique.runId) {
        const run = book.runs.find((r) => r.id === batch.critique?.runId);
        if (run && (run.status === "queued" || run.status === "running")) {
          run.status = "cancelled";
          run.finishedAt = now;
          runIdsToCancel.push(run.id);
        }
      }
    }
    if (
      batch.synthesis &&
      (batch.synthesis.status === "pending" || batch.synthesis.status === "running")
    ) {
      batch.synthesis.status = "cancelled";
      batch.synthesis.finishedAt = now;
      if (batch.synthesis.runId) {
        const run = book.runs.find((r) => r.id === batch.synthesis?.runId);
        if (run && (run.status === "queued" || run.status === "running")) {
          run.status = "cancelled";
          run.finishedAt = now;
          runIdsToCancel.push(run.id);
        }
      }
    }

    return {
      id: batch.id,
      after: () => {
        for (const runId of runIdsToCancel) this.scheduler.cancel(runId);
      },
    };
  }

  /**
   * Retries a single failed/cancelled/interrupted specialist task in a finished batch
   * and re-runs Lead Editor synthesis once the cohort settles again.
   */
  prepareRetryTask(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.retryTask" }>,
  ): { runId: string; after: () => void } {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    if (isInFlightBatchStatus(batch.status)) {
      throw new Rejected(
        "Wait for the current orchestration stage to finish (or cancel it) before retrying a branch.",
      );
    }
    const task = requireValue(
      batch.tasks.find((item) => item.taskId === cmd.taskId),
      "Orchestration task not found.",
    );
    if (task.status !== "failed" && task.status !== "cancelled" && task.status !== "interrupted") {
      throw new Rejected("Only failed, canceled, or interrupted partner tasks can be retried.");
    }

    const now = Date.now();
    const modelId = cmd.modelId ?? task.modelId;
    const childThread = requireValue(
      book.threads.find((t) => t.id === task.childThreadId),
      "Partner branch thread not found.",
    );
    childThread.modelId = modelId;

    const runId = uuid();
    const inputId = uuid();
    // Preserve verbatim author goal on child input message; Lead Editor focus lives on TaskBrief.
    book.messages.push({
      id: inputId,
      threadId: childThread.id,
      text: batch.goal,
      createdAt: now,
      role: "author",
      runId,
    });
    book.runs.push({
      id: runId,
      threadId: childThread.id,
      modelId,
      skill: task.role,
      inputId,
      status: "queued",
      createdAt: now,
      error: null,
      finishedAt: null,
      batchId: batch.id,
      taskId: task.taskId,
    });

    task.modelId = modelId;
    task.runId = runId;
    task.status = "queued";
    task.deliveryState = "pending";
    task.stagedProposals = [];
    task.error = null;
    task.startedAt = null;
    task.finishedAt = null;

    batch.status = "executing";
    batch.finishedAt = null;
    batch.updatedAt = now;
    if (batch.critique && batch.critique.status !== "completed") {
      batch.critique.status = "pending";
      batch.critique.error = null;
      batch.critique.finishedAt = null;
    }
    if (batch.synthesis) {
      batch.synthesis.status = "pending";
      batch.synthesis.error = null;
      batch.synthesis.finishedAt = null;
    }

    const projectId = book.project.id;
    const batchId = batch.id;
    const taskId = task.taskId;
    return {
      runId,
      after: () => {
        this.enqueueSpecialistRun(projectId, batchId, taskId, runId);
      },
    };
  }

  /**
   * Resumes critique/synthesis on a finished/interrupted batch that already has at
   * least one completed partner branch, reusing persisted `task.stagedProposals`.
   */
  prepareRetrySynthesis(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.retrySynthesis" }>,
  ): { id: string; after: () => void } {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    if (isInFlightBatchStatus(batch.status)) {
      throw new Rejected("This orchestration batch is already in progress.");
    }
    if (!batch.tasks.some((task) => task.status === "completed")) {
      throw new Rejected("At least one partner branch must complete before running synthesis.");
    }
    if (batch.synthesis?.status === "completed") {
      throw new Rejected("Lead Editor synthesis has already completed for this batch.");
    }

    const now = Date.now();
    batch.status = "executing";
    batch.finishedAt = null;
    batch.updatedAt = now;
    if (batch.critique && batch.critique.status !== "completed") {
      batch.critique.status = "pending";
      batch.critique.error = null;
      batch.critique.finishedAt = null;
    }
    if (batch.synthesis) {
      batch.synthesis.status = "pending";
      batch.synthesis.error = null;
      batch.synthesis.finishedAt = null;
    }

    const projectId = book.project.id;
    const batchId = batch.id;
    return {
      id: batchId,
      after: () => {
        void this.onCohortProgress(projectId, batchId);
      },
    };
  }

  /**
   * Records the author's 1-click decision on a surfaced Lead Editor conflict.
   */
  resolveConflict(book: Book, cmd: Extract<Command, { type: "orchestration.resolveConflict" }>): string {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    const conflict = requireValue(
      batch.synthesis?.conflicts.find((item) => item.id === cmd.conflictId),
      "Conflict item not found in this batch.",
    );
    conflict.resolvedOption = cmd.option;
    batch.updatedAt = Date.now();
    return conflict.id;
  }

  /**
   * Re-drafts or revises the batch's scene incorporating all resolved author
   * conflict decisions plus Wave 1 specialist constraints.
   */
  prepareRedraft(
    book: Book,
    cmd: Extract<Command, { type: "orchestration.redraft" }>,
  ): { runId: string; after: () => void } {
    const batch = requireValue(
      book.batches?.find((item) => item.id === cmd.batchId),
      "Orchestration batch not found.",
    );
    if (isInFlightBatchStatus(batch.status)) {
      throw new Rejected("Wait for the active orchestration batch to finish before re-drafting.");
    }
    const parent = requireValue(
      book.threads.find((t) => t.id === batch.parentThreadId),
      "Parent thread not found.",
    );
    if (
      book.runs.some(
        (run) => run.threadId === parent.id && (run.status === "running" || run.status === "queued"),
      )
    ) {
      throw new Rejected("This thread already has a run in progress.");
    }

    const resolvedDecisions = (batch.synthesis?.conflicts ?? [])
      .filter((c) => Boolean(c.resolvedOption))
      .map((c) => `${c.title}: ${c.resolvedOption}`);
    if (resolvedDecisions.length === 0) {
      throw new Rejected("Select at least one conflict option before re-drafting with decisions.");
    }

    const writerTask = batch.tasks.find((t) => isWritingRole(t.role));
    const modelId = cmd.modelId ?? writerTask?.modelId ?? batch.coordinatorModelId;
    const writingMode = cmd.writingMode ?? batch.writingMode ?? "propose";
    const targetSceneId =
      batch.tasks.find((t) => t.targetSceneIds.length > 0)?.targetSceneIds[0] ?? null;

    let sceneId: string | null = null;
    let baseId: string | null = null;
    let sceneTitle: string | null = null;
    let sceneText: string | null = null;
    if (targetSceneId) {
      const head = this.library.head(book.project.id, targetSceneId);
      sceneId = head.sceneId;
      baseId = head.id;
      sceneTitle = head.title;
      sceneText = head.doc.text;
    }

    const skill: WritingSkill = sceneId ? "scene-reviser" : "scene-writer";
    const mode: DraftProposalMode = sceneId ? "revise-scene" : "create-scene";
    const instruction = [
      `Re-draft honoring the author's resolved editorial decisions for: ${batch.goal}`,
      "Resolved decisions (must be strictly reflected in the prose):",
      ...resolvedDecisions.map((line) => `- ${line}`),
    ].join("\n");
    const teamConstraints = buildWave1TeamConstraints(batch);

    const now = Date.now();
    const runId = uuid();
    const inputId = uuid();
    book.messages.push({
      id: inputId,
      threadId: parent.id,
      text: instruction,
      createdAt: now,
      role: "author",
      runId,
    });
    book.runs.push({
      id: runId,
      threadId: parent.id,
      modelId,
      skill,
      inputId,
      status: "queued",
      createdAt: now,
      error: null,
      finishedAt: null,
      batchId: batch.id,
    });

    const projectId = book.project.id;
    return {
      runId,
      after: () => {
        void this.scheduler.enqueue(runId, "author", async (signal) => {
          await this.executeStandaloneDraft({
            projectId,
            runId,
            skill,
            mode,
            writingMode,
            instruction,
            sceneId,
            baseId,
            sceneTitle,
            sceneText,
            batchId: batch.id,
            teamConstraints,
            signal,
          });
        });
      },
    };
  }

  cancelRun(runId: string): boolean {
    return this.scheduler.cancel(runId);
  }

  /**
   * Keeps batch state coherent when a caller cancels an individual run via `run.cancel`
   * rather than `orchestration.cancel`.
   */
  syncCancelledRun(book: Book, run: Run, now: number): (() => void) | undefined {
    if (!run.batchId) return undefined;
    const batch = book.batches?.find((item) => item.id === run.batchId);
    if (!batch) return undefined;
    const projectId = book.project.id;
    const batchId = batch.id;

    if (batch.planRunId === run.id && batch.status === "planning") {
      batch.status = "cancelled";
      batch.updatedAt = now;
      batch.finishedAt = now;
      for (const task of batch.tasks) {
        if (task.status === "queued" || task.status === "running") {
          task.status = "cancelled";
          task.deliveryState = "disposed";
          task.finishedAt = now;
        }
      }
      if (
        batch.synthesis &&
        (batch.synthesis.status === "pending" || batch.synthesis.status === "running")
      ) {
        batch.synthesis.status = "cancelled";
        batch.synthesis.finishedAt = now;
      }
      return undefined;
    }

    if (run.taskId) {
      const task = batch.tasks.find((item) => item.taskId === run.taskId);
      if (task && (task.status === "queued" || task.status === "running")) {
        task.status = "cancelled";
        task.deliveryState = "disposed";
        task.error = "Canceled by the author.";
        task.finishedAt = now;
        batch.updatedAt = now;
      }
      return () => {
        void this.onCohortProgress(projectId, batchId);
      };
    }

    if (batch.critique?.runId === run.id && batch.critique.status === "running") {
      batch.critique.status = "cancelled";
      batch.critique.finishedAt = now;
      batch.updatedAt = now;
      return () => {
        this.startSynthesisStage(projectId, batchId);
      };
    }

    if (batch.synthesis?.runId === run.id && batch.synthesis.status === "running") {
      batch.synthesis.status = "cancelled";
      batch.synthesis.finishedAt = now;
      batch.status = batch.tasks.some((t) => t.status === "completed") ? "partial" : "cancelled";
      batch.updatedAt = now;
      batch.finishedAt = now;
    }
    return undefined;
  }

  async idle(): Promise<void> {
    await this.scheduler.idle();
  }

  close(): void {
    this.closed = true;
    this.scheduler.close();
  }

  // ---------------------------------------------------------------------------
  // Internal execution stages
  // ---------------------------------------------------------------------------

  private async resolveModel(modelId: string, signal: AbortSignal): Promise<Model> {
    signal.throwIfAborted();
    const cancelled = Promise.withResolvers<never>();
    const stopWaiting = addAbortListener(signal, () => cancelled.reject(signal.reason));
    const catalog = await Promise.race([this.provider.catalog(), cancelled.promise]).finally(() =>
      stopWaiting[Symbol.dispose](),
    );
    return requireValue(
      catalog.models.find((m) => m.id === modelId),
      "This model is unavailable. Select another model to retry.",
    );
  }

  private async generateWithBackoff(
    model: Model,
    job: Job,
    stop: AbortSignal,
    progress: (stage: string, preview?: string) => void,
  ): Promise<unknown> {
    const providerKey = model.provider;
    const prompt = instructions(job);
    for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
      await this.governor.waitTurn(providerKey, stop);
      // Apply the 120s generation deadline per attempt AFTER backoff wait so
      // rate-limit sleeps never consume the provider's execution budget.
      const attemptSignal = AbortSignal.any([stop, AbortSignal.timeout(120_000)]);
      try {
        const result = await this.provider.generate(model, job, prompt, attemptSignal, progress);
        this.governor.recordSuccess(providerKey);
        return result;
      } catch (error) {
        if (stop.aborted || !isRateLimitError(error)) throw error;
        const retryAfterMs = parseRetryAfterMs(error);
        this.governor.recordRateLimit(providerKey, retryAfterMs);
        if (attempt === MAX_RATE_LIMIT_RETRIES) {
          throw new Rejected(
            `Rate limited by ${providerKey} after ${MAX_RATE_LIMIT_RETRIES} retries. Try again shortly or switch models.`,
          );
        }
        const wait = this.governor.delayMs(providerKey);
        progress(`Rate limited by ${providerKey}; retrying shortly (attempt ${attempt + 2})…`);
        await sleepAbortable(wait, stop);
      }
    }
    throw new Rejected(`Rate limited by ${providerKey}.`);
  }

  /**
   * Atomically transitions a queued run to `running` ONLY if it still matches
   * the expected batch stage and task ownership; otherwise cancels the stale
   * queued run in the same write so a parent thread can never be locked.
   */
  private markRunRunning(
    projectId: string,
    runId: string,
    guard?: (book: Book, run: Run) => boolean,
  ): { book: Book; run: Run } | null {
    if (this.closed) return null;
    let found: { book: Book; run: Run } | null = null;
    this.library.write(uuid(), "run.started", { projectId, runId }, () => {
      const book = this.library.get(projectId);
      const run = book.runs.find(
        (r) => r.id === runId && (r.status === "queued" || r.status === "running"),
      );
      if (!run) return { projectId, id: runId };
      const now = Date.now();
      if (guard && !guard(book, run)) {
        run.status = "cancelled";
        run.finishedAt = now;
        book.project.updatedAt = now;
        this.library.save(book);
        return { projectId, id: runId };
      }
      run.status = "running";
      if (run.batchId && run.taskId) {
        const batch = book.batches?.find((b) => b.id === run.batchId);
        const task = batch?.tasks.find((t) => t.taskId === run.taskId);
        if (task && task.status === "queued") {
          task.status = "running";
          task.startedAt = now;
        }
        if (batch) batch.updatedAt = now;
      }
      book.project.updatedAt = now;
      this.library.save(book);
      found = { book: structuredClone(book), run: structuredClone(run) };
      return { projectId, id: runId };
    });
    return found;
  }

  private enqueuePlanRun(projectId: string, batchId: string, planRunId: string): void {
    void this.scheduler.enqueue(planRunId, "author", async (stop) => {
      await this.executePlanStage(projectId, batchId, planRunId, stop);
    });
  }

  private async executePlanStage(
    projectId: string,
    batchId: string,
    planRunId: string,
    stop: AbortSignal,
  ): Promise<void> {
    const progress = (stage: string) => {
      if (!stop.aborted && !this.closed) {
        this.publish({ type: "progress", projectId, runId: planRunId, stage });
      }
    };
    const started = this.markRunRunning(projectId, planRunId, (book) => {
      const b = book.batches?.find((item) => item.id === batchId);
      return b?.status === "planning" && b.planRunId === planRunId;
    });
    if (!started) return;

    const batch = started.book.batches?.find((b) => b.id === batchId);
    if (!batch) return;

    try {
      progress("Lead Editor decomposing goal into non-overlapping briefs");
      const model = await this.resolveModel(batch.coordinatorModelId, stop);
      const scenes = this.library.heads(projectId);
      const job: Job = {
        book: started.book,
        scenes,
        run: started.run,
        task: {
          skill: "lead-editor-plan",
          goal: batch.goal,
          depth: batch.depth,
          roles: batch.tasks.map((t) => t.role),
          targetSceneIds: batch.tasks[0]?.targetSceneIds ?? [],
        },
      };
      const raw = await this.generateWithBackoff(model, job, stop, progress);
      stop.throwIfAborted();
      const plan = skills["lead-editor-plan"].output.parse(raw);

      const tasksToLaunch: Array<{ taskId: string; runId: string }> = [];
      this.library.write(uuid(), "orchestration.planned", { projectId, batchId }, () => {
        const book = this.library.get(projectId);
        const liveBatch = book.batches?.find((b) => b.id === batchId);
        const liveRun = book.runs.find((r) => r.id === planRunId && r.status === "running");
        if (
          !liveBatch ||
          !liveRun ||
          liveBatch.status !== "planning" ||
          liveBatch.planRunId !== planRunId
        ) {
          return { projectId, id: batchId };
        }
        const now = Date.now();
        liveRun.status = "completed";
        liveRun.finishedAt = now;
        liveBatch.planSummary = clip(plan.planSummary, 1000);
        liveBatch.planError = null;
        liveBatch.updatedAt = now;

        const assignmentByRole = new Map(plan.assignments.map((item) => [item.role, item]));
        const firstWave = Math.min(...liveBatch.tasks.map((t) => t.wave ?? 1));
        const waitForApproval = liveBatch.requirePlanApproval === true;
        liveBatch.status = waitForApproval ? "awaiting-approval" : "executing";

        for (const task of liveBatch.tasks) {
          const assigned = assignmentByRole.get(task.role);
          // Spoiler isolation: NEVER overwrite Beta Reader's brief with text authored by
          // the Lead Editor (which had access to the full story bible).
          if (assigned && task.role !== "reader-simulation") {
            task.focus = clip(assigned.focus, 600);
            task.deliverable = clip(assigned.deliverable, 600);
            task.questionsToResolve = clipList(assigned.questionsToResolve, 5, 300);
            task.outOfScope = clipList(assigned.outOfScope, 6, 240);
          }
          task.status = "queued";
          if (!waitForApproval && (task.wave ?? 1) === firstWave) {
            const runId = uuid();
            const inputId = uuid();
            book.messages.push({
              id: inputId,
              threadId: task.childThreadId,
              text: liveBatch.goal,
              createdAt: now,
              role: "author",
              runId,
            });
            book.runs.push({
              id: runId,
              threadId: task.childThreadId,
              modelId: task.modelId,
              skill: task.role,
              inputId,
              status: "queued",
              createdAt: now,
              error: null,
              finishedAt: null,
              batchId: liveBatch.id,
              taskId: task.taskId,
            });
            task.runId = runId;
            tasksToLaunch.push({ taskId: task.taskId, runId });
          } else {
            // Later-wave tasks (or plans awaiting author approval) wait until unlocked.
            task.runId = null;
          }
        }

        book.project.updatedAt = now;
        this.library.save(book);
        return { projectId, id: batchId };
      });

      for (const item of tasksToLaunch) {
        this.enqueueSpecialistRun(projectId, batchId, item.taskId, item.runId);
      }
    } catch (error) {
      if (this.closed || stop.aborted) return;
      const message =
        error instanceof Rejected
          ? error.message
          : error instanceof Error && error.name === "TimeoutError"
            ? "Lead Editor planning timed out. Your goal is saved."
            : "Lead Editor could not create a team plan. Try another model or retry.";
      this.library.write(uuid(), "orchestration.failed", { projectId, batchId }, () => {
        const book = this.library.get(projectId);
        const liveBatch = book.batches?.find((b) => b.id === batchId);
        const liveRun = book.runs.find((r) => r.id === planRunId && r.status === "running");
        const now = Date.now();
        if (liveRun) {
          liveRun.status = "failed";
          liveRun.error = message;
          liveRun.finishedAt = now;
        }
        if (liveBatch?.status === "planning" && liveBatch.planRunId === planRunId) {
          liveBatch.status = "failed";
          liveBatch.planError = message;
          liveBatch.updatedAt = now;
          liveBatch.finishedAt = now;
          for (const task of liveBatch.tasks) {
            if (task.status === "queued") {
              task.status = "cancelled";
              task.deliveryState = "disposed";
              task.error = message;
              task.finishedAt = now;
            }
          }
          if (liveBatch.synthesis) {
            liveBatch.synthesis.status = "failed";
            liveBatch.synthesis.error = message;
            liveBatch.synthesis.finishedAt = now;
          }
        }
        book.project.updatedAt = now;
        this.library.save(book);
        return { projectId, id: batchId };
      });
    }
  }

  private enqueueSpecialistRun(projectId: string, batchId: string, taskId: string, runId: string): void {
    void this.scheduler.enqueue(runId, "task", async (stop) => {
      await this.executeSpecialistStage(projectId, batchId, taskId, runId, stop);
    });
  }

  private async executeSpecialistStage(
    projectId: string,
    batchId: string,
    taskId: string,
    runId: string,
    stop: AbortSignal,
  ): Promise<void> {
    const progress = (stage: string, preview?: string) => {
      if (!stop.aborted && !this.closed) {
        this.publish({
          type: "progress",
          projectId,
          runId,
          stage,
          ...(preview ? { preview: preview.slice(0, 1200) } : {}),
        });
      }
    };
    const started = this.markRunRunning(projectId, runId, (book) => {
      const b = book.batches?.find((item) => item.id === batchId);
      const t = b?.tasks.find((item) => item.taskId === taskId);
      return b?.status === "executing" && t?.runId === runId && t.status === "queued";
    });
    if (!started) return;

    const batch = started.book.batches?.find((b) => b.id === batchId);
    const task = batch?.tasks.find((t) => t.taskId === taskId);
    if (!batch || !task) return;

    const taskStartedAt = Date.now();
    let effectiveModelId = task.modelId;
    let fallbackFromModelId: string | undefined;

    try {
      progress(`${ROLE_LABELS[task.role]} analyzing story context`);
      const scenes = this.library.heads(projectId);
      const crossModelContext = task.modelId !== batch.coordinatorModelId;
      const briefContext = {
        focus: task.focus,
        deliverable: task.deliverable,
        questionsToResolve: task.questionsToResolve,
        ownedKinds: task.ownedKinds,
        outOfScope: task.outOfScope,
        targetSceneIds: task.targetSceneIds,
        crossModelContext,
      };

      let job: Job;
      let targetSceneId: string | null = null;
      let targetBaseId: string | null = null;
      let writingDraftMode: DraftProposalMode = "create-scene";
      let patchMode = false;

      if (isWritingRole(task.role)) {
        const primaryTargetId = task.targetSceneIds[0] ?? null;
        let sceneTitle: string | null = null;
        let sceneText: string | null = null;
        if (primaryTargetId) {
          const head = scenes.find((s) => s.sceneId === primaryTargetId);
          if (head) {
            if (head.doc.text.length > MAX_WHOLE_SCENE_REVISION_CHARS) {
              if (task.role === "scene-reviser") {
                patchMode = true;
              } else {
                throw new Rejected(
                  `“${head.title}” exceeds the ${MAX_WHOLE_SCENE_REVISION_CHARS.toLocaleString()}-character whole-scene revision limit. Use Scene reviser for targeted span patches.`,
                );
              }
            }
            targetSceneId = head.sceneId;
            targetBaseId = head.id;
            sceneTitle = head.title;
            sceneText = head.doc.text;
          }
        }
        writingDraftMode =
          task.role === "scene-reviser" && targetSceneId
            ? "revise-scene"
            : targetSceneId && task.role === "scene-writer"
              ? "expand-scene"
              : "create-scene";
        const teamConstraints = buildWave1TeamConstraints(batch);
        job = {
          book: started.book,
          scenes,
          run: started.run,
          task:
            task.role === "scene-reviser"
              ? {
                  skill: "scene-reviser",
                  mode: writingDraftMode,
                  instruction: `${task.focus}\n\nAuthor goal: ${batch.goal}`,
                  sceneId: targetSceneId,
                  baseId: targetBaseId,
                  sceneTitle,
                  sceneText,
                  brief: briefContext,
                  ...(teamConstraints.length > 0 ? { teamConstraints } : {}),
                  ...(patchMode ? { patchMode: true } : {}),
                }
              : {
                  skill: task.role,
                  mode: writingDraftMode,
                  instruction: `${task.focus}\n\nAuthor goal: ${batch.goal}`,
                  sceneId: targetSceneId,
                  baseId: targetBaseId,
                  sceneTitle,
                  sceneText,
                  brief: briefContext,
                  ...(teamConstraints.length > 0 ? { teamConstraints } : {}),
                },
        };
      } else if (task.role === "reader-simulation") {
        // Wave 3 Beta Reader: if a writer drafted a scene in Wave 2, evaluate ONLY
        // that freshly drafted prose (strictly spoiler-isolated: no Story Bible or other scenes).
        const wave2Draft = (started.book.draftProposals ?? [])
          .filter((d) => d.batchId === batch.id)
          .at(-1);
        job = {
          book: started.book,
          scenes,
          run: started.run,
          task: {
            skill: "reader-simulation",
            text: batch.goal,
            brief: briefContext,
            ...(wave2Draft
              ? {
                  draftPassage: {
                    title: wave2Draft.proposedTitle,
                    text: wave2Draft.proposedDoc.text,
                  },
                }
              : {}),
          },
        };
      } else {
        job = {
          book: started.book,
          scenes,
          run: started.run,
          task: {
            skill: task.role,
            text: batch.goal,
            brief: briefContext,
          },
        };
      }

      let raw: unknown;
      try {
        const primaryModel = await this.resolveModel(task.modelId, stop);
        raw = await this.generateWithBackoff(primaryModel, job, stop, progress);
      } catch (primaryError) {
        const fallbackId = batch.fallbackModelId ?? null;
        if (
          !stop.aborted &&
          fallbackId &&
          fallbackId !== task.modelId &&
          isQuotaOrFallbackError(primaryError)
        ) {
          progress(`Primary model hit quota/limit; falling back to ${fallbackId}`);
          const fallbackModel = await this.resolveModel(fallbackId, stop);
          fallbackFromModelId = task.modelId;
          effectiveModelId = fallbackModel.id;
          raw = await this.generateWithBackoff(fallbackModel, job, stop, progress);
        } else {
          throw primaryError;
        }
      }
      stop.throwIfAborted();
      const durationMs = Math.max(0, Date.now() - taskStartedAt);

      if (isWritingRole(task.role)) {
        const parsedArc =
          task.role === "chapter-writer" && writingDraftMode === "create-scene"
            ? chapterArcOutput.safeParse(raw)
            : null;
        if (parsedArc?.success) {
          const arc = parsedArc.data;
          this.library.write(uuid(), "run.completed", { projectId, runId }, () => {
            const book = this.library.get(projectId);
            const liveRun = book.runs.find((r) => r.id === runId && r.status === "running");
            const liveBatch = book.batches?.find((b) => b.id === batchId);
            const liveTask = liveBatch?.tasks.find((t) => t.taskId === taskId);
            if (!liveRun || liveBatch?.status !== "executing" || liveTask?.runId !== runId) {
              return { projectId, id: runId };
            }

            if (fallbackFromModelId) {
              liveRun.modelId = effectiveModelId;
              liveTask.modelId = effectiveModelId;
              liveTask.fallbackFromModelId = fallbackFromModelId;
            }
            const stagedArc = stageOrCommitChapterArc(this.library, book, {
              run: liveRun,
              writingMode: liveBatch.writingMode,
              batchId: liveBatch.id,
              output: arc,
            });
            const messageText = formatChapterArcSummaryMessage(
              arc.chapterTitle,
              stagedArc,
              arc.rationale,
              arc.suggestedCanonNotes,
            );
            const now = Date.now();
            book.messages.push({
              id: uuid(),
              threadId: liveRun.threadId,
              text: clip(messageText, 32_000),
              role: "agent",
              createdAt: now,
              runId: liveRun.id,
            });
            liveRun.status = "completed";
            liveRun.finishedAt = now;
            liveTask.status = "completed";
            liveTask.durationMs = durationMs;
            liveTask.summary = clip(
              `${arc.chapterTitle} (${stagedArc.length} scenes): ${arc.rationale}`,
              1600,
            );
            liveTask.crossRoleNotes = clipList(arc.suggestedCanonNotes, 8, 400);
            liveTask.stagedProposals = [];
            liveTask.finishedAt = now;
            liveBatch.updatedAt = now;
            book.project.updatedAt = now;
            this.library.save(book);
            return { projectId, id: runId };
          });
        } else {
          const parsedDraft = patchMode
            ? (() => {
                const patched = manuscriptPatchOutput.parse(raw);
                const baseHead = targetSceneId ? this.library.head(projectId, targetSceneId) : null;
                if (!baseHead) {
                  throw new Rejected("Target scene not found for targeted patch revision.");
                }
                const applied = applyTextPatches(baseHead.doc, patched.patches);
                return {
                  output: {
                    title: patched.title,
                    text: applied.doc.text,
                    rationale: patched.rationale,
                    beatSummary: patched.beatSummary,
                    suggestedCanonNotes: patched.suggestedCanonNotes,
                  },
                  precomputedDoc: applied,
                };
              })()
            : { output: skills[task.role].output.parse(raw), precomputedDoc: undefined };
          const parsed = parsedDraft.output;
          this.library.write(uuid(), "run.completed", { projectId, runId }, () => {
            const book = this.library.get(projectId);
            const liveRun = book.runs.find((r) => r.id === runId && r.status === "running");
            const liveBatch = book.batches?.find((b) => b.id === batchId);
            const liveTask = liveBatch?.tasks.find((t) => t.taskId === taskId);
            if (!liveRun || liveBatch?.status !== "executing" || liveTask?.runId !== runId) {
              return { projectId, id: runId };
            }

            if (fallbackFromModelId) {
              liveRun.modelId = effectiveModelId;
              liveTask.modelId = effectiveModelId;
              liveTask.fallbackFromModelId = fallbackFromModelId;
            }
            const proposal = stageOrCommitDraft(this.library, book, {
              run: liveRun,
              skill: task.role as WritingSkill,
              mode: writingDraftMode,
              sceneId: targetSceneId,
              baseRevisionId: targetBaseId,
              writingMode: liveBatch.writingMode,
              batchId: liveBatch.id,
              output: parsed,
              ...(parsedDraft.precomputedDoc ? { precomputedDoc: parsedDraft.precomputedDoc } : {}),
            });
            const messageText = formatDraftSummaryMessage(proposal, parsed.suggestedCanonNotes);
            const now = Date.now();
            book.messages.push({
              id: uuid(),
              threadId: liveRun.threadId,
              text: messageText,
              role: "agent",
              createdAt: now,
              runId: liveRun.id,
            });
            liveRun.status = "completed";
            liveRun.finishedAt = now;
            liveTask.status = "completed";
            liveTask.durationMs = durationMs;
            liveTask.summary = clip(
              `${proposal.proposedTitle}: ${parsed.beatSummary || parsed.rationale}`,
              1600,
            );
            liveTask.crossRoleNotes = clipList(parsed.suggestedCanonNotes, 8, 400);
            liveTask.stagedProposals = [];
            liveTask.finishedAt = now;
            liveBatch.updatedAt = now;
            book.project.updatedAt = now;
            this.library.save(book);
            return { projectId, id: runId };
          });
        }
      } else {
        const parsedRich = specialistDiscovery.safeParse(raw);
        const parsed: SpecialistDiscovery = parsedRich.success
          ? parsedRich.data
          : {
              ...discovery.parse(raw),
              concreteOptions: [],
              risks: [],
              crossRoleNotes: [],
            };

        const ownedSet = new Set(task.ownedKinds);
        const goalSourceId = authorGoalMessageId(started.book, batch) ?? started.run.inputId;
        const ownedProposals: StagedCanonCandidate[] = [];
        const overflowNotes: string[] = clipList(parsed.crossRoleNotes, 8, 400);
        for (const concept of parsed.proposals) {
          if (task.role === "reader-simulation" || !ownedSet.has(concept.kind)) {
            if (overflowNotes.length < 8) {
              overflowNotes.push(
                clip(
                  `Suggested ${concept.kind} “${concept.name}” (outside ${ROLE_LABELS[task.role]} ownership): ${concept.description}`,
                  400,
                ),
              );
            }
            continue;
          }
          const quote = batch.goal.includes(concept.quote) ? concept.quote : "";
          if (ownedProposals.length < 8) {
            ownedProposals.push({
              role: task.role,
              sourceId: goalSourceId,
              concept: { ...concept, quote },
            });
          }
        }

        // Persist stagedProposals atomically inside the run.completed SQLite transaction!
        this.library.write(uuid(), "run.completed", { projectId, runId }, () => {
          const book = this.library.get(projectId);
          const liveRun = book.runs.find((r) => r.id === runId && r.status === "running");
          const liveBatch = book.batches?.find((b) => b.id === batchId);
          const liveTask = liveBatch?.tasks.find((t) => t.taskId === taskId);
          if (!liveRun || liveBatch?.status !== "executing" || liveTask?.runId !== runId) {
            return { projectId, id: runId };
          }

          if (fallbackFromModelId) {
            liveRun.modelId = effectiveModelId;
            liveTask.modelId = effectiveModelId;
            liveTask.fallbackFromModelId = fallbackFromModelId;
          }
          const now = Date.now();
          book.messages.push({
            id: uuid(),
            threadId: liveRun.threadId,
            text: clip(
              formatSpecialistMessage({ ...parsed, crossRoleNotes: overflowNotes.slice(0, 6) }),
              32_000,
            ),
            role: "agent",
            createdAt: now,
            runId: liveRun.id,
          });
          liveRun.status = "completed";
          liveRun.finishedAt = now;
          liveTask.status = "completed";
          liveTask.durationMs = durationMs;
          liveTask.summary = clip(parsed.reply, 1600);
          liveTask.crossRoleNotes = clipList(overflowNotes, 8, 400);
          liveTask.stagedProposals = ownedProposals;
          liveTask.finishedAt = now;
          liveBatch.updatedAt = now;
          book.project.updatedAt = now;
          this.library.save(book);
          return { projectId, id: runId };
        });
      }
    } catch (error) {
      if (this.closed || stop.aborted) return;
      const message =
        error instanceof Rejected
          ? error.message
          : error instanceof Error && error.name === "TimeoutError"
            ? "This partner run timed out. You can retry this branch."
            : "This partner did not return a valid response. Retry this branch or switch models.";
      this.library.write(uuid(), "run.failed", { projectId, runId }, () => {
        const book = this.library.get(projectId);
        const liveRun = book.runs.find((r) => r.id === runId && r.status === "running");
        const liveBatch = book.batches?.find((b) => b.id === batchId);
        const liveTask = liveBatch?.tasks.find((t) => t.taskId === taskId);
        const now = Date.now();
        if (liveRun) {
          liveRun.status = "failed";
          liveRun.error = message;
          liveRun.finishedAt = now;
        }
        if (
          liveBatch?.status === "executing" &&
          liveTask?.runId === runId &&
          (liveTask.status === "running" || liveTask.status === "queued")
        ) {
          liveTask.status = "failed";
          liveTask.error = message;
          liveTask.finishedAt = now;
          liveBatch.updatedAt = now;
        }
        book.project.updatedAt = now;
        this.library.save(book);
        return { projectId, id: runId };
      });
    }

    await this.onCohortProgress(projectId, batchId);
  }

  /**
   * Cohort completion coordinator (adapted from t3code's DelegatedCompletionCohort):
   * Waits until all specialist tasks in the batch reach a terminal state, then runs
   * Stage 3 (Deep Critique, if enabled) and Stage 4 (Lead Editor Synthesis) exactly once.
   */
  private async onCohortProgress(projectId: string, batchId: string): Promise<void> {
    if (this.closed) return;
    await this.batchLock.run(batchId, async () => {
      if (this.closed) return;
      const book = this.library.get(projectId);
      const batch = book.batches?.find((b) => b.id === batchId);
      if (batch?.status !== "executing") return;

      // Wave-based DAG progression: if later-wave tasks (Wave 2 writers / Wave 3 Beta Reader)
      // are waiting with runId === null, launch the next wave once all prior-wave tasks finish.
      const waitingTasks = batch.tasks.filter((task) => task.status === "queued" && task.runId === null);
      if (waitingTasks.length > 0) {
        const nextWave = Math.min(...waitingTasks.map((t) => t.wave ?? 1));
        const priorDone = batch.tasks
          .filter((t) => (t.wave ?? 1) < nextWave)
          .every((t) => isTerminalTaskStatus(t.status));
        if (!priorDone) return;

        const toLaunch: Array<{ taskId: string; runId: string }> = [];
        this.library.write(uuid(), "orchestration.wave", { projectId, batchId, wave: nextWave }, () => {
          const live = this.library.get(projectId);
          const liveBatch = live.batches?.find((b) => b.id === batchId);
          if (liveBatch?.status !== "executing") return { projectId, id: batchId };
          const now = Date.now();
          for (const task of liveBatch.tasks) {
            if ((task.wave ?? 1) !== nextWave || task.status !== "queued" || task.runId !== null) {
              continue;
            }
            const runId = uuid();
            const inputId = uuid();
            live.messages.push({
              id: inputId,
              threadId: task.childThreadId,
              text: liveBatch.goal,
              createdAt: now,
              role: "author",
              runId,
            });
            live.runs.push({
              id: runId,
              threadId: task.childThreadId,
              modelId: task.modelId,
              skill: task.role,
              inputId,
              status: "queued",
              createdAt: now,
              error: null,
              finishedAt: null,
              batchId: liveBatch.id,
              taskId: task.taskId,
            });
            task.runId = runId;
            toLaunch.push({ taskId: task.taskId, runId });
          }
          liveBatch.updatedAt = now;
          live.project.updatedAt = now;
          this.library.save(live);
          return { projectId, id: batchId };
        });
        for (const item of toLaunch) {
          this.enqueueSpecialistRun(projectId, batchId, item.taskId, item.runId);
        }
        return;
      }

      if (!batch.tasks.every((task) => isTerminalTaskStatus(task.status))) return;

      const completedTasks = batch.tasks.filter((task) => task.status === "completed");
      if (completedTasks.length === 0) {
        this.library.write(uuid(), "orchestration.finished", { projectId, batchId }, () => {
          const live = this.library.get(projectId);
          const liveBatch = live.batches?.find((b) => b.id === batchId);
          if (liveBatch?.status !== "executing") return { projectId, id: batchId };
          const now = Date.now();
          const allCancelled = liveBatch.tasks.every((t) => t.status === "cancelled");
          liveBatch.status = allCancelled ? "cancelled" : "failed";
          liveBatch.updatedAt = now;
          liveBatch.finishedAt = now;
          if (liveBatch.critique && liveBatch.critique.status === "pending") {
            liveBatch.critique.status = "skipped";
            liveBatch.critique.finishedAt = now;
          }
          if (liveBatch.synthesis) {
            liveBatch.synthesis.status = allCancelled ? "cancelled" : "failed";
            liveBatch.synthesis.error = allCancelled
              ? "All partner branches were canceled."
              : "No partner branch completed.";
            liveBatch.synthesis.finishedAt = now;
          }
          live.project.updatedAt = now;
          this.library.save(live);
          return { projectId, id: batchId };
        });
        return;
      }

      if (batch.depth === "deep" && batch.critique && batch.critique.status === "pending") {
        // Fast combined Deep pass: when reports fit comfortably in one Lead Editor call,
        // run Deep Critique + Synthesis together (saving ~35-40s per Deep run while keeping
        // full tensions, blindSpots, continuityRisks, conflicts, and synthesis).
        const totalReportChars = completedTasks.reduce((sum, t) => sum + (t.summary?.length ?? 0), 0);
        if (completedTasks.length <= 5 && totalReportChars <= COMBINED_DEEP_MAX_REPORT_CHARS) {
          this.startSynthesisStage(projectId, batchId, true);
          return;
        }

        let critiqueRunId: string | null = null;
        this.library.write(uuid(), "orchestration.critiquing", { projectId, batchId }, () => {
          const live = this.library.get(projectId);
          const liveBatch = live.batches?.find((b) => b.id === batchId);
          if (liveBatch?.status !== "executing" || !liveBatch.critique) {
            return { projectId, id: batchId };
          }
          const now = Date.now();
          const runId = uuid();
          const inputId = uuid();
          live.messages.push({
            id: inputId,
            threadId: liveBatch.parentThreadId,
            text: liveBatch.goal,
            createdAt: now,
            role: "author",
            runId,
          });
          live.runs.push({
            id: runId,
            threadId: liveBatch.parentThreadId,
            modelId: liveBatch.coordinatorModelId,
            skill: "lead-editor-critique",
            inputId,
            status: "queued",
            createdAt: now,
            error: null,
            finishedAt: null,
            batchId: liveBatch.id,
          });
          liveBatch.status = "critiquing";
          liveBatch.critique.runId = runId;
          liveBatch.critique.status = "running";
          liveBatch.updatedAt = now;
          live.project.updatedAt = now;
          this.library.save(live);
          critiqueRunId = runId;
          return { projectId, id: batchId };
        });
        if (critiqueRunId) {
          const runId = critiqueRunId;
          void this.scheduler.enqueue(runId, "synthesis", async (stop) => {
            await this.executeCritiqueStage(projectId, batchId, runId, stop);
          });
        }
        return;
      }

      this.startSynthesisStage(projectId, batchId);
    });
  }

  private async executeCritiqueStage(
    projectId: string,
    batchId: string,
    critiqueRunId: string,
    stop: AbortSignal,
  ): Promise<void> {
    const progress = (stage: string) => {
      if (!stop.aborted && !this.closed) {
        this.publish({ type: "progress", projectId, runId: critiqueRunId, stage });
      }
    };
    const started = this.markRunRunning(projectId, critiqueRunId, (book) => {
      const b = book.batches?.find((item) => item.id === batchId);
      return b?.status === "critiquing" && b.critique?.runId === critiqueRunId;
    });
    if (!started) return;

    const batch = started.book.batches?.find((b) => b.id === batchId);
    if (!batch) return;

    let shouldSynthesize = false;
    try {
      progress("Lead Editor pressure-testing specialist outputs against canon");
      const model = await this.resolveModel(batch.coordinatorModelId, stop);
      const scenes = this.library.heads(projectId);
      const staged = collectStagedProposals(batch);
      const job: Job = {
        book: started.book,
        scenes,
        run: started.run,
        task: {
          skill: "lead-editor-critique",
          goal: batch.goal,
          targetSceneIds: batch.tasks[0]?.targetSceneIds ?? [],
          reports: batch.tasks
            .filter((t) => t.status === "completed")
            .map((t) => ({
              role: t.role,
              focus: t.focus,
              summary: t.summary ?? "",
              proposals: staged
                .filter((p) => p.role === t.role)
                .map((p) => ({ kind: p.concept.kind, name: p.concept.name })),
              crossRoleNotes: t.crossRoleNotes,
            })),
        },
      };
      const raw = await this.generateWithBackoff(model, job, stop, progress);
      stop.throwIfAborted();
      const parsed = skills["lead-editor-critique"].output.parse(raw);

      this.library.write(uuid(), "orchestration.critiqued", { projectId, batchId }, () => {
        const live = this.library.get(projectId);
        const liveBatch = live.batches?.find((b) => b.id === batchId);
        const liveRun = live.runs.find((r) => r.id === critiqueRunId && r.status === "running");
        if (
          !liveRun ||
          liveBatch?.status !== "critiquing" ||
          liveBatch.critique?.runId !== critiqueRunId
        ) {
          return { projectId, id: batchId };
        }
        const now = Date.now();
        liveRun.status = "completed";
        liveRun.finishedAt = now;
        liveBatch.critique.status = "completed";
        liveBatch.critique.tensions = clipList(parsed.tensions, 8, 400);
        liveBatch.critique.blindSpots = clipList(parsed.blindSpots, 8, 400);
        liveBatch.critique.continuityRisks = clipList(parsed.continuityRisks, 8, 400);
        liveBatch.critique.finishedAt = now;
        liveBatch.updatedAt = now;
        live.project.updatedAt = now;
        this.library.save(live);
        shouldSynthesize = true;
        return { projectId, id: batchId };
      });
    } catch (error) {
      if (this.closed || stop.aborted) return;
      const message = error instanceof Rejected ? error.message : "Deep pressure-test pass failed.";
      this.library.write(uuid(), "orchestration.critiqueFailed", { projectId, batchId }, () => {
        const live = this.library.get(projectId);
        const liveBatch = live.batches?.find((b) => b.id === batchId);
        const liveRun = live.runs.find((r) => r.id === critiqueRunId && r.status === "running");
        const now = Date.now();
        if (liveRun) {
          liveRun.status = "failed";
          liveRun.error = message;
          liveRun.finishedAt = now;
        }
        if (liveBatch?.status === "critiquing" && liveBatch.critique?.runId === critiqueRunId) {
          liveBatch.critique.status = "failed";
          liveBatch.critique.error = message;
          liveBatch.critique.finishedAt = now;
          liveBatch.updatedAt = now;
          shouldSynthesize = true;
        }
        live.project.updatedAt = now;
        this.library.save(live);
        return { projectId, id: batchId };
      });
    }

    // Proceed to synthesis only if this critique run still owns the active stage.
    if (shouldSynthesize) this.startSynthesisStage(projectId, batchId);
  }

  private startSynthesisStage(projectId: string, batchId: string, includeCritique = false): void {
    let synthRunId: string | null = null;
    this.library.write(uuid(), "orchestration.synthesizing", { projectId, batchId }, () => {
      const live = this.library.get(projectId);
      const liveBatch = live.batches?.find((b) => b.id === batchId);
      if (!liveBatch || (liveBatch.status !== "executing" && liveBatch.status !== "critiquing")) {
        return { projectId, id: batchId };
      }
      const now = Date.now();
      const runId = uuid();
      const inputId = uuid();
      const priorProposalIds = liveBatch.synthesis?.proposalIds ?? [];
      live.messages.push({
        id: inputId,
        threadId: liveBatch.parentThreadId,
        text: liveBatch.goal,
        createdAt: now,
        role: "author",
        runId,
      });
      live.runs.push({
        id: runId,
        threadId: liveBatch.parentThreadId,
        modelId: liveBatch.coordinatorModelId,
        skill: "lead-editor-synthesize",
        inputId,
        status: "queued",
        createdAt: now,
        error: null,
        finishedAt: null,
        batchId: liveBatch.id,
      });
      liveBatch.status = "synthesizing";
      if (includeCritique && liveBatch.critique && liveBatch.critique.status === "pending") {
        liveBatch.critique.runId = runId;
        liveBatch.critique.status = "running";
      }
      for (const task of liveBatch.tasks) {
        if (task.status === "completed") task.deliveryState = "claimed";
      }
      liveBatch.synthesis = {
        runId,
        messageId: null,
        status: "running",
        summary: null,
        deduplicatedCount: 0,
        proposalIds: [...priorProposalIds],
        conflicts: [],
        openDecisions: [],
        error: null,
        finishedAt: null,
      };
      liveBatch.updatedAt = now;
      live.project.updatedAt = now;
      this.library.save(live);
      synthRunId = runId;
      return { projectId, id: batchId };
    });

    if (synthRunId) {
      const runId = synthRunId;
      void this.scheduler.enqueue(runId, "synthesis", async (stop) => {
        await this.executeSynthesisStage(projectId, batchId, runId, stop, includeCritique);
      });
    }
  }

  private async executeSynthesisStage(
    projectId: string,
    batchId: string,
    synthRunId: string,
    stop: AbortSignal,
    includeCritique = false,
  ): Promise<void> {
    const progress = (stage: string) => {
      if (!stop.aborted && !this.closed) {
        this.publish({ type: "progress", projectId, runId: synthRunId, stage });
      }
    };
    const started = this.markRunRunning(projectId, synthRunId, (book) => {
      const b = book.batches?.find((item) => item.id === batchId);
      return b?.status === "synthesizing" && b.synthesis?.runId === synthRunId;
    });
    if (!started) return;

    const batch = started.book.batches?.find((b) => b.id === batchId);
    if (!batch) return;

    const staged = collectStagedProposals(batch);
    const dedup = deduplicateCanonProposals(staged, started.book.canon);

    try {
      progress(
        includeCritique
          ? "Lead Editor pressure-testing and synthesizing findings"
          : "Lead Editor synthesizing findings and deduplicating canon",
      );
      const model = await this.resolveModel(batch.coordinatorModelId, stop);
      const scenes = this.library.heads(projectId);
      const job: Job = {
        book: started.book,
        scenes,
        run: started.run,
        task: {
          skill: "lead-editor-synthesize",
          goal: batch.goal,
          depth: batch.depth,
          ...(includeCritique
            ? {
                includeCritique: true,
                targetSceneIds: batch.tasks[0]?.targetSceneIds ?? [],
              }
            : {}),
          reports: batch.tasks.map((t) => ({
            role: t.role,
            status: t.status,
            focus: t.focus,
            summary: t.summary ?? t.error ?? "",
            crossRoleNotes: t.crossRoleNotes,
          })),
          ...(batch.critique?.status === "completed"
            ? {
                critique: {
                  tensions: batch.critique.tensions,
                  blindSpots: batch.critique.blindSpots,
                  continuityRisks: batch.critique.continuityRisks,
                },
              }
            : {}),
          deduplicatedProposals: dedup.unique.map((u) => ({
            kind: u.concept.kind,
            name: u.concept.name,
            roles: u.roles,
          })),
          detectedTraitConflicts: dedup.conflicts.map((c) => ({
            name: c.name,
            factKey: c.factKey,
            values: c.values,
          })),
        },
      };
      const raw = await this.generateWithBackoff(model, job, stop, progress);
      stop.throwIfAborted();
      const parsedDeep = includeCritique ? leadEditorDeepSynthesisOutput.safeParse(raw) : null;
      const parsed = parsedDeep?.success
        ? parsedDeep.data
        : skills["lead-editor-synthesize"].output.parse(raw);
      const combinedCritique = parsedDeep?.success
        ? {
            tensions: parsedDeep.data.tensions,
            blindSpots: parsedDeep.data.blindSpots,
            continuityRisks: parsedDeep.data.continuityRisks,
          }
        : null;

      this.library.write(uuid(), "orchestration.completed", { projectId, batchId }, () => {
        const live = this.library.get(projectId);
        const liveBatch = live.batches?.find((b) => b.id === batchId);
        const liveRun = live.runs.find((r) => r.id === synthRunId && r.status === "running");
        if (
          !liveRun ||
          liveBatch?.status !== "synthesizing" ||
          liveBatch.synthesis?.runId !== synthRunId
        ) {
          return { projectId, id: batchId };
        }

        const now = Date.now();
        if (includeCritique && liveBatch.critique && liveBatch.critique.runId === synthRunId) {
          liveBatch.critique.status = "completed";
          liveBatch.critique.tensions = clipList(combinedCritique?.tensions ?? [], 8, 400);
          liveBatch.critique.blindSpots = clipList(combinedCritique?.blindSpots ?? [], 8, 400);
          liveBatch.critique.continuityRisks = clipList(combinedCritique?.continuityRisks ?? [], 8, 400);
          liveBatch.critique.finishedAt = now;
        }
        const liveStaged = collectStagedProposals(liveBatch);
        const finalDedup = deduplicateCanonProposals(liveStaged, live.canon);
        const priorProposalIds = liveBatch.synthesis.proposalIds;
        const proposalIds: string[] = [...priorProposalIds];
        for (const item of finalDedup.unique) {
          if (proposalIds.length >= 64) break;
          const canonId = uuid();
          live.canon.push({
            ...item.concept,
            id: canonId,
            createdAt: now,
            version: 1,
            status: "proposed",
            sourceId: item.sourceId,
            origin: "agent",
          });
          proposalIds.push(canonId);
        }

        const conflicts: OrchestrationConflict[] = parsed.conflicts.slice(0, 8).map((c) => ({
          id: uuid(),
          title: clip(c.title, 160),
          roles: c.roles.slice(0, 8),
          summary: clip(c.summary, 800),
          options: clipList(c.options, 4, 300),
        }));
        // Ensure deterministic trait conflicts (peer-vs-peer AND peer-vs-existing-canon) are surfaced.
        for (const traitConflict of finalDedup.conflicts) {
          const alreadyListed = conflicts.some((c) =>
            c.title.toLowerCase().includes(traitConflict.name.toLowerCase()),
          );
          if (!alreadyListed && conflicts.length < 8) {
            conflicts.push({
              id: uuid(),
              title: clip(`${traitConflict.name} (${traitConflict.factKey}) mismatch`, 160),
              roles: Array.from(new Set(traitConflict.values.map((v) => v.role))),
              summary: clip(
                `Conflicting ${traitConflict.factKey} values for ${traitConflict.name}: ${traitConflict.values
                  .map((v) => `${ROLE_LABELS[v.role]} → “${v.value}”`)
                  .join(" vs. ")}.`,
                800,
              ),
              options: clipList(
                traitConflict.values.map((v) => `Use “${v.value}” (${ROLE_LABELS[v.role]})`),
                4,
                300,
              ),
            });
          }
        }

        const clippedSummary = clip(parsed.summary, 4000);
        const clippedDecisions = clipList(parsed.openDecisions, 6, 300);

        const messageId = uuid();
        live.messages.push({
          id: messageId,
          threadId: liveBatch.parentThreadId,
          text: clip(
            formatSynthesisMessage({
              summary: clippedSummary,
              deduplicatedCount: finalDedup.duplicateCount,
              proposedCount: proposalIds.length,
              conflicts,
              openDecisions: clippedDecisions,
            }),
            32_000,
          ),
          role: "agent",
          createdAt: now,
          runId: liveRun.id,
        });

        liveRun.status = "completed";
        liveRun.finishedAt = now;
        for (const task of liveBatch.tasks) {
          if (task.status === "completed") task.deliveryState = "delivered";
          else task.deliveryState = "disposed";
        }
        const allSucceeded = liveBatch.tasks.every((t) => t.status === "completed");
        liveBatch.status = allSucceeded ? "completed" : "partial";
        liveBatch.synthesis = {
          runId: liveRun.id,
          messageId,
          status: "completed",
          summary: clippedSummary,
          deduplicatedCount: finalDedup.duplicateCount,
          proposalIds: proposalIds.slice(0, 64),
          conflicts,
          openDecisions: clippedDecisions,
          error: null,
          finishedAt: now,
        };
        liveBatch.updatedAt = now;
        liveBatch.finishedAt = now;
        live.project.updatedAt = now;
        this.library.save(live);
        return { projectId, id: batchId };
      });
    } catch (error) {
      if (this.closed || stop.aborted) return;
      const message =
        error instanceof Rejected
          ? error.message
          : error instanceof Error && error.name === "TimeoutError"
            ? "Lead Editor synthesis timed out."
            : "Lead Editor synthesis failed. Individual partner branches are preserved.";
      this.library.write(uuid(), "orchestration.synthesisFailed", { projectId, batchId }, () => {
        const live = this.library.get(projectId);
        const liveBatch = live.batches?.find((b) => b.id === batchId);
        const liveRun = live.runs.find((r) => r.id === synthRunId && r.status === "running");
        const now = Date.now();
        if (liveRun) {
          liveRun.status = "failed";
          liveRun.error = message;
          liveRun.finishedAt = now;
        }
        if (liveBatch?.status === "synthesizing" && liveBatch.synthesis?.runId === synthRunId) {
          liveBatch.status = "partial";
          liveBatch.synthesis.status = "failed";
          liveBatch.synthesis.error = message;
          liveBatch.synthesis.finishedAt = now;
          liveBatch.updatedAt = now;
          liveBatch.finishedAt = now;
        }
        live.project.updatedAt = now;
        this.library.save(live);
        return { projectId, id: batchId };
      });
    }
  }

  private async executeStandaloneDraft(input: {
    readonly projectId: string;
    readonly runId: string;
    readonly skill: WritingSkill;
    readonly mode: DraftProposalMode;
    readonly writingMode: "propose" | "direct-commit";
    readonly instruction: string;
    readonly sceneId: string | null;
    readonly baseId: string | null;
    readonly sceneTitle: string | null;
    readonly sceneText: string | null;
    readonly batchId?: string | null;
    readonly teamConstraints?: readonly string[];
    readonly selectedText?: string;
    readonly signal: AbortSignal;
  }): Promise<void> {
    const progress = (stage: string, preview?: string) => {
      if (!input.signal.aborted && !this.closed) {
        this.publish({
          type: "progress",
          projectId: input.projectId,
          runId: input.runId,
          stage,
          ...(preview ? { preview: preview.slice(0, 1200) } : {}),
        });
      }
    };
    const started = this.markRunRunning(input.projectId, input.runId);
    if (!started) return;

    const patchMode =
      input.skill === "scene-reviser" &&
      input.mode !== "create-scene" &&
      (Boolean(input.selectedText) || (input.sceneText?.length ?? 0) > MAX_WHOLE_SCENE_REVISION_CHARS);

    try {
      progress(
        patchMode
          ? `${ROLE_LABELS[input.skill]} crafting targeted span patches`
          : `${ROLE_LABELS[input.skill]} drafting manuscript prose`,
      );
      const model = await this.resolveModel(started.run.modelId, input.signal);
      const scenes = this.library.heads(input.projectId);
      const job: Job = {
        book: started.book,
        scenes,
        run: started.run,
        task:
          input.skill === "scene-reviser"
            ? {
                skill: "scene-reviser",
                mode: input.mode,
                instruction: input.instruction,
                sceneId: input.sceneId,
                baseId: input.baseId,
                sceneTitle: input.sceneTitle,
                sceneText: input.sceneText,
                ...(input.teamConstraints?.length ? { teamConstraints: input.teamConstraints } : {}),
                ...(patchMode ? { patchMode: true } : {}),
                ...(input.selectedText ? { selectedText: input.selectedText } : {}),
              }
            : {
                skill: input.skill,
                mode: input.mode,
                instruction: input.instruction,
                sceneId: input.sceneId,
                baseId: input.baseId,
                sceneTitle: input.sceneTitle,
                sceneText: input.sceneText,
                ...(input.teamConstraints?.length ? { teamConstraints: input.teamConstraints } : {}),
              },
      };
      const raw = await this.generateWithBackoff(model, job, input.signal, progress);
      input.signal.throwIfAborted();
      const parsedArc =
        input.skill === "chapter-writer" && input.mode === "create-scene"
          ? chapterArcOutput.safeParse(raw)
          : null;
      if (parsedArc?.success) {
        const arc = parsedArc.data;
        this.library.write(
          uuid(),
          "run.completed",
          { projectId: input.projectId, runId: input.runId },
          () => {
            const book = this.library.get(input.projectId);
            const liveRun = book.runs.find((r) => r.id === input.runId && r.status === "running");
            if (!liveRun) return { projectId: input.projectId, id: input.runId };
            const stagedArc = stageOrCommitChapterArc(this.library, book, {
              run: liveRun,
              writingMode: input.writingMode,
              batchId: input.batchId ?? null,
              output: arc,
            });
            const now = Date.now();
            book.messages.push({
              id: uuid(),
              threadId: liveRun.threadId,
              text: clip(
                formatChapterArcSummaryMessage(
                  arc.chapterTitle,
                  stagedArc,
                  arc.rationale,
                  arc.suggestedCanonNotes,
                ),
                32_000,
              ),
              role: "agent",
              createdAt: now,
              runId: liveRun.id,
            });
            liveRun.status = "completed";
            liveRun.finishedAt = now;
            book.project.updatedAt = now;
            this.library.save(book);
            return { projectId: input.projectId, id: input.runId };
          },
        );
        return;
      }
      const resolved = patchMode
        ? (() => {
            const patched = manuscriptPatchOutput.parse(raw);
            const baseHead = input.sceneId ? this.library.head(input.projectId, input.sceneId) : null;
            if (!baseHead) {
              throw new Rejected("Target scene not found for targeted patch revision.");
            }
            const applied = applyTextPatches(baseHead.doc, patched.patches);
            return {
              output: {
                title: patched.title,
                text: applied.doc.text,
                rationale: patched.rationale,
                beatSummary: patched.beatSummary,
                suggestedCanonNotes: patched.suggestedCanonNotes,
              },
              precomputedDoc: applied,
            };
          })()
        : { output: skills[input.skill].output.parse(raw), precomputedDoc: undefined };
      const parsed = resolved.output;

      this.library.write(
        uuid(),
        "run.completed",
        { projectId: input.projectId, runId: input.runId },
        () => {
          const book = this.library.get(input.projectId);
          const liveRun = book.runs.find((r) => r.id === input.runId && r.status === "running");
          if (!liveRun) return { projectId: input.projectId, id: input.runId };

          const proposal = stageOrCommitDraft(this.library, book, {
            run: liveRun,
            skill: input.skill,
            mode: input.mode,
            sceneId: input.sceneId,
            baseRevisionId: input.baseId,
            writingMode: input.writingMode,
            batchId: input.batchId ?? null,
            output: parsed,
            ...(resolved.precomputedDoc ? { precomputedDoc: resolved.precomputedDoc } : {}),
          });
          const now = Date.now();
          book.messages.push({
            id: uuid(),
            threadId: liveRun.threadId,
            text: formatDraftSummaryMessage(proposal, parsed.suggestedCanonNotes),
            role: "agent",
            createdAt: now,
            runId: liveRun.id,
          });
          liveRun.status = "completed";
          liveRun.finishedAt = now;
          book.project.updatedAt = now;
          this.library.save(book);
          return { projectId: input.projectId, id: input.runId };
        },
      );
    } catch (error) {
      if (this.closed || input.signal.aborted) return;
      const message =
        error instanceof Rejected
          ? error.message
          : error instanceof Error && error.name === "TimeoutError"
            ? "This writing run timed out. Your instruction is saved."
            : "The model did not return a valid manuscript draft. Try another model or retry.";
      this.library.write(
        uuid(),
        "run.failed",
        { projectId: input.projectId, runId: input.runId },
        () => {
          const book = this.library.get(input.projectId);
          const liveRun = book.runs.find((r) => r.id === input.runId && r.status === "running");
          if (!liveRun) return { projectId: input.projectId, id: input.runId };
          liveRun.status = "failed";
          liveRun.error = message;
          liveRun.finishedAt = Date.now();
          book.project.updatedAt = Date.now();
          this.library.save(book);
          return { projectId: input.projectId, id: input.runId };
        },
      );
    }
  }
}
