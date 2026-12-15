// STREAM-WIDGET-SHELF (2026-12-10, isolated unit) — pins for moving
// the Live Canvas Stream UI out of its floating pill (fixed over
// the canvas bottom-right) into the preset shelf's export cluster.
//
// The pin set is source-assertion based, like the shell-track and
// bottombar-stow units: the layout root must no longer mount the
// widget over the scene, the renderer ref must travel the existing
// AppRootLayout -> ControlPanel -> shelf props path, the shelf
// must own the stream state (so a recording — and its handle
// indicator — survives the shelf being stowed), the widget file
// must be a shelf section rather than a fixed pill, and no
// .mg-stream-widget dock rule may remain in styles.css. The
// recording engine (lib/useCanvasStream.ts) is pinned as present
// and untouched in shape (its exports), not re-implemented.
// The 2026-12-12 download-fix pins below add the mount-boundary
// side: the finished recording's automatic download must fire from
// the shelf (which owns the stream state and survives stowing),
// never from an effect inside the widget (which unmounts on every
// stow and re-fired the same .webm on every reopen).
// Run: node scripts/stream-widget-shelf.test.mjs   (from the project root)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/* ---- layout root: no floating mount, ref travels the shell prop -- */
const layout = read('components/AppRootLayout.tsx');
check('layout root does not import the stream widget', !layout.includes("from './canvasStreamWidget'"));
check('layout root does not mount the stream widget', !layout.includes('<CanvasStreamWidget'));
{
  const start = layout.indexOf('shell={{');
  const end = start >= 0 ? layout.indexOf('}}', start) : -1;
  const shellBlock = start >= 0 && end > start ? layout.slice(start, end) : '';
  check('shell payload carries rendererRef to the deck', shellBlock.includes('rendererRef'), shellBlock.slice(0, 120));
}

/* ---- ControlPanel: the shell prop type + hand-off to the shelf --- */
const panel = read('components/ControlPanel.tsx');
check('ControlPanelShellProps declares rendererRef', panel.includes('rendererRef: React.RefObject<THREE.WebGLRenderer | null>;'));
check('ControlPanel hands rendererRef to the shelf', panel.includes('rendererRef={props.shell.rendererRef}'));

/* ---- shelf (chrome): owns the stream state, hosts the section ---- */
const chrome = read('components/controlPanelChrome.tsx');
check('shelf imports the stream hook from lib', chrome.includes("from '../lib/useCanvasStream'"));
check('shelf owns the stream state', chrome.includes('const stream = useCanvasStream(rendererRef);'));
check('stowed handle carries the recording indicator', chrome.includes('data-testid="shelf-rec-indicator"'));
check('shelf hosts the stream section', chrome.includes('<CanvasStreamWidget stream={stream} />'));
check(
  'stream section sits under the export footer',
  chrome.indexOf('<ControlPanelFooter') >= 0
    && chrome.indexOf('<CanvasStreamWidget stream={stream} />') > chrome.indexOf('<ControlPanelFooter'),
);

/* ---- the widget file: a shelf section, not a floating pill ------- */
const widget = read('components/canvasStreamWidget.tsx');
check('widget has no fixed pill positioning', !widget.includes('fixed bottom-6 right-6'));
check('widget has no mg-stream-widget class', !widget.includes('mg-stream-widget'));
check('widget renders as the shelf stream section', widget.includes('data-testid="stream-section"') && widget.includes('mg-stream-section'));
check('widget receives the stream state as a prop', widget.includes('stream: CanvasStreamState'));
check('widget does not call the stream hook itself', !widget.includes('useCanvasStream('));
check('widget keeps the capture settings contents', widget.includes('Capture FPS') && widget.includes('Bitrate'));
check('widget keeps the record actions', widget.includes('Start Recording') && widget.includes('Stop &amp; Save'));
check('widget keeps the OBS hint contents', widget.includes('OBS Browser Source'));

/* ---- download firing: once per recording, from the shelf ------- */
// Defect fixed 2026-12-12 (#200 pre-landing review): the automatic
// download used to be an effect inside <CanvasStreamWidget> keyed
// on [downloadUrl, downloadName]. The widget unmounts every time
// the shelf is stowed while the stream state — downloadUrl
// included — lives on in the shelf, so the effect re-fired the
// same .webm on every reopen. The firing now lives in the shelf,
// beside the state it consumes; the widget keeps only the manual
// Download Again button.
check('widget carries no effect hook (no auto-download effect)', !widget.includes('useEffect'));
check('widget keeps the manual Download Again button', widget.includes('Download Again'));
{
  // All positions are measured from the shelf's own hook call:
  // this file hosts other components (and other `if (!open)`
  // branches), so a whole-file indexOf would point at the wrong
  // component. The firing effect must sit in the window between
  // the hook call and the shelf's stowed branch — the part of the
  // shelf that never unmounts.
  const hookAt = chrome.indexOf('const stream = useCanvasStream(rendererRef);');
  const branchAt = hookAt >= 0 ? chrome.indexOf('if (!open)', hookAt) : -1;
  const shelfHead = hookAt >= 0 && branchAt > hookAt ? chrome.slice(hookAt, branchAt) : '';
  check(
    'stream state is created above the stowed branch',
    hookAt >= 0 && branchAt > hookAt,
  );
  check(
    'shelf fires the automatic download itself, above the stowed branch',
    shelfHead.includes('React.useEffect') && shelfHead.includes("document.createElement('a')")
      && shelfHead.includes('stream.downloadUrl') && shelfHead.includes('stream.downloadName'),
  );
  const indAt = branchAt >= 0 ? chrome.indexOf('data-testid="shelf-rec-indicator"', branchAt) : -1;
  check(
    'recording indicator is gated on stream.isRecording inside the stowed branch',
    indAt > branchAt && chrome.slice(branchAt, indAt).includes('stream.isRecording'),
  );
}

/* ---- styles: no dock rule remains -------------------------------- */
const css = read('styles.css');
check('styles.css has no .mg-stream-widget rule', !css.includes('.mg-stream-widget'));

/* ---- the recording engine is still there, same shape ------------- */
const engine = read('lib/useCanvasStream.ts');
check('engine still exports useCanvasStream', engine.includes('export function useCanvasStream'));
check('engine still exports formatElapsed', engine.includes('export function formatElapsed'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
