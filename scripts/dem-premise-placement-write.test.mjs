// DEM premise work regression pin (2026-12-02): the
// diagnostic placement write port (registration
// DEM_PLAN10_ANGLE_REMEASURE section 3). Pins the
// wiring: the lib function writes the current ping's
// INPUT buffers, zeroes the DEM angular velocity xyz
// while preserving the generation counter in w, the
// frame context publishes the ping selector, and the
// diag hook entry delegates to the lib function. The
// behavioural proof lives in premise checks 6-1 / 6-2
// on the real GPU, not in this pin.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const lib = readFileSync(join(ROOT, 'lib', 'webgpuCompute.ts'), 'utf8');
check('lib: the placement write function is exported',
  lib.includes('export async function writeWebGPUParticlePlacement('));
check('lib: the write targets the ping input buffers',
  lib.includes('const posBuf = pingIsA ? state.posABuf : state.posBBuf;')
  && lib.includes('const velBuf = pingIsA ? state.velABuf : state.velBBuf;'));
check('lib: positions and velocities go through queue.writeBuffer at the slot offset',
  lib.includes('state.device.queue.writeBuffer(posBuf, byteOffset, posData.buffer as ArrayBuffer, posData.byteOffset, posData.byteLength);')
  && lib.includes('state.device.queue.writeBuffer(velBuf, byteOffset, velData.buffer as ArrayBuffer, velData.byteOffset, velData.byteLength);'));
check('lib: the angular velocity write preserves w (the generation counter)',
  lib.includes('zeroed[i * 4 + 3] = before[i * 4 + 3];'));
check('lib: the post-write readback verifies zeroing and generation preservation',
  lib.includes('if (after[i * 4] !== 0 || after[i * 4 + 1] !== 0 || after[i * 4 + 2] !== 0) angVelZeroed = false;')
  && lib.includes('if (after[i * 4 + 3] !== before[i * 4 + 3]) genPreserved = false;'));
check('lib: the write is confirmed by a device readback of the pos/vel range',
  lib.includes('const posAfterRead = await readRange(posBuf);')
  && lib.includes('posVelMaxDeviation = Math.max('));
check('lib: the pre-write position is read back for the displacement evidence',
  lib.includes('const posBeforeRead = await readRange(posBuf);'));
check('lib: out-of-range writes are refused',
  lib.includes('return { ok: false, error: `range [${start}, ${start + count}) exceeds particle count ${N}` };'));

const aov = readFileSync(join(ROOT, 'components', 'gpgpuDiagnosticAov.ts'), 'utf8');
check('context: the frame context carries the WebGPU ping selector',
  aov.includes('webgpuPingIsA?: boolean;'));

const scene = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
check('context: the frame build publishes the ping selector',
  scene.includes('webgpuPingIsA: routing.useWebGPU ? webgpuPingIsARef.current : undefined,'));
check('hook: the diag entry exists and delegates to the lib function',
  scene.includes('writeParticlePlacement: (')
  && scene.includes('return writeWebGPUParticlePlacement(ctx.webgpuState, ctx.webgpuPingIsA, start, positions, velocities);'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
