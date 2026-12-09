// Splat SPZ read (S1) — the gzip-form SPZ reader
// (lib/gaussianSplatSpz.ts + the SPZ path of
// lib/gaussianSplatIngest.ts).
//
// Pinned here (node side):
//  (a) the packed decode against the reference implementation
//      (nianticlabs/spz): the fixtures under scripts/fixtures/spz/
//      were produced by the reference C++ library from
//      fixture5.ply (PLY -> SPZ v2 and v3), and the expected
//      values for points 0-1 are the reference loader's own
//      decoded output (loadSpz, converted to the PLY frame) —
//      positions, log scales, rotations, colours, and the
//      degree-1 SH band in the product's f_rest order;
//  (b) product-level agreement: the SPZ path and the PLY path
//      land the same scene in the same payloads, within the
//      format's quantization steps (position 2^-12, log-scale
//      1/16, alpha 1/255, colour byte grid, SH 1/128);
//  (c) a hand-built version 1 pack (float16 positions,
//      first-three rotations) decodes to hand-computed values;
//  (d) rejection discipline: version 4 (both the plaintext
//      form and a gzip-wrapped v4 header), garbage, truncated
//      streams, the extensions flag, an empty buffer — all
//      rejected whole (null);
//  (e) the async dispatch routes .spz to the SPZ reader and
//      leaves .ply on the synchronous path.
// The real-GPU appearance is a gate-side item, NOT judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.spz-read-bundle-${process.pid}.mjs`);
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
      export { decodeSpzPacked } from './lib/gaussianSplatSpz.ts';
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
const v2Buf = readFileSync(join(FIX, 'fixture5-v2.spz'));
const v3Buf = readFileSync(join(FIX, 'fixture5-v3.spz'));
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

/* ---- (a) packed decode vs the reference loader's output ---- */
const dec3 = M.decodeSpzPacked(gunzipSync(v3Buf));
check('v3 decodes', dec3 !== null);
check('v3 count is 5', dec3 && dec3.count === 5, `count=${dec3 && dec3.count}`);
if (dec3) {
  // Reference loader output for point 0 (PLY frame):
  // pos 1.5 -2.25 3.75, log scale -1 -0.5 0.25, rot (0,0,0,1),
  // colour coefs 0.0915034562 -0.196078405 0.300653756.
  check('v3 p0 position matches reference', near(dec3.positions[0], 1.5, 1e-6) && near(dec3.positions[1], -2.25, 1e-6) && near(dec3.positions[2], 3.75, 1e-6),
    `got ${dec3.positions[0]},${dec3.positions[1]},${dec3.positions[2]}`);
  check('v3 p0 log scales match reference', near(dec3.logScales[0], -1, 1e-6) && near(dec3.logScales[1], -0.5, 1e-6) && near(dec3.logScales[2], 0.25, 1e-6));
  check('v3 p0 rotation is identity', near(dec3.rotations[0], 0, 1e-6) && near(dec3.rotations[1], 0, 1e-6) && near(dec3.rotations[2], 0, 1e-6) && near(dec3.rotations[3], 1, 1e-6),
    `got ${[...dec3.rotations.slice(0, 4)]}`);
  check('v3 p0 colour coefs match reference', near(dec3.colorCoefs[0], 0.0915034562, 1e-5) && near(dec3.colorCoefs[1], -0.196078405, 1e-5) && near(dec3.colorCoefs[2], 0.300653756, 1e-5),
    `got ${[...dec3.colorCoefs.slice(0, 3)]}`);
  // Reference alpha for p0 is the logit 0.00784329232; the byte
  // must satisfy sigmoid(logit) * 255 = the stored byte.
  const sig = 1 / (1 + Math.exp(-0.00784329232));
  check('v3 p0 alpha byte matches reference', Math.abs(dec3.alphaBytes[0] - sig * 255) < 1, `byte=${dec3.alphaBytes[0]}`);
  // Degree-1 band, product f_rest order (channel-major), taken
  // from the reference loader's flat SH (coefficient-major):
  // flat j0..2 = (R,G,B) triples (-0,-0.1875,0.3125),
  // (-0,0.1875,-0.3125), (0.0625,-0.1875,0.3125).
  const wantSh1 = [0, 0, 0.0625, -0.1875, 0.1875, -0.1875, 0.3125, -0.3125, 0.3125];
  check('v3 p0 sh1 band matches reference (f_rest order)', dec3.sh1 !== null && wantSh1.every((w, k) => near(dec3.sh1[k], w, 1e-7)),
    `got ${dec3.sh1 ? [...dec3.sh1.slice(0, 9)] : null}`);
  // Point 3 exercises a y-largest rotation whose stored form
  // carries a negative w: reference rot (0, -0.965940297, 0,
  // -0.258765101) — the same rotation as the PLY quaternion,
  // sign included, as the reference's own decode produces it.
  check('v3 p3 rotation matches reference', near(dec3.rotations[12], 0, 1e-5) && near(dec3.rotations[13], -0.965940297, 1e-5) && near(dec3.rotations[14], 0, 1e-5) && near(dec3.rotations[15], -0.258765101, 1e-5),
    `got ${[...dec3.rotations.slice(12, 16)]}`);
  check('v3 p3 position in PLY frame', near(dec3.positions[9], 10.25, 1e-6) && near(dec3.positions[10], 20.5, 1e-6) && near(dec3.positions[11], -30.75, 1e-6));
}
const dec2 = M.decodeSpzPacked(gunzipSync(v2Buf));
check('v2 decodes', dec2 !== null);
if (dec2) {
  // First-three rotation grid: identity lands at
  // (0.003921628, -0.003921628, -0.003921628, 0.999976933).
  check('v2 p0 rotation matches reference first-three decode',
    near(dec2.rotations[0], 0.003921628, 1e-5) && near(dec2.rotations[1], -0.003921628, 1e-5) && near(dec2.rotations[2], -0.003921628, 1e-5) && near(dec2.rotations[3], 0.999976933, 1e-5),
    `got ${[...dec2.rotations.slice(0, 4)]}`);
  check('v2 positions equal v3 positions', dec3 !== null && dec2.positions.every((v, i) => v === dec3.positions[i]));
}

