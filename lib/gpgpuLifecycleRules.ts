/**
 * Lifecycle & daemon rules (unit LIFECYCLE-DEMON): the
 * birth / life / death assembly and the daemon table, as one
 * serialised document in the `gpgpuLifecycle` key
 * ('' = no definition = legacy behaviour everywhere).
 *
 * Not to be confused with lib/gpgpuLifecycle.ts (Phase AB):
 * that module is the spawn-timing grammar (burst / rate /
 * boundary kill). This module is the RULE-side assembly the
 * placement sheet scoped: stages and daemons are authored
 * once and translated into ordinary live rules, then merged
 * into the effective live rule list exactly the way the
 * predation rules are (lib/gpgpuPredation.ts is the
 * precedent: user rules first, generated rules appended,
 * ids the user already owns are skipped).
 *
 * The stages are organisational: a stage is a live rule
 * with a reserved id (lifecycle-birth / -life / -death),
 * the author's own condition in the live expression
 * grammar, and an action from the live action vocabulary —
 * there is no second condition or action language. The
 * daemons are the systematic kill rows (RealFlow's daemon
 * idea in this grammar's terms): a quantity (age / speed /
 * density / radius — the live condition variables age /
 * vel / den / rad), a direction and a threshold, translated
 * to a kill rule whose condition is the comparison. A
 * daemon kill is an ordinary kill by default, so the
 * death route (respawn discipline, spawn-on-death
 * downstream) is the shared one; since unit U2-1 a daemon
 * row may instead select the true-kill (see the kill-kind
 * selection below — the stage actions already carried the
 * full live vocabulary, the daemons were the fixed ones).
 *
 * The splits (also U2-1) are the composition convention
 * for division: one authored row with one condition,
 * translated into a PAIR of live rules under reserved
 * ids — a true-kill rule (lifecycle-split-<n>) and a
 * spawn rule (lifecycle-split-<n>-spawn) sharing the
 * condition. In one evaluation the parent's REP mask
 * therefore carries the true-kill latch (bit 6) and the
 * spawn pulse (bit 13) together; the Aux level-1
 * ruleSpawn mode consumes the pulse and births children
 * at the parent's pre-update position, and the Aux
 * inheritance write records the parent's attribute slots
 * and species for them — the inherit leg of the
 * composition needs no extra wiring. How MANY children a
 * split births is the Aux side's decision (the slot scan
 * and the intensity-capped hash gate), exactly the
 * ruleSpawn division of labour: the split row carries no
 * count, and an exact per-parent count is not something
 * the current Aux gate offers. The true-kill leg acts
 * whether or not the Aux chain is in ruleSpawn mode; the
 * spawn leg births only while it is. Downstream
 * (U3-6's spawn.mode 'split') refers to a composition by
 * its primary id, lifecycle-split-<n>.
 *
 * Since unit U3-6c1 a split row may instead carry a fixed
 * child count (`count`): the RESERVED form of the
 * composition. The count lives on the rule side, as one
 * fixed positive integer the row owns; rows written before
 * U3-6c1 carry no count and stay the unreserved form above,
 * behaviour unchanged. For a reserved split the pair's bits
 * are the REQUEST, not the confirmation: the parent is
 * true-killed only when the reservation junction
 * (lib/auxSplitReservation.ts, the pure source of truth
 * for the grant decision) secures all N child slots for
 * that parent in the same tick, and exactly those N
 * children are born — all-or-nothing. A parent whose
 * reservation is refused is not killed by the split and
 * births nothing through it; the refusal neither carries
 * over to a later tick nor suppresses the parent's
 * ordinary death. A count that is present but not a
 * positive integer breaks the row: the row drops at parse
 * (the daemon rows' discipline), so a broken count can
 * never kill a parent.
 *
 * Failure discipline mirrors the other serialised
 * documents: broken stages and daemon rows drop
 * individually; a stage whose rule fails validation drops
 * as a whole; an unparseable document is no definition.
 */

import {
  buildRuleEvalFragment,
  validateLiveParticleRule,
  type LiveParticleRule,
  type LiveParticleRuleAction,
  type RuleEvalFragmentOptions,
} from './gpgpuParticleRulesLive';
import {
  resolveLiveRulesWithPredation,
  type PredationConfigSlice,
} from './gpgpuPredation';
import { DENSITY_VAR_NAME } from './gpgpuDensity';

