import type { Canon, Diagnostic, Fact, Manuscript } from "./index";

// ---------------------------------------------------------------------------
// Colour vocabulary
//
// The compiler is deliberately a bounded, deterministic matcher. It does not
// attempt full language understanding. Colour assertions are only compared
// against canon when the words involved are recognised colour words (or a
// small set of light modifiers such as "dark"/"pale"). Anything else is
// treated as "we cannot tell" and is left alone, which keeps the compiler
// conservative: it may miss a contradiction but it will not invent one.
// ---------------------------------------------------------------------------

const COLORS = new Set<string>([
  "black",
  "white",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "pink",
  "brown",
  "gray",
  "grey",
  "hazel",
  "amber",
  "violet",
  "turquoise",
  "teal",
  "magenta",
  "cyan",
  "maroon",
  "navy",
  "silver",
  "gold",
  "golden",
  "blond",
  "blonde",
  "auburn",
  "chestnut",
  "ebony",
  "ivory",
  "crimson",
  "scarlet",
  "emerald",
  "sapphire",
  "ruby",
  "indigo",
  "coral",
  "beige",
  "tan",
  "bronze",
  "copper",
  "plum",
  "lavender",
  "lilac",
  "mauve",
  "olive",
  "jade",
  "lime",
  "mint",
  "sage",
  "forest",
  "azure",
  "cobalt",
  "sky",
  "rose",
  "salmon",
  "peach",
  "charcoal",
  "slate",
  "ash",
  "snow",
  "pearl",
  "platinum",
  "onyx",
  "jet",
  "raven",
  "apricot",
  "tangerine",
  "lemon",
  "mustard",
  "rust",
  "burgundy",
  "cherry",
  "blush",
  "denim",
  "steel",
  "moss",
  "sepia",
  "umber",
  "sienna",
  "ochre",
  "cream",
  "flaxen",
]);

const MODIFIERS = new Set<string>([
  "dark",
  "light",
  "pale",
  "deep",
  "bright",
  "vivid",
  "dull",
  "rich",
  "soft",
  "warm",
  "cool",
  "muted",
  "icy",
  "fiery",
  "brilliant",
  "luminous",
  "shimmering",
  "glinting",
  "glowing",
  "fading",
  "washed",
  "faded",
]);

// Map specific shade words to a base hue so that "emerald" vs "green" and
// "dark brown" vs "brown" are not reported as contradictions. Unmapped words
// map to themselves. We intentionally over-merge (synonyms) rather than
// under-merge, because a missed contradiction is safer than a false one.
const HUE: Record<string, string> = {
  gray: "gray",
  grey: "gray",
  crimson: "red",
  scarlet: "red",
  ruby: "red",
  maroon: "red",
  burgundy: "red",
  cherry: "red",
  rust: "red",
  emerald: "green",
  jade: "green",
  olive: "green",
  lime: "green",
  mint: "green",
  sage: "green",
  forest: "green",
  moss: "green",
  navy: "blue",
  sapphire: "blue",
  azure: "blue",
  cobalt: "blue",
  sky: "blue",
  denim: "blue",
  steel: "blue",
  cyan: "blue",
  teal: "blue",
  turquoise: "blue",
  violet: "purple",
  lavender: "purple",
  lilac: "purple",
  mauve: "purple",
  plum: "purple",
  indigo: "purple",
  magenta: "purple",
  gold: "yellow",
  golden: "yellow",
  amber: "yellow",
  lemon: "yellow",
  mustard: "yellow",
  blond: "yellow",
  blonde: "yellow",
  flaxen: "yellow",
  hazel: "brown",
  auburn: "brown",
  chestnut: "brown",
  bronze: "brown",
  tan: "brown",
  beige: "brown",
  sepia: "brown",
  umber: "brown",
  sienna: "brown",
  ochre: "brown",
  silver: "gray",
  slate: "gray",
  charcoal: "gray",
  ash: "gray",
  ebony: "black",
  jet: "black",
  raven: "black",
  onyx: "black",
  ivory: "white",
  snow: "white",
  pearl: "white",
  platinum: "white",
  cream: "white",
  rose: "pink",
  salmon: "pink",
  blush: "pink",
  peach: "pink",
  coral: "orange",
  copper: "orange",
  apricot: "orange",
  tangerine: "orange",
};

