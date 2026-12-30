import type { ParticleConfig, PresetRecord, PresetSequenceItem, ProjectData, ProjectExportSchema, ProjectUiState } from '../types';
import {
  normalizeConfig,
  normalizeSequenceDriveMode,
  normalizeSequenceDriveMultiplier,
  normalizeSequenceDriveStrengthMode,
  normalizeSequenceDriveStrengthOverride,
  normalizeSequenceTransitionEasing,
} from './appStateConfig';
import {
  DEFAULT_PROJECT_UI,
  PROJECT_DATA_VERSION,
  PROJECT_FORMAT_ID,
  PROJECT_MANIFEST_SCHEMA_VERSION,
  PROJECT_SERIALIZATION_SCHEMA_VERSION,
  PROJECT_STORAGE_KEY,
  PROJECT_STORAGE_KEY_LEGACY,
  isPlainObject,
  normalizePresetRecord,
  normalizeSequenceItem,
} from './projectStateShared';
import { buildProjectManifest, buildProjectManifestAsync, normalizeProjectManifest } from './projectStateManifest';
import { createChunkBudget, createYieldOnlyChunkBudget } from './projectAutosaveAsync';
import { buildProjectSerializationSnapshot, normalizeProjectSerializationSnapshot } from './projectSerializationSnapshot';
import { getHydratedPayload, isIndexedDbAvailable, isStorageHydrationSettled, LS_MIRROR_MAX_CHARS, putStoragePayload } from './storageDb';
import { expandPresetConfig } from './presetLibraryPersist';
import { getWorkspaceBundleForExport } from './workspaces';
import { getExtensionRecords } from './gpgpuExtensionStore';
import { buildExtensionProjectBlock, parseExtensionProjectBlock } from './gpgpuExtensionProject';
import { getPresetReuseUnitsBundleForExport, parsePresetReuseUnitsBundle } from './presetReuseUnits';
import { buildSurfacePaintProjectBlock, parseSurfacePaintProjectBlock } from './surfacePaintStore';


const PRESET_STORAGE_KEY = 'monosphere-presets-v1';
const PRESET_SEQUENCE_STORAGE_KEY = 'monosphere-preset-sequence-v1';
const MAX_LOCAL_STORAGE_PAYLOAD_CHARS = LS_MIRROR_MAX_CHARS;

function safelySetLocalStorageItem(key: string, value: unknown): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > MAX_LOCAL_STORAGE_PAYLOAD_CHARS) {
      console.warn(`Skipping oversized localStorage payload for ${key}.`);
      return false;
    }
    window.localStorage.setItem(key, serialized);
    return true;
  } catch (error) {
    console.warn(`Failed to persist ${key}:`, error);
    return false;
  }
}

function readLocalStorageJson(key: string): unknown {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    if (raw.length > MAX_LOCAL_STORAGE_PAYLOAD_CHARS) {
      console.warn(`Ignoring oversized localStorage payload for ${key}.`);
      return null;
    }
    return JSON.parse(raw);
  } catch (error) {
    console.warn(`Failed to read ${key}:`, error);
    return null;
  }
}

/**
 * Reads a payload as parsed JSON, preferring the IndexedDB copy once
 * hydration has settled (Phase 1 renewal): the IndexedDB string has no
 * length cap, while the localStorage read below keeps the legacy
 * 4,000,000-char guard for the fallback path. Returns null when neither
 * backend yields a payload.
 */
function readPayloadJson(key: string): unknown {
  const idbRaw = getHydratedPayload(key);
  if (typeof idbRaw === 'string') {
    try {
      return JSON.parse(idbRaw);
    } catch (error) {
      console.warn(`Failed to parse IndexedDB payload for ${key}:`, error);
    }
  }
  return readLocalStorageJson(key);
}

function parseRawArray(raw: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function dedupePresetRecords(records: PresetRecord[]): PresetRecord[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    if (seen.has(record.id)) return false;
    seen.add(record.id);
    return true;
  });
}

