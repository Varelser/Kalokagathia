/**
 * Particle brush (U7-7 B, row 4): strokes on a receiving surface
 * emit particles, and paint lands where those particles touch the
 * surface.
 *
 * A stroke point is a hit of the camera ray with the mesh, stored
 * as triangle + barycentrics (so it stays on the surface when the
 * copy moves) with the simulation step it was drawn at. Strokes
 * are saved with the project and can be replayed: with the same
 * strokes, surface, settings and seed the result is identical,
 * because the step length is fixed and every random draw is a hash
 * of (seed, stroke, point, particle).
 *
 * Physics: a constant force and a lifetime, integrated at a fixed
 * step, up to the first contact with the surface. The particle is
 * spent there; nothing bounces and nothing is emitted by a hit.
 */

import type { ParticleConfig } from '../types';
import {
  createSurfaceHit,
  firstSurfaceContact,
  surfaceFaceNormal,
  type SurfaceMesh,
} from './surfacePaintMesh';
import {
  surfacePaintColor,
  surfaceToLocal,
  surfaceToWorld,
  writeSurfacePaint,
  type PaintColor,
  type PaintSurface,
  type Vec3,
} from './surfacePaint';

export const SURFACE_BRUSH_STEP = 1 / 60;
/** Upper bound of the points one saved document holds. */
export const SURFACE_BRUSH_MAX_POINTS = 50000;
const BARY = 10000;

export interface SurfaceBrushSettings {
  count: number;
  /** Emission distance from the surface, world units. */
  height: number;
  /** Initial speed toward the surface, world units / s. */
  speed: number;
  /** Random part of the initial velocity, world units / s. */
  spread: number;
  /** Acceleration, world units / s^2. */
  force: Vec3;
  /** Seconds. */
  life: number;
  seed: number;
  radius: number;
  amount: number;
  color: PaintColor;
  contact: number;
}

const finite = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
};

export function surfaceBrushSettings(config: ParticleConfig): SurfaceBrushSettings {
  return {
    count: Math.round(finite(config.gpgpuSurfaceBrushCount, 8, 1, 64)),
    height: finite(config.gpgpuSurfaceBrushHeight, 10, 0, 200),
    speed: finite(config.gpgpuSurfaceBrushSpeed, 20, 0, 400),
    spread: finite(config.gpgpuSurfaceBrushSpread, 6, 0, 400),
    force: [
      finite(config.gpgpuSurfaceBrushForceX, 0, -1000, 1000),
      finite(config.gpgpuSurfaceBrushForceY, -30, -1000, 1000),
      finite(config.gpgpuSurfaceBrushForceZ, 0, -1000, 1000),
    ],
    life: finite(config.gpgpuSurfaceBrushLife, 2, 0, 10),
    seed: Math.round(finite(config.gpgpuSurfaceBrushSeed, 1, 0, 999999)),
    radius: finite(config.gpgpuSurfacePaintRadius, 3, 0, 1000),
    amount: finite(config.gpgpuSurfacePaintAmount, 0.5, 0, 1),
    color: surfacePaintColor(config.gpgpuSurfacePaintColor),
    contact: finite(config.gpgpuSurfacePaintContactDistance, 1, 0.01, 1000),
  };
}

/** [step, triangle, u, v, side]: u, v in 1/10000, side 1 = the
 *  face normal points at the viewer, -1 = away. */
export type StrokePoint = [number, number, number, number, number];

export interface StrokeDocument {
  v: 1;
  mesh: string;
  copy: number;
  strokes: StrokePoint[][];
}

export function strokePointCount(doc: StrokeDocument): number {
  return doc.strokes.reduce((n, s) => n + s.length, 0);
}

export function serializeStrokes(doc: StrokeDocument): string {
  return JSON.stringify({ ...doc, strokes: doc.strokes.map((s) => s.flat()) });
}

