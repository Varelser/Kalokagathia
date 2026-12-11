import React from 'react';
import { Briefcase, Download, FolderOpen, RefreshCw, X } from 'lucide-react';
import type { ParticleConfig, ProjectManifest } from '../types';
import type { Notice } from '../lib/audioControllerTypes';
import type { PendingProjectMerge, ProjectImportMode } from '../lib/projectTransferSharedTypes';
import type { ComparePreviewOrientation, LayerFocusMode, LayerToggleState, SnapshotSlot } from './controlPanelTypes';
import { Toggle } from './controlPanelParts';
import { NoticeBanner } from './controlPanelTabsShared';
import { getActiveHybridRecipes } from '../lib/hybridExpressions';
import { ControlPanelProjectIOManifestSection } from './controlPanelProjectIOManifestSection';
import { ControlPanelProjectIOCompareSection } from './controlPanelProjectIOCompareSection';

export type ControlPanelProjectIOProps = {
  handleProjectFileChange: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  onDismissProjectNotice: () => void;
  onExportProject: () => void;
  /** FSA-OPEN-HANDLES (optional): when provided, the Load button goes
   * through the File System Access picker first and only uses the
   * fallback (the hidden file input) where the picker is unavailable. */
  onLoadProjectFile?: (fallbackOpen: () => void) => void;
  /** FSA-OPEN-HANDLES (optional): name of the persisted project file;
   * the reconnect row renders only when this and both handlers exist. */
  savedProjectFileName?: string | null;
  onReloadSavedProjectFile?: () => void;
  onForgetSavedProjectFile?: () => void;
  projectInputRef: React.RefObject<HTMLInputElement | null>;
  projectManifest: ProjectManifest | null;
  projectNotice: Notice | null;
  projectImportMode?: ProjectImportMode;
  setProjectImportMode?: React.Dispatch<React.SetStateAction<ProjectImportMode>>;
  pendingProjectMerge?: PendingProjectMerge | null;
  onConfirmProjectMerge?: () => void;
  onCancelProjectMerge?: () => void;
  layerFocusMode: LayerFocusMode;
  comparePreviewEnabled: boolean;
  onSetComparePreviewEnabled: (enabled: boolean) => void;
  comparePreviewOrientation: ComparePreviewOrientation;
  onSetComparePreviewOrientation: (orientation: ComparePreviewOrientation) => void;
  comparePreviewSlotIndex: number;
  onSetComparePreviewSlotIndex: (slotIndex: number) => void;
  onSetLayerFocusMode: (mode: LayerFocusMode) => void;
  layerMuteState: LayerToggleState;
  onToggleLayerMute: (layer: keyof LayerToggleState) => void;
  layerLockState: LayerToggleState;
  onToggleLayerLock: (layer: keyof LayerToggleState) => void;
  snapshotSlots: SnapshotSlot[];
  onCaptureSnapshot: (slotIndex: number) => void;
  onLoadSnapshot: (slotIndex: number) => void;
  onMorphSnapshot: (slotIndex: number) => void;
  onClearSnapshot: (slotIndex: number) => void;
  onRenameSnapshot: (slotIndex: number, label: string) => void;
  onSetSnapshotNote: (slotIndex: number, note: string) => void;
  compareReferenceConfig: ParticleConfig | null;
  currentConfig: ParticleConfig;
};

