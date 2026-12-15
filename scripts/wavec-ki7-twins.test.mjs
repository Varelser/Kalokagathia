// Wave C, foundation item 7 stage 1 — CPU twins for the phase
// and multi-scatter terms (K7-3).
//
// Stage 1 builds ONLY the CPU twins of the item-7 terms in
// their decided product form (K7-2 decision, plan §6): the
// shaders gain the matching terms in stage 2. This suite pins
//   - pyroPhaseHG / fogPhaseHG: the HG expression, exactly 1
//     at g = 0, and the forward/back values of the definition.
//   - pyroVolumeShadeMarch: at phaseG = 0 / multiScatter = 0
//     it reproduces the current PYRO_VOLUME_FRAG loop term for
//     term (the legacy reference below transliterates it), its
//     alpha / transmittance agree with pyroVolumeBeerLambert,
//     the phase scales only the light-dependent part, and the
//     multi-scatter gain is the isolated form
//     1 + ms * coef * albedo^2 * multiAcc per colour component
//     (the isolated correspondence below still uses the
//     isolated scene's own numbers with an explicit coef
//     0.45: albedo 0.85, multiAcc 0.24609... -> gain 1.08;
//     the product default coefficient itself was calibrated
//     against a Monte Carlo reference in stage 3, K7-4).
//   - fogVolumeMarch: at phaseG = 0 / multiScatter = 0 it
//     reproduces the current VOLUMETRIC_FRAG BODY_A + WRITE
//     term for term, the phase enters per sample through w,
//     and the multi-scatter WRITE gain leaves alpha untouched.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki7-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { pyroPhaseHG, pyroVolumeShadeMarch, pyroVolumeBeerLambert, PYRO_VOLUME_MULTI_SCATTER_COEF } from './lib/pyroVolumeMath.ts';
      export { fogPhaseHG, fogVolumeMarch, fogSelfShadowFactor, FOG_VOLUME_MULTI_SCATTER_COEF } from './lib/shadowOcclusion.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  pyroPhaseHG, pyroVolumeShadeMarch, pyroVolumeBeerLambert, PYRO_VOLUME_MULTI_SCATTER_COEF,
  fogPhaseHG, fogVolumeMarch, fogSelfShadowFactor, FOG_VOLUME_MULTI_SCATTER_COEF,
} = lib;

// ── HG phase ───────────────────────────────────────────────────
{
  let allOne = true;
  for (const c of [-1, -0.5, 0, 0.5, 1]) {
    if (pyroPhaseHG(c, 0) !== 1) allOne = false;
    if (fogPhaseHG(c, 0) !== 1) allOne = false;
  }
  check('HG is exactly 1 at g = 0 for every direction (identity)', allOne);
  check('fogPhaseHG is the same expression as pyroPhaseHG',
    fogPhaseHG(0.3, 0.7) === pyroPhaseHG(0.3, 0.7) && fogPhaseHG(-0.8, -0.4) === pyroPhaseHG(-0.8, -0.4));
  // Definition values at g = 0.5: forward (1-0.25)/(0.25)^1.5 = 6,
  // back 0.75/(2.25)^1.5 = 2/9, so the ratio is exactly 27.
  check('HG forward value at g = 0.5 is 6', near(pyroPhaseHG(1, 0.5), 6));
  check('HG back value at g = 0.5 is 2/9', near(pyroPhaseHG(-1, 0.5), 2 / 9));
  check('HG forward/back ratio at g = 0.5 is 27', near(pyroPhaseHG(1, 0.5) / pyroPhaseHG(-1, 0.5), 27, 1e-9));
  check('HG forward grows with g, back shrinks',
    pyroPhaseHG(1, 0.9) > pyroPhaseHG(1, 0.5) && pyroPhaseHG(1, 0.5) > 1
    && pyroPhaseHG(-1, 0.9) < pyroPhaseHG(-1, 0.5) && pyroPhaseHG(-1, 0.5) < 1);
  check('HG at cos = 0 follows (1-g^2)/(1+g^2)^1.5',
    near(pyroPhaseHG(0, 0.6), (1 - 0.36) / Math.pow(1 + 0.36, 1.5)));
  check('coefficients are the stage-3 calibrated values (K7-4)',
    PYRO_VOLUME_MULTI_SCATTER_COEF === 4.13 && FOG_VOLUME_MULTI_SCATTER_COEF === 0.6);
}

