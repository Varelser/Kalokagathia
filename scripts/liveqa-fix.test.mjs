// LIVEQA-FIX (2026-12-06, isolated unit) — pins for the six live-QA
// fixes P-1/P-3/P-4/P-5/P-6/P-7. Behavioural checks drive the real
// modules (lib/uiStrings.ts, lib/i18n.ts translate, lib/presetThumb.ts);
// the CSS geometry fixes (P-1/P-4/P-5) and the component wiring are
// pinned by source assertions, and their real-screen effect is proven
// by the unit's ANGLE-Metal probe runs (see LIVEQA_FIX_MANIFEST.md).
// Run: node scripts/liveqa-fix.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/* ---- bundle the real modules once (esbuild, same pattern as the
   fix-r2 tests) so the behavioural checks never rely on Node's
   type stripping ----------------------------------------------- */
const BUNDLE = join(ROOT, 'scripts', `.liveqa-fix-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.liveqa-fix-entry-${process.pid}.ts`);
writeFileSync(ENTRY, [
  `export { UI_STRINGS } from '../lib/uiStrings.ts';`,
  `export { translate, setUiLanguageNow, t } from '../lib/i18n.ts';`,
  `export { presetThumbUrl, isLocallyMintedPresetId } from '../lib/presetThumb.ts';`,
  '',
].join('\n'));
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const mod = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}
try { unlinkSync(ENTRY); } catch {}
const { UI_STRINGS, translate, setUiLanguageNow, presetThumbUrl, isLocallyMintedPresetId } = mod;

/* ---- P-6: dictionary entries ------------------------------------ */
const expectedStrings = {
  'preset.groups.namePlaceholder': { ja: '新しいプリセット名', en: 'New preset name' },
  'preset.groups.saveNew': { ja: '新規保存', en: 'Save New' },
  'preset.user.namePlaceholder': { ja: '自分のプリセット名', en: 'Your preset name' },
  'preset.user.saveNew': { ja: '新規保存', en: 'Save New' },
};
for (const [id, want] of Object.entries(expectedStrings)) {
  const got = UI_STRINGS[id];
  check(`P-6 dictionary entry ${id}`, !!got && got.ja === want.ja && got.en === want.en, JSON.stringify(got));
}

/* ---- P-6: translate() resolves both languages -------------------- */
check('P-6 translate ja placeholder', translate('ja', 'preset.groups.namePlaceholder') === '新しいプリセット名');
check('P-6 translate ja saveNew', translate('ja', 'preset.groups.saveNew') === '新規保存');
check('P-6 translate en placeholder', translate('en', 'preset.groups.namePlaceholder') === 'New preset name');
check('P-6 translate en saveNew', translate('en', 'preset.user.saveNew') === 'Save New');
check('P-6 reactive t() follows the language state', (() => { setUiLanguageNow('en'); const v = mod.t('preset.user.saveNew'); setUiLanguageNow('ja'); return v === 'Save New'; })());

/* ---- P-6: component wiring (no hardcodes left in the save rows) -- */
const globalPresetsSrc = read('components/controlPanelGlobalPresets.tsx');
check('P-6 GlobalPresets uses dictionary placeholder', globalPresetsSrc.includes("t('preset.groups.namePlaceholder')"));
check('P-6 GlobalPresets uses dictionary saveNew', globalPresetsSrc.includes("t('preset.groups.saveNew')"));
check('P-6 GlobalPresets has no "New preset name" literal', !globalPresetsSrc.includes('New preset name'));
check('P-6 GlobalPresets has no "Save New" literal', !globalPresetsSrc.includes('Save New'));
const userPresetsSrc = read('components/controlPanelUserPresets.tsx');
check('P-6 UserPresets uses dictionary placeholder', userPresetsSrc.includes("t('preset.user.namePlaceholder')"));
check('P-6 UserPresets uses dictionary saveNew', userPresetsSrc.includes("t('preset.user.saveNew')"));
check('P-6 UserPresets has no "Save New" literal', !userPresetsSrc.includes('Save New'));
check('P-6 UserPresets has no hardcoded placeholder literal', !userPresetsSrc.includes('placeholder="自分のプリセット名"'));

