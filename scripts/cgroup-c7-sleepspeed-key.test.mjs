// C-group C7 key-ification (plan A) — the particle Sleeping
// calm threshold sleepSpeed becomes a registry key,
// gpgpuParticleSleepSpeed (default 2.5).
//
// What this suite pins:
//   - registration: the key exists in the five registry
//     places (defaults / type / catalog / descriptions /
//     ai-control) with the agreed shape, and the type
//     declaration is present (tsc covers the rest);
//   - the default pin (re-pointed): the source of truth for
//     the value 2.5 is now the key default — the key default,
//     the WGSL module default (SLEEPING_INTERNAL_DEFAULTS)
//     and the CPU core default (DEFAULT_PARTICLE_SLEEP_CONFIG)
//     must all agree, and the remaining five fields of the
//     two module defaults still mirror each other exactly;
//   - plan A scope: sleepDelay is NOT keyed (both module
//     defaults keep 0.5), and the rigid-body lineage is not
//     driven by the key (lib/rigidBodies.ts untouched by it);
//   - wiring: the scene passes resolve the key into the
//     frame params, and the compute step applies it to the
//     sleeping state's stored config inside the gated
//     consumption block, before the encode;
//   - encode path: the params block carries the stored
//     config's sleepSpeed, so the mutation the wiring
//     performs is exactly what reaches the GPU params;
//   - CPU twin regression: the twin driven with the key
//     default behaves identically to the twin driven with
//     the plain internal-constant defaults (the key-driven
//     form == the internal-constant form at the default),
//     and a changed key value moves the behaviour in the
//     ladder's direction (a 1.0-speed calm field sleeps at
//     2.5 and never sleeps at 0.25).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.cgroup-c7-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// WebGPU host constants the module reads inside functions
// (same stubs as the wave C sleeping suite).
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
        SLEEPING_INTERNAL_DEFAULTS,
        createWebgpuSleeping, encodeSleepingStep,
      } from './lib/webgpuSleeping.ts';
      export {
        ParticleSleepManager, DEFAULT_PARTICLE_SLEEP_CONFIG,
      } from './lib/particleSleeping.ts';
      export { APP_STATE_DEFAULT_GPGPU } from './lib/appStateDefaultGpgpu.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
      export { getParameterDescription } from './lib/parameterDescriptions.ts';
      export { AI_SPEC_BY_KEY } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const lib = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
const {
  SLEEPING_INTERNAL_DEFAULTS,
  createWebgpuSleeping, encodeSleepingStep,
  ParticleSleepManager, DEFAULT_PARTICLE_SLEEP_CONFIG,
  APP_STATE_DEFAULT_GPGPU, PARAMETER_CATALOG,
  getParameterDescription, AI_SPEC_BY_KEY,
} = lib;

const KEY = 'gpgpuParticleSleepSpeed';

// ── Registration ────────────────────────────────────────────
{
  check('key default exists in the gpgpu defaults and is 2.5',
    APP_STATE_DEFAULT_GPGPU[KEY] === 2.5,
    String(APP_STATE_DEFAULT_GPGPU[KEY]));
  const entry = PARAMETER_CATALOG.find((e) => e.key === KEY);
  check('catalog entry exists (global tab, 0..10 step 0.05)',
    !!entry && entry.tab === 'global' && entry.min === 0 && entry.max === 10 && entry.step === 0.05,
    JSON.stringify(entry));
  const desc = getParameterDescription(KEY);
  check('description exists', typeof desc === 'string' && desc.length > 0);
  const spec = AI_SPEC_BY_KEY.get(KEY);
  check('ai-control spec exists as a number with the catalog range',
    !!spec && spec.kind === 'number' && spec.min === 0 && spec.max === 10 && spec.step === 0.05,
    JSON.stringify(spec));
  const types = readFileSync(join(ROOT, 'types', 'configGpgpu.ts'), 'utf8');
  check('config type declares the key as number',
    types.includes('gpgpuParticleSleepSpeed: number;'));
}

// ── Default pin (re-pointed at the key) ─────────────────────
{
  check('key default === WGSL module default === CPU core default === 2.5',
    APP_STATE_DEFAULT_GPGPU[KEY] === 2.5
    && SLEEPING_INTERNAL_DEFAULTS.sleepSpeed === APP_STATE_DEFAULT_GPGPU[KEY]
    && DEFAULT_PARTICLE_SLEEP_CONFIG.sleepSpeed === APP_STATE_DEFAULT_GPGPU[KEY]);
  const d = SLEEPING_INTERNAL_DEFAULTS;
  const t = DEFAULT_PARTICLE_SLEEP_CONFIG;
  check('the other five fields of the module defaults still mirror exactly',
    d.sleepDelay === t.sleepDelay && d.wakeDeltaV === t.wakeDeltaV
    && d.wakeAccel === t.wakeAccel && d.neighbourWakeSpeed === t.neighbourWakeSpeed
    && d.zeroVelocityOnSleep === t.zeroVelocityOnSleep);
}

