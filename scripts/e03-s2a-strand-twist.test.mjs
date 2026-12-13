// e03-s2a-strand-twist.test.mjs — E03-S2a Cosserat ねじれ双子の登録線テスト
//
// 登録線は設計文書 e03-s2a-strand-twist-design-20261202.md §4
// (T2 の保存の線は同節の改訂つき)。双子は lib/gpgpuStrandTwist.ts。
//   T1 静的ねじれ: 先端回転が理論値と相対 1e-3 / 分布の直線性 / 有限
//   T2 振動: 周期が離散モード 2%・連続体 12% / 全エネルギーの保存 2%
//   T3 分離: 曲げとねじれが互いに影響しない (ビット厳密)
//   決定性: ハッシュのビット一致
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');

const ENTRY = join(here, '.e03s2a-entry.ts');
const BUNDLE = join(here, '.e03s2a-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandTwist.ts'))};`,
  `export { createStrandBundle, stepStrandBundle, strandBundleHash } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandXpbd.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond) {
  if (cond) console.log('PASS', name);
  else { failures++; console.log('FAIL', name); }
}
function record(name, value) { console.log('RECORD', name, value); }

const DT = 1 / 60;
const TIP_THEORY = 0.4; // T=5, L_total=80, GJ=1000 -> 5*80/1000

function totalEnergy(st) {
  let e = 0;
  for (let i = 0; i < st.count; i++) e += 0.5 * st.params.particleInertia * st.omega[i] * st.omega[i];
  for (let s = 0; s < st.strandStart.length; s++) {
    const start = st.strandStart[s];
    const per = st.params.particlesPerStrand;
    for (let k = 0; k < per - 1; k++) {
      const d = st.phi[start + k + 1] - st.phi[start + k];
      e += (st.params.torsionalRigidity / (2 * st.params.segmentLength)) * d * d;
    }
  }
  return e;
}

// ── T1: 静的ねじれ ──────────────────────────────────────────
{
  const st = M.createStrandTwist();
  for (let s = 0; s < 6000; s++) M.stepStrandTwist(st, { tipTorque: 5, damping: 0.02 }, DT);
  const tip = M.strandTipTwist(st, 0);
  let maxDev = 0;
  for (let k = 0; k < 9; k++) {
    maxDev = Math.max(maxDev, Math.abs(M.strandTwistAt(st, 0, k) - (TIP_THEORY * k) / 8));
  }
  record('t1 tip', tip);
  record('t1 rel err', Math.abs(tip - TIP_THEORY) / TIP_THEORY);
  record('t1 max linear dev', maxDev);
  ok('t1 all finite', M.strandTwistAllFinite(st));
  ok('t1 tip matches Cosserat statics within 1e-3', Math.abs(tip - TIP_THEORY) / TIP_THEORY <= 1e-3);
  ok('t1 twist distribution is linear within 1e-3 x tip', maxDev <= 1e-3 * TIP_THEORY);
}

// ── T2: ねじれ振動 ──────────────────────────────────────────
{
  const st = M.createStrandTwist();
  M.setStrandTwistProfile(st, 0, Array.from({ length: 9 }, (_, k) => (TIP_THEORY * k) / 8));
  const e0 = totalEnergy(st);
  const tips = [];
  let maxEnergyDev = 0;
  for (let s = 1; s <= 2400; s++) {
    M.stepStrandTwist(st, { tipTorque: 0, damping: 0 }, DT);
    tips.push(M.strandTipTwist(st, 0));
    if (s % 60 === 0) maxEnergyDev = Math.max(maxEnergyDev, Math.abs(totalEnergy(st) - e0) / e0);
  }
  const crossings = [];
  for (let i = 1; i < tips.length; i++) {
    if (tips[i - 1] > 0 && tips[i] <= 0) {
      crossings.push((i - 1 + tips[i - 1] / (tips[i - 1] - tips[i])) * DT);
    }
  }
  const periods = [];
  for (let i = 1; i < crossings.length; i++) periods.push(crossings[i] - crossings[i - 1]);
  const avg = periods.slice(1, 4).reduce((a, b) => a + b, 0) / 3;
  const discrete = (2 * Math.PI) / (2 * Math.sqrt(100 / 1) * Math.sin(Math.PI / 34));
  const continuum = (4 * 80) / Math.sqrt(1000 / 0.1);
  record('t2 period (avg of cycles 2-4)', avg);
  record('t2 discrete reference', discrete);
  record('t2 continuum reference', continuum);
  record('t2 max energy rel dev', maxEnergyDev);
  ok('t2 all finite', M.strandTwistAllFinite(st));
  ok('t2 period within 2% of the discrete fundamental mode', Math.abs(avg - discrete) / discrete <= 0.02);
  ok('t2 period within 12% of the continuum fundamental', Math.abs(avg - continuum) / continuum <= 0.12);
  ok('t2 total energy conserved within 2% over 10 periods', maxEnergyDev <= 0.02);
}

