// Layer 1 WP4 — emitter list bake wiring (integration 68,
// step 7, item 5(c) fix).
//
// The respawn side consumed the authored emitter list from the
// start (position fragment variant), but the frame-0 bake in
// components/useGpgpuRuntime.ts never received the list, so a
// list configuration seeded its initial state from the scalar
// default law while respawns followed the list law (gate item
// 5(c): the two forms diverged from frame 0). Pinned here:
//  (a) source pins for the bake wiring: the import, the
//      options gate carrying the list predicate, the
//      emitterList option resolved exactly like the sibling
//      options, and the reseed dependency on the list key;
//  (b) the behavioural identity through the runtime's own
//      option shape: a single config bakes bit-identical
//      arrays before / after the wiring (the option stays
//      null), a one-element list config bakes bit-identical
//      arrays to the equivalent single config (the registered
//      5(c) equivalence), and the plain default config is
//      untouched.
// The real-GPU frame-hash re-measurement of item 5(c) is a
// gate-side item, NOT judged here.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wp4-bake-wiring-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// ── (a) source pins ────────────────────────────────────────
{
  const runtime = readFileSync(join(ROOT, 'components', 'useGpgpuRuntime.ts'), 'utf8');
  // PIN RE-RECORDED 2026-12-02 (item 5(b) fix): the
  // runtime also imports emitterAssignmentValues for the
  // spawn-order texture's G channel. Record:
  // kalokagathia-pro/expanded-ruler/item5b-assignment-fix-implementation-record-20261202.md
  check('a runtime: imports the list predicate + resolver',
    runtime.includes("import { emitterAssignmentValues, emitterListActive, parseEmitterList, resolveEmitterList } from '../lib/gpgpuEmitterList';"));
  check('a runtime: the bake options gate carries the list predicate',
    runtime.includes("|| (stageOn('deform') && deformVariantActive(config)) || (stageOn('emitter-list') && emitterListActive(config))"));
  // PIN RE-RECORDED 2026-12-01 (EMIT-REF): the resolution is
  // hoisted into emitListResolution above the bake call and
  // shared with the per-element source clouds, so the option
  // line reads the hoisted value; the emitterSources option
  // rides alongside. Record:
  // kalokagathia-pro/PIN_RERECORD_20261201_EMITREF.md
  check('a runtime: the emitterList option is resolved like the sibling options',
    runtime.includes('const emitListResolution = emitterListActive(config) ? resolveEmitterList(config) : null;')
    && runtime.includes("emitterList: stageOn('emitter-list') && emitListResolution ? emitListResolution.emitters : null,")
    && runtime.includes("emitterSources: stageOn('emitter-list') ? emitSourceClouds : null,"));
  check('a runtime: the reseed effect depends on the list key',
    runtime.includes('config.gpgpuEmitters,'));
}

