import {
  type Canon,
  type Concept,
  currentCanon,
  entityKinds,
  established,
  type Fact,
} from "@bookbind/core";
import type { Command, Message, Run, Snapshot, Thread } from "@bookbind/core/protocol";
import { diffWords } from "diff";

export type CanonDecisionStatus = Extract<Command, { type: "canon.decide" }>["status"];
export type StatusFilter = "all" | "review" | "approved" | "idea" | "dismissed";
export type TrackedFactKey = Exclude<Fact["key"], "detail">;

export const TRACKED_FACT_KEYS: readonly TrackedFactKey[] = [
  "eyes",
  "hair",
  "age",
  "location",
  "possession",
  "injury",
  "knowledge",
];
export const FACT_KEYS: readonly Fact["key"][] = [...TRACKED_FACT_KEYS, "detail"];
export const MAX_NAME_LENGTH = 140;
export const MAX_DESCRIPTION_LENGTH = 1200;
export const MAX_FACT_VALUE_LENGTH = 200;
export const MAX_FACTS = 12;

/**
 * Mirrors apps/server/src/editing.ts allowed canon status transitions exactly.
 */
export const ALLOWED_TRANSITIONS: Record<Canon["status"], readonly CanonDecisionStatus[]> = {
  idea: ["approved", "deprecated"],
  proposed: ["approved", "disputed", "deprecated"],
  approved: ["locked", "disputed", "deprecated"],
  locked: ["approved"],
  disputed: ["approved", "deprecated"],
  deprecated: ["approved"],
};

export type DecisionOption = {
  status: CanonDecisionStatus;
  label: string;
  emphasis: "primary" | "secondary" | "quiet";
};

export type DraftFact = {
  id: string;
  key: Fact["key"];
  value: string;
};

export type CanonDraftValues = {
  kind: Canon["kind"];
  name: string;
  description: string;
  facts: DraftFact[];
};

export type CanonEditDraft = CanonDraftValues & {
  entityId: string;
  pinnedVersion: number;
  base: Canon;
  quote: string;
};

export type VisibilityNotice = {
  tone: "active" | "question" | "private";
  headline: string;
  detail: string;
};

export type ApprovalBlocker =
  | {
      code: "duplicate-name";
      message: string;
      conflict: Canon;
    }
  | {
      code: "duplicate-traits";
      message: string;
      keys: TrackedFactKey[];
    };

export type ValidationResult =
  { ok: true; concept: Concept } | { ok: false; errors: string[]; conflict?: Canon };

export type CanonProvenance = {
  origin: Canon["origin"];
  quote: string;
  sourceId: string | null;
  sourceMessage: Message | undefined;
  sourceRun: Run | undefined;
  sourceThread: Thread | undefined;
  threadId: string | undefined;
  quoteHighlight: { before: string; match: string; after: string } | null;
};

export type TextDiffPart = {
  value: string;
  kind: "equal" | "added" | "removed";
};

export type FactDiffRow =
  | { kind: "unchanged"; key: Fact["key"]; value: string }
  | { kind: "added"; key: Fact["key"]; value: string }
  | { kind: "removed"; key: Fact["key"]; value: string }
  | { kind: "changed"; key: TrackedFactKey; before: string; after: string };

export type ChangedField = "name" | "kind" | "status" | "description" | "facts" | "quote";

export type VersionComparison = {
  olderVersion: number;
  newerVersion: number;
  name: { changed: boolean; before: string; after: string; parts: TextDiffPart[] };
  kind: { changed: boolean; before: Canon["kind"]; after: Canon["kind"] };
  status: { changed: boolean; before: Canon["status"]; after: Canon["status"] };
  description: { changed: boolean; before: string; after: string; parts: TextDiffPart[] };
  facts: { changed: boolean; rows: FactDiffRow[] };
  quote: { changed: boolean; before: string; after: string; parts: TextDiffPart[] };
  changedFields: ChangedField[];
};

