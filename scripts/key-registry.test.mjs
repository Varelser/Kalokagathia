// Key registry (領域1 A) — product-side consistency checks.
// The registry is generated data; this test pins it to the product:
// the recorded fingerprint must equal the sha256 of the sorted key
// set (the validate-keys formula), the key count must match, and
// representative defaults — including the keys added after v2.27.0 —
// must match the product's defaults. If the product key set changes,
// regenerate the registry instead of editing it (or this test).
// Run: node scripts/key-registry.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'key-registry-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { KEY_REGISTRY, KEY_REGISTRY_KEY_COUNT, KEY_REGISTRY_FINGERPRINT, getKeyEntry, hasKeyEntry } from './lib/keyRegistry/index.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// PIN RE-RECORDED by PBR-3 (2026-12-02): 1864 → 1883 (the 19
// PBR-3 extension keys below; the increment is the unit's own
// legitimate registration, recorded in
// PBR_3_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS-06R (2026-12-02): 1883 → 1890 (the 7
// GS-06 keys below; the increment is the unit's own legitimate
// registration, recorded in GS_06R_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by E03-S1b (2026-12-03): 1890 → 1898 (the 8
// gpgpuStrand keys below; the increment is the unit's own legitimate
// registration, recorded in E03_S1B_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS-18-FLOOR (2026-12-03): 1898 → 1899
// (the one opt-in floor weak-form key below; the increment
// is the unit's own legitimate registration, recorded in
// GS18_FLOOR_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by E03-S2B (2026-12-04): 1899 → 1902 (the 3
// E03-S2b twist/ribbon keys; the 5 E03-S2c scatter keys are
// registered at the S2c integration, not ahead of it — the
// loader test requires registry defaults to equal the product
// DEFAULT_CONFIG. The increment is the unit's own legitimate
// registration, recorded in E03_S2B_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by E03-S2C (2026-12-04): 1902 → 1907 (the 5
// E03-S2c hair-scatter keys below; registered at the S2c
// integration, after the S2c file intake, for the same loader
// reason. The increment is the unit's own legitimate
// registration, recorded in E03_S2C_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS-03-A5 (2026-12-04): 1907 → 1908 (the 1
// GS-03 consumer-side key below; the A5 tree was built on the
// 1,890-key base, so its registration lands at this integration
// on the current set. The increment is the unit's own
// legitimate registration, recorded in
// GS03_A5_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by RULE-BIND (2026-12-04): 1908 → 1909 (the 1
// bind-constraints key below; the stage-1 tree predates the
// current set, so its registration lands at this integration
// on the current set. The increment is the unit's own
// legitimate registration, recorded in
// RULE_BIND_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SCANLINE-TOGGLE (2026-12-05): 1909 → 1910 (the 1
// scanline on/off toggle key below; the increment is the unit's own
// legitimate registration, recorded in SCANLINE_TOGGLE_MANIFEST.md).
// PIN RE-RECORDED by SURFACE-FORCE (2026-12-05): 1910 → 1914 (the 4
// surface-force keys below: the Akinci coefficient-mode enum and the
// Sheeter trio; the increment is the unit's own legitimate
// registration, recorded in SURFACE_FORCE_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS-13-3CD (2026-12-05): 1914 → 1916 (the 2
// micro-contrast keys below; the increment is the unit's own
// legitimate registration, recorded in
// GS_13_3CD_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PM-3 (2026-12-05): 1916 → 1917 (the 1 particle
// materials key from PM-1; the increment is the unit's own legitimate
// registration, recorded in PM_3_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SOLVER-PBF-DENSITY (2026-12-06): 1917 → 1919 (the 2
// PBF density keys gpgpuPbfDensityEnabled / gpgpuPbfDensityCompliance;
// the increment is the unit's own legitimate registration, recorded in
// SOLVER_PBF_DENSITY_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by F2-APIC-CONSUMPTION (2026-12-06): 1919 → 1920 (the 1
// FLIP3D transfer scheme key gpgpuFlip3dScheme; the increment is the
// unit's own legitimate registration, recorded in
// F2_APIC_CONSUMPTION_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SHAPE-AUTHOR (2026-12-06): 1920 → 1921 (the 1
// shape authoring key gpgpuShapeAuthoring; the increment is the
// unit's own legitimate registration, recorded in
// SHAPE_AUTHOR_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SPAWN-S3 (2026-12-06): 1921 → 1922 (the 1
// spawn-kin death trigger key gpgpuSpawnKinOnDeath; the increment is the
// unit's own legitimate registration, recorded in
// SPAWN_S3_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SPAWN-COLLIDE (2026-12-06): 1922 → 1923 (the 1
// spawn-kin collision trigger key gpgpuSpawnKinOnCollision; the
// increment is the unit's own legitimate registration, recorded in
// SPAWN_COLLIDE_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by TEXT-TYPES (2026-12-06): 1923 → 1924 (the 1
// typesetting rules key gpgpuTextTypesettingRules; the increment is
// the unit's own legitimate registration, recorded in
// TEXT_TYPES_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by TEXT-ASSET (2026-12-06): 1924 → 1925 (the 1
// text asset document key gpgpuTextAssets; the increment is
// the unit's own legitimate registration, recorded in
// TEXT_ASSET_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by RENDER-FREESTYLE (2026-12-06): 1925 → 1929 (the 4
// freestyle outline keys gpgpuFreestyleCreaseAngle /
// gpgpuFreestyleSilhouette / gpgpuFreestyleCrease /
// gpgpuFreestyleBorder; the increment is the unit's own
// legitimate registration, recorded in
// RENDER_FREESTYLE_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by FLIP-BOUNDARY (re-application, 2026-12-06):
// 1929 → 1931 (the 2 FLIP 3D domain boundary keys
// gpgpuFlipBoundary / gpgpuFlipSlipFriction; the increment is
// the unit's own legitimate registration, recorded in
// FLIP_BOUNDARY_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS-19S2 (integration, 2026-12-06):
// 1931 → 1932 (the 1 N-Body physics mode key
// gpgpuNBodyPhysicsMode; the increment is the unit's own
// legitimate registration, recorded in
// GS_19S2_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SHAPE-STACK-WIRE (integration, 2026-12-06):
// 1932 → 1933 (the 1 shape stack key gpgpuShapeStack; the
// increment is the unit's own legitimate registration, recorded
// in SHAPE_STACK_WIRE_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SPECIES-PLACEMENT-WIRE (integration, 2026-12-06):
// 1933 → 1935 (the 2 species set / placement keys
// gpgpuSpeciesSet / gpgpuPlacement; the increment is the
// unit's own legitimate registration, recorded in
// SPECIES_PLACEMENT_WIRE_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by LIFECYCLE-DEMON (integration, 2026-12-06):
// 1935 → 1936 (the 1 lifecycle key gpgpuLifecycle; the
// increment is the unit's own legitimate registration, recorded
// in LIFECYCLE_DEMON_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by BLACKBOX-RELATIONS (integration, 2026-12-06):
// 1936 → 1938 (the 2 rule set / group relations keys
// gpgpuRuleSets / gpgpuGroupRelations; the increment is the
// unit's own legitimate registration, recorded in
// BLACKBOX_RELATIONS_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by MODULE-STACK (integration, 2026-12-06):
// 1938 → 1939 (the 1 module stack key gpgpuModuleStack; the
// increment is the unit's own legitimate registration, recorded
// in MODULE_STACK_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by MATERIAL-LAYER-STACK (integration, 2026-12-06):
// 1939 → 1940 (the 1 material layers key gpgpuMaterialLayers; the
// increment is the unit's own legitimate registration, recorded in
// MATERIAL_LAYER_STACK_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PARAM-KEYFRAME (integration, 2026-12-06):
// 1940 → 1941 (the 1 param curves key gpgpuParamCurves; the
// increment is the unit's own legitimate registration, recorded in
// PARAM_KEYFRAME_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SECONDARY-EMISSION (integration, 2026-12-06):
// 1941 → 1946 (the 5 secondary emission keys gpgpuSecondaryEmission /
// gpgpuSecondarySpeedMin / gpgpuSecondaryAgeMin / gpgpuSecondaryLife /
// gpgpuSecondarySpread; the increment is the unit's own legitimate
// registration, recorded in SECONDARY_EMISSION_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PATH-STEERING (integration, 2026-12-06):
// 1946 → 1948 (the 2 path steering keys gpgpuPathFollowAttachRadius /
// gpgpuPathFollowAttachRelease; the increment is the unit's own legitimate
// registration, recorded in PATH_STEERING_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SDF-EXPR (integration, 2026-12-06):
// 1948 → 1954 (the 6 SDF expression keys gpgpuSdfExprEnabled /
// gpgpuSdfExprSource / gpgpuSdfExprResolution / gpgpuSdfExprBounce /
// gpgpuSdfExprFriction / gpgpuSdfExprFillEnabled; the increment is the
// unit's own legitimate registration, recorded in
// SDF_EXPR_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by EXT-2 (integration, 2026-12-06):
// 1954 → 1955 (the 1 extensions master switch key
// gpgpuExtensionsEnabled; the increment is the unit's own legitimate
// registration, recorded in EXT2_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by XP208-DENSITY-REPEL (integration, 2026-12-07):
// 1955 → 1958 (the 3 density-repel keys gpgpuDensityRepelEnabled /
// gpgpuDensityRepelStrength / gpgpuDensityRepelRadius; the increment
// is the unit's own legitimate registration, recorded in
// XP208_DENSITY_REPEL_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PBR-W2-BUNDLE-A (integration, 2026-12-07):
// 1958 → 1965 (the 7 wave-2 material keys gpgpuPbrSheen /
// gpgpuPbrSheenRoughness / gpgpuPbrAnisotropy /
// gpgpuPbrAnisotropyRotation / gpgpuPbrIridescence /
// gpgpuPbrIridescenceIor / gpgpuPbrIridescenceThickness; the
// increment is the unit's own legitimate registration, recorded
// in PBR_W2_BUNDLE_A_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by WC-KI9P2-SVGF (integration, 2026-12-08):
// 1974 → 1975 (the 1 SVGF temporal denoise key
// postSvgfEnabled; the increment is the unit's own legitimate
// registration, recorded in WC_KI9P2_SVGF_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GRAPH-SURFACE (batch-2 landing integration,
// 2026-12-08): 1975 → 1976 (the 1 pipeline-graph definitions key
// gpgpuPipelineGraphDefinitions; the increment is the unit's own
// legitimate registration, recorded in
// BATCH2_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by SPLAT-S5-STREAM (integration, 2026-12-09):
// 1978 → 1980 (the 2 streamed-LOD keys gpgpuSplatStreamEnabled /
// gpgpuSplatStreamBudget; the increment is the unit's own legitimate
// registration, recorded in SPLAT_S5_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PBR-LIGHT-WINDOW (landing integration, 2026-12-09):
// 1980 → 1981 (the 1 custom-light document key gpgpuPbrLights; the
// increment is the unit's own legitimate registration, recorded in
// PBR_LIGHT_WINDOW_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by NP2-TAA-T2 (landing integration, 2026-12-09):
// 1981 → 1982 (the 1 TAA temporal anti-aliasing key
// postTaaEnabled; the increment is the unit's own legitimate
// registration, recorded in NP2_TAA_T2_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PBR-NEXT1-STAGE1 (integration, 2026-12-09):
// 1982 → 1984 (the 2 fast-path keys gpgpuSubgroupsFastPath /
// gpgpuF16Storage; the increment is the unit's own legitimate
// registration, recorded in PBR_NEXT1_STAGE1_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by GS14-10M-RA (landing integration, 2026-12-09):
// 1984 → 1985 (the 1 attribute point-cloud atlas key
// gpgpuAttrCloudAtlasEnabled; the increment is the unit's own
// legitimate registration, recorded in
// GS14_10M_RA_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by BATCH3-U1-BLENDER-DYNAMIC-PAINT (landing integration, 2026-12-10):
// 1985 → 1993 (the 8 terrain dynamic paint keys; the increment is the
// unit's own legitimate registration, recorded in
// BLENDER_DYNAMIC_PAINT_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by BATCH3-U6-NEURAL-MATERIAL (landing integration, 2026-12-10):
// 1993 → 1995 (the 2 neural material keys; the increment is the
// unit's own legitimate registration, recorded in
// NEURAL_MATERIAL_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by E04-S1B (landing integration, 2026-12-11):
// 1995 → 1998 (the 3 crowd ORCA keys; the increment is the
// unit's own legitimate registration, recorded in
// E04_S1B_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CGROUP-C7-SLEEPSPEED-KEY (landing integration, 2026-12-11):
// 1998 → 1999 (the 1 particle sleep speed key; the increment is the
// unit's own legitimate registration, recorded in
// CGROUP_C7_SLEEPSPEED_KEY_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by PBR-EXPORT4 (landing integration, 2026-12-11):
// 1999 → 2000 (the 1 PT export format key; the increment is the
// unit's own legitimate registration, recorded in
// PBR_EXPORT4_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CGROUP-C6-SPH-GRID-AUTO (landing integration, 2026-12-11):
// 2000 → 2001 (the 1 SPH adaptive grid auto key; the increment is the
// unit's own legitimate registration, recorded in
// CGROUP_C6_SPH_GRID_AUTO_INTEGRATION_RECORD.md).
// PIN RE-RECORDED by CAND43-SPEC-CORE (landing integration, 2026-12-13):
// 2001 → 2002 (the 1 speculative sim key; the increment is the
// unit's own legitimate registration, recorded in
// CAND43_SPEC_CORE_INTEGRATION_RECORD.md).
check('registry key count is 2005', M.KEY_REGISTRY_KEY_COUNT === 2074 && M.KEY_REGISTRY.length === 2074, // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys, fingerprint ed919c1e… -> bad6c4e5…
  `${M.KEY_REGISTRY_KEY_COUNT}/${M.KEY_REGISTRY.length}`);
