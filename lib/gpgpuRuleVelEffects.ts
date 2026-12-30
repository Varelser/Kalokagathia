/**
 * Rule velocity-effects supply — the single resolution
 * point for "the velocity-effects pass stands" (action
 * vocabulary expansion, GPU consumption stage enablement).
 *
 * The pass (components/gpgpuRuleVelEffectsPass.ts) exists
 * exactly while the generated fragments for ALL THREE
 * output parts are non-null — at least one effective live
 * rule classifies live with a velocity-effects action
 * (vel-scale / vel-cap / vel-align / pose / rand) — AND
 * the R4 downgrade
 * below does not apply. Every consumer resolves through
 * here so they can never disagree: the velocity variant
 * builder (components/useGpgpuSimulationAssets.ts
 * velocityVariantOptions), the scene's pass lifecycle and
 * the passes' uniform supply (the slope-derivation
 * collider binding in components/gpgpuSimulationPasses.ts).
 *
 * Sampler accounting (ETC-SAMPLER, recorded in
 * kalokagathia-pro/GS07_TEXTURE_UNITS_FIX_RECORD.md §3):
 * the velocity fragment's resident budget is the 16-unit
 * floor. The fx variant spends ONE sampler (the two
 * logical effect textures ride one carrier — R1) and gives
 * two back: the spawn-order unit (R2 stage 1, shared with
 * the live variant, which always stands alongside — an fx
 * rule is a live rule, so the live variant's own give-back
 * is already spent) and the slope unit (R2 stage 2, the
 * slope force deriving from the collider bake). Standing
 * combinations therefore stay at the floor — EXCEPT with
 * the flow variant on top: live + flow + fx would measure
 * 17 even after both give-backs (the flow × live pair is
 * the same open combination GS-07 recorded). R4 (the
 * strategy's fallback, the Grains full-scan 案D precedent):
 * while the flow force stands on a GPU at the 16-unit
 * floor, the fx variant is dropped — the shipped flow
 * force keeps its behaviour, and the fx rules' GPU
 * consumption simply does not stand (their twin / bake
 * consumption is unaffected). On a GPU reporting more
 * units the variant stands alongside the flow force. An
 * unknown unit count (null probe) never downgrades, the
 * flip3dAtlasDowngrade discipline.
 *
 * The fragment trio is cached by the same signature
 * ingredients the scene's REP signature uses (rule text,
 * predation parameters, the lifecycle document, groups
 * data, attribute names), plus the flow key and the probed
 * unit count for the downgrade half.
 */
import {
  buildRuleVelEffectsFragment,
  buildRuleVelEffectsWgsl,
  liveRuleVelFxSpeedBound,
  type LiveRuleVelFxSpeedBound,
} from './gpgpuParticleRulesLive';
import { parseGpgpuGroups } from './gpgpuGroups';
import { type PredationConfigSlice } from './gpgpuPredation';
import { resolveLiveRulesWithLifecycle } from './gpgpuLifecycleRules';
import { parsePipelineGraph } from './pipelineGraph';
import { collectPipelineAggregateBindings } from './pipelineAggregateSupply';
import { normalizeAttrNames } from './gpgpuAttributes';
import { getMaxTextureImageUnits } from './gpuDiagnostics';
import { TEXTURE_UNIT_FLOOR } from './flip3dAtlasDowngrade';

export type RuleVelEffectsConfigSlice = PredationConfigSlice & {
  gpgpuParticleRulesLive?: string;
  gpgpuLifecycle?: string;
  gpgpuAttrNames?: readonly string[];
  gpgpuAttrNames2?: readonly string[];
  gpgpuGroupsData?: string;
  gpgpuFlowForceEnabled?: boolean;
  gpgpuPipelineGraph?: string;
  gpgpuRuleGroupSplitEnabled?: boolean;
};

export interface RuleVelEffectsFragments {
  /** Part 0: (velScale, velCap, alignAmount, poseSize). */
  fragmentA: string;
  /** Part 1: (alignDir.xyz, poseAlign). */
  fragmentB: string;
  /** Part 2: (randAmount, randStreamHi, randStreamLo, 0). */
  fragmentC: string;
}

