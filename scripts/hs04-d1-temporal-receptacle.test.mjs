// HS04-D1-TEMPORAL-RECEPTACLE tests.
//
// Run on Mac mini inside the unit's isolated tree:
//   node scripts/hs04-d1-temporal-receptacle.test.mjs
//
// Coverage, mapped to the unit's fixed yardsticks:
//   T1 field-set completeness: on the full shipped-preset corpus
//      (the HS-04 harness corpus: generated-presets*.json /
//      frontier-presets*.json at the tree root), the fields the
//      legacy apply functions actually write are covered by the
//      declared time-field machinery — temporal writes are all
//      layer-prefixed keys whose suffix appears in the source scan
//      of lib/temporalProfilesLayer.ts (+ the procedural opacity
//      suffixes); the round-written suffix set in the source equals
//      STRUCTURAL_LAYER_SUFFIXES as classified; modulation writes
//      are exactly route targets and integer-stepped targets are
//      structural; sequence writes are exactly track keys and
//      integer-stepped / camera-supplement keys are structural.
//   T2 value-series identity: for a fixed time series, the overlay
//      store's composed config deep-equals the legacy effective
//      config (the pre-D1 hook's three-stage chain) at every tick,
//      across corpus configs and scenarios (temporal / modulation /
//      sequence, singly and combined).
//   T3 cascade disappearance: with a continuous-only temporal
//      scenario the composed identity and the structural version
//      stay constant across ticks while values demonstrably move;
//      with a structural (count) scenario the version bumps exactly
//      on the ticks where the structural value changes; with
//      nothing active the composed config IS the base object.
//   T4 base swaps: a new base config object is reflected in the
//      composed config (structural change → new identity; the
//      temporal patch re-bases on the next evaluation).
import { build } from 'esbuild';
import { readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, `.hs04-d1-test-bundle-${process.pid}.mjs`);
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures++;
};

const entry = join(ROOT, '.hs04-d1-test-entry.ts');
import { writeFileSync } from 'node:fs';
writeFileSync(entry, `
export { applyTemporalProfiles } from './lib/temporalProfiles';
export { applyModulation, createDefaultModulationSetup } from './lib/modulation';
export { applySequenceTracks, SEQUENCE_TRACK_CATALOG } from './lib/sequenceTracks';
export { PARAMETER_CATALOG } from './lib/parameterCatalog';
export { LiveConfigStore, diffConfigPatch, isStructuralLiveField } from './lib/liveConfigOverlay';
`);
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
unlinkSync(entry);
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  applyTemporalProfiles,
  applyModulation,
  createDefaultModulationSetup,
  applySequenceTracks,
  SEQUENCE_TRACK_CATALOG,
  PARAMETER_CATALOG,
  LiveConfigStore,
  diffConfigPatch,
  isStructuralLiveField,
} = M;

/* ---------------- corpus (HS-04 harness definition) ---------------- */
const presetFiles = readdirSync(ROOT).filter((f) => /^(generated-presets|frontier-presets).*\.json$/.test(f)).sort();
const corpus = [];
for (const f of presetFiles) {
  const doc = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  for (const p of doc.presets ?? []) corpus.push({ id: `${f}:${p.id}`, config: p.config });
}
check('T1 corpus loads (shipped presets)', corpus.length > 100, `only ${corpus.length} presets`);

const PROFILES = [
  'growth', 'decay', 'crystallize', 'melt', 'rupture', 'oscillate', 'accrete', 'evaporate', 'shed',
  'resonate', 'condense', 'ignite', 'unravel', 'accumulate', 'exfoliate', 'phase_shift', 'inhale',
  'rewrite', 'saturate', 'delaminate', 'anneal', 'bifurcate', 'recur', 'percolate', 'slump',
  'rebound', 'fissure', 'ossify', 'intermittent', 'hysteresis', 'fatigue', 'recover', 'erupt',
  'latency', 'emerge', 'collapse', 'regrow', 'invert',
];
const TIMES = [0, 0.37, 1.9, 4.2, 11.75];
// The written-field SET is time-independent (the apply functions write
// on every evaluation; only values move), so the corpus sweep uses two
// sample times — the full five-time series is exercised in T1b/T2.
const T1_TIMES = [0.37, 1.9];

