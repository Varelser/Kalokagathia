// FIX-DRAW-LAYERMAT dedicated test.
//
// The defect: the draw variant's layerMat term
// (layerMatVariantOn — the points draw carries the
// per-particle material path while the PBR points variant
// stands and the layer document holds any mask) existed
// only on the string-generation side. The one path that
// swaps the draw strings, the draw variant effect in
// components/useGpgpuDrawAssets.ts, carried layerMat in
// none of the three places that decide a swap:
//   - the dependency array had no config.gpgpuMaterialLayers,
//     so a lone mask edit never re-ran the effect;
//   - the comparison against drawVariantRef had no
//     layerMat term, so even when another dep re-ran the
//     effect, a layerMat-only flip early-returned;
//   - the ref itself (initial value and update value) held
//     no layerMat, so there was nothing to compare against.
// Meanwhile the layer textures and uLayerMatEnabled are
// supplied fresh every frame (syncVisualUniforms), so the
// scene side followed the mask edit while the draw strings
// kept the stale layerMat shape in both directions
// (mask authored: the strings never gained the layer path;
// mask removed: the strings never returned to the stock
// shape). Delineation: layertriage3 ("real harm,
// confirmed"), adjacent observation (b) of the draw deps
// delineation memo (expanded-ruler/unit-material-obs-
// lifecycle-draw-deps-20261213.md §7).
//
// The fix is a four-point set in the one file: the deps
// entry, the comparison term, the ref update value and
// the ref initial value (the ref's type is inferred from
// the initial value, so no separate type change exists).
//
// This test proves the fix at the mechanism level:
//   Part 0 — source pins: the predicate's body reads
//     gpgpuMaterialLayers, and the effect computes the
//     layerMat term from drawConfig.
//   Part 1 — the four fix points are present, scoped to
//     the ref block and the effect block (the factory
//     call sites carry the same text elsewhere in the
//     file, so an unscoped search would false-positive);
//     no pre-existing dep was dropped and the pinned deps
//     tail is byte-identical.
//   Part 2 — React's deps comparison (Object.is per
//     entry) over the array extracted from the source: a
//     lone gpgpuMaterialLayers change re-runs the effect.
//   Part 3 — the predicate, composed from its real parts
//     (pbrPointsActive + parseMaterialLayers +
//     layersHaveAnyMask — the exact expression the source
//     pin in Part 0 fixes as the predicate's body): a lone
//     mask edit flips it in both directions, PBR-off and
//     geometry-target keep it down, and mask-content edits
//     that keep the mask's presence (threshold, invert,
//     an added maskless layer) do not move it.
//   Part 4 — the string layer: buildDrawVert /
//     buildDrawFrag change with the term in both
//     directions, and the false shape is byte-identical
//     to the stock shape built without the term (the
//     return-to-stock half of the fix).
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const entry = join(tmpdir(), 'fix-draw-layermat-entry.ts');
fs.writeFileSync(entry, `
export { pbrPointsActive } from ${JSON.stringify(join(ROOT, 'lib/gpgpuPbrMaterial.ts'))};
export { parseMaterialLayers } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayers.ts'))};
export { layersHaveAnyMask } from ${JSON.stringify(join(ROOT, 'lib/gpgpuMaterialLayerMasks.ts'))};
export { buildDrawVert, buildDrawFrag } from ${JSON.stringify(join(ROOT, 'components/gpgpuShaderPoints.ts'))};
`);
const out = join(tmpdir(), 'fix-draw-layermat-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const count = (hay, needle) => hay.split(needle).length - 1;

// ── Source structure, scoped extraction ────────────────
const assets = fs.readFileSync(join(ROOT, 'components/useGpgpuDrawAssets.ts'), 'utf8');
const predAt = assets.indexOf('export function layerMatVariantOn');
ok('layerMatVariantOn located', predAt >= 0);
const refAt = assets.indexOf('const drawVariantRef = useRef({');
ok('draw variant ref located', refAt >= 0);
const refClose = assets.indexOf('});', refAt);
const refBlock = assets.slice(refAt, refClose);
const effAt = assets.indexOf('useEffect(() => {', refAt);
ok('draw variant effect located', effAt >= 0);
const depsOpen = assets.indexOf('}, [', effAt);
const depsClose = assets.indexOf(']);', depsOpen);
ok('draw effect deps array located', depsOpen >= 0 && depsClose > depsOpen);
const effBlock = assets.slice(effAt, depsClose);
const depEntries = assets.slice(depsOpen + 4, depsClose).split(',').map((s) => s.trim()).filter(Boolean);
const depKeys = depEntries.filter((e) => e.startsWith('config.')).map((e) => e.slice('config.'.length));

// ── Part 0: source pins ────────────────────────────────
// The predicate's body is exactly the composition Part 3
// exercises, and the effect already computes the term —
// the defect was never in the computation, only in the
// swap decision.
ok('predicate body reads gpgpuMaterialLayers via parseMaterialLayers',
  predAt >= 0 && assets.slice(predAt, predAt + 220).includes("layersHaveAnyMask(parseMaterialLayers(config.gpgpuMaterialLayers ?? ''))"));
ok('predicate body gates on pbrPointsActive',
  predAt >= 0 && assets.slice(predAt, predAt + 220).includes('pbrPointsActive(config) &&'));
ok('effect computes the layerMat term from drawConfig',
  effBlock.includes('const layerMat = layerMatVariantOn(drawConfig);'));

// ── Part 1: the four fix points ────────────────────────
ok('fix point 1: deps carry config.gpgpuMaterialLayers exactly once',
  depKeys.filter((k) => k === 'gpgpuMaterialLayers').length === 1);
ok('fix point 2: comparison carries the layerMat term',
  effBlock.includes('drawVariantRef.current.layerMat === layerMat'));
ok('fix point 3: ref update value carries layerMat',
  effBlock.includes('fieldGenGlsl, pbr, gm, layerMat }'));
ok('fix point 4: ref initial value carries layerMat',
  count(refBlock, 'layerMat: layerMatVariantOn(drawConfig)') === 1);
// No pre-existing dep was dropped, the tail pin holds,
// and the array grew by exactly the one entry.
for (const key of ['gpgpuPbrEnabled', 'gpgpuPbrTarget', 'gpgpuParticleMaterials', 'gpgpuParticleRulesLive', 'gpgpuLifecycle']) {
  ok(`pre-existing dep kept: ${key}`, depKeys.includes(key));
}
ok('pinned deps tail intact', assets.includes('config.gpgpuAttrCloudAtlasEnabled, drawMat, oitPointsMat]'));
ok('deps array holds the 55 prior keys plus the one entry', depKeys.length >= 56);

// ── Fixtures ───────────────────────────────────────────
const LAYERS_NO_MASK = JSON.stringify({ layers: [{ name: 'base' }] });
const LAYERS_MASK = JSON.stringify({ layers: [{ name: 'base', mask: { kind: 'height', threshold: 0.5 } }] });
const LAYERS_MASK_T = JSON.stringify({ layers: [{ name: 'base', mask: { kind: 'height', threshold: 0.7 } }] });
const LAYERS_MASK_INV = JSON.stringify({ layers: [{ name: 'base', mask: { kind: 'height', threshold: 0.5, invert: true } }] });
const LAYERS_TWO_NO_MASK = JSON.stringify({ layers: [{ name: 'base' }, { name: 'top' }] });
const BASE = { gpgpuMaterialLayers: LAYERS_NO_MASK };

// ── Part 2: React deps semantics over the projection ──
const projection = (c) => depEntries.map((e) => (e.startsWith('config.') ? c[e.slice('config.'.length)] : '<mat>'));
const differs = (a, b) => a.some((v, i) => !Object.is(v, b[i]));
const baseProj = projection(BASE);
ok('lone change of gpgpuMaterialLayers re-runs the draw effect',
  differs(baseProj, projection({ ...BASE, gpgpuMaterialLayers: LAYERS_MASK })));
ok('control: covered non-target key re-runs', differs(baseProj, projection({ ...BASE, gpgpuPbrTarget: 'both' })));
ok('control: unrelated key does not re-run', !differs(baseProj, projection({ ...BASE, gpgpuGravity: 9 })));

// ── Part 3: the predicate (real parts, exact body) ────
const layerMatVariantOn = (c) => M.pbrPointsActive(c)
  && M.layersHaveAnyMask(M.parseMaterialLayers(c.gpgpuMaterialLayers ?? ''));
const PBR = { gpgpuPbrEnabled: true, gpgpuPbrTarget: 'points' };
ok('predicate down: layers authored, no mask', layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_NO_MASK }) === false);
ok('predicate stands: a mask is authored (forward flip)',
  layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_MASK }) === true);
