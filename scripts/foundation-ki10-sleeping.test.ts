/**
 * Tests for the Ki-10 particle Sleeping core (isolated).
 * Run: ../run-tests.sh  (esbuild bundle + node)
 *
 * Cases required by the slice brief:
 *   (1) a resting particle group falls asleep
 *   (2) a disturbance wakes only the affected area
 *   (3) sleeping particles never move on their own
 *       (positions bitwise unchanged while asleep)
 *   (4) threshold boundary behaviour
 * Plus the remaining wake paths and bookkeeping:
 *   (5) wake-by-force, (6) boundary change, (7) support loss,
 *   (8) skip bookkeeping (mask / awake list / counts),
 *   (9) snapshot / restore.
 */
import {
  ParticleSleepManager, buildNeighboursBruteForce,
  type NeighbourList,
} from '../lib/particleSleeping.ts';

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures++;
}
const DT = 1 / 60;

function runSteps(m: ParticleSleepManager, vel: Float32Array, steps: number, extra?: object): void {
  for (let s = 0; s < steps; s++) m.step({ dt: DT, velocities: vel, ...(extra ?? {}) });
}

/* ---------- (1) resting group falls asleep ---------- */
{
  const n = 32;
  const m = new ParticleSleepManager(n);
  const vel = new Float32Array(n * 3); // all zero = perfectly calm
  runSteps(m, vel, 29); // 29/60 s < 0.5 s delay
  check('(1) not yet asleep before delay', m.sleepingCount === 0, `sleeping=${m.sleepingCount} after 29 steps`);
  runSteps(m, vel, 2); // 31/60 s > 0.5 s
  check('(1) whole group asleep after delay', m.sleepingCount === n, `sleeping=${m.sleepingCount}/${n}`);
  check('(1) awake list empty', m.awakeCount === 0, `awake=${m.awakeCount}`);
}

/* ---------- (2) disturbance wakes only its area ---------- */
{
  // Cluster A: 4 particles in a row, spacing 1 (neighbour radius 1.5).
  // Cluster B: 4 particles far away, mutually neighbouring, all calm.
  const pos = new Float32Array([
    0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0,
    100, 0, 0, 101, 0, 0, 100, 1, 0, 101, 1, 0,
  ]);
  const n = 8;
  const nb: NeighbourList = buildNeighboursBruteForce(pos, n, 1.5);
  const m = new ParticleSleepManager(n);
  const vel = new Float32Array(n * 3);
  runSteps(m, vel, 40); // everyone asleep (no neighbour input while settling)
  check('(2) setup: all asleep', m.sleepingCount === n, `sleeping=${m.sleepingCount}/${n}`);

  // Impact lands on particle 0: would-be deltaV above the wake threshold.
  const r1 = m.step({ dt: DT, velocities: vel, neighbours: nb, impulses: [{ index: 0, deltaV: 10 }] });
  check('(2) impact wakes its target only', r1.woke === 1 && m.isSleeping(1) && m.isSleeping(4),
    `woke=${r1.woke}, p1 sleeping=${m.isSleeping(1)}, p4 sleeping=${m.isSleeping(4)}`);

  // The impact sets particle 0 in motion (the physics pass's job);
  // its direct neighbour wakes next step, the rest of the row and
  // the far cluster stay asleep.
  vel[0] = 8; // particle 0 speed 8 >= neighbourWakeSpeed 2.5
  const r2 = m.step({ dt: DT, velocities: vel, neighbours: nb });
  check('(2) fast neighbour wakes exactly one ring', r2.woke === 1 && !m.isSleeping(1) && m.isSleeping(2),
    `woke=${r2.woke}, p1 awake=${!m.isSleeping(1)}, p2 sleeping=${m.isSleeping(2)}`);
  check('(2) far cluster untouched', [4, 5, 6, 7].every((i) => m.isSleeping(i)),
    `far sleeping=${[4, 5, 6, 7].map((i) => m.isSleeping(i)).join(',')}`);

  // Radius wake is likewise local.
  const wokeR = m.wakeInRadius(pos, [100.5, 0.5, 0], 1.0);
  check('(2) wakeInRadius wakes only in-radius sleepers', wokeR === 4 && m.isSleeping(2),
    `woke=${wokeR}, p2 still sleeping=${m.isSleeping(2)}`);
}

