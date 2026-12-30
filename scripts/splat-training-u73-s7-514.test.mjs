#!/usr/bin/env node
// splat-training-u73-s7-514.test.mjs — U7-3 第4単位 S7（学習）の専用テスト。
//
// 固定する対象（brief-u73-s7-20261225.md）:
//  (a) §2-1 カメラの値の形式・並びと、製品の座標規約への変換
//  (b) §3   入力の束（資産ID・版、カメラの値、学習設定）と外へ出す範囲
//  (c) §3   完了の検知（合図と出力の両方）、失敗の理由、待ちの上限
//  (d) §5   途中状態の分離、同じ束・同じ設定での再試行、破棄の記録
//  (e) §4   来歴つきの取り込みと、S3 の読み手で開けること
//
// (c)(d)(e) は実際に別の OS プロセスを起動し、ファイル越しに受け渡す。
// ただし起動するのは代役（決めた PLY を書くだけ）で、3DGS の学習はしない。
// Kaggle での学習の実走は、このテストの対象に含まれない。
//
// Run: node scripts/splat-training-u73-s7-514.test.mjs

import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = mkdtempSync(join(tmpdir(), 'splat-training-u73-s7-'));
const spawned = [];
process.on('exit', () => {
  for (const child of spawned) child.kill();
  rmSync(WORK, { recursive: true, force: true });
});

let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond || !detail ? '' : ` — ${detail}`}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const clone = (v) => JSON.parse(JSON.stringify(v));

