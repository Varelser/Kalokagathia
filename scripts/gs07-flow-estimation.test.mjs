// GS-07 premise work — optical flow estimation + supply +
// flow force wiring (lib/opticalFlow.ts, lib/mapSourceSupply.ts
// 'flow-field', components/controlPanelPartsSourceMediaFlow.ts).
//
// What this pins:
//  (1) The product estimator's direction-agreement behaviour on
//      the registered fixed test video recipe at the measurement
//      resolution (the sampler's 64x64), against the analytic
//      ground truth — the registration's layer-1 ruler used as a
//      sanity check of the measuring instrument, NOT the
//      product measurement itself (that runs on iMac with the
//      fixed video file). Reference: the preparation twin
//      (gs07_twin.py, numpy) run at the same 64x64 on
//      2026-12-01 scored pan 98.1 / zoom 74.0 / rotation 88.2 /
//      pooled 92.0 percent at ±15 degrees. The bands below sit
//      8-12 points under the twin (a different RNG instance of
//      the same texture recipe), so they test equivalence of
//      behaviour, not identity of instances.
//  (2) The supply route: the field is published through the
//      generic map supply ('flow-field'), gated by the demand
//      predicate, and read back through the CPU sampling mirror
//      the layer-2 confirmation uses ([pos, vel, flowVec]).
//  (3) The regression contract: with the variant off, the
//      assembled velocity shader is byte-identical to the
//      frozen stock string.
//  (4) Shader assembly + the texture-unit budget: the flow
//      variant fits the 16-unit floor via the spawn-order
//      give-back (2026-12-01 fix — the v2.36.0 pre-ship gate
//      measured the flow program at 17 units on the real
//      GPU; record GS07_TEXTURE_UNITS_FIX_RECORD.md).
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'gs07-flow-estimation-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { estimateOpticalFlow, packFlowField, sampleFlowVecAt, FLOW_FIELD_MAX_SPEED } from './lib/opticalFlow.ts';
      export { FLOW_FIELD_SOURCE, parseAfMapSource, afMapSource, registerFlowField, getFlowFieldTextureState, getFlowFieldTexture, configUsesFlowSupply, resolveAfMapSourceTexture } from './lib/mapSourceSupply.ts';
      export { feedMediaFlowSample, flushMediaFlowField, clearMediaFlowSamples } from './components/controlPanelPartsSourceMediaFlow.ts';
      export { buildVelocityFragment, SIM_VEL_FRAG } from './components/gpgpuShaderSimulationVelocity.ts';
      export { GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder } from './lib/gpgpuForceOrder.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  estimateOpticalFlow, packFlowField, sampleFlowVecAt, FLOW_FIELD_MAX_SPEED,
  FLOW_FIELD_SOURCE, parseAfMapSource, afMapSource, registerFlowField,
  getFlowFieldTextureState, getFlowFieldTexture, configUsesFlowSupply,
  resolveAfMapSourceTexture, feedMediaFlowSample, flushMediaFlowField, clearMediaFlowSamples,
  buildVelocityFragment, SIM_VEL_FRAG, GPGPU_FORCE_CHUNK_NAMES, normalizeGpgpuForceOrder,
} = M;

// ----------------------------------------------------------------
// (1) The twin recipe at 64x64: procedural texture, three motion
// patterns, analytic ground truth, registration §4 scoring
// (ROI = ground truth defined + margin ceil(short/9) + speed
// >= 0.5 px/frame; agreement = angle <= 15 deg; pooled over all
// pairs and patterns).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261201);
const gauss = () => {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
};

