// Unit #484 (H-3, 2026-12-24) dedicated test: opening a section from
// the shelf Home field pins the sheet for work-surface sections.
// Brief: expanded-ruler/brief-484-h3-sheet-pin-20261224.md §5 (the
// six completion conditions, fixed before implementation).
//
// Pins, by condition:
//  1. a pinned section stays open after the pointer leaves for the
//     canvas and the ~1.2s fold grace passes: the Home-field handler
//     pins with setIsOpen(true) in the same handling, right after
//     the reveal fires, and the sheet's effective open state
//     (AppRootLayout) includes the App-owned pinned state on its
//     own, so the transient hover part no longer decides it;
//  2. the two non-pinned sections (Clean Output, History) add
//     nothing: the descriptor line is exactly 19 pin / those 2
//     non-pin, and the transient fold mechanism (1200ms grace in
//     AppRootLayout's openEdge) is untouched;
//  3. the §3 scenes: moving to a non-pinned section never unpins
//     (no setIsOpen(false) exists anywhere in ControlPanel),
//     re-selecting a pinned section re-pins (the pin call carries
//     no isOpen guard), and the existing unpin paths — the sheet's
//     own pin button, Esc (closeAllEdges), the close path — keep
//     their base text;
//  4. (measured at implementation time: no existing test pins the
//     old "commands never pin" wording of the ControlPanel note —
//     the note text and setIsOpen(true) were searched across
//     scripts/*.test.mjs and nothing pins them — so no re-pin was
//     needed; the H-2 handler-shape pins in
//     ui-home-h2-reveal.test.mjs are preserved verbatim instead.)
//  5. (suite-level: this dedicated test ALL PASS, the full run's
//     FAIL faces equal the base's, tsc/build rc=0, no new config
//     keys — the new code writes no config and no storage, pinned
//     below; validate-keys itself runs in the suite.)
//  6. (record-level: the overlap declaration and the §3-12
//     real-run deferral live in the unit's implementation record.)
//
// Run: node scripts/ui-home-h3-sheet-pin.test.mjs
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
const playTab = read('components/controlPanelPlayTab.tsx');
const panel = read('components/ControlPanel.tsx');
const root = read('components/AppRootLayout.tsx');
const uiState = read('lib/useAppUiState.ts');

// The determined line (brief §2): 19 sections pin, exactly Clean
// Output and History do not. In PLAY_SECTIONS order.
const EXPECTED = [
  ['stage', true],
  ['clean-output', false],
  ['xy-pad', true],
  ['source-editor', true],
  ['state-cache', true],
  ['wedge', true],
  ['pipeline-canvas', true],
  ['materials', true],
  ['midi-control', true],
  ['osc-control', true],
  ['live-bridge', true],
  ['performance', true],
  ['export', true],
  ['csg', true],
  ['history', false],
  ['breeding', true],
  ['partial-apply', true],
  ['prompt-draft', true],
  ['graph', true],
  ['similarity', true],
  ['expression-map', true],
];

// ---------- the descriptor line (conditions 1, 2) ----------
check('(1) PlaySectionDescriptor carries the required pinSheet field',
  playTab.includes('  pinSheet: boolean;'));
const pairs = [];
for (const m of playTab.matchAll(/\bid: '([^']+)',\s+category: '[^']+',\s+titleId: '[^']+',\s+shortName: '[^']+',\s+deferred: (?:true|false),\s+pinSheet: (true|false),/g)) {
  pairs.push([m[1], m[2] === 'true']);
}
check('(2) every descriptor entry carries pinSheet, in sheet order, with the determined line (19 pin / Clean Output + History not)',
  JSON.stringify(pairs) === JSON.stringify(EXPECTED),
  JSON.stringify(pairs));
check('(2) exactly 21 pinSheet literals exist (one per section, no side table)',
  (playTab.match(/\bpinSheet: (?:true|false),/g) ?? []).length === 21);

// ---------- the helper (conditions 1, 2) ----------
const helperStart = playTab.indexOf('export const playSectionPinsSheet');
const helper = helperStart >= 0 ? playTab.slice(helperStart) : '';
check('(1) PlayTab exports playSectionPinsSheet', helper.length > 0);
check('(1) the helper reads the mark off the shared descriptor list',
  helper.includes('PLAY_SECTIONS.find((entry) => entry.id === sectionId)')
  && helper.includes('return section ? section.pinSheet : false;'));
