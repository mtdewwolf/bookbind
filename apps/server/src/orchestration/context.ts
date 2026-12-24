import { type Canon, currentCanon, established } from "@bookbind/core";
import { diagnose, matchExceptions } from "@bookbind/core/compiler";
import type { Book, Scene } from "@bookbind/core/protocol";
import { z } from "zod";

const MAX_SCENE_SUMMARIES = 16;
const MAX_SUMMARY_EXCERPT_CHARS = 240;
const MAX_RELEVANT_SCENES = 3;
const MAX_SCENE_EXCERPT_CHARS = 5000;
const MAX_TOTAL_SCENE_CHARS = 12_000;
const MAX_DIAGNOSTICS = 12;

export const sceneSummaryPacket = z.strictObject({
  sceneId: z.string(),
  title: z.string().max(140),
  words: z.int().nonnegative(),
  excerpt: z.string().max(MAX_SUMMARY_EXCERPT_CHARS + 4),
  unresolvedIssues: z.int().nonnegative(),
});
export type SceneSummaryPacket = z.infer<typeof sceneSummaryPacket>;

export const sceneExcerptPacket = z.strictObject({
  sceneId: z.string(),
  revisionId: z.string(),
  title: z.string().max(140),
  words: z.int().nonnegative(),
  text: z.string().max(MAX_SCENE_EXCERPT_CHARS + 4),
  truncated: z.boolean(),
});
export type SceneExcerptPacket = z.infer<typeof sceneExcerptPacket>;

export const continuityIssuePacket = z.strictObject({
  sceneTitle: z.string().max(140),
  key: z.string().max(32),
  actual: z.string().max(200),
  expected: z.string().max(200),
  message: z.string().max(400),
});
export type ContinuityIssuePacket = z.infer<typeof continuityIssuePacket>;

export const manuscriptContextPacket = z.strictObject({
  totalScenes: z.int().nonnegative(),
  sceneSummaries: z.array(sceneSummaryPacket).max(MAX_SCENE_SUMMARIES),
  relevantScenes: z.array(sceneExcerptPacket).max(MAX_RELEVANT_SCENES),
  continuityIssues: z.array(continuityIssuePacket).max(MAX_DIAGNOSTICS),
});
export type ManuscriptContextPacket = z.infer<typeof manuscriptContextPacket>;

function sliceUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return text.slice(0, end);
}

function compactExcerpt(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return `${sliceUtf16(collapsed, max - 1).trimEnd()}…`;
}

function tokenize(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu);
  return new Set(matches ?? []);
}

function unresolvedDiagnosticsForScene(
  scene: Scene,
  establishedCanon: readonly Canon[],
  exceptions: Book["exceptions"],
) {
  if (establishedCanon.length === 0 || !scene.doc.text.trim()) return [];
  const findings = diagnose(scene.doc.text, establishedCanon);
  if (findings.length === 0) return [];
  const activeExceptions = exceptions.filter((entry) => entry.baseId === scene.id);
  if (activeExceptions.length === 0) return findings;
  const matched = matchExceptions(scene.doc.text, scene.doc.text, activeExceptions, findings);
  return findings.filter((item) => !matched.has(item));
}

/**
 * Builds a bounded, read-only manuscript context packet for orchestration and
 * creative partners: scene outline summaries, targeted scene excerpts, and
 * unresolved deterministic continuity diagnostics.
 *
 * Security: returned data is serialized strictly as untrusted story JSON, never
 * executed as instructions. Beta readers never call this with canon spoilers.
 */
