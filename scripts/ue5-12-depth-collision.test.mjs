/**
 * UE5 #12 scene depth collider (unit ue5-12-depth-collision):
 * standalone node test.
 *
 * Pins:
 *  1 resolution (lib/gpgpuDepthCollision.ts): the four keys
 *    resolve with their defaults (off / 0.4 / 0.1 / 0.05),
 *    out-of-range and non-finite values clamp / fall back,
 *    and the activity predicate is false at the defaults, so
 *    nothing about this unit is ever required of a stock
 *    config.
 *  2 the CPU twins of the shader law (depthCollisionQuery /
 *    depthCollisionPushOut / depthCollisionReflectVelocity)
 *    against an analytic ground plane: reconstruction lands
 *    on the plane with the plane's normal, a particle behind
 *    the surface is pushed out to surface + margin, a
 *    particle in front is untouched, the velocity response
 *    fires only inside the 0.5 band with the mesh SDF shape,
 *    and far depth / behind-camera particles get no query.
 *  3 the identity rule: the stock position and velocity
 *    fragments keep their pre-unit sha256 pins and contain
 *    no depth-collider text — the depth forms are separate
 *    variant strings spliced in only while the key is on.
 *  4 the variant assembly: with the depthCollision option,
 *    each pass's built fragment declares uDepthTex exactly
 *    once and spends exactly one sampler over stock, the
 *    position push-out lands before the pointer paint
 *    block, the velocity response block lands before the
 *    Mouse Force block, and the variants compose with other
 *    variants without duplicate declarations.
 *  5 the wiring: the AppScene mount condition carries the
 *    enable key, the capture publishes the camera snapshot,
 *    the passes apply the depth uniforms to both materials.
 *  6 key registration: the four keys sit at their defaults
 *    in the product defaults (the derived key set /
 *    fingerprint chain itself is pinned by validate-keys:
 *    2,022 keys / abf5a1de… → 2,026 keys / 6fbb3d14…).
 */
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'ue512-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const samplerCount = (s) => (s.match(/uniform sampler[23]D /g) || []).length;
const occurrences = (s, sub) => s.split(sub).length - 1;
const approx = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const vecApprox = (a, b, eps = 1e-3) => approx(a[0], b[0], eps) && approx(a[1], b[1], eps) && approx(a[2], b[2], eps);

await build({
  stdin: {
    contents: `
      export { resolveDepthCollision, depthCollisionActive, depthSurfacePoint, depthProjectPoint, depthCollisionQuery, depthCollisionPushOut, depthCollisionReflectVelocity, DEPTH_COLLISION_RESPONSE_BAND } from './lib/gpgpuDepthCollision.ts';
      export { SIM_POS_FRAG, buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
      export * as THREE from 'three';
    `,
    resolveDir: ROOT,
    sourcefile: 'ue5-12-depth-collision-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  outfile: BUNDLE,
  format: 'esm',
  platform: 'node',
  logLevel: 'silent',
});
const {
  resolveDepthCollision, depthCollisionActive, depthSurfacePoint, depthProjectPoint,
  depthCollisionQuery, depthCollisionPushOut, depthCollisionReflectVelocity,
  DEPTH_COLLISION_RESPONSE_BAND,
  SIM_POS_FRAG, buildPositionFragment, SIM_VEL_FRAG, buildVelocityFragment,
  APP_STATE_DEFAULT_GPGPU, THREE,
} = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// ---------------------------------------------------------------------------
// 1. Resolution
const defaults = resolveDepthCollision({});
check('resolution: defaults are off / 0.4 / 0.1 / 0.05',
  defaults.enabled === false && defaults.bounce === 0.4 && defaults.friction === 0.1 && defaults.margin === 0.05,
  JSON.stringify(defaults));
check('resolution: activity predicate is false at the defaults', depthCollisionActive({}) === false);
check('resolution: activity predicate follows the enable key', depthCollisionActive({ gpgpuDepthCollisionEnabled: true }) === true);
const clamped = resolveDepthCollision({
  gpgpuDepthCollisionEnabled: true,
  gpgpuDepthCollisionBounce: 2,
  gpgpuDepthCollisionFriction: -1,
  gpgpuDepthCollisionMargin: 3,
});
check('resolution: bounce / friction / margin clamp to [0,1] / [0,1] / [0,0.5]',
  clamped.bounce === 1 && clamped.friction === 0 && clamped.margin === 0.5, JSON.stringify(clamped));
const nonFinite = resolveDepthCollision({
  gpgpuDepthCollisionBounce: Number.NaN,
  gpgpuDepthCollisionFriction: Number.POSITIVE_INFINITY,
  gpgpuDepthCollisionMargin: Number.NaN,
});
check('resolution: non-finite values fall back to the defaults',
  nonFinite.bounce === 0.4 && nonFinite.friction === 0.1 && nonFinite.margin === 0.05, JSON.stringify(nonFinite));

// ---------------------------------------------------------------------------
// 2. CPU law against an analytic ground plane (y = 0, normal +Y)
const camera = new THREE.PerspectiveCamera(50, 1.5, 0.5, 200);
camera.position.set(6, 14, 22);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld(true);
camera.updateProjectionMatrix();
const view = new THREE.Matrix4().copy(camera.matrixWorld).invert();
const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, view);
const invVp = new THREE.Matrix4().copy(vp).invert();
const VP = Array.from(vp.elements);
const INV_VP = Array.from(invVp.elements);
const CAM = [camera.position.x, camera.position.y, camera.position.z];
const TEX_SIZE = [640, 427];

