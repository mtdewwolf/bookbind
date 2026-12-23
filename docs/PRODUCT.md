# Bookbind Product Specification

Bookbind is an agent-first book development environment inspired by T3 Code and professional IDEs. The human author sets creative direction and retains final control; AI agents act as an orchestrated creative and drafting team capable of both developing story structure/canon and actively writing, expanding, and revising manuscript scenes and chapters; the Bookbind library is the single source of truth.

## Core principles

- **Author-directed co-writing & control:** Agents may draft new scenes/chapters, write and revise manuscript prose, and propose canon/story-bible entries when directed by the author. Every agent-written draft is stored as a recoverable, provenance-tagged revision so the author can edit, accept, fork, lock, or roll back any passage at any time.
- **Zero silent loss:** Raw brain dumps, unsent idea drafts, author edits, and every prior scene revision (author- or agent-authored) are preserved verbatim and survive crashes or restarts.
- **No silent AI calls:** Threads start with no model selected until the author chooses one. External context disclosure is shown before sending author material to any AI provider; an explicit offline non-AI rule engine (`local:rules`) is available without network access.
- **Portable ownership:** Projects export and restore as documented `bookbind/1` JSON archives and clean Markdown manuscripts with no proprietary lock-in.

## Supported book formats

Bookbind models 15 formats in [`packages/core/src/index.ts`](../packages/core/src/index.ts):
Picture book, Early reader, Middle grade, Young adult, Novel, Short story, Graphic novel, Comic, Light novel, Nonfiction, Anthology, Book series, Shared universe, Interactive fiction, and Poetry.

## Milestone 1 vertical slice (implemented)

1. Create a book project and choose its format and optional author voice preferences.
2. Create persistent creative threads (and fork alternative directions) with explicit model discovery and selection.
3. Capture unstructured ideas (including crash-recoverable unsent drafts) and submit them for structured creative proposals.
4. Review, edit, approve, lock, dispute, or deprecate canon entities in the searchable Story Bible with exact provenance and field-level version diffs.
5. Write and format manuscript scenes in a Tiptap/ProseMirror editor with autosave, plain-text paste sanitization, and inline diagnostic highlights.
6. Detect deterministic canon contradictions (eye color, hair color, age) with exact evidence spans, or record intentional author exceptions that survive unrelated edits.
7. Request a scoped continuity correction, inspect word/sentence/paragraph diffs, and accept or reject the edit.
8. Save recoverable snapshots, restore prior formatted revisions, fork alternative scenes, export Markdown or `bookbind/1` archives, and restore full project state after an application restart.
9. Run authenticated remote servers over TLS (`wss://<host>/rpc`) and back up or restore large (>16 MiB) libraries offline via [`scripts/library.ts`](../scripts/library.ts).
