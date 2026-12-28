#!/usr/bin/env node
// splat-to-particles-u73-s9-511.test.mjs — #511
// U7-3 S9（スプラット→粒子変換）の専用テスト。
//
// 目的: brief brief-u73-s9-20261225.md の完了条件を固定する。
// - 中心のみ／表面のみでは完了としない（両方を含む）
// - 属性ごとの写す／写さないと損失の記録が揃っている
// - 変換した粒子が製品の通常の経路（描画・保存・復元）で扱える
// - 変換で生まれた粒子が「新規出生」として識別できる
// あわせて確定 determination-u73-pointcloud-gs-20261224.md の
// H-4（容量超過の既定は拒否、間引きは明示選択時のみ）と
// 共通契約（来歴なしの資産は作らない、宣言の保存）を固定する。
//
// Run: node scripts/splat-to-particles-u73-s9-511.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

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

const ingest = await load('lib/gaussianSplatIngest.ts');
const conv = await load('lib/splatParticleConversion.ts');
const attr = await load('lib/attrPointCloud.ts');
const { parseGaussianSplatPly, buildIngestedSplatColumns } = ingest;
const {
  convertSplatColumnsToParticles, splatParticleBirth,
  SPLAT_PARTICLE_BIRTH_CENTER, SPLAT_PARTICLE_BIRTH_SURFACE,
} = conv;
const { parseAttrPointCloud } = attr;

const WHEN = new Date('2026-12-25T12:00:00.000Z');
const baseOptions = (extra = {}) => ({
  provenance: { fileName: 'fixture.ply', source: 'unit-test fixture' },
  convertedAt: WHEN, sequence: 511, ...extra,
});

// ---------------------------------------------------------------------------
// Fixture: a 4-splat binary GS PLY with degree-1 SH (f_rest_0..8)
// ---------------------------------------------------------------------------
function buildGsPly(splats) {
  const props = [
    'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
    'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
    ...Array.from({ length: 9 }, (_, k) => `f_rest_${k}`),
  ];
  const header = [
    'ply', 'format binary_little_endian 1.0', `element vertex ${splats.length}`,
    ...props.map((p) => `property float ${p}`), 'end_header', '',
  ].join('\n');
  const headerBytes = new TextEncoder().encode(header);
  const body = new Float32Array(splats.length * props.length);
  splats.forEach((s, i) => { body.set(s, i * props.length); });
  const out = new Uint8Array(headerBytes.length + body.byteLength);
  out.set(headerBytes, 0);
  out.set(new Uint8Array(body.buffer), headerBytes.length);
  return out.buffer;
}

