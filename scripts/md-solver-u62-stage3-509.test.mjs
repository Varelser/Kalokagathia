#!/usr/bin/env node
// md-solver-u62-stage3-509.test.mjs — #509
// U6-2 第3段（C5 順方向側 K5）の専用テスト。
//
// 目的: 確定 determination-u62-md-solver-20261224.md §1・§2 K5 と
// brief-u62-md-solver-20261224.md の第3段（接点契約）を固定する。
// - 接点契約の仕様はデータのみで宣言され、不正な仕様は理由つきで
//   拒否される（クロージャはデータ境界を越えない）
// - 順方向の実行は第1段・第2段のドライバの合成そのもので、記録は
//   手駆動とビット単位で一致する（力学の再実装でないことの固定）
// - 記録は勾配側が必要とする量（各ステップ境界の位置・速度・力・
//   エネルギー・ビリアル、各ステップの浴の作用と ζ の前後値）を
//   契約どおりに保持し、契約記述子と実物が一致する
// - 読み手（検証・再生照合）は契約どおりに記録を読め、改変された
//   記録・他人の記録を最初の不一致を名指して拒否する
// - 直列化の往復（plain データ化と JSON 往復）を経ても再生照合が
//   ビット単位で通る（置き場が製品側でもベイク側でも成り立つ形）
//
// Run: node scripts/md-solver-u62-stage3-509.test.mjs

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

const fc = await load('lib/mdForwardContract.ts');
const md = await load('lib/mdSolver.ts');
const th = await load('lib/mdThermostat.ts');

// 共通の仕様: 27 粒子の格子、決定的な初期速度（重心運動量ゼロ）。
function baseSpec(extra = {}) {
  const lat = md.makeLatticeSystem(3, 0.3);
  const vel = new Float64Array(lat.n * 3);
  for (let i = 0; i < lat.n; i++) {
    vel[i * 3] = 0.6 * Math.sin(i * 1.7);
    vel[i * 3 + 1] = 0.6 * Math.cos(i * 2.3 + 1);
    vel[i * 3 + 2] = 0.6 * Math.sin(i * 0.9 + 2);
  }
  // 質量重みつき平均速度を引いて全運動量をゼロにする
  let mv = [0, 0, 0];
  let mTot = 0;
  for (let i = 0; i < lat.n; i++) {
    mTot += lat.mass[i];
    for (let k = 0; k < 3; k++) mv[k] += lat.mass[i] * vel[i * 3 + k];
  }
  for (let i = 0; i < lat.n; i++) {
    for (let k = 0; k < 3; k++) vel[i * 3 + k] -= mv[k] / mTot;
  }
  return {
    L: lat.L,
    masses: Float64Array.from(lat.mass),
    initialPositions: Float64Array.from(lat.pos),
    initialVelocities: vel,
    potential: { kind: 'lennard-jones', sigma: 1, epsilon: 1, cutoff: 2.0 },
    dt: 0.004,
    steps: 60,
    ...extra,
  };
}

function seqEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// 2つの記録のビット単位の突き合わせ。最初の不一致を文字列で返す。
function recordMismatch(a, b) {
  if (a.frames.length !== b.frames.length) return `frames length ${a.frames.length} vs ${b.frames.length}`;
  for (let k = 0; k < a.frames.length; k++) {
    const fa = a.frames[k];
    const fb = b.frames[k];
    for (const key of ['pos', 'vel', 'force']) {
      if (!seqEqual(fa[key], fb[key])) return `frames[${k}].${key} differs`;
    }
    for (const key of ['potentialEnergy', 'virial', 'kineticEnergy', 'temperature', 'totalEnergy', 'pressure']) {
      if (fa[key] !== fb[key]) return `frames[${k}].${key} differs`;
    }
    if (!seqEqual(fa.momentum, fb.momentum)) return `frames[${k}].momentum differs`;
  }
  if (a.stepRecords.length !== b.stepRecords.length) return 'stepRecords length differs';
  for (let k = 0; k < a.stepRecords.length; k++) {
    const sa = a.stepRecords[k];
    const sb = b.stepRecords[k];
    if (sa.acted !== sb.acted || sa.workByBath !== sb.workByBath
      || sa.zetaBefore !== sb.zetaBefore || sa.zetaAfter !== sb.zetaAfter) {
      return `stepRecords[${k}] differs`;
    }
  }
  if (a.neighborListRebuilds !== b.neighborListRebuilds) return 'neighborListRebuilds differs';
  const ea = a.finalExchange;
  const eb = b.finalExchange;
  if ((ea === null) !== (eb === null)) return 'finalExchange presence differs';
  if (ea && eb && (ea.stepsActed !== eb.stepsActed
    || ea.totalWorkByBath !== eb.totalWorkByBath
    || ea.lastStepWork !== eb.lastStepWork)) return 'finalExchange differs';
  return null;
}