ok('predicate falls: the mask is removed again (reverse flip)',
  layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_MASK }) === true
  && layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_NO_MASK }) === false);
ok('predicate down: empty layer document', layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: '' }) === false);
ok('predicate stays down while PBR is off, mask or not',
  layerMatVariantOn({ gpgpuPbrEnabled: false, gpgpuPbrTarget: 'points', gpgpuMaterialLayers: LAYERS_MASK }) === false);
ok('predicate stays down for the geometry target',
  layerMatVariantOn({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'geometry', gpgpuMaterialLayers: LAYERS_MASK }) === false);
ok('predicate stands for the both target',
  layerMatVariantOn({ gpgpuPbrEnabled: true, gpgpuPbrTarget: 'both', gpgpuMaterialLayers: LAYERS_MASK }) === true);
ok('no flip: threshold-only mask edit keeps the term',
  layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_MASK_T }) === true);
ok('no flip: invert-only mask edit keeps the term',
  layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_MASK_INV }) === true);
ok('no flip: adding a maskless layer keeps the term down',
  layerMatVariantOn({ ...PBR, gpgpuMaterialLayers: LAYERS_TWO_NO_MASK }) === false);

// ── Part 4: the string layer ───────────────────────────
// Both directions move the strings, and the false shape
// is the stock shape byte-identically — so after the fix
// the reverse edit returns the draws to exactly the
// strings a fresh mount would build.
ok('draw vert changes when the term flips on',
  M.buildDrawVert({ layerMat: true }) !== M.buildDrawVert({ layerMat: false }));
ok('layer vert carries the layer uniforms, the stock vert does not',
  M.buildDrawVert({ layerMat: true }).includes('uLayerMatTexA')
  && !M.buildDrawVert({ layerMat: false }).includes('uLayerMatTexA'));
ok('draw vert returns to the stock shape byte-identically',
  M.buildDrawVert({ layerMat: false }) === M.buildDrawVert({}));
ok('draw frag changes when the term flips on (pbr standing)',
  M.buildDrawFrag({ pbr: true, layerMat: true }) !== M.buildDrawFrag({ pbr: true, layerMat: false }));
ok('draw frag returns to the stock shape byte-identically',
  M.buildDrawFrag({ pbr: true, layerMat: false }) === M.buildDrawFrag({ pbr: true }));
ok('draw frag changes when the term flips on (no pbr: the varying still enters)',
  M.buildDrawFrag({ layerMat: true }) !== M.buildDrawFrag({ layerMat: false }));

console.log(fail === 0 ? `ALL PASS (${pass})` : `${fail} FAILURES (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
