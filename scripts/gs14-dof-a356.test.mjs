// gs14-dof-a356.test.mjs — GS14-DOF-A356 (reimplementation) dedicated test.
//
// Contract under test:
//   1. Static: components/DofEffect.ts is the adopted product form
//      (A-3 folded far gather / A-5 Kawase final-copy omission /
//      A-6 RG8 CoC render targets), with no experiment scaffolding
//      (no toggles, no swap hooks) and no unadopted A-1/A-2 paths.
//   2. Static: AppScenePostFx wires the effect as a primitive with
//      constructor focalLength and live focusDistance / bokehScale,
//      and no longer renders the library <DepthOfField> wrapper.
//   3. Browser (DOF_A356_BROWSER=1): in a scaffold copy whose only
//      patch adds a same-load lib/own swap to AppScenePostFx, the
//      product form's captures are byte-identical (SHA-256) to the
//      library form's in all three scenes (recipe / blind1 /
//      blind2), the bracket re-capture after returning to lib is
//      also identical, and the recipe scene's draw calls per frame
//      drop by ~2 (mask pass + Kawase copy). The scaffold's
//      DofEffect.ts must be byte-identical to the product tree's.
//
// The browser part follows the experiment record
// (showcase-stage1/work-gs14-perf-candidate-a-dof-experiment.md):
// cross-load comparisons do not reproduce (1.1-1.5% of pixels
// diverge), so the proof is a same-load swap after BIN
// registration + 30 s of settling.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (cond, label) => {
  if (cond) { pass += 1; console.log('ok -', label); }
  else { fail += 1; console.log('FAIL -', label); }
};

// ── Part 1: static contract ────────────────────────────────
const dofPath = join(ROOT, 'components', 'DofEffect.ts');
ok(existsSync(dofPath), 'DofEffect.ts exists');
const dof = readFileSync(dofPath, 'utf8');
ok(dof.includes('FoldedFarBokehMaterial'), 'A-3 folded far material is present');
ok(dof.includes('renderKawaseNoCopy'), 'A-5 Kawase no-copy render is present');
ok(dof.includes('THREE.RGFormat'), 'A-6 RG8 conversion is present');
ok(dof.includes('MaskFunction.MULTIPLY_RGB_SET_ALPHA'), 'mask function is fixed to the wrapper value');
ok(dof.includes('nearCoCBuffer'), 'A-5 near CoC rewiring is present');
ok(!dof.includes('DofExpToggles') && !dof.includes('__setDofExpSwap') && !dof.includes('toggles'),
  'no experiment scaffolding (toggles / swap hooks) in the product form');
ok(!dof.includes('override setSize'), 'no A-1/A-2 half-resolution setSize override');
ok(!dof.includes('maskPass.render'), 'mask pass is never rendered (folded into the far gather)');

const post = readFileSync(join(ROOT, 'components', 'AppScenePostFx.tsx'), 'utf8');
ok(post.includes("import { DofEffect } from './DofEffect';"), 'AppScenePostFx imports DofEffect');
ok(post.includes('<primitive key={stage} object={dofEffect} />'), 'depth-of-field stage renders the effect as a primitive');
ok(post.includes('dofEffect.cocMaterial.focusDistance = effectiveDofFocusDistance'), 'focusDistance is assigned live');
ok(post.includes('dofEffect.bokehScale = resolvePhysicalBokehScale(config)'), 'bokehScale is assigned live');
ok(post.includes('focalLength: config.postDofFocalLength'), 'focalLength goes to the constructor');
ok(!post.includes('<DepthOfField'), 'the library wrapper is no longer rendered');

