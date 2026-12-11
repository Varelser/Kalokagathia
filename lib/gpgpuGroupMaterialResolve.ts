/**
 * PM-G: per-particle group material resolution for the
 * draw / geometry materials.
 *
 * The resolution is CPU-side: for every particle, the
 * groups it belongs to (lib/gpgpuGroups.ts evaluation
 * over the bake attributes) layer their assigned
 * particle materials (PM-1 definitions, PM-2 assignment)
 * in definition order — the later group wins per channel.
 * The result is packed into four RGBA float arrays the
 * materials sample as textures:
 *
 *   values0: [pbrMetallic, pbrRoughness, pbrSpecularLevel, pbrClearcoat]
 *   values1: [pbrClearcoatRoughness, opacity, geomMetalness, geomRoughness]
 *   values2: [geomOpacity, 0, 0, 0]
 *   mask:    [bitmask of the channels above, 0, 0, 0]
 *
 * Only the channels the two materials consume are in
 * scope (the sheet's ruling: the PBR base colour and the
 * metaball style are out; the metaball / volumetric
 * channels belong to other systems). At most
 * GM_MAX_GROUPS assigned groups take part, in definition
 * order. The variant gate (groupMaterialVariantOn) is a
 * pure config predicate: it stands exactly when the
 * resolution would set at least one channel for at least
 * one potential member — group membership itself depends
 * on the bake, so the gate works on assignments and
 * definitions only, and the mask decides per particle.
 */

import type { ParticleConfig } from '../types';
import { evaluateGpgpuGroup, parseGpgpuGroups } from './gpgpuGroups';
import { findParticleMaterial, parseParticleMaterials } from './gpgpuParticleMaterials';

/** The in-scope channels, in bit order. */
export const GM_CHANNELS = [
  'gpgpuPbrMetallic',
  'gpgpuPbrRoughness',
  'gpgpuPbrSpecularLevel',
  'gpgpuPbrClearcoat',
  'gpgpuPbrClearcoatRoughness',
  'gpgpuOpacity',
  'gpgpuGeomMetalness',
  'gpgpuGeomRoughness',
  'gpgpuGeomOpacity',
] as const;

export type GmChannel = (typeof GM_CHANNELS)[number];

/** Where a channel lands: [array index, component]. */
const GM_LAYOUT: Record<GmChannel, readonly [number, number]> = {
  gpgpuPbrMetallic: [0, 0],
  gpgpuPbrRoughness: [0, 1],
  gpgpuPbrSpecularLevel: [0, 2],
  gpgpuPbrClearcoat: [0, 3],
  gpgpuPbrClearcoatRoughness: [1, 0],
  gpgpuOpacity: [1, 1],
  gpgpuGeomMetalness: [1, 2],
  gpgpuGeomRoughness: [1, 3],
  gpgpuGeomOpacity: [2, 0],
};

export const GM_MAX_GROUPS = 8;

interface GmAssignment {
  groupId: string;
  channels: Partial<Record<GmChannel, number>>;
}

/** The assigned groups that take part, in definition
 *  order (at most GM_MAX_GROUPS). */
function gmAssignments(config: ParticleConfig): GmAssignment[] {
  const groups = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
  const { defs } = parseParticleMaterials(config.gpgpuParticleMaterials ?? '');
  const out: GmAssignment[] = [];
  for (const group of groups) {
    if (out.length >= GM_MAX_GROUPS) break;
    if (!group.materialId) continue;
    const def = findParticleMaterial(defs, group.materialId);
    if (!def) continue;
    const channels: Partial<Record<GmChannel, number>> = {};
    for (const key of GM_CHANNELS) {
      const v = def.channels[key];
      if (typeof v === 'number' && Number.isFinite(v)) channels[key] = v;
    }
    if (Object.keys(channels).length > 0) out.push({ groupId: group.id, channels });
  }
  return out;
}

/** The variant gate: stands when at least one assigned
 *  group (within the cap) defines an in-scope channel. */
export function groupMaterialVariantOn(config: ParticleConfig): boolean {
  return gmAssignments(config).length > 0;
}

/** A cheap rebuild signature over the two payloads. */
export function groupMaterialSignature(config: ParticleConfig): string {
  const text = `${config.gpgpuGroupsData ?? ''}\n${config.gpgpuParticleMaterials ?? ''}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}|${(h >>> 0).toString(36)}`;
}

export interface GroupMaterialData {
  values0: Float32Array;
  values1: Float32Array;
  values2: Float32Array;
  mask: Float32Array;
  /** True when at least one particle resolved a channel. */
  any: boolean;
}

/**
 * Resolve the per-particle channel values over the bake
 * attributes. Pure; particles at or beyond `count` stay
 * zero (mask 0 = the scene uniforms stand).
 */
export function buildGroupMaterialData(
  config: ParticleConfig,
  attrData: ArrayLike<number>,
  count: number,
  texSize: number,
): GroupMaterialData {
  const total = texSize * texSize;
  const values0 = new Float32Array(total * 4);
  const values1 = new Float32Array(total * 4);
  const values2 = new Float32Array(total * 4);
  const mask = new Float32Array(total * 4);
  const arrays = [values0, values1, values2];
  let any = false;
  const assignments = gmAssignments(config);
  if (assignments.length > 0) {
    const groupDefs = parseGpgpuGroups(config.gpgpuGroupsData ?? '');
    const attr = attrData instanceof Float32Array ? attrData : Float32Array.from(attrData as ArrayLike<number>);
    for (const assignment of assignments) {
      const members = evaluateGpgpuGroup(groupDefs, assignment.groupId, attr, count);
      if (!members) continue;
      const entries = Object.entries(assignment.channels) as Array<[GmChannel, number]>;
      for (let i = 0; i < count; i++) {
        if (members[i] !== 1) continue;
        let bits = mask[i * 4];
        for (const [key, value] of entries) {
          const [arrayIdx, comp] = GM_LAYOUT[key];
          arrays[arrayIdx][i * 4 + comp] = value;
          bits |= 1 << GM_CHANNELS.indexOf(key);
        }
        if (bits !== mask[i * 4]) {
          mask[i * 4] = bits;
          any = true;
        }
      }
    }
  }
  return { values0, values1, values2, mask, any };
}