/** Null when the text is not a stroke document. */
export function parseStrokes(text: string): StrokeDocument | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as { v?: unknown; mesh?: unknown; copy?: unknown; strokes?: unknown };
    if (raw?.v !== 1 || typeof raw.mesh !== 'string' || !Number.isInteger(raw.copy) || !Array.isArray(raw.strokes)) return null;
    let total = 0;
    const strokes = raw.strokes.map((flat: unknown) => {
      if (!Array.isArray(flat) || flat.length % 5 !== 0 || !flat.every((n) => Number.isInteger(n))) throw new Error('stroke');
      total += flat.length / 5;
      const points: StrokePoint[] = [];
      for (let i = 0; i < flat.length; i += 5) {
        const p = flat.slice(i, i + 5) as StrokePoint;
        if (p[0] < (points.length ? points[points.length - 1][0] : 0) || p[1] < 0
          || p[2] < 0 || p[3] < 0 || p[2] + p[3] > BARY || Math.abs(p[4]) !== 1) throw new Error('stroke');
        points.push(p);
      }
      return points;
    });
    if (total > SURFACE_BRUSH_MAX_POINTS) return null;
    return { v: 1, mesh: raw.mesh, copy: raw.copy as number, strokes };
  } catch {
    return null;
  }
}

/** A ray hit as a stroke point. `direction` is the local ray. */
export function strokePointFromHit(
  mesh: SurfaceMesh,
  triangle: number,
  point: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  step: number,
): StrokePoint {
  const { positions: P, indices: I } = mesh;
  const a = I[triangle * 3] * 3;
  const b = I[triangle * 3 + 1] * 3;
  const c = I[triangle * 3 + 2] * 3;
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
  const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  const w = [point[0] - P[a], point[1] - P[a + 1], point[2] - P[a + 2]];
  const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const uu = dot(u, u);
  const uv = dot(u, v);
  const vv = dot(v, v);
  const det = uu * vv - uv * uv;
  const beta = det > 0 ? (vv * dot(w, u) - uv * dot(w, v)) / det : 0;
  const gamma = det > 0 ? (uu * dot(w, v) - uv * dot(w, u)) / det : 0;
  const bu = Math.min(BARY, Math.max(0, Math.round(beta * BARY)));
  const bv = Math.min(BARY - bu, Math.max(0, Math.round(gamma * BARY)));
  const n = surfaceFaceNormal(mesh, triangle);
  const facing = n[0] * direction[0] + n[1] * direction[1] + n[2] * direction[2] <= 0 ? 1 : -1;
  return [step, triangle, bu, bv, facing];
}

