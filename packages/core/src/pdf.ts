import { type Manuscript, wordCount } from "./index";
import type { Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Print-ready PDF 1.4 book publisher.
//
// Pure and deterministic: for a given snapshot and options every call below
// returns byte-identical output. Nothing reads the clock, the network or the
// file system, and nothing mutates its input. The file is assembled from exact
// byte chunks (ASCII parts encoded with TextEncoder, WinAnsi parts emitted as
// single bytes), so every xref offset and stream /Length is exact even when
// the text contains non-ASCII bytes.
//
// Text safety: manuscript text is converted to WinAnsi bytes code point by
// code point (never splitting surrogate pairs), unsupported code points
// become "?", and `(`, `)`, `\` plus control bytes are escaped inside PDF
// literal strings, so untrusted prose can never break PDF syntax.
// ---------------------------------------------------------------------------

export type PdfOptions = {
  author?: string;
  subtitle?: string;
  trim?: "trade-6x9" | "letter"; // default "trade-6x9" (432 x 648 pt); "letter" = 612 x 792 pt
};

// ---------------------------------------------------------------------------
// WinAnsi encoding and PDF literal string escaping
// ---------------------------------------------------------------------------

/** Unicode code points that WinAnsiEncoding maps outside Latin-1. */
const WINANSI_MAP: Record<number, number> = {
  338: 0x8c,
  339: 0x9c,
  352: 0x8a,
  353: 0x9a,
  376: 0x9f,
  381: 0x8e,
  382: 0x9e,
  402: 0x83,
  710: 0x88,
  732: 0x98,
  8211: 0x96,
  8212: 0x97,
  8216: 0x91,
  8217: 0x92,
  8218: 0x82,
  8220: 0x93,
  8221: 0x94,
  8222: 0x84,
  8224: 0x86,
  8225: 0x87,
  8226: 0x95,
  8230: 0x85,
  8240: 0x89,
  8249: 0x8b,
  8250: 0x9b,
  8364: 0x80,
  8482: 0x99,
};

/** Converts text to a WinAnsi byte string: every char of the result is the
 *  exact byte PDF will render. C0/C1 controls are stripped (tabs render as a
 *  single space), Latin-1 and mapped code points keep their single-byte code,
 *  and anything else — astral emoji, CJK, … — becomes "?" without ever
 *  splitting a surrogate pair. */
function winAnsi(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x09) {
      out += " ";
      continue;
    }
    if (code === 0x0a) {
      out += "\n";
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    if (code <= 0x7e || (code >= 0xa0 && code <= 0xff)) {
      out += ch;
      continue;
    }
    const mapped = WINANSI_MAP[code];
    out += mapped === undefined ? "?" : String.fromCharCode(mapped);
  }
  return out;
}

/** Escapes a WinAnsi byte string for a PDF literal `(...)` so no manuscript
 *  text can ever inject PDF operators: parens and backslashes are
 *  backslash-escaped and remaining control bytes become `\ooo` octal. */
function escapeLiteral(bytes: string): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const code = bytes.charCodeAt(i);
    if (code === 0x28) {
      out += "\\(";
      continue;
    }
    if (code === 0x29) {
      out += "\\)";
      continue;
    }
    if (code === 0x5c) {
      out += "\\\\";
      continue;
    }
    if (code === 0x0a) {
      out += "\\n";
      continue;
    }
    if (code === 0x09) {
      out += "\\t";
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      out += `\\${code.toString(8).padStart(3, "0")}`;
      continue;
    }
    out += bytes[i];
  }
  return out;
}

function pdfString(value: string): string {
  return `(${escapeLiteral(winAnsi(value))})`;
}

