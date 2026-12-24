import { randomUUID as uuid } from "node:crypto";
import { currentCanon, established, type Manuscript, wordCount } from "@bookbind/core";
import { diagnose, matchExceptions } from "@bookbind/core/compiler";
import type {
  Book,
  Command,
  DraftProposal,
  DraftProposalMode,
  RevisionProvenance,
  Run,
  Scene,
  WritingMode,
  WritingSkill,
} from "@bookbind/core/protocol";
import type { ManuscriptDraftOutput } from "../agents/types";
import { type Library, Rejected, requireValue } from "../library";

export const MAX_WHOLE_SCENE_REVISION_CHARS = 12_000;

export class StaleBaseError extends Rejected {}
export class FormattingPreservationError extends Rejected {}

function reasonForDraftMode(mode: DraftProposalMode): Scene["reason"] {
  switch (mode) {
    case "create-scene":
      return "agent-draft";
    case "expand-scene":
      return "agent-expansion";
    case "revise-scene":
      return "agent-revision";
  }
}

export function invalidatePendingDrafts(book: Book, sceneId: string): void {
  if (!book.draftProposals) return;
  const now = Date.now();
  for (const proposal of book.draftProposals) {
    if (proposal.status === "pending" && proposal.sceneId === sceneId) {
      proposal.status = "outdated";
      proposal.decidedAt = now;
    }
  }
}

function invalidatePendingChanges(book: Book, sceneId: string): void {
  const now = Date.now();
  for (const item of book.changes) {
    if (item.status === "pending" && item.sceneId === sceneId) {
      item.status = "outdated";
      item.decidedAt = now;
    }
  }
}

/**
 * Carries bold/italic formatting marks over to revised prose whenever every marked
 * substring maps uniquely and monotonically. Reports `lossy: true` if any mark
 * could not be mapped so `direct-commit` never silently strips author formatting.
 */
export function preserveMarksOnRevision(
  baseDoc: Manuscript,
  newText: string,
): { readonly doc: Manuscript; readonly lossy: boolean } {
  if (baseDoc.marks.length === 0) {
    return { doc: { text: newText, marks: [] }, lossy: false };
  }
  const mapped: Manuscript["marks"] = [];
  const cursors = { bold: 0, italic: 0 };
  let lossy = false;

  for (const mark of baseDoc.marks) {
    const snippet = baseDoc.text.slice(mark.from, mark.to);
    if (!snippet) continue;
    const at = newText.indexOf(snippet, cursors[mark.type]);
    if (at < 0) {
      lossy = true;
      continue;
    }
    const end = at + snippet.length;
    mapped.push({ type: mark.type, from: at, to: end });
    cursors[mark.type] = end;
  }

  return { doc: { text: newText, marks: mapped }, lossy };
}

function trimDraftHistory(book: Book): void {
  if (!book.draftProposals || book.draftProposals.length < 400) return;
  // Never silently evict pending proposals awaiting author review; drop only
  // the oldest decided or outdated entries.
  while (book.draftProposals.length >= 400) {
    const dropIndex = book.draftProposals.findIndex((item) => item.status !== "pending");
    if (dropIndex < 0) break;
    book.draftProposals.splice(dropIndex, 1);
  }
}

