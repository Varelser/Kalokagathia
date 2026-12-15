// FIX-S2-RUNNER — ScriptBakeRunner lifecycle failures
// (review S2 #3/#4):
//  (1) a Worker error before the ready handshake must
//      settle ensureReady waiters (was: hang forever);
//  (2) a failed handshake (ready:false) must drop the
//      Worker so the next bake respawns (was: the settled
//      failure was reused forever);
//  (3) a synchronous postMessage throw must disarm the
//      frame-cap timer (was: the leaked timer later
//      killed whatever Worker was current);
//  (4) disposing during the handshake settles waiters.
import { build } from 'esbuild';
import {mkdtempSync,  writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.fix-s2-runner-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'fix-s2-runner-ready-')), 'bundle.mjs');
writeFileSync(ENTRY, [
  `export { GpgpuScriptBakeRunner } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBakeRunner.ts'))};`,
  `export { GpgpuScriptBakeStore, scriptBakeInputsFromInitialData } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBake.ts'))};`,
].join('\n'));
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const { GpgpuScriptBakeRunner, GpgpuScriptBakeStore, scriptBakeInputsFromInitialData } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noHang = async (p, name) => {
  const raced = await Promise.race([p.then((v) => ({ v })), sleep(2000).then(() => ({ hung: true }))]);
  ok(!raced.hung, `${name}: settles (no deadlock)`);
  return raced.v;
};

function goodOutputs(count, fill = 0.25) {
  const mk = (n) => { const a = new Float32Array(n).fill(fill); return a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength); };
  return { pos: mk(count * 3), vel: mk(count * 3), age: mk(count), 'channel:rand': mk(count) };
}

class FakeWorker {
  constructor(script) {
    this.script = script;
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
    this.bakeCount = 0;
  }
  postMessage(msg) {
    if (msg && msg.kind === 'init') {
      if (this.script.errorBeforeReady) {
        setTimeout(() => { if (!this.terminated) this.onerror?.(new Error('boom')); }, 5);
        return;
      }
      const delay = this.script.readyDelayMs ?? 0;
      setTimeout(() => {
        if (this.terminated) return;
        this.onmessage?.({ data: this.script.readyReply ?? { ready: true, pyodideVersion: '0.26.4', stages: {} } });
      }, delay);
      return;
    }
    this.bakeCount += 1;
    if (this.script.throwOnBake === this.bakeCount) throw new Error('DataCloneError (simulated)');
    setTimeout(() => {
      if (this.terminated) return;
      this.onmessage?.({ data: { id: msg.id, ok: true, outputs: goodOutputs(msg.count), workerExecMs: 1, pyodideVersion: '0.26.4' } });
    }, 0);
  }
  terminate() { this.terminated = true; }
}

const ENABLED = {
  gpgpuScriptEnabled: true,
  gpgpuScriptTarget: 'attrBake',
  gpgpuScriptSource: 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 0]\n',
  gpgpuScriptSeed: 42,
};
const COUNT = 8;
function makeInputs() {
  const posData = new Float32Array(COUNT * 4);
  const velData = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT * 4; i++) { posData[i] = i / 10; velData[i] = i / 20; }
  return scriptBakeInputsFromInitialData(posData, velData);
}
function makeRunner(script, opts = {}) {
  const state = { factoryCalls: 0, workers: [] };
  const store = new GpgpuScriptBakeStore(ENABLED);
  const runner = new GpgpuScriptBakeRunner(store, {
    workerFactory: () => { state.factoryCalls += 1; const w = new FakeWorker(script); state.workers.push(w); return w; },
    assetIndexUrl: 'https://example.invalid/app/pyodide/0.26.4/',
    frameTimeoutMs: opts.frameTimeoutMs ?? 500,
    totalTimeoutMs: 5000,
  });
  return { runner, state };
}

// (1) error before ready: the bake fails, and the next
// bake respawns and succeeds.
{
  const script = { errorBeforeReady: true };
  const { runner, state } = makeRunner(script);
  const r1 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'error-before-ready bake');
  ok(r1 && r1.ok === false, 'error-before-ready bake fails');
  script.errorBeforeReady = false;
  const r2 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'bake after error');
  ok(r2 && r2.ok === true && state.factoryCalls === 2, 'bake after error respawns and succeeds', `factoryCalls=${state.factoryCalls}`);
  runner.dispose();
}

// (2) ready:false: first bake fails, second respawns.
{
  const script = { readyReply: { ready: false, error: 'pyodide load failed' } };
  const { runner, state } = makeRunner(script);
  const r1 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'ready-false bake');
  ok(r1 && r1.ok === false, 'ready-false bake fails');
  script.readyReply = undefined;
  const r2 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'bake after ready-false');
  ok(r2 && r2.ok === true && state.factoryCalls === 2, 'bake after ready-false respawns and succeeds', `factoryCalls=${state.factoryCalls}`);
  runner.dispose();
}

// (3) postMessage throw on the first bake: the call
// fails at once, and the disarmed timer must not kill
// the Worker afterwards — the second bake reuses it.
{
  const script = { throwOnBake: 1 };
  const { runner, state } = makeRunner(script, { frameTimeoutMs: 80 });
  const r1 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'throwing bake');
  ok(r1 && r1.ok === false, 'throwing bake fails');
  await sleep(200); // past the frame cap: a leaked timer would fire here
  const r2 = await noHang(runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] }), 'bake after throw');
  ok(r2 && r2.ok === true && state.factoryCalls === 1 && state.workers[0].terminated === false,
    'worker survives the disarmed timer and is reused', `factoryCalls=${state.factoryCalls} terminated=${state.workers[0].terminated}`);
  runner.dispose();
}

// (4) dispose during the handshake settles the waiter.
{
  const script = { readyDelayMs: 5000 };
  const { runner } = makeRunner(script);
  const pending = runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  await sleep(20);
  runner.dispose();
  const r = await noHang(pending, 'bake disposed mid-handshake');
  ok(r && r.ok === false, 'bake disposed mid-handshake fails');
}

console.log(`fix-s2-runner: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
