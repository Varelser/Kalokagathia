/**
 * FLIP grid field -> DensityField (U4-7a / FLIP F8).
 *
 * The surface extractors take a DensityField: a NODE field on
 * an origin-centred cube, node i at -extent + i * spacing. A
 * FLIP field (chi, phi: lib/flip3d.ts) is CELL-CENTRED: cell i
 * of n sits at -H + (i + 0.5) * 2H/n. Reusing the index as is
 * would stretch and shift the surface by up to half a cell.
 *
 * The conversion is lossless: every sample keeps its value and
 * its world position, and only the description of the domain
 * changes (first node = half a cell inside the FLIP domain).
 * Nothing is interpolated. One ghost layer of the background
 * value is then added on each side, so liquid resting on a
 * wall gets a closed surface instead of an opening. A cell
 * with chi = 1 next to the wall crosses chi = 0.5 exactly ON
 * the wall, because the ghost sample is half a cell outside.
 *
 * Distance fields (negative inside) are negated, since
 * DensityField consumers treat value >= iso as inside.
 */
import type { DensityField } from './stateCacheSkinning';
import {
  validateVolumeField,
  volumeSampleOffset,
  type VolumeField,
  type VolumeFieldConversion,
  type VolumeFieldKind,
  type VolumeFieldResult,
} from './volumeField';

export interface SurfaceFieldInput {
  field: DensityField;
  /** Iso level to pass to the extractor with `field`. */
  isoLevel: number;
  conversion: VolumeFieldConversion;
}

/**
 * Wrap a CPU-side FLIP grid array in the shared container.
 * `kind` 'density' is the occupancy chi (air = 0); 'distance'
 * is the pseudo level set phi = (0.5 - chi) * 2, whose stored
 * unit is cells and whose air value is therefore 1.
 */
export function flipVolumeField(
  values: Float32Array,
  n: number,
  halfExtent: number,
  kind: VolumeFieldKind,
): VolumeFieldResult<VolumeField> {
  if (!Number.isFinite(halfExtent) || halfExtent <= 0) {
    return { ok: false, error: `FLIP 領域の半幅（${String(halfExtent)}）が正の有限値ではありません。` };
  }
  return validateVolumeField({
    kind,
    valuePosition: 'cell-center',
    dims: [n, n, n],
    spacing: (2 * halfExtent) / n,
    domainMin: [-halfExtent, -halfExtent, -halfExtent],
    background: kind === 'density' ? 0 : 1,
    values,
  });
}

/**
 * Convert a container to the extractors' input. `level` is the
 * surface level in the SOURCE field's own values (chi = 0.5,
 * phi = 0). A field that DensityField cannot represent (not a
 * cube, not centred) is refused, never resampled to fit.
 */
export function surfaceInputFromVolumeField(
  source: VolumeField,
  level: number,
): VolumeFieldResult<SurfaceFieldInput> {
  const fail = (error: string): VolumeFieldResult<SurfaceFieldInput> => ({ ok: false, error });
  const valid = validateVolumeField(source);
  if (!valid.ok) return valid;
  if (!Number.isFinite(level)) return fail(`等値（${String(level)}）が有限値ではありません。`);
  const [n, ny, nz] = source.dims;
  if (ny !== n || nz !== n) {
    return fail(`場の寸法（${source.dims.join('×')}）が立方体ではないため、DensityField で表せません。`);
  }
  const { spacing } = source;
  const offset = volumeSampleOffset(source);
  const firstExpected = -((n - 1) * spacing) / 2;
  for (const min of source.domainMin) {
    if (Math.abs(min + offset - firstExpected) > spacing * 1e-6) {
      return fail(`場の領域（下端 ${source.domainMin.join(', ')}）が原点中心ではないため、DensityField で表せません。`);
    }
  }
  const sign = source.kind === 'distance' ? -1 : 1;
  const isoLevel = sign * level;
  const background = sign * source.background;
  if (background >= isoLevel) {
    return fail(`背景値（${source.background}）が等値（${level}）の内側にあるため、面を閉じられません。`);
  }

  const res = n + 2;
  const values = new Float32Array(res * res * res).fill(background);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      const from = n * (y + n * z);
      const to = 1 + res * (y + 1 + res * (z + 1));
      for (let x = 0; x < n; x++) values[to + x] = sign * source.values[from + x];
    }
  }
  return {
    ok: true,
    value: {
      field: {
        resolution: res,
        extent: ((res - 1) * spacing) / 2,
        spacing,
        values,
        // The field did not come from a particle splat here.
        usedParticles: 0,
        skippedParticles: 0,
      },
      isoLevel,
      conversion: {
        from: { kind: source.kind, valuePosition: source.valuePosition },
        to: { kind: 'density', valuePosition: 'node' },
        originShift: offset,
        resampled: false,
        ghostLayers: 1,
        valueMap: sign < 0 ? 'negate' : 'identity',
      },
    },
  };
}
