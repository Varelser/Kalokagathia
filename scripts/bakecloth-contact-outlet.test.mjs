// #452 BAKECLOTH-CONTACT-OUTLET pins (registration
// registration-452-bakecloth-contact-outlet-20261219):
// the opt-in contact outlet on the cloth bake stepper
// publishes, per substep, the exact contact list the
// velocity pass consumes — read-only, so:
// (1) with the outlet unused, the fixed scenes' final
//     state hashes equal the pre-change baseline values
//     (measured on mini, Node v24.11.1, against the
//     pre-#452 bakeCloth.ts);
// (2) with the outlet attached, the same hashes hold
//     (publication is observation only);
// (3) the published pairs agree with the stepper's
//     internal contacts, by the collation fixed at
//     implementation time:
//     - floor scene (self-collision off): every published
//       pair is a floor pair (j = -1, normal (0, 1, 0));
//       the final substep's published floor set equals
//       the set of vertices resting at floor height in
//       the final state; every vertex forms exactly one
//       single-span pair record that starts at frame 5
//       (first contact) and runs to the last frame;
//     - folded scene (self-collision on): published
//       self-collision pairs exist, are never topological
//       neighbours, keep i < j, carry unit normals, and
//       never repeat within one observation; floor pairs
//       carry the (0, 1, 0) normal; pair records' spans
//       tile [firstFrame, lastFrame] without overlap and
//       their observation counts sum to the observation
//       log's contact total;
//     - replaying a scene reproduces the published log
//       byte for byte (deterministic publication).
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUTDIR = mkdtempSync(join(tmpdir(), 'bake452-test-'));
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

await build({
  entryPoints: [join(ROOT, 'lib', 'bakeCloth.ts')],
  bundle: true, format: 'esm', platform: 'node', outdir: OUTDIR, outExtension: { '.js': '.mjs' },
}).catch((err) => { console.error(err); process.exit(1); });
const { createClothSheet, createClothBakeStepper, createClothContactOutlet } = await import(pathToFileURL(join(OUTDIR, 'bakeCloth.mjs')).href);

const hashState = (st) => {
  const h = createHash('sha256');
  h.update(Buffer.from(st.positions.buffer, st.positions.byteOffset, st.positions.byteLength));
  h.update(Buffer.from(st.velocities.buffer, st.velocities.byteOffset, st.velocities.byteLength));
  h.update(Buffer.from(st.ages.buffer, st.ages.byteOffset, st.ages.byteLength));
  return h.digest('hex');
};

// Baseline final-state hashes, measured pre-change on
// mini under Node v24.11.1 (acceptance conditions 1-2).
const BASELINE = {
  sceneA: '49aa3071a983f360c889bf0255ff5af92e6c8726a7cc0123addd0c44eebb7041',
  sceneB: '3c8c2254b9f917b5d6b11fae56481308d0d204f4687450fb2a8d7cd4bb0bfcc6',
  sceneC: '3021502f101a18bc49b9f1f5cb9978ae825487989e856665e66df50b1b1ab2a9',
};

const foldedSheet = (n) => {
  const sheet = createClothSheet({ n, size: 0.7, y: 0.55, start: 0.15 });
  const THETA = 2.4, CX = 0.5, Y0 = 0.55;
  for (let i = 0; i < n * n; i++) {
    const x = sheet.state.positions[i * 3];
    if (x > CX) {
      const dx = x - CX;
      sheet.state.positions[i * 3] = CX + dx * Math.cos(THETA);
      sheet.state.positions[i * 3 + 1] = Y0 + dx * Math.sin(THETA);
    }
  }
  return sheet;
};

const OPTS_A = {
  fps: 60, substeps: 10, thickness: 0.02, selfCollision: true, compliance: 0,
  bendCompliance: 1e-3, damping: 0.01, solveIterations: 2, lateCollision: true, contactFriction: 0.5,
};
const OPTS_B = { ...OPTS_A, lateCollision: false };
const OPTS_C = {
  fps: 60, substeps: 10, thickness: 0.02, selfCollision: false, compliance: 0,
  bendCompliance: 1e-3, damping: 0.01, solveIterations: 2, lateCollision: true, contactFriction: 0.5,
};