function dedupePresetSequence(items: PresetSequenceItem[]): PresetSequenceItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function buildReducedProjectPayload(project: ProjectData): Record<string, unknown> {
  return {
    version: project.version,
    schema: project.schema,
    exportedAt: project.exportedAt,
    name: project.name,
    currentConfig: project.currentConfig,
    activePresetId: project.activePresetId,
    presetBlendDuration: project.presetBlendDuration,
    sequenceLoopEnabled: project.sequenceLoopEnabled,
    presets: project.presets,
    presetSequence: project.presetSequence,
    ui: project.ui,
    ...(project.surfacePaint ? { surfacePaint: project.surfacePaint } : {}),
  };
}

function buildMinimalProjectPayload(project: ProjectData): Record<string, unknown> {
  const activePreset = project.presets.find((preset) => preset.id === project.activePresetId) ?? project.presets[0] ?? null;
  const minimalPresets = activePreset ? [activePreset] : [];
  const minimalPresetIds = new Set(minimalPresets.map((preset) => preset.id));
  return {
    version: project.version,
    schema: project.schema,
    exportedAt: project.exportedAt,
    name: project.name,
    currentConfig: project.currentConfig,
    activePresetId: activePreset?.id ?? null,
    presetBlendDuration: project.presetBlendDuration,
    sequenceLoopEnabled: project.sequenceLoopEnabled,
    presets: minimalPresets,
    presetSequence: project.presetSequence.filter((item) => minimalPresetIds.has(item.presetId)).slice(0, 1),
    ui: project.ui,
  };
}


function loadPersistedPresetRecords(): PresetRecord[] {
  if (typeof window === 'undefined') return [];

  const idbRaw = getHydratedPayload(PRESET_STORAGE_KEY);
  const idbParsed = typeof idbRaw === 'string' ? parseRawArray(idbRaw) : null;
  const parsed = idbParsed ?? readLocalStorageJson(PRESET_STORAGE_KEY);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  return dedupePresetRecords(
    parsed
      .filter((item): item is Partial<PresetRecord> & { id: string; name: string } => Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string'))
      .map((item) => normalizePresetRecord({ ...item, config: expandPresetConfig(item.config) as PresetRecord['config'] })),
  );
}

function loadPersistedPresetSequence(validPresetIds: Set<string>): PresetSequenceItem[] {
  if (typeof window === 'undefined') return [];

  const idbRaw = getHydratedPayload(PRESET_SEQUENCE_STORAGE_KEY);
  const idbParsed = typeof idbRaw === 'string' ? parseRawArray(idbRaw) : null;
  const parsed = idbParsed ?? readLocalStorageJson(PRESET_SEQUENCE_STORAGE_KEY);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  return dedupePresetSequence(
    parsed
      .filter((item): item is Partial<PresetSequenceItem> & { id: string; presetId: string } => Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.presetId === 'string'))
      .filter((item) => validPresetIds.has(item.presetId))
      .map((item) => ({
        id: item.id,
        presetId: item.presetId,
        label: typeof item.label === 'string' && item.label.trim().length > 0 ? item.label : 'Keyframe',
        // REVIEW2 S5/B-8: reject NaN / Infinity, not just non-numbers.
        holdSeconds: typeof item.holdSeconds === 'number' && Number.isFinite(item.holdSeconds) ? Math.max(0.2, item.holdSeconds) : 2,
        transitionSeconds: typeof item.transitionSeconds === 'number' && Number.isFinite(item.transitionSeconds) ? Math.max(0.05, item.transitionSeconds) : 1.5,
        transitionEasing: normalizeSequenceTransitionEasing(item.transitionEasing),
        screenSequenceDriveMode: normalizeSequenceDriveMode(item.screenSequenceDriveMode),
        screenSequenceDriveStrengthMode: normalizeSequenceDriveStrengthMode(item.screenSequenceDriveStrengthMode),
        screenSequenceDriveStrengthOverride: normalizeSequenceDriveStrengthOverride(item.screenSequenceDriveStrengthOverride),
        screenSequenceDriveMultiplier: normalizeSequenceDriveMultiplier(item.screenSequenceDriveMultiplier),
        keyframeConfig: item.keyframeConfig ? normalizeConfig(item.keyframeConfig) : null,
      })),
  );
}

