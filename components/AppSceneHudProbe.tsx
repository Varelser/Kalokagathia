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
 * Publish timing (WHEEL-ZOOM-PROBE-FIX, corrected by WZ1-FIX):
 * the earlier note here claimed the opening frames of a wheel
 * gesture carry a pre-dolly radius. That premise was wrong.
 * OrbitControls applies each wheel notch immediately inside its
 * event task (radius x 0.95 per notch, independent of the deltaY
 * magnitude) and the rig adopts the moved camera in the same
 * step, so the first computed percentage IS the first notch's
 * settled value, exactly (real-GPU WZ-1: 128% after one notch,
 * 173% after the second, with no error). The frame-count
 * stability hold from WHEEL-ZOOM-PROBE-FIX opened after two
 * frames — about 33ms at 60fps — long before the next notch of
 * a typical 150ms-spaced gesture arrived, so the first notch's
 * value still published as the gesture's opening value (gap
 * 45pt on the real GPU, while the software-rendered verification
 * had hidden this behind its low frame rate). The gesture's
 * FIRST publish now waits for BOTH the value to hold (within
 * one point) across two consecutive frames AND
 * FIRST_PUBLISH_WHEEL_SILENCE_MS of wheel silence since the
 * most recent wheel event, so the hold means the same thing at
 * any frame rate. The wait is bounded: the gesture window
 * closes GESTURE_WINDOW_MS after the last wheel event and the
 * closing frame publishes an unpublished final value once, so
 * the first publish always lands within that window of the
 * last wheel input, even under continuous input that keeps
 * resetting the silence timer. Once the first value is out,
 * later updates follow the established rule (publish on a
 * change of one point or more). A gesture with no wheel input
 * (pinch only) keeps the stability-only hold. The percentage
 * definition, the rail path and the HUD's display timing are
 * unchanged. The published percentage is the rail label's
 * definition (100% = the default distance 60), derived from
 * the effective distance: perspective uses the orbit radius
 * minus the rig's +200 framing offset, orthographic inverts
 * the canonical zoom (1500 / distance).
 *
 * Mounted by AppScene next to BenchProbe. The compare preview
 * mounts a second AppScene (and therefore a second probe); wheeling
 * over that canvas reports that view's zoom, which is the value the
 * user is actually producing there — display-only either way.
 */
/**
 * Wheel silence (ms) the first publish of a wheel gesture waits
 * for, on top of the two-frame value stability (WZ1-FIX). Fixed
 * at 160ms by the definition owner's fixation note
 * (showcase-stage1/fixation-wz1-window-and-stage1-frame-20261208.md):
 * of the 120-160ms class under consideration, only 160ms clears
 * the yardstick's 150ms notch interval with margin against timer
 * jitter, so the result cannot flip with timing noise.
 */
export const FIRST_PUBLISH_WHEEL_SILENCE_MS = 160;

/**
 * Gesture window (ms) after the most recent wheel event. The
 * window's closing frame publishes an unpublished final value
 * once, which makes this the maximum wait for the first publish
 * measured from the last wheel input (the WZ-3 bound in the
 * same fixation note: the first publish must land within 300ms
 * of the last wheel, even while continuous input keeps
 * resetting the silence timer).
 */
export const GESTURE_WINDOW_MS = 300;

export interface FirstPublishHoldInput {
  /** Last published percentage of this gesture, or null before the first publish. */
  lastPercent: number | null;
  /** Consecutive frames the computed value has held within one point. */
  stableRun: number;
  /** Whether this gesture has seen any wheel input. */
  wheelSeen: boolean;
  /** Timestamp (performance.now) of the most recent wheel event, if any. */
  lastWheelAt: number | null;
  /** Current timestamp (performance.now). */
  now: number;
}

/**
 * Whether the gesture's FIRST publish is still held (WZ1-FIX,
 * hybrid hold): the value must have steadied (two consecutive
 * frames within one point, the WHEEL-ZOOM-PROBE-FIX condition)
 * AND, for a wheel gesture, FIRST_PUBLISH_WHEEL_SILENCE_MS must
 * have elapsed since the most recent wheel event. Pure and
 * exported so the dedicated test can drive it with recorded
 * timelines; the maximum wait is bounded separately by the
 * gesture window's closing publish (see GESTURE_WINDOW_MS).
 */