// ── Pyro shade march: legacy reference (current GLSL, transliterated) ──
function legacyPyroMarch(densities, temperatures, o) {
  let transmittance = 1;
  const colorAcc = [0, 0, 0];
  const n = Math.min(densities.length, temperatures.length);
  for (let i = 0; i < n; i += 1) {
    const dens = densities[i];
    if (dens > 0.001) {
      let shade = 1.0;
      if (o.selfShadow) shade = 1.0 * (1.0 - 0.65) + o.ts[i] * 0.65;
      const a = 1 - Math.exp(-dens * o.norm * o.segLen);
      const base = 0.35 + 0.65 * shade;
      const temp = Math.min(temperatures[i], 3.0);
      const w = transmittance * a;
      for (let c = 0; c < 3; c += 1) {
        colorAcc[c] += w * (o.color[c] * base + o.color[c] * temp * o.tempAmount);
      }
      transmittance *= 1 - a;
      if (transmittance < 0.02) break;
    }
  }
  return { colorAcc, alpha: 1 - transmittance, transmittance };
}

const PYRO_DENS = [0.0, 0.42, 1.35, 0.87, 2.4, 0.15, 0.66, 1.02];
const PYRO_TEMP = [0.0, 0.4, 1.8, 3.7, 0.9, 0.2, 2.6, 1.1];
const PYRO_TS = [1.0, 0.92, 0.64, 0.38, 0.21, 0.55, 0.47, 0.73];
const PYRO_OPT = { segLen: 0.31, norm: 0.83, color: [0.72, 0.55, 0.4], tempAmount: 0.6 };

{
  // (a) self-shadow on: shade from the Ts column.
  const twin = pyroVolumeShadeMarch(PYRO_DENS, PYRO_TEMP, {
    ...PYRO_OPT, lightTransmittance: PYRO_TS, selfShadow: true,
  });
  const legacy = legacyPyroMarch(PYRO_DENS, PYRO_TEMP, {
    ...PYRO_OPT, ts: PYRO_TS, selfShadow: true,
  });
  check('shade march (g=0, ms=0, shadow) matches legacy colorAcc exactly',
    twin.colorAcc.every((v, c) => v === legacy.colorAcc[c]),
    `${twin.colorAcc} vs ${legacy.colorAcc}`);
  check('shade march (g=0, ms=0, shadow) matches legacy alpha/transmittance exactly',
    twin.alpha === legacy.alpha && twin.transmittance === legacy.transmittance);
  check('multiAcc stays 0 at multiScatter = 0', twin.multiAcc === 0);

  // (b) no self-shadow: shade = 1.
  const twinB = pyroVolumeShadeMarch(PYRO_DENS, PYRO_TEMP, { ...PYRO_OPT });
  const legacyB = legacyPyroMarch(PYRO_DENS, PYRO_TEMP, { ...PYRO_OPT, selfShadow: false });
  check('shade march (g=0, ms=0, no shadow) matches legacy exactly',
    twinB.colorAcc.every((v, c) => v === legacyB.colorAcc[c]) && twinB.alpha === legacyB.alpha);

  // (c) K7-6 shape at ms = 0: a Ts column supplied for the
  // multi-scatter term alone (selfShadow false) must not leak
  // into the shade, and the gain must stay the identity.
  const twinC = pyroVolumeShadeMarch(PYRO_DENS, PYRO_TEMP, {
    ...PYRO_OPT, lightTransmittance: PYRO_TS, selfShadow: false, multiScatter: 0,
  });
  check('ms = 0 never uses the Ts column (K7-6 branch shape)',
    twinC.colorAcc.every((v, c) => v === legacyB.colorAcc[c]) && twinC.multiAcc === 0);

  // (d) alpha / transmittance agree with pyroVolumeBeerLambert
  // on a march that never hits the early-out.
  const dens = [0.3, 0.5, 0.22, 0.41];
  const temps = [0.1, 0.2, 0.3, 0.4];
  const shadeRes = pyroVolumeShadeMarch(dens, temps, {
    segLen: 0.5, norm: 0.7, color: [1, 1, 1], tempAmount: 0,
  });
  const beer = pyroVolumeBeerLambert(dens, temps, 0.5, 0.7);
  // Transmittance is the same product on both sides (bitwise);
  // alpha differs by construction at the 1e-16 level: BeerLambert
  // accumulates the sum of increments, the shade march (like the
  // GLSL) takes 1 - transmittance at the end.
  check('alpha/transmittance agree with pyroVolumeBeerLambert',
    shadeRes.transmittance === beer.transmittance && near(shadeRes.alpha, beer.alpha, 1e-12),
    `${shadeRes.alpha} vs ${beer.alpha}`);
}

