// E02 dedicated test: the reaction-field supply sentinel
// (parse / registration / resolution) + source pins for the
// runtime registration and the panel / composite wiring.
// Run from the project root: node scripts/e02-reaction-field-supply.test.mjs
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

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

const TMPD = mkdtempSync(join(tmpdir(), 'e02-reaction-field-supply-'));
process.on('exit', () => { try { rmSync(TMPD, { recursive: true, force: true }); } catch {} });
const entry = join(TMPD, 'entry.ts');
writeFileSync(entry, `
export {
  REACTION_FIELD_SOURCE,
  REACTION_FIELD_LAYER3_SOURCE,
  parseReactionFieldLayer,
  parseAfMapSource,
  isAfMapSource,
  afMapSource,
  registerReactionFieldTexture,
  getReactionFieldTextureState,
  resolveAfMapSourceTexture,
} from ${JSON.stringify(join(process.cwd(), 'lib/mapSourceSupply.ts'))};
`);
const bundlePath = join(TMPD, 'bundle.mjs');
await esbuild.build({
  entryPoints: [entry],
  bundle: true, platform: 'node', format: 'esm', outfile: bundlePath, logLevel: 'silent',
});
const S = await import(bundlePath);
// Temp cleanup (E02-3, re-applied on the BUNDLE-FIX form):
// the entry shim and bundle are build intermediates; delete
// them as soon as the import is done (the exit handler above
// removes the whole temp folder as well).
rmSync(entry, { force: true });
rmSync(bundlePath, { force: true });
const cfg = {};

// --- sentinel strings and parsing ---
eq(S.REACTION_FIELD_SOURCE, 'reaction-field', 'sentinel layer2');
eq(S.REACTION_FIELD_LAYER3_SOURCE, 'reaction-field:layer3', 'sentinel layer3');
eq(S.parseAfMapSource('reaction-field'), 'reaction', 'parse layer2');
eq(S.parseAfMapSource('reaction-field:layer3'), 'reaction', 'parse layer3');
eq(S.parseReactionFieldLayer('reaction-field'), 2, 'layer of bare sentinel');
eq(S.parseReactionFieldLayer('reaction-field:layer3'), 3, 'layer of suffix variant');
ok(S.isAfMapSource('reaction-field'), 'isAf layer2');
ok(S.isAfMapSource('reaction-field:layer3'), 'isAf layer3');
eq(S.afMapSource('reaction'), 'reaction-field', 'afMapSource(reaction) is the bare sentinel');

// --- regression: existing kinds unchanged ---
eq(S.parseAfMapSource('text-raster'), 'text', 'parse text');
eq(S.parseAfMapSource('path-raster'), 'path', 'parse path');
eq(S.parseAfMapSource('path-raster:fill-evenodd'), 'path', 'parse path fill evenodd');
eq(S.parseAfMapSource('path-raster:fill-nonzero'), 'path', 'parse path fill nonzero');
eq(S.parseAfMapSource('edge-output'), 'edge', 'parse edge');
eq(S.parseAfMapSource('noise-field'), 'noise', 'parse noise');
eq(S.parseAfMapSource('flow-field'), 'flow', 'parse flow');
eq(S.parseAfMapSource('something-else'), null, 'parse unknown');
eq(S.parseAfMapSource('reaction-field:layer2'), null, 'no layer2 suffix variant exists');
eq(S.afMapSource('text'), 'text-raster', 'afMapSource text');
eq(S.afMapSource('path'), 'path-raster', 'afMapSource path');
eq(S.afMapSource('edge'), 'edge-output', 'afMapSource edge');
eq(S.afMapSource('noise'), 'noise-field', 'afMapSource noise');
eq(S.afMapSource('flow'), 'flow-field', 'afMapSource flow');

// --- registration and resolution ---
const before2 = S.resolveAfMapSourceTexture('reaction-field', cfg);
ok(before2 && before2.ready === false, 'layer2 NOT_READY before registration');
const before3 = S.resolveAfMapSourceTexture('reaction-field:layer3', cfg);
ok(before3 && before3.ready === false, 'layer3 NOT_READY before registration');

