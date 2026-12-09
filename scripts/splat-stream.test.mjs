// SPLAT-S5 dedicated test: the Streamed SOG reader
// (lib/gaussianSplatStream.ts) — index validation against
// the PlayCanvas format specification, level selection,
// chunk decoding and run slicing against a real
// splat-transform-produced dataset, display assembly with
// the budget discipline, chunk-failure isolation, and the
// session's progressive publishing into the splat store.
// WebP pixels are injected by sha256 of the file bytes
// (pre-dumped with Pillow), as in the S2 test.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const FIX = join(here, 'fixtures', 'streamed');
// One build with splitting, so the stream module and this
// test share a single splat-columns store instance.
const outdir = mkdtempSync(join(tmpdir(), 'splatstream-'));
await build({
  entryPoints: [
    join(root, 'lib/gaussianSplatStream.ts'),
    join(root, 'lib/gpgpuSplatColumns.ts'),
  ],
  bundle: true, format: 'esm', platform: 'node', outdir,
  splitting: true, logLevel: 'silent',
});
const M = await import(join(outdir, 'gaussianSplatStream.js'));
const C = await import(join(outdir, 'gpgpuSplatColumns.js'));

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
};
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

/* ---------- fixture access ---------- */
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const pixelByHash = new Map();
for (const dir of ['0_0', '0_1', '0_2', '1_0', '1_1', 'env']) {
  const dump = JSON.parse(readFileSync(join(FIX, `pixels-${dir}.json`), 'utf8'));
  for (const [name, img] of Object.entries(dump.images)) {
    const bytes = readFileSync(join(FIX, 'scene', dir, name));
    pixelByHash.set(sha256(bytes), {
      width: img.width, height: img.height,
      data: new Uint8ClampedArray(img.data),
    });
  }
}
const injectedDecoder = async (bytes) => pixelByHash.get(sha256(bytes)) ?? null;
const readSceneFile = async (rel) => {
  try { return new Uint8Array(readFileSync(join(FIX, 'scene', rel))); } catch { return null; }
};
const readChunkChannels = async (dir) => {
  const metaText = readFileSync(join(FIX, 'scene', dir, 'meta.json'), 'utf8');
  return M.decodeStreamedChunk(metaText, async (name) => {
    try { return new Uint8Array(readFileSync(join(FIX, 'scene', dir, name))); } catch { return null; }
  }, injectedDecoder);
};

const metaText = readFileSync(join(FIX, 'scene', 'lod-meta.json'), 'utf8');
const index = M.parseStreamedSogIndex(metaText);

/* ---------- (a) index validation ---------- */
check('a: the generated dataset index parses', !!index);
check('a: version / levels / counts / total',
  index.version === 1 && index.lodLevels === 2 &&
  index.counts.join(',') === '3000,1500' && index.totalCount === 4500);
check('a: 8 leaves, environment path, 5 chunk files',
  index.leaves.length === 8 && index.environment === 'env/meta.json' &&
  index.filenames.length === 5);
check('a: leaf 0 runs address chunk 0 (377 @ L0) and chunk 1 (185 @ L1)',
  index.leaves[0].runs[0].file === 0 && index.leaves[0].runs[0].count === 377 &&
  index.leaves[0].runs[1].file === 1 && index.leaves[0].runs[1].count === 185);

