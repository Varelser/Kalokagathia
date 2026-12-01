// WP28 stage 1: named static lists (entity key `gpgpuNamedLists`).
//
// Grasshopper-style authoring-time lists as a product-wide grammar:
// a named list is a JSON-held definition (numbers or strings) that
// authoring surfaces (pipeline graph nodes, expression fields) can
// reference by name. Lists are STATIC: they are evaluated at
// authoring / compile time, never on the GPU. Order is meaningful
// (stage-1 decision): item / shift / sort operate on positions.
//
// The static grammar lives here as pure functions so the graph
// compiler, the expression layer and tests share one specification:
//   series / range / sequence  - generation
//   item / shift / sort / cull / reverse - list operations
//   format / join / split      - text operations
//
// Storage discipline follows gpgpuGroupsData: a JSON string in the
// config, '' when empty, sanitised on parse, capped in count and
// length so a corrupt or oversized value degrades to fewer lists
// instead of breaking the scene.

export type NamedListKind = 'numbers' | 'strings';

export interface NamedListDef {
  /** Reference name used by graph nodes and expression fields. */
  name: string;
  kind: NamedListKind;
  values: readonly (number | string)[];
}

export const NAMED_LIST_MAX_LISTS = 64;
export const NAMED_LIST_MAX_VALUES = 4096;
export const NAMED_LIST_NAME_MAX = 64;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function sanitizeNamedList(raw: unknown): NamedListDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (!name || name.length > NAMED_LIST_NAME_MAX) return null;
  const kind: NamedListKind = d.kind === 'strings' ? 'strings' : 'numbers';
  const rawValues = Array.isArray(d.values) ? d.values : [];
  const values: (number | string)[] = [];
  for (const v of rawValues) {
    if (values.length >= NAMED_LIST_MAX_VALUES) break;
    if (kind === 'numbers') {
      if (isFiniteNumber(v)) values.push(v);
    } else if (typeof v === 'string') {
      values.push(v);
    } else if (isFiniteNumber(v)) {
      values.push(String(v));
    }
  }
  return { name, kind, values };
}

/** Parse the entity key. Invalid entries are skipped, never thrown. */
export function parseNamedLists(data: string): NamedListDef[] {
  if (!data) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: NamedListDef[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (out.length >= NAMED_LIST_MAX_LISTS) break;
    const def = sanitizeNamedList(item);
    if (!def || seen.has(def.name)) continue;
    seen.add(def.name);
    out.push(def);
  }
  return out;
}

export function serializeNamedLists(lists: readonly NamedListDef[]): string {
  if (lists.length === 0) return '';
  return JSON.stringify(
    lists.map((l) => ({ name: l.name, kind: l.kind, values: [...l.values] })),
  );
}

export function findNamedList(
  lists: readonly NamedListDef[],
  name: string,
): NamedListDef | undefined {
  return lists.find((l) => l.name === name);
}

// ---------------------------------------------------------------------------
// Static grammar (pure, deterministic)
// ---------------------------------------------------------------------------

/** Series: start, start+step, ... (count entries). */
export function listSeries(start: number, step: number, count: number): number[] {
  const n = Math.max(0, Math.min(NAMED_LIST_MAX_VALUES, Math.floor(count)));
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(start + step * i);
  return out;
}

/** Range: evenly spaced values from lo to hi inclusive (count entries). */
export function listRange(lo: number, hi: number, count: number): number[] {
  const n = Math.max(0, Math.min(NAMED_LIST_MAX_VALUES, Math.floor(count)));
  if (n === 0) return [];
  if (n === 1) return [lo];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(lo + ((hi - lo) * i) / (n - 1));
  return out;
}

/** Item: value at index (wraps when wrap is true, else clamps). */
export function listItem<T>(values: readonly T[], index: number, wrap = false): T | undefined {
  if (values.length === 0) return undefined;
  let i = Math.floor(index);
  if (wrap) i = ((i % values.length) + values.length) % values.length;
  else i = Math.max(0, Math.min(values.length - 1, i));
  return values[i];
}

/** Shift: move values by offset. Wrapping rotates; non-wrapping pads
 *  the vacated side with the edge value and drops the far side. */
export function listShift<T>(values: readonly T[], offset: number, wrap = true): T[] {
  const n = values.length;
  if (n === 0) return [];
  const k = Math.floor(offset);
  if (k === 0) return [...values];
  if (!wrap) return padShift(values, k);
  const r = ((k % n) + n) % n;
  return values.map((_, i) => values[(((i - r) % n) + n) % n]);
}

function padShift<T>(values: readonly T[], k: number): T[] {
  const n = values.length;
  if (k === 0) return [...values];
  if (k > 0) {
    // Values move forward; the head is filled by dropping from the tail.
    const keep = Math.max(0, n - Math.min(k, n));
    return [...Array(Math.min(k, n)).fill(values[0] as T), ...values.slice(0, keep)].slice(0, n);
  }
  return [...values.slice(Math.min(-k, n)), ...Array(Math.min(-k, n)).fill(values[n - 1] as T)].slice(0, n);
}

/** Sort: ascending for numbers, lexicographic for strings (stable). */
export function listSort(values: readonly (number | string)[]): (number | string)[] {
  return [...values].sort((a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  });
}

/** Cull: keep entries whose pattern position is true (pattern repeats). */
export function listCull<T>(values: readonly T[], pattern: readonly boolean[]): T[] {
  if (pattern.length === 0) return [...values];
  return values.filter((_, i) => pattern[i % pattern.length]);
}

export function listReverse<T>(values: readonly T[]): T[] {
  return [...values].reverse();
}

/** Format: `{0}`, `{1}` placeholders filled from args. */
export function listFormat(template: string, args: readonly (number | string)[]): string {
  return template.replace(/\{(\d+)\}/g, (m, idx) => {
    const v = args[Number(idx)];
    return v === undefined ? m : String(v);
  });
}

export function listJoin(values: readonly (number | string)[], separator: string): string {
  return values.map((v) => String(v)).join(separator);
}

export function listSplit(text: string, separator: string): string[] {
  if (separator === '') return [text];
  return text.split(separator);
}

// ---------------------------------------------------------------------------
// Expression-field references (authoring surfaces)
// ---------------------------------------------------------------------------

/**
 * Expand named-list references inside an expression field at
 * authoring / compile time: `listItem('name', 2)` folds to the
 * numeric literal at that position, `listLen('name')` to the
 * list's length. The scalar expression engine itself is unchanged
 * — expansion happens before it, in keeping with the static
 * discipline. Unknown lists and non-numeric items are reported
 * in `problems` and left unexpanded, never faked.
 */
export function expandListReferencesInExpression(
  text: string,
  lists: readonly NamedListDef[],
): { text: string; problems: string[] } {
  const problems: string[] = [];
  const formatNumber = (v: number): string =>
    Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
  let out = text.replace(
    /listItem\(\s*'([^']+)'\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/g,
    (whole, name: string, idx: string) => {
      const def = findNamedList(lists, name);
      if (!def) {
        problems.push(`unknown-list:${name}`);
        return whole;
      }
      const v = listItem(def.values, Number(idx));
      if (typeof v !== 'number') {
        problems.push(`not-numeric:${name}`);
        return whole;
      }
      return formatNumber(v);
    },
  );
  out = out.replace(/listLen\(\s*'([^']+)'\s*\)/g, (whole, name: string) => {
    const def = findNamedList(lists, name);
    if (!def) {
      problems.push(`unknown-list:${name}`);
      return whole;
    }
    return String(def.values.length);
  });
  return { text: out, problems };
}
