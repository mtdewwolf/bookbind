import type { Diagnostic } from "@bookbind/core";
import { type AnyExtension, Extension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";
import { DiagnosticsExtension } from "./diagnosticsExtension.ts";

/**
 * Maps Shift-Enter to a plain paragraph break so hardBreak nodes are never
 * introduced into the manuscript schema.
 */
const PlainParagraphBreak = Extension.create({
  name: "plainParagraphBreak",

  addKeyboardShortcuts() {
    return {
      "Shift-Enter": () => this.editor.commands.splitBlock(),
    };
  },
});

export type ManuscriptExtensionsOptions = {
  placeholder?: string;
  getDiagnostics?: () => readonly Diagnostic[];
  onDiagnostic?: (item: Diagnostic) => void;
};

/**
 * Returns the strict Bookbind manuscript extension set:
 * - Nodes: `doc`, `paragraph`, `text` only (no headings, lists, hardBreak, code, blockquote, etc.)
 * - Marks: `bold`, `italic` only
 * - History: `undoRedo`
 * - Continuity diagnostics: ProseMirror inline decorations
 */
export function createManuscriptExtensions(options: ManuscriptExtensionsOptions = {}): AnyExtension[] {
  const extensions: AnyExtension[] = [
    StarterKit.configure({
      blockquote: false,
      bulletList: false,
      code: false,
      codeBlock: false,
      dropcursor: false,
      gapcursor: false,
      hardBreak: false,
      heading: false,
      horizontalRule: false,
      link: false,
      listItem: false,
      listKeymap: false,
      orderedList: false,
      strike: false,
      trailingNode: false,
      underline: false,
    }),
    PlainParagraphBreak,
    DiagnosticsExtension.configure({
      getDiagnostics: options.getDiagnostics ?? (() => []),
      onDiagnostic: options.onDiagnostic ?? (() => {}),
    }),
  ];

  if (options.placeholder) {
    extensions.push(
      Placeholder.configure({
        placeholder: options.placeholder,
        emptyEditorClass: "manuscript-empty",
      }),
    );
  }

  return extensions;
}
