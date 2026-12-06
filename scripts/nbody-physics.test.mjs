#!/usr/bin/env node
// nbody-physics.test.mjs — GS-19 stage 2 (product-path
// introduction, isolated implementation): structural pins for
// the N-Body physics mode (all-pairs acceleration pass +
// velocity Verlet, spliced in only behind the nbodyPhysics
// builder option and the gpgpuNBodyPhysicsMode key).
//
// Pins:
//  (A) the default strings stay byte-identical (the stock
//      exports are the shipped strings);
//  (B) the velocity variant splices the physics chunk in and
//      the splice reverses back to the stock string;
//  (C) the position variant carries the Verlet drift form
//      (with the stock update block verbatim in its fallback
//      branch);
//  (D) the velocity sampler budget: the variant spends one
//      sampler (the acceleration carrier) and pays for it
//      with the spawn-order give-back, so the count equals
//      the stock count and stays at the 16-unit floor;
//  (E) the acceleration fragment: all-pairs loop, no
//      sampling, no repulsion branch, half-write discard;
//      the force formula's pair antisymmetry and the Verlet
//      update form are pinned through JS mirrors of the
//      documented formulas;
//  (F) the resolver: cap guard (16384) and the visible
//      over-cap refusal predicate;
//  (G) the key registration (types / defaults / catalog /
//      labels / descriptions / key registry);
//  (H) the panel toggle + over-cap warning.
//
// Run on the Mac mini check lane:
//   node scripts/nbody-physics.test.mjs
// Exit code: 0 = all pass, 1 = any failure.

import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.nbp-bundle-${process.pid}.mjs`);
const BUNDLE2 = join(ROOT, 'scripts', `.nbp-bundle2-${process.pid}.mjs`);

let failures = 0;
let total = 0;
function check(name, ok, detail = '') {
  total += 1;
  if (ok) {
    console.log(`  PASS ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

await build({
  stdin: {
    contents: `
      export { SIM_VEL_FRAG, buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { VEL_FRAG_PREAMBLE, VEL_FRAG_SPAWN_ORDER_DECL_STOCK, VEL_FRAG_SPAWN_ORDER_DECL_LIVE, buildVelocityPreamble } from './components/gpgpuShaderSimulationVelocityPreamble.ts';
      export { VEL_FRAG_MAIN_FORCES, VEL_FRAG_FORCE_NBODY, buildMainForcesFragment } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
      export { SIM_POS_FRAG, buildPositionFragment } from './components/gpgpuShaderSimulationPosition.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// The two new modules (post-change only): bundle separately so
// their absence fails only their own pin groups.
let phys = null;
try {
  await build({
    stdin: {
      contents: `
        export { buildNBodyAccelFragment, NBODY_PHYSICS_MAX_PARTICLES } from './components/gpgpuShaderSimulationNBodyPhysics.ts';
        export { VEL_FRAG_FORCE_NBODY_PHYSICS } from './components/gpgpuShaderSimulationVelocityMainForces.ts';
        export { nbodyPhysicsActive, nbodyPhysicsOverCap } from './lib/gpgpuNBodyPhysics.ts';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE2, logLevel: 'silent',
  });
  phys = await import(pathToFileURL(BUNDLE2).href);
  unlinkSync(BUNDLE2);
} catch {
  phys = null;
}

const samplerCount = (s) => new Set((s.match(/uniform\s+sampler2D\s+[A-Za-z0-9_]+/g) || [])).size;

// (A) stock identity — true before and after the change.
check('A1 default velocity string is the stock export', lib.buildVelocityFragment('') === lib.SIM_VEL_FRAG);
check('A2 default position string is the stock export', lib.buildPositionFragment() === lib.SIM_POS_FRAG);
check('A3 default main-forces string is the stock export', lib.buildMainForcesFragment() === lib.VEL_FRAG_MAIN_FORCES);
check('A4 stock velocity string has no physics trace', !lib.SIM_VEL_FRAG.includes('uNBodyAccelTex') && !lib.SIM_VEL_FRAG.includes('uNBodyPhysicsActive'));
check('A5 stock position string has no physics trace', !lib.SIM_POS_FRAG.includes('uNBodyAccelTex') && !lib.SIM_POS_FRAG.includes('uNBodyPhysicsActive'));

