// Scanline on/off toggle (unit SCANLINE-TOGGLE, provisional ID) —
// dedicated checks for the screenScanlineEnabled key:
//   * default is false; absent keys resolve to false via normalizeConfig
//     while an explicit true and the intensity value survive untouched;
//   * the render gate in sceneOverlay zeroes the whole effective
//     scanline uniform (base + boosts) when the toggle is off, and the
//     shader's scanline term is proportional to that uniform, so 0
//     means no scanlines; when on, the pre-unit expression is unchanged;
//   * every library preset (TS starter/operator records, product-pack
//     patches applied over the default config, and the JSON library
//     files) opens with the toggle off, without losing its designed
//     intensity value;
//   * the in-panel FX preset buttons keep their click behaviour:
//     clean turns the toggle off, broadcast/ghost/surge turn it on
//     (same convention as screenSequenceDriveEnabled in that file);
//   * the key is registered (validate-keys record + key registry).
// Run: node scripts/scanline-toggle.test.mjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.scanline-toggle-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { STARTER_PRESETS } from './lib/starterLibrary.ts';
      export { OPERATOR_STARTER_PRESETS } from './lib/operatorGeneratedStarters.ts';
      export { PRODUCT_PACK_BUNDLES, applyProductPackBundle } from './lib/productPackLibrary.ts';
      export { SCREEN_FX_PRESETS } from './components/controlPanelPartsFx.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ---- 1) default + normalize semantics ----
check('DEFAULT_CONFIG.screenScanlineEnabled is false', M.DEFAULT_CONFIG.screenScanlineEnabled === false,
  String(M.DEFAULT_CONFIG.screenScanlineEnabled));
check('absent key resolves to false (preset-open form)',
  M.normalizeConfig({ screenScanlineIntensity: 0.42 }).screenScanlineEnabled === false);
check('intensity value is preserved when the toggle resolves off',
  M.normalizeConfig({ screenScanlineIntensity: 0.42 }).screenScanlineIntensity === 0.42);
check('explicit true survives normalizeConfig (on-path unchanged)',
  M.normalizeConfig({ screenScanlineEnabled: true, screenScanlineIntensity: 0.42 }).screenScanlineEnabled === true);
check('explicit false survives normalizeConfig',
  M.normalizeConfig({ screenScanlineEnabled: false, screenScanlineIntensity: 0.42 }).screenScanlineEnabled === false);

// ---- 2) render gate (structural pins on the real sources) ----
const overlay = readFileSync(join(ROOT, 'components/sceneOverlay.tsx'), 'utf8');
check('useFrame uniform is gated on the toggle (whole expression incl. boosts)',
  overlay.includes('material.uniforms.uScanlineIntensity.value = config.screenScanlineEnabled ? Math.min(1.25, config.screenScanlineIntensity + screenImpactBoost * 0.18 + sequenceDriveAmount * 0.08 + pulseDrive * 0.1) : 0;'));
check('initial uniform is gated on the toggle (whole expression incl. boosts)',
  overlay.includes('uScanlineIntensity: { value: config.screenScanlineEnabled ? Math.min(1.25, config.screenScanlineIntensity + screenImpactBoost * 0.18 + sequenceDriveAmount * 0.08 + initialPulseDrive * 0.1) : 0 },'));
check('early-return treats a disabled scanline as off regardless of intensity',
  overlay.includes('(config.screenScanlineIntensity <= 0.001 || !config.screenScanlineEnabled) &&'));
const shader = readFileSync(join(ROOT, 'components/sceneShaderOverlay.ts'), 'utf8');
check('shader scanline term is proportional to uScanlineIntensity (0 => no lines)',
  shader.includes('float scanline = pow(lineWave, 2.4) * uScanlineIntensity;'));

// ---- 3) UI wiring (structural pins) ----
const panel = readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayScreenFx.tsx'), 'utf8');
check('panel has a Scanline toggle wired to screenScanlineEnabled',
  panel.includes('<Toggle label="Scanline" value={config.screenScanlineEnabled}'));
check('scanline sliders render only when the toggle is on',
  panel.includes('{config.screenScanlineEnabled && (') &&
  panel.includes('label="Scanline Intensity"') &&
  panel.includes('label="Scanline Density"'));
check('Depth Fog block is untouched', panel.includes('<Toggle label="Depth Fog" value={config.depthFogEnabled}'));

// ---- 4) TS preset data: everything opens off, designed values kept ----
const starterOn = M.STARTER_PRESETS.filter((p) => p.config.screenScanlineEnabled !== false);
check(`all ${M.STARTER_PRESETS.length} starter presets open with scanline off`, starterOn.length === 0,
  starterOn.slice(0, 5).map((p) => p.id).join(', '));
const starterDesigned = M.STARTER_PRESETS.filter((p) => p.config.screenScanlineIntensity > 0);
// 10 = 7 direct starter literals + 3 starter records derived from the
// product-pack patches (trapcode-form-lattice / universe-retro-feedback /
// universe-broadcast-ghost), whose sources carry the explicit false too.
check('starter presets keep their designed intensity values (10 records > 0)',
  starterDesigned.length === 10, String(starterDesigned.length));
