import { expect, test } from "bun:test";
import { retryDelayMs } from "./client";
import { command, request } from "./protocol";

test("RPC has no unscoped file, tool or agent capabilities", () => {
  const scope = { projectId: crypto.randomUUID(), threadId: crypto.randomUUID() };
  const idea = { ...scope, type: "idea.submit", modelId: "codex:gpt-6", text: "   A boat.\n  " };
  expect(command.parse(idea)).toMatchObject({ text: idea.text });
  for (const input of [
    { ...idea, argv: ["--config"] },
    { ...idea, modelId: "--shell && ls" },
    { ...idea, text: "  " },
    { ...idea, projectId: "../other" },
  ]) {
    expect(command.safeParse(input).success).toBe(false);
  }
  expect(
    request.safeParse({ requestId: crypto.randomUUID(), query: { method: "open", path: "/tmp/input" } })
      .success,
  ).toBe(false);
});
test("saves and corrections require a base revision", () => {
  const scope = { projectId: crypto.randomUUID(), sceneId: crypto.randomUUID() };
  const edit = { type: "scene.save", ...scope, title: "Four", doc: { text: "One", marks: [] } };
  expect(command.safeParse(edit).success).toBe(false);
  expect(command.safeParse({ ...edit, baseId: crypto.randomUUID() }).success).toBe(true);
});
test("reconnect delays include jitter but cap below ten seconds", () => {
  expect(retryDelayMs(0, 0)).toBeLessThan(retryDelayMs(0, 0.99));
  expect(retryDelayMs(100, 0.99)).toBeLessThan(10000);
});

test("archive exports fit the entire import request, including its framing", async () => {
  const { portableJSON, MAX_FRAME } = await import("./protocol");
  const value = {
    schema: "bookbind/1" as const,
    book: {
      project: {
        id: crypto.randomUUID(),
        title: "Three",
        format: "Novel" as const,
        createdAt: 0,
        updatedAt: 0,
      },
      threads: [],
      messages: [],
      canon: [],
      runs: [],
      changes: [],
      exceptions: [],
      voice: { preferences: "", sample: "" },
    },
    revisions: [],
  };
  const compact = portableJSON(value);
  expect(compact).toEqual(JSON.stringify(value));
  expect(() => portableJSON(value, compact.length + 2)).toThrow(/backup/i);
  expect(compact.length).toBeLessThan(MAX_FRAME);
});

test("thread.delegate requires 2 to 4 distinct specialist roles and non-blank text", () => {
  const base = {
    type: "thread.delegate" as const,
    projectId: crypto.randomUUID(),
    parentThreadId: crypto.randomUUID(),
    modelId: "local:rules",
    roles: ["story-architect", "worldbuild"] as const,
    text: "Mira hears the harbor bell stop at dusk.",
  };
  expect(command.safeParse(base).success).toBe(true);
  expect(
    command.safeParse({
      ...base,
      roles: ["story-architect", "worldbuild", "character-forge", "reader-simulation"],
    }).success,
  ).toBe(true);

  for (const bad of [
    { ...base, roles: ["story-architect"] },
    {
      ...base,
      roles: ["discover", "story-architect", "worldbuild", "character-forge", "reader-simulation"],
    },
    { ...base, roles: ["worldbuild", "worldbuild"] },
    { ...base, roles: ["worldbuild", "unknown-skill"] },
    { ...base, text: "   \n\t  " },
    { ...base, extra: true },
  ]) {
    expect(command.safeParse(bad).success).toBe(false);
  }
});
