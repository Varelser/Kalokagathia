// Phase B unit A: PCG sampler opt-in for the product PT renderer.
//
// The default (key off) keeps the original LCG sampler
// byte-identical; the opt-in form is the prototype's PCG hash
// (Jarzynski & Olano 2020 RXS-M-XS). This suite checks the JS
// twins of the exact WGSL arithmetic for distribution quality
// (uniformity, inter-stream decorrelation — the LCG's structural
// weakness — and serial correlation), determinism, and the
// wiring pins. GPU-side agreement lives in the unit's harness.
// Note (landing, 2026-12-15): the f32 rounding recorded in
// lib/gpgpuPbrRender.ts -- PCG draws whose word is 2^32 - 128 or
// above converting to exactly 1.0, and the WGSL-side clamp to
// 0.99999994 -- cannot be reproduced by these JS twins (their
// f64 arithmetic never yields 1.0 here), so this suite does not
// pin them; the clamp is a WGSL-only guard.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const u32 = (x) => x >>> 0;
const imul = Math.imul;

// --- exact twins of the WGSL generators --------------------------
function lcgStream(px, py, s) {
  let state = u32(px * 1973 + py * 9277 + s * 26699 + 1);
  return () => { state = u32(imul(state, 1664525) + 1013904223); return (state >>> 8) / 16777216; };
}
function pcgScramble(x) {
  const w = u32(imul(u32((x >>> u32((x >>> 28) + 4)) ^ x), 277803737));
  return u32((w >>> 22) ^ w);
}
function pcgStream(px, py, s) {
  let x = u32(px * 1973 + py * 9277 + s * 26699 + 1442695041);
  x = u32(imul(x, 747796405) + 2891336453);
  let state = pcgScramble(x);
  return () => { state = u32(imul(state, 747796405) + 2891336453); return pcgScramble(state) / 4294967296; };
}

// --- uniformity + serial correlation ------------------------------
function uniformity(streamFn, label) {
  const BINS = 100;
  const bins = new Float64Array(BINS);
  let n = 0, sum = 0;
  const draws = [];
  for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) {
    const rnd = streamFn(px, py, 0);
    for (let i = 0; i < 64; i++) { const v = rnd(); bins[Math.min(BINS - 1, Math.floor(v * BINS))]++; draws.push(v); n++; sum += v; }
  }
  const mean = sum / n;
  const expected = n / BINS;
  let chi2 = 0;
  for (const b of bins) chi2 += (b - expected) * (b - expected) / expected;
  // lag-1 serial correlation over the concatenated draw order
  let sxy = 0, sxx = 0, syy = 0, mx = 0, my = 0;
  const m = draws.length - 1;
  for (let i = 0; i < m; i++) { mx += draws[i]; my += draws[i + 1]; }
  mx /= m; my /= m;
  for (let i = 0; i < m; i++) { const dx = draws[i] - mx, dy = draws[i + 1] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  const lag1 = sxy / Math.sqrt(sxx * syy);
  console.log(`  ${label}: n=${n} mean=${mean.toFixed(5)} chi2=${chi2.toFixed(1)} (df=99) lag1=${lag1.toFixed(4)}`);
  return { mean, chi2, lag1 };
}
{
  const L = uniformity(lcgStream, 'LCG');
  const P = uniformity(pcgStream, 'PCG');
  check('both generators are uniform (mean within 0.002 of 0.5, chi2 < 160)',
    Math.abs(L.mean - 0.5) < 0.002 && Math.abs(P.mean - 0.5) < 0.002 && L.chi2 < 160 && P.chi2 < 160,
    `L mean ${L.mean} chi2 ${L.chi2}; P mean ${P.mean} chi2 ${P.chi2}`);
  check('serial correlation is negligible for both (|lag1| < 0.01)',
    Math.abs(L.lag1) < 0.01 && Math.abs(P.lag1) < 0.01, `L ${L.lag1} P ${P.lag1}`);
}