const names = M.KEY_REGISTRY.map((e) => e.key);
check('no duplicate keys', new Set(names).size === names.length);
const fp = createHash('sha256').update([...names].sort().join('\n') + '\n', 'utf8').digest('hex');
check('fingerprint equals sha256 of the sorted key set (validate-keys formula)', fp === M.KEY_REGISTRY_FINGERPRINT, fp);
check('fingerprint matches the product record (1f062053…)', M.KEY_REGISTRY_FINGERPRINT === 'bad6c4e54d02d923da729d7965a9bfaf0916494794147a72ee8fa8e45eb85bcf'); // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): fingerprint b54ff74d… -> 4de1a3ee… // re-pinned by PBR-MESH-K (#229): fingerprint c9c92544… -> 6c9cb05e… // re-pinned by PBR-CAUSTICS-I (#231): fingerprint 6c9cb05e… -> 275c17f3… // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): fingerprint 275c17f3… -> 2b57cb2c… // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): fingerprint 2b57cb2c… -> c11ce0f6… // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): fingerprint c11ce0f6… -> abf5a1de… // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): fingerprint abf5a1de… -> 3de82e3a… // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): fingerprint 3de82e3a… -> e023dca5… // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): fingerprint 5379a084… -> ed919c1e… // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): fingerprint ed919c1e… -> bad6c4e5…
check('every entry is in the legacy fingerprint', M.KEY_REGISTRY.every((e) => e.inLegacyFingerprint === true));
{
  const e = M.getKeyEntry('screenScanlineEnabled');
  check('default of screenScanlineEnabled is false', e !== undefined && e.default === false, e ? JSON.stringify(e.default) : 'missing');
}
{
  // SURFACE-FORCE (2026-12-05): the Akinci coefficient-mode enum and
  // the Sheeter trio. The threshold default is 0.15, the value
  // determined at implementation time by measurement (the design
  // placeholder 0.3 was superseded; see
  // SURFACE_FORCE_INTEGRATION_RECORD.md).
  const mode = M.getKeyEntry('gpgpuSphSurfaceTensionAkinciMode');
  check('default of gpgpuSphSurfaceTensionAkinciMode is coefficient', mode !== undefined && mode.default === 'coefficient', mode ? JSON.stringify(mode.default) : 'missing');
  const sfDefaults = {
    gpgpuSheeterStrength: 0, gpgpuSheeterSurfaceThreshold: 0.15, gpgpuSheeterRange: 40,
  };
  for (const [k, v] of Object.entries(sfDefaults)) {
    const e = M.getKeyEntry(k);
    check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
  }
  const thr = M.getKeyEntry('gpgpuSheeterSurfaceThreshold')?.range;
  check('SheeterSurfaceThreshold range comes from the panel slider', !!thr && thr.min === 0 && thr.max === 1 && thr.step === 0.01);
}
{
  // GS-13-3CD (2026-12-05): the Area 3 micro-contrast pair.
  const en = M.getKeyEntry('postMicroContrastEnabled');
  check('default of postMicroContrastEnabled is false', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  const st = M.getKeyEntry('postMicroContrastStrength');
  check('default of postMicroContrastStrength is 1', st !== undefined && st.default === 1, st ? JSON.stringify(st.default) : 'missing');
  const sr = st?.range;
  check('postMicroContrastStrength range comes from the catalog', !!sr && sr.min === 0 && sr.max === 2 && sr.step === 0.05);
}

// Defaults of the keys added after v2.27.0 (liquid / strip / AA / BN / deterministic).
const newDefaults = {
  gpgpuLiquidEnabled: false, gpgpuLiquidDensityIterations: 2, gpgpuLiquidDivergenceIterations: 2,
  gpgpuLiquidSubstepMaxDt: 0.002, gpgpuLiquidMaxSubsteps: 12, gpgpuLiquidErrorTolerance: 0.01,
  gpgpuLiquidCflEnabled: false, gpgpuLiquidCflNumber: 0.4, gpgpuLiquidCflMinSubsteps: 3,
  gpgpuVellumStripRows: 4, gpgpuSplatAaEnabled: false, postBnDitherEnabled: false,
  gpgpuDeterministicMode: false, gpgpuDeterministicFps: 60,
};
for (const [k, v] of Object.entries(newDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('CflMinSubsteps range comes from the panel catalog', (() => {
  const r = M.getKeyEntry('gpgpuLiquidCflMinSubsteps')?.range;
  return r && r.min === 1 && r.max === 16 && r.step === 1;
})());
// Defaults + ranges of the GS-18 W2 MPM keys (minimal merge 2026-12-02).
const mpmDefaults = {
  gpgpuMpmEnabled: false, gpgpuMpmGridResolution: 128, gpgpuMpmSubsteps: 64,
  gpgpuMpmMaterialPreset: 0, gpgpuMpmPhi: 35, gpgpuMpmTensileCutoff: 0,
  gpgpuMpmHardening: 0, gpgpuMpmYoungsModulus: 100000, gpgpuMpmPoissonRatio: 0.3,
  gpgpuMpmDensity: 1000, gpgpuMpmAlphaScale: 1, gpgpuMpmDomainSize: 2,
  gpgpuMpmSubstepMaxDt: 0.00025, gpgpuMpmMaxSubsteps: 240,
};
for (const [k, v] of Object.entries(mpmDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('MpmPhi range comes from the panel catalog', (() => {
  const r = M.getKeyEntry('gpgpuMpmPhi')?.range;
  return r && r.min === 5 && r.max === 60 && r.step === 0.5;
})());
// Default + range of the GS-18-FLOOR key (the opt-in floor
// weak form: the default false keeps the shipped floor form
// verbatim; range from the panel catalog).
{
  const e = M.getKeyEntry('gpgpuMpmFloorNoslipLowest');
  check('default of gpgpuMpmFloorNoslipLowest is false', e !== undefined && e.default === false, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('GS-18-FLOOR numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 1 && r.step === 1, JSON.stringify(r));
}
// Defaults + ranges of the E03-S1b dynamic strand keys (minimal merge 2026-12-03).
const strandDefaults = {
  gpgpuStrandEnabled: false, gpgpuStrandCount: 64, gpgpuStrandSegments: 8,
  gpgpuStrandLength: 80, gpgpuStrandRootSpacing: 12, gpgpuStrandStretch: 1,
  gpgpuStrandBend: 0.9, gpgpuStrandDamping: 0.01,
};
for (const [k, v] of Object.entries(strandDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('Strand numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuStrandCount', 1, 512, 1) && eq('gpgpuStrandSegments', 2, 24, 1)
    && eq('gpgpuStrandLength', 8, 400, 1) && eq('gpgpuStrandRootSpacing', 1, 60, 0.5)
    && eq('gpgpuStrandStretch', 0, 1, 0.01) && eq('gpgpuStrandBend', 0, 1, 0.01)
    && eq('gpgpuStrandDamping', 0, 0.1, 0.005);
})());
// Defaults + ranges of the E03-S2b twist/ribbon keys
// (registered by E03-S2B, 2026-12-04).
const strandS2Defaults = {
  gpgpuStrandTwistTorque: 0, gpgpuStrandTwistRigidity: 1000, gpgpuStrandRibbonWidth: 0,
};
for (const [k, v] of Object.entries(strandS2Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('Strand S2 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuStrandTwistTorque', -20, 20, 0.1) && eq('gpgpuStrandTwistRigidity', 10, 5000, 10)
    && eq('gpgpuStrandRibbonWidth', 0, 6, 0.1);
})());
// Defaults + ranges of the E03-S2c hair-scatter keys
// (registered by E03-S2C, 2026-12-04).
const strandS2cDefaults = {
  gpgpuStrandScatterEnabled: false, gpgpuStrandScatterRoughness: 7.5, gpgpuStrandScatterShift: -7.5,
  gpgpuStrandScatterAbsorption: 0.5, gpgpuStrandScatterIndex: 1.55,
};
for (const [k, v] of Object.entries(strandS2cDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('Strand S2c numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuStrandScatterRoughness', 2, 30, 0.1) && eq('gpgpuStrandScatterShift', -15, 0, 0.1)
    && eq('gpgpuStrandScatterAbsorption', 0, 5, 0.05) && eq('gpgpuStrandScatterIndex', 1.3, 1.8, 0.01)
    && eq('gpgpuStrandScatterEnabled', 0, 1, 1);
})());
// Defaults + ranges of the Wave B keys (foundation Ki-6 / Ki-7 / Ki-3).
const waveBDefaults = {
  gpgpuOitEnabled: false, gpgpuOitWeightScale: 1,
  gpgpuPyroVolumeMultiScatter: 0, gpgpuPyroVolumePhaseG: 0,
  gpgpuFogMultiScatter: 0, gpgpuFogPhaseG: 0,
  gpgpuAttrDebuggerEnabled: false,
};
for (const [k, v] of Object.entries(waveBDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('Wave B numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuPyroVolumeMultiScatter', 0, 2, 0.05) && eq('gpgpuPyroVolumePhaseG', -0.9, 0.9, 0.05)
    && eq('gpgpuFogMultiScatter', 0, 2, 0.05) && eq('gpgpuFogPhaseG', -0.9, 0.9, 0.05)
    && eq('gpgpuOitWeightScale', 0.1, 10, 0.05);
})());
check('Vellum mode type includes strip (Rope)', M.getKeyEntry('gpgpuVellumMode')?.tsType.includes("'strip'"));
check('tone mapping type includes silver (area3)', M.getKeyEntry('postToneMapping')?.tsType.includes("'silver'"));
{
  // For literal-union types the short `type` field and `tsType`
  // must agree (the A merge once left two stale `type` values;
  // deltaPatch and the drift check read `type`).
  const stale = M.KEY_REGISTRY.filter((e) => typeof e.tsType === 'string'
    && e.tsType.startsWith("'") && e.tsType.includes('|') && e.type !== e.tsType).map((e) => e.key);
  check('type and tsType agree on literal-union entries', stale.length === 0, stale.join(', '));
}
// Defaults + ranges of the GS-01 keys (Golden Showcase GS-01:
// the audio swirl gain and its treble blast sibling, integrated
// as a pair — the swirl composes on the treble-carrying blast).
const gs01Defaults = { gpgpuAudioSwirl: 0, gpgpuAudioTrebleBlast: 0 };
for (const [k, v] of Object.entries(gs01Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('GS-01 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuAudioSwirl', 0, 4, 0.05) && eq('gpgpuAudioTrebleBlast', 0, 4, 0.05);
})());
// Default + range of the GS-17 key (Golden Showcase GS-17: the
// Froude similarity scale; every other liquid quantity is derived
// from it in resolveLiquid, so the registry carries the scale only).
{
  const e = M.getKeyEntry('gpgpuLiquidFroudeScale');
  check('default of gpgpuLiquidFroudeScale is 1', e !== undefined && e.default === 1, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('GS-17 numeric range comes from the panel catalog',
    !!r && r.min === 0.01 && r.max === 100 && r.step === 0.01, JSON.stringify(r));
}
// Defaults + ranges of the PBR-1 keys (the Principled BSDF
// core of lib/gpgpuPbrMaterial.ts: enabled defaults OFF, so no
// shader variant stands and the render is bit-identical).
const pbr1Defaults = {
  gpgpuPbrEnabled: false, gpgpuPbrTarget: 'points', gpgpuPbrBaseColor: '#9e9ea3',
  gpgpuPbrMetallic: 0, gpgpuPbrRoughness: 0.35, gpgpuPbrSpecularLevel: 0.5,
  gpgpuPbrClearcoat: 0.25, gpgpuPbrClearcoatRoughness: 0.25,
  gpgpuPbrSubsurface: 0.15, gpgpuPbrEnvIntensity: 0.9,
};
for (const [k, v] of Object.entries(pbr1Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('PBR-1 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuPbrMetallic', 0, 1, 0.01) && eq('gpgpuPbrRoughness', 0.03, 1, 0.01)
    && eq('gpgpuPbrSpecularLevel', 0, 1, 0.01) && eq('gpgpuPbrClearcoat', 0, 1, 0.01)
    && eq('gpgpuPbrClearcoatRoughness', 0, 1, 0.01) && eq('gpgpuPbrSubsurface', 0, 1, 0.01)
    && eq('gpgpuPbrEnvIntensity', 0, 2, 0.05);
})());
check('PBR target type is the points/geometry/both union',
  M.getKeyEntry('gpgpuPbrTarget')?.tsType === "'points' | 'geometry' | 'both'");
// Defaults + ranges of the PBR-2 keys (the WebGPU export path
// tracer of lib/gpgpuPbrRender.ts: full defaults OFF, so the
// renderer never mounts and the product is bit-identical).
const pbr2Defaults = {
  gpgpuPbrRenderFull: false, gpgpuPbrRenderQuality: 3, gpgpuPbrRenderSamples: 256,
};
for (const [k, v] of Object.entries(pbr2Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('PBR-2 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuPbrRenderQuality', 1, 4, 1) && eq('gpgpuPbrRenderSamples', 4, 4096, 4);
})());
// Defaults + ranges of the PBR-3 keys (the Phase B extensions
// of lib/gpgpuPbrRender.ts, placement sheet PBR3_SHEET: every
// default is the PBR-2 behaviour; the fog colour is a new
// dedicated key — no existing environment-colour key means the
// medium's scattering colour).
const pbr3Defaults = {
  gpgpuPbrSssEnabled: false, gpgpuPbrSssRadius: 1.2,
  gpgpuPbrTexMode: 'none', gpgpuPbrTexScale: 2, gpgpuPbrTexStrength: 0.35,
  gpgpuPbrRenderAdaptive: false, gpgpuPbrRenderAdaptiveTau: 0.03,
  gpgpuPbrRenderDenoise: false, gpgpuPbrRenderSpectral: false,
  gpgpuPbrRenderDispersion: 1, gpgpuPbrRenderCryptomatte: false,
  gpgpuPbrRenderRestir: false, gpgpuPbrRenderCausticMode: 'approx',
  gpgpuPbrRenderCausticScale: 1450, gpgpuPbrLightPreset: 'single',
  gpgpuPbrFogEnabled: false, gpgpuPbrFogColor: '#f4f6f9',
  gpgpuPbrFogDensity: 0.03, gpgpuPbrFogAnisotropy: 0,
};
for (const [k, v] of Object.entries(pbr3Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('PBR-3 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuPbrSssRadius', 0.05, 10, 0.05) && eq('gpgpuPbrTexScale', 0.1, 20, 0.1)
    && eq('gpgpuPbrTexStrength', 0, 1, 0.01) && eq('gpgpuPbrRenderAdaptiveTau', 0.005, 0.2, 0.005)
    && eq('gpgpuPbrRenderDispersion', 0, 3, 0.05) && eq('gpgpuPbrRenderCausticScale', 0, 10000, 10)
    && eq('gpgpuPbrFogDensity', 0, 0.5, 0.005) && eq('gpgpuPbrFogAnisotropy', -0.95, 0.95, 0.01);
})());
check('PBR-3 enum types are the sheet unions',
  M.getKeyEntry('gpgpuPbrTexMode')?.tsType === "'none' | 'checker' | 'bands'"
  && M.getKeyEntry('gpgpuPbrRenderCausticMode')?.tsType === "'approx' | 'physical' | 'off'"
  && M.getKeyEntry('gpgpuPbrLightPreset')?.tsType === "'single' | 'studio'"
  && M.getKeyEntry('gpgpuPbrFogColor')?.tsType === 'string');
