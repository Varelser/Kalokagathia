/**
 * App update notes — the data behind the settings page's
 * 「アップデートと機能」 pane (env group B18, #493).
 *
 * One entry per shipped version, newest first. The pane
 * (components/controlPanelSettingsAppUpdates.tsx) only reads this
 * data; it holds no entry text of its own. Per the standing
 * operation (determination-app-info-sections-20261223 §2), each
 * shipment adds exactly one entry here, written from the shipment
 * record in the user's words: what became newly usable. Unit
 * numbers, internal ledger terms and internal figures never appear
 * in entry text.
 */

export interface AppUpdateNoteItem {
  ja: string;
  en: string;
}

export interface AppUpdateEntry {
  /** Shipped version, e.g. '2.52.0' (the package.json version). */
  version: string;
  /** Shipment date, ISO form 'YYYY-MM-DD'. */
  date: string;
  /** What became newly usable in this version, in the user's words. */
  items: AppUpdateNoteItem[];
}

export const APP_UPDATE_ENTRIES: AppUpdateEntry[] = [
  {
    version: '2.53.0',
    date: '2026-12-28',
    items: [
      {
        ja: '海面のうねりや尖り、時間の流れを調整できるようになりました',
        en: 'Ocean surface chop, swell and time flow can now be tuned',
      },
      {
        ja: '液体の立体グリッドで、より細かい解像度が条件つきで選べるようになりました',
        en: 'Finer grid resolutions for the liquid volume can now be chosen under conditions',
      },
      {
        ja: '点群ファイルを読み込んで粒子として表示できるようになりました',
        en: 'Point cloud files can now be loaded and shown as particles',
      },
      {
        ja: 'スプラットを編集したり、粒子へ変換したりできるようになりました',
        en: 'Splats can now be edited and converted into particles',
      },
      {
        ja: '分子動力学ソルバーの自動微分が使えるようになりました',
        en: 'Automatic differentiation of the molecular dynamics solver is now available',
      },
      {
        ja: '体積グリッドの表現が使えるようになりました',
        en: 'Volume grid rendering is now available',
      },
      {
        ja: '設定画面に「アップデートと機能」のページができました',
        en: 'A new "Updates and Features" page is available in Settings',
      },
    ],
  },
  {
    version: '2.52.0',
    date: '2026-12-22',
    items: [
      {
        ja: '粒子同士がくっつく表現（付着）が使えるようになりました',
        en: 'Particles can now stick to each other (adhesion)',
      },
      {
        ja: '煙の陰影のつき方を調整できるようになりました',
        en: 'The shading of smoke can now be tuned',
      },
      {
        ja: '風の効き方と粒子の重さの関係を調整できるようになりました',
        en: 'How the wind moves particles of different weights can now be tuned',
      },
      {
        ja: '奥行き方向のぶつかり合いが表現できるようになりました',
        en: 'Collisions in the depth direction can now be expressed',
      },
      {
        ja: '燃える粒子の広がりと反応が表現できるようになりました',
        en: 'Burning particles can now spread and react with each other',
      },
      {
        ja: '形のあるもの同士のぶつかり合いが表現できるようになりました',
        en: 'Shaped objects can now collide with each other',
      },
      {
        ja: '一部の設定項目が設定画面へ引っ越しました',
        en: 'Some settings moved into the Settings page',
      },
    ],
  },
];
