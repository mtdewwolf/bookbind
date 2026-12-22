import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Library } from "../apps/server/src/library";
import { type Archive, archive, type Book, MAX_FRAME, type Scene } from "../packages/core/src/protocol";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "library.ts");
const uuid = () => randomUUID();

const baseEnv: NodeJS.ProcessEnv = { ...process.env };
delete baseEnv.BOOKBIND_HOME;

function run(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...baseEnv, ...extraEnv },
  });
}

const dirs: string[] = [];
function tempHome() {
  const dir = mkdtempSync(join(tmpdir(), "bookbind-cli-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(title = "Night Ferry"): Book {
  return {
    project: { id: uuid(), title, format: "Short story", createdAt: 1, updatedAt: 1 },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
  };
}

function sceneFor(): Scene {
  return {
    id: uuid(),
    sceneId: uuid(),
    parentId: null,
    sourceId: null,
    createdAt: 1,
    title: "Opening",
    reason: "created",
    changeId: null,
    words: 2,
    doc: { text: "Two words", marks: [] },
  };
}

function seed(homeDir: string, withScene = false) {
  const db = new Library(join(homeDir, "library.sqlite"));
  const book = project();
  const id = book.project.id;
  db.write(uuid(), "project.create", { id }, () => {
    db.save(book);
    if (withScene) db.append(id, sceneFor());
    return { projectId: id, id };
  });
  db.close();
  return { id, title: book.project.title };
}

function listed(stdout: string) {
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id: string; title: string; format: string });
}

test("list prints seeded projects and requires an existing library", () => {
  const home = tempHome();
  const { id } = seed(home);
  const ok = run(["list", "--home", home]);
  expect(ok.status).toBe(0);
  expect(listed(ok.stdout).map((p) => p.id)).toEqual([id]);

  const empty = run(["list", "--home", tempHome()]);
  expect(empty.status).toBe(1);
  expect(empty.stderr).toContain("Library not found");
  expect(empty.stderr).not.toContain(home);
});

test("list requires --home or BOOKBIND_HOME and accepts either", () => {
  const home = tempHome();
  seed(home);

  expect(run(["list"]).status).toBe(1);

  const viaEnv = run(["list"], { BOOKBIND_HOME: home });
  expect(viaEnv.status).toBe(0);
  expect(listed(viaEnv.stdout)).toHaveLength(1);
});

test("export writes a private, valid archive and never overwrites", () => {
  const home = tempHome();
  const { id } = seed(home, true);
  const target = join(home, "out.json");

  const ok = run(["export", id, target, "--home", home]);
  expect(ok.status).toBe(0);
  if (process.platform !== "win32") expect((statSync(target).mode & 0o777).toString(8)).toBe("600");

  const archiveValue = archive.parse(JSON.parse(readFileSync(target, "utf8")));
  expect(archiveValue.book.project.id).toBe(id);
  expect(archiveValue.revisions).toHaveLength(1);
  const before = readFileSync(target, "utf8");

  const again = run(["export", id, target, "--home", home]);
  expect(again.status).toBe(1);
  expect(again.stderr).toContain("overwrite");
  expect(readFileSync(target, "utf8")).toBe(before);
});