// (B) velocity variant splicing.
const velVar = lib.buildVelocityFragment('', '', { nbodyPhysics: true });
check('B1 velocity variant differs from stock', velVar !== lib.SIM_VEL_FRAG);
check('B2 velocity variant declares the acceleration carrier', velVar.includes('uniform sampler2D uNBodyAccelTex;'));
check('B3 velocity variant declares the runtime gates', velVar.includes('uniform bool  uNBodyPhysicsActive;') && velVar.includes('uniform bool  uNBodyPhysicsFirstStep;'));
check('B4 velocity variant carries the Verlet completion term', velVar.includes('vel += (nbodyAccPrev + nbodyAccCur) * 0.5 * uNBodyStrength * uDelta * 500.0;'));
check('B5 velocity variant keeps the legacy sampled body as its fallback', velVar.includes('acc += dir2 / r2;') && velVar.includes('acc -= dir2 / r2 * 0.5;'));
const mfVar = lib.buildMainForcesFragment(undefined, { nbodyPhysics: true });
check('B6 main-forces variant differs from stock', mfVar !== lib.VEL_FRAG_MAIN_FORCES);
check('B7 main-forces variant carries the physics chunk marker', mfVar.includes('GS-19 physics mode'));
// Reversibility, at the two levels the splices live on:
// the main-forces chunk swap undoes exactly, and the
// preamble block removal undoes exactly once the
// spawn-order give-back (a pre-existing mechanism this
// variant joins) is restored.
{
  const mainSrc = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationVelocityMainForces.ts'), 'utf8');
  const chunkMatch = mainSrc.match(/VEL_FRAG_FORCE_NBODY_PHYSICS = \/\* glsl \*\/ `([\s\S]*?)`;\n/);
  const preSrc = readFileSync(join(ROOT, 'components/gpgpuShaderSimulationVelocityPreamble.ts'), 'utf8');
  const preMatch = preSrc.match(/VEL_FRAG_PREAMBLE_NBODY_PHYSICS = \/\* glsl \*\/ `([\s\S]*?)`;\n/);
  check('B8 physics chunk + preamble block are extractable constants', !!chunkMatch && !!preMatch);
  if (phys && phys.VEL_FRAG_FORCE_NBODY_PHYSICS) {
    const undone = mfVar.replace(phys.VEL_FRAG_FORCE_NBODY_PHYSICS, lib.VEL_FRAG_FORCE_NBODY);
    check('B9 undoing the chunk splice reproduces the stock main-forces string', undone === lib.VEL_FRAG_MAIN_FORCES);
  } else {
    check('B9 undoing the chunk splice reproduces the stock main-forces string', false, 'evaluated chunk unavailable');
  }
  if (preMatch) {
    const preVar = lib.buildVelocityPreamble({ nbodyPhysics: true });
    const undone = preVar
      .replace(preMatch[1], '')
      .replace(lib.VEL_FRAG_SPAWN_ORDER_DECL_LIVE, lib.VEL_FRAG_SPAWN_ORDER_DECL_STOCK);
    check('B10 undoing the preamble splice (+ give-back restore) reproduces the stock preamble', undone === lib.VEL_FRAG_PREAMBLE);
  } else {
    check('B10 undoing the preamble splice (+ give-back restore) reproduces the stock preamble', false, 'constant missing');
  }
}

// (C) position variant.
const posVar = lib.buildPositionFragment({ nbodyPhysics: true });
check('C1 position variant differs from stock', posVar !== lib.SIM_POS_FRAG);
check('C2 position variant declares the carrier + gate', posVar.includes('uniform sampler2D uNBodyAccelTex;') && posVar.includes('uniform bool  uNBodyPhysicsActive;'));
check('C3 position variant carries the Verlet drift (half a dt^2 term)', posVar.includes('(0.5 * uDelta * uDelta)') && posVar.includes('pos = pos + vel * uDelta * uSpeed * 30.0 + nbodyAcc'));
check('C4 position variant keeps the stock update block verbatim as fallback', posVar.includes('pos = pos + (pos - prevPos) * 0.98 + vel * uDelta * uSpeed * 30.0;') && posVar.includes('pos += vel * uDelta * uSpeed * 60.0;'));
check('C5 physics drift has no (pos - prevPos) damping inside the physics branch', (() => {
  const i = posVar.indexOf('if (uNBodyPhysicsActive) {');
  const j = posVar.indexOf('} else {', i);
  return i >= 0 && j > i && !posVar.slice(i, j).includes('(pos - prevPos)');
})());

