import type { Change, Scene, Snapshot } from "@bookbind/core/protocol";
import { diffLines, diffSentences, diffWordsWithSpace } from "diff";
import { ArrowRight, Check, FileDiff, GitBranch, History, RotateCcw, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { countLabel, dateLabel, Modal, useAction } from "./common";
import { formatCanonStatus, formatModelBadge } from "./conversation/model";
import { read, session } from "./session";
import { Button } from "./ui/button";

function useRevision(projectId: string, id: string) {
  const [saved, setSaved] = useState<Scene>();
  useEffect(() => {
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
  return saved?.id === id ? saved : undefined;
}

export function ReviewList({ book, onReview }: { book: Snapshot; onReview: (id: string) => void }) {
  return (
    <section className="review-list">
      <header className="pane-heading">
        <FileDiff size={16} />
        <h2>Changes</h2>
      </header>
      <div className="review-body">
        {book.changes.length === 0 ? (
          <div className="quiet-state">
            <FileDiff size={24} />
            <h2>No edits to review</h2>
            <p>
              Proposals from continuity checks will appear here. You decide which edits enter the
              manuscript.
            </p>
          </div>
        ) : (
          book.changes
            .slice()
            .reverse()
            .map((item) => {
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
            })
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
};
function Compare({ previous, current }: { previous: Scene; current: Scene }) {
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
        <p className="hint">
          {mode === "text"
            ? "Saved version"
            : diff
              ? "What restoring this version will change. Formatting is hidden."
              : "Large change. Showing the saved text."}
        </p>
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
