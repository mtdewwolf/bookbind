import { currentCanon } from "@bookbind/core";
import type {
  Catalog,
  Command,
  DraftProposal,
  OrchestrationBatch,
  Receipt,
  Snapshot,
} from "@bookbind/core/protocol";
import {
  AlertTriangle,
  ArrowRight,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  FileDiff,
  GitBranch,
  Layers,
  Loader2,
  Lock,
  Play,
  RotateCcw,
} from "lucide-react";
import { useEffect, useState } from "react";
import * as m from "./model";

export type OrchestrationBatchCardProps = {
  book: Snapshot;
  batch: OrchestrationBatch;
  catalog: Catalog;
  progress: Record<string, string>;
  previews?: Record<string, string>;
  remote: boolean;
  busyKeys: ReadonlySet<string>;
  runBusy: (key: string, work: () => Promise<unknown>) => void;
  dispatch: (command: Command) => Promise<Receipt>;
  onSelectThread: (threadId: string) => void;
  onDraftReview: (proposalId: string) => void;
  onOpenScene?: (sceneId: string) => void;
  onCanon?: (entityId: string) => void;
};

const PHASE_STEPS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "planning", label: "Plan" },
  { key: "executing", label: "Specialists" },
  { key: "critiquing", label: "Pressure-test" },
  { key: "synthesizing", label: "Synthesis" },
];

type PhaseState = "done" | "active" | "failed" | "pending";

function resolvePhaseState(batch: OrchestrationBatch, key: string): PhaseState {
  const isTerminalFailure =
    batch.status === "failed" || batch.status === "cancelled" || batch.status === "interrupted";
  if (key === "planning") {
    if (batch.status === "planning") return "active";
    if (batch.planSummary !== null || batch.tasks.some((t) => t.runId !== null)) return "done";
    return isTerminalFailure ? "failed" : "pending";
  }
  if (key === "executing") {
    if (batch.status === "executing") return "active";
    if (
      batch.status === "critiquing" ||
      batch.status === "synthesizing" ||
      batch.status === "completed" ||
      batch.status === "partial"
    )
      return "done";
    if (batch.tasks.some((t) => t.status === "completed")) return "done";
    if (isTerminalFailure && batch.tasks.some((t) => t.runId !== null)) return "failed";
    return "pending";
  }
  if (key === "critiquing") {
    if (batch.status === "critiquing" || batch.critique?.status === "running") return "active";
    if (batch.critique?.status === "completed") return "done";
    if (
      batch.critique?.status === "failed" ||
      batch.critique?.status === "cancelled" ||
      batch.critique?.status === "interrupted"
    )
      return "failed";
    return "pending";
  }
  if (batch.status === "synthesizing" || batch.synthesis?.status === "running") return "active";
  if (batch.synthesis?.status === "completed") return "done";
  if (
    batch.synthesis?.status === "failed" ||
    batch.synthesis?.status === "cancelled" ||
    batch.synthesis?.status === "interrupted"
  )
    return "failed";
  return "pending";
}

function formatBatchStatus(status: OrchestrationBatch["status"]): string {
  switch (status) {
    case "planning":
      return "Planning";
    case "awaiting-approval":
      return "Review plan";
    case "executing":
      return "Running";
    case "critiquing":
      return "Pressure-testing";
    case "synthesizing":
      return "Synthesizing";
    case "completed":
      return "Completed";
    case "partial":
      return "Partial";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Canceled";
    case "interrupted":
      return "Interrupted";
  }
}

