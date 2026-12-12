/**
 * bakeV21Opfs.ts — Phase 2D OPFS layer for bake v2.1:
 * chunk source, two-generation manifest protocol, quota
 * guard (standalone units; browser OPFS required at runtime).
 *
 * Layout (detail spec §2.2):
 *   opfs:/monosphere_bakes/{bakeId}/
 *     manifest_a.json / manifest_b.json   (A/B slots)
 *     activity.bin                        (4D unit 2: the bake's
 *                                          activity chunk, present
 *                                          when the v2.1 manifest
 *                                          declares activity; its
 *                                          sha256 is sealed into the
 *                                          generation manifest)
 *     chunks/chunk_0000.bin ...
 *     checkpoints/ckpt_0000.bin ...
 *
 * Commit order (crash-safe by construction):
 *   1. write chunk files (createWritable + close = flush)
 *      and, when the bake declares activity, the activity
 *      chunk file;
 *   2. write the checkpoint file;
 *   3. write the OTHER manifest slot with generation + 1
 *      and a sha256 over the manifest body.
 * Recovery reads both slots, verifies sha256, adopts the
 * valid one with the larger generation, and discards
 * orphan chunks beyond committedFrames. A crash at any
 * point leaves either the previous generation (fully
 * valid) or the new one (only adopted once its manifest
 * landed) — never a half-committed state.
 *
 * Quota guard (detail spec §2.2): before writing, if
 * remaining < max(512 MB, 2 * estimatedChunkSize), the
 * caller must stop in state PAUSED_QUOTA_LOW with the last
 * committed checkpoint intact. checkBakeQuota is a pure
 * function so the rule is testable outside a browser.
 *
 * This module intentionally uses structural typings for the
 * OPFS handles so it type-checks without DOM libs and can
 * be driven by a test double with the same shape.
 */

import type { BakeV21Manifest, BakeV21ActivitySpec } from './gpgpuStateCacheV21';
import type { BakeV21ChunkSource } from './bakeV21Chunks';
import { BAKE_V21_ACTIVITY_FILE_NAME, readBakeV21ActivityChunk } from './bakeV21Chunks';

/* ---------------- structural OPFS typings ---------------- */

