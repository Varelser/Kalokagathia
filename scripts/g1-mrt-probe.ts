// U3-1 gate G1 probe (2026-12-21): does the rigidFreeCapture
// variant of the velocity fragment (three r187 GLSL1
// ShaderMaterial + `layout(location = 1) out`) compile, link
// and draw into a three r187 two-output render target
// (WebGLRenderTarget count: 2)? Driven by
// scripts/verify-shaders.mjs (G1_MRT_PROBE=1), whose init
// script counts every compile / link in the page.
// Not product wiring: nothing here is imported by the app.
import * as THREE from 'three';
import { buildVelocityFragment } from '../components/gpgpuShaderSimulationVelocity';
import { createVelSimMaterial, velocityVariantOptions } from '../components/useGpgpuSimulationAssets';
import { SIM_VERT } from '../components/gpgpuShaderSimulationShared';
import { DEFAULT_CONFIG } from '../lib/appStateConfigDefaults';

type CaseResult = { name: string; ok: boolean; notes: string[]; data?: unknown };

const TEX = 4;
const N = TEX * TEX;
const BODY_C = [0, 0, 0];
const BODY_R = 1;
const BOUNCE = 0.5;
const PREFILL = 0.7;

const CAPTURE_DECL = 'layout(location = 1) out highp vec4 kaloRigidCapture;\n  ';
const CAPTURE_INIT = '\n    kaloRigidCapture = vec4(0.0);';
const CAPTURE_WRITE = '      kaloRigidCapture = vec4(vel, 1.0);\n';
const REFLECT_LINE = 'if (vn < 0.0) vel -= n * vn * (1.0 + uRigidFreeBounce);';

const countOf = (s: string, sub: string) => s.split(sub).length - 1;

function floatTex(w: number, h: number, data: Float32Array): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

function makeTarget(count: number): THREE.WebGLRenderTarget {
  // makeRT form (useGpgpuRuntime.ts) + count.
  return new THREE.WebGLRenderTarget(TEX, TEX, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
    depthBuffer: false,
    stencilBuffer: false,
    count,
  });
}

// Particle i: x from -2 to 1.75 on a line through the body
// centre; velocity points toward the centre.
const posData = new Float32Array(N * 4);
const velData = new Float32Array(N * 4);
for (let i = 0; i < N; i += 1) {
  const x = -2 + i * 0.25;
  posData.set([x, 0.05, 0, 0.5], i * 4);
  velData.set([x === 0 ? 0.3 : -Math.sign(x) * 0.5, 0.1, 0.02, 0], i * 4);
}
const bodyData = new Float32Array(256 * 4 * 4); // rows: 0 sphere, 1 quat, 2 vel, 3 ang
bodyData.set([BODY_C[0], BODY_C[1], BODY_C[2], BODY_R], 0);
bodyData.set([0, 0, 0, 1], 256 * 4); // identity quat for body 0

const posTex = floatTex(TEX, TEX, posData);
const velTex = floatTex(TEX, TEX, velData);
const bodyTex = floatTex(256, 4, bodyData);
const cellTex = floatTex(TEX, TEX, new Float32Array(N * 4));

const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas });
renderer.setSize(16, 16);
renderer.autoClear = false;
const gl = renderer.getContext() as WebGL2RenderingContext;
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const scene = new THREE.Scene();
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
scene.add(quad);

function draw(mat: THREE.ShaderMaterial, rt: THREE.WebGLRenderTarget): { out: Float32Array[]; glError: number; programOk: boolean } {
  quad.material = mat;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(new THREE.Color(PREFILL, PREFILL, PREFILL), PREFILL);
  renderer.clear(true, false, false);
  renderer.render(scene, camera);
  const glError = gl.getError();
  const out: Float32Array[] = [];
  for (let k = 0; k < rt.textures.length; k += 1) {
    const buf = new Float32Array(N * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, TEX, TEX, buf, undefined, k);
    out.push(buf);
  }
  renderer.setRenderTarget(null);
  const props = (renderer.properties.get(mat) as { currentProgram?: { diagnostics?: { runnable: boolean } } });
  const programOk = props.currentProgram ? (props.currentProgram.diagnostics ? props.currentProgram.diagnostics.runnable : true) : false;
  return { out, glError, programOk };
}

