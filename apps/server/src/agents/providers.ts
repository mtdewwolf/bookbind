import { addAbortListener } from "node:events";
import type { Concept, Fact } from "@bookbind/core";
import { analyzeProse } from "@bookbind/core/prose";
import { type Catalog, catalog, type Model } from "@bookbind/core/protocol";
import { Rejected } from "../library";
import { Codex } from "./codex";
import { Gemini, OpenCode } from "./remote";
import type { Discovery, Instructions, Job, Progress, Provider } from "./types";

const nameToken = String.raw`([\p{Lu}][\p{L}’'-]{0,45})`;
const direct = new RegExp(
  String.raw`(?<![\p{L}\d])${nameToken}(?:(?:’s|'s)\s+(?:eyes|hair)\s+(?:are|were|is|was)|\s+(?:has|had|is|was|with)|,\s+[^,.!?\n]{1,75}?\bwith)\s+([^.!?;\n]{1,210})`,
  "gu",
);
const colors =
  "blue|green|gray|grey|gold|golden|hazel|brown|black|auburn|white|blond|blonde|silver|violet|purple|pink|amber|red|copper|chestnut|turquoise";
const trait = new RegExp(String.raw`\b(${colors})\s+(eyes|hair)\b`, "gi");
const possessive = new RegExp(
  String.raw`(?:’s|'s)\s+(eyes|hair)\s+(?:are|were|is|was)\s+(${colors})\b`,
  "i",
);