function hueOf(word: string): string {
  return HUE[word] ?? word;
}

// The last recognised colour word in a phrase, lower-cased, or null.
function baseColor(phrase: string): string | null {
  const words = phrase
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i];
    if (word !== undefined && COLORS.has(word)) return word;
  }
  return null;
}

// True when the captured phrase is a pure colour phrase: every word is a
// recognised colour or modifier, and the final word is a colour. This rejects
// "beautiful blue", "sparkling", and negated fragments like "not green".
function isColorPhrase(phrase: string): boolean {
  const words = phrase
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length === 0) return false;
  const last = words[words.length - 1];
  if (last === undefined || !COLORS.has(last.toLowerCase())) return false;
  for (const word of words) {
    if (!COLORS.has(word.toLowerCase()) && !MODIFIERS.has(word.toLowerCase())) return false;
  }
  return true;
}

// Extract the leading colour phrase from a captured span so that trailing
// prose ("in the light", "as she entered") is dropped and only the colour
// itself is compared and replaced. Returns null when the captured words do not
// resolve to a clear colour phrase, including the "colour with <state>" idiom
// (e.g. "green with envy"), which is a metaphor rather than a physical colour.
function colorPhrase(phrase: string): string | null {
  const words = phrase
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length === 0) return null;
  let end = words.length;
  while (end > 0) {
    const word = (words[end - 1] ?? "").toLowerCase();
    if (COLORS.has(word) || MODIFIERS.has(word)) break;
    end--;
  }
  if (end === 0) return null;
  // "green with envy" (and similar) read as an emotional state, not a colour.
  if (end < words.length && (words[end] ?? "").toLowerCase() === "with") return null;
  const kept = words.slice(0, end);
  const last = (kept[kept.length - 1] ?? "").toLowerCase();
  if (!COLORS.has(last)) return null;
  for (const word of kept) {
    const lower = word.toLowerCase();
    if (!COLORS.has(lower) && !MODIFIERS.has(lower)) return null;
  }
  const lastWord = Array.from(phrase.matchAll(/\S+/gu))[end - 1];
  return lastWord ? phrase.slice(0, lastWord.index + lastWord[0].length) : null;
}

// Normalise an age value to a canonical decimal string, or null when it is
// not a plain integer (e.g. "seventeen", "young") and therefore not
// comparable without real number-word understanding.
function normalizeAge(value: string): string | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return String(Number.parseInt(trimmed, 10));
}

// ---------------------------------------------------------------------------
// Location, injury, possession and knowledge vocabularies
// ---------------------------------------------------------------------------

// A recognised material or colour modifier for a possessed item.
const MATERIALS = new Set<string>([
  ...COLORS,
  "brass",
  "iron",
  "wooden",
  "oak",
  "leather",
  "glass",
  "bone",
]);

// A named place is one or two capitalized words.
const CAP_WORD = "[\\p{Lu}][\\p{L}\\p{M}'’\\-]*";

const LOCATION_VERBS = new Set<string>([
  "was",
  "is",
  "sat",
  "sits",
  "sitting",
  "stood",
  "stands",
  "standing",
  "waited",
  "waits",
  "waiting",
  "stayed",
  "stays",
  "staying",
  "remained",
  "remains",
  "rested",
  "rests",
  "resting",
  "lived",
  "lives",
  "living",
  "dwelt",
  "dwells",
  "dwelling",
  "resided",
  "resides",
  "residing",
  "lounged",
  "lounges",
  "lounging",
]);

const LOCATION_PREPS = new Set<string>(["in", "inside", "at", "within"]);

// Memory, travel-goal and origin markers that override a present-state reading.
const LOCATION_GUARD =
  /\b(?:from|toward|towards|remember(?:ed|s|ing)?|dream(?:ed|s|t|ing)?|thought\s+of|left|escaped|fled|departed|leaving|leaves|heading|headed|going\s+to|on\s+(?:her|his|their)\s+way)\b/i;

const BODY_PARTS = [
  "wrist",
  "hand",
  "arm",
  "leg",
  "knee",
  "ankle",
  "shoulder",
  "cheek",
  "eye",
  "foot",
] as const;