/* ---------- (3) sleepers never move on their own ---------- */
{
  const n = 16;
  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = i * 2; pos[i * 3 + 1] = 5; }
  const m = new ParticleSleepManager(n);
  runSteps(m, vel, 40);
  check('(3) setup: all asleep', m.sleepingCount === n, `sleeping=${m.sleepingCount}`);
  const posBefore = new Float32Array(pos);
  // Simulated solver loop for 600 steps: gravity + integration are
  // applied ONLY to the awake list (which is empty), exactly the
  // skip contract. Sleepers must be bitwise unmoved, velocity 0.
  for (let s = 0; s < 600; s++) {
    m.step({ dt: DT, velocities: vel });
    const awake = m.collectAwakeIndices();
    for (let k = 0; k < m.awakeCount; k++) {
      const i = awake[k];
      vel[i * 3 + 1] -= 9.8 * DT;
      pos[i * 3] += vel[i * 3] * DT; pos[i * 3 + 1] += vel[i * 3 + 1] * DT; pos[i * 3 + 2] += vel[i * 3 + 2] * DT;
    }
  }
  let bitwiseSame = true;
  for (let i = 0; i < pos.length; i++) if (!Object.is(pos[i], posBefore[i])) bitwiseSame = false;
  let velZero = true;
  for (let i = 0; i < vel.length; i++) if (vel[i] !== 0) velZero = false;
  check('(3) positions bitwise unchanged over 600 steps', bitwiseSame, `bitwiseSame=${bitwiseSame}`);
  check('(3) velocities stay zeroed', velZero, `velZero=${velZero}`);
  check('(3) still all asleep (no spontaneous wake)', m.sleepingCount === n && m.totalWakes === 0,
    `sleeping=${m.sleepingCount}, totalWakes=${m.totalWakes}`);
}

/* ---------- (4) threshold boundaries ---------- */
{
  // Speed exactly AT the calm threshold does NOT accumulate (rigid: strict <).
  const mA = new ParticleSleepManager(1);
  const vA = new Float32Array([2.5, 0, 0]);
  runSteps(mA, vA, 600);
  check('(4) speed == sleepSpeed never sleeps', mA.sleepingCount === 0 && mA.sleepTimer[0] === 0,
    `sleeping=${mA.sleepingCount}, timer=${mA.sleepTimer[0]}`);

  // Speed just below accumulates and sleeps.
  const mB = new ParticleSleepManager(1);
  const vB = new Float32Array([2.4, 0, 0]);
  runSteps(mB, vB, 31);
  check('(4) speed < sleepSpeed sleeps', mB.sleepingCount === 1, `sleeping=${mB.sleepingCount}`);

  // Delay boundary: dt=0.25, delay=0.5 -> asleep exactly at step 2 (>=).
  const mC = new ParticleSleepManager(1);
  const vC = new Float32Array(3);
  mC.step({ dt: 0.25, velocities: vC });
  const after1 = mC.sleepingCount;
  mC.step({ dt: 0.25, velocities: vC });
  check('(4) delay boundary is >=', after1 === 0 && mC.sleepingCount === 1,
    `after 0.25s=${after1}, after 0.50s=${mC.sleepingCount}`);

  // A single fast step resets the calm timer (sustained calm required).
  const mD = new ParticleSleepManager(1);
  const vD = new Float32Array(3);
  runSteps(mD, vD, 24); // 0.4 s calm
  vD[0] = 100; mD.step({ dt: DT, velocities: vD }); // spike
  const timerAfterSpike = mD.sleepTimer[0];
  vD[0] = 0; runSteps(mD, vD, 24); // another 0.4 s calm: not enough
  const notYet = mD.sleepingCount;
  runSteps(mD, vD, 7); // 31/60 s total post-spike calm
  check('(4) spike resets timer; full delay needed again',
    timerAfterSpike === 0 && notYet === 0 && mD.sleepingCount === 1,
    `timerAfterSpike=${timerAfterSpike}, at 0.4s post-spike sleeping=${notYet}, later=${mD.sleepingCount}`);

  // Impulse wake boundary: deltaV == wakeDeltaV does NOT wake (rigid: strict >).
  const mE = new ParticleSleepManager(2);
  const vE = new Float32Array(6);
  runSteps(mE, vE, 40);
  mE.step({ dt: DT, velocities: vE, impulses: [{ index: 0, deltaV: 2.5 }, { index: 1, deltaV: 2.6 }] });
  check('(4) impulse == wakeDeltaV stays asleep, above wakes',
    mE.isSleeping(0) && !mE.isSleeping(1),
    `p0 sleeping=${mE.isSleeping(0)}, p1 sleeping=${mE.isSleeping(1)}`);

  // Neighbour wake boundary: awake neighbour speed == neighbourWakeSpeed wakes (>=).
  const posF = new Float32Array([0, 0, 0, 1, 0, 0]);
  const nbF = buildNeighboursBruteForce(posF, 2, 1.5);
  const mF = new ParticleSleepManager(2);
  const vF = new Float32Array(6);
  runSteps(mF, vF, 40);
  mF.wake(0); vF[0] = 2.5; // neighbour exactly at threshold
  mF.step({ dt: DT, velocities: vF, neighbours: nbF });
  check('(4) neighbour speed == neighbourWakeSpeed wakes', !mF.isSleeping(1), `p1 sleeping=${mF.isSleeping(1)}`);
}

