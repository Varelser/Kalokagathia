// U7-6 stage 0 — fix the surfaces and take the A/A readings.
// It does NOT judge the lines: for the product's point sampler
// only the hash of repeated runs is read, never where points fall.
//
// Run: node scripts/u76-stage0-measure.mjs --write <tree with U4-7a>   (make fixtures)
//      node scripts/u76-stage0-measure.mjs --rebuild <tree with U4-7a> (compare with fixtures)
//      node scripts/u76-stage0-measure.mjs                             (A/A readings)
//      node scripts/u76-stage0-measure.mjs --hashes                    (sampler hashes only)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  areaShares, asMesh, contractProblems, edgeCounts, FIXTURE_DIR, line31, line32, line33, loadProduct, loadSurfaces,
  losses, makeSurfaces, meshDifference, meshToBytes, normalisation, OBJ_CUT, PARTITIONS, ROOT, sha256, smokeGrid,
  truncationInputs,
} from './u76-mesh-asset-support.mjs';

const [mode, u47aRoot] = process.argv.slice(2);
const lib = await loadProduct();
const show = (label, value) => console.log(label, JSON.stringify(value));

if (mode === '--write' || mode === '--rebuild') {
  const made = await makeSurfaces(lib, u47aRoot);
  const entries = made.map(({ name, kind, mesh }) => {
    const problems = contractProblems(mesh);
    if (problems.length) throw new Error(`${name}: ${problems.join('、')}`);
    const text = lib.buildObjFromMesh(mesh);
    return {
      name, kind, sha256: sha256(meshToBytes(mesh)),
      vertexCount: mesh.vertices.length / 3, faceCount: mesh.faces.length / 3, openEdges: edgeCounts(mesh).open,
      objCharacters: text.length, objSha256: sha256(text),
    };
  });
  const manifest = `${JSON.stringify({ format: 'vertexCount u32LE, faceCount u32LE, vertices f32LE, faces u32LE', surfaces: entries }, null, 2)}\n`;
  if (mode === '--write') {
    mkdirSync(FIXTURE_DIR, { recursive: true });
    for (const { name, mesh } of made) writeFileSync(join(FIXTURE_DIR, `${name}.bin`), meshToBytes(mesh));
    writeFileSync(join(FIXTURE_DIR, 'manifest.json'), manifest);
    console.log(manifest);
  } else {
    const same = readFileSync(join(FIXTURE_DIR, 'manifest.json'), 'utf8') === manifest;
    console.log('rebuilt surfaces equal the fixtures:', same);
    process.exitCode = same ? 0 : 1;
  }
  process.exit();
}

const surfaces = loadSurfaces();
const N = lib.OBJ_MORPH_SAMPLE_COUNT;
const EMIT_RADIUS = 100;
const samplerHashes = () => surfaces.map(({ mesh }) => {
  const objText = lib.buildObjFromMesh(mesh);
  const config = { gpgpuEmitters: JSON.stringify([{ shape: 'sphere', srcKind: 'surface', srcRef: '', weight: 1 }]) };
  const { clouds, issues } = lib.buildEmitterSourceClouds(config, lib.resolveEmitterList(config), { objText }, {
    count: N, seed: 1, bounceRadius: EMIT_RADIUS, bitmap: { threshold: 0.5, depth: 0, invert: false }, bitmapWorldScale: 1,
  });
  if (!clouds[0] || issues.length) throw new Error(`発生源の点を作れませんでした: ${JSON.stringify(issues)}`);
  return [
    sha256(Buffer.from(lib.sampleObjPointCloud(objText).buffer)),
    sha256(Buffer.from(clouds[0].buffer)),
    sha256(Buffer.from(lib.buildObjMeshGeometryData(objText).positions.buffer)),
  ].join(':');
});
if (mode === '--hashes') {
  console.log(samplerHashes().join('\n'));
  process.exit();
}

console.log('== surfaces ==');
for (const s of surfaces) {
  show(s.name, {
    vertices: s.vertexCount, faces: s.faceCount, ...edgeCounts(s.mesh), objCharacters: s.objCharacters,
    problems: contractProblems(s.mesh), negativeZeros: s.mesh.vertices.filter((v) => Object.is(v, -0)).length,
  });
}

console.log('== 1-2: is there a rounding path? mesh -> OBJ text -> mesh, twice ==');
for (const s of surfaces) {
  const once = asMesh(lib.parseObjGeometry(lib.buildObjFromMesh(s.mesh)));
  const twice = asMesh(lib.parseObjGeometry(lib.buildObjFromMesh(once)));
  show(s.name, { first: meshDifference(s.mesh, once), second: meshDifference(once, twice) });
}
{
  // Finite f32 bit patterns from a fixed xorshift stream.
  let x = 0x9e3779b9;
  const bits = new Uint32Array(1);
  const value = new Float32Array(bits.buffer);
  const vertices = new Float32Array(999_999);
  for (let i = 0; i < vertices.length;) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    bits[0] = x;
    if (Number.isFinite(value[0])) vertices[i++] = value[0];
  }
  const mesh = { vertices, faces: new Uint32Array([0, 1, 2]) };
  show('random finite f32', { count: vertices.length, difference: meshDifference(mesh, asMesh(lib.parseObjGeometry(lib.buildObjFromMesh(mesh)))) });
}

