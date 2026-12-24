import { createHash, randomUUID } from "node:crypto";
import { type Canon, established, type Manuscript } from "@bookbind/core";
import {
  decodeBase64Bytes,
  decodedBase64Length,
  inspectRaster,
  MAX_ARTWORK_BYTES,
  MAX_PROJECT_ARTWORK_BYTES,
} from "@bookbind/core/artwork";
import { applyReplacement, matchesCanonFact } from "@bookbind/core/compiler";
import type { Spread } from "@bookbind/core/layout";
import {
  type Archive,
  type Change,
  type Message,
  project,
  type Run,
  type Scene,
  type Thread,
} from "@bookbind/core/protocol";
import { checkEstablishedTraits } from "./editing";
import { Rejected } from "./library";

export const RESTORED_COPY_SUFFIX = " (restored copy)";
export const ARCHIVED_RUN_INTERRUPTED =
  "This run was still waiting when the book was archived. Your input is saved. Retry when ready.";

/**
 * Validates an archive that the schema already parsed, then returns an independent copy under a new
 * project identity. Nothing is written, no archived content is executed and the input is never changed.
 * Rejection messages name only the kind and position of a fault, never what the author wrote.
 */
export function restoreCopy(input: Archive): Archive {
  verify(input);
  const copy: Archive = structuredClone(input);
  const now = Date.now();
  for (const run of copy.book.runs) {
    if (run.status !== "running" && run.status !== "queued") continue;
    run.status = "interrupted";
    run.finishedAt = now;
    run.error = ARCHIVED_RUN_INTERRUPTED;
  }
  if (copy.book.batches) {
    for (const batch of copy.book.batches) {
      const inFlight =
        batch.status === "planning" ||
        batch.status === "executing" ||
        batch.status === "critiquing" ||
        batch.status === "synthesizing";
      if (!inFlight) continue;
      batch.status = "interrupted";
      batch.updatedAt = now;
      batch.finishedAt = now;
      for (const task of batch.tasks) {
        if (task.status === "queued" || task.status === "running") {
          task.status = "interrupted";
          task.error = ARCHIVED_RUN_INTERRUPTED;
          task.finishedAt = now;
        }
      }
      if (
        batch.critique &&
        (batch.critique.status === "pending" || batch.critique.status === "running")
      ) {
        batch.critique.status = "interrupted";
        batch.critique.error = ARCHIVED_RUN_INTERRUPTED;
        batch.critique.finishedAt = now;
      }
      if (
        batch.synthesis &&
        (batch.synthesis.status === "pending" || batch.synthesis.status === "running")
      ) {
        batch.synthesis.status = "interrupted";
        batch.synthesis.error = ARCHIVED_RUN_INTERRUPTED;
        batch.synthesis.finishedAt = now;
      }
    }
  }
  copy.book.project.id = randomUUID();
  // A restored snapshot must never become a new authority for the live series.
  if (copy.book.project.series) copy.book.project.seriesPaused = true;
  copy.book.project.title = restoredTitle(copy.book.project.title);
  if (copy.book.spreads) {
    for (const item of copy.book.spreads) item.projectId = copy.book.project.id;
  }
  return copy;
}

function restoredTitle(title: string): string {
  const name = `${title}${RESTORED_COPY_SUFFIX}`;
  if (project.shape.title.safeParse(name).success) return name;
  return `${title.slice(0, -RESTORED_COPY_SUFFIX.length).trimEnd()}${RESTORED_COPY_SUFFIX}`;
}

/** Structural equality for a manuscript, so a correction must reproduce the edit exactly, marks included. */
function sameManuscript(a: Manuscript, b: Manuscript): boolean {
  if (a.text !== b.text || a.marks.length !== b.marks.length) return false;
  return a.marks.every((mark, index) => {
    const other = b.marks[index];
    return (
      other !== undefined && mark.type === other.type && mark.from === other.from && mark.to === other.to
    );
  });
}

