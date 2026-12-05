// Layer-1 test: text assets — the authored text-extrude
// bundle held as named assets in one versioned JSON
// document (the curve-asset discipline for text). The
// document resolves leniently (bad items dropped, never
// throwing), the asset holds the eight authored keys and
// never any font information, and save → serialize →
// parse → apply round-trips exactly.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'text-assets-'));
const out = join(dir, 'bundle.mjs');
writeFileSync(join(dir, 'entry.ts'), `
export {
  TEXT_ASSET_FORMAT_VERSION, TEXT_ASSET_MAX_ASSETS,
  parseTextAssets, serializeTextAssets, upsertTextAsset, removeTextAsset,
  textAssetFromConfig, textAssetConfigPatch,
} from '${ROOT}/lib/gpgpuTextAssets';
export { APP_STATE_DEFAULT_GPGPU } from '${ROOT}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(dir, 'entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};

const sample = (name, extra = {}) => ({
  name,
  text: 'Monosphere',
  depth: 0.4,
  flatness: 0.001,
  writingMode: 'vertical',
  letterSpacing: 0.02,
  linePitch: 1.4,
  align: 'center',
  typesettingRules: true,
  ...extra,
});

// ── Defaults and lenient resolution ────────────────────
{
  ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuTextAssets === ''
    && M.parseTextAssets('').assets.length === 0
    && M.parseTextAssets(M.APP_STATE_DEFAULT_GPGPU.gpgpuTextAssets).assets.length === 0,
  'the default key is the empty document (zero assets, legacy behaviour)');
  ok(M.parseTextAssets('{broken json').assets.length === 0
    && M.parseTextAssets('42').assets.length === 0
    && M.parseTextAssets('{"v":1}').assets.length === 0,
  'a broken or foreign document resolves to zero assets without throwing');
  const mixed = M.parseTextAssets(JSON.stringify({
    v: 1,
    assets: [
      sample('good'),
      { text: 'no name' },
      { name: 42, text: 'numeric name' },
      { name: 'no text' },
      sample('good', { text: 'duplicate name' }),
      'not an object',
    ],
  }));
  ok(mixed.assets.length === 1 && mixed.assets[0].name === 'good' && mixed.assets[0].text === 'Monosphere',
    'bad items are dropped and duplicate names resolve first-wins');
  const bare = M.parseTextAssets(JSON.stringify([sample('bare')]));
  ok(bare.assets.length === 1 && bare.assets[0].name === 'bare' && bare.v === M.TEXT_ASSET_FORMAT_VERSION,
    'a bare array is accepted as the asset list of a versioned document');
}

// ── Clamps and caps ────────────────────────────────────
{
  const doc = M.parseTextAssets(JSON.stringify({
    v: 1,
    assets: [sample('clamped', {
      depth: -3, flatness: 5, letterSpacing: 9, linePitch: 99, align: 'middle', writingMode: 'sideways',
    })],
  }));
  const a = doc.assets[0];
  ok(a.depth === 0.4 && a.flatness === 1 && a.letterSpacing === 0.5 && a.linePitch === 4
    && a.align === 'start' && a.writingMode === 'horizontal',
  'out-of-range values resolve to the authored defaults and clamps');
  const long = M.parseTextAssets(JSON.stringify({
    v: 1,
    assets: [sample('n'.repeat(100), { text: 'x'.repeat(3000) })],
  }));
  ok(long.assets[0].name.length === 64 && long.assets[0].text.length === 2000,
    'names and strings are truncated to their caps');
  let big = { v: 1, assets: [] };
  for (let i = 0; i < M.TEXT_ASSET_MAX_ASSETS + 5; i++) big = M.upsertTextAsset(big, sample(`a${i}`));
  ok(big.assets.length === M.TEXT_ASSET_MAX_ASSETS,
    'the document caps at the asset limit');
}

// ── Round trip and apply ───────────────────────────────
{
  const config = {
    gpgpuTextExtrudeText: '組版テスト\n第二行',
    gpgpuTextExtrudeDepth: 0.75,
    gpgpuTextExtrudeFlatness: 0.01,
    gpgpuTextWritingMode: 'vertical',
    gpgpuTextLetterSpacing: 0.1,
    gpgpuTextLinePitch: 1.6,
    gpgpuTextAlign: 'end',
    gpgpuTextTypesettingRules: true,
  };
  const def = M.textAssetFromConfig(config, '往復');
  const patch = M.textAssetConfigPatch(M.parseTextAssets(M.serializeTextAssets({ assets: [def] })).assets[0]);
  ok(Object.keys(patch).length === 8
    && Object.keys(config).every((k) => patch[k] === config[k]),
  'save → serialize → parse → apply reproduces the eight authored keys exactly');
  ok(!('font' in def) && !Object.keys(def).some((k) => /font/i.test(k))
    && !Object.keys(patch).some((k) => /font/i.test(k)),
  'an asset never carries font information (no bytes, no name)');
  ok(M.serializeTextAssets({ assets: [] }) === '',
  'an empty document serialises back to the empty key');
}

// ── Upsert / remove semantics ──────────────────────────
{
  let doc = { v: 1, assets: [] };
  doc = M.upsertTextAsset(doc, sample('one'));
  doc = M.upsertTextAsset(doc, sample('two'));
  const replaced = M.upsertTextAsset(doc, sample('one', { text: 'replaced' }));
  ok(replaced.assets.length === 2 && replaced.assets[0].text === 'replaced' && replaced.assets[1].name === 'two',
    'upsert replaces a same-named asset in place and appends new names');
  let full = { v: 1, assets: [] };
  for (let i = 0; i < M.TEXT_ASSET_MAX_ASSETS; i++) full = M.upsertTextAsset(full, sample(`f${i}`));
  const overflow = M.upsertTextAsset(full, sample('overflow'));
  ok(overflow.assets.length === M.TEXT_ASSET_MAX_ASSETS
    && !overflow.assets.some((a) => a.name === 'overflow')
    && M.upsertTextAsset(full, sample('f0', { text: 'still works' })).assets[0].text === 'still works',
  'a new name at the cap is a no-op while replacing still works');
  const removed = M.removeTextAsset(doc, 'one');
  const noop = M.removeTextAsset(doc, 'missing');
  ok(removed.assets.length === 1 && removed.assets[0].name === 'two'
    && noop.assets.length === 2,
  'remove drops the named asset and ignores a missing name');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
