// GS-14 stage 2, 10M foundation unit 2 (S-E) — rectangular
// atlas supply for static attribute point clouds
// (lib/attrPointCloudAtlas.ts; placement sheet
// showcase-stage1/placement-sheet-gs14-10m-foundation.md §3).
//
// The supply contract under test: the atlas serves the
// BIN form (normalized exactly four columns wide under
// the fixed names x / y / z / intensity) and nothing
// else; texel i holds point i row-major over width 4096
// (the index correspondence must round-trip); dimensions
// follow ceil(count / 4096) — 10,000,000 points land on
// 4096 x 2442 with zero padding beyond the last row's
// tail; resolution is version-linked (same version =
// identical object, version movement = rebuild); the
// staged-upload band plan tiles the atlas rows exactly
// and queues one update range per row.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import * as THREE from 'three';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs14atlas-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        buildAttrPointCloudAtlas, resolveAttrCloudAtlas, createAttrPointCloudAtlasTextures,
        attrAtlasHeight, attrAtlasTexelX, attrAtlasTexelY,
        attrAtlasBandCount, attrAtlasUploadBand, queueAttrAtlasBandUpload,
        ATTR_ATLAS_WIDTH, ATTR_ATLAS_BYTES_PER_POINT, ATTR_ATLAS_BAND_ROWS,
      } from './lib/attrPointCloudAtlas.ts';
      export { parseAttrPointCloudBin } from './lib/attrPointCloudBin.ts';
      export { parseAttrPointCloud } from './lib/attrPointCloud.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  buildAttrPointCloudAtlas, resolveAttrCloudAtlas, createAttrPointCloudAtlasTextures,
  attrAtlasHeight, attrAtlasTexelX, attrAtlasTexelY,
  attrAtlasBandCount, attrAtlasUploadBand, queueAttrAtlasBandUpload,
  ATTR_ATLAS_WIDTH, ATTR_ATLAS_BYTES_PER_POINT, ATTR_ATLAS_BAND_ROWS,
} = lib;

check('constants: width 4096, 32 bytes per point',
  ATTR_ATLAS_WIDTH === 4096 && ATTR_ATLAS_BYTES_PER_POINT === 32);

/* ---- small BIN cloud: packing values -------------------- */

const PTS = [
  [0, 0, 0, 0.25],
  [10, 4, -2, 0.5],
  [-5, 8, 6, 0.75],
  [2.5, -4, 1.25, 0.125],
  [10, 8, 6, 1],
];
const smallCloud = lib.parseAttrPointCloudBin(new Float32Array(PTS.flat()).buffer);
check('fixture: bin cloud parses', smallCloud !== null);
const small = buildAttrPointCloudAtlas(smallCloud);
check('build: small cloud supplies an atlas', small !== null);
if (small) {
  check('dims: width 4096, height 1, count 5',
    small.width === 4096 && small.height === 1 && small.count === PTS.length,
    `${small.width}x${small.height} n=${small.count}`);
  check('version: atlas carries the cloud version', small.version === smallCloud.version);
  let posOk = true;
  let attrOk = true;
  for (let i = 0; i < PTS.length; i++) {
    for (let k = 0; k < 3; k++) {
      if (small.positionData[i * 4 + k] !== smallCloud.unitPositions[i * 3 + k]) posOk = false;
    }
    if (small.positionData[i * 4 + 3] !== smallCloud.normalized[i * 4 + 3]) posOk = false;
    for (let j = 0; j < 4; j++) {
      if (small.attributeData[i * 4 + j] !== smallCloud.normalized[i * 4 + j]) attrOk = false;
    }
  }
  check('packing: position texel = (unitPositions, normalised intensity)', posOk);
  check('packing: attribute texel = normalized four columns verbatim', attrOk);
  let padZero = true;
  for (let i = PTS.length; i < small.width * small.height; i++) {
    if (small.positionData[i * 4] !== 0 || small.positionData[i * 4 + 3] !== 0) padZero = false;
    if (small.attributeData[i * 4] !== 0 || small.attributeData[i * 4 + 3] !== 0) padZero = false;
  }
  check('packing: padding texels are zero', padZero);
}

/* ---- row-crossing cloud: index round-trip --------------- */

