import { describe, expect, test } from "bun:test";
import { type Diagnostic, type Manuscript, manuscript } from "@bookbind/core";
import { Editor, getSchema } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState } from "@tiptap/pm/state";
import {
  buildDiagnosticDecorations,
  DiagnosticsExtension,
  DiagnosticsPluginKey,
} from "./diagnosticsExtension.ts";
import { createManuscriptExtensions } from "./extensions.ts";
import {
  countWords,
  docToManuscript,
  manuscriptEquals,
  manuscriptToDoc,
  manuscriptToDocJSON,
  mapTextRangeToPmRanges,
  plainTextToSlice,
  sanitizePlainText,
  serializeSliceToPlainText,
} from "./manuscript.ts";

const schema = getSchema(createManuscriptExtensions());

function makeDiagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
  return {
    entityId: "11111111-1111-4111-8111-111111111111",
    version: 1,
    key: "eyes",
    from: 0,
    to: 5,
    actual: "green",
    expected: "amber",
    evidence: "Chapter 1 canon",
    message: "Eye color conflicts with canon",
    resolution: "Change to amber or update canon",
    severity: "warning",
    confidence: 0.92,
    ...overrides,
  };
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return item;
}

describe("manuscript schema constraints", () => {
  test("permits only doc, paragraph, text nodes and bold, italic marks", () => {
    expect(Object.keys(schema.nodes).sort()).toEqual(["doc", "paragraph", "text"]);
    expect(Object.keys(schema.marks).sort()).toEqual(["bold", "italic"]);
  });
});

describe("manuscript roundtrip conversion", () => {
  test("preserves empty document, blank lines, leading/trailing LF, and multiple newlines", () => {
    const cases = ["", "Single line", "\n", "\nLeading", "Trailing\n", "A\n\n\nB", "\n\n"];
    for (const text of cases) {
      const input: Manuscript = { text, marks: [] };
      expect(manuscript.parse(input)).toEqual(input);

      const doc = manuscriptToDoc(schema, input);
      expect(doc.childCount).toBe(text.split("\n").length);
      expect(docToManuscript(doc)).toEqual(input);

      const docFromJson = schema.nodeFromJSON(manuscriptToDocJSON(input));
      expect(docFromJson.eq(doc)).toBe(true);
      expect(manuscript.parse(docToManuscript(docFromJson))).toEqual(input);
    }
  });

  test("roundtrips overlapping bold/italic marks and coalesces adjacent runs within paragraphs", () => {
    const input: Manuscript = {
      text: "Mara held the lamp.\n\nHer amber eyes narrowed.",
      marks: [
        { type: "bold", from: 0, to: 9 },
        { type: "italic", from: 5, to: 18 },
        { type: "bold", from: 25, to: 35 },
        { type: "italic", from: 25, to: 35 },
      ],
    };
    expect(manuscript.parse(input)).toEqual(input);

    const doc = manuscriptToDoc(schema, input);
    const out = docToManuscript(doc);
    expect(manuscript.parse(out)).toEqual(input);
    expect(manuscriptEquals(out, input)).toBe(true);

    const docFromJson = schema.nodeFromJSON(manuscriptToDocJSON(input));
    expect(docFromJson.eq(doc)).toBe(true);
  });

  test("splits a mark spanning across a paragraph newline without losing styling or validity", () => {
    const input: Manuscript = {
      text: "First\nSecond",
      marks: [{ type: "bold", from: 0, to: 12 }],
    };
    expect(manuscript.parse(input)).toEqual(input);

    const doc = manuscriptToDoc(schema, input);
    const out = docToManuscript(doc);
    expect(manuscript.parse(out)).toEqual({
      text: "First\nSecond",
      marks: [
        { type: "bold", from: 0, to: 5 },
        { type: "bold", from: 6, to: 12 },
      ],
    });
    // Reloading the original spanning mark produces an identical ProseMirror doc.
    expect(manuscriptToDoc(schema, input).eq(manuscriptToDoc(schema, out))).toBe(true);
  });

  test("preserves exact UTF-16 offsets around astral emoji, surrogate pairs, and combining marks", () => {
    // "🌟" is 2 UTF-16 code units; "e\u0301" is 2 UTF-16 code units.
    const text = "🌟 Vale\n\nCafé e\u0301clair 👁️‍🗨️ end";
    const valeFrom = text.indexOf("Vale");
    const valeTo = valeFrom + "Vale".length;
    const endFrom = text.indexOf("end");
    const endTo = endFrom + "end".length;

    const input: Manuscript = {
      text,
      marks: [
        { type: "bold", from: valeFrom, to: valeTo },
        { type: "italic", from: endFrom, to: endTo },
      ],
    };
    expect(manuscript.parse(input)).toEqual(input);

    const doc = manuscriptToDoc(schema, input);
    const out = docToManuscript(doc);
    expect(out).toEqual(input);
    const firstMark = at(out.marks, 0);
    const secondMark = at(out.marks, 1);
    expect(text.slice(firstMark.from, firstMark.to)).toBe("Vale");
    expect(text.slice(secondMark.from, secondMark.to)).toBe("end");
  });
});

