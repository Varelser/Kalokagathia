// U4-7a (FLIP F8) — FLIP field -> DensityField conversion and
// adaptive naive surface nets.
//  1. Conversion: the half-cell shift, exact walls, density /
//     distance agreement, refusals.
//  2. Cell size 1 reproduces the uniform extractor.
//  3. Quality against the uniform fine mesh on fixed scenes,
//     inside lines derived from the uniform extractor alone
//     (U47A-PREREGISTERED-LINES.md); nothing open or split.
//  4. The cell size follows shape and density changes.
//  5. Closedness and topology under stress, with the shape and
//     density tests effectively off.
//  6. Negative controls: the measures do catch bad meshes.
//  7. Hand-over: normals and the OBJ document.
import {
  ANALYTIC, analyticChi, compare, componentCount, damBreakParticles, deriveLines, edgeAudit, HALF, ISO,
  loadLib, N, particleChi, PHASES, surfaceInput, toCells, volume,
} from './u47a-flip-f8-support.mjs';

const lib = await loadLib();
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures += 1;
};
const DEFAULTS = lib.ADAPTIVE_SURFACE_DEFAULTS;
const P0 = PHASES[0];
const uniformOf = (input) => lib.extractIsosurface(input.field, input.isoLevel);
const adaptiveOf = (input, options = DEFAULTS) => lib.extractAdaptiveIsosurface(input.field, input.isoLevel, options);
const sameBytes = (a, b) => Buffer.compare(
  Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
const euler = (m) => {
  const used = new Set(m.faces);
  const edges = new Set();
  for (let f = 0; f < m.faces.length; f += 3) for (let k = 0; k < 3; k++) {
    const a = m.faces[f + k], b = m.faces[f + ((k + 1) % 3)];
    edges.add(Math.min(a, b) * 2 ** 26 + Math.max(a, b));
  }
  return used.size - edges.size + m.faces.length / 3;
};

/* ---------------- 1. conversion ---------------- */

const sphereChi = analyticChi(ANALYTIC.sphere, P0);
const sphere = surfaceInput(lib, sphereChi);
{
  const { field, conversion } = sphere;
  const cell = (2 * HALF) / N;
  let moved = 0, changed = 0;
  for (let i = 0; i < N; i++) {
    const nodeWorld = -field.extent + (i + 1) * field.spacing;
    if (Math.abs(nodeWorld - (-HALF + (i + 0.5) * cell)) > 1e-9) moved++;
    for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      if (field.values[i + 1 + field.resolution * (j + 1 + field.resolution * (k + 1))] !== sphereChi[i + N * (j + N * k)]) changed++;
    }
  }
  check('conversion: every cell centre keeps its world position', moved === 0, `moved=${moved}`);
  check('conversion: every value is carried unchanged', changed === 0, `changed=${changed}`);
  check('conversion: the half-cell shift is recorded', conversion.originShift === cell / 2 && !conversion.resampled
    && conversion.from.valuePosition === 'cell-center' && conversion.to.valuePosition === 'node' && conversion.ghostLayers === 1,
  JSON.stringify(conversion));

  const full = surfaceInput(lib, new Float32Array(N ** 3).fill(1));
  const mesh = adaptiveOf(full).mesh;
  const reach = mesh.vertices.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  check('conversion: a full domain closes exactly on the walls', reach === HALF && edgeAudit(mesh).open === 0, `reach=${reach}`);

  const phi = surfaceInput(lib, lib.flip3dPhiFromChi(sphereChi), 'distance', 0);
  const d = compare(toCells(adaptiveOf(phi).mesh), toCells(adaptiveOf(sphere).mesh));
  check('conversion: phi and chi give the same surface', d.max < 1e-5 && d.volume < 1e-6, JSON.stringify(d));

  const chi = lib.flipVolumeField(sphereChi, N, HALF, 'density').value;
  const refused = (over, level = ISO) => !lib.surfaceInputFromVolumeField({ ...chi, ...over }, level).ok;
  check('refusal: value count, non-finite value, spacing', refused({ values: sphereChi.slice(1) })
    && refused({ values: Float32Array.from(sphereChi, (v, i) => (i === 7 ? NaN : v)) }) && refused({ spacing: 0 }));
  check('refusal: unknown kind and unknown value position', refused({ kind: 'colour' }) && refused({ valuePosition: undefined }));
  check('refusal: not a cube, not centred', refused({ dims: [N * 2, N / 2, N] }) && refused({ domainMin: [0, 0, 0] }));
  check('refusal: background inside the surface', refused({ background: 1 }));
  check('refusal: the same field declared as a node field does not fit the domain', refused({ valuePosition: 'node' }));
}

