#!/usr/bin/env node
// joint-presets-495.test.mjs — #495
// 拘束・ジョイントプリセット（鎖・振り子・吊り）
//
// 目的: #495 で著述したジョイントプリセット3件について、
// brief §4 の完了条件を固定する。
// - 登録: 3件が STARTER_PRESETS にちょうど1件ずつ入り、
//   階層（presetHierarchy）では starter-extensions /
//   ext-gpgpu に kind 'preset' で配置される（棚から選べる）
// - 導出タグ: presetTags の導出で Stereos / GPGPU が付く
//   （剛体の絞り込みで選べる。手書きのタグ追加は無い）
// - 著述: gpgpuRigidJointAuthored の著述が parse で期待件数に
//   なり、serialize の往復でバイト一致する。さらに、著述の
//   端点参照（index＋重心＋境界半径、J-16）が、実行時のベイク
//   （buildGpgpuMorphTargetDataWithNormals、runtime と同じ
//   引数）の再現から導出した値と完全一致する
// - 拘束経路: 各 config の解決（resolveRigid）とベイク再現の
//   セル表で createRigidSolver（useGpgpuRuntime と同じ
//   options）を構築すると、著述ジョイントが全件立つ。鎖と
//   吊りは centre 形、振り子はヒンジ形（軸欄つき）
// - 実行: ステップを進めても有限で、centre リンクの重心間
//   距離が保持され、ヒンジの取付点（テスト内で独立に再構成）
//   が一致し続け、床を抜けない
// - 既存不変: 著述キーを持つプリセットは新規3件だけ
//
// Run: node scripts/joint-presets-495.test.mjs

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

