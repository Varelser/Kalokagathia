// R1 M-6 / L-8 — macro controls.
//  M-6 : premise check. The finding feared an effect-driven loop
//        position -> config -> derived position -> position. MacroStrip
//        (components/controlPanelChrome.tsx) has NO effect: the position is
//        derived in render and written only from onChange / key handlers,
//        and the MIDI echo (controlPanelPlayTabIo.tsx) is one-way. So the
//        loop does not exist; what remains is the (benign) non-exact
//        inverse, pinned here with measured bounds so a regression shows.
//  L-8 : a NaN position wrote NaN into the config (now treated as 0);
//        embed applyValue IS validated (lib/embedControl.ts -> validateAiPatch),
//        so that sub-point's premise does not hold.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const chrome = read('components/controlPanelChrome.tsx');
const s = chrome.indexOf('const MacroStrip: React.FC<');
const e = chrome.indexOf('BOTTOM edge', s);
const strip = s >= 0 ? chrome.slice(s, e) : '';
check('M-6 evidence: MacroStrip located', strip.length > 500);
// Follow-up adjustment at the CC-3 R1 landing (BP-1 (a), judgments
// 2026-12-19): the original pin banned effects in MacroStrip outright,
// which conflicts with the landed CC-1 U4-cause touch fix (a non-passive
// touchstart listener registered via React.useEffect inside the strip).
// The invariant pinned here is the substance of M-6 — no write-back
// path — unified with the u1-finding2 pin: local state / layout effects
// are banned outright, and every effect body in the strip must be free
// of config writes (updateConfig / applyMacro / write calls / setters).
// Follow-up adjustment at the CC-3 U1 landing (2026-12-20, judgment
// BP-1 (a), the same substantification applied to the u1-finding2 pin in
// this window): U1 adds one display-only local state to MacroStrip (the
// `operating` indicator, set only from pointer / keyboard handlers), so
// the blanket useState ban is substantified to the M-6 substance: no
// useLayoutEffect, no effect body writes back to config, and no state
// setter is invoked from inside an effect body.
const effectBodies = [];
{
  const re = /useEffect\(\s*\(\)\s*=>\s*\{/g;
  let mm = re.exec(strip);
  while (mm !== null) {
    let depth = 1;
    let i = re.lastIndex;
    const from = i;
    while (i < strip.length && depth > 0) {
      if (strip[i] === '{') depth++;
      else if (strip[i] === '}') depth--;
      i++;
    }
    effectBodies.push(strip.slice(from, i - 1));
    re.lastIndex = i;
    mm = re.exec(strip);
  }
}
const effectWrites = effectBodies.some((b) => /updateConfig|applyMacro|setConfig|\bset[A-Z][A-Za-z]*\s*\(|\bwrite\s*\(/.test(b));
const stateSetters = [...strip.matchAll(/const \[[^\]]*,\s*([A-Za-z_$][\w$]*)\] = (?:React\.)?useState/g)].map((mm) => mm[1]);
const stateSetFromEffect = effectBodies.some((b) => stateSetters.some((setter) => b.includes(setter + '(')));
check('M-6 evidence: MacroStrip has no useLayoutEffect, no effect writes back to config, and no state setter runs inside an effect (no write-back path; BP-1 (a) substantified pin)', !/useLayoutEffect/.test(strip) && !effectWrites && !stateSetFromEffect);
check('M-6 evidence: writes happen only via onChange / onKeyDown handlers', strip.includes('onChange={(event) => applyMacro(') && strip.includes('onKeyDown={'));
check('L-8(3) evidence: embed setParam goes through validateAiPatch before applyValue',
  /case 'setParam':[\s\S]{0,200}validateAiPatch\(/.test(read('lib/embedControl.ts')));

const BUNDLE = join(ROOT, 'scripts', `.r1-m6-test-${process.pid}.mjs`);
let lib = null;
try {
  await build({
    stdin: { contents: "export * from './lib/macroControls.ts';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
  });
  lib = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`macroControls bundles (${String(error.message).split('\n')[0]})`, false);
}
if (lib) {
  const { MACRO_DEFINITIONS, getMacroUpdates, getMacroValue } = lib;
  const def = (id) => MACRO_DEFINITIONS.find((d) => d.id === id);
  const apply = (definition, p) => {
    const cfg = {};
    getMacroUpdates(definition, p).forEach(({ key, value }) => { cfg[key] = value; });
    return cfg;
  };
  // L-8(1)
  for (const d of MACRO_DEFINITIONS) {
    const ups = getMacroUpdates(d, Number.NaN);
    if (!ups.every((u) => Number.isFinite(u.value))) { check(`L-8: NaN position writes only finite values (${d.id})`, false); }
  }
  check('L-8: NaN position writes only finite values (all macros)', MACRO_DEFINITIONS.every((d) => getMacroUpdates(d, Number.NaN).every((u) => Number.isFinite(u.value))));
  check('L-8: NaN behaves like position 0', JSON.stringify(getMacroUpdates(def('chaos'), Number.NaN)) === JSON.stringify(getMacroUpdates(def('chaos'), 0)));
  check('L-8: +/-Infinity still clamp to 1 / 0', JSON.stringify(getMacroUpdates(def('chaos'), Infinity)) === JSON.stringify(getMacroUpdates(def('chaos'), 1))
    && JSON.stringify(getMacroUpdates(def('chaos'), -Infinity)) === JSON.stringify(getMacroUpdates(def('chaos'), 0)));
  // M-6 round trip (measured bounds)
  let worstChaos = 0; let worstDensity = 0; let worstAll = 0;
  for (let i = 0; i <= 100; i += 1) {
    const p = i / 100;
    worstChaos = Math.max(worstChaos, Math.abs(getMacroValue(apply(def('chaos'), p), def('chaos')) - p));
    worstDensity = Math.max(worstDensity, Math.abs(getMacroValue(apply(def('density'), p), def('density')) - p));
    for (const d of MACRO_DEFINITIONS) worstAll = Math.max(worstAll, Math.abs(getMacroValue(apply(d, p), d) - p));
  }
  console.log(`measured: worst |read(write(p)) - p| chaos=${worstChaos.toExponential(2)} density=${worstDensity.toExponential(2)} all=${worstAll.toExponential(2)}`);
  check('M-6: Chaos round trip is exact to 1e-9 over p=0..1 step 0.01', worstChaos < 1e-9);
  check('M-6: Density (rounded targets) stays within 0.03 of p (measured above)', worstDensity < 0.03);
  // iterate write -> read -> write ... : does it settle on a fixed point (no oscillation)?
  let worstSteps = 0; let worstResidual = 0;
  for (const d of MACRO_DEFINITIONS) for (let i = 0; i <= 100; i += 1) {
    let pos = i / 100; let steps = 0;
    for (; steps < 10; steps += 1) {
      const next = getMacroValue(apply(d, pos), d);
      if (Math.abs(next - pos) < 1e-12) break;
      pos = next;
    }
    const residual = Math.abs(getMacroValue(apply(d, pos), d) - pos);
    worstSteps = Math.max(worstSteps, steps); worstResidual = Math.max(worstResidual, residual);
  }
  console.log(`measured: write->read iteration reaches a fixed point within ${worstSteps} steps (worst residual ${worstResidual.toExponential(2)})`);
  check('M-6: write->read->write... settles on a fixed point (measured 6 steps worst; cap 10 => no oscillation), all macros', worstSteps < 10 && worstResidual < 1e-9);
  // out-of-range / NaN configs read back inside [0,1]
  const bad = { layer2Complexity: 999, layer3Complexity: Number.NaN, gpgpuTurbulence: -4 };
  const v = getMacroValue(bad, def('chaos'));
  check('M-6: out-of-range / NaN config values still read back within [0,1]', Number.isFinite(v) && v >= 0 && v <= 1);
}
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
