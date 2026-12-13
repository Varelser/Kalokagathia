// e03-s1a-strand-xpbd.test.mjs — E03-S1a XPBD 鎖の双子の登録線テスト
//
// 登録線は設計文書 e03-s1a-strand-xpbd-design-20261202.md §3
// (W2 の応答の線は同節の改訂つき)。双子は lib/gpgpuStrandXpbd.ts。
//   W0 静定: 有限 / ひずみ <= 2% / 先端の横変位 <= 全長の 1% / 決定性
//   W1 定常風: 応答の狭義単調 / 先端変位 <= 全長 x 1.02 / 有限 / ひずみ
//   W2 突風: 応答 >= 同強さの定常変位の 0.5 倍 / 回復窓 <= 0.5 倍
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');

const ENTRY = join(here, '.e03s1a-entry.ts');
const BUNDLE = join(here, '.e03s1a-bundle.mjs');
writeFileSync(ENTRY, `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandXpbd.ts'))};\n`);
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond) {
  if (cond) console.log('PASS', name);
  else { failures++; console.log('FAIL', name); }
}
function record(name, value) { console.log('RECORD', name, value); }

const DT = 1 / 60;
const GRAV = -240;
const WIND_ACCEL = 120; // 風の強さ 1.0 -> 横加速度 120
const STRAND_LEN = 80; // 8 セグメント x 10

function meanTipLateral(state) {
  let sum = 0;
  for (let s = 0; s < state.strandStart.length; s++) {
    const tip = M.strandTipPosition(state, s);
    const rootPos = M.strandRootPosition(state, s);
    sum += Math.hypot(tip[0] - rootPos[0], tip[2] - rootPos[2]);
  }
  return sum / state.strandStart.length;
}
function maxTipRootDist(state) {
  let max = 0;
  for (let s = 0; s < state.strandStart.length; s++) {
    const tip = M.strandTipPosition(state, s);
    const rootPos = M.strandRootPosition(state, s);
    const d = Math.hypot(tip[0] - rootPos[0], tip[1] - rootPos[1], tip[2] - rootPos[2]);
    if (d > max) max = d;
  }
  return max;
}
function run(state, steps, windAt) {
  for (let s = 1; s <= steps; s++) {
    M.stepStrandBundle(state, { wind: windAt(s), gravityY: GRAV }, DT);
  }
}

// ── W0: 静定 ────────────────────────────────────────────────
{
  const a = M.createStrandBundle();
  const b = M.createStrandBundle();
  run(a, 600, () => [0, 0, 0]);
  run(b, 600, () => [0, 0, 0]);
  record('w0 maxStrain', M.strandMaxStrain(a));
  record('w0 meanTipLateral', meanTipLateral(a));
  ok('w0 all finite', M.strandAllFinite(a));
  ok('w0 max strain <= 2%', M.strandMaxStrain(a) <= 0.02);
  ok('w0 tip lateral <= 1% of length', meanTipLateral(a) <= STRAND_LEN * 0.01);
  ok('w0 determinism (bit-identical hash)', M.strandBundleHash(a) === M.strandBundleHash(b));
}

// ── W1: 定常風の単調応答 ────────────────────────────────────
let steadyAt2 = 0;
{
  let prev = -1;
  for (const w of [0.5, 1.0, 2.0]) {
    const st = M.createStrandBundle();
    run(st, 600, () => [0, 0, w * WIND_ACCEL]);
    const d = meanTipLateral(st);
    record(`w1 wind ${w} meanTipLateral`, d);
    record(`w1 wind ${w} maxTipRootDist`, maxTipRootDist(st));
    record(`w1 wind ${w} maxStrain`, M.strandMaxStrain(st));
    ok(`w1 wind ${w} all finite`, M.strandAllFinite(st));
    ok(`w1 wind ${w} max strain <= 2%`, M.strandMaxStrain(st) <= 0.02);
    ok(`w1 wind ${w} tip bounded by length x 1.02`, maxTipRootDist(st) <= STRAND_LEN * 1.02 && d <= STRAND_LEN * 1.02);
    ok(`w1 wind ${w} strictly monotone response`, d > prev);
    prev = d;
    if (w === 2.0) steadyAt2 = d;
  }
}

// ── W2: 突風と回復 ──────────────────────────────────────────
{
  const st = M.createStrandBundle();
  let d480 = 0;
  const windowVals = [];
  for (let s = 1; s <= 720; s++) {
    const w = s > 240 && s <= 480 ? 2.0 : 0;
    M.stepStrandBundle(st, { wind: [0, 0, w * WIND_ACCEL], gravityY: GRAV }, DT);
    if (s === 480) d480 = meanTipLateral(st);
    if (s >= 660) windowVals.push(meanTipLateral(st));
  }
  const recovery = windowVals.reduce((x, y) => x + y, 0) / windowVals.length;
  record('w2 meanD(480)', d480);
  record('w2 steady at 2.0 (from w1)', steadyAt2);
  record('w2 recovery window mean', recovery);
  ok('w2 all finite', M.strandAllFinite(st));
  ok('w2 gust response >= 0.5 x steady', d480 >= 0.5 * steadyAt2);
  ok('w2 recovery <= 0.5 x gust-end', recovery <= 0.5 * d480);
}

// ── E03S1A-1/-2: degenerate step inputs stay finite ──────────
{
  const input = { wind: [3, 0, 0], gravityY: -9.8 };
  const st = M.createStrandBundle({ strandCount: 4, particlesPerStrand: 5 });
  const before = M.strandBundleHash(st);
  M.stepStrandBundle(st, input, 0);
  M.stepStrandBundle(st, input, -1 / 60);
  M.stepStrandBundle(st, input, Number.NaN);
  ok('E03S1A-1: dt <= 0 / NaN steps are no-ops', M.strandBundleHash(st) === before
    && M.strandAllFinite(st));
  M.stepStrandBundle(st, input, 1 / 60);
  ok('E03S1A-1: a normal step still advances and stays finite',
    M.strandBundleHash(st) !== before && M.strandAllFinite(st));
  const hot = M.createStrandBundle({ strandCount: 4, particlesPerStrand: 5, damping: 5 });
  for (let s = 0; s < 30; s++) M.stepStrandBundle(hot, input, 1 / 60);
  ok('E03S1A-2: damping > 1 cannot amplify velocities', M.strandAllFinite(hot)
    && Math.max(...hot.velocities.map(Math.abs)) < 1e6,
    `maxV=${Math.max(...hot.velocities.map(Math.abs))}`);
  const bad = M.createStrandBundle({ strandCount: 2, particlesPerStrand: 3, segmentLength: 0 });
  ok('E03S1A-2: segmentLength 0 falls back to the default',
    bad.params.segmentLength === M.STRAND_BUNDLE_DEFAULTS.segmentLength
    && Number.isFinite(M.strandMaxStrain(bad)));
}

if (failures > 0) {
  console.log(`${failures} FAILURES`);
  process.exit(1);
}
console.log('ALL PASS');
