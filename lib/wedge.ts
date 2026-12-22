// 基-12 ウェッジ接着層コア (隔離実装, 製品未統合)
//
// 製品側の既存資産の形式に合わせた純ロジックのみ:
//   - 軸の正本は lib/aiControlCatalog.ts の AiParamSpec
//     ({ key, kind: 'number'|'boolean'|'enum'|'string', gloss, min?, max?, step?, values? })
//     および lib/parameterCatalog.ts の PARAMETER_CATALOG。本モジュールは
//     製品を import せず、同じ形の lookup を注入で受ける (隔離のため)。
//   - 数値の検証は validateAiPatch の流儀 (範囲クランプ + step 吸着 + 1e-4 丸め)。
//   - seed / RNG は lib/presetBreeding.ts と同じ mulberry32
//     (元は lib/gpgpuRandom.ts)。presetRandomizer.ts の Math.random 直用は
//     使わない (seed 化されていないため掃引に使えない、という不足への回答)。
//   - 永続化形式は基-13 の stableStringify + FNV-1a
//     (lib/gpgpuStateCacheCapture.ts の stableStringifyForHash / fnv1aHex) と同方式。
//
// UI と実レンダは含まない。実行は runCell コールバックの注入で抽象化する
// (製品統合時は DeterministicRenderManager への接続になる。README 参照)。

// ---------------------------------------------------------------- types

export type WedgeParamKind = 'number' | 'boolean' | 'enum' | 'string';

/** AiParamSpec と同形 (製品型を import しないための鏡像)。 */
export interface WedgeParamSpec {
  key: string;
  kind: WedgeParamKind;
  gloss?: string;
  min?: number;
  max?: number;
  step?: number;
  values?: readonly string[];
}

export type WedgeSpecLookup = ReadonlyMap<string, WedgeParamSpec>;

/** 値リストで軸を宣言する形。 */
export interface WedgeAxisValues {
  key: string;
  values: readonly unknown[];
}

/** 範囲+刻みで軸を宣言する形 (生成時に値リストへ展開される)。 */
export interface WedgeAxisRange {
  key: string;
  from: number;
  to: number;
  step?: number;
}

export type WedgeAxis = WedgeAxisValues | WedgeAxisRange;

export interface WedgeDefinition {
  /** 同じ定義からは同じセル集合・同じ seed 列 (決定的)。 */
  baseSeed: number;
  /** 1〜2軸。 */
  axes: readonly WedgeAxis[];
  /** 安全上限 (製品内ウェッジは数十セル想定。既定 256)。 */
  maxCells?: number;
}

export interface WedgeCell {
  /** 直積の決定的順序における 0 始まりの通し番号。 */
  index: number;
  /** 軸ごとの座標 (軸の順序どおり)。 */
  coords: readonly number[];
  /** key -> そのセルの軸値。 */
  values: Readonly<Record<string, unknown>>;
  /** base config へ適用するパッチ (= values と同内容、検証・吸着済み)。 */
  patch: Readonly<Record<string, unknown>>;
  /** このセル専用の決定的 seed (定義+座標からのハッシュ)。 */
  seed: number;
}

export const DEFAULT_MAX_CELLS = 256;

// ------------------------------------------------------- deterministic core

/** キーをソートした決定的 JSON (基-13 の stableStringifyForHash と同方式)。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

/** FNV-1a 32bit (製品 gpgpuStateCacheCapture.ts の fnv1aHex と同じ手順)。 */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: 製品 lib/gpgpuRandom.ts / presetBreeding.ts と同一アルゴリズム。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** セル seed: 定義の正規形 + セル座標 を FNV-1a で混ぜる。順序にも値にも敏感。 */
export function deriveCellSeed(definitionFingerprint: string, cell: Pick<WedgeCell, 'coords' | 'values'>): number {
  return fnv1a32(`${definitionFingerprint}|${cell.coords.join(',')}|${stableStringify(cell.values)}`);
}

