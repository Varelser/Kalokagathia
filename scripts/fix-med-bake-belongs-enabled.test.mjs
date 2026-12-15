// FIX-MED-BAKE-BELONGS-ENABLED (#246) — the MED-7 belonging
// gate (belongsToCurrent) now also requires, inside the
// provenance branch only, that the script still be enabled
// on the current config at completion time.
//
// What is pinned here:
// (a) the core defect: a bake that started enabled whose
//     completion lands after the standing config was
//     switched OFF mid-flight records truthfully (the
//     executed seed, #237/#243) but does NOT stamp its
//     output hash onto the disabled config;
// (b) the stamp still lands when nothing was swapped and
//     when an OFF swap is reverted before completion
//     (ON->OFF->ON: the gate reads only the completion-time
//     state), and the enabled gate never rescues another
//     identity mismatch (OFF plus a seed swap still does
//     not stamp);
// (c) the legacy no-provenance call keeps its unconditional
//     stamp even while OFF (the gate sits inside the
//     provenance branch only, mirroring how a missing seed
//     is treated) and stamps as before while ON;
// (d) through the runner (scripted fake Worker): a
//     mid-flight OFF swap keeps the bake successful and
//     the record truthful while the stamp stays off the
//     disabled config, for bakeOne and for bakeFrames, and
//     the undisturbed path still stamps.
//
// Run: node scripts/fix-med-bake-belongs-enabled.test.mjs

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
const OUT = { pos: new Float32Array([1, 2, 3]) };
const SRC = 'import numpy as np\ndef bake(state):\n    state["channels"]["rand"] = state["pos"][:, 0]\n';
const SRC_HASH = S.hashScriptSource(SRC);
const ON_CFG = { gpgpuScriptEnabled: true, gpgpuScriptSource: SRC, gpgpuScriptSeed: 42 };

// ---- (a) the core: ON->OFF mid-flight swap, store level ------------------------
{
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  const target = store.current.gpgpuScriptTarget;
  const resolved = S.resolveScriptBake(store.current);
  check('a setup: a plan resolves while ON (the bake starts enabled)',
    resolved.ok === true && resolved.plan !== null);
  const applied = store.applyConfig({ gpgpuScriptEnabled: false });
  check('a setup: the OFF swap stands mid-flight',
    applied.ok === true && store.current.gpgpuScriptEnabled === false);
  const stampBefore = store.current.gpgpuScriptOutputHash;
  const rec = store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('a record: the bake still records truthfully (executed seed 42)',
    rec.seed === 42 && store.lastGoodBake !== null && store.lastGoodBake.hash === HASH_A);
  check('a stamp: the disabled config does NOT inherit the bake hash',
    store.current.gpgpuScriptOutputHash === stampBefore
      && store.current.gpgpuScriptOutputHash !== HASH_A);
}

