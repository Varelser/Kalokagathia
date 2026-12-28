// PBR-RESTIR-F dedicated test (unit F, 2026-12-14).
// Rev2 re-issue (2026-12-16, #285): the same stages and lines,
// with the source pins re-pointed at the re-allocated form —
// temporal flag at float 127 (the padW2A slot), spatial flag
// at float 115 (the padB2 slot), record textures at WGSL
// bindings 26..29 (prev) / 32..35 (cur) and GL units 8/9/10,
// the merge composed onto unit E's 256-light loop, and the
// registry at 2,022 keys. The re-allocation record is
// PBR_RESTIR_F_REVISION2_IMPLEMENTATION_RECORD_20261216.md.
//
// Unit F adds spatiotemporal reuse to the B8 ReSTIR direct
// reservoir: the previous batch's merged record of the same
// pixel (temporal) and of its 4 neighbours (spatial) joins
// an explicit-denominator merge at the primary hit —
//   a_s = c_s * W_s * h_d(Y_s),  A = sum a_s,  C = sum c_s,
//   winner drawn in proportion to a_s,
//   W_d = A / (C * max(h_d(Y_d), 1e-9))
// (theory note A-4, conclusion 2). The initial reservoir
// always takes part with c = 1 (support-coverage floor);
// reused sources are capped at M_CAP = 20 per batch (D1);
// the spatial neighbourhood is the fixed 4-neighbourhood of
// the PREVIOUS batch only (D4); C_eff is not used (D3).
//
// The verification stages below are the pre-registered
// design (design-pbr-restir-f, section 5; the lines were
// fixed by judgment D2 before any measurement):
//   stage 0 — OFF equivalence: with reuse off, the initial
//     reservoir is the B8 form bit for bit (the factored
//     evaluation consumes the same draws in the same order;
//     pinned structurally on the real sources + numerically
//     on the extracted weight expression).
//   stage 1 — initial convention: the initial reservoir's
//     enumerated expectation is the full light sum F.
//   stage 2 — one merge: the invariant W_d * C * h_d(Y_d)
//     = A holds; the merged estimate of a static scene is
//     unbiased (the 95% CI of the signed mean relative
//     error contains 0); a source that passes the checks
//     but re-evaluates to h_d = 0 adds confidence but no
//     contribution, an invalid source adds neither; the
//     M_CAP cap applies to the used confidence.
//   stage 3 — factorial contrast {none, temporal, spatial,
//     both} on a static non-uniform scene: with both on,
//     mean |relative error| <= 0.05 and p95 <= 0.20 against
//     the plain-loop reference, and the estimate variance
//     does not exceed the no-reuse mode. A second scene
//     with mismatched supports records the spatial mode's
//     structural negative bias numerically (design 3.7).
//   stage 4 — invalidation boundaries: a generation
//     mismatch or a batch gap over 4 makes the record
//     unusable; after a scene change the next batch's
//     merge is the initial reservoir alone (ghost <= 1
//     batch).
//   stage 5 — long-term correlation: error trajectory,
//     winner persistence and ancestor overlap recorded at
//     1 / 8 / 32 / 128 batches (no line; the record itself
//     is the deliverable, monotonicity is diagnostic only).
// Stage 6 (the iMac formal frame) is out of this unit's
// scope; the GPU-side behaviour is pinned structurally
// here and measured there.
//
// The numeric stages drive a scalar CPU twin of the merge
// (the shader's arithmetic mirrored operation for
// operation); the source pins bind the twin to the real
// WGSL / GLSL text.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.restirf-bundle-${process.pid}.mjs`);
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; } else { fail++; console.log('FAIL', name, detail); }
};

const wgslSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrRender.ts'), 'utf8');
const glSrc = readFileSync(join(ROOT, 'lib/gpgpuPbrRenderGl.ts'), 'utf8');

