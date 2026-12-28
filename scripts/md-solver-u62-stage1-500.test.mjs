#!/usr/bin/env node
// md-solver-u62-stage1-500.test.mjs — #500
// U6-2 第1段（MD 本体）の専用テスト。
//
// 目的: 確定 determination-u62-md-solver-20261224.md の第1段の
// 完了条件を固定する。
// - K1: LJ が必須の参照事例として扱われ、近傍リスト経由の力・
//   エネルギー・ビリアルが総当たり参照と完全一致する（旧試作
//   B1-S14 の検証の形）。ポテンシャル非依存の構造（LJ 以外の
//   対ポテンシャルでも同じ機械が総当たりと一致する）
// - K2（本体側）: 状態更新は速度 Verlet で、熱浴の作用は外力の
//   受け口として MD 側が反映する。熱浴そのものは実装しない
// - K4: 単位契約は lib/physicalUnits.ts を唯一とし、物理量から
//   の換算はその経路だけを通る（別の単位層を作らない）
// - 帰着: sigma = epsilon = 1・質量1 で試作 mdLennardJones.ts の
//   換算形と一致する
//
// Run: node scripts/md-solver-u62-stage1-500.test.mjs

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
const pu = await load('lib/physicalUnits.ts');

// ----------------------------------------------------------------
// 1. LJ の解析値と試作換算形への帰着（sigma = epsilon = 1）
// ----------------------------------------------------------------
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  // 試作の換算形（mdLennardJones.ts の式を独立に再記したもの）
  const protoForce = (r2) => { const i2 = 1 / r2; const s6 = i2 * i2 * i2; return 24 * (2 * s6 * s6 - s6) * i2; };
  const protoEnergy = (r2) => { const i2 = 1 / r2; const s6 = i2 * i2 * i2; return 4 * (s6 * s6 - s6); };
  for (const r2 of [0.8, 1.0, 1.21, 2.0, 4.0, 6.25]) {
    check(`LJ force factor reduces to prototype at r2=${r2}`, md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 }).forceFactor(r2) === protoForce(r2));
    check(`LJ pair energy reduces to prototype at r2=${r2}`, lj.pairEnergy(r2) === protoEnergy(r2));
  }
  // 力が 0 になる距離 r = 2^(1/6) sigma でエネルギーは -epsilon
  const r2min = Math.pow(2, 1 / 3);
  check('LJ force factor is zero at the minimum', near(lj.forceFactor(r2min), 0, 1e-12), `${lj.forceFactor(r2min)}`);
  check('LJ pair energy at the minimum is -epsilon', near(lj.pairEnergy(r2min), -1, 1e-12), `${lj.pairEnergy(r2min)}`);
  // シフト形: cutoff での対エネルギーは shiftEnergy と一致する
  check('LJ shiftEnergy equals pairEnergy(cutoff^2)', lj.shiftEnergy === lj.pairEnergy(2.5 * 2.5));
  // sigma/epsilon の一般形: 最小点は 2^(1/6) sigma、深さは epsilon
  const lj2 = md.makeLennardJonesPotential({ sigma: 0.9, epsilon: 2.3, cutoff: 3.0 });
  const r2min2 = Math.pow(2, 1 / 3) * 0.81;
  check('LJ general sigma/epsilon minimum energy', near(lj2.pairEnergy(r2min2), -2.3, 1e-10), `${lj2.pairEnergy(r2min2)}`);
  check('LJ general sigma/epsilon zero force at minimum', near(lj2.forceFactor(r2min2), 0, 1e-9), `${lj2.forceFactor(r2min2)}`);
  // 長距離補正は sigma=epsilon=1 で試作形に帰着する
  const lrc = md.ljLongRangeCorrection(0.8, { sigma: 1, epsilon: 1, cutoff: 2.5 });
  const rc3 = 2.5 ** 3; const src3 = 1 / rc3; const src9 = src3 ** 3;
  check('LRC energy reduces to prototype', near(lrc.uLrc, (8 / 3) * Math.PI * 0.8 * ((1 / 3) * src9 - src3), 1e-15));
  check('LRC pressure reduces to prototype', near(lrc.pLrc, (16 / 3) * Math.PI * 0.64 * ((2 / 3) * src9 - src3), 1e-15));
  // 不正なパラメータは理由つきでなく例外で拒否する（生成時の検証）
  let threw = 0;
  for (const bad of [{ sigma: 0, epsilon: 1, cutoff: 2.5 }, { sigma: 1, epsilon: -1, cutoff: 2.5 }, { sigma: 1, epsilon: 1, cutoff: 0 }]) {
    try { md.makeLennardJonesPotential(bad); } catch { threw++; }
  }
  check('LJ factory rejects non-positive sigma/epsilon/cutoff', threw === 3, `${threw}`);
}

