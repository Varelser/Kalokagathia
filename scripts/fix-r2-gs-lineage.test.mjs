// FIX-R2-GS-LINEAGE (REVIEW2 fix group, finding GS-19;
// GS-18 is judgement material only and changes no code)
// — re-implementation for the rebuild queue (the original
// isolated tree was lost; this test is a re-creation from
// the unit manifest, pinning the same behaviour as the
// original 13 checks).
//
// GS-19 (lib/auxLineageStats.ts): the two aggregation
// loops ran over texSize * texSize texels with no length
// validation and no finiteness checks. An Infinity
// generation propagated straight into the max and the
// means, and a short array's undefined reads were
// silently treated as "inactive". The fix reads only
// texels fully present in both arrays, and a value enters
// the statistics only when finite (generation: finite and
// > 0 to be recorded; cohort key / birth snapshot /
// parent index: finite to enter the distribution, means
// and max; REP .g: finite to enter the mean and the state
// distribution, while the texel itself stays active).
// For well-formed readbacks (full-length, finite — the
// only shape the sole caller hands over) every result is
// identical to the unfixed aggregation, pinned by the
// regression cases below.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-gs-lineage-bundle-${process.pid}.mjs`);

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const near = (a, b) => Math.abs(a - b) < 1e-12;

await build({
  stdin: {
    contents: `
      export { summarizeLineageTexels, summarizeAuxRepTexels } from './lib/auxLineageStats.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { summarizeLineageTexels, summarizeAuxRepTexels } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// Texel builders. Lineage texel: [parentIndex, snapshot,
// cohortKey, generation]. Position texel: only .y matters
// (active iff y > -9000; the park form is y = -9999).
const lin = (parent, snap, key, gen) => [parent, snap, key, gen];
const pos = (y) => [0, y, 0, 0];
const rep = (g) => [0, g, 0, 0];
const flat = (texels) => texels.flat();

// ---------- regression cases (pass on both versions) ----------

{
  const s = summarizeLineageTexels(
    flat([lin(3, 10, 7, 2), lin(1, 20, 7, 4), lin(5, 30, 9, 1), lin(9, 99, 9, 9)]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('regression: well-formed lineage summary is exact',
    s.count === 4 && s.activeCount === 3 && s.recordedCount === 3 && s.recordedRate === 1
      && s.cohortKinds === 2 && s.generationMax === 4 && near(s.generationMean, 7 / 3)
      && s.snapshotMean === 20 && s.parentIndexMax === 5
      && JSON.stringify(s.cohorts) === JSON.stringify([{ key: 7, count: 2 }, { key: 9, count: 1 }]),
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(1, 10, 7, 0), lin(2, 20, 7, -3), lin(3, 30, 9, 5), lin(4, 40, 9, 5)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('regression: parked texels are inactive and non-positive generations are not recorded',
    s.activeCount === 2 && s.recordedCount === 0 && s.recordedRate === 0
      && s.cohortKinds === 0 && s.generationMax === 0 && s.generationMean === 0
      && s.snapshotMean === 0 && s.parentIndexMax === -1,
    JSON.stringify(s));
}

// REP inputs below are the / 255 encoded form the REP
// texture actually carries (the summarizer decodes with
// floor(g * 255 + 0.5); the state expectations are the
// decoded states). Converted by FIX-GS03-AUXREP-DECODE —
// the GS-19 guards these cases pin are unchanged.

{
  const s = summarizeAuxRepTexels(
    flat([rep(1.2 / 255), rep(1.4 / 255), rep(3.6 / 255), rep(9 / 255)]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('regression: well-formed REP summary is exact',
    s.activeCount === 3 && s.stateKinds === 2 && near(s.meanG, 6.2 / 765)
      && JSON.stringify(s.states) === JSON.stringify([{ state: 1, count: 2 }, { state: 4, count: 1 }]),
    JSON.stringify(s));
}

{
  const s = summarizeAuxRepTexels(
    flat([rep(1 / 255), rep(2 / 255), rep(3 / 255), rep(4 / 255)]),
    flat([pos(-9999), pos(-9999), pos(-9999), pos(-9999)]),
    2,
  );
  check('regression: an all-parked REP texture aggregates to zeros',
    s.activeCount === 0 && s.stateKinds === 0 && s.states.length === 0 && s.meanG === 0,
    JSON.stringify(s));
}

{
  const keys = [9, 9, 3, 3, 5];
  const lineageTexels = [];
  const posTexels = [];
  for (let i = 0; i < 9; i++) {
    if (i < keys.length) {
      lineageTexels.push(lin(0, 1, keys[i], 1));
      posTexels.push(pos(0));
    } else {
      lineageTexels.push(lin(0, 1, 1, 1));
      posTexels.push(pos(-9999));
    }
  }
  const s = summarizeLineageTexels(flat(lineageTexels), flat(posTexels), 3);
  check('regression: cohorts sort by count descending, then key ascending',
    s.cohortKinds === 3
      && JSON.stringify(s.cohorts) === JSON.stringify([
        { key: 3, count: 2 }, { key: 9, count: 2 }, { key: 5, count: 1 },
      ]),
    JSON.stringify(s.cohorts));
}

// ---------- defect cases (fail on the unmodified base) ----------

{
  const s = summarizeLineageTexels(
    flat([lin(1, 10, 7, Infinity), lin(2, 20, 7, 2), lin(0, 0, 0, 0), lin(0, 0, 0, 0)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('defect: an infinite generation is not recorded and cannot poison the max or mean',
    s.recordedCount === 1 && s.generationMax === 2 && s.generationMean === 2,
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(1, NaN, 7, 1), lin(2, 8, 7, 1), lin(0, 0, 0, 0), lin(0, 0, 0, 0)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('defect: a NaN birth snapshot is excluded from the snapshot mean',
    s.recordedCount === 2 && s.snapshotMean === 8,
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(1, Infinity, 7, 1), lin(2, 4, 7, 1), lin(0, 0, 0, 0), lin(0, 0, 0, 0)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('defect: an infinite birth snapshot is excluded from the snapshot mean',
    s.recordedCount === 2 && s.snapshotMean === 4,
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(1, 10, NaN, 1), lin(2, 20, 5, 1), lin(0, 0, 0, 0), lin(0, 0, 0, 0)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('defect: a NaN cohort key is recorded but enters no cohort distribution',
    s.recordedCount === 2 && s.cohortKinds === 1
      && JSON.stringify(s.cohorts) === JSON.stringify([{ key: 5, count: 1 }]),
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(Infinity, 10, 7, 1), lin(7, 20, 7, 1), lin(0, 0, 0, 0), lin(0, 0, 0, 0)]),
    flat([pos(0), pos(0), pos(-9999), pos(-9999)]),
    2,
  );
  check('defect: an infinite parent index cannot poison the parent max',
    s.parentIndexMax === 7,
    JSON.stringify(s));
}

{
  const s = summarizeLineageTexels(
    flat([lin(1, 10, 7, 1), lin(2, 20, 7, 1)]), // only 2 of 4 texels present
    flat([pos(0), pos(0), pos(0), pos(0)]),
    2,
  );
  check('defect: a short lineage array reads only the texels fully present',
    s.activeCount === 2 && s.recordedCount === 2,
    JSON.stringify(s));
}

{
  const s = summarizeAuxRepTexels(
    flat([rep(2 / 255), rep(4 / 255)]), // only 2 of 4 texels present
    flat([pos(0), pos(0), pos(0), pos(0)]),
    2,
  );
  check('defect: a short REP array reads only the texels fully present',
    s.activeCount === 2 && near(s.meanG, 3 / 255) && s.stateKinds === 2,
    JSON.stringify(s));
}

{
  const s = summarizeAuxRepTexels(
    flat([rep(Infinity), rep(2 / 255), rep(4 / 255), rep(9 / 255)]),
    flat([pos(0), pos(0), pos(0), pos(-9999)]),
    2,
  );
  check('defect: an infinite REP value stays active but enters neither mean nor distribution',
    s.activeCount === 3 && near(s.meanG, 3 / 255) && s.stateKinds === 2
      && JSON.stringify(s.states) === JSON.stringify([{ state: 2, count: 1 }, { state: 4, count: 1 }]),
    JSON.stringify(s));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
