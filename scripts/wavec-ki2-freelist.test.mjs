// Wave C, foundation item 2 — product wiring of the GPU free
// list / alive list (lib/webgpuFreeList.ts + the lazy state in
// lib/webgpuCompute.ts).
//
// The isolated WGSL was verified on real GPU in the Ki-2 gate
// (foundation-impl/ki2-freelist/wgsl/GPU_GATE_RECORD.md). This
// suite pins what the wave C wiring adds on top of it:
//
//   - candidate B bind configuration: FREELIST_BINDINGS /
//     FREELIST_ENTRY_BINDINGS against the WGSL's static use
//     per entry point, and the storage counts (max 7 for
//     despawn — inside the default per-stage limit of 8, so
//     Ki-2 does not depend on raised requiredLimits);
//   - the WGSL semantics carried over unchanged (atomic
//     stack, generation CAS, SPAWN_FAIL, no stealing, the
//     indirect-args formula, ascending initial hand-out);
//   - the host wiring against a mock GPUDevice: per-entry
//     layouts, pipeline constants, buffer sizes / usages, the
//     params split (spawn vs despawn buffers at binding 4),
//     encode dispatch shapes, and destroy coverage;
//   - the webgpuCompute.ts wiring (state field, lazy ensure,
//     destroy hook) and that stepWebGPUCompute does not touch
//     the free list (default behaviour unchanged);
//   - mechanism equivalence with the product CPU twin
//     (lib/freeList.ts GpuFreeList) at the level the docs
//     claim: the heap twin and the WGSL stack agree on alive
//     counts, per-entity accept / reject outcomes, exhaustion
//     behaviour and indirect args. Slot IDENTITY is
//     mechanism-specific (heap order vs stack order) and is
//     not asserted.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'wavec-ki2-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the module reads inside functions.
// defineProperty, not assignment: this repo's tsconfig has
// allowJs over the whole tree, and a globalThis.X = assignment
// in a test file would shadow the @webgpu/types globals for
// tsc across the whole program (observed in practice).
// The stub objects must carry the COMPLETE member sets of the
// real WebGPU constants, at their spec values: a partial stub
// still shadows the ambient type — with the narrow type — and
// every product-code reference to a missing member (e.g.
// GPUBufferUsage.UNIFORM / MAP_READ in lib/webgpuCompute.ts)
// then fails tsc with TS2339 (observed: 10 errors, build rc=2,
// which kept Ki-2 out of v2.34.0). Values the module actually
// reads are unchanged, so test behaviour is unchanged.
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