await build({
  stdin: {
    contents: `
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_RESTIR_GEN_OFFSET,
        buildPbrRenderUniformData, pbrRenderSceneFromConfig,
        resolvePbrRenderParams, resolvePbrRenderExtensions,
        pbrRestirSceneSignature, PBR_RENDER_EXTENSIONS_OFF,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ── Part 0: uniform placement (no new bytes) ───────────────
ok('uniform size unchanged at 640 bytes (the current tree size; the unit adds no bytes)', M.PBR_RENDER_UNIFORM_SIZE === 640);
ok('restirGen offset is the pad1 word (228)', M.PBR_RENDER_RESTIR_GEN_OFFSET === 228);
{
  const scene = M.pbrRenderSceneFromConfig(
    { gpgpuPbrBaseColor: '#ffffff', gpgpuLightEnabled: true, gpgpuLightIntensity: 2.2 },
    { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } },
  );
  const params = M.resolvePbrRenderParams({ gpgpuPbrRenderQuality: 3 });
  const flags = (cfg) => {
    const s = { ...scene, extensions: M.resolvePbrRenderExtensions(cfg) };
    const f = new Float32Array(M.buildPbrRenderUniformData(s, params, 0, 64, 64));
    return [f[127], f[115]];
  };
  ok('extensions OFF: reuse flag words are 0', flags({}).join() === '0,0');
  ok('temporal key: float 127 = 1, 115 = 0',
    flags({ gpgpuPbrRenderRestirTemporal: true }).join() === '1,0');
  ok('spatial key: float 127 = 0, 115 = 1',
    flags({ gpgpuPbrRenderRestirSpatial: true }).join() === '0,1');
  const ext = M.resolvePbrRenderExtensions({ gpgpuPbrRenderRestirTemporal: true });
  ok('resolve: restirTemporal stands from its key', ext.restirTemporal === true && ext.restirSpatial === false);
  ok('OFF constant: both reuse flags false',
    M.PBR_RENDER_EXTENSIONS_OFF.restirTemporal === false && M.PBR_RENDER_EXTENSIONS_OFF.restirSpatial === false);
}
// Generation signature: stable, scene-sensitive, and blind
// to the per-batch / per-patch words.
{
  const scene = M.pbrRenderSceneFromConfig(
    { gpgpuPbrBaseColor: '#ffffff', gpgpuLightEnabled: true, gpgpuLightIntensity: 2.2 },
    { camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 } },
  );
  const params = M.resolvePbrRenderParams({ gpgpuPbrRenderQuality: 3 });
  const buf = M.buildPbrRenderUniformData(scene, params, 40, 64, 64);
  const sig = M.pbrRestirSceneSignature(buf);
  ok('signature is stable for the same block', M.pbrRestirSceneSignature(buf) === sig);
  const perBatch = new Uint32Array(buf.slice(0));
  perBatch[40] += 4; // sampleStart
  perBatch[57] = 9; // restirGen itself
  perBatch[111] = 12345; // photonTotal (float bits as u32 pattern is fine for the hash)
  perBatch[128] = 1; perBatch[129] = 1; // BVH flag words
  ok('signature ignores sampleStart / gen / photonTotal / BVH flags',
    M.pbrRestirSceneSignature(perBatch.buffer) === sig);
  const moved = new Uint32Array(buf.slice(0));
  moved[64] ^= 0x3f800000; // first light position word
  ok('signature changes when a light word changes',
    M.pbrRestirSceneSignature(moved.buffer) !== sig);
}

// ── Part 1: source pins ────────────────────────────────────
const pins = [
  ['WGSL record prev data bindings 26..28', wgslSrc, '@binding(26) var restirPrevData0: texture_2d<f32>;'],
  ['WGSL record prev meta binding 29', wgslSrc, '@binding(29) var restirPrevMeta: texture_2d<u32>;'],
  ['WGSL record cur data binding 32', wgslSrc, '@binding(32) var restirCurData0: texture_storage_2d<rgba32float, write>;'],
  ['WGSL record cur meta binding 35', wgslSrc, '@binding(35) var restirCurMeta: texture_storage_2d<rgba32uint, write>;'],
  ['WGSL record load reads the meta plane as uint', wgslSrc, 'let m = textureLoad(restirPrevMeta, tc, 0);'],
  ['WGSL record store writes the meta plane as uint', wgslSrc, 'textureStore(restirCurMeta, tc, vec4u(lastT.rLi, u.restirGen, u.sampleStart / 4u, lastT.rValid));'],
  ['WGSL struct carries restirGen', wgslSrc, 'gridDim: u32, restirGen: u32, pad2: u32, pad3: u32'],
  ['WGSL struct carries the spatial flag (float 115)', wgslSrc, 'sss: f32, sssRadius: f32, manyLights: f32, restirSpatial: f32'],
  ['WGSL struct carries the temporal flag (float 127)', wgslSrc, 'iridescenceThickness: f32, restirTemporal: f32'],
  ['WGSL merge denominator form', wgslSrc, 'mA / (mC * max(sH[win], 1e-9))'],
  ['WGSL M_CAP literal', wgslSrc, 'min(cCf[k], 20.0)'],
  ['WGSL initial weight is the B8 form', wgslSrc, 'let wgt = wSum / max(winPhat, 1e-9);'],
  ['WGSL source-0 factored identity', wgslSrc, 'let a0 = 1.0 * w0 * winPhat;'],
  ['WGSL spatial distance threshold (2% of meshRadius)', wgslSrc, 'distance(rec.hitP, hitP) > 0.02 * u.meshRadius'],
  ['WGSL spatial normal threshold (0.9)', wgslSrc, 'dot(rec.nrm, n) < 0.9'],
  ['WGSL batch gap cap (4)', wgslSrc, '(curBatch - r.batch) <= 4u'],
  ['WGSL batch derivation', wgslSrc, 'u.sampleStart / 4u'],
  ['WGSL record write gate (I2, last sample)', wgslSrc, 'if (tracedLast && u.restir == 1u && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5))'],
  ['WGSL merge draws behind the reservoir', wgslSrc, 'let pick = kaloPtRnd() * mA;'],
  ['WGSL lazy record allocation', wgslSrc, 'const ensureRestirTexs = (): void => {'],
  ['WGSL generation patch word', wgslSrc, 'PBR_RENDER_RESTIR_GEN_OFFSET'],
  ['GLSL struct carries restirGen', glSrc, 'uint gridDim; uint restirGen; uint pad2; uint pad3;'],
  ['GLSL struct carries the spatial flag (float 115)', glSrc, 'float sss; float sssRadius; float manyLights; float restirSpatial;'],
  ['GLSL struct carries the temporal flag (float 127)', glSrc, 'float iridescenceThickness; float restirTemporal;'],
  ['GLSL merge denominator form', glSrc, 'mA / (mC * max(sH[win], 1e-9))'],
  ['GLSL M_CAP literal', glSrc, 'min(cCf[k], 20.0)'],
  ['GLSL initial weight is the B8 form', glSrc, 'float wgt = wSum / max(winPhat, 1e-9);'],
  ['GLSL record samplers', glSrc, 'uniform sampler2D uRestirPrevA;'],
  ['GLSL record outputs at 5/6/7', glSrc, 'layout(location = 5) out vec4 outRestirA;'],
  ['GLSL meta packing guards the 3-bit light index (rev2)', glSrc, '(lastT.rValid != 0u && lastT.rLi < 8u) ? 1u : 0u'],
  ['GLSL float32-rung gate', glSrc, "ctx.format === 'float32'"],
  ['GLSL generation clears the sets', glSrc, 'const clearRestirSets = (): void => {'],
];
for (const [name, src, needle] of pins) ok(name, src.includes(needle));
// Binding-budget counts on the trace WGSL itself (revision
// 2026-12-14): the submitted buffer form of this unit failed
// pipeline creation at the stage-6 rehearsal because nothing
// counted the storage declarations — the trace stage was
// already at the per-stage storage-buffer limit and the two
// record buffers pushed it over. These counts pin the
// budgets the texture form now lives within: storage buffers
// <= 10 (the product's own PBR_RENDER_STORAGE_BUFFER_LIMIT),
// storage textures <= 4 and sampled textures <= 16 (the
// WebGPU defaults the product negotiates against).
{
  const marker = 'PBR_RENDER_COMPUTE_WGSL = /* wgsl */ `';
  const start = wgslSrc.indexOf(marker);
  const traceWgsl = start >= 0 ? wgslSrc.slice(start + marker.length, wgslSrc.indexOf('`;', start)) : '';
  ok('trace WGSL extracted for the binding counts', traceWgsl.length > 10000);
  const nStorageBufs = (traceWgsl.match(/@binding\(\d+\) var<storage/g) || []).length;
  ok('trace WGSL storage-buffer declarations within the limit of 10',
    nStorageBufs >= 1 && nStorageBufs <= 10, `count=${nStorageBufs}`);
  const nStorageTexs = (traceWgsl.match(/@binding\(\d+\) var \w+: texture_storage_2d</g) || []).length;
  ok('trace WGSL storage-texture declarations within the default limit of 4',
    nStorageTexs === 4, `count=${nStorageTexs}`);
  const nSampledTexs = (traceWgsl.match(/@binding\(\d+\) var \w+: texture_2d</g) || []).length;
  ok('trace WGSL sampled-texture declarations within the default limit of 16',
    nSampledTexs === 15 && nSampledTexs <= 16, `count=${nSampledTexs}`);
  ok('no record storage buffers remain in the trace WGSL',
    !/restir\w+:\s*array</.test(traceWgsl) && !traceWgsl.includes('var<storage, read> restir'));
}
// The claim limitations ride in both kernels' comments.
ok('WGSL comment: confidence is not a sample count',
  wgslSrc.includes('a merge weight, NOT an'));
ok('GLSL comment: confidence is not a sample count',
  glSrc.includes('a merge weight, NOT an'));
ok('WGSL comment: spatial structural bias stated',
  wgslSrc.includes('Spatial') && wgslSrc.includes('structural negative bias'));
ok('GLSL comment: spatial structural bias stated',
  glSrc.includes('structural') && glSrc.includes('negative bias'));
// Key registration pins.
{
  const files = {
    types: readFileSync(join(ROOT, 'types/configGpgpu.ts'), 'utf8'),
    defaults: readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8'),
    descriptions: readFileSync(join(ROOT, 'lib/parameterDescriptions.ts'), 'utf8'),
    panel: readFileSync(join(ROOT, 'lib/panelToggleEntries.ts'), 'utf8'),
    catalog: readFileSync(join(ROOT, 'lib/aiControlCatalog.ts'), 'utf8'),
    ui: readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayGpgpu.tsx'), 'utf8'),
  };
  for (const key of ['gpgpuPbrRenderRestirTemporal', 'gpgpuPbrRenderRestirSpatial']) {
    ok(`key ${key} in types`, files.types.includes(`${key}: boolean;`));
    ok(`key ${key} in defaults (false)`, files.defaults.includes(`${key}: false,`));
    ok(`key ${key} in descriptions`, files.descriptions.includes(`${key}: '`));
    ok(`key ${key} in panel entries`, files.panel.includes(`key: '${key}'`));
    ok(`key ${key} in AI catalog`, files.catalog.includes(`['${key}',`));
    ok(`key ${key} in panel UI`, files.ui.includes(`updateConfig('${key}', v)`));
  }
  const reg = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
  ok('registry keyCount is 2022', reg.keyCount === 2074 && reg.keys.length === 2074); // re-pinned by xp3-wind-mass (U1-3 landing, 2026-12-20): 2,022 -> 2,023 keys // re-pinned by U1-5 sprite-smoke-shading (landing, 2026-12-20): 2,023 -> 2,027 keys // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 2,027 -> 2,031 keys, fingerprint e023dca5… -> d4d6a189… // re-pinned by U2-2 u2-2-force-house (landing, 2026-12-21): 2,031 -> 2,035 keys, fingerprint d4d6a189… -> 0c587a8f… // re-pinned by U2-3+U2-4+U2-5 bundle (landing, 2026-12-21): 2,035 -> 2,037 keys, fingerprint 0c587a8f… -> 361faba4… // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 2,037 -> 2,040 keys, fingerprint 361faba4… -> 3b8507db… // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 2,040 -> 2,051 keys, fingerprint 3b8507db… -> c4e369df… // re-pinned by U3-1 (landing, 2026-12-22): 2,051 -> 2,052 keys, fingerprint c4e369df… -> f1b90d7f… // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 2,052 -> 2,057 keys, fingerprint f1b90d7f… -> 87710b30… // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 2,057 -> 2,068 keys, fingerprint 87710b30… -> a3a36edf… // re-pinned by #477 477-u34-authored-joints (landing, 2026-12-23): 2,068 -> 2,069 keys, fingerprint a3a36edf… -> 2f3da4ae… // re-pinned by #480 480-nbody-tree (landing, 2026-12-23): 2,069 -> 2,070 keys, fingerprint 2f3da4ae… -> 5379a084… // re-pinned by U4-3a u43a-flip3d-wiring (landing, 2026-12-24): 2,070 -> 2,071 keys // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 2,071 -> 2,074 keys
  for (const key of ['gpgpuPbrRenderRestirTemporal', 'gpgpuPbrRenderRestirSpatial']) {
    const e = reg.keys.find((k) => k.key === key);
    ok(`registry entry ${key} (boolean, default false)`,
      e !== undefined && e.type === 'boolean' && e.default === false);
  }
}

// ── The scalar CPU twin ────────────────────────────────────
// Deterministic LCG (the shader's constants), so every run
// of this test measures the same streams. Each light has a
// target value phat (the reservoir's sampling weight, the
// shader's max-channel target) and a contribution f (the
// shader's cd for the winning light): the estimate is
// W * f(Y), whose expectation is sum f — with f != phat the
// per-sample estimate has real variance, as in the shader.
function makeRnd(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) / 16777216;
  };
}
function initialReservoir(hd, rnd) {
  let wSum = 0, winPhat = 0, winLi = -1;
  for (let li = 0; li < hd.length; li++) {
    const phat = hd[li];
    if (phat <= 0) continue;
    wSum += phat;
    if (rnd() * wSum < phat) { winPhat = phat; winLi = li; }
  }
  return { wSum, winPhat, winLi };
}
// One merge, mirroring the shader operation for operation.
// hd / fd: the destination's per-light target / contribution
// values. sources: [{ li, W, C, valid, gen, batch }].
function mergeTwin(hd, fd, r0, sources, rnd, curGen, curBatch) {
  const sA = [], sH = [], sLi = [];
  let A = 0, C = 0;
  if (r0 && r0.winPhat > 0) {
    const w0 = r0.wSum / Math.max(r0.winPhat, 1e-9);
    const a0 = 1.0 * w0 * r0.winPhat;
    sA.push(a0); sH.push(r0.winPhat); sLi.push(r0.winLi);
    A += a0; C += 1.0;
  }
  for (const s of sources) {
    if (!recordUsable(s, curGen, curBatch, hd.length)) continue;
    const h = hd[s.li] ?? 0;
    const ck = Math.min(s.C, 20);
    const ak = ck * s.W * h;
    sA.push(ak); sH.push(h); sLi.push(s.li);
    A += ak; C += ck;
  }
  if (A <= 0) return { valid: false, A, C, winLi: -1, W: 0, est: 0, hWin: 0 };
  let win = 0;
  for (let k = 0; k < sA.length; k++) if (sA[k] > 0) win = k;
  const pick = rnd() * A;
  let run = 0;
  for (let k = 0; k < sA.length; k++) {
    run += sA[k];
    if (pick < run) { win = k; break; }
  }
  const W = A / (C * Math.max(sH[win], 1e-9));
  return { valid: true, A, C, winLi: sLi[win], W, est: W * (fd[sLi[win]] ?? 0), hWin: sH[win] };
}
// The record checks of design 3.5 (the shader's
// kaloPtRestirUsable): stands, current generation, not from
// the future, at most 4 batches old, light in range.
function recordUsable(r, curGen, curBatch, lightCount) {
  return r.valid === true && r.gen === curGen
    && r.batch <= curBatch && (curBatch - r.batch) <= 4 && r.li < lightCount;
}

