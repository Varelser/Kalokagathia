import { dmHash11 } from './gpgpuRandom';
// ── Glitch field (Phase AM) ────────────────────────────────────
// The CPU twin of components/glitchPass.ts: horizontal bands
// of the frame displaced sideways by a deterministic hash of
// (band, time quantum) — the block-displacement / scanline
// slice grammar of the 2D audit §3 glitch row. The pass
// quantises its own frame counter, so the pattern is
// reproducible under the deterministic renderer. The
// frame-to-frame transfer (the data-mosh core) is the
// second extension section at the bottom of this file.
// Amount 0 returns every shift as exactly 0 (and the stage is
// absent while disabled), keeping the default render identical.

export function clampGlitchAmount(v: number): number {
  if (!Number.isFinite(v)) return 0.08;
  return Math.max(0, Math.min(0.25, v));
}

export function clampGlitchBands(v: number): number {
  if (!Number.isFinite(v)) return 24;
  return Math.max(2, Math.min(128, Math.round(v)));
}

export function clampGlitchRate(v: number): number {
  if (!Number.isFinite(v)) return 8;
  return Math.max(0.5, Math.min(30, v));
}

/** Two stable uniforms for (band, quantum) — the GLSL twin
 *  uses the same constants. */
export function glitchBandHash(band: number, quantum: number): [number, number] {
  const a = dmHash11(band * 12.9898 + quantum * 78.233);
  const b = dmHash11(band * 39.425 + quantum * 11.135 + 7.77);
  return [a, b];
}

/**
 * Horizontal shift (in UV units) of one band at one time
 * quantum. Only bands whose gate hash clears 0.55 shift at
 * all; the rest hold still, which is what makes the effect
 * read as sliced blocks rather than a global wobble.
 */
export function glitchBandShift(band: number, quantum: number, amount: number): number {
  const a = clampGlitchAmount(amount);
  if (a <= 0) return 0;
  const [h, gate] = glitchBandHash(band, quantum);
  if (gate <= 0.55) return 0;
  return (h * 2 - 1) * a;
}

/** Fine scanline jitter: every row shifts a little, always. */
export function glitchRowShift(row: number, quantum: number, amount: number): number {
  const a = clampGlitchAmount(amount);
  if (a <= 0) return 0;
  return (dmHash11(row * 3.717 + quantum * 51.31) * 2 - 1) * a * 0.12;
}

// ── Extension (rendering family): 2D blocks + channels ──
// The block grammar lifts the band grammar into two
// dimensions: the frame is cut into a (bands x bands)
// grid and each block whose gate hash clears 0.6 takes
// its own 2D shift, scaled by the blocks strength. The
// channel grammar offsets R and B against G and can drop
// one channel per band, both by the same deterministic
// (band, quantum) hashes — reproducible frame for frame,
// and exactly inert at the default 0.

export function clampGlitchBlocks(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function clampGlitchChannelShift(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(0.1, v));
}

export function clampGlitchChannelDrop(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/** The 2D shift (UV units) of one block. Blocks whose gate
 *  hash does not clear 0.6 hold still. */
export function glitchBlockShift(
  blockX: number, blockY: number, quantum: number, blocks: number,
): [number, number] {
  const s = clampGlitchBlocks(blocks);
  if (s <= 0) return [0, 0];
  const gate = dmHash11(blockX * 17.17 + blockY * 29.29 + quantum * 3.71);
  if (gate <= 0.6) return [0, 0];
  const hx = dmHash11(blockX * 41.13 + blockY * 13.73 + quantum * 91.17);
  const hy = dmHash11(blockX * 7.93 + blockY * 53.31 + quantum * 47.53 + 3.19);
  return [(hx * 2 - 1) * s * 0.15, (hy * 2 - 1) * s * 0.15];
}

/** Per-channel UV offsets: R leads, G holds, B trails. */
export function glitchChannelOffsets(channelShift: number): [number, number, number] {
  const s = clampGlitchChannelShift(channelShift);
  return [s, 0, -s];
}

/** The channel dropped for one band at one quantum:
 *  -1 = none, 0 = R, 1 = G, 2 = B. The drop strength is
 *  the fraction of bands affected (gate < drop * 0.5). */
export function glitchDroppedChannel(band: number, quantum: number, drop: number): number {
  const d = clampGlitchChannelDrop(drop);
  if (d <= 0) return -1;
  const gate = dmHash11(band * 23.77 + quantum * 67.31 + 5.13);
  if (gate >= d * 0.5) return -1;
  return Math.floor(dmHash11(band * 59.19 + quantum * 19.87 + 9.41) * 3) % 3;
}

// ── Extension (data-mosh core): frame-to-frame transfer ──
// The transfer grammar is the audit row's core: the pass
// holds its own previous output and, in blocks whose gate
// hash clears 0.6, mixes that previous frame back into the
// current one — sampled at a UV dragged along the block's
// own displacement field, so the old content smears along
// the motion the block grammar already describes, and
// damped by the decay so the contamination fades instead
// of freezing. Exactly inert at the default strength 0:
// the pass keeps its legacy direct path and never touches
// the held frame. The transfer is a function of the frame
// sequence, not of one frame; given the same sequence it
// reproduces exactly (the same shape the feedback stage
// already takes in the product).

export function clampGlitchMosh(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function clampGlitchMoshDrag(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, v));
}

export function clampGlitchMoshDecay(v: number): number {
  if (!Number.isFinite(v)) return 0.9;
  return Math.max(0, Math.min(1, v));
}

/** The transfer gate for one block at one quantum: only
 *  blocks whose hash clears 0.6 take the previous frame
 *  at all — the rest stay purely current, which is what
 *  makes the contamination read as torn blocks of old
 *  frame rather than a uniform ghost. */
export function glitchMoshGate(blockX: number, blockY: number, quantum: number): boolean {
  return dmHash11(blockX * 23.31 + blockY * 51.77 + quantum * 29.13 + 8.53) > 0.6;
}

/** The drag offset (UV units) applied when sampling the
 *  previous frame for one block: the block's raw
 *  displacement field (the same hx / hy hashes as the
 *  block grammar, without its gate) scaled by the drag.
 *  Bounded by drag x 0.15, and exactly 0 at drag 0 (the
 *  previous frame is then sampled in place — a pure
 *  persistence ghost with no smear). */
export function glitchMoshDragOffset(
  blockX: number, blockY: number, quantum: number, drag: number,
): [number, number] {
  const d = clampGlitchMoshDrag(drag);
  if (d <= 0) return [0, 0];
  const hx = dmHash11(blockX * 41.13 + blockY * 13.73 + quantum * 91.17);
  const hy = dmHash11(blockX * 7.93 + blockY * 53.31 + quantum * 47.53 + 3.19);
  return [(hx * 2 - 1) * d * 0.15, (hy * 2 - 1) * d * 0.15];
}
