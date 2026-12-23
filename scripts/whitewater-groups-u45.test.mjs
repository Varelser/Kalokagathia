#!/usr/bin/env node
// whitewater-groups-u45.test.mjs — 単位 U4-5（三集団の分離: Foam / Bubble / Spray）
//
// 対象: lib/whitewater.ts の三集団節（bubble / spray）と
// components/gpgpuShaderWhitewaterGroups.ts の双子整合、および
// 三集団 OFF（既定）で foam と #465 の分離（splash / mist）が
// 従来と一致することの固定。#465 の三集団（foam / splash /
// mist）とは別の集団であり、畳まれていないことも測る。
//
// 測るもの:
//   1. 定数（集団ごとの運動パラメータ）と候補セルの独立性
//   2. 静水では bubble / spray とも発生しない
//   3. 液側の帯だけが激しい場では bubble だけが発生する
//      （帰属: bubble は全て phi<0 の帯セルから生まれる）
//   4. 空気側の帯だけが激しい場では spray だけが発生する
//      （帰属: spray は全て phi>0 の帯セルから生まれる）
//   5. 強い一様攪拌では両方が発生し、帰属条件が全件で成り立つ
//   6. bubble の運動（液への引きずり＋浮力の上昇）と表面到達での死
//   7. spray の運動（重力＋空気抵抗の解析解）と液面落下での死
//   8. foam 不変ダイジェスト（#465 の固定値と一致）
//   9. #465 不変ダイジェスト（splash / mist の判定が土台形と一致）
//  10. GLSL 双子の文字列ピンと既存シェーダ3ファイルのバイト不変
//  11. 新規キーの既定値（三集団 OFF、各集団の有効／閾値／寿命）
//
// Run: node scripts/whitewater-groups-u45.test.mjs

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
const GRP = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewaterGroups.ts'), 'utf8');
const SEP = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewaterSeparation.ts'), 'utf8');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// ---- 合成場（#465 テストと同形） ----------------------------------------
// n=8 の格子。phi = (j - surfJ) * 1.2、chi = 0.5 - phi/2 をクランプ。
// surfJ = 3.5 のとき帯（|phi| <= 1.5）は j=3（phi=-0.6、液側）と
// j=4（phi=+0.6、空気側）。vortex は指定した j の層だけに渦を置く。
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
const idx3 = (i, j, k) => (k * N + j) * N + i;

// ---- 1. 定数と候補セルの独立性 ------------------------------------------
check('BUBBLE_ENTRAIN', M.WHITEWATER3D_BUBBLE_ENTRAIN === 2.0);
check('BUBBLE_CARRY_RATE', M.WHITEWATER3D_BUBBLE_CARRY_RATE === 3.0);
check('BUBBLE_BUOYANCY', M.WHITEWATER3D_BUBBLE_BUOYANCY === 5.0);
check('SPRAY_JET_SPEED', M.WHITEWATER3D_SPRAY_JET_SPEED === 18.0);
check('SPRAY_DRAG_RATE', M.WHITEWATER3D_SPRAY_DRAG_RATE === 0.6);
check('foam の POP_SPEED は不変', M.WHITEWATER_POP_SPEED === 5.0);
check('splash の POP_SPEED は不変', M.WHITEWATER3D_SPLASH_POP_SPEED === 13.0);
check('SURFACE_BAND は不変', M.WHITEWATER3D_SURFACE_BAND === 1.5);
{
  let differB = 0;
  let differR = 0;
  let differBR = 0;
  let total = 0;
  for (let s = 0; s < 64; s++) for (let t = 0; t < 4; t++) {
    const f = M.whitewater3dCandidateCell(s, t, N);
    const sp = M.whitewater3dSplashCandidateCell(s, t, N);
    const mi = M.whitewater3dMistCandidateCell(s, t, N);
    const bu = M.whitewater3dBubbleCandidateCell(s, t, N);
    const sr = M.whitewater3dSprayCandidateCell(s, t, N);
    total += 1;
    const same = (a, b) => a.i === b.i && a.j === b.j && a.k === b.k;
    if (!same(bu, f) && !same(bu, sp) && !same(bu, mi)) differB += 1;
    if (!same(sr, f) && !same(sr, sp) && !same(sr, mi)) differR += 1;
    if (!same(bu, sr)) differBR += 1;
    check(`候補セル範囲 s=${s} t=${t}`, [bu, sr].every((c) => [c.i, c.j, c.k].every((v) => v >= 0 && v < N)));
  }
  check('bubble の候補セルは既存3集団と一致しない（独立探査）', differB > total * 0.8, `differ=${differB}/${total}`);
  check('spray の候補セルは既存3集団と一致しない（独立探査）', differR > total * 0.8, `differ=${differR}/${total}`);
  check('bubble と spray の候補セルも互いに一致しない', differBR > total * 0.8, `differ=${differBR}/${total}`);
}

