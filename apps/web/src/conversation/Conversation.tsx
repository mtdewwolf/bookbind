import type { Canon } from "@bookbind/core";
import { buildDelegationBatches, type DelegationBatch } from "@bookbind/core/lineage";
import { isListedThread, isWritingRole } from "@bookbind/core/orchestration";
import { profileAuthorVoice } from "@bookbind/core/prose";
import type {
  Catalog,
  Change,
  Command,
  DelegatableRole,
  DraftProposal,
  DraftProposalMode,
  OrchestrationBatch,
  OrchestrationDepth,
  Receipt,
  Snapshot,
  Thread,
  WritingMode,
} from "@bookbind/core/protocol";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  CircleAlert,
  CircleSlash,
  Feather,
  FileDiff,
  GitBranch,
  Globe,
  Laptop,
  Loader2,
  Lock,
  PenLine,
  Plus,
  RotateCcw,
  Scale,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Notes } from "../notes";
import { ModelPicker } from "./ModelPicker";
import * as m from "./model.ts";
import { OrchestrationBatchCard } from "./OrchestrationBatchCard";
import "./Conversation.css";

export type ConversationProps = {
  book: Snapshot;
  notes?: Notes;
  remote?: boolean;
  catalogStatus?: "loading" | "ready" | "error";
  thread: Thread | undefined;
  catalog: Catalog;
  progress: Record<string, string>;
  previews?: Record<string, string>;
  dispatch: (command: Command) => Promise<Receipt>;
  onNew: () => void;
  onSelect: (id: string) => void;
  onCanon: (id: string) => void;
  onChangeReview: (id: string) => void;
  onDraftReview?: (id: string) => void;
  onOpenScene?: (id: string) => void;
  onSettings: (tab?: "providers" | "acp") => void;
};

type TeamPreset = {
  teamRoles: DelegatableRole[];
  teamDepth: OrchestrationDepth;
  writingMode: WritingMode;
  roleModels: Partial<Record<DelegatableRole, string>>;
  fallbackModelId: string;
  requirePlanApproval: boolean;
};

const DEFAULT_TEAM_ROLES: DelegatableRole[] = ["story-architect", "worldbuild", "character-forge"];

function loadTeamPreset(projectId: string): TeamPreset {
  const fallback: TeamPreset = {
    teamRoles: [...DEFAULT_TEAM_ROLES],
    teamDepth: "quick",
    writingMode: "propose",
    roleModels: {},
    fallbackModelId: "",
    requirePlanApproval: false,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(`bookbind.${projectId}.teamPreset`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<TeamPreset>;
    const roles = Array.isArray(parsed.teamRoles)
      ? parsed.teamRoles.filter((r): r is DelegatableRole => typeof r === "string")
      : DEFAULT_TEAM_ROLES;
    return {
      teamRoles: roles.length >= 1 && roles.length <= 6 ? roles : [...DEFAULT_TEAM_ROLES],
      teamDepth: parsed.teamDepth === "deep" ? "deep" : "quick",
      writingMode: parsed.writingMode === "direct-commit" ? "direct-commit" : "propose",
      roleModels:
        parsed.roleModels && typeof parsed.roleModels === "object" ? { ...parsed.roleModels } : {},
      fallbackModelId: typeof parsed.fallbackModelId === "string" ? parsed.fallbackModelId : "",
      requirePlanApproval: parsed.requirePlanApproval === true,
    };
  } catch {
    return fallback;
  }
}

function saveTeamPreset(projectId: string, preset: TeamPreset): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`bookbind.${projectId}.teamPreset`, JSON.stringify(preset));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

