import { randomUUID } from "node:crypto";
import { link, lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

type Protected = { home: string; resources: string; token?: string };
type SaveHooks = {
  link?: typeof link;
  platform?: NodeJS.Platform;
};

const HARDLINK_UNSUPPORTED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"]);

function normalizeForPlatform(value: string, platform: NodeJS.Platform) {
  return platform === "win32" || platform === "darwin" ? value.normalize("NFC").toLowerCase() : value;
}

export function sameTargetPath(a: string, b: string, platform: NodeJS.Platform = process.platform) {
  return a === b || normalizeForPlatform(a, platform) === normalizeForPlatform(b, platform);
}

function inside(root: string, path: string, platform: NodeJS.Platform = process.platform) {
  const fragment = relative(normalizeForPlatform(root, platform), normalizeForPlatform(path, platform));
  return !isAbsolute(fragment) && fragment !== ".." && !fragment.startsWith(`..${sep}`);
}

// The only destination comes from main's native save dialog. Write alongside
// the selected file, sync the new bytes, then publish them as one operation.
export async function savePublication(
  path: string,
  extension: string,
  data: string | Uint8Array,
  protectedPaths: Protected,
  hooks?: SaveHooks,
) {
  const platform = hooks?.platform ?? process.platform;
  const linkFile = hooks?.link ?? link;
  if (!isAbsolute(path) || !path.toLowerCase().endsWith(`.${extension}`))
    throw Error(`Choose a file name ending in .${extension}.`);
  const directory = await realpath(dirname(path));
  const dirStat = await lstat(directory);
  if (!dirStat.isDirectory()) throw Error("Choose a valid destination folder.");
  const dest = join(directory, basename(path));
  const { home, resources, token } = protectedPaths;
  const homeRoot = await realpath(home);
  const resourcesRoot = await realpath(resources);
  const tokenPath = token
    ? await realpath(token).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        const dir = await realpath(dirname(token)).catch(() => dirname(resolve(token)));
        return join(dir, basename(token));
      })
    : null;
  const tokenStat = tokenPath
    ? await lstat(tokenPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      })
    : null;
  const isProtected = (candidate: string) =>
    inside(homeRoot, candidate, platform) ||
    inside(resourcesRoot, candidate, platform) ||
    Boolean(tokenPath && sameTargetPath(tokenPath, candidate, platform));
  if (isProtected(dest)) throw Error("Choose a location outside Bookbind's private files.");
  const prior = await lstat(dest).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (prior) {
    if (!prior.isFile() || prior.nlink !== 1) throw Error("Choose a regular file without links.");
    const realDest = await realpath(dest);
    if (
      isProtected(realDest) ||
      (tokenStat && prior.dev === tokenStat.dev && prior.ino === tokenStat.ino)
    )
      throw Error("Choose a location outside Bookbind's private files.");
  }
  const tmp = join(directory, `.bookbind-${randomUUID()}.tmp`);
  const output = await open(tmp, "wx", 0o600);
  try {
    try {
      await output.writeFile(data);
      await output.sync();
    } finally {
      await output.close();
    }
    const currentDir = await lstat(directory);
    if (
      !currentDir.isDirectory() ||
      currentDir.ino !== dirStat.ino ||
      currentDir.dev !== dirStat.dev ||
      (await realpath(directory)) !== directory
    )
      throw Error("The destination folder changed during export. Choose another location.");
    if (prior) {
      const current = await lstat(dest);
      if (
        !current.isFile() ||
        current.nlink !== 1 ||
        current.ino !== prior.ino ||
        current.dev !== prior.dev ||
        current.ctimeMs !== prior.ctimeMs
      )
        throw Error("The destination changed during export. Choose another name.");
      await rename(tmp, dest);
    } else {
      // A file created after the Save dialog must never be silently replaced.
      try {
        await linkFile(tmp, dest);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (!code || !HARDLINK_UNSUPPORTED.has(code)) throw error;
        // Volumes without hard links (e.g. FAT32, exFAT, some SMB shares) fall back
        // to exclusive creation so an existing destination is still never overwritten.
        const direct = await open(dest, "wx", 0o600);
        try {
          await direct.writeFile(data);
          await direct.sync();
        } catch (writeError) {
          await direct.close().catch(() => {});
          await unlink(dest).catch(() => {});
          throw writeError;
        }
        await direct.close();
      }
    }
  } finally {
    await unlink(tmp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  if (platform !== "win32") {
    const dir = await open(directory, "r");
    try {
      await dir.sync().catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EINVAL" && error.code !== "ENOTSUP") throw error;
      });
    } finally {
      await dir.close();
    }
  }
}
