/**
 * Auto-dismiss HUD message bus (UI shell stage 4, 2026-12-02).
 *
 * The HUD is a display-only surface: while the user operates a
 * control, the current value shows at the edge of the scene; when the
 * operation stops, it fades away on its own (the pattern Sugi adopted
 * on 2026-11-29 and confirmed with the shell prototype — value HUD
 * 700ms, preset toast 1600ms). Publishers are the existing operation
 * paths themselves — the camera probe (wheel / pinch zoom), the rail
 * zoom buttons, the shared Slider, the transport macros and the
 * preset-load wrapper — and each publisher only *reports* a value it
 * already produced. Nothing here writes config, camera or any other
 * product state, and nothing is persisted: this is a transient
 * in-memory channel, so there are no new config keys and no new
 * localStorage keys.
 *
 * The zoom percentage follows the definition the stage-3d rail label
 * already uses: 100% is the default camera distance (60), so
 * pct = 60 / cameraDistance * 100. For the orthographic camera the
 * canonical zoom (1500 / cameraDistance) inverts to the same scale,
 * so the probe can derive an effective distance from camera.zoom and
 * land on identical percentages (stage-3 report, difference point 6 —
 * the unification happens here).
 */
export type HudMessageKind = 'zoom' | 'value' | 'preset';

export interface HudMessage {
  kind: HudMessageKind;
  /** Small caption above the value (ズーム / parameter label / プリセット). */
  label: string;
  /** The value itself, already formatted for display. */
  value: string;
  /** Optional second line (preset lineage / family). */
  sub?: string;
  at: number;
  seq: number;
}

export const HUD_EVENT = 'kalokagathia:hud';
/** How long the value HUD stays after the last operation (prototype value). */
export const HUD_VALUE_TIMEOUT_MS = 700;
/** How long the preset toast stays (prototype value). */
export const HUD_PRESET_TIMEOUT_MS = 1600;

export const HUD_DEFAULT_DISTANCE = 60;
/** The HUD distance range mirrors the canonical config range
 *  (CAMERA_DISTANCE_MIN/MAX in lib/appStateConfigNormalization,
 *  REVIEW2-ZOOM-FIX). It used to top out at 5200 — the old
 *  OrbitControls radius cap — while config distances cap at
 *  5000, and the ortho inverse below floored the zoom at 1, so
 *  past distance 1500 the displayed percentage kept dropping
 *  (60/5000 -> 1%) while the real ortho framing no longer moved. */
export const HUD_MIN_DISTANCE = 10;
export const HUD_MAX_DISTANCE = 5000;

export const clampHudDistance = (distance: number): number =>
  Math.min(HUD_MAX_DISTANCE, Math.max(HUD_MIN_DISTANCE, distance));

/** Zoom percentage for an effective camera distance (rail definition). */
export const hudZoomPercent = (effectiveDistance: number): number =>
  Math.round((HUD_DEFAULT_DISTANCE / clampHudDistance(effectiveDistance)) * 100);

/** Canonical orthographic zoom factor for a camera distance:
 *  zoom = 1500 / distance across the whole canonical range
 *  (150 at distance 10, 0.3 at distance 5000). The old formula
 *  floored the zoom at 1, freezing the real framing past
 *  distance 1500 while the config value kept changing. */
export const orthoZoomForDistance = (distance: number): number =>
  1500 / clampHudDistance(distance);

/** Effective distance for an orthographic camera zoom factor. */
export const hudDistanceFromOrthoZoom = (zoom: number): number =>
  1500 / Math.max(0.01, zoom);

let currentMessage: HudMessage | null = null;
let messageSeq = 0;

export const publishHud = (message: Omit<HudMessage, 'at' | 'seq'>): HudMessage => {
  messageSeq += 1;
  currentMessage = { ...message, at: Date.now(), seq: messageSeq };
  try {
    window.dispatchEvent(new CustomEvent(HUD_EVENT));
  } catch {
    /* non-browser context — the in-memory value still stands */
  }
  return currentMessage;
};

export const getHudMessage = (): HudMessage | null => currentMessage;

/** Subscribe to HUD publications made anywhere in the app (the
 *  publishers and the display live in different subtrees: scene probe
 *  and deck controls publish, the scene-cell overlay displays). */
export const subscribeHud = (onChange: () => void): (() => void) => {
  const handler = () => onChange();
  window.addEventListener(HUD_EVENT, handler);
  return () => window.removeEventListener(HUD_EVENT, handler);
};