export type LifecycleStageName = 'birth' | 'life' | 'death';

export interface LifecycleStageDef {
  /** Live condition expression; '' = always true. */
  condition: string;
  action: LiveParticleRuleAction;
}

export type LifecycleDaemonKind = 'age' | 'speed' | 'density' | 'radius';

export interface LifecycleDaemonDef {
  kind: LifecycleDaemonKind;
  mode: 'above' | 'below';
  threshold: number;
  /** Kill kind (unit U2-1); documents written before U2-1
   *  carry no such field and parse as 'ordinary'. */
  kill: LifecycleKillKind;
}

/** The kill a daemon performs (unit U2-1): 'ordinary' is
 *  the shared death route (kill, then the respawn
 *  discipline); 'true' is the true-kill — the particle is
 *  parked and never respawns. The stage actions select
 *  between the two through the live action vocabulary
 *  itself ('kill' / 'true-kill'). */
export type LifecycleKillKind = 'ordinary' | 'true';

/** One split row of the composition convention (unit
 *  U2-1): when the condition matches, the parent is
 *  true-killed and the spawn pulse fires in the same
 *  evaluation, so the Aux ruleSpawn births inheriting
 *  children at the parent's position. The row is the
 *  whole authoring surface — the pair of live rules it
 *  becomes is derived, never authored separately. */
export interface LifecycleSplitDef {
  /** Live condition expression; '' = always true. */
  condition: string;
  /** Fixed child count of the reserved form (unit
   *  U3-6c1): the parent is replaced by exactly this many
   *  children, and only when the reservation junction
   *  secures all of them in one tick. Absent = the
   *  unreserved U2-1 form (the Aux gate decides how many
   *  children a split births). */
  count?: number;
}

export interface GpgpuLifecycleDef {
  birth: LifecycleStageDef | null;
  life: LifecycleStageDef | null;
  death: LifecycleStageDef | null;
  daemons: readonly LifecycleDaemonDef[];
  splits: readonly LifecycleSplitDef[];
}

export const LIFECYCLE_MAX_DAEMONS = 16;
export const LIFECYCLE_MAX_SPLITS = 16;
export const LIFECYCLE_STAGE_NAMES: readonly LifecycleStageName[] = ['birth', 'life', 'death'];
export const LIFECYCLE_DAEMON_KINDS: readonly LifecycleDaemonKind[] = ['age', 'speed', 'density', 'radius'];

/** The live condition variable each daemon kind reads. */
export const LIFECYCLE_DAEMON_VARS: Readonly<Record<LifecycleDaemonKind, string>> = {
  age: 'age',
  speed: 'vel',
  density: DENSITY_VAR_NAME,
  radius: 'rad',
};

export const LIFECYCLE_RULE_IDS: Readonly<Record<LifecycleStageName, string>> = {
  birth: 'lifecycle-birth',
  life: 'lifecycle-life',
  death: 'lifecycle-death',
};

export function lifecycleDaemonRuleId(index: number): string {
  return `lifecycle-daemon-${index}`;
}

/** The primary (true-kill) id of a split composition —
 *  the identifier downstream refers to the split by. */
export function lifecycleSplitRuleId(index: number): string {
  return `lifecycle-split-${index}`;
}

