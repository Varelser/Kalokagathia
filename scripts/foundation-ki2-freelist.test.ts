import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GpuFreeList, parkedTierOrder, mulberry32, type SlotHandle } from '../lib/freeList.ts';

// Deterministic gate values: a fixed permutation-like spread so
// gate order differs from index order.
function gateValues(n: number): Float64Array {
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = ((i * 2654435761) >>> 0) / 4294967296;
  return g;
}

test('spawn order = parked tier of planSpawnAllocation (gate asc, index tiebreak)', () => {
  const n = 128;
  const gates = gateValues(n);
  const fl = new GpuFreeList(n, { gateValues: gates });
  const handles = fl.spawnBatch(n);
  assert.equal(handles.length, n);
  assert.deepEqual(handles.map((h) => h.index), parkedTierOrder(gates));
  assert.ok(handles.every((h) => h.generation === 0));
  assert.equal(fl.aliveCount, n);
  assert.equal(fl.freeCount, 0);
  assert.equal(fl.spawn(), null); // full: no implicit steal
});

test('spawnBatch clamps demand to free supply', () => {
  const fl = new GpuFreeList(10);
  assert.equal(fl.spawnBatch(4).length, 4);
  assert.equal(fl.spawnBatch(100).length, 6);
  assert.equal(fl.spawnBatch(0).length, 0);
  assert.equal(fl.spawnBatch(-3).length, 0);
});

test('despawn returns the slot to the free pool in gate order', () => {
  const fl = new GpuFreeList(8); // gate = index
  const hs = fl.spawnBatch(8);
  // Free slots 5 and 2 (in that order); next spawns must come
  // back in gate order 2, then 5 — not LIFO/FIFO of freeing.
  assert.ok(fl.despawn(hs[5]));
  assert.ok(fl.despawn(hs[2]));
  assert.equal(fl.spawn()?.index, 2);
  assert.equal(fl.spawn()?.index, 5);
  assert.equal(fl.spawn(), null);
});

test('generational handles: stale handle rejected, never frees the new occupant', () => {
  const fl = new GpuFreeList(4);
  const h1 = fl.spawn()!;
  assert.ok(fl.isValid(h1));
  assert.ok(fl.despawn(h1));
  assert.ok(!fl.isValid(h1));
  // Double despawn of the same handle: rejected.
  assert.equal(fl.despawn(h1), false);
  // Reallocate the same slot (it is first in gate order); the
  // old handle must stay invalid and its despawn must not touch
  // the new occupant.
  const h2 = fl.spawn()!;
  const others = fl.spawnBatch(3);
  assert.equal(h2.index, h1.index);
  assert.equal(h2.generation, h1.generation + 1);
  assert.ok(fl.isValid(h2));
  assert.equal(fl.despawn(h1), false);
  assert.ok(fl.isValid(h2));
  assert.equal(fl.aliveCount, 4);
  for (const h of others) assert.ok(fl.isValid(h));
  assert.ok(fl.totalStaleRejections >= 2);
});

test('invalid handles are rejected without side effects', () => {
  const fl = new GpuFreeList(4);
  const h = fl.spawn()!;
  const before = fl.aliveCount;
  assert.equal(fl.despawn(null), false);
  assert.equal(fl.despawn(undefined), false);
  assert.equal(fl.despawn({ index: -1, generation: 0 }), false);
  assert.equal(fl.despawn({ index: 99, generation: 0 }), false);
  assert.equal(fl.despawn({ index: 1.5, generation: 0 }), false);
  assert.equal(fl.despawn({ index: h.index, generation: h.generation + 7 }), false);
  assert.equal(fl.aliveCount, before);
  assert.ok(fl.isValid(h));
});

test('mass mixed spawn/despawn: no double allocation, counts track a shadow set', () => {
  const capacity = 4096;
  const fl = new GpuFreeList(capacity, { gateValues: gateValues(capacity) });
  const rand = mulberry32(1234567);
  const shadow = new Set<number>();
  const liveHandles: SlotHandle[] = [];
  const OPS = 200_000;
  for (let op = 0; op < OPS; op++) {
    const r = rand();
    if (r < 0.55 || liveHandles.length === 0) {
      const h = fl.spawn();
      if (h) {
        assert.ok(!shadow.has(h.index), `double allocation of slot ${h.index} at op ${op}`);
        assert.ok(fl.isValid(h));
        shadow.add(h.index);
        liveHandles.push(h);
      } else {
        assert.equal(shadow.size, capacity);
      }
    } else {
      const k = Math.floor(rand() * liveHandles.length);
      const h = liveHandles[k];
      liveHandles[k] = liveHandles[liveHandles.length - 1];
      liveHandles.pop();
      assert.ok(fl.despawn(h), `valid handle rejected at op ${op}`);
      shadow.delete(h.index);
    }
    if (op % 50_000 === 49_999) {
      assert.equal(fl.aliveCount, shadow.size);
      assert.equal(fl.freeCount, capacity - shadow.size);
    }
  }
  assert.equal(fl.aliveCount, shadow.size);
  fl.compact();
  assert.deepEqual(fl.aliveSetSorted(), [...shadow].sort((a, b) => a - b));
  const list = fl.collectAliveIndices();
  for (let k = 0; k < fl.aliveCount; k++) assert.ok(shadow.has(list[k]));
});

