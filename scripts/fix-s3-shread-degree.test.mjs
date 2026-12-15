// FIX-S3-SHREAD — the PLY SH read positions per degree:
// a higher-degree file's degree-1 coefficients sit at
// the channel stride, not at f_rest_3..8.
import { build } from 'esbuild';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.sr-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'sr-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { parseGaussianSplatPly } from ${JSON.stringify(join(ROOT, 'lib/gaussianSplatIngest.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

const REQUIRED = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];

function buildPly(restCount) {
  const props = [...REQUIRED, ...Array.from({ length: restCount }, (_, k) => `f_rest_${k}`)];
  const header = ['ply', 'format binary_little_endian 1.0', 'element vertex 1',
    ...props.map((p) => `property float ${p}`), 'end_header', ''].join('\n');
  const head = new TextEncoder().encode(header);
  const body = new Float32Array(props.length);
  props.forEach((p, i) => {
    if (p.startsWith('f_rest_')) body[i] = Number(p.slice(7));
    else if (p === 'rot_0') body[i] = 1;
    else if (p.startsWith('scale_')) body[i] = -1;
    else body[i] = 0.1;
  });
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(new Uint8Array(body.buffer), head.length);
  return out.buffer;
}

// The sh1 payload for splat 0, un-transposed back to the
// (R1..3, G1..3, B1..3) order.
function sh1Of(columns) {
  if (!columns || !columns.sh1Data) return null;
  const d = columns.sh1Data;
  const out = [];
  for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out.push(d[k * 4 + c]);
  return out;
}

{
  const deg1 = M.parseGaussianSplatPly(buildPly(9));
  ok(JSON.stringify(sh1Of(deg1)) === JSON.stringify([0, 1, 2, 3, 4, 5, 6, 7, 8]), 'degree-1 file reads f_rest_0..8 as before', JSON.stringify(sh1Of(deg1)));
  const deg2 = M.parseGaussianSplatPly(buildPly(24));
  ok(JSON.stringify(sh1Of(deg2)) === JSON.stringify([0, 1, 2, 8, 9, 10, 16, 17, 18]), 'degree-2 file reads at the 8-stride', JSON.stringify(sh1Of(deg2)));
  const deg3 = M.parseGaussianSplatPly(buildPly(45));
  ok(JSON.stringify(sh1Of(deg3)) === JSON.stringify([0, 1, 2, 15, 16, 17, 30, 31, 32]), 'degree-3 file reads at the 15-stride', JSON.stringify(sh1Of(deg3)));
  const unknown = M.parseGaussianSplatPly(buildPly(12));
  ok(!!unknown && unknown.sh1Data === null && unknown.hasSh1 === false, 'an unknown f_rest count stays DC-only');
  const none = M.parseGaussianSplatPly(buildPly(0));
  ok(!!none && none.sh1Data === null, 'a file without f_rest stays DC-only');
  const partial = M.parseGaussianSplatPly(buildPly(5));
  ok(!!partial && partial.sh1Data === null, 'a partial f_rest set stays DC-only');
}

console.log(`fix-s3-shread-degree: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
