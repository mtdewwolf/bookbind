# Licenses & Third-Party Attribution

Bookbind is an independently branded open-source product licensed under the MIT License ([`LICENSE`](../LICENSE)). It preserves all required third-party notices in [`third-party/`](../third-party/) and bundles both `LICENSE` and `third-party/` inside packaged desktop builds (`release/Bookbind-linux-<arch>/`).

## Architectural & UI inspirations

- **T3 Code** (`https://github.com/pingdotgg/t3code`) — MIT License. Architectural inspiration for the Electron-supervised backend, typed RPC, persistent agent threads, and review-gated workflows. Full license text: [`third-party/T3-Code.txt`](../third-party/T3-Code.txt).
- **shadcn/ui** (`https://ui.shadcn.com`) — MIT License. Accessible Radix UI component composition patterns used in `apps/web/src/ui/`. Full license text: [`third-party/shadcn-ui.txt`](../third-party/shadcn-ui.txt).

## Bundled runtime & typeface notices

All project dependencies are pinned in [`bun.lock`](../bun.lock) and managed exclusively with Bun 1.4.5. Verbatim license texts for all bundled runtime dependencies are collected in [`third-party/DEPENDENCIES.txt`](../third-party/DEPENDENCIES.txt), plus standalone notices for bundled runtimes and typefaces:

- **Bun** (MIT) — Bundled standalone sidecar runtime ([`third-party/Bun.txt`](../third-party/Bun.txt)).
- **Source Sans 3** & **Source Serif 4** (SIL Open Font License 1.1) — Bundled UI and manuscript typefaces ([`third-party/Source-Sans-3.txt`](../third-party/Source-Sans-3.txt), [`third-party/Source-Serif-4.txt`](../third-party/Source-Serif-4.txt), and `@fontsource-variable/source-sans-3` / `@fontsource-variable/source-serif-4` in `third-party/DEPENDENCIES.txt`).
- **Electron** (MIT) — Desktop shell runtime.
- **React & React DOM** (MIT) — Renderer UI framework.
- **Tiptap & ProseMirror** (`@tiptap/core`, `@tiptap/pm`, `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-placeholder`, `prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-transform`) (MIT) — Schema-constrained manuscript editor.
- **Radix UI primitives** (`@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-slot`, `@radix-ui/react-tooltip`) (MIT) — Accessible dialogs, menus, and tooltips.
- **Tailwind CSS**, **`tailwind-merge`**, **`clsx`** (MIT) & **`class-variance-authority`** (Apache-2.0) — Styling and variant composition.
- **`lucide-react`** (ISC) — UI iconography.
- **`diff`** (BSD-3-Clause) — Word and sentence-level manuscript diffs.
- **`react-resizable-panels`** (MIT) — Resizable studio pane layout.
- **Zod** (MIT) — Runtime contract and RPC validation.
- **`ws`** (MIT) — Authenticated WebSocket transport.

## Development & verification toolchain (not bundled in release binaries)

- **Vite** (MIT) — Frontend build toolchain.
- **Biome** (MIT / Apache-2.0) — Linting and formatting.
- **Playwright** (Apache-2.0) — Browser and packaged Electron E2E verification.
- **TypeScript** (Apache-2.0) — Static type checking.
- **`@electron/asar`** (MIT) — Desktop app archive packaging.

## Project artwork provenance

- [`apps/web/src/art/first-light.png`](../apps/web/src/art/first-light.png) — Original synthetic welcome-screen illustration created specifically for Bookbind using the OpenAI Media Service API (embedded C2PA provenance metadata intentionally preserved; contains no third-party manuscript or copyrighted material).
