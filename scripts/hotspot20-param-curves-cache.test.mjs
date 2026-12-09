// HOTSPOT-20 unit tests: the memoized resolveParamCurves must
// return bit-identical values, hand out fresh result objects on
// every call, and stay correct under caller mutation of earlier
// results, document alternation, and cache eviction.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}
const bits = (x) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, x); return b.getBigUint64(0); };

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PC = await loadFile('lib/gpgpuParamCurves.ts');
const CA = await loadFile('lib/gpgpuCurveAssets.ts');

const curve = {
  name: 'swell', closed: false,
  anchors: [
    { p: [10, 4, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [5, 2, 0], in: [0, 0, 0], out: [0, 0, 0] },
  ],
};
const assets = CA.serializeCurveAsset({ v: 1, curves: [curve] });
const doc = JSON.stringify({ tracks: [{ param: 'gpgpuBoidsAlignment', curve: 'swell', timeStart: 0, timeEnd: 10 }] });
const config = { gpgpuParamCurves: doc, gpgpuCurveAssets: assets, gpgpuBoidsAlignment: 1.25 };

// Known values from the existing param-curves test.
check('mid-window value matches the uncached law', PC.resolveParamCurves(config, 5).config.gpgpuBoidsAlignment === 2);
check('window start / end values', PC.resolveParamCurves(config, 0).config.gpgpuBoidsAlignment === 0
  && PC.resolveParamCurves(config, 30).config.gpgpuBoidsAlignment === 4);

// Bit-identical across 200 repeated (cache-hit) calls.
let allSame = true;
const expectBits = bits(PC.resolveParamCurves(config, 3.7).config.gpgpuBoidsAlignment);
for (let i = 0; i < 200; i++) {
  if (bits(PC.resolveParamCurves(config, 3.7).config.gpgpuBoidsAlignment) !== expectBits) allSame = false;
}
check('200 cache-hit calls are bit-identical', allSame);

// Fresh result objects per call.
const r1 = PC.resolveParamCurves(config, 5);
const r2 = PC.resolveParamCurves(config, 5);
check('each call returns fresh config/applied/problems objects',
  r1.config !== r2.config && r1.applied !== r2.applied && r1.problems !== r2.problems
  && r1.applied[0] !== r2.applied[0]);

// Caller mutation of a returned result must not poison later calls.
r1.config.gpgpuBoidsAlignment = -999;
r1.applied[0].value = -999;
r1.applied.push({ param: 'bogus', value: 0 });
r1.problems.push({ param: 'bogus', reason: 'curve-empty' });
const r3 = PC.resolveParamCurves(config, 5);
check('mutating a returned result does not affect later calls',
  r3.config.gpgpuBoidsAlignment === 2 && r3.applied.length === 1 && r3.applied[0].value === 2 && r3.problems.length === 0);

// Mutating the array returned by the exported parseParamCurves
// must not affect resolution (the cache holds its own parse).
const external = PC.parseParamCurves(doc);
external[0].timeEnd = 99999;
check('mutating an external parse result does not affect resolution',
  PC.resolveParamCurves(config, 5).config.gpgpuBoidsAlignment === 2);

// The source config is never mutated.
check('source config not mutated', config.gpgpuBoidsAlignment === 1.25);

// Alternating documents stay distinct and correct.
const docB = JSON.stringify({ tracks: [{ param: 'gpgpuBoidsAlignment', curve: 'swell', timeStart: 0, timeEnd: 20 }] });
const configB = { ...config, gpgpuParamCurves: docB };
let altOk = true;
for (let i = 0; i < 50; i++) {
  if (PC.resolveParamCurves(config, 5).config.gpgpuBoidsAlignment !== 2) altOk = false;
  if (PC.resolveParamCurves(configB, 5).config.gpgpuBoidsAlignment !== 1) altOk = false;
}
check('alternating documents resolve correctly (no cross-contamination)', altOk);

// More distinct documents than the cache bound: still correct.
let evictOk = true;
for (let d = 0; d < 20; d++) {
  const dd = JSON.stringify({ tracks: [{ param: 'gpgpuBoidsAlignment', curve: 'swell', timeStart: 0, timeEnd: 10 + d }] });
  const cc = { ...config, gpgpuParamCurves: dd };
  const v = PC.resolveParamCurves(cc, 5).config.gpgpuBoidsAlignment;
  const direct = PC.evaluateCurveFunction(curve, 5 / (10 + d));
  const entry = PC.paramCurveTarget('gpgpuBoidsAlignment');
  const clamped = Math.min(entry.max, Math.max(entry.min, direct));
  if (bits(v) !== bits(clamped)) evictOk = false;
}
check('eviction beyond the cache bound stays correct', evictOk);
check('original document still correct after eviction churn',
  PC.resolveParamCurves(config, 5).config.gpgpuBoidsAlignment === 2);

// Untracked scenes keep the identity guarantee.
const untracked = { gpgpuParamCurves: '', gpgpuCurveAssets: assets, gpgpuBoidsAlignment: 3 };
check('no tracks returns the same object', PC.resolveParamCurves(untracked, 5).config === untracked);

// Missing curve still reports the problem, repeatedly.
const missing = { ...config, gpgpuCurveAssets: '' };
check('missing curve problem is stable across cache hits',
  PC.resolveParamCurves(missing, 5).problems[0]?.reason === 'curve-not-found'
  && PC.resolveParamCurves(missing, 5).problems[0]?.reason === 'curve-not-found'
  && PC.resolveParamCurves(missing, 5).config.gpgpuBoidsAlignment === 1.25);

console.log(`\nhotspot20-param-curves-cache: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