function setRigidUniforms(mat: THREE.ShaderMaterial, fraction: number): void {
  const u = mat.uniforms;
  const set = (k: string, v: unknown) => { if (u[k]) u[k].value = v; else u[k] = { value: v }; };
  set('uPosTex', posTex);
  set('uVelTex', velTex);
  set('uRigidEnabled', true);
  set('uRigidFreeEnabled', true);
  set('uRigidFreeFraction', fraction);
  set('uRigidBodyCount', 1);
  set('uRigidFreeBounce', BOUNCE);
  set('uRigidBodyTex', bodyTex);
  set('uRigidCellTex', cellTex);
}

// TS replica of the GLSL reflection (MainTail VEL_FRAG_TAIL_RIGID_FREE), one body.
function reflectCpu(p: number[], v0: number[]): number[] {
  const d = [p[0] - BODY_C[0], p[1] - BODY_C[1], p[2] - BODY_C[2]];
  const dist = Math.hypot(d[0], d[1], d[2]);
  const v = [...v0];
  if (dist < BODY_R && dist > 0.000001) {
    const n = d.map((c) => c / dist);
    const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    if (vn < 0) for (let k = 0; k < 3; k += 1) v[k] -= n[k] * vn * (1 + BOUNCE);
  }
  return v;
}

const results: CaseResult[] = [];
const cfgRigid = { ...DEFAULT_CONFIG, gpgpuEnabled: true, gpgpuRigidEnabled: true, gpgpuRigidFreeEnabled: true } as typeof DEFAULT_CONFIG;
const cfgFreeOnly = { ...DEFAULT_CONFIG, gpgpuEnabled: true, gpgpuRigidEnabled: false, gpgpuRigidFreeEnabled: true } as typeof DEFAULT_CONFIG;

function variantPair(cfg: typeof DEFAULT_CONFIG, extra: Record<string, boolean> = {}) {
  const base = { ...velocityVariantOptions(cfg, TEX), ...extra };
  const off = buildVelocityFragment('', undefined, base);
  const on = buildVelocityFragment('', undefined, { ...base, rigidFreeCapture: true } as typeof base);
  return { base, off, on };
}

function stringCase(name: string, off: string, on: string): CaseResult {
  const notes: string[] = [];
  const stripped = on.replace(CAPTURE_DECL, '').replace(CAPTURE_INIT, '').replace(CAPTURE_WRITE, '');
  const checks: Array<[string, boolean]> = [
    ['decl x1', countOf(on, 'layout(location = 1) out highp vec4 kaloRigidCapture;') === 1],
    ['init x1', countOf(on, 'kaloRigidCapture = vec4(0.0);') === 1],
    ['capture write x1', countOf(on, 'kaloRigidCapture = vec4(vel, 1.0);') === 1],
    ['reflection line count equal', countOf(on, REFLECT_LINE) === countOf(off, REFLECT_LINE) && countOf(on, REFLECT_LINE) === 1],
    ['ON minus capture === OFF', stripped === off],
    ['OFF has no capture', !off.includes('kaloRigidCapture')],
    ['decl precedes main', on.indexOf('kaloRigidCapture;') < on.indexOf('void main() {')],
  ];
  for (const [k, v] of checks) notes.push(`${v ? 'ok' : 'NG'} ${k}`);
  return { name, ok: checks.every(([, v]) => v), notes, data: { onLen: on.length, offLen: off.length } };
}

