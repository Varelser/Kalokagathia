// SPLAT-S4: splat distance LOD — chunk partition,
// moment-matched coarse representatives, level selection,
// and display-set rebuilds. Pure data work only.
// Run: node scripts/splat-lod.test.mjs
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const tmp = mkdtempSync(join(tmpdir(), 'splat-lod-'));
const bundlePath = join(tmp, 'bundle.mjs');
await build({
  stdin: {
    contents: [
      `export { buildSplatColumnsFromChannels } from '${join(ROOT, 'lib/gpgpuSplatColumns.ts')}';`,
      `export { buildSplatLod, selectSplatLodLevels, buildSplatLodDisplay, splatChannelsFromColumns, getSplatLodDisplay, setSplatLodDisplay, resolveSplatDisplayColumns, createSplatLodDriverState, stepSplatLodDriver } from '${join(ROOT, 'lib/gpgpuSplatLod.ts')}';`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: bundlePath, logLevel: 'silent',
});
const M = await import(bundlePath);

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;

function makeColumns({ positions, scales, rotations, opacities, colors, shY, sh1 }) {
  const n = opacities.length;
  return M.buildSplatColumnsFromChannels({
    positions: new Float32Array(positions),
    scales: new Float32Array(scales),
    rotations: rotations ? new Float32Array(rotations) : null,
    opacities: new Float32Array(opacities),
    colors: colors ? new Float32Array(colors) : null,
    shY: shY ? new Float32Array(shY) : null,
    sh1: sh1 ? new Float32Array(sh1) : null,
    table: { columns: [], rows: [] },
  }, 0) ?? (() => { throw new Error(`fixture build failed for ${n}`); })();
}
// Covariance of a (scale, quat) pair, for comparing merged
// results in a basis-independent way.
function covOf(s, q) {
  const [x, y, z, w] = q;
  const R = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
  const d = [s[0] * s[0], s[1] * s[1], s[2] * s[2]];
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let k = 0; k < 3; k++) sum += R[r * 3 + k] * d[k] * R[c * 3 + k];
    out[r * 3 + c] = sum;
  }
  return out;
}
const covNear = (a, b, eps = 1e-4) => a.every((v, i) => near(v, b[i], eps));

/* (a) two identical splats merge into their moment match */
{
  const cols = makeColumns({
    positions: [1, 2, 3, 1, 2, 3],
    scales: [0.2, 0.5, 0.3, 0.2, 0.5, 0.3],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [0.5, 0.5],
    colors: [1, 0, 0, 0, 1, 0],
  });
  const lod = M.buildSplatLod(cols);
  check('identical pair forms one chunk', !!lod && lod.chunks.length === 1);
  const c = lod.coarse;
  check('merged centre is the shared centre', [1, 2, 3].every((v, i) => near(c.positions[i], v)));
  check('merged opacity is the combined coverage 0.75', near(c.opacities[0], 0.75));
  check('merged colour is the weighted mean', near(c.colors[0], 0.5) && near(c.colors[1], 0.5) && near(c.colors[2], 0));
  const wantCov = covOf([0.2, 0.5, 0.3], [0, 0, 0, 1]);
  const gotCov = covOf(
    [c.scales[0], c.scales[1], c.scales[2]],
    [c.rotations[0], c.rotations[1], c.rotations[2], c.rotations[3]],
  );
  check('merged covariance equals the shared covariance', covNear(gotCov, wantCov), `${gotCov} vs ${wantCov}`);
}

/* (b) two separated splats: the parent covers the spread */
{
  const cols = makeColumns({
    positions: [-1, 0, 0, 1, 0, 0],
    scales: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [1, 1],
    colors: [0.2, 0.4, 0.6, 0.2, 0.4, 0.6],
  });
  const lod = M.buildSplatLod(cols);
  const c = lod.coarse;
  check('separated pair centres at the midpoint', near(c.positions[0], 0) && near(c.positions[1], 0) && near(c.positions[2], 0));
  const gotCov = covOf(
    [c.scales[0], c.scales[1], c.scales[2]],
    [c.rotations[0], c.rotations[1], c.rotations[2], c.rotations[3]],
  );
  check('separated pair covariance gains the spread term', covNear(gotCov, [1.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01]), `${gotCov}`);
  check('full-opacity pair keeps opacity 1', near(c.opacities[0], 1));
}