describe("injection safety and plain paste handling", () => {
  test("never parses HTML, scripts, entities, or Markdown syntax in manuscript text", () => {
    const hostile =
      '<b>bold</b><script>alert("xss")</script><img src=x onerror=1>\n&amp; &lt;h1&gt; **not bold** *not italic*';
    const input: Manuscript = { text: hostile, marks: [] };

    const doc = manuscriptToDoc(schema, input);
    expect(doc.childCount).toBe(2);
    expect(docToManuscript(doc)).toEqual(input);

    const docFromJson = schema.nodeFromJSON(manuscriptToDocJSON(input));
    expect(docToManuscript(docFromJson)).toEqual(input);

    doc.descendants((node) => {
      expect(["paragraph", "text"]).toContain(node.type.name);
      expect(node.marks).toHaveLength(0);
    });
  });

  test("plainTextToSlice strips CR/NUL, preserves blank lines, and drops all formatting on paste", () => {
    const base: Manuscript = {
      text: "Hello world",
      marks: [{ type: "bold", from: 0, to: 11 }],
    };
    const state = EditorState.create({ doc: manuscriptToDoc(schema, base) });
    // Caret between "Hello" and " world" (PM pos 6).
    const slice = plainTextToSlice(schema, "<b>one</b>\r\n\r\ntwo\rthree\0");
    const nextState = state.apply(state.tr.replaceRange(6, 6, slice));
    const result = docToManuscript(nextState.doc);

    expect(manuscript.parse(result)).toEqual(result);
    expect(result.text).toBe("Hello<b>one</b>\n\ntwo\nthree world");
    // Only the original surrounding bold fragments stay bold; pasted text is unformatted.
    expect(result.marks).toEqual([
      { type: "bold", from: 0, to: 5 },
      { type: "bold", from: 26, to: 32 },
    ]);
    expect(result.text.slice(0, 5)).toBe("Hello");
    expect(result.text.slice(26, 32)).toBe(" world");
  });

  test("serializeSliceToPlainText preserves single LF and blank paragraphs on copy/paste", () => {
    const input: Manuscript = { text: "Alpha\n\nBeta\nGamma", marks: [] };
    const doc = manuscriptToDoc(schema, input);
    const fullSlice = doc.slice(0, doc.content.size);
    const copied = serializeSliceToPlainText(fullSlice);
    expect(copied).toBe("Alpha\n\nBeta\nGamma");

    const emptyState = EditorState.create({ doc: manuscriptToDoc(schema, { text: "", marks: [] }) });
    const pastedState = emptyState.apply(
      emptyState.tr.replaceSelection(plainTextToSlice(schema, copied)),
    );
    expect(docToManuscript(pastedState.doc)).toEqual(input);
  });

  test("sanitizePlainText removes NUL bytes and normalizes CRLF and lone CR", () => {
    expect(sanitizePlainText("a\r\nb\rc\0d\r\n")).toBe("a\nb\ncd\n");
  });
});