const fake2 = { id: 'field-layer2' };
const fake3 = { id: 'field-layer3' };
S.registerReactionFieldTexture(2, fake2);
const st2 = S.resolveAfMapSourceTexture('reaction-field', cfg);
ok(st2 && st2.ready === true && st2.texture === fake2, 'layer2 resolves to the registered texture');
const st3still = S.resolveAfMapSourceTexture('reaction-field:layer3', cfg);
ok(st3still && st3still.ready === false, 'layer3 still NOT_READY (layers are independent)');

S.registerReactionFieldTexture(3, fake3);
const st3 = S.resolveAfMapSourceTexture('reaction-field:layer3', cfg);
ok(st3 && st3.ready === true && st3.texture === fake3, 'layer3 resolves to its own texture');
const st2again = S.getReactionFieldTextureState(2);
ok(st2again.ready === true && st2again.texture === fake2, 'direct state read for layer 2');

S.registerReactionFieldTexture(1, { id: 'bogus' });
ok(S.getReactionFieldTextureState(1).ready === false, 'layers other than 2/3 are ignored');

S.registerReactionFieldTexture(2, null);
ok(S.resolveAfMapSourceTexture('reaction-field', cfg).ready === false, 'unregister returns layer2 to NOT_READY');
ok(S.resolveAfMapSourceTexture('reaction-field:layer3', cfg).ready === true, 'layer3 unaffected by layer2 unregister');
S.registerReactionFieldTexture(3, null);

// delegation contract: a non-AF source resolves to null
eq(S.resolveAfMapSourceTexture('some-image.png', cfg), null, 'non-AF source delegates onward (null)');

// --- source pins ---
const runtime = readFileSync(join(process.cwd(), 'components/sceneReactionDiffusionSystemRuntime.ts'), 'utf8');
ok(runtime.includes('registerReactionFieldTexture(layerIndex, targetsRef.current.current.texture)'), 'pin: runtime registers the current field every frame');
ok(runtime.includes('registerReactionFieldTexture(layerIndex, null)'), 'pin: runtime clears the supply on unmount');
ok(runtime.includes("from '../lib/mapSourceSupply'"), 'pin: runtime imports the supply registry');

const postFxPanel = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayPostFx.tsx'), 'utf8');
ok(postFxPanel.includes("{ label: 'Reaction Field', val: 'reaction-field' as const }"), 'pin: composite selector offers layer 2');
ok(postFxPanel.includes("{ label: 'Reaction Field (Layer 3)', val: 'reaction-field:layer3' as const }"), 'pin: composite selector offers layer 3');

const postFxHost = readFileSync(join(process.cwd(), 'components/AppScenePostFx.tsx'), 'utf8');
ok(postFxHost.includes("afKind === 'reaction' ? config.postCompositeSource : afMapSource(afKind)"), 'pin: composite host resolves the stored string for the reaction kind (layer suffix preserved)');

const mapBlocks = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayGpgpuForcesMapBlocks.tsx'), 'utf8');
ok(mapBlocks.includes("'text', 'path', 'edge', 'noise', 'reaction'"), 'pin: picker kinds include reaction');
ok(mapBlocks.includes('REACTION_FIELD_LAYER3_SOURCE'), 'pin: map blocks wire the layer-3 variant');
// F1-U1-GLOBAL follow-up (2026-12-07): the label moved into
// the deep dictionary; the pin follows the reference (the
// exact string must still exist verbatim, in its new home).
const uiStrings = readFileSync(join(process.cwd(), 'lib/uiStrings.ts'), 'utf8');
ok(mapBlocks.includes("t('global.gpgpuForcesMapBlocks.reactionFieldLayer3')")
  && uiStrings.includes("'global.gpgpuForcesMapBlocks.reactionFieldLayer3': { ja: '反応拡散場（Layer 3）'"),
  'pin: layer-3 button label present');
// UI prototype stage 4 / item 4: the "Layer N" unification is complete
// in the dictionary; the old 「レイヤーN」 form must not come back.
ok(!/レイヤー ?[0-9]/.test(uiStrings), 'pin: no legacy レイヤーN label left in uiStrings');

console.log(`e02-reaction-field-supply: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
