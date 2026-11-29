/**
 * ki3-attrview テスト (node の型ストリップで直接実行する)
 *   node attrView.test.ts
 * 期待値は全て手計算で置いた固定値 (実装の出力を写していない)。
 */
import assert from 'node:assert/strict';
import {
  buildAttrTable,
  tableFromLastBake,
  columnStats,
  allColumnStats,
  sortRowIndices,
  filterRowIndices,
  buildView,
  heatmapMatrix,
  rowValues,
} from '../lib/attrView.ts';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
function approx(actual: number | null, expected: number, eps = 1e-12): void {
  assert.ok(actual !== null && Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);
}

/**
 * 合成ベイク (橋の形: texSize=2 → 4粒子 × 4スロット、インターリーブ)
 *   粒子0: a=0,    b=1,   c=0.5, d=2
 *   粒子1: a=0.25, b=NaN, c=0.5, d=2
 *   粒子2: a=0.5,  b=3,   c=0.5, d=2
 *   粒子3: a=1,    b=2,   c=0.5, d=2
 */
const bakeData = new Float32Array([
  0, 1, 0.5, 2,
  0.25, NaN, 0.5, 2,
  0.5, 3, 0.5, 2,
  1, 2, 0.5, 2,
]);
const bakeSnapshot = new Float32Array(bakeData);
const table = buildAttrTable({ data: bakeData, texSize: 2, slotNames: ['a', 'b', 'c', 'd'] });

