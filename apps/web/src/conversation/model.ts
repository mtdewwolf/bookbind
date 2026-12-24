import { type Canon, currentCanon, type Fact } from "@bookbind/core";
import type {
  Catalog,
  Change,
  DelegatableRole,
  DraftProposal,
  Message,
  Model,
  Run,
  Snapshot,
  Thread,
  WritingSkill,
} from "@bookbind/core/protocol";

export type TimelineItem =
  | {
      kind: "author-message";
      id: string;
      createdAt: number;
      message: Message;
      run: Run | undefined;
    }
  | {
      kind: "agent-message";
      id: string;
      createdAt: number;
      message: Message;
      run: Run | undefined;
      proposals: Canon[];
      changes: Change[];
      drafts: DraftProposal[];
    }
  | {
      kind: "run-state";
      id: string;
      createdAt: number;
      run: Run;
      sourceMessage: Message | undefined;
      proposals: Canon[];
      changes: Change[];
      drafts: DraftProposal[];
    };

export type ContextNotice = {
  tone: "unselected" | "local" | "external" | "unavailable";
  text: string;
  showSettings: boolean;
};

const PROVIDER_LABELS: Record<Model["provider"], string> = {
  antigravity: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  gemini: "Gemini",
  acp: "ACP",
  local: "Offline",
};

const PROVIDER_ORDER: readonly Model["provider"][] = [
  "antigravity",
  "codex",
  "opencode",
  "gemini",
  "acp",
  "local",
];

export type ModelGroup = {
  provider: Model["provider"];
  label: string;
  models: Model[];
};

export function providerLabel(provider: Model["provider"]): string {
  return PROVIDER_LABELS[provider];
}

export function providerGroupLabel(provider: Model["provider"], remote = false): string {
  switch (provider) {
    case "antigravity":
      return "Antigravity · Google ACP";
    case "codex":
      return "Codex · ChatGPT subscription";
    case "opencode":
      return "OpenCode Go";
    case "gemini":
      return "Google Gemini";
    case "acp":
      return "ACP Agents";
    case "local":
      return remote ? "Server rules (non-AI)" : "On-device (non-AI)";
  }
}

export function groupCatalogModels(models: readonly Model[], remote = false): ModelGroup[] {
  const byProvider = new Map<Model["provider"], Model[]>();
  for (const item of models) {
    const list = byProvider.get(item.provider);
    if (list) list.push(item);
    else byProvider.set(item.provider, [item]);
  }
  const groups: ModelGroup[] = [];
  for (const provider of PROVIDER_ORDER) {
    const list = byProvider.get(provider);
    if (list && list.length > 0) {
      groups.push({ provider, label: providerGroupLabel(provider, remote), models: list });
    }
  }
  return groups;
}

export function isLocalModel(model: Pick<Model, "id" | "provider">): boolean {
  return model.provider === "local" || model.id === "local:rules";
}

export function formatModelOptionLabel(model: Model, remote = false): string {
  if (isLocalModel(model)) return remote ? "Server rules (non-AI)" : "Offline rules (non-AI)";
  const prefix = providerLabel(model.provider);
  if (model.name.toLowerCase().startsWith(prefix.toLowerCase())) {
    return model.name;
  }
  return `${prefix} · ${model.name}`;
}

export function formatGroupedModelLabel(model: Model, remote = false): string {
  if (isLocalModel(model)) return remote ? "Server rules (non-AI)" : "Offline rules (non-AI)";
  return model.name;
}

export function formatModelBadge(modelId: string, catalog: Catalog, remote = false): string {
  if (modelId === "local:rules") return remote ? "Server rules (non-AI)" : "Offline rules (non-AI)";
  const match = catalog.models.find((entry) => entry.id === modelId);
  if (match) {
    return isLocalModel(match) ? `${match.name} (non-AI)` : match.name;
  }
  const colon = modelId.indexOf(":");
  return colon >= 0 ? modelId.slice(colon + 1) : modelId;
}

