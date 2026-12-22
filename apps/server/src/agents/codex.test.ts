import { expect, test } from "bun:test";
import { codexArguments, parseEvents, restrictedCatalog } from "./codex";

const args = codexArguments("gpt-sol", "/tmp/schema", "/tmp/catalog");
test("the story never becomes a shell argument and the CLI cannot inherit agent tools", () => {
  expect(args.at(-1)).toBe("-");
  expect(args).toContain("--ignore-user-config");
  expect(args).toContain("read-only");
  expect(args).toContain('approval_policy="never"');
  const entry = {
    slug: "gpt-sol",
    shell_type: "default",
    tool_mode: "anything",
    experimental_supported_tools: ["shell"],
  };
  expect(restrictedCatalog(entry, "Direction").models[0]).toMatchObject({
    shell_type: "disabled",
    tool_mode: null,
    apply_patch_tool_type: null,
    experimental_supported_tools: [],
    base_instructions: "Direction",
  });
});
async function* lines(values: unknown[]) {
  const encoded = new TextEncoder().encode(values.map((item) => JSON.stringify(item)).join("\n"));
  for (let i = 0; i < encoded.length; i += 9) yield encoded.slice(i, i + 9);
}
test("only the completed structured final answer crosses the provider boundary", async () => {
  const note = {
    type: "item.completed",
    item: { type: "agent_message", phase: "commentary", text: "not the result" },
  };
  const final = {
    type: "item.completed",
    item: { type: "agent_message", phase: "final_answer", text: '{"name":"Sélené"}' },
  };
  const done = { type: "turn.completed" };
  expect(await parseEvents(lines([note, final, done]), () => {})).toEqual({ name: "Sélené" });
  for (const events of [
    [note, done],
    [final],
    [{ type: "item.started", item: { type: "command_execution" } }, final, done],
  ]) {
    await expect(parseEvents(lines(events), () => {})).rejects.toThrow();
  }
});
