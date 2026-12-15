// COMMAND-PALETTE-TRACK (isolated unit, 2026-12-10): the command
// palette sits in a dedicated palette track of the root grid
// instead of overlaying the canvas on a scrim. Pinned here, as
// literals over the four source files:
//   - the open state is owned by AppRootLayout (paletteOpen), which
//     also owns the visible-row count the palette reports; both
//     enter the layout signature and the --mg-track-palette track
//     (0 while closed; chrome + rows, vh-guarded, while open);
//   - CommandPalette holds no open state of its own: it receives
//     isOpen / onOpenChange / onVisibleCountChange, keeps the ⌘K
//     toggle, the open-palette event and Esc wiring, reports its
//     result count, and closes through onOpenChange(false);
//   - the backdrop click is gated to ≤640px (desktop loses
//     click-outside-to-close, the approved change; the mobile modal
//     form, scrim classes included, is untouched);
//   - styles.css: the root grid gains a palette row, the shelf
//     anchor spans the scene+sheet rows below it, and the ≥641px
//     .mg-palette rules put the card in the track (no scrim, card
//     height-filled, list flexing) — all inside the desktop media
//     block, so ≤640px keeps the modal form.
// The rendered geometry (track growth, canvas shrink, no overlap,
// keyboard flow) is measured by this unit's Playwright probe on
// the mini, not here.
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
const palette = read('components/CommandPalette.tsx');
const styles = read('styles.css');

// ---- open-state ownership (AppRootLayout) --------------------------------
check(
  'AppRootLayout owns paletteOpen state',
  /const \[paletteOpen, setPaletteOpen\] = React\.useState\(false\);/.test(rootLayout),
);
check(
  'AppRootLayout owns the visible-row count, capped by PALETTE_STAGE_MAX_ROWS',
  /const \[paletteVisibleRows, setPaletteVisibleRows\] = React\.useState\(PALETTE_STAGE_MAX_ROWS\);/.test(rootLayout)
    && /Math\.max\(1, Math\.min\(PALETTE_STAGE_MAX_ROWS, count\)\)/.test(rootLayout),
);
check(
  'palette track var: 0 while closed, chrome + rows (34dvh guard) while open',
  /'--mg-track-palette': paletteOpen \? `calc\(\$\{PALETTE_CHROME_PX \+ 8\}px \+ min\(\$\{paletteVisibleRows \* PALETTE_ROW_PX\}px, 34dvh\)\)` : '0px'/.test(rootLayout),
);
// Re-read at the SETTINGS-PAGE-TRACK landing (2026-12-15): the
// signature tail gained the settings term after the palette
// terms; the pin covers the palette pair in place plus the
// new tail, so it is not relaxed.
check(
  'layout signature includes the palette terms (scene freeze follows)',
  /layoutSignature = `[^`]*\$\{paletteOpen\}\|\$\{paletteVisibleRows\}\|\$\{settingsOpen\}`/.test(rootLayout),
);
check(
  'shell passes palette state and callbacks to the deck',
  /paletteOpen,\s*onPaletteOpenChange: handlePaletteOpenChange,\s*onPaletteVisibleCountChange: handlePaletteVisibleCountChange,/.test(rootLayout),
);

// ---- deck wiring (ControlPanel) -------------------------------------------
check(
  'shell prop type carries the palette terms',
  /paletteOpen: boolean;\s*onPaletteOpenChange: \(open: boolean\) => void;\s*onPaletteVisibleCountChange: \(count: number\) => void;/.test(controlPanel),
);
check(
  'CommandPalette receives the shell palette props',
  /isOpen=\{props\.shell\.paletteOpen\} onOpenChange=\{props\.shell\.onPaletteOpenChange\} onVisibleCountChange=\{props\.shell\.onPaletteVisibleCountChange\}/.test(controlPanel),
);

// ---- palette component ------------------------------------------------------
check(
  'CommandPalette holds no open state of its own',
  !/const \[isOpen, setIsOpen\]/.test(palette) && !/setIsOpen\(/.test(palette),
);
check(
  'CommandPalette props carry isOpen / onOpenChange / onVisibleCountChange',
  /isOpen: boolean;\s*onOpenChange: \(open: boolean\) => void;\s*onVisibleCountChange\?: \(count: number\) => void;/.test(palette),
);
check(
  'open-palette event name is unchanged',
  /export const OPEN_PALETTE_EVENT = 'kalokagathia:open-palette';/.test(palette),
);
check(
  '⌘K / Ctrl+K toggle still wired in the palette',
  /\(event\.metaKey \|\| event\.ctrlKey\) && event\.key\.toLowerCase\(\) === 'k'/.test(palette)
    && /onOpenChangeRef\.current\(!isOpenRef\.current\)/.test(palette),
);
check(
  'the palette reports its visible result count while open',
  /if \(isOpen\) onVisibleCountChange\?\.\(items\.length\);/.test(palette),
);
check(
  'running an item and Esc in the input close through onOpenChange(false)',
  (palette.match(/onOpenChange\(false\)/g) ?? []).length >= 2,
);
check(
  'backdrop click closes only at ≤640px (desktop click-outside is gone)',
  /window\.matchMedia\('\(max-width: 640px\)'\)\.matches\) \{\s*onOpenChange\(false\);/.test(palette),
);
check(
  'root element carries the track hook class and the testid',
  /data-testid="command-palette"\s*className="mg-palette /.test(palette),
);
check(
  'mobile modal classes are still on the root element (scrim kept for ≤640px)',
  /className="mg-palette fixed inset-0 z-\[100\] flex items-start justify-center bg-black\/60 backdrop-blur-sm pt-\[12vh\] px-4"/.test(palette),
);
check(
  'card and list carry their track hook classes',
  /className="mg-palette-card /.test(palette) && /className="mg-palette-list /.test(palette),
);

// ---- grid + track form (styles.css, desktop block) -------------------------
// Re-read at the SETTINGS-PAGE-TRACK landing (2026-12-15): the
// grid gained the settings column, so every areas row now
// carries four tokens; the palette row pin follows to the
// union form (composition rehearsal 2, 2026-12-11).
check(
  'root grid template gains the palette row',
  /"palette palette palette palette"/.test(styles)
    && /grid-template-rows: var\(--mg-track-top, 0px\) var\(--mg-track-palette, 0px\) minmax\(0, 1fr\)/.test(styles),
);
check(
  'shelf anchor spans the scene+sheet rows below the palette row',
  /\.mg-shelf-anchor \{\s*grid-area: shelf;\s*grid-row: 3 \/ span 2;/.test(styles),
);
check(
  '.mg-palette sits in the palette area with the scrim neutralised',
  /\.mg-palette \{\s*grid-area: palette;/.test(styles)
    && /\.mg-palette \{[^}]*background: transparent;/.test(styles)
    && /\.mg-palette[^{]*\{[^}]*backdrop-filter: none/.test(styles),
);
check(
  'card is height-filled as a column and the list flexes',
  /\.mg-palette-card \{ height: 100%; display: flex; flex-direction: column; \}/.test(styles)
    && /\.mg-palette-list \{ flex: 1 1 auto; min-height: 0; max-height: none; \}/.test(styles),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
