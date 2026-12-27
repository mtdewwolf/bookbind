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
import type { ChapterArcOutput, ManuscriptDraftOutput, TextPatch } from "../agents/types";
import { type Library, Rejected, requireValue } from "../library";

export const MAX_WHOLE_SCENE_REVISION_CHARS = 12_000;

export class StaleBaseError extends Rejected {}
export class FormattingPreservationError extends Rejected {}
export class PatchApplicationError extends Rejected {}

/**
 * Applies anchored span patches to a manuscript document while preserving exact
 * UTF-16 bold/italic marks on all untouched spans. Fails closed if any anchor is
 * missing, ambiguous (matches multiple times), or overlaps another patch.
 */
export function applyTextPatches(
  baseDoc: Manuscript,
  patches: readonly TextPatch[],
): { readonly doc: Manuscript; readonly lossy: boolean } {
  if (patches.length === 0) {
    throw new PatchApplicationError("At least one targeted patch is required.");
  }

  const located: Array<{ from: number; to: number; replaceText: string }> = [];
  for (const patch of patches) {
    const first = baseDoc.text.indexOf(patch.findText);
    if (first < 0) {
      throw new PatchApplicationError(
        "A targeted revision passage no longer matched the scene text. Re-run or revise a shorter excerpt.",
      );
    }
    const second = baseDoc.text.indexOf(patch.findText, first + 1);
    if (second >= 0) {
      throw new PatchApplicationError(
        "A targeted revision passage matched multiple places in the scene. Include more surrounding context.",
      );
    }
    located.push({
      from: first,
      to: first + patch.findText.length,
      replaceText: patch.replaceText,
    });
  }

  located.sort((a, b) => a.from - b.from);
  for (let i = 1; i < located.length; i++) {
    const prev = located[i - 1];
    const curr = located[i];
    if (prev && curr && curr.from < prev.to) {
      throw new PatchApplicationError("Targeted revision passages overlapped each other.");
    }
  }

  let nextText = baseDoc.text;
  let nextMarks = baseDoc.marks.map((mark) => ({ ...mark }));
  let lossy = false;

  // Apply patches from end to start so earlier offsets remain stable.
  for (let i = located.length - 1; i >= 0; i--) {
    const span = located[i];
    if (!span) continue;
    const delta = span.replaceText.length - (span.to - span.from);
    const updatedMarks: Manuscript["marks"] = [];
    for (const mark of nextMarks) {
      if (mark.to <= span.from) {
        updatedMarks.push(mark);
      } else if (mark.from >= span.to) {
        updatedMarks.push({
          type: mark.type,
          from: mark.from + delta,
          to: mark.to + delta,
        });
      } else {
        // Mark intersects replaced span: preserve if the marked substring still appears inside replaceText.
        const snippet = nextText.slice(mark.from, mark.to);
        const rel = snippet ? span.replaceText.indexOf(snippet) : -1;
        if (rel >= 0 && mark.from >= span.from && mark.to <= span.to) {
          updatedMarks.push({
            type: mark.type,
            from: span.from + rel,
            to: span.from + rel + snippet.length,
          });
        } else {
          lossy = true;
        }
      }
    }
    nextText = `${nextText.slice(0, span.from)}${span.replaceText}${nextText.slice(span.to)}`;
    nextMarks = updatedMarks;
  }

  nextMarks.sort((a, b) => a.from - b.from || a.to - b.to || a.type.localeCompare(b.type));
  return { doc: { text: nextText, marks: nextMarks }, lossy };
}

/**
 * Builds a focused multi-paragraph excerpt from a long (> 12,000 char) scene so
 * `scene-reviser` can issue exact anchored patches without whole-scene truncation.
 */
