// BOTTOMBAR-STOW (isolated unit, 2026-12-10): the transport bar
// stows like the other edges — stowed it is a slim 18px strip in a
// 38px track, hovering the bottom edge (or focusing inside it)
// raises the full bar, and the stage-2 sheet peek on bottom hover
// is removed (the sheet opens only through its own controls).
// Pinned here, as literals over the three source files:
//   - the hover plumbing: 'transport' joins ShellHoverEdge but NOT
//     ShellEdgeState (no pin, no persisted state, no config key);
//   - the effective open state: hovered OR not-desktop-width, so
//     below 641px the bar is forced open and the strip never
//     renders (the decided mobile form is untouched);
//   - the sheet's open state is isOpen only, on both the layout
//     root (sheetOpen) and the deck (sheetVisible), and the
//     sheetPeekOpen prop is gone from both sides;
//     (UI prototype stage 4 / item 7: rewritten to the decided
//     stage-1 A form — isOpen OR the desktop transient / hover open,
//     handed to the deck as shell.sheetOpen; the transport also stays
//     open while the sheet is hovered);
//   - the strip branch in ControlPanelTransportBar: h-[18px],
//     carrying the bar's grid class, with the play toggle keeping
//     its transport-play-toggle testid — the testid appears exactly
//     twice in the file, once per mutually exclusive branch, so
//     exactly one play control is ever rendered;
//   - the <=640px transport rule in styles.css is unchanged.
// The rendered geometry (strip inside its track, canvas +30px,
// hover timing, drag hold) is measured by this unit's Playwright
// probe on the mini, not here. Track sizes themselves are pinned
// by review2-s5-e12-shell-tracks.test.mjs (E-2 arithmetic).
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
const chrome = read('components/controlPanelChrome.tsx');
const styles = read('styles.css');

// ---- hover plumbing -----------------------------------------------------
check(
  "ShellHoverEdge includes 'transport'",
  /export type ShellHoverEdge = keyof ShellEdgeState \| 'sheet' \| 'transport';/.test(rootLayout),
);
check(
  'ShellEdgeState (pin type) has no transport member',
  !/interface ShellEdgeState \{[^}]*transport/.test(rootLayout),
);
check(
  'edge pins fallback has no transport member',
  !/const fallback: ShellEdgeState = \{[^}]*transport/.test(rootLayout),
);
check(
  'edgeHover initial state includes transport: false',
  /useState<Record<ShellHoverEdge, boolean>>\(\{\s*header: false,\s*rail: false,\s*shelf: false,\s*sheet: false,\s*transport: false,\s*\}\)/.test(rootLayout),
);
check(
  'Esc close-all resets transport hover too',
  /setEdgeHover\(\{ header: false, rail: false, shelf: false, sheet: false, transport: false \}\)/.test(rootLayout),
);

