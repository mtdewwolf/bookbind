import { type Format, formats } from "@bookbind/core";
import { cbzUnsupported } from "@bookbind/core/cbz";
import { preflightBook } from "@bookbind/core/export";
import type { Catalog, Project, Snapshot } from "@bookbind/core/protocol";
import {
  ArrowRight,
  BookCheck,
  BookOpen,
  ChevronDown,
  CircleAlert,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  FileType2,
  FolderOpen,
  HardDrive,
  KeyRound,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import artwork from "./art/first-light.png";
import { Brand, dateLabel, Modal, Theme, useAction } from "./common";
import { type CredentialStatus, type ExportFormat, session } from "./session";
import { Button } from "./ui/button";

export function NewBook({ onDone }: { onDone?: () => void }) {
  const [format, setFormat] = useState<Format>("Novel");
  const [title, setTitle] = useState("");
  const [series, setSeries] = useState("");
  const [volume, setVolume] = useState("");
  const { run, busy } = useAction();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmedSeries = series.trim() || null;
        const parsedVolume = trimmedSeries && volume.trim() ? Number(volume) : null;
        run(async () => {
          await session.dispatch({
            type: "project.create",
            title: title.trim() || "Untitled book",
            format,
            ...(trimmedSeries ? { series: trimmedSeries } : {}),
            ...(parsedVolume && Number.isInteger(parsedVolume) && parsedVolume > 0 && parsedVolume <= 999
              ? { volume: parsedVolume }
              : {}),
          });
          onDone?.();
        });
      }}
    >
      <label className="field">
        Working title
        <input
          type="text"
          autoComplete="off"
          maxLength={140}
          placeholder="Untitled book"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="field">
        Book format
        <span className="select-wrap">
          <BookOpen size={17} />
          <select
            aria-label="Book format"
            value={format}
            onChange={(e) => setFormat(e.target.value as Format)}
          >
            {formats.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown size={16} />
        </span>
      </label>
      <details className="series-fold">
        <summary>Part of a series? (optional)</summary>
        <div className="metadata">
          <label className="field">
            Series or universe
            <input
              type="text"
              autoComplete="off"
              maxLength={140}
              placeholder="Optional series"
              value={series}
              onChange={(e) => setSeries(e.target.value)}
            />
          </label>
          <label className="field">
            Volume
            <input
              type="number"
              min={1}
              max={999}
              placeholder="1"
              disabled={!series.trim()}
              value={volume}
              onChange={(e) => setVolume(e.target.value)}
            />
          </label>
        </div>
      </details>
      <Button className="main-action" type="submit" disabled={busy}>
        Create book <ArrowRight size={17} />
      </Button>
    </form>
  );
}

