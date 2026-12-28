// Layer 1 WP11 phase C — consumer wiring: shared-definition
// persistence, the script-bake panel, and the D1/D2 panel
// wiring. Pins:
//
// (a) registration: the new key glslSharedSnippets (plain
//     name, string, default '') and the six replacement keys
//     (three bool/string pairs) live in DEFAULT_CONFIG;
//     normalizeConfig passes authored strings through
//     verbatim; the fingerprint record carries all seven at
//     1,710 total. (Total re-pinned 2026-11-29 at the 第45期
//     統合 fixed value: 1,738. 液体統合で 1,747 へ再ピン.)
// (b) sentinel invariants on the config bridge (WP9 phase C
//     discipline, decided (c) by 杉): '' / non-string = no
//     authorship (fallback); '[]' = a valid authored empty
//     set; a valid authored set wins over the fallback;
//     broken or structurally invalid values degrade to the
//     empty set and never throw; serialize -> resolve round
//     trips are stable.
// (c) byte identity for unused configurations: every
//     injection point's resolve wrapper returns the input
//     string unchanged for directive-free code (with an
//     empty definition set AND with an unreferenced valid
//     set); custom-post stage resolution returns the parsed
//     stage codes byte-identical; stage serialisation round
//     trips legacy and multi-stage documents exactly; the
//     post stage gate does not raise the custom stage for a
//     default config.
// (d) resolution behaviour: a shared definition expands
//     through a point wrapper; an undefined reference fails;
//     a definition violating the point's own contract fails;
//     a sampling post stage may use a definition that samples
//     while a legacy stage may not.
// (e) consumer wiring (source pins): the five consumers call
//     the point resolve wrappers with the config definition
//     set; the post chain routes replacement and stages.
// (f) panel wiring (source pins): the shared-definitions
//     block writes the key and is mounted next to the
//     injection panels; the script-bake block edits the six
//     gpgpuScript* keys and shows the share contract + output
//     hash; the three injection panels write their
//     replacement keys; the post panel reorders stages
//     through serializeCustomPostStages.
//
// Run: node scripts/layer1-wp11-wiring.test.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = await build({ entryPoints: [join(ROOT, rel)], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
};

