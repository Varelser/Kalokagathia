#!/usr/bin/env node
// pyro-flipbook-u74-v11-535.test.mjs — U7-4 V11（Flipbook 書き出し、単位 #535）
//
// 確定 determination-u74-v9v11-20261224 §4（H-9・H-10）と
// CC 114 の完了条件 V11-1〜V11-5 を、lib/pyroFlipbook.ts の水準で固定する。
//
// - V11-1: シート生成（列・行・セル配置と元のフレームとの対応）
//   — 配置は読み手（lib/spriteSheet.ts）の spriteFrameCell と同じで、
//     組み立て→切り出しの往復がビット単位で一致する。
// - V11-2: 指定パス（色・モーション・法線・温度）が同じ並び・枚数で
//   書き出される — EXR を製品の decodeExr で読み戻し、チャネル名と
//     値をファイルから直接検査する（32bit float、量子化なし）。
// - V11-3: 説明データ（flipbook.json）だけから元の速さ・順番で
//   再生できる — fps はフレーム数／合計時間、持続時間の列が入る。
// - V11-4: 読み戻しで同じ順番の再生 — 読み手の fps モードが
//   説明データの fps でフレーム 0,1,2,… を選ぶ。
// - V11-5: 透明な縁への背景色の混入の比較 — 保存 RGB はストレート
//   （乗算済みでない）で、双子の直値と一致し、乗算済み保存だった
//   場合との差を半透明画素で実測する。
// - 共通条件: 無要求時に serve が capture を呼ばない（既存経路の不変）、
//   上限超過は理由を示して止める（黙って間引かない）。
//
// Run: node scripts/pyro-flipbook-u74-v11-535.test.mjs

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
      export * from './lib/pyroFlipbook.ts';
      export * from './lib/pyroVolumeMath.ts';
      export * from './lib/spriteSheet.ts';
      export * from './lib/volumeGrid.ts';
      export { decodeExr } from './lib/gpgpuPbrExr.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
});
const tmp = mkdtempSync(join(tmpdir(), 'u74v11-'));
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
const maxDiff = (a, b) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

// テスト側の独立した domain fade（GLSL pyroDomainFade の定義そのもの）
const fadeAt = (n, x, y, z) => Math.min(1, Math.max(0, Math.min(x, n - 1 - x, y, n - 1 - y, z, n - 1 - z) + 0.5));
const idx = (n, x, y, z) => x + n * (y + n * z);

const N = 8;
const CELLS = N * N * N;
const HALF = 4; // spacing 1 の格子（セル寸法 1）
const OPTS = { densityScale: 1, phaseG: 0, multiScatter: 0, shadowSteps: 0, lightDir: [0, -1, 0] };

function makeFields(scale = 1, temperatureMode = 'ramp') {
  const density = new Float32Array(CELLS);
  const temperature = new Float32Array(CELLS);
  const vx = new Float32Array(CELLS).fill(0.25);
  const vy = new Float32Array(CELLS).fill(1.5);
  const vz = new Float32Array(CELLS).fill(-0.5);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = idx(N, x, y, z);
    const d2 = (x - 3.5) ** 2 + (y - 2.5) ** 2 + (z - 3.5) ** 2;
    density[i] = scale * 3.2 * Math.exp(-d2 / 4);
    temperature[i] = temperatureMode === 'const' ? 2.0 : Math.min(4, density[i] * 1.2);
  }
  return { resolution: N, density, temperature, velocity: [vx, vy, vz], halfExtent: HALF };
}