const bundled = join(WORK, 'lib.mjs');
await build({
  stdin: {
    contents: `
      export * from './lib/splatTrainingBundle.ts';
      export * from './lib/splatTrainingRun.ts';
      export * from './lib/splatTrainingIngest.ts';
      export { PRODUCT_COORDINATE_DECLARATION } from './lib/pointCloudContract.ts';
      export { SPLAT_INGEST_MAX_SPLATS } from './lib/gaussianSplatIngest.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'silent',
});
const lib = await import(pathToFileURL(bundled).href);

// ── 共通の入力 ──────────────────────────────────────────
const S = Math.SQRT1_2;
const Z_UP_CM = { upAxis: 'z', handedness: 'right', unit: 'cm', note: 'unit-test rig' };
const cameraSource = (coordinate = Z_UP_CM) => ({
  sourceFormat: 'colmap-text',
  coordinate,
  cameras: [
    { id: '7', model: 'PINHOLE', width: 64, height: 48, params: [50, 51, 32, 24] },
    { id: '3', model: 'SIMPLE_PINHOLE', width: 32, height: 32, params: [40, 16, 16] },
  ],
  views: [
    { imageName: 'b.png', cameraId: '3', rotation: [2, 0.4, -0.6, 1], translation: [10, -20, 300] },
    { imageName: 'a.png', cameraId: '7', rotation: [S, S, 0, 0], translation: [0, 100, 200] },
    { imageName: 'Z.png', cameraId: '7', rotation: [1, 0, 0, 0], translation: [1, 2, 3] },
  ],
});
const IMAGES = [
  { name: 'a.png', bytes: new Uint8Array([1, 2, 3]) },
  { name: 'b.png', bytes: new Uint8Array([4, 5]) },
  { name: 'Z.png', bytes: new Uint8Array([6]) },
];
const INPUT_ASSET = {
  identity: { assetId: '20261228-0001', revision: 2 },
  provenance: { fileName: 'private-shoot.zip', source: '/Users/someone/shoot', ingestedAt: '2026-12-28T00:00:00.000Z' },
};
const SETTINGS = { iterations: 30, seed: 5, schedule: { b: 1, a: [0.1, 0.2] } };
const bundleInput = (over = {}) => ({
  inputAssets: [INPUT_ASSET], images: IMAGES, cameras: cameraSource(), settings: SETTINGS, ...over,
});

// ── (a) カメラの値 ──────────────────────────────────────
// 実装とは別に、四元数→行列で書いた照合用の投影。
const rotate = ([w, x, y, z], [a, b, c]) => {
  const n = Math.hypot(w, x, y, z); [w, x, y, z] = [w / n, x / n, y / n, z / n];
  return [
    (1 - 2 * (y * y + z * z)) * a + 2 * (x * y - w * z) * b + 2 * (x * z + w * y) * c,
    2 * (x * y + w * z) * a + (1 - 2 * (x * x + z * z)) * b + 2 * (y * z - w * x) * c,
    2 * (x * z - w * y) * a + 2 * (y * z + w * x) * b + (1 - 2 * (x * x + y * y)) * c,
  ];
};
const imageRows = (txt) => txt.split('\n').filter((l, i) => i % 2 === 0 && l)
  .map((l) => l.split(' '));
{
  const written = lib.writeSplatTrainingCameras(cameraSource());
  check('a1 変換つきで書ける', written.status === 'written' && written.issues.length === 0);
  const { cameras } = written;
  check('a2 cameras.txt は CAMERA_ID が 1 から、モデルごとの並び',
    cameras.camerasTxt === '1 PINHOLE 64 48 50 51 32 24\n2 SIMPLE_PINHOLE 32 32 40 16 16\n', cameras.camerasTxt);
  const rows = imageRows(cameras.imagesTxt);
  check('a3 images.txt は画像名の昇順で IMAGE_ID が 1 から、CAMERA_ID は書いた番号',
    rows.map((r) => `${r[0]}:${r[9]}:${r[8]}`).join(' ') === '1:Z.png:1 2:a.png:1 3:b.png:2');
  check('a4 1画像2行で、2行目は空', cameras.imagesTxt.split('\n').length === 7
    && [1, 3, 5].every((i) => cameras.imagesTxt.split('\n')[i] === ''));
  check('a5 書いた枠は製品規約、元の宣言は残る',
    JSON.stringify(cameras.coordinate) === JSON.stringify(lib.PRODUCT_COORDINATE_DECLARATION)
    && JSON.stringify(cameras.original.coordinate) === JSON.stringify(Z_UP_CM));

  // 手計算の1件: Z 上の世界を単位姿勢で見るカメラ。製品枠の
  // (X, Y, Z) は元の (X, -Z, Y) なので、回転は x 軸まわり +90 度。
  const b = rows[0].slice(1, 8).map(Number);
  check('a6 手計算の値と一致（Z上・cm）',
    [S, S, 0, 0, 0.01, 0.02, 0.03].every((v, i) => near(b[i], v)), b.join(' '));

  // 製品枠への点の移し方は規約の表の文面どおりに手で書く。
  const toProduct = { x: ([x, y, z]) => [z, x, y], y: (p) => p, z: ([x, y, z]) => [x, z, -y] };
  let worst = 0;
  for (const upAxis of ['x', 'y', 'z']) {
    const src = cameraSource({ upAxis, handedness: 'right', unit: 'cm' });
    const out = imageRows(lib.writeSplatTrainingCameras(src).cameras.imagesTxt);
    for (const view of src.views) {
      const row = out.find((r) => r[9] === view.imageName).slice(1, 8).map(Number);
      for (const p of [[12, -7, 5], [-300, 40, 90], [0, 0, 0]]) {
        const before = rotate(view.rotation, p).map((v, i) => (v + view.translation[i]) * 0.01);
        const after = rotate(row.slice(0, 4), toProduct[upAxis](p).map((v) => v * 0.01))
          .map((v, i) => v + row[4 + i]);
        worst = Math.max(worst, ...before.map((v, i) => Math.abs(v - after[i])));
      }
    }
  }
  check('a7 3つの上向き軸すべてで、変換前後のカメラ座標が一致', worst < 1e-12, `${worst}`);

  const unitless = lib.writeSplatTrainingCameras(cameraSource({ upAxis: 'y', handedness: 'right', unit: 'unspecified' }));
  check('a8 単位の宣言が無ければ値を保ち、メートルと名乗らず、補完として知らせる',
    unitless.cameras.coordinate.unit === 'unspecified' && unitless.issues[0]?.kind === 'supplemented'
    && near(Number(imageRows(unitless.cameras.imagesTxt)[1][7]), 200));
  const left = lib.writeSplatTrainingCameras(cameraSource({ upAxis: 'y', handedness: 'left', unit: 'm' }));
  check('a9 左手系の姿勢は未対応として断る', left.status === 'rejected' && left.issues[0].kind === 'unsupported');

  const bad = (edit) => {
    const src = cameraSource(); edit(src);
    return lib.writeSplatTrainingCameras(src).status === 'rejected';
  };
  check('a10 歪みつきモデルを断る', bad((s) => { s.cameras[0].model = 'OPENCV'; }));
  check('a11 焦点距離0を断る', bad((s) => { s.cameras[0].params[1] = 0; }));
  check('a12 値の数の違いを断る', bad((s) => { s.cameras[1].params.push(1); }));
  check('a13 無いカメラへの参照を断る', bad((s) => { s.views[0].cameraId = '9'; }));
  check('a14 長さ0の四元数を断る', bad((s) => { s.views[0].rotation = [0, 0, 0, 0]; }));
  check('a15 有限でない並進を断る', bad((s) => { s.views[0].translation[2] = NaN; }));
  check('a16 同じ画像の二重の姿勢を断る', bad((s) => { s.views[0].imageName = 'a.png'; }));
  for (const name of ['../a.png', 'x y.png', 'd/a.png', '..', 'a\n.png']) {
    check(`a17 危険な画像名を断る ${JSON.stringify(name)}`, bad((s) => { s.views[0].imageName = name; }));
  }

  const back = lib.parseColmapCameraText(cameras.camerasTxt, cameras.imagesTxt, lib.PRODUCT_COORDINATE_DECLARATION);
  const again = lib.writeSplatTrainingCameras(back.source).cameras;
  check('a18 書いた形を読み戻して書き直すと同じ', again.camerasTxt === cameras.camerasTxt
    && imageRows(again.imagesTxt).every((r, i) => r.every((v, k) => k === 9 ? v === rows[i][k] : near(Number(v), Number(rows[i][k])))));
  const colmap = lib.parseColmapCameraText('# c\n1 PINHOLE 4 4 1 1 2 2\n',
    '# i\n5 1 0 0 0 0 0 0 1 p.png\n1.5 2.5 -1 3 4 12\n9 1 0 0 0 0 0 1 1 q.png\n', Z_UP_CM);
  check('a19 点の行とコメントのある COLMAP を読む', colmap.source?.views.map((v) => v.imageName).join() === 'p.png,q.png');
  check('a20 点の行を欠く images.txt は、画像を黙って落とさず断る', lib.parseColmapCameraText('1 PINHOLE 4 4 1 1 2 2\n',
    '5 1 0 0 0 0 0 0 1 p.png\n9 1 0 0 0 0 0 1 1 q.png\n', Z_UP_CM).status === 'rejected');
}

// ── (b) 入力の束 ────────────────────────────────────────
const built = await lib.buildSplatTrainingBundle(bundleInput());
const { bundle } = built;
{
  check('b1 束が組める', built.status === 'ready');
  check('b2 資産のIDと版、カメラの値、学習設定を持つ',
    bundle.inputAssets[0].identity.assetId === '20261228-0001' && bundle.inputAssets[0].identity.revision === 2
    && bundle.cameras.format === 'colmap-text' && bundle.settings.iterations === 30);
  const reordered = await lib.buildSplatTrainingBundle(bundleInput({
    settings: { schedule: { a: [0.1, 0.2], b: 1 }, seed: 5, iterations: 30 }, images: IMAGES.slice().reverse(),
  }));
  check('b3 書いた順だけの違いではハッシュが変わらない', reordered.bundle.bundleHash === bundle.bundleHash);
  const other = await lib.buildSplatTrainingBundle(bundleInput({ settings: { ...SETTINGS, seed: 6 } }));
  check('b4 設定の値が変われば両方のハッシュが変わる',
    other.bundle.settingsHash !== bundle.settingsHash && other.bundle.bundleHash !== bundle.bundleHash);
  const rev = await lib.buildSplatTrainingBundle(bundleInput({
    inputAssets: [{ ...INPUT_ASSET, identity: { assetId: '20261228-0001', revision: 3 } }],
  }));
  check('b5 入力資産の版が変われば束のハッシュだけが変わる',
    rev.bundle.bundleHash !== bundle.bundleHash && rev.bundle.settingsHash === bundle.settingsHash);
  check('b6 保存して読み戻しても検証が通る', await lib.verifySplatTrainingBundle(clone(bundle)));
  const tampered = clone(bundle); tampered.settings.seed = 99;
  check('b7 書き換えた束は検証で落ちる', !await lib.verifySplatTrainingBundle(tampered));

  const rejects = async (over) => (await lib.buildSplatTrainingBundle(bundleInput(over))).status === 'rejected';
  check('b8 入力資産なしを断る', await rejects({ inputAssets: [] }));
  check('b9 来歴の無い入力資産を断る', await rejects({ inputAssets: [{ ...INPUT_ASSET, provenance: { ...INPUT_ASSET.provenance, source: ' ' } }] }));
  check('b10 版0を断る', await rejects({ inputAssets: [{ ...INPUT_ASSET, identity: { assetId: 'x', revision: 0 } }] }));
  check('b11 姿勢の無い画像を断る', await rejects({ images: [...IMAGES, { name: 'c.png', bytes: new Uint8Array([1]) }] }));
  check('b12 画像の無い姿勢を断る', await rejects({ images: IMAGES.slice(1) }));
  check('b13 空の画像を断る', await rejects({ images: [{ name: 'a.png', bytes: new Uint8Array() }, ...IMAGES.slice(1)] }));
  const cased = cameraSource(); cased.views[2].imageName = 'B.png';
  check('b13b 大文字と小文字だけが違う画像名を断る（受け渡しの途中で上書きになる）',
    await rejects({ cameras: cased, images: [...IMAGES.slice(0, 2), { name: 'B.png', bytes: new Uint8Array([6]) }] }));
  check('b14 JSON で値が変わる設定（NaN）を断る', await rejects({ settings: { lr: NaN } }));
  check('b15 JSON で消える設定（undefined）を断る', await rejects({ settings: { lr: undefined } }));

  const { files } = await lib.splatTrainingHandoverFiles(bundle, IMAGES);
  check('b16 外へ出すのは job.json・カメラ2件・画像だけ', files.map((f) => f.path).join()
    === 'job.json,sparse/0/cameras.txt,sparse/0/images.txt,images/Z.png,images/a.png,images/b.png');
  const text = files.slice(0, 3).map((f) => new TextDecoder().decode(f.bytes)).join('\n');
  check('b17 入力資産の来歴（元の名前・取得元）と元の宣言の注記は外へ出ない',
    !/private-shoot|someone|unit-test rig/.test(text) && text.includes('20261228-0001'));
  const swapped = IMAGES.map((i) => (i.name === 'a.png' ? { ...i, bytes: new Uint8Array([9]) } : i));
  check('b18 束と違う画像は送らずに断る', (await lib.splatTrainingHandoverFiles(bundle, swapped)).status === 'rejected');
}

// ── 代役の外部プロセス（別の OS プロセス） ──────────────
const PLY_PROPS = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3', 'confidence'];
const ROWS = [
  [1, 2, 3, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0.5],
  [-4, 5, -6, 1, 0, 0, 1, -1, 0.5, 2, -1, -2, -3, 0, 1, 0, 0, NaN],
];
const plyBytes = (props = PLY_PROPS, rows = ROWS, count = rows.length) => Buffer.concat([
  Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${count}\n${
    props.map((p) => `property float ${p}\n`).join('')}end_header\n`),
  Buffer.from(new Float32Array(rows.flat()).buffer),
]);
const STAND_IN = join(WORK, 'stand-in.mjs');
writeFileSync(join(WORK, 'result.ply'), plyBytes());
writeFileSync(STAND_IN, `
import { readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [dir, mode, ply, resume] = process.argv.slice(2);
const say = (s) => { writeFileSync(join(dir, 'status.tmp'), JSON.stringify(s)); renameSync(join(dir, 'status.tmp'), join(dir, 'status.json')); };
const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
const images = readFileSync(join(dir, 'sparse/0/images.txt'), 'utf8').split('\\n').filter((l, i) => i % 2 === 0 && l);
const files = readdirSync(join(dir, 'images'));
const checkpoint = { label: 'iter-' + (resume ? 20 : 10), location: join(dir, 'ckpt'), savedAt: new Date().toISOString() };
if (job.kind !== 'kalo-splat-training-job' || images.length !== files.length) say({ signal: 'failed', reason: 'bad input' });
else if (mode === 'fail') say({ signal: 'failed', reason: 'out of memory at step 10', intermediates: [checkpoint] });
else if (mode === 'silent') setInterval(() => {}, 1000);
else if (mode === 'signal-only') say({ signal: 'complete' });
else {
  writeFileSync(join(dir, 'out.tmp'), readFileSync(ply)); renameSync(join(dir, 'out.tmp'), join(dir, 'result.ply'));
  if (mode === 'output-only') say({ signal: 'running' });
  else say({ signal: 'complete', intermediates: [checkpoint] });
}
`);
let launches = 0;
const makeProcess = (mode, over = {}) => {
  const log = { submitted: [], cancelled: [] };
  const children = new Map();
  return {
    log,
    name: 'stand-in process', trainer: { name: 'stand-in trainer', version: '0.0-test' }, supportsResume: false,
    async submit(files, resumeFrom) {
      const id = `run-${++launches}`;
      const dir = join(WORK, id);
      for (const f of files) {
        mkdirSync(dirname(join(dir, f.path)), { recursive: true });
        writeFileSync(join(dir, f.path), f.bytes);
      }
      children.set(id, spawn(process.execPath,
        [STAND_IN, dir, mode, join(WORK, 'result.ply'), ...(resumeFrom ? [resumeFrom.label] : [])], { stdio: 'inherit' }));
      spawned.push(children.get(id));
      log.submitted.push({ id, resumeFrom, pid: children.get(id).pid });
      return { externalRunId: id, version: '1' };
    },
    async poll(id) {
      const file = join(WORK, id, 'status.json');
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { signal: 'running' };
    },
    async fetchResult(id) {
      const file = join(WORK, id, 'result.ply');
      return existsSync(file) ? { fileName: 'result.ply', bytes: new Uint8Array(readFileSync(file)) } : null;
    },
    async cancel(id) { log.cancelled.push(id); children.get(id)?.kill(); },
    ...over,
  };
};
const FAST = { pollIntervalMs: 10 };
const launch = (proc, over = {}) => lib.launchSplatTraining(proc, bundle, IMAGES, { ...FAST, waitLimitMs: 30_000, ...over });