// --- inter-stream decorrelation (the structural point) -----------
function pearson(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = a[i] - ma, dy = b[i] - mb; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxy / Math.sqrt(sxx * syy);
}
{
  const N = 8192;
  const lA = [], lB = [], pA = [], pB = [], lDiff = new Set(), pDiff = new Set();
  for (let px = 0; px < N; px++) {
    const a = lcgStream(px, 100, 0)(), b = lcgStream(px + 1, 100, 0)();
    lA.push(a); lB.push(b); lDiff.add(Math.round((b - a) * 16777216));
    const c = pcgStream(px, 100, 0)(), d = pcgStream(px + 1, 100, 0)();
    pA.push(c); pB.push(d); pDiff.add(Math.round((d - c) * 16777216));
  }
  const rL = pearson(lA, lB), rP = pearson(pA, pB);
  console.log(`  adjacent-pixel first draws: LCG r=${rL.toFixed(4)} distinctDiffs=${lDiff.size}; PCG r=${rP.toFixed(4)} distinctDiffs=${pDiff.size}`);
  check('LCG adjacent streams are structurally locked (few distinct first-draw differences)',
    lDiff.size <= 8, `distinct=${lDiff.size}`);
  check('PCG adjacent streams are decorrelated (|r| < 0.05, differences spread)',
    Math.abs(rP) < 0.05 && pDiff.size > 4000, `r=${rP} distinct=${pDiff.size}`);
}

// --- determinism ---------------------------------------------------
{
  const a = pcgStream(37, 91, 5), b = pcgStream(37, 91, 5);
  let same = true;
  for (let i = 0; i < 1000; i++) if (a() !== b()) same = false;
  check('PCG stream is deterministic (same seed, same sequence)', same);
  const c = pcgStream(37, 91, 6);
  const a2 = pcgStream(37, 91, 5);
  let differs = false;
  for (let i = 0; i < 16; i++) if (a2() !== c()) differs = true;
  check('a different sample index gives a different stream', differs);
}

// --- wiring pins ---------------------------------------------------
{
  const render = read('lib/gpgpuPbrRender.ts');
  check('WGSL keeps the LCG form (default path byte-present)',
    render.includes('gSeed = gSeed * 1664525u + 1013904223u;') && render.includes('gPhSeed = gPhSeed * 1664525u + 1013904223u;'));
  check('WGSL carries the PCG form for both generators',
    (render.match(/747796405u/g) || []).length >= 4 && (render.match(/277803737u/g) || []).length >= 4);
  check('sampler switch rides uniform float 137 (written through the float view)',
    render.includes('f[137] = scene.extensions?.pcgSampler ? 1 : 0;'));
  check('both uniform structs name samplerPcg', (render.match(/samplerPcg: f32/g) || []).length === 2);
  check('extensions resolve the key', render.includes('pcgSampler: config.gpgpuPbrPcgSampler === true,'));
  check('default extensions keep the sampler off', render.includes('pcgSampler: false,'));
  check('config default is false', read('lib/appStateDefaultGpgpu.ts').includes('gpgpuPbrPcgSampler: false,'));
  check('config type is boolean', read('types/configGpgpu.ts').includes('gpgpuPbrPcgSampler: boolean;'));
  check('AI catalog lists the key as a boolean', read('lib/aiControlCatalog.ts').includes("['gpgpuPbrPcgSampler',"));
  const registry = JSON.parse(read('lib/keyRegistry/key_registry.json'));
  const record = JSON.parse(read('scripts/validate-keys.fingerprint.json'));
  check('registry holds the key at 2,019 with a matching fingerprint record',
    registry.keyCount === 2074 && registry.keys.some((k) => k.key === 'gpgpuPbrPcgSampler') && record.keyCount === 2074, // re-pinned by PBR-OIDNH (#205 landing, 2026-12-15): 2,019 -> 2,020 keys // re-pinned by PBR-RESTIR-F rev2 (#285, 2026-12-16): 2,020 -> 2,022 keys // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
    `${registry.keyCount}/${record.keyCount}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
