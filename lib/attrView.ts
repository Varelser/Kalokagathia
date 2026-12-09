/**
 * ki3-attrview — 基-3 第1段「静的属性の可視化コア」(隔離実装)
 *
 * 製品ツリーには一切触れない純ロジックモジュール。UI が消費する
 * データ層だけを提供する:
 *   (1) 表データ化  … ベイク済み属性を 行=粒子 / 列=スロット にし、
 *       ソート・フィルタ可能な形で返す
 *   (2) 列ごとの統計 … min / max / 平均 / 中央値 / ヒストグラム
 *   (3) ヒートマップ用 … 列ごと (または全体) 正規化した値行列
 *
 * 入力の実データ形式 (製品側の実コードで確認済み):
 *   - lib/gpgpuGroupBridge.ts の getLastAttrBake() が
 *     { data: Float32Array, texSize: number } を返す。
 *   - data は texSize*texSize 粒子 × 4 チャンネルのインターリーブ
 *     (RGBA = スロット 0..3)。粒子 i・スロット s の値は data[i*4+s]。
 *     buildAttributeData (lib/gpgpuAttributes.ts) の出力そのもので、
 *     値は原則 0..1 (色駆動スロット colorRawSlots だけが生値)。
 *   - 拡張スロット 4..7 は別配列 (buildAttributeDataExt の出力、
 *     同じインターリーブ) で、橋には出ていない。渡されれば
 *     8 スロット表として結合する (extData 引数)。
 *
 * 欠損の扱い (本モジュールの規約):
 *   - 有限でない値 (NaN / +Infinity / -Infinity) を「欠損」とする。
 *   - 統計は欠損を除外して計算し、valid / missing の件数を併記する。
 *   - ソートでは欠損は方向によらず常に最後。
 *   - フィルタの数値比較では欠損は常に不一致 (present / missing
 *     演算子でのみ明示的に拾える)。
 *   - ヒートマップ行列では欠損は NaN のまま残す (UI 側で「欠損色」に
 *     できるよう、勝手に 0 へ寄せない)。
 *
 * 依存なし・副作用なし。全関数は入力配列を変更しない。
 */

export interface AttrBakeInput {
  /** インターリーブ済みベイク配列 (粒子 × slotsPerParticle)。 */
  data: ArrayLike<number>;
  /** 粒子数。省略時は data.length / slotsPerParticle から求める。 */
  count?: number;
  /** 橋の texSize (count = texSize*texSize)。count と併用時は count 優先。 */
  texSize?: number;
  /** スロット名 (長さ = スロット数)。 */
  slotNames: readonly string[];
  /**
   * 1粒子あたりのチャンネル数 (ストライド)。省略時は slotNames.length。
   * 名前を付けたスロット数より大きくてもよい (その場合、名前の無い
   * チャンネルは読み飛ばし、名前のあるスロットだけを列にする)。
   * 名前数より小さい指定は不可 (名前のあるスロットが読めなくなる)。
   */
  slotsPerParticle?: number;
  /** 拡張スロット 4..7 のインターリーブ配列 (任意)。 */
  extData?: ArrayLike<number> | null;
  /** 拡張スロット名 (extData がある場合必須、通常 4 本)。 */
  extSlotNames?: readonly string[];
  /** 拡張側の 1 粒子あたりチャンネル数 (ストライド)。省略時は extSlotNames.length。 */
  extSlotsPerParticle?: number;
}

export interface AttrTable {
  /** 粒子数 (行数)。 */
  count: number;
  /** 全スロット名 (基本 + 拡張)。 */
  slotNames: string[];
  /** 列ごとの値 (列優先)。columns[s][i] = 粒子 i のスロット s の生値。 */
  columns: Float32Array[];
  /** 有効値マスク。valid[s][i] = 1 なら有限値、0 なら欠損。 */
  valid: Uint8Array[];
}

export interface ColumnStats {
  slot: number;
  name: string;
  /** 全粒子数。 */
  count: number;
  /** 有効値の件数。 */
  valid: number;
  /** 欠損の件数。 */
  missing: number;
  /** 有効値が 0 件なら全て null。 */
  min: number | null;
  max: number | null;
  mean: number | null;
  /** 真の中央値 (偶数件は中央2値の平均)。製品側 computeScalarStats の p50 (floor インデックス) とは定義が違う点に注意。 */
  median: number | null;
  /** ヒストグラム。有効値 0 件なら bins は空。 */
  histogram: { edges: number[]; counts: number[] };
}

