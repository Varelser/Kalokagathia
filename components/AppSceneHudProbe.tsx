import React from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { hudDistanceFromOrthoZoom, hudZoomPercent, publishHud } from '../lib/hudState';
import { t } from '../lib/i18n';

/**
 * UI shell stage 4 (2026-12-02): read-only camera probe feeding the
 * HUD's zoom channel. Wheel and pinch dollies never reach React
 * state — OrbitControls moves the camera inside its own event task
 * and the CameraImpulseRig adopts the move into its base refs (the
 * v2.30.1 zoom fix) — so the only truthful supply for a wheel-zoom
 * HUD is the camera itself, observed.
 *
 * Observation only, by construction: this component never writes
 * the camera, the controls or the config, and it does not touch
 * AppSceneCameraRig or the OrbitControls wiring. It publishes
 * solely while a user gesture is in flight (a wheel burst, or
 * between the controls' start/end events), so the rig's own
 * impulse / drift motion at idle can never light the HUD up, and a
 * change under one percentage point is not reported.
 *
 * Publish timing (WHEEL-ZOOM-PROBE-FIX): the opening frames of a
 * wheel gesture still carry the pre-dolly radius — OrbitControls
 * dollies inside its event task, but the rig adopts that move into
 * its base a few frames later, so the first computed percentages
 * can sit far from where the gesture settles (measured: a two-notch
 * gesture flashing 112% on its way to 156%). To keep that stale
 * opening value off the HUD, the gesture's FIRST publish waits
 * until the value has held (within one point) across two
 * consecutive frames; once the first value is out, later updates
 * follow the established rule (publish on a change of one point or
 * more). If the gesture ends while its final value is still
 * unpublished, that value is published once on the closing frame
 * so a short gesture still reports its result. The percentage
 * definition, the rail path and the HUD's display timing are
 * unchanged. The published
 * percentage is the rail label's definition (100% = the default
 * distance 60), derived from the effective distance: perspective
 * uses the orbit radius minus the rig's +200 framing offset,
 * orthographic inverts the canonical zoom (1500 / distance).
 *
 * Mounted by AppScene next to BenchProbe. The compare preview
 * mounts a second AppScene (and therefore a second probe); wheeling
 * over that canvas reports that view's zoom, which is the value the
 * user is actually producing there — display-only either way.
 */
export const HudCameraProbe: React.FC<{
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
}> = ({ controlsRef }) => {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const gestureUntilRef = React.useRef(0);
  const interactingRef = React.useRef(false);
  const lastPercentRef = React.useRef<number | null>(null);
  const prevPercentRef = React.useRef<number | null>(null);
  const stableRunRef = React.useRef(0);
  const pendingPercentRef = React.useRef<number | null>(null);
  const attachedControlsRef = React.useRef<OrbitControlsImpl | null>(null);
  const handlersRef = React.useRef<{ start: () => void; end: () => void } | null>(null);
  if (!handlersRef.current) {
    handlersRef.current = {
      start: () => { interactingRef.current = true; },
      end: () => { interactingRef.current = false; },
    };
  }

  React.useEffect(() => {
    const element = gl.domElement;
    const onWheel = () => {
      gestureUntilRef.current = performance.now() + 300;
    };
    element.addEventListener('wheel', onWheel, { passive: true });
    return () => element.removeEventListener('wheel', onWheel);
  }, [gl]);

  React.useEffect(() => () => {
    const controls = attachedControlsRef.current as unknown as {
      removeEventListener?: (type: string, fn: () => void) => void;
    } | null;
    const handlers = handlersRef.current;
    if (controls && handlers) {
      controls.removeEventListener?.('start', handlers.start);
      controls.removeEventListener?.('end', handlers.end);
    }
    attachedControlsRef.current = null;
  }, []);

  useFrame(() => {
    const controls = controlsRef.current;
    const handlers = handlersRef.current;
    if (controls && handlers && attachedControlsRef.current !== controls) {
      const previous = attachedControlsRef.current as unknown as {
        removeEventListener?: (type: string, fn: () => void) => void;
      } | null;
      previous?.removeEventListener?.('start', handlers.start);
      previous?.removeEventListener?.('end', handlers.end);
      controls.addEventListener('start', handlers.start);
      controls.addEventListener('end', handlers.end);
      attachedControlsRef.current = controls;
    }
    const active = interactingRef.current || performance.now() < gestureUntilRef.current;
    if (!active) {
      // Closing frame of a gesture: if its final value was never
      // published (it had not steadied yet when the gesture ended),
      // publish it once so the gesture still reports its result.
      if (
        pendingPercentRef.current !== null &&
        (lastPercentRef.current === null ||
          Math.abs(pendingPercentRef.current - lastPercentRef.current) >= 1)
      ) {
        publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: `${pendingPercentRef.current}%` });
      }
      lastPercentRef.current = null;
      prevPercentRef.current = null;
      stableRunRef.current = 0;
      pendingPercentRef.current = null;
      return;
    }
    let effectiveDistance: number;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      effectiveDistance = hudDistanceFromOrthoZoom((camera as THREE.OrthographicCamera).zoom);
    } else {
      const target = controls?.target ?? new THREE.Vector3(0, 0, 0);
      effectiveDistance = camera.position.distanceTo(target) - 200;
    }
    const percent = hudZoomPercent(effectiveDistance);
    pendingPercentRef.current = percent;
    if (prevPercentRef.current !== null && Math.abs(percent - prevPercentRef.current) < 1) {
      stableRunRef.current += 1;
    } else {
      stableRunRef.current = 0;
    }
    prevPercentRef.current = percent;
    // Hold the gesture's first publish until the value steadies:
    // the first frames can still show the pre-dolly radius (see the
    // header note), far from the value the gesture settles at. Once
    // the first value is out, updates follow the established rule.
    const firstPublishHeld = lastPercentRef.current === null && stableRunRef.current < 1;
    if (
      !firstPublishHeld &&
      (lastPercentRef.current === null || Math.abs(percent - lastPercentRef.current) >= 1)
    ) {
      lastPercentRef.current = percent;
      publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: `${percent}%` });
    }
  });

  return null;
};
