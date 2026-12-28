// FIX-AI-FALLBACK-RANGE (#424) dedicated test — the 28 keys whose AI
// effective range silently fell back to { min: 0, max: 1, step: 0.01 }
// now carry their real (registry) ranges, and no numeric spec anywhere
// in the catalog carries a fabricated fallback range.
//
// Defect (definition classification, 2026-12-16; evidence:
// strata-toolkit/07-drift-guard/ext/AI_FALLBACK_28_EVIDENCE.md): the 28
// keys below sit in NUMS but had no RANGE_OVERRIDES entry and no
// PARAMETER_CATALOG entry, so AI_PARAM_SPECS derived
// { min: 0, max: 1, step: 0.01 } for them while the key registry (from
// the panel definitions) carries their real ranges. validateAiPatch
// clamps into the spec range, so an AI patch touching one of these keys
// overwrote legitimate values (group A: defaults outside [0,1]), could
// not reach the real upper range (group B), or let values beyond the
// panel maximum through (group C: the two Vellum keys). The embed API
// (setParam, a public contract) validates through the same catalog.
//
// Fixed shape pinned here:
//   (1) each of the 28 keys resolves exactly the registry range;
//   (2) every numeric spec's range equals the range resolved from the
//       declared sources (RANGE_OVERRIDES ?? PARAMETER_CATALOG ??
//       key registry) — a {0,1,0.01} spec survives only where a source
//       itself declares {0,1,0.01};
//   (3) numeric keys no source covers are published WITHOUT a range,
//       are listed in AI_UNSOURCED_RANGE_KEYS, and validateAiPatch
//       rejects numeric patches for them (範囲未定義) instead of
//       silently clamping them into an invented range;
//   (4) behaviour: legitimate values survive the AI path untouched,
//       the real ranges are reachable, group C is capped at the real
//       maximum, and the embed setParam path behaves the same.
//
// Run: node scripts/fix-ai-fallback-range.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-ai-fallback-range-bundle-${process.pid}.mjs`);

let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { AI_PARAM_SPECS, AI_SPEC_BY_KEY, AI_UNSOURCED_RANGE_KEYS, validateAiPatch, buildAiContext } from './lib/aiControlCatalog.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
      export { handleEmbedControlMessage } from './lib/embedControl.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const eqRange = (a, b) => !!a && !!b && a.min === b.min && a.max === b.max && a.step === b.step;
const FALLBACK = { min: 0, max: 1, step: 0.01 };

// ---- (1) the 28 keys resolve their real (registry) ranges ----
// Expected values are the registry ranges recorded in the evidence doc.
const EXPECTED_28 = {
  gpgpuAttractor2Scale: { min: 0.5, max: 50, step: 0.5 },
  gpgpuAttractor3Scale: { min: 0.5, max: 50, step: 0.5 },
  gpgpuAttractor4Scale: { min: 0.5, max: 50, step: 0.5 },
  gpgpuCrowdLaneWidth: { min: 0, max: 100, step: 1 },
  gpgpuCrowdOrcaRadius: { min: 0, max: 50, step: 0.1 },
  gpgpuCrowdOrcaTimeHorizon: { min: 0.1, max: 10, step: 0.1 },
  gpgpuDrag: { min: 0, max: 5, step: 0.05 },
  gpgpuEmitPathSpeed: { min: 0, max: 50, step: 0.5 },
  gpgpuEmitterVelSpeed: { min: 0, max: 50, step: 0.1 },
  gpgpuMorphFiberGuideRadius: { min: 0, max: 3, step: 0.05 },
  gpgpuOrientSlot: { min: -1, max: 3, step: 1 },
  gpgpuParticleLifeAvoid: { min: 0, max: 3, step: 0.05 },
  gpgpuRelDragSlot: { min: -1, max: 3, step: 1 },
  gpgpuRelDragWindSpeed: { min: 0, max: 200, step: 1 },
  gpgpuSecondaryAgeMin: { min: 0, max: 60, step: 0.5 },
  gpgpuSecondaryLife: { min: 0.1, max: 60, step: 0.1 },
  gpgpuSecondarySpeedMin: { min: 0, max: 50, step: 0.5 },
  gpgpuSecondarySpread: { min: 0, max: 2, step: 0.05 },
  gpgpuSheeterRange: { min: 5, max: 200, step: 5 },
  gpgpuSheeterStrength: { min: 0, max: 5, step: 0.05 },
  gpgpuSpinSlot: { min: -1, max: 3, step: 1 },
  gpgpuSteerSeekPathLookAhead: { min: 0, max: 200, step: 1 },
  gpgpuSteerSeekPathSlot: { min: -1, max: 3, step: 1 },
  gpgpuSteerSeekSlowingRadius: { min: 0, max: 200, step: 1 },
  gpgpuTargetSpeedSlot: { min: -1, max: 3, step: 1 },
  gpgpuVellumSelfThickness: { min: 0, max: 0.5, step: 0.01 },
  gpgpuVellumTetCompliance: { min: 0, max: 0.01, step: 0.0001 },
  gpgpuVellumTetRelaxSeconds: { min: 0, max: 10, step: 0.05 },
};
const registryByKey = new Map(M.KEY_REGISTRY.map((e) => [e.key, e]));
for (const [key, expected] of Object.entries(EXPECTED_28)) {
  const spec = M.AI_SPEC_BY_KEY.get(key);
  check(`(1) ${key} spec range is the real range`,
    spec?.kind === 'number' && eqRange(spec, expected),
    `spec=${JSON.stringify(spec && { min: spec.min, max: spec.max, step: spec.step })} expected=${JSON.stringify(expected)}`);
  const reg = registryByKey.get(key)?.range;
  check(`(1) ${key} spec range equals the registry range`,
    eqRange(spec, reg), `registry=${JSON.stringify(reg)}`);
}