const W = 64;
const H = 64;
const MARGIN_TEX = 40;
const TW = W + 2 * MARGIN_TEX;
const TH = H + 2 * MARGIN_TEX;
const tex = new Float64Array(TW * TH);
{
  const blobs = [];
  for (let i = 0; i < 300; i++) {
    blobs.push({ cx: rng() * TW, cy: rng() * TH, s: 2 + rng() * 4, a: (0.3 + rng() * 0.7) * (rng() < 0.5 ? -1 : 1) });
  }
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      let v = 0;
      for (const b of blobs) {
        const dx = x - b.cx;
        const dy = y - b.cy;
        v += b.a * Math.exp(-(dx * dx + dy * dy) / (2 * b.s * b.s));
      }
      v += 0.05 * gauss();
      tex[y * TW + x] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  for (let i = 0; i < tex.length; i++) tex[i] = (tex[i] - min) / (max + 1e-12);
}
function bilinearTex(xs, ys) {
  const x0 = Math.floor(xs);
  const y0 = Math.floor(ys);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const wx = xs - x0;
  const wy = ys - y0;
  const valid = x0 >= 0 && y0 >= 0 && x1 < TW && y1 < TH;
  const cx = (i) => Math.min(Math.max(i, 0), TW - 1);
  const cy = (i) => Math.min(Math.max(i, 0), TH - 1);
  const top = tex[cy(y0) * TW + cx(x0)] * (1 - wx) + tex[cy(y0) * TW + cx(x1)] * wx;
  const bot = tex[cy(y1) * TW + cx(x0)] * (1 - wx) + tex[cy(y1) * TW + cx(x1)] * wx;
  return { value: top * (1 - wy) + bot * wy, valid };
}
const PAN = [2.0, 0.5];
const ZOOM_K = 0.98;
const ROT = (2 * Math.PI) / 180;
const CX = (W - 1) / 2;
const CY = (H - 1) / 2;
function samplingCoords(pattern, t, x, y) {
  if (pattern === 'pan') return [x - t * PAN[0], y - t * PAN[1]];
  if (pattern === 'zoom') {
    const s = Math.pow(ZOOM_K, t);
    return [CX + (x - CX) * s, CY + (y - CY) * s];
  }
  const a = -t * ROT;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const dx = x - CX;
  const dy = y - CY;
  return [CX + ca * dx - sa * dy, CY + sa * dx + ca * dy];
}
function groundTruth(pattern, x, y) {
  if (pattern === 'pan') return PAN;
  if (pattern === 'zoom') {
    const f = 1 / ZOOM_K - 1;
    return [(x - CX) * f, (y - CY) * f];
  }
  const ca = Math.cos(ROT);
  const sa = Math.sin(ROT);
  const dx = x - CX;
  const dy = y - CY;
  return [(ca - 1) * dx - sa * dy, sa * dx + (ca - 1) * dy];
}
const N_FRAMES = 12;
const MARGIN = Math.ceil(Math.min(W, H) / 9);
const rates = {};
let pooledAgree = 0;
let pooledTotal = 0;
let panField = null;
for (const pattern of ['pan', 'zoom', 'rotation']) {
  const frames = [];
  const valid = new Uint8Array(W * H).fill(1);
  for (let t = 0; t < N_FRAMES; t++) {
    const frame = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const [sx, sy] = samplingCoords(pattern, t, x, y);
        const s = bilinearTex(sx + MARGIN_TEX, sy + MARGIN_TEX);
        frame[y * W + x] = s.value;
        if (!s.valid) valid[y * W + x] = 0;
      }
    }
    frames.push(frame);
  }
  let agree = 0;
  let total = 0;
  let zeroEst = 0;
  for (let t = 0; t < N_FRAMES - 1; t++) {
    const est = estimateOpticalFlow(frames[t], frames[t + 1], W, H);
    if (pattern === 'pan' && t === 0) panField = est;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!valid[i]) continue;
        if (x < MARGIN || x >= W - MARGIN || y < MARGIN || y >= H - MARGIN) continue;
        const [gu, gv] = groundTruth(pattern, x, y);
        const gm = Math.hypot(gu, gv);
        if (gm < 0.5) continue;
        total += 1;
        const eu = est.u[i];
        const ev = est.v[i];
        const em = Math.hypot(eu, ev);
        if (em <= 1e-6) {
          zeroEst += 1;
          continue;
        }
        const cos = Math.min(Math.max((eu * gu + ev * gv) / (em * gm), -1), 1);
        if (Math.acos(cos) * (180 / Math.PI) <= 15) agree += 1;
      }
    }
  }
  rates[pattern] = (100 * agree) / total;
  pooledAgree += agree;
  pooledTotal += total;
  check(`estimator: ${pattern} zero-estimate rate < 5%`, (100 * zeroEst) / total < 5, `${((100 * zeroEst) / total).toFixed(2)}%`);
}
const pooled = (100 * pooledAgree) / pooledTotal;
console.log(`  [gs07] direction agreement @15deg: pan ${rates.pan.toFixed(1)}% / zoom ${rates.zoom.toFixed(1)}% / rotation ${rates.rotation.toFixed(1)}% / pooled ${pooled.toFixed(1)}% (twin@64x64: 98.1 / 74.0 / 88.2 / 92.0)`);
check('estimator: pan agreement >= 90% (twin 98.1)', rates.pan >= 90, rates.pan.toFixed(1));
check('estimator: zoom agreement >= 62% (twin 74.0)', rates.zoom >= 62, rates.zoom.toFixed(1));
check('estimator: rotation agreement >= 78% (twin 88.2)', rates.rotation >= 78, rates.rotation.toFixed(1));
check('estimator: pooled agreement >= 85% (twin 92.0)', pooled >= 85, pooled.toFixed(1));
check('estimator: pooled agreement >= 80% (the registered line, as ruler sanity)', pooled >= 80, pooled.toFixed(1));

