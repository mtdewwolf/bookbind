import { randomUUID as uuid } from "node:crypto";
import { type Canon, currentCanon, established, type Manuscript, wordCount } from "@bookbind/core";
import { applyReplacement, diagnose, matchExceptions } from "@bookbind/core/compiler";
import type { Book, Change, Command, Scene } from "@bookbind/core/protocol";
import { type Library, Rejected, requireValue } from "./library";
import { invalidatePendingDrafts } from "./orchestration/writing";

type CanonAction = Extract<Command, { type: "canon.create" | "canon.edit" | "canon.decide" }>;
type SceneAction = Extract<
  Command,
  { type: `scene.${string}` | `exception.${string}` | "change.decide" }
>;
type Finding = { sceneId: string; baseId: string; entityId: string; version: number; from: number };

export function canonName(name: string) {
  return name.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function checkEstablishedTraits(entry: Canon) {
  const keys = entry.facts.filter((f) => f.key !== "detail").map((f) => f.key);
  if (new Set(keys).size !== keys.length)
    throw new Rejected("Choose one value for each character trait before approving.");
}

export function editCanon(book: Book, cmd: CanonAction) {
  const latest = currentCanon(book.canon);
  const createdAt = Date.now();
  let next: Canon;
  if (cmd.type === "canon.create") {
    next = {
      ...cmd.concept,
      quote: "",
      id: uuid(),
      version: 1,
      status: "idea",
      origin: "author",
      sourceId: null,
      createdAt,
    };
  } else {
    const previous = requireValue(
      latest.find((item) => item.id === cmd.entityId && item.version === cmd.version),
      "Canon changed. Review the current version.",
    );
    const version = previous.version + 1;
    if (cmd.type === "canon.edit") {
      if (previous.status === "locked") throw new Rejected("Unlock this entry before editing it.");
      next = { ...previous, ...cmd.concept, quote: previous.quote, version, createdAt };
    } else {
      const allowed: Record<Canon["status"], readonly Canon["status"][]> = {
        idea: ["approved", "deprecated"],
        proposed: ["approved", "disputed", "deprecated"],
        approved: ["locked", "disputed", "deprecated"],
        locked: ["approved"],
        disputed: ["approved", "deprecated"],
        deprecated: ["approved"],
      };
      if (!allowed[previous.status].includes(cmd.status))
        throw new Rejected("This status change is not allowed.");
      next = { ...previous, status: cmd.status, version, createdAt };
    }
  }
  if (established(next)) {
    const sameName = (entry: Canon) => canonName(entry.name) === canonName(next.name);
    if (
      latest.some(
        (item) => item.id !== next.id && item.kind === next.kind && established(item) && sameName(item),
      )
    ) {
      throw new Rejected(
        "An approved entry already uses this name. Compare the versions in the story bible.",
      );
    }
    checkEstablishedTraits(next);
  }
  book.canon.push(next);
  invalidate(book, (change) => change.diagnostic.entityId === next.id);
  return next.id;
}

function invalidate(book: Book, affected: (change: Change) => boolean) {
  for (const item of book.changes)
    if (item.status === "pending" && affected(item)) {
      item.status = "outdated";
      item.decidedAt = Date.now();
    }
}

function current(db: Library, id: string, sceneId: string, baseId: string) {
  const scene = db.head(id, sceneId);
  if (scene.id !== baseId)
    throw new Rejected(
      "This scene has changed. Keep your edits in a separate scene or review the latest version.",
    );
  return scene;
}

export function inspect(db: Library, book: Book, ref: Finding) {
  const scene = current(db, book.project.id, ref.sceneId, ref.baseId);
  if (
    book.exceptions.some(
      (entry) =>
        entry.baseId === ref.baseId &&
        entry.from === ref.from &&
        entry.entityId === ref.entityId &&
        entry.version === ref.version,
    )
  )
    throw new Rejected("The author has marked this passage intentional.");
  const canon = currentCanon(book.canon).filter(
    (item) => item.id === ref.entityId && item.version === ref.version,
  );
  const diagnostic = requireValue(
    diagnose(scene.doc.text, canon).find((item) => item.from === ref.from),
    "This conflict no longer matches the approved canon.",
  );
  return { scene, diagnostic };
}

export function editScene(db: Library, book: Book, cmd: SceneAction) {
  const projectId = book.project.id;
  const now = Date.now();
  function append(
    content: { title: string; doc: Manuscript },
    reason: Scene["reason"],
    parent?: Scene,
    sourceId?: string,
    changeId?: string,
  ) {
    const item: Scene = {
      id: uuid(),
      sceneId: parent?.sceneId ?? uuid(),
      parentId: parent?.id ?? null,
      sourceId: sourceId ?? null,
      createdAt: now,
      reason,
      changeId: changeId ?? null,
      title: content.title,
      doc: content.doc,
      words: wordCount(content.doc.text),
    };
    if (parent) {
      const active = book.exceptions.filter((entry) => entry.baseId === parent.id);
      if (active.length) {
        const findings = diagnose(item.doc.text, currentCanon(book.canon));
        for (const [issue, entry] of matchExceptions(parent.doc.text, item.doc.text, active, findings)) {
          entry.origin ??= { baseId: entry.baseId, from: entry.from };
          entry.baseId = item.id;
          entry.from = issue.from;
        }
      }
    }
    db.append(projectId, item);
    invalidate(book, (change) => change.sceneId === item.sceneId);
    invalidatePendingDrafts(book, item.sceneId);
    return parent ? item.id : item.sceneId;
  }
  switch (cmd.type) {
    case "scene.create":
      return append({ title: cmd.title, doc: cmd.doc ?? { text: "", marks: [] } }, "created");
    case "scene.fork": {
      const source = db.revision(projectId, cmd.sourceId);
      return append({ title: cmd.title, doc: source.doc }, "forked", undefined, cmd.sourceId);
    }
    case "scene.save":
    case "scene.snapshot":
    case "scene.restore": {
      const parent = current(db, projectId, cmd.sceneId, cmd.baseId);
      if (cmd.type === "scene.save") return append(cmd, "edited", parent);
      if (cmd.type === "scene.snapshot") return append(parent, "snapshot", parent);
      const source = db.revision(projectId, cmd.sourceId);
      if (source.sceneId !== cmd.sceneId) throw new Rejected("Choose a version of this scene.");
      return append(source, "restored", parent, cmd.sourceId);
    }
    case "exception.add": {
      inspect(db, book, cmd);
      const id = uuid();
      book.exceptions.push({
        id,
        createdAt: now,
        sceneId: cmd.sceneId,
        baseId: cmd.baseId,
        entityId: cmd.entityId,
        version: cmd.version,
        from: cmd.from,
        reason: cmd.reason,
      });
      invalidate(
        book,
        (item) =>
          item.baseId === cmd.baseId &&
          item.diagnostic.entityId === cmd.entityId &&
          item.diagnostic.from === cmd.from,
      );
      return id;
    }
    case "exception.remove": {
      const item = requireValue(
        book.exceptions.find((item) => item.id === cmd.exceptionId),
        "Exception not found.",
      );
      book.exceptions = book.exceptions.filter((entry) => entry.id !== item.id);
      return item.id;
    }
    case "change.decide": {
      const change = requireValue(
        book.changes.find((c) => c.id === cmd.changeId && c.status === "pending"),
        "This proposal is no longer pending.",
      );
      change.decidedAt = now;
      if (cmd.decision === "reject") {
        change.status = "rejected";
        return change.id;
      }
      const { scene, diagnostic } = inspect(db, book, {
        ...change.diagnostic,
        sceneId: change.sceneId,
        baseId: change.baseId,
      });
      if (
        diagnostic.actual !== change.diagnostic.actual ||
        diagnostic.to !== change.diagnostic.to ||
        diagnostic.expected !== change.replacement
      ) {
        throw new Rejected("The reviewed change no longer matches. Run continuity again.");
      }
      const doc = applyReplacement(scene.doc, diagnostic, change.replacement);
      change.status = "accepted";
      return append({ title: scene.title, doc }, "correction", scene, undefined, change.id);
    }
  }
}
