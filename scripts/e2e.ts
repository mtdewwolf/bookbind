import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, chromium, type ElectronApplication, type Page } from "playwright";
import { serveStudio } from "../apps/server/src/http";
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

const selected = process.argv[2] ?? "all";
const model = process.argv[3] ?? "local:rules";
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
    "CODEX_HOME",
    "BOOKBIND_CODEX",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const app = await _electron.launch({
    executablePath: resolve(`release/Bookbind-linux-${process.arch}/bookbind`),
    env,
    chromiumSandbox: true,
    args: ["--disable-dev-shm-usage"],
    timeout: 30000,
  });
  const page = await app.firstWindow();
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
      methods: ["listen", "onClose", "remoteHost", "request", "save"],
    },
  );
}

async function desktopRun(home: string) {
  const mode = model === "local:rules" ? "desktop" : "live";
  const start = await launch(home);
  try {
    await journey(start.page, model, mode);
    await checkDesktop(start.app, start.page);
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
