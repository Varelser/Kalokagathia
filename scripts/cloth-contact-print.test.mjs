// Dedicated tests for #448 CLOTH-CONTACT-PRINT.
//
// Pins the revised registration (2026-12-19): the print
// mechanism consumes REAL contact pairs only, through
// the #452 bakeCloth contact outlet (vertex-vertex
// stream). Layer B is the judging layer: an asymmetric
// hook is seeded on one side of a fold; after the fold
// scenes the transfer must appear inside the region the
// fold geometry predicts, must not appear across a gap
// fold, and the hook's orientation must correspond
// between fold side and printed side. Contrasts: (a) no
// contact edges -> no transfer, (b) proximity candidates
// -> transfer leaks across the gap, (c) direct copying
// -> amount is not conserved, unlike the exchange.
// Layer A (post-opening readback) is the definition
// owner's judgement step and layer C is performance
// recording only; neither is judged here.

import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(new URL(import.meta.url).pathname), '..');
const OUTDIR = mkdtempSync(join(tmpdir(), 'cloth-contact-print-'));
await build({
  entryPoints: [
    join(ROOT, 'lib', 'clothContactPrint.ts'),
    join(ROOT, 'lib', 'bakeCloth.ts'),
  ],
  bundle: true, format: 'esm', platform: 'node', outdir: OUTDIR,
  outExtension: { '.js': '.mjs' },
}).catch((err) => { console.error(err); process.exit(1); });
const { createClothSheet, createClothBakeStepper, createClothContactOutlet } =
  await import(pathToFileURL(join(OUTDIR, 'bakeCloth.mjs')).href);
const { createClothContactPrint } =
  await import(pathToFileURL(join(OUTDIR, 'clothContactPrint.mjs')).href);

let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks++;
  if (!cond) { failures++; console.log(`FAIL ${name} ${detail}`); }
};
const approx = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const hashOf = (u8) => createHash('sha256').update(u8).digest('hex');
const f64 = (arr) => new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);

// ----------------------------------------------------------------
// Unit behaviour on synthetic observations (deterministic).
// ----------------------------------------------------------------
{
  const sheet = createClothSheet({ n: 4, size: 0.3, y: 0.5, start: 0 });
  // single pair equilibrates at rate 0.5 and conserves
  const p1 = createClothContactPrint(sheet, { enabled: true });
  p1.seed(0, 2);
  const used = p1.applyObservation({ frame: 0, substep: 0, contacts: [{ i: 0, j: 5, nx: 0, ny: 1, nz: 0 }] });
  check('unit: one edge used', used === 1, `used=${used}`);
  check('unit: pair equilibrates', approx(p1.concentration()[0], 1) && approx(p1.concentration()[5], 1),
    `c0=${p1.concentration()[0]} c5=${p1.concentration()[5]}`);
  check('unit: total conserved', approx(p1.totalAmount(), 2), `total=${p1.totalAmount()}`);
  // the same pair repeated and reversed in one
  // observation is a single edge
  const p2 = createClothContactPrint(sheet, { enabled: true });
  p2.seed(0, 2);
  const used2 = p2.applyObservation({
    frame: 0, substep: 0,
    contacts: [
      { i: 0, j: 5, nx: 0, ny: 1, nz: 0 },
      { i: 5, j: 0, nx: 0, ny: -1, nz: 0 },
      { i: 0, j: 5, nx: 0, ny: 1, nz: 0 },
    ],
  });
  check('unit: duplicate pair deduped', used2 === 1 && approx(p2.concentration()[0], 1) && approx(p2.concentration()[5], 1),
    `used=${used2} c0=${p2.concentration()[0]}`);
  // floor pairs carry no concentration and self pairs
  // are not edges
  const p3 = createClothContactPrint(sheet, { enabled: true });
  p3.seed(0, 2);
  const used3 = p3.applyObservation({
    frame: 0, substep: 0,
    contacts: [
      { i: 0, j: -1, nx: 0, ny: 1, nz: 0 },
      { i: 0, j: 0, nx: 0, ny: 1, nz: 0 },
    ],
  });
  check('unit: floor and self pairs ignored', used3 === 0 && approx(p3.concentration()[0], 2),
    `used=${used3} c0=${p3.concentration()[0]}`);
  // proximity candidates never enter by themselves:
  // an empty observation moves nothing
  const used4 = p3.applyObservation({ frame: 1, substep: 0, contacts: [] });
  check('unit: empty observation moves nothing', used4 === 0 && approx(p3.totalAmount(), 2));
}

