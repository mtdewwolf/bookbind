import type { Diagnostic } from "@bookbind/core";
import { concept, entityKinds } from "@bookbind/core";
import type { EntityKind } from "@bookbind/core/orchestration";
import type {
  AcpRegistryEntry,
  AntigravityAuthState,
  Book,
  Catalog,
  DelegatableRole,
  DraftProposalMode,
  Model,
  OrchestrationDepth,
  ProviderConfig,
  Run,
  Scene,
} from "@bookbind/core/protocol";
import { delegatableRoles } from "@bookbind/core/protocol";
import { z } from "zod";

export const discovery = z.strictObject({
  reply: z.string().trim().min(1).max(3000),
  question: z.string().trim().max(500),
  proposals: z.array(concept).max(8),
});
export const specialistDiscovery = z.strictObject({
  reply: z.string().trim().min(1).max(8000),
  question: z.string().trim().max(1000),
  proposals: z.array(concept).max(12),
  concreteOptions: z.array(z.string().trim().min(1).max(800)).max(8),
  risks: z.array(z.string().trim().min(1).max(800)).max(8),
  crossRoleNotes: z.array(z.string().trim().min(1).max(800)).max(10),
});
export const correction = z.strictObject({
  replacement: z.string().trim().min(1).max(200),
  rationale: z.string().trim().min(1).max(1200),
});
export const editorialSuggestion = z.strictObject({
  passage: z.string().trim().min(1).max(300),
  issue: z.string().trim().min(1).max(400),
  suggestion: z.string().trim().min(1).max(600),
});
export const editorialReview = z.strictObject({
  summary: z.string().trim().min(1).max(1600),
  strengths: z.array(z.string().trim().min(1).max(300)).max(4),
  suggestions: z.array(editorialSuggestion).max(6),
  question: z.string().trim().max(400),
});

export const leadEditorPlanOutput = z.strictObject({
  planSummary: z.string().trim().min(1).max(2000),
  assignments: z
    .array(
      z.strictObject({
        role: z.enum(delegatableRoles),
        focus: z.string().trim().min(1).max(1200),
        deliverable: z.string().trim().min(1).max(1200),
        questionsToResolve: z.array(z.string().trim().min(1).max(600)).max(8),
        outOfScope: z.array(z.string().trim().min(1).max(500)).max(8),
      }),
    )
    .min(1)
    .max(8),
});

export const leadEditorCritiqueOutput = z.strictObject({
  tensions: z.array(z.string().trim().min(1).max(1000)).max(12),
  blindSpots: z.array(z.string().trim().min(1).max(1000)).max(12),
  continuityRisks: z.array(z.string().trim().min(1).max(1000)).max(12),
});

export const leadEditorSynthesisOutput = z.strictObject({
  summary: z.string().trim().min(1).max(8000),
  openDecisions: z.array(z.string().trim().min(1).max(600)).max(10),
  conflicts: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(240),
        roles: z.array(z.enum(delegatableRoles)).min(1).max(8),
        summary: z.string().trim().min(1).max(1600),
        options: z.array(z.string().trim().min(1).max(500)).min(1).max(6),
      }),
    )
    .max(10),
});

export const leadEditorDeepSynthesisOutput = z.strictObject({
  tensions: z.array(z.string().trim().min(1).max(1000)).max(12),
  blindSpots: z.array(z.string().trim().min(1).max(1000)).max(12),
  continuityRisks: z.array(z.string().trim().min(1).max(1000)).max(12),
  summary: z.string().trim().min(1).max(8000),
  openDecisions: z.array(z.string().trim().min(1).max(600)).max(10),
  conflicts: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(240),
        roles: z.array(z.enum(delegatableRoles)).min(1).max(8),
        summary: z.string().trim().min(1).max(1600),
        options: z.array(z.string().trim().min(1).max(500)).min(1).max(6),
      }),
    )
    .max(10),
});

