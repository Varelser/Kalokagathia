import React from 'react';
import {
  PYRO_SOURCE_LIST_MAX,
  PYRO_SOURCE_DEFAULT,
  parsePyroSources,
  pyroSourceColliderRef,
  serializePyroSources,
  type PyroSourceColliderRef,
  type PyroSourceDef,
} from '../lib/pyroSources';
import {
  PYRO_SOURCE_WINDOW_SESSION_PARAM,
  isPyroSourceWindowHostMessage,
  type PyroSourceWindowClientMessage,
} from '../lib/pyroSourceWindow';

/**
 * Pyro source list editor window (WP23 smoke rows): the
 * standalone browser window that authors the grid solver's
 * source list (config key gpgpuPyroSources). The host (control
 * panel) owns the config; this window edits the slice and sends
 * patches back, per lib/pyroSourceWindow.ts.
 */
export const PyroSourcesWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'pyro-source-window-local';
    return new URLSearchParams(window.location.search).get(PYRO_SOURCE_WINDOW_SESSION_PARAM) ?? 'pyro-source-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [sources, setSources] = React.useState<PyroSourceDef[]>([]);
  const lastSentRef = React.useRef<string | null>(null);

  const postToHost = React.useCallback((message: PyroSourceWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  // Adopt host slices; announce readiness once.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isPyroSourceWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      const incoming = event.data.slice.gpgpuPyroSources ?? '';
      if (incoming !== lastSentRef.current) {
        lastSentRef.current = incoming;
        setSources(parsePyroSources(incoming));
      }
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'pyro-source-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  // Tell the host when this window goes away.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'pyro-source-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — Pyro 放出源リスト';
  }, []);

  const commit = React.useCallback((next: PyroSourceDef[]) => {
    setSources(next);
    const serialized = serializePyroSources(next);
    lastSentRef.current = serialized;
    postToHost({ type: 'pyro-source-window-patch', sessionId, patch: { gpgpuPyroSources: serialized } });
  }, [postToHost, sessionId]);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'pyro-source-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  type NumericPyroSourceField = 'x' | 'y' | 'z' | 'radius' | 'densityRate' | 'emitTemp' | 'fuelFactor';
  const updateField = (index: number, field: NumericPyroSourceField, value: number) => {
    commit(sources.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  };
  const updateColliderRef = (index: number, ref: PyroSourceColliderRef) => {
    commit(sources.map((s, i) => {
      if (i !== index) return s;
      const next: PyroSourceDef = { ...s };
      if (ref === 'none') delete next.colliderRef;
      else next.colliderRef = ref;
      return next;
    }));
  };
  const addSource = () => {
    if (sources.length >= PYRO_SOURCE_LIST_MAX) return;
    commit([...sources, { ...PYRO_SOURCE_DEFAULT }]);
  };
  const removeSource = (index: number) => {
    commit(sources.filter((_, i) => i !== index));
  };

  const fields: { key: NumericPyroSourceField; label: string; step: number; geom?: boolean }[] = [
    { key: 'x', label: 'X (0-1)', step: 0.01, geom: true },
    { key: 'y', label: 'Y (0-1)', step: 0.01, geom: true },
    { key: 'z', label: 'Z (0-1)', step: 0.01, geom: true },
    { key: 'radius', label: '半径 (割合)', step: 0.01, geom: true },
    { key: 'densityRate', label: '密度レート', step: 1 },
    { key: 'emitTemp', label: '温度', step: 0.05 },
    { key: 'fuelFactor', label: '燃料係数', step: 0.05 },
  ];
  const colliderRefOptions: { value: PyroSourceColliderRef; label: string }[] = [
    { value: 'none', label: '球体（手動配置）' },
    { value: 'sdf-analytic', label: '解析 SDF コライダ共有' },
    { value: 'sdf-mesh', label: 'メッシュ SDF（ベイク距離グリッド共有）' },
    { value: 'sdf-expr', label: 'SDF 式（ベイク距離グリッド共有）' },
  ];

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-sm font-semibold">Pyro 放出源リスト</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          閉じる (Esc)
        </button>
      </div>
      <p className="text-xs text-neutral-400 mb-4">
        グリッドソルバの放出源を最大{PYRO_SOURCE_LIST_MAX}件まで置けます。位置は領域に対する割合（0〜1、Y が上）、半径はグリッド一辺に対する割合です。
        リストが空のときは従来の単一源（床の中央）が働きます。変更は本体の設定へ即時に反映されます。
      </p>
      {!connected && (
        <p className="text-xs text-amber-300 mb-4">本体との接続を待っています…</p>
      )}
      {sources.length === 0 && (
        <p className="text-xs text-neutral-400 mb-4">放出源は未登録です（従来の単一源が有効）。</p>
      )}
      <div className="flex flex-col gap-3">
        {sources.map((source, index) => {
          const ref = pyroSourceColliderRef(source);
          const usesCollider = ref !== 'none';
          return (
            <div key={index} className="rounded border border-neutral-800 bg-neutral-900 p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold">放出源 {index + 1}</span>
                <button
                  type="button"
                  onClick={() => removeSource(index)}
                  className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-red-900"
                >
                  削除
                </button>
              </div>
              <div className="mb-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-neutral-400">形状ソース（既存コライダ参照）</span>
                  <select
                    value={ref}
                    onChange={(event) => updateColliderRef(index, event.target.value as PyroSourceColliderRef)}
                    className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                  >
                    {colliderRefOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
                {usesCollider && (
                  <p className="text-[11px] text-neutral-400 mt-1">
                    位置・形状は参照先コライダから供給側で変換されます（密度・温度・燃料係数のみここで調整）。
                  </p>
                )}
              </div>
              <div className="grid grid-cols-4 gap-2">
                {fields.map((field) => {
                  const disabled = Boolean(field.geom && usesCollider);
                  return (
                    <label key={field.key} className={`flex flex-col gap-1 ${disabled ? 'opacity-40' : ''}`}>
                      <span className="text-[11px] text-neutral-400">{field.label}</span>
                      <input
                        type="number"
                        step={field.step}
                        disabled={disabled}
                        value={source[field.key]}
                        onChange={(event) => {
                          const value = Number(event.target.value);
                          if (Number.isFinite(value)) updateField(index, field.key, value);
                        }}
                        className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 disabled:cursor-not-allowed"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex gap-2 mt-4">
        <button
          type="button"
          onClick={addSource}
          disabled={sources.length >= PYRO_SOURCE_LIST_MAX}
          className="px-3 py-1.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40"
        >
          放出源を追加
        </button>
        {sources.length > 0 && (
          <button
            type="button"
            onClick={() => commit([])}
            className="px-3 py-1.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
          >
            全て消して従来の単一源に戻す
          </button>
        )}
      </div>
    </div>
  );
};
