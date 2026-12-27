import { expect, test } from "bun:test";
import { wordCount } from "./index";
import {
  analyzeProse,
  type ProseNote,
  type ProseOptions,
  profileAuthorVoice,
  proseCategories,
  proseMetrics,
  proseNote,
  proseReport,
} from "./prose";

function notesFor(text: string, options?: ProseOptions): ProseNote[] {
  const report = analyzeProse(text, options);
  expect(proseReport.parse(report)).toEqual(report);
  for (const note of report.notes) {
    expect(note.from).toBeGreaterThanOrEqual(0);
    expect(note.to).toBeGreaterThan(note.from);
    expect(note.to).toBeLessThanOrEqual(text.length);
    expect(note.excerpt).toBe(text.slice(note.from, note.to));
    expect(note.excerpt.length).toBeGreaterThan(0);
    expect(note.id).toBe(`${note.category}:${note.from}:${note.to}`);
  }
  for (let i = 1; i < report.notes.length; i++) {
    const previous = report.notes[i - 1];
    const current = report.notes[i];
    expect(previous).toBeDefined();
    expect(current).toBeDefined();
    if (previous && current) expect(current.from).toBeGreaterThanOrEqual(previous.to);
  }
  return report.notes;
}

function only(items: readonly ProseNote[]): ProseNote {
  expect(items).toHaveLength(1);
  const item = items[0];
  if (!item) throw new Error("Expected exactly one note");
  return item;
}

// ---------------------------------------------------------------------------
// Schemas and empty input
// ---------------------------------------------------------------------------

test("exports the public schema and type surface", () => {
  expect(proseCategories).toEqual(["rhythm", "repetition", "filtering", "clutter"]);
  expect(
    proseNote.safeParse({
      id: "",
      category: "rhythm",
      from: 0,
      to: 1,
      excerpt: "a",
      message: "b",
      suggestion: "c",
    }).success,
  ).toBe(false);
  expect(
    proseMetrics.safeParse({
      words: -1,
      sentences: 0,
      avgSentenceWords: 0,
      shortestSentence: 0,
      longestSentence: 0,
      lengthSpread: 0,
      dialogueShare: 0,
    }).success,
  ).toBe(false);
});

test("handles empty and whitespace-only text", () => {
  for (const text of ["", "   \n\t  "]) {
    const report = analyzeProse(text);
    expect(report).toEqual({
      metrics: {
        words: 0,
        sentences: 0,
        avgSentenceWords: 0,
        shortestSentence: 0,
        longestSentence: 0,
        lengthSpread: 0,
        dialogueShare: 0,
      },
      notes: [],
    });
    expect(notesFor(text)).toEqual([]);
  }
});

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

test("computes sentence and word metrics while respecting abbreviations and ellipses", () => {
  const text =
    "Mr. Smith went home. Mrs. Jones stayed with Dr. Lee. St. Clair waited... Then Ms. Park arrived!";
  const report = analyzeProse(text);
  expect(report.metrics.words).toBe(wordCount(text));
  expect(report.metrics.sentences).toBe(4);
  const counts = [4, 6, 3, 4];
  expect(report.metrics.shortestSentence).toBe(3);
  expect(report.metrics.longestSentence).toBe(6);
  expect(report.metrics.avgSentenceWords).toBe(4.3);
  const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
  const variance = counts.reduce((a, b) => a + (b - mean) ** 2, 0) / counts.length;
  expect(report.metrics.lengthSpread).toBe(Math.round(Math.sqrt(variance) * 10) / 10);
});

test("counts a single unpunctuated sentence and computes dialogue share", () => {
  const single = analyzeProse("Just one line without punctuation");
  expect(single.metrics.sentences).toBe(1);
  expect(single.metrics.avgSentenceWords).toBe(5);
  expect(single.metrics.shortestSentence).toBe(5);
  expect(single.metrics.longestSentence).toBe(5);
  expect(single.metrics.lengthSpread).toBe(0);

  const dialogue = analyzeProse('"Where are you going?" he asked. “Come back,” she whispered.');
  expect(dialogue.metrics.dialogueShare).toBeGreaterThan(0);
  expect(dialogue.metrics.dialogueShare).toBeLessThanOrEqual(1);
  // 4 quoted words + 2 quoted words out of 10 total words.
  expect(dialogue.metrics.dialogueShare).toBe(0.6);
});

