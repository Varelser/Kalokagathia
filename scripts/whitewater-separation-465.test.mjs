#!/usr/bin/env node
// whitewater-separation-465.test.mjs — 単位 #465（二次要素の分離・管理体系）
//
// 対象: lib/whitewater.ts の集団分離節（splash / mist）と
// components/gpgpuShaderWhitewaterSeparation.ts の双子整合、
// および分離 OFF（既定）で foam が従来と一致することの固定。
//
// 測るもの:
//   1. 定数（集団ごとの運動パラメータ）と候補セルの独立性
//   2. 静水では三集団とも発生しない
//   3. 中程度の攪拌では foam だけが発生する（splash / mist は 0）
//   4. 強い攪拌では splash が発生し、発生した splash は全て
//      自分の閾値を超えたセルから生まれる
//   5. 最も強い攪拌では mist が発生し、同様に閾値を超えた分だけ
//   6. 空気側の帯だけが激しい場では mist だけが発生する
//      （集団の帰属: 帯の液側条件を持つ foam / splash は 0）
//   7. splash の弾道（重力のみ・解析解と一致）と液面落下での死
//   8. mist の滞留（弱い引きずり＋浮力＋拡散、液内でも年齢まで死なない）
//   9. foam 不変ダイジェスト（土台形で測った値と一致すること）
//  10. GLSL 双子の文字列ピンと foam シェーダ2ファイルのバイト不変
//  11. 新規キーの既定値（分離 OFF、各集団の有効／閾値／寿命）
//
// Run: node scripts/whitewater-separation-465.test.mjs

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/whitewater.ts');
const D = await load('lib/appStateDefaultGpgpu.ts');
const SEP = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewaterSeparation.ts'), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// ---- 合成場 -------------------------------------------------------------
// n=8 の格子。phi は水平な自由表面（j が鉛直）: phi = (j - surfJ) * 1.2
// で surfJ の上下が帯。chi は phi と整合させる（chi = 0.5 - phi/2 を
// [0,1] にクランプ）。速度場は y 軸まわりの回転（強さ A）＋
// 中面への収束（強さ B）。回転の curl は |2A|、収束は B を source に足す。
const N = 8;
const HALF = 40;
function makeField({ surfJ = 3.5, A = 0, B = 0, vortex = null } = {}) {
  const vel = new Float32Array(N * N * N * 3);
  const phi = new Float32Array(N * N * N);
  const chi = new Float32Array(N * N * N);
  const idx = (i, j, k) => (k * N + j) * N + i;
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const p = (j - surfJ) * 1.2;
    phi[idx(i, j, k)] = p;
    chi[idx(i, j, k)] = Math.min(1, Math.max(0, 0.5 - p / 2));
    let vx = (k - 3.5) * A;
    let vz = -(i - 3.5) * A;
    let vy = -(j - surfJ) * B;
    if (vortex) {
      // 渦は指定した j の水平層だけに置く（それ以外は静水）。
      const inBox = Math.abs(i - vortex.i) <= vortex.r && vortex.layers.includes(j) && Math.abs(k - vortex.k) <= vortex.r;
      if (inBox) { vx = (k - vortex.k) * vortex.A; vz = -(i - vortex.i) * vortex.A; vy = 0; }
      else { vx = 0; vz = 0; vy = 0; }
    }
    vel[idx(i, j, k) * 3] = vx;
    vel[idx(i, j, k) * 3 + 1] = vy;
    vel[idx(i, j, k) * 3 + 2] = vz;
  }
  return { vel, phi, chi };
}
const bandSourceMax = (f, liquidOnly) => {
  let m = 0;
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const id = (k * N + j) * N + i;
    if (Math.abs(f.phi[id]) > 1.5) continue;
    if (liquidOnly && f.chi[id] < 0.5) continue;
    m = Math.max(m, M.whitewater3dSource(f.vel, N, i, j, k));
  }
  return m;
};

