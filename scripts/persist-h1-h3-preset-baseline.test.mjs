// R3-PERSIST H1 + H3 dedicated test.
// H1: preset compaction must not depend on the LIVE DEFAULT_CONFIG. A stored
//     preset keeps the value it was saved with even when a default changes.
//     The "default changed" situation is simulated by overriding the frozen
//     baseline JSON at bundle time so that it differs from the live default.
// H3: the read cap / write cap / mirror cap are one shared constant; the
//     IndexedDB read path has no cap; the localStorage write path refuses
//     payloads over the cap before touching storage.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const LIB = process.env.PERSIST_TEST_LIB ?? join(CWD, 'lib'); // override only for the pre-fix comparison run
const tag = process.env.PERSIST_TEST_TAG ?? 'post';

const entry = join(tmpdir(), `persist-h1-entry-${tag}.ts`);
fs.writeFileSync(entry, `
export * from ${JSON.stringify(join(LIB, 'presetLibraryPersist.ts'))};
export { parsePersistedPresetRecords } from ${JSON.stringify(join(LIB, 'appStateLibrary.ts'))};
export { parseUserPresetRecords } from ${JSON.stringify(join(CWD, 'lib/userPresetStore.ts'))};
export { mergePulledPresets } from ${JSON.stringify(join(LIB, 'presetSync.ts'))};
export { DEFAULT_CONFIG } from ${JSON.stringify(join(CWD, 'lib/appStateConfig.ts'))};
export { LS_MIRROR_MAX_CHARS } from ${JSON.stringify(join(CWD, 'lib/storageDb.ts'))};
`);

// Simulated "old default" for one numeric key: baseline = live default + 0.5.
let overriddenKey = null;
const baselineOverride = {
  name: 'baseline-override',
  setup(build) {
    build.onLoad({ filter: /presetCompactBaseline\.json$/ }, (args) => {
      const json = JSON.parse(fs.readFileSync(args.path, 'utf8'));
      const key = Object.keys(json).find((k) => typeof json[k] === 'number' && Number.isFinite(json[k]));
      overriddenKey = key;
      json[key] = json[key] + 0.5;
      return { contents: JSON.stringify(json), loader: 'json' };
    });
  },
};
const out = join(tmpdir(), `persist-h1-bundle-${tag}.mjs`);
await esbuild.build({
  entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  plugins: [baselineOverride],
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name, extra ?? ''); } };

const live = M.DEFAULT_CONFIG;
const key = overriddenKey ?? Object.keys(live).find((k) => typeof live[k] === 'number');
const oldDefault = live[key] + 0.5; // what the baseline (== the default at save time) says
const newDefault = live[key];       // what the live default is "now"
const rec = (config) => ({ id: 'p1', name: 'P1', config, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });

// --- H1 ---
// (a) a payload saved while the default was `oldDefault`: the key equalled the
//     default, so it is absent from storage. Loading under a changed live
//     default must still give the value it had when saved.
const stored = JSON.stringify([rec({})]); // compacted: every key equalled the default at save time
const loaded = M.parsePersistedPresetRecords(stored);
ok('H1a: key omitted from storage restores the SAVE-TIME default, not the live default',
  loaded?.[0]?.config?.[key] === oldDefault, `got ${loaded?.[0]?.config?.[key]} want ${oldDefault} (live ${newDefault})`);

// (b) same through the user-preset reader and the sync pull merge.
const viaUser = M.parseUserPresetRecords(stored);
ok('H1b: user-preset reader restores the save-time default', viaUser?.[0]?.config?.[key] === oldDefault);
if (typeof M.mergePulledPresets === 'function') {
  let merged;
  try {
    merged = M.mergePulledPresets([], [{ record: JSON.parse(stored)[0], updatedAt: '2026-02-01T00:00:00.000Z' }], [], null);
  } catch { merged = null; }
  const m0 = merged?.merged?.[0];
  ok('H1c: sync pull merge restores the save-time default', m0?.config?.[key] === oldDefault, JSON.stringify(Object.keys(merged ?? {})));
}

// (d) round trip: a config whose key equals the save-time default is omitted on save
//     and an explicit different value is kept.
const cfgDefault = { ...live, [key]: oldDefault };
const cfgChanged = { ...live, [key]: oldDefault + 7 };
ok('H1d: value equal to the save-time default is omitted',
  !(key in M.compactPresetConfig(cfgDefault)));
const compChanged = M.compactPresetConfig(cfgChanged);
ok('H1d: value differing from the save-time default is kept', compChanged[key] === oldDefault + 7);
const rt = M.parsePersistedPresetRecords(JSON.stringify([rec(cfgChanged)].map(M.compactPresetRecord)));
ok('H1d: explicit value survives the round trip', rt?.[0]?.config?.[key] === oldDefault + 7);
const rt2 = M.parsePersistedPresetRecords(JSON.stringify([rec(cfgDefault)].map(M.compactPresetRecord)));
ok('H1d: save-time-default value survives the round trip', rt2?.[0]?.config?.[key] === oldDefault);

// (e) unknown/garbage configs keep the old handling
ok('H1e: non-object config does not throw', Array.isArray(M.parsePersistedPresetRecords(JSON.stringify([{ id: 'x', name: 'x', config: 5 }]))));

// --- H3 ---
ok('H3a: write cap equals the shared mirror cap', M.MAX_PRESET_PAYLOAD_CHARS === M.LS_MIRROR_MAX_CHARS && M.LS_MIRROR_MAX_CHARS === 4_000_000);
const big = JSON.stringify([{ id: 'big', name: 'x'.repeat(M.LS_MIRROR_MAX_CHARS + 10), config: {} }]);
ok('H3b: IndexedDB read path has no length cap', M.parsePersistedPresetRecords(big)?.[0]?.id === 'big');
let writes = 0;
const lsLike = { getItem: () => null, setItem: () => { writes++; } };
const bigRecord = rec({}); bigRecord.name = 'x'.repeat(M.LS_MIRROR_MAX_CHARS + 10);
const res = M.persistPresetRecordsVerified(lsLike, 'k', [bigRecord]);
ok('H3c: localStorage write refuses an oversized payload before writing', res.ok === false && res.reason === 'too-large' && writes === 0);
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');
for (const rel of ['lib/appStateLibrary.ts', 'lib/userPresetStore.ts', 'lib/projectStateStorage.ts', 'lib/presetLibraryPersist.ts']) {
  const src = read(rel);
  ok(`H3d: ${rel} has no private 4_000_000 literal`, !/4_000_000/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
  ok(`H3d: ${rel} uses LS_MIRROR_MAX_CHARS`, src.includes('LS_MIRROR_MAX_CHARS'));
}
for (const rel of ['lib/appStateLibrary.ts', 'lib/projectStateStorage.ts', 'lib/presetSync.ts']) {
  ok(`H1f: ${rel} expands stored configs through the baseline`, read(rel).includes('expandPresetConfig('));
}

console.log(`persist-h1-h3-preset-baseline: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
