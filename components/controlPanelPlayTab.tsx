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
import { MaterialCatalogSection } from './controlPanelMaterialCatalogSection';
import type { UiStringId } from '../lib/uiStrings';
import { t } from '../lib/i18n';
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

/**
 * Unit #482 (H-1): the Play tab's sections as data. PlayTabContent
 * renders from these descriptors and the shelf's Home field reads the
 * same list, so the two can never drift. `deferred` records the
 * perf-stage-4 split: the immediate sections render at first paint,
 * the rest mount inside DeferredMount exactly as before. `shortName`
 * is the section heading's English head (the text before the ' · '
 * separator in lib/uiStrings), shown by the Home field. `render`
 * carries the section's JSX unchanged, props included.
 *
 * The two lists are split around PlayTabContent on purpose: the
 * relocation pins in scripts/ui-reloc-*.test.mjs read this file's
 * text positions (immediate sections ahead of the DeferredMount
 * element in PlayTabContent, deferred sections behind it), and the
 * split keeps those positions true. One exception, disclosed:
 * ui-reloc-10's boundary check measured the DeferredMount boundary
 * by the position of the Performance JSX literal, which an array
 * cannot reproduce; that single condition was re-pinned by the
 * definition lane's determination for this unit
 * (determination-482-h1-repin-20261223) onto the arrays themselves —
 * the fact it guards (the set and order of the sections inside
 * DeferredMount) is unchanged.
 */
export type PlaySectionCategory = 'perform' | 'edit' | 'create' | 'output';

export interface PlaySectionDescriptor {
  id: string;
  category: PlaySectionCategory;
  titleId: UiStringId;
  shortName: string;
  deferred: boolean;
  pinSheet: boolean;
  render: (props: ControlPanelContentProps) => React.ReactNode;
}

export const PLAY_SECTIONS_IMMEDIATE: PlaySectionDescriptor[] = [
  {
    id: 'stage',
    category: 'perform',
    titleId: 'play.stage.stageTitle',
    shortName: 'Stage',
    deferred: false,
    pinSheet: true,
    render: (props) => <StageSection config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onApplyConfig={props.onApplyConfig} />,
  },
  {
    id: 'clean-output',
    category: 'output',
    titleId: 'play.stage.cleanTitle',
    shortName: 'Clean Output',
    deferred: false,
    pinSheet: false,
    render: () => <CleanOutputSection />,
  },
];

export const PlayTabContent: React.FC<ControlPanelContentProps> = (props) => (
  <div className="mg-flow-sub">
    {/* Four-edge layout: the preset shelf lives in the right-edge panel
        and the macros in the bottom transport bar (controlPanelChrome);
        the Play tab keeps the remaining sections. */}
    {PLAY_SECTIONS_IMMEDIATE.map((section) => (
      <React.Fragment key={section.id}>{section.render(props)}</React.Fragment>
    ))}
    {/* UI-RELOC-1 (2026-12-20): GPU Diagnostics moved to the settings
        page's 環境 B8 pane (components/controlPanelSettingsGpuDiagnostics.tsx). */}
    <DeferredMount>
      {PLAY_SECTIONS_DEFERRED.map((section) => (
        <React.Fragment key={section.id}>{section.render(props)}</React.Fragment>
      ))}
    </DeferredMount>
  </div>
);