export const textPatch = z.strictObject({
  findText: z
    .string()
    .min(1)
    .max(8_000)
    .refine((value) => !value.includes("\r") && !value.includes("\0") && value.trim().length > 0),
  replaceText: z
    .string()
    .max(24_000)
    .refine((value) => !value.includes("\r") && !value.includes("\0")),
});

export const manuscriptPatchOutput = z.strictObject({
  title: z.string().trim().min(1).max(240),
  patches: z.array(textPatch).min(1).max(12),
  rationale: z.string().trim().min(1).max(3200),
  beatSummary: z.string().trim().max(1600),
  suggestedCanonNotes: z.array(z.string().trim().min(1).max(600)).max(10),
});

export const manuscriptDraftOutput = z.strictObject({
  title: z.string().trim().min(1).max(240),
  text: z
    .string()
    .trim()
    .min(1)
    .max(120_000)
    .refine((value) => !value.includes("\r") && !value.includes("\0")),
  rationale: z.string().trim().min(1).max(3200),
  beatSummary: z.string().trim().max(1600),
  suggestedCanonNotes: z.array(z.string().trim().min(1).max(600)).max(10),
});

export const chapterArcScene = z.strictObject({
  title: z.string().trim().min(1).max(240),
  text: z
    .string()
    .trim()
    .min(1)
    .max(60_000)
    .refine((value) => !value.includes("\r") && !value.includes("\0")),
  beatSummary: z.string().trim().min(1).max(1600),
  handoffNote: z.string().trim().max(1200),
});

export const chapterArcOutput = z.strictObject({
  chapterTitle: z.string().trim().min(1).max(240),
  scenes: z.array(chapterArcScene).min(1).max(5),
  rationale: z.string().trim().min(1).max(3200),
  suggestedCanonNotes: z.array(z.string().trim().min(1).max(600)).max(10),
});

export type Discovery = z.infer<typeof discovery>;
export type SpecialistDiscovery = z.infer<typeof specialistDiscovery>;
export type Correction = z.infer<typeof correction>;
export type EditorialReview = z.infer<typeof editorialReview>;
export type LeadEditorPlanOutput = z.infer<typeof leadEditorPlanOutput>;
export type LeadEditorCritiqueOutput = z.infer<typeof leadEditorCritiqueOutput>;
export type LeadEditorSynthesisOutput = z.infer<typeof leadEditorSynthesisOutput>;
export type LeadEditorDeepSynthesisOutput = z.infer<typeof leadEditorDeepSynthesisOutput>;
export type TextPatch = z.infer<typeof textPatch>;
export type ManuscriptPatchOutput = z.infer<typeof manuscriptPatchOutput>;
export type ManuscriptDraftOutput = z.infer<typeof manuscriptDraftOutput>;
export type ChapterArcScene = z.infer<typeof chapterArcScene>;
export type ChapterArcOutput = z.infer<typeof chapterArcOutput>;

export interface SpecialistBriefContext {
  readonly focus: string;
  readonly deliverable: string;
  readonly questionsToResolve: readonly string[];
  readonly ownedKinds: readonly EntityKind[];
  readonly outOfScope: readonly string[];
  readonly targetSceneIds: readonly string[];
  readonly crossModelContext?: boolean;
}

export const specialistBriefContextSchema = z.strictObject({
  focus: z.string().min(1).max(600),
  deliverable: z.string().min(1).max(600),
  questionsToResolve: z.array(z.string().min(1).max(300)).max(5),
  ownedKinds: z.array(z.enum(entityKinds)).max(17),
  outOfScope: z.array(z.string().min(1).max(240)).max(6),
});