export function RestoreButton({ onDone }: { onDone?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  return (
    <>
      <input
        hidden
        type="file"
        ref={input}
        aria-label="Project archive"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file)
            run(async () => {
              await session.restore(file);
              onDone?.();
            });
        }}
      />
      <Button variant="ghost" className="restore" disabled={busy} onClick={() => input.current?.click()}>
        <FolderOpen />
        Restore from backup
      </Button>
    </>
  );
}
export function Welcome() {
  return (
    <main className="welcome">
      <header>
        <Brand />
        <Theme />
      </header>
      <div className="welcome-inner">
        <img className="welcome-art" src={artwork} alt="" draggable="false" />
        <div className="welcome-form">
          <h1>Start a new book</h1>
          <p>Bring a rough idea, a first draft, or just a title.</p>
          <NewBook />
          <div className="restore-line">
            <RestoreButton />
          </div>
        </div>
      </div>
      <footer>
        <HardDrive size={15} />
        Your work is saved automatically in your library.
      </footer>
    </main>
  );
}
export function Books({
  projects,
  onOpenBook,
  switching,
  current,
  onClose,
  onCreate,
}: {
  projects: Project[];
  onOpenBook: (id: string) => Promise<void>;
  switching: boolean;
  current: string;
  onClose: () => void;
  onCreate: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? projects.filter(
        (item) =>
          item.title.toLowerCase().includes(needle) ||
          item.format.toLowerCase().includes(needle) ||
          (item.series?.toLowerCase().includes(needle) ?? false),
      )
    : projects;
  return (
    <Modal title="Your library" onClose={onClose}>
      {projects.length >= 4 && (
        <input
          className="credential-input"
          type="search"
          aria-label="Search library"
          placeholder="Filter books by title, series, or format…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="scroll-list">
        {visible.length === 0 ? (
          <p className="hint">No books match “{query.trim()}”.</p>
        ) : (
          visible.map((item) => (
            <button
              type="button"
              key={item.id}
              className="book-row"
              aria-current={item.id === current}
              disabled={switching}
              onClick={() => onOpenBook(item.id)}
            >
              <BookOpen size={19} />
              <span>
                <strong>{item.title}</strong>
                <small>
                  {item.series ? `${item.series}${item.volume ? ` · Vol. ${item.volume}` : ""} · ` : ""}
                  {item.seriesPaused ? "Series paused · " : ""}
                  {item.format} · {dateLabel(item.updatedAt)}
                </small>
              </span>
            </button>
          ))
        )}
      </div>
      <div className="action-row">
        <RestoreButton onDone={onClose} />
        <Button onClick={onCreate}>
          <Plus />
          New book
        </Button>
      </div>
    </Modal>
  );
}
export function Exports({ book, onClose }: { book: Snapshot; onClose: () => void }) {
  const { run, busy } = useAction();
  const preflight = useMemo(() => preflightBook(book), [book]);
  const isDesktop = typeof window !== "undefined" && Boolean(window.bookbind);
  const comicReason = useMemo(() => cbzUnsupported(book, { desktop: isDesktop }), [book, isDesktop]);
  const comicReasonId = useId();
  const save = (format: ExportFormat) =>
    run(async () => {
      if (await session.save(format)) onClose();
    });
  return (
    <Modal
      wide
      title="Publish, export & backup"
      onClose={onClose}
      description="Build portable publication outputs or save a full restorable archive."
    >
      <div className="preflight-box" data-ready={preflight.ready}>
        <div className="row-between">
          <strong className="preflight-head">
            {preflight.ready ? <BookCheck size={15} /> : <CircleAlert size={15} />}
            {preflight.ready
              ? preflight.warningCount > 0
                ? `Ready with ${preflight.warningCount} ${preflight.warningCount === 1 ? "warning" : "warnings"}`
                : "Ready to publish"
              : `${preflight.errorCount} ${preflight.errorCount === 1 ? "error" : "errors"}${preflight.warningCount > 0 ? `, ${preflight.warningCount} ${preflight.warningCount === 1 ? "warning" : "warnings"}` : ""}`}
          </strong>
          <span className="hint">
            {preflight.sceneCount} {preflight.sceneCount === 1 ? "scene" : "scenes"} ·{" "}
            {preflight.wordCount} words
          </span>
        </div>
        {preflight.checks.length > 0 && (
          <>
            <ul className="preflight-list">
              {preflight.checks.slice(0, 4).map((check) => (
                <li key={`${check.id}:${check.sceneId ?? ""}`}>
                  <strong>{check.title}</strong> — {check.detail}
                </li>
              ))}
            </ul>
            {preflight.checks.length > 4 && (
              <p className="hint">+{preflight.checks.length - 4} more preflight items</p>
            )}
          </>
        )}
      </div>
      <div className="export-section">
        <span className="export-section-label">Publish</span>
        <div className="export-grid">
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("epub")}
          >
            <BookOpen size={18} />
            <span>
              <strong>Export EPUB 3</strong>
              <small>Ebook package with TOC · EPUB</small>
            </span>
          </button>
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("docx")}
          >
            <FileText size={18} />
            <span>
              <strong>Export Word document</strong>
              <small>Styled manuscript · DOCX</small>
            </span>
          </button>
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("pdf")}
          >
            <FileType2 size={18} />
            <span>
              <strong>Export print PDF</strong>
              <small>Print-ready pages · PDF</small>
            </span>
          </button>
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            aria-disabled={busy || Boolean(comicReason)}
            aria-describedby={comicReasonId}
            onClick={() => {
              if (!busy && !comicReason) save("cbz");
            }}
          >
            <FileImage size={18} />
            <span>
              <strong>Export comic proof</strong>
              <small id={comicReasonId}>{comicReason ?? "Rendered spreads & balloons · CBZ"}</small>
            </span>
          </button>
        </div>
      </div>
      <div className="export-section">
        <span className="export-section-label">Backup &amp; portable</span>
        <div className="export-grid export-grid-compact">
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("archive")}
          >
            <FileArchive size={18} />
            <span>
              <strong>Back up this book</strong>
              <small>Full restorable archive · JSON</small>
            </span>
          </button>
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("markdown")}
          >
            <FileText size={18} />
            <span>
              <strong>Export manuscript</strong>
              <small>Plain text of every scene · MD</small>
            </span>
          </button>
          <button
            type="button"
            className="book-row export-tile"
            disabled={busy}
            onClick={() => save("html")}
          >
            <FileCode2 size={18} />
            <span>
              <strong>Export printable HTML</strong>
              <small>Self-contained literary HTML</small>
            </span>
          </button>
        </div>
      </div>
      <div className="action-row">
        <RestoreButton onDone={onClose} />
      </div>
    </Modal>
  );
}
export function Preferences({
  onClose,
  catalog,
  catalogStatus = "ready",
  book,
}: {
  onClose: () => void;
  catalog: Catalog;
  catalogStatus?: "loading" | "ready" | "error";
  book: Snapshot;
}) {
  const [base] = useState(() => ({
    title: book.project.title,
    format: book.project.format,
    series: book.project.series ?? null,
    volume: book.project.volume ?? null,
    seriesPaused: Boolean(book.project.seriesPaused),
    voice: book.voice,
  }));
  const [voice, setVoice] = useState(base.voice);
  const [title, setTitle] = useState(base.title);
  const [format, setFormat] = useState<Format>(base.format);
  const [series, setSeries] = useState(base.series ?? "");
  const [seriesPaused, setSeriesPaused] = useState(base.seriesPaused);
  const [volume, setVolume] = useState(base.volume ? String(base.volume) : "");
  const [credStatus, setCredStatus] = useState<CredentialStatus | null>(null);
  const [geminiDraft, setGeminiDraft] = useState("");
  const [credNotice, setCredNotice] = useState<string | null>(null);
  const [credBusy, setCredBusy] = useState(false);
  const { busy, run } = useAction();
  const desktopCreds = typeof window !== "undefined" ? window.bookbind?.credentials : undefined;

  useEffect(() => {
    if (!desktopCreds) return;
    let active = true;
    desktopCreds
      .status()
      .then((next) => {
        if (active) setCredStatus(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [desktopCreds]);

  async function saveGeminiKey() {
    if (!desktopCreds || credBusy || !geminiDraft.trim()) return;
    setCredBusy(true);
    setCredNotice(null);
    try {
      const next = await desktopCreds.setGeminiKey(geminiDraft);
      setCredStatus(next);
      setGeminiDraft("");
      setCredNotice("Saved encrypted in your OS keychain. Refreshing available models…");
      session.models(true);
    } catch (error) {
      const refreshed = await desktopCreds.status().catch(() => null);
      if (refreshed) {
        setCredStatus(refreshed);
        if (refreshed.hasStoredKey) setGeminiDraft("");
      }
      setCredNotice(error instanceof Error ? error.message : "Could not save Gemini API key.");
    } finally {
      setCredBusy(false);
    }
  }

  async function clearGeminiKey() {
    if (!desktopCreds || credBusy) return;
    setCredBusy(true);
    setCredNotice(null);
    try {
      const next = await desktopCreds.clearGeminiKey();
      setCredStatus(next);
      setCredNotice(
        next.gemini === "env"
          ? "Removed from OS keychain. Still using BOOKBIND_GEMINI_KEY from your environment."
          : "Removed Gemini API key from OS keychain.",
      );
      session.models(true);
    } catch (error) {
      const refreshed = await desktopCreds.status().catch(() => null);
      if (refreshed) setCredStatus(refreshed);
      setCredNotice(error instanceof Error ? error.message : "Could not remove Gemini API key.");
    } finally {
      setCredBusy(false);
    }
  }

  return (
    <Modal title="Book settings" onClose={onClose} wide>
      <section className="stack tight">
        <div className="row-between">
          <h3>Creative providers</h3>
          <Button
            variant="ghost"
            size="sm"
            disabled={catalogStatus === "loading"}
            onClick={() => session.models(true)}
          >
            <RotateCcw />
            {catalogStatus === "loading" ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
        {catalogStatus === "error" && (
          <p className="hint" role="alert">
            Could not refresh providers. Check your CLI sign-in or network connection and try again.
          </p>
        )}
        {catalog.providers.map((info) => {
          const count = catalog.models.filter((item) => item.provider === info.provider).length;
          return (
            <div className="provider-line" key={info.provider}>
              <strong>
                {
                  {
                    antigravity: "Antigravity · Google ACP",
                    codex: "Codex · ChatGPT",
                    gemini: "Google Gemini",
                    opencode: "OpenCode Go",
                    acp: info.agentName ? `ACP · ${info.agentName}` : "ACP Agent",
                    local: "On-device rules",
                  }[info.provider]
                }
              </strong>
              <span>{info.detail}</span>
              <small>
                {count > 0 ? `${count} ${count === 1 ? "model" : "models"}` : "Not connected"}
              </small>
            </div>
          );
        })}
        <p className="hint">
          Subscription providers reuse your local CLI sign-in: run <code>codex login</code> for
          ChatGPT/Codex or <code>opencode auth login</code> for OpenCode Go, then click Refresh. Pick a
          model in the composer bar at the bottom of any thread.
        </p>
        {desktopCreds && credStatus && (
          <div className="credential-box">
            <div className="row-between">
              <strong className="credential-head">
                <KeyRound size={15} />
                Google Gemini API key
              </strong>
              <span className="hint">
                {credStatus.remote
                  ? "Managed on remote server"
                  : credStatus.gemini === "keychain"
                    ? "Stored in OS keychain"
                    : credStatus.gemini === "env"
                      ? "Provided by environment"
                      : credStatus.encryptionAvailable
                        ? "Not configured"
                        : "OS keychain unavailable"}
              </span>
            </div>
            {!credStatus.remote && (credStatus.encryptionAvailable || credStatus.hasStoredKey) && (
              <div className="credential-row">
                {credStatus.encryptionAvailable && (
                  <>
                    <input
                      className="credential-input"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Google Gemini API key"
                      placeholder={
                        credStatus.gemini === "keychain"
                          ? "Enter a new key to replace saved key"
                          : "Paste Gemini API key (stored encrypted in OS keychain)"
                      }
                      value={geminiDraft}
                      onChange={(e) => setGeminiDraft(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={credBusy || !geminiDraft.trim()}
                      onClick={() => void saveGeminiKey()}
                    >
                      Save key
                    </Button>
                  </>
                )}
                {credStatus.hasStoredKey && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={credBusy}
                    onClick={() => void clearGeminiKey()}
                  >
                    <Trash2 size={14} />
                    Remove
                  </Button>
                )}
              </div>
            )}
            <p className="hint">
              {credStatus.remote
                ? "Remote libraries read provider credentials from the remote server environment."
                : credStatus.encryptionAvailable
                  ? "Encrypted by your OS keychain via Electron safeStorage; never readable by the UI or written in plaintext."
                  : "OS keychain encryption is unavailable in this desktop session. Set BOOKBIND_GEMINI_KEY in your environment instead."}
            </p>
            {credNotice && (
              <p className="hint" role="status">
                {credNotice}
              </p>
            )}
          </div>
        )}
        <p className="hint">
          Models can propose changes only. External providers receive the context shown for each task.
        </p>
      </section>
      <form
        className="stack tight settings-voice"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmedSeries = series.trim() || null;
          const parsedVolume = trimmedSeries && volume.trim() ? Number(volume) : null;
          const nextVolume =
            parsedVolume && Number.isInteger(parsedVolume) && parsedVolume > 0 && parsedVolume <= 999
              ? parsedVolume
              : null;
          run(async () => {
            await session.dispatch({
              type: "project.settings",
              projectId: book.project.id,
              title,
              format,
              series: trimmedSeries,
              volume: nextVolume,
              seriesPaused: Boolean(trimmedSeries && seriesPaused),
              voice,
              base,
            });
            onClose();
          });
        }}
      >
        <div className="metadata">
          <label className="field">
            Working title
            <input value={title} required maxLength={140} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            Book format
            <select
              aria-label="Book format"
              value={format}
              onChange={(e) => setFormat(e.target.value as Format)}
            >
              {formats.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="metadata">
          <label className="field">
            Series or universe
            <input
              maxLength={140}
              placeholder="Optional series"
              value={series}
              onChange={(e) => setSeries(e.target.value)}
            />
          </label>
          <label className="field">
            Volume
            <input
              type="number"
              min={1}
              max={999}
              placeholder="1"
              disabled={!series.trim()}
              value={volume}
              onChange={(e) => setVolume(e.target.value)}
            />
          </label>
        </div>
        {series.trim() && (
          <div className="stack tight">
            <label className="series-toggle">
              <input
                type="checkbox"
                checked={!seriesPaused}
                onChange={(e) => setSeriesPaused(!e.target.checked)}
              />
              Include this book in series continuity checks
            </label>
            <p className="hint">
              {seriesPaused
                ? "This book stays separate. Turn this on to share approved and locked facts with other volumes."
                : "Other volumes can compare these facts. Copying an entry always requires your approval."}
            </p>
          </div>
        )}
        <h3>Author DNA</h3>
        <p className="hint">
          Optional guidance and an approved sample are included in discovery requests for this book.
        </p>
        <label className="field">
          Voice preferences
          <textarea
            rows={2}
            maxLength={4000}
            value={voice.preferences}
            placeholder="What makes a sentence feel like yours?"
            onChange={(e) => setVoice({ ...voice, preferences: e.target.value })}
          />
        </label>
        <label className="field">
          Approved writing sample
          <textarea
            rows={3}
            maxLength={4000}
            value={voice.sample}
            placeholder="Paste a short passage you wrote."
            onChange={(e) => setVoice({ ...voice, sample: e.target.value })}
          />
        </label>
        <div className="action-row">
          <Button type="submit" disabled={busy || !title.trim()}>
            Save preferences
          </Button>
        </div>
      </form>
    </Modal>
  );
}
