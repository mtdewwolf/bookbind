import { z } from "zod";
import { manuscript, title, wordCount } from "./index";

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_SCENES = 80;

export const importedScene = z.strictObject({
  title,
  doc: manuscript,
  words: z.int().nonnegative(),
});
export type ImportedScene = z.infer<typeof importedScene>;

export const importResult = z.strictObject({
  scenes: z.array(importedScene).min(1).max(MAX_IMPORT_SCENES),
  warnings: z.array(z.string().max(300)).max(20),
});
export type ImportResult = z.infer<typeof importResult>;

export type ImportOptions = {
  fallbackTitle?: string;
  maxScenes?: number;
};

type MarkType = "bold" | "italic";

type Mark = {
  type: MarkType;
  from: number;
  to: number;
};

type InlineResult = {
  text: string;
  marks: Mark[];
};

type DelimiterToken = {
  kind: "delim";
  marker: "*" | "_";
  count: number;
  canOpen: boolean;
  canClose: boolean;
  openUsed: number;
  closeUsed: number;
};

type TextToken = {
  kind: "text";
  value: string;
};

type Token = TextToken | DelimiterToken;

type DelimiterPair = {
  open: number;
  close: number;
  use: number;
};

const encoder = new TextEncoder();
const escapablePunctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const wordCharacter = /[\p{L}\p{N}]/u;
const whitespaceCharacter = /\s/u;

function isEscapable(char: string | undefined) {
  return char !== undefined && escapablePunctuation.test(char);
}

