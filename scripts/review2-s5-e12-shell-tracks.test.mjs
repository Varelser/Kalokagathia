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
check(
  'E-2 top track: open 118px/60px, closed 48px',
  trackLiteral('top') === "edges.header ? (topPanelOpen ? '118px' : '60px') : '48px'",
  String(trackLiteral('top')),
);
check(
  'E-2 rail track: open 72px, closed 46px',
  trackLiteral('rail') === "edges.rail ? '72px' : '46px'",
  String(trackLiteral('rail')),
);
check(
  'E-2 shelf track: open 340px, closed 50px',
  trackLiteral('shelf') === "edges.shelf ? '340px' : '50px'",
  String(trackLiteral('shelf')),
);
check(
  'E-2 transport track stays permanently 68px (S2-E2-FIX)',
  trackLiteral('transport') === "'68px'",
  String(trackLiteral('transport')),
);
check(
  'E-2 sheet track stays 0px while closed (nothing renders in it)',
  /'--mg-track-sheet': sheetOpen \? `calc\(/.test(rootLayout) && /: '0px',/.test(rootLayout.split("'--mg-track-sheet'")[1].split('\n')[0]),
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
check('E-2 styles.css margins found for all three edges', Boolean(topbarMargin && railMargin && shelfMargin));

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

// The grid must still be driven by the custom properties (the inline
// values above are the single source of track sizes).
check(
  'E-2 styles.css grid rows/columns still use the --mg-track-* properties',
  /grid-template-rows: var\(--mg-track-top, 0px\) minmax\(0, 1fr\) var\(--mg-track-sheet, 0px\) var\(--mg-track-transport, 0px\);/.test(styles)
    && /grid-template-columns: var\(--mg-track-rail, 0px\) minmax\(0, 1fr\) var\(--mg-track-shelf, 0px\);/.test(styles),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
