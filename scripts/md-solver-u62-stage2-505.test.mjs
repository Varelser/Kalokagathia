#!/usr/bin/env node
// md-solver-u62-stage2-505.test.mjs — #505
// U6-2 第2段（熱浴・アンサンブル）の専用テスト。
//
// 目的: 確定 determination-u62-md-solver-20261224.md の第2段の
// 完了条件を固定する。
// - K2（熱浴側）: 熱浴は作用を算出して返し、MD 側が第1段の
//   外力受け口で反映する。制御状態 ζ の所有は熱浴側にあり、
//   粒子状態（MdSystem）には入らない。浴 OFF は作用が無いこと
// - K3: NVT が成立し、浴交換量が作用区間について直接記録
//   できる。導出量は導出と明記される。全ステップの運動
//   エネルギー変化と浴交換量は同一視しない
// - §3（作用帰属の隔離比較）: 同一の初期状態から浴の適用
//   有無だけを変えた対で、乖離が浴の作用に帰属すること
// - K6: #321（lib/brownianMotion.ts、Langevin／OU）との
//   相互 import が無く、本モジュールは Langevin 動力学を
//   実装しない
//
// Run: node scripts/md-solver-u62-stage2-505.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const md = await load('lib/mdSolver.ts');
const th = await load('lib/mdThermostat.ts');

const zeroProvider = (n) => () => ({
  force: new Float64Array(n * 3), potentialEnergy: 0, virial: 0,
});

// 決定的な速度初期化（テスト内 LCG）: 一様質量、重心速度を除き、
// 目標温度へ厳密にスケールする
function seededSystem(nSide, rho, targetT, seed = 0x12345678) {
  const sys = md.makeLatticeSystem(nSide, rho);
  let s = seed >>> 0;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
  for (let i = 0; i < sys.n * 3; i++) sys.vel[i] = rnd();
  const p = md.totalMomentum(sys);
  for (let i = 0; i < sys.n; i++) {
    for (let k = 0; k < 3; k++) sys.vel[i * 3 + k] -= p[k] / (sys.n * sys.mass[i]);
  }
  const scale = Math.sqrt(targetT / md.temperatureOf(sys));
  for (let i = 0; i < sys.n * 3; i++) sys.vel[i] *= scale;
  return sys;
}

// ----------------------------------------------------------------
// 1. 生成と検証（不正入力は理由を問わず例外で拒否）
// ----------------------------------------------------------------
{
  const bath = th.createNoseHooverThermostat({ targetTemperature: 1.0, couplingMass: 30 });
  check('kind is nose-hoover', bath.kind === 'nose-hoover');
  check('enabled defaults to true', bath.enabled === true);
  check('zeta defaults to 0', bath.zeta === 0);
  check('exchange record starts empty',
    bath.stepsActed === 0 && bath.totalWorkByBath === 0 && bath.lastStepWork === 0);
  const bath2 = th.createNoseHooverThermostat({
    targetTemperature: 0.8, couplingMass: 12, enabled: false, initialZeta: 0.25,
  });
  check('initialZeta and enabled=false are honoured', bath2.zeta === 0.25 && bath2.enabled === false);
  for (const bad of [
    { targetTemperature: 0, couplingMass: 10 },
    { targetTemperature: -1, couplingMass: 10 },
    { targetTemperature: NaN, couplingMass: 10 },
    { targetTemperature: 1, couplingMass: 0 },
    { targetTemperature: 1, couplingMass: -3 },
    { targetTemperature: 1, couplingMass: Infinity },
    { targetTemperature: 1, couplingMass: 10, initialZeta: NaN },
  ]) {
    let threw = false;
    try { th.createNoseHooverThermostat(bad); } catch { threw = true; }
    check(`invalid parameters refused (${JSON.stringify(bad)})`, threw);
  }
  check('coupling mass from timescale: Q = dof*T0*tau^2',
    th.noseHooverCouplingMass(192, 1.0, 0.5) === 48);
  let threw = false;
  try { th.noseHooverCouplingMass(192, 1.0, 0); } catch { threw = true; }
  check('zero timescale refused', threw);
}

