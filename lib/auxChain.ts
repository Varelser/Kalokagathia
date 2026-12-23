// Aux chain resolution (Phase W1, grandchild emitters).
//
// The Aux event pool (B3 + Phase Q) can chain: level 1 watches the
// main GPGPU pool, level 2 watches level 1, level 3 watches level 2.
// Depth is capped at 3 — each level costs a full 128x128 texture
// quad plus a draw, so the product surface stops there ("最大3段").
//
// Levels >= 2 share ONE parameter set (the gpgpuAux2* keys); level 3
// re-applies the level-2 settings recursively. This module is the
// pure, unit-tested source of truth for which levels are active and
// with what parameters; the scene loop and the simulation passes
// consume it so the gating rules live in exactly one place.

import type { ParticleConfig } from '../types';
import type { AuxEmitShape } from './auxEmit';
import {
  parseEmitterList,
  resolveEmitterSpawnChain,
  type EmitterSpawnIssue,
} from './gpgpuEmitterList';
import {
  parseLifecycle,
  reservedLifecycleSplits,
} from './gpgpuLifecycleRules';

// U3-6a: the level count / tree depth limits of the spawn plan.
// AUX_CHAIN_MAX_DEPTH stays as the legacy name (alias).
export const AUX_LEVEL_MAX = 3;
export const AUX_LEVEL_TREE_MAX_DEPTH = 3;
export const AUX_CHAIN_MAX_DEPTH = AUX_LEVEL_MAX;

export type AuxChainLevel = 1 | 2 | 3;

export type AuxLevelParams = {
  level: AuxChainLevel;
  mode: Exclude<ParticleConfig['gpgpuAuxMode'], 'none'>;
  intensity: number;
  life: number;
  speed: number;
  size: number;
  gravityScale: number;
  drag: number;
  curl: number;
  /** Child emitter (slice 1D-2): read only while the level's
   *  mode is 'emit' — the emission rate (per second), the
   *  velocity shape and its spread. */
  emitRate: number;
  emitShape: AuxEmitShape;
  emitSpread: number;
  /** '' = inherit (level 1: main colour; level >= 2: the resolved colour one level up). */
  color: string;
  /** Deterministic hash offset so sibling levels do not roll the same gates. */
  salt: number;
};

/** Clamp a raw depth value to the supported 1..3 range (NaN → 1). */
export function clampAuxDepth(value: number): AuxChainLevel {
  if (!Number.isFinite(value)) return 1;
  const rounded = Math.round(value);
  if (rounded < 1) return 1;
  if (rounded > AUX_CHAIN_MAX_DEPTH) return 3;
  return rounded as AuxChainLevel;
}

/**
 * The per-level hash salts. Level 1 keeps salt 0 — its shaders are
 * the untouched legacy pair and never read a salt. Levels 2 and 3
 * add their salt into the chain shader's gate hashes so a level and
 * its child, watching correlated sources in the same frame, do not
 * fire on identical hash rolls.
 */
export function auxChainSalt(level: AuxChainLevel): number {
  if (level === 2) return 101.73;
  if (level === 3) return 202.41;
  return 0;
}

/**
 * Resolve the active chain levels for a config, in spawn order.
 * A level is active only when every level above it is active:
 * - level 1: gpgpuAuxMode is not 'none';
 * - level 2: depth >= 2 and gpgpuAux2Mode is not 'none';
 * - level 3: depth >= 3 (its mode is the Aux2 mode, re-applied).
 * Returns [] when the level-1 emitter itself is off.
 */
