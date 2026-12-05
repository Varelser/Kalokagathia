// med09c-flip3d-normal.test.mjs — MED-09C (review S1 B-4
// family) dedicated test: flip3dNormal divides by the
// clamped tap span, so boundary normals keep the true
// direction; interior and zero-gradient behavior unchanged.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med09c-'));
writeFileSync(join(outDir, 'entry.ts'),
  `export { flip3dNormal, flip3dIndex } from ${JSON.stringify(join(root, 'lib/flip3d.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(outDir, 'lib.mjs'), logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-6;

const n = 6;
const phi = new Float32Array(n * n * n);
for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
  phi[L.flip3dIndex(n, x, y, z)] = x + y;
}
// Edge cell (0, 2, 2): the true gradient is (1, 1, 0). The
// old form halved gx only and tilted the normal toward y.
{
  const v = L.flip3dNormal(phi, n, 0, 2, 2);
  check('the edge normal keeps the true direction', near(v.x, Math.SQRT1_2) && near(v.y, Math.SQRT1_2) && near(v.z, 0), JSON.stringify(v));
}
// Corner cell (0, 0, 2): both in-plane spans are 1.
{
  const v = L.flip3dNormal(phi, n, 0, 0, 2);
  check('the corner normal keeps the true direction', near(v.x, Math.SQRT1_2) && near(v.y, Math.SQRT1_2) && near(v.z, 0), JSON.stringify(v));
}
// Interior cell: unchanged.
{
  const v = L.flip3dNormal(phi, n, 3, 3, 2);
  check('the interior normal is unchanged', near(v.x, Math.SQRT1_2) && near(v.y, Math.SQRT1_2) && near(v.z, 0), JSON.stringify(v));
}
// Axis-aligned phi at the far edge: (1, 0, 0) either way,
// pinned so the span change cannot flip a sign.
{
  const p2 = new Float32Array(n * n * n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    p2[L.flip3dIndex(n, x, y, z)] = x;
  }
  const v = L.flip3dNormal(p2, n, n - 1, 2, 2);
  check('the far-edge axis normal is (1,0,0)', near(v.x, 1) && near(v.y, 0) && near(v.z, 0), JSON.stringify(v));
}
// Zero gradient: zero vector, unchanged.
{
  const p3 = new Float32Array(n * n * n).fill(2);
  const v = L.flip3dNormal(p3, n, 0, 0, 0);
  check('a flat phi gives the zero vector', v.x === 0 && v.y === 0 && v.z === 0, JSON.stringify(v));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