// ----------------------------------------------------------------
// 2. 作用の形（K2）: F_i = -zeta * m_i * v_i、OFF は作用なし
// ----------------------------------------------------------------
{
  const sys = md.createMdSystem({
    positions: [1, 1, 1, 3, 3, 3],
    velocities: [1, 2, 3, -1, 0.5, 2],
    masses: [2, 3],
    L: 10,
  });
  const bath = th.createNoseHooverThermostat({
    targetTemperature: 1, couplingMass: 10, initialZeta: 0.5,
  });
  const f = th.thermostatForce(bath, sys);
  const expect = [-1, -2, -3, 1.5, -0.75, -3];
  check('thermostat force is -zeta*m*v elementwise',
    expect.every((v, i) => near(f[i], v, 1e-15)), `${Array.from(f)}`);
  const out = new Float64Array(6);
  check('out parameter is filled and returned', th.thermostatForce(bath, sys, out) === out
    && expect.every((v, i) => near(out[i], v, 1e-15)));
  let threw = false;
  try { th.thermostatForce(bath, sys, new Float64Array(5)); } catch { threw = true; }
  check('wrong-length force target refused', threw);
  bath.enabled = false;
  const fOff = th.thermostatForce(bath, sys);
  check('disabled bath computes zero action', fOff.every((v) => v === 0));
  bath.enabled = true;
  bath.zeta = 0;
  check('zero zeta computes zero action', th.thermostatForce(bath, sys).every((v) => v === 0));
}

// ----------------------------------------------------------------
// 3. MD 側への反映と制御状態の所有（K2）: 解析値で固定する
// ----------------------------------------------------------------
{
  const sys = md.createMdSystem({
    positions: [5, 5, 5], velocities: [1, 0, 0], masses: [2], L: 10,
  });
  const bath = th.createNoseHooverThermostat({
    targetTemperature: 1.0, couplingMass: 10, initialZeta: 0.5,
  });
  const dt = 0.01;
  const keBefore = md.kineticEnergy(sys);
  const { step } = th.stepVelocityVerletWithThermostat(sys, dt, zeroProvider(1), bath);
  // F = -0.5*2*1 = -1; v_half = 1 - 0.0025; dx = dt*v_half
  check('velocity reflects the bath force through both half-kicks',
    near(sys.vel[0], 1 * (1 - 0.5 * dt), 1e-12), `${sys.vel[0]}`);
  check('position drifts with the half-kick velocity',
    near(sys.pos[0], 5 + dt * (1 - 0.25 * dt), 1e-12), `${sys.pos[0]}`);
  check('step is recorded as acted', step.acted === true && bath.stepsActed === 1);
  check('recorded work equals F*dx for the step',
    near(step.workByBath, -1 * dt * (1 - 0.25 * dt), 1e-12), `${step.workByBath}`);
  check('with no pair force the step work equals the KE change',
    near(step.workByBath, md.kineticEnergy(sys) - keBefore, 1e-12),
    `${step.workByBath} vs ${md.kineticEnergy(sys) - keBefore}`);
  // zeta はステップ後の KE で進む: dζ = dt*(2KE - 3*T0)/Q
  const keAfter = md.kineticEnergy(sys);
  check('zeta advanced from the post-step kinetic energy',
    near(bath.zeta, 0.5 + (dt * (2 * keAfter - 3 * 1.0)) / 10, 1e-12), `${bath.zeta}`);
  check('zeta moved (bath state is live)', bath.zeta !== 0.5);
  check('particle state carries no thermostat field',
    !('zeta' in sys) && !('thermostat' in sys)
      && Object.keys(sys).sort().join(',') === 'L,mass,n,pos,vel',
    Object.keys(sys).join(','));
  check('step record reports temperature and zeta after the step',
    near(step.temperatureAfter, md.temperatureOf(sys), 1e-15) && step.zetaAfter === bath.zeta);
}

