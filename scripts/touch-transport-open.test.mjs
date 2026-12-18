// TOUCH-TRANSPORT-OPEN (cause-fix, findings 1+2): the stowed transport
// strip must be openable by touch at >=641px and its tap face must be
// >= 44px. Literal pins over the source (rendered geometry is not
// measured here).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (r) => readFileSync(join(ROOT, r), 'utf8');
let failures = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); if (!c) failures += 1; };
const chrome = read('components/controlPanelChrome.tsx');
const panel = read('components/ControlPanel.tsx');
const root = read('components/AppRootLayout.tsx');
const css = read('styles.css');

// finding 1: a deterministic tap path that does not rely on hover
check('strip onClick calls onOpen for non-mouse pointers',
  /stripPointerType\.current === 'mouse'\) return;\s*onOpen\?\.\(\)/.test(chrome));
check('strip tracks pointerType on pointerdown',
  /stripPointerType\.current = event\.pointerType/.test(chrome));
check('ControlPanel wires onOpen to openEdge(transport)',
  /onOpen=\{\(\) => props\.shell\.onOpenEdge\('transport', 'pointer'\)\}/.test(panel));
check('root closes the opened bar on a touch/pen outside tap (capture pointerdown)',
  /pointerType === 'mouse'/.test(root) && /handleEdgeHoverChange\('transport', false\)/.test(root));

// finding 2: tap face of at least 44px on touch-primary, scoped to the
// >=641px block and to coarse / no-hover input only
const blk = css.match(/@media \(min-width: 641px\) \{[\s\S]*?TOUCH-STRIP-TARGET[\s\S]*?\n  \}\n\}/);
check('TOUCH-STRIP-TARGET rule lives inside a min-width:641px block', !!blk);
const rule = css.match(/@media \(pointer: coarse\), \(hover: none\) \{([\s\S]*?)\n  \}/);
check('guarded by (pointer: coarse), (hover: none)', !!rule);
check('tap face ::before is 44px tall and anchored to the strip bottom',
  !!rule && /::before/.test(rule[1]) && /height: 44px/.test(rule[1]) && /bottom: 0/.test(rule[1]));
check('strip becomes the positioned ancestor', !!rule && /mg-edge-stowed \{ position: relative; \}/.test(rule[1]));
check('mouse look of the strip unchanged (16px, margin 4px 12px 6px)',
  /\.mg-transportbar\.mg-edge-stowed \{\s*height: 16px;\s*margin: 4px 12px 6px;/.test(css));
check('<=640px always-open rule untouched (transportOpen still ORs !desktopWidth)',
  /transportOpen = edgeHover\.transport \|\| edgeHover\.sheet \|\| !desktopWidth/.test(root));
console.log(failures ? `FAILED ${failures}` : 'ALL PASS');
process.exit(failures ? 1 : 0);
