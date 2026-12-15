// E05-S1a dedicated test — phase transition twin.
// Design: expanded-ruler/e05-s1a-phase-transition-design-20261202.md
// (§8 records the scene / interaction form settled in rehearsal).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.e05-s1a-entry.ts');
const BUNDLE = join(here, '.e05-s1a-bundle.mjs');
writeFileSync(ENTRY, [
  `export * from ${JSON.stringify(join(root, 'lib', 'gpgpuPhaseTransition.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({ entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}

const DT = 1 / 60;
const maxPhi = (s) => Math.max(...s.melt);
const allLiquid = (s) => [...s.melt].every((v) => v >= 1);
const allSolid = (s) => [...s.melt].every((v) => v <= 0);

// ── P1: threshold reproducibility under a linear ramp ─────────
{
  const run = () => {
    const s = M.createPhaseBody();
    let firstPhi = -1;
    let fullMelt = -1;
    for (let step = 0; step < 2400; step++) {
      const f = 0.2 + 0.001 * step;
      M.stepPhaseBody(s, () => f, DT);
      if (firstPhi < 0 && maxPhi(s) > 0) firstPhi = step;
      if (fullMelt < 0 && allLiquid(s)) { fullMelt = step; break; }
    }
    return { s, firstPhi, fullMelt };
  };
  const a = run();
  const b = run();
  ok('P1: melt starts within the analytic window', a.firstPhi >= 820 && a.firstPhi <= 880,
    `firstPhi=${a.firstPhi} (analytic 850)`);
  ok('P1: full melt within the latent-heat window', a.fullMelt >= 1190 && a.fullMelt <= 1310,
    `fullMelt=${a.fullMelt} (analytic ~1250)`);
  ok('P1: finite', M.phaseBodyAllFinite(a.s));
  ok('determinism: P1 rerun is bit-identical', M.phaseBodyHash(a.s) === M.phaseBodyHash(b.s));
}

// ── P2: below threshold nothing switches ──────────────────────
{
  const s = M.createPhaseBody();
  const h0 = M.phaseBodyMeanHeight(s);
  for (let step = 0; step < 3600; step++) M.stepPhaseBody(s, () => 0.8, DT);
  ok('P2: no melt below threshold', maxPhi(s) === 0, `maxPhi=${maxPhi(s)}`);
  ok('P2: shape retained >= 99%', M.phaseBodyMeanHeight(s) >= h0 * 0.99,
    `ratio=${(M.phaseBodyMeanHeight(s) / h0).toFixed(4)}`);
}

// ── P3: oscillation around the threshold does not flap ────────
{
  const s = M.createPhaseBody();
  const h0 = M.phaseBodyMeanHeight(s);
  let peak = 0;
  let anyLiquid = false;
  for (let step = 0; step < 3600; step++) {
    const f = Math.floor(step / 300) % 2 === 0 ? 0.9 : 1.1;
    M.stepPhaseBody(s, () => f, DT);
    peak = Math.max(peak, maxPhi(s));
    if (!allSolid(s) && [...s.melt].some((v) => v >= 1)) anyLiquid = true;
  }
  ok('P3: melt fraction stays bounded under oscillation', peak <= 0.5, `peak=${peak.toFixed(3)}`);
  ok('P3: no particle reaches liquid', !anyLiquid);
  ok('P3: shape retained >= 90%', M.phaseBodyMeanHeight(s) >= h0 * 0.9,
    `ratio=${(M.phaseBodyMeanHeight(s) / h0).toFixed(4)}`);
}

// ── P4: melt, collapse, viscosity ordering ────────────────────
{
  const collapse = (viscosity) => {
    const s = M.createPhaseBody({ viscosity });
    const h0 = M.phaseBodyMeanHeight(s);
    let meltDone = -1;
    let halfStep = -1;
    for (let step = 0; step < 2400; step++) {
      M.stepPhaseBody(s, () => 2.0, DT);
      if (meltDone < 0 && allLiquid(s)) meltDone = step;
      if (halfStep < 0 && meltDone >= 0 && M.phaseBodyMeanHeight(s) <= h0 * 0.5) halfStep = step;
    }
    return { s, h0, meltDone, halfStep };
  };
  const mid = collapse(0.5);
  ok('P4: full melt completes promptly', mid.meltDone >= 0 && mid.meltDone <= 240,
    `meltDone=${mid.meltDone}`);
  ok('P4: collapsed mean height <= 45% at melt + 1800 steps',
    M.phaseBodyMeanHeight(mid.s) <= mid.h0 * 0.45,
    `ratio=${(M.phaseBodyMeanHeight(mid.s) / mid.h0).toFixed(3)}`);
  const lo = collapse(0.1);
  const hi = collapse(0.9);
  ok('P4: higher viscosity reaches half height later (strict)',
    lo.halfStep > 0 && hi.halfStep > lo.halfStep,
    `half(0.1)=${lo.halfStep} half(0.9)=${hi.halfStep}`);
  ok('P4: finite', M.phaseBodyAllFinite(mid.s));
}

// ── P5: cooling re-solidifies in the current shape ────────────
{
  const s = M.createPhaseBody();
  for (let step = 0; step < 600; step++) M.stepPhaseBody(s, () => 2.0, DT);
  let solidDone = -1;
  for (let step = 0; step < 1200; step++) {
    M.stepPhaseBody(s, () => 0.2, DT);
    if (allSolid(s)) { solidDone = step; break; }
  }
  ok('P5: re-solidification completes', solidDone >= 0 && solidDone <= 480,
    `solidDone=${solidDone}`);
  const hA = M.phaseBodyMeanHeight(s);
  for (let step = 0; step < 600; step++) M.stepPhaseBody(s, () => 0.2, DT);
  const hB = M.phaseBodyMeanHeight(s);
  ok('P5: re-solidified shape is frozen (drift <= 1%)',
    Math.abs(hB - hA) <= hA * 0.01, `hA=${hA.toFixed(2)} hB=${hB.toFixed(2)}`);
  ok('P5: froze in the spread shape, not the original column', hA < 20,
    `hA=${hA.toFixed(2)} (initial mean height 40)`);
}

// ── P6: pair repulsion conserves momentum (E05S1A-3) ─────────
// Two particles with DIFFERENT melt fractions inside the interaction
// radius; every other velocity-changing term is neutralised (no
// gravity, no anchors, heatRate 0 freezes the phase field, zero
// initial velocity makes the damping a no-op on the first substep),
// so after one step the total momentum is exactly the pair impulse
// sum, which must vanish for an internal force.
{
  const s = M.createPhaseBody({
    countX: 2, countY: 1, countZ: 1, spacing: 10,
    gravityY: 0, anchorStiffness: 0, heatRate: 0, substeps: 1,
  });
  s.positions[0] = -2; s.positions[3] = 2; // distance 4 < r0 = 10.5
  s.melt[0] = 0.25; s.melt[1] = 0.9;
  M.stepPhaseBody(s, () => 1.0, DT);
  const px = s.velocities[0] + s.velocities[3];
  const py = s.velocities[1] + s.velocities[4];
  const pz = s.velocities[2] + s.velocities[5];
  ok('P6: pair repulsion conserves momentum (asymmetric melt)',
    Math.abs(px) < 1e-9 && Math.abs(py) < 1e-9 && Math.abs(pz) < 1e-9,
    `sum v = (${px.toExponential(2)}, ${py.toExponential(2)}, ${pz.toExponential(2)})`);
  ok('P6: the pair force actually acted (particles separate)',
    s.velocities[3] > 0 && s.velocities[0] < 0,
    `v0x=${s.velocities[0].toFixed(4)} v1x=${s.velocities[3].toFixed(4)}`);
}

// ── P7: no phase lock at exactly T === meltT (E05S1A-1) ──────
// Strict inequalities used to skip both crossing branches when a
// particle sat exactly at the melt temperature with phi at a pure
// end: the field could drive it across forever without the
// transition ever starting.
{
  const s = M.createPhaseBody({ gravityY: 0, anchorStiffness: 0, substeps: 1 });
  for (let i = 0; i < s.temperatures.length; i++) { s.temperatures[i] = 1.0; s.melt[i] = 0; }
  for (let step = 0; step < 120; step++) M.stepPhaseBody(s, () => 1.5, DT);
  ok('P7: heating from exactly meltT enters the transition', maxPhi(s) > 0, `maxPhi=${maxPhi(s)}`);
  const s2 = M.createPhaseBody({ gravityY: 0, anchorStiffness: 0, substeps: 1 });
  for (let i = 0; i < s2.temperatures.length; i++) { s2.temperatures[i] = 1.0; s2.melt[i] = 1; }
  for (let step = 0; step < 120; step++) M.stepPhaseBody(s2, () => 0.5, DT);
  ok('P7: cooling from exactly meltT enters the transition', Math.min(...s2.melt) < 1, `minPhi=${Math.min(...s2.melt)}`);
}

// ── P8: latentHeat = 0 stays finite and snaps (E05S1A-2) ─────
{
  const s = M.createPhaseBody({ gravityY: 0, anchorStiffness: 0, substeps: 1, latentHeat: 0 });
  for (let step = 0; step < 600; step++) M.stepPhaseBody(s, () => 1.5, DT);
  ok('P8: latentHeat 0 under a hot field is finite', M.phaseBodyAllFinite(s));
  ok('P8: latentHeat 0 melts fully (no pinning)', allLiquid(s), `maxPhi=${maxPhi(s)}`);
  const s2 = M.createPhaseBody({ gravityY: 0, anchorStiffness: 0, substeps: 1, latentHeat: 0 });
  for (let i = 0; i < s2.melt.length; i++) s2.melt[i] = 1;
  for (let i = 0; i < s2.temperatures.length; i++) s2.temperatures[i] = 1.5;
  for (let step = 0; step < 600; step++) M.stepPhaseBody(s2, () => 0.5, DT);
  ok('P8: latentHeat 0 under a cold field freezes fully', allSolid(s2), `maxPhi=${maxPhi(s2)}`);
}

// ── P8T: latentHeat = 0 keeps temperatures finite (E05S1A-2) ──
// Landing-added discrimination check. P8's finiteness check goes
// through phaseBodyAllFinite, which inspects positions only; with
// latentHeat = 0 the unfixed step divides by latentHeat and the
// temperatures go NaN while the positions stay finite, so P8 alone
// cannot tell whether E05S1A-2 is present. Same hot-field scene
// as P8, checking the temperatures array directly.
{
  const s = M.createPhaseBody({ gravityY: 0, anchorStiffness: 0, substeps: 1, latentHeat: 0 });
  for (let step = 0; step < 600; step++) M.stepPhaseBody(s, () => 1.5, DT);
  ok('P8T: latentHeat 0 keeps temperatures finite',
    [...s.temperatures].every((v) => Number.isFinite(v)),
    `T0=${s.temperatures[0]}`);
}

// ── E05S1A-4: the body hash sees the high bits ───────────────
{
  const a = M.createPhaseBody();
  const b = M.createPhaseBody();
  // A 16-unit position offset is 2^16 in mix units: invisible
  // to the old folds (bits 0-15 and 8-15), distinct now.
  b.positions[0] += 16;
  ok('E05S1A-4: hash distinguishes values differing only above bit 16',
    M.phaseBodyHash(a) !== M.phaseBodyHash(b),
    `ha=${M.phaseBodyHash(a)} hb=${M.phaseBodyHash(b)}`);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
