// e03-s2b-bishop-twist.test.mjs — E03-S2b の確認テスト
//
// 置き場所シート e03-s2b-bishop-twist-placement-sheet-20261202.md の
// §4 の形: フレームの性質 / キー登録 (3件) / 供給の解決 / 著述経路の煙。
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');

const ENTRY = join(here, '.e03s2b-entry.ts');
const BUNDLE = join(here, '.e03s2b-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandFrames.ts'))};`,
  `export { createStrandBundle, stepStrandBundle } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandXpbd.ts'))};`,
  `export { createStrandTwist, stepStrandTwist, strandTipTwist } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandTwist.ts'))};`,
  `export { resolveStrandTwistParams, resolveStrandTwistInput, resolveStrandBundleParams } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandSupply.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib', 'appStateConfigDefaults.ts'))};`,
  `export { getParameterDescription } from ${JSON.stringify(join(root, 'lib', 'parameterDescriptions.ts'))};`,
  `export { AI_SPEC_BY_KEY } from ${JSON.stringify(join(root, 'lib', 'aiControlCatalog.ts'))};`,
  `export { PARAMETER_CATALOG } from ${JSON.stringify(join(root, 'lib', 'parameterCatalog.ts'))};`,
  `export { PARAMETER_LABELS_JA } from ${JSON.stringify(join(root, 'lib', 'parameterLabelsJa.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond) {
  if (cond) console.log('PASS', name);
  else { failures++; console.log('FAIL', name); }
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (arr, i) => [arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]];

// ── フレームの性質 ──────────────────────────────────────────
{
  // 直線 (下向き) では法線は不変
  const pts = new Float32Array(9 * 3);
  for (let k = 0; k < 9; k++) { pts[k * 3] = k * 12; pts[k * 3 + 1] = -k * 10; pts[k * 3 + 2] = 0; }
  const f = M.computeBishopFrames(pts, 0, 9);
  let minDot = 1;
  let ortho = 0;
  for (let k = 0; k < 9; k++) {
    if (k > 0) minDot = Math.min(minDot, dot(at(f.normals, k), at(f.normals, 0)));
    ortho = Math.max(ortho, Math.abs(dot(at(f.tangents, k), at(f.normals, k))));
  }
  ok('frames: straight strand keeps a constant normal', minDot > 1 - 1e-9);
  ok('frames: tangents and normals are orthonormal', ortho < 1e-9);
}
{
  // 平面の円弧 (XZ 平面) では副法線が平面の法線 (Y) を保つ
  const pts = new Float32Array(17 * 3);
  for (let k = 0; k < 17; k++) {
    const th = (k / 16) * (Math.PI / 2);
    pts[k * 3] = Math.sin(th) * 80;
    pts[k * 3 + 1] = 0;
    pts[k * 3 + 2] = (1 - Math.cos(th)) * 80;
  }
  const f = M.computeBishopFrames(pts, 0, 17);
  // Bishop の性質: 平面曲げでは接線の整列回転が全て平面法線まわり
  // になるため、法線の平面法線成分は鎖に沿って不変 (ねじれが
  // 入らない)。この配置では初期法線の規則が平面法線 (Y) を
  // 選ぶため、法線そのものが平面法線に乗り続ける。
  let nyDev = 0;
  let minAlign = 1;
  for (let k = 0; k < 17; k++) {
    nyDev = Math.max(nyDev, Math.abs(at(f.normals, k)[1] - at(f.normals, 0)[1]));
    minAlign = Math.min(minAlign, Math.abs(at(f.normals, k)[1]));
  }
  ok('frames: planar bend adds no twist (normal plane-component constant)', nyDev < 1e-9);
  ok('frames: planar bend keeps the normal on the plane normal', minAlign > 1 - 1e-6);
  // 材料フレーム: phi=0 で Bishop と一致、phi=pi/2 で副法線と一致
  const n0 = M.materialNormal(f, 5, 0);
  const n90 = M.materialNormal(f, 5, Math.PI / 2);
  ok('frames: material normal at phi=0 is the Bishop normal',
    Math.hypot(n0[0] - f.normals[15], n0[1] - f.normals[16], n0[2] - f.normals[17]) < 1e-9);
  ok('frames: material normal at phi=pi/2 is the binormal',
    Math.hypot(n90[0] - f.binormals[15], n90[1] - f.binormals[16], n90[2] - f.binormals[17]) < 1e-6);
}

// ── キー登録 (3件) ──────────────────────────────────────────
const NEW_KEYS = ['gpgpuStrandTwistTorque', 'gpgpuStrandTwistRigidity', 'gpgpuStrandRibbonWidth'];
for (const key of NEW_KEYS) {
  ok(`key ${key} has a default`, key in M.DEFAULT_CONFIG);
  ok(`key ${key} has a description`, typeof M.getParameterDescription(key) === 'string' && M.getParameterDescription(key).length > 0);
  ok(`key ${key} is in the AI catalog`, M.AI_SPEC_BY_KEY.has(key));
  ok(`key ${key} is in the parameter catalog`, M.PARAMETER_CATALOG.some((e) => e.key === key));
  ok(`key ${key} has a JA label`, typeof M.PARAMETER_LABELS_JA[key] === 'string');
}
ok('defaults: torque 0 / rigidity 1000 / ribbon width 0',
  M.DEFAULT_CONFIG.gpgpuStrandTwistTorque === 0
  && M.DEFAULT_CONFIG.gpgpuStrandTwistRigidity === 1000
  && M.DEFAULT_CONFIG.gpgpuStrandRibbonWidth === 0);
const panelSrc = readFileSync(join(root, 'components', 'controlPanelGlobalDisplayGpgpuForcesMorph.tsx'), 'utf8');
ok('panel binds all 3 keys',
  NEW_KEYS.every((k) => panelSrc.includes(`updateConfig('${k}'`)));
const compSrc = readFileSync(join(root, 'components', 'sceneGpgpuStrands.tsx'), 'utf8');
ok('scene component drives the twist twin and ribbons',
  compSrc.includes('stepStrandTwist') && compSrc.includes('computeBishopFrames')
  && compSrc.includes('materialNormal') && compSrc.includes('gpgpuStrandRibbonWidth'));

// ── 供給の解決と著述経路の煙 ────────────────────────────────
{
  const p = M.resolveStrandTwistParams(M.DEFAULT_CONFIG);
  ok('supply: twist params follow the bundle shape and the rigidity key',
    p.strandCount === 64 && p.particlesPerStrand === 9 && p.torsionalRigidity === 1000 && p.segmentLength === 10);
  const input = M.resolveStrandTwistInput(M.DEFAULT_CONFIG);
  ok('supply: twist input is torque + the shared damping',
    input.tipTorque === 0 && input.damping === M.DEFAULT_CONFIG.gpgpuStrandDamping);
  const cfg = { ...M.DEFAULT_CONFIG, gpgpuStrandTwistTorque: 5, gpgpuStrandDamping: 0.02 };
  const bundle = M.createStrandBundle(M.resolveStrandBundleParams(cfg));
  const twist = M.createStrandTwist(M.resolveStrandTwistParams(cfg));
  const tw = M.resolveStrandTwistInput(cfg);
  for (let s = 0; s < 6000; s++) M.stepStrandTwist(twist, tw, 1 / 60);
  const tip = M.strandTipTwist(twist, 0);
  console.log('RECORD authored-path tip twist', tip);
  ok('smoke: authored torque reproduces the S2a registered statics (0.4 within 1e-3)',
    Math.abs(tip - 0.4) / 0.4 <= 1e-3);
  void bundle;
}

if (failures > 0) {
  console.log(`${failures} FAILURES`);
  process.exit(1);
}
console.log('ALL PASS');
