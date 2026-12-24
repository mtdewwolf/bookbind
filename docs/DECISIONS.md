# Architectural Decisions (ADR Log)

## ADR-001: Selective architectural extraction from T3 Code (over direct fork)

- **Decision:** Build Bookbind as an independent TypeScript/Bun monorepo inspired by T3 Code's process model, typed WebSocket RPC, persistent threads, and review workflows, while preserving MIT attribution in `third-party/T3-Code.txt`.
- **Rejected alternative:** Forking `t3code` directly. Its git-worktree coding loop, shell/filesystem tool grants, and code-centric UI conflict with Bookbind's zero-tool untrusted-manuscript security boundary.

## ADR-002: Single-writer SQLite (`library.sqlite`) as authoritative persistence

- **Decision:** Store project state, append-only scene revisions, and idempotent command receipts in one SQLite database configured with `WAL`, `EXCLUSIVE` locking, `foreign_keys=ON`, and `synchronous=FULL`. Provide `bookbind/1` JSON archives and Markdown exports as explicit portable outputs.
- **Rejected alternative:** Dual live persistence (loose Markdown files + SQLite index), which creates split-brain synchronization bugs and ambiguous ownership during crashes.

## ADR-003: Zod 4 strict schemas & plain Bun/TypeScript (over Effect)

- **Decision:** Use Zod 4 `z.strictObject` across all RPC, IPC, archive, provider, and layout contracts, paired with Bun's native runtime, SQLite, and test runner.
- **Rejected alternative:** Adopting Effect for Milestone 1. It adds abstraction overhead and bundle complexity not required for a single-writer local server with explicit abort signals and typed RPC.

## ADR-004: Tiptap / ProseMirror with canonical UTF-16 offset model

- **Decision:** Use Tiptap/ProseMirror constrained to `doc`, `paragraph`, `text`, `bold`, and `italic`, mapping cleanly to `{ text, marks }` with plain-text paste sanitization and ProseMirror inline diagnostic decorations.
- **Rejected alternative:** Raw `<textarea>` (no inline diagnostics or rich formatting) or storing raw HTML/Markdown as the internal state (injection surface and brittle offset mapping).

## ADR-005: Deterministic compiler paired with orchestrated creative & manuscript-writing skills

- **Decision:** Run deterministic canon contradiction detection synchronously in `@bookbind/core/compiler`, and invoke LLM providers on explicit author action through typed Bstack skills—covering both read-only advisory/discovery skills (`discover`, `continuity-check`, `prose-refine`, `dialogue-review`, specialist partners) and author-directed manuscript-writing/orchestration skills that produce provenance-tagged, append-only scene revisions with full diff and rollback.
- **Rejected alternative:** Destructive in-place prose overwrites without revision provenance, or relying solely on LLM calls to flag factual contradictions.

## ADR-006: Zero Claude Code dependency; multi-provider runtime discovery

- **Decision:** Discover Codex CLI models, OpenCode Go models, Google Gemini API models (`BOOKBIND_GEMINI_KEY`), and built-in `local:rules` dynamically at runtime.
- **Note on Gemini routing:** Direct Gemini API access requires `BOOKBIND_GEMINI_KEY` in the server environment; Gemini models configured inside OpenCode Go are also accessible through the OpenCode adapter when signed in.

## ADR-007: Offline library CLI for backups exceeding the 16 MiB RPC frame cap

- **Decision:** Keep the WebSocket/IPC `MAX_FRAME` cap at 16 MiB to protect desktop responsiveness and memory, and provide `scripts/library.ts` (`list`, `export`, `restore`) for direct offline SQLite backups up to 256 MiB while Bookbind is stopped.
- **Rejected alternative:** Removing WebSocket frame caps or streaming chunked backups over IPC in Milestone 1.

## ADR-008: Pure-TypeScript deterministic PDF 1.4 and CBZ publishing

- **Decision:** Generate print-ready PDF 1.4 (`@bookbind/core/pdf`) and comic proof `.cbz` (`@bookbind/core/cbz`, with embedded Source Sans glyph coverage and live fit checks shared with Storyboard) purely in TypeScript in both Electron main and the browser, publishing desktop exports atomically via `apps/desktop/src/save.ts`.
- **Rejected alternative:** Printing via an offscreen BrowserWindow or shelling out to host font/PDF binaries, which would introduce host-font nondeterminism, extra sandbox/IPC attack surface, and platform packaging drift.

## ADR-009: Three isolated release channels (`stable`, `nightly`, `dev`)

- **Decision:** Define `stable` (`main`), `nightly` (`nightly`), and `dev` (`dev`) in `@bookbind/core/channel` with distinct product names (`Bookbind`, `Bookbind Nightly`, `Bookbind Dev`), macOS bundle IDs, Windows AppUserModelIDs, default OS user-data directories, executable/archive names, and UI channel badges, backed by unified CI and release workflows.
- **Rejected alternative:** Sharing a single `Bookbind` app identity and `userData` directory across branches, which causes single-instance lock collisions and lets experimental or nightly builds mutate an author's stable SQLite library.

## ADR-010: Creative Orchestration Layer V1 (Lead Editor planning, hard canon ownership, Deep critique, and provenance-tagged manuscript writing)

- **Decision:** Implement an in-process Bun/TypeScript `OrchestrationEngine` (`apps/server/src/orchestration/`) inspired by T3 Code v2's keyed-lock serialization, lane-ordered scheduling, and explicit task delivery lifecycles (`pending → claimed → delivered | disposed`), persisted inside `library.sqlite` via `OrchestrationBatch` and `DraftProposal`.
  - A **Lead Editor** plans distinct, non-overlapping specialist briefs with hard disjoint `entityKinds` ownership across roles (`ROLE_OWNED_CANON_KINDS`).
  - **Beta Reader** (`reader-simulation`) receives strict spoiler-isolated context (`targetOnly: true`, zero story-bible spoilers, zero Lead Editor brief overwrites).
  - **Deep mode** runs a second-pass Lead Editor critique before cohort synthesis, deduplication against both established and pending canon, and conflict surfacing.
  - **Author-directed manuscript writing** (`scene-writer`, `chapter-writer`, `scene-reviser`) supports both **Stage diff** (`writingMode: "propose"`, default) and **Direct commit** (`writingMode: "direct-commit"`), always preserving immutable prior revisions tagged with `provenance` (`origin`, `skill`, `modelId`, `runId`, `batchId`), formatting-mark preservation, 12,000-char whole-scene safety limits, and one-click rollback.
  - Partner branches are nested inside their parent thread in the sidebar and surfaced cleanly with collapsible Deep findings and conflict cards.
- **Tradeoffs & outstanding work:** Whole-scene revisions above 12,000 chars are intentionally rejected to protect against LLM truncation until section/span-targeted revision is introduced in V2; cross-model per-partner routing is supported across Antigravity, Codex, OpenCode Go, Gemini, and ACP agents, though live external verification is bounded by active provider quotas on the host (verified live end-to-end against Antigravity 1.6.2 Gemini Neon).