export const PLAY_SECTIONS_DEFERRED: PlaySectionDescriptor[] = [
  /* UI-RELOC-2 (2026-12-20): Parameter Search removed — the settings
     page's single-index search covers every catalog entry it reached. */
  {
    id: 'xy-pad',
    category: 'perform',
    titleId: 'play.tools.xyPadTitle',
    shortName: 'XY Pad',
    deferred: true,
    pinSheet: true,
    render: (props) => <XyPadSection config={props.config} updateConfig={props.updateConfig} />,
  },
  {
    id: 'source-editor',
    category: 'edit',
    titleId: 'play.render.sourceHeading',
    shortName: 'Source Editor',
    deferred: true,
    pinSheet: true,
    render: (props) => <SourceEditorSection config={props.config} updateConfig={props.updateConfig} />,
  },
  /* UI-RELOC-5 (2026-12-20): Data Source moved to the settings
     page's 環境 B12 pane (components/controlPanelDataSourceSection.tsx). */
  /* UI-RELOC-7 (2026-12-21): Point Cache moved to the settings
     page's 環境 B14 pane (components/controlPanelPointCacheSection.tsx). */
  /* UI-RELOC-9 (2026-12-21): State Cache stays here; only its
     export-default parameter editors (the skinning / trail
     config keys) moved to the settings page's 環境 B16 pane
     (components/controlPanelSettingsStateCacheExport.tsx). */
  {
    id: 'state-cache',
    category: 'output',
    titleId: 'play.tools.stateCacheTitle',
    shortName: 'State Cache',
    deferred: true,
    pinSheet: true,
    render: (props) => <StateCacheSection config={props.config} isPublicLibrary={props.isPublicLibrary} />,
  },
  {
    id: 'wedge',
    category: 'create',
    titleId: 'play.wedge.heading',
    shortName: 'Wedge',
    deferred: true,
    pinSheet: true,
    render: (props) => <WedgeSection config={props.config} onApplyConfig={props.onApplyConfig} />,
  },
  /* UI-RELOC-3 (2026-12-20): Designer moved to the settings
     page's 環境 B10 pane (components/controlPanelDesignerSection.tsx). */
  {
    id: 'pipeline-canvas',
    category: 'edit',
    titleId: 'graph.pipeline.title',
    shortName: 'Pipeline Canvas',
    deferred: true,
    pinSheet: true,
    render: (props) => <PipelineCanvasSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />,
  },
  /* #491 (2026-12-23): the materials catalog — the constitutive-law
     shelf derived from the layer-2 registry (lib/materialCatalog). */
  {
    id: 'materials',
    category: 'perform',
    titleId: 'play.materials.title',
    shortName: 'Materials',
    deferred: true,
    pinSheet: true,
    render: (props) => <MaterialCatalogSection config={props.config} updateConfig={props.updateConfig} />,
  },
  /* UI-RELOC-6 (2026-12-21): Texture Pack moved to the settings
     page's 環境 B13 pane (components/controlPanelTexturePackSection.tsx). */
  {
    id: 'midi-control',
    category: 'perform',
    titleId: 'play.io.midiTitle',
    shortName: 'MIDI Control',
    deferred: true,
    pinSheet: true,
    render: (props) => (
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
    ),
  },
  {
    id: 'osc-control',
    category: 'perform',
    titleId: 'play.io.oscTitle',
    shortName: 'OSC Control',
    deferred: true,
    pinSheet: true,
    render: (props) => <OscSection updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />,
  },
  {
    id: 'live-bridge',
    category: 'perform',
    titleId: 'play.io.ki11Title',
    shortName: 'Live Bridge',
    deferred: true,
    pinSheet: true,
    render: (props) => <Ki11BridgeSection config={props.config} updateConfig={props.updateConfig} isPublicLibrary={props.isPublicLibrary} />,
  },
  /* UI-RELOC-4 (2026-12-20): Event Rules moved to the settings
     page's 環境 B11 pane (components/controlPanelEventRules.tsx). */
  /* UI-RELOC-10 (2026-12-22): Modulation moved to the settings
     page's 環境 B17 pane (components/controlPanelSettingsModulation.tsx). */
  {
    id: 'performance',
    category: 'perform',
    titleId: 'play.render.perfHeading',
    shortName: 'Performance',
    deferred: true,
    pinSheet: true,
    render: (props) => <PerformanceSection config={props.config} onApplyConfig={props.onApplyConfig} onApplyConfigSilent={props.onApplyConfigSilent} />,
  },
  {
    id: 'export',
    category: 'output',
    titleId: 'play.graph.exportTitle',
    shortName: 'Export',
    deferred: true,
    pinSheet: true,
    render: (props) => <ExportSection captureRef={props.pointCloudCaptureRef} config={props.config} updateConfig={props.updateConfig} />,
  },
  {
    id: 'csg',
    category: 'edit',
    titleId: 'play.graph.csgTitle',
    shortName: 'CSG',
    deferred: true,
    pinSheet: true,
    render: (props) => <CsgSection config={props.config} updateConfig={props.updateConfig} />,
  },
  {
    id: 'history',
    category: 'output',
    titleId: 'play.tools.historyTitle',
    shortName: 'History',
    deferred: true,
    pinSheet: false,
    render: (props) => (
      <HistorySection
        entries={props.configHistoryEntries}
        config={props.config}
        onApplyConfig={props.onApplyConfig}
        onClearConfigHistory={props.onClearConfigHistory}
      />
    ),
  },
  {
    id: 'breeding',
    category: 'create',
    titleId: 'play.generation.breedingTitle',
    shortName: 'Breeding',
    deferred: true,
    pinSheet: true,
    render: (props) => (
      <BreedingSection
        presets={props.presets}
        config={props.config}
        isPublicLibrary={props.isPublicLibrary}
        onApplyConfig={props.onApplyConfig}
        onSaveBredPreset={props.onSaveBredPreset}
      />
    ),
  },
  {
    id: 'partial-apply',
    category: 'create',
    titleId: 'preset.partialApply.heading',
    shortName: 'Partial Apply',
    deferred: true,
    pinSheet: true,
    render: (props) => (
      <PartialApplySection
        presets={props.presets}
        config={props.config}
        isPublicLibrary={props.isPublicLibrary}
        onApplyConfig={props.onApplyConfig}
        onSaveBredPreset={props.onSaveBredPreset}
      />
    ),
  },
  {
    id: 'prompt-draft',
    category: 'create',
    titleId: 'play.graph.promptTitle',
    shortName: 'Prompt Draft',
    deferred: true,
    pinSheet: true,
    render: (props) => (
      <PromptDraftSection
        config={props.config}
        presets={props.presets}
        isPublicLibrary={props.isPublicLibrary}
        onApplyConfig={props.onApplyConfig}
        onSaveBredPreset={props.onSaveBredPreset}
      />
    ),
  },
  /* UI-RELOC-2 (2026-12-20): Keyboard Shortcuts moved to the settings
     page's 環境 B9 pane (components/controlPanelSettingsKeyboardShortcuts.tsx). */
  {
    id: 'graph',
    category: 'edit',
    titleId: 'play.graph.nodeGraphTitle',
    shortName: 'Node Graph',
    deferred: true,
    pinSheet: true,
    render: (props) => <GraphSection config={props.config} updateConfig={props.updateConfig} updateMotionArray={props.updateMotionArray} isPublicLibrary={props.isPublicLibrary} />,
  },
  {
    id: 'similarity',
    category: 'create',
    titleId: 'play.render.similarityHeading',
    shortName: 'Similarity Map',
    deferred: true,
    pinSheet: true,
    render: (props) => <SimilaritySection presets={props.presets} activePresetId={props.activePresetId} onLoadPreset={props.onLoadPreset} />,
  },
  {
    id: 'expression-map',
    category: 'create',
    titleId: 'play.generation.expressionMapTitle',
    shortName: 'Expression Map',
    deferred: true,
    pinSheet: true,
    render: (props) => <ExpressionMap config={props.config} presets={props.presets} isPublicLibrary={props.isPublicLibrary} onSaveBredPreset={props.onSaveBredPreset} />,
  },
];