// Analytic depth of the plane y=0: cast the (u, v) ray through
// the inverse VP, intersect with the plane, reproject.
function planeDepth(u, v) {
  const near = depthSurfacePoint([u, v], 0, INV_VP);
  const far = depthSurfacePoint([u, v], 1, INV_VP);
  const d = [far[0] - near[0], far[1] - near[1], far[2] - near[2]];
  if (Math.abs(d[1]) < 1e-9) return 1;
  const t = -near[1] / d[1];
  if (t < 0 || t > 1) return 1;
  const hit = [near[0] + d[0] * t, 0, near[2] + d[2] * t];
  const projected = depthProjectPoint(hit, VP);
  const depth01 = (projected[2] / projected[3]) * 0.5 + 0.5;
  return depth01 >= 1 ? 1 : depth01;
}

const below = depthCollisionQuery([0, -2, 0], planeDepth, TEX_SIZE, VP, INV_VP, CAM);
check('law: a particle below the plane gets a query', below !== null);
check('law: the reconstructed surface lands on the plane', below && approx(below.surface[1], 0, 0.05), below && JSON.stringify(below.surface));
check('law: the reconstructed normal is the plane normal', below && vecApprox(below.normal, [0, 1, 0], 0.05), below && JSON.stringify(below.normal));
check('law: penetration of a particle 2 under the plane is -2', below && approx(below.penetration, -2, 0.05), below && String(below.penetration));
const pushed = below && depthCollisionPushOut([0, -2, 0], below, 0.05);
check('law: push-out lands at surface + margin', pushed && approx(pushed[1], 0.05, 0.05) && approx(pushed[0], 0, 0.05) && approx(pushed[2], 0, 0.05), JSON.stringify(pushed));

const above = depthCollisionQuery([0, 3, 0], planeDepth, TEX_SIZE, VP, INV_VP, CAM);
check('law: a particle above the plane has positive penetration', above !== null && above.penetration > 2.9, above && String(above.penetration));
check('law: push-out leaves a front particle untouched',
  above && vecApprox(depthCollisionPushOut([0, 3, 0], above, 0.05), [0, 3, 0]));

const nearSurface = depthCollisionQuery([0, 0.3, 0], planeDepth, TEX_SIZE, VP, INV_VP, CAM);
const reflected = nearSurface && depthCollisionReflectVelocity([1, -5, 0], nearSurface, 0.4, 0.1);
check('law: response band is 0.5', DEPTH_COLLISION_RESPONSE_BAND === 0.5);
check('law: velocity inside the band reflects with bounce / friction',
  reflected && approx(reflected[0], 0.9) && approx(reflected[1], 2) && approx(reflected[2], 0), JSON.stringify(reflected));
check('law: velocity outside the band is untouched',
  above && vecApprox(depthCollisionReflectVelocity([1, -5, 0], above, 0.4, 0.1), [1, -5, 0]));
check('law: velocity moving away inside the band is untouched',
  nearSurface && vecApprox(depthCollisionReflectVelocity([0, 5, 0], nearSurface, 0.4, 0.1), [0, 5, 0]));
check('law: far depth everywhere gives no query',
  depthCollisionQuery([0, -2, 0], () => 1, TEX_SIZE, VP, INV_VP, CAM) === null);
const behindPoint = [CAM[0] * 2, CAM[1] * 2, CAM[2] * 2];
check('law: a point behind the camera gives no query',
  depthCollisionQuery(behindPoint, planeDepth, TEX_SIZE, VP, INV_VP, CAM) === null);

// ---------------------------------------------------------------------------
// 3. Identity of the stock strings
check('stock position fragment keeps its pre-unit pin',
  sha256(SIM_POS_FRAG) === 'b6ec6f46c56129d4d7aa0dec66fc2c98bfe41fa2c83041ae80fe9f7e859860b4', sha256(SIM_POS_FRAG));
check('stock velocity fragment keeps its pre-unit pin',
  sha256(SIM_VEL_FRAG) === '153807f9e817d9b85b0ce90bb18feb3f37d6c960a5f9f94a4263ce4d55511df8', sha256(SIM_VEL_FRAG));