// ---- (2) no fabricated fallback anywhere ----
const catalogRange = new Map(M.PARAMETER_CATALOG.map((e) => [e.key, { min: e.min, max: e.max, step: e.step }]));
const registryRange = new Map();
for (const e of M.KEY_REGISTRY) {
  const r = e.range;
  if (r && typeof r.min === 'number' && typeof r.max === 'number' && typeof r.step === 'number') {
    registryRange.set(e.key, { min: r.min, max: r.max, step: r.step });
  }
}
const unsourced = M.AI_UNSOURCED_RANGE_KEYS ?? [];
let fabricated = [];
let unsourcedMismatch = [];
for (const s of M.AI_PARAM_SPECS) {
  if (s.kind !== 'number') continue;
  if (s.min === undefined && s.max === undefined && s.step === undefined) {
    if (!unsourced.includes(s.key)) unsourcedMismatch.push(s.key);
    continue;
  }
  const sourced = catalogRange.get(s.key) ?? registryRange.get(s.key);
  // RANGE_OVERRIDES cannot be recomputed here (not exported); a spec
  // whose range matches neither catalog nor registry must be an
  // override — but a {0,1,0.01} spec can never be one of the declared
  // sources for a key whose registry range differs, which is the
  // defect shape this test exists to exclude.
  if (eqRange(s, FALLBACK) && sourced && !eqRange(sourced, FALLBACK)) fabricated.push(s.key);
  if (eqRange(s, FALLBACK) && !sourced && !unsourced.includes(s.key)) fabricated.push(`${s.key} (no source)`);
}
check('(2) no numeric spec carries a fabricated {0,1,0.01} fallback',
  fabricated.length === 0, fabricated.slice(0, 5).join(', '));
check('(2) every range-less numeric spec is listed as unsourced',
  unsourcedMismatch.length === 0, unsourcedMismatch.slice(0, 5).join(', '));