// Normalisation: a vertex whose incident weights would
// sum past the unit amount is scaled by the larger
// endpoint sum (registration section 2.1).
{
  const sheet = createClothSheet({ n: 4, size: 0.3, y: 0.5, start: 0 });
  const p = createClothContactPrint(sheet, { enabled: true, exchangeRate: 0.5 });
  p.seed(0, 3);
  p.applyObservation({
    frame: 0, substep: 0,
    contacts: [
      { i: 0, j: 1, nx: 0, ny: 1, nz: 0 },
      { i: 0, j: 2, nx: 0, ny: 1, nz: 0 },
      { i: 0, j: 3, nx: 0, ny: 1, nz: 0 },
    ],
  });
  const c = p.concentration();
  check('norm: hub distributes by normalised weight', approx(c[1], 1) && approx(c[2], 1) && approx(c[3], 1),
    `c1=${c[1]} c2=${c[2]} c3=${c[3]}`);
  check('norm: hub outflow bounded by its amount', approx(c[0], 0), `c0=${c[0]}`);
  check('norm: total conserved', approx(p.totalAmount(), 3), `total=${p.totalAmount()}`);
}

// Section 2.4 conservation check: equal-area test
// particles added with opposite signs at the two ends.
{
  const sheet = createClothSheet({ n: 4, size: 0.3, y: 0.5, start: 0 });
  const p = createClothContactPrint(sheet, { enabled: true });
  p.seed(0, 2);
  p.seed(5, -2);
  check('sign: signed total starts at zero', approx(p.totalAmount(), 0));
  p.applyObservation({ frame: 0, substep: 0, contacts: [{ i: 0, j: 5, nx: 0, ny: 1, nz: 0 }] });
  const c = p.concentration();
  check('sign: opposite particles cancel through the edge', approx(c[0], 0) && approx(c[5], 0),
    `c0=${c[0]} c5=${c[5]}`);
  // antisymmetry: negating both seeds negates every
  // transfer, so the pair ends at the negated state
  const q = createClothContactPrint(sheet, { enabled: true });
  q.seed(0, -2);
  q.seed(5, 2);
  q.applyObservation({ frame: 0, substep: 0, contacts: [{ i: 0, j: 5, nx: 0, ny: 1, nz: 0 }] });
  const cq = q.concentration();
  check('sign: negated seeds negate the outcome', approx(cq[0], -c[0]) && approx(cq[5], -c[5]),
    `cq0=${cq[0]} cq5=${cq[5]}`);
  // conservation across a longer synthetic stream
  const r = createClothContactPrint(sheet, { enabled: true });
  for (let v = 0; v < 16; v++) r.seed(v, ((v * 7) % 5) - 2);
  const before = r.totalAmount();
  let seedRnd = 12345;
  const rnd = () => (seedRnd = (seedRnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let f = 0; f < 40; f++) {
    const contacts = [];
    for (let k = 0; k < 6; k++) {
      const a = Math.floor(rnd() * 16);
      const b = Math.floor(rnd() * 16);
      contacts.push({ i: a, j: b, nx: 0, ny: 1, nz: 0 });
    }
    r.applyObservation({ frame: f, substep: 0, contacts });
  }
  check('sign: total conserved over a synthetic stream', approx(r.totalAmount(), before, 1e-9),
    `before=${before} after=${r.totalAmount()}`);
}

// ----------------------------------------------------------------
// Reaction-diffusion along the cloth (section 2.2):
// fixed adjacency only, diffusion conserves, the
// reaction term grows amount where 0 < c < 1.
// ----------------------------------------------------------------
{
  const sheet = createClothSheet({ n: 6, size: 0.5, y: 0.5, start: 0 });
  const centre = 2 * 6 + 2;
  const p = createClothContactPrint(sheet, { enabled: true, diffusionRate: 0.2, reactionRate: 0 });
  p.seed(centre, 1);
  p.advanceReactionDiffusion(1);
  const c = p.concentration();
  const structural = [1 * 6 + 2, 3 * 6 + 2, 2 * 6 + 1, 2 * 6 + 3];
  const shear = [1 * 6 + 1, 1 * 6 + 3, 3 * 6 + 1, 3 * 6 + 3];
  const gains = [...structural, ...shear].map((v) => c[v]);
  check('rd: fixed neighbours gain equally in one step',
    gains.every((g) => approx(g, 0.125, 1e-12)), `gains=${gains.join(',')}`);
  check('rd: centre drains by the same total', approx(c[centre], 0, 1e-12), `centre=${c[centre]}`);
  check('rd: diffusion conserves the total', approx(p.totalAmount(), 1, 1e-12), `total=${p.totalAmount()}`);
  check('rd: distance-2 vertex untouched in one step', c[0] === 0 && c[35] === 0, `c0=${c[0]} c35=${c[35]}`);
  p.advanceReactionDiffusion(1);
  check('rd: spread reaches distance 2 on the second step', p.concentration()[0] > 0,
    `c0=${p.concentration()[0]}`);
  check('rd: diffusion still conserves', approx(p.totalAmount(), 1, 1e-12), `total=${p.totalAmount()}`);
  // reaction term alone: c -> c + rate * c * (1 - c)
  const q = createClothContactPrint(sheet, { enabled: true, diffusionRate: 0, reactionRate: 0.1 });
  q.seed(centre, 0.5);
  q.advanceReactionDiffusion(1);
  check('rd: reaction grows a partial concentration', approx(q.concentration()[centre], 0.525, 1e-12),
    `c=${q.concentration()[centre]}`);
  check('rd: reaction leaves empty vertices empty', q.concentration()[0] === 0);
  // contact edges are not diffusion adjacency: after an
  // exchange with a far-away vertex, one diffusion step
  // must match the fixed-links-only hand computation
  // exactly (a leaked contact edge would move vertex 0
  // from 0.35625 to a different value)
  const s2 = createClothContactPrint(sheet, { enabled: true, exchangeRate: 0.25, diffusionRate: 0.2, reactionRate: 0 });
  s2.seed(0, 1);
  s2.applyObservation({ frame: 0, substep: 0, contacts: [{ i: 0, j: 35, nx: 0, ny: 1, nz: 0 }] });
  const mid = s2.concentration();
  check('rd: partial exchange splits 0.75 / 0.25', approx(mid[0], 0.75, 1e-12) && approx(mid[35], 0.25, 1e-12),
    `c0=${mid[0]} c35=${mid[35]}`);
  s2.advanceReactionDiffusion(1);
  const after = s2.concentration();
  check('rd: diffusion follows fixed links, not contact edges',
    approx(after[0], 0.35625, 1e-12) && approx(after[35], 0.11875, 1e-12),
    `c0=${after[0]} c35=${after[35]}`);
  check('rd: total conserved with a contact edge present', approx(s2.totalAmount(), 1, 1e-12),
    `total=${s2.totalAmount()}`);
}

// Option validation, in the product's style.
{
  const sheet = createClothSheet({ n: 4, size: 0.3, y: 0.5, start: 0 });
  let threw = 0;
  for (const bad of [
    () => createClothContactPrint(sheet, { exchangeRate: 0 }),
    () => createClothContactPrint(sheet, { exchangeRate: 1.5 }),
    () => createClothContactPrint(sheet, { diffusionRate: -0.1 }),
    () => createClothContactPrint(sheet, { reactionRate: 2 }),
    () => createClothContactPrint(sheet, { enabled: true }).seed(999, 1),
    () => createClothContactPrint(sheet, { enabled: true }).seed(0, Number.NaN),
  ]) {
    try { bad(); } catch { threw++; }
  }
  check('api: invalid options and seeds throw', threw === 6, `threw=${threw}`);
}

// ----------------------------------------------------------------
// Fold scenes (layer B).
// ----------------------------------------------------------------
const N = 12, SIZE = 0.88, START = 0.06, YB = 0.30;
const SP = SIZE / (N - 1);
const LAYER_GAP = 0.019; // just under the solver thickness 0.02
const idx = (ix, iy) => iy * N + ix;
const BAKE_OPTS = {
  fps: 60, substeps: 10, thickness: 0.02, selfCollision: true, compliance: 0,
  bendCompliance: 1e-1, damping: 0.01, solveIterations: 2, lateCollision: true, contactFriction: 0.5,
};

// Mirror fold of one sheet: the top layer is the same
// sheet folded back over the base (left fold: base
// columns 0..5, top columns 6..11 with column 6 above
// column 5; right fold mirrored). The base and the
// fold-edge column are pinned; everything else is free.
function foldSheet(side, gap = LAYER_GAP) {
  const sheet = createClothSheet({ n: N, size: SIZE, y: YB, start: START });
  const p = sheet.state.positions;
  const pinned = [];
  for (let iy = 0; iy < N; iy++) for (let ix = 0; ix < N; ix++) {
    const i = idx(ix, iy);
    if (side === 'left') {
      if (ix <= 5) { pinned.push(i); continue; }
      p[i * 3] = START + (11 - ix) * SP;
      p[i * 3 + 1] = YB + gap;
      if (ix === 6) pinned.push(i);
    } else {
      if (ix >= 6) { pinned.push(i); continue; }
      p[i * 3] = START + (11 - ix) * SP;
      p[i * 3 + 1] = YB + gap;
      if (ix === 5) pinned.push(i);
    }
  }
  sheet.pinned = pinned;
  return sheet;
}

const topColsOf = (side) => (side === 'left' ? [6, 7, 8, 9, 10, 11] : [0, 1, 2, 3, 4, 5]);

// Asymmetric hook on the top layer, and the expected
// printed region built from the fold geometry alone
// (the mirror partner (11 - ix, iy) of each seeded
// vertex), never from the contact record.
const HOOKS = {
  left: (() => { const h = []; for (let iy = 3; iy <= 8; iy++) h.push([11, iy]); h.push([10, 8], [9, 8], [8, 8], [8, 7]); return h; })(),
  right: (() => { const h = []; for (let iy = 3; iy <= 8; iy++) h.push([0, iy]); h.push([1, 8], [2, 8], [3, 8], [3, 7]); return h; })(),
};
const expectedOf = (side) => new Set(HOOKS[side].map(([ix, iy]) => idx(11 - ix, iy)));

function runFold(side, frames, { withPrint = true, printOpts = {} } = {}) {
  const sheet = foldSheet(side);
  const outlet = createClothContactOutlet();
  const print = createClothContactPrint(sheet, { enabled: true, ...printOpts });
  for (const [ix, iy] of HOOKS[side]) print.seed(idx(ix, iy), 1);
  const stepper = createClothBakeStepper(sheet, { ...BAKE_OPTS, contactOutlet: outlet });
  const st = sheet.state;
  for (let f = 0; f < frames; f++) {
    stepper(st, f);
    if (withPrint) print.syncOutlet(outlet);
  }
  return { sheet, outlet, print };
}

function analyseFold(side) {
  const { outlet, print } = runFold(side, 60);
  const c = print.concentration();
  const expected = expectedOf(side);
  const topCols = topColsOf(side);
  const support = new Set();
  let gainTotal = 0;
  for (let v = 0; v < N * N; v++) {
    if (topCols.includes(v % N)) continue;
    if (c[v] > 1e-9) { support.add(v); gainTotal += c[v]; }
  }
  // base endpoints of the recorded cross-layer pairs:
  // the transfer may only sit on real contact pairs
  const pairBases = new Set();
  for (const rec of outlet.pairs()) {
    const aTop = topCols.includes(rec.i % N);
    const bTop = rec.j >= 0 && topCols.includes(rec.j % N);
    if (rec.j >= 0 && aTop !== bTop) pairBases.add(aTop ? rec.j : rec.i);
  }
  return { c, expected, support, gainTotal, pairBases, print, outlet };
}

for (const side of ['left', 'right']) {
  const r = analyseFold(side);
  check(`fold ${side}: total conserved`, approx(r.print.totalAmount(), 10, 1e-9),
    `total=${r.print.totalAmount()}`);
  check(`fold ${side}: every expected vertex received`, [...r.expected].every((v) => r.c[v] > 0.1),
    `gains=${[...r.expected].map((v) => r.c[v].toFixed(3)).join(',')}`);
  check(`fold ${side}: support equals the expected region`,
    r.support.size === r.expected.size && [...r.support].every((v) => r.expected.has(v)),
    `support=${[...r.support].join(',')} expected=${[...r.expected].join(',')}`);
  check(`fold ${side}: transfer sits only on recorded contact pairs`,
    [...r.support].every((v) => r.pairBases.has(v)),
    `pairBases=${[...r.pairBases].join(',')}`);
  check(`fold ${side}: printed amount is the equilibrated half`, approx(r.gainTotal, 5, 1e-6),
    `gain=${r.gainTotal}`);
}
// orientation: the two folds print mirror-image hooks
// on opposite sides, each matching its own expectation
{
  const l = analyseFold('left');
  const r = analyseFold('right');
  check('fold: left and right prints differ (orientation carried)',
    !(l.support.size === r.support.size && [...l.support].every((v) => r.support.has(v))));
  const mirror = (v) => idx(11 - (v % N), Math.floor(v / N));
  check('fold: right support is the mirror of the left support',
    r.support.size === l.support.size && [...l.support].every((v) => r.support.has(mirror(v))),
    `left=${[...l.support].join(',')} right=${[...r.support].join(',')}`);
}
// determinism: the same scene run twice prints
// byte-identical concentrations
{
  const a = runFold('left', 60).print.concentration();
  const b = runFold('left', 60).print.concentration();
  check('fold: repeated run is byte-identical', hashOf(f64(a)) === hashOf(f64(b)));
}
// contrast (a): no contact edges used -> the seed
// pattern is untouched even though the fold touches
{
  const { print } = runFold('left', 60, { withPrint: false });
  const c = print.concentration();
  let ok = true;
  for (let v = 0; v < N * N; v++) {
    const seeded = HOOKS.left.some(([ix, iy]) => idx(ix, iy) === v) ? 1 : 0;
    if (c[v] !== seeded) ok = false;
  }
  check('contrast a: without contact edges nothing transfers', ok);
}
// contrast (c): direct copying at contact does not
// conserve the amount; the exchange does
{
  const { outlet, print } = runFold('left', 60);
  const direct = new Float64Array(N * N);
  const seeded = new Set();
  for (const [ix, iy] of HOOKS.left) { direct[idx(ix, iy)] = 1; seeded.add(idx(ix, iy)); }
  let copied = 0;
  const seen = new Set();
  for (const rec of outlet.pairs()) {
    if (rec.j < 0) continue;
    const aTop = rec.i % N >= 6;
    const bTop = rec.j % N >= 6;
    if (aTop === bTop) continue;
    const top = aTop ? rec.i : rec.j;
    const base = aTop ? rec.j : rec.i;
    if (!seeded.has(top) || seen.has(base)) continue;
    seen.add(base);
    direct[base] = 1;
    copied++;
  }
  const directTotal = direct.reduce((a, x) => a + x, 0);
  check('contrast c: direct copying inflates the total', copied === 10 && approx(directTotal, 20),
    `copied=${copied} directTotal=${directTotal}`);
  check('contrast c: the exchange conserves instead', approx(print.totalAmount(), 10, 1e-9),
    `total=${print.totalAmount()}`);
}
// post-separation advance (section 2.2): after the
// exchange, reaction-diffusion spreads the print along
// the cloth on both layers and still conserves with
// the reaction off
{
  const { print } = runFold('left', 60, { printOpts: { reactionRate: 0 } });
  const before = print.concentration();
  print.advanceReactionDiffusion(30);
  const after = print.concentration();
  check('rd fold: diffusion conserves after the print', approx(print.totalAmount(), 10, 1e-9),
    `total=${print.totalAmount()}`);
  check('rd fold: print advances along the base cloth',
    after[idx(0, 2)] > 0 && before[idx(0, 2)] === 0, `after=${after[idx(0, 2)]}`);
  check('rd fold: seed advances along the flap cloth',
    after[idx(11, 2)] > 0 && before[idx(11, 2)] === 0, `after=${after[idx(11, 2)]}`);
  const t0 = print.totalAmount();
  print.advanceReactionDiffusion(0);
  check('rd fold: zero steps change nothing', approx(print.totalAmount(), t0, 1e-12));
  // with the reaction term on, partial concentrations
  // grow the total (the printed 0.5 values sit in the
  // growing band of c * (1 - c))
  const grown = runFold('left', 60).print;
  const g0 = grown.totalAmount();
  grown.advanceReactionDiffusion(5);
  check('rd fold: reaction grows the printed amount', grown.totalAmount() > g0 + 0.1,
    `before=${g0} after=${grown.totalAmount()}`);
}

// Gap fold: the same fold held apart. No contact, no
// transfer; the proximity contrast leaks across the gap.
{
  const sheet = createClothSheet({ n: N, size: SIZE, y: 0.05, start: START });
  const p = sheet.state.positions;
  const pinned = [];
  for (let iy = 0; iy < N; iy++) for (let ix = 6; ix < N; ix++) {
    const i = idx(ix, iy);
    p[i * 3] = START + (11 - ix) * SP;
    p[i * 3 + 1] = 0.11;
    pinned.push(i);
  }
  sheet.pinned = pinned;
  const outlet = createClothContactOutlet();
  const print = createClothContactPrint(sheet, { enabled: true });
  for (const [ix, iy] of HOOKS.left) print.seed(idx(ix, iy), 1);
  const stepper = createClothBakeStepper(sheet, { ...BAKE_OPTS, contactOutlet: outlet });
  const st = sheet.state;
  for (let f = 0; f < 30; f++) { stepper(st, f); print.syncOutlet(outlet); }
  const clothRecords = outlet.observations().reduce(
    (a, o) => a + o.contacts.filter((x) => x.j >= 0).length, 0);
  check('gap: no cloth-cloth contact is recorded', clothRecords === 0, `records=${clothRecords}`);
  check('gap: nothing transfers across the gap', approx(print.totalAmount(), 10, 1e-12)
    && [...expectedOf('left')].every((v) => print.concentration()[v] === 0),
    `total=${print.totalAmount()}`);
  // contrast (b): all proximity candidates within
  // 0.115 of the final positions, fed through the same
  // exchange, leak across the gap
  const prox = createClothContactPrint(sheet, { enabled: true });
  for (const [ix, iy] of HOOKS.left) prox.seed(idx(ix, iy), 1);
  const contacts = [];
  for (let a = 0; a < N * N; a++) for (let b = a + 1; b < N * N; b++) {
    const dx = p[a * 3] - p[b * 3];
    const dy = p[a * 3 + 1] - p[b * 3 + 1];
    const dz = p[a * 3 + 2] - p[b * 3 + 2];
    if (Math.sqrt(dx * dx + dy * dy + dz * dz) < 0.115) contacts.push({ i: a, j: b, nx: 0, ny: 1, nz: 0 });
  }
  prox.applyObservation({ frame: 0, substep: 0, contacts });
  let proxGain = 0;
  for (const v of expectedOf('left')) proxGain += prox.concentration()[v];
  check('gap contrast b: proximity candidates leak across the gap', proxGain > 0.05,
    `proxGain=${proxGain} pairs=${contacts.length}`);
  check('gap contrast b: the real-contact print stayed clean',
    [...expectedOf('left')].every((v) => print.concentration()[v] === 0));
}

// Disabled is the default and a strict no-op
// (section 2.2: opt-in, default off, existing paths
// pass through unchanged).
{
  const sheet = foldSheet('left');
  const outlet = createClothContactOutlet();
  const print = createClothContactPrint(sheet); // enabled defaults to false
  for (const [ix, iy] of HOOKS.left) print.seed(idx(ix, iy), 1);
  const stepper = createClothBakeStepper(sheet, { ...BAKE_OPTS, contactOutlet: outlet });
  const st = sheet.state;
  let synced = -1;
  for (let f = 0; f < 30; f++) { stepper(st, f); synced = print.syncOutlet(outlet); }
  print.advanceReactionDiffusion(5);
  const c = print.concentration();
  let ok = synced === 0;
  for (let v = 0; v < N * N; v++) {
    const seeded = HOOKS.left.some(([ix, iy]) => idx(ix, iy) === v) ? 1 : 0;
    if (c[v] !== seeded) ok = false;
  }
  check('disabled: default-off print never moves', ok, `synced=${synced}`);
}

// The print never writes the physical state: a bake
// with an active print interleaved produces the same
// state bytes as the same bake with the outlet alone.
{
  const bake = (usePrint) => {
    const sheet = foldSheet('left');
    const outlet = createClothContactOutlet();
    const print = createClothContactPrint(sheet, { enabled: true });
    for (const [ix, iy] of HOOKS.left) print.seed(idx(ix, iy), 1);
    const stepper = createClothBakeStepper(sheet, { ...BAKE_OPTS, contactOutlet: outlet });
    const st = sheet.state;
    for (let f = 0; f < 60; f++) {
      stepper(st, f);
      if (usePrint) { print.syncOutlet(outlet); if (f % 10 === 0) print.advanceReactionDiffusion(1); }
    }
    return hashOf(new Uint8Array([...f64(st.positions), ...f64(st.velocities)]));
  };
  check('readonly: print activity leaves the physical state identical', bake(true) === bake(false));
}

// Outlet consumption semantics: sync is incremental,
// and a reset outlet replays from the start.
{
  const sheet = foldSheet('left');
  const outlet = createClothContactOutlet();
  const print = createClothContactPrint(sheet, { enabled: true });
  for (const [ix, iy] of HOOKS.left) print.seed(idx(ix, iy), 1);
  const stepper = createClothBakeStepper(sheet, { ...BAKE_OPTS, contactOutlet: outlet });
  const st = sheet.state;
  for (let f = 0; f < 30; f++) { stepper(st, f); print.syncOutlet(outlet); }
  check('sync: a second sync has nothing to consume', print.syncOutlet(outlet) === 0);
  outlet.reset();
  let replayed = 0;
  for (let f = 30; f < 35; f++) { stepper(st, f); replayed += print.syncOutlet(outlet); }
  check('sync: after outlet reset the cursor rewinds and new observations apply',
    replayed === outlet.observations().length && replayed > 0,
    `replayed=${replayed} observations=${outlet.observations().length}`);
  check('sync: replay still conserves', approx(print.totalAmount(), 10, 1e-9), `total=${print.totalAmount()}`);
}

console.log(`cloth-contact-print: ${checks} checks, ${failures} failures`);
try { rmSync(OUTDIR, { recursive: true, force: true }); } catch {}
process.exit(failures === 0 ? 0 : 1);