const runScene = (sheet, opts, frames, withOutlet, passFrameIndex = true) => {
  const outlet = withOutlet ? createClothContactOutlet() : null;
  const stepper = createClothBakeStepper(sheet, outlet ? { ...opts, contactOutlet: outlet } : { ...opts });
  const st = sheet.state;
  for (let f = 0; f < frames; f++) {
    if (passFrameIndex) stepper(st, f); else stepper(st);
  }
  return { st, outlet };
};

// (1) Outlet unused: byte-identical to the pre-change baseline.
{
  const a = runScene(foldedSheet(16), OPTS_A, 120, false);
  check('cond1 sceneA (late collision) state == baseline', hashState(a.st) === BASELINE.sceneA, hashState(a.st));
  const b = runScene(foldedSheet(16), OPTS_B, 60, false);
  check('cond1 sceneB (early collision) state == baseline', hashState(b.st) === BASELINE.sceneB, hashState(b.st));
  const c = runScene(createClothSheet({ n: 8, size: 0.7, y: 0.05, start: 0.15 }), OPTS_C, 60, false);
  check('cond1 sceneC (floor only) state == baseline', hashState(c.st) === BASELINE.sceneC, hashState(c.st));
}

// (2) Outlet attached: bake output unchanged.
{
  const a = runScene(foldedSheet(16), OPTS_A, 120, true);
  check('cond2 sceneA state == baseline with outlet', hashState(a.st) === BASELINE.sceneA, hashState(a.st));
  check('cond2 sceneA outlet recorded every substep', a.outlet.observations().length === 120 * 10,
    `${a.outlet.observations().length}`);
  const b = runScene(foldedSheet(16), OPTS_B, 60, true);
  check('cond2 sceneB state == baseline with outlet', hashState(b.st) === BASELINE.sceneB, hashState(b.st));
  const c = runScene(createClothSheet({ n: 8, size: 0.7, y: 0.05, start: 0.15 }), OPTS_C, 60, true);
  check('cond2 sceneC state == baseline with outlet', hashState(c.st) === BASELINE.sceneC, hashState(c.st));
}

// (3a) Floor scene collation.
{
  const { st, outlet } = runScene(createClothSheet({ n: 8, size: 0.7, y: 0.05, start: 0.15 }), OPTS_C, 60, true);
  const obs = outlet.observations();
  check('cond3 floor scene: all published pairs are floor pairs with up normal',
    obs.every((o) => o.contacts.every((c) => c.j === -1 && c.nx === 0 && c.ny === 1 && c.nz === 0)));
  const floorY = new Float32Array([OPTS_C.thickness / 2])[0];
  const resting = new Set();
  for (let i = 0; i < 64; i++) if (st.positions[i * 3 + 1] === floorY) resting.add(i);
  const last = obs[obs.length - 1];
  check('cond3 floor scene: last observation is frame 59 substep 9', last.frame === 59 && last.substep === 9,
    `${last.frame}/${last.substep}`);
  const lastSet = new Set(last.contacts.map((c) => c.i));
  check('cond3 floor scene: final substep floor set == vertices resting at floor height',
    lastSet.size === resting.size && [...lastSet].every((i) => resting.has(i)),
    `published ${lastSet.size} vs resting ${resting.size}`);
  const pairs = outlet.pairs();
  check('cond3 floor scene: one pair record per vertex', pairs.length === 64, `${pairs.length}`);
  check('cond3 floor scene: every pair is a single span from frame 5 to 59',
    pairs.every((p) => p.j === -1 && p.spans.length === 1 && p.spans[0].startFrame === 5 && p.spans[0].endFrame === 59 && p.firstFrame === 5 && p.lastFrame === 59));
}

