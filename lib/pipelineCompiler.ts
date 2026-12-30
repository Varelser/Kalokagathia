/**
 * Pipeline compiler (limit plan stage 5, slice S2): compiles
 * a pipeline-graph-v1 graph (lib/pipelineGraph.ts) into the
 * EXISTING row-list forms — the live rule list
 * (lib/gpgpuParticleRulesLive.ts) and the force-order key
 * (lib/gpgpuForceOrder.ts) — and back. Pure functions only:
 * no UI, no config keys, no execution-path wiring (later
 * slices). The generators, resolvers and signature machinery
 * downstream are the existing ones, untouched.
 *
 * Decisions: STAGE5_DECISIONS.md.
 *   - 分岐A: the graph is the single internal core; the row
 *     list stays a full editing surface. Both directions are
 *     provided and the round trip graph -> rules -> graph ->
 *     rules is lossless. Elements the compiler cannot
 *     represent are kept as `opaque` nodes (params.rawRule
 *     carried verbatim), never dropped silently — the same
 *     discipline as the grammar's parse-but-unconsumed
 *     actions (STAGE5_DESIGN_MATERIALS.md §5).
 *   - 分岐C: the force column and the canvas are two views
 *     of one data. A linear chain of force-chunk nodes IS
 *     the gpgpuForceOrder key, in both directions; the
 *     default order serialises back to '' (unset).
 *   - §8.5 (P1 extension): Logic nodes compile by lowering
 *     (And -> product, Or -> clamped sum, Not -> 1.0 - x)
 *     via lib/pipelineGraph.ts; the expression engine gains
 *     no operators. An expression node's output reaches a
 *     condition through the EXISTING attribute-dyn channel:
 *     the node writes a named slot, the condition reads the
 *     slot name (see the slot discipline below).
 *
 * Rule-box params shapes accepted (all three exist in the
 * wild and are told apart structurally):
 *   1. entity form — params.rule is a live rule object, or
 *      params itself carries {id, condition, action}
 *      (prototype P1's box; designer-converted boxes carry
 *      the baked entity, whose force-gate / kill / color
 *      subset validates as a live rule unchanged);
 *   2. synthetic form — params {condition, actionKind, ...}
 *      from slice S1's expand/collapse pair, where the
 *      action fields (force / state / groupId / size /
 *      opacity) ride alongside.
 *
 * Slot assignment discipline (decided in this slice,
 * aligned with lib/gpgpuAttributes.ts):
 *   - An expression (or channel-write) node requests an
 *     output name via params.outputSlot (alias slotName).
 *   - Names must match /^[A-Za-z_][A-Za-z0-9_]{0,23}$/
 *     (the attribute name shape: trimmed, 24 chars max).
 *   - Reserved names are REFUSED with reason
 *     'reserved-name': the attribute expression reserved
 *     set mirrored below (x / t / pi / tau / e, the 23
 *     function names, p, the sim vars vel / age / rad, and
 *     den) — exactly the set resolveAttrNameSlot treats as
 *     inert.
 *   - A name that already names an existing slot reuses
 *     that slot — unless it is an ext slot (4..7), which
 *     the dyn channel cannot write: refused with reason
 *     'ext-slot-read-only'.
 *   - A new name takes the lowest unclaimed writable slot
 *     (0..3, the dyn channel's range). Claims are
 *     first-come in document order: a second node asking
 *     for the same new name is refused with
 *     'duplicate-output-name', and when no writable slot
 *     remains the request is refused with 'no-free-slot'.
 *   - Refusals are reported, never silently dropped. The
 *     result also proposes the renamed slot-name list and
 *     the per-slot dyn expressions, so a later slice can
 *     apply the assignment through the existing keys
 *     (gpgpuAttrNames / gpgpuAttrDynExprs) unchanged.
 *
 * Cluster grammar (layer 1 WP10 phase D2): every compile
 * entry point inlines cluster nodes first
 * (expandPipelineGraphClusters in lib/pipelineGraph.ts),
 * so a graph that encapsulates part of itself in a
 * cluster compiles exactly as its hand-expanded
 * equivalent — rules, force order and slot assignments
 * alike. Cluster-free graphs are untouched by the
 * expansion (it returns them as the same object).
 */

import {
  expandPipelineGraphClusters,
  graphHasSimZone,
  lowerLogicNodeToExpression,
  pipelineForceChunkName,
  pipelineGraphMapperForm,
  pipelineSimZoneEmbeddedGraph,
  resolvePipelineInputListValue,
  resolvePipelineInputNumberValue,
  resolvePipelineInputToggleValue,
  validatePipelineGraph,
  PIPELINE_GRAPH_FORMAT,
  type PipelineGraph,
  type PipelineGraphNode,
} from './pipelineGraph';
import {
  compilePipelineSimZones,
  type PipelineSimZoneCompileResult,
} from './pipelineSimZone';
import {
  collectPipelineSimComposition,
  type PipelineSimCompositionResult,
} from './pipelineSimComposition';
import {
  liveGroupReadVarName,
  liveRuleConditionVariables,
  liveRuleStateScope,
  validateLiveParticleRule,
  type LiveParticleRule,
  type LiveParticleRuleAction,
} from './gpgpuParticleRulesLive';
import { compileExpression } from './expression';
import {
  isDefaultGpgpuForceOrder,
  normalizeGpgpuForceOrder,
  serializeGpgpuForceOrder,
} from './gpgpuForceOrder';
import {
  ATTR_SIM_VAR_NAMES,
  normalizeAttrNames,
  normalizeAttrNames2,
  resolveAttrNameSlot,
} from './gpgpuAttributes';
import { DENSITY_VAR_NAME } from './gpgpuDensity';
import {
  aggregateVarName,
  collectPipelineAggregateBindings,
  type PipelineAggregateBinding,
} from './pipelineAggregateSupply';
import {
  collectPipelineMatchNodes,
  type PipelineMatchNodeBinding,
} from './pipelineMatching';
import {
  evaluatePipelineLists,
  type PipelineListEvalResult,
  type PipelineStaticValue,
} from './pipelineListEval';
import type { NamedListDef, NamedTreeDef } from './gpgpuNamedLists';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const RULE_ID_FORBIDDEN = /[^A-Za-z0-9._-]/g;

/** Node ids allow ':' (rule:foo); live rule ids do not. */
function sanitizeRuleId(raw: string): string {
  const cleaned = raw.replace(RULE_ID_FORBIDDEN, '-').slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'rule';
}

function stripNodePrefix(id: string): string {
  return id.startsWith('rule:') ? id.slice('rule:'.length) : id;
}

