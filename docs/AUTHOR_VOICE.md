# Author Voice & Human-Quality Writing Engine

Bookbind is built to preserve and sharpen an author's distinctive voice rather than homogenize manuscripts toward generic AI prose.

## Core principles

1. **Author direction first:** Every project stores an explicit `voice` profile (`preferences` guidance and an optional author-written `sample` excerpt) editable only by the author in Book Settings and preserved in `bookbind/1` archives.
2. **No AI-detection scores:** Bookbind never computes or displays "AI probability" or "human likelihood" scores. Quality is evaluated through concrete, transparent editorial signals and author involvement.
3. **Preserve intentional style:** All prose craft diagnostics and editorial reviews are strictly advisory, never auto-applied, and honor format-specific conventions (for example, Poetry exempts rhythm/monotony and repetition flags that are deliberate poetic devices).
4. **Transparent contribution history:** Every scene revision records whether it was author-created, autosaved, manually snapshotted, restored, forked, or produced by an author-accepted continuity change (`changeId`, linked to the proposing `runId` and `modelId`).

## Deterministic on-device prose craft (`@bookbind/core/prose`)

[`analyzeProse()`](../packages/core/src/prose.ts) runs synchronously on-device with zero external network calls and produces exact UTF-16 ranges for the Prose craft drawer in the manuscript editor:

- **Cadence metrics (`proseMetrics`):** Word count, sentence count, average sentence length, shortest/longest sentence, length spread, and dialogue share.
- **Rhythm (`rhythm`):** Repeated consecutive sentence openers (starter echo) and sustained monotone sentence-length runs.
- **Repetition (`repetition`):** Unintentional close-proximity lexical echoes of non-stopword terms in narration (excluding dialogue).
- **Filtering (`filtering`):** Distancing perception/filter verbs (`saw`, `heard`, `felt`, `noticed`, `realized`, `wondered`, etc.) that weaken immediate scene immersion.
- **Clutter (`clutter`):** Stacked hedging/filler qualifiers and redundant modifiers in narration.

All findings are capped (up to 60 notes per scene), strictly schema-validated, and surfaced only when the author opens the opt-in **Prose craft** drawer.

## Opt-in editorial agent reviews

When the author explicitly clicks **Review prose** (`prose-refine`) or **Review dialogue** (`dialogue-review`) in the Prose craft drawer:

- Both skills receive the latest saved scene excerpt (up to 12,000 chars), book title/format, and the book's `voice` profile (`preferences` + `sample`) sent to the thread's author-selected model.
- `prose-refine` additionally includes on-device `proseMetrics` and up to 12 deterministic prose craft notes (and no canon entries).
- `dialogue-review` instead includes up to 16 established character canon entries (`kind: "character"`) to check character voice distinction (and no deterministic prose metrics).
- Each skill returns a structured `editorialReview` (`summary`, `strengths`, targeted `suggestions`, and one focused author `question`).
- Neither skill can edit manuscript text; the author decides what to revise directly in the editor.
- Offline `local:rules` provides a deterministic local fallback summarizing the on-device metrics without contacting any external AI service.

## Character voice evolution

Foundational canon entries (`kind: "character"`) carry structured `description`, `facts`, and `quote` provenance that are shared as read-only context during `dialogue-review` and creative discovery. Dedicated per-character lexicon/cadence profiles will build directly on this versioned canon contract as multi-scene dialogue analysis expands.
