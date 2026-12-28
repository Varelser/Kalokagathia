#!/usr/bin/env node
// point-cloud-ingest-u73-s1-508.test.mjs — #508
// U7-3 第1単位 S1（点群ファイル読み込み）の専用テスト。
//
// 目的: brief brief-u73-s1-20261225.md の完了条件 S1-1〜S1-6 と
// 先行部分（共通契約6項目）を固定する。
// - S1-1: XYZ が読める
// - S1-2: LAS と LAZ の両方が読める（LAZ は LAS 版と点単位で一致）
// - S1-3: 属性つき PLY の色・強度・法線を属性として取り込める
//   （同じ位置で属性だけ違う入力が取り込み後も区別できる）
// - S1-4: 欠落・不正・未対応・補完を区別して知らせる
// - S1-5: 点群を黙って GS にしない（GS 固有属性つき PLY は
//   S3 側へ回す分類で返り、一般点群にはならない）
// - S1-6: 座標軸・原点・単位の規約を残す（入力側の宣言は
//   変換しても記録に残る）
// - 共通契約: 資産ID（取り込み日＋連番）／確定版（整数・
//   取り込みごとに +1）／来歴（ファイル名・取得元・日時が
//   無い資産は作らない）／座標規約／属性の型と意味／
//   欠落の表現（0で埋めず値なしの印）
//
// Run: node scripts/point-cloud-ingest-u73-s1-508.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LAZDATA = process.env.POINT_CLOUD_LAZDATA ?? join(ROOT, '..', 'lazdata');

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64');
  return import(url);
}

const ingest = await load('lib/pointCloudIngest.ts');
const contract = await load('lib/pointCloudContract.ts');
const { ingestPointCloudFile, ingestedPointCloudToDataTable, POINT_CLOUD_MAX_POINTS } = ingest;

const WHEN = new Date('2026-12-25T12:00:00.000Z');
const baseInput = (fileName, bytes, extra = {}) => ({
  fileName, source: 'unit-test fixture', bytes, ingestedAt: WHEN, sequence: 7, ...extra,
});

// ---------------------------------------------------------------------------
// 共通契約（先行部分）
// ---------------------------------------------------------------------------
{
  const id = contract.mintPointCloudAssetId(WHEN, 7);
  check('契約: 資産IDは取り込み日＋連番の形', id === '20261225-0007', id);
  check('契約: 確定版は最初の取り込みで1', contract.nextPointCloudRevision(undefined, true) === 1);
  check('契約: 内容が変わる取り込みで確定版+1', contract.nextPointCloudRevision(3, true) === 4);
  check('契約: 内容が変わらない再取り込みでは確定版は据え置き', contract.nextPointCloudRevision(3, false) === 3);
  check('契約: 単位の換算（cm は 0.01）', contract.pointCloudUnitToMetres('cm') === 0.01);
  check('契約: 未宣言の単位は換算不能として null', contract.pointCloudUnitToMetres('unspecified') === null);
  // 座標の写像: z-up 右手 → (x, z, -y)
  const m = contract.pointCloudAxisMap({ upAxis: 'z', handedness: 'right', unit: 'm' });
  check('契約: z-up右手の写像は (x, z, -y)', m[0] === 0 && m[1] === 1 && m[2] === 2 && m[3] === 1 && m[4] === 1 && m[5] === -1, m.join(','));
  const ident = contract.pointCloudAxisMap({ upAxis: 'y', handedness: 'right', unit: 'm' });
  check('契約: y-up右手の写像は恒等', ident[1] === 1 && ident[3] === 1 && ident[5] === 1 && ident[0] === 0 && ident[2] === 1 && ident[4] === 2);
}