function fmtNum(value: number): string {
  return String(value);
}

// ---------------------------------------------------------------------------
// Action construction (node kind + params -> live action)
// ---------------------------------------------------------------------------

export const PIPELINE_ACTION_NODE_KINDS: readonly string[] = [
  'force-gate', 'set-state', 'set-group', 'kill', 'true-kill',
  'fracture', 'display', 'spawn', 'custom-force',
];

function actionFromKind(
  kind: string,
  params: Record<string, unknown>,
  groupIdHint?: string,
): LiveParticleRuleAction | null {
  switch (kind) {
    case 'force-gate': {
      const force = typeof params.force === 'string' ? params.force : 'all';
      return { type: 'force-gate', force } as LiveParticleRuleAction;
    }
    case 'custom-force':
      return { type: 'force-gate', force: 'custom' };
    case 'kill':
      return { type: 'kill' };
    case 'true-kill':
      return { type: 'true-kill' };
    case 'fracture':
      return { type: 'fracture' };
    case 'spawn':
      return { type: 'spawn' };
    case 'set-state':
      return {
        type: 'set-state',
        state: typeof params.state === 'number' ? params.state : 0,
      };
    case 'set-group': {
      const id = typeof params.groupId === 'string'
        ? params.groupId
        : typeof params.targetGroupId === 'string'
          ? params.targetGroupId
          : groupIdHint;
      return typeof id === 'string' && id.length > 0 ? { type: 'set-group', id } : null;
    }
    case 'display':
      return {
        type: 'display',
        size: typeof params.size === 'number' ? params.size : 1,
        opacity: typeof params.opacity === 'number' ? params.opacity : 1,
      };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Condition synthesis (fine-grained nodes -> condition text)
// ---------------------------------------------------------------------------

const CONDITION_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'expression', 'compare', 'band', 'state-is', 'group-is', 'prev',
  'logic-and', 'logic-or', 'logic-not', 'logic-xor',
  'math-add', 'math-sub', 'math-mul', 'math-div', 'math-mod', 'math-pow',
  'math-neg', 'math-func', 'math-min', 'math-max', 'math-clamp',
  'math-lerp', 'math-smoothstep', 'math-ternary',
  'map-range', 'quantize', 'saturate', 'channel-read', 'slot-read',
  'input-number', 'input-toggle', 'input-list', 'graph-mapper',
  'sim-zone', 'sim-zone-input',
]);

function incomingEdges(graph: PipelineGraph, nodeId: string): PipelineGraph['edges'] {
  return graph.edges.filter((e) => e.to === nodeId);
}

function groupIdOfNode(node: PipelineGraphNode): string {
  if (isRecord(node.params) && typeof node.params.id === 'string') return node.params.id;
  return node.id.startsWith('group:') ? node.id.slice('group:'.length) : node.id;
}

/**
 * Synthesise the condition expression text a condition-side
 * node stands for, or null when the node carries nothing
 * synthesisable. Logic nodes recurse into their wired
 * inputs (in edge document order) and lower through the
 * S1 lowering, so the result is the grammar's native form.
 */
