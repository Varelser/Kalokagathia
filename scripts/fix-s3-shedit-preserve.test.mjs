// FIX-S3-SHEDIT — edits must not silently degrade an
// ingested set.
//
// The verified finding: every edit rebuilt through
// buildSplatColumns, which capped rows at
// SPLAT_COLUMNS_MAX_ROWS (8,192) and hard-coded
// hasShY / hasSh1 false — while the ingest path accepts
// up to 1,048,576 splats with SH. An edit on such a set
// silently cut it down and stripped its SH.
//
// Pinned here:
//  (a) a 9,000-splat ingested set (past the table cap)
//      keeps all 9,000 rows through a translate edit;
//  (b) the edited set keeps hasShY / hasSh1, its sh1Data
//      is value-identical to the source's, and the shY
//      payload (colour alpha) survives;
//  (c) a delete edit shifts the sh1 payloads with the
//      rows (surviving row 0 carries source row 100's
//      coefficients);
//  (d) the plain table path is unchanged: a table with
//      no SH columns still builds with hasShY / hasSh1
//      false, and a table WITH an shY column now carries
//      it (the columns module's own convention).
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s3-shedit-preserve-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { parseGaussianSplatPly } from './lib/gaussianSplatIngest.ts';
      export { buildSplatColumns } from './lib/gpgpuSplatColumns.ts';
      export { translateSplatRows, deleteSplatRows, allSplatRows, selectSplatRowRange } from './lib/gpgpuSplatEdit.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { parseGaussianSplatPly, buildSplatColumns, translateSplatRows, deleteSplatRows, allSplatRows, selectSplatRowRange } = lib;

const PLY_PROPS = [
  'x', 'y', 'z', 'nx', 'ny', 'nz',
  'f_dc_0', 'f_dc_1', 'f_dc_2',
  ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`),
  'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
function buildPly(count) {
  const header = [
    'ply', 'format binary_little_endian 1.0', `element vertex ${count}`,
    ...PLY_PROPS.map((p) => `property float ${p}`),
    'end_header', '',
  ].join('\n');
  const head = new TextEncoder().encode(header);
  const body = new Float32Array(count * PLY_PROPS.length);
  const put = (i, name, v) => { body[i * PLY_PROPS.length + PLY_PROPS.indexOf(name)] = v; };
  for (let i = 0; i < count; i++) {
    put(i, 'x', (i % 50) * 0.1 - 2.5);
    put(i, 'y', (i % 30) * 0.1 - 1.5);
    put(i, 'z', (i % 20) * 0.1 - 1);
    put(i, 'nx', 0); put(i, 'ny', 1); put(i, 'nz', 0);
    put(i, 'f_dc_0', 0.2); put(i, 'f_dc_1', -0.1); put(i, 'f_dc_2', 0.05);
    for (let k = 0; k < 45; k++) put(i, `f_rest_${k}`, (i + 1) * 0.0001 * (k + 1));
    put(i, 'opacity', 0.5);
    put(i, 'scale_0', -1); put(i, 'scale_1', -1.2); put(i, 'scale_2', -0.8);
    put(i, 'rot_0', 1); put(i, 'rot_1', 0); put(i, 'rot_2', 0); put(i, 'rot_3', 0);
  }
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(new Uint8Array(body.buffer), head.length);
  return out.buffer;
}

const N = 9000;
const source = parseGaussianSplatPly(buildPly(N));
check('ingest: 9,000 splats parse with SH', source !== null && source.count === N && source.hasShY && source.hasSh1,
  source ? `count=${source.count} hasShY=${source.hasShY} hasSh1=${source.hasSh1}` : 'null');

const moved = translateSplatRows(source, allSplatRows(source), [1, 0, 0]);
check('(a) translate keeps all 9,000 rows (no 8,192 cut)', moved !== null && moved.count === N,
  moved ? `count=${moved.count}` : 'null');
check('(b1) edited set keeps hasShY / hasSh1', moved !== null && moved.hasShY && moved.hasSh1);
let sh1Same = moved !== null && moved.sh1Data !== null && source.sh1Data !== null
  && moved.sh1Data.length === source.sh1Data.length;
if (sh1Same) {
  for (let i = 0; i < source.sh1Data.length; i++) {
    if (moved.sh1Data[i] !== source.sh1Data[i]) { sh1Same = false; break; }
  }
}
check('(b2) sh1Data is value-identical after the edit', sh1Same);
check('(b3) shY payload (colour alpha) survives the edit',
  moved !== null && moved.colorData[7 * 4 + 3] === source.colorData[7 * 4 + 3]
    && Math.abs(moved.centerData[7 * 4] - (source.centerData[7 * 4] + 1)) < 1e-6);

const cut = deleteSplatRows(source, selectSplatRowRange(source, 0, 100));
check('(c1) delete keeps the remaining 8,900 rows and hasSh1',
  cut !== null && cut.count === N - 100 && cut.hasSh1, cut ? `count=${cut.count}` : 'null');
let shiftOk = cut !== null && cut.sh1Data !== null;
if (shiftOk) {
  // Splat 0 of the result must carry source splat 100's
  // coefficients (3 texels x 4 floats, w component 0).
  for (let t = 0; t < 12; t++) {
    if (cut.sh1Data[t] !== source.sh1Data[100 * 12 + t]) { shiftOk = false; break; }
  }
}
check('(c2) sh1 payloads shift with the deleted rows', shiftOk);

const plain = buildSplatColumns({
  columns: ['x', 'y', 'z'],
  rows: [[0, 0, 0], [1, 1, 1]],
  mins: [0, 0, 0], maxs: [1, 1, 1],
});
check('(d1) a plain table still builds with hasShY / hasSh1 false',
  plain !== null && plain.hasShY === false && plain.hasSh1 === false);
const withShY = buildSplatColumns({
  columns: ['x', 'y', 'z', 'shY'],
  rows: [[0, 0, 0, 0.25], [1, 1, 1, -0.5]],
  mins: [0, 0, 0, -0.5], maxs: [1, 1, 1, 0.25],
});
check('(d2) a table with an shY column carries it into the payload',
  withShY !== null && withShY.hasShY === true
    && withShY.colorData[3] === 0.25 && withShY.colorData[7] === -0.5,
  withShY ? `alpha=${withShY.colorData[3]},${withShY.colorData[7]}` : 'null');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
