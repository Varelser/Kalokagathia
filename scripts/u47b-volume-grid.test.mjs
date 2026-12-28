#!/usr/bin/env node
// u47b-volume-grid.test.mjs — U4-7b（ボクセル煙・炎 V12、RealFlow §4 Hybrido Mesh）
//
// 保持（lib/volumeGrid.ts）、Phlox アトラスからの取り出し（lib/pyroVolumeGrid.ts）、
// grid-package-v1 の書き出し・読み戻し（lib/volumeGridExchange.ts）、メッシュ用途。
// 線 L1〜L5 は実測前に仮登録した値（U47B-LINES-PREREG.md）。
//
// Run: node scripts/u47b-volume-grid.test.mjs

import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const out = await build({
  stdin: {
    contents: `
      export * from './lib/volumeField.ts';
      export * from './lib/volumeGrid.ts';
      export * from './lib/volumeGridExchange.ts';
      export * from './lib/pyroVolumeGrid.ts';
      export * from './lib/pyroGrid.ts';
      export * from './lib/stateCacheGridPackage.ts';
      export { buildDensityField, extractIsosurface, buildObjFromMesh } from './lib/stateCacheSkinning.ts';
      export { capturePyroVolume } from './components/pyroVolumeCapture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
});
const tmp = mkdtempSync(join(tmpdir(), 'u47b-'));
writeFileSync(join(tmp, 'bundle.mjs'), out.outputFiles[0].text);
const M = await import(pathToFileURL(join(tmp, 'bundle.mjs')).href);
rmSync(tmp, { recursive: true });

const must = (r) => { if (!r.ok) throw new Error(r.error); return r.value; };
const bitDiffs = (a, b) => {
  if (a.length !== b.length) return Infinity;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  let n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
  return n;
};
const AT = { valuePosition: 'cell-center' };
const maxAbs = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const maxDiff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
const L3 = (ref) => (2 ** -23 + 1e-12) * maxAbs(ref);

// ---- 参照の煙・炎: 世界座標のガウス形（場ごとに中心・幅・高さが違う）
const HALF = 150;
const SHAPES = {
  density: { c: [0, -40, 10], s: 45, a: 1.7 },
  temperature: { c: [5, -60, 0], s: 38, a: 3.1 },
  fuel: { c: [-8, -80, 4], s: 34, a: 0.9 },
  vx: { c: [20, 0, 0], s: 50, a: 12 },
  vy: { c: [0, -30, 0], s: 55, a: 60 },
  vz: { c: [0, 10, -25], s: 48, a: -9 },
};
const gauss = ({ c, s, a }, x, y, z) =>
  a * Math.exp(-((x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2) / (2 * s * s));
const CHANNELS = { scalar: ['density', 'temperature', 'fuel'], velocity: ['vx', 'vy', 'vz'] };

// 製品のシェーダと同じ対応（pyroGridCellUv）でアトラスへ置く。取り出し側の
// 計算を写さないので、向き・タイル順の取り違えはここで出る。
const atlas = (n, names) => {
  const size = M.pyroGridAtlasSize(n);
  const buf = new Float32Array(size.width * size.height * 4).fill(-777);
  const cell = (2 * HALF) / n;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const { u, v } = M.pyroGridCellUv(n, { x, y, z });
    const px = Math.floor(u * size.width);
    const py = Math.floor(v * size.height);
    const w = [x, y, z].map((i) => -HALF + (i + 0.5) * cell);
    names.forEach((name, k) => { buf[(py * size.width + px) * 4 + k] = gauss(SHAPES[name], ...w); });
  }
  return buf;
};
const pyroRead = (n) => ({
  resolution: n, scalar: atlas(n, CHANNELS.scalar), velocity: atlas(n, CHANNELS.velocity),
  halfExtent: HALF, step: 42, timeSeconds: 0.7,
});

console.log('== 1. 取り出しと保持 ==');
const grids = {};
for (const n of M.PYRO_GRID_RESOLUTIONS) {
  const grid = must(M.volumeGridFromPyroAtlases(pyroRead(n)));
  grids[n] = grid;
  const cell = (2 * HALF) / n;
  let bad = 0;
  const rho = grid.channels.density.components[0];
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const w = [x, y, z].map((i) => grid.indexOriginWorld[0] + grid.spacing * i);
    if ([x, y, z].some((i, k) => Math.abs(M.volumeSampleWorld(rho, k, i) - w[k]) > 1e-9)) bad++;
    const p = M.pyroGridCellOfWorld({ x: w[0], y: w[1], z: w[2] }, HALF, n);
    if (Math.abs(p.x - x) + Math.abs(p.y - y) + Math.abs(p.z - z) > 1e-9) bad++;
    const c = [x, y, z].map((i) => -HALF + (i + 0.5) * cell);
    const i = x + n * (y + n * z);
    if (grid.channels.density.components[0].values[i] !== Math.fround(gauss(SHAPES.density, ...c))) bad++;
    if (grid.channels.velocity.components[2].values[i] !== Math.fround(gauss(SHAPES.vz, ...c))) bad++;
  }
  check(`${n}³: 値と世界座標が全マスで一致`, bad === 0, `不一致 ${bad}`);
}
{
  const g = grids[32];
  check('V12 の必須4場が揃う', M.missingV12Channels(g).length === 0);
  check('所有情報: 座標単位・背景値・有効領域・時刻・世代・生成元・値位置',
    g.coordinateUnit === 'world' && g.time.timeSeconds === 0.7 && g.time.generation === 42
    && g.source.system === 'phlox-grid'
    && Object.values(g.channels).every((f) => f.components.every((c) => c.background === 0 && c.valuePosition === 'cell-center')
      && f.activeRegion && f.unit));
  const src = new Float32Array([0, 0, 0, 5, 0, 0, 0, 0]);
  const one = must(M.createVolumeGrid({
    dims: [2, 2, 2], indexMin: [10, 20, 30], spacing: 1, indexOriginWorld: [0, 0, 0],
    coordinateUnit: 'world', time: { frameIndex: 0, timeSeconds: null, generation: null },
    source: { system: 'test', detail: '' },
    channels: [{ name: 'density', unit: 'u', valuePosition: 'node', components: [src] }],
  }));
  src.fill(9);
  check('値は複製で、元の変更に影響されない', one.channels.density.components[0].values[3] === 5
    && one.channels.density.components[0].values[0] === 0);
  check('有効領域は背景値と異なるマスの範囲',
    JSON.stringify(one.channels.density.activeRegion) === JSON.stringify({ min: [11, 21, 30], max: [11, 21, 30] }));
  const base = { ...one, channels: [{ name: 'density', unit: 'u', valuePosition: 'node', components: [new Float32Array(8)] }] };
  const refused = (patch) => !M.createVolumeGrid({ ...base, ...patch }).ok;
  check('不正な格子は明示拒否（寸法・間隔・要素数・NaN・成分数・重複・場なし）',
    refused({ dims: [2, 2, 0] }) && refused({ spacing: 0 }) && refused({ dims: [3, 2, 2] })
    && refused({ channels: [{ ...base.channels[0], components: [new Float32Array(8).fill(NaN)] }] })
    && refused({ channels: [{ ...base.channels[0], name: 'velocity' }] })
    && refused({ channels: [base.channels[0], base.channels[0]] }) && refused({ channels: [] }));
}

console.log('== 2. 要求の受け渡しと GPU 取り出しの配線（描画器は代役） ==');
{
  const n = 32;
  const read = pyroRead(n);
  const size = M.pyroGridAtlasSize(n);
  const tex = (name, data) => ({ name, data });
  const targets = {
    resolution: n, atlasWidth: size.width, atlasHeight: size.height, framesStepped: 7, velPingIsA: false,
    velA: tex('velA', new Float32Array(read.velocity.length).fill(1)), velB: tex('velB', read.velocity),
    scalarA: tex('scalarA', read.scalar), scalarB: tex('scalarB', new Float32Array(read.scalar.length).fill(2)),
  };
  let reads = [];
  const gl = { readRenderTargetPixels: (t, x, y, w, h, buf) => { reads.push(t.name); buf.set(t.data); } };
  const serve = (t) => M.servePyroVolumeRequests(() => M.capturePyroVolume(gl, t, { halfExtent: HALF, timeSeconds: 1 }));
  serve(targets);
  check('要求が無いフレームでは GPU を読まない', reads.length === 0);
  const asked = M.requestPyroVolume(1000);
  serve(targets);
  const got = must(await asked);
  check('要求1回につき現在側の2枚だけを読む', reads.join() === 'scalarA,velB', reads.join());
  check('取り出した場が一致', bitDiffs(got.channels.velocity.components[1].values, grids[n].channels.velocity.components[1].values) === 0
    && got.time.frameIndex === 7);
  reads = [];
  serve(targets);
  check('応答後のフレームでは読まない', reads.length === 0);
  const idle = M.requestPyroVolume(1000);
  serve(null);
  check('グリッドが無ければ理由つきで失敗', !(await idle).ok);
  const stopped = await M.requestPyroVolume(20);
  check('フレームが進まなければ時間切れで失敗', !stopped.ok, stopped.error);
}

console.log('== 3. 往復: 無損失の経路（L1 = ビット完全一致） ==');
for (const n of M.PYRO_GRID_RESOLUTIONS) {
  const pkg = must(M.encodeGridPackage(grids[n]));
  const back = must(M.volumeGridFromGridPackage(JSON.parse(JSON.stringify(pkg.manifest)), pkg.files, AT));
  const b = back.grid;
  const diffs = {};
  for (const name of ['density', 'temperature', 'fuel']) {
    diffs[name] = bitDiffs(grids[n].channels[name].components[0].values, b.channels[name].components[0].values);
  }
  // 速度は書き出し時に cells/s → world/s へ換算される。無損失なのは換算後の値から先。
  diffs.velocity = [0, 1, 2].reduce((sum, k) => sum + bitDiffs(
    new Float32Array(pkg.files[`f0042_velocity_${'xyz'[k]}.f32`].buffer), b.channels.velocity.components[k].values), 0);
  check(`L1 ${n}³: 差のある要素`, Object.values(diffs).every((d) => d === 0), JSON.stringify(diffs));
  check(`${n}³: 座標が一致`, ['dims', 'indexMin', 'spacing', 'indexOriginWorld']
    .every((k) => JSON.stringify(b[k]) === JSON.stringify(grids[n][k])));
  // 換算の記録（L3）: world/s を cells/s へ戻した差
  let worst = 0;
  let ok = true;
  for (let k = 0; k < 3; k++) {
    const ref = grids[n].channels.velocity.components[k].values;
    const d = maxDiff(ref, b.channels.velocity.components[k].values.map((v) => v / grids[n].spacing));
    worst = Math.max(worst, d / maxAbs(ref));
    ok &&= d <= L3(ref);
  }
  check(`L3 ${n}³: 速度の単位換算の往復`, ok && pkg.report.conversions.length === 1, `最大差/M=${worst.toExponential(3)}`);
}
{
  // 立方体でない・原点が偏った格子でも、保持の往復は値が変わらない
  const dims = [3, 4, 5];
  const values = Float32Array.from({ length: 60 }, (_, i) => Math.fround(Math.sin(i) * 1e-3 + i));
  const g = must(M.createVolumeGrid({
    dims, indexMin: [-2, 7, 0], spacing: 0.1, indexOriginWorld: [1, 2, 3], coordinateUnit: 'world',
    time: { frameIndex: 5, timeSeconds: 0.25, generation: 9 }, source: { system: 'test', detail: 'd' },
    channels: [
      { name: 'density', unit: 'u', valuePosition: 'node', background: [0.5], components: [values] },
      { name: 'sdf', unit: 'world', valuePosition: 'node', background: [3], components: [values.map((v) => -v)] },
    ],
  }));
  const pkg = must(M.encodeGridPackage(g));
  const b = must(M.volumeGridFromGridPackage(pkg.manifest, pkg.files, AT)).grid;
  check('L1 非立方体＋sdf: 差のある要素', bitDiffs(values, b.channels.density.components[0].values) === 0
    && bitDiffs(g.channels.sdf.components[0].values, b.channels.sdf.components[0].values) === 0
    && ['dims', 'indexMin', 'spacing', 'indexOriginWorld'].every((k) => JSON.stringify(b[k]) === JSON.stringify(g[k])));
  check('sdf は種別を保ち、V12 の必須場に数えない', b.channels.sdf.components[0].kind === 'distance'
    && !M.V12_REQUIRED_CHANNELS.includes('sdf'));
  const df = M.densityFieldFromGridPackage(pkg.manifest, 5, pkg.files['f0005_density.f32']);
  check('DensityField 用読み手は同じ package を明示拒否（既存の挙動のまま）', !df.ok, df.ok ? '' : df.error);

  console.log('== 4. 運べない情報の一覧 ==');
  const nc = pkg.report.notCarried;
  const find = (item, field = null) => nc.find((n) => n.item === item && n.field === field);
  check('背景値・有効領域・単位・値位置を場ごとに、値つきで報告',
    ['density', 'sdf'].every((f) => ['background', 'activeRegion', 'unit', 'valuePosition']
      .every((item) => find(item, f)?.status === 'dropped'))
    && find('background', 'density').value[0] === 0.5
    && find('background', 'density').note.includes('元の背景値と異なる'));
  check('時刻・世代・生成元・座標単位を値つきで報告',
    find('time').value === 0.25 && find('generation').value === 9 && find('source').value.system === 'test'
    && find('coordinateUnit').value === 'world');
  check('疎構造・非対角変換・任意メタデータは「保持側に無い」と区別して報告',
    ['sparseTopology', 'nonDiagonalTransform', 'gridMetadata'].every((i) => find(i)?.status === 'not-held'));
  check('足りない V12 の場を報告', pkg.report.missingV12Fields.join() === 'temperature,fuel,velocity');
  const allowed = { root: ['format', 'box', 'transform', 'grids', 'unmappedGrids', 'frames'] };
  check('manifest は v1 のまま（v1 外の欄なし）', M.unknownGridPackageKeys(pkg.manifest).length === 0
    && Object.keys(pkg.manifest).every((k) => allowed.root.includes(k)));
  const odd = M.encodeGridPackage({ ...g, channels: { velocity: { ...g.channels.density, name: 'velocity', unit: '?', components: new Array(3).fill(g.channels.density.components[0]) } } });
  check('換算できない速度の単位は明示拒否', !odd.ok);
}

console.log('== 5. 読み戻しで未知の欄を検知 ==');
{
  const pkg = must(M.encodeGridPackage(grids[32]));
  const m = JSON.parse(JSON.stringify(pkg.manifest));
  m.background = { density: 0.1 };
  m.transform.rotation = [1, 0, 0];
  m.frames[0].time = 1.5;
  m.grids[0].creator = 'x';
  m.grids.push({ name: 'color', valueType: 'vec3s' }, { name: 'mask', deferred: 'bool grid' });
  m.unmappedGrids.push('color');
  m.frames[0].files.extra = 'f0042_extra.f32';
  delete m.frames[0].files.velocity_z;
  const r = must(M.volumeGridFromGridPackage(m, pkg.files, AT));
  check('未知の欄を全て列挙', r.report.unknownKeys.sort().join()
    === 'background,frames[0].time,grids[0].creator,transform.rotation', r.report.unknownKeys.join());
  const names = r.report.notReceived.map((n) => n.name).sort().join();
  check('受け取らなかった格子を理由つきで列挙', names === 'color,extra,mask,velocity', JSON.stringify(r.report.notReceived));
  check('欠けた速度は場として作らず、足りない場に出す', !r.grid.channels.velocity
    && r.report.missingV12Fields.join() === 'velocity');
  check('仮定した値を列挙', r.report.assumed.some((a) => a.item === 'background' && a.value === 0)
    && r.report.assumed.some((a) => a.item === 'timeSeconds' && a.value === null));
  check('既存の parse は未知の欄を通す（挙動は不変）', M.parseGridPackageManifest(m).ok);
  const uneven = JSON.parse(JSON.stringify(pkg.manifest));
  uneven.transform.voxelSize = [1, 2, 1];
  check('軸ごとに間隔が違う package は明示エラー', !M.volumeGridFromGridPackage(uneven, pkg.files, AT).ok);
  const short = { ...pkg.files, 'f0042_density.f32': pkg.files['f0042_density.f32'].slice(4) };
  check('データ長の不一致は明示エラー', !M.volumeGridFromGridPackage(pkg.manifest, short, AT).ok);
  const { 'f0042_fuel.f32': _gone, ...lacking } = pkg.files;
  check('ファイル欠落は明示エラー', !M.volumeGridFromGridPackage(pkg.manifest, lacking, AT).ok);
  check('別形式は明示エラー', !M.volumeGridFromGridPackage({ ...m, format: 'grid-package-v2' }, pkg.files, AT).ok);
  const both = JSON.parse(JSON.stringify(pkg.manifest));
  both.frames[0].files.flame = 'f0042_temperature.f32';
  const f = must(M.volumeGridFromGridPackage(both, pkg.files, AT));
  check('flame と fuel が両方あれば flame を受け、fuel を報告（Pyro 用読み手と同じ優先）',
    f.report.received.some((x) => x.gridName === 'flame') && f.report.notReceived.some((x) => x.name === 'fuel'));
}

console.log('== 6. 補間・換算を伴う受け取り（Pyro 用読み手） ==');
for (const n of M.PYRO_GRID_RESOLUTIONS) {
  const pkg = must(M.encodeGridPackage(grids[n]));
  const { seed, conversions } = must(M.pyroSeedWithConversionRecord(pkg.manifest, 42, pkg.files,
    { resolution: n, halfExtent: HALF, temperatureScale: 1 }));
  const g = grids[n].channels;
  const rel = {};
  let ok = true;
  for (const [name, ref, got] of [
    ['density', g.density.components[0].values, seed.density],
    ['temperature', g.temperature.components[0].values, seed.temperature],
    ['fuel', g.fuel.components[0].values, seed.fuel],
    ...['x', 'y', 'z'].map((a, k) => [`velocity_${a}`, g.velocity.components[k].values, seed.velocity[a]]),
  ]) {
    const d = maxDiff(ref, got);
    rel[name] = Number((d / maxAbs(ref)).toExponential(2));
    ok &&= d <= L3(ref);
  }
  check(`L3 ${n}³→${n}³: 最大差/M`, ok, JSON.stringify(rel));
  check(`${n}³: 変換が場ごとに記録される`, conversions.map((c) => c.field).join() === 'density,temperature,fuel,velocity');
}
for (const [from, to] of [[32, 48], [48, 64], [64, 32], [96, 64]]) {
  const pkg = must(M.encodeGridPackage(grids[from]));
  const { seed } = must(M.pyroSeedWithConversionRecord(pkg.manifest, 42, pkg.files,
    { resolution: to, halfExtent: HALF, temperatureScale: 1 }));
  const h = (2 * HALF) / from;
  const cell = (2 * HALF) / to;
  const limit = HALF - h / 2;
  const rows = [];
  let ok = true;
  for (const [name, shape, got, scale] of [
    ['density', SHAPES.density, seed.density, 1],
    ['temperature', SHAPES.temperature, seed.temperature, 1],
    ['fuel', SHAPES.fuel, seed.fuel, 1],
    ['velocity_y', SHAPES.vy, seed.velocity.y, h / cell],
  ]) {
    let inside = 0;
    let outside = 0;
    for (let z = 0; z < to; z++) for (let y = 0; y < to; y++) for (let x = 0; x < to; x++) {
      const w = [x, y, z].map((i) => -HALF + (i + 0.5) * cell);
      const d = Math.abs(got[x + to * (y + to * z)] - gauss(shape, ...w) * scale);
      if (w.every((c) => Math.abs(c) <= limit)) inside = Math.max(inside, d);
      else outside = Math.max(outside, d);
    }
    const peak = Math.abs(shape.a) * scale;
    const line = 3 * (h * h / 8) * (peak / shape.s ** 2) + (2 ** -23 + 1e-12) * peak;
    ok &&= inside <= line;
    rows.push(`${name} ${inside.toExponential(2)}≤${line.toExponential(2)}（箱外 ${outside.toExponential(2)}）`);
  }
  check(`L4 ${from}³→${to}³`, ok, rows.join('、'));
}
{
  const hot = grids[32].channels.temperature.components[0].values;
  const pkg = must(M.encodeGridPackage(grids[32]));
  const { seed } = must(M.pyroSeedWithConversionRecord(pkg.manifest, 42, pkg.files,
    { resolution: 32, halfExtent: HALF, temperatureScale: 0.5 }));
  const expected = hot.reduce((n, v) => n + (v / 0.5 > M.PYRO_GRID_TEMP_MAX ? 1 : 0), 0);
  check('L5 温度の丸めマス数', expected > 0 && seed.report.clampedTemperatureCells === expected,
    `報告 ${seed.report.clampedTemperatureCells}、基準 ${expected}`);
}

console.log('== 7. ZIP（書き出し口・読み込み口） ==');
{
  const denied = await M.buildVolumeGridPackageZip(grids[32], 'public');
  check('公開版では書き出さない', !denied.ok);
  const zipped = must(await M.buildVolumeGridPackageZip(grids[32], 'full'));
  const back = must(await M.readVolumeGridPackageZip(zipped.buffer, AT));
  check('ZIP 往復でもビット一致', bitDiffs(grids[32].channels.fuel.components[0].values, back.grid.channels.fuel.components[0].values) === 0);
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(zipped.buffer);
  const listed = JSON.parse(await zip.file('export-report.json').async('string'));
  check('ZIP に運べない情報の一覧が入る', listed.notCarried.length === zipped.report.notCarried.length
    && listed.notCarried.length > 0, `${listed.notCarried.length} 件`);
  check('壊れた ZIP は明示エラー', !(await M.readVolumeGridPackageZip(new ArrayBuffer(8), AT)).ok);
}

console.log('== 8. Hybrido Mesh: 保持格子のメッシュ用途 ==');
{
  const same = (a, b) => bitDiffs(a.vertices, b.vertices) === 0 && a.faces.length === b.faces.length
    && a.faces.every((v, i) => v === b.faces[i]);
  // (a) 粒子から製品が作る場 → 保持 → 等値面
  const count = 400;
  const pos = new Float32Array(count * 3).map((_, i) => 0.9 * Math.sin(i * 12.9898 + (i % 3)));
  const params = { resolution: 32, extent: 2, isoLevel: 0.5, kernelRadius: 0.4, restDensity: 2, maxParticles: 1000 };
  const field = M.buildDensityField(pos, count, params);
  const held = must(M.volumeGridFromDensityField(field, { frameIndex: 0, timeSeconds: 0, generation: 0 },
    { system: 'state-cache-density', detail: 'test' }));
  const view = must(M.densityFieldFromVolumeGrid(held));
  const direct = M.extractIsosurface(field, 0.5);
  const viaHeld = M.extractIsosurface(view.field, 0.5);
  check('L2 粒子由来の場: 保持格子経由のメッシュが直接のメッシュと完全一致',
    direct.faces.length > 0 && same(direct, viaHeld) && view.conversion.originShift === 0,
    `頂点 ${viaHeld.vertices.length / 3}、面 ${viaHeld.faces.length / 3}`);
  // (b) Phlox の保持格子 → 等値面。package 経由の既存読み手とも一致
  const smoke = must(M.densityFieldFromVolumeGrid(grids[48]));
  const mesh = M.extractIsosurface(smoke.field, 0.6);
  const pkg = must(M.encodeGridPackage(grids[48]));
  const viaFile = must(M.densityFieldFromGridPackage(pkg.manifest, 42, pkg.files['f0042_density.f32']));
  check('L2 Phlox の場: 保持格子と package 読み手のメッシュが完全一致',
    mesh.faces.length > 0 && same(mesh, M.extractIsosurface(viaFile, 0.6)),
    `頂点 ${mesh.vertices.length / 3}、面 ${mesh.faces.length / 3}`);
  check('マス中心 → 節点の扱いの差（半マス）を変換として記録', smoke.conversion.originShift === smoke.field.spacing / 2 && !smoke.conversion.resampled
    && smoke.conversion.valueMap === 'identity', JSON.stringify(smoke.conversion));
  // 半マスのずれが無いこと: 球面の解析半径との距離（記録。F8 の品質条件ではない）
  const { c, s, a } = SHAPES.density;
  const radius = s * Math.sqrt(2 * Math.log(a / 0.6));
  const centre = [0, 0, 0];
  let far = 0;
  const verts = mesh.vertices.length / 3;
  for (let i = 0; i < verts; i++) {
    const p = [0, 1, 2].map((k) => mesh.vertices[i * 3 + k]);
    p.forEach((v, k) => { centre[k] += v / verts; });
    far = Math.max(far, Math.abs(Math.hypot(...p.map((v, k) => v - c[k])) - radius));
  }
  const offset = Math.max(...centre.map((v, k) => Math.abs(v - c[k])));
  check('メッシュの位置が場の世界座標と合う（半マス未満）', far < smoke.field.spacing / 2 && offset < smoke.field.spacing / 2,
    `面の最大ずれ ${far.toFixed(4)}、重心のずれ ${offset.toFixed(4)}、半マス ${smoke.field.spacing / 2}`);
  check('OBJ として書ける', M.buildObjFromMesh(mesh).split('\n').filter((l) => l.startsWith('f ')).length === mesh.faces.length / 3);
  check('密度でない場・無い場・表せない格子は明示拒否',
    !M.densityFieldFromVolumeGrid(grids[32], 'velocity').ok && !M.densityFieldFromVolumeGrid(held, 'fuel').ok
    && !M.densityFieldFromVolumeGrid({ ...grids[32], indexOriginWorld: [-1, -2, -1] }).ok);
  let notified = 0;
  const stop = M.subscribeHeldVolumeGrid(() => { notified++; });
  M.setHeldVolumeGrid(held);
  check('保持の登録と通知', M.getHeldVolumeGrid() === held && notified === 1);
  stop();
}

console.log('== 9. 境界（製品側に置かないもの） ==');
{
  const own = ['lib/volumeField.ts', 'lib/volumeGrid.ts', 'lib/volumeGridExchange.ts', 'lib/pyroVolumeGrid.ts',
    'components/pyroVolumeCapture.ts', 'components/controlPanelVolumeGridSection.tsx'];
  const text = own.map((p) => readFileSync(join(ROOT, p), 'utf8')).join('\n');
  check('ヘルパの起動・WebSocket・ki11 ブリッジへの参照が無い',
    !/child_process|WebSocket|ki11Bridge|bridgeProtocol/.test(text));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  check('VDB・Blender・Python の依存が無い', !Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
    .some((d) => /vdb|blender|python/i.test(d)));
}

console.log(`u47b-volume-grid: ${checks - failures}/${checks} checks passed`);
process.exit(failures > 0 ? 1 : 0);