await build({
  stdin: {
    contents: `
      export {
        FREELIST_WGSL, FREELIST_BINDINGS, FREELIST_ENTRY_BINDINGS,
        FREELIST_ENTRY_POINTS, FREELIST_SPAWN_FAIL,
        FREELIST_DEFAULT_MAX_BATCH,
        createEntryPointBindGroupLayout, createWebgpuFreeList,
        destroyWebgpuFreeList, encodeFreeListInit, encodeFreeListSpawn,
        encodeFreeListDespawn, encodeFreeListCompact,
      } from './lib/webgpuFreeList.ts';
      export { GpuFreeList, mulberry32 } from './lib/freeList.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  FREELIST_WGSL, FREELIST_BINDINGS, FREELIST_ENTRY_BINDINGS,
  FREELIST_ENTRY_POINTS, FREELIST_SPAWN_FAIL, FREELIST_DEFAULT_MAX_BATCH,
  createEntryPointBindGroupLayout, createWebgpuFreeList,
  destroyWebgpuFreeList, encodeFreeListInit, encodeFreeListSpawn,
  encodeFreeListDespawn, encodeFreeListCompact,
  GpuFreeList, mulberry32,
} = lib;

// ── Binding declarations vs WGSL text ───────────────────────
{
  const declRe = /@binding\((\d+)\)\s+var<storage,\s*(read_write|read)>\s+(\w+)/g;
  const decls = [];
  let m;
  while ((m = declRe.exec(FREELIST_WGSL)) !== null) {
    decls.push({
      binding: Number(m[1]),
      name: m[3],
      type: m[2] === 'read' ? 'read-only-storage' : 'storage',
    });
  }
  check('WGSL declares exactly the FREELIST_BINDINGS table',
    JSON.stringify(decls) === JSON.stringify(FREELIST_BINDINGS.map((d) => ({ ...d }))),
    JSON.stringify(decls));
}

// ── Per-entry-point static use vs FREELIST_ENTRY_BINDINGS ──
function entryBody(wgsl, entryName) {
  const start = wgsl.indexOf(`fn ${entryName}(`);
  if (start < 0) return '';
  // Entry points close with a brace at column 0; slicing to
  // the next entry would absorb its leading comment block.
  const end = wgsl.indexOf('\n}\n', start);
  return wgsl.slice(start, end < 0 ? wgsl.length : end);
}
{
  const nameToBinding = new Map(FREELIST_BINDINGS.map((d) => [d.name, d.binding]));
  for (const [key, entryName] of Object.entries(FREELIST_ENTRY_POINTS)) {
    const body = entryBody(FREELIST_WGSL, entryName);
    const used = new Set();
    for (const [name, binding] of nameToBinding) {
      if (new RegExp(`\\b${name}\\b`).test(body)) used.add(binding);
    }
    const table = new Set(FREELIST_ENTRY_BINDINGS[key]);
    check(`entry ${entryName}: WGSL static use === FREELIST_ENTRY_BINDINGS.${key}`,
      used.size === table.size && [...used].every((b) => table.has(b)),
      `wgsl=${[...used].sort()} table=${[...table].sort()}`);
  }
  const counts = Object.entries(FREELIST_ENTRY_BINDINGS)
    .map(([k, v]) => [k, v.length]);
  const max = Math.max(...counts.map(([, n]) => n));
  check('candidate B: max storage bindings per stage is 7 (despawn), all <= 8',
    max === 7 && counts.every(([, n]) => n <= 8), JSON.stringify(counts));
  check('candidate B: despawn is the maximum entry (7)',
    FREELIST_ENTRY_BINDINGS.despawn.length === 7);
}

// ── WGSL semantics pins (carried over from the gate form) ──
{
  check('generation CAS gates the free (despawn)',
    FREELIST_WGSL.includes('atomicCompareExchangeWeak(&generations[index], gen, gen + 1u)'));
  check('spawn failure writes SPAWN_FAIL and allocates nothing',
    FREELIST_WGSL.includes('spawnResults[op] = vec2<u32>(SPAWN_FAIL, 0u);')
    && FREELIST_SPAWN_FAIL === 0xffffffff);
  check('no stealing path in the WGSL (policy separation kept)',
    !FREELIST_WGSL.includes('spawnOrSteal') && !FREELIST_WGSL.includes('fn steal'));
  check('indirect args formula matches the twin ([ceil(alive/64),1,1])',
    FREELIST_WGSL.includes('indirectArgs[0] = (n + WORKGROUP - 1u) / WORKGROUP;')
    && FREELIST_WGSL.includes('const WORKGROUP: u32 = 64u;'));
  check('init hands out ascending indices first',
    FREELIST_WGSL.includes('freeStack[i] = cap - 1u - i;'));
  check('compact is a separate reset + append pair (no cross-workgroup ordering assumed)',
    FREELIST_WGSL.includes('fn compact_reset_main()') && FREELIST_WGSL.includes('fn compact_main('));
}

// ── Host wiring against a mock device ───────────────────────
function mockDevice() {
  const calls = { layouts: [], pipelines: [], buffers: [], bindGroups: [], writes: [] };
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: (desc) => { calls.layouts.push(desc); return { desc }; },
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createComputePipeline: (desc) => {
      calls.pipelines.push(desc);
      return { desc, getBindGroupLayout: (i) => desc.layout.bindGroupLayouts[i] };
    },
    createBuffer: (desc) => {
      const buf = { desc, destroyed: 0, destroy() { this.destroyed += 1; } };
      calls.buffers.push(buf);
      return buf;
    },
    createBindGroup: (desc) => { calls.bindGroups.push(desc); return { desc }; },
    queue: {
      writeBuffer: (buffer, offset, data) => calls.writes.push({ buffer, offset, data }),
    },
  };
  return { device, calls };
}
{
  const { device, calls } = mockDevice();
  const fl = createWebgpuFreeList(device, 1024, 128);
  check('six pipelines are created, one per entry point',
    calls.pipelines.length === 6
    && JSON.stringify(calls.pipelines.map((p) => p.compute.entryPoint).sort())
      === JSON.stringify(Object.values(FREELIST_ENTRY_POINTS).sort()));
  check('every pipeline receives the capacity as the cap constant',
    calls.pipelines.every((p) => p.compute.constants.cap === 1024));
  check('each pipeline layout holds exactly its entry subset',
    calls.pipelines.every((p) => {
      const key = Object.keys(FREELIST_ENTRY_POINTS)
        .find((k) => FREELIST_ENTRY_POINTS[k] === p.compute.entryPoint);
      const entries = p.layout.bindGroupLayouts[0].desc.entries;
      return JSON.stringify(entries.map((e) => e.binding))
        === JSON.stringify(FREELIST_ENTRY_BINDINGS[key]);
    }));
  check('layout entries carry compute visibility and the declared buffer types',
    calls.layouts.every((l) => l.entries.every((e) => e.visibility === 4
      && e.buffer.type === FREELIST_BINDINGS.find((d) => d.binding === e.binding).type)));
  check('createEntryPointBindGroupLayout rejects unknown bindings',
    (() => { try { createEntryPointBindGroupLayout(device, FREELIST_BINDINGS, [42]); return false; } catch { return true; } })());
  check('capacity-sized buffers scale with capacity; batch buffers with maxBatch',
    fl.freeStackBuf.desc.size === 1024 * 4 && fl.aliveListBuf.desc.size === 1024 * 4
    && fl.spawnResultsBuf.desc.size === 128 * 8 && fl.despawnOpsBuf.desc.size === 128 * 8
    && fl.despawnStatusBuf.desc.size === 128 * 4 && fl.countersBuf.desc.size === 8);
  check('indirect args buffer carries INDIRECT usage',
    (fl.indirectArgsBuf.desc.usage & 256) !== 0 && fl.indirectArgsBuf.desc.size === 12);
  const spawnBg = calls.bindGroups.find((g) =>
    g.entries.some((e) => e.binding === 5));
  const despawnBg = calls.bindGroups.find((g) =>
    g.entries.some((e) => e.binding === 6));
  check('binding 4 routes to paramsSpawn for spawn and paramsDespawn for despawn',
    spawnBg.entries.find((e) => e.binding === 4).resource.buffer === fl.paramsSpawnBuf
    && despawnBg.entries.find((e) => e.binding === 4).resource.buffer === fl.paramsDespawnBuf
    && fl.paramsSpawnBuf !== fl.paramsDespawnBuf);

  const passes = [];
  const encoder = {
    beginComputePass: () => ({
      pipeline: null, bindGroup: null,
      setPipeline(p) { this.pipeline = p; },
      setBindGroup(i, g) { this.bindGroup = g; },
      dispatchWorkgroups(n) { passes.push({ pipeline: this.pipeline, n }); },
      end() {},
    }),
  };
  encodeFreeListInit(fl, encoder);
  check('init dispatches ceil(cap/256) workgroups',
    passes.length === 1 && passes[0].n === 4 && passes[0].pipeline === fl.pipelines.init);
  passes.length = 0; calls.writes.length = 0;
  encodeFreeListSpawn(device, fl, encoder, 100);
  check('spawn writes its count to paramsSpawn and dispatches ceil(100/64)=2',
    calls.writes.length === 1 && calls.writes[0].buffer === fl.paramsSpawnBuf
    && calls.writes[0].data[0] === 100
    && passes.length === 1 && passes[0].n === 2 && passes[0].pipeline === fl.pipelines.spawn);
  passes.length = 0; calls.writes.length = 0;
  encodeFreeListDespawn(device, fl, encoder, new Uint32Array([3, 0, 9, 1, 12, 0]));
  check('despawn writes ops + count and dispatches ceil(3/64)=1',
    calls.writes.length === 2 && calls.writes[0].buffer === fl.despawnOpsBuf
    && calls.writes[1].buffer === fl.paramsDespawnBuf && calls.writes[1].data[0] === 3
    && passes.length === 1 && passes[0].n === 1 && passes[0].pipeline === fl.pipelines.despawn);
  passes.length = 0;
  encodeFreeListCompact(fl, encoder);
  check('compact encodes reset -> compact -> indirect in order',
    passes.length === 3
    && passes[0].pipeline === fl.pipelines.compactReset && passes[0].n === 1
    && passes[1].pipeline === fl.pipelines.compact && passes[1].n === 4
    && passes[2].pipeline === fl.pipelines.indirect && passes[2].n === 1);
  check('over-batch and odd-length despawn ops are rejected',
    (() => { try { encodeFreeListSpawn(device, fl, encoder, 129); return false; } catch { return true; } })()
    && (() => { try { encodeFreeListDespawn(device, fl, encoder, new Uint32Array([1])); return false; } catch { return true; } })());
  check('default maxBatch is 16384', FREELIST_DEFAULT_MAX_BATCH === 16384);
  destroyWebgpuFreeList(fl);
  check('destroy covers every created buffer exactly once',
    calls.buffers.every((b) => b.destroyed === 1) && calls.buffers.length === 11,
    `buffers=${calls.buffers.length}`);
}

// ── webgpuCompute.ts wiring pins ────────────────────────────
{
  const src = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
  check('webgpuCompute imports the free list module',
    src.includes("from './webgpuFreeList'") && src.includes('createWebgpuFreeList')
    && src.includes('destroyWebgpuFreeList'));
  check('state carries freeList: WebgpuFreeListState | null, initialised null',
    src.includes('freeList: WebgpuFreeListState | null;') && src.includes('freeList: null,'));
  check('ensureWebGPUFreeList creates at pool capacity (texSize^2) only when absent',
    src.includes('export function ensureWebGPUFreeList(state: WebGPUComputeState): WebgpuFreeListState')
    && src.includes('createWebgpuFreeList(state.device, state.texSize * state.texSize)'));
  check('destroyWebGPUCompute destroys the free list when present',
    src.includes('if (state.freeList) destroyWebgpuFreeList(state.freeList);'));
  const stepStart = src.indexOf('export function stepWebGPUCompute(');
  const stepEnd = src.indexOf('export async function readbackWebGPUPositions', stepStart);
  const stepBody = src.slice(stepStart, stepEnd);
  // Follow-up (2026-12-01, Ki-10 consumption stage,
  // lib/webgpuSleepingConsumer.ts): the step now carries
  // the Ki-10 consumption block, which rebuilds the
  // alive flags through this free list — but only behind
  // the default-off gate (state.sleepingConsumption,
  // turned on solely by enableWebGPUSleepingConsumption),
  // so the invariant this pin protects — default
  // behaviour unchanged — is now the gate, not absence:
  // every freeList mention in the step region must lie
  // inside the gated block. The block's shape is pinned
  // by scripts/wavec-ki10-sleeping-consumer.test.mjs.
  const markerAt = stepBody.indexOf('// Foundation Ki-10 consumption');
  const pubAt = stepBody.indexOf('encodeSleepingAttrPublish(state.sleepingConsumer, enc);');
  const closeAt = pubAt >= 0 ? stepBody.indexOf('\n  }\n', pubAt) : -1;
  const outsideBlock = markerAt >= 0 && closeAt >= 0
    ? stepBody.slice(0, markerAt) + stepBody.slice(closeAt + 5)
    : stepBody;
  check('stepWebGPUCompute touches the free list only inside the default-off Ki-10 gate',
    stepStart > 0 && markerAt >= 0 && closeAt >= 0
    && stepBody.includes('if (state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0)')
    && stepBody.includes('if (state.freeList) {')
    && src.includes('sleepingConsumption: false,')
    && !outsideBlock.includes('freeList') && !outsideBlock.includes('FreeList'));
}

// ── Mechanism equivalence with the CPU twin ─────────────────
// JS transliteration of the WGSL stack mechanism (sequential
// thread order; the SET / count outcomes are order-free).
class StackSim {
  constructor(cap) {
    this.cap = cap;
    this.stack = new Int32Array(cap);
    for (let i = 0; i < cap; i++) this.stack[i] = cap - 1 - i;
    this.top = cap;
    this.gen = new Uint32Array(cap);
    this.alive = new Uint8Array(cap);
    this.aliveCount = 0;
  }
  spawnBatch(count) {
    const out = [];
    for (let k = 0; k < count; k++) {
      if (this.top <= 0) { out.push(null); continue; }
      this.top -= 1;
      const slot = this.stack[this.top];
      this.alive[slot] = 1;
      this.aliveCount += 1;
      out.push({ index: slot, generation: this.gen[slot] });
    }
    return out;
  }
  despawn(handle) {
    const { index, generation } = handle;
    if (index < 0 || index >= this.cap || this.alive[index] !== 1) return false;
    if (this.gen[index] !== generation) return false;
    this.gen[index] += 1;
    this.alive[index] = 0;
    this.aliveCount -= 1;
    this.stack[this.top] = index;
    this.top += 1;
    return true;
  }
  indirectArgs() {
    return [Math.ceil(this.aliveCount / 64), 1, 1];
  }
}
{
  const CAP = 256;
  const twin = new GpuFreeList(CAP);
  const sim = new StackSim(CAP);
  const rnd = mulberry32(1234567);
  const entities = []; // { twin: handle|null, sim: handle|null }
  let ok = true;
  let detail = '';
  const expect = (cond, what) => { if (!cond && ok) { ok = false; detail = what; } };
  for (let step = 0; step < 400 && ok; step++) {
    const r = rnd();
    if (r < 0.45) {
      const demand = 1 + Math.floor(rnd() * 24);
      const t = twin.spawnBatch(demand);
      const s = sim.spawnBatch(demand);
      expect(t.length === s.filter((h) => h !== null).length, `spawn success count @${step}`);
      for (let i = 0; i < demand; i++) {
        entities.push({ twin: t[i] ?? null, sim: s[i] });
      }
    } else if (r < 0.9 && entities.length > 0) {
      const i = Math.floor(rnd() * entities.length);
      const e = entities[i];
      if (e.twin && e.sim) {
        const ta = twin.despawn(e.twin);
        const sa = sim.despawn(e.sim);
        expect(ta === sa && ta === true, `despawn own handle @${step}`);
        // Replay: both must reject the same (now stale) handle.
        expect(twin.despawn(e.twin) === false && sim.despawn(e.sim) === false,
          `stale replay rejected @${step}`);
        // Forged next-generation handle: both must reject.
        const tf = { index: e.twin.index, generation: e.twin.generation + 1 };
        const sf = { index: e.sim.index, generation: e.sim.generation + 1 };
        expect(twin.despawn(tf) === false && sim.despawn(sf) === false,
          `forged generation rejected @${step}`);
        entities.splice(i, 1);
      }
    } else {
      twin.compact();
      expect(JSON.stringify(twin.indirectDispatchArgs()) === JSON.stringify(sim.indirectArgs()),
        `indirect args @${step}`);
    }
    expect(twin.aliveCount === sim.aliveCount, `aliveCount @${step}: ${twin.aliveCount} vs ${sim.aliveCount}`);
  }
  check('stack mechanism === CPU twin on counts, accept/reject, exhaustion, indirect args (400 mixed steps)',
    ok, detail);
  // Exhaustion: fill both completely, then both must refuse.
  const freeBefore = CAP - twin.aliveCount;
  const tFill = twin.spawnBatch(CAP * 2);
  const sFill = sim.spawnBatch(CAP * 2);
  check('exhaustion: both fill to capacity and refuse the rest, no stealing',
    twin.aliveCount === CAP && sim.aliveCount === CAP
    && tFill.length === freeBefore
    && sFill.filter((h) => h !== null).length === freeBefore
    && twin.spawn() === null && sim.spawnBatch(1)[0] === null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
