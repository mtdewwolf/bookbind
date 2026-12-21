# Bookbind Roadmap & Implementation Backlog

## Milestone 1 — Foundational vertical slice (Completed)

- [x] Bun 1.4.5 TypeScript monorepo (`@bookbind/core`, `apps/server`, `apps/web`, `apps/desktop`).
- [x] Sandboxed Electron shell with custom `bookbind://` protocol, validated IPC, close-flush protection, and supervised Bun sidecar.
- [x] Single-writer SQLite persistence (`WAL`, `EXCLUSIVE`, migrations, idempotent receipts, cold-start run recovery).
- [x] Real-TLS remote `wss://<host>/rpc` server support and browser origin-bound HMAC authentication.
- [x] Runtime provider discovery & isolated execution: Codex CLI, OpenCode Go, Google Gemini API (`BOOKBIND_GEMINI_KEY`), and explicit offline `local:rules`.
- [x] Bstack initial skill contracts (`discover`, `continuity-check`) with strict untrusted-data separation.
- [x] Creative discovery workflow, Story Bible with version history & field diffs, Tiptap/ProseMirror manuscript editor, deterministic canon compiler, intentional exceptions, diff review, snapshots/restores/forks, Markdown export, `bookbind/1` archive backup/restore, and offline CLI for >16 MiB libraries.
- [x] Foundational illustrated spread schema and preflight validator (`bookbind.spread/1`).
- [x] Verified packaged Linux Electron restart, Chromium responsive/dark-mode journey, and live provider end-to-end runs.

## Milestone 2 — Deep creative workflows & narrative compiler expansion

| ID    | Work item                                           | Dependencies                                       | Acceptance criteria                                                                                                                                                                                                                                                               |
| ----- | --------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M2-01 | **Character state & timeline continuity compiler**  | `@bookbind/core/compiler`, Story Bible             | **In progress:** Implemented deterministic `location`, `possession`, `injury`, and `knowledge` contradiction detection with drop-in replacements, archive verification (`matchesCanonFact`), and Story Bible support. Next: cross-scene timeline travel/order checks.             |
| M2-02 | **Author DNA & editorial prose analysis**           | `voice` settings, `@bookbind/core/prose`, `skills` | **Implemented:** Deterministic `analyzeProse()` (cadence metrics, starter echo, monotony, close repetition, filter verbs, clutter; Poetry-aware; zero AI-detector scores), opt-in Prose craft drawer, and `prose-refine` + `dialogue-review` Bstack skills with offline fallback. |
| M2-03 | **Creative Director & multi-agent delegation**      | `apps/server/src/studio.ts`, `skills.ts`           | Persistent thread lineage tree with bounded delegation to specialized creative roles (Story Architect, Worldbuilder, Continuity Inspector, Developmental Editor), per-run cancellation, and context compaction preserving established canon and open questions.                   |
| M2-04 | **Interactive timeline & relationship graph views** | `@bookbind/core/graph`, `apps/web/src/map`         | **Implemented:** Deterministic `buildStoryMap()` entity-connection graph (`fact` & scene `co-occurrence` edges) and interactive narrative Scene Timeline workspace view (`StoryMap.tsx`) with jump-to-scene and Story Bible inspection.                                           |
| M2-05 | **Spoken idea capture & manuscript import**         | `@bookbind/core/import`, `apps/web/src/Create.tsx` | **In progress:** Implemented hardened UTF-8 Markdown/text importer (`importManuscript()`, HTML/script/link stripping, bold/italic preservation, multi-scene heading splitting, 2 MiB bound) wired into `NewScene`. Next: spoken idea audio capture/transcription.                 |

## Milestone 3 — Illustrated studio, publishing build system & cross-platform distribution

| ID    | Work item                                                   | Dependencies                                  | Acceptance criteria                                                                                                                                                             |
| ----- | ----------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M3-01 | **Illustrated spread persistence & visual storyboard pane** | `@bookbind/core/layout` (`bookbind.spread/1`) | Store content-addressed artwork assets and spread documents in SQLite/archives; build storyboard, panel, lettering, and preflight review UI (evaluating Konva.js where needed). |
| M3-02 | **Multi-format publishing engine**                          | `@bookbind/core/publishing`, `layout.ts`      | Build deterministic exporters for EPUB 3, fixed-layout EPUB, print-ready PDF, DOCX, HTML, and CBZ with front matter, TOC, provenance/credits, and publication preflight gates.  |
| M3-03 | **Cross-platform packaging & signed updates**               | `scripts/package.ts`, CI                      | Extend packaging and restart verification from Linux to macOS and Windows with code signing, notarization, and verified update channels.                                        |
| M3-04 | **Series & shared-universe canon inheritance**              | Canon engine                                  | Share locked/approved canon across multiple books in a series with per-book timeline progression and cross-book continuity checks.                                              |
