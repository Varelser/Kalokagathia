// FIX-S4-SAMPLE — sampleAttrColumn must not leak
// undefined for a non-finite pointIndex.
//
// The verified finding: the wrap arithmetic
// ((floor(i) % rows) + rows) % rows is NaN for NaN /
// Infinity indices, and normalized[NaN] returned
// undefined through the number-typed function — while
// the raw twin's value guard landed on 0.
//
// Pinned here: finite behaviour (wrap, negative,
// fractional) is unchanged; NaN / ±Infinity indices
// return the number 0, matching the raw twin.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-sample-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { parseAttrPointCloud, sampleAttrColumn, sampleAttrColumnRaw } from './lib/attrPointCloud.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { parseAttrPointCloud, sampleAttrColumn, sampleAttrColumnRaw } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const cloud = parseAttrPointCloud('x,v\n0,0\n1,10\n2,20\n');
check('fixture cloud parses', cloud !== null && cloud.table.rows.length === 3);

check('finite sampling is unchanged (direct, wrap, negative, fractional)',
  sampleAttrColumn(cloud, 'v', 0) === 0
    && sampleAttrColumn(cloud, 'v', 1) === 0.5
    && sampleAttrColumn(cloud, 'v', 2) === 1
    && sampleAttrColumn(cloud, 'v', 4) === 0.5
    && sampleAttrColumn(cloud, 'v', -1) === 1
    && sampleAttrColumn(cloud, 'v', 1.9) === 0.5);

for (const bad of [NaN, Infinity, -Infinity]) {
  const v = sampleAttrColumn(cloud, 'v', bad);
  check(`non-finite index ${String(bad)} returns the number 0`,
    typeof v === 'number' && v === 0, `got ${typeof v} ${String(v)}`);
  check(`raw twin agrees for ${String(bad)}`, sampleAttrColumnRaw(cloud, 'v', bad) === 0);
}
check('absent column and null cloud still read 0',
  sampleAttrColumn(cloud, 'missing', 1) === 0 && sampleAttrColumn(null, 'v', 1) === 0);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
