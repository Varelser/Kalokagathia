/**
 * Area 3 gate 4 — the automated image-quality metrics
 * (GS-13 stage 2, Phase 3D). Pure functions over luma
 * planes; the browser harness that captures the standard
 * scenes lives in scripts/area3-gate4-quality.mjs.
 *
 * Definitions are the strict addendum of
 * AREA3_PHASE3A_IMPL_DESIGN.md (2026-11-29, from the
 * detail spec §3.2/§3.3), which supersedes the draft
 * numbers:
 *  1. Histogram: NaN/Inf == 0, DR_eff >= 0.25 (standard
 *     scene), white-clip rate <= 0.10, banding empty-bin
 *     rate <= 0.05 — the empty-bin rate is computed over
 *     [p05, p95] only when that span is at least 32 bins,
 *     with the background excluded by the mask
 *     alpha > 0.01 (or luma > bgLuma + 2).
 *  2. Aliasing: on a 512x512 ROI, mean-subtracted and
 *     2D-Hann-windowed, R_hf = sum(P, 0.75<=r<=1.0) /
 *     sum(P, r>0) with r the normalized radial frequency
 *     (r = 1 at axial Nyquist). The reference is the 2x
 *     render downscaled with Lanczos-3. alias_ratio =
 *     R_hf(std) / max(R_hf(ref), 1e-8); pass <= 1.35,
 *     warn <= 1.65, fail > 1.65.
 *  3. Flicker: F_pix = mean over consecutive frame pairs
 *     of RMS(Y_t - Y_{t-1}) / 255, F_global = mean of
 *     |m_{t+1} - 2 m_t + m_{t-1}| / 255 over frame means.
 *     Lines: fixed dither phase F_pix <= 0.0005 (theory
 *     0); spatiotemporal blue noise F_pix <= 0.0040
 *     (TPDF theory floor 1/sqrt(3) LSB = 0.00226, plus
 *     margin); F_global <= 0.0005 (auxiliary).
 *
 * Luma planes are Float32Array (or number arrays) in
 * 8-bit scale (0..255) unless a function says otherwise.
 */

export interface HistogramMetrics {
  nanInfCount: number;
  foregroundCount: number;
  drEff: number;
  whiteClipRate: number;
  /** null when the [p05, p95] span is under 32 bins. */
  emptyBinRate: number | null;
  p01: number;
  p05: number;
  p95: number;
  p99: number;
}

export function histogramMetrics(
  luma: ArrayLike<number>,
  opts: { alpha?: ArrayLike<number> | null; bgLuma?: number } = {},
): HistogramMetrics {
  const alpha = opts.alpha ?? null;
  const bgLuma = opts.bgLuma ?? 0;
  const hist = new Float64Array(256);
  let nanInfCount = 0;
  let fg = 0;
  let white = 0;
  for (let i = 0; i < luma.length; i++) {
    const v = luma[i];
    if (!Number.isFinite(v)) { nanInfCount += 1; continue; }
    const isFg = alpha ? alpha[i] > 0.01 : v > bgLuma + 2;
    if (!isFg) continue;
    fg += 1;
    const bin = Math.max(0, Math.min(255, Math.round(v)));
    hist[bin] += 1;
    if (bin === 255) white += 1;
  }
  const pct = (q: number): number => {
    if (fg === 0) return 0;
    const target = q * fg;
    let acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= target) return b;
    }
    return 255;
  };
  const p01 = pct(0.01);
  const p05 = pct(0.05);
  const p95 = pct(0.95);
  const p99 = pct(0.99);
  let emptyBinRate: number | null = null;
  if (p95 - p05 >= 32 && fg > 0) {
    let empty = 0;
    for (let b = p05; b <= p95; b++) if (hist[b] === 0) empty += 1;
    emptyBinRate = empty / (p95 - p05 + 1);
  }
  return {
    nanInfCount,
    foregroundCount: fg,
    drEff: fg > 0 ? (p99 - p01) / 255 : 0,
    whiteClipRate: fg > 0 ? white / fg : 0,
    emptyBinRate,
    p01, p05, p95, p99,
  };
}

/** Separable Lanczos-3 downscale by exactly 2x (float luma). */
export function lanczosDownscale2x(
  src: ArrayLike<number>,
  width: number,
  height: number,
): { data: Float32Array; width: number; height: number } {
  const kernel = (x: number): number => {
    if (x === 0) return 1;
    const ax = Math.abs(x);
    if (ax >= 3) return 0;
    const px = Math.PI * x;
    return (Math.sin(px) / px) * (Math.sin(px / 3) / (px / 3));
  };
  const pass = (
    input: Float32Array, w: number, h: number, horizontal: boolean,
  ): { data: Float32Array; width: number; height: number } => {
    const ow = horizontal ? Math.floor(w / 2) : w;
    const oh = horizontal ? h : Math.floor(h / 2);
    const out = new Float32Array(ow * oh);
    const n = horizontal ? w : h;
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        const o = horizontal ? x : y;
        const center = 2 * o + 0.5;
        let sum = 0;
        let wsum = 0;
        for (let s = -5; s <= 6; s++) {
          const idx = Math.floor(center) + s;
          if (idx < 0 || idx >= n) continue;
          const wgt = kernel((idx + 0.5 - center) / 2);
          if (wgt === 0) continue;
          const v = horizontal
            ? input[y * w + idx]
            : input[idx * w + x];
          sum += wgt * v;
          wsum += wgt;
        }
        out[y * ow + x] = wsum > 0 ? sum / wsum : 0;
      }
    }
    return { data: out, width: ow, height: oh };
  };
  const first = pass(Float32Array.from(src as ArrayLike<number>), width, height, true);
  const second = pass(first.data, first.width, first.height, false);
  return second;
}

