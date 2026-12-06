// WP28 stage 1: static evaluation of pipeline-graph List values.
//
// List nodes (lib/pipelineGraph.ts: list-named / list-series /
// list-range / list-item / list-shift / list-sort / list-length)
// carry AUTHORING-TIME values. This module is the compile-time
// expansion: it walks the data edges feeding those nodes and folds
// each List subgraph to a concrete value using the pure grammar in
// lib/gpgpuNamedLists.ts. The results are what later consumers
// (conditions, expressions, stage-3 matching) read; nothing here
// reaches a live route, matching the List capability entry in
// lib/pipelineCross.ts.
//
// Discipline (shared with the pipeline compiler): anything that
// cannot be folded is REPORTED as a problem with a reason, never
// silently dropped or faked. Node parameters follow the graph's
// defensive params reading (numbers/strings checked at read time):
//   list-named  : params.listName
//   list-series : params.start / step / count
//   list-range  : params.lo / hi / count
//   list-item   : params.index (an edge into `index` wins)
//   list-shift  : params.offset (an edge into `offset` wins)
//   script      : params.code (Python source, checked with
//                 the script-bake static check) and
//                 params.result (the baked number list)
// Scalar edges are folded from `constant` nodes (params.value) and
// from list-item / list-length outputs.
import type { PipelineGraph, PipelineGraphNode } from './pipelineGraph';
import { staticCheckScript } from './gpgpuScriptBake';
import {
  findNamedList,
  listItem,
  listRange,
  listSeries,
  listShift,
  listSort,
  findNamedTree,
  type NamedListDef,
  type NamedTreeDef,
} from './gpgpuNamedLists';
import {
  flattenTree,
  graftTree,
  parseTreePath,
  treeFromNamedDef,
  treeItem,
  type PipelineTree,
} from './pipelineTree';

export type PipelineStaticValue =
  | { type: 'list'; values: readonly (number | string)[] }
  | { type: 'tree'; tree: PipelineTree }
  | { type: 'scalar'; value: number };

export interface PipelineListProblem {
  nodeId: string;
  reason: 'unknown-list' | 'unknown-tree' | 'unknown-branch' | 'missing-input' | 'cycle' | 'not-numeric' | 'unsupported-source'
    | 'script-not-baked' | 'script-invalid';
}

export interface PipelineListEvalResult {
  /** Folded output value per node id (only for folded nodes). */
  values: ReadonlyMap<string, PipelineStaticValue>;
  problems: readonly PipelineListProblem[];
}

const LIST_KINDS = new Set([
  'list-named', 'list-series', 'list-range',
  'list-item', 'list-shift', 'list-sort', 'list-length',
  'script',
]);

const TREE_KINDS = new Set([
  'tree-named', 'tree-graft', 'tree-flatten', 'tree-item',
]);

/** Cap on a script node's baked result (values, not chars). */
export const SCRIPT_RESULT_MAX_VALUES = 8192;

