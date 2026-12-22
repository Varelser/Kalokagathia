// Dedicated tests for TIME-CONSUMPTION: the physics-side
// consumption points of the F1 PARAM-KEYFRAME resolution.
//
// Two halves:
//  (1) wiring — the frame loop of components/
//      sceneGpgpuSystem.tsx takes ONE frame resolution
//      (simConfig) and the loop-internal physics consumers
//      read it, while change detection and the F1 draw-side
//      consumption keep the authored config;
//  (2) behaviour — the guarantee the wiring relies on:
//      with no tracks the resolution returns the SAME
//      config object (so every switched read is
//      bit-identical to before), and with tracks on
//      physics parameters the time-resolved values reach
//      the physics-side resolution points the loop calls.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

// ---------- (1) wiring ----------
const scene = readFileSync(join(ROOT, 'components/sceneGpgpuSystem.tsx'), 'utf8');

const RESOLUTION = 'const simConfig = resolveParamCurves(config, timeRef.current).config;';
check('the frame resolution is taken exactly once', scene.split(RESOLUTION).length - 1 === 1);
const resAt = scene.indexOf(RESOLUTION);
check('the resolution follows the frame clock advance',
  resAt > scene.indexOf('timeRef.current += dt;'));
check('the resolution precedes the physics consumers',
  resAt > 0 && resAt < scene.indexOf('runSimulationPasses({'));

const CONSUMERS = [
  ['fluid advection pass', 'runFluidAdvectionPass({\n      config: simConfig,'],
  ['audio blast supply', 'resolveGpgpuAudioBlast(simConfig, audioRef.current)'],
  ['audio swirl supply', 'resolveGpgpuAudioSwirl(simConfig, blast)'],
  ['SPH density pass radii', 'simConfig.gpgpuSphRadius, simConfig.gpgpuSphRestDensity'],
  ['liquid state seeding', 'resolveLiquid(simConfig).maxSpeed'],
  ['replica stack passes', 'runReplicaStackPasses({\n        config: simConfig,'],
  ['rigid resolution', 'const rigid = resolveRigid(simConfig);'],
  ['rigid curl params', 'rigidCurlParamsFromConfig(simConfig, rigidSolver.time)'],
  ['rigid step gravity', 'gravityY: -simConfig.gpgpuGravity * 9.8 * 60'],
  ['rigid terrain supply', 'getTerrainHeightfield(simConfig)'],
  ['pyro couple uniforms', 'applyPyroGridCoupleUniforms({\n        config: simConfig,'],
  ['flip3d couple uniforms', 'applyFlip3dCoupleUniforms({\n        config: simConfig,'],
  ['ocean supply resolution', 'const oceanParams = resolveOceanParams(simConfig);'],
  ['main simulation passes', 'runSimulationPasses({\n        useWebGPU: routing.useWebGPU,\n        config: simConfig,'],
  ['pyro grid passes', 'runPyroGridPasses({\n        config: pyroPassConfig,'],
  ['flip3d passes', 'runFlip3dPasses({\n        config: simConfig,'],
  ['flip3d reseed passes', 'runFlip3dReseedPasses({\n        config: simConfig,'],
  ['whitewater passes', 'runWhitewaterSimulationPasses({\n          config: simConfig,'],
  ['aux simulation passes', 'runAuxSimulationPasses({\n        config: simConfig,'],
  ['aux chain passes (level 2)', 'runAuxChainSimulationPasses({\n          config: simConfig,'],
  ['aux chain passes (level 3)', 'runAuxChainSimulationPasses({\n            config: simConfig,'],
  ['aux chain levels', 'resolveAuxLevelPlan(simConfig).levels'],
  ['aux REP life supply', 'resolveTrailAuxLifeSeconds(simConfig) : auxLevel1(simConfig).life'],
  ['spawn-kin drive cycle', 'runSpawnKinDriveCycle(sk.state, simConfig,'],
  ['diag liquid mirror', 'const liquidResolved = resolveLiquid(simConfig);'],
];
for (const [name, needle] of CONSUMERS) {
  check(`physics consumer wired: ${name}`, scene.includes(needle));
}

check('the F1 draw-side consumption is untouched',
  scene.includes('config: resolveParamCurves(config, timeRef.current).config,'));
check('the frame clock scale keeps the authored config',
  scene.includes('scaleFrameDelta(rawDt, config)'));
