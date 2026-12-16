// FIX-B8-WEIGHT-CONVENTION dedicated test.
//
// The defect (a convention deviation, determined by the
// definition lead 2026-12-14,
// showcase-stage1/judgment-b8-weight-convention-correction-20261214.md):
// the B8 ReSTIR DI reservoir weight in both renderers
// divided wSum by the light count,
//   W = wSum / (max(lightCount, 1) * max(winPhat, 1e-9)),
// while the normalization contract is that the reservoir
// estimate is the full light sum F (target T1) over the
// light set the CPU handed over. The 1/L factor made the
// expected estimate F / L for L >= 2 (stage-3 series (i)
// signature: the current form's expectation is exactly
// inversely proportional to L, candidate A is L-invariant).
//
// The fix: drop the 1/L factor in both renderers,
//   W = wSum / max(winPhat, 1e-9),
// leaving the floor max(winPhat, 1e-9) and the selection
// rule (kaloPtRnd() * wSum < phat) untouched.
//
// This test proves the fix at the mechanism level:
//   Part 0 — source pins: the weight expression extracted
//     from each renderer's real source is exactly the
//     candidate-A form, carries no lightCount factor, keeps
//     the 1e-9 floor, and the selection rule is unchanged.
//     The WGSL B8 comment states the corrected convention.
//     (Landing addition, 2026-12-16, per the landing-prep
//     record: one further Part 0 pin — in each renderer the
//     dirDif and dirSpc lines each occur exactly once in
//     the form that multiplies the winner's diffuse (winCd)
//     and specular (winCs) contributions by the same wgt,
//     fixing that the weight reaches the specular side as
//     the contract requires.)
//   Part 1 — numeric twin of the reservoir loop driven by
//     the weight expression extracted from the WGSL source
//     (so the numbers below are the product formula's own,
//     not a re-typed copy):
//       (a) L=1 invariance: with a single candidate the
//           estimate equals that candidate's contribution
//           for every draw, and the extracted weight equals
//           the old form's weight at L=1 over a sweep.
//       (b) L>=2 full-sum: enumerated expectation of the
//           estimate over a midpoint draw grid equals the
//           full light sum F (the old form gives F / L).
//       (c) L-invariance (stage-3 series (i) shape): one
//           effective candidate plus gated (phat = 0)
//           lights filling lightCount to L: the estimate
//           is the candidate's contribution for every draw
//           and every L in 1..4 (the old form gives cd / L).
//       (d) floor: at L=1 with winPhat below 1e-9 the
//           weight is wSum / 1e-9 in the extracted form,
//           exactly as in the old form (the floor is not
//           part of the change).
//   Part 2 — the GL renderer's extracted weight passes
//     the same (a) and (c) checks, and the two extracted
//     expressions are the same string.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wgslSrc = readFileSync(join(root, 'lib/gpgpuPbrRender.ts'), 'utf8');
const glSrc = readFileSync(join(root, 'lib/gpgpuPbrRenderGl.ts'), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ---------- Part 0: source pins ----------
function extractWeight(src, label) {
  // The reservoir weight is the wgt assignment whose RHS is
  // built from wSum (each file also has an unrelated grid
  // filter weight named wgt).
  const hits = [...src.matchAll(/wgt = (wSum[^;]*);/g)];
  ok(`${label}: exactly one reservoir wgt assignment`, hits.length === 1);
  return hits.length === 1 ? hits[0][1].trim() : null;
}
const wgslExpr = extractWeight(wgslSrc, 'WGSL');
const glExpr = extractWeight(glSrc, 'GL');

ok('WGSL: weight is the candidate-A form', wgslExpr === 'wSum / max(winPhat, 1e-9)');
ok('GL: weight is the candidate-A form', glExpr === 'wSum / max(winPhat, 1e-9)');
ok('WGSL: weight carries no lightCount factor', wgslExpr !== null && !wgslExpr.includes('lightCount'));
ok('GL: weight carries no lightCount factor', glExpr !== null && !glExpr.includes('lightCount'));
ok('WGSL: floor max(winPhat, 1e-9) kept', wgslExpr !== null && wgslExpr.includes('max(winPhat, 1e-9)'));
ok('GL: floor max(winPhat, 1e-9) kept', glExpr !== null && glExpr.includes('max(winPhat, 1e-9)'));
ok('WGSL: selection rule unchanged',
  (wgslSrc.match(/kaloPtRnd\(\) \* wSum < phat/g) || []).length === 1);
ok('GL: selection rule unchanged',
  (glSrc.match(/kaloPtRnd\(\) \* wSum < phat/g) || []).length === 1);
ok('WGSL: B8 comment states the corrected convention',
  wgslSrc.includes('W = wSum / max(phat, 1e-9)'));
ok('WGSL: B8 comment no longer states the old convention',
  !wgslSrc.includes('W = wSum / (M * phat)'));
ok('GL: B8 comment states the corrected convention',
  glSrc.includes('W = wSum / max(phat, 1e-9)'));
ok('both renderers: dirDif and dirSpc each occur exactly once and share the same wgt (weight reaches the specular side)',
  [wgslSrc, glSrc].every((src) =>
    (src.match(/dirDif = thr \* winCd \* visW \* wgt;/g) || []).length === 1 &&
    (src.match(/dirSpc = thr \* winCs \* visW \* wgt;/g) || []).length === 1));

// ---------- numeric twin driven by the extracted expression ----------
function weightFn(expr) {
  if (expr === null) return null;
  const js = expr
    .replaceAll('u.lightCount', 'lightCount')
    .replaceAll('f32(', '(')
    .replaceAll('float(', '(');
  // eslint-disable-next-line no-new-func
  return new Function('wSum', 'winPhat', 'lightCount',
    `'use strict'; const max = Math.max; return (${js});`);
}
const oldWeight = (wSum, winPhat, lightCount) =>
  wSum / (Math.max(lightCount, 1) * Math.max(winPhat, 1e-9));

// Mirror of the shader reservoir loop: candidates in order,
// phat <= 0 candidates are gated out before any draw; each
// passing candidate adds to wSum and draws once; the winner
// is replaced when draw * wSum < phat. The estimate for the
// winner is cd * W(final wSum, winPhat, lightCount).
function runTwin(cands, lightCount, W, draws) {
  let wSum = 0, winPhat = 0, winCd = 0, di = 0;
  for (const c of cands) {
    if (c.phat <= 0) continue;
    wSum += c.phat;
    const u = draws[di++];
    if (u * wSum < c.phat) { winPhat = c.phat; winCd = c.cd; }
  }
  if (winPhat <= 0) return 0;
  return winCd * W(wSum, winPhat, lightCount);
}

// Enumerate the midpoint grid over the draws the loop
// actually consumes (one per passing candidate).
function enumeratedMean(cands, lightCount, W, G) {
  const nDraws = cands.filter((c) => c.phat > 0).length;
  const draws = new Array(nDraws).fill(0);
  let total = 0, count = 0;
  const rec = (k) => {
    if (k === nDraws) { total += runTwin(cands, lightCount, W, draws); count++; return; }
    for (let g = 0; g < G; g++) { draws[k] = (g + 0.5) / G; rec(k + 1); }
  };
  rec(0);
  return total / count;
}

function part1(W, label) {
  if (W === null) { ok(`${label}: weight extractable`, false); return; }
  // (a) L=1 invariance, per draw and per weight sweep.
  const single = [{ phat: 2.5, cd: 0.8 }];
  let aExact = true;
  for (let g = 0; g < 64; g++) {
    const est = runTwin(single, 1, W, [(g + 0.5) / 64]);
    if (est !== 0.8) aExact = false;
  }
  ok(`${label} (a): L=1 estimate is the candidate contribution for every draw`, aExact);
  let aSweep = true;
  for (const wSum of [1e-12, 1e-9, 0.001, 0.5, 1, 2.5, 37.25, 1e6]) {
    for (const winPhat of [1e-12, 1e-9, 0.001, 0.25, 1, 2.5, 900]) {
      if (W(wSum, winPhat, 1) !== oldWeight(wSum, winPhat, 1)) aSweep = false;
    }
  }
  ok(`${label} (a): extracted weight equals the old form at L=1 over a sweep`, aSweep);

  // (b) L>=2: enumerated expectation equals the full sum F.
  const cands3 = [
    { phat: 1.0, cd: 0.30 }, { phat: 2.0, cd: 0.50 }, { phat: 0.5, cd: 0.20 },
  ];
  const F3 = 0.30 + 0.50 + 0.20;
  const mean3 = enumeratedMean(cands3, 3, W, 36);
  ok(`${label} (b): L=3 enumerated expectation equals F within grid tolerance`,
    Math.abs(mean3 - F3) / F3 < 0.04);
  ok(`${label} (b): L=3 enumerated expectation is separated from F / L`,
    Math.abs(mean3 - F3 / 3) / F3 > 0.10);
  const cands2 = [{ phat: 0.7, cd: 0.44 }, { phat: 1.3, cd: 0.56 }];
  const F2 = 0.44 + 0.56;
  const mean2 = enumeratedMean(cands2, 2, W, 60);
  ok(`${label} (b): L=2 enumerated expectation equals F within grid tolerance`,
    Math.abs(mean2 - F2) / F2 < 0.04);

  // (c) series (i) shape: one effective candidate, the rest
  // gated out, lightCount = L. Estimate is cd for every
  // draw and every L (old form: cd / L).
  let cExact = true;
  for (let L = 1; L <= 4; L++) {
    const cands = [{ phat: 1.6, cd: 0.80755 }];
    for (let k = 1; k < L; k++) cands.push({ phat: 0, cd: 0 });
    for (let g = 0; g < 64; g++) {
      const est = runTwin(cands, L, W, [(g + 0.5) / 64]);
      if (est !== 0.80755) cExact = false;
    }
  }
  ok(`${label} (c): estimate is L-invariant in the series-(i) shape`, cExact);

  // (d) floor at L=1: winPhat below 1e-9 divides by 1e-9,
  // exactly the old form's floor behaviour.
  ok(`${label} (d): floor weight at L=1 is wSum / 1e-9`,
    W(3e-9, 5e-10, 1) === 3e-9 / 1e-9 && W(3e-9, 5e-10, 1) === oldWeight(3e-9, 5e-10, 1));
}

part1(weightFn(wgslExpr), 'WGSL');
part1(weightFn(glExpr), 'GL');

// ---------- Part 2: cross-renderer identity ----------
ok('WGSL and GL weight expressions are the same string', wgslExpr !== null && wgslExpr === glExpr);

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