// ---------------------------------------------------------------------------
// S1-1: XYZ
// ---------------------------------------------------------------------------
{
  const text = [
    'x y z intensity label',
    '1 2 3 10 100',
    '4 5 6 20 200',
    '7 8 9 30 300',
  ].join('\n');
  const r = ingestPointCloudFile(baseInput('sample.xyz', new TextEncoder().encode(text)));
  check('S1-1: XYZ が取り込める', r.status === 'ingested', JSON.stringify(r).slice(0, 200));
  if (r.status === 'ingested') {
    const c = r.cloud;
    check('S1-1: 点数は3', c.pointCount === 3);
    check('S1-1: 位置は製品規約のまま（y-up 既定・メートル未宣言で等倍）',
      c.positions[0] === 1 && c.positions[1] === 2 && c.positions[2] === 3);
    const intensity = c.attributes.find((a) => a.name === 'intensity');
    check('S1-1: ヘッダ名つき属性が残る', !!intensity && intensity.values[1] === 20);
    check('来歴: ファイル名・取得元・日時が記録に残る',
      c.provenance.fileName === 'sample.xyz' && c.provenance.source === 'unit-test fixture' && c.provenance.ingestedAt === WHEN.toISOString());
    check('来歴: 資産IDが採番される', c.identity.assetId === '20261225-0007', c.identity.assetId);
    check('来歴: 確定版は1', c.identity.revision === 1);
    check('S1-6: 入力側の座標宣言が記録に残る', c.declaredCoordinates.upAxis === 'y' && c.declaredCoordinates.unit === 'unspecified');
  }
  // 来歴なしは作らない
  const noProv = ingestPointCloudFile({ fileName: '', source: '', bytes: new TextEncoder().encode('1 2 3'), ingestedAt: WHEN });
  check('契約: 来歴が無い入力は資産を作らず拒否', noProv.status === 'rejected');
}

// ---------------------------------------------------------------------------
// S1-4: 欠落・不正の区別（XYZ）
// ---------------------------------------------------------------------------
{
  const text = [
    '1 2 3 10',
    'bad row here x',
    '4 5 6 ',      // 属性セル欠落
    '7 8 9 30',
  ].join('\n');
  const r = ingestPointCloudFile(baseInput('holes.xyz', new TextEncoder().encode(text)));
  check('S1-4: 欠落・不正を含む XYZ も取り込める', r.status === 'ingested');
  if (r.status === 'ingested') {
    const c = r.cloud;
    check('S1-4: 位置が不正な行は落とされ点数は2でなく3', c.pointCount === 3, String(c.pointCount));
    const kinds = c.issues.map((i) => i.kind);
    check('S1-4: 不正（invalid）が知らされる', kinds.includes('invalid'));
    check('S1-4: 欠落（missing）が知らされる', kinds.includes('missing'));
    const attr = c.attributes[0];
    check('S1-4: 欠落は0で埋めず値なしの印（NaN）で保持', !!attr && Number.isNaN(attr.values[1]) && attr.missingCount === 1);
  }
}

// ---------------------------------------------------------------------------
// LAS ビルダ（形式0／3／7、非圧縮）
// ---------------------------------------------------------------------------
function buildLas({ format = 0, points, extraVlr = null, versionMinor = 4, pointCountOverride = null }) {
  const recordSizes = { 0: 20, 3: 34, 7: 36 };
  const recordLength = recordSizes[format];
  const headerSize = versionMinor === 4 ? 375 : 227;
  const vlrBytes = extraVlr ? 54 + extraVlr.length : 0;
  const offsetToPointData = headerSize + vlrBytes;
  const buf = new Uint8Array(offsetToPointData + points.length * recordLength);
  const v = new DataView(buf.buffer);
  buf.set([0x4c, 0x41, 0x53, 0x46], 0); // LASF
  buf[24] = 1; buf[25] = versionMinor;
  v.setUint16(94, headerSize, true);
  v.setUint32(96, offsetToPointData, true);
  v.setUint32(100, extraVlr ? 1 : 0, true);
  buf[104] = format;
  v.setUint16(105, recordLength, true);
  const count = pointCountOverride ?? points.length;
  v.setUint32(107, versionMinor === 4 ? 0 : count, true);
  v.setFloat64(131, 0.001, true); v.setFloat64(139, 0.001, true); v.setFloat64(147, 0.001, true);
  v.setFloat64(155, 0, true); v.setFloat64(163, 0, true); v.setFloat64(171, 0, true);
  if (versionMinor === 4) v.setBigUint64(247, BigInt(count), true);
  if (extraVlr) {
    const userId = 'LASF_Spec';
    for (let i = 0; i < userId.length; i++) buf[headerSize + 2 + i] = userId.charCodeAt(i);
    v.setUint16(headerSize + 18, 4, true);
    v.setUint16(headerSize + 20, extraVlr.length, true);
    buf.set(extraVlr, headerSize + 54);
  }
  points.forEach((p, i) => {
    const q = offsetToPointData + i * recordLength;
    v.setInt32(q, Math.round(p[0] / 0.001), true);
    v.setInt32(q + 4, Math.round(p[1] / 0.001), true);
    v.setInt32(q + 8, Math.round(p[2] / 0.001), true);
    if (format === 3 || format === 7) {
      v.setFloat64(q + 20, 12345.5 + i, true); // gpsTime
    }
    if (format === 3) {
      v.setUint16(q + 28, 100 + i, true); // R
      v.setUint16(q + 30, 200 + i, true); // G
      v.setUint16(q + 32, 300 + i, true); // B
    }
    if (format === 7) {
      v.setUint16(q + 12, 42, true); // intensity
      v.setUint16(q + 30, 1000, true); // R
      v.setUint16(q + 32, 2000, true); // G
      v.setUint16(q + 34, 3000, true); // B
    }
  });
  return buf;
}

