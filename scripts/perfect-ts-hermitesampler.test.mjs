#!/usr/bin/env node
// perfect-ts-hermitesampler.test.mjs — テスト強化単位 PERFECT-TS-HERMITESAMPLER（仮名称）
//
// 目的: lib/hermiteSampler.ts の公開関数 resolveSamplerMode /
// hermiteBasis / hermiteBasisDeriv / quatSlerp /
// sampleHermiteAtFrame / frameFloatAt / sampleHermite の振る舞いを
// 固定する新規テスト。変異実測 (strata-apply-readonly-2) で本
// モジュールのスコアは 0.138 (4/29) と低く、Hermite 基底関数の
// 係数、モード解決の分岐、slerp の境界、hasOrientation の戻り値が
// 無検証だった。本テストは基底関数の正確な値 (二進有理数で厳密)、
// モード解決の全行列、Hermite 補間の数値、slerp の短弧・境界
// (dot = 0 / dot = 0.9995 ちょうど / ゼロベクトルガード) を押さえる。
//
// 仕様の正は実装の現行挙動とモジュール冒頭の設計文。疑問点は
// 直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-hermitesampler.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const arrNear = (a, b, eps = 1e-12) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const sameArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const H = await load('lib/hermiteSampler.ts');

// ---- hermiteBasis / hermiteBasisDeriv: 正確な値 (全て二進有理数) --
{
  const b0 = H.hermiteBasis(0);
  check('hermiteBasis(0) = {1,0,0,0}',
    b0.h00 === 1 && b0.h10 === 0 && b0.h01 === 0 && b0.h11 === 0);
  const b1 = H.hermiteBasis(1);
  check('hermiteBasis(1) = {0,0,1,0}',
    b1.h00 === 0 && b1.h10 === 0 && b1.h01 === 1 && b1.h11 === 0);
  const bh = H.hermiteBasis(0.5);
  check('hermiteBasis(0.5) = {0.5, 0.125, 0.5, -0.125}',
    bh.h00 === 0.5 && bh.h10 === 0.125 && bh.h01 === 0.5 && bh.h11 === -0.125);
  const bq = H.hermiteBasis(0.25);
  check('hermiteBasis(0.25) の固定値',
    bq.h00 === 0.84375 && bq.h10 === 0.140625 && bq.h01 === 0.15625 && bq.h11 === -0.046875);
  check('hermiteBasis: 位置の重み h00 + h01 は常に 1',
    [0.1, 0.3, 0.7, 0.9].every((t) => {
      const b = H.hermiteBasis(t);
      return near(b.h00 + b.h01, 1, 1e-15);
    }));

  const d0 = H.hermiteBasisDeriv(0);
  check('hermiteBasisDeriv(0) = {0,1,0,0}',
    d0.d00 === 0 && d0.d10 === 1 && d0.d01 === 0 && d0.d11 === 0);
  const d1 = H.hermiteBasisDeriv(1);
  check('hermiteBasisDeriv(1) = {0,0,0,1}',
    d1.d00 === 0 && d1.d10 === 0 && d1.d01 === 0 && d1.d11 === 1);
  const dh = H.hermiteBasisDeriv(0.5);
  check('hermiteBasisDeriv(0.5) = {-1.5, -0.25, 1.5, -0.25}',
    dh.d00 === -1.5 && dh.d10 === -0.25 && dh.d01 === 1.5 && dh.d11 === -0.25);
  // 数値微分との整合 (基底の導関数であること)。
  check('hermiteBasisDeriv は hermiteBasis の数値微分と整合', (() => {
    const t = 0.37; const e = 1e-6;
    const a = H.hermiteBasis(t - e); const b = H.hermiteBasis(t + e);
    const d = H.hermiteBasisDeriv(t);
    return near((b.h00 - a.h00) / (2 * e), d.d00, 1e-5)
      && near((b.h10 - a.h10) / (2 * e), d.d10, 1e-5)
      && near((b.h01 - a.h01) / (2 * e), d.d01, 1e-5)
      && near((b.h11 - a.h11) / (2 * e), d.d11, 1e-5);
  })());
}

