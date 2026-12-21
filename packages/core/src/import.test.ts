import { expect, test } from "bun:test";
import type { ImportedScene } from "./import";
import {
  importedScene,
  importManuscript,
  importResult,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_SCENES,
} from "./import";
import { type Manuscript, manuscript } from "./index";
import { type Snapshot, snapshot } from "./protocol";
import { manuscriptFile } from "./publishing";

const doc = (text: string, marks: Manuscript["marks"] = []): Manuscript => ({ text, marks });

function sceneAt(result: { scenes: ImportedScene[] }, index = 0): ImportedScene {
  const scene = result.scenes[index];
  if (!scene) throw new Error(`Missing scene at index ${index}`);
  return scene;
}

function book(
  title: string,
  scenes: Array<{ title: string; text: string; marks?: Manuscript["marks"] }>,
): Snapshot {
  const data = {
    project: { id: crypto.randomUUID(), title, format: "Novel" as const, createdAt: 0, updatedAt: 0 },
    threads: [],
    messages: [],
    runs: [],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: scenes.map((scene) => ({
      id: crypto.randomUUID(),
      sceneId: crypto.randomUUID(),
      parentId: null,
      sourceId: null,
      createdAt: 0,
      title: scene.title,
      reason: "created" as const,
      changeId: null,
      words: 0,
      doc: doc(scene.text, scene.marks),
    })),
    revisions: [],
    sequence: 0,
  };
  return snapshot.parse(data);
}

function span(text: string, needle: string, type: "bold" | "italic", occurrence = 0) {
  let from = -1;
  for (let index = 0; index <= occurrence; index++) {
    from = text.indexOf(needle, from + 1);
  }
  if (from < 0) throw new Error(`Missing substring: ${needle}`);
  return { type, from, to: from + needle.length };
}

test("exposes importer limits, schemas and validates outputs", () => {
  expect(MAX_IMPORT_BYTES).toBe(2 * 1024 * 1024);
  expect(MAX_IMPORT_SCENES).toBe(80);
  const result = importManuscript("# Chapter One\n\nHello world.");
  expect(() => importResult.parse(result)).not.toThrow();
  expect(() => importedScene.parse(result.scenes[0])).not.toThrow();
  expect(result.scenes[0]?.words).toBe(2);
});

test("splits headings into scenes and keeps leading prose under fallback title", () => {
  const result = importManuscript(
    "Opening prose before any heading.\n\n# Chapter One\n\nFirst body.\n\n## Chapter Two\n\nSecond body.\n",
  );
  expect(result.scenes.map((scene) => scene.title)).toEqual([
    "Imported scene",
    "Chapter One",
    "Chapter Two",
  ]);
  expect(result.scenes.map((scene) => scene.doc.text)).toEqual([
    "Opening prose before any heading.",
    "First body.",
    "Second body.",
  ]);
  for (const scene of result.scenes) {
    expect(() => manuscript.parse(scene.doc)).not.toThrow();
  }

  const custom = importManuscript("Standalone prose.", { fallbackTitle: "My Import" });
  expect(custom.scenes[0]?.title).toBe("My Import");
});

test("heading titles strip inline markdown markers and cap at 140 characters", () => {
  const formatted = importManuscript("## **Bold** and _italic_ and [link](https://x.test)\n\nBody");
  expect(formatted.scenes[0]?.title).toBe("Bold and italic and link");

  const longTitle = "T".repeat(200);
  const capped = importManuscript(`## ${longTitle}\n\nBody`);
  expect(capped.scenes[0]?.title.length).toBe(140);
  expect(capped.scenes[0]?.title).toBe("T".repeat(140));
});

test("preserves headings with empty bodies as empty scenes", () => {
  const result = importManuscript("## Empty Scene\n\n## Next Scene\n\nWords here.");
  expect(result.scenes.map((scene) => scene.title)).toEqual(["Empty Scene", "Next Scene"]);
  expect(result.scenes[0]?.doc).toEqual({ text: "", marks: [] });
  expect(result.scenes[0]?.words).toBe(0);
  expect(result.scenes[1]?.doc.text).toBe("Words here.");
});