export function resolveAuxChainLevels(
  config: Pick<
    ParticleConfig,
    | 'gpgpuAuxMode'
    | 'gpgpuAuxIntensity'
    | 'gpgpuAuxLife'
    | 'gpgpuAuxSpeed'
    | 'gpgpuAuxSize'
    | 'gpgpuAuxGravityScale'
    | 'gpgpuAuxDrag'
    | 'gpgpuAuxCurl'
    | 'gpgpuAuxEmitRate'
    | 'gpgpuAuxEmitShape'
    | 'gpgpuAuxEmitSpread'
    | 'gpgpuAuxColor'
    | 'gpgpuAuxDepth'
    | 'gpgpuAux2Mode'
    | 'gpgpuAux2Intensity'
    | 'gpgpuAux2Life'
    | 'gpgpuAux2Speed'
    | 'gpgpuAux2Size'
    | 'gpgpuAux2GravityScale'
    | 'gpgpuAux2Drag'
    | 'gpgpuAux2Curl'
    | 'gpgpuAux2EmitRate'
    | 'gpgpuAux2EmitShape'
    | 'gpgpuAux2EmitSpread'
    | 'gpgpuAux2Color'
  >,
): AuxLevelParams[] {
  if (config.gpgpuAuxMode === 'none') return [];
  const levels: AuxLevelParams[] = [
    {
      level: 1,
      mode: config.gpgpuAuxMode,
      intensity: config.gpgpuAuxIntensity,
      life: config.gpgpuAuxLife,
      speed: config.gpgpuAuxSpeed,
      size: config.gpgpuAuxSize,
      gravityScale: config.gpgpuAuxGravityScale,
      drag: config.gpgpuAuxDrag,
      curl: config.gpgpuAuxCurl,
      emitRate: config.gpgpuAuxEmitRate,
      emitShape: config.gpgpuAuxEmitShape,
      emitSpread: config.gpgpuAuxEmitSpread,
      color: config.gpgpuAuxColor,
      salt: auxChainSalt(1),
    },
  ];
  const depth = clampAuxDepth(config.gpgpuAuxDepth);
  if (depth < 2 || config.gpgpuAux2Mode === 'none') return levels;
  const shared: Omit<AuxLevelParams, 'level' | 'salt'> = {
    mode: config.gpgpuAux2Mode,
    intensity: config.gpgpuAux2Intensity,
    life: config.gpgpuAux2Life,
    speed: config.gpgpuAux2Speed,
    size: config.gpgpuAux2Size,
    gravityScale: config.gpgpuAux2GravityScale,
    drag: config.gpgpuAux2Drag,
    curl: config.gpgpuAux2Curl,
    emitRate: config.gpgpuAux2EmitRate,
    emitShape: config.gpgpuAux2EmitShape,
    emitSpread: config.gpgpuAux2EmitSpread,
    color: config.gpgpuAux2Color,
  };
  levels.push({ ...shared, level: 2, salt: auxChainSalt(2) });
  if (depth >= 3) levels.push({ ...shared, level: 3, salt: auxChainSalt(3) });
  return levels;
}

/**
 * Phase 20 stage 4 (UE5 #22): whether the level-1 Aux shaders use
 * the SDF-splash variant strings (AUX_VEL_FRAG_PHASE20 /
 * AUX_POS_FRAG_PHASE20). The SDF contact source exists only while
 * BOTH the analytic SDF collider is enabled and the level-1 mode
 * is bounceSplash — in every other configuration the assembled
 * Aux shaders are the shipped stock strings, with no SDF text.
 * Chain levels are not covered: their sources are Aux particles,
 * whose physics has no SDF collider to collide with.
 */
export function auxSdfSplashActive(
  config: Pick<ParticleConfig, 'gpgpuSdfEnabled'>
    & Partial<Pick<ParticleConfig, 'gpgpuEmitters' | 'gpgpuAuxMode'>>,
): boolean {
  // U3-6a: level 1's mode comes from the plan (spawn element or
  // the legacy gpgpuAuxMode) — auxLevelMode(config, 1).
  return config.gpgpuSdfEnabled && auxLevelMode(config, 1) === 'bounceSplash';
}

/**
 * Resolve a level's draw colour: an explicit colour wins; ''
 * inherits the resolved colour one level up (level 1 inherits the
 * main pool colour). Mirrors the Phase Q inheritance rule, extended
 * down the chain.
 */
