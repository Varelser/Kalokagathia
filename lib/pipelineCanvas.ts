/**
 * Pipeline canvas editing operations (limit plan stage 5,
 * slice S4): the pure functions behind the wiring-canvas
 * editor (components/controlPanelPipelineCanvasSection.tsx).
 * Every operation takes a graph and returns a new graph (or
 * a refusal with a reason); the component holds no editing
 * logic of its own, and every save goes through
 * lib/pipelinePersist.ts — the canvas and the column view
 * are two views of the same core (分岐C).
 *
 * Decisions: STAGE5_DECISIONS.md.
 *   - 分岐B: a rule-box opens into its fine-grained fragment
 *     (S1's expandRuleBoxNode) and collapses back into one
 *     box (S1's collapseRuleBox). Opening is a VIEW
 *     projection here: the stored core keeps the box, the
 *     editor renders expandPipelineRuleBox's output for the
 *     boxes the user opened. The compiler (S2) compiles the
 *     box form and the expanded form to the same rule, so
 *     the projection never changes meaning.
 *   - 分岐D: a type-mismatched wire is REFUSED, never
 *     silently converted. connectPipelineNodes returns the
 *     type checker's structured proposal; the wire is only
 *     created — with the conversion nodes visibly inserted —
 *     when the user accepts via applyPipelineConversionProposal.
 *   - Node positions are a view preference only (the Motion
 *     DAG editor's discipline): they live in localStorage
 *     under their own key and never enter the config.
 */

import {
  checkPipelineGraphTypes,
  collapseRuleBox,
  expandRuleBoxNode,
  pipelineClusterBoundaryPort,
  pipelineClusterEmbeddedGraph,
  pipelineNodeDefinition,
  pipelineNodePorts,
  pipelinePortType,
  validatePipelineGraph,
  CLUSTER_PORT_NAME_RE,
  PIPELINE_GRAPH_FORMAT,
  PIPELINE_NODE_DEFINITIONS,
  type PipelineConversionProposal,
  type PipelineGraph,
  type PipelineGraphEdge,
  type PipelineGraphNode,
  type PipelineValueType,
} from './pipelineGraph';
import { PIPELINE_ACTION_NODE_KINDS } from './pipelineCompiler';

// ---------------------------------------------------------------------------
// Id minting (deterministic: base + smallest free suffix)
// ---------------------------------------------------------------------------

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

function nodeIdsOf(graph: PipelineGraph): Set<string> {
  return new Set(graph.nodes.map((n) => n.id));
}

function edgeIdsOf(graph: PipelineGraph): Set<string> {
  return new Set(graph.edges.map((e) => e.id));
}

function finish(graph: PipelineGraph): PipelineGraph | null {
  const result = validatePipelineGraph(graph);
  return result.ok ? result.graph : null;
}

// ---------------------------------------------------------------------------
// Palette / node insertion (DESIGN §3.4 案I)
// ---------------------------------------------------------------------------

/** Node kinds offered by the editor palette, in registry order. */
export function pipelinePaletteKinds(): string[] {
  return Object.values(PIPELINE_NODE_DEFINITIONS)
    .filter((def) => def.kind !== 'opaque')
    .map((def) => def.kind);
}

export interface PipelineAddNodeResult {
  graph: PipelineGraph;
  node: PipelineGraphNode;
}

/**
 * Append a node of the given kind. The id is minted from the
 * kind (`kind`, `kind-2`, ...) so repeated inserts stay
 * readable; params are the caller's (the palette passes the
 * kind's editing defaults, e.g. a force-chunk's chunk name).
 * Returns null for an unknown kind or a full graph.
 */
export function addPipelineNode(
  graph: PipelineGraph,
  kind: string,
  options?: { label?: string; params?: Record<string, unknown> },
): PipelineAddNodeResult | null {
  const def = pipelineNodeDefinition(kind);
  if (!def || kind === 'opaque') return null;
  const id = uniqueId(kind, nodeIdsOf(graph));
  const node: PipelineGraphNode = {
    id,
    kind,
    label: options?.label ?? def.label,
    enabled: true,
  };
  if (options?.params !== undefined) node.params = options.params;
  const next = finish({ format: PIPELINE_GRAPH_FORMAT, nodes: [...graph.nodes, node], edges: graph.edges });
  return next ? { graph: next, node: next.nodes[next.nodes.length - 1] } : null;
}

// ---------------------------------------------------------------------------
// Removal / enable toggle
// ---------------------------------------------------------------------------

/**
 * Remove a node, every edge that touches it, and every
 * rule-box child claim on it. Returns null when absent.
 */
export function removePipelineNode(graph: PipelineGraph, nodeId: string): PipelineGraph | null {
  if (!graph.nodes.some((n) => n.id === nodeId)) return null;
  const nodes = graph.nodes
    .filter((n) => n.id !== nodeId)
    .map((n) => (n.children?.includes(nodeId)
      ? { ...n, children: n.children.filter((c) => c !== nodeId) }
      : n));
  const edges = graph.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
  return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges });
}