// ── Stage 0 + 1: OFF equivalence & initial convention ──────
function extractWeight(src) {
  const hits = [...src.matchAll(/wgt = (wSum[^;]*);/g)];
  return hits.length === 1 ? hits[0][1].trim() : null;
}
{
  const wgslExpr = extractWeight(wgslSrc);
  const glExpr = extractWeight(glSrc);
  ok('stage 0: WGSL weight extractable and B8-shaped',
    wgslExpr === 'wSum / max(winPhat, 1e-9)', String(wgslExpr));
  ok('stage 0: GLSL weight extractable and B8-shaped',
    glExpr === 'wSum / max(winPhat, 1e-9)', String(glExpr));
  ok('stage 0: merge is gated behind the reuse flags (WGSL)',
    wgslSrc.includes('let reuseF = first && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5);'));
  ok('stage 0: merge is gated behind the reuse flags (GLSL)',
    glSrc.includes('bool reuseF = first && (u.restirTemporal > 0.5 || u.restirSpatial > 0.5);'));
  // Numeric: the initial reservoir alone (the reuse-off
  // path). The estimate is f(win) * wSum / winPhat; its
  // enumerated expectation is sum f.
  const runLoop = (hd, fd, draws) => {
    let di = 0;
    const rnd = () => draws[di++];
    const r = initialReservoir(hd, rnd);
    if (r.winPhat <= 0) return 0;
    return fd[r.winLi] * (r.wSum / Math.max(r.winPhat, 1e-9));
  };
  const enumMean = (hd, fd, G) => {
    const n = hd.filter((p) => p > 0).length;
    const draws = new Array(n).fill(0);
    let total = 0, count = 0;
    const rec = (k) => {
      if (k === n) { total += runLoop(hd, fd, draws); count++; return; }
      for (let g = 0; g < G; g++) { draws[k] = (g + 0.5) / G; rec(k + 1); }
    };
    rec(0);
    return total / count;
  };
  const hd3 = [0.30, 0.50, 0.20], fd3 = [0.345, 0.425, 0.20];
  const F3 = fd3.reduce((a, c) => a + c, 0);
  ok('stage 1: L=3 enumerated expectation equals sum f',
    Math.abs(enumMean(hd3, fd3, 36) - F3) / F3 < 0.04, String(enumMean(hd3, fd3, 36)));
  const hd2 = [0.44, 0.56], fd2 = [0.506, 0.476];
  const F2 = fd2.reduce((a, c) => a + c, 0);
  ok('stage 1: L=2 enumerated expectation equals sum f',
    Math.abs(enumMean(hd2, fd2, 60) - F2) / F2 < 0.04, String(enumMean(hd2, fd2, 60)));
  let inv = true;
  for (let L = 1; L <= 4; L++) {
    const hd = [0.80755, ...new Array(L - 1).fill(0)];
    const fd = [0.93, ...new Array(L - 1).fill(0)];
    for (let g = 0; g < 64; g++) {
      if (runLoop(hd, fd, [(g + 0.5) / 64]) !== 0.93) inv = false;
    }
  }
  ok('stage 1: single effective candidate is L-invariant', inv);
}

