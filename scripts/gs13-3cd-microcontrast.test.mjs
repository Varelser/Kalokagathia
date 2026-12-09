// GS-13-3CD — micro-contrast (Area 3 Phase 3C) + the MB/DOF
// linear-domain integration pins.
// Pins:
//  - resolveMicroContrastSettings: default off/strength 1,
//    clamping to [0,2], non-finite falls back to 1.
//  - The bilateral weights and the mid-tone mask follow the
//    AREA3_PHASE3A_IMPL_DESIGN.md addendum (sigma_r = 1 EV,
//    w_mid = 4y(1-y) over the silver EV domain, peak at
//    mid-grey 0.18).
//  - The CPU reference filter: flat field unchanged at any
//    strength; strength 0 is the identity; a step edge keeps
//    its two levels (the range weight blocks bleed); a
//    mid-tone texture gains local contrast while a
//    near-white patch barely moves.
//  - The shader text carries the same constants/formula.
//  - Stack wiring: 'micro-contrast' is in the stage meta,
//    sits immediately before 'output-grade' in every profile
//    order — PIN RE-RECORDED 2026-12-08 (NP2-TAA-T2): the
//    'taa' stage now sits between them, so the adjacency
//    asserted below is micro-contrast -> taa -> output-grade;
//    'depth-of-field' and 'motion-blur' also
//    precede 'output-grade' in every profile (the 3C
//    linear-domain integration), and the active set includes
//    the stage exactly when enabled with strength > 0.001.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs13-3cd-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { resolveMicroContrastSettings, microContrastSpatialWeights, microContrastRangeWeight, microContrastMidMask, microContrastReference, MICRO_CONTRAST_H_FRAG, MICRO_CONTRAST_V_FRAG, MICRO_CONTRAST_SIGMA_R_EV } from './lib/microContrast.ts';
      export { getPostFxProfileOrder, getActivePostFxStageIds } from './lib/postFxStack.ts';
      export { POST_FX_STAGE_META } from './lib/postFxStageMeta.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- resolver ---
{
  const d = M.resolveMicroContrastSettings({});
  check('resolver default off', d.enabled === false && d.strength === 1);
  check('resolver on', M.resolveMicroContrastSettings({ postMicroContrastEnabled: true }).enabled === true);
  check('resolver truthy is not on', M.resolveMicroContrastSettings({ postMicroContrastEnabled: 1 }).enabled === false);
  check('strength clamp high', M.resolveMicroContrastSettings({ postMicroContrastStrength: 5 }).strength === 2);
  check('strength clamp low', M.resolveMicroContrastSettings({ postMicroContrastStrength: -1 }).strength === 0);
  check('strength NaN falls back', M.resolveMicroContrastSettings({ postMicroContrastStrength: NaN }).strength === 1);
  check('defaults carry the keys off/1', M.DEFAULT_CONFIG.postMicroContrastEnabled === false && M.DEFAULT_CONFIG.postMicroContrastStrength === 1);
}

// --- weights and mask ---
{
  const w = M.microContrastSpatialWeights();
  check('spatial weights sum to 1', near(w.reduce((a, b) => a + b, 0), 1, 1e-12));
  check('spatial weights symmetric, centre max', w[0] === w[4] && w[1] === w[3] && w[2] > w[1] && w[1] > w[0]);
  check('sigma_r is 1 EV', M.MICRO_CONTRAST_SIGMA_R_EV === 1.0);
  check('range weight at 0 is 1', M.microContrastRangeWeight(0) === 1);
  check('range weight at 1 EV', near(M.microContrastRangeWeight(1), Math.exp(-0.5), 1e-12));
  check('range weight at 4 EV is small', M.microContrastRangeWeight(4) < 0.001);
  const mid = M.microContrastMidMask(0.18);
  check('mask peaks near mid-grey', mid > 0.98 && mid <= 1, `mask(0.18)=${mid}`);
  check('mask vanishes in deep shadow', M.microContrastMidMask(1e-5) < 0.05);
  // The silver EV domain tops out at +6.5 EV (luma ~90.5);
  // at 85 (6.41 EV) the mask is ~0.02.
  check('mask vanishes in highlights', M.microContrastMidMask(85) < 0.05);
}