// ---- resolveSamplerMode: 全行列 ------------------------------------
{
  const M = H.resolveSamplerMode;
  check('morton + nearest は nearest で理由なし',
    (() => { const r = M('morton_sorted', 'nearest', true); return r.mode === 'nearest' && r.fallbackReason === null; })());
  check('morton + nearest (速度なし) も理由なし',
    (() => { const r = M('morton_sorted', 'nearest', false); return r.mode === 'nearest' && r.fallbackReason === null; })());
  check('morton + linear は nearest に落ちて理由つき',
    (() => { const r = M('morton_sorted', 'linear', true); return r.mode === 'nearest' && typeof r.fallbackReason === 'string'; })());
  check('morton + hermite は nearest に落ちて理由つき',
    (() => { const r = M('morton_sorted', 'hermite', true); return r.mode === 'nearest' && typeof r.fallbackReason === 'string'; })());
  check('id + hermite + 速度あり は hermite で理由なし',
    (() => { const r = M('id_preserved', 'hermite', true); return r.mode === 'hermite' && r.fallbackReason === null; })());
  check('id + hermite + 速度なし は linear に落ちて理由つき',
    (() => { const r = M('id_preserved', 'hermite', false); return r.mode === 'linear' && typeof r.fallbackReason === 'string'; })());
  check('id + linear は理由なしで linear (速度なしでも)',
    (() => { const r = M('id_preserved', 'linear', false); return r.mode === 'linear' && r.fallbackReason === null; })());
  check('id + linear (速度あり) も理由なし',
    (() => { const r = M('id_preserved', 'linear', true); return r.mode === 'linear' && r.fallbackReason === null; })());
  check('id + nearest は理由なしで nearest (速度なしでも)',
    (() => { const r = M('id_preserved', 'nearest', false); return r.mode === 'nearest' && r.fallbackReason === null; })());
}

// ---- quatSlerp -------------------------------------------------------
{
  const id = [0, 0, 0, 1];
  check('slerp: t=0 は a そのもの', arrNear(H.quatSlerp(id, [1, 0, 0, 0], 0), id));
  check('slerp: t=1 は b そのもの', arrNear(H.quatSlerp(id, [1, 0, 0, 0], 1), [1, 0, 0, 0]));
  // dot = 0 ちょうど (垂直): 符号反転は起きず、短弧の中点は正の側。
  check('slerp: dot = 0 では反転せず中点は [√2/2, 0, 0, √2/2]',
    arrNear(H.quatSlerp(id, [1, 0, 0, 0], 0.5), [Math.SQRT1_2, 0, 0, Math.SQRT1_2]));
  check('slerp: dot = 0 の t=0.25 は slerp 重みどおり',
    arrNear(H.quatSlerp(id, [1, 0, 0, 0], 0.25),
      [Math.sin(Math.PI / 8), 0, 0, Math.sin(3 * Math.PI / 8)]));
  // dot < 0: b を反転して短弧を取る (結果は -b でなく b 側)。
  check('slerp: 反対向きの b は反転して短弧になる',
    arrNear(H.quatSlerp(id, [0, 0, 0, -1], 0.5), id));
  check('slerp: 結果は単位長', (() => {
    const q = H.quatSlerp([0, 0, Math.SQRT1_2, Math.SQRT1_2], [0, Math.SQRT1_2, 0, Math.SQRT1_2], 0.3);
    return near(Math.hypot(...q), 1);
  })());
  // dot = 0.9995 ちょうど: 境界は > なので slerp 側に入る
  // (nlerp 側に入ると値が ~5e-7 ずれる)。
  {
    const w = 0.9995;
    const bx = Math.sqrt(1 - w * w);
    const theta = Math.acos(w);
    const sinTheta = Math.sin(theta);
    const wa = Math.sin(0.75 * theta) / sinTheta;
    const wb = Math.sin(0.25 * theta) / sinTheta;
    const expected = [bx * wb, 0, 0, wa + w * wb];
    check('slerp: dot = 0.9995 ちょうどは nlerp でなく slerp で計算される',
      arrNear(H.quatSlerp(id, [bx, 0, 0, w], 0.25), expected, 1e-9));
  }
  // ゼロベクトルガード: nlerp の結果が 0 ベクトルになる入力では
  // || 1 のガードで NaN にならず 0 が返る。
  check('slerp: 補間結果が 0 ベクトルの時は NaN でなく 0 を返す',
    sameArr(H.quatSlerp([0, 0, 0, 1], [0, 0, 0, 1.5], -2), [0, 0, 0, 0]));
}

