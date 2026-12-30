/**
 * Pipeline cross-group finish + WebGPU reasoned disabling
 * (limit plan stage 5, slice S5).
 *
 * Decisions: STAGE5_DECISIONS.md.
 *   - 分岐E: cross-group influence defaults to the REP's
 *     snapshot semantics (a set-group / set-state transition
 *     is visible to other rules from the NEXT evaluation).
 *     A rule may individually designate same-evaluation
 *     timing (params.crossImmediate / params.timing
 *     'immediate'), realised as a 2-phase evaluation whose
 *     cost only designated configurations pay.
 *   - 分岐F: a configuration always SAVES; on the WebGPU
 *     route the parts that cannot run are disabled WITH
 *     reasons, never dropped silently.
 *
 * What the real code actually supplies (verified in this
 * slice — the prep inventory's §6.2 left this open):
 *
 * GROUP AGGREGATES. At S5 time the REP condition supply
 * was per-particle only and group aggregates existed only
 * here, on the CPU twin. WP28 stage 3 (2026-12-01) added
 * the live supply: lib/pipelineAggregateSupply.ts computes
 * the same aggregates over the pristine bake and exposes
 * them to conditions as agg_<nodeId> variables (plus the
 * centroid components aggx_/aggy_/aggz_<nodeId>), and the
 * twin takes positions as an input so `centroid` computes
 * here too (computePipelineGroupCentroid). The
 * availability table below records the current state.
 *
 * SAME-EVALUATION TIMING. The REP fragment itself (GLSL
 * and WGSL twins alike) is snapshot-only: every condition
 * reads the state carried in, transitions apply to the
 * returned state. A faithful same-evaluation form needs a
 * 2-phase evaluation (phase 1 evaluates the whole rule set
 * from the snapshot, phase 2 re-evaluates it reading phase
 * 1's state — the REP ping-pong run twice inside one step).
 * That 2-phase form is implemented on the CPU twin
 * (evaluatePipelineCrossStep), the designation is held
 * end-to-end (graph params -> compiler immediateRuleIds ->
 * persist, via the graph key), and — since the S5
 * follow-up — it is wired into the WebGL GPU REP: the
 * scene resolves the designation with resolveRepTwoPhase
 * below and, while a designated rule is live, runs
 * components/gpgpuRuleEvalPass.ts twice per evaluation
 * (the fracture readback reads the second run's target;
 * the predation hold pass still accumulates once per
 * evaluation). The WebGPU route is NOT 2-phased: the WGSL
 * REP stays snapshot-only there and the designation
 * surfaces as the note 'cross-immediate-snapshot-fallback'
 * (preserved, not disabled — see the coverage analysis
 * below). The diagnostic below proves the twin-level
 * contrast the gate's E4-b premise check needs.
 *
 * WEBGPU. Contrary to the prep inventory's older note, the
 * WebGPU route HAS a WGSL REP twin and a coverage predicate
 * (liveRulesWgslCoverable). The route falls back to WebGL
 * for the WHOLE rule set when any live rule is uncoverable;
 * analyzePipelineWebGpuCoverage attributes that verdict
 * back to individual graph nodes with structured reasons,
 * mirroring the predicate's own checks one by one so the
 * two can never drift apart silently (the test pins their
 * agreement). Note the value-type correction this implies:
 * StateId and Mask DO have a WGSL home (the WGSL REP writes
 * .g state and .r mask exactly like the fragment); Display
 * values are produced (.a) but their consumer reads the
 * WebGL REP texture, so display ACTIONS block the route.
 */

import {
  compilePipelineGraphToLiveRules,
  pipelineNodeCrossImmediate,
} from './pipelineCompiler';
import {
  expandPipelineGraphClusters,
  parsePipelineGraph,
} from './pipelineGraph';
import type { PipelineGraph, PipelineValueType } from './pipelineGraph';
import { SIM_ZONE_WGSL_UNSUPPORTED_CODE } from './pipelineSimZone';
import {
  classifyLiveRules,
  evaluateLiveRuleStep,
  liveRuleConditionVariables,
  liveRuleWgslRepresentable,
  liveRulesWgslCoverable,
  type LiveParticleRule,
  type LiveRuleClassification,
  type LiveRuleParticleInput,
} from './gpgpuParticleRulesLive';
import { evaluateGpgpuGroup, type GpgpuGroupDef } from './gpgpuGroups';
import { astReferencesVariable } from './expression';
import { DENSITY_VAR_NAME } from './gpgpuDensity';