/** All 20 Play sections in sheet order (immediate first, then deferred). */
export const PLAY_SECTIONS: PlaySectionDescriptor[] = [
  ...PLAY_SECTIONS_IMMEDIATE,
  ...PLAY_SECTIONS_DEFERRED,
];

/**
 * Unit #483 (H-2): build the reveal firing for one Home-field
 * section row from the shared descriptor list. The label is the
 * section's heading text resolved in the UI language current at
 * click time (lib/i18n's imperative `t`), so the receiver's first
 * matching stage — exact equality — hits in both languages (the
 * fixed heading table, expanded-ruler/h2-heading-strings-agy-
 * 20261223.md §1). Short names and fixed one-language strings are
 * never passed: they fall back to the weaker prefix stage or miss
 * outright in the other language. The tab is always 'play' — the
 * field lists Play sections only. An unknown section id builds
 * nothing (null), so a stale row can never fire a stray reveal.
 * The firing itself stays on ControlPanel's single dispatchReveal
 * path; this helper only assembles its detail.
 */
export interface PlaySectionRevealDetail {
  tab: 'play';
  label: string;
}

export const buildPlaySectionReveal = (sectionId: string): PlaySectionRevealDetail | null => {
  const section = PLAY_SECTIONS.find((entry) => entry.id === sectionId);
  if (!section) return null;
  return { tab: 'play', label: t(section.titleId) };
};

/**
 * Unit #484 (H-3): whether opening the section from the shelf Home
 * field pins the sheet. The line is carried per section in the
 * descriptor list above (brief-484-h3-sheet-pin-20261224 §2): a
 * section whose work continues in the sheet pins it, while the two
 * read-only sections (Clean Output, History) stay transient. An
 * unknown id pins nothing, matching buildPlaySectionReveal's
 * build-nothing rule for stale rows.
 */
export const playSectionPinsSheet = (sectionId: string): boolean => {
  const section = PLAY_SECTIONS.find((entry) => entry.id === sectionId);
  return section ? section.pinSheet : false;
};