// ── (b) behavioural identity ───────────────────────────────
await build({
  stdin: {
    contents: `
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { buildGpgpuInitialData } from './lib/gpgpuInitialData.ts';
      export { resolveEmitterList, emitterListActive } from './lib/gpgpuEmitterList.ts';
      export {
        resolveEmitterTransform, emitterTransformActive, emitterVelocityDirectedActive,
        resolveEmitterBaseDirection, clampEmitterVelSpeed, clampEmitterVelSpread,
      } from './lib/gpgpuEmitter.ts';
      export { resolveEmitLightPos } from './lib/gpgpuLightUnits.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: BUNDLE,
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const BASE = {
  layer1Enabled: false, layer2Enabled: false, layer3Enabled: false,
  ambientEnabled: false, gpgpuEnabled: true, gpgpuEmitShape: 'sphere',
  gpgpuGravity: 0, gpgpuTurbulence: 0, gpgpuCount: 8192, gpgpuSize: 1.3,
  gpgpuOpacity: 0.9, gpgpuSpeed: 1, gpgpuTrailEnabled: false,
  rotationSpeedX: 0, rotationSpeedY: 0, gpgpuFloorEnabled: false,
  gpgpuExecutionPreference: 'webgl', gpgpuDrag: 1.1, gpgpuSeed: 1,
};
const el = (extra = {}) => ({
  shape: 'sphere', respawnShape: 'auto', pos: [0, 0, 0], rot: [0, 0, 0],
  scale: 1, velMode: 'directed', velDir: [1, 0, 0], velSpeed: 10,
  velSpread: 0.1, weight: 1, lightUnit: 1, weightFromLight: false, ...extra,
});
const singleCfg = {
  ...M.DEFAULT_CONFIG, ...BASE,
  gpgpuEmitterPosX: 10, gpgpuEmitterPosY: 5, gpgpuEmitterPosZ: 0,
  gpgpuEmitterVelMode: 'directed',
  gpgpuEmitterVelDirX: 0, gpgpuEmitterVelDirY: 1, gpgpuEmitterVelDirZ: 0,
  gpgpuEmitterVelSpeed: 15, gpgpuEmitterVelSpread: 0.2,
};
const listCfg = {
  ...M.DEFAULT_CONFIG, ...BASE,
  gpgpuEmitters: JSON.stringify([
    el({ pos: [10, 5, 0], velMode: 'directed', velDir: [0, 1, 0], velSpeed: 15, velSpread: 0.2, weight: 1 }),
  ]),
};
const plainCfg = { ...M.DEFAULT_CONFIG, ...BASE };

// The runtime's option shape, before the fix (no emitterList
// field, gate without the predicate) and after it. The E3 /
// distribution / deform inputs are inactive in these scenes.
function emitOptions(config, withList) {
  const anyActive =
    config.gpgpuEmitShape === 'light' ||
    M.emitterTransformActive(config) ||
    M.emitterVelocityDirectedActive(config) ||
    (withList && M.emitterListActive(config));
  if (!anyActive) return null;
  return {
    lightPos: M.resolveEmitLightPos(config),
    transform: M.emitterTransformActive(config) ? M.resolveEmitterTransform(config) : null,
    initialVelocity: M.emitterVelocityDirectedActive(config)
      ? {
          dir: M.resolveEmitterBaseDirection(config),
          speed: M.clampEmitterVelSpeed(config.gpgpuEmitterVelSpeed ?? 2),
          spread: M.clampEmitterVelSpread(config.gpgpuEmitterVelSpread ?? 0.5),
        }
      : null,
    cloud: null,
    path: null,
    maskAccept: null,
    distribution: null,
    deform: null,
    ...(withList
      ? { emitterList: M.emitterListActive(config) ? M.resolveEmitterList(config).emitters : null }
      : {}),
  };
}
const bake = (config, withList) => M.buildGpgpuInitialData(
  128,
  config.gpgpuBounceRadius,
  config.gpgpuEmitShape,
  config.gpgpuSeed,
  config.gpgpuAgeMax,
  null,
  emitOptions(config, withList),
);
const sha = (d) => createHash('sha256')
  .update(Buffer.from(d.posData.buffer, d.posData.byteOffset, d.posData.byteLength))
  .update(Buffer.from(d.velData.buffer, d.velData.byteOffset, d.velData.byteLength))
  .digest('hex');
const same = (a, b) => sha(a) === sha(b);

{
  const aBefore = bake(singleCfg, false);
  const aAfter = bake(singleCfg, true);
  check('b single config: the wiring leaves the bake bit-identical', same(aAfter, aBefore),
    `${sha(aAfter)} vs ${sha(aBefore)}`);
  const cAfter = bake(listCfg, true);
  check('b one-element list: bakes bit-identical to the equivalent single config', same(cAfter, aAfter),
    `${sha(cAfter)} vs ${sha(aAfter)}`);
  const bBefore = bake(listCfg, false);
  check('b list config: the wired bake differs from the unwired scalar bake', !same(cAfter, bBefore));
  const pBefore = bake(plainCfg, false);
  const pAfter = bake(plainCfg, true);
  check('b plain config: the wiring leaves the bake bit-identical', same(pAfter, pBefore),
    `${sha(pAfter)} vs ${sha(pBefore)}`);
}

console.log(`layer1-wp4-emitter-list-bake-wiring: ${failures === 0 ? 'ALL PASS' : `${failures} FAILURES`}`);
if (failures > 0) process.exit(1);
