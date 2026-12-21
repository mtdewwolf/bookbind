import { expect, test } from "bun:test";
import { bookEpub, bookHtml, preflightBook, preflightCheck, publicationPreflight } from "./export";
import type { Canon, Manuscript } from "./index";
import type { Snapshot } from "./protocol";
import { snapshot } from "./protocol";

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
    updatedAt?: number;
    scenes?: ReturnType<typeof scene>[];
    canon?: Canon[];
    changes?: unknown[];
    exceptions?: unknown[];
  } = {},
): Snapshot {
  return snapshot.parse({
    project: {
      id: crypto.randomUUID(),
      title: options.title ?? "The Test Book",
      format: "Novel" as const,
      createdAt: 0,
      updatedAt: options.updatedAt ?? 0,
    },
    threads: [],
    messages: [],
    runs: [],
    canon: options.canon ?? [],
    changes: options.changes ?? [],
    exceptions: options.exceptions ?? [],
    voice: { preferences: "", sample: "" },
    scenes: options.scenes ?? [],
    revisions: [],
    sequence: 0,
  });
}

function character(name: string, status: Canon["status"], facts: Canon["facts"]): Canon {
  return {
    id: crypto.randomUUID(),
    version: 1,
    status,
    sourceId: null,
    createdAt: 0,
    origin: "author",
    kind: "character",
    name,
    description: "A character.",
    facts,
    quote: name,
  };
}

function pendingChange(sceneId: string) {
  return {
    id: crypto.randomUUID(),
    sceneId,
    baseId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    createdAt: 0,
    diagnostic: {
      entityId: crypto.randomUUID(),
      version: 1,
      key: "eyes",
      from: 0,
      to: 5,
      actual: "green",
      expected: "blue",
      evidence: "Mira had green eyes.",
      message: "Mira — canon eye color is “blue”, but the text says “green”.",
      resolution: "Replace “green” with “blue”.",
      severity: "warning",
      confidence: 0.95,
    },
    replacement: "blue",
    rationale: "Match canon.",
    status: "pending",
    decidedAt: null,
  };
}

// ---------------------------------------------------------------------------
// Well-formedness checks (Bun has no DOMParser)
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

