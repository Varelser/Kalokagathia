import type { ParticleConfig } from '../types';
import type { PathAssetPath } from './gpgpuPathAssets';

/**
 * Crowd authoring unit 1 (flow field and generation): the
 * flow field generated from a path asset, and the
 * Populate definition that emits along it.
 *
 * The flow field is a direction field over the normalised
 * space [-1, 1]^3, generated from one path: every grid
 * cell takes the tangent of the nearest path segment,
 * with a strength that falls off with distance (zero
 * beyond the field's radius). Steering consumers sample
 * the field; this unit ships the field, its sampler, and
 * the populate planner — the deterministic plan of spawn
 * positions and flow-aligned initial velocities ("flow-
 * aligned emission" in the emission grammar). The frame
 * wiring that consumes the plan at bake time is the
 * follow-on stage (the SPAWN unit set the same boundary:
 * the planning layer first, honestly labelled).
 *
 * Everything here is deterministic: the plan depends only
 * on the definition, the paths, and the seed.
 */

export const CROWD_FLOW_DEFAULT_RESOLUTION = 16;
export const CROWD_FLOW_DEFAULT_RADIUS = 0.5;
export const CROWD_POPULATE_MAX_ENTRIES = 8;
export const CROWD_POPULATE_MAX_PER_ENTRY = 8192;

export interface CrowdFlowField {
  resolution: number;
  radius: number;
  /** Per-cell direction (xyz, unit or zero), row-major x,y,z. */
  directions: Float32Array;
  /** Per-cell strength in [0, 1]. */
  strengths: Float32Array;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    z = (z ^ (z >>> 15)) >>> 0;
    return z / 4294967296;
  };
}

/** Generate the flow field from a path: each cell takes
 *  the tangent of its nearest path segment, with a linear
 *  falloff to zero at the radius. */
export function buildCrowdFlowField(
  path: PathAssetPath,
  resolution: number = CROWD_FLOW_DEFAULT_RESOLUTION,
  radius: number = CROWD_FLOW_DEFAULT_RADIUS,
): CrowdFlowField {
  const res = Math.max(2, Math.min(32, Math.floor(resolution)));
  const r = Math.max(0.01, radius);
  const directions = new Float32Array(res * res * res * 3);
  const strengths = new Float32Array(res * res * res);
  const pts = path.points;
  if (pts.length < 2) return { resolution: res, radius: r, directions, strengths };
  let idx = 0;
  for (let z = 0; z < res; z++) {
    for (let y = 0; y < res; y++) {
      for (let x = 0; x < res; x++, idx++) {
        const cx = -1 + (2 * (x + 0.5)) / res;
        const cy = -1 + (2 * (y + 0.5)) / res;
        const cz = -1 + (2 * (z + 0.5)) / res;
        let best = Infinity;
        let tx = 0;
        let ty = 0;
        let tz = 0;
        for (let i = 0; i + 1 < pts.length; i++) {
          const ax = pts[i].x;
          const ay = pts[i].y;
          const az = pts[i].z;
          const abx = pts[i + 1].x - ax;
          const aby = pts[i + 1].y - ay;
          const abz = pts[i + 1].z - az;
          const len2 = abx * abx + aby * aby + abz * abz;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((cx - ax) * abx + (cy - ay) * aby + (cz - az) * abz) / len2)) : 0;
          const dx = cx - (ax + abx * t);
          const dy = cy - (ay + aby * t);
          const dz = cz - (az + abz * t);
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < best) {
            best = d2;
            const len = Math.sqrt(len2);
            if (len > 0) { tx = abx / len; ty = aby / len; tz = abz / len; }
          }
        }
        const dist = Math.sqrt(best);
        const strength = clamp01(1 - dist / r);
        strengths[idx] = strength;
        if (strength > 0) {
          directions[idx * 3] = tx;
          directions[idx * 3 + 1] = ty;
          directions[idx * 3 + 2] = tz;
        }
      }
    }
  }
  return { resolution: res, radius: r, directions, strengths };
}

/** Sample the field at a position: trilinear direction
 *  (renormalised) and strength. Outside the volume the
 *  sample clamps to the border cells. */
export function sampleCrowdFlow(
  field: CrowdFlowField,
  x: number,
  y: number,
  z: number,
): { dx: number; dy: number; dz: number; strength: number } {
  const res = field.resolution;
  const gx = Math.min(res - 1.001, Math.max(0, ((x + 1) / 2) * res - 0.5));
  const gy = Math.min(res - 1.001, Math.max(0, ((y + 1) / 2) * res - 0.5));
  const gz = Math.min(res - 1.001, Math.max(0, ((z + 1) / 2) * res - 0.5));
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fy = gy - y0;
  const fz = gz - z0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let strength = 0;
  for (let oz = 0; oz <= 1; oz++) {
    for (let oy = 0; oy <= 1; oy++) {
      for (let ox = 0; ox <= 1; ox++) {
        const w = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy) * (oz ? fz : 1 - fz);
        if (w === 0) continue;
        const cell = (z0 + oz) * res * res + (y0 + oy) * res + (x0 + ox);
        dx += field.directions[cell * 3] * w;
        dy += field.directions[cell * 3 + 1] * w;
        dz += field.directions[cell * 3 + 2] * w;
        strength += field.strengths[cell] * w;
      }
    }
  }
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len > 1e-9) { dx /= len; dy /= len; dz /= len; } else { dx = 0; dy = 0; dz = 0; }
  return { dx, dy, dz, strength };
}

