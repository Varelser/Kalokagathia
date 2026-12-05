// FIX-R1-S6-PROCEDURAL dedicated test — layer-mode
// coverage for all procedural systems + the
// isModeInProceduralSystem guard
// (REVIEW S6 #12/#14, 2026-12-04).
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, 'package.json'));
const esbuild = require('esbuild');
const ENTRY = join(here, '.r1-s6-procedural-entry.ts');
const BUNDLE = join(here, '.r1-s6-procedural-bundle.mjs');
writeFileSync(ENTRY, [
  `export { RENDER_MODE_LAYER_MODES } from ${JSON.stringify(join(root, 'lib', 'renderModeRegistryLayerModes.ts'))};`,
  `export { PROCEDURAL_SYSTEM_MODE_IDS, isModeInProceduralSystem } from ${JSON.stringify(join(root, 'lib', 'proceduralModeRegistry.ts'))};`,
  `export { DEFAULT_CONFIG } from ${JSON.stringify(join(root, 'lib', 'appStateConfigDefaults.ts'))};`,
  '',
].join('\n'));
esbuild.buildSync({
  entryPoints: [ENTRY], bundle: true, format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  define: { __LIBRARY_SCOPE__: '"private"' },
});
const M = await import(BUNDLE);
rmSync(ENTRY, { force: true });
rmSync(BUNDLE, { force: true });

let failures = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`PASS ${name}${detail ? ' ' + detail : ''}`);
  else { failures++; console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
}
const byId = new Map(M.RENDER_MODE_LAYER_MODES.map((e) => [e.id, e]));

// ── the four added entries ────────────────────────────
for (const [id, system] of [
  ['layer-physarum', 'physarum'],
  ['layer-dla', 'dla'],
  ['layer-l-system', 'l-system'],
  ['layer-raymarch', 'raymarch'],
]) {
  const e = byId.get(id);
  ok(`entry ${id} exists`, !!e);
  if (e) {
    const cfg = { ...M.DEFAULT_CONFIG, layer2Enabled: true, layer2Type: M.PROCEDURAL_SYSTEM_MODE_IDS[system][0], layer3Enabled: false };
    ok(`entry ${id} activates for its system`, e.activeWhen(cfg) === true, system);
    const other = { ...M.DEFAULT_CONFIG, layer2Enabled: true, layer2Type: 'sheet', layer3Enabled: false };
    ok(`entry ${id} stays inactive for another system`, e.activeWhen(other) === false);
  }
}

// ── coverage sweep: every system has an active entry ──
for (const [system, modes] of Object.entries(M.PROCEDURAL_SYSTEM_MODE_IDS)) {
  const cfg = { ...M.DEFAULT_CONFIG, layer2Enabled: true, layer2Type: modes[0], layer3Enabled: false };
  const actives = M.RENDER_MODE_LAYER_MODES.filter((e) => {
    try { return e.activeWhen(cfg); } catch { return false; }
  });
  ok(`coverage: system ${system} surfaces at least one layer mode`, actives.length >= 1, actives.map((a) => a.id).join(','));
}

// ── the guard ─────────────────────────────────────────
ok('guard: known system answers as before', M.isModeInProceduralSystem('sheet', 'membrane') === true && M.isModeInProceduralSystem('sheet', 'physarum') === false);
{
  let threw = false;
  let r1; let r2;
  try { r1 = M.isModeInProceduralSystem('sheet', 'no-such-system'); } catch { threw = true; }
  try { r2 = M.isModeInProceduralSystem('sheet', 'toString'); } catch { threw = true; }
  ok('guard: unknown / inherited names return false instead of throwing', !threw && r1 === false && r2 === false);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
