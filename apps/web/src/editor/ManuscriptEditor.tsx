import type { Diagnostic, Manuscript } from "@bookbind/core";
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Italic, Minus, Redo2, Undo2 } from "lucide-react";
import { type MouseEvent, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { DiagnosticsPluginKey } from "./diagnosticsExtension.ts";
import { createManuscriptExtensions } from "./extensions.ts";
import {
  countWords,
  docToManuscript,
  manuscriptEquals,
  manuscriptToDoc,
  manuscriptToDocJSON,
  plainTextToSlice,
  sanitizePlainText,
  serializeSliceToPlainText,
} from "./manuscript.ts";
import "./ManuscriptEditor.css";

export type ManuscriptEditorProps = {
  value: Manuscript;
  onChange: (value: Manuscript) => void;
  diagnostics: Diagnostic[];
  onDiagnostic: (item: Diagnostic) => void;
  onSelectionChange?: (selectedText: string) => void;
  readOnly?: boolean;
  heading?: ReactNode;
  tools?: ReactNode;
};

const DEFAULT_PLACEHOLDER = "Begin the scene…";

export function ManuscriptEditor({
  value,
  onChange,
  diagnostics,
  onDiagnostic,
  onSelectionChange,
  readOnly = false,
  heading,
  tools,
}: ManuscriptEditorProps) {
  const onChangeRef = useRef(onChange);
  const onDiagnosticRef = useRef(onDiagnostic);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const diagnosticsRef = useRef<readonly Diagnostic[]>(diagnostics);
  const readOnlyRef = useRef(readOnly);

  // Track the latest prop reference synced into ProseMirror and the latest
  // value emitted by user edits so parent echoes preserve caret and history.
  const lastSyncedValueRef = useRef<Manuscript>(value);
  const lastEmittedValueRef = useRef<Manuscript | null>(value);
  const lastDiagnosticsRef = useRef<readonly Diagnostic[]>(diagnostics);

  const initialContentRef = useRef<JSONContent | null>(null);
  if (initialContentRef.current === null) {
    initialContentRef.current = manuscriptToDocJSON(value);
  }

  const extensions = useMemo(
    () =>
      createManuscriptExtensions({
        placeholder: DEFAULT_PLACEHOLDER,
        getDiagnostics: () => diagnosticsRef.current,
        onDiagnostic: (item) => onDiagnosticRef.current(item),
      }),
    [],
  );

  const editor = useEditor({
    extensions,
    content: initialContentRef.current,
    editable: !readOnly,
    enableInputRules: false,
    enablePasteRules: false,
    coreExtensionOptions: {
      clipboardTextSerializer: {
        blockSeparator: "\n",
      },
    },
    editorProps: {
      attributes: () => {
        const attrs: Record<string, string> = {
          class: "manuscript-content",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": "Scene text",
          spellcheck: "true",
        };
        if (readOnlyRef.current) {
          attrs["aria-readonly"] = "true";
        }
        return attrs;
      },
      clipboardTextSerializer: serializeSliceToPlainText,
      transformPastedHTML: () => "",
      handlePaste(view, event) {
        if (!view.editable) return true;
        event.preventDefault();
        const raw = event.clipboardData?.getData("text/plain") ?? "";
        if (!raw) return true;
        const slice = plainTextToSlice(view.state.schema, raw);
        const tr = view.state.tr
          .replaceSelection(slice)
          .scrollIntoView()
          .setMeta("paste", true)
          .setMeta("uiEvent", "paste");
        view.dispatch(tr);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        if (moved) return false;
        if (!view.editable) return true;
        event.preventDefault();
        const raw = event.dataTransfer?.getData("text/plain") ?? "";
        if (!raw) return true;
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const insertPos = coords?.pos ?? view.state.selection.from;
        const slice = plainTextToSlice(view.state.schema, raw);
        const tr = view.state.tr
          .replaceRange(insertPos, insertPos, slice)
          .scrollIntoView()
          .setMeta("uiEvent", "drop");
        view.dispatch(tr);
        return true;
      },
      handleTextInput(view, from, to, text) {
        if (!text.includes("\r") && !text.includes("\0")) return false;
        const slice = plainTextToSlice(view.state.schema, sanitizePlainText(text));
        view.dispatch(view.state.tr.replaceRange(from, to, slice).scrollIntoView());
        return true;
      },
    },
    onUpdate({ editor: activeEditor }) {
      const next = docToManuscript(activeEditor.state.doc);
      lastEmittedValueRef.current = next;
      onChangeRef.current(next);
    },
    onSelectionUpdate({ editor: activeEditor }) {
      const cb = onSelectionChangeRef.current;
      if (!cb) return;
      if (activeEditor.state.selection.empty) {
        cb("");
        return;
      }
      cb(serializeSliceToPlainText(activeEditor.state.selection.content()));
    },
  });

  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onDiagnosticRef.current = onDiagnostic;
    onSelectionChangeRef.current = onSelectionChange;
    diagnosticsRef.current = diagnostics;
    readOnlyRef.current = readOnly;
  }, [onChange, onDiagnostic, onSelectionChange, diagnostics, readOnly]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const shouldBeEditable = !readOnly;
    if (editor.isEditable !== shouldBeEditable) {
      editor.setEditable(shouldBeEditable, false);
    }
  }, [editor, readOnly]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === lastSyncedValueRef.current) return;

    lastSyncedValueRef.current = value;

    if (lastEmittedValueRef.current && manuscriptEquals(value, lastEmittedValueRef.current)) {
      return;
    }

    const nextDoc = manuscriptToDoc(editor.schema, value);
    if (editor.state.doc.eq(nextDoc)) {
      lastEmittedValueRef.current = docToManuscript(nextDoc);
      return;
    }

    lastEmittedValueRef.current = docToManuscript(nextDoc);
    const plugins =
      editor.state.plugins.length > 0 ? editor.state.plugins : editor.extensionManager.plugins;
    const nextState = EditorState.create({
      doc: nextDoc,
      plugins,
    });
    editor.view.updateState(nextState);
    editor.view.dispatch(
      editor.state.tr
        .setMeta(DiagnosticsPluginKey, { diagnostics })
        .setMeta("preventUpdate", true)
        .setMeta("addToHistory", false),
    );
    lastDiagnosticsRef.current = diagnostics;
  }, [editor, value, diagnostics]);

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (diagnostics === lastDiagnosticsRef.current) return;
    lastDiagnosticsRef.current = diagnostics;
    editor.view.dispatch(
      editor.state.tr
        .setMeta(DiagnosticsPluginKey, { diagnostics })
        .setMeta("preventUpdate", true)
        .setMeta("addToHistory", false),
    );
  }, [editor, diagnostics]);

  const toolbar = useEditorState({
    editor,
    selector: ({ editor: activeEditor }) => {
      if (!activeEditor || activeEditor.isDestroyed) {
        return {
          isBold: false,
          isItalic: false,
          canUndo: false,
          canRedo: false,
          wordCount: countWords(value.text),
        };
      }
      const plainText = activeEditor.state.doc.textBetween(0, activeEditor.state.doc.content.size, "\n");
      return {
        isBold: activeEditor.isActive("bold"),
        isItalic: activeEditor.isActive("italic"),
        canUndo: activeEditor.can().undo(),
        canRedo: activeEditor.can().redo(),
        wordCount: countWords(plainText),
      };
    },
  });

  const keepFocus = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const handleSurfaceMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest(".manuscript-content, input, button"))
      return;
    if (!editor || editor.isDestroyed || readOnly) return;
    event.preventDefault();
    editor.commands.focus("end");
  };

  const wordLabel = toolbar.wordCount === 1 ? "1 word" : `${toolbar.wordCount} words`;

  return (
    <div className="manuscript-editor" data-readonly={readOnly ? "true" : undefined}>
      <div className="manuscript-toolbar" role="toolbar" aria-label="Formatting">
        <div className="manuscript-toolbar-group">
          <button
            type="button"
            className="manuscript-toolbar-button"
            aria-label="Bold"
            aria-pressed={toolbar.isBold}
            aria-keyshortcuts="Control+B Meta+B"
            title="Bold"
            disabled={readOnly || !editor}
            onMouseDown={keepFocus}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold size={15} strokeWidth={2} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="manuscript-toolbar-button"
            aria-label="Italic"
            aria-pressed={toolbar.isItalic}
            aria-keyshortcuts="Control+I Meta+I"
            title="Italic"
            disabled={readOnly || !editor}
            onMouseDown={keepFocus}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic size={15} strokeWidth={2} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="manuscript-toolbar-button"
            aria-label="Insert scene break"
            title="Insert scene break (* * *)"
            disabled={readOnly || !editor}
            onMouseDown={keepFocus}
            onClick={() =>
              editor
                ?.chain()
                .focus()
                .insertContent([
                  { type: "paragraph", content: [{ type: "text", text: "* * *" }] },
                  { type: "paragraph" },
                ])
                .run()
            }
          >
            <Minus size={15} strokeWidth={2} aria-hidden="true" />
          </button>
          <span className="manuscript-toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="manuscript-toolbar-button"
            aria-label="Undo"
            aria-keyshortcuts="Control+Z Meta+Z"
            title="Undo"
            disabled={readOnly || !editor || !toolbar.canUndo}
            onMouseDown={keepFocus}
            onClick={() => editor?.chain().focus().undo().run()}
          >
            <Undo2 size={15} strokeWidth={1.85} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="manuscript-toolbar-button"
            aria-label="Redo"
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
            title="Redo"
            disabled={readOnly || !editor || !toolbar.canRedo}
            onMouseDown={keepFocus}
            onClick={() => editor?.chain().focus().redo().run()}
          >
            <Redo2 size={15} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
        <div className="manuscript-toolbar-meta">
          <span className="manuscript-word-count">{wordLabel}</span>
          {tools}
        </div>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: clicking empty margin below prose focuses the editor */}
      <div className="manuscript-surface" onMouseDown={handleSurfaceMouseDown}>
        <div className="manuscript-surface-inner">
          {heading}
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  );
}
