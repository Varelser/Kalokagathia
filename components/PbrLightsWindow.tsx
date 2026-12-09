import React from 'react';
import { useT, type UiStringId } from '../lib/i18n';
import {
  PBR_CUSTOM_LIGHTS_MAX,
  defaultPbrCustomLight,
  parsePbrLightsDocument,
  pbrCustomLightHex,
  pbrCustomLightWithHex,
  serializePbrLightsDocument,
  type PbrCustomLight,
  type PbrLightsProblem,
  type PbrLightsProblemReason,
} from '../lib/gpgpuPbrLights';
import {
  PBR_LIGHT_WINDOW_SESSION_PARAM,
  isPbrLightWindowHostMessage,
  type PbrLightWindowClientMessage,
} from '../lib/pbrLightWindow';

const REASON_STRING_IDS: Record<PbrLightsProblemReason, UiStringId> = {
  'broken-json': 'pbrLights.reason.broken-json',
  'not-a-document': 'pbrLights.reason.not-a-document',
  'bad-version': 'pbrLights.reason.bad-version',
  'not-an-object': 'pbrLights.reason.not-an-object',
  'bad-pos': 'pbrLights.reason.bad-pos',
  'bad-col': 'pbrLights.reason.bad-col',
  'bad-intensity': 'pbrLights.reason.bad-intensity',
  'bad-radius': 'pbrLights.reason.bad-radius',
  'over-limit': 'pbrLights.reason.over-limit',
};

/**
 * PBR light editor window (unit PBR-LIGHT-WINDOW): the
 * standalone browser window that authors the custom light
 * array (config key gpgpuPbrLights) for the export PBR
 * renderer — up to 4 lights x (position / intensity /
 * colour / radius). The host (the panel's summary row in
 * the Environment / Lights group) owns the config; this
 * window edits the slice and sends patches back, per
 * lib/pbrLightWindow.ts.
 *
 * Two notices stay on the window's face by the unit's
 * closing terms: which source is in effect (the custom
 * array or the preset — never switched silently), and
 * that edited lights reach the image only after the
 * export wiring (the PBR lane's remainder) is completed.
 * This unit closes at authoring + retention.
 */
