/**
 * Simulation Zone (batch3 u8: blender-sim-zone).
 *
 * Pure layer for the explicit `sim-zone` grammar:
 *   - WGSL unsupported detection & re-evaluation
 *     (evaluateSimZoneBackendSupport): WebGPU (WGSL) does not
 *     implement sim-zone semantics; when both a sim-zone graph
 *     and the webgpu-compute backend are known, the status is
 *     marked unsupported with a backend-named diagnostic
 *     notice, sim-zone contributions are skipped (never
 *     partially applied), and the rest of the graph runs
 *     normally. Switching to WebGL (GLSL) clears the notice
 *     and enables sim-zone execution.
 *   - Expression synthesis & slot compilation
 *     (compilePipelineSimZones): lowers paired
 *     sim-zone-input / sim-zone-output state channels into
 *     Phase BV attribute-feedback expressions (`p` = previous
 *     frame state) on writable dyn slots 0..3. No new config
 *     keys and no separate spatial data structure.
 *   - CPU twin evaluator (evaluateSimZoneStep): mirrors
 *     GpgpuAttrFeedbackPass + buildAttrFeedbackFragment
 *     semantics (p == x on frame 0 / reset, sequential 0..3
 *     slot order, [0, 1] clamp, J2 non-finite fallback to
 *     prev, reset on bake identity change or state reset).
 */

import {
  astReferencesVariable,
  compileExpression,
  evaluateCompiledExpressionWithVars,
} from './expression';
import {
  ATTR_SIM_VAR_NAMES,
  ATTR_SLOT_COUNT,
  normalizeAttrExprs,
  normalizeAttrNames,
  normalizeAttrNames2,
  resolveAttrNameSlot,
} from './gpgpuAttributes';
import { DENSITY_VAR_NAME } from './gpgpuDensity';
import {
  expandPipelineGraphClusters,
  graphHasSimZone,
  lowerLogicNodeToExpression,
  parsePipelineGraph,
  pipelineGraphMapperForm,
  pipelineSimZoneBoundaryPort,
  pipelineSimZoneEmbeddedGraph,
  resolvePipelineInputListValue,
  resolvePipelineInputNumberValue,
  resolvePipelineInputToggleValue,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';

// ---------------------------------------------------------------------------
// WGSL unsupported detection & re-evaluation
// ---------------------------------------------------------------------------

export const SIM_ZONE_WGSL_UNSUPPORTED_CODE = 'sim-zone-wgsl-unsupported' as const;

export type SimZoneBackendKind = 'webgl-gpgpu' | 'webgpu-compute' | 'disabled' | 'unknown';

export interface SimZoneBackendStatus {
  /** True when the parsed graph contains at least one enabled sim-zone. */
  hasSimZone: boolean;
  /** Normalized execution backend. */
  backend: SimZoneBackendKind;
  /** True iff hasSimZone && backend === 'webgpu-compute'. */
  unsupported: boolean;
  /** True iff hasSimZone && backend === 'webgl-gpgpu'. */
  applySimZones: boolean;
  /** User-visible diagnostic notice (includes backend name) when unsupported; null otherwise. */
  notice: string | null;
  /** Structured diagnostic code when unsupported; null otherwise. */
  code: typeof SIM_ZONE_WGSL_UNSUPPORTED_CODE | null;
}

function normalizeSimZoneBackend(raw: string | null | undefined): SimZoneBackendKind {
  if (raw === 'webgpu-compute' || raw === 'webgpu') return 'webgpu-compute';
  if (raw === 'webgl-gpgpu' || raw === 'webgl') return 'webgl-gpgpu';
  if (raw === 'disabled') return 'disabled';
  return 'unknown';
}

/**
 * Evaluate whether a graph's Simulation Zone is supported on
 * the given execution backend. Pure and order-independent:
 * whether the document loads first or the backend resolves
 * first, the unsupported state becomes true as soon as BOTH
 * (hasSimZone && webgpu-compute) are known, and re-evaluates
 * immediately on WebGL <-> WebGPU backend switches.
 */
export function evaluateSimZoneBackendSupport(
  graphOrText: PipelineGraph | string | null | undefined,
  backend: string | null | undefined,
): SimZoneBackendStatus {
  const graph = typeof graphOrText === 'string'
    ? parsePipelineGraph(graphOrText)
    : graphOrText ?? null;
  const hasSimZone = graphHasSimZone(graph);
  const normalizedBackend = normalizeSimZoneBackend(backend);
  const unsupported = hasSimZone && normalizedBackend === 'webgpu-compute';
  const applySimZones = hasSimZone && normalizedBackend === 'webgl-gpgpu';
  return {
    hasSimZone,
    backend: normalizedBackend,
    unsupported,
    applySimZones,
    notice: unsupported
      ? 'Simulation Zone (sim-zone) は現在の実行バックエンド WebGPU (webgpu-compute / WGSL) では未対応のため適用されません（グラフの残りは通常どおり実行されます）。'
      : null,
    code: unsupported ? SIM_ZONE_WGSL_UNSUPPORTED_CODE : null,
  };
}

// ---------------------------------------------------------------------------
// Expression synthesis inside a sim-zone
// ---------------------------------------------------------------------------

const SLOT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;

const SIM_ZONE_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'x', 't', 'pi', 'tau', 'e',
  'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'exp', 'log', 'floor', 'ceil', 'round', 'sign',
  'fract', 'mod', 'min', 'max', 'clamp', 'lerp', 'smoothstep',
  'p',
  ...ATTR_SIM_VAR_NAMES,
  DENSITY_VAR_NAME,
]);