function buildProjectExportSchema(options?: {
  migrationState?: ProjectExportSchema['migrationState'];
  migratedFromProjectDataVersion?: number | null;
  projectDataVersion?: number;
  manifestSchemaVersion?: number;
  serializationSchemaVersion?: number;
}): ProjectExportSchema {
  return {
    format: PROJECT_FORMAT_ID,
    projectDataVersion: options?.projectDataVersion ?? PROJECT_DATA_VERSION,
    manifestSchemaVersion: options?.manifestSchemaVersion ?? PROJECT_MANIFEST_SCHEMA_VERSION,
    serializationSchemaVersion: options?.serializationSchemaVersion ?? PROJECT_SERIALIZATION_SCHEMA_VERSION,
    migrationState: options?.migrationState ?? 'native',
    migratedFromProjectDataVersion: options?.migratedFromProjectDataVersion ?? null,
  };
}

export function parseProjectData(payload: unknown): ProjectData | null {
  if (!isPlainObject(payload) || !Array.isArray(payload.presets) || !Array.isArray(payload.presetSequence)) {
    return null;
  }

  const projectPayload = payload as Record<string, unknown>;

  // parseProjectData is intentionally lossless about duplicate ids and
  // orphan sequence references: import preparation
  // (prepareImportedProjectData) is the stage that repairs them, and the
  // Phase 5 fixtures assert that the raw input survives parse.
  const presets = (projectPayload.presets as unknown[])
    .filter((item): item is Partial<PresetRecord> & { id: string; name: string } => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { name?: unknown }).name === 'string'))
    .map(normalizePresetRecord);

  // REVIEW2 S5/E-5: the type predicate claims `id: string`, so the filter
  // must verify it — the same shape loadPersistedPresetSequence enforces.
  // Sequence items without a string id are dropped here instead of being
  // passed to normalizeSequenceItem with a missing/invalid id.
  const presetSequence = (projectPayload.presetSequence as unknown[])
    .filter((item): item is Partial<PresetSequenceItem> & { id: string; presetId: string } => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { presetId?: unknown }).presetId === 'string'))
    .map(normalizeSequenceItem);

  const uiPayload = isPlainObject(projectPayload.ui) ? projectPayload.ui : {};
  const ui: ProjectUiState = {
    isPlaying: typeof uiPayload.isPlaying === 'boolean' ? uiPayload.isPlaying : DEFAULT_PROJECT_UI.isPlaying,
    isPanelOpen: typeof uiPayload.isPanelOpen === 'boolean' ? uiPayload.isPanelOpen : DEFAULT_PROJECT_UI.isPanelOpen,
    videoExportMode: uiPayload.videoExportMode === 'current' ? 'current' : DEFAULT_PROJECT_UI.videoExportMode,
    // REVIEW2 S5/B-8: NaN / Infinity fall back to the defaults.
    videoDurationSeconds: typeof uiPayload.videoDurationSeconds === 'number' && Number.isFinite(uiPayload.videoDurationSeconds) ? Math.max(1, uiPayload.videoDurationSeconds) : DEFAULT_PROJECT_UI.videoDurationSeconds,
    videoFps: typeof uiPayload.videoFps === 'number' && Number.isFinite(uiPayload.videoFps) ? Math.max(12, Math.min(60, uiPayload.videoFps)) : DEFAULT_PROJECT_UI.videoFps,
  };

  const currentConfig = normalizeConfig(projectPayload.currentConfig as Partial<ParticleConfig> | undefined);
  const manifest = normalizeProjectManifest(projectPayload.manifest, currentConfig, presets, presetSequence);
  const existingVersion = typeof projectPayload.version === 'number' ? projectPayload.version : null;
  const schemaPayload = isPlainObject(projectPayload.schema) ? projectPayload.schema : null;
  const schema = buildProjectExportSchema({
    projectDataVersion: typeof schemaPayload?.projectDataVersion === 'number' ? schemaPayload.projectDataVersion : (existingVersion ?? PROJECT_DATA_VERSION),
    manifestSchemaVersion: typeof schemaPayload?.manifestSchemaVersion === 'number' ? schemaPayload.manifestSchemaVersion : manifest.schemaVersion,
    serializationSchemaVersion: typeof schemaPayload?.serializationSchemaVersion === 'number' ? schemaPayload.serializationSchemaVersion : (typeof manifest.serializationSchemaVersion === 'number' ? manifest.serializationSchemaVersion : PROJECT_SERIALIZATION_SCHEMA_VERSION),
    migrationState: schemaPayload?.format === PROJECT_FORMAT_ID && existingVersion === PROJECT_DATA_VERSION ? 'native' : 'migrated',
    migratedFromProjectDataVersion: schemaPayload?.format === PROJECT_FORMAT_ID && existingVersion === PROJECT_DATA_VERSION ? null : existingVersion,
  });

  const serialization = normalizeProjectSerializationSnapshot(
    projectPayload.serialization,
    currentConfig,
    schema.serializationSchemaVersion,
  );

  // UI shell stage 5: bundled workspaces pass through structurally;
  // entries are sanitized when merged into the local store
  // (lib/workspaces mergeWorkspaceBundle), never applied here.
  const workspacesPayload = isPlainObject(projectPayload.workspaces) ? projectPayload.workspaces : null;
  const workspaces: ProjectData['workspaces'] =
    workspacesPayload && isPlainObject(workspacesPayload.items)
      ? {
          version: 1,
          items: workspacesPayload.items as NonNullable<ProjectData['workspaces']>['items'],
        }
      : undefined;

  return {
    version: schema.projectDataVersion,
    schema,
    exportedAt: typeof projectPayload.exportedAt === 'string' ? projectPayload.exportedAt : new Date().toISOString(),
    name: typeof projectPayload.name === 'string' && projectPayload.name.trim().length > 0 ? projectPayload.name.trim() : 'Untitled Project',
    currentConfig,
    activePresetId: typeof projectPayload.activePresetId === 'string' ? projectPayload.activePresetId : null,
    presetBlendDuration: typeof projectPayload.presetBlendDuration === 'number' && Number.isFinite(projectPayload.presetBlendDuration) ? Math.max(0.2, projectPayload.presetBlendDuration) : 1.5,
    sequenceLoopEnabled: typeof projectPayload.sequenceLoopEnabled === 'boolean' ? projectPayload.sequenceLoopEnabled : true,
    presets,
    presetSequence,
    ui,
    serialization,
    manifest,
    workspaces,
    extensions: parseExtensionProjectBlock(projectPayload.extensions),
    reuseUnits: parsePresetReuseUnitsBundle(projectPayload.reuseUnits),
    surfacePaint: parseSurfacePaintProjectBlock(projectPayload.surfacePaint),
  };
}