{
  const las = buildLas({ format: 3, points: [[1, 2, 3], [4, 5, 6]] });
  const r = ingestPointCloudFile(baseInput('cloud.las', las));
  check('S1-2: LAS（形式3）が取り込める', r.status === 'ingested', JSON.stringify(r).slice(0, 200));
  if (r.status === 'ingested') {
    const c = r.cloud;
    check('S1-2: LAS の点数は2', c.pointCount === 2);
    // LAS は z-up: 製品規約では (x, z, -y)
    check('S1-6: LAS は z-up として変換される (x, z, -y)',
      c.positions[0] === 1 && c.positions[1] === 3 && c.positions[2] === -2,
      Array.from(c.positions.slice(0, 3)).join(','));
    check('S1-6: LAS の入力側宣言（z-up）が記録に残る', c.declaredCoordinates.upAxis === 'z');
    const color = c.attributes.find((a) => a.name === 'color');
    check('S1-2: LAS の色が属性として残る', !!color && color.values[0] === 100 && color.values[5] === 301);
    const gps = c.attributes.find((a) => a.name === 'gpsTime');
    check('S1-2: LAS の GPS 時刻が属性として残る', !!gps && gps.values[1] === 12346.5);
    check('形式: LAS は sourceFormat=las', c.sourceFormat === 'las');
  }
  const las7 = buildLas({ format: 7, points: [[0.5, 1.5, 2.5]] });
  const r7 = ingestPointCloudFile(baseInput('cloud7.las', las7));
  check('S1-2: LAS 1.4 形式7が取り込める', r7.status === 'ingested');
  if (r7.status === 'ingested') {
    const inten = r7.cloud.attributes.find((a) => a.name === 'intensity');
    check('S1-2: 形式7の強度が属性として残る', !!inten && inten.values[0] === 42 && inten.kind === 'intensity');
  }
  // 規模の線: ヘッダ申告が上限超えなら読み始める前に拒否
  const huge = buildLas({ format: 0, points: [[1, 2, 3]], pointCountOverride: POINT_CLOUD_MAX_POINTS + 1 });
  const rh = ingestPointCloudFile(baseInput('huge.las', huge));
  check('規模: 上限超えは拒否され unsupported で知らされる',
    rh.status === 'rejected' && rh.issues.some((i) => i.kind === 'unsupported'));
  // 未対応の版は拒否
  const badVer = buildLas({ format: 0, points: [[1, 2, 3]], versionMinor: 4 });
  badVer[25] = 5;
  const rb = ingestPointCloudFile(baseInput('v15.las', badVer));
  check('S1-4: 未対応の LAS 版は拒否される', rb.status === 'rejected');
}

