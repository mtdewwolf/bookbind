import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  encodeBase64Bytes,
  MAX_PROJECT_ARTWORK_BYTES,
  MAX_PROJECT_ASSETS,
  type RasterMediaType,
} from "@bookbind/core/artwork";
import {
  type AppEvent,
  type Archive,
  type ArchivedAsset,
  archivedAsset,
  type Book,
  book,
  type Project,
  project,
  type Receipt,
  type Revision,
  revision,
  type Scene,
  type Snapshot,
  type StoredAssetMeta,
  scene,
  storedAssetMeta,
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
  `
CREATE TABLE assets (
  project_id TEXT NOT NULL REFERENCES books(id),
  content_hash TEXT NOT NULL CHECK(length(content_hash) = 71 AND substr(content_hash, 1, 7) = 'sha256:' AND NOT (substr(content_hash, 8) GLOB '*[^0-9a-f]*')),
  media_type TEXT NOT NULL CHECK(media_type IN ('image/png', 'image/jpeg', 'image/webp')),
  width_px INTEGER NOT NULL CHECK(width_px > 0),
  height_px INTEGER NOT NULL CHECK(height_px > 0),
  bytes BLOB NOT NULL CHECK(length(bytes) > 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(project_id, content_hash)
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
        "SELECT id FROM books WHERE EXISTS (SELECT 1 FROM json_each(body,'$.runs') WHERE json_extract(value,'$.status') IN ('running','queued')) OR EXISTS (SELECT 1 FROM json_each(coalesce(json_extract(body,'$.batches'),'[]')) WHERE json_extract(value,'$.status') IN ('planning','executing','critiquing','synthesizing'))",
      )
      .all();
    for (const { id } of unfinished) {
      this.write(randomUUID(), "run.interrupted", { id }, () => {
        const record = this.get(id);
        const now = Date.now();
        for (const run of record.runs) {
          if (run.status !== "running" && run.status !== "queued") continue;
          run.status = "interrupted";
          run.finishedAt = now;
          run.error = "Bookbind closed during this run. Your input is saved. Retry when ready.";
        }
        if (record.batches) {
          for (const batch of record.batches) {
            if (
              batch.status !== "planning" &&
              batch.status !== "executing" &&
              batch.status !== "critiquing" &&
              batch.status !== "synthesizing"
            ) {
              continue;
            }
            batch.status = "interrupted";
            batch.updatedAt = now;
            batch.finishedAt = now;
            for (const task of batch.tasks) {
              if (task.status === "queued" || task.status === "running") {
                task.status = "interrupted";
                task.error = "Bookbind closed during this run. Retry this branch when ready.";
                task.finishedAt = now;
              }
            }
            if (
              batch.critique &&
              (batch.critique.status === "pending" || batch.critique.status === "running")
            ) {
              batch.critique.status = "interrupted";
              batch.critique.error = "Bookbind closed during deep review.";
              batch.critique.finishedAt = now;
            }
            if (
              batch.synthesis &&
              (batch.synthesis.status === "pending" || batch.synthesis.status === "running")
            ) {
              batch.synthesis.status = "interrupted";
              batch.synthesis.error = "Bookbind closed before synthesis finished.";
              batch.synthesis.finishedAt = now;
            }
          }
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
  heads(projectId: string): Scene[] {
    return this.db
      .query<Row, [string]>(
        "SELECT body FROM revisions WHERE n IN (SELECT MAX(n) FROM revisions WHERE project_id=? GROUP BY scene_id) ORDER BY n",
      )
      .all(projectId)
      .map(({ body }) => scene.parse(JSON.parse(body)));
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
  putAsset(
    projectId: string,
    input: {
      contentHash: string;
      mediaType: RasterMediaType;
      widthPx: number;
      heightPx: number;
      bytes: Uint8Array;
    },
    createdAt = Date.now(),
  ) {
    if (!this.db.inTransaction) throw new Error("Assets require a transaction.");
    const existing = this.db
      .query<{ media_type: string; width_px: number; height_px: number }, [string, string]>(
        "SELECT media_type, width_px, height_px FROM assets WHERE project_id=? AND content_hash=?",
      )
      .get(projectId, input.contentHash);
    if (existing) {
      if (
        existing.media_type !== input.mediaType ||
        existing.width_px !== input.widthPx ||
        existing.height_px !== input.heightPx
      )
        throw new Rejected("Stored artwork metadata disagrees with its content digest.");
      return;
    }
    const stats = this.db
      .query<{ total: number; bytes: number }, [string]>(
        "SELECT count(*) AS total, coalesce(sum(length(bytes)), 0) AS bytes FROM assets WHERE project_id=?",
      )
      .get(projectId);
    if ((stats?.total ?? 0) >= MAX_PROJECT_ASSETS)
      throw new Rejected(`This book has reached the ${MAX_PROJECT_ASSETS}-artwork limit.`);
    if ((stats?.bytes ?? 0) + input.bytes.length > MAX_PROJECT_ARTWORK_BYTES)
      throw new Rejected(
        `This book has reached the ${Math.round(MAX_PROJECT_ARTWORK_BYTES / (1024 * 1024))} MiB artwork limit.`,
      );
    this.db.run(
      "INSERT INTO assets(project_id,content_hash,media_type,width_px,height_px,bytes,created_at) VALUES(?,?,?,?,?,?,?)",
      [
        projectId,
        input.contentHash,
        input.mediaType,
        input.widthPx,
        input.heightPx,
        input.bytes,
        createdAt,
      ],
    );
  }
  getAsset(projectId: string, contentHash: string): ArchivedAsset {
    const row = this.db
      .query<
        {
          content_hash: string;
          media_type: RasterMediaType;
          width_px: number;
          height_px: number;
          bytes: Uint8Array;
        },
        [string, string]
      >(
        "SELECT content_hash, media_type, width_px, height_px, bytes FROM assets WHERE project_id=? AND content_hash=?",
      )
      .get(projectId, contentHash);
    const found = requireValue(row, "Artwork asset not found in this book.");
    return archivedAsset.parse({
      contentHash: found.content_hash,
      mediaType: found.media_type,
      widthPx: found.width_px,
      heightPx: found.height_px,
      dataBase64: encodeBase64Bytes(found.bytes),
    });
  }
  listAssets(projectId: string): StoredAssetMeta[] {
    return this.db
      .query<
        {
          content_hash: string;
          media_type: RasterMediaType;
          width_px: number;
          height_px: number;
          byte_length: number;
        },
        [string]
      >(
        "SELECT content_hash, media_type, width_px, height_px, length(bytes) AS byte_length FROM assets WHERE project_id=? ORDER BY content_hash",
      )
      .all(projectId)
      .map((row) =>
        storedAssetMeta.parse({
          contentHash: row.content_hash,
          mediaType: row.media_type,
          widthPx: row.width_px,
          heightPx: row.height_px,
          byteLength: row.byte_length,
        }),
      );
  }
  pruneAssets(projectId: string, referencedHashes: ReadonlySet<string>) {
    if (!this.db.inTransaction) throw new Error("Pruning assets requires a transaction.");
    const stored = this.db
      .query<{ content_hash: string }, [string]>("SELECT content_hash FROM assets WHERE project_id=?")
      .all(projectId);
    for (const row of stored) {
      if (!referencedHashes.has(row.content_hash)) {
        this.db.run("DELETE FROM assets WHERE project_id=? AND content_hash=?", [
          projectId,
          row.content_hash,
        ]);
      }
    }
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
    const assets = this.listAssets(id);
    const sequence =
      this.db
        .query<{ sequence: number }, []>("SELECT coalesce(max(sequence),0) AS sequence FROM events")
        .get()?.sequence ?? 0;
    return { ...data, revisions, scenes, ...(assets.length > 0 ? { assets } : {}), sequence };
  }
  events(after: number): AppEvent[] {
    return this.db
      .query<AppEvent, [number]>(
        "SELECT sequence,projectId,kind,at FROM events WHERE sequence>? ORDER BY sequence LIMIT 256",
      )
      .all(after);
  }
  export(id: string): Archive {
    const data = this.get(id);
    const revisions = this.db
      .query<Row, [string]>("SELECT body FROM revisions WHERE project_id=? ORDER BY n")
      .all(id)
      .map((row) => scene.parse(JSON.parse(row.body)));
    const referenced = new Set<string>();
    for (const spread of data.spreads ?? []) {
      for (const item of spread.assets) referenced.add(item.source.contentHash);
    }
    const assets: ArchivedAsset[] = [];
    if (referenced.size > 0) {
      const rows = this.db
        .query<
          {
            content_hash: string;
            media_type: RasterMediaType;
            width_px: number;
            height_px: number;
            bytes: Uint8Array;
          },
          [string]
        >(
          "SELECT content_hash, media_type, width_px, height_px, bytes FROM assets WHERE project_id=? ORDER BY content_hash",
        )
        .all(id);
      for (const row of rows) {
        if (!referenced.has(row.content_hash)) continue;
        assets.push(
          archivedAsset.parse({
            contentHash: row.content_hash,
            mediaType: row.media_type,
            widthPx: row.width_px,
            heightPx: row.height_px,
            dataBase64: encodeBase64Bytes(row.bytes),
          }),
        );
      }
    }
    return {
      schema: "bookbind/1",
      book: data,
      revisions,
      ...(assets.length > 0 ? { assets } : {}),
    };
  }
  close() {
    this.db.close();
  }
}
