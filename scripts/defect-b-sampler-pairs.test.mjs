// Defect B regression pin (2026-12-01): the sampler-adding
// velocity variants pay for their sampler with the SAME
// spawn-order give-back, so two additions standing together
// measured 17 texture units and failed program validation
// on a 16-unit GPU — the flow + live pair was the confirmed
// case (column-11 item 1: shader error, all velocities
// zero). The additions are the flow sampler, the live
// sampler, and the column sampler (the five column variants
// SHARE it, so column pairs were always 16), plus the
// merged supply, which folds the live and column additions
// into one. The slope give-back (ETC-SAMPLER R2) is the
// ladder's second rung; it is now taken compositionally
// (velocitySlopeSamplerReturned) whenever the spawn-order
// give-back cannot pay alone — and only then, because the
// derived slope form is not byte-identical to the stock
// read. This test censuses every single and pair, pins the
// singles' pre-fix counts (the fix must not move them),
// pins that column pairs keep the stock slope sampler, and
// pins the documented remainder: three unfolded additions
// still measure 17 even with both give-backs (a further
// rung or a resolution downgrade is a separate decision).
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'defect-b-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { velocitySlopeSamplerReturned } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const count = (frag) => (frag.match(/uniform\s+sampler(?:2D|3D)\s+\w+\s*;/g) || []).length;
const frag = (opts) => M.buildVelocityFragment('', undefined, opts);

const ADDING = {
  flow: { flowForce: true },
  live: { particleRulesLive: true },
  fieldInst: { fieldInstances: true },
  pathAssets: { pathAssets: true },
  crowdPath: { crowdPathAssets: true },
  emitterList: { emitterList: true },
  pathFollow: { pathFollow: true },
};
const names = Object.keys(ADDING);

// -- singles keep their pre-fix counts -----------------------------------------
check('stock is 16', count(frag({})) === 16, `got ${count(frag({}))}`);
for (const n of names) {
  check(`single ${n} is 16`, count(frag(ADDING[n])) === 16, `got ${count(frag(ADDING[n]))}`);
}
check('single fx is 15 (it pre-pays both give-backs)',
  count(frag({ ruleVelEffects: true })) === 15);

// -- every pair is inside the floor --------------------------------------------
for (let i = 0; i < names.length; i++) {
  for (let j = i + 1; j < names.length; j++) {
    const opts = { ...ADDING[names[i]], ...ADDING[names[j]] };
    check(`pair ${names[i]}+${names[j]} is 16`, count(frag(opts)) === 16,
      `got ${count(frag(opts))}`);
  }
}
// fx pairs: fx pre-pays the slope give-back, so one more
// addition still fits.
for (const n of names) {
  const opts = { ruleVelEffects: true, ...ADDING[n] };
  check(`pair fx+${n} is 16`, count(frag(opts)) === 16, `got ${count(frag(opts))}`);
}

// -- the confirmed case, in detail ----------------------------------------------
const flowLive = frag({ flowForce: true, particleRulesLive: true });
check('flow+live drops the slope sampler', !flowLive.includes('uniform sampler2D uSlopeTex;'));
check('flow+live carries the R2 give-back note', flowLive.includes('uSlopeTex returned'));
check('flow+live slope chunk is the derived form',
  flowLive.includes('Terrain slope flow, derived form') && !flowLive.includes('texture2D(uSlopeTex'));
const flowOnly = frag({ flowForce: true });
check('flow alone keeps the stock slope sampler',
  flowOnly.includes('uniform sampler2D uSlopeTex;'));
const liveOnly = frag({ particleRulesLive: true });
check('live alone keeps the stock slope sampler',
  liveOnly.includes('uniform sampler2D uSlopeTex;'));

// -- column pairs share one sampler: no give-back needed -------------------------
const colPair = frag({ fieldInstances: true, pathAssets: true });
check('a column pair is 16 without the slope give-back',
  count(colPair) === 16 && colPair.includes('uniform sampler2D uSlopeTex;'),
  `got ${count(colPair)}`);
const colTriple = frag({ fieldInstances: true, pathAssets: true, crowdPathAssets: true, emitterList: true, pathFollow: true });
check('all five column variants together are still one addition (16, stock slope)',
  count(colTriple) === 16 && colTriple.includes('uniform sampler2D uSlopeTex;'),
  `got ${count(colTriple)}`);
// The merged supply folds live + column into one sampler:
// the production form of live + column needs no give-back.
const merged = frag({ particleRulesLive: true, fieldInstances: true, mergedSupply: true });
check('live + column under the merged supply is 16 with the stock slope',
  count(merged) === 16 && merged.includes('uniform sampler2D uSlopeTex;'),
  `got ${count(merged)}`);
const flowMerged = frag({ flowForce: true, particleRulesLive: true, fieldInstances: true, mergedSupply: true });
check('flow + live + column under the merged supply fits via the give-back (16)',
  count(flowMerged) === 16, `got ${count(flowMerged)}`);

// -- the predicate itself ---------------------------------------------------------
check('predicate: no variant, no give-back', M.velocitySlopeSamplerReturned({}) === false);
check('predicate: one addition, no give-back',
  M.velocitySlopeSamplerReturned({ flowForce: true }) === false);
check('predicate: two additions take the give-back',
  M.velocitySlopeSamplerReturned({ flowForce: true, particleRulesLive: true }) === true);
check('predicate: two column variants are one addition, no give-back',
  M.velocitySlopeSamplerReturned({ fieldInstances: true, pathAssets: true }) === false);
check('predicate: the merged supply folds live + column to one addition',
  M.velocitySlopeSamplerReturned({ particleRulesLive: true, fieldInstances: true, mergedSupply: true }) === false);
check('predicate: fx always takes the give-back',
  M.velocitySlopeSamplerReturned({ ruleVelEffects: true }) === true);

// -- documented remainder ---------------------------------------------------------
check('remainder: three additions still measure 17 (known, needs a further rung)',
  count(frag({ flowForce: true, particleRulesLive: true, fieldInstances: true })) === 17);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