export function Conversation({
  notes: providedNotes,
  remote = false,
  catalogStatus = "ready",
  book,
  thread,
  catalog,
  progress,
  previews,
  dispatch,
  onNew,
  onSelect,
  onCanon,
  onChangeReview,
  onDraftReview,
  onOpenScene,
  onSettings,
}: ConversationProps) {
  const [threadSelectId, ideaInputId, modelSelectId, roleSelectId] = [
    useId(),
    useId(),
    useId(),
    useId(),
  ];
  const [notes] = useState(() => providedNotes ?? new Notes(book.project.id, dispatch));
  useSyncExternalStore(notes.subscribe, notes.snapshot, notes.snapshot);
  const [pendingModels, setPendingModels] = useState<Record<string, string>>({});
  const [role, setRole] = useState<DelegatableRole>("discover");
  const [draftMode, setDraftMode] = useState<DraftProposalMode>("create-scene");
  const [initialPreset] = useState(() => loadTeamPreset(book.project.id));
  const [writingMode, setWritingMode] = useState<WritingMode>(initialPreset.writingMode);
  const [targetSceneId, setTargetSceneId] = useState<string>("");
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamMenuOpen, setTeamMenuOpen] = useState(false);
  const [teamDepth, setTeamDepth] = useState<OrchestrationDepth>(initialPreset.teamDepth);
  const [roleModels, setRoleModels] = useState<Partial<Record<DelegatableRole, string>>>(
    initialPreset.roleModels,
  );
  const [fallbackModelId, setFallbackModelId] = useState<string>(initialPreset.fallbackModelId);
  const [requirePlanApproval, setRequirePlanApproval] = useState<boolean>(
    initialPreset.requirePlanApproval,
  );
  const [teamRoles, setTeamRoles] = useState<DelegatableRole[]>(initialPreset.teamRoles);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());

  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const teamPopoverRef = useRef<HTMLDivElement>(null);
  const teamRowRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef<Set<string>>(new Set());
  const nearBottomRef = useRef(true);
  const lastThreadIdRef = useRef(thread?.id);

  const threadId = thread?.id;
  const projectId = book.project.id;
  const draft = thread ? notes.text(thread) : "";
  const isSubmitting = threadId ? busyKeys.has(`submit:${threadId}`) : false;

  const { activeModelId, selectedModel, isUnavailable } = useMemo(
    () => m.resolveSelectedModel(thread, threadId ? pendingModels[threadId] : undefined, catalog),
    [thread, threadId, pendingModels, catalog],
  );
  const notice = useMemo(
    () =>
      catalogStatus === "loading"
        ? { tone: "unselected", text: "Checking available models…", showSettings: false }
        : catalogStatus === "error"
          ? { tone: "unavailable", text: "Model discovery failed.", showSettings: true }
          : m.describeContextNotice(thread, activeModelId, selectedModel, catalog, remote),
    [thread, activeModelId, selectedModel, catalog, remote, catalogStatus],
  );
  const timeline = useMemo(() => m.buildThreadTimeline(book, threadId), [book, threadId]);
  const orchestratedBatches = useMemo(
    () => (threadId ? (book.batches ?? []).filter((b) => b.parentThreadId === threadId) : []),
    [book.batches, threadId],
  );
  const orchestratedIds = useMemo(
    () => new Set(orchestratedBatches.map((b) => b.id)),
    [orchestratedBatches],
  );
  const delegations = useMemo(
    () =>
      threadId
        ? buildDelegationBatches(book, threadId).filter((b) => !orchestratedIds.has(b.batchId))
        : [],
    [book, threadId, orchestratedIds],
  );
  const listedThreads = useMemo(
    () => book.threads.filter((t) => isListedThread(t) || t.id === threadId),
    [book.threads, threadId],
  );
  const parentThread = useMemo(
    () => (thread?.parentId ? book.threads.find((t) => t.id === thread.parentId) : undefined),
    [book.threads, thread?.parentId],
  );
  const lastProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (lastProjectIdRef.current !== projectId) {
      lastProjectIdRef.current = projectId;
      const loaded = loadTeamPreset(projectId);
      setTeamRoles(loaded.teamRoles);
      setTeamDepth(loaded.teamDepth);
      setWritingMode(loaded.writingMode);
      setRoleModels(loaded.roleModels);
      setFallbackModelId(loaded.fallbackModelId);
      setRequirePlanApproval(loaded.requirePlanApproval);
    }
    void threadId;
    setTeamOpen(false);
    setTeamMenuOpen(false);
  }, [projectId, threadId]);

  useEffect(() => {
    saveTeamPreset(projectId, {
      teamRoles,
      teamDepth,
      writingMode,
      roleModels,
      fallbackModelId,
      requirePlanApproval,
    });
  }, [projectId, teamRoles, teamDepth, writingMode, roleModels, fallbackModelId, requirePlanApproval]);

  const feed = useMemo(() => {
    const msgIndex = new Map<string, number>();
    book.messages.forEach((msg, index) => {
      msgIndex.set(msg.id, index);
    });
    const items: Array<
      | { kind: "entry"; createdAt: number; seq: number; entry: m.TimelineItem }
      | { kind: "batch"; createdAt: number; seq: number; batch: DelegationBatch }
      | { kind: "orch"; createdAt: number; seq: number; batch: OrchestrationBatch }
    > = [];
    timeline.forEach((entry, index) => {
      const idForSeq =
        entry.kind === "run-state" ? (entry.sourceMessage?.id ?? entry.run.inputId) : entry.message.id;
      items.push({
        kind: "entry",
        createdAt: entry.createdAt,
        seq: msgIndex.get(idForSeq) ?? index,
        entry,
      });
    });
    orchestratedBatches.forEach((batch) => {
      items.push({
        kind: "orch",
        createdAt: batch.createdAt,
        seq: batch.forkAt - 0.5,
        batch,
      });
    });
    delegations.forEach((batch, index) => {
      items.push({
        kind: "batch",
        createdAt: batch.createdAt,
        seq: batch.forkAt !== null ? batch.forkAt - 0.5 : book.messages.length + index,
        batch,
      });
    });
    items.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
    return items;
  }, [book.messages, timeline, orchestratedBatches, delegations]);
  const timelineCount = feed.length;

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const switched = lastThreadIdRef.current !== threadId;
    lastThreadIdRef.current = threadId;
    if ((switched || nearBottomRef.current) && (timelineCount > 0 || switched)) {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
    }
  }, [threadId, timelineCount]);

  const runBusy = (key: string, work: () => Promise<unknown>) => {
    if (busyRef.current.has(key)) return;
    busyRef.current.add(key);
    setBusyKeys((prev) => new Set(prev).add(key));
    void work()
      .catch(() => {})
      .finally(() => {
        busyRef.current.delete(key);
        setBusyKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      });
  };

  const running = book.runs.some(
    (run) => run.threadId === threadId && (run.status === "running" || run.status === "queued"),
  );
  const batchInFlight = (book.batches ?? []).some(
    (b) =>
      b.parentThreadId === threadId &&
      (b.status === "planning" ||
        b.status === "awaiting-approval" ||
        b.status === "executing" ||
        b.status === "critiquing" ||
        b.status === "synthesizing"),
  );
  const isSingleWriting = !teamOpen && isWritingRole(role);
  const effectiveTargetScene = book.scenes.find((s) => s.sceneId === targetSceneId) ?? book.scenes[0];
  const needsExistingScene = isSingleWriting && draftMode !== "create-scene";
  const canSend = Boolean(
    thread &&
      selectedModel &&
      draft.trim() &&
      !isSubmitting &&
      !running &&
      !batchInFlight &&
      thread.modelId === activeModelId &&
      catalogStatus === "ready" &&
      (!needsExistingScene || effectiveTargetScene),
  );
  const teamHasWriter = teamRoles.some((item) => isWritingRole(item));
  const voiceProfile = useMemo(
    () =>
      profileAuthorVoice({
        texts: book.scenes.map((s) => s.doc.text),
        sample: book.voice.sample,
        format: book.project.format,
      }),
    [book.scenes, book.voice.sample, book.project.format],
  );
  const canDelegate = Boolean(
    thread &&
      selectedModel &&
      draft.trim() &&
      !isSubmitting &&
      !running &&
      !batchInFlight &&
      teamRoles.length >= 1 &&
      teamRoles.length <= 6 &&
      thread.modelId === activeModelId &&
      catalogStatus === "ready",
  );

  const toggleTeamRole = (skill: DelegatableRole) => {
    setTeamRoles((prev) => {
      if (prev.includes(skill)) return prev.filter((item) => item !== skill);
      if (prev.length >= 6) return prev;
      return [...prev, skill];
    });
  };

  useEffect(() => {
    if (!teamMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || teamPopoverRef.current?.contains(target) || teamRowRef.current?.contains(target)) {
        return;
      }
      setTeamMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTeamMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [teamMenuOpen]);

  const submitIdea = () => {
    if (teamOpen) {
      if (!canDelegate || !thread || !selectedModel || !draft.trim()) return;
      setTeamMenuOpen(false);
      const { id } = thread;
      const goal = draft;
      const roles = [...teamRoles];
      const overrides: Partial<Record<DelegatableRole, string>> = {};
      for (const r of roles) {
        const chosen = roleModels[r];
        if (chosen && chosen !== selectedModel.id && catalog.models.some((x) => x.id === chosen)) {
          overrides[r] = chosen;
        }
      }
      const validFallback =
        fallbackModelId && catalog.models.some((x) => x.id === fallbackModelId)
          ? fallbackModelId
          : undefined;
      nearBottomRef.current = true;
      runBusy(`submit:${id}`, async () => {
        if (!(await notes.flush())) return;
        await dispatch({
          type: "orchestration.start",
          projectId,
          parentThreadId: id,
          coordinatorModelId: selectedModel.id,
          roles,
          depth: teamDepth,
          writingMode,
          ...(Object.keys(overrides).length > 0 ? { roleModels: overrides } : {}),
          ...(validFallback ? { fallbackModelId: validFallback } : {}),
          ...(requirePlanApproval ? { requirePlanApproval: true } : {}),
          ...(targetSceneId ? { targetSceneIds: [targetSceneId] } : {}),
          goal,
        });
        setTeamOpen(false);
        setTeamMenuOpen(false);
      });
      return;
    }
    if (!canSend || !thread || !selectedModel || !draft.trim()) return;
    const { id } = thread;
    const text = draft;
    nearBottomRef.current = true;
    runBusy(`submit:${id}`, async () => {
      if (!(await notes.flush())) return;
      if (isWritingRole(role)) {
        const target = draftMode === "create-scene" ? undefined : effectiveTargetScene;
        await dispatch({
          type: "draft.request",
          projectId,
          threadId: id,
          modelId: selectedModel.id,
          skill: role,
          mode: draftMode,
          ...(target ? { sceneId: target.sceneId, baseId: target.id } : {}),
          writingMode,
          instruction: text,
        });
        return;
      }
      await dispatch({
        type: "idea.submit",
        projectId,
        threadId: id,
        modelId: selectedModel.id,
        ...(role !== "discover" ? { skill: role } : {}),
        text,
      });
    });
  };

  const onModelChange = (nextModelId: string) => {
    if (!thread || !nextModelId) return;
    const { id } = thread;
    setPendingModels((prev) => ({ ...prev, [id]: nextModelId }));
    void dispatch({ type: "thread.model", projectId, threadId: id, modelId: nextModelId })
      .catch(() => {})
      .finally(() =>
        setPendingModels((prev) => {
          if (prev[id] !== nextModelId) return prev;
          const { [id]: _, ...rest } = prev;
          return rest;
        }),
      );
  };

  const decideCanon = (item: Canon, status: "approved" | "deprecated") =>
    runBusy(`canon:${item.id}`, () =>
      dispatch({ type: "canon.decide", projectId, entityId: item.id, version: item.version, status }),
    );

  const renderAttachments = (proposals: Canon[], changes: Change[], drafts: DraftProposal[] = []) => (
    <>
      {drafts.length > 0 && (
        <div className="conversation-section">
          <span className="conversation-label">
            {drafts.length === 1 ? "Manuscript draft" : `Manuscript drafts · ${drafts.length}`}
          </span>
          <ul className="conversation-list">
            {drafts.map((item) => (
              <li key={item.id}>
                <article className="conversation-card" aria-label={item.proposedTitle}>
                  <div className="conversation-card-head">
                    <span className="conversation-card-title">{item.proposedTitle}</span>
                    <span className="conversation-card-kind">{m.formatSkillRole(item.skill)}</span>
                    <span className="conversation-status" data-tone={item.status}>
                      {item.status}
                    </span>
                  </div>
                  <p className="conversation-desc">{item.beatSummary || item.rationale}</p>
                  {item.continuityWarnings.length > 0 && (
                    <p className="conversation-desc">
                      {item.continuityWarnings.length} continuity{" "}
                      {item.continuityWarnings.length === 1 ? "warning" : "warnings"} flagged.
                    </p>
                  )}
                  <div className="conversation-actions">
                    {onDraftReview && (
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="primary"
                        onClick={() => onDraftReview(item.id)}
                      >
                        <FileDiff size={13} aria-hidden="true" />
                        {item.status === "pending" ? "Review diff" : "Inspect draft"}
                      </button>
                    )}
                    {item.appliedSceneId && onOpenScene && (
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        onClick={() => {
                          if (item.appliedSceneId) onOpenScene(item.appliedSceneId);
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
      {proposals.length > 0 && (
        <div className="conversation-section">
          <span className="conversation-label">
            {proposals.some((item) => item.status === "proposed") ? "Canon proposals" : "Story bible"}
          </span>
          <ul className="conversation-list">
            {proposals.map((item) => {
              const busy = busyKeys.has(`canon:${item.id}`);
              const facts = m.keyedFacts(item.facts);
              const quote = item.quote.trim();
              const approve = item.status === "proposed" || item.status === "idea";
              const dismiss = approve;
              if (!approve) {
                return (
                  <li key={item.id}>
                    <article
                      className="conversation-card conversation-card-compact"
                      data-status={item.status}
                      aria-label={item.name}
                    >
                      <div className="conversation-compact-main">
                        <span className="conversation-card-title">{item.name}</span>
                        <span className="conversation-card-kind">{m.formatEntityKind(item.kind)}</span>
                        <span className="conversation-status" data-tone={item.status}>
                          {item.status === "locked" && <Lock size={10} aria-hidden="true" />}
                          {m.formatCanonStatus(item.status)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        onClick={() => onCanon(item.id)}
                      >
                        Open in story bible
                      </button>
                    </article>
                  </li>
                );
              }
              return (
                <li key={item.id}>
                  <article
                    className="conversation-card"
                    data-status={item.status}
                    aria-label={item.name}
                  >
                    <div className="conversation-card-head">
                      <span className="conversation-card-title">{item.name}</span>
                      <span className="conversation-card-kind">{m.formatEntityKind(item.kind)}</span>
                      <span className="conversation-status" data-tone={item.status}>
                        {item.status === "locked" && <Lock size={10} aria-hidden="true" />}
                        {m.formatCanonStatus(item.status)}
                      </span>
                    </div>
                    <p className="conversation-desc">{item.description}</p>
                    {facts.length > 0 && (
                      <ul className="conversation-facts">
                        {facts.map((f) => (
                          <li key={f.id} className="conversation-fact">
                            {f.label && <span className="conversation-fact-key">{f.label}:</span>}
                            {f.value}
                          </li>
                        ))}
                      </ul>
                    )}
                    {quote && <blockquote className="conversation-quote">“{quote}”</blockquote>}
                    <div className="conversation-actions">
                      {approve && (
                        <button
                          type="button"
                          className="conversation-btn"
                          data-variant="primary"
                          disabled={busy}
                          onClick={() => decideCanon(item, "approved")}
                        >
                          Approve
                        </button>
                      )}
                      {dismiss && (
                        <button
                          type="button"
                          className="conversation-btn"
                          disabled={busy}
                          onClick={() => decideCanon(item, "deprecated")}
                        >
                          Dismiss
                        </button>
                      )}
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        onClick={() => onCanon(item.id)}
                      >
                        {approve ? "Review" : "Open in story bible"}
                      </button>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {changes.length > 0 && (
        <div className="conversation-section">
          <span className="conversation-label">
            {changes.length === 1
              ? "Proposed scene change"
              : `Proposed scene changes · ${changes.length}`}
          </span>
          <ul className="conversation-list">
            {changes.map((item) => {
              const title = m.sceneTitleForChange(book, item);
              if (item.status !== "pending") {
                return (
                  <li key={item.id}>
                    <article className="conversation-card conversation-card-compact" aria-label={title}>
                      <div className="conversation-compact-main">
                        <span className="conversation-card-title">{title}</span>
                        <span className="conversation-diff conversation-diff-compact">
                          <del>{item.diagnostic.actual}</del>
                          <ArrowRight size={12} aria-hidden="true" />
                          <ins>{item.replacement}</ins>
                        </span>
                        <span className="conversation-status" data-tone={item.status}>
                          {m.formatChangeStatus(item.status)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="conversation-btn"
                        data-variant="ghost"
                        onClick={() => onChangeReview(item.id)}
                      >
                        <FileDiff size={13} aria-hidden="true" />
                        View diff
                      </button>
                    </article>
                  </li>
                );
              }
              return (
                <li key={item.id}>
                  <article className="conversation-card" aria-label={title}>
                    <div className="conversation-card-head">
                      <span className="conversation-card-title">{title}</span>
                      <span className="conversation-status" data-tone={item.status}>
                        {m.formatChangeStatus(item.status)}
                      </span>
                    </div>
                    <div className="conversation-diff">
                      <del>{item.diagnostic.actual}</del>
                      <ArrowRight size={13} aria-hidden="true" />
                      <ins>{item.replacement}</ins>
                    </div>
                    <p className="conversation-desc">{item.rationale}</p>
                    <div className="conversation-actions">
                      <button
                        type="button"
                        className="conversation-btn"
                        onClick={() => onChangeReview(item.id)}
                      >
                        <FileDiff size={13} aria-hidden="true" />
                        View diff
                      </button>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );

  const renderEntry = (entry: m.TimelineItem) => {
    if (entry.kind === "author-message") {
      return (
        <section key={entry.id} className="conversation-entry conversation-author">
          <div className="conversation-meta">
            <span className="conversation-role">
              <PenLine size={12} className="conversation-role-icon" aria-hidden="true" />
              Author
            </span>
            <span className="conversation-time">{m.formatTime(entry.createdAt)}</span>
          </div>
          <p className="conversation-body">{entry.message.text}</p>
        </section>
      );
    }

    if (entry.kind === "agent-message" || entry.run.status === "completed") {
      const isCheck = entry.run?.skill === "continuity-check";
      const RoleIcon = isCheck ? Scale : BookOpen;
      return (
        <section key={entry.id} className="conversation-entry conversation-agent">
          <div className="conversation-meta">
            <span className="conversation-role">
              <RoleIcon size={13} className="conversation-role-icon" aria-hidden="true" />
              {m.formatSkillRole(entry.run?.skill)}
            </span>
            {entry.run && (
              <span className="conversation-meta-model">
                {m.formatModelBadge(entry.run.modelId, catalog, remote)}
              </span>
            )}
            <span className="conversation-time">{m.formatTime(entry.createdAt)}</span>
          </div>
          {entry.kind === "agent-message" && !entry.changes.length && (
            <p className="conversation-body">{entry.message.text}</p>
          )}
          {renderAttachments(entry.proposals, entry.changes, entry.drafts)}
        </section>
      );
    }

    const { run, sourceMessage, proposals, changes, drafts } = entry;
    const modelText = m.formatModelBadge(run.modelId, catalog, remote);
    if (run.status === "running" || run.status === "queued") {
      const cancelling = busyKeys.has(`cancel:${run.id}`);
      return (
        <section key={entry.id} className="conversation-run" data-status="running" aria-live="polite">
          <div className="conversation-run-row">
            <span className="conversation-run-stage">
              <Loader2 size={14} className="conversation-spin" aria-hidden="true" />
              <span>{m.resolveActivityStage(run, progress)}</span>
            </span>
            <button
              type="button"
              className="conversation-btn"
              disabled={cancelling}
              onClick={() =>
                runBusy(`cancel:${run.id}`, () =>
                  dispatch({ type: "run.cancel", projectId, runId: run.id }),
                )
              }
            >
              {cancelling ? "Canceling…" : "Cancel"}
            </button>
          </div>
          <div className="conversation-meta">
            <span>
              {run.skill === "continuity-check" ? "Continuity check" : m.formatSkillRole(run.skill)}
            </span>
            <span className="conversation-meta-model">{modelText}</span>
          </div>
        </section>
      );
    }

    const retrying = busyKeys.has(`retry:${run.id}`);
    const StatusIcon = run.status === "cancelled" ? CircleSlash : CircleAlert;
    return (
      <section key={entry.id} className="conversation-run" data-status={run.status}>
        <div className="conversation-meta">
          <span className="conversation-role">
            <StatusIcon size={13} className="conversation-run-icon" aria-hidden="true" />
            {m.formatRunStatus(run.status)}
          </span>
          <span className="conversation-meta-model">{modelText}</span>
          <span className="conversation-time">{m.formatTime(run.finishedAt ?? run.createdAt)}</span>
        </div>
        <p className="conversation-run-copy">{m.resolveRunFailureCopy(run)}</p>
        <div className="conversation-actions">
          {m.isCreativeSkill(run.skill) && sourceMessage && (
            <>
              <button
                type="button"
                className="conversation-btn"
                disabled={!selectedModel || retrying}
                title={selectedModel ? undefined : "Select a model below to retry"}
                onClick={() => {
                  if (!thread || !selectedModel || !m.isCreativeSkill(run.skill)) return;
                  nearBottomRef.current = true;
                  const retrySkill = run.skill;
                  runBusy(`retry:${run.id}`, () =>
                    dispatch({
                      type: "idea.submit",
                      projectId,
                      threadId: thread.id,
                      modelId: selectedModel.id,
                      ...(retrySkill !== "discover" ? { skill: retrySkill } : {}),
                      text: sourceMessage.text,
                    }),
                  );
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
                {retrying ? "Retrying…" : "Retry"}
              </button>
              <button
                type="button"
                className="conversation-btn"
                data-variant="ghost"
                onClick={() => {
                  if (!thread) return;
                  notes.edit(thread, sourceMessage.text);
                  textareaRef.current?.focus();
                }}
              >
                Edit note
              </button>
            </>
          )}
          {run.status === "failed" && (
            <button
              type="button"
              className="conversation-btn"
              data-variant="ghost"
              onClick={() => onSettings("providers")}
            >
              Provider settings
            </button>
          )}
        </div>
        {renderAttachments(proposals, changes, drafts)}
      </section>
    );
  };

  const renderDelegationBatch = (batch: DelegationBatch) => {
    const cancellingBatch = busyKeys.has(`cancel-batch:${batch.batchId}`);
    return (
      <section
        key={`batch:${batch.batchId}`}
        className="conversation-entry conversation-delegation"
        aria-label={`Delegated team batch (${batch.branches.length} partners)`}
        aria-live={batch.status === "running" ? "polite" : undefined}
      >
        <div className="conversation-meta">
          <span className="conversation-role">
            <GitBranch size={13} className="conversation-role-icon" aria-hidden="true" />
            Delegated team · {batch.branches.length} partners
          </span>
          <span className="conversation-status" data-tone={batch.status}>
            {batch.status === "running"
              ? "Running"
              : batch.status === "completed"
                ? "Completed"
                : batch.status === "partial"
                  ? "Partial"
                  : batch.status === "failed"
                    ? "Failed"
                    : batch.status === "interrupted"
                      ? "Interrupted"
                      : "Canceled"}
          </span>
          <span className="conversation-time">{m.formatTime(batch.createdAt)}</span>
        </div>
        {batch.prompt && <blockquote className="conversation-quote">“{batch.prompt}”</blockquote>}
        <ul className="conversation-delegation-list">
          {batch.branches.map((branch) => {
            const isRunning = branch.runStatus === "running";
            const cancelling = branch.runId ? busyKeys.has(`cancel:${branch.runId}`) : false;
            const stage =
              isRunning && branch.runId
                ? (progress[branch.runId] ??
                  m.resolveActivityStage(
                    {
                      id: branch.runId,
                      threadId: branch.threadId,
                      modelId: branch.modelId ?? "",
                      skill: branch.role,
                      createdAt: branch.createdAt,
                      status: "running",
                      error: null,
                      finishedAt: null,
                      inputId: branch.runId,
                    },
                    progress,
                  ))
                : null;
            return (
              <li key={branch.threadId} className="conversation-card">
                <div className="conversation-card-head">
                  <span className="conversation-card-title">{m.formatSkillRole(branch.role)}</span>
                  {branch.proposalCount > 0 && (
                    <span className="conversation-card-kind">
                      {branch.proposalCount} {branch.proposalCount === 1 ? "proposal" : "proposals"}
                    </span>
                  )}
                  <span className="conversation-status" data-tone={branch.runStatus ?? "completed"}>
                    {isRunning && <Loader2 size={10} className="conversation-spin" aria-hidden="true" />}
                    {branch.runStatus ? m.formatRunStatus(branch.runStatus) : "Ready"}
                  </span>
                </div>
                {stage && <p className="conversation-desc">{stage}</p>}
                {!stage && branch.runStatus === "failed" && branch.error && (
                  <p className="conversation-desc">{branch.error}</p>
                )}
                {!stage && !(branch.runStatus === "failed" && branch.error) && branch.replyExcerpt && (
                  <p className="conversation-desc">{branch.replyExcerpt}</p>
                )}
                {!stage && !branch.replyExcerpt && branch.runStatus !== "failed" && branch.error && (
                  <p className="conversation-desc">{branch.error}</p>
                )}
                <div className="conversation-actions">
                  <button
                    type="button"
                    className="conversation-btn"
                    aria-label={`Open ${m.formatSkillRole(branch.role)} branch`}
                    onClick={() => onSelect(branch.threadId)}
                  >
                    Open branch
                    <ArrowRight size={12} aria-hidden="true" />
                  </button>
                  {isRunning && branch.runId && (
                    <button
                      type="button"
                      className="conversation-btn"
                      data-variant="ghost"
                      disabled={cancelling}
                      onClick={() => {
                        const runId = branch.runId;
                        if (!runId) return;
                        runBusy(`cancel:${runId}`, () =>
                          dispatch({ type: "run.cancel", projectId, runId }),
                        );
                      }}
                    >
                      {cancelling ? "Canceling…" : "Cancel"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {batch.activeRunIds.length > 0 && (
          <div className="conversation-actions">
            <button
              type="button"
              className="conversation-btn"
              disabled={cancellingBatch}
              onClick={() =>
                runBusy(`cancel-batch:${batch.batchId}`, () =>
                  Promise.all(
                    batch.activeRunIds.map((runId) =>
                      dispatch({ type: "run.cancel", projectId, runId }),
                    ),
                  ),
                )
              }
            >
              {cancellingBatch ? "Canceling…" : "Cancel active branches"}
            </button>
          </div>
        )}
      </section>
    );
  };

  return (
    <section className="conversation-pane" aria-label="Creative thread">
      <header className="conversation-header">
        <label className="conversation-sr-only" htmlFor={threadSelectId}>
          Thread
        </label>
        <div className="conversation-select-box">
          <select
            id={threadSelectId}
            className="conversation-select conversation-thread-select"
            value={thread?.id ?? ""}
            disabled={book.threads.length === 0}
            onChange={(e) => e.target.value && onSelect(e.target.value)}
          >
            {book.threads.length === 0 ? (
              <option value="">No threads yet</option>
            ) : (
              <>
                {!thread && (
                  <option value="" disabled>
                    Select a thread…
                  </option>
                )}
                {listedThreads.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </>
            )}
          </select>
          <ChevronDown size={14} className="conversation-chevron" aria-hidden="true" />
        </div>
        <button
          type="button"
          className="conversation-icon-btn"
          aria-label="New thread"
          title="New thread"
          onClick={onNew}
        >
          <Plus size={15} strokeWidth={2} aria-hidden="true" />
        </button>
      </header>

      {parentThread && (
        <div className="conversation-lineage-bar">
          <button
            type="button"
            className="conversation-lineage-back"
            onClick={() => onSelect(parentThread.id)}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>Back to {parentThread.title}</span>
          </button>
          {thread?.delegated && (
            <span className="conversation-card-kind">
              {m.formatSkillRole(thread.delegated.role)} branch
            </span>
          )}
        </div>
      )}

      <div
        ref={transcriptRef}
        className="conversation-transcript"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        }}
      >
        <div className="conversation-transcript-inner">
          {!thread || timelineCount === 0 ? (
            <div className="conversation-empty">
              <Feather
                size={18}
                strokeWidth={1.75}
                className="conversation-empty-icon"
                aria-hidden="true"
              />
              <h2>{thread ? "What’s on your mind?" : "Start a creative thread"}</h2>
              <p>
                {thread
                  ? "Share a fragment, a character, or a question. Your original note stays here. You choose what becomes canon."
                  : "Keep rough notes, character sketches, and questions here. Nothing enters canon or your manuscript until you approve it."}
              </p>
              {!thread && (
                <button type="button" className="conversation-btn" onClick={onNew}>
                  Create thread
                </button>
              )}
            </div>
          ) : (
            feed.map((item) =>
              item.kind === "entry" ? (
                renderEntry(item.entry)
              ) : item.kind === "orch" ? (
                <OrchestrationBatchCard
                  key={`orch:${item.batch.id}`}
                  book={book}
                  batch={item.batch}
                  catalog={catalog}
                  progress={progress}
                  previews={previews}
                  remote={remote}
                  busyKeys={busyKeys}
                  runBusy={runBusy}
                  dispatch={dispatch}
                  onSelectThread={onSelect}
                  onDraftReview={(proposalId) => onDraftReview?.(proposalId)}
                  onOpenScene={onOpenScene}
                  onCanon={onCanon}
                />
              ) : (
                renderDelegationBatch(item.batch)
              ),
            )
          )}
        </div>
      </div>

      <div className="conversation-composer-wrap">
        <form
          className="conversation-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submitIdea();
          }}
        >
          <label className="conversation-sr-only" htmlFor={ideaInputId}>
            Story idea
          </label>
          <div className="conversation-role-row" ref={teamRowRef}>
            {!teamOpen ? (
              <>
                <label className="conversation-role-label" htmlFor={roleSelectId}>
                  Partner
                </label>
                <div className="conversation-select-box conversation-role-box">
                  <select
                    id={roleSelectId}
                    aria-label="Creative partner"
                    className="conversation-select conversation-role-select"
                    value={role}
                    disabled={!thread || isSubmitting}
                    onChange={(e) => {
                      const next = e.target.value as DelegatableRole;
                      setRole(next);
                      const firstScene = book.scenes[0];
                      if (next === "scene-reviser" && firstScene) {
                        setDraftMode("revise-scene");
                        if (!targetSceneId) setTargetSceneId(firstScene.sceneId);
                      }
                    }}
                  >
                    <optgroup label="Editorial & Canon">
                      {m.CREATIVE_ROLES.map((item) => (
                        <option key={item.skill} value={item.skill}>
                          {item.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Manuscript Writing">
                      {m.WRITING_ROLES.map((item) => (
                        <option key={item.skill} value={item.skill}>
                          {item.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <ChevronDown size={13} className="conversation-chevron" aria-hidden="true" />
                </div>
              </>
            ) : (
              <button
                type="button"
                className="conversation-team-summary"
                aria-expanded={teamMenuOpen}
                disabled={!thread || isSubmitting}
                onClick={() => setTeamMenuOpen((open) => !open)}
              >
                <span>
                  {teamRoles.length === 0
                    ? "Choose partners…"
                    : teamRoles
                        .slice(0, 2)
                        .map((skill) => m.formatSkillRole(skill))
                        .join(", ") + (teamRoles.length > 2 ? ` +${teamRoles.length - 2}` : "")}
                </span>
                {teamDepth === "deep" && <span className="conversation-team-tag">Deep</span>}
                {requirePlanApproval && <span className="conversation-team-tag">Plan</span>}
                <ChevronDown size={12} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="conversation-btn conversation-team-toggle"
              data-active={teamOpen}
              aria-pressed={teamOpen}
              disabled={!thread || isSubmitting}
              title="Run a coordinated Lead Editor team"
              onClick={() => {
                if (teamOpen) {
                  setTeamOpen(false);
                  setTeamMenuOpen(false);
                } else {
                  setTeamOpen(true);
                  setTeamMenuOpen(true);
                }
              }}
            >
              <Users size={13} aria-hidden="true" />
              Team
            </button>
            {thread && draft && notes.failed !== thread.id && (
              <span className="note-status">{notes.pending(thread.id) ? "Saving…" : "Saved"}</span>
            )}
          </div>
          {isSingleWriting && (
            <div className="conversation-single-write-bar">
              <fieldset className="conversation-team-seg" aria-label="Draft target mode">
                <button
                  type="button"
                  aria-pressed={draftMode === "create-scene"}
                  onClick={() => setDraftMode("create-scene")}
                >
                  New
                </button>
                <button
                  type="button"
                  aria-pressed={draftMode === "revise-scene"}
                  disabled={book.scenes.length === 0}
                  onClick={() => setDraftMode("revise-scene")}
                >
                  Revise
                </button>
                <button
                  type="button"
                  aria-pressed={draftMode === "expand-scene"}
                  disabled={book.scenes.length === 0}
                  onClick={() => setDraftMode("expand-scene")}
                >
                  Expand
                </button>
              </fieldset>
              {draftMode !== "create-scene" && book.scenes.length > 0 && (
                <select
                  aria-label="Target scene"
                  className="conversation-routing-select"
                  value={effectiveTargetScene?.sceneId ?? ""}
                  onChange={(e) => setTargetSceneId(e.target.value)}
                >
                  {book.scenes.map((sceneItem) => (
                    <option key={sceneItem.sceneId} value={sceneItem.sceneId}>
                      {sceneItem.title}
                    </option>
                  ))}
                </select>
              )}
              <fieldset className="conversation-team-seg" aria-label="Writing commit mode">
                <button
                  type="button"
                  aria-pressed={writingMode === "propose"}
                  onClick={() => setWritingMode("propose")}
                >
                  Stage diff
                </button>
                <button
                  type="button"
                  aria-pressed={writingMode === "direct-commit"}
                  onClick={() => setWritingMode("direct-commit")}
                >
                  Direct
                </button>
              </fieldset>
            </div>
          )}
          {teamOpen && teamMenuOpen && (
            <div
              ref={teamPopoverRef}
              className="conversation-team-popover"
              role="dialog"
              aria-label="Lead Editor orchestration team"
            >
              <div className="conversation-team-popover-head">
                <span className="conversation-card-title">Team setup</span>
                <button
                  type="button"
                  className="conversation-btn"
                  data-variant="ghost"
                  onClick={() => setTeamMenuOpen(false)}
                >
                  Done
                </button>
              </div>
              <div className="conversation-team-group">
                <span className="conversation-label">Editorial</span>
                <div className="conversation-team-pills">
                  {m.CREATIVE_ROLES.map((item) => {
                    const picked = teamRoles.includes(item.skill);
                    const maxed = !picked && teamRoles.length >= 6;
                    return (
                      <button
                        key={item.skill}
                        type="button"
                        className="conversation-team-pill"
                        aria-pressed={picked}
                        disabled={maxed || isSubmitting}
                        onClick={() => toggleTeamRole(item.skill)}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="conversation-team-group">
                <span className="conversation-label">Writing</span>
                <div className="conversation-team-pills">
                  {m.WRITING_ROLES.map((item) => {
                    const picked = teamRoles.includes(item.skill);
                    const maxed = !picked && teamRoles.length >= 6;
                    return (
                      <button
                        key={item.skill}
                        type="button"
                        className="conversation-team-pill"
                        aria-pressed={picked}
                        disabled={maxed || isSubmitting}
                        onClick={() => toggleTeamRole(item.skill)}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="conversation-team-controls">
                <fieldset className="conversation-team-seg" aria-label="Orchestration depth">
                  <button
                    type="button"
                    aria-pressed={teamDepth === "quick"}
                    onClick={() => setTeamDepth("quick")}
                  >
                    Quick
                  </button>
                  <button
                    type="button"
                    aria-pressed={teamDepth === "deep"}
                    onClick={() => setTeamDepth("deep")}
                  >
                    Deep
                  </button>
                </fieldset>
                {teamHasWriter && (
                  <fieldset className="conversation-team-seg" aria-label="Team writing mode">
                    <button
                      type="button"
                      aria-pressed={writingMode === "propose"}
                      onClick={() => setWritingMode("propose")}
                    >
                      Stage diff
                    </button>
                    <button
                      type="button"
                      aria-pressed={writingMode === "direct-commit"}
                      onClick={() => setWritingMode("direct-commit")}
                    >
                      Direct
                    </button>
                  </fieldset>
                )}
                <button
                  type="button"
                  className="conversation-team-pill"
                  aria-pressed={requirePlanApproval}
                  onClick={() => setRequirePlanApproval((v) => !v)}
                >
                  Review plan first
                </button>
              </div>
              <details className="conversation-team-advanced">
                <summary className="conversation-team-advanced-summary">
                  <span>More options</span>
                  <span className="conversation-card-kind">
                    {Object.values(roleModels).some(Boolean) || fallbackModelId || targetSceneId
                      ? "Customized"
                      : "Scene, models, voice"}
                  </span>
                </summary>
                <div className="conversation-routing-list">
                  {book.scenes.length > 0 && (
                    <label className="conversation-routing-row">
                      <span>Focus scene</span>
                      <select
                        aria-label="Focus scene (optional)"
                        className="conversation-routing-select"
                        value={targetSceneId}
                        onChange={(e) => setTargetSceneId(e.target.value)}
                      >
                        <option value="">All scenes (auto-select)</option>
                        {book.scenes.map((sceneItem) => (
                          <option key={sceneItem.sceneId} value={sceneItem.sceneId}>
                            {sceneItem.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {teamRoles.map((skill) => (
                    <label key={skill} className="conversation-routing-row">
                      <span>{m.formatSkillRole(skill)}</span>
                      <select
                        className="conversation-routing-select"
                        aria-label={`Model for ${m.formatSkillRole(skill)}`}
                        value={roleModels[skill] ?? ""}
                        onChange={(e) =>
                          setRoleModels((prev) => ({
                            ...prev,
                            [skill]: e.target.value || undefined,
                          }))
                        }
                      >
                        <option value="">Same as Lead Editor</option>
                        {catalog.models.map((modelItem) => (
                          <option key={modelItem.id} value={modelItem.id}>
                            {m.formatModelOptionLabel(modelItem, remote)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <label className="conversation-routing-row">
                    <span>Fallback on limit</span>
                    <select
                      className="conversation-routing-select"
                      aria-label="Fallback model on quota or rate limit"
                      value={fallbackModelId}
                      onChange={(e) => setFallbackModelId(e.target.value)}
                    >
                      <option value="">None</option>
                      {catalog.models.map((modelItem) => (
                        <option key={modelItem.id} value={modelItem.id}>
                          {m.formatModelOptionLabel(modelItem, remote)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {voiceProfile && (
                    <p className="conversation-team-hint" title={voiceProfile.traits.join(" · ")}>
                      Voice: {voiceProfile.summary}
                    </p>
                  )}
                </div>
              </details>
            </div>
          )}
          {thread && notes.failed === thread.id && (
            <div className="note-status">
              Your draft is still here.
              <button
                type="button"
                className="conversation-link"
                onClick={() =>
                  runBusy("recover", async () => {
                    const id = await notes.recover(thread);
                    if (id) onSelect(id);
                  })
                }
              >
                Save in a new thread
              </button>
            </div>
          )}
          <textarea
            ref={textareaRef}
            id={ideaInputId}
            className="conversation-textarea"
            rows={2}
            maxLength={32000}
            placeholder={
              thread
                ? "Write an idea, character note, or scene fragment…"
                : "Create or select a thread to write…"
            }
            value={draft}
            disabled={!thread || isSubmitting}
            onChange={(e) => thread && notes.edit(thread, e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                if (teamOpen ? canDelegate : canSend) submitIdea();
              }
            }}
          />
          <div className="conversation-controls">
            <label className="conversation-sr-only" htmlFor={modelSelectId}>
              Model
            </label>
            <ModelPicker
              id={modelSelectId}
              catalog={catalog}
              catalogStatus={catalogStatus}
              activeModelId={activeModelId}
              selectedModel={selectedModel}
              isUnavailable={isUnavailable}
              remote={remote}
              disabled={!thread || isSubmitting}
              onSelect={onModelChange}
              onOpenSettings={onSettings}
            />
            <button
              type="button"
              className="conversation-icon-btn"
              aria-label="Provider settings"
              title="Provider settings"
              onClick={() => onSettings("providers")}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
            <button
              type="submit"
              className="conversation-btn conversation-send"
              data-variant="primary"
              disabled={teamOpen ? !canDelegate : !canSend}
            >
              {teamOpen
                ? `Run team (${teamRoles.length})`
                : isSingleWriting
                  ? writingMode === "direct-commit"
                    ? "Draft & commit"
                    : "Draft proposal"
                  : "Send idea"}
            </button>
          </div>
          <div className="conversation-disclosure">
            {notice.tone === "external" && (
              <Globe size={13} className="conversation-disclosure-icon" aria-hidden="true" />
            )}
            {notice.tone === "local" && (
              <Laptop size={13} className="conversation-disclosure-icon" aria-hidden="true" />
            )}
            <span>
              {notice.text}
              {notice.showSettings && (
                <button
                  type="button"
                  className="conversation-link"
                  onClick={() => onSettings("providers")}
                >
                  Open settings
                </button>
              )}
            </span>
          </div>
        </form>
      </div>
    </section>
  );
}
