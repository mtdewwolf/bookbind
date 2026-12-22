# Bookbind Domain Model

All cross-boundary types are defined with Zod 4 `z.strictObject` schemas in `packages/core/src/`. Unknown keys are rejected fail-closed at every IPC, WebSocket, archive, and provider boundary.

## Core entities (`packages/core/src/index.ts`, `protocol.ts`)

- **Project (`project`):** Immutable UUID, working title (1–140 chars), book `format` (15 supported formats), `createdAt`, `updatedAt`, plus `voice` (`preferences`, `sample`).
- **Thread (`thread`), Message (`message`), Run (`run`):**
  - Persistent creative conversation threads supporting parent/child branching (`parentId`, `forkAt` message index) and crash-recoverable unsent drafts (`note: { id, text }`).
  - Explicit `modelId` (`null` until chosen by the author).
  - Runs track `skill` (`discover` | `continuity-check` | `prose-refine` | `dialogue-review` | `story-architect` | `worldbuild` | `character-forge` | `reader-simulation`), `modelId`, `status` (`running` | `cancelled` | `failed` | `interrupted` | `completed`), `inputId`, timestamps, and sanitized error messages.
  - `packages/core/src/lineage.ts` builds deterministic cycle-safe branch trees (`buildThreadLineage`) and portable context compaction briefs (`summarizeThreadContext`) capturing ancestor titles, established canon, open questions, recent author decisions, and cross-scene continuity issue counts.
- **Canon (`canon`):**
  - 17 entity kinds (`character`, `location`, `relationship`, `organization`, `object`, `species`, `technology`, `magic`, `language`, `event`, `knowledge`, `state`, `plot`, `rule`, `theme`, `decision`, `conflict`).
  - Versioned append-only records (`id`, contiguous `version >= 1`, `origin: "author" | "agent"`, `sourceId` provenance, `quote`, structured `facts`).
  - Status lifecycle: `idea`, `proposed`, `approved`, `locked`, `disputed`, `deprecated`.
  - Only `approved` and `locked` canon are considered established (`established(entry)`) for narrative validation and agent context. Locked entries cannot be edited until explicitly unlocked.
- **Manuscript & Scene Revisions (`manuscript`, `scene`, `revision`):**
  - Canonical `Manuscript`: plain UTF-16 `text` (no `\r` or `\0`, max 200k chars) paired with sorted, non-overlapping `bold` / `italic` ranges (`marks`).
  - Immutable append-only `Scene` revisions with `parentId`, optional `sourceId` (for restores/forks), `reason` (`created`, `edited`, `correction`, `restored`, `forked`, `snapshot`), optional `changeId`, and `words`.
- **Diagnostics, Changes, and Exceptions (`diagnostic`, `change`, `exception`):**
  - Deterministic `Diagnostic` emitted by `packages/core/src/compiler.ts`: bound to `entityId`, canon `version`, fact `key` (`eyes` | `hair` | `age` | `location` | `possession` | `injury` | `knowledge`), exact UTF-16 `[from, to)` span, `actual`, `expected`, `evidence`, `message`, `resolution`, `severity`, and `confidence`.
  - `Change` proposal: bound to `sceneId`, exact `baseId` revision, completed `runId`, `diagnostic`, `replacement`, `rationale`, and lifecycle `pending` | `accepted` | `rejected` | `outdated`. Stale base revisions or newly added exceptions invalidate pending changes. `matchesCanonFact()` reconciles exact and structured partial character-state replacements across archive restore.
  - Intentional `Exception`: binds a diagnostic (`sceneId`, `baseId`, `from`, `entityId`, `version`, author `reason`, and `origin`) so deliberate choices (e.g., disguise, unreliable narration) follow their unambiguous sentence across unrelated edits and snapshots, and re-trigger validation if the statement changes or becomes ambiguous.