let checks = 0;
let failures = 0;
const check = (label, ok, detail = '') => {
  checks += 1;
  if (!ok) { failures += 1; console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
};
const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const SHARED = await load('lib/glslSharedSnippets.ts');
const FORCE = await load('lib/gpgpuCustomForce.ts');
const GEOM = await load('lib/geomCustomGlsl.ts');
const PVERT = await load('lib/particlePointsVertexGlsl.ts');
const PFRAG = await load('lib/particlePointsFragmentGlsl.ts');
const FOG = await load('lib/volumeFogGlsl.ts');
const POST = await load('lib/customPostGlsl.ts');
const DEFAULTS = await load('lib/appStateConfigDefaults.ts');
const NORM = await load('lib/appStateConfigNormalization.ts');
const STACK = await load('lib/postFxStack.ts');

const DEFAULT_CONFIG = DEFAULTS.DEFAULT_CONFIG;

// ---- (a) registration ---------------------------------------------------

check('a DEFAULT_CONFIG.glslSharedSnippets defaults to the empty string',
  DEFAULT_CONFIG.glslSharedSnippets === '');
check('a replacement defaults are off/empty for all three points',
  DEFAULT_CONFIG.postCustomGlslReplacementEnabled === false && DEFAULT_CONFIG.postCustomGlslReplacementCode === ''
  && DEFAULT_CONFIG.particlePointsFragmentGlslReplacementEnabled === false && DEFAULT_CONFIG.particlePointsFragmentGlslReplacementCode === ''
  && DEFAULT_CONFIG.volumeFogGlslReplacementEnabled === false && DEFAULT_CONFIG.volumeFogGlslReplacementCode === '');
check('a normalizeConfig({}) keeps glslSharedSnippets empty',
  NORM.normalizeConfig({}).glslSharedSnippets === '');
check('a normalizeConfig passes authored strings through verbatim',
  NORM.normalizeConfig({ glslSharedSnippets: '[]' }).glslSharedSnippets === '[]'
  && NORM.normalizeConfig({ glslSharedSnippets: '[{"name":"a","code":"x"}]' }).glslSharedSnippets === '[{"name":"a","code":"x"}]'
  && NORM.normalizeConfig({ postCustomGlslReplacementCode: 'void main() {}' }).postCustomGlslReplacementCode === 'void main() {}');
{
  const record = JSON.parse(readFileSync(join(ROOT, 'scripts/validate-keys.fingerprint.json'), 'utf8'));
  const seven = ['glslSharedSnippets', 'postCustomGlslReplacementEnabled', 'postCustomGlslReplacementCode',
    'particlePointsFragmentGlslReplacementEnabled', 'particlePointsFragmentGlslReplacementCode',
    'volumeFogGlslReplacementEnabled', 'volumeFogGlslReplacementCode'];
  // Re-pinned 2026-11-29: 第45期統合の固定値 (keyCount 1,738、液体統合で 1,747 へ再ピン).
  // Pin updated 2026-12-02 (GS-06R integration): the fingerprint
  // record was re-recorded (the GS-06 seven registered);
  // 1,763 -> 1,890 keys, fingerprint d9bf16fa -> e18dbfa8.
  // Pin updated 2026-12-03 (E03-S1b integration): the record was
  // re-recorded (the eight gpgpuStrand keys registered);
  // 1,890 -> 1,898 keys, fingerprint e18dbfa8 -> 83775d44;
  // re-pinned by GS-18-FLOOR (2026-12-03): 1,898 -> 1,899 keys, fingerprint 83775d44 -> a6fb8b10.
  // re-pinned by E03-S2B (2026-12-04): 1,899 -> 1,902 keys, fingerprint a6fb8b10 -> 373352aa.
  // re-pinned by E03-S2C (2026-12-04): 1,902 -> 1,907 keys, fingerprint 373352aa -> 79c491ef.
  // re-pinned by GS-03-A5 (2026-12-04): 1,907 -> 1,908 keys, fingerprint 79c491ef -> 38073cdd.
  // re-pinned by RULE-BIND (2026-12-04): 1,908 -> 1,909 keys, fingerprint 38073cdd -> 6440933c.
  // re-pinned by SCANLINE-TOGGLE (2026-12-05): 1,909 -> 1,910 keys, fingerprint 6440933c -> 052e3a66.
  // re-pinned by SURFACE-FORCE (2026-12-05): 1,910 -> 1,914 keys, fingerprint 052e3a66 -> e2bfc54e.
  // re-pinned by GS-13-3CD (2026-12-05): 1,914 -> 1,916 keys, fingerprint e2bfc54e -> ea4ecb50.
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
// re-pinned by PBR-W2-24 (2026-12-07): 1,965 -> 1,967 keys, fingerprint ce602416 -> 119996bf.
// re-pinned by PBR-W2-BUNDLE-B (2026-12-07): 1,967 -> 1,971 keys, fingerprint 119996bf -> a248113b.
// re-pinned by DATAMOSH-CORE (2026-12-07): 1,971 -> 1,974 keys, fingerprint a248113b -> 246b101f.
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
  check('a fingerprint record carries the seven phase-C keys at 1,898 total',
    seven.every((k) => record.keys.includes(k)) && record.keyCount === 2074 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 2,011 -> 2,014 keys // re-pinned by PBR-FOGGRID-G: 2,014 -> 2,015 keys // re-pinned by PBR-MANYLIGHTS-E (#228): 2,015 -> 2,016 keys // re-pinned by PBR-MESH-K (#229): 2,016 -> 2,017 keys // re-pinned by PBR-CAUSTICS-I (#231): 2,017 -> 2,018 keys // re-pinned by PBR-PCGA (#204 landing, 2026-12-15): 2,018 -> 2,019 keys // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
      && record.keyCount === record.keys.length,
    `keyCount=${record.keyCount}`);
}

// ---- (b) sentinel invariants ---------------------------------------------

const FALLBACK = [{ name: 'fb', code: 'color = vec3(0.0);' }];
check('b empty string = no authorship (fallback used)',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs('', FALLBACK), FALLBACK));
check('b non-string = no authorship (fallback used)',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs(undefined, FALLBACK), FALLBACK)
  && deepEqual(SHARED.resolveGlslSharedSnippetDefs(42, FALLBACK), FALLBACK)
  && deepEqual(SHARED.resolveGlslSharedSnippetDefs(null, FALLBACK), FALLBACK));
check('b authored empty set [] is valid authorship (fallback NOT used)',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs('[]', FALLBACK), []));
check('b a valid authored set wins over the fallback',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs('[{"name":"a","code":"x = 1.0;"}]', FALLBACK),
    [{ name: 'a', code: 'x = 1.0;' }]));
