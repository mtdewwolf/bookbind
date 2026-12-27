import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { Page } from "playwright";

/** Spec-compliant 4x4 cobalt (#1c4b82) RGBA PNG for synthetic Storyboard artwork E2E. */
const syntheticArtworkPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGOQ8W76j4wZSBcAAPZxHoFnB4PnAAAAAElFTkSuQmCC",
  "base64",
);

export const title = "The House of Unsent Letters";
export const original =
  "Mira has amber eyes. A night courier with a bag full of letters that haven't been written yet. Maybe the city forgets a street every time she makes a delivery.";
const sceneName = "The last delivery";
const sceneText =
  "At half past two, the post office rang. Mira was already awake.\n\nShe slipped the letter from its blue envelope. Mira’s eyes were green. For once, she recognized the handwriting.\n\nIt was her own.";
const corrected = sceneText.replace("green", "amber");
export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
export const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export const dialog = (page: Page) => page.getByRole("dialog");
export const editor = (page: Page) => page.getByRole("textbox", { name: "Scene text" });
export async function shoot(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({
    path: resolve("test-results", `${name}.png`),
    animations: "disabled",
    fullPage: true,
  });
}
export function observe(page: Page) {
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("Renderer exception", error.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") {
      console.warn(msg.type(), msg.text().slice(0, 300));
      if (msg.type() === "error") errors.push(msg.text());
    }
  });
  return errors;
}
export async function create(page: Page) {
  await label(page, "Working title").fill(title);
  await page.getByRole("combobox", { name: "Book format", exact: true }).selectOption("Short story");
  await button(page, "Create book").click();
  await button(page, "Open library").waitFor();
  assert.equal(await button(page, "Open library").innerText(), title);
  await button(page, "New thread").click();
  await label(page, "Thread name").fill("The disappearing streets");
  await dialog(page).getByRole("button", { name: "Create thread" }).click();
  await dialog(page).waitFor({ state: "hidden" });
}
export async function model(page: Page, id: string) {
  const trigger = page.getByRole("combobox", { name: "Model", exact: true });
  await trigger.waitFor({ timeout: 30000 });
  // Wait until model discovery finishes before opening the picker.
  await page.waitForFunction(
    () => !document.querySelector(".conversation-model-select")?.textContent?.includes("Checking"),
    null,
    { timeout: 30000 },
  );
  await trigger.click();
  const search = page.getByLabel("Search models", { exact: true });
  await search.fill(id);
  const option = page.locator(`[role="option"][data-model-id="${id}"]`);
  await option.waitFor({ timeout: 30000 });
  await option.click();
  await page.waitForFunction(
    (expected) =>
      document.querySelector(".conversation-model-select")?.getAttribute("data-model-id") === expected,
    id,
    { timeout: 30000 },
  );
}
async function waitResult(page: Page, kind: "discovery" | "correction") {
  const ok =
    kind === "discovery"
      ? page.getByRole("article", { name: "Mira", exact: true })
      : button(page, "Review correction");
  const failure = page.locator('.conversation-run[data-status="failed"],.error-bar').first();
  await ok.or(failure).first().waitFor({ timeout: 132000 });
  if (await failure.isVisible()) throw Error((await failure.innerText()).slice(0, 260));
  await ok.waitFor();
}
export async function discover(page: Page, id: string) {
  await model(page, id);
  const input = label(page, "Story idea");
  await input.fill(original);
  // Wait for the asynchronous thread.model confirmation before pressing the shortcut.
  await page.locator('button:not([disabled]):has-text("Send idea")').waitFor();
  await input.press("Control+Enter");
  await waitResult(page, "discovery");
  const card = page.getByRole("article", { name: "Mira", exact: true });
  assert.match((await card.innerText()).toLowerCase(), /amber/);
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await card.getByText("Approved", { exact: true }).waitFor();
  await card.getByRole("button", { name: "Open in story bible", exact: true }).click();
  await page.locator("#page").getByText("Mira", { exact: true }).first().waitFor();
  await page.locator("#page").getByText(/amber/i).first().waitFor();
}