function assertMarkupNesting(html: string): void {
  const stack: string[] = [];
  for (const match of html.matchAll(/<\/?(?:strong|em)>/g)) {
    const token = match[0] ?? "";
    if (token.startsWith("</")) {
      const open = stack.pop();
      if (open !== token.slice(2, -1)) throw new Error(`mis-nested markup near ${token}`);
    } else {
      stack.push(token.slice(1, -1));
    }
  }
  if (stack.length > 0) throw new Error(`unclosed markup: ${stack.join(",")}`);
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

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

test("an empty book is not ready and reports the missing-scenes error", () => {
  const result = preflightBook(makeSnapshot());
  expect(result.ready).toBe(false);
  expect(result.sceneCount).toBe(0);
  expect(result.errorCount).toBeGreaterThanOrEqual(1);
  expect(result.checks).toContainEqual(
    expect.objectContaining({
      severity: "error",
      detail: "Add at least one scene before publishing.",
    }),
  );
});

test("a whitespace-only scene produces a warning carrying its sceneId", () => {
  const s = scene({ title: "Blank", text: "   " });
  const result = preflightBook(makeSnapshot({ scenes: [s] }));
  expect(result.sceneCount).toBe(1);
  expect(result.ready).toBe(true);
  expect(result.warningCount).toBeGreaterThanOrEqual(1);
  expect(result.checks).toContainEqual(
    expect.objectContaining({ severity: "warning", sceneId: s.sceneId }),
  );
});

test("locked-canon continuity errors block publishing", () => {
  const text = "Mira's eyes were green.";
  const mira = character("Mira", "locked", [{ key: "eyes", value: "blue" }]);
  const s = scene({ title: "One", text });
  const result = preflightBook(makeSnapshot({ scenes: [s], canon: [mira] }));
  expect(result.ready).toBe(false);
  expect(result.errorCount).toBeGreaterThanOrEqual(1);
  expect(result.checks).toContainEqual(expect.objectContaining({ severity: "error" }));
});

test("approved-canon continuity conflicts surface as warnings, not errors", () => {
  const text = "Mira's eyes were green.";
  const mira = character("Mira", "approved", [{ key: "eyes", value: "blue" }]);
  const s = scene({ title: "One", text });
  const result = preflightBook(makeSnapshot({ scenes: [s], canon: [mira] }));
  expect(result.ready).toBe(true);
  expect(result.errorCount).toBe(0);
  expect(result.warningCount).toBeGreaterThanOrEqual(1);
  expect(result.checks).toContainEqual(expect.objectContaining({ severity: "warning" }));
});

test("an intentional exception clears a locked-canon preflight error", () => {
  const text = "Mira's eyes were green.";
  const mira = character("Mira", "locked", [{ key: "eyes", value: "blue" }]);
  const s = scene({ title: "One", text });
  const exception = {
    id: crypto.randomUUID(),
    sceneId: s.sceneId,
    baseId: s.id,
    from: text.indexOf("green"),
    entityId: mira.id,
    version: mira.version,
    reason: "Deliberate disguise.",
    createdAt: 0,
  };
  const result = preflightBook(makeSnapshot({ scenes: [s], canon: [mira], exceptions: [exception] }));
  expect(result.ready).toBe(true);
  expect(result.errorCount).toBe(0);
});

test("pending AI changes warn about unreviewed proposals", () => {
  const s = scene({ title: "One", text: "Mira had blue eyes." });
  const result = preflightBook(makeSnapshot({ scenes: [s], changes: [pendingChange(s.sceneId)] }));
  expect(result.warningCount).toBeGreaterThanOrEqual(1);
  expect(result.checks).toContainEqual(
    expect.objectContaining({
      severity: "warning",
      detail: "Review pending proposed changes before publishing.",
    }),
  );
});

test("a clean book is ready with no issues", () => {
  const s = scene({ title: "One", text: "Mira had blue eyes and green hair." });
  const result = preflightBook(makeSnapshot({ scenes: [s] }));
  expect(result.ready).toBe(true);
  expect(result.errorCount).toBe(0);
  expect(result.warningCount).toBe(0);
  expect(result.wordCount).toBe(7);
});

test("preflight schemas reject malformed checks and accept valid results", () => {
  expect(
    preflightCheck.safeParse({
      id: "x",
      severity: "fatal",
      title: "t",
      detail: "d",
      sceneId: null,
    }).success,
  ).toBe(false);
  const valid = {
    ready: true,
    wordCount: 0,
    sceneCount: 1,
    errorCount: 0,
    warningCount: 0,
    checks: [
      {
        id: "empty-scene",
        severity: "warning",
        title: "Empty scene",
        detail: "This scene has no text.",
        sceneId: crypto.randomUUID(),
      },
    ],
  };
  expect(publicationPreflight.safeParse(valid).success).toBe(true);
});

// ---------------------------------------------------------------------------
// HTML book
// ---------------------------------------------------------------------------

test("bookHtml renders a complete document with a title page and word count", () => {
  const s = scene({ title: "Chapter One", text: "One two three." });
  const html = bookHtml(makeSnapshot({ scenes: [s] }), {
    subtitle: "A quiet story",
    author: "Jane Writer",
  });
  expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
  expect(html).toContain('<html lang="en">');
  expect(html).toContain('<h1 class="title">The Test Book</h1>');
  expect(html).toContain('<p class="subtitle">A quiet story</p>');
  expect(html).toContain('<p class="author">Jane Writer</p>');
  expect(html).toContain("Novel · 3 words");
  expect(html).toContain('<section id="scene-001" class="scene">');
  expect(html).toContain("<h2>Scene 01 — Chapter One</h2>");
  expect(html).toContain("<p>One two three.</p>");
});

test("bookHtml emits a navigable table of contents by default and respects includeToc", () => {
  const scenes = [scene({ title: "One", text: "a" }), scene({ title: "Two", text: "b" })];
  const withToc = bookHtml(makeSnapshot({ scenes }));
  expect(withToc).toContain('<nav class="toc"');
  expect(withToc).toContain('<a href="#scene-001">');
  expect(withToc).toContain('<a href="#scene-002">');

  const withoutToc = bookHtml(makeSnapshot({ scenes }), { includeToc: false });
  expect(withoutToc).not.toContain('<nav class="toc"');
});

test("overlapping bold and italic marks produce properly nested tags", () => {
  const s = scene({
    title: "Marks",
    text: "abcdefgh",
    marks: [
      { type: "bold", from: 0, to: 5 },
      { type: "italic", from: 3, to: 8 },
    ],
  });
  const html = bookHtml(makeSnapshot({ scenes: [s] }));
  expect(html).toContain("<p><strong>abc</strong><strong><em>de</em></strong><em>fgh</em></p>");
  assertMarkupNesting(html);
  expect(html).not.toContain("<strong><em></strong></em>");
});

test("bookHtml escapes script, images, quotes, ampersands and apostrophes", () => {
  const s = scene({
    title: "<b>Chapter</b>",
    text: "<script>alert(1)</script> <img src=x onerror=alert(2)> & \"quoted\" 'single'",
  });
  const html = bookHtml(makeSnapshot({ scenes: [s] }), {
    subtitle: "<script>alert(3)</script>",
    author: "A & B",
  });
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&lt;img");
  expect(html).toContain("&amp;");
  expect(html).toContain("&quot;");
  expect(html).toContain("&#39;");
});

test("bookHtml preserves emoji and uses UTF-16 mark offsets", () => {
  const s = scene({
    title: "Emoji",
    text: "🌟Hello🌟",
    marks: [{ type: "bold", from: 2, to: 7 }],
  });
  const html = bookHtml(makeSnapshot({ scenes: [s] }));
  expect(html).toContain("<p>🌟<strong>Hello</strong>🌟</p>");
});

// ---------------------------------------------------------------------------
// EPUB
// ---------------------------------------------------------------------------

test("bookEpub writes a ZIP with the required signatures", () => {
  const bytes = bookEpub(makeSnapshot({ scenes: [scene({ title: "One", text: "Hi" })] }));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x04034b50); // PK\x03\x04
  const text = new TextDecoder("latin1").decode(bytes);
  expect(text).toContain("PK\u0001\u0002");
  expect(text).toContain("PK\u0005\u0006");
});

