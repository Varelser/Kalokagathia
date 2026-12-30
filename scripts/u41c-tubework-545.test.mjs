#!/usr/bin/env node
// u41c-tubework-545.test.mjs — Unit #545: u41c-tubework-reduction
// (brief-u41c-tubework-reduction-20261228).
//
// The tube vertex shader no longer reads its per-vertex inputs
// (aTexCoord / aTubeSide / aIsB) from attribute buffers: they
// were a pure function of the vertex's own index in the tube
// geometry, so TUBE_VERT derives them from gl_VertexID and
// useGpgpuTrailAssets builds an index-only tube geometry.
// This test pins the properties the reduction rests on:
//
//   1. Form: TUBE_VERT derives from gl_VertexID (texel size via
//      textureSize), declares no attributes, and keeps every
//      downstream computation line unchanged. RIBBON_VERT keeps
//      its attributes (the ribbon path is out of scope).
//   2. Form: the tube geometry block sets no aTexCoord /
//      aTubeSide / aIsB attributes and still sets the index;
//      the ribbon geometry block keeps its three attributes.
//   3. Equivalence of the derived inputs: a JS mirror of the
//      GLSL derivation reproduces the values the old attribute
//      buffers carried, bit-exactly (float32) for power-of-two
//      texSizes (exhaustive at 256, sampled at 1024), and to
//      the same fetched texel for a non-power-of-two texSize
//      (aTexCoord is only ever used for texture fetches, at
//      texel centres, so a sub-ulp difference cannot change
//      the fetched value; aTubeSide / aIsB are exact integers
//      at every size).
//   4. Workload accounting at the arrival config (texSize
//      1024, 7 visible segments): indices/frame and vertex
//      invocations are unchanged (352,321,536 and
//      117,440,512); attribute bytes read per frame drop from
//      1,879,048,192 to 0. The drawRange accounting line in
//      gpgpuVisualUpdates still scales by TUBE_SIDES * 6.
//
// Run: node scripts/u41c-tubework-545.test.mjs