const STATUS_SORT_RANK: Record<Canon["status"], number> = {
  proposed: 0,
  disputed: 1,
  locked: 2,
  approved: 3,
  idea: 4,
  deprecated: 5,
};

let factIdCounter = 0;

export function nextDraftFactId(): string {
  factIdCounter += 1;
  return `fact-${factIdCounter}`;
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

export function formatFactKey(key: Fact["key"]): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function formatFact(item: Fact): { label: string | null; value: string } {
  if (item.key === "detail") return { label: null, value: item.value };
  return { label: formatFactKey(item.key), value: item.value };
}

export function keyedFacts(
  facts: readonly Fact[],
): Array<{ id: string; key: Fact["key"]; label: string | null; value: string }> {
  const seen = new Map<string, number>();
  return facts.map((item) => {
    const base = `${item.key}:${item.value}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return {
      id: count === 1 ? base : `${base}#${count}`,
      key: item.key,
      ...formatFact(item),
    };
  });
}

export function formatDate(time: number): string {
  try {
    return new Date(time).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatCount(count: number, word: string, plural?: string): string {
  const suffix = count === 1 ? word : (plural ?? `${word}s`);
  return `${count.toLocaleString()} ${suffix}`;
}

export function formatModelId(modelId: string): string {
  if (modelId === "local:rules") return "Rule matching (non-AI)";
  const colon = modelId.indexOf(":");
  if (colon < 0) return modelId;
  const provider = modelId.slice(0, colon);
  const rest = modelId.slice(colon + 1);
  const labels: Record<string, string> = {
    codex: "Codex",
    gemini: "Gemini",
    opencode: "OpenCode",
    local: "Offline",
  };
  const label = labels[provider];
  if (!label) return rest || modelId;
  if (rest.toLowerCase().startsWith(label.toLowerCase())) return rest;
  return `${label} · ${rest}`;
}

export function canTransition(from: Canon["status"], to: CanonDecisionStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function canEditCanon(entry: Canon): boolean {
  return entry.status !== "locked";
}

export function getAllowedDecisions(status: Canon["status"]): DecisionOption[] {
  const allowed = ALLOWED_TRANSITIONS[status];
  return allowed.map((target) => {
    if (status === "locked" && target === "approved") {
      return { status: "approved", label: "Unlock", emphasis: "secondary" };
    }
    if (target === "approved") {
      return {
        status: "approved",
        label: status === "deprecated" ? "Restore & approve" : "Approve",
        emphasis: "primary",
      };
    }
    if (target === "locked") {
      return { status: "locked", label: "Lock", emphasis: "secondary" };
    }
    if (target === "disputed") {
      return { status: "disputed", label: "Dispute", emphasis: "quiet" };
    }
    return { status: "deprecated", label: "Dismiss", emphasis: "quiet" };
  });
}

export function describeVisibility(status: Canon["status"]): VisibilityNotice {
  if (status === "approved" || status === "locked") {
    return {
      tone: "active",
      headline: "Active in continuity checks & creative threads",
      detail:
        "Visible to on-device continuity checks (eyes, hair, age, location, possession, injury, knowledge) and shared as read-only context with the thread model you choose, including external AI providers. Agents can never edit or approve canon.",
    };
  }
  if (status === "disputed") {
    return {
      tone: "question",
      headline: "Disputed · awaiting your decision",
      detail: "Excluded from continuity checks and discovery context until you approve it.",
    };
  }
  return {
    tone: "private",
    headline: "Private to your story bible",
    detail:
      "Not checked against manuscript scenes and not sent to AI models until you approve this entry.",
  };
}

export function normalizeNameKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}

export function findEstablishedNameConflict(
  latest: readonly Canon[],
  candidate: { id?: string; kind: Canon["kind"]; name: string },
): Canon | undefined {
  const target = normalizeNameKey(candidate.name);
  if (!target) return undefined;
  return latest.find(
    (item) =>
      item.id !== candidate.id &&
      item.kind === candidate.kind &&
      established(item) &&
      normalizeNameKey(item.name) === target,
  );
}

export function findDuplicateTrackedFactKeys(facts: readonly Pick<Fact, "key">[]): TrackedFactKey[] {
  const counts = new Map<TrackedFactKey, number>();
  for (const item of facts) {
    if (item.key === "detail") continue;
    counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
  }
  return TRACKED_FACT_KEYS.filter((key) => (counts.get(key) ?? 0) > 1);
}

export function getApprovalBlockers(entry: Canon, latest: readonly Canon[]): ApprovalBlocker[] {
  if (established(entry)) return [];
  const blockers: ApprovalBlocker[] = [];
  const conflict = findEstablishedNameConflict(latest, entry);
  if (conflict) {
    blockers.push({
      code: "duplicate-name",
      message: `An approved ${entry.kind} named “${conflict.name}” already exists. Compare or edit before approving.`,
      conflict,
    });
  }
  const duplicateKeys = findDuplicateTrackedFactKeys(entry.facts);
  if (duplicateKeys.length > 0) {
    const labels = duplicateKeys.map((key) => key).join(", ");
    blockers.push({
      code: "duplicate-traits",
      message: `Choose one value for ${labels} before approving.`,
      keys: duplicateKeys,
    });
  }
  return blockers;
}

export function matchesStatusFilter(status: Canon["status"], filter: StatusFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "review":
      return status === "proposed" || status === "disputed";
    case "approved":
      return status === "approved" || status === "locked";
    case "idea":
      return status === "idea";
    case "dismissed":
      return status === "deprecated";
  }
}

export function countByStatusFilter(entries: readonly Canon[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = {
    all: entries.length,
    review: 0,
    approved: 0,
    idea: 0,
    dismissed: 0,
  };
  for (const entry of entries) {
    if (entry.status === "proposed" || entry.status === "disputed") counts.review += 1;
    else if (entry.status === "approved" || entry.status === "locked") counts.approved += 1;
    else if (entry.status === "idea") counts.idea += 1;
    else if (entry.status === "deprecated") counts.dismissed += 1;
  }
  return counts;
}

export function sortCanonEntries(entries: readonly Canon[]): Canon[] {
  return [...entries].sort((a, b) => {
    const rankDiff = STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return a.name.localeCompare(b.name);
  });
}

export function filterCanonEntries(
  entries: readonly Canon[],
  query: string,
  statusFilter: StatusFilter = "all",
  kindFilter: Canon["kind"] | "all" = "all",
): Canon[] {
  const tokens = query.trim().normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);

  const filtered = entries.filter((entry) => {
    if (!matchesStatusFilter(entry.status, statusFilter)) return false;
    if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      entry.name,
      entry.kind,
      entry.status,
      formatCanonStatus(entry.status),
      entry.description,
      entry.quote,
      entry.origin,
      ...entry.facts.flatMap((fact) => [fact.key, fact.value]),
    ]
      .join(" ")
      .normalize("NFC")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });

  return sortCanonEntries(filtered);
}

