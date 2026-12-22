import { z } from "zod";
import { diagnose, matchExceptions } from "./compiler";
import type { Canon, Fact } from "./index";
import { currentCanon, diagnostic, entityKinds, established, fact, id, title, wordCount } from "./index";
import type { Snapshot } from "./protocol";
import { clampText, extractVolumeCharacterArcs, type VolumeCharacterArc } from "./timeline";

// ---------------------------------------------------------------------------
// Deterministic series & shared-universe canon inheritance engine.
//
// Pure and deterministic: for a given series name, volume snapshots and target
// project it always returns the same `SeriesReport`, never mutates its inputs,
// and performs no IO, network or clock reads. Everything the engine returns is
// a typed suggestion for the author; nothing here approves canon or edits
// prose. The `diagnostic` schema itself lives in the shared `./index`
// contract, so cross-book issues reuse the compiler's exact finding shape.
// ---------------------------------------------------------------------------

/** The engine reads only these parts of a book, so callers can pass a light
 *  series snapshot instead of hydrating every thread, run and revision. */
export type SeriesBook = Pick<Snapshot, "project" | "canon" | "exceptions" | "scenes">;

export type SeriesVolumeInput = {
  book: SeriesBook;
  volume?: number | null;
};

export const seriesVolumeSummary = z.strictObject({
  projectId: id,
  title,
  volume: z.int().positive().nullable(),
  sceneCount: z.int().nonnegative(),
  wordCount: z.int().nonnegative(),
  establishedCount: z.int().nonnegative(),
});
export type SeriesVolumeSummary = z.infer<typeof seriesVolumeSummary>;

export const seriesCanonConflict = z.strictObject({
  entityName: title,
  kind: z.enum(entityKinds),
  factKey: z.string().min(1).max(40),
  severity: z.enum(["error", "warning"]),
  volumes: z
    .array(
      z.strictObject({
        projectId: id,
        bookTitle: title,
        entityId: id,
        status: z.enum(["approved", "locked"]),
        value: z.string().min(1).max(240),
      }),
    )
    .min(2)
    .max(20),
});
export type SeriesCanonConflict = z.infer<typeof seriesCanonConflict>;

export const inheritableCanonEntry = z.strictObject({
  sourceProjectId: id,
  sourceBookTitle: title,
  sourceVolume: z.int().positive().nullable(),
  entityId: id,
  version: z.int().positive(),
  name: title,
  kind: z.enum(entityKinds),
  status: z.enum(["approved", "locked"]),
  description: z.string().max(4000),
  facts: z.array(fact).max(12),
});
export type InheritableCanonEntry = z.infer<typeof inheritableCanonEntry>;

export const crossBookIssue = z.strictObject({
  targetProjectId: id,
  targetBookTitle: title,
  sceneId: id,
  sceneTitle: title,
  sourceProjectId: id,
  sourceBookTitle: title,
  entityName: title,
  diagnostic,
});
export type CrossBookIssue = z.infer<typeof crossBookIssue>;

export const seriesSharedEntity = z.strictObject({
  name: title,
  kind: z.enum(entityKinds),
  locked: z.boolean(),
  volumeIds: z.array(id).min(1).max(50),
  facts: z.array(fact).max(12),
});
export type SeriesSharedEntity = z.infer<typeof seriesSharedEntity>;

export const seriesTimelineIssueKinds = [
  "age-regression",
  "cross-volume-location-jump",
  "cross-volume-injury-reset",
] as const;
export type SeriesTimelineIssueKind = (typeof seriesTimelineIssueKinds)[number];

export const seriesVolumeState = z.strictObject({
  projectId: id,
  bookTitle: title,
  volume: z.int().positive().nullable(),
  age: z.string().max(40).nullable(),
  ageYears: z.int().min(0).max(10000).nullable(),
  canonLocation: z.string().max(120).nullable(),
  sceneAppearances: z.int().nonnegative(),
  firstLocation: z.string().max(120).nullable(),
  lastLocation: z.string().max(120).nullable(),
  endsInjured: z.boolean(),
});
export type SeriesVolumeState = z.infer<typeof seriesVolumeState>;

