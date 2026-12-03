// e04-s1a-orca-twin.test.mjs — E04-S1a ORCA 双子のシナリオテスト
// (2026-12-02、拡張実施)。判定線は設計文書
// expanded-ruler/e04-s1a-orca-twin-design-20261202.md §8 の事前登録
// (司令塔承認済み) のとおり:
//   シナリオ1: 最初の補正が解析の u/2 と一致 (許容 1e-6)、
//              最小分離 >= 半径和 - 1e-6、全員到達
//   シナリオ2: 全 N で衝突ペアステップ = 0、全員到達。
//              速度方向の符号反転は記録し、1エージェントあたり
//              合計 8 回超は「線の失敗」ではなく設計見直しの
//              申し送りとして実施記録へ上げる (登録の形)
//   シナリオ3: 衝突率 <= 0.001 かつ全員到達 かつ 到達ステップが
//              自由流の2倍以内。素朴ステアリングの対照を併記
//   シナリオ4: 記録のみ (線なし)
// 改訂 (2026-12-02、司令塔が修正案 P1/P2 を採用。設計文書 §10 に
// 改訂記録): 線は不変のまま、ハーネス約束事を2点変更した。
//   P1: シナリオ2 の希望速度に +0.05 rad の回転バイアスを加える
//   P2: シナリオ3 では到達したエージェントを場面から外す
//       (衝突率の分母は元の全ペア x 全ステップのまま)
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(process.cwd(), 'scripts', '.e04s1a-entry.ts');
const BUNDLE = join(process.cwd(), 'scripts', '.e04s1a-bundle.mjs');
writeFileSync(ENTRY, `export * from ${JSON.stringify(join(process.cwd(), 'lib', 'gpgpuCrowdOrca.ts'))};\n`);
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { orcaStepAgents, orcaComputeVelocity } = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

const TAU = 2.0;
const DT = 1 / 60;
const RADIUS = 1.0;
const MAX_SPEED = 2.0;
const ARRIVE_DIST = 0.5;
const PARAMS = { timeHorizon: TAU };

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS', name);
  else { failures++; console.log('FAIL', name, detail); }
}
function record(name, value) {
  console.log('RECORD', name, value);
}

// --- ハーネス -------------------------------------------------------------
// prefVel は毎ステップ goal 方向へ張り直す。到達 (距離 <= 0.5) した
// エージェントは凍結する (prefVel 0、位置と速度を固定)。
function makeAgent(x, z, gx, gz) {
  return {
    position: [x, z], velocity: [0, 0], preferredVelocity: [0, 0],
    radius: RADIUS, maxSpeed: MAX_SPEED, goal: [gx, gz], arrived: false,
    lastSign: [0, 0], flips: 0,
  };
}
function refreshPref(a, bias = 0) {
  if (a.arrived) { a.preferredVelocity = [0, 0]; return; }
  const dx = a.goal[0] - a.position[0];
  const dz = a.goal[1] - a.position[1];
  const d = Math.hypot(dx, dz);
  if (d <= ARRIVE_DIST) {
    a.arrived = true;
    a.velocity = [0, 0];
    a.preferredVelocity = [0, 0];
    return;
  }
  let vx = (dx / d) * MAX_SPEED;
  let vz = (dz / d) * MAX_SPEED;
  if (bias !== 0) {
    const c = Math.cos(bias);
    const s = Math.sin(bias);
    const rx = vx * c - vz * s;
    const rz = vx * s + vz * c;
    vx = rx;
    vz = rz;
  }
  a.preferredVelocity = [vx, vz];
}
function runScenario(agents, maxSteps, useOrca, opts = {}) {
  const bias = opts.bias || 0;
  const despawn = Boolean(opts.despawn);
  const totalAgents = agents.length;
  const totalPairs = (totalAgents * (totalAgents - 1)) / 2;
  let arrivedCount = 0;
  let collisionPairSteps = 0;
  const everCollided = new Set();
  let minSeparation = Infinity;
  let steps = 0;
  let allArrivedStep = -1;
  for (let s = 1; s <= maxSteps; s++) {
    steps = s;
    if (despawn) {
      // 到達したエージェントは場面から外す (改訂 P2)
      for (let i = agents.length - 1; i >= 0; i--) {
        if (agents[i].arrived) agents.splice(i, 1);
      }
    }
    const n = agents.length;
    for (const a of agents) {
      const wasArrived = a.arrived;
      refreshPref(a, bias);
      if (!wasArrived && a.arrived) arrivedCount++;
    }
    let next;
    if (useOrca) {
      next = orcaStepAgents(agents, PARAMS, DT);
    } else {
      next = agents.map((a) => ({
        ...a,
        velocity: [...a.preferredVelocity],
        position: [a.position[0] + a.preferredVelocity[0] * DT, a.position[1] + a.preferredVelocity[1] * DT],
      }));
    }
    for (let i = 0; i < n; i++) {
      if (agents[i].arrived) {
        next[i].position = [...agents[i].position];
        next[i].velocity = [0, 0];
      }
      // 符号反転の数え: ゼロでない符号の変化 (ゼロは直前の符号を保持)
      for (let c = 0; c < 2; c++) {
        const v = next[i].velocity[c];
        const sign = v > 1e-9 ? 1 : v < -1e-9 ? -1 : 0;
        if (sign !== 0) {
          if (agents[i].lastSign[c] !== 0 && sign !== agents[i].lastSign[c]) agents[i].flips++;
          agents[i].lastSign[c] = sign;
        }
      }
      agents[i].position = next[i].position;
      agents[i].velocity = next[i].velocity;
    }
    // 衝突と最小分離 (ステップ後の位置で判定)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(
          agents[i].position[0] - agents[j].position[0],
          agents[i].position[1] - agents[j].position[1],
        );
        if (d < minSeparation) minSeparation = d;
        if (d < RADIUS * 2 - 1e-9) {
          collisionPairSteps++;
          everCollided.add(i + ':' + j);
        }
      }
    }
    if (arrivedCount === totalAgents) { allArrivedStep = s; break; }
  }
  return {
    steps, allArrivedStep, collisionPairSteps,
    collisionRate: collisionPairSteps / (totalPairs * steps),
    everCollidedPairs: everCollided.size, totalPairs, minSeparation,
    maxFlips: Math.max(...agents.map((a) => a.flips)),
    totalFlips: agents.reduce((s, a) => s + a.flips, 0),
    allArrived: arrivedCount === totalAgents,
  };
}

