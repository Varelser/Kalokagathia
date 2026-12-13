// FIX-SPEC-QUIET-DETECT dedicated test (#241).
//
// The unit closes F8 of the CAND43 speculation design
// review: the scene's recordChanged expression — the feed
// for SpecPremiseMonitor's input-quiet counter — counted
// the posTex / velTex identities as a change. Those are
// the ping-pong targets and swap every frame while the sim
// steps, so the quiet counter was reset on effectively
// every frame and the 'input-quiet' suspension (design
// §3.7: no input for a while -> nothing to predict) could
// never engage. The fix removes the two identity terms
// from the scene-side change definition (bake / src2 /
// ageDenom / radiusDenom remain) and records the reason in
// a comment at the site. The record itself still carries
// posTex / velTex, and prediction / collation are
// untouched.
//
// This test bundles lib/gpgpuSpeculation.ts with esbuild
// (the cand43-spec-core pattern) and pins:
//   1. the monitor contract the fix relies on — a
//      sustained recordChanged=false feed accumulates the
//      quiet counter up to the 'input-quiet' suspension at
//      exactly SPEC_QUIET_FRAMES (value unchanged, 240),
//      and a single true feed resets it;
//   2. the record's other consumers are unchanged — the
//      hold prediction keeps the posTex / velTex
//      identities, and collation still compares them under
//      the read-set gates;
//   3. the scene source pins — the recordChanged
//      expression contains no posTex / velTex term and
//      keeps the bake / src2 / ageDenom / radiusDenom terms
//      and the !prevRecord first-frame handling, the F8
//      comment is present, frameRecord still carries both
//      textures from the ping-pong outputs, and the
//      observeFrame feed is intact and unique;
//   4. the lib surface is unchanged — the observeFrame
//      signature and the SPEC_QUIET_FRAMES = 240 literal.
//
// Run from the project root:
//   node scripts/fix-spec-quiet-detect.test.mjs

import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const outDir = mkdtempSync(join(tmpdir(), 'fix-spec-quiet-detect-'));
const outfile = join(outDir, 'gpgpuSpeculation.mjs');
buildSync({
  entryPoints: ['lib/gpgpuSpeculation.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const spec = await import(pathToFileURL(outfile).href);
const {
  SpecPremiseMonitor,
  collateSpeculation,
  predictNextSpecRecord,
  SPEC_IDLE_MIN_SAMPLES,
  SPEC_QUIET_FRAMES,
} = spec;

// --- 1. Monitor quiet contract -------------------------------
eq('SPEC_QUIET_FRAMES is still 240', SPEC_QUIET_FRAMES, 240);
{
  const m = new SpecPremiseMonitor();
  // Warm the idle window with changing frames.
  for (let i = 0; i < SPEC_IDLE_MIN_SAMPLES; i += 1) m.observeFrame(5, true);
  // One short of the quiet threshold: not yet suspended.
  for (let i = 0; i < SPEC_QUIET_FRAMES - 1; i += 1) m.observeFrame(5, false);
  check('quiet below threshold does not suspend', m.canSpeculate(0, 0, 1).ok === true);
  // The threshold frame engages the suspension. Under the
  // fixed change definition this is the feed a stepping sim
  // with stable bake / parameters now produces, because the
  // per-frame ping-pong swaps no longer read as changes.
  m.observeFrame(5, false);
  eq('sustained quiet feed suspends as input-quiet', m.canSpeculate(0, 0, 1).reason, 'input-quiet');
  // A single real change (bake / src2 / denominator) resets.
  m.observeFrame(5, true);
  check('a change resumes speculation', m.canSpeculate(0, 0, 1).ok === true);
}

// --- 2. Prediction / collation still use both textures -------
const bakeA = { id: 'bakeA' };
const posA = { id: 'posA' };
const posB = { id: 'posB' };
const velA = { id: 'velA' };
const velB = { id: 'velB' };
const base = { dt: 1 / 60, t: 2.5, bake: bakeA, src2: null, posTex: posA, velTex: velA, ageDenom: 10, radiusDenom: 2 };
const predicted = predictNextSpecRecord(base);
check('prediction holds posTex identity', predicted.posTex === posA);
check('prediction holds velTex identity', predicted.velTex === velA);
const full = { time: true, src2: true, pos: true, vel: true, ageDenom: true, radiusDenom: true, den: false, agg: false };
check('posTex change misses when read (collation unchanged)', collateSpeculation(base, { ...base, posTex: posB }, full).hit === false);
check('velTex change misses when read (collation unchanged)', collateSpeculation(base, { ...base, velTex: velB }, full).hit === false);
const noPosVel = { ...full, pos: false, vel: false };
check('posTex/velTex changes are invisible when not read', collateSpeculation(base, { ...base, posTex: posB, velTex: velB }, noPosVel).hit === true);

// --- 3. Scene source pins -------------------------------------
const sceneSrc = readFileSync('components/sceneGpgpuSystem.tsx', 'utf8');
{
  const anchor = sceneSrc.indexOf('const prevRecord = specPrevRecordRef.current;');
  const start = anchor >= 0 ? sceneSrc.indexOf('const recordChanged =', anchor) : -1;
  const end = start >= 0 ? sceneSrc.indexOf(';', start) : -1;
  const expr = start >= 0 ? sceneSrc.slice(start, end) : '';
  check('recordChanged expression found', expr.length > 0);
  check('recordChanged keeps !prevRecord first-frame handling', expr.startsWith('const recordChanged = !prevRecord'));
  check('recordChanged has no posTex term', !expr.includes('posTex'));
  check('recordChanged has no velTex term', !expr.includes('velTex'));
  check('recordChanged keeps the bake term', expr.includes('prevRecord.bake !== frameRecord.bake'));
  check('recordChanged keeps the src2 term', expr.includes('prevRecord.src2 !== frameRecord.src2'));
  check('recordChanged keeps the ageDenom term', expr.includes('prevRecord.ageDenom !== frameRecord.ageDenom'));
  check('recordChanged keeps the radiusDenom term', expr.includes('prevRecord.radiusDenom !== frameRecord.radiusDenom'));
}
check('F8 reason comment is present at the site', sceneSrc.includes('Input-quiet change definition (FIX-SPEC-QUIET-DETECT,'));
{
  const frStart = sceneSrc.indexOf('const frameRecord: SpecInputRecord = {');
  const frEnd = frStart >= 0 ? sceneSrc.indexOf('};', frStart) : -1;
  const frBlock = frStart >= 0 ? sceneSrc.slice(frStart, frEnd) : '';
  check('frameRecord still carries posTex from the ping-pong output', frBlock.includes('posTex: posOut.texture,'));
  check('frameRecord still carries velTex from the ping-pong output', frBlock.includes('velTex: velOut.texture,'));
}
eq('observeFrame feed is intact and unique',
  sceneSrc.split('monitor.observeFrame(delta * 1000 - busyMs, recordChanged);').length - 1, 1);
eq('recordChanged is defined exactly once',
  sceneSrc.split('const recordChanged =').length - 1, 1);

// --- 4. Lib surface pins ---------------------------------------
const libSrc = readFileSync('lib/gpgpuSpeculation.ts', 'utf8');
check('observeFrame signature unchanged', libSrc.includes('observeFrame(idleMs: number | null, recordChanged: boolean)'));
check('SPEC_QUIET_FRAMES literal unchanged', libSrc.includes('export const SPEC_QUIET_FRAMES = 240;'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
