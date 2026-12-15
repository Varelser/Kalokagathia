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
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(process.cwd(), 'scripts', '.e04s1a-entry.ts');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'e04s1a-')), 'bundle.mjs');
writeFileSync(ENTRY, `export * from ${JSON.stringify(join(process.cwd(), 'lib', 'gpgpuCrowdOrca.ts'))};\n`);
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { orcaStepAgents, orcaComputeVelocity, orcaLineForPair } = await import(BUNDLE);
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

// --- E04S1A-1/-2: degenerate inputs stay finite -------------------
// Coincident agents at rest make w = 0 in the overlap branch
// (unitW = w / wLength used to NaN the whole solve), and
// timeHorizon / timeStep of 0 used to divide unchecked.
{
  const finite2 = (v) => Number.isFinite(v[0]) && Number.isFinite(v[1]);
  const coincident = [makeAgent(0, 0, 5, 0), makeAgent(0, 0, -5, 0)];
  const v0 = orcaComputeVelocity(0, coincident, PARAMS, DT);
  const v1 = orcaComputeVelocity(1, coincident, PARAMS, DT);
  check('E04S1A-1: coincident agents at rest give finite velocities', finite2(v0) && finite2(v1),
    `v0=${v0} v1=${v1}`);
  const overlapped = [makeAgent(0, 0, 5, 0), makeAgent(0.5, 0, -5, 0)];
  const w0 = orcaComputeVelocity(0, overlapped, PARAMS, DT);
  check('E04S1A-1: overlapped pair gives a finite velocity', finite2(w0), `v=${w0}`);
  // Coverage correction (2026-12-14): this check used to run
  // on the overlapped pair above. An overlapped pair takes the
  // VO^dt branch, where tau never divides, so the check never
  // traversed the tau boundary it claimed to cover. It now runs
  // on a separated pair (VO^tau branch); the line-level pins
  // further below prove the traversal.
  const separated = [makeAgent(0, 0, 0, 0), makeAgent(10, 1, 0, 0)];
  const badTau = orcaComputeVelocity(0, separated, { timeHorizon: 0 }, DT);
  const badDt = orcaComputeVelocity(0, overlapped, PARAMS, 0);
  const nanDt = orcaComputeVelocity(0, overlapped, PARAMS, Number.NaN);
  check('E04S1A-2: timeHorizon = 0 stays finite', finite2(badTau), `v=${badTau}`);
  check('E04S1A-2: timeStep = 0 stays finite', finite2(badDt), `v=${badDt}`);
  check('E04S1A-2: timeStep = NaN stays finite', finite2(nanDt), `v=${nanDt}`);
  const stepped = orcaStepAgents(coincident, PARAMS, DT);
  check('E04S1A-1: a full step of coincident agents stays finite',
    stepped.every((a) => finite2(a.position) && finite2(a.velocity)));
  // Tau traversal pins (see the coverage correction above): with
  // an invalid timeHorizon the line is exactly the
  // registered-form (2.0) line, and it differs from the
  // timeHorizon = 1.0 line, so the value of tau demonstrably
  // flows through the VO^tau branch of the separated pair.
  const sepSelf = { position: [0, 0], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const sepOther = { position: [10, 1], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const lineTau0 = orcaLineForPair(sepSelf, sepOther, 0, DT);
  const lineTau2 = orcaLineForPair(sepSelf, sepOther, 2.0, DT);
  const lineTau1 = orcaLineForPair(sepSelf, sepOther, 1.0, DT);
  check('E04S1A-2: timeHorizon = 0 line equals the registered-form (2.0) line',
    lineTau0.point[0] === lineTau2.point[0] && lineTau0.point[1] === lineTau2.point[1]
    && lineTau0.direction[0] === lineTau2.direction[0] && lineTau0.direction[1] === lineTau2.direction[1]);
  check('E04S1A-2: the tau value flows through the VO^tau branch (1.0 line differs)',
    lineTau0.point[0] !== lineTau1.point[0] || lineTau0.point[1] !== lineTau1.point[1]);
}

// ── E04S1A-1 (correction pins, 2026-12-14): the guard's escape
// paths and the 1e-12 bands ────────────────────────────────
// The declaration correction established that the guard fires
// on wLength <= 1e-12 (not only at w = 0) and on d <= 1e-12,
// and that in those bands the previous direction is replaced,
// not preserved. These pins fix the escape paths of the
// overlap branch and both sides of the two thresholds.
// Velocities are built from the same expression the module
// evaluates (relPos / DT), so w below is exact, not
// approximate. The separation behaviour of coincident pairs
// is NOT pinned here: that is a separate unit's scope.
{
  const mkState = (x, z, vx, vz) => ({
    position: [x, z], velocity: [vx, vz], preferredVelocity: [vx, vz],
    radius: 1, maxSpeed: 2,
  });
  // d > 0 with w = 0: escape along the line of centers, and
  // the partner's line takes the opposite direction
  // (reciprocity, the stated basis of the d > 0 direction).
  const otherW0 = mkState(0.5, 0, 0, 0);
  const selfW0 = mkState(0, 0, 0.5 / DT, 0);
  const lineW0 = orcaLineForPair(selfW0, otherW0, TAU, DT);
  check('E04S1A-1 fix: w = 0 with d > 0 escapes along the line of centers',
    lineW0.direction[0] === 0 && lineW0.direction[1] === 1
    && lineW0.point[0] === -30 && lineW0.point[1] === 0,
    `point=${lineW0.point} dir=${lineW0.direction}`);
  const lineW0R = orcaLineForPair(otherW0, selfW0, TAU, DT);
  check('E04S1A-1 fix: the reciprocal pair takes the opposite direction',
    lineW0R.direction[0] === 0 && lineW0R.direction[1] === -1,
    `dir=${lineW0R.direction}`);
  // Band 0 < wLength <= 1e-12: the direction of w is replaced
  // by the line of centers. (If unitW followed w here, the
  // line direction would be [0, -1], as in the next check.)
  const selfBand = mkState(0, 0, 0.5 / DT + 5e-13, 0);
  const lineBand = orcaLineForPair(selfBand, otherW0, TAU, DT);
  check('E04S1A-1 fix: band 0 < wLength <= 1e-12 replaces the direction of w',
    lineBand.direction[0] === 0 && lineBand.direction[1] === 1,
    `dir=${lineBand.direction}`);
  // Just above the wLength threshold, w's own direction is
  // used again.
  const selfAbove = mkState(0, 0, 0.5 / DT + 2e-12, 0);
  const lineAbove = orcaLineForPair(selfAbove, otherW0, TAU, DT);
  check('E04S1A-1 fix: wLength just above 1e-12 keeps the direction of w',
    lineAbove.direction[0] === 0 && lineAbove.direction[1] === -1,
    `dir=${lineAbove.direction}`);
  // Band 0 < d <= 1e-12: unitW is the fixed +x convention
  // [1, 0], so the line direction is [0, -1]. Just above the
  // d threshold the line of centers takes over.
  const lineD = orcaLineForPair(mkState(0, 0, 5e-13 / DT, 0), mkState(5e-13, 0, 0, 0), TAU, DT);
  check('E04S1A-1 fix: band 0 < d <= 1e-12 falls back to the fixed +x',
    lineD.direction[0] === 0 && lineD.direction[1] === -1,
    `dir=${lineD.direction}`);
  const lineD2 = orcaLineForPair(mkState(0, 0, 2e-12 / DT, 0), mkState(2e-12, 0, 0, 0), TAU, DT);
  check('E04S1A-1 fix: d just above 1e-12 uses the line of centers',
    lineD2.direction[0] === 0 && lineD2.direction[1] === 1,
    `dir=${lineD2.direction}`);
}

// ── E04S1A-2 (boundary pins, landing-prep 2026-12-14): invalid
// horizons fall back exactly, and a tiny positive timeHorizon
// stays finite. A tiny positive timeStep is deliberately NOT
// pinned: once |relPos| / dtSafe exceeds ~1.3e154, lengthSq
// overflows, wLength becomes Infinity and the overlap line
// NaNs — on the pre-fix form as well (measured at landing
// prep; see record-181-landing-prep-20261214.md).
{
  const eqLine = (a, b) => a.point[0] === b.point[0] && a.point[1] === b.point[1]
    && a.direction[0] === b.direction[0] && a.direction[1] === b.direction[1];
  const finiteLine = (a) => [...a.point, ...a.direction].every(Number.isFinite);
  const sepSelf = { position: [0, 0], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const sepOther = { position: [10, 1], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const ovSelf = { position: [0, 0], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const ovOther = { position: [0.5, 0], velocity: [0, 0], preferredVelocity: [0, 0], radius: 1, maxSpeed: 2 };
  const refTauLine = orcaLineForPair(sepSelf, sepOther, 2.0, DT);
  for (const th of [0, -1, Number.NaN, Infinity, -Infinity]) {
    check(`E04S1A-2 boundary: timeHorizon = ${String(th)} line equals the 2.0 line`,
      eqLine(orcaLineForPair(sepSelf, sepOther, th, DT), refTauLine));
  }
  check('E04S1A-2 boundary: timeHorizon = 1e-300 line is finite',
    finiteLine(orcaLineForPair(sepSelf, sepOther, 1e-300, DT)));
  const refDtLine = orcaLineForPair(ovSelf, ovOther, 2.0, 1e-6);
  for (const ts of [0, -1, Number.NaN, Infinity, -Infinity]) {
    check(`E04S1A-2 boundary: timeStep = ${String(ts)} line equals the 1e-6 line`,
      eqLine(orcaLineForPair(ovSelf, ovOther, 2.0, ts), refDtLine));
  }
}

// ── E04-ORCA-SCAN (revised 2026-12-14): the sufficient-condition cutoff ──
// The cutoff excludes a pair only when
//   d > R + tau * (|relVel| + 2 * maxSpeed_i + 2 * |v_i|),
// which guarantees the pair's half-plane contains the whole speed
// disc, so the LP result cannot change. The condition is
// sufficient, not necessary: every pair that fails it builds its
// line. The scenes below pin the module's results to the values
// measured with the no-cutoff form (the pre-unit module);
// bit-identity is claimed only for these pinned scenes, not in
// general. Preferred velocities follow the interpretation recorded
// in the recheck record (expanded-ruler/
// recheck-180-orca-scan-counterexamples-20261214.md): the self
// agent's own maxSpeed, aimed at the other agent. All scenes use
// tau = 2, dt = 1/60, radius 1 on both sides.
{
  const P = { timeHorizon: 2.0 };
  const DTs = 1 / 60;
  const mk = (x, y, vx, vy, pvx, pvy, ms) => ({
    position: [x, y], velocity: [vx, vy], preferredVelocity: [pvx, pvy],
    radius: 1, maxSpeed: ms,
  });
  const solve = (self, other) => orcaComputeVelocity(0, [self, other], P, DTs);
  const expectV = (name, v, ex, ey) =>
    check(name, v[0] === ex && v[1] === ey, `v=${v} expected (${ex}, ${ey})`);
  // Regression: the three counterexamples to the original form.
  // The original range culled all three pairs and changed the
  // results; the sufficient condition culls none of them.
  expectV('E04-SCAN-R1: asymmetric maxSpeed, d=12 -> no-cutoff value',
    solve(mk(0, 0, 0, 0, 3, 0, 3), mk(12, 0, 0, 0, 0, 0, 1)), 2.5, 0);
  expectV('E04-SCAN-R2: head-on approach, d=10.5 -> no-cutoff value',
    solve(mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -2, 0, 0, 0, 2)), 1.125, 0);
  expectV('E04-SCAN-R3: both moving -x, d=14 -> no-cutoff value',
    solve(mk(0, 0, -2, 0, 2, 0, 2), mk(14, 0, -2, 0, 0, 0, 2)), 1, 0);
  // Control: both at rest, d=10.001 — the pair IS culled by the
  // sufficient condition (threshold 10) and the result still
  // matches the no-cutoff value.
  expectV('E04-SCAN-R4: culled at d=10.001, result unchanged',
    solve(mk(0, 0, 0, 0, 2, 0, 2), mk(10.001, 0, 0, 0, 0, 0, 2)), 2, 0);
  // Boundary scenes: each term of the threshold moved alone by
  // +-0.01 across it; on both sides the result must equal the
  // no-cutoff value (pinned from measurement).
  // maxSpeed_i term (d=12, both at rest; threshold maxSpeed = 2.5;
  // the other agent's maxSpeed does not enter the condition).
  expectV('E04-SCAN-B1: maxSpeed term, culled side',
    solve(mk(0, 0, 0, 0, 2.49, 0, 2.49), mk(12, 0, 0, 0, 0, 0, 2.49)), 2.49, 0);
  expectV('E04-SCAN-B2: maxSpeed term, built side',
    solve(mk(0, 0, 0, 0, 2.51, 0, 2.51), mk(12, 0, 0, 0, 0, 0, 2.51)), 2.5, 0);
  // |v_i| term (d=14, maxSpeed 2, relVel = 0; threshold |v_i| = 1).
  expectV('E04-SCAN-B3: |v_i| term, culled side',
    solve(mk(0, 0, -0.99, 0, 2, 0, 2), mk(14, 0, -0.99, 0, 0, 0, 2)), 2, 0);
  expectV('E04-SCAN-B4: |v_i| term, built side',
    solve(mk(0, 0, -1.01, 0, 2, 0, 2), mk(14, 0, -1.01, 0, 0, 0, 2)), 1.99, 0);
  // |relVel| term (d=10.5, maxSpeed 2, self at rest;
  // threshold |relVel| = 0.25).
  expectV('E04-SCAN-B5: |relVel| term, culled side',
    solve(mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -0.24, 0, 0, 0, 2)), 2, 0);
  expectV('E04-SCAN-B6: |relVel| term, built side',
    solve(mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -0.26, 0, 0, 0, 2)), 1.995, 0);
  // The two pre-existing checks, kept: a far agent inside the
  // sufficient condition changes nothing; a near agent binds.
  const near = [mk(0, 0, 1, 0, 1, 0, 3), mk(4, 0.5, -1, 0, -1, 0, 3)];
  const withFar = [...near, mk(500, 300, 0, 1, 0, 1, 3)];
  const vNear = orcaComputeVelocity(0, near, P, 0.05);
  const vFar = orcaComputeVelocity(0, withFar, P, 0.05);
  check('E04-SCAN: a culled far agent changes nothing',
    vNear[0] === vFar[0] && vNear[1] === vFar[1]);
  check('E04-SCAN: a near agent still constrains',
    Math.abs(vNear[0] - 1) > 1e-9 || Math.abs(vNear[1]) > 1e-9);
}

// ── E04-ORCA-SCAN firing checks (added 2026-12-14) ─────────────────
// The checks above pin result values only: they also pass on a
// form that never excludes (the no-cutoff form passes all of
// them), so they cannot show the cutoff actually fires. These
// checks observe the firing itself: an instrumented build of
// the same module source — identical except for a counter
// incremented on the cutoff's continue — reports how many pairs
// were excluded in each scene. Scenes mirror the E04-ORCA-SCAN
// block above (tau = 2, dt = 1/60, radius 1 on both sides).
{
  const srcText = readFileSync(join(process.cwd(), 'lib', 'gpgpuCrowdOrca.ts'), 'utf8');
  const CULL = '    if (dx * dx + dy * dy > range * range) continue;';
  check('E04-SCAN-FIRE: cutoff line anchor occurs exactly once',
    srcText.split(CULL).length - 1 === 1);
  const instText = srcText.replace(CULL,
    '    if (dx * dx + dy * dy > range * range) { (globalThis.__orcaCullCount = (globalThis.__orcaCullCount || 0) + 1); continue; }');
  const INST_ENTRY = join(process.cwd(), 'scripts', '.e04s1a-inst.ts');
  const INST_BUNDLE = join(mkdtempSync(join(tmpdir(), 'e04s1a-inst-')), 'bundle.mjs');
  writeFileSync(INST_ENTRY, instText);
  esbuild.buildSync({ entryPoints: [INST_ENTRY], bundle: true, format: 'esm', outfile: INST_BUNDLE, logLevel: 'silent' });
  const inst = await import(INST_BUNDLE);
  rmSync(INST_ENTRY, { force: true });
  rmSync(INST_BUNDLE, { force: true });
  const P = { timeHorizon: 2.0 };
  const DTs = 1 / 60;
  const mk = (x, y, vx, vy, pvx, pvy, ms) => ({
    position: [x, y], velocity: [vx, vy], preferredVelocity: [pvx, pvy],
    radius: 1, maxSpeed: ms,
  });
  const culls = (agents) => {
    globalThis.__orcaCullCount = 0;
    const v = inst.orcaComputeVelocity(0, agents, P, DTs);
    return { v, n: globalThis.__orcaCullCount };
  };
  const expectCulls = (name, agents, n) => {
    const r = culls(agents);
    check(name, r.n === n, `culls=${r.n} expected ${n}`);
    return r.v;
  };
  // Regression scenes: the sufficient condition culls none of them.
  expectCulls('E04-SCAN-FIRE R1: no exclusion fires',
    [mk(0, 0, 0, 0, 3, 0, 3), mk(12, 0, 0, 0, 0, 0, 1)], 0);
  expectCulls('E04-SCAN-FIRE R2: no exclusion fires',
    [mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -2, 0, 0, 0, 2)], 0);
  expectCulls('E04-SCAN-FIRE R3: no exclusion fires',
    [mk(0, 0, -2, 0, 2, 0, 2), mk(14, 0, -2, 0, 0, 0, 2)], 0);
  // Control: the pair IS culled and the result still matches the
  // value pinned above (the instrumentation is observation-only).
  const vR4 = expectCulls('E04-SCAN-FIRE R4: exclusion fires once',
    [mk(0, 0, 0, 0, 2, 0, 2), mk(10.001, 0, 0, 0, 0, 0, 2)], 1);
  check('E04-SCAN-FIRE R4: instrumented result == pinned value',
    vR4[0] === 2 && vR4[1] === 0, `v=${vR4}`);
  // Boundary scenes: the culled side fires, the built side does not.
  expectCulls('E04-SCAN-FIRE B1: maxSpeed term, culled side fires',
    [mk(0, 0, 0, 0, 2.49, 0, 2.49), mk(12, 0, 0, 0, 0, 0, 2.49)], 1);
  expectCulls('E04-SCAN-FIRE B2: maxSpeed term, built side does not fire',
    [mk(0, 0, 0, 0, 2.51, 0, 2.51), mk(12, 0, 0, 0, 0, 0, 2.51)], 0);
  expectCulls('E04-SCAN-FIRE B3: |v_i| term, culled side fires',
    [mk(0, 0, -0.99, 0, 2, 0, 2), mk(14, 0, -0.99, 0, 0, 0, 2)], 1);
  expectCulls('E04-SCAN-FIRE B4: |v_i| term, built side does not fire',
    [mk(0, 0, -1.01, 0, 2, 0, 2), mk(14, 0, -1.01, 0, 0, 0, 2)], 0);
  expectCulls('E04-SCAN-FIRE B5: |relVel| term, culled side fires',
    [mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -0.24, 0, 0, 0, 2)], 1);
  expectCulls('E04-SCAN-FIRE B6: |relVel| term, built side does not fire',
    [mk(0, 0, 0, 0, 2, 0, 2), mk(10.5, 0, -0.26, 0, 0, 0, 2)], 0);
  // Far agent: exactly the far pair is culled.
  const near = [mk(0, 0, 1, 0, 1, 0, 3), mk(4, 0.5, -1, 0, -1, 0, 3)];
  const withFar = [...near, mk(500, 300, 0, 1, 0, 1, 3)];
  expectCulls('E04-SCAN-FIRE: near pair alone, no exclusion', near, 0);
  expectCulls('E04-SCAN-FIRE: far agent is the one exclusion', withFar, 1);
}