function minimalCase(): CaseResult {
  const notes: string[] = [];
  const mat = new THREE.ShaderMaterial({
    vertexShader: SIM_VERT,
    fragmentShader: `
  precision highp float;
  varying vec2 vUv;
  layout(location = 1) out highp vec4 kaloRigidCapture;
  void main() {
    kaloRigidCapture = vec4(0.0);
    gl_FragColor = vec4(vUv, 1.0, 1.0);
    kaloRigidCapture = vec4(vUv * 2.0, 3.0, 4.0);
  }`,
  });
  const rt = makeTarget(2);
  const r = draw(mat, rt);
  let bad = 0;
  for (let i = 0; i < N; i += 1) {
    const u = ((i % TEX) + 0.5) / TEX;
    const v = (Math.floor(i / TEX) + 0.5) / TEX;
    const o0 = r.out[0].subarray(i * 4, i * 4 + 4);
    const o1 = r.out[1].subarray(i * 4, i * 4 + 4);
    const exp0 = [u, v, 1, 1];
    const exp1 = [u * 2, v * 2, 3, 4];
    for (let k = 0; k < 4; k += 1) if (Math.abs(o0[k] - exp0[k]) > 1e-6 || Math.abs(o1[k] - exp1[k]) > 1e-6) bad += 1;
  }
  notes.push(`attachments=${rt.textures.length} glError=${r.glError} programOk=${r.programOk} mismatches=${bad}`);
  notes.push(`texel0 out0=${Array.from(r.out[0].subarray(0, 4)).join(',')} out1=${Array.from(r.out[1].subarray(0, 4)).join(',')}`);
  rt.dispose();
  return { name: 'minimal GLSL1 + location 1 -> count:2', ok: r.glError === 0 && r.programOk && bad === 0, notes };
}

function velocityCase(name: string, cfg: typeof DEFAULT_CONFIG, fraction: number, extra: Record<string, boolean> = {}, expectAllMarked = false, checkReflect = true): CaseResult {
  const notes: string[] = [];
  const { base, off, on } = variantPair(cfg, extra);
  notes.push(`options on: ${Object.entries(base).filter(([, v]) => v === true).map(([k]) => k).join(',')}`);
  const matOn = createVelSimMaterial(TEX, cfg);
  matOn.fragmentShader = on;
  matOn.needsUpdate = true;
  setRigidUniforms(matOn, fraction);
  const matOff = createVelSimMaterial(TEX, cfg);
  matOff.fragmentShader = off;
  matOff.needsUpdate = true;
  setRigidUniforms(matOff, fraction);
  const rtOn = makeTarget(2);
  const rtOff = makeTarget(1);
  const rOn = draw(matOn, rtOn);
  const rOff = draw(matOff, rtOff);
  let marked = 0; let unmarked = 0; let badMark = 0; let reflectBad = 0; let reflected = 0; let unmarkedNonZero = 0; let out0Diff = 0;
  for (let i = 0; i < N; i += 1) {
    const o0 = Array.from(rOn.out[0].subarray(i * 4, i * 4 + 4));
    const o1 = Array.from(rOn.out[1].subarray(i * 4, i * 4 + 4));
    const f0 = Array.from(rOff.out[0].subarray(i * 4, i * 4 + 4));
    for (let k = 0; k < 4; k += 1) if (!Object.is(o0[k], f0[k])) out0Diff += 1;
    if (o1[3] === 1) {
      marked += 1;
      const p = Array.from(posData.subarray(i * 4, i * 4 + 3));
      const exp = reflectCpu(p, o1.slice(0, 3));
      if (exp.some((c, k) => c !== o1[k])) reflected += 1;
      if (exp.some((c, k) => Math.abs(c - o0[k]) > 1e-5 * Math.max(1, Math.abs(c)))) reflectBad += 1;
    } else if (o1[3] === 0) {
      unmarked += 1;
      if (o1[0] !== 0 || o1[1] !== 0 || o1[2] !== 0) unmarkedNonZero += 1;
    } else {
      badMark += 1;
    }
  }
  notes.push(`ON: attachments=${rtOn.textures.length} glError=${rOn.glError} programOk=${rOn.programOk}`);
  notes.push(`OFF: attachments=${rtOff.textures.length} glError=${rOff.glError} programOk=${rOff.programOk}`);
  notes.push(`marks: 1=${marked} 0=${unmarked} other(prefill/undefined)=${badMark}; unmarked with non-zero v0=${unmarkedNonZero}`);
  notes.push(`reflection: particles reflected=${reflected}, out0 vs CPU(reflect(v0)) mismatches=${reflectBad}`);
  notes.push(`out0 ON vs OFF (bitwise, Object.is per channel) differing channels=${out0Diff}`);
  const sample = [6, 8, 0].map((i) => `#${i} pos.x=${posData[i * 4]} out0=${Array.from(rOn.out[0].subarray(i * 4, i * 4 + 4)).map((x) => x.toFixed(4)).join(',')} out1=${Array.from(rOn.out[1].subarray(i * 4, i * 4 + 4)).map((x) => x.toFixed(4)).join(',')}`);
  notes.push(...sample);
  rtOn.dispose(); rtOff.dispose(); matOn.dispose(); matOff.dispose();
  const ok = rOn.glError === 0 && rOff.glError === 0 && rOn.programOk && rOff.programOk
    && badMark === 0 && unmarkedNonZero === 0 && (checkReflect ? reflectBad === 0 : true) && out0Diff === 0
    && (expectAllMarked ? marked === N : true);
  return { name, ok, notes, data: { marked, unmarked, reflected } };
}

