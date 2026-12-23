import type { Diagnostic } from "@bookbind/core";
import { concept } from "@bookbind/core";
import type {
  AcpRegistryEntry,
  AntigravityAuthState,
  Book,
  Catalog,
  Model,
  ProviderConfig,
  Run,
} from "@bookbind/core/protocol";
import { z } from "zod";

export const discovery = z.strictObject({
  reply: z.string().trim().min(1).max(3000),
  question: z.string().trim().max(500),
  proposals: z.array(concept).max(8),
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
export type Discovery = z.infer<typeof discovery>;
export type Correction = z.infer<typeof correction>;
export type EditorialReview = z.infer<typeof editorialReview>;
export type Job = {
  book: Book;
  run: Run;
  task:
    | { skill: "discover"; text: string }
    | { skill: "story-architect"; text: string }
    | { skill: "worldbuild"; text: string }
    | { skill: "character-forge"; text: string }
    | { skill: "reader-simulation"; text: string }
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
      };
};
export type Instructions = { system: string; data: string; schema: Record<string, unknown> };
export type Progress = (stage: string) => void;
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
