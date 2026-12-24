import { currentCanon } from "@bookbind/core";
import type { Catalog, Project, Snapshot } from "@bookbind/core/protocol";
import {
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CloudOff,
  Download,
  FileDiff,
  FileText,
  GitBranch,
  LayoutGrid,
  MessageSquare,
  MessagesSquare,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  Settings2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { StoryBible } from "./bible/StoryBible";
import { BUILD_VERSION, CHANNEL_SPEC } from "./build";
import { NewScene, NewThread } from "./Create";
import { Brand, IconButton, Modal, Theme } from "./common";
import { Conversation } from "./conversation/Conversation";
import { buildThreadTree, formatNestedThreadLabel } from "./conversation/model";
import { Drafts } from "./drafts";
import { Books, Exports, NewBook } from "./library";
import { StoryMap } from "./map/StoryMap";
import { Notes } from "./notes";
import { DraftReview, Review, ReviewList, RevisionHistory } from "./Review";
import { session } from "./session";
import { SettingsDialog, type SettingsTab } from "./settings/SettingsDialog";
import { Storyboard } from "./storyboard/Storyboard";
import { Button } from "./ui/button";
import { EmptyManuscript, Write } from "./Write";

type Props = {
  book: Snapshot;
  projects: Project[];
  catalog: Catalog;
  catalogStatus: "loading" | "ready" | "error";
  progress: Record<string, string>;
  previews?: Record<string, string>;
  online: boolean;
};
type View = "scene" | "bible" | "map" | "storyboard" | "changes";
type Popup =
  | "thread"
  | "scene"
  | "books"
  | "create"
  | "export"
  | "preferences"
  | "history"
  | "review"
  | "draftReview"
  | "help"
  | null;

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function formatCompactWords(words: number): string {
  if (words >= 1000) return `${(words / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${words}w`;
}
function usePinnedId(projectId: string, key: string) {
  const storageKey = `bookbind.${projectId}.${key}`;
  const [value, setValue] = useState(() => localStorage.getItem(storageKey) ?? "");
  return [
    value,
    (id: string) => {
      localStorage.setItem(storageKey, id);
      setValue(id);
    },
  ] as const;
}

function useNarrow(width: number) {
  const [query] = useState(() => matchMedia(`(max-width: ${width}px)`));
  return useSyncExternalStore(
    (listener) => {
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    () => query.matches,
  );
}

export function Workspace({
  book,
  projects,
  catalog,
  catalogStatus,
  progress,
  previews,
  online,
}: Props) {
  const projectId = book.project.id;
  const [sceneId, pinScene] = usePinnedId(projectId, "scene");
  const [threadId, pinThread] = usePinnedId(projectId, "thread");
  const [switching, setSwitching] = useState(false);
  const [view, setView] = useState<View>("scene");
  const [popup, setPopup] = useState<Popup>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("book");
  const [changeId, setChangeId] = useState("");
  const [draftProposalId, setDraftProposalId] = useState("");
  const [entry, setEntry] = useState<string>();
  const [drafts] = useState(() => new Drafts(projectId, session.dispatch));
  useSyncExternalStore(drafts.subscribe, drafts.snapshot);
  const [notes] = useState(() => new Notes(projectId, session.dispatch));
  const flush = useCallback(
    async () => (await drafts.flush()) && (await notes.flush()) && !drafts.dirty && !notes.dirty,
    [drafts, notes],
  );
  const narrow = useNarrow(1030);
  const single = useNarrow(755);
  const [showNav, setNav] = useState(true);
  const [showAgent, setAgent] = useState(true);
  const [showWork, setWork] = useState(() => book.scenes.length > 0);
  const [scenesOpen, setScenesOpen] = useState(true);
  const [threadsOpen, setThreadsOpen] = useState(true);
  const [expandedThreads, setExpandedThreads] = useState<Record<string, boolean>>({});
  const [mobile, setMobile] = useState<"work" | "nav" | "chat">("work");
  const threadTree = useMemo(() => buildThreadTree(book.threads), [book.threads]);
  const sceneStats = book.scenes.map((item) => {
    const value = drafts.value(item);
    return { item, title: value.title, words: countWords(value.doc.text) };
  });
  const totalWords = sceneStats.reduce((sum, entry) => sum + entry.words, 0);
  const navOpen = narrow ? mobile === "nav" : showNav;
  const chatOpen = single ? mobile === "chat" : showAgent;
  const workOpen = single ? mobile !== "chat" : showWork;
  const layout = useDefaultLayout({ id: "bookbind.studio.v2", onlySaveAfterUserInteractions: true });
  const scene = book.scenes.find((s) => s.sceneId === sceneId) ?? book.scenes[0];
  const thread = book.threads.find((t) => t.id === threadId) ?? book.threads[0];
  const change = book.changes.find((c) => c.id === changeId);
  const draftProposal = (book.draftProposals ?? []).find((d) => d.id === draftProposalId);
  const pending =
    book.changes.filter((c) => c.status === "pending").length +
    (book.draftProposals ?? []).filter((d) => d.status === "pending").length;
  const entries = currentCanon(book.canon);
  const close = () => setPopup(null);
  const guarded = async (action: () => void) => {
    if (await flush()) action();
  };
  const openBook = async (id: string) => {
    if (switching) return;
    setSwitching(true);
    try {
      if (await flush()) {
        await session.open(id);
        close();
      }
    } catch (error) {
      session.report(error);
    } finally {
      setSwitching(false);
    }
  };
  const open = (dialog: Popup) => guarded(() => setPopup(dialog));
  const openSettings = (tab: SettingsTab = "book") =>
    guarded(() => {
      setSettingsTab(tab);
      setPopup("preferences");
    });
  const navigate = (next: View, id?: string) =>
    guarded(() => {
      if (next === "bible") setEntry(id);
      if (next === "scene" && id) pinScene(id);
      setView(next);
      setWork(true);
      setMobile("work");
    });
  const selectScene = (id: string) => {
    pinScene(id);
    setView("scene");
    setWork(true);
    setMobile("work");
    close();
  };
  const selectThread = (id: string) => {
    pinThread(id);
    setAgent(true);
    setMobile(single ? "chat" : "work");
    close();
  };
  const chat = () => {
    if (!thread) {
      open("thread");
      return;
    }
    selectThread(thread.id);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          thread.modelId ? ".conversation-textarea" : ".conversation-model-select",
        )
        ?.focus(),
    );
  };
  const review = (id: string) =>
    guarded(() => {
      setChangeId(id);
      setPopup("review");
    });
  const reviewDraft = (id: string) =>
    guarded(() => {
      setDraftProposalId(id);
      setPopup("draftReview");
    });
  const bible = (id: string) => navigate("bible", id);
  const toggleNav = () => (narrow ? setMobile(navOpen ? "work" : "nav") : setNav(!showNav));
  const toggleChat = () => {
    if (single) {
      setMobile(chatOpen ? "work" : "chat");
      return;
    }
    if (showAgent && !showWork) setWork(true);
    setAgent(!showAgent);
  };
  const toggleWork = () => {
    if (single) {
      setMobile(workOpen ? "chat" : "work");
      return;
    }
    if (showWork && !showAgent) setAgent(true);
    setWork(!showWork);
  };
  const focused = !single && !navOpen && !chatOpen && workOpen;
  const toggleFocus = () => {
    if (single) return;
    if (focused) {
      setNav(true);
      setAgent(true);
      setWork(true);
      return;
    }
    setNav(false);
    setAgent(false);
    setWork(true);
  };
  const mobileWorkspaceLabel =
    view === "scene"
      ? "Manuscript"
      : view === "bible"
        ? "Story bible"
        : view === "map"
          ? "Story map"
          : view === "storyboard"
            ? "Storyboard"
            : "Changes";

  useEffect(() => {
    const unsubscribe = window.bookbind?.onClose(flush);
    const confirm = (e: BeforeUnloadEvent) => {
      if (drafts.dirty || notes.dirty) {
        e.preventDefault();
        flush();
      }
    };
    window.addEventListener("beforeunload", confirm);
    return () => {
      unsubscribe?.();
      window.removeEventListener("beforeunload", confirm);
    };
  }, [drafts, notes, flush]);
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || popup || !(e.metaKey || e.ctrlKey)) return;
      switch (e.key.toLowerCase()) {
        case "s":
          e.preventDefault();
          flush();
          break;
        case "n":
          e.preventDefault();
          open(e.shiftKey ? "thread" : "scene");
          break;
        case "j":
          e.preventDefault();
          if (e.shiftKey) toggleWork();
          else toggleChat();
          break;
        case "\\":
          e.preventDefault();
          toggleNav();
          break;
        case ",":
          e.preventDefault();
          openSettings("providers");
          break;
        case "/":
          e.preventDefault();
          open("help");
          break;
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  return (
    <main
      className="studio"
      inert={switching}
      aria-busy={switching}
      data-nav={navOpen}
      data-chat={chatOpen}
      data-work={workOpen}
      data-mobile={mobile}
    >
      <header className="topbar">
        <IconButton label="Toggle navigation" icon={PanelLeft} onClick={toggleNav} pressed={navOpen} />
        <Brand compact={narrow} />
        <div className="top-spacer" />
        <button
          className="book-picker"
          type="button"
          aria-label="Open library"
          onClick={() => open("books")}
        >
          <span className="clip">{book.project.title}</span>
          <ChevronDown size={14} />
        </button>
        <span className="format-label">{book.project.format}</span>
        <div className="grow" />
        {!online && (
          <span className="connection-status" role="status">
            <CloudOff size={16} />
            Offline
          </span>
        )}
        <IconButton label="Export and backup" icon={Download} onClick={() => open("export")} />
        <Theme />
        <IconButton
          label="Toggle creative thread"
          icon={MessagesSquare}
          onClick={toggleChat}
          pressed={chatOpen}
        />
        <IconButton label="Toggle workspace" icon={PanelRight} onClick={toggleWork} pressed={workOpen} />
      </header>
      <div className="panel-area">
        {narrow && navOpen && (
          <button type="button" aria-label="Dismiss navigation" className="scrim" onClick={toggleNav} />
        )}
        <Group {...layout} id="studio" className="studio-grid" orientation="horizontal">
          <Panel id="navigator" defaultSize={244} minSize={196} maxSize={360} className="nav-panel">
            <nav className="navigator" aria-label="Book navigation">
              <div className="nav-scroll">
                <div className="nav-section shortcuts">
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={workOpen && view === "scene" && !scene}
                    onClick={() => navigate("scene")}
                  >
                    <BookOpen />
                    <span>Manuscript</span>
                    {book.scenes.length > 0 && <small>{book.scenes.length}</small>}
                  </button>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={workOpen && view === "bible"}
                    onClick={() => navigate("bible")}
                  >
                    <BookMarked />
                    <span>Story bible</span>
                    {entries.length > 0 && <small>{entries.length}</small>}
                  </button>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={workOpen && view === "map"}
                    onClick={() => navigate("map")}
                  >
                    <Network />
                    <span>Story map</span>
                  </button>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={workOpen && view === "storyboard"}
                    onClick={() => navigate("storyboard")}
                  >
                    <LayoutGrid />
                    <span>Storyboard</span>
                    {(book.spreads?.length ?? 0) > 0 && <small>{book.spreads?.length}</small>}
                  </button>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={workOpen && view === "changes"}
                    onClick={() => navigate("changes")}
                  >
                    <FileDiff />
                    <span>Changes</span>
                    {pending > 0 && <small className="pending">{pending}</small>}
                  </button>
                </div>
                <div className="nav-section nav-section-divided">
                  <div className="section-title">
                    <button
                      type="button"
                      className="section-toggle"
                      aria-expanded={scenesOpen}
                      onClick={() => setScenesOpen((openNow) => !openNow)}
                    >
                      {scenesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>Scenes</span>
                      {book.scenes.length > 0 && (
                        <small className="section-count">{book.scenes.length}</small>
                      )}
                    </button>
                    <IconButton
                      icon={Plus}
                      label="Add scene"
                      className="nav-section-add"
                      onClick={() => open("scene")}
                    />
                  </div>
                  {scenesOpen && (
                    <>
                      {book.scenes.length === 0 && (
                        <button type="button" className="nav-item light" onClick={() => open("scene")}>
                          <FileText />
                          <span>Create a scene</span>
                        </button>
                      )}
                      {sceneStats.map(({ item, title, words }) => {
                        const forked = book.revisions.find((r) => r.sceneId === item.sceneId)?.sourceId;
                        return (
                          <button
                            type="button"
                            key={item.sceneId}
                            title={
                              words > 0 ? `${title} · ${words} ${words === 1 ? "word" : "words"}` : title
                            }
                            className="nav-item"
                            aria-current={
                              workOpen && view === "scene" && scene?.sceneId === item.sceneId
                            }
                            onClick={() => navigate("scene", item.sceneId)}
                          >
                            {forked ? <GitBranch /> : <FileText />}
                            <span>{title}</span>
                            {words > 0 && (
                              <small className="nav-words">{formatCompactWords(words)}</small>
                            )}
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
                <div className="nav-section nav-section-divided">
                  <div className="section-title">
                    <button
                      type="button"
                      className="section-toggle"
                      aria-expanded={threadsOpen}
                      onClick={() => setThreadsOpen((openNow) => !openNow)}
                    >
                      {threadsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>Threads</span>
                      {threadTree.length > 0 && (
                        <small className="section-count">{threadTree.length}</small>
                      )}
                    </button>
                    <IconButton
                      icon={Plus}
                      label="Add creative thread"
                      className="nav-section-add"
                      onClick={() => open("thread")}
                    />
                  </div>
                  {threadsOpen && (
                    <>
                      {book.threads.length === 0 && (
                        <button type="button" className="nav-item light" onClick={() => open("thread")}>
                          <MessageSquare />
                          <span>Start a thread</span>
                        </button>
                      )}
                      {threadTree.map(({ thread: parent, children }) => {
                        const hasChildren = children.length > 0;
                        const activeChild = children.some((c) => c.id === thread?.id);
                        const childRunningCount = children.filter((c) =>
                          book.runs.some(
                            (r) =>
                              r.threadId === c.id && (r.status === "running" || r.status === "queued"),
                          ),
                        ).length;
                        const parentRunning = book.runs.some(
                          (r) => r.threadId === parent.id && r.status === "running",
                        );
                        const explicit = expandedThreads[parent.id];
                        const expanded = explicit !== undefined ? explicit : activeChild;
                        const toggleExpanded = () =>
                          setExpandedThreads((prev) => ({ ...prev, [parent.id]: !expanded }));
                        const isParentActive = parent.id === thread?.id && chatOpen;

                        return (
                          <div key={parent.id} className="thread-group">
                            <div
                              className="thread-row"
                              data-active={isParentActive}
                              data-has-children={hasChildren}
                            >
                              {hasChildren && (
                                <button
                                  type="button"
                                  className="thread-toggle"
                                  aria-expanded={expanded}
                                  aria-label={`${expanded ? "Collapse" : "Expand"} partner threads for ${parent.title}`}
                                  onClick={toggleExpanded}
                                >
                                  {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                </button>
                              )}
                              <button
                                type="button"
                                className="nav-item thread-item"
                                title={parent.title}
                                aria-current={isParentActive}
                                onClick={() => selectThread(parent.id)}
                              >
                                {!hasChildren && <MessageSquare />}
                                <span>{parent.title}</span>
                                {parentRunning || childRunningCount > 0 ? (
                                  <small
                                    className="activity-pill"
                                    title={
                                      childRunningCount > 0
                                        ? `Running (${childRunningCount})`
                                        : "Running"
                                    }
                                  >
                                    <span className="activity-dot" aria-hidden="true" />
                                    {childRunningCount > 0 ? childRunningCount : null}
                                  </small>
                                ) : hasChildren ? (
                                  <small
                                    className="thread-child-count"
                                    title={`${children.length} partner ${children.length === 1 ? "thread" : "threads"}`}
                                  >
                                    {children.length}
                                  </small>
                                ) : null}
                              </button>
                            </div>
                            {hasChildren && expanded && (
                              <ul
                                className="thread-children"
                                aria-label={`Partner threads of ${parent.title}`}
                              >
                                {children.map((child) => {
                                  const childRunning = book.runs.some(
                                    (r) =>
                                      r.threadId === child.id &&
                                      (r.status === "running" || r.status === "queued"),
                                  );
                                  return (
                                    <li key={child.id}>
                                      <button
                                        type="button"
                                        className="nav-item thread-item thread-child"
                                        title={child.title}
                                        aria-current={child.id === thread?.id && chatOpen}
                                        onClick={() => selectThread(child.id)}
                                      >
                                        <GitBranch />
                                        <span>{formatNestedThreadLabel(child)}</span>
                                        {childRunning && (
                                          <small className="activity-pill" title="Running">
                                            <span className="activity-dot" aria-hidden="true" />
                                          </small>
                                        )}
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
              <div className="nav-footer">
                {book.scenes.length > 0 && (
                  <div className="nav-book-stats">
                    <span>
                      {book.scenes.length} {book.scenes.length === 1 ? "scene" : "scenes"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {totalWords.toLocaleString()} {totalWords === 1 ? "word" : "words"}
                    </span>
                  </div>
                )}
                <div className="nav-footer-row">
                  <button
                    type="button"
                    className="nav-item nav-footer-settings"
                    onClick={() => openSettings("book")}
                  >
                    <Settings2 />
                    <span>Book settings</span>
                  </button>
                  <IconButton
                    icon={CircleHelp}
                    label="Shortcuts & help"
                    className="nav-footer-help"
                    onClick={() => open("help")}
                  />
                </div>
              </div>
            </nav>
          </Panel>
          <Separator className="resize-bar nav-handle" aria-label="Resize navigation" />
          <Panel id="conversation" defaultSize="52%" minSize={320} className="chat-panel">
            <Conversation
              notes={notes}
              remote={Boolean(window.bookbind?.remoteHost)}
              catalogStatus={catalogStatus}
              book={book}
              thread={thread}
              catalog={catalog}
              progress={progress}
              previews={previews}
              dispatch={session.dispatch}
              onNew={() => open("thread")}
              onSelect={selectThread}
              onCanon={bible}
              onChangeReview={review}
              onDraftReview={reviewDraft}
              onOpenScene={selectScene}
              onSettings={(tab) => openSettings(tab ?? "providers")}
            />
          </Panel>
          <Separator className="resize-bar work-handle" aria-label="Resize workspace" />
          <Panel id="page" defaultSize="48%" minSize={340} className="work-panel">
            {view === "bible" ? (
              <StoryBible
                book={book}
                selected={entry}
                onSelect={(id) => setEntry(id || undefined)}
                onThread={selectThread}
                dispatch={session.dispatch}
              />
            ) : view === "map" ? (
              <StoryMap
                book={book}
                onOpenBook={openBook}
                onSettings={() => openSettings("book")}
                onOpenScene={(id) => navigate("scene", id)}
                onOpenEntry={(id) => navigate("bible", id)}
                onOpenThread={selectThread}
              />
            ) : view === "storyboard" ? (
              <Storyboard book={book} onOpenScene={(id) => navigate("scene", id)} />
            ) : view === "changes" ? (
              <ReviewList book={book} onReview={review} onDraftReview={reviewDraft} />
            ) : scene ? (
              <Write
                key={scene.sceneId}
                scene={scene}
                book={book}
                catalog={catalog}
                thread={thread}
                drafts={drafts}
                focused={focused}
                onToggleFocus={single ? undefined : toggleFocus}
                onHistory={() => open("history")}
                onEntry={bible}
                onReview={review}
                onCopy={selectScene}
                onChat={chat}
              />
            ) : (
              <EmptyManuscript book={book} onNew={() => open("scene")} />
            )}
          </Panel>
        </Group>
      </div>
      {single && (
        <div className="mobile-tabs">
          <Button variant="ghost" aria-pressed={!chatOpen} onClick={() => setMobile("work")}>
            <BookOpen />
            {mobileWorkspaceLabel}
          </Button>
          <Button variant="ghost" aria-pressed={chatOpen} onClick={() => setMobile("chat")}>
            <MessagesSquare />
            Thread
          </Button>
        </div>
      )}
      {popup === "scene" && (
        <NewScene
          projectId={projectId}
          number={book.scenes.length + 1}
          onCreated={selectScene}
          onClose={close}
        />
      )}
      {popup === "thread" && (
        <NewThread projectId={projectId} parent={thread} onCreated={selectThread} onClose={close} />
      )}
      {popup === "books" && (
        <Books
          projects={projects}
          onOpenBook={openBook}
          switching={switching}
          current={projectId}
          onClose={close}
          onCreate={() => setPopup("create")}
        />
      )}
      {popup === "create" && (
        <Modal title="New book" onClose={close}>
          <NewBook onDone={close} />
        </Modal>
      )}
      {popup === "export" && <Exports book={book} onClose={close} />}
      {popup === "preferences" && (
        <SettingsDialog
          book={book}
          catalog={catalog}
          catalogStatus={catalogStatus}
          initialTab={settingsTab}
          onClose={close}
        />
      )}
      {popup === "history" && scene && (
        <RevisionHistory scene={scene} book={book} onClose={close} onFork={selectScene} />
      )}
      {popup === "review" && change && (
        <Review book={book} change={change} onClose={close} onApplied={selectScene} />
      )}
      {popup === "draftReview" && draftProposal && (
        <DraftReview book={book} proposal={draftProposal} onClose={close} onApplied={selectScene} />
      )}
      {popup === "help" && <Help onClose={close} />}
    </main>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Shortcuts & help" onClose={onClose}>
      <div className="help-list">
        {[
          ["New scene", "Ctrl N"],
          ["New thread", "Ctrl Shift N"],
          ["Send idea", "Ctrl Enter"],
          ["Save now", "Ctrl S"],
          ["Toggle navigation", "Ctrl \\"],
          ["Toggle thread", "Ctrl J"],
          ["Toggle workspace", "Ctrl Shift J"],
          ["Open settings", "Ctrl ,"],
          ["Inspect an underlined word", "Alt Enter"],
        ].map(([label, keys]) => (
          <div className="row-between" key={label}>
            <span>{label}</span>
            <kbd>{keys}</kbd>
          </div>
        ))}
      </div>
      <p className="hint">On macOS, use Command in place of Ctrl.</p>
      <p>
        Start a thread to turn notes into proposals. Approve a character with an eye color, hair color or
        age. The continuity check looks for clear English statements of those traits in each scene.
      </p>
      <p className="hint">
        Use Revision history for snapshots, alternatives and rollback. Export & backup keeps a portable
        copy of all your work.
      </p>
      <p className="hint">
        {CHANNEL_SPEC.productName} · {CHANNEL_SPEC.label} channel · v{BUILD_VERSION}
      </p>
    </Modal>
  );
}
