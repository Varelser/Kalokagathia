/**
 * Secondary emission grammar (unit SECONDARY-EMISSION):
 * foam / spray style secondary particles generated FROM the
 * pool's own particles — a separate house from the kin spawn
 * family (SPAWN), which reincarnates deaths and triggers.
 *
 * The authored document (config key gpgpuSecondaryEmission,
 * JSON) holds generation rules:
 *   { "rules": [ { "perParent": 2, "sdfMaxDist": 1.5 } ] }
 * - perParent: children per qualifying parent (1..8, default 1).
 * - sdfMaxDist: optional surface condition — the parent must
 *   lie within this distance of the SDF collider's surface
 *   (the existing supply lib/particleLifeBehavior.ts
 *   sdfDistance over the config's SDF shape / centre / size).
 *   A rule carrying sdfMaxDist never matches while the SDF
 *   collider is disabled.
 *
 * Qualification also reads the numeric keys: the parent's
 * baked speed must reach gpgpuSecondarySpeedMin (0 = no
 * condition) and its baked age gpgpuSecondaryAgeMin (0 = no
 * condition). Children inherit the parent's position (plus a
 * small deterministic jitter) and velocity perturbed by
 * gpgpuSecondarySpread, and their remaining life is
 * gpgpuSecondaryLife, expressed through the bake's age lane
 * (age = ageMax - life).
 *
 * Consumption is the seeded bake (lib/gpgpuInitialData.ts):
 * after the legacy bake completes, the plan is computed from
 * the baked arrays themselves and the pool's first
 * plan-length particles are overwritten with the children —
 * the crowd populate discipline. With no document (or no
 * qualifying parent) the bake is byte-identical.
 */
import type { ParticleConfig } from '../types';
import { dmHash11 } from './gpgpuRandom';
import { sdfDistance, type SdfShapeId } from './particleLifeBehavior';

export interface SecondaryRule {
  perParent: number;
  sdfMaxDist?: number;
}

export interface SecondaryEmissionResolved {
  rules: readonly SecondaryRule[];
  speedMin: number;
  ageMin: number;
  life: number;
  spread: number;
  sdf: { shape: SdfShapeId; center: { x: number; y: number; z: number }; size: number } | null;
}

export interface SecondarySpawn {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  age: number;
}

type SecondaryConfig = Pick<ParticleConfig,
  'gpgpuSecondaryEmission' | 'gpgpuSecondarySpeedMin' | 'gpgpuSecondaryAgeMin'
  | 'gpgpuSecondaryLife' | 'gpgpuSecondarySpread'
  | 'gpgpuSdfEnabled' | 'gpgpuSdfShape' | 'gpgpuSdfX' | 'gpgpuSdfY' | 'gpgpuSdfZ' | 'gpgpuSdfSize'>;

const SDF_SHAPE_IDS: Record<string, SdfShapeId> = {
  sphere: 0, box: 1, torus: 2, capsule: 3, gyroid: 4,
};

export function parseSecondaryEmission(text: string): { rules: SecondaryRule[] } | null {
  if (!text || !text.trim()) return null;
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return null; }
  if (!doc || typeof doc !== 'object') return null;
  const rawRules = (doc as { rules?: unknown }).rules;
  if (!Array.isArray(rawRules)) return null;
  const rules: SecondaryRule[] = [];
  for (const raw of rawRules) {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { perParent?: unknown; sdfMaxDist?: unknown };
    const perParent = typeof r.perParent === 'number' && Number.isFinite(r.perParent)
      ? Math.max(1, Math.min(8, Math.floor(r.perParent))) : 1;
    const rule: SecondaryRule = { perParent };
    if (r.sdfMaxDist !== undefined) {
      if (typeof r.sdfMaxDist !== 'number' || !Number.isFinite(r.sdfMaxDist) || r.sdfMaxDist < 0) return null;
      rule.sdfMaxDist = r.sdfMaxDist;
    }
    rules.push(rule);
  }
  return rules.length > 0 ? { rules } : null;
}

export function secondaryEmissionActive(config: Pick<ParticleConfig, 'gpgpuSecondaryEmission'>): boolean {
  return parseSecondaryEmission(config.gpgpuSecondaryEmission ?? '') !== null;
}

