// FIX-GS16-RECOVERY-PREVIEW-REGISTRATION dedicated test:
// the preview registration conflict — registry semantics
// (behaviour) + wiring pins.
//
// The defect (confirmed by #260's fact check): the
// compare preview and the shelf preview mount a second
// AppScene, and when the config's render-output plan core
// is live that scene stands a GpgpuSystem of its own. Two
// session-level single-slot registries had no gate: the
// checkpoint bridge's live hooks
// (lib/gpgpuCheckpointBridge.ts, registered by the scene)
// and the state-cache initial-state applier
// (lib/gpgpuInitialState.ts, registered by the runtime).
// A preview mount overwrote the main scene's registration
// (last mounted wins), and the earlier scene's unregister
// — an identity check — then could not remove it, so the
// slot ended up pointing at the preview (or nulled by the
// preview's own unmount) for the rest of the session. The
// state-cache frame provider already carries the gate for
// exactly this defect class (FIX-B2-FRAMEPROVIDER): a
// display-only preview scene passes
// stateCacheFrameProviderEnabled={false} and never
// registers. This unit aligns the two remaining
// registrations with that same gate: previews never
// register live hooks (and never reset the bridge clock),
// and previews never register the applier. The registry
// modules themselves are unchanged — the first part of
// this test pins their single-slot semantics (last wins,
// a stale unregister does not clear, the owner's unregister
// clears), which is what makes the gate necessary; the
// wiring pins then fix the gate's presence in both
// registration effects.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'gs16-preview-registration-entry.ts');
fs.writeFileSync(entry, `
export {
  registerCheckpointLiveHooks,
  getCheckpointLiveHooks,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuCheckpointBridge.ts'))};
export {
  registerStateCacheInitialStateApplier,
  getStateCacheInitialStateApplier,
} from ${JSON.stringify(join(CWD, 'lib/gpgpuInitialState.ts'))};
`);
const out = join(tmpdir(), 'gs16-preview-registration-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// --- registry semantics: live hooks (single slot) ---
{
  ok('live hooks start empty', M.getCheckpointLiveHooks() === null);
  const hooksA = { tag: 'main' };
  const hooksB = { tag: 'preview' };
  const unregisterA = M.registerCheckpointLiveHooks(hooksA);
  ok('the first registration is live', M.getCheckpointLiveHooks() === hooksA);
  const unregisterB = M.registerCheckpointLiveHooks(hooksB);
  ok('a second registration wins the slot (last mounted wins)', M.getCheckpointLiveHooks() === hooksB);
  unregisterA();
  ok('the earlier scene\'s unregister does not clear the later registration', M.getCheckpointLiveHooks() === hooksB);
  unregisterB();
  ok('the owner\'s unregister clears the slot', M.getCheckpointLiveHooks() === null);
  const unregisterA2 = M.registerCheckpointLiveHooks(hooksA);
  ok('registration works again after the slot cleared', M.getCheckpointLiveHooks() === hooksA);
  unregisterA2();
  ok('the slot is empty again after the final unregister', M.getCheckpointLiveHooks() === null);
}

// --- registry semantics: initial-state applier (single slot) ---
{
  ok('the applier starts empty', M.getStateCacheInitialStateApplier() === null);
  const applierA = () => ({ ok: true });
  const applierB = () => ({ ok: true });
  const unregisterA = M.registerStateCacheInitialStateApplier(applierA);
  ok('the first applier registration is live', M.getStateCacheInitialStateApplier() === applierA);
  const unregisterB = M.registerStateCacheInitialStateApplier(applierB);
  ok('a second applier registration wins the slot (last mounted wins)', M.getStateCacheInitialStateApplier() === applierB);
  unregisterA();
  ok('the earlier runtime\'s unregister does not clear the later applier', M.getStateCacheInitialStateApplier() === applierB);
  unregisterB();
  ok('the owner\'s unregister clears the applier slot', M.getStateCacheInitialStateApplier() === null);
}

// --- premise pins: the identification the gate reads ---
{
  const compare = fs.readFileSync(join(CWD, 'components/AppComparePreview.tsx'), 'utf8');
  const shelf = fs.readFileSync(join(CWD, 'components/controlPanelShelfPreview.tsx'), 'utf8');
  const layer = fs.readFileSync(join(CWD, 'components/AppSceneLayerContent.tsx'), 'utf8');
  ok('the compare preview identifies itself as display-only', compare.includes('stateCacheFrameProviderEnabled={false}'));
  ok('the shelf preview identifies itself as display-only', shelf.includes('stateCacheFrameProviderEnabled={false}'));
  ok('the scene layer forwards the identification to the GpgpuSystem',
    layer.includes('stateCacheFrameProviderEnabled={stateCacheFrameProviderEnabled}'));
}

// --- wiring pins: the gate in both registration effects ---
{
  const scene = fs.readFileSync(join(CWD, 'components/sceneGpgpuSystem.tsx'), 'utf8');
  const GATE = 'if (!stateCacheFrameProviderEnabled) return undefined;';
  ok('the frame provider gate is present (the existing gate this unit aligns with)',
    scene.includes(GATE));
  const registerIdx = scene.indexOf('registerCheckpointLiveHooks({');
  ok('the live hooks registration call exists', registerIdx > 0);
  const effectStart = scene.lastIndexOf('useEffect(() => {', registerIdx);
  const gateIdx = scene.indexOf(GATE, effectStart);
  ok('the live hooks effect is gated: a preview never registers live hooks',
    effectStart > 0 && gateIdx > effectStart && gateIdx < registerIdx);
  const clockIdx = scene.indexOf('resetCheckpointClock();', effectStart);
  ok('the gate sits before the bridge clock reset (a preview never resets the clock)',
    gateIdx > effectStart && clockIdx > gateIdx && clockIdx < registerIdx);
  const depsCount = scene.split('}, [gl, stateCacheFrameProviderEnabled]);').length - 1;
  ok('the live hooks effect deps carry the identification (frame provider + live hooks = 2)', depsCount >= 2);

  const runtime = fs.readFileSync(join(CWD, 'components/useGpgpuRuntime.ts'), 'utf8');
  const applierIdx = runtime.indexOf('registerStateCacheInitialStateApplier(');
  ok('the applier registration call exists', applierIdx > 0);
  const applierEffectStart = runtime.lastIndexOf('useEffect(() => {', applierIdx);
  const applierGateIdx = runtime.indexOf('if (stateCacheFrameProviderEnabled === false) return undefined;', applierEffectStart);
  ok('the applier effect is gated: a preview never registers the applier',
    applierEffectStart > 0 && applierGateIdx > applierEffectStart && applierGateIdx < applierIdx);
  ok('the applier effect deps carry the identification',
    runtime.includes('}, [gl, texSize, config, getOrientPass, stateCacheFrameProviderEnabled]);'));
}

console.log(`gs16-recovery-preview-registration: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
