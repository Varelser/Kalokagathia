// Particle materials (bundle8 section 6-31, unit PM-1): named,
// reusable material definitions. A definition is a named bundle
// of channel values over EXISTING material config keys (the PBR
// core, the per-system scalars, the metaball style); it lives in
// the gpgpuParticleMaterials config key as one serialised JSON
// string ('' = no definitions = the off state, the
// gpgpuGroupsData discipline). This module is the definition
// side only: parse / validate / serialise, and the pure
// resolution that layers a definition's channels over a base
// config. Assignment to groups is PM-2; nothing here touches a
// renderer, and a config with no definitions resolves byte-
// identically to itself.

import { MATERIAL_STYLES } from './materialGrammar';
import type { ParticleConfig } from '../types/config';

/** Channel keys a definition may carry, by value kind. Any other
 *  key found in a stored definition is dropped with an issue —
 *  the colour system is deliberately NOT part of this list (it
 *  belongs to the colour master, not to materials). */
export const PARTICLE_MATERIAL_NUMBER_CHANNELS = [
  'gpgpuPbrMetallic',
  'gpgpuPbrRoughness',
  'gpgpuPbrSpecularLevel',
  'gpgpuPbrClearcoat',
  'gpgpuPbrClearcoatRoughness',
  'gpgpuGeomMetalness',
  'gpgpuGeomRoughness',
  'gpgpuGeomOpacity',
  'gpgpuMetaballMetalness',
  'gpgpuMetaballRoughness',
  'gpgpuMetaballOpacity',
  'gpgpuVolumetricOpacity',
  'gpgpuOpacity',
] as const;

export const PARTICLE_MATERIAL_STRING_CHANNELS = [
  'gpgpuPbrBaseColor',
  'gpgpuMetaballStyle',
] as const;

/** Shader-linkage channels (PM-3): the point-GLSL
 *  insertion family, so a material definition can
 *  carry the GLSL insertion that belongs with it.
 *  The enable flags are boolean channels and the
 *  sources are code channels — two validation kinds
 *  the PM-1 kinds (finite number, short string) do
 *  not cover. */
export const PARTICLE_MATERIAL_BOOLEAN_CHANNELS = [
  'particlePointsVertexGlslEnabled',
  'particlePointsFragmentGlslEnabled',
  'particlePointsFragmentGlslReplacementEnabled',
] as const;

export const PARTICLE_MATERIAL_CODE_CHANNELS = [
  'particlePointsVertexGlslCode',
  'particlePointsFragmentGlslCode',
  'particlePointsFragmentGlslReplacementCode',
] as const;

/** Code channel cap: the script-bake source
 *  discipline (wider than a plain GLSL snippet,
 *  not unbounded). */
export const PARTICLE_MATERIAL_CODE_MAX_CHARS = 32000;

export type ParticleMaterialChannelKey =
  | (typeof PARTICLE_MATERIAL_NUMBER_CHANNELS)[number]
  | (typeof PARTICLE_MATERIAL_STRING_CHANNELS)[number]
  | (typeof PARTICLE_MATERIAL_BOOLEAN_CHANNELS)[number]
  | (typeof PARTICLE_MATERIAL_CODE_CHANNELS)[number];

export type ParticleMaterialChannels = Partial<Record<ParticleMaterialChannelKey, number | string | boolean>>;

export interface ParticleMaterialDef {
  id: string;
  name: string;
  channels: ParticleMaterialChannels;
}

export const PARTICLE_MATERIALS_MAX_DEFS = 32;
export const PARTICLE_MATERIALS_MAX_CHARS = 262144;

const MATERIAL_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const NUMBER_SET: ReadonlySet<string> = new Set(PARTICLE_MATERIAL_NUMBER_CHANNELS);
const STRING_SET: ReadonlySet<string> = new Set(PARTICLE_MATERIAL_STRING_CHANNELS);
const BOOLEAN_SET: ReadonlySet<string> = new Set(PARTICLE_MATERIAL_BOOLEAN_CHANNELS);
const CODE_SET: ReadonlySet<string> = new Set(PARTICLE_MATERIAL_CODE_CHANNELS);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Parse the stored JSON into validated definitions. Invalid
 * input never throws: the result carries the surviving
 * definitions plus human-readable issues (the EMIT-REF
 * discipline — a definition that cannot be read falls away
 * loudly in the issues list, never silently).
 */
