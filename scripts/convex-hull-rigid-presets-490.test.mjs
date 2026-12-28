#!/usr/bin/env node
// convex-hull-rigid-presets-490.test.mjs — #490
// 凸包剛体プリセット（U3-2 の派生）
//
// 目的: #490 で著述した凸包剛体プリセット3件について、
// brief §4 の完了条件を固定する。
// - 登録: 3件が STARTER_PRESETS にちょうど1件ずつ入り、
//   階層（presetHierarchy）では starter-extensions /
//   ext-gpgpu に kind 'preset' で配置される（棚から選べる）
// - 導出タグ: presetTags の導出で Stereos / GPGPU が付く
//   （剛体の絞り込みで選べる。手書きのタグ追加は無い）
// - 凸包経路: 各 config の解決（resolveRigid）で convexMode が
//   'hull' になり、実行時の配線の写し（プリセット自身の破砕
//   設定で buildFractureCellData → useGpgpuRuntime と同じ
//   options で createRigidSolver）で全ての体が凸包形状に
//   なり、予算観測の形状種別が hull 系のみになる。ソルバを
//   実行時のステップの写しで進めても有限で、床を抜けない
// - 往復: JSON の保存・復元と normalizeConfig の復元で
//   レコードが同じ形に戻る
// - 既存不変: Phase AU の剛体2件は Convex キーが土台のまま
//   （false＝球の従来経路）、'hull' を選ぶプリセットは
//   新規3件だけ。頂点数上限 K=32 は不変
//
// Run: node scripts/convex-hull-rigid-presets-490.test.mjs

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
const RO = await load('lib/rigidObb.ts');
const VF = await load('lib/voronoiFracture.ts');

const PRESETS = S.STARTER_PRESETS;
const byId = (id) => PRESETS.filter((p) => p.id === id);

const NEW_IDS = [
  'starter-rbd-hull-monolith',
  'starter-rbd-hull-shatter-pile',
  'starter-rbd-hull-collision-scatter',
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

// ---- 構成の固定（凸包の形の違いが見える3構成） ----------------
const cfg = (id) => byId(id)[0]?.config;
check('monolith: セル2＋強グルー（単一の凸包集合体）',
  cfg('starter-rbd-hull-monolith')?.gpgpuMorphFractureCells === 2
  && cfg('starter-rbd-hull-monolith')?.gpgpuRigidGlueEnabled === true
  && cfg('starter-rbd-hull-monolith')?.gpgpuRigidGlueStrength === 160);
check('shatter-pile: セル16＋弱グルー（複数の凸包の組み合わせ）',
  cfg('starter-rbd-hull-shatter-pile')?.gpgpuMorphFractureCells === 16
  && cfg('starter-rbd-hull-shatter-pile')?.gpgpuRigidGlueEnabled === true
  && cfg('starter-rbd-hull-shatter-pile')?.gpgpuRigidGlueStrength === 12);
check('collision-scatter: セル20＋グルー無し（凸包同士の衝突）',
  cfg('starter-rbd-hull-collision-scatter')?.gpgpuMorphFractureCells === 20
  && cfg('starter-rbd-hull-collision-scatter')?.gpgpuRigidGlueEnabled === false);
for (const preset of news) {
  check(`粒子数は既存剛体群の水準 (${preset.id})`, preset.config.gpgpuCount === 24576 && preset.config.gpgpuEmitShape === 'sphere');
  check(`剛体が有効 (${preset.id})`, preset.config.gpgpuRigidEnabled === true && preset.config.gpgpuMorphFractureEnabled === true);
}

// ---- 凸包経路（実行時の配線の写し） ---------------------------
// 決定的な疑似乱数（LCG。Math.random は使わない）
const lcg = (seed) => {
  let s = (seed >>> 0) || 1;
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
};
// モーフ目標の形の点群（ベイクの写し。目標ごとに形を変える）
function morphCloud(target, count, seed) {
  const rand = lcg(seed * 7919 + 13);
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let x; let y; let z;
    if (target === 'torusKnot') {
      const t = rand() * Math.PI * 2;
      const cx = (2 + Math.cos(3 * t)) * Math.cos(2 * t) * 22;
      const cy = (2 + Math.cos(3 * t)) * Math.sin(2 * t) * 22;
      const cz = Math.sin(3 * t) * 22;
      const r = Math.sqrt(rand()) * 13;
      const th = rand() * Math.PI * 2;
      const ph = Math.acos(2 * rand() - 1);
      x = cx + r * Math.sin(ph) * Math.cos(th);
      y = cy + r * Math.sin(ph) * Math.sin(th);
      z = cz + r * Math.cos(ph);
    } else {
      const th = rand() * Math.PI * 2;
      const ph = Math.acos(2 * rand() - 1);
      const r = 52 + (rand() - 0.5) * 14;
      x = r * Math.sin(ph) * Math.cos(th);
      y = r * Math.cos(ph);
      z = r * Math.sin(ph) * Math.sin(th);
    }
    data[i * 4] = x; data[i * 4 + 1] = y; data[i * 4 + 2] = z; data[i * 4 + 3] = 1;
  }
  return data;
}