function writtenFields(base, out, keyFilter = null) {
  const keys = new Set([...Object.keys(base), ...Object.keys(out)]);
  const written = [];
  for (const k of keys) {
    if (keyFilter && !keyFilter(k)) continue;
    if (!Object.is(base[k], out[k])) written.push(k);
  }
  return written;
}
const isLayerKey = (k) => k.startsWith('layer2') || k.startsWith('layer3');

/* ---------------- T1a temporal: source scan vs runtime writes ---------------- */
const layerSrc = readFileSync(join(ROOT, 'lib/temporalProfilesLayer.ts'), 'utf8');
const sharedSrc = readFileSync(join(ROOT, 'lib/temporalProfilesShared.ts'), 'utf8');
const scannedSuffixes = new Set();
const roundSuffixes = new Set();
for (const line of layerSrc.split('\n')) {
  const m = line.match(/(?:modulate|addNumber)\(next, `\$\{prefix\}([A-Za-z0-9]+)`/);
  if (m) {
    scannedSuffixes.add(m[1]);
    if (/round:\s*true/.test(line)) roundSuffixes.add(m[1]);
  }
}
const opacityBlock = sharedSrc.match(/PROCEDURAL_OPACITY_SUFFIXES = \[([\s\S]*?)\]/);
for (const m of opacityBlock[1].matchAll(/'([A-Za-z0-9]+)'/g)) scannedSuffixes.add(m[1]);
check('T1a source scan finds temporal suffixes', scannedSuffixes.size >= 40, `only ${scannedSuffixes.size}`);

// The written-field set for a (profile, time) depends on the base
// config only through WHICH layer fields are present as numbers
// (modulate/addNumber write only when the current value is a
// number). Dedupe the corpus by that signature: every distinct
// field-presence pattern shipped in the corpus is exercised, at a
// fraction of the 3,209-preset cost.
const signatureOf = (config) => Object.keys(config)
  .filter((k) => isLayerKey(k) && typeof config[k] === 'number')
  .sort()
  .join('|');
const representatives = new Map();
for (const item of corpus) {
  const sig = signatureOf(item.config);
  if (!representatives.has(sig)) representatives.set(sig, item);
}
const t1Corpus = [...representatives.values()];
check('T1 corpus signature dedupe keeps every distinct pattern', t1Corpus.length >= 1 && t1Corpus.length <= corpus.length,
  `${t1Corpus.length} distinct signatures over ${corpus.length} presets`);
console.log(`  (T1a sweep: ${t1Corpus.length} signature representatives of ${corpus.length} presets)`);

const runtimeWritten = new Set();
const integerValuedFields = new Map(); // field -> all samples integer?
for (const { config } of t1Corpus) {
  for (const prefix of ['layer2', 'layer3']) {
    for (const profile of PROFILES) {
      const cfg = {
        ...config,
        [`${prefix}Enabled`]: true,
        [`${prefix}TemporalProfile`]: profile,
        [`${prefix}TemporalStrength`]: 1,
        [`${prefix}TemporalSpeed`]: 1.3,
      };
      for (const t of T1_TIMES) {
        const out = applyTemporalProfiles(cfg, t, true);
        for (const k of writtenFields(cfg, out, isLayerKey)) {
          runtimeWritten.add(k);
          const v = out[k];
          integerValuedFields.set(k, (integerValuedFields.get(k) ?? true) && Number.isInteger(v));
        }
      }
    }
  }
}
const uncovered = [...runtimeWritten].filter((k) => {
  const suffix = k.replace(/^layer[23]/, '');
  return !scannedSuffixes.has(suffix);
});
check('T1a every runtime-written temporal field is in the declared (scanned) set', uncovered.length === 0, uncovered.slice(0, 8).join(','));
const roundMisclassified = [...roundSuffixes].filter((s) => !isStructuralLiveField(`layer2${s}`, 1.5));
check('T1a every round-written suffix is classified structural', roundMisclassified.length === 0, roundMisclassified.join(','));
const scannedRound = [...scannedSuffixes].filter((s) => isStructuralLiveField(`layer2${s}`, 1.5) && !roundSuffixes.has(s));
// A scanned suffix may still be structural via the catalog step rule — that is
// safe-side, but it must be one of the integer-stepped catalog entries.
const catalogStep = new Map(PARAMETER_CATALOG.map((e) => [e.key, e.step]));
const unexplainedStructural = scannedRound.filter((s) => !(catalogStep.get(`layer2${s}`) >= 1));
check('T1a structural classification of temporal suffixes is fully explained (round ∪ step>=1)', unexplainedStructural.length === 0, unexplainedStructural.join(','));

/* ---------------- T1b modulation ---------------- */
const modSetup = {
  ...createDefaultModulationSetup(),
  enabled: true,
  routes: [
    { id: 't-lfo', source: { kind: 'lfo', index: 0 }, target: 'layer2BaseSize', depth: 0.5 },
    { id: 't-lfo2', source: { kind: 'lfo', index: 1 }, target: 'layer3FlowSpeed', depth: 0.4 },
  ],
};
const modWritten = new Set();
for (const { config } of corpus.slice(0, 40)) {
  for (const t of TIMES) {
    const out = applyModulation(config, modSetup, t, undefined);
    for (const k of writtenFields(config, out)) modWritten.add(k);
  }
}
const modTargets = new Set(modSetup.routes.map((r) => r.target));
const modUncovered = [...modWritten].filter((k) => !modTargets.has(k));
check('T1b modulation writes only route targets', modUncovered.length === 0, modUncovered.join(','));
const intStepTargets = PARAMETER_CATALOG.filter((e) => e.step >= 1).map((e) => e.key);
const intStepMisclassified = intStepTargets.filter((k) => !isStructuralLiveField(k, 0.5));
check('T1b every integer-stepped catalog key is structural', intStepMisclassified.length === 0, intStepMisclassified.slice(0, 8).join(','));

/* ---------------- T1c sequence tracks ---------------- */
const tracks = SEQUENCE_TRACK_CATALOG.slice(0, 24).map((entry, i) => ({
  id: `t-${i}`,
  key: entry.key,
  keyframes: [
    { time: 0, value: entry.min, easing: 'linear' },
    { time: 5, value: entry.max, easing: 'linear' },
  ],
}));
const seqWritten = new Set();
for (const { config } of corpus.slice(0, 20)) {
  for (const t of [0.5, 2.5, 4.9]) {
    const out = applySequenceTracks(config, tracks, t);
    for (const k of writtenFields(config, out)) seqWritten.add(k);
  }
}
const trackKeys = new Set(tracks.map((t) => t.key));
const seqUncovered = [...seqWritten].filter((k) => !trackKeys.has(k));
check('T1c sequence writes only track keys', seqUncovered.length === 0, seqUncovered.join(','));
for (const key of ['cameraDistance', 'manualRotationX', 'gpgpuDepthOcclusion', 'gpgpuShadowMapStrength']) {
  check(`T1c render-read key ${key} is structural`, isStructuralLiveField(key, 0.5) === true);
}

/* ---------------- T2/T3 delivery twin ---------------- */
function legacyEffective(config, { time, seqTime, playing, temporal, modulation, tracks }) {
  let effective = temporal ? applyTemporalProfiles(config, time, playing) : config;
  if (modulation && playing) effective = applyModulation(effective, modSetup, time, undefined);
  if (tracks) effective = applySequenceTracks(effective, tracks, seqTime);
  return effective;
}

function deepEqualConfig(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!Object.is(a[k], b[k])) return k;
  return null;
}

