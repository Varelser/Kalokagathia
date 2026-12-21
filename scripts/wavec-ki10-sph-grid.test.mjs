// Wave C, foundation item 10 remainder — adaptive SPH
// stage 1 (design ADAPTIVE_SPH_STAGE01_DESIGN.md): the
// SPH grid neighbour supply (lib/webgpuSphGrid.ts + the
// lazy wiring in lib/webgpuCompute.ts).
//
// This suite pins:
//   - the plan rules (cellSize >= sphRadius, the total
//     cell cap, the capacity rule and its budget clamp);
//   - the disabled-path guarantee: the non-adaptive
//     assembly IS the stock VEL_WGSL (byte identity, with
//     the stock string's sha256 pinned), and the adaptive
//     variant is the stock text with only the grid
//     bindings inserted and the SPH block swapped;
//   - the calibration constants (density scale formula,
//     TRIM literal mirrored between TS and WGSL);
//   - the host wiring against a mock GPUDevice (buffer
//     sizes, params block, encode shape, stats consume,
//     destroy coverage) and the source-level wiring of
//     webgpuCompute / the pass layer / the diag surface;
//   - mechanism equivalence with a JS twin: on a jittered
//     lattice the grid neighbour set equals the brute
//     force set for every particle (cellSize = sphRadius
//     rule, no overflow), and the grid density's
//     expectation matches the sampled form under
//     SPH_GRID_DENSITY_SCALE.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki10-sph-grid-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the module reads inside functions
// (defineProperty, full member sets — see the Ki-2 suite).
Object.defineProperty(globalThis, 'GPUShaderStage', {
  value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
});
Object.defineProperty(globalThis, 'GPUBufferUsage', {
  value: {
    MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8,
    INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
    INDIRECT: 256, QUERY_RESOLVE: 512,
  },
});
Object.defineProperty(globalThis, 'GPUMapMode', {
  value: { READ: 1, WRITE: 2 },
});