export function availableKinds(entries: readonly Canon[]): Canon["kind"][] {
  const present = new Set(entries.map((entry) => entry.kind));
  return entityKinds.filter((kind) => present.has(kind));
}

export function getCanonHistory(allCanon: readonly Canon[], entityId: string): Canon[] {
  return allCanon.filter((entry) => entry.id === entityId).sort((a, b) => a.version - b.version);
}

export function getCurrentCanonList(book: Snapshot): Canon[] {
  return currentCanon(book.canon);
}

export function versionCountMap(allCanon: readonly Canon[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of allCanon) {
    counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
  }
  return counts;
}

export function resolveProvenance(
  book: Snapshot,
  entry: Canon,
  history?: readonly Canon[],
): CanonProvenance {
  const sourceId = entry.sourceId ?? history?.[0]?.sourceId ?? null;
  const quote = entry.quote.trim();

  const sourceMessage = sourceId ? book.messages.find((item) => item.id === sourceId) : undefined;
  const sourceRun = sourceId
    ? (book.runs.find((item) => item.inputId === sourceId) ??
      (sourceMessage ? book.runs.find((item) => item.id === sourceMessage.runId) : undefined))
    : undefined;
  const threadId = sourceMessage?.threadId ?? sourceRun?.threadId;
  const sourceThread = threadId ? book.threads.find((item) => item.id === threadId) : undefined;

  let quoteHighlight: CanonProvenance["quoteHighlight"] = null;
  if (quote && sourceMessage) {
    const idx = sourceMessage.text.indexOf(quote);
    if (idx >= 0) {
      quoteHighlight = {
        before: sourceMessage.text.slice(0, idx),
        match: sourceMessage.text.slice(idx, idx + quote.length),
        after: sourceMessage.text.slice(idx + quote.length),
      };
    }
  }

  return {
    origin: entry.origin,
    quote,
    sourceId,
    sourceMessage,
    sourceRun,
    sourceThread,
    threadId,
    quoteHighlight,
  };
}

