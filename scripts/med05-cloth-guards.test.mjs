// med05-cloth-guards.test.mjs — MED-05 (review S2 #15)
// dedicated test: contact re-registration across solve
// iterations, the n=1 sheet, and stepper option defenses.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const outDir = mkdtempSync(join(tmpdir(), 'med05-'));
const entry = join(outDir, 'cloth.mjs');
writeFileSync(join(outDir, 'entry.ts'), `export * from ${JSON.stringify(join(root, 'lib/bakeCloth.ts'))};`);
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: entry, logLevel: 'silent' });
const C = await import(pathToFileURL(entry).href);

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name}`); }
}
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const finite = (arr) => Array.from(arr).every(Number.isFinite);

// ---- the n=1 sheet -----------------------------------------------------
const one = C.createClothSheet({ n: 1 });
check('n=1 sheet positions are finite (no 0/0 NaN)', finite(one.state.positions));
check('n=1 sheet is a single vertex with no links', one.state.positions.length === 3 && one.links.length === 0);
check('n=0 is refused at creation', throws(() => C.createClothSheet({ n: 0 })));
check('a fractional n is refused at creation', throws(() => C.createClothSheet({ n: 2.5 })));

// ---- option defenses -----------------------------------------------------
const sheet = C.createClothSheet({ n: 4 });
check('fps 0 is refused', throws(() => C.createClothBakeStepper(sheet, { fps: 0, substeps: 1 })));
check('a negative fps is refused', throws(() => C.createClothBakeStepper(sheet, { fps: -30, substeps: 1 })));
check('substeps 0 is refused', throws(() => C.createClothBakeStepper(sheet, { fps: 30, substeps: 0 })));
check('thickness 0 is refused', throws(() => C.createClothBakeStepper(sheet, { fps: 30, substeps: 1, thickness: 0 })));
check('a negative thickness is refused', throws(() => C.createClothBakeStepper(sheet, { fps: 30, substeps: 1, thickness: -0.5 })));
check('valid options construct a stepper', typeof C.createClothBakeStepper(sheet, { fps: 30, substeps: 2 }) === 'function');

// ---- contact re-registration ---------------------------------------------
// One free vertex (index 4, the centre) starts below the
// floor; every other vertex is pinned at y = -2, arranged
// symmetrically around it in xz. Each solve iteration drags
// the free vertex back below the floor through its stretched
// links, so collide() registers its floor contact once per
// iteration when the list is not cleared. The vertex carries
// an x velocity; the floor contact's friction (0.5) damps it
// once per registration, so the surviving vx separates one
// registration (about half) from three (about an eighth).
function runFloor(solveIterations) {
  const s = C.createClothSheet({ n: 3, size: 1, y: 3, start: 0 });
  for (let i = 0; i < 9; i++) {
    if (i === 4) { s.state.positions[i * 3 + 1] = 0.1; }
    else s.state.positions[i * 3 + 1] = -2;
  }
  s.pinned = [0, 1, 2, 3, 5, 6, 7, 8];
  s.state.velocities[4 * 3] = 2;
  const step = C.createClothBakeStepper(s, {
    fps: 30, substeps: 1, gravity: 0, compliance: 0,
    thickness: 0.5, selfCollision: true, damping: 0,
    solveIterations, lateCollision: false, contactFriction: 0.5,
  });
  step(s.state);
  return s.state.velocities[4 * 3];
}
const vx1 = runFloor(1);
const vx3 = runFloor(3);
check('one iteration damps the floor contact friction once', vx1 > 0.05 && vx1 < 1.7);
check('three iterations do not compound the friction', vx3 > 0.55 * vx1);

// ---- settling regression ---------------------------------------------------
function settle(lateCollision) {
  const s = C.createClothSheet({ n: 6, size: 0.6, y: 0.5, start: 0.2 });
  const step = C.createClothBakeStepper(s, {
    fps: 30, substeps: 4, thickness: 0.02, solveIterations: 3,
    lateCollision, lateCollisionIterations: 3,
  });
  for (let k = 0; k < 60; k++) step(s.state);
  return s;
}
for (const late of [false, true]) {
  const s = settle(late);
  check(`a falling sheet stays finite (lateCollision=${late})`,
    finite(s.state.positions) && finite(s.state.velocities));
  check(`a falling sheet ends over the floor (lateCollision=${late})`,
    Math.min(...Array.from({ length: 36 }, (_, i) => s.state.positions[i * 3 + 1])) >= 0.009);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