// ---- 1. 定数と候補セルの独立性 ------------------------------------------
check('SPLASH_POP_SPEED', M.WHITEWATER3D_SPLASH_POP_SPEED === 13.0);
check('泡沫の POP_SPEED は不変', M.WHITEWATER_POP_SPEED === 5.0);
check('MIST_DRIFT', M.WHITEWATER3D_MIST_DRIFT === 0.3);
check('MIST_CARRY_RATE', M.WHITEWATER3D_MIST_CARRY_RATE === 1.5);
check('MIST_BUOYANCY', M.WHITEWATER3D_MIST_BUOYANCY === 2.2);
check('MIST_DIFFUSION', M.WHITEWATER3D_MIST_DIFFUSION === 0.35);
check('SURFACE_BAND は不変', M.WHITEWATER3D_SURFACE_BAND === 1.5);
{
  let differ = 0;
  let total = 0;
  for (let s = 0; s < 64; s++) for (let t = 0; t < 4; t++) {
    const f = M.whitewater3dCandidateCell(s, t, N);
    const sp = M.whitewater3dSplashCandidateCell(s, t, N);
    const mi = M.whitewater3dMistCandidateCell(s, t, N);
    total += 1;
    if (f.i !== sp.i || f.j !== sp.j || f.k !== sp.k) differ += 1;
    check(`候補セル範囲 s=${s} t=${t}`, [f, sp, mi].every((c) => [c.i, c.j, c.k].every((v) => v >= 0 && v < N)));
  }
  check('splash の候補セルは foam と一致しない（独立探査）', differ > total * 0.8, `differ=${differ}/${total}`);
}

// ---- 2. 静水では三集団とも 0 --------------------------------------------
{
  const f = makeField({});
  const base = { vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 3, amount: 1 };
  check('静水 foam 0', M.whitewater3dExpectedSpawns({ ...base, threshold: 0.3 }) === 0);
  check('静水 splash 0', M.whitewater3dSplashExpectedSpawns({ ...base, threshold: 1.2 }) === 0);
  check('静水 mist 0', M.whitewater3dMistExpectedSpawns({ ...base, threshold: 2.2 }) === 0);
}

// ---- 3. 中程度の攪拌: foam だけ ------------------------------------------
// A=0.35 → 帯の source 最大は約 0.7+B。foam 閾値 0.3 は超えるが
// splash 閾値 1.2 には届かない場を作る。
{
  const f = makeField({ A: 0.35, B: 0.2 });
  const srcMax = bandSourceMax(f, true);
  check('中程度の場の前提（0.3 < source最大 < 1.2）', srcMax > 0.3 && srcMax < 1.2, `srcMax=${srcMax}`);
  const base = { vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 5, amount: 1 };
  check('中程度 foam > 0', M.whitewater3dExpectedSpawns({ ...base, threshold: 0.3 }) > 0);
  check('中程度 splash = 0', M.whitewater3dSplashExpectedSpawns({ ...base, threshold: 1.2 }) === 0);
  check('中程度 mist = 0', M.whitewater3dMistExpectedSpawns({ ...base, threshold: 2.2 }) === 0);
}

// ---- 4. 強い攪拌: splash が発生し、全て自分の閾値超えから -----------------
{
  const f = makeField({ A: 1.5, B: 0.4 });
  const srcMax = bandSourceMax(f, true);
  check('強い場の前提（source最大 > 1.2）', srcMax > 1.2, `srcMax=${srcMax}`);
  const base = { vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 7, amount: 1 };
  check('強い場 splash > 0', M.whitewater3dSplashExpectedSpawns({ ...base, threshold: 1.2 }) > 0);
  let spawnedCount = 0;
  let allAbove = true;
  let allBandLiquid = true;
  let popMin = Infinity;
  for (let s = 0; s < 4096; s++) {
    const d = M.whitewater3dSplashSpawnDecision({
      vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick: 7,
      threshold: 1.2, amount: 1, halfExtent: HALF, velScale: 0.05,
    });
    if (d.spawned) {
      spawnedCount += 1;
      if (!(d.source > 1.2)) allAbove = false;
      const id = (d.cellK * N + d.cellJ) * N + d.cellI;
      if (!(Math.abs(f.phi[id]) <= 1.5 && f.chi[id] >= 0.5)) allBandLiquid = false;
      popMin = Math.min(popMin, Math.hypot(d.vx, d.vy, d.vz));
    }
  }
  check('splash が実際に生まれる', spawnedCount > 0, `count=${spawnedCount}`);
  check('生まれた splash は全て閾値超えのセルから', allAbove);
  check('生まれた splash は全て帯の液側セルから', allBandLiquid);
  // 出生速度は foam の pop（最大でも grid + 5*1.0 + spread なし双子では
  // 5 未満の寄与）より明確に大きい: pop は [0.6,1.4)*13 = [7.8, 18.2)。
  check('splash 出生速度の下限は離脱級（>= 7）', popMin >= 7, `popMin=${popMin}`);
  // amount=0 では集団ごとの個数制御が効いて 0 になる
  check('splash amount=0 で 0', M.whitewater3dSplashExpectedSpawns({ ...base, threshold: 1.2, amount: 0 }) === 0);
}

