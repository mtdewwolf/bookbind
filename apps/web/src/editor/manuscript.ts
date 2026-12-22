import type { Manuscript } from "@bookbind/core";
import type { JSONContent } from "@tiptap/core";
import { Fragment, type Mark, type Node as ProseMirrorNode, type Schema, Slice } from "@tiptap/pm/model";

export type ManuscriptMark = Manuscript["marks"][number];
export type ManuscriptMarkType = ManuscriptMark["type"];

export type PmRange = {
  from: number;
  to: number;
};

type NormalizedMark = {
  type: ManuscriptMarkType;
  from: number;
  to: number;
};

type ParagraphSpan = {
  textStart: number;
  textEnd: number;
  pmStart: number;
  pmEnd: number;
};

/**
 * Strips NUL bytes and normalizes CRLF / CR line endings to LF so pasted or
 * external plain text always conforms to `@bookbind/core`'s manuscript rules.
 */
export function sanitizePlainText(raw: string): string {
  if (!raw) return "";
  return raw.replace(/\r\n?/g, "\n").replace(/\0/g, "");
}

function collectNormalizedMarks(
  marks: readonly ManuscriptMark[],
  textLength: number,
): { bold: NormalizedMark[]; italic: NormalizedMark[] } {
  const bold: NormalizedMark[] = [];
  const italic: NormalizedMark[] = [];

  for (const mark of marks) {
    if (mark.type !== "bold" && mark.type !== "italic") continue;
    const from = Math.max(0, Math.min(textLength, Math.trunc(mark.from)));
    const to = Math.max(0, Math.min(textLength, Math.trunc(mark.to)));
    if (to <= from) continue;
    const target = mark.type === "bold" ? bold : italic;
    target.push({ type: mark.type, from, to });
  }

  bold.sort((a, b) => a.from - b.from || a.to - b.to);
  italic.sort((a, b) => a.from - b.from || a.to - b.to);
  return { bold, italic };
}

function sliceParagraphRuns(
  paragraphText: string,
  pStart: number,
  boldMarks: readonly NormalizedMark[],
  italicMarks: readonly NormalizedMark[],
  cursors: { bold: number; italic: number },
): Array<{ text: string; bold: boolean; italic: boolean }> {
  const pLen = paragraphText.length;
  if (pLen === 0) return [];
  const pEnd = pStart + pLen;

  while (cursors.bold < boldMarks.length) {
    const m = boldMarks[cursors.bold];
    if (!m || m.to > pStart) break;
    cursors.bold += 1;
  }
  while (cursors.italic < italicMarks.length) {
    const m = italicMarks[cursors.italic];
    if (!m || m.to > pStart) break;
    cursors.italic += 1;
  }

  const localBold: Array<{ from: number; to: number }> = [];
  for (let i = cursors.bold; i < boldMarks.length; i += 1) {
    const m = boldMarks[i];
    if (!m || m.from >= pEnd) break;
    const from = Math.max(pStart, m.from) - pStart;
    const to = Math.min(pEnd, m.to) - pStart;
    if (to > from) localBold.push({ from, to });
  }

  const localItalic: Array<{ from: number; to: number }> = [];
  for (let i = cursors.italic; i < italicMarks.length; i += 1) {
    const m = italicMarks[i];
    if (!m || m.from >= pEnd) break;
    const from = Math.max(pStart, m.from) - pStart;
    const to = Math.min(pEnd, m.to) - pStart;
    if (to > from) localItalic.push({ from, to });
  }

  if (localBold.length === 0 && localItalic.length === 0) {
    return [{ text: paragraphText, bold: false, italic: false }];
  }

  const boundarySet = new Set<number>([0, pLen]);
  for (const r of localBold) {
    boundarySet.add(r.from);
    boundarySet.add(r.to);
  }
  for (const r of localItalic) {
    boundarySet.add(r.from);
    boundarySet.add(r.to);
  }

  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
  const runs: Array<{ text: string; bold: boolean; italic: boolean }> = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const from = boundaries[i];
    const to = boundaries[i + 1];
    if (from === undefined || to === undefined || to <= from) continue;
    const hasBold = localBold.some((r) => r.from <= from && r.to >= to);
    const hasItalic = localItalic.some((r) => r.from <= from && r.to >= to);
    runs.push({
      text: paragraphText.slice(from, to),
      bold: hasBold,
      italic: hasItalic,
    });
  }

  return runs;
}

