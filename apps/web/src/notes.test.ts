import { expect, test } from "bun:test";
import type { Command, Receipt, Thread } from "@bookbind/core/protocol";
import { Notes } from "./notes";

const thread: Thread = { id: "t", title: "What if?", createdAt: 0, modelId: null, parentId: null };
test("notes typed as a write is in flight use that receipt, never a stale snapshot", async () => {
  const first = Promise.withResolvers<Receipt>();
  const writes: Command[] = [];
  const drafts = new Notes("book", async (cmd) => {
    writes.push(cmd);
    return writes.length === 1 ? first.promise : { id: "final", sequence: writes.length };
  });
  drafts.edit(thread, "A sound");
  const written = drafts.flush();
  drafts.edit(thread, "A sound in the attic");
  const other = { ...thread, id: "other", note: { id: "earlier", text: "from the past" } };
  drafts.edit(other, "  almost silence\n");
  expect(drafts.text(thread)).toBe("A sound in the attic");
  first.resolve({ id: "new", sequence: 1 });
  expect(await written).toBe(true);
  expect(writes).toEqual([
    { type: "thread.note", projectId: "book", threadId: "t", baseId: null, text: "A sound" },
    {
      type: "thread.note",
      projectId: "book",
      threadId: "t",
      baseId: "new",
      text: "A sound in the attic",
    },
    {
      type: "thread.note",
      projectId: "book",
      threadId: "other",
      baseId: "earlier",
      text: "  almost silence\n",
    },
  ]);
  expect(drafts.dirty).toBe(false);
  expect(drafts.text(other)).toBe("from the past");
});
test("a conflicting draft can be saved in its own thread without submitting any text", async () => {
  const writes: Command[] = [];
  const drafts = new Notes("book", async (cmd) => {
    writes.push(cmd);
    if (cmd.type !== "thread.create") throw Error("conflict");
    return { id: "new", sequence: writes.length };
  });
  drafts.edit(thread, "I think…");
  expect(await drafts.flush()).toBe(false);
  expect(drafts.text({ ...thread, note: { id: "other", text: "another" } })).toBe("I think…");
  expect(drafts.failed).toBe(thread.id);
  expect(await drafts.recover(thread)).toBe("new");
  expect(writes[1]).toMatchObject({ type: "thread.create", projectId: "book", draft: "I think…" });
  expect(drafts.dirty).toBe(false);
  expect(drafts.failed).toBeUndefined();
});
