// Stroke preset shapes (MORPH-3D): the bundled preset
// library's integrity and its place in the path assets.
// Every embedded SVG document is pinned by sha256 to the
// integration manifest (2026-12-01-MORPH-3D), every shape
// must resolve through the product's own SVG connection
// (pathAssetPathsFromSvg) exactly as the bundle's import
// verification required, and the resolution discipline is
// fixed: no preset picked (the key empty) keeps the legacy
// resolution, a picked preset joins as the usual SVG source.
// Run: node scripts/layer1-stroke-preset-shapes.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-stroke-preset-shapes-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export {
        STROKE_PRESET_SHAPES, STROKE_PRESET_CATEGORY_ORDER,
        strokePresetShapeById, strokePresetShapeForSvg,
      } from './lib/gpgpuStrokePresets.ts';
      export { pathAssetPathsFromSvg, resolvePathAsset, PATH_ASSET_SVG_SAMPLES } from './lib/gpgpuPathAssets.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch {}

// The manifest pins (infra-separation/manifests/
// 2026-12-01-MORPH-3D.md): id -> sha256 of the SVG document,
// and the catalog's open / closed split.
const PINNED = {
  circle: ['afaa8695b82060cf01fd4346b7950a82de4b14000309a802e6d1dbb37dc77352', true],
  square: ['a346aa0cf28036ac57063065ffb06b928384e44c3259dc9ad70bb6ffafd78fce', true],
  triangle: ['827708966959be8e4794c33df93db0fd4d787d10eb1d14736aa6190fc825370f', true],
  pentagon: ['e6b4719d29bc4dcae7f33c8db32033be9be92f9cef3e05334f6b2d6aa8d3cacf', true],
  hexagon: ['a266ec0b1c6b9d7e9e92e709df09904b135b48d56d4d81413f5d769e73821093', true],
  star5: ['b65ad1b364d6ed67d8e07da6b485231a6cc6fb9406a03b324c6b908f332bdaa4', true],
  wave: ['3583f2e09d55e5e944041b41fc6e9997007fbbaae8fa7c695a6b0959104c78fb', false],
  spiral: ['655113be2f5ad6642a1f3abb287291ef90d80c13fd7c6d34495a756addc5a1db', false],
  swirl: ['64c31dcf5acdc4449d155fca9a7cb1eca1341a1f63a875242a121a21c8f434bf', false],
  zigzag: ['f4e6b35b0e17e9aa4f8e863f86d1b43d5917b157bac5e2b920d6b61ce7a26cd1', false],
  arc: ['637a3961d4342536ac6641c097d02578321ced024eaf3207cd59cb7db2d73e5e', false],
  scurve: ['8df31b33b566cd290e95607e1af97e64b350b43a2225928746460ae396b48fb8', false],
  heart: ['cff306d9c427f16a86918e03a13432067e30541148413e836d2aaddb470d44fe', true],
  arrow: ['b03e34547ec495d8b76fa704061ceb5d1d8bea27d8536902890b8ddf0da80533', true],
  lightning: ['54cf8459a148cc1f2334c11290c40e403f98b12524d00974bb81e7ce87532a88', true],
  crescent: ['481d1628c2f8e2c44ed24ede5c706f9b47d4a911ca9ceff2d221291d2198c2c4', true],
  plus: ['52f8b003e96b9c7a1c5413474a64de20e719ddbbc2b55f40dd5d421d135a7380', true],
  teardrop: ['3e3080a2bfb590b6a244ee9bf5910253713e2d1517f4099acb740ea2eaaf3467', true],
};
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// -- the bundle itself ---------------------------------------------------------------------------
check('the library holds exactly 18 shapes', M.STROKE_PRESET_SHAPES.length === 18,
  `got ${M.STROKE_PRESET_SHAPES.length}`);
check('shape ids are unique',
  new Set(M.STROKE_PRESET_SHAPES.map((s) => s.id)).size === M.STROKE_PRESET_SHAPES.length);
