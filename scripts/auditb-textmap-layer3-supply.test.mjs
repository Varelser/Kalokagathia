// 全体精査B 修正単位 (AUDITB-TEXTMAP-L3) dedicated test: the
// text-raster supply's layer-3 variant (text-raster:layer3) —
// sentinel parsing, per-layer settings resolution (the six
// layer3TextMap* keys become effective), the layer-2 regression
// shape, and source pins for the panel / composite wiring.
// Run from the project root: node scripts/auditb-textmap-layer3-supply.test.mjs
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');

let failures = 0;
let checks = 0;
function ok(cond, label) {
  checks += 1;
  if (!cond) { failures += 1; console.log('FAIL', label); }
}
function eq(a, b, label) {
  ok(a === b, `${label} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}

const entry = join(process.cwd(), 'scripts/.auditb-textmap-l3-entry.ts');
writeFileSync(entry, `
export {
  TEXT_RASTER_SOURCE,
  TEXT_RASTER_LAYER3_SOURCE,
  parseTextRasterLayer,
  parseAfMapSource,
  isAfMapSource,
  afMapSource,
  textRasterSettingsFromConfig,
  textRasterCacheKey,
  resolveAfMapSourceTexture,
} from ${JSON.stringify(join(process.cwd(), 'lib/mapSourceSupply.ts'))};
`);
const bundlePath = join(process.cwd(), 'scripts/.auditb-textmap-l3-bundle.mjs');
await esbuild.build({
  entryPoints: [entry],
  bundle: true, platform: 'node', format: 'esm', outfile: bundlePath, logLevel: 'silent',
});
const S = await import(bundlePath);

// --- sentinel strings and parsing ---
eq(S.TEXT_RASTER_SOURCE, 'text-raster', 'sentinel layer2');
eq(S.TEXT_RASTER_LAYER3_SOURCE, 'text-raster:layer3', 'sentinel layer3');
eq(S.parseAfMapSource('text-raster'), 'text', 'parse layer2');
eq(S.parseAfMapSource('text-raster:layer3'), 'text', 'parse layer3 variant');
eq(S.parseTextRasterLayer('text-raster'), 2, 'layer of bare sentinel');
eq(S.parseTextRasterLayer('text-raster:layer3'), 3, 'layer of suffix variant');
eq(S.parseTextRasterLayer('anything-else'), 2, 'non-variant strings default to layer 2');
ok(S.isAfMapSource('text-raster:layer3'), 'isAf layer3 variant');
eq(S.afMapSource('text'), 'text-raster', 'afMapSource(text) stays the bare sentinel');
eq(S.parseAfMapSource('text-raster:layer2'), null, 'no layer2 suffix variant exists');

// --- regression: existing kinds unchanged ---
eq(S.parseAfMapSource('path-raster'), 'path', 'parse path');
eq(S.parseAfMapSource('path-raster:fill-evenodd'), 'path', 'parse path fill evenodd');
eq(S.parseAfMapSource('edge-output'), 'edge', 'parse edge');
eq(S.parseAfMapSource('noise-field'), 'noise', 'parse noise');
eq(S.parseAfMapSource('flow-field'), 'flow', 'parse flow');
eq(S.parseAfMapSource('reaction-field'), 'reaction', 'parse reaction');
eq(S.parseAfMapSource('reaction-field:layer3'), 'reaction', 'parse reaction layer3');
eq(S.parseAfMapSource('something-else'), null, 'parse unknown');

// --- per-layer settings: the six layer3 keys become effective ---
const cfg = {
  layer2TextMapText: 'LAYER2',
  layer2TextMapFontFamily: 'Serif',
  layer2TextMapWeight: 400,
  layer2TextMapSize: 0.5,
  layer2TextMapPadding: 0.2,
  layer2TextMapInvert: true,
  layer2TextMapVertical: true,
  layer2TextMapColumnLength: 9,
  layer2TextMapColumnGap: 0.9,
  layer2TextMapLetterSpacing: 0.3,
  layer2TextMapKinsoku: true,
  layer2TextMapYakumono: true,
  layer2TextMapTateChuYoko: true,
  layer2TextMapRuby: true,
  layer2TextMapPageEnabled: true,
  layer2TextMapColumnBalance: true,
  layer2TextMapPageIndex: 2,
  layer3TextMapText: 'COLONY',
  layer3TextMapFontFamily: 'Mono',
  layer3TextMapWeight: 900,
  layer3TextMapSize: 1.1,
  layer3TextMapPadding: 0.05,
  layer3TextMapInvert: false,
};

const s2 = S.textRasterSettingsFromConfig(cfg);
eq(s2.text, 'LAYER2', 'default layer is 2 (text)');
eq(s2.fontFamily, 'Serif', 'default layer is 2 (fontFamily)');
eq(s2.fontWeight, 400, 'default layer is 2 (fontWeight)');
eq(s2.size, 0.5, 'default layer is 2 (size)');
eq(s2.padding, 0.2, 'default layer is 2 (padding)');
eq(s2.invert, true, 'default layer is 2 (invert)');
eq(s2.vertical, true, 'layer 2 keeps its vertical setting');
eq(s2.columnLength, 9, 'layer 2 keeps columnLength');
eq(s2.columnGap, 0.9, 'layer 2 keeps columnGap');
eq(s2.letterSpacing, 0.3, 'layer 2 keeps letterSpacing');
eq(s2.kinsoku, true, 'layer 2 keeps kinsoku');
eq(s2.yakumono, true, 'layer 2 keeps yakumono');
eq(s2.tatechuyoko, true, 'layer 2 keeps tatechuyoko');
eq(s2.ruby, true, 'layer 2 keeps ruby');
eq(s2.pageEnabled, true, 'layer 2 keeps pageEnabled');
eq(s2.columnBalance, true, 'layer 2 keeps columnBalance');
eq(s2.pageIndex, 2, 'layer 2 keeps pageIndex');
const s2explicit = S.textRasterSettingsFromConfig(cfg, 2);
eq(JSON.stringify(s2explicit), JSON.stringify(s2), 'explicit layer 2 equals the default call');

const s3 = S.textRasterSettingsFromConfig(cfg, 3);
eq(s3.text, 'COLONY', 'layer 3 reads layer3TextMapText');
eq(s3.fontFamily, 'Mono', 'layer 3 reads layer3TextMapFontFamily');
eq(s3.fontWeight, 900, 'layer 3 reads layer3TextMapWeight');
eq(s3.size, 1.1, 'layer 3 reads layer3TextMapSize');
eq(s3.padding, 0.05, 'layer 3 reads layer3TextMapPadding');
eq(s3.invert, false, 'layer 3 reads layer3TextMapInvert');
eq(s3.vertical, false, 'layer 3 has no vertical key: horizontal layout');
eq(s3.columnLength, 0, 'layer 3 columnLength neutral');
eq(s3.columnGap, 0.4, 'layer 3 columnGap is the factory default');
eq(s3.letterSpacing, 0, 'layer 3 letterSpacing neutral');
eq(s3.kinsoku, false, 'layer 3 kinsoku off');
eq(s3.yakumono, false, 'layer 3 yakumono off');
eq(s3.tatechuyoko, false, 'layer 3 tatechuyoko off');
eq(s3.ruby, false, 'layer 3 ruby off');
eq(s3.pageEnabled, false, 'layer 3 pageEnabled off');
eq(s3.columnBalance, false, 'layer 3 columnBalance off');
eq(s3.pageIndex, 0, 'layer 3 pageIndex 0');
ok(S.textRasterCacheKey(s2) !== S.textRasterCacheKey(s3), 'cache keys differ when the layers differ');

// --- resolution routing (node has no DOM: the text supply
// reports NOT_READY, but the variant must route INTO the text
// supply — a non-null state — instead of delegating onward) ---
const r2 = S.resolveAfMapSourceTexture('text-raster', cfg);
ok(r2 && r2.ready === false, 'layer2 text supply resolves (NOT_READY without DOM)');
const r3 = S.resolveAfMapSourceTexture('text-raster:layer3', cfg);
ok(r3 && r3.ready === false, 'layer3 variant resolves into the text supply (NOT_READY without DOM)');
eq(S.resolveAfMapSourceTexture('some-image.png', cfg), null, 'non-AF source delegates onward (null)');

// --- source pins ---
const supply = readFileSync(join(process.cwd(), 'lib/mapSourceSupply.ts'), 'utf8');
ok(supply.includes("export const TEXT_RASTER_LAYER3_SOURCE = 'text-raster:layer3';"), 'pin: layer-3 sentinel defined');
ok(supply.includes('text: config.layer3TextMapText,'), 'pin: settings read the layer-3 text key');
ok(supply.includes('getTextRasterTexture(config, parseTextRasterLayer(source))'), 'pin: resolution passes the parsed layer through');

const postFxHost = readFileSync(join(process.cwd(), 'components/AppScenePostFx.tsx'), 'utf8');
ok(postFxHost.includes('config.postCompositeSource === TEXT_RASTER_LAYER3_SOURCE'), 'pin: composite host resolves the layer-3 text variant from the stored string');
ok(postFxHost.includes("afKind === 'reaction' ? config.postCompositeSource : afMapSource(afKind)"), 'pin: every other composite value resolves exactly as before (E02 pin preserved)');

const postFxPanel = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayPostFx.tsx'), 'utf8');
ok(postFxPanel.includes("{ label: 'Text Raster', val: 'text-raster' as const }"), 'pin: composite selector still offers layer 2');
ok(postFxPanel.includes("{ label: 'Text Raster (Layer 3)', val: 'text-raster:layer3' as const }"), 'pin: composite selector offers layer 3');

const mapBlocks = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayGpgpuForcesMapBlocks.tsx'), 'utf8');
ok(mapBlocks.includes('TEXT_RASTER_LAYER3_SOURCE'), 'pin: map blocks wire the layer-3 text variant');
// UI prototype stage 4 / item 4: the layer name is unified to "Layer N"
// (the stage-3 F vocabulary); the old katakana spelling of 「Layer 3」 must be gone.
ok(mapBlocks.includes('文字ラスタ（Layer 3）'), 'pin: layer-3 text button label present');
ok(!/レイヤー ?[0-9]/.test(mapBlocks), 'pin: no legacy レイヤーN label left in map blocks');
ok(mapBlocks.includes('const applyAfTextLayer3 = () => {'), 'pin: mask block captures the layer-3 grid at assignment');
ok(mapBlocks.includes('config.layer3TextMapText,'), 'pin: mask capture reads the layer-3 text key');
ok(mapBlocks.includes('onPickTextLayer3={applyAfTextLayer3}'), 'pin: mask picker passes the layer-3 text handler');
ok(mapBlocks.includes('onPickTextLayer3={() => onSource(TEXT_RASTER_LAYER3_SOURCE)}'), 'pin: map source picker passes the layer-3 text handler');

console.log(`auditb-textmap-layer3-supply: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
