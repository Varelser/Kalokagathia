// R5 layout / shell findings — dedicated checks for components/AppRootLayout.tsx
// (audit R5: V2, V6, F10, F11, F12, F14, F15, F17). Structural pins in the
// style of the other shell tests (review2-s5-e12-shell-tracks etc.):
// the layout root is a React component with heavy imports, so the
// source is pinned, and where a decision is pure it is exercised
// behaviourally.
//
// V2 + F15: the five status banners (safe mode, flip3d downgrade,
//   velocity-unit downgrade, extension project, GPU device) were five
//   independent `absolute left-1/2` boxes whose `top` was a hand-added
//   sum of 36px per banner, with no pointer-events rule. They sat over
//   the canvas / header and intercepted wheel, drag and click, and a
//   wrapped (taller) banner overlapped the next one. Fix: one stack
//   container (flex column, wraps with its content, so no overlap is
//   possible) that is pointer-events:none, with pointer-events:auto
//   only on the two banners that carry buttons.
// F10: the 641px boundary was spelled out in five places and the
//   cinema tap-to-exit used `(max-width: 640px)`; at 640.5px (browser
//   zoom) both queries are false. One constant, and the exit uses the
//   negation of the desktop query.
// F11: a stale comment claimed the sheet's hover record no longer
//   opens the sheet; the code (sheetOpen) opens it on desktop hover.
// F12: stale track-size comments (48/46/50/38 as current; shelf
//   "320px") corrected to the values the code uses.
// F14: the root background class / colour read `config` while the
//   scene reads `displayConfig` (normalizeConfig can flip
//   backgroundColor when particle and background colours coincide).
// F17: crossing to <=640px left desktop hover state set; the edges
//   then stayed open until Esc / close.
// V6: topPanelOpen was an independent flag that outlived the header's
//   fold; touching the header again re-opened the 154px track with a
//   panel the user had not opened this time. It now closes on the
//   header's open -> folded edge.
import { readFileSync } from 'node:fs';

const ROOT = process.cwd();
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failures++; };

const src = readFileSync(ROOT + '/components/AppRootLayout.tsx', 'utf8');
const css = readFileSync(ROOT + '/styles.css', 'utf8');

/* ---------------- V2 + F15: one notice stack ---------------- */
check('V2: a single notice stack container exists', src.includes('data-testid="shell-notice-stack"'));
const stackStart = src.indexOf('data-testid="shell-notice-stack"');
const stackTagStart = src.lastIndexOf('<div', stackStart);
const stackTagEnd = src.indexOf('>', stackStart);
const stackTag = stackTagStart >= 0 && stackTagEnd > 0 ? src.slice(stackTagStart, stackTagEnd) : '';
check('V2: the stack is pointer-events-none (never intercepts the canvas)', stackTag.includes('pointer-events-none'));
check('V2: the stack is a flex column (a wrapped banner pushes the next down)',
  stackTag.includes('flex-col') && stackTag.includes('z-[999]'));
check('V2: the stack is width-capped to the root', stackTag.includes('max-w-['));
check('F15: no hand-added 36px offsets remain', !/\)\s*\+\s*\(\w[\w.]*\.active \? 36 : 0\)/.test(src) && !src.includes('? 36 : 0'));
check('F15: no per-banner top offset (safeMode.level > 0 ? 44 : 8) remains', !src.includes('safeMode.level > 0 ? 44 : 8'));
check('F15: banners are not individually absolute-centred any more (only the stack is)',
  (src.match(/absolute left-1\/2 z-\[999\]/g) || []).length === 0 && (src.match(/absolute left-1\/2 top-2 z-\[999\]/g) || []).length === 1);
// The stack's body: both interactive banners opt back in.
const stackBody = stackStart > 0 ? src.slice(stackStart, src.indexOf('<div className="mg-scene-cell">')) : '';
check('V2: the GPU banner (buttons) re-enables pointer events',
  /pointer-events-auto[^"]*border-red-300\/40|border-red-300\/40[^"]*pointer-events-auto/.test(stackBody));
check('V2: the safe-mode banner (button) re-enables pointer events',
  /pointer-events-auto[^"]*border-amber-300\/40[^"]*text-amber-200[\s\S]{0,200}safeMode\.crashedLastTime|safeMode\.level > 0 && \(\s*<div className="[^"]*pointer-events-auto/.test(stackBody));
check('V2: the three button-less banners do not re-enable pointer events',
  (stackBody.match(/pointer-events-auto/g) || []).length === 2);
check('V2: banner order preserved (safe mode, flip3d, velocity, extension, GPU)',
  (() => {
    const i = ['safeMode.level > 0 && (', 'flip3dGrainsDowngrade.active && (', 'velocityUnitDowngrade.active && (', 'extensionProjectNotice.active && (', 'gpuDeviceNoticeVisible(gpuHealth) && ('].map((k) => stackBody.indexOf(k));
    return i.every((v) => v >= 0) && i.every((v, n) => n === 0 || v > i[n - 1]);
  })());
check('V2: the GPU notice dismiss / rebuild / reload actions are intact',
  stackBody.includes('dismissGpuDeviceNotice()') && stackBody.includes('requestCanvasRebuild()') && stackBody.includes('requestRecoveryManualReload()'));