test("mimetype is the first entry, stored uncompressed with no extra field", () => {
  const bytes = bookEpub(makeSnapshot({ scenes: [scene({ title: "One", text: "Hi" })] }));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x04034b50);
  expect(view.getUint16(8, true)).toBe(0); // method = store
  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  expect(extraLength).toBe(0);
  const name = new TextDecoder().decode(bytes.subarray(30, 30 + nameLength));
  expect(name).toBe("mimetype");
  const dataStart = 30 + nameLength;
  expect(new TextDecoder().decode(bytes.subarray(dataStart, dataStart + 20))).toBe(
    "application/epub+zip",
  );
});

test("every ZIP entry parses, uses method 0, and passes its CRC-32", () => {
  const scenes = [
    scene({ title: "Chapter One", text: "Hello, world!\n\nSecond paragraph.", marks: [] }),
    scene({ title: "Chapter Two & <More>", text: "It's a <script> & test." }),
  ];
  const bytes = bookEpub(makeSnapshot({ scenes }));
  const entries = parseZip(bytes);
  for (const name of [
    "mimetype",
    "META-INF/container.xml",
    "OEBPS/content.opf",
    "OEBPS/nav.xhtml",
    "OEBPS/styles.css",
    "OEBPS/title.xhtml",
    "OEBPS/scene-001.xhtml",
    "OEBPS/scene-002.xhtml",
  ]) {
    expect(entries.has(name)).toBe(true);
  }
});

