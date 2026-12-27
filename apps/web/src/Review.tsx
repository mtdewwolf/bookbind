import type { Change, DraftProposal, Scene, Snapshot } from "@bookbind/core/protocol";
import { diffLines, diffSentences, diffWordsWithSpace } from "diff";
import { ArrowRight, Check, FileDiff, GitBranch, History, RotateCcw, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { countLabel, dateLabel, Modal, useAction } from "./common";
import { formatCanonStatus, formatModelBadge, formatSkillRole } from "./conversation/model";
import { read, session } from "./session";
import { Button } from "./ui/button";

function useRevision(projectId: string, id: string | null) {
  const [saved, setSaved] = useState<Scene>();
  useEffect(() => {
    if (!id) {
      setSaved(undefined);
      return;
    }
    let current = true;
    read({ method: "revision", projectId, revisionId: id })
      .then((value) => {
        if (current) setSaved(value);
      })
      .catch(session.report);
    return () => {
      current = false;
    };
  }, [projectId, id]);
  return id && saved?.id === id ? saved : undefined;
}

function formatWordDelta(after: number, before: number | null): string {
  if (before === null) return `New scene · ${countLabel(after, "word")}`;
  const delta = after - before;
  if (delta === 0) return countLabel(after, "word");
  return `${delta > 0 ? "+" : ""}${delta} ${Math.abs(delta) === 1 ? "word" : "words"}`;
}

export function ReviewList({
  book,
  onReview,
  onDraftReview,
}: {
  book: Snapshot;
  onReview: (id: string) => void;
  onDraftReview?: (id: string) => void;
}) {
  const drafts = book.draftProposals ?? [];
  const pendingCount =
    book.changes.filter((c) => c.status === "pending").length +
    drafts.filter((d) => d.status === "pending").length;
  const totalCount = book.changes.length + drafts.length;
  const resolvedCount = totalCount - pendingCount;
  const [filter, setFilter] = useState<"all" | "pending" | "resolved">(() =>
    pendingCount > 0 ? "pending" : "all",
  );
  const activeFilter = filter === "pending" && pendingCount === 0 ? "all" : filter;
  const matchesFilter = (status: string) =>
    activeFilter === "all" || (activeFilter === "pending" ? status === "pending" : status !== "pending");
  const visibleDrafts = drafts
    .slice()
    .reverse()
    .filter((proposal) => matchesFilter(proposal.status));
  const visibleChanges = book.changes
    .slice()
    .reverse()
    .filter((item) => matchesFilter(item.status));

  return (
    <section className="review-list">
      <header className="pane-heading review-pane-head">
        <FileDiff size={16} />
        <h2>Changes</h2>
        {totalCount > 0 && (
          <fieldset className="review-filters" aria-label="Filter changes">
            {pendingCount > 0 && (
              <button
                type="button"
                className="review-filter-pill"
                aria-pressed={activeFilter === "pending"}
                onClick={() => setFilter("pending")}
              >
                Pending <span>{pendingCount}</span>
              </button>
            )}
            <button
              type="button"
              className="review-filter-pill"
              aria-pressed={activeFilter === "all"}
              onClick={() => setFilter("all")}
            >
              All <span>{totalCount}</span>
            </button>
            {resolvedCount > 0 && (
              <button
                type="button"
                className="review-filter-pill"
                aria-pressed={activeFilter === "resolved"}
                onClick={() => setFilter("resolved")}
              >
                Resolved <span>{resolvedCount}</span>
              </button>
            )}
          </fieldset>
        )}
      </header>
      <div className="review-body">
        {totalCount === 0 ? (
          <div className="quiet-state">
            <FileDiff size={24} />
            <h2>No edits to review</h2>
            <p>
              Proposals from continuity checks and writing partners will appear here. Every accepted
              revision keeps prior author prose intact for rollback.
            </p>
          </div>
        ) : visibleDrafts.length === 0 && visibleChanges.length === 0 ? (
          <div className="quiet-state">
            <FileDiff size={22} />
            <p>No changes match this filter.</p>
          </div>
        ) : (
          <>
            {visibleDrafts.map((proposal) => {
              const target = proposal.sceneId
                ? book.scenes.find((s) => s.sceneId === proposal.sceneId)
                : undefined;
              const proposedWords = proposal.proposedDoc.text.match(/\S+/gu)?.length ?? 0;
              return (
                <button
                  className="change-row"
                  key={`draft:${proposal.id}`}
                  type="button"
                  onClick={() => onDraftReview?.(proposal.id)}
                >
                  <span className="row-between">
                    <strong>{proposal.proposedTitle}</strong>
                    <span className="chip" data-tone={proposal.status}>
                      {proposal.status}
                    </span>
                  </span>
                  <span className="hint">
                    {formatSkillRole(proposal.skill)} ·{" "}
                    {formatWordDelta(
                      proposedWords,
                      proposal.mode === "create-scene" ? null : (target?.words ?? null),
                    )}
                    {proposal.continuityWarnings.length > 0
                      ? ` · ${countLabel(proposal.continuityWarnings.length, "warning")}`
                      : ""}
                  </span>
                  {(proposal.beatSummary || proposal.rationale) && (
                    <span className="change-summary">{proposal.beatSummary || proposal.rationale}</span>
                  )}
                  <span className="hint">{dateLabel(proposal.createdAt)}</span>
                </button>
              );
            })}
            {visibleChanges.map((item) => {
              const scene = book.scenes.find((s) => s.sceneId === item.sceneId);
              return (
                <button
                  className="change-row"
                  key={item.id}
                  type="button"
                  onClick={() => onReview(item.id)}
                >
                  <span className="row-between">
                    <strong>{scene?.title}</strong>
                    <span className="chip" data-tone={item.status}>
                      {item.status}
                    </span>
                  </span>
                  <span className="edited-words">
                    <del>{item.diagnostic.actual}</del>
                    <ArrowRight size={14} />
                    <ins>{item.replacement}</ins>
                  </span>
                  <span className="hint">{dateLabel(item.createdAt)}</span>
                </button>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}

function passage(text: string, change: Change) {
  const { from, to } = change.diagnostic;
  const left = Math.max(0, from - 260, text.lastIndexOf("\n", from) + 1);
  const lineEnd = text.indexOf("\n", to);
  const right = Math.min(lineEnd === -1 ? text.length : lineEnd, to + 260);
  return {
    before: (left > 0 && text[left - 1] !== "\n" ? "…" : "") + text.slice(left, from),
    after: text.slice(to, right) + (right < text.length && text[right] !== "\n" ? "…" : ""),
  };
}

export function Review({
  book,
  change,
  onClose,
  onApplied,
}: {
  book: Snapshot;
  change: Change;
  onClose: () => void;
  onApplied: (sceneId: string) => void;
}) {
  const base = useRevision(book.project.id, change.baseId);
  const { busy, run } = useAction();
  const diag = change.diagnostic;
  const context = base && passage(base.doc.text, change);
  const source = book.runs.find((item) => item.id === change.runId);
  const entry = book.canon.find((item) => item.id === diag.entityId && item.version === diag.version);
  const decide = (decision: "accept" | "reject") =>
    run(async () => {
      await session.dispatch({
        type: "change.decide",
        projectId: book.project.id,
        changeId: change.id,
        decision,
      });
      if (decision === "accept") onApplied(change.sceneId);
      onClose();
    });
  return (
    <Modal
      title="Review correction"
      wide
      onClose={onClose}
      description={
        base
          ? `${base.title} · ${source ? formatModelBadge(source.modelId, session.snapshot().catalog, Boolean(window.bookbind?.remoteHost)) : "Continuity"} · ${dateLabel(change.createdAt)}`
          : "Loading the original revision…"
      }
    >
      {context && (
        <div className="review-diff">
          <section>
            <h3>Original</h3>
            <p>
              {context.before}
              <del>{diag.actual}</del>
              {context.after}
            </p>
          </section>
          <section>
            <h3>Proposed</h3>
            <p>
              {context.before}
              <ins>{change.replacement}</ins>
              {context.after}
            </p>
          </section>
        </div>
      )}
      <section className="reason">
        <strong>
          {entry?.name} · {entry ? formatCanonStatus(entry.status) : "Previous"} canon v{diag.version}
        </strong>
        <p>{change.rationale}</p>
      </section>
      {change.status === "pending" ? (
        <div className="action-row">
          <Button variant="outline" disabled={busy} onClick={() => decide("reject")}>
            <X />
            Reject
          </Button>
          <Button disabled={!base || busy} onClick={() => decide("accept")}>
            <Check />
            Accept change
          </Button>
        </div>
      ) : (
        <p className="hint">
          {change.status === "outdated"
            ? "The scene or canon has changed. Check the current text again."
            : `This correction was ${change.status}.`}
        </p>
      )}
    </Modal>
  );
}

const revisionLabels: Record<Scene["reason"], string> = {
  created: "First draft",
  edited: "Autosave",
  snapshot: "Snapshot",
  forked: "Alternative",
  correction: "Accepted edit",
  restored: "Restored",
  "agent-draft": "Agent draft",
  "agent-revision": "Agent revision",
  "agent-expansion": "Agent expansion",
};

export function DraftReview({
  book,
  proposal,
  onClose,
  onApplied,
}: {
  book: Snapshot;
  proposal: DraftProposal;
  onClose: () => void;
  onApplied: (sceneId: string) => void;
}) {
  const base = useRevision(book.project.id, proposal.baseRevisionId);
  const baseLoading = proposal.baseRevisionId !== null && !base;
  const { busy, run } = useAction();
  const modelLabel = formatModelBadge(
    proposal.modelId,
    session.snapshot().catalog,
    Boolean(window.bookbind?.remoteHost),
  );
  const proposedScene: Scene = {
    id: proposal.id,
    sceneId: proposal.sceneId ?? proposal.id,
    parentId: proposal.baseRevisionId,
    sourceId: null,
    createdAt: proposal.createdAt,
    title: proposal.proposedTitle,
    reason: proposal.mode === "create-scene" ? "agent-draft" : "agent-revision",
    changeId: null,
    words: proposal.proposedDoc.text.match(/\S+/gu)?.length ?? 0,
    doc: proposal.proposedDoc,
  };
  const compareBase: Scene = base ?? {
    ...proposedScene,
    id: "empty-base",
    doc: { text: "", marks: [] },
    words: 0,
  };

  const decide = (decision: "accept" | "fork" | "reject") =>
    run(async () => {
      await session.dispatch({
        type: "draft.decide",
        projectId: book.project.id,
        proposalId: proposal.id,
        decision,
        ...(decision === "fork" ? { title: `${proposal.proposedTitle.slice(0, 125)} · Alt` } : {}),
      });
      const updated = session.snapshot().book?.draftProposals?.find((item) => item.id === proposal.id);
      if ((decision === "accept" || decision === "fork") && updated?.appliedSceneId) {
        onApplied(updated.appliedSceneId);
      }
      onClose();
    });

  return (
    <Modal
      title="Review manuscript draft"
      wide
      onClose={onClose}
      description={`${formatSkillRole(proposal.skill)} · ${modelLabel} · ${dateLabel(proposal.createdAt)}`}
    >
      {baseLoading ? (
        <p role="status">Loading original scene revision…</p>
      ) : (
        <Compare previous={proposedScene} current={compareBase} addedLabel="Proposed" />
      )}
      <section className="reason">
        <div className="row-between">
          <strong>{proposal.beatSummary || proposal.proposedTitle}</strong>
          <span className="hint">
            {formatWordDelta(
              proposedScene.words,
              proposal.mode === "create-scene" ? null : compareBase.words,
            )}
          </span>
        </div>
        <p>{proposal.rationale}</p>
        {proposal.continuityWarnings.length > 0 && (
          <p className="review-warning-box">
            Continuity warnings ({proposal.continuityWarnings.length}):{" "}
            {proposal.continuityWarnings
              .slice(0, 3)
              .map((w) => w.message)
              .join(" · ")}
          </p>
        )}
      </section>
      {proposal.status === "pending" ? (
        <div className="action-row">
          <Button variant="outline" disabled={busy} onClick={() => decide("reject")}>
            <X />
            Reject
          </Button>
          <Button variant="outline" disabled={busy || baseLoading} onClick={() => decide("fork")}>
            <GitBranch />
            Fork as new scene
          </Button>
          <Button disabled={busy || baseLoading} onClick={() => decide("accept")}>
            <Check />
            {proposal.mode === "create-scene" ? "Create scene" : "Accept as revision"}
          </Button>
        </div>
      ) : proposal.status === "outdated" ? (
        <div className="action-row">
          <p className="hint">
            The target scene changed since this draft was written. You can still fork it into a new
            scene.
          </p>
          <Button disabled={busy} onClick={() => decide("fork")}>
            <GitBranch />
            Fork as new scene
          </Button>
        </div>
      ) : (
        <div className="action-row">
          <p className="hint">
            This draft was {proposal.status}. Prior author revisions stay immutable in Revision history.
          </p>
          {proposal.appliedSceneId && (
            <Button
              onClick={() => {
                if (proposal.appliedSceneId) onApplied(proposal.appliedSceneId);
                onClose();
              }}
            >
              Open scene
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}
function Compare({
  previous,
  current,
  addedLabel = "Restored",
}: {
  previous: Scene;
  current: Scene;
  addedLabel?: string;
}) {
  const [mode, setMode] = useState<"words" | "sentences" | "paragraphs" | "text">("words");
  const diff = useMemo(() => {
    if (mode === "text" || previous.id === current.id) return;
    const options = { timeout: 125, maxEditLength: 1500 };
    const before = current.doc.text,
      after = previous.doc.text;
    const changes =
      mode === "words"
        ? diffWordsWithSpace(before, after, options)
        : mode === "sentences"
          ? diffSentences(before, after, options)
          : diffLines(before, after, options);
    let offset = 0;
    return changes?.map((part) => {
      const pos = offset;
      offset += part.value.length;
      return { ...part, pos };
    });
  }, [mode, previous, current]);
  return (
    <section className="revision-view">
      <div className="row-between">
        <h3>{previous.title}</h3>
        {previous.id !== current.id && (
          <select
            aria-label="Comparison"
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="words">Words</option>
            <option value="sentences">Sentences</option>
            <option value="paragraphs">Paragraphs</option>
            <option value="text">Saved text</option>
          </select>
        )}
      </div>
      {previous.id !== current.id && (
        <div className="revision-legend-row">
          <p className="hint">
            {mode === "text"
              ? "Saved version"
              : diff
                ? addedLabel === "Proposed"
                  ? "Comparing proposed draft against current scene."
                  : "What restoring this version will change. Formatting is hidden."
                : "Large change. Showing the saved text."}
          </p>
          {diff && (
            <span className="diff-legend" aria-hidden="true">
              <del>Current</del>
              <ins>{addedLabel}</ins>
            </span>
          )}
        </div>
      )}
      <div className="revision-copy">
        {diff
          ? diff.map((hunk) => {
              return (
                <Fragment key={hunk.pos}>
                  {hunk.removed ? (
                    <del>{hunk.value}</del>
                  ) : hunk.added ? (
                    <ins>{hunk.value}</ins>
                  ) : (
                    hunk.value
                  )}
                </Fragment>
              );
            })
          : previous.doc.text || <em>Empty scene</em>}
      </div>
    </section>
  );
}

export function RevisionHistory({
  book,
  scene,
  onClose,
  onFork,
}: {
  book: Snapshot;
  scene: Scene;
  onClose: () => void;
  onFork: (id: string) => void;
}) {
  const history = book.revisions.filter((item) => item.sceneId === scene.sceneId).reverse();
  const [selected, setSelected] = useState(scene.id);
  const { run, busy } = useAction();
  const previous = useRevision(book.project.id, selected);
  const projectId = book.project.id;
  const scope = { projectId, sceneId: scene.sceneId, baseId: scene.id };
  return (
    <Modal
      wide
      title="Revision history"
      onClose={onClose}
      description="Restoring a version creates a new revision. The current draft stays in history."
    >
      <div className="history-layout">
        <div className="history-list">
          {history.map((item, i) => (
            <button
              type="button"
              key={item.id}
              onClick={() => setSelected(item.id)}
              aria-current={selected === item.id}
            >
              <strong>
                {revisionLabels[item.reason]} · v{history.length - i}
              </strong>
              {item.provenance?.origin === "agent" && (
                <small>
                  Agent · {formatSkillRole(item.provenance.skill)}
                  {item.provenance.modelId
                    ? ` · ${formatModelBadge(item.provenance.modelId, session.snapshot().catalog, Boolean(window.bookbind?.remoteHost))}`
                    : ""}
                </small>
              )}
              <small>{dateLabel(item.createdAt)}</small>
              <small>
                {countLabel(item.words, "word")}
                {item.id === scene.id ? " · Current" : ""}
              </small>
            </button>
          ))}
        </div>
        {previous ? (
          <Compare previous={previous} current={scene} />
        ) : (
          <p role="status">Opening revision…</p>
        )}
      </div>
      <div className="action-row">
        <Button
          variant="outline"
          disabled={!previous || busy}
          onClick={() =>
            run(async () => {
              const { id } = await session.dispatch({
                type: "scene.fork",
                projectId,
                sourceId: selected,
                title: `${scene.title.slice(0, 125)} · Alternative`,
              });
              onFork(id);
              onClose();
            })
          }
        >
          <GitBranch />
          Make alternative
        </Button>
        {selected === scene.id ? (
          <Button
            disabled={busy}
            onClick={() =>
              run(async () => {
                const { id } = await session.dispatch({ type: "scene.snapshot", ...scope });
                setSelected(id);
              })
            }
          >
            <History />
            Save snapshot
          </Button>
        ) : (
          <Button
            disabled={!previous || busy}
            onClick={() =>
              run(async () => {
                await session.dispatch({ type: "scene.restore", ...scope, sourceId: selected });
                onClose();
              })
            }
          >
            <RotateCcw />
            Restore version
          </Button>
        )}
      </div>
    </Modal>
  );
}