// ── E04S1A-4: determinism + boxed-in (LP3) coverage ──────────
{
  const build = () => {
    const agents = [
      makeAgent(0, 0, 10, 0), makeAgent(3, 1, -10, 0),
      makeAgent(1, 3, 0, -10), makeAgent(-2, 2, 5, 5),
    ];
    agents[0].velocity = [0.4, 0.1];
    agents[1].velocity = [-0.3, 0];
    agents[2].velocity = [0, -0.4];
    agents[3].velocity = [0.2, -0.2];
    for (const a of agents) refreshPref(a);
    return agents;
  };
  const v1 = orcaComputeVelocity(0, build(), PARAMS, DT);
  const v2 = orcaComputeVelocity(0, build(), PARAMS, DT);
  check('E04S1A-4: identical inputs give identical velocity (determinism)',
    v1[0] === v2[0] && v1[1] === v2[1], `v=${v1} vs ${v2}`);
  // Boxed in: three neighbors just outside contact, all
  // closing on agent 0, whose preference drives it into them.
  // The pairwise half-planes have no common feasible point, so
  // the solver must fall through to the LP3 relaxation, which
  // guarantees a finite in-disc answer.
  const boxed = [makeAgent(0, 0, 10, 0), makeAgent(2.05, 0, -10, 0),
    makeAgent(-1.05, 1.8, 5, -5), makeAgent(-1.05, -1.8, 5, 5)];
  boxed[1].velocity = [-1.5, 0];
  boxed[2].velocity = [0.8, -1.4];
  boxed[3].velocity = [0.8, 1.4];
  for (const a of boxed) refreshPref(a);
  const vb = orcaComputeVelocity(0, boxed, PARAMS, DT);
  check('E04S1A-4: boxed-in agent returns a finite in-disc velocity',
    Number.isFinite(vb[0]) && Number.isFinite(vb[1]) && Math.hypot(vb[0], vb[1]) <= MAX_SPEED + 1e-9,
    `v=${vb}`);
}

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