describe("diagnostic boundary offsets and ProseMirror decorations", () => {
  test("maps UTF-16 offsets accurately across leading, blank, middle, and trailing paragraphs", () => {
    const text = "\n\n🌟 green\n\neyes\n";
    const doc = manuscriptToDoc(schema, { text, marks: [] });

    const greenFrom = text.indexOf("green");
    const greenTo = greenFrom + "green".length;
    const eyesFrom = text.indexOf("eyes");
    const eyesTo = eyesFrom + "eyes".length;

    const greenRanges = mapTextRangeToPmRanges(doc, greenFrom, greenTo);
    expect(greenRanges).toHaveLength(1);
    const greenRange = at(greenRanges, 0);
    expect(doc.textBetween(greenRange.from, greenRange.to)).toBe("green");

    const eyesRanges = mapTextRangeToPmRanges(doc, eyesFrom, eyesTo);
    expect(eyesRanges).toHaveLength(1);
    const eyesRange = at(eyesRanges, 0);
    expect(doc.textBetween(eyesRange.from, eyesRange.to)).toBe("eyes");

    const fullDoc = manuscriptToDoc(schema, { text: "Start\nEnd", marks: [] });
    const startRange = at(mapTextRangeToPmRanges(fullDoc, 0, 5), 0);
    const endRange = at(mapTextRangeToPmRanges(fullDoc, 6, 9), 0);
    expect(fullDoc.textBetween(startRange.from, startRange.to)).toBe("Start");
    expect(fullDoc.textBetween(endRange.from, endRange.to)).toBe("End");
  });

  test("splits cross-paragraph diagnostic ranges into valid per-paragraph inline decorations", () => {
    const text = "green\n\neyes";
    const doc = manuscriptToDoc(schema, { text, marks: [] });
    const ranges = mapTextRangeToPmRanges(doc, 0, text.length);

    expect(ranges).toHaveLength(2);
    const first = at(ranges, 0);
    const second = at(ranges, 1);
    expect(doc.textBetween(first.from, first.to)).toBe("green");
    expect(doc.textBetween(second.from, second.to)).toBe("eyes");
  });

  test("handles out-of-bounds, inverted, empty, NaN, and newline-only ranges without throwing", () => {
    const text = "Alpha\nBeta";
    const doc = manuscriptToDoc(schema, { text, marks: [] });

    const clamped = mapTextRangeToPmRanges(doc, -50, 999);
    expect(clamped).toHaveLength(2);
    expect(doc.textBetween(at(clamped, 0).from, at(clamped, 0).to)).toBe("Alpha");
    expect(doc.textBetween(at(clamped, 1).from, at(clamped, 1).to)).toBe("Beta");

    expect(mapTextRangeToPmRanges(doc, 3, 3)).toEqual([]);
    expect(mapTextRangeToPmRanges(doc, 5, 2)).toEqual([]);
    expect(mapTextRangeToPmRanges(doc, Number.NaN, 4)).toEqual([]);
    expect(mapTextRangeToPmRanges(doc, 5, 6)).toEqual([]); // index 5 is '\n'

    const emptyDoc = manuscriptToDoc(schema, { text: "", marks: [] });
    expect(mapTextRangeToPmRanges(emptyDoc, 0, 5)).toEqual([]);
  });

  test("plugin maps decorations across edits without edge-stretching and rebuilds via meta", () => {
    const text = "Her green eyes flashed.";
    const diag = makeDiagnostic({
      from: text.indexOf("green"),
      to: text.indexOf("green") + "green".length,
      severity: "error",
    });

    const configured = DiagnosticsExtension.configure({
      getDiagnostics: () => [diag],
      onDiagnostic: () => {},
    });
    const plugins = configured.config.addProseMirrorPlugins?.call({
      name: configured.name,
      options: configured.options,
      storage: {},
      editor: {} as never,
      type: null,
      parent: undefined,
    });
    expect(plugins).toBeDefined();

    let state = EditorState.create({
      doc: manuscriptToDoc(schema, { text, marks: [] }),
      plugins: plugins ?? [],
    });

    const initial = DiagnosticsPluginKey.getState(state)?.decorations.find() ?? [];
    expect(initial).toHaveLength(1);
    expect(state.doc.textBetween(at(initial, 0).from, at(initial, 0).to)).toBe("green");

    // Typing before "green" shifts the decoration so it remains pinned to "green".
    state = state.apply(state.tr.insertText("Quietly, ", 1));
    const shifted = DiagnosticsPluginKey.getState(state)?.decorations.find() ?? [];
    expect(shifted).toHaveLength(1);
    expect(state.doc.textBetween(at(shifted, 0).from, at(shifted, 0).to)).toBe("green");

    // Typing immediately after "green" does NOT stretch the highlight (inclusiveEnd: false).
    state = state.apply(state.tr.insertText("ish", at(shifted, 0).to));
    const atEdge = DiagnosticsPluginKey.getState(state)?.decorations.find() ?? [];
    expect(atEdge).toHaveLength(1);
    expect(state.doc.textBetween(at(atEdge, 0).from, at(atEdge, 0).to)).toBe("green");

    // Updating diagnostics via plugin meta replaces the decoration set cleanly.
    const currentText = docToManuscript(state.doc).text;
    const flashedFrom = currentText.indexOf("flashed");
    const nextDiag = makeDiagnostic({
      from: flashedFrom,
      to: flashedFrom + "flashed".length,
      actual: "flashed",
      severity: "warning",
    });
    state = state.apply(state.tr.setMeta(DiagnosticsPluginKey, { diagnostics: [nextDiag] }));
    const replaced = DiagnosticsPluginKey.getState(state)?.decorations.find() ?? [];
    expect(replaced).toHaveLength(1);
    expect(state.doc.textBetween(at(replaced, 0).from, at(replaced, 0).to)).toBe("flashed");

    // Deleting the highlighted span removes the decoration cleanly.
    state = state.apply(state.tr.delete(at(replaced, 0).from, at(replaced, 0).to));
    expect(DiagnosticsPluginKey.getState(state)?.decorations.find() ?? []).toHaveLength(0);
  });

  test("orders overlapping warning and error diagnostics so error wins on shared spans", () => {
    const text = "bright green eyes";
    const doc = manuscriptToDoc(schema, { text, marks: [] });
    const warning = makeDiagnostic({ from: 0, to: 17, severity: "warning", actual: text });
    const error = makeDiagnostic({ from: 7, to: 12, severity: "error", actual: "green" });

    const decos = buildDiagnosticDecorations(doc, [error, warning]);
    const all = decos.find();
    expect(all).toHaveLength(2);
    const texts = all.map((d) => doc.textBetween(d.from, d.to)).sort();
    expect(texts).toEqual(["bright green eyes", "green"]);

    // Verify error decoration carries index 0 and warning carries index 1.
    const errorDeco = all.find((d) => doc.textBetween(d.from, d.to) === "green");
    expect((errorDeco?.spec as { diagnosticIndex?: number } | undefined)?.diagnosticIndex).toBe(0);
  });
});

