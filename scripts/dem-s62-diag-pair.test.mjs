// DEM S62 supply fix — diagnostic snapshot pair assembled
// from the display mirror's own readbacks (design:
// expanded-ruler/dem-s62-supply-fix-design-20261202.md).
//
// Background: the staged pos+vel pair in lib/webgpuCompute.ts
// almost never survives in heavy scenes — the display mirror
// maps the position staging every step, so the position copy
// is skipped while the velocity copy lands, and
// diagStagedFrame returns to -1 nearly every step. After
// playback stops no new staging happens at all, so the pair
// could never complete (DEM angle remeasure premise §6-2).
// The fix records a staged frame per buffer, captures each
// mirror readback's real map result as a pair half keyed by
// that frame, and promotes the two halves into diagSnapshot
// when their frames match.
//
// Pins here:
// - the pure assembly decision (truth table, no GPU)
// - per-buffer staged-frame recording at copy time, with the
//   historical diagStagedFrame pair bookkeeping untouched
// - capture happens ONLY on the real-map path of both mirror
//   readbacks (after the mapped-range copy, never on the
//   timed-out / not-ready returns)
// - the pair consumer marks the pair wanted and targets the
//   latest stepped frame when nothing is staged
// - the assembly contract is 1-based: frame 0 names no step
//   (stepWebGPUCompute increments its counter before
//   numbering the step), so a frame-0 pair never assembles
//   (DEM-8; see fix-r2-dem-contract.test.mjs)
// - the step's mirror site takes the velocity mirror in the
//   same cycle only while the pair is wanted
// Run: node scripts/dem-s62-diag-pair.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'dem-s62-')), 'bundle.mjs');
const ENTRY = join(ROOT, 'scripts', `.dem-s62-entry-${process.pid}.ts`);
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

// ── Pure assembly decision ──────────────────────────────────
const half = (frame, fill = 0) => ({ frame, data: new Float32Array([fill, fill, fill, fill]) });

check('both halves missing: no pair', assembleWebGPUDiagPair(null, null, 100) === null);
check('velocity half missing: no pair', assembleWebGPUDiagPair(half(7), null, 100) === null);
check('position half missing: no pair', assembleWebGPUDiagPair(null, half(7), 100) === null);
check('frame mismatch: no pair', assembleWebGPUDiagPair(half(7), half(8), 100) === null);
check('unstaged frame (-1) on both halves: no pair', assembleWebGPUDiagPair(half(-1), half(-1), 100) === null);
check('length mismatch: no pair',
  assembleWebGPUDiagPair(half(7), { frame: 7, data: new Float32Array(8) }, 100) === null);
check('empty data: no pair',
  assembleWebGPUDiagPair({ frame: 7, data: new Float32Array(0) }, { frame: 7, data: new Float32Array(0) }, 100) === null);

const pos = half(7, 1);
const vel = half(7, 2);
const pair = assembleWebGPUDiagPair(pos, vel, 1234);
check('matching frames: pair assembles', pair !== null);
check('pair carries the halves themselves', pair !== null && pair.positions === pos.data && pair.velocities === vel.data);
check('pair frame names the shared step', pair !== null && pair.frame === 7);
check('pair carries the capture time', pair !== null && pair.capturedAtMs === 1234);
check('frame 0 names no step (the counter is 1-based): no pair', assembleWebGPUDiagPair(half(0), half(0), 5) === null);

// ── webgpuCompute wiring (string pins) ──────────────────────
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');

check('state carries the per-buffer staged frames',
  computeSrc.includes('diagPosFrame: number;') && computeSrc.includes('diagVelFrame: number;'));
check('state carries the mirror halves and the wanted flag',
  computeSrc.includes('diagMirrorPos: WebGPUDiagMirrorHalf | null;')
  && computeSrc.includes('diagMirrorVel: WebGPUDiagMirrorHalf | null;')
  && computeSrc.includes('diagPairWanted: boolean;'));
check('state initialises the new fields unstaged / unwanted',
  computeSrc.includes('diagPosFrame: -1, diagVelFrame: -1, diagMirrorPos: null, diagMirrorVel: null, diagPairWanted: false,'));
check('copy time records the position staged frame',
  computeSrc.includes('if (posCopyQueued) state.diagPosFrame = diagStepFrame;'));
