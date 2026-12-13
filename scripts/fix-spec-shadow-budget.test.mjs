// FIX-SPEC-SHADOW-BUDGET dedicated test.
//
// The shadow-VRAM cap in lib/gpgpuSpeculation.ts must judge
// held + prospective bytes: the issuance-target pass
// allocates its shadow lazily on its first speculative run,
// so without the prospective term the first allocation
// itself always passed the 64 MiB cap (design §3.7: a
// configuration over the cap does not speculate from the
// start).
//
// Bundles lib/gpgpuSpeculation.ts with esbuild (the
// CAND43-SPEC-CORE test pattern) and pins:
//   1. the pure-module arithmetic — a prospective-only
//      overage stops, an exact-cap total passes (the cap
//      keeps the current '>' semantics), held + prospective
//      are summed, and omitting the 4th argument preserves
//      the previous behaviour;
//   2. the stop-reason priority — the latch and the
//      miss-rate cooldown still return before the cap;
//   3. the source pins for the wiring — the judgment line,
//      both pass accessors, and the scene's call site.
//
// Run from the project root:
//   node scripts/fix-spec-shadow-budget.test.mjs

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

const outDir = mkdtempSync(join(tmpdir(), 'fix-spec-shadow-budget-test-'));
const outfile = join(outDir, 'gpgpuSpeculation.mjs');
buildSync({
  entryPoints: ['lib/gpgpuSpeculation.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const spec = await import(pathToFileURL(outfile).href);
const {
  SpecPremiseMonitor,
  SPEC_IDLE_MIN_SAMPLES,
  SPEC_MISS_MIN_SAMPLES,
  SPEC_SHADOW_VRAM_CAP_BYTES,
} = spec;
const CAP = SPEC_SHADOW_VRAM_CAP_BYTES;

function warmedMonitor(idleMs) {
  const m = new SpecPremiseMonitor();
  for (let i = 0; i < SPEC_IDLE_MIN_SAMPLES; i += 1) m.observeFrame(idleMs, true);
  return m;
}

// --- 1. Prospective arithmetic ------------------------------
{
  const m = warmedMonitor(5);
  eq('prospective alone over cap stops', m.canSpeculate(1000, 0, 1, CAP + 1).reason, 'shadow-vram-cap');
  check('prospective exactly at cap passes', m.canSpeculate(1000, 0, 1, CAP).ok === true);
  check('held + prospective exactly at cap passes', m.canSpeculate(1000, CAP - 100, 1, 100).ok === true);
  eq('held + prospective one over cap stops', m.canSpeculate(1000, CAP - 100, 1, 101).reason, 'shadow-vram-cap');
  eq('omitted prospective keeps the old cap behaviour', m.canSpeculate(1000, CAP + 1, 1).reason, 'shadow-vram-cap');
  check('omitted prospective at cap passes', m.canSpeculate(1000, CAP, 1).ok === true);
}

// --- 2. Stop-reason priority ---------------------------------
{
  const m = warmedMonitor(5);
  m.latchOff('test-anomaly');
  eq('latch returns before the cap', m.canSpeculate(1000, 0, 1, CAP + 1).reason, 'latched:test-anomaly');
}
{
  const m = warmedMonitor(5);
  const t0 = 10000;
  for (let i = 0; i < SPEC_MISS_MIN_SAMPLES; i += 1) m.observeOutcome(false, t0);
  eq('cooldown returns before the cap', m.canSpeculate(t0, 0, 1, CAP + 1).reason, 'miss-rate-cooldown');
}

// --- 3. Source pins -------------------------------------------
const read = (p) => readFileSync(p, 'utf8');
const specSrc = read('lib/gpgpuSpeculation.ts');
check('judgment sums held + prospective', specSrc.includes('shadowBytes + prospectiveShadowBytes > SPEC_SHADOW_VRAM_CAP_BYTES'));
check('4th parameter defaults to 0', specSrc.includes('prospectiveShadowBytes = 0'));
const fbSrc = read('components/gpgpuAttrFeedbackPass.ts');
check('feedback accessor prices the shadow pair', fbSrc.includes('return this.specRts ? 0 : 2 * renderTargetBytes(this.rts[0]);'));
const dynSrc = read('components/gpgpuAttrDynPass.ts');
check('dyn accessor prices the shadow target', dynSrc.includes('return this.specRt ? 0 : renderTargetBytes(this.rt);'));
const sceneSrc = read('components/sceneGpgpuSystem.tsx');
check('scene passes the prospective bytes', sceneSrc.includes('monitor.canSpeculate(nowMs, shadowBytes, busyEstimate, prospectiveShadowBytes)'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
