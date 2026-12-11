// Splat SPZ version 4 read (SPZ v4 unit 2) — the stream-form
// decode entrance (decodeSpzStreams in lib/gaussianSplatSpz.ts)
// and the NGSP branch of parseGaussianSplatSpz in
// lib/gaussianSplatIngest.ts. The container and codec layer
// are pinned separately in spz-v4-container.test.mjs.
//
// Pinned here (node side):
//  (a) the in-tree version 4 fixture (fixture5-v4.spz, written
//      by splat-transform 3.13.1 from fixture5.ply) parses to
//      5 points, and its channels match the reference
//      implementation's decode of the same file: the oracle
//      values below are the nianticlabs/spz loader's output
//      (@adobe/spz WASM, loadSpzFromBuffer with the target
//      frame set to the PLY frame, RDF) measured 2026-12-09.
//      The product follows the reference's stored-frame
//      convention (the file stores RUB; the decode converts
//      RUB -> RDF, the PLY-path convention), exactly as the
//      versions 1-3 packed decode does;
//  (b) the stored-frame relationship to the PLY path, pinned
//      explicitly: splat-transform stores its own frame's
//      bytes, so for THIS fixture the v4 path's positions are
//      the PLY path's positions with y and z negated (the
//      reference loader shows the same relationship — its
//      RUB reading of the file is the PLY values). Colours
//      (degree-0 coefficients) are frame-independent and
//      agree with the PLY path directly;
//  (c) rejection discipline at the parse level: the
//      extensions flag, a version-5 header, an inflated
//      point count (TOC mismatch), a truncated file, and a
//      gzip-wrapped v4 container all read null;
//  (d) the versions 1-3 form still reads through the same
//      entry (the branch dispatch did not disturb it), and
//      the async dispatch routes the v4 file.
// The real-GPU appearance is a gate-side item, NOT judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.spz-v4-read-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { parseGaussianSplatPly, parseGaussianSplatSpz, parseGaussianSplatFileAsync, SPLAT_INGEST_MAX_SPLATS } from './lib/gaussianSplatIngest.ts';
      export { decodeSpzStreams } from './lib/gaussianSplatSpz.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);

const FIX = join(ROOT, 'scripts', 'fixtures', 'spz');
const plyBuf = readFileSync(join(FIX, 'fixture5.ply'));
const v3Buf = readFileSync(join(FIX, 'fixture5-v3.spz'));
const v4Buf = readFileSync(join(FIX, 'fixture5-v4.spz'));
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const POS_EPS = Math.pow(2, -12) + 1e-6;

/* ---- (a) the v4 fixture parses; channels match the reference decode ---- */
const cols = await M.parseGaussianSplatSpz(toAb(v4Buf));
check('v4 fixture parses', cols !== null);
check('v4 count is 5', cols !== null && cols.count === 5, `count=${cols && cols.count}`);
if (cols) {
  // Reference decode (RDF target) of this file, point 0 and 3.
  check('v4 p0 position matches the reference decode',
    near(cols.centerData[0], 1.5, POS_EPS) && near(cols.centerData[1], 2.25, POS_EPS) && near(cols.centerData[2], -3.75, POS_EPS),
    `got ${cols.centerData[0]},${cols.centerData[1]},${cols.centerData[2]}`);
  check('v4 p3 position matches the reference decode',
    near(cols.centerData[12], 10.25, POS_EPS) && near(cols.centerData[13], -20.5, POS_EPS) && near(cols.centerData[14], 30.75, POS_EPS),
    `got ${cols.centerData[12]},${cols.centerData[13]},${cols.centerData[14]}`);
  check('v4 p0 rotation is identity', near(Math.abs(cols.rotData[3]), 1, 1e-5),
    `got ${[...cols.rotData.slice(0, 4)]}`);
  // Reference p3 rotation (RDF target): (0, -0.965940297, 0,
  // +0.258765101) — compare by |dot| so an overall quaternion
  // sign canonicalisation cannot false-fail the pin.
  const want = [0, -0.965940297, 0, 0.258765101];
  let dot = 0;
  for (let k = 0; k < 4; k++) dot += cols.rotData[12 + k] * want[k];
  check('v4 p3 rotation matches the reference decode (|dot| > 0.999)', Math.abs(dot) > 0.999, `dot=${dot}`);
  check('v4 carries the sh1 payload (degree 3)', cols.sh1Data != null);
}

/* ---- (b) stored-frame relationship to the PLY path ---- */
const plyCols = M.parseGaussianSplatPly(toAb(plyBuf));
check('PLY path reads the fixture', plyCols !== null);
if (cols && plyCols) {
  let maxPosErr = 0;
  let maxColErr = 0;
  for (let i = 0; i < plyCols.count; i++) {
    maxPosErr = Math.max(maxPosErr,
      Math.abs(plyCols.centerData[i * 4] - cols.centerData[i * 4]),
      Math.abs(plyCols.centerData[i * 4 + 1] + cols.centerData[i * 4 + 1]),
      Math.abs(plyCols.centerData[i * 4 + 2] + cols.centerData[i * 4 + 2]));
    for (let k = 0; k < 3; k++) {
      maxColErr = Math.max(maxColErr, Math.abs(plyCols.colorData[i * 4 + k] - cols.colorData[i * 4 + k]));
    }
  }
  check('v4 positions equal the PLY positions with y/z negated (stored-frame convention)', maxPosErr <= POS_EPS, `maxErr=${maxPosErr}`);
  check('v4 colours agree with the PLY path within the colour byte step', maxColErr <= 0.01, `maxErr=${maxColErr}`);
}

/* ---- (c) rejection discipline at the parse level ---- */
{
  const extFlag = Buffer.from(v4Buf);
  extFlag[14] |= 0x2;
  check('extensions flag rejected', (await M.parseGaussianSplatSpz(toAb(extFlag))) === null);
  const v5 = Buffer.from(v4Buf);
  new DataView(v5.buffer, v5.byteOffset).setUint32(4, 5, true);
  check('version 5 header rejected', (await M.parseGaussianSplatSpz(toAb(v5))) === null);
  const inflated = Buffer.from(v4Buf);
  new DataView(inflated.buffer, inflated.byteOffset).setUint32(8, 6, true);
  check('inflated point count rejected (TOC mismatch)', (await M.parseGaussianSplatSpz(toAb(inflated))) === null);
  check('truncated v4 file rejected', (await M.parseGaussianSplatSpz(toAb(v4Buf.subarray(0, v4Buf.length >> 1)))) === null);
  check('gzip-wrapped v4 container rejected', (await M.parseGaussianSplatSpz(toAb(gzipSync(v4Buf)))) === null);
  check('stream decoder rejects a wrong stream size', M.decodeSpzStreams([new Uint8Array(9)], 1, 0, 12) === null);
}

/* ---- (d) the legacy form and the dispatch are undisturbed ---- */
{
  const v3Cols = await M.parseGaussianSplatSpz(toAb(v3Buf));
  check('v3 fixture still reads through the same entry', v3Cols !== null && v3Cols.count === 5);
  const viaDispatch = await M.parseGaussianSplatFileAsync(toAb(v4Buf), 'scene.spz');
  check('dispatch routes the v4 file to a full read', viaDispatch !== null && viaDispatch.count === 5);
}

try { unlinkSync(BUNDLE); } catch { /* best effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
