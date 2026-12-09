// FIX-S4-SLEEPING — S4 finding #10 (PARTIALLY verified: only
// the two confirmed items are fixed here):
//  (1) the publish params' sleepDelay was written once at
//      creation from the Sleeping config, with no update
//      path — while the state machine itself re-reads its
//      config on every step, so any later config change
//      would silently leave the publication packing with a
//      stale delay;
//  (3) packSleepAttrValue returned -0 for a sleeping
//      particle with a non-positive delay (the packing's
//      spec: a sleeper publishes exactly -1) and passed a
//      NaN timer through as NaN into the published copy.
// NOT in scope (contract-level observations, left as
// judgement points in the record): the capacity-0 binding
// question and the [-1, 1] vs [0, 1] range contract.
import { build } from 'esbuild';
import { unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-s4-sleeping-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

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
        SLEEPING_CONSUMER_WGSL, packSleepAttrValue,
        createWebgpuSleepingConsumer, updateSleepingConsumerSleepDelay,
      } from './lib/webgpuSleepingConsumer.ts';
      export { createWebgpuSleeping, SLEEPING_INTERNAL_DEFAULTS } from './lib/webgpuSleeping.ts';
      export { createWebgpuFreeList } from './lib/webgpuFreeList.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SLEEPING_CONSUMER_WGSL, packSleepAttrValue,
  createWebgpuSleepingConsumer, updateSleepingConsumerSleepDelay,
  createWebgpuSleeping, SLEEPING_INTERNAL_DEFAULTS, createWebgpuFreeList,
} = lib;

// ---- regressions: the packing's established cases -------------------------
check('regression: awake calm progress is timer / delay', packSleepAttrValue(false, 0.25, 0.5) === 0.5);
check('regression: awake progress clamps at 1', packSleepAttrValue(false, 3, 0.5) === 1);
check('regression: a sleeper at timer >= delay publishes exactly -1',
  packSleepAttrValue(true, 0.5, 0.5) === -1 && packSleepAttrValue(true, 2, 0.5) === -1);
check('regression: sleeping negates a partial progress', packSleepAttrValue(true, 0.25, 0.5) === -0.5);
check('regression: awake with a non-positive delay publishes 0', packSleepAttrValue(false, 1, 0) === 0);

// ---- #10-3: the packing's two confirmed defects ---------------------------
{
  const v = packSleepAttrValue(true, 1, 0);
  check('#10-3: a sleeper with a zero delay publishes exactly -1 (not -0)',
    v === -1 && !Object.is(v, -0), `got ${Object.is(v, -0) ? '-0' : v}`);
  check('#10-3: a sleeper with a negative delay publishes exactly -1',
    packSleepAttrValue(true, 0.5, -2) === -1, `got ${packSleepAttrValue(true, 0.5, -2)}`);
  const nanAwake = packSleepAttrValue(false, NaN, 0.5);
  check('#10-3: a NaN timer publishes a finite 0 while awake',
    nanAwake === 0 && Number.isFinite(nanAwake), `got ${nanAwake}`);
  check('#10-3: a NaN timer still publishes the sleeper form -1',
    packSleepAttrValue(true, NaN, 0.5) === -1, `got ${packSleepAttrValue(true, NaN, 0.5)}`);
  check('#10-3: the WGSL publish pass carries the same non-positive-delay sleeper rule',
    SLEEPING_CONSUMER_WGSL.includes('else if (sleeping)'));
}

// ---- #10-1: the params update path ----------------------------------------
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
      submit: () => {},
    },
    createCommandEncoder: () => { throw new Error('not used by this suite'); },
  };
  return { device, calls };
}
{
  const { device, calls } = mockDevice();
  const sl = createWebgpuSleeping(device, 64);
  const fl = createWebgpuFreeList(device, 64);
  const cs = createWebgpuSleepingConsumer(device, sl, fl);
  const paramsWrites = () => calls.writes.filter((w) => w.buffer === cs.paramsBuf);
  check('regression: creation writes the config delay into the publish params once',
    paramsWrites().length === 1
      && paramsWrites()[0].data[0] === SLEEPING_INTERNAL_DEFAULTS.sleepDelay,
    `writes=${paramsWrites().length} first=${paramsWrites()[0]?.data[0]}`);
  check('#10-1: an update path for the publish delay exists',
    typeof updateSleepingConsumerSleepDelay === 'function');
  if (typeof updateSleepingConsumerSleepDelay === 'function') {
    updateSleepingConsumerSleepDelay(device, cs, 0.9);
    check('#10-1: the update rewrites the publish params with the new delay',
      paramsWrites().length === 2 && paramsWrites()[1].data[0] === Math.fround(0.9),
      `writes=${paramsWrites().length} last=${paramsWrites().at(-1)?.data[0]}`);
  } else {
    check('#10-1: the update rewrites the publish params with the new delay', false, 'no update export');
  }
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
