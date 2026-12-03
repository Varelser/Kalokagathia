import React from 'react';
import { publishHud } from '../lib/hudState';

export const Slider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step, onChange }) => {
  // D-06 idea 6: direct numeric entry + fine adjustment on the
  // standard slider part, so every row (panel tabs and the settings
  // page alike, all on the same updateConfig path) gains both.
  // - Clicking the value readout turns it into a text field:
  //   Enter / blur commits, Esc cancels. A committed value is
  //   clamped to [min, max] and the clamping is SAID, not silent
  //   (a short note appears under the label row). Unparseable input
  //   reverts and says so.
  // - Arrow keys keep the native step behaviour; Shift+Arrow moves
  //   by step/10 (the fine刻み). The same arrows work inside the
  //   text field.
  // No new keys: edits write the existing config key via onChange.
  /* Display precision (integration-time spec for D-06 (6),
   * DECISION_LOG 2026-12-02 11:38): the readout keeps the part's
   * conventional format, EXCEPT when that format would round the
   * value — then the value is shown at the smallest precision (up
   * to the 6 decimals this part already uses internally) that
   * round-trips exactly. Example: typing 25.075 on a step-0.1 row
   * shows 25.075, not 25.1. The conventional format itself is
   * unchanged, and values it already represents stay as they were. */
  const format = (v: number) => {
    const baseDecimals = step < 0.1 ? 3 : 1;
    const conventional = v.toFixed(baseDecimals);
    if (parseFloat(conventional) === v) return conventional;
    for (let decimals = baseDecimals + 1; decimals <= 6; decimals += 1) {
      const candidate = v.toFixed(decimals);
      if (parseFloat(candidate) === v) return candidate;
    }
    return v.toFixed(6);
  };
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [note, setNote] = React.useState<string | null>(null);
  const noteTimerRef = React.useRef<number | null>(null);

  const showNote = React.useCallback((text: string) => {
    setNote(text);
    if (noteTimerRef.current != null) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 2200);
  }, []);

  const applyValue = React.useCallback((next: number) => {
    publishHud({ kind: 'value', label, value: format(next) });
    onChange(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label, onChange, step]);

  const cancelRef = React.useRef(false);
  const commitDraft = React.useCallback(() => {
    // Esc sets cancelRef before unmounting the field; the blur that
    // follows the unmount must not turn the cancel into a commit.
    if (cancelRef.current) {
      cancelRef.current = false;
      setEditing(false);
      return;
    }
    setEditing(false);
    const parsed = parseFloat(draft);
    if (!Number.isFinite(parsed)) {
      showNote('数値として読み取れなかったため、元の値に戻しました');
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    if (clamped !== value) applyValue(clamped);
    if (clamped !== parsed) {
      showNote(`範囲（${format(min)}〜${format(max)}）に収めました`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, min, max, value, applyValue, showNote]);

  const nudge = React.useCallback((direction: 1 | -1, fine: boolean) => {
    const delta = (fine ? step / 10 : step) * direction;
    const next = Math.min(max, Math.max(min, Number((value + delta).toFixed(6))));
    if (next !== value) applyValue(next);
  }, [value, step, min, max, applyValue]);

  const inputRef = React.useRef<HTMLInputElement | null>(null);

  /* While editing, Enter/Escape are claimed on a window CAPTURE
   * listener. Two outer handlers compete for Escape: the settings
   * page closes itself (it now lets events from this field pass —
   * see controlPanelSettingsPage) and the shell closes all edges.
   * Neither must act on a key that belongs to this edit, so the
   * field claims its own Enter/Escape first and stops the event.
   * (Found by the D-06 probe: without this, Esc inside the
   * settings page closed the whole page instead of cancelling.) */
  React.useEffect(() => {
    if (!editing) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.target !== inputRef.current) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        commitDraft();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current = true;
        setEditing(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing, commitDraft]);

  return (
    <div className="mb-4">
      <div className="flex justify-between mb-1.5 text-[10px] uppercase tracking-widest font-medium text-white/65">
        <span>{label}</span>
        {editing ? (
          <input
            ref={inputRef}
            data-testid="slider-direct-input"
            type="text"
            inputMode="decimal"
            autoFocus
            value={draft}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitDraft();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelRef.current = true;
                setEditing(false);
              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                const direction = e.key === 'ArrowUp' ? 1 : -1;
                const delta = (e.shiftKey ? step / 10 : step) * direction;
                const parsed = parseFloat(draft);
                const base = Number.isFinite(parsed) ? parsed : value;
                setDraft(format(Math.min(max, Math.max(min, Number((base + delta).toFixed(6))))));
              }
            }}
            className="w-20 rounded border border-white/25 bg-black/40 px-1 py-0.5 text-right font-mono tabular-nums text-[#e5e5e5] outline-none"
          />
        ) : (
          <button
            type="button"
            data-testid="slider-value-readout"
            title="クリックで数値を直接入力（Shift+矢印で細かく調整）"
            onClick={() => {
              /* A stale cancel flag (Esc whose trailing blur never
               * fired because the field unmounted first) must not
               * swallow this edit session's first commit. */
              cancelRef.current = false;
              setDraft(format(value));
              setEditing(true);
            }}
            className="font-mono tabular-nums text-[#a3a3a3] underline decoration-dotted decoration-white/25 underline-offset-4 transition-colors hover:text-white"
          >
            {format(value)}
          </button>
        )}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onKeyDown={(e) => {
          if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
            e.preventDefault();
            nudge(e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1, true);
          }
        }}
        onChange={(e) => {
          const next = parseFloat(e.target.value);
          // UI shell stage 4: every slider operation echoes its value
          // to the auto-dismiss HUD (same formatting as the readout
          // above). Display-only — the write itself is onChange.
          publishHud({ kind: 'value', label, value: next.toFixed(step < 0.1 ? 3 : 1) });
          onChange(next);
        }}
        className="w-full appearance-none cursor-pointer focus:outline-none"
      />
      {note && (
        <div data-testid="slider-note" className="mt-1 text-[9px] tracking-wider text-amber-200/85">
          {note}
        </div>
      )}
    </div>
  );
};

