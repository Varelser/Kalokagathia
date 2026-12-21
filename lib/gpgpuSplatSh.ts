/**
 * Spherical-harmonics colour for ingested Gaussian
 * splats (colour bundle S5: degree-1 evaluation, stage 1;
 * degrees 2/3, stage 2 — U2-7).
 *
 * The CPU twin of the splat vertex shader's SH variant
 * (components/gpgpuShaderSplats.ts). The ingest reads the
 * PLY f_rest_* coefficients; degree 1 is the first stage
 * (9 values per splat: 3 basis functions × RGB, in the
 * PLY channel-major order — f_rest_0..2 are R's degree-1
 * coefficients, 3..5 G's, 6..8 B's).
 *
 * Evaluation follows the 3DGS convention exactly:
 *
 *   dir = normalize(splatCentre - cameraPosition)
 *   colour = dcColour + C1 * (-dir.y * c0 + dir.z * c1
 *                             - dir.x * c2)   per channel
 *
 * where dcColour is the degree-0 reconstruction
 * (0.5 + C0 * f_dc) the colour payload already carries,
 * and the result is clamped below at 0, as the reference
 * implementation clamps. A splat without degree-1
 * coefficients (all zero) evaluates to its DC colour
 * from every direction — the mixed-set rule.
 *
 * Stage 2 (U2-7) keeps the degree-2/3 coefficients the
 * readers carry (the shRest channel: bands 2/3 in the
 * same PLY channel-major order, coefficients 3.. of each
 * channel) and evaluates them with the reference SH_C2 /
 * SH_C3 constants below. The coefficients are carried
 * and evaluated in Float32 throughout — no quantisation
 * (the quality rule). A set whose data stops at degree 1
 * has no shRest and evaluates exactly as stage 1 did.
 */

import { SH_DEGREE_0_BASIS } from './gaussianSplattingExport';

export { SH_DEGREE_0_BASIS };

/** Degree-1 SH basis constant (0.5 * sqrt(3 / pi)). */
export const SH_DEGREE_1_BASIS = 0.4886025119029199;

/** f_rest values per splat at degree 1 (3 × RGB). */
export const SH1_COEFFICIENTS_PER_SPLAT = 9;

/** SH coefficients per channel by degree (degree d has
 *  (d + 1)^2 - 1 coefficients per channel past DC). */
export const SH_COEFFICIENTS_PER_CHANNEL: readonly number[] = [0, 3, 8, 15];

/** Degree-2 SH basis constants (the 3DGS reference
 *  implementation's SH_C2). */
export const SH_DEGREE_2_BASIS: readonly number[] = [
  1.0925484305920792,
  -1.0925484305920792,
  0.31539156525252005,
  -1.0925484305920792,
  0.5462742152960396,
];

/** Degree-3 SH basis constants (the reference SH_C3). */
export const SH_DEGREE_3_BASIS: readonly number[] = [
  -0.5900435899266435,
  2.890611442640554,
  -0.4570457994644658,
  0.3731763325901154,
  -0.4570457994644658,
  1.445305721320277,
  -0.5900435899266435,
];

/** Coefficients per splat in the shRest channel (bands
 *  2/3 only) for a set of the given degree: 0 below
 *  degree 2, 15 at degree 2, 36 at degree 3. */
export function shRestCoefficientsPerSplat(degree: number): number {
  const perChannel = SH_COEFFICIENTS_PER_CHANNEL[degree] ?? 0;
  return perChannel > 3 ? (perChannel - 3) * 3 : 0;
}

/** Texel rows per splat in the shRest payload grid: the
 *  payload packs the rest coefficients three texels per
 *  row (see lib/gpgpuSplatColumns.ts). */
export function shRestBlockRows(degree: number): number {
  const perChannel = SH_COEFFICIENTS_PER_CHANNEL[degree] ?? 0;
  return perChannel > 3 ? Math.ceil((perChannel - 3) / 3) : 0;
}

