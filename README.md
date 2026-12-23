<img src="assets/icon.svg" width="64" height="64" alt="Bookbind">

# Bookbind

An agent-first book development environment where authors own every creative decision, AI agents return typed suggestions, and the local SQLite library is the single source of truth.

## Quickstart

Requires [Bun 1.4.5](https://bun.sh/).

```sh
bun install --frozen-lockfile
bun run dev
```

## Verification & CLI commands

- `bun run check` — Biome lint/format check, TypeScript typecheck, and full Bun unit/integration suite.
- `bun run build` — Build frontend, desktop main/preload, and sidecar server bundles.
- `bun run package` — Package the desktop Electron build for the current OS (Linux, macOS, or Windows) into `release/Bookbind-<platform>-<arch>/` (pass `-- --archive` to also build a distributable `.tar.gz`/`.zip` archive and `.sha256` checksum, or use `package:stable`, `package:nightly`, `package:dev` for isolated side-by-side channel builds).
- `bun run dev:stable` / `bun run dev:nightly` / `bun run dev:dev` — Build and launch a specific channel locally with isolated user data.
- `bun run verify` — Run `check`, `package`, and Playwright Chromium + packaged Electron restart E2E (`scripts/e2e.ts`).
- `bun scripts/live.ts <model-id>` — Run the end-to-end discovery, approval, contradiction, correction, and restore workflow against a live discovered provider model.
- `bun scripts/library.ts list|export|restore --home <dir>` — Offline backup and restore CLI for libraries of any size (including archives >16 MiB). See [docs/library.md](docs/library.md).

## Documentation

- [Product specification](docs/PRODUCT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [T3 Code reference & reuse analysis](docs/T3_REFERENCE.md)
- [Domain model](docs/DOMAIN_MODEL.md)
- [Creative agent runtime](docs/AGENT_RUNTIME.md)
- [Bstack creative skills](docs/CREATIVE_SKILLS.md)
- [Author voice & prose engine](docs/AUTHOR_VOICE.md)
- [Architectural decisions](docs/DECISIONS.md)
- [Creative & editorial guardrails](docs/GUARDRAILS.md)
- [Security model](docs/SECURITY.md)
- [Testing & verification](docs/TESTING.md)
- [Release channels & branching](docs/RELEASES.md)
- [Roadmap & backlog](docs/ROADMAP.md)
- [Offline library backup CLI](docs/library.md)
- [Licenses & attribution](docs/LICENSES.md) ([MIT LICENSE](LICENSE))

Created in [T3 Code](https://t3.codes).
