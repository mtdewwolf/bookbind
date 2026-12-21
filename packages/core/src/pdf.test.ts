import { expect, test } from "bun:test";
import type { Manuscript } from "./index";
import { bookPdf, type PdfOptions } from "./pdf";
import { type Snapshot, snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function doc(text: string, marks: Manuscript["marks"] = []): Manuscript {
  return { text, marks };
}

function scene(spec: { title: string; text: string; marks?: Manuscript["marks"] }) {
  return {
    id: crypto.randomUUID(),
    sceneId: crypto.randomUUID(),
    parentId: null,
    sourceId: null,
    createdAt: 0,
    title: spec.title,
    reason: "created" as const,
    changeId: null,
    words: 0,
    doc: doc(spec.text, spec.marks),
  };
}

function makeSnapshot(
  options: {
    title?: string;
    createdAt?: number;
    updatedAt?: number;
    scenes?: ReturnType<typeof scene>[];
  } = {},
): Snapshot {
  return snapshot.parse({
    project: {
      id: crypto.randomUUID(),
      title: options.title ?? "The Test Book",
      format: "Novel" as const,
      createdAt: options.createdAt ?? 0,
      updatedAt: options.updatedAt ?? 0,
    },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: options.scenes ?? [],
    revisions: [],
    sequence: 0,
  });
}

/** Decodes bytes 1:1 (WinAnsi/cp1252) so string indices equal byte offsets. */
function latin1(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

/** Independent re-implementation of PDF literal string unescaping. */
function unescapeLiteral(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === undefined) break;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = value[++i];
    if (next === undefined) break;
    if (next === "n") {
      out += "\n";
      continue;
    }
    if (next === "t") {
      out += "\t";
      continue;
    }
    if (next >= "0" && next <= "7") {
      let octal = next;
      while (octal.length < 3) {
        const digit = value[i + 1];
        if (digit === undefined || digit < "0" || digit > "7") break;
        octal += value[++i];
      }
      out += String.fromCharCode(Number.parseInt(octal, 8));
      continue;
    }
    out += next;
  }
  return out;
}

/** Every `(...)` literal string in a content stream, unescaped. */
function literalStrings(stream: string): string[] {
  const out: string[] = [];
  for (const match of stream.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
    out.push(unescapeLiteral(match[1] ?? ""));
  }
  return out;
}

function objectText(text: string, num: number): string {
  const marker = `${num} 0 obj\n`;
  const start = text.indexOf(marker);
  if (start < 0) throw new Error(`missing object ${num}`);
  const end = text.indexOf("\nendobj\n", start + marker.length);
  if (end < 0) throw new Error(`unterminated object ${num}`);
  return text.slice(start + marker.length, end);
}

/** Content stream of page `index` (0-based; 0 is the title page). */
function pageStream(text: string, pages: number, index: number): string {
  const num = 3 + pages + 5 + index;
  const body = objectText(text, num);
  const header = /<< \/Length (\d+) >>\nstream\n/.exec(body);
  if (!header) throw new Error(`page ${index} has no stream header`);
  const start = header[0].length;
  return body.slice(start, start + Number(header[1]));
}

