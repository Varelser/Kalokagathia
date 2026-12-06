/**
 * UI shell stage 7 (prototype): the shell's UI-string dictionary.
 *
 * Every entry carries both languages; Japanese is the authoring
 * language of the existing copy, English was written for stage 7.
 * Scope of THIS dictionary: the shell surfaces — top bar / rail /
 * shelf / transport chrome, the HUD's shell-side labels, the
 * settings page, the command palette, and app-level banners. Deep
 * panel sections keep their own copy for now; the measured remainder
 * is tracked by scripts/i18n-leak-check.mjs (see the stage-7
 * report). Parameter labels/descriptions are NOT here — they
 * resolve through the catalog (lib/i18n.ts catalog helpers).
 *
 * Ids are namespaced by surface: common.*, chrome.*, settings.*,
 * palette.*, app.*. Interpolation uses {name} placeholders.
 */

const UI_STRINGS_SHELL = {
  /* ---- common ---- */
  'common.on': { ja: 'オン', en: 'On' },
  'common.off': { ja: 'オフ', en: 'Off' },
  'common.opaque': { ja: '不透明', en: 'Opaque' },
  'common.transparent': { ja: '透過', en: 'Transparent' },
  'common.pin': { ja: 'ピン留めする（開いたまま固定）', en: 'Pin (keep open)' },
  'common.unpin': { ja: 'ピン留めを外す', en: 'Unpin' },
  'common.openInPanel': { ja: 'パネルで開く', en: 'Open in panel' },

  /* ---- tab names (rail / palette hints / settings) ---- */
  'tab.play': { ja: 'Play', en: 'Play' },
  'tab.global': { ja: 'Global', en: 'Global' },
  'tab.layer1': { ja: 'レイヤー1', en: 'Layer 1' },
  'tab.layer2': { ja: 'レイヤー2', en: 'Layer 2' },
  'tab.layer3': { ja: 'レイヤー3', en: 'Layer 3' },
  'tab.ambient': { ja: 'アンビエント', en: 'Ambient' },
  'tab.audio': { ja: '音', en: 'Audio' },
  'tab.ai': { ja: 'AI', en: 'AI' },

  /* ---- chrome: top bar ---- */
  'chrome.aiTabDescription': {
    ja: '言葉で指示してAIがパラメータを調整します。',
    en: 'Describe what you want in words and the AI adjusts the parameters.',
  },
  'chrome.openHeader': { ja: 'ヘッダーを開く', en: 'Open the header' },
  'chrome.tierTitle': { ja: '表示階層（Play / Design / Lab）', en: 'View tier (Play / Design / Lab)' },
  'chrome.deckModeTitle': {
    ja: 'Basic: 主要な設定だけ表示 / Pro: 全ての設定を表示（従来どおり）',
    en: 'Basic: show the main settings only / Pro: show everything',
  },
  'chrome.deckBasic': { ja: 'Basic 基本', en: 'Basic' },
  'chrome.deckPro': { ja: 'Pro 詳細', en: 'Pro' },
  'chrome.captionView': { ja: '視点', en: 'View' },
  'chrome.viewModeTitle': {
    ja: '2D/3D（投影）の切替。カメラと投影だけが変わり、シミュレーション状態には触りません',
    en: 'Switch 2D/3D projection. Only the camera and projection change; the simulation state is untouched',
  },
  'chrome.captionExecution': { ja: '実行', en: 'Execution' },
  'chrome.backendTitle': {
    ja: '計算バックエンドの要求。実効は右の「実効」表示が正直に出します（WebGPU が使えない場面では実効は WebGL のままです）',
    en: 'Requested compute backend. The “Effective” readout on the right reports what actually runs (it stays WebGL where WebGPU is unavailable)',
  },
  'chrome.effectiveTitle': {
    ja: 'いま実際に動いている計算経路（診断と同じ実行ルーティングの解決結果）',
    en: 'The compute path actually running now (same execution-routing resolution as the diagnostics)',
  },
  'chrome.effective': { ja: '実効: {engines}', en: 'Effective: {engines}' },
  'chrome.captionQuality': { ja: '品質', en: 'Quality' },
  'chrome.qualityTitle': { ja: '描画品質（全プリセット・全場面に効きます）', en: 'Render quality (applies to every preset and scene)' },
  'chrome.nodeGraph': { ja: 'ノードグラフ', en: 'Node Graph' },
  'chrome.nodeGraphTitle': {
    ja: 'ノードグラフ（配線キャンバス）の入口。別ウィンドウで開く操作は Play タブの配線節にあります',
    en: 'Node graph (wiring canvas) entry. The open-in-window control lives in the Play tab’s wiring section',
  },
  'chrome.cameraBackground': { ja: 'カメラ・背景', en: 'Camera · Background' },
  'chrome.cameraBackgroundTitle': { ja: 'カメラと背景のクイック切替パネルを開く', en: 'Open the camera & background quick-switch panel' },
  'chrome.workspaceTitle': { ja: '現在の作業環境（設定ページの S1 で保存・切替）', en: 'Current workspace (save and switch in S1 on the settings page)' },
  'chrome.noWorkspace': { ja: '環境なし', en: 'No workspace' },
  'chrome.settingsTitle': { ja: '設定（索引面：全項目を検索できます）', en: 'Settings (index surface: every item is searchable)' },
  'chrome.searchTitle': { ja: '検索（プリセット・パラメータ・操作、⌘K / Ctrl+K）', en: 'Search (presets, parameters, actions, ⌘K / Ctrl+K)' },
  'chrome.undoTitle': { ja: '元に戻す (Ctrl/Cmd+Z)', en: 'Undo (Ctrl/Cmd+Z)' },
  'chrome.redoTitle': { ja: 'やり直す (Ctrl/Cmd+Shift+Z)', en: 'Redo (Ctrl/Cmd+Shift+Z)' },
  'chrome.shareTitle': {
    ja: 'いまのプリセット（または調整した設定）へのリンクを共有します（対応環境では共有シート、なければコピー）',
    en: 'Share a link to the current preset (or your adjusted settings) — share sheet where supported, otherwise copy',
  },
  'chrome.share': { ja: '共有', en: 'Share' },
  'chrome.embedTitle': {
    ja: 'いまのシーンを外部サイト（note・ブログ等）に貼るための埋め込みコード（iframe）をコピーします',
    en: 'Copy embed code (iframe) for pasting the current scene into external sites (note, blogs, …)',
  },
  'chrome.embed': { ja: '埋め込み', en: 'Embed' },
  'chrome.streamTitle': {
    ja: 'いまのシーンの配信URL（OBSのブラウザソース用・背景透過）をコピーします。クロマキー合成にしたい場合はURLに &bg=key を付けると緑背景＋フルPostFxになります',
    en: 'Copy the streaming URL for the current scene (OBS browser source, transparent background). For chroma key, append &bg=key to the URL for a green background + full PostFx',
  },
  'chrome.stream': { ja: '配信', en: 'Stream' },
  'chrome.captionCamera': { ja: 'カメラ', en: 'Camera' },
  'chrome.cameraModeTitle': { ja: 'カメラの操作モード', en: 'Camera control mode' },
  'chrome.captionBackground': { ja: '背景', en: 'Background' },
  'chrome.backgroundTitle': {
    ja: '背景の出し方。詳しい調整は Main タブの Global Display 節にあります',
    en: 'How the background is presented. Detailed controls live in the Global Display section of the Main tab',
  },
  'chrome.bgSolid': { ja: '単色', en: 'Solid' },
  'chrome.bgGradient': { ja: 'グラデーション', en: 'Gradient' },
  'chrome.bgImage': { ja: '画像', en: 'Image' },
  'chrome.captionShape': { ja: '形', en: 'Shape' },
  'chrome.gradLinear': { ja: '直線', en: 'Linear' },
  'chrome.gradRadial': { ja: '放射', en: 'Radial' },
  'chrome.captionFit': { ja: '収め方', en: 'Fit' },
  'chrome.captionProjection': { ja: '投影', en: 'Projection' },
  'chrome.projFlat': { ja: '平面', en: 'Flat' },
  'chrome.projSphere': { ja: '球面', en: 'Sphere' },
  'chrome.captionDetBg': { ja: '決定性背景', en: 'Deterministic BG' },
  'chrome.detBgTitle': { ja: '書き出し・決定性キャプチャでの背景の扱い', en: 'Background handling for exports and deterministic captures' },

  /* ---- chrome: rail ---- */
  'chrome.openRail': { ja: 'レールを開く', en: 'Open the rail' },
  'chrome.zoomGroupTitle': { ja: '表示の拡大・縮小（カメラ距離）', en: 'Zoom in / out (camera distance)' },
  'chrome.zoomLabel': { ja: 'ズーム', en: 'Zoom' },
  'chrome.zoomInTitle': { ja: '拡大（カメラを寄せる）', en: 'Zoom in (move the camera closer)' },
  'chrome.zoomOutTitle': { ja: '縮小（カメラを引く）', en: 'Zoom out (move the camera back)' },
  'chrome.zoomResetTitle': { ja: '既定の距離（100%）に戻す', en: 'Reset to the default distance (100%)' },
  'chrome.wakeLockOn': { ja: '画面スリープ防止：オン（再生中のみ有効）', en: 'Keep screen awake: on (while playing only)' },
  'chrome.wakeLockOff': { ja: '画面スリープ防止：オフ', en: 'Keep screen awake: off' },
  'chrome.pipTitle': { ja: 'ミニ表示（Picture-in-Picture）', en: 'Mini view (Picture-in-Picture)' },
  'chrome.fullscreenExit': { ja: '全画面を終了', en: 'Exit full screen' },
  'chrome.fullscreenEnter': { ja: '全画面表示', en: 'Full screen' },
  'chrome.viewingModeTitle': { ja: '鑑賞モード（UIを隠す）— 画面タップで戻る', en: 'Viewing mode (hide the UI) — tap the screen to return' },
  'chrome.macroTitle': {
    ja: 'マクロつまみ：大きな知覚単位のつまみです。裏では複数の詳細パラメータが連動して動きます。',
    en: 'Macro knob: one large perceptual unit. Several detailed parameters move together behind it.',
  },

  /* ---- chrome: transport / sheet handle ---- */
  'chrome.collapseSheetTitle': { ja: '詳細パネルをたたむ', en: 'Collapse the detail panel' },
  'chrome.expandSheetTitle': { ja: '詳細パネルを開く', en: 'Open the detail panel' },
  'chrome.collapse': { ja: 'たたむ', en: 'Collapse' },
  'chrome.details': { ja: '詳細', en: 'Details' },

  /* ---- chrome: shelf ---- */
  'chrome.openShelf': { ja: 'プリセット棚を開く', en: 'Open the preset shelf' },
  'chrome.shelfHeading': { ja: 'Preset Shelf · プリセット棚', en: 'Preset Shelf' },
  'chrome.catalogTitle': { ja: '生成プリセットのカタログ（ギャラリー）を新しいタブで開く', en: 'Open the generated-preset catalog (gallery) in a new tab' },
  'chrome.shelfTabsAria': { ja: '棚のタブ', en: 'Shelf tabs' },
  'chrome.shelfFavorites': { ja: 'よく使う', en: 'Frequent' },
  'chrome.shelfPresets': { ja: 'プリセット', en: 'Presets' },
  'chrome.shelfUser': { ja: 'ユーザー', en: 'User' },
  'chrome.userPresetsPublicNote': {
    ja: 'ユーザープリセットは公開ビルドで使えます（このビルドでは Main タブ側の保存UIを使ってください）。',
    en: 'User presets are available in the public build (in this build, use the save UI on the Main tab).',
  },
  'chrome.pngCopied': { ja: 'PNGをコピーしました', en: 'PNG copied' },
  'chrome.copyFailed': { ja: 'コピーできませんでした', en: 'Could not copy' },
  'chrome.copying': { ja: 'コピー中…', en: 'Copying…' },
  'chrome.copyPngTitle': { ja: 'いまの画面をPNG画像としてクリップボードにコピーします', en: 'Copy the current frame to the clipboard as a PNG image' },
  'chrome.stillFormatAria': { ja: '静止画の形式', en: 'Still format' },
  'chrome.stillQualityAria': { ja: '静止画の品質', en: 'Still quality' },
  'chrome.stillAspectAria': { ja: '静止画のアスペクト比', en: 'Still aspect ratio' },
  'chrome.noteGuide': { ja: '技術・機能の網羅解説（note）→', en: 'Full technical & feature guide (note) →' },
  'chrome.shareFailed': { ja: '共有リンクを作れませんでした', en: 'Could not create a share link' },
  'chrome.shared': { ja: '共有しました', en: 'Shared' },
  'chrome.shareCopied': { ja: '共有リンクをコピーしました', en: 'Share link copied' },
  'chrome.sharePrompt': { ja: '共有リンク', en: 'Share link' },
  'chrome.embedFailed': { ja: '埋め込みコードを作れませんでした', en: 'Could not create the embed code' },
  'chrome.embedCopied': { ja: '埋め込みコードをコピーしました', en: 'Embed code copied' },
  'chrome.embedPrompt': { ja: '埋め込みコード', en: 'Embed code' },
  'chrome.streamFailed': { ja: '配信URLを作れませんでした', en: 'Could not create the streaming URL' },
  'chrome.streamCopied': { ja: '配信URLをコピーしました', en: 'Streaming URL copied' },
  'chrome.streamPrompt': { ja: '配信URL', en: 'Streaming URL' },
  'chrome.presetHudLabel': { ja: 'プリセット', en: 'Preset' },
  'chrome.generatedCollection': { ja: '生成コレクション', en: 'Generated collection' },
  'chrome.sheetResizeAria': {
    ja: 'シートの高さをドラッグで調整（ダブルクリックで既定に戻す）',
    en: 'Drag to adjust the sheet height (double-click to reset)',
  },
  'chrome.sheetResizeTitle': {
    ja: 'ドラッグで高さ調整 · ダブルクリックで既定に戻す',
    en: 'Drag to adjust height · double-click to reset',
  },
  'tabs.closeAll': { ja: 'すべて閉じる', en: 'Close all' },
  'tabs.audioViewTitle': {
    ja: 'Audio タブの表示: 節（スライダ）/ グラフ（配線）',
    en: 'Audio tab view: Sections (sliders) / Graph (wiring)',
  },
  'tabs.viewPanel': { ja: '節', en: 'Sections' },
  'tabs.viewGraph': { ja: 'グラフ', en: 'Graph' },
  'tabs.changedOnlyTitle': {
    ja: '読み込んだプリセットから変更した項目だけを表示（水色ドットが変更印）',
    en: 'Show only items changed from the loaded preset (the light-blue dot marks changes)',
  },
  'tabs.changedOnly': { ja: '変更だけ表示', en: 'Changed only' },
  'tabs.basicNote': {
    ja: 'Basic表示中: {count} 件の詳細設定を非表示（Pro 詳細で全て表示）',
    en: 'Basic view: {count} detailed settings hidden (Pro shows everything)',
  },
  'tabs.sharedViewNote': { ja: '共有リンクで表示中（AIオフ）', en: 'Viewing via a share link (AI off)' },
  'tabs.sheetTabsAria': { ja: 'シートのタブ', en: 'Sheet tabs' },
} as const;