// ── Pyro shade march: phase term ───────────────────────────────
{
  // Single gated sample, no temperature: colorAcc is a * color
  // * (0.35 + 0.65 * hg). Forward at g = 0.5 -> hg = 6.
  const one = { segLen: 0.5, norm: 1.2, color: [0.8, 0.6, 0.4], tempAmount: 0 };
  const fwd = pyroVolumeShadeMarch([0.9], [0], { ...one, phaseG: 0.5, phaseCos: 1 });
  const a = 1 - Math.exp(-0.9 * 1.2 * 0.5);
  check('phase scales the light-dependent part (forward, hg = 6)',
    fwd.colorAcc.every((v, c) => near(v, a * one.color[c] * (0.35 + 0.65 * 6))),
    `${fwd.colorAcc}`);
  const iso = pyroVolumeShadeMarch([0.9], [0], { ...one, phaseG: 0, phaseCos: 1 });
  check('phase ratio vs g = 0 is (0.35 + 0.65*hg) / 1',
    near(fwd.colorAcc[0] / iso.colorAcc[0], 0.35 + 0.65 * 6, 1e-9));
  // The temperature term is NOT phase-scaled.
  const withTemp = pyroVolumeShadeMarch([0.9], [2.0], {
    ...one, tempAmount: 0.7, phaseG: 0.5, phaseCos: 1,
  });
  check('temperature term is not phase-scaled',
    withTemp.colorAcc.every((v, c) => near(v,
      a * (one.color[c] * (0.35 + 0.65 * 6) + one.color[c] * 2.0 * 0.7))),
    `${withTemp.colorAcc}`);
  // Back-scatter dims the light-dependent part below the legacy value.
  const back = pyroVolumeShadeMarch([0.9], [0], { ...one, phaseG: 0.5, phaseCos: -1 });
  check('phase back-scatter dims below legacy',
    back.colorAcc[0] < iso.colorAcc[0] && near(back.colorAcc[0], a * 0.8 * (0.35 + 0.65 * (2 / 9))));
}

