// Wave C, foundation item 10 — calibration ladder for the
// Sleeping thresholds (frame-free part).
//
// The triage decision (INTEGRATION_WAVE_C_TRIAGE.md §3,
// approved) starts the thresholds as internal constants —
// the CPU core's defaults (sleepSpeed 2.5, sleepDelay 0.5,
// wakeDeltaV 2.5, neighbourWakeSpeed 2.5) — and asks for a
// calibration ladder: still water sleeps, a wave wakes.
// This suite runs that ladder on the CPU twin
// (ParticleSleepManager, the semantic reference the GPU
// state machine mirrors) over synthetic scenes:
//
//   rung 1  still water: a calm block falls fully asleep
//           and stays asleep (no spontaneous wakes);
//   rung 2  wave: a moving band wakes only its own band,
//           the far field keeps sleeping, and after the
//           wave passes the whole scene re-sleeps;
//   rung 3  free fall: a fast region never sleeps while it
//           keeps its speed;
//   rung 4  threshold sweep: with calm-noise amplitude A,
//           the scene sleeps iff A < sleepSpeed — the
//           borrowed constant 2.5 sits between the calm
//           amplitudes (1.0 / 2.0 / 2.49 sleep) and the
//           disturbed one (2.51 / 4.0 stay awake).
//
// What this does NOT cover (recorded as remaining work in
// WAVEC_KI10_INTEGRATION_RECORD.md): the same ladder on
// real product scenes over the real GPU (needs a GPU frame
// slot), and retuning the constants against product SPH
// velocity scales if the real-scene ladder disagrees.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki10-cal-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        ParticleSleepManager, buildNeighboursBruteForce,
        DEFAULT_PARTICLE_SLEEP_CONFIG,
      } from './lib/particleSleeping.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { ParticleSleepManager, buildNeighboursBruteForce, DEFAULT_PARTICLE_SLEEP_CONFIG } = lib;

const DT = 1 / 60;
const CFG = { ...DEFAULT_PARTICLE_SLEEP_CONFIG };

// ── Rung 1: still water ─────────────────────────────────────
{
  const N = 4096;
  const mgr = new ParticleSleepManager(N, CFG);
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (i % 16) * 0.9;
    pos[i * 3 + 1] = (Math.floor(i / 16) % 16) * 0.9;
    pos[i * 3 + 2] = Math.floor(i / 256) * 0.9;
  }
  const nb = buildNeighboursBruteForce(pos, N, 1.35);
  const vel = new Float32Array(N * 3); // exactly still
  let firstFullSleepStep = -1;
  for (let s = 0; s < 120; s++) {
    mgr.step({ dt: DT, velocities: vel, neighbours: nb });
    if (firstFullSleepStep < 0 && mgr.sleepingCount === N) firstFullSleepStep = s;
  }
  check('rung 1: still water falls fully asleep within the delay window',
    firstFullSleepStep >= 0 && firstFullSleepStep <= 31,
    `firstFullSleepStep=${firstFullSleepStep}`);
  check('rung 1: stays asleep with zero spontaneous wakes',
    mgr.sleepingCount === N && mgr.totalWakes === 0,
    `sleeping=${mgr.sleepingCount} wakes=${mgr.totalWakes}`);
  check('rung 1: every particle slept exactly once',
    mgr.totalSleeps === N, `totalSleeps=${mgr.totalSleeps}`);
}

