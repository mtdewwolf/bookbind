import { z } from "zod";
import { type Format, formats, wordCount } from "./index";

// ---------------------------------------------------------------------------
// Public schema and types
// ---------------------------------------------------------------------------

export const proseCategories = ["rhythm", "repetition", "filtering", "clutter"] as const;

export const proseNote = z.strictObject({
  id: z.string().min(1).max(120),
  category: z.enum(proseCategories),
  from: z.int().nonnegative(),
  to: z.int().positive(),
  excerpt: z.string().min(1).max(400),
  message: z.string().min(1).max(400),
  suggestion: z.string().min(1).max(400),
});

export const proseMetrics = z.strictObject({
  words: z.int().nonnegative(),
  sentences: z.int().nonnegative(),
  avgSentenceWords: z.number().nonnegative(),
  shortestSentence: z.int().nonnegative(),
  longestSentence: z.int().nonnegative(),
  lengthSpread: z.number().nonnegative(),
  dialogueShare: z.number().min(0).max(1),
});

export const proseReport = z.strictObject({
  metrics: proseMetrics,
  notes: z.array(proseNote).max(60),
});

export type ProseCategory = (typeof proseCategories)[number];
export type ProseNote = z.infer<typeof proseNote>;
export type ProseMetrics = z.infer<typeof proseMetrics>;
export type ProseReport = z.infer<typeof proseReport>;
export type ProseOptions = { format?: Format; maxNotes?: number };

// ---------------------------------------------------------------------------
// Deterministic editorial vocabularies
//
// This module is intentionally conservative. It only looks for a small set of
// observable prose habits in narration and never grades the manuscript or
// tries to detect authorship. Every finding is advisory and carries exact
// UTF-16 offsets so the editor can highlight it.
// ---------------------------------------------------------------------------