// ── (c) 起動と完了の検知 ────────────────────────────────
const okProcess = makeProcess('ok');
const seen = [];
const ok = await launch(okProcess, { onUpdate: (r) => seen.push(clone(r)) });
{
  const { run } = ok;
  check('c1 別プロセスが束を読み、合図と出力がそろって完了', run?.status === 'completed' && ok.result?.fileName === 'result.ply', JSON.stringify(run?.reason));
  check('c2 別の OS プロセスで動いた', okProcess.log.submitted[0].pid > 0 && okProcess.log.submitted[0].pid !== process.pid);
  check('c3 起動前の記録から順に知らせる', seen[0].status === 'running' && seen[0].externalRunId === null
    && seen[1].externalRunId === 'run-1' && seen.at(-1).status === 'completed');
  check('c4 送った範囲を宛先つきで記録', run.sent.destination === 'stand-in process'
    && run.sent.files.length === 6 && run.sent.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.byteLength > 0));

  const start = Date.parse(run.startedAt);
  const base = { ...seen[1], waitLimitMs: 1000 };
  const at = (ms) => new Date(start + ms);
  const file = run.result;
  const observe = (o, ms) => lib.observeSplatTrainingRun(base, o, at(ms));
  check('c5 合図だけでは完了しない', observe({ signal: 'complete', result: null }, 999).status === 'running');
  check('c6 出力だけでは完了しない', observe({ signal: 'running', result: file }, 999).status === 'running');
  check('c7 両方で完了', observe({ signal: 'complete', result: file }, 10).status === 'completed');
  check('c8 上限の後に読み直しても、両方あれば完了', observe({ signal: 'complete', result: file }, 5000).status === 'completed');
  const silent = observe({ signal: 'none' }, 1000);
  check('c9 上限で中断になり理由が残る', silent.status === 'interrupted' && /did not answer/.test(silent.reason));
  check('c10 理由の無い失敗も、無かったことを理由に残す', /without giving a reason/.test(observe({ signal: 'failed' }, 1).reason));
  check('c11 終わった記録は後から変わらない', lib.observeSplatTrainingRun(silent, { signal: 'complete', result: file }, at(1100)) === silent);
}
{
  const failed = await launch(makeProcess('fail'));
  check('c12 失敗は理由つきで戻る', failed.run.status === 'failed' && failed.run.reason === 'out of memory at step 10' && failed.result === null);
  for (const [mode, pattern] of [['silent', /still running/], ['signal-only', /no result file/]]) {
    const proc = makeProcess(mode);
    const out = await launch(proc, { waitLimitMs: 700 });
    check(`c13 ${mode}: 上限で中断し、外部プロセスを止める`, out.run.status === 'interrupted'
      && pattern.test(out.run.reason) && out.result === null && proc.log.cancelled.length === 1, out.run.reason);
  }
  const outputOnly = await launch(makeProcess('output-only'), { waitLimitMs: 700 });
  check('c14 output-only: 完了にならず、結果も渡さない', outputOnly.run.status === 'interrupted' && outputOnly.result === null);
  const hung = await launch(makeProcess('ok', { poll: () => new Promise(() => {}) }), { waitLimitMs: 200 });
  check('c15 返ってこない問い合わせでも上限で中断', hung.run.status === 'interrupted' && /no answer/.test(hung.run.reason), hung.run.reason);
  let asked = 0;
  const flaky = makeProcess('ok');
  const poll = flaky.poll;
  flaky.poll = (id) => (asked++ < 2 ? Promise.reject(new Error('502')) : poll(id));
  check('c16 一時的な問い合わせの失敗は学習の失敗にしない', (await launch(flaky)).run.status === 'completed');
  const refused = await launch(makeProcess('ok', { submit: async () => { throw new Error('quota'); } }));
  check('c17 起動の失敗は理由つきの失敗になり、送った範囲の記録が残る',
    refused.run.status === 'failed' && /quota/.test(refused.run.reason) && refused.run.sent.files.length === 6);
  const mute = await launch(makeProcess('ok', { submit: () => new Promise(() => {}) }), { waitLimitMs: 100 });
  check('c18 起動に返事が無ければ中断し、外部で動いている可能性を残す',
    mute.run.status === 'interrupted' && /no answer; .*may have started/.test(mute.run.reason));
  const early = new AbortController();
  setTimeout(() => early.abort(), 50);
  const quit = await launch(makeProcess('ok', { submit: () => new Promise(() => {}) }), { abort: early.signal });
  check('c18b 返事の前の取り消しも同じ', quit.run.status === 'interrupted' && /cancelled .*may have started/.test(quit.run.reason));
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 150);
  const cancelled = await launch(makeProcess('silent'), { abort: abort.signal });
  check('c19 利用者の取り消しは中断', cancelled.run.status === 'interrupted' && /cancelled/.test(cancelled.run.reason));
  const stuck = await launch(makeProcess('silent', { cancel: async () => { throw new Error('403'); } }), { waitLimitMs: 100 });
  check('c20 外部を止められなければ、その事実を残す', /stopping the external process failed: 403/.test(stuck.run.reason));
  check('c21 上限は12時間を超えられない', (await launch(makeProcess('ok'), { waitLimitMs: lib.SPLAT_TRAINING_MAX_WAIT_MS + 1 })).status === 'rejected'
    && lib.SPLAT_TRAINING_MAX_WAIT_MS === 12 * 3600 * 1000);
  const unnamed = makeProcess('ok', { trainer: { name: 't', version: '' } });
  check('c22 版の無い学習プログラムでは起動せず、何も送らない', (await launch(unnamed)).status === 'rejected' && unnamed.log.submitted.length === 0);

  const stored = lib.parseSplatTrainingRun(JSON.stringify(seen[1]));
  const resumedWatch = await lib.watchSplatTraining(okProcess, stored, FAST);
  check('c23 保存した記録から待ちを続けられる', resumedWatch.run.status === 'completed' && resumedWatch.run.runId === ok.run.runId);
  check('c24 別のプロセスの記録は見張らない', (await lib.watchSplatTraining(makeProcess('ok', { name: 'other' }), stored, FAST)).status === 'rejected');
  const refuses = (edit) => { const r = clone(ok.run); edit(r); return lib.parseSplatTrainingRun(JSON.stringify(r)) === null; };
  check('c25 完了の記録は往復で同じ', JSON.stringify(lib.parseSplatTrainingRun(JSON.stringify(ok.run))) === JSON.stringify(ok.run));
  check('c26 食い違う記録は全体を断る', refuses((r) => { r.result = null; }) && refuses((r) => { r.status = 'running'; })
    && refuses((r) => { r.externalRunId = null; }) && refuses((r) => { r.waitLimitMs = 1e12; })
    && refuses((r) => { delete r.sent; }) && lib.parseSplatTrainingRun('{') === null);
}