function footerOf(stream: string): string | undefined {
  return /1 0 0 1 [\d.]+ 36 Tm\n\(([ivxl]+)\) Tj/.exec(stream)?.[1];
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

// ---------------------------------------------------------------------------
// Structural verifier: header, xref, trailer, stream lengths
// ---------------------------------------------------------------------------

function verifyStructure(bytes: Uint8Array): { text: string; size: number; pages: number } {
  const text = latin1(bytes);

  // Header: %PDF-1.4 line, binary comment %\xE2\xE3\xCF\xD3, then objects.
  expect(text.startsWith("%PDF-1.4\n%")).toBe(true);
  expect(bytes[9]).toBe(0x25);
  expect(bytes[10]).toBe(0xe2);
  expect(bytes[11]).toBe(0xe3);
  expect(bytes[12]).toBe(0xcf);
  expect(bytes[13]).toBe(0xd3);
  expect(bytes[14]).toBe(0x0a);
  expect(text.endsWith("%%EOF\n")).toBe(true);

  // Trailer.
  const trailer = /trailer\n<< \/Size (\d+) \/Root 1 0 R \/Info (\d+) 0 R >>/.exec(text);
  expect(trailer).not.toBeNull();
  const size = Number(trailer?.[1]);
  const infoNum = Number(trailer?.[2]);
  expect(size).toBe(infoNum + 1);

  // startxref points at the xref table.
  const start = text.lastIndexOf("startxref\n");
  expect(start).toBeGreaterThan(0);
  const xrefOffset = Number(text.slice(start + 10).split("\n")[0]);
  expect(text.slice(xrefOffset, xrefOffset + 5)).toBe("xref\n");
  const head = `xref\n0 ${size}\n`;
  expect(text.slice(xrefOffset, xrefOffset + head.length)).toBe(head);

  // Free entry, then every offset must point at exact "<num> 0 obj" bytes.
  let p = xrefOffset + head.length;
  expect(text.slice(p, p + 20)).toBe("0000000000 65535 f \n");
  p += 20;
  const offsets: number[] = [0];
  for (let num = 1; num < size; num++) {
    const entry = text.slice(p, p + 20);
    expect(entry).toMatch(/^\d{10} 00000 n \n$/);
    offsets[num] = Number(entry.slice(0, 10));
    const marker = `${num} 0 obj`;
    const offset = offsets[num] ?? 0;
    expect(text.slice(offset, offset + marker.length)).toBe(marker);
    p += 20;
  }
  expect(text.slice(p, p + 8)).toBe("trailer\n");

  // Every stream /Length covers exactly the bytes between stream and endstream.
  const pages = (text.match(/\/Type \/Page \/Parent/g) ?? []).length;
  const streamRe = /<< \/Length (\d+) >>\nstream\n/g;
  let streams = 0;
  let match = streamRe.exec(text);
  while (match !== null) {
    const from = match.index + match[0].length;
    const length = Number(match[1]);
    expect(text.slice(from + length, from + length + 11)).toBe("\nendstream\n");
    streams++;
    match = streamRe.exec(text);
  }
  expect(streams).toBe(pages);
  return { text, size, pages };
}

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

function buildBook(overrides: { author?: string; subtitle?: string; trim?: PdfOptions["trim"] } = {}): {
  book: Snapshot;
  options: PdfOptions;
  bytes: Uint8Array;
  text: string;
} {
  const book = makeSnapshot({
    title: "The Test Book",
    updatedAt: 1_700_000_000_000,
    scenes: [
      scene({ title: "Chapter One", text: "Hello, world!\n\nSecond paragraph." }),
      scene({ title: "Chapter Two & <More>", text: "It's a <script> & test." }),
    ],
  });
  const options: PdfOptions = {
    author: overrides.author ?? "Jane Writer",
    subtitle: overrides.subtitle ?? "A quiet story",
    ...(overrides.trim ? { trim: overrides.trim } : {}),
  };
  return { book, options, bytes: bookPdf(book, options), text: "" };
}

// ---------------------------------------------------------------------------
// File structure
// ---------------------------------------------------------------------------

test("bookPdf writes a PDF 1.4 header, binary comment, xref and EOF", () => {
  const { bytes } = buildBook();
  const { text, size, pages } = verifyStructure(bytes);
  expect(text).toContain("/Type /Catalog");
  expect(text).toContain("/Encoding /WinAnsiEncoding");
  expect(pages).toBe(3); // title page + one page per scene
  expect(size).toBe(2 * pages + 9); // pages*2 + 5 fonts + catalog + pages-tree + info + entry 0
  // The first object starts directly after the 15-byte header.
  expect(text).toContain("0000000015 00000 n \n");
});

test("every xref offset points exactly at its object across trims and inputs", () => {
  const standard = buildBook();
  verifyStructure(standard.bytes);
  const letter = buildBook({ trim: "letter" });
  verifyStructure(letter.bytes);
  const empty = bookPdf(makeSnapshot({ scenes: [] }));
  verifyStructure(empty);
  const hostile = bookPdf(
    makeSnapshot({ scenes: [scene({ title: "Hostile", text: '") Tj (INJECTED) Tj ("' })] }),
  );
  verifyStructure(hostile);
});

test("content stream /Length values match the exact byte spans", () => {
  const { bytes } = buildBook();
  const { text, pages } = verifyStructure(bytes);
  for (let i = 0; i < pages; i++) {
    const stream = pageStream(text, pages, i);
    expect(stream.startsWith("BT\n")).toBe(true);
    expect(stream.endsWith("ET\n") || stream.includes("\nET\n")).toBe(true);
  }
});

test("page objects, /Count, /Kids and /Size agree with the rendered pages", () => {
  const { bytes } = buildBook();
  const { text, size, pages } = verifyStructure(bytes);
  expect(Number(/\/Count (\d+) >>/.exec(text)?.[1])).toBe(pages);
  const kids = /\/Kids \[([^\]]*)\]/.exec(text)?.[1] ?? "";
  expect(kids.match(/\d+ 0 R/g)).toEqual(["3 0 R", "4 0 R", "5 0 R"]);
  expect(size).toBe(2 * pages + 9);

  const empty = bookPdf(makeSnapshot({ scenes: [] }));
  const { text: emptyText, pages: emptyPages } = verifyStructure(empty);
  expect(emptyPages).toBe(1);
  expect(/\/Kids \[([^\]]*)\]/.exec(emptyText)?.[1]).toBe("3 0 R");
});