export function setPipelineNodeEnabled(
  graph: PipelineGraph,
  nodeId: string,
  enabled: boolean,
): PipelineGraph | null {
  if (!graph.nodes.some((n) => n.id === nodeId)) return null;
  const nodes = graph.nodes.map((n) => (n.id === nodeId ? { ...n, enabled } : n));
  return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges: graph.edges });
}

/** Rename a node and / or replace its params (the inspector). */
export function updatePipelineNode(
  graph: PipelineGraph,
  nodeId: string,
  patch: { label?: string; params?: Record<string, unknown> },
): PipelineGraph | null {
  if (!graph.nodes.some((n) => n.id === nodeId)) return null;
  const nodes = graph.nodes.map((n) => {
    if (n.id !== nodeId) return n;
    const next = { ...n };
    if (patch.label !== undefined && patch.label.length > 0) next.label = patch.label;
    if (patch.params !== undefined) next.params = patch.params;
    return next;
  });
  return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges: graph.edges });
}

// ---------------------------------------------------------------------------
// Wiring: connect (type-checked) / disconnect
// ---------------------------------------------------------------------------

export type PipelineConnectResult =
  | { ok: true; graph: PipelineGraph; edge: PipelineGraphEdge }
  | {
    ok: false;
    reason: string;
    /** 分岐D: present when a conversion node could fix the wire. */
    proposal?: PipelineConversionProposal;
  };

/**
 * Connect two ports with a data edge. The candidate edge is
 * type-checked BEFORE it is added: same-type and the two
 * sanctioned implicit conversions connect directly; anything
 * else is refused with the checker's proposal attached (the
 * graph is returned unchanged — no silent conversion, no
 * partial wire). Cycles and duplicate wires are refused too.
 */
export function connectPipelineNodes(
  graph: PipelineGraph,
  wire: { from: string; to: string; fromPort?: string; toPort?: string },
): PipelineConnectResult {
  const fromNode = graph.nodes.find((n) => n.id === wire.from);
  const toNode = graph.nodes.find((n) => n.id === wire.to);
  if (!fromNode || !toNode) return { ok: false, reason: 'edge-endpoint-missing' };
  if (wire.from === wire.to) return { ok: false, reason: 'self-loop' };
  if (graph.edges.some((e) => e.from === wire.from && e.to === wire.to
    && e.fromPort === wire.fromPort && e.toPort === wire.toPort)) {
    return { ok: false, reason: 'duplicate-edge' };
  }
  const edge: PipelineGraphEdge = {
    id: uniqueId(`wire:${wire.from}->${wire.to}`, edgeIdsOf(graph)),
    from: wire.from,
    to: wire.to,
    kind: 'data',
  };
  if (wire.fromPort !== undefined) edge.fromPort = wire.fromPort;
  if (wire.toPort !== undefined) edge.toPort = wire.toPort;

  const candidate: PipelineGraph = {
    format: PIPELINE_GRAPH_FORMAT,
    nodes: graph.nodes,
    edges: [...graph.edges, edge],
  };
  const validated = validatePipelineGraph(candidate);
  if (!validated.ok) return { ok: false, reason: validated.reason };
  const check = checkPipelineGraphTypes(validated.graph);
  const issue = check.issues.find((i) => i.edgeId === edge.id);
  if (issue && issue.status === 'proposal') {
    return { ok: false, reason: 'type-mismatch', proposal: issue.proposal };
  }
  if (issue && issue.status === 'unknown-port') {
    return { ok: false, reason: 'unknown-port' };
  }
  return { ok: true, graph: validated.graph, edge };
}

export function disconnectPipelineEdge(graph: PipelineGraph, edgeId: string): PipelineGraph | null {
  if (!graph.edges.some((e) => e.id === edgeId)) return null;
  return finish({
    format: PIPELINE_GRAPH_FORMAT,
    nodes: graph.nodes,
    edges: graph.edges.filter((e) => e.id !== edgeId),
  });
}

// ---------------------------------------------------------------------------
// Conversion proposals (分岐D): applied ONLY on user consent
// ---------------------------------------------------------------------------

function portForType(
  kind: string,
  direction: 'input' | 'output',
  type: PipelineValueType,
  fallbackFirst: boolean,
): string | null {
  const def = pipelineNodeDefinition(kind);
  if (!def) return null;
  const ports = direction === 'input' ? def.inputs : def.outputs;
  const match = ports.find((p) => p.type === type);
  if (match) return match.name;
  return fallbackFirst && ports.length > 0 ? ports[0].name : null;
}

