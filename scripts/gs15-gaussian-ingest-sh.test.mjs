// GS-15 premise work — Gaussian splat file ingest
// (lib/gaussianSplatIngest.ts) and the SH monochrome draw
// variant (components/gpgpuShaderSplats.ts shYPath).
//
// Pinned here (node side):
//  (a) PLY (binary LE + ascii): the 3DGS conversion rules
//      applied numerically — exp(log scale), sigmoid(opacity
//      logit), colour = f_dc * C0 + 0.5, rot_* w-first
//      reordered to the payload's (x, y, z, w) and normalised,
//      shY = Rec.709-weighted sum of f_dc — with every splat
//      held (count match, no truncation past the table cap);
//  (b) GLB: the existing KHR reader reused — channels land
//      unchanged (linear scale / normalised opacity), colours
//      reconstructed, shY derived from the degree-0 coefs;
//  (c) rejection discipline: missing required property,
//      non-finite value, over-cap count, big-endian, garbage
//      — all rejected whole (null), never truncated;
//  (d) the gate-2 structural property on synthetic data: for
//      every ingested splat, Rec.709(colorData.rgb) equals
//      colorData.a * C0 + 0.5 up to float rounding — the
//      colour / monochrome luminance agreement is zero by
//      construction in the product payloads too;
//  (e) the retained table: the columns module's own names,
//      rows a lazy view materialising the payload values;
//  (f) eligibility: splatColumnsShYActive only for the
//      columns form + shY payload + colour master off, the
//      exact complement of splatColumnsColorActive;
//  (g) shader strings: the stock and Fast Path strings are
//      byte-identical to their existing pins; the SH variant
//      is a distinct string carrying the colour-payload
//      uniform and the degree-0 reconstruction, and composes
//      with the spin variant;
//  (h) the cap decision: SPLAT_COLUMNS_MAX_ROWS stays 8192
//      (table path), SPLAT_INGEST_MAX_SPLATS is 1,048,576.
// The real-GPU appearance is a gate-side item, NOT judged
// here.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs15-gaussian-ingest-sh-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;
const relNear = (a, b, eps = 2e-5) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