const UI_STRINGS_SETTINGS = {
  /* ---- settings page: frame ---- */
  'settings.title': { ja: '設定', en: 'Settings' },
  'settings.titleAria': { ja: '設定', en: 'Settings' },
  'settings.closeAria': { ja: '設定を閉じる', en: 'Close settings' },
  'settings.searchPlaceholder': {
    ja: '設定を検索（パネル側の項目も届きます）',
    en: 'Search settings (panel items included)',
  },
  'settings.changedOnly': { ja: '変更点だけ表示', en: 'Changed only' },
  'settings.tabsAria': { ja: '設定ページのタブ', en: 'Settings tabs' },
  'settings.noMatches': { ja: '該当する設定がありません。', en: 'No matching settings.' },
  'settings.resultOnPage': { ja: 'ページ内', en: 'On this page' },
  'settings.resultToPanel': { ja: 'パネルへ', en: 'To panel' },
  'settings.changedAria': { ja: '変更あり', en: 'Changed' },
  'settings.tabEnv': { ja: '環境', en: 'Environment' },
  'settings.tabGlobal': { ja: '共通', en: 'Global' },
  'settings.tabAudio': { ja: '音', en: 'Audio' },
  'settings.hintEnvNative': { ja: '設定ページで編集 · 環境タブ', en: 'Edit on the settings page · Environment tab' },
  'settings.hintPageRow': { ja: '設定ページで編集 · {key}', en: 'Edit on the settings page · {key}' },
  'settings.hintReveal': { ja: 'パネルで開く · {key}', en: 'Open in panel · {key}' },
  'settings.hintSolver': { ja: '設定ページの入口 · 共通タブ', en: 'Entry on the settings page · Global tab' },
  'settings.hintPlaySection': { ja: 'パネルで開く · Play タブ', en: 'Open in panel · Play tab' },
  'settings.midiSectionTitle': { ja: 'MIDI 接続・割り当て', en: 'MIDI connections & assignments' },
  'settings.groupDisplaySectionTitle': { ja: 'グループ表示ルール（名前付きグループ）', en: 'Group display rules (named groups)' },
  'settings.oscSectionTitle': { ja: 'OSC 接続・割り当て', en: 'OSC connections & assignments' },
  'settings.primaryRowsNote': {
    ja: 'このタブの主要行だけを設定ページに置いています。残りの項目は検索からパネル側へ直接届きます。',
    en: 'Only this tab’s primary rows live on the settings page. Everything else is reached from search, straight into the panel.',
  },
  'settings.noRows': { ja: '表示できる行がありません。', en: 'No rows to show.' },

  /* ---- settings page: S1 ---- */
  'settings.s1Title': { ja: 'S1 作業環境・UI の既定', en: 'S1 Workspace & UI defaults' },
  'settings.s1Summary': {
    ja: '{mode} · フォント {font} · 白黒 {mono} · 密度 {density}{workspacePart}',
    en: '{mode} · Font {font} · Mono {mono} · Density {density}{workspacePart}',
  },
  'settings.s1SummaryWorkspace': { ja: ' · 環境「{name}」', en: ' · Workspace “{name}”' },
  'settings.deckModeLabel': { ja: '表示モード（Basic / Pro）', en: 'Display mode (Basic / Pro)' },
  'settings.edgePinsHeading': { ja: '辺のピン留め', en: 'Edge pinning' },
  'settings.edgePinsCurrent': {
    ja: '現在のピン留め: {list}（ピン留めした辺だけが次回も開きます）',
    en: 'Currently pinned: {list} (only pinned edges reopen next time)',
  },
  'settings.edgeTop': { ja: '上', en: 'Top' },
  'settings.edgeLeft': { ja: '左', en: 'Left' },
  'settings.edgeRight': { ja: '右', en: 'Right' },
  'settings.none': { ja: 'なし', en: 'none' },
  'settings.unpinAll': { ja: 'ピン留めをすべて解除', en: 'Unpin all' },
  'settings.sheetHeightHeading': { ja: 'シートの高さ', en: 'Sheet height' },
  'settings.resetDefault': { ja: '既定に戻す', en: 'Reset to default' },
  'settings.fontLabel': { ja: 'フォント', en: 'Font' },
  'settings.fontDefault': { ja: '既定', en: 'Default' },
  'settings.monoLabel': { ja: '白黒モード（UI のみ）', en: 'Monochrome (UI only)' },
  'settings.monoOff': { ja: 'オフ', en: 'Off' },
  'settings.monoGrayscale': { ja: '◐ 階調あり', en: '◐ Grayscale' },
  'settings.monoBinary': { ja: '◑ 純白黒', en: '◑ Pure black & white' },
  'settings.monoShortGrayscale': { ja: '階調あり', en: 'Grayscale' },
  'settings.monoShortBinary': { ja: '純白黒', en: 'Pure B&W' },
  'settings.monoNote': {
    ja: '適用範囲は UI だけです（キャンバスの白黒化は作品側の効果として別件）。エラー表示など意味のある色は残します。',
    en: 'Applies to the UI only (canvas monochrome is a separate, artwork-side effect). Meaningful colours such as error states are kept.',
  },
  'settings.languageLabel': { ja: '言語 / Language', en: 'Language / 言語' },
  'settings.languageNote': {
    ja: '選ぶと全 UI の文言がその場で切り替わります（再読み込み不要）。',
    en: 'Switches every UI string in place — no reload needed.',
  },
  'settings.densityLabel': { ja: '見た目の密度（行間・余白）', en: 'Visual density (spacing)' },
  'settings.densityComfortable': { ja: 'ふつう', en: 'Comfortable' },
  'settings.densityCompact': { ja: 'コンパクト', en: 'Compact' },
  'settings.densityNote': {
    ja: 'Basic / Pro の内容量とは別の軸です。行間と余白に反映されます。',
    en: 'A separate axis from the Basic / Pro content amount. Reflected in line spacing and margins.',
  },
  'settings.workspacesHeading': { ja: '作業環境の保存', en: 'Saved workspaces' },
  'settings.workspacesNote': {
    ja: 'UI の状態＋場面の設定（config）を名前つきで保存します。カメラと別ウィンドウの形状は含みません。保存した環境はプロジェクトファイルにも同梱されます。',
    en: 'Save the UI state + scene settings (config) under a name. Camera and separate-window geometry are not included. Saved workspaces are also bundled into project files.',
  },
  'settings.workspaceNamePlaceholder': { ja: '環境の名前', en: 'Workspace name' },
  'settings.workspaceSaveCurrent': { ja: '現在の状態を保存', en: 'Save current state' },
  'settings.workspaceSaved': { ja: '環境「{name}」を保存しました', en: 'Saved workspace “{name}”' },
  'settings.workspaceApplied': { ja: '環境「{name}」を適用しました', en: 'Applied workspace “{name}”' },
  'settings.workspaceAppliedSkipped': {
    ja: '環境「{name}」を適用しました。読み飛ばした項目: {skipped}',
    en: 'Applied workspace “{name}”. Skipped items: {skipped}',
  },
  'settings.workspaceHudLabel': { ja: '作業環境', en: 'Workspace' },
  'settings.workspacesEmpty': { ja: '保存済みの環境はまだありません。', en: 'No workspaces saved yet.' },
  'settings.workspaceCurrent': { ja: '現在の環境', en: 'Current' },
  'settings.apply': { ja: '適用', en: 'Apply' },
  'settings.delete': { ja: '削除', en: 'Delete' },

  /* ---- settings page: S2 ---- */
  'settings.s2Title': { ja: 'S2 書き出しの既定値', en: 'S2 Export defaults' },
  'settings.s2Summary': {
    ja: '書き出し倍率 ×{scale} · 透過 {transparent} · 動画 {fps}fps / {seconds}秒',
    en: 'Export scale ×{scale} · Transparency {transparent} · Video {fps}fps / {seconds}s',
  },
  'settings.exportScaleLabel': { ja: '書き出し倍率', en: 'Export scale' },
  'settings.exportTransparentLabel': { ja: '透過で書き出す', en: 'Export with transparency' },
  'settings.videoFpsLabel': { ja: '動画 fps', en: 'Video fps' },
  'settings.videoDurationLabel': { ja: '動画の長さ（秒）', en: 'Video length (seconds)' },
  'settings.videoTargetLabel': { ja: '動画の対象', en: 'Video target' },
  'settings.videoTargetCurrent': { ja: '現在の場面', en: 'Current scene' },
  'settings.videoTargetSequence': { ja: 'シーケンス', en: 'Sequence' },
  'settings.s2Note': {
    ja: '書き出しの実行そのものは Play タブの書き出し節で行います。ここは既定値だけです。',
    en: 'Exports themselves run from the export section of the Play tab. This is defaults only.',
  },

  /* ---- settings page: S3 ---- */
  'settings.s3Title': { ja: 'S3 決定性・計測の固定設定', en: 'S3 Determinism & measurement' },
  'settings.s3Summary': {
    ja: '決定性モード {mode} · {fps}fps · 背景 {bg}',
    en: 'Deterministic mode {mode} · {fps}fps · Background {bg}',
  },
  'settings.detModeLabel': { ja: '決定性モード', en: 'Deterministic mode' },
  'settings.detFpsLabel': { ja: '決定性の固定 fps', en: 'Deterministic fixed fps' },
  'settings.detBgLabel': { ja: '決定性背景', en: 'Deterministic background' },

  /* ---- settings page: B4 / B5 / B6 / solvers ---- */
  'settings.b4Title': { ja: 'B4 描画品質プロファイル', en: 'B4 Render quality profile' },
  'settings.b4Summary': { ja: '描画品質 {quality}', en: 'Render quality {quality}' },
  'settings.renderQualityLabel': { ja: '描画品質', en: 'Render quality' },
  'settings.qualityDraft': { ja: 'Draft（軽量）', en: 'Draft (light)' },
  'settings.qualityBalanced': { ja: 'Balanced（標準）', en: 'Balanced (standard)' },
  'settings.qualityCinematic': { ja: 'Cinematic（高品質）', en: 'Cinematic (high)' },
  'settings.perfPresetsHeading': { ja: 'パフォーマンスプリセット（一括）', en: 'Performance presets (batch)' },
  'settings.b4Note': {
    ja: '上辺の常時バーにも描画品質の即時切替があります。ここはプロファイルの詳細側、バーは即時切替の面です。',
    en: 'The top bar also carries an instant render-quality switch. This page is the profile-detail side; the bar is the instant-switch side.',
  },
  'settings.b5Title': { ja: 'B5 MIDI / OSC の接続設定', en: 'B5 MIDI / OSC connections' },
  'settings.b5Summary': { ja: 'MIDI 割当 {midi}件 · OSC 割当 {osc}件', en: 'MIDI assignments {midi} · OSC assignments {osc}' },
  'settings.b5Body': {
    ja: '接続先・割り当ての設定値はここからも引けます。接続状態の表示と再接続は操作面としてパネル（Play タブ）に残ります。',
    en: 'Connection and assignment values can be looked up from here too. Connection status and reconnection stay on the panel (Play tab) as the operating surface.',
  },
  'settings.openMidiSection': { ja: 'MIDI 節をパネルで開く', en: 'Open the MIDI section in the panel' },
  'settings.openOscSection': { ja: 'OSC 節をパネルで開く', en: 'Open the OSC section in the panel' },
  'settings.oscBridgeUrl': { ja: 'OSC ブリッジの既定 URL: {url}', en: 'Default OSC bridge URL: {url}' },
  'settings.b6Title': { ja: 'B6 ユーザーパラメータ宣言', en: 'B6 User parameter declarations' },
  'settings.b6Summary': { ja: '宣言 {count}件', en: '{count} declarations' },
  'settings.b6Body': {
    ja: '個人の作業設定として設定ページ側に置きます。Global タブの既存の入口も残ります（同じ宣言を編集します）。',
    en: 'Kept on the settings page as a personal work setting. The existing entry on the Global tab stays (it edits the same declarations).',
  },
  'settings.extTitle': { ja: '拡張', en: 'Extensions' },
  'settings.extSummary': { ja: '登録済みパッケージの管理', en: 'Manage registered packages' },
  'settings.extMasterLabel': { ja: '拡張機能', en: 'Extensions' },
  'settings.extBody': {
    ja: '拡張パッケージの登録・有効化・削除を行います。主開閉がオフの間は、登録されていても拡張は一切参照されません。登録しただけでは有効にならず、有効化は各パッケージの明示操作で行います。',
    en: 'Register, enable and remove extension packages. While the master switch is off, no extension is referenced, registered or not. Registration alone never enables a package; enabling is the explicit per-package act below.',
  },
  'settings.extLoad': { ja: 'パッケージを読み込む', en: 'Load a package' },
  'settings.extLoadNotJson': { ja: 'JSONとして読めませんでした', en: 'The file could not be read as JSON' },
  'settings.extEmpty': { ja: '登録された拡張はありません', en: 'No extensions registered' },
  'settings.extEnabled': { ja: '有効', en: 'Enabled' },
  'settings.extDisabled': { ja: '無効', en: 'Disabled' },
  'settings.extMasterOffNote': { ja: '主開閉がオフのため参照されません', en: 'not referenced while the master switch is off' },
  'settings.extEnable': { ja: '有効化', en: 'Enable' },
  'settings.extDisable': { ja: '無効化', en: 'Disable' },
  'settings.extView': { ja: '中身を見る', en: 'View' },
  'settings.extRemove': { ja: '削除', en: 'Remove' },
  'settings.extWindowTitle': { ja: '拡張の中身', en: 'Extension contents' },
  'settings.extWindowClose': { ja: '閉じる', en: 'Close' },
  'settings.extWindowMissing': { ja: '指定された拡張は登録されていません（削除されたか、URLが手入力された可能性があります）。', en: 'The named extension is not registered (it may have been removed, or the URL was typed by hand).' },
  'settings.extName': { ja: '名前', en: 'Name' },
  'settings.extVersion': { ja: '版', en: 'Version' },
  'settings.extKind': { ja: '種類', en: 'Kind' },
  'settings.extState': { ja: '状態', en: 'State' },
  'settings.extItems': { ja: '含まれる著述物 {count}件', en: '{count} items' },
  'settings.solversIntro': {
    ja: 'ソルバの入口だけを設定ページに置きます。有効化と主要量はパネルが正本で、深部の設定は検索から該当節へ直接届きます。',
    en: 'Only solver entries live on the settings page. Enable switches and major amounts stay panel-canonical; deep settings are reached from search, straight into the owning section.',
  },
  'settings.solverEnabledPanel': { ja: '有効化はパネル側', en: 'Enabled from the panel' },
  'settings.solverEnabled': { ja: '有効', en: 'On' },
  'settings.solverDisabled': { ja: '無効', en: 'Off' },
  'settings.solverDeepRows': { ja: ' · 深部 {count}件', en: ' · {count} deep rows' },

  /* ---- command palette ---- */
  'palette.loadPresetHint': { ja: 'プリセットを読み込む', en: 'Load preset' },
  'palette.jumpHint': { ja: '{desc} · {tab} の設定へジャンプ', en: '{desc} · Jump to the {tab} tab' },
  'palette.jumpHintKey': { ja: '{key} · {tab} の設定へジャンプ', en: '{key} · Jump to the {tab} tab' },
  'palette.placeholder': {
    ja: 'プリセット名・パラメータ名・操作で検索…（例: vortex, bloom, 設定）',
    en: 'Search presets, parameters and actions… (e.g. vortex, bloom, settings)',
  },
  'palette.empty': { ja: '該当するプリセット／パラメータ／操作がありません。', en: 'No matching presets, parameters or actions.' },
  'palette.kindCommand': { ja: '操作', en: 'Action' },
  'palette.cmdSettings': { ja: '設定ページを開く', en: 'Open the settings page' },
  'palette.cmdNodeGraph': { ja: 'ノードグラフの入口を開く', en: 'Open the node graph entry' },
  'palette.cmdCameraBackground': { ja: 'カメラ・背景パネルを開閉する', en: 'Toggle the camera & background panel' },
  'palette.cmdUndo': { ja: '元に戻す', en: 'Undo' },
  'palette.cmdRedo': { ja: 'やり直す', en: 'Redo' },
  'palette.cmdShare': { ja: '共有リンクを作る', en: 'Create a share link' },
  'palette.cmdEmbed': { ja: '埋め込みコードをコピー', en: 'Copy embed code' },
  'palette.cmdStream': { ja: '配信URLをコピー', en: 'Copy the streaming URL' },
  'palette.footer': {
    ja: '↑↓ 選択 · Enter 実行 · Esc 閉じる · ⌘K / Ctrl+K で開閉',
    en: '↑↓ Select · Enter Run · Esc Close · ⌘K / Ctrl+K Toggle',
  },

  /* ---- app level ---- */
  'app.safeModePrefix': { ja: '前回のセッションが異常終了したため、', en: 'The previous session ended abnormally, so the app ' },
  'app.safeModeBanner': {
    ja: 'セーフモード（段階 {level}/3: {step}）で起動しています',
    en: 'started in safe mode (step {level}/3: {step})',
  },
  'app.safeModeBannerPlain': {
    ja: 'セーフモード（段階 {level}/3: {step}）で起動しています',
    en: 'Started in safe mode (step {level}/3: {step})',
  },
  'app.returnToNormal': { ja: '通常モードに戻す', en: 'Return to normal mode' },
  'app.gpuDeviceLost': {
    ja: 'GPUデバイスが失われました。シミュレーションを再初期化しました。解消しない場合はページを再読み込みしてください。',
    en: 'The GPU device was lost. The simulation has been reinitialised; reload the page if this persists.',
  },
  'app.webglContextLost': {
    ja: 'WebGLコンテキストが失われました。復旧を待っています…',
    en: 'The WebGL context was lost. Waiting for it to be restored…',
  },
  'app.gpuUncapturedError': {
    ja: 'GPUで未捕捉のエラーが発生しました。動作が不安定な場合はページを再読み込みしてください。',
    en: 'An uncaptured GPU error occurred. Reload the page if the app becomes unstable.',
  },
  'app.gpuNoticeDismiss': { ja: '閉じる', en: 'Dismiss' },
  'app.viewingModeHint': {
    ja: '鑑賞モード — H / Esc（モバイルは画面タップ）でUIを戻す',
    en: 'Viewing mode — press H / Esc (tap the screen on mobile) to bring the UI back',
  },
  'app.lastSync': { ja: '最終同期: {time}', en: 'Last synced: {time}' },
  'app.notSyncedYet': { ja: 'まだ同期していません', en: 'Not synced yet' },
} as const;

