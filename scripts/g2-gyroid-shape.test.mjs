// G2 (equivalent-digestion group 2, lattice) — shape test for
// the 'gyroid' morph target, one half of the GS-10 equivalent
// composition "implicit-surface (gyroid etc.) morph + CSG".
// Until now no test verified the gyroid target's shape itself
// (the only "gyroid" mention in tests was an SDF distance pin).
//
// The gyroid target is a TPMS *harmonic projection* (see the
// 'gyroid' case in lib/gpgpuMorphTargets.ts): points are placed
// by a parametric map whose radius is modulated by the gyroid
// field f = sin u cos v + sin v cos w + sin w cos u. It is NOT a
// sampling of the implicit surface f = 0, so this test pins the
// projection's own documented properties instead:
// - output shape: texSize^2 RGBA floats, all finite
// - pure and deterministic: same options -> byte-identical,
//   different seed -> different cloud
// - bounded by the formula's constants (r in [0.59, 1.11]
//   before the shared morph-space scaling; |y| <= 0.99)
// - the radial modulation is real: the xz-radius distribution
//   has substantial spread (a plain shell would not), and the
//   cloud reaches close to the formula's extents
// - a golden FNV-1a fingerprint of the whole cloud, so any
//   change to the gyroid map is a deliberate, visible event
//   (re-record by updating GOLDEN_FNV when the map changes
//   on purpose, and say so in the change record)
// - the WithNormals variant returns bit-identical point data
//   (documented invariant of buildGpgpuMorphTargetDataWithNormals)
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'g2gy-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { buildGpgpuMorphTargetData, buildGpgpuMorphTargetDataWithNormals, GPGPU_MORPH_TARGETS } from './lib/gpgpuMorphTargets.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { buildGpgpuMorphTargetData, buildGpgpuMorphTargetDataWithNormals, GPGPU_MORPH_TARGETS } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

check("gyroid is a registered morph target", GPGPU_MORPH_TARGETS.includes('gyroid'));

const OPTS = { texSize: 32, target: 'gyroid', worldScale: 1, jitter: 0, seed: 7 };
const d = buildGpgpuMorphTargetData(OPTS);
const count = OPTS.texSize * OPTS.texSize;

check('output is texSize^2 RGBA', d.length === count * 4, String(d.length));

let finite = true;
let maxAbsY = 0, maxAbsXZ = 0, maxRho = 0;
const rhos = [];
for (let i = 0; i < d.length; i += 4) {
  const x = d[i], y = d[i + 1], z = d[i + 2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) finite = false;
  maxAbsY = Math.max(maxAbsY, Math.abs(y));
  maxAbsXZ = Math.max(maxAbsXZ, Math.abs(x), Math.abs(z));
  const rho = Math.hypot(x, z);
  rhos.push(rho);
  maxRho = Math.max(maxRho, rho);
}
check('all points finite', finite);
check('|y| within the formula bound 0.99 (+ morph-space margin)', maxAbsY <= 1.05, String(maxAbsY));
check('|x|,|z| within r bound 1.11 (+ morph-space margin)', maxAbsXZ <= 1.3, String(maxAbsXZ));
check('cloud reaches near the y extent (> 0.9)', maxAbsY > 0.9, String(maxAbsY));
check('cloud reaches rho > 1.0 (radial modulation reaches outward)', maxRho > 1.0, String(maxRho));

const mean = rhos.reduce((a, b) => a + b, 0) / rhos.length;
const std = Math.sqrt(rhos.reduce((a, b) => a + (b - mean) ** 2, 0) / rhos.length);
check('xz-radius spread is substantial (std > 0.15; a shell would be degenerate)', std > 0.15, String(std));

// determinism and seed sensitivity
const d2 = buildGpgpuMorphTargetData(OPTS);
let identical = d.length === d2.length;
for (let i = 0; identical && i < d.length; i++) if (d[i] !== d2[i]) identical = false;
check('same options -> byte-identical cloud', identical);
const d3 = buildGpgpuMorphTargetData({ ...OPTS, seed: 8 });
let differs = false;
for (let i = 0; i < d.length; i++) if (d[i] !== d3[i]) { differs = true; break; }
check('different seed -> different cloud', differs);

// WithNormals invariant: point data bit-identical
const wn = buildGpgpuMorphTargetDataWithNormals(OPTS);
let sameData = wn.data.length === d.length;
for (let i = 0; sameData && i < d.length; i++) if (d[i] !== wn.data[i]) sameData = false;
check('WithNormals returns bit-identical point data', sameData);

// golden fingerprint (recorded 2026-11-29 from the shipped map)
const GOLDEN_FNV = 'dcbbefce';
let h = 0x811c9dc5;
const bytes = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
for (const b of bytes) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
check('golden FNV-1a fingerprint of the gyroid cloud', h.toString(16) === GOLDEN_FNV, h.toString(16));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