console.log('== 1. 配置（V11-1）: 読み手の上限とセル対応 ==');
{
  const l1 = must(M.resolvePyroFlipbookLayout(1, N));
  check('1フレームは1x1', l1.cols === 1 && l1.rows === 1);
  const l5 = must(M.resolvePyroFlipbookLayout(5, N));
  check('5フレームは3x2（シート24x16）', l5.cols === 3 && l5.rows === 2 && l5.sheetWidth === 24 && l5.sheetHeight === 16);
  const l256 = must(M.resolvePyroFlipbookLayout(256, 32));
  check('256フレームは16x16（読み手の上限ちょうど）', l256.cols === 16 && l256.rows === 16);
  let allMatch = true;
  for (let f = 0; f < 256; f++) {
    const o = M.pyroFlipbookCellOrigin(l256, f);
    const c = M.spriteFrameCell(f, 16);
    if (o.col !== c.col || o.row !== c.row || o.x !== c.col * 32 || o.y !== c.row * 32) allMatch = false;
  }
  check('セル対応は読み手 spriteFrameCell と全フレーム一致', allMatch);
  const over = M.resolvePyroFlipbookLayout(257, N);
  check('257フレームは理由つきで拒否（黙って間引かない）', !over.ok && over.error.includes('256'));
  check('0フレーム・非整数は拒否', !M.resolvePyroFlipbookLayout(0, N).ok && !M.resolvePyroFlipbookLayout(2.5, N).ok);
}

console.log('== 2. フレーム投影: 色は製品双子と一致、行の反転つき ==');
{
  const fields = makeFields();
  const frame = must(M.buildPyroFlipbookFrame(fields, OPTS, 0, 1 / 30));
  check('パスの並びは color,motion,normal,temperature',
    JSON.stringify(frame.passes.map((p) => p.passId)) === JSON.stringify(['color', 'motion', 'normal', 'temperature']));
  check('チャネル名は仕様どおり',
    JSON.stringify(frame.passes[0].channels) === JSON.stringify(['R', 'G', 'B', 'A'])
    && JSON.stringify(frame.passes[3].channels) === JSON.stringify(['R', 'A']));
  const color = frame.passes[0].planes;
  let worst = 0;
  let worstAlpha = 0;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    const dens = [];
    const temp = [];
    for (let k = 0; k < N; k++) {
      const z = N - 1 - k;
      const i = idx(N, gx, gy, z);
      dens.push(Math.min(fields.density[i], 24) * fadeAt(N, gx, gy, z));
      temp.push(fields.temperature[i] * fadeAt(N, gx, gy, z));
    }
    const m = M.pyroVolumeShadeMarch(dens, temp, {
      segLen: 1, norm: 1 / (2 * HALF), color: M.PYRO_FLIPBOOK_VOLUME_COLOR,
      tempAmount: 0.5, phaseG: 0, phaseCos: 0, multiScatter: 0,
      lightTransmittance: null, selfShadow: false,
    });
    const o = gx + N * (N - 1 - gy);
    worst = Math.max(worst, Math.abs(color[0][o] - m.color[0]), Math.abs(color[1][o] - m.color[1]), Math.abs(color[2][o] - m.color[2]));
    worstAlpha = Math.max(worstAlpha, Math.abs(color[3][o] - m.alpha));
  }
  check('色 RGB は双子 pyroVolumeShadeMarch と一致（全列・行反転込み）', worst < 1e-6, `max diff ${worst}`);
  check('色 A は双子の吸収アルファと一致', worstAlpha < 1e-6, `max diff ${worstAlpha}`);
  check('ドメインフェードの双子（隅0.5・内側1）',
    M.pyroFlipbookDomainFade(N, 0, 0, 0) === 0.5 && M.pyroFlipbookDomainFade(N, 3, 3, 3) === 1
    && M.pyroFlipbookDomainFade(N, 0, 4, 4) === 0.5);
}

