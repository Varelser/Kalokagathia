// U3-1 stage 2 — T8: the product wiring of the rigid ⇄ free reaction,
// run in the real app (headless Chromium, software GL / SwiftShader).
// Design: materials/design-u3-1-20261221.md §6-8, §7 T8; U-8 accepts
// the software-GL run as the wiring evidence (NOT a real-GPU result).
//
// Boot path (checked first, the G1 lesson): the app is opened with
// ?diag=1&cpu=0#c=<deflated {name, config}> — the share-link route
// (normalizeConfig) — and the run waits for window.__kaloDiag only; no
// UI button is pressed.
//
// What is fixed (phase "t8"):
//   For each traced frame N (the reaction ON, the hook's trace armed):
//   (a) the GPU per-sphere sums S_b and exchange counts read back by the
//       product equal the sums RECOMPUTED on the CPU from the SAME
//       frame's capture (output 1: v0 + reach mark), frame-start
//       positions (posIn) and body table row 0 (centre, radius) with the
//       stage-1 twin aggregateRigidReaction (f32, reduce 4:1): counts
//       exactly, sums within a relative 1e-4 (f32 GPU vs f32 twin);
//   (b) the ledger: one record per traced frame (generated +1 per
//       frame), consumed by the NEXT frame's step (take seq = N) only
//       when that step ran ≥ 1 substep, balanced every time;
//   (c) the impulse handed to that step equals record N's sum, and the
//       body velocity change attributable to it — vel after the step
//       minus vel after a SHADOW step of a clone without the impulse —
//       equals 60·(−S_b)/M_b (calibration.scale once, J = −S);
//   (d) the reach set ⊆ the CPU free classification
//       (β1, stage 3b: rigidFreeHashForIndex < freeFraction — the
//       integer hash both passes use while the reaction is on; the
//       legacy spawnHashForIndex counts are kept as information).
// Phase "off": the same scene with the key OFF / unset — no pass, no
//   record, no readback, nothing refused.
// Phase "u2": the U-2 measurement (fenced breakdown — each stage
//   closed by a 1 × 1 synchronous readback of the target it rendered,
//   because gl.finish() did not wait on Chrome / SwiftShader — with the
//   empty-fence cost recorded; plain OFF vs ON sim-core between two
//   such fences; rAF frame intervals; unprofiled readback-call times;
//   skippable sphere × row counts from a traced frame).
//
// Usage: APP_URL=http://127.0.0.1:3131/ node scripts/run-u31-rigid-reaction-browser.mjs \
//          --phase t8|off|webgpu|u2|all --count 4096 --cells 12 --out <dir> [--chrome <path>]
import { build } from 'esbuild';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = await import('playwright').catch(() => import('playwright-core'));

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const APP_URL = opt('--app-url', process.env.APP_URL || 'http://127.0.0.1:3131/');
const CHROME = opt('--chrome', process.env.CHROMIUM_PATH || '');
const PHASE = opt('--phase', 'all');
const COUNT = Number(opt('--count', '4096'));
const CELLS = Number(opt('--cells', '12'));
// Default 24 (司令塔 2026-12-21): a 6-frame window can end before any
// contact develops, so (c2) would pass without exercising the contact case.
const TRACE_FRAMES = Number(opt('--trace', '24'));
const OUT = path.resolve(opt('--out', path.join(ROOT, '..', 'stage2-work', 't8')));
const BOOT_TIMEOUT = Number(opt('--boot-timeout', '150000'));
fs.mkdirSync(OUT, { recursive: true });

let checks = 0;
let failures = 0;
const results = [];
const check = (name, cond, detail = '') => {
  checks += 1;
  const line = `${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`;
  console.log(line);
  results.push(line);
  if (!cond) failures += 1;
};
const info = (msg) => {
  console.log(`  ${msg}`);
  results.push(`  ${msg}`);
};