function lowerAscii(code: number) {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function startsWithIgnoreCase(haystack: string, index: number, needle: string) {
  if (index < 0 || index + needle.length > haystack.length) return false;
  for (let offset = 0; offset < needle.length; offset++) {
    if (lowerAscii(haystack.charCodeAt(index + offset)) !== lowerAscii(needle.charCodeAt(offset))) {
      return false;
    }
  }
  return true;
}

function indexOfIgnoreCase(haystack: string, needle: string, from: number) {
  const last = haystack.length - needle.length;
  for (let index = Math.max(0, from); index <= last; index++) {
    if (startsWithIgnoreCase(haystack, index, needle)) return index;
  }
  return -1;
}

function isAsciiLetter(code: number) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameBoundary(char: string | undefined) {
  return char === undefined || char === ">" || char === "/" || whitespaceCharacter.test(char);
}

function normalizeControlCharacters(raw: string) {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const chunks: string[] = [];
  let start = 0;
  for (let index = 0; index < normalized.length; index++) {
    const code = normalized.charCodeAt(index);
    if (code === 0x0a) continue;
    if (code === 0x09) {
      chunks.push(normalized.slice(start, index), " ");
      start = index + 1;
    } else if (code < 0x20) {
      chunks.push(normalized.slice(start, index));
      start = index + 1;
    }
  }
  chunks.push(normalized.slice(start));
  return chunks.join("");
}

function skipRawTextElement(input: string, start: number, name: string) {
  const nameEnd = start + 1 + name.length;
  if (!startsWithIgnoreCase(input, start + 1, name)) return null;
  if (!isTagNameBoundary(input[nameEnd])) return null;
  const openEnd = input.indexOf(">", nameEnd);
  if (openEnd < 0) return input.length;
  const closeStart = indexOfIgnoreCase(input, `</${name}`, openEnd + 1);
  if (closeStart < 0) return input.length;
  const closeNameEnd = closeStart + 2 + name.length;
  if (!isTagNameBoundary(input[closeNameEnd])) {
    // Continue searching past this false closing tag.
    let searchFrom = closeStart + 2;
    while (searchFrom < input.length) {
      const candidate = indexOfIgnoreCase(input, `</${name}`, searchFrom);
      if (candidate < 0) return input.length;
      if (isTagNameBoundary(input[candidate + 2 + name.length])) {
        const closeEnd = input.indexOf(">", candidate + 2 + name.length);
        return closeEnd < 0 ? input.length : closeEnd + 1;
      }
      searchFrom = candidate + 2;
    }
    return input.length;
  }
  const closeEnd = input.indexOf(">", closeNameEnd);
  return closeEnd < 0 ? input.length : closeEnd + 1;
}

function matchHtmlTagEnd(input: string, start: number) {
  let index = start + 1;
  if (input[index] === "/") index++;
  if (!isAsciiLetter(input.charCodeAt(index))) return null;
  const close = input.indexOf(">", index + 1);
  return close < 0 ? null : close + 1;
}

function stripActiveHtml(input: string) {
  const chunks: string[] = [];
  let index = 0;
  while (index < input.length) {
    const char = input.charAt(index);
    if (char === "\\" && isEscapable(input[index + 1])) {
      chunks.push(char, input.charAt(index + 1));
      index += 2;
      continue;
    }
    if (char !== "<") {
      let end = index + 1;
      while (end < input.length) {
        const next = input.charAt(end);
        if (next === "<" || (next === "\\" && isEscapable(input[end + 1]))) break;
        end++;
      }
      chunks.push(input.slice(index, end));
      index = end;
      continue;
    }
    if (input.startsWith("<!--", index)) {
      const commentEnd = input.indexOf("-->", index + 4);
      if (commentEnd < 0) break;
      index = commentEnd + 3;
      continue;
    }
    if (input.startsWith("<![CDATA[", index)) {
      const cdataEnd = input.indexOf("]]>", index + 9);
      if (cdataEnd < 0) break;
      index = cdataEnd + 3;
      continue;
    }
    if (input[index + 1] === "!") {
      const bangEnd = input.indexOf(">", index + 2);
      if (bangEnd < 0) break;
      index = bangEnd + 1;
      continue;
    }
    const scriptEnd = skipRawTextElement(input, index, "script");
    if (scriptEnd !== null) {
      index = scriptEnd;
      continue;
    }
    const styleEnd = skipRawTextElement(input, index, "style");
    if (styleEnd !== null) {
      index = styleEnd;
      continue;
    }
    const tagEnd = matchHtmlTagEnd(input, index);
    if (tagEnd !== null) {
      index = tagEnd;
      continue;
    }
    chunks.push("<");
    index++;
  }
  return chunks.join("");
}

function codePointBefore(text: string, index: number) {
  if (index <= 0) return null;
  const previous = text.charCodeAt(index - 1);
  if (previous >= 0xdc00 && previous <= 0xdfff && index >= 2) {
    const lead = text.charCodeAt(index - 2);
    if (lead >= 0xd800 && lead <= 0xdbff) {
      return text.codePointAt(index - 2) ?? null;
    }
  }
  return previous;
}

function codePointAfter(text: string, index: number) {
  if (index >= text.length) return null;
  return text.codePointAt(index) ?? null;
}

function buildLinkMaps(raw: string) {
  const bracketMatch = new Map<number, number>();
  const parenMatch = new Map<number, number>();
  const bracketStack: number[] = [];
  const parenStack: number[] = [];
  for (let index = 0; index < raw.length; index++) {
    const char = raw.charAt(index);
    if (char === "\\" && isEscapable(raw[index + 1])) {
      index++;
      continue;
    }
    if (char === "[") {
      bracketStack.push(index);
    } else if (char === "]") {
      const open = bracketStack.pop();
      if (open !== undefined) bracketMatch.set(open, index);
    } else if (char === "(") {
      parenStack.push(index);
    } else if (char === ")") {
      const open = parenStack.pop();
      if (open !== undefined) parenMatch.set(open, index);
    }
  }
  const linkOpens = new Set<number>();
  const skipAt = new Map<number, number>();
  for (const [open, closeBracket] of bracketMatch) {
    if (raw[closeBracket + 1] !== "(") continue;
    const closeParen = parenMatch.get(closeBracket + 1);
    if (closeParen === undefined) continue;
    linkOpens.add(open);
    skipAt.set(closeBracket, closeParen + 1);
  }
  return { linkOpens, skipAt };
}

function pushTextToken(tokens: Token[], value: string) {
  if (!value) return;
  const previous = tokens[tokens.length - 1];
  if (previous?.kind === "text") {
    previous.value += value;
    return;
  }
  tokens.push({ kind: "text", value });
}

function tokenizeInline(raw: string) {
  const tokens: Token[] = [];
  const { linkOpens, skipAt } = buildLinkMaps(raw);
  let index = 0;
  while (index < raw.length) {
    const skip = skipAt.get(index);
    if (skip !== undefined) {
      index = skip;
      continue;
    }
    const char = raw.charAt(index);
    if (char === "\\" && isEscapable(raw[index + 1])) {
      pushTextToken(tokens, raw.charAt(index + 1));
      index += 2;
      continue;
    }
    if (char === "!" && raw[index + 1] === "[" && linkOpens.has(index + 1)) {
      index++;
      continue;
    }
    if (char === "[" && linkOpens.has(index)) {
      index++;
      continue;
    }
    if (char === "*" || char === "_") {
      let run = 1;
      while (index + run < raw.length && raw[index + run] === char) run++;
      if (run > 3) {
        pushTextToken(tokens, raw.slice(index, index + run));
        index += run;
        continue;
      }
      const previousCode = codePointBefore(raw, index);
      const nextCode = codePointAfter(raw, index + run);
      const previous = previousCode === null ? "" : String.fromCodePoint(previousCode);
      const next = nextCode === null ? "" : String.fromCodePoint(nextCode);
      const previousWhitespace = previous === "" ? true : whitespaceCharacter.test(previous);
      const nextWhitespace = next === "" ? true : whitespaceCharacter.test(next);
      const previousWord = previous !== "" && wordCharacter.test(previous);
      const nextWord = next !== "" && wordCharacter.test(next);
      const canOpen = !nextWhitespace && (char === "*" || !previousWord);
      const canClose = !previousWhitespace && (char === "*" || !nextWord);
      if (canOpen || canClose) {
        tokens.push({
          kind: "delim",
          marker: char,
          count: run,
          canOpen,
          canClose,
          openUsed: 0,
          closeUsed: 0,
        });
      } else {
        pushTextToken(tokens, char.repeat(run));
      }
      index += run;
      continue;
    }
    let end = index + 1;
    while (end < raw.length) {
      const next = raw.charAt(end);
      if (next === "\\" && isEscapable(raw[end + 1])) break;
      if (next === "*" || next === "_") break;
      if (skipAt.has(end)) break;
      if (next === "!" && raw[end + 1] === "[" && linkOpens.has(end + 1)) break;
      if (next === "[" && linkOpens.has(end)) break;
      end++;
    }
    pushTextToken(tokens, raw.slice(index, end));
    index = end;
  }
  return tokens;
}

function matchDelimiters(tokens: Token[]) {
  const stacks: Record<"*" | "_", number[]> = { "*": [], _: [] };
  const pairs: DelimiterPair[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "delim") continue;
    let remaining = token.count;
    if (token.canClose) {
      const stack = stacks[token.marker];
      while (remaining > 0 && stack.length > 0) {
        const openIndex = stack.at(-1);
        if (openIndex === undefined) break;
        const opener = tokens[openIndex];
        if (opener?.kind !== "delim") {
          stack.pop();
          continue;
        }
        const available = opener.count - opener.openUsed - opener.closeUsed;
        if (available <= 0) {
          stack.pop();
          continue;
        }
        let use = 1;
        if (available >= 2 && remaining >= 2) use = 2;
        if (available >= 3 && remaining >= 3) use = 3;
        opener.openUsed += use;
        token.closeUsed += use;
        remaining -= use;
        pairs.push({ open: openIndex, close: index, use });
        if (opener.openUsed + opener.closeUsed >= opener.count) stack.pop();
      }
    }
    if (token.canOpen && token.count - token.closeUsed > 0) {
      stacks[token.marker].push(index);
    }
  }
  return pairs;
}

