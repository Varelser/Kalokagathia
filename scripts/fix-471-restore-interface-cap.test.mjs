// #471: the restore path's assignment-driven interface twin
// (buildFractureInterfaceDataFromAssignment) refuses an
// assignment spanning more bodies than the rigid body budget
// (256), the same gate #467 put on parseFragmentCollection
// and the cell-data twin (buildFractureCellDataFromAssignment).
//
// Before #471 the interface twin had no gate of its own: an
// over-budget span was stopped only as a side effect of the
// derived-bodies equality check, after the sites derivation
// had already run. The twin's own contract says it refuses
// what the cell-data twin refuses; these checks pin the
// explicit gate, the 256 boundary, the gap-number parity
// with the allocation path, and that the builders and the
// restore resolution read the same rejection for the same
// over-budget attempt (the small-scope fixing of the
// rejection-signature shape: restore target / attempt /
// result identified separately, one shared result).
//
// Bundle: lib/fragmentCollection.ts, lib/voronoiFracture.ts
// and lib/fractureInterface.ts have no runtime imports
// outside themselves, so they are bundled directly with
// esbuild (the house pattern for lib unit tests).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name); }
}

const outDir = mkdtempSync(join(tmpdir(), 'fix471-'));
const libPath = (name) => join(process.cwd(), 'lib', name);
const entry = join(outDir, 'entry.ts');
writeFileSync(entry, [
  `export { parseFragmentCollection, resolveFragmentRestore, deriveFragmentClusters, encodeAssignmentRle } from ${JSON.stringify(libPath('fragmentCollection.ts'))};`,
  `export { buildFractureCellData, buildFractureCellDataFromAssignment } from ${JSON.stringify(libPath('voronoiFracture.ts'))};`,
  `export { buildFractureInterfaceData, buildFractureInterfaceDataFromAssignment } from ${JSON.stringify(libPath('fractureInterface.ts'))};`,
].join('\n'));
const outfile = join(outDir, 'bundle.mjs');
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});
const fc = await import(pathToFileURL(outfile).href);
const {
  parseFragmentCollection,
  resolveFragmentRestore,
  buildFractureCellData,
  buildFractureCellDataFromAssignment,
  deriveFragmentClusters,
  encodeAssignmentRle,
  buildFractureInterfaceData,
  buildFractureInterfaceDataFromAssignment,
} = fc;

// Synthetic cloud (same generator as the #467 checks).
const SIDE = 64;
const count = SIDE * SIDE;
const cloud = new Float32Array(count * 4);
for (let i = 0; i < count; i++) {
  cloud[i * 4] = (i % SIDE) / SIDE;
  cloud[i * 4 + 1] = Math.floor(i / SIDE) / SIDE;
  cloud[i * 4 + 2] = ((i * 7) % 13) / 13;
  cloud[i * 4 + 3] = 1;
}

const OPTS256 = { cells: 256, seed: 3, gap: 0.25 };
const SIG256 = { sourceTarget: 'grid', particleCount: count, cells: 256, fractureSeed: 3, gap: 0.25 };
const OPTS12 = { cells: 12, seed: 5, gap: 0.25 };
const SIG12 = { sourceTarget: 'grid', particleCount: count, cells: 12, fractureSeed: 5, gap: 0.25 };

function bytesEq(a, b) {
  if (a.length !== b.length) return false;
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
}
function sameInterfaces(a, b) {
  if (!a || !b) return false;
  if (a.eventId !== b.eventId || a.bodyCount !== b.bodyCount) return false;
  if (a.faceCount !== b.faceCount) return false;
  if (a.skippedDegenerateFaces !== b.skippedDegenerateFaces) return false;
  const fields = [
    'faceBodies', 'faceOrigins', 'faceNormals', 'faceAxisU', 'faceAxisV',
    'faceWitnessCounts', 'faceReadingCounts', 'pointFace', 'pointSide',
    'pointFaceCoords', 'pointFaceDistance',
  ];
  return fields.every((f) => bytesEq(a[f], b[f]));
}

// ---- (a) over-budget spans are refused by the interface twin ----

const cells256 = buildFractureCellData(cloud, count, OPTS256);
check('(a0) precondition: the sites path derives exactly 256 bodies',
  !!cells256 && cells256.bodyCount === 256);

// Span 257 with every body non-empty: move one point of a
// multi-point body to the fresh index 256.
const span257 = Int32Array.from(cells256.assignment);
{
  let body0Count = 0;
  let lastBody0 = -1;
  for (let i = 0; i < count; i++) {
    if (span257[i] === 0) { body0Count++; lastBody0 = i; }
  }
  check('(a1) precondition: body 0 holds at least two points', body0Count >= 2);
  span257[lastBody0] = 256;
}
check('(a2) interface twin refuses a 257-body span',
  buildFractureInterfaceDataFromAssignment(cloud, count, span257, SIG256) === null);
