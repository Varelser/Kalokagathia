/**
 * Live particle rules (Grammar 2.0 stage 1, slice 1A): the
 * live-evaluated sibling of the G10 baked grammar
 * (lib/gpgpuParticleRules.ts). Design of record:
 * kalokagathia-pro/STAGE1_GRAMMAR2_DESIGN.md.
 *
 * A live rule list lives in its OWN serialised config key
 * `gpgpuParticleRulesLive` (JSON string, default '' = no live
 * rules). The baked key is never touched by this module: the
 * two grammars coexist, the baked mask keeps owning slot 3 of
 * the attribute texture, and the live aggregate is produced
 * every frame (or every `gpgpuRuleEvalInterval` frames) by the
 * rule evaluation pass (REP, components/gpgpuRuleEvalPass.ts)
 * into its dedicated ping-pong render target:
 *
 *   .r action mask (bit layout below) / .g state id (/255) /
 *   .b previous-frame condition bits / .a display override
 *   (0 through slice 1B; slice 1C writes 1 + size for a
 *   matched display rule — see buildRuleEvalFragment)
 *
 * The consumers compose the two masks conservatively (design
 * section 7): force permits are baked AND live (a live rule
 * can only restrict further), the kill bit is baked OR live.
 * With no live rule the REP is never built, no consumer shader
 * gains the live segment, and behaviour is bit-identical to
 * v2.22.0.
 *
 * The rule FORM is G10's, extended: the action union declares
 * every Grammar 2.0 action kind up front (design section 2);
 * slices implement the consumers one by one. An action whose
 * consumer does not exist yet parses and is kept — it simply
 * does not act — instead of dropping the rule. Parse / cap /
 * duplicate discipline is G10's exactly (rules drop
 * individually and quietly, first duplicate id wins, the
 * character cap falls back wholesale).
 *
 * Live condition variables (design section 3, slice 1A):
 * vel / age / rad read the CURRENT sim state (unlike the
 * baked grammar, where they read the frame-0 initial state),
 * t is the sim clock, slot0..slot7 and the slot names read the
 * current attribute texture (post dyn / feedback values
 * included), g / x are the rule's own target membership, den
 * is the density supply (only while the density pass runs —
 * see the classification below), and state is the particle's
 * current state id read from the REP ping-pong's .g channel.
 *
 * Slice 1B additions:
 *  - set-state / set-group actions are consumed: a matched
 *    set-state writes its state value into the REP output's
 *    .g channel; a matched set-group writes the group's
 *    proxy state value (see liveGroupStateValue). Evaluation
 *    is SNAPSHOT-based: within one evaluation every rule's
 *    condition reads the state the particle carried INTO the
 *    evaluation (the previous REP output), transitions apply
 *    in rule order (last match wins) to the output only, and
 *    later rules observe a transition from the NEXT
 *    evaluation on. With the fixed initial state (section 8)
 *    the same input sequence reproduces the same transitions.
 *  - `sdf` condition variable: the signed distance of the
 *    particle's current position to the analytic SDF collider
 *    (negative = inside), evaluated in the REP from the same
 *    uniform bundle the velocity pass owns. While the
 *    collider is disabled the variable reads +1e6 (outside
 *    everything), so `sdf < 0` is false everywhere.
 *  - Collision variables ARE supplied by the contact pass
 *    (components/gpgpuContactPass.ts, the slice-1B follow-up
 *    item): `hit` is the contact flag of the most recent
 *    position step (0/1) and `hits` the accumulated contact
 *    count of the particle's current life (saturating at
 *    255, reset when a respawn restarts the age). The contact
 *    pass replays the position pass's five contact judgments
 *    (sphere shell / analytic SDF / mesh SDF / floor /
 *    terrain) from the frame-start position and the fresh
 *    velocity, into its own ping-pong target (.r = hits,
 *    .g = hit, .b = the age it saw, for the reset test). It
 *    stands only while a live condition reads hit / hits,
 *    and resolves off — the variables then read 0 — while a
 *    solver configuration makes the replay unfaithful
 *    (Verlet / Grains projection / Vellum / Rigid; DEM lives
 *    on the WebGPU route, where the REP itself never runs).
 *    See STAGE1_HIT_IMPL_RECORD.md.
 *
 * Slice 1E additions (CPU / serialisation only, no shader
 * changes):
 *  - Rule sets: the same config key also accepts a
 *    hierarchical set form ({ version: 1, sets: [...] })
 *    alongside the flat array form. A flat string parses as
 *    one implicit set; expansion to the flat evaluation view
 *    is fixed (enabled sets in document order, rules in set
 *    order, first-wins rule ids across the document, the
 *    global rule cap). parseLiveParticleRules reads both
 *    forms, so every existing consumer sees the expansion.
 *  - Black Box: a single set exports to / imports from a
 *    standalone tagged JSON payload; validation follows the
 *    same discipline as the rule list, and ids that collide
 *    with existing ones are reassigned fresh ids on import.
 *
 * Slice 1C additions:
 *  - true-kill / fracture / display actions are consumed.
 *    true-kill sets mask bit 6 and LATCHES: once the bit is
 *    set in the REP output it stays set (the fragment reads
 *    the previous mask back), so a true-killed particle never
 *    revives; the position pass parks it off-screen with its
 *    age frozen (the spawn gate's parking form) and it never
 *    reaches the respawn block. Fracture sets bit 7 for the
 *    evaluations in which a fracture rule matches (a pulse,
 *    not latched — the runtime re-bake consumer is a separate
 *    item, see STAGE1_1C_IMPL_RECORD.md). Display writes the
 *    .a channel: 0 = no override, otherwise 1 + the matched
 *    display action's size (last match wins); the points draw
 *    multiplies the point size by (.a - 1) while the override
 *    is present. Opacity is parsed and kept but not consumed
 *    in this slice.
 *  - force-gate targets extend to the extension forces
 *    (design section 4, bits 8-11): drag / vortex /
 *    attractor / well. The attractor gate is also the first
 *    external-force connection (design section 5): the
 *    attractor field is defined by its own attraction key
 *    family, outside the G10 five, and is now registered as
 *    a gate target. 'all' keeps its slice-1A meaning — the
 *    G10 five only; extension forces are gated by naming
 *    them. Extension permits follow the same permit
 *    semantics and are part of the aggregate mask, so the
 *    full-permit mask value is 31 + 3840 = 3871.
 *
 * Slice 1D-3 additions (design STAGE1_1D_SPAWN_DESIGN.md
 * section 4):
 *  - The spawn action is consumed: a matched spawn rule sets
 *    mask bit 13 for that evaluation only (a pulse, like
 *    fracture — it never latches). The consumer is the Aux
 *    pool's ruleSpawn mode (lib/auxRuleSpawn.ts), which
 *    samples the bit on the candidate's REP texel and spawns
 *    a child there, inheriting the parent's slots / species
 *    through the slice-1D-1 inheritance texture like every
 *    other Aux mode.
 *  - Classification: spawn is live-only. The baked grammar
 *    has no spawn to approximate with, so a spawn rule that
 *    cannot be evaluated live resolves to 'never' instead
 *    of 'baked-fallback'.
 *
 * External-force general form (slice 1C follow-up):
 *  - force-gate targets extend to 'custom' (bit 12, the slot
 *    the slice-1C record reserved): the user's registered
 *    custom force — the GLSL snippet held in the existing
 *    `gpgpuCustomForceCode` key and spliced into the
 *    velocity tail — becomes a gate target like any other
 *    force. Permit semantics are unchanged ('all' still
 *    restricts the G10 five only; 'custom' is gated by
 *    naming it), the permit joins the aggregate mask, and
 *    the full-permit value becomes 3871 + 4096 = 7967. The
 *    consumer is the velocity tail: while the live variant
 *    is assembled, buildVelocityFragment wraps the snippet
 *    so its net effect is blended by grpCustom, the gate
 *    local the live segment derives from bit 12. No new
 *    config key is added: the registration already lives in
 *    gpgpuCustomForceCode (default ''), and its validation /
 *    failure discipline is the existing custom-force one
 *    (lib/gpgpuCustomForce.ts — an invalid snippet quietly
 *    never activates). See STAGE1_EXTFORCE_IMPL_RECORD.md.
 *
 * Stage 2 slice B7 additions (Meander promotion,
 * lib/gpgpuMeander.ts):
 *  - force-gate targets extend to 'meander' (bit 14, the
 *    first free slot above the spawn pulse): the Phase AA1
 *    wander term, promoted to a standalone force chunk in
 *    the same slice. Permit semantics are unchanged ('all'
 *    still restricts the G10 five only; 'meander' is gated
 *    by naming it), the permit joins the aggregate mask,
 *    and the full-permit value becomes 7967 + 16384 = 24351
 *    (mask range 0..32767). The consumer is the velocity
 *    live segment: grpMeander, derived from bit 14, gates
 *    the term in both of its homes (the standalone chunk
 *    and the Particle Life block's internal copy).
 *
 * Stage 2 slice B6 additions (Predator-Prey semantics,
 * lib/gpgpuPredation.ts):
 *  - Neighbourhood condition variables `prey` / `pred`: the
 *    counts of sampled prey- / predator-species neighbours
 *    within the encounter range, under the cyclic chain of
 *    the Phase AA1 behaviour layer (species i preys on
 *    (i+1) mod n, is preyed on by (i-1) mod n; species are
 *    the plSpecies texel-index derivation). The supply is
 *    computed in the REP itself from the position texture
 *    with the velocity block's 64-point stride sampling,
 *    under the same conditional-emission discipline as
 *    `hit` / `hits`: the sampling block (and its uniforms)
 *    appears only while a live condition reads prey / pred,
 *    and the CPU twin (predationNeighborhood in
 *    lib/gpgpuPredation.ts) supplies the same-named vars to
 *    evaluateLiveRuleStep callers. The variables have no
 *    WGSL home (the WebGPU REP does no neighbour sampling),
 *    so a rule reading them is not WGSL-coverable and the
 *    config routes to WebGL, like hit / hits.
 *
 * B6 follow-up additions (2026-11-27):
 *  - `predhold`: the number of consecutive evaluations for
 *    which this particle's strike condition (pred >= the
 *    resolved predation strike) has held, accumulated by
 *    the hold pass (components/gpgpuPredationHoldPass.ts)
 *    into its own ping-pong target (.r = the count, raw).
 *    The supply follows the contact discipline exactly: the
 *    sampling lines appear only while a live condition reads
 *    predhold, the pass stands only then, the CPU twin is
 *    predationHoldStep (lib/gpgpuPredation.ts) and callers
 *    of evaluateLiveRuleStep supply vars.predhold. No WGSL
 *    home — routes to WebGL, like prey / pred.
 *  - `predage`: seconds since the predation rule set was
 *    (re)activated, supplied as uTime - uPredActivationTime
 *    (the wiring owns the activation timestamp). Appears
 *    only while a live condition reads it; no WGSL home.
 *
 * Layer 1 WP2 phase B1 additions (2026-11-28):
 *  - `set-attr` action: a matched rule writes a value into a
 *    named attribute channel (slots 0..3, resolved by name
 *    through resolveAttrNameSlot — the Phase A / mapping
 *    name-resolution rule). The consumer is NOT the REP: a
 *    dedicated attribute-write pass (buildRuleAttrWrite-
 *    Fragment below, run through GpgpuAttrDynPass by the
 *    wiring) re-derives each rule's target / match from the
 *    final attribute texture and applies the writes after
 *    the REP, so the REP fragment and its output layout are
 *    untouched. Classification follows the spawn precedent:
 *    the baked grammar has no set-attr to approximate with,
 *    so a set-attr rule that cannot go live resolves to
 *    'never' with the reason behind the set-attr-live-only-
 *    prefix; an unresolvable channel name and an ext-slot
 *    (4..7, read-only) target carry their own reasons
 *    (set-attr-unknown-channel / set-attr-ext-read-only).
 *    The write pass binds only the dyn pass's extra
 *    bindings (src / src2 / pos / vel / den), so condition
 *    and value variables with no home there (state / sdf /
 *    hit / hits / prey / pred / predhold / predage) make
 *    the rule 'never' (set-attr-live-only-glsl-
 *    unrepresentable). Semantics are snapshot-based, like
 *    the state transitions: conditions AND value expressions
 *    read the attribute values carried INTO the step, writes
 *    apply in rule order (last finite write wins), and a
 *    non-finite value keeps the slot's current value (the
 *    dyn guard's discipline). WebGL only: the WGSL REP
 *    ignores set-attr, as it has no WGSL consumer.
 */

import {
  groupMembership,
  normalizeAttrNames,
  normalizeAttrNames2,
  resolveAttrNameSlot,
  ATTR_SLOT_COUNT,
  ATTR_SLOT_COUNT_TOTAL,
  type AttrGroupMode,
} from './gpgpuAttributes';
import {
  evaluateGpgpuGroup,
  type GpgpuGroupDef,
} from './gpgpuGroups';
import {
  PARTICLE_RULES_MAX_CHARS,
  PARTICLE_RULES_MAX_RULES,
  PARTICLE_RULE_ID_RE,
  type ParticleRuleTarget,
} from './gpgpuParticleRules';
import {
  astReferencesVariable,
  compileExpression,
  evaluateCompiledExpressionWithVars,
  type ExpressionCompileResult,
} from './expression';
import {
  astToGlsl,
  astToWgsl,
  astUsesDensityVar,
  astUsesSimVar,
  simVarToGlsl,
  ATTR_DEN_MAIN_LINES,
  ATTR_DEN_UNIFORM_LINES,
  ATTR_EXT_MAIN_LINES,
  ATTR_EXT_UNIFORM_LINES,
  ATTR_SIM_MAIN_LINES,
  ATTR_SIM_UNIFORM_LINES,
} from './expressionGlsl';
import { DENSITY_VAR_NAME } from './gpgpuDensity';
import { DM_HASH11_GLSL } from './gpgpuRandom';

type CompiledAst = Extract<ExpressionCompileResult, { ok: true }>['ast'];

// ---------------------------------------------------------------------------
// Mask bit layout (design section 4, fixed)
// ---------------------------------------------------------------------------

export const LIVE_RULE_FORCE_BITS = {
  gravity: 1,
  turbulence: 2,
  curl: 4,
  wind: 8,
  morph: 16,
} as const;
export const LIVE_RULE_KILL_BIT = 32;
export const LIVE_RULE_TRUE_KILL_BIT = 64;
export const LIVE_RULE_FRACTURE_BIT = 128;
/**
 * Spawn pulse bit (Grammar 2.0 stage 1, slice 1D-3; design
 * STAGE1_1D_SPAWN_DESIGN.md section 4): bit 13. Bit 12
 * (4096) stays reserved for the general external-force form
 * (slice 1C record), so the mask range widens to 0..16383.
 * Pulse semantics, like fracture: the bit stands only in the
 * evaluations whose spawn rule matches — it never latches.
 * The consumer is the Aux pool's ruleSpawn mode (mode 4),
 * which samples this bit on the candidate's REP texel.
 */
export const LIVE_RULE_SPAWN_BIT = 8192;
/**
 * Custom-force permit bit (Grammar 2.0 stage 1, the
 * external-force general form; slice 1C follow-up): bit 12
 * (4096) — the slot the slice-1C record reserved for the
 * general form. The gated force is the user's registered
 * custom force (the GLSL snippet in `gpgpuCustomForceCode`,
 * spliced into the velocity tail at __CUSTOM_FORCE__): while
 * a live force-gate rule names 'custom', the particles it
 * matches lose this permit and the tail blends the snippet's
 * effect out for them (see buildVelocityFragment). Permit
 * semantics are the same as every other force: the bit is
 * part of the full-permit mask — with this bit the mask
 * range widened to 0..16383 and the full-permit value
 * became 7967 (stage 2 B7 later widened it again; see
 * LIVE_RULE_MEANDER_FORCE_BIT).
 */
export const LIVE_RULE_CUSTOM_FORCE_BIT = 4096;
/**
 * Meander permit bit (Grammar 2.0 stage 2, slice B7): bit 14
 * (16384) — the first free slot above the spawn pulse (bit
 * 13). The gated force is the Meander wander term
 * (lib/gpgpuMeander.ts), in both of its homes: the standalone
 * 'meander' chunk and the Particle Life block's internal
 * copy — the velocity live segment ANDs this bit into
 * grpMeander and both live chunk forms multiply the term by
 * it. Permit semantics are the same as every other force:
 * the bit is part of the full-permit mask, so the mask range
 * widens to 0..32767 and the full-permit value becomes 24351.
 */
export const LIVE_RULE_MEANDER_FORCE_BIT = 16384;
/**
 * Pin latch bit (RULE-SWITCH-GPU): bit 15 (32768) — the
 * first free slot above the meander permit (bit 14). The
 * bit carries the particle's pin state (the twin's
 * `effects.pinned`): it is NOT a permit, so it is no part
 * of the full-permit value, and the full-permit initial
 * state has it 0 = unpinned, matching the twin's "no
 * carry-in is unpinned". Unlike the true-kill latch (bit
 * 6, never released), a matched switch action overwrites
 * it in rule order — pin and release travel the same path.
 */
export const LIVE_RULE_PINNED_BIT = 32768;
/** Force-gate extension bits (consumers arrive in slice 1C). */
export const LIVE_RULE_EXT_FORCE_BITS = {
  drag: 256,
  vortex: 512,
  attractor: 1024,
  well: 2048,
} as const;
/** The .r value of a particle no live rule restricts. */
export const LIVE_RULE_MASK_ALL_PERMIT =
  LIVE_RULE_FORCE_BITS.gravity
  | LIVE_RULE_FORCE_BITS.turbulence
  | LIVE_RULE_FORCE_BITS.curl
  | LIVE_RULE_FORCE_BITS.wind
  | LIVE_RULE_FORCE_BITS.morph;

export type LiveRuleForceName = keyof typeof LIVE_RULE_FORCE_BITS;
export type LiveRuleExtForceName = keyof typeof LIVE_RULE_EXT_FORCE_BITS;
export type LiveRuleForceTarget = LiveRuleForceName | 'all';
/**
 * Every force a live force-gate may name (slice 1C): the G10
 * five, the four extension forces, and 'all' — which keeps
 * its slice-1A meaning (the G10 five only; extension forces
 * are gated by naming them).
 */
export type LiveRuleGateTarget = LiveRuleForceName | LiveRuleExtForceName | 'custom' | 'meander' | 'all';
const FORCE_TARGETS: readonly string[] = [
  'all', 'gravity', 'turbulence', 'curl', 'wind', 'morph',
  'drag', 'vortex', 'attractor', 'well', 'custom', 'meander',
];
const FORCE_NAMES = Object.keys(LIVE_RULE_FORCE_BITS) as LiveRuleForceName[];
const EXT_FORCE_NAMES = Object.keys(LIVE_RULE_EXT_FORCE_BITS) as LiveRuleExtForceName[];
/** Permit bits of the extension forces (slice 1C). */
export const LIVE_RULE_EXT_PERMIT_MASK =
  LIVE_RULE_EXT_FORCE_BITS.drag
  | LIVE_RULE_EXT_FORCE_BITS.vortex
  | LIVE_RULE_EXT_FORCE_BITS.attractor
  | LIVE_RULE_EXT_FORCE_BITS.well;
/** The .r value of a particle no live rule restricts at all
 *  (the G10 five permits + the extension permits + the
 *  custom-force permit, bit 12 + the Meander permit, bit 14
 *  — stage 2 B7). This is also the REP targets' initial .r
 *  (design section 8). */
export const LIVE_RULE_MASK_FULL_PERMIT =
  LIVE_RULE_MASK_ALL_PERMIT | LIVE_RULE_EXT_PERMIT_MASK | LIVE_RULE_CUSTOM_FORCE_BIT | LIVE_RULE_MEANDER_FORCE_BIT;

// ---------------------------------------------------------------------------
// Rule form (design section 2: the union declares every kind)
// ---------------------------------------------------------------------------

export type LiveParticleRuleAction =
  | { type: 'force-gate'; force: LiveRuleGateTarget }
  | { type: 'kill' }
  | { type: 'color'; color: [number, number, number] }
  // Grammar 2.0 actions whose consumers arrive in later
  // slices. They parse and are kept; until their slice lands
  // they do not act (design section 2).
  | { type: 'true-kill' }
  | { type: 'fracture' }
  | { type: 'display'; size: number; opacity: number }
  | { type: 'set-state'; state: number }
  | { type: 'set-group'; id: string }
  // Grammar connection (slice 1D-3): the rule only FIRES —
  // it carries no parameters; the spawn style is the Aux
  // side's keys (mode ruleSpawn, intensity, speed, life).
  | { type: 'spawn' }
  // Layer 1 WP2 phase B1: write a value into a named
  // attribute channel. `slot` is the channel NAME (resolved
  // to a writable slot 0..3 at classification time through
  // resolveAttrNameSlot); `expr` is the value expression in
  // the live condition variable set. Consumed by the
  // attribute-write pass (buildRuleAttrWriteFragment), not
  // by the REP itself.
  | { type: 'set-attr'; slot: string; expr: string }
  // Action vocabulary expansion (operator/rule grammar unit):
  // velocity operations, per-target time and pose assignment —
  // the same shapes as the baked grammar
  // (lib/gpgpuParticleRules.ts). Consumed by the twin's
  // `effects` aggregate (evaluateLiveRuleStep); time-scale is
  // additionally consumed by the local-time resolution for
  // group targets (lib/gpgpuLocalTime.ts). The velocity
  // pass's own consumption of vel-* / pose is a separate
  // shader stage (see the unit's implementation record).
  | { type: 'vel-scale'; factor: number }
  | { type: 'vel-cap'; max: number }
  | { type: 'vel-align'; direction: [number, number, number]; amount: number }
  | { type: 'time-scale'; factor: number }
  | { type: 'pose'; size: number; align: boolean }
  | { type: 'rand'; amount: number }
  | { type: 'switch'; pinned: boolean };

/** Action kinds slice 1A consumes in the REP mask. */
export const LIVE_RULE_CONSUMED_ACTIONS_1A: readonly string[] = ['force-gate', 'kill'];
/** Action kinds slice 1B adds: state transitions (REP .g). */
export const LIVE_RULE_CONSUMED_ACTIONS_1B: readonly string[] = ['set-state', 'set-group'];
/** Action kinds slice 1C adds: true-kill (mask bit 6,
 *  latched), fracture (bit 7) and display (REP .a). The
 *  'color' action remains unconsumed. */
export const LIVE_RULE_CONSUMED_ACTIONS_1C: readonly string[] = ['true-kill', 'fracture', 'display'];
/** Action kinds slice 1D-3 adds: spawn (mask bit 13, pulse). */
export const LIVE_RULE_CONSUMED_ACTIONS_1D3: readonly string[] = ['spawn'];
/** Action kinds layer 1 WP2 phase B1 adds: set-attr. Its
 *  consumer is the attribute-write pass, not the REP — the
 *  declaration lives here so every "does a consumed rule
 *  exist" question (REP standing included) sees one list,
 *  under the same group-constant discipline as the slices
 *  above. (The group suffix is L1, not 1E: slice 1E is the
 *  hierarchical rule sets.) */
export const LIVE_RULE_CONSUMED_ACTIONS_L1: readonly string[] = ['set-attr'];
/** Action kinds RULE-SWITCH-GPU adds: switch. Its
 *  consumer is the REP itself — the pin latch persists in
 *  the mask's bit 15 — so a switch-only rule list now
 *  stands the REP; before this unit nothing wrote the
 *  latch and the REP did not stand for switch alone. */
export const LIVE_RULE_CONSUMED_ACTIONS_SWITCH_GPU: readonly string[] = ['switch'];
/** Every action kind the REP consumes as of the current slice. */
export const LIVE_RULE_CONSUMED_ACTIONS: readonly string[] = [
  ...LIVE_RULE_CONSUMED_ACTIONS_1A,
  ...LIVE_RULE_CONSUMED_ACTIONS_1B,
  ...LIVE_RULE_CONSUMED_ACTIONS_1C,
  ...LIVE_RULE_CONSUMED_ACTIONS_1D3,
  ...LIVE_RULE_CONSUMED_ACTIONS_L1,
  ...LIVE_RULE_CONSUMED_ACTIONS_SWITCH_GPU,
];

/**
 * The proxy state value a set-group action writes for a
 * group id (slice 1B, design section 5's downgrade: group
 * change is realised as state-as-membership, group aggregates
 * are out of scope). The value is 1 + the index of the id's
 * first appearance among the set-group actions of the given
 * rule list (enabled rules, in list order); 0 when the id
 * never appears. Deterministic for a fixed rule list, and
 * identical in the REP fragment and the CPU twin because both
 * derive it from the same live-classified sequence.
 */