// ----------------------------------------------------------------
// 4. 浴 OFF は「作用が無い」こと（K2）: 無浴の素のステップと
//    ビット単位で一致し、熱浴側の状態は一切動かない
// ----------------------------------------------------------------
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  const provider = (s) => md.computeForcesBrute(s, lj);
  const a = seededSystem(4, 0.5, 1.2);
  const b = seededSystem(4, 0.5, 1.2);
  const bath = th.createNoseHooverThermostat({
    targetTemperature: 0.7, couplingMass: 10, enabled: false, initialZeta: 0.3,
  });
  let allUnacted = true;
  for (let i = 0; i < 50; i++) {
    md.stepVelocityVerlet(a, 0.004, provider);
    const { step } = th.stepVelocityVerletWithThermostat(b, 0.004, provider, bath);
    if (step.acted || step.workByBath !== 0) allUnacted = false;
  }
  check('disabled bath never acts over 50 steps', allUnacted);
  check('disabled-bath trajectory is bit-identical to the plain step',
    a.pos.every((v, i) => v === b.pos[i]) && a.vel.every((v, i) => v === b.vel[i]));
  check('disabled bath leaves zeta and the record untouched',
    bath.zeta === 0.3 && bath.stepsActed === 0 && bath.totalWorkByBath === 0);
}

// ----------------------------------------------------------------
// 5. 交換量の直接記録（K3）: 自由粒子では各ステップの仕事が
//    そのステップの KE 変化と一致し、累積はその和であること。
//    導出量は導出として定義されること
// ----------------------------------------------------------------
{
  const sys = seededSystem(3, 0.5, 1.5);
  const bath = th.createNoseHooverThermostat({
    targetTemperature: 0.8, couplingMass: 10, initialZeta: 0.2,
  });
  const provider = zeroProvider(sys.n);
  let sumWork = 0;
  let perStepOk = true;
  const keStart = md.kineticEnergy(sys);
  for (let i = 0; i < 200; i++) {
    const ke0 = md.kineticEnergy(sys);
    const { step } = th.stepVelocityVerletWithThermostat(sys, 0.004, provider, bath);
    const ke1 = md.kineticEnergy(sys);
    if (!near(step.workByBath, ke1 - ke0, 1e-9)) perStepOk = false;
    sumWork += step.workByBath;
  }
  check('per-step recorded work equals the per-step KE change (no pair force)', perStepOk);
  check('cumulative record is the sum over acting steps',
    near(bath.totalWorkByBath, sumWork, 1e-9), `${bath.totalWorkByBath} vs ${sumWork}`);
  check('cumulative record equals the total KE change (no pair force)',
    near(bath.totalWorkByBath, md.kineticEnergy(sys) - keStart, 1e-8),
    `${bath.totalWorkByBath} vs ${md.kineticEnergy(sys) - keStart}`);
  check('record counts exactly the acting steps', bath.stepsActed === 200);
  check('last step work is recorded', bath.lastStepWork !== 0);
  const rec = th.exchangeRecord(bath);
  check('exchange record snapshot matches the bath fields',
    rec.stepsActed === 200 && rec.totalWorkByBath === bath.totalWorkByBath
      && rec.lastStepWork === bath.lastStepWork);
  check('derived bath energy change is the negative of the recorded work',
    th.bathEnergyChangeDerived(bath) === -bath.totalWorkByBath);
  check('the bath actually removed energy toward the colder target',
    bath.totalWorkByBath < 0, `${bath.totalWorkByBath}`);
}