// --- シナリオ1: 2体正面すれ違い + 解析照合 --------------------------------
// VO^τ の境界への最短ベクトル u を、幾何の定義から独立に計算する
// (円弧への射影と、原点から円への接線 = 脚への射影のうち近い方)。
function analyticU(selfPos, selfVel, otherPos, otherVel) {
  const relPos = [otherPos[0] - selfPos[0], otherPos[1] - selfPos[1]];
  const relVel = [selfVel[0] - otherVel[0], selfVel[1] - otherVel[1]];
  const R = RADIUS * 2;
  const c = [relPos[0] / TAU, relPos[1] / TAU];
  const rho = R / TAU;
  const candidates = [];
  // 円弧
  const dv = [relVel[0] - c[0], relVel[1] - c[1]];
  const dl = Math.hypot(dv[0], dv[1]);
  if (dl > 0) candidates.push([c[0] + (rho * dv[0]) / dl, c[1] + (rho * dv[1]) / dl]);
  // 脚 (接点 T±、脚は T から外向きの半直線)
  const d = Math.hypot(c[0], c[1]);
  const L = Math.sqrt(Math.max(0, d * d - rho * rho));
  for (const s of [1, -1]) {
    const T = [
      (L * L * c[0]) / (d * d) + (s * rho * L * -c[1]) / (d * d),
      (L * L * c[1]) / (d * d) + (s * rho * L * c[0]) / (d * d),
    ];
    const tl = Math.hypot(T[0], T[1]);
    const dir = [T[0] / tl, T[1] / tl];
    const t = Math.max(tl, relVel[0] * dir[0] + relVel[1] * dir[1]);
    candidates.push([t * dir[0], t * dir[1]]);
  }
  let best = null;
  let bestDist = Infinity;
  for (const p of candidates) {
    const dist = Math.hypot(p[0] - relVel[0], p[1] - relVel[1]);
    if (dist < bestDist) { bestDist = dist; best = p; }
  }
  return [best[0] - relVel[0], best[1] - relVel[1]];
}

{
  // 最初の補正ステップの解析照合
  const agents = [makeAgent(-10, 0, 10, 0), makeAgent(10, 0.01, -10, 0.01)];
  let firstCorrection = null;
  for (let s = 1; s <= 600 && !firstCorrection; s++) {
    for (const a of agents) refreshPref(a);
    const pre = agents.map((a) => ({ pos: [...a.position], vel: [...a.velocity], pref: [...a.preferredVelocity] }));
    const vA = orcaComputeVelocity(0, agents, PARAMS, DT);
    const vB = orcaComputeVelocity(1, agents, PARAMS, DT);
    const dA = Math.hypot(vA[0] - pre[0].pref[0], vA[1] - pre[0].pref[1]);
    const dB = Math.hypot(vB[0] - pre[1].pref[0], vB[1] - pre[1].pref[1]);
    if (dA > 1e-12 || dB > 1e-12) {
      const uA = analyticU(pre[0].pos, pre[0].vel, pre[1].pos, pre[1].vel);
      const uB = analyticU(pre[1].pos, pre[1].vel, pre[0].pos, pre[0].vel);
      firstCorrection = {
        step: s,
        errA: Math.hypot(vA[0] - pre[0].pref[0] - uA[0] / 2, vA[1] - pre[0].pref[1] - uA[1] / 2),
        errB: Math.hypot(vB[0] - pre[1].pref[0] - uB[0] / 2, vB[1] - pre[1].pref[1] - uB[1] / 2),
      };
    }
    const next = orcaStepAgents(agents, PARAMS, DT);
    for (let i = 0; i < 2; i++) { agents[i].position = next[i].position; agents[i].velocity = next[i].velocity; }
  }
  check('s1 first correction exists', firstCorrection !== null);
  if (firstCorrection) {
    record('s1 first correction step', firstCorrection.step);
    check('s1 correction == u/2 for A (tol 1e-6)', firstCorrection.errA <= 1e-6, 'err=' + firstCorrection.errA);
    check('s1 correction == u/2 for B (tol 1e-6)', firstCorrection.errB <= 1e-6, 'err=' + firstCorrection.errB);
  }
  // 全体: 最小分離と到達
  const agents2 = [makeAgent(-10, 0, 10, 0), makeAgent(10, 0.01, -10, 0.01)];
  const r = runScenario(agents2, 1800, true);
  record('s1 minSeparation', r.minSeparation);
  check('s1 min separation >= 2 - 1e-6', r.minSeparation >= 2 - 1e-6, 'min=' + r.minSeparation);
  check('s1 both arrived', r.allArrived, 'steps=' + r.steps);
}