for (const preset of news) {
  const c = preset.config;
  const resolved = RB.resolveRigid(c);
  check(`解決で convexMode が hull (${preset.id})`, resolved.convexEnabled === true && resolved.convexMode === 'hull');
  const frac = RB.rigidFractureOptionFromConfig(c);
  check(`破砕設定が著述どおり (${preset.id})`,
    frac.cells === c.gpgpuMorphFractureCells && frac.seed === c.gpgpuMorphFractureSeed && frac.gap === c.gpgpuMorphFractureGap);
  const N = 4096;
  const cells = VF.buildFractureCellData(morphCloud(c.gpgpuMorphTarget, N, frac.seed), N, frac);
  check(`セル表が組める (${preset.id})`, cells !== null);
  if (!cells) continue;
  check(`体数が著述セル数と一致 (${preset.id})`, cells.bodyCount === frac.cells);
  // useGpgpuRuntime のソルバ構築の写し（generationSource は
  // モーフ破砕の生成経路 'voronoi-sites'）
  const solver = RB.createRigidSolver(cells, {
    glueEnabled: resolved.glueEnabled,
    startSleeping: resolved.startSleeping,
    jointEnabled: resolved.jointEnabled,
    jointCompliance: resolved.jointCompliance,
    jointBreakThreshold: resolved.jointBreakThreshold,
    jointAnchors: resolved.jointAnchors,
    jointAngleLimitRad: resolved.jointAngleLimitRad,
    jointAuthored: resolved.jointAuthored,
    convexEnabled: resolved.convexEnabled,
    convexShape: resolved.convexMode === 'hull' ? 'hull' : 'obb',
    generationSource: 'voronoi-sites',
  });
  check(`全ての体が凸包形状 (${preset.id})`,
    solver.bodies.length === cells.bodyCount && solver.bodies.every((b) => b.shape && RO.isRigidHull(b.shape)));
  // 形状種別は createRigidSolver 自身の分類（shape の有無と
  // isRigidHull / approximate）で体から導出する。budgetObservation
  // 本体は種別を持たない（collate への入力側だけが持つ）ため、
  // 観測が記録されていることは別に固定する。
  const kinds = [...new Set(solver.bodies.map((b) => !b.shape ? 'sphere' : RO.isRigidHull(b.shape) ? (b.shape.approximate ? 'hull-approx' : 'hull') : 'obb'))];
  check(`形状種別が hull 系のみ (${preset.id})`,
    kinds.length > 0 && kinds.every((k) => k === 'hull' || k === 'hull-approx'));
  check(`予算観測が記録される (${preset.id})`, solver.budgetObservation?.registryVersion === 'u32-budget-1');
  // sceneGpgpuSystem のステップの写し（重力換算も実物どおり）。
  // フレーム数は体数で変える: 凸包同士の SAT は体数が多いと
  // 1フレームの実測が MBP で約7〜11秒かかる（16体・20体で実測。
  // 製品の解き方の特性で、本単位では変えない）。2体の monolith は
  // 床までの長ランで落下と床接触まで固定し、16体・20体は
  // 有限性と落下の開始を固定する（床接触そのものは monolith の
  // 長ランと U3-2 の専用テストが固定している）。
  const STEP_FRAMES = { 'starter-rbd-hull-monolith': 150, 'starter-rbd-hull-shatter-pile': 6, 'starter-rbd-hull-collision-scatter': 6 };
  const frames = STEP_FRAMES[preset.id] ?? 6;
  const startY = solver.bodies.map((b) => b.pos[1]);
  for (let f = 0; f < frames; f++) {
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
      convexEnabled: resolved.convexEnabled,
      convexInertiaEnabled: resolved.convexInertia,
    });
  }
  check(`ステップ後も有限 (${preset.id})`,
    solver.bodies.every((b) => b.pos.every(Number.isFinite) && b.quat.every(Number.isFinite)));
  check(`重力で落下した (${preset.id})`,
    Math.min(...solver.bodies.map((b, i) => startY[i] - b.pos[1])) > (frames >= 150 ? 5 : 0.1));
  if (frames >= 150) {
    check(`床を抜けない (${preset.id})`,
      Math.min(...solver.bodies.map((b) => b.pos[1])) > c.gpgpuFloorY - 1);
  }
}

