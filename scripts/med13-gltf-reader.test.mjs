// med13-gltf-reader.test.mjs — MED-13 (review S3 #11)
// dedicated test: the glTF reader follows the spec for the
// primitive mode default, honours bufferView byteStride,
// rejects unknown accessor types, and validates attribute
// lengths against the splat count.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med13-'));
writeFileSync(join(outDir, 'entry.ts'),
  `export { EXTENSION_NAME, buildGaussianSplattingGlb, parseGlb, readSplats, readAccessor } from ${JSON.stringify(join(root, 'lib/gaussianSplattingExport.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(outDir, 'lib.mjs'), logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
function throws(name, fn, pattern) {
  try { fn(); check(name, false, 'no throw'); }
  catch (e) { check(name, pattern.test(String(e && e.message)), `threw: ${e && e.message}`); }
}

function makeSplats(n) {
  const positions = new Float32Array(n * 3);
  const rotations = new Float32Array(n * 4);
  const scales = new Float32Array(n * 3);
  const opacities = new Float32Array(n);
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions.set([i * 0.5, i * -0.25, i * 0.125], i * 3);
    rotations.set([0, 0, 0, 1], i * 4);
    scales.set([0.1 + i * 0.01, 0.2, 0.3], i * 3);
    opacities[i] = 0.5;
    colors.set([0.25, 0.5, 0.75], i * 3);
  }
  return { positions, rotations, scales, opacities, colors };
}
const clone = (o) => JSON.parse(JSON.stringify(o));

const input = makeSplats(4);
const glb = L.buildGaussianSplattingGlb(input);
const { json, bin } = L.parseGlb(glb);

// Baseline: the untouched document still round-trips.
{
  const out = L.readSplats(json, bin);
  check('baseline round-trip is intact', out.count === 4
    && out.positions[3] === input.positions[3] && out.opacities[2] === 0.5);
}

// (1) Omitted mode defaults to TRIANGLES per spec -> reject.
{
  const doc = clone(json);
  delete doc.meshes[0].primitives[0].mode;
  throws('an omitted primitive mode is rejected (spec default TRIANGLES)',
    () => L.readSplats(doc, bin), /mode must be POINTS \(0\), got 4/);
}
// An explicit TRIANGLES mode is rejected with its own value.
{
  const doc = clone(json);
  doc.meshes[0].primitives[0].mode = 4;
  throws('an explicit TRIANGLES mode is rejected',
    () => L.readSplats(doc, bin), /got 4/);
}

// (2a) Unknown accessor type throws instead of length 0.
{
  const doc = clone(json);
  const accIdx = doc.meshes[0].primitives[0].attributes.POSITION;
  doc.accessors[accIdx].type = 'VEC2';
  throws('an unknown accessor type throws',
    () => L.readAccessor(doc, bin, accIdx), /unsupported accessor type VEC2/);
}

// (2b) Interleaved bufferView: positions padded by 4 bytes
// per element must still read back exactly.
{
  const doc = clone(json);
  const accIdx = doc.meshes[0].primitives[0].attributes.POSITION;
  const acc = doc.accessors[accIdx];
  const view = doc.bufferViews[acc.bufferView];
  const srcStart = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const n = acc.count;
  const stride = 16; // 12 bytes of VEC3 + 4 bytes of padding
  const block = new Uint8Array(n * stride);
  const dv = new DataView(block.buffer);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      dv.setFloat32(i * stride + c * 4, new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getFloat32(srcStart + (i * 3 + c) * 4, true), true);
    }
    dv.setUint32(i * stride + 12, 0xdeadbeef, true);
  }
  const padLen = (4 - (bin.length % 4)) % 4;
  const newBin = new Uint8Array(bin.length + padLen + block.length);
  newBin.set(bin, 0);
  newBin.set(block, bin.length + padLen);
  const newViewIdx = doc.bufferViews.length;
  doc.bufferViews.push({ buffer: 0, byteOffset: bin.length + padLen, byteLength: block.length, target: 34962, byteStride: stride });
  acc.bufferView = newViewIdx;
  acc.byteOffset = 0;
  const out = L.readAccessor(doc, newBin, accIdx);
  let exact = out.length === input.positions.length;
  for (let i = 0; i < out.length; i++) exact = exact && out[i] === input.positions[i];
  check('an interleaved bufferView reads back exactly', exact, `len=${out.length}`);
  const outSplats = L.readSplats(doc, newBin);
  check('readSplats accepts the interleaved document', outSplats.count === 4);
}

// (2c) A byteStride below one element is rejected.
{
  const doc = clone(json);
  const accIdx = doc.meshes[0].primitives[0].attributes.POSITION;
  doc.bufferViews[doc.accessors[accIdx].bufferView].byteStride = 8;
  throws('a byteStride smaller than one element throws',
    () => L.readAccessor(doc, bin, accIdx), /byteStride 8 is smaller/);
}

// (3) A short SH accessor is rejected before any use.
{
  const doc = clone(json);
  const accIdx = doc.meshes[0].primitives[0].attributes[`${L.EXTENSION_NAME}:SH_DEGREE_0_COEF_0`];
  doc.accessors[accIdx].count = 2; // 4 splats need 4
  throws('a short SH_DEGREE_0 accessor is rejected',
    () => L.readSplats(doc, bin), /SH_DEGREE_0_COEF_0 has 6 elements for 4 splats/);
}
// A short ROTATION accessor is rejected too.
{
  const doc = clone(json);
  const accIdx = doc.meshes[0].primitives[0].attributes[`${L.EXTENSION_NAME}:ROTATION`];
  doc.accessors[accIdx].count = 3;
  throws('a short ROTATION accessor is rejected',
    () => L.readSplats(doc, bin), /ROTATION has 12 elements for 4 splats/);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
