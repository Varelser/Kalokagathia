#!/usr/bin/env node
/**
 * verify-thumbs — カタログサムネイルの異常トリアージ分類器。
 *
 * ink-studio 由来の診断スパイク v3（2026-11-20 実証: 正解ラベル再現 65/65、
 * 撮り直し結果との一致 62/65、対象外の誤検出 39/1601、既知未改善 22/22 捕捉）を
 * 正本へ移植したもの。アプリ本体は無変更で、既存画像の統計だけで判定するため
 * 実 GPU ゲートは不要。
 *
 * 使い方:
 *   node scripts/verify-thumbs.mjs [thumbsDir] [--json out.json] [--strict]
 *   node scripts/verify-thumbs.mjs --selftest
 *   node scripts/verify-thumbs.mjs --channels-check [thumbsDir] [--limit N]
 *
 * 既定の thumbsDir は配信ツリーの catalog/thumbs（../site/catalog/thumbs）。
 * --strict のとき異常（REVIEW を除く）が 1 件でもあれば exit 1。
 * --selftest はスパイクのチャンネルキャッシュで分類器の再現値を検証する。
 * --channels-check は実ファイルから再計算したチャンネルをスパイクの
 * キャッシュと突き合わせ、デコード差の大きさを報告する。
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Canvas, loadImage } from 'skia-canvas';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_THUMBS = path.resolve(PROJECT_ROOT, '..', 'site', 'catalog', 'thumbs');
const SPIKE_DIR = path.join(os.homedir(), 'workspace', 'diag-spike-kalokagathia');
const PRO_DIR = path.join(os.homedir(), 'workspace', 'kalokagathia-pro');

export const BLACK_FAMILY = new Set(['BLACK_EMPTY', 'DARK_SPARSE']);
export const WHITE_FAMILY = new Set(['WHITEOUT', 'WHITE_HEAVY']);
export const ABNORMAL = new Set([...BLACK_FAMILY, ...WHITE_FAMILY]);
export const CLASSES = ['BLACK_EMPTY', 'WHITEOUT', 'WHITE_HEAVY', 'DARK_SPARSE', 'REVIEW_BIMODAL', 'OK'];

/** スパイク v3 の分類規則そのまま（入力は丸め済みチャンネル）。 */
export function classifyThumbChannels(ch) {
  if (ch.black_ratio >= 0.35 && ch.white_ratio >= 0.35) return 'REVIEW_BIMODAL';
  if (ch.white_ratio >= 0.90 && ch.entropy < 0.15) return 'WHITEOUT';
  if (ch.black_ratio >= 0.97 && ch.lit_ratio < 0.03 && ch.entropy < 0.08) return 'BLACK_EMPTY';
  const structured = ch.edge_density >= 0.01 || ch.entropy >= 0.30;
  if (ch.white_ratio >= 0.60 && !structured) return 'WHITEOUT';
  if (ch.black_ratio >= 0.97 && ch.edge_density < 0.005) return 'BLACK_EMPTY';
  if (ch.white_ratio >= 0.25 && !structured) return 'WHITE_HEAVY';
  if (ch.mean < 25 && ch.lit_ratio < 0.10 && !structured) return 'DARK_SPARSE';
  return 'OK';
}

const round = (v, dp) => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

