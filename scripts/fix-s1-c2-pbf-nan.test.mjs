// FIX-S1-C2 — the PBF pile twins must not chain NaN from
// near-coincident pairs: the Spiky gradient denominator
// is floored at 1e-4 (the regularisation the GLSL twin's
// grainsSpikyFactor already carries), and the density
// correction returns no correction for a non-finite
// length instead of letting NaN slip past the cap.
// Ordinary configurations keep the pre-fix values exactly
// (reference numbers probed from the pre-fix build).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const out = join(mkdtempSync(join(tmpdir(), 'fix-c2-')), 'bundle.mjs');
writeFileSync(join(ROOT, 'scripts/.fix-c2-entry.ts'), `
export { grainsComputeDensityLambdas, grainsDensityCorrection, grainsLatticeRho0 } from '${ROOT}/lib/gpgpuGrains';
`);
await build({ entryPoints: [join(ROOT, 'scripts/.fix-c2-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const rho0 = M.grainsLatticeRho0(2, 4);

// ── Near-coincident pairs stay finite ────────────────────
for (const d of [1e-12, 1e-7, 5e-5]) {
  const pair = [{ x: 0, y: 0, z: 0 }, { x: d, y: 0, z: 0 }, { x: 3, y: 1, z: 0 }];
  const st = M.grainsComputeDensityLambdas(pair, 4, rho0);
  ok(st.rho.every(Number.isFinite) && st.lambda.every(Number.isFinite), `d=${d}: rho and lambda are finite`);
  const corr = M.grainsDensityCorrection(pair, 0, 4, rho0, 0.5, st.lambda, 2);
  ok(Number.isFinite(corr.x) && Number.isFinite(corr.y) && Number.isFinite(corr.z), `d=${d}: the correction is finite`);
  ok(Math.hypot(corr.x, corr.y, corr.z) <= 1 + 1e-12, `d=${d}: the correction respects the half-diameter cap`);
}

// ── A NaN lambda cannot pass the cap ─────────────────────
{
  const pair = [{ x: 0, y: 0, z: 0 }, { x: 1.5, y: 0, z: 0 }];
  const corr = M.grainsDensityCorrection(pair, 0, 4, rho0, 0.5, [NaN, 1], 2);
  ok(corr.x === 0 && corr.y === 0 && corr.z === 0, 'a NaN lambda yields no correction instead of NaN coordinates');
  const corrInf = M.grainsDensityCorrection(pair, 0, 4, rho0, 0.5, [Infinity, 1], 2);
  ok(corrInf.x === 0 && corrInf.y === 0 && corrInf.z === 0, 'an infinite lambda yields no correction');
}

// ── Ordinary configurations are unchanged ────────────────
{
  const pair = [{ x: 0, y: 0, z: 0 }, { x: 1.5, y: 0.25, z: 0 }, { x: 0.25, y: 1.5, z: 0.5 }];
  const st = M.grainsComputeDensityLambdas(pair, 4, rho0);
  const refRho = [0.054305788134678394, 0.05183122673170314, 0.05100672067949878];
  const refLambda = [9.261647762276041, 10.098738509736963, 10.664940835745883];
  ok(st.rho.every((v, i) => near(v, refRho[i])), 'ordinary rho matches the pre-fix values');
  ok(st.lambda.every((v, i) => near(v, refLambda[i])), 'ordinary lambda matches the pre-fix values');
  const corr = M.grainsDensityCorrection(pair, 0, 4, rho0, 0.5, st.lambda, 2);
  ok(near(corr.x, 0.7157851133606674) && near(corr.y, 0.6721073102800577) && near(corr.z, 0.18953478561826734), 'the ordinary correction matches the pre-fix values');
}

// ── Source pins ──────────────────────────────────────────
{
  const src = readFileSync(join(ROOT, 'lib/gpgpuGrains.ts'), 'utf8');
  ok((src.match(/Math\.max\(d, 0\.0001\)/g) || []).length >= 2, 'both gradient sites floor the denominator');
  ok(src.includes('if (!Number.isFinite(len)) return { x: 0, y: 0, z: 0 };'), 'the correction guards a non-finite length');
}

console.log(`fix-s1-c2: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
