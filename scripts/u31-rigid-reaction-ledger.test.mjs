// U3-1 stage 1 — T4 (consumption ledger).
// Design: materials/design-u3-1-20261221.md §4-4, §7 T4; judgments U-3, U-4, U-7;
// Astra bundle 1221c "消費・失効" boundary cases 2 / 3 / 4.
//
// Fixed here:
// - one generated record is consumed exactly once; a 0-substep frame
//   leaves it pending; the real stepRigidBodies return value drives
//   the commit (frames 0 → 0 → n substeps apply once);
// - expiry on solver rebuild, body-count mismatch, key off, replica
//   stacks, WebGPU, checkpoint restore, time reset, merge cap — each
//   counted under its own reason (never dropped silently);
// - generated = consumed + expired + pending holds after every
//   operation of a long deterministic random sequence, checked
//   against an independent per-seq model (no record consumed twice);
// - merged boxes count ORIGINAL records (U-3), including a box whose
//   non-zero sums cancel and zero-exchange records;
// - stale records do not survive a branch round trip (stacks / WebGPU).
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u31-rigid-reaction-ledger-')), 'bundle.mjs');
let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        createReactionLedger, pushReactionRecord, expireReactionLedger,
        takeReactionImpulse, commitReactionTake, reactionLedgerStats, REACTION_EXPIRE_REASONS,
        REACTION_MAX_MERGED_SOURCES,
      } from './lib/rigidParticleReaction.ts';
      export { createRigidSolver, stepRigidBodies, RIGID_SUBSTEP } from './lib/rigidBodies.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  createReactionLedger, pushReactionRecord, expireReactionLedger,
  takeReactionImpulse, commitReactionTake, reactionLedgerStats, REACTION_EXPIRE_REASONS,
  REACTION_MAX_MERGED_SOURCES,
  createRigidSolver, stepRigidBodies, RIGID_SUBSTEP,
} = lib;

const rec = (solver, B, vals, cnt) => ({ solver, bodyCount: B, sum: Float32Array.from(vals), count: Float32Array.from(cnt ?? Array.from({ length: B }, () => 1)) });
const balanced = (L) => reactionLedgerStats(L).balanced;

// ── basic: generate 1 → consume once ──────────────────────────
{
  const L = createReactionLedger();
  const S = {};
  const seq = pushReactionRecord(L, rec(S, 2, [1, 2, 3, 4, 5, 6]));
  check('T4: first record seq = 0, generated = 1, pending = 1', seq === 0 && L.generated === 1 && reactionLedgerStats(L).pending === 1);
  const take = takeReactionImpulse(L, S, 2);
  check('T4: take returns the pending sum as Float32 impulse', take.impulse && Array.from(take.impulse).join() === '1,2,3,4,5,6');
  check('T4: take does not consume', reactionLedgerStats(L).pending === 1 && L.consumed === 0);
  const n = commitReactionTake(L, take, 2);
  check('T4: commit with stepsRun 2 consumes 1 record', n === 1 && L.consumed === 1 && reactionLedgerStats(L).pending === 0);
  const n2 = commitReactionTake(L, take, 3);
  check('T4: committing the same take again consumes nothing (rejectedCommits 1)', n2 === 0 && L.consumed === 1 && L.rejectedCommits === 1);
  check('T4: nothing pending → next take impulse = null (legacy path)', takeReactionImpulse(L, S, 2).impulse === null);
  check('T4: balanced', balanced(L));
}

// ── zero-substep frames keep the record pending ───────────────
{
  const L = createReactionLedger();
  const S = {};
  pushReactionRecord(L, rec(S, 1, [0, -1, 0]));
  const t1 = takeReactionImpulse(L, S, 1);
  check('T4: stepsRun 0 → commit consumes 0, record stays pending', commitReactionTake(L, t1, 0) === 0 && reactionLedgerStats(L).pending === 1);
  const t2 = takeReactionImpulse(L, S, 1);
  check('T4: second 0-substep frame → still pending', commitReactionTake(L, t2, 0) === 0 && reactionLedgerStats(L).pending === 1);
  const t3 = takeReactionImpulse(L, S, 1);
  check('T4: the same box is offered again after 0-substep frames', t3.boxes.length === 1 && t3.boxes[0] === t1.boxes[0]);
  check('T4: then a 4-substep frame consumes it once', commitReactionTake(L, t3, 4) === 1 && L.consumed === 1 && reactionLedgerStats(L).pending === 0);
  check('T4: NaN / negative stepsRun never consume', (() => {
    pushReactionRecord(L, rec(S, 1, [0, 1, 0]));
    const t = takeReactionImpulse(L, S, 1);
    return commitReactionTake(L, t, NaN) === 0 && commitReactionTake(L, t, -1) === 0 && reactionLedgerStats(L).pending === 1;
  })());
  check('T4: balanced', balanced(L));
}

