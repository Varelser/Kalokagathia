#!/usr/bin/env node
// perfect-ts-ai-control-catalog.test.mjs — 単位 #387
// PERFECT-TS-AICONTROLCATALOG
//
// 対象: lib/aiControlCatalog.ts（AI 制御カタログ）の
// テスト強化。変異実測（2026-12-15）で生き残った18件を対象に、
// 説明文・パッチ検証・返信解析を固定する。
// 仕様の正は実装の現行挙動。
//
// Run: node scripts/perfect-ts-ai-control-catalog.test.mjs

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

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const M = await load('lib/aiControlCatalog.ts');
const D = await load('lib/appStateConfigDefaults.ts');

check('仕様件数', M.AI_PARAM_SPECS.length === 1397); // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 1,362 -> 1,386 specs (AI catalog absorption of the 4 depth collision keys) // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 1,357 -> 1,358 specs (AI catalog absorption of gpgpuWindMassSlot) // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 1,358 -> 1,362 specs (AI catalog absorption of the 4 sprite shade keys) // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 1,366 -> 1,386 specs (AI catalog absorption of the 4 group force keys) // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 1,370 -> 1,386 specs (AI catalog absorption of gpgpuPyroSpeciesEnabled + gpgpuPyroShapes) // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 1,372 -> 1,386 specs (AI catalog absorption of the 3 SDF stick keys) // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 1,375 -> 1,386 specs (AI catalog absorption of the 11 whitewater separation keys) // re-pinned by U3-1 (landing, 2026-12-22): 1,386 -> 1,387 specs (AI catalog absorption of gpgpuRigidFreeReaction) // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 1,387 -> 1,392 specs (AI catalog absorption of the 5 shape collision keys) // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 1,392 -> 1,393 specs (AI catalog absorption of gpgpuNBodyTreeMode) // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 1,393 -> 1,394 specs (AI catalog absorption of gpgpuFlip3dExtendedResolutionEnabled) // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 1,394 -> 1,397 specs (AI catalog absorption of the 3 ocean modifier keys)
check('パッチ上限', M.AI_MAX_PATCH_KEYS === 40);
check('視差説明', M.AI_SPEC_BY_KEY.get('parallaxLayer1').gloss.includes('Layer 1')
  && M.AI_SPEC_BY_KEY.get('parallaxLayer2').gloss.includes('Layer 2')
  && M.AI_SPEC_BY_KEY.get('parallaxLayer3').gloss.includes('Layer 3'));
check('密度説明', M.AI_SPEC_BY_KEY.get('postShineDensity').gloss.includes('0 で従来同一'));
check('親説明', M.AI_SPEC_BY_KEY.get('layer1SourceParents').gloss.includes('-1＝根')
  && M.AI_SPEC_BY_KEY.get('layer2SourceParents').gloss.includes('-1＝根')
  && M.AI_SPEC_BY_KEY.get('layer3SourceParents').gloss.includes('-1＝根'));
check('目標速度説明', M.AI_SPEC_BY_KEY.get('gpgpuTargetSpeed').gloss.includes('0=無効'));
check('検証 正常', (() => {
  const v = M.validateAiPatch({ sphereRadius: 2 }, D.DEFAULT_CONFIG);
  return v.applied.length === 1 && v.rejected.length === 0;
})());
check('検証 型違い', M.validateAiPatch({ sphereRadius: 'x' }, D.DEFAULT_CONFIG).rejected.length === 1);
check('検証 非オブジェクト', M.validateAiPatch('x', D.DEFAULT_CONFIG).rejected.length === 1);
check('検証 null', M.validateAiPatch(null, D.DEFAULT_CONFIG).rejected.length === 1);
check('文脈生成', M.buildAiContext(D.DEFAULT_CONFIG).includes('sphereRadius'));
check('返信解析', JSON.stringify(M.parseAiReply('{"patch":{"a":1},"summary":"s"}'))
  === '{"patch":{"a":1},"summary":"s"}');
check('返信解析 なし', M.parseAiReply('hello') === null);

console.log(`perfect-ts-ai-control-catalog: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
