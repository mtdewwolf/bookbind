import { z } from "zod";
import { diagnose, matchExceptions } from "./compiler";
import type { Canon } from "./index";
import {
  currentCanon,
  entityKinds,
  established,
  fact,
  id,
  statuses,
  title,
  trackedFactKeys,
  wordCount,
} from "./index";
import type { Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Story Map & Scene Timeline projection engine.
//
// Pure and deterministic: for a given snapshot it always returns the same
// `StoryMap`. It never mutates its input and depends on nothing but the shared
// canon/compiler contracts.
// ---------------------------------------------------------------------------

export const edgeKinds = ["fact", "mention", "co-occurrence"] as const;
export type EdgeKind = (typeof edgeKinds)[number];

export const storyNode = z.strictObject({
  id,
  kind: z.enum(entityKinds),
  name: title,
  status: z.enum(statuses),
  sceneCount: z.int().nonnegative(),
  facts: z.array(fact).max(12),
  x: z.number(),
  y: z.number(),
});
export type StoryNode = z.infer<typeof storyNode>;

export const storyEdge = z.strictObject({
  id: z.string().min(1).max(160),
  source: id,
  target: id,
  kind: z.enum(edgeKinds),
  label: z.string().min(1).max(160),
  weight: z.int().positive(),
});
export type StoryEdge = z.infer<typeof storyEdge>;

export const timelineScene = z.strictObject({
  sceneId: id,
  revisionId: id,
  order: z.int().positive(),
  title,
  words: z.int().nonnegative(),
  entityIds: z.array(id),
  issueCount: z.int().nonnegative(),
  exceptionCount: z.int().nonnegative(),
  excerpt: z.string().max(240),
});
export type TimelineScene = z.infer<typeof timelineScene>;

export const storyMap = z.strictObject({
  nodes: z.array(storyNode),
  edges: z.array(storyEdge),
  timeline: z.array(timelineScene),
  summary: z.strictObject({
    establishedEntities: z.int().nonnegative(),
    totalScenes: z.int().nonnegative(),
    totalWords: z.int().nonnegative(),
    unresolvedIssues: z.int().nonnegative(),
  }),
});
export type StoryMap = z.infer<typeof storyMap>;

// ---------------------------------------------------------------------------
// Whole-word name matching (mirrors compiler.ts name boundaries)
// ---------------------------------------------------------------------------

const NAME_CHAR = "[\\p{L}\\p{N}\\p{M}'’\\-]";

function escapeRegex(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nameBody(name: string): string {
  return escapeRegex(name).replace(/['’]/g, "[’']");
}

// A Unicode-safe, whole-word mention test: "Mira" never matches "Miranda".
function mentionPattern(name: string): RegExp {
  return new RegExp(`(?<!${NAME_CHAR})${nameBody(name)}(?!${NAME_CHAR})`, "gu");
}

function mentions(text: string, name: string): boolean {
  return mentionPattern(name).test(text);
}

// ---------------------------------------------------------------------------
// Deterministic layout inside a 720 x 420 viewport (>= 64px margin)
// ---------------------------------------------------------------------------

const VIEW_W = 720;
const VIEW_H = 420;
const MARGIN = 64;
const CENTER_X = VIEW_W / 2;
const CENTER_Y = VIEW_H / 2;
const OUTER_RADIUS = Math.min(CENTER_X, CENTER_Y) - MARGIN; // 146
const INNER_RADIUS = 82;
const SINGLE_RING_LIMIT = 8;

function kindRank(kind: Canon["kind"]): number {
  if (kind === "character") return 0;
  if (kind === "location") return 1;
  return 2;
}

function compareNodes(a: Canon, b: Canon): number {
  const aEstablished = established(a) ? 0 : 1;
  const bEstablished = established(b) ? 0 : 1;
  if (aEstablished !== bEstablished) return aEstablished - bEstablished;
  const aKind = kindRank(a.kind);
  const bKind = kindRank(b.kind);
  if (aKind !== bKind) return aKind - bKind;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function placeRing(nodes: StoryNode[], radius: number): void {
  const count = nodes.length;
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    if (!node) continue;
    const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
    node.x = Math.round(CENTER_X + radius * Math.cos(angle));
    node.y = Math.round(CENTER_Y + radius * Math.sin(angle));
  }
}

function layoutNodes(nodes: StoryNode[]): void {
  if (nodes.length <= SINGLE_RING_LIMIT) {
    placeRing(nodes, OUTER_RADIUS);
    return;
  }
  const characters = nodes.filter((node) => node.kind === "character");
  const others = nodes.filter((node) => node.kind !== "character");
  if (characters.length > 0 && others.length > 0) {
    placeRing(characters, INNER_RADIUS);
    placeRing(others, OUTER_RADIUS);
  } else if (characters.length > 0) {
    placeRing(characters, OUTER_RADIUS);
  } else {
    placeRing(others, OUTER_RADIUS);
  }
}

// ---------------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------------

const MAX_EDGES = 80;
const PAIR_SEPARATOR = "\u0000";

const FACT_LABEL_PRIORITY = new Map<string, number>(trackedFactKeys.map((key, index) => [key, index]));
const DETAIL_PRIORITY = trackedFactKeys.length;
const LINKED_PRIORITY = Number.MAX_SAFE_INTEGER;

function factLabelPriority(label: string): number {
  return FACT_LABEL_PRIORITY.get(label) ?? (label === "detail" ? DETAIL_PRIORITY : LINKED_PRIORITY);
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}${PAIR_SEPARATOR}${b}` : `${b}${PAIR_SEPARATOR}${a}`;
}

function splitPair(key: string): [string, string] {
  const index = key.indexOf(PAIR_SEPARATOR);
  return [key.slice(0, index), key.slice(index + 1)];
}

function edgeKindPriority(kind: EdgeKind): number {
  if (kind === "fact") return 0;
  if (kind === "mention") return 1;
  return 2;
}

function compareEdges(a: StoryEdge, b: StoryEdge): number {
  const aKind = edgeKindPriority(a.kind);
  const bKind = edgeKindPriority(b.kind);
  if (aKind !== bKind) return aKind - bKind;
  if (a.weight !== b.weight) return b.weight - a.weight;
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  if (a.target !== b.target) return a.target < b.target ? -1 : 1;
  if (a.label !== b.label) return a.label < b.label ? -1 : 1;
  return 0;
}

function buildEdges(entries: Canon[], cooccurrence: Map<string, number>): StoryEdge[] {
  const factLabel = new Map<string, string>();
  const setFact = (a: string, b: string, label: string): void => {
    if (a === b) return;
    const key = pairKey(a, b);
    const existing = factLabel.get(key);
    if (existing === undefined || factLabelPriority(label) < factLabelPriority(existing)) {
      factLabel.set(key, label);
    }
  };

  for (const a of entries) {
    for (const entry of a.facts) {
      for (const b of entries) {
        if (b.id === a.id) continue;
        if (mentions(entry.value, b.name)) setFact(a.id, b.id, entry.key);
      }
    }
    for (const b of entries) {
      if (b.id === a.id) continue;
      if (mentions(a.description, b.name)) setFact(a.id, b.id, "linked");
    }
  }

  const edges: StoryEdge[] = [];
  for (const [key, label] of factLabel) {
    const [source, target] = splitPair(key);
    edges.push({ id: `edge-${source}-${target}`, source, target, kind: "fact", label, weight: 1 });
  }
  for (const [key, weight] of cooccurrence) {
    if (factLabel.has(key)) continue;
    const [source, target] = splitPair(key);
    edges.push({
      id: `edge-${source}-${target}`,
      source,
      target,
      kind: "co-occurrence",
      label: weight === 1 ? "1 scene" : `${weight} scenes`,
      weight,
    });
  }

  edges.sort(compareEdges);
  return edges.slice(0, MAX_EDGES);
}

// ---------------------------------------------------------------------------
// Timeline helpers
// ---------------------------------------------------------------------------

const EXCERPT_LIMIT = 180;

function sliceUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return text.slice(0, end);
}

function excerptOf(text: string): string {
  const firstLine = text.split("\n", 1)[0] ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  if (collapsed.length <= EXCERPT_LIMIT) return collapsed;
  return `${sliceUtf16(collapsed, EXCERPT_LIMIT - 1)}…`;
}

// ---------------------------------------------------------------------------
// buildStoryMap
// ---------------------------------------------------------------------------

export function buildStoryMap(input: Snapshot): StoryMap {
  const canon = currentCanon(input.canon);
  const entries = canon.filter((entry) => entry.status !== "deprecated").sort(compareNodes);
  const establishedCanon = canon.filter((entry) => established(entry));

  const sceneCount = new Map<string, number>(entries.map((entry) => [entry.id, 0]));
  const cooccurrence = new Map<string, number>();

  const timeline: TimelineScene[] = [];
  let totalWords = 0;
  let unresolvedIssues = 0;

  input.scenes.forEach((scene, index) => {
    const text = scene.doc.text;
    const words = wordCount(text);
    totalWords += words;

    const findings = diagnose(text, establishedCanon);
    const activeExceptions = input.exceptions.filter((entry) => entry.baseId === scene.id);
    const matched = matchExceptions(text, text, activeExceptions, findings);
    const exceptionCount = matched.size;
    const issueCount = findings.length - exceptionCount;
    unresolvedIssues += issueCount;

    const entityIds: string[] = [];
    for (const entry of entries) {
      if (mentions(text, entry.name)) {
        entityIds.push(entry.id);
        sceneCount.set(entry.id, (sceneCount.get(entry.id) ?? 0) + 1);
      }
    }

    for (let i = 0; i < entityIds.length; i++) {
      for (let j = i + 1; j < entityIds.length; j++) {
        const left = entityIds[i];
        const right = entityIds[j];
        if (left === undefined || right === undefined) continue;
        const key = pairKey(left, right);
        cooccurrence.set(key, (cooccurrence.get(key) ?? 0) + 1);
      }
    }

    timeline.push({
      sceneId: scene.sceneId,
      revisionId: scene.id,
      order: index + 1,
      title: scene.title,
      words,
      entityIds,
      issueCount,
      exceptionCount,
      excerpt: excerptOf(text),
    });
  });

  const nodes: StoryNode[] = entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    status: entry.status,
    sceneCount: sceneCount.get(entry.id) ?? 0,
    facts: entry.facts,
    x: 0,
    y: 0,
  }));
  layoutNodes(nodes);

  const edges = buildEdges(entries, cooccurrence);

  return storyMap.parse({
    nodes,
    edges,
    timeline,
    summary: {
      establishedEntities: entries.filter((entry) => established(entry)).length,
      totalScenes: input.scenes.length,
      totalWords,
      unresolvedIssues,
    },
  });
}