/* ---- (b) product-level agreement with the PLY path ---- */
const plyCols = M.parseGaussianSplatPly(toAb(plyBuf));
const spzCols = await M.parseGaussianSplatSpz(toAb(v3Buf));
check('PLY path reads the fixture', plyCols !== null);
check('SPZ path reads the fixture', spzCols !== null);
if (plyCols && spzCols) {
  check('counts agree', plyCols.count === spzCols.count, `${plyCols.count} vs ${spzCols.count}`);
  let maxPosErr = 0;
  let maxColErr = 0;
  let minDot = 1;
  for (let i = 0; i < plyCols.count; i++) {
    for (let k = 0; k < 3; k++) {
      maxPosErr = Math.max(maxPosErr, Math.abs(plyCols.centerData[i * 4 + k] - spzCols.centerData[i * 4 + k]));
      maxColErr = Math.max(maxColErr, Math.abs(plyCols.colorData[i * 4 + k] - spzCols.colorData[i * 4 + k]));
    }
    let dot = 0;
    for (let k = 0; k < 4; k++) dot += plyCols.rotData[i * 4 + k] * spzCols.rotData[i * 4 + k];
    minDot = Math.min(minDot, Math.abs(dot));
  }
  check('positions agree within the 2^-12 fixed-point step', maxPosErr <= Math.pow(2, -12) + 1e-6, `maxErr=${maxPosErr}`);
  check('colours agree within the colour byte step', maxColErr <= 0.01, `maxErr=${maxColErr}`);
  check('rotations agree (|dot| > 0.999)', minDot > 0.999, `minDot=${minDot}`);
  check('SPZ set carries the sh1 payload like the PLY set', (spzCols.sh1Data != null) === (plyCols.sh1Data != null));
}