test("converts bold, italic and triple emphasis into canonical UTF-16 marks", () => {
  const input = "## Emoji\n\n**bold** and *italic* and _also_ and __strong__ and ***both***.";
  const result = importManuscript(input);
  const scene = sceneAt(result);
  const text = scene.doc.text;
  expect(text).toBe("bold and italic and also and strong and both.");
  expect(scene.doc.marks).toEqual(
    expect.arrayContaining([
      span(text, "bold", "bold"),
      span(text, "italic", "italic"),
      span(text, "also", "italic"),
      span(text, "strong", "bold"),
      span(text, "both", "bold"),
      span(text, "both", "italic"),
    ]),
  );
  expect(scene.doc.marks).toHaveLength(6);
  expect(() => manuscript.parse(scene.doc)).not.toThrow();

  const unicode = importManuscript("## Café 😀\n\n**héllo 😀** world *ok*");
  const unicodeScene = sceneAt(unicode);
  expect(unicodeScene.title).toBe("Café 😀");
  expect(unicodeScene.doc.text).toBe("héllo 😀 world ok");
  const boldSpan = span(unicodeScene.doc.text, "héllo 😀", "bold");
  expect(boldSpan.to - boldSpan.from).toBe(8);
  expect(unicodeScene.doc.marks).toEqual(
    expect.arrayContaining([boldSpan, span(unicodeScene.doc.text, "ok", "italic")]),
  );
  expect(() => manuscript.parse(unicodeScene.doc)).not.toThrow();
});

test("nested emphasis is valid and round-trips marks over exact ranges", () => {
  const result = importManuscript("## Nested\n\n**Hello _world_** and **_Ink_**");
  const scene = sceneAt(result);
  expect(scene.doc.text).toBe("Hello world and Ink");
  expect(scene.doc.marks).toEqual(
    expect.arrayContaining([
      span(scene.doc.text, "Hello world", "bold"),
      span(scene.doc.text, "world", "italic"),
      span(scene.doc.text, "Ink", "bold"),
      span(scene.doc.text, "Ink", "italic"),
    ]),
  );
  expect(() => manuscript.parse(scene.doc)).not.toThrow();
});

test("mid-word underscores, unclosed markers and escapes stay literal", () => {
  const result = importManuscript(
    "## Literal\n\nfoo_bar_baz and 3 * 4 = 12 and unclosed **bold and _italic\n\\*star\\* \\_under\\_ \\# hash \\\\ slash",
  );
  const scene = sceneAt(result);
  expect(scene.doc.text).toBe(
    "foo_bar_baz and 3 * 4 = 12 and unclosed **bold and _italic\n*star* _under_ # hash \\ slash",
  );
  expect(scene.doc.marks).toEqual([]);
  expect(() => manuscript.parse(scene.doc)).not.toThrow();
});

test("escaped heading markers do not split scenes", () => {
  const result = importManuscript("Plain line\n\\# not a heading\n\n\\---\n\nStill plain");
  expect(result.scenes).toHaveLength(1);
  expect(result.scenes[0]?.title).toBe("Imported scene");
  expect(result.scenes[0]?.doc.text).toBe("Plain line\n# not a heading\n\n---\n\nStill plain");
});

test("splits on scene breaks only when no headings and breaks separate non-empty blocks", () => {
  const result = importManuscript(
    "First scene.\n\n---\n\nSecond scene.\n\n***\n\nThird scene.\n\n___\n\nFourth scene.",
  );
  expect(result.scenes).toHaveLength(4);
  expect(result.scenes.map((scene) => scene.title)).toEqual([
    "Imported scene",
    "Imported scene",
    "Imported scene",
    "Imported scene",
  ]);
  expect(result.scenes.map((scene) => scene.doc.text)).toEqual([
    "First scene.",
    "Second scene.",
    "Third scene.",
    "Fourth scene.",
  ]);

  const noSplit = importManuscript("---\n\nOnly scene.\n\n---");
  expect(noSplit.scenes).toHaveLength(1);
  expect(noSplit.scenes[0]?.doc.text).toBe("Only scene.");

  const plain = importManuscript("One paragraph.\n\nTwo paragraph.\nNothing else.");
  expect(plain.scenes).toHaveLength(1);
  expect(plain.scenes[0]?.doc.text).toBe("One paragraph.\n\nTwo paragraph.\nNothing else.");
});