// ---- 著述の往復（保存・復元で同じ形） -----------------------
for (const preset of news) {
  const restored = JSON.parse(JSON.stringify(preset));
  check(`JSON 往復で同じ形 (${preset.id})`, canon(restored) === canon(preset));
  const renormalized = A.normalizeConfig(JSON.parse(JSON.stringify(preset.config)));
  check(`normalizeConfig 復元で同じ形 (${preset.id})`, canon(renormalized) === canon(preset.config));
}

// ---- 正規化の配管（U3-2 の列挙が届いていなかった分） -----------
// gpgpuRigidConvexEnabled は既定値が boolean のため、型検証だけでは
// 文字列の形が false へ落ち、Hull の著述が球近似へ黙って劣化する。
// 有効な著述値だけが候補から復元され、不正な値は既定へ落ちることを固定する。
check("normalizeConfig が 'hull' を保持", A.normalizeConfig({ gpgpuRigidConvexEnabled: 'hull' }).gpgpuRigidConvexEnabled === 'hull');
check("normalizeConfig が 'obb' を保持", A.normalizeConfig({ gpgpuRigidConvexEnabled: 'obb' }).gpgpuRigidConvexEnabled === 'obb');
check("normalizeConfig が 'off' を保持", A.normalizeConfig({ gpgpuRigidConvexEnabled: 'off' }).gpgpuRigidConvexEnabled === 'off');
check('normalizeConfig が true（旧形式）を保持', A.normalizeConfig({ gpgpuRigidConvexEnabled: true }).gpgpuRigidConvexEnabled === true);
check('normalizeConfig が不正な値を既定へ落とす', A.normalizeConfig({ gpgpuRigidConvexEnabled: 'bogus' }).gpgpuRigidConvexEnabled === false);
check('normalizeConfig の既定は false のまま', A.normalizeConfig({}).gpgpuRigidConvexEnabled === false);

// ---- 既存プリセットの不変 ----------------------------------
const glued = byId('starter-rbd-glued-drop')[0];
check('既存 glued-drop が在る', Boolean(glued));
check('既存 glued-drop の Convex キーは土台のまま',
  glued?.config.gpgpuRigidConvexEnabled === false && glued?.config.gpgpuMorphFractureCells === 12);
const shatter = byId('starter-rbd-shatter-pile')[0];
check('既存 shatter-pile が在る', Boolean(shatter));
check('既存 shatter-pile の Convex キーは土台のまま',
  shatter?.config.gpgpuRigidConvexEnabled === false && shatter?.config.gpgpuMorphFractureCells === 16);
const hullOn = PRESETS.filter((p) => RB.normalizeRigidConvexMode(p.config.gpgpuRigidConvexEnabled) === 'hull').map((p) => p.id);
check('hull を選ぶのは新規3件だけ', canon([...hullOn].sort()) === canon([...NEW_IDS].sort()));
check('頂点数上限 K=32 は不変', RO.RIGID_HULL_VERTEX_CAP === 32);

console.log(`convex-hull-rigid-presets-490: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error('FAILURES: ' + failures); process.exit(1); }
console.log('ALL PASS');
