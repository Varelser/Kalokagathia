/**
 * Frame pixel statistics for the wedge runner (Foundation
 * Ki-12, UI stage). Pure function over RGBA pixel data so it
 * is testable outside the browser; the wedge section decodes
 * the captured PNG frame to pixels and passes them here.
 *
 * Metrics (all 0..1, rounded to 4 decimals):
 * - lumMean:   mean relative luminance (Rec. 709 weights)
 * - lumBright: fraction of pixels with luminance > 0.5
 * - meanR/G/B: per-channel means
 */
export interface WedgeFrameStats {
  lumMean: number;
  lumBright: number;
  meanR: number;
  meanG: number;
  meanB: number;
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

export function computeFrameStats(rgba: ArrayLike<number>): WedgeFrameStats {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels <= 0) return { lumMean: 0, lumBright: 0, meanR: 0, meanG: 0, meanB: 0 };
  let r = 0;
  let g = 0;
  let b = 0;
  let lum = 0;
  let bright = 0;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const pr = rgba[o] / 255;
    const pg = rgba[o + 1] / 255;
    const pb = rgba[o + 2] / 255;
    r += pr;
    g += pg;
    b += pb;
    const l = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
    lum += l;
    if (l > 0.5) bright += 1;
  }
  return {
    lumMean: round4(lum / pixels),
    lumBright: round4(bright / pixels),
    meanR: round4(r / pixels),
    meanG: round4(g / pixels),
    meanB: round4(b / pixels),
  };
}