test("round trips scenes exported by publishing.manuscriptFile", () => {
  const original = book("The <Book> [One](https://x.test)", [
    {
      title: "Chapter 1. *Beginnings* & <b>More</b>",
      text: "Hello, **not bold** and _not italic_ and `code` and [link](https://example.com).\n\nSecond <paragraph> with \\*literal\\*.",
    },
    {
      title: "Chapter 2",
      text: "Ink",
      marks: [
        { type: "bold", from: 0, to: 3 },
        { type: "italic", from: 0, to: 3 },
      ],
    },
    {
      title: "Chapter 3",
      text: "Hello world",
      marks: [
        { type: "bold", from: 0, to: 11 },
        { type: "italic", from: 6, to: 11 },
      ],
    },
  ]);

  const imported = importManuscript(manuscriptFile(original));
  expect(imported.scenes.map((scene) => scene.title)).toEqual(
    original.scenes.map((scene) => scene.title),
  );
  expect(imported.scenes.map((scene) => scene.doc.text)).toEqual(
    original.scenes.map((scene) => scene.doc.text),
  );
  expect(imported.scenes[1]?.doc.marks).toEqual(original.scenes[1]?.doc.marks);
  expect(imported.scenes[2]?.doc.marks).toEqual(original.scenes[2]?.doc.marks);
  for (const scene of imported.scenes) {
    expect(() => manuscript.parse(scene.doc)).not.toThrow();
  }
});

test("strips active html, comments, scripts, styles and markdown link destinations", () => {
  const result = importManuscript(
    '## Safe <b>Heading</b>\n\nHello <span onclick="x()">world</span> and 2 < 3 and 5 > 4.\n[click](javascript:alert(1)) and ![alt text](data:image/png;base64,AAAA) and [ok](https://example.com/path).\n<IMG SRC=x onerror=alert(1)>Visible',
  );
  expect(result.scenes).toHaveLength(1);
  const scene = sceneAt(result);
  expect(scene.title).toBe("Safe Heading");
  expect(scene.doc.text).toBe("Hello world and 2 < 3 and 5 > 4.\nclick and alt text and ok.\nVisible");
  expect(JSON.stringify(result)).not.toContain("javascript:");
  expect(JSON.stringify(result)).not.toContain("data:");
  expect(JSON.stringify(result)).not.toContain("onerror");

  const inline = importManuscript(
    "Before <SCRIPT type=\"x\">alert('secret')</SCRIPT> after <StYlE>.x{color:red}</StYlE><!-- hidden --> <b onclick='x'>Bold</b>",
  );
  const text = inline.scenes[0]?.doc.text ?? "";
  expect(text).not.toContain("secret");
  expect(text).not.toContain("color:red");
  expect(text).not.toContain("hidden");
  expect(text).not.toContain("script");
  expect(text).toContain("Before ");
  expect(text).toContain(" after ");
  expect(text).toContain("Bold");

  const unclosedScript = importManuscript("Safe before <script>alert(1)");
  expect(unclosedScript.scenes[0]?.doc.text).toBe("Safe before");
});

test("rejects inputs over the UTF-8 byte limit without echoing prose", () => {
  const oversized = `SECRET MANUSCRIPT PROSE ${"x".repeat(MAX_IMPORT_BYTES)}`;
  let thrown: unknown;
  try {
    importManuscript(oversized);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Error);
  const message = thrown instanceof Error ? thrown.message : "";
  expect(message).toMatch(/limit/i);
  expect(message).not.toContain("SECRET MANUSCRIPT PROSE");

  const multibyte = "é".repeat(MAX_IMPORT_BYTES / 2 + 1);
  expect(multibyte.length).toBeLessThan(MAX_IMPORT_BYTES);
  expect(() => importManuscript(multibyte)).toThrow(Error);
});

