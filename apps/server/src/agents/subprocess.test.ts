import { expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Codex } from "./codex";
import { OpenCode } from "./remote";
import { findCli, pathWithBinaryDir, readCliText, runCli } from "./subprocess";

const linuxTest = process.platform === "linux" ? test : test.skip;
const codexModel = { provider: "codex", id: "codex:gpt-test", name: "Synthetic" } as const;
const openCodeModel = {
  provider: "opencode",
  id: "opencode:opencode-go/test",
  name: "test",
} as const;
const prompt = { data: "Synthetic author data", system: "Direction", schema: {} };

type Processes = { leader: number; worker: number; cwd: string };

async function fixture(scenario: "hang" | "leader-exits" | "http-hang" | "success" = "hang") {
  const directory = await mkdtemp(join(tmpdir(), "bookbind-fixture-"));
  const executable = join(directory, "opencode");
  const infoFile = join(directory, "info.json");
  const source = join(directory, "cli.js");
  await writeFile(
    source,
    `
const command = process.argv[2];
const scenario = ${JSON.stringify(scenario)};
if (command === "--version") console.log("codex-cli 0.179.1");
else if (command === "debug") console.log(JSON.stringify({models: [{slug: "gpt-test", visibility: "list", display_name: "Synthetic"}]}));
else if (command === "models") console.log("opencode-go/test\\nexample-provider/test\\nopencode-go/claude-other");
else if (command !== "login") {
  process.on("SIGTERM", () => {});
  const worker = Bun.spawn([process.execPath, "-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 500);'], { stdout: "inherit", stderr: "inherit" });
  await Bun.write(${JSON.stringify(infoFile)}, JSON.stringify({ leader: process.pid, worker: worker.pid, cwd: process.cwd() }));
  if (command === "serve" && (scenario === "http-hang" || scenario === "success")) {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const password = process.env.OPENCODE_PASSWORD;
        if (!password || request.headers.get("Authorization") !== "Basic " + btoa("opencode:" + password))
          return new Response(null, { status: 403 });
        if (new URL(request.url).pathname === "/api/model")
          return Response.json({ data: [{ id: "test", providerID: "opencode-go" }] });
        const { model, prompt } = await request.json();
        if (model.id !== "test" || model.providerID !== "opencode-go") return new Response(null, { status: 400 });
        await Bun.write(${JSON.stringify(join(directory, "request"))}, prompt);
        if (scenario === "http-hang") return new Promise(() => {});
        return Response.json({ data: { text: JSON.stringify({ leakedKey: Boolean(process.env.BOOKBIND_GEMINI_KEY) }) } });
      }
    });
    console.log("server listening on http://127.0.0.1:" + server.port);
  } else if (scenario === "leader-exits" || scenario === "success") {
    if (scenario === "leader-exits") {
      console.log("finished");
    } else {
      const text = JSON.stringify({ input: await Bun.stdin.text(), leakedKey: Boolean(process.env.BOOKBIND_GEMINI_KEY) });
      console.log(JSON.stringify({type: "item.completed", item: {type: "agent_message", phase: "final_answer", text}}));
      console.log(JSON.stringify({type: "turn.completed"}));
    }
    process.exit(0);
  }
  setInterval(() => {}, 500);
}
`,
  );
  await writeFile(executable, `#!/bin/sh\nexec "${process.execPath}" "${source}" "$@"\n`);
  await chmod(executable, 0o700);
  const which = spyOn(Bun, "which").mockReturnValue(executable);
  const codex = new Codex();
  const opencode = new OpenCode();
  which.mockRestore();

  const info = async () => JSON.parse(await readFile(infoFile, "utf8")) as Processes;
  return {
    directory,
    executable,
    codex,
    opencode,
    info,
    async cleanup() {
      const pids = await info().catch(() => undefined);
      if (pids) {
        for (const pid of [pids.leader, pids.worker]) {
          if (await alive(pid)) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Process exited between liveness check and fallback cleanup.
            }
          }
        }
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function alive(pid: number) {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  return stat !== "" && stat.split(") ").at(-1)?.[0] !== "Z";
}

async function expectStopped({ cwd, leader, worker }: Processes) {
  expect(await alive(leader)).toBe(false);
  await eventually(async () => ((await alive(worker)) ? undefined : true));
  await expect(stat(cwd)).rejects.toHaveProperty("code", "ENOENT");
}

async function eventually<T>(read: () => Promise<T | undefined>) {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error("Synthetic CLI did not reach the expected state");
}

for (const name of ["codex", "opencode"] as const) {
  linuxTest(`${name} cancellation stops the CLI and the worker holding stdout open`, async () => {
    const cli = await fixture();
    try {
      const provider = cli[name];
      const selected = name === "codex" ? codexModel : openCodeModel;
      expect((await provider.catalog()).models).toContainEqual(selected);
      const controller = new AbortController();
      const finished = provider
        .generate(selected, prompt, controller.signal, () => {})
        .then(
          () => "returned",
          () => "rejected",
        );
      const processes = await eventually(() => cli.info().catch(() => undefined));
      controller.abort();
      expect(await Promise.race([finished, Bun.sleep(1500).then(() => "still running")])).toBe(
        "rejected",
      );
      await expectStopped(processes);
    } finally {
      await cli.cleanup();
    }
  });
}

linuxTest("normal CLI exit ends inherited pipes and leaves a separate child alone", async () => {
  const cli = await fixture("leader-exits");
  const unrelated = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 500)"]);
  try {
    const text = await runCli(
      [cli.executable, "exec"],
      { cwd: cli.directory, env: {}, timeout: 1000 },
      readCliText,
    );
    expect(text.trim()).toBe("finished");
    const { leader, worker } = await cli.info();
    expect(await alive(leader)).toBe(false);
    await eventually(async () => ((await alive(worker)) ? undefined : true));
    expect(await alive(unrelated.pid)).toBe(true);
  } finally {
    unrelated.kill("SIGKILL");
    await unrelated.exited;
    await cli.cleanup();
  }
});

linuxTest("a CLI deadline stops the live leader and its worker", async () => {
  const cli = await fixture();
  try {
    await expect(
      runCli([cli.executable, "exec"], { cwd: cli.directory, env: {}, timeout: 500 }, readCliText),
    ).rejects.toThrow("The provider CLI timed out.");
    const { leader, worker } = await cli.info();
    expect(await alive(leader)).toBe(false);
    await eventually(async () => ((await alive(worker)) ? undefined : true));
  } finally {
    await cli.cleanup();
  }
});

linuxTest("OpenCode cancellation interrupts an authenticated loopback request", async () => {
  const cli = await fixture("http-hang");
  try {
    const controller = new AbortController();
    const finished = cli.opencode
      .generate(openCodeModel, prompt, controller.signal, () => {})
      .catch((error) => error);
    const data = await eventually(() =>
      readFile(join(cli.directory, "request"), "utf8").catch(() => undefined),
    );
    expect(data).toContain(prompt.data);
    controller.abort();
    expect(await finished).toBe(controller.signal.reason);
    await expectStopped(await cli.info());
  } finally {
    await cli.cleanup();
  }
});

linuxTest("synthetic CLI generation keeps unrelated keys out of provider environments", async () => {
  const original = process.env.BOOKBIND_GEMINI_KEY;
  process.env.BOOKBIND_GEMINI_KEY = "synthetic-gemini-secret";
  const signal = new AbortController().signal;
  const cli = await fixture("success");
  try {
    expect((await cli.codex.catalog()).models).toEqual([codexModel]);
    expect((await cli.opencode.catalog()).models).toEqual([openCodeModel]);
    await expect(
      cli.opencode.generate(
        { ...openCodeModel, id: "opencode:unapproved/test" },
        prompt,
        signal,
        () => {},
      ),
    ).rejects.toThrow("Unknown OpenCode Go model.");
    await expect(cli.codex.generate(codexModel, prompt, signal, () => {})).resolves.toEqual({
      input: prompt.data,
      leakedKey: false,
    });
    await expectStopped(await cli.info());
    await expect(cli.opencode.generate(openCodeModel, prompt, signal, () => {})).resolves.toEqual({
      leakedKey: false,
    });
    await expectStopped(await cli.info());
  } finally {
    if (original === undefined) delete process.env.BOOKBIND_GEMINI_KEY;
    else process.env.BOOKBIND_GEMINI_KEY = original;
    await cli.cleanup();
  }
});

test("findCli discovers binaries in fallback dirs, resolves overrides to absolute paths, and fails closed on blank overrides", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookbind-cli-find-"));
  const binName = process.platform === "win32" ? "bookbind-fake-cli.exe" : "bookbind-fake-cli";
  const binPath = join(dir, binName);
  try {
    await writeFile(binPath, "#!/bin/sh\necho ok\n");
    if (process.platform !== "win32") await chmod(binPath, 0o700);
    const which = spyOn(Bun, "which").mockReturnValue(null);
    try {
      expect(findCli("bookbind-fake-cli", { fallbackDirs: [dir] })).toBe(binPath);
      expect(findCli("bookbind-fake-cli", { override: binPath })).toBe(binPath);
      // Whitespace-only explicit override must fail closed instead of falling back.
      expect(findCli("bookbind-fake-cli", { override: "   ", fallbackDirs: [dir] })).toBeNull();
      expect(
        findCli("bookbind-fake-cli", {
          override: join(dir, "missing-override"),
          fallbackDirs: [dir],
        }),
      ).toBeNull();
      if (process.platform === "win32") {
        const cmdPath = join(dir, "bookbind-fake-cli.cmd");
        await writeFile(cmdPath, "@echo off\r\n");
        expect(findCli("bookbind-fake-cli", { override: cmdPath })).toBeNull();
      }
    } finally {
      which.mockRestore();
    }
    const augmented = pathWithBinaryDir(binPath, "/usr/bin");
    expect(augmented.startsWith("/usr/bin")).toBe(true);
    expect(augmented).toContain(dir);
    expect(pathWithBinaryDir(binPath, augmented)).toBe(augmented);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
