// FIX-R2-GS-RESEEDRESTORE (review 2, GS-6, the three
// confirmed points only):
//  (1) runFlip3dReseedPasses' finally restored only
//      gl.autoClear and the splat material — the
//      renderer's render target, retargeted by every
//      draw in the runner, was never saved / restored.
//  (2) drawPoints restored simMesh.visible and removed
//      splatPoints from the scene only after render —
//      a render exception left both unrestored.
//  (3) The two fill-election loops were bounded only by
//      readback values (Math.round(maxRemaining), need)
//      with no cap; a corrupt readback could spin the
//      election without limit.
//
// Fix form: the render target is saved next to
// prevAutoClear and restored first in the finally;
// drawPoints wraps its render in try/finally; both fill
// loops are capped at the particle count (each round
// elects at least one candidate, so the cap never binds
// on a legitimate readback).
//
// Out of scope, recorded in the unit record: the GLSL
// extent == 0 division reachability is UNTRACKED and is
// not pursued here.
//
// The runner needs a live WebGL context, so this test
// pins the source forms (old forms absent = the
// discrimination) and mirrors the loop-bound arithmetic.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const SRC = readFileSync(join(root, 'components/gpgpuFlip3dReseedPasses.ts'), 'utf8');
const count = (hay, needle) => hay.split(needle).length - 1;

// (1) render target save + restore
assert.equal(count(SRC, 'const prevRenderTarget = gl.getRenderTarget();'), 1, 'render target saved once');
assert.equal(count(SRC, 'gl.setRenderTarget(prevRenderTarget);'), 1, 'render target restored once (in the finally)');
{
  const fin = SRC.lastIndexOf('} finally {');
  const restore = SRC.indexOf('gl.setRenderTarget(prevRenderTarget);');
  const autoClear = SRC.indexOf('gl.autoClear = prevAutoClear;', fin);
  assert.ok(fin >= 0 && restore > fin && restore < autoClear, 'restore sits inside the runner finally, before the autoClear restore');
}

// (2) drawPoints exception-safe form; the old sequential
// form is gone
const DRAWPOINTS_NEW = `    try {
      gl.setRenderTarget(target);
      gl.render(simScene, simCamera);
    } finally {
      simMesh.visible = true;
      simScene.remove(splatPoints);
    }`;
assert.equal(count(SRC, DRAWPOINTS_NEW), 1, 'drawPoints wraps the render in try/finally with both restores');
const DRAWPOINTS_OLD = `    gl.setRenderTarget(target);
    gl.render(simScene, simCamera);
    simMesh.visible = true;
    simScene.remove(splatPoints);`;
assert.equal(count(SRC, DRAWPOINTS_OLD), 0, 'the exception-unsafe drawPoints form is gone');

// (3) fill loop caps; the uncapped headers are gone
assert.equal(count(SRC, 'const fillRounds = Math.min(Math.round(maxRemaining), texSize * texSize);'), 1, 'pre-selection fill rounds capped at the particle count');
assert.equal(count(SRC, 'for (let r = 0; r < fillRounds; r++)'), 1, 'pre-selection loop runs the capped count');
assert.equal(count(SRC, 'const capFillRounds = Math.min(need, texSize * texSize);'), 1, 'cap fill rounds capped at the particle count');
assert.equal(count(SRC, 'for (let r = 0; r < capFillRounds; r++)'), 1, 'cap loop runs the capped count');
assert.equal(count(SRC, 'r < Math.round(maxRemaining)'), 0, 'uncapped pre-selection header gone');
assert.equal(count(SRC, 'r < need'), 0, 'uncapped cap-fill header gone');

// (3b) JS mirror of the bound: legitimate readbacks pass
// through unchanged; corrupt ones are capped at the
// particle count; non-positive ones run zero rounds,
// exactly as the uncapped form did.
{
  const texSize = 224; // the GS-06 scene's texture edge (224^2 = 50176 particles)
  const bound = (readback) => Math.min(Math.round(readback), texSize * texSize);
  assert.equal(bound(0), 0, 'zero remaining: no rounds (unchanged)');
  assert.equal(bound(7), 7, 'small legitimate readback unchanged');
  assert.equal(bound(50176), 50176, 'readback at the particle count unchanged');
  assert.equal(bound(16777216), 50176, 'sentinel-scale corrupt readback capped at the particle count');
  assert.equal(Math.min(3, texSize * texSize), 3, 'cap-fill bound: legitimate need unchanged');
  assert.equal(Math.min(999999, texSize * texSize), 50176, 'cap-fill bound: corrupt need capped');
}

console.log('flip3d-reseed-restore-state.test: ALL PASS');