/**
 * Converts a Bookbind `Manuscript` directly into Tiptap/ProseMirror JSONContent
 * without ever parsing manuscript text as HTML.
 */
export function manuscriptToDocJSON(value: Manuscript): JSONContent {
  const paragraphs = value.text.split("\n");
  const { bold, italic } = collectNormalizedMarks(value.marks, value.text.length);
  const cursors = { bold: 0, italic: 0 };

  let offset = 0;
  const content: JSONContent[] = paragraphs.map((paragraphText) => {
    const runs = sliceParagraphRuns(paragraphText, offset, bold, italic, cursors);
    offset += paragraphText.length + 1;

    if (runs.length === 0) {
      return { type: "paragraph" };
    }

    return {
      type: "paragraph",
      content: runs.map((run) => {
        const marks: Array<{ type: ManuscriptMarkType }> = [];
        if (run.bold) marks.push({ type: "bold" });
        if (run.italic) marks.push({ type: "italic" });
        return marks.length > 0
          ? { type: "text", text: run.text, marks }
          : { type: "text", text: run.text };
      }),
    };
  });

  return {
    type: "doc",
    content,
  };
}

/**
 * Builds a ProseMirror document directly from schema constructors without ever
 * touching an HTML parser.
 */
export function manuscriptToDoc(schema: Schema, value: Manuscript): ProseMirrorNode {
  const paragraphType = schema.nodes.paragraph;
  const docType = schema.nodes.doc;
  if (!paragraphType || !docType) {
    throw new Error("Manuscript schema requires doc and paragraph nodes");
  }

  const boldMark = schema.marks.bold?.create();
  const italicMark = schema.marks.italic?.create();
  const paragraphs = value.text.split("\n");
  const { bold, italic } = collectNormalizedMarks(value.marks, value.text.length);
  const cursors = { bold: 0, italic: 0 };

  let offset = 0;
  const paragraphNodes: ProseMirrorNode[] = paragraphs.map((paragraphText) => {
    const runs = sliceParagraphRuns(paragraphText, offset, bold, italic, cursors);
    offset += paragraphText.length + 1;

    if (runs.length === 0) {
      return paragraphType.create();
    }

    const inlineNodes = runs.map((run) => {
      const marks: Mark[] = [];
      if (run.bold && boldMark) marks.push(boldMark);
      if (run.italic && italicMark) marks.push(italicMark);
      return schema.text(run.text, marks);
    });

    return paragraphType.create(null, inlineNodes);
  });

  return docType.create(null, paragraphNodes);
}

function appendCoalescedMark(
  target: ManuscriptMark[],
  type: ManuscriptMarkType,
  from: number,
  to: number,
): void {
  const last = target[target.length - 1];
  if (last && last.to === from) {
    last.to = to;
    return;
  }
  target.push({ type, from, to });
}

/**
 * Serializes a ProseMirror document to Bookbind's `Manuscript` representation:
 * plain paragraphs joined by LF (`\n`) and coalesced UTF-16 `bold`/`italic` ranges.
 */
export function docToManuscript(doc: ProseMirrorNode): Manuscript {
  const textParts: string[] = [];
  const boldMarks: ManuscriptMark[] = [];
  const italicMarks: ManuscriptMark[] = [];
  let offset = 0;

  for (let i = 0; i < doc.childCount; i += 1) {
    if (i > 0) {
      textParts.push("\n");
      offset += 1;
    }

    const block = doc.child(i);
    for (let j = 0; j < block.childCount; j += 1) {
      const inline = block.child(j);
      if (inline.isText && inline.text) {
        const clean = sanitizePlainText(inline.text);
        if (!clean) continue;
        const from = offset;
        const to = offset + clean.length;
        textParts.push(clean);
        offset = to;

        let hasBold = false;
        let hasItalic = false;
        for (const mark of inline.marks) {
          if (mark.type.name === "bold") hasBold = true;
          if (mark.type.name === "italic") hasItalic = true;
        }
        if (hasBold) appendCoalescedMark(boldMarks, "bold", from, to);
        if (hasItalic) appendCoalescedMark(italicMarks, "italic", from, to);
      } else if (inline.type.name === "hardBreak") {
        textParts.push("\n");
        offset += 1;
      }
    }
  }

  const marks = [...boldMarks, ...italicMarks].sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from;
    if (a.type !== b.type) return a.type === "bold" ? -1 : 1;
    return a.to - b.to;
  });

  return {
    text: textParts.join(""),
    marks,
  };
}

