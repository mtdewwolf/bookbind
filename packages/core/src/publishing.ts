import type { Manuscript } from "./index";
import type { Snapshot } from "./protocol";

type MarkType = Manuscript["marks"][number]["type"];
const markTypes: readonly MarkType[] = ["bold", "italic"];
const delimiters: Record<MarkType, string> = { bold: "**", italic: "_" };
const escapedPunctuation = new Set(["\\", "`", "*", "_", "[", "]", "<", ">", "|"]);
const entityPattern = /^&(?:#\d+|#x[0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]+);/;
const emailDomainPattern = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const schemePattern = /(?:^|[^A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]*)$/;

function escapeLine(line: string, lineStart = true): string[] {
  const contextual = new Set<number>();
  if (lineStart) {
    const lead = /^ {0,3}/.exec(line)?.[0].length ?? 0;
    const rest = line.slice(lead);
    if (
      /^#{1,6}(?:[ \t]|$)/.test(rest) ||
      /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(rest) ||
      /^(?:=+|-+)[ \t]*$/.test(rest) ||
      /^[-+](?:[ \t]|$)/.test(rest)
    ) {
      contextual.add(lead);
    }
    const ordered = /^(\d{1,9})([.)])(?:[ \t]|$)/.exec(rest);
    if (ordered?.[1]) contextual.add(lead + ordered[1].length);
  }
  for (let index = 0; index < line.length; index++) {
    const char = line.charAt(index);
    if (char === ":") {
      const scheme = schemePattern.exec(line.slice(0, index))?.[1]?.toLowerCase();
      if (scheme && (line.startsWith("//", index + 1) || scheme === "mailto")) {
        contextual.add(index);
      }
    } else if (char === "(" && line.charAt(index - 1) === "]") {
      contextual.add(index);
    } else if (char === "@") {
      if (
        /[A-Za-z0-9._%+-]/.test(line.charAt(index - 1)) &&
        emailDomainPattern.test(line.slice(index + 1))
      ) {
        contextual.add(index);
      }
    } else if (
      (char === "w" || char === "W") &&
      line.slice(index, index + 4).toLowerCase() === "www." &&
      (index === 0 || !/[A-Za-z0-9_/]/.test(line.charAt(index - 1)))
    ) {
      contextual.add(index + 3);
    }
  }
  const chunks: string[] = [];
  for (let index = 0; index < line.length; index++) {
    const char = line.charAt(index);
    const tilde = char === "~" && (line.charAt(index - 1) === "~" || line.charAt(index + 1) === "~");
    const entity = char === "&" && entityPattern.test(line.slice(index));
    if (escapedPunctuation.has(char) || contextual.has(index) || tilde || entity) {
      chunks.push(`\\${char}`);
    } else {
      chunks.push(char);
    }
  }
  return chunks;
}

function escapeHeading(value: string) {
  return value
    .split("\n")
    .map((line, index) => escapeLine(line, index > 0).join(""))
    .join("\n");
}

export function markdown(doc: Manuscript) {
  const { text } = doc;
  const escaped = new Array<string>(text.length);
  const suppressed = new Uint8Array(text.length);
  let lineStart = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index < text.length && text[index] !== "\n") continue;
    const line = text.slice(lineStart, index);
    for (const [offset, chunk] of escapeLine(line).entries()) {
      escaped[lineStart + offset] = chunk;
    }
    let first = 0;
    while (first < line.length && /\s/.test(line.charAt(first))) first++;
    let last = line.length;
    while (last > first && /\s/.test(line.charAt(last - 1))) last--;
    for (let offset = 0; offset < first; offset++) suppressed[lineStart + offset] = 1;
    for (let offset = last; offset < line.length; offset++) suppressed[lineStart + offset] = 1;
    if (index < text.length) escaped[index] = "\n";
    lineStart = index + 1;
  }

  const starts = new Map<number, MarkType[]>();
  const ends = new Map<number, MarkType[]>();
  for (const mark of doc.marks) {
    let from = Math.max(0, mark.from);
    let to = Math.min(text.length, mark.to);
    while (from < to && /\s/.test(text.charAt(from))) from++;
    while (to > from && /\s/.test(text.charAt(to - 1))) to--;
    if (to <= from) continue;
    const started = starts.get(from) ?? [];
    started.push(mark.type);
    starts.set(from, started);
    const ended = ends.get(to) ?? [];
    ended.push(mark.type);
    ends.set(to, ended);
  }

  const active = new Map<MarkType, number>();
  const stack: MarkType[] = [];
  let output = "";
  const closeTop = () => {
    const type = stack.pop();
    if (type) output += delimiters[type];
  };
  for (let index = 0; index < text.length; index++) {
    for (const type of ends.get(index) ?? []) {
      const count = (active.get(type) ?? 0) - 1;
      if (count > 0) active.set(type, count);
      else active.delete(type);
    }
    for (const type of starts.get(index) ?? []) {
      active.set(type, (active.get(type) ?? 0) + 1);
    }
    if (text[index] === "\n") {
      while (stack.length) closeTop();
      output += "\n";
      continue;
    }
    const suppressedHere = suppressed[index] === 1;
    while (stack.some((type) => suppressedHere || !active.has(type))) {
      closeTop();
    }
    for (const type of markTypes) {
      if (!suppressedHere && active.has(type) && !stack.includes(type)) {
        output += delimiters[type];
        stack.push(type);
      }
    }
    output += escaped[index] ?? "";
  }
  while (stack.length) closeTop();
  return output;
}

export function manuscriptFile(snapshot: Snapshot) {
  const sections = [
    `# ${escapeHeading(snapshot.project.title)}`,
    ...snapshot.scenes.map((scene) => {
      const heading = `## ${escapeHeading(scene.title)}`;
      const body = markdown(scene.doc);
      return body ? `${heading}\n\n${body}` : heading;
    }),
  ];
  return `${sections.join("\n\n")}\n`;
}