export function resolveAuxLevelColor(
  config: Pick<ParticleConfig, 'gpgpuColor' | 'gpgpuAuxColor' | 'gpgpuAux2Color'>
    & Partial<Pick<ParticleConfig, 'gpgpuEmitters' | 'gpgpuLifecycle'>>,
  level: AuxChainLevel,
): string {
  // U3-6a spawn path: each plan level's colour, '' inheriting
  // the resolved colour one level up, level 1 the main colour.
  if (configHasSpawnElements({ gpgpuEmitters: config.gpgpuEmitters ?? '' })) {
    const levels = spawnPlanFromList(config.gpgpuEmitters, config.gpgpuLifecycle).levels;
    let resolved = config.gpgpuColor;
    for (let i = 0; i < levels.length && i < level; i++) {
      if (levels[i].color) resolved = levels[i].color;
    }
    return resolved;
  }
  if (level === 1) return config.gpgpuAuxColor ? config.gpgpuAuxColor : config.gpgpuColor;
  if (config.gpgpuAux2Color) return config.gpgpuAux2Color;
  return config.gpgpuAuxColor ? config.gpgpuAuxColor : config.gpgpuColor;
}

/**
 * The chain event predicates, mirrored from the GLSL in
 * components/gpgpuShaderAux.ts (AUX_CHAIN_EVENT_GLSL) so the unit
 * tests can pin the semantics without a GPU:
 * - a source particle is ALIVE while it has a life and its age has
 *   not reached it (aux pools carry per-particle life in vel.w,
 *   unlike the main pool's global ageMax);
 * - deathBurst fires on the frame the age crosses the life;
 * - the probability gates are Kinetix's, shared with level 1.
 */
export function auxSourceAlive(age: number, life: number): boolean {
  return life > 0.001 && age < life;
}

export function auxChainDeathEvent(age: number, life: number, delta: number): boolean {
  return auxSourceAlive(age, life) && age + delta >= life;
}

export const AUX_CHAIN_DEATH_GATE = 0.25;
export const AUX_CHAIN_BOUNCE_GATE = 0.35;
export const AUX_CHAIN_TRAIL_GATE = 0.9;


// ── U3-6a: the spawn level plan ─────────────────────────────
//
// Spawn elements of the gpgpuEmitters list (lib/gpgpuEmitterList.ts)
// can author the Aux levels. While NO element carries a spawn the
// plan is exactly resolveAuxChainLevels (the old gpgpuAux* keys,
// bit-identical). While at least one does, the levels are built
// from the spawn elements ONLY — the old keys are not read for
// level parameters, not even as a fallback.

export interface AuxLevelSource {
  level: AuxChainLevel;
  /** Index of the spawn element in the PARSED list. */
  elementIndex: number;
  /** The element's id ('' when it authors none). */
  elementId: string;
  /** 0 = the main pool (level 1), else the previous level. */
  parentLevel: number;
  /** U3-6b (E3): present ONLY on the level-1 source when its
   *  spawn element's `from` names a birth element — the rank
   *  of that birth element among the birth elements alone
   *  (definition order; the value space of
   *  emitterAssignmentValues / emitterIndexForIndex). The key
   *  is never added in any other case. */
  fromBirthIndex?: number;
  /** U3-6c2: present ONLY on a split level's source — the
   *  reserved lifecycle split the level binds to, by its
   *  primary id, and the rule-side fixed child count the
   *  reservation junction (lib/auxSplitReservation.ts)
   *  grants against. The level's params mode is 'ruleSpawn'
   *  (the split composition's spawn half is the bit-13
   *  pulse the ruleSpawn variant consumes); the binding is
   *  what marks the level as a reserved split, whose gate
   *  is the junction rather than the hash gate. The keys
   *  are never added in any other case. */
  splitRuleId?: string;
  splitCount?: number;
}

export interface AuxLevelPlan {
  levels: AuxLevelParams[];
  /** Spawn path only; [] on the legacy path. */
  sources: AuxLevelSource[];
  /** Spawn-plan issues; [] on the legacy path. Every reported
   *  element is inactive in `levels`. */
  issues: EmitterSpawnIssue[];
  /** True when at least one spawn element exists: the old keys
   *  were NOT read for the levels (even when `levels` is [] —
   *  all spawn elements invalid / mode 'none'). */
  fromSpawn: boolean;
}

