// lib/webgpuPipelineCache.ts
// HOTSPOT-17: per-device cache of WebGPU shader modules and
// compute pipelines.
//
// Why: every pipeline in lib/webgpuCompute.ts is guarded by a
// per-state signature, but recreating the compute *state*
// itself (preset switching does this) rebuilt every WGSL
// module and pipeline from scratch — FLIP's eleven pipelines
// plus vel/pos/fluid, DEM, MPM, the live-rule programs and
// the SPH velocity variant, and the PBR renderer's three in
// lib/gpgpuPbrRender.ts. Shader modules and compute pipelines
// are immutable once created, so a pipeline built for one
// state can serve a later state on the SAME device, provided
// the cache key identifies the pipeline completely.
//
// Key design (the safety core of this unit): a cached pipeline
// is returned only when ALL of the following match exactly:
//   1. the device object (the cache lives in a WeakMap keyed
//      by the device, so pipelines never cross devices);
//   2. the full WGSL source — the map key carries a dual
//      cyrb53 hash + the source length, and the stored entry
//      is verified with a full string equality check before
//      a hit is returned, so a hash collision can never
//      substitute a different shader (on a collision the
//      probe moves to a suffixed slot instead);
//   3. the entry point name;
//   4. the layout, as a canonical key derived mechanically
//      from the layout's own descriptor data:
//        - 'auto' layouts: the layout is derived by the
//          driver from (2)+(3), so nothing more is needed;
//        - explicit layouts: the canonical serialisation of
//          every bind-group-layout descriptor in order —
//          every entry field (binding, visibility, and the
//          full buffer / texture / sampler sub-descriptors)
//          is serialised with sorted keys, so changing any
//          field of any entry changes the key;
//        - custom layouts (a layout object built by a table
//          builder): the caller passes a key derived from the
//          same table data the builder consumes, plus a
//          factory used only on a miss.
//      On an explicit-layout miss the cache itself creates
//      the bind group layouts and the pipeline layout from
//      the very descriptors the key was derived from, so the
//      key and the layout can never drift apart.
//   No pipeline in the covered code uses shader `constants`
//   (overrides), pipeline labels, or a second stage, so no
//   other descriptor field exists to include; if one is ever
//   added at a call site it must be added to the key there.
//
// Bind groups are unaffected: every dispatch site in
// lib/webgpuCompute.ts builds its bind groups from
// `pipeline.getBindGroupLayout(0)`, i.e. from whichever
// pipeline object the state holds, so a shared pipeline
// carries its own (equivalent) layout with it.
//
// Device loss: when a store is created for a device with a
// `lost` promise, the store is cleared as soon as that
// promise settles. A lost device's pipelines must never be
// handed out again; `clearWebgpuPipelineCache` is also
// exported for explicit invalidation (and for tests).
//
// Bounds: each device store holds at most
// WEBGPU_PIPELINE_CACHE_MAX_ENTRIES pipelines (and the same
// number of modules); beyond that the oldest entry is
// evicted. Dynamic WGSL (the live-rule programs) therefore
// cannot grow the cache without bound.

export const WEBGPU_PIPELINE_CACHE_MAX_ENTRIES = 256;

/** The slice of GPUDevice the cache needs. Structural, so the
 * PBR renderer's narrowed device type can use it too. */
export interface PipelineCacheDevice {
  createShaderModule: (desc: { code: string }) => GPUShaderModule;
  createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => GPUBindGroupLayout;
  createPipelineLayout: (desc: { bindGroupLayouts: GPUBindGroupLayout[] }) => GPUPipelineLayout;
  createComputePipeline: (desc: {
    layout: GPUPipelineLayout | 'auto';
    compute: { module: GPUShaderModule; entryPoint: string };
  }) => GPUComputePipeline;
  lost?: Promise<unknown>;
}

export type PipelineCacheLayoutSpec =
  | { kind: 'auto' }
  | { kind: 'explicit'; bindGroupLayoutDescriptors: readonly GPUBindGroupLayoutDescriptor[] }
  | { kind: 'custom'; key: string; createLayout: () => GPUPipelineLayout };

export interface PipelineCacheRequest {
  code: string;
  entryPoint: string;
  layout: PipelineCacheLayoutSpec;
}

/** Canonical serialisation of plain descriptor data: object
 * keys sorted, `undefined` fields dropped (WebGPU treats an
 * absent field and an undefined one identically — both take
 * the descriptor default), arrays kept in order. Two layouts
 * produce the same key only if every retained field matches. */
export function canonicalDescriptorKey(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number' || t === 'boolean') return String(value);
  if (t === 'undefined') return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalDescriptorKey(v)).join(',')}]`;
  }
  if (t === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalDescriptorKey(rec[k])}`).join(',')}}`;
  }
  // Functions / symbols / bigints never appear in a layout
  // descriptor; serialise by type so they cannot alias a
  // plain value's key.
  return `<${t}>`;
}

/** The layout half of a pipeline cache key, derived from the
 * layout spec itself (see the header for the three kinds). */
export function pipelineLayoutKey(layout: PipelineCacheLayoutSpec): string {
  if (layout.kind === 'auto') return 'auto';
  if (layout.kind === 'custom') return `custom:${layout.key}`;
  return `explicit:${canonicalDescriptorKey(layout.bindGroupLayoutDescriptors)}`;
}

function hashCode(code: string): string {
  // cyrb53, two seeds, plus the length: a bucket key only.
  // Identity is always confirmed by full string equality
  // against the stored entry before a hit is returned.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < code.length; i++) {
    const ch = code.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${code.length}:${(h2 >>> 0).toString(16)}-${(h1 >>> 0).toString(16)}`;
}

