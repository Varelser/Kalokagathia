/**
 * R2 (設定索引・検索) の補助宣言表。
 *
 * 環境タブの行そのものの宣言（7 config キー＋ページ内ネイティブ行）は
 * lib/settingsDeclarations.ts の ENV_ROWS が正本（ページの描画と検索が
 * 同じ表を読む）。このファイルには、ENV_ROWS と重複しない補助宣言だけを置く:
 *
 *  - EXT_OPERATION_DECLS  : 拡張パッケージの操作 4 行（1-3: 検索で当たる。
 *                           着地は節の先頭アンカー＝主開閉に統一）
 *  - EXTENSION_WORDS      : 拡張の主開閉行の検索語
 *  - SOLVER_PREFIX_POLICY : ソルバ prefix の確認済み分類（1-2: 足し忘れ検知）
 *  - PANEL_OWNER_TAB_RULES: カタログ外キーの所有タブ推定規則（3-3: テストで固定）
 *
 * このファイルは型以外を import しない（テストがバンドルせずに読める）。
 */

export interface ExtOperationDecl {
  /** 安定 ID（検索結果 id: `envrow:<id>`） */
  id: string;
  ja: string;
  en: string;
  aliases: string[];
  /** data-settings-anchor の値（着地先） */
  anchor: string;
}

/** 拡張パッケージの操作（1-3）。行そのものは SettingsExtensionsSection 内にあり、
 * 着地は節の先頭アンカー（主開閉）に統一する。行単位のアンカーは当該ファイルの
 * 変更が要るため見送り。 */
export const EXT_OPERATION_DECLS: ExtOperationDecl[] = [
  { id: 'extLoad', ja: '拡張パッケージを読み込む', en: 'Load an extension package', aliases: ['パッケージ', '読み込み', 'ロード', 'package', 'load', 'json'], anchor: 'env-gpgpuExtensionsEnabled' },
  { id: 'extEnable', ja: '拡張パッケージの有効化・無効化', en: 'Enable / disable an extension package', aliases: ['有効化', '無効化', 'enable', 'disable'], anchor: 'env-gpgpuExtensionsEnabled' },
  { id: 'extRemove', ja: '拡張パッケージの削除', en: 'Remove an extension package', aliases: ['削除', 'アンインストール', 'remove', 'uninstall', 'delete'], anchor: 'env-gpgpuExtensionsEnabled' },
  { id: 'extView', ja: '拡張パッケージの中身を見る', en: 'View extension package contents', aliases: ['中身', '拡張の中身', 'view', 'contents'], anchor: 'env-gpgpuExtensionsEnabled' },
];

/** 拡張の主開閉行の検索語（旧: settingsIndex 内の手書き 4 語）。 */
export const EXTENSION_WORDS: string[] = ['拡張', 'extension', 'プラグイン', 'plugin'];

/**
 * ソルバ prefix の確認済み分類（1-2）。DEFAULT_CONFIG で 10 キー以上持つ
 * `gpgpu*` prefix は、SOLVER_ENTRIES・下の 2 表のいずれかに必ず入る。
 * どれにも入らない新 prefix が現れたらテストが落ちる（足し忘れ検知）。
 *
 * 'gpgpuMpm' は SOLVER_ENTRIES に無い（カタログ行 15 件・キー 15 件）。
 * ソルバ入口に加えるかは製品判断のため、ここでは判断待ちとして分けて持つ。
 */
export const PENDING_SOLVER_PREFIXES: string[] = ['gpgpuMpm'];

/** ソルバではないと実測で確認した、10 キー以上の prefix（2026-12-18、DEFAULT_CONFIG 実測）。
 * 'gpgpuWhitewater' は #465（2026-12-21、二次要素の分離）で splash／mist の
 * 分離キー 11 件が加わり 16 キーに達したため追加した。U4-5（2026-12-22、
 * 三集団の分離）で bubble／spray の集団キー 11 件がさらに加わり 27 キーに
 * なった。whitewater はソルバ入口を持たない描画系の集団であり、ソルバではない。
 * 'gpgpuSurface' は U7-7 B（2026-12-26、面への塗りと粒子ブラシ）で 20 キー。
 * 粒子の運動は変えず、触れた場所を面に書くだけなので、ソルバではない。 */
export const CONFIRMED_NON_SOLVER_PREFIXES: string[] = [
  'gpgpuAge', 'gpgpuAttr', 'gpgpuAux', 'gpgpuAux2', 'gpgpuCrowd', 'gpgpuEmit', 'gpgpuEmitter',
  'gpgpuGeom', 'gpgpuGrad', 'gpgpuGroup', 'gpgpuLight', 'gpgpuMask', 'gpgpuMetaball',
  'gpgpuMorph', 'gpgpuObj', 'gpgpuParticle', 'gpgpuPbr', 'gpgpuSdf', 'gpgpuShadow',
  'gpgpuSmooth', 'gpgpuSplat', 'gpgpuSprite', 'gpgpuSpawn', 'gpgpuStrand', 'gpgpuSurface', 'gpgpuTerrain', 'gpgpuWhitewater', 'gpgpuWind',
];

/** 分類が必要な prefix のキー数しきい値。 */
export const SOLVER_PREFIX_MIN_KEYS = 10;

/**
 * カタログ外キーの所有タブ推定（3-3）。値は従来 guessPanelTab と同一。
 * 返り値は ControlPanelTab のうちカタログのタブ集合（layer1/2/3・audio・global）と
 * 'ambient' に限る。'play' はカタログのタブに存在しないため、キー側からは返さない
 * （'play' に着地するのは SECTION_DECLS の節だけ）。テストで固定する。
 */
export const PANEL_OWNER_TAB_RULES: { test: (key: string) => boolean; tab: 'layer1' | 'layer2' | 'layer3' | 'audio' | 'ambient' }[] = [
  { test: (key) => key.startsWith('layer2'), tab: 'layer2' },
  { test: (key) => key.startsWith('layer3'), tab: 'layer3' },
  { test: (key) => key.startsWith('layer1') || key === 'baseSize' || key === 'sphereRadius', tab: 'layer1' },
  { test: (key) => key.startsWith('audio') || key.startsWith('synth'), tab: 'audio' },
  { test: (key) => key.startsWith('ambient'), tab: 'ambient' },
];
