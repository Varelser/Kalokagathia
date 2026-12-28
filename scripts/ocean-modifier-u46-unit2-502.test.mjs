// Dedicated test: U4-6 unit 2 (#502) — (B) the ocean
// modifier stage and (C) the scale-destination record's
// measured inputs.
//
// (B): the modifier's displacement reproduces the
// analytic single-mode Gerstner/Tessendorf displacement;
// chop 0 collapses the modifier to the legacy field
// byte-for-byte (packed texture included); the packed
// (particle-side) heights are the displaced surface's
// heights pulled back to the grid (checked against the
// analytic displaced surface); the foam value is 0 on a
// flat / undisplaced sea and stays in [0, 1]; the
// modifier's time multiplier composes with the product
// time; the supply registry carries the displacement
// only while a modifier supply is registered.
//
// (C): the tier values the record cites are read from
// the product's own tier module (J-3: only flagship is
// fixed on the U4-1 side; the rest stay "未設定"), and
// the ocean supply files register no GPU accounting
// (the fact the (C) record states).
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'oceanmod-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.oceanmod-entry.ts'), `
export {
  buildOceanSpectrum, oceanHeightFieldAt, packOceanTextureData, sampleOceanHeight,
  OCEAN_GRAVITY,
} from '${ROOT}/lib/gpgpuOcean';
export {
  resolveOceanModifierParams, oceanModifierActive, oceanModifierSignature,
  oceanDisplacementFieldsAt, oceanModifierFieldAt, sampleOceanFoam,
  packOceanModifierTextureData, createOceanModifierScratch,
} from '${ROOT}/lib/gpgpuOceanModifier';
export {
  registerOceanSupply, clearOceanSupply, getOceanDisplayField, getOceanTexture,
} from '${ROOT}/lib/gpgpuOceanSupply';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
export { GPU_TIER_ORDER, classifyRendererString } from '${ROOT}/lib/gpuTier';
`);
await build({
  entryPoints: [join(ROOT, 'scripts/.oceanmod-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

const PARAMS = { size: 64, extent: 20, windSpeed: 10, windDirectionDeg: 0, waveHeight: 0.5, seed: 3 };
const MOD = { enabled: true, chop: 1, timeScale: 1 };

// ── Resolution + defaults ──────────────────────────────
{
  const d = M.APP_STATE_DEFAULT_GPGPU;
  ok(d.gpgpuOceanModifierEnabled === false && d.gpgpuOceanChop === 1 && d.gpgpuOceanTimeScale === 1,
    'the modifier keys default to off / chop 1 / time scale 1');
  const r = M.resolveOceanModifierParams(d);
  ok(r.enabled === false && r.chop === 1 && r.timeScale === 1, 'the defaults resolve');
  ok(M.oceanModifierActive(d) === false, 'the modifier does not stand by default');
  ok(M.oceanModifierActive({ ...d, gpgpuOceanEnabled: true }) === false,
    'the modifier does not stand while its own switch is off');
  ok(M.oceanModifierActive({ ...d, gpgpuOceanEnabled: true, gpgpuOceanModifierEnabled: true }) === true,
    'the modifier stands when the ocean and its switch are on');
  ok(M.oceanModifierActive({ ...d, gpgpuOceanModifierEnabled: true }) === false,
    'the modifier does not stand without the ocean');
  const clamped = M.resolveOceanModifierParams({ ...d, gpgpuOceanChop: -2, gpgpuOceanTimeScale: 99 });
  ok(clamped.chop === 0 && clamped.timeScale === 4, 'authored values are clamped to their ranges');
  const nan = M.resolveOceanModifierParams({ ...d, gpgpuOceanChop: NaN, gpgpuOceanTimeScale: NaN });
  ok(nan.chop === 1 && nan.timeScale === 1, 'non-finite authored values fall back to the defaults');
  ok(M.oceanModifierSignature({ enabled: false, chop: 2, timeScale: 3 }) === 'mod|off',
    'the signature of a disabled modifier is the constant off form');
  ok(M.oceanModifierSignature(MOD) !== M.oceanModifierSignature({ ...MOD, chop: 2 }),
    'the signature separates different authored values');
}

// ── Single-mode analytic displacement ──────────────────
{
  const size = 64;
  const extent = 20;
  const spectrum = {
    params: { size, extent, windSpeed: 10, windDirectionDeg: 0, waveHeight: 1, seed: 1 },
    h0: new Float32Array(size * size * 2),
    omega: new Float32Array(size * size),
    kx: new Float32Array(size * size),
    kz: new Float32Array(size * size),
  };
  const i0 = 4;
  const k = (2 * Math.PI * i0) / extent;
  const C = 100;
  spectrum.h0[i0 * 2] = C;
  spectrum.omega[i0] = Math.sqrt(M.OCEAN_GRAVITY * k);
  spectrum.omega[size - i0] = Math.sqrt(M.OCEAN_GRAVITY * k);
  spectrum.kx[i0] = k;
  spectrum.kx[size - i0] = -k;
  const amp = (2 * C) / (size * size);
  const cell = extent / size;
  // The FFT field's convention (the landed source's):
  // field index i holds the value at the grid point
  // x = -extent/2 + i * cell. On that convention
  // h(x, t) = A cos(kx + wt), so D_x = A sin(kx + wt)
  // and D_z = 0. (The packed texture's sampler reads
  // the same array as cell-centre samples; that
  // half-cell reading is the source's pre-existing
  // convention and the modifier shares it, so heights
  // and displacement stay mutually consistent.)
  for (const t of [0, 0.7]) {
    const { dx, dz } = M.oceanDisplacementFieldsAt(spectrum, t);
    let worstX = 0;
    let worstZ = 0;
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const c = j * size + i;
        const x = -extent / 2 + i * cell;
        const expect = amp * Math.sin(k * x + spectrum.omega[i0] * t);
        worstX = Math.max(worstX, Math.abs(dx[c] - expect));
        worstZ = Math.max(worstZ, Math.abs(dz[c]));
      }
    }
    ok(worstX < amp * 0.02, `the x displacement is A sin(kx + wt) at t=${t} (worst ${worstX.toExponential(2)} vs A ${amp.toFixed(4)})`);
    ok(worstZ < amp * 1e-3, `the z displacement vanishes for an x-travelling mode at t=${t}`);
  }
  // The pulled-back packed height of the displaced
  // surface: at texel c (world centre q), the stored
  // height is the product sampler's reading of the
  // height array at q - chop * D[c]. The expectation
  // mirrors that definition exactly, over the analytic
  // grid-convention height array.
  const t = 0.7;
  const w = spectrum.omega[i0];
  const field = M.oceanModifierFieldAt(spectrum, t, { enabled: true, chop: 1.2, timeScale: 1 });
  const analyticHeights = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      analyticHeights[j * size + i] = amp * Math.cos(k * (-extent / 2 + i * cell) + w * t);
    }
  }
  let worst = 0;
  for (let j = 0; j < size; j += 7) {
    for (let i = 0; i < size; i += 5) {
      const c = j * size + i;
      const qx = -extent / 2 + (i + 0.5) * cell;
      const qz = -extent / 2 + (j + 0.5) * cell;
      const dval = amp * Math.sin(k * (-extent / 2 + i * cell) + w * t);
      const sx = qx - 1.2 * dval;
      const expect = M.sampleOceanHeight(analyticHeights, size, extent, sx, qz);
      worst = Math.max(worst, Math.abs(field.packedHeights[c] - expect));
    }
  }
  ok(worst < amp * 0.05, `the packed heights are the displaced surface pulled back to the grid (worst ${worst.toExponential(2)})`);
}

