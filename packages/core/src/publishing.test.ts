import { expect, test } from "bun:test";
import type { Manuscript } from "./index";
import { type Snapshot, snapshot } from "./protocol";
import { manuscriptFile, markdown } from "./publishing";

const doc = (text: string, marks: Manuscript["marks"] = []): Manuscript => ({ text, marks });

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

test("ordinary sentence punctuation stays readable without backslashes", () => {
  const text = "Hello, world! It isn't over. Wait... really? Well-known writer; 3.5 stars: fine.";
  expect(markdown(doc(text))).toBe(text);
});

test("paragraph boundaries and line breaks are preserved exactly", () => {
  const text = "First paragraph.\nStill the first.\n\nSecond paragraph.\nSecond line.\n";
  expect(markdown(doc(text))).toBe(text);
});

test("bold and italic wrap marked words and compose when nested", () => {
  expect(markdown(doc("Hello world", [{ type: "bold", from: 0, to: 5 }]))).toBe("**Hello** world");
  expect(markdown(doc("Hello world", [{ type: "italic", from: 6, to: 11 }]))).toBe("Hello _world_");
  expect(
    markdown(
      doc("Hello world", [
        { type: "bold", from: 0, to: 11 },
        { type: "italic", from: 6, to: 11 },
      ]),
    ),
  ).toBe("**Hello _world_**");
  expect(
    markdown(
      doc("Ink", [
        { type: "bold", from: 0, to: 3 },
        { type: "italic", from: 0, to: 3 },
      ]),
    ),
  ).toBe("**_Ink_**");
});

test("overlapping bold and italic ranges keep both marks and all text", () => {
  expect(
    markdown(
      doc("abcdefgh", [
        { type: "bold", from: 0, to: 5 },
        { type: "italic", from: 3, to: 8 },
      ]),
    ),
  ).toBe("**abc_de_**_fgh_");
  expect(
    markdown(
      doc("abcdefgh", [
        { type: "italic", from: 0, to: 5 },
        { type: "bold", from: 3, to: 8 },
      ]),
    ),
  ).toBe("_abc**de**_**fgh**");
});

test("marks do not swallow surrounding whitespace and reopen across line breaks", () => {
  expect(markdown(doc("Hello world", [{ type: "bold", from: 0, to: 6 }]))).toBe("**Hello** world");
  expect(markdown(doc("One\nTwo", [{ type: "bold", from: 0, to: 7 }]))).toBe("**One**\n**Two**");
  expect(markdown(doc("One\n\nTwo", [{ type: "italic", from: 0, to: 8 }]))).toBe("_One_\n\n_Two_");
});

test("literal HTML, scripts, entities and markdown punctuation cannot become active markup", () => {
  expect(markdown(doc("<script>alert('x')</script>"))).toBe("\\<script\\>alert('x')\\</script\\>");
  expect(markdown(doc("Tom & Jerry &amp; <b>bold</b>"))).toBe("Tom & Jerry \\&amp; \\<b\\>bold\\</b\\>");
  expect(markdown(doc("*stars* and _under_ and `code` and ~~strike~~"))).toBe(
    "\\*stars\\* and \\_under\\_ and \\`code\\` and \\~\\~strike\\~\\~",
  );
});

test("link-like text stays literal, including markdown links, autolinks and bare URLs", () => {
  expect(markdown(doc("[click](https://example.com)"))).toBe("\\[click\\]\\(https\\://example.com)");
  expect(markdown(doc("![alt](image.png)"))).toBe("!\\[alt\\]\\(image.png)");
  expect(markdown(doc("<https://example.com>"))).toBe("\\<https\\://example.com\\>");
  expect(markdown(doc("See https://example.com, www.example.com or a@b.com."))).toBe(
    "See https\\://example.com, www\\.example.com or a\\@b.com.",
  );
  expect(markdown(doc("Plain (parentheses) stay readable."))).toBe("Plain (parentheses) stay readable.");
});

test("block syntax at line starts is escaped without touching ordinary prose", () => {
  expect(markdown(doc("# Not a heading\n- not a list\n1. not ordered\n---\n> not a quote"))).toBe(
    "\\# Not a heading\n\\- not a list\n1\\. not ordered\n\\---\n\\> not a quote",
  );
  expect(markdown(doc("C# 8 costs $5.50; 1.5 kg is fine. e-mail under_score."))).toBe(
    "C# 8 costs $5.50; 1.5 kg is fine. e-mail under\\_score.",
  );
});

test("manuscript export keeps titles literal and readable with formatting in scenes", () => {
  const snapshotValue = book("The <script> [Book](https://x.test)! #1", [
    {
      title: "Chapter 1. *Beginnings* & <b>More</b>",
      text: "Hello, world!\n\n**not bold**",
    },
    {
      title: "Chapter 2",
      text: "Ink",
      marks: [{ type: "bold", from: 0, to: 3 }],
    },
  ]);
  expect(manuscriptFile(snapshotValue)).toBe(
    "# The \\<script\\> \\[Book\\]\\(https\\://x.test)! #1\n\n" +
      "## Chapter 1. \\*Beginnings\\* & \\<b\\>More\\</b\\>\n\n" +
      "Hello, world!\n\n\\*\\*not bold\\*\\*\n\n" +
      "## Chapter 2\n\n**Ink**\n",
  );
});
