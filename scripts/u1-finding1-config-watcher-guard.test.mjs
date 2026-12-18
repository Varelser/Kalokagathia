// U1 finding 1 — dedicated test (regression guard; the hypothesis is
// NOT CONFIRMED for the hooks it named). The audit suspected that the
// config-watching hooks (useConfigHistory / useConfigUndoRedo) setState
// inside an effect on every config change and re-run on the inline
// applyConfig. Reading the real code (lib/*.ts) shows: both effects only
// arm a timer (setState happens in the timer callback, after the
// settle window, and is bounded), both skip when the JSON is unchanged,
// and applyConfig is read through a ref, not an effect dependency.
// This test pins those properties so the watchers cannot silently turn
// into a synchronous config -> setState -> render loop.
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('PASS', l); } else { fail++; console.log('FAIL', l); } };

function effectBodies(src) {
  const out = [];
  let i = 0;
  while ((i = src.indexOf('useEffect(() => {', i)) >= 0) {
    let depth = 0, j = src.indexOf('{', i + 'useEffect(() =>'.length - 1);
    const start = j;
    for (; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') { depth--; if (depth === 0) break; }
    }
    out.push(src.slice(start, j + 1));
    i = j;
  }
  return out;
}
// strip setTimeout callbacks: setState inside a timer is deferred, not synchronous in the effect
const stripTimers = (b) => b.replace(/window\.setTimeout\(\(\) => \{[\s\S]*?\n    \}, SETTLE_MS\)/g, 'TIMER');

const hist = readFileSync('lib/useConfigHistory.ts', 'utf8');
const undo = readFileSync('lib/useConfigUndoRedo.ts', 'utf8');

const histEffects = effectBodies(hist).map(stripTimers);
ok(histEffects.length >= 1, 'useConfigHistory: config effect located');
ok(histEffects.every((b) => !/setEntries|setCanUndo|setCanRedo|setConfig/.test(b)), 'useConfigHistory: no synchronous setState in any effect body (only in the settle timer)');
ok(/if \(json === lastJsonRef\.current\) return;/.test(hist), 'useConfigHistory: unchanged config returns early');
ok(/if \(prev\.some\(\(entry\) => entry\.json === json\)\) return prev;/.test(hist), 'useConfigHistory: duplicate state keeps identity (no re-render)');

const undoEffects = effectBodies(undo);
ok(undoEffects.length >= 3, 'useConfigUndoRedo: effects located');
// the config watcher effect (the one that arms commitPending)
const watcher = undoEffects.find((b) => b.includes('commitPending'));
ok(!!watcher && !/setCanUndo|setCanRedo|syncFlags|setConfig|applyConfig/.test(watcher), 'useConfigUndoRedo: config watcher effect has no synchronous setState / apply');
ok(!!watcher && /JSON\.stringify\(config\) === present\.json/.test(watcher), 'useConfigUndoRedo: watcher skips when config equals the present snapshot');
ok(/applyConfigRef\.current = applyConfig;/.test(undo), 'useConfigUndoRedo: applyConfig is read through a ref');
ok(/\[cancelPending, commitPending, config, settleMs, suspended\]/.test(undo), 'useConfigUndoRedo: watcher deps exclude applyConfig');
ok(/syncFlags[\s\S]{0,80}setCanUndo\(pastRef\.current\.length > 0\)/.test(undo), 'useConfigUndoRedo: flags are booleans (setState bails out on equal values)');

// App.tsx wiring still passes the inline applyConfig (that is safe only because of the ref)
const app = readFileSync('App.tsx', 'utf8');
ok(/useConfigUndoRedo\(\{\s*applyConfig:/.test(app), 'App.tsx passes inline applyConfig (safe only while the ref pin above holds)');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
