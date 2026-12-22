# Bookbind Creative Agent Runtime

The creative runtime ([`apps/server/src/studio.ts`](../apps/server/src/studio.ts), [`apps/server/src/agents/`](../apps/server/src/agents/)) executes bounded, schema-validated creative tasks across discovered providers while enforcing strict isolation between author prose and model instructions.

## Provider adapters & runtime discovery

[`Providers`](../apps/server/src/agents/providers.ts) discovers available models dynamically at runtime with a 60-second catalog cache and never hardcodes a paid default:

| Provider       | Adapter                                                         | Transport & Isolation                                                                                                                  |
| -------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Codex CLI**  | [`agents/codex.ts`](../apps/server/src/agents/codex.ts)         | Isolated subprocess (`sandbox=read-only`, tools/skills/network disabled, `--output-schema`, temp cwd).                                 |
| **OpenCode**   | [`agents/remote.ts`](../apps/server/src/agents/remote.ts)       | Ephemeral loopback `opencode serve` in an isolated temp directory with random Basic auth and strict deny-list (no Claude Code models). |
| **Gemini API** | [`agents/remote.ts`](../apps/server/src/agents/remote.ts)       | Direct HTTPS `generateContent` using `BOOKBIND_GEMINI_KEY` (never exposed to renderer) with `responseJsonSchema`.                      |
| **Offline**    | [`agents/providers.ts`](../apps/server/src/agents/providers.ts) | Explicit `local:rules` non-AI pattern matcher and deterministic prose advisor running on the library server.                           |

Root threads start with `modelId: null`, so the author must explicitly choose and confirm a model before sending creative input. Forked branches created via `thread.create` with a `parentId` inherit the parent thread's `modelId`, and delegated child branches created via `thread.delegate` receive the explicitly confirmed `cmd.modelId`.

## Execution lifecycle & concurrency controls

- **Active run cap:** At most **4 concurrent runs** across open books (enforced in [`apps/server/src/studio.ts`](../apps/server/src/studio.ts)). Commands exceeding available slots (`idea.submit`, `correction.request`, `editorial.review`, `thread.delegate`) fail before mutating SQLite.
- **Delegation thread cap:** `thread.delegate` enforces a **200-thread** per-book ceiling atomically before creating any child branches so parallel delegations cannot exceed the book's thread budget.
- **Per-job isolation:** Each job receives a deep `structuredClone` of the book snapshot captured at dispatch so concurrent jobs cannot cross-contaminate inputs or proposals.
- **Parallel delegation (`thread.delegate`):** Atomically creates 2–4 distinct specialist child threads sharing a `batchId` and parent `forkAt` boundary, starts all child runs concurrently, and supports per-branch or full-batch cancellation.
- **Cancellation & fencing:** `run.cancel` aborts the job's `AbortController`, terminates provider subprocess groups, marks the run `cancelled`, and releases the run slot immediately so a hung upstream call cannot wedge the studio. Late provider responses are fenced by `stop.aborted` and cannot persist messages, canon, or changes.
- **Cold-start crash recovery:** On startup, `Library.recover()` marks any previously `running` runs as `interrupted` while preserving the author's original messages and unsent drafts for explicit retry.

## Context assembly & compaction

- **Bounded selective context:** [`instructions(job)`](../apps/server/src/agents/skills.ts) delegates to each skill's `buildData` builder, sending only the fields permitted by that skill's `permissions.read` scope (for example, discovery skills send project title/format, bounded thread lineage prior to `forkAt` up to 8 messages / 2,400 chars, author voice preferences/sample, up to 16 established `approved`/`locked` canon entries, and the active note — never the entire manuscript blindly).
- **Spoiler-free `reader-simulation`:** Receives zero canon entries and only prior completed `reader-simulation` turns; any proposals emitted by a model are discarded.
- **Untrusted content boundary:** All author notes, manuscript prose, and canon descriptions are serialized as structured JSON data separated from static per-skill system prompts (such as `DISCOVER_SYSTEM`, `CONTINUITY_CHECK_SYSTEM`, `PROSE_REFINE_SYSTEM`, and `DIALOGUE_REVIEW_SYSTEM`), never interpolated as executable commands.
- **Deterministic compaction briefs:** [`summarizeThreadContext()`](../packages/core/src/lineage.ts) generates a portable, UTF-16-safe markdown brief (≤ 12,000 chars) capturing thread lineage, up to 24 established canon entries (locked first), up to 8 open questions, recent canon/diff decisions, and unresolved continuity issue counts.
