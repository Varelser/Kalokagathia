// Wave C, foundation item 10 remainder — adaptive SPH
// stage 2 (design ADAPTIVE_SPH_STAGE01_DESIGN.md §3
// judgement 3 + §4 items 3/6/8): per-particle adaptive
// state retention and the split / merge judge
// (lib/webgpuSphState.ts + the lazy wiring in
// lib/webgpuCompute.ts + the diag surface).
//
// This suite pins:
//   - the retention packing (level / alive word, h /
//     mass vec4) and the judge constants (ratio
//     thresholds and scan radius mirrored between TS
//     and WGSL);
//   - the WGSL rules as text: dead slots are neither
//     judged nor counted as neighbours, self is skipped
//     by index, an overflowed scanned cell marks the
//     particle uncertain and keeps it out of both
//     candidate sets;
//   - the host wiring against a mock GPUDevice (buffer
//     sizes, params block, init / judge encode shape,
//     counters consume, destroy coverage) and the
//     source-level wiring of webgpuCompute / the diag
//     surface, including the stage-1 guarantee that the
//     stock VEL_WGSL is still byte-identical (stage 2
//     touches no existing shader);
//   - mechanism equivalence with a JS twin: on scenes
//     with no overflow the grid judge's candidate sets
//     equal the full-search sets of the same ratio rule
//     for every particle; under forced overflow every
//     particle whose scan touches an overflowed cell is
//     uncertain and in no candidate set, every other
//     particle still classifies exactly, and the grid
//     candidate sets stay subsets of the full-search
//     sets (no false candidates); dead slots are
//     invisible to both judges.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki10-sph-judge-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the modules read inside
// functions (defineProperty, full member sets — see the
// Ki-2 / stage-1 suites).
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
        SPH_JUDGE_SPLIT_RATIO, SPH_JUDGE_MERGE_RATIO, SPH_JUDGE_SCAN_CELLS,
        SPH_JUDGE_FLAG_SPLIT, SPH_JUDGE_FLAG_MERGE, SPH_JUDGE_FLAG_UNCERTAIN,
        SPH_STATE_LEVEL_MASK, SPH_STATE_ALIVE_BIT, SPH_STATE_INIT_MASS,
        SPH_STATE_PARAMS_BYTES, SPH_JUDGE_COUNTERS_BYTES, SPH_STATE_WGSL,
        SPH_STATE_BINDINGS, SPH_STATE_ENTRY_BINDINGS, SPH_STATE_ENTRY_POINTS,
        sphStatePackLevelAlive, sphStateLevelOf, sphStateAliveOf,
        createWebgpuSphState, destroyWebgpuSphState, encodeSphStateInit,
        encodeSphJudge, consumeSphJudgeCountersReadback,
      } from './lib/webgpuSphState.ts';
      export { resolveSphGrid, SPH_GRID_DENSITY_TRIM } from './lib/webgpuSphGrid.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SPH_JUDGE_SPLIT_RATIO, SPH_JUDGE_MERGE_RATIO, SPH_JUDGE_SCAN_CELLS,
  SPH_JUDGE_FLAG_SPLIT, SPH_JUDGE_FLAG_MERGE, SPH_JUDGE_FLAG_UNCERTAIN,
  SPH_STATE_LEVEL_MASK, SPH_STATE_ALIVE_BIT, SPH_STATE_INIT_MASS,
  SPH_STATE_PARAMS_BYTES, SPH_JUDGE_COUNTERS_BYTES, SPH_STATE_WGSL,
  SPH_STATE_BINDINGS, SPH_STATE_ENTRY_BINDINGS, SPH_STATE_ENTRY_POINTS,
  sphStatePackLevelAlive, sphStateLevelOf, sphStateAliveOf,
  createWebgpuSphState, destroyWebgpuSphState, encodeSphStateInit,
  encodeSphJudge, consumeSphJudgeCountersReadback,
  resolveSphGrid, SPH_GRID_DENSITY_TRIM,
} = lib;

