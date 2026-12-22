import { expect, test } from "bun:test";
import { concept, manuscript } from "./index";

test("formatting is bounded by the author's text, with independent marks", () => {
  const bold = { type: "bold" as const, from: 0, to: 3 };
  const doc = { text: "Ink", marks: [bold, { ...bold, type: "italic" as const }] };
  expect(manuscript.parse(doc)).toEqual(doc);
  expect(manuscript.safeParse({ ...doc, marks: [bold, bold] }).success).toBe(false);
  expect(manuscript.safeParse({ ...doc, text: "In" }).success).toBe(false);
});
test("agent output cannot smuggle approval into a concept", () => {
  const entry = {
    kind: "character" as const,
    name: "Vale",
    description: "A pilot",
    facts: [],
    quote: "Vale",
  };
  expect(concept.parse(entry)).toEqual(entry);
  expect(concept.safeParse({ ...entry, status: "locked" }).success).toBe(false);
});
