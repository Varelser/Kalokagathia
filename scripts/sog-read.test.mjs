// Splat SOG read (S2) — the version 3 SOG reader
// (lib/gaussianSplatSog.ts + the SOG paths of
// lib/gaussianSplatIngest.ts).
//
// Node has no WebP decoder, so the tests inject one: the
// fixture WebP files' pixels were decoded once with a
// reference-quality decoder (Pillow) into the *-pixels.json
// dumps beside the fixtures, and the injected decoder maps
// file bytes (by sha256) to those pixels. What is pinned
// here is everything that is this reader's own work — the
// meta validation, the pixel decode rules, the ZIP bundle
// reader, and the landing into the splat payloads. The
// platform WebP decoding itself (WebCodecs / WebGL
// readback in the browser) is not exercised here.
//
// Pinned here:
//  (a) the pure pixel decode of a hand-built palette
//      fixture (fixture6) against hand-computed values:
//      log-domain positions, codebook scales, the 24-bit
//      exponential-map rotations, the (byte/204)^2 opacity
//      (including an over-unity value), DC codebook
//      colours, and the SH palette in PLY f_rest order.
//      The fixture was independently validated by reading
//      it back with PlayCanvas splat-transform (its CSV
//      output reproduces the scene).
//  (b) the pure decode of a splat-transform-encoded
//      fixture (fixture5, no palette): the writer spatially
//      reorders gaussians, so the agreement with the source
//      PLY is checked as a set (nearest position).
//  (c) the bundled form end to end: the .sog archive lands
//      the same scene as the PLY path in the payloads.
//  (d) the unbundled file set: the palette lands as the
//      sh1 payload, and the over-unity opacity is clamped
//      by the column build (the spec's posture for a
//      renderer without over-unity support).
//  (e) rejection discipline: version 2 meta, garbage and
//      truncated bundles, a missing image, an over-cap
//      count, and an out-of-range palette label — all
//      rejected whole (null).
//  (f) the async dispatch routes .sog to the bundle reader
//      (which returns null in Node: no platform decoder)
//      and leaves .ply on the synchronous path.
// The real-GPU appearance is a gate-side item, NOT judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.sog-read-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

