// Layer-1 test: splat degree-1 SH colour (COLOR-SH
// stage 1) — the evaluation twin (3DGS convention, clamp,
// DC fallback), the PLY f_rest read (ASCII + binary, the
// partial / absent set dropping to DC-only), the payload
// transpose into sh1Data, the activity predicate, the
// colour-master resolution, and the shader variant
// strings (default byte-stable, SH form gated).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'splat-sh1-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.splat-sh1-entry.ts'), `
export { evaluateSplatSh1Color, SH_DEGREE_1_BASIS } from '${process.cwd()}/lib/gpgpuSplatSh';
export { parseGaussianSplatFile } from '${process.cwd()}/lib/gaussianSplatIngest';
export { splatSh1Active } from '${process.cwd()}/lib/gpgpuSplatColumns';
export { buildSplatVert } from '${process.cwd()}/components/gpgpuShaderSplats';
export { resolveColorMaster } from '${process.cwd()}/lib/appStateConfigNormalization';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.splat-sh1-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) < eps;
const C1 = M.SH_DEGREE_1_BASIS;

// ── Twin evaluation ────────────────────────────────────
{
  const rest = new Float32Array(9);
  rest[1] = 1; // R, coefficient 1 (the z basis)
  const dc = [0.5, 0.5, 0.5];
  const front = M.evaluateSplatSh1Color(dc, rest, 0, 0, 1);
  ok(near(front[0], 0.5 + C1) && near(front[1], 0.5) && near(front[2], 0.5),
    'view along +Z adds C1 * c1 to R only');
  const back = M.evaluateSplatSh1Color(dc, rest, 0, 0, -1);
  ok(near(back[0], 0.5 - C1), 'view along -Z subtracts it');
  const top = M.evaluateSplatSh1Color(dc, rest, 0, 1, 0);
  ok(near(top[0], 0.5), 'the z basis is silent along Y');
  rest[0] = 1; // R, coefficient 0 (the -y basis)
  const top2 = M.evaluateSplatSh1Color(dc, rest, 0, 1, 0);
  ok(near(top2[0], 0.5 - C1), 'coefficient 0 carries the -y basis sign');
  const zeroRest = M.evaluateSplatSh1Color(dc, new Float32Array(9), 1, 2, 3);
  ok(zeroRest.every((v) => v === 0.5), 'zero coefficients evaluate to the DC colour');
  const clamped = M.evaluateSplatSh1Color(dc, new Float32Array(9).fill(-40), 0, 0, 1);
  ok(clamped.every((v) => v === 0), 'negative results clamp at zero');
  const zeroDir = M.evaluateSplatSh1Color(dc, rest, 0, 0, 0);
  ok(zeroDir.every((v) => v === 0.5), 'a zero direction returns the DC colour');
}

// ── PLY ingest: ASCII with f_rest ──────────────────────
const PROPS = [
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
];
const REST = ['f_rest_0', 'f_rest_1', 'f_rest_2', 'f_rest_3', 'f_rest_4', 'f_rest_5', 'f_rest_6', 'f_rest_7', 'f_rest_8'];
function plyAscii(withRest, restValues) {
  const props = withRest ? [...PROPS, ...REST] : PROPS;
  const header = [
    'ply', 'format ascii 1.0', 'element vertex 1',
    ...props.map((p) => `property float ${p}`),
    'end_header',
  ].join('\n');
  const row = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
  if (withRest) row.push(...restValues);
  return new TextEncoder().encode(`${header}\n${row.join(' ')}\n`).buffer;
}
{
  const restValues = [0, 1, 0, 0, 0, 2, 0, 0, 0]; // R c1 = 1, G c2 = 2
  const cols = M.parseGaussianSplatFile(plyAscii(true, restValues), 'a.ply');
  ok(!!cols && cols.hasSh1 === true && !!cols.sh1Data, 'ASCII PLY with f_rest carries the degree-1 payload');
  if (cols?.sh1Data) {
    // texel k = (R coeff k, G coeff k, B coeff k, 0)
    ok(cols.sh1Data[4] === 1 && cols.sh1Data[5] === 0 && cols.sh1Data[6] === 0,
      'payload texel 1 holds coefficient 1 per channel');
    ok(cols.sh1Data[8] === 0 && cols.sh1Data[9] === 2 && cols.sh1Data[10] === 0,
      'payload texel 2 holds coefficient 2 per channel');
  }
  const dcOnly = M.parseGaussianSplatFile(plyAscii(false), 'b.ply');
  ok(!!dcOnly && dcOnly.hasSh1 === false && dcOnly.sh1Data === null,
    'a DC-only PLY stays DC-only');
}

// ── PLY ingest: binary little-endian ───────────────────
{
  const props = [...PROPS, ...REST];
  const header = [
    'ply', 'format binary_little_endian 1.0', 'element vertex 1',
    ...props.map((p) => `property float ${p}`),
    'end_header',
  ].join('\n') + '\n';
  const headerBytes = new TextEncoder().encode(header);
  const row = new Float32Array(props.length);
  row[10] = 1; // rot_0 (w)
  row[PROPS.length + 1] = 3; // f_rest_1 = 3
  const buf = new ArrayBuffer(headerBytes.length + row.byteLength);
  new Uint8Array(buf).set(headerBytes, 0);
  new Uint8Array(buf).set(new Uint8Array(row.buffer), headerBytes.length);
  const cols = M.parseGaussianSplatFile(buf, 'c.ply');
  ok(!!cols && cols.hasSh1 === true && cols.sh1Data?.[4] === 3,
    'binary PLY reads f_rest through the fast path');
}

// ── Predicate + master resolution + defaults ───────────
{
  const cols = M.parseGaussianSplatFile(plyAscii(true, new Array(9).fill(0)), 'a.ply');
  const on = {
    ...M.APP_STATE_DEFAULT_GPGPU,
    gpgpuSplatEnabled: true,
    gpgpuColorMasterEnabled: true,
    gpgpuSplatSh1Enabled: true,
  };
  ok(M.splatSh1Active(on, cols) === true, 'predicate stands with key + master + payload');
  ok(M.splatSh1Active({ ...on, gpgpuSplatSh1Enabled: false }, cols) === false, 'key off drops the predicate');
  ok(M.splatSh1Active({ ...on, gpgpuColorMasterEnabled: false }, cols) === false, 'master off drops the predicate');
  const resolved = M.resolveColorMaster({
    ...on, gpgpuColorMasterEnabled: false, gpgpuVelColorEnabled: true,
  });
  ok(resolved.gpgpuSplatSh1Enabled === false, 'master-off resolution forces the SH key off');
  ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuSplatSh1Enabled === false, 'the key defaults off');
}

// ── Shader variant strings ─────────────────────────────
{
  const stock = M.buildSplatVert();
  ok(stock === M.buildSplatVert({}), 'default build is stable');
  ok(!stock.includes('uSplatSh1Tex'), 'the stock vertex has no SH uniforms');
  const sh = M.buildSplatVert({ sh1Path: true });
  ok(sh.includes('uniform sampler2D uSplatSh1Tex;'), 'the SH variant declares the payload texture');
  ok(sh.includes('shColor = max(dcColor +'), 'the SH variant evaluates the degree-1 term');
  ok(sh.includes('vColor = vec4(splatColor, opacity);'), 'the SH variant keeps the colour tail');
  const fast = M.buildSplatVert({ sh1Path: true, monochromeFastPath: true });
  ok(!fast.includes('uSplatSh1Tex'), 'the Fast Path never takes the SH colour variant');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