function normalizeMarks(marks: Mark[]) {
  const byType: Record<MarkType, Array<{ from: number; to: number }>> = { bold: [], italic: [] };
  for (const mark of marks) {
    if (mark.from < 0 || mark.to <= mark.from) continue;
    byType[mark.type].push({ from: mark.from, to: mark.to });
  }
  const normalized: Mark[] = [];
  for (const type of ["bold", "italic"] as const) {
    const ranges = byType[type].sort((left, right) => left.from - right.from || left.to - right.to);
    const merged: Array<{ from: number; to: number }> = [];
    for (const range of ranges) {
      const previous = merged[merged.length - 1];
      if (previous && range.from <= previous.to) {
        if (range.to > previous.to) previous.to = range.to;
      } else {
        merged.push({ ...range });
      }
    }
    for (const range of merged) normalized.push({ type, from: range.from, to: range.to });
  }
  normalized.sort((left, right) => {
    if (left.from !== right.from) return left.from - right.from;
    if (left.to !== right.to) return left.to - right.to;
    return left.type < right.type ? -1 : left.type > right.type ? 1 : 0;
  });
  return normalized;
}

function renderTokens(tokens: Token[], pairs: DelimiterPair[]): InlineResult {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const [index, token] of tokens.entries()) {
    starts[index] = text.length;
    if (token.kind === "text") {
      text += token.value;
    } else {
      const leftover = token.count - token.openUsed - token.closeUsed;
      if (leftover > 0) text += token.marker.repeat(leftover);
    }
    ends[index] = text.length;
  }
  const marks: Mark[] = [];
  for (const pair of pairs) {
    const from = ends[pair.open];
    const to = starts[pair.close];
    if (from === undefined || to === undefined || to <= from) continue;
    if (pair.use === 1) {
      marks.push({ type: "italic", from, to });
    } else if (pair.use === 2) {
      marks.push({ type: "bold", from, to });
    } else {
      marks.push({ type: "bold", from, to }, { type: "italic", from, to });
    }
  }
  return { text, marks: normalizeMarks(marks) };
}