/** Iterative radix-2 FFT (in place, complex pairs). */
function fft2d(re: Float64Array, im: Float64Array, n: number): void {
  // Rows then columns, classic Cooley–Tukey.
  const fft1d = (line: Float64Array, lineIm: Float64Array) => {
    const m = line.length;
    for (let i = 1, j = 0; i < m; i++) {
      let bit = m >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [line[i], line[j]] = [line[j], line[i]];
        [lineIm[i], lineIm[j]] = [lineIm[j], lineIm[i]];
      }
    }
    for (let len = 2; len <= m; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang);
      const wi = Math.sin(ang);
      for (let i = 0; i < m; i += len) {
        let cwr = 1;
        let cwi = 0;
        for (let k = 0; k < len / 2; k++) {
          const ur = line[i + k];
          const ui = lineIm[i + k];
          const vr = line[i + k + len / 2] * cwr - lineIm[i + k + len / 2] * cwi;
          const vi = line[i + k + len / 2] * cwi + lineIm[i + k + len / 2] * cwr;
          line[i + k] = ur + vr;
          lineIm[i + k] = ui + vi;
          line[i + k + len / 2] = ur - vr;
          lineIm[i + k + len / 2] = ui - vi;
          const nwr = cwr * wr - cwi * wi;
          cwi = cwr * wi + cwi * wr;
          cwr = nwr;
        }
      }
    }
  };
  const row = new Float64Array(n);
  const rowIm = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) { row[x] = re[y * n + x]; rowIm[x] = im[y * n + x]; }
    fft1d(row, rowIm);
    for (let x = 0; x < n; x++) { re[y * n + x] = row[x]; im[y * n + x] = rowIm[x]; }
  }
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { row[y] = re[y * n + x]; rowIm[y] = im[y * n + x]; }
    fft1d(row, rowIm);
    for (let y = 0; y < n; y++) { re[y * n + x] = row[y]; im[y * n + x] = rowIm[y]; }
  }
}

/**
 * R_hf of a square ROI (side must be a power of two):
 * mean-subtract, apply the separable 2D Hann window
 * w = 0.25 (1-cos(2πx/(N-1))) (1-cos(2πy/(N-1))),
 * 2D FFT, radial power aggregation with r normalized
 * so r = 1 at axial Nyquist.
 */
export function highFrequencyRatio(roi: ArrayLike<number>, side: number): number {
  const n = side;
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  let mean = 0;
  for (let i = 0; i < n * n; i++) mean += roi[i];
  mean /= n * n;
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      re[y * n + x] = (roi[y * n + x] - mean) * win[x] * win[y];
    }
  }
  fft2d(re, im, n);
  let band = 0;
  let total = 0;
  for (let v = 0; v < n; v++) {
    const fv = (v <= n / 2 ? v : v - n) / n; // cycles per px, -0.5..0.5
    for (let u = 0; u < n; u++) {
      const fu = (u <= n / 2 ? u : u - n) / n;
      const r = Math.sqrt(fu * fu + fv * fv) / 0.5;
      if (!(r > 0) || r > 1) continue;
      const p = re[v * n + u] * re[v * n + u] + im[v * n + u] * im[v * n + u];
      total += p;
      if (r >= 0.75) band += p;
    }
  }
  return total > 0 ? band / total : 0;
}

export type GateClass = 'pass' | 'warn' | 'fail';

export function aliasRatio(std: ArrayLike<number>, ref: ArrayLike<number>, side: number): {
  ratio: number; rhfStd: number; rhfRef: number; cls: GateClass;
} {
  const rhfStd = highFrequencyRatio(std, side);
  const rhfRef = highFrequencyRatio(ref, side);
  const ratio = rhfStd / Math.max(rhfRef, 1e-8);
  const cls: GateClass = ratio <= 1.35 ? 'pass' : ratio <= 1.65 ? 'warn' : 'fail';
  return { ratio, rhfStd, rhfRef, cls };
}

export interface FlickerMetrics {
  fPix: number;
  fGlobal: number;
  frameCount: number;
}

/** Frames are equal-length luma planes in 8-bit scale. */
export function flickerMetrics(frames: ArrayLike<number>[]): FlickerMetrics {
  const n = frames.length;
  if (n < 2) return { fPix: 0, fGlobal: 0, frameCount: n };
  const len = frames[0].length;
  let acc = 0;
  const means: number[] = [];
  for (let t = 0; t < n; t++) {
    let m = 0;
    for (let i = 0; i < len; i++) m += frames[t][i];
    means.push(m / len);
  }
  for (let t = 1; t < n; t++) {
    let sq = 0;
    for (let i = 0; i < len; i++) {
      const d = frames[t][i] - frames[t - 1][i];
      sq += d * d;
    }
    acc += Math.sqrt(sq / len);
  }
  const fPix = acc / (n - 1) / 255;
  let g = 0;
  let gc = 0;
  for (let t = 1; t + 1 < n; t++) {
    g += Math.abs(means[t + 1] - 2 * means[t] + means[t - 1]);
    gc += 1;
  }
  const fGlobal = gc > 0 ? g / gc / 255 : 0;
  return { fPix, fGlobal, frameCount: n };
}

export const GATE4_LINES = {
  drEffMin: 0.25,
  whiteClipMax: 0.10,
  emptyBinMax: 0.05,
  aliasPass: 1.35,
  aliasWarn: 1.65,
  flickerFixedMax: 0.0005,
  flickerBnMax: 0.0040,
  flickerGlobalMax: 0.0005,
} as const;