/**
 * Insert the proposal's conversion nodes into the refused
 * wire: the original edge is replaced by
 * from -> conv1 -> ... -> convN -> to, each new node a
 * visible, ordinary graph node. Returns null when the
 * proposal names no conversion node, its edge is gone, or
 * the rewired graph would not validate / type-check.
 */
export function applyPipelineConversionProposal(
  graph: PipelineGraph,
  proposal: PipelineConversionProposal,
): PipelineGraph | null {
  if (proposal.insertNodeKinds.length === 0) return null;
  const original = graph.edges.find((e) => e.id === proposal.edgeId);
  if (!original) return null;
  const fromNode = graph.nodes.find((n) => n.id === original.from);
  const toNode = graph.nodes.find((n) => n.id === original.to);
  if (!fromNode || !toNode) return null;

  const takenNodes = nodeIdsOf(graph);
  const takenEdges = edgeIdsOf(graph);
  const newNodes: PipelineGraphNode[] = [];
  const chainIds: string[] = [];
  for (const kind of proposal.insertNodeKinds) {
    const def = pipelineNodeDefinition(kind);
    if (!def) return null;
    // Node ids must match the graph's id alphabet, which the
    // edge id (wire:from->to) does not — sanitise the base.
    const safeBase = original.id.replace(/[^A-Za-z0-9:._-]/g, '-');
    const id = uniqueId(`${safeBase}:conv-${kind}`, takenNodes);
    takenNodes.add(id);
    chainIds.push(id);
    newNodes.push({ id, kind, label: def.label, enabled: true });
  }

  const newEdges: PipelineGraphEdge[] = [];
  let currentType: PipelineValueType = proposal.fromType;
  let prevId = original.from;
  let prevPort = original.fromPort;
  for (let i = 0; i < chainIds.length; i++) {
    const kind = proposal.insertNodeKinds[i];
    const isLast = i === chainIds.length - 1;
    const inPort = portForType(kind, 'input', currentType, true);
    if (!inPort) return null;
    // The output type this step must produce: the target
    // type for the last step, otherwise a type the next
    // step can consume.
    let outType: PipelineValueType | null = null;
    if (isLast) {
      outType = proposal.toType;
    } else {
      const nextDef = pipelineNodeDefinition(proposal.insertNodeKinds[i + 1]);
      const def = pipelineNodeDefinition(kind);
      if (!nextDef || !def) return null;
      const nextInputTypes = new Set(nextDef.inputs.map((p) => p.type));
      outType = def.outputs.find((p) => nextInputTypes.has(p.type))?.type ?? null;
      if (outType === null) return null;
    }
    const outPort = portForType(kind, 'output', outType, false);
    if (!outPort) return null;
    const edge: PipelineGraphEdge = {
      id: uniqueId(`wire:${prevId}->${chainIds[i]}`, takenEdges),
      from: prevId, to: chainIds[i], kind: 'data',
    };
    takenEdges.add(edge.id);
    if (prevPort !== undefined) edge.fromPort = prevPort;
    edge.toPort = inPort;
    newEdges.push(edge);
    prevId = chainIds[i];
    prevPort = outPort;
    currentType = outType;
  }
  const finalEdge: PipelineGraphEdge = {
    id: uniqueId(`wire:${prevId}->${original.to}`, takenEdges),
    from: prevId, to: original.to, kind: 'data',
  };
  if (prevPort !== undefined) finalEdge.fromPort = prevPort;
  if (original.toPort !== undefined) finalEdge.toPort = original.toPort;
  newEdges.push(finalEdge);

  const candidate: PipelineGraph = {
    format: PIPELINE_GRAPH_FORMAT,
    nodes: [...graph.nodes, ...newNodes],
    edges: [...graph.edges.filter((e) => e.id !== original.id), ...newEdges],
  };
  const validated = validatePipelineGraph(candidate);
  if (!validated.ok) return null;
  const check = checkPipelineGraphTypes(validated.graph);
  const chainEdgeIds = new Set(newEdges.map((e) => e.id));
  const bad = check.issues.some(
    (i) => chainEdgeIds.has(i.edgeId) && (i.status === 'proposal' || i.status === 'unknown-port'),
  );
  return bad ? null : validated.graph;
}

/**
 * Apply a proposal for a wire that was refused (and therefore
 * never added): rebuild the candidate edge under the
 * proposal's id, validate it, then insert the chain. This is
 * the editor's accept path — it runs only on user consent.
 */
export function applyPipelineConversionForWire(
  graph: PipelineGraph,
  wire: { from: string; to: string; fromPort?: string; toPort?: string },
  proposal: PipelineConversionProposal,
): PipelineGraph | null {
  const raw: PipelineGraphEdge = {
    id: proposal.edgeId, from: wire.from, to: wire.to, kind: 'data',
  };
  if (wire.fromPort !== undefined) raw.fromPort = wire.fromPort;
  if (wire.toPort !== undefined) raw.toPort = wire.toPort;
  const candidate = validatePipelineGraph({
    format: PIPELINE_GRAPH_FORMAT,
    nodes: graph.nodes,
    edges: [...graph.edges, raw],
  });
  if (!candidate.ok) return null;
  return applyPipelineConversionProposal(candidate.graph, proposal);
}