test("handles unicode and emoji in metrics without throwing", () => {
  const text = "😀 Mira smiled. 日本語の文章です。";
  const report = analyzeProse(text);
  expect(report.metrics.words).toBe(wordCount(text));
  expect(report.metrics.sentences).toBeGreaterThanOrEqual(1);
  expect(notesFor(text)).toEqual(expect.any(Array));
});

// ---------------------------------------------------------------------------
// Rhythm
// ---------------------------------------------------------------------------

test("flags the third consecutive sentence with the same opening word", () => {
  const text = "She opened the door. She stepped inside. She waited in the dark.";
  const notes = notesFor(text);
  const echo = notes.filter((n) => n.category === "rhythm" && n.message.includes("open"));
  expect(echo).toHaveLength(1);
  const note = only(echo);
  expect(text.slice(note.from, note.to)).toBe("She");
  expect(note.from).toBe(text.lastIndexOf("She"));
  expect(note.suggestion.length).toBeGreaterThan(0);
});

test("does not flag two sentences sharing an opening word", () => {
  const text = "She opened the door. She stepped inside.";
  const notes = notesFor(text).filter((n) => n.category === "rhythm");
  expect(notes).toEqual([]);
});

test("skips rhythm rules for Poetry", () => {
  const text = "She opened the door. She stepped inside. She waited in the dark.";
  const notes = notesFor(text, { format: "Poetry" });
  expect(notes.filter((n) => n.category === "rhythm")).toEqual([]);
});

test("flags monotone cadence on the fourth sentence", () => {
  const text = [
    "The river ran past the quiet town today.",
    "A traveler walked along the dusty road slowly.",
    "Children played beside the water until evening came.",
    "An old man watched them from his wooden porch.",
  ].join(" ");
  const notes = notesFor(text).filter((n) => n.category === "rhythm");
  expect(notes).toHaveLength(1);
  const note = only(notes);
  expect(note.message.toLowerCase()).toContain("cadence");
  expect(note.from).toBe(text.indexOf("An old man"));
});

test("does not flag cadence when length spread exceeds two words", () => {
  const text = [
    "The river ran past the quiet town today.",
    "A traveler walked along the dusty road slowly.",
    "Children played beside the water until evening came.",
    "An old man watched.",
  ].join(" ");
  const notes = notesFor(text).filter((n) => n.category === "rhythm");
  expect(notes).toEqual([]);
});

test("does not flag cadence for short sentences", () => {
  const text = "She ran home. He walked home. They sat down. We went out.";
  const notes = notesFor(text).filter((n) => n.category === "rhythm");
  expect(notes).toEqual([]);
});

// ---------------------------------------------------------------------------
// Repetition
// ---------------------------------------------------------------------------

test("flags close content-word echo in narration", () => {
  const text = "The lantern flickered near the doorway as the lantern dimmed.";
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  const note = only(notes);
  expect(text.slice(note.from, note.to)).toBe("lantern");
  expect(note.from).toBe(text.lastIndexOf("lantern"));
});

test("does not flag content-word echo inside dialogue", () => {
  const text = '"The lantern," she said. "The lantern is bright," he replied.';
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  expect(notes).toEqual([]);
});

test("ignores short words, stopwords, and proper nouns repeated twice", () => {
  const short = "The cat sat. The cat ran.";
  expect(notesFor(short).filter((n) => n.category === "repetition")).toEqual([]);

  const stop = "There was a house. There was a garden.";
  expect(notesFor(stop).filter((n) => n.category === "repetition")).toEqual([]);

  const proper = "Tobias walked home. The dog followed Tobias closely.";
  const notes = notesFor(proper).filter((n) => n.category === "repetition");
  expect(notes.some((n) => n.excerpt.toLowerCase() === "tobias")).toBe(false);
});

