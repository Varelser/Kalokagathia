// U1 (Chaos + UI/UX audit) findings 4 / 9 / 11 / 14 / 18 / 19 / 20 — dedicated test.
//   4  : a macro move is ONE atomic patch (buildMacroPatch + applyConfigPatch =
//        one setConfig call), not one write per target.
//   9/19: getMacroState().custom flags targets that disagree / out-of-range /
//        non-finite values; getMacroValue itself is unchanged.
//   11 : formatParticleCount for the Density HUD (no limit applied).
//   14 : Spread gloss now reads low->high like its lowLabel/highLabel.
//   18 : (wiring) the strip shows the operated position while operating.
//   20 : lock-aware patch writes exactly the keys sequential updateConfig kept.
// U1_ROOT lets the same test run against a pristine copy to show it fails before.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.U1_ROOT || process.cwd();
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };

const out = join(mkdtempSync(join(tmpdir(), 'u1ms-')), 'b.mjs');
let M = null;
try {
  await build({
    stdin: {
      contents: `
        export * from './lib/macroControls.ts';
        export { useControlPanelConfigHelpers } from './components/useControlPanelConfigHelpers.ts';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent',
    define: { __LIBRARY_SCOPE__: '"private"' },
  });
  M = await import(pathToFileURL(out).href);
  unlinkSync(out);
} catch (e) { console.log('FAIL bundle', String(e.message).split('\n')[0]); fail++; }

const def = (id) => M?.MACRO_DEFINITIONS.find((d) => d.id === id);
const baseCfg = () => {
  const cfg = {};
  for (const d of M.MACRO_DEFINITIONS) for (const t of d.targets) cfg[t.key] = t.from;
  return cfg;
};

if (M) {
  // --- 4: atomic patch
  ok('buildMacroPatch exists', typeof M.buildMacroPatch === 'function');
  const chaos = def('chaos');
  const patch = M.buildMacroPatch?.(chaos, 0.5);
  ok('chaos patch has all 3 keys in one object',
    patch && Object.keys(patch).length === 3 && patch.layer2Complexity === 25 && patch.gpgpuTurbulence === 0.5);
  // patch equals the sequential per-target updates
  const seq = Object.fromEntries(M.getMacroUpdates(chaos, 0.37).map((u) => [u.key, u.value]));
  ok('patch == sequential updates', JSON.stringify(M.buildMacroPatch?.(chaos, 0.37)) === JSON.stringify(seq));

  // --- 20: lock-aware patch
  const locked = M.buildMacroPatch?.(chaos, 1, (k) => String(k).startsWith('layer2'));
  ok('locked layer2 key skipped, others kept',
    locked && !('layer2Complexity' in locked) && locked.layer3Complexity === 50 && locked.gpgpuTurbulence === 1);

  // --- applyConfigPatch: one setConfig call, guards
  let calls = 0; let state = { a: 1, layer2Complexity: 0, layer3Complexity: 0, gpgpuTurbulence: 0 };
  const setConfig = (fn) => { calls++; state = typeof fn === 'function' ? fn(state) : fn; };
  const h = M.useControlPanelConfigHelpers({ isPublicLibrary: false, setConfig });
  ok('applyConfigPatch exported', typeof h.applyConfigPatch === 'function');
  h.applyConfigPatch?.(M.buildMacroPatch(chaos, 1));
  ok('atomic: exactly one setConfig for 3 targets', calls === 1);
  ok('atomic: all 3 targets written, other keys kept', state.layer2Complexity === 50 && state.layer3Complexity === 50 && state.gpgpuTurbulence === 1 && state.a === 1);
  calls = 0;
  const hl = M.useControlPanelConfigHelpers({ isPublicLibrary: false, layerLockState: { layer1: false, layer2: true, layer3: false }, setConfig });
  state = { layer2Complexity: 7, layer3Complexity: 0, gpgpuTurbulence: 0 };
  hl.applyConfigPatch?.(M.buildMacroPatch(chaos, 1));
  ok('lock: layer2 untouched by patch (same as updateConfig)', state.layer2Complexity === 7 && state.layer3Complexity === 50);
  calls = 0;
  const hp = M.useControlPanelConfigHelpers({ isPublicLibrary: true, setConfig });
  hp.applyConfigPatch?.({ layer2Complexity: 1 });
  ok('public library: no write', calls === 0);
  calls = 0;
  const hall = M.useControlPanelConfigHelpers({ isPublicLibrary: false, layerLockState: { layer1: true, layer2: true, layer3: true }, setConfig });
  hall.applyConfigPatch?.({ layer2Complexity: 1, layer3Complexity: 1 });
  ok('all keys locked -> no setConfig at all', calls === 0);

  // --- 9/19: custom flag
  ok('getMacroState exported', typeof M.getMacroState === 'function');
  const cfg = baseCfg();
  Object.assign(cfg, M.buildMacroPatch(chaos, 0.5));
  const s1 = M.getMacroState?.(cfg, chaos);
  ok('on-the-line config is not custom, position 0.5', s1 && !s1.custom && Math.abs(s1.position - 0.5) < 1e-9);
  const cfg2 = { ...cfg, layer2Complexity: 50 }; // finding-9 scenario
  const s2 = M.getMacroState?.(cfg2, chaos);
  ok('one edited target -> custom', s2 && s2.custom === true);
  ok('getMacroValue unchanged (average)', Math.abs(M.getMacroValue(cfg2, chaos) - (1 + 0.5 + 0.5) / 3) < 1e-9);
  const s3 = M.getMacroState?.({ ...cfg, layer3Complexity: 999 }, chaos);
  ok('out-of-range value -> custom', s3?.custom === true);
  const s4 = M.getMacroState?.({ ...cfg, gpgpuTurbulence: NaN }, chaos);
  ok('non-finite value -> custom', s4?.custom === true);
  // density rounding must NOT read as custom at any position
  const density = def('density');
  let densityCustom = 0;
  for (let i = 0; i <= 100; i++) {
    const c = { ...baseCfg(), ...M.buildMacroPatch?.(density, i / 100) };
    if (M.getMacroState?.(c, density).custom) densityCustom++;
  }
  ok('density rounding (roundTo) never flagged custom (0..100%)', densityCustom === 0);
  // every macro, every 1% step: macro-written configs are never custom
  let anyCustom = 0;
  for (const d of M.MACRO_DEFINITIONS) for (let i = 0; i <= 100; i++) {
    const c = { ...baseCfg(), ...M.buildMacroPatch?.(d, i / 100) };
    if (M.getMacroState?.(c, d).custom) anyCustom++;
  }
  ok('no macro-written config is flagged custom (8 macros x 101 steps)', anyCustom === 0);

  // --- 11
  ok('formatParticleCount', M.formatParticleCount?.(10000000) === '10.0M' && M.formatParticleCount?.(1024) === '1.0k' && M.formatParticleCount?.(200) === '200' && M.formatParticleCount?.(NaN) === '—');

  // --- 14: gloss order = low -> high
  const spread = def('spread');
  ok('spread gloss reads low(凝集) -> high(拡散)', spread.gloss === '凝集 ⇄ 拡散' && spread.lowLabel === 'compact' && spread.highLabel === 'wide');
}

// --- wiring pins (source)
const chrome = readFileSync(join(ROOT, 'components/controlPanelChrome.tsx'), 'utf8');
const cp = readFileSync(join(ROOT, 'components/ControlPanel.tsx'), 'utf8');
ok('MacroStrip writes via applyConfigPatch(buildMacroPatch)', /applyConfigPatch\(patch\)/.test(chrome) && /buildMacroPatch\(definition, position\)/.test(chrome));
ok('MacroStrip no longer loops per-key updateConfig writes', !/getMacroUpdates\(definition, position\)\.forEach/.test(chrome));
ok('handleApplyMacro uses the atomic patch', /applyConfigPatch\(buildMacroPatch\(definition, position\)\)/.test(cp) && !/getMacroUpdates/.test(cp));
ok('operated position is shown while operating (18)', /operating && operating\.id === definition\.id \? operating\.position/.test(chrome) && /onPointerUp=\{endOperation\}/.test(chrome) && /onKeyUp=\{endOperation\}/.test(chrome));
ok('custom state surfaces on the slider (9/19)', /data-macro-custom=/.test(chrome) && /getMacroState\(config, definition\)/.test(chrome));
ok('Density HUD shows the particle count (11)', /formatParticleCount\(gpgpuCount\)/.test(chrome));

console.log(`u1-macro-state: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
