import { describe, expect, test } from "bun:test";
import { bookCbz, type CbzOptions, cbzLetteringIssue, cbzUnsupported } from "./cbz";
import type { Spread } from "./layout";
import { type Snapshot, snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const PROJECT_ID = "00000000-0000-4000-8000-000000000000";
const UPDATED_AT = 1_700_000_000_000;

interface PanelSpec {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SpreadSpec {
  id?: string;
  title?: string;
  spreadNumber: number;
  pages?: "single" | "double";
  direction?: "ltr" | "rtl";
  panels?: PanelSpec[];
}

function makeSpread(spec: SpreadSpec): Spread {
  const id = spec.id ?? crypto.randomUUID();
  const styleId = crypto.randomUUID();
  const letteringId = crypto.randomUUID();
  const double = (spec.pages ?? "double") === "double";
  const panelSpecs =
    spec.panels ??
    (double
      ? [
          { x: 10, y: 12, width: 146, height: 236 },
          { x: 184, y: 12, width: 146, height: 236 },
        ]
      : [{ x: 10, y: 12, width: 190, height: 273 }]);
  const panels = panelSpecs.map((bounds, index) => ({
    id: crypto.randomUUID(),
    name: `Panel ${index + 1}`,
    role: "scene" as const,
    bounds,
    bleed: false,
  }));
  const firstPanel = panels[0];
  const letteringBounds = double
    ? { x: 20, y: 22, width: 95, height: 28 }
    : { x: 20, y: 40, width: 120, height: 40 };
  return {
    schema: "bookbind.spread/1",
    id,
    projectId: PROJECT_ID,
    kind: "comic",
    title: spec.title ?? `Spread ${spec.spreadNumber}`,
    spreadNumber: spec.spreadNumber,
    direction: spec.direction ?? "ltr",
    page: {
      pages: double ? "double" : "single",
      unit: "mm",
      trim: double ? { width: 340, height: 260 } : { width: 210, height: 297 },
      bleed: { top: 3, right: 3, bottom: 3, left: 3 },
      gutter: double ? 14 : 0,
      safeMargin: 10,
    },
    links: { scenes: [], canon: [] },
    typography: {
      styles: [
        {
          id: styleId,
          name: "Speech Balloon",
          family: "CC Wild Words",
          sizePt: 9.5,
          lineHeight: 1.2,
          tracking: 0,
          weight: "regular" as const,
          italic: false,
          align: "center" as const,
          uppercase: false,
        },
      ],
    },
    assets: [],
    panels,
    layers: [],
    lettering: [
      {
        id: letteringId,
        kind: "dialogue" as const,
        panelId: firstPanel ? firstPanel.id : null,
        layerId: null,
        styleId,
        speakerEntityId: null,
        text: "Hold the mooring rope.",
        bounds: letteringBounds,
      },
    ],
    characterStates: [],
    readingOrder: [
      ...panels.map((panel) => ({ targetType: "panel" as const, targetId: panel.id })),
      { targetType: "lettering" as const, targetId: letteringId },
    ],
  };
}

/** Builds a validated snapshot from either a bare spread array or a spec. */
function makeSnapshot(input?: Spread[] | { title?: string; spreads?: Spread[] }): Snapshot {
  const spec: { title?: string; spreads?: Spread[] } = Array.isArray(input)
    ? { spreads: [...input] }
    : (input ?? {});
  return snapshot.parse({
    project: {
      id: PROJECT_ID,
      title: spec.title ?? "The Test Book",
      format: "Comic",
      createdAt: 0,
      updatedAt: UPDATED_AT,
    },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: [],
    revisions: [],
    sequence: 0,
    ...(spec.spreads === undefined ? {} : { spreads: spec.spreads }),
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

function pngEntries(entries: Map<string, Uint8Array>): { name: string; data: Uint8Array }[] {
  return [...entries.entries()]
    .filter(([name]) => name.endsWith(".png"))
    .map(([name, data]) => ({ name, data }));
}

// ---------------------------------------------------------------------------
// Independent PNG verifier
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let index = 0; index < length; index++) out += String.fromCharCode(bytes[start + index] ?? 0);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Inflates a zlib stream that uses only stored (BTYPE 00) deflate blocks. */
function inflateStored(data: Uint8Array): Uint8Array {
  if (data[0] !== 0x78 || data[1] !== 0x01) throw new Error("missing zlib header 0x78 0x01");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const parts: Uint8Array[] = [];
  let offset = 2;
  let final = false;
  while (!final) {
    const header = data[offset] ?? 0;
    if ((header & 0x06) !== 0) throw new Error("unexpected non-stored deflate block");
    final = (header & 0x01) === 1;
    const len = (data[offset + 1] ?? 0) | ((data[offset + 2] ?? 0) << 8);
    const nlen = (data[offset + 3] ?? 0) | ((data[offset + 4] ?? 0) << 8);
    if (len > 65535) throw new Error("stored block exceeds 65535 bytes");
    if (nlen !== (~len & 0xffff)) throw new Error("stored block NLEN mismatch");
    parts.push(data.subarray(offset + 5, offset + 5 + len));
    offset += 5 + len;
  }
  if (offset !== data.length - 4) throw new Error("deflate stream does not end before Adler-32");
  const out = concat(parts);
  let a = 1;
  let b = 0;
  for (let index = 0; index < out.length; index++) {
    a = (a + (out[index] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  if (view.getUint32(data.length - 4) !== ((b << 16) | a) >>> 0) throw new Error("Adler-32 mismatch");
  return out;
}

interface PngImage {
  name: string;
  width: number;
  height: number;
  raw: Uint8Array;
}

function parsePng(bytes: Uint8Array, name: string): PngImage {
  PNG_SIGNATURE.forEach((byte, index) => {
    if ((bytes[index] ?? 0) !== byte) throw new Error(`${name}: bad PNG signature`);
  });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idatParts: Uint8Array[] = [];
  const seen: string[] = [];
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    if (dataStart + length + 4 > bytes.length) throw new Error(`${name}: chunk ${type} overruns file`);
    const span = new Uint8Array(4 + length);
    span.set(bytes.subarray(offset + 4, offset + 8));
    span.set(bytes.subarray(dataStart, dataStart + length), 4);
    if (crc32(span) !== view.getUint32(dataStart + length))
      throw new Error(`${name}: chunk ${type} CRC mismatch`);
    seen.push(type);
    if (type === "IHDR") {
      if (length !== 13) throw new Error(`${name}: IHDR length ${length}`);
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      if (bytes[dataStart + 8] !== 8) throw new Error(`${name}: bit depth != 8`);
      if (bytes[dataStart + 9] !== 2) throw new Error(`${name}: color type != 2`);
      for (const flag of [10, 11, 12]) {
        if (bytes[dataStart + flag] !== 0) throw new Error(`${name}: unsupported IHDR flag`);
      }
    } else if (type === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataStart + length));
    } else if (type === "IEND") {
      if (length !== 0) throw new Error(`${name}: IEND with data`);
    }
    offset = dataStart + length + 4;
  }
  if (offset !== bytes.length) throw new Error(`${name}: trailing bytes after IEND`);
  if (seen[0] !== "IHDR" || seen[seen.length - 1] !== "IEND")
    throw new Error(`${name}: chunk order must start with IHDR and end with IEND`);
  if (idatParts.length !== 1) throw new Error(`${name}: expected exactly one IDAT chunk`);
  const raw = inflateStored(idatParts[0] ?? new Uint8Array());
  const expected = height * (width * 3 + 1);
  if (raw.length !== expected) throw new Error(`${name}: raw size ${raw.length} != ${expected}`);
  for (let row = 0; row < height; row++) {
    if (raw[row * (width * 3 + 1)] !== 0) throw new Error(`${name}: nonzero filter byte in row ${row}`);
  }
  return { name, width, height, raw };
}

function pixelColors(image: PngImage): Set<string> {
  const colors = new Set<string>();
  const stride = image.width * 3 + 1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const o = y * stride + 1 + x * 3;
      colors.add(`${image.raw[o] ?? 0},${image.raw[o + 1] ?? 0},${image.raw[o + 2] ?? 0}`);
    }
  }
  return colors;
}

const hasColor = (colors: Set<string>, rgb: readonly [number, number, number]): boolean =>
  colors.has(`${rgb[0]},${rgb[1]},${rgb[2]}`);

// Palette mirrored from the renderer for pixel-level assertions.
const CREAM: readonly [number, number, number] = [0xfa, 0xf7, 0xf0];
const PAGE_PAPER: readonly [number, number, number] = [0xf7, 0xf3, 0xea];
const INK: readonly [number, number, number] = [0x2b, 0x26, 0x22];
const TERRACOTTA: readonly [number, number, number] = [0xc9, 0x6f, 0x4a];
const PANEL_FILL: readonly [number, number, number] = [0xff, 0xfd, 0xf8];
const BUBBLE_FILL: readonly [number, number, number] = [0xf5, 0xe9, 0xd4];

// ---------------------------------------------------------------------------
// ZIP structure
// ---------------------------------------------------------------------------

describe("bookCbz ZIP structure", () => {
  test("writes a ZIP with the required signatures", () => {
    const bytes = bookCbz(makeSnapshot([makeSpread({ spreadNumber: 1 })]));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50); // PK\x03\x04
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).toContain("PK\u0001\u0002"); // central directory
    expect(text).toContain("PK\u0005\u0006"); // EOCD
  });

  test("stores every entry with method 0 and a passing CRC-32", () => {
    const bytes = bookCbz(
      makeSnapshot([makeSpread({ spreadNumber: 1 }), makeSpread({ spreadNumber: 2, pages: "single" })]),
    );
    // parseZip verifies per-entry signature, method, size and CRC-32.
    const entries = parseZip(bytes);
    expect(entries.size).toBe(4);
  });

  test("names entries ComicInfo.xml, cover and spreads in reading order", () => {
    const bytes = bookCbz(
      makeSnapshot([
        makeSpread({ spreadNumber: 1 }),
        makeSpread({ spreadNumber: 2, pages: "single" }),
        makeSpread({ spreadNumber: 3 }),
      ]),
    );
    expect([...parseZip(bytes).keys()]).toEqual([
      "ComicInfo.xml",
      "000-cover.png",
      "001-spread-01.png",
      "002-spread-02.png",
      "003-spread-03.png",
    ]);
  });

  test("the central directory declares every entry exactly once", () => {
    const bytes = bookCbz(
      makeSnapshot([makeSpread({ spreadNumber: 1 }), makeSpread({ spreadNumber: 2 })]),
    );
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = bytes.length - 22;
    expect(view.getUint16(eocd + 8, true)).toBe(4);
    expect(view.getUint16(eocd + 10, true)).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// ComicInfo.xml metadata
// ---------------------------------------------------------------------------

describe("ComicInfo.xml metadata", () => {
  test("carries required ComicRack 2.0 fields and namespaces", () => {
    const info = readPart(parseZip(bookCbz(makeSnapshot())), "ComicInfo.xml");
    expect(info.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(info).toContain(
      '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    );
    expect(info).toContain("<Title>The Test Book</Title>");
    expect(info).toContain("<PageCount>1</PageCount>");
    expect(info).toContain("<Format>Comic</Format>");
    expect(info).toContain("<Manga>No</Manga>");
    expect(info).toContain("<Pages>");
    expect(info).toContain("</Pages>");
    expect(info).toContain("</ComicInfo>");
    assertWellFormed(info);
  });

  test("omits optional fields unless provided and includes them when given", () => {
    const book = makeSnapshot();
    const bare = readPart(parseZip(bookCbz(book)), "ComicInfo.xml");
    expect(bare).not.toContain("<Series>");
    expect(bare).not.toContain("<Number>");
    expect(bare).not.toContain("<Writer>");
    expect(bare).not.toContain("<Summary>");

    const options: CbzOptions = {
      author: "Jane Writer",
      series: "Lantern Pier",
      volume: 3,
      summary: "A quiet story of tides.",
    };
    const rich = readPart(parseZip(bookCbz(book, options)), "ComicInfo.xml");
    expect(rich).toContain("<Series>Lantern Pier</Series>");
    expect(rich).toContain("<Number>3</Number>");
    expect(rich).toContain("<Writer>Jane Writer</Writer>");
    expect(rich).toContain("<Summary>A quiet story of tides.</Summary>");
    assertWellFormed(rich);
  });

  test("escapes XML specials and strips C0 control characters everywhere", () => {
    const book = makeSnapshot({ title: `Arena <script> & "quotes" 'today'` });
    const options: CbzOptions = {
      author: `A & B "the" 'writer'`,
      series: `<script>alert(1)</script>`,
      summary: `Bad\u000B<script> & "q" 'a'\u001Fend\ttab\nline`,
    };
    const info = readPart(parseZip(bookCbz(book, options)), "ComicInfo.xml");
    expect(info).not.toContain("<script>");
    expect(info).not.toContain("\u000B");
    expect(info).not.toContain("\u001F");
    expect(info).toContain("&lt;script&gt;");
    expect(info).toContain("&amp;");
    expect(info).toContain("&quot;");
    expect(info).toContain("&#39;");
    expect(info).toContain("Bad&lt;script&gt;");
    expect(info).toContain("end\ttab\nline");
    assertWellFormed(info);
  });

  test("PageCount equals the number of PNG pages in the archive", () => {
    const bytes = bookCbz(
      makeSnapshot([
        makeSpread({ spreadNumber: 1 }),
        makeSpread({ spreadNumber: 2 }),
        makeSpread({ spreadNumber: 3 }),
      ]),
    );
    const entries = parseZip(bytes);
    const info = readPart(entries, "ComicInfo.xml");
    expect(info).toContain("<PageCount>4</PageCount>");
    expect(pngEntries(entries).length).toBe(4);
  });

  test("Manga is No for LTR books and YesAndRightToLeft when any spread is RTL", () => {
    const ltr = readPart(
      parseZip(
        bookCbz(makeSnapshot([makeSpread({ spreadNumber: 1 }), makeSpread({ spreadNumber: 2 })])),
      ),
      "ComicInfo.xml",
    );
    expect(ltr).toContain("<Manga>No</Manga>");

    const rtl = readPart(
      parseZip(
        bookCbz(
          makeSnapshot([
            makeSpread({ spreadNumber: 1 }),
            makeSpread({ spreadNumber: 2, direction: "rtl" }),
          ]),
        ),
      ),
      "ComicInfo.xml",
    );
    expect(rtl).toContain("<Manga>YesAndRightToLeft</Manga>");
  });

  test("Pages list matches every PNG page with size and type", () => {
    const entries = parseZip(
      bookCbz(
        makeSnapshot([
          makeSpread({ spreadNumber: 1 }),
          makeSpread({ spreadNumber: 2, pages: "single" }),
        ]),
      ),
    );
    const info = readPart(entries, "ComicInfo.xml");
    expect(info.match(/<Page /g)?.length).toBe(3);
    const pngs = pngEntries(entries);
    expect(info).toContain(
      `<Page Image="0" ImageSize="${pngs[0]?.data.length}" ImageWidth="480" ImageHeight="640" Type="FrontCover"/>`,
    );
    expect(info).toContain(
      `<Page Image="1" ImageSize="${pngs[1]?.data.length}" ImageWidth="640" ImageHeight="440" Type="Story" DoublePage="true"/>`,
    );
    expect(info).toContain(
      `<Page Image="2" ImageSize="${pngs[2]?.data.length}" ImageWidth="480" ImageHeight="640" Type="Story"/>`,
    );
    assertWellFormed(info);
  });
});

// ---------------------------------------------------------------------------
// PNG page images
// ---------------------------------------------------------------------------

describe("PNG page images", () => {
  test("every page is a spec-compliant PNG (signature, chunk CRCs, IHDR, stored IDAT, Adler-32, IEND)", () => {
    const bytes = bookCbz(
      makeSnapshot([
        makeSpread({ spreadNumber: 1 }),
        makeSpread({ spreadNumber: 2, pages: "single" }),
        makeSpread({ spreadNumber: 3 }),
      ]),
    );
    const pages = pngEntries(parseZip(bytes));
    expect(pages.length).toBe(4);
    for (const page of pages) parsePng(page.data, page.name); // throws on any violation
  });

  test("cover renders at 480x640, single spreads at 480x640, double spreads at 640x440", () => {
    const bytes = bookCbz(
      makeSnapshot([makeSpread({ spreadNumber: 1 }), makeSpread({ spreadNumber: 2, pages: "single" })]),
    );
    const pages = pngEntries(parseZip(bytes)).map((page) => parsePng(page.data, page.name));
    const cover = pages.find((page) => page.name === "000-cover.png");
    expect(cover?.width).toBe(480);
    expect(cover?.height).toBe(640);
    const double = pages.find((page) => page.name === "001-spread-01.png");
    expect(double?.width).toBe(640);
    expect(double?.height).toBe(440);
    const single = pages.find((page) => page.name === "002-spread-02.png");
    expect(single?.width).toBe(480);
    expect(single?.height).toBe(640);
  });

  test("cover is rendered, not blank: cream paper, ink border, accent band and title pixels", () => {
    const bytes = bookCbz(makeSnapshot({ title: "Lantern Pier" }));
    const cover = parsePng(pngEntries(parseZip(bytes))[0]?.data ?? new Uint8Array(), "000-cover.png");
    const colors = pixelColors(cover);
    expect(colors.size).toBeGreaterThanOrEqual(4);
    expect(hasColor(colors, CREAM)).toBe(true);
    expect(hasColor(colors, INK)).toBe(true);
    expect(hasColor(colors, TERRACOTTA)).toBe(true);
  });

  test("spread pages render panels, lettering, gutter shading and guides as distinct pixels", () => {
    const bytes = bookCbz(makeSnapshot([makeSpread({ spreadNumber: 1 })]));
    const page = parsePng(pngEntries(parseZip(bytes))[1]?.data ?? new Uint8Array(), "001-spread-01.png");
    const colors = pixelColors(page);
    expect(colors.size).toBeGreaterThanOrEqual(10);
    expect(hasColor(colors, PAGE_PAPER)).toBe(true);
    expect(hasColor(colors, PANEL_FILL)).toBe(true);
    expect(hasColor(colors, BUBBLE_FILL)).toBe(true);
    expect(hasColor(colors, INK)).toBe(true);
    expect(hasColor(colors, TERRACOTTA)).toBe(true);
  });

  test("non-ASCII titles fall back to a box glyph without corrupting the image", () => {
    const bytes = bookCbz(makeSnapshot({ title: "Résumé 🌟 Café" }));
    const cover = parsePng(pngEntries(parseZip(bytes))[0]?.data ?? new Uint8Array(), "000-cover.png");
    const colors = pixelColors(cover);
    expect(hasColor(colors, CREAM)).toBe(true);
    expect(hasColor(colors, INK)).toBe(true); // fallback boxes still draw ink
  });

  test("a maximum-length title still renders a valid cover", () => {
    const bytes = bookCbz(makeSnapshot({ title: "A".repeat(140) }));
    const cover = parsePng(pngEntries(parseZip(bytes))[0]?.data ?? new Uint8Array(), "000-cover.png");
    expect(cover.width).toBe(480);
    expect(pixelColors(cover).size).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// Spread ordering and edge cases
// ---------------------------------------------------------------------------

describe("spread ordering and edge cases", () => {
  test("orders spreads by spreadNumber regardless of input order", () => {
    const bytes = bookCbz(
      makeSnapshot([
        makeSpread({ spreadNumber: 3, pages: "double" }),
        makeSpread({ spreadNumber: 1, pages: "single" }),
        makeSpread({ spreadNumber: 2, pages: "double" }),
      ]),
    );
    const pages = pngEntries(parseZip(bytes)).map((page) => parsePng(page.data, page.name));
    // The single (portrait) spread is spreadNumber 1, so it must be page 001.
    expect(pages[1]?.name).toBe("001-spread-01.png");
    expect(pages[1]?.width).toBe(480);
    expect(pages[1]?.height).toBe(640);
    expect(pages[2]?.name).toBe("002-spread-02.png");
    expect(pages[2]?.width).toBe(640);
    expect(pages[3]?.name).toBe("003-spread-03.png");
    expect(pages[3]?.width).toBe(640);
  });

  test("breaks spreadNumber ties by id ascending", () => {
    const bytes = bookCbz(
      makeSnapshot([
        makeSpread({ id: "30000000-0000-4000-8000-00000000000b", spreadNumber: 2, pages: "double" }),
        makeSpread({ id: "30000000-0000-4000-8000-00000000000a", spreadNumber: 2, pages: "single" }),
      ]),
    );
    const pages = pngEntries(parseZip(bytes)).map((page) => parsePng(page.data, page.name));
    // "...0000a" < "...0000b", so the single (portrait) spread comes first.
    expect(pages[1]?.name).toBe("001-spread-01.png");
    expect(pages[1]?.width).toBe(480);
    expect(pages[2]?.name).toBe("002-spread-02.png");
    expect(pages[2]?.width).toBe(640);
  });

  test("a book without spreads still publishes a cover-only archive", () => {
    for (const book of [makeSnapshot(), makeSnapshot({ spreads: [] })]) {
      const entries = parseZip(bookCbz(book));
      expect([...entries.keys()]).toEqual(["ComicInfo.xml", "000-cover.png"]);
      const info = readPart(entries, "ComicInfo.xml");
      expect(info).toContain("<PageCount>1</PageCount>");
      expect(info).toContain("<Manga>No</Manga>");
      assertWellFormed(info);
      parsePng(pngEntries(entries)[0]?.data ?? new Uint8Array(), "000-cover.png");
    }
  });
});

// ---------------------------------------------------------------------------
// Determinism and performance
// ---------------------------------------------------------------------------

describe("determinism and performance", () => {
  test("repeated calls produce byte-for-byte identical archives", () => {
    const book = makeSnapshot([makeSpread({ spreadNumber: 1 }), makeSpread({ spreadNumber: 2 })]);
    const options: CbzOptions = { author: "Jane Writer", series: "Lantern Pier", volume: 1 };
    const first = bookCbz(book, options);
    const second = bookCbz(book, options);
    expect(first).toEqual(second);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  test("input array order does not affect the archive bytes", () => {
    const a = makeSpread({ spreadNumber: 1, pages: "single" });
    const b = makeSpread({ spreadNumber: 2, pages: "double" });
    const forward = bookCbz(makeSnapshot([a, b]));
    const reversed = bookCbz(makeSnapshot([b, a]));
    expect(Buffer.from(forward).equals(Buffer.from(reversed))).toBe(true);
  });

  test("builds a 10-spread archive well under 500ms", () => {
    const book = makeSnapshot(
      Array.from({ length: 10 }, (_, index) => makeSpread({ spreadNumber: index + 1 })),
    );
    bookCbz(book); // warm-up build
    const start = Date.now();
    const bytes = bookCbz(book);
    const elapsed = Date.now() - start;
    expect(bytes.length).toBeGreaterThan(1_000_000);
    expect(elapsed).toBeLessThan(500);
  });
});

describe("storyboard proof content", () => {
  test("each dialogue edit changes the lettering pixels on the matching spread", () => {
    const spread = makeSpread({ spreadNumber: 1 });
    const render = (text: string) => {
      const lettering = spread.lettering.map((item) => ({ ...item, text }));
      return pngEntries(parseZip(bookCbz(makeSnapshot([{ ...spread, lettering }]))))[1]?.data;
    };
    const first = render("Every envelope holds a street we lost.");
    const second = render("Pas de lettre pour Zoé.");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first && second && Buffer.compare(first, second)).not.toBe(0);
  });
  test("a spread with dangerous geometry fails before any image buffers or loops", () => {
    const spread = makeSpread({ spreadNumber: 1 });
    spread.page.trim.width = 1e-100;
    spread.page.gutter = 1e15;
    expect(() => bookCbz(makeSnapshot([spread]))).toThrow(/geometry/i);
  });
});

test("storyboard preflight explains missing spreads, unsupported glyphs and overflow", () => {
  expect(cbzUnsupported(makeSnapshot())).toMatch(/spread/i);
  const book = makeSnapshot([makeSpread({ spreadNumber: 1 })]);
  expect(cbzUnsupported(book)).toBeNull();
  const letter = book.spreads?.[0]?.lettering[0];
  if (!letter) throw Error("no lettering");
  letter.text = "Mira’s discovery — in Montréal.";
  expect(cbzUnsupported(book)).toBeNull();
  letter.text = "字";
  expect(cbzUnsupported(book)).toMatch(/display/);
  letter.text = "a".repeat(1000);
  expect(cbzUnsupported(book)).toMatch(/fit/);
});

test("cbzLetteringIssue matches export preflight for picture-book spreads", () => {
  const spread = makeSpread({ spreadNumber: 1 });
  spread.kind = "picture-book";
  spread.page.trim = { width: 420, height: 280 };
  const bounds = { x: 18, y: 24, width: 90, height: 28 };
  const tooLong = cbzLetteringIssue(spread, {
    bounds,
    text: "Every envelope holds a street we lost.",
  });
  expect(tooLong).toMatch(/Lettering will not fit on spread 1/);
  expect(
    cbzLetteringIssue(spread, {
      bounds,
      text: "Every envelope hides a street.",
    }),
  ).toBeNull();
  expect(
    cbzLetteringIssue(spread, {
      bounds,
      text: "字",
    }),
  ).toMatch(/display/);
  expect(
    cbzLetteringIssue(spread, {
      bounds: { x: 400, y: 24, width: 40, height: 28 },
      text: "Hi.",
    }),
  ).toMatch(/fit/);
});

test("bookCbz composites stacked translucent RGBA artwork layers deterministically", () => {
  const spread = makeSpread({ spreadNumber: 1 });
  const panel = spread.panels[0];
  if (!panel) throw Error("no panel");
  const baseHash = `sha256:${"a".repeat(64)}`;
  const overlayHash = `sha256:${"b".repeat(64)}`;
  const baseAssetId = crypto.randomUUID();
  const overlayAssetId = crypto.randomUUID();
  const rights = {
    status: "cleared" as const,
    holder: "Author",
    license: "Author original",
    commercialUse: true,
    territories: ["worldwide"],
    attributionRequired: false,
    attributionText: null,
  };
  spread.assets.push(
    {
      id: baseAssetId,
      kind: "artwork",
      label: "Harbor Dusk",
      mediaType: "image/png",
      dimensions: { widthPx: 4, heightPx: 4 },
      source: { origin: "author-original", contentHash: baseHash, creator: "Author" },
      rights,
    },
    {
      id: overlayAssetId,
      kind: "artwork",
      label: "Transparent Overlay",
      mediaType: "image/png",
      dimensions: { widthPx: 4, heightPx: 4 },
      source: { origin: "author-original", contentHash: overlayHash, creator: "Author" },
      rights,
    },
  );
  spread.layers.push(
    {
      id: crypto.randomUUID(),
      name: "Harbor Dusk",
      kind: "background",
      panelId: panel.id,
      zIndex: 1,
      visible: true,
      opacity: 1,
      assetId: baseAssetId,
      canonEntityIds: [],
    },
    {
      id: crypto.randomUUID(),
      name: "Transparent Overlay",
      kind: "foreground",
      panelId: panel.id,
      zIndex: 2,
      visible: true,
      opacity: 1,
      assetId: overlayAssetId,
      canonEntityIds: [],
    },
  );

  // Base layer is solid cobalt [28, 75, 130]; overlay is fully transparent on top half
  // and opaque gold [240, 180, 40] on bottom half so both colors must survive compositing.
  const cobalt: readonly [number, number, number] = [0x1c, 0x4b, 0x82];
  const gold: readonly [number, number, number] = [0xf0, 0xb4, 0x28];
  const baseRgba = new Uint8Array(4 * 4 * 4);
  const overlayRgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < baseRgba.length; i += 4) {
    baseRgba[i] = cobalt[0];
    baseRgba[i + 1] = cobalt[1];
    baseRgba[i + 2] = cobalt[2];
    baseRgba[i + 3] = 255;
    const isBottom = i >= baseRgba.length / 2;
    overlayRgba[i] = gold[0];
    overlayRgba[i + 1] = gold[1];
    overlayRgba[i + 2] = gold[2];
    overlayRgba[i + 3] = isBottom ? 255 : 0;
  }
  const artworks = new Map([
    [baseHash, { width: 4, height: 4, rgba: baseRgba }],
    [overlayHash, { width: 4, height: 4, rgba: overlayRgba }],
  ]);

  const book = makeSnapshot([spread]);
  const bare = bookCbz(book);
  const first = bookCbz(book, { artworks });
  const second = bookCbz(book, { artworks });

  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  expect(Buffer.from(first).equals(Buffer.from(bare))).toBe(false);
  const page = parsePng(pngEntries(parseZip(first))[1]?.data ?? new Uint8Array(), "001-spread-01.png");
  const colors = pixelColors(page);
  expect(hasColor(colors, cobalt)).toBe(true); // upper layer's transparent region preserved lower layer!
  expect(hasColor(colors, gold)).toBe(true);

  // Desktop CBZ preflight honestly flags visible WebP layers before opening a Save dialog.
  const webpSpread = makeSpread({ spreadNumber: 2 });
  const webpAssetId = crypto.randomUUID();
  webpSpread.assets.push({
    id: webpAssetId,
    kind: "artwork",
    label: "WebP Art",
    mediaType: "image/webp",
    dimensions: { widthPx: 4, heightPx: 4 },
    source: { origin: "author-original", contentHash: `sha256:${"c".repeat(64)}`, creator: "Author" },
    rights,
  });
  webpSpread.layers.push({
    id: crypto.randomUUID(),
    name: "WebP Layer",
    kind: "background",
    panelId: webpSpread.panels[0]?.id ?? null,
    zIndex: 1,
    visible: true,
    opacity: 1,
    assetId: webpAssetId,
    canonEntityIds: [],
  });
  const webpBook = makeSnapshot([webpSpread]);
  expect(cbzUnsupported(webpBook)).toBeNull();
  expect(cbzUnsupported(webpBook, { desktop: true })).toMatch(/WebP.*spread 2/i);
});