console.log('== 1-4: is a grid re-sampled on its way to a surface? ==');
for (const n of [32, 64]) {
  const { grid, view } = smokeGrid(lib, n);
  const source = grid.channels.density.components[0];
  let moved = 0;
  for (let i = 0; i < n; i++) moved = Math.max(moved, Math.abs(lib.volumeSampleWorld(source, 0, i) - (-view.field.extent + i * view.field.spacing)));
  show(`${n}^3`, { changedValues: view.field.values.reduce((c, v, i) => c + (v !== source.values[i]), 0), largestSampleShift: moved, conversion: view.conversion });
}

console.log('== 3-5: does the product sampler vary between runs? ==');
{
  const runs = [samplerHashes(), samplerHashes(), samplerHashes()].map((r) => r.join('\n'));
  for (let i = 0; i < 3; i++) runs.push(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--hashes'], { encoding: 'utf8' }).trim());
  show('runs (3 in process, 3 fresh processes)', { runs: runs.length, distinct: new Set(runs).size });
}

console.log('== 3-1 / 3-2: values of the formulas ==');
for (const s of surfaces) {
  const { centre, radius, maxAbs } = normalisation(s.mesh);
  show(s.name, {
    maxAbs, line31: line31(maxAbs), line32: line32(maxAbs, 1), line32AtRadius100: line32(maxAbs, EMIT_RADIUS),
    offsetOverRadius: Math.hypot(...centre) / radius,
  });
}

console.log('== 3-3: cells from the area alone, and the chance of a false alarm ==');
{
  // Independent of the product: xorshift128+ style 53-bit uniform.
  let [a, b] = [0x243f6a8885a308d3n, 0x13198a2e03707344n];
  const M = (1n << 64n) - 1n;
  const uniform = () => {
    let t = a; const s = b; a = s;
    t ^= (t << 23n) & M; t ^= t >> 17n; t ^= s ^ (s >> 26n); b = t;
    return Number(((t + s) & M) >> 11n) / 2 ** 53;
  };
  let spare = null;
  const normal = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    const r = Math.sqrt(-2 * Math.log(1 - uniform())), q = 2 * Math.PI * uniform();
    spare = r * Math.sin(q);
    return r * Math.cos(q);
  };
  const TRIALS = 20_000;
  for (const [name, axes] of Object.entries(PARTITIONS)) {
    const shares = surfaces.map((s) => areaShares(s.mesh, axes));
    let alarms = 0;
    for (let t = 0; t < TRIALS; t++) {
      // Multinomial as Gaussian: z_i sqrt(p_i) - p_i * sum(z_j sqrt(p_j)).
      const hit = shares.some((p) => {
        const z = p.map((v) => normal() * Math.sqrt(v));
        const sum = z.reduce((x, y) => x + y, 0);
        return p.some((v, i) => Math.abs(z[i] - v * sum) / Math.sqrt(N) > line33(v, N));
      });
      if (hit) alarms++;
    }
    show(name, { smallestNpq: Math.min(...shares.flat().filter((p) => p > 0).map((p) => N * p * (1 - p))), falseAlarm: alarms / TRIALS });
    surfaces.forEach((s, i) => show(`  ${s.name}`, {
      sumMinus1: shares[i].reduce((x, y) => x + y, 0) - 1,
      shares: shares[i].map((p) => Number(p.toFixed(6))), lines: shares[i].map((p) => Number(line33(p, N).toFixed(6))),
      // > 1: a sampler that ignores area misses the line on average.
      areaBlindOverLine: Math.max(...areaShares(s.mesh, axes, true).map((q, c) => Math.abs(q - shares[i][c]) / line33(shares[i][c], N))),
    }));
  }
}

console.log('== 2-2 / 2-3: inputs, and what the product loses today ==');
{
  const files = ['components/controlPanelGlobalDisplayGpgpuForcesImportBlocks.tsx', 'components/controlPanelGlobalDisplayGpgpuForcesMorph.tsx'];
  for (const file of files) {
    readFileSync(join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
      if (line.includes('.slice(0, 200_000)')) console.log(`cut: ${file}:${i + 1} ${line.trim()}`);
    });
  }
  for (const { name, text, mesh, broken, over } of truncationInputs(lib, surfaces)) {
    const kept = text.slice(0, OBJ_CUT);
    const whole = meshDifference(mesh, asMesh(lib.parseObjGeometry(text)));
    show(name, {
      characters: text.length, bytes: Buffer.byteLength(text), sha256: sha256(text), over, broken,
      fullTextDiffersFromTruth: whole.coordinates + whole.indices, keptTail: kept.slice(-14),
      lostToday: losses(asMesh(lib.parseObjGeometry(kept)), mesh, kept.length, text.length),
    });
  }
}
