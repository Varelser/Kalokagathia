// Particle material library (bundle8 section 6-31, unit PM-3):
// the standalone store for material definitions, so parts can
// be kept and carried on their own — independently of any
// scene or preset. The shape and the version discipline mirror
// the preset library (lib/appStateLibrary.ts): a versioned
// payload under its own storage key, and a parser that carries
// a numeric version through as-is — a newer (unknown) version
// is preserved, never silently dropped or reset; only a
// structurally unreadable payload parses to null. Definitions
// inside the payload go through the PM-1 parser, so the channel
// discipline (and its loud issues list) is shared, not copied.
// The scene selection is scene state, not library state, and is
// deliberately not stored here.

import {
  parseParticleMaterials,
  serializeParticleMaterials,
  type ParticleMaterialDef,
} from './gpgpuParticleMaterials';

export const PARTICLE_MATERIAL_LIBRARY_KEY = 'monosphere-particle-materials-v1';
export const PARTICLE_MATERIAL_LIBRARY_VERSION = 1;

const MAX_LOCAL_STORAGE_PAYLOAD_CHARS = 4_000_000;

export interface ParticleMaterialLibraryData {
  version: number;
  exportedAt: string;
  defs: ParticleMaterialDef[];
  /** Channel-level problems found while reading the stored
   *  definitions (the PM-1 parser's issues, surfaced rather
   *  than swallowed). */
  issues: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse a library payload. Mirrors parsePresetLibraryData's
 * version rule: a finite numeric version is carried through
 * unchanged (forward compatibility — data written by a newer
 * build stays readable and keeps its version), a missing or
 * non-numeric version falls back to the current one, and only
 * a payload that is not an object with a defs array is null.
 */
export function parseParticleMaterialLibraryData(
  payload: unknown,
): ParticleMaterialLibraryData | null {
  if (!isPlainObject(payload) || !Array.isArray(payload.defs)) {
    return null;
  }
  const { defs, issues } = parseParticleMaterials(JSON.stringify(payload.defs));
  return {
    version: typeof payload.version === 'number' && Number.isFinite(payload.version)
      ? payload.version
      : PARTICLE_MATERIAL_LIBRARY_VERSION,
    exportedAt: typeof payload.exportedAt === 'string'
      ? payload.exportedAt
      : new Date().toISOString(),
    defs,
    issues,
  };
}

/** Serialise definitions into the stored payload form. The
 *  defs array is exactly the PM-1 serialised form parsed back,
 *  so what is stored is what the PM-1 parser reads. */
export function serializeParticleMaterialLibraryData(
  defs: readonly ParticleMaterialDef[],
): string {
  const arrayForm = serializeParticleMaterials(defs);
  const parsed = arrayForm ? (JSON.parse(arrayForm) as unknown[]) : [];
  return JSON.stringify({
    version: PARTICLE_MATERIAL_LIBRARY_VERSION,
    exportedAt: new Date().toISOString(),
    defs: parsed,
  });
}

export interface ParticleMaterialStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ParticleMaterialStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Load the stored library. Absent or unreadable storage reads
 *  as an empty library at the current version (the preset
 *  library's fallback shape); a stored payload that parses to
 *  null structurally also lands there — but a payload with a
 *  newer version number is NOT treated as unreadable. */
export function loadParticleMaterialLibrary(
  storage: ParticleMaterialStorage | null = defaultStorage(),
): ParticleMaterialLibraryData {
  const empty: ParticleMaterialLibraryData = {
    version: PARTICLE_MATERIAL_LIBRARY_VERSION,
    exportedAt: new Date().toISOString(),
    defs: [],
    issues: [],
  };
  if (!storage) return empty;
  let raw: string | null;
  try {
    raw = storage.getItem(PARTICLE_MATERIAL_LIBRARY_KEY);
  } catch {
    return empty;
  }
  if (!raw) return empty;
  if (raw.length > MAX_LOCAL_STORAGE_PAYLOAD_CHARS) {
    console.warn(`Ignoring oversized localStorage payload for ${PARTICLE_MATERIAL_LIBRARY_KEY}.`);
    return empty;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return empty;
  }
  return parseParticleMaterialLibraryData(payload) ?? empty;
}

/** Save definitions as the whole library. Returns false when
 *  storage is unavailable or rejects the write. */
export function saveParticleMaterialLibrary(
  defs: readonly ParticleMaterialDef[],
  storage: ParticleMaterialStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PARTICLE_MATERIAL_LIBRARY_KEY, serializeParticleMaterialLibraryData(defs));
    return true;
  } catch {
    return false;
  }
}