export function resolveSecondaryEmission(config: SecondaryConfig): SecondaryEmissionResolved | null {
  const parsed = parseSecondaryEmission(config.gpgpuSecondaryEmission ?? '');
  if (!parsed) return null;
  const nonNeg = (v: number | undefined, fallback: number): number =>
    (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
  const sdf = config.gpgpuSdfEnabled === true
    ? {
        shape: SDF_SHAPE_IDS[config.gpgpuSdfShape ?? 'sphere'] ?? 0,
        center: { x: config.gpgpuSdfX ?? 0, y: config.gpgpuSdfY ?? 0, z: config.gpgpuSdfZ ?? 0 },
        size: config.gpgpuSdfSize ?? 0,
      }
    : null;
  return {
    rules: parsed.rules,
    speedMin: nonNeg(config.gpgpuSecondarySpeedMin, 0),
    ageMin: nonNeg(config.gpgpuSecondaryAgeMin, 0),
    life: Math.max(0.05, nonNeg(config.gpgpuSecondaryLife, 1)),
    spread: nonNeg(config.gpgpuSecondarySpread, 0.35),
    sdf,
  };
}

/**
 * Plan the secondary spawns over a baked pool. Parents are
 * scanned in index order; a parent qualifies when its speed
 * and age reach the thresholds and it matches at least one
 * rule (the first matching rule supplies perParent). The
 * plan is capped at the pool size.
 */
export function planSecondarySpawns(
  posData: Float32Array,
  velData: Float32Array,
  count: number,
  ageMax: number,
  resolved: SecondaryEmissionResolved,
  seed: number,
): SecondarySpawn[] {
  const spawns: SecondarySpawn[] = [];
  const childAge = Math.max(0, Math.min(ageMax, ageMax - resolved.life));
  for (let i = 0; i < count && spawns.length < count; i++) {
    const o = i * 4;
    const px = posData[o]; const py = posData[o + 1]; const pz = posData[o + 2];
    const age = posData[o + 3];
    const vx = velData[o]; const vy = velData[o + 1]; const vz = velData[o + 2];
    const speed = Math.hypot(vx, vy, vz);
    if (speed < resolved.speedMin || age < resolved.ageMin) continue;
    let perParent = 0;
    for (const rule of resolved.rules) {
      if (rule.sdfMaxDist !== undefined) {
        if (!resolved.sdf) continue;
        const d = sdfDistance(resolved.sdf.shape, { x: px, y: py, z: pz }, resolved.sdf.center, resolved.sdf.size);
        if (Math.abs(d) > rule.sdfMaxDist) continue;
      }
      perParent = rule.perParent;
      break;
    }
    if (perParent <= 0) continue;
    for (let c = 0; c < perParent && spawns.length < count; c++) {
      const h = seed * 7919 + i * 131 + c * 17;
      const jx = (dmHash11(h + 1) - 0.5) * 0.5;
      const jy = (dmHash11(h + 2) - 0.5) * 0.5;
      const jz = (dmHash11(h + 3) - 0.5) * 0.5;
      const dx = dmHash11(h + 4) - 0.5;
      const dy = dmHash11(h + 5) - 0.5;
      const dz = dmHash11(h + 6) - 0.5;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const mag = resolved.spread * Math.max(speed, 1);
      spawns.push({
        position: { x: px + jx, y: py + jy, z: pz + jz },
        velocity: {
          x: vx + (dx / dl) * mag,
          y: vy + (dy / dl) * mag,
          z: vz + (dz / dl) * mag,
        },
        age: childAge,
      });
    }
  }
  return spawns;
}

/** Apply the plan over the baked arrays (pool head). */
export function applySecondarySpawns(
  posData: Float32Array,
  velData: Float32Array,
  spawns: readonly SecondarySpawn[],
): void {
  for (let i = 0; i < spawns.length; i++) {
    const o = i * 4;
    const s = spawns[i];
    posData[o] = s.position.x;
    posData[o + 1] = s.position.y;
    posData[o + 2] = s.position.z;
    posData[o + 3] = s.age;
    velData[o] = s.velocity.x;
    velData[o + 1] = s.velocity.y;
    velData[o + 2] = s.velocity.z;
  }
}