// ── CPU twin (stage 1) ───────────────────────────────────────
const bundle = path.join(fs.mkdtempSync(path.join(tmpdir(), 'u31-t8-')), 'twin.mjs');
await build({
  stdin: {
    contents: `
      export { aggregateRigidReaction, RIGID_REACTION_REACH_THRESHOLD } from './lib/rigidParticleReaction.ts';
      export { spawnHashForIndex } from './lib/gpgpuLifecycle.ts';
      export { rigidFreeHashForIndex } from './lib/rigidFreeHash.ts';
      export { REACTION_MAX_MERGED_SOURCES } from './lib/rigidParticleReaction.ts';
      export { couplingCalibrationScale } from './lib/coupling.ts';
      export { getTexSize } from './lib/gpuTier.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
});
const TW = await import(pathToFileURL(bundle).href);
fs.unlinkSync(bundle);

// ── scene ────────────────────────────────────────────────────
// A small pool (texSize 64 at 4096) so the trace's full-texture
// arrays stay small. Glue off and the fracture gap on so the bodies
// are as independent as the solver allows; the floor off so the
// shadow comparison has no floor contact to diverge on; gravity
// (default 0.2) moves the free particles against the spheres.
const sceneConfig = (overrides = {}) => ({
  gpgpuEnabled: true,
  gpgpuCount: COUNT,
  gpgpuMorphEnabled: true,
  gpgpuMorphFractureEnabled: true,
  gpgpuMorphFractureCells: CELLS,
  gpgpuRigidEnabled: true,
  gpgpuRigidGlueEnabled: false,
  gpgpuRigidFreeEnabled: true,
  gpgpuRigidFreeFraction: 0.5,
  gpgpuRigidRestitution: 0.5,
  gpgpuFloorEnabled: false,
  gpgpuRigidFreeReaction: true,
  ...overrides,
});
const hashOf = (name, config) => zlib.deflateRawSync(Buffer.from(JSON.stringify({ name, config }), 'utf8')).toString('base64url');

const launchOpts = { headless: true, args: ['--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };
if (CHROME) launchOpts.executablePath = CHROME;
const browser = await chromium.launch(launchOpts);

async function openScene(name, config) {
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  const t0 = Date.now();
  await page.goto(`${APP_URL}?diag=1&cpu=0#c=${hashOf(name, config)}`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForFunction(() => !!window.__kaloDiag && typeof window.__kaloDiag.rigidReaction === 'function', null, { timeout: BOOT_TIMEOUT, polling: 500 });
  info(`[${name}] diag hook up after ${Date.now() - t0} ms`);
  return { context, page, pageErrors, consoleErrors };
}
const rr = (page) => page.evaluate(() => window.__kaloDiag.rigidReaction());
async function waitFor(page, pred, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    const s = await rr(page);
    if (pred(s)) return s;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${label}: ${JSON.stringify({ state: s.state, frame: s.frame, ledger: s.ledger, pass: s.pass })}`);
    await page.waitForTimeout(250);
  }
}
const relErr = (a, b) => Math.abs(a - b) / Math.max(1e-6, Math.abs(a), Math.abs(b));

// ── T8: the ON run ───────────────────────────────────────────
async function phaseT8() {
  console.log('\n== T8 (reaction ON) ==');
  const scale = TW.couplingCalibrationScale('rigid-particle-contact');
  check('T8 registry scale is 60 (applied once, in the solver)', scale === 60, String(scale));
  const s = await openScene('u31-t8-on', sceneConfig());
  const { page } = s;
  const st = await waitFor(page, (x) => x.state.active && x.pass && x.pass.readbacks >= 3, 120000, 'reaction active with readbacks');
  info(`state ${JSON.stringify(st.state)} pass ${JSON.stringify(st.pass)} ledger ${JSON.stringify(st.ledger)}`);
  check('T8 the reaction resolves active on the WebGL route (no refusal)', st.state.active === true && st.state.refused === null);
  // U-3 wiring (stage 3b): the scene's ledger carries the decided cap.
  check('T8 U-3: the scene ledger is created with the decided cap 3,600 (not uncapped)', TW.REACTION_MAX_MERGED_SOURCES === 3600 && st.ledgerCap === 3600, `ledgerCap ${st.ledgerCap}`);
  await page.evaluate((n) => window.__kaloDiag.armRigidReactionTrace(n), TRACE_FRAMES);
  await waitFor(page, (x) => x.traceFramesLeft === 0, 120000, 'trace drained');
  await page.waitForTimeout(800); // the step after the last record
  const trace = await page.evaluate(() => window.__kaloDiag.takeRigidReactionTrace());
  const after = await rr(page);
  fs.writeFileSync(path.join(OUT, `t8-trace-count${COUNT}-cells${CELLS}.json`), JSON.stringify(trace));
  const records = trace.filter((e) => e.kind === 'record');
  const steps = trace.filter((e) => e.kind === 'step');
  info(`trace: ${records.length} records, ${steps.length} step entries (file t8-trace-count${COUNT}-cells${CELLS}.json)`);
  check(`T8 trace holds ${TRACE_FRAMES} records`, records.length === TRACE_FRAMES, String(records.length));

  let totalExchanges = 0;
  let maxRel = 0;
  let countMismatch = 0;
  let sumMismatch = 0;
  let reachCount = 0;
  let reachOutside = 0;
  let classifiedNotReached = 0;
  let reachOutsideF32 = 0;
  // Legacy (pre-β1) references, informational only since β1: the
  // f64 twin of the old float hash and its f32 emulation.
  let reachOutsideLegacyF64 = 0;
  let classifiedFree = 0;
  // f32 emulation of the GLSL hash (dmHash11(dot(uv + (7.77, 3.13),
  // (127.1, 311.7))) with every operation rounded to f32) — shows how
  // far the f64 CPU twin's disagreement is precision, not mapping.
  const F = Math.fround;
  const fr32 = (v) => F(v - Math.floor(v));
  const hash32 = (u, v) => {
    const n = F(F(F(F(u) + F(7.77)) * F(127.1)) + F(F(F(v) + F(3.13)) * F(311.7)));
    let x = fr32(F(n * F(0.1031))); let y = fr32(F(n * F(0.1030))); let z = fr32(F(n * F(0.0973)));
    const d = F(F(F(x * F(y + F(33.33))) + F(y * F(x + F(33.33)))) + F(z * F(z + F(33.33))));
    x = F(x + d); y = F(y + d); z = F(z + d);
    return fr32(F(F(x + y) * z));
  };
  for (const rec of records) {
    const T = rec.texSize;
    const B = rec.bodyCount;
    const centers = new Float64Array(B * 3);
    const radii = new Float64Array(B);
    for (let b = 0; b < B; b++) {
      centers[b * 3] = rec.bodyRow[b * 4];
      centers[b * 3 + 1] = rec.bodyRow[b * 4 + 1];
      centers[b * 3 + 2] = rec.bodyRow[b * 4 + 2];
      radii[b] = rec.bodyRow[b * 4 + 3];
    }
    const agg = TW.aggregateRigidReaction({
      texSize: T, posIn: rec.posIn, capture: rec.capture,
      spheres: { centers, radii, bodyCount: B }, bounce: Math.fround(rec.bounce), precision: 'f32', reduceFactor: 4,
    });
    for (let b = 0; b < B; b++) {
      totalExchanges += rec.count[b];
      if (rec.count[b] !== agg.count[b]) countMismatch += 1;
      for (let c = 0; c < 3; c++) {
        const g = rec.sum[b * 3 + c];
        const e = agg.sum[b * 3 + c];
        const r = Math.abs(g - e) <= 1e-6 ? 0 : relErr(g, e);
        if (r > maxRel) maxRel = r;
        if (r > 1e-4) sumMismatch += 1;
      }
    }
    // F-1 reference: reach marks ⊆ CPU classification (mode 0)
    const frac = 0.5;
    for (let i = 0; i < T * T; i++) {
      const reached = rec.capture[i * 4 + 3] > TW.RIGID_REACTION_REACH_THRESHOLD;
      // β1 (2026-12-21 judgment): with the reaction on, both passes
      // classify with the integer hash (lib/rigidFreeHash), whose TS
      // twin reproduces the GPU bit for bit (strict <, f32 fraction).
      const classified = TW.rigidFreeHashForIndex(i, T) < F(frac);
      if (classified) classifiedFree += 1;
      if (reached) {
        reachCount += 1;
        if (!classified) reachOutside += 1;
        if (!(TW.spawnHashForIndex(i, T) < frac)) reachOutsideLegacyF64 += 1;
        if (!(hash32(((i % T) + 0.5) / T, (Math.floor(i / T) + 0.5) / T) < F(frac))) reachOutsideF32 += 1;
      } else if (classified) classifiedNotReached += 1;
    }
  }
  info(`records: exchanges total ${totalExchanges}, per-frame ${records.map((r) => r.count.reduce((a, b) => a + b, 0)).join('/')}, bodies ${records[0]?.bodyCount}, texSize ${records[0]?.texSize}`);
  check('T8 (a) the frames carry real contacts (exchanges > 0)', totalExchanges > 0, String(totalExchanges));
  check('T8 (a) GPU exchange counts = counts recomputed from the same frame\'s capture (every body, every frame)', countMismatch === 0, `mismatching ${countMismatch}`);
  check('T8 (a) GPU sums S_b = sums recomputed from the same frame\'s capture (f32, rel ≤ 1e-4)', sumMismatch === 0, `max rel ${maxRel.toExponential(3)}, mismatching components ${sumMismatch}`);
  info(`(a) max relative difference GPU vs f32 twin: ${maxRel.toExponential(3)}`);
  check('T8 (d) reach set ⊆ CPU free classification (β1 integer hash < fraction)', reachCount > 0 && reachOutside === 0, `reached ${reachCount}, outside ${reachOutside}`);
  info(`(d) reached ${reachCount} texel-frames; outside the β1 integer-hash CPU classification ${reachOutside}; classified-free texel-frames ${classifiedFree}, classified-free but not reached ${classifiedNotReached}; legacy references (not the product gate under β1): outside the old f64 float-hash twin ${reachOutsideLegacyF64}, outside its f32 emulation ${reachOutsideF32}`);

  // (b) ledger and (c) velocities
  const seqs = records.map((r) => r.seq);
  check('T8 (b) one record per traced frame, consecutive seq', seqs.every((q, i) => i === 0 || q === seqs[i - 1] + 1), JSON.stringify(seqs));
  check('T8 (b) generated advances by exactly 1 per traced frame', records.every((r, i) => i === 0 || r.ledger.generated === records[i - 1].ledger.generated + 1));
  check('T8 (b) ledger balanced at every record and step', trace.every((e) => e.ledger.balanced));
  let consumedOk = 0;
  let velChecked = 0;
  let velMaxRel = 0;
  let velBad = 0;
  let momentumMaxRel = 0;
  let angBad = 0;
  let impulseBad = 0;
  let nonZeroExpected = 0;
  let replaySteps = 0;
  let replayBad = 0;
  let devBodies = 0;
  let devBodiesOutsideContact = 0;
  // (c2) as finalized by the commander's second judgment (2026-12-21
  // 23:28; details confirmed 2026-12-22): a deviating body-step outside
  // the contact union is EXPLAINED when the containment sphere's
  // velocity response is recorded for it in BOTH the real and the
  // shadow trace (key bounceStride + b). A position clamp alone does
  // not explain. Unexplained = outside and not so explained.
  let devBodiesOutsideExplainedSphere = 0;
  let devBodiesOutsideUnexplained = 0;
  let devBodiesOutsideStepEnd = 0;
  let unionMissing = 0;
  let bounceMissing = 0;
  const envContactBodies = new Set();
  let linearExact = 0;
  for (const rec of records) {
    const step = steps.find((x) => x.takeSeqs.some(([a, b]) => a <= rec.seq && rec.seq <= b) && x.frame > rec.frame);
    if (!step) { info(`record seq ${rec.seq}: no traced step consumed it (trace ended)`); continue; }
    const lag = step.frame - rec.frame;
    if (step.stepsRun >= 1 && step.takeSeqs.length === 1 && step.takeSeqs[0][0] === rec.seq && step.takeSeqs[0][1] === rec.seq && lag === 1) consumedOk += 1;
    else info(`record seq ${rec.seq}: step frame ${step.frame} (lag ${lag}) stepsRun ${step.stepsRun} takeSeqs ${JSON.stringify(step.takeSeqs)}`);
    const B = rec.bodyCount;
    if (step.stepsRun >= 1 && step.replayDiffBodies !== null) {
      replaySteps += 1;
      if (step.replayDiffBodies !== 0) replayBad += 1;
    }
    // bodies in a body-body contact at ANY substep of the step (real
    // or shadow) — the union the ?diag=1 trace records per substep
    // (案1). Keys a·stride+b with the stride the trace states
    // (RIGID_BODY_MAX + 1); b = stride − 1 is the environment
    // (floor / static boxes / containment), not a body-body contact.
    const stride = step.contactStride;
    if (!Number.isInteger(stride) || !Array.isArray(step.contactsUnion) || !Array.isArray(step.contactsUnionShadow)) unionMissing += 1;
    const decodePairs = (keys) => {
      const out = [];
      for (const k of keys ?? []) { const a = Math.floor(k / stride); const b2 = k - a * stride; out.push(b2 === stride - 1 ? [a, 'env'] : [a, b2]); }
      return out;
    };
    const inContact = new Set();
    for (const [a, b2] of decodePairs([...(step.contactsUnion ?? []), ...(step.contactsUnionShadow ?? [])])) {
      if (b2 === 'env') { envContactBodies.add(`${step.frame}:${a}`); continue; }
      inContact.add(a); inContact.add(b2);
    }
    // containment-sphere responses the trace records for this step
    // (案1'): key i = position clamped back to the sphere, key
    // bounceStride + i = outward normal velocity removed (the velocity
    // response). Explained (finalized (c2)) needs the velocity key in
    // BOTH the real and the shadow record.
    const bStride = step.bounceStride;
    if (!Number.isInteger(bStride) || !Array.isArray(step.bounceReal) || !Array.isArray(step.bounceShadow)) bounceMissing += 1;
    const bounceRealSet = new Set(step.bounceReal ?? []);
    const bounceShadowSet = new Set(step.bounceShadow ?? []);
    const sphereVelBoth = new Set();
    if (Number.isInteger(bStride)) {
      for (let b = 0; b < B; b++) {
        if (bounceRealSet.has(bStride + b) && bounceShadowSet.has(bStride + b)) sphereVelBoth.add(b);
      }
    }
    // step-end only (the old proxy, kept as info), decoded with the same stride
    const inContactEnd = new Set();
    for (const [a, b2] of decodePairs([...(step.contactsAfter ?? []), ...(step.contactsShadow ?? [])])) {
      if (b2 === 'env') continue;
      inContactEnd.add(a); inContactEnd.add(b2);
    }
    info(`(c2) frame ${step.frame}: union pairs real ${JSON.stringify(decodePairs(step.contactsUnion))} shadow ${JSON.stringify(decodePairs(step.contactsUnionShadow))}; step-end pairs real ${JSON.stringify(decodePairs(step.contactsAfter))} shadow ${JSON.stringify(decodePairs(step.contactsShadow))}; sphere velocity response in both real + shadow: ${JSON.stringify([...sphereVelBoth])}`);
    const frameDev = [];
    let pGot = [0, 0, 0];
    let pExp = [0, 0, 0];
    for (let b = 0; b < B; b++) {
      let bodyDev = false;
      let bodyNonZero = false;
      for (let c = 0; c < 3; c++) {
        const dv0 = step.velAfter[b * 3 + c] - step.velShadow[b * 3 + c];
        const exp0 = scale * -step.impulse[b * 3 + c] / step.mass[b];
        if (exp0 !== 0) bodyNonZero = true;
        if (Math.abs(dv0 - exp0) > 1e-9 && relErr(dv0, exp0) > 1e-6) bodyDev = true;
        if (!Object.is(step.angVelAfter[b * 3 + c], step.angVelShadow[b * 3 + c])) bodyDev = true;
      }
      if (bodyDev) {
        devBodies += 1;
        frameDev.push(b);
        if (!inContact.has(b)) {
          devBodiesOutsideContact += 1;
          if (sphereVelBoth.has(b)) devBodiesOutsideExplainedSphere += 1;
          else devBodiesOutsideUnexplained += 1;
        }
        if (!inContactEnd.has(b)) devBodiesOutsideStepEnd += 1;
      } else if (bodyNonZero) linearExact += 1;
      for (let c = 0; c < 3; c++) {
        if (Math.fround(step.impulse[b * 3 + c]) !== Math.fround(rec.sum[b * 3 + c])) impulseBad += 1;
        const dv = step.velAfter[b * 3 + c] - step.velShadow[b * 3 + c];
        const exp = scale * -step.impulse[b * 3 + c] / step.mass[b];
        if (exp !== 0) nonZeroExpected += 1;
        pGot[c] += step.mass[b] * dv;
        pExp[c] += step.mass[b] * exp;
        velChecked += 1;
        const r = Math.abs(dv - exp) <= 1e-9 ? 0 : relErr(dv, exp);
        if (r > velMaxRel) velMaxRel = r;
        if (r > 1e-6) velBad += 1;
      }
      for (let c = 0; c < 3; c++) if (!Object.is(step.angVelAfter[b * 3 + c], step.angVelShadow[b * 3 + c])) angBad += 1;
    }
    info(`(c2) frame ${step.frame}: deviating bodies ${JSON.stringify(frameDev)}, outside the substep union ${JSON.stringify(frameDev.filter((b) => !inContact.has(b)))}, of which explained by the sphere velocity response (real + shadow) ${JSON.stringify(frameDev.filter((b) => !inContact.has(b) && sphereVelBoth.has(b)))}, unexplained ${JSON.stringify(frameDev.filter((b) => !inContact.has(b) && !sphereVelBoth.has(b)))}`);
    for (let c = 0; c < 3; c++) {
      const r = Math.abs(pGot[c] - pExp[c]) <= 1e-9 ? 0 : relErr(pGot[c], pExp[c]);
      if (r > momentumMaxRel) momentumMaxRel = r;
    }
  }
  check('T8 (b) each record consumed exactly once, by the next frame\'s step (lag 1, ≥ 1 substep, alone in its take)', consumedOk === records.length || consumedOk === records.length - 1, `${consumedOk}/${records.length}`);
  check('T8 (c) the step\'s impulse = the record\'s S_b (f32-exact)', impulseBad === 0, `mismatching ${impulseBad}`);
  check('T8 (c) the comparison is not vacuous (non-zero expected velocity changes)', nonZeroExpected > 0, `${nonZeroExpected} non-zero components`);
  check('T8 (c1) replay: the real step = a clone given vel += 60·(−S_b)/M_b (woken) BEFORE an impulse-free step, every body bit-identical (pos / vel / quat / angVel / sleeping)', replaySteps > 0 && replayBad === 0, `steps compared ${replaySteps}, differing ${replayBad}`);
  check('T8 (c2) the trace carries the per-substep contact union (real + shadow) and its key stride, and the containment-sphere response record (real + shadow) and its key stride', replaySteps > 0 && unionMissing === 0 && bounceMissing === 0, `steps without the union ${unionMissing}, steps without the sphere record ${bounceMissing}`);
  check('T8 (c2) vs the impulse-free shadow: every body whose Δv ≠ 60·(−S_b)/M_b or whose angVel differs was in a body-body contact at some substep of the step, real or shadow (the contact response is non-linear), or carries the containment sphere\'s velocity response in both the real and the shadow record (second judgment, 2026-12-21: the sphere response is part of (c2); a position clamp alone does not explain)', unionMissing === 0 && bounceMissing === 0 && devBodiesOutsideUnexplained === 0, `deviating ${devBodies}, outside the substep union ${devBodiesOutsideContact} (explained by the sphere velocity response, real + shadow: ${devBodiesOutsideExplainedSphere}; unexplained: ${devBodiesOutsideUnexplained})`);
  info(`(c2) reference (old proxy, step-end contacts only, decoded with the trace's stride): deviating outside ${devBodiesOutsideStepEnd}; body-frames with an environment contact in the union: ${envContactBodies.size} ${JSON.stringify([...envContactBodies])}`);
  info(`(c2) body-steps with a non-zero impulse exact against the shadow (Δv = 60·(−S)/M, angVel bit-equal): ${linearExact}; deviating: ${devBodies}; component max rel over all bodies ${velMaxRel.toExponential(3)} (bad ${velBad}/${velChecked}); angVel differing components ${angBad}; total momentum max rel ${momentumMaxRel.toExponential(3)}`);
  check('T8 (c2) body-steps with a non-zero impulse matched exactly against the shadow exist (the linear check is not vacuous)', linearExact > 0, `${linearExact}`);
  info(`ledger after: ${JSON.stringify(after.ledger)}`);
  check('T8 no page errors', s.pageErrors.length === 0, s.pageErrors.slice(0, 2).join(' | '));
  info(`console errors: ${s.consoleErrors.length}${s.consoleErrors.length ? ` (first: ${s.consoleErrors[0]})` : ''}`);
  await s.context.close();
}

// ── OFF control ──────────────────────────────────────────────
async function phaseOff() {
  console.log('\n== T8 OFF control ==');
  for (const [name, cfg] of [['u31-t8-off-false', sceneConfig({ gpgpuRigidFreeReaction: false })], ['u31-t8-off-unset', (() => { const c = sceneConfig(); delete c.gpgpuRigidFreeReaction; return c; })()]]) {
    const s = await openScene(name, cfg);
    const st = await waitFor(s.page, (x) => x.frame >= 60, 120000, 'frames advance');
    await s.page.waitForTimeout(1000);
    const st2 = await rr(s.page);
    check(`T8 OFF [${name}] inactive, nothing refused`, st2.state.active === false && st2.state.refused === null, JSON.stringify(st2.state));
    check(`T8 OFF [${name}] no pass, no record, no readback`, st2.pass === null && st2.ledger.generated === 0 && st2.readbackCallMs.length === 0, JSON.stringify({ pass: st2.pass, ledger: st2.ledger, rb: st2.readbackCallMs.length }));
    info(`[${name}] frames ${st.frame} → ${st2.frame}`);
    check(`T8 OFF [${name}] no page errors`, s.pageErrors.length === 0, s.pageErrors.slice(0, 2).join(' | '));
    await s.context.close();
  }
}

// ── WebGPU refusal (D-9), observed only where the route stands ──
async function phaseWebgpu() {
  console.log('\n== WebGPU refusal ==');
  const s = await openScene('u31-t8-webgpu', sceneConfig({ gpgpuWebGPUEnabled: true, gpgpuExecutionPreference: 'webgpu' }));
  const hasGpu = await s.page.evaluate(() => !!navigator.gpu);
  await waitFor(s.page, (x) => x.frame >= 20, 180000, 'frames advance');
  await s.page.waitForTimeout(1000);
  const st = await rr(s.page);
  info(`navigator.gpu ${hasGpu}; state ${JSON.stringify(st.state)}; pass ${JSON.stringify(st.pass)}; ledger generated ${st.ledger.generated}`);
  if (st.state.refused === 'webgpu') {
    check('T8 WebGPU: key ON on the WebGPU route → refused explicitly, no pass, no record', st.state.active === false && st.pass === null && st.ledger.generated === 0);
  } else {
    info('WebGPU route did not stand in this browser (the run stayed on WebGL) — the refusal is NOT observed here; pinned by T3 / T7 only');
  }
  check('T8 WebGPU run: no page errors', s.pageErrors.length === 0, s.pageErrors.slice(0, 2).join(' | '));
  await s.context.close();
}

// ── U-2 measurement ──────────────────────────────────────────
async function measure(page, label) {
  const out = { label };
  // fenced breakdown (reaction ON pages only report the stage keys)
  await page.evaluate(() => window.__kaloDiag.armRigidReactionProfile(30, 'fenced'));
  await waitFor(page, (x) => x.profileFramesLeft === 0, 180000, 'fenced profile');
  out.fenced = await page.evaluate(() => window.__kaloDiag.takeRigidReactionProfile());
  await page.evaluate(() => window.__kaloDiag.armRigidReactionProfile(60, 'plain'));
  await waitFor(page, (x) => x.profileFramesLeft === 0, 180000, 'plain profile');
  out.plain = await page.evaluate(() => window.__kaloDiag.takeRigidReactionProfile());
  // unprofiled: rAF intervals and the readback-call times
  await page.evaluate(() => window.__kaloDiag.clearRigidReactionReadbackTimes());
  out.raf = await page.evaluate(() => new Promise((resolve) => {
    const ts = [];
    const tick = (t) => { ts.push(t); if (ts.length < 121) requestAnimationFrame(tick); else resolve(ts.slice(1).map((v, i) => v - ts[i])); };
    requestAnimationFrame(tick);
  }));
  out.readbackCallMs = (await rr(page)).readbackCallMs;
  return out;
}
const stats = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).slice().sort((a, b) => a - b);
  if (v.length === 0) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { n: v.length, mean: +mean.toFixed(3), p50: +q(0.5).toFixed(3), p90: +q(0.9).toFixed(3), p99: +q(0.99).toFixed(3), max: +v[v.length - 1].toFixed(3) };
};
function skippable(rec) {
  // rows × spheres whose reached-particle AABB (posIn) cannot meet the
  // sphere, and empty rows (no reached particle) — the U-2 inquiry
  // material. NOT a product path (no AABB pass is introduced).
  const T = rec.texSize;
  const B = rec.bodyCount;
  let emptyRows = 0;
  let pairSkip = 0;
  let pairExchange = 0;
  for (let y = 0; y < T; y++) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (let x = 0; x < T; x++) {
      const t = (y * T + x) * 4;
      if (!(rec.capture[t + 3] > 0.5)) continue;
      any = true;
      for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], rec.posIn[t + c]); hi[c] = Math.max(hi[c], rec.posIn[t + c]); }
    }
    if (!any) { emptyRows += 1; pairSkip += B; continue; }
    for (let b = 0; b < B; b++) {
      const cx = rec.bodyRow[b * 4]; const cy = rec.bodyRow[b * 4 + 1]; const cz = rec.bodyRow[b * 4 + 2]; const r = rec.bodyRow[b * 4 + 3];
      const dx = Math.max(lo[0] - cx, 0, cx - hi[0]);
      const dy = Math.max(lo[1] - cy, 0, cy - hi[1]);
      const dz = Math.max(lo[2] - cz, 0, cz - hi[2]);
      if (dx * dx + dy * dy + dz * dz > r * r * (1 + 1e-6)) pairSkip += 1;
      else pairExchange += 1;
    }
  }
  return { texSize: T, bodyCount: B, rows: T, pairs: T * B, emptyRows, pairSkip, pairKept: pairExchange, skipRatio: +(pairSkip / (T * B)).toFixed(4) };
}
async function phaseU2() {
  console.log(`\n== U-2 (count ${COUNT}, cells ${CELLS}) ==`);
  const report = { count: COUNT, cells: CELLS };
  for (const mode of ['on', 'off']) {
    const s = await openScene(`u31-u2-${mode}`, sceneConfig({ gpgpuRigidFreeReaction: mode === 'on' }));
    await waitFor(s.page, (x) => x.frame >= 30 && (mode === 'off' || (x.pass && x.pass.readbacks >= 3)), 180000, 'warm');
    const m = await measure(s.page, mode);
    if (mode === 'on') {
      await s.page.evaluate(() => window.__kaloDiag.armRigidReactionTrace(1));
      await waitFor(s.page, (x) => x.traceFramesLeft === 0, 180000, 'trace');
      const tr = (await s.page.evaluate(() => window.__kaloDiag.takeRigidReactionTrace())).filter((e) => e.kind === 'record');
      if (tr[0]) {
        m.skippable = skippable(tr[0]);
        m.exchanges = tr[0].count.reduce((a, b) => a + b, 0);
        m.bodyCount = tr[0].bodyCount;
        m.texSize = tr[0].texSize;
      }
      m.ledger = (await rr(s.page)).ledger;
    }
    report[mode] = {
      fenced: {
        captureMs: stats(m.fenced.map((r) => r.captureMs)), copyMs: stats(m.fenced.map((r) => r.copyMs)),
        gatherMs: stats(m.fenced.map((r) => r.gatherMs)), reduceMs: stats(m.fenced.map((r) => r.reduceMs)),
        readbackMs: stats(m.fenced.map((r) => r.readbackMs)), velocityPlainMs: stats(m.fenced.map((r) => r.velocityPlainMs)),
        fenceMs: stats(m.fenced.map((r) => r.fenceMs)),
      },
      plainCoreMs: stats(m.plain.map((r) => r.coreMs)),
      rafMs: stats(m.raf),
      readbackCallMs: stats(m.readbackCallMs),
      skippable: m.skippable ?? null,
      exchanges: m.exchanges ?? null,
      bodyCount: m.bodyCount ?? null,
      texSize: m.texSize ?? null,
      ledger: m.ledger ?? null,
      pageErrors: s.pageErrors.length,
    };
    fs.writeFileSync(path.join(OUT, `u2-raw-${mode}-count${COUNT}-cells${CELLS}.json`), JSON.stringify(m));
    info(`[${mode}] ${JSON.stringify(report[mode])}`);
    await s.context.close();
  }
  fs.writeFileSync(path.join(OUT, `u2-summary-count${COUNT}-cells${CELLS}.json`), JSON.stringify(report, null, 2));
  check(`U-2 [count ${COUNT}, cells ${CELLS}] measured without page errors`, report.on.pageErrors === 0 && report.off.pageErrors === 0);
}

try {
  if (PHASE === 't8' || PHASE === 'all') await phaseT8();
  if (PHASE === 'off' || PHASE === 'all') await phaseOff();
  if (PHASE === 'webgpu' || PHASE === 'all') await phaseWebgpu();
  if (PHASE === 'u2' || PHASE === 'all') await phaseU2();
} catch (e) {
  check('run completed', false, String(e).slice(0, 500));
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, `result-${PHASE}-count${COUNT}-cells${CELLS}.txt`), results.join('\n') + '\n');
console.log(`\nrun-u31-rigid-reaction-browser [${PHASE}]: ${checks - failures}/${checks} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
