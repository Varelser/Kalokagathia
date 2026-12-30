// run-u77m-particle-types-gl.mjs — U7-7 M stage 2 drawing
// evidence on a SOFTWARE rasteriser (headless Chromium with
// ANGLE / SwiftShader, i.e. on the CPU; not a real-GPU gate).
//
// Draws the generated shader strings and the real geometry
// builders with controlled positions / velocities, then mounts
// the real GpgpuSystem, and measures pixels:
//   T4  four corner marks: all on the plate, none on the sprite
//   T5  velocity-aligned plate changes shape in perspective
//   T6  colour master on / off: image colour / luminance
//   TB  front reads correctly, back is mirrored
//   TC  every plate / streaklet shader variant compiles
//   S7  dot count and seed layout
//   S8  size 0 draws nothing (through GpgpuSystem)
// Not part of the *.test.mjs suite: it needs a browser.
// Run: node scripts/run-u77m-particle-types-gl.mjs [outDir]
// CHROME=<path> overrides the browser executable.
import { build } from 'esbuild';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'u77m-gl-'));
mkdirSync(OUT, { recursive: true });

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(base)) return undefined;
  for (const d of readdirSync(base).filter((n) => n.startsWith('chromium_headless_shell')).sort().reverse()) {
    const p = join(base, d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
    if (existsSync(p)) return p;
  }
  return undefined;
}

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures += 1;
};

const bundle = await build({
  stdin: { contents: "import './scripts/u77mParticleTypesGlEntry.tsx';", resolveDir: ROOT, loader: 'tsx' },
  bundle: true, format: 'iife', platform: 'browser', write: false, outdir: OUT, logLevel: 'error', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}', 'import.meta.url': '"http://localhost/"' },
  loader: { '.wasm': 'empty' },
  external: ['module'],
});
const js = bundle.outputFiles.find((f) => f.path.endsWith('.js')).text;

const browser = await chromium.launch({
  executablePath: findChrome(), headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 400)); });
  await page.setContent('<body style="margin:0;background:#000"><div id="root" style="width:512px;height:512px"></div></body>');
  await page.addScriptTag({ content: js });
  const save = (name, dataUrl) => writeFileSync(join(OUT, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));

  const r = await page.evaluate(() => window.u77m.shaderCases());
  console.log(`renderer: ${r.renderer}`);
  for (const [n, d] of Object.entries(r.images)) save(n, d);
  const four = (o) => [o.TL, o.TR, o.BL, o.BR];
  const fmt = (o) => `TL ${o.TL} TR ${o.TR} BL ${o.BL} BR ${o.BR} px`;
  check('T4 plate shows all four corner marks', four(r.plateMarks).every((n) => n > 20), fmt(r.plateMarks));
  check('T4 sprite shows none of the four corner marks', four(r.spriteMarks).every((n) => n === 0) && r.spriteLit > 500, `${fmt(r.spriteMarks)}, lit ${r.spriteLit} px`);
  check('T4 each mark sits in its own corner of the plate', r.plateCornersInPlace, JSON.stringify(r.plateCentroids));
  check('T5 velocity-aligned plate: left and right edges differ in length (perspective)', Math.abs(r.aligned.edgeRatio - 1) > 0.1, `edge ratio ${r.aligned.edgeRatio.toFixed(3)}, facing plate ${r.facing.edgeRatio.toFixed(3)}`);
  check('T5 drawn edges agree with the CPU projection of the corners', r.aligned.maxCornerErrorPx <= 2.5, `max error ${r.aligned.maxCornerErrorPx.toFixed(2)} px`);
  check('T5 two velocities give two different outlines', Math.abs(r.aligned.width - r.aligned2.width) > 10, `widths ${r.aligned.width} / ${r.aligned2.width} px`);
  check('T5 all four marks stay visible on the tilted plate', four(r.aligned.marks).every((n) => n > 10), fmt(r.aligned.marks));
  check('T5 rotating the sprite keeps its outline', Math.abs(r.spriteRotated.width - r.spriteRotated.height) <= 1 && r.spriteRotated.width === r.spriteBox.width, `${r.spriteRotated.width}x${r.spriteRotated.height}, unrotated ${r.spriteBox.width}x${r.spriteBox.height}`);
  check('T6 master on: the image colour with the solids lighting', r.colorOn.maxError <= 2, `drawn ${r.colorOn.drawn} expected ${r.colorOn.expected}`);
  check('T6 master off: particle colour, luminance in alpha', r.colorOff.maxError <= 2, `drawn ${r.colorOff.drawn} expected ${r.colorOff.expected}`);
  check('T6 on and off differ', r.colorOn.drawn.join() !== r.colorOff.drawn.join());
  check('TB front reads correctly (unaligned)', r.orientation.frontPlain === 'normal', r.orientation.frontPlain);
  check('TB front reads correctly (velocity toward the camera)', r.orientation.frontAligned === 'normal', r.orientation.frontAligned);
  check('TB back is mirrored (velocity away from the camera)', r.orientation.backAligned === 'mirrored', r.orientation.backAligned);
  check('TB another base geometry in the same material keeps the plain colour', r.cubeUnaffected);
  check('TC plate shader variants compile and link', r.variants.plateErrors.length === 0, `${r.variants.plateCount} variants ${r.variants.plateErrors.slice(0, 1)}`);
  console.log(`NOTE  stock geometry fragment with groupMaterials, no plate: ${r.variants.stockGroupMaterialsError ?? 'compiles'}`);
  check('TC streaklet shader variants compile and link', r.variants.streakletErrors.length === 0, `${r.variants.streakletCount} variants ${r.variants.streakletErrors.slice(0, 1)}`);
  for (const s of r.streaklet.counts) {
    check(`S7 count ${s.count}: ${s.count + 1} separate dots drawn, at the layout's positions`, s.blobs === s.count + 1 && s.missing === 0, `blobs ${s.blobs}, missing ${s.missing}`);
  }
  check('S7 another seed gives another picture', r.streaklet.seedDiffPx > 50, `${r.streaklet.seedDiffPx} px differ`);
  check('S7 the same seed gives the same picture', r.streaklet.sameSeedDiffPx === 0, `${r.streaklet.sameSeedDiffPx} px differ`);

  const s = await page.evaluate(() => window.u77m.systemCases());
  for (const [n, d] of Object.entries(s.images)) save(n, d);
  const l = s.lit;
  check('SYS point type draws', l.point > 100, `${l.point} px`);
  check('SYS streaklet draws more than the plain point', l.streaklet > l.point, `${l.streaklet} px`);
  check('S8 streaklet size 0 draws nothing', l.streakletZero === 0, `${l.streakletZero} px`);
  check('SYS streaklet comes back at size 4', l.streakletBack > l.point, `${l.streakletBack} px`);
  check('SYS streaklet with OIT on draws', l.streakletOit > 100, `${l.streakletOit} px`);
  check('SYS plate, image, master on: coloured', l.plateOn > 100 && s.chroma.plateOn > 40, `${l.plateOn} px, max channel spread ${s.chroma.plateOn}`);
  check('SYS plate, image, master off, white particles: grey', l.plateOff > 100 && s.chroma.plateOff <= 3, `${l.plateOff} px, max channel spread ${s.chroma.plateOff}`);
  check('SYS back to the point type draws', l.pointAgain > 100, `${l.pointAgain} px`);
  check('no page or GL errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  writeFileSync(join(OUT, 'gl-result.json'), JSON.stringify({ shader: { ...r, images: undefined }, system: { ...s, images: undefined }, errors }, null, 1));
} finally {
  await browser.close();
}
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