export function resolveSelectedModel(
  thread: Thread | undefined,
  pendingModelId: string | undefined,
  catalog: Catalog,
): { activeModelId: string; selectedModel: Model | undefined; isUnavailable: boolean } {
  const activeModelId = pendingModelId ?? thread?.modelId ?? "";
  if (!activeModelId) {
    return { activeModelId: "", selectedModel: undefined, isUnavailable: false };
  }
  const selectedModel = catalog.models.find((entry) => entry.id === activeModelId);
  return {
    activeModelId,
    selectedModel,
    isUnavailable: !selectedModel,
  };
}

export function describeContextNotice(
  thread: Thread | undefined,
  activeModelId: string,
  selectedModel: Model | undefined,
  catalog: Catalog,
  remote = false,
): ContextNotice {
  const hasExternalModels = catalog.models.some((entry) => !isLocalModel(entry));
  if (!thread) {
    return {
      tone: "unselected",
      text: "Create or select a thread to capture ideas.",
      showSettings: false,
    };
  }
  if (!activeModelId) {
    return {
      tone: "unselected",
      text: hasExternalModels
        ? "Choose a model before sending. Paid AI models are never selected automatically."
        : "Choose rule-based matching or connect an AI provider in settings.",
      showSettings: !hasExternalModels,
    };
  }
  if (!selectedModel) {
    return {
      tone: "unavailable",
      text: `${formatModelBadge(activeModelId, catalog, remote)} is unavailable. Pick another model or check settings.`,
      showSettings: true,
    };
  }
  if (isLocalModel(selectedModel)) {
    return {
      tone: "local",
      text: remote
        ? "Non-AI matching runs on the remote server that stores this book."
        : "Offline non-AI matching runs on this device.",
      showSettings: false,
    };
  }
  return {
    tone: "external",
    text: `${providerLabel(selectedModel.provider)} receives your note, book title and format, recent turns with this model, voice sample and guidance, and approved canon.`,
    showSettings: false,
  };
}

export function formatEntityKind(kind: Canon["kind"]): string {
  return kind.charAt(0).toUpperCase() + kind.slice(1);
}

export function formatCanonStatus(status: Canon["status"]): string {
  switch (status) {
    case "idea":
      return "Idea";
    case "proposed":
      return "Proposed";
    case "approved":
      return "Approved";
    case "locked":
      return "Locked";
    case "disputed":
      return "Disputed";
    case "deprecated":
      return "Dismissed";
  }
}

export function formatFact(item: Fact): { label: string | null; value: string } {
  if (item.key === "detail") return { label: null, value: item.value };
  return { label: item.key.charAt(0).toUpperCase() + item.key.slice(1), value: item.value };
}

export function keyedFacts(
  facts: readonly Fact[],
): Array<{ id: string; label: string | null; value: string }> {
  const seen = new Map<string, number>();
  return facts.map((item) => {
    const base = `${item.key}:${item.value}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { id: count === 1 ? base : `${base}#${count}`, ...formatFact(item) };
  });
}

export function formatChangeStatus(status: Change["status"]): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "accepted":
      return "Accepted";
    case "rejected":
      return "Rejected";
    case "outdated":
      return "Outdated";
  }
}

export function formatRunStatus(status: Run["status"]): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "In progress";
    case "cancelled":
      return "Canceled";
    case "interrupted":
      return "Interrupted";
    case "failed":
      return "Run failed";
    case "completed":
      return "Completed";
  }
}

export function formatTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
      new Date(timestamp),
    );
  } catch {
    return "";
  }
}

export const CREATIVE_ROLES: ReadonlyArray<{
  skill: "discover" | "story-architect" | "worldbuild" | "character-forge" | "reader-simulation";
  label: string;
}> = [
  { skill: "discover", label: "Story partner" },
  { skill: "story-architect", label: "Story architect" },
  { skill: "worldbuild", label: "Worldbuilder" },
  { skill: "character-forge", label: "Character dev" },
  { skill: "reader-simulation", label: "Beta reader" },
];

export const WRITING_ROLES: ReadonlyArray<{
  skill: WritingSkill;
  label: string;
}> = [
  { skill: "scene-writer", label: "Scene writer" },
  { skill: "chapter-writer", label: "Chapter writer" },
  { skill: "scene-reviser", label: "Scene reviser" },
];

