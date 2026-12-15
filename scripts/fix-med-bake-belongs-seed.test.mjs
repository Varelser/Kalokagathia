// FIX-MED-BAKE-BELONGS-SEED (#243) — the MED-7 belonging
// gate (belongsToCurrent) now reads the seed as well.
//
// What is pinned here:
// (a) the core defect: a bake that ran with seed 42 whose
//     completion lands after the standing config's seed was
//     swapped to 9 records truthfully (seed 42, #237) but
//     does NOT stamp its output hash onto the seed-9 config;
// (b) the stamp still lands when the seed matches, when a
//     mid-flight swap returns to the original seed (A->B->A),
//     for a provenance without a seed (the #167 behaviour is
//     preserved exactly: the seed term reduces to true), and
//     for the legacy no-provenance call;
// (c) the seed term never rescues a source/target mismatch;
// (d) through the runner (scripted fake Worker): a seed-only
//     mid-flight swap keeps the bake successful and the
//     record truthful while the stamp stays off the swapped
//     config, and the undisturbed path still stamps.
//
// Run: node scripts/fix-med-bake-belongs-seed.test.mjs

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
const SRC = 'src-a';
const SRC_HASH = S.hashScriptSource(SRC);

// ---- (a) the core: seed-only mid-flight swap, store level ---------------------
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  const applied = store.applyConfig({ gpgpuScriptSeed: 9 });
  check('a setup: the seed-only swap stands', applied.ok === true && store.current.gpgpuScriptSeed === 9);
  const rec = store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('a record: the bake still records with the executed seed 42',
    rec.seed === 42 && store.lastGoodBake.seed === 42);
  check('a stamp: the seed-9 config does NOT inherit the seed-42 bake hash',
    store.current.gpgpuScriptOutputHash !== HASH_A);
}

// ---- (b) the stamp still lands -------------------------------------------------
{
  // Seed matches (no swap): stamps as before.
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('b seed match: the stamp lands', store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  // A->B->A: the seed returns to the executed value before
  // completion, so the identity holds again and it stamps.
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  const back = store.applyConfig({ gpgpuScriptSeed: 9 }).ok
    && store.applyConfig({ gpgpuScriptSeed: 42 }).ok;
  check('b A->B->A setup: both swaps stand', back === true && store.current.gpgpuScriptSeed === 42);
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('b A->B->A: the stamp lands', store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  // Provenance without a seed: the #167 behaviour is
  // preserved (the seed term reduces to true), so a
  // source/target match stamps and a mismatch does not.
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target });
  check('b no-seed provenance, match: the stamp lands (legacy #167 behaviour)',
    store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  store.recordGoodBake(OUT, HASH_A, { sourceHash: HASH_B, target });
  check('b no-seed provenance, source mismatch: no stamp (legacy #167 behaviour)',
    store.current.gpgpuScriptOutputHash !== HASH_A);
}
{
  // Legacy no-provenance call: stamps as before.
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42 });
  store.recordGoodBake(OUT, HASH_A);
  check('b no provenance: the stamp lands as before', store.current.gpgpuScriptOutputHash === HASH_A);
}

// ---- (c) the seed term never rescues a mismatch --------------------------------
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const target = store.current.gpgpuScriptTarget;
  store.recordGoodBake(OUT, HASH_A, { sourceHash: HASH_B, target, seed: 42 });
  check('c seed match but source mismatch: no stamp', store.current.gpgpuScriptOutputHash !== HASH_A);
}
{
  const store = new S.GpgpuScriptBakeStore({ gpgpuScriptSource: SRC, gpgpuScriptSeed: 42, gpgpuScriptEnabled: true });
  const otherTarget = store.current.gpgpuScriptTarget === 'attrBake' ? 'fieldBake' : 'attrBake';
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target: otherTarget, seed: 42 });
  check('c seed match but target mismatch: no stamp', store.current.gpgpuScriptOutputHash !== HASH_A);
}

// ---- (d) through the runner ------------------------------------------------------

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
  // Mid-flight seed swap through the runner: the plan
  // resolves with seed 42, the Worker takes 60ms, and the
  // standing config's seed is swapped to 9 while it runs.
  const { store, runner } = makeRunner({ delayMs: 60 }, ENABLED);
  const pending = runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  await new Promise((r) => setTimeout(r, 20));
  const applied = store.applyConfig({ gpgpuScriptSeed: 9 });
  const res = await pending;
  check('d mid-flight swap: the bake still succeeds and the config swap stands',
    res.ok === true && applied.ok === true && store.current.gpgpuScriptSeed === 9);
  check('d mid-flight swap: the record says the bake ran with seed 42',
    store.lastGoodBake !== null && store.lastGoodBake.seed === 42);
  check('d mid-flight swap: the swapped config is NOT stamped with the bake hash',
    store.lastGoodBake !== null && store.current.gpgpuScriptOutputHash !== store.lastGoodBake.hash);
  runner.dispose();
}
{
  // Undisturbed path: the stamp lands on the current config.
  const { store, runner } = makeRunner({}, ENABLED);
  const res = await runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  check('d normal path: the stamp lands on the current config',
    res.ok === true && store.lastGoodBake !== null
      && store.current.gpgpuScriptOutputHash === store.lastGoodBake.hash);
  runner.dispose();
}

console.log(`fix-med-bake-belongs-seed: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
