# Licenses & Third-Party Attribution

Bookbind is an independently branded product. It preserves all required third-party notices in `third-party/` and bundles them inside packaged desktop builds (`release/Bookbind-linux-<arch>/third-party/`).

## Architectural & UI inspirations

- **T3 Code** (`https://github.com/pingdotgg/t3code`) — MIT License. Architectural inspiration for the Electron-supervised backend, typed RPC, persistent agent threads, and review-gated workflows. Full license text: [`third-party/T3-Code.txt`](../third-party/T3-Code.txt).
- **shadcn/ui** (`https://ui.shadcn.com`) — MIT License. Accessible Radix UI component composition patterns used in `apps/web/src/ui/`. Full license text: [`third-party/shadcn-ui.txt`](../third-party/shadcn-ui.txt).

## Key runtime & build dependencies

All project dependencies are pinned in [`bun.lock`](../bun.lock) and managed exclusively with Bun 1.4.5:

- **Electron** (MIT) — Desktop shell runtime.
- **React & React DOM** (MIT) — Renderer UI framework.
- **Vite** (MIT) — Frontend build toolchain.
- **Tiptap & ProseMirror** (MIT) — Schema-constrained manuscript editor.
- **Tailwind CSS** (MIT) — Utility styling.
- **Radix UI primitives** (MIT) — Accessible dialogs and tooltips.
- **Zod** (MIT) — Runtime contract validation.
- **ws** (MIT) — Authenticated WebSocket transport.
- **Biome** (MIT / Apache-2.0) — Linting and formatting.
- **Playwright** (Apache-2.0) — Browser and packaged Electron E2E verification.
