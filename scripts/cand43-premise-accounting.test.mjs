// CAND43-PREMISE-ACCOUNTING dedicated test.
//
// Bundles lib/gpuStateAccounting.ts with esbuild (the
// PERF30-C3 test pattern) and pins:
//   1. the registry arithmetic — keyed replacement (no double
//      counting), unregister, category sums, the evolving
//      total (static-input excluded);
//   2. the byte helpers against the product's allocation
//      formats, using the THREE enum values of the three build
//      the product pins (RGBAFormat 1023 / RGBFormat 1022 /
//      RGFormat 1030 / RedFormat 1028; FloatType 1015 /
//      HalfFloatType 1016 / UnsignedByteType 1009) — RGBA
//      float = 16 B/texel, Red float = 4, RGBA half float = 8,
//      RGBA byte = 4;
//   3. the arrival sampler's gating — nothing is recorded
//      while disarmed, disarm drops pending arrivals, delays
//      are consume-minus-arrival clamped at 0, and the
//      percentile picks match the module's documented index
//      rule (floor(n * q));
//   4. the source pins for the wiring (registration call
//      sites, the pointer-listener stamps, the frame-head
//      consumption, the bench surface member).
//
// Run from the project root:
//   node scripts/cand43-premise-accounting.test.mjs

import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`PASS ${name}`); }
  else { failed += 1; console.log(`FAIL ${name}`); }
}
function eq(name, actual, expected) {
  check(`${name} (got ${actual}, want ${expected})`, actual === expected);
}