check('(2) an unknown section id pins nothing (matches the reveal builder’s build-nothing rule)',
  helper.includes('return section ? section.pinSheet : false;'));
check('(5) the helper writes no config and no storage',
  !helper.includes('updateConfig') && !helper.includes('localStorage'));
check('(1) the H-2 reveal builder keeps its exact shape (label assembly only)',
  playTab.includes("return { tab: 'play', label: t(section.titleId) };"));

// ---------- the ControlPanel call site (conditions 1, 2, 3) ----------
check('(1) ControlPanel imports the helper from controlPanelPlayTab',
  panel.includes("import { playSectionPinsSheet } from './controlPanelPlayTab';"));
check('(1) the H-2 import line is preserved verbatim',
  panel.includes("import { buildPlaySectionReveal } from './controlPanelPlayTab';"));
const handlerStart = panel.indexOf('const handleOpenHomeSection');
const handlerEnd = handlerStart >= 0 ? panel.indexOf('[dispatchReveal]', handlerStart) : -1;
const handler = handlerStart >= 0 && handlerEnd > handlerStart ? panel.slice(handlerStart, handlerEnd) : '';
check('(1) the handler still assembles the detail and fires dispatchReveal',
  handler.includes('const detail = buildPlaySectionReveal(sectionId);')
  && handler.includes('if (detail) dispatchReveal(detail);'));
check('(1) the handler pins in the same handling, right after the reveal fires',
  handler.includes('if (detail && playSectionPinsSheet(sectionId)) setIsOpen(true);')
  && handler.indexOf('if (detail) dispatchReveal(detail);') < handler.indexOf('setIsOpen(true);'));
check('(1) the pin call exists exactly once in ControlPanel',
  panel.split('if (detail && playSectionPinsSheet(sectionId)) setIsOpen(true);').length - 1 === 1);
check('(3) re-selecting a pinned section re-pins (the pin call has no isOpen guard)',
  !handler.includes('!isOpen'));
check('(3) moving to a non-pinned section never unpins (no setIsOpen(false) anywhere in ControlPanel)',
  !panel.includes('setIsOpen(false)'));
check('(2) dispatchReveal keeps its single-path shape (stash + the one event)',
  panel.includes('__mgPendingReveal = { ...detail, at: Date.now() }')
  && panel.includes("window.dispatchEvent(new CustomEvent('kalokagathia:reveal-setting', { detail }))"));
check('(2) openSheet keeps its base shape (the unit does not touch it)',
  panel.includes("const openSheet = React.useCallback((origin?: 'keyboard' | 'pointer') => props.shell.onOpenEdge('sheet', origin), [props.shell.onOpenEdge]);"));
check('(1) the ControlPanel note now records the Home-field exception and its reason',
  panel.includes('Unit #484 (H-3) exception')
  && panel.includes('Clean Output, History'));

// ---------- the unchanged unpin paths (condition 3) ----------
check('(3) the sheet’s own pin button keeps its toggle (unpin by hand is unchanged)',
  panel.includes('<EdgePinButton testid="sheet-pin" pinned={isOpen} onToggle={() => setIsOpen(!isOpen)} />'));
check('(3) the close path keeps its base shape',
  panel.includes("const closeSheet = React.useCallback(() => props.shell.onCloseEdge('sheet'), [props.shell.onCloseEdge]);"));
check('(3) Esc still routes to closeAllEdges (unchanged)',
  root.includes('if (!shouldCloseAllEdgesOnEscape(event, escapeCtxRef.current)) return;')
  && root.includes('closeAllEdgesRef.current();'));

// ---------- the sheet mechanics the pin rides on (conditions 1, 2) ----------
check('(1) the sheet’s effective open state includes the pinned state on its own (hover no longer decides a pinned sheet)',
  root.includes('const sheetOpen = controlPanelProps.isOpen || (desktopWidth && edgeHover.sheet);'));
check('(2) the transient fold grace stays 1200ms (non-pinned sections fold as before)',
  root.includes('sheetFoldGraceUntil.current = performance.now() + 1200'));
check('(1) the pin is the stored App-owned state (甲: it persists and is restored like the base pin)',
  uiState.includes('const [isPanelOpen, setIsPanelOpen] = useState(() => loadShellPins().sheet);')
  && uiState.includes('writeShellPins({ sheet: isPanelOpen });'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
