// gaussianSplattingSupply.ts — WC-KI16C: build the SplatSet that the
// KHR_gaussian_splatting GLB writer (lib/gaussianSplattingExport.ts)
// consumes, from the product's two splat supply forms.
//
// Form resolution follows the product's own rule
// (resolveSplatInputForm in lib/gpgpuSplatColumns.ts): when splat
// columns are registered and splats are enabled, the columns payload
// is the source; otherwise the pool form is rebuilt from the same
// seeded local bakes the draw path itself uses — positions from
// buildGpgpuInitialData (the seeded initial placement; the product
// has no CPU readback of live GPU positions, and the param supply
// documents the same convention) and parameters from
// buildSplatParamSupply.
//
// Pad texels are excluded: both payloads are texSize^2 texels of
// which only the leading `count` (columns) are real splats, and any
// texel whose baked opacity is exactly 0 is padding by the QUEUE
// decision for this unit ("パッド texel（opacity 0）は除外"). The
// filter is shared by both forms so the rule cannot drift.
//
// Colours: the columns form carries RAW per-splat colours
// (colorData rgb, authored values — the writer's srgb declaration
// matches how the product holds them). The pool form has no
// per-splat colour payload; its only colour is the uniform tint
// uColor, and folding the tint into the export is a separate,
// undecided topic (out of scope for WC-KI16C), so pool splats are
// written with the untinted base colour white (1, 1, 1) — the same
// value buildSplatColumns fills for colour-less columns.

import type { ParticleConfig } from '../types';
import { buildGpgpuInitialData } from './gpgpuInitialData';
import type { SplatSet } from './gaussianSplattingExport';
import {
  resolveSplatInputForm,
  type SplatColumns,
  type SplatInputForm,
} from './gpgpuSplatColumns';
import { buildSplatParamSupply } from './gpgpuSplatSupply';
import { getMaxGpgpuTexSize } from './gpuTier';

export interface SplatExportSupply {
  form: SplatInputForm;
  splats: SplatSet;
  /** Texels considered before pad exclusion. */
  sourceTexels: number;
  /** Splats kept after pad exclusion (=== splats.opacities.length). */
  count: number;
}

/** The runtime texSize ladder (components/useGpgpuRuntime.ts
 *  getTexSize): ceil(sqrt(count)) rounded up to a power of two,
 *  floored at 2, capped by the GPU tier. Lib code cannot import the
 *  component hook, so the ladder is restated here against the same
 *  tier source. */
export function poolSplatTexSize(count: number): number {
  const maxTexSize = getMaxGpgpuTexSize();
  let texSize = Math.max(2, Math.ceil(Math.sqrt(Math.max(1, count))));
  let pow2 = 1;
  while (pow2 < texSize) pow2 *= 2;
  texSize = pow2;
  if (texSize > maxTexSize) texSize = maxTexSize;
  return texSize;
}

interface TexelSource {
  texels: number;
  centerData: Float32Array;
  paramData: Float32Array;
  rotData: Float32Array;
  /** rgb per texel, or null for the white base colour. */
  colorData: Float32Array | null;
}

function collectSplats(source: TexelSource): { splats: SplatSet; count: number } {
  const keep: number[] = [];
  for (let i = 0; i < source.texels; i++) {
    // Pad exclusion: opacity exactly 0 marks padding (zero-filled
    // tail texels and dead bakes). Written as !(x > 0) so a NaN
    // opacity is excluded too rather than exported.
    if (!(source.paramData[i * 4 + 3] > 0)) continue;
    keep.push(i);
  }
  const count = keep.length;
  const positions = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const scales = new Float32Array(count * 3);
  const opacities = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  for (let k = 0; k < count; k++) {
    const i = keep[k];
    positions[k * 3] = source.centerData[i * 4];
    positions[k * 3 + 1] = source.centerData[i * 4 + 1];
    positions[k * 3 + 2] = source.centerData[i * 4 + 2];
    rotations[k * 4] = source.rotData[i * 4];
    rotations[k * 4 + 1] = source.rotData[i * 4 + 1];
    rotations[k * 4 + 2] = source.rotData[i * 4 + 2];
    rotations[k * 4 + 3] = source.rotData[i * 4 + 3];
    scales[k * 3] = source.paramData[i * 4];
    scales[k * 3 + 1] = source.paramData[i * 4 + 1];
    scales[k * 3 + 2] = source.paramData[i * 4 + 2];
    opacities[k] = source.paramData[i * 4 + 3];
    if (source.colorData) {
      colors[k * 3] = source.colorData[i * 4];
      colors[k * 3 + 1] = source.colorData[i * 4 + 1];
      colors[k * 3 + 2] = source.colorData[i * 4 + 2];
    } else {
      colors[k * 3] = 1;
      colors[k * 3 + 1] = 1;
      colors[k * 3 + 2] = 1;
    }
  }
  return { splats: { positions, rotations, scales, opacities, colors }, count };
}

export function buildSplatExportSupply(
  config: ParticleConfig,
  columns: SplatColumns | null,
): SplatExportSupply {
  const form = resolveSplatInputForm(config, columns);
  if (form === 'columns' && columns) {
    const { splats, count } = collectSplats({
      texels: columns.count,
      centerData: columns.centerData,
      paramData: columns.paramData,
      rotData: columns.rotData,
      colorData: columns.colorData,
    });
    return { form, splats, sourceTexels: columns.count, count };
  }
  const texSize = poolSplatTexSize(config.gpgpuCount ?? 4096);
  const initial = buildGpgpuInitialData(
    texSize,
    config.gpgpuBounceRadius,
    config.gpgpuEmitShape,
    config.gpgpuSeed,
    config.gpgpuAgeMax,
  );
  const supply = buildSplatParamSupply(config, texSize);
  const { splats, count } = collectSplats({
    texels: texSize * texSize,
    centerData: initial.posData,
    paramData: supply.paramData,
    rotData: supply.rotData,
    colorData: null,
  });
  return { form: 'pool', splats, sourceTexels: texSize * texSize, count };
}