export const firstPublishHeld = (input: FirstPublishHoldInput): boolean => {
  if (input.lastPercent !== null) return false;
  if (input.stableRun < 1) return true;
  if (
    input.wheelSeen &&
    input.lastWheelAt !== null &&
    input.now - input.lastWheelAt < FIRST_PUBLISH_WHEEL_SILENCE_MS
  ) {
    return true;
  }
  return false;
};

/**
 * R5-V1: whether a gesture has actually moved the zoom. OrbitControls'
 * start / end fire for every gesture (rotate, pan, a plain click), so
 * "a gesture is in flight" does not mean "the zoom is changing". The
 * baseline is the percentage of the last idle frame (the value before
 * the gesture); a gesture counts as a zoom gesture once the current
 * percentage is one point or more away from it — the same one-point
 * rule the probe already uses between publishes. With no baseline
 * (the very first frames after mount) it answers false and the caller
 * seeds the baseline from the first active frame.
 */
export const zoomGestureMoved = (baseline: number | null, percent: number): boolean =>
  baseline !== null && Math.abs(percent - baseline) >= 1;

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
  // R5-V1: pre-gesture percentage (last idle frame) and the latch that
  // is set once the gesture has really moved the zoom.
  const baselinePercentRef = React.useRef<number | null>(null);
  const zoomMovedRef = React.useRef(false);
  // R5-F21: one scratch vector instead of a `new` per frame when the
  // controls (and so their target) are not available.
  const scratchTargetRef = React.useRef<THREE.Vector3 | null>(null);
  const lastWheelAtRef = React.useRef<number | null>(null);
  const wheelSeenRef = React.useRef(false);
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
      const now = performance.now();
      gestureUntilRef.current = now + GESTURE_WINDOW_MS;
      lastWheelAtRef.current = now;
      wheelSeenRef.current = true;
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
    const computePercent = (): number => {
      let effectiveDistance: number;
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
        effectiveDistance = hudDistanceFromOrthoZoom((camera as THREE.OrthographicCamera).zoom);
      } else {
        let target = controls?.target;
        if (!target) {
          if (!scratchTargetRef.current) scratchTargetRef.current = new THREE.Vector3(0, 0, 0);
          target = scratchTargetRef.current;
        }
        effectiveDistance = camera.position.distanceTo(target) - 200;
      }
      return hudZoomPercent(effectiveDistance);
    };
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
      lastWheelAtRef.current = null;
      wheelSeenRef.current = false;
      zoomMovedRef.current = false;
      // R5-V1: idle frames keep the pre-gesture baseline fresh.
      baselinePercentRef.current = computePercent();
      return;
    }
    const percent = computePercent();
    if (baselinePercentRef.current === null) baselinePercentRef.current = percent;
    // R5-V1: a rotate / pan / click gesture leaves the zoom where it
    // was — nothing is published and nothing is left pending for the
    // closing frame until the percentage has moved off the baseline.
    if (!zoomMovedRef.current && zoomGestureMoved(baselinePercentRef.current, percent)) {
      zoomMovedRef.current = true;
    }
    if (!zoomMovedRef.current) return;
    pendingPercentRef.current = percent;
    if (prevPercentRef.current !== null && Math.abs(percent - prevPercentRef.current) < 1) {
      stableRunRef.current += 1;
    } else {
      stableRunRef.current = 0;
    }
    prevPercentRef.current = percent;
    // Hold the gesture's first publish until the value steadies
    // AND the wheel has been silent for the fixed window: the
    // first computed value is the first notch's own settled
    // value, and at 60fps the two-frame stability alone releases
    // it long before the next notch arrives (see the header
    // note). Once the first value is out, updates follow the
    // established rule.
    const held = firstPublishHeld({
      lastPercent: lastPercentRef.current,
      stableRun: stableRunRef.current,
      wheelSeen: wheelSeenRef.current,
      lastWheelAt: lastWheelAtRef.current,
      now: performance.now(),
    });
    if (
      !held &&
      (lastPercentRef.current === null || Math.abs(percent - lastPercentRef.current) >= 1)
    ) {
      lastPercentRef.current = percent;
      publishHud({ kind: 'zoom', label: t('chrome.zoomLabel'), value: `${percent}%` });
    }
  });

  return null;
};