// ---------------------------------------------------------------------------
// Rule-box open / close (分岐B, view projection over S1)
// ---------------------------------------------------------------------------

/**
 * Expand ONE rule-box in place (S1's expandRuleBoxNode plus
 * the edge rewiring of expandPipelineGraph, scoped to this
 * box). Other boxes stay closed. Null when not a rule-box.
 */
export function expandPipelineRuleBox(graph: PipelineGraph, boxId: string): PipelineGraph | null {
  const box = graph.nodes.find((n) => n.id === boxId);
  if (!box || box.kind !== 'rule-box') return null;
  const fragment = expandRuleBoxNode(box);
  if (!fragment) return null;
  const actionId = `${boxId}:action`;
  const nodes: PipelineGraphNode[] = [];
  for (const node of graph.nodes) {
    if (node.id === boxId) nodes.push(...fragment.nodes);
    else nodes.push(node);
  }
  const edges = [
    ...graph.edges.map((e) => ({
      ...e,
      from: e.from === boxId ? actionId : e.from,
      to: e.to === boxId ? actionId : e.to,
    })),
    ...fragment.edges,
  ];
  return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges });
}

/** Collapse one opened box back (S1's collapseRuleBox). */
export function collapsePipelineRuleBox(graph: PipelineGraph, boxId: string): PipelineGraph | null {
  return collapseRuleBox(graph, boxId);
}

/**
 * The editor's view projection: the core with exactly the
 * listed boxes opened. Unopenable ids are ignored.
 */
export function projectPipelineCanvas(
  graph: PipelineGraph,
  openBoxIds: readonly string[],
): PipelineGraph {
  let view = graph;
  for (const boxId of openBoxIds) {
    view = expandPipelineRuleBox(view, boxId) ?? view;
  }
  return view;
}

// ---------------------------------------------------------------------------
// Column view (分岐C): rule rows + force-chunk rows, one data
// ---------------------------------------------------------------------------

export interface PipelineColumnRows {
  /** Rule rows: rule-boxes and action nodes, document order. */
  rules: PipelineGraphNode[];
  /** Force rows: force-chunk nodes, chain order. */
  forces: PipelineGraphNode[];
}

function forceChainOrder(graph: PipelineGraph): PipelineGraphNode[] {
  const chunks = graph.nodes.filter((n) => n.kind === 'force-chunk');
  const byId = new Map(chunks.map((n) => [n.id, n]));
  const next = new Map<string, string>();
  const hasIncoming = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'sequence') continue;
    if (byId.has(edge.from) && byId.has(edge.to)) {
      next.set(edge.from, edge.to);
      hasIncoming.add(edge.to);
    }
  }
  const ordered: PipelineGraphNode[] = [];
  const seen = new Set<string>();
  for (const head of chunks) {
    if (hasIncoming.has(head.id) || seen.has(head.id)) continue;
    let current: PipelineGraphNode | undefined = head;
    while (current && !seen.has(current.id)) {
      ordered.push(current);
      seen.add(current.id);
      const nextId = next.get(current.id);
      current = nextId ? byId.get(nextId) : undefined;
    }
  }
  // Anything the chains did not reach keeps document order.
  for (const node of chunks) {
    if (!seen.has(node.id)) ordered.push(node);
  }
  return ordered;
}

export function pipelineColumnRows(graph: PipelineGraph): PipelineColumnRows {
  return {
    rules: graph.nodes.filter(
      (n) => n.kind === 'rule-box' || PIPELINE_ACTION_NODE_KINDS.includes(n.kind),
    ),
    forces: forceChainOrder(graph),
  };
}

function columnGroupOf(node: PipelineGraphNode): 'rules' | 'forces' | null {
  if (node.kind === 'force-chunk') return 'forces';
  if (node.kind === 'rule-box' || PIPELINE_ACTION_NODE_KINDS.includes(node.kind)) return 'rules';
  return null;
}

/**
 * Move a node one step within its column (the column view's
 * up / down buttons). For force rows the sequence chain is
 * rebuilt in the new order, so the compiled force-order key
 * follows the column edit (分岐C: one data, two views). For
 * rule rows the document order itself is the evaluation
 * order. Returns null when the move is impossible.
 */
