// shape-registry-b.test.mjs — SHAPE-REGISTRY-B (#441,
// candidate 1): the dedicated entity-form shape store
// (lib/shapeRegistryBStore.ts) and its window contract
// (lib/shapeRegistryBWindow.ts). Pins the storage rules
// fixed by registration #441:
//   - protected payloads (referenced old versions,
//     non-regenerable originals, pinned / editing entities)
//     are never deleted;
//   - reclaim takes only unreferenced, regeneration-
//     verified payloads, LRU first, toward the low
//     watermark, and only above the high watermark
//     (high = Q - R);
//   - when protected bytes exceed the low watermark,
//     additions that do not fit are HELD, not forced;
//   - admission is occupied + secured reservations +
//     increment <= Q, with no double counting;
//   - a new version is visible only at commit; an
//     interruption before commit leaves the old version
//     readable and the staged remnant is swept as an
//     orphan;
//   - B is separated from registry A: the store module
//     has no config / A-surface dependency, registers no
//     keys, and is not wired into the app (inactive).
// The 16 MiB total / 4 MiB single figures below are TEST
// POINTS only (registration #441), not product defaults.
// Run from the project root. On a tree without the B
// modules this fails at bundle time (discrimination).
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const entry = 'scripts/.shape-registry-b-entry.ts';
writeFileSync(entry, `
export {
  ShapeRegistryBStore, shapeRegistryBDigest,
} from '${process.cwd()}/lib/shapeRegistryBStore';
export {
  buildShapeRegistryBWindowAccounting, buildShapeRegistryBWindowEntries,
  isShapeRegistryBWindowHostMessage, isShapeRegistryBWindowClientMessage,
  SHAPE_REGISTRY_B_WINDOW_MESSAGE_PREFIX,
} from '${process.cwd()}/lib/shapeRegistryBWindow';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: 'scripts/.shape-registry-b-bundle.mjs' });
const M = await import('./.shape-registry-b-bundle.mjs');

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass += 1; } else { fail += 1; console.log('FAIL:', label); } };

const MiB = 1024 * 1024;
const KiB = 1024;
// Deterministic payload bytes (same LCG family as the
// measurement harness).
function payloadFor(seed, n) {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; out[i] = (s >>> 24) & 0xff; }
  return out;
}
const recipeOf = (seed, n) => `${seed}:${n}`;
const regenerate = (recipe) => {
  const [seed, n] = recipe.split(':').map(Number);
  return payloadFor(seed, n);
};
const regenOpts = (seed, n) => ({ regenerable: true, recipe: recipeOf(seed, n) });
// Test-point capacity (16 MiB / 4 MiB are test points only).
const capTestPoints = { totalBytes: 16 * MiB, singleBytes: 4 * MiB, reserveBytes: 1 * MiB, lowWatermarkBytes: 8 * MiB };
// Small capacity for rule scenarios: Q 1 MiB, high 768 KiB, low 384 KiB.
const capSmall = { totalBytes: 1 * MiB, singleBytes: 512 * KiB, reserveBytes: 256 * KiB, lowWatermarkBytes: 384 * KiB };

// --- basics: put / version switch / old version readable -----------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const p1 = payloadFor(11, 100 * KiB);
  const p2 = payloadFor(12, 120 * KiB);
  const r1 = await st.put('alpha', p1);
  ok(r1.ok && r1.version === 1, 'basic: first put commits version 1');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('alpha')) === M.shapeRegistryBDigest(p1), 'basic: current payload matches');
  const r2 = await st.put('alpha', p2);
  ok(r2.ok && r2.version === 2, 'basic: update commits version 2');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('alpha')) === M.shapeRegistryBDigest(p2), 'basic: current switched to v2');
  ok(M.shapeRegistryBDigest(st.getVersionPayload('alpha', 1)) === M.shapeRegistryBDigest(p1), 'basic: old version still readable');
  const d = st.describe('alpha');
  ok(d && d.current === 2 && d.versions.length === 2, 'basic: describe shows both versions');
  ok(st.describe('missing') === null && st.getCurrentPayload('missing') === null, 'basic: unknown entity reads as null');
}

// --- single-payload cap at the 4 MiB test point --------------------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const at = await st.put('at-cap', payloadFor(21, 4 * MiB));
  ok(at.ok, 'single cap: exactly 4 MiB (test point) is accepted');
  const over = await st.put('over-cap', payloadFor(22, 4 * MiB + 1));
  ok(!over.ok && over.reason === 'single-over', 'single cap: 4 MiB + 1 is single-over');
  ok(st.describe('over-cap') === null, 'single cap: rejected payload leaves no entity');
  const stagedOver = st.stagePut('over-cap-2', payloadFor(23, 4 * MiB + 1));
  ok(!stagedOver.ok && stagedOver.reason === 'single-over', 'single cap: stagePut enforces the same cap');
}

// --- total capacity: reclaim makes room, then held ------------------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  await st.put('e1', payloadFor(31, 4 * MiB));
  await st.put('e2', payloadFor(32, 4 * MiB));
  await st.put('e3', payloadFor(33, 4 * MiB));
  const p4 = payloadFor(34, 4 * MiB);
  await st.put('e4', p4, regenOpts(34, 4 * MiB));
  ok(await st.verifyRegenerable('e4', 1, regenerate), 'total: e4 regeneration verified');
  ok(st.accounting().occupiedBytes === 16 * MiB, 'total: store filled to the 16 MiB test point');
  const p5 = payloadFor(35, 1 * MiB);
  const r5 = await st.put('e5', p5, regenOpts(35, 1 * MiB));
  ok(r5.ok, 'total: addition admitted after reclaiming the one eligible payload');
  ok(st.describe('e4').versions[0].payloadPresent === false, 'total: eligible payload was reclaimed to make room');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('e5')) === M.shapeRegistryBDigest(p5), 'total: new payload readable');
  const r6 = await st.put('e6', payloadFor(36, 4 * MiB));
  ok(!r6.ok && r6.reason === 'held', 'total: with everything else protected, the next addition is held');
  ok(r6.protectedBytes === 12 * MiB && r6.reclaimableBytes === 0, 'total: held result reports protected / reclaimable bytes');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('e1')) === M.shapeRegistryBDigest(payloadFor(31, 4 * MiB)), 'total: protected payloads untouched');
}

// --- referenced old version is protected; unreferenced + verified is reclaimed ---
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const v1 = payloadFor(41, 100 * KiB);
  await st.put('doc-shape', v1, regenOpts(41, 100 * KiB));
  ok(await st.verifyRegenerable('doc-shape', 1, regenerate), 'refs: v1 regeneration verified');
  ok(st.addRef('doc-shape', 1, 'docA'), 'refs: reference registered');
  await st.put('doc-shape', payloadFor(42, 100 * KiB));
  await st.put('cache-a', payloadFor(43, 300 * KiB), regenOpts(43, 300 * KiB));
  await st.verifyRegenerable('cache-a', 1, regenerate);
  await st.put('cache-b', payloadFor(44, 300 * KiB), regenOpts(44, 300 * KiB));
  await st.verifyRegenerable('cache-b', 1, regenerate);
  // Occupancy crossed the high watermark during the puts;
  // the sweep may only take unreferenced + verified payloads.
  ok(st.getVersionPayload('doc-shape', 1) !== null, 'refs: referenced old version survives the sweep');
  ok(st.getVersionPayload('doc-shape', 2) !== null, 'refs: current version survives the sweep');
  ok(st.describe('cache-a').versions[0].payloadPresent === false, 'refs: unreferenced verified payload was reclaimed');
  // Dropping the reference makes the old version reclaimable.
  ok(st.dropRef('doc-shape', 1, 'docA'), 'refs: reference dropped');
  await st.restorePayload('cache-a', 1, payloadFor(43, 300 * KiB));
  await st.put('cache-c', payloadFor(45, 300 * KiB), regenOpts(45, 300 * KiB));
  ok(st.getVersionPayload('doc-shape', 1) === null, 'refs: after the drop, the old version is reclaimed under pressure');
  const vers = st.describe('doc-shape').versions.map((v) => v.version);
  ok(vers.length === 1 && vers[0] === 2, 'refs: reclaimed old version record is gone, current remains');
}

// --- non-regenerable originals are never reclaimed -------------------------------
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const v1 = payloadFor(51, 100 * KiB);
  await st.put('orig', v1); // not regenerable: an original
  await st.put('orig', payloadFor(52, 100 * KiB));
  await st.put('filler', payloadFor(53, 500 * KiB));
  st.setPinned('filler', true);
  await st.put('filler-2', payloadFor(54, 100 * KiB));
  st.setPinned('filler-2', true);
  const rec = await st.reclaim();
  ok(rec.freedBytes === 0, 'originals: reclaim frees nothing when only protected data is above the line');
  ok(M.shapeRegistryBDigest(st.getVersionPayload('orig', 1)) === M.shapeRegistryBDigest(v1), 'originals: unreferenced non-regenerable old version is kept');
  ok(st.accounting().protectedBytes >= 200 * KiB, 'originals: non-regenerable payloads count as protected');
}

// --- unverified regenerable payloads are not reclaimable --------------------------
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const v1 = payloadFor(61, 100 * KiB);
  await st.put('u', v1, regenOpts(61, 100 * KiB)); // regenerable but NOT verified
  await st.put('u', payloadFor(62, 100 * KiB));
  await st.put('pin-a', payloadFor(63, 500 * KiB));
  st.setPinned('pin-a', true);
  await st.put('pin-b', payloadFor(64, 100 * KiB));
  st.setPinned('pin-b', true);
  // Occupancy is above the high watermark; the sweep already
  // ran during the puts and must have left the unverified
  // payload alone.
  ok(st.getVersionPayload('u', 1) !== null, 'unverified: regenerable-but-unverified payload is not reclaimed');
  const bad = await st.verifyRegenerable('u', 1, () => payloadFor(999, 100 * KiB));
  ok(bad === false, 'unverified: mismatched regeneration does not verify');
  ok(st.getVersionPayload('u', 1) !== null, 'unverified: still present after failed verification');
  const good = await st.verifyRegenerable('u', 1, regenerate);
  ok(good === true, 'unverified: matching regeneration verifies');
  const rec = await st.reclaim();
  ok(rec.freedBytes === 100 * KiB && st.getVersionPayload('u', 1) === null, 'unverified: once verified, the payload is reclaimable');
}

// --- watermarks: high = Q - R; reclaim only above high, stops at low --------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const a = st.accounting();
  ok(a.highWatermarkBytes === 16 * MiB - 1 * MiB, 'watermark: high watermark is Q - R');
  ok(a.lowWatermarkBytes === 8 * MiB, 'watermark: low watermark is the host-supplied target');
  const small = new M.ShapeRegistryBStore(capSmall);
  await small.put('stay', payloadFor(71, 300 * KiB), regenOpts(71, 300 * KiB));
  await small.verifyRegenerable('stay', 1, regenerate);
  const rec0 = await small.reclaim();
  ok(rec0.freedBytes === 0 && small.getCurrentPayload('stay') !== null, 'watermark: no reclaim at or below the high watermark');
}

// --- protected over the low watermark: additions are held, nothing is cut ---------
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const p1 = payloadFor(81, 300 * KiB);
  const p2 = payloadFor(82, 300 * KiB);
  await st.put('p1', p1);
  st.setPinned('p1', true);
  await st.put('p2', p2);
  st.setPinned('p2', true);
  ok(st.accounting().protectedBytes === 600 * KiB, 'held: protected bytes exceed the low watermark (384 KiB)');
  const r = await st.put('new', payloadFor(83, 500 * KiB));
  ok(!r.ok && r.reason === 'held', 'held: addition that does not fit is held');
  ok(r.neededBytes === 500 * KiB && r.reclaimableBytes === 0 && r.protectedBytes === 600 * KiB, 'held: result reports needed / reclaimable / protected');
  ok(st.describe('new') === null, 'held: held addition leaves no entity');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('p1')) === M.shapeRegistryBDigest(p1)
    && M.shapeRegistryBDigest(st.getCurrentPayload('p2')) === M.shapeRegistryBDigest(p2), 'held: protected payloads byte-identical after the held attempt');
}

// --- reservations: no double counting ----------------------------------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const res = st.reserve('window-1', 13 * MiB);
  ok(res.ok, 'reserve: reservation within Q is granted');
  ok(st.accounting().reservedBytes === 13 * MiB, 'reserve: reserved bytes are accounted separately from occupied');
  const blocked = await st.put('a', payloadFor(91, 4 * MiB));
  ok(!blocked.ok && blocked.reason === 'held', 'reserve: an unreserved write that would break occupied + reserved + increment <= Q is held');
  const charged = await st.put('a', payloadFor(91, 4 * MiB), { reservationId: res.reservationId });
  ok(charged.ok, 'reserve: a write charged against its reservation is admitted');
  const acc = st.accounting();
  ok(acc.reservedBytes === 0 && acc.occupiedBytes === 4 * MiB, 'reserve: consumed reservation is not double counted');
  const tooBig = st.reserve('window-2', 13 * MiB);
  ok(!tooBig.ok, 'reserve: a reservation that would break the formula is refused');
  const res2 = st.reserve('window-2', 12 * MiB);
  ok(res2.ok && st.accounting().reservedBytes === 12 * MiB, 'reserve: reservation up to the formula limit is granted');
  ok(st.releaseReservation(res2.reservationId) && st.accounting().reservedBytes === 0, 'reserve: release frees the secured bytes');
}

// --- interruption: staged write aborted, old version readable, orphan swept --------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const v1 = payloadFor(101, 100 * KiB);
  await st.put('victim', v1);
  const staged = st.stagePut('victim', payloadFor(102, 240 * KiB));
  ok(staged.ok, 'abort: staging succeeds');
  ok(st.abortStaged(staged.stageId) === true, 'abort: abort marks the staged write');
  ok(M.shapeRegistryBDigest(st.getCurrentPayload('victim')) === M.shapeRegistryBDigest(v1), 'abort: old version stays readable after the interruption');
  ok(st.describe('victim').current === 1, 'abort: current pointer never switched');
  ok(st.accounting().orphanBytes === 240 * KiB, 'abort: the staged remnant is accounted as an orphan');
  const committed = await st.commitStaged(staged.stageId);
  ok(!committed.ok, 'abort: an aborted stage can no longer commit');
  const swept = st.cleanupOrphans();
  ok(swept.count === 1 && swept.freedBytes === 240 * KiB, 'orphan: cleanup sweeps the remnant and reports the freed bytes');
  ok(st.accounting().orphanBytes === 0 && st.accounting().stagedBytes === 0, 'orphan: staging area is empty after cleanup');
  const staged2 = st.stagePut('victim', payloadFor(103, 130 * KiB));
  const committed2 = await st.commitStaged(staged2.stageId);
  ok(committed2.ok && committed2.version === 2, 'abort: a later staged write still commits and switches the version');
  ok(M.shapeRegistryBDigest(st.getVersionPayload('victim', 1)) === M.shapeRegistryBDigest(v1), 'abort: v1 remains readable after v2 commits');
}

// --- commit-time admission: staged bytes alone do not guarantee a commit ------------
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const s1 = st.stagePut('s1', payloadFor(111, 400 * KiB));
  const s2 = st.stagePut('s2', payloadFor(112, 400 * KiB));
  const s3 = st.stagePut('s3', payloadFor(113, 400 * KiB));
  ok(s1.ok && s2.ok && s3.ok, 'commit-admission: three stages fit the single cap');
  const c1 = await st.commitStaged(s1.stageId);
  ok(!c1.ok && c1.reason === 'held', 'commit-admission: commit is held while staged occupancy alone exceeds Q');
  st.abortStaged(s2.stageId);
  st.abortStaged(s3.stageId);
  st.cleanupOrphans();
  const c1b = await st.commitStaged(s1.stageId);
  ok(c1b.ok && c1b.version === 1, 'commit-admission: after the orphans are swept, the same stage commits');
}

// --- reclaimed current payload: metadata stays, restore brings it back ----------------
{
  const st = new M.ShapeRegistryBStore(capSmall);
  const p = payloadFor(121, 200 * KiB);
  await st.put('gone', p, regenOpts(121, 200 * KiB));
  await st.verifyRegenerable('gone', 1, regenerate);
  await st.put('filler', payloadFor(122, 500 * KiB));
  st.setPinned('filler', true);
  await st.put('filler-2', payloadFor(123, 200 * KiB));
  st.setPinned('filler-2', true);
  ok(st.getCurrentPayload('gone') === null, 'restore: reclaimed current payload no longer reads');
  const info = st.describe('gone');
  ok(info && info.versions[0].payloadPresent === false && info.versions[0].regenerable, 'restore: metadata and recipe survive the reclaim');
  const badRestore = await st.restorePayload('gone', 1, payloadFor(999, 200 * KiB));
  ok(badRestore === false && st.getCurrentPayload('gone') === null, 'restore: digest-mismatched bytes are refused');
  const goodRestore = await st.restorePayload('gone', 1, p);
  ok(goodRestore === true && M.shapeRegistryBDigest(st.getCurrentPayload('gone')) === M.shapeRegistryBDigest(p), 'restore: regenerated bytes restore the payload');
}

// --- LRU: the least recently used eligible payload goes first --------------------------
{
  // Low watermark just below the high watermark, so one
  // eviction ends the sweep and the victim is observable.
  const capLru = { totalBytes: 1 * MiB, singleBytes: 512 * KiB, reserveBytes: 256 * KiB, lowWatermarkBytes: 700 * KiB };
  const st = new M.ShapeRegistryBStore(capLru);
  for (const [id, seed] of [['e1', 131], ['e2', 132], ['e3', 133]]) {
    await st.put(id, payloadFor(seed, 200 * KiB), regenOpts(seed, 200 * KiB));
    await st.verifyRegenerable(id, 1, regenerate);
  }
  st.getCurrentPayload('e2'); // e2 is now the most recently used of the three
  await st.put('filler', payloadFor(134, 300 * KiB), regenOpts(134, 300 * KiB));
  ok(st.getCurrentPayload('e1') === null, 'lru: least recently used payload is reclaimed first');
  ok(st.getCurrentPayload('e3') !== null && st.getCurrentPayload('e2') !== null, 'lru: more recently used payloads survive');
}

// --- snapshot / restore: restart keeps payloads, refs and protection -------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  const p1 = payloadFor(141, 100 * KiB);
  const p2 = payloadFor(142, 100 * KiB);
  await st.put('doc-shape', p1, regenOpts(141, 100 * KiB));
  st.addRef('doc-shape', 1, 'docA');
  await st.put('doc-shape', p2);
  await st.put('plain', payloadFor(143, 50 * KiB));
  st.setPinned('plain', true);
  const before = st.accounting();
  const restored = M.ShapeRegistryBStore.fromSnapshot(st.snapshot());
  const after = restored.accounting();
  ok(after.occupiedBytes === before.occupiedBytes && after.protectedBytes === before.protectedBytes
    && after.entityCount === before.entityCount && after.versionCount === before.versionCount, 'snapshot: accounting survives the restart');
  ok(M.shapeRegistryBDigest(restored.getVersionPayload('doc-shape', 1)) === M.shapeRegistryBDigest(p1), 'snapshot: referenced old version restored byte-identical');
  ok(M.shapeRegistryBDigest(restored.getCurrentPayload('doc-shape')) === M.shapeRegistryBDigest(p2), 'snapshot: current version restored');
  const info = restored.describe('doc-shape');
  ok(info.versions[0].refs.length === 1 && info.versions[0].protected === true, 'snapshot: references and protection survive the restart');
  ok(restored.describe('plain').pinned === true, 'snapshot: pins survive the restart');
}

// --- window contract: B accounting hosted in A's window, read-only ----------------------
{
  const st = new M.ShapeRegistryBStore(capTestPoints);
  await st.put('alpha', payloadFor(151, 100 * KiB));
  const acc = M.buildShapeRegistryBWindowAccounting(st);
  ok(acc.occupiedBytes === 100 * KiB && acc.totalBytes === 16 * MiB && acc.highWatermarkBytes === 15 * MiB, 'window: accounting projection matches the store');
  const entries = M.buildShapeRegistryBWindowEntries(st);
  ok(entries.length === 1 && entries[0].id === 'alpha' && entries[0].current === 1, 'window: entries projection lists the entity');
  ok(M.SHAPE_REGISTRY_B_WINDOW_MESSAGE_PREFIX === 'shape-registry-b-', 'window: message prefix is B-specific');
  ok(M.isShapeRegistryBWindowHostMessage({ type: 'shape-registry-b-summary', sessionId: 's1', accounting: acc, entities: entries }), 'window: host summary message passes the guard');
  ok(M.isShapeRegistryBWindowClientMessage({ type: 'shape-registry-b-refresh', sessionId: 's1' }), 'window: client refresh message passes the guard');
  ok(!M.isShapeRegistryBWindowClientMessage({ type: 'shape-registry-b-summary', sessionId: 's1' }), 'window: client cannot send the host message type');
  ok(!M.isShapeRegistryBWindowHostMessage({ type: 'shape-graph-asset-window-slice', sessionId: 's1' }), 'window: A window messages do not pass the B guard (separation)');
  ok(!M.isShapeRegistryBWindowClientMessage({ type: 'shape-registry-b-refresh' }), 'window: a message without a session id is rejected');
  ok(!M.isShapeRegistryBWindowClientMessage(null) && !M.isShapeRegistryBWindowHostMessage('x'), 'window: non-objects are rejected');
}

// --- source shape: separation from A and inactive by default ------------------------------
{
  const storeSrc = readFileSync('lib/shapeRegistryBStore.ts', 'utf8');
  ok(!storeSrc.includes('ParticleConfig') && !/from\s+['"][^'"]*(gpgpuShapeGraph|shapeGraphAssetWindow|types)['"]/.test(storeSrc), 'source: the B store imports nothing from the config / registry-A surface');
  ok(!storeSrc.includes('16777216') && !storeSrc.includes('4194304'), 'source: no test-point capacity is baked into the module as a product default');
  const gate = readFileSync('components/AppModeGate.tsx', 'utf8');
  ok(!gate.includes('shapeRegistryB'), 'source: the B modules are not wired into the app gate (inactive by default)');
  const app = readFileSync('App.tsx', 'utf8');
  ok(!app.includes('shapeRegistryB'), 'source: the B modules are not wired into the app root');
}

console.log(`shape-registry-b: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
