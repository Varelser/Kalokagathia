/**
 * R6 a11y / keyboard pass (medium + low findings): pure helpers for the
 * deck shell. Everything here is DOM-free (or takes the few DOM facts it
 * needs as plain arguments) so scripts/r6-a11y-shell.test.mjs can run it
 * under plain node.
 *
 * Self-contained on purpose: the CC-1 change (lib/edgeFocus.ts —
 * shouldRaiseEdgeOnFocus / useFocusHandoff) is NOT in this tree, so
 * nothing here imports it. Where a finding overlaps CC-1 the overlap is
 * listed in REPORT.md.
 */

/** Keys the single-key shortcuts opt out of (F-11). */
const TEXT_ENTRY_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Minimal element shape used by the guards (a real HTMLElement fits). */
export interface KeyTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export const isTextEntryTarget = (target: KeyTargetLike | null | undefined): boolean => {
  if (!target) return false;
  if (target.tagName && TEXT_ENTRY_TAGS.has(target.tagName)) return true;
  return Boolean(target.isContentEditable);
};

/**
 * F-11: Space only claims play/pause when focus is on the page / canvas.
 * Previously only <button> was exempt; links, role=button/switch/tab/…,
 * and <summary> also own Space natively.
 */
export const spaceBelongsToTarget = (target: KeyTargetLike | null | undefined): boolean => {
  if (!target) return false;
  const tag = target.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
  const role = target.getAttribute?.('role');
  if (role && /^(button|switch|tab|checkbox|menuitem|menuitemcheckbox|menuitemradio|option|radio|link|slider|separator)$/.test(role)) return true;
  return false;
};

const SINGLE_KEY_STORAGE_KEY = 'kalokagathia.singleKeyShortcuts.v1';

/**
 * F-11 / WCAG 2.1.4: single-character shortcuts can be turned off.
 * Default is ON (current behaviour unchanged). Stored value 'off'
 * disables Space / [ / ] / F / B / H. A settings-page toggle is a
 * judgment item in REPORT.md; until then the key can be set by hand.
 */
export const singleKeyShortcutsEnabled = (storage?: Pick<Storage, 'getItem'> | null): boolean => {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    return s?.getItem(SINGLE_KEY_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
};
export const SINGLE_KEY_SHORTCUTS_STORAGE_KEY = SINGLE_KEY_STORAGE_KEY;

export interface EscapeEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | KeyTargetLike | null;
}

/**
 * F-05: should the window-level Esc run "close all edges" (which also
 * releases + persists every pin)? Not when the Esc already belongs to
 * someone else: a text-entry field, an already-handled event, an open
 * palette (it closes itself), or cinema mode (Esc only leaves cinema).
 */
export const shouldCloseAllEdgesOnEscape = (
  event: EscapeEventLike,
  ctx: { paletteOpen: boolean; cinema: boolean },
): boolean => {
  if (event.key !== 'Escape') return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.defaultPrevented) return false;
  if (isTextEntryTarget(event.target as KeyTargetLike | null | undefined)) return false;
  if (ctx.paletteOpen) return false;
  if (ctx.cinema) return false;
  return true;
};

/**
 * F-11: H toggles cinema. Held key must not flip it repeatedly, and an
 * event somebody already handled is left alone.
 */
export const shouldToggleCinemaOnH = (event: { repeat?: boolean; defaultPrevented?: boolean }): boolean =>
  !event.repeat && !event.defaultPrevented;

/**
 * F-04: the pointer-driven fold of the hover-opened sheet must not fire
 * while keyboard focus is inside the sheet.
 */
export const shouldFoldSheetOnPointer = (focusInsideSheet: boolean): boolean => !focusInsideSheet;

/**
 * F-04: blur-capture release of an edge. relatedTarget === null with the
 * window itself losing focus (Alt-Tab) is not the user leaving the edge.
 */
export const shouldReleaseEdgeOnBlur = (args: {
  relatedTargetInsideEdge: boolean;
  documentHasFocus: boolean;
}): boolean => !args.relatedTargetInsideEdge && args.documentHasFocus;

/**
 * F-03: after a panel opens, move focus into it only when the user is
 * operating by keyboard (the activating control matches :focus-visible)
 * and that control lives inside the deck. Pointer / hover opens never
 * steal focus.
 */
export const shouldMoveFocusIntoOpenedPanel = (args: {
  activeIsFocusVisible: boolean;
  activeInsideDeck: boolean;
  alreadyInsidePanel: boolean;
}): boolean => args.activeIsFocusVisible && args.activeInsideDeck && !args.alreadyInsidePanel;

/** F-07: roving-tabindex / arrow-key navigation for tablists. */
export const nextTabIndex = (key: string, current: number, count: number): number | null => {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
};

/** F-12: keyboard resize of the sheet height (vh units). */
export const nextSheetHeightVh = (
  key: string,
  shiftKey: boolean,
  currentVh: number,
  minVh: number,
  maxVh: number,
): number | null => {
  const step = shiftKey ? 5 : 1;
  // NaN defence (taken over from U1's nextSheetHeightFromKey): a
  // non-finite current height falls back to the minimum as the base.
  const base = Number.isFinite(currentVh) ? currentVh : minVh;
  let next: number;
  switch (key) {
    case 'ArrowUp':
    case 'ArrowRight':
      next = base + step;
      break;
    case 'ArrowDown':
    case 'ArrowLeft':
      next = base - step;
      break;
    case 'Home':
      next = minVh;
      break;
    case 'End':
      next = maxVh;
      break;
    default:
      return null;
  }
  return Math.round(Math.min(maxVh, Math.max(minVh, next)) * 10) / 10;
};

/** F-15: progressbar numbers, clamped, safe against total = 0. */
export const progressAria = (done: number, total: number): { min: number; max: number; now: number } => {
  const max = total > 0 ? total : 0;
  const now = max > 0 ? Math.min(max, Math.max(0, done)) : 0;
  return { min: 0, max, now };
};

/**
 * DOM helper (browser only): is keyboard focus (:focus-visible) inside
 * `root`? Pointer clicks on buttons do not count; the fallback when
 * :focus-visible is unsupported is "any focus inside".
 */
export const focusVisibleWithin = (root: Element | null | undefined): boolean => {
  if (!root || typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || active === document.body || !root.contains(active)) return false;
  try {
    return active.matches(':focus-visible');
  } catch {
    return true;
  }
};