// REVIEW2 S5/B-8: keys explicitly set to `undefined` in a partial UI
// state must not erase the defaults when spread over them.
function definedProjectUi(ui: Partial<ProjectUiState> | undefined): Partial<ProjectUiState> {
  if (!ui) return {};
  return Object.fromEntries(Object.entries(ui).filter(([, value]) => value !== undefined)) as Partial<ProjectUiState>;
}

export function buildProjectData(input: {
  name?: string;
  config: ParticleConfig;
  activePresetId: string | null;
  presetBlendDuration: number;
  sequenceLoopEnabled: boolean;
  presets: PresetRecord[];
  presetSequence: PresetSequenceItem[];
  ui?: Partial<ProjectUiState>;
}): ProjectData {
  const normalizedConfig = normalizeConfig(input.config);
  const normalizedPresets = input.presets.map(normalizePresetRecord);
  const normalizedSequence = input.presetSequence.map(normalizeSequenceItem);
  const manifest = buildProjectManifest(normalizedConfig, normalizedPresets, normalizedSequence);
  const schema = buildProjectExportSchema({
    projectDataVersion: PROJECT_DATA_VERSION,
    manifestSchemaVersion: manifest.schemaVersion,
    serializationSchemaVersion: manifest.serializationSchemaVersion,
    migrationState: 'native',
    migratedFromProjectDataVersion: null,
  });
  return {
    version: PROJECT_DATA_VERSION,
    schema,
    exportedAt: new Date().toISOString(),
    name: input.name?.trim() || 'Untitled Project',
    currentConfig: normalizedConfig,
    activePresetId: input.activePresetId,
    // REVIEW2 S5/B-8: NaN / Infinity fall back to the parse-side default.
    presetBlendDuration: Number.isFinite(input.presetBlendDuration) ? Math.max(0.2, input.presetBlendDuration) : 1.5,
    sequenceLoopEnabled: input.sequenceLoopEnabled,
    presets: normalizedPresets,
    presetSequence: normalizedSequence,
    ui: {
      ...DEFAULT_PROJECT_UI,
      ...definedProjectUi(input.ui),
    },
    serialization: buildProjectSerializationSnapshot(normalizedConfig, schema.serializationSchemaVersion),
    manifest,
    // UI shell stage 5: bundle the saved workspaces (when any) so a
    // project file carries its environments with it (D-06 idea 8).
    workspaces: getWorkspaceBundleForExport() ?? undefined,
    // EXT-3: the extensions this project references (undefined
    // when none are referenced — the saved shape is unchanged).
    extensions: buildExtensionProjectBlock(getExtensionRecords(), normalizedConfig.gpgpuExtensionsEnabled === true),
    // Named reuse units bundled when present (undefined when none —
    // the saved shape is unchanged).
    reuseUnits: getPresetReuseUnitsBundleForExport(),
    surfacePaint: buildSurfacePaintProjectBlock(),
  };
}

