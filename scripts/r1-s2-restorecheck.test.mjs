// FIX-R1-S2-RESTORECHECK dedicated test — restore
// plan meta validation + non-finite scan
// (REVIEW (iii) S2 #12, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-restorecheck-entry.ts');
const BUNDLE = join(here, '.r1-restorecheck-bundle.mjs');
writeFileSync(ENTRY, [
  `export { planCheckpointRestore } from ${JSON.stringify(join(root, 'lib', 'gpgpuCheckpointBridge.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({
  entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const ENV = { texSize: 2, route: 'webgl' };
const COUNT = 4;
function makeCkpt(mutate) {
  const ckpt = {
    meta: {
      frameIndex: 3, totalSubsteps: 12, simTimeSec: 0.5, dtPrev: 1 / 60,
      substepResidualTime: 0, recipeHash: 'x', envFingerprint: 'y',
      dfsphWarmStartMode: 'zeroed-at-boundary',
    },
    particles: {
      count: COUNT,
      position: new Float32Array(COUNT * 3).fill(0.25),
      velocity: new Float32Array(COUNT * 3).fill(-0.5),
      particleId: new Uint32Array([0, 1, 2, 3]),
      age: new Float32Array(COUNT).fill(1),
      life: new Float32Array(COUNT).fill(10),
      mass: new Float32Array(COUNT).fill(1),
      volume: new Float32Array(COUNT).fill(1),
      extra: {},
    },
    solvers: {},
  };
  if (mutate) mutate(ckpt);
  return ckpt;
}
const plan = (ckpt) => M.planCheckpointRestore(ckpt, ENV);

ok('valid checkpoint plans', plan(makeCkpt()).ok === true);

// ── meta validation (the parser's rule) ───────────────
for (const [name, mutate] of [
  ['simTimeSec NaN', (c) => { c.meta.simTimeSec = NaN; }],
  ['dtPrev Infinity', (c) => { c.meta.dtPrev = Infinity; }],
  ['substepResidualTime NaN', (c) => { c.meta.substepResidualTime = NaN; }],
  ['frameIndex negative', (c) => { c.meta.frameIndex = -1; }],
  ['frameIndex fractional', (c) => { c.meta.frameIndex = 1.5; }],
  ['totalSubsteps negative', (c) => { c.meta.totalSubsteps = -2; }],
]) {
  const r = plan(makeCkpt(mutate));
  ok(`meta: ${name} refused`, r.ok === false && r.error.includes('meta'), r.ok ? '' : r.error);
}

// ── non-finite scan ───────────────────────────────────
for (const [name, mutate, needle] of [
  ['position NaN', (c) => { c.particles.position[5] = NaN; }, 'position'],
  ['velocity Infinity', (c) => { c.particles.velocity[0] = Infinity; }, 'velocity'],
  ['age NaN', (c) => { c.particles.age[2] = NaN; }, 'age'],
  ['extra NaN', (c) => { const a = new Float32Array(COUNT); a[1] = NaN; c.particles.extra = { kuramotoPhase: a }; }, 'kuramotoPhase'],
]) {
  const r = plan(makeCkpt(mutate));
  ok(`scan: ${name} refused and named`, r.ok === false && r.error.includes(needle), r.ok ? '' : r.error);
}
{
  const r = plan(makeCkpt((c) => {
    c.meta.dfsphWarmStartMode = 'stored';
    const kappa = new Float32Array(COUNT).fill(0.1);
    const kappaV = new Float32Array(COUNT); kappaV[3] = -Infinity;
    c.solvers = { dfsph: { kappa, kappaV } };
  }));
  ok('scan: kappaV -Infinity refused and named', r.ok === false && r.error.includes('kappaV'), r.ok ? '' : r.error);
}
{
  const r = plan(makeCkpt((c) => {
    c.meta.dfsphWarmStartMode = 'stored';
    c.solvers = { dfsph: { kappa: new Float32Array(COUNT).fill(0.1), kappaV: new Float32Array(COUNT) } };
  }));
  ok('scan: finite dfsph plans with q arrays carried', r.ok === true && r.plan.qDen[0] === new Float32Array([0.1])[0] && r.plan.qAllZero === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
