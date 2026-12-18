import React from 'react';
import type { Layer2Type, ParticleConfig } from '../types';
import {
  NODE_GRAPH_WINDOW_NAME,
  buildNodeGraphWindowSlice,
  buildNodeGraphWindowUrl,
  createNodeGraphWindowSessionId,
  isNodeGraphWindowClientMessage,
  loadNodeGraphWindowGeometry,
  nodeGraphWindowFeatures,
  pickNodeGraphWindowPatch,
  type NodeGraphMotionArrayKey,
  type NodeGraphWindowHostMessage,
} from '../lib/nodeGraphWindow';

/**
 * Host side of the node graph window (lib/nodeGraphWindow.ts).
 *
 * Mounted once in ControlPanel, not in GraphSection: the
 * Play tab (and with it GraphSection) unmounts when the user
 * switches tabs or folds the sheet, but the separate window
 * must keep editing the real config meanwhile. GraphSection
 * reads the open state and the open/focus/close actions from
 * NodeGraphWindowHostContext.
 *
 * Patches from the window go through the host's own
 * updateConfig / updateMotionArray, so the public-library
 * guard and the layer locks apply exactly as for an edit in
 * the panel. Closing the window only clears the open flag:
 * nothing in the host config is touched.
 */

export interface NodeGraphWindowHost {
  open: boolean;
  /** Last user-facing note ('opened' / 'blocked'), or null. */
  notice: 'opened' | 'blocked' | null;
  openWindow: () => void;
  focusWindow: () => void;
  closeWindow: () => void;
}

export const NodeGraphWindowHostContext = React.createContext<NodeGraphWindowHost | null>(null);

export function useNodeGraphWindowHostContext(): NodeGraphWindowHost | null {
  return React.useContext(NodeGraphWindowHostContext);
}

interface UseNodeGraphWindowHostArgs {
  config: ParticleConfig;
  isPublicLibrary: boolean;
  updateConfig: <K extends keyof ParticleConfig>(key: K, value: ParticleConfig[K]) => void;
  updateMotionArray: (layer: NodeGraphMotionArrayKey, index: number, value: Layer2Type) => void;
}

export function useNodeGraphWindowHost({
  config,
  isPublicLibrary,
  updateConfig,
  updateMotionArray,
}: UseNodeGraphWindowHostArgs): NodeGraphWindowHost {
  const [open, setOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<NodeGraphWindowHost['notice']>(null);
  const popupRef = React.useRef<Window | null>(null);
  const sessionRef = React.useRef<string | null>(null);
  const configRef = React.useRef(config);
  configRef.current = config;
  const isPublicLibraryRef = React.useRef(isPublicLibrary);
  isPublicLibraryRef.current = isPublicLibrary;
  const updateConfigRef = React.useRef(updateConfig);
  updateConfigRef.current = updateConfig;
  const updateMotionArrayRef = React.useRef(updateMotionArray);
  updateMotionArrayRef.current = updateMotionArray;

  const post = React.useCallback((message: NodeGraphWindowHostMessage) => {
    const popup = popupRef.current;
    if (!popup || popup.closed || typeof window === 'undefined') return false;
    popup.postMessage(message, window.location.origin);
    return true;
  }, []);

  // Window -> host.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isNodeGraphWindowClientMessage(event.data)) return;
      const sessionId = sessionRef.current;
      if (!sessionId || event.data.sessionId !== sessionId) return;
      switch (event.data.type) {
        case 'node-graph-window-ready':
          post({
            type: 'node-graph-window-connect',
            sessionId,
            slice: buildNodeGraphWindowSlice(configRef.current),
            isPublicLibrary: isPublicLibraryRef.current,
          });
          break;
        case 'node-graph-window-patch': {
          const patch = pickNodeGraphWindowPatch(event.data.patch);
          const write = updateConfigRef.current as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
          for (const key of Object.keys(patch) as (keyof ParticleConfig)[]) {
            write(key, patch[key] as ParticleConfig[keyof ParticleConfig]);
          }
          break;
        }
        case 'node-graph-window-motion-array':
          updateMotionArrayRef.current(event.data.key, event.data.index, event.data.value);
          break;
        case 'node-graph-window-closed':
          setOpen(false);
          break;
        default:
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [post]);

  // Host -> window: echo the slice whenever it (or the
  // public-library flag) changes while the window is open.
  const sliceJson = React.useMemo(
    () => JSON.stringify(buildNodeGraphWindowSlice(config)),
    [config],
  );
  const lastEchoRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!open) return;
    const sessionId = sessionRef.current;
    if (!sessionId) return;
    const echoKey = `${isPublicLibrary ? 1 : 0}:${sliceJson}`;
    if (lastEchoRef.current === echoKey) return;
    lastEchoRef.current = echoKey;
    post({
      type: 'node-graph-window-slice',
      sessionId,
      slice: buildNodeGraphWindowSlice(configRef.current),
      isPublicLibrary,
    });
  }, [open, sliceJson, isPublicLibrary, post]);

  // Notice when the user closes the window themselves
  // (beforeunload is not guaranteed to deliver).
  React.useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (popupRef.current?.closed) setOpen(false);
    }, 600);
    return () => window.clearInterval(timer);
  }, [open]);

  // If the host itself goes away (main page reload / close),
  // the window cannot be driven any more: close it.
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => {
      const popup = popupRef.current;
      if (popup && !popup.closed) popup.close();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  const openWindow = React.useCallback(() => {
    if (typeof window === 'undefined') return;
    const existing = popupRef.current;
    if (existing && !existing.closed) {
      existing.focus();
      return;
    }
    const sessionId = sessionRef.current ?? createNodeGraphWindowSessionId();
    sessionRef.current = sessionId;
    const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
    const avail = {
      left: screen.availLeft ?? 0,
      top: screen.availTop ?? 0,
      width: screen.availWidth || screen.width,
      height: screen.availHeight || screen.height,
    };
    const popup = window.open(
      buildNodeGraphWindowUrl(window.location.href, sessionId),
      NODE_GRAPH_WINDOW_NAME,
      nodeGraphWindowFeatures(avail, loadNodeGraphWindowGeometry(window.localStorage)),
    );
    if (!popup) {
      setNotice('blocked');
      return;
    }
    popupRef.current = popup;
    lastEchoRef.current = null;
    setOpen(true);
    setNotice('opened');
    popup.focus();
  }, []);

  const focusWindow = React.useCallback(() => {
    popupRef.current?.focus();
  }, []);

  const closeWindow = React.useCallback(() => {
    popupRef.current?.close();
    setOpen(false);
  }, []);

  return React.useMemo(
    () => ({ open, notice, openWindow, focusWindow, closeWindow }),
    [open, notice, openWindow, focusWindow, closeWindow],
  );
}