const STOPWORDS = new Set<string>([
  "a",
  "about",
  "above",
  "across",
  "after",
  "afterwards",
  "again",
  "against",
  "all",
  "almost",
  "alone",
  "along",
  "already",
  "also",
  "although",
  "always",
  "am",
  "among",
  "an",
  "and",
  "another",
  "any",
  "anybody",
  "anyhow",
  "anyone",
  "anything",
  "anyway",
  "anywhere",
  "are",
  "around",
  "as",
  "at",
  "back",
  "be",
  "became",
  "because",
  "become",
  "becomes",
  "becoming",
  "been",
  "before",
  "beforehand",
  "behind",
  "being",
  "below",
  "beside",
  "besides",
  "between",
  "beyond",
  "both",
  "but",
  "by",
  "can",
  "cannot",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "done",
  "down",
  "during",
  "each",
  "either",
  "else",
  "elsewhere",
  "enough",
  "even",
  "ever",
  "every",
  "everybody",
  "everyone",
  "everything",
  "everywhere",
  "except",
  "few",
  "first",
  "for",
  "former",
  "formerly",
  "from",
  "further",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hereafter",
  "hereby",
  "herein",
  "hereupon",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "however",
  "i",
  "if",
  "in",
  "indeed",
  "into",
  "is",
  "it",
  "its",
  "itself",
  "just",
  "last",
  "latter",
  "latterly",
  "least",
  "less",
  "many",
  "may",
  "me",
  "meanwhile",
  "might",
  "mine",
  "more",
  "moreover",
  "most",
  "mostly",
  "much",
  "must",
  "my",
  "myself",
  "name",
  "namely",
  "neither",
  "never",
  "nevertheless",
  "next",
  "no",
  "nobody",
  "none",
  "noone",
  "nor",
  "not",
  "nothing",
  "now",
  "nowhere",
  "of",
  "off",
  "often",
  "on",
  "once",
  "one",
  "only",
  "onto",
  "or",
  "other",
  "others",
  "otherwise",
  "our",
  "ours",
  "ourselves",
  "out",
  "over",
  "own",
  "per",
  "perhaps",
  "please",
  "quite",
  "rather",
  "really",
  "same",
  "say",
  "see",
  "seem",
  "seemed",
  "seeming",
  "seems",
  "several",
  "she",
  "should",
  "since",
  "so",
  "some",
  "somebody",
  "somehow",
  "someone",
  "something",
  "sometime",
  "sometimes",
  "somewhere",
  "still",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "themselves",
  "then",
  "thence",
  "there",
  "thereafter",
  "thereby",
  "therefore",
  "therein",
  "thereupon",
  "these",
  "they",
  "this",
  "those",
  "though",
  "through",
  "throughout",
  "thus",
  "to",
  "together",
  "too",
  "toward",
  "towards",
  "under",
  "until",
  "up",
  "upon",
  "us",
  "very",
  "via",
  "was",
  "we",
  "well",
  "were",
  "what",
  "whatever",
  "when",
  "whence",
  "whenever",
  "where",
  "whereafter",
  "whereas",
  "whereby",
  "wherein",
  "whereupon",
  "wherever",
  "whether",
  "which",
  "while",
  "whither",
  "who",
  "whoever",
  "whole",
  "whom",
  "whose",
  "why",
  "will",
  "with",
  "within",
  "without",
  "would",
  "yet",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

const ABBREVIATIONS = new Set<string>([
  "adm",
  "approx",
  "assn",
  "capt",
  "cmdr",
  "col",
  "dept",
  "det",
  "dr",
  "est",
  "etc",
  "fig",
  "ft",
  "gen",
  "gov",
  "hon",
  "jr",
  "lt",
  "maj",
  "mr",
  "mrs",
  "ms",
  "mt",
  "no",
  "pres",
  "prof",
  "rev",
  "sgt",
  "sr",
  "st",
  "univ",
  "vol",
  "vs",
]);

const JUST_BLOCKED = new Set<string>([
  "a",
  "about",
  "above",
  "across",
  "after",
  "again",
  "against",
  "all",
  "almost",
  "along",
  "already",
  "also",
  "although",
  "an",
  "and",
  "another",
  "any",
  "anybody",
  "anyone",
  "anything",
  "anywhere",
  "around",
  "as",
  "at",
  "back",
  "because",
  "before",
  "behind",
  "below",
  "beside",
  "besides",
  "between",
  "beyond",
  "both",
  "but",
  "by",
  "down",
  "during",
  "each",
  "either",
  "else",
  "even",
  "ever",
  "every",
  "everybody",
  "everyone",
  "everything",
  "everywhere",
  "few",
  "for",
  "from",
  "half",
  "he",
  "her",
  "here",
  "hers",
  "herself",
  "him",
  "himself",
  "his",
  "how",
  "however",
  "i",
  "if",
  "in",
  "inside",
  "into",
  "it",
  "its",
  "itself",
  "just",
  "less",
  "like",
  "many",
  "me",
  "mine",
  "more",
  "most",
  "much",
  "my",
  "myself",
  "neither",
  "never",
  "no",
  "nobody",
  "none",
  "nor",
  "not",
  "nothing",
  "now",
  "of",
  "off",
  "on",
  "once",
  "one",
  "only",
  "onto",
  "or",
  "other",
  "others",
  "our",
  "ours",
  "ourselves",
  "out",
  "outside",
  "over",
  "so",
  "some",
  "somebody",
  "someone",
  "something",
  "sometimes",
  "somewhere",
  "still",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "though",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "upon",
  "us",
  "what",
  "whatever",
  "when",
  "where",
  "whether",
  "which",
  "while",
  "who",
  "whom",
  "whose",
  "why",
  "with",
  "within",
  "without",
  "yet",
  "you",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

const JUST_VERB_ADJ = new Set<string>([
  "able",
  "afraid",
  "agree",
  "alone",
  "angry",
  "answer",
  "appear",
  "arrive",
  "ask",
  "aware",
  "bad",
  "beautiful",
  "began",
  "believe",
  "belong",
  "better",
  "big",
  "bored",
  "brave",
  "break",
  "bright",
  "bring",
  "broke",
  "broken",
  "brought",
  "build",
  "built",
  "busy",
  "buy",
  "call",
  "calm",
  "careful",
  "carry",
  "catch",
  "caught",
  "certain",
  "change",
  "cheap",
  "choose",
  "chose",
  "clean",
  "clear",
  "close",
  "cold",
  "come",
  "comfortable",
  "confused",
  "continue",
  "crazy",
  "cry",
  "curious",
  "cut",
  "dark",
  "dead",
  "decide",
  "deep",
  "die",
  "different",
  "difficult",
  "dirty",
  "discover",
  "do",
  "draw",
  "drank",
  "dream",
  "drink",
  "drive",
  "drop",
  "drove",
  "dry",
  "early",
  "easy",
  "eat",
  "empty",
  "enjoy",
  "enough",
  "excited",
  "explain",
  "fair",
  "fall",
  "false",
  "fast",
  "feel",
  "fell",
  "felt",
  "fight",
  "find",
  "fine",
  "finish",
  "flat",
  "fly",
  "forget",
  "forgive",
  "found",
  "free",
  "fresh",
  "full",
  "funny",
  "gave",
  "get",
  "give",
  "glad",
  "go",
  "good",
  "got",
  "great",
  "green",
  "grow",
  "happen",
  "happy",
  "hard",
  "hate",
  "have",
  "hear",
  "heard",
  "heavy",
  "held",
  "help",
  "hide",
  "honest",
  "hope",
  "hot",
  "hug",
  "hungry",
  "hurry",
  "hurt",
  "imagine",
  "important",
  "interested",
  "jealous",
  "keep",
  "kept",
  "kill",
  "kind",
  "know",
  "late",
  "laugh",
  "lazy",
  "learn",
  "leave",
  "left",
  "let",
  "lie",
  "light",
  "like",
  "listen",
  "little",
  "live",
  "lonely",
  "long",
  "look",
  "lose",
  "loud",
  "love",
  "low",
  "lucky",
  "mad",
  "make",
  "mean",
  "meant",
  "meet",
  "met",
  "move",
  "nervous",
  "new",
  "nice",
  "notice",
  "offer",
  "old",
  "open",
  "pay",
  "perfect",
  "plain",
  "play",
  "pleasant",
  "point",
  "poor",
  "pretty",
  "proud",
  "pull",
  "push",
  "put",
  "quiet",
  "reach",
  "read",
  "ready",
  "real",
  "red",
  "remember",
  "reply",
  "rest",
  "return",
  "rich",
  "ride",
  "right",
  "ring",
  "rough",
  "run",
  "sad",
  "safe",
  "same",
  "say",
  "scared",
  "see",
  "seem",
  "sell",
  "send",
  "serious",
  "shake",
  "share",
  "sharp",
  "short",
  "shout",
  "show",
  "shut",
  "shy",
  "sick",
  "silent",
  "simple",
  "sing",
  "sit",
  "sleep",
  "slow",
  "small",
  "smart",
  "smile",
  "soft",
  "sorry",
  "speak",
  "special",
  "spend",
  "stand",
  "start",
  "stay",
  "stop",
  "strange",
  "strong",
  "study",
  "stupid",
  "sure",
  "sweet",
  "take",
  "talk",
  "tall",
  "teach",
  "tell",
  "terrible",
  "thick",
  "thin",
  "think",
  "thirsty",
  "throw",
  "tired",
  "touch",
  "true",
  "try",
  "turn",
  "ugly",
  "understand",
  "unhappy",
  "upset",
  "use",
  "visit",
  "wait",
  "wake",
  "walk",
  "want",
  "warm",
  "watch",
  "weak",
  "wear",
  "weird",
  "wet",
  "white",
  "whole",
  "wide",
  "wild",
  "win",
  "wise",
  "wish",
  "wonder",
  "wonderful",
  "work",
  "worry",
  "worse",
  "worst",
  "write",
  "wrong",
  "young",
]);

const FILTERING_PATTERN =
  /\b(?:(?:saw|noticed|realized|realised|felt|heard|sensed|observed|watched|found|discovered|knew|thought|decided)\s+that|felt\s+(?:herself|himself|myself|yourself|itself|ourselves|themselves)|heard\s+the\s+sound\s+of|(?:smelled|smelt)\s+the\s+(?:smell|scent)\s+of|felt\s+the\s+(?:sensation|feeling)\s+of|could\s+(?:see|hear|feel|smell|taste|sense|tell))\b/giu;

const CLUTTER_PATTERN = /\b(?:suddenly|literally|somehow)\b|\bvery\s+[\p{L}][\p{L}'’-]*/giu;

// Candidate generation keeps a generous prefix of each rule's findings. The
// final report only ever contains the earliest non-overlapping notes, so this
// bounds work on large repetitive scenes without changing the capped result.
const RULE_CANDIDATE_LIMIT = 320;

// ---------------------------------------------------------------------------
// Text scanning utilities
// ---------------------------------------------------------------------------

type Range = { from: number; to: number };

type WordToken = {
  text: string;
  norm: string;
  letters: number;
  from: number;
  to: number;
  index: number;
  sentence: number;
  dialogue: boolean;
};

type Sentence = {
  from: number;
  to: number;
  words: number;
  tokens: WordToken[];
};

const WORD_PATTERN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, Math.max(1, max));
}

function buildDialogueRanges(text: string): Range[] {
  const ranges: Range[] = [];
  let straightStart: number | null = null;
  let curlyStart: number | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (straightStart === null) {
        straightStart = i;
      } else {
        if (i > straightStart + 1) ranges.push({ from: straightStart + 1, to: i });
        straightStart = null;
      }
    } else if (ch === "“") {
      if (curlyStart === null) curlyStart = i;
    } else if (ch === "”") {
      if (curlyStart !== null) {
        if (i > curlyStart + 1) ranges.push({ from: curlyStart + 1, to: i });
        curlyStart = null;
      }
    }
  }
  if (straightStart !== null && text.length > straightStart + 1) {
    ranges.push({ from: straightStart + 1, to: text.length });
  }
  if (curlyStart !== null && text.length > curlyStart + 1) {
    ranges.push({ from: curlyStart + 1, to: text.length });
  }
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Range[] = [];
  for (const range of ranges) {
    if (range.to <= range.from) continue;
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      if (range.to > last.to) last.to = range.to;
    } else {
      merged.push({ from: range.from, to: range.to });
    }
  }
  return merged;
}