export function buildManuscriptContext(input: {
  readonly book: Book;
  readonly scenes: readonly Scene[];
  readonly queryText: string;
  readonly targetSceneIds?: readonly string[];
  readonly includeDiagnostics?: boolean;
  readonly targetOnly?: boolean;
}): ManuscriptContextPacket {
  const { book, scenes, queryText } = input;
  const targetOnly = input.targetOnly === true;
  const includeDiagnostics = !targetOnly && input.includeDiagnostics !== false;
  const targetSet = new Set(input.targetSceneIds ?? []);
  const scopedScenes = targetOnly ? scenes.filter((s) => targetSet.has(s.sceneId)) : scenes;
  const establishedCanon = includeDiagnostics
    ? currentCanon(book.canon).filter((entry) => established(entry))
    : [];

  const diagnosticsByScene = new Map<string, ReturnType<typeof unresolvedDiagnosticsForScene>>();
  const continuityIssues: ContinuityIssuePacket[] = [];

  for (const scene of scopedScenes) {
    const unresolved = includeDiagnostics
      ? unresolvedDiagnosticsForScene(scene, establishedCanon, book.exceptions)
      : [];
    diagnosticsByScene.set(scene.sceneId, unresolved);
    for (const issue of unresolved) {
      if (continuityIssues.length >= MAX_DIAGNOSTICS) break;
      continuityIssues.push({
        sceneTitle: scene.title,
        key: issue.key,
        actual: issue.actual.slice(0, 200),
        expected: issue.expected.slice(0, 200),
        message: compactExcerpt(issue.message, 400),
      });
    }
  }

  // Entity-aware + adjacency-aware scene scoring so novel-scale books (50+ scenes)
  // surface the focused scene, immediate neighbors, and chapters sharing active
  // Story Bible entities—while targetOnly (Beta Reader) stays strictly isolated.
  const targetIndices = new Set<number>();
  scopedScenes.forEach((scene, index) => {
    if (targetSet.has(scene.sceneId)) targetIndices.add(index);
  });

  const activeEntityNames: string[] = [];
  if (!targetOnly && establishedCanon.length > 0) {
    const focusHaystack = [
      queryText.toLowerCase(),
      ...scopedScenes
        .filter((s) => targetSet.has(s.sceneId))
        .map((s) => `${s.title}\n${s.doc.text.slice(0, 3000)}`.toLowerCase()),
    ].join("\n");
    for (const entry of establishedCanon) {
      const normalized = entry.name.trim().toLowerCase();
      if (normalized.length >= 3 && focusHaystack.includes(normalized)) {
        activeEntityNames.push(normalized);
      }
    }
  }

  const queryLower = queryText.toLowerCase();
  const queryTokens = tokenize(queryText);
  const scored = scopedScenes.map((scene, index) => {
    let score = 0;
    if (targetSet.has(scene.sceneId)) score += 1000;
    if (targetIndices.has(index - 1) || targetIndices.has(index + 1)) score += 120;
    const titleLower = scene.title.toLowerCase();
    if (titleLower && queryLower.includes(titleLower)) score += 140;
    const sceneSample = `${scene.title}\n${scene.doc.text.slice(0, 3000)}`;
    const sampleLower = sceneSample.toLowerCase();
    for (const entityName of activeEntityNames) {
      if (sampleLower.includes(entityName)) score += 200;
    }
    for (const token of tokenize(sceneSample)) {
      if (queryTokens.has(token)) score += 4;
    }
    if ((diagnosticsByScene.get(scene.sceneId)?.length ?? 0) > 0) score += 25;
    return { scene, score, index };
  });

  // In targetOnly (beta-reader) mode, omit cross-scene summaries completely so
  // future or unrelated unpublished scenes never leak spoilers.
  // For large books (> MAX_SCENE_SUMMARIES), select the highest-scoring scenes
  // and present them back in chronological book order.
  const sceneSummaries: SceneSummaryPacket[] = targetOnly
    ? []
    : [...scored]
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, MAX_SCENE_SUMMARIES)
        .sort((a, b) => a.index - b.index)
        .map(({ scene }) => ({
          sceneId: scene.sceneId,
          title: scene.title,
          words: scene.words,
          excerpt: compactExcerpt(scene.doc.text, MAX_SUMMARY_EXCERPT_CHARS),
          unresolvedIssues: diagnosticsByScene.get(scene.sceneId)?.length ?? 0,
        }));

  scored.sort((a, b) => b.score - a.score || b.index - a.index);

  const relevantScenes: SceneExcerptPacket[] = [];
  let remainingChars = MAX_TOTAL_SCENE_CHARS;
  for (const { scene, score } of scored) {
    if (relevantScenes.length >= MAX_RELEVANT_SCENES) break;
    if (relevantScenes.length > 0 && score === 0 && !targetSet.has(scene.sceneId)) break;
    if (!scene.doc.text.trim() && !targetSet.has(scene.sceneId)) continue;
    const budget = Math.min(MAX_SCENE_EXCERPT_CHARS, remainingChars);
    if (budget <= 200) break;
    const truncated = scene.doc.text.length > budget;
    const text = sliceUtf16(scene.doc.text, budget);
    remainingChars -= text.length;
    relevantScenes.push({
      sceneId: scene.sceneId,
      revisionId: scene.id,
      title: scene.title,
      words: scene.words,
      text,
      truncated,
    });
  }

  return manuscriptContextPacket.parse({
    totalScenes: scopedScenes.length,
    sceneSummaries,
    relevantScenes,
    continuityIssues,
  });
}