export const seriesCharacterProgression = z.strictObject({
  entityName: title,
  volumes: z.array(seriesVolumeState).min(1).max(50),
});
export type SeriesCharacterProgression = z.infer<typeof seriesCharacterProgression>;

export const seriesTimelineIssue = z.strictObject({
  id: z.string().min(1).max(180),
  kind: z.enum(seriesTimelineIssueKinds),
  severity: z.enum(["warning"]),
  entityName: title,
  fromProjectId: id,
  fromBookTitle: title,
  fromVolume: z.int().positive(),
  fromSceneId: id.nullable(),
  toProjectId: id,
  toBookTitle: title,
  toVolume: z.int().positive(),
  toSceneId: id.nullable(),
  message: z.string().min(1).max(400),
  evidence: z.string().min(1).max(400),
  suggestion: z.string().min(1).max(400),
});
export type SeriesTimelineIssue = z.infer<typeof seriesTimelineIssue>;

export const seriesReport = z.strictObject({
  seriesName: title,
  volumes: z.array(seriesVolumeSummary).max(50),
  sharedEntities: z.array(seriesSharedEntity).max(200),
  conflicts: z.array(seriesCanonConflict).max(80),
  inheritable: z.array(inheritableCanonEntry).max(100),
  crossBookIssues: z.array(crossBookIssue).max(80),
  progression: z.array(seriesCharacterProgression).max(80),
  timelineIssues: z.array(seriesTimelineIssue).max(80),
  summary: z.strictObject({
    volumeCount: z.int().nonnegative(),
    totalWords: z.int().nonnegative(),
    sharedEntityCount: z.int().nonnegative(),
    conflictCount: z.int().nonnegative(),
    inheritableCount: z.int().nonnegative(),
    crossBookIssueCount: z.int().nonnegative(),
    timelineIssueCount: z.int().nonnegative(),
    /** True when a display limit removed volumes or findings from this report. */
    truncated: z.boolean(),
  }),
});
export type SeriesReport = z.infer<typeof seriesReport>;

// ---------------------------------------------------------------------------
// Limits (mirror the schema bounds so slicing and validation agree)
// ---------------------------------------------------------------------------

const MAX_VOLUMES = 50;
const MAX_SHARED_ENTITIES = 200;
const MAX_CONFLICTS = 80;
const MAX_CONFLICT_VOLUMES = 20;
const MAX_INHERITABLE = 100;
const MAX_CROSS_BOOK_ISSUES = 80;
const MAX_PROGRESSION = 80;
const MAX_TIMELINE_ISSUES = 80;
const MAX_FACTS = 12;
const MAX_AGE_LABEL = 40;
const MAX_LOCATION_LABEL = 120;
const MAX_FIELD = 400;

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