test('表データ化: 形と列優先への分解が正しい', () => {
  assert.equal(table.count, 4);
  assert.deepEqual(table.slotNames, ['a', 'b', 'c', 'd']);
  assert.deepEqual([...table.columns[0]], [0, 0.25, 0.5, 1]);
  assert.deepEqual([...table.columns[2]], [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(rowValues(table, 2), [0.5, 3, 0.5, 2]);
  assert.deepEqual(rowValues(table, 1), [0.25, null, 0.5, 2]); // NaN は欠損=null
});

test('入力配列を変更しない', () => {
  assert.equal(bakeData.length, bakeSnapshot.length);
  for (let i = 0; i < bakeData.length; i++) {
    assert.ok(Object.is(bakeData[i], bakeSnapshot[i]), `index ${i} changed`);
  }
  assert.ok(Number.isNaN(bakeData[5])); // 粒子1の b (1*4+1)
});

test('統計 a列: min/max/平均/中央値が手計算と一致', () => {
  const st = columnStats(table, 0, 4);
  assert.equal(st.valid, 4);
  assert.equal(st.missing, 0);
  approx(st.min, 0);
  approx(st.max, 1);
  approx(st.mean, 0.4375); // (0+0.25+0.5+1)/4
  approx(st.median, 0.375); // (0.25+0.5)/2
});

test('統計 a列: ヒストグラム (4ビン、右端は最終ビン)', () => {
  const st = columnStats(table, 0, 4);
  assert.deepEqual(st.histogram.counts, [1, 1, 1, 1]);
  assert.equal(st.histogram.edges.length, 5);
  approx(st.histogram.edges[1], 0.25);
});

test('統計 b列: NaN を除外し valid/missing を数える', () => {
  const st = columnStats(table, 1, 2);
  assert.equal(st.valid, 3);
  assert.equal(st.missing, 1);
  approx(st.min, 1);
  approx(st.max, 3);
  approx(st.mean, 2); // (1+3+2)/3
  approx(st.median, 2); // ソート後 [1,2,3] の中央
  assert.deepEqual(st.histogram.counts, [1, 2]); // [1,2):{1} / [2,3]:{2,3}
});

test('統計 c列: 定数列は min=max、ヒストグラムは1ビン全件', () => {
  const st = columnStats(table, 2);
  approx(st.min, 0.5);
  approx(st.max, 0.5);
  approx(st.mean, 0.5);
  approx(st.median, 0.5);
  assert.deepEqual(st.histogram.counts, [4]);
});

test('ソート: 昇順/降順、欠損は方向によらず常に最後、安定', () => {
  assert.deepEqual(sortRowIndices(table, { slot: 0, direction: 'asc' }), [0, 1, 2, 3]);
  assert.deepEqual(sortRowIndices(table, { slot: 0, direction: 'desc' }), [3, 2, 1, 0]);
  assert.deepEqual(sortRowIndices(table, { slot: 1, direction: 'asc' }), [0, 3, 2, 1]); // 1,2,3,欠損
  assert.deepEqual(sortRowIndices(table, { slot: 1, direction: 'desc' }), [2, 3, 0, 1]); // 3,2,1,欠損
  assert.deepEqual(sortRowIndices(table, { slot: 2, direction: 'asc' }), [0, 1, 2, 3]); // 全同値は元順
});

test('フィルタ: 数値比較は欠損を落とし、between は両端含む', () => {
  assert.deepEqual(filterRowIndices(table, [{ slot: 1, op: 'gt', value: 1.5 }]), [2, 3]);
  assert.deepEqual(filterRowIndices(table, [{ slot: 0, op: 'between', value: 0.25, value2: 0.5 }]), [1, 2]);
  assert.deepEqual(filterRowIndices(table, [{ slot: 1, op: 'missing' }]), [1]);
  assert.deepEqual(filterRowIndices(table, [{ slot: 1, op: 'present' }]), [0, 2, 3]);
  assert.deepEqual(
    filterRowIndices(table, [
      { slot: 0, op: 'gte', value: 0.25 },
      { slot: 1, op: 'present' },
    ]),
    [2, 3], // AND: 粒子1は a は通るが b が欠損
  );
});

test('buildView: フィルタ→ソート→limit の順で実体化', () => {
  const view = buildView(table, {
    filters: [{ slot: 1, op: 'present' }],
    sort: { slot: 1, direction: 'desc' },
    limit: 2,
  });
  assert.deepEqual(view.map((r) => r.index), [2, 3]);
  assert.deepEqual(view[0].values, [0.5, 3, 0.5, 2]);
});

test('ヒートマップ (列ごと正規化): 欠損は NaN、定数列は 0.5', () => {
  const hm = heatmapMatrix(table, 'column');
  const at = (i: number, s: number) => hm.values[i * hm.slotCount + s];
  approx(at(0, 0), 0);
  approx(at(3, 0), 1);
  approx(at(2, 1), 1); // b の max
  approx(at(3, 1), 0.5); // (2-1)/(3-1)
  assert.ok(Number.isNaN(at(1, 1))); // 欠損は NaN のまま
  approx(at(0, 2), 0.5); // 定数列 c
  approx(at(0, 3), 0.5); // 定数列 d
});

test('ヒートマップ (全体正規化): 全列共通の min=0 / max=3', () => {
  const hm = heatmapMatrix(table, 'global');
  const at = (i: number, s: number) => hm.values[i * hm.slotCount + s];
  // 行列は Float32Array で返すため float32 精度 (約1e-8) を許容する
  approx(at(3, 0), 1 / 3, 1e-6);
  approx(at(0, 3), 2 / 3, 1e-6);
  approx(at(0, 2), 0.5 / 3, 1e-6);
  approx(at(2, 1), 1, 1e-6);
});

test('拡張スロット: extData を足すと 8 スロット方向へ広がる (ここでは2本追加)', () => {
  const ext = new Float32Array([
    10, 100,
    20, 200,
    30, 300,
    40, 400,
  ]);
  const t8 = buildAttrTable({
    data: bakeData, texSize: 2, slotNames: ['a', 'b', 'c', 'd'],
    extData: ext, extSlotNames: ['i', 'j'],
  });
  assert.deepEqual(t8.slotNames, ['a', 'b', 'c', 'd', 'i', 'j']);
  const st = columnStats(t8, 4);
  approx(st.mean, 25);
  approx(st.median, 25);
});

test('全欠損列と Infinity: 統計は null、ヒストグラム空、Infinity は欠損扱い', () => {
  const t = buildAttrTable({
    data: new Float32Array([NaN, Infinity, NaN, 5]),
    count: 2,
    slotNames: ['x', 'y'],
  });
  const sx = columnStats(t, 0);
  assert.equal(sx.valid, 0);
  assert.equal(sx.missing, 2);
  assert.equal(sx.min, null);
  assert.equal(sx.mean, null);
  assert.deepEqual(sx.histogram.counts, []);
  const sy = columnStats(t, 1); // [Infinity, 5] → 有効は 5 のみ
  assert.equal(sy.valid, 1);
  assert.equal(sy.missing, 1);
  approx(sy.min, 5);
  approx(sy.max, 5);
  const hm = heatmapMatrix(t, 'column');
  assert.ok(Number.isNaN(hm.values[0])); // x列は全 NaN
  approx(hm.values[1 * 2 + 1], 0.5); // y列の有効値 (定数列扱い)
});

test('橋の入口: null ベイクは null、実ベイクは表になる', () => {
  assert.equal(tableFromLastBake(null, ['a', 'b', 'c', 'd']), null);
  const t = tableFromLastBake({ data: bakeData, texSize: 2 }, ['a', 'b', 'c', 'd']);
  assert.ok(t !== null && t.count === 4);
});

test('allColumnStats: 全列ぶん返る', () => {
  const all = allColumnStats(table, 4);
  assert.equal(all.length, 4);
  assert.deepEqual(all.map((s) => s.name), ['a', 'b', 'c', 'd']);
});

test('異常系: 長さ不足と範囲外スロットは例外', () => {
  assert.throws(() => buildAttrTable({ data: new Float32Array(3), texSize: 2, slotNames: ['a', 'b', 'c', 'd'] }));
  assert.throws(() => columnStats(table, 9));
  assert.throws(() => sortRowIndices(table, { slot: -1, direction: 'asc' }));
});

console.log(`\nPASS: ${passed} tests`);
