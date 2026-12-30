// U7-4 V9 (#532) — Pyro grid up-resolution (uprez) dedicated test.
//
// Pins the completion conditions V9-1..V9-8 of CC 114 (adopted by
// brief-u74-v9-20261224.md) at the lib level, plus the GLSL /
// wiring form pins. The tolerance derivation rule for V9-4 was
// pre-registered in the unit's start record
// (record-532-u74v9-start-20261228.md section 5-3): tolerances are
// derived from transfer-only measurements on the reference fields
// below (tol = max(4 * A, 1e-9)), and the strength-1 results must
// land inside them.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u74v9-')), 'bundle.mjs');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        pyroUprezTargetResolution, clampPyroUprezStrength, resolvePyroUprezSeed,
        pyroUprezCellIndex, pyroUprezSampleChannel, pyroUprezTransfer,
        pyroUprezHash, pyroUprezNoise, pyroUprezDetailNoise, pyroUprezDetailField,
        pyroUprezDetailMeanField, pyroUprezDetailMeanAtlasData,
        pyroUprezApply, pyroUprezDownAverage, pyroUprezField,
        PYRO_UPREZ_OCTAVES,
      } from './lib/pyroUprez.ts';
      export { PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS, pyroGridPassCount } from './lib/pyroGrid.ts';
      export { PYRO_GRID_UPREZ_FRAG, PYRO_GRID_COMMON } from './components/gpgpuShaderPyroGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ── Reference fields (fixed generation rules; see the start
// record section 5-3). A field is n^3 * 4 (density, temperature,
// fuel, burn).
function plumeField(n) {
  const f = new Float32Array(n * n * n * 4);
  for (let z = 0; z < n; z += 1) for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) {
    const dx = (x - (n - 1) / 2) / (0.16 * n);
    const dz = (z - (n - 1) / 2) / (0.16 * n);
    const dy = (y - 0.3 * n) / (0.3 * n);
    const d = 1.3 * Math.exp(-(dx * dx + dz * dz + dy * dy));
    const o = M.pyroUprezCellIndex(n, x, y, z) * 4;
    f[o] = d;
    f[o + 1] = 0.9 * d;
    f[o + 2] = 0.6 * d;
    f[o + 3] = 0.15 * d;
  }
  return f;
}
function blobField(n) {
  const blobs = [
    { c: [0.3, 0.25, 0.35], r: 0.13, a: 1.1 },
    { c: [0.62, 0.55, 0.5], r: 0.18, a: 0.8 },
    { c: [0.45, 0.8, 0.68], r: 0.1, a: 1.4 },
  ];
  const f = new Float32Array(n * n * n * 4);
  for (let z = 0; z < n; z += 1) for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) {
    let d = 0;
    for (const b of blobs) {
      const dx = (x / n - b.c[0]) / b.r;
      const dy = (y / n - b.c[1]) / b.r;
      const dz = (z / n - b.c[2]) / b.r;
      d += b.a * Math.exp(-(dx * dx + dy * dy + dz * dz));
    }
    const o = M.pyroUprezCellIndex(n, x, y, z) * 4;
    f[o] = d;
    f[o + 1] = 0.7 * d;
    f[o + 2] = 0.4 * d;
    f[o + 3] = 0.2 * d;
  }
  return f;
}
function noiseField(n) {
  // F3: a continuous hash-based value-noise field (the detail
  // module's own noise at a coarse wavelength).
  const f = new Float32Array(n * n * n * 4);
  for (let z = 0; z < n; z += 1) for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) {
    const v = M.pyroUprezNoise(x, y, z, 3.0, 7);
    const d = 0.25 + v;
    const o = M.pyroUprezCellIndex(n, x, y, z) * 4;
    f[o] = d;
    f[o + 1] = 0.8 * d;
    f[o + 2] = 0.5 * d;
    f[o + 3] = 0.1 * d;
  }
  return f;
}
const sumChannel = (f, c) => {
  let s = 0;
  for (let i = c; i < f.length; i += 4) s += f[i];
  return s;
};
const bitEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ── V9-1: a finer field is produced inside the product form;
// the solved (input) field is not modified.
{
  check('ladder: 32->48, 48->64, 64->96',
    M.pyroUprezTargetResolution(32) === 48
    && M.pyroUprezTargetResolution(48) === 64
    && M.pyroUprezTargetResolution(64) === 96);
  check('ladder: 96 has no target (128 is layout-only), unknown neither',
    M.pyroUprezTargetResolution(96) === null && M.pyroUprezTargetResolution(16) === null);
  const src = plumeField(32);
  const snapshot = Float32Array.from(src);
  const out = M.pyroUprezField(src, 32, 0.5, 3);
  check('V9-1: fine field exists at 48 with nF^3*4 values',
    out !== null && out.resolution === 48 && out.field.length === 48 * 48 * 48 * 4);
  check('V9-1: the solved field is not modified', bitEqual(src, snapshot));
  check('V9-1: at 96 the stage is inert (null)', M.pyroUprezField(plumeField(96), 96, 0.5, 3) === null);
}

