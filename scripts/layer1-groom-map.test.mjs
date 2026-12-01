// Layer-1 test: fiber brush grooming (FIBER-BRUSH) —
// the groom map's sampling (direction encoding, alpha
// length factor, luminance curl factor, top-down
// projection, degenerate + outside fallbacks) and its
// consumption in the strand generator: map direction
// through the align blend, length and curl modulation,
// and byte-identity with the legacy path while no map
// is decoded.
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'groom-map-')), 'bundle.mjs');
writeFileSync(join(process.cwd(), 'scripts/.groom-map-entry.ts'), `
export { sampleGroomMap } from '${process.cwd()}/lib/groomMap';
export { buildMorphFiberStrands } from '${process.cwd()}/lib/morphFiber';
export { APP_STATE_DEFAULT_GPGPU } from '${process.cwd()}/lib/appStateDefaultGpgpu';
`);
await build({
  entryPoints: [join(process.cwd(), 'scripts/.groom-map-entry.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile: out,
});
const M = await import(out);

let pass = 0;
let fail = 0;
const ok = (cond, name) => {
  if (cond) { pass += 1; console.log('ok', name); }
  else { fail += 1; console.log('FAIL', name); }
};
const near = (a, b, eps = 1e-5) => Math.abs(a - b) < eps;

// 2x2 map: TL red, TR green (alpha 0), BL blue, BR white.
const map2 = {
  width: 2,
  height: 2,
  rgba: new Float32Array([
    1, 0, 0, 1, 0, 1, 0, 0,
    0, 0, 1, 1, 1, 1, 1, 1,
  ]),
};

// ── Sampling ───────────────────────────────────────────
{
  const s = M.sampleGroomMap(map2, -1, 1, 1); // u=0, v=1 -> top-left exactly
  const inv3 = 1 / Math.sqrt(3);
  ok(s && near(s.dirX, inv3) && near(s.dirY, -inv3) && near(s.dirZ, -inv3),
    'corner sample decodes red as the (1,-1,-1) direction');
  ok(s && near(s.lengthFactor, 1), 'alpha 1 keeps the length factor at 1');
  ok(s && near(s.curlFactor, 0.2126), 'curl factor is the luminance');
}
{
  const s = M.sampleGroomMap(map2, 1, 1, 1); // top-right: green, alpha 0
  ok(s && near(s.dirY, 1 / Math.sqrt(3)) && near(s.lengthFactor, 0.25),
    'alpha 0 lowers the length factor to 0.25');
}
{
  const s = M.sampleGroomMap(map2, 0, -1, 1); // bottom edge middle: blue/white mix
  ok(s && s.dirZ > 0.5, 'bottom edge reads the +Z colours (image top is +Z)');
}
ok(M.sampleGroomMap(map2, 3, 0, 1) === null, 'outside the projection is null');
ok(M.sampleGroomMap({ width: 1, height: 1, rgba: new Float32Array([0.5, 0.5, 0.5, 1]) }, 0, 0, 1) === null,
  'a zero-vector colour carries no direction (null)');

// ── Consumption in the generator ───────────────────────
const points = new Float32Array([0, 0, 0, 0.2, 0, 0.2, -0.2, 0, -0.2, 0.1, 0, -0.3]);
const normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
const redMap = { width: 1, height: 1, rgba: new Float32Array([1, 0, 0, 1]) };
const baseOpts = { count: 4, length: 1, curl: 0, seed: 5, groomAlign: 1 };

{
  // Map direction (1,-1,-1)/sqrt3 at full align: the tip
  // offset of every strand follows it (curl 0).
  const withMap = M.buildMorphFiberStrands(points, normals, 4, {
    ...baseOpts, groomField: 'map', groomMap: { map: redMap, radius: 1 },
  });
  const inv = 1 / Math.sqrt(3);
  let allOk = withMap.strandCount === 4;
  for (let sIdx = 0; sIdx < 4 && allOk; sIdx++) {
    const b = sIdx * 4 * 6;
    const tip = b + 3 * 6;
    const dx = withMap.positions[tip + 3] - withMap.positions[b];
    const dy = withMap.positions[tip + 4] - withMap.positions[b + 1];
    const dz = withMap.positions[tip + 5] - withMap.positions[b + 2];
    if (!near(dx, inv, 1e-4) || !near(dy, -inv, 1e-4) || !near(dz, -inv, 1e-4)) allOk = false;
  }
  ok(allOk, 'map direction drives the growth at full align');
}
{
  // Alpha 0 map: strands are a quarter of the length.
  const clearMap = { width: 1, height: 1, rgba: new Float32Array([1, 0, 0, 0]) };
  const short = M.buildMorphFiberStrands(points, normals, 4, {
    ...baseOpts, groomField: 'map', groomMap: { map: clearMap, radius: 1 },
  });
  const b = 0;
  const tip = 3 * 6;
  const d = Math.hypot(
    short.positions[tip + 3] - short.positions[b],
    short.positions[tip + 4] - short.positions[b + 1],
    short.positions[tip + 5] - short.positions[b + 2],
  );
  ok(near(d, 0.25, 1e-4), 'alpha scales the strand length (factor 0.25)');
}
{
  // Curl: black map (luminance 0) keeps strands straight
  // despite a curl key; white map bends them.
  const blackMap = { width: 1, height: 1, rgba: new Float32Array([0, 0, 0, 1]) };
  const whiteMap = { width: 1, height: 1, rgba: new Float32Array([1, 1, 1, 1]) };
  const straight = M.buildMorphFiberStrands(points, normals, 4, {
    ...baseOpts, curl: 0.9, groomField: 'map', groomMap: { map: blackMap, radius: 1 },
  });
  const bent = M.buildMorphFiberStrands(points, normals, 4, {
    ...baseOpts, curl: 0.9, groomField: 'map', groomMap: { map: whiteMap, radius: 1 },
  });
  // Straightness: the second vertex lies on the root->tip line.
  const collinear = (res) => {
    const p = res.positions;
    const ax = p[3] - p[0]; const ay = p[4] - p[1]; const az = p[5] - p[2];
    const bx = p[6 + 3] - p[0]; const by = p[6 + 4] - p[1]; const bz = p[6 + 5] - p[2];
    const cx = ay * bz - az * by; const cy = az * bx - ax * bz; const cz = ax * by - ay * bx;
    return Math.hypot(cx, cy, cz) < 1e-5;
  };
  ok(collinear(straight), 'luminance 0 cancels the curl (straight strand)');
  ok(!collinear(bent), 'luminance 1 keeps the curl (bent strand)');
}
{
  // No map decoded yet: byte-identical to the legacy path.
  const legacy = M.buildMorphFiberStrands(points, normals, 4, { ...baseOpts, groomAlign: 0 });
  const waiting = M.buildMorphFiberStrands(points, normals, 4, {
    ...baseOpts, groomField: 'map', groomMap: null,
  });
  ok(legacy.positions.every((v, i) => v === waiting.positions[i]),
    'map mode without a decoded map is the legacy strands verbatim');
}

// ── Wiring pins + defaults ─────────────────────────────
const types = readFileSync(join(process.cwd(), 'types/configGpgpu.ts'), 'utf8');
ok(types.includes("'map';") && types.includes('gpgpuMorphFiberGroomMap: string'), 'field union and map key are typed');
ok(M.APP_STATE_DEFAULT_GPGPU.gpgpuMorphFiberGroomMap === '', 'map source defaults to empty');
const panel = readFileSync(join(process.cwd(), 'components/controlPanelGlobalDisplayGpgpuForcesMorph.tsx'), 'utf8');
ok(panel.includes("val: 'map'") && panel.includes('gpgpuMorphFiberGroomMap'), 'panel offers the map field and its source input');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
console.log('ALL PASS');
