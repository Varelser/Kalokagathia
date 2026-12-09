// SPLAT-S3-KHR: the KHR_gaussian_splatting reader's full
// ratified surface — quantized accessors, multiple splat
// primitives, SH degrees 1-3 — plus the draft SPZ-compression
// child extension, decoded through the SPZ path.
// Run: node scripts/khr-read.test.mjs
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'khr-read-'));
const bundlePath = join(tmp, 'bundle.mjs');
await build({
  stdin: {
    contents: [
      `export { parseGlb, readSplats, findSpzCompressionBlobs } from '${join(ROOT, 'lib/gaussianSplattingExport.ts')}';`,
      `export { parseGaussianSplatGlb, parseGaussianSplatGlbAsync, parseGaussianSplatFile, parseGaussianSplatFileAsync, parseGaussianSplatPly } from '${join(ROOT, 'lib/gaussianSplatIngest.ts')}';`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const M = await import(bundlePath);

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;
const EXT = 'KHR_gaussian_splatting';

/* ------- a small GLB assembler for shapes the product
 * writer cannot emit (quantized accessors, SH degrees,
 * several primitives, the SPZ child) ------- */
const CT = { f32: 5126, i8: 5120, u8: 5121, i16: 5122, u16: 5123 };
function assembleGlb(primitives, extraViews = []) {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let offset = 0;
  const push = (bytes, accessorDef) => {
    while (offset % 4 !== 0) { chunks.push(new Uint8Array([0])); offset += 1; }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    chunks.push(bytes); offset += bytes.byteLength;
    if (accessorDef) { accessors.push({ bufferView: bufferViews.length - 1, ...accessorDef }); return accessors.length - 1; }
    return bufferViews.length - 1;
  };
  const prims = primitives.map((p) => {
    const attributes = {};
    for (const [name, a] of Object.entries(p.attributes ?? {})) {
      const bytes = new Uint8Array(a.data.buffer, a.data.byteOffset, a.data.byteLength);
      attributes[name] = push(bytes, { componentType: a.ct, count: a.data.length / a.per, type: a.type, ...(a.normalized ? { normalized: true } : {}) });
    }
    return { attributes, mode: p.mode ?? 0, ...(p.extensions ? { extensions: p.extensions } : {}) };
  });
  for (const v of extraViews) push(v, null);
  const binLen = offset;
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binLen }],
    bufferViews, accessors,
    meshes: [{ primitives: prims }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + jsonPadded + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonPadded, true); dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonPadded); // JSON chunk padding is spaces
  out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonPadded, binLen, true); dv.setUint32(24 + jsonPadded, 0x004e4942, true);
  let o = 28 + jsonPadded;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}