// ── T3: 部門の分離 ──────────────────────────────────────────
{
  const bundleA = M.createStrandBundle({ strandCount: 64 });
  const bundleB = M.createStrandBundle({ strandCount: 64 });
  const twistIdle = M.createStrandTwist({ strandCount: 64, particlesPerStrand: 9 });
  const twistDriven = M.createStrandTwist({ strandCount: 64, particlesPerStrand: 9 });
  for (let s = 0; s < 600; s++) {
    M.stepStrandBundle(bundleA, { wind: [0, 0, 240], gravityY: -240 }, DT);
    M.stepStrandBundle(bundleB, { wind: [0, 0, 240], gravityY: -240 }, DT);
    M.stepStrandTwist(twistIdle, { tipTorque: 0, damping: 0 }, DT);
    M.stepStrandTwist(twistDriven, { tipTorque: 5, damping: 0.01 }, DT);
  }
  let idleAllZero = true;
  for (let i = 0; i < twistIdle.phi.length; i++) if (twistIdle.phi[i] !== 0) idleAllZero = false;
  ok('t3 bending run leaves twist exactly zero (idle sector)', idleAllZero);
  ok('t3 driven twist does not move positions (bit-identical)',
    M.strandBundleHash(bundleA) === M.strandBundleHash(bundleB));
  ok('t3 driven twist actually turned', M.strandTipTwist(twistDriven, 0) > 0.1);
}

// ── 決定性 ──────────────────────────────────────────────────
{
  const a = M.createStrandTwist();
  const b = M.createStrandTwist();
  for (let s = 0; s < 1200; s++) {
    M.stepStrandTwist(a, { tipTorque: 5, damping: 0.005 }, DT);
    M.stepStrandTwist(b, { tipTorque: 5, damping: 0.005 }, DT);
  }
  ok('determinism (bit-identical twist hash)', M.strandTwistHash(a) === M.strandTwistHash(b));
}

// ── E03S2A-1/-2: stiff setups stay stable, bad inputs guarded ──
{
  const DT60 = 1 / 60;
  // k = GJ / L = 4e5 with substeps 1: dtSub * w_max >> 2, the
  // bare integrator diverged exponentially.
  const stiff = M.createStrandTwist({
    strandCount: 2, particlesPerStrand: 9,
    torsionalRigidity: 4e5, segmentLength: 1, substeps: 1,
  });
  for (let s = 0; s < 600; s++) M.stepStrandTwist(stiff, { tipTorque: 5, damping: 0.01 }, DT60);
  ok('E03S2A-1: stiff / short-segment setup stays finite under the CFL guard',
    M.strandTwistAllFinite(stiff));
  ok('E03S2A-1: stiff setup stays bounded', Math.max(...stiff.phi.map(Math.abs)) < 100,
    `maxPhi=${Math.max(...stiff.phi.map(Math.abs))}`);
  const st = M.createStrandTwist({ strandCount: 2, particlesPerStrand: 5 });
  const h0 = M.strandTwistHash(st);
  M.stepStrandTwist(st, { tipTorque: 5, damping: 0 }, 0);
  M.stepStrandTwist(st, { tipTorque: 5, damping: 0 }, Number.NaN);
  ok('E03S2A-2: dt <= 0 / NaN steps are no-ops', M.strandTwistHash(st) === h0);
  const neg = M.createStrandTwist({ strandCount: 1, particlesPerStrand: 5, torsionalRigidity: -50 });
  ok('E03S2A-2: negative rigidity falls back to the default',
    neg.params.torsionalRigidity === M.STRAND_TWIST_DEFAULTS.torsionalRigidity);
  const badLen = M.createStrandTwist({ strandCount: 1, particlesPerStrand: 5, segmentLength: 0 });
  ok('E03S2A-2: segmentLength 0 falls back to the default',
    badLen.params.segmentLength === M.STRAND_TWIST_DEFAULTS.segmentLength);
}

if (failures > 0) {
  console.log(`${failures} FAILURES`);
  process.exit(1);
}
console.log('ALL PASS');
