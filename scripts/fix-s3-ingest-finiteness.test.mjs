// FIX-S3-INGEST — post-conversion finiteness at ingest.
//
// The verified finding: the PLY/GLB finiteness checks ran
// on the pre-conversion values (Float64 PLY rows, stored
// GLB arrays), but the conversions themselves can produce
// non-finite Float32 values from finite inputs — exp() of
// a log-scale being the everyday case — and those flowed
// into the column build, where an infinite quaternion
// became NaN rotation data (Inf/Inf in the normaliser).
//
// Pinned here:
//  (a) a normal PLY still parses (no over-rejection);
//  (b) a finite log-scale whose exp() overflows Float32
//      (100 -> ~2.7e43) rejects the whole file (null);
//  (c) a finite Float64 position beyond the Float32 range
//      (double-typed property, 1e300) rejects the file;
//  (d) a finite Float64 f_dc whose colour conversion
//      overflows Float32 rejects the file;
//  (e) the column build itself: a rotation channel with
//      an infinite component yields the identity rotation
//      in rotData, never NaN; a finite unnormalised
//      quaternion still normalises as before.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s3-ingest-finiteness-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { parseGaussianSplatPly } from './lib/gaussianSplatIngest.ts';
      export { buildSplatColumnsFromChannels } from './lib/gpgpuSplatColumns.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { parseGaussianSplatPly, buildSplatColumnsFromChannels } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const PROPS = [
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
function buildPly(rows, type = 'float') {
  const header = [
    'ply', 'format binary_little_endian 1.0', 'element vertex 1',
    ...PROPS.map((p) => `property ${type} ${p}`),
    'end_header', '',
  ].join('\n');
  const head = new TextEncoder().encode(header);
  const body = type === 'float'
    ? new Uint8Array(new Float32Array(rows).buffer)
    : new Uint8Array(new Float64Array(rows).buffer);
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(body, head.length);
  return out.buffer;
}
// One valid splat row in PROPS order; override by prop name.
function row(overrides = {}) {
  const base = {
    x: 0.1, y: -0.2, z: 0.3,
    f_dc_0: 0.2, f_dc_1: -0.1, f_dc_2: 0.05,
    opacity: 0.5,
    scale_0: -1, scale_1: -1.2, scale_2: -0.8,
    rot_0: 1, rot_1: 0, rot_2: 0, rot_3: 0,
  };
  Object.assign(base, overrides);
  return PROPS.map((p) => base[p]);
}

const ok = parseGaussianSplatPly(buildPly(row()));
check('(a) a normal PLY still parses', ok !== null);

const bigScale = parseGaussianSplatPly(buildPly(row({ scale_0: 100 })));
check('(b) log-scale 100 (exp overflows Float32) is rejected whole', bigScale === null);

const bigPos = parseGaussianSplatPly(buildPly(row({ x: 1e300 }), 'double'));
check('(c) Float64 position 1e300 (Float32 overflow) is rejected whole', bigPos === null);

const bigFdc = parseGaussianSplatPly(buildPly(row({ f_dc_0: 1e300 }), 'double'));
check('(d) Float64 f_dc 1e300 (colour conversion overflow) is rejected whole', bigFdc === null);

function columnsWithRotation(rot) {
  return buildSplatColumnsFromChannels({
    positions: new Float32Array([0, 0, 0]),
    scales: new Float32Array([1, 1, 1]),
    rotations: new Float32Array(rot),
    opacities: new Float32Array([1]),
    colors: new Float32Array([0.5, 0.5, 0.5]),
    shY: new Float32Array([0.5]),
    sh1: null,
    table: { columns: [], rows: [] },
  }, 0);
}
const infQuat = columnsWithRotation([Infinity, 0, 0, 1]);
check('(e1) infinite quaternion component does not reject the build', infQuat !== null);
check(
  '(e2) infinite quaternion falls back to identity rotData, never NaN',
  infQuat !== null
    && infQuat.rotData[0] === 0 && infQuat.rotData[1] === 0
    && infQuat.rotData[2] === 0 && infQuat.rotData[3] === 1,
  infQuat ? `rotData=${Array.from(infQuat.rotData.slice(0, 4))}` : 'null build',
);
const plainQuat = columnsWithRotation([0, 0, 0, 2]);
check(
  '(e3) a finite unnormalised quaternion still normalises',
  plainQuat !== null
    && plainQuat.rotData[0] === 0 && plainQuat.rotData[1] === 0
    && plainQuat.rotData[2] === 0 && plainQuat.rotData[3] === 1,
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
