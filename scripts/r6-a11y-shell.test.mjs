// R6-A11Y (2026-12-18): medium + low findings of the a11y / keyboard
// audit (F-03 .. F-26). Two kinds of checks, in the repo's usual style:
//   - behaviour: the pure helpers in lib/a11yShell.ts, run under node;
//   - literals: the wiring in the three shell source files, styles.css and
//     lib/uiStrings.ts (the repo has no DOM test runner for these files).
// R6_ROOT overrides the tree under test (used to run this file against a
// pre-change copy and see it fail).
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = process.env.R6_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const CH = read('components/controlPanelChrome.tsx');
const CP = read('components/ControlPanel.tsx');
const AR = read('components/AppRootLayout.tsx');
const CSS = read('styles.css');
const STR = read('lib/uiStrings.ts');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const count = (src, needle) => src.split(needle).length - 1;

let L = null;
try {
  L = await import(pathToFileURL(join(ROOT, 'lib/a11yShell.ts')).href);
} catch (e) {
  check('lib/a11yShell.ts loads', false, String(e.message).split('\n')[0]);
}
const fn = (name) => (L && L[name]) || (() => { throw new Error(`missing ${name}`); });
const safe = (f) => { try { return f(); } catch { return undefined; } };

// ---- behaviour -------------------------------------------------------
const el = (tagName, extra = {}) => ({ tagName, getAttribute: (n) => extra[n] ?? null, isContentEditable: false, ...extra });
const esc = (over = {}) => ({ key: 'Escape', target: el('DIV'), ...over });
const ctx = { paletteOpen: false, cinema: false };

// F-05
check('F-05 Esc on plain target closes edges', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc(), ctx)) === true);
check('F-05 Esc in INPUT does not', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc({ target: el('INPUT') }), ctx)) === false);
check('F-05 Esc in contentEditable does not', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc({ target: { tagName: 'DIV', isContentEditable: true } }), ctx)) === false);
check('F-05 defaultPrevented Esc does not', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc({ defaultPrevented: true }), ctx)) === false);
check('F-05 Esc with palette open does not', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc(), { ...ctx, paletteOpen: true })) === false);
check('F-05 Esc in cinema does not (leaves pins alone)', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc(), { ...ctx, cinema: true })) === false);
check('F-05 Ctrl+Esc ignored', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc({ ctrlKey: true }), ctx)) === false);
check('F-05 non-Escape ignored', safe(() => fn('shouldCloseAllEdgesOnEscape')(esc({ key: 'a' }), ctx)) === false);
check('F-05 wired in AppRootLayout', AR.includes('shouldCloseAllEdgesOnEscape(event, escapeCtxRef.current)') && AR.includes('escapeCtxRef.current = { paletteOpen, cinema }'));

// F-11
check('F-11 Space belongs to BUTTON', safe(() => fn('spaceBelongsToTarget')(el('BUTTON'))) === true);
check('F-11 Space belongs to link', safe(() => fn('spaceBelongsToTarget')(el('A'))) === true);
check('F-11 Space belongs to summary', safe(() => fn('spaceBelongsToTarget')(el('SUMMARY'))) === true);
check('F-11 Space belongs to role=switch', safe(() => fn('spaceBelongsToTarget')(el('DIV', { role: 'switch' }))) === true);
check('F-11 Space on body is free (play/pause)', safe(() => fn('spaceBelongsToTarget')(el('BODY'))) === false);
check('F-11 H ignores key repeat', safe(() => fn('shouldToggleCinemaOnH')({ repeat: true })) === false);
check('F-11 H ignores handled event', safe(() => fn('shouldToggleCinemaOnH')({ defaultPrevented: true })) === false);
check('F-11 H plain press toggles', safe(() => fn('shouldToggleCinemaOnH')({})) === true);
check('F-11 shortcuts default on', safe(() => fn('singleKeyShortcutsEnabled')({ getItem: () => null })) === true);
check('F-11 shortcuts off when stored off', safe(() => fn('singleKeyShortcutsEnabled')({ getItem: () => 'off' })) === false);
check('F-11 wired in ControlPanel + AppRootLayout', CP.includes('singleKeyShortcutsEnabled()') && CP.includes('spaceBelongsToTarget(target)') && AR.includes('shouldToggleCinemaOnH(event)'));
check('F-11 old BUTTON-only Space guard gone', !CP.includes("target.tagName === 'BUTTON') return;"));

// F-04
check('F-04 sheet not folded while focus inside', safe(() => fn('shouldFoldSheetOnPointer')(true)) === false);
check('F-04 sheet folds when focus outside', safe(() => fn('shouldFoldSheetOnPointer')(false)) === true);
check('F-04 window blur does not release edge', safe(() => fn('shouldReleaseEdgeOnBlur')({ relatedTargetInsideEdge: false, documentHasFocus: false })) === false);
check('F-04 real focus exit releases edge', safe(() => fn('shouldReleaseEdgeOnBlur')({ relatedTargetInsideEdge: false, documentHasFocus: true })) === true);
check('F-04 move inside edge keeps it', safe(() => fn('shouldReleaseEdgeOnBlur')({ relatedTargetInsideEdge: true, documentHasFocus: true })) === false);
check('F-04 wired (blur + pointer fold)', CP.includes('shouldReleaseEdgeOnBlur({') && AR.includes("shouldFoldSheetOnPointer(focusVisibleWithin(document.querySelector('.mg-sheet')))"));

