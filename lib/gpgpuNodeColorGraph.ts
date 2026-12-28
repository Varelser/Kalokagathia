/**
 * Node colour graph (node bundle, node→GLSL stage 1): a
 * DEDICATED authoring graph for the points draw's colour
 * decision — separate from the pipeline graph (rules /
 * forces execution) because the semantics differ: this
 * graph is a pure value graph (constants, math, an
 * expression, a ramp, draw inputs) whose single output
 * replaces the points fragment's colour decision while
 * the feature is enabled (see lib/gpgpuNodeColorCompile.ts
 * for the compiler and the injection rule). The output
 * node also carries two optional scalar inputs —
 * metallic and roughness, the stage-2 material outputs —
 * which the points draw's PBR apply reads while they
 * are wired (unwired channels keep the stock selection).
 *
 * The document is one entity key with a format version;
 * the parse is tolerant (the entity keys' discipline):
 * nodes with unknown kinds or malformed params are
 * dropped, edges that reference missing nodes or ports
 * are dropped, never a throw. Authoring errors that only
 * the compiler can see (cycles, a missing output, an
 * unconvertible expression) are reported by the compiler
 * and shown in the editor — while any error stands, the
 * graph is not injected (no silent fallback).
 */

export const NODE_COLOR_GRAPH_FORMAT_VERSION = 1;
export const NODE_COLOR_MAX_NODES = 64;
export const NODE_COLOR_MAX_EDGES = 256;

export type NodeColorValueType = 'Scalar' | 'Color';

export interface NodeColorPortDef {
  name: string;
  type: NodeColorValueType;
}

export interface NodeColorNode {
  id: string;
  kind: string;
  params: Record<string, unknown>;
}

export interface NodeColorEdge {
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

export interface NodeColorGraph {
  v: number;
  nodes: NodeColorNode[];
  edges: NodeColorEdge[];
}

export const NODE_COLOR_BINARY_OPS = [
  'add', 'sub', 'mul', 'div', 'min', 'max', 'pow', 'mod', 'atan2',
] as const;
export const NODE_COLOR_UNARY_OPS = [
  'neg', 'abs', 'sqrt', 'sin', 'cos', 'tan', 'floor', 'ceil', 'fract', 'exp', 'log', 'sign',
] as const;

/** The draw quantities an input node can read (stage 1's
 *  enumerated set — all are varyings the points fragment
 *  already receives). attrColor is the one Color source. */
export const NODE_COLOR_INPUT_SOURCES = [
  'age', 'speed', 'seed', 'ageSeconds', 'attrColor',
] as const;
export type NodeColorInputSource = (typeof NODE_COLOR_INPUT_SOURCES)[number];

export const NODE_COLOR_KINDS = [
  'const-scalar', 'const-color', 'math', 'expression', 'ramp', 'input', 'output',
] as const;

const NODE_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The ports a node instance declares (kind + params). */
export function nodeColorNodePorts(node: NodeColorNode): { inputs: NodeColorPortDef[]; outputs: NodeColorPortDef[] } {
  switch (node.kind) {
    case 'const-scalar':
      return { inputs: [], outputs: [{ name: 'value', type: 'Scalar' }] };
    case 'const-color':
      return { inputs: [], outputs: [{ name: 'color', type: 'Color' }] };
    case 'math': {
      const op = typeof node.params.op === 'string' ? node.params.op : 'add';
      const unary = (NODE_COLOR_UNARY_OPS as readonly string[]).includes(op);
      return {
        inputs: unary
          ? [{ name: 'a', type: 'Scalar' }]
          : [{ name: 'a', type: 'Scalar' }, { name: 'b', type: 'Scalar' }],
        outputs: [{ name: 'value', type: 'Scalar' }],
      };
    }
    case 'expression':
      return {
        inputs: [
          { name: 'a', type: 'Scalar' },
          { name: 'b', type: 'Scalar' },
          { name: 'c', type: 'Scalar' },
        ],
        outputs: [{ name: 'value', type: 'Scalar' }],
      };
    case 'ramp':
      return { inputs: [{ name: 't', type: 'Scalar' }], outputs: [{ name: 'color', type: 'Color' }] };
    case 'input': {
      const source = typeof node.params.source === 'string' ? node.params.source : 'age';
      return source === 'attrColor'
        ? { inputs: [], outputs: [{ name: 'color', type: 'Color' }] }
        : { inputs: [], outputs: [{ name: 'value', type: 'Scalar' }] };
    }
    case 'output':
      return {
        inputs: [
          { name: 'color', type: 'Color' },
          { name: 'metallic', type: 'Scalar' },
          { name: 'roughness', type: 'Scalar' },
        ],
        outputs: [],
      };
    default:
      return { inputs: [], outputs: [] };
  }
}

function sanitizeNode(raw: unknown): NodeColorNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !NODE_ID_RE.test(r.id)) return null;
  if (typeof r.kind !== 'string' || !(NODE_COLOR_KINDS as readonly string[]).includes(r.kind)) return null;
  const rawParams = (r.params && typeof r.params === 'object' ? r.params : {}) as Record<string, unknown>;
  const params: Record<string, unknown> = {};
  switch (r.kind) {
    case 'const-scalar':
      params.value = finite(rawParams.value, 0);
      break;
    case 'const-color':
      params.r = finite(rawParams.r, 1);
      params.g = finite(rawParams.g, 1);
      params.b = finite(rawParams.b, 1);
      break;
    case 'math': {
      const op = typeof rawParams.op === 'string' ? rawParams.op : 'add';
      params.op = (NODE_COLOR_BINARY_OPS as readonly string[]).includes(op)
        || (NODE_COLOR_UNARY_OPS as readonly string[]).includes(op) ? op : 'add';
      break;
    }
    case 'expression':
      params.expr = typeof rawParams.expr === 'string' ? rawParams.expr.slice(0, 240) : '';
      break;
    case 'input': {
      const source = typeof rawParams.source === 'string' ? rawParams.source : 'age';
      params.source = (NODE_COLOR_INPUT_SOURCES as readonly string[]).includes(source) ? source : 'age';
      break;
    }
    default:
      break;
  }
  return { id: r.id, kind: r.kind, params };
}

