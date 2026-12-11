// FIX-RESTIR-FRAME-INDEX (queue #113): the shared frame index
// (lib/frameIndex.ts) must advance once per rendered frame in
// every configuration, with a single advancing owner, and every
// consumer must read the same value within a frame.
//
// Defect being fixed: the index was advanced only by the two pyro
// volume components as a feeding side effect — +2 per frame when
// both were mounted (raymarch + SVGF), different values for
// different consumers inside one frame, and frozen at 0 in any
// non-pyro configuration (the ReSTIR random stream, and the SVGF /
// TAA history-continuity checks, saw the same index forever).
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'scripts', `.fix113-bundle-${process.pid}.mjs`);
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

await build({
  stdin: {
    contents: `export { getSharedFrameIndex, setSharedFrameIndex, advanceSharedFrameIndex, resetSharedFrameIndex, resolveSharedFrameIndex } from './lib/frameIndex.ts';`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const { getSharedFrameIndex, setSharedFrameIndex, advanceSharedFrameIndex, resetSharedFrameIndex, resolveSharedFrameIndex } = await import(pathToFileURL(BUNDLE).href);
unlinkSync(BUNDLE);

// --- module semantics (unchanged supply rules) -------------------
{
  resetSharedFrameIndex();
  check('index starts at 0 after reset', getSharedFrameIndex() === 0);
  check('advance moves by exactly one', advanceSharedFrameIndex() === 1 && advanceSharedFrameIndex() === 2);
  check('resolve(null) advances the live count once per call', resolveSharedFrameIndex(null) === 3);
  check('resolve(step) adopts the step verbatim', resolveSharedFrameIndex(7) === 7 && getSharedFrameIndex() === 7);
  check('resolve(step) is idempotent for the same step (job reproducibility)',
    resolveSharedFrameIndex(7) === 7 && resolveSharedFrameIndex(7) === 7);
  check('live advance continues from the adopted step', resolveSharedFrameIndex(null) === 8);
  setSharedFrameIndex(-4);
  check('set clamps to >= 0', getSharedFrameIndex() === 0);
}

// --- the fixed frame pattern: one resolve per frame, many reads -
{
  resetSharedFrameIndex();
  let agreed = true;
  let prev = 0;
  for (let frame = 0; frame < 8; frame++) {
    resolveSharedFrameIndex(null); // the driver's one call per frame
    const reads = [getSharedFrameIndex(), getSharedFrameIndex(), getSharedFrameIndex(), getSharedFrameIndex(), getSharedFrameIndex()];
    if (!reads.every((v) => v === reads[0])) agreed = false;
    if (reads[0] !== prev + 1) agreed = false;
    prev = reads[0];
  }
  check('driver pattern: +1 per frame and all consumers agree within the frame', agreed && prev === 8);
}

// --- wiring: single advancing owner ------------------------------
{
  const driver = read('components/SharedFrameIndexDriver.tsx');
  check('driver resolves the index once per frame',
    driver.includes('resolveSharedFrameIndex(getDeterministicRotationFrame())'));
  check('driver keeps the deterministic stray-frame guard',
    driver.includes('isDeterministicJobActive() && getDeterministicRotationFrame() === null'));
  check('driver advances inside useFrame', driver.includes('useFrame('));

  const scene = read('components/AppScene.tsx');
  check('AppScene imports the driver', scene.includes("from './SharedFrameIndexDriver'"));
  check('AppScene mounts the driver only for the main scene',
    scene.includes('{deterministicRenderEnabled && <SharedFrameIndexDriver />}'));
  check('driver mounts ahead of the previous-camera retention',
    scene.indexOf('<SharedFrameIndexDriver />') < scene.indexOf('<PrevCameraMatrixCapture />'));
  check('driver mounts ahead of the layer content (pyro systems)',
    scene.indexOf('<SharedFrameIndexDriver />') < scene.indexOf('<AppSceneLayerContent'));

  const pyro = read('components/scenePyroVolumeSystem.tsx');
  check('pyro system reads the index', pyro.includes('u.uPyroFrame.value = getSharedFrameIndex();'));
  check('pyro system no longer resolves/advances', !pyro.includes('resolveSharedFrameIndex'));
  check('pyro system still resets on activation', pyro.includes('resetSharedFrameIndex()'));

  const albedo = read('components/VolumeAlbedoCapture.tsx');
  check('albedo capture reads the index', albedo.includes('u.uPyroFrame.value = getSharedFrameIndex();'));
  check('albedo capture no longer resolves/advances', !albedo.includes('resolveSharedFrameIndex'));

  for (const [file, label] of [['components/svgfPass.ts', 'SVGF pass'], ['components/taaPass.ts', 'TAA pass'], ['components/PrevCameraMatrixCapture.tsx', 'previous-camera retention']]) {
    check(`${label} still reads the shared index`, read(file).includes('getSharedFrameIndex()'));
  }

  // No other component may advance: resolve/advance calls exist
  // only in the module itself and the driver.
  const { execSync } = await import('node:child_process');
  const hits = execSync(
    `grep -rln "resolveSharedFrameIndex\\|advanceSharedFrameIndex" components lib --include=*.ts --include=*.tsx`,
    { cwd: ROOT, encoding: 'utf8' },
  ).trim().split('\n').sort();
  check('advancing calls live only in lib/frameIndex.ts and the driver',
    JSON.stringify(hits) === JSON.stringify(['components/SharedFrameIndexDriver.tsx', 'lib/frameIndex.ts']),
    hits.join(','));
}

// --- no new config keys ------------------------------------------
{
  const registry = JSON.parse(read('lib/keyRegistry/key_registry.json'));
  const record = JSON.parse(read('scripts/validate-keys.fingerprint.json'));
  check('registry untouched by this unit (count matches the fingerprint record)',
    registry.keyCount === record.keyCount && registry.keys.length === registry.keyCount,
    `${registry.keyCount} vs ${record.keyCount}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