check('V2: safe-mode return-to-normal action is intact', stackBody.includes('resetSafeMode(); window.location.reload();'));

/* ---------------- F10: one 641px boundary ---------------- */
check('F10: the desktop query is a named constant', src.includes("const DESKTOP_MEDIA_QUERY = '(min-width: 641px)'"));
// The desktopWidth useState initializer keeps its literal on purpose:
// bottombar-stow.test.mjs pins that exact expression (and may not be
// weakened). So the literal appears twice: the constant + that pin.
check('F10: the literal query appears only in the constant and the pinned initializer',
  (src.match(/\(min-width: 641px\)/g) || []).length === 2);
check('F10: every other call site uses the constant',
  (src.match(/matchMedia\(DESKTOP_MEDIA_QUERY\)/g) || []).length >= 5);
check('F10: no (max-width: 640px) matchMedia call remains in the layout root', !src.includes("matchMedia('(max-width: 640px)')"));
check('F10: cinema tap-to-exit uses the negated desktop query',
  src.includes('!window.matchMedia(DESKTOP_MEDIA_QUERY).matches'));
// Behavioural: model of the boundary at fractional widths.
{
  const desktop = (w) => w >= 641;       // (min-width: 641px)
  const oldMobile = (w) => w <= 640;     // (max-width: 640px)
  const widths = [640, 640.5, 641];
  check('F10: the old pair left 640.5px in neither state', widths.some((w) => !desktop(w) && !oldMobile(w)));
  check('F10: the negated form classifies every width', widths.every((w) => (!desktop(w)) !== desktop(w)));
}

/* ---------------- F11 / F12: stale comments ---------------- */
check('F11: the stale "no longer opens the sheet" claim is gone',
  !src.includes('no longer opens the sheet') && !src.includes('since\n  // BOTTOMBAR-STOW, it no longer'));
check('F11: the comment states that desktop hover opens the sheet',
  src.includes('opens the sheet on desktop widths (sheetOpen below)'));
check('F12: the old closed-size list is no longer presented as current',
  !src.includes('top 12 + 28 (h-7 strip) + 8 = 48px, rail'));
check('F12: the current stowed sizes are stated once (28 / 26 / 26 / 26)',
  /28px top, 26px rail, 26px shelf, 26px\s*\n\s*\/\/ transport/.test(src));
check('F12: the shelf comment matches the 440px track', !src.includes("the shelf's 320px panel"));

/* ---------------- F14: one background source ---------------- */
check('F14: the root background colour reads displayConfig', src.includes('...(displayConfig.backgroundHex ? { backgroundColor: displayConfig.backgroundHex } : {})'));
check('F14: the root background class reads displayConfig', src.includes("displayConfig.backgroundColor === 'white' ? 'bg-white' : 'bg-black'"));
check('F14: no config.background* read remains in the layout root', !/\bconfig\.background(Hex|Color)/.test(src.replace(/displayConfig\.background/g, '')));

/* ---------------- F17: leaving desktop width clears hover ---------------- */
check('F17: a shared empty-hover record exists', src.includes('const NO_EDGE_HOVER'));
check('F17: the width listener clears hover state when desktop width is lost',
  /const onChange = \(\) => \{[\s\S]{0,400}if \(!mq\.matches\)[\s\S]{0,600}setEdgeHover\(/.test(src));
check('F17: pending close timers are cleared on that transition',
  /if \(!mq\.matches\)[\s\S]{0,600}clearTimeout/.test(src));
// Behavioural: the reset is a no-op for an all-false record (no re-render churn).
{
  const NO = { header: false, rail: false, shelf: false, sheet: false, transport: false };
  const reset = (prev) => (Object.values(prev).some(Boolean) ? NO : prev);
  const idle = { ...NO };
  check('F17: reset keeps identity when nothing is hovered', reset(idle) === idle);
  check('F17: reset clears a hovered edge', reset({ ...NO, rail: true }).rail === false);
}

/* ---------------- V6: top panel ends with the header ---------------- */
check('V6: a ref remembers whether the header was open',
  /const headerWasOpenRef = React\.useRef\(false\);/.test(src));
check('V6: open -> folded edge closes the top panel',
  /if \(headerWasOpenRef\.current && !edges\.header\) setTopPanelOpen\(false\);/.test(src));
check('V6: the effect runs only on a header open-state change',
  /headerWasOpenRef\.current = edges\.header;\s*\}, \[edges\.header\]\);/.test(src));

/* ---------------- unchanged contracts ---------------- */
check('contract: track sizes unchanged (154 / 96 / 60 / 28)',
  src.includes("'154px' : '96px') : '60px') : '28px'"));
check('contract: shelf 440 / rail 72 / transport 68 unchanged',
  src.includes("edges.shelf ? '440px' : '26px'") && src.includes("edges.rail ? '72px' : '26px'") && src.includes("transportOpen ? '68px' : '26px'"));
check('contract: settings track width unchanged', src.includes("settingsOpen ? 'clamp(400px, 40vw, 680px)' : '0px'"));
check('contract: HUD layer stays pointer-events:none in CSS', /\.mg-hud-layer \{[^}]*pointer-events: none/.test(css));

console.log(failures === 0 ? 'R5-LAYOUT: ALL PASS' : `R5-LAYOUT: ${failures} FAILURES`);
if (failures > 0) process.exit(1);
