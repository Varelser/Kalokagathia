// REVIEW2B-S3-8 dedicated test: kaloPtGridHit's DDA loop cap and
// the grazing-ray start offset (WGSL lib/gpgpuPbrRender.ts and the
// GLSL twin lib/gpgpuPbrRenderGl.ts).
//
// The traversal parameters (loop cap form / start-offset form /
// start-cell clamp) are extracted from the real shader sources,
// and faithful JS ports of kaloPtGridClip / kaloPtSphHit /
// kaloPtGridHit are driven with the extracted form:
//  - scenario A (diagonal): a ray crossing a 64^3 grid diagonally
//    visits 3 * 64 - 2 = 190 cells; the fixed cap of 160 stops the
//    traversal at 160 and never tests the far-corner particle.
//  - scenario B (grazing): a ray whose chord inside the grid is
//    shorter than 1e-4 starts outside the grid with the fixed
//    offset and tests 0 cells; the chord-capped offset starts
//    inside and hits the grazed cell's particle.
//  - scenario C (invariance): 120 random interior rays on a small
//    grid give identical (t, index) under the old and new forms.
// Run: node scripts/review2b-s3-8-gridhit.test.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures += 1;
}
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;

// ---- form extraction from the real shader sources --------------------------
function extractFnBody(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return null;
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

function extractForm(src, marker) {
  const body = extractFnBody(src, marker);
  if (!body) return { cap: null, nudge: null, clampStart: false };
  let cap = null;
  if (/it < 160/.test(body)) cap = 'fixed160';
  if (/it < 3 \* d/.test(body)) cap = 'gridDim3';
  let nudge = null;
  if (/clip\.x \+ 1e-4/.test(body)) nudge = 'fixed';
  if (/min\(1e-4, 0\.5 \* \(clip\.y - clip\.x\)\)/.test(body)) nudge = 'minChord';
  const clampStart = /clamp\((vec3i|ivec3)\(floor\(\(p - u\.gridMin\)/.test(body);
  return { cap, nudge, clampStart };
}

const wgslSrc = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRender.ts'), 'utf8');
const glslSrc = readFileSync(join(ROOT, 'lib', 'gpgpuPbrRenderGl.ts'), 'utf8');
const wgslForm = extractForm(wgslSrc, 'fn kaloPtGridHit(');
const glslForm = extractForm(glslSrc, 'vec2 kaloPtGridHit(');
const OLD_FORM = { cap: 'fixed160', nudge: 'fixed', clampStart: false };
const NEW_FORM = { cap: 'gridDim3', nudge: 'minChord', clampStart: true };

// ---- faithful JS ports -------------------------------------------------------
function makeGrid({ gridDim, gridCell = 1, gridMin = [0, 0, 0], particles }) {
  const cells = new Map();
  particles.forEach((p, idx) => {
    const c = [0, 1, 2].map((a) => Math.min(gridDim - 1, Math.max(0, Math.floor((p.c[a] - gridMin[a]) / gridCell))));
    const key = (c[2] * gridDim + c[1]) * gridDim + c[0];
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(idx);
  });
  return { gridDim, gridCell, gridMin, particles, cells };
}

function sphHit(ro, rd, c, r) {
  const oc = [ro[0] - c[0], ro[1] - c[1], ro[2] - c[2]];
  const b = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
  const cc = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - r * r;
  const h = b * b - cc;
  if (h < 0) return -1;
  const s = Math.sqrt(h);
  const t0 = -b - s;
  if (t0 > 1e-3) return t0;
  const t1 = -b + s;
  if (t1 > 1e-3) return t1;
  return -1;
}

function gridClip(g, ro, rd, tMax) {
  const bmin = g.gridMin;
  const bmax = [0, 1, 2].map((a) => g.gridMin[a] + g.gridDim * g.gridCell);
  let t0 = 0;
  let t1 = tMax;
  for (let a = 0; a < 3; a += 1) {
    const inv = 1 / rd[a];
    let ta = (bmin[a] - ro[a]) * inv;
    let tb = (bmax[a] - ro[a]) * inv;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t1 < t0) return [-1, -1];
  }
  return [t0, t1];
}

function gridHit(g, ro, rd, tMax, anyHit, form) {
  const clip = gridClip(g, ro, rd, tMax);
  if (clip[0] < 0) return { hit: [-1, -1], visited: 0 };
  let bestT = tMax;
  let bestIdx = -1;
  const nudge = form.nudge === 'minChord' ? Math.min(1e-4, 0.5 * (clip[1] - clip[0])) : 1e-4;
  const p = [0, 1, 2].map((a) => ro[a] + rd[a] * (clip[0] + nudge));
  let cell = [0, 1, 2].map((a) => Math.floor((p[a] - g.gridMin[a]) / g.gridCell));
  if (form.clampStart) cell = cell.map((v) => Math.min(g.gridDim - 1, Math.max(0, v)));
  const step = rd.map((v) => Math.sign(v));
  const inv = rd.map((v) => 1 / Math.max(Math.abs(v), 1e-9));
  const tDelta = inv.map((v) => g.gridCell * v);
  const tNext = [0, 0, 0];
  for (let a = 0; a < 3; a += 1) {
    const boundary = g.gridMin[a] + (cell[a] + (step[a] > 0 ? 1 : 0)) * g.gridCell;
    tNext[a] = Math.abs(rd[a]) > 1e-9 ? Math.abs((boundary - ro[a]) * inv[a]) : 1e30;
  }
  const d = g.gridDim;
  const cap = form.cap === 'gridDim3' ? 3 * d : 160;
  let visited = 0;
  for (let it = 0; it < cap; it += 1) {
    if (cell.some((v) => v < 0 || v >= d)) break;
    visited += 1;
    const key = (cell[2] * d + cell[1]) * d + cell[0];
    const list = g.cells.get(key) ?? [];
    for (const pi of list) {
      const pp = g.particles[pi];
      const t = sphHit(ro, rd, pp.c, pp.r);
      if (t > 1e-3 && t < bestT) {
        bestT = t;
        bestIdx = pi;
        if (anyHit) return { hit: [bestT, bestIdx + 1], visited };
      }
    }
    const tCell = Math.min(tNext[0], tNext[1], tNext[2]);
    if (tCell > bestT && bestIdx >= 0) break;
    if (tNext[0] <= tNext[1] && tNext[0] <= tNext[2]) { cell[0] += step[0]; tNext[0] += tDelta[0]; }
    else if (tNext[1] <= tNext[2]) { cell[1] += step[1]; tNext[1] += tDelta[1]; }
    else { cell[2] += step[2]; tNext[2] += tDelta[2]; }
  }
  return { hit: [bestIdx >= 0 ? bestT : -1, bestIdx + 1], visited };
}

const norm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / l);
};
// Independent analytic ray-sphere t (projection form).
function analyticT(ro, rd, c, r) {
  const oc = [c[0] - ro[0], c[1] - ro[1], c[2] - ro[2]];
  const proj = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
  const dist2 = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2];
  const perp2 = dist2 - proj * proj;
  if (perp2 > r * r) return -1;
  return proj - Math.sqrt(r * r - perp2);
}