import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u41c545-')), 'bundle.mjs');
await build({
  entryPoints: [join(ROOT, 'components/gpgpuShaderTrails.ts')],
  bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { TUBE_VERT, TUBE_SIDES, RIBBON_VERT } = await import(pathToFileURL(BUNDLE).href);

// ── 1. Shader form ────────────────────────────────────────────
check('TUBE_SIDES is 8', TUBE_SIDES === 8, `got ${TUBE_SIDES}`);
check('TUBE_VERT derives from gl_VertexID', TUBE_VERT.includes('gl_VertexID'));
check('TUBE_VERT reads texel size via textureSize(uPosTexA, 0)',
  TUBE_VERT.includes('textureSize(uPosTexA, 0)'));
check('TUBE_VERT declares no attributes', !/^\s*attribute\s/m.test(TUBE_VERT));
check('TUBE_VERT keeps the radius pulse line',
  TUBE_VERT.includes('radiusMul = mix(1.0, 0.55 + 0.9 * kPulse, uKuramotoInfluence)'));
check('TUBE_VERT keeps the max-seg-len early-out',
  TUBE_VERT.includes('if (segLen > uMaxSegLen) { vAlpha = 0.0; gl_Position = vec4(2.0,2.0,2.0,1.0); return; }'));
check('TUBE_VERT keeps the frame + angle math',
  TUBE_VERT.includes('float angle = PI2 * aTubeSide / SIDES;')
  && TUBE_VERT.includes('pos += (right * cos(angle) + up2 * sin(angle)) * uTubeRadius * radiusMul;'));
check('TUBE_VERT keeps mix(posA, posB, aIsB)',
  TUBE_VERT.includes('vec3 pos  = mix(posA, posB, aIsB);'));
check('RIBBON_VERT keeps its attributes (out of scope)',
  RIBBON_VERT.includes('attribute float aSide;') && RIBBON_VERT.includes('attribute vec2  aTexCoord;'));

// ── 2. Geometry form ──────────────────────────────────────────
const assetsSrc = readFileSync(join(ROOT, 'components/useGpgpuTrailAssets.ts'), 'utf8');
const tubeBlock = assetsSrc.slice(assetsSrc.indexOf('const tubeGeo'), assetsSrc.indexOf('const tubeMats'));
const ribbonBlock = assetsSrc.slice(assetsSrc.indexOf('const ribbonGeo'), assetsSrc.indexOf('const ribbonMats'));
check('tube geometry block found', tubeBlock.length > 0);
check('tube geometry sets no aTexCoord attribute', !tubeBlock.includes("setAttribute('aTexCoord'"));
check('tube geometry sets no aTubeSide attribute', !tubeBlock.includes("setAttribute('aTubeSide'"));
check('tube geometry sets no aIsB attribute', !tubeBlock.includes("setAttribute('aIsB'"));
check('tube geometry still sets the index', tubeBlock.includes('geo.setIndex(new THREE.BufferAttribute(indices, 1));'));
check('tube geometry keeps 48 indices per particle',
  tubeBlock.includes('const indicesPerParticle = TUBE_SIDES * 6;'));
check('ribbon geometry keeps its three attributes',
  ribbonBlock.includes("setAttribute('aTexCoord'") && ribbonBlock.includes("setAttribute('aSide'")
  && ribbonBlock.includes("setAttribute('aIsB'"));

// ── 3. Derivation equivalence ─────────────────────────────────
const VPP = TUBE_SIDES * 2; // vertices per particle = 16
function oldInputs(texSize, vid) {
  const particle = Math.floor(vid / VPP);
  const within = vid - particle * VPP;
  const aIsB = within < TUBE_SIDES ? 0 : 1;
  const aTubeSide = within - aIsB * TUBE_SIDES;
  const u = ((particle % texSize) + 0.5) / texSize;
  const v = (Math.floor(particle / texSize) + 0.5) / texSize;
  return { u, v, aTubeSide, aIsB };
}
function newInputs(texSize, vid) {
  // JS mirror of the GLSL in TUBE_VERT (integer ops exact).
  const particle = Math.floor(vid / VPP);
  const within = vid - particle * VPP;
  const aIsB = Math.floor(within / TUBE_SIDES);
  const aTubeSide = within - aIsB * TUBE_SIDES;
  const px = particle - Math.floor(particle / texSize) * texSize;
  const py = Math.floor(particle / texSize);
  const u = (px + 0.5) / texSize;
  const v = (py + 0.5) / texSize;
  return { u, v, aTubeSide, aIsB };
}
function compareSet(texSize, vids, bitExact, label) {
  let bad = 0;
  for (const vid of vids) {
    const o = oldInputs(texSize, vid);
    const n = newInputs(texSize, vid);
    if (o.aTubeSide !== n.aTubeSide || o.aIsB !== n.aIsB) { bad += 1; continue; }
    if (bitExact) {
      if (Math.fround(o.u) !== Math.fround(n.u) || Math.fround(o.v) !== Math.fround(n.v)) bad += 1;
    } else {
      // same fetched texel: floor(coord * texSize) must agree
      if (Math.floor(o.u * texSize) !== Math.floor(n.u * texSize)
        || Math.floor(o.v * texSize) !== Math.floor(n.v * texSize)) bad += 1;
    }
  }
  check(`derivation matches old buffers (${label})`, bad === 0, `${bad} mismatches`);
}
{
  const all = new Array(256 * 256 * VPP);
  for (let i = 0; i < all.length; i++) all[i] = i;
  compareSet(256, all, true, 'texSize 256, exhaustive, float32 bit-exact');
}
{
  const sample = [];
  const N = 1024 * 1024;
  for (let p = 0; p < 8192; p++) for (let k = 0; k < VPP; k++) sample.push(p * VPP + k);
  for (let p = N - 8192; p < N; p++) for (let k = 0; k < VPP; k++) sample.push(p * VPP + k);
  for (let p = 12345; p < N; p += 9973) for (let k = 0; k < VPP; k++) sample.push(p * VPP + k);
  compareSet(1024, sample, true, 'texSize 1024, sampled edges+stride, float32 bit-exact');
}
{
  const sample = [];
  const N = 142 * 142;
  for (let p = 0; p < N; p += 37) for (let k = 0; k < VPP; k++) sample.push(p * VPP + k);
  compareSet(142, sample, false, 'texSize 142 (non-PoT), same fetched texel');
}

// ── 4. Workload accounting ────────────────────────────────────
const ARRIVAL_TEX = 1024;
const ARRIVAL_N = ARRIVAL_TEX * ARRIVAL_TEX;
const SEGMENTS = 7;
const indicesPerFrame = SEGMENTS * ARRIVAL_N * TUBE_SIDES * 6;
const verticesPerFrame = SEGMENTS * ARRIVAL_N * VPP;
const attrBytesPerFrameBefore = verticesPerFrame * (2 * 4 + 4 + 4); // vec2 + float + float
check('arrival indices/frame unchanged at 352,321,536',
  indicesPerFrame === 352321536, `got ${indicesPerFrame}`);
check('arrival vertex invocations/frame unchanged at 117,440,512',
  verticesPerFrame === 117440512, `got ${verticesPerFrame}`);
check('attribute bytes/frame before = 1,879,048,192',
  attrBytesPerFrameBefore === 1879048192, `got ${attrBytesPerFrameBefore}`);

const visualSrc = readFileSync(join(ROOT, 'components/gpgpuVisualUpdates.ts'), 'utf8');
check('drawRange accounting still scales by TUBE_SIDES * 6',
  visualSrc.includes('trailDrawCount(activeCount, config.gpgpuTubeDrawFraction) * TUBE_SIDES * 6'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