export const Toggle = <T extends string | boolean | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { label: string; val: T }[];
  onChange: (val: T) => void;
}) => (
  <div className="mb-5" data-control-tip-label={label}>
    <div className="mb-2 text-[10px] uppercase tracking-widest font-medium text-white/65">
      {label}
    </div>
    <div className="flex gap-1">
      {options.map((opt) => (
        <button
          key={String(opt.val)}
          onClick={() => onChange(opt.val)}
          aria-pressed={value === opt.val}
          className={`flex-1 py-1.5 text-[10px] uppercase transition-all duration-200 ${
            value === opt.val
              ? 'font-bold text-white underline underline-offset-4'
              : 'font-medium text-[#737373] hover:text-white'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  </div>
);

export const SynthPatternEditor: React.FC<{
  pattern: number[];
  onChange: (nextPattern: number[]) => void;
}> = ({ pattern, onChange }) => (
  <div className="mb-5">
    <div className="mb-2 text-[10px] uppercase tracking-widest font-medium opacity-70">
      Synth Pattern
    </div>
    <div className="grid grid-cols-4 gap-2">
      {pattern.map((value, index) => (
        <div key={index} className="rounded border border-white/10 bg-black/10 p-2">
          <div className="mb-1 flex items-center justify-between text-[9px] uppercase tracking-widest text-white/45">
            <span>Step {index + 1}</span>
            <span className="font-mono">{value}</span>
          </div>
          <input
            type="range"
            min={0}
            max={15}
            step={1}
            value={value}
            onChange={(event) => {
              const nextPattern = [...pattern];
              nextPattern[index] = parseInt(event.target.value, 10);
              onChange(nextPattern);
            }}
            className="w-full appearance-none cursor-pointer focus:outline-none"
          />
        </div>
      ))}
    </div>
  </div>
);
