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
 * daemon kill is an ordinary kill, so the death route
 * (respawn discipline, spawn-on-death downstream) is the
 * shared one.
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
}

export interface GpgpuLifecycleDef {
  birth: LifecycleStageDef | null;
  life: LifecycleStageDef | null;
  death: LifecycleStageDef | null;
  daemons: readonly LifecycleDaemonDef[];
}

export const LIFECYCLE_MAX_DAEMONS = 16;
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
  };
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
  };
  return def.birth || def.life || def.death || def.daemons.length > 0 ? def : null;
}

export function serializeLifecycle(def: GpgpuLifecycleDef | null | undefined): string {
  if (!def) return '';
  if (!def.birth && !def.life && !def.death && def.daemons.length === 0) return '';
  return JSON.stringify({
    birth: def.birth,
    life: def.life,
    death: def.death,
    daemons: def.daemons,
  });
}

/** The daemon's kill condition in the live grammar. */
export function lifecycleDaemonCondition(daemon: LifecycleDaemonDef): string {
  const variable = LIFECYCLE_DAEMON_VARS[daemon.kind];
  const op = daemon.mode === 'above' ? '>' : '<';
  return `${variable} ${op} ${String(daemon.threshold)}`;
}

/** Translate a definition into ordinary live rules
 *  (stages in birth / life / death order, then daemons). */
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
      action: { type: 'kill' },
    });
    if (rule) out.push(rule);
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