await build({
  stdin: {
    contents: `
      export { parseGaussianSplatPly, parseGaussianSplatSogBundle, parseGaussianSplatSogSet, parseGaussianSplatFileAsync } from './lib/gaussianSplatIngest.ts';
      export { parseSogMeta, decodeSogPixels, unzipSogBundle } from './lib/gaussianSplatSog.ts';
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

const FIX = join(ROOT, 'scripts', 'fixtures', 'sog');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* Injected WebP decoder: fixture bytes -> dumped pixels. */
const pixelByHash = new Map();
function registerDump(dumpFile, dirName) {
  const dump = JSON.parse(readFileSync(join(FIX, dumpFile), 'utf8'));
  for (const [name, img] of Object.entries(dump.images)) {
    const bytes = readFileSync(join(FIX, dirName, name));
    pixelByHash.set(sha256(bytes), {
      width: img.width,
      height: img.height,
      data: new Uint8ClampedArray(img.data),
    });
  }
  return dump;
}
const dump5 = registerDump('fixture5-pixels.json', 'fixture5-sog');
const dump6 = registerDump('fixture6-pixels.json', 'fixture6-sog');
const injectedDecoder = async (bytes) => pixelByHash.get(sha256(bytes)) ?? null;

function imagesFromDump(dump) {
  const images = new Map();
  for (const [name, img] of Object.entries(dump.images)) {
    images.set(name, { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) });
  }
  return images;
}
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

/* ---- (a) hand-built palette fixture, pure decode ---- */
{
  const meta = M.parseSogMeta(JSON.stringify(dump6.meta));
  check('fixture6 meta parses', meta !== null);
  const d = M.decodeSogPixels(meta, imagesFromDump(dump6));
  check('fixture6 decodes', d !== null && d.count === 6);
  if (d) {
    const POS = [[1.5, -2.25, 3.75], [-4, 0.5, -0.125], [0, 0, 0], [10.25, 20.5, -30.75], [-0.001, 0.002, -0.003], [100, -100, 0.5]];
    const LOGS = [[-1, -0.5, 0.25], [0, 1, -2], [-3, -3, -3], [0.5, 0.5, 0.5], [-0.25, 0.75, -1.25], [1.5, -0.75, 0]];
    const OPS = [0.5, 1.0, 0.25, 1.44, 0.8, 0.05];
    const DCS = [[0.1, -0.2, 0.3], [-0.35, 0.45, -0.05], [0, 0, 0], [0.5, 0.5, 0.5], [-0.5, -0.5, 0.25], [0.2, 0.1, -0.4]];
    let posOk = true; let scaleOk = true; let dcOk = true; let opOk = true;
    for (let i = 0; i < 6; i++) {
      for (let k = 0; k < 3; k++) {
        posOk &&= near(d.positions[i * 3 + k], POS[i][k], Math.max(0.02, Math.abs(POS[i][k]) * 0.002));
        scaleOk &&= near(Math.log(d.scales[i * 3 + k]), LOGS[i][k], 1e-5);
        dcOk &&= near(d.colorCoefs[i * 3 + k], DCS[i][k], 1e-5);
      }
      opOk &&= near(d.opacities[i], OPS[i], 0.012);
    }
    check('fixture6 positions (log-domain dequantize)', posOk);
    check('fixture6 scales are exp(codebook)', scaleOk);
    check('fixture6 colours are the DC codebook values', dcOk);
    check('fixture6 opacities are (byte/204)^2, over-unity kept', opOk);
    const dot = Math.abs(d.rotations[4] * 0.5 + d.rotations[5] * 0.5 + d.rotations[6] * 0.5 + d.rotations[7] * 0.5);
    check('fixture6 rotation 1 is the exp-map of (0.5,0.5,0.5,0.5)', dot > 0.999, `dot=${dot}`);
    const PAL0 = [0.10, 0.05, -0.10, -0.20, 0.15, 0.20, 0.30, -0.25, -0.30];
    check('fixture6 sh1 is the palette entry in f_rest order',
      d.sh1 !== null && PAL0.every((v, j) => near(d.sh1[j], v, 1e-5)),
      d.sh1 ? `got ${[...d.sh1.slice(0, 9)]}` : 'sh1 null');
  }
}

/* ---- (b) splat-transform fixture, pure decode ---- */
const plyBuf = readFileSync(join(FIX, 'fixture5.ply'));
const plyCols = M.parseGaussianSplatPly(toAb(plyBuf));
check('PLY path reads the source fixture', plyCols !== null);
{
  const meta = M.parseSogMeta(JSON.stringify(dump5.meta));
  const d = M.decodeSogPixels(meta, imagesFromDump(dump5));
  check('fixture5 decodes without a palette', d !== null && d.count === 5 && d.sh1 === null);
  if (d && plyCols) {
    let worst = 0;
    for (let i = 0; i < 5; i++) {
      let best = Infinity;
      for (let j = 0; j < plyCols.count; j++) {
        const dd = (d.positions[i * 3] - plyCols.centerData[j * 4]) ** 2
          + (d.positions[i * 3 + 1] - plyCols.centerData[j * 4 + 1]) ** 2
          + (d.positions[i * 3 + 2] - plyCols.centerData[j * 4 + 2]) ** 2;
        best = Math.min(best, dd);
      }
      worst = Math.max(worst, Math.sqrt(best));
    }
    check('fixture5 positions match the PLY set (spatial reorder)', worst < 0.05, `worst=${worst}`);
  }
}

/* ---- (c) bundled form end to end ---- */
{
  const sogBuf = readFileSync(join(FIX, 'fixture5.sog'));
  const cols = await M.parseGaussianSplatSogBundle(toAb(sogBuf), 0, injectedDecoder);
  check('bundled .sog reads with the injected decoder', cols !== null);
  if (cols && plyCols) {
    check('bundle count agrees with the PLY set', cols.count === plyCols.count, `${cols.count} vs ${plyCols.count}`);
    check('bundle set carries no sh1 (degree-0 source)', cols.sh1Data == null && !cols.hasSh1);
    let worst = 0;
    for (let i = 0; i < cols.count; i++) {
      let best = Infinity;
      for (let j = 0; j < plyCols.count; j++) {
        const dd = (cols.centerData[i * 4] - plyCols.centerData[j * 4]) ** 2
          + (cols.centerData[i * 4 + 1] - plyCols.centerData[j * 4 + 1]) ** 2
          + (cols.centerData[i * 4 + 2] - plyCols.centerData[j * 4 + 2]) ** 2;
        best = Math.min(best, dd);
      }
      worst = Math.max(worst, Math.sqrt(best));
    }
    check('bundle positions land on the PLY positions', worst < 0.05, `worst=${worst}`);
  }
}

/* ---- (d) unbundled file set with palette ---- */
{
  const metaText = readFileSync(join(FIX, 'fixture6-sog', 'meta.json'), 'utf8');
  const readFile = async (name) => {
    try { return new Uint8Array(readFileSync(join(FIX, 'fixture6-sog', name))); } catch { return null; }
  };
  const cols = await M.parseGaussianSplatSogSet(metaText, readFile, 0, injectedDecoder);
  check('file set reads', cols !== null);
  if (cols) {
    check('file set count is 6', cols.count === 6);
    check('file set carries the sh1 payload', cols.sh1Data != null && cols.hasSh1);
    if (cols.sh1Data) {
      // SplatColumns.sh1Data layout: 12 floats per texel,
      // one vec4 per degree-1 coefficient holding its RGB
      // triple (from the f_rest-ordered channels) plus a
      // zero pad — see fillSplatPayloads.
      const TRIPLES = [[0.10, -0.20, 0.30], [0.05, 0.15, -0.25], [-0.10, 0.20, -0.30]];
      check('payload sh1[0] is palette entry 0 (per-coefficient RGB vec4s)',
        TRIPLES.every((t, k) => t.every((v, c) => near(cols.sh1Data[k * 4 + c], v, 1e-5)) && cols.sh1Data[k * 4 + 3] === 0),
        `got ${[...cols.sh1Data.slice(0, 12)]}`);
    }
    check('over-unity opacity is clamped in the payload', near(cols.paramData[3 * 4 + 3], 1, 1e-6),
      `got ${cols.paramData[3 * 4 + 3]}`);
  }
  const missing = await M.parseGaussianSplatSogSet(
    metaText,
    async (name) => (name === 'scales.webp' ? null : readFile(name)),
    0, injectedDecoder,
  );
  check('a missing image rejects the set', missing === null);
  const overCap = await M.parseGaussianSplatSogSet(
    metaText.replace('"count": 6', '"count": 2000000'),
    readFile, 0, injectedDecoder,
  );
  check('an over-cap count rejects the set', overCap === null);
}

/* ---- (e) rejection discipline ---- */
{
  check('version 2 meta is rejected', M.parseSogMeta('{"version": 2}') === null);
  check('garbage bundle is rejected', (await M.unzipSogBundle(new Uint8Array([1, 2, 3, 4]))) === null);
  const sogBuf = readFileSync(join(FIX, 'fixture5.sog'));
  check('truncated bundle is rejected', (await M.unzipSogBundle(sogBuf.subarray(0, sogBuf.length - 30))) === null);
  const images = imagesFromDump(dump6);
  const labels = images.get('shN_labels.webp');
  labels.data[0] = 9; // palette has 4 entries
  const meta = M.parseSogMeta(JSON.stringify(dump6.meta));
  check('an out-of-range palette label rejects the decode', M.decodeSogPixels(meta, images) === null);
}

/* ---- (f) async dispatch ---- */
{
  const sogBuf = readFileSync(join(FIX, 'fixture5.sog'));
  const viaDispatch = await M.parseGaussianSplatFileAsync(toAb(sogBuf), 'scene.sog');
  check('.sog dispatch returns null without a platform decoder (no throw)', viaDispatch === null);
  const plyViaDispatch = await M.parseGaussianSplatFileAsync(toAb(plyBuf), 'scene.ply');
  check('.ply still resolves through the async dispatch', plyViaDispatch !== null);
}

try { unlinkSync(BUNDLE); } catch { /* bundle cleanup is best-effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
