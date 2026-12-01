/**
 * Spherical-harmonics colour for ingested Gaussian
 * splats (colour bundle S5, degree-1 evaluation, stage 1).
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
 */

import { SH_DEGREE_0_BASIS } from './gaussianSplattingExport';

export { SH_DEGREE_0_BASIS };

/** Degree-1 SH basis constant (0.5 * sqrt(3 / pi)). */
export const SH_DEGREE_1_BASIS = 0.4886025119029199;

/** f_rest values per splat at degree 1 (3 × RGB). */
export const SH1_COEFFICIENTS_PER_SPLAT = 9;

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
