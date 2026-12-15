// SPAWN stage 2 (frame drive) — the drive core's truth
// table, determinism, supply packing, and the wiring pins
// (variants, sampler budget, passes, runtime). Run with node.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const TMPD = mkdtempSync(join(tmpdir(), 'layer1-spawn-kin-drive-'));
process.on('exit', () => { try { rmSync(TMPD, { recursive: true, force: true }); } catch {} });
const entry = join(TMPD, 'entry.ts');
writeFileSync(entry, `
export { createSpawnKinDriveState, runSpawnKinDriveCycle, spawnKinCycleSeed, SPAWN_KIN_DRIVE_CADENCE } from ${JSON.stringify(join(ROOT, 'lib/gpgpuSpawnKinDrive.ts'))};
export { spawnKinActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuSpawnKin.ts'))};
export { buildPositionFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationPosition.ts'))};
export { buildVelocityFragment } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocity.ts'))};
export { velocitySlopeSamplerReturned } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};
`);
const bundlePath = join(TMPD, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent' });
const M = await import(bundlePath);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

const CAP = 16; // 4x4 pool
const CFG = { gpgpuSpawnKinEnabled: true, gpgpuSpawnKinMaxTotal: 100, gpgpuSpawnKinPerTrigger: 2, gpgpuSpawnKinMaxGeneration: 3, gpgpuSeed: 7 };
const OFF = { ...CFG, gpgpuSpawnKinEnabled: false };

function readback({ ages, pulses = [], posBase = 10, velBase = 1 }) {
  const rep = new Float32Array(CAP * 4);
  const pos = new Float32Array(CAP * 4);
  const vel = new Float32Array(CAP * 4);
  for (let i = 0; i < CAP; i++) {
    pos[i * 4] = posBase + i; pos[i * 4 + 1] = 0; pos[i * 4 + 2] = 0; pos[i * 4 + 3] = ages[i] ?? 0;
    vel[i * 4] = velBase; vel[i * 4 + 1] = 0; vel[i * 4 + 2] = 0; vel[i * 4 + 3] = 0;
  }
  for (const p of pulses) rep[p * 4] = 8192; // REP bit 13
  return { rep, pos, vel };
}
const allAlive = () => Array.from({ length: CAP }, (_, i) => i);
const ages = (v) => Array.from({ length: CAP }, () => v);

// ── Off: the drive does not stand ────────────────────────
{
  const st = M.createSpawnKinDriveState(CAP, allAlive());
  ok(M.runSpawnKinDriveCycle(st, OFF, readback({ ages: ages(1) })) === null, 'off returns null');
  ok(M.spawnKinActive(OFF) === false && M.spawnKinActive(CFG) === true, 'predicate follows the keys');
}

// ── First cycle: baseline only, no deaths, no births ─────
{
  const st = M.createSpawnKinDriveState(CAP, allAlive());
  const r = M.runSpawnKinDriveCycle(st, CFG, readback({ ages: ages(2), pulses: [3] }));
  ok(r !== null && r.deaths.length === 0, 'first cycle has no baseline, so no deaths');
  ok(r.plan.births.length === 0 && r.plan.unborn === 2, 'full pool births nothing, unborn counted (per-trigger 2)');
}

// ── Death frees a slot; the same cycle's trigger births into it ──
{
  const st = M.createSpawnKinDriveState(CAP, allAlive());
  M.runSpawnKinDriveCycle(st, CFG, readback({ ages: ages(2) })); // baseline
  const aged = ages(2.1); aged[5] = 0.05; // slot 5 wrapped (died + respawned)
  const r = M.runSpawnKinDriveCycle(st, CFG, readback({ ages: aged, pulses: [3] }));
  ok(r.deaths.length === 1 && r.deaths[0] === 5, 'age wrap detects the death');
  ok(r.plan.births.length === 1 && r.plan.births[0].slot === 5, 'the freed slot supplies the birth in the same cycle');
  ok(r.plan.births[0].parentIndex === 3 && r.plan.births[0].generation === 1, 'birth carries parent + generation 1');
  ok(r.birthPosData[5 * 4 + 3] === 2, 'birth pos w = generation + 1 (the flag)');
  ok(r.birthPosData[5 * 4] === 13, 'birth position is the parent position (posBase + index)');
  ok(r.birthVelData[5 * 4 + 3] === 1, 'birth vel w = the flag');
  ok(r.birthPosData[4 * 4 + 3] === 0 && r.birthVelData[4 * 4 + 3] === 0, 'other slots carry no birth');
}

// ── Just-born exemption: a birth into a long-freed slot ──
// The slot freed by a death can sit in the free list while
// its respawned particle ages; when a later trigger births
// into it, the birth restarts its age at 0 — that wrap is
// the birth itself and must not free the slot again.
{
  const st = M.createSpawnKinDriveState(CAP, allAlive());
  M.runSpawnKinDriveCycle(st, CFG, readback({ ages: ages(2) })); // baseline
  const c2 = ages(2.1); c2[5] = 0.05;
  const r2 = M.runSpawnKinDriveCycle(st, CFG, readback({ ages: c2 }));
  ok(r2.deaths.length === 1 && r2.plan.births.length === 0, 'death without a trigger births nothing');
  const c3 = ages(2.2); c3[5] = 2.0; // the respawned particle has aged again
  M.runSpawnKinDriveCycle(st, CFG, readback({ ages: c3 }));
  const c4 = ages(2.3); c4[5] = 2.05;
  const r4 = M.runSpawnKinDriveCycle(st, CFG, readback({ ages: c4, pulses: [3] }));
  ok(r4.plan.births.length === 1 && r4.plan.births[0].slot === 5, 'a later trigger births into the long-freed slot');
  const c5 = ages(2.4); c5[5] = 0.05; // the birth restarted the age at 0
  const r5 = M.runSpawnKinDriveCycle(st, CFG, readback({ ages: c5 }));
  ok(!r5.deaths.includes(5), 'the birth wrap is exempt from death detection');
  ok(st.planner.aliveCount === CAP, 'the planner still counts the child alive');
}

// ── Determinism: identical readback sequences, identical supplies ──
{
  const run = () => {
    const st = M.createSpawnKinDriveState(CAP, allAlive());
    const out = [];
    M.runSpawnKinDriveCycle(st, CFG, readback({ ages: ages(2) }));
    const a1 = ages(2.1); a1[5] = 0.05; a1[9] = 0.02;
    out.push(M.runSpawnKinDriveCycle(st, CFG, readback({ ages: a1, pulses: [3, 4] })));
    const a2 = ages(2.2); a2[5] = 0.15; a2[9] = 0.12; a2[12] = 0.01;
    out.push(M.runSpawnKinDriveCycle(st, CFG, readback({ ages: a2, pulses: [3] })));
    return out.map((r) => Array.from(r.birthPosData).join(',') + '|' + Array.from(r.birthVelData).join(','));
  };
  const x = run(); const y = run();
  ok(x[0] === y[0] && x[1] === y[1], 'identical sequences produce identical supplies');
  ok(M.spawnKinCycleSeed(7, 0) !== M.spawnKinCycleSeed(7, 1), 'cycle seed advances with the cycle');
  ok(M.SPAWN_KIN_DRIVE_CADENCE >= 1, 'cadence is a positive constant');
}

// ── Trigger bit discipline: other REP bits do not trigger ──
{
  const st = M.createSpawnKinDriveState(CAP, allAlive());
  M.runSpawnKinDriveCycle(st, CFG, readback({ ages: ages(2) }));
  const aged = ages(2.1); aged[5] = 0.05;
  const rb = readback({ ages: aged });
  rb.rep[3 * 4] = 4096; // bit 12 only
  rb.rep[4 * 4] = 8192 + 32; // bit 13 plus another bit
  const r = M.runSpawnKinDriveCycle(st, CFG, rb);
  ok(r.plan.births.length === 1 && r.plan.births[0].parentIndex === 4, 'only bit 13 triggers');
}

// ── Shader wiring pins ───────────────────────────────────
{
  const posStock = M.buildPositionFragment({});
  const posKin = M.buildPositionFragment({ spawnKin: true });
  ok(!posStock.includes('uSpawnKinBirthTex'), 'stock position fragment has no birth sampler');
  ok(posKin.includes('uniform sampler2D uSpawnKinBirthTex;'), 'kin position fragment declares the birth sampler');
  ok(posKin.includes('if (texture2D(uSpawnKinBirthTex, vUv).a > 0.5) doRespawn = true;'), 'kin gate segment stands the respawn');
  ok(posKin.includes('pos = kinBirth.xyz;'), 'kin override replaces the placement');
  ok(posKin.includes('uniform sampler2D uSpawnOrderTex;'), 'kin position variant keeps the order sampler (this pass has headroom)');
  const velStock = M.buildVelocityFragment('', undefined, {});
  const velKin = M.buildVelocityFragment('', undefined, { spawnKin: true });
  ok(!velStock.includes('uSpawnKinBirthVelTex'), 'stock velocity fragment has no birth sampler');
  ok(velKin.includes('uniform sampler2D uSpawnKinBirthVelTex;'), 'kin velocity fragment declares the birth sampler');
  ok(velKin.includes('if (kinBirthVel.a > 0.5) vel = kinBirthVel.xyz;'), 'kin handover replaces the velocity');
  ok(velKin.indexOf('kinBirthVel') > velKin.indexOf('spawnEventVelocity(pos, vUv)'), 'birth handover lands after the event block');
  ok(!velKin.includes('uniform sampler2D uSpawnOrderTex;'), 'kin velocity variant takes the spawn-order give-back');
  const count = (frag) => (frag.match(/uniform\s+sampler(2D|3D)\s+/g) || []).length;
  ok(count(velKin) <= 16, `kin velocity fragment stays within the floor (got ${count(velKin)})`);
  const velKinLive = M.buildVelocityFragment('', undefined, { spawnKin: true, particleRulesLive: true });
  ok(count(velKinLive) <= 16, `kin+live velocity fragment stays within the floor (got ${count(velKinLive)})`);
  ok(M.velocitySlopeSamplerReturned({ spawnKin: true, particleRulesLive: true }) === true, 'slope give-back pays the second addition');
  ok(M.velocitySlopeSamplerReturned({ spawnKin: true }) === false, 'kin alone does not need the slope give-back');
  ok(count(posKin) === count(posStock) + 1, `kin position fragment spends exactly one sampler (${count(posKin)} = ${count(posStock)} + 1)`);
  ok(count(posKin) <= 16, 'kin position fragment stays within the floor');
}

// ── Source wiring pins ───────────────────────────────────
{
  const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
  ok(passes.includes('spawnKinBirthPosTex?: THREE.Texture | null;'), 'passes args carry the birth position supply');
  ok(passes.includes('!!args.spawnKinBirthPosTex && spawnKinActive(config)'), 'passes resolve the position enable');
  ok(passes.includes('!!args.spawnKinBirthVelTex && spawnKinActive(config)'), 'passes resolve the velocity enable');
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  ok(scene.includes('runSpawnKinDriveCycle('), 'scene runs the drive cycle');
  ok(scene.includes('spawnKinSupplyRef.current = null;'), 'scene clears the supply after the step');
  ok(scene.includes('SPAWN_KIN_DRIVE_CADENCE'), 'scene throttles the drive by the cadence');
  const assets = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
  ok(assets.includes('spawnKin: spawnKinActive(config)'), 'assets stand the variant from the predicate');
}

console.log(`spawn-kin-drive: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
