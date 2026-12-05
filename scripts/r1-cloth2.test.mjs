// FIX-R1-S2-CLOTH2 dedicated test (review S2 #15).
// Two expectations were aligned to the integrated MED-05 policy
// under CLOTH2-TEST-ALIGN (commander's ruling, 2026-12-05); see
// the notes at checks (2) n=1 and (3) thickness below.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'r1-cloth2-entry.ts');
fs.writeFileSync(entry, `
export { createClothSheet, createClothBakeStepper } from ${JSON.stringify(join(CWD, 'lib/bakeCloth.ts'))};
`);
const out = join(tmpdir(), 'r1-cloth2-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

// --- (2) sheet size guard.
// CLOTH2-TEST-ALIGN (commander's ruling, 2026-12-05): the n=1
// expectation follows the integrated MED-05 policy — n < 1 is
// refused, and n=1 is a valid single-vertex sheet whose
// positions are finite (the 0/0 NaN is resolved by a zero span
// fraction). The original CLOTH2 expectation ('n=1 is refused',
// n >= 2 required) was not adopted.
{
  const one = M.createClothSheet({ n: 1 });
  ok('n=1 builds a finite single-vertex sheet', one.state.positions.length === 3 && one.links.length === 0 && one.state.positions.every((v) => Number.isFinite(v)));
}
ok('n=0 is refused', throws(() => M.createClothSheet({ n: 0 })));
ok('n=2.5 is refused', throws(() => M.createClothSheet({ n: 2.5 })));
{
  const sheet = M.createClothSheet({ n: 2 });
  ok('n=2 builds a finite sheet', sheet.state.positions.every((v) => Number.isFinite(v)));
}

// --- (3) stepper guards.
{
  const sheet = M.createClothSheet({ n: 3 });
  ok('fps=0 is refused', throws(() => M.createClothBakeStepper(sheet, { fps: 0, substeps: 1 })));
  ok('fps=NaN is refused', throws(() => M.createClothBakeStepper(sheet, { fps: NaN, substeps: 1 })));
  ok('substeps=0 is refused', throws(() => M.createClothBakeStepper(sheet, { fps: 60, substeps: 0 })));
  ok('substeps=1.5 is refused', throws(() => M.createClothBakeStepper(sheet, { fps: 60, substeps: 1.5 })));
  ok('thickness=0 with self-collision is refused', throws(() => M.createClothBakeStepper(sheet, { fps: 60, substeps: 1, thickness: 0 })));
  // CLOTH2-TEST-ALIGN (commander's ruling, 2026-12-05): the
  // thickness expectation follows the integrated MED-05 policy —
  // a specified thickness must be a positive finite number
  // unconditionally, because thickness also sets the floor
  // position (floorY = thickness / 2) when self-collision is
  // off. The original CLOTH2 expectation ('thickness=0 without
  // self-collision is allowed') was not adopted.
  ok('thickness=0 without self-collision is refused', throws(() => M.createClothBakeStepper(sheet, { fps: 60, substeps: 1, thickness: 0, selfCollision: false })));
  ok('valid options are accepted', !throws(() => M.createClothBakeStepper(sheet, { fps: 60, substeps: 2 })));
}

// --- (1) one friction application per pair per substep.
// Fabricated sheet: particle 0 pinned at y=1, particle 2
// below the floor, joined by a single vertical link
// whose rest length (1.0) exceeds the post-projection
// distance (0.95), so every link iteration pushes
// particle 2 back below the floor and collide()
// re-registers the floor contact. The velocity pass
// must apply the floor friction exactly once: measured
// as the ratio against the same run with friction 0
// (identical position evolution), the tangential
// velocity must scale by exactly (1 - friction),
// whatever the iteration count.
function run(solveIterations, contactFriction) {
  const positions = new Float32Array([
    0.1, 1.0, 0.1, // 0 pinned
    5.0, 1.0, 5.0, // 1 parked, unlinked
    0.1, 0.01, 0.1, // 2 below the floor
    6.0, 1.0, 6.0, // 3 parked, unlinked
  ]);
  const velocities = new Float32Array(12);
  velocities[2 * 3] = 1; // tangential on particle 2
  const sheet = {
    state: { positions, velocities, ages: new Float32Array(4) },
    links: [{ a: 0, b: 2, rest: 1.0, bend: false }],
    pinned: [0],
    n: 2,
  };
  const stepper = M.createClothBakeStepper(sheet, {
    fps: 60, substeps: 1, gravity: 0, selfCollision: false,
    thickness: 0.1, solveIterations, lateCollision: false, contactFriction,
  });
  stepper(sheet.state);
  return sheet.state.velocities[2 * 3];
}
for (const iters of [1, 3]) {
  const base = run(iters, 0);
  const fric = run(iters, 0.5);
  ok(`iterations=${iters}: friction applied exactly once`, base !== 0 && Math.abs(fric / base - 0.5) < 1e-9);
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