/**
 * Evaluate one splat's colour for a view direction.
 * `dcColor` is the reconstructed degree-0 colour
 * (0.5 + C0 * f_dc per channel); `rest` holds the 9
 * degree-1 coefficients in PLY order. The direction is
 * normalised inside; a zero direction returns the DC
 * colour.
 */
export function evaluateSplatSh1Color(
  dcColor: ArrayLike<number>,
  rest: ArrayLike<number>,
  dirX: number,
  dirY: number,
  dirZ: number,
): [number, number, number] {
  const len = Math.hypot(dirX, dirY, dirZ);
  if (!(len > 1e-12)) {
    return [dcColor[0], dcColor[1], dcColor[2]];
  }
  const x = dirX / len;
  const y = dirY / len;
  const z = dirZ / len;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const term = SH_DEGREE_1_BASIS * (
      -y * (rest[c * 3] ?? 0)
      + z * (rest[c * 3 + 1] ?? 0)
      - x * (rest[c * 3 + 2] ?? 0)
    );
    out[c] = Math.max(0, dcColor[c] + term);
  }
  return out;
}

/**
 * Evaluate one splat's colour through the highest degree
 * the set carries (stage 2). `sh1` holds the 9 degree-1
 * coefficients (null = none); `shRest` holds ONE splat's
 * bands 2/3 coefficients in PLY channel-major order —
 * index c * (perChannel - 3) + (j - 3) for channel c and
 * within-channel coefficient j — with a length of 15
 * (degree 2) or 36 (degree 3); null stops the evaluation
 * at degree 1. With shRest null the result is
 * evaluateSplatSh1Color's, term for term. The direction
 * is normalised inside; a zero direction returns the DC
 * colour.
 */
export function evaluateSplatShExtendedColor(
  dcColor: ArrayLike<number>,
  sh1: ArrayLike<number> | null,
  shRest: ArrayLike<number> | null,
  dirX: number,
  dirY: number,
  dirZ: number,
): [number, number, number] {
  const len = Math.hypot(dirX, dirY, dirZ);
  if (!(len > 1e-12)) {
    return [dcColor[0], dcColor[1], dcColor[2]];
  }
  const x = dirX / len;
  const y = dirY / len;
  const z = dirZ / len;
  const restPerChannel = shRest ? shRest.length / 3 : 0;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let value = dcColor[c];
    if (sh1) {
      value += SH_DEGREE_1_BASIS * (
        -y * (sh1[c * 3] ?? 0)
        + z * (sh1[c * 3 + 1] ?? 0)
        - x * (sh1[c * 3 + 2] ?? 0)
      );
    }
    if (shRest && restPerChannel >= 5) {
      const base = c * restPerChannel;
      const r = (j: number): number => shRest[base + j - 3] ?? 0;
      value += SH_DEGREE_2_BASIS[0] * (x * y) * r(3)
        + SH_DEGREE_2_BASIS[1] * (y * z) * r(4)
        + SH_DEGREE_2_BASIS[2] * (2 * zz - xx - yy) * r(5)
        + SH_DEGREE_2_BASIS[3] * (x * z) * r(6)
        + SH_DEGREE_2_BASIS[4] * (xx - yy) * r(7);
      if (restPerChannel >= 12) {
        value += SH_DEGREE_3_BASIS[0] * (y * (3 * xx - yy)) * r(8)
          + SH_DEGREE_3_BASIS[1] * (x * y * z) * r(9)
          + SH_DEGREE_3_BASIS[2] * (y * (4 * zz - xx - yy)) * r(10)
          + SH_DEGREE_3_BASIS[3] * (z * (2 * zz - 3 * xx - 3 * yy)) * r(11)
          + SH_DEGREE_3_BASIS[4] * (x * (4 * zz - xx - yy)) * r(12)
          + SH_DEGREE_3_BASIS[5] * (z * (xx - yy)) * r(13)
          + SH_DEGREE_3_BASIS[6] * (x * (xx - 3 * yy)) * r(14);
      }
    }
    out[c] = Math.max(0, value);
  }
  return out;
}
