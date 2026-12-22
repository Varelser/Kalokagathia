// #467 — fragment collection restore path: the rigid body
// budget (RIGID_BODY_MAX = 256) must hold at the restore /
// intake gates.
//
// Before the fix, parseFragmentCollection validated a
// collection's internal consistency but never its bodyCount
// against the solver's budget, and
// buildFractureCellDataFromAssignment derived bodyCount as
// max + 1 with no cap either. A crafted payload (shared link
// #c= / catalog preset #p= / hand-edited project data) with
// bodyCount = 300 and an otherwise fully valid payload passed
// parse, the restore gate and the cell-data builder, while the
// solver truncated to 256 bodies — leaving body indices up to
// 299 in the cell texture, whose GLSL body-texture reference
// (index + 0.5) / 256.0 exceeds 1.0 (measured in
// postland-checks/verify-u32-rigid256.md).
//
// This test pins, over the real helpers:
// (a) parse refuses bodyCount 257 and 300, accepts 256 and
//     200, and an accepted collection round-trips byte-
//     identically (fields + assignment payload unchanged)
// (b) the restore gate rejects the over-budget payload
//     explicitly (status 'rejected', reason 'malformed',
//     assignment null) and applies an in-budget one
// (c) the assignment builder refuses a span of 300 bodies,
//     accepts 256 and 200, and the sites-derived division
//     still rebuilds byte-identically through it
// (d) the cap literal in the sources still matches
//     RIGID_BODY_MAX in lib/rigidBodies.ts
import { build } from 'esbuild';
import { unlinkSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix467-')), 'bundle.mjs');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export * from './lib/fragmentCollection.ts';
      export {
        buildFractureCellData, buildFractureCellDataFromAssignment,
      } from './lib/voronoiFracture.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

const {
  parseFragmentCollection, serializeFragmentCollection, buildFragmentCollection,
  resolveFragmentRestore, resolveFragmentRestoreGate,
  encodeAssignmentRle, deriveFragmentClusters,
  buildFractureCellData, buildFractureCellDataFromAssignment,
} = M;

const eqArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const bytesEq = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
  .equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

// ── Crafted-payload builder (the verify record's shape) ─────
// particleCount = 4096, assignment = i mod B (every body
// non-empty), clusters = one body each, signature cells stays
// at the ordinary value 12: bodyCount is independent of cells.
const COUNT = 4096;
const SIG = { sourceTarget: 'sphere', particleCount: COUNT, cells: 12, fractureSeed: 1, gap: 0 };
function craftedJson(bodyCount) {
  const assignment = new Int32Array(COUNT);
  for (let i = 0; i < COUNT; i++) assignment[i] = i % bodyCount;
  const cellCounts = Array.from({ length: bodyCount }, () => 0);
  for (const b of assignment) cellCounts[b] += 1;
  const clusters = deriveFragmentClusters(bodyCount, cellCounts, []);
  return JSON.stringify({
    version: 1,
    name: 'crafted-467',
    signature: { ...SIG },
    bodyCount,
    cellCounts,
    assignmentRleB64: encodeAssignmentRle(assignment),
    clusters,
  });
}
const maxOf = (arr) => { let m = -1; for (const v of arr) if (v > m) m = v; return m; };

// ── (a) parse gate ──────────────────────────────────────────
const parsed200 = parseFragmentCollection(craftedJson(200));
check('parse: bodyCount 200 accepted', parsed200 !== null && parsed200.bodyCount === 200,
  `got ${parsed200?.bodyCount}`);
const parsed256 = parseFragmentCollection(craftedJson(256));
check('parse: bodyCount 256 (== RIGID_BODY_MAX) accepted', parsed256 !== null && parsed256.bodyCount === 256,
  `got ${parsed256?.bodyCount}`);
check('parse: bodyCount 257 refused', parseFragmentCollection(craftedJson(257)) === null);
check('parse: bodyCount 300 refused (verify record repro)', parseFragmentCollection(craftedJson(300)) === null);

// An accepted collection is byte-invariant through parse:
// every field and the assignment payload survive untouched.
{
  const raw = JSON.parse(craftedJson(200));
  check('parse: accepted payload fields unchanged',
    parsed200.name === raw.name
    && parsed200.bodyCount === raw.bodyCount
    && eqArray(parsed200.cellCounts, raw.cellCounts)
    && parsed200.assignmentRleB64 === raw.assignmentRleB64
    && JSON.stringify(parsed200.clusters) === JSON.stringify(raw.clusters)
    && JSON.stringify(parsed200.signature) === JSON.stringify(raw.signature));
  check('parse: accepted payload re-serialises to the same text',
    serializeFragmentCollection(parsed200) === craftedJson(200));
}

// ── (b) restore gate ────────────────────────────────────────
{
  const over = resolveFragmentRestoreGate({
    restoreEnabled: true, rigidEnabled: true, savedJson: craftedJson(300), signature: SIG,
  });
  check('gate: bodyCount 300 gives no assignment', over.assignment === null);
  check('gate: bodyCount 300 is an explicit rejection (malformed)',
    over.status !== null && over.status.state === 'rejected' && over.status.reason === 'malformed',
    `status=${JSON.stringify(over.status)}`);
  const res = resolveFragmentRestore(craftedJson(300), SIG);
  check('resolve: bodyCount 300 rejected as malformed',
    res.ok === false && res.reason === 'malformed', `reason=${res.ok ? 'ok' : res.reason}`);
}
{
  const okGate = resolveFragmentRestoreGate({
    restoreEnabled: true, rigidEnabled: true, savedJson: craftedJson(200), signature: SIG,
  });
  check('gate: bodyCount 200 applied', okGate.status !== null && okGate.status.state === 'applied'
    && okGate.assignment !== null, `status=${JSON.stringify(okGate.status)}`);
  check('gate: bodyCount 200 assignment max is 199', okGate.assignment !== null && maxOf(okGate.assignment) === 199,
    `max=${okGate.assignment ? maxOf(okGate.assignment) : 'null'}`);
  const edge = resolveFragmentRestoreGate({
    restoreEnabled: true, rigidEnabled: true, savedJson: craftedJson(256), signature: SIG,
  });
  check('gate: bodyCount 256 applied, assignment max 255 (GLSL ref < 1.0)',
    edge.assignment !== null && maxOf(edge.assignment) === 255
    && (maxOf(edge.assignment) + 0.5) / 256.0 < 1.0);
}

// ── (c) assignment builder gate ─────────────────────────────
const texSize = 64;
const count = texSize * texSize;
function syntheticCloud() {
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const gx = i % texSize;
    const gz = Math.floor(i / texSize);
    data[i * 4] = (gx / texSize) * 2 - 1;
    data[i * 4 + 1] = Math.sin(gx * 0.11) * 0.3;
    data[i * 4 + 2] = (gz / texSize) * 2 - 1;
    data[i * 4 + 3] = 1;
  }
  return data;
}
const cloud = syntheticCloud();
const spanAssignment = (bodies) => {
  const a = new Int32Array(count);
  for (let i = 0; i < count; i++) a[i] = i % bodies;
  return a;
};
check('builder: span 300 refused', buildFractureCellDataFromAssignment(cloud, count, spanAssignment(300), 0) === null);
check('builder: span 257 refused', buildFractureCellDataFromAssignment(cloud, count, spanAssignment(257), 0) === null);
{
  const built256 = buildFractureCellDataFromAssignment(cloud, count, spanAssignment(256), 0);
  check('builder: span 256 accepted with bodyCount 256', built256 !== null && built256.bodyCount === 256,
    `bodyCount=${built256?.bodyCount}`);
  const built200 = buildFractureCellDataFromAssignment(cloud, count, spanAssignment(200), 0);
  check('builder: span 200 accepted with bodyCount 200', built200 !== null && built200.bodyCount === 200,
    `bodyCount=${built200?.bodyCount}`);
}
{
  // In-budget behaviour is unchanged: the sites-derived
  // division rebuilds byte-identically through the twin.
  const OPTS = { cells: 12, seed: 3, gap: 0.25 };
  const sites = buildFractureCellData(cloud, count, OPTS);
  const twin = sites && buildFractureCellDataFromAssignment(cloud, count, sites.assignment, OPTS.gap);
  check('builder: sites-derived division rebuilds byte-identically',
    sites !== null && twin !== null
    && twin.bodyCount === sites.bodyCount
    && bytesEq(twin.assignment, sites.assignment)
    && bytesEq(twin.centroids, sites.centroids)
    && bytesEq(twin.cellCounts, sites.cellCounts),
    `sites=${sites?.bodyCount} twin=${twin?.bodyCount}`);
  // And a collection built from real cell data still parses.
  const real = sites && buildFragmentCollection(sites, {
    name: 'real-467',
    signature: { sourceTarget: 'grid', particleCount: count, cells: OPTS.cells, fractureSeed: OPTS.seed, gap: OPTS.gap },
  });
  const realJson = real && serializeFragmentCollection(real);
  check('roundtrip: real collection serialises and parses back',
    realJson !== null && parseFragmentCollection(realJson) !== null
    && parseFragmentCollection(realJson).bodyCount === sites.bodyCount);
}

// ── (d) cap literal stays in step with RIGID_BODY_MAX ───────
{
  const rigidSrc = readFileSync(join(ROOT, 'lib/rigidBodies.ts'), 'utf8');
  check('source: RIGID_BODY_MAX is 256', /export const RIGID_BODY_MAX = 256;/.test(rigidSrc));
  const fcSrc = readFileSync(join(ROOT, 'lib/fragmentCollection.ts'), 'utf8');
  check('source: parse gate present in fragmentCollection.ts', fcSrc.includes('if (bodyCount > 256) return null;'));
  const vfSrc = readFileSync(join(ROOT, 'lib/voronoiFracture.ts'), 'utf8');
  check('source: builder gate present in voronoiFracture.ts', vfSrc.includes('if (bodyCount > 256) return null;'));
}

console.log(`---\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