const INJ_BEFORE =
  "(?:broken|scarred|scar|injured|hurt|sprained|sprain|bandaged|bruised|wounded|fractured|twisted|cut|gashed|burned|burnt|swollen)";

const INJ_AFTER =
  "(?:broken|scarred|scar|injured|hurt|sprained|sprain|bandaged|bruised|wounded|fractured|twisted|cut|gashed|burned|burnt|swollen|in\\s+a\\s+cast|in\\s+bandages|in\\s+a\\s+sling|wrapped\\s+in\\s+bandages)";

const SIDE = "([Ll]eft|[Rr]ight)";

// ---------------------------------------------------------------------------
// Location, injury and possession helpers
// ---------------------------------------------------------------------------

function normalizePlace(value: string): string {
  return value
    .trim()
    .replace(/^the\s+/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function matchCasing(source: string, target: string): string {
  if (!source) return target;
  const first = source.charAt(0);
  if (source === source.toUpperCase() && first !== first.toLowerCase()) {
    return target.toUpperCase();
  }
  if (first === first.toUpperCase()) return target.charAt(0).toUpperCase() + target.slice(1);
  return target;
}

function establishesInjury(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v !== "" && v !== "none" && v !== "uninjured";
}

function parseInjury(value: string): { side: "left" | "right" | null; part: string | null } {
  const lower = value.toLowerCase();
  const side = /\bleft\b/.test(lower) ? "left" : /\bright\b/.test(lower) ? "right" : null;
  let part: string | null = null;
  for (const p of BODY_PARTS) {
    if (new RegExp(`\\b${p}\\b`).test(lower)) {
      part = p;
      break;
    }
  }
  return { side, part };
}

function parsePossession(value: string): {
  material: string | null;
  word: string | null;
  noun: string | null;
} {
  const words = value.trim().split(/\s+/);
  const first = words[0];
  if (first === undefined || !MATERIALS.has(first.toLowerCase())) {
    return { material: null, word: null, noun: null };
  }
  const noun = words.slice(1).join(" ");
  if (!noun) return { material: null, word: null, noun: null };
  return { material: first.toLowerCase(), word: first, noun };
}

function nameAffixes(name: string): { N: string; B: string; POSS: string } {
  return {
    N: `(?<!${nameChar})${nameBody(name)}`,
    B: `(?!${nameChar})`,
    POSS: "[’']s",
  };
}

// ---------------------------------------------------------------------------
// Name matching
// ---------------------------------------------------------------------------

const nameChar = "[\\p{L}\\p{N}\\p{M}'’\\-]";

function escapeRegex(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Escape the name for literal matching and accept either apostrophe form.
function nameBody(name: string): string {
  return escapeRegex(name).replace(/['’]/g, "[’']");
}

// A single colour phrase: one to three letter words (hyphens and apostrophes
// inside a word are allowed so that compounds like "red-haired" are captured
// as a unit and then rejected by isColorPhrase, rather than half-matching).
const COLOR = "([\\p{L}][\\p{L}\\p{M}'’\\-]*(?:\\s+[\\p{L}][\\p{L}\\p{M}'’\\-]*){0,2})";
const AGE = "(\\d+)";

interface Pattern {
  key: "eyes" | "hair" | "age";
  confidence: number;
  re: RegExp;
}

function buildPatterns(name: string): Pattern[] {
  const N = `(?<!${nameChar})${nameBody(name)}`;
  const B = `(?!${nameChar})`;
  const POSS = "[’']s";
  return [
    // "Mira's eyes were green."
    {
      key: "eyes",
      confidence: 0.95,
      re: new RegExp(`${N}${POSS}${B}\\s+eyes\\s+(?:were|are|was|is)\\s+${COLOR}`, "gu"),
    },
    // "Mira had blue eyes."
    {
      key: "eyes",
      confidence: 0.95,
      re: new RegExp(`${N}${B}\\s+(?:had|has)\\s+${COLOR}\\s+eyes${B}`, "gu"),
    },
    // "Mira's blue eyes"
    { key: "eyes", confidence: 0.9, re: new RegExp(`${N}${POSS}${B}\\s+${COLOR}\\s+eyes${B}`, "gu") },
    // "Mira had red hair."
    {
      key: "hair",
      confidence: 0.95,
      re: new RegExp(`${N}${B}\\s+(?:had|has)\\s+${COLOR}\\s+hair${B}`, "gu"),
    },
    // "Mira's hair was red."
    {
      key: "hair",
      confidence: 0.95,
      re: new RegExp(`${N}${POSS}${B}\\s+hair\\s+(?:was|is|were|are)\\s+${COLOR}${B}`, "gu"),
    },
    // "Mira's red hair"
    { key: "hair", confidence: 0.9, re: new RegExp(`${N}${POSS}${B}\\s+${COLOR}\\s+hair${B}`, "gu") },
    // "Mira shook her red hair." (pronoun coreference within one clause)
    {
      key: "hair",
      confidence: 0.8,
      re: new RegExp(`${N}${B}\\s+[\\p{L}'’\\-]+\\s+(?:her|his)\\s+${COLOR}\\s+hair${B}`, "gu"),
    },
    // "Mira was 17 years old."
    {
      key: "age",
      confidence: 0.95,
      re: new RegExp(`${N}${B}\\s+(?:was|is)\\s+${AGE}\\s+years?\\s+old${B}`, "gu"),
    },
  ];
}

// ---------------------------------------------------------------------------
// Conservative guards
// ---------------------------------------------------------------------------

const NEGATION =
  /\b(?:not|never|no|neither|nor|without|cannot)\b|n['’]t|can['’]t|won['’]t|don['’]t|doesn['’]t|didn['’]t|isn['’]t|wasn['’]t|aren['’]t|weren['’]t|hasn['’]t|hadn['’]t|haven['’]t/i;

const REPORTING =
  /\b(?:said|says|saying|claim(?:s|ed)?|insist(?:s|ed)?|declare(?:s|d)?|state(?:s|d)?|tells?|told|mention(?:s|ed)?|whisper(?:s|ed)?|shout(?:s|ed)?|exclaim(?:s|ed)?|thinks?|thought|believe(?:s|d)?|knows?|knew|guess(?:es|ed)?|imagin(?:e|es|ed)?|dream(?:s|t|ed)?|hear(?:s|d)?|read|fear(?:s|ed)?|hope(?:s|d)?|wish(?:es|ed)?|lie(?:s|d)?|recall(?:s|ed)?|remember(?:s|ed)?|assume(?:s|d)?|suspect(?:s|ed)?)\b/i;

// Trailing attribution immediately after an assertion: `…, she said.` or
// `…, Ana said.` We require the comma so that unrelated later clauses (e.g.
// "… because she said so") do not suppress a genuine contradiction.
const TRAILING_ATTRIBUTION =
  /^\s*[,;]["”']?\s*[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?\s+(?:said|says|claim(?:s|ed)?|insist(?:s|ed)?|declare(?:s|d)?|state(?:s|d)?|told|tells|mention(?:s|ed)?|whisper(?:s|ed)?|shout(?:s|ed)?|exclaim(?:s|ed)?|thought|thinks?|believe(?:s|d)?|knew|knows?|recall(?:s|ed)?|remember(?:s|ed)?)\b/iu;

function sentenceBounds(text: string, pos: number): [number, number] {
  let start = pos;
  let end = pos;
  while (start > 0 && pos - start < 400) {
    const ch = text[start - 1];
    if (ch === "." || ch === "!" || ch === "?" || ch === "\n") break;
    start--;
  }
  while (end < text.length && end - pos < 400) {
    const ch = text[end];
    if (ch === "." || ch === "!" || ch === "?" || ch === "\n") break;
    end++;
  }
  return [start, end];
}

// Quoted dialogue may span multiple sentences. Index it once per scene.
function quotedRanges(text: string) {
  const quoted = new Uint8Array(text.length);
  let inside = false;
  for (let index = 0; index < text.length; index++) {
    const letter = text[index];
    if (letter === '"') inside = !inside;
    if (letter === "“") inside = true;
    if (letter === "”" || letter === "\n") inside = false;
    if (inside) quoted[index] = 1;
  }
  return quoted;
}

function isGuarded(text: string, nameStart: number, valueFrom: number, matchEnd: number): boolean {
  if (NEGATION.test(text.slice(nameStart, valueFrom))) return true;
  const [sStart, sEnd] = sentenceBounds(text, nameStart);
  const prefix = text.slice(sStart, nameStart);
  if (text[sEnd] === "?" || /\b(?:if|unless|suppose|perhaps|maybe|whether)\b/i.test(prefix)) return true;
  if (REPORTING.test(prefix)) return true;
  return TRAILING_ATTRIBUTION.test(text.slice(matchEnd, sEnd));
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

const KEY_LABEL: Record<Diagnostic["key"], string> = {
  eyes: "eye color",
  hair: "hair color",
  age: "age",
  location: "location",
  injury: "injury",
  possession: "possession",
  knowledge: "knowledge",
};

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function diagnose(text: string, entities: readonly Canon[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const quoted = quotedRanges(text);

  for (const entity of entities) {
    if (entity.status !== "approved" && entity.status !== "locked") continue;
    const severity = entity.status === "locked" ? "error" : "warning";
    if (entity.kind !== "character") continue;
    const patterns = buildPatterns(entity.name);

    for (const fact of entity.facts) {
      if (fact.key === "location") {
        diagnostics.push(...locationDiagnostics(text, quoted, entity, fact.value.trim(), severity));
        continue;
      }
      if (fact.key === "injury") {
        diagnostics.push(...injuryDiagnostics(text, quoted, entity, fact.value.trim(), severity));
        continue;
      }
      if (fact.key === "possession") {
        diagnostics.push(...possessionDiagnostics(text, quoted, entity, fact.value.trim(), severity));
        continue;
      }
      if (fact.key === "knowledge") {
        diagnostics.push(...knowledgeDiagnostics(text, quoted, entity, fact.value.trim(), severity));
        continue;
      }
      if (fact.key !== "eyes" && fact.key !== "hair" && fact.key !== "age") continue;
      const expected = fact.value.trim();
      if (!expected || (fact.key !== "age" && !isColorPhrase(expected))) continue;

      // Compute a comparable expected value up front; skip when it cannot be
      // understood (non-numeric age, unrecognised colour).
      const expectedBase = fact.key === "age" ? normalizeAge(expected) : baseColor(expected);
      if (expectedBase === null) continue;

      for (const pattern of patterns) {
        if (pattern.key !== fact.key) continue;
        for (const match of text.matchAll(pattern.re)) {
          const captured = match[1];
          if (captured === undefined) continue;

          // Restrict a colour capture to its leading colour phrase so trailing
          // prose ("in the light", "as she entered") is not mistaken for part
          // of the colour. Age captures are already a bare integer.
          const actual = fact.key === "age" ? captured : colorPhrase(captured);
          if (actual === null || quoted[match.index]) continue;
          if (actual !== captured && !match[0].endsWith(captured)) continue;

          const from = match.index + match[0].lastIndexOf(captured);
          const to = from + actual.length;
          if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;

          const actualBase = fact.key === "age" ? normalizeAge(actual) : baseColor(actual);
          if (fact.key !== "age" && !isColorPhrase(actual)) continue;
          if (actualBase === null) continue;

          const conflicts =
            fact.key === "age" ? actualBase !== expectedBase : hueOf(actualBase) !== hueOf(expectedBase);
          if (!conflicts) continue;

          diagnostics.push({
            entityId: entity.id,
            version: entity.version,
            key: fact.key,
            from,
            to,
            actual,
            expected,
            evidence: evidenceFor(text, from),
            message: `${entity.name} — canon ${KEY_LABEL[fact.key]} is “${expected}”, but the text says “${actual}”.`,
            resolution: `Replace “${actual}” with “${expected}”.`,
            severity,
            confidence: round(pattern.confidence),
          });
        }
      }
    }
  }

  diagnostics.sort((a, b) => a.from - b.from || a.to - b.to);
  return diagnostics;
}

function evidenceFor(text: string, from: number): string {
  const [start, end] = sentenceBounds(text, from);
  const left = Math.max(start, from - 105);
  const right = Math.min(end, from + 92);
  const excerpt = text.slice(left, right).replace(/\s+/g, " ").trim();
  return (left > start ? "…" : "") + excerpt + (right < end ? "…" : "");
}

// ---------------------------------------------------------------------------
// New tracked keys: location, injury, possession, knowledge
// ---------------------------------------------------------------------------

function makeDiagnostic(
  entity: Canon,
  key: Diagnostic["key"],
  from: number,
  to: number,
  actual: string,
  expected: string,
  severity: "warning" | "error",
  confidence: number,
  text: string,
): Diagnostic {
  return {
    entityId: entity.id,
    version: entity.version,
    key,
    from,
    to,
    actual,
    expected,
    evidence: evidenceFor(text, from),
    message: `${entity.name} — canon ${KEY_LABEL[key]} is “${expected}”, but the text says “${actual}”.`,
    resolution: `Replace “${actual}” with “${expected}”.`,
    severity,
    confidence: round(confidence),
  };
}

function locationDiagnostics(
  text: string,
  quoted: Uint8Array,
  entity: Canon,
  expected: string,
  severity: "warning" | "error",
): Diagnostic[] {
  const result: Diagnostic[] = [];
  const expectedNorm = normalizePlace(expected);
  if (!expectedNorm) return result;
  const { N, B } = nameAffixes(entity.name);
  const verbs = Array.from(LOCATION_VERBS).join("|");
  const preps = Array.from(LOCATION_PREPS).join("|");
  const place = `(${CAP_WORD}(?:\\s+${CAP_WORD})?)`;
  const re = new RegExp(`${N}${B}\\s+(?:${verbs})\\s+(?:${preps})\\s+(?:the\\s+)?${place}${B}`, "gu");
  for (const match of text.matchAll(re)) {
    const captured = match[1];
    if (captured === undefined) continue;
    if (quoted[match.index]) continue;
    const from = match.index + match[0].lastIndexOf(captured);
    const to = from + captured.length;
    if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
    if (normalizePlace(captured) === expectedNorm) continue;
    const [sStart, sEnd] = sentenceBounds(text, from);
    if (LOCATION_GUARD.test(text.slice(sStart, sEnd))) continue;
    result.push(makeDiagnostic(entity, "location", from, to, captured, expected, severity, 0.9, text));
  }
  return result;
}

function injuryDiagnostics(
  text: string,
  quoted: Uint8Array,
  entity: Canon,
  value: string,
  severity: "warning" | "error",
): Diagnostic[] {
  const result: Diagnostic[] = [];
  const { N, B, POSS } = nameAffixes(entity.name);
  const { side: canonSide, part: canonPart } = parseInjury(value);

  if (canonSide !== null && canonPart !== null) {
    const part = canonPart;
    const patterns = [
      new RegExp(`${N}${POSS}${B}\\s+${INJ_BEFORE}\\s+${SIDE}\\s+${part}${B}`, "gu"),
      new RegExp(
        `${N}${POSS}${B}\\s+${SIDE}\\s+${part}\\s+(?:was|is|were|are|had|got|has|gets)\\s+${INJ_AFTER}`,
        "gu",
      ),
      new RegExp(
        `${N}${B}\\s+[\\p{L}'’\\-]+\\s+(?:her|his)\\s+${INJ_BEFORE}\\s+${SIDE}\\s+${part}${B}`,
        "gu",
      ),
    ];
    for (const re of patterns) {
      for (const match of text.matchAll(re)) {
        const sideText = match[1];
        if (sideText === undefined) continue;
        const side = sideText.toLowerCase();
        if (side !== "left" && side !== "right") continue;
        if (side === canonSide) continue;
        if (quoted[match.index]) continue;
        const from = match.index + match[0].lastIndexOf(sideText);
        const to = from + sideText.length;
        if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
        const expected = matchCasing(sideText, canonSide);
        result.push(
          makeDiagnostic(entity, "injury", from, to, sideText, expected, severity, 0.95, text),
        );
      }
    }
  }

  if (establishesInjury(value)) {
    const re = new RegExp(
      `${N}${B}\\s+(?:was|is|were|are|remained|seemed|looked|appeared)\\s+\\b(uninjured)\\b`,
      "gu",
    );
    for (const match of text.matchAll(re)) {
      const captured = match[1];
      if (captured === undefined) continue;
      if (quoted[match.index]) continue;
      const from = match.index + match[0].lastIndexOf(captured);
      const to = from + captured.length;
      if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
      result.push(makeDiagnostic(entity, "injury", from, to, captured, "injured", severity, 0.9, text));
    }
  }

  return result;
}

function possessionDiagnostics(
  text: string,
  quoted: Uint8Array,
  entity: Canon,
  value: string,
  severity: "warning" | "error",
): Diagnostic[] {
  const result: Diagnostic[] = [];
  const { N, B, POSS } = nameAffixes(entity.name);
  const { material: canonMat, word: canonWord, noun } = parsePossession(value);

  if (canonMat !== null && canonWord !== null && noun !== null) {
    const word = "[\\p{L}][\\p{L}\\p{M}'’\\-]*";
    const nounRe = escapeRegex(noun);
    const patterns = [
      new RegExp(`${N}${POSS}${B}\\s+(${word})\\s+${nounRe}${B}`, "gu"),
      new RegExp(
        `${N}${B}\\s+(?:[\\p{L}'’\\-]+\\s+){1,2}(?:her|his)\\s+(${word})\\s+${nounRe}${B}`,
        "gu",
      ),
    ];
    for (const re of patterns) {
      for (const match of text.matchAll(re)) {
        const captured = match[1];
        if (captured === undefined) continue;
        const material = captured.toLowerCase();
        if (!MATERIALS.has(material)) continue;
        if (hueOf(material) === hueOf(canonMat)) continue;
        if (quoted[match.index]) continue;
        const from = match.index + match[0].lastIndexOf(captured);
        const to = from + captured.length;
        if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
        result.push(
          makeDiagnostic(entity, "possession", from, to, captured, canonWord, severity, 0.9, text),
        );
      }
    }
  }

  if (value.trim().toLowerCase() === "unarmed") {
    const re = new RegExp(
      `${N}${B}\\s+(?:was|is|were|are|stood|remained|seemed|looked|appeared)\\s+\\b(armed)\\b`,
      "gu",
    );
    for (const match of text.matchAll(re)) {
      const captured = match[1];
      if (captured === undefined) continue;
      if (quoted[match.index]) continue;
      const from = match.index + match[0].lastIndexOf(captured);
      const to = from + captured.length;
      if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
      result.push(
        makeDiagnostic(entity, "possession", from, to, captured, "unarmed", severity, 0.9, text),
      );
    }
  }

  return result;
}

function knowledgeDiagnostics(
  text: string,
  quoted: Uint8Array,
  entity: Canon,
  value: string,
  severity: "warning" | "error",
): Diagnostic[] {
  const result: Diagnostic[] = [];
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  const { N, B } = nameAffixes(entity.name);

  let topic: string | null = null;
  let direction: "unaware" | "aware" | null = null;
  if (lower.startsWith("unaware of ")) {
    direction = "unaware";
    topic = trimmed.slice("unaware of ".length).trim();
  } else if (lower.startsWith("does not know ")) {
    direction = "unaware";
    topic = trimmed.slice("does not know ".length).trim();
  } else if (lower.startsWith("knows ")) {
    direction = "aware";
    topic = trimmed.slice("knows ".length).trim();
  }
  if (!topic || direction === null) return result;
  const base = topic.replace(/^the\s+/i, "");
  if (!base) return result;
  const topicRe = escapeRegex(base);

  if (direction === "unaware") {
    const re = new RegExp(`${N}${B}\\s+(knew|knows)\\s+(?:about\\s+)?(?:the\\s+)?${topicRe}${B}`, "gu");
    for (const match of text.matchAll(re)) {
      const captured = match[1];
      if (captured === undefined) continue;
      if (quoted[match.index]) continue;
      const from = match.index + match[0].lastIndexOf(captured);
      const to = from + captured.length;
      if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
      const expected = captured === "knew" ? "did not know" : "does not know";
      result.push(
        makeDiagnostic(entity, "knowledge", from, to, captured, expected, severity, 0.95, text),
      );
    }
  } else {
    const re = new RegExp(
      `${N}${B}\\s+(did\\s+not\\s+know|didn['’]t\\s+know)\\s+(?:about\\s+)?(?:the\\s+)?${topicRe}${B}`,
      "gu",
    );
    for (const match of text.matchAll(re)) {
      const captured = match[1];
      if (captured === undefined) continue;
      if (quoted[match.index]) continue;
      const from = match.index + match[0].lastIndexOf(captured);
      const to = from + captured.length;
      if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
      result.push(makeDiagnostic(entity, "knowledge", from, to, captured, "knew", severity, 0.95, text));
    }
  }

  return result;
}

export function matchesCanonFact(fact: Fact, key: Diagnostic["key"], expected: string): boolean {
  if (fact.key !== key) return false;
  const value = fact.value.trim();
  if (value === expected) return true;
  switch (key) {
    case "injury": {
      const { side } = parseInjury(value);
      if (side !== null && expected.toLowerCase() === side) return true;
      return establishesInjury(value) && expected === "injured";
    }
    case "possession": {
      const { word } = parsePossession(value);
      if (word !== null && expected === word) return true;
      return value.toLowerCase() === "unarmed" && expected === "unarmed";
    }
    case "knowledge": {
      const lower = value.toLowerCase();
      if (lower.startsWith("unaware of ") || lower.startsWith("does not know ")) {
        return expected === "did not know" || expected === "does not know";
      }
      if (lower.startsWith("knows ")) return expected === "knew";
      return false;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Replacement
// ---------------------------------------------------------------------------

interface Mark {
  type: "bold" | "italic";
  from: number;
  to: number;
}

function mapMarks(
  marks: readonly Mark[],
  from: number,
  to: number,
  replacement: string,
  delta: number,
): Mark[] {
  const mapped: Mark[] = [];
  for (const mark of marks) {
    let next: Mark;
    if (mark.to <= from) {
      next = { type: mark.type, from: mark.from, to: mark.to };
    } else if (mark.from >= to) {
      next = { type: mark.type, from: mark.from + delta, to: mark.to + delta };
    } else {
      // Overlapping the replaced span: keep the side outside the edit and
      // extend the other side to cover the replacement.
      next = {
        type: mark.type,
        from: Math.min(mark.from, from),
        to: mark.to > to ? mark.to + delta : from + replacement.length,
      };
    }
    if (next.to <= next.from) continue; // collapsed entirely
    mapped.push(next);
  }
  // Merge any same-type marks that the mapping pulled together, preserving
  // the manuscript's non-overlap invariant.
  const last: Partial<Record<Mark["type"], Mark>> = {};
  const merged: Mark[] = [];
  for (const mark of mapped) {
    const prev = last[mark.type];
    if (prev && mark.from < prev.to) {
      prev.to = Math.max(prev.to, mark.to);
    } else {
      const copy = { type: mark.type, from: mark.from, to: mark.to };
      merged.push(copy);
      last[mark.type] = copy;
    }
  }
  return merged;
}

export function applyReplacement(
  doc: Manuscript,
  diagnostic: Diagnostic,
  replacement: string,
): Manuscript {
  const { from, to, actual } = diagnostic;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to <= from ||
    to > doc.text.length
  ) {
    return doc;
  }
  // Guard against stale diagnostics whose offsets no longer point at the text
  // they were computed from.
  if (doc.text.slice(from, to) !== actual) {
    return doc;
  }
  const text = doc.text.slice(0, from) + replacement + doc.text.slice(to);
  const delta = replacement.length - (to - from);
  const marks = mapMarks(doc.marks, from, to, replacement, delta);
  return { text, marks };
}

/** Carry an author's exception only while its exact, unambiguous assertion and canon version survive. */
export function matchExceptions<T extends { entityId: string; version: number; from: number }>(
  before: string,
  after: string,
  entries: readonly T[],
  findings: readonly Diagnostic[],
) {
  const matches = new Map<Diagnostic, T>();
  if (!entries.length || !findings.length) return matches;
  const key = (entry: Pick<T, "entityId" | "version" | "from">) =>
    `${entry.entityId}:${entry.version}:${entry.from}`;
  const indexed = new Map(findings.map((item) => [key(item), item]));
  for (const original of entries) {
    let from = original.from;
    if (before !== after) {
      const [start, end] = sentenceBounds(before, from);
      const sentence = before.slice(start, end).trim();
      if (!sentence) continue;
      const previous = before.indexOf(sentence);
      const next = after.indexOf(sentence);
      if (
        next < 0 ||
        previous < start ||
        previous > from ||
        previous !== before.lastIndexOf(sentence) ||
        next !== after.lastIndexOf(sentence)
      )
        continue;
      from += next - previous;
      const [left, right] = sentenceBounds(after, from);
      if (after.slice(left, right).trim() !== sentence) continue;
    }
    const current = indexed.get(key({ ...original, from }));
    if (current) matches.set(current, original);
  }
  return matches;
}
