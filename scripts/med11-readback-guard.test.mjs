// med11-readback-guard.test.mjs — MED-11 (review S1 C-5)
// dedicated test: both WebGPU readback consume functions
// guard re-entry themselves — a second call while a
// readback is in flight starts no new mapAsync, the flag
// clears on settle (success or failure), and a later call
// works again.
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
Reflect.set(globalThis, 'GPUMapMode', { READ: 1 });
const outDir = mkdtempSync(join(tmpdir(), 'med11-'));
writeFileSync(join(outDir, 'entry.ts'), [
  `export { consumeSphGridStatsReadback } from ${JSON.stringify(join(root, 'lib/webgpuSphGrid.ts'))};`,
  `export { consumeSphJudgeCountersReadback } from ${JSON.stringify(join(root, 'lib/webgpuSphState.ts'))};`,
].join('\n'));
await build({ entryPoints: [join(outDir, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(outDir, 'lib.mjs'), logLevel: 'silent', define: { __LIBRARY_SCOPE__: '"private"' } });
const L = await import(pathToFileURL(join(outDir, 'lib.mjs')).href);

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures += 1; console.log(`FAIL  ${name} ${detail}`); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function makeStaging(words) {
  const buf = {
    mapCalls: 0,
    gate: null,
    mapAsync() {
      buf.mapCalls += 1;
      return new Promise((resolve, reject) => { buf.gate = { resolve, reject }; });
    },
    getMappedRange() { return new Uint32Array(words).buffer; },
    unmap() {},
  };
  return buf;
}

// ---- grid stats -------------------------------------------------------------
{
  const staging = makeStaging([77, 0, 0, 0]);
  const grid = { statsPending: false, statsStagingBuf: staging, statsCache: { overflowDrops: 0, readbacks: 0 } };
  L.consumeSphGridStatsReadback(grid);
  L.consumeSphGridStatsReadback(grid);
  L.consumeSphGridStatsReadback(grid);
  check('grid: re-entrant calls start no extra mapAsync', staging.mapCalls === 1 && grid.statsPending === true, `calls=${staging.mapCalls}`);
  staging.gate.resolve();
  await tick(); await tick();
  check('grid: the flag clears and the value lands', grid.statsPending === false && grid.statsCache.overflowDrops === 77 && grid.statsCache.readbacks === 1);
  L.consumeSphGridStatsReadback(grid);
  check('grid: a later call starts a fresh readback', staging.mapCalls === 2 && grid.statsPending === true);
  staging.gate.reject(new Error('device lost'));
  await tick(); await tick();
  check('grid: a failure clears the flag and keeps the last values', grid.statsPending === false && grid.statsCache.overflowDrops === 77 && grid.statsCache.readbacks === 1);
}

// ---- judge counters -----------------------------------------------------------
{
  const staging = makeStaging([1, 2, 3, 4]);
  const state = { countersPending: false, countersStagingBuf: staging, countersCache: { splitCandidates: 0, mergeCandidates: 0, uncertain: 0, judgedAlive: 0, readbacks: 0 } };
  L.consumeSphJudgeCountersReadback(state);
  L.consumeSphJudgeCountersReadback(state);
  check('judge: a re-entrant call starts no extra mapAsync', staging.mapCalls === 1 && state.countersPending === true, `calls=${staging.mapCalls}`);
  staging.gate.resolve();
  await tick(); await tick();
  check('judge: the flag clears and all four counters land',
    state.countersPending === false && state.countersCache.splitCandidates === 1 && state.countersCache.mergeCandidates === 2
    && state.countersCache.uncertain === 3 && state.countersCache.judgedAlive === 4 && state.countersCache.readbacks === 1);
  L.consumeSphJudgeCountersReadback(state);
  check('judge: a later call starts a fresh readback', staging.mapCalls === 2);
  staging.gate.resolve();
  await tick(); await tick();
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
