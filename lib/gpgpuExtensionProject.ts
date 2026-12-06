import {
  getExtensionRecord,
  getExtensionRecords,
  isExtensionReferenced,
  registerExtensionPackage,
  type ExtensionPackage,
  type ExtensionRecord,
} from './gpgpuExtensionStore';

/**
 * Project references for extensions (EXT-3, EXT-METHOD-DESIGN,
 * design D6): a project records WHICH extensions it uses
 * (id / version / content hash), may bundle declarative
 * packages, and on open the references are reconciled against
 * the local store. Anything that cannot be honoured — not
 * registered, registered but changed, or the master switch
 * off — is surfaced through the notice store below, in the
 * same shape whatever the cause: never a silent skip
 * (design D4b note 2 included).
 *
 * The block is optional and additive on the project format
 * (the workspaces precedent): projects with no referenced
 * extensions save without it, byte-shape unchanged, and files
 * without it load unchanged.
 */

export interface ExtensionRef {
  id: string;
  version: string;
  contentHash: string;
}

export interface ExtensionProjectBlock {
  refs: ExtensionRef[];
  /** Bundled declarative packages (never procedural ones). */
  embedded?: ExtensionPackage[];
}

export type ExtensionRefStatus = 'ok' | 'missing' | 'changed' | 'master-off';

export interface ExtensionRefReconcile {
  ref: ExtensionRef;
  status: ExtensionRefStatus;
}

export interface ExtensionReconcileResult {
  entries: ExtensionRefReconcile[];
  /** The refs that cannot be honoured, in file order. */
  problems: ExtensionRefReconcile[];
}

/** Build the block for the current store state. Referenced
 *  records only (master on AND enabled); declarative packages
 *  are bundled, procedural ones are referenced only (D6).
 *  Returns undefined when nothing is referenced, so ordinary
 *  projects keep their exact saved shape. */
export function buildExtensionProjectBlock(
  records: readonly ExtensionRecord[],
  masterEnabled: boolean,
): ExtensionProjectBlock | undefined {
  const referenced = records.filter((r) => isExtensionReferenced(r, masterEnabled));
  if (referenced.length === 0) return undefined;
  const refs: ExtensionRef[] = referenced.map((r) => ({
    id: r.manifest.id,
    version: r.manifest.version,
    contentHash: r.contentHash,
  }));
  const embedded = referenced
    .filter((r) => r.manifest.kind !== 'script-operator')
    .map((r): ExtensionPackage => ({ manifest: r.manifest, items: r.items }));
  return embedded.length > 0 ? { refs, embedded } : { refs };
}

/** Tolerant structural parse (the parseProjectData discipline:
 *  the block passes through structurally; reconciliation is
 *  the stage that judges it). Malformed entries drop one by
 *  one; a malformed block reads as no block. */
export function parseExtensionProjectBlock(raw: unknown): ExtensionProjectBlock | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.refs)) return undefined;
  const refs: ExtensionRef[] = [];
  for (const entry of obj.refs) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || typeof e.version !== 'string' || typeof e.contentHash !== 'string') continue;
    refs.push({ id: e.id, version: e.version, contentHash: e.contentHash });
  }
  if (refs.length === 0) return undefined;
  const embedded: ExtensionPackage[] = [];
  if (Array.isArray(obj.embedded)) {
    for (const entry of obj.embedded) {
      if (typeof entry !== 'object' || entry === null) continue;
      const e = entry as Record<string, unknown>;
      const manifest = e.manifest as ExtensionPackage['manifest'] | undefined;
      if (!manifest || typeof manifest.id !== 'string' || !Array.isArray(e.items)) continue;
      embedded.push({ manifest, items: e.items as ExtensionPackage['items'] });
    }
  }
  return embedded.length > 0 ? { refs, embedded } : { refs };
}

/** Judge every reference against the local store. With the
 *  master switch off, every reference reports 'master-off' —
 *  the same display shape as the other problems (D4b). */
export function reconcileExtensionProject(
  block: ExtensionProjectBlock,
  records: readonly ExtensionRecord[],
  masterEnabled: boolean,
): ExtensionReconcileResult {
  const entries: ExtensionRefReconcile[] = block.refs.map((ref) => {
    if (!masterEnabled) return { ref, status: 'master-off' as const };
    const record = records.find((r) => r.manifest.id === ref.id);
    if (!record) return { ref, status: 'missing' as const };
    if (record.manifest.version !== ref.version || record.contentHash !== ref.contentHash) {
      return { ref, status: 'changed' as const };
    }
    return { ref, status: 'ok' as const };
  });
  return { entries, problems: entries.filter((e) => e.status !== 'ok') };
}