// ---------------------------------------------------------------------------
// S1-4: LAS Extra Bytes の nodata は欠落として区別される
// ---------------------------------------------------------------------------
{
  // Extra Bytes VLR: u16 属性 'depth' 1件、nodata=9999、scale=0.5
  const spec = new Uint8Array(192);
  const sv = new DataView(spec.buffer);
  spec[2] = 3; // data_type 3 = u16, 1 component
  const nm = 'depth';
  for (let i = 0; i < nm.length; i++) spec[4 + i] = nm.charCodeAt(i);
  sv.setBigInt64(40, 9999n, true); // no_data
  sv.setFloat64(112, 0.5, true);   // scale
  const las = buildLas({ format: 0, points: [[1, 2, 3], [4, 5, 6]], extraVlr: spec });
  // 記録長を 22 に直し、余分バイトへ値を書く
  const v = new DataView(las.buffer, las.byteOffset, las.byteLength);
  v.setUint16(105, 22, true);
  const headerSize = v.getUint16(94, true);
  const off = v.getUint32(96, true);
  // 点データは元の間隔（20）で書かれているため、22間隔で組み直す
  const rebuilt = new Uint8Array(off + 2 * 22);
  rebuilt.set(las.subarray(0, off), 0);
  for (let i = 0; i < 2; i++) {
    rebuilt.set(las.subarray(off + i * 20, off + i * 20 + 20), off + i * 22);
    const rv = new DataView(rebuilt.buffer);
    rv.setUint16(off + i * 22 + 20, i === 0 ? 100 : 9999, true);
  }
  void headerSize;
  const r = ingestPointCloudFile(baseInput('extra.las', rebuilt));
  check('Extra Bytes: 属性つき LAS が取り込める', r.status === 'ingested', JSON.stringify(r).slice(0, 200));
  if (r.status === 'ingested') {
    const depth = r.cloud.attributes.find((a) => a.name === 'depth');
    check('Extra Bytes: 追加属性は名前つきで残り、意味不明の印（kind=unknown）',
      !!depth && depth.kind === 'unknown');
    check('Extra Bytes: scale が適用される', !!depth && depth.values[0] === 50);
    check('S1-4: nodata は欠落として NaN で保持され missing で知らされる',
      !!depth && Number.isNaN(depth.values[1]) && depth.missingCount === 1 &&
      r.cloud.issues.some((i) => i.kind === 'missing' && i.attribute === 'depth'));
  }
}