// ── integrated with the real rigid step (0 → 0 → n substeps) ──
{
  const cells = { assignment: new Int32Array(0), localOffsets: new Float32Array(0), centroids: new Float32Array([0, 50, 0]), radii: new Float32Array([2]), coreRadii: new Float32Array([2]), cellCounts: new Int32Array([10]), bodyCount: 1 };
  const OPTS = { gravityY: 0, floorEnabled: false, floorY: 0, bounceRadius: 1e6, restitution: 0.2, friction: 0.5, glueEnabled: false, glueStrength: 45 };
  const solver = createRigidSolver(cells, { glueEnabled: false, startSleeping: false });
  const L = createReactionLedger();
  // frame dts: two tiny frames (accumulator below one substep) then a normal frame
  const dts = [RIGID_SUBSTEP * 0.3, RIGID_SUBSTEP * 0.3, 1 / 60, 1 / 60, 1 / 60];
  const stepsLog = []; const velLog = [];
  let readbacks = 0;
  for (let f = 0; f < dts.length; f++) {
    const take = takeReactionImpulse(L, solver, solver.bodies.length);
    const steps = stepRigidBodies(solver, dts[f], { ...OPTS, externalImpulse: take.impulse });
    commitReactionTake(L, take, steps);
    stepsLog.push(steps); velLog.push(solver.bodies[0].vel[0]);
    // the particle passes ran this frame → one readback → one record (frame 0 only carries a non-zero sum)
    pushReactionRecord(L, rec(solver, 1, f === 0 ? [-0.5, 0, 0] : [0, 0, 0], [f === 0 ? 1 : 0]));
    readbacks += 1;
  }
  console.log(`  [T4-step] substeps per frame=${JSON.stringify(stepsLog)} vel.x per frame=${JSON.stringify(velLog)}`);
  const st = reactionLedgerStats(L);
  check('T4-step: frames 0 and 1 ran 0 substeps (frame 1 held the frame-0 record pending)', stepsLog[0] === 0 && stepsLog[1] === 0, JSON.stringify(stepsLog));
  const firstRun = stepsLog.findIndex((s) => s >= 1);
  check('T4-step: the frame-0 record is applied on the first frame that ran ≥ 1 substep, once: vel.x = 60·0.5/10 = 3',
    firstRun > 0 && velLog.slice(0, firstRun).every((v) => v === 0) && velLog.slice(firstRun).every((v) => v === 3), JSON.stringify(velLog));
  check('T4-step: generated = readbacks; consumed + pending = generated; balanced',
    st.generated === readbacks && st.consumed + st.pending === st.generated && st.balanced, JSON.stringify(st));
  check('T4-step: zero-exchange records are generated and counted', st.generated === 5);
}

// ── expiry, each reason counted separately ────────────────────
{
  const L = createReactionLedger();
  const A = {}; const B2 = {};
  const push = (s = A, n = 2) => pushReactionRecord(L, rec(s, n, Array.from({ length: n * 3 }, () => 1)));
  push(); push();
  // solver rebuild: a take for another solver expires the old generation
  const t = takeReactionImpulse(L, B2, 2);
  check('T4-expire solver: rebuild → 2 records expired (solver), take = null', L.expired.solver === 2 && t.impulse === null);
  push(B2, 2); push(B2, 3);
  takeReactionImpulse(L, B2, 3);
  check('T4-expire body-count: same solver, other body count → expired (body-count)', L.expired['body-count'] === 1 && reactionLedgerStats(L).pending === 1);
  for (const reason of ['key-off', 'replica-stacks', 'webgpu', 'checkpoint-restore', 'time-reset']) {
    push(B2, 3); push(B2, 3);
    const before = reactionLedgerStats(L).pending;
    const n = expireReactionLedger(L, reason);
    check(`T4-expire ${reason}: all pending (${before}) expired under '${reason}'`, n === before && L.expired[reason] === before && reactionLedgerStats(L).pending === 0, `${n} ${before} ${L.expired[reason]}`);
  }
  const st = reactionLedgerStats(L);
  console.log(`  [T4-expire] ${JSON.stringify(st)}`);
  check('T4-expire: generated = consumed + expired + pending', st.balanced && st.generated === 14 && st.expired === 14, JSON.stringify(st));
  check('T4-expire: every reason is a separate counter', REACTION_EXPIRE_REASONS.every((r) => typeof st.expiredByReason[r] === 'number'));
}