await build({
  stdin: {
    contents: `
      export {
        SPH_GRID_MAX_CELLS, SPH_GRID_SLOT_BUDGET, SPH_GRID_CAP_MIN, SPH_GRID_CAP_MAX,
        SPH_GRID_PARAMS_BYTES, SPH_GRID_STATS_BYTES, SPH_GRID_DENSITY_TRIM,
        SPH_GRID_WGSL, SPH_GRID_VEL_BINDINGS_WGSL, SPH_GRID_VEL_BLOCK_WGSL,
        SPH_GRID_VEL_BINDING_ANCHOR, SPH_GRID_STOCK_SPH_MARKER, SPH_GRID_STOCK_NEXT_MARKER,
        resolveSphGrid, sphGridPlanKey, sphGridDensityScale, buildSphGridVelWgsl,
        createWebgpuSphGrid, destroyWebgpuSphGrid, encodeSphGridBuild,
        consumeSphGridStatsReadback,
      } from './lib/webgpuSphGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SPH_GRID_MAX_CELLS, SPH_GRID_SLOT_BUDGET, SPH_GRID_CAP_MIN, SPH_GRID_CAP_MAX,
  SPH_GRID_PARAMS_BYTES, SPH_GRID_STATS_BYTES, SPH_GRID_DENSITY_TRIM,
  SPH_GRID_WGSL, SPH_GRID_VEL_BINDINGS_WGSL, SPH_GRID_VEL_BLOCK_WGSL,
  SPH_GRID_VEL_BINDING_ANCHOR, SPH_GRID_STOCK_SPH_MARKER, SPH_GRID_STOCK_NEXT_MARKER,
  resolveSphGrid, sphGridPlanKey, sphGridDensityScale, buildSphGridVelWgsl,
  createWebgpuSphGrid, destroyWebgpuSphGrid, encodeSphGridBuild,
  consumeSphGridStatsReadback,
} = lib;

// ── Plan rules ──────────────────────────────────────────
{
  // The product's typical shape: radius 40 in a 150
  // bounce sphere at 65,536 particles.
  const p = resolveSphGrid(40, 150, 65536);
  check('plan: span follows the DEM formula', Math.abs(p.span - 395) < 1e-9, `${p.span}`);
  check('plan: cellSize = max(radius, span/256) = radius here', p.cellSize === 40, `${p.cellSize}`);
  check('plan: cubic dim = ceil(span / cellSize)', p.dimX === 10 && p.dimY === 10 && p.dimZ === 10, `${p.dimX}`);
  check('plan: cellCount = dim^3', p.cellCount === 1000);
  check('plan: gridMin = -span/2', p.gridMin === -197.5);
  check('plan: cap clamps at 256 for a dense pool', p.cap === 256 && !p.capClampedByBudget, `${p.cap}`);

  let sweepOk = true;
  for (const radius of [5, 17.5, 40, 120, 200]) {
    for (const bounce of [10, 150, 600, 3000]) {
      for (const count of [1024, 65536, 1048576, 4194304]) {
        const q = resolveSphGrid(radius, bounce, count);
        if (!(q.cellSize >= radius)) sweepOk = false;
        if (!(q.cellCount <= SPH_GRID_MAX_CELLS)) sweepOk = false;
        if (!(q.cap >= SPH_GRID_CAP_MIN && q.cap <= SPH_GRID_CAP_MAX)) sweepOk = false;
        if (!(q.cellCount * q.cap <= SPH_GRID_SLOT_BUDGET)) sweepOk = false;
        if (!(q.dimX === q.dimY && q.dimY === q.dimZ)) sweepOk = false;
      }
    }
  }
  check('plan: invariants hold over the (radius, bounce, count) sweep', sweepOk);

  // Budget clamp: huge pool + huge span -> the budget,
  // not the mean-occupancy rule, sets the capacity.
  // PIN RE-RECORDED 2026-12-05 (FIX-S1-B1A re-implementation 2):
  // the slot budget doubled to 2^24, so the clamped cap is 32.
  const big = resolveSphGrid(5, 2000, 4194304);
  check('plan: budget clamp engages and is flagged',
    big.capClampedByBudget && big.cap === 32 && big.cellCount === 512000,
    `cap=${big.cap} cells=${big.cellCount} flag=${big.capClampedByBudget}`);

  const a = resolveSphGrid(40, 150, 65536);
  const b = resolveSphGrid(40, 150, 65536);
  const c = resolveSphGrid(41, 150, 65536);
  check('plan key: stable for the same inputs, changes with the radius',
    sphGridPlanKey(a, 65536) === sphGridPlanKey(b, 65536)
    && sphGridPlanKey(a, 65536) !== sphGridPlanKey(c, 65536));

  check('density scale = nBodySamples / particleCount',
    sphGridDensityScale(2048, 65536) === 0.03125 && sphGridDensityScale(100, 0) === 0);
}

// ── Byte identity of the disabled assembly ──────────────
const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
let stockVel = '';
{
  const marker = 'const VEL_WGSL = /* wgsl */ `';
  const start = computeSrc.indexOf(marker);
  const end = computeSrc.indexOf('`;', start + marker.length);
  stockVel = computeSrc.slice(start + marker.length, end);
  check('stock VEL_WGSL extracted from the live source', stockVel.length > 60000, `${stockVel.length}`);
  const sha = createHash('sha256').update(stockVel, 'utf8').digest('hex');
  check('stock VEL_WGSL sha256 pin (2026-12-01, pre-stage-1 tree; re-pinned 2026-12-06 RULE-SWITCH-WGSL plan B — the pin branch was added inside VEL_WGSL, inert while no switch latch stands; re-pinned 2026-12-07 XP208-DENSITY-REPEL — the density-repel twin block was added inside VEL_WGSL, inert while densityRepelEnabled is 0; re-pinned 2026-12-07 WC-KI1-DEM-FLIP-WIRING — the DEM-kind texture binding (19) and the couple skip for DEM-owned particles were added inside VEL_WGSL, inert while the couple flag is 0 / 1 (the value 2 is written only while the DEM-FLIP pair stands; re-pinned 2026-12-21 U1-7 — the stick texture binding (20), the stick uniform tail fields and the hold override were added inside VEL_WGSL, inert while stickEnabled is 0))',
    sha === '7d79d9fd1756ff3b5a11e6937ee711dbc0f3bf9c096f6558a740fcb53f824dd4', sha);
  check('disabled assembly is the stock string itself',
    buildSphGridVelWgsl(stockVel, false) === stockVel);
  check('assembly anchors are unique in the stock text',
    stockVel.split(SPH_GRID_VEL_BINDING_ANCHOR).length === 2
    && stockVel.split(SPH_GRID_STOCK_SPH_MARKER).length === 2
    && stockVel.split(SPH_GRID_STOCK_NEXT_MARKER).length === 2);

  const variant = buildSphGridVelWgsl(stockVel, true);
  check('variant: grid bindings inserted (15/16/17)',
    variant.includes('@group(0) @binding(15) var<storage, read> sphCellCount')
    && variant.includes('@group(0) @binding(16) var<storage, read> sphCellSlots')
    && variant.includes('@group(0) @binding(17) var<uniform>       sg'));
  check('variant: SPH block swapped, stock sampled block gone',
    variant.includes('SPH over the adaptive grid')
    && !variant.includes('SPH over the strided sample set')
    && variant.includes(SPH_GRID_VEL_BLOCK_WGSL.trimStart().slice(0, 200)));
  check('variant: everything outside the swap is the stock text',
    variant.includes('fn flipTexelXY') && variant.includes(SPH_GRID_STOCK_NEXT_MARKER)
    && variant.includes('meanderPad0') && variant.length > stockVel.length);
  let threw = false;
  try { buildSphGridVelWgsl('no anchors here', true); } catch { threw = true; }
  check('variant assembly throws when an anchor is missing', threw);
}

// ── Calibration constants / WGSL pins ───────────────────
{
  check('TRIM fixed at the column-32 candidate (6.597838903031102) and the WGSL literal mirrors it',
    SPH_GRID_DENSITY_TRIM === 6.597838903031102
    && SPH_GRID_VEL_BINDINGS_WGSL.includes(`SPH_GRID_DENSITY_TRIM : f32 = ${SPH_GRID_DENSITY_TRIM};`));
  check('grid block applies the density scale from the velocity uniforms',
    SPH_GRID_VEL_BLOCK_WGSL.includes('f32(u.nBodySamples) / f32(u.texSize * u.texSize)'));
  check('grid block keeps the stock force law (kernel, gain, forms)',
    SPH_GRID_VEL_BLOCK_WGSL.includes('vel += (pressureForce + viscForce) * u.delta * 15.0;')
    && SPH_GRID_VEL_BLOCK_WGSL.includes('density += (1.0 - q * q);')
    && SPH_GRID_VEL_BLOCK_WGSL.includes('if (j == idx) { continue; }'));
  check('build WGSL: DEM overflow rule (drop + count, never wrap)',
    SPH_GRID_WGSL.includes('let slot = atomicAdd(&cellCount[cell], 1u);')
    && SPH_GRID_WGSL.includes('atomicAdd(&sStats[0], 1u);')
    && SPH_GRID_WGSL.includes('fn sph_grid_build_main'));
  check('params / stats block sizes', SPH_GRID_PARAMS_BYTES === 48 && SPH_GRID_STATS_BYTES === 16);
}

// ── Host wiring against a mock device ───────────────────
function mockDevice() {
  const calls = { buffers: [], writes: [], pipelines: [], bindGroups: 0 };
  const device = {
    queue: {
      writeBuffer: (buf, offset, data) => { calls.writes.push({ buf, offset, data }); },
    },
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: ({ entries }) => ({ entries }),
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createComputePipeline: ({ layout, compute }) => {
      const pipeline = {
        layout, entryPoint: compute.entryPoint, code: compute.module.code,
        getBindGroupLayout: () => layout.bindGroupLayouts[0],
      };
      calls.pipelines.push(pipeline);
      return pipeline;
    },
    createBuffer: ({ size, usage }) => {
      const buf = {
        size, usage, destroyed: false,
        destroy() { this.destroyed = true; },
      };
      calls.buffers.push(buf);
      return buf;
    },
    createBindGroup: ({ layout, entries }) => {
      calls.bindGroups += 1;
      return { layout, entries };
    },
  };
  return { device, calls };
}
function mockEncoder() {
  const rec = { clears: [], copies: [], dispatches: [] };
  const encoder = {
    clearBuffer: (buf) => { rec.clears.push(buf); },
    beginComputePass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: (n) => { rec.dispatches.push(n); },
      end: () => {},
    }),
    copyBufferToBuffer: (src, so, dst, doff, size) => { rec.copies.push({ src, dst, size }); },
  };
  return { encoder, rec };
}
{
  const plan = resolveSphGrid(40, 150, 65536);
  const { device, calls } = mockDevice();
  const grid = createWebgpuSphGrid(device, plan, 65536);
  check('create: five buffers with the plan sizes',
    calls.buffers.length === 5
    && calls.buffers[0].size === 48
    && calls.buffers[1].size === plan.cellCount * 4
    && calls.buffers[2].size === plan.cellCount * plan.cap * 4
    && calls.buffers[3].size === 16 && calls.buffers[4].size === 16,
    calls.buffers.map((b) => b.size).join(','));
  check('create: build pipeline from the module WGSL',
    calls.pipelines.length === 1 && calls.pipelines[0].entryPoint === 'sph_grid_build_main'
    && calls.pipelines[0].code === SPH_GRID_WGSL);
  const written = new Uint32Array(calls.writes[0].data);
  const writtenF = new Float32Array(calls.writes[0].data);
  check('create: params block carries the plan',
    writtenF[0] === plan.gridMin && writtenF[3] === plan.cellSize
    && written[4] === plan.dimX && written[7] === plan.cap && written[8] === 65536,
    `${writtenF[0]},${writtenF[3]},${written[4]},${written[7]},${written[8]}`);
  check('create: plan key recorded', grid.planKey === sphGridPlanKey(plan, 65536));

  const posBuf = { size: 65536 * 16 };
  const { encoder, rec } = mockEncoder();
  encodeSphGridBuild(grid, encoder, posBuf, true);
  check('encode: counts + stats cleared, one dispatch over the pool, stats copy queued',
    rec.clears.length === 2 && rec.dispatches.length === 1
    && rec.dispatches[0] === Math.ceil(65536 / 256) && rec.copies.length === 1,
    JSON.stringify({ clears: rec.clears.length, dispatches: rec.dispatches, copies: rec.copies.length }));
  const { encoder: enc2, rec: rec2 } = mockEncoder();
  encodeSphGridBuild(grid, enc2, posBuf, false);
  check('encode: no stats copy while a readback is pending', rec2.copies.length === 0);

  // Stats consume against a fake staging buffer.
  const realStaging = grid.statsStagingBuf;
  grid.statsStagingBuf = {
    mapAsync: async () => {},
    getMappedRange: () => {
      const ab = new ArrayBuffer(16);
      new Uint32Array(ab)[0] = 12345;
      return ab;
    },
    unmap: () => {},
  };
  consumeSphGridStatsReadback(grid);
  await new Promise((r) => setTimeout(r, 10));
  check('stats consume folds the drop count into the cache',
    grid.statsCache.overflowDrops === 12345 && grid.statsCache.readbacks === 1 && grid.statsPending === false,
    JSON.stringify(grid.statsCache));
  grid.statsStagingBuf = realStaging;

  destroyWebgpuSphGrid(grid);
  check('destroy releases every buffer', calls.buffers.every((b) => b.destroyed));
}

