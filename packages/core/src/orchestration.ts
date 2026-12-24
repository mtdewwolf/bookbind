import { z } from "zod";
import {
  type Canon,
  type Concept,
  concept,
  currentCanon,
  diagnostic,
  entityKinds,
  established,
  type Fact,
  id,
  manuscript,
  title,
} from "./index";

const timestamp = z.int().min(0).max(8.64e15);
const modelId = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[a-z0-9._:/-]+$/i);

export const creativeSkills = [
  "discover",
  "story-architect",
  "worldbuild",
  "character-forge",
  "reader-simulation",
] as const;
export type CreativeSkill = (typeof creativeSkills)[number];

export const writingSkills = ["scene-writer", "chapter-writer", "scene-reviser"] as const;
export type WritingSkill = (typeof writingSkills)[number];

export const coordinatorSkills = [
  "lead-editor-plan",
  "lead-editor-critique",
  "lead-editor-synthesize",
] as const;
export type CoordinatorSkill = (typeof coordinatorSkills)[number];

export const editorialSkills = ["continuity-check", "prose-refine", "dialogue-review"] as const;
export type EditorialSkill = (typeof editorialSkills)[number];

export const delegatableRoles = [...creativeSkills, ...writingSkills] as const;
export type DelegatableRole = (typeof delegatableRoles)[number];

export const allSkills = [...delegatableRoles, ...editorialSkills, ...coordinatorSkills] as const;
export type SkillId = (typeof allSkills)[number];

export type EntityKind = (typeof entityKinds)[number];

/**
 * Hard per-role canon write ownership.
 *
 * The three specialist domains partition all 17 entityKinds disjointly so parallel
 * team runs cannot propose duplicate canon entries across roles.
 */
export const ROLE_OWNED_CANON_KINDS: Readonly<Record<DelegatableRole, readonly EntityKind[]>> =
  Object.freeze({
    discover: Object.freeze([...entityKinds]),
    "story-architect": Object.freeze(["plot", "event", "conflict", "theme", "decision"] as const),
    worldbuild: Object.freeze([
      "location",
      "rule",
      "organization",
      "object",
      "magic",
      "technology",
      "species",
      "language",
    ] as const),
    "character-forge": Object.freeze(["character", "relationship", "state", "knowledge"] as const),
    "reader-simulation": Object.freeze([] as const),
    "scene-writer": Object.freeze([] as const),
    "chapter-writer": Object.freeze([] as const),
    "scene-reviser": Object.freeze([] as const),
  });

export function isCreativeRole(role: string): role is CreativeSkill {
  return (creativeSkills as readonly string[]).includes(role);
}

export function isWritingRole(role: string): role is WritingSkill {
  return (writingSkills as readonly string[]).includes(role);
}

export function isCoordinatorSkill(skill: string): skill is CoordinatorSkill {
  return (coordinatorSkills as readonly string[]).includes(skill);
}

/**
 * Assigns each role to a dependency wave so writers receive Wave 1 specialist
 * constraints before drafting prose, and Beta Reader evaluates the freshly
 * drafted prose (still strictly spoiler-isolated) when a writer is on the team.
 */
export function orchestrationWaveForRole(
  role: DelegatableRole,
  teamRoles: readonly DelegatableRole[],
): 1 | 2 | 3 {
  const hasAdvisory = teamRoles.some(
    (item) =>
      item === "story-architect" ||
      item === "worldbuild" ||
      item === "character-forge" ||
      item === "discover",
  );
  const hasWriter = teamRoles.some((item) => isWritingRole(item));
  if (isWritingRole(role)) return hasAdvisory ? 2 : 1;
  if (role === "reader-simulation") return hasWriter ? 3 : 1;
  return 1;
}

/**
 * Returns the disjoint set of canon entity kinds a role is permitted to propose
 * within a given team roster. When `discover` runs alongside specialists, it yields
 * any kinds owned by those specialists so ownership remains strictly non-overlapping.
 */