check('copy time records the velocity staged frame',
  computeSrc.includes('if (velCopyQueued) state.diagVelFrame = diagStepFrame;'));
check('historical staged-pair bookkeeping is untouched',
  computeSrc.includes('state.diagStagedFrame = diagStepFrame;') && computeSrc.includes('state.diagStagedFrame = -1;'));

check('mirror capture helper exists', computeSrc.includes('function captureDiagMirrorHalf('));
check('capture promotes through the pure assembly',
  computeSrc.includes('assembleWebGPUDiagPair(state.diagMirrorPos, state.diagMirrorVel, performance.now())'));
check('capture never promotes an older frame over a newer snapshot',
  computeSrc.includes('snap.frame > state.diagSnapshot.frame'));

// The capture call in each mirror readback must sit on the
// real-map path: after the mapped-range copy and unmap, and
// the staged frame must be read at call entry.
const posBlock = computeSrc.slice(
  computeSrc.indexOf('export async function readbackWebGPUPositions('),
  computeSrc.indexOf('export async function readbackWebGPUVelocities('),
);
check('position readback reads the staged frame at entry',
  posBlock.includes('const stagedFrameAtEntry = state.diagPosFrame;'));
const posCopyAt = posBlock.indexOf('const result = new Float32Array(range.slice(0));');
const posCaptureAt = posBlock.indexOf("captureDiagMirrorHalf(state, 'pos', stagedFrameAtEntry, result);");
check('position capture sits after the real map copy', posCopyAt >= 0 && posCaptureAt > posCopyAt);
check('position capture appears exactly once (real-map path only)',
  posBlock.split('captureDiagMirrorHalf(').length - 1 === 1);

const velBlock = computeSrc.slice(
  computeSrc.indexOf('export async function readbackWebGPUVelocities('),
  computeSrc.indexOf('export function refreshWebGPUDiagSnapshot'),
);
check('velocity readback reads the staged frame at entry',
  velBlock.includes('const stagedFrameAtEntry = state.diagVelFrame;'));
const velCopyAt = velBlock.indexOf('const result = new Float32Array(range.slice(0));');
const velCaptureAt = velBlock.indexOf("captureDiagMirrorHalf(state, 'vel', stagedFrameAtEntry, result);");
check('velocity capture sits after the real map copy', velCopyAt >= 0 && velCaptureAt > velCopyAt);
check('velocity capture appears exactly once (real-map path only)',
  velBlock.split('captureDiagMirrorHalf(').length - 1 === 1);

const refreshBlock = computeSrc.slice(
  computeSrc.indexOf('export function refreshWebGPUDiagSnapshot'),
  computeSrc.indexOf('export async function readbackWebGPUDiagSnapshotPair'),
);
check('refresh marks the pair wanted', refreshBlock.includes('state.diagPairWanted = true;'));

const pairBlock = computeSrc.slice(
  computeSrc.indexOf('export async function readbackWebGPUDiagSnapshotPair('),
  computeSrc.indexOf('export function ensureWebGPUFreeList'),
);
check('pair readback marks the pair wanted', pairBlock.includes('state.diagPairWanted = true;'));
check('pair target falls back to the latest stepped frame when nothing is staged',
  pairBlock.includes('const target = stagedAtEntry >= 0 ? stagedAtEntry : state.diagFrameCounter;'));

// ── Mirror site wiring (string pins) ────────────────────────
const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
check('simulation passes import the velocity mirror readback',
  passesSrc.includes('readbackWebGPUVelocities,'));
const mirrorAt = passesSrc.indexOf('readbackWebGPUPositions(webgpuState, lastPos).then((data) => {');
const mirrorBlock = passesSrc.slice(mirrorAt, mirrorAt + 1200);
check('mirror site found', mirrorAt >= 0);
check('mirror site takes the velocity mirror only while the pair is wanted',
  mirrorBlock.includes('if (webgpuState.diagPairWanted) {') && mirrorBlock.includes('void readbackWebGPUVelocities(webgpuState);'));
check('mirror display update is preserved',
  mirrorBlock.includes('target.set(data);') && mirrorBlock.includes('posTex.needsUpdate = true;'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