// ----------------------------------------------------------------
// 1. 契約記述子と実物の一致
// ----------------------------------------------------------------
{
  check('contract name is md-forward', fc.MD_FORWARD_CONTRACT.name === 'md-forward');
  check('contract version is 1', fc.MD_FORWARD_CONTRACT.version === 1);
  const rec = fc.runMdForward(baseSpec());
  const frameKeys = Object.keys(rec.frames[0]).sort();
  check('frame quantities in the descriptor match the produced frames',
    JSON.stringify(frameKeys) === JSON.stringify([...fc.MD_FORWARD_CONTRACT.frameQuantities].sort()),
    frameKeys.join(','));
  const stepKeys = Object.keys(rec.stepRecords[0]).sort();
  check('step quantities in the descriptor match the produced step records',
    JSON.stringify(stepKeys) === JSON.stringify([...fc.MD_FORWARD_CONTRACT.stepQuantities].sort()),
    stepKeys.join(','));
  check('update order is published with 6 entries', fc.MD_FORWARD_CONTRACT.updateOrder.length === 6);
  check('record carries the contract name and version',
    rec.contract.name === 'md-forward' && rec.contract.version === 1);
}

// ----------------------------------------------------------------
// 2. 仕様の検証: 不正な仕様は拒否される
// ----------------------------------------------------------------
{
  const bad = (mutate) => {
    const spec = baseSpec();
    mutate(spec);
    try { fc.checkMdForwardSpec(spec); return false; } catch { return true; }
  };
  check('spec with L = 0 is refused', bad((s) => { s.L = 0; }));
  check('spec with empty masses is refused', bad((s) => { s.masses = new Float64Array(0); }));
  check('spec with a non-positive mass is refused', bad((s) => { s.masses[3] = -1; }));
  check('spec with positions of the wrong length is refused',
    bad((s) => { s.initialPositions = new Float64Array(10); }));
  check('spec with a non-finite velocity is refused',
    bad((s) => { s.initialVelocities[5] = Number.NaN; }));
  check('spec naming an undeclared potential kind is refused',
    bad((s) => { s.potential = { kind: 'harmonic', cutoff: 2.0 }; }));
  check('spec with cutoff beyond L/2 is refused',
    bad((s) => { s.potential = { kind: 'lennard-jones', sigma: 1, epsilon: 1, cutoff: 99 }; }));
  check('spec with dt = 0 is refused', bad((s) => { s.dt = 0; }));
  check('spec with negative steps is refused', bad((s) => { s.steps = -1; }));
  check('spec with fractional steps is refused', bad((s) => { s.steps = 2.5; }));
  check('spec with skin = 0 is refused', bad((s) => { s.skin = 0; }));
  check('spec naming an undeclared thermostat kind is refused',
    bad((s) => {
      s.thermostat = { kind: 'langevin', targetTemperature: 1, couplingMass: 1, enabled: true, initialZeta: 0 };
    }));
  check('spec with a non-finite initial zeta is refused',
    bad((s) => {
      s.thermostat = { kind: 'nose-hoover', targetTemperature: 1, couplingMass: 1, enabled: true, initialZeta: Infinity };
    }));
  let okThrew = false;
  try { fc.checkMdForwardSpec(baseSpec()); } catch { okThrew = true; }
  check('the well-formed spec passes validation', !okThrew);
}

