/**
 * U1-7 SDF stick (XP section 2-11 / tyFlow section 5-24):
 * standalone node test.
 *
 * Pins:
 *  1 resolution (lib/gpgpuStick.ts): the plan is inactive at
 *    the defaults and unless BOTH the stick key and the
 *    analytic SDF key are on; hold / capture values clamp
 *    and fall back on non-finite input.
 *  2 the analytic SDF twin (analyticSdfQuery) against known
 *    values for all five shapes (sphere / box / torus /
 *    capsule / gyroid), normals unit-length and outward.
 *  3 the state machine (stepStickState): capture only on
 *    approach-or-rest within the capture distance (the
 *    solid interior included), never on departure, never
 *    outside the band; the anchor is the surface
 *    projection; the hold counts down by delta and releases
 *    at zero; a held particle displaced from its anchor
 *    loses the hold; an inactive plan never captures.
 *  4 the consumption twins: stickVelocityOverride zeroes a
 *    held particle only; stickPositionPin pins a held
 *    particle to the anchor and exempts a respawned one.
 *  5 key registration: the three keys sit at their defaults
 *    in the product defaults (the derived key set itself is
 *    pinned by validate-keys).
 *  6 the identity rule: the stock velocity / position
 *    fragments contain no stick text; the stick variants
 *    declare uStickTex exactly once per pass, the velocity
 *    hold override lands after the analytic SDF block and
 *    before the final write, the position pin lands before
 *    the final write, and the variants compose with other
 *    variants without duplicate declarations.
 *  7 the WebGPU twin's text form (lib/webgpuCompute.ts):
 *    the stick kernel exists, the velocity struct carries
 *    stickEnabled at the appended tail with the buffer at
 *    832 bytes, both consumer bindings are declared, the
 *    position flag word carries the stick bit, and the
 *    step dispatches the stick kernel.
 *  8 the wiring: the assets build both variants from the
 *    key, the passes drive GpgpuStickPass between the
 *    velocity and position renders and feed the WebGPU
 *    force set, the scene owns the pass lifecycle.
 */
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u17-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const occurrences = (s, sub) => s.split(sub).length - 1;