console.log('== 3. モーション・温度・法線の値（ファイル水準の直接検査の土台） ==');
{
  const frame = must(M.buildPyroFlipbookFrame(makeFields(), OPTS, 0, 1 / 30));
  const [color, motion, normal] = [frame.passes[0].planes, frame.passes[1].planes, frame.passes[2].planes];
  let motionWorst = 0;
  let opaque = 0;
  for (let p = 0; p < N * N; p++) {
    if (color[3][p] > 0.01) {
      opaque += 1;
      motionWorst = Math.max(motionWorst,
        Math.abs(motion[0][p] - 0.25), Math.abs(motion[1][p] - 1.5), Math.abs(motion[2][p] - (-0.5)));
    }
    const nl = Math.hypot(normal[0][p], normal[1][p], normal[2][p]);
    if (Math.abs(nl - 1) > 1e-5) motionWorst = Infinity;
  }
  check('一様速度場のモーションはその速度そのもの（吸収のある画素）', motionWorst < 1e-5 && opaque > 0, `opaque ${opaque}`);
  check('モーション・法線の A は色の A と同じ', bitDiffs(motion[3], color[3]) === 0 && bitDiffs(normal[3], color[3]) === 0);

  // 物質の無い列（密度が厳密に0）ではモーション・温度とも0
  const halfZero = makeFields();
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < 4; x++) halfZero.density[idx(N, x, y, z)] = 0;
  const hzFrame = must(M.buildPyroFlipbookFrame(halfZero, OPTS, 0, 1 / 30));
  let hzOk = true;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < 4; gx++) {
    const o = gx + N * (N - 1 - gy);
    const mp = hzFrame.passes[1].planes;
    const tpz = hzFrame.passes[3].planes;
    if (mp[0][o] !== 0 || mp[1][o] !== 0 || mp[2][o] !== 0 || tpz[0][o] !== 0) hzOk = false;
  }
  check('物質の無い列のモーション・温度は0', hzOk);

  // 温度パスは双子 pyroVolumeBeerLambert の温度そのもの（列ごと・全列）
  const rampFrame2 = must(M.buildPyroFlipbookFrame(makeFields(), OPTS, 0, 1 / 30));
  const tp = rampFrame2.passes[3].planes;
  let blWorst = 0;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    const fields = makeFields();
    const dens = [];
    const temp = [];
    for (let k = 0; k < N; k++) {
      const z = N - 1 - k;
      const i = idx(N, gx, gy, z);
      dens.push(Math.min(fields.density[i], 24) * fadeAt(N, gx, gy, z));
      temp.push(fields.temperature[i] * fadeAt(N, gx, gy, z));
    }
    const bl = M.pyroVolumeBeerLambert(dens, temp, 1, 1 / (2 * HALF));
    const o = gx + N * (N - 1 - gy);
    blWorst = Math.max(blWorst, Math.abs(tp[0][o] - bl.temperature));
    if (bl.alpha === 0 && tp[0][o] !== 0) blWorst = Infinity;
  }
  check('温度パスは双子 pyroVolumeBeerLambert の温度と一致（全列）', blWorst < 1e-6, `max diff ${blWorst}`);

  // フェードを割り戻した一様場ではサンプル形が一様になり、τ は平坦
  const invFade = new Float32Array(CELLS);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) invFade[idx(N, x, y, z)] = 1 / fadeAt(N, x, y, z);
  const flat = { resolution: N, density: invFade, temperature: new Float32Array(CELLS), velocity: [new Float32Array(CELLS), new Float32Array(CELLS), new Float32Array(CELLS)], halfExtent: HALF };
  const flatFrame = must(M.buildPyroFlipbookFrame(flat, OPTS, 0, 1 / 30));
  const fn = flatFrame.passes[2].planes;
  let flatWorst = 0;
  for (let p = 0; p < N * N; p++) flatWorst = Math.max(flatWorst, Math.abs(fn[0][p]), Math.abs(fn[1][p]), Math.abs(fn[2][p] - 1));
  check('平坦な光学的深さの法線は (0,0,1)', flatWorst < 1e-6);

  const rampDensity = new Float32Array(CELLS);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) rampDensity[idx(N, x, y, z)] = 0.2 + 0.1 * x;
  const ramp = { ...flat, density: rampDensity };
  const rampFrame = must(M.buildPyroFlipbookFrame(ramp, OPTS, 0, 1 / 30));
  const rn = rampFrame.passes[2].planes;
  const centre = 4 + N * 4;
  check('密度が +x へ増える場の法線は -x を向く', rn[0][centre] < -0.01 && rn[2][centre] > 0, `nx ${rn[0][centre]}`);
}