// Async twin of buildProjectData (autosave stage 6): identical
// composition and field order, with the preset normalization
// and the manifest computed in yielded slices. Pinned to deep
// equality with buildProjectData by
// scripts/autosave-async.test.mjs.
// Stage 8: the two halves run on different budgets. This
// module is the save path — it is invoked by the autosave
// scheduler (useProjectTransfer) and its writes land through
// saveProjectData — so the preset normalization loop below
// keeps the pausing budget (createChunkBudget): a save run
// still cannot starve the timer queue. The manifest build
// gets a yield-only budget instead: the same builder also
// runs on the load path, and the shared pausing budget
// measurably slowed that path's cadence (column-63
// bisection).
export async function buildProjectDataAsync(input: {
  name?: string;
  config: ParticleConfig;
  activePresetId: string | null;
  presetBlendDuration: number;
  sequenceLoopEnabled: boolean;
  presets: PresetRecord[];
  presetSequence: PresetSequenceItem[];
  ui?: Partial<ProjectUiState>;
}): Promise<ProjectData> {
  const budget = createChunkBudget();
  const normalizedConfig = normalizeConfig(input.config);
  const normalizedPresets: PresetRecord[] = [];
  for (const preset of input.presets) {
    normalizedPresets.push(normalizePresetRecord(preset));
    await budget.maybeYield();
  }
  const normalizedSequence = input.presetSequence.map(normalizeSequenceItem);
  const manifest = await buildProjectManifestAsync(normalizedConfig, normalizedPresets, normalizedSequence, createYieldOnlyChunkBudget());
  const schema = buildProjectExportSchema({
    projectDataVersion: PROJECT_DATA_VERSION,
    manifestSchemaVersion: manifest.schemaVersion,
    serializationSchemaVersion: manifest.serializationSchemaVersion,
    migrationState: 'native',
    migratedFromProjectDataVersion: null,
  });
  return {
    version: PROJECT_DATA_VERSION,
    schema,
    exportedAt: new Date().toISOString(),
    name: input.name?.trim() || 'Untitled Project',
    currentConfig: normalizedConfig,
    activePresetId: input.activePresetId,
    presetBlendDuration: Number.isFinite(input.presetBlendDuration) ? Math.max(0.2, input.presetBlendDuration) : 1.5,
    sequenceLoopEnabled: input.sequenceLoopEnabled,
    presets: normalizedPresets,
    presetSequence: normalizedSequence,
    ui: {
      ...DEFAULT_PROJECT_UI,
      ...definedProjectUi(input.ui),
    },
    serialization: buildProjectSerializationSnapshot(normalizedConfig, schema.serializationSchemaVersion),
    manifest,
    workspaces: getWorkspaceBundleForExport() ?? undefined,
    extensions: buildExtensionProjectBlock(getExtensionRecords(), normalizedConfig.gpgpuExtensionsEnabled === true),
    reuseUnits: getPresetReuseUnitsBundleForExport(),
    surfacePaint: buildSurfacePaintProjectBlock(),
  };
}

/**
 * R1 M-9: projects synthesized by loadProjectData's fallback (the stored
 * payload exists but does not parse). Tracked by object identity — the
 * previous consumer test was the name string 'Recovered Project', which
 * also matched a project the user had named that way. A WeakSet adds no
 * field to ProjectData, so serialization and every deep-equal stay as is.
 */
