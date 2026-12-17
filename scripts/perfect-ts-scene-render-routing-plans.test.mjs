#!/usr/bin/env node
// perfect-ts-scene-render-routing-plans.test.mjs — テスト強化
// 単位 #348 PERFECT-TS-SCENERENDERROUTINGPLANS
//
// 目的: lib/sceneRenderRoutingPlans.ts（描画計画の分岐判定）
// のうち、変異実測で「本物の穴」と確定した19件のうち、
// 観測可能な16件を殺す。残り3件は関数シグネチャの型注釈
// （2 | 3 の union）のみの変異で、実行時には消去される
// 型レベルのアーティファクトとして対象外。
//
// 殺す形: ルートオブジェクトを直接渡せる述語については
// 作り物のルートで分岐を固定し、計画レベルの分岐は
// config と作り物のルートの組で固定する。
//
// 仕様の正は実装の現行挙動。
// Run: node scripts/perfect-ts-scene-render-routing-plans.test.mjs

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

const M = await load('lib/sceneRenderRoutingPlans.ts');
const A = await load('lib/appStateConfig.ts');
const BASE = A.DEFAULT_CONFIG;
const cfg = (over) => ({ ...BASE, ...over });
const route = (over) => ({ enabled: true, proceduralSystemId: null, resolvedEngine: 'webgl-particle', ...over });

// ---- GPGPU 側の描画述語（L67 / L71） -------------------------------------
check('point スプライト: geomMode point で true',
  M.doesGpgpuRouteRenderPointSprites(route({}), cfg({ gpgpuGeomMode: 'point' })) === true);
check('point スプライト: geomMode が point でなければ false',
  M.doesGpgpuRouteRenderPointSprites(route({}), cfg({ gpgpuGeomMode: 'mesh' })) === false);
check('instanced solids: geomMode が point でなければ true',
  M.doesGpgpuRouteRenderInstancedSolids(route({}), cfg({ gpgpuGeomMode: 'mesh' })) === true);
check('instanced solids: geomMode point で false',
  M.doesGpgpuRouteRenderInstancedSolids(route({}), cfg({ gpgpuGeomMode: 'point' })) === false);
check('ルート無効ではどちらも false',
  M.doesGpgpuRouteRenderPointSprites(route({ enabled: false }), cfg({ gpgpuGeomMode: 'point' })) === false
  && M.doesGpgpuRouteRenderInstancedSolids(route({ enabled: false }), cfg({ gpgpuGeomMode: 'mesh' })) === false);

// ---- メタボール述語（L100 / L101） -----------------------------------------
{
  const on = cfg({ gpgpuMetaballEnabled: true });
  check('メタボール: ルート未定義では false', M.doesGpgpuRouteRenderMetaball(undefined, on) === false);
  check('メタボール: 無効ルートでは false', M.doesGpgpuRouteRenderMetaball(route({ enabled: false }), on) === false);
  check('メタボール: webgl-gpgpu で true',
    M.doesGpgpuRouteRenderMetaball(route({ resolvedEngine: 'webgl-gpgpu' }), on) === true);
  check('メタボール: webgpu-compute で true',
    M.doesGpgpuRouteRenderMetaball(route({ resolvedEngine: 'webgpu-compute' }), on) === true);
  check('メタボール: 対象外エンジンでは false',
    M.doesGpgpuRouteRenderMetaball(route({ resolvedEngine: 'cpu-geometry' }), on) === false);
}