// キー順に依存しない正規化 JSON（往復の同形判定用）
const canon = (value) => {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canon(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    platform: 'node', write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const S = await load('lib/starterLibrary.ts');
const H = await load('lib/presetHierarchy.ts');
const T = await load('lib/presetTags.ts');
const A = await load('lib/appStateConfig.ts');
const RB = await load('lib/rigidBodies.ts');
const MT = await load('lib/gpgpuMorphTargets.ts');
const GT = await load('lib/gpuTier.ts');
const VF = await load('lib/voronoiFracture.ts');

const PRESETS = S.STARTER_PRESETS;
const byId = (id) => PRESETS.filter((p) => p.id === id);

const NEW_IDS = [
  'starter-rbd-joint-chain',
  'starter-rbd-joint-pendulum',
  'starter-rbd-joint-sling',
];

// ---- 登録 ------------------------------------------------
for (const id of NEW_IDS) {
  check(`登録されている (${id})`, byId(id).length === 1);
}
const news = NEW_IDS.map((id) => byId(id)[0]).filter(Boolean);
check('新規3件が全て揃う', news.length === 3);

// ---- 階層配置（棚から選べる） ------------------------------
for (const id of NEW_IDS) {
  const placement = H.getPresetHierarchyPlacement(id);
  check(`階層に配置される (${id})`,
    placement?.lineageId === 'starter-extensions' && placement?.familyId === 'ext-gpgpu' && placement?.kind === 'preset');
}
check('階層バリデータが通る', H.validatePresetHierarchy(H.PRESET_HIERARCHY).ok === true);

// ---- タグは導出のまま（剛体の絞り込み） ----------------------
for (const preset of news) {
  const tags = T.getPresetTags(preset);
  check(`導出タグに Stereos / GPGPU が付く (${preset.id})`, tags.includes('Stereos') && tags.includes('GPGPU'));
  check(`WebGPU を選ばない (${preset.id})`, preset.config.gpgpuWebGPUEnabled === false);
}

// ---- 構成の固定 -------------------------------------------
const cfg = (id) => byId(id)[0]?.config;
check('chain: dnaRibbon 10セル seed 7',
  cfg('starter-rbd-joint-chain')?.gpgpuMorphTarget === 'dnaRibbon'
  && cfg('starter-rbd-joint-chain')?.gpgpuMorphFractureCells === 10
  && cfg('starter-rbd-joint-chain')?.gpgpuMorphFractureSeed === 7);
check('pendulum: shell 2セル seed 17',
  cfg('starter-rbd-joint-pendulum')?.gpgpuMorphTarget === 'shell'
  && cfg('starter-rbd-joint-pendulum')?.gpgpuMorphFractureCells === 2
  && cfg('starter-rbd-joint-pendulum')?.gpgpuMorphFractureSeed === 17);
check('sling: shell 6セル seed 5',
  cfg('starter-rbd-joint-sling')?.gpgpuMorphTarget === 'shell'
  && cfg('starter-rbd-joint-sling')?.gpgpuMorphFractureCells === 6
  && cfg('starter-rbd-joint-sling')?.gpgpuMorphFractureSeed === 5);
for (const preset of news) {
  check(`粒子数は既存剛体群の水準 (${preset.id})`, preset.config.gpgpuCount === 24576 && preset.config.gpgpuEmitShape === 'sphere');
  check(`剛体が有効でグルーは使わない (${preset.id})`,
    preset.config.gpgpuRigidEnabled === true && preset.config.gpgpuMorphFractureEnabled === true
    && preset.config.gpgpuRigidGlueEnabled === false);
  check(`隣接生成ジョイントは使わない (${preset.id})`, preset.config.gpgpuRigidJointEnabled === false);
}

// ---- ベイク再現（実行時の配線の写し） ------------------------
// useGpgpuRuntime のベイクと同じ引数でセル表を作り、ソルバの
// 初期配置から端点参照を導出する（著述の正本の再構成）。
function bakeCells(config) {
  const texSize = GT.getTexSize(config.gpgpuCount);
  const { fractureCells } = MT.buildGpgpuMorphTargetDataWithNormals({
    texSize,
    target: config.gpgpuMorphTarget,
    worldScale: config.gpgpuMorphScale * config.gpgpuBounceRadius * 0.48,
    jitter: config.gpgpuMorphJitter,
    seed: config.gpgpuSeed,
    fracture: VF.fractureOptionFromConfig(config),
    rigidFracture: RB.rigidFractureOptionFromConfig(config),
  });
  return fractureCells;
}

// 期待する著述の構成（体インデックスと形）。端点の値はベイク
// 再現から導出するので、ここでは形だけを固定する。
const EXPECTED = {
  'starter-rbd-joint-chain': {
    bodies: 10,
    links: [[4, 7], [7, 5], [5, 1], [1, 0], [0, 2], [2, 3], [3, 9], [9, 6], [6, 8]],
    form: 'centre',
  },
  'starter-rbd-joint-pendulum': { bodies: 2, links: [[0, 1]], form: 'hinge' },
  'starter-rbd-joint-sling': {
    bodies: 6,
    links: [[1, 0], [1, 2], [1, 3], [1, 4], [1, 5]],
    form: 'centre',
  },
};

// 四元数でベクトルを回す（テスト内の独立実装。ヒンジ取付点の
// ワールド再構成用）
const quatRotate = (q, v) => {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
};
const worldAttach = (body, local) => {
  const r = quatRotate(body.quat, local);
  return [body.pos[0] + r[0], body.pos[1] + r[1], body.pos[2] + r[2]];
};
const vdist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

for (const preset of news) {
  const c = preset.config;
  const exp = EXPECTED[preset.id];
  const authoredStr = c.gpgpuRigidJointAuthored;

  // ---- 著述の parse と往復 ----
  const parsed = RB.parseRigidJointAuthored(authoredStr);
  check(`著述が期待件数に parse される (${preset.id})`, parsed.length === exp.links.length);
  check(`著述の往復がバイト一致 (${preset.id})`, RB.serializeRigidJointAuthored(parsed) === authoredStr);
  check(`著述の形と端点ペアが期待どおり (${preset.id})`,
    parsed.every((s, k) => s.form === exp.form && s.a.index === exp.links[k][0] && s.b.index === exp.links[k][1]));

  // ---- 著述がベイク再現の端点参照と一致する ----
  const cells = bakeCells(c);
  check(`セル表が組める (${preset.id})`, cells !== null && cells.bodyCount === exp.bodies);
  if (!cells) continue;
  const plain = RB.createRigidSolver(cells, { generationSource: 'voronoi-sites' });
  const derivedSpecs = parsed.map((s) => {
    const spec = {
      a: RB.rigidJointEndpointRef(s.a.index, plain.bodies[s.a.index]),
      b: RB.rigidJointEndpointRef(s.b.index, plain.bodies[s.b.index]),
      form: s.form,
    };
    if (s.form === 'hinge') {
      spec.attachA = s.attachA; spec.axisA = s.axisA;
      spec.attachB = s.attachB; spec.axisB = s.axisB;
    }
    return spec;
  });
  check(`端点参照がベイク再現と一致 (${preset.id})`,
    RB.serializeRigidJointAuthored(derivedSpecs) === authoredStr);

  // ---- 拘束経路（useGpgpuRuntime と同じ options で構築） ----
  const resolved = RB.resolveRigid(c);
  check(`解決で著述が届く (${preset.id})`, resolved.jointAuthored.length === exp.links.length);
  const solver = RB.createRigidSolver(cells, {
    glueEnabled: resolved.glueEnabled,
    startSleeping: resolved.startSleeping,
    jointEnabled: resolved.jointEnabled,
    jointCompliance: resolved.jointCompliance,
    jointBreakThreshold: resolved.jointBreakThreshold,
    jointAnchors: resolved.jointAnchors,
    jointAngleLimitRad: resolved.jointAngleLimitRad,
    jointAuthored: resolved.jointAuthored,
    generationSource: 'voronoi-sites',
  });
  check(`著述ジョイントが全件立つ (${preset.id})`,
    solver.joints.length === exp.links.length && solver.joints.every((j) => j.alive));
  check(`グルーのボンドは無い (${preset.id})`, solver.bonds.length === 0);
  if (exp.form === 'hinge') {
    const j = solver.joints[0];
    check('ヒンジ欄（軸）が載る', Boolean(j?.hingeAxisA && j?.hingeAxisB));
    check('ヒンジに角度制限は載らない', j?.angleLimitRad === undefined && j?.restRelQuat === undefined);
    // 初期状態で取付点が一致する（著述の中点構成）
    const pa = worldAttach(solver.bodies[j.a], j.anchorA);
    const pb = worldAttach(solver.bodies[j.b], j.anchorB);
    check('初期の取付点が一致する', vdist(pa, pb) < 1e-9);
  }

  // ---- 実行（ステップの写し） ----
  const links = solver.joints.map((j) => ({ a: j.a, b: j.b, rest: j.restLength, hinge: Boolean(j.hingeAxisA) }));
  const startDist = links.map((l) => vdist(solver.bodies[l.a].pos, solver.bodies[l.b].pos));
  const FRAMES = 600;
  for (let f = 0; f < FRAMES; f++) {
    RB.stepRigidBodies(solver, 1 / 60, {
      gravityY: -c.gpgpuGravity * 9.8 * 60,
      floorEnabled: c.gpgpuFloorEnabled,
      floorY: c.gpgpuFloorY,
      bounceRadius: c.gpgpuBounceRadius,
      restitution: resolved.restitution,
      friction: resolved.friction,
      glueEnabled: resolved.glueEnabled,
      glueStrength: resolved.glueStrength,
      stressBreakEnabled: resolved.stressBreakEnabled,
      stressPropagation: resolved.stressPropagation,
    });
  }
  check(`ステップ後も有限 (${preset.id})`,
    solver.bodies.every((b) => b.pos.every(Number.isFinite) && b.quat.every(Number.isFinite)));
  check(`ジョイントが全件生きている (${preset.id})`, solver.joints.every((j) => j.alive));
  links.forEach((l, k) => {
    if (l.hinge) return; // ヒンジは重心間距離を拘束しない（取付点で固定する）
    const now = vdist(solver.bodies[l.a].pos, solver.bodies[l.b].pos);
    check(`リンク距離が保持される (${preset.id} link ${k})`, Math.abs(now - startDist[k]) / startDist[k] < 0.05);
  });
  if (exp.form === 'hinge') {
    const j = solver.joints[0];
    const pa = worldAttach(solver.bodies[j.a], j.anchorA);
    const pb = worldAttach(solver.bodies[j.b], j.anchorB);
    check('ステップ後も取付点が一致する', vdist(pa, pb) < 0.5);
  }
  check(`床を抜けない (${preset.id})`,
    Math.min(...solver.bodies.map((b) => b.pos[1])) > c.gpgpuFloorY - 1);
  check(`重力で落下して床に着く (${preset.id})`,
    Math.min(...solver.bodies.map((b) => b.pos[1])) < -60);
}

// ---- 著述の往復（保存・復元で同じ形） -----------------------
for (const preset of news) {
  const restored = JSON.parse(JSON.stringify(preset));
  check(`JSON 往復で同じ形 (${preset.id})`, canon(restored) === canon(preset));
  const renormalized = A.normalizeConfig(JSON.parse(JSON.stringify(preset.config)));
  check(`normalizeConfig 復元で同じ形 (${preset.id})`, canon(renormalized) === canon(preset.config));
}

// ---- 既存プリセットの不変 ----------------------------------
const authoredIds = PRESETS
  .filter((p) => typeof p.config.gpgpuRigidJointAuthored === 'string' && p.config.gpgpuRigidJointAuthored !== '')
  .map((p) => p.id);
check('著述キーを持つのは新規3件だけ', canon([...authoredIds].sort()) === canon([...NEW_IDS].sort()));
const glued = byId('starter-rbd-glued-drop')[0];
check('既存 glued-drop の著述キーは土台のまま',
  (glued?.config.gpgpuRigidJointAuthored ?? '') === '' && glued?.config.gpgpuMorphFractureCells === 12);

console.log(`joint-presets-495: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
