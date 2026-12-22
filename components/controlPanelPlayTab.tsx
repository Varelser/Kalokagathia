import React from 'react';
import { PartialApplySection } from './controlPanelPartialApply';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { BreedingSection, ExpressionMap } from './controlPanelPlayTabGeneration';
import { CsgSection, ExportSection, GraphSection, PromptDraftSection } from './controlPanelPlayTabGraph';
import { Ki11BridgeSection, MidiSection, OscSection } from './controlPanelPlayTabIo';
import { PerformanceSection, SimilaritySection, SourceEditorSection } from './controlPanelPlayTabRender';
import { CleanOutputSection, StageSection } from './controlPanelPlayTabStage';
import { HistorySection, StateCacheSection, XyPadSection } from './controlPanelPlayTabTools';
import { WedgeSection } from './controlPanelPlayTabWedge';
import { PipelineCanvasSection } from './controlPanelPipelineCanvasSection';
export { PresetShelf, ShelfFavorites } from './controlPanelPlayTabShelf';
/**
 * Play tab (roadmap Phase 6A / 6C / 7A).
 *
 * The entrance to the panel: pick a preset from a simple shelf, bend it
 * with perceptual macro knobs, and see which regions of the expression
 * space the whole library has not covered yet. Everything here is
 * additive — the detailed tabs are untouched, and macros only write
 * ordinary config fields through updateConfig.
 */

/**
 * Perf stage 4: mount children only once the browser is idle (or after
 * a short timeout), so the Play sheet's first paint carries just the top
 * sections. The deferred sections are far below the fold of the 30dvh
 * sheet; each holds only local UI state, so mounting them a beat later
 * is invisible except for removing their render cost from the initial
 * mount (the sheet opens by default, so they used to mount at startup).
 */
const DeferredMount: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    const win = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => { if (!cancelled) setReady(true); }, { timeout: 600 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(() => { if (!cancelled) setReady(true); }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);
  return ready ? <>{children}</> : null;
};

export const PlayTabContent: React.FC<ControlPanelContentProps> = (props) => (
  <div className="mg-flow-sub">
    {/* Four-edge layout: the preset shelf lives in the right-edge panel
        and the macros in the bottom transport bar (controlPanelChrome);
        the Play tab keeps the remaining sections. */}
    <StageSection config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} />
    <CleanOutputSection />
    {/* UI-RELOC-1 (2026-12-20): GPU Diagnostics moved to the settings
        page's 環境 B8 pane (components/controlPanelSettingsGpuDiagnostics.tsx). */}
    <DeferredMount>
    {/* UI-RELOC-2 (2026-12-20): Parameter Search removed — the settings
        page's single-index search covers every catalog entry it reached. */}
    <XyPadSection config={props.config} updateConfig={props.updateConfig} />
    <SourceEditorSection config={props.config} updateConfig={props.updateConfig} />
    {/* UI-RELOC-5 (2026-12-20): Data Source moved to the settings
        page's 環境 B12 pane (components/controlPanelDataSourceSection.tsx). */}
    {/* UI-RELOC-7 (2026-12-21): Point Cache moved to the settings
        page's 環境 B14 pane (components/controlPanelPointCacheSection.tsx). */}
    {/* UI-RELOC-9 (2026-12-21): State Cache stays here; only its
        export-default parameter editors (the skinning / trail
        config keys) moved to the settings page's 環境 B16 pane
        (components/controlPanelSettingsStateCacheExport.tsx). */}
    <StateCacheSection config={props.config} isPublicLibrary={props.isPublicLibrary} />
    <WedgeSection config={props.config} onApplyConfig={props.onApplyConfig} />
    {/* UI-RELOC-3 (2026-12-20): Designer moved to the settings
        page's 環境 B10 pane (components/controlPanelDesignerSection.tsx). */}
    <PipelineCanvasSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />
    {/* UI-RELOC-6 (2026-12-21): Texture Pack moved to the settings
        page's 環境 B13 pane (components/controlPanelTexturePackSection.tsx). */}
    <MidiSection
      config={props.config}
      updateConfig={props.updateConfig}
      isPublicLibrary={props.isPublicLibrary}
      presets={props.presets}
      activePresetId={props.activePresetId}
      onLoadPreset={props.onLoadPreset}
      onRandomize={props.onRandomize}
      presetSequence={props.presetSequence}
      activeSequenceItemId={props.activeSequenceItemId}
      isSequencePlaying={props.isSequencePlaying}
      sequenceLoopEnabled={props.sequenceLoopEnabled}
      onLoadSequenceItem={props.onLoadSequenceItem}
      onStartSequencePlayback={props.onStartSequencePlayback}
      onStopSequencePlayback={props.onStopSequencePlayback}
    />
    <OscSection updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />
    <Ki11BridgeSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />
    {/* UI-RELOC-4 (2026-12-20): Event Rules moved to the settings
        page's 環境 B11 pane (components/controlPanelEventRules.tsx). */}
    {/* UI-RELOC-10 (2026-12-22): Modulation moved to the settings
        page's 環境 B17 pane (components/controlPanelSettingsModulation.tsx). */}
    <PerformanceSection config={props.config} onApplyConfig={props.onApplyConfig} onApplyConfigSilent={props.onApplyConfigSilent} />
    <ExportSection captureRef={props.pointCloudCaptureRef} config={props.config} updateConfig={props.updateConfig} />
    <CsgSection config={props.config} updateConfig={props.updateConfig} />
    <HistorySection
      entries={props.configHistoryEntries}
      config={props.config}
      onApplyConfig={props.onApplyConfig}
      onClearConfigHistory={props.onClearConfigHistory}
    />
    <BreedingSection
      presets={props.presets}
      config={props.config}
      isPublicLibrary={props.isPublicLibrary}
      onApplyConfig={props.onApplyConfig}
      onSaveBredPreset={props.onSaveBredPreset}
    />
    <PartialApplySection
      presets={props.presets}
      config={props.config}
      isPublicLibrary={props.isPublicLibrary}
      onApplyConfig={props.onApplyConfig}
      onSaveBredPreset={props.onSaveBredPreset}
    />
    <PromptDraftSection
      config={props.config}
      presets={props.presets}
      isPublicLibrary={props.isPublicLibrary}
      onApplyConfig={props.onApplyConfig}
      onSaveBredPreset={props.onSaveBredPreset}
    />
    {/* UI-RELOC-2 (2026-12-20): Keyboard Shortcuts moved to the settings
        page's 環境 B9 pane (components/controlPanelSettingsKeyboardShortcuts.tsx). */}
    <GraphSection config={props.config} updateConfig={props.updateConfig} updateMotionArray={props.updateMotionArray} isPublicLibrary={props.isPublicLibrary} />
    <SimilaritySection presets={props.presets} activePresetId={props.activePresetId} onLoadPreset={props.onLoadPreset} />
    <ExpressionMap config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onSaveBredPreset={props.onSaveBredPreset} />
    </DeferredMount>
  </div>
);