export function selectLongSceneExcerpt(
  text: string,
  queryText: string,
  maxChars = MAX_WHOLE_SCENE_REVISION_CHARS,
): string {
  if (text.length <= maxChars) return text;
  const paragraphs = text.split(/\n\n+/);
  const tokens = new Set(queryText.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const scored = paragraphs.map((paragraph, index) => {
    let score = index === 0 || index === paragraphs.length - 1 ? 20 : 0;
    for (const word of paragraph.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
      if (tokens.has(word)) score += 5;
    }
    return { paragraph, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = new Set<number>();
  let used = 0;
  for (const item of scored) {
    const cost = item.paragraph.length + 12;
    if (used + cost > maxChars && chosen.size > 0) continue;
    chosen.add(item.index);
    used += cost;
    if (used >= maxChars * 0.92) break;
  }
  const ordered = [...chosen].sort((a, b) => a - b);
  const parts: string[] = [];
  let prev = -1;
  for (const idx of ordered) {
    if (prev >= 0 && idx > prev + 1) parts.push("[…]");
    const p = paragraphs[idx];
    if (p !== undefined) parts.push(p);
    prev = idx;
  }
  return parts.join("\n\n").slice(0, maxChars);
}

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
    readonly precomputedDoc?: { readonly doc: Manuscript; readonly lossy: boolean };
    readonly sequenceOrder?: number;
    readonly chapterGroupId?: string;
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

  const preserved = input.precomputedDoc
    ? input.precomputedDoc
    : baseRevision
      ? preserveMarksOnRevision(baseRevision.doc, input.output.text)
      : { doc: { text: input.output.text, marks: [] }, lossy: false };
  const doc = preserved.doc;
  const safeTitle = input.output.title.trim().slice(0, 140) || "Drafted Scene";
  const safeBeatSummary = input.output.beatSummary.trim().slice(0, 800);
  const rationale = (
    preserved.lossy
      ? `${input.output.rationale} (Note: original scene contained bold/italic formatting that could not all be mapped automatically; staged for review.)`
      : input.output.rationale
  )
    .trim()
    .slice(0, 1600);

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
        title: safeTitle,
        doc,
        provenance: {
          origin: "agent",
          runId: input.run.id,
          ...(input.batchId ? { batchId: input.batchId } : {}),
          proposalId,
          skill: input.skill,
          modelId: input.run.modelId,
          summary: safeBeatSummary.slice(0, 400) || rationale.slice(0, 400),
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
    proposedTitle: safeTitle,
    proposedDoc: doc,
    rationale,
    beatSummary: safeBeatSummary,
    continuityWarnings,
    status,
    createdAt: now,
    decidedAt,
    appliedSceneId,
    appliedRevisionId,
    ...(input.sequenceOrder !== undefined ? { sequenceOrder: input.sequenceOrder } : {}),
    ...(input.chapterGroupId ? { chapterGroupId: input.chapterGroupId } : {}),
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

/**
 * Stages an ordered multi-scene chapter arc produced by `chapter-writer` as
 * linked `DraftProposal` entries sharing `chapterGroupId` and `sequenceOrder`
 * (or immediately commits all scenes in order when `writingMode === "direct-commit"`).
 */
export function stageOrCommitChapterArc(
  db: Library,
  book: Book,
  input: {
    readonly run: Run;
    readonly writingMode: WritingMode;
    readonly batchId: string | null;
    readonly output: ChapterArcOutput;
  },
): DraftProposal[] {
  const chapterGroupId = uuid();
  const staged: DraftProposal[] = [];
  input.output.scenes.forEach((sceneItem, idx) => {
    const order = idx + 1;
    const rationale = sceneItem.handoffNote
      ? `${input.output.rationale} Handoff: ${sceneItem.handoffNote}`.slice(0, 1600)
      : input.output.rationale;
    const proposal = stageOrCommitDraft(db, book, {
      run: input.run,
      skill: "chapter-writer",
      mode: "create-scene",
      sceneId: null,
      baseRevisionId: null,
      writingMode: input.writingMode,
      batchId: input.batchId,
      sequenceOrder: order,
      chapterGroupId,
      output: {
        title: sceneItem.title,
        text: sceneItem.text,
        rationale,
        beatSummary: sceneItem.beatSummary,
        suggestedCanonNotes: idx === 0 ? input.output.suggestedCanonNotes : [],
      },
    });
    staged.push(proposal);
  });
  return staged;
}

/**
 * Accepts or rejects all pending draft proposals belonging to an orchestration batch
 * in exact `sequenceOrder` so multi-scene chapter arcs can be approved in one click.
 */
export function decideDraftBatch(
  db: Library,
  book: Book,
  cmd: Extract<Command, { type: "draft.decideBatch" }>,
): string {
  const pending = (book.draftProposals ?? [])
    .filter((item) => item.batchId === cmd.batchId && item.status === "pending")
    .sort((a, b) => (a.sequenceOrder ?? 999) - (b.sequenceOrder ?? 999) || a.createdAt - b.createdAt);
  if (pending.length === 0) {
    throw new Rejected("No pending manuscript drafts remain for this batch.");
  }
  let lastId = cmd.batchId;
  for (const proposal of pending) {
    lastId = decideDraftProposal(db, book, {
      type: "draft.decide",
      projectId: cmd.projectId,
      proposalId: proposal.id,
      decision: cmd.decision,
    });
  }
  return lastId;
}

export function formatChapterArcSummaryMessage(
  chapterTitle: string,
  proposals: readonly DraftProposal[],
  rationale: string,
  suggestedCanonNotes: readonly string[],
): string {
  const totalWords = proposals.reduce((sum, p) => sum + wordCount(p.proposedDoc.text), 0);
  const allAccepted = proposals.every((p) => p.status === "accepted");
  const header = allAccepted
    ? `Committed ${proposals.length}-scene chapter arc “${chapterTitle}” (${totalWords} words total) with provenance and rollback.`
    : `Staged ${proposals.length}-scene chapter arc “${chapterTitle}” (${totalWords} words total) — review each scene diff or accept all scenes in order.`;
  const sceneLines = proposals.map(
    (p, i) => `${i + 1}. ${p.proposedTitle} (${wordCount(p.proposedDoc.text)} words) — ${p.beatSummary}`,
  );
  const sections = [header, sceneLines.join("\n"), rationale];
  if (suggestedCanonNotes.length > 0) {
    sections.push(`Optional canon follow-ups:\n${suggestedCanonNotes.map((n) => `• ${n}`).join("\n")}`);
  }
  return sections.join("\n\n");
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