let fragmentsCache: { signature: string; fragments: RuleVelEffectsFragments | null } | null = null;

function fragmentsSignature(config: RuleVelEffectsConfigSlice): string {
  return [
    config.gpgpuParticleRulesLive ?? '',
    config.gpgpuPredationEnabled ? 1 : 0,
    config.gpgpuPredationOutcome ?? '',
    config.gpgpuPredationBirth ? 1 : 0,
    config.gpgpuPredationStrike ?? '',
    config.gpgpuPredationStrikeFrames ?? '',
    config.gpgpuPredationGraceSeconds ?? '',
    config.gpgpuLifecycle ?? '',
    config.gpgpuGroupsData ?? '',
    (config.gpgpuAttrNames ?? []).join(','),
    (config.gpgpuAttrNames2 ?? []).join(','),
    config.gpgpuPipelineGraph ?? '',
    ...(config.gpgpuRuleGroupSplitEnabled ? ['split'] : []),
  ].join('\n');
}

/**
 * The velocity-effects fragment trio for this config, or
 * null while no effective live rule classifies live with a
 * velocity-effects action. All three parts are null
 * together (the part only selects the output composition,
 * never the rule filter), so the trio is the pass's
 * standing test.
 */
export function buildRuleVelEffectsFragments(
  config: RuleVelEffectsConfigSlice,
): RuleVelEffectsFragments | null {
  const signature = fragmentsSignature(config);
  if (fragmentsCache && fragmentsCache.signature === signature) return fragmentsCache.fragments;
  // FIX-FX-LIFECYCLE-MERGE: the resolution is the
  // lifecycle-merged list, so a lifecycle stage's
  // velocity-effects action reaches this pass exactly as
  // a user rule's does (previously the predation-merged
  // list only, and stage fx actions were silently inert
  // on the GPU route while the twin applied them).
  const rules = resolveLiveRulesWithLifecycle(config);
  // WP28 stage 3 aggregate supply (defect F, 2026-12-01):
  // the fx fragment builder already resolves aggregate
  // variables and declares the supply uniform — it was
  // simply never handed the bindings, so an fx rule whose
  // condition reads an aggregate variable classified live
  // (the REP classification sees the supply) yet dropped
  // out of this fragment in silence, and its effect never
  // acted. The bindings are collected exactly as the scene
  // collects them for the REP fragment.
  const aggregateGraph = parsePipelineGraph(config.gpgpuPipelineGraph);
  const aggregateBindings = aggregateGraph
    ? collectPipelineAggregateBindings(aggregateGraph, normalizeAttrNames(config.gpgpuAttrNames ?? [])).bindings
    : [];
  const options = {
    names: config.gpgpuAttrNames ?? [],
    names2: config.gpgpuAttrNames2 ?? [],
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    densityAvailable: true,
    aggregateBindings,
    aggregatesAvailable: aggregateBindings.length > 0,
    groupSplit: config.gpgpuRuleGroupSplitEnabled === true,
  };
  const fragmentA = buildRuleVelEffectsFragment(rules, { ...options, part: 0 });
  const fragmentB = fragmentA ? buildRuleVelEffectsFragment(rules, { ...options, part: 1 }) : null;
  const fragmentC = fragmentB ? buildRuleVelEffectsFragment(rules, { ...options, part: 2 }) : null;
  const fragments = fragmentA && fragmentB && fragmentC ? { fragmentA, fragmentB, fragmentC } : null;
  fragmentsCache = { signature, fragments };
  return fragments;
}

/**
 * The R4 downgrade: true exactly when the fx fragments
 * exist, the flow force stands, and the GPU reports at
 * most the 16-unit floor — the one standing combination
 * the give-back ladder cannot pay for (see the header).
 */
