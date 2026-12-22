import { expect, test } from "bun:test";
import type { Command, Receipt, Scene } from "@bookbind/core/protocol";
import { Drafts } from "./drafts";

const scene: Scene = {
  id: "base",
  sceneId: "scene",
  title: "Snow",
  parentId: null,
  sourceId: null,
  createdAt: 0,
  changeId: null,
  reason: "created",
  words: 0,
  doc: { text: "", marks: [] },
};
test("typing through an in-flight save sends the latest text against the acknowledged base", async () => {
  const wait = Promise.withResolvers<Receipt>();
  const calls: Command[] = [];
  const drafts = new Drafts("book", async (input) => {
    calls.push(input);
    return wait.promise;
  });
  drafts.edit(scene, { title: "Night" });
  const flush = drafts.flush();
  drafts.edit(scene, { doc: { text: "One", marks: [] } });
  drafts.edit(scene, { doc: { text: "One more", marks: [] } });
  wait.resolve({ id: "next", sequence: 3 });
  expect(await flush).toBe(true);
  expect(calls.length).toBe(2);
  expect(calls.at(-1)).toMatchObject({ title: "Night", baseId: "next", doc: { text: "One more" } });
  expect(drafts.dirty).toBe(false);
});
test("a conflict retains local text for a separate scene", async () => {
  const drafts = new Drafts("book", async (input) => {
    if (input.type === "scene.save") throw Error("stale");
    expect(input).toMatchObject({ type: "scene.create", doc: { text: "A draft" } });
    return { id: "copy", sequence: 4 };
  });
  drafts.edit(scene, { doc: { text: "A draft", marks: [] } });
  expect(await drafts.flush()).toBe(false);
  expect(drafts.value(scene).doc.text).toBe("A draft");
  expect(await drafts.copy()).toBe("copy");
});
