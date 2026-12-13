// e03-s1b-strand-authoring.test.mjs — E03-S1b 著述面のテスト
//
// 確定シート (e03-s1b-strand-authoring-placement-sheet-20261202.md):
// 新規キー8件の登録一式 / Morph サブセクションの Dynamic Strands
// ブロック / シーン接続のマウント / レシピ1件 / 供給の解決。
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');

const ENTRY = join(here, '.e03s1b-entry.ts');
const BUNDLE = join(here, '.e03s1b-bundle.mjs');
writeFileSync(ENTRY, [
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib', 'appStateConfigDefaults.ts'))};`,
  `export { getParameterDescription } from ${JSON.stringify(join(root, 'lib', 'parameterDescriptions.ts'))};`,
  `export { AI_SPEC_BY_KEY } from ${JSON.stringify(join(root, 'lib', 'aiControlCatalog.ts'))};`,
  `export { PARAMETER_CATALOG } from ${JSON.stringify(join(root, 'lib', 'parameterCatalog.ts'))};`,
  `export { PARAMETER_LABELS_JA } from ${JSON.stringify(join(root, 'lib', 'parameterLabelsJa.ts'))};`,
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandSupply.ts'))};`,
  `export { createStrandBundle, stepStrandBundle, strandTipPosition, strandRootPosition } from ${JSON.stringify(join(root, 'lib', 'gpgpuStrandXpbd.ts'))};`,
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

const KEYS = [
  'gpgpuStrandEnabled', 'gpgpuStrandCount', 'gpgpuStrandSegments', 'gpgpuStrandLength',
  'gpgpuStrandRootSpacing', 'gpgpuStrandStretch', 'gpgpuStrandBend', 'gpgpuStrandDamping',
];
const NUMERIC = KEYS.slice(1);
const src = (rel) => readFileSync(join(root, rel), 'utf8');
const typesSrc = src('types/configGpgpu.ts');
const panelSrc = src('components/controlPanelGlobalDisplayGpgpuForcesMorph.tsx');
const sceneSrc = src('components/sceneGpgpuSystem.tsx');
const starterSrc = src('lib/starterLibraryPresetExtensionChunk05Gpgpu.ts');

// ── 登録一式 ────────────────────────────────────────────────
for (const k of KEYS) {
  ok(`default exists: ${k}`, k in M.DEFAULT_CONFIG);
  ok(`description exists: ${k}`, typeof M.getParameterDescription(k) === 'string' && M.getParameterDescription(k).length > 0);
  ok(`ai catalog has: ${k}`, M.AI_SPEC_BY_KEY.has(k));
  ok(`type field exists: ${k}`, typesSrc.includes(`${k}:`));
  ok(`panel binds: ${k}`, panelSrc.includes(`'${k}'`));
}
for (const k of NUMERIC) {
  ok(`parameter catalog has: ${k}`, M.PARAMETER_CATALOG.some((e) => e.key === k));
  ok(`ja label exists: ${k}`, typeof M.PARAMETER_LABELS_JA[k] === 'string');
}
ok('bool key stays out of parameter catalog', !M.PARAMETER_CATALOG.some((e) => e.key === 'gpgpuStrandEnabled'));
ok('default enabled is false (inert by default)', M.DEFAULT_CONFIG.gpgpuStrandEnabled === false);
ok('defaults reproduce the S1a scenario', M.DEFAULT_CONFIG.gpgpuStrandCount === 64
  && M.DEFAULT_CONFIG.gpgpuStrandSegments === 8 && M.DEFAULT_CONFIG.gpgpuStrandLength === 80
  && M.DEFAULT_CONFIG.gpgpuStrandStretch === 1.0 && M.DEFAULT_CONFIG.gpgpuStrandBend === 0.9
  && M.DEFAULT_CONFIG.gpgpuStrandDamping === 0.01);

// ── パネルとマウントの形 ────────────────────────────────────
// F1-U1-GLOBAL 統合時の追随 (2026-12-07): 'Surface Fibers' の節見出しは
// 辞書参照 t('global.gpgpuForcesMorph.surfaceFibers') へ移行したため、
// 位置の錨を参照文字列へ移す (辞書 ja は移行前のリテラル
// 'Surface Fibers （モーフ面ファイバー）' と完全一致。並び順の主張は不変)。
const fiberIdx = panelSrc.indexOf("t('global.gpgpuForcesMorph.surfaceFibers')");
const strandIdx = panelSrc.indexOf('Dynamic Strands');
const strengthIdx = panelSrc.indexOf('gpgpuMorphStrength');
ok('strand block sits between Surface Fibers and the morph strength controls',
  fiberIdx >= 0 && strandIdx > fiberIdx && strengthIdx > strandIdx);
ok('scene mounts GpgpuStrands gated on the key',
  sceneSrc.includes('gpgpuStrandEnabled') && sceneSrc.includes('<GpgpuStrands config={config} isPlaying={isPlaying} />'));
ok('recipe exists', starterSrc.includes("createStarterPreset('starter-gpgpu-strand-wind-bundle'"));

// ── 供給の解決 ──────────────────────────────────────────────
{
  const cfg = { ...M.DEFAULT_CONFIG };
  const params = M.resolveStrandBundleParams(cfg);
  ok('params: particles = segments + 1', params.particlesPerStrand === 9);
  ok('params: segment length = length / segments', Math.abs(params.segmentLength - 10) < 1e-9);
  ok('params: count', params.strandCount === 64);

  const calm = M.resolveStrandWindInput(cfg);
  ok('wind off by default -> zero vector', calm.wind[0] === 0 && calm.wind[1] === 0 && calm.wind[2] === 0);
  ok('volume off by default -> null', calm.volume === null);
  ok('gravity is the registered constant', calm.gravityY === -240 && M.STRAND_GRAVITY_Y === -240);

  const windy = { ...cfg, gpgpuWindEnabled: true, gpgpuWindX: 0, gpgpuWindY: 0, gpgpuWindZ: 1, gpgpuWindStrength: 1.0 };
  const wIn = M.resolveStrandWindInput(windy);
  ok('wind maps at the registered gain (1.0 -> 120)', wIn.wind[2] === 120 && wIn.wind[0] === 0);

  const vol = { ...windy, gpgpuWindVolumeEnabled: true, gpgpuWindVolumeX: 5, gpgpuWindVolumeRadius: 60, gpgpuWindVolumeStrength: 0.5 };
  const vIn = M.resolveStrandWindInput(vol);
  ok('volume carried when enabled', vIn.volume !== null && vIn.volume.centerX === 5 && vIn.volume.radius === 60 && vIn.volume.strength === 0.5);
}

// ── 接続の煙テスト: 既定キー＋風で双子が揺れる ──────────────
{
  const cfg = { ...M.DEFAULT_CONFIG, gpgpuWindEnabled: true, gpgpuWindX: 0, gpgpuWindY: 0, gpgpuWindZ: 1, gpgpuWindStrength: 1.0 };
  const state = M.createStrandBundle(M.resolveStrandBundleParams(cfg));
  const input = M.resolveStrandWindInput(cfg);
  for (let s = 0; s < 600; s++) M.stepStrandBundle(state, input, 1 / 60);
  let sum = 0;
  for (let s = 0; s < state.strandStart.length; s++) {
    const tip = M.strandTipPosition(state, s);
    const rootPos = M.strandRootPosition(state, s);
    sum += Math.hypot(tip[0] - rootPos[0], tip[2] - rootPos[2]);
  }
  const mean = sum / state.strandStart.length;
  console.log('RECORD smoke mean tip lateral at strength 1.0:', mean);
  ok('smoke: bundle deflects under the authored wind (matches S1a W1)', Math.abs(mean - 36.67) < 2.0);
}

// ── E03S1B-3: resolver boundaries ─────────────────────────────
{
  const cfg = { ...M.DEFAULT_CONFIG };
  const absurd = M.resolveStrandBundleParams({
    ...cfg,
    gpgpuStrandCount: 1e9, gpgpuStrandSegments: 1e6,
    gpgpuStrandStretch: Number.NaN, gpgpuStrandDamping: 7,
  });
  ok('E03S1B-3: strand count is capped', absurd.strandCount === M.STRAND_COUNT_MAX,
    `count=${absurd.strandCount}`);
  ok('E03S1B-3: segments are capped', absurd.particlesPerStrand === M.STRAND_SEGMENTS_MAX + 1,
    `per=${absurd.particlesPerStrand}`);
  ok('E03S1B-3: NaN stiffness falls back to the default', absurd.stretchStiffness === 1.0);
  ok('E03S1B-3: damping clamps to [0, 1]', absurd.damping === 1);
  const neg = M.resolveStrandBundleParams({ ...cfg, gpgpuStrandDamping: -2, gpgpuStrandBend: -1 });
  ok('E03S1B-3: negative damping / bend clamp to 0', neg.damping === 0 && neg.bendStiffness === 0);
}

if (failures > 0) {
  console.log(`${failures} FAILURES`);
  process.exit(1);
}
console.log('ALL PASS');