function firstRangeWithEndAfter(ranges: readonly Range[], position: number): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (range !== undefined && range.to <= position) low = mid + 1;
    else high = mid;
  }
  return low;
}

function inDialogue(ranges: readonly Range[], position: number): boolean {
  const i = firstRangeWithEndAfter(ranges, position);
  const range = ranges[i];
  return range !== undefined && range.from <= position && position < range.to;
}

function overlapsDialogue(ranges: readonly Range[], from: number, to: number): boolean {
  const i = firstRangeWithEndAfter(ranges, from);
  const range = ranges[i];
  return range !== undefined && range.from < to;
}

function trimSpan(text: string, from: number, to: number): Range {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(text.charAt(start))) start++;
  while (end > start && /\s/.test(text.charAt(end - 1))) end--;
  return { from: start, to: end };
}

function splitSentences(text: string): Range[] {
  const spans: Range[] = [];
  const length = text.length;
  let start = 0;
  const punctuation = /[.!?…]/g;
  let match = punctuation.exec(text);

  while (match !== null) {
    const i = match.index;
    const ch = match[0];

    // Consume a punctuation run. Runs of dots or a unicode ellipsis are
    // treated as a single ellipsis marker, never as several sentences.
    let j = i;
    let ellipsis = false;
    if (ch === "…") {
      j = i + 1;
      while (j < length && text.charAt(j) === "…") j++;
      ellipsis = true;
    } else if (ch === "." && text.charAt(i + 1) === ".") {
      j = i + 1;
      while (j < length && text.charAt(j) === ".") j++;
      ellipsis = true;
    } else {
      j = i + 1;
      while (j < length) {
        const next = text.charAt(j);
        if (next !== "." && next !== "!" && next !== "?") break;
        j++;
      }
      const run = text.slice(i, j);
      if (/^\.+$/.test(run) && run.length > 1) ellipsis = true;
    }
    if (j > punctuation.lastIndex) punctuation.lastIndex = j;

    // Include trailing closing quotes/brackets in the sentence.
    let k = j;
    while (k < length && /["'”’»)\]]/.test(text.charAt(k))) k++;

    // A boundary must be followed by whitespace or the end of the text.
    if (k < length && !/\s/.test(text.charAt(k))) {
      match = punctuation.exec(text);
      continue;
    }

    if (!ellipsis && ch === ".") {
      const before = text.slice(Math.max(0, i - 32), i);
      const wordMatch = before.match(/([\p{L}\p{N}]+)$/u);
      const previousWord = wordMatch?.[1] ?? "";
      if (previousWord) {
        if (ABBREVIATIONS.has(previousWord.toLowerCase())) {
          match = punctuation.exec(text);
          continue;
        }
        if (previousWord.length === 1 && /^\p{Lu}$/u.test(previousWord)) {
          match = punctuation.exec(text);
          continue;
        }
      }
    }

    // Lowercase continuation after the mark is almost always an abbreviation,
    // decimal, or unfinished ellipsis rather than a new sentence.
    let lookahead = k;
    while (lookahead < length && /\s/.test(text.charAt(lookahead))) lookahead++;
    if (lookahead < length && /\p{Ll}/u.test(text.charAt(lookahead))) {
      match = punctuation.exec(text);
      continue;
    }

    spans.push({ from: start, to: k });
    start = k;
    match = punctuation.exec(text);
  }

  if (start < length) spans.push({ from: start, to: length });

  const result: Range[] = [];
  for (const span of spans) {
    const trimmed = trimSpan(text, span.from, span.to);
    if (trimmed.to <= trimmed.from) continue;
    if (!/[\p{L}\p{N}]/u.test(text.slice(trimmed.from, trimmed.to))) continue;
    result.push(trimmed);
  }
  return result;
}

function countLetters(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) count++;
    else if (code > 127) return value.replace(/[^\p{L}]/gu, "").length;
  }
  return count;
}

