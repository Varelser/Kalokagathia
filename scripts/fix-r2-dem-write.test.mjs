// FIX-R2-DEM-WRITE (REVIEW2 DEM-4) — the placement
// write writeWebGPUParticlePlacement: (1) inputs were
// written to the buffers with no finiteness check,
// (2) a null positions / velocities threw a TypeError
// instead of returning a formed error, and (3)
// readRange created its staging buffer outside the
// try, so a createBuffer failure rejected the whole
// placement write instead of degrading to a null
// readback.
//
// The fix: a null / undefined check before the length
// access returning { ok: false, error: 'positions and
// velocities are required' }; a finiteness scan over
// the converted Float32Arrays (so a value beyond
// float32 range is refused as the Infinity it converts
// to) that writes nothing and returns a formed error;
// and readRange's createBuffer moved inside the try
// (destroy only when creation succeeded). The normal
// write path is unchanged.
//
// Behavioural checks drive the real
// writeWebGPUParticlePlacement against a fake device
// with real backing stores. On the unmodified tree 16
// checks FAIL (the three defects and the fixed-form
// source pins); the 10 guard checks pass there too.
// (Re-created 2026-12-05 for the re-implementation;
// the original file was lost with the isolated tree.)
// Run: node scripts/fix-r2-dem-write.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-write-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-write-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// Node has no WebGPU globals; the lib reads them at call
// time. Installed via Reflect.set on purpose (see the
// pairlatch test for why a plain assignment is avoided).
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { writeWebGPUParticlePlacement } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { writeWebGPUParticlePlacement } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake device with real backing stores ───────────────
// texSize 4 → N = 16 particles → buffers of 16*16 = 256
// bytes = 64 floats.
class FakeBuf {
  constructor(size) {
    this.data = new Float32Array(size / 4);
    this.mapState = 'unmapped';
    this.destroyed = false;
  }
  async mapAsync() { this.mapState = 'mapped'; }
  getMappedRange(off, size) { return this.data.buffer.slice(off, off + size); }
  unmap() { this.mapState = 'unmapped'; }
  destroy() { this.destroyed = true; }
}

function makeDevice() {
  const device = {
    writeCalls: [],
    failCreate: false,
    createBuffer({ size }) {
      if (device.failCreate) throw new Error('createBuffer failed');
      return new FakeBuf(size);
    },
    createCommandEncoder() {
      return {
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) {
          const s = new Float32Array(src.data.buffer, srcOff, size / 4);
          const d = new Float32Array(dst.data.buffer, dstOff, size / 4);
          d.set(s);
        },
        finish() { return {}; },
      };
    },
    queue: {
      submit() {},
      writeBuffer(buf, off, data, dataOff, size) {
        device.writeCalls.push(buf);
        const src = new Float32Array(data, dataOff, size / 4);
        const dst = new Float32Array(buf.data.buffer, off, size / 4);
        dst.set(src);
      },
    },
  };
  return device;
}

function makeState(device, dem = null) {
  return {
    texSize: 4,
    device,
    posABuf: new FakeBuf(256), posBBuf: new FakeBuf(256),
    velABuf: new FakeBuf(256), velBBuf: new FakeBuf(256),
    dem,
  };
}

const good = (n, base = 0) => Array.from({ length: n }, (_, i) => base + i * 0.25);
const attempt = async (fn) => {
  try { return { resolved: true, value: await fn() }; }
  catch (e) { return { resolved: false, error: e }; }
};

// ── Defect A: non-finite inputs must be refused, writing nothing ──
const nonFiniteCases = [
  ['A1 NaN in positions', [NaN, 0, 0, 0], good(4)],
  ['A2 +Infinity in velocities', good(4), [Infinity, 0, 0, 0]],
  ['A3 -Infinity in positions', [-Infinity, 0, 0, 0], good(4)],
  ['A4 1e39 in positions (float32 overflow)', [1e39, 0, 0, 0], good(4)],
];
for (const [name, pos, vel] of nonFiniteCases) {
  const device = makeDevice();
  const state = makeState(device);
  const r = await attempt(() => writeWebGPUParticlePlacement(state, true, 0, pos, vel));
  check(`${name} is refused with a formed error`,
    r.resolved && r.value.ok === false, r.resolved ? JSON.stringify(r.value) : `rejected: ${r.error}`);
  check(`${name} writes nothing`, device.writeCalls.length === 0,
    `writeCalls=${device.writeCalls.length}`);
}

