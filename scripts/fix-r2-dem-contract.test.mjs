// FIX-R2-DEM-CONTRACT (REVIEW2 DEM-8, confirmed part) —
// the frame contract of assembleWebGPUDiagPair: frame is
// the stepWebGPUCompute counter value, which is 1-based,
// so a frame-0 pair names no step and must not assemble.
//
// Background: the module's own documented contract says
// WebGPUDiagSnapshot.frame is the frame counter value of
// the step the pair came from (1-based; -1 never
// appears), and the counter is incremented before the
// step is numbered, so no step is ever numbered 0. The
// halves fed to the assembly carry {-1} ∪ [1..∞) — the
// per-buffer staged-frame records start at -1 and are
// only ever assigned the step's frame (>= 1) — so a
// frame-0 half cannot arise from the real wiring. The
// assembly guard nevertheless admitted frame 0
// (`posHalf.frame < 0`), and the S62 test pinned that as
// "frame 0 is a real stepped frame". The fix tightens
// the guard to the contract (`< 1`), corrects the doc,
// and updates the S62 pin to the confirmed contract.
//
// Behavioural checks drive the real pure
// assembleWebGPUDiagPair. On the unmodified tree exactly
// 1 check FAILs (the frame-0 assembly); the other 15
// pass there too. (Re-created 2026-12-05 for the
// re-implementation; the original file was lost with the
// isolated tree.)
// Run: node scripts/fix-r2-dem-contract.test.mjs   (from the project root)
import { build } from 'esbuild';
import { unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-contract-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-contract-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

writeFileSync(ENTRY, `export { assembleWebGPUDiagPair } from '${join(ROOT, 'lib/webgpuDiagSnapshot.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { assembleWebGPUDiagPair } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

const half = (frame, fill = 0) => ({ frame, data: new Float32Array([fill, fill, fill, fill]) });

// ── The defect (FAILs on the unmodified tree) ─────────────
check('frame 0 names no step (the counter is 1-based): no pair',
  assembleWebGPUDiagPair(half(0), half(0), 5) === null);

// ── Guard checks (pass on both trees) ─────────────────────
check('both halves missing: no pair', assembleWebGPUDiagPair(null, null, 100) === null);
check('velocity half missing: no pair', assembleWebGPUDiagPair(half(7), null, 100) === null);
check('position half missing: no pair', assembleWebGPUDiagPair(null, half(7), 100) === null);
check('frame mismatch: no pair', assembleWebGPUDiagPair(half(7), half(8), 100) === null);
check('unstaged frame (-1) on both halves: no pair', assembleWebGPUDiagPair(half(-1), half(-1), 100) === null);
check('length mismatch: no pair',
  assembleWebGPUDiagPair(half(7), { frame: 7, data: new Float32Array(8) }, 100) === null);
check('empty data: no pair',
  assembleWebGPUDiagPair({ frame: 7, data: new Float32Array(0) }, { frame: 7, data: new Float32Array(0) }, 100) === null);
check('frame 1, the first real step, assembles', assembleWebGPUDiagPair(half(1), half(1), 5) !== null);

const pos = half(7, 1);
const vel = half(7, 2);
const pair = assembleWebGPUDiagPair(pos, vel, 1234);
check('matching frames: pair assembles', pair !== null);
check('pair carries the halves themselves', pair !== null && pair.positions === pos.data && pair.velocities === vel.data);
check('pair frame names the shared step', pair !== null && pair.frame === 7);
check('pair carries the capture time', pair !== null && pair.capturedAtMs === 1234);
check('a large frame number assembles', assembleWebGPUDiagPair(half(100000), half(100000), 5) !== null);
check('a frame below the unstaged mark (-2) on both halves: no pair',
  assembleWebGPUDiagPair(half(-2), half(-2), 100) === null);
check('frame 0 against frame 1: no pair', assembleWebGPUDiagPair(half(0), half(1), 100) === null);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
