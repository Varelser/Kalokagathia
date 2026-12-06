// Dedicated tests for MATERIAL-LAYER-STACK (unit C3):
// the layer document, the bottom-up composition, anchors,
// and the layered resolution point.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass += 1; console.log(`PASS ${name}`); }
  else { fail += 1; console.log(`FAIL ${name}`); }
}
const near = (a, b) => Math.abs(a - b) < 1e-6;

async function loadFile(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const ML = await loadFile('lib/gpgpuMaterialLayers.ts');
const PBR = await loadFile('lib/gpgpuPbrMaterial.ts');

const BASE = PBR.resolvePbrMaterial({});

// --- document discipline ---
check('empty is no layers', ML.parseMaterialLayers('').length === 0 && ML.serializeMaterialLayers([]) === '');
const doc = JSON.stringify({
  layers: [
    { name: 'base-coat', style: 'chrome', opacity: 1 },
    { name: 'base-coat', style: 'glass', opacity: 1 },
    { name: 'worn', metallic: 0.2, opacity: 0.5, mask: { kind: 'height', threshold: 0.7 }, exposed: true },
    { name: 'bad', style: 'nope', baseColor: 'red' },
  ],
});
const layers = ML.parseMaterialLayers(doc);
check('duplicate names drop, first wins', layers.length === 3 && layers[0].style === 'chrome');
check('unknown style and bad colour drop, the layer stays', layers[2].style === undefined && layers[2].baseColor === undefined);
check('serialize round-trips', ML.serializeMaterialLayers(layers) === JSON.stringify({ layers }));

// --- composition ---
const composed = ML.composeMaterialLayers(BASE, layers);
check('style layer applies the shared table at full opacity', near(composed.params.roughness, 0.16) && near(composed.params.envIntensity, 1));
check('partial layer blends by opacity', near(composed.params.metallic, 0.92 + (0.2 - 0.92) * 0.5));
check('unspecified fields inherit from below', near(composed.params.clearcoat, BASE.clearcoat) && near(composed.params.subsurface, BASE.subsurface));
check('mask descriptors are carried', composed.masks.length === 1 && composed.masks[0].mask.kind === 'height' && near(composed.masks[0].mask.threshold, 0.7));
check('exposure lists the specified fields', composed.exposed.length === 1 && composed.exposed[0].layer === 'worn' && composed.exposed[0].fields.join(',') === 'metallic');
check('composition does not mutate the base', near(BASE.metallic, 0));

const coloured = ML.composeMaterialLayers(BASE, [{ name: 'tint', baseColor: '#ffffff', opacity: 0.5 }]);
check('base colour blends in linear space', coloured.params.baseColor.every((v, i) => near(v, BASE.baseColor[i] + (1 - BASE.baseColor[i]) * 0.5)));

// --- anchors ---
const anchored = ML.composeMaterialLayers(BASE, [
  { name: 'a', metallic: 0.8, opacity: 1 },
  { name: 'b', metallic: 0.4, opacity: 1 },
  { name: 'c', anchor: 'a', roughness: 0.9, opacity: 1 },
]);
check('an anchor starts from that layer snapshot', near(anchored.params.metallic, 0.8) && near(anchored.params.roughness, 0.9) && anchored.problems.length === 0);
const badAnchor = ML.composeMaterialLayers(BASE, [
  { name: 'a', anchor: 'b', metallic: 0.8, opacity: 1 },
  { name: 'b', metallic: 0.4, opacity: 1 },
]);
check('an anchor not below drops the layer with a problem', badAnchor.problems.length === 1
  && badAnchor.problems[0].reason === 'anchor-not-below' && near(badAnchor.params.metallic, 0.4));

// --- the layered resolution point ---
const flat = PBR.resolvePbrMaterial({ gpgpuPbrMetallic: 0.1 });
const layeredOff = ML.resolveLayeredPbrMaterial({ gpgpuPbrMetallic: 0.1 });
check('no layers = the flat resolution itself', JSON.stringify(layeredOff) === JSON.stringify(flat));
const layeredOn = ML.resolveLayeredPbrMaterial({
  gpgpuPbrMetallic: 0.1,
  gpgpuMaterialLayers: JSON.stringify({ layers: [{ name: 'coat', style: 'chrome', opacity: 1 }] }),
});
check('layers reach the resolution the draws consume', near(layeredOn.metallic, 0.92) && near(layeredOn.roughness, 0.16));

console.log(`\nmaterial-layers: PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
