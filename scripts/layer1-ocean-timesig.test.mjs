// PERF37 — ocean time-signature reuse: while the spectrum
// stands and the scene time equals the last supplied time,
// the live supply skips the field regeneration, because the
// field is a pure function of (spectrum, time) and a
// regeneration would produce byte-identical data.
//
// The test drives a faithful copy of the scene loop's
// supply block (components/sceneGpgpuSystem.tsx) in two
// strategies — legacy (regenerate on every cadence frame)
// and gated (oceanSupplyDue) — through the real registry,
// and requires the registered texture data and the display
// heights to be byte-identical after every frame, in
// frozen-time, advancing-time, mixed and spectrum-change
// scenes. A source check then pins the scene loop itself
// to the gated form, so the copy cannot drift from the
// product code unnoticed.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.ot-entry-${process.pid}.ts`);
const BUNDLE = join(ROOT, 'scripts', `.ot-bundle-${process.pid}.mjs`);
writeFileSync(ENTRY, `
export { buildOceanSpectrum, createOceanSupplyScratch, oceanHeightFieldAt, packOceanTextureData, oceanSupplySignature, oceanSupplyDue, OCEAN_SUPPLY_CADENCE } from ${JSON.stringify(join(ROOT, 'lib/gpgpuOcean.ts'))};
export { registerOceanSupply, clearOceanSupply, getOceanTexture, getOceanDisplayField } from ${JSON.stringify(join(ROOT, 'lib/gpgpuOceanSupply.ts'))};
export { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };
const sameBytes = (a, b) => {
  if (a === null || b === null) return a === b;
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
};

const cfgFor = (params) => ({
  ...M.APP_STATE_DEFAULT_GPGPU,
  gpgpuOceanEnabled: true,
  gpgpuOceanWindSpeed: params.windSpeed,
  gpgpuOceanWindDirection: params.windDirectionDeg,
  gpgpuOceanWaveHeight: params.waveHeight,
  gpgpuOceanGridSize: params.size,
  gpgpuOceanExtent: params.extent,
  gpgpuSeed: params.seed,
});

// A faithful copy of the scene loop's supply block, with
// the gate switchable so the legacy strategy runs through
// the same code path minus the due check.
function makeSupplyLoop(gated) {
  let state = null;
  let regenerations = 0;
  return {
    get regenerations() { return regenerations; },
    frame(params, t) {
      const sig = M.oceanSupplySignature(params);
      if (!state || state.signature !== sig) {
        state = {
          signature: sig,
          spectrum: M.buildOceanSpectrum(params),
          scratch: M.createOceanSupplyScratch(params.size),
          frame: 0,
          suppliedTime: null,
        };
      }
      if (state.spectrum && state.frame % M.OCEAN_SUPPLY_CADENCE === 0
        && (!gated || M.oceanSupplyDue(state.suppliedTime, t))) {
        const field = M.oceanHeightFieldAt(state.spectrum, t, state.scratch);
        const packed = M.packOceanTextureData(state.spectrum, field, state.scratch);
        M.registerOceanSupply(packed.data, field, packed.size);
        state.suppliedTime = t;
        regenerations++;
      }
      state.frame += 1;
      const cfg = cfgFor(params);
      const tex = M.getOceanTexture(cfg);
      const disp = M.getOceanDisplayField(cfg);
      return {
        tex: tex ? Float32Array.from(tex.image.data) : null,
        heights: disp ? Float32Array.from(disp.heights) : null,
      };
    },
  };
}

function runScenario(gated, frames) {
  M.clearOceanSupply();
  const loop = makeSupplyLoop(gated);
  const snaps = frames.map((f) => loop.frame(f.params, f.t));
  const regenerations = loop.regenerations;
  M.clearOceanSupply();
  return { snaps, regenerations };
}

function checkScenario(name, frames, expectedGatedRegen) {
  const base = runScenario(false, frames);
  const gated = runScenario(true, frames);
  let identical = base.snaps.length === gated.snaps.length;
  for (let i = 0; i < base.snaps.length && identical; i++) {
    identical = sameBytes(base.snaps[i].tex, gated.snaps[i].tex) && sameBytes(base.snaps[i].heights, gated.snaps[i].heights);
  }
  ok(identical, `${name}: registered texture + display heights byte-identical after every frame`);
  ok(gated.regenerations === expectedGatedRegen, `${name}: gated regeneration count`, `got ${gated.regenerations}, want ${expectedGatedRegen} (legacy ${base.regenerations})`);
  return { base, gated };
}

const P = { size: 64, extent: 20, windSpeed: 10, windDirectionDeg: 0, waveHeight: 0.5, seed: 7 };
const P2 = { ...P, windSpeed: 12 };

// The gate predicate itself.
ok(M.oceanSupplyDue(null, 0) === true, 'due before the first supply');
ok(M.oceanSupplyDue(1.25, 1.25) === false, 'not due at the supplied time');
ok(M.oceanSupplyDue(0, 0) === false, 'not due at t = 0 supplied');
ok(M.oceanSupplyDue(1.25, 1.2500001) === true, 'due at any other time, however close');
ok(M.oceanSupplyDue(1.25, NaN) === true, 'a NaN time is always due (legacy behaviour)');

// The premise of the skip: the field at a time is
// byte-identical across calls, also with the shared
// scratch interleaved with other times (no state leaks
// through the reused arrays).
{
  const spectrum = M.buildOceanSpectrum(P);
  const scratch = M.createOceanSupplyScratch(P.size);
  const fresh = M.oceanHeightFieldAt(spectrum, 1.25);
  const viaScratch1 = Float32Array.from(M.oceanHeightFieldAt(spectrum, 1.25, scratch));
  M.oceanHeightFieldAt(spectrum, 9.5, scratch);
  const viaScratch2 = Float32Array.from(M.oceanHeightFieldAt(spectrum, 1.25, scratch));
  ok(sameBytes(fresh, viaScratch1) && sameBytes(fresh, viaScratch2), 'the field at a time is byte-identical with and without the shared scratch');
  const other = M.oceanHeightFieldAt(spectrum, 9.5);
  ok(!sameBytes(fresh, other), 'a different time really is a different field (the gate is not vacuous)');
}

// Frozen time: the leak itself. Legacy pays a regeneration
// every cadence frame (60 in 120 frames); gated pays one.
checkScenario('frozen time', Array.from({ length: 120 }, () => ({ params: P, t: 1.25 })), 1);

// Advancing time: nothing to skip — every cadence frame
// regenerates in both strategies.
checkScenario('advancing time', Array.from({ length: 120 }, (_, f) => ({ params: P, t: f / 60 })), 60);

// Mixed: freeze, advance, freeze at the new time, seek
// backwards. Gated regenerations: 1 (first cadence frame)
// + 14 (advancing cadence frames — the segment's first
// cadence frame still sits at the frozen time 0.5, so it
// is skipped too) + 1 (first cadence frame at the new
// frozen time) + 1 (the seek) = 17.
{
  const frames = [];
  for (let f = 0; f < 30; f++) frames.push({ params: P, t: 0.5 });
  for (let f = 30; f < 60; f++) frames.push({ params: P, t: 0.5 + (f - 30) / 60 });
  for (let f = 60; f < 90; f++) frames.push({ params: P, t: 0.5 + 29 / 60 });
  for (let f = 90; f < 120; f++) frames.push({ params: P, t: 0.25 });
  checkScenario('freeze / advance / freeze / seek back', frames, 17);
}

// Spectrum change under a frozen time: the rebuilt state
// resets the supplied time, so each spectrum supplies once.
checkScenario('spectrum change at a frozen time', [
  ...Array.from({ length: 60 }, () => ({ params: P, t: 1.25 })),
  ...Array.from({ length: 60 }, () => ({ params: P2, t: 1.25 })),
], 2);

// The scene loop itself is wired to the gate (source
// census, the same style as the other layer-1 checks).
{
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  ok(scene.includes('oceanSupplyDue(oceanSupply.suppliedTime, timeRef.current)'), 'the scene supply is gated on oceanSupplyDue');
  ok(scene.includes('oceanSupply.suppliedTime = timeRef.current;'), 'the scene records the supplied time after registering');
  ok(/suppliedTime: null/.test(scene), 'a rebuilt spectrum starts with no supplied time');
  const lib = readFileSync(join(ROOT, 'lib/gpgpuOcean.ts'), 'utf8');
  ok(lib.includes('export function oceanSupplyDue('), 'the gate predicate lives in lib/gpgpuOcean.ts');
}

console.log(`layer1-ocean-timesig: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