check('b broken JSON degrades to the empty set without throwing',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs('{broken', FALLBACK), []));
check('b a malformed entry degrades to the empty set without throwing',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs('[{"name":"a"}]', FALLBACK), []));
check('b duplicate names degrade to the empty set without throwing',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs(
    '[{"name":"a","code":"x"},{"name":"a","code":"y"}]', FALLBACK), []));
check('b a reference cycle degrades to the empty set without throwing',
  deepEqual(SHARED.resolveGlslSharedSnippetDefs(
    '[{"name":"a","code":"// @use b"},{"name":"b","code":"// @use a"}]', FALLBACK), []));
check('b config-value parse mirrors the sentinel on the raw string',
  SHARED.parseGlslSharedSnippetDefsConfigValue('') === null
  && SHARED.parseGlslSharedSnippetDefsConfigValue(undefined) === null
  && deepEqual(SHARED.parseGlslSharedSnippetDefsConfigValue('[]'), []));
{
  const defs = [
    { name: 'lift', code: 'vel.y += 3.0 * uDelta;' },
    { name: 'soft', code: 'vel *= 0.5;' },
  ];
  const serialized = SHARED.serializeGlslSharedSnippetDefsForConfig(defs);
  check('b serialize -> resolve round trip is stable',
    deepEqual(SHARED.resolveGlslSharedSnippetDefs(serialized, FALLBACK), defs)
    && SHARED.serializeGlslSharedSnippetDefsForConfig(SHARED.resolveGlslSharedSnippetDefs(serialized)) === serialized);
  check('b the empty set serialises to the authored-empty form []',
    SHARED.serializeGlslSharedSnippetDefsForConfig([]) === '[]');
}

// ---- (c) byte identity for unused configurations --------------------------

const IDENTITY_CASES = [
  ['custom force', FORCE.resolveCustomForceSnippet, 'vel.x += sin(uTime) * 0.1;'],
  ['geom vertex', GEOM.resolveGeomCustomVertexSnippet, 'disp = vec3(0.0, sin(pos.y * 3.0 + uTime) * 0.05, 0.0);'],
  ['geom fragment', GEOM.resolveGeomCustomFragmentSnippet, 'color *= 0.8 + 0.2 * vLocalY;'],
  ['particle vertex', PVERT.resolveParticlePointsVertexSnippet, 'scale *= 1.0 + 0.25 * sin(uTime + life * 6.2831);'],
  ['particle fragment', PFRAG.resolveParticlePointsFragmentSnippet, 'color = vec4(vec3(1.0) - color.rgb, color.a);'],
  ['volume fog', FOG.resolveVolumeFogSnippet, 'alpha *= 0.5 + 0.5 * sin(vSlice * 0.05 + uTime);'],
];
for (const [label, resolve, code] of IDENTITY_CASES) {
  const empty = resolve(code, []);
  check(`c ${label}: directive-free code is byte-identical with an empty definition set`,
    empty.ok && empty.code === code, empty.ok ? '' : empty.error);
  const unreferenced = resolve(code, FALLBACK);
  check(`c ${label}: directive-free code is byte-identical with an unreferenced definition set`,
    unreferenced.ok && unreferenced.code === code, unreferenced.ok ? '' : unreferenced.error);
}
{
  const LEGACY_DOC = 'color = vec3(1.0) - color;';
  const parsed = POST.parseCustomPostStages(LEGACY_DOC);
  const resolved = POST.resolveCustomPostGlslStages(LEGACY_DOC, []);
  check('c custom post: stage resolution returns legacy stage codes byte-identical',
    parsed.ok && resolved.ok && deepEqual(resolved.stages, parsed.stages),
    resolved.ok ? '' : resolved.error);
  check('c custom post: serialise(parse(legacy document)) is the document itself',
    parsed.ok && POST.serializeCustomPostStages(parsed.stages) === LEGACY_DOC);
  const MULTI = '// @stage first\ncolor = vec3(1.0) - color;\n// @stage second\n// @sample-input\ncolor += texture2D(tDiffuse, vUv + vec2(0.01)).rgb;';
  const parsedMulti = POST.parseCustomPostStages(MULTI);
  check('c custom post: a multi-stage document round trips exactly',
    parsedMulti.ok && POST.serializeCustomPostStages(parsedMulti.stages) === MULTI,
    parsedMulti.ok ? POST.serializeCustomPostStages(parsedMulti.stages) : parsedMulti.error);
  const UNNAMED = 'color *= 0.9;\n// @stage\ncolor += vec3(0.1);';
  const parsedUnnamed = POST.parseCustomPostStages(UNNAMED);
  check('c custom post: an unnamed multi-stage document round trips exactly',
    parsedUnnamed.ok && POST.serializeCustomPostStages(parsedUnnamed.stages) === UNNAMED,
    parsedUnnamed.ok ? POST.serializeCustomPostStages(parsedUnnamed.stages) : parsedUnnamed.error);
}
check('c post stage gate: a default config raises no custom stage',
  !STACK.getOrderedActivePostFxStageIds(DEFAULT_CONFIG).includes('custom-glsl-post'));