/* ---- P-7: thumbnail URL gate ------------------------------------- */
check('P-7 minted id (Date.now shape) has no thumb', presetThumbUrl('preset-1764945600000-x7k2p9qd') === null);
check('P-7 minted id (short random) has no thumb', presetThumbUrl('preset-1-a') === null);
check('P-7 starter slug keeps thumb', presetThumbUrl('starter-clean') === '/catalog/thumbs/starter-clean.jpg');
check('P-7 generated slug keeps thumb', presetThumbUrl('chua-att-double-scroll') === '/catalog/thumbs/chua-att-double-scroll.jpg');
check('P-7 pack slug keeps thumb', presetThumbUrl('product-pack-aurora') === '/catalog/thumbs/product-pack-aurora.jpg');
check('P-7 near-miss: no random suffix keeps thumb', presetThumbUrl('preset-123') === '/catalog/thumbs/preset-123.jpg');
check('P-7 near-miss: non-numeric middle keeps thumb', presetThumbUrl('preset-abc-def') === '/catalog/thumbs/preset-abc-def.jpg');
check('P-7 near-miss: uppercase suffix keeps thumb', presetThumbUrl('preset-123-ABC') === '/catalog/thumbs/preset-123-ABC.jpg');
{
  // The empirical claim behind the pattern: no generated-collection
  // id is locally-minted shaped. The index is regenerated by the
  // prebuild step from the machine's deploy tree, so its size is
  // environment-dependent (2,106 in the VM snapshot, 1,977 in the
  // mini build tree at unit time) — the invariant pinned here is
  // that every id in it is a slug outside the minted pattern.
  const collection = JSON.parse(read('public/generated-collection.json'));
  const ids = (collection.presets || []).map((row) => row[0]);
  check('P-7 generated collection loaded', ids.length > 0 && ids.every((id) => typeof id === 'string'), `count=${ids.length}`);
  check('P-7 no generated id matches the minted pattern', ids.every((id) => !isLocallyMintedPresetId(id)));
}
const shelfSrc = read('components/controlPanelPlayTabShelf.tsx');
check('P-7 shelf renderCard routes through presetThumbUrl', shelfSrc.includes('presetThumbUrl(preset.id)'));
check('P-7 shelf renderGeneratedCard routes through presetThumbUrl', shelfSrc.includes('presetThumbUrl(entry.id)'));
check('P-7 shelf has no direct /catalog/thumbs template left', !shelfSrc.includes('`/catalog/thumbs/${'));

/* ---- P-3: tour card anchor --------------------------------------- */
const tourSrc = read('components/FirstRunTutorial.tsx');
check('P-3 tour card anchors above the transport band', tourSrc.includes('bottom-[calc(68px+env(safe-area-inset-bottom,0px))]'));
check('P-3 tour card no longer uses bottom-3', !tourSrc.includes('fixed bottom-3 left-3'));

/* ---- P-1 / P-4 / P-5: small-screen CSS forms ---------------------- */
const css = read('styles.css');
check(
  'P-1 shelf anchor bottom follows the base formula at ≤640',
  css.includes('bottom: calc(var(--mg-root-pad) + var(--mg-bottom-h) + 8px + env(safe-area-inset-bottom, 0px));'),
);
check('P-5 rail hides while the shelf drawer is open at ≤640', /\.mg-root\.mg-shelf-open \.mg-rail \{ display: none; \}/.test(css));
{
  // STREAM-WIDGET-SHELF (2026-12-10) re-reading of the P-4 pin.
  // The pin's intent: the stream widget's on-canvas form is fixed
  // and can never sit on other UI (the original defect had the
  // pill covering the logotype at top:10/left:10; P-4 moved it to
  // a top-right dock). The widget no longer floats over the
  // canvas at all — it is a section inside the shelf's export
  // cluster — so the fixed form is now pinned by the ABSENCE of
  // any dock: no .mg-stream-widget rule may remain in styles.css,
  // the layout root must not mount the widget over the scene,
  // and the shelf must be what hosts the stream section.
  // STREAM-RELOCATE-TO-BAND (#310) re-reading: the hosting moved
  // once more — the shelf no longer hosts the stream section. The
  // recorder is owned by TransportStreamHost (mounted by the
  // layout root) and the transport band renders the stream row,
  // so the hosting pin below now names the band. The intent is
  // unchanged: no .mg-stream-widget dock rule may remain, and the
  // layout root must not mount the widget over the scene.
  const widgetRule = css.match(/\.mg-stream-widget \{[^}]*\}/g) || [];
  check('P-4 stream widget has no on-canvas dock rule left', widgetRule.length === 0, JSON.stringify(widgetRule));
  const layoutSrc = read('components/AppRootLayout.tsx');
  check('P-4 layout root no longer mounts the stream widget', !layoutSrc.includes('<CanvasStreamWidget'));
  const chromeSrc = read('components/controlPanelChrome.tsx');
  check('P-4 transport band hosts the stream row', chromeSrc.includes('<TransportStreamRow stream={stream} onCopyObsUrl={onCopyStream} />'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