// ---- sampleHermiteAtFrame: モード別の数値 ---------------------------
// count = 1 の最小キャッシュを作る。
const cache = (over = {}) => ({
  fps: 1,
  count: 1,
  ordering: 'id_preserved',
  interpolation: 'hermite',
  positions: [new Float32Array([0, 0, 0]), new Float32Array([10, 20, 30])],
  velocities: [new Float32Array([0, 0, 0]), new Float32Array([0, 0, 0])],
  orientations: null,
  ...over,
});
{
  // linear: frameFloat 0.3 で補間値 (nearest に化けない)。
  const lin = H.sampleHermiteAtFrame(cache({ interpolation: 'linear' }), 0.3);
  check('linear 補間: 0.3 で [3, 6, 9]', arrNear(Array.from(lin.positions), [3, 6, 9]));
  check('linear 時の effective は linear で理由なし',
    lin.effectiveInterpolation === 'linear' && lin.fallbackReason === null);

  // nearest: frameFloat 0.6 は frame 1 に丸まる (補間しない)。
  const morton = H.sampleHermiteAtFrame(cache({ ordering: 'morton_sorted' }), 0.6);
  check('morton は nearest 強制: 0.6 で frame 1 の値', arrNear(Array.from(morton.positions), [10, 20, 30]));
  check('morton の effective は nearest で理由つき',
    morton.effectiveInterpolation === 'nearest' && typeof morton.fallbackReason === 'string');
  const mortonLow = H.sampleHermiteAtFrame(cache({ ordering: 'morton_sorted' }), 0.4);
  check('morton の 0.4 は frame 0 に丸まる', arrNear(Array.from(mortonLow.positions), [0, 0, 0]));

  // hermite: 速度 0 の2フレームでは中点は位置の中点、速度は
  // Hermite 導関数 (d01 * Δp / h)。
  const her = H.sampleHermiteAtFrame(cache(), 0.5);
  check('hermite: 中点の位置は [5, 10, 15]', arrNear(Array.from(her.positions), [5, 10, 15]));
  check('hermite: 中点の速度は導関数 [15, 30, 45]', arrNear(Array.from(her.velocities), [15, 30, 45]));
  check('hermite の effective は hermite', her.effectiveInterpolation === 'hermite');

  // hermite: 接線 (速度) が位置を押し出す。p は両端 0、v0 = 8。
  const tangent = H.sampleHermiteAtFrame(cache({
    positions: [new Float32Array([0, 0, 0]), new Float32Array([0, 0, 0])],
    velocities: [new Float32Array([8, 0, 0]), new Float32Array([0, 0, 0])],
  }), 0.5);
  check('hermite: 接線のみでは中点 x = h10 * 8 = 1', near(tangent.positions[0], 1));
  check('hermite: 接線のみの中点速度 x = d10 * 8 = -2', near(tangent.velocities[0], -2));

  // fps が接線の尺度を決める (h = 1/fps): fps 2 では押し出し半分、
  // 速度 (秒あたり) は同じ。
  const fps2 = H.sampleHermiteAtFrame(cache({
    fps: 2,
    positions: [new Float32Array([0, 0, 0]), new Float32Array([0, 0, 0])],
    velocities: [new Float32Array([8, 0, 0]), new Float32Array([0, 0, 0])],
  }), 0.5);
  check('hermite: fps 2 では接線の押し出しが半分 (0.5)', near(fps2.positions[0], 0.5));
  check('hermite: fps 2 でも秒あたり速度は -2 のまま', near(fps2.velocities[0], -2));

  // 端点: t=0 は frame 0 の値そのもの、速度は v0。
  const at0 = H.sampleHermiteAtFrame(cache({
    velocities: [new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9])],
  }), 0);
  check('hermite: frame 0 では位置も速度も frame 0 の値',
    arrNear(Array.from(at0.positions), [0, 0, 0]) && arrNear(Array.from(at0.velocities), [4, 5, 6]));

  // attrFrames は hermite 時でも線形 (導関数チャンネルが無いため)。
  const withAttr = H.sampleHermiteAtFrame(cache({
    attrFrames: [[new Float32Array([0]), new Float32Array([100])]],
  }), 0.5);
  check('attr は hermite 時でも線形 (中点 50)', near(withAttr.attrFrames[0][0], 50));
  const attrNearest = H.sampleHermiteAtFrame(cache({
    ordering: 'morton_sorted',
    attrFrames: [[new Float32Array([0]), new Float32Array([100])]],
  }), 0.6);
  check('attr は nearest 時は丸めた frame の値 (100)', near(attrNearest.attrFrames[0][0], 100));

  // 速度チャンネルが無い cache: 速度出力は 0、hermite は linear に落ちる。
  const noVel = H.sampleHermiteAtFrame(cache({ velocities: null }), 0.5);
  check('速度なし cache では hermite が linear に落ちて理由つき',
    noVel.effectiveInterpolation === 'linear' && typeof noVel.fallbackReason === 'string');
  check('速度なし cache の速度出力は 0', arrNear(Array.from(noVel.velocities), [0, 0, 0]));

  // 速度チャンネルの長さがフレーム数と合わない cache は
  // 「速度なし」として扱われる (hermite に入らない)。
  const wrongLen = H.sampleHermiteAtFrame(cache({
    velocities: [new Float32Array([1, 2, 3])],
  }), 0.5);
  check('速度チャンネルの長さ不一致は速度なし扱い (linear に落ちる)',
    wrongLen.effectiveInterpolation === 'linear' && typeof wrongLen.fallbackReason === 'string');
  check('長さ不一致時の位置は線形補間値', arrNear(Array.from(wrongLen.positions), [5, 10, 15]));

  // 単一フレーム cache: hermite 指定でも値はそのフレームのまま、
  // 速度もそのフレームの速度 (Hermite 式に流れない)。
  const single = H.sampleHermiteAtFrame(cache({
    positions: [new Float32Array([7, 8, 9])],
    velocities: [new Float32Array([4, 5, 6])],
  }), 0.5);
  check('単一フレームでは位置はそのフレームの値', arrNear(Array.from(single.positions), [7, 8, 9]));
  check('単一フレームでは速度もそのフレームの値', arrNear(Array.from(single.velocities), [4, 5, 6]));
}

