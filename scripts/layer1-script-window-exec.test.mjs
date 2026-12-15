// SCRIPT-WINDOW stage 2 — the Worker bake wiring: the
// bridge protocol extension, the host orchestration
// (inputs, run, summary, disposal) with a fake runner.
import { build } from 'esbuild';
import {mkdtempSync,  writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', `.sw-entry-${process.pid}.ts`);
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'layer1-script-window-exec-')), 'bundle.mjs');
writeFileSync(ENTRY, `
export { isScriptBakeWindowClientMessage, isScriptBakeWindowHostMessage } from ${JSON.stringify(join(ROOT, 'lib/scriptBakeWindow.ts'))};
export { buildScriptBakeInputsForConfig, executeScriptBakeRun, summarizeScriptBakeResult, texSizeForScriptBake } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBakeHost.ts'))};
export { SCRIPT_CONFIG_DEFAULTS } from ${JSON.stringify(join(ROOT, 'lib/gpgpuScriptBake.ts'))};
export { APP_STATE_DEFAULT_GPGPU } from ${JSON.stringify(join(ROOT, 'lib/appStateDefaultGpgpu.ts'))};
`);
await build({ entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent' });
const M = await import(pathToFileURL(BUNDLE).href);
unlinkSync(ENTRY); unlinkSync(BUNDLE);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name, detail); } };

// Protocol guards.
{
  ok(M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-run-bake', sessionId: 's1', source: 'x' }), 'client guard accepts run-bake');
  ok(M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-bake-result', sessionId: 's1', ok: true, summary: '', outputHash: '' }), 'host guard accepts bake-result');
  ok(M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-patch', sessionId: 's1', patch: {} }), 'client guard still accepts patch');
  // FIX-R2-S2-WINDOWMSG: the guard now shape-checks the
  // payload — a real slice is accepted, an empty one is
  // refused (this assertion previously pinned the shallow
  // guard's acceptance of an empty object).
  ok(M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: 's1', slice: { gpgpuScriptEnabled: true, gpgpuScriptTarget: 'attrBake', gpgpuScriptSource: '', gpgpuScriptSeed: 0, gpgpuScriptFormatVersion: 1, gpgpuScriptOutputHash: '' } }), 'host guard accepts a well-formed slice');
  ok(!M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-slice', sessionId: 's1', slice: {} }), 'host guard refuses an empty slice payload');
  ok(!M.isScriptBakeWindowClientMessage({ type: 'script-bake-window-bake-result', sessionId: 's1' }), 'bake-result is not a client message');
  ok(!M.isScriptBakeWindowHostMessage({ type: 'script-bake-window-run-bake', sessionId: 's1' }), 'run-bake is not a host message');
}

// Inputs.
{
  const cfg = { ...M.APP_STATE_DEFAULT_GPGPU, gpgpuCount: 4096 };
  const inputs = M.buildScriptBakeInputsForConfig(cfg);
  ok(!!inputs && inputs.count === M.texSizeForScriptBake(4096) ** 2, 'inputs cover the pool');
  ok(inputs.pos.length === inputs.count * 3 && inputs.age.length === inputs.count, 'input lanes have the worker shape');
  const again = M.buildScriptBakeInputsForConfig(cfg);
  ok(again.pos.every((v, i) => v === inputs.pos[i]), 'inputs are deterministic for a config');
}

// Orchestration with a fake runner.
{
  const slice = { ...M.SCRIPT_CONFIG_DEFAULTS, gpgpuScriptEnabled: true, gpgpuScriptSource: '# stage-2 test source\n' };
  const inputs = M.buildScriptBakeInputsForConfig({ ...M.APP_STATE_DEFAULT_GPGPU, gpgpuCount: 256 });
  let disposed = 0;
  let seenStore = null;
  const success = await M.executeScriptBakeRun({
    slice, inputs,
    createRunner: (store) => {
      seenStore = store;
      return {
        bakeOne: async (req) => {
          ok(req.inputs === inputs, 'the runner receives the built inputs');
          return { ok: true, target: 'attrBake', outputs: {}, channels: { size: new Float32Array(3) }, hash: 'abc123', pyodideVersion: '0.26.4', workerExecMs: 12.4, startupMs: 0 };
        },
        dispose: () => { disposed += 1; },
      };
    },
  });
  ok(success.ok && success.outputHash === 'abc123', 'a successful run returns the hash');
  ok(success.summary.includes('ベイク実行: 成功') && success.summary.includes('size'), 'the summary names the adopted channels');
  ok(!!seenStore && seenStore.current.gpgpuScriptEnabled === true, 'the store was built from the slice');
  ok(disposed === 1, 'the runner is disposed after the run');

  const failure = await M.executeScriptBakeRun({
    slice, inputs,
    createRunner: () => ({
      bakeOne: async () => ({ ok: false, error: 'boom', retained: { outputs: {}, hash: 'old', sourceHash: 's', target: 'attrBake' } }),
      dispose: () => { disposed += 1; },
    }),
  });
  ok(!failure.ok && failure.summary.includes('boom') && failure.summary.includes('維持'), 'a failed run reports the error and the retention');

  const noInputs = await M.executeScriptBakeRun({ slice, inputs: null, createRunner: () => { throw new Error('must not be called'); } });
  ok(!noInputs.ok, 'missing inputs fail without creating a runner');
}

// Summary shapes.
{
  const off = M.summarizeScriptBakeResult({ ok: false, error: 'off', retained: null });
  ok(!off.ok && !off.summary.includes('維持'), 'a failure without a retained bake has no retention line');
}

console.log(`layer1-script-window-exec: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
