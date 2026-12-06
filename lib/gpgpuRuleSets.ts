/**
 * Rule sets (unit BLACKBOX-RELATIONS part 1, TP §1-05
 * "Black Box"): named, reusable bundles of baked particle
 * rules, held in the `gpgpuRuleSets` entity key
 * ('' = no sets = legacy behaviour everywhere).
 *
 * A rule list (the `gpgpuParticleRules` document) may
 * contain reference entries — `{ "set": "<name>" }` in
 * place of a rule — and the resolution expands each
 * reference in place with the named set's rules. Sets hold
 * plain rules only (references inside a set are dropped at
 * parse), so expansion is one level deep and cannot cycle.
 * Expansion follows the rule list's own discipline: rule
 * ids dedupe first-wins across the whole expanded list,
 * and resolution still filters to enabled rules. A
 * reference to an unknown set expands to nothing.
 *
 * Documents that contain no references resolve exactly as
 * lib/gpgpuParticleRules.ts resolves them today; the
 * WithSets entry points below are the ones consumers call
 * so standing checks and the bake see the same list.
 */

import {
  PARTICLE_RULES_MAX_CHARS,
  PARTICLE_RULES_MAX_RULES,
  validateParticleRule,
  type ParticleRule,
  type ParticleRuleAction,
} from './gpgpuParticleRules';

export interface RuleSetDef {
  name: string;
  rules: ParticleRule[];
}

/** One entry of a rule list document: a rule, or a
 *  reference to a named set. */
export type RuleListEntry = ParticleRule | { set: string };

export const RULE_SETS_MAX_SETS = 32;
export const RULE_SETS_MAX_CHARS = 200_000;

export function isRuleSetRef(entry: RuleListEntry): entry is { set: string } {
  return typeof (entry as { set?: unknown }).set === 'string';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// The sets document
// ---------------------------------------------------------------------------

export function parseRuleSets(data: string | null | undefined): RuleSetDef[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > RULE_SETS_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.sets)) return [];
  const out: RuleSetDef[] = [];
  const seenNames = new Set<string>();
  for (const raw of parsed.sets) {
    if (out.length >= RULE_SETS_MAX_SETS) break;
    if (!isRecord(raw)) continue;
    if (typeof raw.name !== 'string') continue;
    const name = raw.name.trim().slice(0, 80);
    if (name.length === 0 || seenNames.has(name)) continue;
    if (!Array.isArray(raw.rules)) continue;
    const rules: ParticleRule[] = [];
    const seenIds = new Set<string>();
    for (const rawRule of raw.rules) {
      if (rules.length >= PARTICLE_RULES_MAX_RULES) break;
      const rule = validateParticleRule(rawRule);
      if (!rule || seenIds.has(rule.id)) continue;
      seenIds.add(rule.id);
      rules.push(rule);
    }
    seenNames.add(name);
    out.push({ name, rules });
  }
  return out;
}

export function serializeRuleSets(sets: readonly RuleSetDef[] | null | undefined): string {
  if (!sets || sets.length === 0) return '';
  const valid = parseRuleSets(JSON.stringify({ sets }));
  if (valid.length === 0) return '';
  const text = JSON.stringify({ sets: valid });
  return text.length > RULE_SETS_MAX_CHARS ? '' : text;
}

// ---------------------------------------------------------------------------
// Rule list entries (rules + set references)
// ---------------------------------------------------------------------------

export function parseRuleListEntries(data: string | null | undefined): RuleListEntry[] {
  if (typeof data !== 'string' || data.length === 0) return [];
  if (data.length > PARTICLE_RULES_MAX_CHARS) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: RuleListEntry[] = [];
  const seen = new Set<string>();
  let ruleCount = 0;
  for (const raw of parsed) {
    if (isRecord(raw) && typeof raw.set === 'string' && typeof raw.id !== 'string') {
      const name = raw.set.trim().slice(0, 80);
      if (name.length > 0) out.push({ set: name });
      continue;
    }
    if (ruleCount >= PARTICLE_RULES_MAX_RULES) continue;
    const rule = validateParticleRule(raw);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    ruleCount += 1;
    out.push(rule);
  }
  return out;
}

export function serializeRuleListEntries(entries: readonly RuleListEntry[] | null | undefined): string {
  if (!entries || entries.length === 0) return '';
  const out: unknown[] = [];
  const seen = new Set<string>();
  let ruleCount = 0;
  for (const entry of entries) {
    if (isRuleSetRef(entry)) {
      const name = entry.set.trim().slice(0, 80);
      if (name.length > 0) out.push({ set: name });
      continue;
    }
    if (ruleCount >= PARTICLE_RULES_MAX_RULES) continue;
    const rule = validateParticleRule(entry);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    ruleCount += 1;
    out.push(rule);
  }
  if (out.length === 0) return '';
  const text = JSON.stringify(out);
  return text.length > PARTICLE_RULES_MAX_CHARS ? '' : text;
}

// ---------------------------------------------------------------------------
// Expansion + resolution
// ---------------------------------------------------------------------------

/** Expand references in place with the named sets' rules;
 *  rule ids dedupe first-wins across the expanded list. */
export function expandRuleListEntries(
  entries: readonly RuleListEntry[],
  sets: readonly RuleSetDef[],
): ParticleRule[] {
  const byName = new Map(sets.map((s) => [s.name, s] as const));
  const out: ParticleRule[] = [];
  const seen = new Set<string>();
  const push = (rule: ParticleRule) => {
    if (seen.has(rule.id)) return;
    seen.add(rule.id);
    out.push(rule);
  };
  for (const entry of entries) {
    if (isRuleSetRef(entry)) {
      const set = byName.get(entry.set);
      if (!set) continue;
      for (const rule of set.rules) push(rule);
    } else {
      push(entry);
    }
  }
  return out;
}

/** resolveParticleRules with set references expanded. */
export function resolveParticleRulesWithSets(
  data: string | null | undefined,
  setsData: string | null | undefined,
): ParticleRule[] {
  return expandRuleListEntries(parseRuleListEntries(data), parseRuleSets(setsData))
    .filter((rule) => rule.enabled);
}

export function hasEffectiveRulesWithSets(
  data: string | null | undefined,
  setsData: string | null | undefined,
): boolean {
  return resolveParticleRulesWithSets(data, setsData).length > 0;
}

export function particleRulesHaveActionWithSets(
  data: string | null | undefined,
  actionType: ParticleRuleAction['type'],
  setsData: string | null | undefined,
): boolean {
  return resolveParticleRulesWithSets(data, setsData).some((rule) => rule.action.type === actionType);
}
