import { parseShapeAuthoring } from './gpgpuShapeAuthoring';
import { parseShapeStack } from './gpgpuShapeStack';

/**
 * Shape authoring window (SHAPE-AUTHOR stage 1): the
 * operation-sequence authoring surface is a large surface,
 * so per the shell rules it is authored in its own window
 * instead of being crammed into the control panel, which
 * keeps only a summary row.
 *
 * The mechanism follows the established window discipline
 * (lib/scriptBakeWindow.ts, lib/curveAssetWindow.ts):
 *   - the popup is the same app, routed by a URL parameter
 *     (?appMode=shape-author, see AppModeGate);
 *   - host and window talk over postMessage with a session
 *     id and origin checks on both sides;
 *   - the popup never owns the config: the host stays the
 *     single source of truth. The window edits the one
 *     gpgpuShapeAuthoring key and sends its writes back as
 *     a patch; the host validates the merged value through
 *     the authoring grammar and echoes the standing value.
 *
 * Two keys are window-writable: the operation sequence and
 * (SHAPE-STACK-WIRE) the shape stack description.
 */

export const SHAPE_AUTHOR_WINDOW_MODE_PARAM = 'appMode';
export const SHAPE_AUTHOR_WINDOW_MODE_VALUE = 'shape-author';
export const SHAPE_AUTHOR_WINDOW_SESSION_PARAM = 'shapeAuthorBridgeSession';
export const SHAPE_AUTHOR_WINDOW_NAME = 'kalokagathia-shape-author';

export interface ShapeAuthorWindowSlice {
  gpgpuShapeAuthoring: string;
  gpgpuShapeStack: string;
}

export type ShapeAuthorWindowPatch = Partial<Pick<ShapeAuthorWindowSlice, 'gpgpuShapeAuthoring' | 'gpgpuShapeStack'>>;

export function buildShapeAuthorWindowSlice(config: ShapeAuthorWindowSlice): ShapeAuthorWindowSlice {
  return { gpgpuShapeAuthoring: config.gpgpuShapeAuthoring, gpgpuShapeStack: config.gpgpuShapeStack };
}

/** Keep only the writable key from an incoming patch, and
 *  only when the value parses as a usable authoring entity
 *  (issues are acceptable — parse drops the unusable steps;
 *  unparseable text is refused). */
export function pickShapeAuthorWindowPatch(patch: ShapeAuthorWindowPatch): ShapeAuthorWindowPatch {
  const out: ShapeAuthorWindowPatch = {};
  if (typeof patch.gpgpuShapeAuthoring === 'string') {
    const { issues } = parseShapeAuthoring(patch.gpgpuShapeAuthoring);
    const refused = issues.some((issue) => issue.includes('not valid JSON') || issue.includes('no steps array') || issue.includes('size cap'));
    if (!refused) out.gpgpuShapeAuthoring = patch.gpgpuShapeAuthoring;
  }
  if (typeof patch.gpgpuShapeStack === 'string') {
    // The stack key is writable as '' (cleared) or as a
    // description the stack grammar can parse; anything else
    // is refused, like an unparseable authoring entity.
    if (patch.gpgpuShapeStack === '' || parseShapeStack(patch.gpgpuShapeStack)) {
      out.gpgpuShapeStack = patch.gpgpuShapeStack;
    }
  }
  return out;
}

export type ShapeAuthorWindowHostMessage =
  | { type: 'shape-author-window-connect'; sessionId: string; slice: ShapeAuthorWindowSlice }
  | { type: 'shape-author-window-slice'; sessionId: string; slice: ShapeAuthorWindowSlice };

export type ShapeAuthorWindowClientMessage =
  | { type: 'shape-author-window-ready'; sessionId: string }
  | { type: 'shape-author-window-patch'; sessionId: string; patch: ShapeAuthorWindowPatch }
  | { type: 'shape-author-window-closed'; sessionId: string };

export function isShapeAuthorWindowHostMessage(value: unknown): value is ShapeAuthorWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('shape-author-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'shape-author-window-connect' || v.type === 'shape-author-window-slice');
}

export function isShapeAuthorWindowClientMessage(value: unknown): value is ShapeAuthorWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith('shape-author-window-')
    && typeof v.sessionId === 'string'
    && (v.type === 'shape-author-window-ready'
      || v.type === 'shape-author-window-patch'
      || v.type === 'shape-author-window-closed');
}

export function createShapeAuthorWindowSessionId() {
  return `shape-author-window-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildShapeAuthorWindowUrl(baseHref: string, sessionId: string) {
  const url = new URL(baseHref);
  url.searchParams.set(SHAPE_AUTHOR_WINDOW_MODE_PARAM, SHAPE_AUTHOR_WINDOW_MODE_VALUE);
  url.searchParams.set(SHAPE_AUTHOR_WINDOW_SESSION_PARAM, sessionId);
  return url.toString();
}

export function shapeAuthorWindowFeatures() {
  return 'popup=yes,width=880,height=760,resizable=yes,scrollbars=yes';
}
