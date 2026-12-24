import { createHash, randomUUID as uuid } from "node:crypto";
import { addAbortListener } from "node:events";
import { dirname } from "node:path";
import { currentCanon, established } from "@bookbind/core";
import { decodeBase64Bytes, inspectRaster, MAX_ARTWORK_BYTES } from "@bookbind/core/artwork";
import { type Spread, spreadSchemaVersion } from "@bookbind/core/layout";
import type { Book, Command, CreativeSkill, Notice, Query, Receipt, Run } from "@bookbind/core/protocol";
import { analyzeSeries, type SeriesReport } from "@bookbind/core/series";
import { closeAcpPool } from "./agents/acp";
import { Providers } from "./agents/providers";
import { formatEditorialReview, instructions, skills } from "./agents/skills";
import type { Job, Provider } from "./agents/types";
import { restoreCopy, validateSpreadReferences } from "./archive";
import { canonName, checkEstablishedTraits, editCanon, editScene, inspect } from "./editing";
import { Library, Rejected, requireValue } from "./library";
import { OrchestrationEngine } from "./orchestration/engine";
import { decideDraftBatch, decideDraftProposal } from "./orchestration/writing";

function buildStarterSpread(
  db: Library,
  book: Book,
  cmd: Extract<Command, { type: "spread.create" }>,
): Spread {
  const existing = book.spreads ?? [];
  const spreadNumber = existing.reduce((max, item) => Math.max(max, item.spreadNumber), 0) + 1;
  const pages = cmd.pages ?? (cmd.kind === "reference-sheet" ? "single" : "double");
  const direction = cmd.direction ?? "ltr";
  const trim =
    pages === "double"
      ? cmd.kind === "picture-book"
        ? { width: 420, height: 280 }
        : { width: 340, height: 260 }
      : { width: 210, height: 297 };
  const safeMargin = 12;
  const gutter = pages === "double" ? 16 : 0;
  const styleId = uuid();
  const halfWidth = pages === "double" ? (trim.width - gutter) / 2 : trim.width;
  const leftPanelId = uuid();
  const rightPanelId = uuid();

  const panels: Spread["panels"] =
    pages === "double"
      ? [
          {
            id: leftPanelId,
            name: "Panel 1",
            role: "scene",
            bounds: {
              x: safeMargin,
              y: safeMargin,
              width: halfWidth - safeMargin - 4,
              height: trim.height - safeMargin * 2,
            },
            bleed: false,
          },
          {
            id: rightPanelId,
            name: "Panel 2",
            role: "scene",
            bounds: {
              x: halfWidth + gutter + 4,
              y: safeMargin,
              width: halfWidth - safeMargin - 4,
              height: trim.height - safeMargin * 2,
            },
            bleed: false,
          },
        ]
      : [
          {
            id: leftPanelId,
            name: cmd.kind === "reference-sheet" ? "Turnaround" : "Panel 1",
            role: cmd.kind === "reference-sheet" ? "turnaround" : "scene",
            bounds: {
              x: safeMargin,
              y: safeMargin,
              width: trim.width - safeMargin * 2,
              height: Math.round((trim.height - safeMargin * 2) * 0.62),
            },
            bleed: false,
          },
          {
            id: rightPanelId,
            name: cmd.kind === "reference-sheet" ? "Expressions" : "Panel 2",
            role: cmd.kind === "reference-sheet" ? "expression" : "scene",
            bounds: {
              x: safeMargin,
              y: safeMargin + Math.round((trim.height - safeMargin * 2) * 0.66),
              width: trim.width - safeMargin * 2,
              height: Math.round((trim.height - safeMargin * 2) * 0.34),
            },
            bleed: false,
          },
        ];

  const scenes: Spread["links"]["scenes"] = [];
  if (cmd.sceneId) {
    const head = db.head(book.project.id, cmd.sceneId);
    scenes.push({ sceneId: head.sceneId, revisionId: head.id, role: "primary" });
  }
  const canon = currentCanon(book.canon)
    .filter(established)
    .slice(0, 8)
    .map((entry) => ({ entityId: entry.id, kind: entry.kind, version: entry.version }));

  return {
    schema: spreadSchemaVersion,
    id: uuid(),
    projectId: book.project.id,
    kind: cmd.kind,
    title: cmd.title,
    spreadNumber,
    direction,
    page: {
      pages,
      unit: "mm",
      trim,
      bleed: { top: 3, right: 3, bottom: 3, left: 3 },
      gutter,
      safeMargin,
    },
    links: { scenes, canon },
    typography: {
      styles: [
        {
          id: styleId,
          name: "Dialogue",
          family: "Source Sans 3",
          sizePt: 11,
          lineHeight: 1.35,
          tracking: 0,
          weight: "regular",
          italic: false,
          align: "left",
          uppercase: false,
        },
      ],
    },
    assets: [],
    panels,
    layers: [],
    lettering: [],
    characterStates: [],
    readingOrder: panels.map((panel) => ({ targetType: "panel", targetId: panel.id })),
  };
}

