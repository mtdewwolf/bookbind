import { currentCanon, type Diagnostic, established } from "@bookbind/core";
import { diagnose, matchExceptions } from "@bookbind/core/compiler";
import { analyzeProse, type ProseCategory, type ProseReport } from "@bookbind/core/prose";
import type { Catalog, Scene, Snapshot, Thread } from "@bookbind/core/protocol";
import {
  ArrowRight,
  BookCheck,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Feather,
  History,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PenLine,
  Plus,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { countLabel, IconButton, useAction } from "./common";
import type { Drafts } from "./drafts";
import { ManuscriptEditor } from "./editor/ManuscriptEditor";
import { session } from "./session";
import { Button } from "./ui/button";

export function EmptyManuscript({ book, onNew }: { book: Snapshot; onNew: () => void }) {
  return (
    <section className="empty-manuscript">
      <header className="pane-heading">
        <PenLine size={16} />
        <h2>Manuscript</h2>
      </header>
      <div className="quiet-state">
        <span className="eyebrow">{book.project.format}</span>
        <h1>{book.project.title}</h1>
        <p>
          Start with a scene or import a draft. As you write, Bookbind checks the details you’ve
          approved.
        </p>
        <Button onClick={onNew}>
          <Plus />
          New scene
        </Button>
      </div>
    </section>
  );
}

type WriterProps = {
  book: Snapshot;
  scene: Scene;
  drafts: Drafts;
  thread?: Thread;
  catalog: Catalog;
  focused?: boolean;
  onToggleFocus?: () => void;
  onHistory: () => void;
  onReview: (id: string) => void;
  onEntry: (id: string) => void;
  onCopy: (id: string) => void;
  onChat: () => void;
};

export function Write(props: WriterProps) {
  const { book, drafts, scene: head, onCopy, onHistory, focused = false, onToggleFocus } = props;
  const scene = drafts.value(head);
  const [selection, setSelection] = useState<number | null>(null);
  const [proseOpen, setProseOpen] = useState(false);
  const [proseIndex, setProseIndex] = useState(0);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [selectedText, setSelectedText] = useState("");
  const [lockedPassage, setLockedPassage] = useState("");
  const canon = useMemo(() => currentCanon(book.canon).filter(established), [book.canon]);
  const { findings, exceptions } = useMemo(() => {
    const all = diagnose(scene.doc.text, canon);
    const active = book.exceptions.filter((entry) => entry.baseId === head.id);
    const matched = matchExceptions(head.doc.text, scene.doc.text, active, all);
    return {
      findings: all.filter((d) => !matched.has(d)),
      exceptions: Array.from(matched, ([issue, entry]) => ({ ...entry, issue })),
    };
  }, [scene.doc.text, canon, head.id, head.doc.text, book.exceptions]);
  const prose: ProseReport | null = useMemo(
    () => (proseOpen ? analyzeProse(scene.doc.text, { format: book.project.format }) : null),
    [proseOpen, scene.doc.text, book.project.format],
  );
  const count = findings.length;
  const index = Math.min(selection ?? 0, Math.max(0, count - 1));
  const item = findings[index];
  const noteCount = prose?.notes.length ?? 0;
  const activeProseIndex = Math.min(proseIndex, Math.max(0, noteCount - 1));
  const first = book.revisions.find((r) => r.sceneId === head.sceneId);
  const source = first?.sourceId && book.revisions.find((r) => r.id === first.sourceId);
  const number = book.scenes.findIndex((s) => s.sceneId === head.sceneId) + 1;
  const { run, busy } = useAction();
  const activePassage = useMemo(() => {
    const candidate = selectedText.trim() ? selectedText : lockedPassage;
    if (!candidate.trim()) return "";
    return scene.doc.text.includes(candidate) ? candidate : "";
  }, [selectedText, lockedPassage, scene.doc.text]);
  const show = (n: number) => {
    setProseOpen(false);
    setReviseOpen(false);
    setSelection(n);
    document.querySelector(`[data-diagnostic-index="${n}"]`)?.scrollIntoView({ block: "center" });
  };
  return (
    <section className="writer" aria-label="Manuscript">
      <div className="writing-area">
        <ManuscriptEditor
          value={scene.doc}
          onChange={(doc) => drafts.edit(head, { doc })}
          onSelectionChange={(text) => {
            setSelectedText(text);
            if (text.trim()) setLockedPassage(text);
          }}
          diagnostics={findings}
          onDiagnostic={(d) => {
            setProseOpen(false);
            setReviseOpen(false);
            setSelection(
              Math.max(
                0,
                findings.findIndex((f) => f.from === d.from && f.entityId === d.entityId),
              ),
            );
          }}
          heading={
            <div className="scene-heading">
              <div className="eyebrow">
                {source ? `Alternative to ${source.title}` : `Scene ${String(number).padStart(2, "0")}`}
              </div>
              <input
                aria-label="Edit scene title"
                placeholder="Untitled scene"
                value={scene.title}
                maxLength={140}
                onBlur={() => {
                  if (!scene.title.trim()) drafts.edit(head, { title: head.title });
                }}
                onChange={(e) => drafts.edit(head, { title: e.target.value })}
              />
            </div>
          }
          tools={
            <>
              <IconButton label="Revision history" icon={History} onClick={onHistory} />
              {onToggleFocus && (
                <IconButton
                  label={focused ? "Exit focus mode" : "Focus mode"}
                  icon={focused ? Minimize2 : Maximize2}
                  pressed={focused}
                  onClick={onToggleFocus}
                />
              )}
            </>
          }
        />
      </div>
      {drafts.state === "failed" && (
        <div className="save-conflict">
          <p>Your draft is still here. Retry the save or keep it as a separate scene.</p>
          <div className="action-row">
            <Button variant="outline" size="sm" disabled={busy} onClick={drafts.flush}>
              Retry save
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const id = await drafts.copy();
                  if (id) onCopy(id);
                })
              }
            >
              Save as new scene
            </Button>
          </div>
        </div>
      )}
      <div className="checks">
        <div className="check-line">
          <button
            type="button"
            data-active={count > 0}
            className="check-toggle"
            aria-expanded={selection !== null}
            onClick={() => {
              setProseOpen(false);
              setReviseOpen(false);
              setSelection(selection === null ? 0 : null);
            }}
          >
            {count ? <CircleAlert size={15} /> : <BookCheck size={15} />}
            {count
              ? countLabel(count, "continuity issue")
              : exceptions.length
                ? `${exceptions.length} intentional`
                : "Continuity"}
            {selection !== null ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <button
            type="button"
            data-active={proseOpen}
            className="check-toggle"
            aria-expanded={proseOpen}
            onClick={() => {
              setSelection(null);
              setReviseOpen(false);
              setProseOpen((open) => !open);
            }}
          >
            <Feather size={14} />
            Prose craft
            {proseOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          {(reviseOpen || activePassage.length > 0) && (
            <button
              type="button"
              data-active={true}
              className="check-toggle"
              aria-expanded={reviseOpen}
              onClick={() => {
                setSelection(null);
                setProseOpen(false);
                setReviseOpen((open) => !open);
              }}
            >
              <Sparkles size={14} />
              Revise selection
              {reviseOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          )}
          {selection !== null && count > 1 && (
            <div className="paging">
              <IconButton
                label="Previous issue"
                icon={ChevronLeft}
                onClick={() => show((index + count - 1) % count)}
              />
              {index + 1} of {count}
              <IconButton
                label="Next issue"
                icon={ChevronRight}
                onClick={() => show((index + 1) % count)}
              />
            </div>
          )}
          {proseOpen && noteCount > 1 && (
            <div className="paging">
              <IconButton
                label="Previous craft note"
                icon={ChevronLeft}
                onClick={() => setProseIndex((activeProseIndex + noteCount - 1) % noteCount)}
              />
              {activeProseIndex + 1} of {noteCount}
              <IconButton
                label="Next craft note"
                icon={ChevronRight}
                onClick={() => setProseIndex((activeProseIndex + 1) % noteCount)}
              />
            </div>
          )}
          <span className="save-state" role="status">
            {drafts.state === "saved" && <Check size={13} />}
            {
              { saved: "Saved", saving: "Saving…", pending: "Unsaved", failed: "Save failed" }[
                drafts.state
              ]
            }
          </span>
        </div>
        {selection !== null && (
          <div className="check-body">
            {item ? (
              <Issue {...props} key={`${item.entityId}-${item.from}-${item.version}`} issue={item} />
            ) : (
              <p className="hint">
                {canon.length
                  ? "No conflicts found in eye color, hair color, age, location, possession, injury, or knowledge. Select an underlined word or press Alt+Enter to inspect a match."
                  : "Approve a character with eye color, hair color, age, location, possession, injury, or knowledge to check the scene as you write."}
              </p>
            )}
            {exceptions.map((x) => (
              <div className="row-between exception" key={x.id}>
                <p>
                  <strong>Intentional</strong> · “{x.issue.evidence}”<br />
                  {x.reason}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    run(() =>
                      session.dispatch({
                        type: "exception.remove",
                        projectId: book.project.id,
                        exceptionId: x.id,
                      }),
                    )
                  }
                >
                  Check again
                </Button>
              </div>
            ))}
          </div>
        )}
        {proseOpen && prose && (
          <ProseCraft
            {...props}
            report={prose}
            format={book.project.format}
            index={activeProseIndex}
            text={scene.doc.text}
          />
        )}
        {reviseOpen && (
          <ReviseSelection
            {...props}
            passage={activePassage}
            onClose={() => {
              setReviseOpen(false);
              setLockedPassage("");
            }}
          />
        )}
      </div>
    </section>
  );
}

