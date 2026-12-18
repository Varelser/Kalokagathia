// Foundation Wave B (keys + UI) — the 7 new config keys for
// Ki-6 (Weighted Blended OIT), Ki-7 (multi-scatter stage 1)
// and Ki-3 (attribute viewer stage 1): defaults, AI catalog
// kinds/ranges, patch validation behaviour, and the Ki-3
// bridge extension (slots 4..7 published beside the base
// bake) feeding the viewer's table with the true median.
// The shader bodies (Ki-6 composite, Ki-7 terms) are Wave C;
// the panel JSX itself is covered by the product build.
// Design: foundation-impl/PLACEMENT_SHEETS_DRAFT.md sheets
// 1/2/5, INTEGRATION_HANDOVER.md §2/§4.
import { build } from 'esbuild';
import {mkdtempSync,  unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'stage-waveb-keys-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

await build({
  stdin: {
    contents: `
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { AI_SPEC_BY_KEY, validateAiPatch } from './lib/aiControlCatalog.ts';
      export {
        setLastAttrBake, getLastAttrBake, clearLastAttrBake,
        setLastAttrBakeExt, getLastAttrBakeExt, clearLastAttrBakeExt,
      } from './lib/gpgpuGroupBridge.ts';
      export { tableFromLastBake, allColumnStats, columnStats } from './lib/attrView.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(pathToFileURL(BUNDLE).href);
try { unlinkSync(BUNDLE); } catch {}

// --- 1. Defaults (placement sheets: all off / 0, weight scale 1) ---
const D = M.DEFAULT_CONFIG;
check('default gpgpuOitEnabled is false', D.gpgpuOitEnabled === false);
check('default gpgpuOitWeightScale is 1', D.gpgpuOitWeightScale === 1);
check('default gpgpuPyroVolumeMultiScatter is 0', D.gpgpuPyroVolumeMultiScatter === 0);
check('default gpgpuPyroVolumePhaseG is 0', D.gpgpuPyroVolumePhaseG === 0);
check('default gpgpuFogMultiScatter is 0', D.gpgpuFogMultiScatter === 0);
check('default gpgpuFogPhaseG is 0', D.gpgpuFogPhaseG === 0);
check('default gpgpuAttrDebuggerEnabled is false', D.gpgpuAttrDebuggerEnabled === false);

// --- 2. AI catalog kinds and ranges ---
const spec = (k) => M.AI_SPEC_BY_KEY.get(k);
check('catalog kind of gpgpuOitEnabled is boolean', spec('gpgpuOitEnabled')?.kind === 'boolean');
check('catalog kind of gpgpuAttrDebuggerEnabled is boolean', spec('gpgpuAttrDebuggerEnabled')?.kind === 'boolean');
const rangeEq = (k, min, max, step) => {
  const s = spec(k);
  return s?.kind === 'number' && s.min === min && s.max === max && s.step === step;
};
check('catalog range gpgpuOitWeightScale 0.1..10 step 0.05', rangeEq('gpgpuOitWeightScale', 0.1, 10, 0.05));
check('catalog range gpgpuPyroVolumeMultiScatter 0..2 step 0.05', rangeEq('gpgpuPyroVolumeMultiScatter', 0, 2, 0.05));
check('catalog range gpgpuPyroVolumePhaseG -0.9..0.9 step 0.05', rangeEq('gpgpuPyroVolumePhaseG', -0.9, 0.9, 0.05));
check('catalog range gpgpuFogMultiScatter 0..2 step 0.05', rangeEq('gpgpuFogMultiScatter', 0, 2, 0.05));
check('catalog range gpgpuFogPhaseG -0.9..0.9 step 0.05', rangeEq('gpgpuFogPhaseG', -0.9, 0.9, 0.05));

// --- 3. Patch validation behaviour ---
const appliedTo = (patch) => M.validateAiPatch(patch, D).applied;
const rejectedOf = (patch) => M.validateAiPatch(patch, D).rejected;
check('bool key accepts true', appliedTo({ gpgpuOitEnabled: true }).some((c) => c.key === 'gpgpuOitEnabled' && c.to === true));
check('bool key rejects a number', rejectedOf({ gpgpuAttrDebuggerEnabled: 1 }).length === 1);
check('number key rejects a boolean', rejectedOf({ gpgpuFogPhaseG: true }).length === 1);
check('number key clamps above the max (existing design)', appliedTo({ gpgpuPyroVolumeMultiScatter: 99 }).some((c) => c.key === 'gpgpuPyroVolumeMultiScatter' && c.to === 2));
check('number key clamps below the min (existing design)', appliedTo({ gpgpuFogPhaseG: -5 }).some((c) => c.key === 'gpgpuFogPhaseG' && c.to === -0.9));

// --- 4. Bridge extension: slots 4..7 beside the base bake ---
M.clearLastAttrBake();
check('bridge starts empty', M.getLastAttrBake() === null && M.getLastAttrBakeExt() === null);
// 2x2 particles, interleaved RGBA. Slot 0 values: 1, 2, 3, 100
// (true median 2.5; a floor-index p50 would give 2).
const base = new Float32Array([
  1, 10, 0, 0,
  2, 20, 0, 0,
  3, 30, 0, 0,
  100, 40, 0, 0,
]);
const extData = new Float32Array([
  5, 0, 0, 0,
  6, 0, 0, 0,
  7, 0, 0, 0,
  8, 0, 0, 0,
]);
M.setLastAttrBake(base, 2);
M.setLastAttrBakeExt(extData, ['extA', 'extB', 'extC', 'extD']);
const bake = M.getLastAttrBake();
const ext = M.getLastAttrBakeExt();
check('ext bake is published with its slot names', ext !== null && ext.slotNames.join(',') === 'extA,extB,extC,extD');
const table = M.tableFromLastBake(bake, ['a', 'b', 'c', 'd'], ext ? { data: ext.data, slotNames: ext.slotNames } : null);
check('viewer table carries all 8 slots', table !== null && table.slotNames.length === 8 && table.count === 4,
  table ? `${table.slotNames.length} slots` : 'null table');
const stats0 = M.columnStats(table, 0);
check('slot 0 median is the true median (2.5)', stats0.median === 2.5, `median=${stats0.median}`);
const stats4 = M.columnStats(table, 4);
check('ext slot stats read the ext array (min 5 / max 8)', stats4.min === 5 && stats4.max === 8);
const tableBaseOnly = M.tableFromLastBake(bake, ['a', 'b', 'c', 'd'], null);
check('without ext the table keeps the 4 base slots', tableBaseOnly !== null && tableBaseOnly.slotNames.length === 4);
M.clearLastAttrBake();
check('clearing the base bake also clears the ext bake', M.getLastAttrBake() === null && M.getLastAttrBakeExt() === null);
M.setLastAttrBake(base, 2);
M.setLastAttrBakeExt(extData, ['extA', 'extB', 'extC', 'extD']);
M.clearLastAttrBakeExt();
check('ext can be cleared on its own (ext effect teardown)', M.getLastAttrBake() !== null && M.getLastAttrBakeExt() === null);
M.clearLastAttrBake();

// --- 5. Bridge extension: the published slot names are a copy ---
// setLastAttrBakeExt stores a defensive copy of the caller's
// slot-name array (PERFECT-TS-GPGPUGROUPBRIDGE, #432): writes the
// caller makes to its own array after the set must not leak into
// the published bake.
{
  const callerNames = ['extA', 'extB', 'extC', 'extD'];
  M.setLastAttrBakeExt(extData, callerNames);
  callerNames[0] = 'tampered';
  callerNames.push('extra');
  const held = M.getLastAttrBakeExt();
  check('ext slot names are frozen at set time (caller writes do not leak)',
    held !== null && held.slotNames.join(',') === 'extA,extB,extC,extD',
    held ? held.slotNames.join(',') : 'null');
  check('ext slot names are held as a copy, not the caller array',
    held !== null && held.slotNames !== callerNames && held.slotNames.length === 4);
  M.clearLastAttrBakeExt();
}

console.log(failures === 0 ? '\nALL PASS (stage-waveb-keys)' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
