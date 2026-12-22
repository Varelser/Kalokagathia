/**
 * Live Bridge setting values — the settings page's env B15 pane body.
 *
 * UI-RELOC-8 (2026-12-21): the setting-value half of the Play tab's
 * Live Bridge section — the bridge WebSocket address and the
 * channel assignment editor — moved here under the approved
 * Home→Settings relocation. The connection state, per-channel
 * status, bridge events and mesh sending stay on the Play tab as
 * the operation surface (the B5 doctrine: setting values on this
 * page, connection state panel-side). Both surfaces read and
 * write the single stores in lib/ki11Bridge — the session-scoped
 * address store and the assignment table backed by the one
 * localStorage key — so a value edited here is the value the Play
 * section connects with and reports on. The editor body (address
 * input, add form, assignment list with removal, the dropped-rows
 * note and the public-build note) is unchanged from the Play tab
 * form: same strings (play.io.*), same validation, same
 * persistence. Writes go through setKi11Assignments, which
 * validates and saves exactly as the section's applyAssignments
 * did; the live client on the Play side picks the table up from
 * the same store.
 */
import React from 'react';
import { isValidBridgeChannel, type BridgeSinkKind } from '../lib/bridgeProtocol';
import {
  getKi11AssignmentsState,
  getKi11BridgeUrl,
  setKi11Assignments,
  setKi11BridgeUrl,
  subscribeKi11Assignments,
  subscribeKi11BridgeUrl,
} from '../lib/ki11Bridge';
import { useT } from '../lib/i18n';

const KI11_MESH_TARGETS = ['operand-a', 'operand-b'] as const;
const KI11_GRID_TARGET_OPTIONS = ['density', 'pyro'] as const;

export const LiveBridgeSettingsSection: React.FC<{
  isPublicLibrary: boolean;
}> = ({ isPublicLibrary }) => {
  const t = useT();
  const bridgeUrl = React.useSyncExternalStore(subscribeKi11BridgeUrl, getKi11BridgeUrl, getKi11BridgeUrl);
  const assignmentsState = React.useSyncExternalStore(subscribeKi11Assignments, getKi11AssignmentsState, getKi11AssignmentsState);
  const assignments = assignmentsState.table;
  const [channelInput, setChannelInput] = React.useState('/csg/operand-a');
  const [sinkKind, setSinkKind] = React.useState<BridgeSinkKind>('csg-mesh');
  const [sinkTarget, setSinkTarget] = React.useState<string>('operand-a');
  const [error, setError] = React.useState('');

  const addAssignment = () => {
    if (!isValidBridgeChannel(channelInput)) {
      setError(t('play.io.ki11InvalidChannel'));
      return;
    }
    if (assignments.some((a) => a.channel === channelInput)) {
      setError(t('play.io.ki11DuplicateChannel'));
      return;
    }
    setError('');
    setKi11Assignments([...assignments, { channel: channelInput, sink: { kind: sinkKind, target: sinkTarget } }]);
  };

  const removeAssignment = (index: number) => {
    setKi11Assignments(assignments.filter((_, i) => i !== index));
  };

  const selectClass =
    'w-full bg-white/5 border border-white/10 rounded px-2 py-2 text-xs outline-none focus:border-white/40';
  const targetOptions = sinkKind === 'csg-mesh' ? KI11_MESH_TARGETS : KI11_GRID_TARGET_OPTIONS;

  return (
    <div className="space-y-3">
      <input
        value={bridgeUrl}
        onChange={(event) => setKi11BridgeUrl(event.target.value)}
        className={selectClass}
        aria-label={t('play.io.ki11BridgeUrlLabel')}
      />
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <input
          value={channelInput}
          onChange={(event) => setChannelInput(event.target.value)}
          className={selectClass}
          aria-label={t('play.io.ki11ChannelLabel')}
          placeholder="/csg/operand-a"
        />
        <button
          onClick={addAssignment}
          disabled={isPublicLibrary}
          className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest hover:bg-gray-200 transition-colors disabled:opacity-40"
        >
          {t('play.io.ki11AddAssignment')}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <select
          value={sinkKind}
          onChange={(event) => {
            const kind = event.target.value as BridgeSinkKind;
            setSinkKind(kind);
            setSinkTarget(kind === 'csg-mesh' ? 'operand-a' : 'density');
          }}
          className={selectClass}
        >
          <option value="csg-mesh" className="bg-neutral-900">{t('play.io.ki11SinkKindMesh')}</option>
          <option value="grid-package" className="bg-neutral-900">{t('play.io.ki11SinkKindGrid')}</option>
        </select>
        <select value={sinkTarget} onChange={(event) => setSinkTarget(event.target.value)} className={selectClass}>
          {targetOptions.map((target) => (
            <option key={target} value={target} className="bg-neutral-900">
              {target}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="text-[11px] text-red-300/80">{error}</p>}
      {assignmentsState.dropped.length > 0 && (
        <p className="text-[11px] text-amber-200/70">
          {t('play.io.ki11DroppedRows', {
            rows: assignmentsState.dropped.map((d) => d.reason).join(', '),
          })}
        </p>
      )}
      {assignments.length > 0 && (
        <ul className="space-y-1.5">
          {assignments.map((row, index) => (
            <li
              key={`${row.channel}:${index}`}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span>
                  <span className="font-mono text-white/60">{row.channel}</span> →{' '}
                  {row.sink.kind === 'csg-mesh' ? t('play.io.ki11SinkKindMesh') : t('play.io.ki11SinkKindGrid')}
                  {' · '}
                  {row.sink.target}
                </span>
                <button
                  onClick={() => removeAssignment(index)}
                  disabled={isPublicLibrary}
                  className="text-white/35 hover:text-white/80 text-[10px] uppercase tracking-widest disabled:opacity-40"
                >
                  {t('settings.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {isPublicLibrary && <p className="text-[11px] text-white/35">{t('play.io.publicBuildNoAssignments')}</p>}
    </div>
  );
};
