import type { ParticleConfig } from '../types';

/**
 * Physical camera model (rendering family, camera unit): a
 * VALUE-RESOLUTION layer over the existing post DOF and
 * exposure — no new render component. When the physical
 * camera is enabled, two authored post values resolve from
 * the photographic relation instead:
 *
 *   - Exposure: EV = log2(N² / t) for aperture N (f-number)
 *     and shutter t (seconds); the resolved exposure is
 *     2^(EV_REF − EV) × (ISO / 100), where EV_REF is the EV
 *     of the reference settings (f/2.8, 1/125 s, ISO 100),
 *     so the reference settings resolve to exactly 1.0 —
 *     the authored postExposure default.
 *   - DOF bokeh: the circle of confusion scales with
 *     1 / N, so the resolved bokeh scale is the authored
 *     postDofBokehScale × (2.8 / N) — the authored value
 *     stands at the reference aperture, a wider aperture
 *     (smaller N) shallows the depth of field, a narrower
 *     one deepens it.
 *
 * OFF (the default) both resolutions return the authored
 * values untouched, so existing scenes render identically.
 * The focus distance keeps its own resolution (DOF
 * tracking, lib/dofTracking.ts) in both modes.
 */

export const CAMERA_APERTURE_MIN = 0.95;
export const CAMERA_APERTURE_MAX = 22;
export const CAMERA_ISO_MIN = 50;
export const CAMERA_ISO_MAX = 102400;
export const CAMERA_SHUTTER_MIN = 1 / 8000;
export const CAMERA_SHUTTER_MAX = 30;

/** The reference settings the resolutions are anchored to. */
export const CAMERA_REFERENCE = { aperture: 2.8, shutterSeconds: 0.008, iso: 100 } as const;

/** EV of the reference settings at ISO 100. */
export const CAMERA_REFERENCE_EV = Math.log2(
  (CAMERA_REFERENCE.aperture * CAMERA_REFERENCE.aperture) / CAMERA_REFERENCE.shutterSeconds,
);

const clamp = (v: number, min: number, max: number, fallback: number) =>
  (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

export type PhysicalCameraSlice = Pick<ParticleConfig,
  'cameraPhysicalEnabled' | 'cameraAperture' | 'cameraIso' | 'cameraShutterSeconds'>;

export interface PhysicalCameraResolution {
  active: boolean;
  aperture: number;
  iso: number;
  shutterSeconds: number;
  /** Exposure value of the settings at ISO 100. */
  ev: number;
  /** The resolved exposure multiplier (1 at reference). */
  exposure: number;
  /** The factor applied to the authored bokeh scale. */
  bokehScaleFactor: number;
}

export function resolvePhysicalCamera(config: PhysicalCameraSlice): PhysicalCameraResolution {
  const aperture = clamp(config.cameraAperture, CAMERA_APERTURE_MIN, CAMERA_APERTURE_MAX, CAMERA_REFERENCE.aperture);
  const iso = clamp(config.cameraIso, CAMERA_ISO_MIN, CAMERA_ISO_MAX, CAMERA_REFERENCE.iso);
  const shutterSeconds = clamp(
    config.cameraShutterSeconds, CAMERA_SHUTTER_MIN, CAMERA_SHUTTER_MAX, CAMERA_REFERENCE.shutterSeconds,
  );
  const ev = Math.log2((aperture * aperture) / shutterSeconds);
  return {
    active: config.cameraPhysicalEnabled === true,
    aperture,
    iso,
    shutterSeconds,
    ev,
    exposure: Math.pow(2, CAMERA_REFERENCE_EV - ev) * (iso / CAMERA_REFERENCE.iso),
    bokehScaleFactor: CAMERA_REFERENCE.aperture / aperture,
  };
}

/** The exposure the output grade pass consumes: the
 *  physical resolution when active, else the authored
 *  postExposure exactly. */
export function resolvePhysicalExposure(
  config: PhysicalCameraSlice & Pick<ParticleConfig, 'postExposure'>,
): number {
  const r = resolvePhysicalCamera(config);
  return r.active ? r.exposure : config.postExposure;
}

/** The bokeh scale the DOF stage consumes: the authored
 *  scale times the aperture factor when active, else the
 *  authored scale exactly. */
export function resolvePhysicalBokehScale(
  config: PhysicalCameraSlice & Pick<ParticleConfig, 'postDofBokehScale'>,
): number {
  const r = resolvePhysicalCamera(config);
  return r.active ? config.postDofBokehScale * r.bokehScaleFactor : config.postDofBokehScale;
}