export function ownedCanonKindsFor(
  role: DelegatableRole,
  teamRoles: readonly DelegatableRole[],
): EntityKind[] {
  if (role !== "discover") return [...ROLE_OWNED_CANON_KINDS[role]];
  const claimed = new Set<EntityKind>();
  for (const peer of teamRoles) {
    if (peer === "discover") continue;
    for (const kind of ROLE_OWNED_CANON_KINDS[peer]) claimed.add(kind);
  }
  return entityKinds.filter((kind) => !claimed.has(kind));
}

export const orchestrationDepth = z.enum(["quick", "deep"]);
export type OrchestrationDepth = z.infer<typeof orchestrationDepth>;

export const writingMode = z.enum(["propose", "direct-commit"]);
export type WritingMode = z.infer<typeof writingMode>;

export const taskDeliveryState = z.enum(["pending", "claimed", "delivered", "disposed"]);
export type TaskDeliveryState = z.infer<typeof taskDeliveryState>;

export const taskStatus = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type TaskStatus = z.infer<typeof taskStatus>;

export const stagedCanonCandidateSchema = z.strictObject({
  role: z.enum(delegatableRoles),
  sourceId: id,
  concept,
});
export type StagedCanonCandidate = z.infer<typeof stagedCanonCandidateSchema>;

export const taskBrief = z.strictObject({
  taskId: id,
  role: z.enum(delegatableRoles),
  modelId,
  childThreadId: id,
  runId: id.nullable(),
  focus: z.string().trim().min(1).max(600),
  deliverable: z.string().trim().min(1).max(600),
  questionsToResolve: z.array(z.string().trim().min(1).max(300)).max(5),
  ownedKinds: z.array(z.enum(entityKinds)).max(17),
  outOfScope: z.array(z.string().trim().min(1).max(240)).max(6),
  targetSceneIds: z.array(id).max(8),
  status: taskStatus,
  deliveryState: taskDeliveryState,
  summary: z.string().max(1600).nullable(),
  crossRoleNotes: z.array(z.string().trim().min(1).max(400)).max(8),
  stagedProposals: z.array(stagedCanonCandidateSchema).max(8).optional(),
  wave: z.int().min(1).max(3).optional(),
  durationMs: z.int().nonnegative().max(3_600_000).optional(),
  fallbackFromModelId: modelId.optional(),
  error: z.string().max(500).nullable(),
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
});
export type TaskBrief = z.infer<typeof taskBrief>;

export const orchestrationConflict = z.strictObject({
  id,
  title: z.string().trim().min(1).max(160),
  roles: z.array(z.enum(delegatableRoles)).min(1).max(8),
  summary: z.string().trim().min(1).max(800),
  options: z.array(z.string().trim().min(1).max(300)).min(1).max(4),
  resolvedOption: z.string().trim().min(1).max(300).nullable().optional(),
});
export type OrchestrationConflict = z.infer<typeof orchestrationConflict>;

export const orchestrationCritique = z.strictObject({
  runId: id.nullable(),
  status: z.enum(["pending", "running", "completed", "failed", "cancelled", "interrupted", "skipped"]),
  tensions: z.array(z.string().trim().min(1).max(400)).max(8),
  blindSpots: z.array(z.string().trim().min(1).max(400)).max(8),
  continuityRisks: z.array(z.string().trim().min(1).max(400)).max(8),
  error: z.string().max(500).nullable(),
  finishedAt: timestamp.nullable(),
});
export type OrchestrationCritique = z.infer<typeof orchestrationCritique>;

export const orchestrationSynthesis = z.strictObject({
  runId: id.nullable(),
  messageId: id.nullable(),
  status: z.enum(["pending", "running", "completed", "failed", "cancelled", "interrupted"]),
  summary: z.string().max(4000).nullable(),
  deduplicatedCount: z.int().nonnegative(),
  proposalIds: z.array(id).max(64),
  conflicts: z.array(orchestrationConflict).max(8),
  openDecisions: z.array(z.string().trim().min(1).max(300)).max(6),
  error: z.string().max(500).nullable(),
  finishedAt: timestamp.nullable(),
});
export type OrchestrationSynthesis = z.infer<typeof orchestrationSynthesis>;

