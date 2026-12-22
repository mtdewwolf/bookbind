# Offline library backup

Bookbind keeps each library in a `library.sqlite` file. The desktop app transfers
backups over an RPC channel capped at 16 MiB, so a large book cannot be backed up
from the interface. `scripts/library.ts` reads and writes the same database file
directly, with no connection and no provider, so backups of any supported size are
possible.

## Requirements

- **Stop Bookbind first.** The library uses SQLite `EXCLUSIVE` locking, so the
  command fails while the app (or any server) has it open.
- Know your library directory: pass `--home <directory>` or set `BOOKBIND_HOME`.
  The database is the `library.sqlite` file inside that directory.

## Commands

List every project in the library, one JSON object per line:

```sh
bun scripts/library.ts list --home ~/.bookbind
```

Export one project to a backup file:

```sh
bun scripts/library.ts export <project-id> <target.json> --home ~/.bookbind
```

Restore a backup as a new book:

```sh
bun scripts/library.ts restore <backup.json> --home ~/.bookbind
```

`restore` imports the backup as a brand-new project with a fresh identity and the
title suffixed `(restored copy)`. It never replaces or touches the original, and
its history is preserved. It prints the new project id on success.

## Safety

- **Nothing is overwritten.** An export refuses to replace an existing file or a
  symbolic link, and writes are made to a private temporary file that is linked
  into place atomically, so a target never appears half-written.
- **Private permissions.** Backups are created with mode `0600`.
- **Bounded and validated inputs.** A backup larger than 256 MiB is rejected, and
  a backup is parsed against the `bookbind/1` archive schema before anything is
  written, so a corrupt or malformed file fails without mutating the library.
- **Redacted errors.** Failure messages never include manuscript text or
  filesystem paths.

## Recovery caveats

- Opening the library runs the same recovery the server performs: any run left
  `running` by an interrupted session is marked `interrupted`. This is the only
  write a `list` or `export` can perform.
- `restore` also runs migrations when the database is older than the current
  schema version.
- Do not run the command against a library while Bookbind is open; the resulting
  failure is a lock conflict, not data loss.