await build({
  stdin: {
    contents: `
      export { parseGaussianSplatPly, parseGaussianSplatGlb, parseGaussianSplatFile, SPLAT_INGEST_MAX_SPLATS, GAUSSIAN_SPLAT_TABLE_COLUMNS, GAUSSIAN_SPLAT_TABLE_SH1_COLUMNS, GAUSSIAN_SPLAT_TABLE_SHREST_COLUMNS } from './lib/gaussianSplatIngest.ts';
      export { buildSplatColumns, parseSplatColumns, SPLAT_COLUMNS_MAX_ROWS, splatColumnsShYActive, splatColumnsColorActive, resolveSplatInputForm } from './lib/gpgpuSplatColumns.ts';
      export { buildGaussianSplattingGlb, SH_DEGREE_0_BASIS } from './lib/gaussianSplattingExport.ts';
      export { buildSplatVert, buildSplatFrag } from './components/gpgpuShaderSplats.ts';
      export { splatFastPathEligible } from './lib/appStateConfigNormalization.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  parseGaussianSplatPly, parseGaussianSplatGlb, parseGaussianSplatFile,
  SPLAT_INGEST_MAX_SPLATS, GAUSSIAN_SPLAT_TABLE_COLUMNS, GAUSSIAN_SPLAT_TABLE_SH1_COLUMNS, GAUSSIAN_SPLAT_TABLE_SHREST_COLUMNS,
  parseSplatColumns, SPLAT_COLUMNS_MAX_ROWS,
  splatColumnsShYActive, splatColumnsColorActive, resolveSplatInputForm,
  buildGaussianSplattingGlb, SH_DEGREE_0_BASIS,
  buildSplatVert, buildSplatFrag, splatFastPathEligible,
} = lib;

const C0 = SH_DEGREE_0_BASIS;
const W709 = [0.2126, 0.7152, 0.0722];
const sigmoid = (v) => 1 / (1 + Math.exp(-v));

// Deterministic PRNG (mulberry32).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A synthetic 3DGS splat in FILE units (log scale, opacity
// logit, w-first rotation), values as float32-exact doubles.
function makeSplat(rand) {
  const pos = [rand() * 4 - 2, rand() * 4 - 2, rand() * 4 - 2];
  const fdc = [rand() * 3 - 1.5, rand() * 3 - 1.5, rand() * 3 - 1.5];
  const logit = rand() * 6 - 3;
  const logScale = [rand() * -3.5 - 0.5, rand() * -3.5 - 0.5, rand() * -3.5 - 0.5];
  // Random unit quaternion, stored w-first.
  let q = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
  const len = Math.hypot(...q);
  q = q.map((v) => v / len);
  return { pos, fdc, logit, logScale, rotWFirst: q };
}

// The Inria property order (62 properties).
const PLY_PROPS = [
  'x', 'y', 'z', 'nx', 'ny', 'nz',
  'f_dc_0', 'f_dc_1', 'f_dc_2',
  ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`),
  'opacity', 'scale_0', 'scale_1', 'scale_2',
  'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
function splatRowFloats(s) {
  const row = new Float32Array(PLY_PROPS.length);
  const put = (name, v) => { row[PLY_PROPS.indexOf(name)] = v; };
  put('x', s.pos[0]); put('y', s.pos[1]); put('z', s.pos[2]);
  put('nx', 0); put('ny', 1); put('nz', 0);
  put('f_dc_0', s.fdc[0]); put('f_dc_1', s.fdc[1]); put('f_dc_2', s.fdc[2]);
  for (let i = 0; i < 45; i++) put(`f_rest_${i}`, 0.01 * i);
  put('opacity', s.logit);
  put('scale_0', s.logScale[0]); put('scale_1', s.logScale[1]); put('scale_2', s.logScale[2]);
  put('rot_0', s.rotWFirst[0]); put('rot_1', s.rotWFirst[1]); put('rot_2', s.rotWFirst[2]); put('rot_3', s.rotWFirst[3]);
  return row;
}
function buildBinaryPly(splats, { padHeaderTo4 = false, format = 'binary_little_endian' } = {}) {
  let header = [
    'ply',
    `format ${format} 1.0`,
    `element vertex ${splats.length}`,
    ...PLY_PROPS.map((p) => `property float ${p}`),
    'end_header',
    '',
  ].join('\n');
  if (padHeaderTo4) {
    // A comment line sized so the body starts 4-aligned:
    // the line's total length must be ≡ (4 - base % 4) mod 4
    // and at least 'comment ' + 1 char + '\n' = 10.
    const base = header.length;
    const padLen = ((4 - (base % 4)) % 4) + 12;
    const comment = `comment ${'p'.repeat(padLen - 9)}\n`;
    header = header.replace('end_header', `${comment}end_header`);
  }
  const head = new TextEncoder().encode(header);
  const body = new Float32Array(splats.length * PLY_PROPS.length);
  splats.forEach((s, i) => body.set(splatRowFloats(s), i * PLY_PROPS.length));
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(new Uint8Array(body.buffer), head.length);
  return out.buffer;
}

// Verify one ingested set against its source splats (file
// units). Returns a list of problems (empty = agreement).
function verifyAgainstSource(columns, splats, { eps = 2e-5 } = {}) {
  const problems = [];
  if (!columns) return ['null columns'];
  if (columns.count !== splats.length) problems.push(`count ${columns.count} != ${splats.length}`);
  if (!columns.hasShY) problems.push('hasShY false');
  if (!columns.hasColor) problems.push('hasColor false');
  let rmsAcc = 0;
  for (let i = 0; i < splats.length; i++) {
    const s = splats[i];
    const at = (arr, off) => arr[i * 4 + off];
    if (!relNear(at(columns.centerData, 0), s.pos[0], eps)) problems.push(`[${i}] cx`);
    if (!relNear(at(columns.centerData, 1), s.pos[1], eps)) problems.push(`[${i}] cy`);
    if (!relNear(at(columns.centerData, 2), s.pos[2], eps)) problems.push(`[${i}] cz`);
    for (let k = 0; k < 3; k++) {
      if (!relNear(at(columns.paramData, k), Math.exp(s.logScale[k]), eps)) problems.push(`[${i}] scale${k}: ${at(columns.paramData, k)} vs ${Math.exp(s.logScale[k])}`);
      const expectCol = s.fdc[k] * C0 + 0.5;
      if (!relNear(at(columns.colorData, k), expectCol, eps)) problems.push(`[${i}] color${k}`);
    }
    if (!relNear(at(columns.paramData, 3), sigmoid(s.logit), eps)) problems.push(`[${i}] opacity`);
    // Payload quat is (x, y, z, w) = rot_1, rot_2, rot_3, rot_0.
    const expectQ = [s.rotWFirst[1], s.rotWFirst[2], s.rotWFirst[3], s.rotWFirst[0]];
    for (let k = 0; k < 4; k++) {
      if (!near(at(columns.rotData, k), expectQ[k], 1e-5)) problems.push(`[${i}] quat${k}: ${at(columns.rotData, k)} vs ${expectQ[k]}`);
    }
    const expectShY = W709[0] * s.fdc[0] + W709[1] * s.fdc[1] + W709[2] * s.fdc[2];
    if (!relNear(at(columns.colorData, 3), expectShY, eps)) problems.push(`[${i}] shY: ${at(columns.colorData, 3)} vs ${expectShY}`);
    // (d) gate-2 structural property, per splat.
    const yFromColor = W709[0] * at(columns.colorData, 0) + W709[1] * at(columns.colorData, 1) + W709[2] * at(columns.colorData, 2);
    const yFromShY = at(columns.colorData, 3) * C0 + 0.5;
    const diff = Math.abs(yFromColor - yFromShY);
    rmsAcc += diff * diff;
    if (diff > 1e-4) problems.push(`[${i}] gate2 structural diff ${diff}`);
  }
  const rms = Math.sqrt(rmsAcc / Math.max(1, splats.length));
  if (rms > 1e-5) problems.push(`gate2 structural RMS ${rms}`);
  return problems;
}

/* ---- (a) PLY binary, aligned header (fast path shape) ---- */
{
  const rand = rng(20261201);
  const splats = Array.from({ length: 300 }, () => makeSplat(rand));
  const buffer = buildBinaryPly(splats, { padHeaderTo4: true });
  const columns = parseGaussianSplatPly(buffer);
  check('ply binary: parses', columns !== null);
  const problems = verifyAgainstSource(columns, splats);
  check('ply binary: conversions + shY + structural property', problems.length === 0, problems.slice(0, 4).join('; '));
  if (columns) {
    check('ply binary: texSize is ceil(sqrt(N))', columns.texSize === 18, `${columns.texSize}`);
    check('ply binary: padding texel cannot paint', columns.paramData[300 * 4 + 3] === 0 && columns.colorData[300 * 4 + 3] === 0);
    // (e) retained table.
    // PIN RE-RECORDED 2026-12-02 (FIX-S3-SHEDIT): the
    // retained table now appends the sh1 coefficient
    // columns when the file carried them (this fixture
    // does), so an edit rebuild can carry sh1.
    // PIN RE-RECORDED 2026-12-20 (U2-7, SH stage 2): the
    // table further appends the bands 2/3 coefficient
    // columns (shrest_0..35) when the file carried them
    // (this fixture carries the full 45), so an edit
    // rebuild can carry degrees 2/3.
    check('table: columns are the module names + shY + sh1 + shrest coefficients',
      JSON.stringify(columns.table.columns)
        === JSON.stringify([...GAUSSIAN_SPLAT_TABLE_COLUMNS, ...GAUSSIAN_SPLAT_TABLE_SH1_COLUMNS, ...GAUSSIAN_SPLAT_TABLE_SHREST_COLUMNS]),
      columns.table.columns.join(','));
    check('table: rows length is the splat count', columns.table.rows.length === 300);
    const row7 = columns.table.rows[7];
    check('table: lazy row materialises payload values',
      row7[0] === columns.centerData[7 * 4] && row7[10] === columns.paramData[7 * 4 + 3]
      && row7[14] === columns.colorData[7 * 4 + 3]);
    const minX = Math.min(...splats.map((s) => s.pos[0]));
    check('table: mins track the payload', near(columns.table.mins[0], minX, 1e-5), `${columns.table.mins[0]} vs ${minX}`);
  }
}

/* ---- (a) PLY binary, 100k splats: no truncation ---- */
{
  const rand = rng(777);
  const splats = Array.from({ length: 100000 }, () => makeSplat(rand));
  const columns = parseGaussianSplatPly(buildBinaryPly(splats));
  check('ply binary 100k: parses whole (past the 8192 table cap)', columns !== null && columns.count === 100000,
    columns ? `count=${columns.count}` : 'null');
  if (columns) {
    // Spot verification of the first/last splats via direct
    // indexing (the 300-splat block above verifies in full).
    const s0 = splats[0];
    const okFirst = near(columns.colorData[3], W709[0] * s0.fdc[0] + W709[1] * s0.fdc[1] + W709[2] * s0.fdc[2]);
    const sN = splats[99999];
    const okLast = near(columns.colorData[99999 * 4 + 3], W709[0] * sN.fdc[0] + W709[1] * sN.fdc[1] + W709[2] * sN.fdc[2]);
    check('ply binary 100k: first/last shY agree', okFirst && okLast);
  }
}

/* ---- (a) PLY ascii, scrambled property order ---- */
{
  const rand = rng(42);
  const splats = Array.from({ length: 5 }, () => makeSplat(rand));
  const order = ['rot_2', 'x', 'f_dc_1', 'scale_0', 'y', 'opacity', 'z', 'f_dc_0', 'f_dc_2', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_3'];
  const valueOf = (s, name) => {
    switch (name) {
      case 'x': return s.pos[0]; case 'y': return s.pos[1]; case 'z': return s.pos[2];
      case 'f_dc_0': return s.fdc[0]; case 'f_dc_1': return s.fdc[1]; case 'f_dc_2': return s.fdc[2];
      case 'opacity': return s.logit;
      case 'scale_0': return s.logScale[0]; case 'scale_1': return s.logScale[1]; case 'scale_2': return s.logScale[2];
      case 'rot_0': return s.rotWFirst[0]; case 'rot_1': return s.rotWFirst[1];
      case 'rot_2': return s.rotWFirst[2]; case 'rot_3': return s.rotWFirst[3];
      default: return 0;
    }
  };
  const text = [
    'ply', 'format ascii 1.0', `element vertex ${splats.length}`,
    ...order.map((p) => `property float ${p}`),
    'end_header',
    ...splats.map((s) => order.map((p) => String(valueOf(s, p))).join(' ')),
  ].join('\n');
  const buffer = new TextEncoder().encode(text).buffer;
  const columns = parseGaussianSplatPly(buffer);
  check('ply ascii: parses (name-mapped, scrambled order)', columns !== null);
  const problems = verifyAgainstSource(columns, splats, { eps: 1e-4 });
  check('ply ascii: conversions agree', problems.length === 0, problems.slice(0, 4).join('; '));
}

/* ---- (c) rejections ---- */
{
  const rand = rng(9);
  const splats = Array.from({ length: 4 }, () => makeSplat(rand));
  const missingProp = [
    'ply', 'format ascii 1.0', 'element vertex 1',
    ...PLY_PROPS.filter((p) => p !== 'f_dc_1').map((p) => `property float ${p}`),
    'end_header', PLY_PROPS.filter((p) => p !== 'f_dc_1').map(() => '0').join(' '),
  ].join('\n');
  check('reject: missing required property', parseGaussianSplatPly(new TextEncoder().encode(missingProp).buffer) === null);

  // Corrupt the first body float to NaN.
  const nanBytes = new Uint8Array(buildBinaryPly(splats).slice(0));
  const bodyStart = (() => {
    const marker = new TextEncoder().encode('end_header\n');
    outer: for (let i = 0; i + marker.length <= nanBytes.length; i++) {
      for (let j = 0; j < marker.length; j++) if (nanBytes[i + j] !== marker[j]) continue outer;
      return i + marker.length;
    }
    return -1;
  })();
  new DataView(nanBytes.buffer).setFloat32(bodyStart, NaN, true);
  check('reject: non-finite value', parseGaussianSplatPly(nanBytes.buffer) === null);

  const overCapHeader = [
    'ply', 'format binary_little_endian 1.0', `element vertex ${SPLAT_INGEST_MAX_SPLATS + 1}`,
    ...PLY_PROPS.map((p) => `property float ${p}`), 'end_header', '',
  ].join('\n');
  check('reject: over-cap count', parseGaussianSplatPly(new TextEncoder().encode(overCapHeader).buffer) === null);

  check('reject: big-endian format', parseGaussianSplatPly(buildBinaryPly(splats, { format: 'binary_big_endian' })) === null);
  check('reject: empty buffer', parseGaussianSplatPly(new ArrayBuffer(0)) === null);
  check('reject: garbage glb', parseGaussianSplatGlb(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer) === null);
  check('reject: dispatch by extension (glb bytes as .ply)', parseGaussianSplatFile(buildBinaryPly(splats), 'scene.glb') === null);
}

/* ---- (b) GLB round trip through the existing reader ---- */
{
  const rand = rng(1234);
  const n = 64;
  const positions = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const scales = new Float32Array(n * 3);
  const opacities = new Float32Array(n);
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions.set([rand() * 4 - 2, rand() * 4 - 2, rand() * 4 - 2], i * 3);
    let q = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
    const len = Math.hypot(...q);
    q = q.map((v) => v / len);
    rotations.set(q, i * 4);
    scales.set([0.01 + rand() * 0.2, 0.01 + rand() * 0.2, 0.01 + rand() * 0.2], i * 3);
    opacities[i] = rand();
    colors.set([rand(), rand(), rand()], i * 3);
  }
  const glb = buildGaussianSplattingGlb({ positions, rotations, scales, opacities, colors });
  const columns = parseGaussianSplatFile(glb.buffer, 'scene.glb');
  check('glb: parses via dispatch', columns !== null && columns.count === n);
  if (columns) {
    let ok = true;
    let structuralMax = 0;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        if (!near(columns.centerData[i * 4 + k], positions[i * 3 + k])) ok = false;
        if (!near(columns.paramData[i * 4 + k], scales[i * 3 + k])) ok = false;
        if (!near(columns.colorData[i * 4 + k], colors[i * 3 + k], 1e-4)) ok = false;
      }
      if (!near(columns.paramData[i * 4 + 3], opacities[i])) ok = false;
      const expectShY = W709.reduce((acc, w, k) => acc + w * ((colors[i * 3 + k] - 0.5) / C0), 0);
      if (!near(columns.colorData[i * 4 + 3], expectShY, 1e-4)) ok = false;
      const yFromColor = W709.reduce((acc, w, k) => acc + w * columns.colorData[i * 4 + k], 0);
      structuralMax = Math.max(structuralMax, Math.abs(yFromColor - (columns.colorData[i * 4 + 3] * C0 + 0.5)));
    }
    check('glb: channels land unchanged, shY from degree-0 coefs', ok);
    check('glb: gate-2 structural property', structuralMax <= 1e-4, `${structuralMax}`);
  }
}