// ── Pyro shade march: multi-scatter term ───────────────────────
{
  const dens = [0.5, 0.5];
  const temps = [0, 0];
  const ts = [0.8, 0.6];
  const base = { segLen: 2, norm: 1, color: [0.85, 0.5, 0.3], tempAmount: 0 };
  const res = pyroVolumeShadeMarch(dens, temps, {
    ...base, lightTransmittance: ts, selfShadow: true, multiScatter: 1,
  });
  // Independent multiAcc: T0 = 1, then T1 = exp(-0.5*1*2).
  const expectedAcc = 1 * 0.5 * 0.8 * 2 + Math.exp(-1) * 0.5 * 0.6 * 2;
  check('multiAcc accumulates transmittance * dens * Ts * segLen',
    near(res.multiAcc, expectedAcc), `${res.multiAcc} vs ${expectedAcc}`);
  const noMs = pyroVolumeShadeMarch(dens, temps, {
    ...base, lightTransmittance: ts, selfShadow: true, multiScatter: 0,
  });
  check('multi-scatter gain is 1 + ms * coef * color^2 * multiAcc per component',
    res.colorAcc.every((v, c) => near(v / noMs.colorAcc[c],
      1 + 1 * 4.13 * base.color[c] * base.color[c] * expectedAcc, 1e-9)),
    `${res.colorAcc} vs ${noMs.colorAcc}`);
  check('multi-scatter gain differs per component (no luminance collapse)',
    res.colorAcc[0] / noMs.colorAcc[0] > res.colorAcc[1] / noMs.colorAcc[1]
    && res.colorAcc[1] / noMs.colorAcc[1] > res.colorAcc[2] / noMs.colorAcc[2]);

  // Isolated correspondence (form check at the isolated
  // scene's own coefficient, passed explicitly — the product
  // default is the stage-3 calibrated 4.13 since K7-4): coef
  // 0.45, albedo 0.85 (grey), and a march whose multiAcc is
  // 0.08 / (0.45 * 0.85^2) = 0.24609.. must give the isolated
  // scene's measured gain of 1.08.
  const targetAcc = 0.08 / (0.45 * 0.85 * 0.85);
  const isoRes = pyroVolumeShadeMarch([targetAcc], [0], {
    segLen: 1, norm: 1, color: [0.85, 0.85, 0.85], tempAmount: 0,
    lightTransmittance: [1], selfShadow: false, multiScatter: 1,
    multiScatterCoef: 0.45,
  });
  const isoBase = pyroVolumeShadeMarch([targetAcc], [0], {
    segLen: 1, norm: 1, color: [0.85, 0.85, 0.85], tempAmount: 0,
    lightTransmittance: [1], selfShadow: false, multiScatter: 0,
  });
  check('isolated correspondence: multiAcc at the 1.08 point is reproduced',
    near(isoRes.multiAcc, targetAcc), `${isoRes.multiAcc} vs ${targetAcc}`);
  check('isolated correspondence: gain is 1.08 at coef 0.45 / albedo 0.85',
    near(isoRes.colorAcc[0] / isoBase.colorAcc[0], 1.08, 1e-9),
    `${isoRes.colorAcc[0] / isoBase.colorAcc[0]}`);

  // Monotonicity in multiAcc and in the strength key.
  const weaker = pyroVolumeShadeMarch(dens, temps, {
    ...base, lightTransmittance: [0.4, 0.3], selfShadow: true, multiScatter: 1,
  });
  check('gain grows monotonically with multiAcc',
    res.multiAcc > weaker.multiAcc
    && res.colorAcc[0] / noMs.colorAcc[0] > weaker.colorAcc[0] / noMs.colorAcc[0]);
  const doubled = pyroVolumeShadeMarch(dens, temps, {
    ...base, lightTransmittance: ts, selfShadow: true, multiScatter: 2,
  });
  check('gain at strength 2 is 1 + 2 * coef * color^2 * multiAcc',
    near(doubled.colorAcc[0] / noMs.colorAcc[0],
      1 + 2 * 4.13 * 0.85 * 0.85 * expectedAcc, 1e-9));
}

// ── Fog march: legacy reference (current GLSL, transliterated) ──
function legacyFogMarch(samples, o) {
  let accumulated = 0;
  for (const s of samples) {
    const d2 = s.offset.x * s.offset.x + s.offset.y * s.offset.y + s.offset.z * s.offset.z;
    let w = Math.exp(-d2 * 4);
    if (o.selfShadow > 0) {
      w *= fogSelfShadowFactor(s.offset, s.toLight, o.density, o.selfShadow, o.shadowSteps);
    }
    accumulated += w * o.segLen;
  }
  const alpha = (1 - Math.exp(-accumulated * o.density)) * o.opacity;
  return { accumulated, alpha };
}