/** Register the bundled declarative packages (validated like
 *  any intake; EXT-1). A bundled procedural package is refused
 *  by design (D6: procedural packages are reference-only) and
 *  reported, not dropped silently. */
export function registerEmbeddedExtensions(
  block: ExtensionProjectBlock,
  knownKeys: ReadonlySet<string>,
): { registeredIds: string[]; errors: string[] } {
  const registeredIds: string[] = [];
  const errors: string[] = [];
  for (const pkg of block.embedded ?? []) {
    if (pkg.manifest.kind === 'script-operator') {
      errors.push(`${pkg.manifest.id}: procedural packages are never bundled (reference only)`);
      continue;
    }
    const result = registerExtensionPackage(pkg, knownKeys);
    if (result.ok) registeredIds.push(pkg.manifest.id);
    else errors.push(...result.errors.map((e) => `${pkg.manifest.id}: ${e}`));
  }
  return { registeredIds, errors };
}

// ---- Notice store (the missing-display surface) ----

export interface ExtensionProjectNoticeState {
  active: boolean;
  problems: ExtensionRefReconcile[];
  embeddedErrors: string[];
}

const STATUS_LABELS: Record<ExtensionRefStatus, string> = {
  ok: '',
  missing: '未登録',
  changed: '登録内容と異なる',
  'master-off': '拡張機能がオフ',
};

export function extensionProjectNoticeText(state: ExtensionProjectNoticeState): string {
  const parts = state.problems.map((p) => `${p.ref.id}（${STATUS_LABELS[p.status]}）`);
  const base = parts.length > 0
    ? `このプロジェクトが参照する拡張が使えません: ${parts.join('、')}`
    : '';
  const errs = state.embeddedErrors.length > 0
    ? `同梱された拡張を登録できませんでした: ${state.embeddedErrors.join(' / ')}`
    : '';
  return [base, errs].filter(Boolean).join(' ');
}

let noticeState: ExtensionProjectNoticeState = { active: false, problems: [], embeddedErrors: [] };
const noticeListeners = new Set<() => void>();

function emitNotice(): void {
  noticeListeners.forEach((fn) => fn());
}

export function setExtensionProjectNotice(result: ExtensionReconcileResult, embeddedErrors: string[]): void {
  noticeState = {
    active: result.problems.length > 0 || embeddedErrors.length > 0,
    problems: result.problems,
    embeddedErrors,
  };
  emitNotice();
}

export function clearExtensionProjectNotice(): void {
  noticeState = { active: false, problems: [], embeddedErrors: [] };
  emitNotice();
}

export function getExtensionProjectNotice(): ExtensionProjectNoticeState {
  return noticeState;
}

export function subscribeExtensionProjectNotice(fn: () => void): () => void {
  noticeListeners.add(fn);
  return () => { noticeListeners.delete(fn); };
}

// The React read hook (useExtensionProjectNotice) lives in
// lib/useExtensionHooks.ts, for the same separation as the
// extension store.

/**
 * The apply path for an opened project: register what was
 * bundled, then reconcile against the (possibly updated)
 * store, then publish the notice. Returns the result for
 * callers that also want it inline.
 */
export function applyExtensionProjectBlock(
  block: ExtensionProjectBlock | undefined,
  knownKeys: ReadonlySet<string>,
  masterEnabled: boolean,
): ExtensionReconcileResult | null {
  if (!block) {
    clearExtensionProjectNotice();
    return null;
  }
  const embedded = registerEmbeddedExtensions(block, knownKeys);
  const result = reconcileExtensionProject(block, getExtensionRecords(), masterEnabled);
  setExtensionProjectNotice(result, embedded.errors);
  return result;
}

export function currentExtensionProjectBlock(masterEnabled: boolean): ExtensionProjectBlock | undefined {
  return buildExtensionProjectBlock(getExtensionRecords(), masterEnabled);
}

export function findExtensionRecord(id: string): ExtensionRecord | undefined {
  return getExtensionRecord(id);
}