export function movePipelineColumnRow(
  graph: PipelineGraph,
  nodeId: string,
  delta: -1 | 1,
): PipelineGraph | null {
  const rows = pipelineColumnRows(graph);
  const group = graph.nodes.find((n) => n.id === nodeId);
  if (!group) return null;
  const groupName = columnGroupOf(group);
  if (!groupName) return null;
  const list = groupName === 'rules' ? rows.rules : rows.forces;
  const index = list.findIndex((n) => n.id === nodeId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= list.length) return null;
  const reordered = [...list];
  const [item] = reordered.splice(index, 1);
  reordered.splice(target, 0, item);

  if (groupName === 'rules') {
    const ruleIds = new Set(list.map((n) => n.id));
    let cursor = 0;
    const nodes = graph.nodes.map((n) => (ruleIds.has(n.id) ? reordered[cursor++] : n));
    return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges: graph.edges });
  }
  // Forces: place the chunk nodes in the new order and
  // rebuild their sequence chain to match.
  const chunkIds = new Set(list.map((n) => n.id));
  let cursor = 0;
  const nodes = graph.nodes.map((n) => (chunkIds.has(n.id) ? reordered[cursor++] : n));
  const isChainEdge = (e: PipelineGraphEdge) => e.kind === 'sequence'
    && chunkIds.has(e.from) && chunkIds.has(e.to);
  const edges = graph.edges.filter((e) => !isChainEdge(e));
  const taken = edgeIdsOf({ ...graph, edges });
  for (let i = 1; i < reordered.length; i++) {
    const id = uniqueId(`seq-${i}`, taken);
    taken.add(id);
    edges.push({ id, from: reordered[i - 1].id, to: reordered[i].id, kind: 'sequence' });
  }
  return finish({ format: PIPELINE_GRAPH_FORMAT, nodes, edges });
}

// ---------------------------------------------------------------------------
// Node positions: view preference only, never the config
// ---------------------------------------------------------------------------

export const PIPELINE_CANVAS_LAYOUT_STORAGE_KEY = 'monosphere-pipeline-canvas-layout-v1';

export type PipelineCanvasLayout = Record<string, { x: number; y: number }>;

export interface PipelineCanvasLayoutStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function defaultPipelineCanvasLayoutStorage(): PipelineCanvasLayoutStorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Deterministic fallback layout: category columns, stacked. */
export function layoutPipelineCanvasNodes(
  graph: PipelineGraph,
  saved?: PipelineCanvasLayout,
): PipelineCanvasLayout {
  const columnOf = (node: PipelineGraphNode): number => {
    const def = pipelineNodeDefinition(node.kind);
    switch (def?.category) {
      case 'source': return 0;
      case 'condition': case 'logic': return 1;
      case 'math': case 'conversion': return 2;
      case 'action': case 'container': return 3;
      case 'pipeline': return 4;
      default: return 2;
    }
  };
  const rowsInColumn = new Map<number, number>();
  const layout: PipelineCanvasLayout = {};
  for (const node of graph.nodes) {
    const kept = saved?.[node.id];
    if (kept && Number.isFinite(kept.x) && Number.isFinite(kept.y)) {
      layout[node.id] = { x: kept.x, y: kept.y };
      continue;
    }
    const column = columnOf(node);
    const row = rowsInColumn.get(column) ?? 0;
    rowsInColumn.set(column, row + 1);
    layout[node.id] = { x: 12 + column * 208, y: 12 + row * 118 };
  }
  return layout;
}

export function loadPipelineCanvasLayout(
  storage: PipelineCanvasLayoutStorageLike,
): PipelineCanvasLayout {
  try {
    const raw = storage.getItem(PIPELINE_CANVAS_LAYOUT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const layout: PipelineCanvasLayout = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'object' && value !== null
        && Number.isFinite((value as { x?: unknown }).x)
        && Number.isFinite((value as { y?: unknown }).y)) {
        layout[id] = { x: (value as { x: number }).x, y: (value as { y: number }).y };
      }
    }
    return layout;
  } catch {
    return {};
  }
}