export const ORCHESTRATION_ROLES: ReadonlyArray<{
  skill: DelegatableRole;
  label: string;
  group: "editorial" | "writing";
}> = [
  { skill: "story-architect", label: "Story architect", group: "editorial" },
  { skill: "worldbuild", label: "Worldbuilder", group: "editorial" },
  { skill: "character-forge", label: "Character dev", group: "editorial" },
  { skill: "reader-simulation", label: "Beta reader", group: "editorial" },
  { skill: "discover", label: "Story partner", group: "editorial" },
  { skill: "scene-writer", label: "Scene writer", group: "writing" },
  { skill: "chapter-writer", label: "Chapter writer", group: "writing" },
  { skill: "scene-reviser", label: "Scene reviser", group: "writing" },
];

export function isWritingSkill(skill: Run["skill"] | undefined): skill is WritingSkill {
  return skill === "scene-writer" || skill === "chapter-writer" || skill === "scene-reviser";
}

export function isCreativeSkill(
  skill: Run["skill"] | undefined,
): skill is "discover" | "story-architect" | "worldbuild" | "character-forge" | "reader-simulation" {
  return (
    skill === "discover" ||
    skill === "story-architect" ||
    skill === "worldbuild" ||
    skill === "character-forge" ||
    skill === "reader-simulation"
  );
}

export function resolveActivityStage(run: Run, progress: Record<string, string>): string {
  const stage = progress[run.id]?.trim();
  if (stage) return stage;
  if (run.status === "queued") return "Queued in orchestration lane…";
  switch (run.skill) {
    case "continuity-check":
      return "Checking scene continuity…";
    case "prose-refine":
      return "Reviewing scene prose…";
    case "dialogue-review":
      return "Reviewing scene dialogue…";
    case "story-architect":
      return "Shaping story structure…";
    case "worldbuild":
      return "Developing world details…";
    case "character-forge":
      return "Exploring character depth…";
    case "reader-simulation":
      return "Reading as a first-time reader…";
    case "lead-editor-plan":
      return "Lead Editor decomposing briefs…";
    case "lead-editor-critique":
      return "Lead Editor pressure-testing outputs…";
    case "lead-editor-synthesize":
      return "Lead Editor synthesizing findings…";
    case "scene-writer":
      return "Drafting scene prose…";
    case "chapter-writer":
      return "Drafting chapter prose…";
    case "scene-reviser":
      return "Revising scene prose…";
    default:
      return "Reading your note…";
  }
}

export function formatSkillRole(skill: Run["skill"] | undefined): string {
  switch (skill) {
    case "continuity-check":
      return "Continuity";
    case "prose-refine":
      return "Prose editor";
    case "dialogue-review":
      return "Dialogue editor";
    case "story-architect":
      return "Story architect";
    case "worldbuild":
      return "Worldbuilder";
    case "character-forge":
      return "Character dev";
    case "reader-simulation":
      return "Beta reader";
    case "lead-editor-plan":
    case "lead-editor-critique":
    case "lead-editor-synthesize":
      return "Lead Editor";
    case "scene-writer":
      return "Scene writer";
    case "chapter-writer":
      return "Chapter writer";
    case "scene-reviser":
      return "Scene reviser";
    default:
      return "Story partner";
  }
}

export function resolveRunFailureCopy(run: Run): string {
  if (run.error?.trim()) return run.error.trim();
  if (run.status === "cancelled") return "Stopped before finishing. Your note is preserved.";
  if (run.status === "interrupted") return "Interrupted before finishing. Your note is preserved.";
  return "Could not complete this run. Your note is preserved.";
}

function collectProposals(
  sourceIds: readonly string[],
  canonBySourceId: ReadonlyMap<string, Canon[]>,
  claimedCanonIds: Set<string>,
): Canon[] {
  const items: Canon[] = [];
  for (const sourceId of sourceIds) {
    const linked = canonBySourceId.get(sourceId);
    if (!linked) continue;
    for (const entry of linked) {
      if (claimedCanonIds.has(entry.id)) continue;
      claimedCanonIds.add(entry.id);
      items.push(entry);
    }
  }
  return items;
}