function percentile(sorted, p) {
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

/**
 * RGBA ピクセルからスパイクと同一定義のチャンネルを計算する。
 * 輝度は PIL convert("L") と同じ ITU-R 601-2 の固定小数点式。
 * 返り値はスパイクのキャッシュと同じ丸め（mean 2dp / p50・p95 1dp /
 * 比率 4dp / entropy 3dp）。
 */
export function channelsFromPixels(data, width, height) {
  const n = width * height;
  const luma = new Float64Array(n);
  let sum = 0;
  let black = 0;
  let white = 0;
  let lit = 0;
  const hist = new Float64Array(32);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const l = (data[o] * 19595 + data[o + 1] * 38470 + data[o + 2] * 7471 + 32768) >> 16;
    luma[i] = l;
    sum += l;
    if (l <= 8) black++;
    if (l >= 250) white++;
    if (l > 16) lit++;
    hist[Math.min(31, (l / 8) | 0)]++;
  }
  let ent = 0;
  for (let b = 0; b < 32; b++) {
    if (hist[b] > 0) {
      const p = hist[b] / n;
      ent -= p * Math.log2(p);
    }
  }
  let edgeHits = 0;
  let edgeTotal = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width - 1; x++) {
      if (Math.abs(luma[row + x + 1] - luma[row + x]) > 24) edgeHits++;
      edgeTotal++;
    }
  }
  for (let y = 0; y < height - 1; y++) {
    const row = y * width;
    const next = (y + 1) * width;
    for (let x = 0; x < width; x++) {
      if (Math.abs(luma[next + x] - luma[row + x]) > 24) edgeHits++;
      edgeTotal++;
    }
  }
  const sorted = Float64Array.from(luma).sort();
  return {
    mean: round(sum / n, 2),
    p50: round(percentile(sorted, 50), 1),
    p95: round(percentile(sorted, 95), 1),
    black_ratio: round(black / n, 4),
    white_ratio: round(white / n, 4),
    lit_ratio: round(lit / n, 4),
    edge_density: round(edgeHits / edgeTotal, 4),
    entropy: round(ent / 5, 3),
  };
}

export async function channelsFromFile(file) {
  const img = await loadImage(file);
  const canvas = new Canvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, img.width, img.height);
  return channelsFromPixels(imageData.data, img.width, img.height);
}

async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);

async function scanDir(dir) {
  const files = (await readdir(dir))
    .filter((f) => IMAGE_EXT.has(path.extname(f).toLowerCase()))
    .sort();
  const rows = await mapPool(files, 4, async (f) => {
    const id = f.replace(/\.[^.]+$/, '');
    try {
      const ch = await channelsFromFile(path.join(dir, f));
      return { id, file: f, cls: classifyThumbChannels(ch), channels: ch };
    } catch (err) {
      return { id, file: f, cls: 'ERROR', error: String(err && err.message || err) };
    }
  });
  return rows;
}

function summarize(rows) {
  const counts = {};
  for (const c of CLASSES) counts[c] = 0;
  counts.ERROR = 0;
  for (const r of rows) counts[r.cls] = (counts[r.cls] || 0) + 1;
  return counts;
}

async function loadSpikeFixtures() {
  const cache = JSON.parse(await readFile(path.join(SPIKE_DIR, 'channels_cache.json'), 'utf8'));
  const targets = JSON.parse(await readFile(path.join(PRO_DIR, 'thumbfix53-targets.json'), 'utf8'));
  const results = JSON.parse(await readFile(path.join(PRO_DIR, 'thumbfix53-work', 'results.json'), 'utf8'));
  return { cache, targets, unimproved: new Set(results.summary.unimproved) };
}

