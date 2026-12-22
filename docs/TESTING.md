# Bookbind Testing & Verification

Bookbind follows a layered verification policy: unit tests alone never prove a release. Integrated changes require automated checks, browser journeys, packaged Electron restart proof, live provider verification, and visual inspection.

## Standard commands

| Command                                 | Scope                                                                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run lint`                          | Biome formatting and static lint across the entire repository.                                                                                                                            |
| `bun run typecheck`                     | TypeScript strict type checking (`tsc --noEmit`).                                                                                                                                         |
| `bun test`                              | Unit & integration tests across `packages/core`, `apps/server`, `apps/web`, `apps/desktop`, and `tests/` (including real-TLS WSS remote tests and offline backup CLI tests).              |
| `bun run check`                         | Runs `lint`, `typecheck`, and `bun test`.                                                                                                                                                 |
| `bun run build`                         | Builds Vite web assets, desktop main/preload bundles, and sidecar server bundle.                                                                                                          |
| `bun run package`                       | Builds Linux packaged Electron app (`release/Bookbind-linux-<arch>/bookbind`) with bundled Bun sidecar and third-party notices.                                                           |
| `bun run e2e`                           | Runs Playwright Chromium journey (dark/light themes, 390px mobile layout, backup download & archive restore, settings persistence) and packaged Electron restart + security verification. |
| `bun run verify`                        | Runs `check`, `package`, and `e2e` end to end.                                                                                                                                            |
| `bun scripts/live.ts <model-id>`        | Runs the full backend discovery → canon approval → contradiction → correction → accept → SQLite reopen → archive restore journey against a live discovered provider model.                |
| `bun scripts/e2e.ts desktop <model-id>` | Runs the full 17-step packaged Electron desktop journey and restart check against a live model.                                                                                           |

## Verification layers

1. **Deterministic narrative compiler & editorial prose corpus (`packages/core/src/compiler.test.ts`, `prose.test.ts`):**
   Tests eye color, hair color, age, location, possession, injury, and knowledge contradictions, embedded color descriptions, conditional dialogue/memory guards, false-positive boundaries, exact UTF-16 ranges, deterministic prose cadence/repetition/filtering/clutter analysis, Poetry format exemptions, and 50k-char scene performance.
2. **Persistence, concurrency & crash recovery (`apps/server/src/library.test.ts`, `studio.test.ts`, `archive.test.ts`):**
   Proves atomic SQLite writes, idempotent request replay, stale correction/save rejection, exception anchoring across unrelated edits, cancellation fencing, subprocess group cleanup, and linear-time archive validation.
3. **Security boundaries (`apps/desktop/src/policy.test.ts`, `apps/desktop/src/save.test.ts`, `apps/server/src/http.test.ts`, `tests/remote.test.ts`):**
   Verifies Electron frame/asset policies, native publication saves (symlink, hardlink, extension, protected-root and case/Unicode token-alias refusal, plus non-hardlink `O_EXCL` fallback), one-time HMAC browser auth, real-TLS `wss://` remote server persistence, bad-token rejection, redirect blocking, and private token-file enforcement.
4. **Offline large-library recovery (`tests/library-cli.test.ts`):**
   Exercises real CLI subprocesses including >16 MiB archive round-trips, symlink/overwrite refusal, corrupt backup non-mutation, and SQLite lock contention.
5. **Illustrated spread preflight, raster artwork, publishing, series inheritance & thread lineage (`packages/core/src/layout.test.ts`, `artwork.test.ts`, `export.test.ts`, `docx.test.ts`, `pdf.test.ts`, `cbz.test.ts`, `series.test.ts`, `lineage.test.ts`):**
   Validates `bookbind.spread/1` synthetic comic, picture-book, and reference-sheet fixtures against missing rights, stale references, invalid reading order, gutter/safe-margin violations, and character state shifts; verifies pure PNG/JPEG/WebP binary sniffing, SVG/decompression-bomb rejection, content-addressed SQLite storage, archive digest verification, orphan pruning, and CBZ panel raster compositing; verifies deterministic HTML5, binary EPUB 3, OOXML `.docx`, print-ready PDF 1.4, and illustrated comic `.cbz` outputs and C0 control-char stripping; verifies bounded multi-volume series canon inheritance, conflict analysis, and per-book timeline progression; and proves cycle-safe thread lineage trees, parallel delegation batches (`buildDelegationBatches`, `thread.delegate` concurrency/cancellation/archive integrity), and bounded context compaction briefs.
6. **End-to-end UI, visual & packaged restart (`scripts/e2e.ts`, `tests/journey.ts`):**
   Captures screenshots in `test-results/` for light/dark desktop, mobile (390px), Story Bible, continuity issue, diff modal, revision history, Prose craft, Story Map (including thread lineage & context brief), Storyboard spreads, and post-restart recovery; verifies Storyboard lettering-fit refusal and recovery, binary EPUB 3, `.docx`, PDF 1.4, and `.cbz` downloads in Chromium, and real Electron main-process native PDF/CBZ saves (including `0600` file modes and protected-path refusal); and asserts `app.isPackaged`, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and flush-on-close draft recovery.
