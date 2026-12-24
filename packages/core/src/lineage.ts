import { z } from "zod";
import { diagnose, matchExceptions } from "./compiler";
import type { Canon } from "./index";
import { currentCanon, entityKinds, established, id, title } from "./index";
import {
  delegatableRoles,
  type Message,
  type Run,
  type Snapshot,
  type Thread,
  threadDelegation,
} from "./protocol";

// ---------------------------------------------------------------------------
// Thread Lineage Tree & Context Compaction Summary engine.
//
// Pure and deterministic: neither function mutates its input, and both depend
// only on the shared canon/protocol/compiler contracts. Traversal order follows
// the snapshot's thread order so depth-first lineage lists are stable.
// ---------------------------------------------------------------------------

export const threadBranchNode = z.strictObject({
  threadId: id,
  parentId: id.nullable(),
  title,
  depth: z.int().nonnegative(),
  modelId: z.string().nullable(),
  delegated: threadDelegation.optional(),
  messageCount: z.int().nonnegative(),
  runCount: z.int().nonnegative(),
  skillsUsed: z.array(z.string().max(40)).max(12),
  proposalCount: z.int().nonnegative(),
  hasUnsentDraft: z.boolean(),
  lastActivityAt: z.int().nonnegative(),
});
export type ThreadBranchNode = z.infer<typeof threadBranchNode>;

export const delegationBranch = z.strictObject({
  threadId: id,
  title,
  role: z.enum(delegatableRoles),
  modelId: z.string().nullable(),
  runId: id.nullable(),
  runStatus: z.enum(["queued", "running", "cancelled", "failed", "interrupted", "completed"]).nullable(),
  replyExcerpt: z.string().max(280).nullable(),
  error: z.string().max(500).nullable(),
  proposalCount: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  finishedAt: z.int().nonnegative().nullable(),
});
export type DelegationBranch = z.infer<typeof delegationBranch>;

export const delegationBatch = z.strictObject({
  batchId: id,
  parentThreadId: id,
  forkAt: z.int().nonnegative().nullable(),
  createdAt: z.int().nonnegative(),
  prompt: z.string().max(280),
  status: z.enum(["running", "completed", "partial", "cancelled", "failed", "interrupted"]),
  branches: z.array(delegationBranch).min(1).max(16),
  totalProposals: z.int().nonnegative(),
  activeRunIds: z.array(id).max(16),
});
export type DelegationBatch = z.infer<typeof delegationBatch>;

export const threadLineage = z.strictObject({
  nodes: z.array(threadBranchNode),
  roots: z.array(id),
  totalBranches: z.int().nonnegative(),
});
export type ThreadLineage = z.infer<typeof threadLineage>;

export const compactionBrief = z.strictObject({
  threadId: id,
  threadTitle: title,
  ancestorTitles: z.array(title).max(16),
  establishedCanon: z
    .array(
      z.strictObject({
        id,
        name: title,
        kind: z.enum(entityKinds),
        status: z.enum(["approved", "locked"]),
        summary: z.string().max(240),
      }),
    )
    .max(24),
  openQuestions: z.array(z.string().min(1).max(240)).max(8),
  recentDecisions: z.array(z.string().min(1).max(240)).max(8),
  unresolvedIssues: z.int().nonnegative(),
  markdown: z.string().max(12000),
});
export type CompactionBrief = z.infer<typeof compactionBrief>;

// ---------------------------------------------------------------------------
// Text helpers (UTF-16-safe)
// ---------------------------------------------------------------------------

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function sliceUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return text.slice(0, end);
}

function clampText(text: string, max: number): string {
  const collapsed = collapseWhitespace(text);
  if (collapsed.length <= max) return collapsed;
  if (max <= 0) return "";
  if (max === 1) return "…";
  return `${sliceUtf16(collapsed, max - 1).trimEnd()}…`;
}

function truncateUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return max <= 0 ? "" : "…";
  return `${sliceUtf16(text, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// buildThreadLineage
// ---------------------------------------------------------------------------

export function buildThreadLineage(book: Snapshot): ThreadLineage {
  const threadsById = new Map(book.threads.map((thread) => [thread.id, thread]));
  const children = new Map<string, Thread[]>();
  const roots: Thread[] = [];

  for (const thread of book.threads) {
    const parent = thread.parentId !== null ? threadsById.get(thread.parentId) : undefined;
    if (thread.parentId !== null && parent && parent.id !== thread.id) {
      const siblings = children.get(parent.id);
      if (siblings) siblings.push(thread);
      else children.set(parent.id, [thread]);
    } else {
      // Null, dangling, or self-referential parent ids start a traversal root.
      roots.push(thread);
    }
  }

  const messagesByThread = new Map<string, Message[]>();
  const messageThreadById = new Map<string, string>();
  for (const message of book.messages) {
    messageThreadById.set(message.id, message.threadId);
    const list = messagesByThread.get(message.threadId);
    if (list) list.push(message);
    else messagesByThread.set(message.threadId, [message]);
  }

  const runsByThread = new Map<string, Run[]>();
  for (const run of book.runs) {
    const list = runsByThread.get(run.threadId);
    if (list) list.push(run);
    else runsByThread.set(run.threadId, [run]);
  }

  const proposalCounts = new Map<string, number>();
  for (const entry of book.canon) {
    if (entry.version !== 1 || entry.sourceId === null) continue;
    const threadId = messageThreadById.get(entry.sourceId);
    if (threadId === undefined) continue;
    proposalCounts.set(threadId, (proposalCounts.get(threadId) ?? 0) + 1);
  }

  const buildNode = (thread: Thread, depth: number): ThreadBranchNode => {
    const messages = messagesByThread.get(thread.id) ?? [];
    const runs = runsByThread.get(thread.id) ?? [];
    const skillsUsed = Array.from(new Set(runs.map((run) => run.skill)))
      .sort()
      .slice(0, 12);

    let lastActivityAt = thread.createdAt;
    for (const message of messages) {
      if (message.createdAt > lastActivityAt) lastActivityAt = message.createdAt;
    }
    for (const run of runs) {
      if (run.createdAt > lastActivityAt) lastActivityAt = run.createdAt;
      if (run.finishedAt !== null && run.finishedAt > lastActivityAt) {
        lastActivityAt = run.finishedAt;
      }
    }

    return {
      threadId: thread.id,
      parentId: thread.parentId,
      title: thread.title,
      depth,
      modelId: thread.modelId,
      ...(thread.delegated ? { delegated: thread.delegated } : {}),
      messageCount: messages.length,
      runCount: runs.length,
      skillsUsed,
      proposalCount: proposalCounts.get(thread.id) ?? 0,
      hasUnsentDraft: Boolean(thread.note?.text.trim()),
      lastActivityAt,
    };
  };

  const nodes: ThreadBranchNode[] = [];
  const rootIds: string[] = [];
  const visited = new Set<string>();

  const visit = (rootThread: Thread): void => {
    const stack: Array<{ thread: Thread; depth: number }> = [{ thread: rootThread, depth: 0 }];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || visited.has(current.thread.id)) continue;
      visited.add(current.thread.id);
      nodes.push(buildNode(current.thread, current.depth));
      const list = children.get(current.thread.id) ?? [];
      for (let index = list.length - 1; index >= 0; index--) {
        const child = list[index];
        if (child && !visited.has(child.id)) {
          stack.push({ thread: child, depth: current.depth + 1 });
        }
      }
    }
  };

  for (const root of roots) {
    if (visited.has(root.id)) continue;
    rootIds.push(root.id);
    visit(root);
  }

  // Any thread left unvisited belongs to a parent chain cycle; break it
  // deterministically by treating the first remaining thread as a root.
  for (const thread of book.threads) {
    if (visited.has(thread.id)) continue;
    rootIds.push(thread.id);
    visit(thread);
  }

  return threadLineage.parse({
    nodes,
    roots: rootIds,
    totalBranches: nodes.length,
  });
}

// ---------------------------------------------------------------------------
// buildDelegationBatches
// ---------------------------------------------------------------------------

function aggregateBatchStatus(
  statuses: readonly DelegationBranch["runStatus"][],
): DelegationBatch["status"] {
  if (statuses.some((status) => status === "running" || status === "queued")) return "running";
  if (statuses.length > 0 && statuses.every((status) => status === "completed")) return "completed";
  if (statuses.some((status) => status === "completed")) return "partial";
  if (statuses.some((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "interrupted")) return "interrupted";
  if (statuses.some((status) => status === "cancelled")) return "cancelled";
  return "completed";
}

/**
 * Groups delegated child threads into deterministic parallel delegation
 * batches, optionally scoped to a single parent thread.
 */
export function buildDelegationBatches(book: Snapshot, parentThreadId?: string): DelegationBatch[] {
  const messagesByThread = new Map<string, Message[]>();
  const messageThreadById = new Map<string, string>();
  for (const message of book.messages) {
    messageThreadById.set(message.id, message.threadId);
    const list = messagesByThread.get(message.threadId);
    if (list) list.push(message);
    else messagesByThread.set(message.threadId, [message]);
  }

  const runsByThread = new Map<string, Run[]>();
  for (const run of book.runs) {
    const list = runsByThread.get(run.threadId);
    if (list) list.push(run);
    else runsByThread.set(run.threadId, [run]);
  }

  const proposalCounts = new Map<string, number>();
  for (const entry of book.canon) {
    if (entry.version !== 1 || entry.sourceId === null) continue;
    const threadId = messageThreadById.get(entry.sourceId);
    if (threadId === undefined) continue;
    proposalCounts.set(threadId, (proposalCounts.get(threadId) ?? 0) + 1);
  }

  const threadsById = new Map(book.threads.map((item) => [item.id, item]));
  const grouped = new Map<string, { parentThreadId: string; children: Thread[] }>();

  for (const thread of book.threads) {
    if (!thread.delegated || !thread.parentId) continue;
    if (thread.parentId === thread.id || !threadsById.has(thread.parentId)) continue;
    if (parentThreadId !== undefined && thread.parentId !== parentThreadId) continue;
    const key = `${thread.parentId}:${thread.delegated.batchId}`;
    const existing = grouped.get(key);
    if (existing) existing.children.push(thread);
    else grouped.set(key, { parentThreadId: thread.parentId, children: [thread] });
  }

  const batches: DelegationBatch[] = [];
  for (const { parentThreadId: ownerId, children } of grouped.values()) {
    const first = children[0];
    if (!first?.delegated) continue;
    const branches: DelegationBranch[] = [];
    const activeRunIds: string[] = [];
    let prompt = "";
    let createdAt = first.createdAt;
    let totalProposals = 0;

    for (const child of children.slice(0, 16)) {
      if (!child.delegated) continue;
      if (child.createdAt < createdAt) createdAt = child.createdAt;
      const messages = messagesByThread.get(child.id) ?? [];
      const runs = [...(runsByThread.get(child.id) ?? [])].sort((a, b) => a.createdAt - b.createdAt);
      // Track the latest run so retries and follow-up turns update live status,
      // error, active cancellation, and reply excerpt on the parent batch card.
      const latestRun = runs[runs.length - 1] ?? null;
      const authorMsg = messages.find((msg) => msg.role === "author");
      if (!prompt && authorMsg) prompt = clampText(authorMsg.text, 280);
      const latestReplyForRun = latestRun
        ? messages.find((msg) => msg.role === "agent" && msg.runId === latestRun.id)
        : undefined;
      let latestAgentMsg: Message | undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === "agent") {
          latestAgentMsg = messages[i];
          break;
        }
      }
      const replyMsg = latestReplyForRun ?? latestAgentMsg;
      const proposals = proposalCounts.get(child.id) ?? 0;
      totalProposals += proposals;
      for (const run of runs) {
        if ((run.status === "running" || run.status === "queued") && activeRunIds.length < 16)
          activeRunIds.push(run.id);
      }
      branches.push({
        threadId: child.id,
        title: child.title,
        role: child.delegated.role,
        modelId: latestRun?.modelId ?? child.modelId,
        runId: latestRun?.id ?? null,
        runStatus: latestRun?.status ?? null,
        replyExcerpt: replyMsg ? clampText(replyMsg.text, 280) : null,
        error: latestRun?.error ?? null,
        proposalCount: proposals,
        createdAt: child.createdAt,
        finishedAt: latestRun?.finishedAt ?? null,
      });
    }

    if (branches.length === 0) continue;
    batches.push(
      delegationBatch.parse({
        batchId: first.delegated.batchId,
        parentThreadId: ownerId,
        forkAt: first.forkAt ?? null,
        createdAt,
        prompt,
        status: aggregateBatchStatus(branches.map((branch) => branch.runStatus)),
        branches,
        totalProposals,
        activeRunIds,
      }),
    );
  }

  return batches;
}

// ---------------------------------------------------------------------------
// summarizeThreadContext
// ---------------------------------------------------------------------------

function ancestorTitlesOf(threadsById: ReadonlyMap<string, Thread>, thread: Thread): string[] {
  const titles: string[] = [];
  const visited = new Set<string>([thread.id]);
  let parentId = thread.parentId;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = threadsById.get(parentId);
    if (!parent) break;
    titles.push(parent.title);
    parentId = parent.parentId;
  }
  titles.reverse();
  return titles.length > 16 ? titles.slice(-16) : titles;
}

interface LineageSegment {
  threadId: string;
  limit: number;
  cutoff: number | null;
}

function lineageSegments(
  threadsById: ReadonlyMap<string, Thread>,
  thread: Thread,
  totalMessages: number,
): LineageSegment[] {
  const chain: LineageSegment[] = [];
  let limit = totalMessages;
  let cutoff: number | null = null;
  const visited = new Set<string>();
  let cursor: string | null = thread.id;

  while (cursor !== null && !visited.has(cursor)) {
    visited.add(cursor);
    chain.push({ threadId: cursor, limit, cutoff });
    const current = threadsById.get(cursor);
    if (!current || current.parentId === null) break;
    if (current.forkAt !== undefined) limit = Math.min(limit, current.forkAt);
    else cutoff = cutoff === null ? current.createdAt : Math.min(cutoff, current.createdAt);
    cursor = current.parentId;
  }

  chain.reverse();
  return chain;
}

function completedLineageMessages(
  book: Snapshot,
  threadsById: ReadonlyMap<string, Thread>,
  thread: Thread,
): Message[] {
  const segments = lineageSegments(threadsById, thread, book.messages.length);
  const segmentByThread = new Map(segments.map((item) => [item.threadId, item]));
  const runsById = new Map(book.runs.map((run) => [run.id, run]));
  const entries: Array<{ message: Message; index: number }> = [];

  for (let index = 0; index < book.messages.length; index++) {
    const message = book.messages[index];
    if (!message) continue;
    const segment = segmentByThread.get(message.threadId);
    if (!segment) continue;
    if (index >= segment.limit) continue;
    if (segment.cutoff !== null && message.createdAt >= segment.cutoff) continue;
    if (runsById.get(message.runId)?.status !== "completed") continue;
    entries.push({ message, index });
  }

  entries.sort((a, b) => a.message.createdAt - b.message.createdAt || a.index - b.index);
  return entries.map((entry) => entry.message);
}

function extractQuestions(text: string): string[] {
  const questions: string[] = [];
  for (const part of text.split(/(?<=[.!?])\s+|\n+/u)) {
    const compact = collapseWhitespace(part);
    if (compact.endsWith("?")) questions.push(compact);
  }
  return questions;
}

function selectOpenQuestions(messages: readonly Message[]): string[] {
  const seen = new Set<string>();
  const questions: string[] = [];

  for (let index = messages.length - 1; index >= 0 && questions.length < 8; index--) {
    const message = messages[index];
    if (!message) continue;
    const found = extractQuestions(message.text);
    for (let qIndex = found.length - 1; qIndex >= 0 && questions.length < 8; qIndex--) {
      const raw = found[qIndex];
      if (!raw) continue;
      const question = clampText(raw, 240);
      if (!question) continue;
      const key = question.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      questions.push(question);
    }
  }

  return questions;
}

function compareEstablished(a: Canon, b: Canon): number {
  if (a.status !== b.status) return a.status === "locked" ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function selectEstablishedCanon(canon: readonly Canon[]): CompactionBrief["establishedCanon"] {
  return currentCanon(canon)
    .filter((entry) => established(entry))
    .sort(compareEstablished)
    .slice(0, 24)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      status: entry.status === "locked" ? ("locked" as const) : ("approved" as const),
      summary: clampText(entry.description, 240),
    }));
}

interface DecisionEntry {
  at: number;
  key: string;
  text: string;
}

function selectRecentDecisions(book: Snapshot): string[] {
  const decisions: DecisionEntry[] = [];

  for (const entry of currentCanon(book.canon).filter((item) => established(item))) {
    const label = entry.status === "locked" ? "Locked" : "Approved";
    decisions.push({
      at: entry.createdAt,
      key: `canon:${entry.id}`,
      text: clampText(`${label} ${entry.kind} “${entry.name}”`, 240),
    });
  }

  const sceneTitles = new Map<string, string>();
  for (const scene of book.scenes) {
    sceneTitles.set(scene.sceneId, scene.title);
    if (!sceneTitles.has(scene.id)) sceneTitles.set(scene.id, scene.title);
  }

  for (const change of book.changes) {
    if (change.status !== "accepted" && change.status !== "rejected") continue;
    const sceneTitle = sceneTitles.get(change.sceneId) ?? "Untitled scene";
    const label = change.status === "accepted" ? "Accepted" : "Rejected";
    decisions.push({
      at: change.decidedAt ?? change.createdAt,
      key: `change:${change.id}`,
      text: clampText(`${label} change in “${sceneTitle}”: ${change.replacement}`, 240),
    });
  }

  decisions.sort(
    (a, b) =>
      b.at - a.at ||
      (a.text < b.text ? -1 : a.text > b.text ? 1 : 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  return decisions.slice(0, 8).map((entry) => entry.text);
}

function countUnresolvedIssues(book: Snapshot): number {
  const establishedCanon = currentCanon(book.canon).filter((entry) => established(entry));
  let unresolved = 0;

  for (const scene of book.scenes) {
    const text = scene.doc.text;
    const findings = diagnose(text, establishedCanon);
    if (findings.length === 0) continue;
    const activeExceptions = book.exceptions.filter((entry) => entry.baseId === scene.id);
    const matched = matchExceptions(text, text, activeExceptions, findings);
    unresolved += findings.length - matched.size;
  }

  return unresolved;
}

function renderBriefMarkdown(parts: {
  threadTitle: string;
  ancestorTitles: readonly string[];
  establishedCanon: CompactionBrief["establishedCanon"];
  openQuestions: readonly string[];
  recentDecisions: readonly string[];
  unresolvedIssues: number;
}): string {
  const lines: string[] = [];
  const threadTitle = collapseWhitespace(parts.threadTitle);

  lines.push(`# Context brief: ${threadTitle}`, "");
  lines.push("## Lineage");
  for (const ancestor of parts.ancestorTitles) {
    lines.push(`- ${collapseWhitespace(ancestor)}`);
  }
  lines.push(`- **${threadTitle}** (current)`);

  lines.push("", "## Established canon");
  if (parts.establishedCanon.length === 0) {
    lines.push("_None established._");
  } else {
    for (const entry of parts.establishedCanon) {
      const line = `- **${collapseWhitespace(entry.name)}** (${entry.kind}, ${entry.status})`;
      lines.push(entry.summary ? `${line} — ${entry.summary}` : line);
    }
  }

  lines.push("", "## Open questions");
  if (parts.openQuestions.length === 0) {
    lines.push("_None._");
  } else {
    for (const question of parts.openQuestions) lines.push(`- ${question}`);
  }

  lines.push("", "## Recent decisions");
  if (parts.recentDecisions.length === 0) {
    lines.push("_None._");
  } else {
    for (const decision of parts.recentDecisions) lines.push(`- ${decision}`);
  }

  lines.push("", "## Unresolved continuity issues", `- Count: ${parts.unresolvedIssues}`);
  return truncateUtf16(lines.join("\n"), 12000);
}

export function summarizeThreadContext(book: Snapshot, threadId: string): CompactionBrief {
  const threadsById = new Map(book.threads.map((thread) => [thread.id, thread]));
  const thread = threadsById.get(threadId);
  if (!thread) throw new Error("Thread not found in this book.");

  const ancestorTitles = ancestorTitlesOf(threadsById, thread);
  const establishedCanon = selectEstablishedCanon(book.canon);
  const openQuestions = selectOpenQuestions(completedLineageMessages(book, threadsById, thread));
  const recentDecisions = selectRecentDecisions(book);
  const unresolvedIssues = countUnresolvedIssues(book);
  const markdown = renderBriefMarkdown({
    threadTitle: thread.title,
    ancestorTitles,
    establishedCanon,
    openQuestions,
    recentDecisions,
    unresolvedIssues,
  });

  return compactionBrief.parse({
    threadId: thread.id,
    threadTitle: thread.title,
    ancestorTitles,
    establishedCanon,
    openQuestions,
    recentDecisions,
    unresolvedIssues,
    markdown,
  });
}