// Estimator properties: still frames and flat frames give the
// zero field; the estimator is deterministic.
{
  const flat = new Float32Array(W * H).fill(0.5);
  const still = estimateOpticalFlow(flat, flat, W, H);
  let maxAbs = 0;
  for (let i = 0; i < still.u.length; i++) maxAbs = Math.max(maxAbs, Math.abs(still.u[i]), Math.abs(still.v[i]));
  check('estimator: flat/still frames -> zero field (abstention form)', maxAbs === 0, `maxAbs=${maxAbs}`);
  const g0 = new Float32Array(W * H);
  const g1 = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      g0[y * W + x] = Math.sin(x * 0.3) * Math.cos(y * 0.2) * 0.5 + 0.5;
      g1[y * W + x] = Math.sin((x - 1.5) * 0.3) * Math.cos(y * 0.2) * 0.5 + 0.5;
    }
  }
  const d1 = estimateOpticalFlow(g0, g1, W, H);
  const d2 = estimateOpticalFlow(g0, g1, W, H);
  let identical = d1.u.length === W * H;
  for (let i = 0; i < d1.u.length; i++) identical = identical && d1.u[i] === d2.u[i] && d1.v[i] === d2.v[i];
  check('estimator: deterministic (same frames in, same field out)', identical);
}

// ----------------------------------------------------------------
// (2) Packing + the CPU sampling mirror ([pos, vel, flowVec]).
{
  const field = { width: W, height: H, u: new Float32Array(W * H).fill(2.0), v: new Float32Array(W * H).fill(0.5) };
  const packed = packFlowField(field);
  check('packing: RGBA byte length', packed.length === W * H * 4, `${packed.length}`);
  const at = sampleFlowVecAt(field, 0, 0, 150);
  check('sampling mirror: constant field round-trips (2.0, -0.5) in world XY (v flips)',
    Math.abs(at.x - 2.0) <= 0.15 && Math.abs(at.y + 0.5) <= 0.15, `(${at.x.toFixed(3)}, ${at.y.toFixed(3)})`);
  check('encoding: max speed constant is 8 px/frame', FLOW_FIELD_MAX_SPEED === 8);
  // Position dependence on a real estimated field: the sampled
  // flowVec at a particle position matches the estimator's
  // vector there (within packing quantisation).
  const extent = 150;
  const px = 40;
  const py = 24;
  const wx = ((px + 0.5) / W - 0.5) * 2 * extent;
  const wy = (0.5 - (py + 0.5) / H) * 2 * extent;
  const sampled = sampleFlowVecAt(panField, wx, wy, extent);
  const i = py * W + px;
  check('sampling mirror: flowVec at a particle position matches the estimated field',
    Math.abs(sampled.x - panField.u[i]) <= 0.6 && Math.abs(sampled.y + panField.v[i]) <= 0.6,
    `sampled (${sampled.x.toFixed(2)}, ${sampled.y.toFixed(2)}) vs field (${panField.u[i].toFixed(2)}, ${(-panField.v[i]).toFixed(2)})`);
}