// ---- 2. 静水では bubble / spray とも 0 -----------------------------------
{
  const f = makeField({});
  for (let tick = 0; tick < 5; tick++) {
    check(`静水 bubble tick=${tick}`, M.whitewater3dBubbleExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 0.9, amount: 1 }) === 0);
    check(`静水 spray tick=${tick}`, M.whitewater3dSprayExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 1.6, amount: 1 }) === 0);
  }
}

// ---- 3. 液側の帯だけが激しい場: bubble だけが発生 -------------------------
// 渦は帯のすぐ下の層（j=2、phi=-1.8）に置く: 離散 curl の
// y 微分が帯の液側セル（j=3）へだけ届き、空気側（j=4）へは
// 届かない（j=4 の curl は j=3 と j=5 の速度だけを見る）。
{
  const f = makeField({ vortex: { i: 3, k: 3, r: 1, layers: [2], A: 3.0 } });
  let bubbleTotal = 0;
  let sprayTotal = 0;
  for (let tick = 0; tick < 5; tick++) {
    bubbleTotal += M.whitewater3dBubbleExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 0.9, amount: 1 });
    sprayTotal += M.whitewater3dSprayExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 1.6, amount: 1 });
    for (let s = 0; s < 4096; s++) {
      const d = M.whitewater3dBubbleSpawnDecision({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick, threshold: 0.9, amount: 1, halfExtent: HALF, velScale: 0.05 });
      if (d.spawned) {
        const p = f.phi[idx3(d.cellI, d.cellJ, d.cellK)];
        check(`bubble の帰属（液側の帯）s=${s} tick=${tick}`, p < 0 && p >= -1.5 && f.chi[idx3(d.cellI, d.cellJ, d.cellK)] >= 0.5, `phi=${p}`);
        // 出生位置はセルの中（表面へ射影されていない）: phi<0 の
        // セル中心の y は表面（y=0）より下にある。
        check(`bubble の出生は液内 s=${s} tick=${tick}`, d.y < 0, `y=${d.y}`);
      }
    }
  }
  check('液側攪拌で bubble が発生する', bubbleTotal > 0, `total=${bubbleTotal}`);
  check('液側攪拌では spray は発生しない', sprayTotal === 0, `total=${sprayTotal}`);
}

// ---- 4. 空気側の帯だけが激しい場: spray だけが発生 ------------------------
// 渦は帯のすぐ上の層（j=5、phi=+1.8）に置く（§3 の鏡像）。
{
  const f = makeField({ vortex: { i: 3, k: 3, r: 1, layers: [5], A: 3.0 } });
  let bubbleTotal = 0;
  let sprayTotal = 0;
  for (let tick = 0; tick < 5; tick++) {
    bubbleTotal += M.whitewater3dBubbleExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 0.9, amount: 1 });
    sprayTotal += M.whitewater3dSprayExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 1.6, amount: 1 });
    for (let s = 0; s < 4096; s++) {
      const d = M.whitewater3dSpraySpawnDecision({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick, threshold: 1.6, amount: 1, halfExtent: HALF, velScale: 0.05 });
      if (d.spawned) {
        const p = f.phi[idx3(d.cellI, d.cellJ, d.cellK)];
        check(`spray の帰属（空気側の帯）s=${s} tick=${tick}`, p > 0 && p <= 1.5 && f.chi[idx3(d.cellI, d.cellJ, d.cellK)] < 0.5, `phi=${p}`);
        // 出生速度は jet が支配的: 法線（+y）成分が大きい。
        check(`spray の出生は上向きの jet s=${s} tick=${tick}`, d.vy > 10, `vy=${d.vy}`);
      }
    }
  }
  check('空気側攪拌で spray が発生する', sprayTotal > 0, `total=${sprayTotal}`);
  check('空気側攪拌では bubble は発生しない', bubbleTotal === 0, `total=${bubbleTotal}`);
}

