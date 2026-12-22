import { z } from "zod";
import type { Canon } from "./index";
import { currentCanon, established, id, title } from "./index";
import type { Scene, Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Cross-scene narrative continuity analyzer.
//
// Pure and deterministic: for a given snapshot it always returns the same
// `TimelineReport`, never mutates its input, and depends only on the shared
// canon/protocol contracts. It is intentionally conservative: a missed
// continuity issue is safer than an invented one.
// ---------------------------------------------------------------------------

export const timelineIssueKinds = ["location-jump", "injury-reset", "dropped-character"] as const;
export type TimelineIssueKind = (typeof timelineIssueKinds)[number];

export const timelineIssue = z.strictObject({
  id: z.string().min(1).max(160),
  kind: z.enum(timelineIssueKinds),
  severity: z.enum(["warning", "info"]),
  entityId: id,
  entityName: title,
  fromSceneId: id,
  toSceneId: id.nullable(),
  fromOrder: z.int().positive(),
  toOrder: z.int().positive().nullable(),
  message: z.string().min(1).max(400),
  evidence: z.string().min(1).max(400),
  suggestion: z.string().min(1).max(400),
});
export type TimelineIssue = z.infer<typeof timelineIssue>;

export const characterTrace = z.strictObject({
  entityId: id,
  entityName: title,
  appearances: z.array(
    z.strictObject({
      sceneId: id,
      order: z.int().positive(),
      sceneTitle: title,
      location: z.string().max(120).nullable(),
      injured: z.boolean(),
    }),
  ),
});
export type CharacterTrace = z.infer<typeof characterTrace>;

export const timelineReport = z.strictObject({
  issues: z.array(timelineIssue).max(60),
  traces: z.array(characterTrace),
});
export type TimelineReport = z.infer<typeof timelineReport>;

// ---------------------------------------------------------------------------
// Name matching (mirrors compiler.ts whole-word boundaries)
// ---------------------------------------------------------------------------

const NAME_CHAR = "[\\p{L}\\p{N}\\p{M}'’\\-]";
const CAP_WORD = "[\\p{Lu}][\\p{L}\\p{M}'’\\-]*";
const POSS = "[’']s";

function escapeRegex(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nameBody(name: string): string {
  return escapeRegex(name).replace(/['’]/g, "[’']");
}

interface NameAffixes {
  N: string;
  B: string;
  presence: RegExp;
}

function nameAffixes(name: string): NameAffixes {
  const body = nameBody(name);
  return {
    N: `(?<!${NAME_CHAR})${body}`,
    B: `(?!${NAME_CHAR})`,
    // Presence also accepts a possessive suffix ("Mira's", "O'Connor's").
    presence: new RegExp(`(?<!${NAME_CHAR})${body}(?:[’']s)?(?!${NAME_CHAR})`, "u"),
  };
}

// Quoted dialogue may span multiple sentences. Index it once per scene.
function quotedRanges(text: string): Uint8Array {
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

// ---------------------------------------------------------------------------
// Sentence and guard helpers (shared vocabulary with compiler.ts)
// ---------------------------------------------------------------------------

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

const NEGATION =
  /\b(?:not|never|no|neither|nor|without|cannot)\b|n['’]t|can['’]t|won['’]t|don['’]t|doesn['’]t|didn['’]t|isn['’]t|wasn['’]t|aren['’]t|weren['’]t|hasn['’]t|hadn['’]t|haven['’]t/i;

const REPORTING =
  /\b(?:said|says|saying|claim(?:s|ed)?|insist(?:s|ed)?|declare(?:s|d)?|state(?:s|d)?|tells?|told|mention(?:s|ed)?|whisper(?:s|ed)?|shout(?:s|ed)?|exclaim(?:s|ed)?|thinks?|thought|believe(?:s|d)?|knows?|knew|guess(?:es|ed)?|imagin(?:e|es|ed)?|dream(?:s|t|ed)?|hear(?:s|d)?|read|fear(?:s|ed)?|hope(?:s|d)?|wish(?:es|ed)?|lie(?:s|d)?|recall(?:s|ed)?|remember(?:s|ed)?|assume(?:s|d)?|suspect(?:s|ed)?)\b/i;

const TRAILING_ATTRIBUTION =
  /^\s*[,;]["”']?\s*[\p{L}'’-]+(?:\s+[\p{L}'’-]+)?\s+(?:said|says|claim(?:s|ed)?|insist(?:s|ed)?|declare(?:s|d)?|state(?:s|d)?|told|tells|mention(?:s|ed)?|whisper(?:s|ed)?|shout(?:s|ed)?|exclaim(?:s|ed)?|thought|thinks?|believe(?:s|d)?|knew|knows?|recall(?:s|ed)?|remember(?:s|ed)?)\b/iu;

function isGuarded(text: string, nameStart: number, valueFrom: number, matchEnd: number): boolean {
  if (NEGATION.test(text.slice(nameStart, valueFrom))) return true;
  const [sStart, sEnd] = sentenceBounds(text, nameStart);
  const prefix = text.slice(sStart, nameStart);
  if (text[sEnd] === "?" || /\b(?:if|unless|suppose|perhaps|maybe|whether)\b/i.test(prefix)) return true;
  if (REPORTING.test(prefix)) return true;
  return TRAILING_ATTRIBUTION.test(text.slice(matchEnd, sEnd));
}

// ---------------------------------------------------------------------------
// Location vocabulary
// ---------------------------------------------------------------------------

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

const LOCATION_GUARD =
  /\b(?:from|toward|towards|remember(?:ed|s|ing)?|dream(?:ed|s|t|ing)?|thought\s+of|left|escaped|fled|departed|leaving|leaves|heading|headed|going\s+to|on\s+(?:her|his|their)\s+way)\b/i;

const LOCATION_VERBS_SOURCE = Array.from(LOCATION_VERBS).join("|");
const LOCATION_PREPS_SOURCE = Array.from(LOCATION_PREPS).join("|");
const PLACE_SOURCE = `(${CAP_WORD}(?:\\s+${CAP_WORD})?)`;

function locationRegex(name: string): RegExp {
  const { N, B } = nameAffixes(name);
  return new RegExp(
    `${N}${B}\\s+(?:${LOCATION_VERBS_SOURCE})\\s+(?:${LOCATION_PREPS_SOURCE})\\s+(?:the\\s+)?${PLACE_SOURCE}${B}`,
    "gu",
  );
}

function normalizePlace(value: string): string {
  return value
    .trim()
    .replace(/^the\s+/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const TRAVEL_CUE =
  /\b(?:hours?\s+later|days?\s+later|next\s+morning|next\s+day|later\s+that|meanwhile|travel(?:ed|led)|arrived|returned|crossed|journeyed|sailed|rode|walked\s+to|drove|flew|reached)\b/i;

// ---------------------------------------------------------------------------
// Injury vocabulary
// ---------------------------------------------------------------------------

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
  "finger",
  "toe",
  "ribs",
  "rib",
  "head",
  "back",
  "neck",
] as const;

const BODY_PART_SOURCE = `(?:${BODY_PARTS.join("|")})(?!${NAME_CHAR})`;
const INJ_ADJ =
  "(?:broken|scarred|injured|hurt|sprained|bruised|wounded|fractured|twisted|gashed|burned|burnt|swollen|bandaged)";
const INJ_VERB =
  "(?:broke|breaks|break|injured|injures|hurt|hurts|sprained|sprains|wounded|wounds|fractured|fractures|twisted|twists|cut|cuts|gashed|gashes|burned|burns|burnt|bruised|bruises)";
const INJ_STATE = "(?:injured|wounded|hurt|bruised|bleeding|scarred)";
const INJ_LIMP = "(?:limped|limps|limping)";
const SIDE_OPT = "(?:left\\s+|right\\s+)?";
const INJ_TARGET = `(?:${BODY_PART_SOURCE}|herself|himself|themselves)`;

function injuryRegex(name: string): RegExp {
  const { N, B } = nameAffixes(name);
  const branches = [
    // "Mira's broken wrist"
    `${N}${POSS}${B}\\s+(${INJ_ADJ}\\s+${SIDE_OPT}${BODY_PART_SOURCE})`,
    // "Mira had a broken wrist"
    `${N}${B}\\s+(?:had|has|suffered|sustained)\\s+(?:a\\s+)?(${INJ_ADJ}\\s+${SIDE_OPT}${BODY_PART_SOURCE})`,
    // "Mira had broken her wrist"
    `${N}${B}\\s+(?:had|has|have)\\s+(${INJ_ADJ})\\s+(?:her|his|their)\\s+${SIDE_OPT}${INJ_TARGET}`,
    // "Mira's wrist was broken"
    `${N}${POSS}${B}\\s+${SIDE_OPT}${BODY_PART_SOURCE}\\s+(?:was|is|were|are|had|got|has|gets)\\s+(${INJ_ADJ})(?!${NAME_CHAR})`,
    // "Mira broke her wrist"
    `${N}${B}\\s+(${INJ_VERB})(?!${NAME_CHAR})\\s+(?:her|his|their)\\s+${SIDE_OPT}${INJ_TARGET}`,
    // "Mira injured herself"
    `${N}${B}\\s+(${INJ_VERB})(?!${NAME_CHAR})\\s+(?:herself|himself|themselves)(?!${NAME_CHAR})`,
    // "Mira was wounded" / "Mira looked injured"
    `${N}${B}\\s+(?:was|is|were|are|got|gotten|became|seemed|looked|appeared|remained|felt|feels|had\\s+been|has\\s+been|have\\s+been)\\s+(?:badly\\s+|seriously\\s+|gravely\\s+|slightly\\s+)?(${INJ_STATE})(?!${NAME_CHAR})`,
    // "Mira limped"
    `${N}${B}\\s+(${INJ_LIMP})(?!${NAME_CHAR})`,
  ];
  return new RegExp(branches.map((branch) => `(?:${branch})`).join("|"), "gu");
}

const UNINJURED_VERBS =
  "(?:was|is|were|are|remained|remains|seemed|seems|looked|looks|appeared|appears|stood|stands|stand|stayed|stays|sat|sits|felt|feels|walked|walks|walking)";

function uninjuredRegex(name: string): RegExp {
  const { N, B } = nameAffixes(name);
  return new RegExp(`${N}${B}\\s+${UNINJURED_VERBS}\\s+(?:away\\s+)?(uninjured)(?!${NAME_CHAR})`, "gu");
}

const SHORT_TIME_SKIP_CUE =
  /\b(?:hours?\s+later|days?\s+later|next\s+morning|next\s+day|later\s+that|meanwhile)\b/i;

const LONG_TIME_SKIP_CUE = /\b(?:weeks?\s+later|months?\s+later|years?\s+later)\b/i;

const HEALING_CUE =
  /\b(?:heal(?:ed|s|ing)?|recover(?:ed|s|ing)?|weeks?\s+later|months?\s+later|years?\s+later)\b/i;

// Cheap scene-level prefilter for the injury patterns above. Every injury
// token the patterns can match contains one of these stems.
const INJURY_WORD =
  /\b(?:broken|broke|break(?:s)?|scar(?:red|s)?|injur(?:ed|es)?|hurt(?:s)?|sprain(?:ed|s)?|bruis(?:ed|es)?|wound(?:ed|s)?|fractur(?:ed|es)?|twist(?:ed|s)?|gash(?:ed|es)?|burn(?:ed|s|t)?|swollen|bandag(?:ed)?|cut(?:s)?|bleed(?:ing)?|limp(?:ed|s|ing)?)\b/i;
const UNINJURED_WORD = /\buninjured\b/i;

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

export function clampText(value: string, max: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  if (max <= 0) return "";
  if (max === 1) return "…";
  let end = max - 1;
  const code = collapsed.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${collapsed.slice(0, end)}…`;
}

function sentenceAt(text: string, pos: number): string {
  const [start, end] = sentenceBounds(text, pos);
  return text.slice(start, end);
}

interface LocationMatch {
  raw: string;
  normalized: string;
  sentence: string;
  end: number;
}

function extractLocation(text: string, quoted: Uint8Array, locationRe: RegExp): LocationMatch | null {
  for (const match of text.matchAll(locationRe)) {
    const captured = match[1];
    if (captured === undefined) continue;
    if (quoted[match.index]) continue;
    const from = match.index + match[0].lastIndexOf(captured);
    if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
    const sentence = sentenceAt(text, from);
    if (LOCATION_GUARD.test(sentence)) continue;
    return {
      raw: captured,
      normalized: normalizePlace(captured),
      sentence,
      end: match.index + match[0].length,
    };
  }
  return null;
}

function extractAllLocations(
  text: string,
  quoted: Uint8Array,
  locationRe: RegExp,
): { first: LocationMatch; last: LocationMatch } | null {
  let first: LocationMatch | null = null;
  let last: LocationMatch | null = null;
  for (const match of text.matchAll(locationRe)) {
    const captured = match[1];
    if (captured === undefined) continue;
    if (quoted[match.index]) continue;
    const from = match.index + match[0].lastIndexOf(captured);
    if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
    const sentence = sentenceAt(text, from);
    if (LOCATION_GUARD.test(sentence)) continue;
    const item: LocationMatch = {
      raw: captured,
      normalized: normalizePlace(captured),
      sentence,
      end: match.index + match[0].length,
    };
    if (first === null) first = item;
    last = item;
  }
  return first && last ? { first, last } : null;
}

interface InjuryMatch {
  phrase: string;
  sentence: string;
  end: number;
}

function firstCapture(match: RegExpExecArray): string | undefined {
  for (let group = 1; group < match.length; group++) {
    const value = match[group];
    if (value !== undefined) return value;
  }
  return undefined;
}

function extractInjury(text: string, quoted: Uint8Array, injuryRe: RegExp): InjuryMatch | null {
  for (const match of text.matchAll(injuryRe)) {
    const captured = firstCapture(match);
    if (captured === undefined) continue;
    if (quoted[match.index]) continue;
    const from = match.index + match[0].lastIndexOf(captured);
    if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
    return {
      phrase: captured,
      sentence: sentenceAt(text, from),
      end: match.index + match[0].length,
    };
  }
  return null;
}

function extractUninjured(
  text: string,
  quoted: Uint8Array,
  uninjuredRe: RegExp,
  afterOffset = 0,
): InjuryMatch | null {
  for (const match of text.matchAll(uninjuredRe)) {
    if (match.index < afterOffset) continue;
    const captured = match[1];
    if (captured === undefined) continue;
    if (quoted[match.index]) continue;
    const from = match.index + match[0].lastIndexOf(captured);
    if (isGuarded(text, match.index, from, match.index + match[0].length)) continue;
    return {
      phrase: captured,
      sentence: sentenceAt(text, from),
      end: match.index + match[0].length,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

const MAX_ISSUES = 60;
const MAX_LOCATION = 120;
const MAX_FIELD = 400;

interface SceneInfo {
  scene: Scene;
  order: number;
  text: string;
  quoted: Uint8Array;
  hasTravelCue: boolean;
  hasHealingCue: boolean;
  hasShortTimeSkipCue: boolean;
  hasLongTimeSkipCue: boolean;
  hasInjuryWord: boolean;
  hasUninjuredWord: boolean;
}

export interface VolumeLocationEvidence {
  sceneId: string;
  order: number;
  sceneTitle: string;
  raw: string;
  normalized: string;
  sentence: string;
  hasOpeningTransition: boolean;
}

export interface VolumeInjuryEvidence {
  sceneId: string;
  order: number;
  sceneTitle: string;
  sentence: string;
  hasOpeningHealingCue: boolean;
}

export interface VolumeCharacterArc {
  key: string;
  appearances: number;
  firstLocation: VolumeLocationEvidence | null;
  lastLocation: Omit<VolumeLocationEvidence, "hasOpeningTransition"> | null;
  hasClosingTravel: boolean;
  endsInjured: boolean;
  lastInjury: Omit<VolumeInjuryEvidence, "hasOpeningHealingCue"> | null;
  firstUninjured: VolumeInjuryEvidence | null;
}

function indexScenes(bookScenes: readonly Scene[]): SceneInfo[] {
  return bookScenes.map((scene, index) => ({
    scene,
    order: index + 1,
    text: scene.doc.text,
    quoted: quotedRanges(scene.doc.text),
    hasTravelCue: TRAVEL_CUE.test(scene.doc.text),
    hasHealingCue: HEALING_CUE.test(scene.doc.text),
    hasShortTimeSkipCue: SHORT_TIME_SKIP_CUE.test(scene.doc.text),
    hasLongTimeSkipCue: LONG_TIME_SKIP_CUE.test(scene.doc.text),
    hasInjuryWord: INJURY_WORD.test(scene.doc.text),
    hasUninjuredWord: UNINJURED_WORD.test(scene.doc.text),
  }));
}

/** Longest apostrophe-free segment of a name, used as a fast exact substring prefilter. */
function fastNameProbe(name: string): string {
  let best = "";
  for (const part of name.split(/['’]/)) {
    if (part.length > best.length) best = part;
  }
  return best;
}

/**
 * Extracts deterministic per-character location and injury endpoints across
 * one volume's ordered scenes, reusing the timeline compiler's exact rules.
 */
export function extractVolumeCharacterArcs(
  bookScenes: readonly Scene[],
  targets: readonly { key: string; name: string }[],
): Map<string, VolumeCharacterArc> {
  const result = new Map<string, VolumeCharacterArc>();
  if (targets.length === 0) return result;
  const scenes = indexScenes(bookScenes);

  for (const target of targets) {
    const probe = fastNameProbe(target.name);
    const { presence } = nameAffixes(target.name);
    let locationRe: RegExp | null = null;
    let injuryRe: RegExp | null = null;
    let uninjuredRe: RegExp | null = null;

    let appearances = 0;
    let sawGlobalTimeSkip = false;
    let sawGlobalLongTimeSkip = false;
    let sawCharacterTravel = false;
    let sawCharacterHealing = false;
    let sawInjuryInVolume = false;
    let firstLocation: VolumeLocationEvidence | null = null;
    let lastLocation: Omit<VolumeLocationEvidence, "hasOpeningTransition"> | null = null;
    let hasClosingTravel = false;
    let endsInjured = false;
    let lastInjury: Omit<VolumeInjuryEvidence, "hasOpeningHealingCue"> | null = null;
    let firstUninjured: VolumeInjuryEvidence | null = null;

    for (const sceneInfo of scenes) {
      if (sceneInfo.hasShortTimeSkipCue || sceneInfo.hasLongTimeSkipCue) sawGlobalTimeSkip = true;
      if (sceneInfo.hasLongTimeSkipCue) sawGlobalLongTimeSkip = true;
      if (lastLocation !== null && (sceneInfo.hasShortTimeSkipCue || sceneInfo.hasLongTimeSkipCue)) {
        hasClosingTravel = true;
      }

      const { text, quoted, order, scene } = sceneInfo;
      if (probe && !text.includes(probe)) continue;
      if (!presence.test(text)) continue;

      appearances++;
      if (sceneInfo.hasTravelCue || sceneInfo.hasLongTimeSkipCue) sawCharacterTravel = true;
      if (sceneInfo.hasHealingCue) sawCharacterHealing = true;

      if (locationRe === null) locationRe = locationRegex(target.name);
      const foundLocations = extractAllLocations(text, quoted, locationRe);
      if (foundLocations) {
        const { first, last } = foundLocations;
        if (firstLocation === null) {
          firstLocation = {
            sceneId: scene.sceneId,
            order,
            sceneTitle: scene.title,
            raw: clampText(first.raw, MAX_LOCATION),
            normalized: first.normalized,
            sentence: first.sentence,
            hasOpeningTransition: sawGlobalTimeSkip || sawCharacterTravel,
          };
        }
        lastLocation = {
          sceneId: scene.sceneId,
          order,
          sceneTitle: scene.title,
          raw: clampText(last.raw, MAX_LOCATION),
          normalized: last.normalized,
          sentence: last.sentence,
        };
        const tail = text.slice(last.end);
        hasClosingTravel = TRAVEL_CUE.test(tail) || LONG_TIME_SKIP_CUE.test(tail);
      } else if (lastLocation !== null && sceneInfo.hasTravelCue) {
        hasClosingTravel = true;
      }

      let injury: InjuryMatch | null = null;
      if (sceneInfo.hasInjuryWord) {
        if (injuryRe === null) injuryRe = injuryRegex(target.name);
        injury = extractInjury(text, quoted, injuryRe);
      }
      let uninjured: InjuryMatch | null = null;
      if (sceneInfo.hasUninjuredWord) {
        if (uninjuredRe === null) uninjuredRe = uninjuredRegex(target.name);
        uninjured = extractUninjured(text, quoted, uninjuredRe);
      }

      if (!sawInjuryInVolume && firstUninjured === null && !injury && uninjured) {
        firstUninjured = {
          sceneId: scene.sceneId,
          order,
          sceneTitle: scene.title,
          sentence: uninjured.sentence,
          hasOpeningHealingCue: sawGlobalLongTimeSkip || sawCharacterHealing,
        };
      }

      if (injury) {
        sawInjuryInVolume = true;
        const afterInjury = text.slice(injury.end);
        const uninjuredAfter =
          uninjuredRe !== null && extractUninjured(text, quoted, uninjuredRe, injury.end) !== null;
        const healedAfter = uninjuredAfter || HEALING_CUE.test(afterInjury);
        if (healedAfter) {
          endsInjured = false;
          lastInjury = null;
        } else {
          endsInjured = true;
          lastInjury = {
            sceneId: scene.sceneId,
            order,
            sceneTitle: scene.title,
            sentence: injury.sentence,
          };
        }
      } else if (uninjured || sceneInfo.hasHealingCue) {
        endsInjured = false;
        lastInjury = null;
      }
    }

    result.set(target.key, {
      key: target.key,
      appearances,
      firstLocation,
      lastLocation,
      hasClosingTravel,
      endsInjured,
      lastInjury,
      firstUninjured,
    });
  }

  return result;
}

interface CompiledCharacter {
  entity: Canon;
  presence: RegExp;
  location: RegExp;
  injury: RegExp | null;
  uninjured: RegExp | null;
}

type Appearance = CharacterTrace["appearances"][number];

interface CharacterSceneState {
  appearance: Appearance;
  location: LocationMatch | null;
  injury: InjuryMatch | null;
  uninjured: InjuryMatch | null;
}

function compareCharacters(a: Canon, b: Canon): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

const ISSUE_RANK: Record<TimelineIssueKind, number> = {
  "location-jump": 0,
  "injury-reset": 1,
  "dropped-character": 2,
};

function compareIssues(a: TimelineIssue, b: TimelineIssue): number {
  if (a.fromOrder !== b.fromOrder) return a.fromOrder - b.fromOrder;
  const aTo = a.toOrder ?? Number.MAX_SAFE_INTEGER;
  const bTo = b.toOrder ?? Number.MAX_SAFE_INTEGER;
  if (aTo !== bTo) return aTo - bTo;
  if (ISSUE_RANK[a.kind] !== ISSUE_RANK[b.kind]) return ISSUE_RANK[a.kind] - ISSUE_RANK[b.kind];
  if (a.entityName !== b.entityName) return a.entityName < b.entityName ? -1 : 1;
  if (a.entityId !== b.entityId) return a.entityId < b.entityId ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function evidenceFor(
  fromScene: SceneInfo,
  fromSentence: string,
  toScene: SceneInfo,
  toSentence: string,
): string {
  const text = `Scene ${fromScene.order} “${fromScene.scene.title}”: ${fromSentence.trim()} | Scene ${toScene.order} “${toScene.scene.title}”: ${toSentence.trim()}`;
  return clampText(text, MAX_FIELD);
}

export function analyzeTimelineContinuity(book: Snapshot): TimelineReport {
  const characters = currentCanon(book.canon)
    .filter((entry) => established(entry) && entry.kind === "character")
    .sort(compareCharacters);

  const scenes = indexScenes(book.scenes);

  const compiled: CompiledCharacter[] = characters.map((entity) => {
    const { presence } = nameAffixes(entity.name);
    return {
      entity,
      presence,
      location: locationRegex(entity.name),
      injury: null,
      uninjured: null,
    };
  });

  const issues: TimelineIssue[] = [];
  const traces: CharacterTrace[] = [];
  const sceneCount = scenes.length;
  const firstHalfEnd = Math.floor(sceneCount / 2);

  for (const character of compiled) {
    const entity = character.entity;
    const states: Array<CharacterSceneState | null> = new Array(sceneCount).fill(null);
    const appearances: Appearance[] = [];
    const appearanceOrders = new Set<number>();

    for (const sceneInfo of scenes) {
      const { text, quoted, order, scene } = sceneInfo;
      if (!character.presence.test(text)) {
        states[order - 1] = null;
        continue;
      }
      const location = extractLocation(text, quoted, character.location);
      let injury: InjuryMatch | null = null;
      if (sceneInfo.hasInjuryWord) {
        if (character.injury === null) character.injury = injuryRegex(entity.name);
        injury = extractInjury(text, quoted, character.injury);
      }
      let uninjured: InjuryMatch | null = null;
      if (sceneInfo.hasUninjuredWord) {
        if (character.uninjured === null) character.uninjured = uninjuredRegex(entity.name);
        uninjured = extractUninjured(text, quoted, character.uninjured);
      }
      const appearance: Appearance = {
        sceneId: scene.sceneId,
        order,
        sceneTitle: scene.title,
        location: location ? clampText(location.raw, MAX_LOCATION) : null,
        injured: injury !== null,
      };
      states[order - 1] = { appearance, location, injury, uninjured };
      appearances.push(appearance);
      appearanceOrders.add(order);
    }

    for (let index = 0; index < sceneCount - 1; index++) {
      const current = states[index];
      const next = states[index + 1];
      if (!current || !next) continue;
      const fromScene = scenes[index];
      const toScene = scenes[index + 1];
      if (!fromScene || !toScene) continue;

      if (
        current.location &&
        next.location &&
        current.location.normalized !== next.location.normalized &&
        !toScene.hasTravelCue
      ) {
        const before = clampText(current.location.raw, MAX_LOCATION);
        const after = clampText(next.location.raw, MAX_LOCATION);
        issues.push({
          id: `location-jump:${entity.id}:${fromScene.order}:${toScene.order}`,
          kind: "location-jump",
          severity: "warning",
          entityId: entity.id,
          entityName: entity.name,
          fromSceneId: fromScene.scene.sceneId,
          toSceneId: toScene.scene.sceneId,
          fromOrder: fromScene.order,
          toOrder: toScene.order,
          message: clampText(
            `${entity.name} is in ${before} in scene ${fromScene.order} but in ${after} in scene ${toScene.order} without a travel or time-skip transition.`,
            MAX_FIELD,
          ),
          evidence: evidenceFor(fromScene, current.location.sentence, toScene, next.location.sentence),
          suggestion: clampText(
            `Add a travel or time-skip transition, or reconcile ${entity.name}'s location between the scenes.`,
            MAX_FIELD,
          ),
        });
      }

      if (current.injury && next.uninjured && !toScene.hasHealingCue) {
        issues.push({
          id: `injury-reset:${entity.id}:${fromScene.order}:${toScene.order}`,
          kind: "injury-reset",
          severity: "warning",
          entityId: entity.id,
          entityName: entity.name,
          fromSceneId: fromScene.scene.sceneId,
          toSceneId: toScene.scene.sceneId,
          fromOrder: fromScene.order,
          toOrder: toScene.order,
          message: clampText(
            `${entity.name} is injured in scene ${fromScene.order} but uninjured in scene ${toScene.order} without a healing or time-skip cue.`,
            MAX_FIELD,
          ),
          evidence: evidenceFor(fromScene, current.injury.sentence, toScene, next.uninjured.sentence),
          suggestion: clampText(
            `Show ${entity.name}'s recovery or add a healing or time-skip cue before the uninjured description.`,
            MAX_FIELD,
          ),
        });
      }
    }

    if (appearances.length > 0) {
      traces.push({
        entityId: entity.id,
        entityName: entity.name,
        appearances,
      });
    }

    if (sceneCount >= 5) {
      const firstHalfCount = appearances.filter((appearance) => appearance.order <= firstHalfEnd).length;
      let trailingAbsent = 0;
      for (let order = sceneCount; order >= 1; order--) {
        if (appearanceOrders.has(order)) break;
        trailingAbsent++;
      }
      const lastAppearance = appearances[appearances.length - 1];
      if (firstHalfCount >= 2 && trailingAbsent >= 3 && lastAppearance) {
        const firstAbsentOrder = sceneCount - trailingAbsent + 1;
        issues.push({
          id: `dropped-character:${entity.id}`,
          kind: "dropped-character",
          severity: "info",
          entityId: entity.id,
          entityName: entity.name,
          fromSceneId: lastAppearance.sceneId,
          toSceneId: null,
          fromOrder: lastAppearance.order,
          toOrder: null,
          message: clampText(
            `${entity.name} appears in ${firstHalfCount} of the first ${firstHalfEnd} scenes but is absent from the final ${trailingAbsent} scenes.`,
            MAX_FIELD,
          ),
          evidence: clampText(
            `Last appearance: scene ${lastAppearance.order} “${lastAppearance.sceneTitle}”. Absent from scenes ${firstAbsentOrder}-${sceneCount}.`,
            MAX_FIELD,
          ),
          suggestion: clampText(
            `Consider resolving or revisiting ${entity.name}'s thread, or confirm the absence is intentional.`,
            MAX_FIELD,
          ),
        });
      }
    }
  }

  issues.sort(compareIssues);
  return timelineReport.parse({
    issues: issues.slice(0, MAX_ISSUES),
    traces,
  });
}