// ── Chop 0 collapses to the legacy field ───────────────
{
  const spectrum = M.buildOceanSpectrum(PARAMS);
  const t = 1.3;
  const field = M.oceanModifierFieldAt(spectrum, t, { enabled: true, chop: 0, timeScale: 1 });
  const legacy = M.oceanHeightFieldAt(spectrum, t);
  ok(field.heights.every((v, i) => v === legacy[i]), 'chop 0: the heights are the legacy field');
  ok(field.packedHeights.every((v, i) => v === legacy[i]), 'chop 0: the packed heights are the legacy field');
  ok(field.foam.every((v) => v === 0), 'chop 0: the foam value is identically 0');
  const packedMod = M.packOceanModifierTextureData(spectrum, field);
  const packedLegacy = M.packOceanTextureData(spectrum, legacy);
  ok(packedMod.data.every((v, i) => v === packedLegacy.data[i]),
    'chop 0: the packed texture data is byte-identical to the legacy packing');
}

// ── Time multiplier + determinism ──────────────────────
{
  const spectrum = M.buildOceanSpectrum(PARAMS);
  const a = M.oceanModifierFieldAt(spectrum, 0.9, { enabled: true, chop: 1, timeScale: 2 });
  const b = M.oceanModifierFieldAt(spectrum, 1.8, { enabled: true, chop: 1, timeScale: 1 });
  ok(a.heights.every((v, i) => v === b.heights[i]), 'time scale 2 at t equals time scale 1 at 2t (heights)');
  ok(a.packedHeights.every((v, i) => v === b.packedHeights[i]), 'time scale 2 at t equals time scale 1 at 2t (packed heights)');
  const c = M.oceanModifierFieldAt(spectrum, 0.9, { enabled: true, chop: 1, timeScale: 2 });
  ok(c.dispX.every((v, i) => v === a.dispX[i]) && c.foam.every((v, i) => v === a.foam[i]),
    'the modifier field is deterministic for a (spectrum, time, params) set');
  const s = M.createOceanModifierScratch(PARAMS.size);
  const d1 = M.oceanModifierFieldAt(spectrum, 0.9, MOD, s);
  const snap = Float32Array.from(d1.packedHeights);
  const d2 = M.oceanModifierFieldAt(spectrum, 0.9, MOD, s);
  ok(d2.packedHeights.every((v, i) => v === snap[i]), 'the scratch path produces the same field as the allocating path');
}

