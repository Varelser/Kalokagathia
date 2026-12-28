// FIX-SEED-CLEANUP-UNREGISTER dedicated test.
//
// The main seed effect in components/useGpgpuRuntime.ts
// registers 19 fixed accounting ids in lib/gpuStateAccounting.ts
// (CAND43-PREMISE-ACCOUNTING M1: main / sort / aux / ww / fluid
// / flip roles), but its cleanup disposed the 23 render targets
// without unregistering a single one. Registration replaces on
// re-seed, so readings taken while the effect lives were right —
// but after the final unmount the 19 entries stayed behind as
// ghosts (up to one full mount's worth of bytes, ~60 MiB at
// texSize 512) in a registry whose design rule is that a missing
// entry may only ever UNDERcount. The fix unregisters every
// registered role in the seed cleanup, next to the dispose of
// the targets it names; the cleanup also runs before a re-seed,
// and the body re-registers every role unconditionally, so the
// unregister -> re-register sequence is safe.
//
// This test pins:
//   1. the source shape — the seed registration block registers
//      exactly the 19 expected roles, the seed cleanup (the
//      return () => {...} of the same effect, bounded by its
//      dependency list) unregisters exactly that set, the
//      disposes are still there, and the registration comment no
//      longer claims no unregister is needed;
//   2. the behaviour against the real registry (bundled with
//      esbuild, the CAND43-PREMISE-ACCOUNTING test pattern):
//      the product-shaped registration (texSize 512 targets at
//      512*512*16 B, fluid / flip grids at 64*64*16 B) reads
//      19 entries / 63,176,704 B with the expected category
//      split; applying the cleanup's own unregister list (taken
//      from the source, not restated here) returns the snapshot
//      to 0 entries / 0 B — no ghost; a re-seed after the
//      cleanup reads correctly again, and a second cleanup
//      empties it again.
//
// Run from the project root:
//   node scripts/fix-seed-cleanup-unregister.test.mjs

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

// ----------------------------------------------------------------
// 1. Source shape
// ----------------------------------------------------------------
const src = readFileSync('components/useGpgpuRuntime.ts', 'utf8');