/* (c) weighting: colour follows opacity weights */
{
  const cols = makeColumns({
    positions: [0, 0, 0, 0, 0, 0],
    scales: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [0.75, 0.25],
    colors: [1, 0, 0, 0, 0, 1],
  });
  const c = M.buildSplatLod(cols).coarse;
  check('colour is the opacity-weighted mean', near(c.colors[0], 0.75) && near(c.colors[1], 0) && near(c.colors[2], 0.25),
    `${c.colors[0]},${c.colors[1]},${c.colors[2]}`);
}

/* (d) a rotated ellipsoid's covariance survives the merge */
{
  // 45 degrees about z, scales (0.6, 0.2, 0.3)
  const q = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];
  const cols = makeColumns({
    positions: [0, 0, 0, 0, 0, 0],
    scales: [0.6, 0.2, 0.3, 0.6, 0.2, 0.3],
    rotations: [...q, ...q],
    opacities: [0.6, 0.6],
    colors: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  });
  const c = M.buildSplatLod(cols).coarse;
  const gotCov = covOf(
    [c.scales[0], c.scales[1], c.scales[2]],
    [c.rotations[0], c.rotations[1], c.rotations[2], c.rotations[3]],
  );
  check('rotated covariance is preserved', covNear(gotCov, covOf([0.6, 0.2, 0.3], q), 1e-4), `${gotCov}`);
}

/* (e) chunking: determinism and exact coverage */
{
  const N = 600;
  const positions = [], scales = [], rotations = [], opacities = [], colors = [];
  for (let i = 0; i < N; i++) {
    const cx = i < 300 ? 0 : 100;
    positions.push(cx + (i % 10) * 0.1, ((i / 10) % 10) * 0.1, ((i / 100) % 3) * 0.1);
    scales.push(0.05, 0.05, 0.05);
    rotations.push(0, 0, 0, 1);
    opacities.push(0.9);
    colors.push(0.5, 0.5, 0.5);
  }
  const cols = makeColumns({ positions, scales, rotations, opacities, colors });
  const lod = M.buildSplatLod(cols);
  const lod2 = M.buildSplatLod(cols);
  check('two clusters form at least two chunks', lod.chunks.length >= 2, `${lod.chunks.length}`);
  const seen = new Set(lod.order);
  check('working order is a permutation of all splats', seen.size === N
    && lod.chunks.reduce((s, c) => s + c.fineCount, 0) === N);
  check('chunking is deterministic', lod.chunks.length === lod2.chunks.length
    && lod.chunks.every((c, i) => c.fineStart === lod2.chunks[i].fineStart && c.fineCount === lod2.chunks[i].fineCount));
  const pure = lod.chunks.every((chunk) => {
    const first = positions[lod.order[chunk.fineStart] * 3] > 50;
    for (let j = 0; j < chunk.fineCount; j++) {
      if ((positions[lod.order[chunk.fineStart + j] * 3] > 50) !== first) return false;
    }
    return true;
  });
  check('chunks do not mix the two clusters', pure);
}

/* (f) level selection */
{
  const cols = makeColumns({
    positions: [0, 0, 0], scales: [0.5, 0.5, 0.5], rotations: [0, 0, 0, 1], opacities: [1], colors: [1, 1, 1],
  });
  const lod = M.buildSplatLod(cols);
  const r = lod.chunks[0].radius;
  check('near camera selects fine', M.selectSplatLodLevels(lod, [r * 12 - 0.01, 0, 0], 1)[0] === 0);
  check('far camera selects coarse', M.selectSplatLodLevels(lod, [r * 12 + 0.01, 0, 0], 1)[0] === 1);
  check('distance factor scales the threshold', M.selectSplatLodLevels(lod, [r * 12 + 0.01, 0, 0], 2)[0] === 0);
}

