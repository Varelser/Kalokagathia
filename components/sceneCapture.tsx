import React, { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ParticleConfig } from '../types';
import { isPngClipboardSupported, saveBlobFile } from '../lib/platformFeatures';
import {
  buildCaptureFilename,
  captureAcceptMap,
  captureFormatSpec,
  captureQualityArg,
  centerCropRect,
  isFullFrameRect,
  DEFAULT_CAPTURE_EXPORT_OPTIONS,
  type CaptureExportOptions,
} from '../lib/captureExport';
import { pbrParticlesFromDiagPositions, pbrRenderFullActive } from '../lib/gpgpuPbrRender';
import {
  pbrExportParticleRadius,
  renderPbrExportSet,
  renderPbrExportSetExr,
  type PbrExportExrSet,
  type PbrExportSet,
  pbrExportAgesFromPositions,
  pbrExportSpeedsFromVelocities,
  requestPbrExportParticleData,
} from '../lib/gpgpuPbrExport';
import {
  PBR_EXPORT_CANCEL_EVENT,
  PBR_EXPORT_PROGRESS_EVENT,
} from '../lib/gpgpuPbrExportEvents';

export type { CaptureExportOptions };

/**
 * KCB3: still-image format / aspect selection is a transient UI choice
 * (NOT a ParticleConfig key — the key set stays untouched). The deck
 * footer (ControlPanelFooter) initialises from this store and pushes
 * its selection here; the selection is kept for the whole session and
 * closing the shelf does not reset it. The defaults are PNG +
 * 'original', which is exactly the legacy export path.
 */
let sharedCaptureExportOptions: CaptureExportOptions = { ...DEFAULT_CAPTURE_EXPORT_OPTIONS };

export function setCaptureExportOptions(options: CaptureExportOptions): void {
  sharedCaptureExportOptions = { ...options };
}

export function getCaptureExportOptions(): CaptureExportOptions {
  return sharedCaptureExportOptions;
}

/**
 * Centre-crop a snapshot canvas to the chosen aspect preset. Returns
 * the SAME canvas when the crop covers the full frame (identity: the
 * PNG + 'original' path encodes the original snapshot untouched), and
 * null when a cropped canvas cannot be produced.
 */
function applyCaptureCrop(
  snapshot: HTMLCanvasElement,
  options: CaptureExportOptions,
): HTMLCanvasElement | null {
  const rect = centerCropRect(snapshot.width, snapshot.height, options.aspect);
  if (isFullFrameRect(rect, snapshot.width, snapshot.height)) return snapshot;
  if (rect.sw <= 0 || rect.sh <= 0) return null;
  try {
    const out = document.createElement('canvas');
    out.width = rect.sw;
    out.height = rect.sh;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(snapshot, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);
    return out;
  } catch {
    return null;
  }
}