test("five standard Type1 fonts are declared and referenced on every page", () => {
  const { bytes } = buildBook();
  const { text, pages } = verifyStructure(bytes);
  const fonts = ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Helvetica-Bold"];
  for (const font of fonts) {
    expect(text).toContain(`/BaseFont /${font}`);
  }
  expect((text.match(/\/Encoding \/WinAnsiEncoding/g) ?? []).length).toBe(5);
  const fontFirst = 3 + pages;
  for (let i = 0; i < pages; i++) {
    const page = objectText(text, 3 + i);
    for (let f = 0; f < 5; f++) {
      expect(page).toContain(`/F${f + 1} ${fontFirst + f} 0 R`);
    }
  }
});

// ---------------------------------------------------------------------------
// Title page
// ---------------------------------------------------------------------------

test("the title page carries title, subtitle, author and word count without header or folio", () => {
  const { bytes } = buildBook();
  const { text, pages } = verifyStructure(bytes);
  const title = pageStream(text, pages, 0);

  expect(title).toContain("/F2 24 Tf");
  expect(title).toContain("(The Test Book) Tj");
  expect(title).toContain("/F3 13 Tf");
  expect(title).toContain("(A quiet story) Tj");
  expect(title).toContain("/F1 13 Tf");
  expect(title).toContain("(Jane Writer) Tj");
  expect(title).toContain("/F1 10 Tf");
  expect(title).toContain("(Novel · 9 words) Tj");
  // No running header, no page number, no scene furniture on page 1.
  expect(title).not.toContain("/F3 9 Tf");
  expect(title).not.toContain("/F1 9 Tf");
  expect(title).not.toContain("(ii)");
  expect(title).not.toContain("0.5 w");
  expect(title).not.toContain("Scene ");
});

test("trade-6x9 and letter trims produce the right MediaBox", () => {
  const trade = buildBook();
  const tradeInfo = verifyStructure(trade.bytes);
  expect(tradeInfo.text).toContain("/MediaBox [0 0 432 648]");

  const letter = buildBook({ trim: "letter" });
  const letterInfo = verifyStructure(letter.bytes);
  expect(letterInfo.text).toContain("/MediaBox [0 0 612 792]");
  expect(letterInfo.pages).toBe(tradeInfo.pages);
});