// ── Defect B: null / undefined inputs return a formed error ──
{
  const device = makeDevice();
  const state = makeState(device);
  const r = await attempt(() => writeWebGPUParticlePlacement(state, true, 0, null, good(4)));
  check('B1 null positions resolves with ok:false',
    r.resolved && r.value.ok === false, r.resolved ? JSON.stringify(r.value) : `rejected: ${r.error}`);
}
{
  const device = makeDevice();
  const state = makeState(device);
  const r = await attempt(() => writeWebGPUParticlePlacement(state, true, 0, good(4), undefined));
  check('B2 undefined velocities resolves with ok:false',
    r.resolved && r.value.ok === false, r.resolved ? JSON.stringify(r.value) : `rejected: ${r.error}`);
}
{
  const device = makeDevice();
  const state = makeState(device);
  const r = await attempt(() => writeWebGPUParticlePlacement(state, true, 0, null, null));
  check('B3 both null returns the required-inputs error',
    r.resolved && r.value.ok === false && r.value.error === 'positions and velocities are required',
    r.resolved ? JSON.stringify(r.value) : `rejected: ${r.error}`);
}

// ── Defect C: createBuffer failure degrades to null readbacks ──
{
  const device = makeDevice();
  device.failCreate = true;
  const state = makeState(device);
  const r = await attempt(() => writeWebGPUParticlePlacement(state, true, 0, good(4, 1), good(4, 2)));
  check('C1 createBuffer failure still completes the write (no rejection)',
    r.resolved && r.value.ok === true, r.resolved ? JSON.stringify(r.value) : `rejected: ${r.error}`);
  check('C2 the write itself is still issued when readback creation fails',
    device.writeCalls.includes(state.posABuf) && device.writeCalls.includes(state.velABuf),
    `writeCalls=${device.writeCalls.length}`);
}

// ── Fixed-form source pins (absent on the unmodified tree) ──
{
  const src = readFileSync(join(ROOT, 'lib/webgpuCompute.ts'), 'utf8');
  const region = src.slice(src.indexOf('export async function writeWebGPUParticlePlacement'));
  check('P1 pin: the finiteness refusal is in the source',
    region.includes("'positions and velocities must contain only finite values'"));
  check('P2 pin: the required-inputs refusal is in the source',
    region.includes("'positions and velocities are required'"));
  check('P3 pin: readRange destroys its staging buffer only when created',
    region.includes('staging?.destroy()'));
}

// ── Guard checks (pass on both trees) ──────────────────
{
  const device = makeDevice();
  const state = makeState(device);
  const r = await writeWebGPUParticlePlacement(state, true, 2, good(12, 1), good(12, 5));
  check('G1 a normal write succeeds and echoes start / count',
    r.ok === true && r.start === 2 && r.count === 3 && r.demActive === false);
  check('G2 the readback deviation after a normal write is 0',
    r.posVelMaxDeviation === 0, `deviation=${r.posVelMaxDeviation}`);
  check('G3 ping A writes go to the A buffers',
    device.writeCalls.includes(state.posABuf) && device.writeCalls.includes(state.velABuf)
      && !device.writeCalls.includes(state.posBBuf) && !device.writeCalls.includes(state.velBBuf));
}
{
  const device = makeDevice();
  const state = makeState(device);
  await writeWebGPUParticlePlacement(state, false, 0, good(4, 1), good(4, 2));
  check('G4 ping B writes go to the B buffers',
    device.writeCalls.includes(state.posBBuf) && device.writeCalls.includes(state.velBBuf)
      && !device.writeCalls.includes(state.posABuf));
}
{
  const device = makeDevice();
  const state = makeState(device);
  state.posABuf.data.set([9, 8, 7, 6], 8); // slot 2 xyzw, before the write
  const r = await writeWebGPUParticlePlacement(state, true, 2, good(4, 1), good(4, 2));
  check('G5 posBefore reports the previous first-slot xyz',
    r.ok === true && JSON.stringify(r.posBefore) === JSON.stringify([9, 8, 7]),
    `posBefore=${JSON.stringify(r.posBefore)}`);
}
{
  const device = makeDevice();
  const angVelBuf = new FakeBuf(256);
  // generation counters (w) = 100 + slot; xyz nonzero.
  for (let i = 0; i < 16; i++) angVelBuf.data.set([0.5, 0.6, 0.7, 100 + i], i * 4);
  const state = makeState(device, { angVelBuf });
  const r = await writeWebGPUParticlePlacement(state, true, 0, good(8, 1), good(8, 2));
  check('G6 with DEM active the angular velocity xyz is zeroed',
    r.ok === true && r.demActive === true && r.angVelZeroed === true);
  check('G7 with DEM active the generation counter (w) is preserved',
    r.ok === true && r.genPreserved === true
      && JSON.stringify(r.angVelWBefore) === JSON.stringify([100, 101])
      && JSON.stringify(r.angVelWAfter) === JSON.stringify([100, 101]));
}
{
  const device = makeDevice();
  const state = makeState(device);
  const r1 = await writeWebGPUParticlePlacement(state, true, 16, good(4), good(4));
  const r2 = await writeWebGPUParticlePlacement(state, true, 0, good(8), good(4));
  const r3 = await writeWebGPUParticlePlacement(state, true, 14, good(12), good(12));
  check('G8 an out-of-range start is refused', r1.ok === false);
  check('G9 a length mismatch is refused', r2.ok === false);
  check('G10 a range exceeding the particle count is refused', r3.ok === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
