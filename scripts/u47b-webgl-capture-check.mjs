#!/usr/bin/env node
// u47b-webgl-capture-check.mjs — U4-7b の GPU→CPU 取り出しを、ブラウザの WebGL2 で確かめる。
// 製品のアトラス用 GLSL（PYRO_GRID_COMMON の pyroCellOf）で既知の値を RGBA32F へ描き、
// 製品の capturePyroVolume で読み戻して、マスごとに一致を数える。描画は SwiftShader
// （ソフトウェア）で、実GPUの確認ではない。
//
// Run: node scripts/u47b-webgl-capture-check.mjs <Chrome の実行ファイル>

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const executablePath = process.argv[2];
if (!executablePath) {
  console.error('使い方: node scripts/u47b-webgl-capture-check.mjs <Chrome の実行ファイル>');
  process.exit(2);
}

const page = `
import * as THREE from 'three';
import { PYRO_GRID_COMMON } from './components/gpgpuShaderPyroGrid.ts';
import { capturePyroVolume } from './components/pyroVolumeCapture.ts';
import { PYRO_GRID_LAYOUTS, PYRO_GRID_RESOLUTIONS, pyroGridAtlasSize } from './lib/pyroGrid.ts';

window.runCheck = () => {
  const gl = new THREE.WebGLRenderer();
  const frag = (body) => PYRO_GRID_COMMON + 'void main() { vec3 c = pyroCellOf(vUv); gl_FragColor = ' + body + '; }';
  const results = [];
  for (const n of PYRO_GRID_RESOLUTIONS) {
    const size = pyroGridAtlasSize(n);
    const { cols, rows } = PYRO_GRID_LAYOUTS[n];
    const draw = (body) => {
      const target = new THREE.WebGLRenderTarget(size.width, size.height, {
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat, type: THREE.FloatType, depthBuffer: false,
      });
      const material = new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: frag(body), depthTest: false,
        uniforms: {
          uGridN: { value: n },
          uAtlasSize: { value: new THREE.Vector2(size.width, size.height) },
          uAtlasTiles: { value: new THREE.Vector2(cols, rows) },
          uManualTrilinear: { value: true },
        },
      });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
      gl.setRenderTarget(target);
      gl.render(scene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
      gl.setRenderTarget(null);
      return target;
    };
    const scalarA = draw('vec4(c.x + 128.0 * c.y + 16384.0 * c.z, c.x + 0.25, c.y + 0.5, 9.0)');
    const velB = draw('vec4(c.z + 0.125, -c.x, c.y * 2.0, 1.0)');
    const velA = draw('vec4(-1.0)');
    const got = capturePyroVolume(gl, {
      scalarA, velA, velB, velPingIsA: false, resolution: n,
      atlasWidth: size.width, atlasHeight: size.height, framesStepped: 1,
    }, { halfExtent: 1, timeSeconds: 0 });
    if (!got.ok) { results.push({ n, error: got.error }); continue; }
    const ch = got.value.channels;
    const at = (name, k = 0) => ch[name].components[k].values;
    let bad = 0;
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = x + n * (y + n * z);
      if (at('density')[i] !== x + 128 * y + 16384 * z || at('temperature')[i] !== x + 0.25
        || at('fuel')[i] !== y + 0.5 || at('velocity', 0)[i] !== z + 0.125
        || at('velocity', 1)[i] !== -x || at('velocity', 2)[i] !== y * 2) bad++;
    }
    results.push({ n, cells: n ** 3, bad, glError: gl.getContext().getError() });
  }
  const info = gl.getContext().getExtension('WEBGL_debug_renderer_info');
  return { renderer: info ? gl.getContext().getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown', results };
};
`;
const out = await build({
  stdin: { contents: page, resolveDir: ROOT, loader: 'ts' },
  bundle: true, format: 'iife', write: false, logLevel: 'silent',
});
const browser = await chromium.launch({
  executablePath, headless: true, timeout: 30000,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const tab = await browser.newPage();
  tab.on('console', (m) => { if (m.type() === 'error') console.log(`console: ${m.text()}`); });
  await tab.addScriptTag({ content: out.outputFiles[0].text });
  const { renderer, results } = await tab.evaluate(() => window.runCheck());
  console.log(`renderer: ${renderer}`);
  let ok = results.length > 0;
  for (const r of results) {
    const pass = !r.error && r.bad === 0 && r.glError === 0;
    ok &&= pass;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${r.n}³ ${JSON.stringify(r)}`);
  }
  process.exitCode = ok ? 0 : 1;
} finally {
  await browser.close();
}
