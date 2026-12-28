/**
 * Unit #482 (H-1): the preset shelf's Home field visibility switch.
 *
 * The Home field (components/controlPanelChrome.tsx,
 * ControlPanelHomeField) is an opt-in, text-only index of the Play
 * tab's sections, shown under the shelf's heading row. Its switch
 * lives on the settings page's 環境 S1 pane (案甲, brief
 * brief-482-h1-home-field-20261223 §2-5) and the value is browser
 * storage only — a UI preference, not a config key (new config keys:
 * 0), never written into presets, workspaces or project files.
 *
 * One small localStorage key, `kalokagathia.homeField.v1`, holding
 * the short string 'on' / 'off' (the D-09 naming form used by
 * lib/uiAppearance.ts). Every failure mode reads as OFF: no stored
 * value, an unrecognised value, and storage itself throwing
 * (private mode, disabled storage) all keep the field hidden, so
 * the shelf renders exactly as before this unit.
 *
 * The settings page and the shelf are separate components, so a
 * write also fires a same-window event; useHomeFieldEnabled
 * subscribes to it (and to the cross-tab 'storage' event) so both
 * surfaces agree without a reload.
 */
import React from 'react';

export const HOME_FIELD_STORAGE_KEY = 'kalokagathia.homeField.v1';

const HOME_FIELD_CHANGED_EVENT = 'kalokagathia:home-field-changed';

/** Reads the switch. Anything but the stored 'on' is off. */
export function loadHomeFieldEnabled(): boolean {
  try {
    return localStorage.getItem(HOME_FIELD_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Stores the switch and notifies in-window subscribers. A storage
 *  failure is silent by design: the field simply stays off (or the
 *  in-session event still applies the change for this session). */
export function saveHomeFieldEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(HOME_FIELD_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    /* storage unavailable */
  }
  try {
    window.dispatchEvent(new CustomEvent(HOME_FIELD_CHANGED_EVENT));
  } catch {
    /* no window (tests / server render): nothing to notify */
  }
}

/** React view of the switch, kept current across the settings page,
 *  the shelf, and other tabs of the same browser. */
export function useHomeFieldEnabled(): boolean {
  const [enabled, setEnabled] = React.useState<boolean>(() => loadHomeFieldEnabled());
  React.useEffect(() => {
    const sync = () => setEnabled(loadHomeFieldEnabled());
    window.addEventListener(HOME_FIELD_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(HOME_FIELD_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return enabled;
}
