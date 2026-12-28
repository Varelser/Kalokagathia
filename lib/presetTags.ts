import type { PresetRecord } from '../types';

/**
 * Impression tags for the preset shelf (shelf deepening): what a preset
 * *uses*, derived from its config on the fly — never stored, so tags can
 * never disagree with the preset itself. Ordered by distinctiveness.
 * The derivation itself is the full list: filtering, search and the
 * frequency counts all read it whole. Tiles show at most four, but that
 * cap is a display rule only (getPresetDisplayTags), never a property
 * of the derivation (#498, judgment 2026-12-24). The shelf also offers
 * the frequent tags as a one-tap filter.
 */

const DEPOSITION_TYPES = new Set([
  'deposition_field',
  'stipple_field',
  'capillary_sheet',
  'percolation_sheet',
  'ink_bleed',
  'drift_glyph_dust',
  'sigil_dust',
  'seep_fracture',
  'corrosion_front',
  'biofilm_skin',
]);

export function getPresetTags(preset: PresetRecord): string[] {
  const config = preset.config;
  const types = [config.layer2Type, config.layer3Type];
  const tags: string[] = [];
  if (types.includes('reaction_diffusion')) tags.push('Reaction');
  if (types.some((type) => DEPOSITION_TYPES.has(type))) tags.push('Deposition');
  if (
    (config.layer2Enabled && config.layer2TemporalProfile === 'growth') ||
    (config.layer3Enabled && config.layer3TemporalProfile === 'growth')
  ) tags.push('Growth');
  if (config.gpgpuSphEnabled) tags.push('SPH');
  if (config.gpgpuGrainsEnabled) tags.push('Grains');
  if (config.gpgpuMpmEnabled) tags.push('MPM');
  if (config.gpgpuVellumEnabled) tags.push('Hypha');
  if (config.gpgpuPyroEnabled) tags.push('Phlox');
  if (config.gpgpuFlipEnabled) tags.push('FLIP');
  if (config.gpgpuLiquidEnabled) tags.push('Liquid');
  // The liquid solver IS DFSPH (types/configGpgpu.ts: a DFSPH
  // density + divergence solver; lib/gpgpuLiquid.ts is its single
  // resolution point, WebGPU port #479). 'Liquid' keeps its name;
  // DFSPH stands as its sibling tag (#492).
  if (config.gpgpuLiquidEnabled) tags.push('DFSPH');
  // Whitewater (#492): the base population is foam points off the
  // FLIP field, so the master switch reads as both the family tag
  // and Foam. Bubble / Spray are the U4-5 group pools — inert
  // unless the whitewater and groups masters and their own switch
  // are all on (the #465 splash / mist pools are a separate
  // system and never read as Bubble / Spray).
  if (config.gpgpuWhitewaterEnabled) tags.push('Whitewater');
  if (config.gpgpuWhitewaterEnabled) tags.push('Foam');
  if (
    config.gpgpuWhitewaterEnabled &&
    config.gpgpuWhitewaterGroupsEnabled &&
    config.gpgpuWhitewaterBubbleEnabled
  ) tags.push('Bubble');
  if (
    config.gpgpuWhitewaterEnabled &&
    config.gpgpuWhitewaterGroupsEnabled &&
    config.gpgpuWhitewaterSprayEnabled
  ) tags.push('Spray');
  if (config.gpgpuRigidEnabled) tags.push('Stereos');
  // Convex-hull rigid shapes (U3-2, #492): normalizeRigidConvexMode
  // in lib/rigidBodies.ts returns 'hull' only for the stored
  // string 'hull', so the direct comparison is the same reading —
  // kept inline so this module stays type-only. The hull mode is
  // inert while the rigid solver itself is off.
  if (config.gpgpuRigidEnabled && config.gpgpuRigidConvexEnabled === 'hull')
    tags.push('Convex Hull');
  if (config.gpgpuFluidEnabled) tags.push('Fluid Sim');
  if (config.gpgpuBoidsEnabled) tags.push('Boids');
  if (config.gpgpuCurlEnabled) tags.push('Curl');
  if (config.gpgpuLightVolumeEnabled) tags.push('Volumetric');
  if (config.gpgpuPbrEnabled) tags.push('PBR');
  if (config.depthFogEnabled || config.gpgpuPbrFogEnabled) tags.push('Fog');
  if (config.postCellularEnabled) tags.push('Cellular');
  if (config.gpgpuEnabled) tags.push('GPGPU');
  if (config.gpgpuWebGPUEnabled) tags.push('WebGPU');
  if (config.postKaleidoscopeEnabled) tags.push('Kaleidoscope');
  if (config.postSlitScanEnabled) tags.push('Slit Scan');
  if (config.postFeedbackEnabled) tags.push('Feedback');
  if (config.layer2GhostTrailEnabled || config.layer3GhostTrailEnabled) tags.push('Ghost Trails');
  if (config.audioEnabled) tags.push('Audio');
  if (config.postBloomEnabled) tags.push('Bloom');
  return tags;
}

/**
 * The tile display rule: at most four tags, in derivation order. This
 * cap lives here, on the display side, so it can never narrow what a
 * preset *uses* — filtering, search and getPresetTagCounts always see
 * the full derivation from getPresetTags (#498).
 */
export function getPresetDisplayTags(preset: PresetRecord): string[] {
  return getPresetTags(preset).slice(0, 4);
}

/** Tag frequencies across a library, most frequent first. */
export function getPresetTagCounts(presets: PresetRecord[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const preset of presets) {
    for (const tag of getPresetTags(preset)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