const regStart = src.indexOf("CAND43-PREMISE-ACCOUNTING (M1): declare this effect's state");
check('seed M1 registration block found', regStart >= 0);
const regEnd = src.indexOf('const fluidInitData', regStart);
check('registration block end found', regEnd > regStart);
const regBlock = src.slice(regStart, regEnd);
const registered = [...regBlock.matchAll(/registerGpuState\('([^']+)',\s*'([^']+)'/g)]
  .map((m) => ({ id: m[1], category: m[2] }));

const EXPECTED_IDS = [
  'main:posA', 'main:posB', 'main:velA', 'main:velB', 'main:prevPos',
  'birthTag:a', 'birthTag:b', 'seed:initPos', 'seed:spawnOrder',
  'sort:a', 'sort:b',
  'aux:posA', 'aux:posB', 'aux:velA', 'aux:velB',
  'ww:posA', 'ww:posB', 'ww:velA', 'ww:velB',
  'wws:posA', 'wws:posB', 'wws:velA', 'wws:velB',
  'wwm:posA', 'wwm:posB', 'wwm:velA', 'wwm:velB',
  'wwb:posA', 'wwb:posB', 'wwb:velA', 'wwb:velB',
  'wwr:posA', 'wwr:posB', 'wwr:velA', 'wwr:velB',
  'fluid:a', 'fluid:b', 'flip:transfer', 'flip:pressure',
];
eq('seed registers exactly 39 roles', registered.length, 39); // 39 = 35 + 4 (U4-3a2 birth tag pair, initial positions, spawn order, 2026-12-26); 35 = 27 + 8 (U4-5 whitewater groups pools wwb/wwr, 2026-12-22); 27 = 19 + 8 (#465 whitewater separation pools wws/wwm, 2026-12-21)
check(
  'registered ids are the expected 19',
  EXPECTED_IDS.every((id) => registered.some((r) => r.id === id)),
);
const catCount = (c) => registered.filter((r) => r.category === c).length;
eq('position roles', catCount('position'), 15);
eq('velocity roles', catCount('velocity'), 14);
eq('sort roles', catCount('sort'), 2);
eq('field roles', catCount('field'), 2);
eq('grid roles', catCount('grid'), 2);
eq('solver-state roles', catCount('solver-state'), 2);
eq('static-input roles', catCount('static-input'), 2);

// The seed cleanup is the return () => {...} of the same effect;
// bound the region by the effect's dependency list.
const cleanupStart = src.indexOf('return () => {', regEnd);
check('seed cleanup found', cleanupStart > regEnd);
const cleanupEnd = src.indexOf('gpuRecoveryNonce]);', cleanupStart);
check('seed effect dependency list found', cleanupEnd > cleanupStart);
const cleanup = src.slice(cleanupStart, cleanupEnd);
const unregistered = [...cleanup.matchAll(/unregisterGpuState\('([^']+)'\)/g)].map((m) => m[1]);

eq('cleanup unregisters exactly 39 roles', unregistered.length, 39);
check(
  'cleanup unregisters every registered role',
  EXPECTED_IDS.every((id) => unregistered.includes(id)),
);
check(
  'cleanup unregisters nothing the seed did not register',
  unregistered.every((id) => EXPECTED_IDS.includes(id)),
);
check('cleanup still disposes the sort targets', cleanup.includes('sortRTARef.current?.dispose()'));
check('cleanup still disposes the fluid targets', cleanup.includes('fluidRTARef.current?.dispose()'));
check('cleanup still disposes the flip targets', cleanup.includes('flipPressureRTRef.current?.dispose()'));
check(
  'registration comment no longer claims no unregister is needed',
  !regBlock.replace(/\/\//g, ' ').replace(/\s+/g, ' ').includes('no unregister is needed here'),
);

// ----------------------------------------------------------------
// 2. Behaviour against the real registry
// ----------------------------------------------------------------
const outDir = mkdtempSync(join(tmpdir(), 'fix-seed-cleanup-test-'));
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
  getGpuStateAccountingSnapshot,
  registerGpuState,
  resetGpuStateAccounting,
  unregisterGpuState,
} = acct;

// Product-shaped byte model: the main / sort / aux / ww targets
// are texSize textures (512 here, RGBA float = 16 B/texel); the
// fluid and flip grids are FLUID_SIZE (64) textures.
const TEX_BYTES = 512 * 512 * 16; // 4,194,304
const GRID_BYTES = 64 * 64 * 16; // 65,536
const bytesFor = (id) => (id.startsWith('fluid:') || id.startsWith('flip:') ? GRID_BYTES : TEX_BYTES);
const seedRegisterAll = () => {
  for (const r of registered) registerGpuState(r.id, r.category, bytesFor(r.id));
};
const seedCleanupAll = () => {
  for (const id of unregistered) unregisterGpuState(id);
};

resetGpuStateAccounting();
seedRegisterAll();
let snap = getGpuStateAccountingSnapshot();
eq('mounted: entries', snap.entries, 39);
eq('mounted: totalBytes', snap.totalBytes, 147062784);
eq('mounted: evolvingBytes', snap.evolvingBytes, 138674176); // total minus the two static-input textures
eq('mounted: position bytes', snap.byCategory.position, 15 * TEX_BYTES);
eq('mounted: velocity bytes', snap.byCategory.velocity, 14 * TEX_BYTES);
eq('mounted: sort bytes', snap.byCategory.sort, 2 * TEX_BYTES);
eq('mounted: field bytes', snap.byCategory.field, 2 * GRID_BYTES);
eq('mounted: grid bytes', snap.byCategory.grid, 2 * GRID_BYTES);
eq('mounted: solver-state bytes', snap.byCategory['solver-state'], 2 * TEX_BYTES);
eq('mounted: static-input bytes', snap.byCategory['static-input'], 2 * TEX_BYTES);

seedCleanupAll();
snap = getGpuStateAccountingSnapshot();
eq('after unmount cleanup: entries', snap.entries, 0);
eq('after unmount cleanup: totalBytes (no ghost)', snap.totalBytes, 0);

seedRegisterAll();
snap = getGpuStateAccountingSnapshot();
eq('re-seeded: entries', snap.entries, 39);
eq('re-seeded: totalBytes', snap.totalBytes, 147062784);

seedCleanupAll();
snap = getGpuStateAccountingSnapshot();
eq('second cleanup: entries', snap.entries, 0);
eq('second cleanup: totalBytes', snap.totalBytes, 0);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