const N2 = 10000;
const raw2 = new Float32Array(N2 * 4);
for (let i = 0; i < N2; i++) {
  raw2[i * 4] = Math.sin(i * 0.01) * 50;
  raw2[i * 4 + 1] = Math.cos(i * 0.007) * 40;
  raw2[i * 4 + 2] = ((i * 13) % 97) - 48;
  raw2[i * 4 + 3] = ((i * 29) % 89) / 89;
}
const cloud2 = lib.parseAttrPointCloudBin(raw2.buffer);
const atlas2 = buildAttrPointCloudAtlas(cloud2);
check('build: 10,000-point cloud supplies an atlas', atlas2 !== null);
if (atlas2) {
  check('dims: height = ceil(10000 / 4096) = 3', atlas2.height === 3, `h=${atlas2.height}`);
  check('height fn: agrees', attrAtlasHeight(N2) === 3 && attrAtlasHeight(0) === 0 && attrAtlasHeight(4096) === 1);
  const probes = [0, 1, 4095, 4096, 4097, 8191, 8192, 9999];
  let roundTrip = true;
  for (const i of probes) {
    const x = attrAtlasTexelX(i);
    const y = attrAtlasTexelY(i);
    if (x !== i % ATTR_ATLAS_WIDTH || y !== Math.floor(i / ATTR_ATLAS_WIDTH)) roundTrip = false;
    const texel = y * ATTR_ATLAS_WIDTH + x;
    if (texel !== i) roundTrip = false;
    for (let k = 0; k < 3; k++) {
      if (atlas2.positionData[texel * 4 + k] !== cloud2.unitPositions[i * 3 + k]) roundTrip = false;
    }
    if (atlas2.attributeData[texel * 4 + 3] !== cloud2.normalized[i * 4 + 3]) roundTrip = false;
  }
  check('index: i -> (i % W, i / W) -> texel round-trips with values intact', roundTrip);
}

/* ---- no-supply forms ------------------------------------- */

check('no supply: null cloud', buildAttrPointCloudAtlas(null) === null);
check('no supply: resolver on null cloud', resolveAttrCloudAtlas(null) === null);
{
  const csv3 = lib.parseAttrPointCloud(['x,y,z', '1,2,3', '4,5,6'].join('\n'));
  check('fixture: 3-column csv cloud parses', csv3 !== null);
  check('no supply: 3-column table cloud', buildAttrPointCloudAtlas(csv3) === null);
  const csv5 = lib.parseAttrPointCloud(['x,y,z,intensity,extra', '1,2,3,0.5,9', '4,5,6,0.25,8'].join('\n'));
  check('no supply: 5-column table cloud', buildAttrPointCloudAtlas(csv5) === null);
  const csv4other = lib.parseAttrPointCloud(['a,b,c,d', '1,2,3,0.5', '4,5,6,0.25'].join('\n'));
  check('no supply: 4 columns under other names', buildAttrPointCloudAtlas(csv4other) === null);
  const csv4 = lib.parseAttrPointCloud(['x,y,z,intensity', '1,2,3,0.5', '4,5,6,0.25'].join('\n'));
  const atlasCsv4 = buildAttrPointCloudAtlas(csv4);
  check('supply: 4 columns under the fixed names (table path)', atlasCsv4 !== null && atlasCsv4.count === 2);
}

/* ---- 10M dimensions (stub cloud) -------------------------- */

const N10 = 10_000_000;
{
  const positions = new Float32Array(N10 * 3);
  const unitPositions = new Float32Array(N10 * 3);
  const normalized = new Float32Array(N10 * 4);
  for (let i = 0; i < N10; i++) {
    const a = ((i * 7) % 1000) / 1000 - 0.5;
    const b = ((i * 11) % 1000) / 1000 - 0.5;
    const c = ((i * 17) % 1000) / 1000 - 0.5;
    positions[i * 3] = a * 100;
    positions[i * 3 + 1] = b * 100;
    positions[i * 3 + 2] = c * 100;
    unitPositions[i * 3] = a;
    unitPositions[i * 3 + 1] = b;
    unitPositions[i * 3 + 2] = c;
    normalized[i * 4] = (i % 89) / 89;
    normalized[i * 4 + 1] = (i % 97) / 97;
    normalized[i * 4 + 2] = (i % 53) / 53;
    normalized[i * 4 + 3] = (i % 61) / 61;
  }
  const stub = {
    table: { columns: ['x', 'y', 'z', 'intensity'], rows: { length: N10 }, mins: [0, 0, 0, 0], maxs: [1, 1, 1, 1] },
    xCol: 0, yCol: 1, zCol: 2,
    positions, normalized, unitPositions, version: 7,
  };
  const atlas10 = buildAttrPointCloudAtlas(stub);
  check('build: 10M stub cloud supplies an atlas', atlas10 !== null);
  if (atlas10) {
    check('dims: 10M lands on 4096 x 2442',
      atlas10.width === 4096 && atlas10.height === 2442,
      `${atlas10.width}x${atlas10.height}`);
    check('dims: total texels 10,002,432 (padding 2,432 = 0.024%)',
      atlas10.width * atlas10.height === 10_002_432 &&
      atlas10.width * atlas10.height - N10 === 2432);
    check('size: payloads total 32 bytes per point over the grid',
      atlas10.positionData.byteLength + atlas10.attributeData.byteLength ===
        atlas10.width * atlas10.height * ATTR_ATLAS_BYTES_PER_POINT);
    const probes = [0, 4095, 4096, 5_000_000, 9_999_999];
    let valuesOk = true;
    for (const i of probes) {
      for (let k = 0; k < 3; k++) {
        if (atlas10.positionData[i * 4 + k] !== unitPositions[i * 3 + k]) valuesOk = false;
      }
      if (atlas10.positionData[i * 4 + 3] !== normalized[i * 4 + 3]) valuesOk = false;
      if (atlas10.attributeData[i * 4] !== normalized[i * 4]) valuesOk = false;
    }
    check('packing: 10M probe texels match the source arrays', valuesOk);
    check('packing: first padding texel and last texel are zero',
      atlas10.positionData[N10 * 4] === 0 && atlas10.positionData[N10 * 4 + 3] === 0 &&
      atlas10.attributeData[(atlas10.width * atlas10.height - 1) * 4] === 0);

    /* band plan over the 10M atlas */
    const bandCount = attrAtlasBandCount(atlas10);
    check('bands: ceil(2442 / 256) = 10', bandCount === 10, `bands=${bandCount}`);
    let tiled = 0;
    let bandsOk = true;
    for (let b = 0; b < bandCount; b++) {
      const band = attrAtlasUploadBand(atlas10, b);
      if (!band || band.rowStart !== b * ATTR_ATLAS_BAND_ROWS) bandsOk = false;
      else tiled += band.rowCount;
    }
    const last = attrAtlasUploadBand(atlas10, bandCount - 1);
    check('bands: tile the rows exactly, last band short (138)',
      bandsOk && tiled === atlas10.height && last !== null && last.rowCount === 138,
      `tiled=${tiled} last=${last && last.rowCount}`);
    check('bands: out-of-range index resolves to null',
      attrAtlasUploadBand(atlas10, bandCount) === null && attrAtlasUploadBand(atlas10, -1) === null);
  }
}