// ---- (b) the stamp still lands; the gate rescues nothing -----------------------
{
  // No swap: enabled at completion, stamps as before.
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  const target = store.current.gpgpuScriptTarget;
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('b no swap: the stamp lands', store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  // ON->OFF->ON: enabled again by completion time, so the
  // gate (which reads only the completion-time state) is
  // true and it stamps.
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  const target = store.current.gpgpuScriptTarget;
  const swung = store.applyConfig({ gpgpuScriptEnabled: false }).ok
    && store.applyConfig({ gpgpuScriptEnabled: true }).ok;
  check('b ON->OFF->ON setup: both swaps stand',
    swung === true && store.current.gpgpuScriptEnabled === true);
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('b ON->OFF->ON: the stamp lands', store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  // OFF plus a seed swap: no stamp (the gate neither
  // rescues nor hides the other identity terms).
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  const target = store.current.gpgpuScriptTarget;
  const applied = store.applyConfig({ gpgpuScriptEnabled: false, gpgpuScriptSeed: 9 });
  check('b OFF+seed setup: the combined swap stands',
    applied.ok === true && store.current.gpgpuScriptEnabled === false
      && store.current.gpgpuScriptSeed === 9);
  store.recordGoodBake(OUT, HASH_A, { sourceHash: SRC_HASH, target, seed: 42 });
  check('b OFF+seed mismatch: no stamp', store.current.gpgpuScriptOutputHash !== HASH_A);
}

// ---- (c) the legacy no-provenance call is outside the gate ----------------------
{
  // No provenance + OFF: the gate sits inside the
  // provenance branch only, so the legacy call stamps
  // unconditionally, exactly as before.
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  store.applyConfig({ gpgpuScriptEnabled: false });
  store.recordGoodBake(OUT, HASH_A);
  check('c no provenance + OFF: the stamp lands as before (gate is provenance-branch only)',
    store.current.gpgpuScriptOutputHash === HASH_A);
}
{
  // No provenance + ON: stamps as before.
  const store = new S.GpgpuScriptBakeStore(ON_CFG);
  store.recordGoodBake(OUT, HASH_A);
  check('c no provenance + ON: the stamp lands as before',
    store.current.gpgpuScriptOutputHash === HASH_A);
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
  gpgpuScriptSource: SRC,
  gpgpuScriptSeed: 42,
};

{
  // Mid-flight OFF swap through the runner (bakeOne): the
  // plan resolves enabled, the Worker takes 60ms, and the
  // standing config is switched OFF while it runs.
  const { store, runner } = makeRunner({ delayMs: 60 }, ENABLED);
  const pending = runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  await new Promise((r) => setTimeout(r, 20));
  const applied = store.applyConfig({ gpgpuScriptEnabled: false });
  const res = await pending;
  check('d bakeOne mid-flight OFF: the bake still succeeds and the swap stands',
    res.ok === true && applied.ok === true && store.current.gpgpuScriptEnabled === false);
  check('d bakeOne mid-flight OFF: the record stays truthful (executed seed 42)',
    store.lastGoodBake !== null && store.lastGoodBake.seed === 42);
  check('d bakeOne mid-flight OFF: the disabled config is NOT stamped',
    store.lastGoodBake !== null && store.current.gpgpuScriptOutputHash !== store.lastGoodBake.hash);
  runner.dispose();
}
{
  // Undisturbed path: the stamp lands on the current config.
  const { store, runner } = makeRunner({}, ENABLED);
  const res = await runner.bakeOne({ inputs: makeInputs(), declaredChannels: ['rand'] });
  check('d bakeOne normal path: the stamp lands on the current config',
    res.ok === true && store.lastGoodBake !== null
      && store.current.gpgpuScriptOutputHash === store.lastGoodBake.hash);
  runner.dispose();
}
{
  // Mid-flight OFF swap across a bakeFrames sequence: the
  // plan resolves once (enabled), the frames execute, and
  // the records land after the swap, so no frame's stamp
  // is adopted onto the disabled config.
  const { store, runner } = makeRunner({ delayMs: 60 }, ENABLED);
  const pending = runner.bakeFrames([
    { inputs: makeInputs(), declaredChannels: ['rand'] },
    { inputs: makeInputs(), declaredChannels: ['rand'] },
  ]);
  await new Promise((r) => setTimeout(r, 20));
  const applied = store.applyConfig({ gpgpuScriptEnabled: false });
  const res = await pending;
  check('d bakeFrames mid-flight OFF: the sequence still succeeds and the swap stands',
    res.ok === true && applied.ok === true && store.current.gpgpuScriptEnabled === false);
  check('d bakeFrames mid-flight OFF: the disabled config is NOT stamped',
    store.lastGoodBake !== null && store.current.gpgpuScriptOutputHash !== store.lastGoodBake.hash);
  runner.dispose();
}

console.log(`fix-med-bake-belongs-enabled: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
console.log('ALL PASS');
