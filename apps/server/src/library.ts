import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  type AppEvent,
  type Archive,
  type Book,
  book,
  type Project,
  project,
  type Receipt,
  type Revision,
  revision,
  type Scene,
  type Snapshot,
  scene,
} from "@bookbind/core/protocol";

export class Rejected extends Error {}
export function requireValue<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new Rejected(message);
  return value;
}

const migrations = [
  `
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL CHECK(json_valid(body) AND json_extract(body, '$.project.id')=id)
) STRICT;
CREATE TABLE revisions (
  n INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES books(id),
  id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  UNIQUE(project_id,id)
) STRICT;
CREATE INDEX scene_history ON revisions(project_id,scene_id,n);
CREATE TABLE events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  projectId TEXT NOT NULL REFERENCES books(id),
  kind TEXT NOT NULL, at INTEGER NOT NULL,
  requestId TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  id TEXT NOT NULL
) STRICT;
`,
];

type Row = { body: string };
export class Library {
  private db: Database;
  constructor(
    path: string,
    private publish: (event: AppEvent) => void = () => {},
  ) {
    const db = new Database(path, { create: true, strict: true });
    this.db = db;
    try {
      db.run("PRAGMA foreign_keys=ON");
      db.run("PRAGMA locking_mode=EXCLUSIVE");
      db.run("PRAGMA journal_mode=WAL");
      db.run("PRAGMA synchronous=FULL");
      db.transaction(() => {
        const version =
          db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
        if (version > migrations.length)
          throw new Rejected("This library requires a newer version of Bookbind.");
        migrations.forEach((sql, index) => {
          if (index < version) return;
          db.run(sql);
          db.run(`PRAGMA user_version=${index + 1}`);
        });
      }).immediate();
      this.recover();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  private recover() {
    const unfinished = this.db
      .query<{ id: string }, []>(
        "SELECT id FROM books WHERE EXISTS (SELECT 1 FROM json_each(body,'$.runs') WHERE json_extract(value,'$.status')='running')",
      )
      .all();
    for (const { id } of unfinished) {
      this.write(randomUUID(), "run.interrupted", { id }, () => {
        const record = this.get(id);
        for (const run of record.runs) {
          if (run.status !== "running") continue;
          run.status = "interrupted";
          run.finishedAt = Date.now();
          run.error = "Bookbind closed during this run. Your input is saved. Retry when ready.";
        }
        this.save(record);
        return { projectId: id, id };
      });
    }
  }
  write(
    key: string,
    kind: string,
    input: unknown,
    apply: () => { projectId: string; id: string },
  ): Receipt {
    const digest = createHash("sha256")
      .update(JSON.stringify([kind, input]))
      .digest("hex");
    const committed = this.db
      .transaction((): { receipt: Receipt; event?: AppEvent } => {
        const existing = this.db
          .query<Receipt & { digest: string }, [string]>(
            "SELECT sequence,id,digest FROM events WHERE requestId=?",
          )
          .get(key);
        if (existing) {
          if (existing.digest !== digest)
            throw new Rejected("Request ID was reused for a different operation.");
          return { receipt: { sequence: existing.sequence, id: existing.id } };
        }
        const { id, projectId } = apply();
        const at = Date.now();
        const { lastInsertRowid } = this.db.run(
          "INSERT INTO events(projectId,kind,at,requestId,digest,id) VALUES (?,?,?,?,?,?)",
          [projectId, kind, at, key, digest, id],
        );
        const sequence = Number(lastInsertRowid);
        return { receipt: { id, sequence }, event: { sequence, kind, projectId, at } };
      })
      .immediate();
    if (committed.event) this.publish(committed.event);
    return committed.receipt;
  }
  list(): Project[] {
    return this.db
      .query<Row, []>(
        "SELECT json_extract(body,'$.project') AS body FROM books ORDER BY json_extract(body, '$.project.updatedAt') DESC, rowid DESC",
      )
      .all()
      .map((row) => project.parse(JSON.parse(row.body)));
  }
  get(id: string): Book {
    const row = this.db.query<Row, [string]>("SELECT body FROM books WHERE id=?").get(id);
    return book.parse(JSON.parse(requireValue(row, "This book no longer exists.").body));
  }
  save(data: Book) {
    if (!this.db.inTransaction) throw new Error("Save requires a transaction.");
    const payload = JSON.stringify(book.parse(data));
    this.db.run("INSERT INTO books VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", [
      data.project.id,
      payload,
    ]);
  }
  append(id: string, data: Scene) {
    if (!this.db.inTransaction) throw new Error("Revisions require a transaction.");
    this.db.run("INSERT INTO revisions(project_id,id,scene_id,body) VALUES(?,?,?,?)", [
      id,
      data.id,
      data.sceneId,
      JSON.stringify(scene.parse(data)),
    ]);
  }
  revision(projectId: string, id: string) {
    const row = this.db
      .query<Row, [string, string]>("SELECT body FROM revisions WHERE project_id=? AND id=?")
      .get(projectId, id);
    return scene.parse(JSON.parse(requireValue(row, "Revision not found in this book.").body));
  }
  head(projectId: string, sceneId: string) {
    const row = this.db
      .query<Row, [string, string]>(
        "SELECT body FROM revisions WHERE project_id=? AND scene_id=? ORDER BY n DESC LIMIT 1",
      )
      .get(projectId, sceneId);
    return scene.parse(JSON.parse(requireValue(row, "Scene not found in this book.").body));
  }
  revisionScenes(projectId: string): Map<string, string> {
    const rows = this.db
      .query<{ id: string; scene_id: string }, [string]>(
        "SELECT id, scene_id FROM revisions WHERE project_id=?",
      )
      .all(projectId);
    return new Map(rows.map((row) => [row.id, row.scene_id]));
  }
  // Series checks read only scene heads and canon. Do not hydrate the entire
  // revision history, private notes, agent activity or artwork for every peer.
  seriesSnapshot(project: Project) {
    const row = requireValue(
      this.db
        .query<{ canon: string; exceptions: string }, [string]>(
          "SELECT json_extract(body,'$.canon') AS canon,json_extract(body,'$.exceptions') AS exceptions FROM books WHERE id=?",
        )
        .get(project.id),
      "Volume no longer available.",
    );
    const scenes = this.db
      .query<Row, [string]>(
        "SELECT body FROM revisions WHERE n IN (SELECT MAX(n) FROM revisions WHERE project_id=? GROUP BY scene_id) ORDER BY n",
      )
      .all(project.id)
      .map(({ body }) => scene.parse(JSON.parse(body)));
    return {
      project,
      canon: book.shape.canon.parse(JSON.parse(row.canon)),
      exceptions: book.shape.exceptions.parse(JSON.parse(row.exceptions)),
      scenes,
    };
  }
  snapshot(id: string): Snapshot {
    const data = this.get(id);
    const revisions = this.db
      .query<Row, [string]>(
        "SELECT json_remove(body,'$.doc') AS body FROM revisions WHERE project_id=? ORDER BY n",
      )
      .all(id)
      .map(({ body }): Revision => revision.parse(JSON.parse(body)));
    const heads = new Map(revisions.map((item) => [item.sceneId, item.id]));
    const scenes = Array.from(heads.values(), (revisionId) => this.revision(id, revisionId));
    const sequence =
      this.db
        .query<{ sequence: number }, []>("SELECT coalesce(max(sequence),0) AS sequence FROM events")
        .get()?.sequence ?? 0;
    return { ...data, revisions, scenes, sequence };
  }
  events(after: number): AppEvent[] {
    return this.db
      .query<AppEvent, [number]>(
        "SELECT sequence,projectId,kind,at FROM events WHERE sequence>? ORDER BY sequence LIMIT 256",
      )
      .all(after);
  }
  export(id: string): Archive {
    const revisions = this.db
      .query<Row, [string]>("SELECT body FROM revisions WHERE project_id=? ORDER BY n")
      .all(id)
      .map((row) => scene.parse(JSON.parse(row.body)));
    return { schema: "bookbind/1", book: this.get(id), revisions };
  }
  close() {
    this.db.close();
  }
}