export function manuscriptEquals(a: Manuscript, b: Manuscript): boolean {
  if (a === b) return true;
  if (a.text !== b.text || a.marks.length !== b.marks.length) return false;
  for (let i = 0; i < a.marks.length; i += 1) {
    const am = a.marks[i];
    const bm = b.marks[i];
    if (!am || !bm) return false;
    if (am.type !== bm.type || am.from !== bm.from || am.to !== bm.to) return false;
  }
  return true;
}

/**
 * Converts plain clipboard or dropped text into an unmarked paragraph slice
 * that preserves every newline (including blank lines) and never injects HTML
 * or formatting marks.
 */
export function plainTextToSlice(schema: Schema, rawText: string): Slice {
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) {
    throw new Error("Manuscript schema requires paragraph node");
  }
  const clean = sanitizePlainText(rawText);
  const lines = clean.split("\n");
  const nodes = lines.map((line) =>
    line.length > 0 ? paragraphType.create(null, schema.text(line)) : paragraphType.create(),
  );
  return new Slice(Fragment.fromArray(nodes), 1, 1);
}

/**
 * Serializes a copied ProseMirror slice to plain text using single LF between
 * paragraphs (matching `docToManuscript`) instead of ProseMirror's `\n\n` default.
 */
export function serializeSliceToPlainText(slice: Slice): string {
  return slice.content.textBetween(0, slice.content.size, "\n");
}

/**
 * Counts whitespace-delimited words in a manuscript string.
 */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function collectParagraphSpans(doc: ProseMirrorNode): { spans: ParagraphSpan[]; textLength: number } {
  const spans: ParagraphSpan[] = [];
  let textOffset = 0;
  let pmPos = 0;

  for (let i = 0; i < doc.childCount; i += 1) {
    const block = doc.child(i);
    if (i > 0) {
      textOffset += 1;
    }
    const contentLength = block.content.size;
    const pmStart = pmPos + 1;
    const pmEnd = pmStart + contentLength;
    spans.push({
      textStart: textOffset,
      textEnd: textOffset + contentLength,
      pmStart,
      pmEnd,
    });
    textOffset += contentLength;
    pmPos += block.nodeSize;
  }

  return { spans, textLength: textOffset };
}

/**
 * Precomputes paragraph offset spans for a ProseMirror doc so multiple
 * diagnostic ranges can be mapped without re-walking the document.
 */
export function createTextOffsetMapper(doc: ProseMirrorNode): (from: number, to: number) => PmRange[] {
  const { spans, textLength } = collectParagraphSpans(doc);

  return (from: number, to: number): PmRange[] => {
    if (!Number.isFinite(from) || !Number.isFinite(to) || textLength === 0) return [];

    const clampedFrom = Math.max(0, Math.min(textLength, Math.trunc(from)));
    const clampedTo = Math.max(0, Math.min(textLength, Math.trunc(to)));
    if (clampedTo <= clampedFrom) return [];

    const ranges: PmRange[] = [];
    for (const span of spans) {
      if (span.textEnd <= clampedFrom) continue;
      if (span.textStart >= clampedTo) break;

      const segStart = Math.max(clampedFrom, span.textStart);
      const segEnd = Math.min(clampedTo, span.textEnd);
      if (segEnd <= segStart) continue;

      const pmFrom = span.pmStart + (segStart - span.textStart);
      const pmTo = span.pmStart + (segEnd - span.textStart);
      if (pmTo > pmFrom && pmTo <= span.pmEnd) {
        ranges.push({ from: pmFrom, to: pmTo });
      }
    }

    return ranges;
  };
}

/**
 * Maps a UTF-16 `[from, to)` offset range in `Manuscript.text` to exact
 * per-paragraph inline ProseMirror `[from, to)` ranges suitable for
 * `Decoration.inline`. Out-of-bounds endpoints are clamped; invalid, empty, or
 * newline-only ranges produce an empty array.
 */
export function mapTextRangeToPmRanges(doc: ProseMirrorNode, from: number, to: number): PmRange[] {
  return createTextOffsetMapper(doc)(from, to);
}