// ----------------------------------------------------------------
// 2. K1: 近傍リスト経由が総当たり参照と完全一致する（B1-S14 の形）
// ----------------------------------------------------------------
function jitteredSystem() {
  // 決定論的な擬似乱数（LCG）で格子を揺らした系
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const sys = md.makeLatticeSystem(5, 0.8); // n=125, L≈5.39 (rc=2.5 <= L/2)
  for (let i = 0; i < sys.pos.length; i++) sys.pos[i] += (rnd() - 0.5) * 0.1;
  return sys;
}
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  const sys = jitteredSystem();
  const brute = md.computeForcesBrute(sys, lj);
  const list = md.buildNeighborList(sys, lj, 0.3);
  const viaList = md.computeForcesList(sys, lj, list);
  let exact = list.pairs.length > 0;
  for (let i = 0; i < brute.force.length; i++) if (brute.force[i] !== viaList.force[i]) exact = false;
  check('neighbour-list forces are bitwise identical to brute force', exact);
  check('neighbour-list potential energy identical to brute force', brute.potentialEnergy === viaList.potentialEnergy,
    `${brute.potentialEnergy} vs ${viaList.potentialEnergy}`);
  check('neighbour-list virial identical to brute force', brute.virial === viaList.virial);
  // リストは cutoff 内の全ペアを含む（総当たりで数え直す）
  let interacting = 0;
  for (let i = 0; i < sys.n; i++) for (let j = i + 1; j < sys.n; j++) {
    let r2 = 0;
    for (let k = 0; k < 3; k++) {
      let d = sys.pos[i * 3 + k] - sys.pos[j * 3 + k];
      d -= sys.L * Math.round(d / sys.L);
      r2 += d * d;
    }
    if (r2 < 2.5 * 2.5) interacting++;
  }
  check('neighbour list covers every interacting pair', list.pairs.length >= interacting, `${list.pairs.length} >= ${interacting}`);
  // 失効判定: 動かなければ新鮮、skin/2 超の移動で失効
  check('fresh list is not stale', md.neighborListStale(sys, list) === false);
  const moved = { ...sys, pos: Float64Array.from(sys.pos) };
  moved.pos[0] += 0.05; // < skin/2 = 0.15
  check('displacement below skin/2 keeps the list fresh', md.neighborListStale(moved, list) === false);
  moved.pos[0] += 0.2; // total 0.25 > 0.15
  check('displacement above skin/2 makes the list stale', md.neighborListStale(moved, list) === true);
  // プロバイダ: 再構築の数えと、陳腐化後の再構築
  const provider = md.makeNeighborListForceProvider(lj, 0.3);
  const p1 = provider(sys);
  check('provider matches brute force', p1.potentialEnergy === brute.potentialEnergy);
  check('provider built the list once', provider.rebuilds === 1, `${provider.rebuilds}`);
  provider(sys);
  check('provider reuses a fresh list', provider.rebuilds === 1, `${provider.rebuilds}`);
  provider(moved);
  check('provider rebuilds a stale list', provider.rebuilds === 2, `${provider.rebuilds}`);
  // cutoff が箱の半分を超える系は最小イメージ規約のため拒否する
  let threw = false;
  try { md.computeForcesBrute(md.makeLatticeSystem(2, 0.2), lj); } catch { threw = true; }
  check('cutoff beyond L/2 is refused', threw);
}

// ----------------------------------------------------------------
// 3. ポテンシャル非依存: LJ 以外の対ポテンシャルでも同じ機械が一致する
// ----------------------------------------------------------------
{
  // 調和型の対ポテンシャル（k=3, 平衡距離 1.1）: F = -k(r - r0) * (d/r)
  // 力係数 f(r2) = -k (1 - r0 / sqrt(r2))、エネルギーは 0.5 k (r - r0)^2
  const harm = {
    name: 'harmonic-test', cutoff: 1.6, shiftEnergy: 0.5 * 3 * (1.6 - 1.1) ** 2,
    forceFactor(r2) { return -3 * (1 - 1.1 / Math.sqrt(r2)); },
    pairEnergy(r2) { return 0.5 * 3 * (Math.sqrt(r2) - 1.1) ** 2; },
  };
  const sys = jitteredSystem();
  const brute = md.computeForcesBrute(sys, harm);
  const viaList = md.computeForcesList(sys, harm, md.buildNeighborList(sys, harm, 0.2));
  let exact = true;
  for (let i = 0; i < brute.force.length; i++) if (brute.force[i] !== viaList.force[i]) exact = false;
  check('custom potential: list forces identical to brute force', exact);
  check('custom potential: list energy identical to brute force', brute.potentialEnergy === viaList.potentialEnergy);
  // 2粒子解析: 距離 1.3 の対は力係数どおりに引く
  const two = md.createMdSystem({ positions: [1, 1, 1, 2.3, 1, 1], L: 6 });
  const f2 = md.computeForcesBrute(two, harm, false);
  const expect = harm.forceFactor(1.3 * 1.3) * (1 - 2.3); // F_i = f(r2) * (x_i - x_j), x_i - x_j = -1.3
  check('custom potential: two-particle force matches the analytic factor', near(f2.force[0], expect, 1e-12), `${f2.force[0]} vs ${expect}`);
  check('custom potential: two-particle energy matches', near(f2.potentialEnergy, 0.5 * 3 * 0.2 ** 2, 1e-12));
}

