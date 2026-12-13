// med09d-flip3d-family.test.mjs — MED-09D (review S1 B-4
// family) dedicated test: the flip3d surface family divides
// by the clamped tap span in all three implementations —
// TS curvature and tension grad(chi) numerically, the GLSL
// and WGSL twins structurally.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med09d-'));
writeFileSync(join(outDir, 'entry.ts'),
  `export { flip3dNormal, flip3dCurvatureAt, flip3dSurfaceTensionDelta, flip3dIndex } from ${JSON.stringify(join(root, 'lib/flip3d.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(outDir, 'lib.mjs'), logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const near = (a, b, eps = 1e-5) => Math.abs(a - b) < eps;

// ---- TS curvature at an edge cell ------------------------------------------
// phi = x*y: normals are (y, x, 0)/|(y, x, 0)|. At (0,2,2)
// the x-divergence is (n(1,2,2).x - n(0,2,2).x) / span(1)
// = (2/sqrt(5) - 1) / 1; the y and z terms vanish.
{
  const n = 6;
  const phi = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    phi[L.flip3dIndex(n, x, y, z)] = x * y;
  }
  const expected = (2 / Math.sqrt(5) - 1) / 1;
  const got = L.flip3dCurvatureAt(phi, n, 0, 2, 2);
  check('the edge curvature divides by the span, not by 2', near(got, expected), `got=${got} expected=${expected}`);
  check('the edge curvature is not the old halved value', !near(got, expected * 0.5, 1e-3), `got=${got}`);
  // Interior cell: (n(4,2,2).x - n(2,2,2).x)/2 with
  // n(x,2,2).x = 2/sqrt(x^2+4).
  const expIn = ((2 / Math.sqrt(20)) - (2 / Math.sqrt(8))) / 2
    + ((3 / Math.sqrt(18)) - (3 / Math.sqrt(10))) / 2;
  const gotIn = L.flip3dCurvatureAt(phi, n, 3, 2, 2);
  check('the interior curvature is unchanged', near(gotIn, expIn), `got=${gotIn} expected=${expIn}`);
}
// A constant normal field has zero curvature everywhere,
// edges included.
{
  const n = 6;
  const phi = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    phi[L.flip3dIndex(n, x, y, z)] = x + y;
  }
  check('a flat-normal field keeps zero curvature in the interior', near(L.flip3dCurvatureAt(phi, n, 3, 3, 3), 0));
}

// ---- TS tension grad(chi) at an edge cell ------------------------------------
// Sphere phi (centre 4,4,4, r 3) puts cell (0,4,4) in the
// band (phi = 1). chi = (x+1)^2/16 gives gx = (chi(1) -
// chi(0)) / span(1) = 0.1875 at x = 0.
{
  const n = 8;
  const phi = new Float32Array(n * n * n);
  const chi = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = L.flip3dIndex(n, x, y, z);
    phi[i] = Math.hypot(x - 4, y - 4, z - 4) - 3;
    chi[i] = ((x + 1) * (x + 1)) / 16;
  }
  const kappa = L.flip3dCurvatureAt(phi, n, 0, 4, 4);
  check('the sphere curvature at the edge cell is nonzero', Math.abs(kappa) > 0.05, `kappa=${kappa}`);
  const d = L.flip3dSurfaceTensionDelta(phi, chi, n, 0, 4, 4, 2, 0.5);
  const expected = 0.5 * 2 * kappa * 0.1875;
  check('the edge grad(chi) divides by the span', near(d.x, expected, 1e-4), `got=${d.x} expected=${expected}`);
  check('the edge grad(chi) is not the old halved value', !near(d.x, expected * 0.5, 1e-3), `got=${d.x}`);
}

// ---- Shader twins (structural) ----------------------------------------------
{
  const glsl = readFileSync(join(root, 'components/gpgpuShaderSimulationFlip3d.ts'), 'utf8');
  check('the GLSL surface helpers divide by flipTapSpan',
    glsl.includes('float flipTapSpan(float c)')
    && (glsl.match(/flipTapSpan\(cell\./g) || []).length >= 6);
  const surfaceBlock = glsl.slice(glsl.indexOf('FLIP3D_SURFACE_GLSL'), glsl.indexOf('FLIP3D_CURVATURE_FRAG'));
  check('the GLSL surface block keeps no uniform * 0.5 difference', !surfaceBlock.includes(') * 0.5'));
  const tensionBlock = glsl.slice(glsl.indexOf('FLIP3D_TENSION_FRAG'), glsl.indexOf('FLIP3D_JACOBI_FRAG'));
  check('the GLSL tension gradChi divides per axis', (tensionBlock.match(/uGridN - 1\.0/g) || []).length >= 3 && !tensionBlock.includes(') * 0.5;'));
}
{
  const wgsl = readFileSync(join(root, 'lib/webgpuCompute.ts'), 'utf8');
  check('the WGSL surface helpers divide by flipTapSpan',
    wgsl.includes('fn flipTapSpan(c: f32) -> f32'));
  // Re-pinned 2026-12-13 FIX-R2-MED-CURVATURE (#166): the normal
  // clamps its centre first (MED-10), so its three spans now read
  // from the clamped centre (flipTapSpan(c.) while the curvature's
  // three keep reading from its own centre (flipTapSpan(cell.).
  // The old whole-file count (flipTapSpan(cell. >= 6) cannot
  // distinguish the two sides, so the counts are pinned per
  // function instead.
  const normalFn = wgsl.slice(wgsl.indexOf('fn flipNormalAt'), wgsl.indexOf('fn flipCurvatureAt'));
  check('the WGSL normal divides by flipTapSpan at the clamped centre',
    (normalFn.match(/flipTapSpan\(c\./g) || []).length === 3
    && (normalFn.match(/flipTapSpan\(cell\./g) || []).length === 0);
  const curvatureAt = wgsl.indexOf('fn flipCurvatureAt');
  const curvatureFn = wgsl.slice(curvatureAt, wgsl.indexOf('\n}', curvatureAt));
  check('the WGSL curvature divides by flipTapSpan at its own centre',
    (curvatureFn.match(/flipTapSpan\(cell\./g) || []).length === 3);
  const surfaceBlock = wgsl.slice(wgsl.indexOf('FLIP3D_SURFACE_FN'), wgsl.indexOf('FLIP3D_CURVATURE_WGSL'));
  check('the WGSL surface block keeps no uniform * 0.5 difference', !surfaceBlock.includes(') * 0.5'));
  check('the WGSL tension gradChi divides per axis',
    (wgsl.match(/u\.gridN - 1\.0\) - max\(cell\./g) || []).length >= 3);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
