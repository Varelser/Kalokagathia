import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateCells,
  normalizeDefinition,
  expandRangeAxis,
  buildCellConfig,
  buildResultGrid,
  cellRng,
  WedgeQueue,
  type WedgeDefinition,
  type WedgeParamSpec,
  type WedgeSpecLookup,
} from '../lib/wedge.ts';

// 製品 lib/aiControlCatalog.ts の AiParamSpec と同形の最小 lookup (実値の形の鏡像)
const SPECS: WedgeParamSpec[] = [
  { key: 'baseSize', kind: 'number', min: 0.1, max: 2, step: 0.05 },
  { key: 'layer1Count', kind: 'number', min: 100, max: 5000, step: 100 },
  { key: 'depthFogEnabled', kind: 'boolean' },
  { key: 'particleColor', kind: 'enum', values: ['white', 'black'] },
];
const LOOKUP: WedgeSpecLookup = new Map(SPECS.map((s) => [s.key, s]));

const DEF: WedgeDefinition = {
  baseSeed: 1234,
  axes: [
    { key: 'baseSize', values: [0.5, 1.0, 1.5] },
    { key: 'layer1Count', values: [1000, 2000] },
  ],
};

test('直積の件数と決定的順序 (先頭軸が遅く変わる row-major)', () => {
  const cells = generateCells(DEF, LOOKUP);
  assert.equal(cells.length, 6);
  assert.deepEqual(
    cells.map((c) => [c.values.baseSize, c.values.layer1Count]),
    [
      [0.5, 1000],
      [0.5, 2000],
      [1.0, 1000],
      [1.0, 2000],
      [1.5, 1000],
      [1.5, 2000],
    ],
  );
  assert.deepEqual(cells.map((c) => c.index), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(cells[3].coords, [1, 1]);
});

test('同じ定義からは同じセル集合・同じ seed 列 (再現性)', () => {
  const a = generateCells(DEF, LOOKUP);
  const b = generateCells(DEF, LOOKUP);
  assert.deepEqual(a, b);
  assert.deepEqual(a.map((c) => c.seed), b.map((c) => c.seed));
  // seed はセルごとに相異なる
  assert.equal(new Set(a.map((c) => c.seed)).size, a.length);
  // baseSeed が変われば seed 列が変わる
  const c = generateCells({ ...DEF, baseSeed: 999 }, LOOKUP);
  assert.notDeepEqual(a.map((x) => x.seed), c.map((x) => x.seed));
  // cellRng も再現可能
  const r1 = cellRng(a[0]);
  const r2 = cellRng(b[0]);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);
});

test('1軸と enum / boolean 軸、範囲形の展開と step 吸着', () => {
  const one = generateCells({ baseSeed: 7, axes: [{ key: 'particleColor', values: ['white', 'black'] }] }, LOOKUP);
  assert.equal(one.length, 2);
  const range = expandRangeAxis({ key: 'baseSize', from: 0.5, to: 1.0, step: 0.25 }, LOOKUP.get('baseSize'));
  assert.deepEqual(range, [0.5, 0.75, 1]);
  // カタログ範囲外はクランプ+吸着される (validateAiPatch の流儀)
  const { axes } = normalizeDefinition(
    { baseSeed: 1, axes: [{ key: 'baseSize', values: [0.53, 99] }] },
    LOOKUP,
  );
  assert.deepEqual(axes[0].values, [0.55, 2]);
  assert.throws(() => generateCells({ baseSeed: 1, axes: [{ key: 'nope', values: [1] }] }, LOOKUP), /カタログにない/);
  assert.throws(
    () => generateCells({ baseSeed: 1, axes: [{ key: 'particleColor', values: ['red'] }] }, LOOKUP),
    /選択肢にない/,
  );
  assert.throws(
    () =>
      generateCells(
        { baseSeed: 1, axes: [{ key: 'baseSize', values: [1] }, { key: 'baseSize', values: [2] }] },
        LOOKUP,
      ),
    /重複/,
  );
});

test('buildCellConfig は base を変更せず patch を適用する', () => {
  const base = { baseSize: 0.5, layer1Count: 500, other: 'keep' };
  const cells = generateCells(DEF, LOOKUP);
  const cfg = buildCellConfig(base, cells[5]);
  assert.deepEqual(cfg, { baseSize: 1.5, layer1Count: 2000, other: 'keep' });
  assert.equal(base.baseSize, 0.5);
});

test('キュー: 中断後に再開しても残セルが欠けず、二重実行もない', async () => {
  const cells = generateCells(DEF, LOOKUP);
  const executed: number[] = [];
  let queue: WedgeQueue;
  queue = new WedgeQueue(cells, async (cell) => {
    executed.push(cell.index);
    if (executed.length === 2) queue.cancel(); // 2セル完了時点で中断要求
    return { score: cell.index * 10 };
  });
  const stopped = await queue.start();
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.done, 2);
  assert.equal(stopped.pending, 4);

  const finished = await queue.resume();
  assert.equal(finished.state, 'finished');
  assert.equal(finished.done, 6);
  assert.equal(finished.pending, 0);
  // 全セルがちょうど1回ずつ、順序どおり実行された
  assert.deepEqual(executed, [0, 1, 2, 3, 4, 5]);
});

test('キュー: 失敗セルは隔離され、後続は続行する。retryFailed で再実行できる', async () => {
  const cells = generateCells(DEF, LOOKUP);
  let failCell2 = true;
  const queue = new WedgeQueue(cells, async (cell) => {
    if (cell.index === 2 && failCell2) throw new Error('render boom');
    return { score: cell.index };
  });
  const snap = await queue.start();
  assert.equal(snap.state, 'finished');
  assert.equal(snap.done, 5);
  assert.equal(snap.failed, 1);
  assert.equal(queue.resultFor(2)?.error, 'render boom');
  // 失敗の後ろのセルも実行されている (隔離の確認)
  assert.equal(queue.resultFor(5)?.status, 'done');

  failCell2 = false;
  assert.equal(queue.retryFailed(), 1);
  const snap2 = await queue.resume();
  assert.equal(snap2.done, 6);
  assert.equal(snap2.failed, 0);
});

test('結果グリッド: セル×指標の表データが決定的に組まれる', async () => {
  const cells = generateCells(DEF, LOOKUP);
  const queue = new WedgeQueue(cells, async (cell) => ({ mean: cell.index, fps: 60 - cell.index }));
  const snap = await queue.start();
  const grid = buildResultGrid(cells, snap.results);
  assert.deepEqual(grid.columns, ['baseSize', 'layer1Count', 'seed', 'status', 'mean', 'fps']);
  assert.equal(grid.rows.length, 6);
  assert.equal(grid.rows[3].baseSize, 1.0);
  assert.equal(grid.rows[3].layer1Count, 2000);
  assert.equal(grid.rows[3].mean, 3);
  assert.equal(grid.rows[3].status, 'done');
  // 同じ入力からは同じグリッド
  assert.deepEqual(buildResultGrid(cells, snap.results), grid);
});