export function liveGroupStateValue(
  rules: readonly LiveParticleRule[],
  groupId: string,
): number {
  const seen: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled || rule.action.type !== 'set-group') continue;
    if (!seen.includes(rule.action.id)) seen.push(rule.action.id);
  }
  const index = seen.indexOf(groupId);
  return index < 0 ? 0 : index + 1;
}

/**
 * U7-1 EVENT-SCOPE (S-5, CPU evaluation model): the CPU
 * twins (evaluateLiveRuleStep / evaluateAuxRuleStep) keep
 * the group value in storage INDEPENDENT of the state: a
 * matched set-group writes the returned `group` only, a
 * matched set-state writes the returned `state` only, and
 * neither overwrites the other. By default the GPU routes
 * still carry the proxy in the REP output's .g channel (the
 * slice-1B layout above has no free channel). Unit U7-7
 * P-3 adds the separated GPU storage as an opt-in
 * (RuleEvalFragmentOptions.groupSplit, config key
 * gpgpuRuleGroupSplitEnabled): while it stands, .g carries
 * the state alone and the group lives in the membership
 * storage described below. The CPU model is the semantic
 * reference the separated GPU form meets.
 */

// ---------------------------------------------------------------------------
// U7-7 P-3: the separated state / group storage
// ---------------------------------------------------------------------------
//
// Membership texel layout (one per particle, beside the REP
// texel and on the same ping-pong parity):
//   .r  the full-permit constant, exactly as the Aux REP
//       writes its own .r — no consumer reads it. Keeping
//       it lets the REP's initial texel and the Aux REP
//       seed write serve this storage unchanged.
//   .g  the group value (the liveGroupStateValue proxy,
//       /255; 0 = no group).
//   .b  RESERVED: the time the current state was entered
//       (unit P-2). Carried through unchanged.
//   .a  RESERVED: marks .b as valid (unit P-2). Carried
//       through unchanged; 0 = never written.
// WebGL holds it in a second pair of targets written by a
// second fragment (buildRuleEvalMemberFragment /
// buildAuxRuleEvalMemberFragment); the WGSL REP holds it in
// the upper half of the same storage arrays ([idx + N]).

/** Prefix of the condition variables that read the group. */
export const LIVE_GROUP_READ_PREFIX = 'grp_';

/**
 * The condition variable that is 1 while the particle's
 * group is `groupId` and 0 otherwise. The encoding is
 * injective: the expression tokenizer lowercases every
 * identifier and admits [A-Za-z0-9_] only, so every other
 * character — upper case and '_' included — becomes
 * `_<hex code unit>_`.
 */
export function liveGroupReadVarName(groupId: string): string {
  let out = '';
  for (let i = 0; i < groupId.length; i += 1) {
    const ch = groupId[i];
    out += /[a-z0-9]/.test(ch) ? ch : `_${groupId.charCodeAt(i).toString(16)}_`;
  }
  return `${LIVE_GROUP_READ_PREFIX}${out}`;
}

/** The group id a group-read variable names, or null when
 *  the name is not one liveGroupReadVarName produces. */
export function liveGroupReadGroupId(varName: string): string | null {
  if (!varName.startsWith(LIVE_GROUP_READ_PREFIX)) return null;
  const id = varName.slice(LIVE_GROUP_READ_PREFIX.length)
    .replace(/_([0-9a-f]{1,4})_/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return id.length > 0 && liveGroupReadVarName(id) === varName ? id : null;
}

/** One group-read variable a condition references. */
export interface LiveGroupRead {
  varName: string;
  groupId: string;
}

/** The group reads in a condition text, in first-appearance
 *  order. Names an attribute channel already owns are not
 *  group reads. */
function liveGroupReadsInText(
  text: string,
  names: readonly string[],
  names2: readonly string[],
): LiveGroupRead[] {
  const owned = new Set([...normalizeAttrNames(names), ...normalizeAttrNames2(names2)]
    .map((name) => name.toLowerCase()));
  const out: LiveGroupRead[] = [];
  for (const token of text.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []) {
    if (owned.has(token) || out.some((read) => read.varName === token)) continue;
    const groupId = liveGroupReadGroupId(token);
    if (groupId !== null) out.push({ varName: token, groupId });
  }
  return out;
}

/** The proxy each group-read variable of a classified list
 *  compares against, over the same live sequence the
 *  set-group writers derive theirs from. 0 = no live
 *  set-group names the id, so no particle can be in it. */
function liveGroupReadProxies(
  live: readonly LiveRuleClassification[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const entry of live) {
    for (const read of entry.groupReads ?? []) {
      if (!out.has(read.varName)) {
        out.set(read.varName, liveGroupStateValue(live.map((e) => e.rule), read.groupId));
      }
    }
  }
  return out;
}

/** Shader resolver for the group-read variables: each reads
 *  the carried-in group (`prevGroup`), so a group change is
 *  observed from the next evaluation, like the state. */
function liveGroupReadResolver(
  live: readonly LiveRuleClassification[],
  wgsl = false,
): (name: string) => string | null {
  const proxies = liveGroupReadProxies(live);
  return (name) => {
    const proxy = proxies.get(name);
    if (proxy === undefined) return null;
    if (proxy === 0) return '0.0';
    return wgsl
      ? `select(0.0, 1.0, prevGroup == ${fmtNum(proxy)})`
      : `((prevGroup == ${fmtNum(proxy)}) ? 1.0 : 0.0)`;
  };
}

function readsStateAge(e: LiveRuleClassification): boolean {
  return !!e.conditionAst && astReferencesVariable(e.conditionAst, 'stateage');
}
function readsRespawn(e: LiveRuleClassification): boolean {
  return !!e.conditionAst && astReferencesVariable(e.conditionAst, 'wasrespawned');
}

/** Does this entry's condition read the group? */
function liveEntryReadsGroup(entry: LiveRuleClassification): boolean {
  return (entry.groupReads ?? []).length > 0;
}

/** The previous-output read of a WebGL fragment. The
 *  separated form scales v to the live square: under the
 *  merged supply the REP target is taller than the square
 *  the pass evaluates (lib/gpgpuMergedSupply.ts). */
function prevTexReadGlsl(split: boolean): string {
  return split
    ? '  vec4 prev = texture2D(uPrevTex, vec2(vUv.x, vUv.y * uPrevYScale));'
    : '  vec4 prev = texture2D(uPrevTex, vUv);';
}

// ---------------------------------------------------------------------------
// U7-1 EVENT-SCOPE (S-1): state-scoped force permits
// ---------------------------------------------------------------------------

/**
 * Flatten a compiled condition's top-level conjunction
 * chain into its conjuncts. The condition grammar has no
 * `&&` operator: conjunction is the product form (the
 * logic lowering's ` * ` join — lowerLogicTreeToExpression
 * in lib/pipelineGraph.ts, and the bake grammar's native
 * form), so the chain to flatten is the top-level `*`
 * spine. A rule box's condition reaches its rules in the
 * same product form, so the event binding of a
 * graph-authored rule appears here exactly as a
 * hand-written one does.
 */
function flattenConditionAnd(ast: CompiledAst): CompiledAst[] {
  if (ast.type === 'binary' && ast.op === '*') {
    return [...flattenConditionAnd(ast.left), ...flattenConditionAnd(ast.right)];
  }
  return [ast];
}

/** The numeric value of a `state == <number>` conjunct (in
 *  either operand order), or null when the conjunct is not
 *  a state-equality binding. */
function stateEqualityBindingValue(node: CompiledAst): number | null {
  if (node.type !== 'binary' || node.op !== '==') return null;
  const isState = (n: CompiledAst): boolean => n.type === 'var' && n.name === 'state';
  const numOf = (n: CompiledAst): number | null => {
    if (n.type === 'num') return n.value;
    if (n.type === 'unary' && n.op === '-' && n.arg.type === 'num') return -n.arg.value;
    return null;
  };
  if (isState(node.left)) return numOf(node.right);
  if (isState(node.right)) return numOf(node.left);
  return null;
}

/**
 * The state scope a rule's condition binds it to (S-1):
 * the intersection of its top-level `state == <number>`
 * conjuncts. Returns null when the condition carries no
 * state-equality conjunct — the rule is UNBOUND and scopes
 * to every particle its target covers. An empty array is
 * a binding no particle can satisfy (`(state == 1) *
 * (state == 2)`): the rule scopes to no particle at all.
 * The scope is what distinguishes "outside this event"
 * (the rule does not touch the particle) from "the
 * condition did not hold" (the particle is in scope and
 * the rule's effect applies) — determination S-1 (3).
 */
export function liveRuleStateScope(conditionAst: CompiledAst | null): number[] | null {
  if (!conditionAst) return null;
  let scope: number[] | null = null;
  for (const conjunct of flattenConditionAnd(conditionAst)) {
    const value = stateEqualityBindingValue(conjunct);
    if (value === null) continue;
    scope = scope === null ? [value] : scope.filter((s) => s === value);
  }
  return scope;
}

/** The force bits a force-gate action names ('all' = the
 *  G10 five, as everywhere in this module). */
export function liveForceGateBits(force: LiveRuleGateTarget): number[] {
  if (force === 'all') return FORCE_NAMES.map((name) => LIVE_RULE_FORCE_BITS[name]);
  if ((FORCE_NAMES as readonly string[]).includes(force)) {
    return [LIVE_RULE_FORCE_BITS[force as LiveRuleForceName]];
  }
  if (force === 'custom') return [LIVE_RULE_CUSTOM_FORCE_BIT];
  if (force === 'meander') return [LIVE_RULE_MEANDER_FORCE_BIT];
  return [LIVE_RULE_EXT_FORCE_BITS[force as LiveRuleExtForceName]];
}

/** Every permit bit the aggregate mask carries. */
const LIVE_ALL_FORCE_BITS: readonly number[] = [
  ...FORCE_NAMES.map((name) => LIVE_RULE_FORCE_BITS[name]),
  ...EXT_FORCE_NAMES.map((name) => LIVE_RULE_EXT_FORCE_BITS[name]),
  LIVE_RULE_CUSTOM_FORCE_BIT,
  LIVE_RULE_MEANDER_FORCE_BIT,
];

/** The GLSL/WGSL scope term for one rule: 1.0 when the
 *  particle (whose target membership local is `tgt`) is
 *  inside the rule's state scope. The snapshot state local
 *  is `prevState` in both shader twins; `wgsl` selects the
 *  select() form (WGSL has no ternary). */
function forceGateScopeGlsl(
  conditionAst: CompiledAst | null,
  tgt: string,
  wgsl = false,
): string {
  const scope = liveRuleStateScope(conditionAst);
  if (scope === null) {
    return wgsl ? `select(0.0, 1.0, ${tgt} > 0.5)` : `(${tgt} > 0.5) ? 1.0 : 0.0`;
  }
  if (scope.length === 0) return '0.0';
  const test = `(${tgt} > 0.5) && (prevState == ${fmtNum(scope[0])})`;
  return wgsl ? `select(0.0, 1.0, ${test})` : `(${test}) ? 1.0 : 0.0`;
}

export interface LiveParticleRule {
  id: string;
  name?: string;
  enabled: boolean;
  target: ParticleRuleTarget;
  /** Expression-language truth formula; '' = always true. */
  condition: string;
  action: LiveParticleRuleAction;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTarget(raw: unknown): ParticleRuleTarget | null {
  if (!isRecord(raw)) return null;
  if (raw.type === 'all') return { type: 'all' };
  if (raw.type === 'group') {
    if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) return null;
    return { type: 'group', id: raw.id };
  }
  if (raw.type === 'predicate') {
    const slot = raw.slot;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > 3) return null;
    if (raw.mode !== 'below' && raw.mode !== 'above' && raw.mode !== 'band') return null;
    if (typeof raw.low !== 'number' || !Number.isFinite(raw.low)) return null;
    if (typeof raw.high !== 'number' || !Number.isFinite(raw.high)) return null;
    return {
      type: 'predicate',
      slot,
      mode: raw.mode as AttrGroupMode,
      low: clamp01(raw.low),
      high: clamp01(raw.high),
      invert: raw.invert === true,
    };
  }
  return null;
}

function parseAction(raw: unknown): LiveParticleRuleAction | null {
  if (!isRecord(raw)) return null;
  switch (raw.type) {
    case 'force-gate': {
      if (typeof raw.force !== 'string' || !FORCE_TARGETS.includes(raw.force)) return null;
      return { type: 'force-gate', force: raw.force as LiveRuleGateTarget };
    }
    case 'kill':
      return { type: 'kill' };
    case 'spawn':
      return { type: 'spawn' };
    case 'true-kill':
      return { type: 'true-kill' };
    case 'fracture':
      return { type: 'fracture' };
    case 'color': {
      const color = raw.color;
      if (!Array.isArray(color) || color.length !== 3) return null;
      const rgb: number[] = [];
      for (const component of color) {
        if (typeof component !== 'number' || !Number.isFinite(component)) return null;
        rgb.push(clamp01(component));
      }
      return { type: 'color', color: [rgb[0], rgb[1], rgb[2]] };
    }
    case 'display': {
      const size = typeof raw.size === 'number' && Number.isFinite(raw.size) ? clamp01(raw.size) : 1;
      const opacity = typeof raw.opacity === 'number' && Number.isFinite(raw.opacity) ? clamp01(raw.opacity) : 1;
      return { type: 'display', size, opacity };
    }
    case 'set-state': {
      if (typeof raw.state !== 'number' || !Number.isFinite(raw.state)) return null;
      return { type: 'set-state', state: Math.max(0, Math.min(255, Math.round(raw.state))) };
    }
    case 'set-group': {
      if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 64) return null;
      return { type: 'set-group', id: raw.id };
    }
    case 'set-attr': {
      if (typeof raw.slot !== 'string' || raw.slot.length === 0 || raw.slot.length > 64) return null;
      if (typeof raw.expr !== 'string') return null;
      return { type: 'set-attr', slot: raw.slot, expr: raw.expr };
    }
    case 'vel-scale': {
      if (typeof raw.factor !== 'number' || !Number.isFinite(raw.factor)) return null;
      return { type: 'vel-scale', factor: Math.min(8, Math.max(0, raw.factor)) };
    }
    case 'vel-cap': {
      if (typeof raw.max !== 'number' || !Number.isFinite(raw.max)) return null;
      return { type: 'vel-cap', max: Math.max(0, raw.max) };
    }
    case 'vel-align': {
      const direction = raw.direction;
      if (!Array.isArray(direction) || direction.length !== 3) return null;
      const dir: number[] = [];
      for (const component of direction) {
        if (typeof component !== 'number' || !Number.isFinite(component)) return null;
        dir.push(component);
      }
      if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount)) return null;
      return {
        type: 'vel-align',
        direction: [dir[0], dir[1], dir[2]],
        amount: clamp01(raw.amount),
      };
    }
    case 'time-scale': {
      if (typeof raw.factor !== 'number' || !Number.isFinite(raw.factor)) return null;
      return { type: 'time-scale', factor: Math.min(4, Math.max(0, raw.factor)) };
    }
    case 'pose': {
      if (typeof raw.size !== 'number' || !Number.isFinite(raw.size)) return null;
      return { type: 'pose', size: Math.max(0, raw.size), align: raw.align === true };
    }
    case 'rand': {
      if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount)) return null;
      return { type: 'rand', amount: clamp01(raw.amount) };
    }
    case 'switch': {
      if (typeof raw.pinned !== 'boolean') return null;
      return { type: 'switch', pinned: raw.pinned };
    }
    default:
      return null;
  }
}

/** Validate one raw rule value; null = structurally invalid. */
export function validateLiveParticleRule(raw: unknown): LiveParticleRule | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !PARTICLE_RULE_ID_RE.test(raw.id)) return null;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return null;
  if (typeof raw.condition !== 'string') return null;
  const target = parseTarget(raw.target);
  if (!target) return null;
  const action = parseAction(raw.action);
  if (!action) return null;
  const rule: LiveParticleRule = {
    id: raw.id,
    enabled: raw.enabled === undefined ? true : raw.enabled,
    target,
    condition: raw.condition,
    action,
  };
  if (typeof raw.name === 'string' && raw.name.trim().length > 0) {
    rule.name = raw.name.trim().slice(0, 80);
  }
  return rule;
}

/**
 * Collect validated rules from a raw list into `out`, under
 * the shared discipline: invalid entries drop quietly, the
 * first occurrence of an id wins (against `seen`, which the
 * caller may share across lists), and the global rule cap
 * stops collection.
 */
function collectValidatedRules(
  rawList: readonly unknown[],
  seen: Set<string>,
  out: LiveParticleRule[],
): void {
  for (const raw of rawList) {
    if (out.length >= PARTICLE_RULES_MAX_RULES) break;
    const rule = validateLiveParticleRule(raw);
    if (!rule) continue;
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    out.push(rule);
  }
}

/**
 * Parse the serialised live rule list — G10's discipline
 * exactly: broken rules drop individually and quietly, the
 * character cap falls back wholesale, first duplicate wins.
 * This never throws. Slice 1E: the string may be the flat
 * form (a JSON array of rules) or the set form (a JSON
 * object with a `sets` array); the set form returns its
 * expansion (see expandLiveRuleSets).
 */
export function parseLiveParticleRules(data: string | null | undefined): LiveParticleRule[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > PARTICLE_RULES_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (Array.isArray(parsed)) {
    const rules: LiveParticleRule[] = [];
    collectValidatedRules(parsed, new Set<string>(), rules);
    return rules;
  }
  return expandLiveRuleSets(parseLiveRuleSetDocumentValue(parsed).sets);
}

/** The rules that actually act: parsed and enabled. */
export function resolveLiveParticleRules(data: string | null | undefined): LiveParticleRule[] {
  return parseLiveParticleRules(data).filter((rule) => rule.enabled);
}

export function hasEffectiveLiveRules(data: string | null | undefined): boolean {
  return resolveLiveParticleRules(data).length > 0;
}

export function liveRulesHaveAction(
  data: string | null | undefined,
  actionType: LiveParticleRuleAction['type'],
): boolean {
  return resolveLiveParticleRules(data).some((rule) => rule.action.type === actionType);
}

/** Any effective rule whose action the REP consumes. */
export function liveRulesHaveConsumedAction(data: string | null | undefined): boolean {
  return resolveLiveParticleRules(data).some(
    (rule) => LIVE_RULE_CONSUMED_ACTIONS.includes(rule.action.type),
  );
}

/**
 * Whether the REP stands for a live rule list under the given
 * build options: at least one effective rule classifies live
 * with a consumed action (buildRuleEvalFragment non-null).
 * This is the exact predicate the scene's fragment test
 * applies; anything that must stand while the REP stands —
 * above all the attribute bake, whose texture the REP reads
 * through the scene's simAttrTex — resolves it through here
 * so the two can never drift apart. (A live-rules-only config
 * once left the bake unbuilt, the scene suppressed the REP
 * run on the null texture, and live rules silently never
 * evaluated — real-GPU gate finding, C group.)
 */
export function liveRuleEvalStands(
  data: string | null | undefined,
  options: RuleEvalFragmentOptions,
): boolean {
  return buildRuleEvalFragment(resolveLiveParticleRules(data), options) !== null;
}

/** Serialise back to the config string; an empty list is ''. */
export function serializeLiveParticleRules(
  rules: readonly LiveParticleRule[] | null | undefined,
): string {
  if (!rules || rules.length === 0) return '';
  const valid: LiveParticleRule[] = [];
  const seen = new Set<string>();
  for (const raw of rules) {
    if (valid.length >= PARTICLE_RULES_MAX_RULES) break;
    const rule = validateLiveParticleRule(raw);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    valid.push(rule);
  }
  if (valid.length === 0) return '';
  const text = JSON.stringify(valid);
  return text.length > PARTICLE_RULES_MAX_CHARS ? '' : text;
}

/** Default = no live rules at all (the '' state). */
export function isDefaultLiveParticleRules(
  input: string | readonly LiveParticleRule[] | null | undefined,
): boolean {
  if (input === null || input === undefined) return true;
  if (typeof input === 'string') return parseLiveParticleRules(input).length === 0;
  return input.length === 0;
}

let liveRuleIdCounter = 0;
export function createLiveParticleRuleId(): string {
  liveRuleIdCounter += 1;
  return `liverule-${Date.now().toString(36)}-${liveRuleIdCounter.toString(36)}`;
}

/** A fresh, valid, neutral live rule (mirrors createParticleRule). */
export function createLiveParticleRule(): LiveParticleRule {
  return {
    id: createLiveParticleRuleId(),
    enabled: true,
    target: { type: 'all' },
    condition: '',
    action: { type: 'force-gate', force: 'all' },
  };
}

// ---------------------------------------------------------------------------
// Rule sets (slice 1E): hierarchy over the flat list + Black Box
// ---------------------------------------------------------------------------

/**
 * One named bundle of live rules (design section 5, slice
 * 1E). Sets are the upper structure over the flat rule list:
 * the config key accepts EITHER the flat form (a JSON array
 * of rules — the slice 1A/1B format, fully compatible) OR
 * the set form:
 *
 *   { "version": 1, "sets": [ { id, name?, enabled, rules } ] }
 *
 * A flat string is read as a document of one implicit set
 * (LIVE_RULE_FLAT_SET_ID, enabled, unnamed), so both forms
 * share one expansion and one validation discipline.
 */
export interface LiveParticleRuleSet {
  id: string;
  name?: string;
  enabled: boolean;
  rules: LiveParticleRule[];
}

export interface LiveRuleSetDocument {
  sets: LiveParticleRuleSet[];
}

/** The implicit set a flat-form string parses into. */
export const LIVE_RULE_FLAT_SET_ID = 'flat';
/** Cap on the number of sets in one document. */
export const LIVE_RULE_SETS_MAX_SETS = 8;
/** Version of the set form understood by this module. */
export const LIVE_RULE_SETS_FORMAT_VERSION = 1;
/** `kind` tag of a Black Box single-set export payload. */
export const LIVE_RULE_SET_EXPORT_KIND = 'kalokagathia-live-rule-set';

let liveRuleSetIdCounter = 0;
export function createLiveRuleSetId(): string {
  liveRuleSetIdCounter += 1;
  return `liveset-${Date.now().toString(36)}-${liveRuleSetIdCounter.toString(36)}`;
}

/**
 * Validate one raw set value; null = structurally invalid.
 * The discipline is the rule list's own: a set with a bad
 * id, a non-boolean `enabled`, or a non-array `rules` drops
 * wholesale; broken rules inside it drop individually.
 */
export function validateLiveRuleSet(raw: unknown): LiveParticleRuleSet | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !PARTICLE_RULE_ID_RE.test(raw.id)) return null;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return null;
  if (!Array.isArray(raw.rules)) return null;
  const rules: LiveParticleRule[] = [];
  collectValidatedRules(raw.rules, new Set<string>(), rules);
  const set: LiveParticleRuleSet = {
    id: raw.id,
    enabled: raw.enabled === undefined ? true : raw.enabled,
    rules,
  };
  if (typeof raw.name === 'string' && raw.name.trim().length > 0) {
    set.name = raw.name.trim().slice(0, 80);
  }
  return set;
}

/** Parse an already-decoded JSON value into a set document. */
function parseLiveRuleSetDocumentValue(parsed: unknown): LiveRuleSetDocument {
  if (Array.isArray(parsed)) {
    const rules: LiveParticleRule[] = [];
    collectValidatedRules(parsed, new Set<string>(), rules);
    if (rules.length === 0) return { sets: [] };
    return { sets: [{ id: LIVE_RULE_FLAT_SET_ID, enabled: true, rules }] };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.sets)) return { sets: [] };
  if (parsed.version !== undefined && parsed.version !== LIVE_RULE_SETS_FORMAT_VERSION) {
    return { sets: [] };
  }
  const sets: LiveParticleRuleSet[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.sets) {
    if (sets.length >= LIVE_RULE_SETS_MAX_SETS) break;
    const set = validateLiveRuleSet(raw);
    if (!set) continue;
    if (seen.has(set.id)) continue;
    seen.add(set.id);
    sets.push(set);
  }
  return { sets };
}

/**
 * Parse a config string (either form) into its set
 * document, preserving the hierarchy. Never throws; broken
 * input yields an empty document.
 */
export function parseLiveRuleSetDocument(
  data: string | null | undefined,
): LiveRuleSetDocument {
  if (typeof data !== 'string' || data.length === 0) return { sets: [] };
  if (data.length > PARTICLE_RULES_MAX_CHARS) return { sets: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { sets: [] };
  }
  return parseLiveRuleSetDocumentValue(parsed);
}

/**
 * Expand a set document to the flat evaluation view. The
 * order rule is fixed: enabled sets in document order,
 * rules in set order; a disabled set contributes nothing;
 * rule ids resolve first-wins across the whole expansion;
 * the global rule cap (16) applies to the expansion.
 * Disabled RULES stay in the expansion (parse semantics —
 * resolveLiveParticleRules filters them), exactly as in the
 * flat form.
 */