check('(a3) cell-data twin refuses the same 257-body span (same rejection)',
  buildFractureCellDataFromAssignment(cloud, count, span257) === null);

const span300 = new Int32Array(count);
for (let i = 0; i < count; i++) span300[i] = i % 300;
check('(a4) interface twin refuses a 300-body span',
  buildFractureInterfaceDataFromAssignment(cloud, count, span300, SIG256) === null);
check('(a5) cell-data twin refuses the same 300-body span',
  buildFractureCellDataFromAssignment(cloud, count, span300) === null);

// ---- (b) the 256 boundary and ordinary restores pass ----

const sitesIface256 = buildFractureInterfaceData(cloud, count, OPTS256, SIG256);
check('(b1) sites path materializes 256 bodies',
  !!sitesIface256 && sitesIface256.bodyCount === 256);
const twin256 = buildFractureInterfaceDataFromAssignment(
  cloud, count, cells256.assignment, SIG256);
check('(b2) interface twin accepts exactly 256 bodies',
  !!twin256 && twin256.bodyCount === 256);
check('(b3) the 256-body restore is byte-identical to the sites path',
  sameInterfaces(twin256, sitesIface256));

const cells12 = buildFractureCellData(cloud, count, OPTS12);
const twin12 = buildFractureInterfaceDataFromAssignment(
  cloud, count, cells12.assignment, SIG12);
const sites12 = buildFractureInterfaceData(cloud, count, OPTS12, SIG12);
check('(b4) an ordinary 12-body restore still passes and matches the sites path',
  !!twin12 && sameInterfaces(twin12, sites12));

// ---- (c) gap numbers: parity with the allocation path ----

// Empty an interior body (span stays 256): both twins refuse.
const gapped = Int32Array.from(cells256.assignment);
for (let i = 0; i < count; i++) if (gapped[i] === 5) gapped[i] = 6;
check('(c1) interface twin refuses an assignment with an empty interior body',
  buildFractureInterfaceDataFromAssignment(cloud, count, gapped, SIG256) === null);
check('(c2) cell-data twin refuses the same gapped assignment',
  buildFractureCellDataFromAssignment(cloud, count, gapped) === null);

// Shift every index up by one (body 0 empty, span 13 of 12):
// both twins refuse.
const shifted = Int32Array.from(cells12.assignment);
for (let i = 0; i < count; i++) shifted[i] += 1;
check('(c3) interface twin refuses a shifted assignment with body 0 empty',
  buildFractureInterfaceDataFromAssignment(cloud, count, shifted, SIG12) === null);
check('(c4) cell-data twin refuses the same shifted assignment',
  buildFractureCellDataFromAssignment(cloud, count, shifted) === null);

// ---- (d) the restore resolution reads the same rejection ----

// The crafted-payload shape of the #467 checks: assignment
// = i mod B (every body non-empty), clusters one body each,
// signature cells stays at the ordinary value 12 (bodyCount
// is independent of cells).
const SIG_CRAFTED = { sourceTarget: 'sphere', particleCount: count, cells: 12, fractureSeed: 1, gap: 0 };
function craftedCollectionJson(B) {
  const assignment = new Int32Array(count);
  for (let i = 0; i < count; i++) assignment[i] = i % B;
  const cellCounts = Array.from({ length: B }, () => 0);
  for (const b of assignment) cellCounts[b] += 1;
  const clusters = deriveFragmentClusters(B, cellCounts, []);
  return JSON.stringify({
    version: 1,
    name: 'crafted-471',
    signature: { ...SIG_CRAFTED },
    bodyCount: B,
    cellCounts,
    assignmentRleB64: encodeAssignmentRle(assignment),
    clusters,
  });
}
check('(d1) parse refuses the crafted 257-body collection',
  parseFragmentCollection(craftedCollectionJson(257)) === null);
const refused = resolveFragmentRestore(craftedCollectionJson(257), SIG_CRAFTED);
check('(d2) the restore resolution reports the same attempt as malformed',
  refused.ok === false && refused.reason === 'malformed');
const applied = resolveFragmentRestore(craftedCollectionJson(256), SIG_CRAFTED);
check('(d3) the restore resolution accepts the crafted 256-body collection',
  applied.ok === true && applied.collection.bodyCount === 256
    && applied.assignment.length === count);

// ---- (e) source pins ----

const ifaceSrc = readFileSync('lib/fractureInterface.ts', 'utf8');
check('(e1) the interface twin carries the explicit budget gate',
  ifaceSrc.includes('if (bodyCount > 256) return null;'));
check('(e2) the gate appears exactly once in the interface module',
  ifaceSrc.split('if (bodyCount > 256) return null;').length - 1 === 1);
const rigidSrc = readFileSync('lib/rigidBodies.ts', 'utf8');
check('(e3) the mirrored budget constant is 256',
  /RIGID_BODY_MAX\s*=\s*256/.test(rigidSrc));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