function parseInline(raw: string): InlineResult {
  const tokens = tokenizeInline(raw);
  const pairs = matchDelimiters(tokens);
  return renderTokens(tokens, pairs);
}

function sliceUtf16(text: string, maxLength: number) {
  if (text.length <= maxLength) return text;
  let end = maxLength;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end);
}

function normalizeFallbackTitle(value: string | undefined) {
  let flattened = "";
  for (const char of value ?? "Imported scene") {
    const code = char.charCodeAt(0);
    flattened += code < 0x20 || code === 0x7f || whitespaceCharacter.test(char) ? " " : char;
  }
  const cleaned = flattened.replace(/ +/g, " ").trim();
  const picked = cleaned.length > 0 ? cleaned : "Imported scene";
  const capped = sliceUtf16(picked, 140).trim();
  return capped.length > 0 ? capped : "Imported scene";
}

function cleanTitle(value: string, fallbackTitle: string) {
  const parsed = parseInline(value.trim()).text.trim();
  const candidate = parsed.length > 0 ? parsed : fallbackTitle;
  const capped = sliceUtf16(candidate, 140).trim();
  return capped.length > 0 ? capped : fallbackTitle;
}

function parseHeadingLine(line: string) {
  const match = /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line);
  if (!match) return null;
  const level = (match[1] ?? "").length;
  const rawTitle = (match[2] ?? "")
    .trim()
    .replace(/[ \t]+#+[ \t]*$/, "")
    .trim();
  return { level, rawTitle };
}

function isBreakLine(line: string) {
  return /^ {0,3}(?:-{3,}|_{3,}|\*{3,})[ \t]*$/.test(line);
}

function stripBreakLines(lines: string[]) {
  const result: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (!isBreakLine(line)) {
      result.push(line);
      continue;
    }
    const previousBlank = (result.at(-1) ?? "").trim() === "";
    const nextBlank = (lines[index + 1] ?? "").trim() === "";
    if (previousBlank && nextBlank) result.pop();
  }
  return result;
}

function buildSceneDoc(rawContent: string) {
  const parsed = parseInline(rawContent);
  let text = parsed.text;
  let marks = parsed.marks;
  let truncated = false;
  let droppedMarks = false;
  if (text.length > 200_000) {
    text = sliceUtf16(text, 200_000);
    marks = normalizeMarks(
      marks
        .map((mark) => ({ ...mark, to: Math.min(mark.to, text.length) }))
        .filter((mark) => mark.from < text.length && mark.to > mark.from),
    );
    truncated = true;
  }
  if (marks.length > 5000) {
    marks = marks.slice(0, 5000);
    droppedMarks = true;
  }
  const doc = manuscript.parse({ text, marks });
  return { doc, words: wordCount(doc.text), truncated, droppedMarks };
}