export function appendAgentSceneRevision(
  db: Library,
  book: Book,
  input: {
    readonly mode: DraftProposalMode;
    readonly sceneId: string | null;
    readonly baseRevisionId: string | null;
    readonly title: string;
    readonly doc: Manuscript;
    readonly provenance: RevisionProvenance;
    readonly fork?: boolean;
  },
): { readonly sceneId: string; readonly revisionId: string } {
  const projectId = book.project.id;
  const now = Date.now();

  if (input.fork || input.mode === "create-scene" || input.sceneId === null) {
    const revId = uuid();
    const newSceneId = uuid();
    const item: Scene = {
      id: revId,
      sceneId: newSceneId,
      parentId: null,
      sourceId: input.fork ? input.baseRevisionId : null,
      createdAt: now,
      reason: reasonForDraftMode(input.mode),
      changeId: null,
      title: input.title,
      doc: input.doc,
      words: wordCount(input.doc.text),
      provenance: input.provenance,
    };
    db.append(projectId, item);
    return { sceneId: newSceneId, revisionId: revId };
  }

  const head = db.head(projectId, input.sceneId);
  if (input.baseRevisionId !== null && head.id !== input.baseRevisionId) {
    throw new StaleBaseError(
      "This scene changed since the draft was generated. Fork it into a new scene or re-run against the latest version.",
    );
  }

  const revId = uuid();
  const item: Scene = {
    id: revId,
    sceneId: head.sceneId,
    parentId: head.id,
    sourceId: null,
    createdAt: now,
    reason: reasonForDraftMode(input.mode),
    changeId: null,
    title: input.title,
    doc: input.doc,
    words: wordCount(input.doc.text),
    provenance: input.provenance,
  };

  // Append the immutable revision FIRST before mutating any in-memory exception pointers.
  db.append(projectId, item);

  const activeExceptions = book.exceptions.filter((entry) => entry.baseId === head.id);
  if (activeExceptions.length > 0) {
    const findings = diagnose(item.doc.text, currentCanon(book.canon));
    for (const [issue, entry] of matchExceptions(
      head.doc.text,
      item.doc.text,
      activeExceptions,
      findings,
    )) {
      entry.origin ??= { baseId: entry.baseId, from: entry.from };
      entry.baseId = item.id;
      entry.from = issue.from;
    }
  }

  invalidatePendingChanges(book, item.sceneId);
  invalidatePendingDrafts(book, item.sceneId);
  return { sceneId: item.sceneId, revisionId: revId };
}

/**
 * Stages a validated manuscript draft proposal—computing deterministic continuity
 * warnings against established canon—and, when the author explicitly opted into
 * `direct-commit`, immediately writes a new immutable provenance-tagged revision
 * so the author's prior revision stays intact for one-click diff & rollback.
 */
export function stageOrCommitDraft(
  db: Library,
  book: Book,
  input: {
    readonly run: Run;
    readonly skill: WritingSkill;
    readonly mode: DraftProposalMode;
    readonly sceneId: string | null;
    readonly baseRevisionId: string | null;
    readonly writingMode: WritingMode;
    readonly batchId: string | null;
    readonly output: ManuscriptDraftOutput;
  },
): DraftProposal {
  const now = Date.now();
  const projectId = book.project.id;
  let baseRevision: Scene | undefined;
  let baseStale = false;
  if (input.mode !== "create-scene" && input.sceneId) {
    const currentHead = db.head(projectId, input.sceneId);
    if (input.baseRevisionId && currentHead.id !== input.baseRevisionId) {
      baseStale = true;
      baseRevision = db.revision(projectId, input.baseRevisionId);
    } else {
      baseRevision = currentHead;
    }
  }

  const preserved = baseRevision
    ? preserveMarksOnRevision(baseRevision.doc, input.output.text)
    : { doc: { text: input.output.text, marks: [] }, lossy: false };
  const doc = preserved.doc;
  const rationale = preserved.lossy
    ? `${input.output.rationale} (Note: original scene contained bold/italic formatting that could not all be mapped automatically; staged for review.)`.slice(
        0,
        1600,
      )
    : input.output.rationale;

  const establishedCanon = currentCanon(book.canon).filter((entry) => established(entry));
  const continuityWarnings = diagnose(doc.text, establishedCanon).slice(0, 24);
  const proposalId = uuid();

  let status: DraftProposal["status"] = baseStale ? "outdated" : "pending";
  let decidedAt: number | null = baseStale ? now : null;
  let appliedSceneId: string | null = null;
  let appliedRevisionId: string | null = null;

  if (input.writingMode === "direct-commit" && !baseStale) {
    try {
      if (preserved.lossy) {
        throw new FormattingPreservationError(
          "Original scene contains formatting marks that cannot be preserved losslessly on direct commit.",
        );
      }
      const committed = appendAgentSceneRevision(db, book, {
        mode: input.mode,
        sceneId: input.sceneId,
        baseRevisionId: input.baseRevisionId,
        title: input.output.title,
        doc,
        provenance: {
          origin: "agent",
          runId: input.run.id,
          ...(input.batchId ? { batchId: input.batchId } : {}),
          proposalId,
          skill: input.skill,
          modelId: input.run.modelId,
          summary: input.output.beatSummary.slice(0, 400) || rationale.slice(0, 400),
        },
      });
      status = "accepted";
      decidedAt = now;
      appliedSceneId = committed.sceneId;
      appliedRevisionId = committed.revisionId;
    } catch (error) {
      if (error instanceof StaleBaseError) {
        status = "outdated";
        decidedAt = now;
      } else if (error instanceof FormattingPreservationError) {
        status = "pending";
        decidedAt = null;
      } else {
        throw error;
      }
    }
  }

  const proposal: DraftProposal = {
    id: proposalId,
    batchId: input.batchId,
    runId: input.run.id,
    threadId: input.run.threadId,
    skill: input.skill,
    modelId: input.run.modelId,
    mode: input.mode,
    sceneId: input.sceneId,
    baseRevisionId: input.baseRevisionId,
    proposedTitle: input.output.title,
    proposedDoc: doc,
    rationale,
    beatSummary: input.output.beatSummary,
    continuityWarnings,
    status,
    createdAt: now,
    decidedAt,
    appliedSceneId,
    appliedRevisionId,
  };

  book.draftProposals ??= [];
  trimDraftHistory(book);
  book.draftProposals.push(proposal);
  return proposal;
}