const CASES: Record<string, () => CaseResult | CaseResult[]> = {
  env: () => ({ name: 'environment', ok: true, notes: [`three r${THREE.REVISION}; EXT_color_buffer_float=${!!gl.getExtension('EXT_color_buffer_float')}; MAX_DRAW_BUFFERS=${gl.getParameter(gl.MAX_DRAW_BUFFERS)}; MAX_COLOR_ATTACHMENTS=${gl.getParameter(gl.MAX_COLOR_ATTACHMENTS)}; MAX_TEXTURE_IMAGE_UNITS=${gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)}; renderer=${gl.getParameter(gl.RENDERER)}; unmasked=${(() => { const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'n/a'; })()}; version=${gl.getParameter(gl.VERSION)}`] }),
  strings: () => {
    const pairA = variantPair(cfgRigid);
    const pairB = variantPair(cfgFreeOnly);
    const pairC = variantPair(cfgRigid, SPLICES);
    return [
      stringCase('strings: rigid + free (cell sampler stands)', pairA.off, pairA.on),
      stringCase('strings: free only (B-REM-7 returned stub)', pairB.off, pairB.on),
      stringCase('strings: rigid + free + tail splices + crowdBehavior anchor', pairC.off, pairC.on),
    ];
  },
  minimal: () => minimalCase(),
  allFree: () => velocityCase('draw: rigid + free, all free (fraction 2)', cfgRigid, 2.0, {}, true),
  mixed: () => velocityCase('draw: rigid + free, mixed (fraction 0.5)', cfgRigid, 0.5),
  stub: () => velocityCase('draw: free only stub, all free (fraction 2)', cfgFreeOnly, 2.0, {}, true),
  splices: () => velocityCase('draw: rigid + free + tail splices + crowdBehavior', cfgRigid, 2.0, SPLICES, true, false),
};
const SPLICES = { targetSpeed: true, domainFloor: true, crowdBehavior: true };

async function run(): Promise<void> {
  const want = (new URLSearchParams(location.search).get('cases') ?? Object.keys(CASES).join(',')).split(',');
  for (const id of want) {
    const fn = CASES[id];
    if (!fn) { results.push({ name: `unknown case ${id}`, ok: false, notes: [] }); continue; }
    const t0 = performance.now();
    try {
      const r = fn();
      const list = Array.isArray(r) ? r : [r];
      for (const x of list) { x.notes.push(`elapsed ${(performance.now() - t0).toFixed(0)} ms (case ${id})`); results.push(x); }
    } catch (e) {
      results.push({ name: `exception in ${id}`, ok: false, notes: [String((e as Error)?.stack ?? e).slice(0, 800)] });
    }
    console.log(`[g1] case ${id} done in ${(performance.now() - t0).toFixed(0)} ms`);
    await new Promise((r) => setTimeout(r, 0));
  }
}

setTimeout(() => {
  run().catch((e) => {
    results.push({ name: 'exception', ok: false, notes: [String((e as Error)?.stack ?? e).slice(0, 800)] });
  }).finally(() => {
    (window as unknown as { __g1: unknown }).__g1 = { ok: results.length > 0 && results.every((r) => r.ok), results };
    (window as unknown as { __g1Done: boolean }).__g1Done = true;
    document.getElementById('out')!.textContent = JSON.stringify(results, null, 2);
  });
}, 0);