// ----------------------------------------------------------------
// (3) The supply route + feeder demand discipline.
{
  const cfgOn = { gpgpuFlowForceEnabled: true };
  const cfgOff = { gpgpuFlowForceEnabled: false };
  check('supply: sentinel parses to the flow kind', parseAfMapSource(FLOW_FIELD_SOURCE) === 'flow' && FLOW_FIELD_SOURCE === 'flow-field');
  check('supply: kind serialises back to the sentinel', afMapSource('flow') === FLOW_FIELD_SOURCE);
  check('supply: not ready before any registration', getFlowFieldTextureState().ready === false);
  check('supply: demand predicate follows the key', configUsesFlowSupply(cfgOn) === true && configUsesFlowSupply(cfgOff) === false);
  check('supply: texture resolution is null while the key is off', getFlowFieldTexture(cfgOff) === null);

  const f0 = new Float32Array(W * H);
  const f1 = new Float32Array(W * H);
  for (let i = 0; i < f0.length; i++) { f0[i] = (i % W) / W; f1[i] = ((i % W) + 2) / W; }
  feedMediaFlowSample('layer2', f0, W, H, cfgOff);
  feedMediaFlowSample('layer2', f1, W, H, cfgOff);
  check('feeder: no estimation/registration while demand is off', getFlowFieldTextureState().ready === false);
  feedMediaFlowSample('layer2', f0, W, H, cfgOn);
  // C5 (2026-12-06): estimation is ordered into the consuming
  // frame — a demanded sample alone registers nothing until
  // the step-head flush runs.
  check('feeder: a demanded sample alone does not register before the step-head flush (C5 ordering)',
    getFlowFieldTextureState().ready === false);
  flushMediaFlowField(cfgOn);
  check('feeder: first demanded sample estimates against the retained previous frame and registers at the flush',
    getFlowFieldTextureState().ready === true);
  const texAfterLayer2 = getFlowFieldTextureState().texture;
  check('supply: generic resolution returns the registered field', resolveAfMapSourceTexture(FLOW_FIELD_SOURCE, cfgOn)?.texture === texAfterLayer2);
  check('supply: texture resolution returns the field while the key is on', getFlowFieldTexture(cfgOn) === texAfterLayer2);
  feedMediaFlowSample('layer3', f0, W, H, cfgOn);
  feedMediaFlowSample('layer3', f1, W, H, cfgOn);
  check('feeder: layer 3 retains but does not register', getFlowFieldTextureState().texture === texAfterLayer2);
  clearMediaFlowSamples('layer2');
  check('feeder: clearing the supply layer unregisters the field', getFlowFieldTextureState().ready === false);
  registerFlowField(panField);
  check('supply: direct registration readies the state', getFlowFieldTextureState().ready === true);
  registerFlowField(null);
  check('supply: registering null clears the state', getFlowFieldTextureState().ready === false);
}