// ---------------------------------------------------------------------------
// Scene pages
// ---------------------------------------------------------------------------

test("scene pages start fresh with a bold heading, rule, running header and folio", () => {
  const { bytes } = buildBook();
  const { text, pages } = verifyStructure(bytes);
  const scenePage = pageStream(text, pages, 1);

  expect(scenePage).toContain("/F2 16 Tf");
  expect(scenePage).toContain("(Scene 01 — Chapter One) Tj");
  expect(scenePage).toContain("0.5 w\n");
  expect(
    scenePage.match(/\d+(?:\.\d+)? \d+(?:\.\d+)? m \d+(?:\.\d+)? \d+(?:\.\d+)? l S\n/g),
  ).toHaveLength(1);
  // Running header: italic 9pt centered book title.
  expect(scenePage).toContain("/F3 9 Tf");
  expect(scenePage).toContain("(The Test Book) Tj");
  // Roman folio at the footer baseline.
  expect(footerOf(scenePage)).toBe("ii");
  // Body prose starts indented.
  expect(scenePage).toContain("/F1 11 Tf");
  expect(scenePage).toContain("(Hello, world!) Tj");
  expect(scenePage).toContain("(Second paragraph.) Tj");
});

test("each scene begins on its own page with incrementing folios", () => {
  const book = makeSnapshot({
    scenes: [
      scene({ title: "Alpha", text: "First body." }),
      scene({ title: "Beta", text: "Second body." }),
      scene({ title: "Gamma", text: "Third body." }),
    ],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);
  expect(pages).toBe(4);

  const headings = ["Scene 01 — Alpha", "Scene 02 — Beta", "Scene 03 — Gamma"];
  const folios = ["ii", "iii", "iv"];
  for (let i = 0; i < 3; i++) {
    const stream = pageStream(text, pages, i + 1);
    expect(stream).toContain(`(${headings[i]}) Tj`);
    expect(footerOf(stream)).toBe(folios[i]);
    expect(stream).toContain("(The Test Book) Tj");
  }
});

test("a long scene flows across pages with running headers and incrementing page numbers", () => {
  const words = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";
  const text = Array.from(
    { length: 150 },
    (_, i) => `Paragraph ${i} begins with ${words} and closes the thought.`,
  ).join("\n\n");
  const book = makeSnapshot({
    title: "The Long Book",
    scenes: [scene({ title: "The Long Haul", text })],
  });
  const bytes = bookPdf(book);
  const info = verifyStructure(bytes);
  expect(info.pages).toBeGreaterThan(6);

  let headingCount = 0;
  const folios: Array<string | undefined> = [];
  for (let i = 1; i < info.pages; i++) {
    const stream = pageStream(info.text, info.pages, i);
    if (stream.includes("Scene 01 — The Long Haul")) headingCount++;
    // Every body page carries the running header.
    expect(stream).toContain("/F3 9 Tf");
    expect(stream).toContain("(The Long Book) Tj");
    folios.push(footerOf(stream));
  }
  expect(headingCount).toBe(1); // the heading appears once, not on continuation pages
  expect(folios).toEqual(Array.from({ length: info.pages - 1 }, (_, i) => roman(i + 2)));
});

// ---------------------------------------------------------------------------
// Bold and italic marks
// ---------------------------------------------------------------------------

test("overlapping bold and italic marks switch between /F2, /F3 and /F4", () => {
  const book = makeSnapshot({
    scenes: [
      scene({
        title: "Marks",
        text: "abcdefgh",
        marks: [
          { type: "bold", from: 0, to: 5 },
          { type: "italic", from: 3, to: 8 },
        ],
      }),
    ],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);
  const stream = pageStream(text, pages, 1);

  expect(stream).toContain("/F2 11 Tf");
  expect(stream).toContain("(abc) Tj");
  expect(stream).toContain("/F4 11 Tf");
  expect(stream).toContain("(de) Tj");
  expect(stream).toContain("/F3 11 Tf");
  expect(stream).toContain("(fgh) Tj");
  expect(stream).not.toContain("/F5 11 Tf");
});

test("single newlines break lines and blank lines start indented paragraphs", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "One", text: "First line.\nSecond line.\n\nSecond paragraph." })],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);
  const stream = pageStream(text, pages, 1);
  const strings = literalStrings(stream).filter((s) => s.includes("line") || s.includes("paragraph"));

  expect(strings).toContain("First line.");
  expect(strings).toContain("Second line.");
  expect(strings).toContain("Second paragraph.");
});