function diffTextParts(before: string, after: string): TextDiffPart[] {
  if (before === after) {
    return before ? [{ value: before, kind: "equal" }] : [];
  }
  return diffWords(before, after).map((part) => ({
    value: part.value,
    kind: part.added ? "added" : part.removed ? "removed" : "equal",
  }));
}

function diffFacts(
  older: readonly Fact[],
  newer: readonly Fact[],
): { changed: boolean; rows: FactDiffRow[] } {
  const rows: FactDiffRow[] = [];
  let changed = false;

  for (const key of TRACKED_FACT_KEYS) {
    const prevVals = older.filter((f) => f.key === key).map((f) => f.value);
    const nextVals = newer.filter((f) => f.key === key).map((f) => f.value);
    if (prevVals.length === 1 && nextVals.length === 1) {
      const before = prevVals[0] ?? "";
      const after = nextVals[0] ?? "";
      if (before === after) {
        rows.push({ kind: "unchanged", key, value: after });
      } else {
        changed = true;
        rows.push({ kind: "changed", key, before, after });
      }
      continue;
    }
    const remainingNext = [...nextVals];
    for (const val of prevVals) {
      const matchIdx = remainingNext.indexOf(val);
      if (matchIdx >= 0) {
        remainingNext.splice(matchIdx, 1);
        rows.push({ kind: "unchanged", key, value: val });
      } else {
        changed = true;
        rows.push({ kind: "removed", key, value: val });
      }
    }
    for (const val of remainingNext) {
      changed = true;
      rows.push({ kind: "added", key, value: val });
    }
  }

  const prevDetails = older.filter((f) => f.key === "detail").map((f) => f.value);
  const nextDetails = newer.filter((f) => f.key === "detail").map((f) => f.value);
  const remainingDetails = [...nextDetails];
  for (const val of prevDetails) {
    const matchIdx = remainingDetails.indexOf(val);
    if (matchIdx >= 0) {
      remainingDetails.splice(matchIdx, 1);
      rows.push({ kind: "unchanged", key: "detail", value: val });
    } else {
      changed = true;
      rows.push({ kind: "removed", key: "detail", value: val });
    }
  }
  for (const val of remainingDetails) {
    changed = true;
    rows.push({ kind: "added", key: "detail", value: val });
  }

  return { changed, rows };
}