test("caps scenes at the default and custom limits with a warning", () => {
  const many = Array.from({ length: MAX_IMPORT_SCENES + 5 }, (_, index) => {
    return `# Scene ${index + 1}\n\nBody ${index + 1}.`;
  }).join("\n\n");
  const result = importManuscript(many);
  expect(result.scenes).toHaveLength(MAX_IMPORT_SCENES);
  expect(result.scenes[0]?.title).toBe("Scene 1");
  expect(result.scenes.at(-1)?.title).toBe(`Scene ${MAX_IMPORT_SCENES}`);
  expect(result.warnings.some((warning) => /scene/i.test(warning))).toBe(true);
  expect(() => importResult.parse(result)).not.toThrow();

  const custom = importManuscript("# A\n\nAlpha\n\n# B\n\nBeta\n\n# C\n\nGamma", { maxScenes: 2 });
  expect(custom.scenes.map((scene) => scene.title)).toEqual(["A", "B"]);
  expect(custom.warnings.length).toBeGreaterThan(0);
  expect(() => importResult.parse(custom)).not.toThrow();
});

test("handles empty or whitespace-only input and sanitized-to-empty input", () => {
  for (const input of ["", "   \n\t\r\n", "\0\0", "<script>alert(1)</script>", "<!-- only -->"]) {
    const result = importManuscript(input, { fallbackTitle: "Untitled" });
    expect(result.scenes).toHaveLength(1);
    expect(result.scenes[0]).toEqual({
      title: "Untitled",
      doc: { text: "", marks: [] },
      words: 0,
    });
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(() => manuscript.parse(sceneAt(result).doc)).not.toThrow();
    expect(() => importResult.parse(result)).not.toThrow();
  }
});

test("truncates oversized scenes cleanly at 200000 characters and drops invalid marks", () => {
  const long = `## Long\n\n**${"a".repeat(200_010)}**`;
  const result = importManuscript(long);
  const scene = sceneAt(result);
  expect(scene.doc.text.length).toBe(200_000);
  expect(scene.doc.marks).toEqual([{ type: "bold", from: 0, to: 200_000 }]);
  expect(result.warnings.some((warning) => /truncat/i.test(warning))).toBe(true);
  expect(() => manuscript.parse(scene.doc)).not.toThrow();

  const emoji = "😀";
  const boundary = `## Emoji\n\n${"a".repeat(199_999)}${emoji}`;
  const boundaryResult = importManuscript(boundary);
  expect(sceneAt(boundaryResult).doc.text.length).toBe(199_999);
  expect(() => manuscript.parse(sceneAt(boundaryResult).doc)).not.toThrow();
});

test("drops overflow marks beyond 5000 with a warning while remaining valid", () => {
  const input = `## Many\n\n${"***a*** ".repeat(2501)}`;
  const result = importManuscript(input);
  const scene = sceneAt(result);
  expect(scene.doc.marks.length).toBeLessThanOrEqual(5000);
  expect(result.warnings.some((warning) => /marks/i.test(warning))).toBe(true);
  expect(() => manuscript.parse(scene.doc)).not.toThrow();
  expect(() => importResult.parse(result)).not.toThrow();
});

test("ignores headings and scene breaks inside fenced code blocks and strips doctype/cdata", () => {
  const fenced = [
    "<!DOCTYPE html><![CDATA[hidden]]>Intro text.",
    "",
    "```python",
    "# not a scene heading",
    "---",
    "x = 1",
    "```",
    "",
    "Outro text.",
  ].join("\n");
  const result = importManuscript(fenced, { fallbackTitle: "Notes" });
  expect(result.scenes).toHaveLength(1);
  expect(result.scenes[0]?.title).toBe("Notes");
  expect(result.scenes[0]?.doc.text).toContain("# not a scene heading");
  expect(result.scenes[0]?.doc.text).toContain("Outro text.");
  expect(result.scenes[0]?.doc.text).not.toContain("DOCTYPE");
  expect(result.scenes[0]?.doc.text).not.toContain("hidden");
});
