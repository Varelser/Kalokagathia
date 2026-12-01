import React from 'react';
import { StandaloneSynthWindow } from './StandaloneSynthWindow';
import { PipelineGraphWindow } from './PipelineGraphWindow';
import { PyroSourcesWindow } from './PyroSourcesWindow';
import { PIPELINE_WINDOW_MODE_VALUE } from '../lib/pipelineGraphWindow';
import { PYRO_SOURCE_WINDOW_MODE_VALUE } from '../lib/pyroSourceWindow';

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
  return <>{children}</>;
};