// ── V9-3: strength 0 is exactly the pure transfer.
{
  const src = plumeField(32);
  const transfer = M.pyroUprezTransfer(src, 32, 48);
  const viaField = M.pyroUprezField(src, 32, 0, 3);
  check('V9-3: strength 0 equals the transfer bit-for-bit',
    viaField !== null && bitEqual(viaField.field, transfer));
  const applied = M.pyroUprezApply(transfer, 32, 48, 0, 3);
  check('V9-3: apply at strength 0 returns the transfer itself', applied === transfer);
}

// ── V9-2: raising the strength adds fine detail the smooth
// transfer does not have (detail energy grows with strength).
{
  const src = plumeField(32);
  const transfer = M.pyroUprezTransfer(src, 32, 48);
  const energy = (s) => {
    const out = M.pyroUprezApply(transfer, 32, 48, s, 3);
    let e = 0;
    for (let i = 0; i < out.length; i += 1) e += Math.abs(out[i] - transfer[i]);
    return e;
  };
  const e0 = energy(0);
  const eHalf = energy(0.5);
  const eFull = energy(1);
  check('V9-2: detail energy is 0 at strength 0 and grows with strength',
    e0 === 0 && eHalf > 0 && eFull > eHalf, `e0=${e0} e0.5=${eHalf} e1=${eFull}`);
}

// ── V9-4: down-averaged conservation inside the pre-registered
// tolerance derivation (transfer-only measurements, tol = 4A).
{
  const pairs = [
    ['F1', plumeField, 32], ['F1', plumeField, 48],
    ['F2', blobField, 32], ['F2', blobField, 48],
    ['F3', noiseField, 32],
  ];
  let aSum = 0;
  let aShape = 0;
  const measured = [];
  for (const [name, gen, nC] of pairs) {
    const nF = M.pyroUprezTargetResolution(nC);
    const src = gen(nC);
    const down = M.pyroUprezDownAverage(M.pyroUprezTransfer(src, nC, nF), nC, nF);
    const total = sumChannel(src, 0);
    const relSum = Math.abs(sumChannel(down, 0) - total) / total;
    let l1 = 0;
    for (let i = 0; i < src.length; i += 4) l1 += Math.abs(down[i] - src[i]);
    const relShape = l1 / total;
    aSum = Math.max(aSum, relSum);
    aShape = Math.max(aShape, relShape);
    measured.push(`${name}@${nC}: sum=${relSum.toExponential(3)} shape=${relShape.toExponential(3)}`);
  }
  const tolSum = Math.max(4 * aSum, 1e-9);
  const tolShape = Math.max(4 * aShape, 1e-9);
  console.log(`INFO V9-4 transfer-only: A_sum=${aSum.toExponential(3)} A_shape=${aShape.toExponential(3)} tol_sum=${tolSum.toExponential(3)} tol_shape=${tolShape.toExponential(3)}`);
  console.log(`INFO V9-4 per-pair: ${measured.join(' | ')}`);
  for (const [name, gen, nC] of pairs) {
    const nF = M.pyroUprezTargetResolution(nC);
    const src = gen(nC);
    const out = M.pyroUprezField(src, nC, 1, 3);
    const down = M.pyroUprezDownAverage(out.field, nC, nF);
    const total = sumChannel(src, 0);
    const relSum = Math.abs(sumChannel(down, 0) - total) / total;
    let l1 = 0;
    for (let i = 0; i < src.length; i += 4) l1 += Math.abs(down[i] - src[i]);
    const relShape = l1 / total;
    check(`V9-4: ${name}@${nC} strength 1 sum within tol`, relSum <= tolSum, `${relSum} > ${tolSum}`);
    check(`V9-4: ${name}@${nC} strength 1 shape within tol`, relShape <= tolShape, `${relShape} > ${tolShape}`);
  }
}

// ── V9-5: the detail stage has no time / frame input — a still
// field yields a still detail (the detail-attributable frame
// difference is exactly 0). The renderer's blue-noise jitter is
// a pixel-side effect and is not part of this measurement.
{
  check('V9-5: detail noise takes exactly (ux, uy, uz, seed)',
    M.pyroUprezDetailNoise.length === 4);
  const src = plumeField(32);
  const a = M.pyroUprezField(src, 32, 0.8, 5);
  const b = M.pyroUprezField(src, 32, 0.8, 5);
  check('V9-5: same field, two frames -> identical fine field',
    a !== null && b !== null && bitEqual(a.field, b.field));
  check('V9-5: the uprez GLSL has no time / frame uniform',
    !/uTime|uFrame|uFrameIndex/.test(M.PYRO_GRID_UPREZ_FRAG));
}