export function compareCanonVersions(older: Canon, newer: Canon): VersionComparison {
  const nameChanged = older.name !== newer.name;
  const kindChanged = older.kind !== newer.kind;
  const statusChanged = older.status !== newer.status;
  const descChanged = older.description !== newer.description;
  const quoteChanged = older.quote !== newer.quote;
  const factsDiff = diffFacts(older.facts, newer.facts);

  const changedFields: ChangedField[] = [];
  if (nameChanged) changedFields.push("name");
  if (kindChanged) changedFields.push("kind");
  if (statusChanged) changedFields.push("status");
  if (descChanged) changedFields.push("description");
  if (factsDiff.changed) changedFields.push("facts");
  if (quoteChanged) changedFields.push("quote");

  return {
    olderVersion: older.version,
    newerVersion: newer.version,
    name: {
      changed: nameChanged,
      before: older.name,
      after: newer.name,
      parts: diffTextParts(older.name, newer.name),
    },
    kind: {
      changed: kindChanged,
      before: older.kind,
      after: newer.kind,
    },
    status: {
      changed: statusChanged,
      before: older.status,
      after: newer.status,
    },
    description: {
      changed: descChanged,
      before: older.description,
      after: newer.description,
      parts: diffTextParts(older.description, newer.description),
    },
    facts: factsDiff,
    quote: {
      changed: quoteChanged,
      before: older.quote,
      after: newer.quote,
      parts: diffTextParts(older.quote, newer.quote),
    },
    changedFields,
  };
}

export function compareDraftToCanon(draft: CanonDraftValues, remote: Canon): VersionComparison {
  const syntheticDraft: Canon = {
    ...remote,
    kind: draft.kind,
    name: draft.name.trim(),
    description: draft.description.trim(),
    facts: draft.facts
      .map((f) => ({ key: f.key, value: f.value.trim() }))
      .filter((f) => f.value.length > 0),
  };
  return compareCanonVersions(remote, syntheticDraft);
}

export function summarizeVersionChange(prev: Canon | undefined, curr: Canon): string {
  if (!prev) {
    return curr.origin === "agent" ? "Proposed by agent" : "Created by author";
  }
  const diff = compareCanonVersions(prev, curr);
  if (diff.changedFields.length === 0) {
    return "Saved revision";
  }
  if (diff.changedFields.length === 1 && diff.status.changed) {
    if (prev.status === "approved" && curr.status === "locked") return "Locked canon";
    if (prev.status === "locked" && curr.status === "approved") return "Unlocked canon";
    if (prev.status === "deprecated" && curr.status === "approved") return "Restored & approved";
    return `${formatCanonStatus(prev.status)} → ${formatCanonStatus(curr.status)}`;
  }
  const fieldNames: Record<ChangedField, string> = {
    name: "name",
    kind: "type",
    status: "status",
    description: "description",
    facts: "facts",
    quote: "quote",
  };
  const labels = diff.changedFields.map((field) => fieldNames[field]);
  return `Updated ${labels.join(", ")}`;
}

export function createEmptyDraft(): CanonDraftValues {
  return {
    kind: "character",
    name: "",
    description: "",
    facts: [],
  };
}

export function createEditDraft(entry: Canon): CanonEditDraft {
  return {
    entityId: entry.id,
    pinnedVersion: entry.version,
    base: entry,
    quote: entry.quote,
    kind: entry.kind,
    name: entry.name,
    description: entry.description,
    facts: entry.facts.map((item) => ({
      id: nextDraftFactId(),
      key: item.key,
      value: item.value,
    })),
  };
}

export function rebaseEditDraft(draft: CanonEditDraft, latest: Canon): CanonEditDraft {
  return {
    ...draft,
    pinnedVersion: latest.version,
    base: latest,
    quote: latest.quote,
  };
}

export function hasRemoteVersionConflict(draft: CanonEditDraft, current: Canon | undefined): boolean {
  return !current || current.version !== draft.pinnedVersion;
}

export function isCreateDraftDirty(draft: CanonDraftValues): boolean {
  return (
    draft.name.trim().length > 0 ||
    draft.description.trim().length > 0 ||
    draft.facts.some((f) => f.value.trim().length > 0)
  );
}