const operatorOn = M.OPERATOR_STARTER_PRESETS.filter((p) => p.config.screenScanlineEnabled !== false);
check(`all ${M.OPERATOR_STARTER_PRESETS.length} operator starter presets open with scanline off`,
  operatorOn.length === 0, operatorOn.slice(0, 5).map((p) => p.id).join(', '));
const packBad = [];
for (const bundle of M.PRODUCT_PACK_BUNDLES) {
  const applied = M.applyProductPackBundle({ ...M.DEFAULT_CONFIG }, bundle);
  if (applied.screenScanlineEnabled !== false) packBad.push(bundle.id);
}
check(`all ${M.PRODUCT_PACK_BUNDLES.length} product-pack bundles open with scanline off (applied over defaults)`,
  packBad.length === 0, packBad.join(', '));
const universe = M.applyProductPackBundle({ ...M.DEFAULT_CONFIG },
  M.PRODUCT_PACK_BUNDLES.find((b) => b.id === 'product-pack-universe-retro-feedback'));
check('Universe retro pack: off by default, designed intensity 0.42 kept for opt-in',
  universe.screenScanlineEnabled === false && universe.screenScanlineIntensity === 0.42,
  `${universe.screenScanlineEnabled}/${universe.screenScanlineIntensity}`);

// ---- 5) FX preset buttons keep their click behaviour ----
const fx = Object.fromEntries(M.SCREEN_FX_PRESETS.map((p) => [p.id, p.values]));
check('FX preset clean turns the toggle off', fx.clean.screenScanlineEnabled === false);
check('FX presets broadcast/ghost/surge turn the toggle on with their designed intensities',
  fx.broadcast.screenScanlineEnabled === true && fx.broadcast.screenScanlineIntensity === 0.42 &&
  fx.ghost.screenScanlineEnabled === true && fx.ghost.screenScanlineIntensity === 0.28 &&
  fx.surge.screenScanlineEnabled === true && fx.surge.screenScanlineIntensity === 0.18);

// ---- 6) JSON library data: explicit false on every designed-on record ----
const JSON_FILES = [
  'frontier-presets-20261107.json',
  'generated-presets-20261109-coverage-part1.json',
  'generated-presets-20261109-coverage-part2.json',
  'generated-presets-20261109-coverage-part3.json',
  'generated-presets-20261109-coverage-part4.json',
  'generated-presets-20261109.json',
  'generated-presets-20261115-expansion-part1.json',
  'generated-presets-20261115-expansion-part2.json',
  'generated-presets-20261115-expansion-part3.json',
  'generated-presets-20261115-expansion-part4.json',
  'generated-presets-20261115-expansion-part5.json',
  'generated-presets-20261115-expansion-part6.json',
  'generated-presets-20261115-expansion.json',
  'generated-presets-20261116-v160-starters.json',
  'generated-presets-20261122-v196-catalog-round-part1a.json',
  'generated-presets-20261122-v196-catalog-round-part2b.json',
  'generated-presets-20261122-v196-catalog-round.json',
  'public-library.json',
  'showcase-presets-20261108.json',
];
let jsonDesigned = 0;
let jsonBad = 0;
const walk = (o) => {
  if (o && typeof o === 'object') {
    if (!Array.isArray(o) && typeof o.screenScanlineIntensity === 'number' && o.screenScanlineIntensity > 0) {
      jsonDesigned += 1;
      if (o.screenScanlineEnabled !== false) jsonBad += 1;
      if (M.normalizeConfig(o).screenScanlineEnabled !== false) jsonBad += 1;
    }
    for (const v of Object.values(o)) walk(v);
  }
};
for (const f of JSON_FILES) walk(JSON.parse(readFileSync(join(ROOT, f), 'utf8')));
check(`all ${jsonDesigned} JSON library records with intensity > 0 carry explicit false and resolve off`,
  jsonDesigned === 200 && jsonBad === 0, `designed=${jsonDesigned} bad=${jsonBad}`);