/* ---- version-linked resolution ---------------------------- */

{
  const first = resolveAttrCloudAtlas(cloud2);
  const second = resolveAttrCloudAtlas(cloud2);
  check('resolve: same cloud, same version = identical object', first !== null && first === second);
  const bumped = { ...cloud2, version: cloud2.version + 1 };
  const rebuilt = resolveAttrCloudAtlas(bumped);
  check('resolve: version movement rebuilds',
    rebuilt !== null && rebuilt !== first && rebuilt.version === cloud2.version + 1);
  check('resolve: rebuilt data matches the cloud',
    rebuilt !== null && rebuilt.attributeData[4096 * 4 + 3] === cloud2.normalized[4096 * 4 + 3]);
  const mutated = { ...cloud2 };
  const before = resolveAttrCloudAtlas(mutated);
  mutated.version += 1;
  const after = resolveAttrCloudAtlas(mutated);
  check('resolve: in-place version bump also rebuilds', before !== null && after !== null && after !== before);
}

/* ---- textures ---------------------------------------------- */

if (atlas2) {
  const { positionTex, attributeTex } = createAttrPointCloudAtlasTextures(atlas2);
  check('textures: back onto the atlas arrays (no copy)',
    positionTex.image.data === atlas2.positionData && attributeTex.image.data === atlas2.attributeData);
  check('textures: dimensions follow the atlas',
    positionTex.image.width === atlas2.width && positionTex.image.height === atlas2.height);
  check('textures: RGBA float',
    positionTex.format === THREE.RGBAFormat && positionTex.type === THREE.FloatType &&
    attributeTex.format === THREE.RGBAFormat && attributeTex.type === THREE.FloatType);
  check('textures: NEAREST + clamp + no mipmaps (float-incomplete trap avoided)',
    positionTex.minFilter === THREE.NearestFilter && positionTex.magFilter === THREE.NearestFilter &&
    positionTex.wrapS === THREE.ClampToEdgeWrapping && positionTex.wrapT === THREE.ClampToEdgeWrapping &&
    positionTex.generateMipmaps === false);
  check('textures: default form flags needsUpdate (one-shot upload)',
    positionTex.needsUpdate === true || positionTex.version > 0);

  const staged = createAttrPointCloudAtlasTextures(atlas2, { stagedUpload: true });
  check('textures: staged form withholds the initial upload flag',
    staged.positionTex.version === 0 && staged.attributeTex.version === 0,
    `version=${staged.positionTex.version}`);
  const queued = queueAttrAtlasBandUpload(staged.positionTex, atlas2, 0);
  const ranges = staged.positionTex.updateRanges;
  check('staged upload: band 0 queues one range per row and flags update',
    queued === true && ranges.length === atlas2.height &&
    ranges[0].start === 0 && ranges[0].count === ATTR_ATLAS_WIDTH * 4 &&
    ranges[1].start === ATTR_ATLAS_WIDTH * 4 &&
    staged.positionTex.version > 0,
    `ranges=${ranges.length}`);
  const before = staged.positionTex.updateRanges.length;
  check('staged upload: out-of-range band queues nothing',
    queueAttrAtlasBandUpload(staged.positionTex, atlas2, 99) === false &&
    staged.positionTex.updateRanges.length === before);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
