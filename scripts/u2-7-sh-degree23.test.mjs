// U2-7 dedicated test: SH degrees 2/3 coefficient retention
// (S5 stage 2) — the input-side round trip fixed FIRST
// (the unit's start condition): every reader (PLY / SPZ /
// SOG / KHR GLB) carries degree 2/3 coefficients into the
// column payload, the retained table and the edit rebuild
// without loss; the CPU evaluation twin matches hand
// arithmetic; the shader variant extends only at degree
// >= 2; degree 0/1 inputs keep the stage-1 shapes exactly.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.u2-7-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const eqArr = (a, b) => !!a && !!b && a.length === b.length && [...a].every((v, i) => v === b[i]);

await build({
  stdin: {
    contents: `
      export { evaluateSplatSh1Color, evaluateSplatShExtendedColor, SH_DEGREE_1_BASIS, SH_DEGREE_2_BASIS, SH_DEGREE_3_BASIS, shRestCoefficientsPerSplat, shRestBlockRows } from './lib/gpgpuSplatSh.ts';
      export { parseGaussianSplatFile, parseGaussianSplatGlb, parseGaussianSplatSpz } from './lib/gaussianSplatIngest.ts';
      export { buildSplatColumnsFromChannels } from './lib/gpgpuSplatColumns.ts';
      export { decodeSpzPacked } from './lib/gaussianSplatSpz.ts';
      export { parseSogMeta, decodeSogPixels } from './lib/gaussianSplatSog.ts';
      export { parseGlb, readSplats } from './lib/gaussianSplattingExport.ts';
      export { buildSplatColumns } from './lib/gpgpuSplatColumns.ts';
      export { buildSplatLod } from './lib/gpgpuSplatLod.ts';
      export { buildStreamedDisplayChannels } from './lib/gaussianSplatStream.ts';
      export { buildSplatVert } from './components/gpgpuShaderSplats.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
const toAb = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

/* ---------- layout helpers (independent restatements) ---------- */
// PLY f_rest order: channel-major, perChannel coefficients
// per channel; bands 2/3 restriction starts at index 3.
const restExpected = (rest, perChannel, c, j) => rest[c * perChannel + j];
const shRestAt = (rest, perChannel, perRest, c, t) => rest[c * perChannel + 3 + t];
// Payload texel for rest coefficient t of splat (sx, sy):
// x = sx*3 + t%3, y = sy*rows + floor(t/3), width texSize*3.
function payloadAt(cols, s, t, c) {
  const texSize = Math.ceil(Math.sqrt(cols.count));
  const rows = M.shRestBlockRows(cols.shDegree);
  const sx = s % texSize;
  const sy = Math.floor(s / texSize);
  const x = sx * 3 + (t % 3);
  const y = sy * rows + Math.floor(t / 3);
  return cols.shRestData[(y * texSize * 3 + x) * 4 + c];
}

/* ---------- 1. CPU twin: hand arithmetic ---------- */
{
  const C1 = M.SH_DEGREE_1_BASIS;
  const [a, b, c2, d, e] = M.SH_DEGREE_2_BASIS;
  const [f, g, h, i3, j3, k3, l3] = M.SH_DEGREE_3_BASIS;
  check('SH_DEGREE_2_BASIS constants are the 3DGS values', a === 1.0925484305920792 && c2 === 0.31539156525252005 && e === 0.5462742152960396);
  check('SH_DEGREE_3_BASIS constants are the 3DGS values', f === -0.5900435899266435 && g === 2.890611442640554 && i3 === 0.3731763325901154);
  check('rest sizes', M.shRestCoefficientsPerSplat(1) === 0 && M.shRestCoefficientsPerSplat(2) === 15 && M.shRestCoefficientsPerSplat(3) === 36
    && M.shRestBlockRows(2) === 2 && M.shRestBlockRows(3) === 4);

  const dc = [0.2, 0.3, 0.4];
  const sh1 = new Float32Array(9);
  const rest3 = new Float32Array(36);
  for (let t = 0; t < 9; t++) sh1[t] = (t + 1) / 16;
  for (let t = 0; t < 36; t++) rest3[t] = (t + 1) / 64;
  // Direction +Z: band2 -> C2[2]*2*c5 only; band3 -> C3[3]*2*c11 only.
  const zOut = M.evaluateSplatShExtendedColor(dc, sh1, rest3, 0, 0, 1);
  for (let ch = 0; ch < 3; ch++) {
    const want = Math.max(0, dc[ch] + C1 * sh1[ch * 3 + 1] + c2 * 2 * rest3[ch * 12 + 2] + i3 * 2 * rest3[ch * 12 + 8]);
    check(`twin +Z channel ${ch}`, near(zOut[ch], want, 1e-12), `${zOut[ch]} vs ${want}`);
  }
  // Direction +X (band 1 carries -x on coefficient 2, the
  // stage-1 twin's form): band2 -> C2[2]*(2zz-xx-yy) = -C2[2]
  // on c5 and C2[4]*(xx-yy) on c7; band3 -> C3[4]*x*(4zz-xx-yy)
  // = -C3[4] on c12 and C3[6]*x*(xx-3yy) on c14.
  const xOut = M.evaluateSplatShExtendedColor(dc, sh1, rest3, 1, 0, 0);
  for (let ch = 0; ch < 3; ch++) {
    const want = Math.max(0, dc[ch] - C1 * sh1[ch * 3 + 2]
      - c2 * rest3[ch * 12 + 2] + e * rest3[ch * 12 + 4]
      - j3 * rest3[ch * 12 + 9] + l3 * rest3[ch * 12 + 11]);
    check(`twin +X channel ${ch}`, near(xOut[ch], want, 1e-12), `${xOut[ch]} vs ${want}`);
  }
  // Mixed direction, full formula restated independently.
  {
    const len = Math.hypot(1, 2, 3);
    const [x, y, z] = [1 / len, 2 / len, 3 / len];
    const xx = x * x, yy = y * y, zz = z * z;
    const out = M.evaluateSplatShExtendedColor(dc, sh1, rest3, 1, 2, 3);
    for (let ch = 0; ch < 3; ch++) {
      const q = (t) => rest3[ch * 12 + t];
      let want = dc[ch] + C1 * (-y * sh1[ch * 3] + z * sh1[ch * 3 + 1] - x * sh1[ch * 3 + 2]);
      want += a * (x * y) * q(0) + b * (y * z) * q(1) + c2 * (2 * zz - xx - yy) * q(2) + d * (x * z) * q(3) + e * (xx - yy) * q(4);
      want += f * y * (3 * xx - yy) * q(5) + g * (x * y * z) * q(6) + h * y * (4 * zz - xx - yy) * q(7) + i3 * z * (2 * zz - 3 * xx - 3 * yy) * q(8)
        + j3 * x * (4 * zz - xx - yy) * q(9) + k3 * z * (xx - yy) * q(10) + l3 * x * (xx - 3 * yy) * q(11);
      check(`twin mixed channel ${ch}`, near(out[ch], Math.max(0, want), 1e-12), `${out[ch]} vs ${want}`);
    }
  }
  // Degree 2 stops after band 2.
  {
    const rest2 = new Float32Array(15);
    for (let t = 0; t < 15; t++) rest2[t] = (t + 1) / 64;
    const out = M.evaluateSplatShExtendedColor(dc, sh1, rest2, 0, 0, 1);
    const want = Math.max(0, dc[0] + C1 * sh1[1] + c2 * 2 * rest2[2]);
    check('twin degree 2 stops at band 2', near(out[0], want, 1e-12), `${out[0]} vs ${want}`);
  }
  // Degree 1 equivalence: exact, value for value.
  for (const [x, y, z] of [[0, 0, 1], [1, 2, 3], [-2, 0.5, 4], [0, 0, 0]]) {
    const a1 = M.evaluateSplatSh1Color(dc, sh1, x, y, z);
    const a2 = M.evaluateSplatShExtendedColor(dc, sh1, null, x, y, z);
    check(`twin degree-1 exact at (${x},${y},${z})`, eqArr(a1, a2), `${a1} vs ${a2}`);
  }
  const clamped = M.evaluateSplatShExtendedColor(dc, sh1, new Float32Array(36).fill(-40), 0, 0, 1);
  check('twin clamps at zero', clamped.every((v) => v === 0));
}

/* ---------- 2. PLY round trip (binary degree 3, ASCII degree 2) ---------- */
const PROPS = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
function plyBinary(restCount, splats) {
  const props = [...PROPS, ...Array.from({ length: restCount }, (_, i) => `f_rest_${i}`)];
  const header = ['ply', 'format binary_little_endian 1.0', `element vertex ${splats.length}`, ...props.map((p) => `property float ${p}`), 'end_header'].join('\n') + '\n';
  const hb = new TextEncoder().encode(header);
  const body = new Float32Array(props.length * splats.length);
  splats.forEach((rest, s) => {
    const o = s * props.length;
    body[o + 10] = 1; // rot_0
    body[o + 6] = 0; // opacity raw (logit domain; finite)
    rest.forEach((v, i) => { body[o + PROPS.length + i] = v; });
  });
  const buf = new ArrayBuffer(hb.length + body.byteLength);
  new Uint8Array(buf).set(hb, 0);
  new Uint8Array(buf).set(new Uint8Array(body.buffer), hb.length);
  return buf;
}
{
  const rest0 = Array.from({ length: 45 }, (_, i) => (i + 1) / 64);
  const rest1 = Array.from({ length: 45 }, (_, i) => 2 + (i + 1) / 64);
  const cols = M.parseGaussianSplatFile(plyBinary(45, [rest0, rest1]), 'd3.ply');
  check('PLY degree 3 reads', !!cols && cols.count === 2);
  check('PLY degree 3 degree + payloads present', !!cols && cols.shDegree === 3 && !!cols.sh1Data && !!cols.shRestData);
  if (cols?.shRestData) {
    let okAll = true;
    let firstBad = '';
    for (const [s, rest] of [rest0, rest1].entries()) {
      for (let c = 0; c < 3; c++) {
        for (let t = 0; t < 12; t++) {
          const got = payloadAt(cols, s, t, c);
          const want = shRestAt(rest, 15, 12, c, t);
          if (got !== want) { okAll = false; firstBad ||= `rest s=${s} t=${t} c=${c}: ${got} vs ${want}`; }
        }
        for (let k = 0; k < 3; k++) {
          // sh1 texel k of splat (sx, sy) sits at
          // (sx*3 + k, sy) in a (texSize*3) x texSize image
          // (the splat's three texels are contiguous).
          const texSize = 2;
          const idx = ((Math.floor(s / texSize)) * texSize * 3 + (s % texSize) * 3 + k) * 4 + c;
          const got = cols.sh1Data[idx];
          const want = restExpected(rest, 15, c, k);
          if (got !== want) { okAll = false; firstBad ||= `sh1 s=${s} k=${k} c=${c}: ${got} vs ${want}`; }
        }
      }
    }
    check('PLY degree 3 payload holds every coefficient exactly', okAll, firstBad);
    // Retained table: shrest_j in shRest array order.
    const t = cols.table;
    const colIdx = t.columns.indexOf('shrest_0');
    check('retained table carries shrest_0..35', colIdx >= 0 && t.columns.indexOf('shrest_35') === colIdx + 35);
    let tableOk = colIdx >= 0;
    if (tableOk) {
      for (const [s, rest] of [rest0, rest1].entries()) {
        for (let jj = 0; jj < 36; jj++) {
          const c = Math.floor(jj / 12);
          const tt = jj % 12;
          if (t.rows[s][colIdx + jj] !== shRestAt(rest, 15, 12, c, tt)) tableOk = false;
        }
      }
    }
    check('retained table holds every rest coefficient exactly', tableOk);
    // Edit rebuild from the retained table.
    const rebuilt = M.buildSplatColumns(cols.table);
    check('edit rebuild keeps degree 3 + payload identical', !!rebuilt && rebuilt.shDegree === 3 && eqArr(rebuilt.shRestData, cols.shRestData) && eqArr(rebuilt.sh1Data, cols.sh1Data));
  }
}
{
  // ASCII degree 2.
  const rest = Array.from({ length: 24 }, (_, i) => (i + 1) / 32);
  const props = [...PROPS, ...rest.map((_, i) => `f_rest_${i}`)];
  const header = ['ply', 'format ascii 1.0', 'element vertex 1', ...props.map((p) => `property float ${p}`), 'end_header'].join('\n');
  const row = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, ...rest];
  const cols = M.parseGaussianSplatFile(new TextEncoder().encode(`${header}\n${row.join(' ')}\n`).buffer, 'd2.ply');
  check('PLY degree 2 degree + payload', !!cols && cols.shDegree === 2 && !!cols.shRestData);
  if (cols?.shRestData) {
    let okAll = cols.shRestData.length === 1 * 3 * 4 * 2;
    for (let c = 0; c < 3; c++) for (let t = 0; t < 5; t++) {
      if (payloadAt(cols, 0, t, c) !== shRestAt(rest, 8, 5, c, t)) okAll = false;
    }
    check('PLY degree 2 payload exact (5 per channel, 2 rows)', okAll);
  }
}
{
  // Degree 1 shape unchanged; partial and non-finite drop whole.
  const d1 = M.parseGaussianSplatFile(plyBinary(9, [Array.from({ length: 9 }, (_, i) => i / 8)]), 'd1.ply');
  check('PLY degree 1 keeps the stage-1 shape', !!d1 && d1.shDegree === 1 && !!d1.sh1Data && d1.shRestData === null);
  const partial = M.parseGaussianSplatFile(plyBinary(12, [Array.from({ length: 12 }, () => 0.5)]), 'p.ply');
  check('PLY partial f_rest (12) drops to DC-only', !!partial && partial.sh1Data === null && partial.shRestData === null && partial.shDegree === 0);
  const nanRest = Array.from({ length: 45 }, (_, i) => (i + 1) / 64);
  nanRest[44] = NaN;
  const nanCols = M.parseGaussianSplatFile(plyBinary(45, [nanRest]), 'n.ply');
  check('PLY one non-finite f_rest drops the whole SH', !!nanCols && nanCols.sh1Data === null && nanCols.shRestData === null);
}

/* ---------- 3. SPZ v3 hand pack, degree 3 ---------- */
{
  const count = 1;
  const header = new Uint8Array(16);
  header.set([0x4e, 0x47, 0x53, 0x50]);
  const dv = new DataView(header.buffer);
  dv.setUint32(4, 3, true); // version 3
  dv.setUint32(8, count, true);
  header[12] = 3; // shDegree
  header[13] = 12; // fractionalBits
  const i24 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff];
  // v3 rotation: smallest-three u32 — largest index 3 (w),
  // three 10-bit fields at the 1/sqrt(2) midpoint (512).
  const rotWord = (3 * 2 ** 30) + (512 * 2 ** 20) + (512 * 2 ** 10) + 512;
  const body = [
    ...i24(2048), ...i24(-1024), ...i24(4096), // position fixed-point
    200, // alpha
    128, 128, 128, // colours
    128, 128, 128, // scales
    rotWord & 0xff, (rotWord >> 8) & 0xff, (rotWord >> 16) & 0xff, (rotWord >> 24) & 0xff,
  ];
  // SH stream: coefficient-major, byte(j, c) = 128 + (j*3 + c).
  const shBytes = [];
  for (let jj = 0; jj < 15; jj++) for (let c = 0; c < 3; c++) shBytes.push(128 + jj * 3 + c);
  const packed = gzipSync(Buffer.concat([Buffer.from(header), Buffer.from([...body, ...shBytes])]));
  const { gunzipSync } = await import('node:zlib');
  const decRaw = M.decodeSpzPacked(new Uint8Array(gunzipSync(packed)));
  check('SPZ v3 degree 3 decodes (rest length 36)', !!decRaw && !!decRaw.shRest && decRaw.shRest.length === 36);
  const FLIP1 = [-1, -1, 1];
  const FLIPR = { 3: -1, 4: 1, 5: 1, 6: -1, 7: 1, 8: -1, 9: 1, 10: -1, 11: -1, 12: 1, 13: -1, 14: 1 };
  if (decRaw) {
    let okAll = !!decRaw.sh1 && !!decRaw.shRest;
    if (okAll) {
      for (let c = 0; c < 3; c++) {
        for (let jj = 0; jj < 3; jj++) {
          if (decRaw.sh1[c * 3 + jj] !== ((jj * 3 + c) / 128) * FLIP1[jj]) okAll = false;
        }
        for (let jj = 3; jj < 15; jj++) {
          if (decRaw.shRest[c * 12 + (jj - 3)] !== ((jj * 3 + c) / 128) * FLIPR[jj]) okAll = false;
        }
      }
    }
    check('SPZ degree 3 coefficients decode with the frame flips', okAll);
  }
  const cols = await M.parseGaussianSplatSpz(toAb(packed));
  check('SPZ degree 3 lands degree 3 payloads', !!cols && cols.shDegree === 3 && !!cols.shRestData);
  if (cols?.shRestData && decRaw?.shRest) {
    let okAll = true;
    for (let c = 0; c < 3; c++) for (let t = 0; t < 12; t++) {
      if (payloadAt(cols, 0, t, c) !== decRaw.shRest[c * 12 + t]) okAll = false;
    }
    check('SPZ degree 3 payload matches the decode exactly', okAll);
  }
}

/* ---------- 4. SOG synthetic degree 3 ---------- */
{
  const codebook = Array.from({ length: 256 }, (_, i) => i);
  const meta = M.parseSogMeta(JSON.stringify({
    version: 3, count: 2,
    means: { mins: [0, 0, 0], maxs: [0, 0, 0], files: ['means_l.webp', 'means_u.webp'] },
    scales: { codebook, files: ['scales.webp'] },
    quats: { files: ['quats.webp'] },
    sh0: { codebook, files: ['sh0.webp'] },
    shN: { count: 64, bands: 3, codebook, files: ['shN_centroids.webp', 'shN_labels.webp'] },
  }));
  check('SOG synthetic meta parses', !!meta);
  const img = (w, h, fill) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) fill(data, p);
    return { width: w, height: h, data };
  };
  const centIdx = (label, j, ch) => (j * 7 + label * 50 + ch * 13) % 256;
  const images = new Map([
    ['means_l.webp', img(2, 1, () => {})],
    ['means_u.webp', img(2, 1, () => {})],
    ['scales.webp', img(2, 1, () => {})],
    ['quats.webp', img(2, 1, (d, p) => { d[p * 4] = 128; d[p * 4 + 1] = 128; d[p * 4 + 2] = 128; d[p * 4 + 3] = 255; })],
    ['sh0.webp', img(2, 1, (d, p) => { d[p * 4] = 10; d[p * 4 + 1] = 20; d[p * 4 + 2] = 30; d[p * 4 + 3] = 204; })],
    ['shN_labels.webp', img(2, 1, (d, p) => { d[p * 4] = p; })],
    ['shN_centroids.webp', img(64 * 15, 1, (d, p) => {
      const label = Math.floor(p / 15);
      const j = p % 15;
      for (let ch = 0; ch < 3; ch++) d[p * 4 + ch] = centIdx(label, j, ch);
      d[p * 4 + 3] = 255;
    })],
  ]);
  const dec = meta && M.decodeSogPixels(meta, images);
  check('SOG degree 3 decodes sh1 + shRest', !!dec && !!dec.sh1 && !!dec.shRest);
  if (dec?.shRest) {
    let okAll = true;
    for (let s = 0; s < 2; s++) {
      for (let c = 0; c < 3; c++) {
        for (let jj = 0; jj < 3; jj++) if (dec.sh1[s * 9 + c * 3 + jj] !== centIdx(s, jj, c)) okAll = false;
        for (let jj = 3; jj < 15; jj++) if (dec.shRest[s * 36 + c * 12 + (jj - 3)] !== centIdx(s, jj, c)) okAll = false;
      }
    }
    check('SOG degree 3 palette values land exactly', okAll);
    const cols = M.buildSplatColumnsFromChannels({
      count: dec.count, positions: dec.positions, scales: dec.scales, rotations: dec.rotations,
      opacities: dec.opacities, colorCoefs: dec.colorCoefs, sh1: dec.sh1, shRest: dec.shRest,
    });
    check('SOG degree 3 builds degree 3 columns', !!cols && cols.shDegree === 3 && !!cols.shRestData);
  }
}

/* ---------- 5. KHR GLB degree 3 ---------- */
const CT = { f32: 5126 };
function assembleGlb(primitives) {
  const chunks = []; const bufferViews = []; const accessors = [];
  let offset = 0;
  const push = (bytes, def) => {
    while (offset % 4 !== 0) { chunks.push(new Uint8Array([0])); offset += 1; }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    chunks.push(bytes); offset += bytes.byteLength;
    if (def) { accessors.push({ bufferView: bufferViews.length - 1, ...def }); return accessors.length - 1; }
    return bufferViews.length - 1;
  };
  const prims = primitives.map((p) => {
    const attributes = {};
    for (const [name, a] of Object.entries(p.attributes)) {
      const bytes = new Uint8Array(a.data.buffer, a.data.byteOffset, a.data.byteLength);
      attributes[name] = push(bytes, { componentType: a.ct, count: a.data.length / a.per, type: a.type });
    }
    return { attributes, mode: 0, extensions: p.extensions };
  });
  const binLen = offset;
  const json = { asset: { version: '2.0' }, buffers: [{ byteLength: binLen }], bufferViews, accessors, meshes: [{ primitives: prims }] };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = Math.ceil(jsonBytes.length / 4) * 4;
  const total = 12 + 8 + jsonPadded + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jsonPadded, true); dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonPadded);
  out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonPadded, binLen, true); dv.setUint32(24 + jsonPadded, 0x004e4942, true);
  let o = 28 + jsonPadded;
  for (const ch of chunks) { out.set(ch, o); o += ch.byteLength; }
  return out;
}
const EXT = 'KHR_gaussian_splatting';
const vec = (arr, n) => ({ data: new Float32Array(arr), ct: CT.f32, per: n, type: n === 3 ? 'VEC3' : 'VEC4' });
const f32a = (arr) => ({ data: new Float32Array(arr), ct: CT.f32, per: 1, type: 'SCALAR' });
function khrPrim(degree) {
  const attrs = {
    POSITION: vec([0, 0, 0, 1, 1, 1], 3),
    [`${EXT}:ROTATION`]: vec([0, 0, 0, 1, 0, 0, 0, 1], 4),
    [`${EXT}:SCALE`]: vec([1, 1, 1, 1, 1, 1], 3),
    [`${EXT}:OPACITY`]: f32a([1, 1]),
    [`${EXT}:SH_DEGREE_0_COEF_0`]: vec([0, 0, 0, 0, 0, 0], 3),
  };
  const put = (d, k, base) => { attrs[`${EXT}:SH_DEGREE_${d}_COEF_${k}`] = vec([0, 1, 2, 3, 4, 5].map((v) => base + v), 3); };
  if (degree >= 1) for (let k = 0; k < 3; k++) put(1, k, 100 + k * 10);
  if (degree >= 2) for (let k = 0; k < 5; k++) put(2, k, 200 + k * 10);
  if (degree >= 3) for (let k = 0; k < 7; k++) put(3, k, 300 + k * 10);
  return { attributes: attrs, extensions: { [EXT]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } } };
}
{
  const glb = assembleGlb([khrPrim(3)]);
  const { json, bin } = M.parseGlb(glb);
  const read = M.readSplats(json, bin);
  check('KHR degree 3 read carries degree + rest', !!read && read.shDegree === 3 && !!read.sh1 && !!read.shRest);
  if (read?.shRest) {
    let okAll = true;
    for (let s = 0; s < 2; s++) {
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < 3; k++) if (read.sh1[s * 9 + c * 3 + k] !== 100 + k * 10 + s * 3 + c) okAll = false;
        for (let t = 0; t < 5; t++) if (read.shRest[s * 36 + c * 12 + t] !== 200 + t * 10 + s * 3 + c) okAll = false;
        for (let t = 0; t < 7; t++) if (read.shRest[s * 36 + c * 12 + 5 + t] !== 300 + t * 10 + s * 3 + c) okAll = false;
      }
    }
    check('KHR degree 3 values land in f_rest order exactly', okAll);
  }
  const cols = M.parseGaussianSplatGlb(toAb(glb));
  check('KHR degree 3 lands degree 3 columns', !!cols && cols.shDegree === 3 && !!cols.shRestData);
  let threw = false;
  try {
    const mixed = assembleGlb([khrPrim(1), khrPrim(2)]);
    const p = M.parseGlb(mixed);
    M.readSplats(p.json, p.bin);
  } catch { threw = true; }
  check('KHR mixed primitive degrees throw', threw);
}

/* ---------- 6. Shader variant strings ---------- */
{
  const base = M.buildSplatVert({ sh1Path: true });
  check('degree default/0/1 strings are byte-identical', base === M.buildSplatVert({ sh1Path: true, shDegree: 0 }) && base === M.buildSplatVert({ sh1Path: true, shDegree: 1 }));
  check('stage-1 string carries no rest fetch', !base.includes('uSplatShRestTex'));
  const d2 = M.buildSplatVert({ sh1Path: true, shDegree: 2 });
  check('degree 2 string fetches the rest payload in 2 rows', d2.includes('uniform sampler2D uSplatShRestTex;') && d2.includes('uSplatShRestTexSize * 2.0')
    && d2.includes('0.31539156525252005') && !d2.includes('2.890611442640554') && d2 !== base);
  const d3 = M.buildSplatVert({ sh1Path: true, shDegree: 3 });
  check('degree 3 string fetches the rest payload in 4 rows', d3.includes('uSplatShRestTexSize * 4.0') && d3.includes('2.890611442640554') && d3.includes('-0.5900435899266435'));
  check('non-SH variant stays free of the rest payload', !M.buildSplatVert({}).includes('uSplatShRestTex'));
}

/* ---------- 7. LOD + stream carry ---------- */
{
  const rests = [0, 1, 2, 3].map((s) => Array.from({ length: 45 }, (_, i) => (s * 45 + i + 1) / 128));
  const cols = M.parseGaussianSplatFile(plyBinary(45, rests), 'lod.ply');
  check('LOD fixture reads degree 3', !!cols && cols.shDegree === 3);
  if (cols) {
    const lod = M.buildSplatLod(cols);
    check('LOD coarse set carries shRest', !!lod && !!lod.coarse.shRest && lod.coarse.shRest.length === 36);
    if (lod?.coarse.shRest) {
      // one chunk of 4, opacity bytes are all logit(0) -> the
      // weights come from the payload alphas; assert the
      // coarse values lie inside the members' range.
      let inRange = true;
      for (let j = 0; j < 36; j++) {
        const c = Math.floor(j / 12); const t = j % 12;
        const vals = rests.map((r) => r[c * 15 + 3 + t]);
        const v = lod.coarse.shRest[j];
        if (v < Math.min(...vals) - 1e-6 || v > Math.max(...vals) + 1e-6) inRange = false;
      }
      check('LOD coarse rest values are member averages (in range)', inRange);
    }
  }
  const chunk = (withRest, baseV) => ({
    count: 1,
    positions: new Float32Array([0, 0, 0]),
    scales: new Float32Array([1, 1, 1]),
    rotations: new Float32Array([0, 0, 0, 1]),
    opacities: new Float32Array([1]),
    colors: new Float32Array([0, 0, 0]),
    shY: new Float32Array(0),
    sh1: new Float32Array(9).fill(baseV),
    shRest: withRest ? new Float32Array(36).fill(baseV) : null,
  });
  const streamIndex = (files) => ({
    version: 1, totalCount: files, counts: [files], lodLevels: 1, environment: null,
    filenames: Array.from({ length: files }, (_, i) => `f${i}`),
    leaves: Array.from({ length: files }, (_, i) => ({
      boundMin: [0, 0, 0], boundMax: [0, 0, 0], center: [0, 0, 0], radius: 1,
      runs: [{ file: i, offset: 0, count: 1 }],
    })),
  });
  const both = M.buildStreamedDisplayChannels(streamIndex(2), new Uint8Array(2).fill(0), [chunk(true, 1), chunk(true, 2)], null, 1000000, [0, 0, 0]);
  check('stream merge keeps shRest when every chunk carries it', !!both && !!both.channels.shRest && both.channels.shRest.length === 72 && both.channels.shRest[0] === 1 && both.channels.shRest[36] === 2);
  const mixed = M.buildStreamedDisplayChannels(streamIndex(2), new Uint8Array(2).fill(0), [chunk(true, 1), chunk(false, 2)], null, 1000000, [0, 0, 0]);
  check('stream merge drops shRest when a chunk lacks it', !!mixed && mixed.channels.shRest === null && !!mixed.channels.sh1);
}

try { unlinkSync(BUNDLE); } catch { /* best effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