// ── branch round trip: no stale record reapplied (Astra 3) ────
{
  const L = createReactionLedger();
  const S = {};
  pushReactionRecord(L, rec(S, 1, [5, 5, 5]));
  // stacks turn on → runtime expires (the rigid step does not run there)
  expireReactionLedger(L, 'replica-stacks');
  // stacks off again, same solver → nothing stale
  check('T4-branch: after stacks round trip, take = null', takeReactionImpulse(L, S, 1).impulse === null);
  pushReactionRecord(L, rec(S, 1, [7, 7, 7]));
  expireReactionLedger(L, 'webgpu');
  check('T4-branch: after WebGPU round trip, take = null', takeReactionImpulse(L, S, 1).impulse === null);
  pushReactionRecord(L, rec(S, 1, [9, 9, 9]));
  expireReactionLedger(L, 'key-off');
  check('T4-branch: after key OFF→ON, take = null', takeReactionImpulse(L, S, 1).impulse === null);
  check('T4-branch: balanced', balanced(L));
}

// ── U-3 merge: paused frames, cap, cancelling sums ────────────
{
  const L = createReactionLedger({ maxMergedSources: 3 });
  const S = {};
  for (let i = 0; i < 5; i++) pushReactionRecord(L, rec(S, 1, [1, 0, 0]));
  const st = reactionLedgerStats(L);
  check('U-3 merge: one pending box per solver; 3 merged sources, 2 expired (cap)', st.pendingBoxes === 1 && st.pending === 3 && L.expired.cap === 2 && st.balanced, JSON.stringify(st));
  const t = takeReactionImpulse(L, S, 1);
  check('U-3 merge: box seq range 0..2, sum 3', t.boxes[0].seqFirst === 0 && t.boxes[0].seqLast === 2 && t.impulse[0] === 3);
  check('U-3 merge: one commit consumes 3 ORIGINAL records', commitReactionTake(L, t, 1) === 3 && L.consumed === 3);
  const L2 = createReactionLedger();
  pushReactionRecord(L2, rec(S, 1, [2, -1, 0]));
  pushReactionRecord(L2, rec(S, 1, [-2, 1, 0]));
  const t2 = takeReactionImpulse(L2, S, 1);
  check('U-3 cancelling: non-zero records summing to zero → impulse all zero, 2 sources', t2.impulse.every((x) => x === 0) && t2.boxes[0].sourceCount === 2);
  check('U-3 cancelling: consumed as 2 records', commitReactionTake(L2, t2, 1) === 2 && reactionLedgerStats(L2).balanced);
}

// ── long random sequence vs an independent per-seq model ──────
{
  function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const rnd = mulberry32(0x5eed);
  const L = createReactionLedger({ maxMergedSources: 6 });
  const solvers = [{}, {}, {}];
  let cur = solvers[0]; let B = 2;
  // model: seq → 'pending' | 'consumed' | 'expired'; boxes tracked via seqs per (solver,B)
  const model = new Map(); const modelBoxes = new Map(); // key → [seq...]
  const key = (s, b) => `${solvers.indexOf(s)}:${b}`;
  let imbalance = 0; let doubleConsume = 0; let mismatch = 0; const OPS = 5000;
  const opCount = { push: 0, step: 0, step0: 0, expire: 0, rebuild: 0, body: 0 };
  for (let i = 0; i < OPS; i++) {
    const r = rnd();
    if (r < 0.4) {
      opCount.push += 1;
      const seq = pushReactionRecord(L, rec(cur, B, Array.from({ length: B * 3 }, () => rnd() - 0.5)));
      const k = key(cur, B); const arr = modelBoxes.get(k) ?? [];
      if (arr.length + 1 > 6) model.set(seq, 'expired');
      else { arr.push(seq); modelBoxes.set(k, arr); model.set(seq, 'pending'); }
    } else if (r < 0.75) {
      const stepsRun = rnd() < 0.3 ? 0 : 1 + Math.floor(rnd() * 8);
      opCount[stepsRun ? 'step' : 'step0'] += 1;
      const t = takeReactionImpulse(L, cur, B);
      for (const [k, arr] of modelBoxes) {
        if (k !== key(cur, B)) { for (const s of arr) model.set(s, 'expired'); modelBoxes.delete(k); }
      }
      commitReactionTake(L, t, stepsRun);
      if (stepsRun >= 1) {
        const arr = modelBoxes.get(key(cur, B)) ?? [];
        for (const s of arr) { if (model.get(s) === 'consumed') doubleConsume += 1; model.set(s, 'consumed'); }
        modelBoxes.delete(key(cur, B));
      }
    } else if (r < 0.85) {
      opCount.expire += 1;
      const reason = ['key-off', 'replica-stacks', 'webgpu', 'checkpoint-restore', 'time-reset'][Math.floor(rnd() * 5)];
      expireReactionLedger(L, reason);
      for (const arr of modelBoxes.values()) for (const s of arr) model.set(s, 'expired');
      modelBoxes.clear();
    } else if (r < 0.95) {
      opCount.rebuild += 1; cur = solvers[Math.floor(rnd() * solvers.length)];
    } else {
      opCount.body += 1; B = 1 + Math.floor(rnd() * 3);
    }
    const st = reactionLedgerStats(L);
    if (!st.balanced) imbalance += 1;
    let mp = 0; let mc = 0; let me = 0;
    for (const v of model.values()) { if (v === 'pending') mp += 1; else if (v === 'consumed') mc += 1; else me += 1; }
    if (st.pending !== mp || st.consumed !== mc || st.expired !== me || st.generated !== model.size) mismatch += 1;
  }
  const st = reactionLedgerStats(L);
  console.log(`  [T4-random] ops=${OPS} ${JSON.stringify(opCount)} final=${JSON.stringify({ generated: st.generated, consumed: st.consumed, expired: st.expired, pending: st.pending, byReason: st.expiredByReason, rejectedCommits: st.rejectedCommits })}`);
  check(`T4-random: balanced after every one of ${OPS} operations`, imbalance === 0, `${imbalance}`);
  check('T4-random: ledger counts = independent per-seq model after every operation', mismatch === 0, `${mismatch}`);
  check('T4-random: no record consumed twice (model)', doubleConsume === 0);
  check('T4-random: every path exercised (consumed, expired by solver/body-count/cap/explicit, pending)',
    st.consumed > 0 && st.expiredByReason.solver > 0 && st.expiredByReason['body-count'] > 0 && st.expiredByReason.cap > 0 && st.expiredByReason['key-off'] > 0, JSON.stringify(st.expiredByReason));
}