// ── Packing + constants ─────────────────────────────────
{
  check('level/alive packing round-trips',
    sphStateLevelOf(sphStatePackLevelAlive(0, true)) === 0
    && sphStateAliveOf(sphStatePackLevelAlive(0, true)) === true
    && sphStateLevelOf(sphStatePackLevelAlive(1, false)) === 1
    && sphStateAliveOf(sphStatePackLevelAlive(1, false)) === false
    && sphStatePackLevelAlive(0, true) === SPH_STATE_ALIVE_BIT
    && sphStatePackLevelAlive(1, true) === (1 | SPH_STATE_ALIVE_BIT)
    && (sphStatePackLevelAlive(3, true) & SPH_STATE_LEVEL_MASK) === 3);
  check('judge constants: ratios and scan radius (unfixed starting values)',
    SPH_JUDGE_SPLIT_RATIO === 0.75 && SPH_JUDGE_MERGE_RATIO === 2.0
    && SPH_JUDGE_SCAN_CELLS === SPH_JUDGE_MERGE_RATIO);
  check('flag bits are the isolated judge bits + the uncertain bit',
    SPH_JUDGE_FLAG_SPLIT === 1 && SPH_JUDGE_FLAG_MERGE === 2 && SPH_JUDGE_FLAG_UNCERTAIN === 4);
  check('stage 1 TRIM is untouched by stage 2 (fixed by the column-32 ladder at 6.597838903031102)',
    SPH_GRID_DENSITY_TRIM === 6.597838903031102);
  check('binding table: judge fits the default limits (8 storage + 2 uniform)',
    SPH_STATE_BINDINGS.length === 10
    && SPH_STATE_ENTRY_BINDINGS.judge.length === 10
    && SPH_STATE_ENTRY_BINDINGS.init.length === 5
    && SPH_STATE_BINDINGS.filter((b) => b.type !== 'uniform').length === 8);
}

// ── WGSL pins ───────────────────────────────────────────
{
  check('WGSL carries the grid params struct (shared with stage 1)',
    SPH_STATE_WGSL.includes('struct SphGridParams'));
  check('WGSL literals mirror the TS judge constants',
    SPH_STATE_WGSL.includes(`SPH_JUDGE_SPLIT_RATIO : f32 = ${SPH_JUDGE_SPLIT_RATIO.toFixed(2)};`)
    && SPH_STATE_WGSL.includes(`SPH_JUDGE_MERGE_RATIO : f32 = ${SPH_JUDGE_MERGE_RATIO.toFixed(1)};`)
    && SPH_STATE_WGSL.includes(`SPH_JUDGE_SCAN_CELLS : i32 = ${SPH_JUDGE_SCAN_CELLS};`));
  check('WGSL: uncertainty rule (overflowed scanned cell -> uncertain, no candidates)',
    SPH_STATE_WGSL.includes('if (rawCount > gp.cap) { uncertain = true; }')
    && SPH_STATE_WGSL.includes('flags = SPH_JUDGE_FLAG_UNCERTAIN;'));
  check('WGSL: dead slots are neither judged nor counted as neighbours',
    SPH_STATE_WGSL.includes('if ((la & SPH_STATE_ALIVE_BIT) == 0u) {')
    && SPH_STATE_WGSL.includes('if ((levelAlive[j] & SPH_STATE_ALIVE_BIT) == 0u) { continue; }'));
  check('WGSL: self is skipped by index, thresholds are ratio x own h',
    SPH_STATE_WGSL.includes('if (j == i) { continue; }')
    && SPH_STATE_WGSL.includes('let splitDist = SPH_JUDGE_SPLIT_RATIO * h;')
    && SPH_STATE_WGSL.includes('let mergeDist = SPH_JUDGE_MERGE_RATIO * h;')
    && SPH_STATE_WGSL.includes('let h = max(hm[i].x, 1e-6);'));
  check('WGSL: classification mirrors the isolated judge (level gates)',
    SPH_STATE_WGSL.includes('if (level == 0u && dmin < splitDist) {')
    && SPH_STATE_WGSL.includes('if (level == 1u && dmin > mergeDist) {'));
  check('WGSL: init stands the pool alive at level 0 with initH / unit mass',
    SPH_STATE_WGSL.includes('hm[i] = vec4f(params.initH, params.initMass, 0.0, 0.0);')
    && SPH_STATE_WGSL.includes('levelAlive[i] = SPH_STATE_ALIVE_BIT;')
    && SPH_STATE_WGSL.includes(`fn ${SPH_STATE_ENTRY_POINTS.init}`)
    && SPH_STATE_WGSL.includes(`fn ${SPH_STATE_ENTRY_POINTS.judge}`));
  check('params / counters block sizes', SPH_STATE_PARAMS_BYTES === 16 && SPH_JUDGE_COUNTERS_BYTES === 16);
}