// ----------------------------------------------------------------
// 4. K2（本体側）: 速度 Verlet の状態更新と外力の受け口
// ----------------------------------------------------------------
{
  const lj = md.makeLennardJonesPotential({ sigma: 1, epsilon: 1, cutoff: 2.5 });
  // 決定論的な初期速度（LCG、重心運動量を除き、目標温度へスケール）
  const sys = md.makeLatticeSystem(5, 0.8);
  let seed = 987654321;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < sys.vel.length; i++) sys.vel[i] = rnd() - 0.5;
  const p0 = md.totalMomentum(sys);
  for (let k = 0; k < 3; k++) {
    const drift = p0[k] / sys.n;
    for (let i = 0; i < sys.n; i++) sys.vel[i * 3 + k] -= drift; // 質量1のため速度から引く
  }
  const tNow = md.temperatureOf(sys);
  const scale = Math.sqrt(1.0 / tNow);
  for (let i = 0; i < sys.vel.length; i++) sys.vel[i] *= scale;
  check('initial temperature is the target 1.0', near(md.temperatureOf(sys), 1.0, 1e-12), `${md.temperatureOf(sys)}`);

  const provider = md.makeNeighborListForceProvider(lj, 0.3);
  const e0 = md.kineticEnergy(sys) + provider(sys).potentialEnergy;
  const mom0 = md.totalMomentum(sys);
  const dt = 0.004;
  for (let s = 0; s < 2000; s++) md.stepVelocityVerlet(sys, dt, provider);
  const e1 = md.kineticEnergy(sys) + provider(sys).potentialEnergy;
  const drift = Math.abs(e1 - e0) / Math.abs(e0);
  check('NVE total-energy drift over 2000 steps is under 5e-3 (B1-S14 shape)', drift < 5e-3, `drift=${drift}`);
  const mom1 = md.totalMomentum(sys);
  check('total momentum is conserved without external force',
    near(mom1[0], mom0[0], 1e-9) && near(mom1[1], mom0[1], 1e-9) && near(mom1[2], mom0[2], 1e-9),
    `${mom1} vs ${mom0}`);
  check('positions stay inside the periodic box', sys.pos.every((v) => v >= 0 && v < sys.L));

  // 外力の受け口（K2 本体側）: 力ゼロのポテンシャル＋一定外力では
  // 運動量が外力の合計×時間だけ増える
  const zeroPot = { name: 'zero', cutoff: 1.0, shiftEnergy: 0, forceFactor: () => 0, pairEnergy: () => 0 };
  const free = md.createMdSystem({ positions: [1, 1, 1, 3, 1, 1], masses: [2, 1], L: 6 });
  const ext = new Float64Array([0.6, 0, 0, 0.6, 0, 0]); // 各粒子へ +0.6 の力
  const zeroProvider = (s) => md.computeForcesBrute(s, zeroPot);
  for (let s = 0; s < 100; s++) md.stepVelocityVerlet(free, 0.01, zeroProvider, ext);
  const momF = md.totalMomentum(free);
  check('external force is reflected by the MD side (momentum = F_total * t)',
    near(momF[0], 1.2 * 1.0, 1e-9), `${momF[0]}`);
  // 質量の反映: 同じ力でも加速度は質量に反比例する（速度の増分比 1:2）
  check('acceleration follows 1/mass under the same force',
    near(free.vel[0], 0.3, 1e-9) && near(free.vel[3], 0.6, 1e-9), `${free.vel[0]}/${free.vel[3]}`);
  // 外力の長さが合わない場合は拒否する
  let threw = false;
  try { md.stepVelocityVerlet(free, 0.01, zeroProvider, new Float64Array(3)); } catch { threw = true; }
  check('external force of the wrong length is refused', threw);
}