// --- シナリオ2: 円周対向交換 ----------------------------------------------
for (const N of [4, 8, 16, 32]) {
  const agents = [];
  for (let k = 0; k < N; k++) {
    const th = (2 * Math.PI * k) / N;
    const x = 20 * Math.cos(th);
    const z = 20 * Math.sin(th);
    agents.push(makeAgent(x, z, -x, -z));
  }
  const r = runScenario(agents, 7200, true, { bias: 0.05 });
  record(`s2 N=${N} arrivalStep`, r.allArrivedStep);
  record(`s2 N=${N} minSeparation`, r.minSeparation);
  record(`s2 N=${N} maxFlipsPerAgent`, r.maxFlips);
  record(`s2 N=${N} flipsOver8`, agents.filter((a) => a.flips > 8).length);
  check(`s2 N=${N} zero collision pair-steps`, r.collisionPairSteps === 0, 'got ' + r.collisionPairSteps);
  check(`s2 N=${N} all arrived`, r.allArrived, 'steps=' + r.steps);
}

// --- シナリオ3: 対向流 ------------------------------------------------------
function corridorAgents() {
  const agents = [];
  for (const side of [-1, 1]) {
    for (const x of [24, 27, 30, 33]) {
      for (const z of [-4.5, -1.5, 1.5, 4.5]) {
        agents.push(makeAgent(side * x, z, -side * x, z));
      }
    }
  }
  return agents;
}
{
  const FREE_FLOW_STEPS = (66 / MAX_SPEED) * 60; // 最遠 66 を最高速度で
  const r = runScenario(corridorAgents(), Math.floor(2 * FREE_FLOW_STEPS), true, { despawn: true });
  record('s3 collisionRate', r.collisionRate);
  record('s3 collisionPairSteps', r.collisionPairSteps);
  record('s3 arrivalStep', r.allArrivedStep);
  record('s3 freeFlowSteps', FREE_FLOW_STEPS);
  record('s3 minSeparation', r.minSeparation);
  check('s3 collision rate <= 0.001', r.collisionRate <= 0.001, 'rate=' + r.collisionRate);
  check('s3 all arrived within 2x free flow', r.allArrived, 'steps=' + r.steps);
  const rc = runScenario(corridorAgents(), Math.floor(2 * FREE_FLOW_STEPS), false);
  record('s3 control (naive) collisionRate', rc.collisionRate);
  record('s3 control (naive) collisionPairSteps', rc.collisionPairSteps);
  record('s3 control (naive) allArrived', rc.allArrived);
}

// --- シナリオ4: 隘路への収束 (記録のみ) -------------------------------------
{
  const agents = [];
  for (const x of [-24, -21, -18, -15]) {
    for (const z of [-4.5, -1.5, 1.5, 4.5]) {
      agents.push(makeAgent(x, z, 20, 0));
    }
  }
  // ゲート平面 x=0 の通過を数えるために runScenario を使わず直接回す
  let passedStep = -1;
  let minSep = Infinity;
  let collPairSteps = 0;
  for (let s = 1; s <= 3600; s++) {
    for (const a of agents) refreshPref(a);
    const next = orcaStepAgents(agents, PARAMS, DT);
    for (let i = 0; i < agents.length; i++) {
      if (agents[i].arrived) { next[i].position = [...agents[i].position]; next[i].velocity = [0, 0]; }
      agents[i].position = next[i].position;
      agents[i].velocity = next[i].velocity;
    }
    for (let i = 0; i < agents.length; i++) {
      for (let j = i + 1; j < agents.length; j++) {
        const d = Math.hypot(agents[i].position[0] - agents[j].position[0], agents[i].position[1] - agents[j].position[1]);
        if (d < minSep) minSep = d;
        if (d < RADIUS * 2 - 1e-9) collPairSteps++;
      }
    }
    if (passedStep < 0 && agents.every((a) => a.position[0] >= 0)) passedStep = s;
    if (agents.every((a) => a.arrived)) {
      record('s4 all-arrived step', s);
      break;
    }
  }
  record('s4 all-passed-gate step', passedStep);
  record('s4 minSeparation', minSep);
  record('s4 collisionPairSteps', collPairSteps);
}

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
