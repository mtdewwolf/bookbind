import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { id } from "@bookbind/core";
import { bookCbz, cbzUnsupported, type RasterRgba } from "@bookbind/core/cbz";
import { getChannelSpec, parseReleaseChannel } from "@bookbind/core/channel";
import { bookDocx } from "@bookbind/core/docx";
import { bookEpub, bookHtml } from "@bookbind/core/export";
import { bookPdf } from "@bookbind/core/pdf";
import { decodePngRgba } from "@bookbind/core/png";
import {
  archive,
  archivedAsset,
  portableJSON,
  type Query,
  request,
  type Snapshot,
  snapshot,
} from "@bookbind/core/protocol";
import { manuscriptFile } from "@bookbind/core/publishing";
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import { Backend } from "./backend";
import {
  assetFile,
  CloseRequest,
  isStudio,
  isTrustedAuthUrl,
  remoteEndpoint,
  studio,
  windowBounds,
} from "./policy";
import { savePublication } from "./save";
import { CredentialStore } from "./secrets";

const channel = getChannelSpec(
  parseReleaseChannel(
    typeof __BOOKBIND_CHANNEL__ === "string" ? __BOOKBIND_CHANNEL__ : undefined,
    "stable",
  ),
);
app.setName(channel.productName);
if (process.platform === "win32") app.setAppUserModelId(channel.appId);
app.enableSandbox();
const channelHomeEnv = process.env[`BOOKBIND_${channel.id.toUpperCase()}_HOME`]?.trim();
const home = resolve(
  channelHomeEnv || process.env.BOOKBIND_HOME || join(app.getPath("appData"), channel.userDataDirName),
);
mkdirSync(home, { recursive: true, mode: 0o700 });
app.setPath("userData", home);
protocol.registerSchemesAsPrivileged([
  { scheme: "bookbind", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

async function serveApp(req: Request) {
  const asset = assetFile(req.url);
  if (!asset || req.method !== "GET") return new Response(null, { status: 403 });
  try {
    const body = await readFile(join(app.getAppPath(), "web", asset));
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": types[extname(asset)] ?? "application/octet-stream",
        "Content-Security-Policy": csp,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function main() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  protocol.handle("bookbind", serveApp);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  const remote = process.env.BOOKBIND_REMOTE;
  const bounds = windowBounds(screen.getPrimaryDisplay().workArea);
  const win = new BrowserWindow({
    title: channel.productName,
    ...bounds,
    show: false,
    backgroundColor: "#faf9f6",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(app.getAppPath(), "preload.cjs"),
      additionalArguments: remote
        ? [`--bookbind-remote-host=${new URL(remoteEndpoint(remote)).host}`]
        : [],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  session.defaultSession.on("will-download", (event) => event.preventDefault());
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    isStudio(contents.mainFrame.url);
  const root = app.isPackaged
    ? join(process.resourcesPath, "sidecar")
    : join(app.getAppPath(), "..", "sidecar");
  const runtime = app.isPackaged
    ? join(root, process.platform === "win32" ? "bun.exe" : "bun")
    : process.env.BOOKBIND_BUN || "bun";
  const credentials = new CredentialStore(home, safeStorage);
  const server = new Backend({
    root,
    runtime,
    home,
    loadGeminiKey: () => credentials.loadGeminiKey(),
    notify: (notice) => {
      if (!contents.isDestroyed() && isStudio(contents.getURL())) contents.send("studio:notice", notice);
    },
    failed: (message) => dialog.showErrorBox(channel.productName, message),
  });
  let credentialQueue: Promise<unknown> = Promise.resolve();
  const serializeCredentials = <T>(work: () => Promise<T>): Promise<T> => {
    const next = credentialQueue.then(work, work);
    credentialQueue = next.catch(() => {});
    return next;
  };
  ipcMain.handle("studio:credentials:status", async (event) => {
    if (!trusted(event)) throw new Error("Unauthorized frame.");
    return credentials.status({
      remote: Boolean(remote),
      envGeminiKey: process.env.BOOKBIND_GEMINI_KEY,
    });
  });
  ipcMain.handle("studio:credentials:setGemini", async (event, rawKey: unknown) => {
    if (!trusted(event)) throw new Error("Unauthorized frame.");
    if (remote) throw new Error("Credentials are managed on the remote library server.");
    return serializeCredentials(async () => {
      await credentials.saveGeminiKey(rawKey);
      await server.restart();
      return credentials.status({
        remote: false,
        envGeminiKey: process.env.BOOKBIND_GEMINI_KEY,
      });
    });
  });
  ipcMain.handle("studio:credentials:clearGemini", async (event) => {
    if (!trusted(event)) throw new Error("Unauthorized frame.");
    if (remote) throw new Error("Credentials are managed on the remote library server.");
    return serializeCredentials(async () => {
      await credentials.clearGeminiKey();
      await server.restart();
      return credentials.status({
        remote: false,
        envGeminiKey: process.env.BOOKBIND_GEMINI_KEY,
      });
    });
  });
  ipcMain.handle("studio:credentials:openAuthUrl", async (event, rawUrl: unknown) => {
    if (!trusted(event)) throw new Error("Unauthorized frame.");
    if (typeof rawUrl !== "string" || !isTrustedAuthUrl(rawUrl)) {
      throw new Error("Refused to open an untrusted sign-in URL.");
    }
    await shell.openExternal(rawUrl);
    return true;
  });
  ipcMain.handle("studio:request", async (event, input: unknown) => {
    if (!trusted(event)) throw new Error("Unauthorized frame.");
    const parsed = request.safeParse(input);
    if (!parsed.success) throw new Error("Invalid request. Check the size and format of your input.");
    return server.request(parsed.data);
  });
  ipcMain.handle("studio:save", async (event, projectId: unknown, format: unknown) => {
    if (
      !trusted(event) ||
      !id.safeParse(projectId).success ||
      (format !== "archive" &&
        format !== "markdown" &&
        format !== "html" &&
        format !== "epub" &&
        format !== "docx" &&
        format !== "pdf" &&
        format !== "cbz")
    )
      throw new Error("Invalid export.");
    const query: Query = {
      method: format === "archive" ? "export" : "snapshot",
      projectId: id.parse(projectId),
    };
    const result = await server.request({ requestId: crypto.randomUUID(), query });
    if (!result.ok) throw new Error(result.error);
    let content: string | Uint8Array;
    let ext: string;
    if (format === "archive") {
      content = portableJSON(archive.parse(result.result));
      ext = "bookbind.json";
    } else {
      const snap = snapshot.parse(result.result);
      if (format === "markdown") {
        content = manuscriptFile(snap);
        ext = "md";
      } else if (format === "html") {
        content = bookHtml(snap);
        ext = "html";
      } else if (format === "epub") {
        content = bookEpub(snap);
        ext = "epub";
      } else if (format === "docx") {
        content = bookDocx(snap);
        ext = "docx";
      } else if (format === "pdf") {
        content = bookPdf(snap);
        ext = "pdf";
      } else {
        // Refuse before the dialog so the author never picks a name for a file
        // that cannot honestly be drawn.
        const reason = cbzUnsupported(snap, { desktop: true });
        if (reason) throw new Error(reason);
        const artworks = await loadDesktopArtworks(server, snap);
        content = bookCbz(snap, artworks.size > 0 ? { artworks } : undefined);
        ext = "cbz";
      }
    }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `Bookbind.${ext}`,
      filters: [{ name: "Bookbind", extensions: [ext] }],
    });
    if (canceled || !filePath) return false;
    await savePublication(filePath, ext, content, {
      home,
      resources: process.resourcesPath,
      token: process.env.BOOKBIND_TOKEN_FILE,
    });
    return true;
  });
  const closing = new CloseRequest();
  let allowClose = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  win.on("close", (event) => {
    if (allowClose || !isStudio(contents.getURL()) || contents.isCrashed()) return;
    event.preventDefault();
    const nonce = closing.begin();
    if (!nonce) return;
    contents.send("studio:flush", nonce);
    timer = setTimeout(() => {
      if (!closing.complete(nonce)) return;
      const choice = dialog.showMessageBoxSync(win, {
        type: "warning",
        message: `${channel.productName} could not confirm your edits were saved.`,
        buttons: ["Keep writing", "Close without saving"],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice === 1) {
        allowClose = true;
        win.close();
      }
    }, 8000);
  });
  ipcMain.on("studio:flushed", (event, nonce: unknown, saved: unknown) => {
    if (!trusted(event) || typeof saved !== "boolean" || !closing.complete(nonce)) return;
    clearTimeout(timer);
    if (saved) {
      allowClose = true;
      win.close();
    }
  });
  app.once("will-quit", () => server.stop());
  win.once("ready-to-show", () => win.show());
  server.start();
  await win.loadURL(studio);
}

async function loadDesktopArtworks(server: Backend, snap: Snapshot): Promise<Map<string, RasterRgba>> {
  const referenced = new Map<string, string>();
  for (const spread of snap.spreads ?? []) {
    const assetsById = new Map(spread.assets.map((asset) => [asset.id, asset]));
    for (const layer of spread.layers) {
      if (!layer.visible || !layer.assetId || layer.opacity <= 0) continue;
      const asset = assetsById.get(layer.assetId);
      if (asset && !referenced.has(asset.source.contentHash))
        referenced.set(asset.source.contentHash, asset.label);
    }
  }
  const artworks = new Map<string, RasterRgba>();
  const inflate = (data: Uint8Array, maxOutputLength: number) =>
    new Uint8Array(inflateSync(data, { maxOutputLength }));
  for (const [contentHash, label] of referenced) {
    const reply = await server.request({
      requestId: crypto.randomUUID(),
      query: { method: "asset", projectId: snap.project.id, contentHash },
    });
    if (!reply.ok) throw new Error(`Could not load artwork “${label}” for comic proof export.`);
    const parsed = archivedAsset.safeParse(reply.result);
    if (!parsed.success) throw new Error(`Stored artwork “${label}” has invalid metadata.`);
    const raw = Buffer.from(parsed.data.dataBase64, "base64");
    const maxDim = 640;
    // Decode PNGs directly in pure TS for exact platform-independent straight RGBA.
    let decoded: RasterRgba | null =
      parsed.data.mediaType === "image/png" ? decodePngRgba(new Uint8Array(raw), inflate, maxDim) : null;
    if (!decoded) {
      // Fall back to Electron's documented PNG conversion (never platform-dependent toBitmap()).
      const image = nativeImage.createFromBuffer(raw);
      if (image.isEmpty()) {
        throw new Error(
          `Desktop comic proof export could not decode “${label}” (${parsed.data.mediaType}). Convert it to PNG or JPEG and reattach.`,
        );
      }
      const { width, height } = image.getSize();
      const scaled =
        width > maxDim || height > maxDim
          ? image.resize(width >= height ? { width: maxDim } : { height: maxDim })
          : image;
      decoded = decodePngRgba(new Uint8Array(scaled.toPNG()), inflate, maxDim);
    }
    if (!decoded) {
      throw new Error(
        `Desktop comic proof export could not decode “${label}”. Re-save as a standard PNG or JPEG.`,
      );
    }
    artworks.set(contentHash, decoded);
  }
  return artworks;
}

app.on("window-all-closed", () => app.quit());
if (!app.requestSingleInstanceLock()) app.quit();
else
  main().catch((error) => {
    dialog.showErrorBox(
      `${channel.productName} could not start`,
      error instanceof Error ? error.message : `Check your ${channel.productName} installation.`,
    );
    app.exit(1);
  });