// F-03
check('F-03 keyboard open moves focus', safe(() => fn('shouldMoveFocusIntoOpenedPanel')({ activeIsFocusVisible: true, activeInsideDeck: true, alreadyInsidePanel: false })) === true);
check('F-03 pointer open does not', safe(() => fn('shouldMoveFocusIntoOpenedPanel')({ activeIsFocusVisible: false, activeInsideDeck: true, alreadyInsidePanel: false })) === false);
check('F-03 already inside does not', safe(() => fn('shouldMoveFocusIntoOpenedPanel')({ activeIsFocusVisible: true, activeInsideDeck: true, alreadyInsidePanel: true })) === false);
check('F-03 sheet is a focus target + effect wired', CP.includes('tabIndex={-1}') && CP.includes('sheet.focus({ preventScroll: true })') && CP.includes('shouldMoveFocusIntoOpenedPanel({'));
check('F-02(settings) close focus handoff is useFocusHandoff, no settingsOpenerRef (BP-1 (a))', CP.includes("useFocusHandoff(settingsOpen, '[data-testid=\"settings-page\"]', null, 'top-settings')") && !CP.includes('settingsOpenerRef'));

// F-07
check('F-07 arrows wrap', safe(() => fn('nextTabIndex')('ArrowRight', 2, 3)) === 0 && safe(() => fn('nextTabIndex')('ArrowLeft', 0, 3)) === 2);
check('F-07 Home/End', safe(() => fn('nextTabIndex')('Home', 2, 5)) === 0 && safe(() => fn('nextTabIndex')('End', 0, 5)) === 4);
check('F-07 other keys / empty list ignored', safe(() => fn('nextTabIndex')('a', 0, 3)) === null && safe(() => fn('nextTabIndex')('ArrowRight', 0, 0)) === null);
check('F-07 sheet: actions outside tablist, roving + panel', CP.includes('onKeyDown={handleSheetTablistKey}') && CP.includes('aria-controls="mg-sheet-tabpanel"') && CP.includes("role: 'tabpanel'") && CP.includes('tabIndex={!sheetExportView && activeTab === tab.id ? 0 : -1}'));
{
  const tl = CP.indexOf('role="tablist"');
  const afterTabs = CP.indexOf('testid="sheet-pin"');
  const closeDiv = CP.indexOf('</div>', CP.indexOf('sheet-tab-btn-export'));
  check('F-07 sheet-pin comes after the tablist closes', tl > 0 && afterTabs > closeDiv && closeDiv > tl);
}
check('F-07 shelf: tablist holds only tabs, roving, tabpanel', CH.includes('nextTabIndex(event.key, index, all.length)') && CH.includes('id="mg-shelf-tabpanel"') && CH.includes('aria-controls="mg-shelf-tabpanel"'));
{
  const a = CH.indexOf("aria-label={t('chrome.shelfTabsAria')}");
  const b = CH.indexOf('data-testid="deck-save"');
  const tabsEnd = CH.indexOf('</div>', CH.indexOf('{tab.label}', a));
  check('F-07 deck-save is outside the shelf tablist', a > 0 && b > tabsEnd);
}

// F-12
check('F-12 ArrowUp +1, Shift +5', safe(() => fn('nextSheetHeightVh')('ArrowUp', false, 30, 18, 50)) === 31 && safe(() => fn('nextSheetHeightVh')('ArrowUp', true, 30, 18, 50)) === 35);
check('F-12 clamps to min/max', safe(() => fn('nextSheetHeightVh')('ArrowDown', true, 19, 18, 50)) === 18 && safe(() => fn('nextSheetHeightVh')('End', false, 30, 18, 50)) === 50);
check('F-12 other keys ignored', safe(() => fn('nextSheetHeightVh')('a', false, 30, 18, 50)) === null);
check('F-12 separator focusable with value + keys', CP.includes('onKeyDown={handleSheetResizeKey}') && CP.includes('aria-valuenow={Math.round(clampSheetHeight') && /role="separator"[\s\S]{0,700}tabIndex=\{0\}/.test(CP));

// F-15
check('F-15 progress numbers clamp', safe(() => JSON.stringify(fn('progressAria')(5, 10))) === '{"min":0,"max":10,"now":5}' && safe(() => JSON.stringify(fn('progressAria')(3, 0))) === '{"min":0,"max":0,"now":0}' && safe(() => fn('progressAria')(99, 10).now) === 10);
check('F-15 progressbar role in chrome', CH.includes('role="progressbar"') && CH.includes('aria-valuenow={progressAria('));