export function validateSpreadReferences(
  item: Spread,
  projectId: string,
  revisionScenes: ReadonlyMap<string, string>,
  canonVersions: ReadonlySet<string>,
  canonEntities: ReadonlySet<string>,
  label: string,
): void {
  if (item.projectId !== projectId) throw new Rejected(`${label} belongs to another project.`);

  const panelIds = new Set<string>();
  for (const panel of item.panels) {
    if (panelIds.has(panel.id)) throw new Rejected(`${label} repeats a panel id.`);
    panelIds.add(panel.id);
  }
  const assetIds = new Set<string>();
  for (const asset of item.assets) {
    if (assetIds.has(asset.id)) throw new Rejected(`${label} repeats an asset id.`);
    assetIds.add(asset.id);
  }
  const styleIds = new Set<string>();
  for (const style of item.typography.styles) {
    if (styleIds.has(style.id)) throw new Rejected(`${label} repeats a style id.`);
    styleIds.add(style.id);
  }
  const layerIds = new Set<string>();
  for (const layer of item.layers) {
    if (layerIds.has(layer.id)) throw new Rejected(`${label} repeats a layer id.`);
    if (layer.panelId !== null && !panelIds.has(layer.panelId))
      throw new Rejected(`${label} layer references an unknown panel.`);
    if (layer.assetId !== null && !assetIds.has(layer.assetId))
      throw new Rejected(`${label} layer references an unknown asset.`);
    for (const entityId of layer.canonEntityIds) {
      if (!canonEntities.has(entityId))
        throw new Rejected(`${label} layer references an unknown canon entity.`);
    }
    layerIds.add(layer.id);
  }
  const letteringIds = new Set<string>();
  for (const letter of item.lettering) {
    if (letteringIds.has(letter.id)) throw new Rejected(`${label} repeats a lettering id.`);
    if (letter.panelId !== null && !panelIds.has(letter.panelId))
      throw new Rejected(`${label} lettering references an unknown panel.`);
    if (letter.layerId !== null && !layerIds.has(letter.layerId))
      throw new Rejected(`${label} lettering references an unknown layer.`);
    if (!styleIds.has(letter.styleId))
      throw new Rejected(`${label} lettering references an unknown style.`);
    if (letter.speakerEntityId !== null && !canonEntities.has(letter.speakerEntityId))
      throw new Rejected(`${label} lettering references an unknown speaker.`);
    letteringIds.add(letter.id);
  }
  const seenOrder = new Set<string>();
  for (const entry of item.readingOrder) {
    const valid =
      entry.targetType === "panel" ? panelIds.has(entry.targetId) : letteringIds.has(entry.targetId);
    if (!valid) throw new Rejected(`${label} reading order references an unknown item.`);
    const key = `${entry.targetType}:${entry.targetId}`;
    if (seenOrder.has(key)) throw new Rejected(`${label} reading order repeats an item.`);
    seenOrder.add(key);
  }
  for (const link of item.links.scenes) {
    if (revisionScenes.get(link.revisionId) !== link.sceneId)
      throw new Rejected(`${label} references an unknown scene revision.`);
  }
  for (const link of item.links.canon) {
    if (!canonVersions.has(`${link.entityId}/${link.version}`))
      throw new Rejected(`${label} references an unknown canon version.`);
  }
  const stateIds = new Set<string>();
  for (const state of item.characterStates) {
    if (stateIds.has(state.id)) throw new Rejected(`${label} repeats a character state id.`);
    if (
      (state.panelId !== null && !panelIds.has(state.panelId)) ||
      (state.layerId !== null && !layerIds.has(state.layerId)) ||
      (state.referenceAssetId !== null && !assetIds.has(state.referenceAssetId)) ||
      !canonVersions.has(`${state.entityId}/${state.canonVersion}`)
    )
      throw new Rejected(`${label} character state references an unknown target.`);
    stateIds.add(state.id);
  }
}

