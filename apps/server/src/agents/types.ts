import type { Diagnostic } from "@bookbind/core";
import { concept } from "@bookbind/core";
import type { Book, Catalog, Model, Run } from "@bookbind/core/protocol";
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
export type Discovery = z.infer<typeof discovery>;
export type Correction = z.infer<typeof correction>;
export type Job = {
  book: Book;
  run: Run;
  task:
    | { skill: "discover"; text: string }
    | {
        skill: "continuity-check";
        diagnostic: Diagnostic;
        sceneId: string;
        baseId: string;
        excerpt: string;
      };
};
export type Instructions = { system: string; data: string; schema: Record<string, unknown> };
export type Progress = (stage: string) => void;
export interface Provider {
  catalog(): Promise<Catalog>;
  generate(
    model: Model,
    job: Job,
    prompt: Instructions,
    signal: AbortSignal,
    progress: Progress,
  ): Promise<unknown>;
}
