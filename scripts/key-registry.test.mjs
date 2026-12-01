// Key registry (領域1 A) — product-side consistency checks.
// The registry is generated data; this test pins it to the product:
// the recorded fingerprint must equal the sha256 of the sorted key
// set (the validate-keys formula), the key count must match, and
// representative defaults — including the keys added after v2.27.0 —
// must match the product's defaults. If the product key set changes,
// regenerate the registry instead of editing it (or this test).
// Run: node scripts/key-registry.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.key-registry-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { KEY_REGISTRY, KEY_REGISTRY_KEY_COUNT, KEY_REGISTRY_FINGERPRINT, getKeyEntry, hasKeyEntry } from './lib/keyRegistry/index.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

check('registry key count is 1767', M.KEY_REGISTRY_KEY_COUNT === 1767 && M.KEY_REGISTRY.length === 1767,
  `${M.KEY_REGISTRY_KEY_COUNT}/${M.KEY_REGISTRY.length}`);
const names = M.KEY_REGISTRY.map((e) => e.key);
check('no duplicate keys', new Set(names).size === names.length);
const fp = createHash('sha256').update([...names].sort().join('\n') + '\n', 'utf8').digest('hex');
check('fingerprint equals sha256 of the sorted key set (validate-keys formula)', fp === M.KEY_REGISTRY_FINGERPRINT, fp);
check('fingerprint matches the product record (846914c4…)', M.KEY_REGISTRY_FINGERPRINT === '846914c42553a1c582fa3e39868f5be0da2b62216724a31c269bc7b2900828e3');
check('every entry is in the legacy fingerprint', M.KEY_REGISTRY.every((e) => e.inLegacyFingerprint === true));