test('compaction preserves the alive set, yields scan order, is idempotent', () => {
  const fl = new GpuFreeList(64, { gateValues: gateValues(64) });
  const hs = fl.spawnBatch(48);
  // Despawn a scattered third.
  for (let k = 0; k < hs.length; k += 3) assert.ok(fl.despawn(hs[k]));
  const before = fl.aliveSetSorted();
  const count = fl.compact();
  assert.equal(count, before.length);
  const list = [...fl.collectAliveIndices().subarray(0, fl.aliveCount)];
  assert.deepEqual(list, before); // ascending index = scan order
  fl.compact();
  assert.deepEqual([...fl.collectAliveIndices().subarray(0, fl.aliveCount)], before);
  // Every surviving handle still validates after compaction.
  for (let k = 0; k < hs.length; k++) {
    if (k % 3 !== 0) assert.ok(fl.isValid(hs[k]));
  }
});

test('deterministic: identical op sequences give identical handles and lists', () => {
  const run = () => {
    const fl = new GpuFreeList(256, { gateValues: gateValues(256) });
    const rand = mulberry32(42);
    const live: SlotHandle[] = [];
    const log: string[] = [];
    for (let op = 0; op < 5000; op++) {
      if (rand() < 0.5 || live.length === 0) {
        const h = fl.spawn();
        if (h) { live.push(h); log.push(`s${h.index}:${h.generation}`); }
      } else {
        const k = Math.floor(rand() * live.length);
        const h = live.splice(k, 1)[0];
        log.push(`d${h.index}:${fl.despawn(h)}`);
      }
    }
    fl.compact();
    return { log, alive: [...fl.collectAliveIndices().subarray(0, fl.aliveCount)], snap: fl.snapshot() };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a.log, b.log);
  assert.deepEqual(a.alive, b.alive);
  assert.deepEqual([...a.snap.generations], [...b.snap.generations]);
  assert.deepEqual([...a.snap.alive], [...b.snap.alive]);
});

test('indirect dispatch args derive from alive count', () => {
  const fl = new GpuFreeList(1024); // workgroupSize default 64
  assert.deepEqual(fl.indirectDispatchArgs(), [0, 1, 1]);
  const hs = fl.spawnBatch(1);
  assert.deepEqual(fl.indirectDispatchArgs(), [1, 1, 1]);
  fl.spawnBatch(63);
  assert.deepEqual(fl.indirectDispatchArgs(), [1, 1, 1]); // exactly 64 alive
  fl.spawnBatch(1);
  assert.deepEqual(fl.indirectDispatchArgs(), [2, 1, 1]); // 65 alive
  assert.deepEqual([...fl.indirectDispatchBuffer()], [2, 1, 1]);
  assert.deepEqual(fl.indirectDispatchArgs(256), [1, 1, 1]);
  assert.ok(fl.despawn(hs[0]));
  assert.deepEqual(fl.indirectDispatchArgs(), [1, 1, 1]); // back to 64
  assert.throws(() => fl.indirectDispatchArgs(0), /workgroupSize/);
});

test('spawnOrStealOldest steals the earliest-born alive slot and retires its handle', () => {
  const fl = new GpuFreeList(4); // gate = index: spawn order 0,1,2,3
  const hs = fl.spawnBatch(4);
  const stolen = fl.spawnOrStealOldest()!;
  assert.equal(stolen.index, hs[0].index); // oldest = first born
  assert.equal(stolen.generation, hs[0].generation + 1);
  assert.ok(!fl.isValid(hs[0]));
  assert.equal(fl.despawn(hs[0]), false);
  assert.equal(fl.aliveCount, 4);
  assert.equal(fl.totalSteals, 1);
  // Next steal takes the second-born.
  const stolen2 = fl.spawnOrStealOldest()!;
  assert.equal(stolen2.index, hs[1].index);
  // Zero-capacity pool: nothing to steal.
  assert.equal(new GpuFreeList(0).spawnOrStealOldest(), null);
});

test('syncAliveSet mirrors a Ki-10 awake list (spawn the awake, free the rest)', () => {
  const fl = new GpuFreeList(16);
  // Ki-10 form: compact Int32Array buffer + valid length.
  const awake = new Int32Array([3, 5, 7, 9, 0, 0]);
  const r1 = fl.syncAliveSet(awake, 4);
  assert.equal(r1.spawned.length, 4);
  assert.deepEqual(fl.aliveSetSorted(), [3, 5, 7, 9]);
  assert.deepEqual(fl.indirectDispatchArgs(), [1, 1, 1]);
  const gen5 = fl.handleForIndex(5)!.generation;
  // Particles 5,7 fall asleep; 11 wakes. Sync to the new list.
  const awake2 = new Int32Array([3, 9, 11]);
  const r2 = fl.syncAliveSet(awake2, 3);
  assert.deepEqual(r2.despawned, [5, 7]);
  assert.deepEqual(r2.spawned.map((h) => h.index), [11]);
  assert.deepEqual(fl.aliveSetSorted(), [3, 9, 11]);
  // Slot 5's pre-sleep handle is retired by the sync's freeing.
  assert.equal(fl.despawn({ index: 5, generation: gen5 }), false);
  // Syncing to the same set is a no-op.
  const r3 = fl.syncAliveSet(awake2, 3);
  assert.equal(r3.spawned.length, 0);
  assert.equal(r3.despawned.length, 0);
});