export interface OpfsFileHandleLike {
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable(): Promise<{
    write(data: Uint8Array): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

export interface OpfsDirHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterableIterator<string>;
}

export async function opfsRoot(): Promise<OpfsDirHandleLike> {
  const nav = (globalThis as unknown as { navigator?: { storage?: { getDirectory(): Promise<OpfsDirHandleLike> } } }).navigator;
  if (!nav?.storage?.getDirectory) {
    throw new Error('この環境では OPFS（navigator.storage.getDirectory）が使えません。');
  }
  return nav.storage.getDirectory();
}

/* ---------------- write support + save routing ---------------- */

/**
 * OPFS write support, probed WITHOUT touching storage.
 * Reading needs only getDirectory + getFile (present in
 * Safari 15.2+), but a main-thread write needs
 * FileSystemFileHandle.createWritable, which Safari has
 * never shipped on the main thread (its only write API is
 * the worker-only createSyncAccessHandle). The root-only
 * guard in opfsRoot() therefore waves Safari through to a
 * write that is guaranteed to throw a TypeError on the
 * first file — the failure the 2026-12-09 save-path
 * inspection recorded. Callers that offer OPFS as a save
 * destination probe this first (OPFS-FIX plan A).
 */
export type OpfsWriteSupport =
  | { supported: true }
  | { supported: false; reason: 'no-opfs' | 'no-create-writable' };

export function probeOpfsWriteSupport(): OpfsWriteSupport {
  const nav = (globalThis as unknown as { navigator?: { storage?: { getDirectory?: unknown } } }).navigator;
  if (typeof nav?.storage?.getDirectory !== 'function') {
    return { supported: false, reason: 'no-opfs' };
  }
  const handleCtor = (globalThis as unknown as {
    FileSystemFileHandle?: { prototype?: { createWritable?: unknown } };
  }).FileSystemFileHandle;
  if (typeof handleCtor?.prototype?.createWritable !== 'function') {
    return { supported: false, reason: 'no-create-writable' };
  }
  return { supported: true };
}

export type OpfsSaveOutcome<T> =
  | { route: 'opfs'; value: T }
  | { route: 'file'; reason: 'unsupported' | 'write-failed'; error?: unknown };

/**
 * Run an OPFS write, or route the caller to its file path:
 * an unsupported environment never attempts the write, and
 * a write that still fails at runtime reports
 * 'write-failed' with the error attached, so the caller
 * can fall back to files WITHOUT losing the artefact it
 * just produced (OPFS-FIX plan B). What "save to file"
 * means stays with the caller — it differs per call site.
 */
export async function attemptOpfsSave<T>(
  support: OpfsWriteSupport,
  write: () => Promise<T>,
): Promise<OpfsSaveOutcome<T>> {
  if (!support.supported) return { route: 'file', reason: 'unsupported' };
  try {
    return { route: 'opfs', value: await write() };
  } catch (error) {
    return { route: 'file', reason: 'write-failed', error };
  }
}

/* ---------------- store ---------------- */

const pad4 = (n: number): string => String(n).padStart(4, '0');
export const bakeChunkFileName = (i: number): string => `chunk_${pad4(i)}.bin`;
export const bakeCheckpointFileName = (frame: number): string => `ckpt_${pad4(frame)}.bin`;

export interface BakeV21OpfsStore {
  readonly bakeId: string;
  writeChunk(chunkIndex: number, bytes: Uint8Array): Promise<void>;
  readChunk(chunkIndex: number): Promise<Uint8Array>;
  listChunks(): Promise<number[]>;
  deleteChunk(chunkIndex: number): Promise<void>;
  writeCheckpoint(frame: number, bytes: Uint8Array): Promise<void>;
  readCheckpoint(frame: number): Promise<Uint8Array>;
  deleteCheckpoint(frame: number): Promise<void>;
  listCheckpoints(): Promise<number[]>;
  writeManifestSlot(slot: 'a' | 'b', text: string): Promise<void>;
  readManifestSlot(slot: 'a' | 'b'): Promise<string | null>;
  /** The bake's activity chunk file (4D unit 2), stored
   *  beside the manifest slots under the activity chunk's
   *  canonical file name. readActivity returns null when
   *  the file is genuinely absent. */
  writeActivity(bytes: Uint8Array): Promise<void>;
  readActivity(): Promise<Uint8Array | null>;
  deleteActivity(): Promise<void>;
}

async function writeFile(dir: OpfsDirHandleLike, name: string, bytes: Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (e) {
    try { await writable.abort(); } catch { /* already closed */ }
    throw e;
  }
}

async function readFile(dir: OpfsDirHandleLike, name: string): Promise<Uint8Array | null> {
  try {
    const handle = await dir.getFileHandle(name);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (e) {
    // Only a genuinely absent file reads as null. Any
    // other failure (a transient I/O error above all)
    // must propagate: recoverBakeV21 treats two
    // unreadable manifest slots as "fresh bake" and, with
    // discardOrphans, would delete every committed chunk
    // on the strength of a read that never happened
    // (FIX-S2-OPFS, review S2 #6).
    if ((e as { name?: unknown } | null)?.name === 'NotFoundError') return null;
    throw e;
  }
}

async function listMatching(dir: OpfsDirHandleLike, pattern: RegExp): Promise<number[]> {
  const out: number[] = [];
  for await (const name of dir.keys()) {
    const m = pattern.exec(name);
    if (m) out.push(Number(m[1]));
  }
  return out.sort((a, b) => a - b);
}

export async function openBakeV21OpfsStore(
  bakeId: string, rootDir?: OpfsDirHandleLike,
): Promise<BakeV21OpfsStore> {
  const root = rootDir ?? await opfsRoot();
  const base = await root.getDirectoryHandle('monosphere_bakes', { create: true });
  const bakeDir = await base.getDirectoryHandle(bakeId, { create: true });
  const chunksDir = await bakeDir.getDirectoryHandle('chunks', { create: true });
  const ckptDir = await bakeDir.getDirectoryHandle('checkpoints', { create: true });
  return {
    bakeId,
    writeChunk: (i, bytes) => writeFile(chunksDir, bakeChunkFileName(i), bytes),
    readChunk: async (i) => {
      const data = await readFile(chunksDir, bakeChunkFileName(i));
      if (!data) throw new Error(`チャンク ${i} が OPFS にありません。`);
      return data;
    },
    listChunks: () => listMatching(chunksDir, /^chunk_(\d+)\.bin$/),
    deleteChunk: (i) => chunksDir.removeEntry(bakeChunkFileName(i)),
    writeCheckpoint: (frame, bytes) => writeFile(ckptDir, bakeCheckpointFileName(frame), bytes),
    readCheckpoint: async (frame) => {
      const data = await readFile(ckptDir, bakeCheckpointFileName(frame));
      if (!data) throw new Error(`チェックポイント ${frame} が OPFS にありません。`);
      return data;
    },
    listCheckpoints: () => listMatching(ckptDir, /^ckpt_(\d+)\.bin$/),
    deleteCheckpoint: (frame) => ckptDir.removeEntry(bakeCheckpointFileName(frame)),
    writeManifestSlot: (slot, text) => writeFile(bakeDir, `manifest_${slot}.json`, new TextEncoder().encode(text)),
    readManifestSlot: async (slot) => {
      const data = await readFile(bakeDir, `manifest_${slot}.json`);
      return data ? new TextDecoder().decode(data) : null;
    },
    writeActivity: (bytes) => writeFile(bakeDir, BAKE_V21_ACTIVITY_FILE_NAME, bytes),
    readActivity: () => readFile(bakeDir, BAKE_V21_ACTIVITY_FILE_NAME),
    deleteActivity: () => bakeDir.removeEntry(BAKE_V21_ACTIVITY_FILE_NAME),
  };
}

/** The 2C chunk-source boundary, backed by OPFS. */
export function opfsChunkSource(store: BakeV21OpfsStore, chunkCount: number): BakeV21ChunkSource {
  return {
    chunkCount,
    readChunk: (i) => store.readChunk(i),
  };
}

/* ---------------- two-generation manifest ---------------- */

export interface BakeV21GenerationManifest {
  bakeId: string;
  generation: number;
  committedFrames: number;
  chunkCount: number;
  framesPerChunk: number;
  checkpointFrame: number | null;
  /** The v2.1 bake manifest, verbatim. */
  v21Manifest: BakeV21Manifest;
  /** sha256 of the activity chunk bytes (4D unit 2), sealed
   *  with the generation: present iff the v2.1 manifest
   *  declares activity. Readers verify the stored activity
   *  file against it, so activity bytes written by a commit
   *  that crashed before its manifest landed are detected
   *  under the older adopted generation — never silently
   *  adopted with it. */
  activitySha256?: string;
  sha256: string;
}

type GenerationBody = Omit<BakeV21GenerationManifest, 'sha256'>;

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: { digest(a: string, d: Uint8Array): Promise<ArrayBuffer> } } }).crypto?.subtle;
  if (!subtle) throw new Error('この環境では crypto.subtle が使えません（sha256 が必要です）。');
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

