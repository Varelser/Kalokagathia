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
//
// STREAM-RELOCATE-TO-BAND (#310) re-reading of this pin set.
// #310 overturns the STREAM-WIDGET-SHELF placement decision: the
// recorder's owner is no longer the shelf. A renderless host
// (TransportStreamHost, components/transportStream.tsx), mounted
// by the layout root where the floating widget used to be, owns
// useCanvasStream and publishes its state through a tiny external
// store; the transport band subscribes to that store and renders
// the stream row, the stream toggle and the stowed-strip recording
// indicator. The shelf keeps the export cluster (ControlPanelFooter)
// but holds no stream state and receives no rendererRef. Every pin
// below that fixed the shelf form is replaced, one for one, by the
// pin that fixes the same intent in the band form — the intent is
// unchanged: the stream UI never floats over the canvas, the owner
// never unmounts, and the automatic download fires exactly once,
// from beside the state it consumes. canvasStreamWidget.tsx is
// retained in the tree, unmounted (the UI prototype's stage-1
// decision: unmount, do not delete), so its content pins are kept
// as pins on the retained file, and a new pin fixes that nothing
// mounts it. The mapping of replaced pins is recorded in the
// unit's landing-prep record and manifest.
//
// EXPORT-TAB-RELOCATE (#311) re-reading, one pin only: the export
// cluster itself has since moved out of the shelf into the
// sheet's Export tab (UI prototype stage 3 / H), so the pin
// "shelf still renders the export footer" — the #310 successor of
// the original "stream section sits under the export footer" —
// is replaced by the pin that the footer is rendered exactly
// once, in the sheet, and not in the shelf. Every other pin is
// the #310 form, unchanged.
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

/* ---- layout root: no floating mount, host mounted here --------- */
const layout = read('components/AppRootLayout.tsx');
check('layout root does not import the stream widget', !layout.includes("from './canvasStreamWidget'"));
check('layout root does not mount the stream widget', !layout.includes('<CanvasStreamWidget'));
{
  const start = layout.indexOf('shell={{');
  const end = start >= 0 ? layout.indexOf('}}', start) : -1;
  const shellBlock = start >= 0 && end > start ? layout.slice(start, end) : '';
  check('shell payload no longer carries rendererRef', start >= 0 && !shellBlock.includes('rendererRef'), shellBlock.slice(0, 120));
}
check('layout root mounts the transport stream host', layout.includes('<TransportStreamHost rendererRef={rendererRef} />'));
check('layout root does not own the recorder state itself', !layout.includes('useCanvasStream('));

/* ---- ControlPanel: no rendererRef in the shell props ----------- */
const panel = read('components/ControlPanel.tsx');
check('ControlPanelShellProps no longer declares rendererRef', !panel.includes('rendererRef: React.RefObject<THREE.WebGLRenderer | null>;'));
check('ControlPanel no longer hands rendererRef to the shelf', !panel.includes('rendererRef={props.shell.rendererRef}'));
check(
  'ControlPanel hands the stream copy handler to the top bar and the band',
  (panel.split('onCopyStream={() => { void handleCopyStream(); }}').length - 1) >= 2,
);

/* ---- transport stream host: owns the state, publishes it ------- */
// The host file does not exist in the pre-#310 form; read it as
// empty there so every host pin fails by name (the discrimination
// record) instead of dying on ENOENT.
const readOrEmpty = (rel) => {
  try {
    return read(rel);
  } catch {
    return '';
  }
};
const host = readOrEmpty('components/transportStream.tsx');
check('transport stream host imports the stream hook from lib', host.includes("from '../lib/useCanvasStream'"));
check('transport stream host owns the stream state', host.includes('const stream = useCanvasStream(rendererRef);'));
check('transport stream host renders nothing', host.includes('return null;'));
check(
  'host publishes the stream state through an external store',
  host.includes('currentStreamState = memo;')
    && host.includes('React.useSyncExternalStore(subscribeStream, getStreamSnapshot, getStreamSnapshot)'),
);