// Re-pinned at the HOTSPOT-25 landing (2026-12-08): the spawn-epoch
// change detection now compares a value snapshot field by field
// (spawnFieldEq) instead of building the template-string key. The
// pin's meaning is unchanged — the detection still reads the
// authored config (config.*), never the resolved simConfig.
check('change detection keeps the authored config',
  scene.includes('spawnFieldEq(config.gpgpuSpawnBurst, spawnSnap.burst)') && scene.includes('spawnFieldEq(config.gpgpuCount, spawnSnap.count)'));

// ---------- (2) behaviour ----------
const PC = await loadFile('lib/gpgpuParamCurves.ts');
const CA = await loadFile('lib/gpgpuCurveAssets.ts');
const OC = await loadFile('lib/gpgpuOcean.ts');
const RB = await loadFile('lib/rigidBodies.ts');
const LQ = await loadFile('lib/gpgpuLiquid.ts');

// Identity: the property every switched consumption point
// relies on for untracked scenes.
const plain = { gpgpuParamCurves: '', gpgpuGravity: 1.25, gpgpuSphRestDensity: 2 };
check('empty track document returns the same object',
  PC.resolveParamCurves(plain, 5).config === plain);
const noKey = { gpgpuGravity: 1.25 };
check('a missing track document returns the same object',
  PC.resolveParamCurves(noKey, 5).config === noKey);

// Reach: tracks on physics parameters resolve by time and
// land in the physics-side resolution points.
const ramp = {
  name: 'ramp', closed: false,
  anchors: [
    { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [5, 0.5, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [10, 1, 0], in: [0, 0, 0], out: [0, 0, 0] },
  ],
};
// The curve's y IS the parameter value (clamped to the
// catalog range), so the tolerance track rides its own
// curve drawn inside its narrow range.
const rampFine = {
  name: 'rampFine', closed: false,
  anchors: [
    { p: [0, 0.001, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [5, 0.0505, 0], in: [0, 0, 0], out: [0, 0, 0] },
    { p: [10, 0.1, 0], in: [0, 0, 0], out: [0, 0, 0] },
  ],
};
const assets = CA.serializeCurveAsset({ v: 1, curves: [ramp, rampFine] });
const tracked = (param) => ({ param, curve: 'ramp', timeStart: 0, timeEnd: 10 });
const authored = {
  gpgpuParamCurves: JSON.stringify({
    tracks: [
      ...['gpgpuGravity', 'gpgpuSphRestDensity', 'gpgpuOceanWaveHeight', 'gpgpuRigidRestitution'].map(tracked),
      { param: 'gpgpuLiquidErrorTolerance', curve: 'rampFine', timeStart: 0, timeEnd: 10 },
    ],
  }),
  gpgpuCurveAssets: assets,
  gpgpuGravity: 0.25,
  gpgpuSphRestDensity: 2,
  gpgpuOceanWaveHeight: 1.5,
  gpgpuRigidRestitution: 0.2,
  gpgpuLiquidErrorTolerance: 0.01,
  gpgpuSpeed: 0.75,
};
const mid = PC.resolveParamCurves(authored, 5);
check('mid-window the resolution applies to every tracked physics parameter', mid.applied.length === 5);
check('gravity resolves to the curve value at the frame time', near(mid.config.gpgpuGravity, 0.5));
check('SPH rest density resolves to the curve value at the frame time', near(mid.config.gpgpuSphRestDensity, 0.5));
check('the rigid step reads the resolved restitution', near(RB.resolveRigid(mid.config).restitution, 0.5));
check('the ocean supply reads the resolved wave height', near(OC.resolveOceanParams(mid.config).waveHeight, 0.5));
check('the liquid solver reads the resolved error tolerance', near(LQ.resolveLiquid(mid.config).errorTolerance, 0.0505));
check('an untracked parameter keeps the authored value', mid.config.gpgpuSpeed === 0.75);
check('the authored config is not mutated', authored.gpgpuGravity === 0.25 && authored.gpgpuSphRestDensity === 2);
const start = PC.resolveParamCurves(authored, 0);
check('the window start reads the curve start', near(start.config.gpgpuGravity, 0));
const end = PC.resolveParamCurves(authored, 10);
check('the window end reads the curve end', near(end.config.gpgpuGravity, 1));
const past = PC.resolveParamCurves(authored, 30);
check('past the window the end value holds', near(past.config.gpgpuGravity, 1));

console.log(`\ntime-consumption: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