// ---- (3) the unsourced set is exactly the measured residual ----
const EXPECTED_UNSOURCED = [
  'gpgpuAttrDefinitions', 'gpgpuAttrMappings', 'gpgpuCrowdPopulate', 'gpgpuCrowdStates',
  'gpgpuCurveAssets', 'gpgpuEmitters', 'gpgpuGroupRelations', 'gpgpuLifecycle',
  'gpgpuLight2Radius', 'gpgpuLight3Radius', 'gpgpuLight4Radius', 'gpgpuMaskBoolOperandHeight',
  'gpgpuMaskBoolOperandWidth', 'gpgpuMaskMapHeight', 'gpgpuMaskMapWidth', 'gpgpuMaterialLayers',
  'gpgpuModuleStack', 'gpgpuMorphFiberGroomMap', 'gpgpuNamedLists', 'gpgpuNeuralMaterials',
  'gpgpuNoiseMapKind', 'gpgpuOceanGridSize', 'gpgpuOpacityMapSource', 'gpgpuParamCurves',
  'gpgpuPathFollowSpeeds', 'gpgpuPbrLights', 'gpgpuPipelineGraphDefinitions', 'gpgpuPipelineGroupAssets',
  'gpgpuPyroSources', 'gpgpuRuleSets', 'gpgpuSecondaryEmission', 'gpgpuSteerSeekPathSvgScale',
  'gpgpuTerrainPaintColor', 'layer2TextMapColumnLength',
]; // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 34 -> 35 keys (gpgpuPyroShapes absorbed into the AI catalog as a range-less string spec, same form as gpgpuPyroSources) // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 35 -> 36 keys (gpgpuShapeCollisionData absorbed into the AI catalog as a range-less string spec, same form as gpgpuPyroShapes) // re-pinned by (4b) fix (2026-12-23): 36 -> 34 keys (commander re-disposition 2026-12-23, 案A: gpgpuPyroShapes and gpgpuShapeCollisionData were re-typed to the new 'string' kind; as string specs they carry no numeric range at all, so they leave this residual set, which records range-less NUMBER specs only; the catalog total is unchanged at 1,392)
check('(3) AI_UNSOURCED_RANGE_KEYS is exactly the measured residual set (34)',
  JSON.stringify([...unsourced].sort()) === JSON.stringify(EXPECTED_UNSOURCED),
  `got ${unsourced.length}: ${[...unsourced].sort().slice(0, 5).join(', ')}`);
check('(3) catalog size is unchanged (no spec dropped)',
  M.AI_PARAM_SPECS.length === 1397, `length=${M.AI_PARAM_SPECS.length}`); // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 1,357 -> 1,358 specs (AI catalog absorption of gpgpuWindMassSlot) // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 1,358 -> 1,362 specs (AI catalog absorption of the 4 sprite shade keys) // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 1,362 -> 1,386 specs (AI catalog absorption of the 4 depth collision keys) // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 1,366 -> 1,386 specs (AI catalog absorption of the 4 group force keys) // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 1,370 -> 1,386 specs (AI catalog absorption of gpgpuPyroSpeciesEnabled + gpgpuPyroShapes) // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 1,372 -> 1,386 specs (AI catalog absorption of the 3 SDF stick keys) // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 1,375 -> 1,386 specs (AI catalog absorption of the 11 whitewater separation keys) // re-pinned by U3-1 (landing, 2026-12-22): 1,386 -> 1,387 specs (AI catalog absorption of gpgpuRigidFreeReaction) // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 1,387 -> 1,392 specs (AI catalog absorption of the 5 shape collision keys) // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 1,392 -> 1,393 specs (AI catalog absorption of gpgpuNBodyTreeMode) // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 1,393 -> 1,394 specs (AI catalog absorption of gpgpuFlip3dExtendedResolutionEnabled) // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 1,394 -> 1,397 specs (AI catalog absorption of the 3 ocean modifier keys)
{
  const v = M.validateAiPatch({ gpgpuLight2Radius: 5 }, { gpgpuLight2Radius: 0 });
  check('(3) validateAiPatch rejects a numeric patch for an unsourced key',
    v.applied.length === 0 && v.rejected.some((r) => r.startsWith('gpgpuLight2Radius:')),
    JSON.stringify(v));
}

