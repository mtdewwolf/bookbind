import { expect, test } from "bun:test";
import { bookDocx, type DocxOptions } from "./docx";
import type { Manuscript } from "./index";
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

// ---------------------------------------------------------------------------
// Well-formedness check (Bun has no DOMParser)
// ---------------------------------------------------------------------------

function assertWellFormed(xml: string): void {
  const tokens = xml.match(/<[^>]*>|[^<]+/g) ?? [];
  const stack: string[] = [];
  for (const token of tokens) {
    if (!token.startsWith("<")) continue;
    if (token.startsWith("<?") || token.startsWith("<!") || token.startsWith("<!--")) continue;
    if (token.startsWith("</")) {
      const name = token.slice(2, -1).trim().split(/\s/)[0] ?? "";
      const open = stack.pop();
      if (open !== name) throw new Error(`mismatched </${name}> (stack top ${open})`);
      continue;
    }
    if (token.endsWith("/>")) continue;
    const name =
      token
        .slice(1, -1)
        .trim()
        .split(/[\s/>]/)[0] ?? "";
    stack.push(name);
  }
  if (stack.length > 0) throw new Error(`unclosed tags: ${stack.join(",")}`);
}

// ---------------------------------------------------------------------------
// Independent CRC-32 and ZIP reader
// ---------------------------------------------------------------------------

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) {
    crc ^= bytes[index] ?? 0;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  if (view.getUint32(eocd, true) !== 0x06054b50) throw new Error("missing EOCD");
  const count = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);

  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  for (let index = 0; index < count; index++) {
    if (view.getUint32(offset, true) !== 0x04034b50) throw new Error("bad local header");
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const compressed = view.getUint32(offset + 18, true);
    const uncompressed = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + compressed);
    if (method !== 0) throw new Error(`unexpected method ${method} for ${name}`);
    if (compressed !== uncompressed) throw new Error(`size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);
    entries.set(name, data);
    offset = dataStart + compressed;
  }
  if (offset !== centralOffset) throw new Error("entries do not end at central directory");
  return entries;
}

function readPart(entries: Map<string, Uint8Array>, name: string): string {
  const data = entries.get(name);
  if (!data) throw new Error(`missing part ${name}`);
  return new TextDecoder().decode(data);
}

const REQUIRED_PARTS = [
  "[Content_Types].xml",
  "_rels/.rels",
  "word/_rels/document.xml.rels",
  "docProps/core.xml",
  "word/styles.xml",
  "word/document.xml",
];

function buildBook(overrides: { author?: string; subtitle?: string } = {}): {
  book: Snapshot;
  options: DocxOptions;
  bytes: Uint8Array;
} {
  const book = makeSnapshot({
    title: "The Test Book",
    updatedAt: 1_700_000_000_000,
    scenes: [
      scene({ title: "Chapter One", text: "Hello, world!\n\nSecond paragraph." }),
      scene({ title: "Chapter Two & <More>", text: "It's a <script> & test." }),
    ],
  });
  const options: DocxOptions = {
    author: overrides.author ?? "Jane Writer",
    subtitle: overrides.subtitle ?? "A quiet story",
  };
  return { book, options, bytes: bookDocx(book, options) };
}

// ---------------------------------------------------------------------------
// ZIP structure
// ---------------------------------------------------------------------------

test("bookDocx writes a ZIP with the required signatures", () => {
  const { bytes } = buildBook();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x04034b50); // PK\x03\x04
  const text = new TextDecoder("latin1").decode(bytes);
  expect(text).toContain("PK\u0001\u0002");
  expect(text).toContain("PK\u0005\u0006");
});

test("every ZIP entry parses, uses STORE (method 0), and passes its CRC-32", () => {
  const { bytes } = buildBook();
  const entries = parseZip(bytes);
  for (const name of REQUIRED_PARTS) {
    expect(entries.has(name)).toBe(true);
  }
});

test("the central directory declares all six entries exactly once", () => {
  const { bytes } = buildBook();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(view.getUint16(eocd + 8, true)).toBe(REQUIRED_PARTS.length);
  expect(view.getUint16(eocd + 10, true)).toBe(REQUIRED_PARTS.length);
});

// ---------------------------------------------------------------------------
// Package parts
// ---------------------------------------------------------------------------

test("all six required OOXML parts exist and are well-formed XML", () => {
  const { bytes } = buildBook();
  const entries = parseZip(bytes);
  for (const name of REQUIRED_PARTS) {
    assertWellFormed(readPart(entries, name));
  }
});

test("content types, relationships and core properties reference the right parts", () => {
  const { bytes } = buildBook();
  const entries = parseZip(bytes);

  const contentTypes = readPart(entries, "[Content_Types].xml");
  expect(contentTypes).toContain('PartName="/word/document.xml"');
  expect(contentTypes).toContain('PartName="/word/styles.xml"');
  expect(contentTypes).toContain('PartName="/docProps/core.xml"');

  const rels = readPart(entries, "_rels/.rels");
  expect(rels).toContain('Target="word/document.xml"');
  expect(rels).toContain('Target="docProps/core.xml"');

  const documentRels = readPart(entries, "word/_rels/document.xml.rels");
  expect(documentRels).toContain('Target="styles.xml"');

  const core = readPart(entries, "docProps/core.xml");
  expect(core).toContain("<dc:title>The Test Book</dc:title>");
  expect(core).toContain("<dc:creator>Jane Writer</dc:creator>");
  expect(core).toContain("<dcterms:created");
  expect(core).toContain("<dcterms:modified");
});

// ---------------------------------------------------------------------------
// Document body
// ---------------------------------------------------------------------------

test("document.xml carries title, subtitle, author, metadata and scene headings", () => {
  const { bytes } = buildBook();
  const document = readPart(parseZip(bytes), "word/document.xml");

  expect(document).toContain('<w:pStyle w:val="Title"/>');
  expect(document).toContain('xml:space="preserve">The Test Book</w:t>');
  expect(document).toContain('xml:space="preserve">A quiet story</w:t>');
  expect(document).toContain('xml:space="preserve">Jane Writer</w:t>');
  expect(document).toContain('xml:space="preserve">Novel · 9 words</w:t>');
  expect(document).toContain('<w:pStyle w:val="Heading1"/>');
  expect(document).toContain('xml:space="preserve">Scene 01 — Chapter One</w:t>');
  expect(document).toContain('xml:space="preserve">Scene 02 — Chapter Two &amp; &lt;More&gt;</w:t>');
});

test("scene prose renders paragraph by paragraph with preserved whitespace", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "One", text: "First line.\nSecond line.\n\nSecond paragraph." })],
  });
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).toContain('xml:space="preserve">First line.</w:t>');
  expect(document).toContain("<w:r><w:br/></w:r>");
  expect(document).toContain('xml:space="preserve">Second line.</w:t>');
  // A blank line ends the first paragraph and starts the second.
  expect(document).toContain(
    'xml:space="preserve">Second line.</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Second paragraph.</w:t>',
  );
});

test("overlapping bold and italic marks split into atomic style runs", () => {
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
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).toContain('<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">abc</w:t></w:r>');
  expect(document).toContain('<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t xml:space="preserve">de</w:t></w:r>');
  expect(document).toContain('<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">fgh</w:t></w:r>');
  assertWellFormed(document);
});

test("bookDocx escapes script, ampersand, quotes and apostrophes on every string", () => {
  const book = makeSnapshot({
    scenes: [
      scene({
        title: "<b>Chapter</b>",
        text: `<script>alert(1)</script> <img src=x onerror=alert(2)> & "quoted" 'single'`,
      }),
    ],
  });
  const bytes = bookDocx(book, { subtitle: "<script>alert(3)</script>", author: "A & B" });
  const entries = parseZip(bytes);
  const document = readPart(entries, "word/document.xml");
  const core = readPart(entries, "docProps/core.xml");

  expect(document).not.toContain("<script>");
  expect(document).not.toContain("<img");
  expect(document).toContain("&lt;script&gt;");
  expect(document).toContain("&lt;img");
  expect(document).toContain("&amp;");
  expect(document).toContain("&quot;");
  expect(document).toContain("&#39;");
  expect(core).toContain("<dc:creator>A &amp; B</dc:creator>");
  assertWellFormed(document);
  assertWellFormed(core);
});

test("bookDocx strips XML-invalid C0 control characters while preserving tabs", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "Control\u000BTest", text: "Alpha\u000BBeta\u001FGamma\tDelta" })],
  });
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).not.toContain("\u000B");
  expect(document).not.toContain("\u001F");
  expect(document).toContain('xml:space="preserve">AlphaBetaGamma\tDelta</w:t>');
  expect(document).toContain('xml:space="preserve">Scene 01 — ControlTest</w:t>');
  assertWellFormed(document);
});

test("bookDocx preserves emoji using UTF-16 mark offsets", () => {
  const book = makeSnapshot({
    scenes: [
      scene({
        title: "Emoji",
        text: "🌟Hello🌟",
        marks: [{ type: "bold", from: 2, to: 7 }],
      }),
    ],
  });
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).toContain('xml:space="preserve">🌟</w:t>');
  expect(document).toContain('<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Hello</w:t></w:r>');
  expect(document).toContain('xml:space="preserve">🌟</w:t>');
  assertWellFormed(document);
});

// ---------------------------------------------------------------------------
// Empty input & determinism
// ---------------------------------------------------------------------------

test("an empty book renders a valid document with only the title page", () => {
  const book = makeSnapshot({ scenes: [] });
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).toContain('<w:pStyle w:val="Title"/>');
  expect(document).toContain('xml:space="preserve">The Test Book</w:t>');
  expect(document).not.toContain("Scene ");
  expect(document).not.toContain('<w:pStyle w:val="Heading1"/>');
  assertWellFormed(document);
});

test("an empty scene renders its heading without any body paragraphs", () => {
  const book = makeSnapshot({
    scenes: [scene({ title: "Blank", text: "" }), scene({ title: "Full", text: "Ink." })],
  });
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).toContain('xml:space="preserve">Scene 01 — Blank</w:t>');
  expect(document).toContain('xml:space="preserve">Scene 02 — Full</w:t>');
  expect(document).toContain('xml:space="preserve">Ink.</w:t>');
  assertWellFormed(document);
});

test("bookDocx is deterministic byte-for-byte for the same snapshot", () => {
  const book = makeSnapshot({
    title: "The Test Book",
    updatedAt: 1_700_000_000_000,
    scenes: [
      scene({
        title: "Chapter One",
        text: "Mira's eyes were green.",
        marks: [{ type: "bold", from: 0, to: 5 }],
      }),
    ],
  });
  const options: DocxOptions = { author: "Jane Writer", subtitle: "A quiet story" };
  const first = bookDocx(book, options);
  const second = bookDocx(book, options);
  expect(first).toEqual(second);
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
});

test("mid-surrogate-pair mark boundaries keep astral emoji intact without U+FFFD corruption", () => {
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
  const document = readPart(parseZip(bookDocx(book)), "word/document.xml");

  expect(document).not.toContain("\uFFFD");
  expect(document).toContain("Start 😀");
  expect(document).toContain("🎉");
  assertWellFormed(document);
});