export function extract(text: string): Discovery {
  const found = new Map<string, Concept>();
  for (const match of text.matchAll(direct)) {
    const [, name, tail] = match;
    if (!name || !tail || /^(She|He|They|It|Who|Someone|That|This|There|I)$/.test(name)) continue;
    const clause = tail.split(/(?:,|\band)\s+[\p{Lu}][\p{L}'’-]+\s+(?:has|had|is|was)\b/u)[0] ?? tail;
    if (/\b(?:not|never|no|without)\b/i.test(clause)) continue;
    const facts: Fact[] = [];
    const detail = match[0].match(possessive);
    if (detail?.[2])
      facts.push({
        key: detail[1]?.toLowerCase() === "eyes" ? "eyes" : "hair",
        value: detail[2].toLowerCase(),
      });
    for (const [, color, key] of clause.matchAll(trait)) {
      if (color)
        facts.push({ key: key?.toLowerCase() === "eyes" ? "eyes" : "hair", value: color.toLowerCase() });
    }
    const age = /^(\d{1,3})\s+years?\s+old\b/.exec(clause)?.[1];
    if (age) facts.push({ key: "age", value: age });
    if (!facts.length) continue;
    const quote = match[0].trim();
    const entry = found.get(name) ?? {
      kind: "character",
      name,
      quote,
      description: quote,
      facts: [] as Fact[],
    };
    for (const fact of facts) if (!entry.facts.some((v) => v.key === fact.key)) entry.facts.push(fact);
    found.set(name, entry);
    if (found.size >= 8) break;
  }
  const proposals = [...found.values()];
  const first = proposals[0];
  return first
    ? {
        reply:
          "I found explicit character details in your note. Review them before they enter the story bible.",
        question: `What does ${first.name} stand to lose?`,
        proposals,
      }
    : {
        reply:
          "Your note is saved. Offline rules look for a named character’s eye color, hair color or age.",
        question: "Which character would you like to describe first?",
        proposals,
      };
}

const offline: Catalog = {
  models: [{ id: "local:rules", name: "Offline rules", provider: "local" }],
  providers: [
    {
      provider: "local",
      detail: "Pattern matching for named characters on the library server. No AI service.",
    },
  ],
};
export class Providers implements Provider {
  private codex = new Codex();
  private gemini: Gemini;
  private opencode = new OpenCode();
  private cache?: Promise<Catalog>;
  private inflight?: Promise<Catalog>;
  private expires = 0;
  constructor(options?: { geminiKey?: string }) {
    this.gemini = new Gemini(options?.geminiKey);
  }
  catalog(force = false) {
    if (this.inflight) return this.inflight;
    if (force || !this.cache || Date.now() > this.expires) {
      this.expires = Date.now() + 60000;
      const probe = Promise.allSettled([
        this.codex.catalog(),
        this.gemini.catalog(),
        this.opencode.catalog(),
      ])
        .then((results) => {
          const entries = [
            ...results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
            offline,
          ];
          return catalog.parse({
            models: entries.flatMap((c) => c.models),
            providers: entries.flatMap((c) => c.providers),
          });
        })
        .finally(() => {
          if (this.inflight === probe) this.inflight = undefined;
        });
      this.inflight = probe;
      this.cache = probe;
    }
    return this.cache;
  }
  async generate(
    selected: Model,
    job: Job,
    prompt: Instructions,
    signal: AbortSignal,
    progress: Progress,
  ) {
    signal.throwIfAborted();
    const cancelled = Promise.withResolvers<never>();
    const subscription = addAbortListener(signal, () => cancelled.reject(signal.reason));
    const active = await Promise.race([this.catalog(), cancelled.promise])
      .then(({ models }) =>
        models.find((item) => item.id === selected.id && item.provider === selected.provider),
      )
      .finally(() => subscription[Symbol.dispose]());
    signal.throwIfAborted();
    if (!active) throw new Rejected("This model is unavailable. Select another model to retry.");
    switch (active.provider) {
      case "codex":
        return this.codex.generate(active, prompt, signal, progress);
      case "gemini":
        return this.gemini.generate(active, prompt, signal, progress);
      case "opencode":
        return this.opencode.generate(active, prompt, signal, progress);
      case "local": {
        if (job.task.skill === "discover" || job.task.skill === "character-forge")
          return extract(job.task.text);
        if (job.task.skill === "story-architect") {
          const base = extract(job.task.text);
          return {
            reply:
              "Offline Story Architect saved your beat note. Select an AI model for structural pacing and arc analysis.",
            question: "What irreversible consequence follows if this turning point fails?",
            proposals: base.proposals,
          };
        }
        if (job.task.skill === "worldbuild") {
          const base = extract(job.task.text);
          return {
            reply:
              "Offline Worldbuilder saved your setting note. Select an AI model to stress-test world rules and ripple effects.",
            question: "What practical cost or constraint keeps this part of the world grounded?",
            proposals: base.proposals,
          };
        }
        if (job.task.skill === "reader-simulation") {
          const scan = analyzeProse(job.task.text, { format: job.book.project.format, maxNotes: 3 });
          return {
            reply: `Offline Beta Reader received your ${scan.metrics.words}-word passage (${scan.metrics.sentences} sentences) without looking at private story-bible spoilers. Select an AI model for a full first-time reader reaction.`,
            question: "What should a first-time reader be wondering by the end of this passage?",
            proposals: [],
          };
        }
        if (job.task.skill === "continuity-check") {
          const { expected, resolution } = job.task.diagnostic;
          return {
            replacement: expected,
            rationale: `${resolution} This preserves the rest of the sentence.`,
          };
        }
        const report = analyzeProse(job.task.text, { format: job.book.project.format, maxNotes: 6 });
        if (job.task.skill === "prose-refine") {
          const { metrics, notes } = report;
          return {
            summary: `Offline prose scan of “${job.task.title}”: ${metrics.sentences} sentences averaging ${metrics.avgSentenceWords} words (range ${metrics.shortestSentence}–${metrics.longestSentence}, spread ${metrics.lengthSpread}).`,
            strengths:
              notes.length === 0
                ? [
                    "No rhythm echoes, close repetitions, or distancing filter habits were flagged on-device.",
                  ]
                : [`Sentence cadence stays varied across ${metrics.words} words.`],
            suggestions: notes.slice(0, 6).map((note) => ({
              passage: note.excerpt.slice(0, 300),
              issue: note.message.slice(0, 400),
              suggestion: note.suggestion.slice(0, 600),
            })),
            question:
              notes.length > 0
                ? "Which flagged phrasing is intentional for your narrator’s voice?"
                : "Where do you want the scene’s pacing to speed up or linger?",
          };
        }
        const spoken = job.task.text.match(/[“"][^”"\n]{1,280}[”"]/g) ?? [];
        const pct = Math.round(report.metrics.dialogueShare * 100);
        return {
          summary:
            spoken.length > 0
              ? `Offline dialogue scan of “${job.task.title}”: ${spoken.length} spoken ${spoken.length === 1 ? "line" : "lines"} (${pct}% of the scene’s words). Select an AI model for subtext and character-voice critique.`
              : `Offline dialogue scan of “${job.task.title}”: no quoted dialogue was found in this scene.`,
          strengths:
            spoken.length > 0
              ? [`Dialogue makes up ${pct}% of the scene, balancing speech with narration.`]
              : ["Pure narration keeps the scene focused in one interior register."],
          suggestions: [],
          question:
            spoken.length > 0
              ? "What is each speaker avoiding saying aloud in this exchange?"
              : "Would a spoken line sharpen the tension here, or does silence serve the scene better?",
        };
      }
    }
  }
}