export function expandLiveRuleSets(
  sets: readonly LiveParticleRuleSet[] | null | undefined,
): LiveParticleRule[] {
  const out: LiveParticleRule[] = [];
  if (!sets) return out;
  const seen = new Set<string>();
  for (const set of sets) {
    if (out.length >= PARTICLE_RULES_MAX_RULES) break;
    if (!set || set.enabled === false) continue;
    collectValidatedRules(set.rules ?? [], seen, out);
  }
  return out;
}

/**
 * Serialise a set document back to the config string. A
 * document that is exactly the implicit flat set (one set,
 * LIVE_RULE_FLAT_SET_ID, enabled, unnamed) serialises in
 * the flat form, so existing flat strings round-trip
 * byte-identically; anything else uses the set form. An
 * empty document is ''.
 */
export function serializeLiveRuleSetDocument(
  doc: LiveRuleSetDocument | null | undefined,
): string {
  if (!doc) return '';
  const sets: LiveParticleRuleSet[] = [];
  const seen = new Set<string>();
  for (const raw of doc.sets ?? []) {
    if (sets.length >= LIVE_RULE_SETS_MAX_SETS) break;
    const set = validateLiveRuleSet(raw);
    if (!set) continue;
    if (seen.has(set.id)) continue;
    seen.add(set.id);
    sets.push(set);
  }
  if (sets.length === 0) return '';
  const only = sets[0];
  if (
    sets.length === 1
    && only.id === LIVE_RULE_FLAT_SET_ID
    && only.enabled
    && only.name === undefined
  ) {
    return serializeLiveParticleRules(only.rules);
  }
  const text = JSON.stringify({ version: LIVE_RULE_SETS_FORMAT_VERSION, sets });
  return text.length > PARTICLE_RULES_MAX_CHARS ? '' : text;
}

// ---------------------------------------------------------------------------
// Black Box (slice 1E): single-set export / import
// ---------------------------------------------------------------------------

/** The standalone payload exportLiveRuleSet produces. */
export interface LiveRuleSetExport {
  kind: typeof LIVE_RULE_SET_EXPORT_KIND;
  version: number;
  set: LiveParticleRuleSet;
}

/**
 * Export one set as a standalone Black Box payload (a
 * tagged JSON string a user can save, share and re-import).
 * An invalid set exports as ''.
 */
export function exportLiveRuleSet(set: LiveParticleRuleSet | null | undefined): string {
  if (!set) return '';
  const valid = validateLiveRuleSet(set);
  if (!valid) return '';
  const payload: LiveRuleSetExport = {
    kind: LIVE_RULE_SET_EXPORT_KIND,
    version: LIVE_RULE_SETS_FORMAT_VERSION,
    set: valid,
  };
  const text = JSON.stringify(payload);
  return text.length > PARTICLE_RULES_MAX_CHARS ? '' : text;
}

/**
 * Import a Black Box payload produced by exportLiveRuleSet.
 * Returns null for anything that is not a well-formed
 * payload of the current kind / version; a structurally
 * invalid set is null, while broken rules inside a valid
 * set drop individually (the usual discipline).
 *
 * Id reassignment (fixed rule): a rule id that collides
 * with an existing rule id (the caller passes the ids
 * already in use) is replaced with a fresh id; ids that do
 * not collide are kept unchanged. The set's own id follows
 * the same rule against the existing set ids.
 */
export function importLiveRuleSet(
  text: string | null | undefined,
  existing?: { rules?: readonly string[]; sets?: readonly string[] },
): LiveParticleRuleSet | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  if (text.length > PARTICLE_RULES_MAX_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.kind !== LIVE_RULE_SET_EXPORT_KIND) return null;
  if (parsed.version !== LIVE_RULE_SETS_FORMAT_VERSION) return null;
  const set = validateLiveRuleSet(parsed.set);
  if (!set) return null;
  const takenRules = new Set<string>(existing?.rules ?? []);
  const rules = set.rules.map((rule) => {
    if (!takenRules.has(rule.id)) {
      takenRules.add(rule.id);
      return rule;
    }
    let fresh = createLiveParticleRuleId();
    while (takenRules.has(fresh)) fresh = createLiveParticleRuleId();
    takenRules.add(fresh);
    return { ...rule, id: fresh };
  });
  let setId = set.id;
  const takenSets = new Set<string>(existing?.sets ?? []);
  if (takenSets.has(setId)) {
    do {
      setId = createLiveRuleSetId();
    } while (takenSets.has(setId));
  }
  return { ...set, id: setId, rules };
}

// ---------------------------------------------------------------------------
// Condition variables and the live / baked-fallback classification
// ---------------------------------------------------------------------------

/**
 * The variable names a live condition may use: G10's set plus
 * `state` and `den` (design section 3). x / t need no entry —
 * the expression parser reserves them itself.
 */
export function liveRuleConditionVariables(
  names: readonly string[],
  names2: readonly string[],
  aggregateBindings?: readonly LiveAggregateBindingLike[],
): string[] {
  const vars = new Set<string>();
  if (aggregateBindings) {
    for (const name of liveAggregateVariableNames(aggregateBindings)) vars.add(name);
  }
  for (const name of [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)]) {
    vars.add(name.toLowerCase());
  }
  for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) vars.add(`slot${slot}`);
  vars.add('g');
  vars.add('vel');
  vars.add('age');
  vars.add('rad');
  vars.add('state');
  vars.add('stateage');
  vars.add('wasrespawned');
  vars.add('sdf');
  vars.add('hit');
  vars.add('hits');
  vars.add('prey');
  vars.add('pred');
  vars.add('predhold');
  vars.add('predage');
  vars.add(DENSITY_VAR_NAME);
  return [...vars];
}

export type LiveRuleRoute = 'live' | 'baked-fallback' | 'never';

export interface LiveRuleClassification {
  rule: LiveParticleRule;
  route: LiveRuleRoute;
  /** Machine-readable reason; '' for a plain live route. */
  reason: string;
  /** Compiled condition AST (null = always true, or never). */
  conditionAst: CompiledAst | null;
  /**
   * Layer 1 WP2 phase B1, set-attr rules only: the writable
   * slot (0..3) the action's channel name resolved to, and
   * the compiled value-expression AST. Both stay null for
   * every other action kind and for set-attr rules whose
   * action did not resolve (route 'never'). Consumed by the
   * CPU twin and buildRuleAttrWriteFragment.
   */
  setAttrSlot?: number | null;
  setAttrExprAst?: CompiledAst | null;
  /** U7-7 P-3: the group-read variables the condition
   *  references. Present only while the separated storage
   *  stands and the condition reads at least one. */
  groupReads?: readonly LiveGroupRead[];
}

/**
 * Can the shader twin evaluate this group target live? Only a
 * direct predicate-source group can (design section 6):
 * snapshot / composite sources are CPU data, so their members
 * are fixed at bake time and the rule falls back to the baked
 * approximation (frame-0 evaluation) instead.
 */
export function liveGroupTargetShaderResolvable(
  groupDefs: readonly GpgpuGroupDef[],
  id: string,
): boolean {
  const def = groupDefs.find((d) => d.id === id);
  return !!def && def.source.kind === 'predicate';
}

/**
 * Classify every effective rule (design sections 2/3/6):
 *
 *  - 'never': the condition does not compile in the
 *    expression language at all — the G10 discipline (kept,
 *    never matches, on either route).
 *  - 'baked-fallback': the rule is meaningful but cannot be
 *    evaluated live in slice 1A — its condition has no
 *    faithful GLSL form, it reads `den` while the density
 *    pass is not running, or its group target is not
 *    shader-resolvable. The caller approximates it with the
 *    baked (frame-0) evaluation instead of dropping it.
 *    Exception (slice 1D-3): spawn rules never take this
 *    route — the baked grammar cannot spawn, so a spawn rule
 *    that cannot go live resolves to 'never' instead.
 *    Exception (layer 1 WP2 phase B1): set-attr rules never
 *    take this route either — the baked grammar cannot write
 *    attributes — and they carry their own action checks
 *    (channel resolution, value-expression compilation and
 *    attribute-write-pass representability, below).
 *  - 'live': the REP evaluates it every evaluation frame.
 */
export function classifyLiveRules(
  rules: readonly LiveParticleRule[],
  options: {
    names: readonly string[];
    names2: readonly string[];
    groupDefs?: readonly GpgpuGroupDef[];
    densityAvailable?: boolean;
    aggregateBindings?: readonly LiveAggregateBindingLike[];
    aggregatesAvailable?: boolean;
    /** U7-7 P-3: the separated state / group storage stands,
     *  so conditions may read the group. */
    groupSplit?: boolean;
  },
): LiveRuleClassification[] {
  const extraVars = liveRuleConditionVariables(options.names, options.names2, options.aggregateBindings);
  const aggResolve = options.aggregateBindings
    ? liveAggregateGlslResolver(options.aggregateBindings)
    : null;
  const groupDefs = options.groupDefs ?? [];
  return rules.filter((rule) => rule.enabled).map((rule) => {
    let conditionAst: CompiledAst | null = null;
    // U7-7 P-3: the group has a storage of its own only in
    // the separated form. In the shared form a group read
    // stays what it always was — a name the grammar does
    // not know, so the rule never matches — and the reason
    // names the missing setting instead of a bare compile
    // failure.
    const groupReads = liveGroupReadsInText(rule.condition, options.names, options.names2);
    const splitReads = options.groupSplit ? groupReads : [];
    if (rule.condition.trim().length > 0) {
      const result = compileExpression(
        rule.condition,
        splitReads.length > 0 ? [...extraVars, ...splitReads.map((read) => read.varName)] : extraVars,
      );
      if (!result.ok) {
        return {
          rule,
          route: 'never' as const,
          reason: groupReads.length > 0 && !options.groupSplit
            ? 'group-read-requires-split'
            : 'condition-uncompilable',
          conditionAst: null,
        };
      }
      conditionAst = result.ast;
      if (!options.groupSplit && astReferencesVariable(conditionAst, 'stateage')) {
        return { rule, route: 'never', reason: 'stateage-requires-split', conditionAst: null };
      }
    }
    // Slice 1D-3: a spawn rule is LIVE-ONLY (design
    // STAGE1_1D_SPAWN_DESIGN.md section 4). The baked grammar
    // has no spawn action to approximate it with, so every
    // would-be baked fallback resolves to 'never' (kept,
    // never matches) with the underlying reason preserved
    // behind the spawn-live-only- prefix.
    // Layer 1 WP2 phase B1: a set-attr rule is LIVE-ONLY by
    // the same argument — the baked grammar has no attribute
    // write to approximate it with — so its would-be baked
    // fallbacks resolve to 'never' behind the
    // set-attr-live-only- prefix.
    const fallback = (reason: string): LiveRuleClassification => (rule.action.type === 'spawn'
      ? { rule, route: 'never', reason: `spawn-live-only-${reason}`, conditionAst: null }
      : rule.action.type === 'set-attr'
        ? { rule, route: 'never', reason: `set-attr-live-only-${reason}`, conditionAst: null }
        : { rule, route: 'baked-fallback', reason, conditionAst });
    // Layer 1 WP2 phase B1: resolve the set-attr action
    // itself. The channel name resolves through the shared
    // name rule (resolveAttrNameSlot — first match across
    // both name sets, reserved names unresolvable); only the
    // writable slots 0..3 may be written (the ext slots 4..7
    // are read-only inputs everywhere in the grammar). The
    // value expression compiles in the live condition
    // variable set.
    let setAttrSlot: number | null = null;
    let setAttrExprAst: CompiledAst | null = null;
    if (rule.action.type === 'set-attr') {
      const resolved = resolveAttrNameSlot(rule.action.slot, options.names, options.names2);
      if (resolved < 0) {
        return { rule, route: 'never', reason: 'set-attr-unknown-channel', conditionAst: null };
      }
      if (resolved >= ATTR_SLOT_COUNT) {
        return { rule, route: 'never', reason: 'set-attr-ext-read-only', conditionAst: null };
      }
      const compiledExpr = compileExpression(rule.action.expr, extraVars);
      if (!compiledExpr.ok) {
        return { rule, route: 'never', reason: 'set-attr-live-only-expr-uncompilable', conditionAst: null };
      }
      setAttrSlot = resolved;
      setAttrExprAst = compiledExpr.ast;
    }
    if (rule.target.type === 'group' && !liveGroupTargetShaderResolvable(groupDefs, rule.target.id)) {
      return fallback('group-not-shader-resolvable');
    }
    if (conditionAst && astUsesDensityVar(conditionAst) && !options.densityAvailable) {
      return fallback('den-without-density-pass');
    }
    if (conditionAst && options.aggregateBindings
      && astUsesAggregateVar(conditionAst, options.aggregateBindings)
      && !options.aggregatesAvailable) {
      return fallback('agg-without-supply');
    }
    if (conditionAst) {
      const glsl = liveConditionGlsl(conditionAst, 'tgt', options.names, options.names2,
        splitReads.length > 0
          ? (name) => (splitReads.some((read) => read.varName === name) ? '0.0' : aggResolve?.(name) ?? null)
          : aggResolve);
      if (glsl === null) {
        return fallback('glsl-unrepresentable');
      }
    }
    if (rule.action.type === 'set-attr' && setAttrExprAst) {
      // The attribute-write pass re-derives the match itself
      // from the bindings it owns (src / src2 / pos / vel /
      // den): the condition AND the value expression must
      // have a GLSL form in THAT pass too — a variable with
      // no home there (state / sdf / hit / hits / prey /
      // pred / predhold / predage) makes the rule 'never',
      // even though the REP could have evaluated the
      // condition.
      // WP28 stage 3: aggregate variables had no supply
      // in the attribute-write pass (it re-derives the
      // match from its own bindings), so a set-attr rule
      // reading one — in its condition or its value —
      // fell back even while the REP supply ran.
      // WP28-S3-S2: the write pass now carries the same
      // supply (uAggData, bound from the same held
      // vectors as the REP's), so the fallback remains
      // only while the supply itself does not run. (The
      // condition half is also covered by the general
      // gate above; this one covers the value expression.)
      if (options.aggregateBindings && !options.aggregatesAvailable
        && ((conditionAst && astUsesAggregateVar(conditionAst, options.aggregateBindings))
          || astUsesAggregateVar(setAttrExprAst, options.aggregateBindings))) {
        return fallback('agg-without-supply');
      }
      if (conditionAst && liveAttrWriteGlsl(conditionAst, 'tgt', options.names, options.names2, aggResolve) === null) {
        return fallback('glsl-unrepresentable');
      }
      if (liveAttrWriteGlsl(setAttrExprAst, 'tgt', options.names, options.names2, aggResolve) === null) {
        return fallback('glsl-unrepresentable');
      }
    }
    return {
      rule, route: 'live' as const, reason: '', conditionAst, setAttrSlot, setAttrExprAst,
      ...(splitReads.length > 0 ? { groupReads: splitReads } : {}),
    };
  });
}

/**
 * Does a compiled live condition read the contact variables
 * (`hit` / `hits`)? The contact pass (components/
 * gpgpuContactPass.ts) stands only while this is true for at
 * least one live rule — the same conditional-supply
 * discipline as `den` / `sdf`. The variables are always
 * GLSL-representable (they sample the contact target), so
 * they never force a baked fallback; while the contact pass
 * is resolved off by a solver configuration the sampled
 * values are 0 (see STAGE1_HIT_IMPL_RECORD.md).
 */
export function liveConditionUsesContactVars(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 'hit') || astReferencesVariable(ast, 'hits');
}

/**
 * Does a compiled live condition read the neighbourhood
 * variables (`prey` / `pred`, stage 2 slice B6)? The REP
 * emits its stride-sampling supply block only while this is
 * true for at least one live rule — the same conditional-
 * supply discipline as `hit` / `hits`. The variables are
 * always GLSL-representable (they sample the position
 * texture the REP already binds), so they never force a
 * baked fallback; they have no WGSL home, so a rule reading
 * them is not WGSL-coverable (see liveConditionWgsl).
 */
export function liveConditionUsesPredationVars(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 'prey') || astReferencesVariable(ast, 'pred');
}

/**
 * Does a compiled live condition read the predation
 * follow-up variables (`predhold` / `predage`, stage 2 B6
 * follow-up)? The hold pass stands only while predhold is
 * read by at least one live rule, and the REP emits the
 * predage supply line only while predage is read — the same
 * conditional-supply discipline as `hit` / `hits`. Both are
 * always GLSL-representable and have no WGSL home (see
 * liveConditionWgsl).
 */
export function liveConditionUsesPredholdVar(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 'predhold');
}

export function liveConditionUsesPredageVar(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 'predage');
}

// ---------------------------------------------------------------------------
// GLSL generation for one live condition
// ---------------------------------------------------------------------------

/** GLSL float literal: always a decimal point or an exponent. */
function fmtNum(value: number): string {
  if (!Number.isFinite(value)) return '0.0';
  const raw = String(value);
  return /[.eE]/.test(raw) ? raw : `${raw}.0`;
}

function slotLocal(slot: number): string {
  return slot < 4 ? `v${slot}` : `w${slot - 4}`;
}

/**
 * Emit the GLSL for one compiled live condition, or null when
 * a variable has no live GLSL home. `targetLocal` is the name
 * of the float local holding this rule's target membership
 * (g / x read it). Slot locals follow the dyn pass's layout:
 * v0..v3 from the attribute texture, w0..w3 from the ext
 * texture.
 */
export function liveConditionGlsl(
  ast: CompiledAst,
  targetLocal: string,
  names: readonly string[],
  names2: readonly string[],
  aggResolve?: ((name: string) => string | null) | null,
): string | null {
  const lowerNames = [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)]
    .map((name) => name.toLowerCase());
  const slotByName = new Map<string, number>();
  for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    const key = lowerNames[slot];
    if (!slotByName.has(key)) slotByName.set(key, slot);
  }
  return astToGlsl(ast, (name) => {
    if (name === 'x' || name === 'g') return targetLocal;
    if (name === 't') return 'uTime';
    if (name === 'state') return 'prevState';
    if (name === 'stateage') return 'simStateAge';
    if (name === 'wasrespawned') return 'simRespawn';
    if (name === 'sdf') return 'simSdf';
    if (name === 'hit') return 'simHit';
    if (name === 'hits') return 'simHits';
    if (name === 'prey') return 'simPrey';
    if (name === 'pred') return 'simPred';
    if (name === 'predhold') return 'simPredHold';
    if (name === 'predage') return 'simPredAge';
    const sim = simVarToGlsl(name);
    if (sim !== null) return sim;
    if (aggResolve) {
      const agg = aggResolve(name);
      if (agg !== null) return agg;
    }
    if (/^slot[0-7]$/.test(name)) return slotLocal(Number(name.slice(4)));
    const target = slotByName.get(name);
    return target === undefined ? null : slotLocal(target);
  });
}

/**
 * Emit the GLSL for one compiled expression (a set-attr
 * rule's condition or value expression) in the ATTRIBUTE-
 * WRITE pass, or null when a variable has no home there.
 * The write pass runs through GpgpuAttrDynPass, whose
 * bindings are the final attribute texture (uSrc), the ext
 * texture (uSrc2) and the extra bindings (pos / vel / den) —
 * so slot values, the sim variables and `den` resolve
 * exactly as in liveConditionGlsl, but the REP-supplied
 * variables (state / sdf / hit / hits / prey / pred /
 * predhold / predage) have no supply and make the
 * expression unrepresentable here. `x` / `g` read the
 * rule's own target membership, as in a condition.
 * Aggregate variables resolve through the optional
 * resolver, exactly as in liveConditionGlsl: since
 * WP28-S3-S2 the write pass carries the aggregate supply
 * (uAggData) of its own.
 */
export function liveAttrWriteGlsl(
  ast: CompiledAst,
  targetLocal: string,
  names: readonly string[],
  names2: readonly string[],
  aggResolve?: ((name: string) => string | null) | null,
): string | null {
  const lowerNames = [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)]
    .map((name) => name.toLowerCase());
  const slotByName = new Map<string, number>();
  for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    const key = lowerNames[slot];
    if (!slotByName.has(key)) slotByName.set(key, slot);
  }
  return astToGlsl(ast, (name) => {
    if (name === 'x' || name === 'g') return targetLocal;
    if (name === 't') return 'uTime';
    if (name === 'state' || name === 'stateage' || name === 'wasrespawned' || name === 'sdf' || name === 'hit' || name === 'hits'
      || name === 'prey' || name === 'pred' || name === 'predhold' || name === 'predage') {
      return null;
    }
    const sim = simVarToGlsl(name);
    if (sim !== null) return sim;
    if (aggResolve) {
      const agg = aggResolve(name);
      if (agg !== null) return agg;
    }
    if (/^slot[0-7]$/.test(name)) return slotLocal(Number(name.slice(4)));
    const target = slotByName.get(name);
    return target === undefined ? null : slotLocal(target);
  });
}

function targetGlsl(
  target: ParticleRuleTarget,
  groupDefs: readonly GpgpuGroupDef[],
): string {
  if (target.type === 'all') return '1.0';
  if (target.type === 'predicate') {
    const mode = { below: 0, above: 1, band: 2 }[target.mode];
    return `kaloGroupMembership(kaloAttrChannel(attrData, ${target.slot}), ${mode}, ${fmtNum(target.low)}, ${fmtNum(target.high)}, ${target.invert ? 'true' : 'false'})`;
  }
  const def = groupDefs.find((d) => d.id === target.id);
  if (def && def.source.kind === 'predicate') {
    const p = def.source.predicate;
    const mode = { below: 0, above: 1, band: 2 }[p.mode];
    return `kaloGroupMembership(kaloAttrChannel(attrData, ${p.slot}), ${mode}, ${fmtNum(p.low)}, ${fmtNum(p.high)}, ${p.invert ? 'true' : 'false'})`;
  }
  return '0.0'; // unreachable for live-classified rules
}

// ---------------------------------------------------------------------------
// REP fragment builder
// ---------------------------------------------------------------------------

/**
 * Analytic SDF support (slice 1B): a verbatim port of the
 * velocity pass's abSdfDistance (components/
 * gpgpuShaderSimulationVelocityHelpers.ts) and its gyroid
 * helper, renamed so the REP fragment stays self-contained.
 * The uniform bundle is the velocity pass's own SDF bundle,
 * supplied to the REP as well (components/gpgpuRuleEvalPass.ts
 * bindings). Emitted only when a live condition reads `sdf`,
 * under the same conditional-emission discipline as sim / den.
 * While uSdfEnabled is false the caller local reads +1e6.
 */
const REP_SDF_UNIFORM_LINES: readonly string[] = [
  'uniform bool uSdfEnabled;',
  'uniform int uSdfShape;',
  'uniform float uSdfX;',
  'uniform float uSdfY;',
  'uniform float uSdfZ;',
  'uniform float uSdfSize;',
];
const REP_SDF_FUNCTION_LINES: readonly string[] = [
  'float repGyroidField(vec3 p, vec3 sc, float size) {',
  '  vec3 q = (p - sc) * (3.14159265 / max(size, 1.0));',
  '  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);',
  '}',
  'float repSdfDistance(vec3 p) {',
  '  vec3 sc = vec3(uSdfX, uSdfY, uSdfZ);',
  '  vec3 d = p - sc;',
  '  if (uSdfShape == 0) {',
  '    return length(d) - uSdfSize;',
  '  } else if (uSdfShape == 1) {',
  '    vec3 q = abs(d) - vec3(uSdfSize);',
  '    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);',
  '  } else if (uSdfShape == 2) {',
  '    float ringD = length(d.xz) - uSdfSize;',
  '    return length(vec2(ringD, d.y)) - uSdfSize * 0.35;',
  '  } else if (uSdfShape == 4) {',
  '    return repGyroidField(p, sc, uSdfSize) * uSdfSize * 0.227;',
  '  }',
  '  float yc = clamp(d.y, -uSdfSize, uSdfSize);',
  '  return length(vec3(d.x, d.y - yc, d.z)) - uSdfSize * 0.4;',
  '}',
];

/**
 * Neighbourhood supply (stage 2 slice B6): the REP-side
 * twin of the velocity Particle Life block's stride
 * sampling, renamed so the REP fragment stays self-contained.
 * Species are the plSpecies derivation (the velocity helpers'
 * plHash / plSpecies verbatim, over the shared dmHash11 —
 * lib/gpgpuRandom.ts DM_HASH11_GLSL), the relation is the
 * cyclic chain (prey = (self+1) mod n, predator =
 * (self-1) mod n), and the sample pattern is the velocity
 * block's: 64 stride samples over the texture's linear index
 * space, the sampled texel's 3x3 block around self skipped
 * by the uv-distance test, neighbours counted for
 * 0.001 < distance < uPreyRange. The CPU twin is
 * predationNeighborhood in lib/gpgpuPredation.ts. Emitted
 * only when a live condition reads `prey` / `pred`.
 */