// ---------------------------------------------------------------------------
// Group aggregates (twin-level only — see the header)
// ---------------------------------------------------------------------------

export type PipelineGroupAggregateKind =
  | 'count' | 'fraction' | 'mean-slot' | 'max-slot' | 'mean-var' | 'max-var' | 'centroid';

export interface PipelineGroupAggregateAvailability {
  status: 'live' | 'twin' | 'unavailable';
  reason: string;
}

export const PIPELINE_GROUP_AGGREGATE_AVAILABILITY:
Readonly<Record<PipelineGroupAggregateKind, PipelineGroupAggregateAvailability>> = {
  count: {
    status: 'live',
    reason: 'Membership sum over evaluateGpgpuGroup, supplied live by lib/pipelineAggregateSupply.ts (computed over the pristine bake, the same input as the twin).',
  },
  fraction: {
    status: 'live',
    reason: 'count / particle count, supplied live by lib/pipelineAggregateSupply.ts.',
  },
  'mean-slot': {
    status: 'live',
    reason: 'Mean of a bake slot over the members, supplied live by lib/pipelineAggregateSupply.ts.',
  },
  'max-slot': {
    status: 'live',
    reason: 'Max of a bake slot over the members, supplied live by lib/pipelineAggregateSupply.ts.',
  },
  'mean-var': {
    status: 'live',
    reason: 'Mean of a per-particle variable over the members; on the twin the caller supplies the rows, in a graph binding the variable names a primary bake slot (lib/pipelineAggregateSupply.ts).',
  },
  'max-var': {
    status: 'live',
    reason: 'Max of a per-particle variable over the members; graph bindings resolve the variable to a primary bake slot (lib/pipelineAggregateSupply.ts).',
  },
  centroid: {
    status: 'live',
    reason: 'Mean of member positions: the twin takes positions as an input (computePipelineGroupCentroid); live, positions arrive by throttled readback (lib/pipelineAggregateSupply.ts).',
  },
};

export type PipelineGroupAggregateSpec =
  | { kind: 'count' | 'fraction' | 'centroid' }
  | { kind: 'mean-slot' | 'max-slot'; slot: number }
  | { kind: 'mean-var' | 'max-var'; values: readonly number[] };

/**
 * Compute one aggregate of one group over the attribute
 * bake, on the CPU twin. Returns null when the group cannot
 * be evaluated, the aggregate kind is unavailable
 * (centroid), or a mean is taken over zero members. A count
 * over zero members is 0, not null.
 */
export function computePipelineGroupAggregate(
  defs: readonly GpgpuGroupDef[],
  groupId: string,
  attrData: Float32Array,
  count: number,
  spec: PipelineGroupAggregateSpec,
): number | null {
  if (PIPELINE_GROUP_AGGREGATE_AVAILABILITY[spec.kind].status === 'unavailable') return null;
  if (spec.kind === 'centroid') return null;
  const membership = evaluateGpgpuGroup(defs, groupId, attrData, count);
  if (!membership) return null;
  let members = 0;
  let sum = 0;
  let max = -Infinity;
  for (let i = 0; i < count; i += 1) {
    if (membership[i] !== 1) continue;
    members += 1;
    if (spec.kind === 'mean-slot' || spec.kind === 'max-slot') {
      const v = attrData[i * 4 + spec.slot] ?? 0;
      sum += v;
      if (v > max) max = v;
    } else if (spec.kind === 'mean-var' || spec.kind === 'max-var') {
      const v = spec.values[i] ?? 0;
      sum += v;
      if (v > max) max = v;
    }
  }
  switch (spec.kind) {
    case 'count': return members;
    case 'fraction': return count > 0 ? members / count : null;
    case 'mean-slot':
    case 'mean-var': return members > 0 ? sum / members : null;
    case 'max-slot':
    case 'max-var': return members > 0 ? max : null;
    default: return null;
  }
}

/**
 * The centroid of one group: the mean of its members'
 * positions (xyz triples, count * 3). Returns null when
 * the group cannot be evaluated or has no members. This
 * is the position input the placement sheet adds to the
 * twin (WP28 stage 3c); live, the same computation runs
 * over readback positions in lib/pipelineAggregateSupply.ts.
 */