// ── Source-level wiring pins ────────────────────────────
{
  check('webgpuCompute: force params carry the adaptive flag',
    computeSrc.includes('sphAdaptiveEnabled?: boolean;'));
  check('webgpuCompute: lazy ensure + stats surface + destroy wired',
    computeSrc.includes('export function ensureWebGPUSphGrid')
    && computeSrc.includes('export function getWebGPUSphGridStats')
    && computeSrc.includes('if (state.sphGrid) destroyWebgpuSphGrid(state.sphGrid);'));
  check('webgpuCompute: step builds the grid before the velocity pass and consumes stats after submit',
    computeSrc.includes('encodeSphGridBuild(sphGrid, enc, posIn, sphStatsCopyQueued)')
    && computeSrc.includes("noteCpuReadback('webgpu-sph-grid-stats')")
    && computeSrc.includes('consumeSphGridStatsReadback(state.sphGrid)'));
  const passesSrc = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  check('pass layer forwards the config key',
    passesSrc.includes('sphAdaptiveEnabled: config.gpgpuSphAdaptiveEnabled,'));
  const sceneSrc = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('diag surface exposes the grid stats read-only',
    sceneSrc.includes('getSphGridStats: () => {')
    && sceneSrc.includes('return getWebGPUSphGridStats(ctx.webgpuState);'));
  const defaultsSrc = readFileSync(join(ROOT, 'lib', 'appStateDefaultGpgpu.ts'), 'utf8');
  const typesSrc = readFileSync(join(ROOT, 'types', 'configGpgpu.ts'), 'utf8');
  check('key registered in defaults (false) and types (boolean)',
    defaultsSrc.includes('gpgpuSphAdaptiveEnabled: false,')
    && typesSrc.includes('gpgpuSphAdaptiveEnabled: boolean;'));
}

