// U1 (Chaos + UI/UX audit) findings 6 / 7 / 8 / 12 / 13 / 16 / 17 — dedicated test.
//   6  : [ / ] preset keys ignore key auto-repeat.
//   7  : OBS URL copy is not cancelled by config changes (sceneBound:false) and its
//        note is shown in the stream row.
//   8  : changedKeys re-computes when the baseline is replaced (baselineVersion).
//   12 : while recording, the toggle / strip indicator report fps + bitrate.
//   13 : sheet resize handle is keyboard-operable (pure step fn + ARIA wiring).
//   16 : aria-pressed on FPS/Bitrate toggles; a failed start is reported.
//   17 : gloss sampler picks the largest canvas and skips while hidden.
// U1_ROOT lets the same test run against a pristine copy to show it fails before.
import { build } from 'esbuild';
import { readFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const ROOT = process.env.U1_ROOT || process.cwd();
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) pass++; else { fail++; console.log('FAIL', name); } };
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

async function bundle(contents) {
  const out = join(mkdtempSync(join(tmpdir(), 'u1px-')), 'b.mjs');
  try {
    await build({
      stdin: { contents, resolveDir: ROOT, loader: 'ts' },
      bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent',
      define: { __LIBRARY_SCOPE__: '"private"' },
    });
    const m = await import(pathToFileURL(out).href);
    unlinkSync(out);
    return m;
  } catch (e) { console.log('FAIL bundle', String(e.message).split('\n')[0]); fail++; return null; }
}

const cp = read('components/ControlPanel.tsx');
const ts = read('components/transportStream.tsx');
const chrome = read('components/controlPanelChrome.tsx');

// --- 6
{
  const i = cp.indexOf("event.key === '[' || event.key === ']'");
  const block = cp.slice(i, i + 900);
  ok('6: [ ] branch returns on event.repeat before loading a preset', /event\.repeat\) return;[\s\S]*onLoadPreset/.test(block));
}
// --- 7
ok('7: copy-stream action is not scene-bound', /beginShareAction\(\{ sceneBound: false \}\)/.test(cp));
ok('7: share/embed actions stay scene-bound (default)', (cp.match(/beginShareAction\(\)/g) || []).length >= 2);
ok('7: note reaches the stream row', /streamNote=\{shareNote\}/.test(cp) && /stream\?\.expanded && streamNote/.test(chrome) && /transport-stream-note/.test(chrome));
// --- 8
ok('8: baselineVersion state bumps on baseline replace and joins memo deps',
  /setBaselineVersion\(\(v\) => v \+ 1\)/.test(cp) && /\}, \[config, baselineVersion\]\);/.test(cp));
// --- 12
ok('12: toggle title reports fps/bitrate while recording', /recording \$\{stream\.streamFps\} fps \/ \$\{stream\.bitrate\} Mb/.test(ts));
// --- 13
ok('13: handle is focusable with key handler + ARIA value range',
  /tabIndex=\{0\}/.test(cp) && /onKeyDown=\{handleSheetResizeKey\}/.test(cp) && /aria-valuemin=/.test(cp) && /aria-valuemax=/.test(cp) && /aria-valuenow=/.test(cp));
{
  // Landing adjustment at the CC-3 U1 landing (2026-12-20): the duplicate
  // helper lib/sheetResizeKeys.ts is not placed; the canonical sheet-height
  // key logic is nextSheetHeightVh in lib/a11yShell.ts (the R6 form fixed
  // by the CC-3 judgment: step 1 vh, Shift 5 vh, Home/End, NaN falls back
  // to min). The pure-function checks are re-pointed to the canonical
  // helper with its values; the check count is unchanged.
  const m = await bundle(`export { nextSheetHeightVh } from './lib/a11yShell.ts';`);
  const f = m?.nextSheetHeightVh;
  ok('13: ArrowUp +1, ArrowDown -1 (canonical a11yShell step)', f?.('ArrowUp', false, 30, 18, 50) === 31 && f?.('ArrowDown', false, 30, 18, 50) === 29);
  ok('13: Shift = +5 (canonical large step)', f?.('ArrowUp', true, 30, 18, 50) === 35);
  ok('13: Home/End jump, clamp at both ends', f?.('Home', false, 30, 18, 50) === 18 && f?.('End', false, 30, 18, 50) === 50 && f?.('ArrowUp', true, 48, 18, 50) === 50 && f?.('ArrowDown', true, 20, 18, 50) === 18);
  ok('13: other keys -> null; NaN current falls back to min + step', f?.('a', false, 30, 18, 50) === null && f?.('ArrowUp', false, NaN, 18, 50) === 19);
}
// --- 16
ok('16: aria-pressed on FPS and bitrate toggles', (ts.match(/aria-pressed=\{stream\.(streamFps|bitrate) ===/g) || []).length === 2);
ok('16: start failure is rendered in the row', /transport-stream-error/.test(ts));
{
  const m = await bundle(`export { startRecordingGuarded } from './components/transportStream.tsx';`);
  const g = m?.startRecordingGuarded;
  let started = 0;
  ok('16: no renderer -> message, start not called', typeof g?.(false, () => { started++; }) === 'string' && started === 0);
  ok('16: start throws -> message with detail', /boom/.test(g?.(true, () => { throw new Error('boom'); }) ?? ''));
  ok('16: success -> null and start called once', g?.(true, () => { started++; }) === null && started === 1);
}
// --- 17
ok('17: sampler uses pickSceneCanvas and skips hidden tab', /pickSceneCanvas\(document\.querySelectorAll\('canvas'\)\)/.test(cp) && /document\.hidden/.test(cp) && !/document\.querySelector\('canvas'\)/.test(cp));
{
  const m = await bundle(`export { pickSceneCanvas } from './lib/sceneCanvasPick.ts';`);
  const p = m?.pickSceneCanvas;
  const small = { width: 64, height: 64 }, big = { width: 1920, height: 1080 }, zero = { width: 0, height: 500 };
  ok('17: largest canvas wins regardless of order', p?.([small, big]) === big && p?.([big, small]) === big);
  ok('17: zero-area / empty -> null', p?.([zero]) === null && p?.([]) === null);
}

console.log(`u1-panel-ux: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
