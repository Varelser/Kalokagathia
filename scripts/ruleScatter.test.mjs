// Dedicated tests for ANGELO-SCATTER (lib/gpgpuRuleScatter.ts):
// rule-based scatter placement — surface abstraction, masks,
// layer rules and seed determinism. Pure data work only.
// Run: node scripts/ruleScatter.test.mjs
// Exit code 0 = all pass, 1 = at least one failure.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'rule-scatter-'));
const bundlePath = join(tmp, 'bundle.mjs');
await build({
  stdin: {
    contents: `export { analyticScatterSurface, gridScatterSurface, gridScatterMask, scatterOnSurface, scatterSlopeDeg } from '${join(ROOT, 'lib/gpgpuRuleScatter.ts')}';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const {
  analyticScatterSurface,
  gridScatterSurface,
  gridScatterMask,
  scatterOnSurface,
  scatterSlopeDeg,
} = await import(bundlePath);

let failures = 0;
let checks = 0;
function ok(cond, label) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL: ' + label);
  }
}
function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function minPairDistance(result, layerFilter) {
  let min = Infinity;
  const idx = [];
  for (let i = 0; i < result.count; i++) {
    if (layerFilter === null || result.layerIds[i] === layerFilter) idx.push(i);
  }
  for (let a = 0; a < idx.length; a++) {
    for (let b = a + 1; b < idx.length; b++) {
      const dx = result.positions[idx[a] * 3] - result.positions[idx[b] * 3];
      const dz = result.positions[idx[a] * 3 + 2] - result.positions[idx[b] * 3 + 2];
      min = Math.min(min, Math.hypot(dx, dz));
    }
  }
  return min;
}

const flat = analyticScatterSurface(() => 0);

// --- 1. Determinism: same seed + same input => identical output ---
{
  const hill = analyticScatterSurface(
    (x, z) => 0.6 * Math.exp(-(x * x + z * z) / 1.5),
  );
  const layers = [
    { count: 40, slopeMaxDeg: 45, minDistance: 0.15, scaleMin: 0.5, scaleMax: 1.5 },
    { count: 25, heightMin: 0.1, mask: (x, z) => (x > 0 ? 1 : 0.2), minDistance: 0.2 },
  ];
  const a = scatterOnSurface(hill, { extent: 2 }, layers, 1234);
  const b = scatterOnSurface(hill, { extent: 2 }, layers, 1234);
  ok(a.count === b.count && a.count > 0, 'determinism: nonzero identical count');
  ok(arraysEqual(a.positions, b.positions), 'determinism: positions identical');
  ok(arraysEqual(a.normals, b.normals), 'determinism: normals identical');
  ok(arraysEqual(a.scales, b.scales), 'determinism: scales identical');
  ok(arraysEqual(a.rotations, b.rotations), 'determinism: rotations identical');
  ok(arraysEqual(a.layerIds, b.layerIds), 'determinism: layerIds identical');
  const c = scatterOnSurface(hill, { extent: 2 }, layers, 4321);
  ok(!arraysEqual(a.positions, c.positions), 'determinism: different seed differs');
}

// --- 2. Permissive rules reach the exact target count ---
{
  const r = scatterOnSurface(flat, { extent: 1 }, [{ count: 30 }], 7);
  ok(r.count === 30, 'permissive: exact count 30, got ' + r.count);
  let allZeroY = true;
  let allScale1 = true;
  for (let i = 0; i < r.count; i++) {
    if (r.positions[i * 3 + 1] !== 0) allZeroY = false;
    if (r.scales[i] !== 1) allScale1 = false;
  }
  ok(allZeroY, 'permissive: heights are the flat surface height');
  ok(allScale1, 'permissive: default scale is exactly 1');
}

// --- 3. Height range is a hard bound (ramp surface h = x) ---
{
  const ramp = analyticScatterSurface((x) => x);
  const r = scatterOnSurface(
    ramp,
    { extent: 1 },
    [{ count: 25, heightMin: 0.2, heightMax: 0.5 }],
    99,
  );
  ok(r.count === 25, 'height range: count reached, got ' + r.count);
  let inBand = true;
  for (let i = 0; i < r.count; i++) {
    const h = r.positions[i * 3 + 1];
    if (h < 0.2 - 1e-9 || h > 0.5 + 1e-9) inBand = false;
  }
  ok(inBand, 'height range: every point inside [0.2, 0.5]');
}

// --- 4. Slope range: constant-slope plane ---
{
  // h = tan(30deg) * x  => slope exactly 30 degrees everywhere.
  const tilted = analyticScatterSurface((x) => Math.tan(Math.PI / 6) * x);
  const slope = scatterSlopeDeg(tilted.normalAt(0.3, -0.2));
  ok(Math.abs(slope - 30) < 0.01, 'slope helper: reads 30deg, got ' + slope);
  const capped = scatterOnSurface(
    tilted,
    { extent: 1 },
    [{ count: 10, slopeMaxDeg: 20, maxAttempts: 5 }],
    5,
  );
  ok(capped.count === 0, 'slope range: slopeMax 20 rejects a 30deg slope');
  const floored = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 10, slopeMinDeg: 10, maxAttempts: 5 }],
    5,
  );
  ok(floored.count === 0, 'slope range: slopeMin 10 rejects flat ground');
  const inRange = scatterOnSurface(
    tilted,
    { extent: 1 },
    [{ count: 10, slopeMinDeg: 25, slopeMaxDeg: 35 }],
    5,
  );
  ok(inRange.count === 10, 'slope range: 25..35 accepts a 30deg slope');
}

// --- 5. Mask rule ---
{
  const zero = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 10, mask: () => 0, maxAttempts: 5 }],
    3,
  );
  ok(zero.count === 0, 'mask: all-zero mask accepts nothing');
  const one = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 10, mask: () => 1 }],
    3,
  );
  ok(one.count === 10, 'mask: all-one mask accepts the full count');
  // Grid mask: left half 0, right half 1 on a 5x5 grid over [-1,1]^2.
  const maskValues = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) maskValues.push(col >= 2 ? 1 : 0);
  }
  const gmask = gridScatterMask(maskValues, 5, 1);
  const r = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 20, mask: gmask }],
    11,
  );
  ok(r.count === 20, 'mask: grid mask reaches count, got ' + r.count);
  let rightSide = true;
  for (let i = 0; i < r.count; i++) {
    // Bilinear mask is > 0 only from x >= -0.5; accepted draws need
    // mask > drawn value >= 0, and mask = 0 for x <= -0.5.
    if (r.positions[i * 3] < -0.5 - 1e-9) rightSide = false;
  }
  ok(rightSide, 'mask: no points where the grid mask is 0');
}

// --- 6. Minimum distance guarantee (within layer and across layers) ---
{
  const d = 0.3;
  const r = scatterOnSurface(
    flat,
    { extent: 2 },
    [
      { count: 40, minDistance: d },
      { count: 40, minDistance: d },
    ],
    42,
  );
  ok(r.count === 80, 'minDistance: both layers reach count, got ' + r.count);
  ok(
    minPairDistance(r, null) >= d - 1e-9,
    'minDistance: every pair (incl. cross-layer) >= ' + d + ', min was ' + minPairDistance(r, null),
  );
  // With respectPreviousLayers: false, layer 1 still thins itself.
  const r2 = scatterOnSurface(
    flat,
    { extent: 2 },
    [
      { count: 30, minDistance: d },
      { count: 30, minDistance: d, respectPreviousLayers: false },
    ],
    42,
  );
  ok(minPairDistance(r2, 0) >= d - 1e-9, 'minDistance: layer 0 internally thinned');
  ok(minPairDistance(r2, 1) >= d - 1e-9, 'minDistance: layer 1 internally thinned (no-respect mode)');
  // Impossible density: tiny domain, large distance => stops short, never violates.
  const r3 = scatterOnSurface(
    flat,
    { extent: 0.4 },
    [{ count: 100, minDistance: 0.5, maxAttempts: 10 }],
    1,
  );
  ok(r3.count < 100, 'minDistance: oversaturated layer stops short, got ' + r3.count);
  ok(minPairDistance(r3, null) >= 0.5 - 1e-9, 'minDistance: guarantee holds when stopping short');
}

// --- 7. Layer composition: disjoint height bands on a hill ---
{
  const hill = analyticScatterSurface(
    (x, z) => 0.8 * Math.exp(-(x * x + z * z) / 0.8),
  );
  const r = scatterOnSurface(
    hill,
    { extent: 2 },
    [
      { count: 15, heightMin: 0.4 },
      { count: 15, heightMax: 0.2 },
    ],
    2024,
  );
  ok(
    r.perLayerCounts[0] === 15 && r.perLayerCounts[1] === 15,
    'layers: per-layer counts are 15/15, got ' + r.perLayerCounts.join('/'),
  );
  ok(r.count === 30, 'layers: total is the sum of layers');
  let ordered = true;
  let bandOk = true;
  for (let i = 0; i < r.count; i++) {
    if (i < 15 && r.layerIds[i] !== 0) ordered = false;
    if (i >= 15 && r.layerIds[i] !== 1) ordered = false;
    const h = r.positions[i * 3 + 1];
    if (r.layerIds[i] === 0 && h < 0.4 - 1e-9) bandOk = false;
    if (r.layerIds[i] === 1 && h > 0.2 + 1e-9) bandOk = false;
  }
  ok(ordered, 'layers: points are emitted in layer order');
  ok(bandOk, 'layers: each point sits in its own layer height band');
}

// --- 8. Grid surface: constant grid, and a tilted grid's normal ---
{
  const size = 9;
  const heights = new Float32Array(size * size).fill(2.5);
  const surf = gridScatterSurface(heights, size, 3);
  const r = scatterOnSurface(surf, { extent: 3 }, [{ count: 12 }], 8);
  ok(r.count === 12, 'grid surface: count reached');
  let hOk = true;
  let nOk = true;
  for (let i = 0; i < r.count; i++) {
    if (Math.abs(r.positions[i * 3 + 1] - 2.5) > 1e-6) hOk = false;
    if (Math.abs(r.normals[i * 3 + 1] - 1) > 1e-6) nOk = false;
  }
  ok(hOk, 'grid surface: constant height sampled exactly');
  ok(nOk, 'grid surface: flat grid gives up normals');
}

// --- 9. Scale range bounds ---
{
  const r = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 50, scaleMin: 0.25, scaleMax: 0.75 }],
    77,
  );
  let inRange = true;
  for (let i = 0; i < r.count; i++) {
    if (r.scales[i] < 0.25 || r.scales[i] > 0.75) inRange = false;
  }
  ok(inRange && r.count === 50, 'scale: every scale inside [0.25, 0.75]');
}

// --- 10. Degenerate structure: empty layers, zero / fractional / negative counts ---
{
  const empty = scatterOnSurface(flat, { extent: 1 }, [], 5);
  ok(empty.count === 0 && empty.perLayerCounts.length === 0, 'degenerate: no layers => empty result');
  const zeroCount = scatterOnSurface(flat, { extent: 1 }, [{ count: 0 }, { count: 5 }], 5);
  ok(
    zeroCount.count === 5 && zeroCount.perLayerCounts[0] === 0 && zeroCount.perLayerAttempts[0] === 0,
    'degenerate: count 0 layer tries nothing and does not block later layers',
  );
  const frac = scatterOnSurface(flat, { extent: 1 }, [{ count: 2.7 }], 5);
  ok(frac.count === 2, 'degenerate: fractional count floors to 2, got ' + frac.count);
  const neg = scatterOnSurface(flat, { extent: 1 }, [{ count: -3 }], 5);
  ok(neg.count === 0, 'degenerate: negative count clamps to 0');
}

// --- 11. Termination proof: all-reject and oversized minDistance stop at the budget ---
{
  const rejectAll = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 10, mask: () => 0, maxAttempts: 5 }],
    3,
  );
  ok(
    rejectAll.perLayerAttempts[0] === 50,
    'termination: all-reject layer stops exactly at count*maxAttempts=50 attempts, got ' + rejectAll.perLayerAttempts[0],
  );
  // Domain diagonal is ~2.83, far below minDistance 10: at most one
  // point can ever be accepted, and the layer must still stop.
  const huge = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 50, minDistance: 10, maxAttempts: 4 }],
    9,
  );
  ok(huge.count === 1, 'termination: oversized minDistance accepts exactly 1, got ' + huge.count);
  ok(
    huge.perLayerAttempts[0] === 200,
    'termination: oversized minDistance stops at the 200-attempt budget, got ' + huge.perLayerAttempts[0],
  );
}

// --- 12. Broken surfaces: NaN height, NaN / zero / non-unit normals ---
{
  const nanHeight = {
    heightAt: (x) => (x > 0 ? NaN : 0),
    normalAt: () => [0, 1, 0],
  };
  const rNan = scatterOnSurface(nanHeight, { extent: 1 }, [{ count: 20 }], 4);
  ok(rNan.count === 20, 'robust: NaN-height region is skipped, count still reached');
  let leftOnly = true;
  for (let i = 0; i < rNan.count; i++) if (rNan.positions[i * 3] > 0) leftOnly = false;
  ok(leftOnly, 'robust: no point lands where the height is NaN');

  const nanNormal = { heightAt: () => 0, normalAt: () => [NaN, NaN, NaN] };
  const rNanN = scatterOnSurface(nanNormal, { extent: 1 }, [{ count: 5, maxAttempts: 3 }], 4);
  ok(rNanN.count === 0, 'robust: NaN normals are all rejected (no broken normal in output)');

  const zeroNormal = { heightAt: () => 0, normalAt: () => [0, 0, 0] };
  const rZero = scatterOnSurface(zeroNormal, { extent: 1 }, [{ count: 5, maxAttempts: 3 }], 4);
  ok(rZero.count === 0, 'robust: zero-length normals are all rejected');

  // Non-unit normals must give the geometrically true slope:
  // [0,2,0] is straight up (0 deg), [3,0,0] is vertical (90 deg).
  ok(Math.abs(scatterSlopeDeg([0, 2, 0]) - 0) < 1e-9, 'robust: non-unit up normal reads 0deg');
  ok(Math.abs(scatterSlopeDeg([3, 0, 0]) - 90) < 1e-9, 'robust: non-unit sideways normal reads 90deg');
  ok(
    Math.abs(scatterSlopeDeg([0, 1, 1]) - 45) < 1e-9,
    'robust: [0,1,1] reads 45deg (normalised), got ' + scatterSlopeDeg([0, 1, 1]),
  );
  const scaledUp = { heightAt: () => 0, normalAt: () => [0, 5, 0] };
  const rScaled = scatterOnSurface(
    scaledUp,
    { extent: 1 },
    [{ count: 8, slopeMaxDeg: 10 }],
    4,
  );
  ok(rScaled.count === 8, 'robust: scaled up-normal passes a 10deg slope cap');
}

// --- 13. Inclusive boundaries and swapped ranges ---
{
  const constHalf = analyticScatterSurface(() => 0.5);
  const rBand = scatterOnSurface(
    constHalf,
    { extent: 1 },
    [{ count: 12, heightMin: 0.5, heightMax: 0.5 }],
    6,
  );
  ok(rBand.count === 12, 'boundary: height band [0.5, 0.5] is inclusive, got ' + rBand.count);
  const tilted = analyticScatterSurface((x) => Math.tan(Math.PI / 6) * x);
  const rTight = scatterOnSurface(
    tilted,
    { extent: 1 },
    [{ count: 10, slopeMinDeg: 30 - 1e-6, slopeMaxDeg: 30 + 1e-6 }],
    6,
  );
  ok(rTight.count === 10, 'boundary: slope band hugging exactly 30deg accepts');
  const rUnder = scatterOnSurface(
    tilted,
    { extent: 1 },
    [{ count: 10, slopeMaxDeg: 29.999, maxAttempts: 3 }],
    6,
  );
  ok(rUnder.count === 0, 'boundary: slope cap 29.999 rejects a 30deg slope');
  const swapped = scatterOnSurface(
    flat,
    { extent: 1 },
    [{ count: 10, scaleMin: 0.8, scaleMax: 0.2 }],
    6,
  );
  let swapOk = swapped.count === 10;
  for (let i = 0; i < swapped.count; i++) {
    if (swapped.scales[i] < 0.2 || swapped.scales[i] > 0.8) swapOk = false;
  }
  ok(swapOk, 'boundary: swapped scale range is normalised to [0.2, 0.8]');
}

// --- 14. Min-distance stress across seeds, and grid-surface determinism ---
{
  for (const s of [1, 2, 3]) {
    const r = scatterOnSurface(
      flat,
      { extent: 1.5 },
      [{ count: 120, minDistance: 0.12 }],
      s,
    );
    ok(r.count === 120, 'stress: seed ' + s + ' reaches 120 points, got ' + r.count);
    ok(
      minPairDistance(r, null) >= 0.12 - 1e-9,
      'stress: seed ' + s + ' min pair distance holds, min was ' + minPairDistance(r, null),
    );
  }
  const size = 7;
  const heights = [];
  for (let i = 0; i < size * size; i++) heights.push(Math.sin(i * 1.7) * 0.4 + (i % size) * 0.05);
  const surf = gridScatterSurface(heights, size, 2);
  const layers = [{ count: 30, slopeMaxDeg: 60, minDistance: 0.2, scaleMin: 0.5, scaleMax: 2 }];
  const ga = scatterOnSurface(surf, { extent: 2 }, layers, 31415);
  const gb = scatterOnSurface(surf, { extent: 2 }, layers, 31415);
  ok(
    arraysEqual(ga.positions, gb.positions) && arraysEqual(ga.normals, gb.normals),
    'determinism: grid surface run is byte-identical on repeat',
  );
  const nanSeedA = scatterOnSurface(flat, { extent: 1 }, [{ count: 10 }], NaN);
  const nanSeedB = scatterOnSurface(flat, { extent: 1 }, [{ count: 10 }], NaN);
  ok(
    arraysEqual(nanSeedA.positions, nanSeedB.positions),
    'determinism: NaN seed falls back deterministically',
  );
}

console.log('ruleScatter.test: ' + (checks - failures) + '/' + checks + ' checks passed');
if (failures > 0) process.exit(1);