export function synthesizePipelineCondition(
  graph: PipelineGraph,
  nodeId: string,
  seen: ReadonlySet<string> = new Set(),
  staticValues?: ReadonlyMap<string, PipelineStaticValue>,
  report?: (nodeId: string, reason: string) => void,
): string | null {
  if (seen.has(nodeId)) return null;
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const params = node.params ?? {};
  const nextSeen = new Set(seen).add(nodeId);

  if (node.kind.startsWith('logic-')) {
    const inputs: string[] = [];
    for (const edge of incomingEdges(graph, nodeId)) {
      const source = graph.nodes.find((n) => n.id === edge.from);
      if (!source || !CONDITION_SOURCE_KINDS.has(source.kind)) continue;
      const text = synthesizePipelineCondition(graph, source.id, nextSeen, staticValues, report);
      if (text !== null) inputs.push(text);
    }
    if (inputs.length === 0) return null;
    return lowerLogicNodeToExpression(node.kind, inputs);
  }

  // Wired value operand for the math-* / map-range cases
  // (U7-1 EVENT-SCOPE, completion condition 6): a wired
  // input (matched by port) synthesized recursively, a
  // folded static scalar, or the node's own param (a
  // string param is an expression fragment, a number
  // param a literal). Mirrors the sim-zone synthesis in
  // lib/pipelineSimZone.ts.
  const operand = (ports: readonly string[], paramName: string): string | null => {
    for (const edge of incomingEdges(graph, nodeId)) {
      if (!ports.includes(edge.toPort ?? ports[0])) continue;
      const src = graph.nodes.find((n) => n.id === edge.from);
      if (!src || !CONDITION_SOURCE_KINDS.has(src.kind)) continue;
      const text = synthesizePipelineCondition(graph, src.id, nextSeen, staticValues, report);
      if (text !== null) return text;
      if (staticValues) {
        const v = staticValues.get(edge.from);
        if (v && v.type === 'scalar') return fmtNum(v.value);
      }
    }
    const p = params[paramName];
    if (typeof p === 'string' && p.length > 0) return p;
    if (typeof p === 'number') return fmtNum(p);
    return null;
  };

  if (typeof params.expr === 'string') return params.expr;

  switch (node.kind) {
    case 'compare': {
      // A wired static scalar (a folded list / tree value,
      // B2 LIST-EVAL-WIRE) or a wired sim-zone state output
      // fills an operand the params do not give; params keep
      // priority in every form.
      const wired = (ports: readonly string[]): string | null => {
        for (const edge of incomingEdges(graph, nodeId)) {
          if (!ports.includes(edge.toPort ?? '')) continue;
          const src = graph.nodes.find((n) => n.id === edge.from);
          if (src?.kind === 'sim-zone' && src.enabled && typeof edge.fromPort === 'string' && edge.fromPort.length > 0) {
            return edge.fromPort;
          }
          if (src?.kind === 'sim-zone-input' && src.enabled && typeof src.params?.name === 'string' && src.params.name.length > 0) {
            return src.params.name;
          }
          if (staticValues) {
            const v = staticValues.get(edge.from);
            if (v && v.type === 'scalar') return fmtNum(v.value);
          }
        }
        return null;
      };
      const left = typeof params.left === 'string' ? params.left
        : typeof params.a === 'string' ? params.a
        : typeof params.a === 'number' ? fmtNum(params.a)
        : wired(['a', 'left']);
      const right = typeof params.right === 'string' ? params.right
        : typeof params.b === 'string' ? params.b
        : typeof params.b === 'number' ? fmtNum(params.b)
        : wired(['b', 'right']);
      const op = typeof params.op === 'string' ? params.op
        : typeof params.operator === 'string' ? params.operator : '>';
      if (left === null || right === null) return null;
      return `${left} ${op} ${right}`;
    }
    case 'band': {
      let wiredVar: string | null = null;
      for (const edge of incomingEdges(graph, nodeId)) {
        if ((edge.toPort ?? 'value') !== 'value') continue;
        const src = graph.nodes.find((n) => n.id === edge.from);
        if (src?.kind === 'sim-zone' && src.enabled && typeof edge.fromPort === 'string' && edge.fromPort.length > 0) {
          wiredVar = edge.fromPort;
          break;
        }
        if (src?.kind === 'sim-zone-input' && src.enabled && typeof src.params?.name === 'string' && src.params.name.length > 0) {
          wiredVar = src.params.name;
          break;
        }
      }
      const variable = typeof params.variable === 'string' ? params.variable
        : typeof params.var === 'string' ? params.var
        : wiredVar ?? 'age';
      const low = typeof params.low === 'number' ? params.low : 0;
      const high = typeof params.high === 'number' ? params.high : 1;
      return `(${variable} >= ${fmtNum(low)}) * (${variable} <= ${fmtNum(high)})`;
    }
    case 'sim-zone-input':
      return typeof params.name === 'string' && params.name.length > 0 ? params.name : null;
    case 'state-is': {
      const state = typeof params.state === 'number' ? params.state : 0;
      return `state == ${fmtNum(state)}`;
    }
    case 'input-number':
      // Input parameters (unit INPUT-PUBLISH) are static
      // sources: their synthesized form is the resolved
      // value literal.
      return fmtNum(resolvePipelineInputNumberValue(params));
    case 'input-toggle':
      return resolvePipelineInputToggleValue(params) ? '1' : '0';
    case 'input-list':
      return fmtNum(resolvePipelineInputListValue(params));
    case 'graph-mapper': {
      // The dynamic lowering is the piecewise-linear form
      // of the same knots (exact against evaluateFreeCurve's
      // linear mode). The smooth mode has no expression
      // form: the node is not synthesisable dynamically,
      // while its static fold (lib/pipelineListEval.ts)
      // stays exact.
      const form = pipelineGraphMapperForm(params);
      if (form.interp === 'smooth') return null;
      if (!(form.inputMax > form.inputMin)) return null;
      const edge = incomingEdges(graph, nodeId)
        .find((e) => (e.toPort ?? 'value') === 'value');
      if (!edge) return null;
      let inner = synthesizePipelineCondition(graph, edge.from, nextSeen, staticValues);
      if (inner === null && staticValues) {
        const folded = staticValues.get(edge.from);
        if (folded && folded.type === 'scalar') inner = fmtNum(folded.value);
      }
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
    // U7-1 EVENT-SCOPE (completion condition 6): the kinds
    // below were listed as condition sources but had no
    // synthesis case, so wiring one into a condition
    // silently produced an empty (always-true) condition —
    // the T-1 / K-8 divergence recorded by Duet 249. The
    // representable kinds now synthesize; the rest report
    // `condition-not-representable` instead of vanishing.
    case 'group-aggregate':
      // WP28 stage 3 binds this node's value to the live
      // variable agg_<nodeId> (pipelineAggregateSupply).
      return aggregateVarName(node.id);
    case 'slot-read': {
      if (typeof params.slot === 'number' && Number.isFinite(params.slot)) {
        return `slot${Math.max(0, Math.min(7, Math.round(params.slot)))}`;
      }
      const name = typeof params.slotName === 'string' ? params.slotName
        : typeof params.name === 'string' ? params.name : '';
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : null;
    }
    case 'channel-read': {
      const name = typeof params.channel === 'string' ? params.channel
        : typeof params.name === 'string' ? params.name
        : typeof params.slotName === 'string' ? params.slotName : '';
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : null;
    }
    case 'math-add':
    case 'math-sub':
    case 'math-mul':
    case 'math-div': {
      const a = operand(['a'], 'a');
      const b = operand(['b'], 'b');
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
      const a = operand(['a'], 'a');
      const b = operand(['b'], 'b');
      if (a === null || b === null) return null;
      return `${node.kind.slice('math-'.length)}(${a}, ${b})`;
    }
    case 'math-neg': {
      const a = operand(['a', 'value'], 'a');
      return a === null ? null : `(-(${a}))`;
    }
    case 'math-func': {
      const fn = typeof params.fn === 'string' ? params.fn
        : typeof params.func === 'string' ? params.func
        : typeof params.op === 'string' ? params.op : 'abs';
      const a = operand(['a', 'value'], 'a');
      if (a === null) return null;
      const b = operand(['b'], 'b');
      return b !== null ? `${fn}(${a}, ${b})` : `${fn}(${a})`;
    }
    case 'math-clamp': {
      const v = operand(['value'], 'value');
      const lo = operand(['low'], 'low') ?? '0';
      const hi = operand(['high'], 'high') ?? '1';
      return v === null ? null : `clamp(${v}, ${lo}, ${hi})`;
    }
    case 'math-lerp': {
      const a = operand(['a'], 'a');
      const b = operand(['b'], 'b');
      const t = operand(['t'], 't');
      if (a === null || b === null || t === null) return null;
      return `lerp(${a}, ${b}, ${t})`;
    }
    case 'math-smoothstep': {
      const e0 = operand(['edge0'], 'edge0');
      const e1 = operand(['edge1'], 'edge1');
      const x = operand(['x', 'value'], 'x');
      if (e0 === null || e1 === null || x === null) return null;
      return `smoothstep(${e0}, ${e1}, ${x})`;
    }
    case 'math-ternary': {
      const c = operand(['cond', 'condition'], 'cond');
      const a = operand(['a', 'then'], 'a');
      const b = operand(['b', 'else'], 'b');
      if (c === null || a === null || b === null) return null;
      return `((${c}) != 0 ? ${a} : ${b})`;
    }
    case 'saturate': {
      const v = operand(['value'], 'value');
      return v === null ? null : `clamp(${v}, 0, 1)`;
    }
    case 'map-range': {
      const v = operand(['value'], 'value');
      if (v === null) return null;
      const inMin = typeof params.inMin === 'number' ? params.inMin : 0;
      const inMax = typeof params.inMax === 'number' ? params.inMax : 1;
      const outMin = typeof params.outMin === 'number' ? params.outMin : 0;
      const outMax = typeof params.outMax === 'number' ? params.outMax : 1;
      const span = inMax - inMin;
      if (span === 0) return fmtNum(outMin);
      return `(${fmtNum(outMin)} + (${fmtNum(outMax - outMin)}) * (((${v}) - ${fmtNum(inMin)}) / ${fmtNum(span)}))`;
    }
    case 'quantize': {
      const v = operand(['value'], 'value');
      const step = typeof params.step === 'number' && params.step !== 0 ? params.step : 1;
      return v === null ? null : `(floor((${v}) / ${fmtNum(step)}) * ${fmtNum(step)})`;
    }
    case 'group-is':
    case 'prev':
    case 'data-match':
      // Not representable in the condition grammar:
      // group-is names a group membership (no condition
      // variable carries it in the shared storage; while the
      // separated storage stands lowerGroupIsNodes has given
      // the node its group-read text above), prev
      // names a previous value (no read-back exists
      // outside the state snapshot), data-match yields a
      // group of pairs, not a Bool. Report, never drop.
      if (report) report(node.id, 'condition-not-representable');
      return null;
    default:
      return null;
  }
}

/**
 * The wired condition text for a node ('' = no wired
 * condition). U7-1 EVENT-SCOPE (completion condition 6):
 * EVERY wired candidate is consumed — the candidates are
 * AND-combined in edge document order. The pre-fix form
 * used only the first synthesisable candidate and
 * silently dropped the rest, so a second condition wired
 * directly into an action never took effect (the T-1 /
 * K-8 record; an And node in between was the only way to
 * make both count). A candidate that cannot synthesize
 * is reported against its source node, never dropped
 * silently.
 */
function conditionWiredText(
  graph: PipelineGraph,
  nodeId: string,
  staticValues?: ReadonlyMap<string, PipelineStaticValue>,
  issues?: PipelineCompileIssue[],
): string {
  const candidates = incomingEdges(graph, nodeId)
    .filter((e) => e.toPort === 'condition' || e.toPort === undefined);
  const report = issues
    ? (nid: string, reason: string) => { issues.push({ nodeId: nid, reason }); }
    : undefined;
  const parts: string[] = [];
  for (const edge of candidates) {
    const source = graph.nodes.find((n) => n.id === edge.from);
    if (!source) continue;
    if (!CONDITION_SOURCE_KINDS.has(source.kind)) {
      // data-match is not even a condition source kind
      // (its output is a group of pairs, not a Bool), but
      // it sits in the condition category and authors do
      // wire it here: report it like the other
      // non-representable kinds instead of dropping it.
      if (source.kind === 'data-match' && issues) {
        issues.push({ nodeId: source.id, reason: 'condition-not-representable' });
      }
      continue;
    }
    const text = synthesizePipelineCondition(graph, source.id, new Set(), staticValues, report);
    if (text !== null) {
      parts.push(text);
    } else if (issues) {
      issues.push({ nodeId: source.id, reason: 'condition-not-representable' });
    }
  }
  // The grammar's conjunction is the product form (the
  // logic lowering's join), not a `&&` operator. A single
  // candidate keeps its synthesized text verbatim (the
  // pre-fix form returned it untouched, and compiled rules
  // are pinned byte-equal to the hand-written row-list
  // form); parentheses appear only where the join needs
  // them.
  if (parts.length <= 1) return parts[0] ?? '';
  return parts.map((p) => `(${p})`).join(' * ');
}

/** The wired condition text for an action node ('' = always true). */
function conditionForAction(
  graph: PipelineGraph,
  actionNode: PipelineGraphNode,
  staticValues?: ReadonlyMap<string, PipelineStaticValue>,
  issues?: PipelineCompileIssue[],
): string {
  const params = actionNode.params ?? {};
  if (typeof params.condition === 'string') return params.condition;
  return conditionWiredText(graph, actionNode.id, staticValues, issues);
}

/** The target for an action node: params, else a wired group, else all. */
function targetForAction(
  graph: PipelineGraph,
  actionNode: PipelineGraphNode,
): LiveParticleRule['target'] {
  const params = actionNode.params ?? {};
  if (isRecord(params.target)) {
    return params.target as LiveParticleRule['target'];
  }
  for (const edge of incomingEdges(graph, actionNode.id)) {
    const source = graph.nodes.find((n) => n.id === edge.from);
    if (source && source.kind === 'group-def') {
      return { type: 'group', id: groupIdOfNode(source) };
    }
  }
  return { type: 'all' };
}

function wiredGroupId(graph: PipelineGraph, node: PipelineGraphNode): string | undefined {
  for (const edge of incomingEdges(graph, node.id)) {
    const source = graph.nodes.find((n) => n.id === edge.from);
    if (source && source.kind === 'group-def') return groupIdOfNode(source);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Graph -> live rules
// ---------------------------------------------------------------------------

export interface PipelineCompileIssue {
  nodeId: string;
  reason: string;
}

export interface PipelineRuleCompileResult {
  rules: LiveParticleRule[];
  /** Node ids whose content is preserved as opaque instead of compiled. */
  opaqueNodeIds: string[];
  issues: PipelineCompileIssue[];
  /** S5: the producing node id for each entry of `rules`
   *  (parallel array), so route analyses can attribute a
   *  compiled rule back to its graph node. */
  ruleNodeIds: string[];
  /** S5 (分岐E): ids of compiled rules whose producing node
   *  carries the same-evaluation designation
   *  (params.crossImmediate / params.timing 'immediate').
   *  The row-list form cannot carry the designation; it
   *  lives in the graph params and surfaces here. */
  immediateRuleIds: string[];
  /** WP28 stage 3: the group-aggregate bindings of the
   *  graph (lib/pipelineAggregateSupply.ts) — the live
   *  supply's index space. Empty when the graph carries
   *  no aggregate node. */
  aggregateBindings: PipelineAggregateBinding[];
  /** WP28 stage 3: validated data-match nodes of the
   *  graph (lib/pipelineMatching.ts), in document order. */
  matchNodes: PipelineMatchNodeBinding[];
  /** B2 LIST-EVAL-WIRE: the static list folding of
   *  the graph (lib/pipelineListEval.ts), computed against
   *  the caller-supplied named lists. Folded
   *  scalars feed wired compare operands during condition
   *  synthesis; the full result rides here so the stage-3
   *  matching and the editor read the same values the
   *  compiler used. Empty when the graph carries no
   *  static node or no documents were supplied. */
  listEval: PipelineListEvalResult;
}

/**
 * The same-evaluation (2-phase) designation of a node
 * (分岐E): params.crossImmediate === true, or the explicit
 * params.timing === 'immediate'. Anything else — including
 * an absent param — is the default snapshot timing.
 */
export function pipelineNodeCrossImmediate(node: PipelineGraphNode): boolean {
  const params = node.params ?? {};
  return params.crossImmediate === true || params.timing === 'immediate';
}

function ruleFromEntity(
  raw: unknown,
  enabledOverride: boolean,
): LiveParticleRule | null {
  const rule = validateLiveParticleRule(raw);
  if (!rule) return null;
  return enabledOverride === false ? { ...rule, enabled: false } : rule;
}

function compileRuleBox(
  node: PipelineGraphNode,
  issues: PipelineCompileIssue[],
  staticValues?: ReadonlyMap<string, PipelineStaticValue>,
  conditionGraph?: PipelineGraph,
  conditionNodeId?: string,
): LiveParticleRule | null {
  const params = node.params ?? {};
  // U7-1 EVENT-SCOPE (completion condition 6): a condition
  // wired into the box's condition port is part of the
  // box's effective condition. The pre-fix compiler never
  // read the box's incoming edges at all, so such a wire
  // changed nothing (the T-1 / K-8 record). The wired text
  // is AND-combined with the box's own condition in every
  // form below. For a box inside a sim-zone the edges live
  // in the zone's embedded graph under the unscoped id —
  // the caller passes that graph and id in.
  const wired = conditionGraph
    ? conditionWiredText(conditionGraph, conditionNodeId ?? node.id, staticValues, issues)
    : '';
  const combine = (own: string): string => {
    // Product-form conjunction, as everywhere in the
    // grammar; a lone side keeps its text verbatim.
    if (wired.length === 0) return own;
    if (own.length === 0) return wired;
    return `(${wired}) * (${own})`;
  };
  // Entity form 1: params.rule carries the rule verbatim.
  if (isRecord(params.rule)) {
    const rule = ruleFromEntity(params.rule, node.enabled);
    if (rule) {
      return wired.length > 0 ? { ...rule, condition: combine(rule.condition) } : rule;
    }
    issues.push({ nodeId: node.id, reason: 'invalid-rule-entity' });
    return null;
  }
  // Entity form 2: params itself is the rule.
  if (isRecord(params.action) && typeof params.condition === 'string') {
    const entity = { ...params, id: typeof params.id === 'string' ? params.id : sanitizeRuleId(stripNodePrefix(node.id)) };
    const rule = ruleFromEntity(entity, node.enabled);
    if (rule) {
      return wired.length > 0 ? { ...rule, condition: combine(rule.condition) } : rule;
    }
    issues.push({ nodeId: node.id, reason: 'invalid-rule-entity' });
    return null;
  }
  // Synthetic form (S1 expand/collapse): condition + actionKind.
  const actionKind = typeof params.actionKind === 'string' ? params.actionKind : 'force-gate';
  const action = actionFromKind(actionKind, params);
  if (!action) {
    issues.push({ nodeId: node.id, reason: 'unknown-action-kind' });
    return null;
  }
  const candidate = {
    id: typeof params.ruleId === 'string' ? params.ruleId : sanitizeRuleId(stripNodePrefix(node.id)),
    ...(typeof params.name === 'string' ? { name: params.name } : {}),
    enabled: node.enabled,
    target: isRecord(params.target) ? params.target : { type: 'all' },
    condition: combine(typeof params.condition === 'string' ? params.condition : ''),
    action,
  };
  const rule = validateLiveParticleRule(candidate);
  if (!rule) issues.push({ nodeId: node.id, reason: 'invalid-compiled-rule' });
  return rule;
}

function compileActionNode(
  graph: PipelineGraph,
  node: PipelineGraphNode,
  issues: PipelineCompileIssue[],
  staticValues?: ReadonlyMap<string, PipelineStaticValue>,
): LiveParticleRule | null {
  const params = node.params ?? {};
  const action = actionFromKind(node.kind, params, wiredGroupId(graph, node));
  if (!action) {
    issues.push({ nodeId: node.id, reason: 'action-not-compilable' });
    return null;
  }
  const candidate = {
    id: typeof params.ruleId === 'string' ? params.ruleId : sanitizeRuleId(node.id),
    ...(typeof params.name === 'string' ? { name: params.name } : {}),
    enabled: node.enabled,
    target: targetForAction(graph, node),
    condition: conditionForAction(graph, node, staticValues, issues),
    action,
  };
  const rule = validateLiveParticleRule(candidate);
  if (!rule) issues.push({ nodeId: node.id, reason: 'invalid-compiled-rule' });
  return rule;
}

function compileOpaqueNode(node: PipelineGraphNode, issues: PipelineCompileIssue[]): LiveParticleRule | null {
  const params = node.params ?? {};
  const raw = isRecord(params.rawRule) ? params.rawRule
    : isRecord(params.rule) ? params.rule : null;
  if (!raw) {
    issues.push({ nodeId: node.id, reason: 'opaque-without-payload' });
    return null;
  }
  const rule = ruleFromEntity(raw, node.enabled);
  if (!rule) issues.push({ nodeId: node.id, reason: 'invalid-opaque-payload' });
  return rule;
}

/**
 * U7-7 P-3: give every group-is node of an expanded graph
 * the condition text the separated storage can evaluate —
 * the group-read variable of the group it names (its wired
 * group-def, else params.groupId). synthesizePipelineCondition
 * then takes it through its ordinary params.expr path. A node
 * naming no group is left alone and is reported by the
 * synthesis, as in the shared form.
 */
function lowerGroupIsNodes(graph: PipelineGraph): PipelineGraph {
  if (!graph.nodes.some((node) => node.kind === 'group-is')) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind !== 'group-is' || typeof node.params?.expr === 'string') return node;
      const own = node.params?.groupId;
      const groupId = wiredGroupId(graph, node) ?? (typeof own === 'string' ? own : '');
      if (groupId.length === 0) return node;
      return { ...node, params: { ...node.params, expr: liveGroupReadVarName(groupId) } };
    }),
  };
}