await build({
  stdin: {
    contents: `
      export {
        resolveSdfStick, sdfStickKeyOn, analyticSdfQuery,
        createStickState, stepStickState,
        stickVelocityOverride, stickPositionPin,
        STICK_BREAK_EPSILON,
      } from './lib/gpgpuStick.ts';
      export { buildVelocityFragment } from './components/gpgpuShaderSimulationVelocity.ts';
      export { buildPositionFragment, SIM_POS_FRAG } from './components/gpgpuShaderSimulationPosition.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  resolveSdfStick, sdfStickKeyOn, analyticSdfQuery,
  createStickState, stepStickState,
  stickVelocityOverride, stickPositionPin,
  STICK_BREAK_EPSILON,
  buildVelocityFragment, buildPositionFragment, SIM_POS_FRAG,
  APP_STATE_DEFAULT_GPGPU,
} = lib;

const cfg = (over = {}) => ({
  gpgpuSdfEnabled: true,
  gpgpuSdfStickEnabled: true,
  gpgpuSdfStickHoldSeconds: 2.0,
  gpgpuSdfStickCaptureDistance: 0.5,
  ...over,
});
const sphere = { shape: 0, x: 0, y: 0, z: 0, size: 10 };

// ── 1. Resolution ────────────────────────────────────────
{
  const off = resolveSdfStick(cfg({ gpgpuSdfStickEnabled: false }));
  check('1a inactive at the master key off', off.active === false);
  const noSdf = resolveSdfStick(cfg({ gpgpuSdfEnabled: false }));
  check('1b inactive while the analytic SDF is off', noSdf.active === false);
  const on = resolveSdfStick(cfg());
  check('1c active with both keys on, values verbatim', on.active && on.holdSeconds === 2.0 && on.captureDistance === 0.5);
  const clamped = resolveSdfStick(cfg({ gpgpuSdfStickHoldSeconds: 9999, gpgpuSdfStickCaptureDistance: -3 }));
  check('1d clamps to [0.05, 120] / [0, 10]', clamped.holdSeconds === 120 && clamped.captureDistance === 0);
  const fallback = resolveSdfStick(cfg({ gpgpuSdfStickHoldSeconds: NaN, gpgpuSdfStickCaptureDistance: Infinity }));
  check('1e non-finite falls back to the defaults', fallback.holdSeconds === 2.0 && fallback.captureDistance === 0.5);
  check('1f sdfStickKeyOn is the master key only', sdfStickKeyOn({ gpgpuSdfStickEnabled: true }) === true && sdfStickKeyOn({ gpgpuSdfStickEnabled: false }) === false);
  check('1g break epsilon is the fixed 0.001', STICK_BREAK_EPSILON === 0.001);
}

// ── 2. Analytic SDF twin ─────────────────────────────────
{
  const s = analyticSdfQuery(sphere, 13, 0, 0);
  check('2a sphere outside', near(s.sd, 3, 1e-9) && near(s.nx, 1, 1e-3) && near(s.ny, 0, 1e-3));
  const si = analyticSdfQuery(sphere, 0, 0, 0);
  check('2b sphere centre', near(si.sd, -10, 1e-9));
  const b = analyticSdfQuery({ shape: 1, x: 0, y: 0, z: 0, size: 10 }, 15, 0, 0);
  check('2c box face', near(b.sd, 5, 1e-9) && near(b.nx, 1, 1e-9));
  const bi = analyticSdfQuery({ shape: 1, x: 0, y: 0, z: 0, size: 10 }, 5, 0, 0);
  check('2d box inside', near(bi.sd, -5, 1e-9) && near(bi.nx, 1, 1e-9));
  const t = analyticSdfQuery({ shape: 2, x: 0, y: 0, z: 0, size: 10 }, 10, 0, 0);
  check('2e torus tube centre', near(t.sd, -3.5, 1e-9), `sd=${t.sd}`);
  const c = analyticSdfQuery({ shape: 3, x: 0, y: 0, z: 0, size: 10 }, 0, 25, 0);
  check('2f capsule cap', near(c.sd, 11, 1e-6), `sd=${c.sd}`);
  const g = analyticSdfQuery({ shape: 4, x: 0, y: 0, z: 0, size: 10 }, 0, 0, 0);
  check('2g gyroid at origin is on the surface', near(g.sd, 0, 1e-9), `sd=${g.sd}`);
  const gl = Math.hypot(g.nx, g.ny, g.nz);
  check('2h gyroid normal is unit length', near(gl, 1, 1e-6), `len=${gl}`);
}

// ── 3. State machine ─────────────────────────────────────
{
  const plan = resolveSdfStick(cfg());
  // Capture on approach: particle at sd = +0.3 moving inward.
  const st = createStickState(1);
  stepStickState(st, [10.3, 0, 0], [-2, 0, 0], 1 / 60, plan, sphere);
  check('3a capture on approach within the band', st[3] === 2.0, `state=${[...st]}`);
  check('3b anchor is the surface projection', near(st[0], 10, 1e-3) && near(st[1], 0, 1e-3) && near(st[2], 0, 1e-3), `anchor=${st[0]},${st[1]},${st[2]}`);
  // No capture on departure.
  const st2 = createStickState(1);
  stepStickState(st2, [10.3, 0, 0], [2, 0, 0], 1 / 60, plan, sphere);
  check('3c no capture while moving away', st2[3] === 0);
  // No capture outside the band.
  const st3 = createStickState(1);
  stepStickState(st3, [11.0, 0, 0], [-2, 0, 0], 1 / 60, plan, sphere);
  check('3d no capture outside the capture distance', st3[3] === 0);
  // Capture at rest exactly on the surface (vn = 0).
  const st4 = createStickState(1);
  stepStickState(st4, [10, 0, 0], [0, 0, 0], 1 / 60, plan, sphere);
  check('3e capture at rest on the surface', st4[3] === 2.0);
  // Capture from inside the solid.
  const st5 = createStickState(1);
  stepStickState(st5, [9.5, 0, 0], [-1, 0, 0], 1 / 60, plan, sphere);
  check('3f capture from inside, anchor projected out', st5[3] === 2.0 && near(st5[0], 10, 1e-3), `state=${[...st5]}`);
  // Countdown and release: hold 0.1 s, delta 0.04 → held,
  // held, released on the third step.
  const shortPlan = resolveSdfStick(cfg({ gpgpuSdfStickHoldSeconds: 0.1 }));
  const st6 = createStickState(1);
  stepStickState(st6, [10.3, 0, 0], [-2, 0, 0], 0.04, shortPlan, sphere);
  check('3g captured with the short hold', near(st6[3], 0.1, 1e-6), `rem=${st6[3]}`);
  stepStickState(st6, [10, 0, 0], [0, 0, 0], 0.04, shortPlan, sphere);
  check('3h countdown step 1', near(st6[3], 0.06, 1e-6), `rem=${st6[3]}`);
  stepStickState(st6, [10, 0, 0], [0, 0, 0], 0.04, shortPlan, sphere);
  check('3i countdown step 2', near(st6[3], 0.02, 1e-6), `rem=${st6[3]}`);
  stepStickState(st6, [10, 0, 0], [0, 0, 0], 0.04, shortPlan, sphere);
  check('3j released when the countdown reaches zero', st6[3] === 0 && st6[0] === 0);
  // Hold break: a held particle found away from its anchor.
  const st7 = createStickState(1);
  stepStickState(st7, [10.3, 0, 0], [-2, 0, 0], 0.01, plan, sphere);
  stepStickState(st7, [30, 0, 0], [0, 0, 0], 0.01, plan, sphere);
  check('3k displacement breaks the hold', st7[3] === 0);
  // A held particle is not re-captured (anchor stands even
  // if it sits at a different surface point would-be anchor).
  const st8 = createStickState(1);
  stepStickState(st8, [10.3, 0, 0], [-2, 0, 0], 0.01, plan, sphere);
  const anchorX = st8[0];
  stepStickState(st8, [10, 0, 0], [-5, 0, 0], 0.01, plan, sphere);
  check('3l no re-capture while held (anchor stands)', st8[0] === anchorX && st8[3] < 2.0 && st8[3] > 0);
  // Inactive plan never captures.
  const st9 = createStickState(1);
  stepStickState(st9, [10.3, 0, 0], [-2, 0, 0], 0.01, resolveSdfStick(cfg({ gpgpuSdfStickEnabled: false })), sphere);
  check('3m inactive plan never captures', st9[3] === 0);
}

// ── 4. Consumption twins ─────────────────────────────────
{
  const st = createStickState(2);
  st[3] = 1.5; st[0] = 10; st[1] = 0; st[2] = 0;
  const vHeld = stickVelocityOverride(st, 0, 3, -2, 1);
  check('4a held velocity zeroed', vHeld[0] === 0 && vHeld[1] === 0 && vHeld[2] === 0);
  const vFree = stickVelocityOverride(st, 1, 3, -2, 1);
  check('4b free velocity verbatim', vFree[0] === 3 && vFree[1] === -2 && vFree[2] === 1);
  const pHeld = stickPositionPin(st, 0, 99, 99, 99, false);
  check('4c held position pinned to the anchor', pHeld[0] === 10 && pHeld[1] === 0 && pHeld[2] === 0);
  const pRespawn = stickPositionPin(st, 0, 1, 2, 3, true);
  check('4d respawn exempt from the pin', pRespawn[0] === 1 && pRespawn[1] === 2 && pRespawn[2] === 3);
  const pFree = stickPositionPin(st, 1, 7, 8, 9, false);
  check('4e free position verbatim', pFree[0] === 7 && pFree[1] === 8 && pFree[2] === 9);
}

// ── 5. Key registration ──────────────────────────────────
{
  check('5a defaults carry the three keys at their defaults',
    APP_STATE_DEFAULT_GPGPU.gpgpuSdfStickEnabled === false
    && APP_STATE_DEFAULT_GPGPU.gpgpuSdfStickHoldSeconds === 2.0
    && APP_STATE_DEFAULT_GPGPU.gpgpuSdfStickCaptureDistance === 0.5);
}

// ── 6. Shader identity + variant assembly ────────────────
{
  const velStock = buildVelocityFragment('', undefined, undefined);
  const posStock = buildPositionFragment();
  check('6a stock velocity has no stick text', !velStock.includes('uStickTex') && !velStock.includes('stickState'));
  check('6b stock position has no stick text', !posStock.includes('uStickTex') && !posStock.includes('stickState'));
  check('6c SIM_POS_FRAG is the default build', SIM_POS_FRAG === posStock);
  const velStick = buildVelocityFragment('', undefined, { stick: true });
  check('6d velocity variant declares uStickTex once', occurrences(velStick, 'uniform sampler2D uStickTex;') === 1);
  const holdIdx = velStick.indexOf('stickState.a > 0.0) vel = vec3(0.0);');
  const sdfVelIdx = velStick.indexOf('// SDF Collider — velocity reflection');
  const velWriteIdx = velStick.lastIndexOf('gl_FragColor = vec4(vel, phaseState);');
  check('6e hold override after the SDF block, before the final write',
    holdIdx > sdfVelIdx && holdIdx < velWriteIdx, `hold=${holdIdx} sdf=${sdfVelIdx} write=${velWriteIdx}`);
  const posStick = buildPositionFragment({ stick: true });
  check('6f position variant declares uStickTex once', occurrences(posStick, 'uniform sampler2D uStickTex;') === 1);
  const pinIdx = posStick.indexOf('if (uStickEnabled && !doRespawn)');
  const posWriteIdx = posStick.lastIndexOf('gl_FragColor = vec4(pos, age);');
  check('6g pin before the final write', pinIdx > 0 && pinIdx < posWriteIdx, `pin=${pinIdx} write=${posWriteIdx}`);
  const velBoth = buildVelocityFragment('', undefined, { stick: true, depthCollision: true });
  check('6h variants compose (stick + depth, one declaration each)',
    occurrences(velBoth, 'uniform sampler2D uStickTex;') === 1 && occurrences(velBoth, 'uniform sampler2D uDepthTex;') === 1);
  const posBoth = buildPositionFragment({ stick: true, depthCollision: true });
  check('6i position variants compose (stick + depth)',
    occurrences(posBoth, 'uniform sampler2D uStickTex;') === 1 && occurrences(posBoth, 'uniform sampler2D uDepthTex;') === 1);
}

// ── 7/8. WebGPU twin + wiring (source text) ──────────────
{
  const wgsl = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
  check('7a stick kernel exists', wgsl.includes('const STICK_WGSL') && wgsl.includes('stickGyroidField'));
  check('7b velocity struct tail + 832-byte buffer', wgsl.includes('stickEnabled : f32') && wgsl.includes('const VEL_UNIFORM_BYTES = 832;'));
  check('7c consumer bindings declared', wgsl.includes('@binding(20) var stickTex') && wgsl.includes('@binding(7) var stickTex'));
  check('7d position flag bit 3 is the stick bit', wgsl.includes('(stickOn ? 8 : 0)') && wgsl.includes('& 8u) != 0u'));
  check('7e the step dispatches the stick kernel', wgsl.includes('ensureWebGPUStickState(state)') && wgsl.includes("stickPassEnc.setPipeline(stick.pipeline)"));
  const passes = readFileSync(join(ROOT, 'components/gpgpuSimulationPasses.ts'), 'utf8');
  check('8a passes drive the stick pass and feed the WGSL force set',
    passes.includes('args.stickPass.run(gl, sb)') && passes.includes('stickEnabled: stickPlanWgpu.active'));
  const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  check('8b scene owns the stick pass lifecycle', scene.includes('new GpgpuStickPass(texSize)') && scene.includes('stickPass: stickPassRef.current'));
  const assets = readFileSync(join(ROOT, 'components/useGpgpuSimulationAssets.ts'), 'utf8');
  check('8c assets build both variants from the key', occurrences(assets, 'stick: sdfStickKeyOn(config)') >= 3);
  const passSrc = readFileSync(join(ROOT, 'components/gpgpuStickPass.ts'), 'utf8');
  check('8d stick pass carries the state law', passSrc.includes('uCaptureDistance') && passSrc.includes('length(pos - anchor) > 0.001'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
