// R2 (設定索引・検索) の中・低所見の回帰テスト。
//
//   node scripts/settings-index-r2.test.mjs                 # 修正後
//   R2_TARGET=baseline node scripts/settings-index-r2.test.mjs   # 修正前の検索実装（lib/settingsIndex.baseline.ts）に対して実行
//
// baseline は R2 着手前の lib/settingsIndex.ts の検索実装そのまま（挙動を変えず写したもの）。
// 修正前に落ち、修正後に通る検査には [fix] を付けている。[pin] は修正前後とも通る固定。
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = process.env.R2_TARGET === 'baseline' ? './lib/settingsIndex.baseline.ts' : './lib/settingsIndex.ts';
const BUNDLE = join(ROOT, 'scripts', `.r2-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const safe = (fn, fallback = undefined) => { try { return fn(); } catch { return fallback; } };

await build({
  stdin: {
    contents: `
      export * as IDX from '${TARGET}';
      export * as DECL from './lib/settingsIndexDeclarations.ts';
      export { PARAMETER_CATALOG } from './lib/parameterCatalog.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfigDefaults.ts';
      export { PANEL_TOGGLES } from './lib/panelToggleEntries.ts';
      export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
      export { catalogDescription } from './lib/i18n.ts';
      export { UI_STRINGS } from './lib/uiStrings.ts';
      export { ENV_ROWS } from './lib/settingsDeclarations.ts';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const M = await import(BUNDLE);
try { unlinkSync(BUNDLE); } catch { /* gone */ }
const { IDX, DECL, PARAMETER_CATALOG, DEFAULT_CONFIG, PANEL_TOGGLES, AI_PARAM_SPECS } = M;
const search = (q, limit = 40, changed = null, opts = undefined) => IDX.searchSettingsIndex(q, limit, changed, opts);
const ids = (q, ...rest) => search(q, ...rest).map((r) => r.id);
console.log(`target = ${TARGET}`);

const pageSrc = readFileSync(join(ROOT, 'components/controlPanelSettingsPage.tsx'), 'utf8');
const extSrc = readFileSync(join(ROOT, 'components/controlPanelSettingsExtensions.tsx'), 'utf8');

// ---- 2-1 [fix] 環境タブ固有 7 キーは日本語表示名・別名で当たり、タイトルは表示名
const nativeQueries = [
  ['書き出し倍率', 'env:exportScale'], ['透過', 'env:exportTransparent'], ['決定性モード', 'env:gpgpuDeterministicMode'],
  ['決定性の固定', 'env:gpgpuDeterministicFps'], ['決定性背景', 'env:deterministicBackgroundMode'], ['描画品質', 'env:renderQuality'],
];
for (const [q, id] of nativeQueries) {
  const hit = search(q).find((r) => r.id === id);
  check(`[fix] 2-1 「${q}」で ${id} に当たる`, Boolean(hit));
  check(`[fix] 2-1 「${q}」の結果タイトルは生のキー名ではない`, Boolean(hit) && hit.title !== id.slice(4), hit ? hit.title : 'no hit');
}
check('[pin] 2-1 英語キー名の部分一致は従来どおり', ids('exportScale').includes('env:exportScale'));

// ---- 1-1 [fix] ページ内ネイティブ 13 グループ
const group13 = [
  ['表示モード', 'env:env-deckMode'], ['辺のピン', 'env:env-edgePins'], ['シートの高さ', 'env:env-sheetHeight'], ['フォント', 'env:env-font'],
  ['白黒', 'env:env-monochrome'], ['言語', 'env:env-language'], ['密度', 'env:env-density'], ['ワークスペース', 'env:env-workspaces'],
  ['動画の長さ', 'env:env-videoDuration'], ['動画 fps', 'env:env-videoFps'], ['動画の対象', 'env:env-videoTarget'],
  ['パフォーマンス', 'env:env-perfPresets'], ['ユーザーパラメータ', 'env:env-userParameters'],
];
for (const [q, id] of group13) check(`[fix] 1-1 「${q}」で ${id} に当たる`, ids(q).includes(id));
// 宣言表の正本は ENV_ROWS（lib/settingsDeclarations.ts、CC-1 R2 の着地形）へ移った
// （BP-3: 宣言表ピンを ENV_ROWS 基準へ書き換え）。旧 ENV_PAGE_ROW_DECLS /
// ENV_NATIVE_KEY_DECLS は着地形に存在しない。
const envRows = safe(() => M.ENV_ROWS, []);
check('[pin] 1-1 宣言表: ENV_ROWS 33 行（config 7 + 非 config 26）',
  envRows.length === 33 && envRows.filter((r) => r.configKey).length === 7 && envRows.filter((r) => !r.configKey).length === 26,
  `${envRows.length} rows`); // re-pinned by #482 H-1 (2026-12-23): S1 に Home フィールドのスイッチ行（env-homeField、非 config）を追加し 31→32 行（非 config 24→25）; re-pinned by #493 493-app-info-updates (read-form on the current base, 2026-12-24): ENV_ROWS 33 行（config 7 + 非 config 26）= 現行土台 32 行 + #493 の env-appUpdates 行（B18「アップデートと機能」、非 config）
check('[pin] 1-1 宣言表: 13 グループはすべて ENV_ROWS にある',
  ['env-deckMode', 'env-edgePins', 'env-sheetHeight', 'env-font', 'env-monochrome', 'env-language', 'env-density', 'env-workspaces', 'env-videoDuration', 'env-videoFps', 'env-videoTarget', 'env-perfPresets', 'env-userParameters']
    .every((a) => envRows.some((r) => r.anchor === a)));
check('[pin] 1-1 拡張の操作行は settingsIndexDeclarations の 4 行（着地アンカーは主開閉行）',
  DECL.EXT_OPERATION_DECLS.length === 4 && DECL.EXT_OPERATION_DECLS.every((d) => d.anchor === 'env-gpgpuExtensionsEnabled'),
  `${DECL.EXT_OPERATION_DECLS.length} decls`);
// 表と描画の突き合わせ（表にない行が描画されたら落ちる）
const anchorsInSource = [...pageSrc.matchAll(/data-settings-anchor="(env-[A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
const declaredAnchors = new Set(envRows.map((r) => r.anchor));
const undeclared = anchorsInSource.filter((a) => !declaredAnchors.has(a));
check('[fix] 1-1 ページに描画された env-* アンカーはすべて宣言表にある', undeclared.length === 0, `未宣言: ${undeclared.join(', ')}`);
const pageOnlyAnchors = new Set([...anchorsInSource, ...(extSrc.includes('data-settings-anchor="env-gpgpuExtensionsEnabled"') ? ['env-gpgpuExtensionsEnabled'] : [])]);
const missingInPage = [...declaredAnchors].filter((a) => !pageOnlyAnchors.has(a));
check('[fix] 1-1 宣言表のアンカーはすべてページ（または拡張節）に実在する', missingInPage.length === 0, `実在せず: ${missingInPage.join(', ')}`);
check('[pin] 3-1 拡張節のアンカー env-gpgpuExtensionsEnabled が実在する', extSrc.includes('data-settings-anchor="env-gpgpuExtensionsEnabled"'));

// ---- 1-3 [fix] 拡張パッケージ操作
check('[fix] 1-3 「パッケージ 削除」で拡張の削除行に当たる', ids('パッケージ 削除').includes('envrow:extRemove'));
check('[fix] 1-3 「package load」で拡張の読み込み行に当たる', ids('package load').includes('envrow:extLoad'));

// ---- 1-2 [fix] ソルバ prefix の足し忘れ検知とフォールバック
const cfgKeys = Object.keys(DEFAULT_CONFIG);
const prefixCount = {};
for (const k of cfgKeys) { const m = k.match(/^gpgpu[A-Z][a-z0-9]*/); if (m) prefixCount[m[0]] = (prefixCount[m[0]] || 0) + 1; }
const solverPrefixes = new Set(IDX.SOLVER_ENTRIES.map((s) => s.prefix));
const classified = new Set([...solverPrefixes, ...DECL.CONFIRMED_NON_SOLVER_PREFIXES, ...DECL.PENDING_SOLVER_PREFIXES]);
const unclassified = Object.entries(prefixCount).filter(([p, n]) => n >= DECL.SOLVER_PREFIX_MIN_KEYS && !classified.has(p)).map(([p, n]) => `${p}(${n})`);
check('[pin] 1-2 10 キー以上の gpgpu prefix はすべて分類済み（新 prefix の足し忘れ検知）', unclassified.length === 0, unclassified.join(', '));
const stale = [...DECL.CONFIRMED_NON_SOLVER_PREFIXES, ...DECL.PENDING_SOLVER_PREFIXES].filter((p) => !(p in prefixCount) || prefixCount[p] < DECL.SOLVER_PREFIX_MIN_KEYS);
check('[pin] 1-2 分類表の prefix は実在し、しきい値以上（古い行を残さない）', stale.length === 0, stale.join(', '));
check('[pin] 1-2 SOLVER_ENTRIES の有効化キーは DEFAULT_CONFIG に実在する', IDX.SOLVER_ENTRIES.every((s) => !s.enableKey || s.enableKey in DEFAULT_CONFIG));
check('[pin] 1-2 SOLVER_ENTRIES の prefix は DEFAULT_CONFIG に 1 キー以上ある', IDX.SOLVER_ENTRIES.every((s) => (prefixCount[s.prefix] ?? 0) > 0));
for (const prefix of ['gpgpuCsg', 'gpgpuMesh', 'gpgpuSteer']) {
  const solver = IDX.SOLVER_ENTRIES.find((s) => s.prefix === prefix);
  const count = safe(() => IDX.solverDeepCount(prefix), 0);
  const target = safe(() => IDX.solverRevealTarget(solver), null);
  check(`[fix] 1-2 ${prefix}: 深部件数が 0 ではない（実測 ${count}）`, count > 0);
  check(`[fix] 1-2 ${prefix}: 入口の着地が実在キー（ラベル推測ではない）`,
    Boolean(target) && target.kind === 'key' && target.key.startsWith(prefix) && target.key in DEFAULT_CONFIG, JSON.stringify(target));
}
check('[pin] 1-2 カタログ行のあるソルバは先頭のカタログ行へ着地', safe(() => IDX.solverRevealTarget(IDX.SOLVER_ENTRIES[0]).kind, '') === 'catalog');

// ---- 1-4 [fix] トグル表とカタログの重複
for (const key of ['gpgpuGrainsDemEnabled', 'gpgpuGrainsDemAutoQuality']) {
  const dup = search(key).filter((r) => (r.kind === 'reveal-key' && r.key === key) || (r.kind === 'reveal-catalog' && r.entry.key === key));
  check(`[fix] 1-4 ${key} の検索結果は 1 件だけ`, dup.length === 1, `${dup.length} 件: ${dup.map((r) => r.id).join(', ')}`);
}
const catKeys = new Set(PARAMETER_CATALOG.map((e) => e.key));
check('[pin] 1-4 トグル表とカタログの重複キーは 2 件（実測）', PANEL_TOGGLES.filter((t) => catKeys.has(t.key)).length === 2);

// ---- 2-2 前提不成立の固定: 説明文からも当たる
const withDesc = PARAMETER_CATALOG.find((e) => safe(() => M.catalogDescription(e.key, 'ja'), '')?.length > 12);
if (withDesc) {
  const frag = M.catalogDescription(withDesc.key, 'ja').slice(2, 8);
  check('[pin] 2-2 説明文の断片で当該カタログ行に当たる（前提不成立の固定）', search(frag, 200).some((r) => r.id.endsWith(`:${withDesc.key}`)), frag);
}

// ---- 2-3 カタログ外キーの日英表示名の現況（情報 + 悪化防止）
const glossKeys = new Set(AI_PARAM_SPECS.map((s) => s.key));
const nonCat = cfgKeys.filter((k) => !catKeys.has(k));
const noGloss = nonCat.filter((k) => !glossKeys.has(k));
console.log(`INFO  2-3 カタログ外 ${nonCat.length} 件 / gloss あり ${nonCat.length - noGloss.length} / なし ${noGloss.length}`);
check('[pin] 2-3 gloss なしカタログ外キーは実測 525 件以下（増やさない）', noGloss.length <= 525, `${noGloss.length}`); // re-pinned by U1-2 ue5-12-depth-collision (landing, 2026-12-20): 着地形の実測 521（AI カタログ吸収前は 525 = 土台 521 + U1-2 新規4キー gloss なし扱い。着地側の AI カタログ吸収で新規4キーが gloss あり（AI_PARAM_SPECS 収載）となり、実測は土台と同じ 521）。re-pinned by U1-7 u1-7-stick (implementation form, 2026-12-21): 実測 524 = 土台 521 + 新規3キー（gpgpuSdfStickEnabled／gpgpuSdfStickHoldSeconds／gpgpuSdfStickCaptureDistance）gloss なし扱い。着地側の AI カタログ吸収で 521 へ戻る見込み（U1-2 の前例どおり） // re-pinned by U1-7 u1-7-stick (landing, 2026-12-21): 着地形の実測 521（AI カタログ吸収で新規3キーが gloss あり（AI_PARAM_SPECS 収載）となり、土台と同じ 521。U1-2 の前例どおり） // re-pinned by #465 465-whitewater-separation (implementation form, 2026-12-21): 実測 524 = 土台 521 + #465 新規 boolean 3キー（gpgpuWhitewaterSeparationEnabled／gpgpuWhitewaterSplashEnabled／gpgpuWhitewaterMistEnabled）gloss なし扱い（数値8キーはカタログ行のため対象外）。着地側の AI カタログ吸収で 521 へ戻る見込み（U1-2・U1-7 の前例どおり） // re-pinned by #465 465-whitewater-separation (landing, 2026-12-22): 着地形の実測 521（AI カタログ吸収で新規 boolean 3キーが gloss あり（AI_PARAM_SPECS 収載）となり、土台と同じ 521。U1-2・U1-7 の前例どおり） // re-pinned by U3-5 u3-5-shape-collision (implementation form, 2026-12-21): 実測 526 = 土台 521 + 新規5キー（gpgpuShapeCollisionEnabled／gpgpuShapeCollisionData／gpgpuShapeCollisionRestitution／gpgpuShapeCollisionFriction／gpgpuShapeCollisionProjection）gloss なし扱い。着地側の AI カタログ吸収を行う場合は着地形の実測で締め直す（U1-2・U1-7・#465 の前例どおり） // re-pinned by U3-5 u3-5-shape-collision (landing, 2026-12-22): 着地形の実測 521（AI カタログ吸収で新規5キーが gloss あり（AI_PARAM_SPECS 収載）となり、土台と同じ 521。U1-2・U1-7・#465 の前例どおり） // re-pinned by U4-5 u4-5-whitewater-groups (landing, 2026-12-23): 着地形の実測 524 = 土台 521 + U4-5 新規 boolean 3キー（gpgpuWhitewaterGroupsEnabled／gpgpuWhitewaterBubbleEnabled／gpgpuWhitewaterSprayEnabled）gloss なし扱い（数値8キーはカタログ行のため対象外） // re-pinned by #477 477-u34-authored-joints (implementation form, 2026-12-23): 実測 525 = 土台 524 + 新規1キー（gpgpuRigidJointAuthored）gloss なし扱い。着地側の AI カタログ吸収で 524 へ戻る見込み（U1-2・U1-7・#465・U3-5・U4-5 の前例どおり） // re-pinned by #502 502-u46-unit2-ocean-modifier (implementation form, 2026-12-24): 実測 528 = 土台 525 + 新規3キー（gpgpuOceanModifierEnabled／gpgpuOceanChop／gpgpuOceanTimeScale）gloss なし扱い。着地側の AI カタログ吸収で 525 へ戻る見込み（U1-2・U1-7・#465・U3-5・U4-5・#477 の前例どおり） // re-pinned by #502 502-u46-unit2-ocean-modifier (landing, 2026-12-25): 着地形の実測 525（AI カタログ吸収で新規3キーが gloss あり（AI_PARAM_SPECS 収載）となり、土台と同じ 525。U1-2・U1-7・#465・U3-5・U4-5・#477 の前例どおり）

// ---- 2-4 [fix] 表記ゆれ
check('[fix] 2-4 全角英字「Ｅｘｐｏｒｔ」で exportScale に当たる', ids('Ｅｘｐｏｒｔ').includes('env:exportScale'));
check('[fix] 2-4 かな「ふぉんと」で フォント行に当たる', ids('ふぉんと').includes('env:env-font'));
check('[fix] 2-4 語順違い「scale export」で exportScale に当たる', ids('scale export').includes('env:exportScale'));
check('[fix] 2-4 空白区切り「書き出し 倍率」で exportScale に当たる', ids('書き出し 倍率').includes('env:exportScale'));
check('[fix] 2-4 長音なし「レイヤ」で「レイヤー」と同じ先頭結果',
  ids('レイヤ 2').length > 0 && JSON.stringify(ids('レイヤ 2').slice(0, 5)) === JSON.stringify(ids('レイヤー 2').slice(0, 5)),
  `${ids('レイヤ 2').slice(0, 3)} vs ${ids('レイヤー 2').slice(0, 3)}`);
check('[pin] 2-4 従来のクエリ形（レイヤー1 → Layer 1）は不変', JSON.stringify(IDX.settingsSearchQueryForms('レイヤー1')) === '["レイヤー1","Layer 1"]');

// ---- 2-5 [fix] スコア順・ページ内行の先頭固定・「ほかN件」
const gp = search('gpgpu', 40);
check('[fix] 2-5 広い語「gpgpu」でもソルバ入口 12 件が 40 件内に残る', gp.filter((r) => r.id.startsWith('solver:')).length === 12,
  `${gp.filter((r) => r.id.startsWith('solver:')).length} 件`);
check('[pin] 2-5 既定の上限は 40 件', gp.length === 40);
const detailed = safe(() => IDX.searchSettingsIndexDetailed('gpgpu', 40), null);
check('[fix] 2-5 切り捨て件数（ほかN件）を返す', Boolean(detailed) && detailed.hidden > 0 && detailed.total === detailed.results.length + detailed.hidden,
  JSON.stringify(detailed && { total: detailed.total, hidden: detailed.hidden }));
check('[fix] 2-5 完全一致のキー名が先頭に来る', search('exportScale')[0]?.id === 'env:exportScale', search('exportScale')[0]?.id);
check('[fix] 2-5 ページが「ほか N 件」を表示する', pageSrc.includes("t('settings.resultMore'"));
check('[fix] 2-5 rank:false で旧走査順に戻せる', safe(() => search('gpgpu', 40, null, { rank: false }).filter((r) => r.id.startsWith('solver:')).length, -1) === 0);

// ---- 2-6 [fix] 語境界
check('[fix] 2-6 「oscillator」は OSC 節に当たらない', !ids('oscillator').includes('section:OSC Control'));
check('[fix] 2-6 「tracking」はパラメータレイヤー節に当たらない', !ids('tracking').includes('section:Curves'));
check('[fix] 2-6 「layer 2 blur」はパラメータレイヤー節に当たらない', !ids('layer 2 blur').includes('section:Curves'));
check('[fix] 2-5/2-6 「osc」「midi」「ライト」は節に当たる（旧実装は先着 40 件で節が押し出される）',
  ids('osc').includes('section:OSC Control') && ids('midi').includes('section:MIDI Control') && ids('ライト').includes('section:PBR Lights'));
check('[pin] 2-6 「extensions」は拡張行に当たる', ids('extensions').includes('env:gpgpuExtensionsEnabled'));

// ---- 2-7 [fix] changed-only
check('[fix] 2-7 changed-only: 変更の無いソルバ入口は出ない', !ids('liquid', 40, new Set(['exportScale'])).includes('solver:gpgpuLiquid'));
check('[fix] 2-7 changed-only: そのソルバのキーが変更されていれば出る', ids('liquid', 40, new Set(['gpgpuLiquidEnabled'])).includes('solver:gpgpuLiquid'));
check('[fix] 2-7 changed-only: 節は出ない', !ids('midi', 40, new Set(['exportScale'])).includes('section:MIDI Control'));
check('[fix] 2-7 changed-only: 拡張行は主開閉の変更時だけ',
  !ids('extension', 40, new Set(['exportScale'])).includes('env:gpgpuExtensionsEnabled') && ids('extension', 40, new Set(['gpgpuExtensionsEnabled'])).includes('env:gpgpuExtensionsEnabled'));
check('[fix] 2-7 legacyChangedOnly で旧挙動（常に出す）に戻せる',
  safe(() => ids('midi', 40, new Set(['exportScale']), { legacyChangedOnly: true }).includes('section:MIDI Control'), false));

// ---- 3-1 [fix] ジャンプ失敗の通知とタイマー後始末
check('[fix] 3-1 見つからなかったときの通知（settings.jumpMissing）を出す', pageSrc.includes("t('settings.jumpMissing')") && pageSrc.includes('settings-jump-missing'));
check('[fix] 3-1 タイマーを保持して後始末する（clearTimeout・アンマウント時）', pageSrc.includes('jumpTimersRef') && pageSrc.includes('window.clearTimeout(id)') && /React\.useEffect\(\(\) => clearJumpTimers/.test(pageSrc));

// ---- 3-3 [pin] 所有タブ推定の値域
const catalogTabs = new Set(PARAMETER_CATALOG.map((e) => e.tab));
const guessed = new Set(nonCat.map((k) => IDX.guessPanelTab(k)));
check('[pin] 3-3 カタログのタブに play は無い', !catalogTabs.has('play'), [...catalogTabs].join(','));
check('[pin] 3-3 カタログ外キーの推定タブは カタログのタブ + ambient の範囲内（play を返さない）',
  [...guessed].every((t) => catalogTabs.has(t) || t === 'ambient'), [...guessed].join(','));
check('[pin] 3-3 規則表の各タブが guessPanelTab と一致', [['layer2Foo', 'layer2'], ['layer3Foo', 'layer3'], ['layer1Foo', 'layer1'], ['audioFoo', 'audio'], ['ambientFoo', 'ambient']].every(([k, tab]) => IDX.guessPanelTab(k) === tab) && DECL.PANEL_OWNER_TAB_RULES.length === 5);

// ---- 3-4 [fix] 節ヒントは実際の着地タブ名
const hintOf = (q, id) => search(q).find((r) => r.id === id)?.hint ?? '';
check('[fix] 3-4 Named Groups（着地 global）のヒントは Home ではない', !hintOf('表示ルール', 'section:Named Groups').includes('Home') && hintOf('表示ルール', 'section:Named Groups').includes('Global'),
  hintOf('表示ルール', 'section:Named Groups'));
check('[fix] 3-4 MIDI（着地 play）のヒントは Home タブ', hintOf('midi', 'section:MIDI Control').includes('Home'), hintOf('midi', 'section:MIDI Control'));
check('[pin] 3-4 節の着地タブは宣言表と一致', search('midi').find((r) => r.id === 'section:MIDI Control')?.tab === 'play');

// ---- 3-5 [pin] BASIC_PRIMARY_KEYS との連動
let linkBroken = 0;
for (const tab of ['layer1', 'layer2', 'layer3', 'audio']) {
  for (const entry of IDX.pageRowsForTab(tab)) {
    const hit = search(String(entry.key), 200).find((r) => r.id === `page:${entry.key}`);
    if (!hit || hit.kind !== 'page-row' || hit.pageTab !== tab || hit.anchor !== `row-${entry.key}`) linkBroken += 1;
  }
}
check('[pin] 3-5 ページの主要行はすべて検索で page-row・同じ anchor になる', linkBroken === 0, `${linkBroken} 件`);

// ---- 文言: 新規 ID は日英そろう
for (const id of ['settings.hintSectionLanding', 'settings.resultMore', 'settings.jumpMissing']) {
  check(`[pin] uiStrings ${id} は ja/en 両方ある`, Boolean(M.UI_STRINGS[id]?.ja) && Boolean(M.UI_STRINGS[id]?.en));
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
process.exit(failures ? 1 : 0);
