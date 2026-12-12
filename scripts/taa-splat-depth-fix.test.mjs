// TAA-SPLAT-DEPTH-FIX — real scene depth supply for the
// splat path's temporal history.
//
// The defect (NP2-TAA diagnostic frame, 2026-12-11): the depth
// texture the TAA stage consumed was uniformly the clear value
// (1.0) and the stored view depth uniformly 10032, because the
// scene depth capture's re-render only records surfaces whose
// materials write depth and every particle draw material is
// depthWrite:false. The fix supplies the splat path's real
// per-pixel depth at the capture: the Gaussian splat draw
// marks its object (lib/sceneDepth.ts
// SCENE_DEPTH_PARTICLE_USERDATA) and
// components/SceneDepthCapture.tsx raises depthWrite on the
// marked materials for its own render only. The points draw
// is deliberately NOT marked — the points path is on the
// unit's do-not-touch list and keeps its current effective
// depth.
//
// What this test pins:
//   - the supply helpers' behaviour (bundle of lib/sceneDepth
//     .ts driven with plain fakes): marked objects' materials
//     are collected (points + splat forms, material arrays,
//     deduplication), unmarked objects are not, a material
//     whose opacity uniform (uOpacity / uOpacityMul) is
//     exactly 0 presents nothing and is skipped, and
//     withSceneDepthParticleWrite raises depthWrite only for
//     the duration of the callback and restores the previous
//     values afterwards — including on throw, and including a
//     material that already had depthWrite:true;
//   - the wiring (source text): the capture wraps its render
//     in withSceneDepthParticleWrite and still publishes
//     through setSceneDepthSource; the render outputs mark
//     the splat mesh and ONLY the splat mesh (the points
//     draw's ref carries no marker);
//   - the untouched side (source text): the acceptance /
//     clamp logic of lib/taa.ts is the stock form (depth
//     tolerance constants, the hm.b comparison, the
//     neighbourhood clamp), the sample-count supply is
//     unchanged (TEMPORAL_HISTORY_MAX_SAMPLES = 24 in
//     lib/temporalHistory.ts), the TAA pass itself
//     (components/taaPass.ts) carries no reference to the
//     depth-supply marker, and the particle draw materials
//     still ship depthWrite:false (the main render is
//     untouched — the raise exists only inside the capture).
//
// GPU-side image behaviour (the accumulation ratio on the
// real-GPU frame) is the definition owner's re-measurement
// after landing; it is not judged here.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.taa-splat-depth-fix-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        SCENE_DEPTH_PARTICLE_USERDATA,
        collectSceneDepthParticleMaterials,
        withSceneDepthParticleWrite,
      } from './lib/sceneDepth.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: BUNDLE,
  logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
const MARK = lib.SCENE_DEPTH_PARTICLE_USERDATA;

// ---- fake scene graph -------------------------------------------------
function makeScene() {
  const pointsMat = { depthWrite: false, uniforms: { uOpacity: { value: 0.9 } } };
  const splatMat = { depthWrite: false, uniforms: { uOpacityMul: { value: 0.55 } } };
  const hiddenMat = { depthWrite: false, uniforms: { uOpacity: { value: 0 } } };
  const terrainMat = { depthWrite: true };
  const nodes = {
    points: { userData: { [MARK]: true, kaloShadowCasterPoints: true }, material: pointsMat },
    splat: { userData: { [MARK]: true }, material: splatMat },
    splatSecondMesh: { userData: { [MARK]: true }, material: splatMat },
    hiddenPoints: { userData: { [MARK]: true }, material: hiddenMat },
    terrain: { userData: {}, material: terrainMat },
    unmarkedPoints: { userData: {}, material: { depthWrite: false, uniforms: { uOpacity: { value: 1 } } } },
  };
  const all = Object.values(nodes);
  const root = { userData: {}, traverse: (cb) => { cb(root); for (const n of all) cb(n); } };
  return { root, nodes, pointsMat, splatMat, hiddenMat, terrainMat };
}

