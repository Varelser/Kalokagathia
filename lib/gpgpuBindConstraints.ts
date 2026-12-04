/**
 * RULE-BIND stage 1: authored bind constraints.
 *
 * A bind definition names a group; at supply-build time
 * the generator pairs each member of the group with its
 * nearest fellow member within a radius and emits XPBD
 * distance goals (lib/xpbdGoals.ts) for the XPBD goals
 * supply to consume. Generation is static (the initial
 * state decides the pairs) and deterministic: members
 * are visited in ascending index order, ties in distance
 * resolve to the lower index, and each unordered pair is
 * emitted at most once. Caps are hard and counted —
 * generation reports how many candidate pairs the caps
 * turned away instead of dropping them silently.
 *
 * The definitions ride one config key
 * (gpgpuBindConstraints, a JSON string) under the same
 * discipline as the other authored payloads: a character
 * cap with wholesale fallback, per-entry validation with
 * issues, duplicate ids dropped (first wins).
 */

import type { XpbdGoal } from './xpbdGoals';

export interface BindConstraintDef {
  id: string;
  name: string;
  /** The group whose members are paired (lib/gpgpuGroups.ts ids). */
  groupId: string;
  /** Pairing radius in world units (> 0). */
  maxRadius: number;
  /** Max binds per particle (>= 1). */
  maxPerParticle: number;
  /** XPBD compliance α for the emitted goals (>= 0; 0 = rigid). */
  compliance: number;
}

export const BIND_CONSTRAINT_MAX_DEFS = 16;
export const BIND_CONSTRAINT_MAX_CHARS = 262144;
/** Hard cap on emitted bind goals (the supply's own
 *  XPBD_GOAL_MAX applies on top when merging). */
export const BIND_GOAL_MAX = 65536;