// ── V9-6: same settings and seed -> same result; a different
// seed -> a different detail.
{
  const src = blobField(32);
  const a = M.pyroUprezField(src, 32, 0.7, 11);
  const b = M.pyroUprezField(src, 32, 0.7, 11);
  const c = M.pyroUprezField(src, 32, 0.7, 12);
  check('V9-6: same seed reproduces bit-for-bit', a !== null && b !== null && bitEqual(a.field, b.field));
  check('V9-6: a different seed changes the detail', a !== null && c !== null && !bitEqual(a.field, c.field));
  check('seed resolver: non-finite -> 0, finite kept',
    M.resolvePyroUprezSeed(Number.NaN) === 0 && M.resolvePyroUprezSeed(7) === 7);
  check('strength clamp: [0,1], non-finite -> 0',
    M.clampPyroUprezStrength(-1) === 0 && M.clampPyroUprezStrength(2) === 1
    && M.clampPyroUprezStrength(0.25) === 0.25 && M.clampPyroUprezStrength(Number.NaN) === 0);
}

// ── V9-8: all four channels of the scalar face receive the
// same detail factor at the same fineness.
{
  const src = plumeField(32);
  const transfer = M.pyroUprezTransfer(src, 32, 48);
  const out = M.pyroUprezApply(transfer, 32, 48, 1, 3);
  let sameFactor = true;
  let zerosStayZero = true;
  let nonNegative = true;
  for (let i = 0; i < out.length; i += 4) {
    let factor = null;
    for (let c = 0; c < 4; c += 1) {
      if (out[i + c] < 0) nonNegative = false;
      if (transfer[i + c] === 0) {
        if (out[i + c] !== 0) zerosStayZero = false;
      } else {
        const f = out[i + c] / transfer[i + c];
        if (factor === null) factor = f;
        else if (Math.abs(f - factor) > 1e-6) sameFactor = false;
      }
    }
  }
  check('V9-8: one shared detail factor across density/temperature/fuel/burn', sameFactor);
  check('V9-8: zero channels stay zero, no channel goes negative', zerosStayZero && nonNegative);
}

// ── Mean field / atlas packing pins.
{
  const detail = M.pyroUprezDetailField(32, 48, 3);
  let maxAbs = 0;
  for (const v of detail) maxAbs = Math.max(maxAbs, Math.abs(v));
  check('detail field stays within [-1, 1]', maxAbs <= 1, `maxAbs=${maxAbs}`);
  const atlas = M.pyroUprezDetailMeanAtlasData(32, 48, 3);
  const size = 8 * 32; // layout 32: 8 cols x 4 rows of 32px tiles -> 256 x 128
  check('mean atlas data has the coarse atlas size',
    atlas !== null && atlas.length === 256 * 128 * 4, `len=${atlas?.length}`);
  void size;
}

// ── Pass count: the uprez stage adds exactly one pass when on.
{
  check('pass count: uprez adds exactly 1',
    M.pyroGridPassCount(16, false, false, false, true) === M.pyroGridPassCount(16) + 1
    && M.pyroGridPassCount(16) === 22);
}

// ── GLSL / wiring form pins.
{
  const frag = M.PYRO_GRID_UPREZ_FRAG;
  check('GLSL: uprez fragment exists with transfer + detail + mean fetch',
    frag.includes('pyroCoarseSample(uScalarIn, u - 0.5)')
    && frag.includes('pyroUprezDetailNoise(u, uSeed)')
    && frag.includes('pyroCoarseFetch(uDetailMeanIn, floor(u))')
    && frag.includes('clamp(d - k, -1.0, 1.0)')
    && frag.includes('t * (1.0 + uStrength * detail)'));
  // The needle renders each wavelength exactly as the GLSL
  // literal is written (integers with one decimal, fractions
  // verbatim) — a plain toFixed(1) would round 0.25 to "0.3"
  // and pin a wrong constant.
  const fmtW = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  check('GLSL: octave constants match the lib table',
    M.PYRO_UPREZ_OCTAVES.every((o) => frag.includes(`pyroUprezNoise(u, ${fmtW(o.wavelength)}, seed + ${o.seedOffset.toFixed(1)})`)));
  const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuPyroGridPasses.ts'), 'utf8');
  check('wiring: the runner draws the uprez pass only when enabled with a target',
    passesSrc.includes('pyroUprezMat') && passesSrc.includes('gpgpuPyroUprezEnabled') && passesSrc.includes('uprezScalar'));
  const sceneSrc = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('wiring: the feed publishes the fine texture + resolution when enabled',
    sceneSrc.includes('pyroGridUprezScalarTexture') && sceneSrc.includes('uprezResolution'));
  check('wiring: fine resolutions are renderable layouts (fog + raymarch read the feed)',
    [48, 64, 96].every((n) => M.PYRO_GRID_LAYOUTS[n] !== undefined)
    && M.PYRO_GRID_RESOLUTIONS.includes(48));
}

console.log(`\n${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
