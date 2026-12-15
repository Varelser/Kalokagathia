// RAIL-DROPDOWN-TEXTONLY dedicated checks.
//
// Rail tabs and every dropdown inside the deck used to read as filled
// boxes (rail tab selected = white fill with black text; selects =
// #171717 fill, radius 8px, from the shared rule in styles.css). This
// unit aligns them with the product's text-only selector convention
// (top bar TextSeg): selected = semibold + full white + underline
// (white 70%, offset 4px); dropdowns = value text over a 1px underline
// (white 55%) with a small chevron drawn as a background SVG, the
// brightness stepping 55% -> 85% (hover) -> 100% (focus) on the
// underline and text instead of a background change. The shelf footer's
// four cells lose their boxes too, so the footer reads as labels and
// values directly on the ground. Out of scope and pinned as unchanged:
// the rail utility toggles' ON fill and the pin button's fill (they are
// "function is ON" lamps, not "where you are" markers), the local
// selectClass constants, and the input/textarea shared rule.
//
// This test pins that form in the source:
//   (1) styles.css: the select is split out of the #171717 / #262626
//       shared rule (inputs and textareas keep it verbatim), and the
//       new select-only rules carry the underline + chevron + the
//       hover/focus brightness steps,
//   (2) the rail tab's selected fill is gone, the label underline and
//       aria-pressed are present, the unselected hover is text-only,
//   (3) the secondary footer (the region this unit owns) has no
//       `rounded-lg bg-[#171717]` cell left and the two capture selects
//       lost their own small box, testids survive. The box-cell count
//       is scoped to the `.mg-footer-secondary` blocks: the PBR export
//       progress card (deck-pbr-progress) earlier in the footer is a
//       status display landed by another unit, not a selector, and
//       stays boxed on purpose (commander decision 2026-12-11), so it
//       is outside this check's scope,
//   (4) out-of-scope fills (utility toggles, pin button) are intact.
//       UI prototype stage 4 / item 7: (4) and the Transparent BG
//       switch are rewritten to the decided text-only forms (see the
//       checks at the end); the rail tab block is the stage-2 form
//       restored by stage 4 / item 3 and its checks are unchanged.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CSS = readFileSync(join(ROOT, 'styles.css'), 'utf8');
const CHROME = readFileSync(join(ROOT, 'components/controlPanelChrome.tsx'), 'utf8');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const count = (haystack, needle) => haystack.split(needle).length - 1;

// Split the stylesheet into (selectorText, body) rules, comments removed.
function cssRules(css) {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(noComments)) !== null) {
    rules.push({ selector: m[1].trim(), body: m[2] });
  }
  return rules;
}
const rules = cssRules(CSS);
const selectRules = rules.filter((r) => /(^|,)\s*\.mg-deck select\b/.test(r.selector) || r.selector === '.mg-deck select');

// (1a) No rule that styles .mg-deck select may carry the old box fill.
check(
  'css: no select rule keeps the #171717 fill',
  selectRules.every((r) => !r.body.includes('#171717')),
);
check(
  'css: no select rule keeps the #262626 hover/focus fill',
  selectRules.every((r) => !r.body.includes('#262626')),
);
// (1b) The input/textarea shared rule survives, without select in it.
const fillRule = rules.find((r) => r.body.includes('background-color: #171717'));
check('css: input/textarea #171717 rule still exists', Boolean(fillRule));
check(
  'css: the #171717 rule no longer lists select',
  Boolean(fillRule) && !/(^|,)\s*\.mg-deck select\b/.test(fillRule.selector) && fillRule.selector.includes('textarea'),
);
const brightRule = rules.find((r) => r.body.includes('background-color: #262626'));
check('css: input/textarea #262626 hover/focus rule still exists', Boolean(brightRule));
check(
  'css: the #262626 rule no longer lists select',
  Boolean(brightRule) && !/select/.test(brightRule.selector) && brightRule.selector.includes('textarea:hover'),
);
// (1c) The new select-only base rule carries the text-only form.
const selectBase = rules.find((r) => r.selector === '.mg-deck select');
check('css: a select-only base rule exists', Boolean(selectBase));
if (selectBase) {
  check('css: select hides the native arrow', selectBase.body.includes('appearance: none'));
  check('css: select background is transparent', selectBase.body.includes('background-color: transparent'));
  check('css: select has no rounding', selectBase.body.includes('border-radius: 0'));
  check(
    'css: select underline is 1px white 55%',
    selectBase.body.includes('border-width: 0 0 1px') && selectBase.body.includes('border-bottom-color: rgba(255, 255, 255, 0.55)'),
  );
  check(
    'css: select chevron is a background SVG',
    selectBase.body.includes('background-image: url("data:image/svg+xml,'),
  );
}
// (1d) Hover / focus brightness steps.
const selectHover = rules.find((r) => r.selector === '.mg-deck select:hover');
check(
  'css: select hover = full-white text + underline white 85%',
  Boolean(selectHover) && selectHover.body.includes('color: #ffffff') && selectHover.body.includes('rgba(255, 255, 255, 0.85)'),
);
const selectFocus = rules.find((r) => r.selector === '.mg-deck select:focus');
check(
  'css: select focus = full-white text + underline full white',
  Boolean(selectFocus) && selectFocus.body.includes('color: #ffffff') && selectFocus.body.includes('border-bottom-color: #ffffff'),
);

