// #218 終了ガード（案D）回帰テスト — 単一ファイル・自己完結。
// 着地形（統合予約列 #218、2026-12-14）: 提出複製の guard-regression 下書きを
// 製品ツリー用に読み替えたもの。差は既定パスと本ヘッダだけで、ケースと
// assert は下書きと同一。
// 実行: node scripts/ruleScatter.guard.test.mjs
// 環境変数:
//   GUARD_GUARDED_PATH  ガード付きモジュール（既定: 製品モジュール ../lib/gpgpuRuleScatter.ts）
//   GUARD_ORIG_PATH     ガード無しの元モジュール（既定: 同 module.ts。製品ツリーには
//                       元モジュールが無いため不在となり、その場合は (b) と
//                       ガード有無の比較は SKIP される。"none" 明示でも同じ）
//   GUARD_HANG_MS       元実装の「固まった」判定の打切り時間 ms（既定 5000）
// 終了コード: 0 = 全件通過, 1 = 失敗あり。
//
// 設計:
//  - ガードの分岐は |x/minDistance| >= 2^50 で入る。元実装は >= 2^53 で farEnough の ix++ が進まず終了しない。
//  - 全ケースを子プロセスで走らせ、打切りで「固まり」を検知する（本体は固まらない）。
//  - オラクル = 全点総当たり（dx*dx+dz*dz < d*d）。自然入力は module の公開 PRNG を使って候補列を再現し、
//    強制衝突入力は rand を差し替えた一時コピー（アンカー置換。1箇所でなければ即失敗）に手作り候補を与える。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
const RAND_ANCHOR = 'scatterSeedStream(scatterLayerSeed(seed, layerIndex))';

// ---------------------------------------------------------------- 入力の定義（親・子で共有）
function surfaceFor(M, kind) {
  if (kind === 'wavy') return M.analyticScatterSurface((x, z) => 0.3 * Math.sin(x * 3) + 0.2 * Math.cos(z * 2));
  return M.analyticScatterSurface(() => 0);
}
function layerFor(l) {
  const o = { ...l };
  if (o.mask === 'wave') o.mask = (x, z) => 0.5 + 0.4 * Math.sin(x * z);
  else delete o.mask;
  return o;
}
function forcedCands(step, n = 4) {
  const ulp = 2 ** -53, base = 0.975, c = [];
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { c.push([base + a * step * ulp, base + b * step * ulp]); c.push([base + a * step * ulp, base + b * step * ulp]); }
  return c;
}
function forcedRand(extent, d, cands) {
  const acc = []; const d2 = d * d; let k = 0, phase = 0;
  return () => {
    if (phase === 2) { phase = 0; return 0.5; }
    const c = cands[k % cands.length];
    if (phase === 0) { phase = 1; return c[0]; }
    phase = 0; k++;
    const x = (c[0] * 2 - 1) * extent, z = (c[1] * 2 - 1) * extent;
    if (!acc.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < d2)) { acc.push([x, z]); phase = 2; }
    return c[1];
  };
}

// ---------------------------------------------------------------- 子プロセス
if (process.argv[2] === '--child') {
  const [, , , kind, modPath, json] = process.argv;
  const cs = JSON.parse(json);
  const M = await import(pathToFileURL(modPath).href);
  let r;
  if (kind === 'forced') {
    globalThis.__R = () => forcedRand(cs.extent, cs.d, cs.cands);
    r = M.scatterOnSurface(surfaceFor(M, 'flat'), { extent: cs.extent }, [{ count: cs.cands.length, minDistance: cs.d, maxAttempts: 1 }], 1);
  } else {
    r = M.scatterOnSurface(surfaceFor(M, cs.surface), { extent: cs.extent }, cs.layers.map(layerFor), cs.seed);
  }
  process.stdout.write('RESULT ' + JSON.stringify({
    count: r.count, perLayerCounts: r.perLayerCounts, perLayerAttempts: r.perLayerAttempts,
    positions: b64(r.positions), normals: b64(r.normals), scales: b64(r.scales), rotations: b64(r.rotations), layerIds: b64(r.layerIds),
  }) + '\n');
  process.exit(0);
}