// ---- source pins --------------------------------------------------------------
check('WGSL: DDA cap form is 3 * gridDim', wgslForm.cap === 'gridDim3', `cap=${wgslForm.cap}`);
check('WGSL: start offset form is min(1e-4, half chord)', wgslForm.nudge === 'minChord', `nudge=${wgslForm.nudge}`);
check('WGSL: start cell is clamped into the grid', wgslForm.clampStart === true);
check('GLSL: DDA cap form is 3 * gridDim', glslForm.cap === 'gridDim3', `cap=${glslForm.cap}`);
check('GLSL: start offset form is min(1e-4, half chord)', glslForm.nudge === 'minChord', `nudge=${glslForm.nudge}`);
check('GLSL: start cell is clamped into the grid', glslForm.clampStart === true);

// ---- scenario A: diagonal through a 64^3 grid ----------------------------------
const diagGrid = makeGrid({ gridDim: 64, particles: [{ c: [63.5, 63.5, 63.5], r: 0.4 }] });
const diagRo = [-1, -1, -1];
const diagRd = norm([1, 1, 1]);
const diagExpectedT = analyticT(diagRo, diagRd, [63.5, 63.5, 63.5], 0.4);

for (const [name, form] of [['WGSL', wgslForm], ['GLSL', glslForm]]) {
  const res = gridHit(diagGrid, diagRo, diagRd, 200, false, form);
  check(`diagonal (${name} form): visits all 190 cells`, res.visited === 190, `visited=${res.visited}`);
  check(`diagonal (${name} form): far-corner particle hit at the analytic t`,
    res.hit[1] === 1 && near(res.hit[0], diagExpectedT), `hit=${res.hit}`);
}

