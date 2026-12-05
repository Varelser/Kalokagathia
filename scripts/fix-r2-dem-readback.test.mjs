// FIX-R2-DEM-READBACK (REVIEW2_A_VERIFIED DEM-6) — the
// WebGPU position readback's previous-result retention at
// the display mirror site.
//
// Background: readbackWebGPUPositions (lib/webgpuCompute.ts)
// falls back to `lastResult ?? all zeros` when its staging
// map loses the contention race or hits the 100ms timeout,
// but the display mirror site in
// components/gpgpuSimulationPasses.ts passed no lastResult
// and wrote the result into the display texture
// unconditionally, so a contended frame collapsed every
// particle to the origin for one frame. The fix is at the
// call site only (the lib function is unchanged): a per-state
// holder (lastDisplayPosByState, a WeakMap in the
// sortReuseStates form) retains the last returned array, the
// site hands it back length-guarded against the current
// texSize, and whatever comes back is retained for the next
// frame — so the fallback path re-displays the previous
// frame instead of zeros.
//
// Checks:
// - 4 functional checks drive the real
//   readbackWebGPUPositions (esbuild bundle) against a fake
//   staging buffer and pin the fallback contract the call
//   site relies on. These pass on the unmodified tree too:
//   the lib contract predates the fix.
// - 6 wiring pins over the mirror site source. These FAIL
//   on the unmodified tree (the holder and the hand-off do
//   not exist there).
// Run: node scripts/fix-r2-dem-readback.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-readback-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-readback-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// Node has no WebGPU globals; the readback reads GPUMapMode
// at call time. Installed via Reflect.set on purpose: a
// plain assignment in an included JS file augments the
// global's declared type for the whole program and breaks
// tsc in unrelated files.
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { readbackWebGPUPositions } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { readbackWebGPUPositions } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Functional checks (the lib fallback contract) ──────────
const N = 4; // texSize 2 → 4 particles, RGBA each
const staged = Float32Array.from({ length: N * 4 }, (_, i) => 100 + i);
const last = Float32Array.from({ length: N * 4 }, (_, i) => 7);

function makeState(stagingBuf) {
  return { texSize: 2, readbackPending: false, stagingBuf, diagPosFrame: -1 };
}
function makeStaging(mode) {
  return {
    mapState: 'unmapped',
    async mapAsync() {
      if (mode === 'reject') throw new Error('map failed');
      if (mode === 'hang') await new Promise((r) => setTimeout(r, 300));
      this.mapState = 'mapped';
    },
    getMappedRange() { return staged.buffer; },
    unmap() { this.mapState = 'unmapped'; },
  };
}

{
  const state = makeState(makeStaging('ok'));
  const out = await readbackWebGPUPositions(state, last);
  check('real map returns the staged positions, not the fallback',
    out !== last && out.length === N * 4 && out[0] === 100 && out[N * 4 - 1] === 100 + N * 4 - 1,
    `out[0]=${out && out[0]}`);
}
{
  const state = makeState(makeStaging('ok'));
  state.readbackPending = true;
  const out = await readbackWebGPUPositions(state, last);
  check('contention returns the retained previous result itself', out === last);
}
{
  const state = makeState(makeStaging('ok'));
  state.stagingBuf.mapState = 'mapped';
  const out = await readbackWebGPUPositions(state);
  check('no retained result: fallback is an all-zeros array of full length',
    out.length === N * 4 && out.every((v) => v === 0));
}
{
  const state = makeState(makeStaging('hang'));
  const out = await readbackWebGPUPositions(state, last);
  check('map timeout returns the retained previous result itself', out === last);
}

// ── Wiring pins (the mirror site retention) ────────────────
const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');

check('holder: per-state WeakMap for the retained display positions',
  passesSrc.includes('const lastDisplayPosByState = new WeakMap<object, Float32Array>();'));
check('mirror site reads the retained array for its state',
  passesSrc.includes('const retainedPos = lastDisplayPosByState.get(webgpuState);'));
check('retained array is length-guarded against the current texSize',
  passesSrc.includes('retainedPos.length === texSize * texSize * 4'));
check('guard falls back to no retained result on mismatch',
  passesSrc.includes('? retainedPos : undefined'));
check('mirror site hands the retained array to the readback',
  passesSrc.includes('readbackWebGPUPositions(webgpuState, lastPos).then((data) => {'));
check('mirror site retains whatever the readback returns',
  passesSrc.includes('lastDisplayPosByState.set(webgpuState, data);'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