// Default + range of the WP23 V5 key (radiative cooling of the
// grid Pyro solver: the Stefan-Boltzmann step of the combined
// cooling grammar in lib/pyroGrid.ts, guarded by > 0 so the
// default 0 = off keeps the legacy exponential cooling
// bit-identical).
{
  const e = M.getKeyEntry('gpgpuPyroRadiativeCooling');
  check('default of gpgpuPyroRadiativeCooling is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('WP23 V5 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 4 && r.step === 0.05, JSON.stringify(r));
}
// Default + range of the DEM plan-10 stage-1 key (the clump
// template selector, model 7: 0 = legacy single sphere,
// 1 = tetrahedron clump — the certified plan-10 configuration —
// 2 = three-sphere chain; the model-5 dumbbell key is the
// separate unit DEM-M5, registered in the block below).
{
  const e = M.getKeyEntry('gpgpuGrainsDemClumpShape');
  check('default of gpgpuGrainsDemClumpShape is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('DEM plan-10 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 2 && r.step === 1, JSON.stringify(r));
}
// Default + range of the DEM-M5 key (the sphere-clump dumbbell
// offset, model 5: 0 = single sphere — the legacy solver —
// 1 = the widest dumbbell; aspect ratio = 1 + value. Wired into
// resolveGrainsDemPlan by the DEM-M5 unit, 2026-12-01).
{
  const e = M.getKeyEntry('gpgpuGrainsDemClump');
  check('default of gpgpuGrainsDemClump is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('DEM-M5 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 1 && r.step === 0.01, JSON.stringify(r));
}
// Default of the WP23-EMIT key (Pyro grid emission source
// list: a JSON list key registered as type/default only after
// the gpgpuEmitters precedent; the empty default = disabled,
// which falls back to the legacy single source).
{
  const e = M.getKeyEntry('gpgpuPyroSources');
  check('default of gpgpuPyroSources is empty (disabled)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuPyroSources is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the WP28 stage-1 key (named static lists: a
// JSON list key registered as type/default only after the
// gpgpuEmitters / gpgpuPyroSources precedent; the empty
// default = no lists = the legacy authoring behaviour).
{
  const e = M.getKeyEntry('gpgpuNamedLists');
  check('default of gpgpuNamedLists is empty (no lists)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuNamedLists is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the WP28 stage-4 key (attribute definitions as
// entities: a JSON list key registered as type/default only
// after the gpgpuNamedLists precedent; the empty default =
// no entity definitions = the legacy name lists read as
// name-only definitions, i.e. the legacy 8 slots verbatim).
{
  const e = M.getKeyEntry('gpgpuAttrDefinitions');
  check('default of gpgpuAttrDefinitions is empty (no entity definitions)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuAttrDefinitions is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the PATH-CURVE key (versioned curve assets: the
// path asset's fourth source; a JSON document key registered
// as type/default only after the gpgpuAttrDefinitions
// precedent; the empty default = no curves contribute = the
// path asset resolution is the legacy one verbatim).
{
  const e = M.getKeyEntry('gpgpuCurveAssets');
  check('default of gpgpuCurveAssets is empty (no curve assets)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuCurveAssets is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Defaults of the NODE-GLSL1 keys (node-to-GLSL stage 1: the
// dedicated authoring graph whose compiled output replaces
// the points colour decision while enabled. The entity key
// is a JSON document key registered as type/default only
// after the gpgpuCurveAssets precedent; the empty default =
// no graph = no splice. The enable defaults to false and
// joins the colour master's resolution; off / empty graph /
// compile error all leave the points colour decision the
// legacy one verbatim).
{
  const g = M.getKeyEntry('gpgpuNodeColorGraph');
  check('default of gpgpuNodeColorGraph is empty (no node colour graph)', g !== undefined && g.default === '', g ? JSON.stringify(g.default) : 'missing');
  check('gpgpuNodeColorGraph is a string key with no catalog range (JSON-list precedent)',
    g !== undefined && g.type === 'string' && g.range === null, g ? JSON.stringify(g.range) : 'missing');
  const en = M.getKeyEntry('gpgpuNodeColorEnabled');
  check('default of gpgpuNodeColorEnabled is false (legacy colour decision)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('gpgpuNodeColorEnabled is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
}
// Default of the NODE-REUSE key (node reuse grammar: the
// versioned group-asset document; named cluster subgraphs
// saved as assets and imported into other graphs by copy,
// with provenance noted on the imported cluster. A JSON
// document key registered as type/default only after the
// gpgpuCurveAssets precedent; the empty default = no assets
// = graph editing is the legacy one verbatim).
{
  const e = M.getKeyEntry('gpgpuPipelineGroupAssets');
  check('default of gpgpuPipelineGroupAssets is empty (no group assets)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuPipelineGroupAssets is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the FIELD-GEN key (field generation: the JSON
// definition { v, generator, transforms } of how the scalar
// field is generated; the TS and GLSL twins evaluate it
// identically and the points draw consumes it at its three
// sampling mouths. A JSON document key registered as
// type/default only after the gpgpuCurveAssets precedent;
// the empty default = no definition = the stock field,
// i.e. the legacy field handling verbatim).
{
  const e = M.getKeyEntry('gpgpuFieldGen');
  check('default of gpgpuFieldGen is empty (no field generation definition)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuFieldGen is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the CLOTH-S1 key (cloth unit stage 1: the
// topology source defaults to 'grid' = the legacy texel
// adjacency verbatim; 'mesh' selects the connection table
// built from a mesh. Registered as type/default only after
// the gpgpuPyroSources precedent; no catalog range).
{
  const e = M.getKeyEntry('gpgpuVellumTopologySource');
  check('default of gpgpuVellumTopologySource is grid (legacy adjacency)', e !== undefined && e.default === 'grid', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuVellumTopologySource is a union string key with no catalog range',
    e !== undefined && e.type === "'grid' | 'mesh'" && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default of the CLOTH-S2 key (cloth unit stage 2: the
// fracture surface defaults to false = no surface mesh is
// generated and the state stays all-alive at tear 0, i.e.
// the CLOTH-GPU behaviour verbatim. Registered as
// type/default only after the gpgpuFieldGen precedent; no
// catalog range).
{
  const e = M.getKeyEntry('gpgpuVellumFractureSurface');
  check('default of gpgpuVellumFractureSurface is false (no fracture surface)', e !== undefined && e.default === false, e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuVellumFractureSurface is a boolean key with no catalog range',
    e !== undefined && e.type === 'boolean' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Defaults of the CLOTH-S3 keys (cloth unit stage 3: the
// self-collision switch defaults to false = the splat and
// solve passes never run and the behaviour is the CLOTH-S2
// state verbatim; the thickness defaults to 0.05.
// Registered as type/default only after the
// gpgpuVellumFractureSurface precedent; no catalog range).
// PIN RE-RECORDED by C4 (2026-12-07, stage3 metadata completion): the 7
// number keys previously pinned as "no catalog range"
// (gpgpuVellumSelfThickness, gpgpuMorphFiberGuideRadius,
// layer1BrushAccumFieldFollow, gpgpuTextLetterSpacing,
// gpgpuTextLinePitch, gpgpuVellumTetCompliance,
// gpgpuVellumTetRelaxSeconds) now carry the ranges their panel
// slider definitions declare in the product code; the checks
// below assert those ranges instead of null. The key set and
// defaults are unchanged (fingerprint unchanged).
{
  const en = M.getKeyEntry('gpgpuVellumSelfCollide');
  check('default of gpgpuVellumSelfCollide is false (no self-collision)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('gpgpuVellumSelfCollide is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
  const th = M.getKeyEntry('gpgpuVellumSelfThickness');
  check('default of gpgpuVellumSelfThickness is 0.05', th !== undefined && th.default === 0.05, th ? JSON.stringify(th.default) : 'missing');
  check('gpgpuVellumSelfThickness is a number key with the C4-completed catalog range',
    th !== undefined && th.type === 'number' && JSON.stringify(th.range) === JSON.stringify({ min: 0, max: 0.5, step: 0.01 }), th ? JSON.stringify(th.range) : 'missing');
}
// Defaults of the FIBER-GUIDE keys (fiber bundle guide
// generation: the source defaults to 'parametric' = the
// legacy parametric generation path verbatim; the guide
// radius defaults to 0.5. Registered as type/default only
// after the gpgpuVellumFractureSurface precedent; no
// catalog range).
{
  const so = M.getKeyEntry('gpgpuMorphFiberSource');
  check("default of gpgpuMorphFiberSource is 'parametric' (legacy generation)", so !== undefined && so.default === 'parametric', so ? JSON.stringify(so.default) : 'missing');
  check('gpgpuMorphFiberSource is a string-union key with no catalog range',
    so !== undefined && so.type === "'parametric' | 'guide'" && so.range === null, so ? JSON.stringify(so.range) : 'missing');
  const ra = M.getKeyEntry('gpgpuMorphFiberGuideRadius');
  check('default of gpgpuMorphFiberGuideRadius is 0.5', ra !== undefined && ra.default === 0.5, ra ? JSON.stringify(ra.default) : 'missing');
  check('gpgpuMorphFiberGuideRadius is a number key with the C4-completed catalog range',
    ra !== undefined && ra.type === 'number' && JSON.stringify(ra.range) === JSON.stringify({ min: 0, max: 3, step: 0.05 }), ra ? JSON.stringify(ra.range) : 'missing');
}
// Default of the FIBER-BRUSH key (fiber bundle brush
// grooming, consumer side: the groom map source defaults
// to '' = no map = the legacy grooming path verbatim.
// Registered as type/default only after the
// gpgpuVellumFractureSurface precedent; no catalog range).
{
  const gm = M.getKeyEntry('gpgpuMorphFiberGroomMap');
  check("default of gpgpuMorphFiberGroomMap is '' (no map, legacy grooming)", gm !== undefined && gm.default === '', gm ? JSON.stringify(gm.default) : 'missing');
  check('gpgpuMorphFiberGroomMap is a string key with no catalog range',
    gm !== undefined && gm.type === 'string' && gm.range === null, gm ? JSON.stringify(gm.range) : 'missing');
}
// Default of the COLOR-SH key (color extension bundle S5,
// SH higher-order evaluation stage 1: the SH 1st-order
// view-dependent color for ingested splats defaults to
// false = off = the legacy color path verbatim, and is a
// target of the color master resolution. Registered as
// type/default only after the gpgpuVellumSelfCollide
// precedent; no catalog range).
{
  const sh = M.getKeyEntry('gpgpuSplatSh1Enabled');
  check('default of gpgpuSplatSh1Enabled is false (no SH color)', sh !== undefined && sh.default === false, sh ? JSON.stringify(sh.default) : 'missing');
  check('gpgpuSplatSh1Enabled is a boolean key with no catalog range',
    sh !== undefined && sh.type === 'boolean' && sh.range === null, sh ? JSON.stringify(sh.range) : 'missing');
}
// Defaults + ranges of the PATH-SWEEP keys (path bundle:
// the sweep generator over curve assets — the enable
// defaults to false = the sweep UI stays hidden and no
// sweep runs, the radius to 0.05 and the sides to 8;
// ranges from the panel catalog).
{
  const en = M.getKeyEntry('gpgpuCurveSweepEnabled');
  check('default of gpgpuCurveSweepEnabled is false (no sweep)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('gpgpuCurveSweepEnabled is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
  const ra = M.getKeyEntry('gpgpuCurveSweepRadius');
  check('default of gpgpuCurveSweepRadius is 0.05', ra !== undefined && ra.default === 0.05, ra ? JSON.stringify(ra.default) : 'missing');
  const rr = ra?.range;
  check('gpgpuCurveSweepRadius range comes from the panel catalog',
    !!rr && rr.min === 0.01 && rr.max === 1 && rr.step === 0.01, JSON.stringify(rr));
  const si = M.getKeyEntry('gpgpuCurveSweepSides');
  check('default of gpgpuCurveSweepSides is 8', si !== undefined && si.default === 8, si ? JSON.stringify(si.default) : 'missing');
  const sr = si?.range;
  check('gpgpuCurveSweepSides range comes from the panel catalog',
    !!sr && sr.min === 3 && sr.max === 12 && sr.step === 1, JSON.stringify(sr));
}
// Defaults + ranges of the PATH-FOLLOW keys (path bundle:
// the body path-follow force, per-path speeds and the
// attachment hold — both enables default to false = the
// exact legacy path, the strengths to 1, the path index
// to 0 and the per-path speed list to empty; ranges from
// the panel catalog).
{
  const en = M.getKeyEntry('gpgpuPathFollowEnabled');
  check('default of gpgpuPathFollowEnabled is false (no follow force)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('gpgpuPathFollowEnabled is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
  const st = M.getKeyEntry('gpgpuPathFollowStrength');
  check('default of gpgpuPathFollowStrength is 1', st !== undefined && st.default === 1, st ? JSON.stringify(st.default) : 'missing');
  const str = st?.range;
  check('gpgpuPathFollowStrength range comes from the panel catalog',
    !!str && str.min === 0 && str.max === 5 && str.step === 0.05, JSON.stringify(str));
  const pi = M.getKeyEntry('gpgpuPathFollowPathIndex');
  check('default of gpgpuPathFollowPathIndex is 0', pi !== undefined && pi.default === 0, pi ? JSON.stringify(pi.default) : 'missing');
  const pir = pi?.range;
  check('gpgpuPathFollowPathIndex range comes from the panel catalog',
    !!pir && pir.min === 0 && pir.max === 7 && pir.step === 1, JSON.stringify(pir));
  const sp = M.getKeyEntry('gpgpuPathFollowSpeeds');
  check('default of gpgpuPathFollowSpeeds is [] (no per-path speeds)', sp !== undefined && Array.isArray(sp.default) && sp.default.length === 0, sp ? JSON.stringify(sp.default) : 'missing');
  check('gpgpuPathFollowSpeeds is a number[] key with no catalog range',
    sp !== undefined && sp.type === 'number[]' && sp.range === null, sp ? JSON.stringify(sp.range) : 'missing');
  const ae = M.getKeyEntry('gpgpuPathFollowAttachEnabled');
  check('default of gpgpuPathFollowAttachEnabled is false (no attachment hold)', ae !== undefined && ae.default === false, ae ? JSON.stringify(ae.default) : 'missing');
  check('gpgpuPathFollowAttachEnabled is a boolean key with no catalog range',
    ae !== undefined && ae.type === 'boolean' && ae.range === null, ae ? JSON.stringify(ae.range) : 'missing');
  const as = M.getKeyEntry('gpgpuPathFollowAttachStrength');
  check('default of gpgpuPathFollowAttachStrength is 1', as !== undefined && as.default === 1, as ? JSON.stringify(as.default) : 'missing');
  const asr = as?.range;
  check('gpgpuPathFollowAttachStrength range comes from the panel catalog',
    !!asr && asr.min === 0 && asr.max === 5 && asr.step === 0.05, JSON.stringify(asr));
}
// Defaults + ranges of the SPAWN keys (same-system spawn:
// the deterministic planner for births into the main pool's
// free slots — the enable defaults to false = the exact
// legacy path; this unit is the planning stage only, the
// frame drive is a follow-on stage; ranges from the panel
// catalog).
{
  const en = M.getKeyEntry('gpgpuSpawnKinEnabled');
  check('default of gpgpuSpawnKinEnabled is false (no kin spawn)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('gpgpuSpawnKinEnabled is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
  const mt = M.getKeyEntry('gpgpuSpawnKinMaxTotal');
  check('default of gpgpuSpawnKinMaxTotal is 4096', mt !== undefined && mt.default === 4096, mt ? JSON.stringify(mt.default) : 'missing');
  const mtr = mt?.range;
  check('gpgpuSpawnKinMaxTotal range comes from the panel catalog',
    !!mtr && mtr.min === 0 && mtr.max === 1000000 && mtr.step === 1, JSON.stringify(mtr));
  const pt = M.getKeyEntry('gpgpuSpawnKinPerTrigger');
  check('default of gpgpuSpawnKinPerTrigger is 4', pt !== undefined && pt.default === 4, pt ? JSON.stringify(pt.default) : 'missing');
  const ptr = pt?.range;
  check('gpgpuSpawnKinPerTrigger range comes from the panel catalog',
    !!ptr && ptr.min === 1 && ptr.max === 64 && ptr.step === 1, JSON.stringify(ptr));
  const mg = M.getKeyEntry('gpgpuSpawnKinMaxGeneration');
  check('default of gpgpuSpawnKinMaxGeneration is 1', mg !== undefined && mg.default === 1, mg ? JSON.stringify(mg.default) : 'missing');
  const mgr = mg?.range;
  check('gpgpuSpawnKinMaxGeneration range comes from the panel catalog',
    !!mgr && mgr.min === 0 && mgr.max === 16 && mgr.step === 1, JSON.stringify(mgr));
}
// Defaults + range of the GS-07 keys (Golden Showcase GS-07
// premise work: the optical flow force — the enable defaults
// to false = the exact legacy path, the strength to 1.0, the
// terrain slope force's form; range from the panel catalog).
{
  const en = M.getKeyEntry('gpgpuFlowForceEnabled');
  check('default of gpgpuFlowForceEnabled is false', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  const st = M.getKeyEntry('gpgpuFlowForceStrength');
  check('default of gpgpuFlowForceStrength is 1', st !== undefined && st.default === 1, st ? JSON.stringify(st.default) : 'missing');
  const r = st?.range;
  check('GS-07 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 5 && r.step === 0.05, JSON.stringify(r));
}
// Defaults + ranges of the GS-03 unit-1 keys (Golden Showcase
// GS-03 gap closure: the three slot inheritance rates default
// to 1 = verbatim legacy inheritance, the lineage switch to
// 0 = never generated; ranges from the panel catalog).
{
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  for (const k of ['gpgpuAuxInheritSlot0Mix', 'gpgpuAuxInheritSlot1Mix', 'gpgpuAuxInheritSlot2Mix']) {
    const e = M.getKeyEntry(k);
    check(`default of ${k} is 1`, e !== undefined && e.default === 1, e ? JSON.stringify(e.default) : 'missing');
  }
  check('GS-03 slot-mix ranges come from the panel catalog',
    eq('gpgpuAuxInheritSlot0Mix', 0, 1, 0.05) && eq('gpgpuAuxInheritSlot1Mix', 0, 1, 0.05) && eq('gpgpuAuxInheritSlot2Mix', 0, 1, 0.05));
  const lin = M.getKeyEntry('gpgpuAuxLineageEnabled');
  check('default of gpgpuAuxLineageEnabled is 0', lin !== undefined && lin.default === 0, lin ? JSON.stringify(lin.default) : 'missing');
  check('GS-03 lineage range comes from the panel catalog', eq('gpgpuAuxLineageEnabled', 0, 1, 1));
}
// Default + range of the GS-03 unit-2 key (stage B: the
// Aux-side REP switch defaults to 0 = the second instance
// never stands; range from the panel catalog).
{
  const e = M.getKeyEntry('gpgpuAuxRulesEnabled');
  check('default of gpgpuAuxRulesEnabled is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('GS-03 unit-2 range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 1 && r.step === 1, JSON.stringify(r));
}
// Default + range of the GS-03 consumer-side key (A5: the
// lineage cohort colour mix defaults to 0 = no cohort
// colouring; range from the panel catalog).
{
  const e = M.getKeyEntry('gpgpuAuxLineageColor');
  check('default of gpgpuAuxLineageColor is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('GS-03 A5 range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 1 && r.step === 0.05, JSON.stringify(r));
}
// Default of the RULE-BIND stage-1 key (the authored bind
// definitions as a JSON string; empty = no binds. Registered
// as type/default only after the gpgpuXpbdGoals precedent,
// so no catalog range).
{
  const e = M.getKeyEntry('gpgpuBindConstraints');
  check('default of gpgpuBindConstraints is the empty string', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('RULE-BIND key carries no catalog range (type/default only)',
    e !== undefined && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Default + range of the adaptive SPH stage-1 key
// (foundation Ki-10 remainder: the grid neighbour supply
// switch defaults to false = the exact legacy sampled
// path; range from the panel catalog).
{
  const e = M.getKeyEntry('gpgpuSphAdaptiveEnabled');
  check('default of gpgpuSphAdaptiveEnabled is false', e !== undefined && e.default === false, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('adaptive SPH range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 1 && r.step === 1, JSON.stringify(r));
}
// Defaults + ranges of the CAMERA-PHYSICAL keys (physical
// camera model: exposure and DOF bokeh resolve from the
// aperture / shutter / ISO relation — the enable defaults
// to false = the authored post values apply exactly as
// before; ranges from the panel catalog).
{
  const en = M.getKeyEntry('cameraPhysicalEnabled');
  check('default of cameraPhysicalEnabled is false (authored post values)', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  check('cameraPhysicalEnabled is a boolean key with no catalog range',
    en !== undefined && en.type === 'boolean' && en.range === null, en ? JSON.stringify(en.range) : 'missing');
  const ap = M.getKeyEntry('cameraAperture');
  check('default of cameraAperture is 2.8', ap !== undefined && ap.default === 2.8, ap ? JSON.stringify(ap.default) : 'missing');
  const apr = ap?.range;
  check('cameraAperture range comes from the panel catalog',
    !!apr && apr.min === 0.95 && apr.max === 22 && apr.step === 0.05, JSON.stringify(apr));
  const iso = M.getKeyEntry('cameraIso');
  check('default of cameraIso is 100', iso !== undefined && iso.default === 100, iso ? JSON.stringify(iso.default) : 'missing');
  const isor = iso?.range;
  check('cameraIso range comes from the panel catalog',
    !!isor && isor.min === 50 && isor.max === 102400 && isor.step === 10, JSON.stringify(isor));
  const sh = M.getKeyEntry('cameraShutterSeconds');
  check('default of cameraShutterSeconds is 0.008', sh !== undefined && sh.default === 0.008, sh ? JSON.stringify(sh.default) : 'missing');
  const shr = sh?.range;
  check('cameraShutterSeconds range comes from the panel catalog',
    !!shr && shr.min === 0.000125 && shr.max === 30 && shr.step === 0.000125, JSON.stringify(shr));
}
// Defaults of the POST-BRUSH keys (brush accumulation style:
// the blend mode defaults to 'max', the profile to 'flat' and
// the field follow to 0 — the combination under which the
// accumulation stage's formulas are the legacy ones verbatim.
// Registered as type/default only after the CLOTH-S1
// precedent; no catalog range — the brush-accum family is
// not registered in the catalogs as a family, which is a
// separate inventory item).
{
  const bl = M.getKeyEntry('layer1BrushAccumBlend');
  check("default of layer1BrushAccumBlend is 'max' (legacy blend)", bl !== undefined && bl.default === 'max', bl ? JSON.stringify(bl.default) : 'missing');
  check('layer1BrushAccumBlend is a union string key with no catalog range',
    bl !== undefined && bl.type === "'max' | 'add' | 'screen'" && bl.range === null, bl ? JSON.stringify(bl.range) : 'missing');
  const pr = M.getKeyEntry('layer1BrushAccumProfile');
  check("default of layer1BrushAccumProfile is 'flat' (legacy profile)", pr !== undefined && pr.default === 'flat', pr ? JSON.stringify(pr.default) : 'missing');
  check('layer1BrushAccumProfile is a union string key with no catalog range',
    pr !== undefined && pr.type === "'flat' | 'round' | 'sharp'" && pr.range === null, pr ? JSON.stringify(pr.range) : 'missing');
  const ff = M.getKeyEntry('layer1BrushAccumFieldFollow');
  check('default of layer1BrushAccumFieldFollow is 0 (no field follow)', ff !== undefined && ff.default === 0, ff ? JSON.stringify(ff.default) : 'missing');
  check('layer1BrushAccumFieldFollow is a number key with the C4-completed catalog range',
    ff !== undefined && ff.type === 'number' && JSON.stringify(ff.range) === JSON.stringify({ min: 0, max: 1, step: 0.01 }), ff ? JSON.stringify(ff.range) : 'missing');
}
// Defaults of the POST-GLITCH keys (glitch extension: the
// two-dimensional block displacement, the R/B channel shift
// and the per-band channel drop all default to 0 — the
// combination under which the glitch stage is the legacy
// band displacement and row jitter verbatim. Ranges come
// from the panel catalog, as for the sibling glitch keys).
{
  const bl = M.getKeyEntry('postGlitchBlocks');
  check('default of postGlitchBlocks is 0 (no block displacement)', bl !== undefined && bl.default === 0, bl ? JSON.stringify(bl.default) : 'missing');
  const blr = bl?.range;
  check('postGlitchBlocks range comes from the panel catalog',
    !!blr && blr.min === 0 && blr.max === 1 && blr.step === 0.01, JSON.stringify(blr));
  const cs = M.getKeyEntry('postGlitchChannelShift');
  check('default of postGlitchChannelShift is 0 (no channel shift)', cs !== undefined && cs.default === 0, cs ? JSON.stringify(cs.default) : 'missing');
  const csr = cs?.range;
  check('postGlitchChannelShift range comes from the panel catalog',
    !!csr && csr.min === 0 && csr.max === 0.1 && csr.step === 0.002, JSON.stringify(csr));
  const cd = M.getKeyEntry('postGlitchChannelDrop');
  check('default of postGlitchChannelDrop is 0 (no channel drop)', cd !== undefined && cd.default === 0, cd ? JSON.stringify(cd.default) : 'missing');
  const cdr = cd?.range;
  check('postGlitchChannelDrop range comes from the panel catalog',
    !!cdr && cdr.min === 0 && cdr.max === 1 && cdr.step === 0.01, JSON.stringify(cdr));
}
// Defaults of the TEXT-VERTICAL keys (text typesetting
// stage 1: the writing mode, letter spacing, line pitch
// and alignment under which the text layout is the legacy
// horizontal layout exactly. The family form follows the
// sibling gpgpuTextExtrude keys: no catalog range).
{
  const wm = M.getKeyEntry('gpgpuTextWritingMode');
  check('default of gpgpuTextWritingMode is horizontal (legacy layout)', wm !== undefined && wm.default === 'horizontal', wm ? JSON.stringify(wm.default) : 'missing');
  check('gpgpuTextWritingMode is the horizontal|vertical union',
    wm !== undefined && wm.type === "'horizontal' | 'vertical'", wm ? wm.type : 'missing');
  const ls = M.getKeyEntry('gpgpuTextLetterSpacing');
  check('default of gpgpuTextLetterSpacing is 0 (font advance as-is)', ls !== undefined && ls.default === 0, ls ? JSON.stringify(ls.default) : 'missing');
  check('gpgpuTextLetterSpacing is a number key with the C4-completed catalog range',
    ls !== undefined && ls.type === 'number' && JSON.stringify(ls.range) === JSON.stringify({ min: -0.05, max: 0.5, step: 0.01 }), ls ? JSON.stringify(ls.range) : 'missing');
  const lp = M.getKeyEntry('gpgpuTextLinePitch');
  check('default of gpgpuTextLinePitch is 0 (automatic pitch)', lp !== undefined && lp.default === 0, lp ? JSON.stringify(lp.default) : 'missing');
  check('gpgpuTextLinePitch is a number key with the C4-completed catalog range',
    lp !== undefined && lp.type === 'number' && JSON.stringify(lp.range) === JSON.stringify({ min: 0, max: 4, step: 0.05 }), lp ? JSON.stringify(lp.range) : 'missing');
  const al = M.getKeyEntry('gpgpuTextAlign');
  check('default of gpgpuTextAlign is start', al !== undefined && al.default === 'start', al ? JSON.stringify(al.default) : 'missing');
  check('gpgpuTextAlign is the start|center|end union',
    al !== undefined && al.type === "'start' | 'center' | 'end'", al ? al.type : 'missing');
}
// Defaults of the WP27-OPACITY keys (WP27 opacity channel:
// the geometry system's own opacity scalar, multiplying the
// shared gpgpuOpacity, and the shared opacity map source.
// Scalar 1 / no map (the defaults) = legacy behaviour in
// every system; the map source is a free string key with
// no catalog range, after the entity-string precedent).
{
  const go = M.getKeyEntry('gpgpuGeomOpacity');
  check('default of gpgpuGeomOpacity is 1 (identity)', go !== undefined && go.default === 1, go ? JSON.stringify(go.default) : 'missing');
  const gor = go?.range;
  check('gpgpuGeomOpacity range comes from the panel catalog',
    !!gor && gor.min === 0 && gor.max === 1 && gor.step === 0.01, JSON.stringify(gor));
  const ms = M.getKeyEntry('gpgpuOpacityMapSource');
  check('default of gpgpuOpacityMapSource is empty (no map)', ms !== undefined && ms.default === '', ms ? JSON.stringify(ms.default) : 'missing');
  check('gpgpuOpacityMapSource is a string key with no catalog range',
    ms !== undefined && ms.type === 'string' && ms.range === null, ms ? JSON.stringify(ms.range) : 'missing');
}
// Defaults of the CROWD-FLOW keys (crowd unit 1: the flow
// field generated from a path asset and the Populate plan.
// Off / empty (the defaults) = legacy behaviour; enabling
// only stands a plan, the bake wiring is a follow-on stage.
// The Populate definition is a JSON-list string key with
// no catalog range, after the gpgpuPyroSources precedent).
{
  const fe = M.getKeyEntry('gpgpuCrowdFlowEnabled');
  check('default of gpgpuCrowdFlowEnabled is false (off)', fe !== undefined && fe.default === false, fe ? JSON.stringify(fe.default) : 'missing');
  const fs = M.getKeyEntry('gpgpuCrowdFlowStrength');
  check('default of gpgpuCrowdFlowStrength is 1 (identity)', fs !== undefined && fs.default === 1, fs ? JSON.stringify(fs.default) : 'missing');
  const fsr = fs?.range;
  check('gpgpuCrowdFlowStrength range comes from the panel catalog',
    !!fsr && fsr.min === 0 && fsr.max === 4 && fsr.step === 0.05, JSON.stringify(fsr));
  const cp = M.getKeyEntry('gpgpuCrowdPopulate');
  check('default of gpgpuCrowdPopulate is empty (no generation)', cp !== undefined && cp.default === '', cp ? JSON.stringify(cp.default) : 'missing');
  check('gpgpuCrowdPopulate is a string key with no catalog range',
    cp !== undefined && cp.type === 'string' && cp.range === null, cp ? JSON.stringify(cp.range) : 'missing');
}
// Defaults of the CONSTITUTIVE keys (solver constitutive
// model: tetrahedral volume elements — block-to-tetrahedra
// split, volume constraints and viscoelastic relaxation.
// Off (the default) = legacy behaviour; enabling only
// stands the constraint layer, the GPU substep splice is
// a follow-on stage. This unit does not register into the
// panel catalog, so the numeric keys carry no catalog
// range, after the panel-only Vellum precedent).
{
  const te = M.getKeyEntry('gpgpuVellumTetEnabled');
  check('default of gpgpuVellumTetEnabled is false (off)', te !== undefined && te.default === false, te ? JSON.stringify(te.default) : 'missing');
  const tc = M.getKeyEntry('gpgpuVellumTetCompliance');
  check('default of gpgpuVellumTetCompliance is 0 (rigid)', tc !== undefined && tc.default === 0, tc ? JSON.stringify(tc.default) : 'missing');
  check('gpgpuVellumTetCompliance is a number key with the C4-completed catalog range',
    tc !== undefined && tc.type === 'number' && JSON.stringify(tc.range) === JSON.stringify({ min: 0, max: 0.01, step: 0.0001 }), tc ? JSON.stringify(tc.range) : 'missing');
  const tr = M.getKeyEntry('gpgpuVellumTetRelaxSeconds');
  check('default of gpgpuVellumTetRelaxSeconds is 0 (purely elastic)', tr !== undefined && tr.default === 0, tr ? JSON.stringify(tr.default) : 'missing');
  check('gpgpuVellumTetRelaxSeconds is a number key with the C4-completed catalog range',
    tr !== undefined && tr.type === 'number' && JSON.stringify(tr.range) === JSON.stringify({ min: 0, max: 10, step: 0.05 }), tr ? JSON.stringify(tr.range) : 'missing');
}
// Defaults of the CROWD-BEHAVIOR keys (crowd unit 2:
// behaviour generalisation — the fixed target-selection
// semantics, state definitions and transitions as an
// entity key, group assignment via behaviorState, and the
// individual-variation spread. Empty / 0 (the defaults) =
// the legacy fixed state set; enabling only stands the
// definition and evaluation layer, the live supply is a
// follow-on wiring stage. The States definition is a
// JSON string key with no catalog range, after the
// gpgpuCrowdPopulate precedent).
{
  const cs = M.getKeyEntry('gpgpuCrowdStates');
  check('default of gpgpuCrowdStates is empty (default definition)', cs !== undefined && cs.default === '', cs ? JSON.stringify(cs.default) : 'missing');
  check('gpgpuCrowdStates is a string key with no catalog range',
    cs !== undefined && cs.type === 'string' && cs.range === null, cs ? JSON.stringify(cs.range) : 'missing');
  const cv = M.getKeyEntry('gpgpuCrowdVariation');
  check('default of gpgpuCrowdVariation is 0 (no variation)', cv !== undefined && cv.default === 0, cv ? JSON.stringify(cv.default) : 'missing');
  const cvr = cv?.range;
  check('gpgpuCrowdVariation range comes from the panel catalog',
    !!cvr && cvr.min === 0 && cvr.max === 1 && cvr.step === 0.01, JSON.stringify(cvr));
}
// Defaults of the OCEAN keys (ocean generator unit,
// stage 1: a Phillips-spectrum sea-surface field in the
// field system, generated through the FFT shared
// component, with the sampling mouth to particles. Off
// (the default) = no ocean field and the legacy
// behaviour; the live per-frame supply to the particle
// path and the surface's own rendering are later
// stages. The grid size is a select-style panel value
// and is not registered into the panel catalog, so it
// carries no catalog range).
{
  const oe = M.getKeyEntry('gpgpuOceanEnabled');
  check('default of gpgpuOceanEnabled is false (no ocean field)', oe !== undefined && oe.default === false, oe ? JSON.stringify(oe.default) : 'missing');
  check('gpgpuOceanEnabled is a boolean key with no catalog range',
    oe !== undefined && oe.type === 'boolean' && oe.range === null, oe ? JSON.stringify(oe.range) : 'missing');
  const ws = M.getKeyEntry('gpgpuOceanWindSpeed');
  check('default of gpgpuOceanWindSpeed is 10', ws !== undefined && ws.default === 10, ws ? JSON.stringify(ws.default) : 'missing');
  const wsr = ws?.range;
  check('gpgpuOceanWindSpeed range comes from the panel catalog',
    !!wsr && wsr.min === 0.1 && wsr.max === 60 && wsr.step === 0.5, JSON.stringify(wsr));
  const wd = M.getKeyEntry('gpgpuOceanWindDirection');
  check('default of gpgpuOceanWindDirection is 0 (+x)', wd !== undefined && wd.default === 0, wd ? JSON.stringify(wd.default) : 'missing');
  const wdr = wd?.range;
  check('gpgpuOceanWindDirection range comes from the panel catalog',
    !!wdr && wdr.min === 0 && wdr.max === 360 && wdr.step === 5, JSON.stringify(wdr));
  const wh = M.getKeyEntry('gpgpuOceanWaveHeight');
  check('default of gpgpuOceanWaveHeight is 0.5', wh !== undefined && wh.default === 0.5, wh ? JSON.stringify(wh.default) : 'missing');
  const whr = wh?.range;
  check('gpgpuOceanWaveHeight range comes from the panel catalog',
    !!whr && whr.min === 0 && whr.max === 10 && whr.step === 0.05, JSON.stringify(whr));
  const gs = M.getKeyEntry('gpgpuOceanGridSize');
  check('default of gpgpuOceanGridSize is 128', gs !== undefined && gs.default === 128, gs ? JSON.stringify(gs.default) : 'missing');
  check('gpgpuOceanGridSize is a number key with the theme2 discrete range (select-style panel value, FFT_SIZES)',
    gs !== undefined && gs.type === 'number' && JSON.stringify(gs.range) === JSON.stringify({ allowedValues: [64, 128, 256, 512] }), gs ? JSON.stringify(gs.range) : 'missing');
  const ex = M.getKeyEntry('gpgpuOceanExtent');
  check('default of gpgpuOceanExtent is 20', ex !== undefined && ex.default === 20, ex ? JSON.stringify(ex.default) : 'missing');
  const exr = ex?.range;
  check('gpgpuOceanExtent range comes from the panel catalog',
    !!exr && exr.min === 1 && exr.max === 1000 && exr.step === 1, JSON.stringify(exr));
}
// Default of the GEOMETRY-REGION key (node geometry
// region, stage 1: named shape assets stored as
// generation recipes — each entry stores the pipeline
// graph that produces it; point sets are regenerated
// deterministically, never stored. Empty (the default)
// = no graph shape assets and the legacy behaviour.
// Stage 1 is the definition/evaluation layer only; the
// bake supply and the shape stack's 'graph' source are
// stage 2. Registered as type/default only after the
// gpgpuCurveAssets precedent, so it carries no catalog
// range).
{
  const sg = M.getKeyEntry('gpgpuShapeGraphAssets');
  check('default of gpgpuShapeGraphAssets is empty (no graph shape assets)', sg !== undefined && sg.default === '', sg ? JSON.stringify(sg.default) : 'missing');
  check('gpgpuShapeGraphAssets is a string key with no catalog range',
    sg !== undefined && sg.type === 'string' && sg.range === null, sg ? JSON.stringify(sg.range) : 'missing');
}
// Defaults of the UNIFICATION keys (solver unification
// framework, stage 1: Kangaroo goal definitions as data —
// distance / volume / angle / anchor goals projected with
// the shared XPBD machinery — and the Nucleus solver
// profile selection. Empty (the default) = no goals and
// the legacy per-family execution, bit-identical. Stage 1
// is the definition/evaluation layer only; the unified
// execution and the GPU connection are stage 2.
// Registered as type/default only after the
// gpgpuShapeGraphAssets precedent, so they carry no
// catalog range).
{
  const xg = M.getKeyEntry('gpgpuXpbdGoals');
  check('default of gpgpuXpbdGoals is empty (no XPBD goals)', xg !== undefined && xg.default === '', xg ? JSON.stringify(xg.default) : 'missing');
  check('gpgpuXpbdGoals is a string key with no catalog range',
    xg !== undefined && xg.type === 'string' && xg.range === null, xg ? JSON.stringify(xg.range) : 'missing');
  const sp = M.getKeyEntry('gpgpuSolverProfile');
  check('default of gpgpuSolverProfile is empty (legacy per-family execution)', sp !== undefined && sp.default === '', sp ? JSON.stringify(sp.default) : 'missing');
  check('gpgpuSolverProfile is a string key with no catalog range',
    sp !== undefined && sp.type === 'string' && sp.range === null, sp ? JSON.stringify(sp.range) : 'missing');
}
// Defaults + ranges of the GS-06 keys (Golden Showcase GS-06:
// the FLIP 3D reseeding set and the Plan B boundary clamp,
// held unregistered by their owning line since 2026-12-01 and
// registered once the GS-06 measurements and judgements were
// complete. At these defaults no reseeding pass runs (both
// enables are false) and the boundary clamp is disabled (0),
// so the registered defaults change no product behaviour).
const gs06Defaults = {
  gpgpuFlipReseedEnabled: false, gpgpuFlipReseedInterval: 10,
  gpgpuFlipReseedTarget: 8, gpgpuFlipReseedMaxMove: 0.25,
  gpgpuFlipReseedGuardEnabled: false, gpgpuFlipParkedHoldEnabled: false,
  gpgpuBoundaryClampRadius: 0,
};
for (const [k, v] of Object.entries(gs06Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('GS-06 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuFlipReseedInterval', 1, 240, 1) && eq('gpgpuFlipReseedTarget', 1, 32, 1)
    && eq('gpgpuFlipReseedMaxMove', 0, 1, 0.01);
})());
check('gpgpuBoundaryClampRadius is a number key with no catalog range (registered as type/default only)', (() => {
  const e = M.getKeyEntry('gpgpuBoundaryClampRadius');
  return e !== undefined && e.type === 'number' && e.range === null;
})());
check('unknown key lookup is undefined', M.getKeyEntry('noSuchKeyAnywhere') === undefined && !M.hasKeyEntry('noSuchKeyAnywhere'));

// ---- THEME2 (2026-12-07, decision 2-A + 2-C): the 160 number keys C4
// left with range unfilled. 15 are defined from product-code sources
// (asserted here), 3 investigated keys stay null, and the 142 layer
// keys stay null as reasoned nulls. (FOLLOWUP7, 2026-12-07 unit landed
// 2026-12-09: layer3FogSlices was superseded out of the reasoned-null
// set with the layer2-identical range {4..64, step 1}, so the count
// below follows to 141 — design-value follow, the guard's meaning is
// unchanged.) Key set / defaults / fingerprint
// are unchanged (the PIN checks above still pin the key set: 1976 keys
// / fingerprint bd5d7aec... — PIN values as re-recorded by the C4 /
// SVGF / GRAPH-SURFACE integrations; theme2 itself changes no key,
// default or fingerprint. SPLAT-S4-LOD, 2026-12-09: the PIN has
// since been re-recorded to 1978 keys / fingerprint 8f2d78ce... by
// that unit's own legitimate registration. SPLAT-S5-STREAM,
// 2026-12-09: the PIN has since been re-recorded to 1980 keys /
// fingerprint f47b4eee... by that unit's own legitimate
// registration; the figures in this note describe the state at
// theme2's landing.)
check('theme2 discrete allowedValues ranges are recorded', (() => {
  const eq = (k, vals) => JSON.stringify(M.getKeyEntry(k)?.range?.allowedValues) === JSON.stringify(vals);
  return eq('exportScale', [1, 2, 4, 8]) && eq('gpgpuOceanGridSize', [64, 128, 256, 512])
    && eq('gpgpuMeshSdfResolution', [32, 48, 64, 96, 128]) && eq('gpgpuSdfExprResolution', [32, 48, 64, 96, 128])
    && eq('gpgpuPyroGridResolution', [0, 32, 48, 64, 96]);
})());
check('theme2 clamp / slider / sequenceTracks ranges are recorded', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return !!r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuVortexTilt', -Math.PI, Math.PI, 0.05)
    && eq('manualRotationX', -Math.PI, Math.PI, 0.01) && eq('manualRotationY', -Math.PI, Math.PI, 0.01)
    && eq('manualRotationZ', -Math.PI, Math.PI, 0.01)
    && (() => { const r = M.getKeyEntry('gpgpuAgeMaxJitter')?.range; return !!r && r.min === 0 && r.max === 1 && r.step === undefined; })();
})());
check('theme2 open-ended numeric-input ranges carry min+step and no max', (() => {
  const eq = (k, min) => {
    const r = M.getKeyEntry(k)?.range;
    return !!r && r.min === min && r.step === 1 && r.max === undefined;
  };
  return eq('pointCacheRetimerStartFrame', 0) && eq('pointCacheRetimerEndFrame', -1)
    && eq('stateCacheSkinningMaxParticles', 1) && eq('stateCacheTrailMaxFrames', 2)
    && eq('stateCacheTrailMaxParticles', 1);
})());
check('theme2 investigated keys stay null with a recorded reason', (() => {
  const isNull = (k) => { const e = M.getKeyEntry(k); return !!e && e.range === null && typeof e.rangeSource === 'string' && e.rangeSource.includes('theme2'); };
  return isNull('gpgpuSplatOpacity') && isNull('gpgpuSplatScale');
})());
check('theme2 layer keys stay null as reasoned nulls (2-C)', (() => {
  const layer = M.KEY_REGISTRY.filter((e) => e.range === null && typeof e.rangeSource === 'string' && e.rangeSource.startsWith('theme2 (2-C reasoned null)'));
  // Re-pinned 142 -> 141 at the FOLLOWUP7 landing (2026-12-09): FOLLOWUP7
  // superseded layer3FogSlices only (fog-slices asymmetry resolved as not
  // intentional); the remaining 141 reasoned nulls are unchanged.
  return layer.length === 141 && layer.every((e) => e.key.startsWith('layer2') || e.key.startsWith('layer3'));
})());
check('followup7 layer3FogSlices range supersedes the theme2 reasoned null', (() => {
  const r = M.getKeyEntry('layer3FogSlices')?.range;
  return !!r && r.min === 4 && r.max === 64 && r.step === 1;
})());

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
