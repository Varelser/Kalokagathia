// FIX-R3-CAMERA-DRIFT dedicated checks.
//
// The camera rig's z (front-back) term used the drift key
// alone, so the camera wandered ±12 units in z even at
// impulse strength 0 (the shipped default) — the perpetual
// slow zoom breathing behind the sphere-particle flicker
// (FLICKER_SPHERE_REPORT). The fix gates the term with the
// impulse strength, multiplied into the existing drift term
// (strength * drift * 60): the drift key keeps its original
// role as the front-back amount, and at strength 1 with the
// default drift 0.2 the z amplitude stays on the
// conventional ±12 scale. The orthographic zoom (the
// front-back axis in ortho view) is gated the same way.
// Keys and defaults are untouched.
//
// These are source pins for the rig's impulse block; the
// behavioural proof (frozen scene at defaults renders
// bit-still; strength raised brings the breathing back) is
// the live A/B measurement recorded in the manifest.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rig = readFileSync(join(root, 'components/AppSceneCameraRig.tsx'), 'utf8');

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok - ${name}`);
  else { failures += 1; console.log(`  FAIL - ${name}`); }
}

// --- the z term is gated: strength multiplied into drift ---
check('x term unchanged (strength * 28)',
  rig.includes('camera.position.x += Math.sin(t * speed) * strength * 28;'));
check('y term unchanged (strength * 18)',
  rig.includes('camera.position.y += Math.cos(t * speed * 0.83) * strength * 18;'));
check('z term is strength-gated (strength * drift * 60)',
  rig.includes('camera.position.z += Math.sin(t * speed * 0.47) * strength * drift * 60;'));
check('ungated z term (drift alone) is gone',
  !rig.includes('camera.position.z += Math.sin(t * speed * 0.47) * drift * 60;'));
check('replacement form (strength without drift) is NOT used',
  !rig.includes('camera.position.z += Math.sin(t * speed * 0.47) * strength * 60;'));

// --- the ortho zoom (front-back axis in ortho view) ---
// REVIEW2-ZOOM-FIX (finding 4) pin follow-up: the floor under the
// gated zoom moved 1 -> 0.05 so the canonical ortho zoom (down to
// 0.3 at distance 5000) is not killed by the write-back. Only the
// floor constant changed; the strength gate itself
// (strength * drift * 0.6) is unchanged.
check('ortho zoom is strength-gated (strength * drift * 0.6)',
  rig.includes('camera.zoom = Math.max(0.05, baseZoomRef.current + Math.sin(t * speed * 0.6) * strength * drift * 0.6);'));
check('ungated ortho zoom (drift alone) is gone',
  !rig.includes('baseZoomRef.current + Math.sin(t * speed * 0.6) * drift * 0.6'));

// --- the drift key keeps its role and is still read ---
check('rig still reads cameraImpulseDrift (front-back amount)',
  rig.includes('const drift = config.cameraImpulseDrift;'));

// --- neighbours untouched ---
check('fov term unchanged (strength * 0.8)',
  rig.includes('camera.fov = baseFovRef.current + Math.sin(t * speed * 0.6) * strength * 0.8;'));
check('strength derivation unchanged (impulse + burst boost, clamped 0..2)',
  rig.includes('const rawStrength = impulse * (1 + audioBoost * 0.65) + burstEnergy * config.cameraBurstBoost * 0.55;')
  && rig.includes('const strength = THREE.MathUtils.clamp(rawStrength, 0, 2);'));
check('early return for zero impulse AND zero burst boost unchanged',
  rig.includes('if ((impulse <= 0 && config.cameraBurstBoost <= 0) || isInteractingRef.current)'));
check('determinism lock branch untouched',
  rig.includes('if (isCameraDeterminismLocked())'));

// --- keys and defaults untouched (the fix changes no key) ---
const defaults = readFileSync(join(root, 'lib/appStateDefaultViewDisplay.ts'), 'utf8');
check('default cameraImpulseStrength still 0', defaults.includes('cameraImpulseStrength: 0,'));
check('default cameraImpulseDrift still 0.2', defaults.includes('cameraImpulseDrift: 0.2,'));
check('default cameraBurstBoost still 0.35', defaults.includes('cameraBurstBoost: 0.35,'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
