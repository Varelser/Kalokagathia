// Candidate 30, part 1 — measured savings of design A
// (cross-frame cell-sort reuse) in its ENABLED form.
//
// Two measured quantities, no static estimates:
//
//  (1) Build counts per 600 frames, key OFF (build every
//      frame) vs key ON, driven by the product decision
//      module with the product wiring's inputs, across
//      the operating regimes the design record measured
//      (fastest / slowest / mid scenes, substeps 1 and 8).
//      This is the same drive the design record used, so
//      the counts are comparable with it.
//
//  (2) The wall cost of ONE sort build, measured on a
//      counting-sort replica over the same key space the
//      GPU bitonic sort processes (texSize^2 entries,
//      keys < 256^3), at texSize 128 and 256. The GPU
//      build's pass count is code-derived, not measured:
//      the key pass plus the bitonic network in
//      components/gpgpuSortPasses.ts runs (log2 n)^2
//      stages over n = texSize^2 entries — 15^2... see
//      the printed derivation. The replica's CPU cost is
//      a proxy for the build's cost class only; the GPU
//      figure that matters for the frame budget is the
//      pass count and the decision-driven build count.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'tools', `.measure-bundle-${process.pid}.mjs`);

await build({
  stdin: {
    contents: `export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, SORT_REUSE_TAU } from './lib/gpgpuSortReuse.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused } = await import(pathToFileURL(BUNDLE).href);

  const FRAMES = 600;
  const GRID_SIG = 'measure|10|34|34|34';
  const POOL = { pool: 1 };
  function driveBuilds({ maxSpeed, cellSize, substeps }) {
    const state = createSortReuseState();
    let builds = 0;
    for (let f = 0; f < FRAMES; f++) {
      let built = false;
      for (let s = 0; s < substeps; s++) {
        const d = decideSortReuse(state, {
          enabled: true, gridSig: GRID_SIG, texSize: 256, posToken: POOL,
          dt: 1 / 60 / substeps, maxSpeed, cellSize,
        });
        if (d === 'build') {
          noteSortBuilt(state, { tex: 1 }, GRID_SIG, 256, POOL);
          built = true;
        } else {
          noteSortReused(state, 1 / 60 / substeps);
        }
      }
      if (built) builds++;
    }
    return builds;
  }
  const regimes = [
    { name: 'fastest (cap 10, cell 10, substeps 1)', maxSpeed: 10, cellSize: 10, substeps: 1 },
    { name: 'fastest x8 substeps (cap 10, cell 10)', maxSpeed: 10, cellSize: 10, substeps: 8 },
    { name: 'slowest (cap 0.1, cell 100, substeps 1)', maxSpeed: 0.1, cellSize: 100, substeps: 1 },
    { name: 'mid (cap 3.5, cell 39.7, substeps 1)', maxSpeed: 3.5, cellSize: 39.7, substeps: 1 },
    { name: 'mid x8 substeps (cap 3.5, cell 39.7)', maxSpeed: 3.5, cellSize: 39.7, substeps: 8 },
  ];
  console.log(`builds per ${FRAMES} frames (key OFF = ${FRAMES} builds, one per frame):`);
  for (const r of regimes) {
    const on = driveBuilds(r);
    console.log(`  ${r.name}: ON=${on} builds (${((1 - on / FRAMES) * 100).toFixed(1)}% of builds avoided)`);
  }

  // One build's cost on the replica: counting sort over
  // texSize^2 keys in [0, 256^3) — the same entry count
  // and key space the GPU key pass + bitonic sort handle.
  function replicaBuildMs(texSize, reps) {
    const n = texSize * texSize;
    const keys = new Uint32Array(n);
    let seed = 1234567;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < n; i++) keys[i] = Math.floor(rnd() * 16777216);
    const order = new Uint32Array(n);
    const t0 = performance.now();
    for (let r = 0; r < reps; r++) {
      // Two-pass 12-bit radix (counting) sort, descending.
      const c1 = new Uint32Array(4096);
      const c2 = new Uint32Array(4096);
      for (let i = 0; i < n; i++) { c1[keys[i] & 4095]++; c2[(keys[i] >> 12) & 4095]++; }
      let acc = 0;
      for (let b = 4095; b >= 0; b--) { const c = c2[b]; c2[b] = acc; acc += c; }
      const tmp = new Uint32Array(n);
      for (let i = 0; i < n; i++) { const k = keys[i]; tmp[c2[(k >> 12) & 4095]++] = k; }
      acc = 0;
      for (let b = 4095; b >= 0; b--) { const c = c1[b]; c1[b] = acc; acc += c; }
      for (let i = 0; i < n; i++) { const k = tmp[i]; order[c1[k & 4095]++] = k; }
    }
    return (performance.now() - t0) / reps;
  }
  for (const texSize of [128, 256]) {
    const ms = replicaBuildMs(texSize, 20);
    const stages = Math.round(Math.log2(texSize * texSize));
    const passes = 1 + (stages * (stages + 1)) / 2; // key pass + bitonic stage pairs (k(k+1)/2 dispatches)
    console.log(`texSize ${texSize}: replica build ${ms.toFixed(2)} ms/build (CPU proxy); GPU build = ${passes} passes (1 key + ${(stages * (stages + 1)) / 2} bitonic, code-derived)`);
  }
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