/**
 * Compile the rule side of a graph into the live rule list,
 * in document order (= evaluation order). Nodes that cannot
 * compile are reported and their ids returned as opaque —
 * the caller keeps the graph nodes themselves, so nothing
 * is lost; this function never invents or drops silently.
 */
export function compilePipelineGraphToLiveRules(
  graph: PipelineGraph,
  options?: {
    attrNames?: readonly string[];
    namedLists?: readonly NamedListDef[];
    namedTrees?: readonly NamedTreeDef[];
    /** When true (e.g. WebGPU/WGSL unsupported state), skip
     *  sim-zone contributions while compiling the rest of the
     *  graph normally. */
    disableSimZones?: boolean;
    /** U7-7 P-3: the separated state / group storage stands
     *  (gpgpuRuleGroupSplitEnabled), so group-is compiles.
     *  Otherwise it stays 'condition-not-representable'. */
    groupSplit?: boolean;
  },
): PipelineRuleCompileResult {
  // Cluster grammar (WP10 D2): clusters are inlined
  // before anything is compiled, so the rules below are
  // the expansion's rules — a cluster graph and its
  // hand-expanded equivalent compile identically.
  graph = expandPipelineGraphClusters(graph);
  if (options?.groupSplit) graph = lowerGroupIsNodes(graph);
  const rules: LiveParticleRule[] = [];
  const opaqueNodeIds: string[] = [];
  const issues: PipelineCompileIssue[] = [];
  // B2 LIST-EVAL-WIRE: fold the static list / tree nodes
  // against the supplied documents. Problems surface as
  // compile issues (the graph no longer compiles as if
  // its lists did not exist), and the folded values feed
  // condition synthesis below.
  const listEval = evaluatePipelineLists(
    graph,
    options?.namedLists ?? [],
    options?.namedTrees ?? [],
  );
  for (const problem of listEval.problems) {
    issues.push({ nodeId: problem.nodeId, reason: problem.reason });
  }
  const ruleNodeIds: string[] = [];
  const immediateRuleIds: string[] = [];
  const seenIds = new Set<string>();
  const noteRule = (node: PipelineGraphNode, rule: LiveParticleRule) => {
    ruleNodeIds.push(node.id);
    if (pipelineNodeCrossImmediate(node)) immediateRuleIds.push(rule.id);
  };
  const push = (node: PipelineGraphNode, rule: LiveParticleRule | null) => {
    if (!rule) {
      opaqueNodeIds.push(node.id);
      return;
    }
    if (seenIds.has(rule.id)) {
      issues.push({ nodeId: node.id, reason: 'duplicate-rule-id' });
      opaqueNodeIds.push(node.id);
      return;
    }
    seenIds.add(rule.id);
    rules.push(rule);
    noteRule(node, rule);
  };

  for (const node of graph.nodes) {
    if (node.kind === 'rule-box') {
      push(node, compileRuleBox(node, issues, listEval.values, graph, node.id));
    } else if (node.kind === 'opaque') {
      // An opaque node's payload IS a rule: it compiles back
      // verbatim, and is not itself counted as opaque output.
      const rule = compileOpaqueNode(node, issues);
      if (rule && !seenIds.has(rule.id)) {
        seenIds.add(rule.id);
        rules.push(rule);
        noteRule(node, rule);
      } else {
        if (rule) issues.push({ nodeId: node.id, reason: 'duplicate-rule-id' });
        opaqueNodeIds.push(node.id);
      }
    } else if (PIPELINE_ACTION_NODE_KINDS.includes(node.kind)) {
      // An action node that is a rule-box child is compiled
      // through its box, not on its own.
      const claimed = graph.nodes.some(
        (n) => n.kind === 'rule-box' && (n.children ?? []).includes(node.id),
      );
      if (claimed) continue;
      // Likewise an action node produced by S1 expansion is
      // recognised by its :action suffix paired with :cond.
      if (node.id.endsWith(':action')
        && graph.nodes.some((n) => n.id === `${node.id.slice(0, -':action'.length)}:cond`)) {
        // It still compiles standalone (its box is gone once
        // expanded); fall through and compile it directly.
      }
      push(node, compileActionNode(graph, node, issues, listEval.values));
    } else if (node.kind === 'sim-zone' && node.enabled && !options?.disableSimZones) {
      // Simulation Zone (batch3 u8): compile any rule/action
      // nodes inside the zone's embedded graph so zone-scoped
      // rules run within the rule stage. Skipped completely
      // when disableSimZones is true (WGSL unsupported mode).
      const embedded = pipelineSimZoneEmbeddedGraph(node);
      if (embedded) {
        const expanded = expandPipelineGraphClusters(embedded);
        const inner = options?.groupSplit ? lowerGroupIsNodes(expanded) : expanded;
        const innerListEval = evaluatePipelineLists(
          inner,
          options?.namedLists ?? [],
          options?.namedTrees ?? [],
        );
        for (const innerNode of inner.nodes) {
          if (!innerNode.enabled) continue;
          const scopedNode: PipelineGraphNode = {
            ...innerNode,
            id: `${node.id}:${innerNode.id}`,
          };
          if (innerNode.kind === 'rule-box') {
            push(scopedNode, compileRuleBox(scopedNode, issues, innerListEval.values, inner, innerNode.id));
          } else if (PIPELINE_ACTION_NODE_KINDS.includes(innerNode.kind)) {
            const claimed = inner.nodes.some(
              (n) => n.kind === 'rule-box' && (n.children ?? []).includes(innerNode.id),
            );
            if (claimed) continue;
            const compiled = compileActionNode(inner, innerNode, issues, innerListEval.values);
            if (compiled) {
              const ruleId = typeof innerNode.params?.ruleId === 'string'
                ? compiled.id
                : sanitizeRuleId(`${node.id}:${innerNode.id}`);
              push(scopedNode, { ...compiled, id: ruleId });
            } else {
              push(scopedNode, null);
            }
          }
        }
      }
    }
  }
  // WP28 stage 3: group aggregates have a live supply now
  // (lib/pipelineAggregateSupply.ts) — the S5-era
  // 'group-aggregate-twin-only' report is gone. What the
  // compiler still owes the author is validation of the
  // bindings (a group must be wired or named, a mean-var
  // variable must resolve, the cap holds) and validation
  // of data-match nodes (lib/pipelineMatching.ts).
  const aggregateCollection = collectPipelineAggregateBindings(graph, options?.attrNames ?? []);
  for (const issue of aggregateCollection.issues) {
    issues.push({ nodeId: issue.nodeId, reason: issue.reason });
  }
  const matchCollection = collectPipelineMatchNodes(graph);
  for (const issue of matchCollection.issues) {
    issues.push({ nodeId: issue.nodeId, reason: issue.reason });
  }
  return {
    rules, opaqueNodeIds, issues, ruleNodeIds, immediateRuleIds,
    aggregateBindings: aggregateCollection.bindings,
    matchNodes: matchCollection.bindings,
    listEval,
  };
}

