import React from 'react';
import { StandaloneSynthWindow } from './StandaloneSynthWindow';
import { PipelineGraphWindow } from './PipelineGraphWindow';
import { PyroSourcesWindow } from './PyroSourcesWindow';
import { CurveAssetsWindow } from './CurveAssetsWindow';
import { NodeColorWindow } from './NodeColorWindow';
import { ScriptBakeWindow } from './ScriptBakeWindow';
import { ShapeAuthorWindow } from './ShapeAuthorWindow';
import { AgeCurveWindow } from './AgeCurveWindow';
import { ExtensionWindow } from './ExtensionWindow';
import { PIPELINE_WINDOW_MODE_VALUE } from '../lib/pipelineGraphWindow';
import { PYRO_SOURCE_WINDOW_MODE_VALUE } from '../lib/pyroSourceWindow';
import { CURVE_ASSET_WINDOW_MODE_VALUE } from '../lib/curveAssetWindow';
import { NODE_COLOR_WINDOW_MODE_VALUE } from '../lib/nodeColorWindow';
import { SCRIPT_BAKE_WINDOW_MODE_VALUE } from '../lib/scriptBakeWindow';
import { SHAPE_AUTHOR_WINDOW_MODE_VALUE } from '../lib/shapeAuthorWindow';
import { AGE_CURVE_WINDOW_MODE_VALUE } from '../lib/ageCurveWindow';
import { EXTENSION_WINDOW_MODE_VALUE } from '../lib/extensionWindow';

type AppModeGateProps = React.PropsWithChildren<{
  appModeParam: string;
  appModeValue: string;
}>;

export const AppModeGate: React.FC<AppModeGateProps> = ({ appModeParam, appModeValue, children }) => {
  const appMode = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get(appModeParam)
    : null;
  if (appMode === appModeValue) {
    return <StandaloneSynthWindow />;
  }
  if (appMode === PIPELINE_WINDOW_MODE_VALUE) {
    return <PipelineGraphWindow />;
  }
  if (appMode === PYRO_SOURCE_WINDOW_MODE_VALUE) {
    return <PyroSourcesWindow />;
  }
  if (appMode === CURVE_ASSET_WINDOW_MODE_VALUE) {
    return <CurveAssetsWindow />;
  }
  if (appMode === NODE_COLOR_WINDOW_MODE_VALUE) {
    return <NodeColorWindow />;
  }
  if (appMode === SCRIPT_BAKE_WINDOW_MODE_VALUE) {
    return <ScriptBakeWindow />;
  }
  if (appMode === SHAPE_AUTHOR_WINDOW_MODE_VALUE) {
    return <ShapeAuthorWindow />;
  }
  if (appMode === AGE_CURVE_WINDOW_MODE_VALUE) {
    return <AgeCurveWindow />;
  }
  if (appMode === EXTENSION_WINDOW_MODE_VALUE) {
    return <ExtensionWindow />;
  }
  return <>{children}</>;
};