// --- CPU reference filter ---
{
  const W = 24, H = 24;
  const flat = new Float32Array(W * H).fill(0.18);
  const outFlat = M.microContrastReference(flat, W, H, 2);
  check('flat field unchanged', outFlat.every((v) => near(v, 0.18, 1e-6)));

  const tex = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) tex[y * W + x] = 0.18 * (1 + 0.3 * Math.sin(x * 1.7) * Math.cos(y * 1.3));
  const out0 = M.microContrastReference(tex, W, H, 0);
  check('strength 0 is the identity', tex.every((v, i) => near(out0[i], v, 1e-6)));

  const step = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) step[y * W + x] = x < W / 2 ? 0.05 : 0.6;
  const outStep = M.microContrastReference(step, W, H, 2);
  check('step edge keeps its levels', near(outStep[12 * W + 4], 0.05, 0.01) && near(outStep[12 * W + 19], 0.6, 0.03),
    `left=${outStep[12 * W + 4]} right=${outStep[12 * W + 19]}`);

  const logStd = (arr) => {
    const logs = [...arr].map((v) => Math.log2(Math.max(v, 1e-6)));
    const m = logs.reduce((a, b) => a + b, 0) / logs.length;
    return Math.sqrt(logs.reduce((a, b) => a + (b - m) ** 2, 0) / logs.length);
  };
  const outTex = M.microContrastReference(tex, W, H, 1.5);
  check('mid-tone texture gains local contrast', logStd(outTex) > logStd(tex) * 1.05,
    `in=${logStd(tex)} out=${logStd(outTex)}`);

  const bright = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) bright[y * W + x] = 80 * (1 + 0.08 * Math.sin(x * 1.7));
  const outBright = M.microContrastReference(bright, W, H, 2);
  const drift = Math.max(...bright.map((v, i) => Math.abs(Math.log2(outBright[i] / v))));
  check('highlight patch barely moves', drift < 0.05, `drift=${drift}`);
}

// --- shader text pins ---
{
  check('V shader carries the mask formula', M.MICRO_CONTRAST_V_FRAG.includes('4.0 * y * (1.0 - y)'));
  check('H shader loops -2..2', M.MICRO_CONTRAST_H_FRAG.includes('for (int k = -2; k <= 2; k++)'));
  check('V shader loops -2..2', M.MICRO_CONTRAST_V_FRAG.includes('for (int k = -2; k <= 2; k++)'));
  check('both shaders use the range weight', M.MICRO_CONTRAST_H_FRAG.includes('rangeWeight(v - c)') && M.MICRO_CONTRAST_V_FRAG.includes('rangeWeight(v - c)'));
  const passSrc = readFileSync(join(ROOT, 'components/microContrastPass.ts'), 'utf8');
  check('pass owns an internal target', passSrc.includes('WebGLRenderTarget') && passSrc.includes('HalfFloatType'));
  check('pass runs H then V', passSrc.indexOf('MICRO_CONTRAST_H_FRAG') < passSrc.indexOf('MICRO_CONTRAST_V_FRAG'));
}

// --- stack wiring ---
{
  const metaIds = M.POST_FX_STAGE_META.map((s) => s.id);
  check('stage meta includes micro-contrast', metaIds.includes('micro-contrast'));
  const profiles = ['manual', 'touch-feedback', 'particular-glow', 'retro-feedback', 'dream-smear'];
  const orders = profiles.map((p) => M.getPostFxProfileOrder(p));
  check('all five profiles resolve', orders.every((o) => Array.isArray(o) && o.length > 0));
  for (const [i, order] of orders.entries()) {
    const mc = order.indexOf('micro-contrast');
    const og = order.indexOf('output-grade');
    const taa = order.indexOf('taa');
    check(`profile ${i}: micro-contrast immediately before taa, taa immediately before output-grade`, mc >= 0 && taa === mc + 1 && og === taa + 1, `mc=${mc} taa=${taa} og=${og}`);
    check(`profile ${i}: dof and mb precede output-grade`, order.indexOf('depth-of-field') < og && order.indexOf('motion-blur') < og);
  }
  const off = M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG });
  check('default config: stage inactive', !off.includes('micro-contrast'));
  const on = M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG, postMicroContrastEnabled: true, postMicroContrastStrength: 1 });
  check('enabled: stage active', on.includes('micro-contrast'));
  const zero = M.getActivePostFxStageIds({ ...M.DEFAULT_CONFIG, postMicroContrastEnabled: true, postMicroContrastStrength: 0 });
  check('strength 0: stage inactive', !zero.includes('micro-contrast'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