// ---- 7) key registration ----
// re-pinned by PM-3 (2026-12-05): 1,916 -> 1,917 keys, fingerprint ea4ecb50 -> 94b7209b.
// re-pinned by F2-APIC-CONSUMPTION (2026-12-06): 1,919 -> 1,920 keys, fingerprint 3269ec43 -> 3a2609e5.
// re-pinned by SHAPE-AUTHOR (2026-12-06): 1,920 -> 1,921 keys, fingerprint 3a2609e5 -> dd8e5ad3.
// re-pinned by SPAWN-S3 (2026-12-06): 1,921 -> 1,922 keys, fingerprint dd8e5ad3 -> 25f90843.
// re-pinned by SPAWN-COLLIDE (2026-12-06): 1,922 -> 1,923 keys, fingerprint 25f90843 -> 450c9578.
// re-pinned by TEXT-ASSET (2026-12-06): 1,924 -> 1,925 keys, fingerprint 72b95217 -> 1fc888cd.
// re-pinned by FLIP-BOUNDARY (2026-12-06): 1,931 -> 1,931 keys, fingerprint 133adb0d -> 46b16f07.
// re-pinned by GS-19S2 (2026-12-06): 1,931 -> 1,932 keys, fingerprint 46b16f07 -> d05a2715.
// re-pinned by SHAPE-STACK-WIRE (2026-12-06): 1,932 -> 1,933 keys, fingerprint d05a2715 -> fd96d7d2.
// re-pinned by SPECIES-PLACEMENT-WIRE (2026-12-06): 1,933 -> 1,935 keys, fingerprint fd96d7d2 -> ee9c5736.
// re-pinned by LIFECYCLE-DEMON (2026-12-06): 1,935 -> 1,936 keys, fingerprint ee9c5736 -> ed11ebcb.
// re-pinned by BLACKBOX-RELATIONS (2026-12-06): 1,936 -> 1,938 keys, fingerprint ed11ebcb -> b05e0198.
// re-pinned by MODULE-STACK (2026-12-06): 1,938 -> 1,939 keys, fingerprint b05e0198 -> 3a6c9303.
// re-pinned by MATERIAL-LAYER-STACK (2026-12-06): 1,939 -> 1,940 keys, fingerprint 3a6c9303 -> b1df87a0.
// re-pinned by PARAM-KEYFRAME (2026-12-06): 1,940 -> 1,941 keys, fingerprint b1df87a0 -> bd7016da.
// re-pinned by SECONDARY-EMISSION (2026-12-06): 1,941 -> 1,946 keys, fingerprint bd7016da -> 90b30795.
// re-pinned by PATH-STEERING (2026-12-06): 1,946 -> 1,948 keys, fingerprint 90b30795 -> d9274ed3.
// re-pinned by EXT-2 (2026-12-06): 1,954 -> 1,955 keys, fingerprint 9b916500 -> dd07dee2.
// re-pinned by XP208-DENSITY-REPEL (2026-12-07): 1,955 -> 1,958 keys, fingerprint dd07dee2 -> d008a241.
// re-pinned by PBR-W2-BUNDLE-A (2026-12-07): 1,958 -> 1,965 keys, fingerprint d008a241 -> ce602416.
// re-pinned by WC-KI9P2-SVGF (integration, 2026-12-08): 1,974 -> 1,975 keys, fingerprint 246b101f -> 05d46c33.
// re-pinned by SPLAT-S5-STREAM (landing integration, 2026-12-09): 1,978 -> 1,980 keys, fingerprint 8f2d78ce -> f47b4eee.
// re-pinned by NP2-TAA-T2 (landing integration, 2026-12-09): 1,981 -> 1,982 keys, fingerprint 328582f0 -> 5cc4d257.
// re-pinned by PBR-NEXT1-STAGE1 (landing integration, 2026-12-09): 1,982 -> 1,984 keys, fingerprint 5cc4d257 -> 025cac26.
// re-pinned by GS14-10M-RA (landing integration, 2026-12-09): 1,984 -> 1,985 keys, fingerprint 025cac26 -> 8b4550fd.
// re-pinned by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10): 1,985 -> 1,993 keys, fingerprint 8b4550fd -> 4d1e743b.
// re-pinned by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10): 1,993 -> 1,995 keys, fingerprint 4d1e743b -> 81625a54.
// re-pinned by E04-S1B (landing integration, 2026-12-11): 1,995 -> 1,998 keys, fingerprint 81625a54 -> 9fda9214.
// re-pinned by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11): 1,998 -> 1,999 keys, fingerprint 9fda9214 -> 8d7f17df.
// re-pinned by PBR-EXPORT4 (landing integration, 2026-12-11): 1,999 -> 2,000 keys, fingerprint 8d7f17df -> dc2e93fd.
// re-pinned by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11): 2,000 -> 2,001 keys, fingerprint dc2e93fd -> d1471b2d.
// re-pinned by CAND43-SPEC-CORE (landing integration, 2026-12-13): 2,001 -> 2,002 keys, fingerprint d1471b2d -> 3c1ecf93.
const vk = JSON.parse(readFileSync(join(ROOT, 'scripts/validate-keys.fingerprint.json'), 'utf8'));
check('validate-keys record is 2005 keys and includes screenScanlineEnabled',
  vk.keyCount === 2074 && vk.keys.includes('screenScanlineEnabled'), String(vk.keyCount)); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
const registry = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
const regEntry = registry.keys.find((e) => e.key === 'screenScanlineEnabled');
check('key registry contains screenScanlineEnabled with default false',
  !!regEntry && regEntry.default === false && registry.keyCount === 2074, // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
  regEntry ? JSON.stringify(regEntry.default) : 'missing');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
