// FIX-R2-LOW-MISC dedicated test: one behavioural probe
// per applied sub-item (S2-16 is not applied — see the
// implementation record).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'r2-lowmisc-entry.ts');
fs.writeFileSync(entry, `
export { SIM_VELLUM_TET_LAMBDA_FRAG, SIM_VELLUM_TET_APPLY_FRAG } from ${JSON.stringify(join(CWD, 'components/gpgpuShaderVellumTet.ts'))};
export { serializeBakeV21Checkpoint, parseBakeV21Checkpoint, bakeV21CheckpointSerializedLength } from ${JSON.stringify(join(CWD, 'lib/bakeV21Checkpoint.ts'))};
export { GpgpuScriptBakeRunner } from ${JSON.stringify(join(CWD, 'lib/gpgpuScriptBakeRunner.ts'))};
export { GpgpuScriptBakeStore, scriptBakeInputsFromInitialData } from ${JSON.stringify(join(CWD, 'lib/gpgpuScriptBake.ts'))};
export { parsePresetLibraryData, parsePersistedPresetRecords, hasPersistedPresetRecords, PRESET_LIBRARY_VERSION, PRESET_STORAGE_KEY } from ${JSON.stringify(join(CWD, 'lib/appStateLibrary.ts'))};
export { ensureStorageHydration } from ${JSON.stringify(join(CWD, 'lib/storageDb.ts'))};
export { velocitySlopeSamplerReturned } from ${JSON.stringify(join(CWD, 'components/gpgpuShaderSimulationVelocityPreamble.ts'))};
export { buildVelocityFragment, SIM_VEL_FRAG } from ${JSON.stringify(join(CWD, 'components/gpgpuShaderSimulationVelocity.ts'))};
`);
const out = join(tmpdir(), 'r2-lowmisc-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- S2-12: the lambda fragment no longer declares the
// unused uniform; the apply fragment keeps its own.
ok('S2-12 lambda fragment drops uTetSizeF', !M.SIM_VELLUM_TET_LAMBDA_FRAG.includes('uTetSizeF'));
ok('S2-12 apply fragment still declares and uses uTetSizeF',
  M.SIM_VELLUM_TET_APPLY_FRAG.includes('uniform vec2 uTetSizeF;') && M.SIM_VELLUM_TET_APPLY_FRAG.includes('vellumTetUv(tetIndex, uTetSizeF)'));

// --- MED-6: length arithmetic + failure codes.
const COUNT = 5;
const rf32 = (n) => Float32Array.from({ length: n }, (_, i) => i * 0.25 - 1);
const full = {
  meta: { frameIndex: 48, totalSubsteps: 1234, simTimeSec: 123.456, dtPrev: 0.0167, substepResidualTime: 0.000123, recipeHash: 'r', envFingerprint: 'e', dfsphWarmStartMode: 'stored' },
  prng: { algorithm: 'philox4x32', seed: 7, counterHi: 1, counterLo: 2 },
  particles: { count: COUNT, position: rf32(15), velocity: rf32(15), particleId: new Uint32Array(COUNT), age: rf32(5), life: rf32(5), mass: rf32(5), volume: rf32(5), extra: { temperature: rf32(5) } },
  solvers: {
    dfsph: { kappa: rf32(5), kappaV: rf32(5) },
    mpm: { fp: rf32(45), cp: rf32(45), jp: rf32(5) },
    flip: { cp: rf32(45), gridU: rf32(24), gridV: rf32(24), gridW: rf32(24) },
    xpbd: { lambda: rf32(7), rigidQuat: rf32(8), rigidOmega: rf32(6) },
  },
};
const zeroed = { ...full, meta: { ...full.meta, dfsphWarmStartMode: 'zeroed-at-boundary' }, solvers: {} };
const minimal = { meta: full.meta, prng: full.prng, particles: { ...full.particles, extra: undefined }, solvers: {} };
for (const [name, fixture] of [['full', full], ['zeroed', zeroed], ['minimal', minimal]]) {
  ok(`MED-6 length matches serialize (${name})`,
    M.bakeV21CheckpointSerializedLength(fixture) === M.serializeBakeV21Checkpoint(fixture).length);
}
{
  const bytes = M.serializeBakeV21Checkpoint(full);
  const wrongCount = M.parseBakeV21Checkpoint(bytes, COUNT + 1);
  ok('MED-6 wrong-count parse carries the structured code', !wrongCount.ok && wrongCount.code === 'count-mismatch');
  const badMagic = new Uint8Array(bytes); badMagic[0] = 0;
  const other = M.parseBakeV21Checkpoint(badMagic, COUNT);
  ok('MED-6 unrelated failures carry no count code', !other.ok && other.code === undefined);
}

// --- MED-8: an errored worker is terminated.
{
  class FakeWorker {
    constructor() { this.onmessage = null; this.onerror = null; this.terminated = false; }
    postMessage(msg) {
      if (msg && msg.kind === 'init') {
        setTimeout(() => { if (!this.terminated && this.onerror) this.onerror(new Error('boom')); }, 5);
      }
    }
    terminate() { this.terminated = true; }
  }
  const workers = [];
  const store = new M.GpgpuScriptBakeStore({
    gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake',
    gpgpuScriptSource: 'def bake(state):\n    pass\n', gpgpuScriptSeed: 42,
  });
  const runner = new M.GpgpuScriptBakeRunner(store, {
    workerFactory: () => { const w = new FakeWorker(); workers.push(w); return w; },
    assetIndexUrl: 'https://example.invalid/', frameTimeoutMs: 500, totalTimeoutMs: 5000,
  });
  const posData = new Float32Array(32); const velData = new Float32Array(32);
  const r = await runner.bakeOne({ inputs: M.scriptBakeInputsFromInitialData(posData, velData), declaredChannels: ['rand'] });
  ok('MED-8 the bake against an erroring worker fails', r && r.ok === false);
  ok('MED-8 the errored worker was terminated', workers.length === 1 && workers[0].terminated === true);
  runner.dispose();
}

// --- MED-14: version finiteness.
{
  const inf = M.parsePresetLibraryData({ version: 1e999, presets: [], presetSequence: [], currentConfig: {} });
  ok('MED-14 a non-finite version falls back to the library version', !!inf && inf.version === M.PRESET_LIBRARY_VERSION);
  const finite = M.parsePresetLibraryData({ version: 3, presets: [], presetSequence: [], currentConfig: {} });
  ok('MED-14 a finite version is kept', !!finite && finite.version === 3);
}

// --- G3-8 (a): truth-table equivalence against the
// pre-fix slope predicate (copied here as the reference).
function oldSlope(o) {
  if (o?.ruleVelEffects) return true;
  if (o?.emitterList && !o?.particleRulesLive && !o?.fieldInstances && !o?.pathAssets
    && !o?.crowdPathAssets && !o?.flowForce && !o?.pathFollow) return true;
  let additions = 0;
  if (o?.flowForce) additions += 1;
  if (o?.spawnKin) additions += 1;
  if (o?.crowdBehavior) additions += 1;
  if (o?.ocean) additions += 1;
  if (o?.mergedSupply) { additions += 1; } else {
    if (o?.particleRulesLive) additions += 1;
    if (o?.fieldInstances || o?.pathAssets || o?.crowdPathAssets || o?.emitterList || o?.pathFollow) additions += 1;
  }
  return additions >= 2;
}
{
  const fields = ['ruleVelEffects', 'flowForce', 'particleRulesLive', 'mergedSupply', 'fieldInstances', 'pathAssets', 'crowdPathAssets', 'emitterList', 'pathFollow', 'spawnKin', 'crowdBehavior', 'ocean'];
  let diffs = 0; let badDiff = 0;
  for (let mask = 0; mask < (1 << fields.length); mask++) {
    const o = {};
    fields.forEach((f, i) => { if (mask & (1 << i)) o[f] = true; });
    const before = oldSlope(o);
    const after = M.velocitySlopeSamplerReturned(o);
    if (before !== after) {
      diffs++;
      if (!(before === true && after === false && o.emitterList && o.mergedSupply)) badDiff++;
    }
  }
  ok('G3-8 slope predicate changes only for emitterList + mergedSupply', badDiff === 0);
  ok('G3-8 the changed combination actually exists', diffs > 0);
}
// --- G3-8 (b): merged-only assembles the merged form.
ok('G3-8 merged-only no longer falls back to the stock fragment',
  M.buildVelocityFragment('', undefined, { mergedSupply: true }) !== M.SIM_VEL_FRAG);
ok('G3-8 no variants still yields the stock fragment',
  M.buildVelocityFragment('', undefined, {}) === M.SIM_VEL_FRAG);

// --- G3-11: placement in the scene source.
{
  const scene = fs.readFileSync(join(CWD, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const writeIdx = scene.indexOf('ruleAttrWritePassRef.current.run(');
  const spinIdx = scene.indexOf('spinPassRef.current.run(');
  const orientIdx = scene.indexOf('orientPassRef.current.run(');
  ok('G3-11 spin and orient run after the attribute-write stage', writeIdx >= 0 && spinIdx > writeIdx && orientIdx > writeIdx);
  const region = scene.slice(spinIdx, orientIdx + 800);
  ok('G3-11 both stages read the consumer attribute texture', (region.match(/attrTex: consumerAttrTex,/g) ?? []).length === 2);
}

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