/* ---------------- 2. size 1 = the uniform extractor ---------------- */

const dam = damBreakParticles(lib);
const scenes = Object.entries(ANALYTIC).map(([name, sdf]) => ({ name, line: name, input: surfaceInput(lib, analyticChi(sdf, P0)) }));
scenes.push({ name: 'damBreak (margin grid)', line: 'damBreak', input: surfaceInput(lib, particleChi(lib, dam, 3, P0)) });
scenes.push({ name: 'damBreak (solver grid, walls)', line: 'damBreak', input: surfaceInput(lib, particleChi(lib, dam, 0, P0)) });

const triangles = (mesh) => Array.from({ length: mesh.faces.length / 3 }, (_, f) =>
  [...mesh.faces.slice(f * 3, f * 3 + 3)].sort((a, b) => a - b).join()).sort().join(' ');
for (const s of scenes) {
  s.uniform = uniformOf(s.input);
  const one = adaptiveOf(s.input, { ...DEFAULTS, maxCellSize: 1 }).mesh;
  check(`size 1 equals uniform: ${s.name}`, sameBytes(one.vertices, s.uniform.vertices) && triangles(one) === triangles(s.uniform),
    `${one.vertices.length / 3} vertices, ${one.faces.length / 3} faces`);
}

/* ---------------- 3. quality inside the frozen lines ---------------- */

const LINES = {
  sphere: { volume: 0.000183, rms: 0.0182, max: 0.0569 },
  roundedBox: { volume: 0.000796, rms: 0.0319, max: 0.179 },
  halfRippledPool: { volume: 0.00241, rms: 0.0616, max: 0.713 },
  damBreak: { volume: 0.00241, rms: 0.0616, max: 0.565 },
};
const floor3 = (v) => { const u = 10 ** (Math.floor(Math.log10(v)) - 2); return Number((Math.floor(v / u) * u).toPrecision(3)); };
const derived = Object.fromEntries(Object.entries(ANALYTIC).map(([name, sdf]) => [name, deriveLines(lib, (p) => analyticChi(sdf, p))]));
const damOwn = deriveLines(lib, (p) => particleChi(lib, dam, 3, p));
derived.damBreak = { ...derived.halfRippledPool, max: damOwn.max };
for (const [name, line] of Object.entries(LINES)) {
  check(`line re-derived from the uniform extractor: ${name}`,
    Object.keys(line).every((k) => floor3(derived[name][k]) === line[k]), JSON.stringify(derived[name]));
}

const withinLine = (d, line) => d.volume <= line.volume && d.rms <= line.rms && d.max <= line.max;
for (const s of scenes) {
  s.adaptive = adaptiveOf(s.input);
  const mesh = toCells(s.adaptive.mesh), uniform = toCells(s.uniform);
  const d = compare(mesh, uniform);
  check(`quality: ${s.name}`, withinLine(d, LINES[s.line]),
    `volume ${d.volume.toExponential(3)} rms ${d.rms.toFixed(5)} max ${d.max.toFixed(5)}`);
  const audit = edgeAudit(mesh), base = edgeAudit(uniform);
  check(`closed: ${s.name}`, audit.open === 0 && audit.unbalanced === 0 && audit.overShared <= base.overShared,
    `adaptive ${JSON.stringify(audit)} uniform ${JSON.stringify(base)}`);
  check(`not split: ${s.name}`, componentCount(mesh) === componentCount(uniform) && euler(mesh) === euler(uniform),
    `components ${componentCount(mesh)}/${componentCount(uniform)} euler ${euler(mesh)}/${euler(uniform)}`);
  const sizes = {};
  for (const v of s.adaptive.vertexCellSize) sizes[v] = (sizes[v] ?? 0) + 1;
  let transitions = 0;
  for (let f = 0; f < mesh.faces.length; f += 3) {
    if (new Set([0, 1, 2].map((k) => s.adaptive.vertexCellSize[mesh.faces[f + k]])).size > 1) transitions++;
  }
  check(`adaptive: ${s.name}`, transitions > 0 && mesh.faces.length < uniform.faces.length,
    `faces ${uniform.faces.length / 3} -> ${mesh.faces.length / 3}, cells by size ${JSON.stringify(sizes)}, faces across a size change ${transitions}`);
}