// ---- 5. 最も強い攪拌: mist が発生する ------------------------------------
{
  const f = makeField({ A: 3.5, B: 0.4 });
  const base = { vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 11, amount: 1 };
  check('最強の場 mist > 0', M.whitewater3dMistExpectedSpawns({ ...base, threshold: 2.2 }) > 0);
  let spawnedCount = 0;
  let allAbove = true;
  let driftMax = 0;
  for (let s = 0; s < 4096; s++) {
    const d = M.whitewater3dMistSpawnDecision({
      vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick: 11,
      threshold: 2.2, amount: 1, halfExtent: HALF, velScale: 0.05,
    });
    if (d.spawned) {
      spawnedCount += 1;
      if (!(d.source > 2.2)) allAbove = false;
      driftMax = Math.max(driftMax, Math.hypot(d.vx, d.vy, d.vz));
    }
  }
  check('mist が実際に生まれる', spawnedCount > 0, `count=${spawnedCount}`);
  check('生まれた mist は全て閾値超えのセルから', allAbove);
  // mist の出生速度は drift（grid*0.05*0.3 + lift 最大 0.8）で小さい
  check('mist 出生速度は drift 級（< 3）', driftMax < 3, `driftMax=${driftMax}`);
  check('mist amount=0 で 0', M.whitewater3dMistExpectedSpawns({ ...base, threshold: 2.2, amount: 0 }) === 0);
}

// ---- 6. 空気側の帯だけが激しい場: mist だけ --------------------------------
// 表面を低く置き（surfJ=1.5）、空気側の帯セル（j=2、chi<0.5）の層に
// 渦を置く。液側の帯セル（j=1）で source が 0 になるよう、同じ渦を
// 帯の外（j=0、phi=-1.8）にも鏡像で置き、j=1 での j 方向差分を相殺する。
{
  const f = makeField({ surfJ: 1.5, vortex: { i: 4, k: 4, r: 1, A: 1.6, layers: [0, 2] } });
  const base = { vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 13, amount: 1 };
  check('空気側のみ foam = 0', M.whitewater3dExpectedSpawns({ ...base, threshold: 0.3 }) === 0);
  check('空気側のみ splash = 0', M.whitewater3dSplashExpectedSpawns({ ...base, threshold: 1.2 }) === 0);
  check('空気側のみ mist > 0', M.whitewater3dMistExpectedSpawns({ ...base, threshold: 2.2 }) > 0);
}

// ---- 7. splash の弾道 -----------------------------------------------------
{
  // halfExtent はクランプに当たらない大きさ（弾道の純粋な形を見る）
  const air = { phi: new Float32Array(N * N * N).fill(5), n: N, halfExtent: 400, dt: 1 / 60, gravity: 1 };
  let s = { x: 0, y: 0, z: 0, vx: 0, vy: 13, vz: 0, age: 0, life: 10 };
  let vyExpect = 13;
  let yExpect = 0;
  for (let t = 0; t < 30; t++) {
    s = M.whitewater3dSplashStep({ state: s, ...air });
    vyExpect -= 9.8 / 60;
    yExpect += vyExpect; // pos += v * dt * 60 = v（dt=1/60 の時）
  }
  check('splash vy は重力だけで減る（解析解一致）', near(s.vy, vyExpect, 1e-9), `vy=${s.vy} expect=${vyExpect}`);
  check('splash y は弾道どおり（解析解一致）', near(s.y, yExpect, 1e-9), `y=${s.y} expect=${yExpect}`);
  check('splash は横へ流れない（grid carry なし）', s.x === 0 && s.z === 0);
  check('splash は空気中では年齢だけ進む', near(s.age, 0.5, 1e-12) && s.age < s.life);
}

