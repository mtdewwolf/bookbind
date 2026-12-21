import { addAbortListener } from "node:events";
import type { Concept, Fact } from "@bookbind/core";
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
  private gemini = new Gemini();
  private opencode = new OpenCode();
  private cache?: Promise<Catalog>;
  private expires = 0;
  catalog() {
    if (!this.cache || Date.now() > this.expires) {
      this.expires = Date.now() + 60000;
      this.cache = Promise.allSettled([
        this.codex.catalog(),
        this.gemini.catalog(),
        this.opencode.catalog(),
      ]).then((results) => {
        const entries = [
          ...results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
          offline,
        ];
        return catalog.parse({
          models: entries.flatMap((c) => c.models),
          providers: entries.flatMap((c) => c.providers),
        });
      });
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
        if (job.task.skill === "discover") return extract(job.task.text);
        const { expected, resolution } = job.task.diagnostic;
        return {
          replacement: expected,
          rationale: `${resolution} This preserves the rest of the sentence.`,
        };
      }
    }
  }
}