- **Editorial Prose Analysis (`packages/core/src/prose.ts`):**
  - Deterministic `ProseReport` (`metrics` + bounded advisory `notes` across `rhythm`, `repetition`, `filtering`, and `clutter`) with exact UTF-16 offsets, dialogue-aware guards, and format-aware behavior (skipping prose cadence checks for Poetry). Zero AI-detector scores.
  - Read-only `prose-refine` and `dialogue-review` Bstack skills (`apps/server/src/agents/skills.ts`) return structured `EditorialReview` suggestions posted into the creative thread without mutating manuscript prose.
- **Story Map & Timeline (`packages/core/src/graph.ts`):**
  - Deterministic `StoryMap` projecting non-deprecated canon entities into an accessible 720×420 SVG relationship/co-occurrence graph and an ordered per-scene timeline with word counts, entity appearances, and unresolved continuity issue counts.
- **Hardened Manuscript Import (`packages/core/src/import.ts`):**
  - Deterministic `importManuscript()` (2 MiB / 80 scene bounds) sanitizes untrusted HTML/scripts/links, preserves valid `bold`/`italic` marks, splits `#`/`##` chapters or `---` scene breaks into validated `Manuscript` scenes, and round-trips cleanly with `manuscriptFile()`.
- **Cross-Scene Continuity (`packages/core/src/timeline.ts`):**
  - Deterministic `analyzeTimelineContinuity()` detects adjacent-scene `location-jump`, `injury-reset`, and dormant `dropped-character` arcs across ordered scenes with character appearance traces.
- **Multi-Format Publishing & Preflight (`packages/core/src/export.ts`, `docx.ts`, `publishing.ts`):**
  - `preflightBook()` evaluates publication readiness (missing scenes, empty scenes, unresolved locked/approved continuity diagnostics, pending unreviewed AI changes).
  - `bookHtml()` generates self-contained printable HTML5 books with title pages, TOC, and XSS-escaped nested formatting; `bookEpub()` generates deterministic standards-compliant binary EPUB 3 packages (pure STORE ZIP with IEEE CRC-32, uncompressed `mimetype` first, `content.opf`, `nav.xhtml`, and XHTML5 scene chapters); `bookDocx()` generates deterministic standards-compliant OOXML `.docx` Word documents (`[Content_Types].xml`, `_rels/.rels`, `docProps/core.xml`, `word/styles.xml`, `word/document.xml` with bold/italic runs and C0 control-char stripping).

## Portable archive (`bookbind/1`)

`archive` (`{ schema: "bookbind/1", book, revisions }`) exports a complete book and all scene revisions. `apps/server/src/archive.ts` verifies linear-time structural integrity (unique IDs, valid parent/fork order, contiguous canon versions, consistent series citations, exact base-text and mark remapping for every accepted correction revision) and restores the archive as an independent copy with fresh IDs and `running` runs marked `interrupted`. A restored copy that belongs to a series is restored with `seriesPaused`, so an older backup cannot re-enter live series checks or supply canon to a sequel until the author includes it again in Book settings.

## Illustrated spread contract (`bookbind.spread/1`)

`packages/core/src/layout.ts` establishes the portable schema and deterministic preflight validator (`preflightSpread`) for illustrated picture books, comics (LTR/RTL), and reference sheets, persisted alongside each book in SQLite (`spread.create`, `spread.save` with optimistic base checking, `spread.delete`) and `bookbind/1` archives (validating project ownership, scene/revision and canon links, and internal panel/layer/style/reading-order references, and re-keying `projectId` onto the restored independent copy) and edited in the Storyboard workspace (`apps/web/src/storyboard/Storyboard.tsx`):

- Physical print geometry (`trim`, `bleed`, `gutter`, `safeMargin`, single/double spreads).
- Content-addressed raster assets (`sha256:...`, rejecting raw paths, SVG, and executable URIs) with provenance and rights tracking.
- Panels, ordered layers, lettering items with named `typography.styles`, explicit `readingOrder`, linked `sceneId`/`revisionId` and `canon` versions, and per-panel `characterStates` continuity.
