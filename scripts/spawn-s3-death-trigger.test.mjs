// SPAWN-S3 dedicated tests: the death trigger in the
// spawn-kin drive. Mirrors the S2 drive test's build pattern.
// Run: node scripts/spawn-s3-death-trigger.test.mjs
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.spawn-s3-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export { createSpawnKinDriveState, runSpawnKinDriveCycle } from './lib/gpgpuSpawnKinDrive.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

const CAP = 8;
const config = (onDeath) => ({
  gpgpuSpawnKinEnabled: true,
  gpgpuSpawnKinMaxTotal: 100,
  gpgpuSpawnKinPerTrigger: 1,
  gpgpuSpawnKinMaxGeneration: 1,
  gpgpuSpawnKinOnDeath: onDeath,
  gpgpuSeed: 7,
});
// readback builder: ages per slot, positions x = slot index
const rb = (ages, xs) => {
  const rep = new Float32Array(CAP * 4);
  const pos = new Float32Array(CAP * 4);
  const vel = new Float32Array(CAP * 4);
  for (let i = 0; i < CAP; i++) {
    pos[i * 4] = xs ? xs[i] : i * 10;
    pos[i * 4 + 3] = ages[i];
    vel[i * 4] = 1;
  }
  return { rep, pos, vel };
};
const alive = () => Array.from({ length: CAP }, (_, i) => i);

// -- baseline: the first cycle observes no deaths -------------------------------
{
  const st = M.createSpawnKinDriveState(CAP, alive());
  const r0 = M.runSpawnKinDriveCycle(st, config(true), rb([1, 1, 1, 1, 1, 1, 1, 1]));
  check('the first cycle has no baseline and births nothing', r0.plan.births.length === 0 && r0.deaths.length === 0);
}

// -- the death trigger -------------------------------------------------------------
{
  const st = M.createSpawnKinDriveState(CAP, alive());
  M.runSpawnKinDriveCycle(st, config(true), rb([1, 1, 1, 1, 1, 1, 1, 1], [0, 10, 20, 30, 40, 50, 60, 70]));
  const r = M.runSpawnKinDriveCycle(st, config(true), rb([1.4, 1.4, 0.1, 1.4, 1.4, 1.4, 1.4, 1.4]));
  check('the rolled-back slot is the only death', r.deaths.length === 1 && r.deaths[0] === 2);
  check('the death births one child', r.plan.births.length === 1);
  const b = r.plan.births[0];
  check('the child parent is the dead particle', b.parentIndex === 2);
  check('the child is born at the last observed position', b.position[0] === 20 && b.position[1] === 0 && b.position[2] === 0);
  check('the child generation is parent + 1', b.generation === 1);
}

// -- off means legacy behaviour ------------------------------------------------------
{
  const st = M.createSpawnKinDriveState(CAP, alive());
  M.runSpawnKinDriveCycle(st, config(false), rb([1, 1, 1, 1, 1, 1, 1, 1]));
  const r = M.runSpawnKinDriveCycle(st, config(false), rb([1.4, 1.4, 0.1, 1.4, 1.4, 1.4, 1.4, 1.4]));
  check('with the trigger off the death is supply only, no births',
    r.deaths.length === 1 && r.plan.births.length === 0);
}

// -- two deaths in one cycle: generations stay exact -----------------------------------
{
  const st = M.createSpawnKinDriveState(CAP, alive());
  M.runSpawnKinDriveCycle(st, config(true), rb([1, 1, 1, 1, 1, 1, 1, 1]));
  const r = M.runSpawnKinDriveCycle(st, config(true), rb([1.4, 0.1, 1.4, 0.1, 1.4, 1.4, 1.4, 1.4]));
  check('both deaths birth a generation-1 child (no generation corruption)',
    r.plan.births.length === 2 && r.plan.births.every((b) => b.generation === 1) && r.plan.cappedGeneration === 0,
    JSON.stringify(r.plan));
}

// -- determinism -------------------------------------------------------------------------
{
  const run = () => {
    const st = M.createSpawnKinDriveState(CAP, alive());
    M.runSpawnKinDriveCycle(st, config(true), rb([1, 1, 1, 1, 1, 1, 1, 1]));
    return M.runSpawnKinDriveCycle(st, config(true), rb([1.4, 0.1, 1.4, 1.4, 1.4, 1.4, 1.4, 1.4])).plan.births;
  };
  const a = run();
  const b = run();
  check('identical readback sequences produce identical births',
    JSON.stringify(a) === JSON.stringify(b));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