test("the EPUB package documents are well-formed and XML-escaped", () => {
  const scenes = [
    scene({ title: "Chapter One", text: "Hello, world!" }),
    scene({ title: "Chapter Two & <More>", text: "It's a <script> & test." }),
  ];
  const bytes = bookEpub(makeSnapshot({ scenes, title: "The Test Book", updatedAt: 0 }), {
    subtitle: "A quiet story",
    author: "Jane Writer",
  });
  const entries = parseZip(bytes);

  const container = new TextDecoder().decode(entries.get("META-INF/container.xml"));
  expect(container).toContain("OEBPS/content.opf");
  assertWellFormed(container);

  const opf = new TextDecoder().decode(entries.get("OEBPS/content.opf"));
  expect(opf).toContain("dc:identifier");
  expect(opf).toContain("dc:title");
  expect(opf).toContain("dc:creator");
  expect(opf).toContain("<dc:language>en</dc:language>");
  expect(opf).toContain("dcterms:modified");
  expect(opf).toContain("<manifest>");
  expect(opf).toContain("<spine>");
  assertWellFormed(opf);

  const nav = new TextDecoder().decode(entries.get("OEBPS/nav.xhtml"));
  expect(nav).toContain('<nav epub:type="toc"');
  expect(nav).toContain('href="scene-001.xhtml"');
  assertWellFormed(nav);

  const title = new TextDecoder().decode(entries.get("OEBPS/title.xhtml"));
  expect(title).toContain("Jane Writer");
  assertWellFormed(title);

  const second = new TextDecoder().decode(entries.get("OEBPS/scene-002.xhtml"));
  expect(second).not.toContain("<script>");
  expect(second).toContain("&lt;script&gt;");
  expect(second).toContain("&amp;");
  expect(second).toContain("&#39;");
  assertWellFormed(second);
});

test("bookEpub is deterministic byte-for-byte for the same snapshot", () => {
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
  const first = bookEpub(book, { author: "Jane Writer", subtitle: "A quiet story" });
  const second = bookEpub(book, { author: "Jane Writer", subtitle: "A quiet story" });
  expect(first).toEqual(second);
  expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
});

test("bookHtml and bookEpub strip XML-invalid C0 control characters while preserving tabs and newlines", () => {
  const s = scene({
    title: "Control\x0BTest",
    text: "Alpha\x0BBeta\x1FGamma\tDelta\nEpsilon",
  });
  const book = makeSnapshot({ scenes: [s] });
  const html = bookHtml(book);
  expect(html).not.toContain("\x0B");
  expect(html).not.toContain("\x1F");
  expect(html).toContain("AlphaBetaGamma\tDelta");

  const epub = bookEpub(book);
  const parsed = parseZip(epub);
  const chapter = new TextDecoder().decode(parsed.get("OEBPS/scene-001.xhtml"));
  expect(chapter).not.toContain("\x0B");
  expect(chapter).not.toContain("\x1F");
  assertWellFormed(chapter);
});

test("bookHtml and bookEpub preserve astral emoji when a mark boundary lands mid-surrogate-pair", () => {
  const s = scene({
    title: "Astral Split",
    text: "Start 😀 end 🎉 tail",
    marks: [
      { type: "bold", from: 0, to: 7 },
      { type: "italic", from: 7, to: 13 },
    ],
  });
  const book = makeSnapshot({ scenes: [s] });
  const html = bookHtml(book);
  expect(html).not.toContain("\uFFFD");
  expect(html).toContain("<strong>Start 😀</strong>");
  expect(html).toContain("🎉");

  const chapter = new TextDecoder().decode(parseZip(bookEpub(book)).get("OEBPS/scene-001.xhtml"));
  expect(chapter).not.toContain("\uFFFD");
  expect(chapter).toContain("<strong>Start 😀</strong>");
  assertWellFormed(chapter);
});