function numParam(node: PipelineGraphNode, key: string, fallback: number): number {
  const v = node.params?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function evaluatePipelineLists(
  graph: PipelineGraph,
  namedLists: readonly NamedListDef[],
  namedTrees: readonly NamedTreeDef[] = [],
): PipelineListEvalResult {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const values = new Map<string, PipelineStaticValue>();
  const problems: PipelineListProblem[] = [];
  const state = new Map<string, 'visiting' | 'done'>();

  const inputValue = (
    node: PipelineGraphNode,
    port: string,
  ): PipelineStaticValue | undefined => {
    const edge = graph.edges.find((e) => e.to === node.id && (e.toPort ?? 'list') === port)
      ?? graph.edges.find((e) => e.to === node.id && e.toPort === undefined && port === 'list');
    if (!edge) return undefined;
    return fold(byId.get(edge.from) as PipelineGraphNode);
  };

  function fold(node: PipelineGraphNode | undefined): PipelineStaticValue | undefined {
    if (!node) return undefined;
    const cached = values.get(node.id);
    if (cached) return cached;
    if (state.get(node.id) === 'visiting') {
      problems.push({ nodeId: node.id, reason: 'cycle' });
      return undefined;
    }
    state.set(node.id, 'visiting');
    let out: PipelineStaticValue | undefined;
    if (node.kind === 'constant') {
      out = { type: 'scalar', value: numParam(node, 'value', 0) };
    } else if (node.kind === 'script') {
      // Script operator (unit SCRIPT-OPERATOR): the source
      // rides params.code and must pass the script-bake
      // house's static check; the value is the baked
      // numeric result riding params.result (produced by
      // the bake route at authoring time). No result yet =
      // reported, never faked.
      const code = node.params?.code;
      if (typeof code !== 'string' || code.length === 0 || !staticCheckScript(code).ok) {
        problems.push({ nodeId: node.id, reason: 'script-invalid' });
      } else if (!Array.isArray(node.params?.result)) {
        problems.push({ nodeId: node.id, reason: 'script-not-baked' });
      } else {
        const result = node.params.result;
        if (result.length > SCRIPT_RESULT_MAX_VALUES
          || result.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
          problems.push({ nodeId: node.id, reason: 'script-invalid' });
        } else {
          out = { type: 'list', values: result as number[] };
        }
      }
    } else if (node.kind === 'list-named') {
      const name = typeof node.params?.listName === 'string' ? node.params.listName : '';
      const def = name ? findNamedList(namedLists, name) : undefined;
      if (!def) problems.push({ nodeId: node.id, reason: 'unknown-list' });
      else out = { type: 'list', values: def.values };
    } else if (node.kind === 'list-series') {
      out = {
        type: 'list',
        values: listSeries(numParam(node, 'start', 0), numParam(node, 'step', 1), numParam(node, 'count', 0)),
      };
    } else if (node.kind === 'list-range') {
      out = {
        type: 'list',
        values: listRange(numParam(node, 'lo', 0), numParam(node, 'hi', 1), numParam(node, 'count', 0)),
      };
    } else if (node.kind === 'tree-named') {
      const name = typeof node.params?.listName === 'string' ? node.params.listName : '';
      const def = name ? findNamedTree(namedTrees, name) : undefined;
      if (!def) problems.push({ nodeId: node.id, reason: 'unknown-tree' });
      else out = { type: 'tree', tree: treeFromNamedDef(def) };
    } else if (TREE_KINDS.has(node.kind)) {
      const input = inputValue(node, 'tree');
      if (!input || input.type !== 'tree') {
        problems.push({ nodeId: node.id, reason: 'missing-input' });
      } else if (node.kind === 'tree-graft') {
        out = { type: 'tree', tree: graftTree(input.tree) };
      } else if (node.kind === 'tree-flatten') {
        out = { type: 'tree', tree: flattenTree(input.tree) };
      } else if (node.kind === 'tree-item') {
        const path = parseTreePath(node.params?.path);
        const values = path ? treeItem(input.tree, path) : undefined;
        if (!values) problems.push({ nodeId: node.id, reason: 'unknown-branch' });
        else out = { type: 'list', values };
      }
    } else if (LIST_KINDS.has(node.kind)) {
      const input = inputValue(node, 'list');
      if (!input || input.type !== 'list') {
        problems.push({ nodeId: node.id, reason: 'missing-input' });
      } else if (node.kind === 'list-shift') {
        const off = inputValue(node, 'offset');
        const offset = off?.type === 'scalar' ? off.value : numParam(node, 'offset', 0);
        out = { type: 'list', values: listShift(input.values, offset) };
      } else if (node.kind === 'list-sort') {
        out = { type: 'list', values: listSort(input.values) };
      } else if (node.kind === 'list-length') {
        out = { type: 'scalar', value: input.values.length };
      } else if (node.kind === 'list-item') {
        const idx = inputValue(node, 'index');
        const index = idx?.type === 'scalar' ? idx.value : numParam(node, 'index', 0);
        const v = listItem(input.values, index);
        if (typeof v !== 'number') problems.push({ nodeId: node.id, reason: 'not-numeric' });
        else out = { type: 'scalar', value: v };
      }
    } else {
      problems.push({ nodeId: node.id, reason: 'unsupported-source' });
    }
    state.set(node.id, 'done');
    if (out) values.set(node.id, out);
    return out;
  }

  for (const node of graph.nodes) {
    if (LIST_KINDS.has(node.kind) || TREE_KINDS.has(node.kind)) fold(node);
  }
  return { values, problems };
}
