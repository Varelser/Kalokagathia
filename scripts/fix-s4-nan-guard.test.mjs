// FIX-S4-NAN — floored denominators must not propagate
// NaN.
//
// The verified finding: ageDenom / radiusDenom /
// morphScale (and the attractor sampling scale) were
// computed as Math.max(x, floor), which returns NaN for
// NaN input — one NaN config quantity poisoned every
// derived attribute value. The fix makes NaN fall back
// to the floor; finite inputs (Infinity included) keep
// the exact previous behaviour.
//
// Pinned here:
//  (a) attrSimValues with NaN ageMax / bounceRadius
//      returns saturated finite values, and its finite
//      behaviour is unchanged;
//  (b) buildAttributeData with NaN ageMax / bounceRadius
//      (sources age / radius) bakes finite values;
//  (c) buildAttributeData with NaN morphWorldScale
//      (source target) bakes finite values;
//  (d) buildAttributeDataExt with NaN denominators
//      bakes finite values;
//  (e) attractorSamplePoint with NaN scale stays
//      finite, and its finite behaviour is unchanged.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-nan-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const allFinite = (arr) => Array.from(arr).every((v) => Number.isFinite(v));

await build({
  stdin: {
    contents: `
      export { attrSimValues, buildAttributeData, buildAttributeDataExt } from './lib/gpgpuAttributes.ts';
      export { attractorSamplePoint } from './lib/attractorSpace.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { attrSimValues, buildAttributeData, buildAttributeDataExt, attractorSamplePoint } = lib;

/* (a) attrSimValues */
{
  const nan = attrSimValues(3, 4, 0, 4, 0, 0, 0, NaN, NaN);
  check('(a1) NaN denominators saturate instead of poisoning',
    Number.isFinite(nan.age) && Number.isFinite(nan.rad) && nan.age === 1 && nan.rad === 1,
    JSON.stringify(nan));
  const fin = attrSimValues(3, 4, 0, 4, 0, 0, 0, 8, 100);
  check('(a2) finite behaviour unchanged', fin.age === 0.5 && Math.abs(fin.rad - 0.05) < 1e-12,
    JSON.stringify(fin));
  const inf = attrSimValues(3, 4, 0, 4, 0, 0, 0, Infinity, Infinity);
  check('(a3) Infinity denominators still read as 0', inf.age === 0 && inf.rad === 0,
    JSON.stringify(inf));
}

/* Shared bake fixture: texSize 2 (4 texels). */
const posData = new Float32Array([
  10, 0, 0, 2,
  0, 20, 0, 4,
  0, 0, 30, 6,
  5, 5, 5, 8,
]);
const baseArgs = {
  texSize: 2, posData, speciesCount: 4,
  names: ['a', 'b', 'c', 'd'],
  sources: ['age', 'radius', 'hash', 'index'],
};

/* (b) buildAttributeData, NaN ageMax / bounceRadius */
{
  const out = buildAttributeData({ ...baseArgs, ageMax: NaN, bounceRadius: NaN });
  check('(b) NaN ageMax / bounceRadius bake finite values', allFinite(out),
    `first NaN at ${Array.from(out).findIndex((v) => !Number.isFinite(v))}`);
  const sane = buildAttributeData({ ...baseArgs, ageMax: 8, bounceRadius: 100 });
  check('(b2) finite bake is unchanged in range', allFinite(sane) && sane.length === out.length);
}

/* (c) buildAttributeData, NaN morphWorldScale */
{
  const morphData = new Float32Array([
    100, 0, 0, 1,
    0, 100, 0, 1,
    0, 0, 100, 1,
    50, 50, 50, 1,
  ]);
  const out = buildAttributeData({
    ...baseArgs, ageMax: 8, bounceRadius: 100,
    sources: ['target', 'hash', 'hash', 'hash'],
    morphData, morphWorldScale: NaN,
  });
  check('(c) NaN morphWorldScale bakes finite target values', allFinite(out));
}

/* (d) buildAttributeDataExt, NaN denominators */
{
  const firstBake = buildAttributeData({ ...baseArgs, ageMax: 8, bounceRadius: 100 });
  const out = buildAttributeDataExt({
    texSize: 2, posData, speciesCount: 4,
    ageMax: NaN, bounceRadius: NaN, morphWorldScale: NaN,
    morphData: new Float32Array(16).fill(10),
    firstBake,
    names: ['a', 'b', 'c', 'd'], names2: ['e', 'f', 'g', 'h'],
    sources2: ['age', 'radius', 'target', 'hash'],
  });
  check('(d) NaN denominators bake finite ext values', allFinite(out),
    `first NaN at ${Array.from(out).findIndex((v) => !Number.isFinite(v))}`);
}

/* (e) attractorSamplePoint */
{
  const nan = attractorSamplePoint('spread', 'lorenz', 10, 0, 0, NaN);
  check('(e1) NaN scale stays finite (floor 0.1 applies)',
    nan.every((n) => Number.isFinite(n)) && nan[0] === 100, JSON.stringify(nan));
  const fin = attractorSamplePoint('spread', 'lorenz', 10, 0, 0, 2);
  check('(e2) finite scale unchanged', fin[0] === 5 && fin[2] === 23, JSON.stringify(fin));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