// A ray through the sphere along +z, centre origin, radius 1:
// sample offsets at z = -0.75 .. 0.75, light above (+y).
const FOG_SAMPLES = [];
for (let i = 0; i < 8; i += 1) {
  const z = -0.75 + i * (1.5 / 7);
  FOG_SAMPLES.push({
    offset: { x: 0.1, y: 0.05, z },
    toLight: { x: 0, y: 1, z: 0 },
    lightCos: 0,
  });
}
const FOG_OPT = { segLen: 0.25, density: 1.4, color: [0.7, 0.65, 0.6], opacity: 0.9 };

{
  const twinA = fogVolumeMarch(FOG_SAMPLES, { ...FOG_OPT });
  const legacyA = legacyFogMarch(FOG_SAMPLES, { ...FOG_OPT, selfShadow: 0, shadowSteps: 4 });
  check('fog march (g=0, ms=0, no shadow) matches legacy exactly',
    twinA.accumulated === legacyA.accumulated && twinA.alpha === legacyA.alpha
    && twinA.msGain === 1 && twinA.color.every((v, c) => v === FOG_OPT.color[c]));

  const twinB = fogVolumeMarch(FOG_SAMPLES, { ...FOG_OPT, selfShadow: 1.2, shadowSteps: 4 });
  const legacyB = legacyFogMarch(FOG_SAMPLES, { ...FOG_OPT, selfShadow: 1.2, shadowSteps: 4 });
  check('fog march (g=0, ms=0, self-shadow 1.2) matches legacy exactly',
    twinB.accumulated === legacyB.accumulated && twinB.alpha === legacyB.alpha,
    `${twinB.accumulated} vs ${legacyB.accumulated}`);
}

// ── Fog march: phase term ──────────────────────────────────────
{
  // One sample at the centre (w = 1 before phase), light
  // straight ahead: accumulated = hg(1, 0.5) * segLen = 6 * segLen.
  const ahead = fogVolumeMarch(
    [{ offset: { x: 0, y: 0, z: 0 }, toLight: { x: 0, y: 0, z: -1 }, lightCos: 1 }],
    { segLen: 0.3, density: 1, color: [1, 1, 1], phaseG: 0.5 },
  );
  check('fog phase forward: accumulated is hg * segLen', near(ahead.accumulated, 6 * 0.3),
    `${ahead.accumulated}`);
  const behind = fogVolumeMarch(
    [{ offset: { x: 0, y: 0, z: 0 }, toLight: { x: 0, y: 0, z: 1 }, lightCos: -1 }],
    { segLen: 0.3, density: 1, color: [1, 1, 1], phaseG: 0.5 },
  );
  check('fog phase back: accumulated is (2/9) * segLen', near(behind.accumulated, (2 / 9) * 0.3));
  check('fog phase modulates alpha too (documented approximation)',
    ahead.alpha > fogVolumeMarch(
      [{ offset: { x: 0, y: 0, z: 0 }, toLight: { x: 0, y: 0, z: -1 }, lightCos: 1 }],
      { segLen: 0.3, density: 1, color: [1, 1, 1], phaseG: 0 },
    ).alpha);
}

// ── Fog march: multi-scatter WRITE gain ────────────────────────
{
  const plain = fogVolumeMarch(FOG_SAMPLES, { ...FOG_OPT });
  const boosted = fogVolumeMarch(FOG_SAMPLES, { ...FOG_OPT, multiScatter: 1 });
  const expectedGain = 1 + 1 * 0.6 * (1 - Math.exp(-plain.accumulated * FOG_OPT.density));
  check('fog WRITE gain is 1 + ms * coef * (1 - exp(-accumulated * density))',
    near(boosted.msGain, expectedGain, 1e-9), `${boosted.msGain} vs ${expectedGain}`);
  check('fog WRITE gain scales colour and leaves alpha untouched',
    boosted.alpha === plain.alpha
    && boosted.color.every((v, c) => near(v, FOG_OPT.color[c] * expectedGain, 1e-9)));
  const stronger = fogVolumeMarch(FOG_SAMPLES, { ...FOG_OPT, multiScatter: 2 });
  check('fog gain grows monotonically with the strength key',
    stronger.msGain > boosted.msGain && boosted.msGain > 1);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
