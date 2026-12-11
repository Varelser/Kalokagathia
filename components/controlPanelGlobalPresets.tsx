import React from 'react';
import { Bookmark, Download, FolderOpen, Pause, Save } from 'lucide-react';
import { PRESET_CATEGORY_OPTIONS, getPresetCategories, getPresetPerformanceTier, getPresetSearchText, presetCategoryLabel } from '../lib/presetCatalog';
import { PRESET_HIERARCHY, filterPresetsByHierarchy, getPresetHierarchyPlacement } from '../lib/presetHierarchy';
import { PARTIAL_GROUPS } from '../lib/presetPartial';
import {
  PRESET_REUSE_UNITS_CHANGED_EVENT,
  applyPresetReuseUnit,
  createPresetReuseUnit,
  createPresetReuseUnitFromGroups,
  listReuseUnitCandidateKeys,
  mergePresetReuseUnits,
  parsePresetReuseUnits,
  serializePresetReuseUnits,
  type PresetReuseUnit,
} from '../lib/presetReuseUnits';
import { saveBlobFile } from '../lib/platformFeatures';
import { useT } from '../lib/i18n';
import { Slider } from './controlPanelParts';
import { ControlPanelPresetCard } from './controlPanelPresetCard';
import { ControlPanelUserPresets } from './controlPanelUserPresets';
import { ControlPanelPresetLibraryIO } from './controlPanelPresetLibraryIO';
import { ControlPanelContentProps, NoticeBanner } from './controlPanelTabsShared';

/**
 * Named reuse units (Layer 1 WP10 phase C wiring of the
 * phase-B grammar in lib/presetReuseUnits.ts): a fixed
 * partial-apply group selection frozen under a name, captured
 * from the current config and re-applied later. Definitions
 * are setup-side data — they persist under their own
 * localStorage key (the user-parameters / designer-blocks
 * discipline), never inside config or preset records, and no
 * config key is registered for them. Applying goes through
 * onApplyConfig with the lib's pure apply result, exactly
 * like partial apply: the panel never writes the base config
 * itself.
 */
const REUSE_UNITS_STORAGE_KEY = 'kalokagathia.presetReuseUnits.v1';

function loadStoredReuseUnits(): PresetReuseUnit[] {
  try {
    return parsePresetReuseUnits(window.localStorage.getItem(REUSE_UNITS_STORAGE_KEY));
  } catch {
    return [];
  }
}

function storeReuseUnits(units: PresetReuseUnit[]): boolean {
  try {
    window.localStorage.setItem(REUSE_UNITS_STORAGE_KEY, serializePresetReuseUnits(units));
    return true;
  } catch {
    return false;
  }
}

