import { expect, test } from "bun:test";
import { extract } from "./providers";
import { discovery } from "./types";

test("offline capture preserves source wording and separates named characters", () => {
  const note = "Mira has green eyes and black hair. Sol is 19 years old. Sol's eyes are brown.";
  const result = discovery.parse(extract(note));
  expect(result.proposals.map((x) => x.name)).toEqual(["Mira", "Sol"]);
  expect(result.proposals[0]?.facts).toContainEqual({ key: "eyes", value: "green" });
  expect(result.proposals[0]?.facts).toContainEqual({ key: "hair", value: "black" });
  expect(result.proposals[1]?.facts).toContainEqual({ key: "age", value: "19" });
  for (const proposal of result.proposals) expect(note).toContain(proposal.quote);
});
test("ambiguous input prompts a question instead of invented character facts", () => {
  expect(extract("Everything is disappearing. What remains?").proposals).toEqual([]);
  expect(extract("Mira has no green eyes.").proposals).toEqual([]);
});
