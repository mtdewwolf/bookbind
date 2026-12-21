import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Book, Scene } from "@bookbind/core/protocol";
import { Library } from "./library";

const dirs: string[] = [];
function file() {
  const dir = mkdtempSync(join(tmpdir(), "bookbind-db-"));
  dirs.push(dir);
  return join(dir, "library.sqlite");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const uuid = () => crypto.randomUUID();
function project(): Book {
  return {
    project: { id: uuid(), title: "Night Ferry", format: "Short story", createdAt: 1, updatedAt: 1 },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
  };
}
function first(): Scene {
  return {
    id: uuid(),
    sceneId: uuid(),
    parentId: null,
    sourceId: null,
    createdAt: 1,
    title: "Snow",
    reason: "created",
    changeId: null,
    words: 2,
    doc: { text: "Two words", marks: [{ type: "bold", from: 0, to: 3 }] },
  };
}

test("a committed decision survives an acknowledgement loss and its retry creates no revision", () => {
  const path = file();
  const book = project();
  const scene = first();
  const key = uuid();
  const id = book.project.id;
  const save = (db: Library) =>
    db.write(key, "create", { id }, () => {
      db.save(book);
      db.append(id, scene);
      return { projectId: id, id: scene.id };
    });
  const db = new Library(path);
  const receipt = save(db);
  expect(receipt).toMatchObject({ id: scene.id, sequence: 1 });
  expect(db.events(0)).toHaveLength(1);
  db.close();
  const next = new Library(path);
  expect(save(next)).toEqual(receipt);
  expect(() => next.write(key, "create", { id: uuid() }, () => ({ projectId: id, id }))).toThrow(
    /reused/,
  );
  expect(next.snapshot(id).scenes).toEqual([scene]);
  expect(next.snapshot(id).revisions).toHaveLength(1);
  expect(next.events(1)).toEqual([]);
  expect(next.export(id).revisions).toEqual([scene]);
  next.close();
});
test("a failed write rolls back the document, revision, receipt and event together", () => {
  const db = new Library(file());
  const book = project();
  const id = book.project.id;
  const key = uuid();
  expect(() =>
    db.write(key, "create", { id }, () => {
      db.save(book);
      db.append(id, first());
      throw new Error("interrupted");
    }),
  ).toThrow("interrupted");
  expect(db.list()).toEqual([]);
  expect(db.events(0)).toEqual([]);
  db.write(key, "create", { id }, () => {
    db.save(book);
    return { projectId: id, id };
  });
  expect(db.snapshot(id).scenes).toEqual([]);
  db.close();
});
test("a second live writer fails closed and a cold start retires pending runs", () => {
  const path = file();
  const db = new Library(path);
  const book = project();
  const id = book.project.id;
  const threadId = uuid();
  const msgId = uuid();
  const runId = uuid();
  book.threads.push({
    id: threadId,
    title: "Idea",
    modelId: "local:rules",
    parentId: null,
    createdAt: 2,
  });
  book.messages.push({
    id: msgId,
    threadId,
    runId,
    text: "  What if an eel sang?\n",
    role: "author",
    createdAt: 3,
  });
  book.runs.push({
    id: runId,
    threadId,
    modelId: "local:rules",
    inputId: msgId,
    skill: "discover",
    createdAt: 3,
    finishedAt: null,
    status: "running",
    error: null,
  });
  db.write(uuid(), "submit", { id }, () => {
    db.save(book);
    return { projectId: id, id: runId };
  });
  expect(() => new Library(path)).toThrow();
  db.close();
  const next = new Library(path);
  expect(next.get(id).runs[0]?.status).toBe("interrupted");
  expect(next.get(id).messages).toEqual(book.messages);
  expect(next.events(1)[0]?.kind).toBe("run.interrupted");
  next.close();
});
