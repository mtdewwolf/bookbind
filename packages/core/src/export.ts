import { z } from "zod";
import { diagnose, matchExceptions } from "./compiler";
import { currentCanon, id, type Manuscript, wordCount } from "./index";
import type { Scene, Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Publication preflight & export.
//
// Pure and deterministic: for a given snapshot every function below returns
// the same result. Nothing here reads the clock, the network or the file
// system, and nothing mutates its input. The EPUB builder writes a zero-
// dependency STORE (compression method 0) ZIP archive so the same snapshot
// always yields byte-identical output.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

export const preflightSeverity = z.enum(["error", "warning", "info"]);
export const preflightCheck = z.strictObject({
  id: z.string().min(1).max(80),
  severity: preflightSeverity,
  title: z.string().min(1).max(160),
  detail: z.string().min(1).max(400),
  sceneId: id.nullable(),
});
export const publicationPreflight = z.strictObject({
  ready: z.boolean(),
  wordCount: z.int().nonnegative(),
  sceneCount: z.int().nonnegative(),
  errorCount: z.int().nonnegative(),
  warningCount: z.int().nonnegative(),
  checks: z.array(preflightCheck),
});
export type PreflightCheck = z.infer<typeof preflightCheck>;
export type PublicationPreflight = z.infer<typeof publicationPreflight>;
export type PublishOptions = { author?: string; includeToc?: boolean; subtitle?: string };

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return value.slice(0, end);
}

export function preflightBook(book: Snapshot): PublicationPreflight {
  const checks: PreflightCheck[] = [];
  const canon = currentCanon(book.canon);
  const scenes = book.scenes;
  let words = 0;

  if (scenes.length === 0) {
    checks.push({
      id: "no-scenes",
      severity: "error",
      title: "No scenes",
      detail: "Add at least one scene before publishing.",
      sceneId: null,
    });
  }

  for (const scene of scenes) {
    words += wordCount(scene.doc.text);
    if (scene.doc.text.trim().length === 0) {
      checks.push({
        id: "empty-scene",
        severity: "warning",
        title: "Empty scene",
        detail: "This scene has no text.",
        sceneId: scene.sceneId,
      });
    }

    const findings = diagnose(scene.doc.text, canon);
    const activeExceptions = book.exceptions.filter((entry) => entry.baseId === scene.id);
    const matched = matchExceptions(scene.doc.text, scene.doc.text, activeExceptions, findings);
    for (const finding of findings) {
      if (matched.has(finding)) continue;
      checks.push({
        id: `continuity.${finding.key}.${finding.from}`,
        severity: finding.severity === "error" ? "error" : "warning",
        title: "Continuity conflict",
        detail: clip(finding.message, 400),
        sceneId: scene.sceneId,
      });
    }
  }

  for (const change of book.changes) {
    if (change.status !== "pending") continue;
    checks.push({
      id: `pending-change.${change.id}`,
      severity: "warning",
      title: "Pending changes",
      detail: "Review pending proposed changes before publishing.",
      sceneId: change.sceneId,
    });
  }

  const errorCount = checks.filter((check) => check.severity === "error").length;
  const warningCount = checks.filter((check) => check.severity === "warning").length;

  return publicationPreflight.parse({
    ready: errorCount === 0 && scenes.length > 0,
    wordCount: words,
    sceneCount: scenes.length,
    errorCount,
    warningCount,
    checks,
  });
}