export type SortDirection = 'asc' | 'desc';

export interface SortSpec {
  slot: number;
  direction: SortDirection;
}

export type FilterOp =
  | 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'neq'
  | 'between' | 'present' | 'missing';

export interface FilterSpec {
  slot: number;
  op: FilterOp;
  /** between 以外の数値比較で使う値。 */
  value?: number;
  /** between の上限 (下限は value)。 */
  value2?: number;
}

export interface ViewRow {
  /** 元の粒子インデックス。 */
  index: number;
  /** スロット順の値。欠損は null。 */
  values: (number | null)[];
}

export interface HeatmapMatrix {
  /** 行優先の正規化値 (count × slotCount)。欠損は NaN。 */
  values: Float32Array;
  slotCount: number;
  /** 正規化に使った列ごとの min / max (global モードでは全列同値)。 */
  mins: (number | null)[];
  maxs: (number | null)[];
  mode: 'column' | 'global';
}

function isValid(v: number): boolean {
  return Number.isFinite(v);
}

function checkSlot(table: AttrTable, slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= table.slotNames.length) {
    throw new RangeError(`slot ${slot} out of range (0..${table.slotNames.length - 1})`);
  }
}

/** ベイク入力を列優先の表に変換する。入力は変更しない。 */
export function buildAttrTable(input: AttrBakeInput): AttrTable {
  const slotsPerParticle = input.slotsPerParticle ?? input.slotNames.length;
  if (!Number.isInteger(slotsPerParticle) || slotsPerParticle < 1 || slotsPerParticle < input.slotNames.length) {
    throw new Error(
      `slotsPerParticle (${slotsPerParticle}) must be a positive integer >= slotNames.length (${input.slotNames.length})`,
    );
  }
  if (input.texSize !== undefined && (!Number.isInteger(input.texSize) || input.texSize < 0)) {
    throw new Error(`texSize must be a non-negative integer, got ${input.texSize}`);
  }
  const count =
    input.count ?? (input.texSize !== undefined ? input.texSize * input.texSize : input.data.length / slotsPerParticle);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`count must be a non-negative integer, got ${count}`);
  }
  if (input.data.length < count * slotsPerParticle) {
    throw new Error(
      `data too short: need ${count * slotsPerParticle}, got ${input.data.length}`,
    );
  }

  const names: string[] = [...input.slotNames];
  const columns: Float32Array[] = [];
  const valid: Uint8Array[] = [];
  for (let s = 0; s < input.slotNames.length; s++) {
    const col = new Float32Array(count);
    const val = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      const v = input.data[i * slotsPerParticle + s];
      col[i] = v;
      // 有効性は格納後の float32 値で判定する。double では有限でも
      // float32 の範囲を超える値 (例: 1e40) は Infinity として格納
      // されるため、格納前の値で判定すると有効扱いになってしまう。
      val[i] = isValid(col[i]) ? 1 : 0;
    }
    columns.push(col);
    valid.push(val);
  }

  // 拡張スロット (4..7): 別配列を列として後ろに足す。
  if (input.extData != null) {
    const extNames = input.extSlotNames ?? [];
    if (extNames.length === 0) {
      throw new Error('extSlotNames is required when extData is given');
    }
    const extSlotsPerParticle = input.extSlotsPerParticle ?? extNames.length;
    if (!Number.isInteger(extSlotsPerParticle) || extSlotsPerParticle < 1 || extSlotsPerParticle < extNames.length) {
      throw new Error(
        `extSlotsPerParticle (${extSlotsPerParticle}) must be a positive integer >= extSlotNames.length (${extNames.length})`,
      );
    }
    if (input.extData.length < count * extSlotsPerParticle) {
      throw new Error(
        `extData too short: need ${count * extSlotsPerParticle}, got ${input.extData.length}`,
    );
    }
    for (let s = 0; s < extNames.length; s++) {
      const col = new Float32Array(count);
      const val = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        const v = input.extData[i * extSlotsPerParticle + s];
        col[i] = v;
        val[i] = isValid(col[i]) ? 1 : 0;
      }
      names.push(extNames[s]);
      columns.push(col);
      valid.push(val);
    }
  }

  return { count, slotNames: names, columns, valid };
}