export const ControlPanelProjectIO: React.FC<ControlPanelProjectIOProps> = ({
  handleProjectFileChange,
  onDismissProjectNotice,
  onExportProject,
  onLoadProjectFile,
  savedProjectFileName,
  onReloadSavedProjectFile,
  onForgetSavedProjectFile,
  projectInputRef,
  projectManifest,
  projectNotice,
  projectImportMode = 'replace',
  setProjectImportMode,
  pendingProjectMerge,
  onConfirmProjectMerge,
  onCancelProjectMerge,
  layerFocusMode,
  comparePreviewEnabled,
  onSetComparePreviewEnabled,
  comparePreviewOrientation,
  onSetComparePreviewOrientation,
  comparePreviewSlotIndex,
  onSetComparePreviewSlotIndex,
  onSetLayerFocusMode,
  layerMuteState,
  onToggleLayerMute,
  layerLockState,
  onToggleLayerLock,
  snapshotSlots,
  onCaptureSnapshot,
  onLoadSnapshot,
  onMorphSnapshot,
  onClearSnapshot,
  onRenameSnapshot,
  onSetSnapshotNote,
  compareReferenceConfig,
  currentConfig,
}) => {
  const activeHybridRecipes = getActiveHybridRecipes(currentConfig);

  return (
    <div className="mt-4 rounded border border-white/10 bg-white/5 p-3">
      <div className="mb-3 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/70">
        <Briefcase size={12} /> Project I/O
      </div>
      <input
        ref={projectInputRef}
        type="file"
        accept="application/json"
        onChange={handleProjectFileChange}
        className="hidden"
      />
      <div className="mb-2 grid grid-cols-2 gap-2">
        <button
          onClick={onExportProject}
          className="flex items-center justify-center gap-2 rounded border border-white/20 bg-white/5 py-2 text-[10px] font-bold uppercase transition-colors hover:bg-white/10"
        >
          <Download size={12} /> Export Project
        </button>
        <button
          onClick={() => {
            if (onLoadProjectFile) {
              onLoadProjectFile(() => projectInputRef.current?.click());
            } else {
              projectInputRef.current?.click();
            }
          }}
          className="flex items-center justify-center gap-2 rounded border border-white/20 bg-white/5 py-2 text-[10px] font-bold uppercase transition-colors hover:bg-white/10"
        >
          <FolderOpen size={12} /> {projectImportMode === 'merge' ? 'Merge Project' : 'Load Project'}
        </button>
      </div>
      {setProjectImportMode && (
        <div className="mb-3">
          <Toggle
            label="Import Mode"
            value={projectImportMode}
            options={[{ label: 'Replace', val: 'replace' }, { label: 'Merge', val: 'merge' }]}
            onChange={(value) => setProjectImportMode(value)}
          />
        </div>
      )}
      {pendingProjectMerge && (
        <div className="mb-3 rounded border border-amber-300/30 bg-amber-500/10 p-2.5 text-[10px] text-white/85">
          <div className="mb-1.5 font-bold uppercase tracking-widest text-amber-200">
            Merge Diagnostics Confirmation
          </div>
          <div className="mb-1 text-white/75">
            Source: <span className="font-mono text-white/95">{pendingProjectMerge.parsed.name}</span> ({pendingProjectMerge.fileName})
          </div>
          <div className="mb-1.5 text-white/65">
            Will add {pendingProjectMerge.prepared.importedPresets.length} presets and {pendingProjectMerge.prepared.importedSequence.length} sequence steps
            {pendingProjectMerge.parsed.reuseUnits ? ` · ${pendingProjectMerge.parsed.reuseUnits.units.length} reuse units` : ''}
            {pendingProjectMerge.parsed.workspaces ? ` · ${Object.keys(pendingProjectMerge.parsed.workspaces.items).length} workspaces` : ''}.
            Current config and UI settings will be preserved.
          </div>
          <div className="mb-2 space-y-0.5 rounded border border-white/10 bg-black/25 px-2 py-1.5 text-[10px] text-white/70">
            <div>Preset IDs remapped: {pendingProjectMerge.prepared.diagnostics.remappedPresetIdCount}</div>
            <div>Sequence IDs regenerated: {pendingProjectMerge.prepared.diagnostics.regeneratedSequenceIdCount}</div>
            <div>Orphan sequence steps dropped: {pendingProjectMerge.prepared.diagnostics.droppedOrphanSequenceCount}</div>
            <div>Active preset fallback: {pendingProjectMerge.prepared.diagnostics.activePresetFallbackApplied ? 'Yes' : 'No'}</div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onConfirmProjectMerge}
              className="rounded border border-amber-200/40 bg-amber-200 px-2 py-1.5 text-[10px] font-bold uppercase text-black transition-colors hover:bg-amber-100"
            >
              Confirm Merge
            </button>
            <button
              type="button"
              onClick={onCancelProjectMerge}
              className="rounded border border-white/20 bg-white/5 px-2 py-1.5 text-[10px] font-bold uppercase text-white/80 transition-colors hover:bg-white/10"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {savedProjectFileName && onReloadSavedProjectFile && onForgetSavedProjectFile ? (
        <div className="mb-2 flex items-center gap-2 rounded border border-white/10 bg-black/20 px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[10px] text-white/70" title={savedProjectFileName}>
            {savedProjectFileName}
          </span>
          <button
            onClick={onReloadSavedProjectFile}
            className="flex shrink-0 items-center gap-1 rounded border border-white/20 bg-white/5 px-1.5 py-0.5 text-[9px] font-bold uppercase transition-colors hover:bg-white/10"
          >
            <RefreshCw size={10} /> Reload
          </button>
          <button
            onClick={onForgetSavedProjectFile}
            className="flex shrink-0 items-center gap-1 rounded border border-white/20 bg-white/5 px-1.5 py-0.5 text-[9px] font-bold uppercase transition-colors hover:bg-white/10"
          >
            <X size={10} /> Forget
          </button>
        </div>
      ) : null}

      {activeHybridRecipes.length > 0 ? (
        <div className="mb-3 rounded border border-fuchsia-300/20 bg-fuchsia-500/5 p-2">
          <div className="mb-2 text-[10px] uppercase tracking-widest text-fuchsia-100/70">Active hybrid expressions</div>
          <div className="space-y-2">
            {activeHybridRecipes.map((recipe) => (
              <div key={recipe.id} className="rounded border border-white/10 bg-black/20 p-2">
                <div className="text-[10px] font-bold uppercase tracking-widest text-white/78">{recipe.name}</div>
                <div className="mt-1 text-[10px] text-white/58">{recipe.summary}</div>
                <div className="mt-1 text-[10px] text-white/42">Focus · {recipe.emphasis.join(' · ')}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <ControlPanelProjectIOManifestSection projectManifest={projectManifest} />

      <ControlPanelProjectIOCompareSection
        layerFocusMode={layerFocusMode}
        onSetLayerFocusMode={onSetLayerFocusMode}
        layerMuteState={layerMuteState}
        onToggleLayerMute={onToggleLayerMute}
        layerLockState={layerLockState}
        onToggleLayerLock={onToggleLayerLock}
        comparePreviewEnabled={comparePreviewEnabled}
        onSetComparePreviewEnabled={onSetComparePreviewEnabled}
        comparePreviewOrientation={comparePreviewOrientation}
        onSetComparePreviewOrientation={onSetComparePreviewOrientation}
        comparePreviewSlotIndex={comparePreviewSlotIndex}
        onSetComparePreviewSlotIndex={onSetComparePreviewSlotIndex}
        snapshotSlots={snapshotSlots}
        onCaptureSnapshot={onCaptureSnapshot}
        onLoadSnapshot={onLoadSnapshot}
        onMorphSnapshot={onMorphSnapshot}
        onClearSnapshot={onClearSnapshot}
        onRenameSnapshot={onRenameSnapshot}
        onSetSnapshotNote={onSetSnapshotNote}
        compareReferenceConfig={compareReferenceConfig}
        currentConfig={currentConfig}
      />

      <div className="mb-2 text-[10px] uppercase tracking-widest text-white/40">
        Saves current config, presets, sequence, UI playback/export settings, and layer mode/source/material manifest.
      </div>
      <NoticeBanner notice={projectNotice} onDismiss={onDismissProjectNotice} className="mt-3" />
    </div>
  );
};