export function computePipelineGroupCentroid(
  defs: readonly GpgpuGroupDef[],
  groupId: string,
  attrData: Float32Array,
  positions: Float32Array,
  count: number,
): [number, number, number] | null {
  const membership = evaluateGpgpuGroup(defs, groupId, attrData, count);
  if (!membership) return null;
  let members = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < count; i += 1) {
    if (membership[i] !== 1) continue;
    members += 1;
    sx += positions[i * 3] ?? 0;
    sy += positions[i * 3 + 1] ?? 0;
    sz += positions[i * 3 + 2] ?? 0;
  }
  if (members === 0) return null;
  return [sx / members, sy / members, sz / members];
}

// ---------------------------------------------------------------------------
// Same-evaluation timing (分岐E): the 2-phase CPU twin
// ---------------------------------------------------------------------------

export interface PipelineCrossStepResult {
  enteredAt: number;
  stateage: number;
  /** The step's result (phase 2's when two phases ran). */
  mask: number;
  state: number;
  /** U7-1 EVENT-SCOPE (S-5): the step's group value, on
   *  its own channel. */
  group: number;
  matched: string[];
  display: number;
  /** 1 = snapshot only, 2 = same-evaluation designation honoured. */
  phases: 1 | 2;
  /** Phase 1's state, when two phases ran (else null). */
  phase1State: number | null;
}

/**
 * Evaluate one live step with the same-evaluation
 * designation honoured: when at least one LIVE rule id is
 * designated (immediateRuleIds, from the compiler), the
 * whole set is evaluated twice — phase 2 reads phase 1's
 * returned state and carries phase 1's mask as its previous
 * mask (the true-kill latch continuity) — and phase 2's
 * result is the step's result. With no designation this is
 * exactly evaluateLiveRuleStep, one phase, unchanged.
 */
export function evaluatePipelineCrossStep(
  classified: readonly LiveRuleClassification[],
  input: LiveRuleParticleInput,
  groupDefs: readonly GpgpuGroupDef[] = [],
  immediateRuleIds: readonly string[] = [],
): PipelineCrossStepResult {
  const phase1 = evaluateLiveRuleStep(classified, input, groupDefs);
  const liveIds = new Set(
    classified.filter((e) => e.route === 'live').map((e) => e.rule.id),
  );
  const designated = immediateRuleIds.some((id) => liveIds.has(id));
  if (!designated) {
    return { ...phase1, phases: 1, phase1State: null };
  }
  const phase2Input: LiveRuleParticleInput = {
    ...input,
    vars: { ...input.vars, state: phase1.state, wasrespawned: 0 },
    prevEnteredAt: phase1.enteredAt,
    prevMask: phase1.mask,
    // U7-1 EVENT-SCOPE (S-5): the group channel is carried
    // into phase 2 on its own storage, exactly like the
    // state — a phase-1 group change is visible to phase 2
    // as a group, never as a state.
    prevGroup: phase1.group,
  };
  const phase2 = evaluateLiveRuleStep(classified, phase2Input, groupDefs);
  return { ...phase2, phases: 2, phase1State: phase1.state };
}

export interface PipelineCrossDiagnosticStep {
  state: number;
  /** U7-1 EVENT-SCOPE (S-5): the step's group value, on
   *  its own channel (a group transition is recorded
   *  here, not in `state`). */
  group: number;
  matched: string[];
  phases: 1 | 2;
}

export interface PipelineCrossDiagnostic {
  /** First step index at which the observer rule matched,
   *  or null when it never did within the run. This is the
   *  quantity the gate's E4-b premise check reads: 1 for
   *  the default (snapshot) form — the transition is
   *  observed one evaluation late — and 0 for the
   *  same-evaluation form. */
  firstObserverStep: number | null;
  steps: PipelineCrossDiagnosticStep[];
}

/**
 * Run a fixed input through repeated evaluations, feeding
 * each step's returned state (and mask, for the latch) into
 * the next, and record when the observer rule first
 * matches. The same classified set and inputs are used for
 * both timings; the only difference is immediateRuleIds.
 */