export function persistPipelineCanvasLayout(
  storage: PipelineCanvasLayoutStorageLike,
  layout: PipelineCanvasLayout,
): boolean {
  try {
    storage.setItem(PIPELINE_CANVAS_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}

/** Re-exported for the editor: the port type of a node kind. */
export function pipelineCanvasPortType(
  kind: string,
  direction: 'input' | 'output',
  portName: string,
): PipelineValueType | null {
  return pipelinePortType(kind, direction, portName);
}

// ---------------------------------------------------------------------------
// Componentisation: encapsulate a selection / explode a cluster
// (unit GRAPH-SURFACE)
// ---------------------------------------------------------------------------
//
// The cluster grammar (lib/pipelineGraph.ts) has stood
// since WP10 D2, but the canvas could not CREATE a cluster:
// the palette insert fails validation (a cluster must carry
// an embedded graph) and assets could only be saved from a
// cluster that already existed. These two operations close
// that side of the authoring surface. Both are meaning-
// preserving by construction: encapsulate builds exactly
// the embedded document the compiler's expansion would
// inline back to the original wires, and explode performs
// one scoped flatten + boundary splice with the compiler's
// own composition rules.

export type PipelineEncapsulateResult =
  | { ok: true; graph: PipelineGraph; node: PipelineGraphNode }
  | { ok: false; reason: string };

/** Resolve the type of one of a node's ports: by name when
 *  the edge names it, else the node's sole port of that
 *  direction. Null when it cannot be resolved honestly. */
function resolveCanvasPortType(
  node: PipelineGraphNode,
  direction: 'input' | 'output',
  portName: string | undefined,
): PipelineValueType | null {
  const ports = pipelineNodePorts(node, direction);
  if (portName !== undefined) {
    return ports.find((p) => p.name === portName)?.type ?? null;
  }
  return ports.length === 1 ? ports[0].type : null;
}

/** Derive a boundary port name from a target node + port,
 *  fitted to the cluster port name rule and made unique
 *  against the names already taken in this encapsulation. */
function deriveBoundaryPortName(
  base: string,
  taken: Set<string>,
): string {
  let name = base.replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(name)) name = `p_${name}`;
  name = name.slice(0, 56);
  if (!CLUSTER_PORT_NAME_RE.test(name)) name = 'port';
  if (!taken.has(name)) {
    taken.add(name);
    return name;
  }
  let n = 2;
  while (taken.has(`${name}_${n}`)) n += 1;
  const unique = `${name}_${n}`;
  taken.add(unique);
  return unique;
}

/**
 * Replace a selection of nodes by one cluster node whose
 * embedded graph is the selection (unit GRAPH-SURFACE).
 * Data wires crossing the boundary become boundary ports —
 * one boundary node per crossing wire, its name derived
 * from the wire's inside endpoint and its type the wire's
 * own type — so the cluster's expansion compiles to
 * exactly the graph it replaced.
 *
 * Refusals (the graph is returned unchanged):
 *   - 'empty-selection' / 'unknown-node'
 *   - 'rule-box-split': a rule-box and one of its children
 *     would end up on opposite sides of the boundary (the
 *     box hierarchy is document structure, not wiring, and
 *     cannot cross)
 *   - 'edge-kind-crossing': a non-data wire (sequence /
 *     flow / reference / composite) crosses the boundary;
 *     boundary ports carry data only
 *   - 'ambiguous-port': a crossing wire's port type cannot
 *     be resolved from the graph alone
 */
export function encapsulatePipelineNodes(
  graph: PipelineGraph,
  nodeIds: readonly string[],
  options?: { label?: string },
): PipelineEncapsulateResult {
  const selected = new Set(nodeIds);
  if (selected.size === 0) return { ok: false, reason: 'empty-selection' };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const id of selected) {
    if (!byId.has(id)) return { ok: false, reason: 'unknown-node' };
  }
  // Rule-box integrity: a box and its children stay together.
  for (const node of graph.nodes) {
    if (!node.children) continue;
    const boxIn = selected.has(node.id);
    for (const childId of node.children) {
      if (selected.has(childId) !== boxIn) {
        return { ok: false, reason: 'rule-box-split' };
      }
    }
  }
  const inside = (id: string) => selected.has(id);
  const takenNames = new Set<string>();
  const innerNodes: PipelineGraphNode[] = [];
  const innerEdges: PipelineGraphEdge[] = [];
  const outerEdges: PipelineGraphEdge[] = [];
  const boundaryIdByEdgeId = new Map<string, { boundaryId: string; portName: string }>();
  const takenInnerIds = new Set<string>(selected);

  // Crossing data wires become boundary nodes (one per wire).
  for (const edge of graph.edges) {
    const fromIn = inside(edge.from);
    const toIn = inside(edge.to);
    if (fromIn === toIn) continue;
    if (edge.kind !== 'data') return { ok: false, reason: 'edge-kind-crossing' };
    const sourceNode = byId.get(edge.from) as PipelineGraphNode;
    const type = resolveCanvasPortType(sourceNode, 'output', edge.fromPort);
    if (!type) return { ok: false, reason: 'ambiguous-port' };
    if (!toIn) {
      // inside -> outside: a cluster-output boundary node.
      const portName = deriveBoundaryPortName(
        `${edge.from}_${edge.fromPort ?? 'value'}_out`, takenNames,
      );
      const boundaryId = uniqueId(`out:${portName}`, takenInnerIds);
      takenInnerIds.add(boundaryId);
      innerNodes.push({
        id: boundaryId, kind: 'cluster-output', label: portName, enabled: true,
        params: { name: portName, type },
      });
      boundaryIdByEdgeId.set(edge.id, { boundaryId, portName });
    } else {
      // outside -> inside: a cluster-input boundary node.
      const portName = deriveBoundaryPortName(
        `${edge.to}_${edge.toPort ?? 'value'}_in`, takenNames,
      );
      const boundaryId = uniqueId(`in:${portName}`, takenInnerIds);
      takenInnerIds.add(boundaryId);
      innerNodes.push({
        id: boundaryId, kind: 'cluster-input', label: portName, enabled: true,
        params: { name: portName, type },
      });
      boundaryIdByEdgeId.set(edge.id, { boundaryId, portName });
    }
  }

  // The embedded document: the selected nodes in document
  // order (verbatim — children claims stay inside by the
  // integrity check above), the boundary nodes, the
  // internal wires verbatim and one wire per crossing.
  const embeddedNodes = [
    ...graph.nodes.filter((n) => inside(n.id)),
    ...innerNodes,
  ];
  for (const edge of graph.edges) {
    const fromIn = inside(edge.from);
    const toIn = inside(edge.to);
    if (fromIn && toIn) {
      innerEdges.push(edge);
      continue;
    }
    if (fromIn === toIn) {
      outerEdges.push(edge);
      continue;
    }
    const boundary = boundaryIdByEdgeId.get(edge.id) as { boundaryId: string; portName: string };
    if (toIn) {
      innerEdges.push({
        id: `${edge.id}:in`, from: boundary.boundaryId, fromPort: 'value',
        to: edge.to, ...(edge.toPort !== undefined ? { toPort: edge.toPort } : {}),
        kind: 'data',
      });
      outerEdges.push({
        id: edge.id, from: edge.from,
        ...(edge.fromPort !== undefined ? { fromPort: edge.fromPort } : {}),
        to: '', toPort: boundary.portName, kind: 'data',
      });
    } else {
      innerEdges.push({
        id: `${edge.id}:out`, from: edge.from,
        ...(edge.fromPort !== undefined ? { fromPort: edge.fromPort } : {}),
        to: boundary.boundaryId, toPort: 'value', kind: 'data',
      });
      outerEdges.push({
        id: edge.id, from: '', fromPort: boundary.portName,
        to: edge.to, ...(edge.toPort !== undefined ? { toPort: edge.toPort } : {}),
        kind: 'data',
      });
    }
  }
  const embedded: PipelineGraph = {
    format: PIPELINE_GRAPH_FORMAT, nodes: embeddedNodes, edges: innerEdges,
  };
  const validatedEmbedded = validatePipelineGraph(embedded);
  if (!validatedEmbedded.ok) return { ok: false, reason: validatedEmbedded.reason };

  // The outer document: the cluster node takes the first
  // selected node's document position; crossing wires are
  // re-pointed at it (filled in below, once its id exists).
  const clusterId = uniqueId('cluster', nodeIdsOf(graph));
  const clusterNode: PipelineGraphNode = {
    id: clusterId,
    kind: 'cluster',
    label: options?.label ?? 'Cluster',
    enabled: true,
    params: { graph: validatedEmbedded.graph },
  };
  const outerNodes: PipelineGraphNode[] = [];
  let inserted = false;
  for (const node of graph.nodes) {
    if (inside(node.id)) {
      if (!inserted) {
        outerNodes.push(clusterNode);
        inserted = true;
      }
      continue;
    }
    outerNodes.push(node);
  }
  const finalOuterEdges = outerEdges.map((edge) => {
    if (edge.to === '') return { ...edge, to: clusterId };
    if (edge.from === '') return { ...edge, from: clusterId };
    return edge;
  });
  const next = finish({
    format: PIPELINE_GRAPH_FORMAT, nodes: outerNodes, edges: finalOuterEdges,
  });
  if (!next) return { ok: false, reason: 'invalid-result' };
  const placed = next.nodes.find((n) => n.id === clusterId) as PipelineGraphNode;
  return { ok: true, graph: next, node: placed };
}

