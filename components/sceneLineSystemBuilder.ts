import type { ParticleConfig } from '../types';
import { ParticleData } from './particleData';
import { estimateLayerPositionApprox } from './sceneMotionEstimator';
import type { LineData, LineProfile } from './sceneLineSystemShared';
import { getLineBudget, getLineNeighborLimit, getLineSampleLimit, getResolvedLineProfile } from './sceneLineSystemProfile';
import { dmHash11 } from '../lib/gpgpuRandom';

function getPairHash(a: number, b: number, seed: number) {
  return dmHash11(a * 12.9898 + b * 78.233 + seed * 37.719);
}

// HOTSPOT-12: reusable rebuild scratch. While the caller keeps passing
// the same scratch, buildLineData reuses (a) the spatial-hash Map and
// its bucket arrays, (b) the seen-pair Set, and (c) the 22 output
// Float32Arrays, which are held at a grown-on-demand capacity (in
// lines). Only the first lineCount lines of each array are rewritten
// and read: LineData.count tells the renderer the valid region, and
// the sole consumer (sceneLineSystemRender) always passes that count
// to three.js explicitly, so the tail beyond lineCount is never drawn
// or uploaded as geometry. The computed pairs and the filled values in
// the valid region are identical to the allocating path, because the
// numeric cell key below is a bijection over its range (cells outside
// the range fall back to the legacy string key, which the same Map
// holds under a different key type) and the numeric pair key
// source * count + target is unique for indices < count.
const CELL_KEY_OFFSET = 32768;
const CELL_KEY_STRIDE = 65536;
function packCellKey(cellX: number, cellY: number, cellZ: number): number | null {
  if (cellX < -CELL_KEY_OFFSET || cellX >= CELL_KEY_OFFSET || cellY < -CELL_KEY_OFFSET || cellY >= CELL_KEY_OFFSET || cellZ < -CELL_KEY_OFFSET || cellZ >= CELL_KEY_OFFSET) return null;
  return (cellX + CELL_KEY_OFFSET) + (cellY + CELL_KEY_OFFSET) * CELL_KEY_STRIDE + (cellZ + CELL_KEY_OFFSET) * CELL_KEY_STRIDE * CELL_KEY_STRIDE;
}

export type LineDataScratch = {
  cells: Map<number | string, number[]>;
  usedCellKeys: Array<number | string>;
  seen: Set<number>;
  classic: Omit<LineData['classic'], 'count'> | null;
  brush: Omit<LineData['brush'], 'count'> | null;
  capacity: number;
};

export function createLineDataScratch(): LineDataScratch {
  return { cells: new Map(), usedCellKeys: [], seen: new Set(), classic: null, brush: null, capacity: 0 };
}

function allocateLineArrays(capacityLines: number) {
  const lineCount = capacityLines;
  const brushVertexCount = lineCount * 6;
  return {
    classic: {
      aPosA: new Float32Array(lineCount * 2 * 3),
      aOffA: new Float32Array(lineCount * 2 * 3),
      aData1A: new Float32Array(lineCount * 2 * 4),
      aData2A: new Float32Array(lineCount * 2 * 4),
      aData3A: new Float32Array(lineCount * 2 * 4),
      aPosB: new Float32Array(lineCount * 2 * 3),
      aOffB: new Float32Array(lineCount * 2 * 3),
      aData1B: new Float32Array(lineCount * 2 * 4),
      aData2B: new Float32Array(lineCount * 2 * 4),
      aData3B: new Float32Array(lineCount * 2 * 4),
      aMix: new Float32Array(lineCount * 2),
    },
    brush: {
      aPosA: new Float32Array(brushVertexCount * 3),
      aOffA: new Float32Array(brushVertexCount * 3),
      aData1A: new Float32Array(brushVertexCount * 4),
      aData2A: new Float32Array(brushVertexCount * 4),
      aData3A: new Float32Array(brushVertexCount * 4),
      aPosB: new Float32Array(brushVertexCount * 3),
      aOffB: new Float32Array(brushVertexCount * 3),
      aData1B: new Float32Array(brushVertexCount * 4),
      aData2B: new Float32Array(brushVertexCount * 4),
      aData3B: new Float32Array(brushVertexCount * 4),
      aLineCoord: new Float32Array(brushVertexCount * 2),
    },
  };
}