export function importManuscript(raw: string, options?: ImportOptions): ImportResult {
  if (typeof raw !== "string") {
    throw new Error("Imported manuscript must be text");
  }
  if (encoder.encode(raw).length > MAX_IMPORT_BYTES) {
    throw new Error("Imported manuscript exceeds the 2 MiB limit");
  }

  const fallbackTitle = normalizeFallbackTitle(options?.fallbackTitle);
  const requestedMax = options?.maxScenes;
  const sceneLimit =
    typeof requestedMax === "number" && Number.isFinite(requestedMax)
      ? Math.max(1, Math.min(Math.trunc(requestedMax), MAX_IMPORT_SCENES))
      : MAX_IMPORT_SCENES;

  const sanitized = stripActiveHtml(normalizeControlCharacters(raw));
  const warnings: string[] = [];
  const warn = (message: string) => {
    const capped = sliceUtf16(message, 300);
    if (warnings.length < 20 && !warnings.includes(capped)) warnings.push(capped);
  };

  if (sanitized.trim().length === 0) {
    warn("The input was empty; returned an empty scene.");
    return importResult.parse({
      scenes: [
        {
          title: fallbackTitle,
          doc: { text: "", marks: [] },
          words: 0,
        },
      ],
      warnings,
    });
  }

  const lines = sanitized.split("\n");
  const fenceMarker = (line: string): string | null => {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    return match?.[1] ?? null;
  };
  const headings: Array<{ index: number; level: number; rawTitle: string }> = [];
  let activeFence: { char: string; length: number } | null = null;
  for (const [index, line] of lines.entries()) {
    const fence = fenceMarker(line);
    if (fence) {
      if (!activeFence) activeFence = { char: fence.charAt(0), length: fence.length };
      else if (fence.charAt(0) === activeFence.char && fence.length >= activeFence.length)
        activeFence = null;
      continue;
    }
    if (activeFence) continue;
    const heading = parseHeadingLine(line);
    if (heading) headings.push({ index, ...heading });
  }

  const rawScenes: Array<{ title: string; content: string }> = [];
  if (headings.length === 0) {
    const segments: string[] = [];
    let current: string[] = [];
    let breakFence: { char: string; length: number } | null = null;
    for (const line of lines) {
      const fence = fenceMarker(line);
      if (fence) {
        if (!breakFence) breakFence = { char: fence.charAt(0), length: fence.length };
        else if (fence.charAt(0) === breakFence.char && fence.length >= breakFence.length)
          breakFence = null;
        current.push(line);
        continue;
      }
      if (!breakFence && isBreakLine(line)) {
        const segment = current.join("\n").trim();
        if (segment.length > 0) segments.push(segment);
        current = [];
      } else {
        current.push(line);
      }
    }
    const finalSegment = current.join("\n").trim();
    if (finalSegment.length > 0) segments.push(finalSegment);
    if (segments.length > 1) {
      for (const segment of segments) rawScenes.push({ title: fallbackTitle, content: segment });
    } else {
      rawScenes.push({ title: fallbackTitle, content: segments[0] ?? "" });
    }
  } else {
    const firstHeading = headings[0];
    const leadingContent = stripBreakLines(firstHeading ? lines.slice(0, firstHeading.index) : [])
      .join("\n")
      .trim();
    if (leadingContent.length > 0) {
      rawScenes.push({ title: fallbackTitle, content: leadingContent });
    }
    for (const [headingIndex, heading] of headings.entries()) {
      const next = headings[headingIndex + 1];
      const end = next ? next.index : lines.length;
      const bodyLines = lines.slice(heading.index + 1, end);
      if (
        headingIndex === 0 &&
        heading.level === 1 &&
        leadingContent.length === 0 &&
        next !== undefined &&
        next.level === 2 &&
        bodyLines.every((line) => line.trim() === "")
      ) {
        continue;
      }
      const content = stripBreakLines(bodyLines).join("\n").trim();
      rawScenes.push({ title: cleanTitle(heading.rawTitle, fallbackTitle), content });
    }
  }

  if (rawScenes.length > sceneLimit) {
    const skipped = rawScenes.length - sceneLimit;
    warn(
      `Import was limited to ${sceneLimit} ${sceneLimit === 1 ? "scene" : "scenes"}; ${skipped} extra ${skipped === 1 ? "scene was" : "scenes were"} skipped.`,
    );
  }

  let truncatedScenes = 0;
  let droppedMarks = false;
  const scenes: ImportedScene[] = rawScenes.slice(0, sceneLimit).map((rawScene) => {
    const built = buildSceneDoc(rawScene.content);
    if (built.truncated) truncatedScenes++;
    if (built.droppedMarks) droppedMarks = true;
    return { title: rawScene.title, doc: built.doc, words: built.words };
  });

  if (truncatedScenes > 0) {
    warn(
      `Scene text exceeded 200,000 characters and was truncated in ${truncatedScenes} ${truncatedScenes === 1 ? "scene" : "scenes"}.`,
    );
  }
  if (droppedMarks) {
    warn("Formatting marks exceeded the 5,000 mark limit; extra marks were dropped.");
  }
  if (scenes.length === 0) {
    scenes.push({ title: fallbackTitle, doc: { text: "", marks: [] }, words: 0 });
  }

  return importResult.parse({ scenes, warnings });
}
