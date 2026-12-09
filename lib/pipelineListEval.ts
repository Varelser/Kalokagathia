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
//   list-series : params.start / step / count (an edge into
//                 the matching port wins, DATA-VOCAB)
//   list-range  : params.lo / hi / count (same edge rule)
//   list-random : params.seed / lo / hi / count (same edge
//                 rule; seeded, so a fold is reproducible)
//   list-item   : params.index (an edge into `index` wins)
//   list-shift  : params.offset (an edge into `offset` wins)
//   text-format : params.template ('{i}' placeholders)
//   text-join   : params.separator
//   text-split  : params.separator
//   tree-path-map : params.pattern ('@1/@0/7' segments)
//   script      : params.code (Python source, checked with
//                 the script-bake static check) and
//                 params.result (the baked number list)
// Scalar edges are folded from `constant` nodes (params.value), from
// list-item / list-length outputs, and (unit INPUT-PUBLISH) from the
// input parameter nodes and a graph mapper over a static input.
import {
  evaluatePipelineGraphMapper,
  resolvePipelineInputListValue,
  resolvePipelineInputNumberValue,
  resolvePipelineInputToggleValue,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import { staticCheckScript } from './gpgpuScriptBake';
import {
  findNamedList,
  listAverage,
  listBounds,
  listFormat,
  listItem,
  listJoin,
  listRandom,
  listRange,
  listSeries,
  listShift,
  listSort,
  listSplit,
  listSum,
  findNamedTree,
  type NamedListDef,
  type NamedTreeDef,
} from './gpgpuNamedLists';
import {
  flattenTree,
  graftTree,
  mapTreePaths,
  parseTreePath,
  parseTreePathMapPattern,
  simplifyTree,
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
    | 'script-not-baked' | 'script-invalid' | 'empty-list' | 'invalid-pattern';
}

export interface PipelineListEvalResult {
  /** Folded output value per node id (only for folded nodes). */
  values: ReadonlyMap<string, PipelineStaticValue>;
  problems: readonly PipelineListProblem[];
}

const LIST_KINDS = new Set([
  'list-named', 'list-series', 'list-range', 'list-random',
  'list-item', 'list-shift', 'list-sort', 'list-length',
  'text-format', 'text-join', 'text-split',
  'list-sum', 'list-average', 'list-min', 'list-max',
  'script',
]);

/** Kinds whose fold yields a static scalar (the graph-mapper fold guard). */
const STATIC_SCALAR_SOURCE_KINDS = new Set([
  'constant', 'input-number', 'input-toggle', 'input-list',
  'graph-mapper', 'list-item', 'list-length',
]);

const TREE_KINDS = new Set([
  'tree-named', 'tree-graft', 'tree-flatten', 'tree-item',
  'tree-simplify', 'tree-path-map',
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

  /** A scalar parameter of a generation node: a wired edge
   *  into the port wins over the param (the list-item /
   *  list-shift rule, generalised to the generation kinds
   *  by DATA-VOCAB). */
  const scalarParam = (
    node: PipelineGraphNode,
    port: string,
    key: string,
    fallback: number,
  ): number => {
    const v = inputValue(node, port);
    return v?.type === 'scalar' ? v.value : numParam(node, key, fallback);
  };

  const strParam = (node: PipelineGraphNode, key: string, fallback: string): string => {
    const v = node.params?.[key];
    return typeof v === 'string' ? v : fallback;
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
    if (node.kind === 'panel') {
      // Panel (unit GRAPH-SURFACE): a display sink. Its
      // wired sources fold so their values are readable
      // from the values map (the panel display reads
      // them); the panel itself yields no value. Folding
      // for a panel runs in the driver's second phase and
      // never reports (see below).
      for (const panelPort of ['value', 'items', 'tree'] as const) {
        inputValue(node, panelPort);
      }
    } else if (node.kind === 'constant') {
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
    } else if (node.kind === 'input-number') {
      // Input parameters (unit INPUT-PUBLISH): static
      // sources resolved from params alone.
      out = { type: 'scalar', value: resolvePipelineInputNumberValue(node.params) };
    } else if (node.kind === 'input-toggle') {
      // The grammar's one implicit conversion (Bool ->
      // Scalar) applied to the static fold; the node's
      // graph-level output type stays Bool.
      out = { type: 'scalar', value: resolvePipelineInputToggleValue(node.params) ? 1 : 0 };
    } else if (node.kind === 'input-list') {
      out = { type: 'scalar', value: resolvePipelineInputListValue(node.params) };
    } else if (node.kind === 'graph-mapper') {
      // Folded only when the wired input is itself a
      // static scalar source; a dynamic input leaves the
      // mapper without a static value (not a problem -
      // the mapper is not a list / tree source).
      const edge = graph.edges.find((e) => e.to === node.id && (e.toPort ?? 'value') === 'value');
      const source = edge ? byId.get(edge.from) : undefined;
      if (source && STATIC_SCALAR_SOURCE_KINDS.has(source.kind)) {
        const input = fold(source);
        if (input?.type === 'scalar') {
          out = { type: 'scalar', value: evaluatePipelineGraphMapper(node.params, input.value) };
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
        values: listSeries(
          scalarParam(node, 'start', 'start', 0),
          scalarParam(node, 'step', 'step', 1),
          scalarParam(node, 'count', 'count', 0),
        ),
      };
    } else if (node.kind === 'list-range') {
      out = {
        type: 'list',
        values: listRange(
          scalarParam(node, 'lo', 'lo', 0),
          scalarParam(node, 'hi', 'hi', 1),
          scalarParam(node, 'count', 'count', 0),
        ),
      };
    } else if (node.kind === 'list-random') {
      out = {
        type: 'list',
        values: listRandom(
          scalarParam(node, 'seed', 'seed', 0),
          scalarParam(node, 'lo', 'lo', 0),
          scalarParam(node, 'hi', 'hi', 1),
          scalarParam(node, 'count', 'count', 0),
        ),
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
      } else if (node.kind === 'tree-simplify') {
        out = { type: 'tree', tree: simplifyTree(input.tree) };
      } else if (node.kind === 'tree-path-map') {
        const pattern = parseTreePathMapPattern(node.params?.pattern);
        const mapped = pattern ? mapTreePaths(input.tree, pattern) : null;
        if (!mapped) problems.push({ nodeId: node.id, reason: 'invalid-pattern' });
        else out = { type: 'tree', tree: mapped };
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
      } else if (node.kind === 'text-format') {
        out = { type: 'list', values: [listFormat(strParam(node, 'template', ''), input.values)] };
      } else if (node.kind === 'text-join') {
        out = { type: 'list', values: [listJoin(input.values, strParam(node, 'separator', ''))] };
      } else if (node.kind === 'text-split') {
        const separator = strParam(node, 'separator', '');
        out = {
          type: 'list',
          values: input.values.flatMap((v) => listSplit(String(v), separator)),
        };
      } else if (node.kind === 'list-sum') {
        const total = listSum(input.values);
        if (total === null) problems.push({ nodeId: node.id, reason: 'not-numeric' });
        else out = { type: 'scalar', value: total };
      } else if (node.kind === 'list-average' || node.kind === 'list-min' || node.kind === 'list-max') {
        if (input.values.length === 0) {
          problems.push({ nodeId: node.id, reason: 'empty-list' });
        } else {
          const v = node.kind === 'list-average'
            ? listAverage(input.values)
            : node.kind === 'list-min'
              ? listBounds(input.values)?.min ?? null
              : listBounds(input.values)?.max ?? null;
          if (v === null) problems.push({ nodeId: node.id, reason: 'not-numeric' });
          else out = { type: 'scalar', value: v };
        }
      }
    } else {
      problems.push({ nodeId: node.id, reason: 'unsupported-source' });
    }
    state.set(node.id, 'done');
    if (out) values.set(node.id, out);
    return out;
  }

  for (const node of graph.nodes) {
    // Input parameters fold at top level too (unit
    // INPUT-PUBLISH): they are static sources whose values
    // feed wired compare operands (the B2 route), and the
    // graph mapper folds with them when its input is
    // static. Graphs without these kinds fold exactly as
    // before.
    if (LIST_KINDS.has(node.kind) || TREE_KINDS.has(node.kind)
      || node.kind === 'input-number' || node.kind === 'input-toggle'
      || node.kind === 'input-list' || node.kind === 'graph-mapper') fold(node);
  }
  // Panels fold last and quietly (unit GRAPH-SURFACE): by
  // now every real consumer has folded, so a source shared
  // with a real consumer has already reported its problems
  // above; folding here can only touch panel-exclusive
  // sources, and a display sink never turns a source's
  // unfoldability into a problem — it shows nothing for
  // that input instead.
  for (const node of graph.nodes) {
    if (node.kind !== 'panel') continue;
    const problemCount = problems.length;
    fold(node);
    problems.length = problemCount;
  }
  return { values, problems };
}