// ---------------------------------------------------------------------------
// Adversarial input
// ---------------------------------------------------------------------------

test("PDF syntax injection attempts stay literal data and never corrupt the xref", () => {
  const hostile = [
    '") Tj (INJECTED) Tj ("',
    "\\back\\slash\\ (nested (parens) ())",
    "C0: \u0001\u000B\u001F end",
    "Smart “double” ‘single’ – dash — em…",
    "Astral: 🎉 party 🧛\u200d🧛 tail",
    "xref startxref trailer endobj stream endstream 0 obj",
    "trailing backslash \\",
  ].join("\n\n");
  const book = makeSnapshot({ scenes: [scene({ title: ") Tj (Hostile", text: hostile })] });
  const bytes = bookPdf(book);
  const info = verifyStructure(bytes); // offsets and /Lengths are exact despite the payload

  const stream = pageStream(info.text, info.pages, 1);
  // The escaped bytes carry the payload inertly.
  expect(stream).toContain("\\) Tj \\(INJECTED\\) Tj \\(");
  expect(stream).toContain("\\\\back\\\\slash\\\\ \\(nested \\(parens\\) \\(\\)\\)");
  // Round trip: every injected fragment decodes back to plain text.
  const strings = literalStrings(stream);
  expect(strings).toContain('") Tj (INJECTED) Tj ("');
  expect(strings).toContain("\\back\\slash\\ (nested (parens) ())");
  expect(strings).toContain("trailing backslash \\");
  expect(strings).toContain("xref startxref trailer endobj stream endstream 0 obj");
  // No raw C0 control bytes anywhere in the file.
  for (const forbidden of [0x01, 0x0b, 0x1f]) {
    expect(bytes.includes(forbidden)).toBe(false);
  }
});

test("smart quotes, dashes and ellipsis survive as WinAnsi bytes", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "“Quotes”", text: "Smart “double” ‘single’ – dash — em… end" })],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);
  const stream = pageStream(text, pages, 1);

  // cp1252 decoding of the raw WinAnsi bytes restores the original glyphs,
  // proving bytes 0x91-0x97 and 0x85 are in the file.
  expect(stream).toContain("Smart “double” ‘single’ – dash — em… end");
  const strings = literalStrings(stream);
  expect(strings).toContain("Smart “double” ‘single’ – dash — em… end");
  expect(latin1(bytes)).toContain("Scene 01 — “Quotes”");
});

test("astral emoji become ? without splitting surrogate pairs at mark boundaries", () => {
  const text = "Start 😀 end 🎉 tail";
  const book = makeSnapshot({
    scenes: [
      scene({
        title: "Emoji Boundary",
        text,
        marks: [
          { type: "bold", from: 0, to: 7 },
          { type: "italic", from: 7, to: 13 },
        ],
      }),
    ],
  });
  const bytes = bookPdf(book);
  const info = verifyStructure(bytes);
  const stream = pageStream(info.text, info.pages, 1);
  const strings = literalStrings(stream);

  // Each emoji collapses to a single ?, kept whole inside the marked run.
  expect(strings.some((s) => s === "Start ?")).toBe(true);
  expect(strings.some((s) => s === " ? tail" || s === "? tail")).toBe(true);
  expect(info.text).not.toContain("\uFFFD");
});