test("flags a proper noun repeated three times within the window", () => {
  const text = "Tobias walked home. The dog followed Tobias closely. Tobias smiled at the dog.";
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  expect(notes.some((n) => n.excerpt === "Tobias")).toBe(true);
});

test("flags a repeated three-word phrase in narration", () => {
  const text = "The wind moved through the pines. Later the wind moved through the pines again.";
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  expect(notes.some((n) => n.excerpt === "the wind moved")).toBe(true);
  const note = notes.find((n) => n.excerpt === "the wind moved");
  expect(note).toBeDefined();
  if (!note) throw new Error("Expected repeated phrase note");
  expect(note.from).toBe(text.lastIndexOf("the wind moved"));
});

test("ignores repeated phrases made entirely of stopwords", () => {
  const text = "It was in the box. It was in the room.";
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  expect(notes).toEqual([]);
});

test("does not flag repetitions separated by more than the word window", () => {
  const filler = Array.from({ length: 40 }, (_, i) => `word${i}x`).join(" ");
  const text = `Lantern glowed warmly. ${filler}. A lantern appeared.`;
  const notes = notesFor(text).filter((n) => n.category === "repetition");
  expect(notes.some((n) => n.excerpt.toLowerCase() === "lantern")).toBe(false);
});

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

test("flags distancing filtering constructions in narration", () => {
  const cases = [
    ["She saw that the door was open.", "saw that"],
    ["He noticed that the room had changed.", "noticed that"],
    ["Mira realized that she was lost.", "realized that"],
    ["She felt herself trembling.", "felt herself"],
    ["He felt himself falling.", "felt himself"],
    ["They heard the sound of breaking glass.", "heard the sound of"],
    ["She could see the mountain.", "could see"],
    ["He could hear the river.", "could hear"],
    ["Mira could feel the cold.", "could feel"],
  ] as const;
  for (const [text, phrase] of cases) {
    const notes = notesFor(text).filter((n) => n.category === "filtering");
    const note = only(notes);
    expect(note.excerpt).toBe(phrase);
    expect(note.message.length).toBeGreaterThan(0);
    expect(note.suggestion.length).toBeGreaterThan(0);
  }
});

test("skips filtering constructions inside quoted dialogue", () => {
  const text = "“She saw that the door was open,” he said.";
  const notes = notesFor(text).filter((n) => n.category === "filtering");
  expect(notes).toEqual([]);
});

// ---------------------------------------------------------------------------
// Clutter
// ---------------------------------------------------------------------------

test("flags weak filler and intensifier habits in narration", () => {
  const suddenly = notesFor("Suddenly the room went dark.").filter((n) => n.category === "clutter");
  expect(only(suddenly).excerpt).toBe("Suddenly");

  const very = notesFor("The soup was very hot.").filter((n) => n.category === "clutter");
  expect(only(very).excerpt).toBe("very hot");

  const just = notesFor("She just smiled and turned away.").filter((n) => n.category === "clutter");
  expect(only(just).excerpt).toBe("just");

  for (const text of ["He literally flew across the room.", "Somehow the door stayed shut."]) {
    const notes = notesFor(text).filter((n) => n.category === "clutter");
    expect(notes).toHaveLength(1);
  }
});

test("is conservative with just used as a limiter or preposition", () => {
  for (const text of [
    "It was just a small mistake.",
    "She arrived just before noon.",
    "There was just one cookie left.",
    "He stood just outside the door.",
  ]) {
    const notes = notesFor(text).filter((n) => n.category === "clutter");
    expect(notes).toEqual([]);
  }
});

test("skips clutter inside quoted dialogue", () => {
  const text = '"Suddenly," she said, "it was very cold and I literally ran."';
  const notes = notesFor(text).filter((n) => n.category === "clutter");
  expect(notes).toEqual([]);
});

// ---------------------------------------------------------------------------
// Invariants, caps, ordering, and performance
// ---------------------------------------------------------------------------