export function parseNodeColorGraph(data: string | null | undefined): NodeColorGraph {
  const empty: NodeColorGraph = { v: NODE_COLOR_GRAPH_FORMAT_VERSION, nodes: [], edges: [] };
  if (!data) return empty;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return empty;
  }
  if (!raw || typeof raw !== 'object') return empty;
  const doc = raw as Record<string, unknown>;
  const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const nodes: NodeColorNode[] = [];
  for (const item of rawNodes) {
    const node = sanitizeNode(item);
    if (node && !nodes.some((n) => n.id === node.id)) nodes.push(node);
    if (nodes.length >= NODE_COLOR_MAX_NODES) break;
  }
  const ids = new Set(nodes.map((n) => n.id));
  const rawEdges = Array.isArray(doc.edges) ? doc.edges : [];
  const edges: NodeColorEdge[] = [];
  for (const item of rawEdges) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.from !== 'string' || typeof e.to !== 'string'
      || typeof e.fromPort !== 'string' || typeof e.toPort !== 'string') continue;
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    const fromNode = nodes.find((n) => n.id === e.from);
    const toNode = nodes.find((n) => n.id === e.to);
    if (!fromNode || !toNode) continue;
    if (!nodeColorNodePorts(fromNode).outputs.some((p) => p.name === e.fromPort)) continue;
    if (!nodeColorNodePorts(toNode).inputs.some((p) => p.name === e.toPort)) continue;
    if (edges.some((x) => x.to === e.to && x.toPort === e.toPort)) continue;
    edges.push({ from: e.from, fromPort: e.fromPort, to: e.to, toPort: e.toPort });
    if (edges.length >= NODE_COLOR_MAX_EDGES) break;
  }
  return { v: NODE_COLOR_GRAPH_FORMAT_VERSION, nodes, edges };
}

export function serializeNodeColorGraph(graph: NodeColorGraph): string {
  if (graph.nodes.length === 0) return '';
  return JSON.stringify({
    v: NODE_COLOR_GRAPH_FORMAT_VERSION,
    nodes: graph.nodes.map((n) => ({ id: n.id, kind: n.kind, params: n.params })),
    edges: graph.edges.map((e) => ({ from: e.from, fromPort: e.fromPort, to: e.to, toPort: e.toPort })),
  });
}
