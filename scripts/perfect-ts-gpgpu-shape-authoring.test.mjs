#!/usr/bin/env node
// perfect-ts-gpgpu-shape-authoring.test.mjs — 単位 #359
// PERFECT-TS-GPGPUSHAPEAUTHORING
//
// 対象: lib/gpgpuShapeAuthoring.ts（CSG 操作列の著述）の
// テスト強化。変異実測（2026-12-15）で生き残った24件を対象に、
// 定数・パース境界・ロフト生成を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-gpgpu-shape-authoring.test.mjs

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
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/gpgpuShapeAuthoring.ts');
const parse = (steps) => M.parseShapeAuthoring(JSON.stringify({ steps }));
const prim = (extra = {}) => ({ op: 'union', operand: { type: 'primitive', kind: 'cube', size: 3, segments: 8, offset: [9, 8, 7], ...extra } });

// ---- 定数 -------------------------------------------------------------------
check('MAX_STEPS', M.SHAPE_AUTHORING_MAX_STEPS === 16);
check('MAX_LENGTH', M.SHAPE_AUTHORING_MAX_LENGTH === 262144);
check('LOFT_MAX_SECTIONS', M.SHAPE_AUTHORING_LOFT_MAX_SECTIONS === 8);

// ---- primitive のパース ---------------------------------------------------------
const p1 = parse([prim()]);
check('primitive が残る', p1.def.steps.length === 1 && p1.def.steps[0].operand.type === 'primitive');
check('size と offset を保持', p1.def.steps[0].operand.size === 3
  && JSON.stringify(p1.def.steps[0].operand.offset) === '[9,8,7]');
check('size 上限は 64', parse([prim({ size: 100 })]).def.steps[0].operand.size === 64);
check('offset 2要素は原点', JSON.stringify(parse([prim({ offset: [1, 2] })]).def.steps[0].operand.offset) === '[0,0,0]');
check('offset 非配列は原点', JSON.stringify(parse([prim({ offset: { length: 3, 0: 9, 1: 8, 2: 7 } })]).def.steps[0].operand.offset) === '[0,0,0]');
const infSize = M.parseShapeAuthoring('{"steps":[{"op":"union","operand":{"type":"primitive","kind":"cube","size":1e999}}]}');
check('size 無限大は既定 2', infSize.def.steps[0].operand.size === 2);
check('operand null は落とす', parse([{ op: 'union', operand: null }]).def.steps.length === 0);
check('operand 文字列は落とす', parse([{ op: 'union', operand: 'x' }]).def.steps.length === 0);
check('未知 kind は落とす', parse([prim({ kind: 'bogus' })]).def.steps.length === 0);

// ---- extrude のパース -------------------------------------------------------------
const extrude = (profile) => ({ op: 'difference', operand: { type: 'extrude', profile, size: 2, height: 3 } });
check('extrude が残る', parse([prim(), extrude('square')]).def.steps.length === 2);
check('extrude custom は落とす', parse([extrude('custom')]).def.steps.length === 0);
check('extrude 不正 profile は落とす', parse([extrude('bogus')]).def.steps.length === 0);

// ---- loft のパース ------------------------------------------------------------------
const section = (z, profile = 'square') => ({ profile, size: 2, segments: 4, z, scale: 1, rotationDegrees: 0 });
const loft = (sections) => ({ op: 'union', operand: { type: 'loft', sections, pointsPerSection: 4, offset: [0, 0, 0] } });
check('loft 2断面が残る', parse([loft([section(0), section(2)])]).def.steps.length === 1);
check('loft 1断面は落とす', parse([loft([section(0)])]).def.steps.length === 0);
const many = parse([loft(Array.from({ length: 10 }, (_, i) => section(i)))]);
check('loft 断面は 8 件まで', many.def.steps[0].operand.sections.length === 8);
const mixed = parse([loft([section(0), null, 'x', section(1, 'custom'), section(2, 'bogus'), section(3)])]);
check('loft 不正断面だけ落とす', mixed.def.steps.length === 1
  && mixed.def.steps[0].operand.sections.length === 2
  && mixed.def.steps[0].operand.sections.every((s) => s.profile === 'square'));

// ---- ロフト生成（キャップの向き） -------------------------------------------------------
const mesh = M.buildLoftMesh({
  type: 'loft',
  sections: [
    { profile: 'square', size: 2, segments: 4, z: 1, scale: 1, rotationDegrees: 0 },
    { profile: 'square', size: 2, segments: 4, z: 3, scale: 1, rotationDegrees: 0 },
  ],
  pointsPerSection: 4,
  offset: [0, 0, 0],
});
let volume = 0;
for (let i = 0; i < mesh.indices.length; i += 3) {
  const [a, b, c] = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
  const ax = mesh.positions[a * 3], ay = mesh.positions[a * 3 + 1], az = mesh.positions[a * 3 + 2];
  const bx = mesh.positions[b * 3], by = mesh.positions[b * 3 + 1], bz = mesh.positions[b * 3 + 2];
  const cx = mesh.positions[c * 3], cy = mesh.positions[c * 3 + 1], cz = mesh.positions[c * 3 + 2];
  volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
}
check('ロフト体積は正で 8', near(volume, 8));

// ---- 直列化と要約 ---------------------------------------------------------------------
check('空は空文字', M.serializeShapeAuthoring(M.EMPTY_SHAPE_AUTHORING) === '');
const round = M.parseShapeAuthoring(M.serializeShapeAuthoring(p1.def));
check('往復で不変', JSON.stringify(round.def) === JSON.stringify(p1.def));
check('要約', M.summarizeShapeAuthoring(p1.def) === '1 ステップ'
  && M.summarizeShapeAuthoring(M.EMPTY_SHAPE_AUTHORING) === '（未著述）');

console.log(`perfect-ts-gpgpu-shape-authoring: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