// ---------------------------------------------------------------------------
// S1-2: LAZ 実データ（laspy テストデータ、LAS 版との点単位一致）
// ---------------------------------------------------------------------------
{
  const simpleLasPath = join(LAZDATA, 'simple.las');
  const simpleLazPath = join(LAZDATA, 'simple.laz');
  check('LAZ検証データが置かれている', existsSync(simpleLasPath) && existsSync(simpleLazPath), LAZDATA);
  if (existsSync(simpleLasPath) && existsSync(simpleLazPath)) {
    const a = ingestPointCloudFile(baseInput('simple.las', readFileSync(simpleLasPath)));
    const b = ingestPointCloudFile(baseInput('simple.laz', readFileSync(simpleLazPath)));
    check('S1-2: LAS 版が取り込める', a.status === 'ingested');
    check('S1-2: LAZ 版が取り込める', b.status === 'ingested', JSON.stringify(b).slice(0, 300));
    if (a.status === 'ingested' && b.status === 'ingested') {
      check('S1-2: LAZ と LAS の点数が一致', a.cloud.pointCount === b.cloud.pointCount,
        `${a.cloud.pointCount} vs ${b.cloud.pointCount}`);
      let posOk = a.cloud.positions.length === b.cloud.positions.length;
      for (let i = 0; i < a.cloud.positions.length && posOk; i++) {
        if (!near(a.cloud.positions[i], b.cloud.positions[i], 1e-9)) posOk = false;
      }
      check('S1-2: LAZ の展開位置が LAS と点単位で一致', posOk);
      const attrEq = (name) => {
        const x = a.cloud.attributes.find((t) => t.name === name);
        const y = b.cloud.attributes.find((t) => t.name === name);
        if (!x || !y) return false;
        for (let i = 0; i < x.values.length; i++) if (x.values[i] !== y.values[i]) return false;
        return true;
      };
      check('S1-2: LAZ の GPS 時刻が LAS と一致', attrEq('gpsTime'));
      check('S1-2: LAZ の色が LAS と一致', attrEq('color'));
      check('S1-2: LAZ の強度が LAS と一致', attrEq('intensity'));
      check('形式: LAZ は sourceFormat=laz', b.cloud.sourceFormat === 'laz');
    }
  }
  const evlrLas = join(LAZDATA, '1_4_w_evlr.las');
  const evlrLaz = join(LAZDATA, '1_4_w_evlr.laz');
  if (existsSync(evlrLas) && existsSync(evlrLaz)) {
    const a = ingestPointCloudFile(baseInput('1_4_w_evlr.las', readFileSync(evlrLas)));
    const b = ingestPointCloudFile(baseInput('1_4_w_evlr.laz', readFileSync(evlrLaz)));
    check('S1-2: LAS 1.4 形式6（layered LAZ）が取り込める', b.status === 'ingested', JSON.stringify(b).slice(0, 300));
    if (a.status === 'ingested' && b.status === 'ingested') {
      let posOk = a.cloud.pointCount === b.cloud.pointCount;
      for (let i = 0; i < a.cloud.positions.length && posOk; i++) {
        if (!near(a.cloud.positions[i], b.cloud.positions[i], 1e-9)) posOk = false;
      }
      check('S1-2: 形式6 LAZ の展開位置が LAS と点単位で一致', posOk);
      const attrEq = (name) => {
        const x = a.cloud.attributes.find((t) => t.name === name);
        const y = b.cloud.attributes.find((t) => t.name === name);
        if (!x || !y) return false;
        for (let i = 0; i < x.values.length; i++) if (x.values[i] !== y.values[i]) return false;
        return true;
      };
      check('S1-2: 形式6 LAZ の分類・スキャン角が LAS と一致',
        attrEq('classification') && attrEq('scanAngle') && attrEq('gpsTime'));
    }
  }
  const extraLaz = join(LAZDATA, 'extra.laz');
  if (existsSync(extraLaz)) {
    const r = ingestPointCloudFile(baseInput('extra.laz', readFileSync(extraLaz)));
    check('S1-2: Extra Bytes つき LAZ が取り込める', r.status === 'ingested', JSON.stringify(r).slice(0, 300));
    if (r.status === 'ingested') {
      const colors = r.cloud.attributes.find((t) => t.name === 'Colors');
      check('Extra Bytes: LAZ の追加属性 Colors が3成分で残る', !!colors && colors.components === 3);
      const flags = r.cloud.attributes.find((t) => t.name === 'Flags');
      check('Extra Bytes: LAZ の追加属性 Flags が残る', !!flags);
    }
  }
  const autzen = join(LAZDATA, 'autzen_trim.laz');
  if (existsSync(autzen)) {
    const r = ingestPointCloudFile(baseInput('autzen_trim.laz', readFileSync(autzen)));
    check('S1-2: 複数チャンクの LAZ（110,000点）が取り込める',
      r.status === 'ingested' && r.cloud.pointCount === 110000,
      r.status === 'ingested' ? String(r.cloud.pointCount) : JSON.stringify(r).slice(0, 200));
    if (r.status === 'ingested') {
      let finite = true;
      for (let i = 0; i < r.cloud.positions.length; i++) if (!Number.isFinite(r.cloud.positions[i])) finite = false;
      check('S1-2: 複数チャンク LAZ の位置は全て有限', finite);
    }
  }
}