// ── Populate ───────────────────────────────────────────

export interface CrowdPopulateEntry {
  /** Index of the entry path (spawns distribute along it). */
  entryPath: number;
  /** Index of the flow path (the field's source). */
  flowPath: number;
  /** Spawns per unit of entry-path length. */
  density: number;
  /** Initial speed along the flow. */
  speed: number;
  /** Perpendicular jitter radius around the entry path. */
  spread: number;
}

const finiteOr = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Tolerant parse of the populate entity key. Bad entries
 *  are dropped; the list caps at CROWD_POPULATE_MAX_ENTRIES. */
export function parseCrowdPopulate(data: string | null | undefined): CrowdPopulateEntry[] {
  if (!data) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const entries: CrowdPopulateEntry[] = [];
  for (const raw of parsed) {
    if (entries.length >= CROWD_POPULATE_MAX_ENTRIES) break;
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    entries.push({
      entryPath: Math.max(0, Math.floor(finiteOr(e.entryPath, 0))),
      flowPath: Math.max(0, Math.floor(finiteOr(e.flowPath, 0))),
      density: Math.min(1000, Math.max(0, finiteOr(e.density, 10))),
      speed: Math.min(100, Math.max(0, finiteOr(e.speed, 1))),
      spread: Math.min(2, Math.max(0, finiteOr(e.spread, 0.05))),
    });
  }
  return entries;
}

export function serializeCrowdPopulate(entries: readonly CrowdPopulateEntry[]): string {
  if (entries.length === 0) return '';
  return JSON.stringify(entries.map((e) => ({
    entryPath: e.entryPath,
    flowPath: e.flowPath,
    density: e.density,
    speed: e.speed,
    spread: e.spread,
  })));
}

export interface CrowdSpawn {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  entryIndex: number;
}

/** Point at an arc length along a path (linear between
 *  samples, using the path's cumulative table). */
function pointAtArc(path: PathAssetPath, arc: number): { x: number; y: number; z: number } {
  const pts = path.points;
  if (pts.length === 0) return { x: 0, y: 0, z: 0 };
  if (pts.length === 1 || path.total <= 0) return { ...pts[0] };
  const target = Math.min(path.total, Math.max(0, arc));
  let i = 0;
  while (i < path.cum.length - 2 && path.cum[i + 1] < target) i++;
  const segLen = path.cum[i + 1] - path.cum[i];
  const t = segLen > 0 ? (target - path.cum[i]) / segLen : 0;
  return {
    x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
    y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
    z: pts[i].z + (pts[i + 1].z - pts[i].z) * t,
  };
}

/**
 * The populate plan: for each entry, spawns distribute
 * along the entry path (stratified, hash-jittered within
 * the spread), and each spawn's initial velocity follows
 * the flow field sampled at its position, scaled by the
 * entry speed, the field strength there, and the global
 * flow strength. While the flow is disabled the plan is
 * empty (the definition stands but generates nothing).
 */
export function planCrowdPopulate(
  config: Pick<ParticleConfig, 'gpgpuCrowdPopulate' | 'gpgpuCrowdFlowEnabled' | 'gpgpuCrowdFlowStrength'>,
  paths: readonly PathAssetPath[],
  seed: number = 1,
): CrowdSpawn[] {
  if (!config.gpgpuCrowdFlowEnabled) return [];
  const entries = parseCrowdPopulate(config.gpgpuCrowdPopulate);
  if (entries.length === 0) return [];
  const flowStrength = Math.min(4, Math.max(0, config.gpgpuCrowdFlowStrength ?? 1));
  const rand = splitmix32(seed);
  const spawns: CrowdSpawn[] = [];
  const fields = new Map<number, CrowdFlowField>();
  entries.forEach((entry, entryIndex) => {
    const entryPath = paths[entry.entryPath];
    const flowPath = paths[entry.flowPath];
    if (!entryPath || !flowPath || entryPath.total <= 0) return;
    let field = fields.get(entry.flowPath);
    if (!field) {
      field = buildCrowdFlowField(flowPath);
      fields.set(entry.flowPath, field);
    }
    const count = Math.min(
      CROWD_POPULATE_MAX_PER_ENTRY,
      Math.round(entry.density * entryPath.total),
    );
    for (let i = 0; i < count; i++) {
      const arc = ((i + rand()) / count) * entryPath.total;
      const base = pointAtArc(entryPath, arc);
      const position = {
        x: base.x + (rand() * 2 - 1) * entry.spread,
        y: base.y + (rand() * 2 - 1) * entry.spread,
        z: base.z + (rand() * 2 - 1) * entry.spread,
      };
      const flow = sampleCrowdFlow(field, position.x, position.y, position.z);
      const scale = entry.speed * flow.strength * flowStrength;
      spawns.push({
        position,
        velocity: { x: flow.dx * scale, y: flow.dy * scale, z: flow.dz * scale },
        entryIndex,
      });
    }
  });
  return spawns;
}

/** True while the crowd unit stands (flow enabled with a
 *  non-empty populate definition). */
export function crowdPopulateActive(
  config: Pick<ParticleConfig, 'gpgpuCrowdPopulate' | 'gpgpuCrowdFlowEnabled'>,
): boolean {
  return !!config.gpgpuCrowdFlowEnabled && parseCrowdPopulate(config.gpgpuCrowdPopulate).length > 0;
}