// ---- effective open state -------------------------------------------------
// UI prototype stage 4 / item 7: rewritten to the decided stage-1 A form.
// The transport also stays open while the pointer is on the sheet (so the
// sheet does not shift under the pointer); the pre-prototype form
// (hovered OR not desktop only) must fail.
check(
  'transportOpen = hovered OR sheet hovered OR not desktop width (mobile forced open)',
  /const transportOpen = edgeHover\.transport \|\| edgeHover\.sheet \|\| !desktopWidth;/.test(rootLayout)
    && !/const transportOpen = edgeHover\.transport \|\| !desktopWidth;/.test(rootLayout),
);
check(
  'desktop width is subscribed via the 641px matchMedia query',
  /useState<boolean>\(\s*\(\) => typeof window === 'undefined' \|\| window\.matchMedia\('\(min-width: 641px\)'\)\.matches,\s*\)/.test(rootLayout)
    && /mq\.addEventListener\('change', onChange\)/.test(rootLayout),
);
// Re-read at the COMMAND-PALETTE-TRACK landing (2026-12-14,
// E1 landing instruction (3)): the signature tail gained the
// palette terms after transportOpen, so the pin now covers
// the full union tail instead of ending at transportOpen.
// Re-read at the SETTINGS-PAGE-TRACK landing (2026-12-15): the
// signature tail gained the settings term after the palette
// terms, so the pin now covers the full union tail instead of
// ending at paletteVisibleRows.
check(
  'layout signature includes transportOpen, then the palette terms, then settingsOpen (SETTINGS-PAGE-TRACK)',
  /const layoutSignature = `[^`]*\$\{transportOpen\}\|\$\{paletteOpen\}\|\$\{paletteVisibleRows\}\|\$\{settingsOpen\}`;/.test(rootLayout),
);
check(
  'shell prop hands transportOpen to the deck',
  /shell=\{\{[^}]*transportOpen,/.test(rootLayout),
);

// ---- sheet peek removed -----------------------------------------------------
// UI prototype stage 4 / item 7: rewritten to the decided stage-1 A form —
// the sheet is open when pinned (isOpen) OR, on desktop, transiently
// opened / hovered. The peek prop stays gone (asserts below unchanged).
check(
  'root sheetOpen = isOpen OR (desktop AND sheet hover / transient open)',
  /const sheetOpen = controlPanelProps\.isOpen \|\| \(desktopWidth && edgeHover\.sheet\);/.test(rootLayout)
    && !/const sheetOpen = controlPanelProps\.isOpen;/.test(rootLayout),
);
check(
  'no sheetPeekOpen remains in AppRootLayout',
  !/sheetPeekOpen/.test(rootLayout),
);
check(
  'no sheetPeekOpen remains in ControlPanel',
  !/sheetPeekOpen/.test(controlPanel),
);
// UI prototype stage 4 / item 7: the deck shows the sheet from the
// root's effective open state (shell.sheetOpen), not from isOpen alone.
check(
  'deck sheetVisible follows the root effective sheetOpen',
  /const sheetOpen = props\.shell\.sheetOpen;/.test(controlPanel)
    && /const sheetVisible = sheetOpen;/.test(controlPanel)
    && !/const sheetVisible = isOpen;/.test(controlPanel),
);
check(
  'shell prop type carries transportOpen',
  /transportOpen: boolean;/.test(controlPanel),
);

// ---- deck wiring -------------------------------------------------------------
check(
  "deck builds a transport edge fx",
  /const transportFx = makeEdgeFx\('transport'\);/.test(controlPanel),
);
check(
  'transport bar receives the transport fx (not the sheet fx)',
  /<ControlPanelTransportBar[\s\S]*?fx=\{transportFx\}/.test(controlPanel),
);
check(
  'transport bar receives open from the shell prop',
  /<ControlPanelTransportBar[\s\S]*?open=\{props\.shell\.transportOpen\}/.test(controlPanel),
);
check(
  'sheet element keeps its own sheet fx (auto-fade reporting unchanged)',
  /<div \{\.\.\.sheetFx\} className=\{`mg-sheet /.test(controlPanel),
);

// ---- strip branch (controlPanelChrome) ---------------------------------------
check(
  'transport bar takes an open prop',
  /\/\*\* BOTTOMBAR-STOW: effective open state \(root-owned\)\. \*\/\s*open: boolean;/.test(chrome),
);
check(
  'stowed branch returns the 18px strip with the bar grid class',
  /if \(!open\) \{\s*return \(\s*<div \{\.\.\.fx\} style=\{mgGlassStyle\(glossBoost\)\} className=\{`mg-edge mg-transportbar [^`]*h-\[18px\]/.test(chrome),
);
check(
  'play toggle testid appears exactly twice (strip branch + bar branch)',
  (chrome.match(/data-testid="transport-play-toggle"/g) || []).length === 2,
  String((chrome.match(/data-testid="transport-play-toggle"/g) || []).length),
);
check(
  'strip play button keeps the Pause/Play title pair',
  /if \(!open\) \{[\s\S]*?title=\{isPlaying \? 'Pause' : 'Play'\}/.test(chrome),
);
check(
  'sheet toggle testid appears exactly once (bar branch only, none in the strip)',
  (chrome.match(/data-testid="sheet-toggle"/g) || []).length === 1,
  String((chrome.match(/data-testid="sheet-toggle"/g) || []).length),
);
check(
  'open hint chevron is present in the strip branch',
  /if \(!open\) \{[\s\S]*?<ChevronUp size=\{12\}/.test(chrome),
);

// ---- mobile form untouched ---------------------------------------------------
check(
  '<=640px transport rule (min-height 52px) is unchanged in styles.css',
  /\.mg-transportbar \{\s*min-height: 52px;/.test(styles),
);
check(
  'no transport member was added to the persisted pin key handling',
  !/edgePins\.transport|pins\.transport/.test(rootLayout + controlPanel),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