// ---------------------------------------------------------------------------
// Shared HTML / XHTML rendering
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  // Strip XML 1.0-invalid C0 control characters (keep \t and \n) before entity escaping.
  let clean = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a) continue;
    clean += value[i];
  }
  return clean
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function thousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function sceneNumber(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function sceneFile(index: number): string {
  return `scene-${String(index + 1).padStart(3, "0")}`;
}

function sceneLabel(index: number, title: string): string {
  return `Scene ${sceneNumber(index)} — ${title}`;
}

function totalWords(book: Snapshot): number {
  let words = 0;
  for (const scene of book.scenes) words += wordCount(scene.doc.text);
  return words;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Renders a manuscript into paragraphs of escaped `<p>` elements with clean,
 *  properly nested `<strong>` / `<em>` spans. Paragraph breaks (blank lines)
 *  become `</p><p>`, single newlines become `<br />`. */
function renderSceneBody(doc: Manuscript): string {
  const text = doc.text;
  const length = text.length;
  if (length === 0) return "";

  const boldDelta = new Int32Array(length + 1);
  const italicDelta = new Int32Array(length + 1);
  for (const mark of doc.marks) {
    const from = Math.max(0, mark.from);
    const to = Math.min(length, mark.to);
    if (to <= from) continue;
    const delta = mark.type === "bold" ? boldDelta : italicDelta;
    delta[from] = (delta[from] ?? 0) + 1;
    delta[to] = (delta[to] ?? 0) - 1;
  }

  const boldOn = new Uint8Array(length);
  const italicOn = new Uint8Array(length);
  let bold = 0;
  let italic = 0;
  for (let index = 0; index < length; index++) {
    bold += boldDelta[index] ?? 0;
    italic += italicDelta[index] ?? 0;
    boldOn[index] = bold > 0 ? 1 : 0;
    italicOn[index] = italic > 0 ? 1 : 0;
  }

  let out = "";
  let paragraphOpen = false;
  let cursor = 0;
  while (cursor < length) {
    if (text[cursor] === "\n") {
      let end = cursor;
      while (end < length && text[end] === "\n") end++;
      if (end - cursor >= 2) {
        if (paragraphOpen) {
          out += "</p>";
          paragraphOpen = false;
        }
      } else {
        if (!paragraphOpen) {
          out += "<p>";
          paragraphOpen = true;
        }
        out += "<br />";
      }
      cursor = end;
      continue;
    }
    if (!paragraphOpen) {
      out += "<p>";
      paragraphOpen = true;
    }
    const boldHere = boldOn[cursor] === 1;
    const italicHere = italicOn[cursor] === 1;
    let end = cursor;
    while (
      end < length &&
      text[end] !== "\n" &&
      (boldOn[end] === 1) === boldHere &&
      (italicOn[end] === 1) === italicHere
    ) {
      end++;
    }
    if (
      end > cursor &&
      end < length &&
      isHighSurrogate(text.charCodeAt(end - 1)) &&
      isLowSurrogate(text.charCodeAt(end))
    ) {
      end++;
    }
    const segment = escapeHtml(text.slice(cursor, end));
    if (boldHere) out += "<strong>";
    if (italicHere) out += "<em>";
    out += segment;
    if (italicHere) out += "</em>";
    if (boldHere) out += "</strong>";
    cursor = end;
  }
  if (paragraphOpen) out += "</p>";
  return out;
}

// ---------------------------------------------------------------------------
// Self-contained printable HTML5 book
// ---------------------------------------------------------------------------

const BOOK_CSS = `:root {
  --ink: #2b2620;
  --paper: #fbf7ef;
  --muted: #6b6256;
}
* {
  box-sizing: border-box;
}
html {
  font-size: 18px;
}
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: Georgia, "Times New Roman", "Iowan Old Style", "Palatino Linotype", serif;
  line-height: 1.65;
}
.title-page,
.toc,
main {
  max-width: 38rem;
  margin: 0 auto;
  padding: 0 1.5rem;
}
.title-page {
  text-align: center;
  padding-top: 6rem;
  padding-bottom: 4rem;
}
.title-page h1 {
  font-size: 2.6rem;
  line-height: 1.15;
  margin: 0 0 1rem;
}
.title-page .subtitle {
  font-size: 1.35rem;
  font-style: italic;
  color: var(--muted);
  margin: 0 0 1.5rem;
}
.title-page .author {
  font-size: 1.15rem;
  margin: 0 0 2.5rem;
}
.title-page .meta {
  font-size: 0.9rem;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.toc h2,
.scene h2 {
  line-height: 1.2;
}
.toc ol {
  padding-left: 1.5rem;
}
.toc a {
  color: inherit;
  text-decoration: none;
}
.toc a:hover {
  text-decoration: underline;
}
.scene {
  margin-bottom: 3rem;
}
.scene h2 {
  margin: 2rem 0 1.5rem;
}
.scene p {
  margin: 0 0 1.25em;
  text-indent: 1.5em;
}
.scene p:first-of-type {
  text-indent: 0;
}
strong {
  font-weight: 700;
}
em {
  font-style: italic;
}
@media print {
  body {
    background: #fff;
    color: #000;
  }
  .title-page {
    page-break-after: always;
  }
  .scene {
    page-break-before: always;
  }
  a {
    color: inherit;
    text-decoration: none;
  }
}`;

export function bookHtml(book: Snapshot, options?: PublishOptions): string {
  const title = book.project.title;
  const includeToc = options?.includeToc !== false;
  const subtitle = options?.subtitle;
  const author = options?.author;
  const words = totalWords(book);

  const parts: string[] = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    BOOK_CSS,
    "</style>",
    "</head>",
    "<body>",
    '<header class="title-page">',
    `<h1 class="title">${escapeHtml(title)}</h1>`,
  ];
  if (subtitle) parts.push(`<p class="subtitle">${escapeHtml(subtitle)}</p>`);
  if (author) parts.push(`<p class="author">${escapeHtml(author)}</p>`);
  parts.push(`<p class="meta">${escapeHtml(book.project.format)} · ${thousands(words)} words</p>`);
  parts.push("</header>");

  if (includeToc) {
    parts.push('<nav class="toc" aria-label="Table of contents">');
    parts.push("<h2>Contents</h2>");
    parts.push("<ol>");
    for (const [index, scene] of book.scenes.entries()) {
      parts.push(
        `<li><a href="#${sceneFile(index)}">${escapeHtml(sceneLabel(index, scene.title))}</a></li>`,
      );
    }
    parts.push("</ol>");
    parts.push("</nav>");
  }

  parts.push("<main>");
  for (const [index, scene] of book.scenes.entries()) {
    parts.push(`<section id="${sceneFile(index)}" class="scene">`);
    parts.push(`<h2>${escapeHtml(sceneLabel(index, scene.title))}</h2>`);
    parts.push(renderSceneBody(scene.doc));
    parts.push("</section>");
  }
  parts.push("</main>");
  parts.push("</body>");
  parts.push("</html>");

  return `${parts.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// EPUB 3.0 binary builder
// ---------------------------------------------------------------------------

const EPUB_CSS = `body {
  font-family: Georgia, "Times New Roman", serif;
  line-height: 1.6;
  margin: 5%;
  color: #2b2620;
}
h1,
h2,
h3 {
  line-height: 1.2;
}
.title-page {
  text-align: center;
  margin-top: 20%;
}
.subtitle {
  font-style: italic;
  color: #6b6256;
}
.meta {
  color: #6b6256;
}
.scene {
  page-break-before: always;
}
strong {
  font-weight: 700;
}
em {
  font-style: italic;
}`;

const EPUB_CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function contentOpf(book: Snapshot, options: PublishOptions | undefined): string {
  const author = options?.author;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="en">',
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `<dc:identifier id="pub-id">urn:uuid:${book.project.id}</dc:identifier>`,
    `<dc:title>${escapeHtml(book.project.title)}</dc:title>`,
  ];
  if (author) lines.push(`<dc:creator>${escapeHtml(author)}</dc:creator>`);
  lines.push("<dc:language>en</dc:language>");
  lines.push(`<meta property="dcterms:modified">${isoDateTime(book.project.updatedAt)}</meta>`);
  lines.push("</metadata>");
  lines.push("<manifest>");
  lines.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');
  lines.push('<item id="styles" href="styles.css" media-type="text/css"/>');
  lines.push('<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>');
  for (const [index] of book.scenes.entries()) {
    const file = sceneFile(index);
    lines.push(`<item id="${file}" href="${file}.xhtml" media-type="application/xhtml+xml"/>`);
  }
  lines.push("</manifest>");
  lines.push("<spine>");
  lines.push('<itemref idref="title"/>');
  for (const [index] of book.scenes.entries()) {
    lines.push(`<itemref idref="${sceneFile(index)}"/>`);
  }
  lines.push("</spine>");
  lines.push("</package>");
  return lines.join("\n");
}

function navXhtml(book: Snapshot): string {
  const items = book.scenes
    .map(
      (scene, index) =>
        `<li><a href="${sceneFile(index)}.xhtml">${escapeHtml(sceneLabel(index, scene.title))}</a></li>`,
    )
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE html>",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">',
    "<head>",
    `<title>${escapeHtml(book.project.title)}</title>`,
    "</head>",
    "<body>",
    '<nav epub:type="toc" id="toc">',
    "<h1>Contents</h1>",
    "<ol>",
    items,
    "</ol>",
    "</nav>",
    "</body>",
    "</html>",
  ].join("\n");
}

function titleXhtml(book: Snapshot, options: PublishOptions | undefined, words: number): string {
  const subtitle = options?.subtitle;
  const author = options?.author;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE html>",
    '<html xmlns="http://www.w3.org/1999/xhtml" lang="en">',
    "<head>",
    `<title>${escapeHtml(book.project.title)}</title>`,
    '<link rel="stylesheet" href="styles.css" type="text/css"/>',
    "</head>",
    "<body>",
    '<section class="title-page">',
    `<h1>${escapeHtml(book.project.title)}</h1>`,
  ];
  if (subtitle) lines.push(`<p class="subtitle">${escapeHtml(subtitle)}</p>`);
  if (author) lines.push(`<p class="author">${escapeHtml(author)}</p>`);
  lines.push(`<p class="meta">${escapeHtml(book.project.format)} · ${thousands(words)} words</p>`);
  lines.push("</section>");
  lines.push("</body>");
  lines.push("</html>");
  return lines.join("\n");
}

function sceneXhtml(scene: Scene, index: number): string {
  const label = sceneLabel(index, scene.title);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE html>",
    '<html xmlns="http://www.w3.org/1999/xhtml" lang="en">',
    "<head>",
    `<title>${escapeHtml(label)}</title>`,
    '<link rel="stylesheet" href="styles.css" type="text/css"/>',
    "</head>",
    "<body>",
    '<section class="scene">',
    `<h2>${escapeHtml(label)}</h2>`,
    renderSceneBody(scene.doc),
    "</section>",
    "</body>",
    "</html>",
  ].join("\n");
}

function isoDateTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}Z`
  );
}