export type AuxLevelPlanConfig = Pick<
  ParticleConfig,
  | 'gpgpuEmitters'
  | 'gpgpuLifecycle'
  | 'gpgpuAuxMode'
  | 'gpgpuAuxIntensity'
  | 'gpgpuAuxLife'
  | 'gpgpuAuxSpeed'
  | 'gpgpuAuxSize'
  | 'gpgpuAuxGravityScale'
  | 'gpgpuAuxDrag'
  | 'gpgpuAuxCurl'
  | 'gpgpuAuxEmitRate'
  | 'gpgpuAuxEmitShape'
  | 'gpgpuAuxEmitSpread'
  | 'gpgpuAuxColor'
  | 'gpgpuAuxDepth'
  | 'gpgpuAux2Mode'
  | 'gpgpuAux2Intensity'
  | 'gpgpuAux2Life'
  | 'gpgpuAux2Speed'
  | 'gpgpuAux2Size'
  | 'gpgpuAux2GravityScale'
  | 'gpgpuAux2Drag'
  | 'gpgpuAux2Curl'
  | 'gpgpuAux2EmitRate'
  | 'gpgpuAux2EmitShape'
  | 'gpgpuAux2EmitSpread'
  | 'gpgpuAux2Color'
>;

// One-entry parse memo: the plan is read by per-frame runtime
// sites, and an unchanged gpgpuEmitters string must not be
// re-parsed each time.
let memoData: string | undefined;
let memoParsed: ReturnType<typeof parseEmitterList> = [];
function parsedEmitters(data: string | undefined): ReturnType<typeof parseEmitterList> {
  if (!data) return [];
  if (data !== memoData) {
    memoParsed = parseEmitterList(data);
    memoData = data;
  }
  return memoParsed;
}

/** Whether the authored list carries any spawn element
 *  (presence, not validity — the WebGPU routing predicate). */
export function configHasSpawnElements(config: Pick<ParticleConfig, 'gpgpuEmitters'>): boolean {
  return parsedEmitters(config.gpgpuEmitters).some((el) => el.spawn !== undefined);
}

function spawnPlanFromList(data: string | undefined, lifecycleData?: string): AuxLevelPlan {
  const elements = parsedEmitters(data);
  const { issues, chain, birthSourceOf } = resolveEmitterSpawnChain(elements);
  // U3-6c2: a split level (always the chain head — split is
  // level-1 only) stands only while its rule names a
  // RESERVED split of the lifecycle document. An unbound
  // head takes the whole chain down with it (a level is
  // active only while every level above it is), reported
  // as spawn-split-unknown-rule: without the binding the
  // junction cannot confirm a single kill, so nothing may
  // be born at the level either.
  let splitBinding: { ruleId: string; count: number } | undefined;
  const headIndex = chain[0];
  if (headIndex !== undefined && elements[headIndex].spawn!.mode === 'split') {
    const ruleId = elements[headIndex].spawn!.rule!;
    const reserved = new Map(
      reservedLifecycleSplits(parseLifecycle(lifecycleData ?? '')).map((s) => [s.id, s.count]),
    );
    const count = reserved.get(ruleId);
    if (count === undefined) {
      const headId = elements[headIndex].id;
      issues.push(headId !== undefined
        ? { index: headIndex, id: headId, kind: 'spawn-split-unknown-rule' }
        : { index: headIndex, kind: 'spawn-split-unknown-rule' });
      issues.sort((a, b) => a.index - b.index);
      return { levels: [], sources: [], issues, fromSpawn: true };
    }
    splitBinding = { ruleId, count };
  }
  const levels: AuxLevelParams[] = [];
  const sources: AuxLevelSource[] = [];
  chain.forEach((elementIndex, i) => {
    const el = elements[elementIndex];
    const sp = el.spawn!;
    const level = (i + 1) as AuxChainLevel;
    levels.push({
      level,
      // The chain holds only mode !== 'none' elements. A
      // split level's params mode is 'ruleSpawn': its
      // births ride the ruleSpawn surface (the bit-13
      // pulse, the burst placement, the inheritance and
      // lineage writes), with the junction as its gate —
      // the binding on the source is what carries that.
      mode: (sp.mode === 'split' ? 'ruleSpawn' : sp.mode) as AuxLevelParams['mode'],
      intensity: sp.intensity,
      life: sp.life,
      speed: sp.speed,
      size: sp.size,
      gravityScale: sp.gravityScale,
      drag: sp.drag,
      curl: sp.curl,
      emitRate: sp.emitRate,
      emitShape: sp.emitShape,
      emitSpread: sp.emitSpread,
      color: sp.color,
      salt: auxChainSalt(level),
    });
    const source: AuxLevelSource = { level, elementIndex, elementId: el.id ?? '', parentLevel: i };
    if (i === 0 && splitBinding !== undefined) {
      source.splitRuleId = splitBinding.ruleId;
      source.splitCount = splitBinding.count;
    }
    // U3-6b (E3): only the chain head (level 1) can carry a
    // birth source; its rank counts birth elements only.
    if (i === 0) {
      const birthTarget = birthSourceOf.get(elementIndex);
      if (birthTarget !== undefined) {
        source.fromBirthIndex = elements
          .slice(0, birthTarget)
          .filter((e) => e.spawn === undefined).length;
      }
    }
    sources.push(source);
  });
  return { levels, sources, issues, fromSpawn: true };
}

