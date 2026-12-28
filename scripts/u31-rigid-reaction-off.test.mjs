// U3-1 stage 1 — T3 (OFF identity), stage-1 share.
// Design: materials/design-u3-1-20261221.md §4-5, §4-8, §7 T3.
//
// Fixed here:
// - stepRigidBodies with externalImpulse absent / null / an all-zero
//   array / the null a key-OFF resolution yields is BIT-IDENTICAL to the
//   PRE-EDIT solver (stage1-work/orig/lib/rigidBodies.ts bundled side by
//   side), over several scenes (glue + floor, curl force + torque +
//   wake threshold, OBB + convex inertia, start-sleeping) — the phase46
//   stage-1b identity manner;
// - resolveRigidFreeReaction: key unset / false → inactive with no
//   refusal; key ON → refusals for replica stacks / WebGPU; active only
//   when every condition holds;
// - the velocity shader strings with rigidFreeCapture absent are
//   byte-identical to the pre-G1 originals (stock and rigidFree combos).
//
// Stage 2 (design §6-5..7) adds, in its own section below:
// - T3: the typed key's default `false`, the legacy-save reload
//   (normalizeConfig of a config written before the key existed →
//   OFF; a non-boolean saved value → OFF), resolveRigid().freeReaction,
//   and the variant resolution (key OFF → the rigidFree string as
//   before);
// - T7: the wiring shape (capture segment = the reflection segment +
//   one capture line; output declared before / zeroed right after
//   `void main() {`; the aggregate placed right after the velocity
//   render and before the liquid solve; velOut kept single-output; the
//   scene hands the pass to the runner only while the reaction
//   resolves active, never on the replica-stack runner; the position
//   pass and its variant key untouched).
import { build } from 'esbuild';
import { mkdtempSync, unlinkSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIG_RIGID = process.env.U31_ORIG_RIGID ?? join(homedir(), 'cc-u31-impl/stage1-work/orig/lib/rigidBodies.ts');
const ORIG_SHADERS = process.env.U31_ORIG_SHADERS ?? join(homedir(), 'cc-u31-impl/g1-work/orig');
const TMP = mkdtempSync(join(tmpdir(), 'u31-rigid-reaction-off-'));
let checks = 0;
let failures = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const swap = (map) => ({
  name: 'orig-swap',
  setup(b) {
    b.onLoad({ filter: /\.ts$/ }, (a) => {
      const base = a.path.split('/').pop();
      const src = map[base];
      if (!src) return undefined;
      return { contents: readFileSync(src, 'utf8'), loader: 'ts', resolveDir: dirname(a.path) };
    });
  },
});
async function load(contents, tag, map = null) {
  const out = join(TMP, `${tag}.mjs`);
  await build({ stdin: { contents, resolveDir: ROOT, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', plugins: map ? [swap(map)] : [] });
  const m = await import(pathToFileURL(out).href);
  unlinkSync(out);
  return m;
}

check('pre-edit rigidBodies.ts copy exists', existsSync(ORIG_RIGID), ORIG_RIGID);
const RIGID_ENTRY = `export { createRigidSolver, stepRigidBodies, fillRigidCurlAccel, fillRigidCurlAngAccel, rigidCurlParamsFromConfig } from './lib/rigidBodies.ts';`;
const O = await load(RIGID_ENTRY, 'orig-rigid', { 'rigidBodies.ts': ORIG_RIGID });
const N = await load(`${RIGID_ENTRY}\nexport { resolveRigidFreeReaction } from './lib/rigidParticleReaction.ts';`, 'new-rigid');
check('bundles differ (the pre-edit copy really was swapped in)', typeof N.resolveRigidFreeReaction === 'function' && O.stepRigidBodies.toString() !== N.stepRigidBodies.toString());

// ── scenes ────────────────────────────────────────────────────
function makeCells(specs) {
  const n = specs.length;
  const centroids = new Float32Array(n * 3); const radii = new Float32Array(n); const coreRadii = new Float32Array(n); const cellCounts = new Int32Array(n);
  specs.forEach((s, i) => { centroids[i * 3] = s.pos[0]; centroids[i * 3 + 1] = s.pos[1]; centroids[i * 3 + 2] = s.pos[2]; radii[i] = s.radius; coreRadii[i] = s.radius; cellCounts[i] = s.count ?? 10; });
  return { assignment: new Int32Array(0), localOffsets: new Float32Array(0), centroids, radii, coreRadii, cellCounts, bodyCount: n };
}
function makeShapeCells(specs) {
  const assignment = []; const offsets = [];
  const centroids = new Float32Array(specs.length * 3); const radii = new Float32Array(specs.length); const coreRadii = new Float32Array(specs.length); const cellCounts = new Int32Array(specs.length);
  specs.forEach((s, bi) => {
    centroids[bi * 3] = s.pos[0]; centroids[bi * 3 + 1] = s.pos[1]; centroids[bi * 3 + 2] = s.pos[2];
    radii[bi] = s.radius; coreRadii[bi] = 0.3; cellCounts[bi] = s.count ?? 8;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { assignment.push(bi); offsets.push(sx * s.half[0], sy * s.half[1], sz * s.half[2]); }
  });
  return { assignment: new Int32Array(assignment), localOffsets: new Float32Array(offsets), centroids, radii, coreRadii, cellCounts, bodyCount: specs.length };
}
function gridSpecs(count, spacing = 6, y0 = 30, extra = {}) {
  const specs = []; const side = Math.ceil(Math.cbrt(count));
  for (let i = 0; i < count; i++) {
    const x = (i % side) - (side - 1) / 2; const y = Math.floor(i / side) % side; const z = Math.floor(i / (side * side));
    specs.push({ pos: [x * spacing, y0 + y * spacing, z * spacing - spacing], radius: 2, count: 10, ...extra });
  }
  return specs;
}
const GRAVITY = -0.2 * 9.8 * 60;
const CURL_CFG = { gpgpuCurlEnabled: true, gpgpuCurlStrength: 1, gpgpuCurlScale: 0.008, gpgpuCurlSpeed: 1, gpgpuCurlMode: 'curl', gpgpuCurlOctaves: 1, gpgpuCurlSymmetry: 'none' };
const SCENES = {
  'glue+floor (64 bodies, adjacent)': {
    cells: () => makeCells(gridSpecs(64, 4)), build: { glueEnabled: true, startSleeping: false },
    opts: { gravityY: GRAVITY, floorEnabled: true, floorY: 0, bounceRadius: 1000, restitution: 0.2, friction: 0.5, glueEnabled: true, glueStrength: 45 },
  },
  'curl force + torque + wake threshold (64, start sleeping on floor)': {
    cells: () => makeCells(gridSpecs(64, 6, 2)), build: { glueEnabled: false, startSleeping: true }, curl: true,
    opts: { gravityY: GRAVITY, floorEnabled: true, floorY: 0, bounceRadius: 1000, restitution: 0.2, friction: 0.5, glueEnabled: false, glueStrength: 45, externalWakeThreshold: 50 },
  },
  'OBB + convex inertia (27 shaped)': {
    cells: () => makeShapeCells(gridSpecs(27, 5, 20, { half: [1.6, 0.6, 0.9] })), build: { glueEnabled: false, startSleeping: false, convexEnabled: true },
    opts: { gravityY: GRAVITY, floorEnabled: true, floorY: 0, bounceRadius: 1000, restitution: 0.3, friction: 0.5, glueEnabled: false, glueStrength: 45, convexEnabled: true, convexInertiaEnabled: true },
  },
  'free fall, varying dt incl. 0-substep frames (8)': {
    cells: () => makeCells(gridSpecs(8, 6, 40)), build: { glueEnabled: false, startSleeping: false }, dts: true,
    opts: { gravityY: GRAVITY, floorEnabled: true, floorY: 0, bounceRadius: 1000, restitution: 0.2, friction: 0.5, glueEnabled: false, glueStrength: 45 },
  },
};
const FRAMES = 180;
const dtAt = (sc, f) => (sc.dts ? [1 / 60, 1 / 400, 1 / 400, 1 / 30, 0, 1 / 60, 1 / 144][f % 7] : 1 / 60);
const snap = (st) => [st.accumulator, st.time, ...st.bodies.flatMap((b) => [...b.pos, ...b.vel, ...b.quat, ...b.angVel, b.sleeping ? 1 : 0, b.sleepTimer])];
const bitEq = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

function run(lib, sc, variant) {
  const st = lib.createRigidSolver(sc.cells(), sc.build);
  const n = st.bodies.length;
  const accel = new Float32Array(n * 3); const ang = new Float32Array(n * 3);
  const zero = new Float32Array(n * 3);
  const trail = []; const steps = [];
  for (let f = 0; f < FRAMES; f++) {
    const opts = { ...sc.opts };
    if (sc.curl) {
      const params = lib.rigidCurlParamsFromConfig(CURL_CFG, st.time);
      lib.fillRigidCurlAccel(st, params, 1, 0.1, accel); lib.fillRigidCurlAngAccel(st, params, 1, 0.1, ang);
      opts.externalAccel = accel; opts.externalAngAccel = ang;
    }
    if (variant === 'null') opts.externalImpulse = null;
    else if (variant === 'zero') opts.externalImpulse = zero;
    else if (variant === 'tiny') { const t = new Float32Array(n * 3); t[1] = -1e-3; opts.externalImpulse = f === 0 ? t : null; }
    else if (variant === 'key-off' || variant === 'key-unset') {
      const keys = { active: true, freeEnabled: true, ...(variant === 'key-off' ? { freeReaction: false } : {}) };
      const state = N.resolveRigidFreeReaction(keys, { useWebGPU: false, stacksActive: false, solverBound: true });
      opts.externalImpulse = state.active ? zero : null; // OFF must resolve to null
    }
    steps.push(lib.stepRigidBodies(st, dtAt(sc, f), opts));
    trail.push(snap(st));
  }
  return { trail, steps };
}
for (const [name, sc] of Object.entries(SCENES)) {
  const ref = run(O, sc, 'absent');
  const moved = !bitEq(ref.trail[0], ref.trail[ref.trail.length - 1]);
  for (const variant of ['absent', 'null', 'zero', 'key-off', 'key-unset']) {
    const got = run(N, sc, variant);
    let firstBad = -1;
    for (let f = 0; f < FRAMES; f++) if (!bitEq(ref.trail[f], got.trail[f]) || ref.steps[f] !== got.steps[f]) { firstBad = f; break; }
    check(`T3 [${name}] externalImpulse ${variant}: bit-identical to pre-edit solver over ${FRAMES} frames`, firstBad === -1 && moved, `first divergent frame ${firstBad}, moved ${moved}`);
  }
  // negative control: one tiny non-zero impulse on frame 0 must diverge (the comparison is not vacuous)
  {
    const got = run(N, sc, 'tiny');
    const diverged = got.trail.some((t, f) => !bitEq(ref.trail[f], t));
    check(`T3 [${name}] negative control: a 1e-3 impulse on body 0 diverges from the pre-edit trail`, diverged);
  }
  console.log(`  [T3 ${name}] substeps total=${ref.steps.reduce((a, b) => a + b, 0)} zero-substep frames=${ref.steps.filter((s) => s === 0).length} variants compared=5`);
}

// ── resolveRigidFreeReaction ──────────────────────────────────
{
  const R = N.resolveRigidFreeReaction;
  const route = { useWebGPU: false, stacksActive: false, solverBound: true };
  const eq = (a, b) => a.active === b.active && a.refused === b.refused;
  check('T3 resolve: key unset → inactive, no refusal', eq(R({ active: true, freeEnabled: true }, route), { active: false, refused: null }));
  check('T3 resolve: key false → inactive, no refusal', eq(R({ active: true, freeEnabled: true, freeReaction: false }, route), { active: false, refused: null }));
  check('T3 resolve: key null / non-boolean truthy → inactive', eq(R({ active: true, freeEnabled: true, freeReaction: null }, route), { active: false, refused: null }) && eq(R({ active: true, freeEnabled: true, freeReaction: 1 }, route), { active: false, refused: null }));
  check('T3 resolve: rigid key OFF → inactive, no refusal', eq(R({ active: false, freeEnabled: true, freeReaction: true }, route), { active: false, refused: null }));
  check('T3 resolve: free key OFF → inactive, no refusal', eq(R({ active: true, freeEnabled: false, freeReaction: true }, route), { active: false, refused: null }));
  check('T3 resolve: key OFF on WebGPU → no refusal shown (OFF does nothing)', eq(R({ active: true, freeEnabled: true, freeReaction: false }, { ...route, useWebGPU: true }), { active: false, refused: null }));
  check('T3 resolve: all ON → active', eq(R({ active: true, freeEnabled: true, freeReaction: true }, route), { active: true, refused: null }));
  check('T3 resolve: ON + WebGPU → refused webgpu', eq(R({ active: true, freeEnabled: true, freeReaction: true }, { ...route, useWebGPU: true }), { active: false, refused: 'webgpu' }));
  check('T3 resolve: ON + replica stacks → refused replica-stacks (also over WebGPU)', eq(R({ active: true, freeEnabled: true, freeReaction: true }, { ...route, stacksActive: true }), { active: false, refused: 'replica-stacks' }) && eq(R({ active: true, freeEnabled: true, freeReaction: true }, { useWebGPU: true, stacksActive: true }), { active: false, refused: 'replica-stacks' }));
  check('T3 resolve: ON but no solver bound → inactive, no refusal', eq(R({ active: true, freeEnabled: true, freeReaction: true }, { ...route, solverBound: false }), { active: false, refused: null }));
}

// ── shader strings with rigidFreeCapture absent ───────────────
{
  const SH_ENTRY = `export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity';`;
  const map = {
    'gpgpuShaderSimulationVelocityMainTail.ts': join(ORIG_SHADERS, 'gpgpuShaderSimulationVelocityMainTail.ts'),
    'gpgpuShaderSimulationVelocityMainForces.ts': join(ORIG_SHADERS, 'gpgpuShaderSimulationVelocityMainForces.ts'),
  };
  check('pre-G1 shader copies exist', Object.values(map).every((p) => existsSync(p)));
  const SO = await load(SH_ENTRY, 'orig-shader', map);
  const SN = await load(SH_ENTRY, 'new-shader');
  const combos = {
    stock: undefined,
    rigidFree: { rigidFree: true },
    rigidFreeCellReturned: { rigidFree: true, rigidCellSamplerReturned: true },
    rigidFreeSplices: { rigidFree: true, targetSpeed: true, domainFloor: true, crowdBehavior: true, ocean: true },
    crowdOnly: { crowdBehavior: true },
    rigidFreeCaptureFalse: { rigidFree: true, rigidFreeCapture: false },
  };
  for (const [k, opts] of Object.entries(combos)) {
    const a = SO.buildVelocityFragment('', undefined, opts);
    const b = SN.buildVelocityFragment('', undefined, opts);
    check(`T3 shader OFF [${k}]: byte-identical to pre-G1 (${b.length} chars)`, a === b, `${a.length} vs ${b.length}`);
  }
  const on = SN.buildVelocityFragment('', undefined, { rigidFree: true, rigidFreeCapture: true });
  const off = SN.buildVelocityFragment('', undefined, { rigidFree: true });
  check('T3 shader: the capture variant differs only when requested (ON ≠ OFF)', on !== off);
}

// ══ stage 2 ═══════════════════════════════════════════════════
const ORIG2 = process.env.U31_ORIG_STAGE2 ?? join(homedir(), 'cc-u31-impl/stage2-work/orig');
// ── T3 (stage 2): default, legacy reload, resolution ─────────
{
  const C = await load(`
    export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
    export { resolveRigid } from './lib/rigidBodies.ts';
    export { resolveRigidFreeReaction, rigidFreeCaptureVariantActive } from './lib/rigidParticleReaction.ts';
    export { velocityVariantOptions } from './components/useGpgpuSimulationAssets.ts';
    export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
  `, 'stage2-config');
  check('T3 default: DEFAULT_CONFIG.gpgpuRigidFreeReaction === false', C.DEFAULT_CONFIG.gpgpuRigidFreeReaction === false, String(C.DEFAULT_CONFIG.gpgpuRigidFreeReaction));
  const legacyBaseline = JSON.parse(readFileSync(join(ORIG2, 'lib/presetCompactBaseline.json'), 'utf8'));
  check('T3 legacy: the pre-stage-2 compact baseline has no reaction key (a save written before the key)', !('gpgpuRigidFreeReaction' in legacyBaseline));
  const legacyOn = { ...legacyBaseline, gpgpuRigidEnabled: true, gpgpuRigidFreeEnabled: true };
  const reloaded = C.normalizeConfig(legacyOn);
  check('T3 legacy reload: normalizeConfig(save without the key, rigid + free ON) → key false', reloaded.gpgpuRigidFreeReaction === false, String(reloaded.gpgpuRigidFreeReaction));
  check('T3 legacy reload: the other saved keys survive (rigid / free ON kept)', reloaded.gpgpuRigidEnabled === true && reloaded.gpgpuRigidFreeEnabled === true);
  check('T3 legacy reload: resolveRigid(reloaded).freeReaction === false', C.resolveRigid(reloaded).freeReaction === false);
  const st = C.resolveRigidFreeReaction(C.resolveRigid(reloaded), { useWebGPU: false, stacksActive: false, solverBound: true });
  check('T3 legacy reload: reaction inactive, nothing refused (legacy path verbatim)', st.active === false && st.refused === null);
  check('T3 legacy reload: no capture variant', C.velocityVariantOptions(reloaded, 64).rigidFreeCapture === false && C.rigidFreeCaptureVariantActive(reloaded) === false);
  const strReload = C.buildVelocityFragment('', undefined, C.velocityVariantOptions(reloaded, 64));
  const strFreeOnly = C.buildVelocityFragment('', undefined, C.velocityVariantOptions(C.normalizeConfig({ ...C.DEFAULT_CONFIG, gpgpuRigidEnabled: true, gpgpuRigidFreeEnabled: true }), 64));
  check('T3 legacy reload: the built velocity string equals the free-ON / reaction-default string (no capture)', strReload === strFreeOnly && strReload.indexOf('kaloRigidCapture') < 0);
  for (const bad of ['true', 1, 'on', null]) {
    const r = C.normalizeConfig({ ...legacyOn, gpgpuRigidFreeReaction: bad });
    check(`T3 reload: saved non-boolean ${JSON.stringify(bad)} → OFF`, r.gpgpuRigidFreeReaction === false && C.resolveRigid(r).freeReaction === false, String(r.gpgpuRigidFreeReaction));
  }
  const on = C.normalizeConfig({ ...legacyOn, gpgpuRigidFreeReaction: true });
  check('T3 reload: saved true → ON, resolveRigid().freeReaction true, capture variant on', on.gpgpuRigidFreeReaction === true && C.resolveRigid(on).freeReaction === true && C.velocityVariantOptions(on, 64).rigidFreeCapture === true);
  const onNoFree = C.normalizeConfig({ ...legacyOn, gpgpuRigidFreeEnabled: false, gpgpuRigidFreeReaction: true });
  check('T3 variant: reaction ON but free OFF → no capture variant', C.velocityVariantOptions(onNoFree, 64).rigidFreeCapture === false);
  const strOn = C.buildVelocityFragment('', undefined, C.velocityVariantOptions(on, 64));
  check('T3 variant: reaction ON string carries the capture (declared once, written once at the loop entry)', (strOn.match(/layout\(location = 1\) out highp vec4 kaloRigidCapture;/g) || []).length === 1 && (strOn.match(/kaloRigidCapture = vec4\(vel, 1\.0\);/g) || []).length === 1);
  const baselineNow = JSON.parse(readFileSync(join(ROOT, 'lib/presetCompactBaseline.json'), 'utf8'));
  check('T3 compact baseline: the key is recorded as false', baselineNow.gpgpuRigidFreeReaction === false);
}

// ── T7: wiring shape ─────────────────────────────────────────
{
  const src = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  const tail = src('components/gpgpuShaderSimulationVelocityMainTail.ts');
  const seg = (re) => {
    const m = tail.match(re);
    return m ? m[1] : null;
  };
  const plain = seg(/const VEL_FRAG_TAIL_RIGID_FREE = \/\* glsl \*\/ `([\s\S]*?)`;/);
  const cap = seg(/const VEL_FRAG_TAIL_RIGID_FREE_CAPTURE = \/\* glsl \*\/ `([\s\S]*?)`;/);
  check('T7 capture segment = the reflection segment + exactly the capture line', !!plain && !!cap && cap.replace('      kaloRigidCapture = vec4(vel, 1.0);\n', '') === plain);
  check('T7 the reflection law line appears once in each segment, unchanged', (plain.match(/if \(vn < 0\.0\) vel -= n \* vn \* \(1\.0 \+ uRigidFreeBounce\);/g) || []).length === 1 && (cap.match(/if \(vn < 0\.0\) vel -= n \* vn \* \(1\.0 \+ uRigidFreeBounce\);/g) || []).length === 1);
  const C2 = await load(`export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity';`, 'stage2-shader');
  const onStr = C2.buildVelocityFragment('', undefined, { rigidFree: true, rigidFreeCapture: true });
  const iMain = onStr.indexOf('void main() {');
  const iDecl = onStr.indexOf('layout(location = 1) out highp vec4 kaloRigidCapture;');
  check('T7 output declared before `void main() {`', iDecl >= 0 && iMain > iDecl);
  check('T7 output zeroed right after `void main() {` (before any early return)', onStr.slice(iMain).replace(/^void main\(\) \{\s*/, '').startsWith('kaloRigidCapture = vec4(0.0);'));
  const firstReturn = onStr.indexOf('return;', iMain);
  check('T7 the zeroing precedes the first early return of main', firstReturn > onStr.indexOf('kaloRigidCapture = vec4(0.0);'));

  const passes = src('components/gpgpuSimulationPasses.ts');
  const iCapRender = passes.indexOf('gl.setRenderTarget(reactionPass.captureTarget);');
  const iCopy = passes.indexOf('args.blitMat.uniforms.uTex.value = reactionPass.velocityTexture;');
  const iAgg = passes.indexOf('reactionPass.aggregate(gl, posIn.texture, args.rigidBodyTex as THREE.Texture, args.rigidBodyCount ?? 0, rigid.restitution);');
  const iLiquid = passes.indexOf('  if (liquidIntegrate) {\n    runLiquidSolveStep({');
  const iVelMat = passes.indexOf('  if (reactionCapture && reactionPass && args.blitMat) {');
  const iBind = passes.indexOf('    simMesh.material = velSimMat;\n    gl.setRenderTarget(reactionPass.captureTarget);\n    gl.render(simScene, simCamera);');
  check('T7 passes: velocity material bound → capture render → copy into velOut → aggregate, before the liquid solve', iVelMat > 0 && iBind > iVelMat && iCapRender > iBind && iCopy > iCapRender && iAgg > iCopy && iLiquid > iAgg, `${iVelMat} ${iBind} ${iCapRender} ${iCopy} ${iAgg} ${iLiquid}`);
  check('T7 passes: the uncleared helper keeps exactly its two historical call sites', (passes.match(/renderMainSimPassUncleared\(gl, simScene, simCamera\)/g) || []).length === 2);
  check('T7 passes: the capture stands only with the pass supplied, the solver bound, the free key, a blit material, the same pool width and the capture string in use', /const reactionCapture = !!reactionPass && rigidActive && rigid\.freeEnabled && !!args\.blitMat\s+&& reactionPass\.texSize === texSize\s+&& velSimMat\.fragmentShader\.indexOf\('kaloRigidCapture'\) >= 0;/.test(passes));
  const elseBlock = passes.slice(passes.indexOf('  } else {', iAgg), passes.indexOf('  if (liquidIntegrate) {\n    runLiquidSolveStep({'));
  check('T7 passes: the plain path keeps the historical velocity render verbatim', elseBlock.includes('simMesh.material = velSimMat;\n    gl.setRenderTarget(velOut);\n    if (mainPassClearSuppressionSafe) renderMainSimPassUncleared(gl, simScene, simCamera);\n    else gl.render(simScene, simCamera);'));
  const reactionPassSrc = src('components/gpgpuRigidReactionPass.ts');
  check('T7 pass: the capture target is the only two-output target (count 2), chain targets single-output', (reactionPassSrc.match(/makeFloatRT\(texSize, texSize, 2\)/g) || []).length === 1 && reactionPassSrc.includes('this.heights.map((h) => makeFloatRT(bodyCount, h))'));
  const runtime = src('components/useGpgpuRuntime.ts');
  check('T7 velOut stays single-output (makeRT has no count)', /function makeRT\(size: number\)[\s\S]{0,400}stencilBuffer: false,\n  \}\);/.test(runtime) && !/function makeRT\(size: number\)[\s\S]{0,400}count:/.test(runtime));
  check('T7 gather uses the velocity pass predicate and the twin increment with v0', reactionPassSrc.includes('if (dist < bp.w && dist > 0.000001) {') && reactionPassSrc.includes('float vn = dot(cap.xyz, n);') && reactionPassSrc.includes('acc += -(n * vn * (1.0 + uRigidFreeBounce));') && reactionPassSrc.includes('vec4 bp = texture2D(uRigidBodyTex, vec2((float(b) + 0.5) / 256.0, 0.125));'));

  const scene = src('components/sceneGpgpuSystem.tsx');
  check('T7 scene: the reaction is resolved per frame against routing.useWebGPU and the stacks flag', /resolveRigidFreeReaction\(reactionKeys, \{\s+useWebGPU: routing\.useWebGPU,\s+stacksActive,\s+solverBound: reactionSolverBound,\s+\}\)/.test(scene));
  check('T7 scene: the runner gets the pass only while the reaction is active', scene.includes('rigidReactionPass: rigidReactionStateRef.current.active ? rigidReactionPassRef.current : null,'));
  const stackCall = scene.slice(scene.indexOf('runReplicaStackPasses({'), scene.indexOf('});', scene.indexOf('runReplicaStackPasses({')));
  check('T7 scene: the replica-stack runner is never handed the reaction pass', stackCall.length > 0 && !stackCall.includes('rigidReaction'));
  check('T7 scene: inactive → pending records expire with the reason and the pass is disposed', /if \(!reactionState\.active\) \{\s+if \(reactionLedger\.pending\.length > 0\) \{[\s\S]{0,300}expireReactionLedger\(reactionLedger, reason\);[\s\S]{0,120}rigidReactionPassRef\.current\.dispose\(\);/.test(scene));
  check('T7 scene: take only while active; impulse handed only with a take; commit against the steps run', scene.includes('const reactionTake = rigidReactionStateRef.current.active\n          ? takeReactionImpulse(reactionLedger, rigidSolver, rigidSolver.bodies.length)\n          : null;') && scene.includes('reactionTake && reactionTake.impulse ? { ...rigidStepOptions, externalImpulse: reactionTake.impulse } : rigidStepOptions,') && scene.includes('if (reactionTake) commitReactionTake(reactionLedger, reactionTake, rigidStepsRun);'));
  // Re-pin (2026-12-24, #504; judgment-501-u31-t7-20261224.md): the
  // anchor no longer requires the span line and the runner call to be
  // byte-adjacent — #501 inserts the split-kill binding block between
  // them. The runner position is taken on its own, the span must stand
  // before it, and the readback → push order after the runner returns
  // is unchanged.
  const iRun = scene.indexOf('runSimulationPasses({');
  const iSpan = scene.indexOf("beginWebGL2Span('webgl2.sim-core');");
  const iRead = scene.indexOf('const rb = reactionPass.readback(glCtx);');
  const iPush = scene.indexOf('const seq = pushReactionRecord(reactionLedger, {');
  check('T7 scene: readback → ledger push right after the runner returns', iRun > 0 && iSpan > 0 && iSpan < iRun && iRead > iRun && iPush > iRead);
  check('T7 scene: checkpoint restore (success) and clock write-back expire the records', scene.includes("expireReactionLedger(rigidReactionLedgerRef.current, 'checkpoint-restore');") && scene.includes("expireReactionLedger(rigidReactionLedgerRef.current, 'time-reset');"));

  // the position pass: string and variant key untouched by stage 2,
  // except the β1 insertion (stage 3b, 2026-12-21 judgment "T8(d) is
  // β1": while the reaction ledger is on, the position pass takes the
  // integer free gate too). The check stays byte-exact: removing the
  // one β1 insertion must give the pre-stage-2 line verbatim, and the
  // insertion must stand exactly once. The OFF built strings are
  // pinned byte-identical in u31-rigid-free-set (T5 (4)).
  // Follow-up (2026-12-23, commander disposition): U3-5
  // (u3-5-shape-collision, landed 2026-12-23) appended the
  // shapeProjection option to the factory line — the same-line change
  // declared in the U3-5 integration record §6 (a). The factory-line
  // check below therefore strips that one U3-5 segment as well (and
  // requires it to stand exactly once) before the byte comparison.
  const assets = src('components/useGpgpuSimulationAssets.ts');
  const assetsOrig = readFileSync(join(ORIG2, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
  const posKey = (t) => (t.match(/const posVariantKey = \(c: ParticleConfig\) => `[^\n]*`;/) || [''])[0];
  const B1_KEY = "${rigidFreeCaptureVariantActive(c) ? ':rigidFreeIntHash' : ''}";
  check('T7 position pass: the position variant key is byte-identical to before stage 2 except the one β1 suffix (present only while the reaction ledger is on)', posKey(assets) !== '' && posKey(assets).split(B1_KEY).length === 2 && posKey(assets).replace(B1_KEY, '') === posKey(assetsOrig));
  const posFactory = (t) => (t.match(/fragmentShader: buildPositionFragment\(\{[^\n]*\}\),/) || [''])[0];
  const B1_OPT = 'rigidFreeIntHash: rigidFreeCaptureVariantActive(config), ';
  const U35_OPT = ', shapeProjection: shapeCollisionActive(config)';
  check('T7 position pass: the position material factory line is byte-identical to before stage 2 except the one β1 option and the one U3-5 shapeProjection option', posFactory(assets) !== '' && posFactory(assets).split(B1_OPT).length === 2 && posFactory(assets).split(U35_OPT).length === 2 && posFactory(assets).replace(B1_OPT, '').replace(U35_OPT, '') === posFactory(assetsOrig));
  check('T7 position shader module: no capture / reaction reference', !src('components/gpgpuShaderSimulationPosition.ts').includes('kaloRigidCapture') && !src('components/gpgpuShaderSimulationPosition.ts').includes('RigidFreeReaction'));
}

console.log(`\nu31-rigid-reaction-off: ${checks - failures}/${checks} PASS, ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
