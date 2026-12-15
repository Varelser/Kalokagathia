// S3-2-FIX (2026-12-08, isolated unit) — pins for the S3-2 stage-2
// entry fix: at ≤640px the stowed top bar itself becomes the
// top-expand button's tap surface (杉の判断: the bar stays 28px
// thin; the 44px line is not applied to the entry height).
// Stage-1 measurement (S3_2_STAGE1_MEASUREMENT §3) found the
// button's 22×44px layout box is clipped by the h-7 overflow-hidden
// bar to an effective ~22×28px. The fix is CSS-only in styles.css:
// the collapsed bar (h-7 form) becomes the positioning context and
// the button's ::after covers the bar's padding box. The CSS form
// is pinned here by source assertions; its real-screen effect is
// proven by the unit's ANGLE-Metal probe (see the manifest).
// Run: node scripts/s3-2-entry-fix.test.mjs   (from the project root)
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

const css = read('styles.css');

/* ---- the two new rules exist -------------------------------------- */
check(
  'S3-2 collapsed bar becomes the positioning context',
  css.includes('.mg-deck .mg-topbar[class*="h-7"] { position: relative; }'),
);
const afterRule = css.match(/\.mg-deck \.mg-topbar \[data-testid="top-expand"\]::after \{([^}]*)\}/);
check('S3-2 top-expand ::after rule exists', !!afterRule);
check(
  'S3-2 ::after covers the bar padding box',
  !!afterRule && afterRule[1].includes('position: absolute;') && afterRule[1].includes('inset: 0;') && afterRule[1].includes('content: "";'),
  afterRule ? afterRule[1] : 'rule missing',
);

/* ---- both rules live inside the max-width:640px mobile block ------ */
{
  const mediaStart = css.indexOf('Mobile / touch optimisation');
  check('S3-2 mobile block found', mediaStart >= 0);
  const openBrace = css.indexOf('{', css.indexOf('@media (max-width: 640px)', mediaStart));
  let depth = 0;
  let mediaEnd = -1;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) { mediaEnd = i; break; }
    }
  }
  check('S3-2 mobile block end found', mediaEnd > openBrace);
  const relIdx = css.indexOf('.mg-deck .mg-topbar[class*="h-7"]');
  const afterIdx = css.indexOf('[data-testid="top-expand"]::after');
  check('S3-2 relative rule is inside the ≤640 block (≥641 untouched)', relIdx > openBrace && relIdx < mediaEnd, `relIdx=${relIdx} block=${openBrace}..${mediaEnd}`);
  check('S3-2 ::after rule is inside the ≤640 block (≥641 untouched)', afterIdx > openBrace && afterIdx < mediaEnd, `afterIdx=${afterIdx}`);
}

/* ---- the bar itself is unchanged: no height is set in section 1c -- */
{
  const start = css.indexOf('1c. S3-2 stage 2');
  const rulesStart = start >= 0 ? css.indexOf('*/', start) + 2 : -1;
  const end = rulesStart > 0 ? css.indexOf('/* Compact footer', rulesStart) : -1;
  check('S3-2 section 1c found', start >= 0 && end > rulesStart);
  const section = end > rulesStart ? css.slice(rulesStart, end) : '';
  check('S3-2 section sets no height/min-height on the bar (28px stays)', !/height\s*:/.test(section), 'a height declaration leaked into section 1c');
}

/* ---- the component side is untouched ------------------------------- */
const chrome = read('components/controlPanelChrome.tsx');
check(
  'S3-2 collapsed bar keeps its h-7 form',
  chrome.includes('flex h-7 shrink-0 items-center gap-2 px-3'),
);
// UI prototype stage 4 / item 7: rewritten to the decided stage-1 K form —
// the stowed strip's top-expand opens the header (onOpen) and no longer
// toggles the collapsed/pin state.
check(
  'S3-2 top-expand button keeps its own testid and opens the header (onOpen)',
  /data-testid="top-expand"\s*onClick=\{onOpen\}/.test(chrome) && !chrome.includes('onClick={onToggleCollapsed}'),
);

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