// ----------------------------------------------------------------
// 6. 同一視しない（K3）: 相互作用がある系では全ステップの
//    KE 変化と浴交換量は一致しない（対の力も仕事をするため）
// ----------------------------------------------------------------
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  const provider = (s) => md.computeForcesBrute(s, lj);
  const sys = seededSystem(4, 0.5, 1.5);
  const bath = th.createNoseHooverThermostat({
    targetTemperature: 1.0,
    couplingMass: th.noseHooverCouplingMass(3 * sys.n, 1.0, 0.4),
  });
  const keStart = md.kineticEnergy(sys);
  for (let i = 0; i < 300; i++) {
    th.stepVelocityVerletWithThermostat(sys, 0.004, provider, bath);
  }
  const dKe = md.kineticEnergy(sys) - keStart;
  check('with pair forces, total KE change and bath exchange differ materially',
    Math.abs(dKe - bath.totalWorkByBath) > 0.05,
    `dKE=${dKe} W=${bath.totalWorkByBath}`);
}

// ----------------------------------------------------------------
// 7. NVT の成立（K3）: 高温からも低温からも目標温度へ入り、
//    後半の平均が目標の近傍に留まる
// ----------------------------------------------------------------
function runNvt(tInit, tTarget, steps = 6000) {
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  const provider = (s) => md.computeForcesBrute(s, lj);
  const sys = seededSystem(4, 0.5, tInit);
  const bath = th.createNoseHooverThermostat({
    targetTemperature: tTarget,
    couplingMass: th.noseHooverCouplingMass(3 * sys.n, tTarget, 0.4),
  });
  const samples = [];
  let tailSum = 0;
  let tailCount = 0;
  for (let i = 0; i < steps; i++) {
    th.stepVelocityVerletWithThermostat(sys, 0.004, provider, bath);
    if (i >= steps / 2) {
      const t = md.temperatureOf(sys);
      tailSum += t;
      tailCount += 1;
      if (i % 50 === 0) samples.push(t);
    }
  }
  return { sys, bath, tailAvg: tailSum / tailCount, samples };
}
{
  const cool = runNvt(2.0, 1.0);
  check('cooling run: second-half mean temperature at the target',
    near(cool.tailAvg, 1.0, 0.08), `avg=${cool.tailAvg}`);
  check('cooling run: second-half samples stay in a band around the target',
    cool.samples.every((t) => t > 0.55 && t < 1.6),
    `min=${Math.min(...cool.samples)} max=${Math.max(...cool.samples)}`);
  const heat = runNvt(0.3, 1.0);
  check('heating run: second-half mean temperature at the target',
    near(heat.tailAvg, 1.0, 0.08), `avg=${heat.tailAvg}`);
  check('heating run: second-half samples stay in a band around the target',
    heat.samples.every((t) => t > 0.55 && t < 1.6),
    `min=${Math.min(...heat.samples)} max=${Math.max(...heat.samples)}`);
  check('bath exchanged a macroscopic amount of energy in the cooling run',
    cool.bath.totalWorkByBath < -5, `${cool.bath.totalWorkByBath}`);
  // 決定論: 同じ初期状態からは同じ軌道が再現する
  const again = runNvt(2.0, 1.0);
  check('thermostat run is deterministic (bit-identical rerun)',
    cool.sys.pos.every((v, i) => v === again.sys.pos[i])
      && cool.bath.zeta === again.bath.zeta
      && cool.bath.totalWorkByBath === again.bath.totalWorkByBath);
}

