import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Provider } from "../apps/server/src/agents/types";
import { Library } from "../apps/server/src/library";
import { Studio } from "../apps/server/src/studio";
import { id } from "../packages/core/src/index";
import { archive } from "../packages/core/src/protocol";

process.umask(0o077);

const DATABASE = "library.sqlite";
const MAX_BACKUP_BYTES = 256 * 1024 * 1024;

const USAGE = `Bookbind offline library backup

Usage:
  bun scripts/library.ts list [--home <directory>]
  bun scripts/library.ts export <project-id> <target.json> [--home <directory>]
  bun scripts/library.ts restore <backup.json> [--home <directory>]

Options:
  --home <directory>  Library directory that contains library.sqlite
                      (defaults to $BOOKBIND_HOME)

Stop Bookbind before running these commands: the library is locked while the
app is open. Restore imports the backup as a new book with a fresh identity
and safe history. Existing files are never overwritten.
`;

// Every resolved filesystem path is registered so an unexpected error can be
// reported without leaking the path or any manuscript content back to the user.
const redacted: string[] = [];
function redact(message: string): string {
  let out = message;
  for (const path of redacted) if (path) out = out.split(path).join("<path>");
  return out.length > 4000 ? `${out.slice(0, 4000)}…` : out;
}

function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`bookbind: ${redact(message)}`);
  process.exit(1);
}

function usage(): never {
  console.error(USAGE);
  process.exit(2);
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

function ensureDirectory(path: string) {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch (error) {
    if (isErrno(error, "ENOENT")) fail("The library directory does not exist.");
    throw error;
  }
  if (!stat.isDirectory()) fail("The library directory is not a directory.");
}

function requireDatabase(dbPath: string) {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(dbPath);
  } catch (error) {
    if (isErrno(error, "ENOENT")) fail("Library not found. Open Bookbind once to create it.");
    throw error;
  }
  if (!stat.isFile()) fail("The library is not a regular file.");
}

// Rejects an existing target outright (a symlink counts as existing even when
// broken), so a backup can never be written through a link or over a file.
function assertNewTarget(target: string) {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(target);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return;
    throw error;
  }
  if (stat.isSymbolicLink()) fail("Refusing to replace a symbolic link.");
  fail("Refusing to overwrite an existing file.");
}

// Writes to a private temporary file, flushes it, then links it into place.
// The link either creates the target atomically or fails with EEXIST, so the
// target never appears half-written and is never overwritten.
function writeExclusive(target: string, data: string) {
  const temp = join(dirname(target), `.bookbind-${randomUUID()}.tmp`);
  redacted.push(temp);
  try {
    writeFileSync(temp, data, { mode: 0o600, flag: "wx" });
    const fd = openSync(temp, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, target);
    } catch (error) {
      if (isErrno(error, "EEXIST")) fail("Refusing to overwrite an existing file.");
      throw error;
    }
    const dir = openSync(dirname(target), constants.O_RDONLY);
    try {
      fsyncSync(dir);
    } catch {
      // Some filesystems do not support fsync on directory descriptors.
    } finally {
      closeSync(dir);
    }
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Already linked or removed; nothing to clean up.
    }
  }
}

// Opens the backup with O_NOFOLLOW and reads from the same file descriptor
// after fstat, preventing symlink swap TOCTOU and bounding bytes read.
function readBackupFile(backup: string): string {
  try {
    if (lstatSync(backup).isSymbolicLink()) fail("Refusing to read a backup through a symbolic link.");
  } catch (error) {
    if (isErrno(error, "ENOENT")) fail("The backup file does not exist.");
    throw error;
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(backup, flags);
  } catch (error) {
    if (isErrno(error, "ENOENT")) fail("The backup file does not exist.");
    if (isErrno(error, "ELOOP")) fail("Refusing to read a backup through a symbolic link.");
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("The backup is not a regular file.");
    if (stat.size > MAX_BACKUP_BYTES) fail("The backup file exceeds the 256 MiB limit.");
    const chunks: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_BACKUP_BYTES) fail("The backup file exceeds the 256 MiB limit.");
      chunks.push(Buffer.from(chunk.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function parseArgs(argv: string[]) {
  let home: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--home") {
      const value = argv[i + 1];
      if (value === undefined) usage();
      home = value;
      i++;
    } else if (arg.startsWith("--home=")) {
      home = arg.slice("--home=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else if (arg.startsWith("-")) {
      usage();
    } else {
      positional.push(arg);
    }
  }
  const command = positional[0];
  if (!command) usage();
  return { command, positional: positional.slice(1), home };
}

// Import never reaches a provider; this stub exists only so Studio can be
// constructed without reading credentials or opening a connection.
const noProviders: Provider = {
  async catalog() {
    return { models: [], providers: [] };
  },
  async generate() {
    throw new Error("Offline restore does not contact a provider.");
  },
};

async function run() {
  const { command, positional, home } = parseArgs(process.argv.slice(2));
  const rawHome = home ?? process.env.BOOKBIND_HOME;
  if (!rawHome) fail("Set --home <directory> or BOOKBIND_HOME to the Bookbind library directory.");
  const homeDir = resolve(rawHome);
  redacted.push(homeDir);
  ensureDirectory(homeDir);
  const dbPath = join(homeDir, DATABASE);
  redacted.push(dbPath);

  switch (command) {
    case "list": {
      if (positional.length !== 0) usage();
      requireDatabase(dbPath);
      const db = new Library(dbPath);
      try {
        for (const project of db.list()) console.log(JSON.stringify(project));
      } finally {
        db.close();
      }
      return;
    }
    case "export": {
      if (positional.length !== 2) usage();
      const projectId = positional[0];
      const targetArg = positional[1];
      if (!projectId || !targetArg) usage();
      if (!id.safeParse(projectId).success) fail("Invalid project id.");
      const target = resolve(targetArg);
      redacted.push(target);
      assertNewTarget(target);
      requireDatabase(dbPath);
      const db = new Library(dbPath);
      try {
        const payload = JSON.stringify(db.export(projectId));
        writeExclusive(target, payload);
        console.log(`exported ${projectId} ${Buffer.byteLength(payload)}`);
      } finally {
        db.close();
      }
      return;
    }
    case "restore": {
      if (positional.length !== 1) usage();
      const backupArg = positional[0];
      if (!backupArg) usage();
      const backup = resolve(backupArg);
      redacted.push(backup);
      const raw = readBackupFile(backup);
      let decoded: unknown;
      try {
        decoded = JSON.parse(raw);
      } catch {
        fail("The backup is not valid JSON.");
      }
      const parsed = archive.safeParse(decoded);
      if (!parsed.success) {
        const fields = parsed.error.issues
          .slice(0, 3)
          .map((issue) => issue.path.join(".") || "root")
          .join(", ");
        fail(`The backup is not a valid Bookbind archive (${fields}).`);
      }
      const studio = new Studio(dbPath, noProviders);
      try {
        const receipt = await studio.dispatch({ type: "project.import", archive: parsed.data });
        console.log(`restored ${receipt.id}`);
      } finally {
        studio.close();
      }
      return;
    }
    default:
      usage();
  }
}

try {
  await run();
} catch (error) {
  fail(error);
}