// ---- literals --------------------------------------------------------
// F-06
{
  const i = CH.indexOf('data-testid={`transport-macro-${definition.id}`}');
  check('F-06 macro range disabled in public library', i > 0 && CH.slice(i, i + 700).includes('disabled={isPublicLibrary}'));
}
// F-08
check('F-08 EdgePinButton label constant (no flip)', CH.includes("aria-label={t('common.pin')}") && !CH.includes("aria-label={pinned ? t('common.unpin') : t('common.pin')}"));
check('F-08 wakelock/fullscreen constant label', CH.includes("aria-label={t('chrome.wakeLockLabel')}") && CH.includes("aria-label={t('chrome.fullscreenEnter')}"));
check('F-08 sheet-toggle constant label', CH.includes("aria-label={t('chrome.details')}") && !CH.includes("aria-label={expanded ? t('chrome.collapse')"));
// F-09
check('F-09 four distinct close names', ['chrome.collapseHeader', 'chrome.collapseRail', 'chrome.collapseShelf'].every((k) => CH.includes(`t('${k}')`) && STR.includes(`'${k}'`)) && CP.includes("tShell('chrome.collapseSheet')") && STR.includes("'chrome.collapseSheet'"));
// F-10
check('F-10 icon-only buttons have aria-label', ['chrome.searchTitle', 'chrome.settingsTitle', 'chrome.undoTitle', 'chrome.redoTitle', 'chrome.zoomInTitle', 'chrome.zoomOutTitle', 'chrome.zoomResetTitle', 'chrome.pipTitle', 'chrome.viewingModeTitle'].every((k) => CH.includes(`aria-label={t('${k}')}`)));
check('F-10 rail tabs named without the hidden label', CH.includes('aria-label={tab.label}'));
// F-13
check('F-13 notices are live regions', count(AR, 'role="status"') >= 5 && count(AR, 'role="alert"') === 1);
// F-14
check('F-14 share note: persistent sr-only status + aria-hidden visible copy', CH.includes('data-testid="top-share-note-live" className="sr-only"') && CH.includes('data-testid="top-share-note" aria-hidden="true"'));
check('F-14 deck-copy-note is a status', CH.includes('data-testid="deck-copy-note" role="status"'));
// F-16
check('F-16 TextSeg is a labelled group', CH.includes('role="group" aria-label={title ?? caption}'));
check('F-16 export groups labelled', count(CH, 'role="group" aria-labelledby="mg-export-') === 3);
check('F-16 quality range has valuetext', CH.includes('aria-valuetext={`${Math.round(captureQuality * 100)}%`}'));
// F-17
check('F-17 deck focus-visible ring in styles.css', /\.mg-deck :is\(button, a, summary, select, \[role="tab"\], \[role="separator"\]\):focus-visible/.test(CSS));
// F-19
check('F-19 Play/Pause names localized (strip title literal kept for bottombar-stow)', count(CH, "aria-label={isPlaying ? 'Pause' : 'Play'}") === 0 && count(CH, "t('transport.pause') : t('transport.play')") === 3 && STR.includes("'transport.play'") && STR.includes("'transport.pause'"));
// F-20
check('F-20 pin indicator is "pinned", role=img', CH.includes("role=\"img\" aria-label={t('chrome.pinnedState')}") && !CH.includes('<Pin size={11} fill="currentColor" className="shrink-0 text-white/80" aria-label'));
// F-21
check('F-21 landmarks on header/rail/shelf/transport/sheet', ['Header', 'Rail', 'Shelf', 'Transport'].every((n) => CH.includes(`role="region" aria-label={t('chrome.landmark${n}')}`)) && CP.includes('id="mg-sheet" role="region"'));
check('F-21 aria-controls targets exist', CH.includes('aria-controls="mg-sheet"') && CP.includes('id="mg-sheet"') && CH.includes('aria-controls="mg-top-panel"') && CH.includes('id="mg-top-panel"'));
// F-22
check('F-22 prefers-contrast tier', /@media \(prefers-contrast: more\)[\s\S]{0,300}text-white\\\/35/.test(CSS));
// F-24
check('F-24 undo/redo/save keep focus (aria-disabled, no disabled)', count(CH, 'aria-disabled={!canUndo}') === 1 && count(CH, 'aria-disabled={!canRedo}') === 1 && CH.includes('aria-disabled={pbrProgress.active}') && !/[^-]disabled=\{(pbrProgress\.active|!canUndo|!canRedo)\}/.test(CH));
check('F-24 clicks guarded while aria-disabled', CH.includes('onClick={canUndo ? onUndo : undefined}') && CH.includes('onClick={canRedo ? onRedo : undefined}') && CH.includes('onClick={pbrProgress.active ? undefined : onSave}'));
// F-25
check('F-25 new-tab links announce it', count(CH, "{t('chrome.opensInNewTab')}") === 2 && STR.includes("'chrome.opensInNewTab'"));
// F-26
check('F-26 small targets get a 24px hit area', CH.includes('export const HIT_AREA_CLASS') && count(CH, '${HIT_AREA_CLASS}') >= 4);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