// ------------------------------------------------------------- validation

function snapNumber(spec: WedgeParamSpec, value: number): number {
  const clamped = Math.min(spec.max ?? value, Math.max(spec.min ?? value, value));
  const step = spec.step ?? 0;
  const snapped = step > 0 ? Math.round(clamped / step) * step : clamped;
  return Math.round(snapped * 10000) / 10000;
}

function validateValue(spec: WedgeParamSpec | undefined, key: string, value: unknown): unknown {
  if (!spec) return value; // lookup が無い場合は素通し (単体利用・テスト用)
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`${key}: 数値でない値が軸に指定された`);
    }
    return snapNumber(spec, value);
  }
  if (spec.kind === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${key}: 真偽値でない値が軸に指定された`);
    return value;
  }
  if (spec.kind === 'string') {
    if (typeof value !== 'string') throw new Error(`${key}: 文字列でない値が軸に指定された`);
    return value;
  }
  if (typeof value !== 'string' || !(spec.values ?? []).includes(value)) {
    throw new Error(`${key}: カタログの選択肢にない値が軸に指定された`);
  }
  return value;
}

/** 範囲形の軸を値リストへ展開する (step は spec 優先、無ければ軸指定、最後に範囲/10)。 */
export function expandRangeAxis(axis: WedgeAxisRange, spec?: WedgeParamSpec): number[] {
  if (!Number.isFinite(axis.from) || !Number.isFinite(axis.to) || axis.to < axis.from) {
    throw new Error(`${axis.key}: 範囲形の軸は from <= to が必要`);
  }
  const rawStep = axis.step ?? spec?.step ?? (axis.to - axis.from) / 10;
  if (!(rawStep > 0)) throw new Error(`${axis.key}: step は正の数が必要`);
  const out: number[] = [];
  // 浮動小数の蓄積誤差を避け、整数カウンタで刻む
  const count = Math.floor((axis.to - axis.from) / rawStep + 1e-9);
  for (let i = 0; i <= count; i++) {
    const v = axis.from + i * rawStep;
    out.push(spec ? snapNumber(spec, v) : Math.round(v * 10000) / 10000);
  }
  if (out.length === 0 || out[out.length - 1] !== (spec ? snapNumber(spec, axis.to) : axis.to)) {
    out.push(spec ? snapNumber(spec, axis.to) : axis.to);
  }
  return [...new Set(out)];
}

/** 定義を検証し、軸を値リスト形へ正規化する。重複値は順序を保って除く。 */
export function normalizeDefinition(
  def: WedgeDefinition,
  lookup?: WedgeSpecLookup,
): { axes: WedgeAxisValues[]; fingerprint: string } {
  if (!def || !Array.isArray(def.axes) || def.axes.length < 1 || def.axes.length > 2) {
    throw new Error('ウェッジは 1〜2軸で定義する');
  }
  if (!Number.isFinite(def.baseSeed)) throw new Error('baseSeed が必要');
  const seenKeys = new Set<string>();
  const axes: WedgeAxisValues[] = def.axes.map((axis) => {
    if (seenKeys.has(axis.key)) throw new Error(`${axis.key}: 軸キーが重複している`);
    seenKeys.add(axis.key);
    const spec = lookup?.get(axis.key);
    if (lookup && !spec) throw new Error(`${axis.key}: カタログにないキー`);
    const rawValues: readonly unknown[] =
      'values' in axis ? axis.values : expandRangeAxis(axis, spec);
    if (!rawValues || rawValues.length === 0) throw new Error(`${axis.key}: 値リストが空`);
    const validated = rawValues.map((v) => validateValue(spec, axis.key, v));
    const deduped: unknown[] = [];
    for (const v of validated) {
      if (!deduped.some((d) => stableStringify(d) === stableStringify(v))) deduped.push(v);
    }
    return { key: axis.key, values: deduped };
  });
  const total = axes.reduce((n, a) => n * a.values.length, 1);
  const max = def.maxCells ?? DEFAULT_MAX_CELLS;
  if (total > max) throw new Error(`セル数が上限を超える: ${total} > ${max}`);
  const fingerprint = fnv1a32(stableStringify({ baseSeed: def.baseSeed >>> 0, axes })).toString(16);
  return { axes, fingerprint };
}

// ------------------------------------------------------------- generation

/**
 * 直積セル生成。決定的順序: 先頭の軸が最も遅く変わる (row-major)。
 * 例: 軸A=[a1,a2], 軸B=[b1,b2,b3] -> (a1,b1),(a1,b2),(a1,b3),(a2,b1),...
 * 同じ定義からは常に同じセル集合・同じ順序・同じ seed 列が得られる。
 */
export function generateCells(def: WedgeDefinition, lookup?: WedgeSpecLookup): WedgeCell[] {
  const { axes, fingerprint } = normalizeDefinition(def, lookup);
  const cells: WedgeCell[] = [];
  const coords: number[] = new Array(axes.length).fill(0);
  const total = axes.reduce((n, a) => n * a.values.length, 1);
  for (let index = 0; index < total; index++) {
    // index から座標を復元 (末尾の軸が最速)
    let rest = index;
    for (let a = axes.length - 1; a >= 0; a--) {
      coords[a] = rest % axes[a].values.length;
      rest = Math.floor(rest / axes[a].values.length);
    }
    const values: Record<string, unknown> = {};
    axes.forEach((axis, a) => {
      values[axis.key] = axis.values[coords[a]];
    });
    const cellCoords = [...coords];
    const seed = deriveCellSeed(fingerprint, { coords: cellCoords, values });
    cells.push({ index, coords: cellCoords, values, patch: { ...values }, seed });
  }
  return cells;
}

/** セルを base config へ適用した新しい config を返す (元の config は変更しない)。 */
export function buildCellConfig<T extends Record<string, unknown>>(base: T, cell: WedgeCell): T {
  return { ...base, ...cell.patch };
}

/** セル専用 RNG (再現可能)。変異やサンプリングが要る統合時に使う。 */
export function cellRng(cell: WedgeCell): () => number {
  return mulberry32(cell.seed);
}

// ------------------------------------------------------------------ queue

export type WedgeCellStatus = 'pending' | 'running' | 'done' | 'failed';

export interface WedgeCellResult {
  cellIndex: number;
  status: WedgeCellStatus;
  /** runCell が返した指標 (画の統計・診断統計・FPS 等を想定)。 */
  metrics?: Record<string, number>;
  error?: string;
}

export type WedgeRunner = (cell: WedgeCell) => Promise<Record<string, number>>;

export interface WedgeQueueSnapshot {
  state: 'idle' | 'running' | 'cancelled' | 'finished';
  total: number;
  done: number;
  failed: number;
  pending: number;
  results: WedgeCellResult[];
}

/**
 * 逐次実行キュー。中断・失敗隔離の状態管理のみを持ち、実行本体は注入する。
 * - 失敗したセルは failed として隔離し、後続セルは続行する。
 * - cancel() は実行中セルの完了を待って止まる (セル途中で壊さない)。
 *   残セルは pending のまま保持され、resume() で欠けなく再開できる。
 * - 同じセルが二重に実行されることはない (done/failed は再実行しない。
 *   failed の再試行は retryFailed() の明示操作でのみ行う)。
 */
export class WedgeQueue {
  private results: WedgeCellResult[];
  private cancelRequested = false;
  private running = false;
  private state: WedgeQueueSnapshot['state'] = 'idle';

  constructor(
    private cells: readonly WedgeCell[],
    private runner: WedgeRunner,
  ) {
    this.results = cells.map((c) => ({ cellIndex: c.index, status: 'pending' as const }));
  }

  snapshot(): WedgeQueueSnapshot {
    const count = (s: WedgeCellStatus) => this.results.filter((r) => r.status === s).length;
    return {
      state: this.state,
      total: this.cells.length,
      done: count('done'),
      failed: count('failed'),
      pending: count('pending'),
      results: this.results.map((r) => ({ ...r })),
    };
  }

  cancel(): void {
    if (this.running) this.cancelRequested = true;
  }

  async start(): Promise<WedgeQueueSnapshot> {
    if (this.running) return this.snapshot();
    this.running = true;
    this.cancelRequested = false;
    this.state = 'running';
    try {
      for (const cell of this.cells) {
        const result = this.results[cell.index];
        if (result.status === 'done' || result.status === 'failed') continue;
        if (this.cancelRequested) {
          this.state = 'cancelled';
          return this.snapshot();
        }
        result.status = 'running';
        try {
          result.metrics = await this.runner(cell);
          result.status = 'done';
          delete result.error;
        } catch (err) {
          result.status = 'failed';
          result.error = err instanceof Error ? err.message : String(err);
          // 失敗は隔離して続行する
        }
      }
      this.state = 'finished';
      return this.snapshot();
    } finally {
      this.running = false;
    }
  }

  /** 中断後の再開 = start と同じ経路 (done/failed はスキップされる)。 */
  async resume(): Promise<WedgeQueueSnapshot> {
    return this.start();
  }

  /** failed セルだけを pending に戻す (次回 start/resume で再実行)。 */
  retryFailed(): number {
    let n = 0;
    for (const r of this.results) {
      if (r.status === 'failed') {
        r.status = 'pending';
        delete r.error;
        delete r.metrics;
        n++;
      }
    }
    if (n > 0 && this.state === 'finished') this.state = 'idle';
    return n;
  }

  resultFor(cellIndex: number): WedgeCellResult | undefined {
    return this.results[cellIndex] ? { ...this.results[cellIndex] } : undefined;
  }
}

// ------------------------------------------------------------ result grid

export interface WedgeGrid {
  /** 列: 軸キー…, 'seed', 'status', 指標キー… (決定的順序) */
  columns: string[];
  /** 行: セル順 (index 昇順)。値は表データ (UI 非依存の素の値)。 */
  rows: Array<Record<string, unknown>>;
}

/**
 * 結果グリッドの表データを組み立てる。
 * 指標列の順序は「最初に現れたセルの metrics のキー順」で決定的に固定する。
 * 比較UIへの接続は、行から2セルを選んで patch を渡す形を想定 (README 参照)。
 */
export function buildResultGrid(
  cells: readonly WedgeCell[],
  results: readonly WedgeCellResult[],
): WedgeGrid {
  const axisKeys: string[] = [];
  for (const cell of cells) {
    for (const k of Object.keys(cell.values)) if (!axisKeys.includes(k)) axisKeys.push(k);
  }
  const metricKeys: string[] = [];
  const byIndex = new Map(results.map((r) => [r.cellIndex, r]));
  for (const cell of cells) {
    const m = byIndex.get(cell.index)?.metrics;
    if (m) for (const k of Object.keys(m)) if (!metricKeys.includes(k)) metricKeys.push(k);
  }
  const columns = [...axisKeys, 'seed', 'status', ...metricKeys];
  const rows = cells.map((cell) => {
    const r = byIndex.get(cell.index);
    const row: Record<string, unknown> = {};
    for (const k of axisKeys) row[k] = cell.values[k];
    row.seed = cell.seed;
    row.status = r?.status ?? 'pending';
    for (const k of metricKeys) row[k] = r?.metrics?.[k] ?? null;
    return row;
  });
  return { columns, rows };
}

/** 定義+結果の決定的なフィンガープリント (基-13 の manifest 形式への接続用)。 */
export function wedgeManifestFingerprint(def: WedgeDefinition, grid: WedgeGrid): string {
  return fnv1a32(stableStringify({ def, columns: grid.columns, rows: grid.rows })).toString(16);
}
