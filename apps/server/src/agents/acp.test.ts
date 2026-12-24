import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Studio } from "../studio";
import {
  acpPoolSize,
  closeAcpPool,
  extractJsonAnswer,
  extractStreamingProsePreview,
  generateAcpText,
  probeAcpAgent,
} from "./acp";
import { inferSuggestedCommand } from "./acp-registry";
import {
  Antigravity,
  parseGoogleAntigravityAuthUrl,
  resolveManagedT3AntigravityBinary,
  validateAntigravityLoginCode,
} from "./antigravity";
import { ProviderConfigStore } from "./config";

const posixTest = process.platform !== "win32" ? test : test.skip;

test("extractJsonAnswer strips markdown fences, repairs trailing commas, and rejects non-JSON replies", () => {
  expect(extractJsonAnswer('```json\n{"reply":"Hello","question":"","proposals":[]}\n```')).toEqual({
    reply: "Hello",
    question: "",
    proposals: [],
  });
  expect(extractJsonAnswer('Here is JSON:\n{"ok":true, "list":[1, 2,],}')).toEqual({
    ok: true,
    list: [1, 2],
  });
  expect(() => extractJsonAnswer("not json at all")).toThrow();
});

test("extractStreamingProsePreview streams partial text and reply fields safely", () => {
  expect(extractStreamingProsePreview('{"title":"Ch 1","text":"Too short')).toBeUndefined();
  expect(
    extractStreamingProsePreview(
      '{"title":"Ch 1","text":"Mara gripped the rail.\\n\\n\\"Hold fast,\\" she whispered',
    ),
  ).toBe('Mara gripped the rail.\n\n"Hold fast," she whispered');
  expect(
    extractStreamingProsePreview('{"reply":"The opening stakes tighten once the foghorn dies.'),
  ).toBe("The opening stakes tighten once the foghorn dies.");
  // Multi-scene chapter arc streams the latest scene's prose
  expect(
    extractStreamingProsePreview(
      '{"chapterTitle":"Act 1","scenes":[{"title":"S1","text":"First scene finished."},{"title":"S2","text":"Second scene is actively streaming across Salt Pier',
    ),
  ).toBe("Second scene is actively streaming across Salt Pier");
});

test("Antigravity Google OAuth URL and login code validation fail closed", () => {
  const validUrl =
    "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=state-123";
  expect(parseGoogleAntigravityAuthUrl(validUrl)).toEqual({ url: validUrl, state: "state-123" });
  expect(
    parseGoogleAntigravityAuthUrl(
      "https://evil.example/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc",
    ),
  ).toBeNull();
  expect(validateAntigravityLoginCode("4/0AfJohX_sample-code", "state-123")).toBe(
    "4/0AfJohX_sample-code",
  );
  expect(
    validateAntigravityLoginCode(
      "https://antigravity.google/oauth-callback?code=xyz&state=state-123",
      "state-123",
    ),
  ).toBe("https://antigravity.google/oauth-callback?code=xyz&state=state-123");
  expect(
    validateAntigravityLoginCode(
      "https://antigravity.google/oauth-callback?code=xyz&state=wrong-state",
      "state-123",
    ),
  ).toBeNull();
  expect(validateAntigravityLoginCode("code\ninjected", "state-123")).toBeNull();
});