// ── U-3 wiring (stage 3b): the decided cap reaches the product ─
{
  check('U-3: REACTION_MAX_MERGED_SOURCES is the decided 3,600', REACTION_MAX_MERGED_SOURCES === 3600, String(REACTION_MAX_MERGED_SOURCES));
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const creates = scene.match(/createReactionLedger\([^)]*\)/g) || [];
  check('U-3: the scene creates its ledger exactly once, with { maxMergedSources: REACTION_MAX_MERGED_SOURCES } (not argument-less = uncapped)',
    creates.length === 1 && creates[0] === 'createReactionLedger({ maxMergedSources: REACTION_MAX_MERGED_SOURCES })', JSON.stringify(creates));
  // behaviour at the product value: 3,600 merge, the 3,601st expires as 'cap'
  const L = createReactionLedger({ maxMergedSources: REACTION_MAX_MERGED_SOURCES });
  const S = {};
  for (let i = 0; i < 3600; i++) pushReactionRecord(L, rec(S, 1, [1, 0, 0], [1]));
  const st0 = reactionLedgerStats(L);
  check('U-3: 3,600 records (no substep in between) merge into one box, none expired', st0.pending === 3600 && st0.pendingBoxes === 1 && st0.expiredByReason.cap === 0, JSON.stringify(st0));
  pushReactionRecord(L, rec(S, 1, [1, 0, 0], [1]));
  const st1 = reactionLedgerStats(L);
  check('U-3: the 3,601st record is expired with reason cap (counted), the box keeps 3,600', st1.pending === 3600 && st1.expiredByReason.cap === 1 && st1.generated === 3601 && st1.balanced, JSON.stringify(st1));
  const take = takeReactionImpulse(L, S, 1);
  check('U-3: the capped box fires its 3,600 sources once (sum = 3600)', take.impulse && take.impulse[0] === 3600, String(take.impulse && take.impulse[0]));
  commitReactionTake(L, take, 1);
  const st2 = reactionLedgerStats(L);
  check('U-3: after the take, generated = consumed + expired (3,601 = 3,600 + 1)', st2.consumed === 3600 && st2.expired === 1 && st2.pending === 0 && st2.balanced, JSON.stringify(st2));
  const Lfree = createReactionLedger();
  for (let i = 0; i < 3601; i++) pushReactionRecord(Lfree, rec(S, 1, [1, 0, 0], [1]));
  check('U-3 contrast: the argument-less ledger (the pre-fix wiring) never caps', reactionLedgerStats(Lfree).expiredByReason.cap === 0 && reactionLedgerStats(Lfree).pending === 3601);
}

console.log(`\nu31-rigid-reaction-ledger: ${checks - failures}/${checks} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