// (D) sampler budget.
check('D1 stock velocity sampler count is 15 (measured premise)', samplerCount(lib.SIM_VEL_FRAG) === 15, `got ${samplerCount(lib.SIM_VEL_FRAG)}`);
check('D2 physics velocity variant sampler count equals stock (carrier paid by the spawn-order give-back)', samplerCount(velVar) === samplerCount(lib.SIM_VEL_FRAG), `got ${samplerCount(velVar)}`);
check('D3 physics velocity variant returns the spawn-order sampler', !velVar.includes('uniform sampler2D uSpawnOrderTex;'));
check('D4 physics position variant spends exactly one sampler over stock', samplerCount(posVar) === samplerCount(lib.SIM_POS_FRAG) + 1, `got ${samplerCount(posVar)} vs stock ${samplerCount(lib.SIM_POS_FRAG)}`);

// (E) acceleration fragment + formula mirrors.
check('E1 acceleration module exists', !!phys);
if (phys) {
  const acc = phys.buildNBodyAccelFragment();
  check('E2 acceleration loop is all-pairs with the fixed cap bound', acc.includes('for (int j = 0; j < 16384; j++)') && acc.includes('if (float(j) >= total) break;'));
  check('E3 acceleration fragment writes one half and discards the other', acc.includes('uNBodyAccelWriteSide') && acc.includes('discard;'));
  check('E4 acceleration fragment has no repulsion branch and no sampling stride', !acc.includes('uNBodyRepulsion') && !acc.includes('uNBodySamples') && !acc.includes('NEIGHBOR_STRIDE'));
  check('E5 acceleration kernel is the pure gravity form (diff / r) / r2', acc.includes('acc += (diff / r) / r2;'));
  check('E6 cap constant is 16384', phys.NBODY_PHYSICS_MAX_PARTICLES === 16384);
} else {
  for (const n of ['E2 acceleration loop is all-pairs with the fixed cap bound', 'E3 acceleration fragment writes one half and discards the other', 'E4 acceleration fragment has no repulsion branch and no sampling stride', 'E5 acceleration kernel is the pure gravity form (diff / r) / r2', 'E6 cap constant is 16384']) check(n, false, 'module missing');
}
// JS mirror of the documented kernel: F(i,j) must be the
// exact negation of F(j,i), and the self term zero.
{
  const kernel = (pi, pj, soft) => {
    const dx = pj[0] - pi[0], dy = pj[1] - pi[1], dz = pj[2] - pi[2];
    const r2 = dx * dx + dy * dy + dz * dz + soft * soft;
    const r = Math.sqrt(r2);
    if (!(r > 0.001)) return [0, 0, 0];
    return [(dx / r) / r2, (dy / r) / r2, (dz / r) / r2];
  };
  let anti = true;
  let selfZero = true;
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 * 40 - 20; };
  for (let t = 0; t < 200; t++) {
    const a = [rnd(), rnd(), rnd()];
    const b = [rnd(), rnd(), rnd()];
    const fij = kernel(a, b, 2.0);
    const fji = kernel(b, a, 2.0);
    if (!(fij[0] === -fji[0] && fij[1] === -fji[1] && fij[2] === -fji[2])) anti = false;
    const fii = kernel(a, a, 2.0);
    if (!(fii[0] === 0 && fii[1] === 0 && fii[2] === 0)) selfZero = false;
  }
  check('E7 kernel mirror: pair contributions are exact negations (antisymmetry)', anti);
  check('E8 kernel mirror: self term is zero', selfZero);
}
// JS mirror of the Verlet step form: with constant
// acceleration a, one KDK step from rest must land on
// x + a*h^2 (drift half + completion half), not on the
// first-order x + a*h^2/2 alone after two half steps... the
// pinned form: step1 (first-step gate) drifts by 1/2 a h^2
// with no completion; step2 completes with (a0+a1)/2.
{
  const S = 500.0, P = 30.0; // strength coefficient / position rate (documented forms)
  const step = (x, v, aPrev, aCur, h, first) => {
    const vv = first ? v : v + (aPrev + aCur) * 0.5 * S * h;
    const xx = x + vv * h * P + aCur * (S * P) * (0.5 * h * h);
    return [xx, vv];
  };
  const a = 0.02, h = 1 / 60;
  const [x1, v1] = step(0, 0, 0, a, h, true);
  check('E9 Verlet mirror: first step drifts by the half term only', Math.abs(x1 - a * (S * P) * 0.5 * h * h) < 1e-15 && v1 === 0);
  const [x2, v2] = step(x1, v1, a, a, h, false);
  check('E10 Verlet mirror: second step completes the kick with (a0 + a1) / 2', Math.abs(v2 - a * S * h) < 1e-15 && Math.abs(x2 - (x1 + v2 * h * P + a * (S * P) * 0.5 * h * h)) < 1e-15);
}

