// FIX-MED-SCRIPTBAKE-PROVENANCE-SEED (#237) — the MED-03
// provenance record gains the seed.
//
// What is pinned here:
// (a) recordGoodBake with a full provenance records the
//     provenance's seed, even when the standing config's
//     seed has already moved on (the seed-only mid-flight
//     swap: the record must say what the bake actually ran
//     with, not what the config claims now);
// (b) the fallback discipline matches sourceHash/target:
//     no provenance at all, and provenance without a seed,
//     both fall back to the current config's seed;
// (c) through the runner (scripted fake Worker): the plan's
//     seed is what lands in the record — for bakeOne, for
//     bakeFrames, and when the config's seed is swapped
//     while the bake is in flight.
//
// The stamping gate itself (whether the output hash may be
// stamped onto a swapped config) is #167 FIX-R2-MED-
// SCRIPTBAKE's scope and is NOT asserted here; this unit
// owns the record's truthfulness only.
//
// Run: node scripts/fix-med-scriptbake-provenance-seed.test.mjs

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let checks = 0;
const check = (name, cond) => {
  checks += 1;
  if (!cond) { failures += 1; console.error(`FAIL: ${name}`); }
};

async function load(rel) {
  const out = await build({
    entryPoints: [join(ROOT, rel)], bundle: true, format: 'esm',
    write: false, logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

const S = await load('lib/gpgpuScriptBake.ts');
const R = await load('lib/gpgpuScriptBakeRunner.ts');

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const OUT = { pos: new Float32Array([1, 2, 3]) };

// ---- (a) the record carries the executed seed -------------------------------
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSeed: 7 });
  const rec = store.recordGoodBake(OUT, HASH_A, {
    sourceHash: HASH_B, target: 'attrBake', seed: 42,
  });
  check('a full provenance: the record seed is the provenance seed, not the current seed',
    rec.seed === 42 && store.lastGoodBake.seed === 42);
  check('a full provenance: sourceHash/target still come from the provenance',
    rec.sourceHash === HASH_B && rec.target === 'attrBake');
}
{
  // The seed-only swap, store level: the bake ran with seed
  // 42; by completion time the standing config says 9.
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSeed: 42 });
  const applied = store.applyConfig({ gpgpuScriptSeed: 9 });
  check('a swap setup: a seed-only applyConfig stands', applied.ok === true && store.current.gpgpuScriptSeed === 9);
  const rec = store.recordGoodBake(OUT, HASH_A, {
    sourceHash: S.hashScriptSource(''), target: 'attrBake', seed: 42,
  });
  check('a seed-only swap: the record still says the bake ran with seed 42',
    rec.seed === 42 && rec.seed !== store.current.gpgpuScriptSeed);
}

// ---- (b) fallback discipline --------------------------------------------------
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSeed: 11 });
  const rec = store.recordGoodBake(OUT, HASH_A);
  check('b no provenance: the record seed falls back to the current seed', rec.seed === 11);
}
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSeed: 13 });
  const rec = store.recordGoodBake(OUT, HASH_A, { sourceHash: HASH_B, target: 'fieldBake' });
  check('b provenance without seed: the record seed falls back to the current seed',
    rec.seed === 13 && rec.sourceHash === HASH_B && rec.target === 'fieldBake');
}

// ---- (c) through the runner ---------------------------------------------------

function goodOutputs(count, fill = 0.25) {
  const mk = (n) => {
    const a = new Float32Array(n).fill(fill);
    return a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
  };
  return {
    pos: mk(count * 3),
    vel: mk(count * 3),
    age: mk(count),
    'channel:rand': mk(count),
  };
}

class FakeWorker {
  constructor(script) {
    this.script = script;
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
    this.lastBake = null;
  }
  postMessage(msg) {
    if (msg && msg.kind === 'init') {
      setTimeout(() => {
        if (this.terminated) return;
        this.onmessage?.({ data: { ready: true, pyodideVersion: '0.26.4', stages: { readyTotalMs: 0 } } });
      }, 0);
      return;
    }
    this.lastBake = msg;
    const delay = this.script.delayMs ?? 0;
    setTimeout(() => {
      if (this.terminated) return;
      this.onmessage?.({
        data: { id: msg.id, ok: true, outputs: goodOutputs(msg.count), workerExecMs: 1, pyodideVersion: '0.26.4' },
      });
    }, delay);
  }
  terminate() { this.terminated = true; }
}

function makeRunner(script, config) {
  const store = new S.GpgpuScriptBakeStore(config);
  const runner = new R.GpgpuScriptBakeRunner(store, {
    workerFactory: () => new FakeWorker(script),
    assetIndexUrl: 'https://example.invalid/app/pyodide/0.26.4/',
  });
  return { store, runner };
}

const COUNT = 8;
function makeInputs() {
  const posData = new Float32Array(COUNT * 4);
  const velData = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT * 4; i++) { posData[i] = i / 10; velData[i] = i / 20; }
  return S.scriptBakeInputsFromInitialData(posData, velData);
}
const ENABLED = {
  gpgpuScriptEnabled: true,
  gpgpuScriptTarget: 'attrBake',
  gpgpuScriptSource: 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 0]\n',
  gpgpuScriptSeed: 42,
};

{
  const { store, runner } = makeRunner({}, ENABLED);
  const res = await runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  check('c bakeOne: the record seed is the plan seed',
    res.ok === true && store.lastGoodBake !== null && store.lastGoodBake.seed === 42);
  runner.dispose();
}
{
  // Mid-flight swap through the runner: the plan resolves
  // with seed 42, the Worker takes 60ms, and the standing
  // config's seed is swapped to 9 while it runs.
  const { store, runner } = makeRunner({ delayMs: 60 }, ENABLED);
  const pending = runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  await new Promise((r) => setTimeout(r, 20));
  const applied = store.applyConfig({ gpgpuScriptSeed: 9 });
  const res = await pending;
  check('c mid-flight swap: the bake still succeeds and the config swap stands',
    res.ok === true && applied.ok === true && store.current.gpgpuScriptSeed === 9);
  check('c mid-flight swap: the record says the bake ran with seed 42, not the swapped 9',
    store.lastGoodBake !== null && store.lastGoodBake.seed === 42);
  runner.dispose();
}
{
  const { store, runner } = makeRunner({}, ENABLED);
  const res = await runner.bakeFrames([
    { inputs: makeInputs(), declaredChannels: ['rand'] },
    { inputs: makeInputs(), declaredChannels: ['rand'] },
  ]);
  check('c bakeFrames: the final record seed is the plan seed',
    res.ok === true && store.lastGoodBake !== null && store.lastGoodBake.seed === 42);
  runner.dispose();
}

console.log(`fix-med-scriptbake-provenance-seed: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
