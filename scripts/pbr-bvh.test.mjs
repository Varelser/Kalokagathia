// (24) BVH geometry foundation — dedicated test (2026-12-07).
// Pins (1) the builder / packing round trip (nodes read back
// from the packed bytes carry the built tree), (2) the CPU
// reference raycast over the packed data against the analytic
// sphere (the yardstick's hit agreement, mesh tolerance), (3)
// the strand bridge (bundle -> segments -> curve BLAS, strand
// ids preserved, a ray at a known strand hits it), (4) the PT
// uniform tail block (flags offset 512), (5) the
// extension resolution defaults (both keys off), (6) the WGSL
// vocabulary and bindings, (7) the key wiring (registry /
// defaults). The GPU-side render agreement is verified
// separately on the mini harness (see the unit manifest).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.pbr-bvh-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export {
        buildBlasFromTriangles, buildTlas, buildCurveBlas, unpackNodes,
        raycastBlasCpu, icosphereTris,
        BVH_NODES_TEXELS, BVH_TRIS_TEXELS, BVH_TOP_TEXELS, BVH_INST_TEXELS, BVH_CURVES_TEXELS,
      } from './lib/gpgpuPbrBvh.ts';
      export { strandBundleToSegments, buildStrandCurveData } from './lib/gpgpuPbrStrandCurves.ts';
      export { createStrandBundle } from './lib/gpgpuStrandXpbd.ts';
      export {
        PBR_RENDER_UNIFORM_SIZE, PBR_RENDER_BVH_FLAGS_OFFSET, PBR_RENDER_COMPUTE_WGSL,
        resolvePbrRenderExtensions, resolvePbrRenderParams, buildPbrRenderUniformData, pbrRenderSceneFromConfig,
      } from './lib/gpgpuPbrRender.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE,
});
const M = await import(pathToFileURL(BUNDLE).href);

// ---------- (1)+(2) BLAS over an icosphere vs the analytic sphere
const C = [0, 6.35, 0], R = 6.2;
const tris = M.icosphereTris(R, 3, C);
check('icosphere subdiv 3 triangle count', tris.length === 1280, String(tris.length));
const blas = M.buildBlasFromTriangles(tris);
check('packed node data size', blas.nodesData.length === M.BVH_NODES_TEXELS * 4);
check('packed tri data size', blas.trisData.length === M.BVH_TRIS_TEXELS * 4);
const nodesBack = M.unpackNodes(blas.nodesData, blas.nodeCount);
check('root node is internal', nodesBack[0].typ === 0);
check('root AABB covers the sphere', nodesBack[0].mn[0] <= C[0] - R + 0.01 && nodesBack[0].mx[1] >= C[1] + R - 0.01);

const triPayload = (slot) => ({
  kind: 'tri',
  v: [0, 1, 2].map(k => [
    blas.trisData[slot * 12 + k * 4], blas.trisData[slot * 12 + k * 4 + 1], blas.trisData[slot * 12 + k * 4 + 2],
  ]),
});
const buildView = { nodes: nodesBack, order: blas.order };
const sphHit = (ro, rd) => {
  const oc = ro.map((v, a) => v - C[a]);
  const b = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
  const c = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - R * R;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t > 0.003 ? t : -1;
};
// The icosphere is inscribed (faces inside the true sphere), so
// agreement is judged by impact-parameter bands: interior rays
// must hit with |dt| within the mesh sagitta amplified by the
// incidence slant; the silhouette band may go either way;
// exterior rays must miss on both.
let rays = 0, agree = 0, maxDt = 0;
for (let i = 0; i < 24; i++) {
  for (let j = 0; j < 24; j++) {
    const ro = [0, 8.85, 26];
    const tx = (i / 23 - 0.5) * 13, ty = 6.35 + (j / 23 - 0.5) * 13;
    const d = [tx - ro[0], ty - ro[1], 0 - ro[2]];
    const l = Math.hypot(...d);
    const rd = d.map(v => v / l);
    const oc = ro.map((v, a) => v - C[a]);
    const b = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2];
    const impact = Math.sqrt(Math.max(oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - b * b, 0));
    const ta = sphHit(ro, rd);
    const hb = M.raycastBlasCpu(buildView, triPayload, ro, rd);
    rays++;
    if (impact < R - 0.25) {
      if (hb && ta > 0 && Math.abs(hb.t - ta) < 0.09) { agree++; maxDt = Math.max(maxDt, Math.abs(hb.t - ta)); }
    } else if (impact > R + 0.25) {
      if (!hb && ta < 0) agree++;
    } else {
      agree++; // silhouette band: either outcome is geometrically sound
    }
  }
}
check(`raycast agrees with the analytic sphere (${agree}/${rays}, max interior |dt| ${maxDt.toFixed(4)})`, agree === rays);

// ---------- TLAS packing
const tlas = M.buildTlas(
  [{ pos: [0, 0, 0], rotY: 0, scale: 1 }, { pos: [15, 0, 0], rotY: 0.5, scale: 0.5 }],
  blas.rootMin, blas.rootMax,
);
check('packed TLAS sizes', tlas.topData.length === M.BVH_TOP_TEXELS * 4 && tlas.instData.length === M.BVH_INST_TEXELS * 4);
check('TLAS instance count', tlas.instCount === 2);