export function OrchestrationBatchCard({
  book,
  batch,
  catalog,
  progress,
  previews,
  remote,
  busyKeys,
  runBusy,
  dispatch,
  onSelectThread,
  onDraftReview,
  onOpenScene,
  onCanon,
}: OrchestrationBatchCardProps) {
  const [retryModels, setRetryModels] = useState<Record<string, string>>({});
  const [planEdits, setPlanEdits] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const projectId = book.project.id;
  const isDeep = batch.depth === "deep";
  const steps = isDeep ? PHASE_STEPS : PHASE_STEPS.filter((s) => s.key !== "critiquing");
  const awaitingApproval = batch.status === "awaiting-approval";
  const inFlight =
    batch.status === "planning" ||
    awaitingApproval ||
    batch.status === "executing" ||
    batch.status === "critiquing" ||
    batch.status === "synthesizing";
  const activeWorking = inFlight && !awaitingApproval;

  useEffect(() => {
    if (!activeWorking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeWorking]);
  const cancellingBatch = busyKeys.has(`cancel-orch:${batch.id}`);
  const approvingPlan = busyKeys.has(`approve-plan:${batch.id}`);
  const retryingSynthesis = busyKeys.has(`retry-synth:${batch.id}`);
  const canRetrySynthesis =
    !inFlight &&
    batch.tasks.some((task) => task.status === "completed") &&
    batch.synthesis?.status !== "completed";
  const batchDrafts: DraftProposal[] = (book.draftProposals ?? [])
    .filter((item) => item.batchId === batch.id)
    .sort((a, b) => (a.sequenceOrder ?? 999) - (b.sequenceOrder ?? 999) || a.createdAt - b.createdAt);
  const pendingDraftCount = batchDrafts.filter((item) => item.status === "pending").length;
  const acceptingAllDrafts = busyKeys.has(`accept-all-drafts:${batch.id}`);
  const proposalIdSet = new Set(batch.synthesis?.proposalIds ?? []);
  const batchCanon =
    proposalIdSet.size > 0
      ? currentCanon(book.canon).filter((entry) => proposalIdSet.has(entry.id))
      : [];
  const pendingCanon = batchCanon.filter(
    (entry) => entry.status === "proposed" || entry.status === "idea",
  );
  const approvingAllCanon = busyKeys.has(`approve-all-canon:${batch.id}`);
  const completedCount = batch.tasks.filter((t) => t.status === "completed").length;
  const critiqueCount =
    (batch.critique?.tensions.length ?? 0) +
    (batch.critique?.continuityRisks.length ?? 0) +
    (batch.critique?.blindSpots.length ?? 0);
  const conflictCount = batch.synthesis?.conflicts.length ?? 0;
  const resolvedConflictCount = (batch.synthesis?.conflicts ?? []).filter((c) =>
    Boolean(c.resolvedOption),
  ).length;
  const redrafting = busyKeys.has(`redraft:${batch.id}`);
  const formatDuration = (ms?: number) => {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  };

  return (
    <section
      className="conversation-entry conversation-delegation conversation-orch"
      aria-label={`Lead Editor orchestration (${batch.tasks.length} partners)`}
      aria-live={inFlight ? "polite" : undefined}
    >
      <div className="conversation-meta">
        <span className="conversation-role">
          <GitBranch size={13} className="conversation-role-icon" aria-hidden="true" />
          Lead Editor team · {batch.tasks.length} {batch.tasks.length === 1 ? "partner" : "partners"}
        </span>
        <span className="conversation-card-kind">{isDeep ? "Deep" : "Quick"}</span>
        <span className="conversation-status" data-tone={batch.status}>
          {activeWorking && <Loader2 size={10} className="conversation-spin" aria-hidden="true" />}
          {formatBatchStatus(batch.status)}
        </span>
        <span className="conversation-time">{m.formatTime(batch.createdAt)}</span>
      </div>

      {inFlight && (
        <ol className="conversation-orch-steps" aria-label="Orchestration phases">
          {steps.map((step) => {
            const state = resolvePhaseState(batch, step.key);
            return (
              <li key={step.key} className="conversation-orch-step" data-state={state}>
                {state === "done" && <CheckCircle2 size={11} aria-hidden="true" />}
                {state === "active" && (
                  <Loader2 size={11} className="conversation-spin" aria-hidden="true" />
                )}
                {state === "failed" && <AlertTriangle size={11} aria-hidden="true" />}
                <span>{step.label}</span>
              </li>
            );
          })}
        </ol>
      )}

      <blockquote
        className={`conversation-quote conversation-orch-goal${inFlight ? "" : " is-compact"}`}
      >
        “{batch.goal}”
      </blockquote>

      {batch.planError && (
        <p className="conversation-desc">
          <strong>Planning error:</strong> {batch.planError}
        </p>
      )}

      {awaitingApproval && (
        <div className="conversation-orch-approval">
          <div className="conversation-card-head">
            <span className="conversation-card-title">Lead Editor plan ready for review</span>
          </div>
          {batch.planSummary && <p className="conversation-desc">{batch.planSummary}</p>}
          <div className="conversation-orch-plan-edits">
            {batch.tasks.map((task) => {
              const isBeta = task.role === "reader-simulation";
              const value = planEdits[task.taskId] ?? task.focus;
              return (
                <label key={task.taskId} className="conversation-orch-plan-row">
                  <span>{m.formatSkillRole(task.role)}</span>
                  <input
                    type="text"
                    className="conversation-orch-plan-input"
                    aria-label={`Brief focus for ${m.formatSkillRole(task.role)}`}
                    value={value}
                    disabled={isBeta || approvingPlan}
                    title={
                      isBeta
                        ? "Beta Reader stays strictly spoiler-isolated from Lead Editor plans."
                        : undefined
                    }
                    onChange={(e) =>
                      setPlanEdits((prev) => ({ ...prev, [task.taskId]: e.target.value }))
                    }
                  />
                </label>
              );
            })}
          </div>
          <div className="conversation-actions">
            <button
              type="button"
              className="conversation-btn"
              data-variant="primary"
              disabled={approvingPlan}
              onClick={() =>
                runBusy(`approve-plan:${batch.id}`, () => {
                  const edits = batch.tasks
                    .filter(
                      (t) =>
                        t.role !== "reader-simulation" &&
                        planEdits[t.taskId]?.trim() &&
                        planEdits[t.taskId]?.trim() !== t.focus,
                    )
                    .map((t) => ({
                      taskId: t.taskId,
                      focus: (planEdits[t.taskId] ?? t.focus).trim(),
                    }));
                  return dispatch({
                    type: "orchestration.approvePlan",
                    projectId,
                    batchId: batch.id,
                    ...(edits.length > 0 ? { edits } : {}),
                  });
                })
              }
            >
              <Play size={12} aria-hidden="true" />
              {approvingPlan ? "Starting team…" : "Approve & run team"}
            </button>
            <button
              type="button"
              className="conversation-btn"
              data-variant="ghost"
              disabled={cancellingBatch}
              onClick={() =>
                runBusy(`cancel-orch:${batch.id}`, () =>
                  dispatch({
                    type: "orchestration.cancel",
                    projectId,
                    batchId: batch.id,
                  }),
                )
              }
            >
              {cancellingBatch ? "Canceling…" : "Cancel"}
            </button>
          </div>
        </div>
      )}

      {batch.synthesis?.status === "completed" && (
        <div className="conversation-orch-synthesis">
          <div className="conversation-card-head">
            <span className="conversation-card-title">
              <BookOpen size={12} aria-hidden="true" /> Lead Editor synthesis
            </span>
            {(batch.synthesis.proposalIds.length > 0 || batch.synthesis.deduplicatedCount > 0) && (
              <span className="conversation-card-kind">
                {batch.synthesis.proposalIds.length} unique canon
                {batch.synthesis.deduplicatedCount > 0
                  ? ` · ${batch.synthesis.deduplicatedCount} deduplicated`
                  : ""}
              </span>
            )}
          </div>
          {batch.synthesis.summary && <p className="conversation-body">{batch.synthesis.summary}</p>}
        </div>
      )}

      {batchDrafts.length > 0 && (
        <div className="conversation-section">
          <div className="conversation-orch-section-head">
            <span className="conversation-label">Manuscript drafts · {batchDrafts.length}</span>
            {pendingDraftCount > 1 && (
              <button
                type="button"
                className="conversation-btn"
                data-variant="primary"
                disabled={acceptingAllDrafts}
                onClick={() =>
                  runBusy(`accept-all-drafts:${batch.id}`, () =>
                    dispatch({
                      type: "draft.decideBatch",
                      projectId,
                      batchId: batch.id,
                      decision: "accept",
                    }),
                  )
                }
              >
                <CheckCircle2 size={12} aria-hidden="true" />
                {acceptingAllDrafts ? "Accepting scenes…" : `Accept all scenes (${pendingDraftCount})`}
              </button>
            )}
          </div>
          <ul className="conversation-list">
            {batchDrafts.map((proposal) => (
              <li key={proposal.id}>
                <article className="conversation-card">
                  <div className="conversation-card-head">
                    {proposal.sequenceOrder && (
                      <span className="conversation-card-kind">Scene {proposal.sequenceOrder}</span>
                    )}
                    <span className="conversation-card-title">{proposal.proposedTitle}</span>
                    <span className="conversation-card-kind">{m.formatSkillRole(proposal.skill)}</span>
                    <span className="conversation-status" data-tone={proposal.status}>
                      {proposal.status}
                    </span>
                  </div>
                  <p className="conversation-desc conversation-orch-clamp">
                    {proposal.beatSummary || proposal.rationale}
                  </p>
                  {proposal.continuityWarnings.length > 0 && (
                    <p className="conversation-desc">
                      {proposal.continuityWarnings.length} continuity{" "}
                      {proposal.continuityWarnings.length === 1 ? "warning" : "warnings"} flagged before
                      approval.
                    </p>
                  )}
                  <div className="conversation-actions">
                    <button
                      type="button"
                      className="conversation-btn"
                      data-variant="primary"
                      onClick={() => onDraftReview(proposal.id)}
                    >
                      <FileDiff size={13} aria-hidden="true" />
                      {proposal.status === "pending" ? "Review diff" : "Inspect draft"}
                    </button>
                    {proposal.appliedSceneId && onOpenScene && (
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        onClick={() => {
                          if (proposal.appliedSceneId) onOpenScene(proposal.appliedSceneId);
                        }}
                      >
                        Open scene
                      </button>
                    )}
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!awaitingApproval &&
        (() => {
          const partnerTree = (
            <ul className="conversation-orch-tree">
              {batch.tasks.map((task) => {
                const active = task.status === "queued" || task.status === "running";
                const canRetry =
                  !inFlight &&
                  (task.status === "failed" ||
                    task.status === "cancelled" ||
                    task.status === "interrupted");
                const cancelling = busyKeys.has(`cancel-task:${task.taskId}`);
                const retrying = busyKeys.has(`retry-task:${task.taskId}`);
                const stage =
                  active && task.runId
                    ? (progress[task.runId] ??
                      (task.status === "queued"
                        ? "Queued…"
                        : `${m.formatSkillRole(task.role)} working…`))
                    : null;
                const livePreview = active && task.runId ? previews?.[task.runId] : undefined;
                const taskRun = task.runId
                  ? book.runs.find((item) => item.id === task.runId)
                  : undefined;
                const liveElapsedMs =
                  active && task.status === "running"
                    ? Math.max(0, nowMs - (taskRun?.createdAt ?? batch.createdAt))
                    : undefined;
                const durationLabel = formatDuration(task.durationMs ?? liveElapsedMs);
                const preview = stage ?? task.error ?? task.focus;

                return (
                  <li key={task.taskId} className="conversation-orch-branch">
                    <div className="conversation-orch-row">
                      <div className="conversation-orch-row-main">
                        <div className="conversation-orch-row-head">
                          <span className="conversation-card-title">{m.formatSkillRole(task.role)}</span>
                          {task.wave && task.wave > 1 && (
                            <span className="conversation-card-kind" title={`Wave ${task.wave}`}>
                              W{task.wave}
                            </span>
                          )}
                          <span className="conversation-meta-model">
                            {m.formatModelBadge(task.modelId, catalog, remote)}
                          </span>
                          {task.fallbackFromModelId && (
                            <span
                              className="conversation-card-kind"
                              title={`Fell back from ${task.fallbackFromModelId}`}
                            >
                              Fallback
                            </span>
                          )}
                          <span className="conversation-status" data-tone={task.status}>
                            {active && (
                              <Loader2 size={10} className="conversation-spin" aria-hidden="true" />
                            )}
                            {m.formatRunStatus(task.status)}
                          </span>
                          {durationLabel && (
                            <span className="conversation-orch-duration">{durationLabel}</span>
                          )}
                        </div>
                        <p className="conversation-orch-preview" title={preview}>
                          {preview}
                        </p>
                        {livePreview && (
                          <div className="conversation-orch-stream" aria-live="polite">
                            {livePreview}
                          </div>
                        )}
                      </div>
                      <div className="conversation-orch-row-actions">
                        <button
                          type="button"
                          className="conversation-btn"
                          data-variant="ghost"
                          aria-label={`Open ${m.formatSkillRole(task.role)} branch`}
                          onClick={() => onSelectThread(task.childThreadId)}
                        >
                          Open
                          <ArrowRight size={12} aria-hidden="true" />
                        </button>
                        {active && (
                          <button
                            type="button"
                            className="conversation-btn"
                            data-variant="ghost"
                            disabled={cancelling}
                            onClick={() =>
                              runBusy(`cancel-task:${task.taskId}`, () =>
                                dispatch({
                                  type: "orchestration.cancel",
                                  projectId,
                                  batchId: batch.id,
                                  taskId: task.taskId,
                                }),
                              )
                            }
                          >
                            {cancelling ? "Canceling…" : "Cancel"}
                          </button>
                        )}
                        {canRetry && (
                          <>
                            {catalog.models.length > 1 && (
                              <select
                                className="conversation-routing-select conversation-orch-retry-select"
                                aria-label={`Retry model for ${m.formatSkillRole(task.role)}`}
                                value={retryModels[task.taskId] ?? task.modelId}
                                disabled={retrying}
                                onChange={(e) =>
                                  setRetryModels((prev) => ({
                                    ...prev,
                                    [task.taskId]: e.target.value,
                                  }))
                                }
                              >
                                {catalog.models.map((modelItem) => (
                                  <option key={modelItem.id} value={modelItem.id}>
                                    {m.formatModelOptionLabel(modelItem, remote)}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              className="conversation-btn"
                              data-variant="ghost"
                              disabled={retrying}
                              onClick={() =>
                                runBusy(`retry-task:${task.taskId}`, () => {
                                  const chosenModel = retryModels[task.taskId];
                                  return dispatch({
                                    type: "orchestration.retryTask",
                                    projectId,
                                    batchId: batch.id,
                                    taskId: task.taskId,
                                    ...(chosenModel ? { modelId: chosenModel } : {}),
                                  });
                                })
                              }
                            >
                              <RotateCcw size={12} aria-hidden="true" />
                              {retrying ? "Retrying…" : "Retry"}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          );

          if (inFlight) {
            return (
              <div className="conversation-orch-partners">
                <div className="conversation-orch-section-head">
                  <span className="conversation-label">
                    Partners · {completedCount}/{batch.tasks.length}
                  </span>
                </div>
                {partnerTree}
              </div>
            );
          }

          return (
            <details className="conversation-orch-fold" open={batch.status !== "completed" || undefined}>
              <summary className="conversation-orch-fold-summary">
                <ChevronRight size={13} className="conversation-orch-chevron" aria-hidden="true" />
                <GitBranch size={12} aria-hidden="true" />
                <span>
                  Partners · {completedCount}/{batch.tasks.length} done
                </span>
              </summary>
              <div className="conversation-orch-fold-body">{partnerTree}</div>
            </details>
          );
        })()}

      {batchCanon.length > 0 && (
        <details className="conversation-orch-fold">
          <summary className="conversation-orch-fold-summary">
            <ChevronRight size={13} className="conversation-orch-chevron" aria-hidden="true" />
            <BookMarked size={12} aria-hidden="true" />
            <span>
              Proposed canon · {batchCanon.length}
              {pendingCanon.length > 0 ? ` (${pendingCanon.length} pending)` : " (all reviewed)"}
            </span>
          </summary>
          <div className="conversation-orch-fold-body">
            {pendingCanon.length > 1 && (
              <div className="conversation-actions">
                <button
                  type="button"
                  className="conversation-btn"
                  data-variant="primary"
                  disabled={approvingAllCanon}
                  onClick={() =>
                    runBusy(`approve-all-canon:${batch.id}`, async () => {
                      for (const entry of pendingCanon) {
                        await dispatch({
                          type: "canon.decide",
                          projectId,
                          entityId: entry.id,
                          version: entry.version,
                          status: "approved",
                        });
                      }
                    })
                  }
                >
                  <CheckCircle2 size={12} aria-hidden="true" />
                  {approvingAllCanon ? "Approving canon…" : `Approve all (${pendingCanon.length})`}
                </button>
              </div>
            )}
            {batchCanon.map((entry) => {
              const deciding = busyKeys.has(`canon:${entry.id}`);
              const isPending = entry.status === "proposed" || entry.status === "idea";
              return (
                <article key={entry.id} className="conversation-card">
                  <div className="conversation-card-head">
                    {onCanon ? (
                      <button
                        type="button"
                        className="conversation-link conversation-card-title"
                        onClick={() => onCanon(entry.id)}
                      >
                        {entry.name}
                      </button>
                    ) : (
                      <span className="conversation-card-title">{entry.name}</span>
                    )}
                    <span className="conversation-card-kind">{m.formatEntityKind(entry.kind)}</span>
                    <span className="conversation-status" data-tone={entry.status}>
                      {m.formatCanonStatus(entry.status)}
                    </span>
                  </div>
                  <p className="conversation-desc">{entry.description}</p>
                  {entry.facts.length > 0 && (
                    <ul className="conversation-facts">
                      {m.keyedFacts(entry.facts).map((fact) => (
                        <li key={fact.id} className="conversation-fact">
                          {fact.label ? `${fact.label}: ` : ""}
                          {fact.value}
                        </li>
                      ))}
                    </ul>
                  )}
                  {isPending && (
                    <div className="conversation-actions">
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="primary"
                        disabled={deciding}
                        onClick={() =>
                          runBusy(`canon:${entry.id}`, () =>
                            dispatch({
                              type: "canon.decide",
                              projectId,
                              entityId: entry.id,
                              version: entry.version,
                              status: "approved",
                            }),
                          )
                        }
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        disabled={deciding}
                        onClick={() =>
                          runBusy(`canon:${entry.id}`, () =>
                            dispatch({
                              type: "canon.decide",
                              projectId,
                              entityId: entry.id,
                              version: entry.version,
                              status: "locked",
                            }),
                          )
                        }
                      >
                        <Lock size={11} aria-hidden="true" />
                        Lock
                      </button>
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        disabled={deciding}
                        onClick={() =>
                          runBusy(`canon:${entry.id}`, () =>
                            dispatch({
                              type: "canon.decide",
                              projectId,
                              entityId: entry.id,
                              version: entry.version,
                              status: "deprecated",
                            }),
                          )
                        }
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </details>
      )}

      {batch.synthesis?.status === "completed" && conflictCount > 0 && (
        <details className="conversation-orch-fold">
          <summary className="conversation-orch-fold-summary">
            <ChevronRight size={13} className="conversation-orch-chevron" aria-hidden="true" />
            <AlertTriangle size={12} aria-hidden="true" />
            <span>
              Author decisions needed · {conflictCount} {conflictCount === 1 ? "conflict" : "conflicts"}
              {resolvedConflictCount > 0 ? ` (${resolvedConflictCount} chosen)` : ""}
            </span>
          </summary>
          <div className="conversation-orch-fold-body">
            {batch.synthesis.conflicts.map((conflict) => {
              const saving = busyKeys.has(`resolve:${conflict.id}`);
              return (
                <article key={conflict.id} className="conversation-card">
                  <div className="conversation-card-head">
                    <span className="conversation-card-title">{conflict.title}</span>
                    <span className="conversation-card-kind">
                      {conflict.roles.map((r) => m.formatSkillRole(r)).join(" vs. ")}
                    </span>
                  </div>
                  <p className="conversation-desc">{conflict.summary}</p>
                  <div className="conversation-orch-options">
                    {conflict.options.map((opt) => {
                      const selected = conflict.resolvedOption === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className="conversation-orch-option"
                          aria-pressed={selected}
                          disabled={saving || inFlight}
                          onClick={() =>
                            runBusy(`resolve:${conflict.id}`, () =>
                              dispatch({
                                type: "orchestration.resolveConflict",
                                projectId,
                                batchId: batch.id,
                                conflictId: conflict.id,
                                option: selected ? null : opt,
                              }),
                            )
                          }
                        >
                          {selected && <CheckCircle2 size={11} aria-hidden="true" />}
                          <span>{opt}</span>
                        </button>
                      );
                    })}
                  </div>
                </article>
              );
            })}
            {resolvedConflictCount > 0 && !inFlight && (
              <div className="conversation-actions">
                <button
                  type="button"
                  className="conversation-btn"
                  data-variant="primary"
                  disabled={redrafting}
                  onClick={() =>
                    runBusy(`redraft:${batch.id}`, () =>
                      dispatch({
                        type: "orchestration.redraft",
                        projectId,
                        batchId: batch.id,
                      }),
                    )
                  }
                >
                  <FileDiff size={13} aria-hidden="true" />
                  {redrafting
                    ? "Re-drafting with choices…"
                    : `Re-draft with ${resolvedConflictCount} ${resolvedConflictCount === 1 ? "decision" : "decisions"}`}
                </button>
              </div>
            )}
          </div>
        </details>
      )}

      {batch.critique?.status === "completed" && critiqueCount > 0 && (
        <details className="conversation-orch-fold">
          <summary className="conversation-orch-fold-summary">
            <ChevronRight size={13} className="conversation-orch-chevron" aria-hidden="true" />
            <Layers size={12} aria-hidden="true" />
            <span>
              Deep pressure-test findings · {critiqueCount} {critiqueCount === 1 ? "note" : "notes"}
            </span>
          </summary>
          <div className="conversation-orch-fold-body">
            <ul className="conversation-orch-bullets">
              {batch.critique.tensions.map((item) => (
                <li key={`t:${item}`}>Tension: {item}</li>
              ))}
              {batch.critique.continuityRisks.map((item) => (
                <li key={`c:${item}`}>Continuity: {item}</li>
              ))}
              {batch.critique.blindSpots.map((item) => (
                <li key={`b:${item}`}>Blind spot: {item}</li>
              ))}
            </ul>
          </div>
        </details>
      )}

      {batch.synthesis?.error && batch.synthesis.status !== "completed" && (
        <div className="conversation-orch-synthesis">
          <p className="conversation-desc">
            <strong>Synthesis:</strong> {batch.synthesis.error}
          </p>
        </div>
      )}

      {canRetrySynthesis && (
        <div className="conversation-actions">
          <button
            type="button"
            className="conversation-btn"
            data-variant="primary"
            disabled={retryingSynthesis}
            onClick={() =>
              runBusy(`retry-synth:${batch.id}`, () =>
                dispatch({
                  type: "orchestration.retrySynthesis",
                  projectId,
                  batchId: batch.id,
                }),
              )
            }
          >
            <RotateCcw size={12} aria-hidden="true" />
            {retryingSynthesis ? "Resuming synthesis…" : "Resume synthesis"}
          </button>
        </div>
      )}

      {inFlight && !awaitingApproval && (
        <div className="conversation-actions">
          <button
            type="button"
            className="conversation-btn"
            data-variant="ghost"
            disabled={cancellingBatch}
            onClick={() =>
              runBusy(`cancel-orch:${batch.id}`, () =>
                dispatch({
                  type: "orchestration.cancel",
                  projectId,
                  batchId: batch.id,
                }),
              )
            }
          >
            {cancellingBatch ? "Canceling orchestration…" : "Cancel orchestration"}
          </button>
        </div>
      )}
    </section>
  );
}