// ── Host wiring against a mock device ───────────────────
function mockDevice() {
  const calls = { buffers: [], writes: [], pipelines: [], bindGroups: [] };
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
      const bg = { layout, entries };
      calls.bindGroups.push(bg);
      return bg;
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
  const N = 4096;
  const { device, calls } = mockDevice();
  const st = createWebgpuSphState(device, N, 40);
  check('create: seven buffers with the state sizes',
    calls.buffers.length === 7
    && calls.buffers[0].size === 16
    && calls.buffers[1].size === N * 16
    && calls.buffers[2].size === N * 4 && calls.buffers[3].size === N * 4
    && calls.buffers[4].size === N * 4
    && calls.buffers[5].size === 16 && calls.buffers[6].size === 16,
    calls.buffers.map((b) => b.size).join(','));
  check('create: two pipelines from the module WGSL (init + judge)',
    calls.pipelines.length === 2
    && calls.pipelines[0].entryPoint === 'sph_state_init_main'
    && calls.pipelines[1].entryPoint === 'sph_judge_main'
    && calls.pipelines[0].code === SPH_STATE_WGSL);
  const writtenU = new Uint32Array(calls.writes[0].data);
  const writtenF = new Float32Array(calls.writes[0].data);
  check('create: params block carries count / initH / unit mass',
    writtenU[0] === N && writtenF[2] === 40 && writtenF[3] === SPH_STATE_INIT_MASS,
    `${writtenU[0]},${writtenF[2]},${writtenF[3]}`);
  check('create: init bind group is prebound with the five init bindings',
    calls.bindGroups.length === 1
    && calls.bindGroups[0].entries.map((e) => e.binding).join(',') === '0,2,3,4,5');
  check('create: state starts uninitialized with a zeroed counters cache',
    st.initialized === false && st.countersCache.readbacks === 0 && st.initH === 40);

  let threw = false;
  try { createWebgpuSphState(device, 0, 40); } catch { threw = true; }
  check('create: rejects a non-positive pool size', threw);
  threw = false;
  try { createWebgpuSphState(device, 16, 0); } catch { threw = true; }
  check('create: rejects a non-positive initH', threw);

  const { encoder, rec } = mockEncoder();
  encodeSphStateInit(st, encoder);
  check('init encode: one dispatch over the pool, state marked initialized',
    rec.dispatches.length === 1 && rec.dispatches[0] === Math.ceil(N / 256) && st.initialized === true,
    JSON.stringify(rec.dispatches));

  const fakeGrid = {
    paramsBuf: { size: 48 },
    cellCountBuf: { size: 4000 },
    cellSlotsBuf: { size: 64000 },
  };
  const posBuf = { size: N * 16 };
  const { encoder: enc2, rec: rec2 } = mockEncoder();
  encodeSphJudge(st, enc2, fakeGrid, posBuf, true);
  check('judge encode: counters cleared, one dispatch, counters copy queued',
    rec2.clears.length === 1 && rec2.clears[0] === st.countersBuf
    && rec2.dispatches.length === 1 && rec2.dispatches[0] === Math.ceil(N / 256)
    && rec2.copies.length === 1 && rec2.copies[0].dst === st.countersStagingBuf,
    JSON.stringify({ clears: rec2.clears.length, dispatches: rec2.dispatches, copies: rec2.copies.length }));
  const judgeBg = calls.bindGroups[calls.bindGroups.length - 1];
  check('judge encode: bind group wires state + grid + position buffers in order',
    judgeBg.entries.length === 10
    && judgeBg.entries[1].resource.buffer === posBuf
    && judgeBg.entries[7].resource.buffer === fakeGrid.paramsBuf
    && judgeBg.entries[8].resource.buffer === fakeGrid.cellCountBuf
    && judgeBg.entries[9].resource.buffer === fakeGrid.cellSlotsBuf);
  const { encoder: enc3, rec: rec3 } = mockEncoder();
  encodeSphJudge(st, enc3, fakeGrid, posBuf, false);
  check('judge encode: no counters copy while a readback is pending', rec3.copies.length === 0);

  // Counters consume against a fake staging buffer.
  const realStaging = st.countersStagingBuf;
  st.countersStagingBuf = {
    mapAsync: async () => {},
    getMappedRange: () => {
      const ab = new ArrayBuffer(16);
      const v = new Uint32Array(ab);
      v[0] = 512; v[1] = 216; v[2] = 7; v[3] = 2048;
      return ab;
    },
    unmap: () => {},
  };
  consumeSphJudgeCountersReadback(st);
  await new Promise((r) => setTimeout(r, 10));
  check('counters consume folds the four counters into the cache',
    st.countersCache.splitCandidates === 512 && st.countersCache.mergeCandidates === 216
    && st.countersCache.uncertain === 7 && st.countersCache.judgedAlive === 2048
    && st.countersCache.readbacks === 1 && st.countersPending === false,
    JSON.stringify(st.countersCache));
  st.countersStagingBuf = realStaging;

  destroyWebgpuSphState(st);
  check('destroy releases every buffer', calls.buffers.every((b) => b.destroyed));
}

