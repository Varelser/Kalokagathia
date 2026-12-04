// FIX-S5-LOCK — panel readiness must not depend on a
// single event, and a consumed layout change must never
// strand a frozen scene size.
//
// B-2: panelReady was set only from the
// 'kalokagathia:first-frame' once-listener. If the scene
// never dispatches it, the control deck never mounts.
// The fix adds a bounded fallback timer running the same
// (now idempotent) schedule.
//
// B-3: the scene-freeze effect consumed the layout
// signature and then bailed on viewport / reduced-motion
// / tiny-rect paths without releasing a freeze armed by
// the previous change — whose release timer the effect
// cleanup had already cleared. The fix releases the
// freeze on every bail path after the signature is
// consumed.
//
// Source-pin test (the codebase's pattern for component
// wiring).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'components', 'AppRootLayout.tsx'), 'utf8');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// B-2
const panelEffect = src.slice(src.indexOf('const [panelReady'), src.indexOf('const cpuFallback'));
check('(b2) the first-frame listener is still the primary path',
  panelEffect.includes("window.addEventListener('kalokagathia:first-frame', schedule, { once: true })"));
check('(b2) a bounded fallback timer runs the same schedule',
  /fallbackTimer = window\.setTimeout\(schedule, 3000\)/.test(panelEffect));
check('(b2) schedule is idempotent and clears the fallback',
  panelEffect.includes('if (scheduled) return;')
    && panelEffect.includes('if (fallbackTimer) window.clearTimeout(fallbackTimer);'));
check('(b2) cleanup clears the fallback timer too',
  panelEffect.includes('window.clearTimeout(fallbackTimer);'));

// B-3
const freezeEffect = src.slice(src.indexOf('const layoutSignature ='), src.indexOf('// Grid track sizes'));
check('(b3) every post-consume bail releases the freeze',
  (freezeEffect.match(/release\(\)/g) || []).length >= 4,
  `found ${(freezeEffect.match(/release\(\)/g) || []).length}`);
check('(b3) the release clears the frozen size',
  freezeEffect.includes('const release = () => { setFrozenSceneSize(null); };'));
check('(b3) the armed path still freezes and releases on a timer',
  freezeEffect.includes('setFrozenSceneSize({ width: rect.width, height: rect.height })')
    && freezeEffect.includes('window.setTimeout(() => setFrozenSceneSize(null), 280)'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