function tokenize(text: string, dialogueRanges: readonly Range[]): WordToken[] {
  const tokens: WordToken[] = [];
  const pattern = new RegExp(WORD_PATTERN.source, WORD_PATTERN.flags);
  const hasDialogue = dialogueRanges.length > 0;
  let match = pattern.exec(text);
  while (match !== null) {
    const raw = match[0];
    const from = match.index;
    const lower = raw.toLowerCase();
    tokens.push({
      text: raw,
      norm: raw.includes("’") ? lower.replace(/’/g, "'") : lower,
      letters: countLetters(raw),
      from,
      to: from + raw.length,
      index: tokens.length,
      sentence: -1,
      dialogue: hasDialogue ? inDialogue(dialogueRanges, from) : false,
    });
    match = pattern.exec(text);
  }
  return tokens;
}

function buildSentences(
  text: string,
  spans: readonly Range[],
  tokens: readonly WordToken[],
): Sentence[] {
  const sentences: Sentence[] = spans.map((span) => ({
    from: span.from,
    to: span.to,
    words: 0,
    tokens: [],
  }));
  let s = 0;
  for (const token of tokens) {
    while (s < sentences.length) {
      const candidate = sentences[s];
      if (candidate === undefined || token.from < candidate.to) break;
      s++;
    }
    const sentence = sentences[s];
    if (sentence === undefined) break;
    if (token.from >= sentence.from && token.from < sentence.to) {
      token.sentence = s;
      sentence.tokens.push(token);
    }
  }

  const whitespacePattern = /\S+/gu;
  let whitespaceToken = whitespacePattern.exec(text);
  s = 0;
  while (whitespaceToken !== null) {
    const position = whitespaceToken.index;
    while (s < sentences.length) {
      const candidate = sentences[s];
      if (candidate === undefined || position < candidate.to) break;
      s++;
    }
    const sentence = sentences[s];
    if (sentence !== undefined && position >= sentence.from && position < sentence.to) {
      sentence.words++;
    }
    whitespaceToken = whitespacePattern.exec(text);
  }
  return sentences;
}

function makeNote(
  text: string,
  category: ProseCategory,
  from: number,
  to: number,
  message: string,
  suggestion: string,
): ProseNote | null {
  const length = text.length;
  const start = Math.max(0, Math.min(from, length));
  let end = Math.max(start, Math.min(to, length));
  if (end <= start) return null;
  if (end - start > 400) {
    end = start + 400;
    // Avoid splitting a surrogate pair at the truncation boundary.
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end > start + 1) end--;
  }
  const excerpt = text.slice(start, end);
  if (excerpt.length === 0) return null;
  return {
    id: `${category}:${start}:${end}`,
    category,
    from: start,
    to: end,
    excerpt,
    message: clip(message, 400),
    suggestion: clip(suggestion, 400),
  };
}