/* ---------------- 4. size follows shape and density ---------------- */

{
  const s = scenes.find((x) => x.name === 'halfRippledPool');
  const v = toCells(s.adaptive.mesh).vertices;
  // Mean cell size on the top, away from the slab's rounding.
  const mean = (test) => {
    const picked = [...s.adaptive.vertexCellSize].filter((_, i) => v[i * 3 + 1] > 0 && Math.abs(v[i * 3 + 2]) < 8 && test(v[i * 3]));
    return picked.reduce((a, b) => a + b, 0) / picked.length;
  };
  const flat = mean((x) => x > -8 && x < 0), rippled = mean((x) => x > 1 && x < 8);
  check('shape: the flat half is coarser than the rippled half', flat > 2 * rippled, `mean size flat ${flat.toFixed(2)} rippled ${rippled.toFixed(2)}`);

  // An exactly flat surface whose gradient magnitude varies on
  // x > 0 only: shape cannot explain a difference here.
  const res = 33;
  const values = new Float32Array(res ** 3);
  for (let z = 0; z < res; z++) for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
    values[x + res * (y + res * z)] = (15.5 - y) * (x <= 16 ? 1 : 1 + 0.25 * (x - 16));
  }
  const field = { resolution: res, extent: 16, spacing: 1, values, usedParticles: 0, skippedParticles: 0 };
  const sizesOn = (options, side) => {
    const r = lib.extractAdaptiveIsosurface(field, 0, options);
    return [...r.vertexCellSize].filter((_, i) => (side < 0 ? r.mesh.vertices[i * 3] < 0 : r.mesh.vertices[i * 3] > 0));
  };
  const isFlat = lib.extractAdaptiveIsosurface(field, 0, DEFAULTS).mesh.vertices.every((c, i) => i % 3 !== 1 || c === -0.5);
  const steady = sizesOn(DEFAULTS, -1), varying = sizesOn(DEFAULTS, 1);
  check('density: on a flat surface only the varying-density half is refined',
    isFlat && Math.min(...steady) === 8 && Math.max(...varying) < 8, `steady ${Math.min(...steady)}..${Math.max(...steady)} varying ${Math.min(...varying)}..${Math.max(...varying)}`);
  const off = sizesOn({ ...DEFAULTS, maxNormalAngleDeg: 180, maxGradientVariation: 1e9 }, 1);
  check('density: with that test off the same half is coarse', Math.min(...off) === 8, `min ${Math.min(...off)}`);
}

/* ---------------- 5. stress ---------------- */

{
  const loose = { maxCellSize: 16, maxPlaneDeviation: 1e9, maxNormalAngleDeg: 180, maxGradientVariation: 1e9 };
  let open = 0, topology = 0, coarse = 0, sheets = 0;
  const n = 30, cases = 40;
  for (let seed = 1; seed <= cases; seed++) {
    let state = seed * 7919;
    const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const waves = Array.from({ length: 6 }, () => [rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() * 6.28].map((v, i) => (i < 3 ? v * (0.3 + seed / 20) : v)));
    const values = new Float32Array(n ** 3);
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      values[x + n * (y + n * z)] = 0.5 + waves.reduce((a, w) => a + Math.sin(w[0] * x + w[1] * y + w[2] * z + w[3]), 0) / 12;
    }
    const input = surfaceInput(lib, values);
    const uniform = uniformOf(input), r = adaptiveOf(input, loose);
    const audit = edgeAudit(r.mesh);
    if (audit.open || audit.unbalanced) open++;
    if (euler(r.mesh) !== euler(uniform) || componentCount(r.mesh) !== componentCount(uniform)) topology++;
    coarse += r.vertexCellSize.reduce((a, s) => a + (s > 1 ? 1 : 0), 0);
    sheets += componentCount(uniform);
  }
  check('stress: no noise field opens the mesh', open === 0 && coarse > 1000, `${cases} fields, ${coarse} merged cells, bad ${open}`);
  check('stress: no noise field changes the topology', topology === 0, `${sheets} components in total, bad ${topology}`);
}