// ── Stage 2: one merge ─────────────────────────────────────
{
  const hd = [0.30, 0.50, 0.20];
  const fd = [0.345, 0.425, 0.20];
  const F = fd.reduce((a, c) => a + c, 0);
  // (a) the invariant W_d * C * h_d(Y_d) = A, randomized.
  {
    const rnd = makeRnd(1234567);
    let holds = true;
    for (let t = 0; t < 2000; t++) {
      const r0 = initialReservoir(hd, rnd);
      const sources = [0, 1].map(() => ({
        li: Math.floor(rnd() * 3), W: 0.2 + rnd() * 3, C: 1 + Math.floor(rnd() * 30),
        valid: true, gen: 7, batch: 10,
      }));
      const m = mergeTwin(hd, fd, r0, sources, rnd, 7, 10);
      if (m.valid && Math.abs(m.W * m.C * m.hWin - m.A) > 1e-9 * Math.max(1, m.A)) holds = false;
    }
    ok('stage 2: invariant W_d * C * h_d(Y_d) = A holds', holds);
  }
  // (b) unbiasedness of one temporal merge in a static
  // scene: the source record is a previous batch's initial
  // reservoir of the same pixel (C = 1, first generation).
  {
    const rnd = makeRnd(987654321);
    const N = 60000;
    let sum = 0, sumSq = 0;
    for (let t = 0; t < N; t++) {
      const srcR = initialReservoir(hd, rnd);
      const source = srcR.winPhat > 0
        ? { li: srcR.winLi, W: srcR.wSum / Math.max(srcR.winPhat, 1e-9), C: 1, valid: true, gen: 7, batch: 9 }
        : null;
      const r0 = initialReservoir(hd, rnd);
      const m = mergeTwin(hd, fd, r0, source ? [source] : [], rnd, 7, 10);
      const est = m.valid ? m.est : 0;
      sum += est; sumSq += est * est;
    }
    const mean = sum / N;
    const sd = Math.sqrt(Math.max(0, sumSq / N - mean * mean));
    const se = sd / Math.sqrt(N);
    const relErr = (mean - F) / F;
    const ciLo = relErr - 1.96 * se / F, ciHi = relErr + 1.96 * se / F;
    ok('stage 2: 95% CI of the signed mean relative error contains 0',
      ciLo <= 0 && 0 <= ciHi, `relErr=${relErr.toFixed(5)} CI=[${ciLo.toFixed(5)}, ${ciHi.toFixed(5)}]`);
    console.log(`  stage 2 measurement: mean=${mean.toFixed(5)} F=${F.toFixed(5)} relErr=${relErr.toFixed(5)} 95%CI=[${ciLo.toFixed(5)}, ${ciHi.toFixed(5)}]`);
  }
  // (c) the confidence distinction: a usable source whose
  // winner re-evaluates to h_d = 0 adds confidence but no
  // contribution; an invalid source adds neither.
  {
    const hdGate = [0.30, 0.0, 0.20]; // light 1 gated at the destination
    const r0 = { wSum: 0.5, winPhat: 0.5, winLi: 0 };
    const dead = { li: 1, W: 2.0, C: 6, valid: true, gen: 7, batch: 10 };
    const rnd = makeRnd(42);
    const mDead = mergeTwin(hdGate, hdGate, r0, [dead], rnd, 7, 10);
    ok('stage 2: h_d = 0 source adds confidence, no contribution',
      mDead.C === 7 && Math.abs(mDead.A - 0.5) < 1e-12, `A=${mDead.A} C=${mDead.C}`);
    const stale = { li: 1, W: 2.0, C: 6, valid: true, gen: 6, batch: 10 };
    const mStale = mergeTwin(hdGate, hdGate, r0, [stale], rnd, 7, 10);
    ok('stage 2: invalid source adds neither',
      mStale.C === 1 && Math.abs(mStale.A - 0.5) < 1e-12, `A=${mStale.A} C=${mStale.C}`);
    const big = { li: 2, W: 1.0, C: 500, valid: true, gen: 7, batch: 10 };
    const mBig = mergeTwin(hdGate, hdGate, r0, [big], rnd, 7, 10);
    ok('stage 2: M_CAP caps the used confidence at 20',
      mBig.C === 21, `C=${mBig.C}`);
    const mNone = mergeTwin(hdGate, hdGate, null, [stale], rnd, 7, 10);
    ok('stage 2: no valid source and no R0 winner means no estimate',
      mNone.valid === false && mNone.C === 0);
  }
}

