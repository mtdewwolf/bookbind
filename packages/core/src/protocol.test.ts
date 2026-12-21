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