check('default position build is the stock fragment', buildPositionFragment() === SIM_POS_FRAG);
check('default velocity build is the stock fragment', buildVelocityFragment('') === SIM_VEL_FRAG);
check('stock fragments contain no depth-collider text',
  !SIM_POS_FRAG.includes('uDepthTex') && !SIM_VEL_FRAG.includes('uDepthTex'));

// ---------------------------------------------------------------------------
// 4. Variant assembly
const posVariant = buildPositionFragment({ depthCollision: true });
check('position variant differs from stock', posVariant !== SIM_POS_FRAG);
check('position variant declares uDepthTex exactly once', occurrences(posVariant, 'uniform sampler2D uDepthTex') === 1);
check('position variant spends exactly one sampler over stock',
  samplerCount(posVariant) === samplerCount(SIM_POS_FRAG) + 1, `${samplerCount(posVariant)} vs ${samplerCount(SIM_POS_FRAG)}`);
check('position variant carries the surface function', posVariant.includes('kaloDepthWorldFromDepth'));
check('position push-out lands before the pointer paint block',
  posVariant.indexOf('depthPen < 0.0') > 0 && posVariant.indexOf('depthPen < 0.0') < posVariant.indexOf('// Pointer paint (B3)'));
check('position push-out lands after the terrain clamp',
  posVariant.indexOf('depthPen < 0.0') > posVariant.indexOf('uTerrainColliderEnabled'));

const velVariant = buildVelocityFragment('', undefined, { depthCollision: true });
check('velocity variant differs from stock', velVariant !== SIM_VEL_FRAG);
check('velocity variant declares uDepthTex exactly once', occurrences(velVariant, 'uniform sampler2D uDepthTex') === 1);
check('velocity variant spends exactly one sampler over stock',
  samplerCount(velVariant) === samplerCount(SIM_VEL_FRAG) + 1, `${samplerCount(velVariant)} vs ${samplerCount(SIM_VEL_FRAG)}`);
check('velocity variant carries the surface function', velVariant.includes('kaloDepthWorldFromDepth'));
check('velocity response lands before the Mouse Force block',
  velVariant.indexOf('depthPen < 0.5') > 0 && velVariant.indexOf('depthPen < 0.5') < velVariant.indexOf('// Mouse Force'));
check('velocity response lands after the terrain response',
  velVariant.indexOf('depthPen < 0.5') > velVariant.indexOf('uTerrainColliderEnabled'));

const velCombo = buildVelocityFragment('', undefined, { depthCollision: true, relDrag: true });
check('velocity variant composes with relDrag without duplicate declarations',
  occurrences(velCombo, 'uniform sampler2D uDepthTex') === 1 && occurrences(velCombo, 'uniform int   uRelDragSlot') === 1);
const posCombo = buildPositionFragment({ depthCollision: true, ageJitter: true });
check('position variant composes with ageJitter without duplicate declarations',
  occurrences(posCombo, 'uniform sampler2D uDepthTex') === 1 && occurrences(posCombo, 'uniform float uAgeMaxJitter') === 1);

// ---------------------------------------------------------------------------
// 5. Wiring (source text)
const appScene = readFileSync(join(ROOT, 'components/AppScene.tsx'), 'utf8');
check('wiring: the AppScene mount condition carries the enable key',
  appScene.includes('taaOn(effectiveConfig) || effectiveConfig.gpgpuDepthCollisionEnabled'));
const capture = readFileSync(join(ROOT, 'components/SceneDepthCapture.tsx'), 'utf8');
check('wiring: the capture publishes the camera snapshot pair',
  capture.includes('setSceneDepthCameraSnapshot({') && capture.includes('isDeterministicJobActive()'));
const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
check('wiring: the passes apply the depth uniforms to both materials',
  passes.includes('applyDepthCollisionUniforms(velSimMat.uniforms, config)') && passes.includes('applyDepthCollisionUniforms(posSimMat.uniforms, config)'));
const assets = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
check('wiring: both materials carry the depth uniform entries',
  occurrences(assets, 'uDepthCollisionLive:') === 2 && occurrences(assets, 'depthCollision: depthCollisionActive(config)') >= 3);

// ---------------------------------------------------------------------------
// 6. Key registration at the product defaults
check('keys: the four keys sit at their defaults',
  APP_STATE_DEFAULT_GPGPU.gpgpuDepthCollisionEnabled === false
  && APP_STATE_DEFAULT_GPGPU.gpgpuDepthCollisionBounce === 0.4
  && APP_STATE_DEFAULT_GPGPU.gpgpuDepthCollisionFriction === 0.1
  && APP_STATE_DEFAULT_GPGPU.gpgpuDepthCollisionMargin === 0.05);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
