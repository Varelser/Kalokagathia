// Design A, stage 1 — cross-frame cell-sort reuse control
// (lib/gpgpuSortReuse.ts). Pure decision logic only; the GL
// wiring in components/gpgpuSimulationPasses.ts resolves to
// these decisions.
//
// Pinned behaviour:
//  (a) Key off -> always build (stock).
//  (b) Cold state -> build; after a build, reuse while the
//      theoretical displacement bound stays under tau
//      (speedCap * age / cellSize < 0.03).
//  (c) The frame where the bound crosses tau builds again.
//  (d) Grid signature / texSize / pool-token change -> build.
//  (e) dt <= 0 -> build.
//  (f) Reuse never exceeds SORT_REUSE_MAX_FRAMES in a row.
//  (g) Unlimited max speed falls back to the hard ceiling
//      (350), which crosses tau within a frame at cell 10 ->
//      build every frame (stock) at 60 fps.
//  (h) Invalidation forces a build.
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 's6sortreuse-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `export { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse, effectiveSpeedCap, sortReuseRatio, SORT_REUSE_TAU, SORT_REUSE_MAX_FRAMES } from './lib/gpgpuSortReuse.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
try {
  const m = await import(pathToFileURL(BUNDLE).href);
  const { createSortReuseState, decideSortReuse, noteSortBuilt, noteSortReused, invalidateSortReuse, effectiveSpeedCap, sortReuseRatio, SORT_REUSE_TAU, SORT_REUSE_MAX_FRAMES } = m;
  const TEX = { tex: 1 };
  const POOL = { pool: 1 };
  const base = { enabled: true, gridSig: 'g1', texSize: 1024, posToken: POOL, dt: 1 / 60, maxSpeed: 10, cellSize: 10 };
  const fresh = () => { const st = createSortReuseState(); noteSortBuilt(st, TEX, 'g1', 1024, POOL); return st; };

  // (a) key off
  check('key off always builds', decideSortReuse(fresh(), { ...base, enabled: false }) === 'build');
  // (b)+(c) bound: ratio after 1 frame = 10*(1/60)/10 = 1.67% < 3% reuse;
  // after 2 frames = 3.33% >= 3% build.
  const st = fresh();
  check('frame 1 reuses (ratio 1.67%)', decideSortReuse(st, base) === 'reuse');
  noteSortReused(st, base.dt);
  check('frame 2 builds (ratio 3.33% >= tau)', decideSortReuse(st, base) === 'build');
  check('tau is 0.03', SORT_REUSE_TAU === 0.03);
  check('ratio formula', Math.abs(sortReuseRatio(1 / 60, 10, 10) - 1 / 60) < 1e-12);
  // (d) identity changes
  check('grid change builds', decideSortReuse(fresh(), { ...base, gridSig: 'g2' }) === 'build');
  check('texSize change builds', decideSortReuse(fresh(), { ...base, texSize: 2048 }) === 'build');
  check('pool token change builds', decideSortReuse(fresh(), { ...base, posToken: {} }) === 'build');
  // (e) dt
  check('dt 0 builds', decideSortReuse(fresh(), { ...base, dt: 0 }) === 'build');
  // (f) max frames: tiny dt keeps ratio ~0, frames cap still forces a build
  const stF = fresh();
  const tiny = { ...base, dt: 1e-9, maxSpeed: 1, cellSize: 10 };
  let buildsAt = -1;
  for (let i = 1; i <= SORT_REUSE_MAX_FRAMES + 2; i++) {
    if (decideSortReuse(stF, tiny) === 'build') { buildsAt = i; break; }
    noteSortReused(stF, tiny.dt);
  }
  check('max frames forces build', buildsAt === SORT_REUSE_MAX_FRAMES + 1, `buildsAt=${buildsAt}`);
  // (g) unlimited speed -> hard ceiling
  check('cap fallback is 350', effectiveSpeedCap(0) === 350 && effectiveSpeedCap(500) === 350 && effectiveSpeedCap(10) === 10);
  check('unlimited speed builds at 60fps/cell10', decideSortReuse(fresh(), { ...base, maxSpeed: 0 }) === 'build');
  // (h) invalidation
  const stI = fresh();
  invalidateSortReuse(stI);
  check('invalidated state builds', decideSortReuse(stI, base) === 'build');
  // cold state
  check('cold state builds', decideSortReuse(createSortReuseState(), base) === 'build');
} finally {
  try { unlinkSync(BUNDLE); } catch { /* already gone */ }
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