// ----------------------------------------------------------------
// 3. 熱浴なしの順方向実行（NVE）: 記録の形と手駆動との一致
// ----------------------------------------------------------------
const nveSpec = baseSpec();
const nve = fc.runMdForward(nveSpec);
{
  check('NVE record holds steps + 1 frames', nve.frames.length === nveSpec.steps + 1);
  check('NVE record holds one step record per step', nve.stepRecords.length === nveSpec.steps);
  check('NVE step records show no bath action',
    nve.stepRecords.every((s) => s.acted === false && s.workByBath === 0 && s.zetaBefore === 0 && s.zetaAfter === 0));
  check('NVE final exchange is null', nve.finalExchange === null);
  check('frame 0 positions are the spec initial positions', seqEqual(nve.frames[0].pos, nveSpec.initialPositions));
  check('frame 0 velocities are the spec initial velocities', seqEqual(nve.frames[0].vel, nveSpec.initialVelocities));

  // フレーム0の力・エネルギーは総当たり参照とビット単位で一致する
  const sys0 = md.createMdSystem({
    positions: nveSpec.initialPositions, velocities: nveSpec.initialVelocities,
    masses: nveSpec.masses, L: nveSpec.L,
  });
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.0 });
  const brute0 = md.computeForcesBrute(sys0, lj);
  check('frame 0 forces are bitwise identical to the brute-force reference',
    seqEqual(nve.frames[0].force, brute0.force));
  check('frame 0 potential energy matches the brute-force reference',
    nve.frames[0].potentialEnergy === brute0.potentialEnergy);
  check('frame 0 virial matches the brute-force reference', nve.frames[0].virial === brute0.virial);
  check('frame 0 total energy is KE + PE',
    nve.frames[0].totalEnergy === nve.frames[0].kineticEnergy + nve.frames[0].potentialEnergy);

  // 最終フレームは第1段ドライバの手駆動とビット単位で一致する
  const sysM = md.createMdSystem({
    positions: nveSpec.initialPositions, velocities: nveSpec.initialVelocities,
    masses: nveSpec.masses, L: nveSpec.L,
  });
  const providerM = md.makeNeighborListForceProvider(lj, 0.3, true);
  for (let k = 0; k < nveSpec.steps; k++) md.stepVelocityVerlet(sysM, nveSpec.dt, providerM);
  const last = nve.frames[nve.frames.length - 1];
  check('final frame positions match a manual stage-1 drive bitwise', seqEqual(last.pos, sysM.pos));
  check('final frame velocities match a manual stage-1 drive bitwise', seqEqual(last.vel, sysM.vel));
  check('recorded neighbour-list rebuilds match the manual drive', nve.neighborListRebuilds === providerM.rebuilds);

  // 外力が無いので全運動量は保存し、全エネルギーのドリフトは有界
  const p0 = nve.frames[0].momentum;
  const pN = last.momentum;
  check('total momentum is conserved without an external force',
    near(pN[0] - p0[0], 0, 1e-9) && near(pN[1] - p0[1], 0, 1e-9) && near(pN[2] - p0[2], 0, 1e-9),
    `${pN}`);
  check('NVE total-energy drift stays bounded',
    Math.abs(last.totalEnergy - nve.frames[0].totalEnergy) < 5e-3,
    `${nve.frames[0].totalEnergy} -> ${last.totalEnergy}`);
}

// ----------------------------------------------------------------
// 4. 決定論: 同じ仕様はビット単位で同じ記録を返す。入力は壊さない
// ----------------------------------------------------------------
{
  const spec = baseSpec();
  const posBefore = Float64Array.from(spec.initialPositions);
  const velBefore = Float64Array.from(spec.initialVelocities);
  const r1 = fc.runMdForward(spec);
  const r2 = fc.runMdForward(spec);
  const mm = recordMismatch(r1, r2);
  check('two runs of the same spec are bitwise identical', mm === null, mm ?? '');
  check('the run does not mutate the spec positions', seqEqual(spec.initialPositions, posBefore));
  check('the run does not mutate the spec velocities', seqEqual(spec.initialVelocities, velBefore));
  check('the record echoes a copy of the spec, not the caller arrays',
    r1.spec.initialPositions !== spec.initialPositions && seqEqual(r1.spec.initialPositions, spec.initialPositions));
}