// ---- orientations -----------------------------------------------------
{
  // orientations 無し: 単位クォータニオンで埋まり hasOrientation false。
  const none = H.sampleHermiteAtFrame(cache({ count: 2, positions: [new Float32Array(6), new Float32Array(6)], velocities: [new Float32Array(6), new Float32Array(6)] }), 0.5);
  check('orientation 無しは hasOrientation false', none.hasOrientation === false);
  check('orientation 無しは単位クォータニオンで埋まる',
    arrNear(Array.from(none.orientations), [0, 0, 0, 1, 0, 0, 0, 1]));

  const ori = [new Float32Array([0, 0, 0, 1]), new Float32Array([1, 0, 0, 0])];
  // nearest (morton): 丸めた frame のクォータニオンがそのまま出る。
  const on = H.sampleHermiteAtFrame(cache({ ordering: 'morton_sorted', orientations: ori }), 0.6);
  check('orientation あり + nearest は hasOrientation true', on.hasOrientation === true);
  check('orientation の nearest は frame 1 の値をそのまま返す',
    arrNear(Array.from(on.orientations), [1, 0, 0, 0]));
  // linear: slerp で補間される。
  const ol = H.sampleHermiteAtFrame(cache({ interpolation: 'linear', orientations: ori }), 0.5);
  check('orientation あり + linear は hasOrientation true', ol.hasOrientation === true);
  // 注: 出力は Float32Array に格納されるため、期待値との差は
  // float32 の量子化 (約 1.2e-8) まで許す。
  check('orientation の slerp 中点は [√2/2, 0, 0, √2/2]',
    arrNear(Array.from(ol.orientations), [Math.SQRT1_2, 0, 0, Math.SQRT1_2], 1e-7));
}

// ---- frameFloatAt / sampleHermite --------------------------------------
{
  const c4 = cache({
    fps: 10,
    positions: [0, 1, 2, 3].map(() => new Float32Array([0, 0, 0])),
    velocities: null,
  });
  check('frameFloatAt: 1フレーム以下は 0',
    H.frameFloatAt(cache({ positions: [new Float32Array([0, 0, 0])], velocities: null }), 5, false) === 0);
  check('frameFloatAt: 負の時刻は 0', H.frameFloatAt(c4, -1, false) === 0);
  check('frameFloatAt: 時刻 0 は 0', H.frameFloatAt(c4, 0, false) === 0);
  check('frameFloatAt: loop なしは最終フレームで止まる', H.frameFloatAt(c4, 0.35, false) === 3);
  check('frameFloatAt: loop ありは巻き戻る (0.45s -> 0.5)', near(H.frameFloatAt(c4, 0.45, true), 0.5));
  check('frameFloatAt: loop ありちょうど周期で 0', H.frameFloatAt(c4, 0.4, true) === 0);
  check('frameFloatAt: 通常は time * fps', near(H.frameFloatAt(c4, 0.25, false), 2.5));
  const viaTime = H.sampleHermite(c4, 0.25, false);
  const direct = H.sampleHermiteAtFrame(c4, 2.5);
  check('sampleHermite は frameFloatAt 経由の sampleHermiteAtFrame と一致',
    arrNear(Array.from(viaTime.positions), Array.from(direct.positions)));
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-hermitesampler: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-hermitesampler: ${checks}/${checks} checks passed`);
console.log('ALL PASS');