/* ---- chrome: the shelf lets go, the band renders the stream ---- */
const chrome = read('components/controlPanelChrome.tsx');
check('shelf no longer imports the stream hook', !chrome.includes('useCanvasStream'));
check('shelf no longer owns the stream state', !chrome.includes('const stream = useCanvasStream'));
check('shelf no longer hosts the stream section', !chrome.includes('<CanvasStreamWidget'));
check('shelf handle no longer carries the recording indicator', !chrome.includes('shelf-rec-indicator'));
check(
  'export footer relocated to the sheet (rendered exactly once, in the sheet only)',
  (panel.split('<ControlPanelFooter').length - 1) === 1 && !chrome.includes('<ControlPanelFooter'),
);
{
  const bandStart = chrome.indexOf('export const ControlPanelTransportBar');
  const bandEnd = bandStart >= 0 ? chrome.indexOf('export const ControlPanelShelf', bandStart) : -1;
  const band = bandStart >= 0 && bandEnd > bandStart ? chrome.slice(bandStart, bandEnd) : '';
  check('transport band subscribes to the published stream state', band.includes('const stream = useTransportStreamState();'));
  check('transport band hosts the stream row', band.includes('<TransportStreamRow stream={stream} onCopyObsUrl={onCopyStream} />'));
  check(
    'stream row takes the macro strip place while expanded',
    band.includes('stream?.expanded')
      && band.indexOf('<TransportStreamRow') >= 0
      && band.indexOf('<TransportStreamRow') < band.indexOf('<MacroStrip'),
  );
  check('stowed band strip carries the recording indicator', band.includes('{stream && <TransportStreamStripIndicator stream={stream} />}'));
  check('transport band renders the stream toggle', band.includes('{stream && <TransportStreamToggle stream={stream} />}'));
}

/* ---- the widget file: retained, unmounted, contents intact ----- */
const widget = read('components/canvasStreamWidget.tsx');
check('widget has no fixed pill positioning', !widget.includes('fixed bottom-6 right-6'));
check('widget has no mg-stream-widget class', !widget.includes('mg-stream-widget'));
check('retained widget keeps its shelf-section form', widget.includes('data-testid="stream-section"') && widget.includes('mg-stream-section'));
check('widget receives the stream state as a prop', widget.includes('stream: CanvasStreamState'));
check('widget does not call the stream hook itself', !widget.includes('useCanvasStream('));
check('widget keeps the capture settings contents', widget.includes('Capture FPS') && widget.includes('Bitrate'));
check('widget keeps the record actions', widget.includes('Start Recording') && widget.includes('Stop &amp; Save'));
check('widget keeps the OBS hint contents', widget.includes('OBS Browser Source'));
check('widget carries no effect hook (no auto-download effect)', !widget.includes('useEffect'));
check('widget keeps the manual Download Again button', widget.includes('Download Again'));
check(
  'retained widget is mounted nowhere',
  !layout.includes('CanvasStreamWidget') && !panel.includes('CanvasStreamWidget') && !chrome.includes('CanvasStreamWidget'),
);

/* ---- the band row: the live stream UI keeps its contents ------- */
check(
  'stream row keeps the capture settings contents',
  host.includes('([24, 30, 60] as const)') && host.includes('([4, 8, 16] as const)')
    && host.includes('FPS') && host.includes('Bitrate'),
);
check(
  'stream row keeps the record actions',
  host.includes('data-testid="transport-stream-start"') && host.includes('data-testid="transport-stream-stop"')
    && host.includes('Stop &amp; Save'),
);
check('stream row keeps the manual download-again action', host.includes('Download again'));
check('stream row keeps the OBS copy action', host.includes('Copy OBS URL'));

/* ---- download firing: once per recording, from the host -------- */
// Defect fixed 2026-12-12 (#200 pre-landing review), re-homed by
// #310: the automatic download used to be an effect inside
// <CanvasStreamWidget> keyed on [downloadUrl, downloadName]. The
// widget unmounted every time the shelf was stowed while the
// stream state — downloadUrl included — lived on in the shelf, so
// the effect re-fired the same .webm on every reopen. The firing
// moved to the owner: first the shelf, and with #310 the transport
// stream host, which also never unmounts (it renders nothing and
// is mounted by the layout root for the app's lifetime). The
// widget keeps only the manual Download Again button.
{
  // Positions are measured inside useTransportStream: this file
  // hosts the store, the host and the band components, so a
  // whole-file indexOf would point at the wrong component. The
  // hook call and the firing effect must both sit inside the hook
  // that owns the state.
  const hookStart = host.indexOf('export function useTransportStream');
  const hookEnd = hookStart >= 0 ? host.indexOf('\n}', hookStart) : -1;
  const hookBody = hookStart >= 0 && hookEnd > hookStart ? host.slice(hookStart, hookEnd) : '';
  check(
    'stream state is created inside the transport stream hook',
    hookBody.includes('const stream = useCanvasStream(rendererRef);'),
  );
  check(
    'host fires the automatic download itself, beside the state it owns',
    hookBody.includes('React.useEffect') && hookBody.includes('triggerDownload(downloadUrl, downloadName)')
      && host.includes("document.createElement('a')") && host.includes('anchor.click()'),
  );
  const indStart = host.indexOf('TransportStreamStripIndicator');
  const indAt = indStart >= 0 ? host.indexOf('data-testid="transport-stream-rec"', indStart) : -1;
  check(
    'strip recording indicator is gated on stream.isRecording',
    indAt > indStart && host.slice(indStart, indAt).includes('stream.isRecording ? ('),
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
