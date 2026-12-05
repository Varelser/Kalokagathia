// Audit fix unit 1 (audit 2-1) dedicated test: WebGPU init
// race + silent death.
// (a) source pins for the wiring in both files;
// (b) a behavioural twin of the generation-guard flow the
// effect now uses, exercised with deferred promises.
import fs from 'node:fs';
import { join } from 'node:path';

const CWD = process.cwd();
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// ---------- (a) source pins ----------
const compute = read('lib/webgpuCompute.ts');
const di = compute.indexOf('adapter.requestDevice failed');
ok('requestDevice failure is reported explicitly', di > 0);
const tryIdx = compute.lastIndexOf('try {', di);
const assignIdx = compute.indexOf('device = await adapter.requestDevice({', tryIdx);
ok('requestDevice is awaited inside the try', tryIdx > 0 && assignIdx > tryIdx && assignIdx < di);
const catchSeg = compute.slice(di, di + 400);
ok('requestDevice failure returns null (the no-adapter path)', catchSeg.includes('return null;'));
ok('device is declared before the try', compute.includes('let device: GPUDevice;'));

const runtime = read('components/useGpgpuRuntime.ts');
ok('init generation ref exists', runtime.includes('const webgpuInitGenRef = useRef(0);'));
ok('init stamps its generation', runtime.includes('const initGen = ++webgpuInitGenRef.current;'));
const thenIdx = runtime.indexOf('const initGen = ++webgpuInitGenRef.current;');
const thenSeg = runtime.slice(thenIdx, thenIdx + 2600);
ok('stale completion destroys its own state', thenSeg.includes('if (state) destroyWebGPUCompute(state);'));
ok('stale completion returns before settling', thenSeg.indexOf('if (state) destroyWebGPUCompute(state);') < thenSeg.indexOf('noteGpgpuBackendSettled(getSceneGeneration());'));
ok('init has a catch handler', thenSeg.includes('}).catch((err: unknown) => {'));
const catchIdx = thenSeg.indexOf('}).catch((err: unknown) => {');
const catchSeg2 = thenSeg.slice(catchIdx, catchIdx + 700);
ok('catch settles the backend wait', catchSeg2.includes('noteGpgpuBackendSettled(getSceneGeneration());'));
ok('catch ignores stale generations', catchSeg2.includes('if (initGen !== webgpuInitGenRef.current) return;'));
ok('cleanup bumps the generation', runtime.includes('webgpuInitGenRef.current++;'));

// ---------- (b) behavioural twin of the guard ----------
function makeRuntime() {
  return {
    gen: 0,
    state: null,
    destroyed: [],
    settled: 0,
    errors: [],
  };
}
function startInit(rt, promise) {
  const initGen = ++rt.gen;
  promise.then((state) => {
    if (initGen !== rt.gen) {
      if (state) rt.destroyed.push(state);
      return;
    }
    rt.settled++;
    rt.state = state;
  }).catch((err) => {
    if (initGen !== rt.gen) return;
    rt.errors.push(err);
    rt.settled++;
  });
}
function deferred() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// stale resolve: destroyed, not installed, not settled
{
  const rt = makeRuntime();
  const a = deferred(); const b = deferred();
  startInit(rt, a.p);
  startInit(rt, b.p);
  a.resolve('stateA');
  await tick();
  ok('stale init state is destroyed', rt.destroyed.length === 1 && rt.destroyed[0] === 'stateA');
  ok('stale init does not install', rt.state === null);
  ok('stale init does not settle', rt.settled === 0);
  b.resolve('stateB');
  await tick();
  ok('current init installs', rt.state === 'stateB');
  ok('current init settles once', rt.settled === 1);
}
// current reject: caught, settled, no state
{
  const rt = makeRuntime();
  const a = deferred();
  startInit(rt, a.p);
  a.reject(new Error('boom'));
  await tick();
  ok('current rejection is caught and logged', rt.errors.length === 1);
  ok('current rejection settles the wait', rt.settled === 1);
  ok('current rejection leaves state null', rt.state === null);
}
// stale reject: fully ignored
{
  const rt = makeRuntime();
  const a = deferred(); const b = deferred();
  startInit(rt, a.p);
  startInit(rt, b.p);
  a.reject(new Error('stale boom'));
  await tick();
  ok('stale rejection is ignored', rt.errors.length === 0 && rt.settled === 0);
  b.resolve(null);
  await tick();
  ok('null state (no WebGPU) still settles', rt.settled === 1 && rt.state === null);
}
// cleanup bump: an in-flight init becomes stale
{
  const rt = makeRuntime();
  const a = deferred();
  startInit(rt, a.p);
  rt.gen++; // cleanup
  a.resolve('lateState');
  await tick();
  ok('post-cleanup completion is stale', rt.destroyed.length === 1 && rt.state === null && rt.settled === 0);
}

console.log(`${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);