// ── Stage 4: invalidation boundaries ───────────────────────
{
  const hd = [0.30, 0.50, 0.20];
  const r0 = { wSum: 0.5, winPhat: 0.5, winLi: 0 };
  const base = { li: 2, W: 1.5, C: 4, valid: true, gen: 7, batch: 10 };
  const used = (patch) => {
    const m = mergeTwin(hd, hd, r0, [{ ...base, ...patch }], makeRnd(7), 7, 14);
    return m.C > 1;
  };
  ok('stage 4: batch gap of exactly 4 is usable', used({ batch: 10 }) === true);
  ok('stage 4: batch gap of 5 is not usable', used({ batch: 9 }) === false);
  ok('stage 4: a future record is not usable', used({ batch: 15 }) === false);
  ok('stage 4: a generation mismatch is not usable', used({ gen: 8 }) === false);
  ok('stage 4: an invalid record is not usable', used({ valid: false }) === false);
  // Ghost: after a scene change (generation bump), the merge
  // with the old record equals the R0-only merge draw for
  // draw on identical streams.
  const draws = [0.13, 0.57, 0.91, 0.33];
  const mkStream = () => { let i = 0; return () => draws[i++ % draws.length]; };
  const ghost = mergeTwin(hd, hd, initialReservoir(hd, mkStream()), [{ ...base, gen: 6 }], mkStream(), 7, 14);
  const clean = mergeTwin(hd, hd, initialReservoir(hd, mkStream()), [], mkStream(), 7, 14);
  ok('stage 4: after a generation bump the merge is R0 alone (ghost <= 1 batch)',
    ghost.est === clean.est && ghost.C === clean.C, `ghost=${ghost.est} clean=${clean.est}`);
}

