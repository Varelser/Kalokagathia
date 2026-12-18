/**
 * Declaration tables for the settings page's own search entries
 * (audit R2-SETTINGS-INDEX findings 1-1 / 2-1 / 4-1).
 *
 * One table per surface, shared by the renderer (the page wraps each
 * row in data-settings-anchor from ENV_ROWS) and the search
 * (lib/settingsIndex.ts reads the same table). A row that is rendered
 * but not declared, or declared but not rendered, fails
 * scripts/settings-index-declarations.test.mjs.
 */

import type { UiStringId } from './uiStrings';

export type EnvGroupId = 's1' | 's2' | 's3' | 'b4' | 'b5' | 'b6' | 'b7';

export interface EnvRowDef {
  /** data-settings-anchor on the page; also the search result anchor */
  anchor: string;
  /** the 環境 group (pane) the row is rendered in */
  group: EnvGroupId;
  /** display label — both languages are searchable, the current one is the title */
  labelId: UiStringId;
  /** extra search words (either language, matched case-insensitively) */
  aliases: string[];
  /** config key when the row edits a config value (changed-only filter,
   *  key-name search); null for props / localStorage / store state */
  configKey: string | null;
}

export const ENV_ROWS: EnvRowDef[] = [
  // S1 — app state (props / localStorage), not config keys
  { anchor: 'env-deckMode', group: 's1', labelId: 'settings.deckModeLabel', aliases: ['basic', 'pro', 'deck', '表示モード'], configKey: null },
  { anchor: 'env-edgePins', group: 's1', labelId: 'settings.edgePinsHeading', aliases: ['pin', 'ピン', '固定'], configKey: null },
  { anchor: 'env-sheetHeight', group: 's1', labelId: 'settings.sheetHeightHeading', aliases: ['sheet', 'シート', '高さ', 'height'], configKey: null },
  { anchor: 'env-font', group: 's1', labelId: 'settings.fontLabel', aliases: ['書体', 'typeface', 'ふぉんと'], configKey: null },
  { anchor: 'env-monochrome', group: 's1', labelId: 'settings.monoLabel', aliases: ['白黒', 'モノクロ', 'grayscale', 'グレースケール', 'binary', '二値'], configKey: null },
  { anchor: 'env-language', group: 's1', labelId: 'settings.languageLabel', aliases: ['言語', 'language', '日本語', 'english', '英語'], configKey: null },
  { anchor: 'env-density', group: 's1', labelId: 'settings.densityLabel', aliases: ['密度', 'compact', 'comfortable', 'コンパクト', '余白', 'spacing'], configKey: null },
  { anchor: 'env-workspaces', group: 's1', labelId: 'settings.workspacesHeading', aliases: ['ワークスペース', 'workspace', '作業環境', '環境の保存'], configKey: null },
  // S2 — export defaults
  { anchor: 'env-exportScale', group: 's2', labelId: 'settings.exportScaleLabel', aliases: ['解像度', 'resolution', '倍率'], configKey: 'exportScale' },
  { anchor: 'env-exportTransparent', group: 's2', labelId: 'settings.exportTransparentLabel', aliases: ['透過', 'transparent', 'alpha', 'アルファ'], configKey: 'exportTransparent' },
  { anchor: 'env-videoFps', group: 's2', labelId: 'settings.videoFpsLabel', aliases: ['fps', 'フレームレート', 'frame rate', '動画'], configKey: null },
  { anchor: 'env-videoDuration', group: 's2', labelId: 'settings.videoDurationLabel', aliases: ['duration', '動画', '秒', 'seconds'], configKey: null },
  { anchor: 'env-videoTarget', group: 's2', labelId: 'settings.videoTargetLabel', aliases: ['sequence', 'シーケンス', '動画', 'video'], configKey: null },
  { anchor: 'env-stream', group: 's2', labelId: 'settings.streamTitle', aliases: ['stream', 'ストリーム', '配信', '録画', 'recording', 'bitrate', 'ビットレート', 'live canvas', 'stream fps', 'capture fps', 'obs url'], configKey: null },
  // S3 — determinism
  { anchor: 'env-gpgpuDeterministicMode', group: 's3', labelId: 'settings.detModeLabel', aliases: ['決定性', 'deterministic', '再現'], configKey: 'gpgpuDeterministicMode' },
  { anchor: 'env-gpgpuDeterministicFps', group: 's3', labelId: 'settings.detFpsLabel', aliases: ['決定性', 'deterministic', '固定fps'], configKey: 'gpgpuDeterministicFps' },
  { anchor: 'env-deterministicBackgroundMode', group: 's3', labelId: 'settings.detBgLabel', aliases: ['決定性', 'deterministic', '背景', 'background'], configKey: 'deterministicBackgroundMode' },
  // B4 — render quality
  { anchor: 'env-renderQuality', group: 'b4', labelId: 'settings.renderQualityLabel', aliases: ['品質', 'quality', 'draft', 'balanced', 'cinematic'], configKey: 'renderQuality' },
  { anchor: 'env-perfPresets', group: 'b4', labelId: 'settings.perfPresetsHeading', aliases: ['パフォーマンス', 'performance', 'preset', 'プリセット', 'optimize edit'], configKey: null },
  // B6 — user parameters
  { anchor: 'env-userParameters', group: 'b6', labelId: 'settings.b6Title', aliases: ['ユーザーパラメータ', 'user parameter', 'ユーザーパラメーター', '宣言'], configKey: null },
  // B7 — extensions master row (also reached by the word entry in settingsIndex)
  { anchor: 'env-gpgpuExtensionsEnabled', group: 'b7', labelId: 'settings.extTitle', aliases: ['拡張', 'extension', 'プラグイン', 'plugin'], configKey: 'gpgpuExtensionsEnabled' },
];