// (2) Rail tabs.
const tabStart = CHROME.indexOf('getTabsForTier(tier).map');
const tabBlock = tabStart >= 0 ? CHROME.slice(tabStart, tabStart + 1400) : '';
check('chrome: rail tab block found', tabBlock.length > 0);
check(
  'rail tab: selected white fill is gone',
  !CHROME.includes("bg-[#f5f5f5] font-semibold text-black"),
);
check('rail tab: selected is semibold full white', tabBlock.includes("'font-semibold text-white'"));
check(
  'rail tab: unselected hover brightens text only (no faint bg)',
  tabBlock.includes('hover:text-white') && !tabBlock.includes('hover:bg-white/[0.08]'),
);
check(
  'rail tab: selected label carries the underline set',
  tabBlock.includes('underline decoration-white/70 underline-offset-4'),
);
check('rail tab: aria-pressed exposes the selection', tabBlock.includes('aria-pressed={activeTab === tab.id}'));
check('rail tab: data-testid survives', tabBlock.includes('data-testid={`rail-tab-'));

// (3) Footer. The box-cell count is scoped to the secondary footer
// blocks (this unit's region: rail/dropdown territory). The
// deck-pbr-progress status card sits earlier in ControlPanelFooter,
// outside the first `.mg-footer-secondary` block, and is not counted
// here (commander decision 2026-12-11: the card stays boxed and this
// unit does not touch another unit's landed element).
const secondaryStart = CHROME.indexOf('mg-footer-secondary');
const secondaryFooter = secondaryStart >= 0 ? CHROME.slice(secondaryStart) : '';
check('footer: secondary footer region found', secondaryFooter.length > 0);
check(
  'footer: no box cell remains in the secondary footer (rounded-lg bg-[#171717] x0)',
  count(secondaryFooter, 'rounded-lg bg-[#171717]') === 0,
  `found ${count(secondaryFooter, 'rounded-lg bg-[#171717]')}`,
);
check(
  'footer: capture selects lost their own small box',
  !CHROME.includes('rounded bg-white/10 px-1.5 py-1 font-mono'),
);
check('footer: format select testid survives', CHROME.includes('data-testid="deck-capture-format"'));
check('footer: aspect select testid survives', CHROME.includes('data-testid="deck-capture-aspect"'));
// UI prototype stage 4 / item 7: rewritten to the decided stage-3 H form —
// Transparent BG is a text-only Off / On choice writing exportTransparent;
// the rounded switch must be gone.
check(
  'footer: transparent-bg is a text-only Off/On choice (switch removed)',
  CHROME.includes('data-testid={`deck-transparent-${value ? \'on\' : \'off\'}`}')
    && CHROME.includes("aria-pressed={config.exportTransparent === value}")
    && CHROME.includes("onClick={() => updateConfig('exportTransparent', value)}")
    && CHROME.includes('className={choiceClass(config.exportTransparent === value)}')
    && !CHROME.includes('relative h-5 w-9 rounded-full'),
);

// (4) UI prototype stage 4 / item 7: the two former "out of scope" fills
// are rewritten to the decided forms. Rail utility toggles (Wake Lock /
// PiP / Fullscreen): ON = full white text + underline bar, no filled box
// (stage-3 G, kept as the correct form). Pin button: box-less EdgePinButton
// (stage-1 K), pinned = semibold full white (stage-3 J). The old filled
// forms must be gone.
check(
  'rail utility toggle ON is text-only (white + underline, no white fill)',
  CHROME.includes("active ? 'border-white/70 text-white' : 'border-transparent text-white/45 hover:text-white/85'")
    && !CHROME.includes("active ? 'bg-[#f5f5f5] text-black'"),
);
check(
  'pin button is box-less; pinned = semibold full white',
  CHROME.includes("pinned ? 'font-semibold text-white hover:text-white/85' : 'text-white/40 hover:text-white/85'")
    && !CHROME.includes("${pinned ? 'bg-white/15 text-white' : ''}"),
);

if (failures > 0) {
  console.log(`rail-dropdown-textonly: ${failures} FAILURES`);
  process.exit(1);
}
console.log('rail-dropdown-textonly: ALL PASS');