// ---------------------------------------------------------------- 親
const T0 = Date.now();
const guardedPath = path.resolve(process.env.GUARD_GUARDED_PATH || path.join(HERE, '..', 'lib', 'gpgpuRuleScatter.ts'));
let origPath = process.env.GUARD_ORIG_PATH === 'none' ? null : path.resolve(process.env.GUARD_ORIG_PATH || path.join(HERE, 'module.ts'));
if (origPath && !fs.existsSync(origPath)) origPath = null;
const HANG_MS = Number(process.env.GUARD_HANG_MS || 5000);
const GUARDED_MS = 30000;
const NODE = process.execPath;

let checks = 0, failures = 0;
const log = [];
function ok(cond, label) { checks++; if (!cond) { failures++; console.error('FAIL: ' + label); } return !!cond; }
const note = (s) => { log.push(s); console.log(s); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard218-'));
function patched(src, name) {
  const text = fs.readFileSync(src, 'utf8');
  if (text.split(RAND_ANCHOR).length !== 2) throw new Error('rand anchor missing or not unique in ' + src);
  const out = path.join(tmp, name + '.ts');
  fs.writeFileSync(out, text.replace(RAND_ANCHOR, 'globalThis.__R(layerIndex)').replace(/\bglobalThis\.__R/, '(globalThis as any).__R'));
  return out;
}
const patchedGuarded = patched(guardedPath, 'guarded');
const patchedOrig = origPath ? patched(origPath, 'orig') : null;

function runChild(kind, modPath, cs, timeoutMs) {
  return new Promise((resolve) => {
    const t = Date.now();
    const p = spawn(NODE, ['--experimental-strip-types', '--no-warnings', SELF, '--child', kind, modPath, JSON.stringify(cs)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', timedOut = false;
    p.stdout.on('data', (b) => (out += b));
    p.stderr.on('data', (b) => (err += b));
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeoutMs);
    p.on('close', (code) => {
      clearTimeout(timer);
      const m = out.match(/^RESULT (.*)$/m);
      resolve({ timedOut, code, ms: Date.now() - t, res: m ? JSON.parse(m[1]) : null, err: err.slice(0, 300) });
    });
  });
}

// ---- オラクル（全点総当たり）
function oracleNatural(M, extent, layers, seed) {
  const ext = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const acc = [], pos = [], rot = [], ids = [], counts = [], attempts = [];
  layers.forEach((L, li) => {
    const rand = M.scatterSeedStream(M.scatterLayerSeed(seed, li));
    const d = L.minDistance > 0 ? L.minDistance : 0, d2 = d * d;
    const from = L.respectPreviousLayers !== false ? 0 : acc.length;
    const maxA = Math.max(1, Math.floor(L.maxAttempts ?? 20));
    const budget = L.count * maxA;
    let a = 0, n = 0;
    while (n < L.count && a < budget) {
      a++;
      const x = (rand() * 2 - 1) * ext, z = (rand() * 2 - 1) * ext;
      if (d > 0) { let hit = false; for (let i = from; i < acc.length && !hit; i++) { const dx = acc[i][0] - x, dz = acc[i][1] - z; if (dx * dx + dz * dz < d2) hit = true; } if (hit) continue; }
      const r = rand() * Math.PI * 2;
      acc.push([x, z]); pos.push(x, 0, z); rot.push(r); ids.push(li); n++;
    }
    counts.push(n); attempts.push(a);
  });
  return { count: ids.length, perLayerCounts: counts, perLayerAttempts: attempts, positions: b64(Float32Array.from(pos)), rotations: b64(Float32Array.from(rot)), layerIds: b64(Uint16Array.from(ids)) };
}
function oracleForced(extent, d, cands) {
  const acc = [], pos = [], d2 = d * d;
  for (const c of cands) {
    const x = (c[0] * 2 - 1) * extent, z = (c[1] * 2 - 1) * extent;
    if (!acc.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < d2)) { acc.push([x, z]); pos.push(x, 0, z); }
  }
  return { count: acc.length, positions: b64(Float32Array.from(pos)), N: cands.length };
}
const OFIELDS = ['count', 'perLayerCounts', 'perLayerAttempts', 'positions', 'rotations', 'layerIds'];
const sameFields = (a, b, fields) => fields.every((f) => JSON.stringify(a[f]) === JSON.stringify(b[f]));
const ALL = ['count', 'perLayerCounts', 'perLayerAttempts', 'positions', 'normals', 'scales', 'rotations', 'layerIds'];

// ---------------------------------------------------------------- ケース
const L = (count, minDistance, extra = {}) => ({ count, minDistance, maxAttempts: 20, ...extra });
const natural = [
  // [名, extent, layers, 元は固まる(true) / 終了する(false), ルールが実際に弾く]
  ['ext1 d1e-16', 1, [L(40, 1e-16)], true],
  ['ext1 d1e-17', 1, [L(40, 1e-17)], true],
  ['ext1 d1e-30', 1, [L(40, 1e-30)], true],
  ['ext1 d1e-200 (d*d=0)', 1, [L(40, 1e-200)], true],
  ['ext1 d1e-320 (非正規化数)', 1, [L(40, 1e-320)], true],
  ['ext1 d5e-324 (x/cell=Infinity)', 1, [L(40, 5e-324)], true],
  ['ext100 d1e-14', 100, [L(40, 1e-14)], true],
  ['ext1e300 d1', 1e300, [L(40, 1)], true],
  ['ext1e15 d1e-3', 1e15, [L(40, 1e-3)], true],
  ['3層 respect=true d1e-16', 1, [L(40, 1e-16), L(40, 1e-16), L(40, 1e-16)], true],
  ['3層 respect=false d1e-16', 1, [L(40, 1e-16), L(40, 1e-16, { respectPreviousLayers: false }), L(40, 1e-16, { respectPreviousLayers: false })], true],
  ['混在: 層0=通常d0.1, 層1=極端d1e-16', 1, [L(15, 0.1), L(40, 1e-16)], true],
  // 元も終了する帯域（制御: 打切りが「遅いだけ」でないことの根拠にもなる）
  ['ext1 d3e-16 (2^50<ratio<2^53 混在)', 1, [L(40, 3e-16)], false],
  ['ext1 d1e-15', 1, [L(40, 1e-15)], false],
  ['ext100 d1e-13', 100, [L(40, 1e-13)], false],
];
const normalBand = [
  // 専用テスト（比 約13以下）と重ならない: 比 >= 25。fire = ルールが実際に弾くこと
  ['密 ext1 d0.02 (比50)', 1, [L(200, 0.02, { maxAttempts: 40 })], 'flat', true],
  ['密 ext1e4 d250 (比40)', 1e4, [L(600, 250, { maxAttempts: 40 })], 'flat', true],
  ['密 3層 d0.03/0.01/0.05 respect T,T,F', 1, [L(150, 0.03, { maxAttempts: 40 }), L(150, 0.01, { maxAttempts: 40 }), L(150, 0.05, { maxAttempts: 40, respectPreviousLayers: false })], 'flat', true],
  ['密 ext1e6 d4e4 (比25)', 1e6, [L(700, 4e4, { maxAttempts: 40 })], 'flat', true],
  ['疎 ext1 d1e-9 (比1e9, 弾かない)', 1, [L(500, 1e-9)], 'flat', false],
  ['疎 ext1 d2^-49 (比5.6e14 < 2^50, 弾かない)', 1, [L(300, 2 ** -49)], 'flat', false],
  ['波面+mask+scale+slope+height 密 d0.05', 2, [L(200, 0.05, { maxAttempts: 40, mask: 'wave', scaleMin: 0.5, scaleMax: 2, slopeMaxDeg: 60, heightMin: -0.4 }), L(100, 0.08, { maxAttempts: 40 })], 'wavy', false],
];
const x0 = (0.975 * 2 - 1); // forced 候補の先頭 x
const forced = [
  // [名, extent, d, cands, 元は固まる, 必ず弾く(0<受理<候補数)]
  ['forced 比3.3e15 (2^50<r<2^53) d3e-16', 1, 3e-16, forcedCands(1), false, true],
  ['forced 比9.7e15 (>2^53) d1e-16', 1, 1e-16, forcedCands(1), true, true],
  ['forced d1e-300 (d*d=0 → 全点受理)', 1, 1e-300, forcedCands(1), true, false],
  ['forced 通常 d1e-3 (制御)', 1, 1e-3, forcedCands(1), false, false],
  ['forced ext1e300 d1 (離れた点)', 1e300, 1, [[0.9, 0.9], [0.9, 0.9], [0.1, 0.3], [0.1, 0.3]], true, true],
  ['forced 境界 先頭候補で ratio=2^50 ちょうど (混在)', 1, x0 / 2 ** 50, forcedCands(1), false, true],
  ['forced 比5.6e14 (2^49, 格子経路で弾く)', 1, x0 / 2 ** 49 / 1, forcedCands(8), false, true],
];

// ---------------------------------------------------------------- 実行
const Mg = await import(pathToFileURL(guardedPath).href); // PRNG 取得用（純関数のみ呼ぶ）
const jobs = [];
const R = {}; // 結果置き場
function job(key, kind, mod, cs, ms) { jobs.push(async () => { R[key] = await runChild(kind, mod, cs, ms); }); }

natural.forEach(([n, extent, layers], i) => {
  const cs = { surface: 'flat', extent, layers, seed: 7 };
  job('n' + i + 'g', 'natural', guardedPath, cs, GUARDED_MS);
  if (origPath) job('n' + i + 'o', 'natural', origPath, cs, natural[i][3] ? HANG_MS : GUARDED_MS);
});
normalBand.forEach(([n, extent, layers, surface], i) => {
  const cs = { surface, extent, layers, seed: 11 };
  job('c' + i + 'g', 'natural', guardedPath, cs, GUARDED_MS);
  if (origPath) job('c' + i + 'o', 'natural', origPath, cs, GUARDED_MS);
});
forced.forEach(([n, extent, d, cands, hangs], i) => {
  const cs = { extent, d, cands };
  job('f' + i + 'g', 'forced', patchedGuarded, cs, GUARDED_MS);
  if (origPath) job('f' + i + 'o', 'forced', patchedOrig, cs, hangs ? HANG_MS : GUARDED_MS);
});
{ // 並列度を抑えて実行（固まる子は CPU を占有する）
  const conc = Math.max(2, Math.min(6, os.cpus().length - 1));
  let next = 0;
  await Promise.all(Array.from({ length: conc }, async () => { while (next < jobs.length) await jobs[next++](); }));
}

let hangReproduced = 0, hangExpected = 0;
function checkHang(label, o, expectHang) {
  if (!origPath) return;
  if (expectHang) {
    hangExpected++;
    const hung = o.timedOut;
    if (hung) hangReproduced++;
    ok(hung, `(b) 元実装が打ち切られる（欠陥の再現）: ${label} [timedOut=${o.timedOut} code=${o.code} ms=${o.ms}]`);
    note(`   (b) 元実装: ${hung ? '打ち切り（' + HANG_MS + 'ms で SIGKILL）= 元の欠陥を再現' : '終了してしまった（想定外）'}`);
  } else {
    ok(!o.timedOut && o.code === 0 && o.res, `(b制御) 元実装は終了する: ${label} [timedOut=${o.timedOut} code=${o.code}]`);
    note(`   (b制御) 元実装: ${o.res ? '終了 ' + o.ms + 'ms' : '終了せず（想定外）'}`);
  }
}

note(`== 設定: node ${process.version} / guarded=${guardedPath} / orig=${origPath ?? '(なし: (b) は SKIP)'} / 固まり判定=${HANG_MS}ms`);
note('== (a)(b) 極端な最小距離（自然入力・フラット面・seed 7）');
natural.forEach(([name, extent, layers, hangs], i) => {
  note(`[N${i}] ${name}`);
  const g = R['n' + i + 'g'];
  const okRun = ok(!g.timedOut && g.code === 0 && g.res, `(a) ガード版が終了: ${name} [timedOut=${g.timedOut} code=${g.code} ${g.err}]`);
  if (okRun) {
    const orc = oracleNatural(Mg, extent, layers, 7);
    ok(sameFields(g.res, orc, OFIELDS), `(a) ガード版 = 全点比較オラクル: ${name}`);
    note(`   (a) ガード版: 終了 ${g.ms}ms, 受理 ${g.res.count}, オラクル一致=${sameFields(g.res, orc, OFIELDS)}`);
    if (origPath && !R['n' + i + 'o'].timedOut && R['n' + i + 'o'].res) ok(sameFields(R['n' + i + 'o'].res, g.res, ALL), `(c) 元が終了する帯域ではガード有無で全フィールド一致: ${name}`);
  }
  if (origPath) checkHang(name, R['n' + i + 'o'], hangs);
});

note('== (a)(b) 強制衝突（候補を手で与え、最小距離ルールを実際に発動させる）');
forced.forEach(([name, extent, d, cands, hangs, fire], i) => {
  note(`[F${i}] ${name}  (d=${d}, 候補 ${cands.length})`);
  const g = R['f' + i + 'g'];
  const orc = oracleForced(extent, d, cands);
  const okRun = ok(!g.timedOut && g.code === 0 && g.res, `(a) ガード版が終了: ${name} [timedOut=${g.timedOut} code=${g.code} ${g.err}]`);
  if (okRun) {
    const match = g.res.count === orc.count && g.res.positions === orc.positions && g.res.perLayerAttempts[0] === cands.length;
    ok(match, `(a) ガード版 = 全点比較オラクル（受理数・位置・試行数）: ${name} [module ${g.res.count} / oracle ${orc.count} / 候補 ${cands.length}]`);
    if (fire) ok(orc.count > 0 && orc.count < cands.length, `(a) ルールが実際に発動している（0<受理<候補数）: ${name} [受理 ${orc.count}/${cands.length}]`);
    note(`   (a) ガード版: 終了 ${g.ms}ms, 受理 ${g.res.count}/${cands.length}, オラクル一致=${match}`);
    const o = origPath ? R['f' + i + 'o'] : null;
    if (o && !o.timedOut && o.res) ok(o.res.count === g.res.count && o.res.positions === g.res.positions && o.res.rotations === g.res.rotations, `(c) 元が終了する強制衝突ではガード有無で一致: ${name}`);
  }
  if (origPath) checkHang(name, R['f' + i + 'o'], hangs);
});

note('== (c) 正常な入力（元もガード版も終了。比 >= 25 で専用テストの範囲外）— ガード有無で全フィールド完全一致');
normalBand.forEach(([name, extent, layers, surface, fire], i) => {
  note(`[C${i}] ${name}`);
  const g = R['c' + i + 'g'];
  ok(!g.timedOut && g.code === 0 && g.res, `(c) ガード版が終了: ${name}`);
  if (!origPath || !g.res) return;
  const o = R['c' + i + 'o'];
  ok(!o.timedOut && o.code === 0 && o.res, `(c) 元実装が終了: ${name}`);
  if (!o.res) return;
  const same = sameFields(o.res, g.res, ALL);
  ok(same, `(c) ガード有無で count/positions/normals/scales/rotations/layerIds/perLayer* が完全一致: ${name}`);
  const total = layers.reduce((s, l) => s + l.count, 0), att = g.res.perLayerAttempts.reduce((s, v) => s + v, 0);
  if (fire && surface === 'flat') {
    const orc = oracleNatural(Mg, extent, layers, 11);
    ok(sameFields(g.res, orc, OFIELDS), `(c) ガード版 = 全点比較オラクル: ${name}`);
    ok(att > g.res.count, `(c) ルールが実際に弾いている（試行 ${att} > 受理 ${g.res.count}）: ${name}`);
  }
  note(`   受理 ${g.res.count}/${total}, 試行 ${att}, 完全一致=${same}`);
});

fs.rmSync(tmp, { recursive: true, force: true });
const sec = ((Date.now() - T0) / 1000).toFixed(1);
note('');
note(origPath ? `元実装の打切り再現: ${hangReproduced}/${hangExpected}（打切り = 元の欠陥の再現）` : '元実装なし: (b) は SKIP');
note(`${checks - failures}/${checks} checks passed, ${failures} failed, ${sec}s`);
process.exit(failures ? 1 : 0);
