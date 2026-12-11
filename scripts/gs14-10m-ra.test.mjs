// GS-14 stage 2, 10M foundation unit 3 (R-A) — point-cloud
// atlas connection into the existing points draw
// (components/gpgpuShaderPoints.ts variant, components/
// useGpgpuDrawAssets.ts assets, placement sheet
// showcase-stage1/placement-sheet-gs14-10m-foundation.md
// §4 / §7 / §9).
//
// The contract under test:
//   - Key off (the default) the draw builders assemble the
//     stock strings BYTE-IDENTICALLY — pinned here by the
//     sha256 of the pre-unit-3 builders measured on the
//     stacked base (product tree + unit 1 + unit 2).
//   - The atlas variant splices the atlas uniforms and
//     reroutes the position / attribute fetches to
//     texelFetch; the fragment accepts the option for
//     pairing only and its string never changes.
//   - The variant composes with the no-speed-fetch and
//     no-age-varyings variants (their verbatim targets
//     survive inside the atlas replacement texts).
//   - The predicate is the key alone; the default is
//     false; the atlas draw geometry enumerates the
//     atlas texel centres with one vertex per cloud
//     point, in the grid drawGeo's writing.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.gs14ra-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

// Pinned on the stacked base before the unit-3 edits
// (Mac mini, isolated tree, 2026-12-09).
const BASE_VERT_SHA256 = '24ad38d4b2840ab2a41d4b9ee7e40727b6ded006a3cd8ac525ad2367b780b529';
const BASE_FRAG_SHA256 = '3675efb509019cda1c4993066cc552f7478637cbcd077f7f327e289bdb1b5fb6';

