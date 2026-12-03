// FIX-S1-E4 — grains velocity reconstruction must not run
// at speed <= 0 (or a non-finite speed): the denominator
// floors at 1e-9 and any sub-teleport displacement would
// be amplified by up to ~1e9 into the velocity. The TS
// twin returns the input velocity untouched, and the GLSL
// twin carries the same guard.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'fix-e4-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.fix-e4-entry.ts'), `
export { grainsApplyVelocityUpdate, grainsReconstructVelocity, GRAINS_VELOCITY_DAMPING } from '${ROOT}/lib/gpgpuGrains';
export { GRAINS_VELOCITY_UPDATE_FRAG } from '${ROOT}/components/gpgpuShaderSimulationGrainsVelocity';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.fix-e4-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const dt = 1 / 60;
const vel = { x: 10, y: 0, z: 0 };
const start = { x: 0, y: 0, z: 0, age: 1 };
const endFall = { x: 0, y: -2, z: 0, age: 1 + dt };
const endTiny = { x: 0.00001, y: 0, z: 0, age: 1 + dt };
const base = { dt, speed: 1, blend: 1, grainsSize: 8 };

// ── The guarded speeds leave the velocity untouched ──────
for (const [name, speed] of [['zero', 0], ['negative', -1], ['NaN', NaN], ['infinite', Infinity]]) {
  const r = M.grainsApplyVelocityUpdate(vel, start, endFall, { ...base, speed });
  ok(r.x === 10 && r.y === 0 && r.z === 0, `speed ${name}: velocity unchanged`);
  const t = M.grainsApplyVelocityUpdate(vel, start, endTiny, { ...base, speed });
  ok(t.x === 10 && t.y === 0 && t.z === 0, `speed ${name}: even a tiny displacement is not amplified`);
}

// ── The normal path still reconstructs (regression) ──────
{
  const full = M.grainsApplyVelocityUpdate(vel, start, endFall, base);
  ok(near(full.x, 0) && near(full.y, -2 * M.GRAINS_VELOCITY_DAMPING) && near(full.z, 0), 'speed 1: reconstruction unchanged');
  const fast = M.grainsApplyVelocityUpdate(vel, start, endFall, { ...base, speed: 2 });
  ok(near(fast.y, -1 * M.GRAINS_VELOCITY_DAMPING), 'speed 2: reconstruction halves as before');
}

// ── The GLSL twin carries the guard ──────────────────────
{
  ok(M.GRAINS_VELOCITY_UPDATE_FRAG.includes('uSpeed > 0.0'), 'the shader reconstruction is gated on uSpeed > 0');
  const src = readFileSync(join(ROOT, 'lib/gpgpuGrains.ts'), 'utf8');
  ok(src.includes('!(speed > 0) || !Number.isFinite(speed)'), 'the TS guard line is present');
}

console.log(`fix-s1-e4: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