// ── (d) 途中状態と再試行 ────────────────────────────────
{
  const failed = (await launch(makeProcess('fail', { supportsResume: true }))).run;
  check('d1 途中状態は実行の記録に残り、資産のIDも版も持たない', failed.intermediates.length === 1
    && !('assetId' in failed.intermediates[0]) && !('revision' in failed.intermediates[0]));
  const imported = await lib.importSplatTrainingResult({ run: failed, bundle, result: ok.result });
  check('d2 失敗した実行は取り込めない', imported.status === 'rejected');

  const resumable = makeProcess('ok', { supportsResume: true });
  const resumed = await launch(resumable, { retryOf: failed });
  check('d3 再開を支えるなら途中状態から再開', resumable.log.submitted[0].resumeFrom?.label === 'iter-10'
    && resumed.run.status === 'completed' && resumed.run.retry.mode === 'resume' && resumed.run.retry.ofRunId === failed.runId);
  check('d4 再開した実行は元の途中状態も持ち続ける', resumed.run.intermediates.map((i) => i.label).join() === 'iter-10,iter-20');
  const plain = makeProcess('ok');
  const restarted = await launch(plain, { retryOf: failed });
  check('d5 支えないなら同じ設定で最初から', plain.log.submitted[0].resumeFrom === null
    && restarted.run.retry.mode === 'restart' && restarted.run.settingsHash === failed.settingsHash);
  const newer = { ...resumable, trainer: { name: 'stand-in trainer', version: '9' } };
  check('d6 学習プログラムの版が違えば途中状態を使わない', (await lib.planSplatTrainingRetry(failed, bundle, newer)).status === 'restart');

  const changed = (await lib.buildSplatTrainingBundle(bundleInput({ settings: { ...SETTINGS, seed: 6 } }))).bundle;
  const blocked = makeProcess('ok', { supportsResume: true });
  const wrong = await lib.launchSplatTraining(blocked, changed, IMAGES, { ...FAST, retryOf: failed });
  check('d7 設定が違う束での再試行は、送る前に断る', wrong.status === 'rejected' && blocked.log.submitted.length === 0);
  check('d7b 設定のハッシュだけが食い違う記録でも断る', (await lib.planSplatTrainingRetry(
    { ...failed, settingsHash: changed.settingsHash }, bundle, resumable)).status === 'rejected');
  check('d8 完了した実行は再試行しない', (await lib.planSplatTrainingRetry(ok.run, bundle, resumable)).status === 'rejected');

  const now = new Date('2026-12-28T01:00:00.000Z');
  check('d9 理由の無い破棄を断る', lib.discardSplatTrainingIntermediate(failed, 'iter-10', ' ', now).status === 'rejected');
  check('d10 実行中の破棄を断る', lib.discardSplatTrainingIntermediate({ ...failed, status: 'running' }, 'iter-10', 'x', now).status === 'rejected');
  const dropped = lib.discardSplatTrainingIntermediate(failed, 'iter-10', 'disk space', now).run;
  check('d11 破棄は、何を・なぜ・いつを残す', dropped.intermediates.length === 0
    && dropped.discarded[0].intermediate.label === 'iter-10' && dropped.discarded[0].reason === 'disk space'
    && dropped.discarded[0].discardedAt === now.toISOString() && lib.parseSplatTrainingRun(JSON.stringify(dropped)) !== null);
  check('d12 破棄した後は最初から', (await lib.planSplatTrainingRetry(dropped, bundle, resumable)).status === 'restart');
  const two = lib.recordSplatTrainingIntermediate(failed, { ...failed.intermediates[0], label: 'iter-20' });
  check('d13 新しい途中状態は古いものを消さない', two.intermediates.length === 2);
}

