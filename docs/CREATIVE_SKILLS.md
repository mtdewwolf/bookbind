# Bstack Creative Skill Specification

**Bstack** is Bookbind's typed creative skill system ([`apps/server/src/agents/skills.ts`](../apps/server/src/agents/skills.ts)), inspired by Pstack and Tstack's discipline of explicit contracts, bounded scopes, and verifiable outputs.

## Skill contract

Every Bstack skill implements `SkillDefinition<TId, TInput, TOutput>`:

- **Identity:** Stable `id`, human-readable `name`, and `description`.
- **Permissions (`SkillPermissions`):** Explicit read scopes (`book:format`, `book:voice`, `thread:history`, `canon:established`, `note:current`, `scene:excerpt`, `continuity:diagnostic`, and manuscript context scopes for writing/orchestration skills) plus explicit write declarations (`write`, `canonMutation`, `manuscriptMutation`) distinguishing read-only advisory/discovery skills from author-directed manuscript-drafting skills.
- **Capabilities (`SkillCapabilities`):** **`tools: []`**, **`shell: false`**, **`web: false`**, **`filesystem: false`**, and **`structuredOutput: true`**.
- **Dependencies (`SkillDependency[]`):** Explicit declarations of core/protocol/output contracts consumed by the skill.
- **Typed validation:** Strict Zod `input` and `output` schemas plus JSON Schema (`outputSchema`) passed to providers. Malformed or out-of-schema replies fail cleanly without mutating book state.
- **Execution provenance:** Every run records `runId`, `threadId`, `modelId`, `skill`, `inputId`, `status`, timestamps, and any error in SQLite and portable `bookbind/1` archives.

## Implemented Bstack skills

| Skill ID            | Role label      | Read scope                                                                                            | Output contract                           | Author gate                                                                |
| ------------------- | --------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| `discover`          | Story partner   | Format, voice, thread history, established canon, current note                                        | `discovery` (reply, question, proposals)  | Proposals saved as `proposed`; author approves/edits/dismisses.            |
| `story-architect`   | Story architect | Format, voice, thread history, established canon, current note                                        | `discovery`                               | Structural beats, plot threads & stakes saved only as `proposed`.          |
| `worldbuild`        | Worldbuilder    | Format, voice, thread history, established canon, current note                                        | `discovery`                               | Locations, rules & history saved only as `proposed`.                       |
| `character-forge`   | Character dev   | Format, voice, thread history, established canon, current note                                        | `discovery`                               | Character motivations, flaws & facts saved only as `proposed`.             |
| `reader-simulation` | Beta reader     | Format, prior completed beta-reader turns, current note (**no canon**)                                | `discovery` (proposals discarded)         | Spoiler-free reader reaction only; never emits canon proposals.            |
| `continuity-check`  | Continuity      | Scene excerpt and deterministic continuity diagnostic only (`scene:excerpt`, `continuity:diagnostic`) | `correction` (`replacement`, `rationale`) | Stored as `pending` change bound to base revision; author accepts/rejects. |
| `prose-refine`      | Line editor     | Format, voice, scene excerpt, plus on-device `proseMetrics` & deterministic notes (no canon)          | `editorialReview`                         | Advisory strengths & suggestions only; never mutates scene prose.          |
| `dialogue-review`   | Dialogue coach  | Format, voice, established character canon, and scene excerpt (no prose metrics)                      | `editorialReview`                         | Advisory dialogue subtext & voice notes only; never mutates prose.         |

All four specialist discovery roles (`story-architect`, `worldbuild`, `character-forge`, `reader-simulation`) plus `discover` can be invoked individually on a thread or launched in parallel (2–4 distinct roles) via `thread.delegate`.

## Planned incremental skills

Future skills will be added backed by real runtime logic, tests, provenance-tracked revisions, and full rollback rather than empty stubs:

- `scene-writer` / `chapter-writer` — author-directed prose drafting, scene expansion, and revision skills that write versioned manuscript scenes directly into the book with full revision provenance and instant rollback.
- `lead-editor` / `orchestrator` — multi-stage creative orchestration (brief decomposition, disjoint role ownership, multi-pass pressure-testing, cross-partner synthesis, and manuscript drafting pipelines).
- `storyboard` / `illustration-lock` — panel composition, visual continuity, and lettering review integrated with `bookbind.spread/1`.
- `book-compile` / `manuscript-verify` — full-book preflight and editorial readiness synthesis.
