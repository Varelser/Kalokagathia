// FIX-S2-RIGID — checkpoint resume validation for the
// rigid bake (review S2 #2). rigidStateFromCheckpoint
// must reject a checkpoint whose arrays do not match
// the manifest count, instead of reading out of range
// into NaN; runRigidBakeJob must reject a checkpoint
// whose manifest count differs from the job's texture
// population. A well-formed checkpoint resumes with
// the state lanes exactly as stored (the stored cache
// shape is xyz-packed, count * 3 — see
// assembleStateCacheV2).
import { build } from 'esbuild';
import {mkdtempSync,  rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUTDIR = mkdtempSync(join(tmpdir(), 'fix-s2-rigid-checkpoint-'));
let failures = 0;
let passes = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (cond) passes++; else failures++;
};

await build({
  entryPoints: [join(ROOT, 'lib', 'bakeRigid.ts'), join(ROOT, 'lib', 'bakeRunner.ts')],
  bundle: true, format: 'esm', platform: 'node', outdir: OUTDIR, outExtension: { '.js': '.mjs' },
}).catch((err) => { console.error(err); process.exit(1); });
const { runRigidBakeJob, rigidStateFromCheckpoint } = await import(pathToFileURL(join(OUTDIR, 'bakeRigid.mjs')).href);
const { extractCheckpoint } = await import(pathToFileURL(join(OUTDIR, 'bakeRunner.mjs')).href);

const TEX = 16, COUNT = TEX * TEX, R = 0.03;
const mkState = (count) => ({
  count,
  positions: new Float32Array(count * 3),
  velocities: new Float32Array(count * 3),
  quats: new Float32Array(count * 4),
  angVels: new Float32Array(count * 3),
  radii: new Float32Array(count),
  invMasses: new Float32Array(count),
  ages: new Float32Array(count),
});
const mkInitial = () => {
  const st = mkState(COUNT);
  let seed = 777;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < COUNT; i++) {
    st.positions[i * 3] = 0.15 + (i % 16) * 0.045 + (rnd() - 0.5) * 0.005;
    st.positions[i * 3 + 1] = 0.3 + Math.floor(i / 16) * 0.05;
    st.positions[i * 3 + 2] = 0.3 + (rnd() - 0.5) * 0.3;
    st.quats[i * 4 + 3] = 1; st.radii[i] = R; st.invMasses[i] = 1;
  }
  return st;
};
const jobBase = { sceneRef: { ref: 'scene', hash: 'rigid-test' }, attributes: ['age', 'angVelX', 'angVelY', 'angVelZ'], includeOrientation: true, seed: 3, method: 'checkpoint-chain' };
const runArgs = { texSize: TEX, generator: 'fix-s2-rigid-test', generatorVersion: '0', stepOptions: { fps: 60, substeps: 5, friction: 0.5 } };
const init = mkInitial();
const partA = runRigidBakeJob({ job: { ...jobBase, jobId: 'a', frameRange: [0, 12], startMode: 'fromInitial', outputRef: 'a-out' }, initial: mkInitial(), ...runArgs });
check('fixture run ok', partA.ok, partA.ok ? '' : partA.error);
const cpOk = extractCheckpoint(partA.result.cache, 11);
check('fixture checkpoint ok', cpOk.ok);
const good = cpOk.cache;

// Well-formed: resume succeeds and the lanes are the
// stored lanes exactly.
{
  const seed = rigidStateFromCheckpoint(good, init.radii, init.invMasses);
  check('well-formed checkpoint resumes', seed.ok, seed.ok ? '' : seed.error);
  if (seed.ok) {
    let same = seed.state.positions.length === COUNT * 3 && seed.state.velocities.length === COUNT * 3;
    for (let i = 0; i < COUNT * 3 && same; i++) {
      if (seed.state.positions[i] !== good.positions[0][i]) same = false;
      if (seed.state.velocities[i] !== good.velocities[0][i]) same = false;
    }
    check('resumed lanes equal the stored lanes (xyz-packed)', same);
    let finite = true;
    for (let i = 0; i < seed.state.positions.length; i++) if (!Number.isFinite(seed.state.positions[i])) finite = false;
    check('resumed positions are finite', finite);
  }
}

// Malformed variants: each must fail, not resume.
const variants = [
  ['positions truncated', (c) => { c.positions = [good.positions[0].slice(0, COUNT * 3 - 3)]; }],
  ['velocities truncated', (c) => { c.velocities = [good.velocities[0].slice(0, 10)]; }],
  ['orientations truncated', (c) => { c.orientations = [good.orientations[0].slice(0, COUNT * 4 - 4)]; }],
  ['angVel attr truncated', (c) => {
    const idx = c.manifest.attributes.findIndex((d) => d.name === 'angVelY');
    c.attrFrames = c.attrFrames.map((per, a) => (a === idx ? [per[0].slice(0, 5)] : per));
  }],
  ['age attr truncated', (c) => {
    const idx = c.manifest.attributes.findIndex((d) => d.name === 'age');
    c.attrFrames = c.attrFrames.map((per, a) => (a === idx ? [per[0].slice(0, 5)] : per));
  }],
];
for (const [name, mutate] of variants) {
  const c = {
    manifest: { ...good.manifest, attributes: good.manifest.attributes.map((d) => ({ ...d })) },
    positions: [good.positions[0].slice()], velocities: [good.velocities[0].slice()],
    attrFrames: good.attrFrames.map((per) => [per[0].slice()]),
    orientations: [good.orientations[0].slice()],
  };
  mutate(c);
  const seed = rigidStateFromCheckpoint(c, init.radii, init.invMasses);
  check(`rejects ${name}`, !seed.ok);
}
{
  const seed = rigidStateFromCheckpoint(good, init.radii.slice(0, COUNT - 1), init.invMasses);
  check('rejects short radii', !seed.ok);
  const seed2 = rigidStateFromCheckpoint(good, init.radii, init.invMasses.slice(0, COUNT - 1));
  check('rejects short invMasses', !seed2.ok);
}

// The runner rejects a manifest count that differs
// from the job's texture population.
{
  const bad = {
    manifest: { ...good.manifest, count: COUNT - 1, attributes: good.manifest.attributes.map((d) => ({ ...d })) },
    positions: good.positions, velocities: good.velocities, attrFrames: good.attrFrames, orientations: good.orientations,
  };
  const job = runRigidBakeJob({
    job: { ...jobBase, jobId: 'b', frameRange: [12, 24], startMode: 'fromCheckpoint', checkpointRef: partA.result.lastCheckpoint, outputRef: 'b-out' },
    checkpoint: bad, radii: init.radii, invMasses: init.invMasses, ...runArgs,
  });
  check('runner rejects manifest count mismatch', !job.ok && /粒子数/.test(job.error), job.ok ? 'accepted' : job.error);
}

try { rmSync(OUTDIR, { recursive: true, force: true }); } catch {}
console.log(`fix-s2-rigid: ${passes} pass, ${failures} fail`);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
