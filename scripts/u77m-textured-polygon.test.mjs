// u77m-textured-polygon.test.mjs — U7-7 M stage 2, the Textured
// Polygon type (gpgpuGeomMode 'quad').
//   D   default identity: the pre-landing hashes of the stage 1
//       report §7, and no plate text in any string without the
//       option
//   P4  the plate covers the image's four corners; the sprite's
//       circle cut excludes them
//   P5  velocity alignment turns the plate in 3D (perspective),
//       and its image reads correctly from the front
//   P6  the colour master selects image colour / luminance
//   W   wiring: routing, supply, panel, catalogs, OBJ untouched
// The pixel-level counterpart (software rasteriser) is
// scripts/run-u77m-particle-types-gl.mjs.
// Run: node scripts/u77m-textured-polygon.test.mjs
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'u77m-plate-')), 'bundle.mjs');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
await build({
  stdin: {
    contents: `
      export * as THREE from 'three';
      export { GEOM_VERT, GEOM_FRAG, DRAW_FRAG, buildGeomVert, buildGeomFrag } from './components/gpgpuShaders.ts';
      export { STREAK_VERT, STREAK_FRAG } from './components/gpgpuShaderTrails.ts';
      export { buildGeomBaseGeometry, fillInstancedFromBase } from './components/useGpgpuMeshAssets.ts';
      export * from './lib/gpgpuParticleType.ts';
      export { parseSpeciesSet, speciesSetFromConfig, resolveSpeciesMode } from './lib/gpgpuSpeciesGrammar.ts';
      export { spriteImageColorReaches } from './lib/gpgpuColorRamp.ts';
      export { DEFAULT_CONFIG } from './lib/appStateConfig.ts';
      export { getGpgpuRenderOutputPlan } from './lib/sceneRenderRouting.ts';
      export { AI_PARAM_SPECS } from './lib/aiControlCatalog.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: BUNDLE, logLevel: 'silent',
  define: { 'import.meta.env': '{}' },
});
const M = await import(pathToFileURL(BUNDLE).href);
const { THREE } = M;
const src = (f) => readFileSync(join(ROOT, f), 'utf8');
const sha16 = (s) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);
const cfg = (over = {}) => ({ ...M.DEFAULT_CONFIG, gpgpuEnabled: true, ...over });

// ── D: default identity ──
check('D geometry vertex hash is the pre-landing value', sha16(M.GEOM_VERT) === '3123bc1869559b31', sha16(M.GEOM_VERT));
check('D geometry fragment hash is the pre-landing value', sha16(M.GEOM_FRAG) === 'd7a45aa4346ebb72', sha16(M.GEOM_FRAG));
check('D streak vertex hash is the pre-landing value', sha16(M.STREAK_VERT) === '6a6c131f7e383964', sha16(M.STREAK_VERT));
check('D streak fragment hash is the pre-landing value', sha16(M.STREAK_FRAG) === 'cb09377f37b0656c', sha16(M.STREAK_FRAG));
check('D points fragment hash is the pre-landing value', sha16(M.DRAW_FRAG) === '3675efb509019cda', sha16(M.DRAW_FRAG));
check('D the default type is still the point', M.DEFAULT_CONFIG.gpgpuGeomMode === 'point');
check('D texturedPlate false assembles the stock strings',
  M.buildGeomVert('', { texturedPlate: false }) === M.GEOM_VERT && M.buildGeomFrag('', { texturedPlate: false }) === M.GEOM_FRAG);
{
  let leaked = 0;
  for (let n = 0; n < 32; n++) {
    const o = { vellumCrack: !!(n & 1), shadowMap: !!(n & 2), opacityMap: !!(n & 4), pbr: !!(n & 8), groupMaterials: !!(n & 16) };
    if (/plate/i.test(M.buildGeomFrag('', o)) || /plate/i.test(M.buildGeomVert('', o))) leaked++;
  }
  check('D no plate text in any variant without the option', leaked === 0, `${leaked}`);
}
for (const mode of ['point', 'streaklet', 'cube', 'tetra', 'octa', 'icosa', 'torus', 'cone', 'obj']) {
  check(`D plate variant stays off for '${mode}'`, M.texturedPlateActive(cfg({ gpgpuGeomMode: mode })) === false);
}
for (const mode of ['cube', 'tetra', 'octa', 'icosa', 'torus', 'cone', 'obj']) {
  const geo = new THREE.InstancedBufferGeometry();
  M.fillInstancedFromBase(geo, M.buildGeomBaseGeometry(mode, ''), new Float32Array([0.5, 0.5]));
  check(`D '${mode}' geometry carries no plate attribute`, Object.keys(geo.attributes).sort().join() === 'aTexCoord,normal,position', Object.keys(geo.attributes).join());
}

// ── P4: four corners ──
const plate = M.buildGeomBaseGeometry('quad', '');
const pos = plate.getAttribute('position');
const uv = plate.getAttribute('aPlateUv');
check('P4 the plate is one quad (4 vertices, 2 triangles)', pos.count === 4 && plate.index.count === 6);
const corners = Array.from({ length: 4 }, (_, i) => ({ p: [pos.getX(i), pos.getY(i), pos.getZ(i)], uv: [uv.getX(i), uv.getY(i)], flag: uv.getZ(i) }));
check('P4 each corner carries its own image corner (u right, v up)',
  corners.every((c) => c.flag === 1 && c.uv[0] === c.p[0] + 0.5 && c.uv[1] === c.p[1] + 0.5 && c.p[2] === 0), JSON.stringify(corners));
check('P4 all four image corners are present', new Set(corners.map((c) => c.uv.join())).size === 4);
check('P4 the sprite cuts the image corners: corner distance > its 0.5 circle',
  M.DRAW_FRAG.includes('if (d > 0.5) discard;') && Math.hypot(0.5, 0.5) > 0.5);
const V = M.buildGeomVert('', { texturedPlate: true });
const F = M.buildGeomFrag('', { texturedPlate: true });
check('P4 the plate fragment has no circle cut', !F.includes('gl_PointCoord') && !F.includes('d > 0.5'));
{
  const geo = new THREE.InstancedBufferGeometry();
  M.fillInstancedFromBase(geo, M.buildGeomBaseGeometry('quad', ''), new Float32Array([0.25, 0.25, 0.75, 0.25]));
  check('P4 the instanced geometry carries the plate UV and one instance per particle',
    !!geo.getAttribute('aPlateUv') && geo.instanceCount === 2);
}

// ── P5: posture ──
// lookRot of the shader, written out; its text is pinned so the
// copy cannot drift.
check('P5 lookRot text is the one mirrored here', V.includes('vec3 r  = normalize(cross(dir, up));') && V.includes('vec3 u  = cross(r, dir);') && V.includes('return mat3(r, u, dir);'));
const lookRot = (d) => {
  const dir = d.clone().normalize();
  const up = Math.abs(dir.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const r = new THREE.Vector3().crossVectors(dir, up).normalize();
  return [r, new THREE.Vector3().crossVectors(r, dir), dir];
};
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(0, 0, 3); camera.updateMatrixWorld(true);
// Screen position of the plate point that shows image (u, v).
const screenOf = (vel, u, v) => {
  const [a, b, c] = vel ? lookRot(new THREE.Vector3(...vel)) : [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const flip = new THREE.Vector3().crossVectors(a, b).dot(c) < 0;
  const localU = flip ? 1 - u : u;
  return a.clone().multiplyScalar(localU - 0.5).addScaledVector(b, v - 0.5).project(camera);
};
const edges = (vel) => {
  const [bl, br, tl, tr] = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => screenOf(vel, u, v));
  return { left: tl.y - bl.y, right: tr.y - br.y, width: Math.abs(br.x - bl.x) };
};
const face = edges(null), tilt = edges([1, 0, 1]), tilt2 = edges([0.4, 0, 1]);
check('P5 facing plate: equal edges', Math.abs(face.left / face.right - 1) < 1e-9);
check('P5 velocity-aligned plate: unequal edges (perspective, not an in-plane turn)', Math.abs(tilt.left / tilt.right - 1) > 0.1, `${tilt.left / tilt.right}`);
check('P5 different velocities give different outlines', Math.abs(tilt.width - tilt2.width) > 0.02, `${tilt.width} ${tilt2.width}`);
check('P5 the posture composition is the solids own line', V.includes('mat3 totalRot = rot * spin;') && V.includes('vec3 local = totalRot * scaled;'));
check('P5 the orientation channel composes on the plate too',
  M.buildGeomVert('', { texturedPlate: true, orientChannel: true }).includes('totalRot = totalRot * kaloQuatMat3(texture2D(uOrientTex, aTexCoord));'));
check('P5 the shader flips u by the basis handedness', V.includes('if (dot(cross(totalRot[0], totalRot[1]), totalRot[2]) < 0.0) vPlateUv.x = 1.0 - vPlateUv.x;'));
const reads = (vel) => (screenOf(vel, 1, 0.5).x > screenOf(vel, 0, 0.5).x ? 'normal' : 'mirrored');
check('P5 front reads correctly without alignment', reads(null) === 'normal');
check('P5 front reads correctly with alignment', reads([0, 0, 1]) === 'normal' && reads([1, 0, 1]) === 'normal');
check('P5 back is mirrored', reads([0, 0, -1]) === 'mirrored');

// ── P6: colour ──
check('P6 the image colour follows the colour master', M.spriteImageColorReaches({ gpgpuColorMasterEnabled: true }) === true && M.spriteImageColorReaches({ gpgpuColorMasterEnabled: false }) === false);
check('P6 colour bake -> image colour; else the luminance bake over the particle colour',
  F.includes('kaloPlateColor = uColor;') && F.includes('if (uPlateColorReady) {\n        kaloPlateColor = plateTexel.rgb;')
  && F.includes('kaloPlateAlpha = uPlateColorReady ? plateTexel.a : texture2D(uPlateTex, vPlateUv.xy).r;'));
check('P6 the solids lighting reads the plate colour everywhere',
  F.includes('col = kaloPlateColor * diff + spec;') && F.includes('col = kaloPlateColor * diff + specCol;')
  && F.split('void main()')[1].replace('kaloPlateColor = uColor;', '').match(/\buColor\b/) === null);
check('P6 the shape alpha multiplies the final alpha once', F.split('gl_FragColor.a *= kaloPlateAlpha;').length === 2);
check('P6 other base geometries keep the plain colour (flag component)', F.includes('if (uPlateReady && vPlateUv.z > 0.5)'));
{
  const pbr = M.buildGeomFrag('', { texturedPlate: true, pbr: true });
  check('P6 the PBR base colour takes the image colour', pbr.includes('kaloPlatePbrBase = plateTexel.rgb;') && pbr.includes('kaloPbrShadeM(N, worldPos, kaloPlatePbrBase,'));
  const user = M.buildGeomFrag('    col *= 0.5;', { texturedPlate: true });
  const userMap = M.buildGeomFrag('    col *= 0.5;', { texturedPlate: true, opacityMap: true });
  check('P6 a custom fragment snippet still splices, before the output',
    [user, userMap].every((t) => t.includes('col *= 0.5;') && t.indexOf('col *= 0.5;') < t.indexOf('gl_FragColor = vec4') && t.includes('gl_FragColor.a *= kaloPlateAlpha;')));
}

// ── W: wiring ──
{
  const plan = M.getGpgpuRenderOutputPlan(cfg({ gpgpuGeomMode: 'quad' }));
  check('W the plate routes to the instanced solids draw', plan.instancedSolids === true && plan.pointSprites === false);
  const base = cfg({ gpgpuGeomMode: 'quad' });
  const round = M.parseSpeciesSet(JSON.stringify({ baseMode: 'quad', species: M.speciesSetFromConfig(base).entries }));
  check('W a species set made from the plate keeps it', M.resolveSpeciesMode(round, 0) === 'quad' && M.resolveSpeciesMode(round, 1) === 'quad');
  check('W a plate zone in a species set turns the variant on',
    M.texturedPlateActive(cfg({ gpgpuGeomMode: 'cube', gpgpuSpeciesSet: JSON.stringify({ baseMode: 'cube', species: [{ mode: 'quad' }] }) })) === true);
  const vis = src('components/gpgpuVisualUpdates.ts');
  check('W the supply uses the shared image key and the sprite colour rule',
    vis.includes('const plateState = getSpriteImageTexture(config.gpgpuSpriteImage);')
    && vis.includes('uPlateColorReady.value = spriteImageColorReaches(config) && plateState.colorReady;'));
  const ui = src('components/controlPanelGlobalDisplayGpgpuAdvancedRender.tsx');
  check('W the panel offers the type and its image picker', ui.includes("{ label: 'Textured Polygon', val: 'quad' }")
    && /gpgpuGeomMode === 'quad' && \(\s*<SpriteImageBlock config=\{config\} updateConfig=\{updateConfig\} plate \/>/.test(ui));
  const spec = M.AI_PARAM_SPECS.find((s) => s.key === 'gpgpuGeomMode');
  check('W the AI catalog lists the type', spec.values.includes('quad'));
  check('W the OBJ reader still drops UVs (untouched by this unit)',
    createHash('sha256').update(src('lib/objMorph.ts')).digest('hex') === '87c78eca1f7db08cabffb557987012fb324873e719887e84c5cb25107801fa9d'
    && createHash('sha256').update(src('lib/objMesh.ts')).digest('hex') === 'e18ab43989a87c79922860e5d898cc8ea61a0443db3ebc61e6500b6c58e73d5a');
}
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
