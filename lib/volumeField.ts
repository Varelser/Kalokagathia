/**
 * Volume field container shared by U4-7a (FLIP F8) and U4-7b
 * (VDB). Design: SHARED-DESIGN-U47.md. Scope is the container
 * and its input/output boundary only — no advection, no
 * particle conversion, no display runtime.
 *
 * The container admits density and distance fields, and it
 * records WHERE the samples sit (`valuePosition`) per field.
 * Handing a field to a consumer with the other convention is
 * a conversion that states its half-cell shift; the index
 * is never silently reused.
 */

/** density: larger = more inside. distance: negative = inside. */
export type VolumeFieldKind = 'density' | 'distance';
export type VolumeValuePosition = 'node' | 'cell-center';

export interface VolumeField {
  kind: VolumeFieldKind;
  valuePosition: VolumeValuePosition;
  /** Samples per axis; index = x + dx * (y + dy * z). */
  dims: readonly [number, number, number];
  /** Isotropic sample spacing, world units. */
  spacing: number;
  /** Lower corner of the covered DOMAIN, world units. This is
   *  sample 0 for a node field, and half a cell below sample 0
   *  for a cell-centred field. */
  domainMin: readonly [number, number, number];
  /** Value outside the domain. */
  background: number;
  values: Float32Array;
}

/** What a hand-over between conventions did to a field. */
export interface VolumeFieldConversion {
  from: { kind: VolumeFieldKind; valuePosition: VolumeValuePosition };
  to: { kind: VolumeFieldKind; valuePosition: VolumeValuePosition };
  /** World offset of source sample 0 from the source domain's
   *  lower corner: 0 for node, spacing / 2 for cell-centred. */
  originShift: number;
  /** True when values were interpolated to new positions. */
  resampled: boolean;
  /** Background layers added on every side. */
  ghostLayers: number;
  /** How a stored value was mapped, e.g. 'identity'. */
  valueMap: 'identity' | 'negate';
}

export type VolumeFieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Offset of sample 0 from the domain's lower corner. */
export function volumeSampleOffset(field: Pick<VolumeField, 'valuePosition' | 'spacing'>): number {
  return field.valuePosition === 'cell-center' ? field.spacing / 2 : 0;
}

/** World coordinate of sample `i` along `axis`. */
export function volumeSampleWorld(field: VolumeField, axis: 0 | 1 | 2, i: number): number {
  return field.domainMin[axis] + volumeSampleOffset(field) + i * field.spacing;
}

/** Judge a container on its own; the first problem is stated. */
export function validateVolumeField(field: VolumeField): VolumeFieldResult<VolumeField> {
  const fail = (error: string): VolumeFieldResult<VolumeField> => ({ ok: false, error });
  if (field.kind !== 'density' && field.kind !== 'distance') {
    return fail(`場の種別（${String(field.kind)}）が density／distance のどちらでもありません。`);
  }
  if (field.valuePosition !== 'node' && field.valuePosition !== 'cell-center') {
    return fail(`値位置の規約（${String(field.valuePosition)}）が node／cell-center のどちらでもありません。`);
  }
  if (field.dims.length !== 3 || !field.dims.every((d) => Number.isInteger(d) && d >= 2)) {
    return fail(`場の寸法（${field.dims.join('×')}）が各軸 2 以上の整数ではありません。`);
  }
  if (!Number.isFinite(field.spacing) || field.spacing <= 0) {
    return fail(`標本間隔（${String(field.spacing)}）が正の有限値ではありません。`);
  }
  if (field.domainMin.length !== 3 || !field.domainMin.every(Number.isFinite)) {
    return fail('場の領域の下端（domainMin）が有限値の3成分ではありません。');
  }
  if (!Number.isFinite(field.background)) {
    return fail(`背景値（${String(field.background)}）が有限値ではありません。`);
  }
  const expected = field.dims[0] * field.dims[1] * field.dims[2];
  if (field.values.length !== expected) {
    return fail(`値の数（${field.values.length}）が寸法の積（${expected}）と一致しません。`);
  }
  const bad = field.values.findIndex((v) => !Number.isFinite(v));
  if (bad >= 0) return fail(`場の値に有限でないものがあります（添字 ${bad}）。`);
  return { ok: true, value: field };
}
