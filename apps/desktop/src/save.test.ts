import { afterEach, expect, test } from "bun:test";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sameTargetPath, savePublication } from "./save";

const temp: string[] = [];
afterEach(async () => {
  await Promise.all(temp.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "bookbind-files-"));
  temp.push(root);
  const home = join(root, "home"),
    resources = join(root, "runtime"),
    token = join(root, "access.md");
  await mkdir(home);
  await mkdir(resources);
  await writeFile(token, "private");
  return {
    root,
    home,
    resources,
    token,
    save: (path: string, bytes: string | Uint8Array = "new") =>
      savePublication(path, "md", bytes, { home, resources, token }),
  };
}
test("native save rejects links, protected roots, token files and misleading extensions", async () => {
  const { root, home, resources, token, save } = await setup();
  const alias = join(root, "alias"),
    soft = join(root, "soft.md"),
    hard = join(root, "hard.md");
  await symlink(home, alias);
  await symlink(token, soft);
  await link(token, hard);
  for (const target of [
    join(home, "library.md"),
    join(resources, "app.md"),
    join(alias, "notices.md"),
    token,
    soft,
    hard,
    join(root, "oops.js"),
  ])
    await expect(save(target)).rejects.toThrow();
  expect(await readFile(token, "utf8")).toBe("private");
  expect(await readdir(home)).toEqual([]);
});
test("native save writes private complete files without truncating existing inodes", async () => {
  const { root, save } = await setup();
  const dest = join(root, "draft.md");
  await writeFile(dest, "old");
  const inode = (await stat(dest)).ino;
  await save(dest, new TextEncoder().encode("Épilogue"));
  expect(await readFile(dest, "utf8")).toBe("Épilogue");
  expect((await stat(dest)).ino).not.toBe(inode);
  if (process.platform !== "win32") expect((await stat(dest)).mode & 0o077).toBe(0);
  expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});
test("native save tolerates an absent token file for unrelated destinations while still protecting its path", async () => {
  const { root, home, resources } = await setup();
  const missingToken = join(root, "absent-token.md");
  await expect(
    savePublication(missingToken, "md", "blocked", { home, resources, token: missingToken }),
  ).rejects.toThrow(/outside Bookbind's private files/);
  const okDest = join(root, "story.md");
  await savePublication(okDest, "md", "ok", { home, resources, token: missingToken });
  expect(await readFile(okDest, "utf8")).toBe("ok");
});
test("native save blocks case and Unicode normalization aliases for token files on macOS and Windows", async () => {
  const { root, home, resources, token } = await setup();
  for (const platform of ["darwin", "win32"] as const) {
    expect(sameTargetPath(join(root, "access.md"), join(root, "ACCESS.MD"), platform)).toBe(true);
    expect(sameTargetPath(join(root, "caf\u00e9.md"), join(root, "cafe\u0301.md"), platform)).toBe(true);
    await expect(
      savePublication(
        join(root, "ACCESS.MD"),
        "md",
        "blocked",
        { home, resources, token },
        { platform },
      ),
    ).rejects.toThrow(/outside Bookbind's private files/);
  }
  expect(await readFile(token, "utf8")).toBe("private");
});
test("native save falls back to exclusive creation when hard links are unsupported without overwriting", async () => {
  const { root, home, resources } = await setup();
  const unsupportedLink = (async () => {
    throw Object.assign(new Error("Operation not supported"), { code: "ENOTSUP" });
  }) as typeof link;
  const fresh = join(root, "usb-export.md");
  await savePublication(fresh, "md", "clean", { home, resources }, { link: unsupportedLink });
  expect(await readFile(fresh, "utf8")).toBe("clean");
  if (process.platform !== "win32") expect((await stat(fresh)).mode & 0o777).toBe(0o600);
  expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

  // Simulate a file racing into place right before the fallback open("wx").
  const raced = join(root, "raced.md");
  const racingLink = (async () => {
    await writeFile(raced, "existing");
    throw Object.assign(new Error("Operation not permitted"), { code: "EPERM" });
  }) as typeof link;
  await expect(
    savePublication(raced, "md", "overwrite", { home, resources }, { link: racingLink }),
  ).rejects.toThrow();
  expect(await readFile(raced, "utf8")).toBe("existing");
});
