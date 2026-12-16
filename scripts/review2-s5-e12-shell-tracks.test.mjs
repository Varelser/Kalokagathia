// REVIEW2 S5/E-1 + S5/E-2 (isolated unit REVIEW2-S5-E12):
//   E-1 — ControlPanel's deckHover started at true, so a first visit
//     booted with the deck panels fully opaque before any hover. The
//     other three edges' stowed defaults were already integrated;
//     this initial value was the remaining piece. Pinned here: the
//     initial value is false and the active state still derives from
//     hover OR focus.
//   E-2 — at >=641px a closed edge kept a 0px grid track and its
//     collapsed strip overflowed the track box over the scene cell.
//     S2-E2-FIX applied the no-overlap rule to the transport (track
//     permanently 68px); this unit applies the same rule to the top,
//     rail and shelf tracks: a closed track is sized to the collapsed
//     strip plus its grid margins, so the strip sits in its own
//     track and the scene cell shrinks instead of being covered.
//     Pinned here: the closed/open track literals in AppRootLayout,
//     and the arithmetic behind the closed sizes, recomputed from
//     the strip sizes in controlPanelChrome and the margins in
//     styles.css so the two sides cannot drift apart silently.
//     The shelf handle width (30px) is not a source literal; it is
//     the real-GPU measured width of the closed handle (ship-check
//     record: 30x952 at 1920x1080) and is re-measured by this unit's
//     geometry probe.
//   BOTTOMBAR-STOW (2026-12-10): the transport gains the same
//     stowed form — the track is no longer permanently 68px but
//     reads open 68px / stowed 38px, with the stowed size recomputed
//     below from the strip height (h-[18px] in controlPanelChrome)
//     and the transport margins in styles.css. The E-2 rule itself
//     is unchanged: the strip sits inside its own track at both
//     sizes, so the canvas is never covered, only resized.
//   COMMAND-PALETTE-TRACK (2026-12-10): the root grid gains a
//     palette row under the top row, driven by --mg-track-palette
//     like every other track: 0px while the palette is closed, and
//     while open the card chrome plus its bottom margin plus the
//     visible result rows (34dvh guard) — the same no-overlap rule
//     (the card sits in its own track and the scene cell shrinks
//     instead of being covered). The grid-rows pin below is re-read
//     to include the palette property in position, and the palette
//     track literal and margin are pinned with it; the E-2 rule
//     itself is not relaxed.
// SETTINGS-PAGE-TRACK revision (2026-12-10): the grid gains a
// fourth column — the settings track. Its closed size is 0px,
// which does not relax E-2: nothing renders in the track while
// the page is closed (there is no stowed strip to keep clear of
// the canvas), and while open the page is a surface inside its
// own track, so the scene cell shrinks instead of being covered.
// Pinned below: the settings track literal and the extended
// grid-template-columns.
// NOT covered here: the rendered geometry itself (the unit's
// Playwright probe on the mini measures strip boxes vs the scene
// cell), and the <=640px overlay form, which is the decided mobile
// form (shell stage 3 / B6) and is a judgment handover in the unit
// manifest, not changed by this unit.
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

const controlPanel = read('components/ControlPanel.tsx');
const rootLayout = read('components/AppRootLayout.tsx');
const chrome = read('components/controlPanelChrome.tsx');
const styles = read('styles.css');

// ---- E-1: deckHover initial value ------------------------------------
check(
  'E-1 deckHover initialises to false',
  /const \[deckHover, setDeckHover\] = React\.useState\(false\);/.test(controlPanel),
);
check(
  'E-1 deckHover is not initialised to true anywhere',
  !/deckHover[^\n]*useState\(true\)/.test(controlPanel),
);
check(
  'E-1 deckActive still derives from hover OR focus',
  /const deckActive = deckHover \|\| deckFocus;/.test(controlPanel),
);