// ---------------------------------------------------------------------------
// S1-3 / S1-5: PLY
// ---------------------------------------------------------------------------
function buildPlyAscii({ withGs = false, tint = 0 } = {}) {
  const lines = [
    'ply', 'format ascii 1.0', 'element vertex 2',
    'property float x', 'property float y', 'property float z',
    'property float nx', 'property float ny', 'property float nz',
    'property uchar red', 'property uchar green', 'property uchar blue',
    'property float intensity',
  ];
  if (withGs) lines.push('property float f_dc_0', 'property float scale_0', 'property float rot_0');
  lines.push('end_header');
  lines.push(`1 2 3 0 0 1 ${200 + tint} 100 50 0.5${withGs ? ' 0.1 1 0' : ''}`);
  lines.push(`4 5 6 0 1 0 ${210 + tint} 110 60 0.25${withGs ? ' 0.2 1 0' : ''}`);
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

{
  const r = ingestPointCloudFile(baseInput('cloud.ply', buildPlyAscii()));
  check('S1-3: 属性つき PLY（ascii）が取り込める', r.status === 'ingested', JSON.stringify(r).slice(0, 200));
  if (r.status === 'ingested') {
    const c = r.cloud;
    const color = c.attributes.find((a) => a.name === 'color');
    const normal = c.attributes.find((a) => a.name === 'normal');
    const inten = c.attributes.find((a) => a.name === 'intensity');
    check('S1-3: 色が属性として残る', !!color && color.kind === 'color' && color.values[0] === 200);
    check('S1-3: 法線が属性として残る', !!normal && normal.kind === 'normal' && normal.values[2] === 1);
    check('S1-3: 強度が属性として残る', !!inten && inten.kind === 'intensity' && inten.values[1] === 0.25);
  }
  // 同じ位置・違う属性 → 区別できる
  const r2 = ingestPointCloudFile(baseInput('cloud2.ply', buildPlyAscii({ tint: 5 })));
  check('S1-3: 同じ位置で属性だけ違う入力が取り込み後も区別できる',
    r.status === 'ingested' && r2.status === 'ingested' &&
    r.cloud.positions[0] === r2.cloud.positions[0] &&
    r.cloud.attributes.find((a) => a.name === 'color').values[0] !==
    r2.cloud.attributes.find((a) => a.name === 'color').values[0]);
  // GS 固有属性 → S3 側へ回す分類
  const gs = ingestPointCloudFile(baseInput('splat.ply', buildPlyAscii({ withGs: true })));
  check('S1-5: GS 固有属性つき PLY は一般点群にならず gaussian-splat 分類で返る',
    gs.status === 'gaussian-splat', gs.status);
  // binary PLY
  const binHeader = [
    'ply', 'format binary_little_endian 1.0', 'element vertex 1',
    'property float x', 'property float y', 'property float z',
    'property float intensity', 'end_header',
  ].join('\n') + '\n';
  const head = new TextEncoder().encode(binHeader);
  const body = new Uint8Array(16);
  const bv = new DataView(body.buffer);
  bv.setFloat32(0, 9, true); bv.setFloat32(4, 8, true); bv.setFloat32(8, 7, true); bv.setFloat32(12, 0.75, true);
  const binPly = new Uint8Array(head.length + body.length);
  binPly.set(head, 0); binPly.set(body, head.length);
  const rb = ingestPointCloudFile(baseInput('bin.ply', binPly));
  check('S1-3: binary PLY が取り込める',
    rb.status === 'ingested' && rb.cloud.positions[0] === 9 && rb.cloud.positions[1] === 8 && rb.cloud.positions[2] === 7,
    JSON.stringify(rb).slice(0, 200));
}

// ---------------------------------------------------------------------------
// 橋渡し: DataTable 化で欠落が null として残る
// ---------------------------------------------------------------------------
{
  const text = ['1 2 3 10', '4 5 6 '].join('\n');
  const r = ingestPointCloudFile(baseInput('bridge.xyz', new TextEncoder().encode(text)));
  check('橋渡し: 取り込める', r.status === 'ingested');
  if (r.status === 'ingested') {
    const { table, truncated } = ingestedPointCloudToDataTable(r.cloud);
    check('橋渡し: DataTable の列は x/y/z＋属性', table.columns.length === 4 && table.rows.length === 2);
    check('橋渡し: 欠落は null で残る（0に化けない）', table.rows[1][3] === null);
    check('橋渡し: 切り捨てなし', truncated === false);
  }
}

console.log(`point-cloud-ingest-u73-s1-508: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