{
  const { root, pointsMat, splatMat } = makeScene();
  const mats = lib.collectSceneDepthParticleMaterials(root);
  check('collect: a marked material with uOpacity is supplied', mats.includes(pointsMat));
  check('collect: a marked material with uOpacityMul is supplied', mats.includes(splatMat));
  check('collect: a material shared by two marked objects is collected once',
    mats.filter((m) => m === splatMat).length === 1, `count=${mats.filter((m) => m === splatMat).length}`);
  check('collect: exactly the two presenting materials are supplied', mats.length === 2, `length=${mats.length}`);
}
{
  const { root, hiddenMat, terrainMat } = makeScene();
  const mats = lib.collectSceneDepthParticleMaterials(root);
  check('collect: opacity-0 material presents nothing and is skipped', !mats.includes(hiddenMat));
  check('collect: unmarked opaque material is not supplied', !mats.includes(terrainMat));
}
{
  // Material-array form (multi-material object) is collected whole.
  const a = { depthWrite: false };
  const b = { depthWrite: false };
  const node = { userData: { [MARK]: true }, material: [a, b] };
  const root = { userData: {}, traverse: (cb) => { cb(root); cb(node); } };
  const mats = lib.collectSceneDepthParticleMaterials(root);
  check('collect: material arrays are supplied whole', mats.includes(a) && mats.includes(b) && mats.length === 2);
}
{
  const { root, pointsMat, splatMat, terrainMat } = makeScene();
  let inside = null;
  const ret = lib.withSceneDepthParticleWrite(root, () => {
    inside = { points: pointsMat.depthWrite, splat: splatMat.depthWrite, terrain: terrainMat.depthWrite };
    return 42;
  });
  check('withWrite: returns the callback result', ret === 42);
  check('withWrite: marked materials write depth during the callback',
    inside && inside.points === true && inside.splat === true, JSON.stringify(inside));
  check('withWrite: unmarked materials are untouched during the callback',
    inside && inside.terrain === true, JSON.stringify(inside));
  check('withWrite: previous depthWrite values are restored afterwards',
    pointsMat.depthWrite === false && splatMat.depthWrite === false);
}
{
  const { root, pointsMat } = makeScene();
  let threw = false;
  try {
    lib.withSceneDepthParticleWrite(root, () => { throw new Error('render boom'); });
  } catch (e) {
    threw = true;
  }
  check('withWrite: a throwing render propagates', threw);
  check('withWrite: depthWrite is restored even on throw', pointsMat.depthWrite === false);
}
{
  // A marked material that already writes depth keeps true after.
  const mat = { depthWrite: true };
  const node = { userData: { [MARK]: true }, material: mat };
  const root = { userData: {}, traverse: (cb) => { cb(root); cb(node); } };
  lib.withSceneDepthParticleWrite(root, () => {});
  check('withWrite: an already-writing material stays true', mat.depthWrite === true);
}

// ---- wiring pins (source text) ----------------------------------------
const capture = read('components/SceneDepthCapture.tsx');
check('wiring: the capture imports the supply wrapper',
  capture.includes("withSceneDepthParticleWrite") && capture.includes("from '../lib/sceneDepth'"));
check('wiring: the capture render is wrapped in the supply wrapper',
  capture.includes('withSceneDepthParticleWrite(scene, () => {'));
check('wiring: the capture still publishes through setSceneDepthSource',
  capture.includes('setSceneDepthSource({'));

const outputs = read('components/gpgpuRenderOutputs.tsx');
check('wiring: render outputs import the marker',
  outputs.includes("SCENE_DEPTH_PARTICLE_USERDATA") && outputs.includes("from '../lib/sceneDepth'"));
check('wiring: exactly one object is marked (the splat mesh)',
  (outputs.match(/SCENE_DEPTH_PARTICLE_USERDATA\] = true/g) || []).length === 1,
  `marks=${(outputs.match(/SCENE_DEPTH_PARTICLE_USERDATA\] = true/g) || []).length}`);
check('wiring: the points draw is NOT marked (points path untouched)',
  !outputs.includes('SHADOW_CASTER_POINTS_USERDATA] = true;\n            if (obj) obj.userData[SCENE_DEPTH_PARTICLE_USERDATA]'));

// ---- untouched side (source text) --------------------------------------
const taa = read('lib/taa.ts');
check('untouched: depth rejection tolerance constants are the stock values',
  taa.includes('export const TAA_DEPTH_REJECT_REL = 0.05') && taa.includes('export const TAA_DEPTH_REJECT_ABS = 0.01'));
check('untouched: acceptance still compares expected vs stored view depth',
  taa.includes('abs(expectedPrevDepth - hm.b) <= tolerance'));
check('untouched: the neighbourhood clamp is the stock form',
  taa.includes('vec3 clamped = clamp(histColor, nMin, nMax);'));
check('untouched: the blend weight still comes from the sample count',
  taa.includes('float alpha = 1.0 / newCount;'));

const base = read('lib/temporalHistory.ts');
check('untouched: sample-count supply cap is unchanged (24)',
  base.includes('TEMPORAL_HISTORY_MAX_SAMPLES = 24'));

const pass = read('components/taaPass.ts');
check('untouched: the TAA pass carries no depth-supply marker reference',
  !pass.includes('SCENE_DEPTH_PARTICLE'));

const drawAssets = read('components/useGpgpuDrawAssets.ts');
check('untouched: particle draw materials still ship depthWrite:false (main render unchanged)',
  drawAssets.includes('transparent: true, depthWrite: false, blending: THREE.NormalBlending'));

try { unlinkSync(BUNDLE); } catch (e) { /* bundle cleanup is best-effort */ }
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