// ---- レイヤー計画の分岐（L22 / L23 / L26 / L32 / L33 / L36） ------------------
{
  // particleCore: ルート無効では false（&& → || で true になる）
  const planOff = M.getLayerSceneRenderPlan(BASE, 2, route({ enabled: false }));
  check('計画: 無効ルートでは particleCore false', planOff.particleCore === false);
  check('計画: 無効ルートでは sceneBranches 空', planOff.sceneBranches.length === 0);

  // procedural / hybrid: 対象エンジンでないルートでは null
  const planProc = M.getLayerSceneRenderPlan(BASE, 2, route({ proceduralSystemId: 'volume-fog', resolvedEngine: 'webgl-particle' }));
  check('計画: 対象外エンジンでは proceduralSystemId null', planProc.proceduralSystemId === null);
  check('計画: 対象外エンジンでは hybridSystemId null', planProc.hybridSystemId === null);
  const planSurf = M.getLayerSceneRenderPlan(BASE, 2, route({ proceduralSystemId: 'volume-fog', resolvedEngine: 'webgl-procedural-surface' }));
  check('計画: surface エンジンでは procedural が立つ', planSurf.proceduralSystemId === 'volume-fog');

  // instancedSolids: billboard では false（!== → === で true になる）
  const planBb = M.getLayerSceneRenderPlan(cfg({ layer2GeomMode3D: 'billboard' }), 2, route({}));
  check('計画: billboard では instancedSolids false', planBb.instancedSolids === false);
  const planMesh = M.getLayerSceneRenderPlan(cfg({ layer2GeomMode3D: 'mesh' }), 2, route({}));
  check('計画: mesh では instancedSolids true', planMesh.instancedSolids === true);
  const planMeshOff = M.getLayerSceneRenderPlan(cfg({ layer2GeomMode3D: 'mesh' }), 2, route({ enabled: false }));
  check('計画: 無効ルートでは instancedSolids false', planMeshOff.instancedSolids === false);

  // connectionStyle / ghostTrail: ルート無効では null / false
  const connCfg = cfg({ layer2ConnectionEnabled: true, layer2GhostTrailEnabled: true });
  const planConnOff = M.getLayerSceneRenderPlan(connCfg, 2, route({ enabled: false }));
  check('計画: 無効ルートでは connectionStyle null', planConnOff.connectionStyle === null);
  check('計画: 無効ルートでは ghostTrail false', planConnOff.ghostTrail === false);
  const planConnOn = M.getLayerSceneRenderPlan(connCfg, 2, route({}));
  check('計画: 有効ルートでは connectionStyle が立つ', typeof planConnOn.connectionStyle === 'string');
  check('計画: 有効ルートでは ghostTrail true', planConnOn.ghostTrail === true);
  // 先頭の && → || 変異は、ルート有効＋機能無効の組でのみ観測
  // できる（particleCore が enabled を含むため、ルート無効側
  // では両形とも落ちる）。
  const planConnDisabled = M.getLayerSceneRenderPlan(cfg({ layer2ConnectionEnabled: false }), 2, route({}));
  check('計画: 接続無効では connectionStyle null', planConnDisabled.connectionStyle === null);
  const planGhostDisabled = M.getLayerSceneRenderPlan(cfg({ layer2GhostTrailEnabled: false }), 2, route({}));
  check('計画: ゴースト無効では ghostTrail false', planGhostDisabled.ghostTrail === false);
}

// ---- anyLayerHasSceneBranch（L12: [2, 3] の走査） ------------------------------
{
  const only2 = cfg({ layer2Enabled: true, layer3Enabled: false });
  check('layer2 のみに分岐がある場合に true', M.anyLayerHasSceneBranch(only2, 'particle-core') === true);
  const none = cfg({ layer2Enabled: false, layer3Enabled: false });
  check('両層無効では false', M.anyLayerHasSceneBranch(none, 'particle-core') === false);
}

// ---- gpgpuSceneNeedsTubeLights（L141 / L142 / L143 / L144） ---------------------
{
  const planTubes = { smoothTubes: true, metaballs: false };
  const planNone = { smoothTubes: false, metaballs: false };
  check('lights: チューブもメタボールも無ければ false', M.gpgpuSceneNeedsTubeLights(BASE, planNone) === false);
  check('lights: チューブあり・光源なしでは true', M.gpgpuSceneNeedsTubeLights(BASE, planTubes) === true);
  check('lights: 地形メッシュ有効では false',
    M.gpgpuSceneNeedsTubeLights(cfg({ gpgpuTerrainMeshEnabled: true }), planTubes) === false);
  check('lights: OBJ メッシュ有効（ソースあり）では false',
    M.gpgpuSceneNeedsTubeLights(cfg({ gpgpuObjMeshEnabled: true, gpgpuMorphObjSource: 'v 0 0 0' }), planTubes) === false);
  check('lights: メタボールでも true',
    M.gpgpuSceneNeedsTubeLights(BASE, { smoothTubes: false, metaballs: true }) === true);
}

console.log(`perfect-ts-scene-render-routing-plans: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
