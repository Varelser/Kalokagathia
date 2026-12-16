#!/usr/bin/env node
// perfect-ts-freelist.test.mjs — テスト強化単位 PERFECT-TS-FREELIST（仮名称）
//
// 目的: lib/freeList.ts の GpuFreeList (Ki-2 GPU free list の CPU
// twin) の振る舞いを固定する新規テスト。変異実測
// (strata-apply-readonly-2) で本モジュールのスコアは 0.219 (7/32)
// で、コンストラクタの検証分岐 (capacity / workgroupSize の境界)、
// gateValues 初期化の境界、heapify の siftDown(0)、isValid の
// 検証分岐、aliveSetSorted、steal 時の release 引数が無検証だった。
// 本テストはそれらを境界値で押さえ、あわせて spawn 順序
// (gateValue 昇順・同点は index 昇順 = parkedTierOrder との一致)、
// 世代つきハンドルの失効、compact の正規順序、間接ディスパッチ
// 引数、syncAliveSet の意味論を通しで固定する。
//
// 仕様の正は実装の現行挙動とモジュール冒頭の契約文。疑問点は
// 直さず実施記録に残す。
//
// Run: node scripts/perfect-ts-freelist.test.mjs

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
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throwsWith = (fn, part) => {
  try { fn(); } catch (e) { return String(e && e.message).includes(part); }
  return false;
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const F = await load('lib/freeList.ts');
const { GpuFreeList, parkedTierOrder } = F;

// ---- コンストラクタ検証: capacity の境界 --------------------------
{
  check('capacity 0 は合法 (空プール)', (() => {
    const p = new GpuFreeList(0);
    return p.capacity === 0 && p.aliveCount === 0 && p.freeCount === 0
      && p.spawn() === null && p.spawnOrStealOldest() === null;
  })());
  check('capacity -1 は invalid capacity で例外',
    throwsWith(() => new GpuFreeList(-1), 'invalid capacity: -1'));
  check('capacity 2.5 は invalid capacity で例外 (整数でない)',
    throwsWith(() => new GpuFreeList(2.5), 'invalid capacity: 2.5'));
  check('capacity NaN は invalid capacity で例外',
    throwsWith(() => new GpuFreeList(NaN), 'invalid capacity'));
}

// ---- コンストラクタ検証: workgroupSize の境界と既定値 -------------
{
  check('workgroupSize の既定は 64', new GpuFreeList(4).workgroupSize === 64);
  check('workgroupSize 0 は例外', throwsWith(
    () => new GpuFreeList(4, { workgroupSize: 0 }), 'invalid workgroupSize: 0'));
  check('workgroupSize -2 は例外', throwsWith(
    () => new GpuFreeList(4, { workgroupSize: -2 }), 'invalid workgroupSize: -2'));
  check('workgroupSize 2.5 は例外 (整数でない)', throwsWith(
    () => new GpuFreeList(4, { workgroupSize: 2.5 }), 'invalid workgroupSize: 2.5'));
  check('workgroupSize 1 は合法', new GpuFreeList(4, { workgroupSize: 1 }).workgroupSize === 1);
  check('workgroupSize 明示値が保たれる', new GpuFreeList(4, { workgroupSize: 32 }).workgroupSize === 32);
  // 既定 64 の観測: alive 65 件で ceil(65/64) = 2 ワークグループ。
  const p = new GpuFreeList(65);
  p.spawnBatch(65);
  check('既定 workgroupSize 64 での間接ディスパッチ (65 件 -> 2)',
    sameJson(p.indirectDispatchArgs(), [2, 1, 1]));
}

// ---- gateValues の初期化 ------------------------------------------
{
  const p = new GpuFreeList(3, { gateValues: [9, 8, 7] });
  check('gateValues[0] も含め全件が写る (初期化は index 0 から)',
    p.gateValues[0] === 9 && p.gateValues[1] === 8 && p.gateValues[2] === 7);
  const short = new GpuFreeList(3, { gateValues: [5] });
  check('gateValues が短い分は index で補われる',
    short.gateValues[0] === 5 && short.gateValues[1] === 1 && short.gateValues[2] === 2);
  const nonFinite = new GpuFreeList(3, { gateValues: [NaN, Infinity, 4] });
  check('gateValues の非有限値は index に落ちる',
    nonFinite.gateValues[0] === 0 && nonFinite.gateValues[1] === 1 && nonFinite.gateValues[2] === 4);
  // length が実要素より短い ArrayLike: 境界は length で決まる
  // (length の外側の要素は読まれず index 補完になる)。
  const understated = { 0: 5, 1: 6, length: 1 };
  const p2 = new GpuFreeList(2, { gateValues: understated });
  check('gateValues の境界は length で決まる (外側は index 補完)',
    p2.gateValues[0] === 5 && p2.gateValues[1] === 1);
  const plain = new GpuFreeList(3);
  check('gateValues 省略時は index そのもの',
    plain.gateValues[0] === 0 && plain.gateValues[1] === 1 && plain.gateValues[2] === 2);
}

// ---- spawn 順序: (gateValue 昇順, 同点は index 昇順) --------------
{
  // heapify で根の siftDown が要る形: gate [3,1,2] の最初の
  // spawn は gate 最小の index 1 でなければならない。
  const p = new GpuFreeList(3, { gateValues: [3, 1, 2] });
  const order = [p.spawn(), p.spawn(), p.spawn()].map((h) => h.index);
  check('spawn 順序は gate 昇順 [1, 2, 0]', sameJson(order, [1, 2, 0]));

  const gates = [2, 0, 2, 0, 1];
  const p2 = new GpuFreeList(5, { gateValues: gates });
  const batch = p2.spawnBatch(5).map((h) => h.index);
  check('spawnBatch の順序は parkedTierOrder と一致 (同点は index 昇順)',
    sameJson(batch, parkedTierOrder(gates)));
  check('parkedTierOrder 自体の固定値', sameJson(parkedTierOrder([2, 0, 2, 0, 1]), [1, 3, 4, 0, 2]));
  check('満杯後の spawn は null', p2.spawn() === null);
  check('spawnBatch は供給で頭打ち (demand 過大)',
    new GpuFreeList(2).spawnBatch(10).length === 2);
  check('spawnBatch(0) は空', sameJson(new GpuFreeList(2).spawnBatch(0), []));
  check('spawnBatch(NaN) は空', sameJson(new GpuFreeList(2).spawnBatch(NaN), []));
  check('spawnBatch(2.9) は floor で 2 件', new GpuFreeList(5).spawnBatch(2.9).length === 2);
  check('spawnBatch のハンドルは全て有効で相異なる', (() => {
    const q = new GpuFreeList(4);
    const hs = q.spawnBatch(4);
    return hs.every((h) => q.isValid(h)) && new Set(hs.map((h) => h.index)).size === 4;
  })());
}

// ---- isValid / isAliveIndex / handleForIndex ----------------------
{
  const p = new GpuFreeList(3);
  const h0 = p.spawn(); // gate = index なので index 0
  check('spawn 直後のハンドルは有効', p.isValid(h0) === true);
  check('isValid(null) は false', p.isValid(null) === false);
  check('isValid(undefined) は false', p.isValid(undefined) === false);
  check('isAliveIndex(0) は alive なら true', p.isAliveIndex(0) === true);
  check('isAliveIndex は free スロットで false', p.isAliveIndex(1) === false);
  check('isAliveIndex は範囲外で false',
    p.isAliveIndex(-1) === false && p.isAliveIndex(3) === false && p.isAliveIndex(1.5) === false);
  check('isValid: index -1 のハンドルは false', p.isValid({ index: -1, generation: 0 }) === false);
  check('isValid: index = capacity のハンドルは false', p.isValid({ index: 3, generation: 0 }) === false);
  check('isValid: index 小数 1.5 のハンドルは false', p.isValid({ index: 1.5, generation: 0 }) === false);
  check('isValid: 世代 -1 のハンドルは false', p.isValid({ index: 0, generation: -1 }) === false);
  check('isValid: 世代 1.5 のハンドルは false', p.isValid({ index: 0, generation: 1.5 }) === false);
  check('isValid: 次世代のハンドルは (まだ) false', p.isValid({ index: 0, generation: 1 }) === false);
  check('isValid: free スロットのハンドルは false', p.isValid({ index: 1, generation: 0 }) === false);
  check('handleForIndex は alive スロットの現ハンドルを返す',
    sameJson(p.handleForIndex(0), { index: 0, generation: 0 }));
  check('handleForIndex は free / 範囲外で null',
    p.handleForIndex(1) === null && p.handleForIndex(9) === null);
}

// ---- despawn と世代 -------------------------------------------------
{
  const p = new GpuFreeList(2);
  const a = p.spawn();
  const b = p.spawn();
  check('despawn は有効なハンドルで true', p.despawn(a) === true);
  check('despawn 済みハンドルは失効する', p.isValid(a) === false);
  check('二重 despawn は false (stale 拒否)', p.despawn(a) === false);
  check('despawn(null) は false', p.despawn(null) === false);
  check('stale 拒否が数えられる (二重 despawn と null で 2 件)', p.totalStaleRejections === 2);
  const a2 = p.spawn();
  check('再確保されたスロットは世代が進む', a2.index === a.index && a2.generation === a.generation + 1);
  check('旧ハンドルでの despawn は新占有者を解放しない',
    p.despawn(a) === false && p.isValid(a2) === true && p.isAliveIndex(a2.index) === true);
  check('他方のハンドルは無傷', p.isValid(b) === true);
  check('totalDespawns は成功分だけ数える', p.totalDespawns === 1);
}

// ---- aliveSetSorted / collectAliveIndices / compact ----------------
{
  const p = new GpuFreeList(5);
  const hs = p.spawnBatch(4); // index 0,1,2,3
  p.despawn(hs[1]);
  check('aliveSetSorted は alive な index の昇順', sameJson(p.aliveSetSorted(), [0, 2, 3]));
  check('aliveCount / freeCount', p.aliveCount === 3 && p.freeCount === 2);
  const n = p.compact();
  check('compact は alive 件数を返す', n === 3);
  check('compact 後の一覧は正規順序 (昇順)',
    sameJson(Array.from(p.collectAliveIndices().slice(0, p.aliveCount)), [0, 2, 3]));
  check('compact を跨いでもハンドルは有効なまま',
    p.isValid(hs[0]) && p.isValid(hs[2]) && p.isValid(hs[3]));
  check('compact は冪等', p.compact() === 3
    && sameJson(Array.from(p.collectAliveIndices().slice(0, p.aliveCount)), [0, 2, 3]));
  check('空プールの aliveSetSorted は空', sameJson(new GpuFreeList(3).aliveSetSorted(), []));
}

// ---- spawnOrStealOldest --------------------------------------------
{
  const p = new GpuFreeList(2);
  const a = p.spawn();
  const b = p.spawn();
  const c = p.spawnOrStealOldest();
  check('steal は最古のスロットを奪う', c !== null && c.index === a.index);
  check('steal で旧ハンドルは失効し新ハンドルが有効',
    p.isValid(a) === false && p.isValid(c) === true && p.isValid(b) === true);
  check('steal 後も free は 0 のまま (奪った枠は free に戻らない)',
    p.freeCount === 0 && p.aliveCount === 2 && p.spawn() === null);
  check('totalSteals が数えられる', p.totalSteals === 1);

  // birth 順: 後から空きを埋めたスロットは若いので奪われない。
  const q = new GpuFreeList(3);
  const q1 = q.spawn();
  const q2 = q.spawn();
  const _q3 = q.spawn();
  q.despawn(q2);
  const q4 = q.spawn(); // q2 の枠を再利用 (birth は最後)
  const stolen = q.spawnOrStealOldest();
  check('steal の対象は再利用枠でなく最古の birth', stolen.index === q1.index && q.isValid(q4) === true);
  check('空きがある時は steal せず通常 spawn', (() => {
    const r = new GpuFreeList(2);
    const h = r.spawnOrStealOldest();
    return h !== null && r.totalSteals === 0;
  })());
}

// ---- indirectDispatchArgs / Buffer ---------------------------------
{
  const p = new GpuFreeList(200, { workgroupSize: 64 });
  check('alive 0 件は [0,1,1]', sameJson(p.indirectDispatchArgs(), [0, 1, 1]));
  p.spawnBatch(64);
  check('alive 64 件は [1,1,1]', sameJson(p.indirectDispatchArgs(), [1, 1, 1]));
  p.spawn();
  check('alive 65 件は [2,1,1]', sameJson(p.indirectDispatchArgs(), [2, 1, 1]));
  check('明示 workgroupSize 32 では ceil(65/32) = 3', sameJson(p.indirectDispatchArgs(32), [3, 1, 1]));
  check('indirectDispatchArgs(0) は例外',
    throwsWith(() => p.indirectDispatchArgs(0), 'invalid workgroupSize: 0'));
  check('indirectDispatchArgs(2.5) は例外',
    throwsWith(() => p.indirectDispatchArgs(2.5), 'invalid workgroupSize: 2.5'));
  const buf1 = p.indirectDispatchBuffer();
  check('Buffer は Uint32Array で同じ値', buf1 instanceof Uint32Array && sameJson(Array.from(buf1), [2, 1, 1]));
  buf1[0] = 99;
  check('Buffer は呼び出しごとに新しい配列', p.indirectDispatchBuffer()[0] === 2);
}

// ---- syncAliveSet ----------------------------------------------------
{
  const p = new GpuFreeList(5);
  const first = p.syncAliveSet([0, 2]);
  check('sync: 初回は全件 spawn', first.spawned.length === 2 && first.despawned.length === 0);
  const h2 = first.spawned.find((h) => h.index === 2);
  const second = p.syncAliveSet([2, 3, 3, 99, -1]);
  check('sync: 重複と範囲外は無視される', second.spawned.length === 1 && second.spawned[0].index === 3);
  check('sync: 外れたスロットは despawn される', sameJson(second.despawned, [0]));
  check('sync: alive 集合が目標と一致', sameJson(p.aliveSetSorted(), [2, 3]));
  check('sync: 継続スロットのハンドルは有効なまま', p.isValid(h2) === true);
  const third = p.syncAliveSet([4, 0], 1);
  check('sync: count 引数は先頭 count 件だけを見る',
    sameJson(p.aliveSetSorted(), [4]) && third.spawned.length === 1);
  const snap = p.snapshot();
  check('snapshot はコピー (書き換えても本体に影響しない)', (() => {
    snap.alive[4] = 0;
    return p.isAliveIndex(4) === true;
  })());
  check('snapshot の中身は現状態と一致', (() => {
    const s2 = p.snapshot();
    return s2.alive[4] === 1 && s2.generations[4] === p.generations[4];
  })());
}

// ---- 決定的であること -------------------------------------------------
{
  const seq = (seed) => {
    let a = seed >>> 0;
    const rnd = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const p = new GpuFreeList(16, { gateValues: Array.from({ length: 16 }, (_, i) => (i * 7) % 5) });
    const live = [];
    const trace = [];
    for (let step = 0; step < 200; step++) {
      const r = rnd();
      if (r < 0.45) {
        const h = p.spawn();
        if (h) { live.push(h); trace.push(`s${h.index}:${h.generation}`); }
      } else if (r < 0.8 && live.length > 0) {
        const i = Math.floor(rnd() * live.length);
        const [h] = live.splice(i, 1);
        trace.push(`d${h.index}:${p.despawn(h)}`);
      } else if (r < 0.9) {
        const h = p.spawnOrStealOldest();
        if (h) { live.push(h); trace.push(`t${h.index}:${h.generation}`); }
      } else {
        trace.push(`c${p.compact()}`);
      }
    }
    trace.push(JSON.stringify(p.aliveSetSorted()));
    return trace.join('|');
  };
  check('同一操作列は同一ハンドル列を生む (決定的)', seq(1234) === seq(1234));
  check('操作列の最後で alive 件数と一覧が整合する', (() => {
    const p = new GpuFreeList(4);
    const hs = p.spawnBatch(4);
    p.despawn(hs[0]);
    return p.compact() === p.aliveCount && p.aliveCount === 3;
  })());
}

// ---- summary ------------------------------------------------------
if (failures > 0) {
  console.error(`perfect-ts-freelist: ${checks - failures}/${checks} checks passed, ${failures} FAILED`);
  process.exit(1);
}
console.log(`perfect-ts-freelist: ${checks}/${checks} checks passed`);
console.log('ALL PASS');
