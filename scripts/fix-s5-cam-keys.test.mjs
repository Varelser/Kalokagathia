// FIX-S5-CAM — the cameras and OrbitControls must not
// remount when cameraDistance / perspective change.
//
// The verified finding: the key props of
// OrthographicCamera, PerspectiveCamera and
// OrbitControls embedded cameraDistance (and
// perspective), so every slider change destroyed and
// recreated them — interaction state was lost and
// isInteractingRef could stick when a gesture was in
// flight (the unmounted control never fires onEnd).
// drei applies changed props to the live camera, so
// the values take effect without a remount.
//
// This is a source-pin test (the codebase's pattern for
// component wiring): the keys are gone, and the
// config-driven props and the interaction wiring are
// still in place.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'components', 'AppScene.tsx'), 'utf8');
const hud = readFileSync(join(ROOT, 'lib', 'hudState.ts'), 'utf8');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

check('no key embeds cameraDistance or perspective',
  !/key=\{`[^`]*\$\{effectiveConfig\.(cameraDistance|perspective)/.test(src)
    && !src.includes('ortho-${') && !src.includes('cam-${') && !src.includes('controls-${'));
// REVIEW2-ZOOM-FIX (finding 2) pin follow-up: the position prop is
// now mount-constant per view mode (cameraMountPosition), because
// re-applying a distance-driven position on every change teleported
// the viewpoint to the front axis. The mount position is still
// captured from the config distance at view-mode entry, and the fov
// is still config-driven — the pin tracks the new intended form.
check('the perspective camera still receives the config distance (mount position) and fov',
  src.includes('position={cameraMountPosition}')
    && src.includes('position: [0, 0, effectiveConfig.cameraDistance + 200]')
    && src.includes('fov={effectiveConfig.perspective / 20}'));
// REVIEW2-ZOOM-FIX (finding 4) pin follow-up: the ortho zoom prop
// now goes through the shared canonical orthoZoomForDistance
// (1500 / clamped distance, no floor at 1 — the floor froze the
// real framing past distance 1500). The pin tracks the new form
// and the canonical formula behind it.
check('the orthographic camera still receives the config zoom',
  src.includes('zoom={orthoZoomForDistance(effectiveConfig.cameraDistance)}')
    && hud.includes('1500 / clampHudDistance(distance)'));
check('the view-mode branch still selects between the two cameras',
  src.includes("effectiveConfig.viewMode === 'orthographic'"));
check('OrbitControls keeps its interaction wiring (onStart / onEnd drive isInteractingRef)',
  src.includes('onStart={() => { isInteractingRef.current = true; }}')
    && src.includes('onEnd={() => { isInteractingRef.current = false; }}'));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