test("export refuses an unknown project without creating the target", () => {
  const home = tempHome();
  seed(home);
  const target = join(home, "out.json");
  const result = run(["export", uuid(), target, "--home", home]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("no longer exists");
  expect(() => statSync(target)).toThrow();
});

test("restore imports a backup as a new book with safe history", () => {
  const source = tempHome();
  const original = seed(source, true);
  const backup = join(source, "backup.json");
  expect(run(["export", original.id, backup, "--home", source]).status).toBe(0);

  const destination = tempHome();
  const result = run(["restore", backup, "--home", destination]);
  expect(result.status).toBe(0);
  const match = /^restored (.+)$/.exec(result.stdout.trim());
  expect(match).not.toBeNull();
  const restoredId = match?.[1];
  expect(restoredId).toBeTruthy();
  if (!restoredId) throw new Error("missing restored id");
  expect(restoredId).not.toBe(original.id);

  const projects = listed(run(["list", "--home", destination]).stdout);
  expect(projects.map((p) => p.id)).toEqual([restoredId]);
  expect(projects[0]?.title).toBe("Night Ferry (restored copy)");
});

test("a corrupt backup fails without mutating the library", () => {
  const home = tempHome();
  const { id } = seed(home);
  const badJson = join(home, "bad.json");
  writeFileSync(badJson, "{ not json", { mode: 0o600 });
  const notJson = run(["restore", badJson, "--home", home]);
  expect(notJson.status).toBe(1);
  expect(notJson.stderr).toContain("valid JSON");

  const wrongShape = join(home, "shape.json");
  writeFileSync(wrongShape, JSON.stringify({ schema: "bookbind/1", book: {}, revisions: [] }), {
    mode: 0o600,
  });
  const badShape = run(["restore", wrongShape, "--home", home]);
  expect(badShape.status).toBe(1);
  expect(badShape.stderr).toContain("not a valid Bookbind archive");

  expect(listed(run(["list", "--home", home]).stdout).map((p) => p.id)).toEqual([id]);
});

test("restore refuses a symbolic link and an oversized file", () => {
  const home = tempHome();
  seed(home);

  const link = join(home, "link.json");
  symlinkSync(join(home, "target.json"), link);
  const linked = run(["restore", link, "--home", home]);
  expect(linked.status).toBe(1);
  expect(linked.stderr).toContain("symbolic link");

  const oversized = join(home, "oversized.json");
  const fd = openSync(oversized, "w");
  ftruncateSync(fd, 256 * 1024 * 1024 + 1);
  closeSync(fd);
  const tooBig = run(["restore", oversized, "--home", home]);
  expect(tooBig.status).toBe(1);
  expect(tooBig.stderr).toContain("256 MiB");

  if (process.platform !== "win32") {
    const fifo = join(home, "pipe.json");
    const made = spawnSync("mkfifo", [fifo]);
    if (made.status === 0) {
      const piped = run(["restore", fifo, "--home", home]);
      expect(piped.status).toBe(1);
      expect(piped.stderr).toContain("not a regular file");
    }
  }
});

test("a second live writer fails closed (lock contention)", () => {
  const home = tempHome();
  seed(home);
  const held = new Library(join(home, "library.sqlite"));
  try {
    const result = run(["list", "--home", home]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bookbind:");
    expect(result.stderr).not.toContain(home);
  } finally {
    held.close();
  }
});

test("a backup larger than the desktop transfer cap round-trips", () => {
  const home = tempHome();
  const book = project("Big backup");
  const text = "a".repeat(200_000);
  const revisions: Scene[] = Array.from({ length: 90 }, (_, index) => ({
    id: uuid(),
    sceneId: uuid(),
    parentId: null,
    sourceId: null,
    createdAt: 1,
    title: `Scene ${index}`,
    reason: "created",
    changeId: null,
    words: 1,
    doc: { text, marks: [] },
  }));
  const big: Archive = archive.parse({ schema: "bookbind/1", book, revisions });
  const payload = JSON.stringify(big);
  expect(Buffer.byteLength(payload)).toBeGreaterThan(MAX_FRAME);
  const backup = join(home, "big.json");
  writeFileSync(backup, payload, { mode: 0o600 });

  const restored = run(["restore", backup, "--home", home]);
  expect(restored.status).toBe(0);
  const restoredId = /^restored (.+)$/.exec(restored.stdout.trim())?.[1];
  expect(restoredId).toBeTruthy();
  if (!restoredId) throw new Error("missing restored id");

  const target = join(home, "big-out.json");
  const exported = run(["export", restoredId, target, "--home", home]);
  expect(exported.status).toBe(0);
  expect(statSync(target).size).toBeGreaterThan(MAX_FRAME);
  const roundTripped = archive.parse(JSON.parse(readFileSync(target, "utf8")));
  expect(roundTripped.revisions).toHaveLength(90);
  expect(roundTripped.book.project.title).toBe("Big backup (restored copy)");
});
