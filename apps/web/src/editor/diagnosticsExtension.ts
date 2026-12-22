import type { Diagnostic } from "@bookbind/core";
import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createTextOffsetMapper } from "./manuscript.ts";

export type DiagnosticsPluginState = {
  diagnostics: readonly Diagnostic[];
  decorations: DecorationSet;
};

export type DiagnosticsPluginMeta = {
  diagnostics: readonly Diagnostic[];
};

export const DiagnosticsPluginKey = new PluginKey<DiagnosticsPluginState>("manuscript-diagnostics");

type DiagnosticDecorationSpec = {
  inclusiveStart: false;
  inclusiveEnd: false;
  diagnostic: Diagnostic;
  diagnosticIndex: number;
  spanLength: number;
};

function severityRank(severity: Diagnostic["severity"]): number {
  return severity === "error" ? 2 : 1;
}

function diagnosticTooltip(item: Diagnostic): string {
  return item.expected ? `${item.message} (${item.expected})` : item.message;
}

/**
 * Builds ProseMirror inline decorations for all in-bounds continuity diagnostics.
 * Lower-priority (warnings, wider spans) decorations are added first so that when
 * diagnostics overlap, higher-priority (errors, narrower spans) win non-class
 * attributes like `data-diagnostic-index` and `title`.
 */
export function buildDiagnosticDecorations(
  doc: ProseMirrorNode,
  diagnostics: readonly Diagnostic[],
): DecorationSet {
  if (diagnostics.length === 0) {
    return DecorationSet.empty;
  }

  const mapRange = createTextOffsetMapper(doc);
  const indexed = diagnostics.map((item, index) => ({
    item,
    index,
    spanLength: Math.max(0, item.to - item.from),
  }));

  // Apply lower priority first so higher priority (error > warning, narrower > wider)
  // overwrites data-diagnostic-index and title on overlapping spans.
  indexed.sort((a, b) => {
    const rankDiff = severityRank(a.item.severity) - severityRank(b.item.severity);
    if (rankDiff !== 0) return rankDiff;
    const lenDiff = b.spanLength - a.spanLength;
    if (lenDiff !== 0) return lenDiff;
    return a.index - b.index;
  });

  const decorations: Decoration[] = [];
  for (const { item, index, spanLength } of indexed) {
    const ranges = mapRange(item.from, item.to);
    for (const range of ranges) {
      const severityClass =
        item.severity === "error" ? "manuscript-diagnostic-error" : "manuscript-diagnostic-warning";
      const spec: DiagnosticDecorationSpec = {
        inclusiveStart: false,
        inclusiveEnd: false,
        diagnostic: item,
        diagnosticIndex: index,
        spanLength,
      };
      decorations.push(
        Decoration.inline(
          range.from,
          range.to,
          {
            class: `manuscript-diagnostic ${severityClass}`,
            "data-diagnostic-index": String(index),
            "data-diagnostic-severity": item.severity,
            "data-diagnostic-entity-id": item.entityId,
            "data-diagnostic-key": item.key,
            title: diagnosticTooltip(item),
          },
          spec,
        ),
      );
    }
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

function pickTopDiagnosticAtPos(decorations: DecorationSet, pos: number): Diagnostic | null {
  const hits = decorations.find(pos, pos);
  if (hits.length === 0) return null;

  let best: DiagnosticDecorationSpec | null = null;
  for (const hit of hits) {
    const spec = hit.spec as Partial<DiagnosticDecorationSpec> | undefined;
    if (!spec?.diagnostic) continue;
    if (!best) {
      best = spec as DiagnosticDecorationSpec;
      continue;
    }
    const rankDiff = severityRank(spec.diagnostic.severity) - severityRank(best.diagnostic.severity);
    if (rankDiff > 0) {
      best = spec as DiagnosticDecorationSpec;
    } else if (rankDiff === 0 && (spec.spanLength ?? Infinity) < best.spanLength) {
      best = spec as DiagnosticDecorationSpec;
    }
  }

  return best?.diagnostic ?? null;
}

function findDiagnosticIndexFromTarget(target: EventTarget | null): number | null {
  if (!target) return null;
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const match = element?.closest("[data-diagnostic-index]");
  if (!match) return null;
  const raw = match.getAttribute("data-diagnostic-index");
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export type DiagnosticsExtensionOptions = {
  getDiagnostics: () => readonly Diagnostic[];
  onDiagnostic: (item: Diagnostic) => void;
};

export const DiagnosticsExtension = Extension.create<DiagnosticsExtensionOptions>({
  name: "manuscriptDiagnostics",

  addOptions() {
    return {
      getDiagnostics: () => [],
      onDiagnostic: () => {},
    };
  },

  addProseMirrorPlugins() {
    const { getDiagnostics, onDiagnostic } = this.options;

    return [
      new Plugin<DiagnosticsPluginState>({
        key: DiagnosticsPluginKey,
        state: {
          init(_config, state) {
            const diagnostics = getDiagnostics();
            return {
              diagnostics,
              decorations: buildDiagnosticDecorations(state.doc, diagnostics),
            };
          },
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(DiagnosticsPluginKey) as DiagnosticsPluginMeta | undefined;
            if (meta) {
              return {
                diagnostics: meta.diagnostics,
                decorations: buildDiagnosticDecorations(newState.doc, meta.diagnostics),
              };
            }
            if (tr.docChanged) {
              return {
                diagnostics: prev.diagnostics,
                decorations: prev.decorations.map(tr.mapping, newState.doc),
              };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            return DiagnosticsPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            click(view, event) {
              const index = findDiagnosticIndexFromTarget(event.target);
              if (index === null) return false;
              const pluginState = DiagnosticsPluginKey.getState(view.state);
              const item = pluginState?.diagnostics[index];
              if (!item) return false;
              onDiagnostic(item);
              // Allow ProseMirror to still place the caret where the author clicked.
              return false;
            },
          },
          handleKeyDown(view, event) {
            if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
            if (event.key !== "Enter") return false;
            const pluginState = DiagnosticsPluginKey.getState(view.state);
            if (!pluginState) return false;
            const item = pickTopDiagnosticAtPos(pluginState.decorations, view.state.selection.from);
            if (!item) return false;
            event.preventDefault();
            onDiagnostic(item);
            return true;
          },
        },
      }),
    ];
  },
});
