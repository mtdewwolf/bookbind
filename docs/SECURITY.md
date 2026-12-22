# Bookbind Security Model

## Trust boundaries

1. **Renderer ↔ Electron Main (`apps/desktop/src/main.ts`, `policy.ts`, `preload.ts`)**
   - `app.enableSandbox()`, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `allowRunningInsecureContent: false`.
   - Static frontend assets are served strictly from `bookbind://studio/` via a strict allowlist (`assetFile`) with `Content-Security-Policy` (`default-src 'none'`, `connect-src 'none'`, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
   - Navigation (`will-navigate`, `will-frame-navigate`, `will-attach-webview`), window open, browser downloads, and all Chromium permission prompts are denied.
   - Preload exposes only five minimal methods on `window.bookbind` (`request`, `listen`, `save`, `onClose`, `remoteHost`). Main verifies `event.sender === contents`, `event.senderFrame === contents.mainFrame`, `isStudio(url)`, and Zod schemas on every IPC call.
   - Window close uses a single-use nonce (`CloseRequest`) so the renderer flushes unsaved edits/notes before exit, with an 8-second timeout fallback dialog.

2. **Desktop / Browser ↔ Bun Server (`apps/server/src/http.ts`, `apps/desktop/src/backend.ts`)**
   - Local desktop sidecar binds only to `127.0.0.1` on an ephemeral port and receives a 256-bit per-launch bearer token over stdin (never CLI args or renderer state).
   - Browser mode (`serveStudio({ browser: true })`) uses a single-use `/join/<ticket>` link redirecting via `303` with `Referrer-Policy: no-referrer` to a fragment-carried key, then authenticates WebSocket upgrades with origin-bound one-time HMAC-SHA256 challenges (`/challenge` + `Sec-WebSocket-Protocol`) rather than loopback cookies.
   - Remote mode requires `BOOKBIND_REMOTE=wss://<host>/rpc` (rejects `ws://`, credentials in URL, queries, fragments, and non-`/rpc` paths) and `BOOKBIND_TOKEN_FILE` pointing to a regular file with private permissions (`mode & 0o077 === 0` on POSIX). WebSocket client disables redirects (`followRedirects: false`), enforces `MAX_FRAME` (16 MiB), and preserves standard TLS verification.

3. **Server ↔ Provider Subprocesses & APIs (`apps/server/src/agents/`)**
   - Credentials stay in server environment / provider CLI auth stores, never in Git, SQLite, archives, or renderer state.
   - Subprocesses run in isolated temporary directories (`inTemporaryDirectory`), with bounded stdout limits, timeouts, and process-group teardown on cancellation (`subprocess.ts`) so late or stuck workers exit cleanly.
   - Provider outputs are parsed strictly against skill output schemas (`discovery`, `correction`) before entering state.

4. **Archives, Exports & Offline CLI (`apps/server/src/archive.ts`, `apps/desktop/src/save.ts`, `scripts/library.ts`, `packages/core/src/publishing.ts`)**
   - Archive restore validates every ID, foreign reference, revision chain, canon version sequence, series inheritance citation, accepted correction prose/mark transformation, and binary artwork header/dimension/SHA-256 digest in linear time without executing archived content or echoing manuscript text in errors.
   - Binary artwork uploads (`spread.attachAsset`, `packages/core/src/artwork.ts`) verify PNG/JPEG/WebP container structure, pixel dimensions, and EOF boundaries server-side (refusing SVG, HTML, trailing polyglot bytes, oversized >4 MiB individual images, >10 MiB total artwork per book, and >40M-pixel decompression bombs), compute `sha256` digests server-side, isolate blobs per project in SQLite, require stored binary backing for spread assets, and prune unreferenced blobs on spread removal.
   - Desktop native export (`savePublication` in `apps/desktop/src/save.ts`) validates the file extension, resolves canonical real paths (including case/Unicode-normalized matching on macOS and Windows and `dev`/`ino` identity checks for existing files), refuses symlinks, hardlinks, and destinations inside Bookbind's private home, runtime resources, or `BOOKBIND_TOKEN_FILE`, writes to a `0600` sibling temporary file with `fsync`, re-verifies folder and destination inode stability before publishing, and publishes via `rename` (existing files) or `link` (new files, falling back to `O_EXCL` `"wx"` exclusive creation on volumes without hard links such as FAT32/exFAT/SMB so an existing file is never overwritten), followed by directory `fsync` on POSIX.
   - Offline CLI writes backups atomically (`temp` + `fsync` + `link`, mode `0600`), refuses symlinks and existing destinations, caps restore input at 256 MiB, and redacts paths and content from error messages.
   - Markdown export escapes headings, links, and formatting markers safely (`packages/core/src/publishing.ts`), and comic proof export (`cbzUnsupported`) validates spread geometry, font coverage, and bubble fit before opening a save dialog.
