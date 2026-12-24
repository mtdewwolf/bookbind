import { decodeBase64Bytes } from "@bookbind/core/artwork";
import { bookCbz, cbzUnsupported, type RasterRgba } from "@bookbind/core/cbz";
import { Connection, call } from "@bookbind/core/client";
import { bookDocx } from "@bookbind/core/docx";
import { bookEpub, bookHtml } from "@bookbind/core/export";
import { bookPdf } from "@bookbind/core/pdf";
import {
  archive,
  type Bridge,
  type Catalog,
  type Command,
  type Notice,
  type Project,
  portableJSON,
  type Query,
  type Receipt,
  type Snapshot,
} from "@bookbind/core/protocol";
import { manuscriptFile } from "@bookbind/core/publishing";
import { browserSocket } from "./browser";

export type ExportFormat = "archive" | "markdown" | "html" | "epub" | "docx" | "pdf" | "cbz";

export interface CredentialStatus {
  encryptionAvailable: boolean;
  gemini: "keychain" | "env" | "none";
  hasStoredKey: boolean;
  remote: boolean;
}

interface DesktopBridge extends Bridge {
  remoteHost: string | null;
  onClose: (handle: () => Promise<boolean>) => () => void;
  save: (projectId: string, format: ExportFormat) => Promise<boolean>;
  credentials?: {
    status: () => Promise<CredentialStatus>;
    setGeminiKey: (key: string) => Promise<CredentialStatus>;
    clearGeminiKey: () => Promise<CredentialStatus>;
    openAuthUrl?: (url: string) => Promise<boolean>;
  };
}
declare global {
  interface Window {
    bookbind?: DesktopBridge;
  }
}

let activeSession: Session | null = null;
let browserAuthNotice: string | null = null;
export const bridge =
  window.bookbind ??
  new Connection(() =>
    browserSocket((message) => {
      browserAuthNotice = message;
      activeSession?.report(new Error(message));
    }),
  );
export function read<Q extends Query>(query: Q) {
  return call(bridge, query);
}

