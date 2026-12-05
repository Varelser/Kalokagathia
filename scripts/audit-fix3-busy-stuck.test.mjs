// Audit fix unit 3 (audit 2-3 / 2-4 / 2-5) dedicated test:
// busy-stuck group. Wiring pins per handler / window /
// worker (these are React + Worker surfaces that the node
// harness cannot mount; the pins assert the exact release
// structure the audit required).
import fs from 'node:fs';
import { join } from 'node:path';

const CWD = process.cwd();
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

function segment(src, signature, maxLen = 9000) {
  const i = src.indexOf(signature);
  if (i < 0) return '';
  return src.slice(i, i + maxLen);
}
function hasTryFinally(seg) {
  const t = seg.indexOf('try {');
  const f = seg.indexOf('} finally {', t);
  const rel = seg.indexOf('setBusy(false);', f);
  return t > 0 && f > t && rel > f;
}

// --- 2-3: PlayTabTools handlers ---
const tools = read('components/controlPanelPlayTabTools.tsx');
for (const name of ['handlePrtExport', 'handleMeshSeriesExport', 'handleSkinningExport', 'handleTrailExport']) {
  const seg = segment(tools, `const ${name} = async () => {`, 2600);
  ok(`${name} wraps its await in try/finally`, hasTryFinally(seg));
  ok(`${name} still sets busy first`, seg.indexOf('setBusy(true);') > 0 && seg.indexOf('setBusy(true);') < seg.indexOf('try {'));
}
{
  const seg = segment(tools, 'const handleCapture = async () => {', 9500);
  ok('handleCapture wraps its body in try/finally', hasTryFinally(seg));
  const f = seg.indexOf('} finally {');
  ok('handleCapture finally also clears progress', seg.slice(f, f + 120).includes("setProgress('');"));
}

// --- 2-3: AiTab send ---
const ai = read('components/controlPanelAiTab.tsx');
{
  const seg = segment(ai, 'const send = React.useCallback(async (rawText: string) => {', 9500);
  ok('send wraps its body in try/finally', hasTryFinally(seg));
  ok('send keeps the early busy guard outside the try', seg.indexOf('if (!text || busy) return;') < seg.indexOf('setBusy(true);'));
}

// --- 2-4: ScriptBake window + host ---
const win = read('components/ScriptBakeWindow.tsx');
ok('bake result timeout constant', win.includes('const BAKE_RESULT_TIMEOUT_MS = 120000;'));
ok('runBake arms the timeout', win.includes('bakeTimerRef.current = window.setTimeout(() => {'));
ok('timeout releases the button', win.includes("setRunResult('ベイク実行: ホストから結果が返りませんでした（タイムアウト）。本体の画面が開いているか確認して、もう一度試してください。');"));
{
  const seg = segment(win, "event.data.type === 'script-bake-window-bake-result'", 600);
  ok('bake result clears the timer', seg.includes('window.clearTimeout(bakeTimerRef.current);'));
}
const host = read('components/controlPanelGlobalDisplayGpgpuScriptBake.tsx');
{
  const seg = segment(host, 'void (async () => {', 2600);
  ok('host bake run is wrapped in try/catch', seg.includes('try {') && seg.includes('} catch (error) {'));
  ok('host catch answers the window with a failure result', seg.includes("summary: `ベイク実行: 失敗 — ${message}`"));
  ok('host catch sets a failure status', seg.includes('setStatus(`スクリプトベイクに失敗しました: ${message}`);'));
}

// --- 2-5: particle data worker + scene effect ---
const worker = read('components/sceneParticleSystemWorker.ts');
ok('worker has an onerror receiver', worker.includes('sharedWorkerInstance.onerror = () => {'));
ok('worker request timeout exists', worker.includes('const WORKER_REQUEST_TIMEOUT_MS = 30000;'));
ok('pending requests settle via the sync fallback', worker.includes('pending.resolve(generateParticleData(pending.config, pending.layerIndex, pending.isAux, pending.auxMode));'));
ok('wedged worker instance is dropped', worker.includes('sharedWorkerInstance = null;'));
ok('answered requests clear their timer', worker.includes('clearTimeout(pending.timer);'));
const scene = read('components/sceneParticleSystem.tsx');
{
  const seg = segment(scene, 'generateParticleDataAsync(config, layerIndex, isAux, auxMode)', 900);
  ok('scene effect catches async failure', seg.includes('}).catch(() => {'));
  ok('scene catch falls back to synchronous generation', seg.includes('setData(generateParticleData(config, layerIndex, isAux, auxMode));'));
}

console.log(`${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);