// ---------------------------------------------------------------------------
// U7-1 EVENT-SCOPE (S-4): state / transition diagnostics
// ---------------------------------------------------------------------------

export interface PipelineStateTransition {
  /** The graph node that produced the transition rule. */
  nodeId: string;
  ruleId: string;
  /** The state the transition sends its particles to. */
  destination: number;
}

export interface PipelineGraphStateAnalysis {
  /** States at least one compiled rule's condition binds
   *  (the events of the graph, in first-appearance order). */
  boundStates: number[];
  /** Every set-state transition the graph authors. */
  transitions: PipelineStateTransition[];
  /** Transitions whose destination no condition binds:
   *  the particles land in a state no event reads, so the
   *  transition is authored but dangling. Reason:
   *  'transition-destination-unbound', attributed to the
   *  producing node. */
  issues: PipelineCompileIssue[];
}

/**
 * The S-4 diagnostic view of a graph's event structure:
 * which states are bound as events, which transitions are
 * authored, and which transitions point at a state no
 * event binds. Pure and total — it reads the compiled
 * rule list (the same list the save path persists), so
 * what it reports is what execution will see. The author
 * surface shows the issues next to the save result; the
 * save itself is not blocked by them (a dangling
 * transition is a warning about meaning, not a form
 * error).
 */