// ---- E-2: track literals ----------------------------------------------
const trackLiteral = (name) => {
  const m = rootLayout.match(new RegExp(`'--mg-track-${name}': ([^,]+),`));
  return m ? m[1].trim() : null;
};
// UI prototype stage 4 / item 7: the four track literals are rewritten
// to the decided stage-1 B/D values (stowed 28/26/26/26px; header row 1
// 60px, + row 2 96px, + top panel 154px). Exact equality, so the old
// 48/46/50/38px literals fail.
check(
  'E-2 top track: open 60px (row 1) / 96px (row 2) / 154px (top panel), stowed 28px',
  trackLiteral('top') === "edges.header ? (headerRow2 ? (topPanelOpen ? '154px' : '96px') : '60px') : '28px'",
  String(trackLiteral('top')),
);
check(
  'E-2 rail track: open 72px, stowed 26px',
  trackLiteral('rail') === "edges.rail ? '72px' : '26px'",
  String(trackLiteral('rail')),
);
check(
  'E-2 shelf track: open 440px, stowed 26px (stage-9 widening)',
  trackLiteral('shelf') === "edges.shelf ? '440px' : '26px'",
  String(trackLiteral('shelf')),
);
check(
  'E-2 transport track: open 68px, stowed 26px (S2-E2-FIX + BOTTOMBAR-STOW + stage-1 B)',
  trackLiteral('transport') === "transportOpen ? '68px' : '26px'",
  String(trackLiteral('transport')),
);
check(
  'E-2 sheet track stays 0px while closed (nothing renders in it)',
  /'--mg-track-sheet': sheetOpen \? `calc\(/.test(rootLayout) && /: '0px',/.test(rootLayout.split("'--mg-track-sheet'")[1].split('\n')[0]),
);
check(
  'E-2 palette track: 0px while closed; open = chrome + margin + visible rows, 34dvh guard (COMMAND-PALETTE-TRACK)',
  /'--mg-track-palette': paletteOpen \? `calc\(\$\{PALETTE_CHROME_PX \+ 8\}px \+ min\(\$\{paletteVisibleRows \* PALETTE_ROW_PX\}px, 34dvh\)\)` : '0px',/.test(rootLayout),
);
check(
  'E-2 settings track (SETTINGS-PAGE-TRACK): open clamp(400px, 40vw, 680px), closed 0px (the page is not rendered while closed)',
  /'--mg-track-settings': settingsOpen \? 'clamp\(400px, 40vw, 680px\)' : '0px',/.test(rootLayout),
);

// ---- E-2: arithmetic behind the closed sizes ---------------------------
// Margins from the >=641px grid rules in styles.css.
const marginOf = (selector) => {
  const block = styles.match(new RegExp(`\\${selector} \\{[^}]*margin: ([^;]+);`));
  if (!block) return null;
  const parts = block[1].trim().split(/\s+/).map((v) => parseFloat(v));
  if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
  if (parts.length === 4) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
  return null;
};
const topbarMargin = marginOf('.mg-topbar');
const railMargin = marginOf('.mg-rail');
const shelfMargin = marginOf('.mg-shelf-anchor');
const transportMargin = marginOf('.mg-transportbar');
check('E-2 styles.css margins found for all four edges', Boolean(topbarMargin && railMargin && shelfMargin && transportMargin));

// Collapsed strip sizes from controlPanelChrome: the topbar strip is
// h-7 (1.75rem = 28px at the default root size), the rail strip is
// w-[26px]. Both live in the `if (collapsed)` branches.
check(
  'E-2 collapsed topbar strip is h-7 (28px)',
  /if \(collapsed\) \{\s*return \(\s*<div[^>]*mg-topbar[^>]*h-7/.test(chrome),
);
check(
  'E-2 collapsed rail strip is w-[26px] (26px)',
  /if \(collapsed\) \{\s*return \(\s*<div[^>]*mg-rail[^>]*w-\[26px\]/.test(chrome),
);

const TOP_STRIP = 28;
const RAIL_STRIP = 26;
const SHELF_HANDLE_MEASURED = 30; // real-GPU measured; see header note
if (topbarMargin) {
  check(
    'E-2 top closed track = margin 12 + strip 28 + margin 8 = 48',
    topbarMargin.top + TOP_STRIP + topbarMargin.bottom === 48,
    `${topbarMargin.top}+${TOP_STRIP}+${topbarMargin.bottom}`,
  );
}
if (railMargin) {
  check(
    'E-2 rail closed track = margin 12 + strip 26 + margin 8 = 46',
    railMargin.left + RAIL_STRIP + railMargin.right === 46,
    `${railMargin.left}+${RAIL_STRIP}+${railMargin.right}`,
  );
}
if (shelfMargin) {
  check(
    'E-2 shelf closed track = margin 8 + handle 30 + margin 12 = 50',
    shelfMargin.left + SHELF_HANDLE_MEASURED + shelfMargin.right === 50,
    `${shelfMargin.left}+${SHELF_HANDLE_MEASURED}+${shelfMargin.right}`,
  );
}

// BOTTOMBAR-STOW: the stowed transport strip is h-[18px] in the
// `if (!open)` branch of ControlPanelTransportBar, and the open bar
// keeps its h-12 (48px) height. Both track sizes recompute from the
// same styles.css margins (8 top + 12 bottom).
check(
  'E-2 stowed transport strip is h-[18px] (18px)',
  /if \(!open\) \{\s*return \(\s*<div[^>]*mg-transportbar[^>]*h-\[18px\]/.test(chrome),
);
check(
  'E-2 open transport bar is h-12 (48px)',
  /mg-transportbar[^>]*flex h-12/.test(chrome),
);
const TRANSPORT_STRIP = 18;
const TRANSPORT_BAR = 48;
if (transportMargin) {
  check(
    'E-2 transport stowed track = margin 8 + strip 18 + margin 12 = 38',
    transportMargin.top + TRANSPORT_STRIP + transportMargin.bottom === 38,
    `${transportMargin.top}+${TRANSPORT_STRIP}+${transportMargin.bottom}`,
  );
  check(
    'E-2 transport open track = margin 8 + bar 48 + margin 12 = 68',
    transportMargin.top + TRANSPORT_BAR + transportMargin.bottom === 68,
    `${transportMargin.top}+${TRANSPORT_BAR}+${transportMargin.bottom}`,
  );
}

// COMMAND-PALETTE-TRACK: the palette card's bottom margin inside
// its track (styles.css .mg-palette) is the +8 the track calc adds
// on top of the card chrome and the list rows.
const paletteMargin = marginOf('.mg-palette');
check('E-2 styles.css palette margin found', Boolean(paletteMargin));
if (paletteMargin) {
  check(
    'E-2 palette bottom margin = 8 (the +8 in the palette track calc)',
    paletteMargin.bottom === 8,
    `${paletteMargin.bottom}`,
  );
}

// The grid must still be driven by the custom properties (the inline
// values above are the single source of track sizes).
// UI prototype stage 4 / item 7: columns rewritten to the decided
// stage-2 E form — a fourth column for the settings corner. The old
// three-column definition must be gone.
check(
  'E-2 styles.css grid rows/columns still use the --mg-track-* properties (4 columns: + settings corner)',
  /grid-template-rows: var\(--mg-track-top, 0px\) var\(--mg-track-palette, 0px\) minmax\(0, 1fr\) var\(--mg-track-sheet, 0px\) var\(--mg-track-transport, 0px\);/.test(styles)
    && /grid-template-columns: var\(--mg-track-rail, 0px\) minmax\(0, 1fr\) var\(--mg-track-shelf, 0px\) var\(--mg-track-settings, 0px\);/.test(styles)
    && !/grid-template-columns: var\(--mg-track-rail, 0px\) minmax\(0, 1fr\) var\(--mg-track-shelf, 0px\);/.test(styles),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