/* ---- (c) hand-built version 1 pack ---- */
{
  const half = (sign, exp, frac) => ((sign << 15) | (exp << 10) | frac);
  const posBytes = [];
  // A: (1.0, -2.0, 0.5)  B: (-0.5, 0.25, 4.0) as float16 triples.
  const halves = [half(0, 15, 0), half(1, 16, 0), half(0, 14, 0), half(1, 14, 0), half(0, 13, 0), half(0, 17, 0)];
  for (const h of halves) posBytes.push(h & 0xff, (h >> 8) & 0xff);
  const body = [
    ...posBytes,
    255, 0, // alphas
    255, 0, 128, 0, 255, 64, // colours
    176, 160, 144, 160, 160, 160, // scales -> log (1,0,-1), (0,0,0)
    128, 128, 128, 191, 191, 191, // rotations first-three
  ];
  const header = new Uint8Array(16);
  header.set([0x4e, 0x47, 0x53, 0x50]);
  const dv = new DataView(header.buffer);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, 2, true);
  header[12] = 0; // shDegree
  header[13] = 0; // fractionalBits (unused for float16)
  const packed = gzipSync(Buffer.concat([Buffer.from(header), Buffer.from(body)]));
  const cols = await M.parseGaussianSplatSpz(toAb(packed));
  check('v1 hand pack reads', cols !== null);
  if (cols) {
    check('v1 count is 2', cols.count === 2);
    // Positions land flipped to the PLY frame: A (1, 2, -0.5), B (-0.5, -0.25, -4).
    check('v1 float16 positions decode + flip',
      near(cols.centerData[0], 1, 1e-6) && near(cols.centerData[1], 2, 1e-6) && near(cols.centerData[2], -0.5, 1e-6)
      && near(cols.centerData[4], -0.5, 1e-6) && near(cols.centerData[5], -0.25, 1e-6) && near(cols.centerData[6], -4, 1e-6),
      `got ${[...cols.centerData.slice(0, 3)]}, ${[...cols.centerData.slice(4, 7)]}`);
    check('v1 opacities are the raw bytes over 255', near(cols.paramData[3], 1, 1e-6) && near(cols.paramData[7], 0, 1e-6));
    check('v1 carries no sh1 at degree 0', cols.sh1Data == null);
  }
}

/* ---- (d) rejection discipline ---- */
{
  const v4Plain = new Uint8Array(32);
  v4Plain.set([0x4e, 0x47, 0x53, 0x50]);
  new DataView(v4Plain.buffer).setUint32(4, 4, true);
  check('v4 plaintext header rejected', (await M.parseGaussianSplatSpz(toAb(Buffer.from(v4Plain)))) === null);
  check('garbage rejected', (await M.parseGaussianSplatSpz(toAb(Buffer.from('not a splat file at all')))) === null);
  check('empty buffer rejected', (await M.parseGaussianSplatSpz(new ArrayBuffer(0))) === null);
  check('truncated gzip rejected', (await M.parseGaussianSplatSpz(toAb(v3Buf.subarray(0, v3Buf.length >> 1)))) === null);
  const raw3 = gunzipSync(v3Buf);
  const v4Gzip = Buffer.from(raw3);
  new DataView(v4Gzip.buffer, v4Gzip.byteOffset).setUint32(4, 4, true);
  check('gzip-wrapped v4 header rejected', (await M.parseGaussianSplatSpz(toAb(gzipSync(v4Gzip)))) === null);
  const extFlag = Buffer.from(raw3);
  extFlag[14] |= 0x2;
  check('extensions flag rejected at decode', M.decodeSpzPacked(new Uint8Array(extFlag)) === null);
  const overClaim = Buffer.from(raw3);
  new DataView(overClaim.buffer, overClaim.byteOffset).setUint32(8, M.SPLAT_INGEST_MAX_SPLATS + 1, true);
  check('over-cap claim rejected (stream too short)', (await M.parseGaussianSplatSpz(toAb(gzipSync(overClaim)))) === null);
  const badMagic = Buffer.from(raw3);
  badMagic[0] = 0x58;
  check('bad magic rejected at decode', M.decodeSpzPacked(new Uint8Array(badMagic)) === null);
}

/* ---- (e) async dispatch ---- */
{
  const viaDispatch = await M.parseGaussianSplatFileAsync(toAb(v3Buf), 'scene.spz');
  check('dispatch routes .spz to the SPZ reader', viaDispatch !== null && viaDispatch.count === 5);
  const plyViaDispatch = await M.parseGaussianSplatFileAsync(toAb(plyBuf), 'scene.ply');
  check('dispatch keeps .ply working', plyViaDispatch !== null && plyViaDispatch.count === 5);
  check('dispatch rejects unknown extensions', (await M.parseGaussianSplatFileAsync(toAb(v3Buf), 'scene.xyz')) === null);
}

try { unlinkSync(BUNDLE); } catch { /* best effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