const f32 = (arr) => ({ data: new Float32Array(arr), ct: CT.f32, per: 1, type: 'SCALAR' });
const vec = (arr, n, extra = {}) => ({ data: new Float32Array(arr), ct: CT.f32, per: n, type: n === 3 ? 'VEC3' : 'VEC4', ...extra });
function baseAttrs({ positions, rotations, scales, opacities, sh0, extra = {} }) {
  return {
    POSITION: vec(positions, 3),
    [`${EXT}:ROTATION`]: vec(rotations, 4),
    [`${EXT}:SCALE`]: vec(scales, 3),
    [`${EXT}:OPACITY`]: f32(opacities),
    [`${EXT}:SH_DEGREE_0_COEF_0`]: vec(sh0, 3),
    ...extra,
  };
}
const baseExt = (extra = {}) => ({ [EXT]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', ...extra } });
const toAB = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

/* ------- (a) quantized accessors ------- */
{
  // rotation snorm8, scale uint8 raw, opacity unorm16
  const rots = [0, 0, 0, 1, 0.5, -0.5, 0.5, 0.5];
  const rotQ = new Int8Array(rots.map((v) => Math.round(v * 127)));
  const scales = [1, 2, 3, 2, 1, 1];
  const ops = [0.25, 0.8];
  const opQ = new Uint16Array(ops.map((v) => Math.round(v * 65535)));
  const glb = assembleGlb([{
    attributes: {
      POSITION: vec([0, 0, 0, 1, 0, 0], 3),
      [`${EXT}:ROTATION`]: { data: rotQ, ct: CT.i8, per: 4, type: 'VEC4', normalized: true },
      [`${EXT}:SCALE`]: { data: new Uint8Array(scales), ct: CT.u8, per: 3, type: 'VEC3' },
      [`${EXT}:OPACITY`]: { data: opQ, ct: CT.u16, per: 1, type: 'SCALAR', normalized: true },
      [`${EXT}:SH_DEGREE_0_COEF_0`]: vec([0.1, 0.2, 0.3, -0.1, 0, 0.1], 3),
    },
    extensions: baseExt(),
  }]);
  const { json, bin } = M.parseGlb(glb);
  const read = M.readSplats(json, bin);
  check('quantized accessors decode', read.count === 2
    && rots.every((v, i) => near(read.rotations[i], v, 1 / 127 + 1e-6))
    && scales.every((v, i) => read.scales[i] === v)
    && ops.every((v, i) => near(read.opacities[i], v, 1 / 65535 + 1e-6)),
    `rots ${[...read.rotations]} scales ${[...read.scales]} ops ${[...read.opacities]}`);
  const cols = M.parseGaussianSplatGlb(toAB(glb));
  check('quantized GLB lands in the payload', !!cols && cols.count === 2);
}
{
  // scale unorm8 (normalized)
  const scales = [0.25, 0.5, 0.75];
  const sQ = new Uint8Array(scales.map((v) => Math.round(v * 255)));
  const glb = assembleGlb([{
    attributes: baseAttrs({
      positions: [0, 0, 0], rotations: [0, 0, 0, 1], scales: [1, 1, 1], opacities: [1], sh0: [0, 0, 0],
      extra: {},
    }),
    extensions: baseExt(),
  }]);
  // swap the SCALE accessor for the quantized one by rebuilding:
  const glb2 = assembleGlb([{
    attributes: {
      POSITION: vec([0, 0, 0], 3),
      [`${EXT}:ROTATION`]: vec([0, 0, 0, 1], 4),
      [`${EXT}:SCALE`]: { data: sQ, ct: CT.u8, per: 3, type: 'VEC3', normalized: true },
      [`${EXT}:OPACITY`]: f32([1]),
      [`${EXT}:SH_DEGREE_0_COEF_0`]: vec([0, 0, 0], 3),
    },
    extensions: baseExt(),
  }]);
  void glb;
  const { json, bin } = M.parseGlb(glb2);
  const read = M.readSplats(json, bin);
  check('unorm8 scale dequantizes by /255', scales.every((v, i) => near(read.scales[i], v, 1 / 255 + 1e-6)), `${[...read.scales]}`);
}

/* ------- (b) SH degrees ------- */
const shPrim = (extraAttrs) => ({
  attributes: baseAttrs({
    positions: [0, 0, 0, 1, 1, 1], rotations: [0, 0, 0, 1, 0, 0, 0, 1],
    scales: [1, 1, 1, 1, 1, 1], opacities: [1, 1], sh0: [0, 0, 0, 0, 0, 0],
    extra: extraAttrs,
  }),
  extensions: baseExt(),
});
const coef = (vals) => vec(vals, 3);
{
  // degree 1: coef_k are per-splat RGB triples; f_rest order
  // is channel-major with k = m order.
  const d1 = {
    [`${EXT}:SH_DEGREE_1_COEF_0`]: coef([1, 2, 3, 4, 5, 6]),
    [`${EXT}:SH_DEGREE_1_COEF_1`]: coef([7, 8, 9, 10, 11, 12]),
    [`${EXT}:SH_DEGREE_1_COEF_2`]: coef([13, 14, 15, 16, 17, 18]),
  };
  const glb = assembleGlb([shPrim(d1)]);
  const { json, bin } = M.parseGlb(glb);
  const read = M.readSplats(json, bin);
  // splat 0: channel-major [R: 1,7,13, G: 2,8,14, B: 3,9,15]
  const want0 = [1, 7, 13, 2, 8, 14, 3, 9, 15];
  check('degree 1 repacks into f_rest order', !!read.sh1 && want0.every((v, i) => read.sh1[i] === v), `${read.sh1 && [...read.sh1.slice(0, 9)]}`);
  const cols = M.parseGaussianSplatGlb(toAB(glb));
  check('degree 1 lands as the sh1 payload', !!cols && cols.hasSh1);
  // degree 2 complete: accepted, degree 1 kept
  const d2 = {};
  for (let k = 0; k < 5; k++) d2[`${EXT}:SH_DEGREE_2_COEF_${k}`] = coef(new Array(6).fill(k));
  const glb2 = assembleGlb([shPrim({ ...d1, ...d2 })]);
  const read2 = M.readSplats(...Object.values(M.parseGlb(glb2)));
  check('degree 2 complete is validated and dropped', !!read2.sh1 && read2.count === 2);
  // degree 2 partial: rejected
  const d2p = {};
  for (let k = 0; k < 4; k++) d2p[`${EXT}:SH_DEGREE_2_COEF_${k}`] = coef(new Array(6).fill(k));
  check('degree 2 partial rejects the file', M.parseGaussianSplatGlb(toAB(assembleGlb([shPrim({ ...d1, ...d2p })]))) === null);
  // degree 2 without degree 1: rejected
  check('degree 2 without degree 1 rejects the file', M.parseGaussianSplatGlb(toAB(assembleGlb([shPrim(d2)]))) === null);
}

/* ------- (c) multiple primitives ------- */
{
  const p1 = {
    attributes: baseAttrs({ positions: [0, 0, 0, 1, 0, 0], rotations: [0, 0, 0, 1, 0, 0, 0, 1], scales: [1, 1, 1, 1, 1, 1], opacities: [0.5, 0.5], sh0: [0, 0, 0, 0, 0, 0] }),
    extensions: baseExt(),
  };
  const p2 = {
    attributes: baseAttrs({ positions: [2, 0, 0, 3, 0, 0, 4, 0, 0], rotations: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], scales: [1, 1, 1, 1, 1, 1, 1, 1, 1], opacities: [0.5, 0.5, 0.5], sh0: new Array(9).fill(0) }),
    extensions: baseExt(),
  };
  const glb = assembleGlb([p1, p2]);
  const read = M.readSplats(...Object.values(M.parseGlb(glb)));
  check('two primitives concatenate', read.count === 5 && read.primitiveCount === 2
    && [0, 1, 2, 3, 4].every((v, i) => read.positions[i * 3] === v), `count ${read.count}`);
  const pBad = { ...p2, extensions: { [EXT]: { kernel: 'ellipse', colorSpace: 'lin_rec709_display' } } };
  check('mismatched colorSpace rejects the file', M.parseGaussianSplatGlb(toAB(assembleGlb([p1, pBad]))) === null);
}

/* ------- (d) COLOR_0 is not the splat colour source ------- */
{
  const glb = assembleGlb([{
    attributes: baseAttrs({
      positions: [0, 0, 0], rotations: [0, 0, 0, 1], scales: [1, 1, 1], opacities: [1],
      sh0: [0, 1, 0], // green via SH
      extra: { COLOR_0: vec([1, 0, 0, 1], 4) }, // red fallback
    }),
    extensions: baseExt(),
  }]);
  const cols = M.parseGaussianSplatGlb(toAB(glb));
  check('COLOR_0 fallback does not override SH colour', !!cols
    && near(cols.colorData[0], 0.5, 1e-5) && near(cols.colorData[1], 0.5 + 0.2820947917738781, 1e-5),
    cols ? `${cols.colorData[0]},${cols.colorData[1]}` : 'null');
}

/* ------- (e) SPZ-compression child extension ------- */
{
  const spzGzip = new Uint8Array(readFileSync(join(HERE, 'fixtures', 'spz', 'fixture5-v2.spz')));
  const spzRaw = gunzipSync(spzGzip);
  const plyBuf = readFileSync(join(HERE, 'fixtures', 'spz', 'fixture5.ply'));
  const plyCols = M.parseGaussianSplatPly(toAB(new Uint8Array(plyBuf)));
  const childPrim = (viewIndex) => ({
    attributes: {},
    extensions: {
      [EXT]: {
        kernel: 'ellipse', colorSpace: 'srgb_rec709_display',
        extensions: { [`${EXT}_compression_spz_2`]: { bufferView: viewIndex } },
      },
    },
  });
  // the blob is bufferView 0 when there are no accessors:
  // assembleGlb appends extra views after accessor views, and
  // the child primitive has none, so the blob view index is 0.
  const glbGzip = assembleGlb([childPrim(0)], [spzGzip]);
  check('gzip SPZ blob is not read on the synchronous path', M.parseGaussianSplatGlb(toAB(glbGzip)) === null);
  const colsAsync = await M.parseGaussianSplatFileAsync(toAB(glbGzip), 'child.glb');
  check('gzip SPZ blob reads through the async dispatch', !!colsAsync && !!plyCols && colsAsync.count === plyCols.count,
    colsAsync ? `count ${colsAsync.count}` : 'null');
  if (colsAsync && plyCols) {
    let ok = true;
    for (let i = 0; i < plyCols.centerData.length; i++) if (!near(colsAsync.centerData[i], plyCols.centerData[i], 1e-4)) ok = false;
    check('SPZ child payload matches the PLY read of the same scene', ok);
  }
  const glbRaw = assembleGlb([childPrim(0)], [spzRaw]);
  const colsRaw = M.parseGaussianSplatGlb(toAB(glbRaw));
  check('raw SPZ blob reads on the synchronous path', !!colsRaw && !!plyCols && colsRaw.count === plyCols.count);
  const blobs = M.findSpzCompressionBlobs(...Object.values(M.parseGlb(glbRaw)));
  check('blob locator returns the declared bufferView bytes', !!blobs && blobs.length === 1 && blobs[0].byteLength === spzRaw.byteLength);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
