// Batch 3 Unit 1 — blender-dynamic-paint dedicated tests.
// Pins the confirmed scope of Terrain Dynamic Paint (Stage 2: Color + Wetness):
//   1. Opt-in defaults & normalizeConfig safety (8 new keys, default disabled).
//   2. 129x129 terrain UV grid & bit-exact CPU determinism + cache identity.
//   3. 2-field coupling (Color + Wetness): Spread requires wetness, Dry decays
//      wetness to 0 and halts further spreading, Dry=0 keeps spreading, ColorDry
//      shifts dried pigment back toward base colour.
//   4. Input sources: pointer-brush grid ('brush') and hand-drawn erosion mask
//      ('erosion-mask') only; JSON round-trip preserves exact baked bytes.
//   5. Independence from erosion derived `moisture`: dynamic paint does not
//      alter erosion derived maps, and carries no downstream supply wiring.
//   6. Visual-only output: identity on unpainted cells, glossy roughnessMap on
//      wet cells, seamless X-wrap in tunnel mode.
//   7. Structural wiring pins on TerrainMesh and the Morph panel.
// Run: node scripts/batch3-blender-dynamic-paint.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.b3-dpaint-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const hashOf = (arr) => createHash('sha256').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');

await build({
  stdin: {
    contents: `
      export {
        TERRAIN_PAINT_GRID_SIZE,
        TERRAIN_PAINT_MAX_STEPS,
        DEFAULT_TERRAIN_PAINT_COLOR,
        parsePaintHexColor,
        terrainPaintGridHash,
        resolveTerrainPaintInputGrid,
        terrainDynamicPaintOptionsFromConfig,
        bakeTerrainDynamicPaint,
        getTerrainDynamicPaintField,
        sampleTerrainDynamicPaintVisual,
        buildTerrainDynamicPaintRoughnessBytes,
      } from './lib/terrainDynamicPaint.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { getTerrainDerivedMaps, terrainDerivedMapBytes } from './lib/terrainDerivedMaps.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

const N = M.TERRAIN_PAINT_GRID_SIZE;
const SIZE = N * N;

function makeSpotGrid(cx, cy, radius, value = 1) {
  const g = new Array(SIZE).fill(0);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (Math.hypot(x - cx, y - cy) <= radius) g[y * N + x] = value;
    }
  }
  return g;
}

const centerSpot = makeSpotGrid(64, 64, 4, 1);
const edgeSpot = makeSpotGrid(0, 64, 3, 1);

// ---- 1) Defaults & opt-in ----
{
  const d = M.DEFAULT_CONFIG;
  check('default: gpgpuTerrainPaintEnabled is false', d.gpgpuTerrainPaintEnabled === false);
  check('default: gpgpuTerrainPaintInput is brush', d.gpgpuTerrainPaintInput === 'brush');
  check('default: gpgpuTerrainPaintCanvasGrid is empty array',
    Array.isArray(d.gpgpuTerrainPaintCanvasGrid) && d.gpgpuTerrainPaintCanvasGrid.length === 0);
  check('default: gpgpuTerrainPaintColor is #2b6cb0', d.gpgpuTerrainPaintColor === '#2b6cb0');
  check('default: numeric defaults match design',
    d.gpgpuTerrainPaintSteps === 16
    && d.gpgpuTerrainPaintSpread === 0.35
    && d.gpgpuTerrainPaintDry === 0.25
    && d.gpgpuTerrainPaintColorDry === 0.2);

  const norm = M.normalizeConfig({ gpgpuTerrainPaintSpread: Number.NaN, gpgpuTerrainPaintEnabled: 'bad' });
  check('normalizeConfig falls back on invalid types/NaN',
    norm.gpgpuTerrainPaintSpread === 0.35 && norm.gpgpuTerrainPaintEnabled === false);

  const offField = M.bakeTerrainDynamicPaint({
    enabled: false, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 16, spread: 0.5, dry: 0.2, colorDry: 0.2,
  });
  check('opt-in: disabled returns null', offField === null);

  const emptyField = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: [], erosionMaskGrid: [],
    color: '#2b6cb0', steps: 16, spread: 0.5, dry: 0.2, colorDry: 0.2,
  });
  check('opt-in: empty grid returns null', emptyField === null);

  const zeroField = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: new Array(SIZE).fill(0), erosionMaskGrid: [],
    color: '#2b6cb0', steps: 16, spread: 0.5, dry: 0.2, colorDry: 0.2,
  });
  check('opt-in: all-zero grid returns null', zeroField === null);
}

// ---- 2) Determinism & cache identity ----
{
  const opts = {
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#d9534f', steps: 20, spread: 0.6, dry: 0.2, colorDry: 0.3, wrapX: false,
  };
  const a = M.bakeTerrainDynamicPaint(opts);
  const b = M.bakeTerrainDynamicPaint(opts);
  check('determinism: grid size is 129x129', a !== null && a.size === 129 && a.paint.length === SIZE && a.wetness.length === SIZE);
  check('determinism: repeated bake yields bit-identical paint & wetness & RGB',
    a && b
    && hashOf(a.paint) === hashOf(b.paint)
    && hashOf(a.wetness) === hashOf(b.wetness)
    && hashOf(a.colorR) === hashOf(b.colorR)
    && hashOf(a.colorG) === hashOf(b.colorG)
    && hashOf(a.colorB) === hashOf(b.colorB));

  const c1 = M.getTerrainDynamicPaintField(opts);
  const c2 = M.getTerrainDynamicPaintField(opts);
  check('cache: identical options return cached field instance', c1 !== null && c1 === c2);

  const modified = centerSpot.slice();
  modified[20 * N + 20] = 0.8;
  const c3 = M.getTerrainDynamicPaintField({ ...opts, brushGrid: modified });
  const c4 = M.getTerrainDynamicPaintField(opts);
  check('cache: grid edit changes baked bytes', c1 && c3 && hashOf(c1.paint) !== hashOf(c3.paint));
  check('cache: restoring grid restores exact bytes', c1 && c4 && hashOf(c1.paint) === hashOf(c4.paint));
}

// ---- 3) Stage 2 physics: Color + Wetness coupling (Spread, Dry, Color Dry) ----
{
  const outsideIdx = 64 * N + 71; // 7 cells right of center (outside radius 4)
  const centerIdx = 64 * N + 64;

  // steps = 0 preserves input verbatim
  const s0 = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 0, spread: 0.8, dry: 0.5, colorDry: 0.2,
  });
  check('steps=0: center paint=1, wetness=1, outside=0',
    s0 && s0.paint[centerIdx] === 1 && s0.wetness[centerIdx] === 1 && s0.paint[outsideIdx] === 0);

  // dry = 0: wetness stays active and paint spreads further with more steps
  const noDry10 = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 10, spread: 0.9, dry: 0, colorDry: 0,
  });
  const noDry35 = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 35, spread: 0.9, dry: 0, colorDry: 0,
  });
  check('spread (dry=0): paint and wetness expand into outside cell',
    noDry35 && noDry35.paint[outsideIdx] > 0.05 && noDry35.wetness[outsideIdx] > 0.05,
    `paint=${noDry35?.paint[outsideIdx]}, wet=${noDry35?.wetness[outsideIdx]}`);
  check('spread (dry=0): more steps expand paint further',
    noDry10 && noDry35 && noDry35.paint[outsideIdx] > noDry10.paint[outsideIdx],
    `s10=${noDry10?.paint[outsideIdx]}, s35=${noDry35?.paint[outsideIdx]}`);

  // dry > 0: wetness decays to 0 and stops further spreading
  const dry25 = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 25, spread: 0.9, dry: 1.0, colorDry: 0,
  });
  const dry60 = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 60, spread: 0.9, dry: 1.0, colorDry: 0,
  });
  const maxWet25 = dry25 ? dry25.wetness.reduce((m, v) => Math.max(m, v), 0) : -1;
  check('dry=1.0: wetness reaches 0 within 25 steps', maxWet25 === 0, `maxWet25=${maxWet25}`);
  check('dry=1.0: once completely dry, additional steps produce zero further spread',
    dry25 && dry60 && hashOf(dry25.paint) === hashOf(dry60.paint));
  check('dry=1.0 vs dry=0: drying limits final spread compared to undried',
    dry60 && noDry35 && dry60.paint[outsideIdx] < noDry35.paint[outsideIdx],
    `dry=${dry60?.paint[outsideIdx]}, noDry=${noDry35?.paint[outsideIdx]}`);

  // spread = 0, dry > 0: no lateral expansion, only drying in place
  const noSpread = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 10, spread: 0, dry: 0.5, colorDry: 0,
  });
  check('spread=0: paint stays confined to initial footprint while wetness decays',
    noSpread && noSpread.paint[outsideIdx] === 0 && noSpread.paint[centerIdx] === 1 && noSpread.wetness[centerIdx] < 1);

  // Color Dry: higher colorDry shifts dried pigment closer to base white (1, 1, 1)
  const driedLow = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#0000ff', steps: 30, spread: 0.3, dry: 1.0, colorDry: 0.0,
  });
  const driedHigh = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#0000ff', steps: 30, spread: 0.3, dry: 1.0, colorDry: 1.0,
  });
  const visLow = M.sampleTerrainDynamicPaintVisual(driedLow, 0.5, 0.5);
  const visHigh = M.sampleTerrainDynamicPaintVisual(driedHigh, 0.5, 0.5);
  check('colorDry: dried cell shifts closer to base surface colour when colorDry is higher',
    visHigh.r > visLow.r + 0.3 && visHigh.g > visLow.g + 0.3,
    `low=(${visLow.r.toFixed(3)},${visLow.g.toFixed(3)}) high=(${visHigh.r.toFixed(3)},${visHigh.g.toFixed(3)})`);
}

// ---- 4) Input modes & JSON round-trip ----
{
  const otherSpot = makeSpotGrid(30, 30, 4, 1);
  const cfgBrush = {
    ...M.DEFAULT_CONFIG,
    gpgpuTerrainPaintEnabled: true,
    gpgpuTerrainPaintInput: 'brush',
    gpgpuTerrainPaintCanvasGrid: centerSpot,
    gpgpuMorphTerrainErosionMaskDrawnGrid: otherSpot,
  };
  const cfgMask = {
    ...cfgBrush,
    gpgpuTerrainPaintInput: 'erosion-mask',
  };
  const fBrush = M.bakeTerrainDynamicPaint(M.terrainDynamicPaintOptionsFromConfig(cfgBrush));
  const fMask = M.bakeTerrainDynamicPaint(M.terrainDynamicPaintOptionsFromConfig(cfgMask));
  check('input switch: brush and erosion-mask produce distinct fields',
    fBrush && fMask && hashOf(fBrush.paint) !== hashOf(fMask.paint));

  const roundTripped = JSON.parse(JSON.stringify(cfgBrush));
  const fRT = M.bakeTerrainDynamicPaint(M.terrainDynamicPaintOptionsFromConfig(roundTripped));
  check('JSON round-trip: preserves exact baked paint & wetness bytes',
    fBrush && fRT && hashOf(fBrush.paint) === hashOf(fRT.paint) && hashOf(fBrush.wetness) === hashOf(fRT.wetness));
}

// ---- 5) Independence from erosion derived moisture ----
{
  const baseCfg = {
    ...M.DEFAULT_CONFIG,
    gpgpuMorphTerrainErosionWater: 0.5,
    gpgpuMorphTerrainErosionDroplets: 0.3,
    gpgpuTerrainPaintEnabled: false,
  };
  const paintedCfg = {
    ...baseCfg,
    gpgpuTerrainPaintEnabled: true,
    gpgpuTerrainPaintCanvasGrid: centerSpot,
    gpgpuTerrainPaintSteps: 24,
    gpgpuTerrainPaintSpread: 0.7,
  };
  const mBase = M.terrainDerivedMapBytes(M.getTerrainDerivedMaps(baseCfg), 'moisture');
  const mPainted = M.terrainDerivedMapBytes(M.getTerrainDerivedMaps(paintedCfg), 'moisture');
  check('independence: dynamic paint leaves erosion derived moisture bit-identical',
    hashOf(mBase) === hashOf(mPainted));

  const src = readFileSync(join(ROOT, 'lib/terrainDynamicPaint.ts'), 'utf8');
  check('independence: module has no downstream mapSourceSupply / terrainDerivedMaps coupling',
    !src.includes('mapSourceSupply') && !src.includes('terrainDerivedMaps'));
}

// ---- 6) Visual-only output & tunnel wrapX ----
{
  const wetField = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: centerSpot, erosionMaskGrid: [],
    color: '#cc3322', steps: 4, spread: 0.4, dry: 0.0, colorDry: 0.0,
  });
  const unpainted = M.sampleTerrainDynamicPaintVisual(wetField, 0.05, 0.05);
  const painted = M.sampleTerrainDynamicPaintVisual(wetField, 0.5, 0.5);
  check('visual: unpainted cell is exact identity (1,1,1) & roughness 1',
    unpainted.r === 1 && unpainted.g === 1 && unpainted.b === 1 && unpainted.roughnessFactor === 1);
  check('visual: wet painted cell tints colour and lowers roughnessFactor',
    painted.r > painted.b && painted.roughnessFactor < 0.4,
    `rgb=(${painted.r.toFixed(2)},${painted.g.toFixed(2)},${painted.b.toFixed(2)}) rf=${painted.roughnessFactor.toFixed(2)}`);

  const roughBytes = M.buildTerrainDynamicPaintRoughnessBytes(wetField);
  check('visual: roughnessMap buffer is 129*129*4 bytes', roughBytes.length === SIZE * 4);
  const dryCellByte = roughBytes[(5 * N + 5) * 4 + 1];
  const wetCellByte = roughBytes[(64 * N + 64) * 4 + 1];
  check('visual: wet cell has lower roughness byte than dry cell',
    dryCellByte === 255 && wetCellByte < 100, `dry=${dryCellByte}, wet=${wetCellByte}`);

  // Tunnel wrapX: paint at x=0 spreads seamlessly to x=128 and seam columns match
  const wrapped = M.bakeTerrainDynamicPaint({
    enabled: true, input: 'brush', brushGrid: edgeSpot, erosionMaskGrid: [],
    color: '#2b6cb0', steps: 12, spread: 0.8, dry: 0, colorDry: 0, wrapX: true,
  });
  const seamA = 64 * N + 0;
  const seamB = 64 * N + (N - 1);
  check('tunnel wrapX: seam columns x=0 and x=128 agree and receive wrapped paint',
    wrapped && wrapped.paint[seamA] === wrapped.paint[seamB] && wrapped.paint[seamB] > 0.5,
    `a=${wrapped?.paint[seamA]}, b=${wrapped?.paint[seamB]}`);
}

// ---- 7) Structural wiring pins ----
{
  const meshSrc = readFileSync(join(ROOT, 'components/TerrainMesh.tsx'), 'utf8');
  check('wiring: TerrainMesh consumes getTerrainDynamicPaintField & roughnessMap',
    meshSrc.includes('getTerrainDynamicPaintField')
    && meshSrc.includes('sampleTerrainDynamicPaintVisual')
    && meshSrc.includes('buildTerrainDynamicPaintRoughnessBytes')
    && meshSrc.includes('roughnessMap={paintRoughnessTexture ?? undefined}'));

  const panelSrc = readFileSync(join(ROOT, 'components/controlPanelGlobalDisplayGpgpuForcesMorph.tsx'), 'utf8');
  check('wiring: Morph panel mounts Dynamic Paint toggle and TerrainPaintDrawBlock',
    panelSrc.includes('config.gpgpuTerrainPaintEnabled')
    && panelSrc.includes('TerrainPaintDrawBlock'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