const specExample = JSON.stringify({
  version: 1, count: 1500000, counts: [1000000, 500000], lodLevels: 2,
  environment: 'env/meta.json',
  filenames: ['0_0/meta.json', '1_0/meta.json'],
  tree: {
    bound: { min: [-10, 0, -10], max: [10, 5, 10] },
    children: [
      { bound: { min: [-10, 0, -10], max: [0.5, 5, 10] },
        lods: { '0': { file: 0, offset: 0, count: 600000 }, '1': { file: 1, offset: 0, count: 300000 } } },
      { bound: { min: [0.5, 0, -10], max: [10, 4.5, 10] },
        lods: { '0': { file: 0, offset: 600000, count: 400000 }, '1': { file: 1, offset: 300000, count: 200000 } } },
    ],
  },
});
check('a: the specification example parses', !!M.parseStreamedSogIndex(specExample));
const mutate = (fn) => {
  const obj = JSON.parse(specExample);
  fn(obj);
  return JSON.stringify(obj);
};
check('a: version 2 is rejected', !M.parseStreamedSogIndex(mutate((o) => { o.version = 2; })));
check('a: counts not summing to count is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.count = 42; })));
check('a: counts length mismatch is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.counts = [1000000]; o.count = 1000000; })));
check('a: run sums off the declared counts are rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.tree.children[0].lods['0'].count = 599999; })));
check('a: an interior node with one child is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.tree.children = [o.tree.children[0]]; })));
check('a: a node with both children and lods is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.tree.children[0].children = []; })));
check('a: a run addressing a missing file is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.tree.children[0].lods['0'].file = 7; })));
check('a: an escaping filename is rejected',
  !M.parseStreamedSogIndex(mutate((o) => { o.filenames = ['../evil/meta.json', '1_0/meta.json']; })));
check('a: a declared total over the retained hard cap is rejected',
  !M.parseStreamedSogIndex(mutate((o) => {
    o.counts = [9000000, 500000]; o.count = 9500000;
    o.tree.children[0].lods['0'].count = 5000000;
    o.tree.children[1].lods['0'].count = 4000000;
  })));
check('a: a missing version is accepted as the pre-release form',
  !!M.parseStreamedSogIndex(mutate((o) => { delete o.version; })));
check('a: the retained hard cap is 5x the single-file cap (design-sheet derivation)',
  M.STREAMED_RETAINED_HARD_CAP === 5 * 1048576);
check('a: failure classification distinguishes a cap stop from a corrupt index',
  M.parseStreamedSogIndexFailure(specExample) === null &&
  M.parseStreamedSogIndexFailure(mutate((o) => {
    o.counts = [9000000, 500000]; o.count = 9500000;
    o.tree.children[0].lods['0'].count = 5000000;
    o.tree.children[1].lods['0'].count = 4000000;
  })) === 'retained-cap' &&
  M.parseStreamedSogIndexFailure('not json') === 'invalid' &&
  M.parseStreamedSogIndexFailure(mutate((o) => { o.version = 2; })) === 'invalid');

/* ---------- (b) URL resolution ---------- */
check('b: chunk paths resolve against the index URL',
  M.resolveStreamedUrl('https://example.com/a/b/lod-meta.json', '0_0/meta.json') ===
  'https://example.com/a/b/0_0/meta.json');
check('b: nested chunk image paths resolve against the chunk URL',
  M.resolveStreamedUrl('https://example.com/a/b/0_0/meta.json', 'means_l.webp') ===
  'https://example.com/a/b/0_0/means_l.webp');

/* ---------- (c) level selection ---------- */
const nearLevels = M.selectStreamedLevels(index, [0, 0, 0], 1);
check('c: leaves at the camera use level 0',
  nearLevels[0] === 0 && nearLevels[1] === 0);
const farLevels = M.selectStreamedLevels(index, [500, 0, 0], 1);
check('c: from far away every leaf uses the coarsest level',
  [...farLevels].every((l) => l === 1));
const scaledLevels = M.selectStreamedLevels(index, [0, 0, 0], 0.001);
check('c: a small distance factor coarsens even nearby leaves',
  [...scaledLevels].every((l) => l === 1));

/* ---------- (d) chunk decode + run slicing ---------- */
const chunkDirs = ['0_0', '1_0', '0_1', '1_1', '0_2']; // filenames order
const chunks = [];
for (const dir of chunkDirs) chunks.push(await readChunkChannels(dir));
const envChannels = await readChunkChannels('env');
check('d: all five chunks and the environment decode',
  chunks.every((c) => !!c) && !!envChannels);
check('d: chunk counts match the index runs (1120 / 1128 / 1127 / 372 / 753, env 200)',
  chunks[0].count === 1120 && chunks[1].count === 1128 && chunks[2].count === 1127 &&
  chunks[3].count === 372 && chunks[4].count === 753 && envChannels.count === 200);
check('d: decoded positions are finite',
  [...chunks[0].positions.slice(0, 99)].every(Number.isFinite));

/* ---------- (e) display assembly ---------- */
const desired0 = new Uint8Array(8).fill(0);
const full = M.buildStreamedDisplayChannels(index, desired0, chunks, envChannels, 10_000_000, [0, 0, 0]);
check('e: full display = environment (200) + level 0 (3000)',
  !!full && full.count === 3200 && [...full.levelsUsed].every((l) => l === 0));
check('e: environment splats lead the display (first splat on the r=60 shell)',
  near(Math.hypot(full.channels.positions[0], full.channels.positions[1], full.channels.positions[2]), 60, 3));

const onlyFirst = M.buildStreamedDisplayChannels(
  index, desired0, [chunks[0], null, null, null, null], null, 10_000_000, [0, 0, 0]);
check('e: with only chunk 0 arrived, exactly its 1120 splats display',
  !!onlyFirst && onlyFirst.count === 1120 &&
  onlyFirst.levelsUsed[0] === 0 && onlyFirst.levelsUsed[3] === -1);

const partial = [...chunks];
partial[0] = null; // chunk 0_0 fails: its leaves fall back to level 1 (chunk 1_0)
const fallback = M.buildStreamedDisplayChannels(index, desired0, partial, envChannels, 10_000_000, [0, 0, 0]);
check('e: a failed chunk only removes its own runs (leaves fall back a level)',
  !!fallback && fallback.levelsUsed[0] === 1 && fallback.levelsUsed[6] === 0 &&
  fallback.count === 200 + (185 + 193 + 189) + (380 + 367 + 380) + (370 + 383));

const budgeted = M.buildStreamedDisplayChannels(index, desired0, chunks, envChannels, 1000, [0, 0, 0]);
check('e: the budget demotes then drops until the display fits (env always kept)',
  !!budgeted && budgeted.count <= 1000 && budgeted.count > 200);
check('e: budget pressure demotes before dropping, and drops hit the far cluster first',
  budgeted.levelsUsed[0] === 1 && budgeted.levelsUsed[7] === -1);
check('e: the budget constraint is reported, never silent',
  budgeted.budgetConstrained === true && full.budgetConstrained === false);

/* ---------- (f) session end to end ---------- */
const fetcher = {
  fetchText: async (url) => {
    const rel = url.replace('fixture://scene/', '');
    const bytes = await readSceneFile(rel);
    return bytes ? new TextDecoder().decode(bytes) : null;
  },
  fetchBytes: async (url) => readSceneFile(url.replace('fixture://scene/', '')),
  decodeImage: injectedDecoder,
};
const waitFor = async (cond, ms = 15000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return cond();
};

let published = -1;
const session = M.startStreamedSplatSession({
  url: 'fixture://scene/lod-meta.json',
  budget: 10_000_000,
  fetcher,
  onPublish: (count) => { published = count; },
});
check('f: session starts and registers as active', M.streamedSplatSessionActive());
const loaded = await session.load();
check('f: index load succeeds', loaded === true);
check('f: progressive publishing reaches env + the near-level selection',
  await waitFor(() => published >= 1700));
session.updateCamera([500, 0, 0]);
check('f: moving far away republishes at the coarse level (1700)',
  await waitFor(() => published === 1700));
check('f: the store holds the published set',
  !!C.getSplatColumns() && C.getSplatColumns().count === published);
M.destroyStreamedSplatSession();
check('f: destroy clears the active session', !M.streamedSplatSessionActive());

let errorReason = null;
const bad = M.startStreamedSplatSession({
  url: 'fixture://scene/missing/lod-meta.json',
  budget: 1000,
  fetcher,
  onError: (reason) => { errorReason = reason; },
});
check('f: an unreadable index reports through onError', (await bad.load()) === false && errorReason === 'unreadable');
M.destroyStreamedSplatSession();

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