check('the ids are exactly the manifest set',
  M.STROKE_PRESET_SHAPES.every((s) => Object.hasOwn(PINNED, s.id))
  && Object.keys(PINNED).every((id) => M.STROKE_PRESET_SHAPES.some((s) => s.id === id)));
check('each category holds 6 shapes in catalog order',
  M.STROKE_PRESET_CATEGORY_ORDER.every((c) => M.STROKE_PRESET_SHAPES.filter((s) => s.category === c).length === 6)
  && M.STROKE_PRESET_SHAPES.every((s, i) => s.category === M.STROKE_PRESET_CATEGORY_ORDER[Math.floor(i / 6)]));

// -- per-shape integrity and import ----------------------------------------------------------------
for (const shape of M.STROKE_PRESET_SHAPES) {
  const [pinnedSha, pinnedClosed] = PINNED[shape.id];
  check(`${shape.id}: the embedded document matches the manifest sha256`,
    sha256(shape.svg) === pinnedSha, sha256(shape.svg));
  check(`${shape.id}: the closed flag matches the catalog`, shape.closed === pinnedClosed);
  const paths = M.pathAssetPathsFromSvg(shape.svg, 100);
  check(`${shape.id}: the SVG connection returns exactly one path`, paths.length === 1,
    `got ${paths.length}`);
  const path = paths[0];
  check(`${shape.id}: the sampled path is complete and finite`,
    !!path && path.points.length === M.PATH_ASSET_SVG_SAMPLES
    && path.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && p.z === 0),
    path ? `${path.points.length} points` : 'no path');
  check(`${shape.id}: the arc length is positive and the wrap matches the catalog`,
    !!path && path.total > 0 && path.closed === pinnedClosed,
    path ? `total=${path.total} closed=${path.closed}` : 'no path');
}

// -- lookups ---------------------------------------------------------------------------------------
check('lookup by id returns each shape',
  M.STROKE_PRESET_SHAPES.every((s) => M.strokePresetShapeById(s.id) === s));
check('lookup by id rejects unknown ids', M.strokePresetShapeById('nope') === undefined);
check('lookup by document returns the owning shape',
  M.STROKE_PRESET_SHAPES.every((s) => M.strokePresetShapeForSvg(s.svg) === s));
check('lookup by document rejects empty and hand-authored text',
  M.strokePresetShapeForSvg('') === undefined && M.strokePresetShapeForSvg(undefined) === undefined
  && M.strokePresetShapeForSvg('<svg viewBox="-1 -1 2 2"><path d="M -0.8 0 L 0.8 0"/></svg>') === undefined);

// -- the resolution discipline ---------------------------------------------------------------------
const baseSlice = {
  gpgpuSteerSeekPath: '0,0,0;10,0,0;10,10,0',
  gpgpuSteerSeekPaths: '',
  gpgpuSteerSeekPathSvg: '',
  gpgpuSteerSeekPathSvgScale: 100,
  gpgpuSteerSeekPathSlot: -1,
  gpgpuCurveAssets: '',
};
const legacy = M.resolvePathAsset(baseSlice);
check('an empty SVG key keeps the legacy resolution (one open path, not extended)',
  legacy.paths.length === 1 && legacy.paths[0].name === 'steer'
  && legacy.extended === false && legacy.active === true);
const circle = M.strokePresetShapeById('circle');
const withPreset = M.resolvePathAsset({ ...baseSlice, gpgpuSteerSeekPathSvg: circle.svg });
check('a picked preset joins as the usual SVG source after the legacy path',
  withPreset.paths.length === 2 && withPreset.paths[1].name === 'svg-1'
  && withPreset.paths[1].closed === true && withPreset.extended === true);
const presetOnly = M.resolvePathAsset({ ...baseSlice, gpgpuSteerSeekPath: '', gpgpuSteerSeekPathSvg: circle.svg });
check('a preset alone resolves as the single SVG path',
  presetOnly.paths.length === 1 && presetOnly.paths[0].name === 'svg-1' && presetOnly.active === true);
const empty = M.resolvePathAsset({ ...baseSlice, gpgpuSteerSeekPath: '' });
check('no sources at all stays inactive', empty.paths.length === 0 && empty.active === false);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
