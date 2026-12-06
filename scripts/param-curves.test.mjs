// Dedicated tests for F1 PARAM-KEYFRAME: the track
// document, the curve-as-function evaluation, and the
// frame-time resolution point.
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
const near = (a, b) => Math.abs(a - b) < 1e-9;

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const PC = await loadFile('lib/gpgpuParamCurves.ts');
const CA = await loadFile('lib/gpgpuCurveAssets.ts');

// --- document discipline ---
const doc = JSON.stringify({
  tracks: [
    { param: 'gpgpuBoidsAlignment', curve: 'swell', timeStart: 0, timeEnd: 10 },
    { param: 'gpgpuBoidsAlignment', curve: 'other', timeStart: 0, timeEnd: 5 },
    { param: 'gpgpuParamCurves', curve: 'swell', timeStart: 0, timeEnd: 10 },
    { param: 'nope', curve: 'swell', timeStart: 0, timeEnd: 10 },
    { param: 'gpgpuAuxIntensity', curve: 'swell', timeStart: 5, timeEnd: 5 },
  ],
});
const tracks = PC.parseParamCurves(doc);
check('only eligible tracks survive (dup, non-numeric, unknown, empty window drop)', tracks.length === 1 && tracks[0].param === 'gpgpuBoidsAlignment');
check('empty serializes to empty', PC.serializeParamCurves([]) === '' && PC.parseParamCurves('').length === 0);
check('round trip', PC.serializeParamCurves(tracks) === JSON.stringify({ tracks }));

// --- the curve as a function ---
const curve = {
  name: 'swell', closed: false,
  anchors: [
    { p: [10, 4, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [5, 2, 0], in: [0, 0, 0], out: [0, 0, 0] },
  ],
};
check('anchors sort by x and y interpolates', near(PC.evaluateCurveFunction(curve, 0), 0)
  && near(PC.evaluateCurveFunction(curve, 0.5), 2) && near(PC.evaluateCurveFunction(curve, 1), 4)
  && near(PC.evaluateCurveFunction(curve, 0.25), 1));
check('out-of-range positions clamp to the ends', near(PC.evaluateCurveFunction(curve, -1), 0) && near(PC.evaluateCurveFunction(curve, 2), 4));
check('an empty curve has no value', PC.evaluateCurveFunction({ name: 'e', closed: false, anchors: [] }, 0.5) === null);

// --- the resolution point ---
const assets = CA.serializeCurveAsset({ v: 1, curves: [curve] });
const config = {
  gpgpuParamCurves: doc,
  gpgpuCurveAssets: assets,
  gpgpuBoidsAlignment: 1.25,
};
const atStart = PC.resolveParamCurves(config, 0);
check('the window start reads the curve start', near(atStart.config.gpgpuBoidsAlignment, 0) && atStart.applied.length === 1);
const atMid = PC.resolveParamCurves(config, 5);
check('mid-window interpolates', near(atMid.config.gpgpuBoidsAlignment, 2));
const atEnd = PC.resolveParamCurves(config, 30);
check('past the window the value holds the end and clamps to the catalog range', near(atEnd.config.gpgpuBoidsAlignment, 4));
check('the source config is not mutated', config.gpgpuBoidsAlignment === 1.25);
const missing = PC.resolveParamCurves({ ...config, gpgpuCurveAssets: '' }, 5);
check('a missing curve reports a problem and keeps the static value', missing.problems.length === 1
  && missing.problems[0].reason === 'curve-not-found' && missing.config.gpgpuBoidsAlignment === 1.25);
const untracked = { gpgpuParamCurves: '', gpgpuCurveAssets: assets, gpgpuBoidsAlignment: 3 };
check('no tracks returns the same object', PC.resolveParamCurves(untracked, 5).config === untracked);

console.log(`\nparam-curves: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
