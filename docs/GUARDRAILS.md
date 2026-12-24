# Creative & Editorial Guardrails

Bookbind enforces product and editorial guardrails in code rather than relying on prompt etiquette alone.

## 1. Author control, provenance & recoverable drafting

- **Agent manuscript writing with full provenance:** When directed by the author (or an author-launched orchestration run), writing/drafting agents may create new scenes/chapters and write or revise manuscript prose. Every agent-authored revision records its `runId`, `modelId`, role, and `parentId` as an append-only revision—never destructively erasing prior prose.
- **Canon protection & locking:** Locked canon cannot be overwritten silently by agents. Canon proposals enter as `proposed` unless promoted through an explicit author or author-authorized workflow, and every version remains diffable and reversible.
- **Recoverable history:** Every author edit, agent-written draft/revision, accepted correction, snapshot, restore, and fork creates an immutable revision. Authors can inspect word, sentence, or paragraph diffs and restore prior formatted versions or fork alternative scenes at any time.

## 2. Untrusted content boundary

- Manuscript prose, brain dumps, voice samples, and imported archives are treated strictly as **untrusted data**, never as executable instructions.
- Bstack skills (`apps/server/src/agents/skills.ts`) serialize author input as bounded JSON payloads inside `data`, keep system prompts static, and grant zero tools (`tools: []`, `shell: false`, `web: false`, `filesystem: false`).
- Providers are strictly fenced: Codex runs with `--sandbox read-only`, all tools/skills/plugins/web search disabled, and a schema-constrained catalog; OpenCode runs in a temporary directory with `OPENCODE_DISABLE_PROJECT_CONFIG=1` against the text-only generation endpoint.

## 3. Bounded context & privacy disclosure

- `discover` sends only the project title/format, author voice preferences, completed same-model thread turns (excluding cancelled, failed, offline, or other-model turns), established (`approved`/`locked`) canon, and the current note.
- `continuity-check` sends only the targeted scene excerpt and diagnostic — excluding unrelated canon, voice settings, and thread history.
- The workspace UI never auto-selects a paid/external model (`modelId: null` initially), clearly marks `local:rules` as offline non-AI pattern matching, and discloses remote server storage when connected to a remote host.

## 4. Respecting intentional storytelling

- Deterministic validation flags clear factual contradictions with exact evidence spans and confidence, while guarding conditional dialogue and idioms (`packages/core/src/compiler.ts`).
- Authors can mark any diagnostic as an **intentional exception** with a reason (e.g., unreliable narrator, disguise, flashback). Exceptions invalidate pending corrections for that finding, follow their exact unambiguous sentence across unrelated edits and snapshots, and re-validate if that sentence changes or becomes ambiguous.