// ---- 7b. splash の液面落下での死 -------------------------------------------
{
  const f = makeField({}); // surfJ=3.5: j<=3 が液側（phi<0）
  let s = { x: 0, y: 12, z: 0, vx: 0, vy: -20, vz: 0, age: 0, life: 10 };
  let steps = 0;
  while (s.age < s.life && steps < 600) {
    s = M.whitewater3dSplashStep({ state: s, phi: f.phi, n: N, halfExtent: HALF, dt: 1 / 60, gravity: 1 });
    steps += 1;
  }
  check('splash は液面へ戻ると寿命を待たずに死ぬ', s.age >= s.life && steps * (1 / 60) < 9, `steps=${steps}`);
  const cj = Math.max(0, Math.min(N - 1, Math.floor((s.y / (2 * HALF) + 0.5) * N)));
  check('死んだ位置は液側セル', f.phi[(4 * N + cj) * N + 4] < 0, `cj=${cj}`);
}

// ---- 8. mist の滞留 -------------------------------------------------------
{
  const still = new Float32Array(N * N * N * 3); // grid 静止
  let m = { x: 0, y: 0, z: 0, vx: 5, vy: 0, vz: 0, age: 0, life: 4 };
  let prevVx = m.vx;
  let monotoneDecay = true;
  for (let t = 0; t < 60; t++) {
    m = M.whitewater3dMistStep({ state: m, vel: still, n: N, halfExtent: HALF, dt: 1 / 60, velScale: 0.05, wwIdx: 3, tick: t });
    if (!(m.vx < prevVx && m.vx > 0)) monotoneDecay = false;
    prevVx = m.vx;
  }
  check('mist の速度は drift へ単調に緩和する', monotoneDecay, `vx=${m.vx}`);
  check('mist は浮力でゆっくり浮く（vy が正）', m.vy > 0.5 && m.vy < 2.0, `vy=${m.vy}`);
  // 滞留の対比: 同じ初速でも splash は重力で加速し、mist は drift へ減衰する
  let sp = { x: 0, y: 0, z: 0, vx: 5, vy: 0, vz: 0, age: 0, life: 10 };
  const airPhi = new Float32Array(N * N * N).fill(5);
  for (let t = 0; t < 60; t++) {
    sp = M.whitewater3dSplashStep({ state: sp, phi: airPhi, n: N, halfExtent: HALF, dt: 1 / 60, gravity: 1 });
  }
  const mistSpeed = Math.hypot(m.vx, m.vy, m.vz);
  const splashSpeed = Math.hypot(sp.vx, sp.vy, sp.vz);
  check('mist は滞留する（60 step 後の速さが splash の 1/3 未満）', mistSpeed < splashSpeed / 3, `mist=${mistSpeed} splash=${splashSpeed}`);
  // drift 級の初速なら1秒の移動も小さい
  let m3 = { x: 0, y: 0, z: 0, vx: 0.5, vy: 0, vz: 0, age: 0, life: 4 };
  for (let t = 0; t < 60; t++) {
    m3 = M.whitewater3dMistStep({ state: m3, vel: still, n: N, halfExtent: HALF, dt: 1 / 60, velScale: 0.05, wwIdx: 3, tick: t });
  }
  check('mist の水平移動は小さい（drift は弱い）', Math.hypot(m3.x, m3.z) < 20, `hdisp=${Math.hypot(m3.x, m3.z)}`);
  // 液内（phi<0 の領域）に置いても年齢まで死なない（表面死の仕組み自体がない）
  let m2 = { x: 0, y: -20, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 4 };
  for (let t = 0; t < 30; t++) {
    m2 = M.whitewater3dMistStep({ state: m2, vel: still, n: N, halfExtent: HALF, dt: 1 / 60, velScale: 0.05, wwIdx: 5, tick: t });
  }
  check('mist は液内でも年齢まで死なない', m2.age < m2.life && near(m2.age, 0.5, 1e-12), `age=${m2.age}`);
  // 寿命の分布: mist は [0.75, 1.25)、splash は [0.6, 1.4)
  let mistOk = true;
  let splashOk = true;
  for (let s = 0; s < 200; s++) {
    const ml = M.whitewater3dMistSpawnLife(s, 9, 4.0);
    if (!(ml >= 3.0 && ml < 5.0)) mistOk = false;
    const sl = M.whitewater3dSplashSpawnLife(s, 9, 1.1);
    if (!(sl >= 0.66 && sl < 1.54)) splashOk = false;
  }
  check('mist 寿命は [0.75, 1.25) 倍', mistOk);
  check('splash 寿命は [0.6, 1.4) 倍', splashOk);
}