async function runSelftest() {
  const { cache, targets, unimproved } = await loadSpikeFixtures();
  const blackIds = targets.black.map((e) => e.id);
  const whiteIds = targets.white.map((e) => e.id);
  const targetIds = [...blackIds, ...whiteIds];
  const tset = new Set(targetIds);

  let aHit = 0;
  for (const [ids, fam] of [[blackIds, BLACK_FAMILY], [whiteIds, WHITE_FAMILY]]) {
    for (const id of ids) if (fam.has(classifyThumbChannels(cache.orig[id]))) aHit++;
  }
  let bAgree = 0;
  for (const id of targetIds) {
    const cls = classifyThumbChannels(cache.now[id]);
    const expectOk = !unimproved.has(id);
    if (expectOk === (cls === 'OK')) bAgree++;
  }
  let controlAbnormal = 0;
  let controlReview = 0;
  let controlTotal = 0;
  for (const [id, ch] of Object.entries(cache.now)) {
    if (tset.has(id)) continue;
    controlTotal++;
    const cls = classifyThumbChannels(ch);
    if (ABNORMAL.has(cls)) controlAbnormal++;
    if (cls === 'REVIEW_BIMODAL') controlReview++;
  }

  const checks = [
    ['A ラベル再現', aHit, 65, targetIds.length],
    ['B 撮り直し一致', bAgree, 62, targetIds.length],
    ['対照 異常', controlAbnormal, 39, controlTotal],
    ['対照 要目視', controlReview, 12, controlTotal],
  ];
  let ok = true;
  for (const [name, got, want, total] of checks) {
    const pass = got === want;
    ok = ok && pass;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${got}/${total} (スパイク実測 ${want})`);
  }
  console.log(ok ? 'selftest: スパイク v3 の実測値を完全再現' : 'selftest: スパイク実測と不一致');
  return ok ? 0 : 1;
}

async function runChannelsCheck(dir, limit) {
  const { cache } = await loadSpikeFixtures();
  const ids = Object.keys(cache.now)
    .filter((id) => ['.jpg', '.jpeg', '.png', '.webp'].some((ext) => existsSync(path.join(dir, id + ext))))
    .slice(0, limit);
  const keys = ['mean', 'p50', 'p95', 'black_ratio', 'white_ratio', 'lit_ratio', 'edge_density', 'entropy'];
  const maxDiff = Object.fromEntries(keys.map((k) => [k, 0]));
  let clsAgree = 0;
  const rows = await mapPool(ids, 4, async (id) => {
    const ext = ['.jpg', '.jpeg', '.png', '.webp'].find((e) => existsSync(path.join(dir, id + e)));
    const ch = await channelsFromFile(path.join(dir, id + ext));
    return { id, ch };
  });
  const meanDiffs = [];
  for (const { id, ch } of rows) {
    const ref = cache.now[id];
    for (const k of keys) maxDiff[k] = Math.max(maxDiff[k], Math.abs(ch[k] - ref[k]));
    meanDiffs.push({ id, d: Math.abs(ch.mean - ref.mean) });
    if (classifyThumbChannels(ch) === classifyThumbChannels(ref)) clsAgree++;
  }
  meanDiffs.sort((a, b) => b.d - a.d);
  const median = meanDiffs.length ? meanDiffs[Math.floor(meanDiffs.length / 2)].d : 0;
  console.log(`channels-check: ${rows.length} 件をキャッシュと比較`);
  for (const k of keys) console.log(`  ${k}: 最大差 ${maxDiff[k]}`);
  console.log(`  mean 差の中央値: ${median} / 大きい順3件: ${meanDiffs.slice(0, 3).map((r) => `${r.id}(${r.d})`).join(', ')}`);
  console.log(`  分類一致: ${clsAgree}/${rows.length}`);
  return 0;
}

function parseArgs(argv) {
  const opts = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit') opts.limit = Number(argv[++i]);
    else if (a === '--json') opts.json = argv[++i];
    else if (a === '--selftest') opts.selftest = true;
    else if (a === '--channels-check') opts.channelsCheck = true;
    else if (a === '--strict') opts.strict = true;
    else if (!a.startsWith('--')) opts.positional.push(a);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selftest) process.exit(await runSelftest());
  const dir = opts.positional[0] || DEFAULT_THUMBS;
  if (opts.channelsCheck) {
    process.exit(await runChannelsCheck(dir, opts.limit || 60));
  }
  const rows = await scanDir(dir);
  const counts = summarize(rows);
  const flagged = rows.filter((r) => r.cls !== 'OK');
  console.log(`verify-thumbs: ${rows.length} 件走査 (${dir})`);
  for (const c of [...CLASSES, 'ERROR']) {
    if (counts[c]) console.log(`  ${c}: ${counts[c]}`);
  }
  for (const r of flagged) {
    const ch = r.channels || {};
    console.log(`  [${r.cls}] ${r.id} mean=${ch.mean} black=${ch.black_ratio} white=${ch.white_ratio} edge=${ch.edge_density} entropy=${ch.entropy}${r.error ? ' ' + r.error : ''}`);
  }
  if (opts.json) {
    await writeFile(opts.json, JSON.stringify({ dir, scanned: rows.length, counts, flagged }, null, 1));
    console.log(`  JSON: ${opts.json}`);
  }
  const abnormal = flagged.filter((r) => ABNORMAL.has(r.cls)).length;
  if (opts.strict && abnormal > 0) {
    console.log(`strict: 異常 ${abnormal} 件のため exit 1`);
    process.exit(1);
  }
  process.exit(counts.ERROR ? 1 : 0);
}

// Run as CLI only when executed directly, so other scripts (headless-sweep)
// can import the classifier without triggering a scan.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