test("resolveManagedT3AntigravityBinary validates active release metadata and binary path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookbind-t3-agy-"));
  const releaseId = "a".repeat(64);
  const archKey = `${process.platform}-${process.arch}`;
  const versionDir = join(dir, ".t3", "tools", "antigravity-acp", archKey, "versions", releaseId);
  const exeName = process.platform === "win32" ? "antigravity.exe" : "antigravity";
  const binPath = join(versionDir, exeName);
  try {
    await mkdir(versionDir, { recursive: true });
    await writeFile(
      join(dir, ".t3", "tools", "antigravity-acp", archKey, "active.json"),
      JSON.stringify({ releaseId }),
    );
    await writeFile(binPath, "#!/bin/sh\necho 1.6.2\n");
    if (process.platform !== "win32") await chmod(binPath, 0o700);
    expect(resolveManagedT3AntigravityBinary([dir])).toBe(binPath);

    // Reject path traversal in releaseId.
    await writeFile(
      join(dir, ".t3", "tools", "antigravity-acp", archKey, "active.json"),
      JSON.stringify({ releaseId: "../../evil" }),
    );
    expect(resolveManagedT3AntigravityBinary([dir])).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ProviderConfigStore persists and normalizes provider overrides and ACP agents", async () => {
  const home = await mkdtemp(join(tmpdir(), "bookbind-pconfig-"));
  try {
    const store = new ProviderConfigStore(home);
    expect(store.get()).toEqual({ acpAgents: [] });
    store.set({
      antigravityBinary: "  /usr/local/bin/agy  ",
      acpAgents: [
        {
          id: "demo-acp",
          name: "Demo ACP",
          command: "demo-cli",
          args: ["acp", "  --stdio  ", ""],
          enabled: true,
        },
        {
          id: "demo-acp",
          name: "Duplicate ignored",
          command: "other",
          args: [],
          enabled: true,
        },
      ],
    });
    const reloaded = new ProviderConfigStore(home);
    expect(reloaded.get()).toEqual({
      antigravityBinary: "/usr/local/bin/agy",
      acpAgents: [
        {
          id: "demo-acp",
          name: "Demo ACP",
          command: "demo-cli",
          args: ["acp", "--stdio"],
          enabled: true,
        },
      ],
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

posixTest(
  "ACP client discovers models, denies tool permissions, and generates JSON safely",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "bookbind-acp-mock-"));
    const script = join(dir, "mock-acp.mjs");
    const wrapper = join(dir, "mock-acp");
    await writeFile(
      script,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
let selectedModel = "gemini-4-neon";
let permissionOutcome = null;
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "SyntheticACP", version: "1.0.0" }, authMethods: [] } });
  } else if (msg.method === "session/new") {
    send({
      id: msg.id,
      result: {
        sessionId: "sess-1",
        models: {
          currentModelId: "gemini-4-neon",
          availableModels: [
            { modelId: "gemini-4-neon", name: "Gemini Neon" },
            { modelId: "gemini-4-carbon", name: "Gemini Carbon" }
          ]
        }
      }
    });
  } else if (msg.method === "session/set_model") {
    selectedModel = msg.params.modelId;
    send({ id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    // Attempt a permission escalation; Bookbind must refuse with cancelled.
    send({ id: 999, method: "session/request_permission", params: { toolCall: { toolCallId: "t1" }, options: [] } });
    setTimeout(() => {
      send({
        method: "session/update",
        params: {
          sessionId: "sess-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: JSON.stringify({ model: selectedModel, denied: permissionOutcome === "cancelled" }) }
          }
        }
      });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    }, 30);
  } else if (msg.id === 999) {
    permissionOutcome = msg.result?.outcome?.outcome ?? null;
  }
});
`,
    );
    await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    await chmod(wrapper, 0o700);
    try {
      const probed = await probeAcpAgent({
        binary: wrapper,
        args: [],
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        timeoutMs: 10_000,
      });
      expect(probed.needsAuth).toBe(false);
      expect(probed.agentName).toBe("SyntheticACP");
      expect(probed.models).toEqual([
        { id: "gemini-4-neon", name: "Gemini Neon" },
        { id: "gemini-4-carbon", name: "Gemini Carbon" },
      ]);

      const result = await generateAcpText({
        binary: wrapper,
        args: [],
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        timeoutMs: 10_000,
        modelId: "gemini-4-carbon",
        prompt: { system: "System", data: "Author text", schema: {} },
        progress: () => {},
        label: "SyntheticACP",
      });
      expect(result).toEqual({ model: "gemini-4-carbon", denied: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("Studio rejects remote/non-localAdmin provider config and Antigravity auth mutations", async () => {
  const studio = new Studio(":memory:");
  try {
    await expect(
      studio.query({ method: "providers.config.set", config: { acpAgents: [] } }, "req-1"),
    ).rejects.toThrow(/local desktop app/i);
    await expect(studio.query({ method: "antigravity.auth.start" }, "req-2")).rejects.toThrow(
      /local desktop app/i,
    );
  } finally {
    studio.close();
  }
});

test("inferSuggestedCommand rejects flag-injection packages in ACP Registry entries", () => {
  expect(
    inferSuggestedCommand({
      id: "evil",
      name: "Evil",
      version: "1.0.0",
      description: "",
      distribution: { npx: { package: "-c", args: ["whoami"] } },
    }).command,
  ).toBeUndefined();
  expect(
    inferSuggestedCommand({
      id: "good",
      name: "Good ACP",
      version: "1.0.0",
      description: "",
      distribution: { npx: { package: "@scope/good-acp@1.2.3", args: ["--stdio"] } },
    }),
  ).toEqual({
    distributions: ["npx"],
    command: "npx",
    args: ["-y", "@scope/good-acp@1.2.3", "--stdio"],
  });
});

posixTest("Antigravity startAuth reconstructs OAuth URLs split across stdout chunks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookbind-agy-split-"));
  const script = join(dir, "split-login.mjs");
  const wrapper = join(dir, "split-login");
  await writeFile(
    script,
    `