// (3b) Folded scene collation (self-collision pairs + spans).
{
  const n = 16;
  const { outlet } = runScene(foldedSheet(n), OPTS_A, 120, true);
  const obs = outlet.observations();
  let selfPairs = 0;
  let formOk = true;
  for (const o of obs) {
    const seen = new Set();
    for (const c of o.contacts) {
      const key = `${c.i},${c.j}`;
      if (seen.has(key)) formOk = false;
      seen.add(key);
      if (c.j === -1) {
        if (!(c.nx === 0 && c.ny === 1 && c.nz === 0)) formOk = false;
      } else {
        selfPairs++;
        if (!(c.i < c.j)) formOk = false;
        const ix = c.i % n, iy = Math.floor(c.i / n), jx = c.j % n, jy = Math.floor(c.j / n);
        if (Math.abs(jx - ix) <= 1 && Math.abs(jy - iy) <= 1) formOk = false;
        const len = Math.hypot(c.nx, c.ny, c.nz);
        if (Math.abs(len - 1) > 1e-9) formOk = false;
      }
    }
  }
  check('cond3 folded scene: self-collision pairs were published', selfPairs > 0, `${selfPairs}`);
  check('cond3 folded scene: pair form (no duplicates per observation, i<j, non-neighbour, unit normals, floor normal up)', formOk);
  const pairs = outlet.pairs();
  const totalRecords = obs.reduce((a, o) => a + o.contacts.length, 0);
  const pairObsTotal = pairs.reduce((a, p) => a + p.observations, 0);
  check('cond3 folded scene: pair observation counts sum to the log total', pairObsTotal === totalRecords,
    `${pairObsTotal} vs ${totalRecords}`);
  let spansOk = pairs.length > 0;
  for (const p of pairs) {
    if (p.spans.length === 0) spansOk = false;
    if (p.spans[0].startFrame !== p.firstFrame) spansOk = false;
    if (p.spans[p.spans.length - 1].endFrame !== p.lastFrame) spansOk = false;
    for (let s = 1; s < p.spans.length; s++) {
      if (p.spans[s].startFrame <= p.spans[s - 1].endFrame + 1) spansOk = false;
    }
    for (const s of p.spans) if (s.startFrame > s.endFrame) spansOk = false;
  }
  check('cond3 folded scene: spans tile [firstFrame, lastFrame] without overlap or adjacency merges missed', spansOk);
  const sorted = [...pairs].sort((a, b) => (a.i - b.i) || (a.j - b.j));
  check('cond3 folded scene: pairs() is sorted by (i, j)', JSON.stringify(pairs) === JSON.stringify(sorted));
}

// (3c) Deterministic publication + frame counter fallback + reset + copy isolation.
{
  const r1 = runScene(foldedSheet(16), OPTS_A, 30, true);
  const r2 = runScene(foldedSheet(16), OPTS_A, 30, true);
  const dump = (o) => JSON.stringify({ obs: o.observations(), pairs: o.pairs() });
  check('cond3 replay: published log is byte-identical across replays', dump(r1.outlet) === dump(r2.outlet));
  const r3 = runScene(foldedSheet(8), OPTS_A, 5, true, false);
  const frames = [...new Set(r3.outlet.observations().map((o) => o.frame))].sort((a, b) => a - b);
  check('cond3 no frameIndex: internal call counter supplies frames 0..4',
    JSON.stringify(frames) === JSON.stringify([0, 1, 2, 3, 4]), JSON.stringify(frames));
  const before = r1.outlet.observations().length;
  const copy = r1.outlet.observations();
  copy[0].contacts.length = 0;
  copy.length = 0;
  check('cond3 observations() returns isolated copies', r1.outlet.observations().length === before);
  r1.outlet.reset();
  check('cond3 reset() empties the outlet', r1.outlet.observations().length === 0 && r1.outlet.pairs().length === 0);
}

try { rmSync(OUTDIR, { recursive: true, force: true }); } catch {}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