// ── Source-level wiring pins ────────────────────────────
{
  const computeSrc = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('webgpuCompute: state field + lazy ensure + judge stats surface + destroy wired',
    computeSrc.includes('sphState: WebgpuSphStateState | null;')
    && computeSrc.includes('export function ensureWebGPUSphState')
    && computeSrc.includes('export function getWebGPUSphJudgeStats')
    && computeSrc.includes('if (state.sphState) destroyWebgpuSphState(state.sphState);'));
  check('webgpuCompute: step inits once, judges after the grid build, consumes counters after submit',
    computeSrc.includes('if (!sphState.initialized) encodeSphStateInit(sphState, enc);')
    && computeSrc.includes('encodeSphJudge(sphState, enc, sphGrid, posIn, sphJudgeCountersCopyQueued)')
    && computeSrc.includes("noteCpuReadback('webgpu-sph-judge-counters')")
    && computeSrc.includes('consumeSphJudgeCountersReadback(state.sphState)'));
  const sceneSrc = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
  check('diag surface exposes the judge counters read-only',
    sceneSrc.includes('getSphJudgeStats: () => {')
    && sceneSrc.includes('return getWebGPUSphJudgeStats(ctx.webgpuState);'));
  // Stage 2 touches no existing shader: the stock
  // VEL_WGSL is still the stage-1 pin, byte for byte.
  const marker = 'const VEL_WGSL = /* wgsl */ `';
  const start = computeSrc.indexOf(marker);
  const end = computeSrc.indexOf('`;', start + marker.length);
  const stockVel = computeSrc.slice(start + marker.length, end);
  const sha = createHash('sha256').update(stockVel, 'utf8').digest('hex');
  check('stock VEL_WGSL sha256 pin unchanged by stage 2 (re-pinned 2026-12-06 RULE-SWITCH-WGSL plan B — the pin branch was added inside VEL_WGSL, inert while no switch latch stands; re-pinned 2026-12-07 XP208-DENSITY-REPEL — the density-repel twin block was added inside VEL_WGSL, inert while densityRepelEnabled is 0; re-pinned 2026-12-07 WC-KI1-DEM-FLIP-WIRING — the DEM-kind texture binding (19) and the couple skip for DEM-owned particles were added inside VEL_WGSL, inert while the couple flag is 0 / 1 (the value 2 is written only while the DEM-FLIP pair stands; re-pinned 2026-12-21 U1-7 — the stick texture binding (20), the stick uniform tail fields and the hold override were added inside VEL_WGSL, inert while stickEnabled is 0))',
    sha === '7d79d9fd1756ff3b5a11e6937ee711dbc0f3bf9c096f6558a740fcb53f824dd4', sha);
}