// ----------------------------------------------------------------
// 5. 熱浴つきの順方向実行: 作用の記録と第2段ドライバとの一致
// ----------------------------------------------------------------
// 熱浴の検証は第2段の専用テストで実績のある規模（64 粒子・6000
// ステップ）で行う。小さい系・短い実行では Nosé–Hoover の振動が
// 収まらず、温度の健全性を見られないため。
function bathBaseSpec(extra = {}) {
  const lat = md.makeLatticeSystem(4, 0.5);
  const vel = new Float64Array(lat.n * 3);
  for (let i = 0; i < lat.n; i++) {
    vel[i * 3] = 0.6 * Math.sin(i * 1.7);
    vel[i * 3 + 1] = 0.6 * Math.cos(i * 2.3 + 1);
    vel[i * 3 + 2] = 0.6 * Math.sin(i * 0.9 + 2);
  }
  let mv = [0, 0, 0];
  let mTot = 0;
  for (let i = 0; i < lat.n; i++) {
    mTot += lat.mass[i];
    for (let k = 0; k < 3; k++) mv[k] += lat.mass[i] * vel[i * 3 + k];
  }
  for (let i = 0; i < lat.n; i++) {
    for (let k = 0; k < 3; k++) vel[i * 3 + k] -= mv[k] / mTot;
  }
  return {
    L: lat.L,
    masses: Float64Array.from(lat.mass),
    initialPositions: Float64Array.from(lat.pos),
    initialVelocities: vel,
    potential: { kind: 'lennard-jones', sigma: 1, epsilon: 1, cutoff: 2.0 },
    dt: 0.004,
    steps: 6000,
    ...extra,
  };
}