// ---------------------------------------------------------------------------
// Empty input & determinism
// ---------------------------------------------------------------------------

test("an empty book still renders a valid one-page title page", () => {
  const book = makeSnapshot({ scenes: [] });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);

  expect(pages).toBe(1);
  expect(Number(/\/Count (\d+) >>/.exec(text)?.[1])).toBe(1);
  expect(pageStream(text, pages, 0)).toContain("(The Test Book) Tj");
  expect(text).not.toContain("Scene ");
  expect(text).not.toContain("0.5 w");
});

test("empty scenes render their heading page without body text", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "Blank", text: "" }), scene({ title: "Full", text: "Ink." })],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);
  expect(pages).toBe(3);

  const blank = pageStream(text, pages, 1);
  expect(blank).toContain("(Scene 01 — Blank) Tj");
  expect(blank).not.toContain("/F1 11 Tf");

  const full = pageStream(text, pages, 2);
  expect(full).toContain("(Scene 02 — Full) Tj");
  expect(full).toContain("(Ink.) Tj");
});

test("bookPdf is deterministic byte-for-byte for the same snapshot and options", () => {
  const book = makeSnapshot({
    title: "The Test Book",
    updatedAt: 1_700_000_000_000,
    scenes: [
      scene({
        title: "Chapter One",
        text: "Mira’s eyes were “green”.",
        marks: [{ type: "bold", from: 0, to: 5 }],
      }),
    ],
  });
  const options: PdfOptions = { author: "Jane Writer", subtitle: "A quiet story" };
  const first = bookPdf(book, options);
  const second = bookPdf(book, options);
  expect(first).toEqual(second);
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);

  // Different options must actually change the bytes.
  const letter = bookPdf(book, { ...options, trim: "letter" });
  expect(Buffer.compare(Buffer.from(first), Buffer.from(letter))).not.toBe(0);
});

test("running headers truncate long titles with a WinAnsi ellipsis", () => {
  const longTitle = `The ${"Very ".repeat(25)}Long Book`;
  const book = makeSnapshot({
    title: longTitle,
    scenes: [scene({ title: "Only", text: "Body." })],
  });
  const bytes = bookPdf(book);
  const { text, pages } = verifyStructure(bytes);

  for (let i = 1; i < pages; i++) {
    const stream = pageStream(text, pages, i);
    expect(stream).toContain("/F3 9 Tf");
    // The header is one truncated line ending in an ellipsis, never the full title.
    expect(stream).not.toContain(`(${longTitle}) Tj`);
    const header = literalStrings(stream).find((s) => s.startsWith("The Very") && s.endsWith("…"));
    expect(header).toBeDefined();
    expect(header?.length).toBeLessThan(longTitle.length);
  }
});

// ---------------------------------------------------------------------------
// Info dictionary
// ---------------------------------------------------------------------------

test("the Info dictionary records title, author, creator and a clamped creation date", () => {
  const { bytes } = buildBook();
  const { text } = verifyStructure(bytes);
  expect(text).toContain("/Title (The Test Book)");
  expect(text).toContain("/Author (Jane Writer)");
  expect(text).toContain("/Creator (Bookbind)");
  expect(text).toContain("/CreationDate (D:20231114221320Z)");

  const anonymous = bookPdf(makeSnapshot({ updatedAt: 1_700_000_000_000 }));
  const anonInfo = verifyStructure(anonymous);
  expect(anonInfo.text).not.toContain("/Author");

  // Pre-1980 timestamps clamp up to 1980.
  const early = bookPdf(makeSnapshot({ updatedAt: 0 }));
  expect(verifyStructure(early).text).toContain("/CreationDate (D:19800101000000Z)");

  // Post-2099 timestamps clamp down to 2099.
  const late = bookPdf(makeSnapshot({ updatedAt: 4_102_444_800_000 })); // 2100-01-01T00:00:00Z
  expect(verifyStructure(late).text).toContain("/CreationDate (D:20990101000000Z)");
});
