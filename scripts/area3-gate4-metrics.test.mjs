// GS-13-3CD / Phase 3D — gate 4 image-quality metrics.
// The definitions under test are the strict addendum of
// AREA3_PHASE3A_IMPL_DESIGN.md (from the detail spec
// §3.2/§3.3), exercised on synthetic images whose metric
// values are known by construction:
//  - histogram: uniform ramp (DR_eff, white rate, empty
//    bins), all-white, NaN/Inf counting, the [p05,p95]
//    span >= 32 condition for the empty-bin rate.
//  - FFT: constant field (R_hf = 0), axial gratings in
//    and out of the 0.75..1.0 band, alias ratio of an
//    image with itself = 1 and the pass/warn/fail lines.
//  - Lanczos-3 2x downscale: constant preserved, size
//    halved, ramp mean approximately preserved.
//  - flicker: identical frames = 0; alternating +-1 LSB
//    gives F_pix = 1/255 (just under the BN line
//    0.0040, over the fixed-phase line 0.0005); F_global
//    on a 3-frame mean zigzag.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gate4-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { histogramMetrics, lanczosDownscale2x, highFrequencyRatio, aliasRatio, flickerMetrics, GATE4_LINES } from './lib/qualityGateMetrics.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const Q = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- histogram ---
{
  // Uniform ramp: every bin exactly 16 samples (4096 px).
  const ramp = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) ramp[i] = Math.floor(i / 16);
  const m = Q.histogramMetrics(ramp, { bgLuma: -10 });
  check('ramp: no NaN/Inf', m.nanInfCount === 0);
  check('ramp: all foreground', m.foregroundCount === 4096);
  check('ramp: DR_eff', near(m.drEff, (253 - 2) / 255, 0.004), `dr=${m.drEff} p01=${m.p01} p99=${m.p99}`);
  check('ramp: white rate 1/256', near(m.whiteClipRate, 1 / 256, 1e-9));
  check('ramp: empty-bin rate 0', m.emptyBinRate === 0);

  const white = new Float32Array(1024).fill(255);
  const mw = Q.histogramMetrics(white, { bgLuma: -10 });
  check('white: white rate 1', mw.whiteClipRate === 1);
  check('white: DR_eff 0', mw.drEff === 0);
  check('white: empty-bin rate null (span < 32)', mw.emptyBinRate === null);

  const withBad = new Float32Array([10, 20, NaN, Infinity, -Infinity, 30]);
  const mb = Q.histogramMetrics(withBad, { bgLuma: -10 });
  check('NaN/Inf counted', mb.nanInfCount === 3, `got ${mb.nanInfCount}`);

  // Narrow histogram: percentiles within 10 bins -> rate null.
  const narrow = new Float32Array(500);
  for (let i = 0; i < 500; i++) narrow[i] = 100 + (i % 8);
  const mn = Q.histogramMetrics(narrow, { bgLuma: -10 });
  check('narrow: empty-bin rate null', mn.emptyBinRate === null, `span p05=${mn.p05} p95=${mn.p95}`);

  // Background mask: alpha 0 pixels excluded.
  const img = new Float32Array([255, 255, 50, 50]);
  const mm = Q.histogramMetrics(img, { alpha: new Float32Array([0, 0, 1, 1]) });
  check('alpha mask excludes background', mm.foregroundCount === 2 && mm.whiteClipRate === 0);
}

// --- FFT / aliasing ---
{
  const N = 512;
  const flat = new Float32Array(N * N).fill(128);
  check('flat field R_hf = 0', Q.highFrequencyRatio(flat, N) === 0);

  const grating = (freq) => {
    const a = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) a[y * N + x] = 128 + 100 * Math.cos(2 * Math.PI * freq * x / N);
    return a;
  };
  const hi = Q.highFrequencyRatio(grating(230), N); // r = 230/256 = 0.898, in band
  const lo = Q.highFrequencyRatio(grating(26), N); // r = 0.102, out of band
  check('in-band grating R_hf high', hi > 0.9, `hi=${hi}`);
  check('low grating R_hf low', lo < 0.1, `lo=${lo}`);

  const self = Q.aliasRatio(grating(230), grating(230), N);
  check('alias ratio of identical = 1 (pass)', near(self.ratio, 1, 1e-9) && self.cls === 'pass');
  const sharp = Q.aliasRatio(grating(230), grating(26), N);
  check('sharp vs smooth is fail class', sharp.cls === 'fail' && sharp.ratio > 1.65, `ratio=${sharp.ratio}`);
}

// --- Lanczos downscale ---
{
  const flat = new Float32Array(64 * 64).fill(77);
  const d = Q.lanczosDownscale2x(flat, 64, 64);
  check('lanczos: size halved', d.width === 32 && d.height === 32);
  check('lanczos: constant preserved', [...d.data].every((v) => near(v, 77, 1e-6)));
  const ramp = new Float32Array(64 * 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) ramp[y * 64 + x] = x * 4;
  const dr = Q.lanczosDownscale2x(ramp, 64, 64);
  const mean = dr.data.reduce((a, b) => a + b, 0) / dr.data.length;
  check('lanczos: ramp mean preserved', near(mean, 126, 6), `mean=${mean}`);
}

// --- flicker ---
{
  const f0 = new Float32Array(256).fill(100);
  const same = Q.flickerMetrics([f0, f0, f0, f0]);
  check('identical frames: F_pix 0, F_global 0', same.fPix === 0 && same.fGlobal === 0);

  const f1 = new Float32Array(256).fill(101);
  const alt = Q.flickerMetrics([f0, f1, f0, f1, f0]);
  check('alternating 1 LSB: F_pix = 1/255', near(alt.fPix, 1 / 255, 1e-9), `fPix=${alt.fPix}`);
  check('1 LSB sits between the two lines', alt.fPix > Q.GATE4_LINES.flickerFixedMax && alt.fPix < Q.GATE4_LINES.flickerBnMax);
  check('alternating means: F_global = 2/255', near(alt.fGlobal, 2 / 255, 1e-9), `fGlobal=${alt.fGlobal}`);
}

// --- the registered lines ---
{
  const L = Q.GATE4_LINES;
  check('lines match the addendum', L.drEffMin === 0.25 && L.whiteClipMax === 0.10 && L.emptyBinMax === 0.05
    && L.aliasPass === 1.35 && L.aliasWarn === 1.65 && L.flickerFixedMax === 0.0005
    && L.flickerBnMax === 0.0040 && L.flickerGlobalMax === 0.0005);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