const bathSpec = bathBaseSpec({
  thermostat: {
    kind: 'nose-hoover', targetTemperature: 1.0,
    couplingMass: th.noseHooverCouplingMass(192, 1.0, 0.4),
    enabled: true, initialZeta: 0,
  },
});
const bath = fc.runMdForward(bathSpec);
{
  check('bath record holds steps + 1 frames', bath.frames.length === bathSpec.steps + 1);
  check('every step record shows the bath acted',
    bath.stepRecords.every((s) => s.acted === true));
  check('zeta chains across step records',
    bath.stepRecords.every((s, k) => k === 0
      ? s.zetaBefore === 0
      : s.zetaBefore === bath.stepRecords[k - 1].zetaAfter));
  let workSum = 0;
  for (const s of bath.stepRecords) workSum += s.workByBath;
  check('the sum of the per-step bath work is the recorded total work',
    workSum === bath.finalExchange.totalWorkByBath, `${workSum} vs ${bath.finalExchange.totalWorkByBath}`);
  check('the final exchange counts every step', bath.finalExchange.stepsActed === bathSpec.steps);
  check('the final exchange last-step work is the last step record work',
    bath.finalExchange.lastStepWork === bath.stepRecords[bath.stepRecords.length - 1].workByBath);

  // 第2段ドライバの手駆動とビット単位で一致する
  const sysM = md.createMdSystem({
    positions: bathSpec.initialPositions, velocities: bathSpec.initialVelocities,
    masses: bathSpec.masses, L: bathSpec.L,
  });
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.0 });
  const providerM = md.makeNeighborListForceProvider(lj, 0.3, true);
  const bathM = th.createNoseHooverThermostat({
    targetTemperature: 1.0, couplingMass: bathSpec.thermostat.couplingMass, enabled: true, initialZeta: 0,
  });
  for (let k = 0; k < bathSpec.steps; k++) th.stepVelocityVerletWithThermostat(sysM, bathSpec.dt, providerM, bathM);
  const last = bath.frames[bath.frames.length - 1];
  check('bath final frame positions match a manual stage-2 drive bitwise', seqEqual(last.pos, sysM.pos));
  check('bath final frame velocities match a manual stage-2 drive bitwise', seqEqual(last.vel, sysM.vel));
  check('the last recorded zeta is the manual bath zeta',
    bath.stepRecords[bath.stepRecords.length - 1].zetaAfter === bathM.zeta);
  check('the final exchange matches the manual bath record',
    bath.finalExchange.totalWorkByBath === th.exchangeRecord(bathM).totalWorkByBath
    && bath.finalExchange.stepsActed === th.exchangeRecord(bathM).stepsActed);

  // 記録された温度列は目標温度へ収まる（NVT の成立そのものは
  // 第2段の専用テストが固定しており、ここでは記録の健全性を見る）
  const t0 = bath.frames[0].temperature;
  let tSum = 0;
  for (let k = Math.floor(bath.frames.length / 2); k < bath.frames.length; k++) tSum += bath.frames[k].temperature;
  const tMean = tSum / Math.ceil(bath.frames.length / 2);
  check('the recorded temperature settles at the bath target',
    t0 < 0.5 && near(tMean, 1.0, 0.1), `initial ${t0}, second-half mean ${tMean}`);

  // 浴 OFF の宣言: 作用は無く、軌道は熱浴なしの手駆動と一致する
  const offSpec = baseSpec({
    thermostat: {
      kind: 'nose-hoover', targetTemperature: 1.0, couplingMass: 10,
      enabled: false, initialZeta: 0.3,
    },
  });
  const off = fc.runMdForward(offSpec);
  check('a disabled bath records no action',
    off.stepRecords.every((s) => s.acted === false && s.workByBath === 0));
  check('a disabled bath keeps zeta at its initial value',
    off.stepRecords.every((s) => s.zetaBefore === 0.3 && s.zetaAfter === 0.3));
  check('a disabled bath records zero acted steps', off.finalExchange.stepsActed === 0);
  // 軌道（フレーム列）は熱浴なしの実行とビット単位で一致する。
  // ステップ記録の ζ 欄と交換記録の有無は宣言の違いとして残るのが
  // 契約の形なので、ここではフレームだけを突き合わせる。
  let framesSame = off.frames.length === nve.frames.length
    && off.neighborListRebuilds === nve.neighborListRebuilds;
  for (let k = 0; k < nve.frames.length && framesSame; k++) {
    const fa = off.frames[k];
    const fb = nve.frames[k];
    if (!seqEqual(fa.pos, fb.pos) || !seqEqual(fa.vel, fb.vel) || !seqEqual(fa.force, fb.force)
      || fa.potentialEnergy !== fb.potentialEnergy || fa.kineticEnergy !== fb.kineticEnergy) {
      framesSame = false;
    }
  }
  check('a disabled bath reproduces the no-bath trajectory bitwise', framesSame);
}

// ----------------------------------------------------------------
// 6. 読み手: 構造検証
// ----------------------------------------------------------------
{
  check('the NVE record validates', fc.validateMdForwardRecord(nve).ok === true);
  check('the bath record validates', fc.validateMdForwardRecord(bath).ok === true);
  const wrongVersion = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(nve));
  wrongVersion.contract = { name: 'md-forward', version: 2 };
  check('a record of another contract version is refused', fc.validateMdForwardRecord(wrongVersion).ok === false);
  const truncated = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(nve));
  truncated.frames = truncated.frames.slice(0, -1);
  check('a record with a missing frame is refused', fc.validateMdForwardRecord(truncated).ok === false);
  const strayExchange = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(nve));
  strayExchange.finalExchange = { stepsActed: 0, totalWorkByBath: 0, lastStepWork: 0 };
  check('an NVE record carrying an exchange record is refused',
    fc.validateMdForwardRecord(strayExchange).ok === false);
  const nanFrame = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(nve));
  nanFrame.frames[2].potentialEnergy = Number.NaN;
  check('a record with a non-finite observable is refused', fc.validateMdForwardRecord(nanFrame).ok === false);
}