// ── Part 2: browser A/B proof ──────────────────────────────
if (process.env.DOF_A356_BROWSER === '1') {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');

  const HARNESS = process.env.DOF_HARNESS ||
    '/Users/varelser_mini/gate-rehearsal/harness/gate_harness.mjs';
  const BIN = process.env.DOF_BIN ||
    '/Users/varelser_mini/gs14-prep/gs14_lidar_arch_1m.bin';
  const PORT = Number(process.env.DOF_PORT || 8978);
  const ORIGIN = 'http://127.0.0.1:' + PORT;
  const SCAFFOLD = process.env.DOF_SCAFFOLD || (ROOT + '-scaffold');
  const RESULT = process.env.DOF_RESULT ||
    join(ROOT, 'scripts', 'gs14-dof-a356-result.json');

  // Scaffold: copy the tree, then patch ONLY AppScenePostFx.tsx
  // with the swap. DofEffect.ts travels unmodified.
  execFileSync('rsync', ['-a', '--exclude', 'node_modules', '--exclude', 'dist',
    '--exclude', 'scripts/gs14-dof-a356-result.json', ROOT + '/', SCAFFOLD + '/']);
  execFileSync('ln', ['-sfn', join(ROOT, 'node_modules'), join(SCAFFOLD, 'node_modules')]);
  const sp = join(SCAFFOLD, 'components', 'AppScenePostFx.tsx');
  let s = readFileSync(sp, 'utf8');
  const rep = (old, next) => {
    if (!s.includes(old)) throw new Error('scaffold anchor missing: ' + old.slice(0, 60));
    s = s.replace(old, next);
  };
  rep('ChromaticAberration, Noise, Vignette } from \'@react-three/postprocessing\';',
    'ChromaticAberration, DepthOfField, Noise, Vignette } from \'@react-three/postprocessing\';');
  rep('  dofEffect.bokehScale = resolvePhysicalBokehScale(config);',
    `  dofEffect.bokehScale = resolvePhysicalBokehScale(config);
  // SCAFFOLD ONLY (gs14-dof-a356 dedicated test): same-load lib/own swap.
  const [dofSwap, setDofSwap] = React.useState('own');
  React.useEffect(() => {
    window.__setDofSwap = (v) => setDofSwap(v === 'lib' ? 'lib' : 'own');
  }, []);`);
  rep('return <primitive key={stage} object={dofEffect} />;',
    `return dofSwap === 'lib' ? (
              <DepthOfField
                key={stage}
                focusDistance={effectiveDofFocusDistance}
                focalLength={config.postDofFocalLength}
                bokehScale={resolvePhysicalBokehScale(config)}
              />
            ) : (
              <primitive key={stage} object={dofEffect} />
            );`);
  fs.writeFileSync(sp, s);

  const scaffoldDof = readFileSync(join(SCAFFOLD, 'components', 'DofEffect.ts'));
  ok(createHash('sha256').update(scaffoldDof).digest('hex') ===
    createHash('sha256').update(readFileSync(dofPath)).digest('hex'),
    'scaffold DofEffect.ts is byte-identical to the product form');

  execFileSync('npx', ['vite', 'build'], { cwd: SCAFFOLD, stdio: 'inherit' });
  const server = (await import('node:child_process')).spawn(
    'python3', ['-m', 'http.server', String(PORT), '--directory', join(SCAFFOLD, 'dist')],
    { stdio: 'ignore', detached: true });
  const cleanup = () => { try { process.kill(-server.pid); } catch { /* already gone */ } };

  const RECIPE = {
    gpgpuEnabled: true, gpgpuCount: 1000000, gpgpuSeed: 1,
    gpgpuMorphEnabled: true, gpgpuMorphTarget: 'data', gpgpuMorphOrbitSpeed: 0,
    gpgpuMorphStrength: 3, gpgpuMorphJitter: 0.12, gpgpuMorphScale: 1,
    gpgpuGravity: 0, gpgpuTurbulence: 0, gpgpuSpeed: 1, gpgpuSize: 1.5,
    gpgpuOpacity: 0.7, gpgpuPointShape: 'soft', gpgpuFloorEnabled: false,
    gpgpuTrailEnabled: false,
    gpgpuAttrSources: ['hash', 'species', 'radius', 'height'],
    gpgpuAttrNames: ['a', 'b', 'c', 'd'],
    layer1Enabled: false, layer2Enabled: false, layer3Enabled: false,
    ambientEnabled: false, depthFogEnabled: false, backgroundColor: 'black',
    rotationSpeedX: 0, rotationSpeedY: 0, viewMode: 'perspective',
    cameraDistance: 60, perspective: 1000,
    cameraImpulseStrength: 0, cameraBurstBoost: 0, cameraImpulseDrift: 0,
    postDofEnabled: true, postDofFocusDistance: 260, postDofFocalLength: 0.05,
    postDofBokehScale: 2, postDofTrackParticles: false, postDofTrackZone: 0,
  };
  const SCENES = [
    ['recipe', RECIPE],
    ['blind1', { ...RECIPE, postDofFocalLength: 100 }],
    ['blind2', { ...RECIPE, postDofFocusDistance: 60, postDofBokehScale: 4 }],
  ];

  const { launchGate, loadConfig } = await import('file://' + HARNESS);
  const out = { probe: 'gs14-dof-a356-reimpl', scenes: {} };
  let browser;
  try {
    browser = await launchGate();
    for (const [name, cfg] of SCENES) {
      const { context, page, pageErrors } = await loadConfig(
        browser, ORIGIN, 'gs14-dof-a356-' + name, cfg, { diagKey: '__kaloBench' });
      await page.addInitScript(() => {
        window.__drawStats = { draws: 0, frames: 0 };
        const wrap = (proto) => {
          for (const m of ['drawElements', 'drawArrays', 'drawElementsInstanced',
            'drawArraysInstanced', 'drawRangeElements']) {
            const orig = proto[m];
            if (orig) proto[m] = function (...a) {
              window.__drawStats.draws += 1;
              return orig.apply(this, a);
            };
          }
        };
        wrap(WebGLRenderingContext.prototype);
        if (window.WebGL2RenderingContext) wrap(WebGL2RenderingContext.prototype);
        const raf = () => { window.__drawStats.frames += 1; requestAnimationFrame(raf); };
        requestAnimationFrame(raf);
      }).catch(() => {});
      // flagship tier override (same field as the product UI manual override)
      await page.evaluate(() => {
        const key = 'kalokagathia.gpuTier.v1';
        const raw = localStorage.getItem(key);
        const c = raw ? JSON.parse(raw)
          : { detectedTier: 'standard', renderer: null, source: 'renderer-table', benchmarkMs: null };
        c.override = 'flagship';
        localStorage.setItem(key, JSON.stringify(c));
      });
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('canvas', { state: 'attached', timeout: 90000 });
      // wait until the bench hook reports (app fully mounted again)
      {
        let streak = 0;
        const deadline = Date.now() + 45000;
        while (Date.now() < deadline && streak < 2) {
          const ready = await page.evaluate(() => {
            try { return Boolean(window.__kaloBench && window.__kaloBench.report('w')); }
            catch { return false; }
          }).catch(() => false);
          streak = ready ? streak + 1 : 0;
          if (streak < 2) await page.waitForTimeout(500);
        }
        if (streak < 2) throw new Error('bench not ready after tier reload: ' + name);
      }
      // register the attribute-cloud BIN
      const INPUT = 'input[type="file"][accept=".csv,.tsv,.txt,.json,.bin,.ply,.glb"]';
      let input = page.locator(INPUT);
      if ((await input.count()) === 0) {
        await page.keyboard.press('b');
        // the panel mounts its content on open; poll for the input
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline && (await input.count()) === 0) {
          await page.waitForTimeout(1000);
        }
        input = page.locator(INPUT);
      }
      await input.first().setInputFiles(BIN);
      await page.waitForFunction(
        () => document.body && document.body.textContent.includes('属性点群として登録しました'),
        undefined, { timeout: 60000, polling: 500 });
      await page.waitForTimeout(30000); // settle (experiment form)

      const canvas = page.locator('canvas').first();
      const shot = async () => createHash('sha256')
        .update(await canvas.screenshot()).digest('hex');
      const swap = async (v) => {
        await page.evaluate((x) => window.__setDofSwap(x), v);
        await page.waitForTimeout(2500);
      };
      const rec = {};
      await swap('lib');
      rec.lib = await shot();
      await swap('own');
      rec.own = await shot();
      await swap('lib');
      rec.libBracket = await shot();
      rec.pageErrors = pageErrors();
      out.scenes[name] = rec;
      ok(rec.lib === rec.own, name + ': own capture is byte-identical to lib');
      ok(rec.lib === rec.libBracket, name + ': bracket (lib again) is byte-identical');
      ok(rec.pageErrors === 0, name + ': no page errors');

      if (name === 'recipe') {
        const measure = async () => {
          await page.evaluate(() => {
            window.__drawStats.draws = 0; window.__drawStats.frames = 0;
          });
          await page.waitForTimeout(10000);
          const st = await page.evaluate(() => window.__drawStats);
          return st.draws / Math.max(1, st.frames);
        };
        const libDraws = await measure();
        await swap('own');
        const ownDraws = await measure();
        out.scenes.recipe.drawsPerFrame = { lib: libDraws, own: ownDraws };
        ok(ownDraws < libDraws, 'recipe: own draws/frame is below lib');
        ok(Math.abs((libDraws - ownDraws) - 2) < 0.6,
          'recipe: draws/frame drop is ~2 (mask pass + Kawase copy), got ' +
          (libDraws - ownDraws).toFixed(2));
      }
      await context.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    cleanup();
    fs.writeFileSync(RESULT, JSON.stringify(out, null, 2));
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail > 0) process.exit(1);
console.log('ALL PASS');