export function runPipelineCrossDiagnostic(
  classified: readonly LiveRuleClassification[],
  input: LiveRuleParticleInput,
  groupDefs: readonly GpgpuGroupDef[],
  observerRuleId: string,
  immediateRuleIds: readonly string[] = [],
  stepCount = 3,
): PipelineCrossDiagnostic {
  const steps: PipelineCrossDiagnosticStep[] = [];
  let state = typeof input.vars.state === 'number' && Number.isFinite(input.vars.state)
    ? input.vars.state : 0;
  // S-5: the group is carried across steps on its own
  // channel (input.prevGroup), never folded into `state`.
  let group = typeof input.prevGroup === 'number' && Number.isFinite(input.prevGroup)
    ? input.prevGroup : 0;
  let prevEnteredAt = input.prevEnteredAt;
  let prevMask: number | undefined = input.prevMask;
  let firstObserverStep: number | null = null;
  for (let i = 0; i < stepCount; i += 1) {
    const stepInput: LiveRuleParticleInput = {
      ...input,
      vars: { ...input.vars, state, wasrespawned: i === 0 ? input.vars.wasrespawned ?? 0 : 0 },
      prevEnteredAt,
      prevGroup: group,
      ...(prevMask !== undefined ? { prevMask } : {}),
    };
    const result = evaluatePipelineCrossStep(classified, stepInput, groupDefs, immediateRuleIds);
    steps.push({ state: result.state, group: result.group, matched: result.matched, phases: result.phases });
    if (firstObserverStep === null && result.matched.includes(observerRuleId)) {
      firstObserverStep = i;
    }
    state = result.state;
    group = result.group;
    prevEnteredAt = result.enteredAt;
    prevMask = result.mask;
  }
  return { firstObserverStep, steps };
}

// ---------------------------------------------------------------------------
// Same-evaluation timing on the WebGL GPU REP: designation resolution
// ---------------------------------------------------------------------------

export interface RepTwoPhaseResolution {
  /** True when at least one designated rule classifies
   *  live in the effective rule list: the WebGL REP then
   *  runs twice per evaluation (the 2-phase form), and
   *  only designated configurations pay that cost (分岐E). */
  twoPhase: boolean;
  /** The designated rule ids the stored graph carries
   *  (the compiler's surface). Empty without a graph: the
   *  row-list form cannot carry the designation. */
  immediateRuleIds: string[];
  /** The designated ids that classify live in the
   *  effective (predation-merged) rule list — exactly the
   *  intersection evaluatePipelineCrossStep's phase
   *  decision makes, over the same classification. */
  liveImmediateRuleIds: string[];
}

/**
 * Resolve whether the WebGL REP must run its 2-phase form
 * for a configuration: parse the stored graph text
 * (config.gpgpuPipelineGraph), take the compiler's
 * immediateRuleIds, and intersect them with the ids that
 * classify LIVE in the effective rule list the REP is
 * actually built from (the predation-merged list). An
 * empty / absent / unparseable graph designates nothing,
 * and a designation on a rule that is not live (baked,
 * never, disabled, or absent from the effective list)
 * does not stand the second phase up — the same verdict
 * the CPU twin reaches in evaluatePipelineCrossStep. Pure:
 * the graph is only read, never modified.
 */
export function resolveRepTwoPhase(
  graphText: string | null | undefined,
  rules: readonly LiveParticleRule[],
  options: {
    names: readonly string[];
    names2: readonly string[];
    groupDefs?: readonly GpgpuGroupDef[];
    densityAvailable?: boolean;
    groupSplit?: boolean;
  },
): RepTwoPhaseResolution {
  const none: RepTwoPhaseResolution = {
    twoPhase: false, immediateRuleIds: [], liveImmediateRuleIds: [],
  };
  if (typeof graphText !== 'string' || graphText.length === 0) return none;
  const graph = parsePipelineGraph(graphText);
  if (!graph) return none;
  const { immediateRuleIds } = compilePipelineGraphToLiveRules(graph, { groupSplit: options.groupSplit });
  if (immediateRuleIds.length === 0) return none;
  const classified = classifyLiveRules(rules, {
    names: options.names,
    names2: options.names2,
    groupDefs: options.groupDefs ?? [],
    densityAvailable: options.densityAvailable,
    groupSplit: options.groupSplit,
  });
  const liveIds = new Set(
    classified.filter((e) => e.route === 'live').map((e) => e.rule.id),
  );
  const liveImmediateRuleIds = immediateRuleIds.filter((id) => liveIds.has(id));
  return {
    twoPhase: liveImmediateRuleIds.length > 0,
    immediateRuleIds: [...immediateRuleIds],
    liveImmediateRuleIds,
  };
}

// ---------------------------------------------------------------------------
// WebGPU reasoned disabling (分岐F)
// ---------------------------------------------------------------------------

export type PipelineWebGpuReasonSeverity = 'disable' | 'note';

