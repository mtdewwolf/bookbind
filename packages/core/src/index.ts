import { z } from "zod";

export const formats = [
  "Picture book",
  "Early reader",
  "Middle grade",
  "Young adult",
  "Novel",
  "Short story",
  "Graphic novel",
  "Comic",
  "Light novel",
  "Nonfiction",
  "Anthology",
  "Book series",
  "Shared universe",
  "Interactive fiction",
  "Poetry",
] as const;
export const entityKinds = [
  "character",
  "location",
  "relationship",
  "organization",
  "object",
  "species",
  "technology",
  "magic",
  "language",
  "event",
  "knowledge",
  "state",
  "plot",
  "rule",
  "theme",
  "decision",
  "conflict",
] as const;
export const statuses = ["idea", "proposed", "approved", "locked", "disputed", "deprecated"] as const;
export const id = z.uuid();
export const title = z.string().trim().min(1).max(140);
export const trackedFactKeys = [
  "eyes",
  "hair",
  "age",
  "location",
  "possession",
  "injury",
  "knowledge",
] as const;
export const factKeys = [...trackedFactKeys, "detail"] as const;
export const fact = z.strictObject({
  key: z.enum(factKeys),
  value: z.string().trim().min(1).max(200),
});
export const concept = z.strictObject({
  kind: z.enum(entityKinds),
  name: title,
  description: z.string().trim().min(1).max(1200),
  facts: z.array(fact).max(12),
  quote: z.string().max(500),
});
export const canon = concept.extend({
  id,
  version: z.int().positive(),
  status: z.enum(statuses),
  sourceId: id.nullable(),
  createdAt: z.number(),
  origin: z.enum(["author", "agent"]),
  // A portable citation, never a live link that can alter another book.
  inheritedFrom: z
    .strictObject({
      projectId: id,
      title,
      volume: z.int().positive().max(999).nullable(),
      entityId: id,
      version: z.int().positive(),
      status: z.enum(["approved", "locked"]),
      origin: z.enum(["author", "agent"]),
    })
    .optional(),
});
export const manuscript = z
  .strictObject({
    text: z
      .string()
      .max(200000)
      .refine((text) => !text.includes("\r") && !text.includes("\0")),
    marks: z
      .array(
        z.strictObject({
          type: z.enum(["bold", "italic"]),
          from: z.int().nonnegative(),
          to: z.int().positive(),
        }),
      )
      .max(5000),
  })
  .superRefine(({ text, marks }, ctx) => {
    const ends = { bold: 0, italic: 0 };
    for (const mark of marks) {
      if (mark.from < ends[mark.type] || mark.to <= mark.from || mark.to > text.length) {
        ctx.addIssue({ code: "custom", message: "Invalid manuscript formatting range" });
        break;
      }
      ends[mark.type] = mark.to;
    }
  });
export type Manuscript = z.infer<typeof manuscript>;
export type Concept = z.infer<typeof concept>;
export type Canon = z.infer<typeof canon>;
export type Format = (typeof formats)[number];
export type Fact = z.infer<typeof fact>;
export const diagnostic = z.strictObject({
  entityId: id,
  version: z.int().positive(),
  key: z.enum(trackedFactKeys),
  from: z.int().nonnegative(),
  to: z.int().positive(),
  actual: z.string().min(1).max(200),
  expected: z.string().min(1).max(200),
  evidence: z.string().max(200000),
  message: z.string().max(1500),
  resolution: z.string().max(1500),
  severity: z.enum(["warning", "error"]),
  confidence: z.number().min(0).max(1),
});
export type Diagnostic = z.infer<typeof diagnostic>;

export function currentCanon(history: readonly Canon[]): Canon[] {
  const versions = new Map<string, Canon>();
  for (const item of history) {
    if ((versions.get(item.id)?.version ?? 0) < item.version) versions.set(item.id, item);
  }
  return Array.from(versions.values());
}

export function established(entry: Canon) {
  return entry.status === "approved" || entry.status === "locked";
}

export function wordCount(text: string) {
  return text.match(/\S+/gu)?.length ?? 0;
}