export const ENV_ROW_BY_ANCHOR: Map<string, EnvRowDef> = new Map(ENV_ROWS.map((row) => [row.anchor, row]));

/**
 * Panel sections that have a heading but no config key of their own
 * (finding 4-1). `label` is the heading's English head: the panel's
 * reveal pass finds the heading by exact / startsWith match on the
 * visible text ("Parameter Search · パラメータ検索" starts with it).
 * `component` names the file that renders `titleId`; the test greps
 * it, so a renamed or removed heading fails instead of going stale.
 */
export interface SectionEntryDef {
  label: string;
  titleId: UiStringId;
  tab: 'play';
  component: string;
  words: string[];
}

export const PLAY_SECTION_ENTRIES: SectionEntryDef[] = [
  { label: 'Parameter Search', titleId: 'play.tools.parameterSearchTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['パラメータ検索'] },
  { label: 'XY Pad', titleId: 'play.tools.xyPadTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['演奏パッド', 'xy'] },
  { label: 'History', titleId: 'play.tools.historyTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['履歴', 'undo', 'redo'] },
  { label: 'Data Source', titleId: 'play.tools.dataSourceTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['データ発生源', 'データ'] },
  { label: 'Point Cache', titleId: 'play.tools.pointCacheTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['ポイントキャッシュ'] },
  { label: 'State Cache', titleId: 'play.tools.stateCacheTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['状態キャッシュ', 'cache'] },
  { label: 'Initial State', titleId: 'play.tools.initialStateTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['初期状態'] },
  { label: 'Initial State (v2)', titleId: 'play.tools.initialStateV2Title', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['初期状態', '姿勢'] },
  { label: 'Checkpoint', titleId: 'play.tools.checkpointTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['チェックポイント', '完全再開'] },
  { label: 'State Cache Playback', titleId: 'play.tools.stateCachePlaybackTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['状態キャッシュ', '専用再生'] },
  { label: 'PRT', titleId: 'play.tools.prtTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['粒子フォーマット'] },
  { label: 'Alembic', titleId: 'play.tools.alembicTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['abc'] },
  { label: 'Mesh Series', titleId: 'play.tools.meshSeriesTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['時系列メッシュ'] },
  { label: 'Skinning', titleId: 'play.tools.skinningTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['等値面'] },
  { label: 'Trail Geometry', titleId: 'play.tools.trailTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['トレイル'] },
  { label: 'Texture Pack', titleId: 'play.tools.texturePackTitle', tab: 'play', component: 'controlPanelPlayTabTools.tsx', words: ['質感パック'] },
  { label: 'Note Actions', titleId: 'play.io.noteActionsTitle', tab: 'play', component: 'controlPanelPlayTabIo.tsx', words: ['ノート割り当て', 'midi'] },
  { label: 'Sequence Sync', titleId: 'play.io.sequenceSyncTitle', tab: 'play', component: 'controlPanelPlayTabIo.tsx', words: ['シーケンス同期', 'midi'] },
  { label: 'MIDI Output', titleId: 'play.io.midiOutputTitle', tab: 'play', component: 'controlPanelPlayTabIo.tsx', words: ['midi'] },
  { label: 'Live Bridge', titleId: 'play.io.ki11Title', tab: 'play', component: 'controlPanelPlayTabIo.tsx', words: ['ライブ橋', 'bridge'] },
  { label: 'Pipeline Canvas', titleId: 'graph.pipeline.title', tab: 'play', component: 'controlPanelPipelineCanvasSection.tsx', words: ['配線', 'ノードグラフ', 'node graph'] },
  { label: 'Event Rules', titleId: 'event.heading', tab: 'play', component: 'controlPanelEventRules.tsx', words: ['イベント'] },
  { label: 'Designer', titleId: 'design.heading', tab: 'play', component: 'controlPanelDesignerSection.tsx', words: ['ブロック構成'] },
  { label: 'Partial Apply', titleId: 'preset.partialApply.heading', tab: 'play', component: 'controlPanelPartialApply.tsx', words: ['部分適用', 'ブレンド', 'blend'] },
];
