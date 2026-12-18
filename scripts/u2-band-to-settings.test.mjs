// scripts/u2-band-to-settings.test.mjs
// U2 (2026-12-17, isolated copy): the Live Canvas Stream capture
// settings (FPS / Bitrate) move from the transport band's stream row
// to the settings page (環境 › S2, anchor env-stream), reachable by
// the settings search; the band keeps the record actions and a link
// that opens the settings page at that row. No new storage key.
//
// Run: node scripts/u2-band-to-settings.test.mjs   (from the project root)

import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(p, 'utf8');
let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures += 1;
};

const host = read('components/transportStream.tsx');
const page = read('components/controlPanelSettingsPage.tsx');
const index = read('lib/settingsIndex.ts');
const decl = read('lib/settingsDeclarations.ts');
const panel = read('components/ControlPanel.tsx');
const strings = read('lib/uiStrings.ts');
const hook = read('lib/useCanvasStream.ts');

/* ---- the band row no longer carries the selectors -------------- */
const rowStart = host.indexOf('export const TransportStreamRow');
const rowBody = rowStart >= 0 ? host.slice(rowStart) : '';
check('band row is found', rowBody.length > 0);
check('band row no longer renders the FPS selector', !rowBody.includes('setStreamFps') && !rowBody.includes('([24, 30, 60] as const)'));
check('band row no longer renders the Bitrate selector', !rowBody.includes('setBitrate') && !rowBody.includes('([4, 8, 16] as const)'));
check('band row keeps the record actions', rowBody.includes('data-testid="transport-stream-start"') && rowBody.includes('data-testid="transport-stream-stop"'));
check('band row keeps Download again and Copy OBS URL', rowBody.includes('Download again') && rowBody.includes('Copy OBS URL'));
check(
  'band row links to the settings row (path kept)',
  rowBody.includes('data-testid="transport-stream-settings"') && rowBody.includes('onClick={openStreamSettings}'),
);

/* ---- the selectors exist once, rendered by the settings page ---- */
const capStart = host.indexOf('export const TransportStreamCaptureSettings');
const capBody = capStart >= 0 && rowStart > capStart ? host.slice(capStart, rowStart) : '';
check('capture settings component holds both selectors', capBody.includes('([24, 30, 60] as const)') && capBody.includes('([4, 8, 16] as const)'));
check('capture settings write through the host state', capBody.includes('stream.setStreamFps(fps)') && capBody.includes('stream.setBitrate(mb)'));
check('capture settings are locked while recording', capBody.includes('const locked = stream.isRecording;') && capBody.includes('disabled={locked}'));
check('settings page renders the capture settings', page.includes('<TransportStreamCaptureSettings stream={streamState} />'));
check('settings page subscribes to the published stream state', page.includes('const streamState = useTransportStreamState();'));
check('settings page row carries the env-stream anchor', page.includes('data-settings-anchor="env-stream"'));
check('env-stream anchor maps to the S2 group', decl.includes("anchor: 'env-stream', group: 's2'") && page.includes('ENV_ROW_BY_ANCHOR.get(anchor)?.group'));

/* ---- search reaches the row ------------------------------------- */
check(
  'settings index has a page-row for the stream settings',
  decl.split('\n').some((line) => line.includes("anchor: 'env-stream'") && line.includes("labelId: 'settings.streamTitle'") && line.includes('configKey: null'))
    && index.includes('`env:${row.anchor}`') && index.includes("pageTab: 'env'") && index.includes('anchor: row.anchor'),
);
for (const word of ["'stream'", "'配信'", "'録画'", "'bitrate'", "'ビットレート'", "'stream fps'"]) {
  check(`stream search words include ${word}`, decl.includes(word));
}
{
  // Only the declaration row itself (its aliases are the search
  // words; the bare short words are excluded from them on purpose).
  const wordsLine = decl.split('\n').find((line) => line.includes("anchor: 'env-stream'")) ?? '';
  check('stream words array is found', wordsLine.length > 0);
  check('no bare short words (fps / obs / rec) in the stream words', !/'fps'|'obs'|'rec'/.test(wordsLine));
}

/* ---- open-at-row path ------------------------------------------- */
check('ControlPanel listens for the open-settings event', panel.includes('window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings)'));
check('ControlPanel passes the jump request to the page', panel.includes('jumpRequest={settingsJump}'));
check('ControlPanel clears the jump request on close', panel.includes('if (!settingsOpen) setSettingsJump(null);'));
check('page jumps on a request', page.includes("jumpInsidePage('env', jumpRequestAnchor)"));

/* ---- strings and storage ----------------------------------------- */
check('ja/en title string exists', strings.includes("'settings.streamTitle': { ja:"));
check('ja/en note string exists', strings.includes("'settings.streamNote': {"));
check('stream FPS / bitrate stay session state (no storage key)', !hook.includes('localStorage') && !host.includes('localStorage'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
