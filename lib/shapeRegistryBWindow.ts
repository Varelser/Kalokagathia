import type {
  ShapeRegistryBAccounting,
  ShapeRegistryBEntityInfo,
  ShapeRegistryBStore,
} from './shapeRegistryBStore';
/**
 * Shape registry B window contract (SHAPE-REGISTRY-B, #441,
 * candidate 1): registry B's dedicated storage and capacity
 * accounting are hosted in registry A's management window
 * (lib/shapeGraphAssetWindow.ts), following the same bridge
 * discipline — the popup is the same app, host and window
 * talk over postMessage with a session id, and the window
 * never owns the data.
 *
 * The separation from A is the point of candidate 1:
 *   - this contract carries only B's accounting summary and
 *     entity listing (read-only projections of
 *     lib/shapeRegistryBStore.ts). A's recipe slice and
 *     patch surface are not extended, and B payloads never
 *     travel through A's patch channel;
 *   - B writes go through the store on the host side, so a
 *     full or failing B store can only ever produce a held
 *     result in the store — it cannot block or corrupt A's
 *     recipe surface;
 *   - the only client-to-host message is a refresh request.
 *
 * Inactive by default: nothing routes these messages yet.
 * Wiring them into the A window surface (and the browser
 * verification of the cohabitation) is the successor unit's
 * part; this unit fixes the contract and the store rules.
 */
export const SHAPE_REGISTRY_B_WINDOW_MESSAGE_PREFIX = 'shape-registry-b-';

export function buildShapeRegistryBWindowAccounting(store: ShapeRegistryBStore): ShapeRegistryBAccounting {
  return store.accounting();
}

export function buildShapeRegistryBWindowEntries(store: ShapeRegistryBStore): ShapeRegistryBEntityInfo[] {
  return store.listEntities();
}

export type ShapeRegistryBWindowHostMessage =
  | {
      type: 'shape-registry-b-summary';
      sessionId: string;
      accounting: ShapeRegistryBAccounting;
      entities: ShapeRegistryBEntityInfo[];
    };

export type ShapeRegistryBWindowClientMessage =
  | { type: 'shape-registry-b-refresh'; sessionId: string };

export function isShapeRegistryBWindowHostMessage(value: unknown): value is ShapeRegistryBWindowHostMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith(SHAPE_REGISTRY_B_WINDOW_MESSAGE_PREFIX)
    && typeof v.sessionId === 'string'
    && v.type === 'shape-registry-b-summary';
}

export function isShapeRegistryBWindowClientMessage(value: unknown): value is ShapeRegistryBWindowClientMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { type?: unknown; sessionId?: unknown };
  return typeof v.type === 'string'
    && v.type.startsWith(SHAPE_REGISTRY_B_WINDOW_MESSAGE_PREFIX)
    && typeof v.sessionId === 'string'
    && v.type === 'shape-registry-b-refresh';
}