export function analyzePipelineGraphStates(
  graph: PipelineGraph,
): PipelineGraphStateAnalysis {
  const { rules, ruleNodeIds } = compilePipelineGraphToLiveRules(graph);
  const boundStates: number[] = [];
  const transitions: PipelineStateTransition[] = [];
  rules.forEach((rule, index) => {
    if (rule.condition) {
      const compiled = compileExpression(rule.condition, liveRuleConditionVariables([], []));
      if (compiled.ok) {
        const scope = liveRuleStateScope(compiled.ast);
        if (scope) {
          for (const state of scope) {
            if (!boundStates.includes(state)) boundStates.push(state);
          }
        }
      }
    }
    if (rule.action.type === 'set-state') {
      transitions.push({
        nodeId: ruleNodeIds[index] ?? rule.id,
        ruleId: rule.id,
        destination: rule.action.state,
      });
    }
  });
  const issues: PipelineCompileIssue[] = [];
  for (const transition of transitions) {
    if (!boundStates.includes(transition.destination)) {
      issues.push({ nodeId: transition.nodeId, reason: 'transition-destination-unbound' });
    }
  }
  return { boundStates, transitions, issues };
}

// ---------------------------------------------------------------------------
// Live rules -> graph (the inverse; 分岐A round trip)
// ---------------------------------------------------------------------------