// ── Mechanism twin: grid supply = brute force supply ────
{
  // mulberry32, the deterministic PRNG of the C-7 pilot.
  const mulberry32 = (seed) => () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rand = mulberry32(20261201);
  const H = 40;
  const plan = resolveSphGrid(H, 150, 1728);
  check('twin scene: plan resolves cellSize = sphRadius', plan.cellSize === H, `${plan.cellSize}`);

  // Jittered lattice: spacing 30 < H, jitter ±6 — at most
  // 2 lattice planes per axis per cell, so occupancy <= 8
  // < cap and the build never overflows (the stage-0
  // precondition for exact agreement).
  const pts = [];
  for (let ix = 0; ix < 12; ix++) for (let iy = 0; iy < 12; iy++) for (let iz = 0; iz < 12; iz++) {
    pts.push([
      -165 + ix * 30 + (rand() * 12 - 6),
      -165 + iy * 30 + (rand() * 12 - 6),
      -165 + iz * 30 + (rand() * 12 - 6),
    ]);
  }
  const N = pts.length;
  const cellOf = (p) => {
    const c = [0, 1, 2].map((a) => Math.min(plan.dimX - 1, Math.max(0, Math.floor((p[a] - plan.gridMin) / plan.cellSize))));
    return (c[1] * plan.dimZ + c[2]) * plan.dimX + c[0];
  };
  const counts = new Uint32Array(plan.cellCount);
  const slots = new Uint32Array(plan.cellCount * plan.cap);
  let drops = 0;
  for (let i = 0; i < N; i++) {
    const cell = cellOf(pts[i]);
    const slot = counts[cell]++;
    if (slot < plan.cap) slots[cell * plan.cap + slot] = i; else drops++;
  }
  check('twin scene: build has no overflow', drops === 0, `${drops}`);

  const gridNeighbours = (i) => {
    const out = new Set();
    const c = [0, 1, 2].map((a) => Math.min(plan.dimX - 1, Math.max(0, Math.floor((pts[i][a] - plan.gridMin) / plan.cellSize))));
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const cc = [
        Math.min(plan.dimX - 1, Math.max(0, c[0] + dx)),
        Math.min(plan.dimY - 1, Math.max(0, c[1] + dy)),
        Math.min(plan.dimZ - 1, Math.max(0, c[2] + dz)),
      ];
      const ci = (cc[1] * plan.dimZ + cc[2]) * plan.dimX + cc[0];
      const cnt = Math.min(counts[ci], plan.cap);
      for (let s = 0; s < cnt; s++) {
        const j = slots[ci * plan.cap + s];
        if (j === i) continue;
        const dp = [pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]];
        const r2 = dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2];
        if (r2 < H * H && r2 > 1e-9) out.add(j);
      }
    }
    return out;
  };
  const bruteNeighbours = (i) => {
    const out = new Set();
    for (let j = 0; j < N; j++) {
      if (j === i) continue;
      const dp = [pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]];
      const r2 = dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2];
      if (r2 < H * H && r2 > 1e-9) out.add(j);
    }
    return out;
  };
  let setsEqual = true;
  let gridDensitySum = 0;
  let sampledDensitySum = 0;
  const SAMPLES = 256;
  const scale = sphGridDensityScale(SAMPLES, N);
  for (let i = 0; i < N; i++) {
    const g = gridNeighbours(i);
    const b = bruteNeighbours(i);
    if (g.size !== b.size || ![...g].every((j) => b.has(j))) { setsEqual = false; break; }
    let dens = 0;
    for (const j of g) {
      const dp = [pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]];
      const r = Math.sqrt(dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2]);
      dens += 1 - (r / H) * (r / H);
    }
    gridDensitySum += dens * scale;
    // The sampled form: SAMPLES draws with replacement
    // (the expectation the scale is calibrated against).
    let sDens = 0;
    for (let s = 0; s < SAMPLES; s++) {
      const j = Math.floor(rand() * N);
      if (j === i) continue;
      const dp = [pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]];
      const r2 = dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2];
      if (r2 < H * H && r2 > 1e-9) { const q = Math.sqrt(r2) / H; sDens += 1 - q * q; }
    }
    sampledDensitySum += sDens;
  }
  check('twin: grid neighbour set equals the brute-force set for every particle', setsEqual);
  const ratio = gridDensitySum / sampledDensitySum;
  check('twin: grid density x scale matches the sampled expectation (band 15%)',
    Math.abs(ratio - 1) < 0.15, `ratio=${ratio.toFixed(4)}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