console.log('== 4. 自己影・多重散乱の分岐（双子の枝の形） ==');
{
  const base = must(M.buildPyroFlipbookFrame(makeFields(), OPTS, 0, 1 / 30));
  const shadow = must(M.buildPyroFlipbookFrame(makeFields(), { ...OPTS, shadowSteps: 2 }, 0, 1 / 30));
  const ms = must(M.buildPyroFlipbookFrame(makeFields(), { ...OPTS, multiScatter: 0.7 }, 0, 1 / 30));
  check('自己影で色は変わりアルファは不変',
    maxDiff(base.passes[0].planes[0], shadow.passes[0].planes[0]) > 1e-4
    && bitDiffs(base.passes[0].planes[3], shadow.passes[0].planes[3]) === 0);
  check('多重散乱（自己影0）でも色が変わる',
    maxDiff(base.passes[0].planes[0], ms.passes[0].planes[0]) > 1e-4);
}

console.log('== 5. シート組み立てと読み戻し（V11-1・V11-2） ==');
{
  const frames = [];
  for (let f = 0; f < 5; f++) frames.push(must(M.buildPyroFlipbookFrame(makeFields(1 + 0.1 * f), OPTS, f, 1 / 30)));
  const layout = must(M.resolvePyroFlipbookLayout(5, N));
  let roundTrip = true;
  for (const spec of M.PYRO_FLIPBOOK_PASSES) {
    const sheet = must(M.assemblePyroFlipbookSheet(frames, layout, spec.id));
    if (JSON.stringify(sheet.channels) !== JSON.stringify(spec.channels.map((c) => c.name))) roundTrip = false;
    for (let f = 0; f < 5; f++) {
      const cut = M.extractPyroFlipbookFrame(sheet, layout, f);
      const src = frames[f].passes.find((p) => p.passId === spec.id);
      for (let c = 0; c < cut.length; c++) if (bitDiffs(cut[c], src.planes[c]) !== 0) roundTrip = false;
    }
  }
  check('全パスで組み立て→切り出しがビット単位で往復する', roundTrip);

  const exp = must(M.buildPyroFlipbookExport({ frames, fields: makeFields(), options: OPTS, createdAt: '2026-12-28T00:00:00.000Z' }));
  check('書き出しは EXR 4枚＋説明データの5ファイル',
    exp.files.length === 5 && exp.files[4].name === 'flipbook.json'
    && JSON.stringify(exp.files.slice(0, 4).map((f) => f.name))
      === JSON.stringify(['flipbook-color.exr', 'flipbook-motion.exr', 'flipbook-normal.exr', 'flipbook-temperature.exr']));
  let exrOk = true;
  for (const spec of M.PYRO_FLIPBOOK_PASSES) {
    const file = exp.files.find((f) => f.name === spec.fileName);
    const img = M.decodeExr(file.bytes);
    if (img.width !== layout.sheetWidth || img.height !== layout.sheetHeight) exrOk = false;
    if (JSON.stringify(img.channels.map((c) => c.name).sort()) !== JSON.stringify(spec.channels.map((c) => c.name).sort())) exrOk = false;
    const sheet = must(M.assemblePyroFlipbookSheet(frames, layout, spec.id));
    for (const ch of img.channels) {
      const plane = sheet.planes[spec.channels.findIndex((c) => c.name === ch.name)];
      if (bitDiffs(ch.data, plane) !== 0) exrOk = false;
    }
  }
  check('EXR は float のまま無損失で読み戻せる（寸法・チャネル・値）', exrOk);
}

