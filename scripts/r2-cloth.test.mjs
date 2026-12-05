// FIX-R2-MED-CLOTH (MED-12) dedicated test: a sheet
// dropped onto the floor with late collision on — after
// the step, the floor contact's velocity pass must have
// removed the downward velocity (with the per-iteration
// clearing, the resolved contact never reached it).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'r2-cloth-entry.ts');
fs.writeFileSync(entry, `
export { createClothSheet, createClothBakeStepper } from ${JSON.stringify(join(process.cwd(), 'lib/bakeCloth.ts'))};
`);
const out = join(tmpdir(), 'r2-cloth-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

function drop(lateCollision) {
  const sheet = M.createClothSheet({ n: 3, y: 0.03, size: 0.2, start: 0.1 });
  const v = sheet.state.velocities;
  for (let i = 0; i < 9; i++) v[i * 3 + 1] = -2;
  const step = M.createClothBakeStepper(sheet, {
    fps: 60, substeps: 1, gravity: 9.8, thickness: 0.05,
    selfCollision: false, lateCollision, lateCollisionIterations: 3,
  });
  step(sheet.state);
  return sheet.state;
}

const late = drop(true);
let minVy = Infinity;
for (let i = 0; i < 9; i++) minVy = Math.min(minVy, late.velocities[i * 3 + 1]);
ok('late collision: downward velocity removed by the contact pass', minVy >= -1e-9);
let minY = Infinity;
for (let i = 0; i < 9; i++) minY = Math.min(minY, late.positions[i * 3 + 1]);
ok('late collision: sheet rests at the floor', Math.abs(minY - 0.025) < 1e-6);

// Control: without late collision the in-solve collide
// already produced the same resting outcome.
const plain = drop(false);
let minVyPlain = Infinity;
for (let i = 0; i < 9; i++) minVyPlain = Math.min(minVyPlain, plain.velocities[i * 3 + 1]);
ok('control (no late collision): downward velocity also removed', minVyPlain >= -1e-9);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
