// FIX-R2-DEM-FRESH (REVIEW2 DEM-3 + DEM-2) — diagnostic
// snapshot freshness after a placement write, and the
// on-demand kick in the two snapshot consumers.
//
// DEM-3: writeWebGPUParticlePlacement writes pos/vel into
// the current ping input buffers, but (before the fix)
// nothing invalidated the diagnostic artifacts derived
// from the pre-write buffers. While paused (the frame
// counter does not advance) the on-demand freshness
// short-circuit (diagSnapshot.frame >= diagFrameCounter)
// kept serving the pre-write snapshot as "current"
// forever. The fix invalidates diagSnapshot /
// diagStagedFrame / diagPosFrame / diagVelFrame /
// diagMirrorPos / diagMirrorVel to their creation-time
// "no valid record" values right after the writes, so the
// next capture re-reads the post-write ping buffers.
//
// DEM-2: captureState and captureGrainsMetrics only
// polled the refresh routes; in heavy scenes where
// refresh starves they kept reporting not-ready. Both
// now carry the same on-demand freshness kick
// readDiagFramePair already had (stale + ping side
// known), fire-and-forget, return values unchanged.
//
// Functional checks drive the real
// writeWebGPUParticlePlacement and the real
// captureWebGPUDiagSnapshotOnDemand against a fake GPU
// device whose buffers are CPU-side stores and whose
// writeBuffer / copies / maps honour the real device
// contracts, at a fixed frame counter (the paused case).
// On the unmodified tree 14 checks FAIL (DEM-3
// invalidation 4 + post-write freshness 6 + DEM-2 wiring
// 4); the mechanism checks (pre-write short-circuit, the
// write's own integrity) pass there too.
// Run: node scripts/fix-r2-dem-fresh.test.mjs   (from the project root)
import { build } from 'esbuild';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix-r2-dem-fresh-bundle-${process.pid}.mjs`);
const ENTRY = join(ROOT, 'scripts', `.fix-r2-dem-fresh-entry-${process.pid}.ts`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};

// Node has no WebGPU globals; the lib reads them at call
// time. Installed via Reflect.set on purpose: a plain
// assignment in an included JS file augments the global's
// declared type for the whole program and breaks tsc in
// unrelated files.
Reflect.set(globalThis, 'GPUBufferUsage', { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 });
Reflect.set(globalThis, 'GPUMapMode', { READ: 1, WRITE: 2 });

writeFileSync(ENTRY, `export { writeWebGPUParticlePlacement, captureWebGPUDiagSnapshotOnDemand } from '${join(ROOT, 'lib/webgpuCompute.ts')}';\n`);
await build({
  entryPoints: [ENTRY], bundle: true, platform: 'node', format: 'esm',
  outfile: BUNDLE, logLevel: 'silent',
});
const { writeWebGPUParticlePlacement, captureWebGPUDiagSnapshotOnDemand } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);
unlinkSync(ENTRY);

// ── Fake device ────────────────────────────────────────────
const N = 4; // texSize 2
const pat = (base) => Float32Array.from({ length: N * 4 }, (_, i) => base + i);
const eq = (a, b) => a !== null && a !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);

function makeWorld() {
  const stats = { buffersCreated: 0 };
  const makeBuf = (data) => ({
    _data: data,
    mapState: 'unmapped',
    async mapAsync() { this.mapState = 'mapped'; },
    getMappedRange() { return this._data.buffer; },
    unmap() { this.mapState = 'unmapped'; },
    destroy() {},
  });
  const device = {
    createBuffer: ({ size }) => {
      stats.buffersCreated += 1;
      return makeBuf(new Float32Array(size / 4));
    },
    createCommandEncoder: () => {
      const copies = [];
      return {
        copyBufferToBuffer: (src, so, dst, dofs, size) => copies.push([src, so, dst, dofs, size]),
        finish: () => ({ copies }),
      };
    },
    queue: {
      submit: (cmds) => {
        for (const cmd of cmds) {
          for (const [src, so, dst, dofs, size] of cmd.copies) {
            dst._data.set(src._data.subarray(so / 4, so / 4 + size / 4), dofs / 4);
          }
        }
      },
      writeBuffer: (buf, byteOffset, data, dataOffset, size) => {
        buf._data.set(new Float32Array(data, dataOffset, size / 4), byteOffset / 4);
      },
    },
  };
  const state = {
    texSize: 2,
    device,
    posABuf: makeBuf(pat(1000)), posBBuf: makeBuf(pat(3000)),
    velABuf: makeBuf(pat(2000)), velBBuf: makeBuf(pat(4000)),
    dem: null,
    diagFrameCounter: 5, // fixed: the paused case
    diagSnapshot: null, diagStagedFrame: -1, diagPosFrame: -1, diagVelFrame: -1,
    diagMirrorPos: null, diagMirrorVel: null, diagOnDemandPending: false,
  };
  return { state, stats };
}

const { state, stats } = makeWorld();

// ── Mechanism: capture + freshness short-circuit ──────────
const s1 = await captureWebGPUDiagSnapshotOnDemand(state, true);
check('capture stores a snapshot labelled with diagFrameCounter', s1 !== null && s1.frame === 5, `${s1 && s1.frame}`);
check('snapshot positions come from the ping-A buffer', s1 !== null && eq(s1.positions, pat(1000)));
check('snapshot velocities come from the ping-A buffer', s1 !== null && eq(s1.velocities, pat(2000)));
const buffersAfterFirst = stats.buffersCreated;
const s2 = await captureWebGPUDiagSnapshotOnDemand(state, true);
check('no write since: the freshness short-circuit returns the same snapshot', s2 === s1);
check('the short-circuit does no device work', stats.buffersCreated === buffersAfterFirst, `${stats.buffersCreated} vs ${buffersAfterFirst}`);

// Seed the stale diagnostic artifacts a live scene would
// hold from the pre-write buffers (staged pair + mirror
// halves recorded at the same fixed frame).
state.diagStagedFrame = 5;
state.diagPosFrame = 5;
state.diagVelFrame = 5;
state.diagMirrorPos = { frame: 5, data: pat(1000) };
state.diagMirrorVel = { frame: 5, data: pat(2000) };

// ── The placement write itself ─────────────────────────────
const newPos = pat(5000);
const newVel = pat(6000);
const wr = await writeWebGPUParticlePlacement(state, true, 0, newPos, newVel);
check('placement write reports ok', wr.ok === true, wr.ok ? '' : wr.error);
check('placement write verified on the device (deviation 0)', wr.ok === true && wr.posVelMaxDeviation === 0, `${wr.ok && wr.posVelMaxDeviation}`);
check('posBefore names the pre-write first slot', wr.ok === true && wr.posBefore !== null && wr.posBefore[0] === 1000 && wr.posBefore[1] === 1001 && wr.posBefore[2] === 1002);
check('the write landed in the ping-A buffers only',
  eq(state.posABuf._data, newPos) && eq(state.posBBuf._data, pat(3000)) && eq(state.velABuf._data, newVel));

// ── DEM-3: invalidation after the write ────────────────────
check('DEM-3: the snapshot is invalidated', state.diagSnapshot === null);
check('DEM-3: the staged pair frame is invalidated', state.diagStagedFrame === -1, `${state.diagStagedFrame}`);
check('DEM-3: the per-buffer staged frames are invalidated', state.diagPosFrame === -1 && state.diagVelFrame === -1, `${state.diagPosFrame}/${state.diagVelFrame}`);
check('DEM-3: the mirror halves are invalidated', state.diagMirrorPos === null && state.diagMirrorVel === null);

// ── Post-write freshness ───────────────────────────────────
const buffersBeforeRecapture = stats.buffersCreated;
const s3 = await captureWebGPUDiagSnapshotOnDemand(state, true);
check('post-write capture is not the pre-write snapshot', s3 !== null && s3 !== s1);
check('post-write capture ran a real capture (new staging buffers)', stats.buffersCreated === buffersBeforeRecapture + 2, `${stats.buffersCreated} vs ${buffersBeforeRecapture}`);
check('post-write positions start at the written values', s3 !== null && s3.positions[0] === 5000, `${s3 && s3.positions[0]}`);
check('post-write positions equal the written range', s3 !== null && eq(s3.positions, newPos));
check('post-write velocities equal the written range', s3 !== null && eq(s3.velocities, newVel));
check('the stored snapshot holds the post-write positions', state.diagSnapshot !== null && eq(state.diagSnapshot.positions, newPos));

// ── DEM-2: wiring pins ─────────────────────────────────────
const sceneSrc = readFileSync(join(ROOT, 'components', 'sceneGpgpuSystem.tsx'), 'utf8');
const KICK = 'void captureWebGPUDiagSnapshotOnDemand(wg, ctx.webgpuPingIsA);';
const csAt = sceneSrc.indexOf('captureState: () => {');
const csBlock = sceneSrc.slice(csAt, sceneSrc.indexOf('captureParticleAggregates', csAt));
check('DEM-2: captureState carries the on-demand kick', csAt >= 0 && csBlock.includes(KICK));
check('DEM-2: captureState kick is guarded by stale + known ping side',
  csBlock.includes('if (meta.stale && ctx.webgpuPingIsA !== undefined)'));
const cgAt = sceneSrc.indexOf('captureGrainsMetrics: (gd: number, floorY?: number) => {');
const cgBlock = sceneSrc.slice(cgAt, cgAt + 2500);
check('DEM-2: captureGrainsMetrics carries the on-demand kick', cgAt >= 0 && cgBlock.includes(KICK));
check('the kick appears exactly three times (readDiagFramePair + the two consumers)',
  sceneSrc.split(KICK).length - 1 === 3, `${sceneSrc.split(KICK).length - 1}`);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