/* ---- (f) eligibility + (h) caps + regression ---- */
{
  const rand = rng(5);
  const splats = Array.from({ length: 8 }, () => makeSplat(rand));
  const ingested = parseGaussianSplatPly(buildBinaryPly(splats));
  const tableBuilt = parseSplatColumns('x, y\n0, 0\n1, 1\n');
  const masterOff = { gpgpuSplatEnabled: true, gpgpuColorMasterEnabled: false };
  const masterOn = { gpgpuSplatEnabled: true, gpgpuColorMasterEnabled: true };
  check('eligibility: shY active (columns + shY + master off)',
    splatColumnsShYActive(masterOff, ingested) === true);
  check('eligibility: fast path eligible in the same state', splatFastPathEligible(masterOff) === true);
  check('eligibility: master on kills shY, enables DC colour',
    splatColumnsShYActive(masterOn, ingested) === false && splatColumnsColorActive(masterOn, ingested) === true);
  check('eligibility: table-built set never takes the SH variant',
    splatColumnsShYActive(masterOff, tableBuilt) === false);
  check('eligibility: splat key off resolves to pool form',
    resolveSplatInputForm({ gpgpuSplatEnabled: false }, ingested) === 'pool');
  check('regression: table-built colour payload alpha stays 1',
    tableBuilt !== null && tableBuilt.hasShY === false
    && tableBuilt.colorData[3] === 1 && tableBuilt.colorData[7] === 1);
  check('caps: table cap unchanged at 8192', SPLAT_COLUMNS_MAX_ROWS === 8192, `${SPLAT_COLUMNS_MAX_ROWS}`);
  check('caps: ingest cap is 1,048,576', SPLAT_INGEST_MAX_SPLATS === 1048576, `${SPLAT_INGEST_MAX_SPLATS}`);
}