export function buildThreadTimeline(book: Snapshot, threadId: string | undefined): TimelineItem[] {
  if (!threadId) return [];

  const threadMessages = book.messages
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => message.threadId === threadId)
    .sort((a, b) => {
      if (a.message.createdAt !== b.message.createdAt) {
        return a.message.createdAt - b.message.createdAt;
      }
      if (a.message.role !== b.message.role) {
        return a.message.role === "author" ? -1 : 1;
      }
      return a.index - b.index;
    });

  const threadRuns = book.runs
    .map((run, index) => ({ run, index }))
    .filter(({ run }) => run.threadId === threadId)
    .sort((a, b) =>
      a.run.createdAt !== b.run.createdAt ? a.run.createdAt - b.run.createdAt : a.index - b.index,
    );

  const runsById = new Map<string, Run>();
  const runOrderById = new Map<string, number>();
  threadRuns.forEach(({ run }, idx) => {
    runsById.set(run.id, run);
    runOrderById.set(run.id, idx);
  });

  const authorByRunId = new Map<string, Message>();
  const authorById = new Map<string, Message>();
  const agentByRunId = new Map<string, Message>();
  for (const { message } of threadMessages) {
    if (message.role === "author") {
      authorByRunId.set(message.runId, message);
      authorById.set(message.id, message);
    } else {
      agentByRunId.set(message.runId, message);
    }
  }

  const latestCanon = currentCanon(book.canon).sort((a, b) =>
    a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.name.localeCompare(b.name),
  );
  const canonBySourceId = new Map<string, Canon[]>();
  for (const entry of latestCanon) {
    if (!entry.sourceId) continue;
    const list = canonBySourceId.get(entry.sourceId);
    if (list) list.push(entry);
    else canonBySourceId.set(entry.sourceId, [entry]);
  }

  const changesByRunId = new Map<string, Change[]>();
  for (const item of book.changes) {
    const list = changesByRunId.get(item.runId);
    if (list) list.push(item);
    else changesByRunId.set(item.runId, [item]);
  }

  const draftsByRunId = new Map<string, DraftProposal[]>();
  for (const item of book.draftProposals ?? []) {
    const list = draftsByRunId.get(item.runId);
    if (list) list.push(item);
    else draftsByRunId.set(item.runId, [item]);
  }

  const orchestratedBatchIds = new Set(
    (book.batches ?? []).filter((batch) => batch.parentThreadId === threadId).map((batch) => batch.id),
  );
  const isOrchestratorInternalRun = (run: Run | undefined): boolean =>
    Boolean(
      run?.batchId &&
        orchestratedBatchIds.has(run.batchId) &&
        (run.skill === "lead-editor-plan" ||
          run.skill === "lead-editor-critique" ||
          run.skill === "lead-editor-synthesize"),
    );

  const claimedCanonIds = new Set<string>();
  const claimedChangeRunIds = new Set<string>();
  const claimedDraftRunIds = new Set<string>();

  type OrderedEntry = {
    createdAt: number;
    runOrder: number;
    priority: number;
    seq: number;
    item: TimelineItem;
  };
  const entries: OrderedEntry[] = [];
  let seq = 0;

  for (const { message } of threadMessages) {
    const run = runsById.get(message.runId);
    if (isOrchestratorInternalRun(run)) continue;
    const runOrder = runOrderById.get(message.runId) ?? Number.MAX_SAFE_INTEGER;
    if (message.role === "author") {
      entries.push({
        createdAt: message.createdAt,
        runOrder,
        priority: 0,
        seq: seq++,
        item: {
          kind: "author-message",
          id: message.id,
          createdAt: message.createdAt,
          message,
          run,
        },
      });
      continue;
    }

    const sourceIds: string[] = [];
    if (run) sourceIds.push(run.inputId);
    const authorMsg = authorByRunId.get(message.runId);
    if (authorMsg && !sourceIds.includes(authorMsg.id)) sourceIds.push(authorMsg.id);
    if (!sourceIds.includes(message.id)) sourceIds.push(message.id);

    const proposals = collectProposals(sourceIds, canonBySourceId, claimedCanonIds);
    const changes = claimedChangeRunIds.has(message.runId)
      ? []
      : (changesByRunId.get(message.runId) ?? []);
    if (changes.length > 0) claimedChangeRunIds.add(message.runId);
    const drafts = claimedDraftRunIds.has(message.runId) ? [] : (draftsByRunId.get(message.runId) ?? []);
    if (drafts.length > 0) claimedDraftRunIds.add(message.runId);

    entries.push({
      createdAt: message.createdAt,
      runOrder,
      priority: 2,
      seq: seq++,
      item: {
        kind: "agent-message",
        id: message.id,
        createdAt: message.createdAt,
        message,
        run,
        proposals,
        changes,
        drafts,
      },
    });
  }

  for (const { run } of threadRuns) {
    if (isOrchestratorInternalRun(run)) continue;
    const sourceMessage = authorById.get(run.inputId) ?? authorByRunId.get(run.id);
    const sourceIds = [run.inputId];
    if (sourceMessage && !sourceIds.includes(sourceMessage.id)) sourceIds.push(sourceMessage.id);

    const proposals = collectProposals(sourceIds, canonBySourceId, claimedCanonIds);
    const changes = claimedChangeRunIds.has(run.id) ? [] : (changesByRunId.get(run.id) ?? []);
    if (changes.length > 0) claimedChangeRunIds.add(run.id);
    const drafts = claimedDraftRunIds.has(run.id) ? [] : (draftsByRunId.get(run.id) ?? []);
    if (drafts.length > 0) claimedDraftRunIds.add(run.id);

    const hasAgentReply = agentByRunId.has(run.id);
    const needsRunCard =
      run.status !== "completed" ||
      (!hasAgentReply && (proposals.length > 0 || changes.length > 0 || drafts.length > 0));
    if (!needsRunCard) continue;

    const anchorTime = sourceMessage ? Math.max(sourceMessage.createdAt, run.createdAt) : run.createdAt;
    entries.push({
      createdAt: anchorTime,
      runOrder: runOrderById.get(run.id) ?? Number.MAX_SAFE_INTEGER,
      priority: 1,
      seq: seq++,
      item: {
        kind: "run-state",
        id: `run:${run.id}`,
        createdAt: anchorTime,
        run,
        sourceMessage,
        proposals,
        changes,
        drafts,
      },
    });
  }

  entries.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    if (a.runOrder !== b.runOrder) return a.runOrder - b.runOrder;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.seq - b.seq;
  });

  return entries.map((entry) => entry.item);
}