// ---- 5. 強い一様攪拌: 両方が発生し帰属が全件で成り立つ ---------------------
{
  const f = makeField({ A: 1.5, B: 0.4 });
  let b = 0;
  let r = 0;
  for (let tick = 0; tick < 5; tick++) {
    b += M.whitewater3dBubbleExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 0.9, amount: 1 });
    r += M.whitewater3dSprayExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 1.6, amount: 1 });
  }
  check('強い攪拌で bubble が発生する', b > 0, `total=${b}`);
  check('強い攪拌で spray が発生する', r > 0, `total=${r}`);
  // 量 0 では両方とも発生しない（Amount の効き）。
  check('bubble Amount=0 で発生しない', M.whitewater3dBubbleExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 0, threshold: 0.9, amount: 0 }) === 0);
  check('spray Amount=0 で発生しない', M.whitewater3dSprayExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick: 0, threshold: 1.6, amount: 0 }) === 0);
  // 寿命の変動範囲。
  for (let s = 0; s < 256; s++) {
    const lb = M.whitewater3dBubbleSpawnLife(s, 0, 1.6);
    check(`bubble 寿命の範囲 s=${s}`, lb >= 1.6 * 0.7 && lb < 1.6 * 1.3, `${lb}`);
    const lr = M.whitewater3dSpraySpawnLife(s, 0, 0.9);
    check(`spray 寿命の範囲 s=${s}`, lr >= 0.9 * 0.6 && lr < 0.9 * 1.4, `${lr}`);
  }
}

// ---- 6. bubble の運動: 引きずり＋浮力、表面到達での死 -----------------------
{
  const f = makeField({});
  const dt = 1 / 60;
  // 静止した液の中で静止した気泡: 浮力だけで上昇を始める。
  const s0 = { x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1.6 };
  const s1 = M.whitewater3dBubbleStep({ state: s0, vel: f.vel, phi: f.phi, n: N, halfExtent: HALF, dt, velScale: 1 });
  check('bubble は浮力で上昇する', near(s1.vy, M.WHITEWATER3D_BUBBLE_BUOYANCY * dt, 1e-12), `vy=${s1.vy}`);
  check('bubble は上昇方向へ動く', s1.y > s0.y, `y=${s1.y}`);
  check('bubble は液内では死なない', s1.age < s1.life, `age=${s1.age}`);
  // 液の流れへの引きずり: 一様な格子速度 vx=2（velScale=1）では
  // relax = dt * 3.0 の分だけ近づく。
  const flow = makeField({});
  for (let i = 0; i < flow.vel.length; i += 3) flow.vel[i] = 2;
  const s2 = M.whitewater3dBubbleStep({ state: s0, vel: flow.vel, phi: flow.phi, n: N, halfExtent: HALF, dt, velScale: 1 });
  check('bubble は液の流れに引きずられる', near(s2.vx, 2 * Math.min(1, dt * M.WHITEWATER3D_BUBBLE_CARRY_RATE), 1e-12), `vx=${s2.vx}`);
  // 表面到達での死: 表面直下から速く上昇すると phi>=0 のセルに
  // 入り、その場で age = life になる。
  const sUp = { x: 0, y: -1.2, z: 0, vx: 0, vy: 30, vz: 0, age: 0, life: 1.6 };
  const s3 = M.whitewater3dBubbleStep({ state: sUp, vel: f.vel, phi: f.phi, n: N, halfExtent: HALF, dt, velScale: 1 });
  check('bubble は表面到達で死ぬ', s3.age === s3.life, `age=${s3.age} y=${s3.y}`);
}

