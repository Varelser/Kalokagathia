// B-REM-1 dedicated test: the velocity texture-unit
// priority downgrade (defect B remainder, 2026-12-06).
// Pins:
//  (a) velocitySamplerCensus equals the built fragment's
//      actual sampler declaration count across the option
//      space (the census cannot drift from the builder).
//  (b) At the 16-unit floor the resolver drops the standing
//      additions in the decided priority order (fx ->
//      crowdBehavior -> spawnKin -> ocean -> flow -> column
//      -> live) until the fragment fits, and drops nothing
//      when it already fits.
//  (c) The emitter list's column is never dropped.
//  (d) Above the floor, or while the unit count is unknown,
//      the options pass through unchanged.
//  (e) The notice store mirrors the dropped classes.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.brem1-bundle-${process.pid}.mjs`);
await build({
  stdin: {
    contents: `
      export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { velocitySamplerCensus, resolveVelocityUnitDowngrade, VELOCITY_DOWNGRADE_PRIORITY } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { setVelocityUnitDowngrade, getVelocityUnitDowngradeState, velocityUnitDowngradeNotice } from './lib/velocityUnitDowngrade.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

let failures = 0;
const check = (name, cond) => {
  if (cond) { console.log(`PASS: ${name}`); }
  else { failures += 1; console.log(`FAIL: ${name}`); }
};
const count = (frag) => (frag.match(/uniform\s+sampler(?:2D|3D)\s+\w+\s*;/g) || []).length;
const census = M.velocitySamplerCensus;
const resolve = M.resolveVelocityUnitDowngrade;

// --- (a) census == built count over the option grid ------
const CLASS_OPTS = ['ruleVelEffects', 'flowForce', 'particleRulesLive', 'fieldInstances', 'spawnKin', 'crowdBehavior', 'ocean'];
const GIVEBACK_SETS = [
  {},
  { meshSdfSamplerReturned: true, fluidSamplerReturned: true, flipBaseSamplerReturned: true, pyroGridSamplerReturned: true, rigidCellSamplerReturned: true, rigidBodySamplerReturned: true },
  { meshSdfSamplerReturned: true, pyroGridSamplerReturned: true },
  { fluidSamplerReturned: true, flipBaseSamplerReturned: true, rigidCellSamplerReturned: true },
];
let gridChecked = 0;
let gridMismatch = 0;
for (const gb of GIVEBACK_SETS) {
  for (let mask = 0; mask < 128; mask++) {
    const opts = { ...gb };
    CLASS_OPTS.forEach((k, i) => { if (mask & (1 << i)) opts[k] = true; });
    for (const extra of [{}, { mergedSupply: true }, { grainsFullScan: true }, { nbodyPhysics: true }, { emitterList: true, fieldInstances: false }, { liveSamplerReturned: true }]) {
      const o = { ...opts, ...extra };
      const built = count(M.buildVelocityFragment('', undefined, o));
      if (census(o) !== built) { gridMismatch += 1; if (gridMismatch <= 3) console.log('  mismatch', JSON.stringify(o), 'census', census(o), 'built', built); }
      gridChecked += 1;
    }
  }
}
check(`a census matches the built fragment across the grid (${gridChecked} combos)`, gridMismatch === 0);

// --- (b) resolver at the floor ----------------------------
const TYPICAL_GB = GIVEBACK_SETS[1];
let fitFails = 0;
let orderFails = 0;
let noopFails = 0;
for (let mask = 0; mask < 128; mask++) {
  const opts = { ...TYPICAL_GB };
  CLASS_OPTS.forEach((k, i) => { if (mask & (1 << i)) opts[k] = true; });
  const before = census(opts);
  const { options: out, dropped } = resolve(opts, 16);
  if (before <= 16) {
    if (dropped.length !== 0 || JSON.stringify(out) !== JSON.stringify(opts)) noopFails += 1;
  } else {
    if (census(out) > 16) fitFails += 1;
    // dropped must be a subsequence of the priority order
    const idx = dropped.map((d) => M.VELOCITY_DOWNGRADE_PRIORITY.indexOf(d));
    for (let i = 1; i < idx.length; i++) if (idx[i] <= idx[i - 1]) orderFails += 1;
  }
}
check('b1 every over-floor combination fits after the downgrade (typical give-backs)', fitFails === 0);
check('b2 drops follow the decided priority order', orderFails === 0);
check('b3 combinations already at or under the floor are untouched', noopFails === 0);

{ // R4's own case, no give-backs: flow + fx must drop fx.
  const { options: out, dropped } = resolve({ flowForce: true, ruleVelEffects: true, particleRulesLive: true }, 16);
  check('b4 flow + fx drops fx first', dropped[0] === 'fx' && out.ruleVelEffects === false && census(out) <= 16);
}
{ // The second-stage trio with no give-backs at all: one
  // drop suffices (the slope give-back stays taken).
  const { options: out, dropped } = resolve({ spawnKin: true, crowdBehavior: true, ocean: true }, 16);
  check('b5 spawnKin + crowdBehavior + ocean fits by dropping crowdBehavior alone',
    census(out) === 16 && dropped.join(',') === 'crowdBehavior');
}
{ // Kitchen sink: the droppable classes drop in order;
  // live is NOT dropped at the end because dropping it
  // would hand the slope give-back back (its sampler is
  // paid by that give-back), so the count would not move —
  // the strict-reduction guard keeps it. The residual 17
  // (grains + nbody, outside the decided list) is the
  // recorded remainder.
  const sink = {
    ruleVelEffects: true, flowForce: true, particleRulesLive: true, fieldInstances: true,
    spawnKin: true, crowdBehavior: true, ocean: true, grainsFullScan: true, nbodyPhysics: true,
  };
  const { options: out, dropped } = resolve(sink, 16);
  check('b6 kitchen sink drops in priority order until nothing reduces the count',
    dropped.join(',') === 'fx,crowdBehavior,spawnKin,ocean,flow,column');
  check('b6b kitchen sink residual is 17 with live kept by the strict-reduction guard',
    census(out) === 17 && out.particleRulesLive === true && out.grainsFullScan === true && out.nbodyPhysics === true);
}

// --- (c) the emitter list exemption -----------------------
{
  const opts = { ...TYPICAL_GB, emitterList: true, spawnKin: true, crowdBehavior: true, ocean: true, flowForce: true, ruleVelEffects: true, particleRulesLive: true };
  const { options: out, dropped } = resolve(opts, 16);
  check('c emitter list is never dropped', out.emitterList === true && !dropped.includes('column'));
}

// --- (d) pass-through above the floor / unknown -----------
{
  const opts = { flowForce: true, ruleVelEffects: true, particleRulesLive: true, fieldInstances: true, spawnKin: true };
  const a = resolve(opts, null);
  const b = resolve(opts, 32);
  check('d unknown or above-floor unit counts leave the options unchanged',
    a.dropped.length === 0 && b.dropped.length === 0
    && JSON.stringify(a.options) === JSON.stringify(opts)
    && JSON.stringify(b.options) === JSON.stringify(opts));
}

// --- (e) the notice store ---------------------------------
{
  M.setVelocityUnitDowngrade([]);
  const off = M.getVelocityUnitDowngradeState();
  M.setVelocityUnitDowngrade(['fx', 'ocean']);
  const on = M.getVelocityUnitDowngradeState();
  const text = M.velocityUnitDowngradeNotice(on);
  check('e notice store mirrors the dropped classes',
    off.active === false && on.active === true && on.dropped.join(',') === 'fx,ocean'
    && text.includes('ルール速度効果') && text.includes('海洋'));
  M.setVelocityUnitDowngrade([]);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