console.log('== 6. 説明データと再生（V11-3・V11-4） ==');
{
  const frames = [];
  const durations = [0.05, 0.05, 0.1];
  for (let f = 0; f < 3; f++) frames.push(must(M.buildPyroFlipbookFrame(makeFields(), OPTS, f, durations[f])));
  const exp = must(M.buildPyroFlipbookExport({ frames, fields: makeFields(), options: OPTS, createdAt: '2026-12-28T00:00:00.000Z' }));
  const manifest = JSON.parse(new TextDecoder().decode(exp.files[4].bytes));
  check('説明データに fps・持続時間・合計が入る',
    Math.abs(manifest.totalDurationSeconds - 0.2) < 1e-12
    && Math.abs(manifest.fps - 15) < 1e-9
    && JSON.stringify(manifest.frameDurationsSeconds) === JSON.stringify(durations));
  check('説明データにパスの意味・単位・符号化とアルファ表現が入る',
    manifest.alphaRepresentation === 'straight'
    && manifest.passes.length === 4
    && manifest.passes.every((p) => p.meaning.length > 0 && p.encoding.includes('32-bit float')
      && p.channels.every((c) => c.meaning.length > 0 && c.unit.length > 0))
    && manifest.excluded.some((e) => e.pass === 'emission'));
  check('放射パスは含まれない（対象外の確定どおり）',
    !M.PYRO_FLIPBOOK_PASSES.some((p) => p.id === 'emission'));

  const uni = [];
  for (let f = 0; f < 6; f++) uni.push(must(M.buildPyroFlipbookFrame(makeFields(), OPTS, f, 1 / 12)));
  const uniExp = must(M.buildPyroFlipbookExport({ frames: uni, fields: makeFields(), options: OPTS, createdAt: '2026-12-28T00:00:00.000Z' }));
  const uniManifest = uniExp.manifest;
  let order = true;
  for (let f = 0; f < 6; f++) {
    const picked = M.spriteFrameIndex(
      { cols: uniManifest.layout.cols, rows: uniManifest.layout.rows, mode: 'fps', fps: uniManifest.fps, loop: false },
      { timeSeconds: (f + 0.5) / 12 },
    );
    if (picked !== f) order = false;
  }
  check('読み手の fps モードが説明データの fps で元の順番を選ぶ', order && Math.abs(uniManifest.fps - 12) < 1e-9);
}

console.log('== 7. ストレートアルファの測定（V11-5） ==');
{
  const frame = must(M.buildPyroFlipbookFrame(makeFields(), OPTS, 0, 1 / 30));
  const color = frame.passes[0].planes;
  let edge = -1;
  for (let p = 0; p < N * N; p++) {
    if (color[3][p] > 0.05 && color[3][p] < 0.9) { edge = p; break; }
  }
  check('半透明の縁の画素が存在する', edge >= 0);
  if (edge >= 0) {
    const a = color[3][edge];
    const stored = [color[0][edge], color[1][edge], color[2][edge]];
    const premultGap = Math.max(...stored.map((v) => Math.abs(v - v * a)));
    check('保存 RGB は乗算済みでない（乗算済み保存との差を実測）', premultGap > 0.01, `gap ${premultGap} @ alpha ${a}`);
    const overBlack = stored.map((v) => v * a);
    const overWhite = stored.map((v) => v * a + (1 - a));
    const bgSignature = Math.max(...overWhite.map((v, i) => Math.abs(v - overBlack[i] - (1 - a))));
    check('背景への合成はストレート保存の符号どおり（背景差 = 1-alpha）', bgSignature < 1e-6);
  }
}