interface ModuleEntry {
  code: string;
  module: GPUShaderModule;
}

interface PipelineEntry {
  code: string;
  entryPoint: string;
  layoutKey: string;
  pipeline: GPUComputePipeline;
}

interface DeviceStore {
  modules: Map<string, ModuleEntry>;
  pipelines: Map<string, PipelineEntry>;
  moduleHits: number;
  moduleMisses: number;
  pipelineHits: number;
  pipelineMisses: number;
}

const stores = new WeakMap<object, DeviceStore>();

function storeFor(device: PipelineCacheDevice): DeviceStore {
  let store = stores.get(device);
  if (store) return store;
  store = {
    modules: new Map(),
    pipelines: new Map(),
    moduleHits: 0,
    moduleMisses: 0,
    pipelineHits: 0,
    pipelineMisses: 0,
  };
  stores.set(device, store);
  // Device-lost invalidation: a settled `lost` promise means
  // this device is gone; drop everything built on it. The
  // guard mirrors initWebGPUCompute's own handling — a
  // partial implementation or test double without a lost
  // promise simply has nothing to attach.
  try {
    if (device.lost && typeof device.lost.then === 'function') {
      const captured = store;
      device.lost.then(() => {
        captured.modules.clear();
        captured.pipelines.clear();
      }, () => { /* a rejected lost promise clears nothing */ });
    }
  } catch { /* attaching must never break creation */ }
  return store;
}

function evictOldest<V>(map: Map<string, V>): void {
  const first = map.keys().next();
  if (!first.done) map.delete(first.value);
}

/** Return the shader module for `code` on this device,
 * creating it only the first time this exact source is seen
 * on this device. Modules are immutable, so sharing one
 * across pipelines and states is safe. */
export function getOrCreateShaderModule(
  device: PipelineCacheDevice,
  code: string,
): GPUShaderModule {
  const store = storeFor(device);
  const baseKey = hashCode(code);
  for (let probe = 0; ; probe++) {
    const key = probe === 0 ? baseKey : `${baseKey}#${probe}`;
    const existing = store.modules.get(key);
    if (!existing) {
      store.moduleMisses++;
      if (store.modules.size >= WEBGPU_PIPELINE_CACHE_MAX_ENTRIES) evictOldest(store.modules);
      const module = device.createShaderModule({ code });
      store.modules.set(key, { code, module });
      return module;
    }
    if (existing.code === code) {
      store.moduleHits++;
      return existing.module;
    }
    // Hash collision with a different source: probe on. The
    // full-string comparison above is what makes this safe.
  }
}

/** Return the compute pipeline identified by (code,
 * entryPoint, layout) on this device, creating it — module,
 * bind group layouts and pipeline layout included — only on
 * the first request with that exact identity. */
export function getOrCreateComputePipeline(
  device: PipelineCacheDevice,
  request: PipelineCacheRequest,
): GPUComputePipeline {
  const store = storeFor(device);
  const layoutKey = pipelineLayoutKey(request.layout);
  const baseKey = `${hashCode(request.code)}|${request.entryPoint}|${layoutKey}`;
  for (let probe = 0; ; probe++) {
    const key = probe === 0 ? baseKey : `${baseKey}#${probe}`;
    const existing = store.pipelines.get(key);
    if (!existing) {
      store.pipelineMisses++;
      const module = getOrCreateShaderModule(device, request.code);
      let layout: GPUPipelineLayout | 'auto';
      if (request.layout.kind === 'auto') {
        layout = 'auto';
      } else if (request.layout.kind === 'custom') {
        layout = request.layout.createLayout();
      } else {
        const bindGroupLayouts = request.layout.bindGroupLayoutDescriptors.map(
          (desc) => device.createBindGroupLayout(desc),
        );
        layout = device.createPipelineLayout({ bindGroupLayouts });
      }
      if (store.pipelines.size >= WEBGPU_PIPELINE_CACHE_MAX_ENTRIES) evictOldest(store.pipelines);
      const pipeline = device.createComputePipeline({
        layout,
        compute: { module, entryPoint: request.entryPoint },
      });
      store.pipelines.set(key, {
        code: request.code,
        entryPoint: request.entryPoint,
        layoutKey,
        pipeline,
      });
      return pipeline;
    }
    if (
      existing.code === request.code
      && existing.entryPoint === request.entryPoint
      && existing.layoutKey === layoutKey
    ) {
      store.pipelineHits++;
      return existing.pipeline;
    }
    // Key collision (hash or layout-key probe): try the next
    // slot rather than returning a different pipeline.
  }
}

/** Drop every cached module and pipeline for this device.
 * Called automatically on device loss; exported for tests
 * and for any future explicit invalidation point. */
export function clearWebgpuPipelineCache(device: PipelineCacheDevice): void {
  const store = stores.get(device);
  if (!store) return;
  store.modules.clear();
  store.pipelines.clear();
}

/** Cache occupancy and hit/miss counters for one device
 * (diagnostics and tests; null when the device has no store). */
export function getWebgpuPipelineCacheStats(device: PipelineCacheDevice): {
  modules: number;
  pipelines: number;
  moduleHits: number;
  moduleMisses: number;
  pipelineHits: number;
  pipelineMisses: number;
} | null {
  const store = stores.get(device);
  if (!store) return null;
  return {
    modules: store.modules.size,
    pipelines: store.pipelines.size,
    moduleHits: store.moduleHits,
    moduleMisses: store.moduleMisses,
    pipelineHits: store.pipelineHits,
    pipelineMisses: store.pipelineMisses,
  };
}
