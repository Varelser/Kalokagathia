import React from 'react';
import { PIPELINE_WINDOW_MODE_VALUE } from '../lib/pipelineGraphWindow';
import { NODE_GRAPH_WINDOW_MODE_VALUE } from '../lib/nodeGraphWindow';
import { PYRO_SOURCE_WINDOW_MODE_VALUE } from '../lib/pyroSourceWindow';
import { CURVE_ASSET_WINDOW_MODE_VALUE } from '../lib/curveAssetWindow';
import { SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE } from '../lib/shapeGraphAssetWindow';
import { NODE_COLOR_WINDOW_MODE_VALUE } from '../lib/nodeColorWindow';
import { SCRIPT_BAKE_WINDOW_MODE_VALUE } from '../lib/scriptBakeWindow';
import { SHAPE_AUTHOR_WINDOW_MODE_VALUE } from '../lib/shapeAuthorWindow';
import { AGE_CURVE_WINDOW_MODE_VALUE } from '../lib/ageCurveWindow';
import { EXTENSION_WINDOW_MODE_VALUE } from '../lib/extensionWindow';
import { PBR_LIGHT_WINDOW_MODE_VALUE } from '../lib/pbrLightWindow';

/**
 * C5 bundle split (stage3): the standalone window components below are
 * only ever rendered when this gate matches a window-mode URL parameter
 * (they are separate editor windows, never part of the main app's first
 * render — the default path renders `children` untouched). They are
 * therefore loaded lazily, the same pattern App.tsx already uses for
 * the embed / kiosk / stream mode players (Phase DK step C).
 *
 * Failure handling: if a window chunk cannot be loaded (network loss,
 * stale deployment), the dynamic import rejects and the lazy factory
 * resolves to a small fallback window instead — an explanatory panel
 * with a reload button — so a failed window load never takes down the
 * app or leaves a blank crash. The main app path is unaffected either
 * way: it never triggers these imports.
 */
const WindowLoadFallback: React.FC<{ name: string }> = ({ name }) => (
  <div
    style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: '#0a0a0f',
      color: '#e5e5e5',
      fontFamily: 'system-ui, sans-serif',
      padding: 24,
      boxSizing: 'border-box',
    }}
  >
    <div style={{ maxWidth: 420, textAlign: 'center' }}>
      <p style={{ fontSize: 14, lineHeight: 1.7, margin: '0 0 16px' }}>
        {name} ウィンドウの読み込みに失敗しました。ネットワーク接続を確認して、再読み込みしてください。
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          background: '#26262e',
          color: '#fff',
          border: '1px solid rgba(255,255,255,0.25)',
          borderRadius: 6,
          padding: '8px 20px',
          fontSize: 13,
          cursor: 'pointer',
        }}
      >
        再読み込み
      </button>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyWindowComponent = React.ComponentType<any>;

function lazyWindow(
  name: string,
  load: () => Promise<{ default: AnyWindowComponent }>,
): React.LazyExoticComponent<AnyWindowComponent> {
  return React.lazy(() =>
    load().catch(() => ({
      default: (() => <WindowLoadFallback name={name} />) as AnyWindowComponent,
    })),
  );
}

const StandaloneSynthWindow = lazyWindow('Standalone Synth', () =>
  import('./StandaloneSynthWindow').then((m) => ({ default: m.StandaloneSynthWindow })),
);
const PipelineGraphWindow = lazyWindow('Pipeline Graph', () =>
  import('./PipelineGraphWindow').then((m) => ({ default: m.PipelineGraphWindow })),
);
const NodeGraphWindow = lazyWindow('Node Graph', () =>
  import('./NodeGraphWindow').then((m) => ({ default: m.NodeGraphWindow })),
);
const PyroSourcesWindow = lazyWindow('Pyro Sources', () =>
  import('./PyroSourcesWindow').then((m) => ({ default: m.PyroSourcesWindow })),
);
const CurveAssetsWindow = lazyWindow('Curve Assets', () =>
  import('./CurveAssetsWindow').then((m) => ({ default: m.CurveAssetsWindow })),
);
const ShapeGraphAssetsWindow = lazyWindow('Shape Graph Assets', () =>
  import('./ShapeGraphAssetsWindow').then((m) => ({ default: m.ShapeGraphAssetsWindow })),
);
const NodeColorWindow = lazyWindow('Node Color', () =>
  import('./NodeColorWindow').then((m) => ({ default: m.NodeColorWindow })),
);
const ScriptBakeWindow = lazyWindow('Script Bake', () =>
  import('./ScriptBakeWindow').then((m) => ({ default: m.ScriptBakeWindow })),
);
const ShapeAuthorWindow = lazyWindow('Shape Author', () =>
  import('./ShapeAuthorWindow').then((m) => ({ default: m.ShapeAuthorWindow })),
);
const AgeCurveWindow = lazyWindow('Age Curve', () =>
  import('./AgeCurveWindow').then((m) => ({ default: m.AgeCurveWindow })),
);
const ExtensionWindow = lazyWindow('Extension', () =>
  import('./ExtensionWindow').then((m) => ({ default: m.ExtensionWindow })),
);
const PbrLightsWindow = lazyWindow('PBR Lights', () =>
  import('./PbrLightsWindow').then((m) => ({ default: m.PbrLightsWindow })),
);

type AppModeGateProps = React.PropsWithChildren<{
  appModeParam: string;
  appModeValue: string;
}>;

export const AppModeGate: React.FC<AppModeGateProps> = ({ appModeParam, appModeValue, children }) => {
  const appMode = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get(appModeParam)
    : null;
  if (appMode === appModeValue) {
    return (
      <React.Suspense fallback={null}>
        <StandaloneSynthWindow />
      </React.Suspense>
    );
  }
  if (appMode === PIPELINE_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <PipelineGraphWindow />
      </React.Suspense>
    );
  }
  if (appMode === NODE_GRAPH_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <NodeGraphWindow />
      </React.Suspense>
    );
  }
  if (appMode === PYRO_SOURCE_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <PyroSourcesWindow />
      </React.Suspense>
    );
  }
  if (appMode === CURVE_ASSET_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <CurveAssetsWindow />
      </React.Suspense>
    );
  }
  if (appMode === SHAPE_GRAPH_ASSET_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <ShapeGraphAssetsWindow />
      </React.Suspense>
    );
  }
  if (appMode === NODE_COLOR_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <NodeColorWindow />
      </React.Suspense>
    );
  }
  if (appMode === SCRIPT_BAKE_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <ScriptBakeWindow />
      </React.Suspense>
    );
  }
  if (appMode === SHAPE_AUTHOR_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <ShapeAuthorWindow />
      </React.Suspense>
    );
  }
  if (appMode === AGE_CURVE_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <AgeCurveWindow />
      </React.Suspense>
    );
  }
  if (appMode === EXTENSION_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <ExtensionWindow />
      </React.Suspense>
    );
  }
  if (appMode === PBR_LIGHT_WINDOW_MODE_VALUE) {
    return (
      <React.Suspense fallback={null}>
        <PbrLightsWindow />
      </React.Suspense>
    );
  }
  return <>{children}</>;
};