// ── Plan A scope ────────────────────────────────────────────
{
  check('sleepDelay is not keyed (no key, defaults keep 0.5)',
    !('gpgpuParticleSleepDelay' in APP_STATE_DEFAULT_GPGPU)
    && DEFAULT_PARTICLE_SLEEP_CONFIG.sleepDelay === 0.5
    && SLEEPING_INTERNAL_DEFAULTS.sleepDelay === 0.5);
  const rigid = readFileSync(join(ROOT, 'lib', 'rigidBodies.ts'), 'utf8');
  check('rigid-body lineage is not driven by the key',
    !rigid.includes(KEY) && !rigid.includes('APP_STATE_DEFAULT_GPGPU'));
}

// ── Wiring pins ─────────────────────────────────────────────
{
  const passes = readFileSync(join(ROOT, 'components', 'gpgpuSimulationPasses.ts'), 'utf8');
  check('scene passes resolve the key into the frame params',
    passes.includes('particleSleepSpeed: config.gpgpuParticleSleepSpeed,'));
  const compute = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
  check('frame params declare particleSleepSpeed',
    compute.includes('particleSleepSpeed?: number;'));
  const gateAt = compute.indexOf('state.sleepingConsumption && state.sleeping && state.sleepingConsumer && delta > 0');
  const applyAt = compute.indexOf('state.sleeping.config.sleepSpeed = f.particleSleepSpeed;');
  const encodeAt = compute.indexOf('encodeSleepingStep(device, state.sleeping, enc,', gateAt);
  check('the key value is applied to the stored config inside the gated block, before the encode',
    gateAt >= 0 && applyAt > gateAt && encodeAt > applyAt,
    `gate=${gateAt} apply=${applyAt} encode=${encodeAt}`);
}

// ── Encode path carries the stored config ───────────────────
function mockDevice() {
  const calls = { writes: [] };
  const device = {
    createShaderModule: ({ code }) => ({ code }),
    createBindGroupLayout: (desc) => ({ desc }),
    createPipelineLayout: ({ bindGroupLayouts }) => ({ bindGroupLayouts }),
    createComputePipeline: (desc) => ({
      desc, getBindGroupLayout: (i) => desc.layout.bindGroupLayouts[i],
    }),
    createBuffer: (desc) => {
      const buf = { desc, destroyed: 0, destroy() { this.destroyed += 1; } };
      return buf;
    },
    createBindGroup: (desc) => ({ desc }),
    queue: {
      writeBuffer: (buffer, offset, data) => calls.writes.push({ buffer, offset, data }),
    },
  };
  return { device, calls };
}
function mockEncoder() {
  return {
    beginComputePass: () => ({
      setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {},
    }),
  };
}
{
  const { device, calls } = mockDevice();
  const sl = createWebgpuSleeping(device, 256);
  const velBuf = { desc: { size: 256 * 16 }, destroy() {} };
  const paramsSleepSpeed = () => {
    const w = calls.writes.find((x) => x.buffer === sl.paramsBuf);
    return new Float32Array(w.data)[1];
  };
  calls.writes.length = 0;
  encodeSleepingStep(device, sl, mockEncoder(), { dt: 1 / 60, velocities: velBuf });
  check('params carry the default sleepSpeed 2.5', paramsSleepSpeed() === 2.5,
    String(paramsSleepSpeed()));
  // Exactly the mutation the wiring performs at the encode site.
  sl.config.sleepSpeed = 0.5;
  calls.writes.length = 0;
  encodeSleepingStep(device, sl, mockEncoder(), { dt: 1 / 60, velocities: velBuf });
  check('params carry the key-driven sleepSpeed after the wiring mutation',
    paramsSleepSpeed() === 0.5, String(paramsSleepSpeed()));
}

// ── CPU twin regression ─────────────────────────────────────
{
  const DT = 1 / 60;
  const N = 512;
  const runCalmField = (sleepSpeed) => {
    const mgr = new ParticleSleepManager(N, { sleepSpeed });
    const vel = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) vel[i * 3] = 1.0; // |v| = 1.0 for all
    const counts = [];
    for (let s = 0; s < 120; s++) {
      mgr.step({ dt: DT, velocities: vel });
      counts.push(mgr.sleepingCount);
    }
    return counts;
  };
  const keyDriven = runCalmField(APP_STATE_DEFAULT_GPGPU[KEY]);
  const internalConst = runCalmField(DEFAULT_PARTICLE_SLEEP_CONFIG.sleepSpeed);
  check('key-driven form (key default) is step-identical to the internal-constant form',
    JSON.stringify(keyDriven) === JSON.stringify(internalConst));
  check('the calm field is fully asleep at the default by step 120',
    keyDriven[119] === N, String(keyDriven[119]));
  const lowered = runCalmField(0.25);
  check('a lowered key value (0.25, inside the ladder discriminating range) keeps the 1.0-speed field awake',
    lowered.every((c) => c === 0), JSON.stringify(lowered.slice(-3)));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