// ----------------------------------------------------------------
// (4) Shader assembly: variant gating + byte identity.
{
  const stock = buildVelocityFragment('', undefined, {});
  check('shader: default assembly is the frozen stock string', stock === SIM_VEL_FRAG);
  check('shader: default assembly carries no flow uniforms', !stock.includes('uFlowTex'));
  const withFlow = buildVelocityFragment('', undefined, { flowForce: true });
  check('shader: flow variant splices the uniform set', withFlow.includes('uniform sampler2D uFlowTex;') && withFlow.includes('uniform bool  uFlowForceEnabled;'));
  check('shader: flow variant splices the flow chunk', withFlow.includes('// Optical flow (GS-07 premise work): follow the media'));
  // Texture-unit budget (2026-12-01 fix): the resident
  // preamble already declares the full 16-unit floor, so the
  // flow variant gives the spawn-order unit back — it drops
  // the order sampler, declares the normaliser and derives
  // the gate value from the initial-position texture, the
  // stage-1 live variant's discipline (sampler census as in
  // stage1-grammar2-texunit.test.mjs).
  const samplerCount = (s) => (s.match(/uniform\s+sampler[23]D\s+[A-Za-z0-9_]+/g) || []).length;
  const occurrences = (s, needle) => s.split(needle).length - 1;
  const DERIVED_READ = 'float v = clamp(length(texture2D(uInitPosTex, uv).xyz) / max(uSpawnOrderMaxDist, 1.0e-6), 0.0, 1.0);';
  check('texunit: stock velocity sits exactly at the 16-unit floor',
    samplerCount(stock) === 16, String(samplerCount(stock)));
  check('texunit: flow variant fits the 16-unit floor',
    samplerCount(withFlow) === 16, String(samplerCount(withFlow)));
  check('texunit: flow variant gives the order unit back (no order sampler, normaliser declared)',
    !withFlow.includes('uniform sampler2D uSpawnOrderTex;') && withFlow.includes('uniform float uSpawnOrderMaxDist;'));
  check('texunit: flow variant derives the gate value exactly once, stock read absent',
    occurrences(withFlow, DERIVED_READ) === 1 && !withFlow.includes('float v = texture2D(uSpawnOrderTex, uv).r;'));
  let flowNetZero = true;
  let flowNetDetail = '';
  for (const opts of [{}, { steeringSeek: true, crowd: true }, { sphAkinci: true, attractor2: true }]) {
    const plain = buildVelocityFragment('', undefined, opts);
    const flow = buildVelocityFragment('', undefined, { ...opts, flowForce: true });
    if (samplerCount(flow) !== samplerCount(plain)) {
      flowNetZero = false;
      flowNetDetail = `${JSON.stringify(opts)}: plain ${samplerCount(plain)} vs flow ${samplerCount(flow)}`;
    }
  }
  check('texunit: flow delta is +0 samplers across non-sampler option sets', flowNetZero, flowNetDetail);
  const order = normalizeGpgpuForceOrder('');
  // PATH-FOLLOW (2026-12-01) appended 'path-follow' after
  // 'flow' under the same append-only discipline; 'flow'
  // itself did not move. (Pin re-recorded at integration.)
  // SURFACE-FORCE (2026-12-05) appended 'sheeter' after
  // 'path-follow' under the same discipline; neither 'flow'
  // nor 'path-follow' moved. (Pin re-recorded at integration.)
  check('force order: flow keeps its place, sheeter appended after path-follow, density-repel appended by XP \u00a72-08 and group-force appended last by unit U2-2 (append-only discipline)', order[order.length - 5] === 'flow' && order[order.length - 4] === 'path-follow' && order[order.length - 3] === 'sheeter' && order[order.length - 2] === 'density-repel' && order[order.length - 1] === 'group-force' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 5] === 'flow' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 4] === 'path-follow' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 3] === 'sheeter' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 2] === 'density-repel' && GPGPU_FORCE_CHUNK_NAMES[GPGPU_FORCE_CHUNK_NAMES.length - 1] === 'group-force');
  check('force order: default order keeps every chunk exactly once', order.length === GPGPU_FORCE_CHUNK_NAMES.length && new Set(order).size === order.length);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