/** Hash of up to five integers to [0, 1). */
function random(seed: number, a: number, b: number, c: number, d: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  for (const k of [a, b, c, d]) {
    h = Math.imul(h ^ (k + 0x7f4a7c15), 0xc2b2ae35);
    h ^= h >>> 15;
  }
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const hit = createSurfaceHit();
const from: Vec3 = [0, 0, 0];
const to: Vec3 = [0, 0, 0];
const world: Vec3 = [0, 0, 0];
const FIELDS = 6;

/** One stroke in flight. Points are released at their own step, so
 *  drawing live and replaying run the same steps. */
export class SurfaceBrushStroke {
  readonly points: StrokePoint[] = [];

  /** Live particles: position xyz, velocity xyz. */
  state = new Float64Array(256 * FIELDS);

  alive = 0;

  step = 0;

  contacts = 0;

  private ages = new Uint32Array(256);

  private cursor = 0;

  private closed = false;

  constructor(readonly index: number, readonly settings: SurfaceBrushSettings, points?: readonly StrokePoint[]) {
    if (points) {
      this.points.push(...points);
      this.closed = true;
    }
  }

  add(point: StrokePoint): void {
    this.points.push(point);
  }

  close(): void {
    this.closed = true;
  }

  get finished(): boolean {
    return this.closed && this.cursor >= this.points.length && this.alive === 0;
  }

  advance(surface: PaintSurface): void {
    while (this.cursor < this.points.length && this.points[this.cursor][0] <= this.step) {
      this.emit(surface, this.points[this.cursor], this.cursor);
      this.cursor += 1;
    }
    this.integrate(surface);
    this.step += 1;
  }

  private emit(surface: PaintSurface, point: StrokePoint, pointIndex: number): void {
    const { mesh, placement } = surface;
    const [, t, bu, bv, side] = point;
    if (t >= mesh.triangleCount) return;
    const { count, height, speed, spread, seed } = this.settings;
    const { positions: P, indices: I } = mesh;
    const u = bu / BARY;
    const v = bv / BARY;
    const at = (k: number) => P[I[t * 3] * 3 + k] * (1 - u - v)
      + P[I[t * 3 + 1] * 3 + k] * u + P[I[t * 3 + 2] * 3 + k] * v;
    surfaceToWorld(placement, at(0), at(1), at(2), world);
    const n = surfaceFaceNormal(mesh, t);
    const nx = (placement.cos * n[0] + placement.sin * n[2]) * side;
    const ny = n[1] * side;
    const nz = (-placement.sin * n[0] + placement.cos * n[2]) * side;
    while ((this.alive + count) > this.ages.length) {
      const state = new Float64Array(this.state.length * 2);
      state.set(this.state);
      this.state = state;
      const ages = new Uint32Array(this.ages.length * 2);
      ages.set(this.ages);
      this.ages = ages;
    }
    for (let i = 0; i < count; i += 1) {
      // Uniform direction, radius^(1/3): even inside the ball.
      const cosT = 1 - 2 * random(seed, this.index, pointIndex, i, 0);
      const phi = Math.PI * 2 * random(seed, this.index, pointIndex, i, 1);
      const r = spread * Math.cbrt(random(seed, this.index, pointIndex, i, 2));
      const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
      const o = this.alive * FIELDS;
      this.state[o] = world[0] + nx * height;
      this.state[o + 1] = world[1] + ny * height;
      this.state[o + 2] = world[2] + nz * height;
      this.state[o + 3] = -nx * speed + r * sinT * Math.cos(phi);
      this.state[o + 4] = -ny * speed + r * cosT;
      this.state[o + 5] = -nz * speed + r * sinT * Math.sin(phi);
      this.ages[this.alive] = 0;
      this.alive += 1;
    }
  }

  private integrate(surface: PaintSurface): void {
    const { force, life, radius, amount, color, contact } = this.settings;
    const { mesh, placement } = surface;
    const S = this.state;
    const h = SURFACE_BRUSH_STEP;
    let kept = 0;
    for (let i = 0; i < this.alive; i += 1) {
      const o = i * FIELDS;
      const age = this.ages[i] + 1;
      if (age * h > life + 1e-9) continue;
      const vx = S[o + 3] + force[0] * h;
      const vy = S[o + 4] + force[1] * h;
      const vz = S[o + 5] + force[2] * h;
      const x = S[o] + vx * h;
      const y = S[o + 1] + vy * h;
      const z = S[o + 2] + vz * h;
      surfaceToLocal(placement, S[o], S[o + 1], S[o + 2], from);
      surfaceToLocal(placement, x, y, z, to);
      if (firstSurfaceContact(mesh, from[0], from[1], from[2], to[0], to[1], to[2], contact / placement.scale, hit)) {
        this.contacts += 1;
        surfaceToWorld(placement, hit.x, hit.y, hit.z, world);
        writeSurfacePaint(surface, world, radius, amount, color);
        continue;
      }
      const k = kept * FIELDS;
      S[k] = x;
      S[k + 1] = y;
      S[k + 2] = z;
      S[k + 3] = vx;
      S[k + 4] = vy;
      S[k + 5] = vz;
      this.ages[kept] = age;
      kept += 1;
    }
    this.alive = kept;
  }
}

/** Replays a document start to end. Returns the contacts, or null
 *  when the strokes belong to another mesh. */
export function replayStrokes(surface: PaintSurface, doc: StrokeDocument, settings: SurfaceBrushSettings): number | null {
  if (doc.mesh !== surface.mesh.hash) return null;
  let contacts = 0;
  doc.strokes.forEach((points, index) => {
    const stroke = new SurfaceBrushStroke(index, settings, points);
    while (!stroke.finished) stroke.advance(surface);
    contacts += stroke.contacts;
  });
  return contacts;
}