export function sceneTitleForChange(book: Snapshot, change: Change): string {
  const scene = book.scenes.find((item) => item.sceneId === change.sceneId);
  return scene?.title ?? "Scene correction";
}

export type ThreadTreeNode = {
  thread: Thread;
  children: Thread[];
};

/**
 * Groups partner / branched child threads inside the root thread that started them
 * so the sidebar shows a single clean parent row with nested children underneath.
 */
export function buildThreadTree(threads: readonly Thread[]): ThreadTreeNode[] {
  const byId = new Map<string, Thread>();
  for (const item of threads) byId.set(item.id, item);

  const rootOf = (item: Thread): string => {
    const visited = new Set<string>([item.id]);
    let current: Thread = item;
    while (current.parentId) {
      const parent = byId.get(current.parentId);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      current = parent;
    }
    return current.id;
  };

  const nodes = new Map<string, ThreadTreeNode>();
  const order: ThreadTreeNode[] = [];
  for (const item of threads) {
    if (rootOf(item) === item.id) {
      const node: ThreadTreeNode = { thread: item, children: [] };
      nodes.set(item.id, node);
      order.push(node);
    }
  }
  for (const item of threads) {
    const rootId = rootOf(item);
    if (rootId === item.id) continue;
    const node = nodes.get(rootId);
    if (node) node.children.push(item);
    else order.push({ thread: item, children: [] });
  }
  return order;
}

/**
 * Shortens delegated partner branch titles when nested inside their parent thread
 * (e.g. "Story architect" instead of "Story Architect · Deepen Chapter 1…").
 */
export function formatNestedThreadLabel(item: Thread): string {
  if (item.delegated?.role) return formatSkillRole(item.delegated.role);
  return item.title;
}