export interface PipelineWebGpuReason {
  code: string;
  severity: PipelineWebGpuReasonSeverity;
  message: string;
}

export interface PipelineWebGpuNodeStatus {
  nodeId: string;
  kind: string;
  /** The compiled live rule id, when the node produced one. */
  ruleId: string | null;
  /** True when this node's contribution cannot run on the
   *  WebGPU route (the route falls back to WebGL). */
  disabled: boolean;
  reasons: PipelineWebGpuReason[];
}

export interface PipelineWebGpuCoverage {
  /** True when every part runs on the WebGPU route —
   *  pinned to liveRulesWgslCoverable over the compiled
   *  rules, so the analysis and the route predicate agree. */
  coverable: boolean;
  nodes: PipelineWebGpuNodeStatus[];
}

/** Value-type capability on the WebGPU route, from the
 *  WGSL REP twin's real supply (see the header note). */
export const PIPELINE_WEBGPU_TYPE_CAPABILITY:
Readonly<Record<PipelineValueType, { supported: boolean; reason: string }>> = {
  Scalar: { supported: true, reason: 'Attribute slots 0..3 and the sim variables are mirrored.' },
  Vec3: { supported: true, reason: 'Frame-start position / velocity storage buffers.' },
  Bool: { supported: true, reason: 'Condition bits (.b) are written by the WGSL REP.' },
  StateId: { supported: true, reason: 'State (.g) is written by the WGSL REP, as in the fragment.' },
  Mask: { supported: true, reason: 'The aggregate mask (.r) is written by the WGSL REP.' },
  Group: { supported: true, reason: 'Predicate-source group targets only; snapshot / composite targets fall back to baked on both routes.' },
  Display: { supported: false, reason: 'Display values are produced (.a) but their consumer reads the WebGL REP texture.' },
  List: { supported: false, reason: 'Lists are static authoring-time values (WP28 stage 1); they are expanded at compile time and never supplied to a live route.' },
  Shape: { supported: false, reason: 'Shape values are authoring-time recipes (geometry region stage 1); the evaluator materialises point sets on the CPU and they are never supplied to a live route.' },
  Tree: { supported: false, reason: 'Trees are static authoring-time values (DATA-TREE); they are folded at compile time like lists and never supplied to a live route.' },
};

/** Condition variables with no WGSL home (the resolver in
 *  liveConditionWgsl returns null for each). */
const WGSL_HOMELESS_VARS: readonly string[] = [
  DENSITY_VAR_NAME, 'hit', 'hits', 'prey', 'pred', 'predhold', 'predage',
];

export interface PipelineWebGpuOptions {
  names?: readonly string[] | unknown;
  names2?: readonly string[] | unknown;
  groupDefs?: readonly GpgpuGroupDef[];
  attrDynamicActive?: boolean;
  /** U7-7 P-3: the separated state / group storage stands. */
  groupSplit?: boolean;
}

/**
 * Attribute the WebGPU route's coverage verdict to the
 * graph's nodes, with structured reasons. The graph itself
 * is never modified and always remains saveable (分岐F):
 * this is a pure analysis over the compiled rules, the
 * classification and the WGSL representability checks —
 * the same checks liveRulesWgslCoverable performs, kept in
 * lockstep by the S5 test.
 */