check('c post stage gate: the snippet form raises the stage when valid',
  STACK.getOrderedActivePostFxStageIds({ ...DEFAULT_CONFIG, postCustomGlslEnabled: true, postCustomGlslCode: 'color = vec3(1.0) - color;' }).includes('custom-glsl-post'));
check('c post stage gate: the replacement form raises the stage when valid',
  STACK.getOrderedActivePostFxStageIds({
    ...DEFAULT_CONFIG,
    postCustomGlslEnabled: true,
    postCustomGlslReplacementEnabled: true,
    postCustomGlslReplacementCode: 'void main() { gl_FragColor = vec4(vec3(0.5), 1.0); }',
  }).includes('custom-glsl-post'));
check('c post stage gate: an invalid replacement alone raises no stage',
  !STACK.getOrderedActivePostFxStageIds({
    ...DEFAULT_CONFIG,
    postCustomGlslEnabled: true,
    postCustomGlslReplacementEnabled: true,
    postCustomGlslReplacementCode: 'color = vec3(1.0);',
  }).includes('custom-glsl-post'));

// ---- (d) resolution behaviour ----------------------------------------------

{
  const defs = [{ name: 'lift', code: 'vel.y += 3.0 * uDelta;' }];
  const resolved = FORCE.resolveCustomForceSnippet('// @use lift\nvel.x += 1.0;', defs);
  check('d a shared definition expands through the custom-force wrapper',
    resolved.ok && resolved.code === 'vel.y += 3.0 * uDelta;\nvel.x += 1.0;',
    resolved.ok ? resolved.code : resolved.error);
  const missing = FORCE.resolveCustomForceSnippet('// @use nope', defs);
  check('d an undefined reference fails resolution', !missing.ok);
  const violating = PFRAG.resolveParticlePointsFragmentSnippet('// @use bad',
    [{ name: 'bad', code: 'uniform float uBad;' }]);
  check('d a definition violating the point contract fails resolution', !violating.ok);
  const peekDefs = [{ name: 'peek', code: 'color += texture2D(tDiffuse, vUv).rgb;' }];
  const legacyStage = POST.resolveCustomPostGlslStages('// @use peek', peekDefs);
  check('d a sampling definition is refused inside a legacy post stage', !legacyStage.ok);
  const samplingStage = POST.resolveCustomPostGlslStages('// @stage s\n// @sample-input\n// @use peek', peekDefs);
  check('d the same definition resolves inside a sampling post stage',
    samplingStage.ok && samplingStage.stages[0].code.includes('texture2D(tDiffuse, vUv)'),
    samplingStage.ok ? samplingStage.stages[0].code : samplingStage.error);
}

// ---- (e) consumer wiring (source pins) --------------------------------------

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
{
  const simAssets = read('components/useGpgpuSimulationAssets.ts');
  check('e custom force consumer resolves through the shared definitions',
    simAssets.includes('resolveCustomForceSnippet(') && simAssets.includes('config.glslSharedSnippets'));
  const scene = read('components/sceneParticleSystem.tsx');
  check('e particle points consumer resolves both snippets and routes the replacement',
    scene.includes('resolveParticlePointsVertexSnippet(') && scene.includes('resolveParticlePointsFragmentSnippet(')
    && scene.includes('validateParticlePointsFragmentReplacementCode(')
    && scene.includes('setParticlePointsFragmentReplacementStatus'));
  const fogRuntime = read('components/sceneVolumeFogSystemRuntime.ts');
  check('e volume fog consumer resolves the snippet and routes the replacement',
    fogRuntime.includes('resolveVolumeFogSnippet(') && fogRuntime.includes('validateVolumeFogReplacementCode('));
  const meshAssets = read('components/useGpgpuMeshAssets.ts');
  check('e GEOM consumer resolves both snippets',
    meshAssets.includes('resolveGeomCustomVertexSnippet(') && meshAssets.includes('resolveGeomCustomFragmentSnippet('));
  const postFx = read('components/AppScenePostFx.tsx');
  check('e post consumer resolves stages and routes the replacement',
    postFx.includes('resolveCustomPostGlslStages(') && postFx.includes('validatePostGlslReplacementCode(')
    && postFx.includes('setUserStages(') && postFx.includes('setUserFragment('));
  const postPass = read('components/customGlslPostPass.ts');
  check('e the custom post pass exposes stage and fragment setters',
    postPass.includes('setUserStages') && postPass.includes('setUserFragment'));
  const stackSrc = read('lib/postFxStack.ts');
  check('e the stack gate accepts the replacement form',
    stackSrc.includes('validatePostGlslReplacementCode(') && stackSrc.includes('postCustomGlslReplacementEnabled'));
}

