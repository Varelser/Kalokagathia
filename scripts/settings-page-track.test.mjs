// SETTINGS-PAGE-TRACK (isolated unit, 2026-12-10): the settings
// page stops being a full-screen overlay at ≥641px. Its open state
// moves up to AppRootLayout (the top panel's placement), the root
// grid gains a right-edge settings track, and the page root becomes
// a surface inside that track, so the canvas stays visible beside
// it (the standing rule: drawn content must never be hidden). At
// ≤640px the stage-5 full-screen overlay form is kept, now decided
// by the .mg-settings-page base rule in styles.css.
// Pinned here, as literals over the four source files:
//   - the state: AppRootLayout owns settingsOpen (transient, not
//     persisted, no config key) and hands it down through the shell
//     prop; ControlPanel no longer declares it locally;
//   - the track: --mg-track-settings is 0px closed and
//     clamp(400px, 40vw, 680px) open, settingsOpen is in the
//     layout signature (scene freeze covers the track animation),
//     and the root carries mg-settings-open;
//   - the grid: areas/columns carry a fourth (settings) column at
//     ≥641px, and .mg-settings-page is placed by grid-area there
//     with position relative (not the overlay's absolute);
//   - the page itself: its root no longer carries the Tailwind
//     overlay classes (absolute inset-0 z-[90]); the base CSS rule
//     reproduces that exact placement for ≤640px; testid, role and
//     the capture-phase Esc close are unchanged;
//   - the entrances and close path are unchanged: the top bar's
//     onOpenSettings and the palette's settings command still call
//     setSettingsOpen(true), onClose still closes.
// The rendered geometry (scene shrinks, no overlap, search/reveal
// still work) is measured by this unit's Playwright probe on the
// mini, not here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

const rootLayout = read('components/AppRootLayout.tsx');
const controlPanel = read('components/ControlPanel.tsx');
const settingsPage = read('components/controlPanelSettingsPage.tsx');
const styles = read('styles.css');

// ---- state placement ------------------------------------------------------
check(
  'AppRootLayout owns the settingsOpen state',
  /const \[settingsOpen, setSettingsOpen\] = React\.useState\(false\);/.test(rootLayout),
);
check(
  'AppRootLayout hands settingsOpen down through the shell prop',
  /settingsOpen,\s*onSettingsOpenChange: setSettingsOpen,/.test(rootLayout),
);
check(
  'settingsOpen is part of the layout signature (scene freeze covers the track animation)',
  /const layoutSignature = `[^`]*\$\{settingsOpen\}`;/.test(rootLayout),
);
check(
  'the settings track is 0px closed and clamp(400px, 40vw, 680px) open',
  /'--mg-track-settings': settingsOpen \? 'clamp\(400px, 40vw, 680px\)' : '0px'/.test(rootLayout),
);
check(
  'the root carries mg-settings-open while the page is open',
  /settingsOpen \? ' mg-settings-open' : ''/.test(rootLayout),
);
check(
  'settingsOpen is not persisted (no storage key involves it)',
  !/localStorage\.(get|set)Item\([^)]*settings/i.test(rootLayout),
);
check(
  'ControlPanel no longer declares settingsOpen locally',
  !/const \[settingsOpen, setSettingsOpen\] = React\.useState\(false\);/.test(controlPanel),
);
check(
  'ControlPanel reads settingsOpen from the shell prop',
  /const settingsOpen = props\.shell\.settingsOpen;/.test(controlPanel)
    && /const setSettingsOpen = props\.shell\.onSettingsOpenChange;/.test(controlPanel),
);
check(
  'the shell props carry settingsOpen / onSettingsOpenChange',
  /settingsOpen: boolean;\s*onSettingsOpenChange: \(open: boolean\) => void;/.test(controlPanel),
);

// ---- entrances and close path unchanged ------------------------------------
check(
  'the top bar entrance still opens the page',
  /onOpenSettings=\{\(\) => setSettingsOpen\(true\)\}/.test(controlPanel),
);
check(
  'the palette settings command still opens the page',
  /id: 'settings',[^}]*run: \(\) => setSettingsOpen\(true\)/.test(controlPanel),
);
check(
  'the page render is still gated on settingsOpen and closes via onClose',
  /\{settingsOpen && \(\s*<ControlPanelSettingsPage/.test(controlPanel)
    && /onClose=\{\(\) => setSettingsOpen\(false\)\}/.test(controlPanel),
);

// ---- the page root ---------------------------------------------------------
check(
  'the page root no longer carries the Tailwind overlay classes',
  !/className="mg-settings-page[^"]*absolute inset-0/.test(settingsPage),
);
check(
  'the page root keeps its identity (mg-settings-page, testid, dialog role)',
  /className="mg-settings-page pointer-events-auto flex flex-col/.test(settingsPage)
    && /data-testid="settings-page"/.test(settingsPage)
    && /role="dialog"/.test(settingsPage),
);
check(
  'the capture-phase Esc close is unchanged',
  /window\.addEventListener\('keydown', onKeyDown, true\);/.test(settingsPage),
);

// ---- styles.css placement ----------------------------------------------------
check(
  'the base .mg-settings-page rule reproduces the stage-5 overlay placement',
  /\.mg-settings-page \{ position: absolute; inset: 0; z-index: 90; \}/.test(styles),
);
check(
  'the ≥641px grid areas carry the settings column',
  /"rail scene shelf settings"/.test(styles) && /"sheet sheet sheet settings"/.test(styles),
);
check(
  'the ≥641px grid columns carry the settings track variable',
  /grid-template-columns: var\(--mg-track-rail, 0px\) minmax\(0, 1fr\) var\(--mg-track-shelf, 0px\) var\(--mg-track-settings, 0px\);/.test(styles),
);
check(
  'the ≥641px .mg-settings-page rule places the page in the settings area',
  /\.mg-settings-page \{\s*grid-area: settings;\s*position: relative;\s*inset: auto;/.test(styles),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