/** Only a positive integer counts as a real volume number; anything else sorts last. */
function positiveVolume(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeValue(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Grouping key: same kind + same normalized name means the same entity. */
function canonKey(entry: Canon): string {
  return `${entry.kind}:${normalizeName(entry.name)}`;
}

/** Locked canon outranks approved canon everywhere in this engine. */
function authorityRank(status: Canon["status"]): number {
  return status === "locked" ? 0 : 1;
}

function establishedStatus(entry: Canon): "approved" | "locked" | null {
  return entry.status === "approved" || entry.status === "locked" ? entry.status : null;
}

const WHOLE_AGE_PATTERN = /^\s*(\d{1,5})(?:\s*(?:years?\s*old|years?|yrs?\.?|y\/o|yo))?\s*$/i;

/** Parses an explicit whole-number age ("24", "24 years old") while ignoring ranges or approximations. */
function parseAgeYears(value: string): number | null {
  const match = WHOLE_AGE_PATTERN.exec(value);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 10000 ? parsed : null;
}

function factValue(entry: Canon | undefined, key: string): string | null {
  if (!entry) return null;
  const found = entry.facts.find((item) => item.key.toLowerCase() === key);
  return found ? found.value.trim() : null;
}

const TIMELINE_ISSUE_RANK: Record<SeriesTimelineIssueKind, number> = {
  "age-regression": 0,
  "cross-volume-location-jump": 1,
  "cross-volume-injury-reset": 2,
};

// ---------------------------------------------------------------------------
// Volume ordering and grouping
// ---------------------------------------------------------------------------

interface Volume {
  order: number;
  projectId: string;
  bookTitle: string;
  volume: number | null;
  book: SeriesBook;
  establishedCanon: Canon[];
  sceneCount: number;
  words: number;
}

interface GroupEntry {
  volume: Volume;
  entry: Canon;
}

function compareVolumeInputs(
  a: { input: SeriesVolumeInput; index: number },
  b: { input: SeriesVolumeInput; index: number },
): number {
  const left = positiveVolume(a.input.volume);
  const right = positiveVolume(b.input.volume);
  if (left === null && right !== null) return 1;
  if (left !== null && right === null) return -1;
  if (left !== null && right !== null && left !== right) return left - right;
  const createdA = a.input.book.project.createdAt;
  const createdB = b.input.book.project.createdAt;
  if (createdA !== createdB) return createdA - createdB;
  const idA = a.input.book.project.id;
  const idB = b.input.book.project.id;
  if (idA !== idB) return idA < idB ? -1 : 1;
  return a.index - b.index;
}

/** Highest authority first (locked, then earliest volume, then stable id). */
function compareAuthority(a: GroupEntry, b: GroupEntry): number {
  const rank = authorityRank(a.entry.status) - authorityRank(b.entry.status);
  if (rank !== 0) return rank;
  if (a.volume.order !== b.volume.order) return a.volume.order - b.volume.order;
  return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
}

interface InheritableSource {
  item: InheritableCanonEntry;
  /** Synthetic canon copy of the source entry, fed to the compiler below. */
  source: Canon;
  order: number;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export function analyzeSeries(
  seriesName: string,
  inputs: readonly SeriesVolumeInput[],
  targetProjectId: string,
): SeriesReport {
  // Deterministic volume order: explicit positive volume numbers ascending,
  // then nulls last, tie-broken by project createdAt, then project id, then
  // the original input position (so the order is total).
  const volumes: Volume[] = inputs
    .map((input, index) => ({ input, index }))
    .sort(compareVolumeInputs)
    .map(({ input }, order) => {
      const establishedCanon = currentCanon(input.book.canon).filter(established);
      return {
        order,
        projectId: input.book.project.id,
        bookTitle: input.book.project.title,
        volume: positiveVolume(input.volume),
        book: input.book,
        establishedCanon,
        sceneCount: input.book.scenes.length,
        words: input.book.scenes.reduce((total, scene) => total + wordCount(scene.doc.text), 0),
      };
    });

  // Group established entities across volumes by normalized kind + name. Map
  // insertion order follows volume order, so groups are deterministic.
  const groups = new Map<string, GroupEntry[]>();
  for (const volume of volumes) {
    for (const entry of volume.establishedCanon) {
      const key = canonKey(entry);
      const existing = groups.get(key);
      if (existing) existing.push({ volume, entry });
      else groups.set(key, [{ volume, entry }]);
    }
  }

  const volumeSummaries: SeriesVolumeSummary[] = volumes.map((volume) => ({
    projectId: volume.projectId,
    title: volume.bookTitle,
    volume: volume.volume,
    sceneCount: volume.sceneCount,
    wordCount: volume.words,
    establishedCount: volume.establishedCanon.length,
  }));

  // -----------------------------------------------------------------------
  // Shared entities: one entry per normalized group, canon display name from
  // the highest-authority entry, facts merged and deduplicated.
  // -----------------------------------------------------------------------

  const sharedEntities: SeriesSharedEntity[] = [];
  for (const entries of groups.values()) {
    const ranked = [...entries].sort(compareAuthority);
    const canonical = ranked[0];
    if (!canonical) continue;

    const volumeIds: string[] = [];
    const seenVolumes = new Set<string>();
    for (const item of entries) {
      if (seenVolumes.has(item.volume.projectId)) continue;
      seenVolumes.add(item.volume.projectId);
      volumeIds.push(item.volume.projectId);
    }

    const facts: Fact[] = [];
    const seenFacts = new Set<string>();
    let locked = false;
    for (const item of ranked) {
      if (item.entry.status === "locked") locked = true;
      for (const source of item.entry.facts) {
        if (facts.length >= MAX_FACTS) break;
        const dedupe = source.key.toLowerCase() + source.value.toLowerCase();
        if (seenFacts.has(dedupe)) continue;
        seenFacts.add(dedupe);
        facts.push({ key: source.key, value: source.value });
      }
      if (facts.length >= MAX_FACTS) break;
    }

    sharedEntities.push({
      name: canonical.entry.name,
      kind: canonical.entry.kind,
      locked,
      volumeIds,
      facts,
    });
  }
  sharedEntities.sort((a, b) => {
    if (a.locked !== b.locked) return a.locked ? -1 : 1;
    if (a.volumeIds.length !== b.volumeIds.length) return b.volumeIds.length - a.volumeIds.length;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });

  // -----------------------------------------------------------------------
  // Cross-book canon conflicts: two or more volumes specifying distinct
  // normalized values for the same fact key of the same entity.
  // -----------------------------------------------------------------------

  const conflicts: SeriesCanonConflict[] = [];
  for (const entries of groups.values()) {
    const ranked = [...entries].sort(compareAuthority);
    const canonical = ranked[0];
    if (!canonical) continue;

    const byFactKey = new Map<string, GroupEntry[]>();
    for (const item of entries) {
      for (const source of item.entry.facts) {
        const key = source.key.toLowerCase();
        const existing = byFactKey.get(key);
        if (existing) existing.push(item);
        else byFactKey.set(key, [item]);
      }
    }

    for (const [factKey, providers] of byFactKey) {
      // One representative value per volume: the highest-authority entry of
      // that volume which carries the fact key.
      const perVolume = new Map<string, { volume: Volume; entry: Canon; value: string }>();
      for (const item of providers) {
        const prev = perVolume.get(item.volume.projectId);
        if (prev && authorityRank(prev.entry.status) <= authorityRank(item.entry.status)) continue;
        const source = item.entry.facts.find((f) => f.key.toLowerCase() === factKey);
        if (!source) continue;
        perVolume.set(item.volume.projectId, {
          volume: item.volume,
          entry: item.entry,
          value: source.value,
        });
      }
      const involved = [...perVolume.values()].sort((a, b) => a.volume.order - b.volume.order);
      if (involved.length < 2) continue;
      const distinctValues = new Set(involved.map((item) => normalizeValue(item.value)));
      if (distinctValues.size < 2) continue;
      conflicts.push({
        entityName: canonical.entry.name,
        kind: canonical.entry.kind,
        factKey,
        severity: involved.some((item) => item.entry.status === "locked") ? "error" : "warning",
        volumes: involved.slice(0, MAX_CONFLICT_VOLUMES).map((item) => ({
          projectId: item.volume.projectId,
          bookTitle: item.volume.bookTitle,
          entityId: item.entry.id,
          status: establishedStatus(item.entry) ?? "approved",
          value: item.value,
        })),
      });
    }
  }
  conflicts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
    if (a.entityName !== b.entityName) return a.entityName < b.entityName ? -1 : 1;
    if (a.factKey !== b.factKey) return a.factKey < b.factKey ? -1 : 1;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });

  // -----------------------------------------------------------------------
  // Inheritable canon: entities established in other volumes that the target
  // book does not define at all. Any current canon entry in the target book
  // blocks inheritance — including a deprecated one, because a deliberate
  // deprecation is an author decision this engine must not override.
  // -----------------------------------------------------------------------

  const target = volumes.find((volume) => volume.projectId === targetProjectId) ?? null;
  const targetKeys = new Set<string>(target ? currentCanon(target.book.canon).map(canonKey) : []);

  const inheritableSources: InheritableSource[] = [];
  for (const [key, entries] of groups) {
    if (targetKeys.has(key)) continue;
    const foreign = entries
      .filter((item) => item.volume.projectId !== targetProjectId)
      .sort(compareAuthority);
    const best = foreign[0];
    if (!best) continue;
    const status = establishedStatus(best.entry);
    if (!status) continue;
    inheritableSources.push({
      item: {
        sourceProjectId: best.volume.projectId,
        sourceBookTitle: best.volume.bookTitle,
        sourceVolume: best.volume.volume,
        entityId: best.entry.id,
        version: best.entry.version,
        name: best.entry.name,
        kind: best.entry.kind,
        status,
        description: best.entry.description,
        facts: best.entry.facts.map((source) => ({ key: source.key, value: source.value })),
      },
      source: { ...best.entry },
      order: best.volume.order,
    });
  }
  inheritableSources.sort((a, b) => {
    const rank = authorityRank(a.item.status) - authorityRank(b.item.status);
    if (rank !== 0) return rank;
    if (a.order !== b.order) return a.order - b.order;
    if (a.item.name !== b.item.name) return a.item.name < b.item.name ? -1 : 1;
    return a.item.entityId < b.item.entityId ? -1 : a.item.entityId > b.item.entityId ? 1 : 0;
  });
  const inheritable = inheritableSources.slice(0, MAX_INHERITABLE);

  // -----------------------------------------------------------------------
  // Cross-book continuity: run the compiler's diagnose over every scene of
  // the target book against the inherited canon, honoring the target book's
  // own exceptions. Unresolved findings become typed cross-book issues that
  // name the volume the contradicted canon came from.
  // -----------------------------------------------------------------------

  const crossBookIssues: CrossBookIssue[] = [];
  if (target) {
    const inheritedCanon = inheritable.map((candidate) => candidate.source);
    const byEntityId = new Map(inheritable.map((candidate) => [candidate.source.id, candidate]));
    for (const scene of target.book.scenes) {
      if (crossBookIssues.length >= MAX_CROSS_BOOK_ISSUES) break;
      const text = scene.doc.text;
      const findings = diagnose(text, inheritedCanon);
      if (findings.length === 0) continue;
      const activeExceptions = target.book.exceptions.filter(
        (exception) => exception.baseId === scene.id,
      );
      const matched = matchExceptions(text, text, activeExceptions, findings);
      for (const finding of findings) {
        if (crossBookIssues.length >= MAX_CROSS_BOOK_ISSUES) break;
        if (matched.has(finding)) continue;
        const candidate = byEntityId.get(finding.entityId);
        if (!candidate) continue;
        crossBookIssues.push({
          targetProjectId: target.projectId,
          targetBookTitle: target.bookTitle,
          sceneId: scene.sceneId,
          sceneTitle: scene.title,
          sourceProjectId: candidate.item.sourceProjectId,
          sourceBookTitle: candidate.item.sourceBookTitle,
          entityName: candidate.source.name,
          diagnostic: finding,
        });
      }
    }
  }

  // -----------------------------------------------------------------------
  // Per-book timeline progression: track each established character's age,
  // locations, appearances and injury state across the ordered volumes, and
  // flag conservative regressions strictly between ascending numbered books.
  // -----------------------------------------------------------------------

  interface CharacterTrackMeta {
    key: string;
    canonicalId: string;
    name: string;
    locked: boolean;
    byVolume: Map<string, Canon>;
  }

  const characterGroups: CharacterTrackMeta[] = [];
  for (const [key, entries] of groups) {
    const ranked = [...entries].sort(compareAuthority);
    const canonical = ranked[0];
    if (canonical?.entry.kind !== "character") continue;
    const byVolume = new Map<string, Canon>();
    let locked = false;
    for (const item of ranked) {
      if (item.entry.status === "locked") locked = true;
      if (!byVolume.has(item.volume.projectId)) byVolume.set(item.volume.projectId, item.entry);
    }
    characterGroups.push({
      key,
      canonicalId: canonical.entry.id,
      name: canonical.entry.name,
      locked,
      byVolume,
    });
  }

  // Bound the progression scan deterministically so 50-volume series with
  // hundreds of minor characters never stall the synchronous series query.
  characterGroups.sort((a, b) => {
    if (a.byVolume.size !== b.byVolume.size) return b.byVolume.size - a.byVolume.size;
    if (a.locked !== b.locked) return a.locked ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.canonicalId < b.canonicalId ? -1 : a.canonicalId > b.canonicalId ? 1 : 0;
  });
  const progressionTruncated = characterGroups.length > MAX_PROGRESSION;
  const scopedCharacters = characterGroups.slice(0, MAX_PROGRESSION);

  const scopedVolumes = volumes.slice(0, MAX_VOLUMES);
  const arcsByVolume = new Map<string, Map<string, VolumeCharacterArc>>();
  for (const volume of scopedVolumes) {
    const targets = scopedCharacters.map((group) => ({
      key: group.key,
      name: group.byVolume.get(volume.projectId)?.name ?? group.name,
    }));
    arcsByVolume.set(volume.projectId, extractVolumeCharacterArcs(volume.book.scenes, targets));
  }

  interface ProgressionEntry {
    locked: boolean;
    item: SeriesCharacterProgression;
  }

  const progressionEntries: ProgressionEntry[] = [];
  const timelineIssues: SeriesTimelineIssue[] = [];
  let timelineIssuesTruncated = false;

  const pushTimelineIssue = (issue: SeriesTimelineIssue) => {
    if (timelineIssues.length >= MAX_TIMELINE_ISSUES) {
      timelineIssuesTruncated = true;
      return;
    }
    timelineIssues.push(issue);
  };

  for (const group of scopedCharacters) {
    interface VolumePoint {
      volume: Volume;
      state: SeriesVolumeState;
      arc: VolumeCharacterArc;
    }

    const points: VolumePoint[] = [];
    for (const volume of scopedVolumes) {
      const canonEntry = group.byVolume.get(volume.projectId);
      const arc = arcsByVolume.get(volume.projectId)?.get(group.key) ?? {
        key: group.key,
        appearances: 0,
        firstLocation: null,
        lastLocation: null,
        hasClosingTravel: false,
        endsInjured: false,
        lastInjury: null,
        firstUninjured: null,
      };
      if (!canonEntry && arc.appearances === 0) continue;

      const rawAge = factValue(canonEntry, "age");
      const rawCanonLocation = factValue(canonEntry, "location");
      const state: SeriesVolumeState = {
        projectId: volume.projectId,
        bookTitle: volume.bookTitle,
        volume: volume.volume,
        age: rawAge ? clampText(rawAge, MAX_AGE_LABEL) : null,
        ageYears: rawAge ? parseAgeYears(rawAge) : null,
        canonLocation: rawCanonLocation ? clampText(rawCanonLocation, MAX_LOCATION_LABEL) : null,
        sceneAppearances: arc.appearances,
        firstLocation: arc.firstLocation ? arc.firstLocation.raw : null,
        lastLocation: arc.lastLocation ? arc.lastLocation.raw : null,
        endsInjured: arc.endsInjured,
      };
      points.push({ volume, state, arc });
    }

    if (points.length === 0) continue;
    progressionEntries.push({
      locked: group.locked,
      item: {
        entityName: group.name,
        volumes: points.map((point) => point.state),
      },
    });

    // Compare consecutive strictly ascending numbered volumes. Unnumbered
    // volumes have no declared chronology and are skipped. When multiple books
    // share the same volume number, keep the highest age (for age regression)
    // and the first ordered book (for scene arcs) so duplicate numbers never
    // mask a later regression.
    type NumberedPoint = VolumePoint & { state: SeriesVolumeState & { volume: number } };
    const numbered = points.filter((point): point is NumberedPoint => point.state.volume !== null);

    const agedByVolume: NumberedPoint[] = [];
    for (const point of numbered) {
      if (point.state.ageYears === null) continue;
      const last = agedByVolume[agedByVolume.length - 1];
      if (last && last.state.volume === point.state.volume) {
        if (last.state.ageYears !== null && point.state.ageYears > last.state.ageYears) {
          agedByVolume[agedByVolume.length - 1] = point;
        }
      } else {
        agedByVolume.push(point);
      }
    }
    for (let index = 0; index < agedByVolume.length - 1; index++) {
      const prev = agedByVolume[index];
      const next = agedByVolume[index + 1];
      if (
        !prev ||
        !next ||
        prev.state.ageYears === null ||
        next.state.ageYears === null ||
        next.state.volume <= prev.state.volume
      )
        continue;
      if (next.state.ageYears < prev.state.ageYears) {
        pushTimelineIssue({
          id: `age-regression:${group.canonicalId}:${prev.volume.projectId}:${next.volume.projectId}`,
          kind: "age-regression",
          severity: "warning",
          entityName: group.name,
          fromProjectId: prev.volume.projectId,
          fromBookTitle: prev.volume.bookTitle,
          fromVolume: prev.state.volume,
          fromSceneId: null,
          toProjectId: next.volume.projectId,
          toBookTitle: next.volume.bookTitle,
          toVolume: next.state.volume,
          toSceneId: null,
          message: clampText(
            `${group.name} is age ${prev.state.ageYears} in Vol. ${prev.state.volume} (“${prev.volume.bookTitle}”) but age ${next.state.ageYears} in Vol. ${next.state.volume} (“${next.volume.bookTitle}”).`,
            MAX_FIELD,
          ),
          evidence: clampText(
            `Vol. ${prev.state.volume} “${prev.volume.bookTitle}”: age = ${prev.state.age ?? prev.state.ageYears} | Vol. ${next.state.volume} “${next.volume.bookTitle}”: age = ${next.state.age ?? next.state.ageYears}`,
            MAX_FIELD,
          ),
          suggestion: clampText(
            `Confirm whether Vol. ${next.state.volume} is a prequel or flashback, or reconcile ${group.name}'s age across the volumes.`,
            MAX_FIELD,
          ),
        });
      }
    }

    const withScenesByVolume: NumberedPoint[] = [];
    for (const point of numbered) {
      if (point.arc.appearances === 0) continue;
      const last = withScenesByVolume[withScenesByVolume.length - 1];
      if (!last || last.state.volume !== point.state.volume) {
        withScenesByVolume.push(point);
      }
    }
    for (let index = 0; index < withScenesByVolume.length - 1; index++) {
      const prev = withScenesByVolume[index];
      const next = withScenesByVolume[index + 1];
      if (!prev || !next || next.state.volume <= prev.state.volume) continue;

      const agedBetween =
        prev.state.ageYears !== null &&
        next.state.ageYears !== null &&
        next.state.ageYears > prev.state.ageYears;

      if (
        !agedBetween &&
        !prev.arc.hasClosingTravel &&
        prev.arc.lastLocation &&
        next.arc.firstLocation &&
        prev.arc.lastLocation.normalized !== next.arc.firstLocation.normalized &&
        !next.arc.firstLocation.hasOpeningTransition
      ) {
        pushTimelineIssue({
          id: `cross-volume-location-jump:${group.canonicalId}:${prev.volume.projectId}:${next.volume.projectId}`,
          kind: "cross-volume-location-jump",
          severity: "warning",
          entityName: group.name,
          fromProjectId: prev.volume.projectId,
          fromBookTitle: prev.volume.bookTitle,
          fromVolume: prev.state.volume,
          fromSceneId: prev.arc.lastLocation.sceneId,
          toProjectId: next.volume.projectId,
          toBookTitle: next.volume.bookTitle,
          toVolume: next.state.volume,
          toSceneId: next.arc.firstLocation.sceneId,
          message: clampText(
            `${group.name} ends Vol. ${prev.state.volume} in ${prev.arc.lastLocation.raw} but opens Vol. ${next.state.volume} in ${next.arc.firstLocation.raw} without a travel or time-skip cue.`,
            MAX_FIELD,
          ),
          evidence: clampText(
            `Vol. ${prev.state.volume} “${prev.arc.lastLocation.sceneTitle}”: ${prev.arc.lastLocation.sentence.trim()} | Vol. ${next.state.volume} “${next.arc.firstLocation.sceneTitle}”: ${next.arc.firstLocation.sentence.trim()}`,
            MAX_FIELD,
          ),
          suggestion: clampText(
            `Add a travel or time-skip transition at the start of Vol. ${next.state.volume}, or update ${group.name}'s age or location between volumes.`,
            MAX_FIELD,
          ),
        });
      }

      if (
        !agedBetween &&
        prev.arc.endsInjured &&
        prev.arc.lastInjury &&
        next.arc.firstUninjured &&
        !next.arc.firstUninjured.hasOpeningHealingCue
      ) {
        pushTimelineIssue({
          id: `cross-volume-injury-reset:${group.canonicalId}:${prev.volume.projectId}:${next.volume.projectId}`,
          kind: "cross-volume-injury-reset",
          severity: "warning",
          entityName: group.name,
          fromProjectId: prev.volume.projectId,
          fromBookTitle: prev.volume.bookTitle,
          fromVolume: prev.state.volume,
          fromSceneId: prev.arc.lastInjury.sceneId,
          toProjectId: next.volume.projectId,
          toBookTitle: next.volume.bookTitle,
          toVolume: next.state.volume,
          toSceneId: next.arc.firstUninjured.sceneId,
          message: clampText(
            `${group.name} ends Vol. ${prev.state.volume} injured but appears uninjured at the start of Vol. ${next.state.volume} without a healing or time-skip cue.`,
            MAX_FIELD,
          ),
          evidence: clampText(
            `Vol. ${prev.state.volume} “${prev.arc.lastInjury.sceneTitle}”: ${prev.arc.lastInjury.sentence.trim()} | Vol. ${next.state.volume} “${next.arc.firstUninjured.sceneTitle}”: ${next.arc.firstUninjured.sentence.trim()}`,
            MAX_FIELD,
          ),
          suggestion: clampText(
            `Show ${group.name}'s recovery or add a time-skip cue at the start of Vol. ${next.state.volume}.`,
            MAX_FIELD,
          ),
        });
      }
    }
  }

  progressionEntries.sort((a, b) => {
    if (a.item.volumes.length !== b.item.volumes.length)
      return b.item.volumes.length - a.item.volumes.length;
    if (a.locked !== b.locked) return a.locked ? -1 : 1;
    if (a.item.entityName !== b.item.entityName) return a.item.entityName < b.item.entityName ? -1 : 1;
    return 0;
  });

  timelineIssues.sort((a, b) => {
    if (a.fromVolume !== b.fromVolume) return a.fromVolume - b.fromVolume;
    if (a.toVolume !== b.toVolume) return a.toVolume - b.toVolume;
    if (TIMELINE_ISSUE_RANK[a.kind] !== TIMELINE_ISSUE_RANK[b.kind])
      return TIMELINE_ISSUE_RANK[a.kind] - TIMELINE_ISSUE_RANK[b.kind];
    if (a.entityName !== b.entityName) return a.entityName < b.entityName ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const reportVolumes = volumeSummaries.slice(0, MAX_VOLUMES);
  const reportShared = sharedEntities.slice(0, MAX_SHARED_ENTITIES);
  const reportConflicts = conflicts.slice(0, MAX_CONFLICTS);
  const reportInheritable = inheritable.map((candidate) => candidate.item);
  const reportIssues = crossBookIssues.slice(0, MAX_CROSS_BOOK_ISSUES);
  const reportProgression = progressionEntries.slice(0, MAX_PROGRESSION).map((entry) => entry.item);
  const reportTimelineIssues = timelineIssues.slice(0, MAX_TIMELINE_ISSUES);

  // Say so whenever a limit hid something. The issue scan stops at its cap, so
  // reaching it exactly means later scenes were never compared.
  const truncated =
    volumeSummaries.length > MAX_VOLUMES ||
    sharedEntities.length > MAX_SHARED_ENTITIES ||
    conflicts.length > MAX_CONFLICTS ||
    inheritableSources.length > MAX_INHERITABLE ||
    crossBookIssues.length >= MAX_CROSS_BOOK_ISSUES ||
    progressionTruncated ||
    progressionEntries.length > MAX_PROGRESSION ||
    timelineIssuesTruncated ||
    timelineIssues.length > MAX_TIMELINE_ISSUES;

  const report: SeriesReport = {
    seriesName,
    volumes: reportVolumes,
    sharedEntities: reportShared,
    conflicts: reportConflicts,
    inheritable: reportInheritable,
    crossBookIssues: reportIssues,
    progression: reportProgression,
    timelineIssues: reportTimelineIssues,
    summary: {
      volumeCount: reportVolumes.length,
      totalWords: reportVolumes.reduce((total, volume) => total + volume.wordCount, 0),
      sharedEntityCount: reportShared.length,
      conflictCount: reportConflicts.length,
      inheritableCount: reportInheritable.length,
      crossBookIssueCount: reportIssues.length,
      timelineIssueCount: reportTimelineIssues.length,
      truncated,
    },
  };
  return seriesReport.parse(report);
}