// ── Stages 3 + 5: the factorial scene ──────────────────────
// An 8x8 patch of shading points on a smooth surface
// (spacing 0.05, meshRadius 10, so neighbours pass the 2%
// distance check and the 0.9 normal check). Three lights
// whose target values vary smoothly across the patch (a
// non-uniform scene: the full sum varies by tens of percent
// across the patch, a few percent per pixel step — the
// scale at which direct light varies over a continuous
// surface). Contributions carry per-light ratios q, so the
// per-sample estimate has real variance.
const GRID = 8, MESH_R = 10;
const Q = [1.15, 0.85, 1.0];
const scenePhat = (x, y) => [
  0.55 * (1 + 0.25 * Math.sin(x * 0.22) * Math.cos(y * 0.17)),
  0.35 * (1 + 0.25 * Math.cos(x * 0.15 + 1.0) * Math.sin(y * 0.25)),
  0.25 * (1 + 0.25 * Math.sin(x * 0.12 + y * 0.19)),
];
const sceneF = (x, y) => scenePhat(x, y).map((p, i) => p * Q[i]);
const sceneHitP = (x, y) => [x * 0.05, y * 0.05, 0.02 * Math.sin(x * 0.22) * Math.cos(y * 0.17)];
const sceneNormal = (x, y) => {
  const n = [0.08 * Math.sin(x * 0.2), 0.08 * Math.cos(y * 0.17), 1];
  const l = Math.hypot(...n);
  return n.map((v) => v / l);
};
function runFactorial(mode, batches, phatFn, fFn, seedBase) {
  let records = Array.from({ length: GRID }, () => new Array(GRID).fill(null));
  const estByBatch = [];
  for (let b = 1; b <= batches; b++) {
    const ests = new Float64Array(GRID * GRID);
    const next = Array.from({ length: GRID }, () => new Array(GRID).fill(null));
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
      const hd = phatFn(x, y);
      const fd = fFn(x, y);
      const rnd = makeRnd(seedBase + b * 100000 + y * 1000 + x * 17 + mode.length * 7919);
      const r0 = initialReservoir(hd, rnd);
      const sources = [];
      const pushRec = (rec, sx, sy) => {
        if (!rec) return;
        if (sx !== x || sy !== y) {
          const hp = sceneHitP(sx, sy), dp = sceneHitP(x, y);
          if (Math.hypot(hp[0] - dp[0], hp[1] - dp[1], hp[2] - dp[2]) > 0.02 * MESH_R) return;
          const ns = sceneNormal(sx, sy), nd = sceneNormal(x, y);
          if (ns[0] * nd[0] + ns[1] * nd[1] + ns[2] * nd[2] < 0.9) return;
        }
        sources.push({ li: rec.li, W: rec.W, C: rec.C, valid: true, gen: 0, batch: rec.batch });
      };
      if (mode === 'temporal' || mode === 'both') pushRec(records[y][x], x, y);
      if (mode === 'spatial' || mode === 'both') {
        if (x > 0) pushRec(records[y][x - 1], x - 1, y);
        if (x < GRID - 1) pushRec(records[y][x + 1], x + 1, y);
        if (y > 0) pushRec(records[y - 1][x], x, y - 1);
        if (y < GRID - 1) pushRec(records[y + 1][x], x, y + 1);
      }
      const m = mergeTwin(hd, fd, r0, sources, rnd, 0, b);
      ests[y * GRID + x] = m.valid ? m.est : 0;
      if (m.valid) next[y][x] = { li: m.winLi, W: m.W, C: m.C, batch: b };
    }
    estByBatch.push(ests);
    records = next;
  }
  return { estByBatch, records };
}
{
  const B = 48, WARM = 8;
  const modes = ['none', 'temporal', 'spatial', 'both'];
  const results = {};
  for (const mode of modes) {
    const { estByBatch } = runFactorial(mode, B, scenePhat, sceneF, 555000);
    const acc = new Float64Array(GRID * GRID);
    let varSum = 0;
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
      const i = y * GRID + x;
      let mean = 0;
      for (let b = WARM; b < B; b++) mean += estByBatch[b][i];
      mean /= (B - WARM);
      acc[i] = mean;
      let v = 0;
      for (let b = WARM; b < B; b++) v += (estByBatch[b][i] - mean) ** 2;
      varSum += v / (B - WARM);
    }
    const rel = [];
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
      const F = sceneF(x, y).reduce((a, c) => a + c, 0);
      rel.push(Math.abs(acc[y * GRID + x] - F) / F);
    }
    rel.sort((a, b2) => a - b2);
    const meanRel = rel.reduce((a, c) => a + c, 0) / rel.length;
    const p95 = rel[Math.floor(0.95 * (rel.length - 1))];
    results[mode] = { meanRel, p95, varAvg: varSum / (GRID * GRID) };
    console.log(`  stage 3 [${mode}]: mean|relErr|=${meanRel.toFixed(4)} p95=${p95.toFixed(4)} var=${results[mode].varAvg.toFixed(5)}`);
  }
  ok('stage 3: both on — mean |relative error| <= 0.05 (registered line)',
    results.both.meanRel <= 0.05, String(results.both.meanRel));
  ok('stage 3: both on — p95 |relative error| <= 0.20 (registered line)',
    results.both.p95 <= 0.20, String(results.both.p95));
  ok('stage 3: estimate variance does not grow with reuse',
    results.both.varAvg <= results.none.varAvg,
    `both=${results.both.varAvg} none=${results.none.varAvg}`);
  // Mismatched supports, brightness held equal: light 2 is
  // gated on the left half and its share is redistributed
  // over lights 0 / 1 there, so both halves carry the same
  // full sum per pixel and brightness transfer across the
  // boundary cancels. What remains is the pure support
  // mechanism of design 3.7: a right-half record whose
  // winner is light 2 adds confidence but no contribution
  // at a left-half destination, diluting W_d — the
  // structural negative bias, recorded numerically here.
  const gatedPhat = (x, y) => {
    const hd = scenePhat(x, y);
    if (x < GRID / 2) {
      const share = hd[2];
      hd[0] += share * (0.55 / 0.90);
      hd[1] += share * (0.35 / 0.90);
      hd[2] = 0;
    }
    return hd;
  };
  const gatedF = (x, y) => gatedPhat(x, y).map((p, i) => p * Q[i]);
  const signedBias = (mode) => {
    const { estByBatch } = runFactorial(mode, B, gatedPhat, gatedF, 777000);
    let sum = 0, n = 0;
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID / 2; x++) {
      const F = gatedF(x, y).reduce((a, c) => a + c, 0);
      let mean = 0;
      for (let b = WARM; b < B; b++) mean += estByBatch[b][y * GRID + x];
      mean /= (B - WARM);
      sum += (mean - F) / F; n++;
    }
    return sum / n;
  };
  const biasSpatial = signedBias('spatial');
  const biasTemporal = signedBias('temporal');
  const biasSpatialRaw = (() => {
    const { estByBatch } = runFactorial('spatial', B, scenePhat, sceneF, 777000);
    let sum = 0, n = 0;
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID / 2; x++) {
      const F = sceneF(x, y).reduce((a, c) => a + c, 0);
      let mean = 0;
      for (let b = WARM; b < B; b++) mean += estByBatch[b][y * GRID + x];
      mean /= (B - WARM);
      sum += (mean - F) / F; n++;
    }
    return sum / n;
  })();
  console.log(`  stage 3 [support mismatch, equal brightness]: spatial signed bias=${biasSpatial.toFixed(4)} temporal signed bias=${biasTemporal.toFixed(4)}`);
  console.log(`  stage 3 [support mismatch, uncompensated]: spatial signed bias=${biasSpatialRaw.toFixed(4)} (cross-boundary brightness transfer dominates at scene level)`);
  ok('stage 3: support-mismatch biases recorded numerically (finite)',
    Number.isFinite(biasSpatial) && Number.isFinite(biasTemporal) && Number.isFinite(biasSpatialRaw));
  // The negative half of the design 3.7 mechanism, pinned at
  // the unit level where it is isolable: a source whose
  // winner is gated at the destination adds its confidence
  // to C but nothing to A, so the merged estimate shrinks
  // by exactly C / (C + c) against the same initial
  // reservoir. (At scene level the dilution is opposed by
  // the phat-ratio transfer of shared winners, which is why
  // the scene measurements above are records, not a line.)
  {
    const hdM = [0.5, 0.3, 0.0]; // light 2 gated at the destination
    const r0M = { wSum: 0.5, winPhat: 0.5, winLi: 0 };
    const alone = mergeTwin(hdM, hdM, r0M, [], makeRnd(3), 0, 5);
    const dead = { li: 2, W: 3.0, C: 4, valid: true, gen: 0, batch: 5 };
    const diluted = mergeTwin(hdM, hdM, r0M, [dead], makeRnd(3), 0, 5);
    ok('stage 3: a gated-winner source dilutes the estimate by exactly C/(C+c)',
      Math.abs(alone.est - 0.5) < 1e-12 && Math.abs(diluted.est - 0.5 / 5) < 1e-12,
      `alone=${alone.est} diluted=${diluted.est}`);
  }
}