// ── Rung 2: a wave wakes its band only, then re-sleeps ──────
{
  // A 64 x 8 sheet; the wave is a band of fast particles
  // travelling in +x, handed from column to column.
  const W = 64; const H = 8; const N = W * H;
  const mgr = new ParticleSleepManager(N, CFG);
  const pos = new Float32Array(N * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = 0;
    }
  }
  const nb = buildNeighboursBruteForce(pos, N, 1.5);
  const vel = new Float32Array(N * 3);
  for (let s = 0; s < 40; s++) mgr.step({ dt: DT, velocities: vel, neighbours: nb });
  check('rung 2: sheet is fully asleep before the wave',
    mgr.sleepingCount === N, `sleeping=${mgr.sleepingCount}`);

  // Drive the wave: at wave step t the fast band is columns
  // [t, t+2] (speed 8 in the velocity array), everyone else
  // is still. A sleeping particle never wakes from its own
  // array velocity, so the wave is kicked at t = 0 with
  // impulses on the first band; from then on the leading
  // edge (column t+3) must wake by neighbour disturbance
  // alone — its neighbours in the band are awake and fast.
  // The disturbance reaches exactly one ring past the band
  // (the woken ring carries speed 0), so columns >= t+4 are
  // the far field and must never wake.
  let farFieldWoke = false;
  let bandAlwaysAwake = true;
  const WAVE_STEPS = 40;
  for (let t = 0; t < WAVE_STEPS; t++) {
    vel.fill(0);
    for (let y = 0; y < H; y++) {
      for (let x = t; x <= Math.min(t + 2, W - 1); x++) {
        vel[(y * W + x) * 3] = 8;
      }
    }
    const impulses = t === 0
      ? Array.from({ length: 3 * H }, (_, k) => ({
        index: Math.floor(k / 3) * W + (k % 3), deltaV: 10,
      }))
      : undefined;
    mgr.step({ dt: DT, velocities: vel, neighbours: nb, impulses });
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (x >= t && x <= t + 2 && mgr.sleeping[i] === 1) bandAlwaysAwake = false;
        if (x > t + 3 && mgr.sleeping[i] === 0) farFieldWoke = true;
      }
    }
  }
  check('rung 2: the wave band is awake while the wave is on it', bandAlwaysAwake);
  check('rung 2: the far field (beyond the disturbance ring) never woke', !farFieldWoke);

  vel.fill(0);
  for (let s = 0; s < 40; s++) mgr.step({ dt: DT, velocities: vel, neighbours: nb });
  check('rung 2: after the wave passes the whole sheet re-sleeps',
    mgr.sleepingCount === N, `sleeping=${mgr.sleepingCount}/${N}`);
}

// ── Rung 3: free fall never sleeps ──────────────────────────
{
  const N = 512;
  const mgr = new ParticleSleepManager(N, CFG);
  const vel = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) vel[i * 3 + 1] = -9.8; // falling at 9.8 > sleepSpeed
  for (let s = 0; s < 120; s++) mgr.step({ dt: DT, velocities: vel });
  check('rung 3: a region holding fall speed never sleeps',
    mgr.sleepingCount === 0 && mgr.totalSleeps === 0,
    `sleeping=${mgr.sleepingCount} sleeps=${mgr.totalSleeps}`);
}

// ── Rung 4: threshold sweep over calm-noise amplitude ───────
{
  const N = 256;
  const cases = [
    { amp: 1.0, sleeps: true },
    { amp: 2.0, sleeps: true },
    { amp: 2.49, sleeps: true },
    { amp: 2.51, sleeps: false },
    { amp: 4.0, sleeps: false },
  ];
  for (const { amp, sleeps } of cases) {
    const mgr = new ParticleSleepManager(N, CFG);
    const vel = new Float32Array(N * 3);
    // Deterministic per-particle directions, all at speed amp.
    for (let i = 0; i < N; i++) {
      const a = (i * 2.399963) % (Math.PI * 2);
      vel[i * 3] = Math.cos(a) * amp;
      vel[i * 3 + 1] = Math.sin(a) * amp;
    }
    for (let s = 0; s < 90; s++) mgr.step({ dt: DT, velocities: vel });
    check(`rung 4: calm-noise amplitude ${amp} ${sleeps ? 'sleeps' : 'stays awake'} (threshold ${CFG.sleepSpeed})`,
      sleeps ? mgr.sleepingCount === N : mgr.sleepingCount === 0,
      `sleeping=${mgr.sleepingCount}/${N}`);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
