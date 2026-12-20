import React from 'react';
import { shouldAutoReload } from '../lib/lazyImportRetry';

/**
 * R1 M-1: error boundary for React.lazy mode-player chunks.
 *
 * Suspense does not catch a rejected dynamic import — the rejection is
 * re-thrown during render. Without a boundary, a kiosk / stream / embed
 * page whose chunk fails to load is a blank page with no recovery.
 *
 * mode 'auto'   — unattended surfaces (kiosk, stream): after a short
 *                 delay the page reloads itself, at most a few times in a
 *                 window (shouldAutoReload), then shows the manual button.
 * mode 'manual' — embed: a small "reload" button.
 */
export interface LazyChunkBoundaryProps {
  children: React.ReactNode;
  mode: 'auto' | 'manual';
  /** Delay before the unattended reload (default 5s). */
  autoReloadDelayMs?: number;
}

interface LazyChunkBoundaryState {
  error: Error | null;
  autoReloading: boolean;
}

export class LazyChunkBoundary extends React.Component<LazyChunkBoundaryProps, LazyChunkBoundaryState> {
  override state: LazyChunkBoundaryState = { error: null, autoReloading: false };
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError(error: unknown): Partial<LazyChunkBoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown): void {
    console.error('[kalokagathia] lazy chunk failed to load:', error);
    if (this.props.mode !== 'auto') return;
    const allowed = (() => {
      try {
        return shouldAutoReload(window.sessionStorage, Date.now());
      } catch {
        return false;
      }
    })();
    if (!allowed) return;
    this.setState({ autoReloading: true });
    this.reloadTimer = setTimeout(() => window.location.reload(), this.props.autoReloadDelayMs ?? 5000);
  }

  override componentWillUnmount(): void {
    if (this.reloadTimer !== null) clearTimeout(this.reloadTimer);
  }

  override render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div
        data-testid="lazy-chunk-error"
        role="alert"
        style={{
          minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', gap: 12, background: '#0a0a0f', color: '#e5e5e5',
          fontFamily: 'system-ui, sans-serif', padding: 24, boxSizing: 'border-box', textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 13 }}>
          {this.state.autoReloading
            ? '読み込みに失敗しました。まもなく自動で再読み込みします。'
            : '読み込みに失敗しました。通信状態を確認して再読み込みしてください。'}
        </div>
        <button
          type="button"
          data-testid="lazy-chunk-reload"
          onClick={() => window.location.reload()}
          style={{
            fontSize: 12, padding: '6px 14px', border: '1px solid rgba(255,255,255,0.3)',
            background: 'transparent', color: 'inherit', cursor: 'pointer', borderRadius: 6,
          }}
        >
          再読み込み
        </button>
      </div>
    );
  }
}