/**
 * Represent a live rule list as a pipeline graph: one
 * rule-box per rule carrying the rule verbatim (entity
 * form), chained by sequence edges in list order. A rule
 * whose action the box form cannot name (color — parsed
 * but unconsumed by the REP) becomes an opaque node
 * carrying the rule verbatim instead.
 */
export function liveRulesToPipelineGraph(rules: readonly LiveParticleRule[]): PipelineGraph {
  const nodes: PipelineGraphNode[] = [];
  const edges: PipelineGraph['edges'] = [];
  let previousId: string | null = null;
  rules.forEach((rule, index) => {
    const nodeId = `rule:${rule.id}`;
    const opaque = rule.action.type === 'color';
    const node: PipelineGraphNode = {
      id: nodeId,
      kind: opaque ? 'opaque' : 'rule-box',
      label: typeof rule.name === 'string' && rule.name.length > 0 ? rule.name : rule.id,
      enabled: rule.enabled,
      params: opaque ? { rawRule: { ...rule } } : { rule: { ...rule } },
    };
    nodes.push(node);
    if (previousId !== null) {
      edges.push({ id: `seq-${index}`, from: previousId, to: nodeId, kind: 'sequence' });
    }
    previousId = nodeId;
  });
  return { format: PIPELINE_GRAPH_FORMAT, nodes, edges };
}

// ---------------------------------------------------------------------------
// Force-order column <-> linear graph (分岐C)
// ---------------------------------------------------------------------------

/**
 * The force-order key a graph's force-chunk chain stands
 * for. Chunk nodes contribute in document order; unknown
 * chunk names are skipped (the order module's own
 * discipline drops them too) and missing chunks are
 * appended in default order by the normaliser, so the
 * result is always a full permutation — and '' when the
 * chain denotes the default order or there is no chain.
 */
export function pipelineGraphToForceOrderKey(graph: PipelineGraph): string {
  graph = expandPipelineGraphClusters(graph);
  const names: string[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== 'force-chunk' || !node.enabled) continue;
    const name = pipelineForceChunkName(node);
    if (name !== null && !names.includes(name)) names.push(name);
  }
  if (names.length === 0) return '';
  return serializeGpgpuForceOrder(names);
}

/** The linear force-chunk graph an order key stands for. */
export function forceOrderKeyToPipelineGraph(order?: string | readonly string[] | null): PipelineGraph {
  const names = normalizeGpgpuForceOrder(order ?? '');
  const nodes: PipelineGraphNode[] = names.map((name) => ({
    id: `chunk:${name}`,
    kind: 'force-chunk',
    label: name,
    enabled: true,
    params: { chunk: name },
  }));
  const edges: PipelineGraph['edges'] = [];
  for (let i = 1; i < nodes.length; i++) {
    edges.push({ id: `seq-${i}`, from: nodes[i - 1].id, to: nodes[i].id, kind: 'sequence' });
  }
  return { format: PIPELINE_GRAPH_FORMAT, nodes, edges };
}

// ---------------------------------------------------------------------------
// Expression output slot assignment (the supply channel)
// ---------------------------------------------------------------------------

/** Mirror of ATTR_EXPR_RESERVED_NAMES in lib/gpgpuAttributes.ts. */
export const PIPELINE_SLOT_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'x', 't', 'pi', 'tau', 'e',
  'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'exp', 'log', 'floor', 'ceil', 'round', 'sign',
  'fract', 'mod', 'min', 'max', 'clamp', 'lerp', 'smoothstep',
  'p',
  ...ATTR_SIM_VAR_NAMES,
  DENSITY_VAR_NAME,
]);

const SLOT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;
/** The dyn channel writes slots 0..3 (ATTR_SLOT_COUNT). */
export const PIPELINE_SLOT_WRITABLE_SLOTS = 4;

export interface PipelineSlotAssignment {
  nodeId: string;
  name: string;
  slot: number;
  /** 'existing' = the name already named this slot. */
  source: 'existing' | 'assigned';
  expr: string;
}

export interface PipelineSlotRejection {
  nodeId: string;
  name: string;
  reason: 'invalid-name' | 'reserved-name' | 'ext-slot-read-only' | 'duplicate-output-name' | 'no-free-slot';
}