export async function writeScene(page: Page) {
  await button(page, "Add scene").click();
  await label(page, "Scene title").fill(sceneName);
  await dialog(page).getByRole("button", { name: "Create scene" }).click();
  await editor(page).click();
  const lines = sceneText.split("\n");
  for (const [i, line] of lines.entries()) {
    if (i) await page.keyboard.press("Enter");
    if (line) await page.keyboard.insertText(line);
  }
  await page.keyboard.press("Control+s");
  await page
    .locator(".save-state")
    .getByText("Saved", { exact: true })
    .or(page.locator(".save-state", { hasText: "Saved" }))
    .first()
    .waitFor();
  await page.locator(".manuscript-diagnostic").waitFor();
  assert.equal(await page.locator(".manuscript-diagnostic").innerText(), "green");
  await button(page, "1 continuity issue").click();
  await page
    .locator(".issue")
    .getByText(/canon eye color/)
    .waitFor();
  const action = await button(page, "Propose correction").boundingBox();
  assert(
    action && action.y + action.height + 8 <= (await page.evaluate(() => innerHeight)),
    "Continuity actions must fit the desktop window.",
  );
  assert.match(await page.locator(".issue blockquote").innerText(), /Mira’s eyes were green/);
}
async function propose(page: Page) {
  await button(page, "Propose correction").click();
  await waitResult(page, "correction");
  await button(page, "Review correction").click();
  await dialog(page).getByRole("heading", { name: "Review correction" }).waitFor();
  assert.equal(await dialog(page).locator("del").textContent(), "green");
  assert.equal(await dialog(page).locator("ins").textContent(), "amber");
}
export async function review(page: Page, name: string, reject: boolean) {
  if (reject) {
    await propose(page);
    await button(page, "Reject").click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.match(await editor(page).innerText(), /eyes were green/);
  }
  await propose(page);
  await shoot(page, `${name}-diff`);
  await button(page, "Accept change").click();
  await dialog(page).waitFor({ state: "hidden" });
  await editor(page)
    .getByText(/eyes were amber/)
    .waitFor();
  await page.locator(".manuscript-diagnostic").waitFor({ state: "detached" });
  await button(page, "Revision history").click();
  await button(page, "Save snapshot").click();
  await dialog(page)
    .getByText(/^Snapshot ·/)
    .first()
    .waitFor();
  assert.match(await dialog(page).innerText(), /Accepted edit/);
  const earlier = dialog(page)
    .getByRole("button", { name: /Autosave/ })
    .first();
  await earlier.click();
  await label(page, "Comparison").selectOption("sentences");
  await page.locator(".revision-copy ins").waitFor();
  assert.match(await page.locator(".revision-copy ins").innerText(), /green/);
  await shoot(page, `${name}-history`);
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "hidden" });
  await button(page, "Prose craft").click();
  await page
    .getByRole("region", { name: "Prose craft" })
    .getByText(/sentences/i)
    .waitFor();
  await shoot(page, `${name}-prose`);
  if (reject) {
    await button(page, "Review prose").click();
    await page
      .locator(".conversation-agent")
      .getByText(/Offline prose scan/i)
      .waitFor();
    await button(page, "Team").click();
    await label(page, "Story idea").fill("How do the disappearing streets affect the harbor clocks?");
    await button(page, "Run team (3)").click();
    const batch = page.locator(".conversation-delegation").first();
    await batch.getByText("Lead Editor team · 3 partners").waitFor();
    await batch.getByText("Completed", { exact: true }).first().waitFor();
    await batch.getByText("Lead Editor synthesis").waitFor();
    await shoot(page, `${name}-orchestration`);
    await batch.getByText(/Partners · 3\/3 done/).click();
    await batch.getByRole("button", { name: /Open Story architect branch/ }).click();
    await page.getByRole("button", { name: /Back to The disappearing streets/ }).click();
    await batch.getByText("Lead Editor team · 3 partners").waitFor();
  }
  await button(page, "Prose craft").click();
  await button(page, "Story map").click();
  const storyMap = page.getByRole("region", { name: "Story map" });
  await storyMap.getByText("Scene timeline").waitFor();
  await storyMap.getByText(sceneName).waitFor();
  if (reject) {
    await storyMap.getByText("delegated · Story architect").waitFor();
  }
  await storyMap.getByRole("button", { name: "Context brief", exact: true }).first().click();
  await storyMap
    .locator(".story-map-brief")
    .getByText(/Context brief:/)
    .waitFor();
  await storyMap.locator(".story-map-brief").getByText(/Mira/).waitFor();
  await shoot(page, `${name}-map`);
  await button(page, /^Storyboard/).click();
  const storyboard = page.getByRole("region", { name: "Storyboard" });
  await label(page, "Spread title").fill("Night courier opening");
  await button(page, "Create spread").click();
  await storyboard.getByText("Spread preflight passed").waitFor();
  await label(page, "Text").fill("Every envelope holds a street we lost.");
  await storyboard.getByText(/Lettering will not fit on spread 1/).waitFor();
  await button(page, "Add lettering").click();
  await storyboard.getByText("Linked scenes & lettering (1)").waitFor();
  await storyboard
    .locator(".storyboard-item-warn")
    .getByText(/Lettering will not fit on spread 1/)
    .waitFor();
  await button(page, "Export and backup").click();
  const comicExport = dialog(page).getByRole("button", { name: /Export comic proof/ });
  assert.equal(await comicExport.isDisabled(), true);
  await dialog(page)
    .getByText(/Lettering will not fit on spread 1/)
    .waitFor();
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "hidden" });
  await storyboard.getByRole("button", { name: "Remove", exact: true }).click();
  await storyboard.getByText("Linked scenes & lettering (0)").waitFor();
  await label(page, "Text").fill("Every envelope holds a street we lost.");
  await storyboard.locator(".storyboard-proof-warn").waitFor();
  await label(page, "Text").fill("Every envelope hides a street.");
  await storyboard.locator(".storyboard-proof-warn").waitFor({ state: "detached" });
  await button(page, "Add lettering").click();
  await storyboard.getByText("Linked scenes & lettering (1)").waitFor();
  assert.equal(await storyboard.locator(".storyboard-item-warn").count(), 0);
  await label(page, "Artwork file").setInputFiles({
    name: "harbor-dusk.png",
    mimeType: "image/png",
    buffer: syntheticArtworkPng,
  });
  await storyboard.getByText(/PNG · 4×4px/).waitFor();
  await button(page, "Attach artwork").click();
  await storyboard.getByText("Artwork & illustration layers (1)").waitFor();
  await storyboard.locator("svg image").first().waitFor();
  await storyboard.getByText("Spread preflight passed").waitFor();
  await shoot(page, `${name}-storyboard`);
  await storyboard.getByRole("button", { name: "Open", exact: true }).click();
  await editor(page).waitFor();
}
export async function confirmRestored(page: Page, id: string) {
  await editor(page)
    .getByText(/eyes were amber/)
    .waitFor();
  assert.equal(await button(page, "Open library").innerText(), title);
  assert.equal(await label(page, "Edit scene title").inputValue(), sceneName);
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(".conversation-model-select");
      return el?.getAttribute("data-model-id") === id && el.getAttribute("data-unavailable") === "false";
    },
    id,
    { timeout: 30000 },
  );
  assert.match(
    await page.locator(".conversation-thread-select option:checked").innerText(),
    /disappearing streets/,
  );
  assert.equal(
    await editor(page)
      .locator("p")
      .allTextContents()
      .then((p) => p.join("\n")),
    corrected,
  );
  await page
    .getByRole("article", { name: "Mira", exact: true })
    .getByText("Approved", { exact: true })
    .waitFor();
  await page.locator(".conversation-author").getByText(original, { exact: true }).first().waitFor();
  await button(page, "Revision history").click();
  await dialog(page)
    .getByText(/^Snapshot ·/)
    .first()
    .waitFor();
  assert.match(await dialog(page).innerText(), /Accepted edit/);
  await page.keyboard.press("Escape");
  await dialog(page).waitFor({ state: "hidden" });
  await button(page, /^Storyboard/).click();
  const storyboard = page.getByRole("region", { name: "Storyboard" });
  await storyboard.getByText("#1 Night courier opening").waitFor();
  await storyboard.getByText("Linked scenes & lettering (1)").waitFor();
  await storyboard.getByText("Artwork & illustration layers (1)").waitFor();
  await storyboard.locator("svg image").first().waitFor();
  await storyboard.getByRole("button", { name: "Open", exact: true }).click();
  await editor(page).waitFor();
}
export async function journey(page: Page, id: string, mode: string) {
  await label(page, "Working title").waitFor();
  await shoot(page, `${mode}-welcome`);
  await create(page);
  console.log(mode, "project, format and persistent thread created");
  await discover(page, id);
  await shoot(page, `${mode}-bible`);
  console.log(mode, "author-approved discovery", id);
  await writeScene(page);
  await shoot(page, `${mode}-continuity`);
  console.log(mode, "scene saved, evidence checked");
  await review(page, mode, id === "local:rules");
  console.log(mode, "diff reviewed and recoverable snapshot saved");
}