/* ---------------- 6. negative controls ---------------- */

{
  const good = scenes[0].adaptive.mesh;
  const holed = { vertices: good.vertices, faces: good.faces.slice(3) };
  check('control: a removed face is seen as open edges', edgeAudit(holed).open === 3, JSON.stringify(edgeAudit(holed)));
  const flipped = { vertices: good.vertices, faces: Uint32Array.from(good.faces) };
  [flipped.faces[0], flipped.faces[1]] = [flipped.faces[1], flipped.faces[0]];
  check('control: a flipped face is seen as unbalanced', edgeAudit(flipped).unbalanced === 3, JSON.stringify(edgeAudit(flipped)));

  const rough = toCells(adaptiveOf(sphere, { ...DEFAULTS, maxPlaneDeviation: 0.1, maxNormalAngleDeg: 15, maxGradientVariation: 0.5 }).mesh);
  const d = compare(rough, toCells(scenes[0].uniform));
  check('control: looser settings leave the lines', !withinLine(d, LINES.sphere), JSON.stringify(d));

  // The index reused as if the cell-centred field were a node
  // field over the same domain.
  const naive = { resolution: N, extent: HALF, spacing: (2 * HALF) / (N - 1), values: sphereChi, usedParticles: 0, skippedParticles: 0 };
  const e = compare(toCells(lib.extractIsosurface(naive, ISO)), toCells(scenes[0].uniform));
  check('control: ignoring the half cell leaves the lines', !withinLine(e, LINES.sphere), JSON.stringify(e));
}

/* ---------------- 7. hand-over ---------------- */

{
  const { mesh } = scenes[0].adaptive;
  check('repeat: identical input gives identical bytes', sameBytes(mesh.vertices, adaptiveOf(sphere).mesh.vertices)
    && sameBytes(mesh.faces, adaptiveOf(sphere).mesh.faces));
  const normals = lib.computeMeshNormals(mesh);
  let worst = 1;
  for (let i = 0; i < normals.length; i += 3) {
    const r = Math.hypot(mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]);
    worst = Math.min(worst, (normals[i] * mesh.vertices[i] + normals[i + 1] * mesh.vertices[i + 1] + normals[i + 2] * mesh.vertices[i + 2]) / r);
  }
  check('normals: outward on the sphere', worst > 0.98, `worst cosine ${worst.toFixed(4)}`);
  check('volume is positive (outward winding) in every scene', scenes.every((s) => volume(toCells(s.adaptive.mesh)) > 0));
  const obj = lib.buildObjFromMesh(mesh).split('\n');
  check('the existing OBJ builder takes the mesh', obj.filter((l) => l.startsWith('v ')).length === mesh.vertices.length / 3
    && obj.filter((l) => l.startsWith('f ')).length === mesh.faces.length / 3);
  const empty = adaptiveOf(surfaceInput(lib, new Float32Array(N ** 3)));
  check('an empty field gives an empty mesh', empty.mesh.faces.length === 0 && empty.mesh.vertices.length === 0);
  const throws = (over) => { try { adaptiveOf(sphere, { ...DEFAULTS, ...over }); return false; } catch (e) { return e instanceof RangeError; } };
  check('refusal: invalid options', throws({ maxCellSize: 3 }) && throws({ maxPlaneDeviation: -1 }) && throws({ maxGradientVariation: NaN }));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