/* LIVEQA-FIX P-6 (2026-12-06, isolated unit): the preset save rows
   were the last English hardcodes in the Main tab's name-input area.
   This table mirrors the F1 deep-dictionary shape (UI_STRINGS_PRESET,
   merged last) so the two units converge at integration: the ids and
   values added here either do not exist in the F1 tables yet
   (preset.groups.namePlaceholder / preset.groups.saveNew /
   preset.user.saveNew) or repeat the F1 unit-6 entry verbatim
   (preset.user.namePlaceholder), so a merge by id is conflict-free. */
const UI_STRINGS_PRESET = {
  /* ---- preset.groups: library save row (controlPanelGlobalPresets) ---- */
  'preset.groups.namePlaceholder': { ja: '新しいプリセット名', en: 'New preset name' },
  'preset.groups.saveNew': { ja: '新規保存', en: 'Save New' },
  /* ---- preset.user: my-presets save row (controlPanelUserPresets) ---- */
  'preset.user.namePlaceholder': { ja: '自分のプリセット名', en: 'Your preset name' },
  'preset.user.saveNew': { ja: '新規保存', en: 'Save New' },
} as const;

export const UI_STRINGS = { ...UI_STRINGS_SHELL, ...UI_STRINGS_SETTINGS, ...UI_STRINGS_PRESET } as const;

export type UiStringId = keyof typeof UI_STRINGS;