// ---- scenario B: grazing ray (chord < 1e-4) --------------------------------------
const grazeGrid = makeGrid({ gridDim: 64, particles: [{ c: [0.5, 63.5, 32.5], r: 0.6 }] });
const grazeRo = [-0.00001, 64 - 2e-6, 32.5];
const grazeRd = norm([1, 0.04, 0]);
const grazeClip = gridClip(grazeGrid, grazeRo, grazeRd, 10);

for (const [name, form] of [['WGSL', wgslForm], ['GLSL', glslForm]]) {
  const res = gridHit(grazeGrid, grazeRo, grazeRd, 10, false, form);
  check(`grazing (${name} form): grazed cell is tested and its particle hit (chord ${grazeClip[1] - grazeClip[0]} < 1e-4)`,
    res.visited >= 1 && res.hit[1] === 1, `visited=${res.visited} hit=${res.hit}`);
}

// ---- defect-mechanism pins (old form, independent of the sources) ----------------
{
  const res = gridHit(diagGrid, diagRo, diagRd, 200, false, OLD_FORM);
  check('old form: diagonal traversal stops at 160 cells and misses the far particle',
    res.visited === 160 && res.hit[1] === 0, `visited=${res.visited} hit=${res.hit}`);
}
{
  const res = gridHit(grazeGrid, grazeRo, grazeRd, 10, false, OLD_FORM);
  check('old form: grazing ray starts outside the grid, visits 0 cells and misses',
    res.visited === 0 && res.hit[1] === 0, `visited=${res.visited} hit=${res.hit}`);
}

// ---- scenario C: invariance on ordinary rays --------------------------------------
{
  // Deterministic PRNG (mulberry32 shape) for a reproducible cloud.
  let a = 123456789;
  const rand = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const particles = [];
  for (let i = 0; i < 40; i += 1) {
    particles.push({ c: [1 + rand() * 14, 1 + rand() * 14, 1 + rand() * 14], r: 0.45 });
  }
  const g = makeGrid({ gridDim: 16, particles });
  let identical = true;
  let identicalAny = true;
  for (let i = 0; i < 120; i += 1) {
    const ro = [2 + rand() * 12, 2 + rand() * 12, 2 + rand() * 12];
    const rd = norm([rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]);
    const o = gridHit(g, ro, rd, 30, false, OLD_FORM);
    const n = gridHit(g, ro, rd, 30, false, NEW_FORM);
    if (o.hit[0] !== n.hit[0] || o.hit[1] !== n.hit[1]) identical = false;
    const oa = gridHit(g, ro, rd, 30, true, OLD_FORM);
    const na = gridHit(g, ro, rd, 30, true, NEW_FORM);
    if (oa.hit[0] !== na.hit[0] || oa.hit[1] !== na.hit[1]) identicalAny = false;
  }
  check('invariance: 120 random interior rays, old and new forms agree on (t, index)', identical);
  check('invariance: anyHit (shadow) form also agrees on the same rays', identicalAny);
}

// ---- normal-ray offset invariance ---------------------------------------------------
{
  const clip = gridClip(diagGrid, diagRo, diagRd, 200);
  const nudge = Math.min(1e-4, 0.5 * (clip[1] - clip[0]));
  check('normal rays (chord >= 2e-4) keep the 1e-4 start offset', nudge === 1e-4, `chord=${clip[1] - clip[0]}`);
}

// ---- small grid: the proportional cap does not bind early ---------------------------
{
  const g32 = makeGrid({ gridDim: 32, particles: [{ c: [31.5, 31.5, 31.5], r: 0.4 }] });
  const res = gridHit(g32, diagRo, diagRd, 200, false, wgslForm);
  check('small grid (32^3): diagonal visits all 94 cells and hits',
    res.visited === 94 && res.hit[1] === 1, `visited=${res.visited} hit=${res.hit}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
