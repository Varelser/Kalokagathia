// DEM auto quality default-off (2026-12-09, 杉 decision via
// commander): the key gpgpuGrainsDemAutoQuality already exists
// (boolean, UI toggle, catalog entries) — this unit changes ONLY
// its shipped default from true to false, so the automatic
// substep-cap ladder (64→48→32) never engages unless the user
// explicitly turns it on.
//
// Identity checks:
//  - the shipped default config carries the key as false, and a
//    config missing the key normalizes to false (explicit true is
//    preserved);
//  - the DEM plan resolves autoQuality=false from the default
//    config and autoQuality=true with the key on;
//  - a faithful twin of the WebGPU driver consumption
//    (lib/webgpuCompute.ts: cap = autoQuality ? min(maxSubsteps,
//    qualityMaxSubsteps) : maxSubsteps, and the ladder feed is
//    gated on demQualityT0 > 0, which is only set when
//    autoQuality is on) shows: OFF -> the cap stays at the key
//    value under sustained heavy load and the ladder state is
//    never touched; ON -> the ladder descends 64->48->32 under
//    heavy load and climbs back under light load, as before.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.demautoq-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { resolveGrainsDemPlan, grainsDemQualityStep, GRAINS_DEM_QUALITY_LADDER } from './lib/gpgpuGrains.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { DEFAULT_CONFIG, normalizeConfig, resolveGrainsDemPlan, grainsDemQualityStep, GRAINS_DEM_QUALITY_LADDER } = lib;

// --- shipped default ------------------------------------------------
{
  check('shipped default is OFF (DEFAULT_CONFIG)', DEFAULT_CONFIG.gpgpuGrainsDemAutoQuality === false,
    `got ${DEFAULT_CONFIG.gpgpuGrainsDemAutoQuality}`);
  check('missing key normalizes to OFF', normalizeConfig({}).gpgpuGrainsDemAutoQuality === false);
  check('explicit ON survives normalization', normalizeConfig({ gpgpuGrainsDemAutoQuality: true }).gpgpuGrainsDemAutoQuality === true);
  check('explicit OFF survives normalization', normalizeConfig({ gpgpuGrainsDemAutoQuality: false }).gpgpuGrainsDemAutoQuality === false);
}

// --- plan gate -------------------------------------------------------
const demBase = { ...DEFAULT_CONFIG, gpgpuGrainsEnabled: true, gpgpuGrainsDemEnabled: true };
{
  const planDefault = resolveGrainsDemPlan(demBase);
  check('default config: DEM plan active', planDefault.active === true, `reason=${planDefault.inactiveReason}`);
  check('default config: plan autoQuality is false', planDefault.autoQuality === false);
  check('default config: plan maxSubsteps is the key value (64)', planDefault.maxSubsteps === 64,
    `got ${planDefault.maxSubsteps}`);
  const planOn = resolveGrainsDemPlan({ ...demBase, gpgpuGrainsDemAutoQuality: true });
  check('key ON: plan autoQuality is true', planOn.autoQuality === true);
  check('key ON: plan maxSubsteps unchanged (64)', planOn.maxSubsteps === 64);
}

// --- driver twin (webgpuCompute.ts consumption) ----------------------
// State mirrors the driver's quality fields; per frame the driver
// measures only when autoQuality is on (demQualityT0 stays 0 when
// off, so the ladder feed block never runs), then applies the cap.
const driveFrames = (autoQuality, emaMs, frames, keyMax = 64) => {
  const ds = { qualityIndex: 0, qualityFramesPast: 0, qualityMaxSubsteps: GRAINS_DEM_QUALITY_LADDER[0] };
  const caps = [];
  for (let f = 0; f < frames; f += 1) {
    const demQualityT0 = autoQuality ? 1 : 0; // performance.now() stand-in: >0 only when on
    if (demQualityT0 > 0) {
      const stepQ = grainsDemQualityStep(ds.qualityIndex, emaMs, ds.qualityFramesPast, keyMax);
      ds.qualityIndex = stepQ.ladderIndex;
      ds.qualityFramesPast = stepQ.framesPast;
      ds.qualityMaxSubsteps = stepQ.maxSubsteps;
    }
    caps.push(autoQuality ? Math.min(keyMax, ds.qualityMaxSubsteps) : keyMax);
  }
  return { caps, ds };
};
{
  // OFF under sustained heavy load (EMA 30ms > 20ms down-threshold):
  // the cap must never move and the ladder state must stay pristine.
  const off = driveFrames(false, 30, 300);
  check('OFF + heavy load: cap stays 64 for all 300 frames', off.caps.every((c) => c === 64));
  check('OFF + heavy load: ladder state untouched', off.ds.qualityIndex === 0 && off.ds.qualityFramesPast === 0 && off.ds.qualityMaxSubsteps === 64);

  // ON under the same load: the ladder descends 64 -> 48 -> 32 as before.
  const on = driveFrames(true, 30, 300);
  check('ON + heavy load: ladder reaches the bottom rung (32)', on.ds.qualityMaxSubsteps === 32,
    `got ${on.ds.qualityMaxSubsteps}`);
  check('ON + heavy load: cap follows the ladder down to 32', on.caps[on.caps.length - 1] === 32);
  check('ON + heavy load: cap passed through 48 on the way down', on.caps.includes(48));

  // ON under light load from the bottom rung: climbs back to 64.
  const back = (() => {
    const ds = { qualityIndex: 2, qualityFramesPast: 0, qualityMaxSubsteps: 32 };
    for (let f = 0; f < 200; f += 1) {
      const stepQ = grainsDemQualityStep(ds.qualityIndex, 5, ds.qualityFramesPast, 64);
      ds.qualityIndex = stepQ.ladderIndex;
      ds.qualityFramesPast = stepQ.framesPast;
      ds.qualityMaxSubsteps = stepQ.maxSubsteps;
    }
    return ds;
  })();
  check('ON + light load: ladder climbs back to 64', back.qualityMaxSubsteps === 64 && back.qualityIndex === 0,
    `got ${back.qualityMaxSubsteps}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