// ----------------------------------------------------------------
// 8. 作用帰属の隔離比較（確定 §3）: 同一の初期状態から浴の
//    適用有無だけを変えた対。浴の作用がゼロの間は軌道が
//    一致し、作用が始まると乖離し、温度は浴つきだけが目標へ
//    制御される
// ----------------------------------------------------------------
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  const provider = (s) => md.computeForcesBrute(s, lj);
  const a = seededSystem(4, 0.5, 2.0);
  const b = seededSystem(4, 0.5, 2.0);
  const bathOff = th.createNoseHooverThermostat({
    targetTemperature: 1.0, couplingMass: 30, enabled: false,
  });
  const bathOn = th.createNoseHooverThermostat({
    targetTemperature: 1.0,
    couplingMass: th.noseHooverCouplingMass(3 * b.n, 1.0, 0.4),
    initialZeta: 0,
  });
  // 第1ステップ: ζ=0 のため浴の作用はゼロ → 軌道は一致する
  const first = th.stepVelocityVerletWithThermostat(b, 0.004, provider, bathOn);
  th.stepVelocityVerletWithThermostat(a, 0.004, provider, bathOff);
  check('first step: zero-action bath leaves the trajectory identical',
    a.pos.every((v, i) => v === b.pos[i]) && a.vel.every((v, i) => v === b.vel[i]));
  check('first step: recorded work is exactly zero while zeta is zero',
    first.step.workByBath === 0 && first.step.acted === true);
  check('zeta leaves zero after the first step (the bath starts acting)',
    bathOn.zeta !== 0, `${bathOn.zeta}`);
  let sumA = 0;
  let sumB = 0;
  const steps = 1200;
  for (let i = 1; i < steps; i++) {
    th.stepVelocityVerletWithThermostat(a, 0.004, provider, bathOff);
    th.stepVelocityVerletWithThermostat(b, 0.004, provider, bathOn);
    if (i >= steps / 2) {
      sumA += md.temperatureOf(a);
      sumB += md.temperatureOf(b);
    }
  }
  const avgA = sumA / (steps / 2);
  const avgB = sumB / (steps / 2);
  let maxDiff = 0;
  for (let i = 0; i < a.n * 3; i++) maxDiff = Math.max(maxDiff, Math.abs(a.pos[i] - b.pos[i]));
  check('the pair diverges once the bath acts', maxDiff > 1e-3, `maxDiff=${maxDiff}`);
  check('only the bath run is temperature-controlled toward the target',
    Math.abs(avgB - 1.0) < Math.abs(avgA - 1.0) - 0.2 && avgB > 0.75 && avgB < 1.3,
    `avgOff=${avgA} avgOn=${avgB}`);
  check('the bath run records a nonzero exchange; the off run records nothing',
    bathOn.totalWorkByBath !== 0 && bathOff.totalWorkByBath === 0 && bathOff.stepsActed === 0);
}

// ----------------------------------------------------------------
// 9. K6 の衛生: 相互 import の不在、Langevin 機構の不在、
//    config キー登録の不在
// ----------------------------------------------------------------
{
  const srcTh = readFileSync(join(ROOT, 'lib/mdThermostat.ts'), 'utf8');
  const srcMd = readFileSync(join(ROOT, 'lib/mdSolver.ts'), 'utf8');
  const srcBr = readFileSync(join(ROOT, 'lib/brownianMotion.ts'), 'utf8');
  const importsOf = (src) => [...src.matchAll(/import[\s\S]*?from\s+'([^']+)'/g)].map((m) => m[1]);
  check('mdThermostat imports mdSolver only',
    JSON.stringify(importsOf(srcTh)) === JSON.stringify(['./mdSolver.ts']),
    importsOf(srcTh).join(','));
  check('mdSolver does not import mdThermostat or brownianMotion',
    !importsOf(srcMd).some((p) => p.includes('mdThermostat') || p.includes('brownianMotion')),
    importsOf(srcMd).join(','));
  check('brownianMotion does not import mdSolver or mdThermostat',
    !importsOf(srcBr).some((p) => p.includes('mdSolver') || p.includes('mdThermostat')),
    importsOf(srcBr).join(','));
  check('mdThermostat has no stochastic machinery (no RNG, no sampler)',
    !srcTh.includes('Math.random') && !srcTh.includes('normalSampler')
      && !srcTh.includes('createRandomState'));
  check('mdThermostat registers no config key and touches no app state',
    !srcTh.includes('appState') && !srcTh.includes('registerKey'));
  check('stage-1 module is untouched by this stage (no thermostat implementation inside)',
    !srcMd.includes('createNoseHooverThermostat'));
}

console.log(`md-solver-u62-stage2-505: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
