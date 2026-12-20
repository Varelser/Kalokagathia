import React from 'react';
import { Copy, Download, RefreshCw, Upload } from 'lucide-react';
import type { PresetRecord } from '../types';
import { formatUiDateTime, useT } from '../lib/i18n';
import type { Notice } from '../lib/audioControllerTypes';
import {
  computeDeletedIds,
  formatSyncCode,
  generateSyncCode,
  isValidSyncCode,
  loadSyncState,
  mergePulledPresets,
  pullPresets,
  pushPresets,
  saveSyncState,
  stateAfterPull,
  stateAfterPush,
  type SyncState,
} from '../lib/presetSync';

// 端末間同期 (Sync) — programme item 8. Lives inside the shelf's
// "Library Backup / I/O" box. DEFAULT OFF: while disabled (or before a code
// is connected) this section renders controls only and makes zero network
// calls; Push/Pull run exclusively from the buttons below.
type PresetSyncSectionProps = {
  presets: PresetRecord[];
  onApplyPresets: (presets: PresetRecord[]) => void;
  onNotice: (notice: Notice) => void;
};

export const PresetSyncSection: React.FC<PresetSyncSectionProps> = ({ presets, onApplyPresets, onNotice }) => {
  const t = useT();
  const [state, setState] = React.useState<SyncState>(() => (
    typeof window === 'undefined' ? { enabled: false, code: null, lastSyncAt: null, syncedUpdatedAt: {} } : loadSyncState(window.localStorage)
  ));
  const [connectInput, setConnectInput] = React.useState('');
  const [busy, setBusy] = React.useState<'push' | 'pull' | null>(null);
  const [lastResult, setLastResult] = React.useState('');
  const onNoticeRef = React.useRef(onNotice);
  onNoticeRef.current = onNotice;
  const tRef = React.useRef(t);
  tRef.current = t;

  const update = React.useCallback((next: SyncState) => {
    setState(next);
    if (typeof window !== 'undefined' && !saveSyncState(window.localStorage, next)) {
      // R3 M8: a failed settings write used to vanish silently.
      onNoticeRef.current({ tone: 'error', message: tRef.current('preset.sync.saveFailedNotice') });
    }
  }, []);

  const presetsRef = React.useRef(presets);
  presetsRef.current = presets;
  const stateRef = React.useRef(state);
  stateRef.current = state;

  const handleIssueCode = () => {
    const code = generateSyncCode();
    update({ ...stateRef.current, enabled: true, code });
    setLastResult('');
    onNotice({ tone: 'success', message: t('preset.sync.issuedNotice') });
  };

  const handleConnect = () => {
    if (!isValidSyncCode(connectInput)) {
      onNotice({ tone: 'error', message: t('preset.sync.invalidCodeNotice') });
      return;
    }
    update({ ...stateRef.current, enabled: true, code: formatSyncCode(connectInput) });
    setConnectInput('');
    setLastResult('');
    onNotice({ tone: 'success', message: t('preset.sync.connectedNotice') });
  };

  const handleDisable = () => {
    update({ ...stateRef.current, enabled: false });
    setLastResult('');
  };

  const handleDisconnect = () => {
    update({ enabled: false, code: null, lastSyncAt: null, syncedUpdatedAt: {} });
    setLastResult('');
    onNotice({ tone: 'success', message: t('preset.sync.disconnectedNotice') });
  };

  const handlePush = async () => {
    const current = stateRef.current;
    if (!current.enabled || !current.code || busy) return;
    setBusy('push');
    try {
      const local = presetsRef.current;
      const deletedIds = computeDeletedIds(current, local);
      const result = await pushPresets(current.code, local, deletedIds);
      update(stateAfterPush(stateRef.current, local));
      const message = result.deleted
        ? t('preset.sync.pushDoneWithDeleted', { received: result.received, stored: result.stored, deleted: result.deleted })
        : t('preset.sync.pushDone', { received: result.received, stored: result.stored });
      setLastResult(message);
      onNotice({ tone: 'success', message });
    } catch (error) {
      const message = t('preset.sync.pushFailed', { error: error instanceof Error ? error.message : String(error) });
      setLastResult(message);
      onNotice({ tone: 'error', message });
    } finally {
      setBusy(null);
    }
  };

  const handlePull = async () => {
    const current = stateRef.current;
    if (!current.enabled || !current.code || busy) return;
    setBusy('pull');
    try {
      const pulled = await pullPresets(current.code);
      const local = presetsRef.current;
      const result = mergePulledPresets(local, pulled.records, pulled.deletedIds, pulled.tombstoneUpdatedAt);
      if (result.added || result.updated || result.removed) {
        onApplyPresets(result.merged);
      }
      update(stateAfterPull(stateRef.current, result.merged, pulled.records));
      const message = pulled.records.length === 0 && result.removed === 0
        ? t('preset.sync.pullEmpty')
        : t('preset.sync.pullMerged', { added: result.added, updated: result.updated, removed: result.removed });
      setLastResult(message);
      onNotice({ tone: 'success', message });
    } catch (error) {
      const message = t('preset.sync.pullFailed', { error: error instanceof Error ? error.message : String(error) });
      setLastResult(message);
      onNotice({ tone: 'error', message });
    } finally {
      setBusy(null);
    }
  };

  const handleCopyCode = async () => {
    if (!state.code) return;
    try {
      await navigator.clipboard.writeText(state.code);
      onNotice({ tone: 'success', message: t('preset.sync.copiedNotice') });
    } catch {
      window.prompt(t('preset.sync.promptLabel'), state.code);
    }
  };

  const buttonClass = 'flex items-center justify-center gap-2 py-2 text-[10px] font-bold uppercase rounded border border-white/20 bg-white/5 hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <div className="mt-3 border-t border-white/10 pt-3" data-testid="preset-sync-section">
      <div className="flex items-center gap-2 text-[10px] uppercase font-bold tracking-widest text-white/70 mb-1">
        <RefreshCw size={12} /> {t('preset.sync.heading')}
      </div>
      <p className="text-[10px] leading-relaxed text-white/50 mb-3">
        {t('preset.sync.description')}
      </p>

      {!state.enabled || !state.code ? (
        <div className="space-y-2">
          <button type="button" data-testid="sync-enable-issue" onClick={handleIssueCode} className={`${buttonClass} w-full`}>
            {t('preset.sync.issueAndEnable')}
          </button>
          <div className="flex gap-2">
            <input
              type="text"
              value={connectInput}
              onChange={(event) => setConnectInput(event.target.value)}
              placeholder={t('preset.sync.codeInputPlaceholder')}
              data-testid="sync-code-input"
              className="min-w-0 flex-1 bg-white/5 border border-white/10 rounded px-2 py-2 text-[11px] tracking-wide outline-none focus:border-white/40"
            />
            <button type="button" data-testid="sync-connect" onClick={handleConnect} className={`${buttonClass} shrink-0 px-3`}>
              {t('preset.sync.connectWithCode')}
            </button>
          </div>
          {state.enabled && !state.code && (
            <p className="text-[10px] text-white/40">{t('preset.sync.enabledNoCode')}</p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <code data-testid="sync-code-display" className="flex-1 break-all rounded bg-black/30 px-2 py-1.5 font-mono text-[11px] tracking-wider text-emerald-200">
              {state.code}
            </code>
            <button type="button" data-testid="sync-copy" onClick={handleCopyCode} className={`${buttonClass} shrink-0 px-2`} title={t('preset.sync.copyTitle')}>
              <Copy size={12} /> {t('preset.sync.copy')}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" data-testid="sync-push" onClick={handlePush} disabled={busy !== null} className={buttonClass}>
              <Upload size={12} /> {busy === 'push' ? t('preset.sync.pushBusy') : t('preset.sync.push')}
            </button>
            <button type="button" data-testid="sync-pull" onClick={handlePull} disabled={busy !== null} className={buttonClass}>
              <Download size={12} /> {busy === 'pull' ? t('preset.sync.pullBusy') : t('preset.sync.pull')}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[9px] uppercase tracking-widest text-white/35">
              {state.lastSyncAt ? t('app.lastSync', { time: formatUiDateTime(state.lastSyncAt) }) : t('app.notSyncedYet')}
            </span>
            <span className="flex gap-2">
              <button type="button" onClick={handleDisable} className="text-[9px] uppercase tracking-widest text-white/40 hover:text-white/75">
                {t('preset.sync.disable')}
              </button>
              <button type="button" onClick={handleDisconnect} className="text-[9px] uppercase tracking-widest text-white/40 hover:text-red-200">
                {t('preset.sync.discardCode')}
              </button>
            </span>
          </div>
        </div>
      )}
      {lastResult && <p data-testid="sync-result" className="mt-2 text-[10px] leading-relaxed text-white/55">{lastResult}</p>}
    </div>
  );
};