// ---- 9. foam 不変ダイジェスト ----------------------------------------------
// 土台形（分離節の追加前）の lib/whitewater.ts で測った foam 判定の
// ダイジェスト。foam 側の関数・定数・シェーダに一切触れていないことの
// 実測固定（分離 OFF の既定で従来と一致する、の双子側の証拠）。
{
  const parts = [];
  for (const f of [makeField({ A: 0.35, B: 0.2 }), makeField({ A: 1.5, B: 0.4 })]) {
    for (let tick = 0; tick < 5; tick++) {
      parts.push(M.whitewater3dExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 0.3, amount: 1 }).toFixed(12));
      for (let s = 0; s < 4096; s += 7) {
        const d = M.whitewater3dSpawnDecision({
          vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick,
          threshold: 0.3, amount: 1, halfExtent: HALF, velScale: 0.05,
        });
        parts.push(d.spawned ? '1' : '0', d.factor.toFixed(9), d.x.toFixed(6), d.y.toFixed(6), d.z.toFixed(6));
      }
    }
  }
  const digest = sha256(parts.join('|'));
  console.log(`FOAM_DIGEST ${digest}`);
  check('foam 判定ダイジェストが土台形と一致', digest === 'de0a6f8af17df49a2adb34804182eb73bdc554a0fd757178e8338b960c989229', digest);
}

// ---- 10. GLSL 双子ピンと foam シェーダのバイト不変 --------------------------
{
  check('GLSL splash pop 13.0', SEP.includes('* 13.0'));
  check('GLSL splash 重力', SEP.includes('vel.y -= uGravity * uDelta * 9.8;'));
  check('GLSL splash 表面落下', SEP.includes('wwpCellOfWorld(pos)'));
  check('GLSL mist drift 0.3', SEP.includes('wwpFetchVel(cell) * 0.3'));
  check('GLSL mist carry 1.5', SEP.includes('clamp(uDelta * 1.5, 0.0, 1.0)'));
  check('GLSL mist 浮力 2.2', SEP.includes('vel.y += 2.2 * uDelta;'));
  check('GLSL mist 拡散 0.35', SEP.includes('* 0.35 * uDelta * 60.0'));
  check('GLSL splash 候補 salt', SEP.includes('wwIdx * 17.71 + tick * 7.13'));
  check('GLSL splash gate salt', SEP.includes('wwIdx * 23.17 + tick * 9.71'));
  check('GLSL mist 候補 salt', SEP.includes('wwIdx * 7.31 + tick * 11.77'));
  check('GLSL mist gate salt', SEP.includes('wwIdx * 29.31 + tick * 13.71'));
  check('GLSL splash life hash', SEP.includes('uWwsLife * (0.6 + 0.8 *'));
  check('GLSL mist life hash', SEP.includes('uWwmLife * (0.75 + 0.5 *'));
  const ww3 = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewater3d.ts'));
  const ww2 = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewater.ts'));
  check('foam 3D シェーダはバイト不変', sha256(ww3) === '0747d3f4bd5b448a90d7462775e29e4cade9e9a72378bd8ac42dc1c626dd0320', sha256(ww3));
  check('foam 2D シェーダはバイト不変', sha256(ww2) === '3c1b86cb0e829df335c36820a2590f939181e8508e553fbe77bef8565be7aede', sha256(ww2));
}

// ---- 11. 新規キーの既定値 ---------------------------------------------------
{
  const g = D.APP_STATE_DEFAULT_GPGPU;
  check('分離は既定 OFF', g.gpgpuWhitewaterSeparationEnabled === false);
  check('splash は既定有効（分離 ON 時）', g.gpgpuWhitewaterSplashEnabled === true);
  check('splash 閾値 1.2', g.gpgpuWhitewaterSplashThreshold === 1.2);
  check('splash 寿命 1.1', g.gpgpuWhitewaterSplashLife === 1.1);
  check('splash 量 1.0', g.gpgpuWhitewaterSplashAmount === 1.0);
  check('mist は既定有効（分離 ON 時）', g.gpgpuWhitewaterMistEnabled === true);
  check('mist 閾値 2.2', g.gpgpuWhitewaterMistThreshold === 2.2);
  check('mist 寿命 4.0', g.gpgpuWhitewaterMistLife === 4.0);
  check('mist 量 1.0', g.gpgpuWhitewaterMistAmount === 1.0);
  check('foam 既定は不変', g.gpgpuWhitewaterEnabled === false && g.gpgpuWhitewaterThreshold === 0.3 && g.gpgpuWhitewaterLife === 0.7);
}

console.log(`whitewater-separation-465: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
