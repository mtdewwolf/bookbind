import type { Manuscript } from "./index";
import type { Snapshot } from "./protocol";

const markdownText = (value: string) => value.replace(/([\\`*_{}[\]()#+.!|<>~-])/g, "\\$1");
export function markdown(doc: Manuscript) {
  const marks = [...doc.marks];
  const cuts = [...new Set([0, doc.text.length, ...marks.flatMap((mark) => [mark.from, mark.to])])].sort(
    (a, b) => a - b,
  );
  let output = "";
  let bold = 0;
  let italic = 0;
  const starts = new Map<number, Manuscript["marks"]>();
  for (const mark of marks) {
    const items = starts.get(mark.from) ?? [];
    items.push(mark);
    starts.set(mark.from, items);
  }
  for (const [index, from] of cuts.entries()) {
    for (const item of starts.get(from) ?? []) {
      if (item.type === "bold") bold = item.to;
      else italic = item.to;
    }
    const marker = (bold > from ? "**" : "") + (italic > from ? "_" : "");
    const text = doc.text.slice(from, cuts[index + 1]);
    output += text
      .split("\n")
      .map((line) => {
        const inner = markdownText(line.trim());
        if (!inner || !marker) return markdownText(line);
        return (
          line.slice(0, line.length - line.trimStart().length) +
          marker +
          inner +
          Array.from(marker).reverse().join("") +
          line.slice(line.trimEnd().length)
        );
      })
      .join("\n\n");
  }
  return output;
}
export function manuscriptFile(snapshot: Snapshot) {
  return `${[
    `# ${markdownText(snapshot.project.title)}`,
    ...snapshot.scenes.map((scene) => `## ${markdownText(scene.title)}\n\n${markdown(scene.doc)}`),
  ].join("\n\n")}\n`;
}