export const GlobalPresetsSection: React.FC<ControlPanelContentProps> = ({
  config,
  updateConfig,
  activePresetId,
  editingPresetId,
  editingPresetName,
  formatPresetDate,
  handleCreatePreset,
  handleLibraryFileChange,
  onPickLibraryFile,
  savedLibraryFileName,
  onReloadSavedLibraryFile,
  onForgetSavedLibraryFile,
  handleStartRename,
  handleSubmitRename,
  isPresetDirty,
  isPresetTransitioning,
  isPublicLibrary,
  libraryImportMode,
  libraryInputRef,
  libraryNotice,
  onAddPresetToSequence,
  onApplyConfig,
  onDeletePreset,
  onDismissLibraryNotice,
  onDuplicatePreset,
  onExportLibrary,
  onLoadPreset,
  onOverwritePreset,
  onPresetBlendDurationChange,
  onSyncApplyPresets,
  onSyncNotice,
  onStopPresetTransition,
  onTransitionToPreset,
  presetBlendDuration,
  presetName,
  presets,
  setEditingPresetId,
  setEditingPresetName,
  setLibraryImportMode,
  setPresetName,
  userPresets,
}) => {
  const t = useT();
  const [searchQuery, setSearchQuery] = React.useState('');
  const [categoryFilter, setCategoryFilter] = React.useState<(typeof PRESET_CATEGORY_OPTIONS)[number]>('All');
  // Hierarchy (系統 > 家族) narrowing, stage-4 slice S8. Both
  // stay null by default, in which case the list below is
  // exactly the pre-hierarchy behaviour.
  const [hierarchyLineageId, setHierarchyLineageId] = React.useState<string | null>(null);
  const [hierarchyFamilyId, setHierarchyFamilyId] = React.useState<string | null>(null);
  // Reuse units (WP10 phase C + batch3 max-scene-reuse): definitions held
  // in their own storage key; defaults to fixed-group selection, with opt-in
  // key-level authoring and standalone JSON export/import.
  const [reuseUnits, setReuseUnits] = React.useState<PresetReuseUnit[]>(() => loadStoredReuseUnits());
  const [reuseUnitName, setReuseUnitName] = React.useState('');
  const [reuseAuthorMode, setReuseAuthorMode] = React.useState<'groups' | 'keys'>('groups');
  const [reuseGroups, setReuseGroups] = React.useState<ReadonlySet<string>>(new Set(['motion']));
  const [reuseKeyQuery, setReuseKeyQuery] = React.useState('');
  const [reuseSelectedKeys, setReuseSelectedKeys] = React.useState<ReadonlySet<string>>(new Set());
  const [reuseNote, setReuseNote] = React.useState('');
  const reuseUnitsInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    const handleExternalChange = () => {
      setReuseUnits(loadStoredReuseUnits());
    };
    window.addEventListener(PRESET_REUSE_UNITS_CHANGED_EVENT, handleExternalChange);
    return () => {
      window.removeEventListener(PRESET_REUSE_UNITS_CHANGED_EVENT, handleExternalChange);
    };
  }, []);

  const candidateReuseKeys = React.useMemo(
    () => listReuseUnitCandidateKeys(config as unknown as Record<string, unknown>, reuseKeyQuery),
    [config, reuseKeyQuery],
  );

  const toggleReuseGroup = (id: string) => {
    setReuseGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleReuseKey = (key: string) => {
    setReuseSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleCreateReuseUnit = () => {
    const source = config as unknown as Record<string, unknown>;
    const unit = reuseAuthorMode === 'keys'
      ? createPresetReuseUnit({
          name: reuseUnitName.trim() || 'Reuse Unit',
          source,
          keys: Array.from(reuseSelectedKeys),
        })
      : createPresetReuseUnitFromGroups({
          name: reuseUnitName.trim() || 'Reuse Unit',
          source,
          groupIds: reuseGroups,
        });
    if (!unit) {
      setReuseNote(t('preset.groups.reuseNoItems'));
      return;
    }
    const next = [unit, ...reuseUnits];
    if (storeReuseUnits(next)) {
      setReuseUnits(next);
      setReuseUnitName('');
      if (reuseAuthorMode === 'keys') setReuseSelectedKeys(new Set());
      setReuseNote(t('preset.groups.reuseCreated', { name: unit.name, count: unit.keys.length }));
    } else {
      setReuseNote(t('preset.groups.reuseSaveFailed'));
    }
  };

  const handleExportReuseUnits = async () => {
    if (reuseUnits.length === 0) return;
    try {
      const serialized = serializePresetReuseUnits(reuseUnits);
      const blob = new Blob([serialized], { type: 'application/json' });
      const result = await saveBlobFile(
        blob,
        `kalokagathia-reuse-units-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
        { description: 'JSON reuse units', accept: { 'application/json': ['.json'] } },
      );
      if (result !== 'cancelled') {
        setReuseNote(t('preset.groups.reuseExported', { count: reuseUnits.length }));
      }
    } catch {
      setReuseNote(t('preset.groups.reuseExportFailed'));
    }
  };

  const handleImportReuseUnitsFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parsePresetReuseUnits(text);
      if (imported.length === 0) {
        setReuseNote(t('preset.groups.reuseImportInvalid'));
        return;
      }
      const merged = mergePresetReuseUnits(reuseUnits, imported);
      if (storeReuseUnits(merged.units)) {
        setReuseUnits(merged.units);
        setReuseNote(t('preset.groups.reuseImported', { added: merged.addedCount, updated: merged.updatedCount }));
      } else {
        setReuseNote(t('preset.groups.reuseSaveFailed'));
      }
    } catch {
      setReuseNote(t('preset.groups.reuseImportFailed'));
    }
  };

  const handleApplyReuseUnit = (unit: PresetReuseUnit) => {
    if (!onApplyConfig) return;
    onApplyConfig(applyPresetReuseUnit(config, unit));
    setReuseNote(t('preset.groups.reuseApplied', { name: unit.name, count: unit.keys.length }));
  };

  const handleDeleteReuseUnit = (unit: PresetReuseUnit) => {
    const next = reuseUnits.filter((item) => item.id !== unit.id);
    if (storeReuseUnits(next)) {
      setReuseUnits(next);
      setReuseNote(t('preset.groups.reuseDeleted', { name: unit.name }));
    } else {
      setReuseNote(t('preset.groups.reuseDeleteSaveFailed'));
    }
  };

  const hierarchyCounts = React.useMemo(() => {
    const byLineage = new Map<string, number>();
    const byFamily = new Map<string, number>();
    presets.forEach((preset) => {
      const placement = getPresetHierarchyPlacement(preset.id);
      if (!placement) return;
      byLineage.set(placement.lineageId, (byLineage.get(placement.lineageId) ?? 0) + 1);
      byFamily.set(placement.familyId, (byFamily.get(placement.familyId) ?? 0) + 1);
    });
    return { byLineage, byFamily };
  }, [presets]);

  const filteredPresets = React.useMemo(() => presets.filter((preset) => {
    const categories = getPresetCategories(preset);
    const matchesQuery = searchQuery.trim().length === 0 || getPresetSearchText(preset).includes(searchQuery.trim().toLowerCase());
    const matchesCategory = categoryFilter === 'All' || categories.includes(categoryFilter);
    return matchesQuery && matchesCategory;
  }), [categoryFilter, presets, searchQuery]);

  const visiblePresets = React.useMemo(
    () => filterPresetsByHierarchy(filteredPresets, { lineageId: hierarchyLineageId, familyId: hierarchyFamilyId }),
    [filteredPresets, hierarchyFamilyId, hierarchyLineageId],
  );

  const activeLineage = PRESET_HIERARCHY.lineages.find((lineage) => lineage.id === hierarchyLineageId) ?? null;

  return (
  <div>
    <h3 className="text-xs font-bold text-white/40 uppercase tracking-widest mb-4 flex items-center gap-2">
      <Bookmark size={12} /> Presets
    </h3>
    {isPublicLibrary ? (
      <div className="mb-3 rounded border border-white/10 bg-white/5 px-3 py-2 text-[10px] uppercase tracking-widest text-white/55">
        Public build: bundled presets are read-only. Update <code className="font-mono normal-case">public-library.json</code> from your private workspace and redeploy.
      </div>
    ) : (
      <div className="grid grid-cols-[1fr_auto] gap-2 mb-3">
        <input
          type="text"
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleCreatePreset();
            }
          }}
          placeholder={t('preset.groups.namePlaceholder')}
          className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-xs tracking-wide outline-none focus:border-white/40"
        />
        <button
          onClick={handleCreatePreset}
          disabled={!presetName.trim()}
          className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 bg-white text-black disabled:opacity-30 disabled:cursor-not-allowed"
        >
          {t('preset.groups.saveNew')}
        </button>
      </div>
    )}
    {isPublicLibrary && userPresets && (
      <ControlPanelUserPresets formatPresetDate={formatPresetDate} userPresetsApi={userPresets} />
    )}
    {!isPublicLibrary && activePresetId && (
      <div className="grid grid-cols-2 gap-2 mb-3">
        <button
          onClick={() => onOverwritePreset(activePresetId)}
          className="flex items-center justify-center gap-2 py-2 text-[10px] font-bold uppercase tracking-wider border border-white/20 rounded bg-white/5 hover:bg-white/10 transition-colors"
        >
          <Save size={14} />
          Overwrite
        </button>
        <button
          onClick={isPresetTransitioning ? onStopPresetTransition : undefined}
          disabled={!isPresetTransitioning}
          className="flex items-center justify-center gap-2 py-2 text-[10px] font-bold uppercase tracking-wider border border-white/20 rounded bg-white/5 hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <Pause size={14} />
          Stop Morph
        </button>
      </div>
    )}
    <Slider
      label="Preset Morph Seconds"
      value={presetBlendDuration}
      min={0.2}
      max={8}
      step={0.1}
      onChange={onPresetBlendDurationChange}
    />
    <div className="mb-1 mt-2 text-[9px] uppercase tracking-widest opacity-60">{t('preset.groups.transitionShapeLabel')}</div>
    <select
      value={config.presetTransitionShape}
      onChange={(e) => updateConfig('presetTransitionShape', e.target.value as typeof config.presetTransitionShape)}
      className="mb-3 w-full cursor-pointer rounded border border-white/20 bg-black/40 px-2 py-1.5 text-[11px] text-white/90 outline-none focus:border-white/40"
    >
      <option value="crossfade">{t('preset.groups.shapeCrossfade')}</option>
      <option value="wipe">{t('preset.groups.shapeWipe')}</option>
      <option value="dissolve">{t('preset.groups.shapeDissolve')}</option>
      <option value="circle">{t('preset.groups.shapeCircle')}</option>
    </select>
    <div className="mt-1 text-[9px] leading-relaxed text-white/40">
      {t('preset.groups.transitionShapeNote')}
    </div>
    {!isPublicLibrary && (
      <ControlPanelPresetLibraryIO
        handleLibraryFileChange={handleLibraryFileChange}
        libraryImportMode={libraryImportMode}
        libraryInputRef={libraryInputRef}
        libraryNotice={libraryNotice}
        onDismissLibraryNotice={onDismissLibraryNotice}
        onExportLibrary={onExportLibrary}
        setLibraryImportMode={setLibraryImportMode}
        onLoadLibraryFile={onPickLibraryFile
          ? (fallbackOpen) => onPickLibraryFile(libraryImportMode, fallbackOpen)
          : undefined}
        savedLibraryFileName={savedLibraryFileName}
        onReloadSavedLibraryFile={onReloadSavedLibraryFile
          ? () => onReloadSavedLibraryFile(libraryImportMode)
          : undefined}
        onForgetSavedLibraryFile={onForgetSavedLibraryFile}
        presets={presets}
        onSyncApplyPresets={onSyncApplyPresets}
        onSyncNotice={onSyncNotice}
      />
    )}
    {isPublicLibrary && <NoticeBanner notice={libraryNotice} onDismiss={onDismissLibraryNotice} className="mt-4" />}
    {!isPublicLibrary && onApplyConfig && (
      <div className="mt-4 rounded border border-white/10 bg-white/5 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="text-[10px] uppercase tracking-widest font-bold text-white/70">
            {t('preset.groups.reuseHeading')}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setReuseAuthorMode('groups')}
              className={`px-2 py-0.5 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                reuseAuthorMode === 'groups'
                  ? 'border-transparent bg-white text-black'
                  : 'border-white/15 bg-transparent text-white/55 hover:border-white/35'
              }`}
            >
              {t('preset.groups.reuseModeGroups')}
            </button>
            <button
              type="button"
              onClick={() => setReuseAuthorMode('keys')}
              className={`px-2 py-0.5 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                reuseAuthorMode === 'keys'
                  ? 'border-transparent bg-white text-black'
                  : 'border-white/15 bg-transparent text-white/55 hover:border-white/35'
              }`}
            >
              {t('preset.groups.reuseModeKeys')}
            </button>
          </div>
        </div>
        <p className="mb-3 text-[10px] leading-relaxed text-white/40">
          {t('preset.groups.reuseDescription')}
        </p>
        <input
          ref={reuseUnitsInputRef}
          type="file"
          accept="application/json"
          onChange={handleImportReuseUnitsFile}
          className="hidden"
        />
        <div className="grid grid-cols-2 gap-2 mb-3">
          <button
            type="button"
            onClick={handleExportReuseUnits}
            disabled={reuseUnits.length === 0}
            className="flex items-center justify-center gap-1.5 py-1.5 text-[10px] font-bold uppercase rounded border border-white/20 bg-white/5 hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Download size={12} /> {t('preset.groups.reuseExport')}
          </button>
          <button
            type="button"
            onClick={() => reuseUnitsInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 py-1.5 text-[10px] font-bold uppercase rounded border border-white/20 bg-white/5 hover:bg-white/10 transition-colors"
          >
            <FolderOpen size={12} /> {t('preset.groups.reuseImport')}
          </button>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-2 mb-2">
          <input
            type="text"
            value={reuseUnitName}
            onChange={(event) => setReuseUnitName(event.target.value)}
            placeholder={t('preset.groups.reuseNamePlaceholder')}
            className="w-full rounded border border-white/10 bg-black/20 px-3 py-2 text-xs outline-none focus:border-white/35"
          />
          <button
            onClick={handleCreateReuseUnit}
            disabled={reuseAuthorMode === 'groups' ? reuseGroups.size === 0 : reuseSelectedKeys.size === 0}
            className="px-3 py-2 text-[10px] font-bold uppercase rounded border border-white/20 bg-white text-black disabled:opacity-30 disabled:cursor-not-allowed"
          >
            {t('preset.groups.reuseCreate')}
          </button>
        </div>
        {reuseAuthorMode === 'groups' ? (
          <div className="flex flex-wrap gap-2 mb-3">
            {PARTIAL_GROUPS.map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() => toggleReuseGroup(group.id)}
                title={group.description}
                className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                  reuseGroups.has(group.id)
                    ? 'border-transparent bg-white text-black'
                    : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
                }`}
              >
                {group.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="mb-3">
            <div className="mb-2 flex items-center gap-2">
              <input
                type="text"
                value={reuseKeyQuery}
                onChange={(event) => setReuseKeyQuery(event.target.value)}
                placeholder={t('preset.groups.reuseKeySearchPlaceholder')}
                className="flex-1 rounded border border-white/10 bg-black/20 px-2.5 py-1.5 text-[11px] outline-none focus:border-white/35"
              />
              <span className="text-[10px] text-white/50 whitespace-nowrap">
                {t('preset.groups.reuseKeySelectedCount', { count: reuseSelectedKeys.size })}
              </span>
              {reuseSelectedKeys.size > 0 && (
                <button
                  type="button"
                  onClick={() => setReuseSelectedKeys(new Set())}
                  className="px-2 py-1 text-[9px] uppercase tracking-widest rounded border border-white/15 text-white/60 hover:border-white/35"
                >
                  {t('preset.groups.reuseKeyClear')}
                </button>
              )}
            </div>
            <div className="max-h-36 overflow-y-auto rounded border border-white/10 bg-black/20 p-1.5 flex flex-wrap gap-1.5">
              {candidateReuseKeys.length === 0 ? (
                <span className="text-[10px] text-white/35 px-1 py-0.5">{t('preset.groups.reuseKeyNoMatch')}</span>
              ) : (
                candidateReuseKeys.slice(0, 120).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleReuseKey(key)}
                    className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                      reuseSelectedKeys.has(key)
                        ? 'border-transparent bg-white text-black'
                        : 'border-white/15 bg-transparent text-white/65 hover:border-white/35 hover:text-white/90'
                    }`}
                  >
                    {key}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        {reuseUnits.length > 0 ? (
          <div className="flex flex-col gap-1">
            {reuseUnits.map((unit) => (
              <div key={unit.id} className="flex flex-wrap items-center gap-2 rounded border border-white/10 px-2 py-1.5">
                <span className="text-[11px] text-white/85">{unit.name}</span>
                <span className="text-[10px] text-white/40">
                  {t('preset.groups.reuseItemCount', { count: unit.keys.length })} · {new Date(unit.createdAt).toLocaleDateString()}
                </span>
                <span className="flex-1" />
                <button
                  onClick={() => handleApplyReuseUnit(unit)}
                  className="px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10"
                >
                  {t('settings.apply')}
                </button>
                <button
                  onClick={() => handleDeleteReuseUnit(unit)}
                  className="px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10"
                >
                  {t('settings.delete')}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[10px] text-white/35">{t('preset.groups.reuseEmpty')}</p>
        )}
        {reuseNote && <p className="mt-2 text-[11px] text-white/55">{reuseNote}</p>}
      </div>
    )}
    <div className="mt-4 rounded border border-white/10 bg-white/5 p-3">
      <div className="mb-3 text-[10px] uppercase tracking-widest font-bold text-white/70">
        Browse Library
      </div>
      <input
        type="text"
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        placeholder="Search presets, motions, or categories"
        className="mb-3 w-full rounded border border-white/10 bg-black/20 px-3 py-2 text-xs outline-none focus:border-white/35"
      />
      <div className="flex flex-wrap gap-2">
        {PRESET_CATEGORY_OPTIONS.map((category) => (
          <button
            key={category}
            onClick={() => setCategoryFilter(category)}
            className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
              categoryFilter === category
                ? 'border-transparent bg-white text-black'
                : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
            }`}
          >
            {presetCategoryLabel(category)}
          </button>
        ))}
      </div>
      <div className="mt-4 border-t border-white/10 pt-3">
        <div className="mb-2 text-[9px] uppercase tracking-widest text-white/40">
          {t('preset.groups.hierarchyHeading')}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => { setHierarchyLineageId(null); setHierarchyFamilyId(null); }}
            className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
              hierarchyLineageId === null
                ? 'border-transparent bg-white text-black'
                : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
            }`}
          >
            All
          </button>
          {PRESET_HIERARCHY.lineages.map((lineage) => (
            <button
              key={lineage.id}
              onClick={() => { setHierarchyLineageId(lineage.id); setHierarchyFamilyId(null); }}
              className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                hierarchyLineageId === lineage.id
                  ? 'border-transparent bg-white text-black'
                  : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
              }`}
            >
              {lineage.label} ({hierarchyCounts.byLineage.get(lineage.id) ?? 0})
            </button>
          ))}
        </div>
        {activeLineage && (
          <div className="mt-2 flex flex-wrap gap-2 pl-3">
            <button
              onClick={() => setHierarchyFamilyId(null)}
              className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                hierarchyFamilyId === null
                  ? 'border-transparent bg-white text-black'
                  : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
              }`}
            >
              All Families
            </button>
            {activeLineage.families.map((family) => (
              <button
                key={family.id}
                onClick={() => setHierarchyFamilyId(family.id)}
                className={`px-2 py-1 text-[9px] uppercase tracking-widest rounded border transition-colors ${
                  hierarchyFamilyId === family.id
                    ? 'border-transparent bg-white text-black'
                    : 'border-white/15 bg-transparent text-white/55 hover:border-white/35 hover:text-white/80'
                }`}
              >
                {family.label} ({hierarchyCounts.byFamily.get(family.id) ?? 0})
              </button>
            ))}
          </div>
        )}
        {hierarchyLineageId === 'designer-templates' && (
          <div className="mt-2 text-[10px] leading-relaxed text-white/40">
            {t('preset.groups.designerTemplatesNote')}
          </div>
        )}
      </div>
      <div className="mt-3 text-[10px] uppercase tracking-widest text-white/40">
        Showing {visiblePresets.length} of {presets.length}
      </div>
    </div>
    <div className="space-y-2 max-h-72 overflow-y-auto pr-1 mt-4">
      {visiblePresets.length === 0 ? (
        <div className="border border-dashed border-white/10 rounded p-3 text-[10px] uppercase tracking-widest text-white/35">
          {presets.length === 0
            ? (isPublicLibrary ? 'No bundled public presets yet.' : 'No saved presets yet.')
            : 'No presets match the current search/filter.'}
        </div>
      ) : visiblePresets.map((preset) => (
        <ControlPanelPresetCard
          key={preset.id}
          activePresetId={activePresetId}
          categories={getPresetCategories(preset)}
          editingPresetId={editingPresetId}
          editingPresetName={editingPresetName}
          formatPresetDate={formatPresetDate}
          handleStartRename={handleStartRename}
          handleSubmitRename={handleSubmitRename}
          isPresetDirty={isPresetDirty}
          isPublicLibrary={isPublicLibrary}
          onAddPresetToSequence={onAddPresetToSequence}
          onDeletePreset={onDeletePreset}
          onDuplicatePreset={onDuplicatePreset}
          onLoadPreset={onLoadPreset}
          onTransitionToPreset={onTransitionToPreset}
          performanceTier={getPresetPerformanceTier(preset)}
          preset={preset}
          setEditingPresetId={setEditingPresetId}
          setEditingPresetName={setEditingPresetName}
        />
      ))}
    </div>
  </div>
  );
};