// (F) resolver.
check('F1 resolver module exists', !!phys);
if (phys) {
  const cfg = (enabled, mode) => ({ gpgpuNBodyEnabled: enabled, gpgpuNBodyPhysicsMode: mode });
  check('F2 active at the cap boundary (texSize 128 = 16384)', phys.nbodyPhysicsActive(cfg(true, true), 128) === true);
  check('F3 inactive above the cap (texSize 256)', phys.nbodyPhysicsActive(cfg(true, true), 256) === false);
  check('F4 over-cap refusal predicate fires above the cap', phys.nbodyPhysicsOverCap(cfg(true, true), 256) === true);
  check('F5 over-cap predicate silent at/under the cap', phys.nbodyPhysicsOverCap(cfg(true, true), 128) === false);
  check('F6 inactive while N-Body itself is off', phys.nbodyPhysicsActive(cfg(false, true), 128) === false && phys.nbodyPhysicsOverCap(cfg(false, true), 256) === false);
  check('F7 inactive while the physics key is off', phys.nbodyPhysicsActive(cfg(true, false), 128) === false && phys.nbodyPhysicsOverCap(cfg(true, false), 256) === false);
} else {
  for (const n of ['F2 active at the cap boundary (texSize 128 = 16384)', 'F3 inactive above the cap (texSize 256)', 'F4 over-cap refusal predicate fires above the cap', 'F5 over-cap predicate silent at/under the cap', 'F6 inactive while N-Body itself is off', 'F7 inactive while the physics key is off']) check(n, false, 'module missing');
}

// (G) key registration.
{
  const types = readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8');
  const defaults = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
  const catalog = readFileSync(join(ROOT, 'lib/parameterCatalog.ts'), 'utf8');
  const aiCatalog = readFileSync(join(ROOT, 'lib/aiControlCatalog.ts'), 'utf8');
  check('G1 type declares gpgpuNBodyPhysicsMode: boolean', types.includes('gpgpuNBodyPhysicsMode: boolean;'));
  check('G2 default is false', defaults.includes('gpgpuNBodyPhysicsMode: false,'));
  check('G3 AI control catalog carries the key', aiCatalog.includes("['gpgpuNBodyPhysicsMode',"));
  check('G4 numeric-only parameter catalog carries no boolean toggle (established form)', !catalog.includes('gpgpuNBodyPhysicsMode'));
  const registry = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  const entries = registry.keys.filter((k) => k.key === 'gpgpuNBodyPhysicsMode');
  check('G7 key registry holds the key exactly once, default false', entries.length === 1 && entries[0].default === false && entries[0].type === 'boolean');
  check('G8 registry keyCount matches its key list', registry.keyCount === registry.keys.length);
}

// (H) panel.
{
  const panel = readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayGpgpuForcesCore.tsx'), 'utf8');
  check('H1 panel carries the physics toggle under the N-Body block', panel.includes("updateConfig('gpgpuNBodyPhysicsMode'"));
  check('H2 panel carries the visible over-cap refusal', panel.includes('nbodyPhysicsOverCap') && panel.includes('上限'));
  check('H3 panel note states SampleCount / Repulsion inertness in physics mode', panel.includes('物理モードでは効きません') && panel.includes('SampleCount') && panel.includes('Repulsion'));
}

console.log(`\n${total - failures}/${total} checks passed`);
if (failures > 0) {
  console.log(`${failures} FAILURES`);
  process.exit(1);
}
console.log('ALL PASS');
