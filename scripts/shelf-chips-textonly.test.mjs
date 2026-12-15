// SHELF-CHIPS-TEXTONLY dedicated checks.
//
// The three shelf chip groups (category chips, tag chips, pinned-preset
// chips) used to be round pill buttons with borders and filled selected
// states. This unit aligns them with the product's existing text-only
// selector convention (top bar TextSeg / shelf tab row): selected =
// semibold + full white + underline (white 70%, offset 4px), unselected
// = white 45% brightening to 85% on hover, no border / fill / rounding,
// hit area kept by padding. UI prototype stage 6: the pinned chips use
// the same selected form as the other two groups (white text + white
// underline, fixed in stage 4); the earlier amber selected colour
// (text-amber-100 / decoration-amber-200/70 / hover:text-amber-100) is
// retired. UI prototype stage 7: the pinned chips' unselected state is
// aligned to the other two groups as well (white 45% / 85% on hover,
// was 70% / 100%). This test pins that form in the source:
//   (1) none of the four chip className spots keeps pill styling
//       (rounded-full / border) or gains a box (bg- / ring / outline),
//   (2) each group carries the convention's selected-state set, and the
//       pinned chips' selected branch is exactly the category / tag one,
//       with no amber token left anywhere in a pinned chip,
//   (3) the two duplicated pinned-chip className spots stay identical,
//   (4) the category chips' data-testid survives,
//   (5) category and tag chips expose aria-pressed.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'components/controlPanelPlayTabShelf.tsx'), 'utf8');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// Extract every className={`...`} template literal in the file.
function allClassTemplates() {
  const out = [];
  let from = 0;
  for (;;) {
    const start = SRC.indexOf('className={`', from);
    if (start < 0) break;
    const end = SRC.indexOf('`}', start);
    if (end < 0) break;
    out.push(SRC.slice(start, end + 2));
    from = end + 2;
  }
  return out;
}
const normalize = (s) => s.replace(/\s+/g, ' ').trim();

const templates = allClassTemplates();
const categoryTemplates = templates.filter((t) => t.includes('isJumped'));
const tagTemplates = templates.filter((t) => t.includes('tagFilter === tag'));
const pinnedTemplates = templates.filter((t) => t.includes('preset.id === activePresetId'));

check('category chip className found exactly once', categoryTemplates.length === 1, `found ${categoryTemplates.length}`);
check('tag chip className found exactly once', tagTemplates.length === 1, `found ${tagTemplates.length}`);
check('pinned chip className found exactly twice', pinnedTemplates.length === 2, `found ${pinnedTemplates.length}`);

const WHITE_SET = ['font-semibold', 'text-white', 'underline', 'decoration-white/70', 'underline-offset-4'];
const WHITE_IDLE = ['text-white/45', 'hover:text-white/85'];

function checkGroup(label, tpl, selectedTokens, idleTokens) {
  check(`${label}: no pill rounding remains`, !tpl.includes('rounded-full'));
  check(`${label}: no border remains`, !tpl.includes('border'));
  check(`${label}: no box (bg- / ring / outline) added`, !/(^|[\s'`:])(bg-|ring|outline)/.test(tpl));
  for (const token of selectedTokens) {
    check(`${label}: selected set carries ${token}`, tpl.includes(token));
  }
  for (const token of idleTokens) {
    check(`${label}: idle/hover carries ${token}`, tpl.includes(token));
  }
}

if (categoryTemplates.length === 1) {
  checkGroup('category', categoryTemplates[0], WHITE_SET, WHITE_IDLE);
}
if (tagTemplates.length === 1) {
  checkGroup('tag', tagTemplates[0], WHITE_SET, WHITE_IDLE);
}
pinnedTemplates.forEach((tpl, i) => {
  checkGroup(`pinned[${i}]`, tpl, WHITE_SET, WHITE_IDLE);
});

// (2a) UI prototype stage 7: the unselected branch (the `: '...'` literal)
// of every chip spot is exactly the category / tag idle set (white 45%,
// 85% on hover), token for token; the pinned chips' former 70% / 100%
// idle form is gone.
const idleBranch = (tpl) => {
  const m = tpl.match(/:\s*'([^']*)'/);
  return m ? m[1].trim().split(/\s+/).sort().join(' ') : null;
};
const IDLE_SET = [...WHITE_IDLE].sort().join(' ');
[...categoryTemplates.map((t) => ['category', t]), ...tagTemplates.map((t) => ['tag', t]), ...pinnedTemplates.map((t, i) => [`pinned[${i}]`, t])]
  .forEach(([label, tpl]) => {
    const got = idleBranch(tpl);
    check(`${label}: unselected branch is exactly the white 45% / hover 85% set`, got === IDLE_SET, `got "${got}"`);
  });
pinnedTemplates.forEach((tpl, i) => {
  check(`pinned[${i}]: former idle text-white/70 is gone`, !/(^|[\s'`])text-white\/70(?=[\s'`]|$)/.test(tpl));
  check(`pinned[${i}]: former hover:text-white (100%) is gone`, !/(^|[\s'`])hover:text-white(?=[\s'`]|$)/.test(tpl));
});

// (2b) The selected branch (the `? '...'` literal) of every chip spot is
// the one stage-4 form, token for token; and the retired amber form is
// not back in any pinned chip (selected, idle or hover).
const selectedBranch = (tpl) => {
  const m = tpl.match(/\?\s*'([^']*)'/);
  return m ? m[1].trim().split(/\s+/).sort().join(' ') : null;
};
const STAGE4_SELECTED = [...WHITE_SET].sort().join(' ');
[...categoryTemplates.map((t) => ['category', t]), ...tagTemplates.map((t) => ['tag', t]), ...pinnedTemplates.map((t, i) => [`pinned[${i}]`, t])]
  .forEach(([label, tpl]) => {
    const got = selectedBranch(tpl);
    check(`${label}: selected branch is exactly the white + underline set`, got === STAGE4_SELECTED, `got "${got}"`);
  });
pinnedTemplates.forEach((tpl, i) => {
  check(`pinned[${i}]: no amber token remains (text-/decoration-/hover:)`, !/amber/.test(tpl));
  check(`pinned[${i}]: retired text-amber-100 is gone`, !tpl.includes('text-amber-100'));
  check(`pinned[${i}]: retired decoration-amber-200/70 is gone`, !tpl.includes('decoration-amber-200/70'));
});

// (3) The two pinned spots are duplicated styling: they must stay identical.
if (pinnedTemplates.length === 2) {
  check(
    'pinned: both spots carry identical class strings',
    normalize(pinnedTemplates[0]) === normalize(pinnedTemplates[1]),
  );
}

// (4) Category test hooks survive.
check('category data-testid shelf-chip-* survives', SRC.includes('data-testid={`shelf-chip-'));

// (5) Toggle state exposed to assistive tech on the two toggle groups.
check('category chip exposes aria-pressed', SRC.includes('aria-pressed={isJumped}'));
check('tag chip exposes aria-pressed', SRC.includes('aria-pressed={tagFilter === tag}'));

if (failures > 0) {
  console.log(`shelf-chips-textonly: ${failures} FAILURES`);
  process.exit(1);
}
console.log('shelf-chips-textonly: ALL PASS');
