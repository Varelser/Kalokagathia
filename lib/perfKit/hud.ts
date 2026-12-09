/**
 * lib/perfKit/hud.ts — perf HUD (unit PERFKIT-01, from kalokagathia-perf-kit hud.ts)
 * Tiny monochrome perf HUD. Visible only while measuring / interacting:
 * show() displays it, and it auto-hides `hideAfterMs` after the last
 * update() (or immediately on stop()). stop() is a latch: it hides the
 * strip synchronously inside the call, and later update()/setText() calls
 * (e.g. an async measurement completing after the user stopped the feed)
 * update the text but do NOT re-display the strip — only an explicit
 * show() resumes display. It renders as a slim strip fixed to
 * the bottom edge of the viewport — it never covers the canvas centre.
 * NOTE for product integration: the placement-sheet proposal keeps the
 * canvas itself fully visible; in the product the strip should live in the
 * layout flow (canvas area shrinks) rather than as a fixed overlay.
 */
import type { FrameStats } from './perf-kit';

export interface HudOptions {
  hideAfterMs?: number;
  parent?: HTMLElement;
}

export const DEFAULT_HIDE_AFTER_MS = 2500;

/** hideAfterMs is sanitized like every other duration in this kit:
 *  a non-finite or negative value falls back to the default instead of
 *  reaching setTimeout raw (where NaN / negative / Infinity collapse
 *  to ~1 ms and the strip would vanish immediately). 0 stays valid —
 *  it is the caller's explicit "hide on the next tick". */
function sanitizeHideAfterMs(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) && v >= 0 ? v : DEFAULT_HIDE_AFTER_MS;
}

export class PerfHud {
  private el: HTMLDivElement;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hideAfterMs: number;
  /** Latched by stop(): while set, update()/setText() never re-display. */
  private stopped = false;

  constructor(opts: HudOptions = {}) {
    this.hideAfterMs = sanitizeHideAfterMs(opts.hideAfterMs);
    this.el = document.createElement('div');
    this.el.setAttribute('data-perf-kit-hud', '');
    this.el.style.cssText = [
      'position:fixed', 'left:0', 'right:0', 'bottom:0', 'z-index:9999',
      'padding:4px 10px', 'font:12px/1.5 ui-monospace,Menlo,monospace',
      'color:#e8e8e8', 'background:rgba(18,18,18,0.92)',
      'border-top:1px solid #555', 'letter-spacing:0.02em',
      'display:none', 'white-space:nowrap', 'overflow:hidden',
    ].join(';');
    // document.body can be null when constructed before <body> is parsed;
    // fall back to <html> instead of throwing into the host page.
    (opts.parent ?? document.body ?? document.documentElement).appendChild(this.el);
  }

  show(): void {
    this.stopped = false;
    this.reveal();
  }

  /** Display + (re)arm the auto-hide timer, without clearing the stop latch.
   *  Public to match the plain-JS mirror (hud.js) exactly. */
  reveal(): void {
    this.el.style.display = 'block';
    this.armHideTimer();
  }

  update(stats: FrameStats | null, extra = ''): void {
    if (!stats) {
      this.el.textContent = 'perf: —';
    } else {
      this.el.textContent =
        `avg ${stats.avg} ms · p50 ${stats.p50} · p95 ${stats.p95} · p99 ${stats.p99}` +
        ` · max ${stats.max} · n=${stats.n}` +
        (stats.fpsFromAvg === null ? '' : ` · ~${stats.fpsFromAvg} fps`) +
        (extra ? ` · ${extra}` : '');
    }
    if (!this.stopped) this.reveal();
  }

  setText(text: string): void {
    this.el.textContent = text;
    if (!this.stopped) this.reveal();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.el.style.display = 'none';
  }

  dispose(): void {
    this.stop();
    this.el.remove();
  }

  /** Public to match the plain-JS mirror (hud.js) exactly. */
  armHideTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.el.style.display = 'none';
      this.timer = null;
    }, this.hideAfterMs);
  }
}