// ---- 7. spray の運動: 重力＋空気抵抗の解析解、液面落下での死 -----------------
{
  const f = makeField({});
  const dt = 0.1;
  const s0 = { x: 0, y: 10, z: 0, vx: 10, vy: 20, vz: 0, age: 0, life: 0.9 };
  const s1 = M.whitewater3dSprayStep({ state: s0, phi: f.phi, n: N, halfExtent: HALF, dt, gravity: 1 });
  const drag = Math.max(0, 1 - M.WHITEWATER3D_SPRAY_DRAG_RATE * dt);
  check('spray の横速度は抵抗で減る', near(s1.vx, 10 * drag, 1e-12), `vx=${s1.vx}`);
  check('spray の鉛直速度は重力→抵抗の順', near(s1.vy, (20 - 9.8 * dt) * drag, 1e-12), `vy=${s1.vy}`);
  check('spray は空気中では死なない', s1.age < s1.life && s1.y > 0, `age=${s1.age} y=${s1.y}`);
  // 液面落下での死: 表面直上から速く落ちると phi<0 のセルに入り死ぬ。
  const sDown = { x: 0, y: 1.2, z: 0, vx: 0, vy: -30, vz: 0, age: 0, life: 0.9 };
  const s2 = M.whitewater3dSprayStep({ state: sDown, phi: f.phi, n: N, halfExtent: HALF, dt: 1 / 60, gravity: 1 });
  check('spray は液面落下で死ぬ', s2.age === s2.life, `age=${s2.age} y=${s2.y}`);
  // 重力 0 では抵抗だけが効く（splash の無抵抗弾道との差）。
  const s3 = M.whitewater3dSprayStep({ state: s0, phi: f.phi, n: N, halfExtent: HALF, dt, gravity: 0 });
  check('spray は重力 0 でも抵抗で減速する', near(s3.vy, 20 * drag, 1e-12), `vy=${s3.vy}`);
}

// ---- 8. foam 不変ダイジェスト（#465 の固定値） ------------------------------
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
  check('foam 判定ダイジェストが #465 の固定値と一致', digest === 'de0a6f8af17df49a2adb34804182eb73bdc554a0fd757178e8338b960c989229', digest);
}

// ---- 9. #465 不変ダイジェスト（splash / mist の判定） ------------------------
// 土台形（U4-5 の三集団節の追加前）の lib/whitewater.ts で測った
// splash / mist 判定のダイジェスト。三集団節の追加が #465 の
// 分離に一切触れていないことの実測固定。
{
  const parts = [];
  for (const f of [makeField({ A: 0.35, B: 0.2 }), makeField({ A: 1.5, B: 0.4 }), makeField({ A: 3.5, B: 0.4 })]) {
    for (let tick = 0; tick < 5; tick++) {
      parts.push(M.whitewater3dSplashExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 1.2, amount: 1 }).toFixed(12));
      parts.push(M.whitewater3dMistExpectedSpawns({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, tick, threshold: 2.2, amount: 1 }).toFixed(12));
      for (let s = 0; s < 4096; s += 7) {
        const ds = M.whitewater3dSplashSpawnDecision({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick, threshold: 1.2, amount: 1, halfExtent: HALF, velScale: 0.05 });
        parts.push(ds.spawned ? '1' : '0', ds.factor.toFixed(9), ds.x.toFixed(6), ds.y.toFixed(6), ds.z.toFixed(6));
        const dm = M.whitewater3dMistSpawnDecision({ vel: f.vel, phi: f.phi, chi: f.chi, n: N, wwIdx: s, tick, threshold: 2.2, amount: 1, halfExtent: HALF, velScale: 0.05 });
        parts.push(dm.spawned ? '1' : '0', dm.factor.toFixed(9), dm.x.toFixed(6), dm.y.toFixed(6), dm.z.toFixed(6));
      }
    }
  }
  const digest = sha256(parts.join('|'));
  console.log(`SEP465_DIGEST ${digest}`);
  check('#465 判定ダイジェストが土台形と一致', digest === '511a317bfb292d942424b4e6d9c36934fc5712251ee6c0be499d0d845fe1d542', digest);
}