/**
 * The single plan every runtime reader consumes (U3-6a).
 * - no spawn element: levels = resolveAuxChainLevels(config),
 *   sources [] and issues [] (legacy path, documented decision);
 * - >= 1 spawn element: levels from the valid serial spawn
 *   chain only (see validateEmitterSpawnPlan), the old keys
 *   unread; all invalid / all mode 'none' => levels [].
 */
export function resolveAuxLevelPlan(config: AuxLevelPlanConfig): AuxLevelPlan {
  if (configHasSpawnElements(config)) return spawnPlanFromList(config.gpgpuEmitters, config.gpgpuLifecycle);
  return { levels: resolveAuxChainLevels(config), sources: [], issues: [], fromSpawn: false };
}

/** Level 1 / level 2 mode as the shaders and gates read it:
 *  the plan's level mode on the spawn path ('none' when the
 *  level is absent), else the raw legacy key (gpgpuAuxMode /
 *  gpgpuAux2Mode — read verbatim, so a partial config behaves
 *  exactly as before). */
export function auxLevelMode(
  config: Partial<Pick<ParticleConfig, 'gpgpuEmitters' | 'gpgpuLifecycle' | 'gpgpuAuxMode' | 'gpgpuAux2Mode'>>,
  level: 1 | 2,
): ParticleConfig['gpgpuAuxMode'] {
  if (configHasSpawnElements({ gpgpuEmitters: config.gpgpuEmitters ?? '' })) {
    return spawnPlanFromList(config.gpgpuEmitters, config.gpgpuLifecycle).levels[level - 1]?.mode ?? 'none';
  }
  return (level === 1 ? config.gpgpuAuxMode : config.gpgpuAux2Mode) as ParticleConfig['gpgpuAuxMode'];
}

/** True while the shared chain pair (levels >= 2) carries the
 *  emit variant: any level >= 2 in 'emit' on the spawn path,
 *  else the legacy gpgpuAux2Mode === 'emit'. */
export function auxChainEmitMode(
  config: Partial<Pick<ParticleConfig, 'gpgpuEmitters' | 'gpgpuLifecycle' | 'gpgpuAux2Mode'>>,
): boolean {
  if (configHasSpawnElements({ gpgpuEmitters: config.gpgpuEmitters ?? '' })) {
    return spawnPlanFromList(config.gpgpuEmitters, config.gpgpuLifecycle).levels.slice(1).some((l) => l.mode === 'emit');
  }
  return config.gpgpuAux2Mode === 'emit';
}

/** Level 1 as the runtime reads it: mode ('none' when level 1
 *  is off) plus its parameters. On the spawn path the plan's
 *  level 1; when the plan has no level 1 (or on the legacy
 *  path) the parameters are the legacy gpgpuAux* values — the
 *  trail-driven level 1 at mode 'none' reads them today. */
export type AuxLevel1View = Omit<AuxLevelParams, 'level' | 'salt' | 'mode'> & {
  mode: ParticleConfig['gpgpuAuxMode'];
};