describe("word count", () => {
  test("counts words across blank lines and unicode text", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\n\t  ")).toBe(0);
    expect(countWords("Hello")).toBe(1);
    expect(countWords("Her amber eyes\n\nwatched Café.")).toBe(5);
  });
});

describe("headless Tiptap editor commands and external sync", () => {
  test("supports bold, italic, undo, redo, and silent external value replacement", () => {
    const emitted: Manuscript[] = [];
    const initial: Manuscript = { text: "Her green eyes", marks: [] };
    const initialDiag = makeDiagnostic({ from: 4, to: 9, actual: "green", severity: "error" });

    const editor = new Editor({
      element: null,
      extensions: createManuscriptExtensions({
        getDiagnostics: () => [initialDiag],
      }),
      content: manuscriptToDocJSON(initial),
      enableInputRules: false,
      enablePasteRules: false,
      onUpdate({ editor: active }) {
        emitted.push(docToManuscript(active.state.doc));
      },
    });

    try {
      // Headless `element: null` skips view mount, so attach extensionManager plugins explicitly.
      editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));

      // Select "green" (PM pos 5..10), apply bold, close undo group, then apply italic.
      editor.commands.setTextSelection({ from: 5, to: 10 });
      editor.commands.toggleBold();
      editor.view.dispatch(closeHistory(editor.state.tr));
      editor.commands.toggleItalic();

      expect(emitted).toHaveLength(2);
      expect(at(emitted, 1)).toEqual({
        text: "Her green eyes",
        marks: [
          { type: "bold", from: 4, to: 9 },
          { type: "italic", from: 4, to: 9 },
        ],
      });
      expect(editor.can().undo()).toBe(true);

      // Undo italic, then redo it.
      editor.commands.undo();
      expect(docToManuscript(editor.state.doc).marks).toEqual([{ type: "bold", from: 4, to: 9 }]);
      expect(editor.can().redo()).toBe(true);

      editor.commands.redo();
      expect(docToManuscript(editor.state.doc).marks).toEqual([
        { type: "bold", from: 4, to: 9 },
        { type: "italic", from: 4, to: 9 },
      ]);

      // External value replacement must update doc + diagnostics without calling onUpdate
      // and must reset stale history cleanly.
      const countBeforeReplace = emitted.length;
      const external: Manuscript = { text: "Her amber eyes\n\nSteady.", marks: [] };
      const externalDiag = makeDiagnostic({
        from: 16,
        to: 22,
        actual: "Steady",
        severity: "warning",
      });

      const nextDoc = manuscriptToDoc(editor.schema, external);
      const nextState = EditorState.create({
        doc: nextDoc,
        plugins: editor.state.plugins,
      });
      editor.view.updateState(nextState);
      editor.view.dispatch(
        editor.state.tr
          .setMeta(DiagnosticsPluginKey, { diagnostics: [externalDiag] })
          .setMeta("preventUpdate", true)
          .setMeta("addToHistory", false),
      );

      expect(emitted).toHaveLength(countBeforeReplace);
      expect(docToManuscript(editor.state.doc)).toEqual(external);
      expect(editor.can().undo()).toBe(false);
      const rebuiltDecos = DiagnosticsPluginKey.getState(editor.state)?.decorations.find() ?? [];
      expect(rebuiltDecos).toHaveLength(1);
      expect(editor.state.doc.textBetween(at(rebuiltDecos, 0).from, at(rebuiltDecos, 0).to)).toBe(
        "Steady",
      );
    } finally {
      editor.destroy();
    }
  });
});