/**
 * Explode a cluster node back into its embedded nodes
 * (unit GRAPH-SURFACE): the inverse editing form of the
 * compiler's expansion, scoped to one cluster. Inner ids
 * take the compiler's own prefix (`<clusterId>:`), inner
 * enabled flags are multiplied by the cluster's (the
 * flatten rule), and boundary nodes are spliced out with
 * the compiler's composition rule, so the exploded graph
 * compiles to exactly what the cluster compiled to —
 * including pass-through wires. When the cluster was a
 * rule-box child, the box instead claims the embedded
 * graph's unclaimed nodes.
 *
 * Returns null when the node is absent or not a cluster,
 * its embedded graph does not validate, it carries its
 * own children claims, an external wire names a port no
 * boundary node declares, or a prefixed id would collide
 * with an existing node or edge id.
 */
export function explodePipelineCluster(
  graph: PipelineGraph,
  clusterId: string,
): PipelineGraph | null {
  const cluster = graph.nodes.find((n) => n.id === clusterId);
  if (!cluster || cluster.kind !== 'cluster') return null;
  if (cluster.children && cluster.children.length > 0) return null;
  const embedded = pipelineClusterEmbeddedGraph(cluster);
  if (!embedded) return null;

  const prefix = `${clusterId}:`;
  const outerNodeIds = new Set(
    graph.nodes.filter((n) => n.id !== clusterId).map((n) => n.id),
  );
  const outerEdgeIds = new Set(graph.edges.map((e) => e.id));
  for (const inner of embedded.nodes) {
    if (outerNodeIds.has(`${prefix}${inner.id}`)) return null;
  }
  for (const inner of embedded.edges) {
    if (outerEdgeIds.has(`${prefix}${inner.id}`)) return null;
  }

  // Boundary lookup by declared port name.
  const inBoundaryByPort = new Map<string, string>();
  const outBoundaryByPort = new Map<string, string>();
  for (const inner of embedded.nodes) {
    const bp = pipelineClusterBoundaryPort(inner);
    if (!bp) continue;
    if (inner.kind === 'cluster-input' && !inBoundaryByPort.has(bp.name)) {
      inBoundaryByPort.set(bp.name, `${prefix}${inner.id}`);
    }
    if (inner.kind === 'cluster-output' && !outBoundaryByPort.has(bp.name)) {
      outBoundaryByPort.set(bp.name, `${prefix}${inner.id}`);
    }
  }

  const claimedInside = new Set<string>();
  for (const inner of embedded.nodes) {
    for (const childId of inner.children ?? []) claimedInside.add(childId);
  }

  const nodes: PipelineGraphNode[] = [];
  for (const node of graph.nodes) {
    if (node.id === clusterId) {
      for (const inner of embedded.nodes) {
        const copy: PipelineGraphNode = {
          ...inner,
          id: `${prefix}${inner.id}`,
          enabled: inner.enabled && cluster.enabled,
        };
        if (inner.children) {
          copy.children = inner.children.map((c) => `${prefix}${c}`);
        }
        nodes.push(copy);
      }
      continue;
    }
    if (node.children?.includes(clusterId)) {
      // The box now claims the embedded graph's unclaimed
      // nodes in the cluster's place.
      const replacement = embedded.nodes
        .filter((inner) => !claimedInside.has(inner.id)
          && inner.kind !== 'cluster-input' && inner.kind !== 'cluster-output')
        .map((inner) => `${prefix}${inner.id}`);
      nodes.push({
        ...node,
        children: node.children.flatMap((c) => (c === clusterId ? replacement : [c])),
      });
      continue;
    }
    nodes.push(node);
  }

  const edges: PipelineGraphEdge[] = [];
  for (const inner of embedded.edges) {
    edges.push({
      ...inner,
      id: `${prefix}${inner.id}`,
      from: `${prefix}${inner.from}`,
      to: `${prefix}${inner.to}`,
    });
  }
  for (const edge of graph.edges) {
    if (edge.to === clusterId) {
      const boundaryId = edge.toPort !== undefined
        ? inBoundaryByPort.get(edge.toPort)
        : undefined;
      if (!boundaryId) return null;
      edges.push({ ...edge, to: boundaryId, toPort: 'value' });
      continue;
    }
    if (edge.from === clusterId) {
      const boundaryId = edge.fromPort !== undefined
        ? outBoundaryByPort.get(edge.fromPort)
        : undefined;
      if (!boundaryId) return null;
      edges.push({ ...edge, from: boundaryId, fromPort: 'value' });
      continue;
    }
    edges.push(edge);
  }

  // Splice the boundary nodes out, composing wires with
  // the compiler's own rule (expandPipelineGraphClusters'
  // boundary splice, scoped to this cluster's boundaries).
  let splicedNodes = nodes;
  let splicedEdges = edges;
  const boundaryIds = new Set([
    ...inBoundaryByPort.values(),
    ...outBoundaryByPort.values(),
  ]);
  for (const boundaryId of boundaryIds) {
    const incoming = splicedEdges.filter((e) => e.to === boundaryId);
    const outgoing = splicedEdges.filter((e) => e.from === boundaryId);
    const composed: PipelineGraphEdge[] = [];
    for (const inw of incoming) {
      for (const outw of outgoing) {
        const edge: PipelineGraphEdge = {
          id: `${inw.id}~${outw.id}`,
          from: inw.from,
          to: outw.to,
          kind: outw.kind,
        };
        if (inw.fromPort !== undefined) edge.fromPort = inw.fromPort;
        if (outw.toPort !== undefined) edge.toPort = outw.toPort;
        composed.push(edge);
      }
    }
    const next: PipelineGraphEdge[] = [];
    let inserted = false;
    for (const edge of splicedEdges) {
      if (edge.to === boundaryId || edge.from === boundaryId) {
        if (!inserted) {
          next.push(...composed);
          inserted = true;
        }
        continue;
      }
      next.push(edge);
    }
    splicedEdges = next;
    splicedNodes = splicedNodes.filter((n) => n.id !== boundaryId);
  }

  return finish({
    format: PIPELINE_GRAPH_FORMAT, nodes: splicedNodes, edges: splicedEdges,
  });
}