const outDir = mkdtempSync(join(tmpdir(), 'cand43-test-'));
const outfile = join(outDir, 'gpuStateAccounting.mjs');
buildSync({
  entryPoints: ['lib/gpuStateAccounting.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const acct = await import(pathToFileURL(outfile).href);
const {
  armGpuStateAccounting,
  consumePointerArrivals,
  disarmGpuStateAccounting,
  getGpuStateAccountingSnapshot,
  listGpuStateEntries,
  recordPointerArrival,
  registerGpuState,
  renderTargetBytes,
  resetGpuStateAccounting,
  textureBytes,
  unregisterGpuState,
} = acct;
const THREE = await import('three');

// Sanity: the test's THREE is the product's pinned build.
eq('THREE RGBAFormat is 1023 in the pinned build', THREE.RGBAFormat, 1023);
eq('THREE RedFormat is 1028 in the pinned build', THREE.RedFormat, 1028);

// ----------------------------------------------------------------
// 1. Registry arithmetic
// ----------------------------------------------------------------
resetGpuStateAccounting();
disarmGpuStateAccounting();
let snap = getGpuStateAccountingSnapshot();
eq('empty total', snap.totalBytes, 0);
eq('empty evolving', snap.evolvingBytes, 0);
eq('empty entry count', snap.entries, 0);
eq('empty pointerDelay is null', snap.pointerDelay, null);
eq('empty updatedAtMs is null', snap.updatedAtMs, null);

registerGpuState('main:posA', 'position', 1_048_576);
registerGpuState('main:velA', 'velocity', 1_048_576);
registerGpuState('wgpu:morph', 'static-input', 1_048_576);
snap = getGpuStateAccountingSnapshot();
eq('total after 3 registers', snap.totalBytes, 3_145_728);
eq('evolving excludes static-input', snap.evolvingBytes, 2_097_152);
eq('byCategory position', snap.byCategory.position, 1_048_576);
eq('byCategory static-input', snap.byCategory['static-input'], 1_048_576);
eq('byCategory grid absent', snap.byCategory.grid, undefined);
eq('entry count', snap.entries, 3);
eq(
  'entries in registration order',
  listGpuStateEntries().map((e) => e.id).join(','),
  'main:posA,main:velA,wgpu:morph',
);
check('updatedAtMs set', typeof snap.updatedAtMs === 'number' && snap.updatedAtMs > 0);

// Keyed replacement: re-registering the same id replaces, it
// does not add.
registerGpuState('main:posA', 'position', 4_194_304);
snap = getGpuStateAccountingSnapshot();
eq('replacement total', snap.totalBytes, 4_194_304 + 1_048_576 + 1_048_576);
eq('replacement entry count', snap.entries, 3);

// Unregister removes; unregistering an absent id is a no-op.
unregisterGpuState('main:velA');
snap = getGpuStateAccountingSnapshot();
eq('after unregister total', snap.totalBytes, 4_194_304 + 1_048_576);
unregisterGpuState('main:velA');
unregisterGpuState('nope:missing');
snap = getGpuStateAccountingSnapshot();
eq('absent unregister no-op', snap.totalBytes, 4_194_304 + 1_048_576);
eq('entries after no-op', snap.entries, 2);

// ----------------------------------------------------------------
// 2. Byte helpers (pinned-build enum values)
// ----------------------------------------------------------------
const mkRt = (format, type, w = 256, h = 256) => ({
  width: w,
  height: h,
  texture: { format, type },
});
eq('RGBA float 256', renderTargetBytes(mkRt(THREE.RGBAFormat, THREE.FloatType)), 256 * 256 * 16);
eq('Red float 256', renderTargetBytes(mkRt(THREE.RedFormat, THREE.FloatType)), 256 * 256 * 4);
eq('RGB float 256', renderTargetBytes(mkRt(THREE.RGBFormat, THREE.FloatType)), 256 * 256 * 12);
eq('RG float 256', renderTargetBytes(mkRt(THREE.RGFormat, THREE.FloatType)), 256 * 256 * 8);
eq('RGBA half float 256', renderTargetBytes(mkRt(THREE.RGBAFormat, THREE.HalfFloatType)), 256 * 256 * 8);
eq('RGBA byte 256', renderTargetBytes(mkRt(THREE.RGBAFormat, THREE.UnsignedByteType)), 256 * 256 * 4);
eq(
  'textureBytes RGBA float',
  textureBytes({ format: THREE.RGBAFormat, type: THREE.FloatType, image: { width: 256, height: 256 } }),
  256 * 256 * 16,
);
eq(
  'textureBytes Red float',
  textureBytes({ format: THREE.RedFormat, type: THREE.FloatType, image: { width: 128, height: 128 } }),
  128 * 128 * 4,
);

// ----------------------------------------------------------------
// 3. Arrival sampler gating + statistics
// ----------------------------------------------------------------
resetGpuStateAccounting();
disarmGpuStateAccounting();
// Disarmed: arrivals and consumption record nothing.
recordPointerArrival(100);
recordPointerArrival(110);
consumePointerArrivals(130);
snap = getGpuStateAccountingSnapshot();
eq('disarmed records nothing', snap.pointerDelay, null);

armGpuStateAccounting();
recordPointerArrival(100);
recordPointerArrival(110);
consumePointerArrivals(130); // delays 30, 20 -> sorted [20, 30]
snap = getGpuStateAccountingSnapshot();
eq('armed n', snap.pointerDelay.n, 2);
eq('armed p50 (floor(2*0.5)=idx1)', snap.pointerDelay.p50, 30);
eq('armed p95 (floor(2*0.95)=idx1)', snap.pointerDelay.p95, 30);
eq('armed max', snap.pointerDelay.max, 30);

// A second batch accumulates into the same statistics.
recordPointerArrival(200);
consumePointerArrivals(200); // delay 0 -> sorted [0, 20, 30]
snap = getGpuStateAccountingSnapshot();
eq('accumulated n', snap.pointerDelay.n, 3);
eq('accumulated p50 (floor(3*0.5)=idx1)', snap.pointerDelay.p50, 20);
eq('accumulated max still 30', snap.pointerDelay.max, 30);

// Negative delays clamp to 0.
recordPointerArrival(500);
consumePointerArrivals(450);
snap = getGpuStateAccountingSnapshot();
eq('clamped n', snap.pointerDelay.n, 4);
eq('clamped max unchanged', snap.pointerDelay.max, 30);

// Disarm drops pending arrivals; re-arming starts clean.
recordPointerArrival(600);
disarmGpuStateAccounting();
armGpuStateAccounting();
consumePointerArrivals(700);
snap = getGpuStateAccountingSnapshot();
eq('disarm dropped the pending arrival', snap.pointerDelay.n, 4);
disarmGpuStateAccounting();

// ----------------------------------------------------------------
// 4. Wiring source pins
// ----------------------------------------------------------------
const read = (p) => readFileSync(p, 'utf8');
const runtime = read('components/useGpgpuRuntime.ts');
const scene = read('components/sceneGpgpuSystem.tsx');
const bench = read('lib/benchPack.ts');
const appScene = read('components/AppScene.tsx');
const wgpu = read('lib/webgpuCompute.ts');

const count = (hay, needle) => hay.split(needle).length - 1;
check('runtime registers main:posA', runtime.includes("registerGpuState('main:posA'"));
check('runtime registers pyro set', runtime.includes("registerGpuState('pyro:velA'"));
check('runtime registers flip3d set', runtime.includes("registerGpuState('flip3d:velA'"));
check('runtime registers aux2 pool at its creation site', runtime.includes("registerGpuState('aux2:posA'"));
check('runtime registers replicas', runtime.includes('registerGpuState(`replica${r}:posA`'));
check('runtime registers grains sort', runtime.includes("registerGpuState('grains:sortA'"));
check('runtime registers vellum xpbd chain', runtime.includes("'vellum:volumeChain'"));
check('runtime registers inherit at its creation site', runtime.includes("registerGpuState('inherit:1', 'solver-state'"));
check('scene stamps pointer arrivals (3 handlers)', count(scene, 'recordPointerArrival(e.timeStamp)') === 3);
check('scene consumes arrivals at frame head', scene.includes('consumePointerArrivals(performance.now())'));
check('scene registers dyn account ids via registerAccounting', scene.includes("registerAccounting('dyn')") && scene.includes("registerAccounting('chain')") && scene.includes("registerAccounting('mapping')") && scene.includes("registerAccounting('ruleWrite')"));
check('scene registers vellum mesh supply', scene.includes("registerGpuState('vellumMesh:lambda'"));
check('bench surface has stateAccounting', bench.includes('stateAccounting: () => GpuStateAccountingSnapshot'));
check('app scene arms the accounting', appScene.includes('armGpuStateAccounting()'));
check('wgpu registers main set', wgpu.includes("registerGpuState('wgpu:posA'"));
check('wgpu registers dem aggregate', wgpu.includes("'wgpu:dem'"));
check('wgpu registers mpm aggregate', wgpu.includes("'wgpu:mpm'"));
check('wgpu registers flip grid aggregate', wgpu.includes("'wgpu:flipGrid'"));
check('wgpu registers live rep/fx', wgpu.includes("'wgpu:liveRep'") && wgpu.includes("'wgpu:liveFx'"));
const sphGrid = read('lib/webgpuSphGrid.ts');
const sphState = read('lib/webgpuSphState.ts');
const sleeping = read('lib/webgpuSleeping.ts');
const sleepingConsumer = read('lib/webgpuSleepingConsumer.ts');
const freeList = read('lib/webgpuFreeList.ts');
check('sph grid aggregate registered', sphGrid.includes("'wgpu:sphGrid'"));
check('sph state aggregate registered', sphState.includes("'wgpu:sphState'"));
check('sleeping aggregate registered', sleeping.includes("'wgpu:sleeping'"));
check('sleep attr registered', sleepingConsumer.includes("'wgpu:sleepAttr'"));
check('free list aggregate registered', freeList.includes("'wgpu:freeList'"));
const spin = read('components/gpgpuSpinPass.ts');
const orient = read('components/gpgpuOrientPass.ts');
const contact = read('components/gpgpuContactPass.ts');
const ruleEval = read('components/gpgpuRuleEvalPass.ts');
const predation = read('components/gpgpuPredationHoldPass.ts');
const ruleVelFx = read('components/gpgpuRuleVelEffectsPass.ts');
const liquid = read('components/gpgpuLiquidPass.ts');
check('spin pair registered', spin.includes("registerGpuState('spin:a'") && spin.includes("unregisterGpuState('spin:a')"));
check('orient pair registered', orient.includes("registerGpuState('orient:a'") && orient.includes("unregisterGpuState('orient:a')"));
check('contact pair registered', contact.includes("registerGpuState('contact:a'") && contact.includes("unregisterGpuState('contact:a')"));
check('ruleEval pair registered', ruleEval.includes('registerGpuState(this.accountIdA') && ruleEval.includes('registerGpuState(this.accountIdB') && ruleEval.includes('unregisterGpuState(this.accountIdA)') && ruleEval.includes('unregisterGpuState(this.accountIdB)'));
check('predation pair registered', predation.includes("registerGpuState('predation:a'") && predation.includes("unregisterGpuState('predation:a')"));
check('ruleVelFx registered', ruleVelFx.includes("registerGpuState('ruleVelFx'") && ruleVelFx.includes("unregisterGpuState('ruleVelFx')"));
check('liquid pairs registered', liquid.includes("registerGpuState('liquid:a0'") && liquid.includes("registerGpuState('liquid:b1'") && liquid.includes("unregisterGpuState('liquid:b1')"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