export interface PipelineSlotAssignmentResult {
  assignments: PipelineSlotAssignment[];
  rejections: PipelineSlotRejection[];
  /** Proposed slot names (first set) after assignment. */
  names: string[];
  names2: string[];
  /** Per-slot dyn expressions for slots 0..3 ('' = none). */
  dynExprs: string[];
}

function requestedOutputName(node: PipelineGraphNode): string | null {
  const params = node.params ?? {};
  const raw = typeof params.outputSlot === 'string' ? params.outputSlot
    : typeof params.slotName === 'string' ? params.slotName : null;
  return raw === null ? null : raw.trim();
}

/**
 * Assign output slots to the graph's expression /
 * channel-write nodes that request one, under the
 * discipline in this module's header. Pure: the existing
 * attribute names are inputs, the proposed names and dyn
 * expressions are outputs for a later slice to apply.
 */
export function assignPipelineExpressionSlots(
  graph: PipelineGraph,
  namesInput?: readonly string[] | unknown,
  names2Input?: readonly string[] | unknown,
): PipelineSlotAssignmentResult {
  graph = expandPipelineGraphClusters(graph);
  const names = normalizeAttrNames(namesInput ?? undefined);
  const names2 = normalizeAttrNames2(names2Input ?? undefined);
  const assignments: PipelineSlotAssignment[] = [];
  const rejections: PipelineSlotRejection[] = [];
  const claimed = new Map<string, number>(); // lower name -> slot
  const usedSlots = new Set<number>();
  const dynExprs: string[] = ['', '', '', ''];
  const proposedNames = [...names];

  for (const node of graph.nodes) {
    if (!node.enabled) continue;
    if (node.kind !== 'expression' && node.kind !== 'channel-write') continue;
    const name = requestedOutputName(node);
    if (name === null || name.length === 0) continue;
    const lower = name.toLowerCase();
    const expr = typeof node.params?.expr === 'string' ? node.params.expr : '';

    if (!SLOT_NAME_RE.test(name)) {
      rejections.push({ nodeId: node.id, name, reason: 'invalid-name' });
      continue;
    }
    if (PIPELINE_SLOT_RESERVED_NAMES.has(lower)) {
      rejections.push({ nodeId: node.id, name, reason: 'reserved-name' });
      continue;
    }
    if (claimed.has(lower)) {
      rejections.push({ nodeId: node.id, name, reason: 'duplicate-output-name' });
      continue;
    }
    const existing = resolveAttrNameSlot(name, names, names2);
    if (existing >= PIPELINE_SLOT_WRITABLE_SLOTS) {
      rejections.push({ nodeId: node.id, name, reason: 'ext-slot-read-only' });
      continue;
    }
    if (existing >= 0) {
      claimed.set(lower, existing);
      usedSlots.add(existing);
      assignments.push({ nodeId: node.id, name, slot: existing, source: 'existing', expr });
      if (dynExprs[existing] === '') dynExprs[existing] = expr;
      continue;
    }
    let slot = -1;
    for (let s = 0; s < PIPELINE_SLOT_WRITABLE_SLOTS; s++) {
      if (!usedSlots.has(s)) { slot = s; break; }
    }
    if (slot < 0) {
      rejections.push({ nodeId: node.id, name, reason: 'no-free-slot' });
      continue;
    }
    claimed.set(lower, slot);
    usedSlots.add(slot);
    proposedNames[slot] = name;
    dynExprs[slot] = expr;
    assignments.push({ nodeId: node.id, name, slot, source: 'assigned', expr });
  }

  return { assignments, rejections, names: proposedNames, names2, dynExprs };
}

// ---------------------------------------------------------------------------
// Whole-graph compile
// ---------------------------------------------------------------------------

export interface PipelineGraphCompileResult extends PipelineRuleCompileResult {
  /** The gpgpuForceOrder key form ('' = default / unset). */
  forceOrderKey: string;
  slots: PipelineSlotAssignmentResult;
  /** Simulation Zone compilation result (batch3 u8). */
  simZones: PipelineSimZoneCompileResult;
  /** Sim composition collection (U7-2 stage 3, V10): the
   *  sim blocks the graph declares, collected by
   *  lib/pipelineSimComposition.ts. */
  simComposition: PipelineSimCompositionResult;
}

export function compilePipelineGraph(
  graph: PipelineGraph,
  options?: {
    attrNames?: readonly string[] | unknown;
    attrNames2?: readonly string[] | unknown;
    attrExprs?: readonly string[] | unknown;
    namedLists?: readonly NamedListDef[];
    namedTrees?: readonly NamedTreeDef[];
    disableSimZones?: boolean;
    groupSplit?: boolean;
  },
): PipelineGraphCompileResult {
  const validated = validatePipelineGraph(graph);
  const valid = validated.ok ? validated.graph : graph;
  const rulesResult = compilePipelineGraphToLiveRules(valid, {
    attrNames: Array.isArray(options?.attrNames) ? options.attrNames as readonly string[] : [],
    namedLists: options?.namedLists,
    namedTrees: options?.namedTrees,
    disableSimZones: options?.disableSimZones,
    groupSplit: options?.groupSplit,
  });
  const slots = assignPipelineExpressionSlots(valid, options?.attrNames, options?.attrNames2);
  const reservedSlots = new Set<number>(slots.assignments.map((a) => a.slot));
  const reservedNames = new Set<string>(slots.assignments.map((a) => a.name.toLowerCase()));
  const simZones: PipelineSimZoneCompileResult = options?.disableSimZones
    ? {
      hasSimZone: graphHasSimZone(valid),
      hasFeedback: false,
      zones: [],
      channels: [],
      issues: [],
      names: [...slots.names],
      names2: [...slots.names2],
      simZoneOnlyExprs: ['', '', '', ''],
      mergedExprs: ['', '', '', ''],
    }
    : compilePipelineSimZones(valid, {
      attrNames: slots.names,
      attrNames2: slots.names2,
      attrExprs: options?.attrExprs,
      reservedSlots,
      reservedNames,
    });
  for (const issue of simZones.issues) {
    rulesResult.issues.push({ nodeId: issue.nodeId, reason: issue.reason });
  }
  const simComposition = collectPipelineSimComposition(valid);
  for (const issue of simComposition.issues) {
    rulesResult.issues.push({ nodeId: issue.nodeId, reason: issue.reason });
  }
  return {
    ...rulesResult,
    forceOrderKey: pipelineGraphToForceOrderKey(valid),
    slots,
    simZones,
    simComposition,
  };
}

export { isDefaultGpgpuForceOrder };
