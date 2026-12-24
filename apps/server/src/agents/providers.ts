import { addAbortListener } from "node:events";
import type { Concept, Fact } from "@bookbind/core";
import { analyzeProse } from "@bookbind/core/prose";
import {
  type AcpAgentConfig,
  type AcpRegistryEntry,
  type AntigravityAuthState,
  type Catalog,
  catalog,
  type Model,
  model,
  type ProviderConfig,
} from "@bookbind/core/protocol";
import { Rejected } from "../library";
import { generateAcpText, probeAcpAgent } from "./acp";
import { searchAcpRegistry } from "./acp-registry";
import { Antigravity } from "./antigravity";
import { Codex } from "./codex";
import { ProviderConfigStore } from "./config";
import { Gemini, OpenCode } from "./remote";
import { findCli, pathWithBinaryDir } from "./subprocess";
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
      status: "ready",
    },
  ],
};

function acpEnvironment(binary: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [
    "HOME",
    "PATH",
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMPDIR",
    "LANG",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.PATH = pathWithBinaryDir(binary, env.PATH);
  return env;
}

async function catalogAcpAgent(agent: AcpAgentConfig): Promise<Catalog> {
  if (!agent.enabled) return { models: [], providers: [] };
  const binary = findCli(agent.command, { override: agent.command });
  if (!binary) {
    return {
      models: [],
      providers: [
        {
          provider: "acp",
          agentId: agent.id,
          agentName: agent.name,
          status: "not-installed",
          binaryPath: null,
          detail: `Command “${agent.command}” was not found. Check Settings → ACP Agents.`,
        },
      ],
    };
  }
  const probe = await probeAcpAgent({
    binary,
    args: agent.args,
    env: acpEnvironment(binary),
    timeoutMs: 15_000,
  });
  if (probe.needsAuth) {
    return {
      models: [],
      providers: [
        {
          provider: "acp",
          agentId: agent.id,
          agentName: agent.name,
          status: "needs-auth",
          version: probe.agentVersion,
          binaryPath: binary,
          detail: `${agent.name} requires sign-in before listing models.`,
        },
      ],
    };
  }
  if (probe.errorDetail && probe.models.length === 0) {
    return {
      models: [],
      providers: [
        {
          provider: "acp",
          agentId: agent.id,
          agentName: agent.name,
          status: "error",
          version: probe.agentVersion,
          binaryPath: binary,
          detail: probe.errorDetail.slice(0, 260),
        },
      ],
    };
  }
  const models: Model[] = [];
  const discovered = probe.models.length > 0 ? probe.models : [{ id: "default", name: agent.name }];
  for (const choice of discovered) {
    const parsed = model.safeParse({
      id: `acp:${agent.id}/${choice.id}`,
      provider: "acp",
      name: choice.name,
      agentId: agent.id,
      agentName: agent.name,
    });
    if (parsed.success) models.push(parsed.data);
  }
  return {
    models,
    providers: [
      {
        provider: "acp",
        agentId: agent.id,
        agentName: agent.name,
        status: "ready",
        version: probe.agentVersion,
        binaryPath: binary,
        detail: `${probe.agentName ?? agent.name}${probe.agentVersion ? ` ${probe.agentVersion}` : ""} · ACP connected`,
      },
    ],
  };
}

export class Providers implements Provider {
  private readonly store: ProviderConfigStore;
  private antigravity: Antigravity;
  private codex: Codex;
  private gemini: Gemini;
  private opencode: OpenCode;
  private cache?: Promise<Catalog>;
  private inflight?: Promise<Catalog>;
  private catalogEpoch = 0;
  private expires = 0;
  constructor(options?: { geminiKey?: string; home?: string }) {
    this.store = new ProviderConfigStore(options?.home);
    this.antigravity = new Antigravity({
      home: options?.home,
      getOverride: () => this.store.get().antigravityBinary,
    });
    this.codex = new Codex({
      getOverride: () => this.store.get().codexBinary,
    });
    this.gemini = new Gemini(options?.geminiKey);
    this.opencode = new OpenCode({
      getOverride: () => this.store.get().opencodeBinary,
    });
  }
  private invalidateCatalog() {
    this.catalogEpoch++;
    this.inflight = undefined;
    this.cache = undefined;
    this.expires = 0;
  }
  getConfig(): ProviderConfig {
    return this.store.get();
  }
  setConfig(next: ProviderConfig): ProviderConfig {
    const saved = this.store.set(next);
    this.invalidateCatalog();
    return saved;
  }
  searchAcpRegistry(search?: string): Promise<AcpRegistryEntry[]> {
    return searchAcpRegistry(search);
  }
  antigravityAuthStatus(): AntigravityAuthState {
    return this.antigravity.getAuthState();
  }
  antigravityAuthStart(): Promise<AntigravityAuthState> {
    return this.antigravity.startAuth();
  }
  async antigravityAuthSubmit(code: string): Promise<AntigravityAuthState> {
    const state = await this.antigravity.submitAuthCode(code);
    if (state.phase === "authenticated") this.invalidateCatalog();
    return state;
  }
  antigravityAuthCancel(): AntigravityAuthState {
    return this.antigravity.cancelAuth();
  }
  antigravityAuthLogout(): AntigravityAuthState {
    const state = this.antigravity.logout();
    this.invalidateCatalog();
    return state;
  }
  catalog(force = false) {
    if (this.inflight) return this.inflight;
    if (force || !this.cache || Date.now() > this.expires) {
      const epoch = this.catalogEpoch;
      this.expires = Date.now() + 60000;
      const customAgents = this.store.get().acpAgents.filter((agent) => agent.enabled);
      const probe = Promise.allSettled([
        this.antigravity.catalog(),
        this.codex.catalog(),
        this.opencode.catalog(),
        this.gemini.catalog(),
        ...customAgents.map((agent) => catalogAcpAgent(agent)),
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
          if (epoch !== this.catalogEpoch && this.cache === probe) {
            this.cache = undefined;
            this.expires = 0;
          }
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
      case "antigravity":
        return this.antigravity.generate(active, prompt, signal, progress);
      case "codex":
        return this.codex.generate(active, prompt, signal, progress);
      case "gemini":
        return this.gemini.generate(active, prompt, signal, progress);
      case "opencode":
        return this.opencode.generate(active, prompt, signal, progress);
      case "acp": {
        const rest = active.id.slice("acp:".length);
        const slash = rest.indexOf("/");
        const agentId = slash >= 0 ? rest.slice(0, slash) : rest;
        const modelSlug = slash >= 0 ? rest.slice(slash + 1) : "default";
        const agent = this.store.get().acpAgents.find((item) => item.id === agentId && item.enabled);
        if (!agent) throw new Rejected("This ACP agent is no longer enabled.");
        const binary = findCli(agent.command, { override: agent.command });
        if (!binary) throw new Rejected(`Command “${agent.command}” was not found.`);
        return generateAcpText({
          binary,
          args: agent.args,
          env: acpEnvironment(binary),
          timeoutMs: 120_000,
          signal,
          modelId: modelSlug,
          prompt,
          progress,
          label: agent.name,
        });
      }
      case "local": {
        if (job.task.skill === "lead-editor-plan") {
          const { goal, roles, depth } = job.task;
          const snippet = goal.replace(/\s+/g, " ").trim().slice(0, 120);
          return {
            planSummary: `Offline Lead Editor split “${snippet}” into ${roles.length} non-overlapping partner ${roles.length === 1 ? "brief" : "briefs"} (${depth} pass).`,
            assignments: roles.map((role) => ({
              role,
              focus: `Focus strictly on ${role} craft and owned domain details for: ${snippet}`,
              deliverable: `Targeted ${role} deliverable without duplicating sibling roles.`,
              questionsToResolve: [`What is the sharpest ${role} choice here?`],
              outOfScope: roles
                .filter((peer) => peer !== role)
                .slice(0, 6)
                .map((peer) => `Leave ${peer} concerns to that partner.`),
            })),
          };
        }
        if (job.task.skill === "lead-editor-critique") {
          const tensions =
            job.task.reports.length > 1
              ? [
                  `Check pacing alignment between ${job.task.reports[0]?.role} and ${job.task.reports[1]?.role} recommendations.`,
                ]
              : [];
          return {
            tensions,
            blindSpots: ["Verify unspoken character stakes and sensory grounding in the scene."],
            continuityRisks: [],
          };
        }
        if (job.task.skill === "lead-editor-synthesize") {
          const completed = job.task.reports.filter((r) => r.status === "completed");
          const base = {
            summary: `Offline Lead Editor synthesized ${completed.length} of ${job.task.reports.length} partner reports (${job.task.depth} mode) for “${job.task.goal.slice(0, 120)}”. Review each branch and approve only canon or drafts that fit your book.`,
            openDecisions: ["Which specialist recommendation best sharpens the central dramatic turn?"],
            conflicts: job.task.detectedTraitConflicts.slice(0, 6).map((c) => ({
              title: `${c.name} ${c.factKey} mismatch`,
              roles: Array.from(new Set(c.values.map((v) => v.role))),
              summary: `Partners suggested differing ${c.factKey} values for ${c.name}.`,
              options: c.values.slice(0, 4).map((v) => `Use “${v.value}”`),
            })),
          };
          if (job.task.includeCritique) {
            return {
              tensions:
                completed.length > 1
                  ? [
                      `Check pacing alignment between ${completed[0]?.role} and ${completed[1]?.role} recommendations.`,
                    ]
                  : [],
              blindSpots: ["Verify unspoken character stakes and sensory grounding in the scene."],
              continuityRisks: [],
              ...base,
            };
          }
          return base;
        }
        if (
          job.task.skill === "scene-writer" ||
          job.task.skill === "chapter-writer" ||
          job.task.skill === "scene-reviser"
        ) {
          const baseTitle =
            job.task.sceneTitle ??
            (job.task.skill === "chapter-writer" ? "Drafted Chapter" : "Drafted Scene");
          const promptLine = job.task.instruction.replace(/\s+/g, " ").trim();
          if (job.task.skill === "chapter-writer" && job.task.mode === "create-scene") {
            return {
              chapterTitle: baseTitle,
              scenes: [
                {
                  title: `${baseTitle} · Scene 1`,
                  text: `${promptLine}\n\n[Offline placeholder scene 1 — connect an AI provider for full multi-scene chapter drafting.]`,
                  beatSummary: `Opening beat: ${promptLine.slice(0, 140)}`,
                  handoffNote: "Carries immediate storm pressure and unresolved signal into Scene 2.",
                },
                {
                  title: `${baseTitle} · Scene 2`,
                  text: `Following directly from Scene 1: ${promptLine}\n\n[Offline placeholder scene 2 — connect an AI provider for full multi-scene chapter drafting.]`,
                  beatSummary: "Escalation and chapter turning point.",
                  handoffNote: "Closes chapter on an irreversible author choice.",
                },
              ],
              rationale:
                "Offline 2-scene chapter arc generated locally to exercise multi-scene diff review, bulk accept, and rollback.",
              suggestedCanonNotes: [],
            };
          }
          if (job.task.skill === "scene-reviser" && job.task.patchMode && job.task.sceneText) {
            const anchor =
              job.task.selectedText && job.task.sceneText.includes(job.task.selectedText)
                ? job.task.selectedText
                : job.task.sceneText.split(/\n\n+/)[0]?.trim() || job.task.sceneText.slice(0, 120);
            const direction = promptLine.replace(
              /^Revise ONLY this selected passage verbatim[\s\S]*?Author direction:\s*/i,
              "",
            );
            return {
              title: baseTitle,
              patches: [
                {
                  findText: anchor,
                  replaceText: `${anchor} ${direction}`,
                },
              ],
              rationale:
                "Offline targeted patch generated locally so you can test selection/long-scene diff review, formatting preservation, and rollback.",
              beatSummary: direction.slice(0, 240),
              suggestedCanonNotes: [],
            };
          }
          const body =
            job.task.sceneText && job.task.mode !== "create-scene"
              ? `${job.task.sceneText.trimEnd()}\n\n${promptLine}`
              : `${promptLine}\n\n[Offline placeholder draft — connect Antigravity, Codex, OpenCode, Gemini, or an ACP agent for full prose drafting.]`;
          return {
            title: baseTitle,
            text: body,
            rationale:
              "Offline draft generated locally from your direction so you can test diff review, provenance, and rollback. Connect an AI provider for full creative drafting.",
            beatSummary: promptLine.slice(0, 240),
            suggestedCanonNotes: [],
          };
        }
        if (job.task.skill === "discover" || job.task.skill === "character-forge") {
          const base = extract(job.task.text);
          if (job.task.brief) {
            const owned = new Set(job.task.brief.ownedKinds);
            return {
              ...base,
              proposals: base.proposals.filter((p) => owned.has(p.kind)),
              concreteOptions: [
                `Develop ${job.task.skill} angle around ${job.task.brief.focus.slice(0, 120)}`,
              ],
              risks: ["Ensure character traits stay consistent with locked canon."],
              crossRoleNotes: [],
            };
          }
          return base;
        }
        if (job.task.skill === "story-architect") {
          const base = extract(job.task.text);
          const reply =
            "Offline Story Architect saved your beat note. Select an AI model for structural pacing and arc analysis.";
          const question = "What irreversible consequence follows if this turning point fails?";
          if (job.task.brief) {
            const owned = new Set(job.task.brief.ownedKinds);
            return {
              reply,
              question,
              proposals: base.proposals.filter((p) => owned.has(p.kind)),
              concreteOptions: ["Raise the immediate cost of hesitation before the scene turns."],
              risks: ["Avoid repeating stakes already resolved in earlier scenes."],
              crossRoleNotes: [],
            };
          }
          return { reply, question, proposals: base.proposals };
        }
        if (job.task.skill === "worldbuild") {
          const base = extract(job.task.text);
          const reply =
            "Offline Worldbuilder saved your setting note. Select an AI model to stress-test world rules and ripple effects.";
          const question = "What practical cost or constraint keeps this part of the world grounded?";
          if (job.task.brief) {
            const owned = new Set(job.task.brief.ownedKinds);
            return {
              reply,
              question,
              proposals: base.proposals.filter((p) => owned.has(p.kind)),
              concreteOptions: ["Anchor the setting rule to a tangible sensory or logistical limit."],
              risks: ["Watch for rules that trivialize the plot obstacle."],
              crossRoleNotes: [],
            };
          }
          return { reply, question, proposals: base.proposals };
        }
        if (job.task.skill === "reader-simulation") {
          const scan = analyzeProse(job.task.text, { format: job.book.project.format, maxNotes: 3 });
          const reply = `Offline Beta Reader received your ${scan.metrics.words}-word passage (${scan.metrics.sentences} sentences) without looking at private story-bible spoilers. Select an AI model for a full first-time reader reaction.`;
          const question = "What should a first-time reader be wondering by the end of this passage?";
          if (job.task.brief) {
            return {
              reply,
              question,
              proposals: [],
              concreteOptions: [
                "Check whether the opening hook makes the immediate tension unmistakable.",
              ],
              risks: ["Watch for unexplained proper nouns before the reader is grounded."],
              crossRoleNotes: [],
            };
          }
          return { reply, question, proposals: [] };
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