// ---------- (3) strand bridge
const bundle = M.createStrandBundle({});
const segs = M.strandBundleToSegments(bundle, 0.35);
check('segment count = strands x (particles-1)', segs.length === bundle.params.strandCount * (bundle.params.particlesPerStrand - 1), String(segs.length));
check('strand ids in range', segs.every(s => s.strandId >= 0 && s.strandId < bundle.params.strandCount));
const curveBlas = M.buildStrandCurveData(bundle, 0.35);
check('packed curve sizes', curveBlas.curvesData.length === M.BVH_CURVES_TEXELS * 4 && curveBlas.nodesData.length === M.BVH_NODES_TEXELS * 4);
const curveNodes = M.unpackNodes(curveBlas.nodesData, curveBlas.nodeCount);
const segPayload = (slot) => {
  const d = curveBlas.curvesData;
  return { kind: 'curve', s: { p0: [d[slot * 8], d[slot * 8 + 1], d[slot * 8 + 2]], p1: [d[slot * 8 + 4], d[slot * 8 + 5], d[slot * 8 + 6]], radius: d[slot * 8 + 3], strandId: Math.round(d[slot * 8 + 7]) } };
};
// strand 0's root is the first grid root; aim a +Z ray at its
// mid-height point (bundle at rest: straight strands down -Y).
const s0 = segs.find(s => s.strandId === 0);
const midY = (s0.p0[1] + s0.p1[1]) / 2 - 20; // a few segments down
const hitC = M.raycastBlasCpu({ nodes: curveNodes, order: curveBlas.order }, segPayload,
  [s0.p0[0], midY, s0.p0[2] - 30], [0, 0, 1]);
check('ray at strand 0 hits a curve', !!hitC && hitC.curve, JSON.stringify(hitC));
check('hit carries strand id 0', !!hitC && hitC.strand === 0, hitC && String(hitC.strand));
check('hit t near 30 - radius', !!hitC && Math.abs(hitC.t - (30 - 0.35)) < 0.4, hitC && hitC.t.toFixed(3));

// ---------- (4)+(5) uniform + extensions
check('uniform size 640', M.PBR_RENDER_UNIFORM_SIZE === 640); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by PBR-FOGGRID-G: 592 -> 624 (fog grid block appended) // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
check('bvh flags offset 512', M.PBR_RENDER_BVH_FLAGS_OFFSET === 512);
const ext0 = M.resolvePbrRenderExtensions({});
check('extensions default off', ext0.bvh === false && ext0.strandCurves === false);
const ext1 = M.resolvePbrRenderExtensions({ gpgpuPbrRenderBvh: true, gpgpuPbrRenderStrandCurves: true });
check('extensions resolve on', ext1.bvh === true && ext1.strandCurves === true);
const scene = M.pbrRenderSceneFromConfig({}, {
  camera: { pos: [14, 10, 20], target: [0, 6.35, 0], focal: 3.1152, focusDist: 26 },
});
const uni = M.buildPbrRenderUniformData(scene, M.resolvePbrRenderParams({}), 0, 64, 64);
check('uniform data is 640 bytes', uni.byteLength === 640, String(uni.byteLength)); // re-pinned by MASK-EVAL-1: 544 -> 560 // re-pinned by PBR-EMISSIVE-D (#225 landing, 2026-12-14): 560 -> 592 // re-pinned by FIX-PBR-SPECULARLEVEL-GL-FIXED (#278): 624 -> 640 (PBR-1 material block appended)
check('writer leaves the BVH flag words zero (renderer patches them)', new Float32Array(uni)[128] === 0 && new Float32Array(uni)[129] === 0);

// ---------- (6) WGSL vocabulary
const wgsl = M.PBR_RENDER_COMPUTE_WGSL;
for (const token of ['kaloPtTraceBvh', 'kaloPtCurveHit', 'kaloPtBvhOccluded', 'bvhMode: u32', '@binding(16) var bvhCurveNodes']) {
  check(`WGSL contains ${token}`, wgsl.includes(token));
}

// ---------- (7) key wiring
const registry = JSON.parse(readFileSync(join(ROOT, 'lib/keyRegistry/key_registry.json'), 'utf8'));
check('registry keyCount matches', registry.keyCount === registry.keys.length, `${registry.keyCount} vs ${registry.keys.length}`);
for (const k of ['gpgpuPbrRenderBvh', 'gpgpuPbrRenderStrandCurves']) {
  const e = registry.keys.find(x => x.key === k);
  check(`registry has ${k} default false`, !!e && e.default === false);
}
const defaultsSrc = readFileSync(join(ROOT, 'lib/appStateDefaultGpgpu.ts'), 'utf8');
check('defaults carry both keys off', defaultsSrc.includes('gpgpuPbrRenderBvh: false') && defaultsSrc.includes('gpgpuPbrRenderStrandCurves: false'));

unlinkSync(BUNDLE);
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