const REP_PREY_UNIFORM_LINES: readonly string[] = [
  'uniform float uPreyTexSizeF;',
  'uniform int uPreySpecies;',
  'uniform float uPreyRange;',
];
export const REP_PREY_FUNCTION_LINES: readonly string[] = [
  'float repHash(float n) {',
  '  return dmHash11(n * 3.71 + 17.17);',
  '}',
  'int repSpecies(vec2 uv) {',
  '  float idx = floor(uv.y * uPreyTexSizeF) * uPreyTexSizeF + floor(uv.x * uPreyTexSizeF);',
  '  float h = repHash(idx + 17.17);',
  '  return int(min(floor(h * float(uPreySpecies)), float(uPreySpecies - 1)));',
  '}',
];
export const REP_PREY_MAIN_LINES: readonly string[] = [
  '  vec3 preySelfPos = texture2D(uPosTex, vUv).xyz;',
  '  int preySelfSpecies = repSpecies(vUv);',
  '  int preyPreySpecies = int(mod(float(preySelfSpecies + 1), float(uPreySpecies)));',
  '  int preyPredSpecies = int(mod(float(preySelfSpecies - 1 + uPreySpecies), float(uPreySpecies)));',
  '  float simPrey = 0.0;',
  '  float simPred = 0.0;',
  '  float preyStride = (uPreyTexSizeF * uPreyTexSizeF) / 64.0;',
  '  for (int i = 0; i < 64; i++) {',
  '    float si = floor(float(i) * preyStride);',
  '    vec2 sUv = (vec2(mod(si, uPreyTexSizeF), floor(si / uPreyTexSizeF)) + 0.5) / uPreyTexSizeF;',
  '    if (length(sUv - vUv) < 1.5 / uPreyTexSizeF) continue;',
  '    vec3 oPos = texture2D(uPosTex, sUv).xyz;',
  '    float d = distance(preySelfPos, oPos);',
  '    if (d < uPreyRange && d > 0.001) {',
  '      int os = repSpecies(sUv);',
  '      if (os == preyPreySpecies) simPrey += 1.0;',
  '      if (os == preyPredSpecies) simPred += 1.0;',
  '    }',
  '  }',
];

/** The carried membership texel, shared by every fragment
 *  that reads or writes the separated storage (U7-7 P-3). */
const MEMBER_PREV_GLSL_LINES: readonly string[] = [
  '  vec4 memberPrev = texture2D(uMemberPrevTex, vUv);',
  '  float prevGroup = floor(memberPrev.g * 255.0 + 0.5);',
];
const MEMBER_PREV_WGSL_LINES: readonly string[] = [
  '  let memberPrev = repPrev[idx + texSizeU * texSizeU];',
  '  let prevGroup = floor(memberPrev.g * 255.0 + 0.5);',
];

// Decide once after all matching writes. A transient change in the middle
// of a step is invisible. Only a matched respawn-aware state action can
// force re-entry when the final state equals the snapshot.
function memberWriteGlsl(age: boolean, pulse: boolean): string {
  const changed = 'memberPrev.a < 0.5 || nextState != prevState' + (pulse ? ' || reentered > 0.5' : '');
  const carry = age ? `(${changed}) ? uTime : memberPrev.b, 1.0` : 'memberPrev.b, memberPrev.a';
  return `  gl_FragColor = vec4(${fmtNum(LIVE_RULE_MASK_FULL_PERMIT)}, nextGroup / 255.0, ${carry});`;
}

/** The name resolver a main-pool GLSL builder hands to
 *  liveConditionGlsl: the aggregate supply, preceded by the
 *  group reads while the separated storage stands. */
function liveConditionResolver(
  live: readonly LiveRuleClassification[],
  options: RuleEvalFragmentOptions,
): ((name: string) => string | null) | null {
  const agg = options.aggregateBindings
    ? liveAggregateGlslResolver(options.aggregateBindings)
    : null;
  if (!options.groupSplit) return agg;
  const group = liveGroupReadResolver(live);
  return (name) => group(name) ?? agg?.(name) ?? null;
}

export interface RuleEvalFragmentOptions {
  names: readonly string[];
  names2: readonly string[];
  groupDefs?: readonly GpgpuGroupDef[];
  densityAvailable?: boolean;
  /** WP28 stage 3: the graph's group-aggregate bindings
   *  (lib/pipelineAggregateSupply.ts collects them; the
   *  structural shape is all this module needs). */
  aggregateBindings?: readonly LiveAggregateBindingLike[];
  /** Whether the aggregate supply actually runs (the
   *  scene supplies values). A rule reading an aggregate
   *  variable classifies live only while this is true,
   *  mirroring `den` / densityAvailable. */
  aggregatesAvailable?: boolean;
  /** U7-7 P-3: separate the state and the group. Absent /
   *  false = the shared form (.g carries both), whose
   *  generated text is unchanged. */
  groupSplit?: boolean;
}

/**
 * The structural minimum of an aggregate binding this
 * module needs: the node's id, its scalar variable name
 * (agg_<id>) and its index in the supply array. The full
 * binding type lives in lib/pipelineAggregateSupply.ts.
 */
export interface LiveAggregateBindingLike {
  nodeId: string;
  varName: string;
  index: number;
}

/** The supply array size; mirrors PIPELINE_AGGREGATE_MAX
 *  in lib/pipelineAggregateSupply.ts. */
export const LIVE_AGGREGATE_MAX = 16;

export const AGG_UNIFORM_LINES: readonly string[] = [
  `uniform vec4 uAggData[${LIVE_AGGREGATE_MAX}];`,
];

/** Every condition variable a binding set exposes. */
export function liveAggregateVariableNames(
  bindings: readonly LiveAggregateBindingLike[],
): string[] {
  const out: string[] = [];
  for (const b of bindings) {
    const san = b.varName.slice('agg_'.length);
    out.push(b.varName, `aggx_${san}`, `aggy_${san}`, `aggz_${san}`);
  }
  return out;
}

/** GLSL resolver for aggregate variables: the scalar reads
 *  the vec4's .x, the centroid components .y/.z/.w. */
export function liveAggregateGlslResolver(
  bindings: readonly LiveAggregateBindingLike[],
): (name: string) => string | null {
  const byName = new Map<string, string>();
  for (const b of bindings) {
    const san = b.varName.slice('agg_'.length);
    byName.set(b.varName, `uAggData[${b.index}].x`);
    byName.set(`aggx_${san}`, `uAggData[${b.index}].y`);
    byName.set(`aggy_${san}`, `uAggData[${b.index}].z`);
    byName.set(`aggz_${san}`, `uAggData[${b.index}].w`);
  }
  return (name) => byName.get(name) ?? null;
}

export function astUsesAggregateVar(
  ast: CompiledAst,
  bindings: readonly LiveAggregateBindingLike[],
): boolean {
  return liveAggregateVariableNames(bindings)
    .some((name) => astReferencesVariable(ast, name));
}

/**
 * Build the rule evaluation pass's fragment shader, or null
 * when the pass must not exist: no effective rule classifies
 * live with a consumed action (force-gate / kill from slice
 * 1A, set-state / set-group from slice 1B).
 * The fragment follows the dyn pass's conditional-emission
 * discipline — the sim / density / ext / sdf / contact
 * sampling lines appear only when a live condition actually
 * reads those variables, so a fragment that uses none of
 * them carries none of them.
 *
 * Output layout (design section 1): .r = the aggregate live
 * mask (section 4 bits — the five G10 permits, kill, the
 * latched true-kill, the fracture pulse, the four
 * extension permits and, slice 1D-3, the spawn pulse on
 * bit 13), .g = the state id after this
 * evaluation's transitions (/255; snapshot semantics — every
 * condition in this evaluation read the state carried in,
 * transitions land in the output and are observed from the
 * next evaluation), .b = this frame's per-rule condition
 * bits (they become the previous-frame bits for the next
 * evaluation), .a = the display override (slice 1C): 0 = no
 * override, otherwise 1 + the size of the last matching
 * display rule.
 */
export function buildRuleEvalFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  return buildRuleEvalPart(rulesInput, options, 'rep');
}

/**
 * U7-7 P-3: the membership fragment — the REP fragment's
 * sibling, writing the membership texel (layout above) from
 * the same matches. Null unless the separated storage is
 * selected and the REP itself stands. Both fragments run
 * against the same previous pair.
 */
export function buildRuleEvalMemberFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  return options.groupSplit ? buildRuleEvalPart(rulesInput, options, 'member') : null;
}

