// Key registry B (reader / adapter / loader) — coexistence proof.
// 1) Reader decision-table checks (§1.2): config wins, localStorage
//    fallback, sentinel = explicit empty, Reset clears both stores,
//    reads never mutate localStorage.
// 2) Adapter: identity for the current registry (no renames),
//    unknown keys preserved and reported, idempotent.
// 3) Loader defaults equal the product's real DEFAULT_CONFIG for
//    every registry key (deep compare, -0/+0 exception only).
// 4) 0 ULP regression: the registry loader's output equals the
//    product's real normalizeConfig over the whole preset library
//    (Object.is per cell, -0/+0 exception only).
// The runtime still loads through normalizeConfig; this test is
// the gate that must stay green before any future switch.
// Run: node scripts/key-registry-loader.test.mjs
import { build } from 'esbuild';
import {mkdtempSync,  readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'key-registry-loader-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY, getKeyEntry } from './lib/keyRegistry/index.ts';
      export { resolveKey, resetKey, setExplicitEmpty, isSentinel } from './lib/keyRegistry/reader.ts';
      export { buildAdapter, applyAdapter } from './lib/keyRegistry/adapter.ts';
      export { buildLoader } from './lib/keyRegistry/loader.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// ---- 1) reader decision table ----
const jsonEntry = M.getKeyEntry('gpgpuPipelineGraph'); // sentinel-confirmed JSON string key
const plainEntry = M.getKeyEntry('gpgpuLiquidEnabled');
check('pipeline graph entry is sentinel-confirmed', jsonEntry?.persistence.emptySentinelConfirmed === true);
{
  const stores = { config: new Map([['gpgpuPipelineGraph', '{"a":1}']]), localStorage: new Map([['gpgpuPipelineGraph', '[]']]) };
  const r = M.resolveKey(jsonEntry, stores);
  check('config value blocks localStorage', r.source === 'config' && r.raw === '{"a":1}' && r.changed === true);
}
{
  const stores = { config: new Map(), localStorage: new Map([['gpgpuPipelineGraph', '[]']]) };
  const r = M.resolveKey(jsonEntry, stores);
  check('localStorage sentinel resolves as explicit empty', r.source === 'localStorage' && r.explicitlyEmpty === true);
  check('read does not mutate localStorage', stores.localStorage.get('gpgpuPipelineGraph') === '[]' && stores.localStorage.size === 1);
}
{
  const stores = { config: new Map([['gpgpuPipelineGraph', '']]), localStorage: new Map([['gpgpuPipelineGraph', '[]']]) };
  const r = M.resetKey(jsonEntry, stores);
  check('reset writes config empty and removes localStorage (no zombie restore)',
    stores.config.get('gpgpuPipelineGraph') === '' && !stores.localStorage.has('gpgpuPipelineGraph') && r.source === 'default');
}
{
  const stores = { config: new Map(), localStorage: new Map() };
  const r = M.setExplicitEmpty(jsonEntry, stores);
  check('explicit empty writes the sentinel into config', stores.config.get('gpgpuPipelineGraph') === '[]' && r.explicitlyEmpty === true);
}
{
  const stores = { config: new Map(), localStorage: new Map() };
  const r = M.resolveKey(plainEntry, stores);
  check('unset key resolves to default', r.source === 'default' && r.changed === false && r.raw === undefined);
}

// ---- 2) adapter ----
{
  const adapter = M.buildAdapter(M.KEY_REGISTRY);
  check('current registry has no renames (identity adapter)', adapter.renames.size === 0);
  const input = { gpgpuLiquidEnabled: true, someUnknownKey: 7 };
  const out = M.applyAdapter(input, adapter);
  check('adapter preserves known and unknown keys', out.config.gpgpuLiquidEnabled === true && out.config.someUnknownKey === 7);
  check('adapter reports unknown keys', JSON.stringify(out.unknownKeys) === JSON.stringify(['someUnknownKey']));
  const again = M.applyAdapter(out.config, adapter);
  check('adapter is idempotent', JSON.stringify(again.config) === JSON.stringify(out.config) && again.conflicts.length === 0);
}

// ---- shared deep compare (Object.is, -0/+0 exception) ----
function deepEqCell(a, b, path, diffs) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Object.is(a, b)) return;
    if (a === 0 && b === 0) return;
    diffs.push(`${path}: ${a} !== ${b}`); return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { diffs.push(`${path}: length ${a.length} !== ${b.length}`); return; }
    for (let i = 0; i < a.length; i++) deepEqCell(a[i], b[i], `${path}[${i}]`, diffs);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).sort(); const kb = Object.keys(b).sort();
    if (JSON.stringify(ka) !== JSON.stringify(kb)) { diffs.push(`${path}: object keys differ`); return; }
    for (const k of ka) deepEqCell(a[k], b[k], `${path}.${k}`, diffs);
    return;
  }
  if (!Object.is(a, b)) diffs.push(`${path}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
}

// ---- 3) loader defaults == DEFAULT_CONFIG ----
const loader = M.buildLoader(M.KEY_REGISTRY);
const KEYS = M.KEY_REGISTRY.map((e) => e.key);
{
  const diffs = [];
  for (const k of KEYS) deepEqCell(M.DEFAULT_CONFIG[k], loader.defaults[k], k, diffs);
  check(`loader defaults equal DEFAULT_CONFIG on all ${KEYS.length} keys`, diffs.length === 0, diffs.slice(0, 5).join(' | '));
}

// ---- 4) 0 ULP regression over the preset library ----
function collectConfigs() {
  const files = readdirSync(ROOT).filter((n) => /presets.*\.json$/i.test(n)).sort();
  const configs = [];
  for (const f of files) {
    let data; try { data = JSON.parse(readFileSync(join(ROOT, f), 'utf8')); } catch { continue; }
    if (data && typeof data === 'object') {
      if (data.currentConfig && typeof data.currentConfig === 'object') configs.push({ file: f, where: 'currentConfig', cfg: data.currentConfig });
      if (Array.isArray(data.presets)) data.presets.forEach((p, i) => { if (p && typeof p === 'object' && p.config && typeof p.config === 'object') configs.push({ file: f, where: `presets[${i}]`, cfg: p.config }); });
    }
  }
  try {
    const d = JSON.parse(readFileSync(join(ROOT, 'public-library.json'), 'utf8'));
    if (d?.currentConfig) configs.push({ file: 'public-library.json', where: 'currentConfig', cfg: d.currentConfig });
  } catch { /* none */ }
  return configs;
}
{
  const configs = collectConfigs();
  let cells = 0; const allDiffs = [];
  for (const c of configs) {
    const oldMap = M.normalizeConfig(c.cfg);
    const newMap = loader.load(c.cfg);
    const diffs = [];
    for (const k of KEYS) { cells += 1; deepEqCell(oldMap[k], newMap[k], k, diffs); }
    for (const d of diffs.slice(0, 5)) allDiffs.push(`${c.file} ${c.where}: ${d}`);
    if (diffs.length > 5) allDiffs.push(`${c.file} ${c.where}: … +${diffs.length - 5} more`);
  }
  check(`0 ULP regression: ${configs.length} configs × ${KEYS.length} keys = ${cells} cells, 0 diffs`,
    allDiffs.length === 0, allDiffs.slice(0, 5).join(' | '));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