const recoveredProjects = new WeakSet<object>();

export function isRecoveredProject(project: ProjectData | null | undefined): boolean {
  return !!project && recoveredProjects.has(project);
}

export function loadProjectData(): ProjectData | null {
  if (typeof window === 'undefined') return null;

  try {
    const parsedPayload = readPayloadJson(PROJECT_STORAGE_KEY) ?? readLocalStorageJson(PROJECT_STORAGE_KEY_LEGACY);
    if (parsedPayload) {
      const parsed = parseProjectData(parsedPayload);
      if (parsed) {
        // The persisted snapshot is consumed directly by the UI without an
        // import-preparation pass, so keep the defensive cleanup that
        // parseProjectData used to apply here instead.
        const presets = dedupePresetRecords(parsed.presets);
        const validPresetIds = new Set(presets.map((preset) => preset.id));
        return {
          ...parsed,
          presets,
          presetSequence: dedupePresetSequence(parsed.presetSequence)
            .filter((item) => validPresetIds.has(item.presetId)),
        };
      }
    }
  } catch (error) {
    console.warn('Failed to load project snapshot:', error);
  }

  try {
    const presets = loadPersistedPresetRecords();
    const presetIds = new Set(presets.map((preset) => preset.id));
    const presetSequence = loadPersistedPresetSequence(presetIds);
    const recovered = buildProjectData({
      name: 'Recovered Project',
      config: normalizeConfig({}),
      activePresetId: null,
      presetBlendDuration: 1.5,
      sequenceLoopEnabled: true,
      presets,
      presetSequence,
      ui: DEFAULT_PROJECT_UI,
    });
    recoveredProjects.add(recovered);
    return recovered;
  } catch (error) {
    console.warn('Failed to build legacy project snapshot:', error);
    return null;
  }
}

/**
 * REVIEW2-ZOOM-FIX (finding 3): whether a real project payload is
 * persisted under PROJECT_STORAGE_KEY — IndexedDB first (via the
 * hydrated payload cache), then the localStorage mirror / legacy
 * key. loadProjectData() alone cannot answer this: it falls back
 * to a "Recovered Project" built from the preset records when no
 * payload exists, so the boot-time autosave restore in App.tsx
 * gates on this predicate first (mirroring hasPersistedPresetRecords
 * for the preset payload).
 */
export function hasPersistedProjectPayload(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof getHydratedPayload(PROJECT_STORAGE_KEY) === 'string') return true;
  if (readLocalStorageJson(PROJECT_STORAGE_KEY) !== null) return true;
  return readLocalStorageJson(PROJECT_STORAGE_KEY_LEGACY) !== null;
}

export function saveProjectData(project: ProjectData, preSerialized?: string) {
  if (typeof window === 'undefined') return;

  // IndexedDB is the primary store (Phase 1 renewal): the full payload is
  // written through storageDb, whose write queue itself waits for
  // hydration to settle, so an autosave fired during the first render can
  // never race the migration copy. Oversized projects now persist instead
  // of being silently reduced. storageDb also mirrors the payload into
  // localStorage while it fits the legacy cap.
  if (!isStorageHydrationSettled() || isIndexedDbAvailable()) {
    try {
      putStoragePayload(PROJECT_STORAGE_KEY, preSerialized ?? JSON.stringify(project));
      return;
    } catch (error) {
      // REVIEW2 S5/C-2: a project that cannot be serialized (circular
      // reference, BigInt, …) must not crash the save with an uncaught
      // exception. Fall through to the guarded localStorage tiers below:
      // their serializer is protected, and the reduced payloads may drop
      // the offending section entirely.
      console.warn('Failed to serialize project for IndexedDB save; falling back to localStorage tiers:', error);
    }
  }

  // Hydration settled without IndexedDB (private mode, old browser, …):
  // the legacy tiered localStorage saves, unchanged.
  if (safelySetLocalStorageItem(PROJECT_STORAGE_KEY, project)) {
    return;
  }

  const reducedPayload = buildReducedProjectPayload(project);
  if (safelySetLocalStorageItem(PROJECT_STORAGE_KEY, reducedPayload)) {
    return;
  }

  safelySetLocalStorageItem(PROJECT_STORAGE_KEY, buildMinimalProjectPayload(project));
}
