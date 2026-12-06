// FIX-GS15-PAYLOADUV — splat columns depth-stage payloadUv
// arithmetic (GS-15 condition 1, component C).
//
// Determined 2026-12-06 (showcase-stage1/
// judgment-gs15-diag-frame-stage-determination-20261206.md):
// on the AMD/Metal path the float decomposition in
// SPLAT_COLUMNS_SORT_DEPTH_FRAG —
//   payloadUv = (vec2(mod(k, S), floor(k / S)) + 0.5) / S
// mis-evaluated for slot k = 3 at payload side S = 3: the
// quotient 3/3 came back a hair below 1, so floor gave 0 and
// mod gave 3, slot 3 stored the payload uv (1.1667, 0.1667)
// instead of (0.1667, 0.5), the vertex fetch clamped to
// payload texel 2, and payload texel 3 was never consumed.
// The fix decomposes k with INTEGER division / modulo,
// which are exact on every path and agree with the float
// form wherever the float form happened to be exact.
// Pinned here (node side):
//  (a) source pins: the fragment uses the integer form and
//      no longer contains the float decomposition; the
//      pre-existing pins (uSplatCountF / pad depth /
//      payloadUv) still hold;
//  (b) the integer decomposition inverts the row-major
//      layout exactly for every slot of every
//      representative payload side, and agrees with the
//      CPU twin (splatColumnsSortEntry) at side 3 — the
//      failing geometry — for every slot of the sort grid;
//  (c) the failure mode is a property of the float form:
//      with the quotient evaluated one float32 ulp below
//      the exact integer, the float form reproduces the
//      observed broken uv, while the integer form has no
//      quotient to perturb.
// The real-GPU behaviour is a gate-side item (the GS-15
// condition-1 re-measurement after integration), NOT
// judged here.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-gs15-payloaduv-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const arrApprox = (a, b, eps = 1e-6) => a.length === b.length && a.every((v, i) => approx(v, b[i], eps));