function buildRuleEvalPart(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
  part: 'rep' | 'member',
): string | null {
  const split = options.groupSplit === true;
  const classified = classifyLiveRules(rulesInput, options);
  const live = classified.filter((entry) => entry.route === 'live');
  const consumed = live.filter((entry) => LIVE_RULE_CONSUMED_ACTIONS.includes(entry.rule.action.type));
  if (consumed.length === 0) return null;

  let usesSim = false;
  let usesDen = false;
  let usesExt = false;
  let usesSdf = false;
  let usesHit = false;
  let usesPrey = false;
  let usesPredHold = false;
  let usesPredAge = false;
  let usesAgg = false;
  const pulse = live.some(readsRespawn);
  const age = live.some(readsStateAge) || (split && pulse);
  const usesGroup = age || part === 'member' || live.some(liveEntryReadsGroup);
  const aggResolve = liveConditionResolver(live, options);
  for (const entry of live) {
    if (!entry.conditionAst) continue;
    if (astUsesSimVar(entry.conditionAst)) usesSim = true;
    if (astUsesDensityVar(entry.conditionAst)) usesDen = true;
    if (options.aggregateBindings && astUsesAggregateVar(entry.conditionAst, options.aggregateBindings)) usesAgg = true;
    if (astReferencesVariable(entry.conditionAst, 'sdf')) usesSdf = true;
    if (liveConditionUsesContactVars(entry.conditionAst)) usesHit = true;
    if (liveConditionUsesPredationVars(entry.conditionAst)) usesPrey = true;
    if (liveConditionUsesPredholdVar(entry.conditionAst)) usesPredHold = true;
    if (liveConditionUsesPredageVar(entry.conditionAst)) usesPredAge = true;
    for (let slot = 4; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
      if (astReferencesVariable(entry.conditionAst, `slot${slot}`)) usesExt = true;
    }
    const lowerNames = [...normalizeAttrNames(options.names), ...normalizeAttrNames2(options.names2)]
      .map((name) => name.toLowerCase());
    for (let slot = 4; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
      if (astReferencesVariable(entry.conditionAst, lowerNames[slot])) usesExt = true;
    }
  }

  // U7-1 EVENT-SCOPE (S-1): permit semantics are SCOPED.
  // A force-gate rule touches only the particles inside
  // its scope — its target, narrowed by the state binding
  // of its condition (liveRuleStateScope). Per force, the
  // fragment accumulates scope (any gate rule whose scope
  // covers this particle) and permit (any covering rule
  // that matched); the force is denied only when the
  // particle is in scope and no covering rule permitted
  // it. A particle outside every gate rule's scope keeps
  // the permit it already had — the pre-S-1 form denied
  // the force to every non-matching particle in the
  // scene, so a state-prefixed gate removed the force from
  // particles the event never bound. With no state-bound
  // gate the result is bit-identical to the legacy form.
  const blocks: string[] = [];
  live.forEach((entry, index) => {
    const { rule } = entry;
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  float ${tgt} = ${targetGlsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const glsl = liveConditionGlsl(entry.conditionAst, tgt, options.names, options.names2, aggResolve);
      if (glsl === null) return; // classified live above; defensive
      lines.push(`  float cond${index} = ${glsl};`);
      lines.push(`  float ${matched} = (${tgt} > 0.5 && cond${index} == cond${index} && abs(cond${index}) < 1.0e30 && cond${index} != 0.0) ? 1.0 : 0.0;`);
    } else {
      lines.push(`  float ${matched} = (${tgt} > 0.5) ? 1.0 : 0.0;`);
    }
    if (index < 8) lines.push(`  condBits += ${matched} * ${fmtNum(2 ** index)};`);
    if (rule.action.type === 'force-gate') {
      const forces: readonly string[] = rule.action.force === 'all' ? FORCE_NAMES : [rule.action.force];
      lines.push(`  float scope${index} = ${forceGateScopeGlsl(entry.conditionAst, tgt)};`);
      for (const name of forces) {
        const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
        lines.push(`  fgScope${cap} = max(fgScope${cap}, scope${index});`);
        lines.push(`  fgPermit${cap} = max(fgPermit${cap}, ${matched});`);
      }
    } else if (rule.action.type === 'kill') {
      lines.push(`  liveKill = max(liveKill, ${matched});`);
    } else if (rule.action.type === 'true-kill') {
      lines.push(`  liveTrueKill = max(liveTrueKill, ${matched});`);
    } else if (rule.action.type === 'fracture') {
      lines.push(`  liveFracture = max(liveFracture, ${matched});`);
    } else if (rule.action.type === 'spawn') {
      // Slice 1D-3: the spawn pulse (bit 13) — stands only
      // in the evaluations whose rule matches, like the
      // fracture pulse; the Aux ruleSpawn mode samples it.
      lines.push(`  liveSpawn = max(liveSpawn, ${matched});`);
    } else if (rule.action.type === 'display') {
      // Last matching display rule wins (rule order), like
      // the state transitions. The .a encoding is 1 + size
      // so 0 stays free for "no override".
      lines.push(`  liveDisplay = (${matched} > 0.5) ? ${fmtNum(1 + rule.action.size)} : liveDisplay;`);
    } else if (rule.action.type === 'set-state') {
      // Snapshot semantics: the write lands in nextState
      // only; conditions in this evaluation keep reading
      // prevState. Later matching transitions overwrite
      // earlier ones (rule order, last wins).
      lines.push(`  nextState = (${matched} > 0.5) ? ${fmtNum(rule.action.state)} : nextState;`);
      if (age && readsRespawn(entry)) lines.push(`  reentered = max(reentered, ${matched});`);
    } else if (rule.action.type === 'set-group') {
      const proxy = liveGroupStateValue(live.map((e) => e.rule), rule.action.id);
      if (!split) {
        lines.push(`  nextState = (${matched} > 0.5) ? ${fmtNum(proxy)} : nextState;`);
      } else if (part === 'member') {
        lines.push(`  nextGroup = (${matched} > 0.5) ? ${fmtNum(proxy)} : nextGroup;`);
      }
    } else if (rule.action.type === 'switch') {
      // RULE-SWITCH-GPU: the pin latch — a matched switch
      // action overwrites the carried state in rule order
      // (last wins; a release travels the same path,
      // unlike the true-kill latch below).
      lines.push(`  livePinned = (${matched} > 0.5) ? ${rule.action.pinned ? '1.0' : '0.0'} : livePinned;`);
    }
    blocks.push(lines.join('\n'));
  });

  // S-1 scoped permits: per-force scope / permit
  // accumulators, resolved into the permit locals after
  // the rule blocks (fgFinal below).
  const fgCapNames = [...FORCE_NAMES, ...EXT_FORCE_NAMES, 'custom', 'meander'];
  const fgInit = fgCapNames.flatMap((name) => {
    const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
    return [
      `  float fgScope${cap} = 0.0;`,
      `  float fgPermit${cap} = 0.0;`,
    ];
  });
  const fgFinal = fgCapNames.map((name) => {
    const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
    return `  float fg${cap} = (fgScope${cap} > 0.5 && fgPermit${cap} < 0.5) ? 0.0 : 1.0;`;
  });
  const maskTerms = [
    ...FORCE_NAMES.map((name) => {
      const local = `fg${name[0].toUpperCase()}${name.slice(1)}`;
      return `${local} * ${fmtNum(LIVE_RULE_FORCE_BITS[name])}`;
    }),
    ...EXT_FORCE_NAMES.map((name) => {
      const local = `fg${name[0].toUpperCase()}${name.slice(1)}`;
      return `${local} * ${fmtNum(LIVE_RULE_EXT_FORCE_BITS[name])}`;
    }),
    `fgCustom * ${fmtNum(LIVE_RULE_CUSTOM_FORCE_BIT)}`,
    `fgMeander * ${fmtNum(LIVE_RULE_MEANDER_FORCE_BIT)}`,
  ];

  return [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uAttrTex;',
    ...(usesExt ? ['uniform sampler2D uExtTex;'] : []),
    ...(usesSim ? ATTR_SIM_UNIFORM_LINES : []),
    ...(usesSdf && !usesSim ? ['uniform sampler2D uPosTex;'] : []),
    ...(usesDen ? ATTR_DEN_UNIFORM_LINES : []),
    ...(usesAgg ? AGG_UNIFORM_LINES : []),
    ...(usesSdf ? REP_SDF_UNIFORM_LINES : []),
    ...(usesPrey && !usesSim && !usesSdf ? ['uniform sampler2D uPosTex;'] : []),
    ...(usesPrey ? REP_PREY_UNIFORM_LINES : []),
    'uniform sampler2D uPrevTex;',
    ...(split ? ['uniform float uPrevYScale;'] : []),
    ...(usesGroup ? ['uniform sampler2D uMemberPrevTex;'] : []),
    ...(pulse ? ['uniform sampler2D uRespawnTex;', 'uniform float uRespawnEnabled;'] : []),
    ...(usesHit ? ['uniform sampler2D uHitTex;'] : []),
    ...(usesPredHold ? ['uniform sampler2D uPredHoldTex;'] : []),
    ...(usesPredAge ? ['uniform float uPredActivationTime;'] : []),
    'uniform float uTime;',
    'float kaloAttrChannel(vec4 a, int slot) {',
    '  if (slot == 0) return a.r;',
    '  if (slot == 1) return a.g;',
    '  if (slot == 2) return a.b;',
    '  return a.a;',
    '}',
    'float kaloGroupMembership(float av, int mode, float low, float high, bool invert) {',
    '  float m;',
    '  if (mode == 0) m = step(av, high);',
    '  else if (mode == 1) m = step(low, av);',
    '  else m = step(low, av) * step(av, high);',
    '  return invert ? 1.0 - m : m;',
    '}',
    ...(usesSdf ? REP_SDF_FUNCTION_LINES : []),
    ...(usesPrey ? [DM_HASH11_GLSL.trimEnd()] : []),
    ...(usesPrey ? REP_PREY_FUNCTION_LINES : []),
    'void main() {',
    '  vec4 attrData = texture2D(uAttrTex, vUv);',
    '  float v0 = attrData.r;',
    '  float v1 = attrData.g;',
    '  float v2 = attrData.b;',
    '  float v3 = attrData.a;',
    ...(usesExt ? [
      '  vec4 extData = texture2D(uExtTex, vUv);',
      '  float w0 = extData.r;',
      '  float w1 = extData.g;',
      '  float w2 = extData.b;',
      '  float w3 = extData.a;',
    ] : []),
    ...(usesSim ? ATTR_SIM_MAIN_LINES : []),
    ...(usesDen ? ATTR_DEN_MAIN_LINES : []),
    ...(usesSdf && !usesSim ? ['  vec4 simPos = texture2D(uPosTex, vUv);'] : []),
    ...(usesSdf ? ['  float simSdf = uSdfEnabled ? repSdfDistance(simPos.xyz) : 1.0e6;'] : []),
    prevTexReadGlsl(split),
    '  float prevState = floor(prev.g * 255.0 + 0.5);',
    ...(usesGroup ? MEMBER_PREV_GLSL_LINES : []),
    ...(age ? ['  float simStateAge = memberPrev.a > 0.5 ? max(0.0, uTime - memberPrev.b) : 0.0;'] : []),
    ...(pulse ? ['  float simRespawn = uRespawnEnabled * texture2D(uRespawnTex, vUv).r;'] : []),
    ...(usesHit ? [
      '  vec4 hitData = texture2D(uHitTex, vUv);',
      '  float simHits = hitData.r;',
      '  float simHit = hitData.g;',
    ] : []),
    ...(usesPredHold ? [
      '  float simPredHold = texture2D(uPredHoldTex, vUv).r;',
    ] : []),
    ...(usesPredAge ? [
      '  float simPredAge = uTime - uPredActivationTime;',
    ] : []),
    ...(usesPrey ? REP_PREY_MAIN_LINES : []),
    '  float nextState = prevState;',
    ...(age && pulse ? ['  float reentered = 0.0;'] : []),
    ...(part === 'member' ? ['  float nextGroup = prevGroup;'] : []),
    ...fgInit,
    '  float liveKill = 0.0;',
    '  float liveTrueKill = 0.0;',
    '  float liveFracture = 0.0;',
    '  float liveSpawn = 0.0;',
    '  float liveDisplay = 0.0;',
    // The pin latch (RULE-SWITCH-GPU) starts from the
    // previous output's bit 15 — the carried state (the
    // full-permit initial state has it 0 = unpinned).
    `  float livePinned = mod(floor(prev.r / ${fmtNum(LIVE_RULE_PINNED_BIT)}), 2.0);`,
    '  float condBits = 0.0;',
    ...blocks,
    ...fgFinal,
    // True-kill latch (slice 1C): once bit 6 is set in the
    // previous output it stays set — a true-killed particle
    // never revives, whatever later evaluations match.
    `  liveTrueKill = max(liveTrueKill, mod(floor(prev.r / ${fmtNum(LIVE_RULE_TRUE_KILL_BIT)}), 2.0));`,
    `  float liveMask = ${maskTerms.join(' + ')} + liveKill * ${fmtNum(LIVE_RULE_KILL_BIT)} + liveTrueKill * ${fmtNum(LIVE_RULE_TRUE_KILL_BIT)} + liveFracture * ${fmtNum(LIVE_RULE_FRACTURE_BIT)} + liveSpawn * ${fmtNum(LIVE_RULE_SPAWN_BIT)} + livePinned * ${fmtNum(LIVE_RULE_PINNED_BIT)};`,
    part === 'member'
      ? memberWriteGlsl(age, pulse)
      : '  gl_FragColor = vec4(liveMask, nextState / 255.0, condBits, liveDisplay);',
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Velocity-effects fragment builder (action vocabulary
// expansion, GPU consumption stage)
// ---------------------------------------------------------------------------

/** The actions the velocity-effects pass consumes. Their
 *  semantics are the twin's `effects` aggregate
 *  (evaluateLiveRuleStep); time-scale is NOT here — it is
 *  consumed through the local-time resolution instead. */
export const LIVE_RULE_CONSUMED_ACTIONS_FX: readonly string[] = [
  'vel-scale', 'vel-cap', 'vel-align', 'pose', 'rand', 'switch',
];

/** True when the serialised live rule list carries any
 *  velocity-effects action (regardless of route). */
export function liveRulesHaveVelEffectsAction(data: string | null | undefined): boolean {
  return resolveLiveParticleRules(data).some(
    (rule) => LIVE_RULE_CONSUMED_ACTIONS_FX.includes(rule.action.type),
  );
}

/** True when a rule provably matches EVERY particle the
 *  velocity-effects pass processes — the only form in
 *  which a vel-cap rule may be credited scene-wide (see
 *  liveRuleVelFxSpeedBound). The proof rests on the
 *  pass's own derivations, in both shader routes:
 *  - the target: targetGlsl / targetWgsl return the
 *    literal '1.0' for { type: 'all' }, so the target
 *    term is 1 for every particle. A group target
 *    resolves through group membership and a predicate
 *    target through attribute values — neither is
 *    provably all-particles.
 *  - the condition: the grammar's always-true form is
 *    '' (LiveParticleRule.condition). classifyLiveRules
 *    compiles a condition only when its trimmed length
 *    is positive, so the classification's conditionAst
 *    stays null and the fragment's / program's matched
 *    term carries no condition factor.
 *  - the route: with a null conditionAst and a
 *    non-group target, no classification fallback is
 *    reachable (every fallback branch requires a
 *    condition AST, a group target, or the set-attr
 *    action), so such a rule classifies 'live' under
 *    every option set and the pass applies it to every
 *    particle whenever the pass stands.
 *  A condition that merely happens to be always true
 *  (a tautology in the expression language) is NOT
 *  credited: the proof is limited to the declared
 *  always-true form above. */
function liveRuleMatchesEveryParticle(rule: LiveParticleRule): boolean {
  return rule.target.type === 'all' && rule.condition.trim() === '';
}

/** The static bound of the velocity-effects aggregate
 *  over a rule list, for consumers that must reason about
 *  the aggregate without evaluating matches (the sort
 *  reuse bound, lib/gpgpuSortReuse.ts). The aggregate a
 *  particle actually receives multiplies only the
 *  vel-scale rules that MATCH it and takes the minimum
 *  over only the vel-cap rules that match it, so over the
 *  whole list: the product of every amplifying factor
 *  (factor > 1; a factor <= 1 can only shrink a matched
 *  aggregate, never raise it past this product) bounds
 *  the aggregate scale S from above.
 *
 *  The cap side is read STRICTLY (PERF30-C1C-FXSTRICT,
 *  the commander's ruling on the C1B note): capFloor is
 *  the smallest max over only the vel-cap rules that
 *  provably bind EVERY particle
 *  (liveRuleMatchesEveryParticle). Every particle's
 *  aggregate cap is then at most capFloor, so
 *  min(C x scaleBound, capFloor) is a proven upper
 *  bound for every particle's post-effects speed. A
 *  vel-cap rule that matches only some particles is
 *  never credited: a particle it misses keeps the
 *  un-capped aggregate, and reading such a rule's max
 *  as a scene-wide floor would understate that
 *  particle's true cap — the earlier form (smallest
 *  max over ALL vel-cap rules) was an upper bound only
 *  where the smallest cap happened to bind every
 *  particle. Conditional caps can still only lower the
 *  caps of the particles they match, so ignoring them
 *  here errs on the safe side (a shorter reuse window
 *  in mixed scenes, never a longer one).
 *  The identity bound (no amplifying vel-scale rule
 *  and no provably-uniform vel-cap rule) is
 *  { scaleBound: 1, capFloor: +Infinity }. */
export interface LiveRuleVelFxSpeedBound {
  scaleBound: number;
  capFloor: number;
}

export function liveRuleVelFxSpeedBound(
  rules: readonly LiveParticleRule[],
): LiveRuleVelFxSpeedBound {
  let scaleBound = 1;
  let capFloor = Number.POSITIVE_INFINITY;
  for (const rule of rules) {
    if (rule.action.type === 'vel-scale') {
      if (rule.action.factor > 1) scaleBound *= rule.action.factor;
    } else if (rule.action.type === 'vel-cap') {
      if (liveRuleMatchesEveryParticle(rule) && rule.action.max < capFloor) {
        capFloor = rule.action.max;
      }
    }
  }
  return { scaleBound, capFloor };
}

/**
 * Build the velocity-effects pass's fragment shader for one
 * output part, or null when the pass must not exist for that
 * part: no effective rule classifies live with a
 * velocity-effects action.
 *
 * The pass re-derives every fx rule's target / match itself
 * (the REP output texture is never read for the effects —
 * the set-attr pass's discipline), and composes the twin's
 * effects aggregate in GLSL: vel-scale multiplies, vel-cap
 * takes the minimum, vel-align and pose are last-wins. The
 * aggregate is split across three render parts because
 * one vec4 cannot hold it:
 *   part 0: (velScale, velCap, alignAmount, poseSize)
 *           — velCap's no-cap sentinel is 1e30, poseSize's
 *           no-override sentinel is -1;
 *   part 1: (alignDir.xyz, poseAlign ? 1 : 0);
 *   part 2: (randAmount, randStreamHi, randStreamLo,
 *           pinLatch)
 *           — the winning rand rule's amount and its stream
 *           (ruleRandStream), split into high / low 16 bits:
 *           a float channel holds only 24 bits exactly, so
 *           the tail recomposes the uint stream from the
 *           halves. The fourth channel carries the pin latch
 *           (RULE-SWITCH-GPU): the composed switch state,
 *           initialised from the REP output's bit 15.
 * The velocity pass's tail block consumes the parts
 * (VEL_FRAG_TAIL_RULE_VEL_EFFECTS_BLOCK) applying the twin's
 * order: scale → cap → align → rand.
 */
export function buildRuleVelEffectsFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions & { part: 0 | 1 | 2 },
): string | null {
  const classified = classifyLiveRules(rulesInput, options);
  const live = classified.filter((entry) => entry.route === 'live');
  const fx = live.filter((entry) => LIVE_RULE_CONSUMED_ACTIONS_FX.includes(entry.rule.action.type));
  if (fx.length === 0) return null;

  let usesSim = false;
  let usesDen = false;
  let usesExt = false;
  let usesSdf = false;
  let usesHit = false;
  let usesPrey = false;
  let usesPredHold = false;
  let usesPredAge = false;
  let usesAgg = false;
  const split = options.groupSplit === true;
  const age = fx.some(readsStateAge);
  const pulse = fx.some(readsRespawn);
  const usesGroup = age || fx.some(liveEntryReadsGroup);
  const aggResolve = liveConditionResolver(live, options);
  for (const entry of fx) {
    if (!entry.conditionAst) continue;
    if (astUsesSimVar(entry.conditionAst)) usesSim = true;
    if (astUsesDensityVar(entry.conditionAst)) usesDen = true;
    if (options.aggregateBindings && astUsesAggregateVar(entry.conditionAst, options.aggregateBindings)) usesAgg = true;
    if (astReferencesVariable(entry.conditionAst, 'sdf')) usesSdf = true;
    if (liveConditionUsesContactVars(entry.conditionAst)) usesHit = true;
    if (liveConditionUsesPredationVars(entry.conditionAst)) usesPrey = true;
    if (liveConditionUsesPredholdVar(entry.conditionAst)) usesPredHold = true;
    if (liveConditionUsesPredageVar(entry.conditionAst)) usesPredAge = true;
    for (let slot = 4; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
      if (astReferencesVariable(entry.conditionAst, `slot${slot}`)) usesExt = true;
    }
    const lowerNames = [...normalizeAttrNames(options.names), ...normalizeAttrNames2(options.names2)]
      .map((name) => name.toLowerCase());
    for (let slot = 4; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
      if (astReferencesVariable(entry.conditionAst, lowerNames[slot])) usesExt = true;
    }
  }

  const blocks: string[] = [];
  fx.forEach((entry, index) => {
    const { rule } = entry;
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  float ${tgt} = ${targetGlsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const glsl = liveConditionGlsl(entry.conditionAst, tgt, options.names, options.names2, aggResolve);
      if (glsl === null) return; // classified live above; defensive
      lines.push(`  float cond${index} = ${glsl};`);
      lines.push(`  float ${matched} = (${tgt} > 0.5 && cond${index} == cond${index} && abs(cond${index}) < 1.0e30 && cond${index} != 0.0) ? 1.0 : 0.0;`);
    } else {
      lines.push(`  float ${matched} = (${tgt} > 0.5) ? 1.0 : 0.0;`);
    }
    if (rule.action.type === 'vel-scale') {
      lines.push(`  fxScale *= (${matched} > 0.5) ? ${fmtNum(rule.action.factor)} : 1.0;`);
    } else if (rule.action.type === 'vel-cap') {
      lines.push(`  fxCap = (${matched} > 0.5) ? min(fxCap, ${fmtNum(rule.action.max)}) : fxCap;`);
    } else if (rule.action.type === 'vel-align') {
      lines.push(`  fxAlignDir = (${matched} > 0.5) ? vec3(${fmtNum(rule.action.direction[0])}, ${fmtNum(rule.action.direction[1])}, ${fmtNum(rule.action.direction[2])}) : fxAlignDir;`);
      lines.push(`  fxAlignAmt = (${matched} > 0.5) ? ${fmtNum(rule.action.amount)} : fxAlignAmt;`);
    } else if (rule.action.type === 'pose') {
      lines.push(`  fxPoseSize = (${matched} > 0.5) ? ${fmtNum(rule.action.size)} : fxPoseSize;`);
      lines.push(`  fxPoseAlign = (${matched} > 0.5) ? ${rule.action.align ? '1.0' : '0.0'} : fxPoseAlign;`);
    } else if (rule.action.type === 'rand') {
      // RULE-RANDOM-GPU: last-wins, like the twin's
      // velRand. The stream is a compile-time constant of
      // the rule id (ruleRandStream), split into its high
      // and low 16 bits — a float channel cannot hold the
      // 32-bit value exactly.
      const stream = ruleRandStream(rule.id) >>> 0;
      lines.push(`  fxRandAmt = (${matched} > 0.5) ? ${fmtNum(rule.action.amount)} : fxRandAmt;`);
      lines.push(`  fxStreamHi = (${matched} > 0.5) ? ${fmtNum(Math.floor(stream / 65536))} : fxStreamHi;`);
      lines.push(`  fxStreamLo = (${matched} > 0.5) ? ${fmtNum(stream % 65536)} : fxStreamLo;`);
    } else if (rule.action.type === 'switch') {
      // RULE-SWITCH-GPU: the pin latch, composed exactly
      // as in the REP fragment (carried state, last-wins)
      // and carried out on part 2's fourth channel, so the
      // velocity tail can zero a pinned particle's
      // velocity before every other stage.
      lines.push(`  fxPinned = (${matched} > 0.5) ? ${rule.action.pinned ? '1.0' : '0.0'} : fxPinned;`);
    }
    blocks.push(lines.join('\n'));
  });

  return [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uAttrTex;',
    ...(usesExt ? ['uniform sampler2D uExtTex;'] : []),
    ...(usesSim ? ATTR_SIM_UNIFORM_LINES : []),
    ...(usesSdf && !usesSim ? ['uniform sampler2D uPosTex;'] : []),
    ...(usesDen ? ATTR_DEN_UNIFORM_LINES : []),
    ...(usesAgg ? AGG_UNIFORM_LINES : []),
    ...(usesSdf ? REP_SDF_UNIFORM_LINES : []),
    ...(usesPrey && !usesSim && !usesSdf ? ['uniform sampler2D uPosTex;'] : []),
    ...(usesPrey ? REP_PREY_UNIFORM_LINES : []),
    'uniform sampler2D uPrevTex;',
    ...(split ? ['uniform float uPrevYScale;'] : []),
    ...(usesGroup ? ['uniform sampler2D uMemberPrevTex;'] : []),
    ...(pulse ? ['uniform sampler2D uRespawnTex;', 'uniform float uRespawnEnabled;'] : []),
    ...(usesHit ? ['uniform sampler2D uHitTex;'] : []),
    ...(usesPredHold ? ['uniform sampler2D uPredHoldTex;'] : []),
    ...(usesPredAge ? ['uniform float uPredActivationTime;'] : []),
    'uniform float uTime;',
    'float kaloAttrChannel(vec4 a, int slot) {',
    '  if (slot == 0) return a.r;',
    '  if (slot == 1) return a.g;',
    '  if (slot == 2) return a.b;',
    '  return a.a;',
    '}',
    'float kaloGroupMembership(float av, int mode, float low, float high, bool invert) {',
    '  float m;',
    '  if (mode == 0) m = step(av, high);',
    '  else if (mode == 1) m = step(low, av);',
    '  else m = step(low, av) * step(av, high);',
    '  return invert ? 1.0 - m : m;',
    '}',
    ...(usesSdf ? REP_SDF_FUNCTION_LINES : []),
    ...(usesPrey ? [DM_HASH11_GLSL.trimEnd()] : []),
    ...(usesPrey ? REP_PREY_FUNCTION_LINES : []),
    'void main() {',
    '  vec4 attrData = texture2D(uAttrTex, vUv);',
    '  float v0 = attrData.r;',
    '  float v1 = attrData.g;',
    '  float v2 = attrData.b;',
    '  float v3 = attrData.a;',
    ...(usesExt ? [
      '  vec4 extData = texture2D(uExtTex, vUv);',
      '  float w0 = extData.r;',
      '  float w1 = extData.g;',
      '  float w2 = extData.b;',
      '  float w3 = extData.a;',
    ] : []),
    ...(usesSim ? ATTR_SIM_MAIN_LINES : []),
    ...(usesDen ? ATTR_DEN_MAIN_LINES : []),
    ...(usesSdf && !usesSim ? ['  vec4 simPos = texture2D(uPosTex, vUv);'] : []),
    ...(usesSdf ? ['  float simSdf = uSdfEnabled ? repSdfDistance(simPos.xyz) : 1.0e6;'] : []),
    prevTexReadGlsl(split),
    '  float prevState = floor(prev.g * 255.0 + 0.5);',
    ...(usesGroup ? MEMBER_PREV_GLSL_LINES : []),
    ...(age ? ['  float simStateAge = memberPrev.a > 0.5 ? max(0.0, uTime - memberPrev.b) : 0.0;'] : []),
    ...(pulse ? ['  float simRespawn = uRespawnEnabled * texture2D(uRespawnTex, vUv).r;'] : []),
    ...(usesHit ? [
      '  vec4 hitData = texture2D(uHitTex, vUv);',
      '  float simHits = hitData.r;',
      '  float simHit = hitData.g;',
    ] : []),
    ...(usesPredHold ? [
      '  float simPredHold = texture2D(uPredHoldTex, vUv).r;',
    ] : []),
    ...(usesPredAge ? [
      '  float simPredAge = uTime - uPredActivationTime;',
    ] : []),
    ...(usesPrey ? REP_PREY_MAIN_LINES : []),
    '  float fxScale = 1.0;',
    '  float fxCap = 1.0e30;',
    '  vec3 fxAlignDir = vec3(0.0, 1.0, 0.0);',
    '  float fxAlignAmt = 0.0;',
    '  float fxPoseSize = -1.0;',
    '  float fxPoseAlign = 0.0;',
    '  float fxRandAmt = 0.0;',
    '  float fxStreamHi = 0.0;',
    '  float fxStreamLo = 0.0;',
    // The pin latch (RULE-SWITCH-GPU) starts from the REP
    // held output's bit 15 — the carried state, exactly as
    // the REP fragment initialises its own latch.
    `  float fxPinned = mod(floor(prev.r / ${fmtNum(LIVE_RULE_PINNED_BIT)}), 2.0);`,
    ...blocks,
    options.part === 0
      ? '  gl_FragColor = vec4(fxScale, fxCap, fxAlignAmt, fxPoseSize);'
      : options.part === 1
        ? '  gl_FragColor = vec4(fxAlignDir, fxPoseAlign);'
        : '  gl_FragColor = vec4(fxRandAmt, fxStreamHi, fxStreamLo, fxPinned);',
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Attribute-write fragment builder (layer 1 WP2 phase B1)
// ---------------------------------------------------------------------------

/**
 * Build the attribute-write pass's fragment shader, or null
 * when the pass must not exist: no effective rule classifies
 * live with a set-attr action. The pass is the set-attr
 * consumer (the wiring runs it through GpgpuAttrDynPass
 * after the REP, against the final attribute texture): it
 * re-derives every writer rule's target / match itself —
 * the REP output texture is never read — and applies the
 * writes to a copy of the attribute values.
 *
 * The fragment follows the dyn pass's shape and bindings
 * (uSrc = the final attribute texture, uSrc2 / uPosTex /
 * uVelTex / uDenTex supplied through the dyn pass's extra
 * bindings, only while a writer's condition or value
 * expression actually reads them — the same conditional-
 * emission discipline as the REP and the dyn pass). The
 * aggregate supply joins them on the same terms
 * (WP28-S3-S2): uAggData is declared only while a writer
 * reads an aggregate variable, and the pass binds the
 * same held vectors the REP evaluation computes.
 *
 * Semantics, twin-identical with evaluateLiveRuleStep's
 * attrWrites: the v0..v3 / w0..w3 locals are a SNAPSHOT of
 * the incoming attribute values — every condition and every
 * value expression reads them, never a written value — the
 * writes land in the out0..out3 locals in rule order (last
 * finite write wins), and a matched write whose value is
 * non-finite (NaN / |v| >= 1e30) keeps the slot's current
 * value, the dyn guard's discipline with the output local
 * as the kept value.
 */
export function buildRuleAttrWriteFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  const classified = classifyLiveRules(rulesInput, options);
  const writers = classified.filter(
    (entry) => entry.route === 'live' && entry.rule.action.type === 'set-attr',
  );
  if (writers.length === 0) return null;

  let usesSim = false;
  let usesDen = false;
  let usesExt = false;
  let usesAgg = false;
  const aggResolve = options.aggregateBindings
    ? liveAggregateGlslResolver(options.aggregateBindings)
    : null;
  const lowerNames = [...normalizeAttrNames(options.names), ...normalizeAttrNames2(options.names2)]
    .map((name) => name.toLowerCase());
  for (const entry of writers) {
    for (const ast of [entry.conditionAst, entry.setAttrExprAst ?? null]) {
      if (!ast) continue;
      if (astUsesSimVar(ast)) usesSim = true;
      if (astUsesDensityVar(ast)) usesDen = true;
      if (options.aggregateBindings && astUsesAggregateVar(ast, options.aggregateBindings)) usesAgg = true;
      for (let slot = 4; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
        if (astReferencesVariable(ast, `slot${slot}`)) usesExt = true;
        if (astReferencesVariable(ast, lowerNames[slot])) usesExt = true;
      }
    }
  }

  const blocks: string[] = [];
  writers.forEach((entry, index) => {
    const { rule } = entry;
    if (rule.action.type !== 'set-attr') return; // filtered above; type narrow
    const slot = entry.setAttrSlot ?? null;
    const exprAst = entry.setAttrExprAst ?? null;
    if (slot === null || !exprAst) return; // live set-attr always resolved; defensive
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  float ${tgt} = ${targetGlsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const glsl = liveAttrWriteGlsl(entry.conditionAst, tgt, options.names, options.names2, aggResolve);
      if (glsl === null) return; // classified live above; defensive
      lines.push(`  float cond${index} = ${glsl};`);
      lines.push(`  float ${matched} = (${tgt} > 0.5 && cond${index} == cond${index} && abs(cond${index}) < 1.0e30 && cond${index} != 0.0) ? 1.0 : 0.0;`);
    } else {
      lines.push(`  float ${matched} = (${tgt} > 0.5) ? 1.0 : 0.0;`);
    }
    const exprGlsl = liveAttrWriteGlsl(exprAst, tgt, options.names, options.names2, aggResolve);
    if (exprGlsl === null) return; // classified live above; defensive
    lines.push(`  float wval${index} = ${exprGlsl};`);
    // The dyn guard, with the output local as the kept
    // value: a matched finite write lands clamped, anything
    // else (no match, NaN, |v| >= 1e30) keeps the slot's
    // current output value — so an earlier rule's write
    // survives a later rule's non-finite one.
    lines.push(`  out${slot} = (${matched} > 0.5 && wval${index} == wval${index} && abs(wval${index}) < 1.0e30) ? clamp(wval${index}, 0.0, 1.0) : out${slot};`);
    blocks.push(lines.join('\n'));
  });
  if (blocks.length === 0) return null;

  return [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uSrc;',
    ...(usesExt ? ATTR_EXT_UNIFORM_LINES : []),
    ...(usesSim ? ATTR_SIM_UNIFORM_LINES : []),
    ...(usesDen ? ATTR_DEN_UNIFORM_LINES : []),
    ...(usesAgg ? AGG_UNIFORM_LINES : []),
    'uniform float uTime;',
    'float kaloAttrChannel(vec4 a, int slot) {',
    '  if (slot == 0) return a.r;',
    '  if (slot == 1) return a.g;',
    '  if (slot == 2) return a.b;',
    '  return a.a;',
    '}',
    'float kaloGroupMembership(float av, int mode, float low, float high, bool invert) {',
    '  float m;',
    '  if (mode == 0) m = step(av, high);',
    '  else if (mode == 1) m = step(low, av);',
    '  else m = step(low, av) * step(av, high);',
    '  return invert ? 1.0 - m : m;',
    '}',
    'void main() {',
    '  vec4 attrData = texture2D(uSrc, vUv);',
    '  float v0 = attrData.r;',
    '  float v1 = attrData.g;',
    '  float v2 = attrData.b;',
    '  float v3 = attrData.a;',
    ...(usesExt ? ATTR_EXT_MAIN_LINES : []),
    ...(usesSim ? ATTR_SIM_MAIN_LINES : []),
    ...(usesDen ? ATTR_DEN_MAIN_LINES : []),
    '  float out0 = v0;',
    '  float out1 = v1;',
    '  float out2 = v2;',
    '  float out3 = v3;',
    ...blocks,
    '  gl_FragColor = vec4(out0, out1, out2, out3);',
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// CPU twin of the REP aggregate (test / editor照合用)
// ---------------------------------------------------------------------------

export interface LiveRuleParticleInput {
  /** Attribute slot values 0..7 (missing slots read 0). */
  slots: readonly number[];
  /** Live condition variables (vel / age / rad / t / state / den / ...). */
  vars: Record<string, number>;
  /** Pristine bake + ext arrays for group targets, as in G10. */
  attrData?: Float32Array;
  extData?: Float32Array | null;
  index?: number;
  count?: number;
  /**
   * The particle's previous REP mask (slice 1C): only bit 6
   * is read — the true-kill latch. Omit for a first
   * evaluation (the REP targets start at the full-permit
   * initial state, whose bit 6 is 0).
   */
  prevMask?: number;
  /**
   * The particle's carried-in pin state (RULE-SWITCH):
   * the latch the previous evaluation left. Omit for a
   * first evaluation (unpinned). A matched switch action
   * overrides it in rule order (last wins) into
   * `effects.pinned`.
   */
  prevPinned?: boolean;
  /**
   * U7-1 EVENT-SCOPE (S-5): the particle's carried-in
   * GROUP value (the liveGroupStateValue proxy of its
   * current group, 0 = no group), held in storage
   * independent of the state. Omit for a first evaluation
   * (no group). A matched set-group action overrides it
   * in rule order (last wins) into the returned `group`;
   * set-state never touches it, and it never touches the
   * returned `state`.
   */
  prevGroup?: number;
  /** Carry the previous result's enteredAt. Omit for a new particle or
   * rebuilt pass. Zero is a valid timestamp, just like member.b with a=1. */
  prevEnteredAt?: number;
}

/**
 * Evaluate ONE live step for ONE particle on the CPU — the
 * exact twin of the REP fragment: permit semantics over the
 * live-classified rules, kill as OR, non-finite / zero
 * condition values never match, and (slice 1B) state
 * transitions under snapshot semantics: every condition reads
 * the state carried in (`vars.state`), matched set-state /
 * set-group actions apply in rule order (last wins) to the
 * returned state only. U7-1 EVENT-SCOPE: force permits are
 * scoped per particle (S-1 — see liveRuleStateScope), and
 * a matched set-group applies to the returned `group`
 * only, never to the returned state (S-5 — the CPU model
 * keeps the two in independent storage). Group targets resolve through the
 * same CPU membership the bake uses (evaluateGpgpuGroup); in
 * the REP they resolve through the shader twin for predicate
 * groups only. The caller supplies the live variables in
 * `vars` (vel / age / rad / t / state / den / sdf / ...).
 * Slice 1C: the extension forces share the permit semantics
 * ('all' restricts the G10 five only), the custom force
 * (external-force general form) shares them under bit 12, a matched true-kill
 * sets bit 6 and the bit latches through `input.prevMask`, a
 * matched fracture sets bit 7 for this step only, a matched
 * spawn (slice 1D-3) sets bit 13 for this step only, and the
 * returned `display` is the .a value the REP writes (0 = no
 * override, otherwise 1 + the last matched display size).
 * The contact variables are caller-supplied like the rest:
 * `vars.hit` is the last step's contact flag (0/1) and
 * `vars.hits` the current life's accumulated count — the
 * accumulation itself is the contact pass's twin
 * (contactStepTwin in components/gpgpuContactPass.ts).
 * The predation follow-up variables are caller-supplied the
 * same way: `vars.predhold` is the hold pass's accumulated
 * consecutive-hold count (its twin is predationHoldStep in
 * lib/gpgpuPredation.ts) and `vars.predage` the seconds
 * since the predation rule set was (re)activated.
 * Layer 1 WP2 phase B1: the returned `attrWrites` is the
 * twin of the attribute-write pass (buildRuleAttrWrite-
 * Fragment): one entry per writable slot 0..3, null = no
 * write lands on that slot this step. A matched set-attr
 * rule evaluates its value expression against the SAME
 * snapshot environment as its condition (the slot values
 * carried in, never a written value); a finite result
 * (|v| < 1e30) lands clamped to [0, 1] in rule order (last
 * wins), a non-finite result keeps the slot's current value
 * (an earlier write this step, or no write at all).
 */
/** The composed effects of the matched vel-* / time-scale /
 *  pose rules for one particle (action vocabulary expansion).
 *  The identity aggregate — velScale 1, velCap +∞, velAlign
 *  null, timeFactor 1, poseSize null, poseAlign false — is
 *  exactly the legacy behaviour. */
export interface LiveRuleEffects {
  velScale: number;
  velCap: number;
  velAlign: { direction: [number, number, number]; amount: number } | null;
  timeFactor: number;
  poseSize: number | null;
  poseAlign: boolean;
  /** RULE-RANDOM: the last matched rand action (amount plus
   *  the stream derived from its rule id), or null. */
  velRand: { amount: number; stream: number } | null;
  /** The pin state after this step (RULE-SWITCH): the
   *  carried-in state unless a matched switch action
   *  overrode it. A pinned particle's velocity applies
   *  as zero. */
  pinned: boolean;
}

/** The deterministic random stream of a rule id (FNV-1a over
 *  the id's UTF-16 code units). Different rules randomise
 *  differently; the same rule always produces the same
 *  stream, so a scene replays exactly. */
export function ruleRandStream(ruleId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < ruleId.length; i++) {
    h ^= ruleId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

function ruleRandHash(index: number, stream: number, component: number): number {
  let h = (index | 0) ^ (stream | 0) ^ Math.imul(component | 0, 0x9E3779B1);
  h = Math.imul(h ^ (h >>> 15), 0x85EBCA6B);
  h ^= h >>> 13;
  h = Math.imul(h, 0xC2B2AE35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The deterministic pseudo-random unit direction for one
 *  particle under one rule's stream. */
export function ruleRandDirection(index: number, stream: number): [number, number, number] {
  const x = ruleRandHash(index, stream, 0) * 2 - 1;
  const y = ruleRandHash(index, stream, 1) * 2 - 1;
  const z = ruleRandHash(index, stream, 2) * 2 - 1;
  const l = Math.hypot(x, y, z);
  if (!(l > 1e-6)) return [0, 1, 0];
  return [x / l, y / l, z / l];
}

/** Apply the velocity effects to a velocity vector, in the
 *  fixed order scale → cap → align → rand (the twin's
 *  semantics; a future velocity-pass consumer must match
 *  this order). `index` is the particle's index, feeding the
 *  rand step's deterministic stream. */
export function applyLiveRuleEffectsToVelocity(
  effects: LiveRuleEffects,
  vel: readonly [number, number, number],
  index = 0,
): [number, number, number] {
  if (effects.pinned) return [0, 0, 0];
  let [x, y, z] = vel;
  x *= effects.velScale;
  y *= effects.velScale;
  z *= effects.velScale;
  const speed = Math.hypot(x, y, z);
  if (Number.isFinite(effects.velCap) && speed > effects.velCap && speed > 0) {
    const k = effects.velCap / speed;
    x *= k;
    y *= k;
    z *= k;
  }
  if (effects.velAlign && effects.velAlign.amount > 0) {
    const [dx, dy, dz] = effects.velAlign.direction;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 0) {
      const s = Math.hypot(x, y, z);
      if (s > 0) {
        const ux = x / s;
        const uy = y / s;
        const uz = z / s;
        const a = effects.velAlign.amount;
        let nx = ux + (dx / dl - ux) * a;
        let ny = uy + (dy / dl - uy) * a;
        let nz = uz + (dz / dl - uz) * a;
        const nl = Math.hypot(nx, ny, nz);
        if (nl > 0) {
          nx /= nl;
          ny /= nl;
          nz /= nl;
          x = nx * s;
          y = ny * s;
          z = nz * s;
        }
      }
    }
  }
  if (effects.velRand && effects.velRand.amount > 0) {
    const s = Math.hypot(x, y, z);
    if (s > 0) {
      const [rx, ry, rz] = ruleRandDirection(index, effects.velRand.stream);
      const a = effects.velRand.amount;
      let nx = x / s + (rx - x / s) * a;
      let ny = y / s + (ry - y / s) * a;
      let nz = z / s + (rz - z / s) * a;
      const nl = Math.hypot(nx, ny, nz);
      if (nl > 0) {
        nx /= nl;
        ny /= nl;
        nz /= nl;
        x = nx * s;
        y = ny * s;
        z = nz * s;
      }
    }
  }
  return [x, y, z];
}

export function evaluateLiveRuleStep(
  classified: readonly LiveRuleClassification[],
  input: LiveRuleParticleInput,
  groupDefs: readonly GpgpuGroupDef[] = [],
): {
  mask: number;
  state: number;
  enteredAt: number;
  stateage: number;
  matched: string[];
  display: number;
  attrWrites: (number | null)[];
  effects: LiveRuleEffects;
  /** U7-1 EVENT-SCOPE (S-5): the particle's group value
   *  after this step, in storage independent of `state`. */
  group: number;
} {
  const live = classified.filter((entry) => entry.route === 'live');
  // U7-1 EVENT-SCOPE (S-1): permit restriction is scoped
  // per particle — a force is restricted FOR THIS PARTICLE
  // only by a gate rule whose scope covers it (recorded
  // in the loop), and permitted by any covering rule that
  // matched. The pre-S-1 form restricted the force for
  // every particle in the scene once any gate rule named
  // it, so a state-bound gate removed the force from
  // particles outside the event.
  const gateScopedBits = new Set<number>();
  const gatePermittedBits = new Set<number>();
  let mask = 0;
  let display = 0;
  const attrWrites: (number | null)[] = [null, null, null, null];
  // Action vocabulary expansion: the composed per-particle
  // effects of the matched vel-* / time-scale / pose rules.
  // Composition (rule order): vel-scale multiplies, vel-cap
  // takes the minimum, vel-align and pose are last-wins,
  // time-scale is last-wins. The identity aggregate (no such
  // rule matched) is exactly the legacy behaviour.
  const effects: LiveRuleEffects = {
    velScale: 1,
    velCap: Number.POSITIVE_INFINITY,
    velAlign: null,
    timeFactor: 1,
    poseSize: null,
    poseAlign: false,
    velRand: null,
    pinned: input.prevPinned === true,
  };
  const matched: string[] = [];
  const vars: Record<string, number> = { ...input.vars };
  let state = typeof vars.state === 'number' && Number.isFinite(vars.state) ? vars.state : 0;
  const now = vars.t ?? 0;
  const start = input.prevEnteredAt ?? now;
  vars.stateage = Math.max(0, now - start);
  vars.wasrespawned ??= 0;
  let reentered = false;
  /** The snapshot state every condition and every S-1
   *  scope test reads (transitions below write `state`,
   *  never this). */
  const snapshotState = state;
  // S-5: the carried group, in storage independent of the
  // state (see input.prevGroup).
  let group = typeof input.prevGroup === 'number' && Number.isFinite(input.prevGroup)
    ? Math.max(0, Math.min(255, Math.round(input.prevGroup)))
    : 0;
  // U7-7 P-3: the group-read variables compare the CARRIED
  // group, a snapshot like the state's.
  for (const [name, proxy] of liveGroupReadProxies(live)) {
    vars[name] = proxy > 0 && group === proxy ? 1 : 0;
  }
  for (const entry of live) {
    const { rule } = entry;
    let target = 0;
    if (rule.target.type === 'all') {
      target = 1;
    } else if (rule.target.type === 'predicate') {
      const p = rule.target;
      target = groupMembership(input.slots[p.slot] ?? 0, p.mode, p.low, p.high, p.invert);
    } else if (input.attrData && input.index !== undefined && input.count !== undefined) {
      const membership = evaluateGpgpuGroup(groupDefs, rule.target.id, input.attrData, input.count);
      target = membership ? membership[input.index] ?? 0 : 0;
    }
    if (target === 0) continue;
    // U7-1 EVENT-SCOPE (S-1): a force-gate rule whose scope
    // (target ∧ state binding) covers this particle
    // restricts its forces FOR THIS PARTICLE, whether or
    // not its residual condition holds — that distinction
    // (in scope but not matched vs outside the scope) is
    // what the scoped permit assembly after the loop reads.
    let gateInScope = false;
    if (rule.action.type === 'force-gate') {
      const bound = liveRuleStateScope(entry.conditionAst);
      gateInScope = bound === null || bound.includes(snapshotState);
      if (gateInScope) {
        for (const bit of liveForceGateBits(rule.action.force)) gateScopedBits.add(bit);
      }
    }
    if (entry.conditionAst) {
      for (let s = 0; s < ATTR_SLOT_COUNT_TOTAL; s++) vars[`slot${s}`] = input.slots[s] ?? 0;
      vars.g = target;
      vars.x = target;
      const value = evaluateCompiledExpressionWithVars(entry.conditionAst, vars);
      if (!Number.isFinite(value) || value === 0) continue;
    }
    matched.push(rule.id);
    if (rule.action.type === 'force-gate') {
      // Matched: the rule permits its forces for this
      // particle. The denial side is assembled after the
      // loop from the scope bookkeeping above.
      if (gateInScope) {
        for (const bit of liveForceGateBits(rule.action.force)) gatePermittedBits.add(bit);
      }
    } else if (rule.action.type === 'kill') {
      mask |= LIVE_RULE_KILL_BIT;
    } else if (rule.action.type === 'true-kill') {
      mask |= LIVE_RULE_TRUE_KILL_BIT;
    } else if (rule.action.type === 'fracture') {
      mask |= LIVE_RULE_FRACTURE_BIT;
    } else if (rule.action.type === 'spawn') {
      mask |= LIVE_RULE_SPAWN_BIT;
    } else if (rule.action.type === 'display') {
      display = 1 + rule.action.size;
    } else if (rule.action.type === 'set-state') {
      state = rule.action.state;
      reentered ||= readsRespawn(entry);
    } else if (rule.action.type === 'set-group') {
      // U7-1 EVENT-SCOPE (S-5): the group value lives in
      // its own storage in the CPU model — a group change
      // never overwrites the state, and the set-state
      // branch above never overwrites this.
      group = liveGroupStateValue(live.map((e) => e.rule), rule.action.id);
    } else if (rule.action.type === 'vel-scale') {
      effects.velScale *= rule.action.factor;
    } else if (rule.action.type === 'vel-cap') {
      effects.velCap = Math.min(effects.velCap, rule.action.max);
    } else if (rule.action.type === 'vel-align') {
      effects.velAlign = { direction: rule.action.direction, amount: rule.action.amount };
    } else if (rule.action.type === 'time-scale') {
      effects.timeFactor = rule.action.factor;
    } else if (rule.action.type === 'pose') {
      effects.poseSize = rule.action.size;
      effects.poseAlign = rule.action.align;
    } else if (rule.action.type === 'rand') {
      effects.velRand = { amount: rule.action.amount, stream: ruleRandStream(rule.id) };
    } else if (rule.action.type === 'switch') {
      effects.pinned = rule.action.pinned;
    } else if (rule.action.type === 'set-attr') {
      // Layer 1 WP2 phase B1: the value expression reads
      // the same snapshot environment as the condition
      // (slot values carried in — set up here exactly as
      // the condition branch sets them, since a rule
      // without a condition never entered that branch).
      // The dyn guard's discipline: a finite result
      // (|v| < 1e30) lands clamped, a non-finite one keeps
      // the slot's current value (attrWrites stays as it
      // was — an earlier write this step, or null).
      const slot = entry.setAttrSlot ?? null;
      const exprAst = entry.setAttrExprAst ?? null;
      if (slot !== null && exprAst) {
        for (let s = 0; s < ATTR_SLOT_COUNT_TOTAL; s++) vars[`slot${s}`] = input.slots[s] ?? 0;
        vars.g = target;
        vars.x = target;
        const value = evaluateCompiledExpressionWithVars(exprAst, vars);
        if (value === value && Math.abs(value) < 1.0e30) {
          attrWrites[slot] = clamp01(value);
        }
      }
    }
  }
  // U7-1 EVENT-SCOPE (S-1): a force's permit bit stands
  // unless a gate rule scoped to this particle restricted
  // it and no covering rule permitted it. Forces no gate
  // rule scopes to this particle are untouched — the
  // particle keeps the permit it already had.
  for (const bit of LIVE_ALL_FORCE_BITS) {
    if (!gateScopedBits.has(bit) || gatePermittedBits.has(bit)) mask |= bit;
  }
  // True-kill latch (slice 1C): a previous mask with bit 6
  // set keeps the bit, exactly as the REP fragment reads
  // prev.r back. Fracture and spawn do NOT latch.
  if (typeof input.prevMask === 'number' && (input.prevMask & LIVE_RULE_TRUE_KILL_BIT) !== 0) {
    mask |= LIVE_RULE_TRUE_KILL_BIT;
  }
  // Pin latch (RULE-SWITCH-GPU): the composed pin state
  // rides the returned mask as bit 15, exactly as the REP
  // fragment writes it — the carry-in arrived as
  // `input.prevPinned` and any matched switch overwrote it.
  if (effects.pinned) mask |= LIVE_RULE_PINNED_BIT;
  const enteredAt = reentered || state !== snapshotState ? now : start;
  return { mask, state, matched, display, attrWrites, effects, group, enteredAt, stateage: Math.max(0, now - enteredAt) };
}

/**
 * The mask-only view of evaluateLiveRuleStep (the slice-1A
 * entry point, kept for its existing callers and tests).
 */
export function evaluateLiveRuleMask(
  classified: readonly LiveRuleClassification[],
  input: LiveRuleParticleInput,
  groupDefs: readonly GpgpuGroupDef[] = [],
): { mask: number; matched: string[] } {
  const { mask, matched } = evaluateLiveRuleStep(classified, input, groupDefs);
  return { mask, matched };
}

// ---------------------------------------------------------------------------
// Aux-side REP (GS-03 gap 1, stage B): the SAME live rule
// list evaluated a second time, against the Aux pools'
// textures — one ping-pong REP per chain level (128x128,
// the layout of the main REP: .r mask / .g state id (/255) /
// .b condition bits / .a display), seeded at spawn from the
// stage-A lineage snapshot (the parent's REP .g at birth;
// lib/auxRep.ts owns the seed form). Design:
// kalokagathia-pro/expanded-ruler/prep2/gs03-gaps-design-
// sheet.md §1.1 (stage B) / §6 (the second-instance decision
// and its reservation). The instance stands only while
// gpgpuAuxRulesEnabled is on (default 0 — no pass, no
// target, and the frame is the legacy one), and enabling it
// pulls stage A on with it (the seed's source;
// resolveAuxRulesLineage in lib/appStateConfigNormalization.ts).
//
// THE AUX ACTION ENUMERATION (fixed before implementation,
// per the §6 reservation — an effect not listed here is
// treated as invalid on the Aux instance: the rule is kept
// in the list, it simply does not act on Aux particles):
//
//   EFFECTIVE on Aux (the action's consequence lives in the
//   Aux REP itself and is read back by later evaluations):
//     set-state — writes the Aux REP .g; later conditions
//       read it through `state`, group targets through the
//       membership the .g carries.
//     set-group — the same .g write, with the proxy value
//       derived from the FULL live list (liveGroupStateValue
//       over every live rule, exactly as the main REP
//       derives it), so a numeric value names the same
//       group in both pools — the property the stage-A
//       seeding relies on (§6 reason 1). A set-group rule
//       that is itself not Aux-representable still occupies
//       its proxy index; it merely never fires on Aux.
//
//   NOT effective on Aux (no consumer exists on the Aux
//   side; the bits are not wired to anything):
//     force-gate permits — bits 0..4 (gravity / turbulence /
//       curl / wind / morph), bits 8..11 (drag / vortex /
//       attractor / well), bit 12 (custom), bit 14
//       (meander): the permits gate forces in the MAIN
//       velocity pass, read from the MAIN REP. Aux particles
//       are moved by the Aux velocity pass, which reads no
//       REP and applies the level's own physics keys.
//     kill (bit 5) / true-kill (bit 6): consumed by the MAIN
//       position pass from the MAIN REP. The Aux position
//       pass reads no REP — an Aux particle's death is its
//       life expiry — so neither bit acts on Aux (and the
//       true-kill latch has nothing to latch onto).
//     fracture (bit 7): consumed by the main REP's readback
//       / re-bake gate. No Aux readback exists.
//     spawn (bit 13): consumed by the level-1 event chunk
//       sampling the MAIN REP. The chain event builders
//       carry no ruleSpawn variant (lib/auxRuleSpawn.ts:
//       level 1 only, structural), so an Aux particle's own
//       spawn bit has no sampler.
//     display (.a): consumed by the main points draw. The
//       Aux draw reads no REP.
//     color: unconsumed on the main side too.
//     set-attr: its consumer is the attribute-write pass
//       over the MAIN attribute texture. Aux particles have
//       no dyn attribute texture (their slots live in the
//       spawn-time inheritance record), so there is nothing
//       for the write to land on.
//
// CONDITION / TARGET REPRESENTABILITY on Aux: a set-state /
// set-group rule joins the Aux instance only when its
// condition and target resolve against the supplies an Aux
// particle actually has:
//   - slot0..slot2 (and names resolving to them): the
//     level's inheritance texture (.r/.g/.b). While
//     inheritance is off the texture does not exist and the
//     read is the zero record (the no-inheritance value),
//     exactly the unit-1 base-value reading.
//   - vel / age / rad: the level's position / velocity
//     textures (age normalised by the level's life).
//   - state: the Aux REP's own previous .g. t: the sim
//     clock. sdf: the analytic collider, computed from the
//     level's position texture with the velocity pass's
//     bundle, exactly as the main REP computes it.
//   - g / x and predicate / group targets over slots 0..2.
// NOT representable (the rule never fires on Aux): slot3
// (the inheritance .a is the species, not slot 3), slots
// 4..7 and names resolving to them (no ext texture), den
// (the density pass is main-pool only), hit / hits (the
// contact pass replays the MAIN position pass), prey / pred
// (the neighbourhood sampling is defined over the main
// pool's species derivation), predhold / predage (main-pool
// supplies), and targets over slot 3.
//
// The Aux aggregate's .r is written as the full-permit
// initial value (LIVE_RULE_MASK_FULL_PERMIT) at every
// evaluation: no Aux consumer reads it, and the value states
// exactly that — nothing is restricted on the Aux side.
// ---------------------------------------------------------------------------

/** Action kinds whose effect is meaningful on the Aux
 *  instance (the enumeration above): the two .g writers. */
export const AUX_REP_EFFECTIVE_ACTIONS: readonly string[] = ['set-state', 'set-group'];

/** Is this action kind's effect meaningful on the Aux
 *  instance? See the enumeration above. */
export function liveRuleActionEffectiveOnAux(actionType: string): boolean {
  return AUX_REP_EFFECTIVE_ACTIONS.includes(actionType);
}

/** Condition variables with no Aux supply (see the
 *  enumeration above): the density, contact, predation and
 *  hold supplies are all main-pool machinery. */
const AUX_REP_FORBIDDEN_VARS: readonly string[] = [
  'hit', 'hits', 'prey', 'pred', 'predhold', 'predage', 'wasrespawned',
];

/**
 * Can this live-classified rule be evaluated on the Aux
 * instance (beyond its action being effective)? Its
 * condition must reference only Aux-suppliable variables
 * and its target must resolve over slots 0..2. Mirrors the
 * fragment builder's inclusion test — builder and twin both
 * go through resolveAuxRepEntries, so they cannot drift.
 */
export function liveRuleAuxRepresentable(
  entry: LiveRuleClassification,
  options: RuleEvalFragmentOptions,
): boolean {
  const { rule } = entry;
  if (rule.target.type === 'predicate' && rule.target.slot > 2) return false;
  if (rule.target.type === 'group') {
    const targetId = rule.target.id;
    const def = (options.groupDefs ?? []).find((d) => d.id === targetId);
    if (!def || def.source.kind !== 'predicate' || def.source.predicate.slot > 2) return false;
  }
  const ast = entry.conditionAst;
  if (!ast) return true;
  for (const name of AUX_REP_FORBIDDEN_VARS) {
    if (astReferencesVariable(ast, name)) return false;
  }
  if (astReferencesVariable(ast, DENSITY_VAR_NAME)) return false;
  // WP28 stage 3: aggregate variables have no supply in
  // the aux REP either (same exclusion as `den`).
  if (options.aggregateBindings && astUsesAggregateVar(ast, options.aggregateBindings)) return false;
  for (let slot = 3; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    if (astReferencesVariable(ast, `slot${slot}`)) return false;
  }
  const lowerNames = [...normalizeAttrNames(options.names), ...normalizeAttrNames2(options.names2)]
    .map((name) => name.toLowerCase());
  for (let slot = 3; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    const name = lowerNames[slot];
    if (name && astReferencesVariable(ast, name)) return false;
  }
  return true;
}

/**
 * The entries of a classified rule list that the Aux
 * instance evaluates: live-classified, an Aux-effective
 * action, and Aux-representable. Proxy values are NOT
 * derived from this subset — set-group writes resolve
 * through liveGroupStateValue over the full live list, as
 * on the main side.
 */
export function resolveAuxRepEntries(
  classified: readonly LiveRuleClassification[],
  options: RuleEvalFragmentOptions,
): LiveRuleClassification[] {
  return classified.filter((entry) => entry.route === 'live'
    && liveRuleActionEffectiveOnAux(entry.rule.action.type)
    && liveRuleAuxRepresentable(entry, options));
}

/**
 * Build the Aux REP's fragment shader, or null when the Aux
 * instance must not exist: no live rule is both Aux-
 * effective and Aux-representable. The fragment is the main
 * REP fragment's sibling in form — same snapshot semantics
 * (every condition reads the state carried in, transitions
 * land in the output in rule order, last wins), same target
 * / condition GLSL — over the Aux supplies: uAttrTex is the
 * level's inheritance texture, uPosTex / uVelTex the level's
 * sim textures, uPrevTex the level's own Aux REP. Supplies
 * with no Aux home are never declared (the conditional-
 * emission discipline): no ext, density, contact, predation
 * or hold uniforms appear. The output layout is the REP's;
 * .r is the full-permit constant (see the enumeration), .a
 * is 0 (display has no Aux consumer).
 */
export function buildAuxRuleEvalFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  return buildAuxRuleEvalPart(rulesInput, options, 'rep');
}

/** U7-7 P-3: the Aux REP's membership fragment (see
 *  buildRuleEvalMemberFragment). */
export function buildAuxRuleEvalMemberFragment(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  return options.groupSplit ? buildAuxRuleEvalPart(rulesInput, options, 'member') : null;
}

function buildAuxRuleEvalPart(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
  part: 'rep' | 'member',
): string | null {
  const split = options.groupSplit === true;
  const classified = classifyLiveRules(rulesInput, options);
  const live = classified.filter((entry) => entry.route === 'live');
  const included = resolveAuxRepEntries(classified, options);
  if (included.length === 0) return null;

  let usesSim = false;
  let usesSdf = false;
  const age = included.some(readsStateAge);
  const usesGroup = age || part === 'member' || included.some(liveEntryReadsGroup);
  const groupResolve = split ? liveGroupReadResolver(live) : null;
  for (const entry of included) {
    if (!entry.conditionAst) continue;
    if (astUsesSimVar(entry.conditionAst)) usesSim = true;
    if (astReferencesVariable(entry.conditionAst, 'sdf')) usesSdf = true;
  }

  const blocks: string[] = [];
  included.forEach((entry, index) => {
    const { rule } = entry;
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  float ${tgt} = ${targetGlsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const glsl = liveConditionGlsl(entry.conditionAst, tgt, options.names, options.names2, groupResolve);
      if (glsl === null) return; // classified live + representable above; defensive
      lines.push(`  float cond${index} = ${glsl};`);
      lines.push(`  float ${matched} = (${tgt} > 0.5 && cond${index} == cond${index} && abs(cond${index}) < 1.0e30 && cond${index} != 0.0) ? 1.0 : 0.0;`);
    } else {
      lines.push(`  float ${matched} = (${tgt} > 0.5) ? 1.0 : 0.0;`);
    }
    if (index < 8) lines.push(`  condBits += ${matched} * ${fmtNum(2 ** index)};`);
    if (rule.action.type === 'set-state') {
      // Snapshot semantics, as on the main side: the write
      // lands in nextState only; later matching transitions
      // overwrite earlier ones (rule order, last wins).
      lines.push(`  nextState = (${matched} > 0.5) ? ${fmtNum(rule.action.state)} : nextState;`);
    } else if (rule.action.type === 'set-group') {
      // The proxy derives from the FULL live list, so the
      // value names the same group as on the main side.
      const proxy = liveGroupStateValue(live.map((e) => e.rule), rule.action.id);
      if (!split) {
        lines.push(`  nextState = (${matched} > 0.5) ? ${fmtNum(proxy)} : nextState;`);
      } else if (part === 'member') {
        lines.push(`  nextGroup = (${matched} > 0.5) ? ${fmtNum(proxy)} : nextGroup;`);
      }
    }
    blocks.push(lines.join('\n'));
  });

  return [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform sampler2D uAttrTex;',
    ...(usesSim ? ATTR_SIM_UNIFORM_LINES : []),
    ...(usesSdf && !usesSim ? ['uniform sampler2D uPosTex;'] : []),
    ...(usesSdf ? REP_SDF_UNIFORM_LINES : []),
    'uniform sampler2D uPrevTex;',
    ...(split ? ['uniform float uPrevYScale;'] : []),
    ...(usesGroup ? ['uniform sampler2D uMemberPrevTex;'] : []),
    'uniform float uTime;',
    'float kaloAttrChannel(vec4 a, int slot) {',
    '  if (slot == 0) return a.r;',
    '  if (slot == 1) return a.g;',
    '  if (slot == 2) return a.b;',
    '  return a.a;',
    '}',
    'float kaloGroupMembership(float av, int mode, float low, float high, bool invert) {',
    '  float m;',
    '  if (mode == 0) m = step(av, high);',
    '  else if (mode == 1) m = step(low, av);',
    '  else m = step(low, av) * step(av, high);',
    '  return invert ? 1.0 - m : m;',
    '}',
    ...(usesSdf ? REP_SDF_FUNCTION_LINES : []),
    'void main() {',
    '  vec4 attrData = texture2D(uAttrTex, vUv);',
    '  float v0 = attrData.r;',
    '  float v1 = attrData.g;',
    '  float v2 = attrData.b;',
    '  float v3 = attrData.a;',
    ...(usesSim ? ATTR_SIM_MAIN_LINES : []),
    ...(usesSdf && !usesSim ? ['  vec4 simPos = texture2D(uPosTex, vUv);'] : []),
    ...(usesSdf ? ['  float simSdf = uSdfEnabled ? repSdfDistance(simPos.xyz) : 1.0e6;'] : []),
    prevTexReadGlsl(split),
    '  float prevState = floor(prev.g * 255.0 + 0.5);',
    ...(usesGroup ? MEMBER_PREV_GLSL_LINES : []),
    ...(age ? ['  float simStateAge = memberPrev.a > 0.5 ? max(0.0, uTime - memberPrev.b) : 0.0;'] : []),
    '  float nextState = prevState;',
    ...(part === 'member' ? ['  float nextGroup = prevGroup;'] : []),
    '  float condBits = 0.0;',
    ...blocks,
    part === 'member'
      ? memberWriteGlsl(age, false)
      : `  gl_FragColor = vec4(${fmtNum(LIVE_RULE_MASK_FULL_PERMIT)}, nextState / 255.0, condBits, 0.0);`,
    '}',
    '',
  ].join('\n');
}

/**
 * The CPU twin of the Aux REP fragment (the state half of
 * evaluateLiveRuleStep, restricted to the Aux instance):
 * one step for one Aux particle. Only the entries
 * resolveAuxRepEntries selects are evaluated — targets and
 * conditions read the carried-in snapshot (slots 0..2 in
 * `input.slots`, the carried state in `vars.state`),
 * matched set-state / set-group actions apply in rule order
 * (last wins) to the returned state only, and set-group
 * resolves through the full live list's proxy derivation,
 * exactly as the fragment does. Group targets resolve
 * through the predicate def's membership over the slot
 * values (the fragment's kaloGroupMembership form).
 */
export function evaluateAuxRuleStep(
  classified: readonly LiveRuleClassification[],
  input: LiveRuleParticleInput,
  options: RuleEvalFragmentOptions,
): { state: number; enteredAt: number; stateage: number; matched: string[]; group: number } {
  const live = classified.filter((entry) => entry.route === 'live');
  const liveRules = live.map((entry) => entry.rule);
  const included = resolveAuxRepEntries(classified, options);
  const groupDefs = options.groupDefs ?? [];
  const matched: string[] = [];
  const vars: Record<string, number> = { ...input.vars };
  let state = typeof vars.state === 'number' && Number.isFinite(vars.state) ? vars.state : 0;
  const initialState = state;
  const now = vars.t ?? 0;
  const start = input.prevEnteredAt ?? now;
  vars.stateage = Math.max(0, now - start);
  // U7-1 EVENT-SCOPE (S-5): the group value is carried in
  // storage independent of the state (input.prevGroup),
  // exactly as in evaluateLiveRuleStep.
  let group = typeof input.prevGroup === 'number' && Number.isFinite(input.prevGroup)
    ? Math.max(0, Math.min(255, Math.round(input.prevGroup)))
    : 0;
  for (const [name, proxy] of liveGroupReadProxies(live)) {
    vars[name] = proxy > 0 && group === proxy ? 1 : 0;
  }
  for (const entry of included) {
    const { rule } = entry;
    let target = 0;
    if (rule.target.type === 'all') {
      target = 1;
    } else if (rule.target.type === 'predicate') {
      const p = rule.target;
      target = groupMembership(input.slots[p.slot] ?? 0, p.mode, p.low, p.high, p.invert);
    } else if (rule.target.type === 'group') {
      const targetId = rule.target.id;
      const def = groupDefs.find((d) => d.id === targetId);
      if (def && def.source.kind === 'predicate') {
        const p = def.source.predicate;
        target = groupMembership(input.slots[p.slot] ?? 0, p.mode, p.low, p.high, p.invert);
      }
    }
    if (target === 0) continue;
    if (entry.conditionAst) {
      for (let s = 0; s < ATTR_SLOT_COUNT_TOTAL; s++) vars[`slot${s}`] = input.slots[s] ?? 0;
      vars.g = target;
      vars.x = target;
      const value = evaluateCompiledExpressionWithVars(entry.conditionAst, vars);
      if (!Number.isFinite(value) || value === 0) continue;
    }
    matched.push(rule.id);
    if (rule.action.type === 'set-state') {
      state = rule.action.state;
    } else if (rule.action.type === 'set-group') {
      // S-5: set-group writes the group storage only —
      // the state is NOT overwritten (the pre-S-5 form
      // wrote the group proxy into the state, so a group
      // change silently rewrote the event state).
      group = liveGroupStateValue(liveRules, rule.action.id);
    }
  }
  const enteredAt = state !== initialState ? now : start;
  return { state, matched, group, enteredAt, stateage: Math.max(0, now - enteredAt) };
}

// ---------------------------------------------------------------------------
// WGSL twin (Grammar 2.0 stage 1, the WGSL slice): the REP as
// a WebGPU compute pass, and the coverage predicate the
// capability registry uses to decide which live-rule configs
// may stay on the WebGPU route.
//
// The WGSL REP is the fragment's twin, not a port of a
// different design: same classification, same permit
// semantics, same snapshot state transitions, same mask
// composition (the aggregate line is textually identical),
// same output layout (.r mask / .g state /255 / .b condition
// bits / .a display). It evaluates from the frame-start
// position / velocity storage buffers and the mirrored
// attribute texture, exactly the state the WebGL REP reads
// from the previous frame's sim targets, and writes a
// ping-pong storage buffer the step publishes into a texture
// for the velocity / position passes (lib/webgpuCompute.ts).
//
// What has NO WGSL home, and therefore makes a rule not
// representable here (the config keeps routing to WebGL):
//  - `den`: the density supply is a WebGL pass; the WebGPU
//    route has no density texture to sample.
//  - `hit` / `hits`: the contact pass is a WebGL pass; no
//    WGSL contact replay exists.
//  - slots 4..7 (the ext texture): the WebGPU route mirrors
//    only the main attribute texture.
// Two consumed actions are representable but their CONSUMERS
// live off-route, so they block coverage instead (see
// liveRulesWgslCoverable): spawn (the Aux pool is WebGL-only)
// and display (the points draw reads the WebGL REP texture).
// ---------------------------------------------------------------------------

/**
 * Emit the WGSL for one compiled live condition, or null when
 * a variable has no WGSL home (den / hit / hits / ext slots —
 * see the section header). The twin of liveConditionGlsl:
 * slot locals v0..v3 come from the mirrored attribute
 * texture, the sim locals carry the same names as the GLSL
 * fragment's, `t` reads the REP uniform's time, `state` the
 * carried-in state, `sdf` the REP's own SDF local.
 */
export function liveConditionWgsl(
  ast: CompiledAst,
  targetLocal: string,
  names: readonly string[],
  names2: readonly string[],
  extraResolve?: ((name: string) => string | null) | null,
): string | null {
  const lowerNames = [...normalizeAttrNames(names), ...normalizeAttrNames2(names2)]
    .map((name) => name.toLowerCase());
  const slotByName = new Map<string, number>();
  for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
    const key = lowerNames[slot];
    if (!slotByName.has(key)) slotByName.set(key, slot);
  }
  return astToWgsl(ast, (name) => {
    if (name === 'x' || name === 'g') return targetLocal;
    if (name === 't') return 'ru.time';
    if (name === 'state') return 'prevState';
    if (name === 'stateage') return 'simStateAge';
    if (name === 'wasrespawned') return 'simRespawn';
    if (name === 'sdf') return 'simSdf';
    if (name === 'hit' || name === 'hits') return null;
    if (name === 'prey' || name === 'pred') return null;
    if (name === 'predhold' || name === 'predage') return null;
    if (name === DENSITY_VAR_NAME) return null;
    const sim = simVarToGlsl(name);
    if (sim !== null) return sim;
    const extra = extraResolve ? extraResolve(name) : null;
    if (extra !== null) return extra;
    if (/^slot[0-7]$/.test(name)) {
      const slot = Number(name.slice(4));
      return slot < 4 ? `v${slot}` : null;
    }
    const target = slotByName.get(name);
    if (target === undefined || target >= 4) return null;
    return `v${target}`;
  });
}

/**
 * Can the WGSL REP evaluate this classified entry? Entries
 * without a condition are trivially representable; entries
 * whose condition has no WGSL form are not.
 */
export function liveRuleWgslRepresentable(
  entry: LiveRuleClassification,
  names: readonly string[],
  names2: readonly string[],
): boolean {
  if (!entry.conditionAst) return true;
  return liveConditionWgsl(entry.conditionAst, 'tgt', names, names2,
    liveEntryReadsGroup(entry) ? liveGroupReadResolver([entry], true) : null) !== null;
}

function targetWgsl(
  target: ParticleRuleTarget,
  groupDefs: readonly GpgpuGroupDef[],
): string {
  if (target.type === 'all') return '1.0';
  if (target.type === 'predicate') {
    const mode = { below: 0, above: 1, band: 2 }[target.mode];
    return `kaloGroupMembershipWgsl(kaloAttrChannelWgsl(attrData, ${target.slot}), ${mode}, ${fmtNum(target.low)}, ${fmtNum(target.high)}, ${target.invert ? 'true' : 'false'})`;
  }
  const def = groupDefs.find((d) => d.id === target.id);
  if (def && def.source.kind === 'predicate') {
    const p = def.source.predicate;
    const mode = { below: 0, above: 1, band: 2 }[p.mode];
    return `kaloGroupMembershipWgsl(kaloAttrChannelWgsl(attrData, ${p.slot}), ${mode}, ${fmtNum(p.low)}, ${fmtNum(p.high)}, ${p.invert ? 'true' : 'false'})`;
  }
  return '0.0'; // unreachable for live-classified rules
}

/**
 * Analytic SDF support for the WGSL REP: the twin of the
 * REP fragment's repSdfDistance (itself a port of the
 * velocity pass's abSdfDistance), reading the REP uniform
 * bundle instead of the velocity pass's. Emitted only when a
 * live condition reads `sdf`. While ru.sdfEnabled is 0 the
 * caller local reads +1e6.
 */
const REP_SDF_FUNCTION_WGSL_LINES: readonly string[] = [
  'fn repGyroidFieldWgsl(p: vec3f, sc: vec3f, size: f32) -> f32 {',
  '  let q = (p - sc) * (3.14159265 / max(size, 1.0));',
  '  return sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);',
  '}',
  'fn repSdfDistanceWgsl(p: vec3f) -> f32 {',
  '  let sc = vec3f(ru.sdfX, ru.sdfY, ru.sdfZ);',
  '  let d = p - sc;',
  '  if (ru.sdfShape == 0) {',
  '    return length(d) - ru.sdfSize;',
  '  } else if (ru.sdfShape == 1) {',
  '    let q = abs(d) - vec3f(ru.sdfSize);',
  '    return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);',
  '  } else if (ru.sdfShape == 2) {',
  '    let ringD = length(d.xz) - ru.sdfSize;',
  '    return length(vec2f(ringD, d.y)) - ru.sdfSize * 0.35;',
  '  } else if (ru.sdfShape == 4) {',
  '    return repGyroidFieldWgsl(p, sc, ru.sdfSize) * ru.sdfSize * 0.227;',
  '  }',
  '  let yc = clamp(d.y, -ru.sdfSize, ru.sdfSize);',
  '  return length(vec3f(d.x, d.y - yc, d.z)) - ru.sdfSize * 0.4;',
  '}',
];

/**
 * Build the WGSL REP compute program, or null when the pass
 * must not exist on the WebGPU route: the same null condition
 * as buildRuleEvalFragment (no live rule with a consumed
 * action), OR any classified rule the WGSL REP cannot
 * evaluate faithfully — a baked-fallback rule (its WebGL
 * approximation has no WGSL counterpart) or a live rule whose
 * condition is not WGSL-representable. Returning null for the
 * whole program (never a partial one) is what keeps the two
 * routes from silently diverging.
 */
export function buildRuleEvalWgsl(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  const classified = classifyLiveRules(rulesInput, options);
  if (classified.some((entry) => entry.route === 'baked-fallback')) return null;
  const live = classified.filter((entry) => entry.route === 'live');
  const consumed = live.filter((entry) => LIVE_RULE_CONSUMED_ACTIONS.includes(entry.rule.action.type));
  if (consumed.length === 0) return null;
  for (const entry of live) {
    if (!liveRuleWgslRepresentable(entry, options.names, options.names2)) return null;
  }

  let usesSim = false;
  let usesSdf = false;
  // U7-7 P-3: the separated form reads and writes the
  // membership texel in the upper half of the REP arrays.
  const split = options.groupSplit === true;
  const pulse = live.some(readsRespawn);
  const age = live.some(readsStateAge) || (split && pulse);
  const groupResolve = split ? liveGroupReadResolver(live, true) : null;
  for (const entry of live) {
    if (!entry.conditionAst) continue;
    if (astUsesSimVar(entry.conditionAst)) usesSim = true;
    if (astReferencesVariable(entry.conditionAst, 'sdf')) usesSdf = true;
  }

  // U7-1 EVENT-SCOPE (S-1): scoped permits, identical
  // semantics to the GLSL builder — per-force scope /
  // permit accumulators resolved after the rule blocks
  // (fgFinal below). A particle outside every gate rule's
  // scope keeps its permit; a force is denied only for a
  // particle in scope with no covering permit.
  const blocks: string[] = [];
  live.forEach((entry, index) => {
    const { rule } = entry;
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  let ${tgt} = ${targetWgsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const wgsl = liveConditionWgsl(entry.conditionAst, tgt, options.names, options.names2, groupResolve);
      if (wgsl === null) return; // representable-checked above; defensive
      lines.push(`  let cond${index} = ${wgsl};`);
      lines.push(`  let ${matched} = select(0.0, 1.0, (${tgt} > 0.5) && (cond${index} == cond${index}) && (abs(cond${index}) < 1.0e30) && (cond${index} != 0.0));`);
    } else {
      lines.push(`  let ${matched} = select(0.0, 1.0, ${tgt} > 0.5);`);
    }
    if (index < 8) lines.push(`  condBits += ${matched} * ${fmtNum(2 ** index)};`);
    if (rule.action.type === 'force-gate') {
      const forces: readonly string[] = rule.action.force === 'all' ? FORCE_NAMES : [rule.action.force];
      lines.push(`  let scope${index} = ${forceGateScopeGlsl(entry.conditionAst, tgt, true)};`);
      for (const name of forces) {
        const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
        lines.push(`  fgScope${cap} = max(fgScope${cap}, scope${index});`);
        lines.push(`  fgPermit${cap} = max(fgPermit${cap}, ${matched});`);
      }
    } else if (rule.action.type === 'kill') {
      lines.push(`  liveKill = max(liveKill, ${matched});`);
    } else if (rule.action.type === 'true-kill') {
      lines.push(`  liveTrueKill = max(liveTrueKill, ${matched});`);
    } else if (rule.action.type === 'fracture') {
      lines.push(`  liveFracture = max(liveFracture, ${matched});`);
    } else if (rule.action.type === 'spawn') {
      lines.push(`  liveSpawn = max(liveSpawn, ${matched});`);
    } else if (rule.action.type === 'display') {
      lines.push(`  liveDisplay = select(liveDisplay, ${fmtNum(1 + rule.action.size)}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'set-state') {
      lines.push(`  nextState = select(nextState, ${fmtNum(rule.action.state)}, ${matched} > 0.5);`);
      if (age && readsRespawn(entry)) lines.push(`  reentered = max(reentered, ${matched});`);
    } else if (rule.action.type === 'set-group') {
      const proxy = liveGroupStateValue(live.map((e) => e.rule), rule.action.id);
      lines.push(`  ${split ? 'nextGroup' : 'nextState'} = select(${split ? 'nextGroup' : 'nextState'}, ${fmtNum(proxy)}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'switch') {
      // RULE-SWITCH-WGSL: the pin latch — a matched switch
      // action overwrites the carried state in rule order
      // (last wins; a release travels the same path, unlike
      // the true-kill latch below). The twin of the GLSL
      // builder's switch branch.
      lines.push(`  livePinned = select(livePinned, ${rule.action.pinned ? '1.0' : '0.0'}, ${matched} > 0.5);`);
    }
    blocks.push(lines.join('\n'));
  });

  // S-1 scoped permits: per-force scope / permit
  // accumulators, resolved into the permit locals after
  // the rule blocks (fgFinal below).
  const fgCapNamesW = [...FORCE_NAMES, ...EXT_FORCE_NAMES, 'custom', 'meander'];
  const fgInit = fgCapNamesW.flatMap((name) => {
    const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
    return [
      `  var fgScope${cap} = 0.0;`,
      `  var fgPermit${cap} = 0.0;`,
    ];
  });
  const fgFinal = fgCapNamesW.map((name) => {
    const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
    return `  let fg${cap} = select(1.0, 0.0, (fgScope${cap} > 0.5) && (fgPermit${cap} < 0.5));`;
  });
  const maskTerms = [
    ...FORCE_NAMES.map((name) => {
      const local = `fg${name[0].toUpperCase()}${name.slice(1)}`;
      return `${local} * ${fmtNum(LIVE_RULE_FORCE_BITS[name])}`;
    }),
    ...EXT_FORCE_NAMES.map((name) => {
      const local = `fg${name[0].toUpperCase()}${name.slice(1)}`;
      return `${local} * ${fmtNum(LIVE_RULE_EXT_FORCE_BITS[name])}`;
    }),
    `fgCustom * ${fmtNum(LIVE_RULE_CUSTOM_FORCE_BIT)}`,
    `fgMeander * ${fmtNum(LIVE_RULE_MEANDER_FORCE_BIT)}`,
  ];

  return [
    '// Live rule evaluation pass (REP), WGSL twin of the',
    '// WebGL REP fragment (buildRuleEvalFragment): same',
    '// classification, permit semantics, snapshot state',
    '// transitions and output layout (.r mask / .g state /255',
    '// / .b condition bits / .a display). Bindings 1/2 are the',
    '// frame-start sim buffers (the previous step\'s outputs,',
    '// the state the WebGL REP reads from its sim textures),',
    '// binding 3 the mirrored attribute bake, bindings 4/5',
    '// the REP ping-pong (previous aggregate in, new aggregate',
    '// out). The step publishes the output into a texture the',
    '// velocity / position passes sample.',
    'struct RepUniforms {',
    '  texSize : u32,',
    '  time : f32,',
    '  ageDenom : f32,',
    '  radiusDenom : f32,',
    '  sdfEnabled : f32,',
    '  sdfShape : i32,',
    '  sdfX : f32,',
    '  sdfY : f32,',
    '  sdfZ : f32,',
    '  sdfSize : f32,',
    '  pad0 : f32,',
    '  pad1 : f32,',
    '};',
    '@group(0) @binding(0) var<uniform> ru : RepUniforms;',
    '@group(0) @binding(1) var<storage, read> posIn : array<vec4f>;',
    '@group(0) @binding(2) var<storage, read> velIn : array<vec4f>;',
    '@group(0) @binding(3) var attrTex : texture_2d<f32>;',
    ...(pulse ? ['@group(0) @binding(6) var<storage, read> respawnKind : array<u32>;'] : []),
    '@group(0) @binding(4) var<storage, read> repPrev : array<vec4f>;',
    '@group(0) @binding(5) var<storage, read_write> repOut : array<vec4f>;',
    'fn kaloAttrChannelWgsl(a: vec4f, slot: i32) -> f32 {',
    '  if (slot == 0) { return a.r; }',
    '  if (slot == 1) { return a.g; }',
    '  if (slot == 2) { return a.b; }',
    '  return a.a;',
    '}',
    'fn kaloGroupMembershipWgsl(av: f32, mode: i32, low: f32, high: f32, invert: bool) -> f32 {',
    '  var m = 0.0;',
    '  if (mode == 0) { m = step(av, high); }',
    '  else if (mode == 1) { m = step(low, av); }',
    '  else { m = step(low, av) * step(av, high); }',
    '  return select(m, 1.0 - m, invert);',
    '}',
    ...(usesSdf ? REP_SDF_FUNCTION_WGSL_LINES : []),
    '@compute @workgroup_size(64)',
    'fn main(@builtin(global_invocation_id) gid : vec3u) {',
    '  let idx = gid.x;',
    '  let texSizeU = ru.texSize;',
    '  if (idx >= texSizeU * texSizeU) { return; }',
    '  let attrData = textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);',
    '  let v0 = attrData.r;',
    '  let v1 = attrData.g;',
    '  let v2 = attrData.b;',
    '  let v3 = attrData.a;',
    ...(usesSim || usesSdf ? [
      '  let simPos = posIn[idx];',
    ] : []),
    ...(usesSim ? [
      '  let simVel = velIn[idx];',
      '  let simVelMag = length(simVel.xyz);',
      '  let simAgeN = clamp(simPos.w / ru.ageDenom, 0.0, 1.0);',
      '  let simRadN = clamp(length(simPos.xyz) / ru.radiusDenom, 0.0, 1.0);',
    ] : []),
    ...(usesSdf ? ['  let simSdf = select(1.0e6, repSdfDistanceWgsl(simPos.xyz), ru.sdfEnabled > 0.5);'] : []),
    '  let prev = repPrev[idx];',
    '  let prevState = floor(prev.g * 255.0 + 0.5);',
    ...(split ? [...MEMBER_PREV_WGSL_LINES, '  var nextGroup = prevGroup;'] : []),
    ...(age ? ['  let simStateAge = select(0.0, max(0.0, ru.time - memberPrev.b), memberPrev.a > 0.5);'] : []),
    ...(pulse ? ['  let simRespawn = select(0.0, 1.0, (respawnKind[idx] & 6u) != 0u);'] : []),
    ...(age ? ['  var reentered = 0.0;'] : []),
    '  var nextState = prevState;',
    ...fgInit,
    '  var liveKill = 0.0;',
    '  var liveTrueKill = 0.0;',
    '  var liveFracture = 0.0;',
    '  var liveSpawn = 0.0;',
    '  var liveDisplay = 0.0;',
    // The pin latch (RULE-SWITCH-WGSL) starts from the
    // previous output's bit 15 — the carried state (the
    // full-permit initial state has it 0 = unpinned). The
    // u32 bit test is the form the true-kill latch read-back
    // below already uses for bit 6.
    '  var livePinned = select(0.0, 1.0, (u32(prev.r + 0.5) & 32768u) != 0u);',
    '  var condBits = 0.0;',
    ...blocks,
    ...fgFinal,
    // True-kill latch (slice 1C), the WGSL bit-test form of
    // the fragment's mod(floor(prev.r / 64), 2) read-back:
    // prev.r is an exact small integer in a float, so the
    // u32 conversion is exact.
    '  liveTrueKill = max(liveTrueKill, select(0.0, 1.0, (u32(prev.r + 0.5) & 64u) != 0u));',
    `  let liveMask = ${maskTerms.join(' + ')} + liveKill * ${fmtNum(LIVE_RULE_KILL_BIT)} + liveTrueKill * ${fmtNum(LIVE_RULE_TRUE_KILL_BIT)} + liveFracture * ${fmtNum(LIVE_RULE_FRACTURE_BIT)} + liveSpawn * ${fmtNum(LIVE_RULE_SPAWN_BIT)} + livePinned * ${fmtNum(LIVE_RULE_PINNED_BIT)};`,
    '  repOut[idx] = vec4f(liveMask, nextState / 255.0, condBits, liveDisplay);',
    ...(split ? [
      `  repOut[idx + texSizeU * texSizeU] = vec4f(${fmtNum(LIVE_RULE_MASK_FULL_PERMIT)}, nextGroup / 255.0, ${age ? 'select(memberPrev.b, ru.time, memberPrev.a < 0.5 || nextState != prevState || reentered > 0.5), 1.0' : 'memberPrev.b, memberPrev.a'});`,
    ] : []),
    '}',
    '',
  ].join('\n');
}

/**
 * Build the WGSL velocity-effects program (the fx REP
 * sibling), or null when the pass must not exist on the
 * WebGPU route: no effective live rule classifies live with
 * a velocity-effects action, a rule classifies
 * baked-fallback, or any live rule is not
 * WGSL-representable. The twin of buildRuleVelEffectsFragment
 * (the same classification, the same condition inputs the
 * WGSL REP supports, the same effects composition) writing
 * the three parts into one storage array — part A at
 * [idx], part B at [idx + N], part C at [idx + 2N] — which
 * the step publishes into the carrier texture the velocity
 * pass reads in thirds, exactly the GLSL carrier's layout.
 * The pin latch is composed here from the REP output's
 * bit 15, as in the fragment; the velocity pass's fx block
 * is its only velocity-side carrier on this route
 * (RULE-SWITCH-WGSL plan B's direct tail zeroing was the
 * provisional carrier until this pass stood).
 */
export function buildRuleVelEffectsWgsl(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions,
): string | null {
  const classified = classifyLiveRules(rulesInput, options);
  if (classified.some((entry) => entry.route === 'baked-fallback')) return null;
  const live = classified.filter((entry) => entry.route === 'live');
  const fx = live.filter((entry) => LIVE_RULE_CONSUMED_ACTIONS_FX.includes(entry.rule.action.type));
  if (fx.length === 0) return null;
  for (const entry of live) {
    if (!liveRuleWgslRepresentable(entry, options.names, options.names2)) return null;
  }

  let usesSim = false;
  let usesSdf = false;
  const age = fx.some(readsStateAge);
  const pulse = fx.some(readsRespawn);
  const usesGroup = age || fx.some(liveEntryReadsGroup);
  const groupResolve = usesGroup ? liveGroupReadResolver(live, true) : null;
  for (const entry of fx) {
    if (!entry.conditionAst) continue;
    if (astUsesSimVar(entry.conditionAst)) usesSim = true;
    if (astReferencesVariable(entry.conditionAst, 'sdf')) usesSdf = true;
  }

  const blocks: string[] = [];
  fx.forEach((entry, index) => {
    const { rule } = entry;
    const tgt = `tgt${index}`;
    const matched = `matched${index}`;
    const lines: string[] = [];
    lines.push(`  let ${tgt} = ${targetWgsl(rule.target, options.groupDefs ?? [])};`);
    if (entry.conditionAst) {
      const wgsl = liveConditionWgsl(entry.conditionAst, tgt, options.names, options.names2, groupResolve);
      if (wgsl === null) return; // representable-checked above; defensive
      lines.push(`  let cond${index} = ${wgsl};`);
      lines.push(`  let ${matched} = select(0.0, 1.0, (${tgt} > 0.5) && (cond${index} == cond${index}) && (abs(cond${index}) < 1.0e30) && (cond${index} != 0.0));`);
    } else {
      lines.push(`  let ${matched} = select(0.0, 1.0, ${tgt} > 0.5);`);
    }
    if (rule.action.type === 'vel-scale') {
      lines.push(`  fxScale *= select(1.0, ${fmtNum(rule.action.factor)}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'vel-cap') {
      lines.push(`  fxCap = select(fxCap, min(fxCap, ${fmtNum(rule.action.max)}), ${matched} > 0.5);`);
    } else if (rule.action.type === 'vel-align') {
      lines.push(`  fxAlignDir = select(fxAlignDir, vec3f(${fmtNum(rule.action.direction[0])}, ${fmtNum(rule.action.direction[1])}, ${fmtNum(rule.action.direction[2])}), ${matched} > 0.5);`);
      lines.push(`  fxAlignAmt = select(fxAlignAmt, ${fmtNum(rule.action.amount)}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'pose') {
      lines.push(`  fxPoseSize = select(fxPoseSize, ${fmtNum(rule.action.size)}, ${matched} > 0.5);`);
      lines.push(`  fxPoseAlign = select(fxPoseAlign, ${rule.action.align ? '1.0' : '0.0'}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'rand') {
      const stream = ruleRandStream(rule.id) >>> 0;
      lines.push(`  fxRandAmt = select(fxRandAmt, ${fmtNum(rule.action.amount)}, ${matched} > 0.5);`);
      lines.push(`  fxStreamHi = select(fxStreamHi, ${fmtNum(Math.floor(stream / 65536))}, ${matched} > 0.5);`);
      lines.push(`  fxStreamLo = select(fxStreamLo, ${fmtNum(stream % 65536)}, ${matched} > 0.5);`);
    } else if (rule.action.type === 'switch') {
      lines.push(`  fxPinned = select(fxPinned, ${rule.action.pinned ? '1.0' : '0.0'}, ${matched} > 0.5);`);
    }
    blocks.push(lines.join('\n'));
  });

  return [
    '// Live rule velocity-effects pass, WGSL twin of the',
    '// WebGL velocity-effects fragments',
    '// (buildRuleVelEffectsFragment, parts 0/1/2): same',
    '// classification and effects composition, writing the',
    '// three parts into one storage array (A at [idx], B at',
    '// [idx + N], C at [idx + 2N]) that the step publishes',
    '// into the carrier texture (texSize x 3*texSize) the',
    '// velocity pass reads in thirds — the GLSL carrier\'s',
    '// layout. Bindings mirror the REP program\'s, with the',
    '// REP\'s new output at binding 4 (the state / pin',
    '// carry-in source) and the effects array out at 5.',
    'struct RepUniforms {',
    '  texSize : u32,',
    '  time : f32,',
    '  ageDenom : f32,',
    '  radiusDenom : f32,',
    '  sdfEnabled : f32,',
    '  sdfShape : i32,',
    '  sdfX : f32,',
    '  sdfY : f32,',
    '  sdfZ : f32,',
    '  sdfSize : f32,',
    '  pad0 : f32,',
    '  pad1 : f32,',
    '};',
    '@group(0) @binding(0) var<uniform> ru : RepUniforms;',
    '@group(0) @binding(1) var<storage, read> posIn : array<vec4f>;',
    '@group(0) @binding(2) var<storage, read> velIn : array<vec4f>;',
    '@group(0) @binding(3) var attrTex : texture_2d<f32>;',
    ...(pulse ? ['@group(0) @binding(6) var<storage, read> respawnKind : array<u32>;'] : []),
    '@group(0) @binding(4) var<storage, read> repPrev : array<vec4f>;',
    '@group(0) @binding(5) var<storage, read_write> fxOut : array<vec4f>;',
    'fn kaloAttrChannelWgsl(a: vec4f, slot: i32) -> f32 {',
    '  if (slot == 0) { return a.r; }',
    '  if (slot == 1) { return a.g; }',
    '  if (slot == 2) { return a.b; }',
    '  return a.a;',
    '}',
    'fn kaloGroupMembershipWgsl(av: f32, mode: i32, low: f32, high: f32, invert: bool) -> f32 {',
    '  var m = 0.0;',
    '  if (mode == 0) { m = step(av, high); }',
    '  else if (mode == 1) { m = step(low, av); }',
    '  else { m = step(low, av) * step(av, high); }',
    '  return select(m, 1.0 - m, invert);',
    '}',
    ...(usesSdf ? REP_SDF_FUNCTION_WGSL_LINES : []),
    '@compute @workgroup_size(64)',
    'fn main(@builtin(global_invocation_id) gid : vec3u) {',
    '  let idx = gid.x;',
    '  let texSizeU = ru.texSize;',
    '  if (idx >= texSizeU * texSizeU) { return; }',
    '  let attrData = textureLoad(attrTex, vec2i(i32(idx % texSizeU), i32(idx / texSizeU)), 0);',
    '  let v0 = attrData.r;',
    '  let v1 = attrData.g;',
    '  let v2 = attrData.b;',
    '  let v3 = attrData.a;',
    ...(usesSim || usesSdf ? [
      '  let simPos = posIn[idx];',
    ] : []),
    ...(usesSim ? [
      '  let simVel = velIn[idx];',
      '  let simVelMag = length(simVel.xyz);',
      '  let simAgeN = clamp(simPos.w / ru.ageDenom, 0.0, 1.0);',
      '  let simRadN = clamp(length(simPos.xyz) / ru.radiusDenom, 0.0, 1.0);',
    ] : []),
    ...(usesSdf ? ['  let simSdf = select(1.0e6, repSdfDistanceWgsl(simPos.xyz), ru.sdfEnabled > 0.5);'] : []),
    '  let prev = repPrev[idx];',
    '  let prevState = floor(prev.g * 255.0 + 0.5);',
    ...(usesGroup ? MEMBER_PREV_WGSL_LINES : []),
    ...(age ? ['  let simStateAge = select(0.0, max(0.0, ru.time - memberPrev.b), memberPrev.a > 0.5);'] : []),
    ...(pulse ? ['  let simRespawn = select(0.0, 1.0, (respawnKind[idx] & 6u) != 0u);'] : []),
    '  var fxScale = 1.0;',
    '  var fxCap = 1.0e30;',
    '  var fxAlignDir = vec3f(0.0, 1.0, 0.0);',
    '  var fxAlignAmt = 0.0;',
    '  var fxPoseSize = -1.0;',
    '  var fxPoseAlign = 0.0;',
    '  var fxRandAmt = 0.0;',
    '  var fxStreamHi = 0.0;',
    '  var fxStreamLo = 0.0;',
    // The pin latch starts from the REP output's bit 15 —
    // the carried state, exactly as the fragment and the
    // REP WGSL initialise theirs.
    '  var fxPinned = select(0.0, 1.0, (u32(prev.r + 0.5) & 32768u) != 0u);',
    ...blocks,
    '  let fxN = texSizeU * texSizeU;',
    '  fxOut[idx] = vec4f(fxScale, fxCap, fxAlignAmt, fxPoseSize);',
    '  fxOut[idx + fxN] = vec4f(fxAlignDir, fxPoseAlign);',
    '  fxOut[idx + fxN * 2u] = vec4f(fxRandAmt, fxStreamHi, fxStreamLo, fxPinned);',
    '}',
    '',
  ].join('\n');
}

/**
 * The capability predicate: may a config with these live
 * rules stay on the WebGPU route? True exactly when every
 * rule's live effect is reproduced by the WGSL REP and its
 * consumers:
 *  - every rule classifies 'live' or 'never' (a
 *    baked-fallback rule's approximation is WebGL-only), and
 *    every live rule is WGSL-representable;
 *  - no live consumed rule is a spawn or display action
 *    (their consumers — the Aux pool, the points draw's REP
 *    texture — exist on the WebGL route only);
 *  - while an attribute dynamic stage (dyn / feedback /
 *    chain) is active, no live condition reads a slot value:
 *    the WebGL REP reads the post-stage texture, the WGSL
 *    REP reads the mirrored bake, so a slot-reading condition
 *    would diverge (the caller resolves `attrDynamicActive`
 *    from the config, mirroring the registry's existing
 *    attr-* declarations).
 * Rules with unconsumed actions (color) never block: they are
 * inert on both routes.
 */
export function liveRulesWgslCoverable(
  rulesInput: readonly LiveParticleRule[],
  options: RuleEvalFragmentOptions & { attrDynamicActive?: boolean },
): boolean {
  const classified = classifyLiveRules(rulesInput, options);
  const reserved = new Set(['g', 'vel', 'age', 'rad', 'state', 'stateage', 'wasrespawned', 'sdf', 'hit', 'hits', DENSITY_VAR_NAME]);
  const slotVars = liveRuleConditionVariables(options.names, options.names2)
    .filter((name) => !reserved.has(name));
  for (const entry of classified) {
    if (entry.route === 'baked-fallback') return false;
    if (entry.route !== 'live') continue;
    if (!liveRuleWgslRepresentable(entry, options.names, options.names2)) return false;
    if (LIVE_RULE_CONSUMED_ACTIONS.includes(entry.rule.action.type)
      && (entry.rule.action.type === 'spawn' || entry.rule.action.type === 'display')) {
      return false;
    }
    if (options.attrDynamicActive && entry.conditionAst) {
      for (const name of slotVars) {
        if (astReferencesVariable(entry.conditionAst, name)) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Static hold for the live rule evaluation set
// (CGROUP-C4-RULE-HOLD-STATIC)
// ---------------------------------------------------------------------------

/**
 * Does a compiled live condition (or a set-attr value
 * expression, which compiles in the same variable set) read
 * `t`? The REP fragment binds uTime unconditionally, so a
 * condition reading only `t` changes every frame even though
 * it reads no sim variable and no density — the same hole
 * CGROUP-C3 found in the attribute grammar. Until this
 * predicate existed, no scan counted the read.
 */
export function liveConditionUsesTimeVar(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 't');
}

/**
 * Does a compiled live condition read `state`? The previous
 * output's .g is bound unconditionally, and until this
 * predicate existed no scan counted the read. `state` is
 * the one condition input that is the REP's own previous
 * output (a feedback input), so its volatility treatment
 * differs from every other variable: see
 * classifyLiveRuleSetHold.
 */
export function liveConditionUsesStateVar(ast: CompiledAst): boolean {
  return astReferencesVariable(ast, 'state');
}

/**
 * The dependency classification of one classified live rule
 * set, for the static hold (CGROUP-C4-RULE-HOLD-STATIC).
 *
 * The temporal semantics of the ACTIONS need no classifier:
 * they are derived from the action union and the twin's
 * composition rules (permit = OR, vel-scale = product,
 * vel-cap = min, vel-align / time-scale / pose / rand /
 * display / set-state = last-wins, the true-kill and pin
 * latches are inherited inputs). Under an invariant matched
 * set every action kind re-evaluates to the same output —
 * no action in the current semantics accumulates (the
 * live timeFactor is a last-wins constant, not an integral),
 * so there is no non-idempotent effect to compensate for.
 * What decides hold safety is therefore entirely on the
 * input side, which is what this class records:
 *
 *  - Dynamic inputs (the value can change while the rule
 *    signature and the bake generation stand): `t`, the sim
 *    variables vel / age / rad, `den`, `sdf`, hit / hits,
 *    prey / pred, predhold, predage, and the centroid
 *    aggregates (their components refresh from the position
 *    readback). A single dynamic read anywhere in the set —
 *    in a condition OR in a set-attr value expression —
 *    makes the whole set dynamic: the REP evaluates the
 *    effective list in one pass into one texture, so the
 *    operative granularity is the set, never the rule.
 *  - Attribute slot reads (slots 0..3, by `slotN` or by
 *    channel name; predicate targets read their slot, group
 *    targets resolve membership from the attribute values
 *    and so read every slot): static exactly when the
 *    caller-supplied per-slot flags say the pre-write
 *    attribute texture is static for that slot (the
 *    CGROUP-C3 composition). Ext slots 4..7 read the ext
 *    bake — a static input, tracked by texture identity in
 *    the wiring, not by this class.
 *  - Bake aggregates (count / fraction / mean / max): pure
 *    functions of the pristine bake — static while the bake
 *    generation stands.
 *  - `state` reads: the feedback input. While no live rule
 *    WRITES state (set-state / set-group), the carried state
 *    is frozen at its initial value and a read is a read of
 *    a constant. While a writer coexists with a reader, the
 *    evaluation can transition autonomously under invariant
 *    external inputs (a state==0 -> 1 -> 2 chain), and
 *    holding would change the trajectory — the set is then
 *    not hold-safe. The inherited mask latches (true-kill,
 *    pin) need no condition of their own: under an invariant
 *    matched set they are invariant too.
 *  - The same-evaluation designation (two-phase evaluation):
 *    the immediate visibility of a transition inside one
 *    evaluation is the design intent, so a designated set
 *    is never held.
 *
 * Aggregate kinds: the caller names the dynamic (centroid)
 * variables through `dynamicAggregateNames` (see
 * liveAggregateVariableNames). While bindings exist but the
 * option is omitted, EVERY aggregate variable counts as
 * dynamic — the safe side for a caller that cannot tell the
 * kinds apart.
 */
export interface LiveRuleSetHoldClass {
  /** Any live entry's condition or set-attr value reads `t`. */
  readsTime: boolean;
  /** Any live entry reads vel / age / rad. */
  readsSim: boolean;
  /** Any live entry reads `den`. */
  readsDensity: boolean;
  /** Any live entry reads `sdf`. */
  readsSdf: boolean;
  /** Any live entry reads hit / hits. */
  readsContact: boolean;
  /** Any live entry reads prey / pred. */
  readsPredation: boolean;
  /** Any live entry reads predhold. */
  readsPredHold: boolean;
  /** Any live entry reads predage. */
  readsPredAge: boolean;
  /** Any live entry reads an aggregate variable at all. */
  readsAggregate: boolean;
  /** Any live entry reads a centroid (dynamic) aggregate variable. */
  readsDynamicAggregate: boolean;
  /** Any live entry reads `state` (or, in the separated
   *  form, the group — the same kind of feedback input). */
  readsState: boolean;
  /** Any live entry writes state (set-state / set-group). */
  hasStateWriter: boolean;
  /** Per-slot (0..3) attribute reads: `slotN`, the slot's
   *  channel name, a predicate target on the slot, or any
   *  group target (membership reads every slot). */
  readsAttrSlot: readonly [boolean, boolean, boolean, boolean];
  /** Any live entry reads an ext slot (4..7) — the ext bake,
   *  a static input; recorded for the breakdown only. */
  readsExtSlot: boolean;
  /** Any attribute read (condition, value expression or
   *  target) lands on a slot 0..3 whose static flag is not
   *  set (or not supplied). */
  readsDynamicAttrSlot: boolean;
  /** The same-evaluation designation stands for this set. */
  twoPhase: boolean;
  /** At least one entry classifies 'live'. */
  anyLive: boolean;
  /**
   * The set may be held: at least one live entry exists and
   * no live entry's evaluation can change while the rule
   * signature and the bake generation stand — no dynamic
   * input is read, attribute reads land only on static
   * slots, no state reader coexists with a state writer,
   * and the same-evaluation designation does not stand.
   * Re-evaluating such a set reproduces the identical
   * output (the twin's step is a pure function of these
   * inputs, and the inherited inputs cannot self-evolve
   * under the state condition), so holding the first
   * evaluation's output until the signature or the bake
   * generation changes is result-identical to evaluating
   * every frame.
   */
  holdSafe: boolean;
}

export function classifyLiveRuleSetHold(
  classified: readonly LiveRuleClassification[],
  options: {
    names: readonly string[];
    names2: readonly string[];
    aggregateBindings?: readonly LiveAggregateBindingLike[];
    /**
     * The aggregate variable names whose supply is dynamic
     * (the centroid bindings' variables — see
     * liveAggregateVariableNames). Omitted while bindings
     * exist = every aggregate variable is dynamic.
     */
    dynamicAggregateNames?: readonly string[];
    /**
     * Per-slot (0..3) static flags for the pre-write
     * attribute texture (the CGROUP-C3 composition). A slot
     * whose flag is false or absent counts as dynamic.
     */
    attrSlotStatic?: readonly boolean[];
    /** The same-evaluation designation stands for this set. */
    twoPhase?: boolean;
  },
): LiveRuleSetHoldClass {
  const bindings = options.aggregateBindings ?? [];
  const allAggregateNames = liveAggregateVariableNames(bindings);
  const dynamicAggregateNames = new Set<string>(
    options.dynamicAggregateNames ?? allAggregateNames,
  );
  const lowerNames = [
    ...normalizeAttrNames(options.names).map((name) => name.toLowerCase()),
    ...normalizeAttrNames2(options.names2).map((name) => name.toLowerCase()),
  ];
  let readsTime = false;
  let readsSim = false;
  let readsDensity = false;
  let readsSdf = false;
  let readsContact = false;
  let readsPredation = false;
  let readsPredHold = false;
  let readsPredAge = false;
  let readsAggregate = false;
  let readsDynamicAggregate = false;
  let readsState = false;
  let hasStateWriter = false;
  let readsExtSlot = false;
  const readsAttrSlot: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  let anyLive = false;

  const scanAst = (ast: CompiledAst): void => {
    if (liveConditionUsesTimeVar(ast) || astReferencesVariable(ast, 'stateage')) readsTime = true;
    if (astUsesSimVar(ast) || astReferencesVariable(ast, 'wasrespawned')) readsSim = true;
    if (astUsesDensityVar(ast)) readsDensity = true;
    if (astReferencesVariable(ast, 'sdf')) readsSdf = true;
    if (liveConditionUsesContactVars(ast)) readsContact = true;
    if (liveConditionUsesPredationVars(ast)) readsPredation = true;
    if (liveConditionUsesPredholdVar(ast)) readsPredHold = true;
    if (liveConditionUsesPredageVar(ast)) readsPredAge = true;
    if (liveConditionUsesStateVar(ast)) readsState = true;
    if (bindings.length > 0 && astUsesAggregateVar(ast, bindings)) {
      readsAggregate = true;
      for (const name of allAggregateNames) {
        if (dynamicAggregateNames.has(name) && astReferencesVariable(ast, name)) {
          readsDynamicAggregate = true;
          break;
        }
      }
    }
    for (let slot = 0; slot < ATTR_SLOT_COUNT_TOTAL; slot++) {
      const byIndex = astReferencesVariable(ast, `slot${slot}`);
      const name = lowerNames[slot];
      const byName = !!name && astReferencesVariable(ast, name);
      if (!byIndex && !byName) continue;
      if (slot < 4) readsAttrSlot[slot] = true;
      else readsExtSlot = true;
    }
  };

  for (const entry of classified) {
    if (entry.route !== 'live') continue;
    anyLive = true;
    if (entry.conditionAst) scanAst(entry.conditionAst);
    if (entry.setAttrExprAst) scanAst(entry.setAttrExprAst);
    // U7-7 P-3: a group read is a feedback input exactly as
    // a state read is, and hasStateWriter below already
    // counts the set-group writers.
    if (liveEntryReadsGroup(entry)) readsState = true;
    if (entry.rule.action.type === 'set-state' || entry.rule.action.type === 'set-group') {
      hasStateWriter = true;
    }
    const target = entry.rule.target;
    if (target.type === 'predicate') {
      readsAttrSlot[target.slot] = true;
    } else if (target.type === 'group') {
      // Group membership resolves from the attribute values
      // (the shader evaluates a predicate-source group from
      // the live texture; the twin from the bake attr data),
      // so a group target reads every slot.
      readsAttrSlot[0] = true;
      readsAttrSlot[1] = true;
      readsAttrSlot[2] = true;
      readsAttrSlot[3] = true;
    }
  }

  const attrSlotStatic = options.attrSlotStatic ?? [];
  let readsDynamicAttrSlot = false;
  for (let slot = 0; slot < 4; slot++) {
    if (readsAttrSlot[slot] && attrSlotStatic[slot] !== true) {
      readsDynamicAttrSlot = true;
    }
  }
  const twoPhase = options.twoPhase === true;
  const holdSafe = anyLive
    && !readsTime
    && !readsSim
    && !readsDensity
    && !readsSdf
    && !readsContact
    && !readsPredation
    && !readsPredHold
    && !readsPredAge
    && !readsDynamicAggregate
    && !readsDynamicAttrSlot
    && !(readsState && hasStateWriter)
    && !twoPhase;
  return {
    readsTime,
    readsSim,
    readsDensity,
    readsSdf,
    readsContact,
    readsPredation,
    readsPredHold,
    readsPredAge,
    readsAggregate,
    readsDynamicAggregate,
    readsState,
    hasStateWriter,
    readsAttrSlot,
    readsExtSlot,
    readsDynamicAttrSlot,
    twoPhase,
    anyLive,
    holdSafe,
  };
}

/**
 * The execution gate for the live rule evaluation set under
 * the static hold (CGROUP-C4-RULE-HOLD-STATIC) — the same
 * shape as the attribute stages' gate (attrPassShouldRun).
 *
 * A set that is not hold-safe keeps the legacy cadence
 * EXACTLY: evaluate on frame-counter multiples of the user
 * interval, hold the output between evaluations. The user
 * interval (gpgpuRuleEvalInterval) remains a floor for every
 * set — nothing ever evaluates more often than it allows.
 *
 * A hold-safe set's output is a pure function of the rule
 * signature and the bake generation (classifyLiveRuleSetHold),
 * so it evaluates only when it has not evaluated since the
 * passes were (re)built, or when an input changed — the
 * wiring folds the bake generation into `inputChanged`
 * through the bake / ext-bake texture identities (a rebake
 * mints a fresh DataTexture) and the final attribute stage's
 * signature.
 */
export interface LiveRuleHoldGateInput {
  /** The gate's own frame counter (increments once per frame while the pass stands). */
  frame: number;
  /** The resolved user interval (>= 1). */
  interval: number;
  /** The set classified hold-safe. */
  holdSafe: boolean;
  /** The pass has produced an output since it was (re)built. */
  hasOutput: boolean;
  /** A bake / ext-bake texture identity changed, or the final
   *  attribute stage's signature changed, since this gate
   *  last evaluated. */
  inputChanged: boolean;
}

export function liveRuleHoldShouldRun(gate: LiveRuleHoldGateInput): boolean {
  if (!gate.holdSafe) {
    return gate.frame % gate.interval === 0;
  }
  return !gate.hasOutput || gate.inputChanged;
}