export function isEditDraftDirty(draft: CanonEditDraft): boolean {
  if (draft.kind !== draft.base.kind) return true;
  if (draft.name.trim() !== draft.base.name.trim()) return true;
  if (draft.description.trim() !== draft.base.description.trim()) return true;
  if (draft.facts.length !== draft.base.facts.length) return true;
  return draft.facts.some((item, idx) => {
    const baseFact = draft.base.facts[idx];
    return !baseFact || baseFact.key !== item.key || item.value.trim() !== baseFact.value.trim();
  });
}

export function validateConceptDraft(
  draft: CanonDraftValues,
  options: {
    quote?: string;
    isEstablished?: boolean;
    latest?: readonly Canon[];
    entityId?: string;
  } = {},
): ValidationResult {
  const errors: string[] = [];
  let conflict: Canon | undefined;

  const name = draft.name.trim();
  const description = draft.description.trim();

  if (!name) errors.push("Name is required.");
  else if (name.length > MAX_NAME_LENGTH) {
    errors.push(`Name must be ${MAX_NAME_LENGTH} characters or fewer.`);
  }

  if (!description) errors.push("Description is required.");
  else if (description.length > MAX_DESCRIPTION_LENGTH) {
    errors.push(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
  }

  if (draft.facts.length > MAX_FACTS) {
    errors.push(`Add at most ${MAX_FACTS} facts.`);
  }

  const facts: Fact[] = [];
  for (let i = 0; i < draft.facts.length; i++) {
    const row = draft.facts[i];
    if (!row) continue;
    const value = row.value.trim();
    if (!value) {
      errors.push(`Fact #${i + 1} (${formatFactKey(row.key)}) needs a value, or remove it.`);
      continue;
    }
    if (value.length > MAX_FACT_VALUE_LENGTH) {
      errors.push(
        `Fact #${i + 1} (${formatFactKey(row.key)}) must be ${MAX_FACT_VALUE_LENGTH} characters or fewer.`,
      );
      continue;
    }
    facts.push({ key: row.key, value });
  }

  if (options.isEstablished) {
    const duplicateKeys = findDuplicateTrackedFactKeys(facts);
    if (duplicateKeys.length > 0) {
      errors.push(`Approved entries can have only one value for ${duplicateKeys.join(", ")}.`);
    }
    if (options.latest && name) {
      conflict = findEstablishedNameConflict(options.latest, {
        id: options.entityId,
        kind: draft.kind,
        name,
      });
      if (conflict) {
        errors.push(`An approved ${draft.kind} already uses the name “${conflict.name}”.`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, conflict };
  }

  return {
    ok: true,
    concept: {
      kind: draft.kind,
      name,
      description,
      facts,
      quote: options.quote ?? "",
    },
  };
}

export function toCreateCommand(
  projectId: string,
  concept: Concept,
): Extract<Command, { type: "canon.create" }> {
  return {
    type: "canon.create",
    projectId,
    concept: { ...concept, quote: "" },
  };
}

export function toEditCommand(
  projectId: string,
  draft: CanonEditDraft,
  concept: Concept,
): Extract<Command, { type: "canon.edit" }> {
  return {
    type: "canon.edit",
    projectId,
    entityId: draft.entityId,
    version: draft.pinnedVersion,
    concept: { ...concept, quote: draft.quote },
  };
}

export function toDecideCommand(
  projectId: string,
  entry: Canon,
  status: CanonDecisionStatus,
): Extract<Command, { type: "canon.decide" }> {
  return {
    type: "canon.decide",
    projectId,
    entityId: entry.id,
    version: entry.version,
    status,
  };
}

export function factPlaceholder(key: Fact["key"]): string {
  switch (key) {
    case "eyes":
      return "e.g. gray";
    case "hair":
      return "e.g. auburn";
    case "age":
      return "e.g. 34";
    case "location":
      return "e.g. North Tower";
    case "possession":
      return "e.g. brass key";
    case "injury":
      return "e.g. broken right wrist";
    case "knowledge":
      return "e.g. unaware of the cipher";
    case "detail":
      return "Short distinguishing detail…";
  }
}
