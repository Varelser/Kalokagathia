/**
 * Pyro grid source list (WP23 smoke rows: Houdini §6 smoke /
 * Blender smoke & flame / Maya Aero — the shared implementation).
 *
 * Until now the grid solver emitted from a single fixed source
 * (centre of the floor, radius and height from solver constants;
 * only the amounts were key-driven). This module is the authored
 * source list: up to PYRO_SOURCE_LIST_MAX sources, each with a
 * position, a radius, a density rate, an emit temperature and a
 * fuel factor, stored as one JSON config key (gpgpuPyroSources,
 * the gpgpuEmitters discipline).
 *
 * Positions are normalised domain coordinates [0, 1]^3 and radii
 * are fractions of the grid size, so a list means the same scene
 * at every resolution tier. The passes runner converts to cell
 * coordinates when it fills the shader uniforms.
 *
 * Identity rule: an empty or invalid list is INACTIVE, and the
 * runner then supplies exactly the legacy single source (floor
 * centre, pyroGridSourceRadius, the config-driven amounts), so
 * existing presets behave bit-identically.
 */
import { PYRO_GRID_EMIT_DENSITY, PYRO_GRID_SOURCE_Y } from './pyroGrid';

export const PYRO_SOURCE_LIST_MAX = 8;

export interface PyroSourceDef {
  /** Normalised domain position [0, 1]^3 (x, y up, z). */
  x: number;
  y: number;
  z: number;
  /** Radius as a fraction of the grid size (0.01..0.5). */
  radius: number;
  /** Density emission rate (cells/s scale, as PYRO_GRID_EMIT_DENSITY). */
  densityRate: number;
  /** Temperature the source relaxes cells toward. */
  emitTemp: number;
  /** Per-source multiplier on the config fuel emission (0..2). */
  fuelFactor: number;
}

export const PYRO_SOURCE_DEFAULT: PyroSourceDef = {
  x: 0.5,
  y: PYRO_GRID_SOURCE_Y / 32,
  z: 0.5,
  radius: 0.08,
  densityRate: PYRO_GRID_EMIT_DENSITY,
  emitTemp: 1,
  fuelFactor: 1,
};

const clamp = (v: number, lo: number, hi: number, fallback: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

export function sanitizePyroSource(raw: unknown): PyroSourceDef {
  const o = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) as Partial<PyroSourceDef> : {};
  return {
    x: clamp(o.x as number, 0, 1, PYRO_SOURCE_DEFAULT.x),
    y: clamp(o.y as number, 0, 1, PYRO_SOURCE_DEFAULT.y),
    z: clamp(o.z as number, 0, 1, PYRO_SOURCE_DEFAULT.z),
    radius: clamp(o.radius as number, 0.01, 0.5, PYRO_SOURCE_DEFAULT.radius),
    densityRate: clamp(o.densityRate as number, 0, 1000, PYRO_SOURCE_DEFAULT.densityRate),
    emitTemp: clamp(o.emitTemp as number, 0, 4, PYRO_SOURCE_DEFAULT.emitTemp),
    fuelFactor: clamp(o.fuelFactor as number, 0, 2, PYRO_SOURCE_DEFAULT.fuelFactor),
  };
}

/** Parse the config string. Anything invalid resolves to []. */
export function parsePyroSources(raw: string | null | undefined): PyroSourceDef[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, PYRO_SOURCE_LIST_MAX).map(sanitizePyroSource);
}

export function pyroSourcesActive(raw: string | null | undefined): boolean {
  return parsePyroSources(raw).length > 0;
}

/** Canonical serialization: '' for an empty list. */
export function serializePyroSources(list: readonly PyroSourceDef[]): string {
  if (!list || list.length === 0) return '';
  const clean = list.slice(0, PYRO_SOURCE_LIST_MAX).map(sanitizePyroSource);
  return JSON.stringify(clean);
}

/** Cell-space centre of a source at grid size n. */
export function pyroSourceCenterCells(def: PyroSourceDef, n: number): [number, number, number] {
  return [def.x * (n - 1), def.y * (n - 1), def.z * (n - 1)];
}

/** Cell-space radius of a source at grid size n. */
export function pyroSourceRadiusCells(def: PyroSourceDef, n: number): number {
  return def.radius * n;
}