// ── Stage 5: long-term correlation (recorded, no line) ─────
{
  const B = 128;
  const marks = [1, 8, 32, 128];
  let records = Array.from({ length: GRID }, () => new Array(GRID).fill(null));
  const runLen = new Float64Array(GRID * GRID);
  const accSum = new Float64Array(GRID * GRID);
  const report = [];
  for (let b = 1; b <= B; b++) {
    const next = Array.from({ length: GRID }, () => new Array(GRID).fill(null));
    for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
      const i = y * GRID + x;
      const hd = scenePhat(x, y);
      const fd = sceneF(x, y);
      const rnd = makeRnd(999000 + b * 100000 + y * 1000 + x * 17);
      const r0 = initialReservoir(hd, rnd);
      const sources = [];
      const pushRec = (rec, sx, sy) => {
        if (!rec) return;
        if (sx !== x || sy !== y) {
          const hp = sceneHitP(sx, sy), dp = sceneHitP(x, y);
          if (Math.hypot(hp[0] - dp[0], hp[1] - dp[1], hp[2] - dp[2]) > 0.02 * MESH_R) return;
          const ns = sceneNormal(sx, sy), nd = sceneNormal(x, y);
          if (ns[0] * nd[0] + ns[1] * nd[1] + ns[2] * nd[2] < 0.9) return;
        }
        sources.push({ li: rec.li, W: rec.W, C: rec.C, valid: true, gen: 0, batch: rec.batch });
      };
      pushRec(records[y][x], x, y);
      if (x > 0) pushRec(records[y][x - 1], x - 1, y);
      if (x < GRID - 1) pushRec(records[y][x + 1], x + 1, y);
      if (y > 0) pushRec(records[y - 1][x], x, y - 1);
      if (y < GRID - 1) pushRec(records[y + 1][x], x, y + 1);
      const m = mergeTwin(hd, fd, r0, sources, rnd, 0, b);
      accSum[i] += m.valid ? m.est : 0;
      if (m.valid) {
        const prev = records[y][x];
        runLen[i] = prev && prev.li === m.winLi ? runLen[i] + 1 : 1;
        next[y][x] = { li: m.winLi, W: m.W, C: m.C, batch: b };
      } else {
        runLen[i] = 0;
      }
    }
    records = next;
    if (marks.includes(b)) {
      let errSum = 0, persistSum = 0, ancSum = 0;
      for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
        const i = y * GRID + x;
        const F = sceneF(x, y).reduce((a, c) => a + c, 0);
        errSum += Math.abs(accSum[i] / b - F) / F;
        persistSum += runLen[i];
        ancSum += records[y][x] && records[y][x].C > 8 ? 1 : 0;
      }
      report.push({
        b,
        meanRelErr: errSum / (GRID * GRID),
        meanPersist: persistSum / (GRID * GRID),
        deepAncestorShare: ancSum / (GRID * GRID),
      });
      const r = report[report.length - 1];
      console.log(`  stage 5 [batch ${b}]: accumulated mean|relErr|=${r.meanRelErr.toFixed(4)} mean winner run=${r.meanPersist.toFixed(2)} deep-ancestor share=${r.deepAncestorShare.toFixed(2)}`);
    }
  }
  ok('stage 5: trajectory recorded at 1 / 8 / 32 / 128 batches',
    report.length === 4 && report.every((r) => Number.isFinite(r.meanRelErr) && Number.isFinite(r.meanPersist)));
  ok('stage 5: winner persistence grows with reuse (records live across batches)',
    report[3].meanPersist > report[0].meanPersist,
    `p1=${report[0].meanPersist} p128=${report[3].meanPersist}`);
  ok('stage 5: deep-ancestor records (C > 8) exist at 128 batches (ancestor overlap recorded)',
    report[3].deepAncestorShare > 0, String(report[3].deepAncestorShare));
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
