// GS-14 premise work — BIN ingest for attribute point clouds
// (lib/attrPointCloudBin.ts, placement sheet candidate C).
//
// The dedicated BIN path must build the SAME cloud object the
// table path builds from the equivalent CSV: same point count,
// same positions / normalized / unitPositions, same attribute
// sampling (normalized and raw). And it must refuse — whole,
// never silently truncate — inputs the format cannot carry:
// empty, ragged byte length, non-finite values, over the cap.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs14bin-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) <= 1e-6;

await build({
  stdin: {
    contents: `
      export { parseAttrPointCloudBin, ATTR_BIN_MAX_POINTS, ATTR_BIN_BYTES_PER_POINT } from './lib/attrPointCloudBin.ts';
      export { parseAttrPointCloud, sampleAttrColumn, sampleAttrColumnRaw } from './lib/attrPointCloud.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { parseAttrPointCloudBin, ATTR_BIN_MAX_POINTS, ATTR_BIN_BYTES_PER_POINT } = lib;

// Values chosen exactly representable in both float32 and
// decimal text, so the CSV path and the BIN path must agree
// bit-for-bit on positions.
const PTS = [
  [0, 0, 0, 0.25],
  [10, 4, -2, 0.5],
  [-5, 8, 6, 0.75],
  [2.5, -4, 1.25, 0.125],
  [10, 8, 6, 1],
];
const binBuffer = new Float32Array(PTS.flat()).buffer;
const csvText = ['x,y,z,intensity', ...PTS.map((p) => p.join(','))].join('\n');

const binCloud = parseAttrPointCloudBin(binBuffer);
const csvCloud = lib.parseAttrPointCloud(csvText);
check('bin: parses', binCloud !== null);
check('csv: parses (equivalence partner)', csvCloud !== null);

if (binCloud && csvCloud) {
  check('count: bin holds every point', binCloud.table.rows.length === PTS.length,
    `rows.length=${binCloud.table.rows.length}`);
  check('count: csv partner agrees', csvCloud.table.rows.length === PTS.length);
  check('columns: fixed [x, y, z, intensity]',
    JSON.stringify(binCloud.table.columns) === JSON.stringify(['x', 'y', 'z', 'intensity']),
    binCloud.table.columns.join(','));
  check('position columns: x/y/z at 0/1/2',
    binCloud.xCol === 0 && binCloud.yCol === 1 && binCloud.zCol === 2);

  let posExact = true;
  let normNear = true;
  let unitNear = true;
  for (let i = 0; i < PTS.length; i++) {
    for (let k = 0; k < 3; k++) {
      if (binCloud.positions[i * 3 + k] !== PTS[i][k]) posExact = false;
      if (binCloud.positions[i * 3 + k] !== csvCloud.positions[i * 3 + k]) posExact = false;
      if (!near(binCloud.unitPositions[i * 3 + k], csvCloud.unitPositions[i * 3 + k])) unitNear = false;
    }
    for (let j = 0; j < 4; j++) {
      if (!near(binCloud.normalized[i * 4 + j], csvCloud.normalized[i * 4 + j])) normNear = false;
    }
  }
  check('positions: bin matches source and csv path exactly', posExact);
  check('normalized: bin matches csv path', normNear);
  check('unitPositions: bin matches csv path', unitNear);
  check('mins/maxs: match csv path',
    binCloud.table.mins.every((v, j) => v === csvCloud.table.mins[j]) &&
    binCloud.table.maxs.every((v, j) => v === csvCloud.table.maxs[j]));

  // Attribute reads: [pos, intensity] must be readable both
  // normalised (attribute foundation) and raw (colour drive).
  let sampleOk = true;
  for (let i = 0; i < PTS.length; i++) {
    if (!near(lib.sampleAttrColumn(binCloud, 'intensity', i), csvCloud.normalized[i * 4 + 3])) sampleOk = false;
    if (lib.sampleAttrColumnRaw(binCloud, 'intensity', i) !== PTS[i][3]) sampleOk = false;
    if (lib.sampleAttrColumnRaw(binCloud, 'x', i) !== PTS[i][0]) sampleOk = false;
  }
  check('sampling: intensity normalised + raw agree with source', sampleOk);
  check('sampling: absent column reads 0', lib.sampleAttrColumn(binCloud, 'nope', 0) === 0);

  // The lazy row view: length, single rows, head slice (the
  // persistence path) all behave like a real row array.
  check('rows: is an array', Array.isArray(binCloud.table.rows));
  check('rows: single row materialises',
    JSON.stringify(binCloud.table.rows[2]) === JSON.stringify([-5, 8, 6, 0.75]),
    JSON.stringify(binCloud.table.rows[2]));
  const head = binCloud.table.rows.slice(0, 2);
  check('rows: head slice materialises', head.length === 2 && head[1][3] === 0.5);
}

// Constant column normalises to 0.5, matching the table path.
{
  const flat = new Float32Array([1, 2, 3, 0.5, 4, 5, 3, 0.25]).buffer;
  const cloud = parseAttrPointCloudBin(flat);
  check('constant column: z normalises to 0.5',
    cloud !== null && cloud.normalized[2] === 0.5 && cloud.normalized[6] === 0.5);
}

// Refusals: rejected whole, never truncated.
check('refuse: empty buffer', parseAttrPointCloudBin(new ArrayBuffer(0)) === null);
check('refuse: ragged byte length (18 bytes)',
  parseAttrPointCloudBin(new ArrayBuffer(ATTR_BIN_BYTES_PER_POINT + 2)) === null);
{
  const bad = new Float32Array([1, 2, 3, Number.NaN]);
  check('refuse: non-finite value', parseAttrPointCloudBin(bad.buffer) === null);
  const bad2 = new Float32Array([1, 2, 3, Infinity]);
  check('refuse: infinite value', parseAttrPointCloudBin(bad2.buffer) === null);
}
{
  const over = new ArrayBuffer((ATTR_BIN_MAX_POINTS + 1) * ATTR_BIN_BYTES_PER_POINT);
  check('refuse: one point over the cap', parseAttrPointCloudBin(over) === null);
  const atCap = new Float32Array(ATTR_BIN_MAX_POINTS * 4);
  atCap[0] = -70;
  atCap[(ATTR_BIN_MAX_POINTS - 1) * 4] = 70;
  const cloud = parseAttrPointCloudBin(atCap.buffer);
  check('accept: exactly at the cap', cloud !== null && cloud.table.rows.length === ATTR_BIN_MAX_POINTS,
    cloud ? `rows=${cloud.table.rows.length}` : 'null');
  check('cap: value is the GS-14 stage-2 registration cap', ATTR_BIN_MAX_POINTS === 10_000_000);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