export function auxLevel1(config: AuxLevelPlanConfig): AuxLevel1View {
  const plan = resolveAuxLevelPlan(config);
  const l1 = plan.levels[0];
  if (l1) return l1;
  return {
    mode: plan.fromSpawn ? 'none' : config.gpgpuAuxMode,
    intensity: config.gpgpuAuxIntensity,
    life: config.gpgpuAuxLife,
    speed: config.gpgpuAuxSpeed,
    size: config.gpgpuAuxSize,
    gravityScale: config.gpgpuAuxGravityScale,
    drag: config.gpgpuAuxDrag,
    curl: config.gpgpuAuxCurl,
    emitRate: config.gpgpuAuxEmitRate,
    emitShape: config.gpgpuAuxEmitShape,
    emitSpread: config.gpgpuAuxEmitSpread,
    color: config.gpgpuAuxColor,
  };
}

/** The effective chain depth used for pool allocation: the
 *  spawn plan's level count, or the legacy clampAuxDepth of
 *  gpgpuAuxDepth (allocated by depth regardless of modes). */
export function auxEffectiveDepth(config: AuxLevelPlanConfig): number {
  if (configHasSpawnElements(config)) return spawnPlanFromList(config.gpgpuEmitters, config.gpgpuLifecycle).levels.length;
  return clampAuxDepth(config.gpgpuAuxDepth);
}

// ── Per-level state channels and budget ─────────────────────
//
// Predicates are replicated locally (auxInherit / auxRep import
// auxChain, so importing them here would make a cycle):
//   inherit : lib/auxInherit.ts auxInheritSlotsEnabled
//             (gpgpuAuxInheritSlots !== 0)
//   lineage : lib/auxInherit.ts auxLineageEnabled
//             (gpgpuAuxLineageEnabled !== 0) applied to
//             lib/appStateConfigNormalization.ts resolveAuxRulesLineage
//             (a finite non-zero gpgpuAuxRulesEnabled forces it on)
//   rep     : lib/auxRep.ts auxRulesEnabled
//             (gpgpuAuxRulesEnabled !== 0)

export type AuxStateChannel = 'pos' | 'vel' | 'inherit' | 'lineage' | 'rep';

export interface AuxLevelStateRequest {
  level: AuxChainLevel;
  /** One entry per 128x128 RGBA32F texture: pos x2, vel x2
   *  (ping-pong), inherit x1, lineage x1, rep x2. */
  channels: AuxStateChannel[];
}

export type AuxLevelStateConfig = Pick<
  ParticleConfig,
  'gpgpuAuxInheritSlots' | 'gpgpuAuxLineageEnabled' | 'gpgpuAuxRulesEnabled'
>;

export const AUX_LEVEL_TEXTURE_SIZE = 128;
/** RGBA32F texel size in bytes. */
export const AUX_LEVEL_TEXEL_BYTES = 16;

export function auxLevelStateRequests(
  plan: Pick<AuxLevelPlan, 'levels'>,
  config: AuxLevelStateConfig,
): AuxLevelStateRequest[] {
  const inherit = config.gpgpuAuxInheritSlots !== 0;
  const rulesOn = typeof config.gpgpuAuxRulesEnabled === 'number'
    && Number.isFinite(config.gpgpuAuxRulesEnabled)
    && config.gpgpuAuxRulesEnabled !== 0;
  const lineage = rulesOn || config.gpgpuAuxLineageEnabled !== 0;
  const rep = config.gpgpuAuxRulesEnabled !== 0;
  return plan.levels.map((l) => {
    const channels: AuxStateChannel[] = ['pos', 'pos', 'vel', 'vel'];
    if (inherit) channels.push('inherit');
    if (lineage) channels.push('lineage');
    if (rep) channels.push('rep', 'rep');
    return { level: l.level, channels };
  });
}

/** Total state bytes of the plan: per level, 128*128 texels x
 *  16 bytes x its channel count. */
export function auxLevelBudgetBytes(
  plan: Pick<AuxLevelPlan, 'levels'>,
  config: AuxLevelStateConfig,
): number {
  return auxLevelStateRequests(plan, config).reduce(
    (sum, r) => sum + AUX_LEVEL_TEXTURE_SIZE * AUX_LEVEL_TEXTURE_SIZE * AUX_LEVEL_TEXEL_BYTES * r.channels.length,
    0,
  );
}
