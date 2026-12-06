// DIAG-GS03-LINEAGE-RAW — GS-03 column 66 premise (v):
// the raw lineage reading port.
//
// captureLineageStats returns summaries only (cohort
// populations, snapshotMean, parentIndexMax, generationMax);
// the per-child parent correspondence — which parent each
// recorded child names — cannot be recovered from them, so
// registration item (v) (parentId, exact match for every
// child) could only be read through summary constraints.
// This unit adds the diagnostic-only raw port:
// extractLineageRecords (lib/auxLineageStats.ts, pure)
// returns the recorded texels one by one, raw, and the
// diag hook's captureLineageRaw
// (components/sceneGpgpuSystem.tsx) reads the same three
// levels' lineage targets through it. Read-only: nothing
// feeds back into the simulation and no product behaviour
// changes (the hook entry is only ever invoked by
// measurement scripts).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.diag-gs03-lineage-raw-bundle-${process.pid}.mjs`);

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-12;

await build({
  stdin: {
    contents: `
      export { extractLineageRecords, summarizeLineageTexels } from './lib/auxLineageStats.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { extractLineageRecords, summarizeLineageTexels } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// Texel builders. Lineage texel: [parentIndex, snapshot,
// cohortKey, generation] (.r/.g/.b/.a; .g and .b are the
// / 255 encoded forms). Position texel: only .y matters
// (active iff y > -9000; the park form is y = -9999).
const lin = (parent, snap, key, gen) => [parent, snap, key, gen];
const pos = (y) => [0, y, 0, 0];
const flat = (texels) => texels.flat();

{
  // Per-texel correspondence: distinct parent indices,
  // generations 1 and 2, encoded snapshot / cohort values
  // delivered as float32. Unrecorded (generation 0) and
  // parked texels must not appear.
  const lineageTexels = [];
  const posTexels = [];
  for (let i = 0; i < 16; i++) {
    lineageTexels.push(lin(1000 + i * 13, (i % 3 + 1) / 255, (i % 2 + 1) / 255, i % 3 === 0 ? 0 : (i % 2) + 1));
    posTexels.push(pos(i === 5 ? -9999 : 0));
  }
  const lineage = new Float32Array(flat(lineageTexels));
  const positions = new Float32Array(flat(posTexels));
  const r = extractLineageRecords(lineage, positions, 4);
  const expectedIdx = [];
  for (let i = 0; i < 16; i++) {
    if (i === 5) continue; // parked
    if (i % 3 === 0) continue; // generation 0: unrecorded
    expectedIdx.push(i);
  }
  let exact = r.records.length === expectedIdx.length
    && r.recordedCount === expectedIdx.length && r.activeCount === 15;
  for (let j = 0; j < expectedIdx.length && exact; j++) {
    const i = expectedIdx[j];
    const rec = r.records[j];
    exact = rec.index === i
      && rec.parentIndex === 1000 + i * 13
      && rec.snapshot === Math.fround((i % 3 + 1) / 255)
      && rec.cohortKey === Math.fround((i % 2 + 1) / 255)
      && rec.generation === (i % 2) + 1;
  }
  check('raw port: per-texel parent correspondence is returned exactly, in index order', exact,
    JSON.stringify(r.records.slice(0, 3)));
}

{
  // The port and the summary are two readings of the same
  // yardsticks: every aggregate the summary reports must
  // be reproducible from the records.
  const lineageTexels = [];
  const posTexels = [];
  for (let i = 0; i < 16; i++) {
    lineageTexels.push(lin((i * 37) % 11, (i % 4) / 255, (i % 3) / 255, (i % 5 === 4) ? 0 : (i % 2) + 1));
    posTexels.push(pos(i === 9 ? -9999 : 0));
  }
  const lineage = new Float32Array(flat(lineageTexels));
  const positions = new Float32Array(flat(posTexels));
  const r = extractLineageRecords(lineage, positions, 4);
  const s = summarizeLineageTexels(lineage, positions, 4);
  let ok = r.activeCount === s.activeCount && r.recordedCount === s.recordedCount
    && r.records.length === s.recordedCount;
  let parentMax = -1;
  let genMax = 0;
  let snapSum = 0;
  const cohortCounts = new Map();
  for (const rec of r.records) {
    if (rec.parentIndex > parentMax) parentMax = rec.parentIndex;
    if (rec.generation > genMax) genMax = rec.generation;
    snapSum += rec.snapshot;
    cohortCounts.set(rec.cohortKey, (cohortCounts.get(rec.cohortKey) ?? 0) + 1);
  }
  ok = ok && parentMax === s.parentIndexMax && genMax === s.generationMax
    && near(snapSum / r.recordedCount, s.snapshotMean)
    && cohortCounts.size === s.cohortKinds;
  for (const c of s.cohorts) {
    if (cohortCounts.get(c.key) !== c.count) ok = false;
  }
  check('raw port: records reproduce every summary aggregate (counts, max, mean, cohorts)', ok,
    JSON.stringify({ r: { recorded: r.recordedCount }, s: { recorded: s.recordedCount } }));
}

{
  // Guards (the GS-19 yardsticks): a non-finite generation
  // is not recorded; a short array reads only the texels
  // fully present in both arrays.
  const r1 = extractLineageRecords(
    flat([lin(1, 1 / 255, 1 / 255, Infinity), lin(2, 1 / 255, 1 / 255, NaN), lin(3, 1 / 255, 1 / 255, 1), lin(4, 1 / 255, 1 / 255, 1)]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('raw port: non-finite generations are not recorded',
    r1.activeCount === 3 && r1.recordedCount === 1 && r1.records.length === 1 && r1.records[0].parentIndex === 3,
    JSON.stringify(r1));
  const r2 = extractLineageRecords(
    flat([lin(7, 1 / 255, 2 / 255, 1), lin(8, 1 / 255, 2 / 255, 2)]), // only 2 of 4 texels present
    flat([pos(0), pos(0), pos(0), pos(0)]),
    2,
  );
  check('raw port: a short array reads only the texels fully present',
    r2.activeCount === 2 && r2.recordedCount === 2 && r2.records[1].parentIndex === 8,
    JSON.stringify(r2));
}

{
  const r = extractLineageRecords(new Float32Array(16), new Float32Array(16).fill(-9999), 2);
  check('raw port: an all-parked texture yields no records',
    r.activeCount === 0 && r.recordedCount === 0 && r.records.length === 0,
    JSON.stringify(r));
}

{
  const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('source pin: the diag hook exposes captureLineageRaw through the pure extractor',
    scene.includes('captureLineageRaw: () => {')
      && scene.includes('return extractLineageRecords(lineage, pos, size);')
      && scene.includes("import { extractLineageRecords, summarizeAuxRepTexels, summarizeLineageTexels } from '../lib/auxLineageStats';"));
  check('source pin: captureLineageStats is still present and unchanged in shape',
    scene.includes('captureLineageStats: () => {')
      && scene.includes('summarizeAuxRepTexels(repBuf, pos, size)'));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
