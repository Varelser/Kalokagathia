// U1 finding 2 — dedicated test (regression guard; the premise is REFUTED).
// The audit hypothesised that the macro slider's derived position
// (getMacroValue) does not equal the written position, producing a
// write-back loop for Chaos. Measured: for Chaos (and every macro
// without roundTo) write->read-back is exact at all 101 positions,
// MacroStrip has no effect/local state that could echo a value back,
// and updateConfig does not clamp the macro keys. This test pins those
// facts so a future change that breaks them fails loudly.
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('PASS', l); } else { fail++; console.log('FAIL', l); } };

await build({ entryPoints: ['lib/macroControls.ts'], bundle: true, format: 'esm', platform: 'node', outfile: '/tmp/u1f2-mc.mjs', logLevel: 'error' });
const m = await import('/tmp/u1f2-mc.mjs?' + Date.now());

for (const d of m.MACRO_DEFINITIONS) {
  const hasRound = d.targets.some((t) => t.roundTo);
  let worst = 0;
  for (let i = 0; i <= 100; i++) {
    const p = i / 100;
    const cfg = {};
    for (const u of m.getMacroUpdates(d, p)) cfg[u.key] = u.value;
    worst = Math.max(worst, Math.abs(m.getMacroValue(cfg, d) - p));
  }
  if (hasRound) ok(worst < 0.03, `${d.id}: roundTo macro round-trip within one step (worst ${worst.toFixed(4)})`);
  else ok(worst < 1e-9, `${d.id}: write->read-back exact at all 101 positions (worst ${worst})`);
}
const chaos = m.MACRO_DEFINITIONS.find((d) => d.id === 'chaos');
ok(chaos.targets.length === 3 && !chaos.targets.some((t) => t.roundTo), 'chaos: 3 targets, no roundTo');

// structural: MacroStrip has no effect / local state that could echo a derived value back
const chrome = readFileSync('components/controlPanelChrome.tsx', 'utf8');
const start = chrome.indexOf('const MacroStrip: React.FC');
const end = chrome.indexOf('BOTTOM edge — the slim transport bar', start);
const body = chrome.slice(start, end);
ok(start > 0 && end > start, 'MacroStrip body located');
// Follow-up adjustment at the CC-1 U4-cause landing (2026-12-18): the
// touch fix registers a non-passive touchstart listener inside
// MacroStrip via React.useEffect (React props would register it as
// passive, so its preventDefault would be ignored). The invariant
// pinned here is the substance of finding 2 — no write-back path —
// so the check bans local state / layout effects outright and
// requires every effect body in the strip to be free of config
// writes (updateConfig / applyMacro / write calls / state setters).
// Follow-up adjustment at the CC-3 U1 landing (2026-12-20, judgment
// BP-1 (a), the same substantification as R1's pin): U1 adds one
// display-only local state to MacroStrip (the `operating` indicator,
// set only from pointer / keyboard event handlers). The blanket
// useState ban is therefore substantified to the finding's substance:
// no useLayoutEffect, no effect body writes back to config, and no
// state setter is invoked from inside an effect body.
const effectBodies = [];
{
  const re = /useEffect\(\s*\(\)\s*=>\s*\{/g;
  let mm = re.exec(body);
  while (mm !== null) {
    let depth = 1;
    let i = re.lastIndex;
    const from = i;
    while (i < body.length && depth > 0) {
      if (body[i] === '{') depth++;
      else if (body[i] === '}') depth--;
      i++;
    }
    effectBodies.push(body.slice(from, i - 1));
    re.lastIndex = i;
    mm = re.exec(body);
  }
}
const effectWrites = effectBodies.some((b) => /updateConfig|applyMacro|setConfig|\bset[A-Z][A-Za-z]*\s*\(|\bwrite\s*\(/.test(b));
const stateSetters = [...body.matchAll(/const \[[^\]]*,\s*([A-Za-z_$][\w$]*)\] = (?:React\.)?useState/g)].map((mm) => mm[1]);
const stateSetFromEffect = effectBodies.some((b) => stateSetters.some((setter) => b.includes(setter + '(')));
ok(!/useLayoutEffect/.test(body) && !effectWrites && !stateSetFromEffect, 'MacroStrip has no useLayoutEffect, no effect writes back to config, and no state setter runs inside an effect (no write-back path; BP-1 (a) substantified pin)');
ok(/onChange=\{\(event\) => applyMacro/.test(body), 'MacroStrip writes only from onChange');

// updateConfig writes functionally (no stale closure) and does not clamp macro keys
const helpers = readFileSync('components/useControlPanelConfigHelpers.ts', 'utf8');
ok(/setConfig\(\(prev\) => \{\s*const next = \{ \.\.\.prev, \[key\]: value \}/.test(helpers), 'updateConfig uses functional setConfig');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
