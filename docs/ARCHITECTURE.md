# Bookbind Architecture

Bookbind is a TypeScript-first Bun monorepo packaging an isolated Electron desktop application, an independently executable Bun backend server, a React + Vite frontend, and shared Zod-validated domain contracts.

## Workspace layout

| Path            | Role                                                                                                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Shared domain schemas, deterministic narrative compiler, RPC protocol, reconnecting client, Markdown publisher, and illustrated spread preflight (`@bookbind/core`).                                 |
| `apps/server`   | Authoritative SQLite library (`bun:sqlite`), command dispatcher (`Studio`), archive validation/restore, HTTP/WebSocket RPC server, Bstack skill definitions, and isolated provider adapters.         |
| `apps/web`      | React 19 + Vite workspace: library/onboarding, Tiptap/ProseMirror manuscript editor, Story Bible, creative thread pane, diff/revision review dialogs, light/dark themes, and mobile layout.          |
| `apps/desktop`  | Sandboxed Electron shell, custom `bookbind://` asset protocol, validated preload bridge, close-flush coordination, and supervised local Bun sidecar (or remote `wss://` backend).                    |
| `scripts/`      | Build (`build.ts`), Linux desktop packaging (`package.ts`), dev launcher (`launch.ts`), Playwright E2E runner (`e2e.ts`), live provider verifier (`live.ts`), and offline backup CLI (`library.ts`). |

## T3 Code architectural analysis & reuse decision

We evaluated three options against T3 Code (`https://github.com/pingdotgg/t3code`, MIT):

1. **Direct fork** — Rejected. T3 Code's UI, git-worktree execution model, and coding-agent tool loop are tightly coupled to code repositories and terminal execution, which contradicts Bookbind's zero-tool manuscript trust boundary.
2. **Verbatim component copy** — Rejected for backend runtime; selectively used only for UI primitives (shadcn/ui Radix patterns with MIT attribution in `third-party/shadcn-ui.txt`).
3. **Selective architectural extraction (adopted)** — Reuses T3 Code's proven architecture: Electron main-process supervision of a standalone backend, typed request/event WebSocket RPC, persistent threads with lineage/forking, runtime provider/model discovery, explicit approval gates, diff review, and isolated remote connectivity — implemented cleanly around Bookbind's creative domain. Attribution is preserved in `third-party/T3-Code.txt`.

## Data flow & process boundaries

```
Renderer (bookbind://studio/, sandboxed, no Node/fs/net)
  │  IPC: studio:request / studio:save / studio:flush (preload.cjs)
  ▼
Electron Main (apps/desktop/src/main.ts + backend.ts)
  │  Authenticated WebSocket (ws://127.0.0.1:<port>/rpc or wss://<host>/rpc)
  ▼
Bun Backend (apps/server/src/http.ts → studio.ts → library.ts)
  ├── SQLite (library.sqlite, WAL + EXCLUSIVE + FULL sync + migrations)
  └── Provider Adapters (agents/codex.ts, agents/remote.ts, agents/providers.ts)
        ├── Codex CLI (read-only sandbox, all tools/skills disabled, JSON schema)
        ├── OpenCode Go (ephemeral loopback service, temp dir, Basic auth)
        ├── Gemini API (HTTPS generateContent with responseJsonSchema)
        └── Offline Rules (local:rules deterministic pattern matcher)
```

## Persistence model

One authoritative SQLite file (`library.sqlite`) stores:

- `books`: Strict JSON document per project (metadata, threads, messages, runs, versioned canon, pending/decided changes, intentional exceptions, voice preferences).
- `revisions`: Append-only scene revision history with full `Manuscript` payloads (`text` + normalized `bold`/`italic` marks).
- `events`: Ordered event log with `requestId` + SHA-256 input digest for idempotent retries after disconnect/acknowledgement loss.

On cold start, `Library.recover()` transitions any `running` run to `interrupted` while keeping the author's input intact for explicit retry.