const BIND_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface BindParseResult {
  defs: BindConstraintDef[];
  issues: string[];
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

export function parseBindConstraints(data: string | null | undefined): BindParseResult {
  if (!data) return { defs: [], issues: [] };
  if (data.length > BIND_CONSTRAINT_MAX_CHARS) {
    return { defs: [], issues: [`payload exceeds ${BIND_CONSTRAINT_MAX_CHARS} characters — all definitions dropped` ] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { defs: [], issues: ['payload is not valid JSON — all definitions dropped'] };
  }
  if (!Array.isArray(raw)) return { defs: [], issues: ['payload is not an array — all definitions dropped'] };
  const defs: BindConstraintDef[] = [];
  const issues: string[] = [];
  for (const entry of raw) {
    if (defs.length >= BIND_CONSTRAINT_MAX_DEFS) {
      issues.push(`more than ${BIND_CONSTRAINT_MAX_DEFS} definitions — the rest are dropped`);
      break;
    }
    if (!entry || typeof entry !== 'object') { issues.push('a definition is not an object — dropped'); continue; }
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !BIND_ID_RE.test(e.id)) { issues.push('a definition has an invalid id — dropped'); continue; }
    if (defs.some((d) => d.id === e.id)) { issues.push(`duplicate definition id "${e.id}" — dropped`); continue; }
    if (typeof e.groupId !== 'string' || !BIND_ID_RE.test(e.groupId)) {
      issues.push(`definition "${e.id}" has an invalid groupId — dropped`);
      continue;
    }
    const maxRadius = clampNum(e.maxRadius, 0, 1e6, 0);
    if (maxRadius <= 0) { issues.push(`definition "${e.id}" has no positive maxRadius — dropped`); continue; }
    defs.push({
      id: e.id,
      name: typeof e.name === 'string' ? e.name : '',
      groupId: e.groupId,
      maxRadius,
      maxPerParticle: Math.round(clampNum(e.maxPerParticle, 1, 64, 1)),
      compliance: clampNum(e.compliance, 0, 1e9, 0),
    });
  }
  return { defs, issues };
}

/** Canonical serialization (keys sorted per definition,
 *  so a parse/serialize round trip is byte-stable). */
export function serializeBindConstraints(defs: readonly BindConstraintDef[]): string {
  if (defs.length === 0) return '';
  const rows = defs.map((d) => ({
    compliance: d.compliance,
    groupId: d.groupId,
    id: d.id,
    maxPerParticle: d.maxPerParticle,
    maxRadius: d.maxRadius,
    name: d.name,
  }));
  return JSON.stringify(rows);
}

export interface BindGenerationResult {
  goals: XpbdGoal[];
  /** Candidate pairs the caps (per-particle / total)
   *  turned away — counted, never silent. */
  capped: number;
}

/**
 * Generate the distance goals for a set of definitions.
 * `membersByGroup` maps a group id to its member pool
 * indices; `positions` is the initial position array
 * (RGBA stride 4, xyz used). Pure and deterministic.
 */
export function generateBindGoals(
  defs: readonly BindConstraintDef[],
  membersByGroup: ReadonlyMap<string, readonly number[]>,
  positions: ArrayLike<number>,
  poolCount: number,
): BindGenerationResult {
  const goals: XpbdGoal[] = [];
  let capped = 0;
  const emitted = new Set<string>();
  for (const def of defs) {
    // The per-particle cap counts this definition's own
    // binds (a particle in two groups can be bound by
    // both definitions).
    const degree = new Map<number, number>();
    const members = [...(membersByGroup.get(def.groupId) ?? [])]
      .filter((i) => Number.isInteger(i) && i >= 0 && i < poolCount)
      .sort((a, b) => a - b);
    // RULE-BIND-WIRE: the nearest search runs over a
    // uniform grid (cell = maxRadius; the 27 neighbouring
    // cells). A fellow member within the radius always
    // lies in those cells, and the comparison is the same
    // total order as the naive scan (distance, then the
    // lower index), so the chosen partner — and therefore
    // every emitted goal and cap count — is identical.
    const cell = def.maxRadius;
    const grid = new Map<string, number[]>();
    if (Number.isFinite(cell) && cell > 0) {
      for (const b of members) {
        const key = `${Math.floor(positions[b * 4] / cell)},${Math.floor(positions[b * 4 + 1] / cell)},${Math.floor(positions[b * 4 + 2] / cell)}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(b);
        else grid.set(key, [b]);
      }
    }
    for (const a of members) {
      // The nearest fellow member within the radius.
      let best = -1;
      let bestD2 = Number.POSITIVE_INFINITY;
      const ax = positions[a * 4];
      const ay = positions[a * 4 + 1];
      const az = positions[a * 4 + 2];
      const consider = (b: number): void => {
        if (b === a) return;
        const dx = positions[b * 4] - ax;
        const dy = positions[b * 4 + 1] - ay;
        const dz = positions[b * 4 + 2] - az;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2 || (d2 === bestD2 && b < best)) {
          bestD2 = d2;
          best = b;
        }
      };
      if (grid.size > 0) {
        const cx = Math.floor(ax / cell);
        const cy = Math.floor(ay / cell);
        const cz = Math.floor(az / cell);
        for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
          for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
            for (let gz = cz - 1; gz <= cz + 1; gz += 1) {
              const bucket = grid.get(`${gx},${gy},${gz}`);
              if (bucket) for (const b of bucket) consider(b);
            }
          }
        }
      } else {
        for (const b of members) consider(b);
      }
      if (best < 0) continue;
      const dist = Math.sqrt(bestD2);
      if (dist > def.maxRadius || dist <= 0) continue;
      const lo = Math.min(a, best);
      const hi = Math.max(a, best);
      const pairKey = `${lo}:${hi}`;
      if (emitted.has(pairKey)) continue;
      if ((degree.get(a) ?? 0) >= def.maxPerParticle || (degree.get(best) ?? 0) >= def.maxPerParticle) {
        capped += 1;
        continue;
      }
      if (goals.length >= BIND_GOAL_MAX) { capped += 1; continue; }
      emitted.add(pairKey);
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(best, (degree.get(best) ?? 0) + 1);
      goals.push({
        id: `bind:${def.id}:${lo}:${hi}`,
        kind: 'distance',
        indices: [lo, hi],
        target: dist,
        compliance: def.compliance,
        groupId: def.groupId,
      });
    }
  }
  return { goals, capped };
}