await build({
  stdin: {
    contents: `
      export { SPLAT_COLUMNS_SORT_DEPTH_FRAG } from './components/gpgpuShaderSimulationSort.ts';
      export { splatColumnsSortEntry, SPLAT_COLUMNS_PAD_VIEW_Z } from './lib/gpgpuSplatColumns.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const { SPLAT_COLUMNS_SORT_DEPTH_FRAG, splatColumnsSortEntry, SPLAT_COLUMNS_PAD_VIEW_Z } = await import(pathToFileURL(BUNDLE).href);
  const FRAG = SPLAT_COLUMNS_SORT_DEPTH_FRAG;

  // ── (a) source pins ──────────────────────────────────
  check('fragment declares highp int precision',
    FRAG.includes('precision highp int;'));
  check('slot index is formed as an int',
    FRAG.includes('int k = int(floor(vUv.y * uSortTexSizeF)) * sortSize + int(floor(vUv.x * uSortTexSizeF));'));
  check('pad test compares ints',
    FRAG.includes('if (k >= int(uSplatCountF + 0.5))'));
  check('payload decomposition is integer division / modulo',
    FRAG.includes('int payloadSize = int(uPayloadTexSizeF + 0.5);')
      && FRAG.includes('vec2 payloadUv = (vec2(k % payloadSize, k / payloadSize) + 0.5) / uPayloadTexSizeF;'));
  check('float decomposition is gone',
    !FRAG.includes('mod(k,') && !FRAG.includes('floor(k /'),
    'float mod/floor decomposition still present');
  check('pre-existing pins still hold (count uniform, pad depth, payloadUv)',
    FRAG.includes('uSplatCountF') && FRAG.includes('-1.0e18') && FRAG.includes('payloadUv')
      && SPLAT_COLUMNS_PAD_VIEW_Z === -1e18);

  // ── (b) integer decomposition inverts the layout ─────
  // The GLSL int form computes col = k % S, row = k / S
  // (truncating division of non-negative ints). In JS the
  // same operations on these ranges are exact.
  const intUv = (k, s) => [((k % s) + 0.5) / s, (Math.floor(k / s) + 0.5) / s];
  const SIDES = [2, 3, 4, 5, 6, 7, 8, 10, 16, 17, 31, 100, 256, 1000, 1024, 2048];
  let layoutOk = true;
  let layoutDetail = '';
  for (const s of SIDES) {
    const total = s * s;
    for (let k = 0; k < total; k++) {
      const col = k % s;
      const row = Math.floor(k / s);
      if (!(col >= 0 && col < s && row >= 0 && row < s && col + row * s === k)) {
        layoutOk = false;
        layoutDetail = `side ${s} slot ${k}: col ${col} row ${row}`;
        break;
      }
      const uv = intUv(k, s);
      if (Math.floor(uv[0] * s) !== col || Math.floor(uv[1] * s) !== row) {
        layoutOk = false;
        layoutDetail = `side ${s} slot ${k}: uv ${uv} does not decode to (${col}, ${row})`;
        break;
      }
    }
    if (!layoutOk) break;
  }
  check('integer decomposition inverts the row-major layout for every slot of every representative side',
    layoutOk, layoutDetail);

  // ── (b) agreement with the CPU twin at the failing geometry ──
  // Side 3 payload (ceil(√6)), sort grid side 4, count 6 —
  // the GS-15 diagnostic scene's geometry. The twin reads
  // only count / texSize / centerData.
  const twinCols = { count: 6, texSize: 3, centerData: new Float32Array(9 * 4) };
  const IDENTITY_VIEW = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  let twinOk = true;
  let twinDetail = '';
  for (let slot = 0; slot < 16; slot++) {
    const entry = splatColumnsSortEntry(twinCols, slot, IDENTITY_VIEW);
    if (slot >= twinCols.count) {
      if (!(entry.viewZ === SPLAT_COLUMNS_PAD_VIEW_Z && entry.uv[0] === 0 && entry.uv[1] === 0)) {
        twinOk = false;
        twinDetail = `slot ${slot}: expected pad, got ${JSON.stringify(entry)}`;
        break;
      }
    } else if (!arrApprox(entry.uv, intUv(slot, 3))) {
      twinOk = false;
      twinDetail = `slot ${slot}: twin uv ${entry.uv} != integer form ${intUv(slot, 3)}`;
      break;
    }
  }
  check('CPU twin agrees with the integer form at side 3 for every sort-grid slot',
    twinOk, twinDetail);
  check('slot 3 carries the canonical payload uv (0.1667, 0.5)',
    arrApprox(splatColumnsSortEntry(twinCols, 3, IDENTITY_VIEW).uv, [0.5 / 3, 1.5 / 3], 1e-9),
    JSON.stringify(splatColumnsSortEntry(twinCols, 3, IDENTITY_VIEW).uv));

  // ── (c) the failure mode belongs to the float form ───
  // GLSL mod(x, y) = x - y * floor(x / y). Evaluate the old
  // form for k = 3, S = 3 with the quotient perturbed one
  // float32 ulp below the exact value 1 (the largest
  // float32 below 1 is 1 - 2^-24): the observed broken uv
  // (1.1667, 0.1667) comes back. With the exact quotient
  // the float form is canonical — which is why the defect
  // only appeared on the path whose division is inexact.
  const floatFormUv = (k, s, quotient) => {
    const row = Math.floor(quotient);
    const col = k - s * row;
    return [(col + 0.5) / s, (row + 0.5) / s];
  };
  const qExact = Math.fround(3 / 3);
  const qBelow = 1 - 2 ** -24;
  check('float form with the exact quotient is canonical',
    arrApprox(floatFormUv(3, 3, qExact), intUv(3, 3), 1e-9),
    JSON.stringify(floatFormUv(3, 3, qExact)));
  check('float form with the quotient one ulp below reproduces the observed broken uv',
    arrApprox(floatFormUv(3, 3, qBelow), [(3 + 0.5) / 3, (0 + 0.5) / 3], 1e-9),
    JSON.stringify(floatFormUv(3, 3, qBelow)));
  check('integer form has no quotient: 3 % 3 = 0 and 3 / 3 = 1 exactly',
    [3 % 3 === 0, Math.floor(3 / 3) === 1, arrApprox(intUv(3, 3), [(0 + 0.5) / 3, (1 + 0.5) / 3], 1e-9)].every((v) => v));

  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