function fmtNum(v: number): string {
  return String(v);
}

function incomingEdgesOf(graph: PipelineGraph, nodeId: string): PipelineGraph['edges'] {
  return graph.edges.filter((e) => e.to === nodeId);
}

function findWiredInput(
  graph: PipelineGraph,
  nodeId: string,
  ports: readonly string[],
  allowDefaultPort: boolean,
): PipelineGraph['edges'][number] | null {
  const incoming = incomingEdgesOf(graph, nodeId);
  for (const edge of incoming) {
    if (edge.toPort !== undefined && ports.includes(edge.toPort)) return edge;
  }
  if (allowDefaultPort) {
    const fallback = incoming.find((e) => e.toPort === undefined);
    if (fallback) return fallback;
  }
  return null;
}

/**
 * Synthesise a Phase BV feedback expression string for a node
 * inside a `sim-zone` embedded graph. Reading the
 * `sim-zone-input` for `selfChannelName` emits `p` (the
 * slot's previous-frame value); reading another channel's
 * `sim-zone-input` emits that channel's slot name.
 */
export function synthesizeSimZoneExpr(
  innerGraph: PipelineGraph,
  nodeId: string,
  selfChannelName: string,
  seen: ReadonlySet<string> = new Set(),
): string | null {
  if (seen.has(nodeId)) return null;
  const node = innerGraph.nodes.find((n) => n.id === nodeId);
  if (!node || !node.enabled) return null;
  const params = node.params ?? {};
  const nextSeen = new Set(seen).add(nodeId);

  const operand = (
    ports: readonly string[],
    paramKey: string,
    allowDefaultPort: boolean,
  ): string | null => {
    const edge = findWiredInput(innerGraph, nodeId, ports, allowDefaultPort);
    if (edge) {
      return synthesizeSimZoneExpr(innerGraph, edge.from, selfChannelName, nextSeen);
    }
    const raw = params[paramKey];
    if (typeof raw === 'number' && Number.isFinite(raw)) return fmtNum(raw);
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
    return null;
  };

  if (node.kind === 'sim-zone-input') {
    const bp = pipelineSimZoneBoundaryPort(node);
    if (!bp) return null;
    return bp.name.toLowerCase() === selfChannelName.toLowerCase() ? 'p' : bp.name;
  }

  if (node.kind === 'prev') {
    const edge = findWiredInput(innerGraph, nodeId, ['value'], true);
    if (!edge) return 'p';
    const src = innerGraph.nodes.find((n) => n.id === edge.from);
    if (src?.kind === 'sim-zone-input') {
      return synthesizeSimZoneExpr(innerGraph, src.id, selfChannelName, nextSeen);
    }
    return 'p';
  }

  if (node.kind.startsWith('logic-')) {
    const inputs: string[] = [];
    for (const edge of incomingEdgesOf(innerGraph, nodeId)) {
      const text = synthesizeSimZoneExpr(innerGraph, edge.from, selfChannelName, nextSeen);
      if (text !== null) inputs.push(text);
    }
    if (inputs.length === 0) return null;
    return lowerLogicNodeToExpression(node.kind, inputs);
  }

  if (typeof params.expr === 'string' && params.expr.trim().length > 0) {
    return params.expr.trim();
  }

  switch (node.kind) {
    case 'constant': {
      const v = params.value;
      return typeof v === 'number' && Number.isFinite(v) ? fmtNum(v) : '0';
    }
    case 'input-number':
      return fmtNum(resolvePipelineInputNumberValue(params));
    case 'input-toggle':
      return resolvePipelineInputToggleValue(params) ? '1' : '0';
    case 'input-list':
      return fmtNum(resolvePipelineInputListValue(params));
    case 'sim-var':
      return typeof params.name === 'string' && params.name.trim().length > 0
        ? params.name.trim()
        : null;
    case 'slot-read':
    case 'channel-read': {
      const name = typeof params.slotName === 'string' ? params.slotName
        : typeof params.name === 'string' ? params.name
        : typeof params.channel === 'string' ? params.channel : '';
      return name.trim().length > 0 ? name.trim() : null;
    }
    case 'math-add':
    case 'math-sub':
    case 'math-mul':
    case 'math-div': {
      const a = operand(['a'], 'a', false);
      const b = operand(['b'], 'b', false);
      if (a === null || b === null) return null;
      const op = node.kind === 'math-add' ? '+'
        : node.kind === 'math-sub' ? '-'
        : node.kind === 'math-mul' ? '*' : '/';
      return `(${a} ${op} ${b})`;
    }
    case 'math-mod':
    case 'math-pow':
    case 'math-min':
    case 'math-max': {
      const a = operand(['a'], 'a', false);
      const b = operand(['b'], 'b', false);
      if (a === null || b === null) return null;
      const fn = node.kind.slice('math-'.length);
      return `${fn}(${a}, ${b})`;
    }
    case 'math-neg': {
      const a = operand(['a', 'value'], 'a', true);
      return a === null ? null : `(-(${a}))`;
    }
    case 'math-func': {
      const fn = typeof params.fn === 'string' ? params.fn
        : typeof params.func === 'string' ? params.func
        : typeof params.op === 'string' ? params.op : 'abs';
      const a = operand(['a', 'value'], 'a', true);
      if (a === null) return null;
      const b = operand(['b'], 'b', false);
      return b !== null ? `${fn}(${a}, ${b})` : `${fn}(${a})`;
    }
    case 'math-clamp': {
      const v = operand(['value'], 'value', true);
      const lo = operand(['low'], 'low', false) ?? '0';
      const hi = operand(['high'], 'high', false) ?? '1';
      return v === null ? null : `clamp(${v}, ${lo}, ${hi})`;
    }
    case 'math-lerp': {
      const a = operand(['a'], 'a', false);
      const b = operand(['b'], 'b', false);
      const t = operand(['t'], 't', false);
      if (a === null || b === null || t === null) return null;
      return `lerp(${a}, ${b}, ${t})`;
    }
    case 'math-smoothstep': {
      const e0 = operand(['edge0'], 'edge0', false);
      const e1 = operand(['edge1'], 'edge1', false);
      const x = operand(['x', 'value'], 'x', false);
      if (e0 === null || e1 === null || x === null) return null;
      return `smoothstep(${e0}, ${e1}, ${x})`;
    }
    case 'saturate': {
      const v = operand(['value'], 'value', true);
      return v === null ? null : `clamp(${v}, 0, 1)`;
    }
    case 'map-range': {
      const v = operand(['value'], 'value', true);
      if (v === null) return null;
      const inMin = typeof params.inMin === 'number' ? params.inMin : 0;
      const inMax = typeof params.inMax === 'number' ? params.inMax : 1;
      const outMin = typeof params.outMin === 'number' ? params.outMin : 0;
      const outMax = typeof params.outMax === 'number' ? params.outMax : 1;
      const span = inMax - inMin;
      if (span === 0) return fmtNum(outMin);
      return `(${fmtNum(outMin)} + (${fmtNum(outMax - outMin)}) * (((${v}) - ${fmtNum(inMin)}) / ${fmtNum(span)}))`;
    }
    case 'graph-mapper': {
      const form = pipelineGraphMapperForm(params);
      if (form.interp === 'smooth' || !(form.inputMax > form.inputMin)) return null;
      const inner = operand(['value'], 'value', true);
      if (inner === null) return null;
      const tExpr = `clamp(((${inner}) - ${fmtNum(form.inputMin)}) / ${fmtNum(form.inputMax - form.inputMin)}, 0, 1)`;
      let yExpr = fmtNum(form.knots[0].v);
      for (let i = 1; i < form.knots.length; i++) {
        const a = form.knots[i - 1];
        const b = form.knots[i];
        const dv = b.v - a.v;
        if (dv === 0) continue;
        yExpr += ` + ${fmtNum(dv)} * clamp((${tExpr} - ${fmtNum(a.t)}) / ${fmtNum(b.t - a.t)}, 0, 1)`;
      }
      const outSpan = form.outputMax - form.outputMin;
      if (outSpan === 0) return fmtNum(form.outputMin);
      return `(${fmtNum(form.outputMin)} + ${fmtNum(outSpan)} * (${yExpr}))`;
    }
    case 'compare': {
      const left = operand(['a', 'left'], 'a', false);
      const right = operand(['b', 'right'], 'b', false);
      const op = typeof params.op === 'string' ? params.op
        : typeof params.operator === 'string' ? params.operator : '>';
      if (left === null || right === null) return null;
      return `(${left} ${op} ${right})`;
    }
    case 'band': {
      const v = operand(['value'], 'variable', true) ?? 'age';
      const lo = typeof params.low === 'number' ? params.low : 0;
      const hi = typeof params.high === 'number' ? params.high : 1;
      return `((${v} >= ${fmtNum(lo)}) * (${v} <= ${fmtNum(hi)}))`;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Sim-Zone compilation (slots + Phase BV feedback expressions)
// ---------------------------------------------------------------------------

export interface CompiledSimZoneChannel {
  zoneNodeId: string;
  outputNodeId: string;
  name: string;
  slot: number;
  source: 'existing' | 'assigned';
  expr: string;
  usesFeedback: boolean;
}

export interface CompiledSimZone {
  zoneNodeId: string;
  label: string;
  channels: CompiledSimZoneChannel[];
}

export interface PipelineSimZoneIssue {
  nodeId: string;
  channelName?: string;
  reason:
    | 'invalid-name'
    | 'reserved-name'
    | 'ext-slot-read-only'
    | 'duplicate-output-name'
    | 'no-free-slot'
    | 'sim-zone-missing-expr'
    | 'sim-zone-invalid-expr';
}

export interface PipelineSimZoneCompileResult {
  hasSimZone: boolean;
  hasFeedback: boolean;
  zones: CompiledSimZone[];
  channels: CompiledSimZoneChannel[];
  issues: PipelineSimZoneIssue[];
  /** Proposed 4-slot names (existing names + sim-zone claimed slots). */
  names: string[];
  names2: string[];
  /** 4-slot expressions containing ONLY sim-zone channels ('' elsewhere). */
  simZoneOnlyExprs: string[];
  /** 4-slot expressions overlaying sim-zone channels onto existing attrExprs. */
  mergedExprs: string[];
}

export interface CompilePipelineSimZonesOptions {
  attrNames?: readonly string[] | unknown;
  attrNames2?: readonly string[] | unknown;
  attrExprs?: readonly string[] | unknown;
  /** Slots already claimed by top-level expression/channel-write nodes. */
  reservedSlots?: ReadonlySet<number>;
  /** Lower-cased names already claimed by top-level nodes. */
  reservedNames?: ReadonlySet<string>;
}

/**
 * Compile every enabled `sim-zone` node in a graph into
 * Phase BV attribute-feedback slot assignments and
 * expressions. Pure: never mutates the graph or config.
 */
export function compilePipelineSimZones(
  graphInput: PipelineGraph | null | undefined,
  options: CompilePipelineSimZonesOptions = {},
): PipelineSimZoneCompileResult {
  const names = normalizeAttrNames(options.attrNames ?? undefined);
  const names2 = normalizeAttrNames2(options.attrNames2 ?? undefined);
  const baseExprs = normalizeAttrExprs(options.attrExprs ?? undefined);
  const proposedNames = [...names];
  const simZoneOnlyExprs = ['', '', '', ''];
  const mergedExprs = [...baseExprs];

  if (!graphInput) {
    return {
      hasSimZone: false,
      hasFeedback: false,
      zones: [],
      channels: [],
      issues: [],
      names: proposedNames,
      names2,
      simZoneOnlyExprs,
      mergedExprs,
    };
  }

  const graph = expandPipelineGraphClusters(graphInput);
  const zones: CompiledSimZone[] = [];
  const channels: CompiledSimZoneChannel[] = [];
  const issues: PipelineSimZoneIssue[] = [];
  const claimed = new Map<string, number>();
  const usedSlots = new Set<number>(options.reservedSlots ?? []);
  const reservedNames = options.reservedNames ?? new Set<string>();
  let hasSimZone = false;

  // First pass: claim slots for all sim-zone channels so
  // cross-channel references inside the same zone resolve.
  interface PendingChannel {
    zoneNodeId: string;
    zoneLabel: string;
    inner: PipelineGraph;
    outNode: PipelineGraphNode;
    name: string;
    slot: number;
    source: 'existing' | 'assigned';
  }
  const pendingByZone = new Map<string, { label: string; items: PendingChannel[] }>();

  for (const node of graph.nodes) {
    if (!node.enabled || node.kind !== 'sim-zone') continue;
    hasSimZone = true;
    const rawEmbedded = pipelineSimZoneEmbeddedGraph(node);
    if (!rawEmbedded) continue;
    const inner = expandPipelineGraphClusters(rawEmbedded);
    const zoneBucket: PendingChannel[] = [];
    pendingByZone.set(node.id, { label: node.label, items: zoneBucket });

    for (const innerNode of inner.nodes) {
      if (!innerNode.enabled || innerNode.kind !== 'sim-zone-output') continue;
      const bp = pipelineSimZoneBoundaryPort(innerNode);
      if (!bp) continue;
      const name = bp.name.trim();
      const lower = name.toLowerCase();

      if (!SLOT_NAME_RE.test(name)) {
        issues.push({ nodeId: node.id, channelName: name, reason: 'invalid-name' });
        continue;
      }
      if (SIM_ZONE_RESERVED_NAMES.has(lower)) {
        issues.push({ nodeId: node.id, channelName: name, reason: 'reserved-name' });
        continue;
      }
      if (claimed.has(lower) || reservedNames.has(lower)) {
        issues.push({ nodeId: node.id, channelName: name, reason: 'duplicate-output-name' });
        continue;
      }
      const existing = resolveAttrNameSlot(name, names, names2);
      if (existing >= ATTR_SLOT_COUNT) {
        issues.push({ nodeId: node.id, channelName: name, reason: 'ext-slot-read-only' });
        continue;
      }
      let slot: number;
      let source: 'existing' | 'assigned';
      if (existing >= 0 && !usedSlots.has(existing)) {
        slot = existing;
        source = 'existing';
      } else {
        slot = -1;
        for (let s = 0; s < ATTR_SLOT_COUNT; s += 1) {
          if (!usedSlots.has(s)) { slot = s; break; }
        }
        if (slot < 0) {
          issues.push({ nodeId: node.id, channelName: name, reason: 'no-free-slot' });
          continue;
        }
        source = 'assigned';
        proposedNames[slot] = name;
      }
      claimed.set(lower, slot);
      usedSlots.add(slot);
      zoneBucket.push({
        zoneNodeId: node.id,
        zoneLabel: node.label,
        inner,
        outNode: innerNode,
        name,
        slot,
        source,
      });
    }
  }

  // Second pass: synthesize and validate expressions against
  // the full set of resolved slot names.
  const extraVars = [
    ...proposedNames.map((n) => n.toLowerCase()),
    ...names2.map((n) => n.toLowerCase()),
    ...ATTR_SIM_VAR_NAMES,
    DENSITY_VAR_NAME,
    'p',
  ];

  let hasFeedback = false;
  for (const [zoneNodeId, bucket] of pendingByZone.entries()) {
    const compiledChannels: CompiledSimZoneChannel[] = [];
    for (const item of bucket.items) {
      const explicit = typeof item.outNode.params?.expr === 'string'
        ? item.outNode.params.expr.trim()
        : '';
      let expr = explicit;
      if (expr.length === 0) {
        const edge = findWiredInput(item.inner, item.outNode.id, ['value'], true);
        if (edge) {
          expr = synthesizeSimZoneExpr(item.inner, edge.from, item.name) ?? '';
        }
      }
      if (expr.length === 0) {
        issues.push({ nodeId: zoneNodeId, channelName: item.name, reason: 'sim-zone-missing-expr' });
        continue;
      }
      const compiled = compileExpression(expr, extraVars);
      if (!compiled.ok) {
        issues.push({ nodeId: zoneNodeId, channelName: item.name, reason: 'sim-zone-invalid-expr' });
        continue;
      }
      const usesFeedback = astReferencesVariable(compiled.ast, 'p');
      if (usesFeedback) hasFeedback = true;
      simZoneOnlyExprs[item.slot] = expr;
      mergedExprs[item.slot] = expr;
      const entry: CompiledSimZoneChannel = {
        zoneNodeId,
        outputNodeId: item.outNode.id,
        name: item.name,
        slot: item.slot,
        source: item.source,
        expr,
        usesFeedback,
      };
      compiledChannels.push(entry);
      channels.push(entry);
    }
    zones.push({
      zoneNodeId,
      label: bucket.label,
      channels: compiledChannels,
    });
  }

  return {
    hasSimZone,
    hasFeedback,
    zones,
    channels,
    issues,
    names: proposedNames,
    names2,
    simZoneOnlyExprs,
    mergedExprs,
  };
}

// ---------------------------------------------------------------------------
// CPU twin evaluator (mirrors Phase BV GpgpuAttrFeedbackPass)
// ---------------------------------------------------------------------------

export interface SimZoneTwinState {
  hasState: boolean;
  prev: [number, number, number, number];
  bakeTag: number;
}

export interface SimZoneTwinStepInput {
  bake: readonly [number, number, number, number];
  /** Change this tag to simulate a stage-1 rebake / reseed reset. */
  bakeTag?: number;
  time?: number;
  ext?: readonly [number, number, number, number];
  simVars?: {
    vel?: number;
    age?: number;
    rad?: number;
    den?: number;
  };
}

export interface SimZoneTwinStepResult {
  state: SimZoneTwinState;
  values: [number, number, number, number];
  /** Named slot values (lowercase & original) for feeding evaluateLiveRuleStep. */
  vars: Record<string, number>;
}

export function createSimZoneTwinState(bakeTag = 0): SimZoneTwinState {
  return { hasState: false, prev: [0, 0, 0, 0], bakeTag };
}

/** Explicit reset (pass rebuild / scene remount). */
export function resetSimZoneTwinState(bakeTag = 0): SimZoneTwinState {
  return createSimZoneTwinState(bakeTag);
}

/**
 * Advance one evaluation of the sim-zone's Phase BV feedback
 * expressions on the CPU twin for one particle. Mirrors
 * buildAttrFeedbackFragment + GpgpuAttrFeedbackPass:
 *   - frame 0 after construction / reset / bakeTag change:
 *     p == x (bake value);
 *   - subsequent frames: p == previous clamped output;
 *   - slots evaluate 0 -> 3 sequentially so later slots see
 *     earlier slots' updated values in the same evaluation;
 *   - non-finite outputs fall back to prev for p-referencing
 *     slots (Phase BV J2) and to bake otherwise;
 *   - outputs are clamped to [0, 1].
 */
export function evaluateSimZoneStep(
  state: SimZoneTwinState,
  plan: Pick<PipelineSimZoneCompileResult, 'names' | 'names2' | 'simZoneOnlyExprs' | 'mergedExprs'>,
  input: SimZoneTwinStepInput,
  options: { useMergedExprs?: boolean } = {},
): SimZoneTwinStepResult {
  const bakeTag = input.bakeTag ?? state.bakeTag;
  const reset = !state.hasState || bakeTag !== state.bakeTag;
  const prevVals: [number, number, number, number] = reset
    ? [input.bake[0], input.bake[1], input.bake[2], input.bake[3]]
    : [state.prev[0], state.prev[1], state.prev[2], state.prev[3]];

  const exprs = options.useMergedExprs ? plan.mergedExprs : plan.simZoneOnlyExprs;
  const lowerNames = plan.names.map((n) => n.toLowerCase());
  const lowerExtNames = plan.names2.map((n) => n.toLowerCase());
  const extraVars = [
    ...lowerNames,
    ...lowerExtNames,
    ...ATTR_SIM_VAR_NAMES,
    DENSITY_VAR_NAME,
    'p',
  ];

  const v: [number, number, number, number] = [
    input.bake[0],
    input.bake[1],
    input.bake[2],
    input.bake[3],
  ];
  const ext = input.ext ?? [0, 0, 0, 0];
  const t = input.time ?? 0;

  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot += 1) {
    const expr = (exprs[slot] ?? '').trim();
    if (expr.length === 0) continue;
    const compiled = compileExpression(expr, extraVars);
    if (!compiled.ok) continue;
    const usesP = astReferencesVariable(compiled.ast, 'p');
    const env: Record<string, number> = {
      x: input.bake[slot],
      t,
      p: prevVals[slot],
      vel: input.simVars?.vel ?? 0,
      age: input.simVars?.age ?? 0,
      rad: input.simVars?.rad ?? 0,
      [DENSITY_VAR_NAME]: input.simVars?.den ?? 0,
    };
    for (let s = 0; s < ATTR_SLOT_COUNT; s += 1) {
      const k = lowerNames[s];
      if (k !== 'p' && !(ATTR_SIM_VAR_NAMES as readonly string[]).includes(k) && k !== DENSITY_VAR_NAME) {
        if (!(k in env)) env[k] = v[s];
      }
    }
    for (let s = 0; s < ATTR_SLOT_COUNT; s += 1) {
      const k = lowerExtNames[s];
      if (k !== 'p' && !(ATTR_SIM_VAR_NAMES as readonly string[]).includes(k) && k !== DENSITY_VAR_NAME) {
        if (!(k in env)) env[k] = ext[s];
      }
    }
    const raw = evaluateCompiledExpressionWithVars(compiled.ast, env);
    const safe = Number.isFinite(raw) ? raw : (usesP ? prevVals[slot] : input.bake[slot]);
    v[slot] = Math.min(1, Math.max(0, safe));
  }

  const vars: Record<string, number> = {};
  for (let slot = 0; slot < ATTR_SLOT_COUNT; slot += 1) {
    vars[`slot${slot}`] = v[slot];
    const name = plan.names[slot];
    if (name) {
      vars[name] = v[slot];
      vars[name.toLowerCase()] = v[slot];
    }
  }

  return {
    state: { hasState: true, prev: v, bakeTag },
    values: v,
    vars,
  };
}
