// Foundation Ki-12 (wedge, UI stage) — the product-side
// pieces behind the Wedge section in the Play tab: frame
// pixel statistics, the definition -> cells -> normalized
// config chain over the AI catalog, the queue's failure
// isolation, and the snapshot-diff extension that lets wedge
// axis keys appear in comparisons. The React section itself
// and the live deterministic render are covered by the
// product build and the real-machine gate.
// Design: foundation-impl/ki12-wedge/README.md (integration
// points 1/2/4), PLACEMENT_SHEETS_DRAFT.md sheet 6.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage-wedge-ui-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { normalizeConfig } from './lib/appStateConfigNormalization.ts';
      export { AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
      export { generateCells, buildCellConfig, WedgeQueue } from './lib/wedge.ts';
      export { computeFrameStats } from './lib/wedgeFrameStats.ts';
      export { getSnapshotDiff, setWedgeDiffFields } from './components/controlPanelProjectIOSnapshotDiff.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// --- 1. Frame statistics over synthetic pixels ---
// 2 pixels: white (255,255,255) and black (0,0,0).
const stats = M.computeFrameStats(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]));
check('stats: lumMean of white+black is 0.5', stats.lumMean === 0.5, `got ${stats.lumMean}`);
check('stats: lumBright counts only the white pixel', stats.lumBright === 0.5);
check('stats: channel means are 0.5', stats.meanR === 0.5 && stats.meanG === 0.5 && stats.meanB === 0.5);
check('stats: empty input is all zeros', M.computeFrameStats(new Uint8ClampedArray(0)).lumMean === 0);

// --- 2. Definition -> cells -> normalized config ---
const def = { baseSeed: 1, axes: [{ key: 'opacity', values: [0.5, 2] }, { key: 'gpgpuAttrDebuggerEnabled', values: [true] }] };
const cells = M.generateCells(def, M.AI_SPEC_BY_KEY);
check('cells: 2x1 cross product gives 2 cells', cells.length === 2);
check('cells: out-of-range value is clamped by catalog validation (2 -> 1)', cells[1].values.opacity === 1, `got ${cells[1].values.opacity}`);
const cellConfig = M.normalizeConfig(M.buildCellConfig({ ...M.DEFAULT_CONFIG }, cells[0]));
check('config: cell patch lands through normalizeConfig', cellConfig.opacity === 0.5 && cellConfig.gpgpuAttrDebuggerEnabled === true);
check('config: untouched keys keep their defaults', cellConfig.baseSize === M.DEFAULT_CONFIG.baseSize);
let enumRejected = false;
try {
  M.generateCells({ baseSeed: 1, axes: [{ key: 'postToneMapping', values: ['not-a-real-value'] }] }, M.AI_SPEC_BY_KEY);
} catch { enumRejected = true; }
check('cells: an out-of-catalog enum value is rejected', enumRejected);

// --- 3. Queue failure isolation + retry ---
const queue = new M.WedgeQueue(cells, async (cell) => {
  if (cell.index === 0) throw new Error('synthetic failure');
  return { lumMean: 0.25 };
});
const snap1 = await queue.start();
check('queue: a failing cell is isolated and the rest finish', snap1.state === 'finished' && snap1.done === 1 && snap1.failed === 1,
  JSON.stringify({ state: snap1.state, done: snap1.done, failed: snap1.failed }));
check('queue: retryFailed requeues only the failures', queue.retryFailed() === 1 && queue.snapshot().pending === 1);

// --- 4. Snapshot diff extension (wedge axis keys) ---
const base = { ...M.DEFAULT_CONFIG };
const changed = { ...M.DEFAULT_CONFIG, opacity: 0.25, baseSize: 9 };
M.setWedgeDiffFields([]);
const legacy = M.getSnapshotDiff(changed, base);
check('diff: without registration the axis key stays invisible (legacy behaviour)',
  legacy.highlights.every((h) => h.label !== 'Opacity') && legacy.total === 1, `total=${legacy.total}`);
M.setWedgeDiffFields([{ key: 'opacity', label: 'Opacity' }]);
const extended = M.getSnapshotDiff(changed, base);
check('diff: a registered axis key appears in the diff', extended.total === 2 && extended.highlights.some((h) => h.label === 'Opacity'));
check('diff: wedge highlights are listed before the fixed fields', extended.highlights[0]?.label === 'Opacity');
M.setWedgeDiffFields([]);
check('diff: clearing the registration restores legacy behaviour', M.getSnapshotDiff(changed, base).total === 1);

console.log(failures === 0 ? '\nALL PASS (stage-wedge-ui)' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
