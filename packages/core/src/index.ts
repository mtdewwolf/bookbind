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
export const fact = z.strictObject({
  key: z.enum(["eyes", "hair", "age", "detail"]),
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
export type Diagnostic = {
  entityId: string;
  version: number;
  key: "eyes" | "hair" | "age";
  from: number;
  to: number;
  actual: string;
  expected: string;
  evidence: string;
  message: string;
  resolution: string;
  severity: "warning" | "error";
  confidence: number;
};
