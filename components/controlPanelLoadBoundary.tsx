import React from 'react';
import { t } from '../lib/i18n';

/**
 * R5-F19: error boundary around the lazily loaded control deck.
 *
 * AppRootLayout mounts `React.lazy(() => import('./ControlPanel'))`
 * with `Suspense fallback={null}`. If that chunk cannot be fetched
 * (offline, a stale deploy after a new build), the rejected import is
 * rethrown into the React tree and, with no boundary above it, unmounts
 * the whole app — the scene included. This boundary keeps the scene
 * mounted and says what happened, with one reload action.
 *
 * The notice sits in the bottom-left corner on a pointer-events:none
 * wrapper (only the button takes pointer events), so it never captures
 * a drag or wheel meant for the canvas. It is not shown while the deck
 * loads normally — the loading state is unchanged.
 */
interface BoundaryProps {
  children?: React.ReactNode;
}

interface BoundaryState {
  failed: boolean;
}

export class ControlPanelLoadBoundary extends React.Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error('[ControlPanel] failed to load', error);
  }

  override render(): React.ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        data-testid="control-panel-load-failed"
        className="pointer-events-none absolute bottom-3 left-3 z-[998] max-w-[calc(100%-24px)]"
      >
        <div className="pointer-events-auto flex items-center gap-3 rounded border border-amber-300/40 bg-black/85 px-3 py-1.5 text-[11px] text-amber-200">
          <span>{t('app.panelLoadFailed')}</span>
          <button type="button" className="underline" onClick={() => window.location.reload()}>
            {t('app.panelLoadReload')}
          </button>
        </div>
      </div>
    );
  }
}