function Issue({
  issue,
  book,
  thread,
  scene,
  drafts,
  catalog,
  onReview,
  onEntry,
  onChat,
}: WriterProps & { issue: Diagnostic }) {
  const [reason, setReason] = useState<string | null>(null);
  const { run, busy } = useAction();
  const model = catalog.models.find((m) => m.id === thread?.modelId);
  const canon = book.canon.find((c) => c.id === issue.entityId && c.version === issue.version);
  const active = book.runs.find((r) => r.threadId === thread?.id && r.status === "running");
  const waiting =
    !drafts.dirty &&
    book.changes.find(
      (item) =>
        item.status === "pending" &&
        item.baseId === scene.id &&
        item.diagnostic.entityId === issue.entityId &&
        item.diagnostic.from === issue.from,
    );
  const paragraph = drafts
    .value(scene)
    .doc.text.slice(0, issue.to)
    .split("\n")
    .filter((line) => line.trim()).length;
  const commit = (why?: string) =>
    run(async () => {
      const text = drafts.value(scene).doc.text;
      if (!(await drafts.flush())) return;
      const latest = session.snapshot().book?.scenes.find((s) => s.sceneId === scene.sceneId);
      if (!latest || latest.doc.text !== text)
        throw Error("The scene has changed. Check the current version.");
      const scope = {
        projectId: book.project.id,
        sceneId: scene.sceneId,
        baseId: latest.id,
        from: issue.from,
        entityId: issue.entityId,
        version: issue.version,
      };
      if (why) await session.dispatch({ type: "exception.add", ...scope, reason: why });
      else if (thread && model)
        await session.dispatch({
          type: "correction.request",
          ...scope,
          threadId: thread.id,
          modelId: model.id,
        });
    });
  return (
    <div className="issue">
      <p className="hint">
        {issue.severity === "error" ? "Error" : "Warning"} · Paragraph {paragraph} ·{" "}
        {Math.round(issue.confidence * 100)}% match confidence
      </p>
      <h3>{issue.message}</h3>
      <blockquote>{issue.evidence}</blockquote>
      <div className="row-between">
        <button type="button" className="text-link" onClick={() => onEntry(issue.entityId)}>
          {canon?.name} · {canon?.status === "locked" ? "Locked" : "Approved"} v{issue.version}{" "}
          <ArrowRight size={13} />
        </button>
        <span className="hint">{issue.resolution}</span>
      </div>
      {reason !== null ? (
        <form
          className="stack tight"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) commit(reason);
          }}
        >
          <label className="field">
            Reason for this exception
            <input
              maxLength={400}
              required
              placeholder="A flashback, a disguise, an unreliable narrator…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p className="hint">
            Unrelated edits keep this exception. Changing the sentence or canon brings the check back.
          </p>
          <div className="action-row">
            <Button type="button" size="sm" variant="ghost" onClick={() => setReason(null)}>
              Cancel
            </Button>
            <Button size="sm" type="submit" disabled={!reason.trim() || busy}>
              Save exception
            </Button>
          </div>
        </form>
      ) : (
        <>
          {!waiting && model && model.provider !== "local" && (
            <p className="hint">{model.name} receives the conflict and a short passage around it.</p>
          )}
          <div className="action-row">
            <Button size="sm" variant="ghost" onClick={() => setReason("")}>
              Mark intentional
            </Button>
            {waiting ? (
              <Button size="sm" onClick={() => onReview(waiting.id)}>
                Review correction
                <ArrowRight />
              </Button>
            ) : active ? (
              <Button size="sm" variant="outline" onClick={onChat}>
                <LoaderCircle className="animate-spin" />
                View activity
              </Button>
            ) : model ? (
              <Button size="sm" disabled={busy} onClick={() => commit()}>
                <Sparkles />
                Propose correction
              </Button>
            ) : (
              <Button size="sm" onClick={onChat}>
                {thread ? "Choose a model" : "Start a thread"}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const PROSE_LABELS: Record<ProseCategory, string> = {
  rhythm: "Rhythm",
  repetition: "Repetition",
  filtering: "Filtering",
  clutter: "Clutter",
};

function ProseCraft({
  book,
  scene,
  drafts,
  thread,
  catalog,
  onChat,
  report,
  format,
  index,
  text,
}: WriterProps & {
  report: ProseReport;
  format: string;
  index: number;
  text: string;
}) {
  const { metrics, notes } = report;
  const { run, busy } = useAction();
  const model = catalog.models.find((m) => m.id === thread?.modelId);
  const active = book.runs.find((r) => r.threadId === thread?.id && r.status === "running");
  const note = notes[index];
  const paragraph = note
    ? text
        .slice(0, note.to)
        .split("\n")
        .filter((line) => line.trim()).length
    : 0;
  const requestReview = (skill: "prose-refine" | "dialogue-review") =>
    run(async () => {
      if (!thread || !model) return;
      const currentText = drafts.value(scene).doc.text;
      if (!(await drafts.flush())) return;
      const latest = session.snapshot().book?.scenes.find((s) => s.sceneId === scene.sceneId);
      if (!latest || latest.doc.text !== currentText)
        throw Error("The scene has changed. Check the current version.");
      await session.dispatch({
        type: "editorial.review",
        projectId: book.project.id,
        sceneId: scene.sceneId,
        baseId: latest.id,
        threadId: thread.id,
        modelId: model.id,
        skill,
      });
      onChat();
    });
  return (
    <section className="check-body" aria-label="Prose craft">
      <div className="prose-metrics">
        <span>
          <strong>{metrics.sentences}</strong> {metrics.sentences === 1 ? "sentence" : "sentences"}
        </span>
        <span>
          Avg <strong>{metrics.avgSentenceWords}</strong> words
        </span>
        {metrics.sentences > 0 && (
          <span>
            Range{" "}
            <strong>
              {metrics.shortestSentence}–{metrics.longestSentence}
            </strong>{" "}
            (spread {metrics.lengthSpread})
          </span>
        )}
        <span>
          Dialogue <strong>{Math.round(metrics.dialogueShare * 100)}%</strong>
        </span>
      </div>
      {note ? (
        <div className="issue">
          <div className="row-between">
            <span className="prose-badge">{PROSE_LABELS[note.category]}</span>
            <span className="hint">Advisory · Paragraph {paragraph} · On-device</span>
          </div>
          <h3>{note.message}</h3>
          <blockquote>{note.excerpt}</blockquote>
          <p className="hint">{note.suggestion}</p>
        </div>
      ) : (
        <p className="hint">
          {metrics.words === 0
            ? "Write a few sentences to see cadence metrics and optional editorial craft notes."
            : format === "Poetry"
              ? "No narration echoes or filter notes found. Prose sentence-cadence checks stay off for poetry."
              : "No rhythm echoes, close repetitions, or filter-verb habits flagged in this scene."}
        </p>
      )}
      {metrics.words > 0 && (
        <div className="prose-actions">
          {model && model.provider !== "local" && (
            <p className="hint">
              {model.name} receives this scene and your voice preferences, returning notes in the thread
              without editing prose.
            </p>
          )}
          <div className="action-row">
            {active ? (
              <Button size="sm" variant="outline" onClick={onChat}>
                <LoaderCircle className="animate-spin" />
                View activity
              </Button>
            ) : model ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => requestReview("prose-refine")}
                >
                  <Sparkles />
                  Review prose
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => requestReview("dialogue-review")}
                >
                  Review dialogue
                </Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={onChat}>
                {thread ? "Choose a model" : "Start a thread"}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ReviseSelection({
  book,
  scene,
  drafts,
  thread,
  catalog,
  onChat,
  passage,
  onClose,
}: WriterProps & {
  passage: string;
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const { run, busy } = useAction();
  const model = catalog.models.find((m) => m.id === thread?.modelId);
  const active =
    book.runs.some(
      (r) => r.threadId === thread?.id && (r.status === "running" || r.status === "queued"),
    ) ||
    (book.batches ?? []).some(
      (b) =>
        b.parentThreadId === thread?.id &&
        (b.status === "planning" ||
          b.status === "awaiting-approval" ||
          b.status === "executing" ||
          b.status === "critiquing" ||
          b.status === "synthesizing"),
    );
  const preview = passage.length > 360 ? `${passage.slice(0, 360).trimEnd()}…` : passage;

  const submit = () =>
    run(async () => {
      if (!thread || !model || !passage) return;
      const currentText = drafts.value(scene).doc.text;
      if (!(await drafts.flush())) return;
      const latest = session.snapshot().book?.scenes.find((s) => s.sceneId === scene.sceneId);
      if (!latest || latest.doc.text !== currentText) {
        throw Error("The scene has changed. Re-select the passage and try again.");
      }
      if (!latest.doc.text.includes(passage)) {
        throw Error("The highlighted passage no longer matches this scene. Re-select it first.");
      }
      await session.dispatch({
        type: "draft.request",
        projectId: book.project.id,
        threadId: thread.id,
        modelId: model.id,
        skill: "scene-reviser",
        mode: "revise-scene",
        sceneId: scene.sceneId,
        baseId: latest.id,
        writingMode: "propose",
        selectedText: passage,
        instruction:
          instruction.trim() ||
          "Tighten and elevate this passage while preserving author voice and established canon.",
      });
      setInstruction("");
      onClose();
      onChat();
    });

  return (
    <section className="check-body revise-selection" aria-label="Revise selection">
      {!passage ? (
        <p className="hint">
          Highlight any sentence or paragraph in the manuscript above to stage a surgical,
          voice-preserving revision without altering surrounding text or formatting.
        </p>
      ) : (
        <form
          className="issue"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && thread && model && !active) void submit();
          }}
        >
          <div className="row-between">
            <span className="prose-badge">Selected passage</span>
            <span className="hint">{passage.length} chars · lossless span patch</span>
          </div>
          <blockquote>{preview}</blockquote>
          <label className="field">
            How should Scene reviser revise this passage?
            <input
              maxLength={600}
              placeholder="Tighten the tension, sharpen the subtext, cut filter verbs…"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </label>
          {model && model.provider !== "local" && (
            <p className="hint">
              {model.name} stages a diff patch targeting only this passage. Surrounding paragraphs and
              formatting stay untouched.
            </p>
          )}
          <div className="action-row">
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {active ? (
              <Button type="button" size="sm" variant="outline" onClick={onChat}>
                <LoaderCircle className="animate-spin" />
                View activity
              </Button>
            ) : model ? (
              <Button type="submit" size="sm" disabled={busy}>
                <Sparkles />
                Stage selection revision
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" onClick={onChat}>
                {thread ? "Choose a model" : "Start a thread"}
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