/* (g) display rebuilds */
{
  const cols = makeColumns({
    positions: [0, 0, 0, 1, 0, 0, 2, 0, 0],
    scales: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [0.5, 0.5, 0.5],
    colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  });
  const lod = M.buildSplatLod(cols);
  const fine = M.buildSplatLodDisplay(cols, lod, new Uint8Array(lod.chunks.length).fill(0));
  check('all-fine display keeps every splat', !!fine && fine.count === 3);
  const coarse = M.buildSplatLodDisplay(cols, lod, new Uint8Array(lod.chunks.length).fill(1));
  check('all-coarse display keeps one splat per chunk', !!coarse && coarse.count === lod.chunks.length);
  if (coarse && lod.chunks.length === 1) {
    const ch = M.splatChannelsFromColumns(coarse);
    check('coarse display centre is the merged centre', near(ch.positions[0], 1) && near(ch.positions[1], 0));
    check('coarse display opacity is the combined coverage', near(ch.opacities[0], 1 - 0.5 ** 3, 1e-6), `${ch.opacities[0]}`);
  }
  check('source set is untouched by display builds', cols.count === 3);
}

/* (h) zero-opacity chunk: representative is invisible,
 *     geometry still finite */
{
  const cols = makeColumns({
    positions: [0, 0, 0, 2, 0, 0],
    scales: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [0, 0],
    colors: [0.2, 0.2, 0.2, 0.8, 0.8, 0.8],
  });
  const c = M.buildSplatLod(cols).coarse;
  check('zero-opacity chunk merges to an invisible representative',
    c.opacities[0] === 0 && [c.positions[0], c.scales[0]].every(Number.isFinite));
}

/* (i) display store, resolution and the frame driver */
{
  const cols = makeColumns({
    positions: [0, 0, 0, 1, 0, 0, 2, 0, 0],
    scales: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1],
    rotations: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    opacities: [0.5, 0.5, 0.5],
    colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  });
  const lod = M.buildSplatLod(cols);
  const disp = M.buildSplatLodDisplay(cols, lod, new Uint8Array(lod.chunks.length).fill(1));
  const cfgOff = { gpgpuSplatLodEnabled: false, gpgpuSplatLodDistance: 1 };
  const cfgOn = { gpgpuSplatLodEnabled: true, gpgpuSplatLodDistance: 1 };
  M.setSplatLodDisplay(null);
  check('resolve: key off returns the source set',
    M.resolveSplatDisplayColumns(cfgOff, cols, { source: cols, display: disp }) === cols);
  check('resolve: key on + matching entry returns the display set',
    M.resolveSplatDisplayColumns(cfgOn, cols, { source: cols, display: disp }) === disp);
  check('resolve: entry from another source falls back to the source',
    M.resolveSplatDisplayColumns(cfgOn, cols, { source: disp, display: disp }) === cols);
  check('resolve: no entry returns the source set',
    M.resolveSplatDisplayColumns(cfgOn, cols, null) === cols);

  const driver = M.createSplatLodDriverState();
  M.stepSplatLodDriver(driver, cfgOff, cols, [0, 0, 0]);
  check('driver: key off publishes nothing', M.getSplatLodDisplay() === null);
  M.stepSplatLodDriver(driver, cfgOn, cols, [0, 0, 0]);
  const nearEntry = M.getSplatLodDisplay();
  check('driver: near camera publishes a full-count display',
    !!nearEntry && nearEntry.source === cols && nearEntry.display.count === 3);
  M.stepSplatLodDriver(driver, cfgOn, cols, [0, 0, 0]);
  check('driver: steady camera republishes nothing', M.getSplatLodDisplay() === nearEntry);
  M.stepSplatLodDriver(driver, cfgOn, cols, [100000, 0, 0]);
  const farEntry = M.getSplatLodDisplay();
  check('driver: far camera flips to the representative display',
    !!farEntry && farEntry !== nearEntry && farEntry.display.count === lod.chunks.length);
  M.stepSplatLodDriver(driver, cfgOff, cols, [100000, 0, 0]);
  check('driver: key off clears the published display', M.getSplatLodDisplay() === null);
  M.stepSplatLodDriver(driver, cfgOn, null, [0, 0, 0]);
  check('driver: no source set publishes nothing', M.getSplatLodDisplay() === null);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
