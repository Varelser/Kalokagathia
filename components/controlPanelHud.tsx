import React from 'react';
import {
  getHudMessage,
  subscribeHud,
  HUD_PRESET_TIMEOUT_MS,
  HUD_VALUE_TIMEOUT_MS,
  type HudMessage,
} from '../lib/hudState';

/**
 * UI shell stage 4 (2026-12-02): the auto-dismiss HUD, mounted by
 * AppRootLayout inside the scene cell so it tracks the scene area as
 * the edges open and close. Two channels, mirroring the confirmed
 * shell prototype:
 *
 * - value channel (bottom-left): zoom percentages and slider /
 *   macro operation values. Shows while operating and fades 700ms
 *   after the last operation.
 * - preset channel (top-center toast): the applied preset's name
 *   (plus lineage / family when known). Fades after 1600ms.
 *
 * Display only: the layer is pointer-events:none end to end, so it
 * can never intercept a drag, wheel or click meant for the scene
 * (stage-4 acceptance: HUD が描画の操作を妨げない). It is also
 * aria-hidden — every value it echoes has its own persistent
 * readout on the control that produced it, and a live region would
 * spam assistive tech at drag rates. Cinema mode hides it entirely
 * (styles.css, .mg-cinema .mg-hud-layer).
 */
export const ControlPanelHud: React.FC = () => {
  const [valueMessage, setValueMessage] = React.useState<HudMessage | null>(null);
  const [presetMessage, setPresetMessage] = React.useState<HudMessage | null>(null);
  const [valueVisible, setValueVisible] = React.useState(false);
  const [presetVisible, setPresetVisible] = React.useState(false);
  const valueTimer = React.useRef<number | undefined>(undefined);
  const presetTimer = React.useRef<number | undefined>(undefined);

  React.useEffect(() => subscribeHud(() => {
    const message = getHudMessage();
    if (!message) return;
    if (message.kind === 'preset') {
      setPresetMessage(message);
      setPresetVisible(true);
      window.clearTimeout(presetTimer.current);
      presetTimer.current = window.setTimeout(() => setPresetVisible(false), HUD_PRESET_TIMEOUT_MS);
    } else {
      setValueMessage(message);
      setValueVisible(true);
      window.clearTimeout(valueTimer.current);
      valueTimer.current = window.setTimeout(() => setValueVisible(false), HUD_VALUE_TIMEOUT_MS);
    }
  }), []);

  React.useEffect(() => () => {
    window.clearTimeout(valueTimer.current);
    window.clearTimeout(presetTimer.current);
  }, []);

  return (
    <div className="mg-hud-layer" aria-hidden="true">
      <div
        data-testid="shell-hud-toast"
        data-hud-visible={presetVisible ? 'true' : 'false'}
        className={`mg-hud-toast${presetVisible ? ' mg-hud-show' : ''}`}
      >
        <div className="mg-hud-toast-name">{presetMessage?.value ?? ''}</div>
        {presetMessage?.sub && <div className="mg-hud-toast-sub">{presetMessage.sub}</div>}
      </div>
      <div
        data-testid="shell-hud"
        data-hud-visible={valueVisible ? 'true' : 'false'}
        className={`mg-hud-value-wrap${valueVisible ? ' mg-hud-show' : ''}`}
      >
        <div className="mg-hud-value">{valueMessage?.value ?? ''}</div>
        <div className="mg-hud-label">{valueMessage?.label ?? ''}</div>
      </div>
    </div>
  );
};