// ── (e) 取り込み ────────────────────────────────────────
{
  const now = new Date(2026, 11, 28, 12);
  const imported = await lib.importSplatTrainingResult({ run: ok.run, bundle, result: ok.result, now, sequence: 4 });
  const { asset } = imported;
  check('e1 取り込める', imported.status === 'imported', imported.reason);
  check('e2 資産IDは日付＋連番、版は1', asset.identity.assetId === '20261228-0004' && asset.identity.revision === 1);
  const t = asset.provenance.training;
  check('e3 来歴1: 学習設定のハッシュ', t.settingsHash === bundle.settingsHash);
  check('e4 来歴2: 入力資産のIDと版', JSON.stringify(t.inputAssets) === '[{"assetId":"20261228-0001","revision":2}]');
  check('e5 来歴3: 外部プロセスと学習プログラムの名前と版', t.process.name === 'stand-in process' && t.process.version === '1'
    && t.process.trainer.name === 'stand-in trainer' && t.process.trainer.version === '0.0-test');
  check('e6 来歴4: 実施日時', t.startedAt === ok.run.startedAt && t.completedAt === ok.run.endedAt);
  check('e7 共通契約の来歴、送った範囲、元の座標の宣言', asset.provenance.fileName === 'result.ply'
    && asset.provenance.source.includes('stand-in process') && asset.provenance.ingestedAt === now.toISOString()
    && t.sent.files.length === 6 && t.originalCameras.coordinate.unit === 'cm');
  check('e8 座標は製品規約', asset.coordinate.upAxis === 'y' && asset.coordinate.handedness === 'right' && asset.coordinate.unit === 'm');
  const c = asset.columns;
  check('e9 S3 の読み手で開け、値が入っている', c.count === 2
    && [1, 2, 3, 1, -4, 5, -6, 1].every((v, i) => c.centerData[i] === v) && near(c.paramData[3], 0.5, 1e-6)
    && near(c.paramData[4], Math.exp(-1), 1e-6));
  const by = Object.fromEntries(asset.attributes.map((a) => [a.name, a]));
  check('e10 S3 が持たない属性も意味つきで残る', by.normal.kind === 'normal' && by.normal.components === 3
    && by.normal.values[1] === 1 && by.normal.values[3] === 1 && by.confidence.kind === 'unknown' && by.confidence.values[0] === 0.5);
  check('e11 値なしは 0 で埋めず、数えて知らせる', Number.isNaN(by.confidence.values[1]) && by.confidence.missingCount === 1
    && asset.issues.some((i) => i.kind === 'missing' && i.attribute === 'confidence' && i.count === 1));
  check('e12 列の属性の種類', asset.columnKinds.map((k) => `${k.name}:${k.kind}`).join() === 'color:color,opacity:number,scale:number,rotation:number');

  const attempt = (over) => lib.importSplatTrainingResult({ run: ok.run, bundle, result: ok.result, now, ...over });
  const refused = async (over) => (await attempt(over)).status === 'rejected';
  check('e13 実行中・中断の実行は取り込めない', await refused({ run: { ...ok.run, status: 'running' } })
    && await refused({ run: { ...ok.run, status: 'interrupted' } }));
  check('e14 外部プロセスの版が無ければ資産を作らない', await refused({ run: { ...ok.run, process: { ...ok.run.process, version: null } } }));
  check('e15 別の束では取り込めない', await refused({ bundle: rebundle(bundle) }));
  check('e16 完了時と違う中身・名前のファイルは取り込めない',
    await refused({ result: { fileName: 'result.ply', bytes: new Uint8Array(plyBytes(PLY_PROPS, [ROWS[0]])) } })
    && await refused({ result: { ...ok.result, fileName: 'other.ply' } }));

  // 読み手の側の振る舞い: 完了の記録を、その中身に合わせて作る。
  const importBytes = async (buffer) => {
    const bytes = new Uint8Array(buffer);
    return attempt({
      result: { fileName: 'result.ply', bytes },
      run: { ...ok.run, result: { path: 'result.ply', byteLength: bytes.length, sha256: await lib.sha256Hex(bytes) } },
    });
  };
  const broken = await importBytes(plyBytes(PLY_PROPS.filter((p) => p !== 'opacity'), ROWS.map((r) => r.filter((_, i) => i !== 9))));
  check('e17 3DGS の PLY でない結果は不正', broken.status === 'rejected' && broken.issues[0].kind === 'invalid');
  const large = await importBytes(plyBytes(PLY_PROPS, ROWS, lib.SPLAT_INGEST_MAX_SPLATS + 1));
  check('e18 上限を超える結果は未対応と区別', large.status === 'rejected' && large.issues[0].kind === 'unsupported' && large.issues[0].count === lib.SPLAT_INGEST_MAX_SPLATS + 1);
  const rest = (n) => plyBytes([...PLY_PROPS, ...Array.from({ length: n }, (_, i) => `f_rest_${i}`)],
    ROWS.map((r) => [...r, ...Array.from({ length: n }, (_, i) => i + 1)]));
  const full = (await importBytes(rest(9))).asset;
  check('e19 そろった球面調和係数は列に入り、余りに出ない', full.columns.shDegree === 1
    && full.columnKinds.at(-1).name === 'sphericalHarmonics' && !full.attributes.some((a) => a.name.startsWith('f_rest')));
  const partial = (await importBytes(rest(4))).asset;
  check('e20 欠けた係数の組は、黙って捨てず値で残して知らせる', partial.columns.shDegree === 0
    && partial.attributes.filter((a) => a.name.startsWith('f_rest') && a.kind === 'number').length === 4
    && partial.issues.some((i) => i.kind === 'unsupported' && i.attribute === 'f_rest'));
  const ascii = (await importBytes(Buffer.from(`ply\nformat ascii 1.0\nelement camera 2\nproperty float f\nelement vertex 2\n${
    PLY_PROPS.map((p) => `property float ${p}\n`).join('')}end_header\n7\n8\n${
    ROWS.map((r) => r.map((v, i) => (i === 17 ? (Number.isNaN(v) ? 'inf' : v) : v)).join(' ')).join('\n')}\n`))).asset;
  const conf = ascii?.attributes.find((a) => a.name === 'confidence');
  check('e21 テキスト形の PLY でも余りの属性の位置が合う', conf?.values[0] === 0.5
    && ascii.attributes.find((a) => a.name === 'normal').values[3] === 1 && conf.missingCount === 1);
}
function rebundle(b) { const c = clone(b); c.inputAssets[0].identity.revision = 9; return c; }

console.log(`\nsplat-training-u73-s7-514: ${checks} checks, ${failures} failures`);
process.exit(failures === 0 ? 0 : 1);