await build({
  stdin: {
    contents: `
      export { buildDrawVert, buildDrawFrag } from './components/gpgpuShaderPoints.ts';
      export { pointCloudAtlasVariantOn, buildPointCloudAtlasDrawGeometry } from './components/useGpgpuDrawAssets.ts';
      export { buildAttrPointCloudAtlas } from './lib/attrPointCloudAtlas.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const { buildDrawVert, buildDrawFrag, pointCloudAtlasVariantOn, buildPointCloudAtlasDrawGeometry } = lib;

// ── Off-state byte identity ─────────────────────────────
const stockVert = buildDrawVert();
const stockFrag = buildDrawFrag();
check('stock vertex sha256 == pre-unit-3 base', sha(stockVert) === BASE_VERT_SHA256, sha(stockVert));
check('stock fragment sha256 == pre-unit-3 base', sha(stockFrag) === BASE_FRAG_SHA256, sha(stockFrag));
check('empty options == stock vertex', buildDrawVert({}) === stockVert);
check('pointCloudAtlas:false == stock vertex', buildDrawVert({ pointCloudAtlas: false }) === stockVert);
check('pointCloudAtlas:false == stock fragment', buildDrawFrag({ pointCloudAtlas: false }) === stockFrag);
check('stock vertex carries no atlas uniform', !stockVert.includes('uAtlas'));
check('stock fragment carries no atlas uniform', !stockFrag.includes('uAtlas'));

// ── Atlas variant form ──────────────────────────────────
const atlasVert = buildDrawVert({ pointCloudAtlas: true });
check('atlas vertex differs from stock', atlasVert !== stockVert);
check('atlas vertex declares uAtlasPosTex', atlasVert.includes('uniform sampler2D uAtlasPosTex;'));
check('atlas vertex declares uAtlasAttrTex', atlasVert.includes('uniform sampler2D uAtlasAttrTex;'));
check('atlas vertex declares uAtlasReady', atlasVert.includes('uniform bool      uAtlasReady;'));
check('atlas vertex declares uAtlasDims', atlasVert.includes('uniform vec2      uAtlasDims;'));
check('atlas position fetch is texelFetch', atlasVert.includes('posData = texelFetch(uAtlasPosTex, atlasTexel, 0);'));
check('atlas attribute fetch is texelFetch', atlasVert.includes('attrData = texelFetch(uAtlasAttrTex, atlasTexel, 0);'));
check('atlas texel derives from aTexCoord * dims', atlasVert.includes('atlasTexel = ivec2(floor(aTexCoord * uAtlasDims));'));
check('atlas vertex declares uAtlasWorldScale', atlasVert.includes('uniform float     uAtlasWorldScale;'));
check('atlas fetch scales position into world space', atlasVert.includes('posData.xyz *= uAtlasWorldScale;'));
check('atlas world scale applies after the position fetch', atlasVert.indexOf('posData.xyz *= uAtlasWorldScale;') > atlasVert.indexOf('posData = texelFetch(uAtlasPosTex, atlasTexel, 0);'));
check('atlas override zeroes speed', atlasVert.includes('vSpeed = 0.0;'));
check('atlas override neutralises age reads', atlasVert.includes('vNormAge = 0.5;') && atlasVert.includes('vAge = 0.0;'));
check('atlas vertex keeps the stock grid reads (override form)', atlasVert.includes('vec4 posData  = texture2D(uPosTex, particleUv);'));
check('atlas fragment == stock fragment (paired receptacle only)', buildDrawFrag({ pointCloudAtlas: true }) === stockFrag);
const braceDelta = (s) => [...s].reduce((a, c) => a + (c === '{' ? 1 : c === '}' ? -1 : 0), 0);
check('atlas vertex braces balance', braceDelta(atlasVert) === 0, String(braceDelta(atlasVert)));

// ── Composition with the S5 / candidate-B variants ──────
const atlasNoSpeed = buildDrawVert({ pointCloudAtlas: true, noSpeedFetch: true });
check('atlas + noSpeedFetch: velocity fetch removed', !atlasNoSpeed.includes('vec3 vel      = texture2D(uVelTex, particleUv).xyz;'));
check('atlas + noSpeedFetch: atlas override survives', atlasNoSpeed.includes('posData = texelFetch(uAtlasPosTex, atlasTexel, 0);') && atlasNoSpeed.includes('vAge = 0.0;'));
const atlasNoAge = buildDrawVert({ pointCloudAtlas: true, noAgeVaryings: true });
check('atlas + noAgeVaryings: stock vAge write removed', !atlasNoAge.includes('vAge = posData.w;'));
check('atlas + noAgeVaryings: atlas override writes no vAge', !atlasNoAge.includes('vAge = 0.0;'));
check('atlas + noAgeVaryings: speed/age-neutral overrides survive', atlasNoAge.includes('vSpeed = 0.0;') && atlasNoAge.includes('vNormAge = 0.5;'));
check('atlas + noAgeVaryings: braces balance', braceDelta(atlasNoAge) === 0, String(braceDelta(atlasNoAge)));

// ── Predicate + default ─────────────────────────────────
check('predicate off at the default', pointCloudAtlasVariantOn({ gpgpuAttrCloudAtlasEnabled: false }) === false);
check('predicate on with the key', pointCloudAtlasVariantOn({ gpgpuAttrCloudAtlasEnabled: true }) === true);
check('predicate off when the key is absent', pointCloudAtlasVariantOn({}) === false);
check('APP_STATE_DEFAULT_GPGPU default is false', lib.APP_STATE_DEFAULT_GPGPU.gpgpuAttrCloudAtlasEnabled === false);

// ── Atlas draw geometry ─────────────────────────────────
const N = 5000; // height = ceil(5000 / 4096) = 2
const cloud = {
  positions: new Float32Array(N * 3),
  unitPositions: new Float32Array(N * 3),
  normalized: new Float32Array(N * 4),
  table: { columns: ['x', 'y', 'z', 'intensity'] },
  version: 1,
};
const atlas = lib.buildAttrPointCloudAtlas(cloud);
check('stub atlas builds (4096 x 2, 5000 points)', !!atlas && atlas.width === 4096 && atlas.height === 2 && atlas.count === N);
const geo = buildPointCloudAtlasDrawGeometry(atlas);
const posAttr = geo.getAttribute('position');
const coordAttr = geo.getAttribute('aTexCoord');
check('geometry vertex count == cloud point count', posAttr.count === N && coordAttr.count === N, `${posAttr.count}`);
check('geometry position attribute is zeros (grid writing)', posAttr.array.every((v) => v === 0));
const coordAt = (i) => [coordAttr.array[i * 2], coordAttr.array[i * 2 + 1]];
check('texel centre of point 0', coordAt(0)[0] === 0.5 / 4096 && coordAt(0)[1] === 0.5 / 2, JSON.stringify(coordAt(0)));
check('texel centre wraps to row 1 at point 4096', coordAt(4096)[0] === 0.5 / 4096 && coordAt(4096)[1] === 1.5 / 2, JSON.stringify(coordAt(4096)));
check('texel centre of the last point', coordAt(N - 1)[0] === ((N - 1) % 4096 + 0.5) / 4096 && coordAt(N - 1)[1] === 1.5 / 2, JSON.stringify(coordAt(N - 1)));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