// ---- 10. GLSL 双子ピンと既存シェーダのバイト不変 -----------------------------
{
  check('GLSL bubble 帯条件（液側）', GRP.includes('phiChi.r < 0.0 && phiChi.r >= -1.5 && phiChi.g >= 0.5'));
  check('GLSL spray 帯条件（空気側）', GRP.includes('phiChi.r > 0.0 && phiChi.r <= 1.5 && phiChi.g < 0.5'));
  check('GLSL bubble 巻き込み 2.0', GRP.includes('* 2.0;') && GRP.includes('wwgFetchVel(cell) - normal * entrain'));
  check('GLSL bubble carry 3.0', GRP.includes('clamp(uDelta * 3.0, 0.0, 1.0)'));
  check('GLSL bubble 浮力 5.0', GRP.includes('vel.y += 5.0 * uDelta;'));
  check('GLSL bubble 表面到達での死', GRP.includes('wwgFetch(uWw3PhiTex, wwgCellOfWorld(pos)).r >= 0.0'));
  check('GLSL spray jet 18.0', GRP.includes('* 18.0;'));
  check('GLSL spray 重力', GRP.includes('vel.y -= uGravity * uDelta * 9.8;'));
  check('GLSL spray 抵抗 0.6', GRP.includes('max(0.0, 1.0 - 0.6 * uDelta)'));
  check('GLSL spray 液面落下での死', GRP.includes('wwgFetch(uWw3PhiTex, wwgCellOfWorld(pos)).r < 0.0'));
  check('GLSL bubble 候補 salt', GRP.includes('wwIdx * 23.71 + tick * 3.97'));
  check('GLSL bubble gate salt', GRP.includes('wwIdx * 31.73 + tick * 7.97'));
  check('GLSL spray 候補 salt', GRP.includes('wwIdx * 27.13 + tick * 9.29'));
  check('GLSL spray gate salt', GRP.includes('wwIdx * 37.19 + tick * 11.13'));
  check('GLSL bubble life hash', GRP.includes('uWwbLife * (0.7 + 0.6 *'));
  check('GLSL spray life hash', GRP.includes('uWwrLife * (0.6 + 0.8 *'));
  const ww3 = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewater3d.ts'));
  const ww2 = readFileSync(join(ROOT, 'components/gpgpuShaderWhitewater.ts'));
  check('foam 3D シェーダはバイト不変', sha256(ww3) === '0747d3f4bd5b448a90d7462775e29e4cade9e9a72378bd8ac42dc1c626dd0320', sha256(ww3));
  check('foam 2D シェーダはバイト不変', sha256(ww2) === '3c1b86cb0e829df335c36820a2590f939181e8508e553fbe77bef8565be7aede', sha256(ww2));
  check('#465 分離シェーダはバイト不変', sha256(SEP) === 'e4f8856b569f3daeaabd29c6d31ddedd324eedfa66d7ae0876f0007072d600f8', sha256(SEP));
}

// ---- 11. 新規キーの既定値 ---------------------------------------------------
{
  const g = D.APP_STATE_DEFAULT_GPGPU;
  check('三集団は既定 OFF', g.gpgpuWhitewaterGroupsEnabled === false);
  check('bubble は既定有効（三集団 ON 時）', g.gpgpuWhitewaterBubbleEnabled === true);
  check('bubble 閾値 0.9', g.gpgpuWhitewaterBubbleThreshold === 0.9);
  check('bubble 寿命 1.6', g.gpgpuWhitewaterBubbleLife === 1.6);
  check('bubble 量 1.0', g.gpgpuWhitewaterBubbleAmount === 1.0);
  check('bubble 大きさ 0.9', g.gpgpuWhitewaterBubbleSize === 0.9);
  check('spray は既定有効（三集団 ON 時）', g.gpgpuWhitewaterSprayEnabled === true);
  check('spray 閾値 1.6', g.gpgpuWhitewaterSprayThreshold === 1.6);
  check('spray 寿命 0.9', g.gpgpuWhitewaterSprayLife === 0.9);
  check('spray 量 1.0', g.gpgpuWhitewaterSprayAmount === 1.0);
  check('spray 大きさ 1.0', g.gpgpuWhitewaterSpraySize === 1.0);
  check('#465 の既定は不変', g.gpgpuWhitewaterSeparationEnabled === false && g.gpgpuWhitewaterSplashThreshold === 1.2 && g.gpgpuWhitewaterMistThreshold === 2.2);
  check('foam 既定は不変', g.gpgpuWhitewaterEnabled === false && g.gpgpuWhitewaterThreshold === 0.3 && g.gpgpuWhitewaterLife === 0.7);
}

console.log(`whitewater-groups-u45: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