export function parseParticleMaterials(
  json: string,
): { defs: ParticleMaterialDef[]; issues: string[] } {
  const issues: string[] = [];
  if (!json) return { defs: [], issues };
  if (json.length > PARTICLE_MATERIALS_MAX_CHARS) {
    return { defs: [], issues: [`particle materials payload exceeds ${PARTICLE_MATERIALS_MAX_CHARS} chars; ignored`] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { defs: [], issues: ['particle materials payload is not valid JSON; ignored'] };
  }
  if (!Array.isArray(raw)) {
    return { defs: [], issues: ['particle materials payload is not an array; ignored'] };
  }
  const defs: ParticleMaterialDef[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (defs.length >= PARTICLE_MATERIALS_MAX_DEFS) {
      issues.push(`particle materials: definition limit ${PARTICLE_MATERIALS_MAX_DEFS} reached; the rest are dropped`);
      break;
    }
    const e = raw[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object') {
      issues.push(`particle material #${i}: not an object; dropped`);
      continue;
    }
    const id = typeof e.id === 'string' ? e.id : '';
    if (!MATERIAL_ID_RE.test(id)) {
      issues.push(`particle material #${i}: missing or invalid id; dropped`);
      continue;
    }
    if (seen.has(id)) {
      issues.push(`particle material "${id}": duplicate id; dropped`);
      continue;
    }
    const name = typeof e.name === 'string' ? e.name.slice(0, 128) : '';
    const channels: ParticleMaterialChannels = {};
    const rawChannels = (e.channels && typeof e.channels === 'object')
      ? (e.channels as Record<string, unknown>)
      : {};
    for (const k of Object.keys(rawChannels)) {
      const v = rawChannels[k];
      if (NUMBER_SET.has(k)) {
        if (isFiniteNumber(v)) channels[k as ParticleMaterialChannelKey] = v;
        else issues.push(`particle material "${id}": channel ${k} is not a finite number; dropped`);
      } else if (BOOLEAN_SET.has(k)) {
        if (typeof v === 'boolean') channels[k as ParticleMaterialChannelKey] = v;
        else issues.push(`particle material "${id}": channel ${k} is not a boolean; dropped`);
      } else if (CODE_SET.has(k)) {
        if (typeof v === 'string' && v.length <= PARTICLE_MATERIAL_CODE_MAX_CHARS) {
          channels[k as ParticleMaterialChannelKey] = v;
        } else {
          issues.push(`particle material "${id}": channel ${k} is not a code string within ${PARTICLE_MATERIAL_CODE_MAX_CHARS} chars; dropped`);
        }
      } else if (STRING_SET.has(k)) {
        if (typeof v !== 'string' || v.length > 64) {
          issues.push(`particle material "${id}": channel ${k} is not a short string; dropped`);
        } else if (k === 'gpgpuMetaballStyle' && !(MATERIAL_STYLES as readonly string[]).includes(v)) {
          issues.push(`particle material "${id}": channel ${k} names an unknown style "${v}"; dropped`);
        } else {
          channels[k as ParticleMaterialChannelKey] = v;
        }
      } else {
        issues.push(`particle material "${id}": unknown channel ${k}; dropped`);
      }
    }
    seen.add(id);
    defs.push({ id, name, channels });
  }
  return { defs, issues };
}

/** The scene form of the payload (PM-2): an object carrying
 *  the definitions plus the id of the material the whole scene
 *  applies. The PM-1 array form stays readable forever; it
 *  simply has no scene selection. */
export interface ParticleMaterialsScene {
  defs: ParticleMaterialDef[];
  sceneMaterialId: string | null;
  issues: string[];
}

export function parseParticleMaterialsScene(json: string): ParticleMaterialsScene {
  if (!json) return { defs: [], sceneMaterialId: null, issues: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { defs: [], sceneMaterialId: null, issues: ['particle materials payload is not valid JSON; ignored'] };
  }
  if (Array.isArray(raw)) {
    const r = parseParticleMaterials(json);
    return { defs: r.defs, sceneMaterialId: null, issues: r.issues };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const defsJson = Array.isArray(obj.defs) ? JSON.stringify(obj.defs) : '';
    const r = parseParticleMaterials(defsJson);
    const id = typeof obj.sceneMaterialId === 'string' && MATERIAL_ID_RE.test(obj.sceneMaterialId)
      ? obj.sceneMaterialId
      : null;
    return { defs: r.defs, sceneMaterialId: id, issues: r.issues };
  }
  return { defs: [], sceneMaterialId: null, issues: ['particle materials payload is neither an array nor an object; ignored'] };
}

/** Serialise the scene form. Without a scene selection this is
 *  exactly serializeParticleMaterials (the PM-1 array form), so
 *  existing payloads never change shape. */
export function serializeParticleMaterialsScene(
  defs: readonly ParticleMaterialDef[],
  sceneMaterialId: string | null,
): string {
  if (!sceneMaterialId) return serializeParticleMaterials(defs);
  const arrayForm = serializeParticleMaterials(defs);
  const parsed = arrayForm ? (JSON.parse(arrayForm) as unknown[]) : [];
  return JSON.stringify({ defs: parsed, sceneMaterialId });
}

/**
 * The scene-wide application (PM-2): layer the scene-selected
 * material over the config. No selection (or an unknown id)
 * returns the config itself, so scenes without a selection are
 * byte-identical by construction. normalizeConfig runs this as
 * its outermost step; the registry loader mirrors it.
 */
export function resolveSceneParticleMaterial(config: ParticleConfig): ParticleConfig {
  const json = config.gpgpuParticleMaterials;
  if (!json) return config;
  const { defs, sceneMaterialId } = parseParticleMaterialsScene(json);
  if (!sceneMaterialId) return config;
  return applyParticleMaterial(config, findParticleMaterial(defs, sceneMaterialId));
}

/**
 * The per-group resolution (PM-2, data level): layer the
 * material assigned to a group over the config. The group is
 * taken structurally (anything carrying an optional materialId,
 * e.g. GpgpuGroupDef). No assignment returns the config
 * itself. Draw-level per-group consumption is a separate
 * later unit; this is the resolution the assignment means.
 */
export function resolveGroupParticleMaterial(
  config: ParticleConfig,
  defs: readonly ParticleMaterialDef[],
  group: { materialId?: string } | null,
): ParticleConfig {
  if (!group || !group.materialId) return config;
  return applyParticleMaterial(config, findParticleMaterial(defs, group.materialId));
}

/** Serialise definitions back to the stored JSON form (stable
 *  channel key order, so round-trips are byte-stable). */
export function serializeParticleMaterials(defs: readonly ParticleMaterialDef[]): string {
  if (defs.length === 0) return '';
  const out = defs.map((d) => {
    const channels: Record<string, number | string | boolean> = {};
    for (const k of Object.keys(d.channels).sort()) {
      const v = d.channels[k as ParticleMaterialChannelKey];
      if (v !== undefined) channels[k] = v;
    }
    return { id: d.id, name: d.name, channels };
  });
  return JSON.stringify(out);
}

export function findParticleMaterial(
  defs: readonly ParticleMaterialDef[],
  id: string,
): ParticleMaterialDef | null {
  return defs.find((d) => d.id === id) ?? null;
}

/**
 * The resolution: layer a definition's channels over a base
 * config. No definition (or an empty channel set) returns the
 * base config itself — the same reference — so scenes without
 * materials are byte-identical by construction.
 */
export function applyParticleMaterial(
  config: ParticleConfig,
  def: ParticleMaterialDef | null,
): ParticleConfig {
  if (!def) return config;
  const keys = Object.keys(def.channels);
  if (keys.length === 0) return config;
  return { ...config, ...(def.channels as Partial<ParticleConfig>) };
}

/** Convenience: resolve by id against a parsed definition list. */
export function resolveParticleMaterialById(
  config: ParticleConfig,
  defs: readonly ParticleMaterialDef[],
  id: string,
): ParticleConfig {
  return applyParticleMaterial(config, findParticleMaterial(defs, id));
}