// ---- (4) behaviour through validateAiPatch ----
// Group A: re-applying the current (legitimate, out-of-[0,1]) value is a no-op.
{
  const v = M.validateAiPatch({ gpgpuAttractor2Scale: 8 }, { gpgpuAttractor2Scale: 8 });
  check('(4a) A: same-value patch on gpgpuAttractor2Scale=8 is a no-op (not clamped to 1)',
    v.applied.length === 0 && v.rejected.length === 0, JSON.stringify(v));
  const v2 = M.validateAiPatch({ gpgpuAttractor2Scale: 20 }, { gpgpuAttractor2Scale: 8 });
  check('(4a) A: gpgpuAttractor2Scale can be set to 20',
    v2.applied.length === 1 && v2.applied[0].to === 20, JSON.stringify(v2));
  const v3 = M.validateAiPatch({ gpgpuCrowdLaneWidth: 20 }, { gpgpuCrowdLaneWidth: 20 });
  check('(4a) A: same-value patch on gpgpuCrowdLaneWidth=20 is a no-op',
    v3.applied.length === 0 && v3.rejected.length === 0, JSON.stringify(v3));
}
// Slots: -1 (off) and slot 3 are reachable again.
{
  const off = M.validateAiPatch({ gpgpuOrientSlot: -1 }, { gpgpuOrientSlot: 0 });
  check('(4a) slot: gpgpuOrientSlot can be set back to -1 (off)',
    off.applied.length === 1 && off.applied[0].to === -1, JSON.stringify(off));
  const three = M.validateAiPatch({ gpgpuTargetSpeedSlot: 3 }, { gpgpuTargetSpeedSlot: -1 });
  check('(4a) slot: gpgpuTargetSpeedSlot can be set to 3',
    three.applied.length === 1 && three.applied[0].to === 3, JSON.stringify(three));
}
// Group B: the real upper range is reachable.
{
  const v = M.validateAiPatch({ gpgpuCrowdOrcaRadius: 25 }, { gpgpuCrowdOrcaRadius: 0 });
  check('(4b) B: gpgpuCrowdOrcaRadius can be set to 25 (real max 50)',
    v.applied.length === 1 && v.applied[0].to === 25, JSON.stringify(v));
  const v2 = M.validateAiPatch({ gpgpuSecondaryLife: 30 }, { gpgpuSecondaryLife: 1 });
  check('(4b) B: gpgpuSecondaryLife can be set to 30 (real max 60)',
    v2.applied.length === 1 && v2.applied[0].to === 30, JSON.stringify(v2));
}
// Group C: values beyond the panel maximum no longer pass; fine steps survive.
{
  const v = M.validateAiPatch({ gpgpuVellumTetCompliance: 0.5 }, { gpgpuVellumTetCompliance: 0 });
  check('(4c) C: gpgpuVellumTetCompliance 0.5 is clamped to the real max 0.01',
    v.applied.length === 1 && v.applied[0].to === 0.01, JSON.stringify(v));
  const v2 = M.validateAiPatch({ gpgpuVellumTetCompliance: 0.005 }, { gpgpuVellumTetCompliance: 0 });
  check('(4c) C: gpgpuVellumTetCompliance 0.005 survives (real step 0.0001)',
    v2.applied.length === 1 && v2.applied[0].to === 0.005, JSON.stringify(v2));
  const v3 = M.validateAiPatch({ gpgpuVellumSelfThickness: 0.7 }, { gpgpuVellumSelfThickness: 0.05 });
  check('(4c) C: gpgpuVellumSelfThickness 0.7 is clamped to the real max 0.5',
    v3.applied.length === 1 && v3.applied[0].to === 0.5, JSON.stringify(v3));
}
// buildAiContext: real ranges are presented; unsourced keys are labelled.
{
  const ctx = M.buildAiContext({ gpgpuAttractor2Scale: 8, gpgpuLight2Radius: 0 });
  check('(4) buildAiContext presents gpgpuAttractor2Scale as (0.5..50)',
    ctx.includes('gpgpuAttractor2Scale (0.5..50)=8'), ctx.split('\n').find((l) => l.startsWith('gpgpuAttractor2Scale')));
  const line = ctx.split('\n').find((l) => l.startsWith('gpgpuLight2Radius'));
  check('(4) buildAiContext labels gpgpuLight2Radius as range-undefined, not (0..1)',
    !!line && line.includes('範囲未定義') && !line.includes('(0..1)'), line);
}

// ---- (4) behaviour through the embed setParam path (public contract) ----
{
  const calls = [];
  const handlers = {
    config: { gpgpuSheeterRange: 40, gpgpuCrowdLaneWidth: 20 },
    applyValue: (key, to) => calls.push([key, to]),
    applyPresetById: () => false,
  };
  const same = M.handleEmbedControlMessage(
    { ns: 'kalokagathia', v: 1, type: 'setParam', key: 'gpgpuSheeterRange', value: 40 }, handlers);
  check('(4) setParam: re-setting the current gpgpuSheeterRange=40 does not overwrite it',
    same.handled === false && calls.length === 0, JSON.stringify({ same, calls }));
  const wide = M.handleEmbedControlMessage(
    { ns: 'kalokagathia', v: 1, type: 'setParam', key: 'gpgpuSheeterRange', value: 100 }, handlers);
  check('(4) setParam: gpgpuSheeterRange can be set to 100 (real range 5..200)',
    wide.handled === true && calls.length === 1 && calls[0][1] === 100, JSON.stringify({ wide, calls }));
}

console.log(`\n${checks - failures}/${checks} checks, ${failures} FAILURE(S)`);
console.log(failures === 0 ? 'ALL PASS' : 'FAIL');
process.exit(failures === 0 ? 0 : 1);
