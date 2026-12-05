// SPAWN-COLLIDE dedicated test: the CPU attribution
// (impacts at the boundary sphere and the analytic SDF,
// the grazing exclusion), the drive's collision group
// (exclusive attribution, caps shared, off = no births),
// and the GLSL / wiring pins.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const req = createRequire(join(process.cwd(), 'package.json'));
const esbuild = req('esbuild');
async function load(rel) {
  const out = await esbuild.build({
    entryPoints: [join(process.cwd(), rel)],
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
const collide = await load('lib/gpgpuSpawnCollide.ts');
const drive = await load('lib/gpgpuSpawnKinDrive.ts');
const { spawnCollideImpactAt, spawnCollideQualifies, SPAWN_COLLIDE_IMPACT_MIN } = collide;
const { createSpawnKinDriveState, runSpawnKinDriveCycle } = drive;

let fails = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++; };

const sphereOnly = { bounceRadius: 10, sdfEnabled: false, sdfShape: 'sphere', sdfCenter: [0, 0, 0], sdfSize: 0 };

// 1. Boundary sphere impacts.
{
  // At the clamp radius (10.5), moving outward fast.
  check('outward impact at the boundary qualifies', spawnCollideQualifies([10.5, 0, 0], [3, 0, 0], sphereOnly) === true);
  check('the impact reads the radial speed', Math.abs(spawnCollideImpactAt([10.5, 0, 0], [3, 0, 0], sphereOnly) - 3) < 1e-9);
  check('a grazing contact does not qualify', spawnCollideQualifies([10.5, 0, 0], [0.4, 0, 0], sphereOnly) === false);
  check('moving inward is no impact', spawnCollideQualifies([10.5, 0, 0], [-3, 0, 0], sphereOnly) === false);
  check('inside the volume is no contact', spawnCollideQualifies([5, 0, 0], [3, 0, 0], sphereOnly) === false);
  check('tangential motion at the surface is no impact', spawnCollideQualifies([10.5, 0, 0], [0, 5, 0], sphereOnly) === false);
}

// 2. SDF impacts.
{
  const sdfSphere = { bounceRadius: 100, sdfEnabled: true, sdfShape: 'sphere', sdfCenter: [0, 0, 0], sdfSize: 2 };
  check('head-on impact at the SDF sphere qualifies', spawnCollideQualifies([2, 0, 0], [-2.5, 0, 0], sdfSphere) === true);
  check('leaving the SDF surface is no impact', spawnCollideQualifies([2, 0, 0], [2.5, 0, 0], sdfSphere) === false);
  const sdfBox = { bounceRadius: 100, sdfEnabled: true, sdfShape: 'box', sdfCenter: [0, 0, 0], sdfSize: 1 };
  check('impact on the box face qualifies', spawnCollideQualifies([1, 0.3, 0], [-2, 0, 0], sdfBox) === true);
  const gyroid = { bounceRadius: 100, sdfEnabled: true, sdfShape: 'gyroid', sdfCenter: [0, 0, 0], sdfSize: 2 };
  check('the gyroid is excluded in stage 1', spawnCollideQualifies([2, 0, 0], [-3, 0, 0], gyroid) === false);
}

// 3. Drive integration.
function makeScene() {
  const cap = 16;
  const rep = new Float32Array(cap * 4);
  const pos = new Float32Array(cap * 4);
  const vel = new Float32Array(cap * 4);
  // Particle 0: at the boundary moving outward (collision).
  pos.set([10.5, 0, 0, 3], 0); vel.set([3, 0, 0, 0], 0);
  // Particle 1: mid-volume, slow (plain death).
  pos.set([1, 0, 0, 3], 4); vel.set([0.1, 0, 0, 0], 4);
  for (let i = 2; i < cap; i++) { pos[i * 4 + 3] = 1; }
  return { cap, rep, pos, vel };
}
const baseCfg = {
  gpgpuSpawnKinEnabled: true, gpgpuSpawnKinMaxTotal: 64, gpgpuSpawnKinPerTrigger: 1,
  gpgpuSpawnKinMaxGeneration: 3, gpgpuSeed: 7,
  gpgpuBounceRadius: 10, gpgpuSdfEnabled: false, gpgpuSdfShape: 'sphere',
  gpgpuSdfX: 0, gpgpuSdfY: 0, gpgpuSdfZ: 0, gpgpuSdfSize: 0,
};
function runCycles(cfg) {
  const { cap, rep, pos, vel } = makeScene();
  const state = createSpawnKinDriveState(cap, Array.from({ length: cap }, (_, i) => i));
  runSpawnKinDriveCycle(state, cfg, { rep, pos, vel }); // baseline
  const pos2 = new Float32Array(pos); const vel2 = new Float32Array(vel);
  pos2[3] = 0.1; // particle 0 died (age wrapped)
  pos2[7] = 0.1; // particle 1 died
  return runSpawnKinDriveCycle(state, cfg, { rep, pos: pos2, vel: vel2 });
}
{
  const collideOnly = runCycles({ ...baseCfg, gpgpuSpawnKinOnDeath: false, gpgpuSpawnKinOnCollision: true });
  check('collision-only: the collision death spawns kin', collideOnly.plan.births.length === 1);
  const deathOnly = runCycles({ ...baseCfg, gpgpuSpawnKinOnDeath: true, gpgpuSpawnKinOnCollision: false });
  check('death-only: both deaths spawn kin', deathOnly.plan.births.length === 2);
  const both = runCycles({ ...baseCfg, gpgpuSpawnKinOnDeath: true, gpgpuSpawnKinOnCollision: true });
  check('both on: each death is planned exactly once', both.plan.births.length === 2);
  const neither = runCycles({ ...baseCfg, gpgpuSpawnKinOnDeath: false, gpgpuSpawnKinOnCollision: false });
  check('both off: no trigger births', neither.plan.births.length === 0);
}

// 4. Pins: the GLSL threshold literal and the wiring.
{
  const pos = readFileSync(join(process.cwd(), 'components/gpgpuShaderSimulationPosition.ts'), 'utf8');
  check('the position pass declares the spawn-collide kill uniform', pos.includes('uniform bool  uSpawnCollideKill;'));
  check('the GLSL threshold matches the TS constant', pos.includes(`collisionImpact >= ${SPAWN_COLLIDE_IMPACT_MIN}`));
  check('tracking includes the new gate', pos.includes('uCollisionLifeLoss > 0.0 || uSpawnCollideKill'));
  const passes = readFileSync(join(process.cwd(), 'components/gpgpuSimulationPasses.ts'), 'utf8');
  check('the passes resolve the uniform from both keys', passes.includes('gpgpuSpawnKinEnabled && !!config.gpgpuSpawnKinOnCollision'));
}

console.log(fails === 0 ? 'ALL PASS' : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);
