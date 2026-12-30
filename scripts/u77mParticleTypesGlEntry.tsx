// Browser side of scripts/run-u77m-particle-types-gl.mjs.
import { createRoot } from 'react-dom/client';
import * as THREE from 'three';
import { Canvas } from '@react-three/fiber';
import type { ParticleConfig } from '../types';
import { DEFAULT_CONFIG } from '../lib/appStateConfig';
import { getSpriteImageTexture } from '../lib/spriteImageTexture';
import { buildDrawFrag, buildDrawVert, buildGeomFrag, buildGeomVert } from '../components/gpgpuShaders';
import { buildGeomBaseGeometry, fillInstancedFromBase } from '../components/useGpgpuMeshAssets';
import { buildStreakletLayout } from '../lib/gpgpuParticleType';
import { buildStreakletDrawGeometry } from '../lib/gpgpuParticleTypeGeometry';
import { GpgpuSystem } from '../components/sceneGpgpuSystem';

const W = 512;
type Vec3 = [number, number, number];
const MARKS: Record<string, Vec3> = { TL: [255, 0, 0], TR: [0, 255, 0], BL: [0, 0, 255], BR: [255, 255, 0] };
const FILL: Vec3 = [200, 120, 60];

// 64px image: an 8px mark in each corner (nearest point to the
// centre at 0.53 of the width, outside the sprite's 0.5 circle).
function markImage(): string {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const put = (col: Vec3, a: number, b: number, s: number) => { x.fillStyle = `rgb(${col.join(',')})`; x.fillRect(a, b, s, s); };
  put(FILL, 0, 0, 64);
  put(MARKS.TL, 0, 0, 8); put(MARKS.TR, 56, 0, 8); put(MARKS.BL, 0, 56, 8); put(MARKS.BR, 56, 56, 8);
  return c.toDataURL('image/png');
}
async function loadImage(src: string) {
  for (let i = 0; i < 200; i++) {
    const s = getSpriteImageTexture(src);
    if (s.ready && s.colorReady) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('image not ready');
}
const dataTex = (v: Vec3) => {
  const t = new THREE.DataTexture(new Float32Array([...v, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};

type Px = { data: Uint8Array };
const at = (_p: Px, x: number, y: number) => (y * W + x) * 4; // y up
const litAt = (p: Px, i: number) => p.data[i] + p.data[i + 1] + p.data[i + 2] > 12;
function box(p: Px) {
  let x0 = W, x1 = -1, y0 = W, y1 = -1, lit = 0;
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) if (litAt(p, at(p, x, y))) {
    lit++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { x0, x1, y0, y1, lit, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
// A mark pixel: its strong channels far above its weak ones.
function marks(p: Px) {
  const n: Record<string, number> = { TL: 0, TR: 0, BL: 0, BR: 0 };
  const c: Record<string, [number, number]> = { TL: [0, 0], TR: [0, 0], BL: [0, 0], BR: [0, 0] };
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const i = at(p, x, y);
    const [r, g, b] = [p.data[i], p.data[i + 1], p.data[i + 2]];
    // Relative, because the unlit back is at 0.3 brightness.
    const weak = (v: number, strong: number) => strong > 50 && v < 0.35 * strong;
    const k = weak(g, r) && weak(b, r) ? 'TL' : weak(r, g) && weak(b, g) ? 'TR' : weak(r, b) && weak(g, b) ? 'BL'
      : Math.abs(r - g) < 12 && weak(b, r) ? 'BR' : null;
    if (k) { n[k]++; c[k][0] += x; c[k][1] += y; }
  }
  for (const k of Object.keys(c)) if (n[k]) c[k] = [Math.round(c[k][0] / n[k]), Math.round(c[k][1] / n[k])];
  return { n, c };
}
function blobs(p: Px): number {
  const seen = new Uint8Array(W * W);
  let count = 0;
  for (let s = 0; s < W * W; s++) {
    if (seen[s] || !litAt(p, s * 4)) continue;
    count++;
    const q = [s]; seen[s] = 1;
    while (q.length) {
      const c = q.pop()!; const cx = c % W, cy = (c / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= W) continue;
        const n = ny * W + nx;
        if (!seen[n] && litAt(p, n * 4)) { seen[n] = 1; q.push(n); }
      }
    }
  }
  return count;
}

async function shaderCases() {
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setSize(W, W, false);
  const shaderErrors: string[] = [];
  renderer.debug.onShaderError = (gl, prog, vs, fs) => {
    shaderErrors.push(`${gl.getShaderInfoLog(vs) ?? ''} ${gl.getShaderInfoLog(fs) ?? ''} ${gl.getProgramInfoLog(prog) ?? ''}`.trim());
  };
  const ctx = renderer.getContext();
  const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
  const target = new THREE.WebGLRenderTarget(W, W);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
  camera.position.set(0, 0, 3);
  camera.updateMatrixWorld(true);
  const images: Record<string, string> = {};
  const draw = (obj: THREE.Object3D, name?: string): Px => {
    const scene = new THREE.Scene();
    obj.frustumCulled = false;
    scene.add(obj);
    renderer.setRenderTarget(target);
    renderer.setClearColor(0, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const data = new Uint8Array(W * W * 4);
    renderer.readRenderTargetPixels(target, 0, 0, W, W, data);
    if (name) {
      const c = document.createElement('canvas'); c.width = c.height = W;
      const x = c.getContext('2d')!; const im = x.createImageData(W, W);
      for (let y = 0; y < W; y++) for (let i = 0; i < W * 4; i++) im.data[(W - 1 - y) * W * 4 + i] = i % 4 === 3 ? 255 : data[y * W * 4 + i];
      x.putImageData(im, 0, 0);
      images[name] = c.toDataURL('image/png');
    }
    return { data };
  };
  const img = await loadImage(markImage());

  const uniformsFrom = (src: string, over: Record<string, unknown>) => {
    const u: Record<string, { value: unknown }> = {};
    for (const m of src.matchAll(/uniform\s+(\w+)\s+(\w+)(\[(\d+)\])?\s*;/g)) {
      const [, type, name, , len] = m;
      const zero = type === 'bool' ? false : type === 'float' || type === 'int' ? 0
        : type === 'vec2' ? new THREE.Vector2() : type === 'vec3' ? new THREE.Vector3()
          : type === 'vec4' ? new THREE.Vector4() : type === 'mat4' ? new THREE.Matrix4() : null;
      u[name] = { value: len ? Array.from({ length: Number(len) }, () => zero) : zero };
    }
    for (const [k, v] of Object.entries(over)) u[k] = { value: v };
    return u;
  };
  const raw = { blending: THREE.NoBlending, depthTest: false, depthWrite: false, side: THREE.DoubleSide };
  const solid = (mode: 'quad' | 'cube', vel: Vec3 | null, master: boolean, opts = {}, edit = (t: string) => t) => {
    const v = buildGeomVert('', { texturedPlate: true, ...opts });
    const f = edit(buildGeomFrag('', { texturedPlate: true, ...opts }));
    const mat = new THREE.ShaderMaterial({
      ...raw, vertexShader: v, fragmentShader: f,
      uniforms: uniformsFrom(v + f, {
        uPosTex: dataTex([0, 0, 0]), uVelTex: dataTex(vel ?? [0, 0, 0]), uGeomScale: 1.6, uVelocityAlign: vel ? 1 : 0,
        uColor: new THREE.Color(1, 1, 1), uOpacity: 1, uRoughness: 1, uMetalness: 0, uAgeMax: 1,
        uPlateTex: img.texture, uPlateReady: true, uPlateColorTex: img.colorTexture, uPlateColorReady: master,
      }),
    });
    (mat.defaultAttributeValues as Record<string, number[]>).aPlateUv = [0, 0, 0];
    const geo = new THREE.InstancedBufferGeometry();
    fillInstancedFromBase(geo, buildGeomBaseGeometry(mode, ''), new Float32Array([0.5, 0.5]));
    return new THREE.Mesh(geo, mat);
  };
  const gridGeo = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    g.setAttribute('aTexCoord', new THREE.BufferAttribute(new Float32Array([0.5, 0.5]), 2));
    return g;
  };
  const pointObj = (geo: THREE.BufferGeometry, opts: object, over: Record<string, unknown>) => {
    const v = buildDrawVert(opts), f = buildDrawFrag(opts);
    return new THREE.Points(geo, new THREE.ShaderMaterial({
      ...raw, vertexShader: v, fragmentShader: f,
      uniforms: uniformsFrom(v + f, {
        uPosTex: dataTex([0, 0, 0]), uVelTex: dataTex([0, 0, 0]), uColor: new THREE.Color(1, 1, 1), uOpacity: 1,
        uAgeMax: 1, uSpriteSheetCols: 1, uSpriteSheetRows: 1, uGradImageScale: 1, uTexSizeF: 1,
        uViewportSizePx: new THREE.Vector2(W, W), ...over,
      }),
    }));
  };

  // T4
  const facing = draw(solid('quad', null, true), 'plate-facing-master-on');
  const spriteOver = { uSize: 75, uSpriteImageTex: img.texture, uSpriteImageReady: true, uSpriteImageColorTex: img.colorTexture, uSpriteImageColorReady: true };
  const sprite = draw(pointObj(gridGeo(), { spriteColor: true }, spriteOver), 'sprite-master-on');
  const spriteRot = draw(pointObj(gridGeo(), { spriteColor: true }, { ...spriteOver, uSpriteRotInitial: 0.6 }), 'sprite-rotated');
  const pm = marks(facing), sm = marks(sprite);
  const mid = W / 2;
  const plateCornersInPlace = pm.c.TL[0] < mid && pm.c.TL[1] > mid && pm.c.TR[0] > mid && pm.c.TR[1] > mid
    && pm.c.BL[0] < mid && pm.c.BL[1] < mid && pm.c.BR[0] > mid && pm.c.BR[1] < mid;

  // T5: outline versus an independent CPU projection. The plate
  // spans the two axes of lookRot(dir) (right = dir x up, up).
  const outline = (vel: Vec3 | null, p: Px) => {
    const dir = new THREE.Vector3(...(vel ?? [0, 0, 1])).normalize();
    const right = vel ? new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize() : new THREE.Vector3(1, 0, 0);
    const up = vel ? new THREE.Vector3().crossVectors(right, dir) : new THREE.Vector3(0, 1, 0);
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const q = right.clone().multiplyScalar(a * 0.8).addScaledVector(up, b * 0.8).project(camera);
      return [(q.x + 1) * W / 2, (q.y + 1) * W / 2];
    });
    const b = box(p);
    const col = (x: number) => { let lo = W, hi = -1; for (let y = 0; y < W; y++) if (litAt(p, at(p, x, y))) { lo = Math.min(lo, y); hi = Math.max(hi, y); } return [lo, hi]; };
    const inset = 3;
    const L = col(b.x0 + inset), R = col(b.x1 - inset);
    const sorted = [...pts].sort((m, n) => m[0] - n[0]);
    const edge = (two: number[][]) => two.map((q) => q[1]).sort((m, n) => m - n);
    const eL = edge(sorted.slice(0, 2)), eR = edge(sorted.slice(2));
    const flat = Math.abs(sorted[0][0] - sorted[1][0]) < 1 && Math.abs(sorted[2][0] - sorted[3][0]) < 1;
    const errs = [b.x0 - sorted[0][0], b.x1 + 1 - sorted[3][0], ...(flat ? [L[0] - eL[0], L[1] + 1 - eL[1], R[0] - eR[0], R[1] + 1 - eR[1]] : [])];
    return { width: b.width, height: b.height, edgeRatio: (L[1] - L[0] + 1) / (R[1] - R[0] + 1), maxCornerErrorPx: Math.max(...errs.map(Math.abs)), flat, marks: marks(p).n };
  };
  const v1: Vec3 = [1, 0, 1], v2: Vec3 = [0.4, 0, 1];
  const aligned = outline(v1, draw(solid('quad', v1, true), 'plate-aligned-45deg'));
  const aligned2 = outline(v2, draw(solid('quad', v2, true), 'plate-aligned-22deg'));
  draw(solid('quad', [0.7, 0.5, 0.6], true), 'plate-aligned-oblique');

  // T6: one fill pixel against the shading formula on the CPU
  // (N = +Z, L = normalize(0.5, 1, 0.8), H = normalize(L + V)).
  const L3 = new THREE.Vector3(0.5, 1, 0.8).normalize();
  const diff = Math.max(0, L3.z) * 0.7 + 0.3;
  const spec = Math.pow(L3.clone().add(new THREE.Vector3(0, 0, 1)).normalize().z, 24) * 0.35;
  const luma = Math.floor(0.2126 * FILL[0] + 0.7152 * FILL[1] + 0.0722 * FILL[2]);
  const shade = (rgb: number[]) => [...rgb.map((c) => Math.round(Math.min(1, (c / 255) * diff + spec) * 255)), luma];
  const pixel = (p: Px) => Array.from(p.data.slice(at(p, mid, mid), at(p, mid, mid) + 4));
  const cmp = (p: Px, expected: number[]) => { const drawn = pixel(p); return { drawn, expected, maxError: Math.max(...drawn.map((v, i) => Math.abs(v - expected[i]))) }; };
  const off = draw(solid('quad', null, false), 'plate-facing-master-off');

  // TB
  const side = (p: Px) => { const m = marks(p); return !m.n.TL || !m.n.TR ? 'marks missing' : m.c.TL[0] < m.c.TR[0] && m.c.TL[1] > m.c.BL[1] ? 'normal' : m.c.TL[0] > m.c.TR[0] && m.c.TL[1] > m.c.BL[1] ? 'mirrored' : 'other'; };
  const orientation = {
    frontPlain: side(facing),
    frontAligned: side(draw(solid('quad', [0, 0, 1], true), 'plate-front-aligned')),
    backAligned: side(draw(solid('quad', [0, 0, -1], true), 'plate-back-aligned')),
  };
  const cube = pixel(draw(solid('cube', null, true)));
  const cubeUnaffected = cube[0] === cube[1] && cube[1] === cube[2] && cube[3] === 255;

  // TC
  const bits = (names: string[], n: number) => Object.fromEntries(names.map((k, i) => [k, !!(n & (1 << i))]));
  const solidNames = ['vellumCrack', 'shadowMap', 'opacityMap', 'pbr', 'groupMaterials', 'spinChannel', 'orientChannel', 'ageFreeRotation'];
  const plateErrors: string[] = [];
  let plateCount = 0;
  // Fragment options in full (32); each vertex-only option alone and all together.
  const sets = [...Array.from({ length: 32 }, (_, n) => n), 32, 64, 128, 255];
  // The stock group-materials fragment declares kaloGmOpacity
  // twice, with or without the plate (recorded below), so the
  // plate is also compiled with that one duplicate removed.
  const dup = 'float kaloGmOpacity;\n';
  const once = (t: string) => { const a = t.indexOf(dup); return a < 0 ? t : t.slice(0, a + dup.length) + t.slice(a + dup.length).replace(dup, ''); };
  const failsWith = (opts: object, edit?: (t: string) => string) => {
    shaderErrors.length = 0;
    const m = solid('quad', null, true, opts, edit); draw(m); (m.material as THREE.Material).dispose();
    return shaderErrors[0] ?? null;
  };
  const stockGroupMaterialsError = failsWith({ texturedPlate: false, groupMaterials: true });
  for (const n of sets) {
    const opts = bits(solidNames, n); plateCount++;
    const e = failsWith(opts, opts.groupMaterials ? once : undefined);
    if (e) plateErrors.push(`${JSON.stringify(opts)}: ${e}`);
  }
  const ptNames = ['vellumCrack', 'layerMat', 'clusterColor', 'shadowMap', 'groupDisplay', 'lightUnits', 'spinChannel', 'ageFreeSize', 'groupMaterials', 'noSeedVarying', 'noLightShadowVaryings', 'noAgeVaryings', 'noSpeedFetch', 'pointCloudAtlas', 'oitAccum', 'spriteColor'];
  const streakletErrors: string[] = [];
  let streakletCount = 0;
  for (const set of [[], ...ptNames.map((k) => [k]), ['noSeedVarying', 'noLightShadowVaryings', 'noAgeVaryings', 'noSpeedFetch'], ['oitAccum', 'spriteColor', 'groupMaterials', 'shadowMap']]) {
    const opts = Object.fromEntries(set.map((k) => [k, true]));
    // A set that already fails without the streaklet option is
    // not a legal combination of the stock builder.
    shaderErrors.length = 0; draw(pointObj(gridGeo(), opts, { uSize: 5 }));
    if (shaderErrors.length) continue;
    draw(pointObj(buildStreakletDrawGeometry(gridGeo(), 4, 1), { ...opts, streaklet: true }, { uSize: 5, uStreakletSize: 4 })); streakletCount++;
    if (shaderErrors.length) streakletErrors.push(`${set.join('+')}: ${shaderErrors[0]}`);
  }
  if (streakletCount < 19) streakletErrors.push(`only ${streakletCount} of 19 option sets were legal without the streaklet`);

  // S7: uSize 5 at this distance -> x4 attenuation -> 20 px, size 4 -> D = 80 px.
  const D = 80;
  const streak = (count: number, seed: number, name?: string) => draw(pointObj(
    buildStreakletDrawGeometry(gridGeo(), count, seed), { streaklet: true }, { uSize: 5, uStreakletSize: 4, uPointShape: 1 }), name);
  // A seed whose dots do not touch each other, so blobs = dots.
  const clear = (count: number, seed: number) => {
    const t = buildStreakletLayout(count, seed);
    for (let a = 0; a <= count; a++) for (let b = a + 1; b <= count; b++) {
      if (Math.hypot(t[a * 3] - t[b * 3], t[a * 3 + 1] - t[b * 3 + 1]) * D < (t[a * 3 + 2] + t[b * 3 + 2]) * D / 2 + 3) return false;
    }
    return true;
  };
  let seed = 0; while (!clear(12, seed)) seed++;
  let other = seed + 1; while (!clear(12, other)) other++;
  const counts = [0, 5, 12].map((count) => {
    const p = streak(count, seed, `streaklet-count-${count}`);
    const t = buildStreakletLayout(count, seed);
    let missing = 0;
    for (let i = 0; i <= count; i++) if (!litAt(p, at(p, Math.round(mid + t[i * 3] * D), Math.round(mid + t[i * 3 + 1] * D)))) missing++;
    return { count, blobs: blobs(p), missing };
  });
  const diffPx = (a: Px, b: Px) => { let n = 0; for (let i = 0; i < W * W; i++) if (litAt(a, i * 4) !== litAt(b, i * 4)) n++; return n; };
  const streaklet = {
    seed, other, counts,
    seedDiffPx: diffPx(streak(12, seed), streak(12, other, 'streaklet-other-seed')),
    sameSeedDiffPx: diffPx(streak(12, seed), streak(12, seed)),
  };
  const result = {
    renderer: dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown', images,
    plateMarks: pm.n, plateCentroids: pm.c, plateCornersInPlace, spriteMarks: sm.n, spriteLit: box(sprite).lit, spriteBox: box(sprite), spriteRotated: box(spriteRot),
    facing: outline(null, facing), aligned, aligned2,
    colorOn: cmp(facing, shade(FILL)), colorOff: cmp(off, shade([255, 255, 255])),
    orientation, cubeUnaffected, variants: { stockGroupMaterialsError, plateCount, plateErrors, streakletCount, streakletErrors }, streaklet,
  };
  renderer.dispose();
  return result;
}

async function systemCases() {
  const image = markImage();
  const base = {
    ...DEFAULT_CONFIG, gpgpuEnabled: true, gpgpuCount: 64, gpgpuSize: 2, gpgpuColor: '#ffffff', gpgpuOpacity: 1,
    gpgpuBlendMode: 'normal', autoLod: false, gpgpuGeomScale: 6,
  } as unknown as ParticleConfig;
  const root = createRoot(document.getElementById('root')!);
  const audioRef = { current: { bass: 0, treble: 0, pulse: 0 } };
  const render = (config: ParticleConfig) => root.render(
    <Canvas camera={{ position: [0, 0, 420], fov: 50, near: 1, far: 5000 }} dpr={1} gl={{ preserveDrawingBuffer: true, antialias: false }}
      onCreated={({ gl }) => { gl.setClearColor(0, 1); }}>
      <GpgpuSystem audioRef={audioRef} config={config} isPlaying />
    </Canvas>,
  );
  const frames = (n: number) => new Promise<void>((done) => { const f = () => (n-- <= 0 ? done() : requestAnimationFrame(f)); f(); });
  const images: Record<string, string> = {}, lit: Record<string, number> = {}, chroma: Record<string, number> = {};
  const shot = async (name: string, over: object) => {
    render({ ...base, ...over } as ParticleConfig);
    await frames(25);
    const src = document.querySelector('canvas')!;
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    const x = c.getContext('2d')!; x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0, spread = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 12) n++;
      spread = Math.max(spread, Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]));
    }
    lit[name] = n; chroma[name] = spread; images[`system-${name}`] = c.toDataURL('image/png');
  };
  await shot('point', {});
  await shot('streaklet', { gpgpuGeomMode: 'streaklet' });
  await shot('streakletZero', { gpgpuGeomMode: 'streaklet', gpgpuStreakletSize: 0 });
  await shot('streakletBack', { gpgpuGeomMode: 'streaklet', gpgpuStreakletSize: 4, gpgpuStreakletCount: 16 });
  await shot('streakletOit', { gpgpuGeomMode: 'streaklet', gpgpuOitEnabled: true });
  await loadImage(image);
  const plate = { gpgpuGeomMode: 'quad', gpgpuSpriteImage: image, gpgpuGeomVelocityAlign: true };
  await shot('plateOn', { ...plate, gpgpuColorMasterEnabled: true });
  await shot('plateOff', { ...plate, gpgpuColorMasterEnabled: false });
  await shot('pointAgain', {});
  root.unmount();
  return { images, lit, chroma };
}

(window as unknown as Record<string, unknown>).u77m = { shaderCases, systemCases };