/* ---- (g) shader strings ---- */
{
  check('shader: stock vert pin unchanged',
    sha256(buildSplatVert()) === 'c5792ac88f553f01692f55055efce202bea44431f5a36f67cfef11fb49e80f7f',
    sha256(buildSplatVert()));
  check('shader: stock frag pin unchanged',
    sha256(buildSplatFrag()) === 'a0aa266887491c1930533efbac350988dfbf677200d8d6aca2865b2d3ff6503a',
    sha256(buildSplatFrag()));
  const fast = buildSplatVert({ monochromeFastPath: true });
  check('shader: fast path has tint luma and no colour payload uniform',
    fast.includes('splatLuma') && !fast.includes('uSplatColorTex'));
  const sh = buildSplatVert({ monochromeFastPath: true, shYPath: true });
  check('shader: SH variant declares the colour payload and reconstructs Y',
    sh.includes('uniform sampler2D uSplatColorTex;')
    && sh.includes(`.a * ${C0} + 0.5`)
    && !sh.includes('splatLuma')
    && sh !== fast);
  const shSpin = buildSplatVert({ monochromeFastPath: true, shYPath: true, spinChannel: true });
  check('shader: SH variant composes with the spin variant',
    shSpin.includes('uSpinTex') && shSpin.includes(`.a * ${C0} + 0.5`));
  const shOit = buildSplatVert({ monochromeFastPath: true, shYPath: true, oitAccum: true });
  check('shader: SH variant composes with the OIT accumulation variant',
    shOit.includes('vViewDepth') && shOit.includes(`.a * ${C0} + 0.5`));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