// Defaults of the keys added after v2.27.0 (liquid / strip / AA / BN / deterministic).
const newDefaults = {
  gpgpuLiquidEnabled: false, gpgpuLiquidDensityIterations: 2, gpgpuLiquidDivergenceIterations: 2,
  gpgpuLiquidSubstepMaxDt: 0.002, gpgpuLiquidMaxSubsteps: 12, gpgpuLiquidErrorTolerance: 0.01,
  gpgpuLiquidCflEnabled: false, gpgpuLiquidCflNumber: 0.4, gpgpuLiquidCflMinSubsteps: 3,
  gpgpuVellumStripRows: 4, gpgpuSplatAaEnabled: false, postBnDitherEnabled: false,
  gpgpuDeterministicMode: false, gpgpuDeterministicFps: 60,
};
for (const [k, v] of Object.entries(newDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('CflMinSubsteps range comes from the panel catalog', (() => {
  const r = M.getKeyEntry('gpgpuLiquidCflMinSubsteps')?.range;
  return r && r.min === 1 && r.max === 16 && r.step === 1;
})());
// Defaults + ranges of the Wave B keys (foundation Ki-6 / Ki-7 / Ki-3).
const waveBDefaults = {
  gpgpuOitEnabled: false, gpgpuOitWeightScale: 1,
  gpgpuPyroVolumeMultiScatter: 0, gpgpuPyroVolumePhaseG: 0,
  gpgpuFogMultiScatter: 0, gpgpuFogPhaseG: 0,
  gpgpuAttrDebuggerEnabled: false,
};
for (const [k, v] of Object.entries(waveBDefaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('Wave B numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuPyroVolumeMultiScatter', 0, 2, 0.05) && eq('gpgpuPyroVolumePhaseG', -0.9, 0.9, 0.05)
    && eq('gpgpuFogMultiScatter', 0, 2, 0.05) && eq('gpgpuFogPhaseG', -0.9, 0.9, 0.05)
    && eq('gpgpuOitWeightScale', 0.1, 10, 0.05);
})());
check('Vellum mode type includes strip (Rope)', M.getKeyEntry('gpgpuVellumMode')?.tsType.includes("'strip'"));
check('tone mapping type includes silver (area3)', M.getKeyEntry('postToneMapping')?.tsType.includes("'silver'"));
{
  // For literal-union types the short `type` field and `tsType`
  // must agree (the A merge once left two stale `type` values;
  // deltaPatch and the drift check read `type`).
  const stale = M.KEY_REGISTRY.filter((e) => typeof e.tsType === 'string'
    && e.tsType.startsWith("'") && e.tsType.includes('|') && e.type !== e.tsType).map((e) => e.key);
  check('type and tsType agree on literal-union entries', stale.length === 0, stale.join(', '));
}
// Defaults + ranges of the GS-01 keys (Golden Showcase GS-01:
// the audio swirl gain and its treble blast sibling, integrated
// as a pair — the swirl composes on the treble-carrying blast).
const gs01Defaults = { gpgpuAudioSwirl: 0, gpgpuAudioTrebleBlast: 0 };
for (const [k, v] of Object.entries(gs01Defaults)) {
  const e = M.getKeyEntry(k);
  check(`default of ${k} is ${JSON.stringify(v)}`, e !== undefined && e.default === v, e ? JSON.stringify(e.default) : 'missing');
}
check('GS-01 numeric ranges come from the panel catalog', (() => {
  const eq = (k, min, max, step) => {
    const r = M.getKeyEntry(k)?.range;
    return r && r.min === min && r.max === max && r.step === step;
  };
  return eq('gpgpuAudioSwirl', 0, 4, 0.05) && eq('gpgpuAudioTrebleBlast', 0, 4, 0.05);
})());
// Default + range of the WP23 V5 key (radiative cooling of the
// grid Pyro solver: the Stefan-Boltzmann step of the combined
// cooling grammar in lib/pyroGrid.ts, guarded by > 0 so the
// default 0 = off keeps the legacy exponential cooling
// bit-identical).
{
  const e = M.getKeyEntry('gpgpuPyroRadiativeCooling');
  check('default of gpgpuPyroRadiativeCooling is 0', e !== undefined && e.default === 0, e ? JSON.stringify(e.default) : 'missing');
  const r = e?.range;
  check('WP23 V5 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 4 && r.step === 0.05, JSON.stringify(r));
}
// Default of the WP23-EMIT key (Pyro grid emission source
// list: a JSON list key registered as type/default only after
// the gpgpuEmitters precedent; the empty default = disabled,
// which falls back to the legacy single source).
{
  const e = M.getKeyEntry('gpgpuPyroSources');
  check('default of gpgpuPyroSources is empty (disabled)', e !== undefined && e.default === '', e ? JSON.stringify(e.default) : 'missing');
  check('gpgpuPyroSources is a string key with no catalog range (JSON-list precedent)',
    e !== undefined && e.type === 'string' && e.range === null, e ? JSON.stringify(e.range) : 'missing');
}
// Defaults + range of the GS-07 keys (Golden Showcase GS-07
// premise work: the optical flow force — the enable defaults
// to false = the exact legacy path, the strength to 1.0, the
// terrain slope force's form; range from the panel catalog).
{
  const en = M.getKeyEntry('gpgpuFlowForceEnabled');
  check('default of gpgpuFlowForceEnabled is false', en !== undefined && en.default === false, en ? JSON.stringify(en.default) : 'missing');
  const st = M.getKeyEntry('gpgpuFlowForceStrength');
  check('default of gpgpuFlowForceStrength is 1', st !== undefined && st.default === 1, st ? JSON.stringify(st.default) : 'missing');
  const r = st?.range;
  check('GS-07 numeric range comes from the panel catalog',
    !!r && r.min === 0 && r.max === 5 && r.step === 0.05, JSON.stringify(r));
}
check('unknown key lookup is undefined', M.getKeyEntry('noSuchKeyAnywhere') === undefined && !M.hasKeyEntry('noSuchKeyAnywhere'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
