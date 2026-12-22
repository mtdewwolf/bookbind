import { expect, test } from "bun:test";
import { applyReplacement, diagnose, matchExceptions } from "./compiler";
import type { Canon, Diagnostic, Manuscript } from "./index";

function canon(name: string, status: Canon["status"], facts: Canon["facts"]): Canon {
  return {
    id: crypto.randomUUID(),
    version: 1,
    status,
    sourceId: null,
    createdAt: 0,
    origin: "author",
    kind: "character",
    name,
    description: "A character.",
    facts,
    quote: name,
  };
}

const mira = (facts: Canon["facts"], status: Canon["status"] = "approved") =>
  canon("Mira", status, facts);

function diagnosticsFor(text: string, entities: Canon[]): Diagnostic[] {
  return diagnose(text, entities);
}

// ---------------------------------------------------------------------------
// Required example shapes
// ---------------------------------------------------------------------------

test("detects 'Mira's eyes were green.' against blue canon", () => {
  const ds = diagnosticsFor("Mira’s eyes were green.", [mira([{ key: "eyes", value: "blue" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.key).toBe("eyes");
  expect(d.actual).toBe("green");
  expect(d.expected).toBe("blue");
  expect("Mira’s eyes were green.".slice(d.from, d.to)).toBe("green");
});

test("detects 'Mira had blue eyes.' against green canon", () => {
  const ds = diagnosticsFor("Mira had blue eyes.", [mira([{ key: "eyes", value: "green" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("blue");
  expect(d.expected).toBe("green");
  expect("Mira had blue eyes.".slice(d.from, d.to)).toBe("blue");
});

test("detects 'Mira shook her red hair.' against brown canon", () => {
  const ds = diagnosticsFor("Mira shook her red hair.", [mira([{ key: "hair", value: "brown" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("red");
  expect(d.expected).toBe("brown");
  expect("Mira shook her red hair.".slice(d.from, d.to)).toBe("red");
});

test("detects 'Mira was 17 years old.' against 16 canon", () => {
  const ds = diagnosticsFor("Mira was 17 years old.", [mira([{ key: "age", value: "16" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("17");
  expect(d.expected).toBe("16");
  expect("Mira was 17 years old.".slice(d.from, d.to)).toBe("17");
});

// ---------------------------------------------------------------------------
// Straight quotes
// ---------------------------------------------------------------------------

test("handles straight apostrophes identically to curly ones", () => {
  const curly = diagnosticsFor("Mira’s eyes were green.", [mira([{ key: "eyes", value: "blue" }])]);
  const straight = diagnosticsFor("Mira's eyes were green.", [mira([{ key: "eyes", value: "blue" }])]);
  expect(straight).toHaveLength(1);
  expect((straight[0] as Diagnostic).actual).toBe("green");
  expect((straight[0] as Diagnostic).from).toBe((curly[0] as Diagnostic).from);
  expect((straight[0] as Diagnostic).to).toBe((curly[0] as Diagnostic).to);
});

// ---------------------------------------------------------------------------
// Intentionally correct cases produce no diagnostics
// ---------------------------------------------------------------------------

test("matching eyes produce no diagnostic", () => {
  expect(diagnosticsFor("Mira had blue eyes.", [mira([{ key: "eyes", value: "blue" }])])).toEqual([]);
  expect(diagnosticsFor("Mira’s eyes were green.", [mira([{ key: "eyes", value: "green" }])])).toEqual(
    [],
  );
});

test("matching hair produces no diagnostic", () => {
  expect(diagnosticsFor("Mira shook her red hair.", [mira([{ key: "hair", value: "red" }])])).toEqual(
    [],
  );
});

test("matching age produces no diagnostic", () => {
  expect(diagnosticsFor("Mira was 17 years old.", [mira([{ key: "age", value: "17" }])])).toEqual([]);
});

test("shades of the same hue are not contradictions", () => {
  expect(diagnosticsFor("Mira had dark brown eyes.", [mira([{ key: "eyes", value: "brown" }])])).toEqual(
    [],
  );
  expect(diagnosticsFor("Mira had emerald eyes.", [mira([{ key: "eyes", value: "green" }])])).toEqual(
    [],
  );
});

// ---------------------------------------------------------------------------
// Only APPROVED/LOCKED facts are considered
// ---------------------------------------------------------------------------

test("ignores non-approved and non-locked canon", () => {
  for (const status of ["idea", "proposed", "disputed", "deprecated"] as const) {
    expect(
      diagnosticsFor("Mira had blue eyes.", [mira([{ key: "eyes", value: "green" }], status)]),
    ).toEqual([]);
  }
});

test("ignores fact keys other than eyes/hair/age", () => {
  expect(diagnosticsFor("Mira had blue eyes.", [mira([{ key: "detail", value: "green" }])])).toEqual([]);
});

// ---------------------------------------------------------------------------
// Conservative behaviour
// ---------------------------------------------------------------------------

test("does not match a name that is a substring of a longer word", () => {
  expect(diagnosticsFor("Miranda had blue eyes.", [mira([{ key: "eyes", value: "green" }])])).toEqual(
    [],
  );
  expect(diagnosticsFor("Samira had blue eyes.", [mira([{ key: "eyes", value: "green" }])])).toEqual([]);
  expect(diagnosticsFor("A mira had blue eyes.", [mira([{ key: "eyes", value: "green" }])])).toEqual([]);
});

test("requires the full multiword name", () => {
  const smith = canon("John Smith", "approved", [{ key: "eyes", value: "green" }]);
  expect(diagnosticsFor("John Smith had blue eyes.", [smith])).toHaveLength(1);
  expect(diagnosticsFor("John had blue eyes.", [smith])).toEqual([]);
  expect(diagnosticsFor("Smith had blue eyes.", [smith])).toEqual([]);
});

test("handles names containing regex metacharacters", () => {
  const robot = canon("C-3PO", "approved", [{ key: "eyes", value: "green" }]);
  expect(diagnosticsFor("C-3PO had blue eyes.", [robot])).toHaveLength(1);
  const cpp = canon("C++", "approved", [{ key: "eyes", value: "green" }]);
  expect(diagnosticsFor("C++ had blue eyes.", [cpp])).toHaveLength(1);
});

test("skips negated assertions", () => {
  expect(
    diagnosticsFor("Mira’s eyes were not green.", [mira([{ key: "eyes", value: "green" }])]),
  ).toEqual([]);
  expect(
    diagnosticsFor("Mira didn’t shake her red hair.", [mira([{ key: "hair", value: "brown" }])]),
  ).toEqual([]);
});

test("skips assertions inside quoted dialogue", () => {
  expect(
    diagnosticsFor('Ana said, "Mira has blue eyes."', [mira([{ key: "eyes", value: "green" }])]),
  ).toEqual([]);
});

test("skips reported speech attributed to another speaker", () => {
  expect(
    diagnosticsFor("Ana said Mira had blue eyes.", [mira([{ key: "eyes", value: "green" }])]),
  ).toEqual([]);
  expect(
    diagnosticsFor("Mira had blue eyes, Ana said.", [mira([{ key: "eyes", value: "green" }])]),
  ).toEqual([]);
});

test("skips colour words that are not actually colours", () => {
  expect(diagnosticsFor("Mira had sparkling eyes.", [mira([{ key: "eyes", value: "blue" }])])).toEqual(
    [],
  );
  expect(
    diagnosticsFor("Mira had beautiful blue eyes.", [mira([{ key: "eyes", value: "green" }])]),
  ).toEqual([]);
});

test("skips non-numeric or unknown canon values rather than guessing", () => {
  expect(diagnosticsFor("Mira was 17 years old.", [mira([{ key: "age", value: "seventeen" }])])).toEqual(
    [],
  );
  expect(diagnosticsFor("Mira had blue eyes.", [mira([{ key: "eyes", value: "sea-green" }])])).toEqual(
    [],
  );
});

test("returns diagnostics in reading order", () => {
  const text = "Mira had blue eyes. Later, Mira shook her red hair.";
  const ds = diagnosticsFor(text, [
    mira([
      { key: "eyes", value: "green" },
      { key: "hair", value: "brown" },
    ]),
  ]);
  expect(ds).toHaveLength(2);
  const first = ds[0] as Diagnostic;
  const second = ds[1] as Diagnostic;
  expect(first.from).toBeLessThan(second.from);
  expect(ds.map((d) => d.key)).toEqual(["eyes", "hair"]);
});

test("severity and confidence are well-formed", () => {
  const approved = diagnosticsFor("Mira had blue eyes.", [
    mira([{ key: "eyes", value: "green" }]),
  ])[0] as Diagnostic;
  const locked = diagnosticsFor("Mira had blue eyes.", [
    mira([{ key: "eyes", value: "green" }], "locked"),
  ])[0] as Diagnostic;
  expect(approved.severity).toBe("warning");
  expect(locked.severity).toBe("error");
  for (const d of [approved, locked]) {
    expect(d.confidence).toBeGreaterThan(0);
    expect(d.confidence).toBeLessThanOrEqual(1);
    expect(Number.isFinite(d.confidence)).toBe(true);
    expect(d.entityId.length).toBeGreaterThan(0);
    expect(d.evidence.length).toBeGreaterThan(0);
    expect(d.resolution.length).toBeGreaterThan(0);
  }
});

// ---------------------------------------------------------------------------
// applyReplacement
// ---------------------------------------------------------------------------

function doc(text: string, marks: Manuscript["marks"] = []): Manuscript {
  return { text, marks };
}

test("replaces the actual token with the replacement text", () => {
  const text = "Mira had blue eyes.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "green").text).toBe("Mira had green eyes.");
});

test("preserves formatting marks before, within and after the edit", () => {
  const text = "Mira had blue eyes and red hair.";
  // bold over "blue", italic before it, bold after it.
  const marks: Manuscript["marks"] = [
    { type: "italic", from: 0, to: 4 }, // "Mira"
    { type: "bold", from: 9, to: 13 }, // "blue"
    { type: "bold", from: 18, to: 23 }, // "red h"? keep simple
  ];
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic;
  const result = applyReplacement(doc(text, marks), d, "green");
  expect(result.text).toBe("Mira had green eyes and red hair.");
  // "blue" -> "green" grows by 1; the bold mark over the token now spans "green".
  expect(result.marks).toEqual([
    { type: "italic", from: 0, to: 4 },
    { type: "bold", from: 9, to: 14 },
    { type: "bold", from: 19, to: 24 },
  ]);
});

test("preserves unrelated content and offsets when shortening", () => {
  const text = "Mira was 17 years old and lived alone.";
  const d = diagnosticsFor(text, [mira([{ key: "age", value: "16" }])])[0] as Diagnostic;
  const result = applyReplacement(doc(text), d, "16");
  expect(result.text).toBe("Mira was 16 years old and lived alone.");
});

test("returns the document unchanged when the diagnostic is stale", () => {
  const text = "Mira had blue eyes.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic;
  const staleDoc = doc("Mira had brown eyes."); // text changed since diagnosis
  expect(applyReplacement(staleDoc, d, "green")).toBe(staleDoc);
});

test("returns the document unchanged for an out-of-range diagnostic", () => {
  const text = "Mira had blue eyes.";
  const bad = {
    ...(diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic),
    to: 999,
  };
  expect(applyReplacement(doc(text), bad, "green")).toEqual(doc(text));
});

test("supports an empty replacement (deleting the token)", () => {
  const text = "Mira had blue eyes.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "").text).toBe("Mira had  eyes.");
});

test("offsets are UTF-16 absolute across surrogate pairs", () => {
  const text = "🌟 Mira had blue eyes.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "green" }])])[0] as Diagnostic;
  expect(text.slice(d.from, d.to)).toBe("blue");
  expect(d.from).toBe("🌟 Mira had ".length);
});

// ---------------------------------------------------------------------------
// Additional pattern shapes and Unicode names
// ---------------------------------------------------------------------------

test("detects 'Mira's hair was red.'", () => {
  const ds = diagnosticsFor("Mira’s hair was red.", [mira([{ key: "hair", value: "brown" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("red");
});

test("detects 'Mira's blue eyes' (attributive)", () => {
  const ds = diagnosticsFor("Mira’s blue eyes searched the room.", [
    mira([{ key: "eyes", value: "green" }]),
  ]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("blue");
});

test("handles a multiword name with a possessive", () => {
  const smith = canon("John Smith", "approved", [{ key: "eyes", value: "green" }]);
  const ds = diagnosticsFor("John Smith's eyes were blue.", [smith]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("blue");
});

test("matches accented names without matching their extensions", () => {
  const jose = canon("José", "approved", [{ key: "eyes", value: "green" }]);
  expect(diagnosticsFor("José had blue eyes.", [jose])).toHaveLength(1);
  expect(diagnosticsFor("Joséphine had blue eyes.", [jose])).toEqual([]);
});

// ---------------------------------------------------------------------------
// Clear statements embedded in prose
// ---------------------------------------------------------------------------

test("detects an embedded eye colour statement in prose", () => {
  const text = "Mira’s eyes were green in the light.";
  const ds = diagnosticsFor(text, [mira([{ key: "eyes", value: "blue" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("green");
  expect(d.from).toBe(text.indexOf("green"));
  expect(text.slice(d.from, d.to)).toBe("green");
});

test("detects an embedded hair colour statement in prose", () => {
  const text = "Mira’s hair was red as she entered.";
  const ds = diagnosticsFor(text, [mira([{ key: "hair", value: "brown" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("red");
  expect(text.slice(d.from, d.to)).toBe("red");
});

test("preserves shade modifiers embedded in prose", () => {
  expect(
    diagnosticsFor("Mira had dark green eyes in the dim room.", [
      mira([{ key: "eyes", value: "green" }]),
    ]),
  ).toEqual([]);
  const ds = diagnosticsFor("Mira had dark green eyes in the dim room.", [
    mira([{ key: "eyes", value: "blue" }]),
  ]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("dark green");
});

test("replaces only the wrong colour embedded in prose", () => {
  const text = "Mira’s eyes were green in the light.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "blue" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "blue").text).toBe("Mira’s eyes were blue in the light.");
});

test("computes offsets after emoji for an embedded colour statement", () => {
  const text = "🌟 Mira’s eyes were green in the light.";
  const d = diagnosticsFor(text, [mira([{ key: "eyes", value: "blue" }])])[0] as Diagnostic;
  expect(text.slice(d.from, d.to)).toBe("green");
  expect(d.from).toBe(text.indexOf("green"));
});

// ---------------------------------------------------------------------------
// False positive guards for prose-embedded colour
// ---------------------------------------------------------------------------

test("does not treat a colour-state idiom as an assertion", () => {
  expect(
    diagnosticsFor("Mira’s eyes were green with envy.", [mira([{ key: "eyes", value: "blue" }])]),
  ).toEqual([]);
});

test("does not treat a colour belonging to another noun as the eyes", () => {
  expect(
    diagnosticsFor("Mira’s eyes were on the green door.", [mira([{ key: "eyes", value: "blue" }])]),
  ).toEqual([]);
});

// ---------------------------------------------------------------------------
// Performance: an ordinary 50k-character scene
// ---------------------------------------------------------------------------

test("profiles an ordinary 50k-character scene", () => {
  const seed = "Mira’s eyes were green in the light. Mira’s hair was red as she entered. ";
  const filler =
    "The room stayed quiet while dust drifted past the window. " +
    "She counted the books on the shelf and waited for the morning. ";
  const unit = seed + filler;
  const target = 50_000;
  const units = Math.floor(target / unit.length);
  let text = "";
  for (let i = 0; i < units; i++) text += unit;
  text += " ".repeat(target - text.length);

  const start = performance.now();
  const ds = diagnose(text, [
    mira([
      { key: "eyes", value: "blue" },
      { key: "hair", value: "brown" },
    ]),
  ]);
  const elapsed = performance.now() - start;

  expect(ds).toHaveLength(units * 2);
  for (const d of ds) {
    expect(text.slice(d.from, d.to)).toBe(d.actual);
  }
  expect(ds.filter((d) => d.key === "eyes")).toHaveLength(units);
  expect(ds.filter((d) => d.key === "hair")).toHaveLength(units);
  // Generous regression bound against accidental quadratic rescans.
  expect(elapsed).toBeLessThan(5_000);
  console.log(`50k scene: ${ds.length} diagnostics in ${elapsed.toFixed(1)}ms`);
});

test("dialogue, even with multiple sentences, is distinct from narration after its closing quote", () => {
  for (const text of [
    '"Wait. Mira had blue eyes." Mira had blue eyes.',
    "“Wait. Mira had blue eyes.” Mira had blue eyes.",
  ]) {
    const issues = diagnose(text, [mira([{ key: "eyes", value: "green" }])]);
    expect(issues.map((i) => i.from)).toEqual([text.lastIndexOf("blue")]);
  }
});
test("a conditional or a question is not a declaration", () => {
  for (const text of [
    "If Mira had blue eyes, the disguise would work.",
    "What if Mira had blue eyes?",
    "Mira had blue eyes?",
  ]) {
    expect(diagnose(text, [mira([{ key: "eyes", value: "green" }])])).toEqual([]);
  }
});
test("evidence covers the actual words inside long sentences and retains offset fidelity", () => {
  const text = `${"Under the elm, ".repeat(90)}Mira's eyes were dark   green in the sun.`;
  const issue = diagnose(text, [mira([{ key: "eyes", value: "blue" }])])[0];
  expect(issue?.actual).toBe("dark   green");
  expect(issue?.evidence).toContain("Mira's eyes were");
  expect(text.slice(issue?.from, issue?.to)).toBe("dark   green");
});

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------

test("detects a conflicting present-state location", () => {
  const text = "Mira was in Harbor Tavern.";
  const ds = diagnose(text, [mira([{ key: "location", value: "North Tower" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.key).toBe("location");
  expect(d.actual).toBe("Harbor Tavern");
  expect(d.expected).toBe("North Tower");
  expect(text.slice(d.from, d.to)).toBe("Harbor Tavern");
});

test("detects location placement with 'inside the'", () => {
  const text = "Mira sat inside the Red Mill.";
  const ds = diagnose(text, [mira([{ key: "location", value: "Oakhaven" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.actual).toBe("Red Mill");
  expect(d.expected).toBe("Oakhaven");
  expect(text.slice(d.from, d.to)).toBe("Red Mill");
});

test("detects location placement with 'at'", () => {
  const text = "Mira waited at Portbridge.";
  const ds = diagnose(text, [mira([{ key: "location", value: "North Tower" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("Portbridge");
});

test("replaces a conflicting location with canon", () => {
  const text = "Mira was in Harbor Tavern.";
  const d = diagnose(text, [mira([{ key: "location", value: "North Tower" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "North Tower").text).toBe("Mira was in North Tower.");
});

test("does not flag the same location", () => {
  expect(
    diagnose("Mira was in North Tower.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
  expect(
    diagnose("Mira was in the north tower.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
  expect(
    diagnose("Mira was in North Tower.", [mira([{ key: "location", value: "the North Tower" }])]),
  ).toEqual([]);
});

test("does not flag memories, travel goals or origins", () => {
  expect(
    diagnose("Mira dreamed of the Harbor Tavern.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
  expect(
    diagnose("Mira was in Harbor Tavern, she remembered.", [
      mira([{ key: "location", value: "North Tower" }]),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Mira was in Harbor Tavern, heading toward Portbridge.", [
      mira([{ key: "location", value: "North Tower" }]),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Mira was in Harbor Tavern, fresh from Oakhaven.", [
      mira([{ key: "location", value: "North Tower" }]),
    ]),
  ).toEqual([]);
});

test("does not flag negated, quoted or reported location", () => {
  expect(
    diagnose("Mira was not in Harbor Tavern.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
  expect(
    diagnose('Ana said, "Mira was in Harbor Tavern."', [
      mira([{ key: "location", value: "North Tower" }]),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Ana said Mira was in Harbor Tavern.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
});

test("ignores non-approved location canon and substring names", () => {
  expect(
    diagnose("Mira was in Harbor Tavern.", [
      mira([{ key: "location", value: "North Tower" }], "proposed"),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Miranda was in Harbor Tavern.", [mira([{ key: "location", value: "North Tower" }])]),
  ).toEqual([]);
});

// ---------------------------------------------------------------------------
// Injury
// ---------------------------------------------------------------------------

test("flags an injury on the opposite side", () => {
  const text = "Mira rubbed her broken left wrist.";
  const ds = diagnose(text, [mira([{ key: "injury", value: "broken right wrist" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.key).toBe("injury");
  expect(d.actual).toBe("left");
  expect(d.expected).toBe("right");
  expect(text.slice(d.from, d.to)).toBe("left");
});

test("flags a predicative sided injury", () => {
  const text = "Mira's left wrist was broken.";
  const ds = diagnose(text, [mira([{ key: "injury", value: "broken right wrist" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("left");
  expect((ds[0] as Diagnostic).expected).toBe("right");
});

test("preserves casing when flipping the side", () => {
  const text = "Mira's Left wrist was broken.";
  const ds = diagnose(text, [mira([{ key: "injury", value: "broken right wrist" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("Left");
  expect((ds[0] as Diagnostic).expected).toBe("Right");
});

test("replaces the wrong side", () => {
  const text = "Mira rubbed her broken left wrist.";
  const d = diagnose(text, [mira([{ key: "injury", value: "broken right wrist" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "right").text).toBe("Mira rubbed her broken right wrist.");
});

test("does not flag the same side", () => {
  expect(
    diagnose("Mira rubbed her broken right wrist.", [
      mira([{ key: "injury", value: "broken right wrist" }]),
    ]),
  ).toEqual([]);
});

test("flags a stated 'uninjured' against an established injury", () => {
  const text = "Mira was uninjured.";
  const ds = diagnose(text, [mira([{ key: "injury", value: "broken right wrist" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("uninjured");
  expect((ds[0] as Diagnostic).expected).toBe("injured");
  expect(text.slice((ds[0] as Diagnostic).from, (ds[0] as Diagnostic).to)).toBe("uninjured");
});

test("does not flag 'uninjured' when canon is none/uninjured", () => {
  expect(diagnose("Mira was uninjured.", [mira([{ key: "injury", value: "none" }])])).toEqual([]);
  expect(diagnose("Mira was uninjured.", [mira([{ key: "injury", value: "uninjured" }])])).toEqual([]);
});

test("does not flag a different body part or a negated injury", () => {
  expect(
    diagnose("Mira rubbed her broken left leg.", [
      mira([{ key: "injury", value: "broken right wrist" }]),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Mira was not uninjured.", [mira([{ key: "injury", value: "broken right wrist" }])]),
  ).toEqual([]);
});

// ---------------------------------------------------------------------------
// Possession
// ---------------------------------------------------------------------------

test("flags a conflicting material on a possessed item", () => {
  const text = "Mira pulled out her silver key.";
  const ds = diagnose(text, [mira([{ key: "possession", value: "brass key" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.key).toBe("possession");
  expect(d.actual).toBe("silver");
  expect(d.expected).toBe("brass");
  expect(text.slice(d.from, d.to)).toBe("silver");
});

test("flags a conflicting material with 'raised her'", () => {
  const text = "Mira raised her iron lantern.";
  const ds = diagnose(text, [mira([{ key: "possession", value: "brass lantern" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("iron");
  expect((ds[0] as Diagnostic).expected).toBe("brass");
});

test("replaces the conflicting material", () => {
  const text = "Mira pulled out her silver key.";
  const d = diagnose(text, [mira([{ key: "possession", value: "brass key" }])])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "brass").text).toBe("Mira pulled out her brass key.");
});

test("does not flag the same material or a colour synonym", () => {
  expect(
    diagnose("Mira pulled out her brass key.", [mira([{ key: "possession", value: "brass key" }])]),
  ).toEqual([]);
  expect(
    diagnose("Mira pulled out her golden ring.", [mira([{ key: "possession", value: "gold ring" }])]),
  ).toEqual([]);
});

test("does not flag an unrecognised modifier", () => {
  expect(
    diagnose("Mira pulled out her old key.", [mira([{ key: "possession", value: "brass key" }])]),
  ).toEqual([]);
});

test("flags 'armed' against an 'unarmed' canon", () => {
  const text = "Mira was armed.";
  const ds = diagnose(text, [mira([{ key: "possession", value: "unarmed" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("armed");
  expect((ds[0] as Diagnostic).expected).toBe("unarmed");
});

test("does not flag negated 'armed'", () => {
  expect(diagnose("Mira was not armed.", [mira([{ key: "possession", value: "unarmed" }])])).toEqual([]);
});

// ---------------------------------------------------------------------------
// Knowledge
// ---------------------------------------------------------------------------

test("flags 'knew' against an 'unaware of' canon", () => {
  const text = "Mira knew the cipher.";
  const ds = diagnose(text, [mira([{ key: "knowledge", value: "unaware of the cipher" }])]);
  expect(ds).toHaveLength(1);
  const d = ds[0] as Diagnostic;
  expect(d.key).toBe("knowledge");
  expect(d.actual).toBe("knew");
  expect(d.expected).toBe("did not know");
  expect(text.slice(d.from, d.to)).toBe("knew");
});

test("flags 'knows about' against a 'does not know' canon", () => {
  const text = "Mira knows about the cipher.";
  const ds = diagnose(text, [mira([{ key: "knowledge", value: "does not know the cipher" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("knows");
  expect((ds[0] as Diagnostic).expected).toBe("does not know");
});

test("flags 'did not know' against a 'knows' canon", () => {
  const text = "Mira did not know the cipher.";
  const ds = diagnose(text, [mira([{ key: "knowledge", value: "knows the cipher" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("did not know");
  expect((ds[0] as Diagnostic).expected).toBe("knew");
});

test("flags a contracted 'didn't know'", () => {
  const text = "Mira didn’t know the cipher.";
  const ds = diagnose(text, [mira([{ key: "knowledge", value: "knows the cipher" }])]);
  expect(ds).toHaveLength(1);
  expect((ds[0] as Diagnostic).actual).toBe("didn’t know");
  expect((ds[0] as Diagnostic).expected).toBe("knew");
});

test("replaces 'knew' with the canon unaware phrasing", () => {
  const text = "Mira knew the cipher.";
  const d = diagnose(text, [
    mira([{ key: "knowledge", value: "unaware of the cipher" }]),
  ])[0] as Diagnostic;
  expect(applyReplacement(doc(text), d, "did not know").text).toBe("Mira did not know the cipher.");
});

test("does not flag consistent knowledge or negation", () => {
  expect(
    diagnose("Mira did not know the cipher.", [
      mira([{ key: "knowledge", value: "unaware of the cipher" }]),
    ]),
  ).toEqual([]);
  expect(
    diagnose("Mira never knew the cipher.", [
      mira([{ key: "knowledge", value: "unaware of the cipher" }]),
    ]),
  ).toEqual([]);
});

// ---------------------------------------------------------------------------
// matchExceptions across unrelated edits
// ---------------------------------------------------------------------------

test("matchExceptions carries a location exception across an unrelated edit", () => {
  const before = "Mira was in Harbor Tavern.";
  const after = "Mira was in Harbor Tavern. The room stayed quiet.";
  const entity = mira([{ key: "location", value: "North Tower" }]);
  const entry = { entityId: entity.id, version: entity.version, from: before.indexOf("Harbor Tavern") };
  const findings = diagnose(after, [entity]);
  const matches = matchExceptions(before, after, [entry], findings);
  expect(matches.size).toBe(1);
  const matched = Array.from(matches.keys())[0] as Diagnostic;
  expect(matched.actual).toBe("Harbor Tavern");
  expect(after.slice(matched.from, matched.to)).toBe("Harbor Tavern");
});

// ---------------------------------------------------------------------------
// Performance: an ordinary 50k-character scene exercising the new keys
// ---------------------------------------------------------------------------

test("profiles a 50k-character scene with new tracked keys", () => {
  const seed =
    "Mira was in Harbor Tavern. Mira rubbed her broken left wrist. " +
    "Mira pulled out her silver key. Mira knew the cipher. ";
  const filler =
    "The room stayed quiet while dust drifted past the window. " +
    "She counted the books on the shelf and waited for the morning. ";
  const unit = seed + filler;
  const target = 50_000;
  const units = Math.floor(target / unit.length);
  let text = "";
  for (let i = 0; i < units; i++) text += unit;
  text += " ".repeat(target - text.length);

  const start = performance.now();
  const ds = diagnose(text, [
    mira([
      { key: "location", value: "North Tower" },
      { key: "injury", value: "broken right wrist" },
      { key: "possession", value: "brass key" },
      { key: "knowledge", value: "unaware of the cipher" },
    ]),
  ]);
  const elapsed = performance.now() - start;

  expect(ds).toHaveLength(units * 4);
  for (const d of ds) {
    expect(text.slice(d.from, d.to)).toBe(d.actual);
  }
  expect(elapsed).toBeLessThan(5_000);
  console.log(`50k new-key scene: ${ds.length} diagnostics in ${elapsed.toFixed(1)}ms`);
});
