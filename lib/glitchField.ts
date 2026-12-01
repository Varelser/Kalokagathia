import { dmHash11 } from './gpgpuRandom';
// ── Glitch field (Phase AM) ────────────────────────────────────
// The CPU twin of components/glitchPass.ts: horizontal bands
// of the frame displaced sideways by a deterministic hash of
// (band, time quantum) — the block-displacement / scanline
// slice grammar of the 2D audit §3 glitch row (the data-mosh
// part, frame-to-frame motion transfer, is out of scope per
// the plan). The pass quantises its own frame counter, so the
// pattern is reproducible under the deterministic renderer.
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