type RawNote = {
  category: ProseCategory;
  from: number;
  to: number;
  message: string;
  suggestion: string;
};

function addRawNote(
  candidates: RawNote[],
  category: ProseCategory,
  from: number,
  to: number,
  message: string,
  suggestion: string,
): void {
  if (to > from) candidates.push({ category, from, to, message, suggestion });
}

function isJustVerbOrAdjective(word: string): boolean {
  if (JUST_BLOCKED.has(word)) return false;
  if (JUST_VERB_ADJ.has(word)) return true;
  if (word.length <= 2) return false;
  return /(?:ed|ing|ful|less|ous|ive|able|ible)$/.test(word);
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export function analyzeProse(text: string, options?: ProseOptions): ProseReport {
  const format =
    options?.format !== undefined && formats.includes(options.format) ? options.format : undefined;
  const requestedLimit = options?.maxNotes ?? 40;
  const maxNotes = Math.min(
    Math.max(0, Number.isFinite(requestedLimit) ? Math.trunc(requestedLimit) : 40),
    60,
  );

  if (text.trim().length === 0) {
    return {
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
    };
  }

  const words = wordCount(text);
  const dialogueRanges = buildDialogueRanges(text);
  const tokens = tokenize(text, dialogueRanges);
  const spans = splitSentences(text);
  const sentences = buildSentences(text, spans, tokens);

  // Metrics -----------------------------------------------------------------
  const sentenceWordCounts = sentences.map((sentence) => sentence.words);
  const sentenceCount = sentenceWordCounts.length;
  const totalSentenceWords = sentenceWordCounts.reduce((sum, count) => sum + count, 0);
  const avgSentenceWords = sentenceCount === 0 ? 0 : round(totalSentenceWords / sentenceCount, 1);
  let shortestSentence = 0;
  let longestSentence = 0;
  let lengthSpread = 0;
  if (sentenceCount > 0) {
    shortestSentence = Math.min(...sentenceWordCounts);
    longestSentence = Math.max(...sentenceWordCounts);
    const mean = totalSentenceWords / sentenceCount;
    const variance =
      sentenceWordCounts.reduce((sum, count) => sum + (count - mean) ** 2, 0) / sentenceCount;
    lengthSpread = round(Math.sqrt(variance), 1);
  }

  let dialogueWords = 0;
  for (const range of dialogueRanges) dialogueWords += wordCount(text.slice(range.from, range.to));
  const dialogueShare = words === 0 ? 0 : Math.min(1, Math.max(0, round(dialogueWords / words, 2)));

  const candidates: RawNote[] = [];

  // Rhythm ------------------------------------------------------------------
  if (format !== "Poetry") {
    let runWord = "";
    let runCount = 0;
    let rhythmNotes = 0;
    for (const sentence of sentences) {
      if (rhythmNotes >= RULE_CANDIDATE_LIMIT) break;
      const hasNarration = sentence.tokens.some((token) => !token.dialogue);
      if (!hasNarration) {
        runWord = "";
        runCount = 0;
        continue;
      }
      const first = sentence.tokens[0];
      if (!first || first.dialogue) {
        runWord = "";
        runCount = 0;
        continue;
      }
      if (first.norm === runWord) runCount++;
      else {
        runWord = first.norm;
        runCount = 1;
      }
      if (runCount >= 3) {
        addRawNote(
          candidates,
          "rhythm",
          first.from,
          first.to,
          "Three or more consecutive sentences open with the same word.",
          "Consider varying sentence openings so the rhythm feels less repetitive.",
        );
        rhythmNotes++;
      }
    }

    const cadenceWindow: Sentence[] = [];
    rhythmNotes = 0;
    for (const sentence of sentences) {
      if (rhythmNotes >= RULE_CANDIDATE_LIMIT) break;
      const hasNarration = sentence.tokens.some((token) => !token.dialogue);
      if (!hasNarration || sentence.words < 6) {
        cadenceWindow.length = 0;
        continue;
      }
      cadenceWindow.push(sentence);
      if (cadenceWindow.length > 4) cadenceWindow.shift();
      if (cadenceWindow.length === 4) {
        const counts = cadenceWindow.map((item) => item.words);
        const spread = Math.max(...counts) - Math.min(...counts);
        if (spread <= 2) {
          addRawNote(
            candidates,
            "rhythm",
            sentence.from,
            sentence.to,
            "Several consecutive sentences have nearly identical lengths, making a monotone cadence.",
            "Consider varying sentence length and cadence to give the passage a more natural rhythm.",
          );
          rhythmNotes++;
        }
      }
    }
  }

  // Repetition --------------------------------------------------------------
  const narrationTokens = tokens.filter((token) => !token.dialogue && token.sentence >= 0);
  const totalWordCounts = new Map<string, number>();
  for (const token of narrationTokens) {
    if (token.letters < 5) continue;
    if (STOPWORDS.has(token.norm)) continue;
    totalWordCounts.set(token.norm, (totalWordCounts.get(token.norm) ?? 0) + 1);
  }

  const wordHistory = new Map<string, number[]>();
  let wordNotes = 0;
  for (let position = 0; position < narrationTokens.length; position++) {
    if (wordNotes >= RULE_CANDIDATE_LIMIT) break;
    const token = narrationTokens[position];
    if (token === undefined) continue;
    if (token.letters < 5) continue;
    if (STOPWORDS.has(token.norm)) continue;
    const capitalized = /^\p{Lu}/u.test(token.text);
    if (capitalized && (totalWordCounts.get(token.norm) ?? 0) < 3) continue;

    const history = wordHistory.get(token.norm) ?? [];
    while (history.length > 0) {
      const oldest = history[0];
      if (oldest === undefined || position - oldest <= 28) break;
      history.shift();
    }
    if (history.length > 0) {
      addRawNote(
        candidates,
        "repetition",
        token.from,
        token.to,
        `The word "${clip(token.text, 60)}" repeats within a short span of narration.`,
        "Consider using a synonym, a pronoun, or recasting one occurrence unless the repeat is intentional.",
      );
      wordNotes++;
    }
    history.push(position);
    wordHistory.set(token.norm, history);
  }

  const lastPhraseStart = new Map<string, number>();
  let phraseNotes = 0;
  for (let i = 0; i + 2 < narrationTokens.length; i++) {
    if (phraseNotes >= RULE_CANDIDATE_LIMIT) break;
    const first = narrationTokens[i];
    const second = narrationTokens[i + 1];
    const third = narrationTokens[i + 2];
    if (first === undefined || second === undefined || third === undefined) continue;
    if (first.sentence < 0 || first.sentence !== second.sentence || second.sentence !== third.sentence) {
      continue;
    }
    if (second.index !== first.index + 1 || third.index !== second.index + 1) continue;
    if (STOPWORDS.has(first.norm) && STOPWORDS.has(second.norm) && STOPWORDS.has(third.norm)) {
      continue;
    }
    const key = `${first.norm} ${second.norm} ${third.norm}`;
    const previous = lastPhraseStart.get(key);
    if (previous !== undefined && i - previous <= 80) {
      const phrase = `${first.text} ${second.text} ${third.text}`;
      addRawNote(
        candidates,
        "repetition",
        first.from,
        third.to,
        `The phrase "${clip(phrase, 100)}" repeats within a short span of narration.`,
        "Consider varying or recasting one occurrence so the repeated phrase does not draw attention.",
      );
      phraseNotes++;
    }
    lastPhraseStart.set(key, i);
  }

  // Filtering ---------------------------------------------------------------
  let filteringNotes = 0;
  const filteringRegex = new RegExp(FILTERING_PATTERN.source, FILTERING_PATTERN.flags);
  for (
    let match = filteringRegex.exec(text);
    match !== null && filteringNotes < RULE_CANDIDATE_LIMIT;
    match = filteringRegex.exec(text)
  ) {
    const raw = match[0];
    const from = match.index;
    const to = from + raw.length;
    if (!overlapsDialogue(dialogueRanges, from, to)) {
      addRawNote(
        candidates,
        "filtering",
        from,
        to,
        `The filtering phrase "${clip(raw, 80)}" tells the reader what the character perceived.`,
        "Consider rendering the sensory detail or action directly so the reader experiences it with the character.",
      );
      filteringNotes++;
    }
    if (raw.length === 0) filteringRegex.lastIndex++;
  }

  // Clutter -----------------------------------------------------------------
  let clutterNotes = 0;
  const clutterAt = (from: number, to: number, label: string, suggestion: string) => {
    if (clutterNotes >= RULE_CANDIDATE_LIMIT) return;
    if (overlapsDialogue(dialogueRanges, from, to)) return;
    addRawNote(
      candidates,
      "clutter",
      from,
      to,
      `The filler or intensifier "${clip(label, 80)}" can dilute the sentence's effect.`,
      suggestion,
    );
    clutterNotes++;
  };

  const clutterRegex = new RegExp(CLUTTER_PATTERN.source, CLUTTER_PATTERN.flags);
  for (
    let match = clutterRegex.exec(text);
    match !== null && clutterNotes < RULE_CANDIDATE_LIMIT;
    match = clutterRegex.exec(text)
  ) {
    const raw = match[0];
    const from = match.index;
    const firstWord = raw.toLowerCase().split(/\s+/)[0] ?? "";
    let suggestion = "Consider cutting the filler word unless it carries a specific meaning here.";
    if (firstWord === "suddenly") {
      suggestion = "Consider cutting the word or replacing it with a precise action or detail.";
    } else if (firstWord === "very") {
      suggestion = "Consider cutting the intensifier or choosing a stronger, more precise word.";
    }
    clutterAt(from, from + raw.length, raw, suggestion);
  }

  for (const token of tokens) {
    if (clutterNotes >= RULE_CANDIDATE_LIMIT) break;
    if (token.dialogue || token.norm !== "just") continue;
    const next = tokens[token.index + 1];
    if (!next || next.dialogue || next.sentence !== token.sentence) continue;
    if (isJustVerbOrAdjective(next.norm)) {
      clutterAt(
        token.from,
        token.to,
        token.text,
        "Consider cutting the filler or letting the verb or adjective stand on its own.",
      );
    }
  }

  // Final ordering, overlap removal and cap ---------------------------------
  const categoryOrder: Record<ProseCategory, number> = {
    filtering: 0,
    repetition: 1,
    clutter: 2,
    rhythm: 3,
  };
  candidates.sort(
    (a, b) =>
      a.from - b.from ||
      b.to - a.to ||
      categoryOrder[a.category] - categoryOrder[b.category] ||
      a.message.localeCompare(b.message),
  );

  const notes: ProseNote[] = [];
  let lastEnd = -1;
  for (const raw of candidates) {
    if (notes.length >= maxNotes) break;
    if (raw.from < lastEnd) continue;
    const note = makeNote(text, raw.category, raw.from, raw.to, raw.message, raw.suggestion);
    if (!note) continue;
    notes.push(note);
    lastEnd = note.to;
  }

  return {
    metrics: {
      words,
      sentences: sentenceCount,
      avgSentenceWords,
      shortestSentence,
      longestSentence,
      lengthSpread,
      dialogueShare,
    },
    notes,
  };
}

// ---------------------------------------------------------------------------
// Automatic Author Voice Profiling
// ---------------------------------------------------------------------------

export const authorVoiceProfile = z.strictObject({
  sampledWords: z.int().nonnegative(),
  cadence: z.enum(["punchy", "balanced", "lyrical"]),
  avgSentenceWords: z.number().nonnegative(),
  pov: z.enum(["first-person", "close-third", "second-person", "mixed"]),
  tense: z.enum(["past", "present", "mixed"]),
  dialogueDensity: z.enum(["sparse", "balanced", "dialogue-heavy"]),
  paragraphPacing: z.enum(["brisk", "steady", "expansive"]),
  traits: z.array(z.string().min(1).max(160)).max(6),
  summary: z.string().min(1).max(320),
  excerpts: z.array(z.string().min(1).max(320)).max(2),
});
export type AuthorVoiceProfile = z.infer<typeof authorVoiceProfile>;

const PAST_TENSE_MARKERS = new Set([
  "was",
  "were",
  "had",
  "did",
  "said",
  "stood",
  "walked",
  "looked",
  "turned",
  "watched",
  "heard",
  "felt",
  "knew",
  "thought",
  "went",
  "came",
  "took",
  "gave",
  "held",
  "stepped",
  "stopped",
  "moved",
  "pulled",
  "pushed",
  "kept",
  "left",
  "ran",
  "sat",
]);

const PRESENT_TENSE_MARKERS = new Set([
  "is",
  "are",
  "am",
  "has",
  "does",
  "says",
  "stands",
  "walks",
  "looks",
  "turns",
  "watches",
  "hears",
  "feels",
  "knows",
  "thinks",
  "goes",
  "comes",
  "takes",
  "gives",
  "holds",
  "steps",
  "stops",
  "moves",
  "pulls",
  "pushes",
  "keeps",
  "leaves",
  "runs",
  "sits",
]);

function stripQuotedDialogue(text: string): string {
  return text.replace(/["“][^"”\n]{0,1200}["”]/g, " ");
}

function clampExcerptUtf16(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  let end = max - 1;
  const code = collapsed.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${collapsed.slice(0, end).trimEnd()}…`;
}

/**
 * Deterministically profiles an author's writing voice from their existing manuscript
 * scenes and optional voice sample (zero LLM calls, strictly read-only).
 * Returns `null` when fewer than 25 words of author prose exist to avoid guessing.
 */
export function profileAuthorVoice(input: {
  readonly texts: readonly string[];
  readonly sample?: string;
  readonly format?: Format;
}): AuthorVoiceProfile | null {
  const parts: string[] = [];
  if (input.sample?.trim()) parts.push(input.sample.trim());
  for (const text of input.texts) {
    if (text.trim()) parts.push(text.trim());
  }
  if (parts.length === 0) return null;

  // Bound total inspected text so large novels profile in milliseconds.
  let combined = "";
  for (const part of parts) {
    if (combined.length >= 28_000) break;
    combined = combined ? `${combined}\n\n${part}` : part;
  }
  if (combined.length > 30_000) combined = combined.slice(0, 30_000);

  const report = analyzeProse(combined, { format: input.format, maxNotes: 0 });
  if (report.metrics.words < 25) return null;

  const avg = report.metrics.avgSentenceWords;
  const cadence: AuthorVoiceProfile["cadence"] =
    avg > 0 && avg < 11.5 ? "punchy" : avg > 18.5 ? "lyrical" : "balanced";

  const dialogueShare = report.metrics.dialogueShare;
  const dialogueDensity: AuthorVoiceProfile["dialogueDensity"] =
    dialogueShare < 0.12 ? "sparse" : dialogueShare > 0.35 ? "dialogue-heavy" : "balanced";

  const paragraphs = combined
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const sentencesPerPara =
    paragraphs.length > 0 ? report.metrics.sentences / paragraphs.length : report.metrics.sentences;
  const paragraphPacing: AuthorVoiceProfile["paragraphPacing"] =
    sentencesPerPara <= 2.2 ? "brisk" : sentencesPerPara >= 4.5 ? "expansive" : "steady";

  // POV & tense detection strictly on narration outside dialogue quotes.
  const narration = stripQuotedDialogue(combined);
  const words = narration.toLowerCase().match(/\b[a-z]+(?:'[a-z]+)?\b/g) ?? [];
  let firstCount = 0;
  let secondCount = 0;
  let thirdCount = 0;
  let pastCount = 0;
  let presentCount = 0;
  let contractionCount = 0;

  for (const w of words) {
    if (w === "i" || w === "me" || w === "my" || w === "myself" || w.startsWith("i'")) firstCount++;
    else if (w === "you" || w === "your" || w === "yourself" || w.startsWith("you'")) secondCount++;
    else if (
      w === "he" ||
      w === "him" ||
      w === "his" ||
      w === "she" ||
      w === "her" ||
      w === "hers" ||
      w === "they" ||
      w === "them" ||
      w === "their"
    )
      thirdCount++;

    if (PAST_TENSE_MARKERS.has(w) || (w.length > 4 && w.endsWith("ed"))) pastCount++;
    else if (PRESENT_TENSE_MARKERS.has(w)) presentCount++;

    if (w.includes("'") && !w.endsWith("'s")) contractionCount++;
  }

  let pov: AuthorVoiceProfile["pov"] = "close-third";
  if (firstCount >= 2 && firstCount >= thirdCount * 1.4 && firstCount >= secondCount * 1.4) {
    pov = "first-person";
  } else if (secondCount >= 2 && secondCount >= firstCount * 1.5 && secondCount >= thirdCount * 1.5) {
    pov = "second-person";
  } else if (thirdCount >= 1 && thirdCount >= firstCount * 1.2) {
    pov = "close-third";
  } else if (firstCount > 0 && thirdCount > 0) {
    pov = "mixed";
  }

  let tense: AuthorVoiceProfile["tense"] = "past";
  if (presentCount >= 2 && presentCount > pastCount * 1.35) tense = "present";
  else if (pastCount >= 2 && pastCount > presentCount * 1.35) tense = "past";
  else if (pastCount > 0 && presentCount > 0) tense = "mixed";

  const emDashCount = (narration.match(/—|--/g) ?? []).length;
  const traits: string[] = [];
  if (cadence === "punchy") {
    traits.push(`Short, crisp sentence cadence (~${Math.round(avg)} words/sentence)`);
  } else if (cadence === "lyrical") {
    traits.push(`Flowing, layered sentence rhythm (~${Math.round(avg)} words/sentence)`);
  } else {
    traits.push(`Balanced sentence rhythm (~${Math.round(avg)} words/sentence)`);
  }
  if (report.metrics.lengthSpread >= 7) {
    traits.push("Strong contrast between short impact lines and longer beats");
  }
  if (paragraphPacing === "brisk") {
    traits.push("Brisk 1–2 sentence paragraphs for momentum");
  } else if (paragraphPacing === "expansive") {
    traits.push("Longer immersive paragraphs");
  }
  if (emDashCount >= Math.max(2, Math.floor(report.metrics.sentences / 6))) {
    traits.push("Uses em-dash pivots inside narration");
  }
  if (contractionCount >= Math.max(2, Math.floor(words.length / 80))) {
    traits.push("Natural contractions in narrative voice");
  } else if (words.length >= 100 && contractionCount === 0) {
    traits.push("Formal narration with minimal contractions");
  }
  if (dialogueDensity === "sparse") {
    traits.push("Atmosphere and interiority lead over dialogue");
  } else if (dialogueDensity === "dialogue-heavy") {
    traits.push("Dialogue-driven scenes carrying subtext");
  }

  // Pick up to 2 representative author paragraphs as rhythm exemplars.
  const excerpts: string[] = [];
  if (!input.sample?.trim()) {
    const candidates = paragraphs.filter((p) => p.length >= 60 && p.length <= 500);
    for (const para of candidates.slice(0, 2)) {
      excerpts.push(clampExcerptUtf16(para, 280));
    }
  }

  const povLabel =
    pov === "first-person"
      ? "First-person"
      : pov === "second-person"
        ? "Second-person"
        : pov === "close-third"
          ? "Close-third"
          : "Mixed-POV";
  const tenseLabel =
    tense === "past" ? "past tense" : tense === "present" ? "present tense" : "mixed tense";
  const dialogueLabel =
    dialogueDensity === "sparse"
      ? "sparse dialogue"
      : dialogueDensity === "dialogue-heavy"
        ? "dialogue-heavy"
        : "balanced dialogue";
  const summary = `${povLabel} ${tenseLabel} · ${cadence} cadence (~${Math.round(avg)} words/sentence) · ${dialogueLabel} · ${paragraphPacing} paragraphs.`;

  return authorVoiceProfile.parse({
    sampledWords: report.metrics.words,
    cadence,
    avgSentenceWords: Math.round(avg * 10) / 10,
    pov,
    tense,
    dialogueDensity,
    paragraphPacing,
    traits: traits.slice(0, 6),
    summary,
    excerpts,
  });
}
