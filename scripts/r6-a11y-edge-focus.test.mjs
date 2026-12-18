// R6 F-01 / F-02 (a11y edge focus) — dedicated test.
//
// Target: lib/edgeFocus.ts (shouldRaiseEdgeOnFocus / isFocusLost / handOffFocusIfLost).
// The module is bundled with esbuild and exercised with minimal DOM stand-ins.
// Root is switchable: R6_ROOT=<project dir> (default: this project).
//   fixed : R6_ROOT=/Users/varelser_mini/cc-impl-r6/project  -> all PASS
//   base  : R6_ROOT=/Users/varelser_mini/reh423/project      -> module absent -> FAIL
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = process.env.R6_ROOT || join(here, '..');
const require = createRequire(join(here, '..', 'package.json'));

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log(`PASS  ${msg}`); }
  else { fail++; console.log(`FAIL  ${msg}`); }
}
function finish() {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (!fail) console.log('ALL PASS');
  process.exit(fail ? 1 : 0);
}

console.log(`R6_ROOT = ${root}`);
const modPath = join(root, 'lib/edgeFocus.ts');
const exists = existsSync(modPath);
ok(exists, 'lib/edgeFocus.ts exists under R6_ROOT');
if (!exists) {
  console.log('NOTE: module absent -> remaining checks cannot run (failure by missing module)');
  finish();
}

let mod;
try {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({
    entryPoints: [modPath], bundle: true, write: false, format: 'cjs', platform: 'node',
    external: ['react'], logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, (n) => {
    // react is only needed by the hook, which these tests do not call
    try { return require(join(root, 'node_modules', n)); } catch { return {}; }
  });
  mod = m.exports;
} catch (e) {
  ok(false, `bundle/load lib/edgeFocus.ts (${e.message})`);
  finish();
}
ok(true, 'bundle/load lib/edgeFocus.ts');

const { shouldRaiseEdgeOnFocus, isFocusLost, handOffFocusIfLost, STOWED_EDGE_CLASS, useFocusHandoff } = mod;
ok(typeof shouldRaiseEdgeOnFocus === 'function', 'export: shouldRaiseEdgeOnFocus');
ok(typeof isFocusLost === 'function', 'export: isFocusLost');
ok(typeof handOffFocusIfLost === 'function', 'export: handOffFocusIfLost');
ok(typeof useFocusHandoff === 'function', 'export: useFocusHandoff');
ok(STOWED_EDGE_CLASS === 'mg-edge-stowed', 'export: STOWED_EDGE_CLASS = mg-edge-stowed');

// ---- F-01: shouldRaiseEdgeOnFocus ----
const stowedTarget = { closest: (sel) => (sel === '.mg-edge-stowed' ? {} : null) };
const openTarget = { closest: () => null };
for (const edge of ['header', 'rail', 'shelf']) {
  ok(shouldRaiseEdgeOnFocus(edge, stowedTarget) === false, `F-01: focus on stowed ${edge} strip does not raise the edge`);
  ok(shouldRaiseEdgeOnFocus(edge, openTarget) === true, `F-01: focus on non-stowed ${edge} control raises the edge`);
}
for (const edge of ['sheet', 'settings', 'other']) {
  ok(shouldRaiseEdgeOnFocus(edge, stowedTarget) === true, `F-01: non-strip edge "${edge}" still raises on focus`);
}
ok(shouldRaiseEdgeOnFocus('header', null) === true, 'F-01: null target -> raises (safe default)');
ok(shouldRaiseEdgeOnFocus('header', undefined) === true, 'F-01: undefined target -> raises');
ok(shouldRaiseEdgeOnFocus('rail', {}) === true, 'F-01: target without closest() -> raises');
let asked = null;
shouldRaiseEdgeOnFocus('shelf', { closest: (s) => { asked = s; return null; } });
ok(asked === '.mg-edge-stowed', 'F-01: queries the .mg-edge-stowed selector');

// ---- F-02: isFocusLost ----
const body = { tag: 'body' };
const btn = { tag: 'button' };
ok(isFocusLost({ activeElement: null, body }) === true, 'F-02: activeElement null -> lost');
ok(isFocusLost({ activeElement: undefined, body }) === true, 'F-02: activeElement undefined -> lost');
ok(isFocusLost({ activeElement: body, body }) === true, 'F-02: activeElement === body -> lost');
ok(isFocusLost({ activeElement: btn, body }) === false, 'F-02: activeElement on a control -> not lost');

// ---- F-02: handOffFocusIfLost ----
function mkDoc(active, targets) {
  const calls = [];
  const doc = {
    activeElement: active, body,
    querySelector: (sel) => {
      const m = /^\[data-testid="(.*)"\]$/.exec(sel);
      if (!m || !(m[1] in targets)) return null;
      return { focus: (opts) => calls.push({ id: m[1], opts }) };
    },
  };
  return { doc, calls };
}
{
  const { doc, calls } = mkDoc(body, { 'rail-expand': 1 });
  ok(handOffFocusIfLost(doc, 'rail-expand') === true, 'F-02: lost focus + target present -> returns true');
  ok(calls.length === 1 && calls[0].id === 'rail-expand', 'F-02: focus() called once on the requested testid');
  ok(calls[0] && calls[0].opts && calls[0].opts.preventScroll === true, 'F-02: focus uses preventScroll: true');
}
{
  const { doc, calls } = mkDoc(null, { x: 1 });
  ok(handOffFocusIfLost(doc, 'x') === true && calls.length === 1, 'F-02: activeElement null also hands off');
}
{
  const { doc, calls } = mkDoc(btn, { x: 1 });
  ok(handOffFocusIfLost(doc, 'x') === false && calls.length === 0, 'F-02: focus still on a control -> no hand-off');
}
{
  const { doc, calls } = mkDoc(body, {});
  ok(handOffFocusIfLost(doc, 'missing') === false && calls.length === 0, 'F-02: target element absent -> false, no focus');
}
{
  const { doc, calls } = mkDoc(body, { x: 1 });
  ok(handOffFocusIfLost(doc, null) === false && calls.length === 0, 'F-02: null testid -> false');
  ok(handOffFocusIfLost(doc, '') === false && calls.length === 0, 'F-02: empty testid -> false');
}

// ---- wiring pins (ControlPanel.tsx) ----
const cpPath = join(root, 'components/ControlPanel.tsx');
const cp = existsSync(cpPath) ? readFileSync(cpPath, 'utf8') : '';
ok(/shouldRaiseEdgeOnFocus/.test(cp), 'wiring: ControlPanel.tsx uses shouldRaiseEdgeOnFocus');
ok(/useFocusHandoff/.test(cp), 'wiring: ControlPanel.tsx uses useFocusHandoff');
const nHandoff = (cp.match(/useFocusHandoff\(/g) || []).length;
ok(nHandoff >= 5, `wiring: useFocusHandoff called for >=5 regions (found ${nHandoff} call sites)`);

finish();