export const ScreenshotManager: React.FC<{ config: ParticleConfig; saveTrigger: number }> = ({ config, saveTrigger }) => {
  const { gl, scene, camera } = useThree();
  const controls = useThree((st) => st.controls) as unknown as { target?: THREE.Vector3 } | null;
  const prevTrigger = useRef(0);
  const configRef = useRef(config);
  // Export wiring unit 2: set by tryPbrExport when the user
  // cancelled the PT export, so the save effect can tell a
  // cancel (save nothing) from a failure (raster fallback).
  const pbrExportCancelledRef = useRef(false);
  configRef.current = config;

  // Render the scene once at export resolution and snapshot it into a 2D
  // canvas. The snapshot must happen synchronously in the same task as the
  // render: the WebGL drawing buffer (preserveDrawingBuffer=false) is only
  // guaranteed to hold the frame until compositing. Renderer state is fully
  // restored afterwards and a normal frame is re-rendered.
  const captureFrame = React.useCallback((): HTMLCanvasElement | null => {
    const cfg = configRef.current;
    const originalSize = new THREE.Vector2();
    gl.getSize(originalSize);
    const originalPixelRatio = gl.getPixelRatio();
    gl.setPixelRatio(1);
    gl.setSize(originalSize.x * cfg.exportScale, originalSize.y * cfg.exportScale, false);

    const prevClearColor = new THREE.Color();
    gl.getClearColor(prevClearColor);
    const prevClearAlpha = gl.getClearAlpha();
    const prevSceneBackground = scene.background;
    const prevAutoClear = gl.autoClear;

    if (cfg.exportTransparent) {
      scene.background = null;
      gl.setClearColor(0x000000, 0);
    } else if (cfg.backgroundMode !== 'solid' && prevSceneBackground instanceof THREE.Texture) {
      // Horizon background (Phase I): the gradient / image texture
      // IS the background — keep it for the opaque capture instead
      // of flattening the shot to the legacy solid colour.
      scene.background = prevSceneBackground;
      gl.setClearColor(prevClearColor, 1);
    } else {
      const bgColor = new THREE.Color(cfg.backgroundHex || cfg.backgroundColor);
      scene.background = bgColor;
      gl.setClearColor(bgColor, 1);
    }

    gl.autoClear = true;
    camera.updateMatrixWorld();
    gl.clear(true, true, true);
    gl.render(scene, camera);

    let snapshot: HTMLCanvasElement | null = null;
    try {
      const copy = document.createElement('canvas');
      copy.width = gl.domElement.width;
      copy.height = gl.domElement.height;
      const ctx = copy.getContext('2d');
      if (ctx) {
        ctx.drawImage(gl.domElement, 0, 0);
        snapshot = copy;
      }
    } catch {
      snapshot = null;
    }

    gl.setPixelRatio(originalPixelRatio);
    gl.setSize(originalSize.x, originalSize.y, false);
    gl.setClearColor(prevClearColor, prevClearAlpha);
    scene.background = prevSceneBackground;
    gl.autoClear = prevAutoClear;
    gl.render(scene, camera);
    return snapshot;
  }, [gl, scene, camera]);

  // PBR export wiring (unit 1): when the export renderer is
  // enabled, a save renders the current particle cloud with
  // the path tracer instead of the raster snapshot. Any
  // failure along the way resolves null and the caller keeps
  // the raster capture. The positions come from the GPGPU
  // system's diag snapshot over the window-event bridge
  // (lib/gpgpuPbrExportEvents.ts); the WebGL route and the
  // orthographic camera are not served by this path.
  // Export wiring unit 4: the outcome is tagged by the
  // config's export format key — canvases for the raster
  // formats, EXR byte files for the EXR form.
  type PbrExportOutcome =
    | { kind: 'raster'; set: PbrExportSet }
    | { kind: 'exr'; set: PbrExportExrSet };
  const tryPbrExport = async (): Promise<PbrExportOutcome | null> => {
    const cfg = configRef.current;
    const cam = camera as THREE.PerspectiveCamera;
    if (!cam.isPerspectiveCamera) return null;
    const data = await requestPbrExportParticleData();
    const positions = data?.positions ?? null;
    if (!positions || positions.length < 4) return null;
    const centers = pbrParticlesFromDiagPositions(positions);
    // Mask unit 2: ages ride in the positions' w component;
    // speeds come from the snapshot velocities when the
    // answer carried them.
    const ages = pbrExportAgesFromPositions(positions);
    const speeds = data?.velocities ? pbrExportSpeedsFromVelocities(data.velocities) : undefined;
    if (centers.length < 3) return null;
    const size = new THREE.Vector2();
    gl.getSize(size);
    const scale = typeof cfg.exportScale === 'number' && cfg.exportScale > 0 ? cfg.exportScale : 1;
    const dpr = gl.getPixelRatio();
    const resX = Math.max(2, Math.round(size.x * scale * dpr));
    const resY = Math.max(2, Math.round(size.y * scale * dpr));
    const pos: [number, number, number] = [camera.position.x, camera.position.y, camera.position.z];
    let target: [number, number, number];
    if (controls?.target) {
      target = [controls.target.x, controls.target.y, controls.target.z];
    } else {
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      target = [pos[0] + dir.x * 10, pos[1] + dir.y * 10, pos[2] + dir.z * 10];
    }
    // Export wiring unit 2: bridge the module hooks to the
    // window events the deck footer speaks. Progress goes
    // out per batch; a cancel request flips the flag the
    // module polls between batches; the final inactive
    // event closes the progress UI however the run ends.
    pbrExportCancelledRef.current = false;
    let cancelRequested = false;
    const onCancelEvent = () => { cancelRequested = true; };
    window.addEventListener(PBR_EXPORT_CANCEL_EVENT, onCancelEvent);
    const reportProgress = (done: number, total: number) => {
      window.dispatchEvent(new CustomEvent(PBR_EXPORT_PROGRESS_EVENT, {
        detail: { active: true, done, total },
      }));
    };
    const exr = cfg.gpgpuPbrExportFormat === 'exr' || cfg.gpgpuPbrExportFormat === 'cryptomatte';
    try {
      const req = {
        config: cfg,
        centers,
        speeds,
        ages,
        aovChannels: getCaptureExportOptions().aovChannels ?? [],
        radius: pbrExportParticleRadius(cfg),
        camera: { pos, target, fovDeg: cam.fov },
        resX,
        resY,
        onProgress: reportProgress,
        shouldCancel: () => cancelRequested,
        onCancel: () => { pbrExportCancelledRef.current = true; },
      };
      const set = exr ? await renderPbrExportSetExr(req) : await renderPbrExportSet(req);
      if (!set) return null;
      return exr
        ? { kind: 'exr', set: set as PbrExportExrSet }
        : { kind: 'raster', set: set as PbrExportSet };
    } catch {
      return null;
    } finally {
      window.removeEventListener(PBR_EXPORT_CANCEL_EVENT, onCancelEvent);
      window.dispatchEvent(new CustomEvent(PBR_EXPORT_PROGRESS_EVENT, {
        detail: { active: false, done: 0, total: 0 },
      }));
    }
  };

  useEffect(() => {
    if (saveTrigger === 0 || saveTrigger === prevTrigger.current) return;
    prevTrigger.current = saveTrigger;

    const options = getCaptureExportOptions();
    const spec = captureFormatSpec(options.format);
    const quality = captureQualityArg(options);
    const filename = buildCaptureFilename(Date.now(), options.format);
    const saveCanvasAs = (canvas: HTMLCanvasElement, name: string) => {
      const out = applyCaptureCrop(canvas, options) ?? canvas;
      out.toBlob((blob) => {
        if (!blob) return;
        // File System Access picker where available; anchor download else.
        void saveBlobFile(blob, name, {
          description: spec.description,
          accept: captureAcceptMap(options.format),
        });
      }, spec.mimeType, quality);
    };
    const saveCanvas = (canvas: HTMLCanvasElement) => saveCanvasAs(canvas, filename);
    const saveRaster = () => {
      const snapshot = captureFrame();
      if (snapshot) {
        saveCanvas(snapshot);
        return;
      }
      // 2D snapshot unavailable (exotic browser): keep the original path.
      const dataURL = gl.domElement.toDataURL(spec.mimeType, quality);
      const link = document.createElement('a');
      link.download = filename;
      link.href = dataURL;
      link.click();
    };
    // Export renderer enabled: try the PT render first; the
    // raster capture remains the fallback for every failure.
    if (pbrRenderFullActive(configRef.current)) {
      void (async () => {
        const outcome = await tryPbrExport();
        if (outcome?.kind === 'exr') {
          // Unit 4: EXR files save as bytes; the aspect
          // crop (a canvas operation) does not apply to
          // the linear form — the file carries the full
          // rendered frame.
          const base = filename.replace(/\.[^.]+$/, '');
          const saveExr = (bytes: Uint8Array, name: string) => {
            void saveBlobFile(new Blob([bytes.buffer as ArrayBuffer], { type: 'image/x-exr' }), name, {
              description: 'OpenEXR image',
              accept: { 'image/x-exr': ['.exr'] },
            });
          };
          saveExr(outcome.set.beauty, `${base}.exr`);
          for (const aov of outcome.set.aovs) {
            saveExr(aov.bytes, `${base}${aov.suffix}.exr`);
          }
        } else if (outcome) {
          const set = outcome.set;
          saveCanvas(set.beauty);
          // Unit 3: each AOV saves as its own file, the
          // beauty's name plus the channel suffix.
          for (const aov of set.aovs) {
            const name = filename.replace(/(\.[^.]+)$/, `${aov.suffix}$1`);
            saveCanvasAs(aov.canvas, name === filename ? `${filename}${aov.suffix}` : name);
          }
        } else if (pbrExportCancelledRef.current) {
          // User cancelled the PT export: save nothing (the
          // raster fallback is for failures, not cancels).
        } else saveRaster();
      })();
      return;
    }
    saveRaster();
  }, [saveTrigger, captureFrame, gl]);

  // Copy PNG (tech batch): the deck footer dispatches this event; the
  // clipboard outcome is reported back so the footer can show a note.
  useEffect(() => {
    if (!isPngClipboardSupported()) return undefined;
    const onCopyRequest = () => {
      const report = (ok: boolean) => {
        window.dispatchEvent(new CustomEvent('kalokagathia:copy-png-result', { detail: { ok } }));
      };
      const snapshot = captureFrame();
      if (!snapshot) {
        report(false);
        return;
      }
      snapshot.toBlob((blob) => {
        if (!blob) {
          report(false);
          return;
        }
        navigator.clipboard
          .write([new ClipboardItem({ 'image/png': blob })])
          .then(() => report(true))
          .catch(() => report(false));
      }, 'image/png');
    };
    window.addEventListener('kalokagathia:copy-png', onCopyRequest);
    return () => window.removeEventListener('kalokagathia:copy-png', onCopyRequest);
  }, [captureFrame]);

  return null;
};
