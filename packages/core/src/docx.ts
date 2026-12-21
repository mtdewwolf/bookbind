import { type Manuscript, wordCount } from "./index";
import type { Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Microsoft Word OOXML (.docx) publisher.
//
// Pure and deterministic: for a given snapshot every function below returns
// the same result. Nothing here reads the clock, the network or the file
// system, and nothing mutates its input. The DOCX builder writes a zero-
// dependency STORE (compression method 0) ZIP archive so the same snapshot
// always yields byte-identical output.
// ---------------------------------------------------------------------------

export type DocxOptions = { author?: string; subtitle?: string };

// ---------------------------------------------------------------------------
// XML 1.0 safety
// ---------------------------------------------------------------------------

/** Strips XML 1.0-invalid C0 control characters (keeps \t and \n) before
 *  escaping `&`, `<`, `>`, `"` and `'`. */
function escapeXml(value: string): string {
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

function sceneLabel(index: number, title: string): string {
  return `Scene ${sceneNumber(index)} — ${title}`;
}

function totalWords(book: Snapshot): number {
  let words = 0;
  for (const scene of book.scenes) words += wordCount(scene.doc.text);
  return words;
}

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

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
  if (total > 0xffffffff) throw new Error("DOCX archive exceeds 4 GiB ZIP32 limit.");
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

// ---------------------------------------------------------------------------
// WordprocessingML rendering
// ---------------------------------------------------------------------------

/** A single paragraph with the given style id and escaped text. */
function paragraph(style: string, text: string): string {
  return (
    `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>` +
    `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
  );
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Renders a manuscript into `<w:p>` paragraphs of escaped `<w:r>` runs.
 *  Blank lines (`\n\n+`) become paragraph breaks, single newlines become
 *  `<w:br/>` line breaks, and overlapping bold/italic marks are split into
 *  atomic style runs so the output is never mis-nested. */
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
          out += "</w:p>";
          paragraphOpen = false;
        }
      } else {
        if (!paragraphOpen) {
          out += "<w:p>";
          paragraphOpen = true;
        }
        out += "<w:r><w:br/></w:r>";
      }
      cursor = end;
      continue;
    }
    if (!paragraphOpen) {
      out += "<w:p>";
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
    out += "<w:r>";
    if (boldHere || italicHere) {
      out += "<w:rPr>";
      if (boldHere) out += "<w:b/>";
      if (italicHere) out += "<w:i/>";
      out += "</w:rPr>";
    }
    out += `<w:t xml:space="preserve">${escapeXml(text.slice(cursor, end))}</w:t>`;
    out += "</w:r>";
    cursor = end;
  }
  if (paragraphOpen) out += "</w:p>";
  return out;
}

// ---------------------------------------------------------------------------
// OOXML package parts
// ---------------------------------------------------------------------------

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>
`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>
`;

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>
`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults>
<w:rPrDefault>
<w:rPr>
<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Georgia" w:cs="Georgia"/>
<w:sz w:val="24"/>
<w:szCs w:val="24"/>
</w:rPr>
</w:rPrDefault>
<w:pPrDefault>
<w:pPr>
<w:spacing w:after="160" w:line="360" w:lineRule="auto"/>
</w:pPr>
</w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
<w:name w:val="Normal"/>
<w:qFormat/>
</w:style>
<w:style w:type="paragraph" w:styleId="Title">
<w:name w:val="Title"/>
<w:basedOn w:val="Normal"/>
<w:next w:val="Normal"/>
<w:qFormat/>
<w:pPr>
<w:spacing w:before="240" w:after="240"/>
<w:jc w:val="center"/>
</w:pPr>
<w:rPr>
<w:b/>
<w:sz w:val="56"/>
<w:szCs w:val="56"/>
</w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Subtitle">
<w:name w:val="Subtitle"/>
<w:basedOn w:val="Normal"/>
<w:next w:val="Normal"/>
<w:qFormat/>
<w:pPr>
<w:jc w:val="center"/>
</w:pPr>
<w:rPr>
<w:i/>
<w:color w:val="6B6256"/>
<w:sz w:val="28"/>
<w:szCs w:val="28"/>
</w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Heading1">
<w:name w:val="heading 1"/>
<w:basedOn w:val="Normal"/>
<w:next w:val="Normal"/>
<w:qFormat/>
<w:pPr>
<w:keepNext/>
<w:spacing w:before="360" w:after="200"/>
</w:pPr>
<w:rPr>
<w:b/>
<w:sz w:val="32"/>
<w:szCs w:val="32"/>
</w:rPr>
</w:style>
</w:styles>
`;

function coreXml(book: Snapshot, options: DocxOptions | undefined): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `<dc:title>${escapeXml(book.project.title)}</dc:title>`,
    `<dc:creator>${escapeXml(options?.author ?? "")}</dc:creator>`,
    `<dcterms:created xsi:type="dcterms:W3CDTF">${isoDateTime(book.project.createdAt)}</dcterms:created>`,
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${isoDateTime(book.project.updatedAt)}</dcterms:modified>`,
    "</cp:coreProperties>",
  ].join("\n");
}

function documentXml(book: Snapshot, options: DocxOptions | undefined, words: number): string {
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    "<w:body>",
    paragraph("Title", book.project.title),
  ];
  if (options?.subtitle) parts.push(paragraph("Subtitle", options.subtitle));
  if (options?.author) parts.push(paragraph("Subtitle", options.author));
  parts.push(paragraph("Subtitle", `${book.project.format} · ${thousands(words)} words`));

  for (const [index, scene] of book.scenes.entries()) {
    parts.push(paragraph("Heading1", sceneLabel(index, scene.title)));
    parts.push(renderSceneBody(scene.doc));
  }

  parts.push("<w:sectPr>");
  parts.push('<w:pgSz w:w="12240" w:h="15840"/>');
  parts.push(
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>',
  );
  parts.push("</w:sectPr>");
  parts.push("</w:body>");
  parts.push("</w:document>");
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function bookDocx(book: Snapshot, options?: DocxOptions): Uint8Array {
  const dos = dosDateTime(book.project.updatedAt);
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: encode(CONTENT_TYPES) },
    { name: "_rels/.rels", data: encode(RELS) },
    { name: "word/_rels/document.xml.rels", data: encode(DOCUMENT_RELS) },
    { name: "docProps/core.xml", data: encode(coreXml(book, options)) },
    { name: "word/styles.xml", data: encode(STYLES) },
    { name: "word/document.xml", data: encode(documentXml(book, options, totalWords(book))) },
  ];
  return buildZip(entries, dos);
}
