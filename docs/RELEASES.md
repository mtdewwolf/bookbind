# Bookbind Release Channels & Branching

Bookbind ships three separate working channels so experimentation, beta stabilization, and daily writing stay cleanly isolated.

## Channels

| Channel     | Git branch | App name           | Data directory     | Rolling tag                      | Purpose                                                           |
| ----------- | ---------- | ------------------ | ------------------ | -------------------------------- | ----------------------------------------------------------------- |
| **Stable**  | `main`     | `Bookbind`         | `Bookbind`         | _(versioned `vX.Y.Z` tags only)_ | Proven, tested, working features for everyday writing.            |
| **Nightly** | `nightly`  | `Bookbind Nightly` | `Bookbind Nightly` | `nightly-latest`                 | Planned features, beta testing, and bug fixes under verification. |
| **Dev**     | `dev`      | `Bookbind Dev`     | `Bookbind Dev`     | `dev-latest`                     | Active experiments and early prototyping.                         |

### Side-by-side isolation

Each channel uses its own app identity, single-instance lock, macOS bundle identifier (`com.bookbind.studio`, `com.bookbind.studio.nightly`, `com.bookbind.studio.dev`), Windows AppUserModelID, window title, topbar badge (`Nightly` / `Dev`), executable name, and OS user-data directory.

You can install and run Stable, Nightly, and Dev side-by-side on the same machine without sharing a SQLite library database or OS-keychain credentials. If you want to test an existing book in Nightly or Dev, export a portable `bookbind/1` backup from Stable (`Export and backup`) and restore that copy into the test channel.

- Channel-scoped home override: set `BOOKBIND_STABLE_HOME`, `BOOKBIND_NIGHTLY_HOME`, or `BOOKBIND_DEV_HOME` to relocate a single channel without affecting the others. Setting global `BOOKBIND_HOME` overrides whichever channel is launched.
- Rolling tags are named `nightly-latest` and `dev-latest` (distinct from the `nightly` and `dev` branch names) so `git merge` and `git push` never hit ambiguous refspec collisions.

## Branching & promotion flow

```text
feat/* ──► dev ──► nightly ──► main
                    ▲           │
                    └── fix/* ◄─┘  (hotfixes merge forward into nightly and dev)
```

1. **Experiment (`dev`)**: Feature work and prototypes land on `dev`. Every push and PR runs full CI (`bun run check`, Linux `Bookbind-Dev` packaging, and Playwright + packaged Electron restart E2E). Pushes to `dev`, `nightly`, and `main` also upload a downloadable Linux build artifact.
2. **Stabilize & beta test (`nightly`)**: Planned features ready for integration and bug fixes are promoted from `dev` to `nightly`.
   - Daily at `06:00 UTC` (when `nightly` exists and has new commits since `nightly-latest`), `.github/workflows/nightly.yml` (which runs on GitHub's default branch `main` per GitHub Actions schedule rules) builds `nightly`, E2E-verifies Linux and Windows archives, and updates the rolling `nightly-latest` GitHub Pre-release (`0.1.0-nightly.YYYYMMDD.g<sha>`).
   - Named beta/RC milestones on `nightly` are tagged `vX.Y.Z-beta.N` or `vX.Y.Z-rc.N` (matching `package.json` version, commit reachable from `origin/nightly`) and published as `Bookbind Nightly` pre-releases via `.github/workflows/release.yml`.
3. **Promote to Stable (`main`)**: Once features and fixes are verified on `nightly`, promote `nightly` to `main` via PR. Tagging `vX.Y.Z` on `main` (matching `package.json` version, commit reachable from `origin/main`) runs the release matrix and publishes a full `Bookbind` Stable GitHub Release. Legacy `v0.1.0-alpha.*` tags stay on the Stable channel identity (marked as pre-releases) for continuity with `v0.1.0-alpha.1`.
4. **On-demand builds**: `.github/workflows/release.yml` also supports manual `workflow_dispatch` for any channel (`stable`, `nightly`, `dev`), with an option to publish/update `nightly-latest` or `dev-latest` when run from that channel's branch (Stable releases always require a versioned `v*` tag on `main`).

## Building and verifying channels locally

```sh
# Local development defaults to the isolated Dev channel so it never touches your Stable library
bun run dev

# Or launch a specific channel explicitly
bun run dev:stable
bun run dev:nightly
bun run dev:dev

# Package side-by-side desktop builds into release/
bun run package:stable   # -> release/Bookbind-<platform>-<arch>/
bun run package:nightly  # -> release/Bookbind-Nightly-<platform>-<arch>/
bun run package:dev      # -> release/Bookbind-Dev-<platform>-<arch>/

# Package with distributable archive + SHA-256 checksum
bun run package:nightly -- --archive
BOOKBIND_CHANNEL=dev BOOKBIND_VERSION=0.1.0-dev.20261223.ga55ec90 bun run package -- --archive

# Run packaged Electron restart E2E (including default OS userData isolation) against any channel
BOOKBIND_CHANNEL=nightly bun scripts/e2e.ts desktop
BOOKBIND_CHANNEL=dev bun scripts/e2e.ts desktop

# Run the concurrent side-by-side isolation check across all packaged channels in release/
bun scripts/e2e.ts isolation
```