test("caps notes to maxNotes and to the hard maximum of 60", () => {
  const text = Array.from(
    { length: 100 },
    () => "Suddenly she saw that it was very cold and she literally ran.",
  ).join(" ");
  const capped = analyzeProse(text, { maxNotes: 5 });
  expect(capped.notes.length).toBeLessThanOrEqual(5);
  expect(capped.notes.length).toBe(5);
  const hard = analyzeProse(text, { maxNotes: 500 });
  expect(hard.notes.length).toBeLessThanOrEqual(60);
  expect(notesFor(text, { maxNotes: 5 })).toHaveLength(5);
});

test("produces deterministic non-overlapping notes sorted by offset", () => {
  const text = [
    "She saw that the lantern flickered. She noticed that the lantern dimmed.",
    "She waited. She stepped forward. She listened. She started to smile before she realized that she felt herself shaking.",
    "Suddenly she literally ran home. He could hear the sound of very loud thunder.",
  ].join(" ");
  const first = analyzeProse(text);
  const second = analyzeProse(text);
  expect(first).toEqual(second);
  expect(notesFor(text)).toEqual(first.notes);
  expect(first.notes.length).toBeGreaterThan(0);
});

test("handles curly quotes, Unicode, and emoji with exact offsets", () => {
  const text = "😀 “She saw that the door was open,” Mira said. Suddenly 🚪 the door shut.";
  const notes = notesFor(text);
  expect(notes.some((n) => n.category === "filtering")).toBe(false);
  const clutter = notes.find((n) => n.category === "clutter");
  expect(clutter?.excerpt).toBe("Suddenly");
  if (!clutter) throw new Error("Expected clutter note");
  expect(text.slice(clutter.from, clutter.to)).toBe("Suddenly");
  for (const note of notes) {
    expect(text.slice(note.from, note.to)).toBe(note.excerpt);
  }
});

test("analyzes a 50,000-character scene in under 50ms", () => {
  const paragraph =
    "She saw that the lantern flickered near the doorway. Very cold wind moved through the quiet street. " +
    "Tobias noticed that the lantern dimmed again. He could hear the sound of distant thunder. ";
  const text = paragraph.repeat(Math.ceil(50000 / paragraph.length)).slice(0, 50000);
  let fastest = Number.POSITIVE_INFINITY;
  let report = analyzeProse(text);
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    report = analyzeProse(text);
    fastest = Math.min(fastest, performance.now() - start);
  }
  expect(report.metrics.words).toBe(wordCount(text));
  expect(report.metrics.sentences).toBeGreaterThan(0);
  expect(report.notes.length).toBeLessThanOrEqual(60);
  expect(fastest).toBeLessThan(50);
});

test("profileAuthorVoice extracts POV, tense, cadence, dialogue density, and excerpts deterministically", () => {
  expect(profileAuthorVoice({ texts: ["Too short."] })).toBeNull();

  const firstPersonPunchy =
    "I gripped the iron rail. Rain hit my face—cold and sudden. I didn't blink.\n\n" +
    "The bell stopped. I watched the dark water swell beneath the pier. Nothing moved out past the shoals—not a skiff, not a lantern.\n\n" +
    "I reached for the flare cord. My gloves were soaked through.";
  const p1 = profileAuthorVoice({ texts: [firstPersonPunchy], format: "Novel" });
  expect(p1).not.toBeNull();
  expect(p1?.pov).toBe("first-person");
  expect(p1?.tense).toBe("past");
  expect(p1?.cadence).toBe("punchy");
  expect(p1?.dialogueDensity).toBe("sparse");
  expect(p1?.excerpts.length).toBeGreaterThanOrEqual(1);
  expect(p1?.summary).toContain("First-person past tense");

  const thirdPersonDialogue =
    'She leaned over the ledger and tapped the inkwell. "You promised the lock would hold," she said.\n\n' +
    'He shrugged without looking up from the chart. "I promised it would hold until slack tide. That was twenty minutes ago, Mara."\n\n' +
    '"Then call the watchman back to the gantry," she told him. "Before the collier hits the piling."';
  const p2 = profileAuthorVoice({ texts: [thirdPersonDialogue], format: "Novel" });
  expect(p2).not.toBeNull();
  expect(p2?.pov).toBe("close-third");
  expect(p2?.tense).toBe("past");
  expect(p2?.dialogueDensity).toBe("dialogue-heavy");
});