function verify(input: Archive): void {
  const { book, revisions } = input;
  // Threads, scenes, revisions, messages, runs and changes share one project-scoped namespace.
  const ids = new Set<string>();
  const unique = (kind: string, index: number, id: string) => {
    if (ids.has(id)) throw new Rejected(`Archive ${kind} ${index} repeats an id.`);
    ids.add(id);
  };

  const threads = new Map<string, Thread>();
  const delegationBatches = new Map<
    string,
    { parentId: string; forkAt: number; roles: Set<string>; index: number }
  >();
  book.threads.forEach((thread, index) => {
    unique("thread", index, thread.id);
    // A parent always precedes its children, so the array is the creation order and cannot cycle.
    if (thread.parentId !== null && !threads.has(thread.parentId))
      throw new Rejected(`Archive thread ${index} does not follow its parent.`);
    if (thread.forkAt !== undefined && (!thread.parentId || thread.forkAt > book.messages.length))
      throw new Rejected("Invalid thread branch boundary.");
    if (thread.delegated) {
      if (!thread.parentId || thread.forkAt === undefined)
        throw new Rejected(`Archive thread ${index} has invalid delegation metadata.`);
      const batch = delegationBatches.get(thread.delegated.batchId);
      if (batch) {
        if (
          batch.parentId !== thread.parentId ||
          batch.forkAt !== thread.forkAt ||
          batch.roles.has(thread.delegated.role)
        )
          throw new Rejected(`Archive thread ${index} has inconsistent delegation batch metadata.`);
        batch.roles.add(thread.delegated.role);
      } else {
        unique("delegation batch", index, thread.delegated.batchId);
        delegationBatches.set(thread.delegated.batchId, {
          parentId: thread.parentId,
          forkAt: thread.forkAt,
          roles: new Set([thread.delegated.role]),
          index,
        });
      }
    }
    threads.set(thread.id, thread);
  });
  const orchestratedBatchIds = new Set((book.batches ?? []).map((item) => item.id));
  for (const [batchId, batch] of delegationBatches.entries()) {
    const minRoles = orchestratedBatchIds.has(batchId) ? 1 : 2;
    const maxRoles = orchestratedBatchIds.has(batchId) ? 6 : 4;
    if (batch.roles.size < minRoles || batch.roles.size > maxRoles)
      throw new Rejected(`Archive thread ${batch.index} has an invalid delegation batch size.`);
  }

  const messages = new Map<string, Message>();
  book.messages.forEach((message, index) => {
    unique("message", index, message.id);
    if (!threads.has(message.threadId))
      throw new Rejected(`Archive message ${index} names an unknown thread.`);
    messages.set(message.id, message);
  });
  const runs = new Map<string, Run>();
  const earliestRunByThread = new Map<string, { run: Run; index: number }>();
  book.runs.forEach((run, index) => {
    unique("run", index, run.id);
    const author = messages.get(run.inputId);
    const owner = threads.get(run.threadId);
    if (!owner) throw new Rejected(`Archive run ${index} names an unknown thread.`);
    const authored =
      author?.role === "author" && author.threadId === run.threadId && author.runId === run.id;
    if (!authored) throw new Rejected(`Archive run ${index} has no author input.`);
    const existing = earliestRunByThread.get(run.threadId);
    if (!existing || run.createdAt < existing.run.createdAt)
      earliestRunByThread.set(run.threadId, { run, index });
    runs.set(run.id, run);
  });
  for (const [threadId, { run, index }] of earliestRunByThread) {
    const owner = threads.get(threadId);
    if (owner?.delegated && run.skill !== owner.delegated.role)
      throw new Rejected(`Archive run ${index} disagrees with its delegated branch role.`);
  }
  book.messages.forEach((message, index) => {
    const run = runs.get(message.runId);
    const linked =
      run?.threadId === message.threadId && (message.role !== "author" || run.inputId === message.id);
    if (!linked) throw new Rejected(`Archive message ${index} is not linked to its run.`);
  });

  const canon = new Map<string, Canon>();
  const sources = new Map<string, string>();
  const versions = new Map<string, { top: number; count: number; index: number }>();
  book.canon.forEach((entry, index) => {
    if (canon.has(`${entry.id}/${entry.version}`))
      throw new Rejected(`Archive canon ${index} has a broken version history.`);
    // Agent canon cites the author's message it was discovered from; manual canon cites nothing.
    if (
      (entry.origin === "author") !== (entry.sourceId === null) ||
      (entry.sourceId !== null && messages.get(entry.sourceId)?.role !== "author")
    )
      throw new Rejected(`Archive canon ${index} is not sourced from an author message.`);
    if (established(entry)) checkEstablishedTraits(entry);
    const citation = JSON.stringify(entry.inheritedFrom ?? null);
    if (
      (entry.inheritedFrom && entry.origin !== "author") ||
      (sources.has(entry.id) && sources.get(entry.id) !== citation)
    )
      throw new Rejected(`Archive canon ${index} has inconsistent series source information.`);
    sources.set(entry.id, citation);
    canon.set(`${entry.id}/${entry.version}`, entry);
    const record = versions.get(entry.id) ?? { top: 0, count: 0, index };
    versions.set(entry.id, {
      top: Math.max(record.top, entry.version),
      count: record.count + 1,
      index: record.index,
    });
  });
  for (const { top, count, index } of versions.values()) {
    // Distinct versions in 1..top are exactly 1..top only when there are `top` of them.
    if (top !== count) throw new Rejected(`Archive canon ${index} has a broken version history.`);
  }

  const history = new Map<string, Scene>();
  const heads = new Map<string, string>();
  revisions.forEach((revision, index) => {
    unique("revision", index, revision.id);
    const head = heads.get(revision.sceneId);
    if (head === undefined) {
      unique("scene", index, revision.sceneId);
      if (revision.parentId !== null)
        throw new Rejected(`Archive revision ${index} does not follow the scene head.`);
    } else if (revision.parentId !== head) {
      throw new Rejected(`Archive revision ${index} does not follow the scene head.`);
    }
    // A source must already exist, so restore and fork links can only point backwards.
    if (revision.sourceId !== null && !history.has(revision.sourceId))
      throw new Rejected(`Archive revision ${index} has an unknown source.`);
    if ((revision.reason === "correction") !== (revision.changeId !== null))
      throw new Rejected(`Archive revision ${index} has no accepted change.`);
    heads.set(revision.sceneId, revision.id);
    history.set(revision.id, revision);
  });

  const accepted = new Map<string, [number, Change]>();
  book.changes.forEach((change, index) => {
    unique("change", index, change.id);
    const base = history.get(change.baseId);
    if (base?.sceneId !== change.sceneId)
      throw new Rejected(`Archive change ${index} has no base revision.`);
    if (runs.get(change.runId)?.status !== "completed")
      throw new Rejected(`Archive change ${index} has no completed run.`);
    const { diagnostic } = change;
    const entry = canon.get(`${diagnostic.entityId}/${diagnostic.version}`);
    const approved =
      entry !== undefined &&
      established(entry) &&
      entry.facts.some((fact) => matchesCanonFact(fact, diagnostic.key, diagnostic.expected));
    if (!approved) throw new Rejected(`Archive change ${index} does not match approved canon.`);
    if (change.replacement !== diagnostic.expected)
      throw new Rejected(`Archive change ${index} does not match its expected replacement.`);
    const text = base.doc.text;
    if (
      diagnostic.from >= diagnostic.to ||
      diagnostic.to > text.length ||
      text.slice(diagnostic.from, diagnostic.to) !== diagnostic.actual
    )
      throw new Rejected(`Archive change ${index} does not match the base manuscript.`);
    // A pending change was never decided; an accepted or rejected one was. Outdated is either.
    if (
      change.status === "pending"
        ? change.decidedAt !== null
        : change.status !== "outdated" && change.decidedAt === null
    )
      throw new Rejected(`Archive change ${index} disagrees with its decision.`);
    if (change.status === "accepted") accepted.set(change.id, [index, change]);
  });
  revisions.forEach((revision, index) => {
    if (revision.changeId === null) return;
    const recorded = accepted.get(revision.changeId)?.[1];
    if (recorded?.sceneId !== revision.sceneId || recorded.baseId !== revision.parentId)
      throw new Rejected(`Archive revision ${index} has no accepted change.`);
    const base = history.get(recorded.baseId);
    if (base === undefined) throw new Rejected(`Archive revision ${index} has no accepted change.`);
    const corrected = applyReplacement(base.doc, recorded.diagnostic, recorded.replacement);
    if (revision.title !== base.title)
      throw new Rejected(`Archive revision ${index} does not match the corrected title.`);
    if (!sameManuscript(revision.doc, corrected))
      throw new Rejected(`Archive revision ${index} does not match the corrected manuscript.`);
    accepted.delete(revision.changeId);
  });
  for (const [index] of accepted.values())
    throw new Rejected(`Archive change ${index} is not recorded in the manuscript.`);

  const exceptions = new Set<string>();
  book.exceptions.forEach((exception, index) => {
    if (exceptions.has(exception.id)) throw new Rejected(`Archive exception ${index} repeats an id.`);
    const base = history.get(exception.baseId);
    const origin = exception.origin ? history.get(exception.origin.baseId) : undefined;
    const bound =
      (!exception.origin ||
        (origin?.sceneId === exception.sceneId && exception.origin.from < origin.doc.text.length)) &&
      base?.sceneId === exception.sceneId &&
      canon.has(`${exception.entityId}/${exception.version}`) &&
      exception.from <= base.doc.text.length;
    if (!bound) throw new Rejected(`Archive exception ${index} is not bound to the manuscript.`);
    exceptions.add(exception.id);
  });

  const batchIds = new Set<string>();
  if (book.batches) {
    book.batches.forEach((batch, index) => {
      if (batchIds.has(batch.id)) throw new Rejected(`Archive batch ${index} repeats an id.`);
      batchIds.add(batch.id);
      if (!threads.has(batch.parentThreadId))
        throw new Rejected(`Archive batch ${index} names an unknown parent thread.`);
      if (batch.forkAt > book.messages.length)
        throw new Rejected(`Archive batch ${index} has an invalid fork boundary.`);
      if (batch.planRunId !== null && !runs.has(batch.planRunId))
        throw new Rejected(`Archive batch ${index} names an unknown planning run.`);
      if (batch.critique?.runId && !runs.has(batch.critique.runId))
        throw new Rejected(`Archive batch ${index} names an unknown critique run.`);
      if (batch.synthesis?.runId && !runs.has(batch.synthesis.runId))
        throw new Rejected(`Archive batch ${index} names an unknown synthesis run.`);
      if (batch.synthesis?.messageId && !messages.has(batch.synthesis.messageId))
        throw new Rejected(`Archive batch ${index} names an unknown synthesis message.`);
      const taskIds = new Set<string>();
      for (const task of batch.tasks) {
        if (taskIds.has(task.taskId)) throw new Rejected(`Archive batch ${index} repeats a task id.`);
        taskIds.add(task.taskId);
        const child = threads.get(task.childThreadId);
        if (
          !child ||
          child.parentId !== batch.parentThreadId ||
          child.delegated?.batchId !== batch.id ||
          child.delegated.role !== task.role
        )
          throw new Rejected(`Archive batch ${index} names an unlinked child thread.`);
        if (task.runId !== null) {
          const taskRun = runs.get(task.runId);
          if (!taskRun || taskRun.threadId !== task.childThreadId)
            throw new Rejected(`Archive batch ${index} names an unknown task run.`);
        }
      }
    });
  }

  if (book.draftProposals) {
    const proposalIds = new Set<string>();
    const sceneIds = new Set(revisions.map((item) => item.sceneId));
    book.draftProposals.forEach((proposal, index) => {
      if (proposalIds.has(proposal.id))
        throw new Rejected(`Archive draft proposal ${index} repeats an id.`);
      proposalIds.add(proposal.id);
      if (proposal.batchId !== null && !batchIds.has(proposal.batchId))
        throw new Rejected(`Archive draft proposal ${index} names an unknown batch.`);
      if (!threads.has(proposal.threadId))
        throw new Rejected(`Archive draft proposal ${index} names an unknown thread.`);
      const propRun = runs.get(proposal.runId);
      if (!propRun || propRun.threadId !== proposal.threadId)
        throw new Rejected(`Archive draft proposal ${index} names an unknown run.`);
      if (proposal.mode !== "create-scene" && proposal.sceneId === null)
        throw new Rejected(`Archive draft proposal ${index} is missing its target scene.`);
      if (proposal.baseRevisionId !== null) {
        const base = history.get(proposal.baseRevisionId);
        if (!base || base.sceneId !== proposal.sceneId)
          throw new Rejected(`Archive draft proposal ${index} has an invalid base revision.`);
      }
      if (proposal.appliedRevisionId !== null) {
        const applied = history.get(proposal.appliedRevisionId);
        if (
          !applied ||
          (proposal.appliedSceneId !== null && applied.sceneId !== proposal.appliedSceneId)
        )
          throw new Rejected(`Archive draft proposal ${index} names an unknown applied revision.`);
      }
      if (proposal.appliedSceneId !== null && !sceneIds.has(proposal.appliedSceneId))
        throw new Rejected(`Archive draft proposal ${index} names an unknown applied scene.`);
      if (
        proposal.status === "pending"
          ? proposal.decidedAt !== null
          : proposal.status !== "outdated" && proposal.decidedAt === null
      )
        throw new Rejected(`Archive draft proposal ${index} disagrees with its decision.`);
    });
  }

  const referencedHashes = new Set<string>();
  if (book.spreads) {
    const spreadIds = new Set<string>();
    const revisionScenes = new Map<string, string>();
    for (const [revId, rev] of history) revisionScenes.set(revId, rev.sceneId);
    const canonVersions = new Set<string>(canon.keys());
    const canonEntities = new Set<string>(book.canon.map((entry) => entry.id));
    book.spreads.forEach((item, index) => {
      if (spreadIds.has(item.id)) throw new Rejected(`Archive spread ${index} repeats an id.`);
      validateSpreadReferences(
        item,
        book.project.id,
        revisionScenes,
        canonVersions,
        canonEntities,
        `Archive spread ${index}`,
      );
      for (const asset of item.assets) referencedHashes.add(asset.source.contentHash);
      spreadIds.add(item.id);
    });
  }

  const seenAssets = new Map<string, { mediaType: string; widthPx: number; heightPx: number }>();
  if (input.assets) {
    // Check declared total base64 budget before allocating decoded byte buffers.
    let declaredBytes = 0;
    for (const [index, entry] of input.assets.entries()) {
      const len = decodedBase64Length(entry.dataBase64);
      if (len <= 0 || len > MAX_ARTWORK_BYTES)
        throw new Rejected(`Archive asset ${index} has invalid binary encoding.`);
      declaredBytes += len;
      if (declaredBytes > MAX_PROJECT_ARTWORK_BYTES)
        throw new Rejected("Archive artwork exceeds the 10 MiB total binary size limit.");
    }
    let totalAssetBytes = 0;
    input.assets.forEach((entry, index) => {
      if (seenAssets.has(entry.contentHash))
        throw new Rejected(`Archive asset ${index} repeats a content digest.`);
      if (!referencedHashes.has(entry.contentHash))
        throw new Rejected(`Archive asset ${index} is not referenced by any spread.`);
      let bytes: Uint8Array;
      try {
        bytes = decodeBase64Bytes(entry.dataBase64, MAX_ARTWORK_BYTES);
      } catch {
        throw new Rejected(`Archive asset ${index} has invalid binary encoding.`);
      }
      totalAssetBytes += bytes.length;
      if (totalAssetBytes > MAX_PROJECT_ARTWORK_BYTES)
        throw new Rejected("Archive artwork exceeds the 10 MiB total binary size limit.");
      const info = inspectRaster(bytes);
      if (
        !info ||
        info.mediaType !== entry.mediaType ||
        info.widthPx !== entry.widthPx ||
        info.heightPx !== entry.heightPx
      )
        throw new Rejected(`Archive asset ${index} does not match its binary image header.`);
      const actualHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      if (actualHash !== entry.contentHash)
        throw new Rejected(`Archive asset ${index} has a mismatched content digest.`);
      seenAssets.set(entry.contentHash, info);
    });
  }

  for (const [spreadIndex, spreadItem] of (book.spreads ?? []).entries()) {
    for (const asset of spreadItem.assets) {
      const stored = seenAssets.get(asset.source.contentHash);
      if (!stored)
        throw new Rejected(`Archive spread ${spreadIndex} references missing binary artwork.`);
      if (
        stored.mediaType !== asset.mediaType ||
        stored.widthPx !== asset.dimensions.widthPx ||
        stored.heightPx !== asset.dimensions.heightPx
      )
        throw new Rejected(
          `Archive spread ${spreadIndex} asset metadata disagrees with its stored artwork.`,
        );
    }
  }
}