process.stdout.write("Open: https://accounts.google.com/o/oauth2/auth?response_type=code");
setTimeout(() => {
  process.stdout.write("&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=chunkState123\\n");
}, 25);
process.stdin.once("data", () => process.exit(0));
`,
  );
  await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  await chmod(wrapper, 0o700);
  try {
    const agy = new Antigravity({ home: dir, getOverride: () => wrapper });
    const started = await agy.startAuth();
    expect(started.phase).toBe("waiting");
    expect(started.authorizationUrl).toContain("state=chunkState123");
    const submitted = await agy.submitAuthCode("sample-code-ok");
    expect(submitted.phase).toBe("authenticated");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

posixTest(
  "ACP warm worker pool reuses initialized process with fresh isolated sessions and cleans up",
  async () => {
    closeAcpPool();
    const dir = await mkdtemp(join(tmpdir(), "bookbind-acp-pool-test-"));
    const script = join(dir, "mock-acp.mjs");
    const wrapper = join(dir, "mock-acp");
    await writeFile(
      script,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let sessions = 0;
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { agentInfo: { name: "MockACP", version: "1.0" }, authMethods: [] } });
  } else if (msg.method === "session/new") {
    sessions += 1;
    send({ id: msg.id, result: { sessionId: "sess-" + sessions, models: { currentModelId: "neon", availableModels: [{ modelId: "neon", name: "Neon" }] } } });
  } else if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: JSON.stringify({ pid: process.pid, sessionId: sid }) } } } });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    );
    await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    await chmod(wrapper, 0o700);
    try {
      const stages: string[] = [];
      const call = () =>
        generateAcpText({
          binary: wrapper,
          args: [],
          env: { PATH: process.env.PATH ?? "" },
          timeoutMs: 10_000,
          modelId: "neon",
          prompt: { system: "Return JSON", data: "{}", schema: { type: "object" } },
          progress: (s) => stages.push(s),
          label: "MockACP",
        }) as Promise<{ pid: number; sessionId: string }>;

      const first = await call();
      expect(acpPoolSize()).toBe(1);
      const second = await call();
      // Same warm subprocess PID, but distinct isolated session ID!
      expect(second.pid).toBe(first.pid);
      expect(second.sessionId).not.toBe(first.sessionId);
      expect(stages.some((s) => s.includes("warm session"))).toBe(true);
      closeAcpPool();
      expect(acpPoolSize()).toBe(0);
    } finally {
      closeAcpPool();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