export type Job = {
  book: Book;
  scenes?: readonly Scene[];
  run: Run;
  task:
    | { skill: "discover"; text: string; brief?: SpecialistBriefContext }
    | { skill: "story-architect"; text: string; brief?: SpecialistBriefContext }
    | { skill: "worldbuild"; text: string; brief?: SpecialistBriefContext }
    | { skill: "character-forge"; text: string; brief?: SpecialistBriefContext }
    | {
        skill: "reader-simulation";
        text: string;
        brief?: SpecialistBriefContext;
        draftPassage?: { readonly title: string; readonly text: string };
      }
    | {
        skill: "continuity-check";
        diagnostic: Diagnostic;
        sceneId: string;
        baseId: string;
        excerpt: string;
      }
    | {
        skill: "prose-refine";
        sceneId: string;
        baseId: string;
        title: string;
        text: string;
      }
    | {
        skill: "dialogue-review";
        sceneId: string;
        baseId: string;
        title: string;
        text: string;
      }
    | {
        skill: "lead-editor-plan";
        goal: string;
        depth: OrchestrationDepth;
        roles: readonly DelegatableRole[];
        targetSceneIds: readonly string[];
      }
    | {
        skill: "lead-editor-critique";
        goal: string;
        reports: ReadonlyArray<{
          readonly role: DelegatableRole;
          readonly focus: string;
          readonly summary: string;
          readonly proposals: ReadonlyArray<{ readonly kind: string; readonly name: string }>;
          readonly crossRoleNotes: readonly string[];
        }>;
        targetSceneIds: readonly string[];
      }
    | {
        skill: "lead-editor-synthesize";
        goal: string;
        depth: OrchestrationDepth;
        includeCritique?: boolean;
        targetSceneIds?: readonly string[];
        reports: ReadonlyArray<{
          readonly role: DelegatableRole;
          readonly status: string;
          readonly focus: string;
          readonly summary: string;
          readonly crossRoleNotes: readonly string[];
        }>;
        critique?: {
          readonly tensions: readonly string[];
          readonly blindSpots: readonly string[];
          readonly continuityRisks: readonly string[];
        };
        deduplicatedProposals: ReadonlyArray<{
          readonly kind: string;
          readonly name: string;
          readonly roles: readonly DelegatableRole[];
        }>;
        detectedTraitConflicts: ReadonlyArray<{
          readonly name: string;
          readonly factKey: string;
          readonly values: ReadonlyArray<{ readonly role: DelegatableRole; readonly value: string }>;
        }>;
      }
    | {
        skill: "scene-writer";
        mode: DraftProposalMode;
        instruction: string;
        sceneId: string | null;
        baseId: string | null;
        sceneTitle: string | null;
        sceneText: string | null;
        brief?: SpecialistBriefContext;
        teamConstraints?: readonly string[];
      }
    | {
        skill: "chapter-writer";
        mode: DraftProposalMode;
        instruction: string;
        sceneId: string | null;
        baseId: string | null;
        sceneTitle: string | null;
        sceneText: string | null;
        brief?: SpecialistBriefContext;
        teamConstraints?: readonly string[];
      }
    | {
        skill: "scene-reviser";
        mode: DraftProposalMode;
        instruction: string;
        sceneId: string | null;
        baseId: string | null;
        sceneTitle: string | null;
        sceneText: string | null;
        brief?: SpecialistBriefContext;
        teamConstraints?: readonly string[];
        patchMode?: boolean;
        selectedText?: string;
      };
};

export type Instructions = { system: string; data: string; schema: Record<string, unknown> };
export type Progress = (stage: string, preview?: string) => void;
export interface Provider {
  catalog(force?: boolean): Promise<Catalog>;
  generate(
    model: Model,
    job: Job,
    prompt: Instructions,
    signal: AbortSignal,
    progress: Progress,
  ): Promise<unknown>;
  getConfig?(): ProviderConfig;
  setConfig?(config: ProviderConfig): ProviderConfig;
  searchAcpRegistry?(search?: string): Promise<AcpRegistryEntry[]>;
  antigravityAuthStatus?(): AntigravityAuthState;
  antigravityAuthStart?(): Promise<AntigravityAuthState>;
  antigravityAuthSubmit?(code: string): Promise<AntigravityAuthState>;
  antigravityAuthCancel?(): AntigravityAuthState;
  antigravityAuthLogout?(): AntigravityAuthState;
}