export const orchestrationBatchStatus = z.enum([
  "planning",
  "awaiting-approval",
  "executing",
  "critiquing",
  "synthesizing",
  "completed",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OrchestrationBatchStatus = z.infer<typeof orchestrationBatchStatus>;

export const orchestrationBatch = z.strictObject({
  id,
  parentThreadId: id,
  forkAt: z.int().nonnegative(),
  goal: z.string().trim().min(1).max(32000),
  depth: orchestrationDepth,
  writingMode,
  coordinatorModelId: modelId,
  fallbackModelId: modelId.nullable().optional(),
  requirePlanApproval: z.boolean().optional(),
  planRunId: id.nullable(),
  planSummary: z.string().max(1200).nullable(),
  planError: z.string().max(500).nullable().optional(),
  status: orchestrationBatchStatus,
  tasks: z.array(taskBrief).min(1).max(8),
  critique: orchestrationCritique.optional(),
  synthesis: orchestrationSynthesis.optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export type OrchestrationBatch = z.infer<typeof orchestrationBatch>;

export const revisionProvenance = z.strictObject({
  origin: z.enum(["author", "agent"]),
  runId: id.optional(),
  batchId: id.optional(),
  proposalId: id.optional(),
  skill: z.enum(allSkills).optional(),
  modelId: modelId.optional(),
  summary: z.string().max(400).optional(),
});
export type RevisionProvenance = z.infer<typeof revisionProvenance>;

export const draftProposalMode = z.enum(["create-scene", "revise-scene", "expand-scene"]);
export type DraftProposalMode = z.infer<typeof draftProposalMode>;

export const draftProposal = z.strictObject({
  id,
  batchId: id.nullable(),
  runId: id,
  threadId: id,
  skill: z.enum(writingSkills),
  modelId,
  mode: draftProposalMode,
  sceneId: id.nullable(),
  baseRevisionId: id.nullable(),
  proposedTitle: title,
  proposedDoc: manuscript,
  rationale: z.string().trim().min(1).max(1600),
  beatSummary: z.string().trim().max(800),
  continuityWarnings: z.array(diagnostic).max(24),
  status: z.enum(["pending", "accepted", "forked", "rejected", "outdated"]),
  createdAt: timestamp,
  decidedAt: timestamp.nullable(),
  appliedSceneId: id.nullable(),
  appliedRevisionId: id.nullable(),
  sequenceOrder: z.int().positive().max(12).optional(),
  chapterGroupId: id.optional(),
});
export type DraftProposal = z.infer<typeof draftProposal>;

export function normalizeCanonKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

export interface DeduplicatedCanonProposal {
  readonly concept: Concept;
  readonly sourceId: string;
  readonly roles: DelegatableRole[];
}

export interface CanonDeduplicationResult {
  readonly unique: DeduplicatedCanonProposal[];
  readonly duplicateCount: number;
  readonly conflicts: Array<{
    readonly kind: EntityKind;
    readonly name: string;
    readonly factKey: Fact["key"];
    readonly values: Array<{ readonly role: DelegatableRole; readonly value: string }>;
  }>;
}

function sameFact(a: Fact, b: Fact): boolean {
  return a.key === b.key && normalizeCanonKey(a.value) === normalizeCanonKey(b.value);
}

/**
 * Deterministically deduplicates canon candidates across parallel specialist roles
 * and against both established (approved/locked) and already-proposed canon.
 * Conflicting values for tracked traits — whether between sibling roles or against
 * existing canon — are surfaced explicitly rather than silently creating duplicates.
 */
export function deduplicateCanonProposals(
  candidates: readonly StagedCanonCandidate[],
  canonHistory: readonly Canon[],
): CanonDeduplicationResult {
  const activeExisting = new Map<string, Canon>();
  for (const entry of currentCanon(canonHistory)) {
    if (!established(entry) && entry.status !== "proposed") continue;
    const key = `${entry.kind}:${normalizeCanonKey(entry.name)}`;
    const prev = activeExisting.get(key);
    // Prefer established entries over proposed when both exist for the same key.
    if (!prev || (!established(prev) && established(entry))) {
      activeExisting.set(key, entry);
    }
  }

  const byKey = new Map<
    string,
    {
      concept: Concept;
      sourceId: string;
      roles: DelegatableRole[];
      factsByKey: Map<string, Array<{ role: DelegatableRole; value: string }>>;
    }
  >();
  const existingConflicts = new Map<
    string,
    {
      kind: EntityKind;
      name: string;
      factKey: Fact["key"];
      values: Array<{ role: DelegatableRole; value: string }>;
    }
  >();
  let duplicateCount = 0;

  for (const item of candidates) {
    const key = `${item.concept.kind}:${normalizeCanonKey(item.concept.name)}`;
    const existingCanon = activeExisting.get(key);
    if (existingCanon) {
      duplicateCount++;
      // Surface tracked-trait disagreements against existing approved/locked/proposed canon
      // instead of silently creating a duplicate entity under a brand-new ID.
      for (const f of item.concept.facts) {
        if (f.key === "detail") continue;
        const currentFact = existingCanon.facts.find((ef) => ef.key === f.key);
        if (currentFact && !sameFact(currentFact, f)) {
          const conflictKey = `${key}:${f.key}`;
          const rec = existingConflicts.get(conflictKey) ?? {
            kind: item.concept.kind,
            name: existingCanon.name,
            factKey: f.key,
            values: [
              {
                role: "discover" as DelegatableRole,
                value: `${currentFact.value} (existing ${existingCanon.status})`,
              },
            ],
          };
          if (!rec.values.some((v) => normalizeCanonKey(v.value) === normalizeCanonKey(f.value))) {
            rec.values.push({ role: item.role, value: f.value });
          }
          existingConflicts.set(conflictKey, rec);
        }
      }
      continue;
    }

    const merged = byKey.get(key);
    if (!merged) {
      const factsByKey = new Map<string, Array<{ role: DelegatableRole; value: string }>>();
      for (const f of item.concept.facts) {
        if (f.key === "detail") continue;
        factsByKey.set(f.key, [{ role: item.role, value: f.value }]);
      }
      byKey.set(key, {
        concept: {
          ...item.concept,
          facts: item.concept.facts.map((f) => ({ ...f })),
        },
        sourceId: item.sourceId,
        roles: [item.role],
        factsByKey,
      });
      continue;
    }

    duplicateCount++;
    if (!merged.roles.includes(item.role)) merged.roles.push(item.role);
    if (item.concept.description.length > merged.concept.description.length) {
      merged.concept.description = item.concept.description;
    }
    if (!merged.concept.quote && item.concept.quote) {
      merged.concept.quote = item.concept.quote;
    }
    for (const f of item.concept.facts) {
      if (f.key !== "detail") {
        const list = merged.factsByKey.get(f.key) ?? [];
        if (!list.some((entry) => normalizeCanonKey(entry.value) === normalizeCanonKey(f.value))) {
          list.push({ role: item.role, value: f.value });
        }
        merged.factsByKey.set(f.key, list);
      }
      if (
        merged.concept.facts.length < 12 &&
        !merged.concept.facts.some((current) => sameFact(current, f))
      ) {
        merged.concept.facts.push({ ...f });
      }
    }
  }

  const conflicts: CanonDeduplicationResult["conflicts"] = [...existingConflicts.values()];
  const unique: DeduplicatedCanonProposal[] = [];

  for (const entry of byKey.values()) {
    for (const [factKey, values] of entry.factsByKey.entries()) {
      if (values.length > 1) {
        conflicts.push({
          kind: entry.concept.kind,
          name: entry.concept.name,
          factKey: factKey as Fact["key"],
          values,
        });
      }
    }
    unique.push({
      concept: entry.concept,
      sourceId: entry.sourceId,
      roles: entry.roles,
    });
  }

  return { unique, duplicateCount, conflicts };
}

/**
 * Delegated child threads live inside their parent batch card and lineage map
 * instead of cluttering the primary thread dropdown.
 */
export function isListedThread(thread: { readonly delegated?: unknown }): boolean {
  return thread.delegated === undefined;
}
