import React from 'react';

// App-level / per-half error boundary (R1 H-1 + U1 finding 3, composed
// 2026-12-18 in rehearsal for the joint R1+U1 landing window).
//
// R1 introduced this boundary at the app root: a failing subtree shows
// a recovery panel instead of unmounting the whole root (white screen).
// U1 introduced the same-named boundary around the two halves of the
// editor shell (scene / deck), so an exception in one half — including
// React #185 "Maximum update depth exceeded", which is thrown as a
// render error — no longer unmounts the other half.
//
// Composition notes (2026-12-18):
// - Props are the union of both units: `fullscreen` (R1, root) and
//   `placement` (U1, per-half). `label` stays optional (R1 form);
//   every current call site passes one.
// - The fallback keeps U1's className-based layout and its
//   data-testid="app-error-boundary-<label>" (pinned by U1's dedicated
//   test). An unlabeled boundary keeps R1's bare
//   data-testid="app-error-boundary".
// - The retry button keeps R1's label "再描画" (pinned by R1's
//   dedicated test) together with U1's
//   data-testid="app-error-boundary-retry-<label>"; U1's "再読み込み"
//   (reload) button is kept as the second action. The retry handler
//   keeps U1's name (handleRetry; U1's test calls it directly).
// - Retry state follows R1: the attempt counter is bumped on retry
//   and, once a retry has happened, the children render under a keyed
//   fragment so the subtree remounts from scratch. Before any error
//   the children are returned as-is (U1 pins render() === children
//   for the healthy path).
// - componentDidCatch normalizes the error to Error before forwarding
//   to onError (U1's hook type) and keeps R1's guard so the hook can
//   never throw out of the logger.
// - It does NOT catch exceptions in event handlers, rAF loops or
//   async callbacks (render / lifecycle / effects only).

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
  /** Short label shown in the fallback and the log, e.g. "app" / "scene" / "deck". */
  label?: string;
  /** Fill the viewport (root-level boundary) instead of the parent box. (R1) */
  fullscreen?: boolean;
  /** 'fill' covers the guarded area (scene); 'bottom' is a compact bar that leaves the scene visible (deck). (U1) */
  placement?: 'fill' | 'bottom';
  /** Optional hook for tests / telemetry. */
  onError?: (error: Error, info: React.ErrorInfo) => void;
}

/** Recovery routing for a boundary's retry (U4-1c, #530),
 * registered per boundary label by the layer that owns the
 * recovery (the layout registers the scene boundary's).
 * When the registered routing returns true, the retry has
 * been handed to the recovery layer: the boundary does NOT
 * clear the error and does NOT remount the subtree from
 * scratch — a fresh mount presupposes a fresh WebGL
 * context, which is exactly what a blocked page refuses.
 * The fallback stays until the layer itself remounts the
 * subtree (its key changes recreate this boundary with it)
 * or the episode resolves. When it returns false — or
 * nothing is registered for the label — the retry keeps
 * the R1 form: the attempt-key remount. Registration (not
 * a prop) keeps the scene boundary's pinned bare form at
 * its call site. Returns the unregister function. */
const errorBoundaryRetryOverrides = new Map<string, () => boolean>();
export function registerErrorBoundaryRetryOverride(
  label: string,
  override: () => boolean,
): () => void {
  errorBoundaryRetryOverrides.set(label, override);
  return () => {
    if (errorBoundaryRetryOverrides.get(label) === override) {
      errorBoundaryRetryOverrides.delete(label);
    }
  };
}

type State = { error: Error | null; attempt: number };

export function describeBoundaryError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AppErrorBoundary extends React.Component<AppErrorBoundaryProps, State> {
  override state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary]', this.props.label ?? 'app', error, info.componentStack);
    try { this.props.onError?.(error, info); } catch { /* never throw from the logger */ }
  }

  private handleRetry = (): void => {
    // U4-1c (#530): a retry the recovery layer takes over
    // must not presuppose a fresh context — no remount
    // from scratch here.
    const override = this.props.label
      ? errorBoundaryRetryOverrides.get(this.props.label)
      : undefined;
    if (override?.()) return;
    this.setState({ error: null, attempt: (this.state.attempt ?? 0) + 1 });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): React.ReactNode {
    const { error, attempt } = this.state;
    if (!error) {
      // Healthy path: return the children as-is (U1 pins this identity).
      // After a retry, remount the subtree from scratch under a keyed
      // fragment (R1's attempt-key remount).
      return attempt > 0
        ? <React.Fragment key={attempt}>{this.props.children}</React.Fragment>
        : this.props.children;
    }
    const { label, fullscreen, placement } = this.props;
    const variant = fullscreen
      ? 'fixed inset-0 z-[2147483000] bg-black/90'
      : placement === 'bottom'
        ? 'fixed inset-x-0 bottom-0 z-[80] bg-black/85 py-3'
        : 'absolute inset-0 z-[80] bg-black/70';
    return (
      <div
        role="alert"
        data-testid={label ? `app-error-boundary-${label}` : 'app-error-boundary'}
        className={`pointer-events-auto flex flex-col items-center justify-center gap-3 px-6 text-center text-[11px] leading-relaxed text-white/80 ${variant}`}
      >
        <div className="tracking-wide">
          {label ? `${label} で問題が起きました。他の部分はそのまま動いています。` : '表示中にエラーが発生しました'}
        </div>
        <div className="max-w-[40rem] break-words text-white/50">{describeBoundaryError(error)}</div>
        <div className="flex gap-2">
          <button
            type="button"
            data-testid={label ? `app-error-boundary-retry-${label}` : 'app-error-boundary-retry'}
            onClick={this.handleRetry}
            className="rounded border border-white/25 px-3 py-1 hover:bg-white/10"
          >
            再描画
          </button>
          <button
            type="button"
            onClick={this.handleReload}
            className="rounded border border-white/25 px-3 py-1 hover:bg-white/10"
          >
            再読み込み
          </button>
        </div>
      </div>
    );
  }
}
