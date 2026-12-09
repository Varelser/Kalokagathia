import React from 'react';
import type { ParticleConfig } from '../types';
import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import { useT } from '../lib/i18n';
import { parsePbrLightsDocument } from '../lib/gpgpuPbrLights';
import {
  PBR_LIGHT_WINDOW_FEATURES,
  PBR_LIGHT_WINDOW_NAME,
  buildPbrLightWindowSlice,
  buildPbrLightWindowUrl,
  createPbrLightWindowSessionId,
  isPbrLightWindowClientMessage,
  pickPbrLightWindowPatch,
  type PbrLightWindowHostMessage,
} from '../lib/pbrLightWindow';

interface PbrLightsRowProps {
  config: ParticleConfig;
  updateConfig: GlobalDisplayEffectsSharedProps['updateConfig'];
}

/**
 * Summary row for the custom PBR light array (unit
 * PBR-LIGHT-WINDOW), in the PBR Extensions section's
 * Environment / Lights group. The panel shows only which
 * source is in effect — the custom array or the preset —
 * plus the control that opens the editor window; the
 * editing surface itself is the standalone window
 * (components/PbrLightsWindow.tsx). This component is
 * also the host side of the window bridge: it owns the
 * config and answers the window's patches. Mirrors
 * controlPanelCurveAssetsRow.tsx.
 *
 * The effective source is always stated on the row: the
 * switch between preset and custom is never silent.
 */
export const PbrLightsRow: React.FC<PbrLightsRowProps> = ({ config, updateConfig }) => {
  const t = useT();
  const parsed = React.useMemo(
    () => parsePbrLightsDocument(config.gpgpuPbrLights),
    [config.gpgpuPbrLights],
  );
  const customActive = parsed.lights.length > 0;
  const [windowOpen, setWindowOpen] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const windowRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const configRef = React.useRef(config);
  configRef.current = config;
  const lastEchoedRef = React.useRef<string | null>(null);

  const postToWindow = React.useCallback((message: PbrLightWindowHostMessage) => {
    const target = windowRef.current;
    if (!target || target.closed || typeof window === 'undefined') return;
    target.postMessage(message, window.location.origin);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!sessionRef.current) return;
      if (!isPbrLightWindowClientMessage(event.data, sessionRef.current)) return;
      if (event.data.type === 'pbr-light-window-ready') {
        lastEchoedRef.current = JSON.stringify(buildPbrLightWindowSlice(configRef.current));
        postToWindow({
          type: 'pbr-light-window-connect',
          sessionId: event.data.sessionId,
          slice: buildPbrLightWindowSlice(configRef.current),
        });
      } else if (event.data.type === 'pbr-light-window-patch') {
        const patch = pickPbrLightWindowPatch(event.data.patch);
        if (typeof patch.gpgpuPbrLights === 'string') {
          lastEchoedRef.current = JSON.stringify(
            buildPbrLightWindowSlice({ ...configRef.current, gpgpuPbrLights: patch.gpgpuPbrLights }),
          );
          updateConfig('gpgpuPbrLights', patch.gpgpuPbrLights);
        }
      } else if (event.data.type === 'pbr-light-window-closed') {
        setWindowOpen(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToWindow, updateConfig]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const sliceJson = JSON.stringify(buildPbrLightWindowSlice(config));
    if (lastEchoedRef.current === sliceJson) return;
    lastEchoedRef.current = sliceJson;
    if (!sessionRef.current) return;
    postToWindow({
      type: 'pbr-light-window-slice',
      sessionId: sessionRef.current,
      slice: buildPbrLightWindowSlice(config),
    });
  }, [windowOpen, config, postToWindow]);

  React.useEffect(() => {
    if (!windowOpen) return;
    const timer = window.setInterval(() => {
      if (windowRef.current?.closed) {
        setWindowOpen(false);
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [windowOpen]);

  const openWindow = () => {
    if (typeof window === 'undefined') return;
    const existing = windowRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = createPbrLightWindowSessionId();
    sessionRef.current = sessionId;
    const popup = window.open(
      buildPbrLightWindowUrl(window.location.href, sessionId),
      PBR_LIGHT_WINDOW_NAME,
      PBR_LIGHT_WINDOW_FEATURES,
    );
    if (!popup) {
      setStatus(t('global.gpgpu.pbrLightsBlocked'));
      return;
    }
    windowRef.current = popup;
    lastEchoedRef.current = null;
    setWindowOpen(true);
    setStatus('');
    popup.focus();
  };

  const closeWindow = () => {
    windowRef.current?.close();
    setWindowOpen(false);
  };

  return (
    <div className="flex flex-col gap-1 mt-2">
      <div className="text-[9px] uppercase tracking-widest opacity-60">{t('global.gpgpu.pbrLightsHeading')}</div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-white/70">
          {customActive
            ? t('global.gpgpu.pbrLightsCustomActive', { count: parsed.lights.length })
            : t('global.gpgpu.pbrLightsPresetActive', {
              preset: config.gpgpuPbrLightPreset === 'studio' ? 'Studio' : 'Single',
            })}
        </span>
        {windowOpen ? (
          <span className="flex gap-1 shrink-0">
            <button
              type="button"
              onClick={() => windowRef.current?.focus()}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('global.gpgpu.pbrLightsFocus')}
            </button>
            <button
              type="button"
              onClick={closeWindow}
              className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50"
            >
              {t('global.gpgpu.pbrLightsClose')}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={openWindow}
            className="px-2 py-0.5 text-[11px] rounded border border-white/25 text-white/85 hover:border-white/50 shrink-0"
          >
            {t('global.gpgpu.pbrLightsOpen')}
          </button>
        )}
      </div>
      {parsed.problems.length > 0 && (
        <span className="text-[11px] text-amber-300">
          {t('global.gpgpu.pbrLightsDropped', { count: parsed.problems.length })}
        </span>
      )}
      {status && <span className="text-[11px] text-amber-300">{status}</span>}
    </div>
  );
};