function dosDateTime(ms: number): { time: number; date: number } {
  const date = new Date(ms);
  const year = Math.max(1980, Math.min(2099, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const time =
    (date.getUTCHours() << 11) |
    (date.getUTCMinutes() << 5) |
    (Math.floor(date.getUTCSeconds() / 2) & 0x1f);
  const dosDate = ((year - 1980) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date: dosDate };
}

// ---------------------------------------------------------------------------
// Minimal deterministic ZIP (STORE / method 0) writer
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index++) {
    const byte = data[index] ?? 0;
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: ZipEntry[], dos: { time: number; date: number }): Uint8Array {
  const prepared = entries.map((entry) => {
    const name = new TextEncoder().encode(entry.name);
    const data = entry.data;
    return { name, data, crc: crc32(data), size: data.length };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.name.length + item.size;
    centralTotal += 46 + item.name.length;
  }
  const total = localTotal + centralTotal + 22;
  if (total > 0xffffffff) throw new Error("EPUB archive exceeds 4 GiB ZIP32 limit.");
  const buffer = new Uint8Array(total);
  const view = new DataView(buffer.buffer);
  let cursor = 0;
  const offsets: number[] = [];

  for (const item of prepared) {
    offsets.push(cursor);
    view.setUint32(cursor, 0x04034b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 0, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, dos.time, true);
    view.setUint16(cursor + 12, dos.date, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.size, true);
    view.setUint32(cursor + 22, item.size, true);
    view.setUint16(cursor + 26, item.name.length, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    buffer.set(item.name, cursor);
    cursor += item.name.length;
    buffer.set(item.data, cursor);
    cursor += item.size;
  }

  const centralOffset = cursor;
  for (const [index, item] of prepared.entries()) {
    view.setUint32(cursor, 0x02014b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, dos.time, true);
    view.setUint16(cursor + 14, dos.date, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.size, true);
    view.setUint32(cursor + 24, item.size, true);
    view.setUint16(cursor + 28, item.name.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, offsets[index] ?? 0, true);
    cursor += 46;
    buffer.set(item.name, cursor);
    cursor += item.name.length;
  }
  const centralSize = cursor - centralOffset;

  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralSize, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return buffer;
}

const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

export function bookEpub(book: Snapshot, options?: PublishOptions): Uint8Array {
  const words = totalWords(book);
  const dos = dosDateTime(book.project.updatedAt);

  const entries: ZipEntry[] = [
    { name: "mimetype", data: encode("application/epub+zip") },
    { name: "META-INF/container.xml", data: encode(EPUB_CONTAINER) },
    { name: "OEBPS/content.opf", data: encode(contentOpf(book, options)) },
    { name: "OEBPS/nav.xhtml", data: encode(navXhtml(book)) },
    { name: "OEBPS/styles.css", data: encode(EPUB_CSS) },
    { name: "OEBPS/title.xhtml", data: encode(titleXhtml(book, options, words)) },
  ];
  for (const [index, scene] of book.scenes.entries()) {
    entries.push({ name: `OEBPS/${sceneFile(index)}.xhtml`, data: encode(sceneXhtml(scene, index)) });
  }

  return buildZip(entries, dos);
}