// ----------------------------------------------------------------
// 7. 読み手: 再生照合（改変の検出）
// ----------------------------------------------------------------
{
  check('the NVE record replays bitwise', fc.replayMdForwardRecord(nve).ok === true);
  check('the bath record replays bitwise', fc.replayMdForwardRecord(bath).ok === true);
  const tamperedVel = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(bath));
  tamperedVel.frames[10].vel[7] += 1e-9;
  const rep1 = fc.replayMdForwardRecord(tamperedVel);
  check('a tampered velocity is detected by replay', rep1.ok === false);
  check('the replay mismatch names the tampered quantity',
    rep1.ok === false && rep1.mismatch.includes('frames[10].vel'), rep1.ok ? '' : rep1.mismatch);
  const tamperedWork = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(bath));
  tamperedWork.stepRecords[3].workByBath += 1e-9;
  check('a tampered step work is detected by replay', fc.replayMdForwardRecord(tamperedWork).ok === false);
  const tamperedSpec = fc.deserializeMdForwardRecord(fc.serializeMdForwardRecord(nve));
  tamperedSpec.spec.dt = 0.005;
  check('a record whose spec echo was rewritten is detected by replay',
    fc.replayMdForwardRecord(tamperedSpec).ok === false);
}

// ----------------------------------------------------------------
// 8. 直列化: plain 往復と JSON 往復を経ても再生照合が通る
// ----------------------------------------------------------------
{
  const specPlain = JSON.parse(JSON.stringify(fc.serializeMdForwardSpec(bathSpec)));
  const specBack = fc.deserializeMdForwardSpec(specPlain);
  const rerun = fc.runMdForward(specBack);
  const mm = recordMismatch(bath, rerun);
  check('a spec that crossed JSON reproduces the record bitwise', mm === null, mm ?? '');

  const recPlain = JSON.parse(JSON.stringify(fc.serializeMdForwardRecord(bath)));
  const recBack = fc.deserializeMdForwardRecord(recPlain);
  check('a record that crossed JSON validates', fc.validateMdForwardRecord(recBack).ok === true);
  check('a record that crossed JSON replays bitwise', fc.replayMdForwardRecord(recBack).ok === true);
  const mm2 = recordMismatch(bath, recBack);
  check('a record that crossed JSON is bitwise identical to the original', mm2 === null, mm2 ?? '');

  let threw = 0;
  try { fc.deserializeMdForwardSpec({ ...specPlain, masses: [] }); } catch { threw += 1; }
  try {
    const broken = JSON.parse(JSON.stringify(fc.serializeMdForwardRecord(nve)));
    broken.frames = broken.frames.slice(1);
    fc.deserializeMdForwardRecord(broken);
  } catch { threw += 1; }
  check('malformed plain data is refused on the way in', threw === 2, `${threw}`);
}

// ----------------------------------------------------------------
// 9. モジュールの衛生: 既存経路の再実装・U6-3・#321 を取り込まない
// ----------------------------------------------------------------
{
  const src = readFileSync(join(ROOT, 'lib/mdForwardContract.ts'), 'utf8');
  check('the contract imports mdSolver (stage 1)', /from '\.\/mdSolver\.ts'/.test(src));
  check('the contract imports mdThermostat (stage 2)', /from '\.\/mdThermostat\.ts'/.test(src));
  check('the contract does not import brownianMotion (#321 territory)', !/from '.*brownianMotion/.test(src));
  check('the contract does not import differentiableLJ (U6-3 territory)', !/from '.*differentiableLJ/.test(src));
  check('the contract does not import the prototype unitLayer', !/from '.*unitLayer/.test(src));
  check('the contract registers no config key', !/registerConfig|appStateConfig|keyRegistry/.test(src));
  check('the contract uses no randomness', !/Math\.random/.test(src));
  check('the contract implements no gradient machinery',
    !/computeGradient|backpropagat|reverseMode|adjointStep/.test(src));
}

console.log(`md-solver-u62-stage3-509: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