async function sealGeneration(body: GenerationBody): Promise<BakeV21GenerationManifest> {
  return { ...body, sha256: await sha256Hex(JSON.stringify(body)) };
}

async function verifyGeneration(raw: string | null): Promise<BakeV21GenerationManifest | null> {
  if (!raw) return null;
  // Only a parse/shape failure means the manifest
  // itself is bad (REVIEW (iii) S2 #6): the sha256
  // computation stays OUTSIDE the try, because an
  // environment failure there (no crypto.subtle, a
  // digest error) is not evidence about the data —
  // swallowing it made both slots read as corrupt,
  // after which recovery adopted nothing and every
  // committed chunk became a deletable orphan.
  let parsed: BakeV21GenerationManifest;
  try {
    parsed = JSON.parse(raw) as BakeV21GenerationManifest;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { sha256, ...body } = parsed;
  if (typeof sha256 !== 'string') return null;
  const expect = await sha256Hex(JSON.stringify(body));
  return expect === sha256 ? parsed : null;
}

export interface BakeV21Recovery {
  /** The adopted generation manifest, or null if neither
   *  slot verifies (fresh bake). */
  adopted: BakeV21GenerationManifest | null;
  adoptedSlot: 'a' | 'b' | null;
  /** Chunk indices present on disk but beyond the adopted
   *  generation's committed range. */
  orphanChunks: number[];
  /** Orphans actually deleted (discardOrphans: true). */
  discardedChunks: number[];
  /** Checkpoint frames present on disk but referenced
   *  by NEITHER verified manifest slot (a checkpoint
   *  written by a commit that crashed before its
   *  manifest landed, or one from a superseded slot
   *  whose manifest no longer verifies). */
  orphanCheckpoints: number[];
  /** Orphan checkpoints actually deleted. */
  discardedCheckpoints: number[];
}

export async function recoverBakeV21(
  store: BakeV21OpfsStore, options: { discardOrphans?: boolean } = {},
): Promise<BakeV21Recovery> {
  const [a, b] = await Promise.all([
    verifyGeneration(await store.readManifestSlot('a')),
    verifyGeneration(await store.readManifestSlot('b')),
  ]);
  let adopted: BakeV21GenerationManifest | null = null;
  let adoptedSlot: 'a' | 'b' | null = null;
  if (a && b) {
    if (b.generation > a.generation) { adopted = b; adoptedSlot = 'b'; } else { adopted = a; adoptedSlot = 'a'; }
  } else if (a) { adopted = a; adoptedSlot = 'a'; }
  else if (b) { adopted = b; adoptedSlot = 'b'; }

  const present = await store.listChunks();
  const orphanChunks: number[] = [];
  if (adopted) {
    const neededChunks = Math.ceil(adopted.committedFrames / adopted.framesPerChunk);
    for (const idx of present) if (idx >= neededChunks) orphanChunks.push(idx);
  } else {
    orphanChunks.push(...present);
  }
  const discardedChunks: number[] = [];
  if (options.discardOrphans) {
    for (const idx of orphanChunks) {
      await store.deleteChunk(idx);
      discardedChunks.push(idx);
    }
  }
  // Checkpoints: a frame stays live while EITHER
  // verified slot references it (the older slot is the
  // fallback if the newer manifest later fails
  // verification), so orphans are the frames neither
  // slot names (REVIEW S2 #9 item 2).
  const referenced = new Set<number>();
  for (const g of [a, b]) {
    if (g && g.checkpointFrame !== null) referenced.add(g.checkpointFrame);
  }
  const presentCkpts = await store.listCheckpoints();
  const orphanCheckpoints = presentCkpts.filter((f) => !referenced.has(f));
  const discardedCheckpoints: number[] = [];
  if (options.discardOrphans) {
    for (const frame of orphanCheckpoints) {
      await store.deleteCheckpoint(frame);
      discardedCheckpoints.push(frame);
    }
  }
  return { adopted, adoptedSlot, orphanChunks, discardedChunks, orphanCheckpoints, discardedCheckpoints };
}

export interface BakeV21CommitPlan {
  /** Chunks to write in this commit, by index. */
  chunks: Map<number, Uint8Array>;
  /** Checkpoint to write in this commit, if any. */
  checkpoint?: { frame: number; bytes: Uint8Array };
  /** The activity chunk bytes (4D unit 2): required exactly
   *  when the v2.1 manifest declares activity, refused
   *  otherwise — the same discipline as
   *  buildStateCacheFilesV21. */
  activity?: Uint8Array;
  committedFrames: number;
  chunkCount: number;
  framesPerChunk: number;
  v21Manifest: BakeV21Manifest;
}

/**
 * Commit a new generation: chunks first, then the
 * checkpoint, then the manifest into the OTHER slot with
 * generation + 1. If anything before the manifest write
 * fails, the previous generation remains the adopted one
 * and the partially written chunks become orphans for the
 * next recovery to discard.
 */
// Commit serialization (REVIEW S2 #9 item 3): commits
// on the same store instance run one at a time, so the
// recover-then-write sequence cannot interleave with
// another commit's (two concurrent commits used to read
// the same generation and race for the same slot). The
// chain is keyed on the store object: callers that open
// a second store for the same bakeId do not share this
// lock and must serialize between themselves.
const commitChains = new WeakMap<BakeV21OpfsStore, Promise<void>>();

async function withStoreCommitLock<T>(store: BakeV21OpfsStore, fn: () => Promise<T>): Promise<T> {
  const prev = commitChains.get(store) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  commitChains.set(store, prev.then(() => gate));
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function commitBakeV21Generation(
  store: BakeV21OpfsStore, plan: BakeV21CommitPlan,
): Promise<BakeV21GenerationManifest> {
  return withStoreCommitLock(store, () => commitBakeV21GenerationLocked(store, plan));
}

async function commitBakeV21GenerationLocked(
  store: BakeV21OpfsStore, plan: BakeV21CommitPlan,
): Promise<BakeV21GenerationManifest> {
  const current = await recoverBakeV21(store);
  // Overwrite refusal (REVIEW S2 #9 item 1): chunks the
  // adopted generation still references must not change
  // before the new manifest lands — a crash in between
  // would leave the old manifest pointing at new bytes,
  // breaking the header's never-half-committed
  // invariant. Extending the bake, and rewriting orphan
  // chunks (at or beyond the adopted range), stay
  // allowed; a rewrite of committed frames starts under
  // a fresh bakeId.
  if (current.adopted) {
    const adoptedChunks = Math.ceil(current.adopted.committedFrames / current.adopted.framesPerChunk);
    for (const index of plan.chunks.keys()) {
      if (index < adoptedChunks) {
        throw new Error(`コミットが採用済み世代のチャンク ${index} を上書きしようとしました (採用済みは ${adoptedChunks} チャンク)。書き換えは新しい bakeId で始めてください。`);
      }
    }
  }
  // Activity (4D unit 2): the plan must carry the activity
  // chunk bytes exactly when the v2.1 manifest declares
  // activity. Committing a declared generation without its
  // chunk would leave a store whose adopted bake cannot be
  // read back whole; chunk bytes without a declaration are
  // equally ambiguous — refuse both, before anything is
  // written.
  const declaresActivity = !!plan.v21Manifest.activity;
  if (declaresActivity && !plan.activity) {
    throw new Error('マニフェストが activity を宣言していますが、活性チャンクがコミット計画に含まれていません。');
  }
  if (!declaresActivity && plan.activity) {
    throw new Error('活性チャンクがコミット計画に含まれていますが、マニフェストに activity 宣言がありません。');
  }
  const nextSlot: 'a' | 'b' = current.adoptedSlot === 'a' ? 'b' : 'a';
  const generation = (current.adopted?.generation ?? 0) + 1;
  for (const [index, bytes] of [...plan.chunks.entries()].sort((x, y) => x[0] - y[0])) {
    await store.writeChunk(index, bytes);
  }
  if (plan.activity) {
    await store.writeActivity(plan.activity);
  }
  if (plan.checkpoint) {
    await store.writeCheckpoint(plan.checkpoint.frame, plan.checkpoint.bytes);
  }
  const sealed = await sealGeneration({
    bakeId: store.bakeId,
    generation,
    committedFrames: plan.committedFrames,
    chunkCount: plan.chunkCount,
    framesPerChunk: plan.framesPerChunk,
    checkpointFrame: plan.checkpoint?.frame
      ?? current.adopted?.checkpointFrame
      ?? null,
    v21Manifest: plan.v21Manifest,
    ...(plan.activity ? { activitySha256: await sha256HexBytes(plan.activity) } : {}),
  });
  await store.writeManifestSlot(nextSlot, JSON.stringify(sealed));
  return sealed;
}

/* ---------------- adopted generation's activity (4D unit 2) ---------------- */

/**
 * Read the adopted generation's activity spec. Returns null
 * when the adopted manifest declares no activity. A
 * declared generation whose activity file is missing,
 * fails the activity chunk reader's validation, or does
 * not match the sha256 sealed into the generation manifest
 * throws with the reason — the caller must refuse the bake
 * rather than play it without its declared activity (the
 * declaration is part of the bake's meaning). Generations
 * sealed before unit 2 carry no activitySha256; for those,
 * the chunk reader's own validation (counts against the
 * declaration, both CRCs, interval normal form) is the
 * check, exactly as on the file path.
 */
export async function readBakeV21OpfsActivity(
  store: BakeV21OpfsStore,
  adopted: BakeV21GenerationManifest,
): Promise<BakeV21ActivitySpec | null> {
  if (!adopted.v21Manifest.activity) return null;
  const bytes = await store.readActivity();
  if (!bytes) {
    throw new Error(`活性チャンク（${BAKE_V21_ACTIVITY_FILE_NAME}）が OPFS にありません。マニフェストが activity を宣言しているため、このベイクは再生できません。`);
  }
  if (adopted.activitySha256) {
    const digest = await sha256HexBytes(bytes);
    if (digest !== adopted.activitySha256) {
      throw new Error('活性チャンクの sha256 が世代マニフェストの封印と一致しません（コミット途中で止まった書き込みの可能性があります）。このベイクは再生できません。');
    }
  }
  const read = readBakeV21ActivityChunk(bytes, adopted.v21Manifest);
  if (!read.ok) throw new Error(read.error);
  return read.activity;
}

/* ---------------- quota guard ---------------- */

export interface BakeV21QuotaVerdict {
  remainingBytes: number;
  thresholdBytes: number;
  /** true = stop in PAUSED_QUOTA_LOW before writing. */
  pausedQuotaLow: boolean;
}

export function checkBakeV21Quota(
  estimate: { usage: number; quota: number }, estimatedChunkSize: number,
): BakeV21QuotaVerdict {
  const remainingBytes = Math.max(0, estimate.quota - estimate.usage);
  const thresholdBytes = Math.max(512 * 1024 * 1024, 2 * estimatedChunkSize);
  return {
    remainingBytes,
    thresholdBytes,
    pausedQuotaLow: remainingBytes < thresholdBytes,
  };
}

export async function currentBakeV21Quota(estimatedChunkSize: number): Promise<BakeV21QuotaVerdict | null> {
  const nav = (globalThis as { navigator?: { storage?: { estimate(): Promise<{ usage?: number; quota?: number }> } } }).navigator;
  if (!nav?.storage?.estimate) return null;
  const est = await nav.storage.estimate();
  if (est.usage === undefined || est.quota === undefined) return null;
  return checkBakeV21Quota({ usage: est.usage, quota: est.quota }, estimatedChunkSize);
}