const DELEGATION_ROLE_LABELS: Record<CreativeSkill, string> = {
  discover: "Story partner",
  "story-architect": "Story architect",
  worldbuild: "Worldbuilder",
  "character-forge": "Character dev",
  "reader-simulation": "Beta reader",
};

function delegatedThreadTitle(role: CreativeSkill, prompt: string): string {
  const prefix = `${DELEGATION_ROLE_LABELS[role]} · `;
  const collapsed = prompt.replace(/\s+/g, " ").trim();
  const budget = Math.min(64, 140 - prefix.length);
  if (collapsed.length <= budget) return `${prefix}${collapsed}`;
  let end = budget - 1;
  const code = collapsed.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${prefix}${collapsed.slice(0, end).trimEnd()}…`;
}

function threadOf(book: Book, id: string) {
  return requireValue(
    book.threads.find((t) => t.id === id),
    "Thread not found in this project.",
  );
}
function begin(
  db: Library,
  book: Book,
  cmd: Extract<Command, { type: "idea.submit" | "correction.request" | "editorial.review" }>,
): Job {
  const thread = threadOf(book, cmd.threadId);
  if (thread.modelId !== cmd.modelId) throw new Rejected("Confirm your selected model before sending.");
  if (
    book.runs.some(
      (run) => run.threadId === thread.id && (run.status === "running" || run.status === "queued"),
    )
  )
    throw new Rejected("This thread already has a run in progress.");
  let task: Job["task"];
  let text: string;
  if (cmd.type === "idea.submit") {
    const skill = cmd.skill ?? "discover";
    task = { skill, text: cmd.text };
    text = cmd.text;
    if (thread.note?.text === text) delete thread.note;
  } else if (cmd.type === "editorial.review") {
    const scene = db.head(book.project.id, cmd.sceneId);
    if (scene.id !== cmd.baseId)
      throw new Rejected("This scene has changed. Save or refresh before requesting a review.");
    if (!scene.doc.text.trim())
      throw new Rejected("Write at least a few words in this scene before requesting a review.");
    task = {
      skill: cmd.skill,
      sceneId: cmd.sceneId,
      baseId: scene.id,
      title: scene.title,
      text: scene.doc.text,
    };
    text =
      cmd.skill === "prose-refine"
        ? `Requested a prose review of “${scene.title}”.`
        : `Requested a dialogue review of “${scene.title}”.`;
  } else {
    const { scene, diagnostic } = inspect(db, book, cmd);
    if (
      book.changes.some(
        (item) =>
          item.status === "pending" &&
          item.baseId === scene.id &&
          item.diagnostic.entityId === cmd.entityId &&
          item.diagnostic.from === cmd.from,
      )
    )
      throw new Rejected("Review the existing proposal for this passage.");
    task = {
      skill: "continuity-check",
      sceneId: cmd.sceneId,
      baseId: scene.id,
      diagnostic,
      excerpt: scene.doc.text.slice(Math.max(0, diagnostic.from - 400), diagnostic.to + 400),
    };
    text = `Requested a continuity edit in “${scene.title}”. ${diagnostic.message}`;
  }
  const now = Date.now();
  const run: Run = {
    id: uuid(),
    threadId: thread.id,
    modelId: cmd.modelId,
    skill: task.skill,
    inputId: uuid(),
    status: "running",
    createdAt: now,
    error: null,
    finishedAt: null,
  };
  book.messages.push({
    id: run.inputId,
    threadId: thread.id,
    text,
    createdAt: now,
    role: "author",
    runId: run.id,
  });
  book.runs.push(run);
  return {
    book,
    scenes: cmd.type === "idea.submit" ? db.heads(book.project.id) : undefined,
    run,
    task,
  };
}

function resolveResult(db: Library, book: Book, run: Run, task: Job["task"], raw: unknown) {
  const now = Date.now();
  let text: string;
  if (
    task.skill === "discover" ||
    task.skill === "story-architect" ||
    task.skill === "worldbuild" ||
    task.skill === "character-forge" ||
    task.skill === "reader-simulation"
  ) {
    const data = skills[task.skill].output.parse(raw);
    text = [data.reply, data.question].filter(Boolean).join("\n\n");
    if (task.skill !== "reader-simulation") {
      for (const concept of data.proposals) {
        const quote = task.text.includes(concept.quote) ? concept.quote : "";
        book.canon.push({
          ...concept,
          quote,
          id: uuid(),
          createdAt: now,
          version: 1,
          status: "proposed",
          sourceId: run.inputId,
          origin: "agent",
        });
      }
    }
  } else if (task.skill === "prose-refine" || task.skill === "dialogue-review") {
    const data = skills[task.skill].output.parse(raw);
    text = formatEditorialReview(data);
  } else if (task.skill === "continuity-check") {
    const data = skills["continuity-check"].output.parse(raw);
    if (data.replacement !== task.diagnostic.expected)
      throw new Rejected("The model proposed a different fact. No edit was created.");
    const { diagnostic } = inspect(db, book, {
      ...task.diagnostic,
      sceneId: task.sceneId,
      baseId: task.baseId,
    });
    text = data.rationale;
    book.changes.push({
      id: uuid(),
      sceneId: task.sceneId,
      baseId: task.baseId,
      runId: run.id,
      createdAt: now,
      diagnostic,
      ...data,
      status: "pending",
      decidedAt: null,
    });
  } else {
    throw new Rejected(`Unsupported direct run skill: ${task.skill}`);
  }
  book.messages.push({
    id: uuid(),
    threadId: run.threadId,
    text,
    role: "agent",
    createdAt: now,
    runId: run.id,
  });
  run.finishedAt = now;
  run.status = "completed";
}

export class Studio {
  readonly library: Library;
  private readonly orchestration: OrchestrationEngine;
  private active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private closed = false;
  private seriesCache?: { projectId: string; report: SeriesReport | null };
  constructor(
    path: string,
    private provider: Provider = new Providers({
      home: path !== ":memory:" ? dirname(path) : undefined,
    }),
    private publish: (event: Notice) => void = () => {},
    private localAdmin = false,
  ) {
    this.library = new Library(path, (event) => {
      // Invalidate the last report on changes to membership, evidence or decisions.
      // Typing in a thread does not require recompiling the series.
      if (
        /^(project\.|canon\.|scene\.|exception\.|change\.|draft\.|orchestration\.|run\.completed)/.test(
          event.kind,
        )
      )
        this.seriesCache = undefined;
      publish({ type: "committed", event });
    });
    this.orchestration = new OrchestrationEngine(this.library, this.provider, this.publish);
  }
  async query(q: Query, requestId: string): Promise<unknown> {
    switch (q.method) {
      case "library":
        return this.library.list();
      case "catalog":
        return this.provider.catalog(q.refresh === true);
      case "providers.config.get":
        return this.provider.getConfig ? this.provider.getConfig() : { acpAgents: [] };
      case "providers.config.set":
        if (!this.localAdmin)
          throw new Rejected(
            "Host provider configuration can only be changed from the local desktop app.",
          );
        if (!this.provider.setConfig)
          throw new Rejected("Provider configuration is unavailable on this server.");
        return this.provider.setConfig(q.config);
      case "acp.registry.search":
        if (!this.provider.searchAcpRegistry) return [];
        return this.provider.searchAcpRegistry(q.search);
      case "antigravity.auth.status":
        return this.provider.antigravityAuthStatus
          ? this.provider.antigravityAuthStatus()
          : { phase: "idle", authorizationUrl: null, message: null };
      case "antigravity.auth.start":
        if (!this.localAdmin)
          throw new Rejected("Antigravity sign-in is only available in the local desktop app.");
        if (!this.provider.antigravityAuthStart)
          throw new Rejected("Antigravity sign-in is unavailable on this server.");
        return this.provider.antigravityAuthStart();
      case "antigravity.auth.submit":
        if (!this.localAdmin)
          throw new Rejected("Antigravity sign-in is only available in the local desktop app.");
        if (!this.provider.antigravityAuthSubmit)
          throw new Rejected("Antigravity sign-in is unavailable on this server.");
        return this.provider.antigravityAuthSubmit(q.code);
      case "antigravity.auth.cancel":
        if (!this.localAdmin)
          throw new Rejected("Antigravity sign-in is only available in the local desktop app.");
        return this.provider.antigravityAuthCancel
          ? this.provider.antigravityAuthCancel()
          : { phase: "idle", authorizationUrl: null, message: null };
      case "antigravity.auth.logout":
        if (!this.localAdmin)
          throw new Rejected("Antigravity sign-in is only available in the local desktop app.");
        return this.provider.antigravityAuthLogout
          ? this.provider.antigravityAuthLogout()
          : { phase: "idle", authorizationUrl: null, message: null };
      case "snapshot":
        return this.library.snapshot(q.projectId);
      case "series": {
        if (this.seriesCache?.projectId === q.projectId) return this.seriesCache.report;
        const projects = this.library.list();
        const target = requireValue(
          projects.find((p) => p.id === q.projectId),
          "This book no longer exists.",
        );
        if (!target.series || target.seriesPaused) return null;
        const key = canonName(target.series);
        const peers = projects
          .filter(
            (item) =>
              item.id !== target.id &&
              !item.seriesPaused &&
              item.series &&
              canonName(item.series) === key,
          )
          .sort(
            (a, b) =>
              (a.volume ?? Infinity) - (b.volume ?? Infinity) ||
              a.createdAt - b.createdAt ||
              a.id.localeCompare(b.id),
          );
        // Keep the selected book in the analysis even if it is an older volume.
        const inputs = [target, ...peers.slice(0, 49)].map((item) => ({
          book: this.library.seriesSnapshot(item),
          volume: item.volume ?? null,
        }));
        const report = analyzeSeries(target.series, inputs, q.projectId);
        if (peers.length >= 50) report.summary.truncated = true;
        this.seriesCache = { projectId: q.projectId, report };
        return report;
      }
      case "asset":
        return this.library.getAsset(q.projectId, q.contentHash);
      case "revision":
        return this.library.revision(q.projectId, q.revisionId);
      case "export":
        return this.library.export(q.projectId);
      case "events":
        return this.library.events(q.after);
      case "dispatch":
        return this.dispatch(q.command, requestId);
    }
  }

  async dispatch(cmd: Command, key: string = uuid()): Promise<Receipt> {
    const db = this.library;
    let after: (() => void) | undefined;
    const receipt = db.write(key, cmd.type, cmd, () => {
      const now = Date.now();
      if (cmd.type === "project.create") {
        const id = uuid();
        const series = cmd.series?.trim() || null;
        const volume = series ? (cmd.volume ?? null) : null;
        db.save({
          project: {
            id,
            title: cmd.title,
            format: cmd.format,
            ...(series ? { series } : {}),
            ...(volume ? { volume } : {}),
            createdAt: now,
            updatedAt: now,
          },
          threads: [],
          messages: [],
          runs: [],
          canon: [],
          changes: [],
          exceptions: [],
          voice: { preferences: "", sample: "" },
        });
        return { projectId: id, id };
      }
      if (cmd.type === "project.import") {
        const { book, revisions, assets } = restoreCopy(cmd.archive);
        const id = book.project.id;
        book.project.updatedAt = now;
        db.save(book);
        for (const rev of revisions) db.append(id, rev);
        if (assets) {
          for (const asset of assets) {
            db.putAsset(
              id,
              {
                contentHash: asset.contentHash,
                mediaType: asset.mediaType,
                widthPx: asset.widthPx,
                heightPx: asset.heightPx,
                bytes: decodeBase64Bytes(asset.dataBase64, MAX_ARTWORK_BYTES),
              },
              now,
            );
          }
        }
        return { projectId: id, id };
      }
      const { projectId } = cmd;
      const book = db.get(projectId);
      let id: string;
      switch (cmd.type) {
        case "project.settings":
          if (
            book.project.title !== cmd.base.title ||
            book.project.format !== cmd.base.format ||
            (book.project.series ?? null) !== (cmd.base.series ?? null) ||
            (book.project.volume ?? null) !== (cmd.base.volume ?? null) ||
            Boolean(book.project.seriesPaused) !== Boolean(cmd.base.seriesPaused) ||
            book.voice.sample !== cmd.base.voice.sample ||
            book.voice.preferences !== cmd.base.voice.preferences
          )
            throw new Rejected("Book settings have changed. Reopen settings to compare your edits.");
          book.project.title = cmd.title;
          book.project.format = cmd.format;
          if (cmd.series) {
            book.project.series = cmd.series;
            if (cmd.seriesPaused === true) book.project.seriesPaused = true;
            else if (cmd.seriesPaused === false) delete book.project.seriesPaused;
            if (cmd.volume) book.project.volume = cmd.volume;
            else delete book.project.volume;
          } else {
            delete book.project.series;
            delete book.project.seriesPaused;
            delete book.project.volume;
          }
          book.voice = cmd.voice;
          id = projectId;
          break;
        case "thread.create": {
          const parent = cmd.parentId ? threadOf(book, cmd.parentId) : null;
          id = uuid();
          book.threads.push({
            id,
            title: cmd.title,
            createdAt: now,
            modelId: parent?.modelId ?? null,
            parentId: parent?.id ?? null,
            ...(parent ? { forkAt: book.messages.length } : {}),
            ...(cmd.draft ? { note: { id: uuid(), text: cmd.draft } } : {}),
          });
          break;
        }
        case "thread.note": {
          const thread = threadOf(book, cmd.threadId);
          if ((thread.note?.id ?? null) !== cmd.baseId)
            throw new Rejected("This draft changed elsewhere. Keep your words in a separate thread.");
          id = uuid();
          thread.note = { id, text: cmd.text };
          break;
        }
        case "thread.model": {
          const thread = threadOf(book, cmd.threadId);
          thread.modelId = cmd.modelId;
          id = thread.id;
          break;
        }
        case "idea.submit":
        case "correction.request":
        case "editorial.review": {
          if (this.active.size + this.orchestration.activeCount >= 4)
            throw new Rejected("Four runs are already active. Wait for one to finish.");
          const job = begin(db, book, cmd);
          id = job.run.id;
          after = () => this.start(job);
          break;
        }
        case "thread.delegate": {
          const available = 4 - (this.active.size + this.orchestration.activeCount);
          if (cmd.roles.length > available)
            throw new Rejected(
              `Not enough run slots for ${cmd.roles.length} parallel partners (${Math.max(0, available)} of 4 available across open books). Wait for active runs to finish or select fewer partners.`,
            );
          const parent = threadOf(book, cmd.parentThreadId);
          if (parent.modelId !== cmd.modelId)
            throw new Rejected("Confirm your selected model before sending.");
          if (book.threads.length + cmd.roles.length > 200)
            throw new Rejected("This book has reached the 200-thread limit.");
          const batchId = uuid();
          const forkAt = book.messages.length;
          if (parent.note?.text === cmd.text) delete parent.note;
          const pending: Array<{ run: Run; skill: CreativeSkill }> = [];
          for (const role of cmd.roles) {
            const childId = uuid();
            const runId = uuid();
            const inputId = uuid();
            book.threads.push({
              id: childId,
              title: delegatedThreadTitle(role, cmd.text),
              createdAt: now,
              modelId: cmd.modelId,
              parentId: parent.id,
              forkAt,
              delegated: { batchId, role },
            });
            const run: Run = {
              id: runId,
              threadId: childId,
              modelId: cmd.modelId,
              skill: role,
              inputId,
              status: "running",
              createdAt: now,
              error: null,
              finishedAt: null,
            };
            book.messages.push({
              id: inputId,
              threadId: childId,
              text: cmd.text,
              createdAt: now,
              role: "author",
              runId,
            });
            book.runs.push(run);
            pending.push({ run, skill: role });
          }
          const scenes = db.heads(book.project.id);
          const jobs: Job[] = pending.map(({ run, skill }) => ({
            book: structuredClone(book),
            scenes,
            run: structuredClone(run),
            task: { skill, text: cmd.text },
          }));
          id = batchId;
          after = () => {
            for (const job of jobs) this.start(job);
          };
          break;
        }
        case "orchestration.start": {
          const started = this.orchestration.prepareStart(book, cmd);
          id = started.batchId;
          after = started.after;
          break;
        }
        case "orchestration.approvePlan": {
          const approved = this.orchestration.prepareApprovePlan(book, cmd);
          id = approved.id;
          after = approved.after;
          break;
        }
        case "orchestration.cancel": {
          const cancelled = this.orchestration.prepareCancel(book, cmd);
          id = cancelled.id;
          after = cancelled.after;
          break;
        }
        case "orchestration.retryTask": {
          const retried = this.orchestration.prepareRetryTask(book, cmd);
          id = retried.runId;
          after = retried.after;
          break;
        }
        case "orchestration.retrySynthesis": {
          const resumed = this.orchestration.prepareRetrySynthesis(book, cmd);
          id = resumed.id;
          after = resumed.after;
          break;
        }
        case "orchestration.resolveConflict": {
          id = this.orchestration.resolveConflict(book, cmd);
          break;
        }
        case "orchestration.redraft": {
          const redrafted = this.orchestration.prepareRedraft(book, cmd);
          id = redrafted.runId;
          after = redrafted.after;
          break;
        }
        case "draft.request": {
          const requested = this.orchestration.prepareDraftRequest(book, cmd);
          id = requested.runId;
          after = requested.after;
          break;
        }
        case "draft.decide": {
          id = decideDraftProposal(db, book, cmd);
          break;
        }
        case "draft.decideBatch": {
          id = decideDraftBatch(db, book, cmd);
          break;
        }
        case "run.cancel": {
          const run = requireValue(
            book.runs.find(
              (r) => r.id === cmd.runId && (r.status === "running" || r.status === "queued"),
            ),
            "This run has already ended.",
          );
          run.status = "cancelled";
          run.finishedAt = now;
          const postCancel = this.orchestration.syncCancelledRun(book, run, now);
          id = run.id;
          after = () => {
            this.active.get(run.id)?.abort.abort();
            this.active.delete(run.id);
            this.orchestration.cancelRun(run.id);
            postCancel?.();
          };
          break;
        }
        case "canon.create":
        case "canon.edit":
        case "canon.decide":
          id = editCanon(book, cmd);
          break;
        case "canon.inherit": {
          if (cmd.sourceProjectId === projectId)
            throw new Rejected("Choose a canon entry from another volume in this series.");
          const series = book.project.series;
          if (!series || book.project.seriesPaused)
            throw new Rejected("Join a series in Book settings before inheriting canon.");
          const sourceBook = db.get(cmd.sourceProjectId);
          const sourceSeries = sourceBook.project.series;
          if (
            !sourceSeries ||
            sourceBook.project.seriesPaused ||
            canonName(sourceSeries) !== canonName(series)
          )
            throw new Rejected(
              "Canon can only be inherited from another active book in the same series.",
            );
          const sourceEntry = requireValue(
            currentCanon(sourceBook.canon).find(
              (entry) =>
                entry.id === cmd.sourceEntityId &&
                entry.version === cmd.sourceVersion &&
                established(entry),
            ),
            "This series canon entry changed or is no longer established.",
          );
          if (
            currentCanon(book.canon).some(
              (entry) =>
                entry.kind === sourceEntry.kind && canonName(entry.name) === canonName(sourceEntry.name),
            )
          )
            throw new Rejected(
              "A local entry already uses this name. Compare it in the story bible before importing.",
            );
          checkEstablishedTraits(sourceEntry);
          const inheritedId = uuid();
          book.canon.push({
            id: inheritedId,
            version: 1,
            kind: sourceEntry.kind,
            name: sourceEntry.name,
            description: sourceEntry.description,
            facts: sourceEntry.facts.map((item) => ({ ...item })),
            quote: "",
            inheritedFrom: {
              projectId: sourceBook.project.id,
              title: sourceBook.project.title,
              volume: sourceBook.project.volume ?? null,
              entityId: sourceEntry.id,
              version: sourceEntry.version,
              status: sourceEntry.status === "locked" ? "locked" : "approved",
              origin: sourceEntry.origin,
            },
            status: "approved",
            origin: "author",
            sourceId: null,
            createdAt: now,
          });
          id = inheritedId;
          break;
        }
        case "spread.create": {
          const spreads = book.spreads ?? [];
          if (spreads.length >= 200) throw new Rejected("This book has reached the 200-spread limit.");
          const created = buildStarterSpread(db, book, cmd);
          book.spreads = [...spreads, created];
          id = created.id;
          break;
        }
        case "spread.save": {
          const spreads = book.spreads ?? [];
          const index = spreads.findIndex((item) => item.id === cmd.spread.id);
          if (index < 0) throw new Rejected("Spread not found in this book.");
          if (JSON.stringify(spreads[index]) !== JSON.stringify(cmd.base))
            throw new Rejected("This spread changed elsewhere. Reload it before saving.");
          const canonVersions = new Set(book.canon.map((entry) => `${entry.id}/${entry.version}`));
          const canonEntities = new Set(book.canon.map((entry) => entry.id));
          validateSpreadReferences(
            cmd.spread,
            projectId,
            db.revisionScenes(projectId),
            canonVersions,
            canonEntities,
            "Spread",
          );
          const storedByHash = new Map(db.listAssets(projectId).map((item) => [item.contentHash, item]));
          for (const asset of cmd.spread.assets) {
            const stored = storedByHash.get(asset.source.contentHash);
            if (!stored)
              throw new Rejected(
                "Spread references artwork that is not stored in this book. Attach artwork first.",
              );
            if (
              stored.mediaType !== asset.mediaType ||
              stored.widthPx !== asset.dimensions.widthPx ||
              stored.heightPx !== asset.dimensions.heightPx
            )
              throw new Rejected("Spread asset metadata disagrees with its stored artwork.");
          }
          book.spreads = spreads.map((item, i) => (i === index ? cmd.spread : item));
          const referenced = new Set<string>();
          for (const spread of book.spreads) {
            for (const asset of spread.assets) referenced.add(asset.source.contentHash);
          }
          db.pruneAssets(projectId, referenced);
          id = cmd.spread.id;
          break;
        }
        case "spread.attachAsset": {
          const spreads = book.spreads ?? [];
          const index = spreads.findIndex((item) => item.id === cmd.spreadId);
          if (index < 0) throw new Rejected("Spread not found in this book.");
          const existing = spreads[index];
          if (!existing || JSON.stringify(existing) !== JSON.stringify(cmd.base))
            throw new Rejected("This spread changed elsewhere. Reload it before attaching artwork.");
          if (cmd.panelId !== null && !existing.panels.some((panel) => panel.id === cmd.panelId))
            throw new Rejected("Selected panel no longer exists on this spread.");
          if (existing.assets.length >= 200)
            throw new Rejected("This spread has reached the 200-asset limit.");
          if (existing.layers.length >= 500)
            throw new Rejected("This spread has reached the 500-layer limit.");
          let bytes: Uint8Array;
          try {
            bytes = decodeBase64Bytes(cmd.dataBase64, MAX_ARTWORK_BYTES);
          } catch (error) {
            throw new Rejected(
              error instanceof Error ? error.message : "Invalid binary artwork encoding.",
            );
          }
          const info = inspectRaster(bytes);
          if (!info)
            throw new Rejected(
              "Only valid PNG, JPEG, or WebP raster artwork up to 4 MiB and 40M pixels is supported.",
            );
          const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
          db.putAsset(
            projectId,
            {
              contentHash,
              mediaType: info.mediaType,
              widthPx: info.widthPx,
              heightPx: info.heightPx,
              bytes,
            },
            now,
          );
          const assetId = uuid();
          const layerId = uuid();
          const nextZ = existing.layers.reduce((max, layer) => Math.max(max, layer.zIndex), 0) + 1;
          const updated: Spread = {
            ...existing,
            assets: [
              ...existing.assets,
              {
                id: assetId,
                kind: cmd.kind,
                label: cmd.label,
                mediaType: info.mediaType,
                dimensions: { widthPx: info.widthPx, heightPx: info.heightPx },
                source: {
                  origin: cmd.origin,
                  contentHash,
                  creator: cmd.creator,
                },
                rights: cmd.rights,
              },
            ],
            layers: [
              ...existing.layers,
              {
                id: layerId,
                name: cmd.label,
                kind: cmd.kind === "reference" ? "reference" : "background",
                panelId: cmd.panelId,
                zIndex: nextZ,
                visible: true,
                opacity: 1,
                assetId,
                canonEntityIds: [],
              },
            ],
          };
          const canonVersions = new Set(book.canon.map((entry) => `${entry.id}/${entry.version}`));
          const canonEntities = new Set(book.canon.map((entry) => entry.id));
          validateSpreadReferences(
            updated,
            projectId,
            db.revisionScenes(projectId),
            canonVersions,
            canonEntities,
            "Spread",
          );
          book.spreads = spreads.map((item, i) => (i === index ? updated : item));
          id = assetId;
          break;
        }
        case "spread.delete": {
          const spreads = book.spreads ?? [];
          if (!spreads.some((item) => item.id === cmd.spreadId))
            throw new Rejected("Spread not found in this book.");
          book.spreads = spreads.filter((item) => item.id !== cmd.spreadId);
          const referenced = new Set<string>();
          for (const spread of book.spreads) {
            for (const asset of spread.assets) referenced.add(asset.source.contentHash);
          }
          db.pruneAssets(projectId, referenced);
          id = cmd.spreadId;
          break;
        }
        default:
          id = editScene(db, book, cmd);
      }
      book.project.updatedAt = now;
      db.save(book);
      return { projectId, id };
    });
    after?.();
    return receipt;
  }

  private start(job: Job) {
    const { id } = job.run;
    const abort = new AbortController();
    const done = this.execute(job, abort.signal).finally(() => this.active.delete(id));
    this.active.set(id, { abort, done });
  }
  private async execute(job: Job, stop: AbortSignal) {
    const projectId = job.book.project.id;
    const runId = job.run.id;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(120000)]);
    const progress = (stage: string) => {
      if (!signal.aborted && !this.closed) this.publish({ type: "progress", projectId, runId, stage });
    };
    const finish = (kind: string, apply: (book: Book, run: Run) => void) => {
      if (this.closed || stop.aborted) return;
      this.library.write(uuid(), kind, { projectId, runId }, () => {
        const book = this.library.get(projectId);
        const run = requireValue(
          book.runs.find((r) => r.id === runId && r.status === "running"),
          "This run has ended.",
        );
        apply(book, run);
        book.project.updatedAt = Date.now();
        this.library.save(book);
        return { projectId, id: runId };
      });
    };
    try {
      progress("Gathering relevant notes");
      signal.throwIfAborted();
      const cancelled = Promise.withResolvers<never>();
      const stopWaiting = addAbortListener(signal, () => cancelled.reject(signal.reason));
      const catalog = await Promise.race([this.provider.catalog(), cancelled.promise]).finally(() =>
        stopWaiting[Symbol.dispose](),
      );
      const model = requireValue(
        catalog.models.find((m) => m.id === job.run.modelId),
        "This model is unavailable. Select another model to retry.",
      );
      signal.throwIfAborted();
      const answer = await this.provider.generate(model, job, instructions(job), signal, progress);
      signal.throwIfAborted();
      finish("run.completed", (book, run) => resolveResult(this.library, book, run, job.task, answer));
    } catch (error) {
      if (this.closed || stop.aborted) return;
      const message = signal.aborted
        ? "This run timed out. Your input is saved."
        : error instanceof Rejected
          ? error.message
          : "The provider did not return a valid proposal. Your input is saved. Try another model or retry.";
      finish("run.failed", (_book, run) => {
        run.status = "failed";
        run.error = message;
        run.finishedAt = Date.now();
      });
    }
  }
  async idle() {
    await Promise.all([
      Promise.all([...this.active.values()].map((task) => task.done)),
      this.orchestration.idle(),
    ]);
  }
  close() {
    this.closed = true;
    for (const task of this.active.values()) task.abort.abort();
    this.orchestration.close();
    closeAcpPool();
    this.library.close();
  }
}