/* ---------- (5) wake-by-force ---------- */
{
  const m = new ParticleSleepManager(2, { wakeAccel: 10 });
  const vel = new Float32Array(6);
  runSteps(m, vel, 40);
  const ext = new Float32Array([10, 0, 0, 9.9, 0, 0]); // p0 at threshold, p1 below
  m.step({ dt: DT, velocities: vel, externalAccel: ext });
  check('(5) |accel| >= wakeAccel wakes, below stays', !m.isSleeping(0) && m.isSleeping(1),
    `p0 sleeping=${m.isSleeping(0)}, p1 sleeping=${m.isSleeping(1)}`);

  const mOff = new ParticleSleepManager(1); // wakeAccel defaults to 0 = inert
  const vOff = new Float32Array(3);
  runSteps(mOff, vOff, 40);
  mOff.step({ dt: DT, velocities: vOff, externalAccel: new Float32Array([1e6, 0, 0]) });
  check('(5) wakeAccel = 0 is inert (rigid stage-1 behaviour)', mOff.isSleeping(0), `sleeping=${mOff.isSleeping(0)}`);
}

/* ---------- (6) boundary change ---------- */
{
  const m = new ParticleSleepManager(4);
  const vel = new Float32Array(12);
  for (let s = 0; s < 40; s++) m.step({ dt: DT, velocities: vel, boundaryVersion: 1 });
  const sameVer = m.step({ dt: DT, velocities: vel, boundaryVersion: 1 });
  const changed = m.step({ dt: DT, velocities: vel, boundaryVersion: 2 });
  check('(6) same boundary version: no wake', sameVer.woke === 0 && m.sleepingCount >= 0, `woke=${sameVer.woke}`);
  check('(6) boundary change wakes all sleepers', changed.woke === 4 && m.awakeCount === 4,
    `woke=${changed.woke}, awake=${m.awakeCount}`);
}

/* ---------- (7) support loss ---------- */
{
  // p0 isolated (no neighbours), p1/p2 mutual neighbours, all asleep.
  const pos = new Float32Array([0, 0, 0, 50, 0, 0, 51, 0, 0]);
  const nb = buildNeighboursBruteForce(pos, 3, 1.5);
  const m = new ParticleSleepManager(3);
  const vel = new Float32Array(9);
  runSteps(m, vel, 40);
  const r = m.step({ dt: DT, velocities: vel, neighbours: nb });
  check('(7) isolated sleeper wakes (support loss)', r.woke === 1 && !m.isSleeping(0),
    `woke=${r.woke}, p0 sleeping=${m.isSleeping(0)}`);
  check('(7) mutually-supported sleepers stay asleep', m.isSleeping(1) && m.isSleeping(2),
    `p1=${m.isSleeping(1)}, p2=${m.isSleeping(2)}`);
}

/* ---------- (8) skip bookkeeping ---------- */
{
  const m = new ParticleSleepManager(5);
  const vel = new Float32Array(15);
  vel[3] = 50; vel[4] = 0; vel[5] = 0; // particle 1 stays fast
  runSteps(m, vel, 40);
  const awake = m.collectAwakeIndices();
  let maskSum = 0;
  for (let i = 0; i < 5; i++) maskSum += m.integrateMask[i];
  check('(8) counts / mask / awake list agree',
    m.sleepingCount === 4 && m.awakeCount === 1 && maskSum === 1 && awake[0] === 1 && m.integrateMask[1] === 1,
    `sleeping=${m.sleepingCount}, awake=${m.awakeCount}, maskSum=${maskSum}, awake[0]=${awake[0]}`);
  check('(8) sleeping zeroes velocity (rigid behaviour)',
    vel[0] === 0 && vel[1] === 0 && vel[2] === 0, `v0=[${vel[0]},${vel[1]},${vel[2]}]`);
}

/* ---------- (9) snapshot / restore ---------- */
{
  const m = new ParticleSleepManager(3);
  const vel = new Float32Array(9);
  runSteps(m, vel, 40);
  const snap = m.snapshot();
  m.wakeAll();
  const afterWake = m.sleepingCount;
  m.restore(snap);
  check('(9) restore brings back sleeping state',
    afterWake === 0 && m.sleepingCount === 3 && m.awakeCount === 0,
    `afterWake=${afterWake}, restored sleeping=${m.sleepingCount}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