export type Dispatch = (cmd: Command) => Promise<Receipt>;
type State = {
  loading: boolean;
  online: boolean;
  projects: Project[];
  book: Snapshot | null;
  catalog: Catalog;
  catalogStatus: "loading" | "ready" | "error";
  progress: Record<string, string>;
  previews: Record<string, string>;
  error: string | null;
};
export class Session {
  private selected = localStorage.getItem("bookbind.book") ?? "";
  private listeners = new Set<() => void>();
  private state: State = {
    loading: true,
    online: true,
    projects: [],
    book: null,
    catalogStatus: "loading",
    catalog: { models: [], providers: [] },
    progress: {},
    previews: {},
    error: null,
  };
  private serial = 0;
  private catalogSerial = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private catalogPending = false;
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const handler of this.listeners) handler();
  }
  report = (error: unknown) =>
    this.set({
      error:
        error === null
          ? null
          : error instanceof Error
            ? error.message
            : "Bookbind could not finish that operation.",
    });
  private onUpdate = (n: Notice) => {
    if (n.type === "connection") {
      this.set({ online: n.online });
      if (n.online) {
        browserAuthNotice = null;
        this.load();
      }
    } else if (n.type === "progress") {
      if (n.projectId === this.selected) {
        this.set({
          progress: { ...this.state.progress, [n.runId]: n.stage },
          ...(n.preview !== undefined
            ? { previews: { ...this.state.previews, [n.runId]: n.preview } }
            : {}),
        });
      }
    } else {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.refresh().catch(this.report), 50);
    }
  };
  start() {
    bridge.listen(this.onUpdate);
    if (browserAuthNotice) this.report(new Error(browserAuthNotice));
    if (window.bookbind) this.load();
  }
  load() {
    const current = ++this.serial;
    this.refresh()
      .then(() => {
        if (current === this.serial) this.set({ online: true, loading: false, error: null });
      })
      .catch((error) => {
        if (current !== this.serial) return;
        this.set({ online: false, loading: false });
        this.report(error);
        setTimeout(() => {
          if (current === this.serial && !this.state.online) this.load();
        }, 1800);
      });
    this.models();
  }
  models(refresh = false) {
    if (this.catalogPending && !refresh) return;
    const seq = ++this.catalogSerial;
    this.catalogPending = true;
    this.set({ catalogStatus: "loading" });
    read({ method: "catalog", ...(refresh ? { refresh: true } : {}) })
      .then((catalog) => {
        if (seq === this.catalogSerial) this.set({ catalog, catalogStatus: "ready" });
      })
      .catch(() => {
        if (seq === this.catalogSerial) this.set({ catalogStatus: "error" });
      })
      .finally(() => {
        if (seq === this.catalogSerial) this.catalogPending = false;
      });
  }
  private refresh() {
    // A mutation finishes only after its own snapshot has reached subscribers.
    // A concurrent event must never let an acknowledged save expose older text.
    const updated = this.queue.then(() => this.pull());
    this.queue = updated.catch(() => {});
    return updated;
  }
  private async pull() {
    const selected = this.selected;
    const projects = await read({ method: "library" });
    if (selected !== this.selected) return;
    if (!projects.some((p) => p.id === this.selected)) this.selected = projects[0]?.id ?? "";
    const book = this.selected ? await read({ method: "snapshot", projectId: this.selected }) : null;
    if (book && book.project.id !== this.selected) return;
    const progress = { ...this.state.progress };
    const previews = { ...this.state.previews };
    for (const run of book?.runs ?? []) {
      if (run.status !== "running") {
        delete progress[run.id];
        delete previews[run.id];
      }
    }
    this.set({ projects, book, progress, previews, loading: false });
  }
  open = async (id: string) => {
    const previous = this.selected;
    this.selected = id;
    try {
      await this.refresh();
      if (this.selected === id) localStorage.setItem("bookbind.book", id);
    } catch (error) {
      if (this.selected === id) this.selected = previous;
      throw error;
    }
  };
  dispatch: Dispatch = async (command) => {
    this.report(null);
    try {
      const result = await read({ method: "dispatch", command });
      clearTimeout(this.timer);
      if (command.type === "project.create" || command.type === "project.import")
        await this.open(result.id);
      else await this.refresh();
      return result;
    } catch (error) {
      this.report(error);
      throw error;
    }
  };
  async restore(file: File) {
    if (file.size > 16 * 1024 * 1024) throw new Error("This archive exceeds 16 MB.");
    let value: unknown;
    try {
      value = JSON.parse(await file.text());
    } catch {
      throw new Error("This file is not a Bookbind archive.");
    }
    const input = archive.safeParse(value);
    if (!input.success) throw new Error("Invalid or unsupported Bookbind archive.");
    return this.dispatch({ type: "project.import", archive: input.data });
  }
  async save(format: ExportFormat) {
    if (!this.state.book) return false;
    if (window.bookbind) return window.bookbind.save(this.selected, format);
    let content: BlobPart;
    let type: string;
    let ext: string;
    if (format === "archive") {
      content = portableJSON(await read({ method: "export", projectId: this.selected }));
      type = "application/json";
      ext = "bookbind.json";
    } else if (format === "markdown") {
      content = manuscriptFile(this.state.book);
      type = "text/markdown; charset=utf-8";
      ext = "md";
    } else if (format === "html") {
      content = bookHtml(this.state.book);
      type = "text/html; charset=utf-8";
      ext = "html";
    } else if (format === "epub") {
      const epub = bookEpub(this.state.book);
      content = new Uint8Array(epub);
      type = "application/epub+zip";
      ext = "epub";
    } else if (format === "pdf") {
      content = new Uint8Array(bookPdf(this.state.book));
      type = "application/pdf";
      ext = "pdf";
    } else if (format === "cbz") {
      // Match the desktop path: refuse before the browser asks for a name.
      const reason = cbzUnsupported(this.state.book);
      if (reason) throw new Error(reason);
      const artworks = await loadBrowserArtworks(this.state.book);
      content = new Uint8Array(bookCbz(this.state.book, artworks.size > 0 ? { artworks } : undefined));
      type = "application/vnd.comicbook+zip";
      ext = "cbz";
    } else {
      const docx = bookDocx(this.state.book);
      content = new Uint8Array(docx);
      type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      ext = "docx";
    }
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement("a");
    link.download = `${this.state.book.project.title.replace(/[^\p{L}\p{N}_-]/gu, "_")}.${ext}`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  }
}
export const session = new Session();

async function loadBrowserArtworks(book: Snapshot): Promise<Map<string, RasterRgba>> {
  const referenced = new Map<string, string>();
  for (const spread of book.spreads ?? []) {
    const assetsById = new Map(spread.assets.map((asset) => [asset.id, asset]));
    for (const layer of spread.layers) {
      if (!layer.visible || !layer.assetId || layer.opacity <= 0) continue;
      const asset = assetsById.get(layer.assetId);
      if (asset && !referenced.has(asset.source.contentHash))
        referenced.set(asset.source.contentHash, asset.label);
    }
  }
  const artworks = new Map<string, RasterRgba>();
  if (referenced.size === 0) return artworks;
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") {
    throw new Error("Browser image decoding is unavailable for comic proof export.");
  }
  for (const [contentHash, label] of referenced) {
    const asset = await read({ method: "asset", projectId: book.project.id, contentHash });
    const raw = decodeBase64Bytes(asset.dataBase64);
    const blob = new Blob([new Uint8Array(raw)], { type: asset.mediaType });
    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(1, asset.widthPx, asset.heightPx));
    const width = Math.max(1, Math.round(asset.widthPx * scale));
    const height = Math.max(1, Math.round(asset.heightPx * scale));
    const bitmap = await createImageBitmap(blob, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "high",
    }).catch(() => {
      throw new Error(`Browser comic proof export could not decode “${label}”.`);
    });
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Browser canvas is unavailable for comic proof export.");
      // Keep the canvas transparent so straight RGBA alpha composites cleanly across layers.
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const rgba = new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
      artworks.set(contentHash, { width: canvas.width, height: canvas.height, rgba });
    } finally {
      bitmap.close();
    }
  }
  return artworks;
}
activeSession = session;