function getCandidateScore(profile: LineProfile, point: { x: number; y: number; z: number }, candidate: { x: number; y: number; z: number }, distSq: number, searchDistance: number, globalRadius: number) {
  const dist = Math.sqrt(distSq);
  const planeDelta = Math.abs(point.y - candidate.y) / Math.max(searchDistance, 1e-3);
  const radialA = Math.hypot(point.x, point.z);
  const radialB = Math.hypot(candidate.x, candidate.z);
  const radialDelta = Math.abs(radialA - radialB) / Math.max(globalRadius, 1e-3);
  const midX = (point.x + candidate.x) * 0.5;
  const midY = (point.y + candidate.y) * 0.5;
  const midZ = (point.z + candidate.z) * 0.5;
  const gate = Math.abs(Math.sin(midX * (0.035 + profile.gateFreq * 0.05) + midY * (0.028 + profile.gateFreq * 0.03) + midZ * (0.041 + profile.gateFreq * 0.04)));
  return { gate, score: dist * (1 + planeDelta * profile.planarBias + radialDelta * profile.radialBias) + (1 - gate) * searchDistance * (0.12 + profile.gateFreq * 0.36) };
}

export function buildLineData(config: ParticleConfig, layerIndex: 2 | 3, particleData: ParticleData, globalRadius: number, connectionDistance: number, sampleTime: number, scratch?: LineDataScratch): LineData | null {
  if (!particleData || particleData.count === 0) return null;
  const lineProfile = getResolvedLineProfile(config, layerIndex);
  const getEstimatedLinePosition = (index: number) => estimateLayerPositionApprox({ config, layerIndex, particleData, index, globalRadius, time: sampleTime });
  const maxLines = Math.max(40, Math.floor(getLineBudget(config.renderQuality, particleData.count) * lineProfile.budgetMul));
  const searchDistance = Math.max(1, connectionDistance * lineProfile.searchMul);
  const cellSize = Math.max(searchDistance, 1);
  const cells: Map<number | string, number[]> = scratch ? scratch.cells : new Map();
  const usedCellKeys: Array<number | string> = scratch ? scratch.usedCellKeys : [];
  if (scratch) {
    for (const key of usedCellKeys) {
      const bucket = cells.get(key);
      if (bucket) bucket.length = 0;
    }
    usedCellKeys.length = 0;
  }
  const cellKeyOf = (cellX: number, cellY: number, cellZ: number): number | string => packCellKey(cellX, cellY, cellZ) ?? `${cellX}:${cellY}:${cellZ}`;
  const sampleLimit = Math.max(180, Math.floor(getLineSampleLimit(config.renderQuality) * lineProfile.sampleMul));
  const sampleStep = Math.max(1, Math.ceil(particleData.count / sampleLimit));
  const maxNeighborsPerParticle = Math.max(1, getLineNeighborLimit(config.renderQuality) + lineProfile.neighborBonus);
  const sampledPoints: Array<{ particleIndex: number; point: ReturnType<typeof getEstimatedLinePosition> }> = [];
  for (let particleIndex = 0; particleIndex < particleData.count; particleIndex += sampleStep) {
    const point = getEstimatedLinePosition(particleIndex);
    sampledPoints.push({ particleIndex, point });
  }
  for (let sampledIndex = 0; sampledIndex < sampledPoints.length; sampledIndex += 1) {
    const point = sampledPoints[sampledIndex]!.point;
    const key = cellKeyOf(Math.floor(point.x / cellSize), Math.floor(point.y / cellSize), Math.floor(point.z / cellSize));
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
    }
    if (bucket.length === 0) usedCellKeys.push(key);
    bucket.push(sampledIndex);
  }
  if (sampledPoints.length < 2) return null;
  const points = sampledPoints.map(({ point }) => point);
  const pairs: Array<[number, number]> = [];
  const seen: Set<number> = scratch ? scratch.seen : new Set();
  if (scratch) seen.clear();
  for (let index = 0; index < sampledPoints.length && pairs.length < maxLines; index += 1) {
    const point = points[index];
    if (!point) continue;
    const sourceParticleIndex = sampledPoints[index]?.particleIndex;
    if (sourceParticleIndex === undefined) continue;
    const baseCellX = Math.floor(point.x / cellSize);
    const baseCellY = Math.floor(point.y / cellSize);
    const baseCellZ = Math.floor(point.z / cellSize);
    const candidates: Array<{ index: number; distSq: number; score: number }> = [];
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
      const bucket = cells.get(cellKeyOf(baseCellX + dx, baseCellY + dy, baseCellZ + dz));
      if (!bucket) continue;
      for (const candidateIndex of bucket) {
        if (candidateIndex <= index) continue;
        const candidate = points[candidateIndex];
        if (!candidate) continue;
        const distSq = (point.x - candidate.x) ** 2 + (point.y - candidate.y) ** 2 + (point.z - candidate.z) ** 2;
        if (distSq > searchDistance * searchDistance) continue;
        const targetParticleIndex = sampledPoints[candidateIndex]?.particleIndex;
        if (targetParticleIndex === undefined) continue;
        const hash = getPairHash(sourceParticleIndex, targetParticleIndex, lineProfile.gateFreq + lineProfile.dropout);
        if (hash < lineProfile.dropout) continue;
        const scored = getCandidateScore(lineProfile, point, candidate, distSq, searchDistance, globalRadius);
        if (scored.gate < lineProfile.gateThreshold) continue;
        candidates.push({ index: candidateIndex, distSq, score: scored.score });
      }
    }
    candidates.sort((left, right) => left.score - right.score).slice(0, maxNeighborsPerParticle).forEach((candidate) => {
      if (pairs.length >= maxLines) return;
      const targetParticleIndex = sampledPoints[candidate.index]?.particleIndex;
      if (targetParticleIndex === undefined) return;
      const pairKey = sourceParticleIndex * particleData.count + targetParticleIndex;
      if (seen.has(pairKey)) return;
      seen.add(pairKey);
      pairs.push([sourceParticleIndex, targetParticleIndex]);
    });
  }
  const lineCount = pairs.length;
  if (lineCount === 0) return null;
  let classicArrays: Omit<LineData['classic'], 'count'>;
  let brushArrays: Omit<LineData['brush'], 'count'>;
  if (scratch) {
    if (!scratch.classic || !scratch.brush || scratch.capacity < lineCount) {
      // Grow-only capacity: first build sizes exactly, later growth
      // adds 25% headroom so ordinary lineCount fluctuation around a
      // scene's natural level stops reallocating after warm-up.
      const capacity = scratch.classic ? Math.max(lineCount, Math.ceil(scratch.capacity * 1.25)) : lineCount;
      const allocated = allocateLineArrays(capacity);
      scratch.classic = allocated.classic;
      scratch.brush = allocated.brush;
      scratch.capacity = capacity;
    }
    classicArrays = scratch.classic;
    brushArrays = scratch.brush;
  } else {
    const allocated = allocateLineArrays(lineCount);
    classicArrays = allocated.classic;
    brushArrays = allocated.brush;
  }
  const { aPosA, aOffA, aData1A, aData2A, aData3A, aPosB, aOffB, aData1B, aData2B, aData3B, aMix } = classicArrays;
  const brushVertexCount = lineCount * 6;
  const { aPosA: bPosA, aOffA: bOffA, aData1A: bData1A, aData2A: bData2A, aData3A: bData3A, aPosB: bPosB, aOffB: bOffB, aData1B: bData1B, aData2B: bData2B, aData3B: bData3B, aLineCoord: bLineCoord } = brushArrays;
  const brushTemplate: Array<[number, number]> = [[0, -1], [0, 1], [1, 1], [0, -1], [1, 1], [1, -1]];
  for (let index = 0; index < lineCount; index += 1) {
    const pair = pairs[index];
    if (!pair) continue;
    const [idxA, idxB] = pair;
    aMix[index * 2 + 0] = 0.0;
    aMix[index * 2 + 1] = 1.0;
    for (let v = 0; v < 2; v += 1) {
      const vi = index * 2 + v;
      aPosA.set(particleData.pos.subarray(idxA * 3, idxA * 3 + 3), vi * 3);
      aOffA.set(particleData.off.subarray(idxA * 3, idxA * 3 + 3), vi * 3);
      aData1A.set(particleData.d1.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      aData2A.set(particleData.d2.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      aData3A.set(particleData.d3.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      aPosB.set(particleData.pos.subarray(idxB * 3, idxB * 3 + 3), vi * 3);
      aOffB.set(particleData.off.subarray(idxB * 3, idxB * 3 + 3), vi * 3);
      aData1B.set(particleData.d1.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
      aData2B.set(particleData.d2.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
      aData3B.set(particleData.d3.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
    }
    for (let v = 0; v < 6; v += 1) {
      const vi = index * 6 + v;
      bPosA.set(particleData.pos.subarray(idxA * 3, idxA * 3 + 3), vi * 3);
      bOffA.set(particleData.off.subarray(idxA * 3, idxA * 3 + 3), vi * 3);
      bData1A.set(particleData.d1.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      bData2A.set(particleData.d2.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      bData3A.set(particleData.d3.subarray(idxA * 4, idxA * 4 + 4), vi * 4);
      bPosB.set(particleData.pos.subarray(idxB * 3, idxB * 3 + 3), vi * 3);
      bOffB.set(particleData.off.subarray(idxB * 3, idxB * 3 + 3), vi * 3);
      bData1B.set(particleData.d1.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
      bData2B.set(particleData.d2.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
      bData3B.set(particleData.d3.subarray(idxB * 4, idxB * 4 + 4), vi * 4);
      const tpl = brushTemplate[v]!;
      bLineCoord[vi * 2 + 0] = tpl[0];
      bLineCoord[vi * 2 + 1] = tpl[1];
    }
  }
  return {
    classic: { ...classicArrays, count: lineCount },
    brush: { ...brushArrays, count: brushVertexCount },
  };
}
