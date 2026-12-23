import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { _electron, chromium, type ElectronApplication, type Page } from "playwright";
import { serveStudio } from "../apps/server/src/http";
import { version } from "../package.json";
import { decodePngRgba } from "../packages/core/src/png";
import {
  button,
  confirmRestored,
  dialog,
  editor,
  journey,
  label,
  observe,
  shoot,
} from "../tests/journey";
import { isPackagePlatform, packageLayout } from "./package-layout";

const selected = process.argv[2] ?? "all";
const model = process.argv[3] ?? "local:rules";

/** Verifies the CBZ spread page contains the uploaded cobalt (#1c4b82) artwork pixels. */
function assertCbzHasArtworkPixels(cbzBytes: Buffer) {
  const spreadMarker = Buffer.from("001-spread-01.png");
  const entryPos = cbzBytes.indexOf(spreadMarker);
  assert(entryPos > 0, "CBZ must include 001-spread-01.png");
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngStart = cbzBytes.indexOf(pngSig, entryPos);
  const iendPos = cbzBytes.indexOf(Buffer.from("IEND"), pngStart);
  assert(pngStart > entryPos && iendPos > pngStart, "spread entry must contain a valid PNG");
  const decoded = decodePngRgba(
    new Uint8Array(cbzBytes.subarray(pngStart, iendPos + 8)),
    (z, maxOutputLength) => new Uint8Array(inflateSync(z, { maxOutputLength })),
  );
  assert(decoded, "CBZ spread PNG must decode cleanly");
  let foundCobalt = false;
  for (let i = 0; i < decoded.rgba.length; i += 4) {
    if (decoded.rgba[i] === 0x1c && decoded.rgba[i + 1] === 0x4b && decoded.rgba[i + 2] === 0x82) {
      foundCobalt = true;
      break;
    }
  }
  assert(foundCobalt, "CBZ spread page must render the attached cobalt artwork inside the panel");
}
const browserRun = async (home: string) => {
  const server = serveStudio({
    path: join(home, "web.sqlite"),
    browser: true,
    assets: resolve("apps/web/dist"),
    token: randomBytes(32).toString("base64url"),
  });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = observe(page);
  try {
    await page.goto(server.loginUrl);
    await journey(page, "local:rules", "web");
    await page.reload();
    await confirmRestored(page, "local:rules");
    await button(page, "Dark theme").click();
    await shoot(page, "web-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot(page, "web-mobile");
    await button(page, "Thread").click();
    await label(page, "Story idea").fill("A spare note that stays put.");
    await button(page, "Manuscript").click();
    await editor(page).waitFor();
    await button(page, "Thread").click();
    assert.equal(await label(page, "Story idea").inputValue(), "A spare note that stays put.");
    const chat = await page.locator(".conversation-pane").boundingBox();
    assert(chat && chat.width >= 388, "Mobile conversation must fill the viewport.");
    await shoot(page, "web-mobile-thread");
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    await page.setViewportSize({ width: 1366, height: 930 });
    await button(page, "Light theme").click();
    await button(page, "Export and backup").click();
    await dialog(page).getByText("Ready to publish").waitFor();
    const epubPending = page.waitForEvent("download");
    await button(page, /Export EPUB 3/).click();
    const epubFile = await (await epubPending).path();
    const epubBytes = await readFile(epubFile);
    assert.equal(epubBytes[0], 0x50);
    assert.equal(epubBytes[1], 0x4b);
    assert(epubBytes.toString("latin1").includes("application/epub+zip"));
    await dialog(page).waitFor({ state: "hidden" });
    await button(page, "Export and backup").click();
    const docxPending = page.waitForEvent("download");
    await button(page, /Export Word document/).click();
    const docxFile = await (await docxPending).path();
    const docxBytes = await readFile(docxFile);
    assert.equal(docxBytes[0], 0x50);
    assert.equal(docxBytes[1], 0x4b);
    assert(docxBytes.toString("latin1").includes("word/document.xml"));
    await dialog(page).waitFor({ state: "hidden" });
    await button(page, "Export and backup").click();
    const pdfPending = page.waitForEvent("download");
    await button(page, /Export print PDF/).click();
    const pdfBytes = await readFile(await (await pdfPending).path());
    assert.equal(pdfBytes.subarray(0, 8).toString("latin1"), "%PDF-1.4");
    await dialog(page).waitFor({ state: "hidden" });
    await button(page, "Export and backup").click();
    const cbzPending = page.waitForEvent("download");
    await button(page, /Export comic proof/).click();
    const cbzBytes = await readFile(await (await cbzPending).path());
    assert.equal(cbzBytes.readUInt32LE(0), 0x04034b50);
    assert(cbzBytes.toString("latin1").includes("ComicInfo.xml"));
    assertCbzHasArtworkPixels(cbzBytes);
    await dialog(page).waitFor({ state: "hidden" });
    await button(page, "Export and backup").click();
    const pending = page.waitForEvent("download");
    await button(page, /Back up this book/).click();
    const file = await (await pending).path();
    await dialog(page).waitFor({ state: "hidden" });
    await button(page, "Open library").click();
    await label(page, "Project archive").setInputFiles(file);
    await dialog(page).waitFor({ state: "hidden" });
    await editor(page)
      .getByText(/eyes were amber/)
      .waitFor();
    assert.match(await button(page, "Open library").innerText(), /restored/i);
    assert.equal(await label(page, "Story idea").inputValue(), "A spare note that stays put.");
    await button(page, "Book settings").click();
    await label(page, "Working title").fill("Closing Time");
    await page.getByRole("textbox", { name: "Voice preferences" }).fill("Dry humor, short lines.");
    await button(page, "Save preferences").click();
    await dialog(page).waitFor({ state: "hidden" });
    await page.reload();
    await editor(page).waitFor();
    assert.equal(await button(page, "Open library").innerText(), "Closing Time");
    await button(page, "Book settings").click();
    assert.equal(
      await page.getByRole("textbox", { name: "Voice preferences" }).inputValue(),
      "Dry humor, short lines.",
    );
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
    console.log("Chromium passed including reload, responsive layout, backup download and import");
  } catch (error) {
    await failure(page, "web");
    throw error;
  } finally {
    await browser.close();
    server.close();
  }
};

async function failure(page: Page, mode: string) {
  if (page.isClosed()) return;
  console.error((await page.locator("body").innerText()).slice(-1100));
  await shoot(page, `${mode}-failure`).catch(() => {});
}

async function launch(home: string) {
  const env: Record<string, string> = { BOOKBIND_HOME: home };
  for (const key of [
    "PATH",
    "HOME",
    "LANG",
    "DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TMPDIR",
    "TEMP",
    "CODEX_HOME",
    "BOOKBIND_CODEX",
    "BOOKBIND_OPENCODE",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  if (!isPackagePlatform(process.platform))
    throw new Error(`Unsupported E2E platform: ${process.platform}`);
  const layout = packageLayout(process.platform, process.arch, version);
  const executablePath = process.env.BOOKBIND_EXECUTABLE
    ? resolve(process.env.BOOKBIND_EXECUTABLE)
    : resolve(layout.executablePath);
  const app = await _electron.launch({
    executablePath,
    env,
    chromiumSandbox: true,
    args: process.platform === "linux" ? ["--disable-dev-shm-usage"] : [],
    timeout: 30000,
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = observe(page);
  return { app, page, errors };
}

async function checkDesktop(app: ElectronApplication, page: Page) {
  const state = await app.evaluate(({ app, BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents as
      | { getLastWebPreferences: () => import("electron").WebPreferences; getURL: () => string }
      | undefined;
    return {
      packaged: app.isPackaged,
      preferences: contents?.getLastWebPreferences(),
      url: contents?.getURL(),
    };
  });
  assert(state.packaged);
  assert(state.url?.startsWith("bookbind://studio/"));
  assert.equal(state.preferences?.sandbox, true);
  assert.equal(state.preferences?.nodeIntegration, false);
  assert.equal(state.preferences?.contextIsolation, true);
  assert.equal(state.preferences?.webSecurity, true);
  assert.deepEqual(
    await page.evaluate(() => ({
      node: typeof globalThis.process,
      require: typeof globalThis.require,
      methods: Object.keys(window.bookbind ?? {}).sort(),
    })),
    {
      node: "undefined",
      require: "undefined",
      methods: ["credentials", "listen", "onClose", "remoteHost", "request", "save"],
    },
  );
  const credStatus = await page.evaluate(async () => {
    const creds = window.bookbind?.credentials;
    if (!creds) throw new Error("Missing desktop credential bridge.");
    return creds.status();
  });
  assert.equal(typeof credStatus.encryptionAvailable, "boolean");
  assert.equal(typeof credStatus.hasStoredKey, "boolean");
  assert.equal(credStatus.remote, false);
  assert.ok(["keychain", "env", "none"].includes(credStatus.gemini));
  assert.equal("geminiKey" in credStatus, false);
}

/**
 * Drives the real native save: renderer, preload, main process, server query,
 * publisher and atomic writer all run as shipped. Only the OS file dialog is
 * replaced, because no desktop session is available to click it.
 */
async function nativeSave(app: ElectronApplication, page: Page, home: string) {
  const out = await mkdtemp(join(tmpdir(), "bookbind-exports-"));
  try {
    const pick = (file: string) =>
      app.evaluate(({ dialog }, filePath: string) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, file);
    const save = (format: string, projectId: string) =>
      page.evaluate(
        ([id, kind]) => {
          const bridge = window.bookbind;
          if (!bridge) throw new Error("The desktop bridge is missing.");
          return bridge.save(id, kind as Parameters<typeof bridge.save>[1]).then(
            () => "saved",
            (error: Error) => error.message,
          );
        },
        [projectId, format] as const,
      );
    const projectId = await page.evaluate(async () => {
      const bridge = window.bookbind;
      if (!bridge) return null;
      const reply = await bridge.request({
        requestId: crypto.randomUUID(),
        query: { method: "library" },
      });
      return reply.ok ? (reply.result as { id: string }[])[0]?.id : null;
    });
    assert(projectId, "the restored book must be listed in the library");

    await pick(join(out, "Bookbind.pdf"));
    assert.equal(await save("pdf", projectId), "saved");
    const pdf = await readFile(join(out, "Bookbind.pdf"));
    assert.equal(pdf.subarray(0, 8).toString("latin1"), "%PDF-1.4");
    await pick(join(out, "Bookbind.cbz"));
    assert.equal(await save("cbz", projectId), "saved");
    const cbz = await readFile(join(out, "Bookbind.cbz"));
    assert.equal(cbz.readUInt32LE(0), 0x04034b50);
    assert(cbz.toString("latin1").includes("ComicInfo.xml"));
    assertCbzHasArtworkPixels(cbz);

    // Published files are private (0600 on POSIX) and leave no temporary file behind.
    assert.deepEqual((await readdir(out)).sort(), ["Bookbind.cbz", "Bookbind.pdf"]);
    if (process.platform !== "win32") {
      for (const name of await readdir(out))
        assert.equal((await stat(join(out, name))).mode & 0o777, 0o600, `${name} is 0600`);
    }

    // The renderer cannot aim a save at Bookbind's private files or invent a format.
    await pick(join(home, "Bookbind.pdf"));
    assert.match(await save("pdf", projectId), /outside Bookbind's private files/);
    await assert.rejects(access(join(home, "Bookbind.pdf")));
    assert.match(await save("exe", projectId), /Invalid export/);
    console.log("Native PDF and CBZ saves, private file modes and protected paths passed");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function desktopRun(home: string) {
  const mode = model === "local:rules" ? "desktop" : "live";
  const start = await launch(home);
  try {
    await journey(start.page, model, mode);
    await checkDesktop(start.app, start.page);
    await nativeSave(start.app, start.page, home);
    assert.deepEqual(start.errors, []);
    // Close in the debounce window. Only the IPC flush can make this draft durable.
    await label(start.page, "Story idea").fill("The tower only appears at ebb tide.");
  } catch (error) {
    await failure(start.page, mode);
    throw error;
  } finally {
    await start.app.close();
  }
  const reopened = await launch(home);
  try {
    await confirmRestored(reopened.page, model);
    assert.equal(
      await label(reopened.page, "Story idea").inputValue(),
      "The tower only appears at ebb tide.",
    );
    await shoot(reopened.page, `${mode}-restored`);
    assert.deepEqual(reopened.errors, []);
    console.log("Packaged Electron restart, security preferences and persisted state passed");
  } catch (error) {
    await failure(reopened.page, "restart");
    throw error;
  } finally {
    await reopened.app.close();
  }
}

const home = await mkdtemp(join(tmpdir(), "bookbind-journey-"));
try {
  assert(["browser", "desktop", "all"].includes(selected));
  if (selected !== "desktop") await browserRun(home);
  if (selected !== "browser") await desktopRun(home);
} finally {
  await rm(home, { recursive: true, force: true });
}
