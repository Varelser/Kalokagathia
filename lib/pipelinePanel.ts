// pipelinePanel.ts — panel display text (unit GRAPH-SURFACE).
//
// A panel node (lib/pipelineGraph.ts) is the authoring
// surface's text part (the Grasshopper Panel shape): it
// carries authored text in its params and shows whatever
// its wired inputs fold to statically. This module is the
// pure display side: given a graph, a panel node and a
// static evaluation (lib/pipelineListEval.ts), it composes
// the lines the canvas renders. A panel has no outputs, so
// nothing here feeds evaluation or compilation — a source
// that does not fold statically is simply not shown (the
// panel never invents a value).
//
// The line cap is a display cap only: the folded value
// itself is untouched, and a truncated display says how
// many lines it left out.

import {
  pipelinePanelText,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import type {
  PipelineListEvalResult,
  PipelineStaticValue,
} from './pipelineListEval';
import type { PipelineTree } from './pipelineTree';

/** Maximum lines a panel display composes (display only). */
export const PIPELINE_PANEL_DISPLAY_MAX_LINES = 100;

/** Format one folded value as display lines. */
export function formatPipelineStaticValue(
  value: PipelineStaticValue,
): string[] {
  if (value.type === 'scalar') return [formatItem(value.value)];
  if (value.type === 'list') {
    return value.values.map((v, i) => `${i}: ${formatItem(v)}`);
  }
  return formatTreeLines(value.tree);
}

function formatItem(value: number | string): string {
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  // Six decimal places, trailing zeros dropped by the
  // Number round-trip: a display form, not a value.
  return String(Number(value.toFixed(6)));
}

function formatTreeLines(tree: PipelineTree): string[] {
  const lines: string[] = [];
  for (const branch of tree.branches) {
    const path = branch.path.join(';');
    branch.values.forEach((v, i) => {
      lines.push(`{${path}} [${i}] ${formatItem(v)}`);
    });
  }
  return lines;
}

/**
 * The folded value wired into one of a panel's input
 * ports, or undefined when the port is unwired or its
 * source did not fold statically.
 */
export function pipelinePanelInputValue(
  graph: PipelineGraph,
  panel: PipelineGraphNode,
  port: 'value' | 'items' | 'tree',
  evaluation: PipelineListEvalResult,
): PipelineStaticValue | undefined {
  const edge = graph.edges.find(
    (e) => e.to === panel.id && e.toPort === port,
  );
  if (!edge) return undefined;
  return evaluation.values.get(edge.from);
}

/**
 * Compose a panel's display lines: the authored text
 * first (verbatim, line by line), then each wired input's
 * folded lines under a port heading, in port order
 * (value, items, tree). The result is capped at
 * PIPELINE_PANEL_DISPLAY_MAX_LINES with a closing note
 * line counting what was left out.
 */
export function pipelinePanelDisplayLines(
  graph: PipelineGraph,
  panel: PipelineGraphNode,
  evaluation: PipelineListEvalResult,
): string[] {
  const lines: string[] = [];
  const text = pipelinePanelText(panel);
  if (text.length > 0) lines.push(...text.split('\n'));
  for (const port of ['value', 'items', 'tree'] as const) {
    const value = pipelinePanelInputValue(graph, panel, port, evaluation);
    if (!value) continue;
    lines.push(`${port}:`);
    lines.push(...formatPipelineStaticValue(value));
  }
  if (lines.length > PIPELINE_PANEL_DISPLAY_MAX_LINES) {
    const omitted = lines.length - (PIPELINE_PANEL_DISPLAY_MAX_LINES - 1);
    return [
      ...lines.slice(0, PIPELINE_PANEL_DISPLAY_MAX_LINES - 1),
      `… (${omitted} more lines)`,
    ];
  }
  return lines;
}
