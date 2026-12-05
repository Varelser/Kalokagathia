// FIX-R2-GS-DETREADY (REVIEW2 fix group 3, finding GS-10,
// confirmed part only) — re-implementation for the rebuild
// queue (the original isolated tree was lost; this test is
// a re-creation from the unit manifest, pinning the same
// behaviour as the original 9 checks).
//
// GS-10 (components/DeterministicRenderManager.tsx): the
// post-remount scene-ready wait has a 10-second deadline,
// but on timeout the handler used to fall through silently
// — it proceeded to onSceneReady, the clock reset and the
// capture sequence with a scene that never became ready,
// and the caller heard nothing. The fix re-checks
// readiness immediately after the wait loop and throws,
// aborting the job; the throw sits inside the handler's
// try, so the finally restores run and the error reaches
// the caller through the awaited sequence — the same
// surfacing shape the resize throw and the onSceneReady
// hook already rely on.
//
// The component is React/R3F and cannot be mounted in
// node, so — after the codebase precedent of source-shape
// pins (GS-15 diag hooks, FIX-R2-GS-DETRENDER GS-8) — this
// pins the source shape: the wait loop, its 10s deadline
// and 50ms polling are unchanged; the re-check guard sits
// right after the loop, throws an error naming the missed
// readiness, and sits before onSceneReady and the clock
// reset, inside the try/finally whose finally still
// restores the frameloop. Real-browser behaviour is the
// gate slot's territory and is NOT covered here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'components', 'DeterministicRenderManager.tsx'), 'utf8');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const loopIdx = src.indexOf('while (!sceneReady() && Date.now() < deadline)');
const guardIdx = src.indexOf('if (!sceneReady())', loopIdx < 0 ? 0 : loopIdx);
const guardBlock = guardIdx >= 0 ? src.slice(guardIdx, guardIdx + 400) : '';
const onReadyIdx = src.indexOf('await job.onSceneReady();');
const clockResetIdx = src.indexOf('clock.elapsedTime = 0;');
// The handler's finally is the one whose block restores the
// frameloop (an inner capture finally sits earlier in the file).
const frameloopRestoreIdx = src.indexOf("setFrameloop('always');");
const finallyIdx = frameloopRestoreIdx >= 0 ? src.lastIndexOf('} finally {', frameloopRestoreIdx) : -1;
const finallyBlock = finallyIdx >= 0 ? src.slice(finallyIdx, frameloopRestoreIdx + 40) : '';

// --- fix-side checks (fail on the unmodified base) ---

check('guard: readiness is re-checked after the wait loop',
  loopIdx >= 0 && guardIdx > loopIdx,
  'no `if (!sceneReady())` after the wait loop');

check('guard: the re-check throws an error',
  /throw new Error\(/.test(guardBlock),
  'guard block does not throw');

check('guard: the error names the missed readiness and the 10 second budget',
  guardBlock.includes('scene did not become ready within 10 seconds of the remount'),
  'error message does not name the missed readiness');

check('guard: sits before onSceneReady is invoked',
  guardIdx >= 0 && onReadyIdx > guardIdx,
  'guard is not before the onSceneReady call');

check('guard: sits before the clock reset',
  guardIdx >= 0 && clockResetIdx > guardIdx,
  'guard is not before the clock reset');

// --- invariant checks (pass on both versions) ---

check('wait loop: 10 second deadline is unchanged',
  src.includes('const deadline = Date.now() + 10000;') && loopIdx >= 0,
  'deadline or wait loop changed');

check('wait loop: 50ms polling is unchanged',
  src.includes('setTimeout(resolve, 50);'),
  '50ms polling not found');

check('sceneReady: mounted generation, composition generation and gpgpu settled generation are all required',
  src.includes('getMountedSceneGeneration() < targetGeneration')
    && src.includes('composition.generation < targetGeneration')
    && src.includes('getGpgpuBackendSettledGeneration() < targetGeneration'),
  'sceneReady conditions changed');

check('finally: restores the frameloop and releases the determinism locks',
  finallyBlock.includes("setFrameloop('always');")
    && finallyBlock.includes('setCameraDeterminismLocked(false);')
    && finallyBlock.includes('setTimeScaleLocked(false);'),
  'finally restores changed');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