/**
 * 橋 (getLastAttrBake) の戻り値をそのまま受ける薄い入口。
 * bake が null の場合は null を返す (ベイク未実施 = 表示する物が無い)。
 */
export function tableFromLastBake(
  bake: { data: ArrayLike<number>; texSize: number } | null,
  slotNames: readonly string[],
  ext?: { data: ArrayLike<number>; slotNames: readonly string[] } | null,
): AttrTable | null {
  if (bake == null) return null;
  // 橋のベイクは基本・拡張とも 4 チャンネル固定のインターリーブ
  // (モジュール冒頭の入力形式を参照)。ストライドを名前数から
  // 導かせると、名前が 4 本未満のときにチャンネル境界がずれて
  // 全粒子を誤読するため、この入口で 4 に固定する。
  return buildAttrTable({
    data: bake.data,
    texSize: bake.texSize,
    slotNames,
    slotsPerParticle: 4,
    extData: ext?.data ?? null,
    extSlotNames: ext?.slotNames,
    extSlotsPerParticle: 4,
  });
}

/** 1 行 (粒子) の値をスロット順に返す。欠損は null。 */
export function rowValues(table: AttrTable, index: number): (number | null)[] {
  if (!Number.isInteger(index) || index < 0 || index >= table.count) {
    throw new RangeError(`row index ${index} out of range (0..${table.count - 1})`);
  }
  return table.columns.map((col, s) => (table.valid[s][index] === 1 ? col[index] : null));
}

/** 列ごとの統計。histBins はヒストグラムのビン数 (既定 10、1 以上)。 */
export function columnStats(table: AttrTable, slot: number, histBins = 10): ColumnStats {
  checkSlot(table, slot);
  if (!Number.isInteger(histBins) || histBins < 1) {
    throw new RangeError(`histBins must be a positive integer, got ${histBins}`);
  }
  const col = table.columns[slot];
  const val = table.valid[slot];
  const sorted: number[] = [];
  let sum = 0;
  for (let i = 0; i < table.count; i++) {
    if (val[i] === 1) {
      sorted.push(col[i]);
      sum += col[i];
    }
  }
  const validCount = sorted.length;
  const base: ColumnStats = {
    slot,
    name: table.slotNames[slot],
    count: table.count,
    valid: validCount,
    missing: table.count - validCount,
    min: null,
    max: null,
    mean: null,
    median: null,
    histogram: { edges: [], counts: [] },
  };
  if (validCount === 0) return base;

  sorted.sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[validCount - 1];
  const mid = Math.floor(validCount / 2);
  const median = validCount % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  // ヒストグラム: [min, max] を histBins 等分。最後のビンは右端を含む。
  // min === max (定数列) の場合は 1 ビンに全件入れる。
  let edges: number[];
  let counts: number[];
  if (min === max) {
    edges = [min, max];
    counts = [validCount];
  } else {
    edges = [];
    counts = new Array<number>(histBins).fill(0);
    const width = (max - min) / histBins;
    for (let b = 0; b <= histBins; b++) edges.push(min + width * b);
    for (const v of sorted) {
      let b = Math.floor((v - min) / width);
      if (b >= histBins) b = histBins - 1; // max ちょうどは最後のビンへ
      if (b < 0) b = 0;
      counts[b] += 1;
    }
  }

  return { ...base, min, max, mean: sum / validCount, median, histogram: { edges, counts } };
}

/** 全列の統計をスロット順に返す。 */
export function allColumnStats(table: AttrTable, histBins = 10): ColumnStats[] {
  return table.slotNames.map((_, s) => columnStats(table, s, histBins));
}

/**
 * ソートした行インデックスの列を返す (安定ソート)。
 * 欠損は方向によらず常に最後。同値・欠損同士は元の順序を保つ。
 */
export function sortRowIndices(table: AttrTable, spec: SortSpec): number[] {
  checkSlot(table, spec.slot);
  const col = table.columns[spec.slot];
  const val = table.valid[spec.slot];
  const dir = spec.direction === 'desc' ? -1 : 1;
  const indices = Array.from({ length: table.count }, (_, i) => i);
  indices.sort((a, b) => {
    const va = val[a] === 1;
    const vb = val[b] === 1;
    if (va && !vb) return -1;
    if (!va && vb) return 1;
    if (!va && !vb) return a - b;
    const d = (col[a] - col[b]) * dir;
    return d !== 0 ? d : a - b;
  });
  return indices;
}

