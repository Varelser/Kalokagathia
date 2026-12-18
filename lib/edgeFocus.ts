// R6 F-01 / F-02 (accessibility): focus rules for the hover-opened deck edges.
//
// F-01: a collapsed ("stowed") edge strip holds the only focusable control
//   (top-expand / rail-expand / shelf-open). If *focusing* that control opens
//   the edge, the strip is swapped for the expanded variant and the focused
//   button is unmounted, so focus falls to <body>. Focus on a stowed strip
//   therefore must not raise the edge; the button's own click (Enter/Space)
//   opens it instead.
// F-02: when a region's focused control unmounts (edge fold, sheet close,
//   settings close, strip -> expanded swap) focus must be handed to a stable
//   neighbouring control instead of silently dropping to <body>.
import * as React from 'react';

export const STOWED_EDGE_CLASS = 'mg-edge-stowed';

/** Edges whose collapsed form is a one-control strip that is replaced on open. */
const STRIP_EDGES = new Set(['header', 'rail', 'shelf']);

type ClosestLike = { closest?: (selector: string) => unknown } | null | undefined;

/** F-01: should a focus event on `target` inside `edge` raise the edge's hover-open? */
export function shouldRaiseEdgeOnFocus(edge: string, target: ClosestLike): boolean {
  if (!STRIP_EDGES.has(edge)) return true;
  if (!target || typeof target.closest !== 'function') return true;
  return target.closest(`.${STOWED_EDGE_CLASS}`) == null;
}

type DocLike = {
  activeElement: unknown;
  body: unknown;
  querySelector: (selector: string) => { focus: (opts?: { preventScroll?: boolean }) => void } | null;
};

/** True when focus is on nothing (null) or has fallen back to <body>. */
export function isFocusLost(doc: Pick<DocLike, 'activeElement' | 'body'>): boolean {
  return doc.activeElement == null || doc.activeElement === doc.body;
}

/** F-02: move focus to `[data-testid=testid]` only if focus was lost. Returns whether it moved. */
export function handOffFocusIfLost(doc: DocLike, testid: string | null): boolean {
  if (!testid || !isFocusLost(doc)) return false;
  const el = doc.querySelector(`[data-testid="${testid}"]`);
  if (!el) return false;
  el.focus({ preventScroll: true });
  return true;
}

/**
 * F-02 hook. Remembers whether the last focus move landed inside `regionSelector`
 * (a pointer press clears that, so mouse users are never re-focused), and when
 * `visible` flips, hands focus to `onShowTestid` / `onHideTestid` if the
 * region's own control vanished and focus fell to <body>.
 */
export function useFocusHandoff(
  visible: boolean,
  regionSelector: string,
  onShowTestid: string | null,
  onHideTestid: string | null,
): void {
  const inRegionRef = React.useRef(false);
  const prevVisibleRef = React.useRef(visible);
  React.useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as ClosestLike;
      inRegionRef.current = !!t && typeof t.closest === 'function' && t.closest(regionSelector) != null;
    };
    const onPointerDown = () => { inRegionRef.current = false; };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [regionSelector]);
  React.useEffect(() => {
    if (prevVisibleRef.current === visible) return;
    prevVisibleRef.current = visible;
    if (!inRegionRef.current) return;
    if (handOffFocusIfLost(document as unknown as DocLike, visible ? onShowTestid : onHideTestid)) {
      inRegionRef.current = true;
    }
  }, [visible, onShowTestid, onHideTestid]);
}