export function ruleVelEffectsDowngradeApplies(config: RuleVelEffectsConfigSlice): boolean {
  if (!config.gpgpuFlowForceEnabled) return false;
  const maxUnits = getMaxTextureImageUnits();
  if (maxUnits === null || maxUnits > TEXTURE_UNIT_FLOOR) return false;
  return buildRuleVelEffectsFragments(config) !== null;
}

/** Whether the velocity-effects pass (and its velocity
 *  variant) stands for this config. */
export function ruleVelEffectsActive(config: RuleVelEffectsConfigSlice): boolean {
  return buildRuleVelEffectsFragments(config) !== null
    && !ruleVelEffectsDowngradeApplies(config);
}

export type { LiveRuleVelFxSpeedBound };

let speedBoundCache: { text: string; bound: LiveRuleVelFxSpeedBound } | null = null;

/**
 * The static speed bound of the live rule list's
 * velocity-effects aggregate (liveRuleVelFxSpeedBound
 * over the parsed, enabled rules), for the sort reuse
 * decision's cap correction (lib/gpgpuSortReuse.ts,
 * resolveSortReuseSpeedCap). The bound is the strict
 * form (PERF30-C1C-FXSTRICT): its cap floor counts
 * only vel-cap rules proven to bind every particle.
 * The bound is a pure
 * function of the resolved rule list, so it is memoised
 * on the pair of documents the list's velocity actions
 * depend on: an edit to either changes the key and the
 * next call recomputes — the same signature discipline
 * as the fragment cache above, and the same moment the
 * rebuilt shaders start applying the new list. The
 * generated predation rules carry no vel-scale /
 * vel-cap actions, so the predation parameters cannot
 * move the bound; but lifecycle stages can carry both
 * (FIX-FX-LIFECYCLE-MERGE), so the resolved list is the
 * lifecycle-merged one and the user list alone is no
 * longer the whole input.
 */
export function resolveRuleVelEffectsSpeedBound(
  config: RuleVelEffectsConfigSlice,
): LiveRuleVelFxSpeedBound {
  const text = `${config.gpgpuParticleRulesLive ?? ''}\n${config.gpgpuLifecycle ?? ''}`;
  if (speedBoundCache && speedBoundCache.text === text) return speedBoundCache.bound;
  const bound = liveRuleVelFxSpeedBound(resolveLiveRulesWithLifecycle(config));
  speedBoundCache = { text, bound };
  return bound;
}

export interface RuleVelEffectsWgslSource {
  /** The generated WGSL program (buildRuleVelEffectsWgsl). */
  wgsl: string;
  /** The resolution signature (the fragments signature —
   *  the same ingredients, so the two routes can never
   *  disagree about which rule set stands). */
  signature: string;
}

let wgslCache: { signature: string; source: RuleVelEffectsWgslSource | null } | null = null;

/**
 * The WGSL velocity-effects program for this config, or
 * null while the pass must not stand on the WebGPU route.
 * The standing test mirrors the WebGL one minus the R4
 * downgrade (a WebGL sampler-budget rule, not a twin
 * semantic — the definition owner's fixed reading,
 * 2026-12-07): the program exists exactly while an
 * effective live rule classifies live with a
 * velocity-effects action and every live rule is
 * WGSL-representable. Cached by the fragments signature.
 */
export function buildRuleVelEffectsWgslSource(
  config: RuleVelEffectsConfigSlice,
): RuleVelEffectsWgslSource | null {
  const signature = fragmentsSignature(config);
  if (wgslCache && wgslCache.signature === signature) return wgslCache.source;
  const rules = resolveLiveRulesWithLifecycle(config);
  const wgsl = buildRuleVelEffectsWgsl(rules, {
    names: config.gpgpuAttrNames ?? [],
    names2: config.gpgpuAttrNames2 ?? [],
    groupDefs: parseGpgpuGroups(config.gpgpuGroupsData ?? ''),
    densityAvailable: true,
    groupSplit: config.gpgpuRuleGroupSplitEnabled === true,
  });
  const source = wgsl ? { wgsl, signature } : null;
  wgslCache = { signature, source };
  return source;
}