// ── Foam value on a real sea ───────────────────────────
{
  const steep = M.buildOceanSpectrum({ size: 64, extent: 6, windSpeed: 14, windDirectionDeg: 30, waveHeight: 0.9, seed: 5 });
  const field = M.oceanModifierFieldAt(steep, 1.1, MOD);
  ok(field.foam.every((v) => v >= 0 && v <= 1), 'the foam value stays in [0, 1]');
  let maxFoam = 0;
  for (const v of field.foam) maxFoam = Math.max(maxFoam, v);
  ok(maxFoam > 0, `a steep displaced sea carries a positive foam value somewhere (max ${maxFoam.toFixed(3)})`);
  const calm = M.buildOceanSpectrum({ ...PARAMS, waveHeight: 0 });
  const calmField = M.oceanModifierFieldAt(calm, 1.1, MOD);
  ok(calmField.foam.every((v) => v === 0), 'a flat sea carries no foam value');
  const sampled = M.sampleOceanFoam(field.foam, 64, 6, 0.4, -1.2);
  ok(Number.isFinite(sampled) && sampled >= 0 && sampled <= 1, 'the foam sampling mouth returns a value in [0, 1]');
  const packed = M.packOceanModifierTextureData(steep, field);
  ok(packed.data.every((v) => Number.isFinite(v)), 'the modifier packing is finite everywhere');
  let alphaOk = true;
  for (let c = 0; c < 64 * 64; c++) if (packed.data[c * 4 + 3] !== 1) alphaOk = false;
  ok(alphaOk, 'the modifier packing keeps the legacy alpha channel at 1');
}

// ── Supply registry carries the displacement ───────────
{
  const cfg = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuOceanEnabled: true };
  const size = 64;
  const data = new Float32Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const dispX = new Float32Array(size * size).fill(0.25);
  const dispZ = new Float32Array(size * size).fill(-0.5);
  M.registerOceanSupply(data, heights, size, { dispX, dispZ, chop: 2 });
  const shown = M.getOceanDisplayField(cfg);
  ok(shown !== null && shown.dispX === dispX && shown.dispZ === dispZ && shown.chop === 2,
    'a modifier supply registers its displacement for the display');
  M.registerOceanSupply(data, heights, size);
  const plain = M.getOceanDisplayField(cfg);
  ok(plain !== null && plain.dispX === null && plain.dispZ === null && plain.chop === 0,
    'a plain supply clears the registered displacement');
  M.clearOceanSupply();
  ok(M.getOceanDisplayField(cfg) === null && M.getOceanTexture(cfg) === null,
    'clearing the supply drops the display field and the texture');
}

// ── (C) record inputs: tier values + accounting ───────
{
  ok(typeof M.GPU_TIER_ORDER === 'object' && 'flagship' in M.GPU_TIER_ORDER,
    'the tier module exposes the tier order the (C) record cites');
  ok(M.classifyRendererString('Apple M3 Max') === 'flagship' && M.classifyRendererString('Apple M3 Ultra') === 'flagship',
    'the flagship tier is the one J-3 fixed on the U4-1 side (Max / Ultra class)');
  ok(M.classifyRendererString('Apple M6') === 'high' && M.classifyRendererString('Radeon Pro 5500 XT') === 'standard',
    'the other tiers classify as the (C) record describes (mini class = high, iMac class = standard)');
  const supplySrc = readFileSync(join(ROOT, 'lib/gpgpuOceanSupply.ts'), 'utf8');
  const oceanSrc = readFileSync(join(ROOT, 'lib/gpgpuOcean.ts'), 'utf8');
  const modifierSrc = readFileSync(join(ROOT, 'lib/gpgpuOceanModifier.ts'), 'utf8');
  ok(!supplySrc.includes('registerGpuState') && !oceanSrc.includes('registerGpuState') && !modifierSrc.includes('registerGpuState'),
    'the ocean supply registers no GPU accounting (the fact the (C) record states)');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