/** The spawn half of a split composition. */
export function lifecycleSplitSpawnRuleId(index: number): string {
  return `lifecycle-split-${index}-spawn`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStage(raw: unknown, name: LifecycleStageName): LifecycleStageDef | null {
  if (!isRecord(raw)) return null;
  const condition = typeof raw.condition === 'string' ? raw.condition : '';
  const candidate = {
    id: LIFECYCLE_RULE_IDS[name],
    enabled: true,
    target: { type: 'all' },
    condition,
    action: raw.action,
  };
  const rule = validateLiveParticleRule(candidate);
  if (!rule) return null;
  return { condition: rule.condition, action: rule.action };
}

function parseDaemon(raw: unknown): LifecycleDaemonDef | null {
  if (!isRecord(raw)) return null;
  if (!LIFECYCLE_DAEMON_KINDS.includes(raw.kind as LifecycleDaemonKind)) return null;
  if (raw.mode !== 'above' && raw.mode !== 'below') return null;
  if (typeof raw.threshold !== 'number' || !Number.isFinite(raw.threshold)) return null;
  return {
    kind: raw.kind as LifecycleDaemonKind,
    mode: raw.mode,
    threshold: raw.threshold,
    kill: raw.kill === 'true' ? 'true' : 'ordinary',
  };
}

function parseSplit(raw: unknown, index: number): LifecycleSplitDef | null {
  if (!isRecord(raw)) return null;
  const condition = typeof raw.condition === 'string' ? raw.condition : '';
  const probe = validateLiveParticleRule({
    id: lifecycleSplitRuleId(index),
    enabled: true,
    target: { type: 'all' },
    condition,
    action: { type: 'true-kill' },
  });
  if (!probe) return null;
  if (raw.count !== undefined) {
    // The reserved form (unit U3-6c1): the count must be
    // one fixed positive integer. Anything else breaks
    // the row — it drops, like a broken daemon row, so a
    // broken count can never kill a parent.
    if (typeof raw.count !== 'number' || !Number.isInteger(raw.count) || raw.count <= 0) {
      return null;
    }
    return { condition: probe.condition, count: raw.count };
  }
  return { condition: probe.condition };
}

/** The reservation count of a split row (unit U3-6c1):
 *  the fixed positive integer of the reserved form, or
 *  null for the unreserved form. */
export function lifecycleSplitReservationCount(split: LifecycleSplitDef): number | null {
  return typeof split.count === 'number' && Number.isInteger(split.count) && split.count > 0
    ? split.count
    : null;
}

/** The reserved splits of a definition, in row order,
 *  each with the primary id downstream refers to it by —
 *  the rule side of the reservation junction
 *  (lib/auxSplitReservation.ts). */
export function reservedLifecycleSplits(
  def: GpgpuLifecycleDef | null | undefined,
): { index: number; id: string; count: number }[] {
  if (!def) return [];
  const out: { index: number; id: string; count: number }[] = [];
  (def.splits ?? []).forEach((split, index) => {
    const count = lifecycleSplitReservationCount(split);
    if (count !== null) out.push({ index, id: lifecycleSplitRuleId(index), count });
  });
  return out;
}

/** Parse the entity key. Null = no definition (empty,
 *  unparseable, or nothing usable inside). */
export function parseLifecycle(data: string | null | undefined): GpgpuLifecycleDef | null {
  if (!data) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const def: GpgpuLifecycleDef = {
    birth: parseStage(parsed.birth, 'birth'),
    life: parseStage(parsed.life, 'life'),
    death: parseStage(parsed.death, 'death'),
    daemons: Array.isArray(parsed.daemons)
      ? parsed.daemons
        .map(parseDaemon)
        .filter((d): d is LifecycleDaemonDef => d !== null)
        .slice(0, LIFECYCLE_MAX_DAEMONS)
      : [],
    splits: Array.isArray(parsed.splits)
      ? parsed.splits
        .map((raw, index) => parseSplit(raw, index))
        .filter((s): s is LifecycleSplitDef => s !== null)
        .slice(0, LIFECYCLE_MAX_SPLITS)
      : [],
  };
  return def.birth || def.life || def.death || def.daemons.length > 0 || def.splits.length > 0 ? def : null;
}

export function serializeLifecycle(def: GpgpuLifecycleDef | null | undefined): string {
  if (!def) return '';
  const splits = def.splits ?? [];
  if (!def.birth && !def.life && !def.death && def.daemons.length === 0 && splits.length === 0) return '';
  return JSON.stringify({
    birth: def.birth,
    life: def.life,
    death: def.death,
    daemons: def.daemons,
    splits,
  });
}

/** The daemon's kill condition in the live grammar. */
export function lifecycleDaemonCondition(daemon: LifecycleDaemonDef): string {
  const variable = LIFECYCLE_DAEMON_VARS[daemon.kind];
  const op = daemon.mode === 'above' ? '>' : '<';
  return `${variable} ${op} ${String(daemon.threshold)}`;
}

/** Translate a definition into ordinary live rules
 *  (stages in birth / life / death order, then daemons,
 *  then the split pairs). A reserved split (unit U3-6c1)
 *  builds the same pair as an unreserved one: the pair is
 *  the request surface, and the reservation junction
 *  (lib/auxSplitReservation.ts) is what confirms a
 *  reserved split's true-kill — the translation itself
 *  does not decide it. */
export function buildLifecycleRules(def: GpgpuLifecycleDef | null | undefined): LiveParticleRule[] {
  if (!def) return [];
  const out: LiveParticleRule[] = [];
  for (const name of LIFECYCLE_STAGE_NAMES) {
    const stage = def[name];
    if (!stage) continue;
    const rule = validateLiveParticleRule({
      id: LIFECYCLE_RULE_IDS[name],
      enabled: true,
      target: { type: 'all' },
      condition: stage.condition,
      action: stage.action,
    });
    if (rule) out.push(rule);
  }
  def.daemons.forEach((daemon, index) => {
    const rule = validateLiveParticleRule({
      id: lifecycleDaemonRuleId(index),
      enabled: true,
      target: { type: 'all' },
      condition: lifecycleDaemonCondition(daemon),
      action: daemon.kill === 'true' ? { type: 'true-kill' } : { type: 'kill' },
    });
    if (rule) out.push(rule);
  });
  (def.splits ?? []).forEach((split, index) => {
    const killHalf = validateLiveParticleRule({
      id: lifecycleSplitRuleId(index),
      enabled: true,
      target: { type: 'all' },
      condition: split.condition,
      action: { type: 'true-kill' },
    });
    if (killHalf) out.push(killHalf);
    const spawnHalf = validateLiveParticleRule({
      id: lifecycleSplitSpawnRuleId(index),
      enabled: true,
      target: { type: 'all' },
      condition: split.condition,
      action: { type: 'spawn' },
    });
    if (spawnHalf) out.push(spawnHalf);
  });
  return out;
}

export interface LifecycleConfigSlice extends PredationConfigSlice {
  gpgpuParticleRulesLive?: string;
  gpgpuLifecycle?: string;
}

/**
 * The effective live rule list with the lifecycle rules
 * appended: the predation-merged list first (user rules,
 * then predation), the lifecycle rules last, skipping any
 * whose id the earlier list already owns. While no
 * lifecycle definition parses, this returns the
 * predation-merged list itself.
 */
export function mergeLifecycleRules(
  baseRules: readonly LiveParticleRule[],
  cfg: LifecycleConfigSlice,
): LiveParticleRule[] {
  const generated = buildLifecycleRules(parseLifecycle(cfg.gpgpuLifecycle ?? ''));
  if (generated.length === 0) return [...baseRules];
  const owned = new Set(baseRules.map((rule) => rule.id));
  return [...baseRules, ...generated.filter((rule) => !owned.has(rule.id))];
}

export function resolveLiveRulesWithLifecycle(
  cfg: LifecycleConfigSlice,
): LiveParticleRule[] {
  return mergeLifecycleRules(resolveLiveRulesWithPredation(cfg), cfg);
}

/**
 * Whether the lifecycle-merged effective list carries a
 * rule with the given action — the merged counterpart of
 * liveRulesHaveAction (which reads the user list alone).
 * The kill-family consumption resolves through here (unit
 * #501, the killfix) so a lifecycle-only document's kill /
 * true-kill / split / spawn rules enable exactly like
 * user-written ones; the REP itself already evaluates the
 * merged list, so the enablement now reads the same list
 * the marking side does.
 */
export function liveRulesWithLifecycleHaveAction(
  cfg: LifecycleConfigSlice,
  actionType: LiveParticleRuleAction['type'],
): boolean {
  return resolveLiveRulesWithLifecycle(cfg).some((rule) => rule.action.type === actionType);
}

/**
 * Whether any effective rule stands in the
 * lifecycle-merged list — the merged counterpart of
 * hasEffectiveLiveRules (which reads the user list alone).
 */
export function hasEffectiveLiveRulesWithLifecycle(
  cfg: LifecycleConfigSlice,
): boolean {
  return resolveLiveRulesWithLifecycle(cfg).length > 0;
}

/**
 * Whether the REP stands for the lifecycle-merged list —
 * the lifecycle counterpart of predationRepStands, for the
 * runtime's attribute-consumer standing check (a
 * lifecycle-only config must stand the bake too).
 */
export function lifecycleRepStands(
  cfg: LifecycleConfigSlice,
  options: RuleEvalFragmentOptions,
): boolean {
  if (!parseLifecycle(cfg.gpgpuLifecycle ?? '')) return false;
  return buildRuleEvalFragment(resolveLiveRulesWithLifecycle(cfg), options) !== null;
}