export function analyzePipelineWebGpuCoverage(
  graph: PipelineGraph,
  options: PipelineWebGpuOptions = {},
): PipelineWebGpuCoverage {
  const names = (options.names ?? []) as readonly string[];
  const names2 = (options.names2 ?? []) as readonly string[];
  const groupDefs = options.groupDefs ?? [];
  const compiled = compilePipelineGraphToLiveRules(graph, { groupSplit: options.groupSplit });
  const classified = classifyLiveRules(compiled.rules, {
    names, names2, groupDefs, densityAvailable: true, groupSplit: options.groupSplit,
  });
  const byRuleId = new Map(classified.map((e) => [e.rule.id, e]));
  const slotVars = liveRuleConditionVariables(names, names2)
    .filter((name) => !['g', 'vel', 'age', 'rad', 'state', 'stateage', 'wasrespawned', 'sdf', 'hit', 'hits', DENSITY_VAR_NAME].includes(name));

  const nodes: PipelineWebGpuNodeStatus[] = [];
  compiled.rules.forEach((rule, i) => {
    const nodeId = compiled.ruleNodeIds[i] ?? '';
    const node = graph.nodes.find((n) => n.id === nodeId);
    const reasons: PipelineWebGpuReason[] = [];
    const entry = byRuleId.get(rule.id);
    if (!entry || entry.route === 'never') {
      reasons.push({
        code: 'never-matches-either-route', severity: 'note',
        message: 'The condition does not compile; the rule is inert on both routes and blocks neither.',
      });
    } else if (entry.route === 'baked-fallback') {
      reasons.push({
        code: 'route-baked-fallback', severity: 'disable',
        message: `Classified baked-fallback (${entry.reason}); the WGSL REP has no counterpart for the baked approximation.`,
      });
    } else {
      if (entry.conditionAst) {
        if (!liveRuleWgslRepresentable(entry, names, names2)) {
          const homeless = WGSL_HOMELESS_VARS.filter((v) => astReferencesVariable(entry.conditionAst!, v));
          const extSlots = [4, 5, 6, 7].filter((s) => astReferencesVariable(entry.conditionAst!, `slot${s}`));
          const parts = [
            ...homeless,
            ...extSlots.map((s) => `slot${s}`),
          ];
          reasons.push({
            code: 'condition-variable-no-wgsl-home', severity: 'disable',
            message: `The condition reads ${parts.length > 0 ? parts.join(' / ') : 'a variable'} with no WGSL home (density / contact / predation supplies and slots 4..7 exist on the WebGL route only).`,
          });
        }
        if (options.attrDynamicActive) {
          const read = slotVars.filter((v) => astReferencesVariable(entry.conditionAst!, v));
          if (read.length > 0) {
            reasons.push({
              code: 'attr-dynamic-slot-read', severity: 'disable',
              message: `While an attribute dynamic stage is active the WGSL REP reads the mirrored bake, so the slot-reading condition (${read.join(' / ')}) would diverge.`,
            });
          }
        }
      }
      if (rule.action.type === 'spawn' || rule.action.type === 'display') {
        reasons.push({
          code: 'action-consumer-off-route', severity: 'disable',
          message: rule.action.type === 'spawn'
            ? 'The spawn consumer (the Aux pool) is WebGL-only.'
            : 'The display consumer reads the WebGL REP texture.',
        });
      }
    }
    if (compiled.immediateRuleIds.includes(rule.id)) {
      reasons.push({
        code: 'cross-immediate-snapshot-fallback', severity: 'note',
        message: 'Same-evaluation timing is designated; the WGSL REP is snapshot-only, so on this route the rule evaluates with the default 1-step delay (the designation itself is preserved).',
      });
    }
    nodes.push({
      nodeId,
      kind: node?.kind ?? '',
      ruleId: rule.id,
      disabled: reasons.some((r) => r.severity === 'disable'),
      reasons,
    });
  });

  // Graph nodes that produced no rule can still carry a
  // route-relevant gap. A wired group-aggregate is no
  // longer one of them: since WP28 stage 3 it has a live
  // supply on the WebGL route (lib/pipelineAggregateSupply.ts)
  // and the same values on the twin, so nothing is reported
  // here. (Before stage 3 this loop surfaced the compiler's
  // 'group-aggregate-twin-only' issue as a disable.)

  // Simulation Zone (batch3 u8): WGSL does not implement
  // sim-zone state semantics. Flag every enabled sim-zone
  // node explicitly with the backend name so the existing
  // WebGPU notice surface shows it; the graph stays saveable
  // and non-zone rules keep running normally.
  const expandedForZones = expandPipelineGraphClusters(graph);
  let hasSimZone = false;
  for (const zNode of expandedForZones.nodes) {
    if (!zNode.enabled || zNode.kind !== 'sim-zone') continue;
    hasSimZone = true;
    nodes.push({
      nodeId: zNode.id,
      kind: zNode.kind,
      ruleId: null,
      disabled: true,
      reasons: [{
        code: SIM_ZONE_WGSL_UNSUPPORTED_CODE,
        severity: 'disable',
        message: 'Simulation Zone (sim-zone) is not supported on WebGPU (webgpu-compute / WGSL); its state contribution is skipped while the rest of the graph runs normally.',
      }],
    });
  }

  const coverable = !hasSimZone && liveRulesWgslCoverable(compiled.rules, {
    names, names2, groupDefs, densityAvailable: true,
    attrDynamicActive: options.attrDynamicActive,
    groupSplit: options.groupSplit,
  });
  return { coverable, nodes };
}

export { pipelineNodeCrossImmediate };