export const PbrLightsWindow: React.FC = () => {
  const t = useT();
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'pbr-light-window-local';
    return new URLSearchParams(window.location.search).get(PBR_LIGHT_WINDOW_SESSION_PARAM) ?? 'pbr-light-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [lights, setLights] = React.useState<PbrCustomLight[]>([]);
  const [problems, setProblems] = React.useState<PbrLightsProblem[]>([]);
  const [preset, setPreset] = React.useState<'single' | 'studio'>('single');
  const lastSentRef = React.useRef<string | null>(null);

  const postToHost = React.useCallback((message: PbrLightWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isPbrLightWindowHostMessage(event.data, sessionId)) return;
      const incoming = event.data.slice.gpgpuPbrLights ?? '';
      if (incoming !== lastSentRef.current) {
        lastSentRef.current = incoming;
        const parsed = parsePbrLightsDocument(incoming);
        setLights(parsed.lights);
        setProblems(parsed.problems);
      }
      setPreset(event.data.slice.gpgpuPbrLightPreset === 'studio' ? 'studio' : 'single');
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'pbr-light-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'pbr-light-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = `Kalokagathia — ${t('pbrLights.title')}`;
  }, [t]);

  const commit = React.useCallback((next: PbrCustomLight[]) => {
    setLights(next);
    setProblems((prev) => prev.filter((problem) => problem.index === null));
    const serialized = serializePbrLightsDocument(next);
    lastSentRef.current = serialized;
    postToHost({ type: 'pbr-light-window-patch', sessionId, patch: { gpgpuPbrLights: serialized } });
  }, [postToHost, sessionId]);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'pbr-light-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const updateLight = (index: number, patch: Partial<PbrCustomLight>) => {
    commit(lights.map((light, i) => (i === index ? { ...light, ...patch } : light)));
  };

  const numField = (
    label: string,
    value: number,
    step: number,
    onChange: (v: number) => void,
  ) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-neutral-400">{label}</span>
      <input
        type="number"
        step={step}
        value={Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0}
        onChange={(event) => {
          const v = Number(event.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
        className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 w-full"
      />
    </label>
  );

  const customActive = lights.length > 0;
  const presetLabel = preset === 'studio' ? 'Studio' : 'Single';

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-sm font-semibold">{t('pbrLights.title')}</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          {t('pbrLights.close')} (Esc)
        </button>
      </div>
      <p className="text-xs text-amber-200/90 rounded border border-amber-200/30 bg-amber-200/10 px-2 py-1.5 mb-3">
        {t('pbrLights.pendingNotice')}
      </p>
      <p className="text-xs text-neutral-300 mb-3">
        {customActive
          ? t('pbrLights.sourceCustom', { count: lights.length })
          : t('pbrLights.sourcePreset', { preset: presetLabel })}
      </p>
      {!connected && (
        <p className="text-xs text-amber-300 mb-4">{t('pbrLights.connecting')}</p>
      )}
      {problems.length > 0 && (
        <div className="rounded border border-amber-200/30 bg-neutral-900 p-3 mb-3">
          <div className="text-xs font-semibold mb-1">{t('pbrLights.problemsHeading')}</div>
          <ul className="text-[11px] text-amber-200/90 flex flex-col gap-0.5">
            {problems.map((problem, i) => (
              <li key={i}>
                {problem.index === null
                  ? t('pbrLights.problemDocument', { reason: t(REASON_STRING_IDS[problem.reason]) })
                  : t('pbrLights.problemItem', { index: problem.index + 1, reason: t(REASON_STRING_IDS[problem.reason]) })}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-3">
        {lights.map((light, i) => (
          <div key={i} className="rounded border border-neutral-800 bg-neutral-900 p-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold">
                {t('pbrLights.lightHeading', { n: i + 1 })}
                {i === 0 && <span className="ml-2 font-normal text-neutral-400">{t('pbrLights.keyLightNote')}</span>}
              </span>
              <button
                type="button"
                onClick={() => commit(lights.filter((_, j) => j !== i))}
                className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-red-900"
              >
                {t('pbrLights.delete')}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 mb-2">
              {numField(t('pbrLights.posX'), light.pos[0], 1, (v) => updateLight(i, { pos: [v, light.pos[1], light.pos[2]] }))}
              {numField(t('pbrLights.posY'), light.pos[1], 1, (v) => updateLight(i, { pos: [light.pos[0], v, light.pos[2]] }))}
              {numField(t('pbrLights.posZ'), light.pos[2], 1, (v) => updateLight(i, { pos: [light.pos[0], light.pos[1], v] }))}
              {numField(t('pbrLights.intensity'), light.intensity, 0.1, (v) => updateLight(i, { intensity: v }))}
              {numField(t('pbrLights.radius'), light.radius, 0.1, (v) => updateLight(i, { radius: v }))}
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-neutral-400">{t('pbrLights.color')}</span>
                <span className="flex items-center gap-2">
                  <input
                    type="color"
                    value={pbrCustomLightHex(light)}
                    onChange={(event) => updateLight(i, pbrCustomLightWithHex(light, event.target.value))}
                    className="h-7 w-12 cursor-pointer rounded border border-neutral-700 bg-transparent p-0.5"
                  />
                  <span className="font-mono text-[11px] text-neutral-400">{pbrCustomLightHex(light).toUpperCase()}</span>
                </span>
              </label>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 mt-3 flex-wrap">
        <button
          type="button"
          disabled={lights.length >= PBR_CUSTOM_LIGHTS_MAX}
          onClick={() => commit([...lights, defaultPbrCustomLight()])}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          {t('pbrLights.addLight')}
        </button>
        {lights.length >= PBR_CUSTOM_LIGHTS_MAX && (
          <span className="text-[11px] text-neutral-400">{t('pbrLights.maxNote')}</span>
        )}
        {customActive && (
          <button
            type="button"
            onClick={() => commit([])}
            className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
          >
            {t('pbrLights.clearCustom')}
          </button>
        )}
      </div>
    </div>
  );
};