// ── Mechanism twin: grid judge = full-search judge ──────
{
  const f = Math.fround;
  const H_FACTOR = Math.pow(2, -1 / 3);
  // The twin mirrors the WGSL: grid build with the
  // product plan (optionally with the capacity
  // overridden to force overflow, the stage-0 cap-sweep
  // form), then the judge with clamped +-SCAN cells,
  // f32 distances, ratio thresholds and the uncertainty
  // rule.
  function buildGrid(pts, plan) {
    const counts = new Uint32Array(plan.cellCount);
    const slots = new Uint32Array(plan.cellCount * plan.cap);
    for (let i = 0; i < pts.length; i++) {
      const c = cellOf(plan, pts[i].pos);
      const ci = cellIndex(plan, c);
      const slot = counts[ci]++;
      if (slot < plan.cap) slots[ci * plan.cap + slot] = i;
    }
    return { counts, slots };
  }
  function cellOf(plan, p) {
    return [0, 1, 2].map((a) => Math.min(plan.dimX - 1, Math.max(0, Math.floor((p[a] - plan.gridMin) / plan.cellSize))));
  }
  function cellIndex(plan, c) {
    return (c[1] * plan.dimZ + c[2]) * plan.dimX + c[0];
  }
  function dist32(a, b) {
    const dx = f(a[0] - b[0]), dy = f(a[1] - b[1]), dz = f(a[2] - b[2]);
    return f(Math.sqrt(f(f(f(dx * dx) + f(dy * dy)) + f(dz * dz))));
  }
  function judgeTwin(pts, plan, grid) {
    const n = pts.length;
    const flags = new Uint32Array(n);
    const dmin = new Float64Array(n);
    const dimMax = plan.dimX - 1;
    for (let i = 0; i < n; i++) {
      const P = pts[i];
      if (!P.alive) { flags[i] = 0; dmin[i] = 0; continue; }
      const splitDist = f(SPH_JUDGE_SPLIT_RATIO * P.h);
      const mergeDist = f(SPH_JUDGE_MERGE_RATIO * P.h);
      const cell = cellOf(plan, P.pos);
      let minR2 = 1e30;
      let uncertain = false;
      for (let dz = -SPH_JUDGE_SCAN_CELLS; dz <= SPH_JUDGE_SCAN_CELLS; dz++) {
        for (let dy = -SPH_JUDGE_SCAN_CELLS; dy <= SPH_JUDGE_SCAN_CELLS; dy++) {
          for (let dx = -SPH_JUDGE_SCAN_CELLS; dx <= SPH_JUDGE_SCAN_CELLS; dx++) {
            const cc = [
              Math.min(dimMax, Math.max(0, cell[0] + dx)),
              Math.min(dimMax, Math.max(0, cell[1] + dy)),
              Math.min(dimMax, Math.max(0, cell[2] + dz)),
            ];
            const ci = cellIndex(plan, cc);
            const raw = grid.counts[ci];
            if (raw > plan.cap) uncertain = true;
            const cnt = Math.min(raw, plan.cap);
            for (let s = 0; s < cnt; s++) {
              const j = grid.slots[ci * plan.cap + s];
              if (j === i || !pts[j].alive) continue;
              const ddx = f(P.pos[0] - pts[j].pos[0]);
              const ddy = f(P.pos[1] - pts[j].pos[1]);
              const ddz = f(P.pos[2] - pts[j].pos[2]);
              const r2 = f(f(f(ddx * ddx) + f(ddy * ddy)) + f(ddz * ddz));
              if (r2 < minR2) minR2 = r2;
            }
          }
        }
      }
      const dm = f(Math.sqrt(minR2));
      dmin[i] = dm;
      if (uncertain) flags[i] = SPH_JUDGE_FLAG_UNCERTAIN;
      else if (P.level === 0 && dm < splitDist) flags[i] = SPH_JUDGE_FLAG_SPLIT;
      else if (P.level === 1 && dm > mergeDist) flags[i] = SPH_JUDGE_FLAG_MERGE;
    }
    return { flags, dmin };
  }
  function judgeFull(pts) {
    const n = pts.length;
    const flags = new Uint32Array(n);
    const dmin = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const P = pts[i];
      if (!P.alive) { flags[i] = 0; dmin[i] = 0; continue; }
      let m = Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i || !pts[j].alive) continue;
        const d = dist32(P.pos, pts[j].pos);
        if (d < m) m = d;
      }
      dmin[i] = m;
      const splitDist = f(SPH_JUDGE_SPLIT_RATIO * P.h);
      const mergeDist = f(SPH_JUDGE_MERGE_RATIO * P.h);
      if (P.level === 0 && m < splitDist) flags[i] = SPH_JUDGE_FLAG_SPLIT;
      else if (P.level === 1 && m > mergeDist) flags[i] = SPH_JUDGE_FLAG_MERGE;
    }
    return { flags, dmin };
  }
  const setsOf = (flags) => ({
    split: new Set([...flags.keys()].filter((i) => flags[i] & SPH_JUDGE_FLAG_SPLIT)),
    merge: new Set([...flags.keys()].filter((i) => flags[i] & SPH_JUDGE_FLAG_MERGE)),
    uncertain: new Set([...flags.keys()].filter((i) => flags[i] & SPH_JUDGE_FLAG_UNCERTAIN)),
  });

  // Scene: dense level-0 cluster (split candidates),
  // sparse level-1 cluster (merge candidates), a
  // mid-density level-0 field (no candidates), in
  // isolated-scene units (h = 0.30 / 0.30 * 2^(-1/3)).
  const H0 = 0.30;
  function lattice(cx, cy, cz, nx, ny, nz, sp, level) {
    const out = [];
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
      out.push({
        pos: [cx + (x - (nx - 1) / 2) * sp, cy + (y - (ny - 1) / 2) * sp, cz + (z - (nz - 1) / 2) * sp],
        level, h: level === 0 ? H0 : H0 * H_FACTOR, alive: true,
      });
    }
    return out;
  }
  const scene = [
    ...lattice(0, 0, 0, 6, 6, 6, 0.18, 0),       // dense coarse: dmin 0.18 < 0.225
    ...lattice(6, 0, 0, 4, 4, 4, 0.90, 1),       // sparse fine: dmin 0.90 > 0.476
    ...lattice(-6, 0, 0, 5, 5, 5, 0.45, 0),      // mid coarse: dmin 0.45, no candidate
    ...lattice(0, 6, 0, 4, 4, 4, 0.18, 1),       // dense fine: no candidate (level gate)
  ];
  const plan = resolveSphGrid(H0, 7, scene.length);
  check('twin scene: plan resolves cellSize = h and cap 16',
    plan.cellSize === H0 && plan.cap === 16, `cell=${plan.cellSize} cap=${plan.cap}`);
  const grid = buildGrid(scene, plan);
  let maxOcc = 0;
  for (const c of grid.counts) if (c > maxOcc) maxOcc = c;
  check('twin scene: build has no overflow (max occupancy <= cap)',
    maxOcc <= plan.cap, `maxOcc=${maxOcc}`);

  const ref = judgeFull(scene);
  const got = judgeTwin(scene, plan, grid);
  const rs = setsOf(ref.flags), gs = setsOf(got.flags);
  check('twin (no overflow): split candidate sets are exactly equal',
    rs.split.size === gs.split.size && [...rs.split].every((i) => gs.split.has(i)),
    `ref=${rs.split.size} got=${gs.split.size}`);
  check('twin (no overflow): merge candidate sets are exactly equal',
    rs.merge.size === gs.merge.size && [...rs.merge].every((i) => gs.merge.has(i)),
    `ref=${rs.merge.size} got=${gs.merge.size}`);
  check('twin (no overflow): nobody is uncertain, and the scene exercises both rules',
    gs.uncertain.size === 0 && rs.split.size === 216 && rs.merge.size === 64,
    `uncertain=${gs.uncertain.size} split=${rs.split.size} merge=${rs.merge.size}`);
  let dminOk = true;
  for (let i = 0; i < scene.length; i++) {
    const mergeDist = SPH_JUDGE_MERGE_RATIO * scene[i].h;
    if (scene[i].alive && ref.dmin[i] <= mergeDist && got.dmin[i] !== ref.dmin[i]) dminOk = false;
  }
  check('twin (no overflow): grid dmin is bit-equal wherever it can decide a classification', dminOk);

  // Forced overflow: the same scene through a cap-4
  // plan (the stage-0 cap-sweep form).
  const planLow = { ...plan, cap: 4 };
  const gridLow = buildGrid(scene, planLow);
  const gotLow = judgeTwin(scene, planLow, gridLow);
  const ls = setsOf(gotLow.flags);
  check('twin (overflow): the dense cells overflow and uncertainty is declared',
    ls.uncertain.size > 0, `uncertain=${ls.uncertain.size}`);
  check('twin (overflow): uncertain particles are in no candidate set',
    [...ls.uncertain].every((i) => !ls.split.has(i) && !ls.merge.has(i)));
  check('twin (overflow): no false candidates (grid sets stay subsets of full-search sets)',
    [...ls.split].every((i) => rs.split.has(i)) && [...ls.merge].every((i) => rs.merge.has(i)));
  let exactOk = true;
  for (let i = 0; i < scene.length; i++) {
    if (!ls.uncertain.has(i) && gotLow.flags[i] !== ref.flags[i]) exactOk = false;
  }
  check('twin (overflow): every non-uncertain particle still classifies exactly', exactOk);

  // Dead slots: kill the dense cluster's even indices —
  // the dead are neither judged nor neighbours, so the
  // candidate sets must shrink to exactly the
  // full-search-over-alive sets.
  const sceneDead = scene.map((p, i) => (i < 216 && i % 2 === 0 ? { ...p, alive: false } : p));
  const gridDead = buildGrid(sceneDead, plan);
  const refDead = judgeFull(sceneDead);
  const gotDead = judgeTwin(sceneDead, plan, gridDead);
  const rd = setsOf(refDead.flags), gd = setsOf(gotDead.flags);
  check('twin (dead slots): candidate sets equal the full-search-over-alive sets',
    rd.split.size === gd.split.size && [...rd.split].every((i) => gd.split.has(i))
    && rd.merge.size === gd.merge.size && [...rd.merge].every((i) => gd.merge.has(i))
    && gd.uncertain.size === 0,
    `split ref=${rd.split.size} got=${gd.split.size}`);
  check('twin (dead slots): dead particles carry no flags',
    sceneDead.every((p, i) => p.alive || gotDead.flags[i] === 0));

  // Threshold margins: pairs straddling both ratio
  // thresholds (margins >= 0.02, f32-safe).
  const pairs = [];
  const pairAt = (cx, d, level) => {
    pairs.push({ pos: [cx - d / 2, 0, 0], level, h: level === 0 ? H0 : H0 * H_FACTOR, alive: true });
    pairs.push({ pos: [cx + d / 2, 0, 0], level, h: level === 0 ? H0 : H0 * H_FACTOR, alive: true });
  };
  pairAt(-6, 0.20, 0);  // < 0.225 -> split
  pairAt(-2, 0.25, 0);  // > 0.225 -> none
  pairAt(2, 0.44, 1);   // < 0.476 -> none
  pairAt(6, 0.52, 1);   // > 0.476 -> merge
  const planPairs = resolveSphGrid(H0, 7, pairs.length);
  const gridPairs = buildGrid(pairs, planPairs);
  const refPairs = judgeFull(pairs);
  const gotPairs = judgeTwin(pairs, planPairs, gridPairs);
  check('twin (margins): classifications straddle both thresholds as expected',
    gotPairs.flags[0] === SPH_JUDGE_FLAG_SPLIT && gotPairs.flags[2] === 0
    && gotPairs.flags[4] === 0 && gotPairs.flags[6] === SPH_JUDGE_FLAG_MERGE
    && [...gotPairs.flags].every((fl, i) => fl === refPairs.flags[i]),
    [...gotPairs.flags].join(','));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