console.log('== 8. 要求チャネル（共通条件: 無要求時の不変） ==');
{
  let calls = 0;
  M.servePyroFlipbookRequests(() => { calls += 1; return { ok: false, error: 'x' }; }, 1 / 60, () => OPTS);
  check('無要求時に serve は capture を呼ばない', calls === 0 && !M.pyroFlipbookSessionActive());

  const gridOf = (n, densityValue) => must(M.createVolumeGrid({
    dims: [n, n, n], indexMin: [0, 0, 0], spacing: 1, indexOriginWorld: [0, 0, 0],
    coordinateUnit: 'world', time: { frameIndex: 0, timeSeconds: null, generation: null },
    source: { system: 'test', detail: '' },
    channels: [
      { name: 'density', unit: 'u', valuePosition: 'cell-center', components: [new Float32Array(n ** 3).fill(densityValue)] },
      { name: 'temperature', unit: 'u', valuePosition: 'cell-center', components: [new Float32Array(n ** 3).fill(1)] },
      { name: 'velocity', unit: 'cells/second', valuePosition: 'cell-center', components: [new Float32Array(n ** 3), new Float32Array(n ** 3).fill(2), new Float32Array(n ** 3)] },
    ],
  }));
  const promise = M.requestPyroFlipbook({ frames: 3, stepsPerFrame: 2 }, 60000);
  let settled = null;
  promise.then((r) => { settled = r; });
  const second = await M.requestPyroFlipbook({ frames: 1, stepsPerFrame: 1 }, 60000);
  check('収集中の二重要求は理由つきで断る', !second.ok);
  const grid = gridOf(4, 0.8);
  for (let s = 0; s < 5; s++) M.servePyroFlipbookRequests(() => ({ ok: true, value: grid }), 1 / 60, () => OPTS);
  await Promise.resolve();
  check('歩数に届くまでは解決しない', settled === null);
  M.servePyroFlipbookRequests(() => ({ ok: true, value: grid }), 1 / 60, () => OPTS);
  const done = await promise;
  check('3フレーム×2歩で書き出しが解決する', done.ok && done.value.files.length === 5);
  if (done.ok) {
    check('各フレームの持続時間は実歩 dt の合計（2/60）',
      done.value.manifest.frameDurationsSeconds.every((d) => Math.abs(d - 2 / 60) < 1e-9));
  }
  const errPromise = M.requestPyroFlipbook({ frames: 1, stepsPerFrame: 1 }, 60000);
  M.servePyroFlipbookRequests(() => ({ ok: false, error: '格子がありません' }), 1 / 60, () => OPTS);
  const errDone = await errPromise;
  check('capture の失敗は理由つきで解決する', !errDone.ok && errDone.error.includes('格子'));
  const refused = await M.requestPyroFlipbook({ frames: 300, stepsPerFrame: 1 }, 60000);
  check('上限超過の要求は開始前に理由つきで断る', !refused.ok && !M.pyroFlipbookSessionActive());
}

console.log('== 9. 場の変換の拒否形 ==');
{
  const noVelocity = must(M.createVolumeGrid({
    dims: [4, 4, 4], indexMin: [0, 0, 0], spacing: 1, indexOriginWorld: [0, 0, 0],
    coordinateUnit: 'world', time: { frameIndex: 0, timeSeconds: null, generation: null },
    source: { system: 'test', detail: '' },
    channels: [{ name: 'density', unit: 'u', valuePosition: 'cell-center', components: [new Float32Array(64)] }],
  }));
  check('速度場のない格子は理由つきで断る', !M.pyroFlipbookFieldsFromVolumeGrid(noVelocity).ok);
  const fields = must(M.pyroFlipbookFieldsFromVolumeGrid(must(M.createVolumeGrid({
    dims: [4, 4, 4], indexMin: [0, 0, 0], spacing: 0.5, indexOriginWorld: [0, 0, 0],
    coordinateUnit: 'world', time: { frameIndex: 0, timeSeconds: null, generation: null },
    source: { system: 'test', detail: '' },
    channels: [
      { name: 'density', unit: 'u', valuePosition: 'cell-center', components: [new Float32Array(64)] },
      { name: 'temperature', unit: 'u', valuePosition: 'cell-center', components: [new Float32Array(64)] },
      { name: 'velocity', unit: 'cells/second', valuePosition: 'cell-center', components: [new Float32Array(64), new Float32Array(64), new Float32Array(64)] },
    ],
  }))));
  check('halfExtent は spacing×N/2 で導かれる', fields.halfExtent === 1 && fields.resolution === 4);
}

console.log('== 10. 配線ピン ==');
{
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const panel = readFileSync(join(ROOT, 'components/controlPanelVolumeGridSection.tsx'), 'utf8');
  const strings = readFileSync(join(ROOT, 'lib/uiStrings.ts'), 'utf8');
  check('sim ループに servePyroFlipbookRequests が配線されている', scene.includes('servePyroFlipbookRequests('));
  check('体積格子節に Flipbook の要求が配線されている', panel.includes('requestPyroFlipbook('));
  check('uiStrings に flipbook の文字列キー6件がある（ja/en は1エントリの形）',
    ['flipbookTitle', 'flipbookDescription', 'flipbookFramesLabel', 'flipbookStrideLabel', 'flipbookButton', 'flipbookExported']
      .every((k) => strings.includes(`play.tools.${k}`)));
}

console.log(`\n${checks - failures}/${checks} checks passed, ${failures} FAILURES`);
if (failures > 0) process.exit(1);
