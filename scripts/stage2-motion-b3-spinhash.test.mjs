/**
 * Regression test for the spin hash pairing defect (fixed
 * 2026-11-30): spinPhaseHash / spinSpeedHash in
 * lib/gpgpuSpeedDragSpin.ts were written with the yzx
 * expansion of the dmHash11 dot step
 *   d = x·(y+c) + y·(z+c) + z·(x+c)
 * while every GLSL twin (kaloSpinPhase / kaloSpinSpeedHash in
 * components/gpgpuSpinPass.ts, kaloOrientSpeedHash in
 * components/gpgpuOrientPass.ts, the GEOM_VERT phase / spin
 * hashes in components/gpgpuShaderVolumes.ts) uses the
 * p3.yxz swizzle, whose expansion is
 *   d = x·(y+c) + y·(x+c) + z·(z+c).
 * The two pairings are different functions (they disagree on
 * the overwhelming majority of inputs), so the CPU twins did
 * NOT match the shaders term for term as their doc comments
 * claimed.
 *
 * Pins:
 *  1 the TS hashes equal, exactly, an independent
 *    implementation written from the GLSL p3.yxz semantics
 *    (same operation order as the lib, derived from the
 *    shader text — not copied from the lib source).
 *  2 the TS hashes disagree with the old yzx expansion on
 *    the overwhelming majority of samples (the defect's
 *    signature — guards against a silent revert).
 *  3 the GLSL sources still carry the p3.yxz form (if the
 *    shader side ever changes its pairing, this test is the
 *    tripwire that forces the twins to be re-checked).
 *  4 spinSpeedMultiplier (the shared consumer, also used by
 *    lib/gpgpuOrient.ts orientOmega) is built on the
 *    corrected speed hash.
 */
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's2b3sh-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { spinPhaseHash, spinSpeedHash, spinSpeedMultiplier } from './lib/gpgpuSpeedDragSpin.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const { spinPhaseHash, spinSpeedHash, spinSpeedMultiplier } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- Independent references, written from the GLSL text -------
// GLSL (kaloSpinPhase):  p3 = fract(vec3(n) * vec3(0.1031,
// 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33);
// return fract((p3.x + p3.y) * p3.z);
// p3.yxz is the vector (p3.y, p3.x, p3.z), so the dot step is
// x·(y+c) + y·(x+c) + z·(z+c) — the yxz pairing.
const fract = (v) => v - Math.floor(v);
function hashYxz(n) {
  let x = fract(n * 0.1031);
  let y = fract(n * 0.1030);
  let z = fract(n * 0.0973);
  const d = x * (y + 33.33) + y * (x + 33.33) + z * (z + 33.33);
  x += d; y += d; z += d;
  return fract((x + y) * z);
}
// The pre-fix (defective) pairing: p3.yzx semantics.
function hashYzx(n) {
  let x = fract(n * 0.1031);
  let y = fract(n * 0.1030);
  let z = fract(n * 0.0973);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d; y += d; z += d;
  return fract((x + y) * z);
}
const phaseN = (u, v) => u * 127.1 + v * 311.7;
const speedN = (u, v) => (u + 19.19) * 127.1 + (v + 7.77) * 311.7;

// Texel-centre samples over a 256×256 pool grid, plus a
// coarse sweep of the unit square.
const samples = [];
for (let i = 0; i < 256; i += 7) {
  for (let j = 0; j < 256; j += 11) {
    samples.push([(i + 0.5) / 256, (j + 0.5) / 256]);
  }
}
for (let i = 0; i <= 16; i++) {
  for (let j = 0; j <= 16; j++) samples.push([i / 16, j / 16]);
}

// --- 1. exact agreement with the yxz reference -----------------
{
  let phaseMismatch = 0; let speedMismatch = 0;
  for (const [u, v] of samples) {
    if (spinPhaseHash(u, v) !== hashYxz(phaseN(u, v))) phaseMismatch += 1;
    if (spinSpeedHash(u, v) !== hashYxz(speedN(u, v))) speedMismatch += 1;
  }
  check(`spinPhaseHash equals the GLSL yxz expansion exactly (${samples.length} samples)`,
    phaseMismatch === 0, `${phaseMismatch} mismatch(es)`);
  check(`spinSpeedHash equals the GLSL yxz expansion exactly (${samples.length} samples)`,
    speedMismatch === 0, `${speedMismatch} mismatch(es)`);
}

// --- 2. disagreement with the old yzx pairing ------------------
{
  let phaseDiff = 0; let speedDiff = 0;
  for (const [u, v] of samples) {
    if (spinPhaseHash(u, v) !== hashYzx(phaseN(u, v))) phaseDiff += 1;
    if (spinSpeedHash(u, v) !== hashYzx(speedN(u, v))) speedDiff += 1;
  }
  const phasePct = (100 * phaseDiff) / samples.length;
  const speedPct = (100 * speedDiff) / samples.length;
  check(`spinPhaseHash differs from the old yzx pairing on >90% of samples (actual ${phasePct.toFixed(1)}%)`,
    phasePct > 90);
  check(`spinSpeedHash differs from the old yzx pairing on >90% of samples (actual ${speedPct.toFixed(1)}%)`,
    speedPct > 90);
}

// --- 3. GLSL sources still carry the yxz form ------------------
{
  const spinPass = readFileSync(join(ROOT, 'components', 'gpgpuSpinPass.ts'), 'utf8');
  const orientPass = readFileSync(join(ROOT, 'components', 'gpgpuOrientPass.ts'), 'utf8');
  const volumes = readFileSync(join(ROOT, 'components', 'gpgpuShaderVolumes.ts'), 'utf8');
  const yxzCount = (s) => (s.match(/dot\(p3, p3\.yxz \+ 33\.33\)/g) || []).length;
  check('gpgpuSpinPass.ts: kaloSpinPhase + kaloSpinSpeedHash both use p3.yxz',
    yxzCount(spinPass) >= 2 && !spinPass.includes('p3.yzx'), `yxz=${yxzCount(spinPass)}`);
  check('gpgpuOrientPass.ts: kaloOrientSpeedHash uses p3.yxz',
    yxzCount(orientPass) >= 1 && !orientPass.includes('p3.yzx'), `yxz=${yxzCount(orientPass)}`);
  check('gpgpuShaderVolumes.ts: GEOM_VERT phase / spin hashes use the yxz form',
    volumes.includes('phaseP3.yxz + 33.33') && volumes.includes('spinP3.yxz + 33.33') && !volumes.includes('P3.yzx'));
}

// --- 4. the shared consumer rides the corrected hash -----------
{
  let ok = true;
  for (const [u, v] of samples.slice(0, 64)) {
    const r = 0.6;
    if (spinSpeedMultiplier(u, v, r) !== 1 - r + 2 * r * hashYxz(speedN(u, v))) ok = false;
  }
  check('spinSpeedMultiplier is built on the corrected (yxz) speed hash', ok);
  check('spinSpeedMultiplier is exactly 1 at random 0', spinSpeedMultiplier(0.3, 0.7, 0) === 1);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