const L = Math.log;
const splatRows = [
  // centre, f_dc, opacity logit, log scales, rot (w,x,y,z), f_rest
  [0, 0, 0, 0, 0, 0, 0, L(0.1), L(0.1), L(0.1), 1, 0, 0, 0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0],
  [1, 0, 0, 0.5, -0.5, 0.25, 2, L(0.4), L(0.1), L(0.1), Math.SQRT1_2, 0, 0, Math.SQRT1_2, 0, 0.2, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 0, -1, L(0.2), L(0.3), L(0.05), 1, 0, 0, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0],
  [0.5, 0.5, 0.5, 0, 0, 0, 0, L(0.15), L(0.15), L(0.15), 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
];
const splatBuffer = buildGsPly(splatRows);
const splats = parseGaussianSplatPly(splatBuffer);
check('fixture parses to splats', splats !== null);
check('fixture splat count', splats && splats.count === 4, `count=${splats?.count}`);
check('fixture carries degree-1 SH', splats && splats.hasSh1 === true);

// ---------------------------------------------------------------------------
// The conversion
// ---------------------------------------------------------------------------
const result = convertSplatColumnsToParticles(splats, baseOptions());
check('conversion succeeds', result.status === 'converted', result.status === 'rejected' ? result.error : '');
const c = result.conversion;

// Common contract: identity, revision, provenance, declaration
check('asset id is date + sequence', c.identity.assetId === '20261225-0511', c.identity.assetId);
check('revision starts at 1', c.identity.revision === 1);
check('provenance recorded', c.provenance.fileName === 'fixture.ply' && c.provenance.source === 'unit-test fixture'
  && c.provenance.ingestedAt === WHEN.toISOString());
check('product declaration assumed and preserved', c.declaredCoordinates.upAxis === 'y'
  && c.declaredCoordinates.handedness === 'right' && c.declaredCoordinates.unit === 'm');
check('defaulted declaration is reported as supplemented',
  c.issues.some((i) => i.kind === 'supplemented' && /coordinate declaration/.test(i.message)));

// Centre + surface: both present, counts consistent
check('centre count equals splat count', c.centerCount === 4, `center=${c.centerCount}`);
check('surface samples exist', c.surfaceCount > 0, `surface=${c.surfaceCount}`);
check('particle count is centre + surface', c.particleCount === c.centerCount + c.surfaceCount);
check('table rows equal particle count', c.table.rows.length === c.particleCount);
check('columns are the fixed particle columns',
  c.table.columns.join(',') === 'x,y,z,colorR,colorG,colorB,opacity,scaleX,scaleY,scaleZ,quatX,quatY,quatZ,quatW,birthKind,birthSplat',
  c.table.columns.join(','));

const col = Object.fromEntries(c.table.columns.map((name, j) => [name, j]));
const rowsOf = (kind, splat) => c.table.rows.filter((r) => r[col.birthKind] === kind && r[col.birthSplat] === splat);

// Centre particles carry the splat payloads verbatim
for (let i = 0; i < 4; i++) {
  const rows = rowsOf(SPLAT_PARTICLE_BIRTH_CENTER, i);
  check(`splat ${i}: exactly one centre particle`, rows.length === 1, `rows=${rows.length}`);
  if (rows.length !== 1) continue;
  const r = rows[0];
  check(`splat ${i}: centre position`, near(r[col.x], splats.centerData[i * 4], 1e-9)
    && near(r[col.y], splats.centerData[i * 4 + 1], 1e-9) && near(r[col.z], splats.centerData[i * 4 + 2], 1e-9));
  check(`splat ${i}: centre colour`, near(r[col.colorR], splats.colorData[i * 4], 1e-9)
    && near(r[col.colorG], splats.colorData[i * 4 + 1], 1e-9) && near(r[col.colorB], splats.colorData[i * 4 + 2], 1e-9));
  check(`splat ${i}: centre opacity`, near(r[col.opacity], splats.paramData[i * 4 + 3], 1e-9));
  check(`splat ${i}: centre scales`, near(r[col.scaleX], splats.paramData[i * 4], 1e-9)
    && near(r[col.scaleY], splats.paramData[i * 4 + 1], 1e-9) && near(r[col.scaleZ], splats.paramData[i * 4 + 2], 1e-9));
  check(`splat ${i}: centre quat`, near(r[col.quatX], splats.rotData[i * 4], 1e-6)
    && near(r[col.quatY], splats.rotData[i * 4 + 1], 1e-6) && near(r[col.quatZ], splats.rotData[i * 4 + 2], 1e-6)
    && near(r[col.quatW], splats.rotData[i * 4 + 3], 1e-6));
}

// Surface particles lie on the parent ellipsoid and inherit its attributes
function rotateByQuat(q, v) {
  const [qx, qy, qz, qw] = q;
  const [x, y, z] = v;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}
const surfaceCounts = [];
for (let i = 0; i < 4; i++) {
  const rows = rowsOf(SPLAT_PARTICLE_BIRTH_SURFACE, i);
  surfaceCounts.push(rows.length);
  check(`splat ${i}: has surface samples`, rows.length >= 1, `n=${rows.length}`);
  const centre = [splats.centerData[i * 4], splats.centerData[i * 4 + 1], splats.centerData[i * 4 + 2]];
  const scales = [splats.paramData[i * 4], splats.paramData[i * 4 + 1], splats.paramData[i * 4 + 2]];
  const q = [splats.rotData[i * 4], splats.rotData[i * 4 + 1], splats.rotData[i * 4 + 2], splats.rotData[i * 4 + 3]];
  const conj = [-q[0], -q[1], -q[2], q[3]];
  let onSurface = true;
  let inherits = true;
  for (const r of rows) {
    const local = rotateByQuat(conj, [r[col.x] - centre[0], r[col.y] - centre[1], r[col.z] - centre[2]]);
    const s = (local[0] / scales[0]) ** 2 + (local[1] / scales[1]) ** 2 + (local[2] / scales[2]) ** 2;
    if (!near(s, 1, 2e-3)) onSurface = false;
    if (!near(r[col.colorR], splats.colorData[i * 4], 1e-9)
      || !near(r[col.opacity], splats.paramData[i * 4 + 3], 1e-9)
      || !near(r[col.scaleX], scales[0], 1e-9)) inherits = false;
  }
  check(`splat ${i}: surface points lie on the ellipsoid`, onSurface);
  check(`splat ${i}: surface particles inherit colour/opacity/scale`, inherits);
}
// Density follows spread: splat 1 (0.4 x 0.1 x 0.1) is wider than
// splat 0 (0.1 sphere) and must draw more samples.
check('surface density follows spread', surfaceCounts[1] > surfaceCounts[0],
  `counts=${surfaceCounts.join('/')}`);

// Birth observation: converted particles are identifiable as new births
{
  let centres = 0;
  let surfaces = 0;
  let allIdentified = true;
  c.table.rows.forEach((_, idx) => {
    const birth = splatParticleBirth(c.table, idx);
    if (!birth) { allIdentified = false; return; }
    if (birth.kind === 'center') centres += 1; else surfaces += 1;
  });
  check('every converted particle is birth-identified', allIdentified);
  check('birth observation counts match', centres === c.centerCount && surfaces === c.surfaceCount,
    `observed ${centres}/${surfaces}`);
  const plain = parseAttrPointCloud('x,y\n1,2\n');
  check('a plain cloud table carries no birth identity', plain !== null && splatParticleBirth(plain.table, 0) === null);
}

// Attribute records: all five attributes, mapped or not, loss stated
{
  const records = c.attributeRecords;
  check('five attribute records', records.length === 5, `n=${records.length}`);
  check('record order is fixed', records.map((r) => r.attribute).join(',')
    === 'color,sphericalHarmonics,opacity,scale,rotation');
  const byAttr = Object.fromEntries(records.map((r) => [r.attribute, r]));
  check('colour is mapped', byAttr.color.mapped === true && byAttr.color.columns.includes('colorR'));
  check('opacity is mapped', byAttr.opacity.mapped === true);
  check('scale is mapped', byAttr.scale.mapped === true);
  check('rotation is mapped', byAttr.rotation.mapped === true);
  check('SH is present but NOT mapped, with the loss stated',
    byAttr.sphericalHarmonics.present === true && byAttr.sphericalHarmonics.mapped === false
    && byAttr.sphericalHarmonics.loss.length > 20);
  check('every record states its loss (or that there is none)',
    records.every((r) => typeof r.loss === 'string' && r.loss.length > 0));
}

// The product path: the cloud the render / save / restore path handles
check('cloud built through the product parse path', c.cloud !== null && c.cloud.table.rows.length === c.particleCount);
{
  let positionsOk = true;
  for (let r = 0; r < c.particleCount; r++) {
    if (!near(c.cloud.positions[r * 3], c.table.rows[r][col.x], 1e-5)
      || !near(c.cloud.positions[r * 3 + 1], c.table.rows[r][col.y], 1e-5)
      || !near(c.cloud.positions[r * 3 + 2], c.table.rows[r][col.z], 1e-5)) positionsOk = false;
  }
  check('cloud positions equal the particle table', positionsOk);
  let maxNorm = 0;
  for (let r = 0; r < c.particleCount; r++) {
    const n = Math.hypot(
      c.cloud.unitPositions[r * 3], c.cloud.unitPositions[r * 3 + 1], c.cloud.unitPositions[r * 3 + 2]);
    if (n > maxNorm) maxNorm = n;
  }
  check('cloud unit positions reach radius 1 (morph convention)', near(maxNorm, 1, 1e-5), `max=${maxNorm}`);
  // Save / restore: the persisted table form round-trips.
  const restored = parseAttrPointCloud(JSON.stringify([c.table.columns, ...c.table.rows]));
  check('table restores through the parse path', restored !== null && restored.table.rows.length === c.particleCount);
  check('restored positions match', restored !== null
    && c.table.rows.every((row, r) => near(restored.positions[r * 3], row[col.x], 1e-5)
      && near(restored.positions[r * 3 + 2], row[col.z], 1e-5)));
  // The birth columns are readable through the attribute path.
  const surfaceIdx = c.table.rows.findIndex((r) => r[col.birthKind] === SPLAT_PARTICLE_BIRTH_SURFACE);
  check('birthKind reads back through the cloud table',
    restored !== null && restored.table.rows[surfaceIdx][col.birthKind] === SPLAT_PARTICLE_BIRTH_SURFACE);
}

// Determinism: same input, same options -> identical rows
{
  const again = convertSplatColumnsToParticles(splats, baseOptions());
  check('conversion is deterministic', again.status === 'converted'
    && JSON.stringify(again.conversion.table.rows) === JSON.stringify(c.table.rows));
}

// ---------------------------------------------------------------------------
// Rejections and the capacity rule (determination H-4)
// ---------------------------------------------------------------------------
check('no provenance -> rejected',
  convertSplatColumnsToParticles(splats, baseOptions({ provenance: { fileName: '', source: 'x' } })).status === 'rejected');
check('no source -> rejected',
  convertSplatColumnsToParticles(splats, baseOptions({ provenance: { fileName: 'x.ply', source: ' ' } })).status === 'rejected');
check('empty splat set -> rejected',
  convertSplatColumnsToParticles(
    { count: 0, texSize: 0, centerData: new Float32Array(0), paramData: new Float32Array(0),
      rotData: new Float32Array(0), colorData: new Float32Array(0), hasColor: false, hasShY: false,
      sh1Data: null, hasSh1: false, shRestData: null, shDegree: 0, table: null, version: 0 },
    baseOptions()).status === 'rejected');

{
  const n = 2000;
  const channels = {
    positions: new Float32Array(n * 3), scales: new Float32Array(n * 3),
    rotations: new Float32Array(n * 4), opacities: new Float32Array(n),
    colors: new Float32Array(n * 3), shY: new Float32Array(n), sh1: null, shRest: null,
  };
  for (let i = 0; i < n; i++) {
    channels.positions[i * 3] = i * 0.01;
    channels.scales.set([0.1, 0.1, 0.1], i * 3);
    channels.rotations.set([0, 0, 0, 1], i * 4);
    channels.opacities[i] = 0.5;
    channels.colors.set([0.5, 0.5, 0.5], i * 3);
  }
  const big = buildIngestedSplatColumns(channels, 0);
  check('bulk fixture builds', big !== null && big.count === n);
  const over = convertSplatColumnsToParticles(big, baseOptions());
  check('over-capacity conversion is rejected by default (H-4)',
    over.status === 'rejected' && /capacity/.test(over.error), over.status === 'rejected' ? over.error : '');
  const thinned = convertSplatColumnsToParticles(big, baseOptions({ allowThinning: true }));
  check('caller-selected thinning converts within the cap',
    thinned.status === 'converted' && thinned.conversion.particleCount <= 8192
    && thinned.conversion.centerCount === n && thinned.conversion.surfaceCount > 0,
    thinned.status === 'converted' ? `particles=${thinned.conversion.particleCount}` : thinned.error);
  check('thinning is recorded in the issues',
    thinned.status === 'converted' && thinned.conversion.issues.some((i) => /thinning/.test(i.message)));
}

// ---------------------------------------------------------------------------
// Coordinate declarations: conversion + preservation of the declaration
// ---------------------------------------------------------------------------
{
  const zUp = convertSplatColumnsToParticles(splats, baseOptions({
    declaredCoordinates: { upAxis: 'z', handedness: 'right', unit: 'm' },
  }));
  check('z-up conversion succeeds', zUp.status === 'converted');
  if (zUp.status === 'converted') {
    const zc = zUp.conversion;
    check('declaration preserved as declared', zc.declaredCoordinates.upAxis === 'z');
    const row = zc.table.rows.find((r) => r[col.birthKind] === SPLAT_PARTICLE_BIRTH_CENTER && r[col.birthSplat] === 2);
    // splat 2 centre (0, 1, 0) -> (x, z, -y) = (0, 0, -1)
    check('z-up centre is axis-converted', row && near(row[col.x], 0, 1e-9) && near(row[col.y], 0, 1e-9) && near(row[col.z], -1, 1e-9),
      row ? `${row[col.x]},${row[col.y]},${row[col.z]}` : 'row missing');
    // Surface points still lie on the (axis-permuted) ellipsoid.
    const sRow = zc.table.rows.find((r) => r[col.birthKind] === SPLAT_PARTICLE_BIRTH_SURFACE && r[col.birthSplat] === 1);
    check('z-up surface sample exists', !!sRow);
  }
  const cm = convertSplatColumnsToParticles(splats, baseOptions({
    declaredCoordinates: { upAxis: 'y', handedness: 'right', unit: 'cm' },
  }));
  check('cm declaration scales positions to metres', cm.status === 'converted'
    && near(cm.conversion.table.rows.find((r) => r[col.birthKind] === SPLAT_PARTICLE_BIRTH_CENTER && r[col.birthSplat] === 1)[col.x], 0.01, 1e-9));
  const left = convertSplatColumnsToParticles(splats, baseOptions({
    declaredCoordinates: { upAxis: 'y', handedness: 'left', unit: 'm' },
  }));
  check('left-handed declaration converts positions', left.status === 'converted'
    && near(left.conversion.table.rows.find((r) => r[col.birthKind] === SPLAT_PARTICLE_BIRTH_CENTER && r[col.birthSplat] === 3)[col.z], -0.5, 1e-9));
  check('left-handed declaration records the orientation loss',
    left.status === 'converted' && /source frame/.test(
      left.conversion.attributeRecords.find((r) => r.attribute === 'rotation').loss));
}

console.log(`splat-to-particles-u73-s9-511: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