/** PDF `D:YYYYMMDDHHmmSSZ` from a timestamp, clamped to 1980-2099. */
function pdfDate(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "D:19800101000000Z";
  const year = Math.min(2099, Math.max(1980, date.getUTCFullYear()));
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `D:${year}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

// ---------------------------------------------------------------------------
// Byte-exact PDF source encoding
// ---------------------------------------------------------------------------

const utf8 = new TextEncoder();

/** Encodes PDF source. ASCII-only text goes through TextEncoder (one byte per
 *  character, so lengths are always exact). Otherwise every character is a raw
 *  WinAnsi byte by construction; each is emitted as the single byte itself
 *  (never as UTF-8) so offsets stay exact with non-ASCII content. */
function pdfBytes(text: string): Uint8Array {
  let ascii = true;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      ascii = false;
      break;
    }
  }
  if (ascii) return utf8.encode(text);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[i] = code > 0xff ? 0x3f : code;
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Typography: widths, wrapping, text operators
// ---------------------------------------------------------------------------

type FontKey = "F1" | "F2" | "F3" | "F4" | "F5";

interface Glyph {
  byte: number;
  font: FontKey;
}

function parseWidths(spec: string): number[] {
  return spec
    .trim()
    .split(/\s+/)
    .map((value) => Number(value));
}

/** Adobe-metric character widths (units per 1000) for the standard fonts. */
const FONT_WIDTHS: Record<FontKey, number[]> = {
  F1: parseWidths(`250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278
    500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921
    722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611
    333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444
    480 200 480 541`),
  F2: parseWidths(`250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278
    500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930
    722 667 722 722 667 611 778 778 389 389 722 611 944 722 778 611 778 722 556 667 722 722 1000 722 722 667
    333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 500 444 389 333 556 500 722 500 500 444
    394 220 394 520`),
  F3: parseWidths(`250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278
    500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920
    611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556
    333 278 333 500 500 333 500 500 444 500 444 278 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444
    480 220 480 520`),
  F4: parseWidths(`250 389 555 500 500 833 778 278 333 333 500 570 250 333 250 278
    500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832
    667 667 667 722 667 667 722 778 389 389 722 611 944 722 722 611 722 667 556 667 722 667 944 667 667 611
    333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 500 444 389 333 556 500 722 500 500 444
    394 220 394 520`),
  F5: parseWidths(`278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278
    556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975
    722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611
    333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500
    389 280 389 584`),
};

/** Widths for WinAnsi bytes outside ASCII; everything unmapped falls back
 *  to 556 units, a reasonable "average" glyph. */
const SPECIAL_WIDTHS: Record<number, number> = {
  133: 1000,
  145: 333,
  146: 333,
  147: 444,
  148: 444,
  149: 350,
  150: 500,
  151: 1000,
  160: 250,
};

function charWidth(font: FontKey, byte: number, size: number): number {
  const table = FONT_WIDTHS[font];
  const units =
    byte >= 0x20 && byte <= 0x7e ? (table[byte - 0x20] ?? 556) : (SPECIAL_WIDTHS[byte] ?? 556);
  return (units / 1000) * size;
}

function measure(text: string, font: FontKey, size: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) width += charWidth(font, text.charCodeAt(i), size);
  return width;
}

/** Cuts a single-line string to fit `max`, ending with a WinAnsi ellipsis. */
function truncateFit(text: string, font: FontKey, size: number, max: number): string {
  if (measure(text, font, size) <= max) return text;
  const marker = "\u0085";
  const markerWidth = charWidth(font, 0x85, size);
  let width = 0;
  let fit = "";
  for (const ch of text) {
    const w = charWidth(font, ch.charCodeAt(0), size);
    if (width + w + markerWidth > max) break;
    fit += ch;
    width += w;
  }
  return fit + marker;
}

function textGlyphs(text: string, font: FontKey): Glyph[] {
  const glyphs: Glyph[] = [];
  for (let i = 0; i < text.length; i++) glyphs.push({ byte: text.charCodeAt(i), font });
  return glyphs;
}

/** Greedy word wrap over styled glyphs. Breaks only at spaces (a word longer
 *  than the line hard-breaks at the margin) and never returns a line wider
 *  than `max` unless a single glyph alone exceeds it. */
function wrapGlyphs(glyphs: Glyph[], max: number, size: number): Glyph[][] {
  const lines: Glyph[][] = [];
  let line: Glyph[] = [];
  let width = 0;
  let spaceAt = -1;
  for (const glyph of glyphs) {
    const w = charWidth(glyph.font, glyph.byte, size);
    if (glyph.byte === 0x20) {
      if (line.length === 0) continue;
      line.push(glyph);
      width += w;
      spaceAt = line.length - 1;
      continue;
    }
    if (width + w > max && line.length > 0) {
      const carry = spaceAt >= 0 ? line.slice(spaceAt + 1) : line;
      lines.push(spaceAt >= 0 ? line.slice(0, spaceAt) : []);
      let start = 0;
      while (start < carry.length && carry[start]?.byte === 0x20) start++;
      line = carry.slice(start);
      spaceAt = -1;
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i]?.byte === 0x20) {
          spaceAt = i;
          break;
        }
      }
      width = 0;
      for (const g of line) width += charWidth(g.font, g.byte, size);
    }
    line.push(glyph);
    width += w;
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

function num(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** One `BT ... ET` block placing a run of styled glyphs on one baseline. */
function glyphOp(glyphs: Glyph[], x: number, y: number, size: number): string {
  if (glyphs.length === 0) return "";
  const runs: Array<{ font: FontKey; text: string }> = [];
  for (const glyph of glyphs) {
    const last = runs[runs.length - 1];
    const ch = String.fromCharCode(glyph.byte);
    if (last && last.font === glyph.font) last.text += ch;
    else runs.push({ font: glyph.font, text: ch });
  }
  const first = runs[0];
  if (!first) return "";
  let ops = `BT\n/${first.font} ${size} Tf\n1 0 0 1 ${num(x)} ${num(y)} Tm\n`;
  for (const [index, run] of runs.entries()) {
    if (index > 0) ops += `/${run.font} ${size} Tf\n`;
    ops += `(${escapeLiteral(run.text)}) Tj\n`;
  }
  return `${ops}ET\n`;
}

function centeredOp(glyphs: Glyph[], size: number, y: number, w: number): string {
  if (glyphs.length === 0) return "";
  let width = 0;
  for (const glyph of glyphs) width += charWidth(glyph.font, glyph.byte, size);
  return glyphOp(glyphs, (w - width) / 2, y, size);
}

// ---------------------------------------------------------------------------
// Manuscript runs: paragraphs, hard breaks, bold/italic styles
// ---------------------------------------------------------------------------

interface Piece {
  text: string;
  font: FontKey;
}

interface Segment {
  pieces: Piece[];
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function styleFont(bold: boolean, italic: boolean): FontKey {
  return bold && italic ? "F4" : bold ? "F2" : italic ? "F3" : "F1";
}

/** Splits a manuscript into paragraphs (blank-line separated) and segments
 *  (single-newline hard breaks), with atomic styled runs that never split a
 *  surrogate pair — the same run discipline as the DOCX publisher. */
function sceneSegments(doc: Manuscript): Segment[][] {
  const text = doc.text;
  const length = text.length;
  if (length === 0) return [];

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

  const paragraphs: Segment[][] = [];
  let segments: Segment[] = [];
  let pieces: Piece[] = [];
  const closeSegment = () => {
    if (pieces.length > 0) {
      segments.push({ pieces });
      pieces = [];
    }
  };
  const closeParagraph = () => {
    closeSegment();
    if (segments.length > 0) paragraphs.push(segments);
    segments = [];
  };

  let cursor = 0;
  while (cursor < length) {
    if (text[cursor] === "\n") {
      let end = cursor;
      while (end < length && text[end] === "\n") end++;
      if (end - cursor >= 2) closeParagraph();
      else closeSegment();
      cursor = end;
      continue;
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
    pieces.push({ text: text.slice(cursor, end), font: styleFont(boldHere, italicHere) });
    cursor = end;
  }
  closeParagraph();
  return paragraphs;
}

function segmentGlyphs(segment: Segment): Glyph[] {
  const glyphs: Glyph[] = [];
  for (const piece of segment.pieces) {
    const bytes = winAnsi(piece.text);
    for (let i = 0; i < bytes.length; i++) {
      glyphs.push({ byte: bytes.charCodeAt(i), font: piece.font });
    }
  }
  return glyphs;
}

// ---------------------------------------------------------------------------
// Page geometry and layout
// ---------------------------------------------------------------------------

interface Geometry {
  w: number;
  h: number;
  margin: number;
  headerY: number;
  footerY: number;
  bodyTop: number;
  bodyBottom: number;
}

function geometry(trim: "trade-6x9" | "letter"): Geometry {
  const w = trim === "letter" ? 612 : 432;
  const h = trim === "letter" ? 792 : 648;
  const margin = trim === "letter" ? 72 : 54;
  return { w, h, margin, headerY: h - 40, footerY: 36, bodyTop: h - 74, bodyBottom: 64 };
}

const TITLE_SIZE = 24;
const TITLE_LEADING = 30;
const SUBTITLE_SIZE = 13;
const SUBTITLE_LEADING = 17;
const META_SIZE = 10;
const META_Y = 58;
const HEADING_SIZE = 16;
const HEADING_LEADING = 20;
const BODY_SIZE = 11;
const BODY_LEADING = 16;
const BODY_INDENT = 18;
const HEADER_SIZE = 9;

function thousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function totalWords(book: Snapshot): number {
  let words = 0;
  for (const scene of book.scenes) words += wordCount(scene.doc.text);
  return words;
}

function roman(value: number): string {
  const table: Array<[number, string]> = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let rest = value;
  let out = "";
  for (const [amount, glyph] of table) {
    while (rest >= amount) {
      out += glyph;
      rest -= amount;
    }
  }
  return out;
}

function titlePageOps(
  book: Snapshot,
  options: PdfOptions | undefined,
  geom: Geometry,
  words: number,
): string {
  const textW = geom.w - geom.margin * 2;
  let ops = "";
  let y = Math.round(geom.h * 0.68);
  for (const line of wrapGlyphs(textGlyphs(winAnsi(book.project.title), "F2"), textW, TITLE_SIZE)) {
    ops += centeredOp(line, TITLE_SIZE, y, geom.w);
    y -= TITLE_LEADING;
  }
  if (options?.subtitle) {
    y -= 10;
    const lines = wrapGlyphs(textGlyphs(winAnsi(options.subtitle), "F3"), textW, SUBTITLE_SIZE);
    for (const line of lines) {
      ops += centeredOp(line, SUBTITLE_SIZE, y, geom.w);
      y -= SUBTITLE_LEADING;
    }
  }
  if (options?.author) {
    y -= 10;
    const lines = wrapGlyphs(textGlyphs(winAnsi(options.author), "F1"), textW, SUBTITLE_SIZE);
    for (const line of lines) {
      ops += centeredOp(line, SUBTITLE_SIZE, y, geom.w);
      y -= SUBTITLE_LEADING;
    }
  }
  const meta = winAnsi(`${book.project.format} · ${thousands(words)} words`);
  ops += centeredOp(textGlyphs(meta, "F1"), META_SIZE, META_Y, geom.w);
  return ops;
}

function bodyChromeOps(book: Snapshot, geom: Geometry, textW: number, pageNumber: number): string {
  const header = truncateFit(winAnsi(book.project.title), "F3", HEADER_SIZE, textW);
  let ops = "";
  if (header.length > 0) ops += centeredOp(textGlyphs(header, "F3"), HEADER_SIZE, geom.headerY, geom.w);
  ops += centeredOp(textGlyphs(roman(pageNumber), "F1"), HEADER_SIZE, geom.footerY, geom.w);
  return ops;
}

/** Renders every page's content stream: the title page first, then one fresh
 *  page per scene (bold heading + rule) with prose flowing across as many
 *  pages as needed, each carrying the running header and roman folio. */
function renderBook(book: Snapshot, options: PdfOptions | undefined, geom: Geometry): string[] {
  const textW = geom.w - geom.margin * 2;
  const pages: string[] = [titlePageOps(book, options, geom, totalWords(book))];
  let cursorY = geom.bodyTop;
  const newBodyPage = (): void => {
    pages.push(bodyChromeOps(book, geom, textW, pages.length + 1));
    cursorY = geom.bodyTop;
  };

  for (const [index, scene] of book.scenes.entries()) {
    newBodyPage();
    const label = winAnsi(`Scene ${String(index + 1).padStart(2, "0")} — ${scene.title}`);
    const headingLines = wrapGlyphs(textGlyphs(label, "F2"), textW, HEADING_SIZE);
    let headingY = geom.bodyTop;
    let ops = pages[pages.length - 1] ?? "";
    for (const line of headingLines) {
      ops += glyphOp(line, geom.margin, headingY, HEADING_SIZE);
      headingY -= HEADING_LEADING;
    }
    const ruleY = headingY + HEADING_LEADING - 16;
    ops += `0.5 w\n${num(geom.margin)} ${num(ruleY)} m ${num(geom.w - geom.margin)} ${num(ruleY)} l S\n`;
    pages[pages.length - 1] = ops;
    cursorY = ruleY - 28;

    for (const paragraph of sceneSegments(scene.doc)) {
      for (const [segmentIndex, segment] of paragraph.entries()) {
        const glyphs = segmentGlyphs(segment);
        if (glyphs.length === 0) continue;
        const indent = segmentIndex === 0 ? BODY_INDENT : 0;
        const lines = wrapGlyphs(glyphs, textW - indent, BODY_SIZE);
        for (const [lineIndex, line] of lines.entries()) {
          if (cursorY < geom.bodyBottom) newBodyPage();
          const at = pages.length - 1;
          pages[at] =
            (pages[at] ?? "") +
            glyphOp(line, geom.margin + (lineIndex === 0 ? indent : 0), cursorY, BODY_SIZE);
          cursorY -= BODY_LEADING;
        }
      }
    }
  }
  return pages;
}

// ---------------------------------------------------------------------------
// File assembly: objects, xref, trailer
// ---------------------------------------------------------------------------

function infoDict(book: Snapshot, options: PdfOptions | undefined): string {
  let dict = `<< /Title ${pdfString(book.project.title)}`;
  if (options?.author) dict += ` /Author ${pdfString(options.author)}`;
  dict += " /Creator (Bookbind)";
  dict += ` /CreationDate (${pdfDate(book.project.updatedAt)})`;
  return `${dict} >>`;
}

export function bookPdf(book: Snapshot, options?: PdfOptions): Uint8Array {
  const geom = geometry(options?.trim === "letter" ? "letter" : "trade-6x9");
  const pageOps = renderBook(book, options, geom);
  const pageCount = pageOps.length;
  const fontFirst = 3 + pageCount;
  const contentFirst = fontFirst + 5;
  const infoNum = contentFirst + pageCount;

  const bodies: string[] = new Array<string>(infoNum + 1).fill("");
  bodies[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const kids = pageOps.map((_, i) => `${3 + i} 0 R`).join(" ");
  bodies[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`;
  const resourceRefs =
    `<< /Font << /F1 ${fontFirst} 0 R /F2 ${fontFirst + 1} 0 R /F3 ${fontFirst + 2} 0 R` +
    ` /F4 ${fontFirst + 3} 0 R /F5 ${fontFirst + 4} 0 R >> >>`;
  for (let i = 0; i < pageCount; i++) {
    bodies[3 + i] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${geom.w} ${geom.h}]` +
      ` /Resources ${resourceRefs} /Contents ${contentFirst + i} 0 R >>`;
  }
  const baseFonts = ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Helvetica-Bold"];
  for (let f = 0; f < baseFonts.length; f++) {
    bodies[fontFirst + f] =
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFonts[f]} /Encoding /WinAnsiEncoding >>`;
  }
  for (let i = 0; i < pageCount; i++) {
    const ops = pageOps[i] ?? "";
    bodies[contentFirst + i] = `<< /Length ${pdfBytes(ops).length} >>\nstream\n${ops}\nendstream`;
  }
  bodies[infoNum] = infoDict(book, options);

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let total = 0;
  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    total += bytes.length;
  };

  push(pdfBytes("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n"));
  for (let objectNum = 1; objectNum <= infoNum; objectNum++) {
    offsets[objectNum] = total;
    push(pdfBytes(`${objectNum} 0 obj\n`));
    push(pdfBytes(bodies[objectNum] ?? ""));
    push(pdfBytes("\nendobj\n"));
  }

  const xrefOffset = total;
  let xref = `xref\n0 ${infoNum + 1}\n0000000000 65535 f \n`;
  for (let objectNum = 1; objectNum <= infoNum; objectNum++) {
    xref += `${String(offsets[objectNum] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${infoNum + 1} /Root 1 0 R /Info ${infoNum} 0 R >>\n`;
  xref += `startxref\n${xrefOffset}\n%%EOF\n`;
  push(pdfBytes(xref));

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
