// ETC-SEARCH reachability: the JSON entity keys that authoring
// surfaces edit through dedicated editors / windows must be
// reachable from the AI control catalog and the parameter
// descriptions — the two reachability surfaces the product has
// for non-numeric keys (PARAMETER_CATALOG is numeric-only by
// design: every entry carries a slider range, and no string key
// has ever been registered there).
//
// Covered keys:
//   - the two keys ETC-SEARCH was chartered for
//     (gpgpuPyroSources / gpgpuEmitters);
//   - the wave-1 entity keys that carried the same gap as a
//     hand-off note (gpgpuAttrDefinitions / gpgpuCurveAssets /
//     gpgpuPipelineGroupAssets / gpgpuNodeColorGraph) plus the
//     enable toggle of the node colour graph;
//   - the same-discipline JSON entity keys confirmed to share
//     the gap (gpgpuNamedLists / gpgpuAttrMappings).
// Run: node scripts/etc-search-reachability.test.mjs
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'etc-search-reachability-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { KEY_REGISTRY } from './lib/keyRegistry/index.ts';
      export { AI_PARAM_SPECS, AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const STRING_KEYS = [
  'gpgpuPyroSources',
  'gpgpuEmitters',
  'gpgpuAttrDefinitions',
  'gpgpuAttrMappings',
  'gpgpuNamedLists',
  'gpgpuCurveAssets',
  'gpgpuPipelineGroupAssets',
  'gpgpuNodeColorGraph',
];
const BOOL_KEYS = ['gpgpuNodeColorEnabled'];
const ALL_KEYS = [...STRING_KEYS, ...BOOL_KEYS];

const registryKeys = new Set(M.KEY_REGISTRY.map((e) => e.key));
for (const key of ALL_KEYS) {
  check(`registry contains ${key}`, registryKeys.has(key));
  const spec = M.AI_SPEC_BY_KEY.get(key);
  check(`AI catalog reaches ${key}`, !!spec && typeof spec.gloss === 'string' && spec.gloss.length > 0,
    spec ? 'empty gloss' : 'no spec');
  const desc = M.getParameterDescription(key);
  check(`description reaches ${key}`, typeof desc === 'string' && desc.length > 0,
    desc === undefined ? 'no description' : 'empty description');
}
for (const key of BOOL_KEYS) {
  const spec = M.AI_SPEC_BY_KEY.get(key);
  check(`${key} is catalogued as boolean`, !!spec && spec.kind === 'boolean',
    spec ? `kind is ${spec.kind}` : 'no spec');
}
// Pre-existing duplicates elsewhere in the catalog (enum keys
// carried in both NUMS and ENUMS) are out of scope here; only
// the covered keys must be unique.
const specCount = new Map();
for (const s of M.AI_PARAM_SPECS) specCount.set(s.key, (specCount.get(s.key) ?? 0) + 1);
for (const key of ALL_KEYS) {
  check(`${key} appears exactly once in the AI catalog`, specCount.get(key) === 1,
    `count is ${specCount.get(key) ?? 0}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