function matchesFilter(table: AttrTable, index: number, f: FilterSpec): boolean {
  const isVal = table.valid[f.slot][index] === 1;
  if (f.op === 'present') return isVal;
  if (f.op === 'missing') return !isVal;
  if (!isVal) return false; // 数値比較では欠損は常に不一致
  const v = table.columns[f.slot][index];
  switch (f.op) {
    case 'lt': return v < (f.value as number);
    case 'lte': return v <= (f.value as number);
    case 'gt': return v > (f.value as number);
    case 'gte': return v >= (f.value as number);
    case 'eq': return v === f.value;
    case 'neq': return v !== f.value;
    case 'between': return v >= (f.value as number) && v <= (f.value2 as number);
    default: throw new Error(`unknown filter op: ${String(f.op)}`);
  }
}

/** フィルタ (複数条件は AND) に一致する行インデックスを元の順序で返す。 */
export function filterRowIndices(table: AttrTable, filters: readonly FilterSpec[]): number[] {
  for (const f of filters) checkSlot(table, f.slot);
  const out: number[] = [];
  for (let i = 0; i < table.count; i++) {
    if (filters.every((f) => matchesFilter(table, i, f))) out.push(i);
  }
  return out;
}

/**
 * UI が直接消費する「ビュー」: フィルタ → ソート → 上限、の順で
 * 行を実体化する。limit 省略時は全件。
 */
export function buildView(
  table: AttrTable,
  opts: { filters?: readonly FilterSpec[]; sort?: SortSpec; limit?: number } = {},
): ViewRow[] {
  let indices = opts.filters && opts.filters.length > 0
    ? filterRowIndices(table, opts.filters)
    : Array.from({ length: table.count }, (_, i) => i);
  if (opts.sort) {
    const order = sortRowIndices(table, opts.sort);
    const keep = new Set(indices);
    indices = order.filter((i) => keep.has(i));
  }
  if (opts.limit !== undefined) indices = indices.slice(0, Math.max(0, opts.limit));
  return indices.map((index) => ({ index, values: rowValues(table, index) }));
}

/**
 * ヒートマップ用に 0..1 へ正規化した行列を返す。
 * mode 'column' (既定): 列ごとにその列の min..max で正規化する。
 * mode 'global': 全列共通の min..max で正規化する。
 * 定数列 (min === max) の有効値は 0.5 (中央) に置く。
 * 有効値が 1 件も無い列は全て NaN。欠損は常に NaN のまま。
 */
export function heatmapMatrix(table: AttrTable, mode: 'column' | 'global' = 'column'): HeatmapMatrix {
  const slotCount = table.slotNames.length;
  const mins: (number | null)[] = [];
  const maxs: (number | null)[] = [];
  for (let s = 0; s < slotCount; s++) {
    const st = columnStats(table, s, 1);
    mins.push(st.min);
    maxs.push(st.max);
  }
  if (mode === 'global') {
    let gMin: number | null = null;
    let gMax: number | null = null;
    for (let s = 0; s < slotCount; s++) {
      if (mins[s] != null) gMin = gMin == null ? mins[s] : Math.min(gMin, mins[s] as number);
      if (maxs[s] != null) gMax = gMax == null ? maxs[s] : Math.max(gMax, maxs[s] as number);
    }
    for (let s = 0; s < slotCount; s++) {
      mins[s] = gMin;
      maxs[s] = gMax;
    }
  }
  const values = new Float32Array(table.count * slotCount);
  for (let s = 0; s < slotCount; s++) {
    const mn = mins[s];
    const mx = maxs[s];
    for (let i = 0; i < table.count; i++) {
      const outIdx = i * slotCount + s;
      if (table.valid[s][i] !== 1 || mn == null || mx == null) {
        values[outIdx] = NaN;
      } else if (mx === mn) {
        values[outIdx] = 0.5;
      } else {
        values[outIdx] = (table.columns[s][i] - mn) / (mx - mn);
      }
    }
  }
  return { values, slotCount, mins, maxs, mode };
}
