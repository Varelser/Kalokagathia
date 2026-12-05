// med09-neighbor-whitewater.test.mjs — MED-09 (review S1 B-3 + B-4)
// dedicated test: the shared neighbour sample-UV floors si
// like its TS/WGSL twins, and whitewater central differences
// divide by the actual clamped tap span.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med09-'));
const entry = join(outDir, 'lib.mjs');
writeFileSync(join(outDir, 'entry.ts'), [
  `export { NEIGHBOR_SUV_GLSL } from ${JSON.stringify(join(root, 'lib/gpgpuNeighborLoop.ts'))};`,
  `export { whitewaterVorticity, whitewater3dCurl, whitewater3dNormal, WHITEWATER_FIELD_SIZE } from ${JSON.stringify(join(root, 'lib/whitewater.ts'))};`,
  `export * as WW from ${JSON.stringify(join(root, 'components/gpgpuShaderWhitewater.ts'))};`,
  `export * as WW3 from ${JSON.stringify(join(root, 'components/gpgpuShaderWhitewater3d.ts'))};`,
].join('\n'));
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(entry).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-6;

// ---- B-3: the shared line floors si -----------------------------------------
check('the sample-UV line floors si in both components',
  L.NEIGHBOR_SUV_GLSL.includes('mod(floor(si), uTexSizeF)') && L.NEIGHBOR_SUV_GLSL.includes('floor(floor(si) / uTexSizeF)'));
// Numeric reading: with a fractional stride, the unfloored
// mapping's nearest texel differs from floor(si) exactly
// when fract(si) >= 0.5; the floored mapping never differs.
{
  const texSize = 128;
  const stride = texSize / 48;
  let oldMismatches = 0;
  let newMismatches = 0;
  for (let i = 0; i < 48; i++) {
    const si = i * stride;
    const want = Math.floor(si);
    const oldTexel = Math.round((si + 0.5) - 0.5); // nearest centre to (si + 0.5)
    const newTexel = Math.floor(si);
    if (oldTexel !== want) oldMismatches += 1;
    if (newTexel !== want) newMismatches += 1;
  }
  check('the old mapping demonstrably shifts texels (fract >= 0.5 cases exist)', oldMismatches > 0, String(oldMismatches));
  check('the floored mapping always lands on floor(si)', newMismatches === 0);
}

// ---- B-4 TS: known-gradient fields -------------------------------------------
// 3D curl: vel.z = x, so duz/dx = 1 and curl.y = -1 at every
// x, including both boundary planes (the old form gave -0.5).
{
  const n = 4;
  const vel = new Float32Array(n * n * n * 3);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    vel[((z * n + y) * n + x) * 3 + 2] = x;
  }
  check('curl.y = -1 at the x=0 boundary', near(L.whitewater3dCurl(vel, n, 0, 1, 1).y, -1),
    String(L.whitewater3dCurl(vel, n, 0, 1, 1).y));
  check('curl.y = -1 at the x=n-1 boundary', near(L.whitewater3dCurl(vel, n, 3, 1, 1).y, -1));
  check('curl.y = -1 in the interior', near(L.whitewater3dCurl(vel, n, 2, 1, 1).y, -1));
  check('the other curl components stay 0', near(L.whitewater3dCurl(vel, n, 0, 1, 1).x, 0) && near(L.whitewater3dCurl(vel, n, 0, 1, 1).z, 0));
}
// 3D normal: phi = x + y at the edge cell (0, 2, 2) — the
// gradient is (1, 1, 0), so the normal is (1/sqrt2, 1/sqrt2, 0);
// the old halved x component tilted it toward y.
{
  const n = 4;
  const phi = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    phi[(z * n + y) * n + x] = x + y;
  }
  const nrm = L.whitewater3dNormal(phi, n, 0, 2, 2);
  check('the boundary normal keeps the true direction', near(nrm.x, Math.SQRT1_2) && near(nrm.y, Math.SQRT1_2) && near(nrm.z, 0),
    JSON.stringify(nrm));
}
// 2D vorticity: vz = i, so dvz/dx = 1 at both i edges too.
{
  const S = L.WHITEWATER_FIELD_SIZE;
  const field = new Float32Array(S * S * 2);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) field[(j * S + i) * 2 + 1] = i;
  check('vorticity = 1 at i=0', near(L.whitewaterVorticity(field, 0, 5), 1), String(L.whitewaterVorticity(field, 0, 5)));
  check('vorticity = 1 at i=S-1', near(L.whitewaterVorticity(field, S - 1, 5), 1));
  check('vorticity = 1 in the interior', near(L.whitewaterVorticity(field, 30, 5), 1));
}

// ---- B-4 GLSL twins: structural ----------------------------------------------
{
  const wwAll = Object.values(L.WW).filter((v) => typeof v === 'string').join('\n');
  const ww3All = Object.values(L.WW3).filter((v) => typeof v === 'string').join('\n');
  check('wwVorticity divides by the clamped spans', wwAll.includes('max(spanX, 1.0)') && wwAll.includes('max(spanZ, 1.0)'));
  check('ww3Curl divides by the span vector', ww3All.includes('ww3TapSpan(cell)') && ww3All.includes('/ span.y'));
  check('ww3Normal divides by the span vector', ww3All.includes(') / span;'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