// ----------------------------------------------------------------
// 5. K4: 単位契約は physicalUnits を唯一とする
// ----------------------------------------------------------------
{
  const table = md.MD_QUANTITY_DIMENSIONS;
  const byName = new Map(table.map((r) => [r.quantity, pu.formatDimension(r.dimension)]));
  check('dimension of position is L', byName.get('position') === 'L', byName.get('position'));
  check('dimension of velocity is L T^-1', byName.get('velocity') === 'L T^-1', byName.get('velocity'));
  check('dimension of force is M L T^-2', byName.get('force') === 'M L T^-2', byName.get('force'));
  check('dimension of energy is M L^2 T^-2', byName.get('energy') === 'M L^2 T^-2', byName.get('energy'));
  check('dimension of ljEpsilon is the energy dimension', byName.get('ljEpsilon') === byName.get('energy'));
  check('dimension of ljSigma is the length dimension', byName.get('ljSigma') === byName.get('position'));

  // 場面スケール: 長さ 1 = 0.34 nm、質量 1 = 40 g/mol 相当の1粒子質量
  // (kg)、時間 1 = 1 ps と宣言し、物理パラメータを場面単位へ換算する
  const scaleRes = pu.declareSceneScale({ lengthM: 0.34e-9, timeS: 1e-12, massKg: 40 * 1.66053906660e-27 });
  check('scene scale declaration succeeds', scaleRes.ok);
  // epsilon は J/粒子で与える: 0.9961 kJ/mol = 1.654e-21 J/粒子
  const conv2 = md.ljParametersFromPhysical(
    { sigma: { value: 0.34, unit: 'nm' }, epsilon: { value: 1.654e-21, unit: 'J' }, mass: { value: 40 * 1.66053906660e-27, unit: 'kg' } },
    scaleRes.scale,
  );
  check('physical LJ conversion succeeds', conv2.ok, conv2.ok ? '' : conv2.reason);
  if (conv2.ok) {
    check('sigma converts to 1 scene length unit', near(conv2.sigma, 1, 1e-9), `${conv2.sigma}`);
    check('mass converts to 1 scene mass unit', near(conv2.mass, 1, 1e-9), `${conv2.mass}`);
    // epsilon の場面値 = J / (massKg * lengthM^2 / timeS^2)
    const eScene = 1.654e-21 / ((40 * 1.66053906660e-27) * (0.34e-9) ** 2 / (1e-12) ** 2);
    check('epsilon converts through the scene energy scale', near(conv2.epsilon, eScene, eScene * 1e-9), `${conv2.epsilon} vs ${eScene}`);
  }
  // 次元の不一致は physicalUnits の理由つきで拒否される
  const bad = md.ljParametersFromPhysical(
    { sigma: { value: 1, unit: 'J' }, epsilon: { value: 1, unit: 'J' }, mass: { value: 1, unit: 'kg' } },
    scaleRes.scale,
  );
  check('a length stated in joules is refused with a reason', bad.ok === false && /dimension mismatch/.test(bad.reason), bad.ok ? '' : bad.reason);
  const badUnit = md.ljParametersFromPhysical(
    { sigma: { value: 1, unit: 'furlong' }, epsilon: { value: 1, unit: 'J' }, mass: { value: 1, unit: 'kg' } },
    scaleRes.scale,
  );
  check('an unknown unit is refused with a reason', badUnit.ok === false && /unknown unit/.test(badUnit.reason));
}

// ----------------------------------------------------------------
// 6. モジュールの衛生: 別の単位層・U6-3・#321 を取り込まない
// ----------------------------------------------------------------
{
  const src = readFileSync(join(ROOT, 'lib/mdSolver.ts'), 'utf8');
  check('mdSolver imports physicalUnits (the sole unit contract)', /from '\.\/physicalUnits\.ts'/.test(src));
  check('mdSolver does not import the prototype unitLayer', !/from '.*unitLayer/.test(src));
  check('mdSolver does not import differentiableLJ (U6-3 territory)', !/from '.*differentiableLJ/.test(src));
  check('mdSolver does not import brownianMotion (#321 territory)', !/from '.*brownianMotion/.test(src));
  check('mdSolver registers no config key', !/registerConfig|appStateConfig|keyRegistry/.test(src));
  check('mdSolver implements no thermostat (stage 2 territory)', !/makeNoseHoover|NoseHoover|velocityScale\s*\(/.test(src));
}

console.log(`md-solver-u62-stage1-500: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