export function decideDraftProposal(
  db: Library,
  book: Book,
  cmd: Extract<Command, { type: "draft.decide" }>,
): string {
  const proposals = book.draftProposals ?? [];
  const proposal = requireValue(
    proposals.find(
      (item) =>
        item.id === cmd.proposalId &&
        (item.status === "pending" || (cmd.decision === "fork" && item.status === "outdated")),
    ),
    "This draft proposal is no longer pending.",
  );
  const now = Date.now();

  if (cmd.decision === "reject") {
    proposal.status = "rejected";
    proposal.decidedAt = now;
    return proposal.id;
  }

  const provenance: RevisionProvenance = {
    origin: "agent",
    runId: proposal.runId,
    ...(proposal.batchId ? { batchId: proposal.batchId } : {}),
    proposalId: proposal.id,
    skill: proposal.skill,
    modelId: proposal.modelId,
    summary: proposal.beatSummary.slice(0, 400) || proposal.rationale.slice(0, 400),
  };

  const title = cmd.title ?? proposal.proposedTitle;
  const committed = appendAgentSceneRevision(db, book, {
    mode: proposal.mode,
    sceneId: cmd.decision === "fork" ? null : proposal.sceneId,
    baseRevisionId: proposal.baseRevisionId,
    title,
    doc: proposal.proposedDoc,
    provenance,
    fork: cmd.decision === "fork",
  });

  proposal.status = cmd.decision === "fork" ? "forked" : "accepted";
  proposal.decidedAt = now;
  proposal.appliedSceneId = committed.sceneId;
  proposal.appliedRevisionId = committed.revisionId;
  return committed.revisionId;
}

export function formatDraftSummaryMessage(
  proposal: DraftProposal,
  suggestedCanonNotes: readonly string[],
): string {
  const words = wordCount(proposal.proposedDoc.text);
  const statusLine =
    proposal.status === "accepted"
      ? `Committed revision to “${proposal.proposedTitle}” (${words} words) — original revision preserved for diff & rollback.`
      : proposal.status === "outdated"
        ? `Staged draft for “${proposal.proposedTitle}” (${words} words) — the scene changed while drafting, so you can inspect the diff and fork it into a new scene.`
        : `Staged draft proposal for “${proposal.proposedTitle}” (${words} words) — review diff to accept, fork, or reject.`;
  const sections: string[] = [statusLine];
  if (proposal.beatSummary) sections.push(`Beats: ${proposal.beatSummary}`);
  sections.push(proposal.rationale);
  if (proposal.continuityWarnings.length > 0) {
    sections.push(
      `Continuity check (${proposal.continuityWarnings.length} ${proposal.continuityWarnings.length === 1 ? "note" : "notes"}):\n${proposal.continuityWarnings
        .slice(0, 4)
        .map((w) => `• ${w.message}`)
        .join("\n")}`,
    );
  }
  if (suggestedCanonNotes.length > 0) {
    sections.push(`Optional canon follow-ups:\n${suggestedCanonNotes.map((n) => `• ${n}`).join("\n")}`);
  }
  return sections.join("\n\n");
}