// ---- (f) panel wiring (source pins) ------------------------------------------

{
  const sharedPanel = read('components/controlPanelGlobalDisplayGlslSharedSnippets.tsx');
  check('f the shared-definitions panel writes the key through the serialiser',
    sharedPanel.includes('serializeGlslSharedSnippetDefsForConfig(draft)')
    && sharedPanel.includes("updateConfig('glslSharedSnippets', serialized)"));
  const forcesMaps = read('components/controlPanelGlobalDisplayGpgpuForcesMaps.tsx');
  check('f the forces/maps assembly mounts the shared-definitions and script blocks',
    forcesMaps.includes('<GlslSharedSnippetsBlock') && forcesMaps.includes('<ScriptBakeBlock'));
  const postAssembly = read('components/controlPanelGlobalDisplayPostFx.tsx');
  check('f the post assembly mounts the shared-definitions block',
    postAssembly.includes('<GlslSharedSnippetsBlock'));
  const scriptPanel = read('components/controlPanelGlobalDisplayGpgpuScriptBake.tsx');
  // SCRIPT-WINDOW 統合 (2026-12-01): パネルの編集欄は撤去され、
  // 著述は別ウィンドウ (components/ScriptBakeWindow.tsx) へ移設。
  // パネルはホストとして残り、窓からのパッチ (書き込み可能4キー)
  // を updateConfig で適用し、出力ハッシュの要約を示す。契約の
  // 確認表示 (requiresRunConfirmation) は著述ウィンドウ側にある。
  const scriptWindow = read('components/ScriptBakeWindow.tsx');
  check('f the script panel hosts the authoring window, applies its patch to the script keys and shows the hash summary',
    scriptPanel.includes("updateConfig('gpgpuScriptEnabled'")
    && scriptPanel.includes("updateConfig('gpgpuScriptTarget'")
    && scriptPanel.includes("updateConfig('gpgpuScriptSeed'")
    && scriptPanel.includes("updateConfig('gpgpuScriptSource'")
    && scriptPanel.includes('pickScriptBakeWindowPatch')
    && scriptPanel.includes('gpgpuScriptOutputHash')
    && scriptWindow.includes('requiresRunConfirmation')
    && scriptWindow.includes('gpgpuScriptOutputHash'));
  const postPanel = read('components/controlPanelGlobalDisplayPostFxCustom.tsx');
  check('f the post panel writes the replacement keys and reorders stages',
    postPanel.includes("updateConfig('postCustomGlslReplacementEnabled'")
    && postPanel.includes("updateConfig('postCustomGlslReplacementCode'")
    && postPanel.includes('serializeCustomPostStages'));
  const fragPanel = read('components/controlPanelGlobalDisplayParticleFragmentCustom.tsx');
  check('f the particle fragment panel writes its replacement keys',
    fragPanel.includes("updateConfig('particlePointsFragmentGlslReplacementEnabled'")
    && fragPanel.includes("updateConfig('particlePointsFragmentGlslReplacementCode'"));
  const fogPanel = read('components/controlPanelGlobalDisplayVolumeFogCustom.tsx');
  check('f the volume fog panel writes its replacement keys',
    fogPanel.includes("updateConfig('volumeFogGlslReplacementEnabled'")
    && fogPanel.includes("updateConfig('volumeFogGlslReplacementCode'"));
}

console.log(`layer1-wp11-wiring: ${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error(`${failures} FAILURES`); process.exit(1); }
console.log('ALL PASS');