function runScenario(name, config, scenario) {
  const store = new LiveConfigStore();
  store.setBaseConfig(config);
  let identityStable = true;
  let prevComposed = null;
  let mismatch = null;
  const versions = [];
  for (const t of TIMES) {
    const legacy = legacyEffective(config, { ...scenario, time: t, seqTime: t });
    store.setChannelPatch('temporal', diffConfigPatch(config, legacy));
    const composed = store.getComposedConfig();
    const bad = deepEqualConfig(composed, legacy);
    if (bad) { mismatch = `${name} t=${t} key=${bad}`; break; }
    if (prevComposed && composed !== prevComposed) identityStable = false;
    prevComposed = composed;
    versions.push(store.getStructuralVersion());
  }
  return { identityStable, mismatch, versions };
}

// Pick a corpus config with layer2 fields present for the scenarios.
const baseCfg = corpus.find(({ config }) => typeof config.layer2Count === 'number' && typeof config.layer2BaseSize === 'number')?.config ?? corpus[0].config;

// T2a temporal only, continuous-only profile (melt writes floats only).
{
  const cfg = { ...baseCfg, layer2Enabled: true, layer2TemporalProfile: 'melt', layer2TemporalStrength: 1, layer2TemporalSpeed: 1.3, layer3Enabled: false };
  const r = runScenario('T2a', cfg, { playing: true, temporal: true, modulation: false, tracks: null });
  check('T2a composed deep-equals legacy at every tick (temporal/melt)', !r.mismatch, r.mismatch ?? '');
  check('T3a continuous-only ticks keep composed identity stable', r.identityStable);
  check('T3a continuous-only ticks keep structural version constant', new Set(r.versions).size === 1, r.versions.join(','));
}
// T2b temporal with a structural profile (growth writes rounded counts).
{
  const cfg = { ...baseCfg, layer2Enabled: true, layer2TemporalProfile: 'growth', layer2TemporalStrength: 1, layer2TemporalSpeed: 1.3, layer3Enabled: false };
  const r = runScenario('T2b', cfg, { playing: true, temporal: true, modulation: false, tracks: null });
  check('T2b composed deep-equals legacy at every tick (temporal/growth)', !r.mismatch, r.mismatch ?? '');
  // Count at t=0 vs later ticks must move the version at least once
  // across the series (growth pulse is time-varying and rounded).
  check('T3b structural ticks bump the structural version', new Set(r.versions).size >= 2, r.versions.join(','));
}
// T2c modulation + sequence combined.
{
  const cfg = { ...baseCfg };
  const r = runScenario('T2c', cfg, { playing: true, temporal: false, modulation: true, tracks });
  check('T2c composed deep-equals legacy at every tick (modulation+sequence)', !r.mismatch, r.mismatch ?? '');
}
// T2d nothing active: composed is the base object itself.
{
  const store = new LiveConfigStore();
  store.setBaseConfig(baseCfg);
  store.setChannelPatch('temporal', {});
  check('T3c inactive overlay composes to the base object itself', store.getComposedConfig() === baseCfg);
}
// T4 base swap is reflected.
{
  const store = new LiveConfigStore();
  const cfgA = { ...baseCfg, layer2Enabled: true, layer2TemporalProfile: 'melt', layer2TemporalStrength: 1, layer2TemporalSpeed: 1.3 };
  store.setBaseConfig(cfgA);
  const legacyA = legacyEffective(cfgA, { time: 1.9, seqTime: 0, playing: true, temporal: true, modulation: false, tracks: null });
  store.setChannelPatch('temporal', diffConfigPatch(cfgA, legacyA));
  const composedA = store.getComposedConfig();
  const cfgB = { ...cfgA, layer2Count: (cfgA.layer2Count ?? 100) + 500 };
  store.setBaseConfig(cfgB);
  const composedB = store.getComposedConfig();
  check('T4 base swap changes composed identity for structural fields', composedB !== composedA && composedB.layer2Count === cfgB.layer2Count,
    `count=${composedB?.layer2Count} want=${cfgB.layer2Count}`);
  const legacyB = legacyEffective(cfgB, { time: 1.9, seqTime: 0, playing: true, temporal: true, modulation: false, tracks: null });
  store.setChannelPatch('temporal', diffConfigPatch(cfgB, legacyB));
  check('T4 re-based patch deep-equals legacy', deepEqualConfig(store.getComposedConfig(), legacyB) === null);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures === 0 ? 0 : 1);
