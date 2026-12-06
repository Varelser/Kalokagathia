// VEL-EFFECTS-POSE-BRIDGE — the fx carrier readback
// bridge that supplies the draw's pose consumption on
// the WebGPU route.
//
// The WebGPU route's draw cannot read WebGPU textures,
// so the fx carrier (built by VEL-EFFECTS-WGSL into
// state.liveFx) reaches the points shader's
// uRuleVelFxTex through a CPU readback: the step stages
// the carrier on fx evaluation frames only, the mirror
// site in the passes layer reads it back with the
// position readback's contention discipline, and the
// scene supplies the mirrored DataTexture through the
// existing ruleVelFxTexture receiver. These checks pin
// that shape.
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} — ${detail}`); }
}
function section(name) { console.log(`\n== ${name}`); }

const compute = readFileSync('lib/webgpuCompute.ts', 'utf8');
const passes = readFileSync('components/gpgpuSimulationPasses.ts', 'utf8');
const scene = readFileSync('components/sceneGpgpuSystem.tsx', 'utf8');
const visuals = readFileSync('components/gpgpuVisualUpdates.ts', 'utf8');
const points = readFileSync('components/gpgpuShaderPoints.ts', 'utf8');

section('the fx state carries the bridge staging');
{
  const iface = compute.slice(compute.indexOf('interface LiveFxState'), compute.indexOf('function ensureLiveFxState'));
  check('the state owns a staging buffer', iface.includes('stagingBuf: GPUBuffer'));
  check('the state tracks the readback contention flag', iface.includes('readbackPending: boolean'));
  check('the state tracks the evaluation cadence counters',
    iface.includes('evalCount: number') && iface.includes('stagedEval: number') && iface.includes('readEval: number'));
  check('the staging buffer is MAP_READ | COPY_DST at the carrier size',
    compute.includes("stagingBuf: device.createBuffer({\n      size: count * 3 * 16,\n      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,"));
  check('the staging buffer is destroyed with the fx state',
    /function destroyLiveFxState[\s\S]*?fx\.stagingBuf\.destroy\(\)/.test(compute));
}

section('the step stages the carrier on evaluation frames only');
{
  const fxBlock = compute.slice(compute.indexOf('const fxEval = f?.liveRuleFxEval'), compute.indexOf('rep.pingIsA = !rep.pingIsA'));
  check('the staging copy sits inside the fx evaluation block', fxBlock.includes('enc.copyBufferToBuffer(fx.outBuf, 0, fx.stagingBuf, 0, N * 3 * 16);'));
  check('the staging copy lands after the texture publish',
    fxBlock.indexOf('enc.copyBufferToTexture(') < fxBlock.indexOf('enc.copyBufferToBuffer(fx.outBuf, 0, fx.stagingBuf'));
  check('the staging is contention-guarded like the position staging',
    fxBlock.includes("if (!fx.readbackPending && fx.stagingBuf.mapState === 'unmapped')"));
  check('the evaluation counter advances per evaluation and marks the staged evaluation',
    fxBlock.includes('fx.evalCount++;') && fxBlock.includes('fx.stagedEval = fx.evalCount;'));
}

section('the carrier readback mirrors the position readback with the cadence gate');
{
  const fnAt = compute.indexOf('export async function readbackWebGPUFxCarrier');
  check('the readback exists', fnAt >= 0);
  const fn = compute.slice(fnAt, compute.indexOf('export async function readbackWebGPUVelocities'));
  check('a missing fx state returns the fallback', fn.includes('if (!fx) return fallback;'));
  check('contention returns the fallback without mapping',
    fn.includes("if (fx.readbackPending || fx.stagingBuf.mapState !== 'unmapped')"));
  check('no new evaluation staged returns the fallback without mapping',
    fn.includes('if (fx.stagedEval === 0 || fx.stagedEval === fx.readEval)'));
  check('the map is issued over the fx staging at the carrier size',
    fn.includes('fx.stagingBuf.mapAsync(GPUMapMode.READ, 0, bytes)') && fn.includes('state.texSize * state.texSize * 3 * 16'));
  check('a completed read consumes the staged evaluation', fn.includes('fx.readEval = stagedEvalAtEntry;'));
  check('the readback notes itself to the CPU readback counter', fn.includes("noteCpuReadback('webgpu-fx-carrier');"));
  check('the timeout discipline matches the position readback (100ms race)',
    fn.includes('}, 100);') && fn.includes('Promise.race([mapPromise, timeoutPromise])'));
}

section('the mirror site fills the bridge texture');
{
  check('the passes layer imports the carrier readback', passes.includes('readbackWebGPUFxCarrier,'));
  check('the bridge holders follow the display-position WeakMap form',
    passes.includes('const lastFxCarrierByState = new WeakMap<object, Float32Array>();')
    && passes.includes('const fxBridgeTexByState = new WeakMap<object, THREE.DataTexture>();'));
  check('the getter is exported for the scene supply',
    passes.includes('export function getWebGPUFxBridgeTexture('));
  const mirrorAt = passes.indexOf('readbackWebGPUFxCarrier(webgpuState, lastFx)');
  check('the mirror site calls the readback', mirrorAt >= 0);
  check('the mirror is gated on the fx standing on the WebGPU route',
    passes.includes('if (liveFxWgsl && webgpuState.liveFx)'));
  const mirror = passes.slice(mirrorAt, mirrorAt + 1600);
  check('the bridge texture is a float DataTexture in the carrier layout',
    mirror.includes('new THREE.DataTexture(') && mirror.includes('texSize * 3,')
    && mirror.includes('THREE.RGBAFormat') && mirror.includes('THREE.FloatType'));
  check('an unchanged carrier skips the texture write', mirror.includes('if (!data || data === lastFx) return;'));
  check('a landed carrier is written and flagged for upload',
    mirror.includes('target.set(data);') && mirror.includes('bridgeTex.needsUpdate = true;'));
}

section('the scene supplies the bridge texture through the existing receiver');
{
  check('the scene imports the getter', scene.includes('getWebGPUFxBridgeTexture,'));
  check('the supply prefers the WebGL carrier and falls back to the bridge on the WebGPU route',
    scene.includes('ruleVelFxTexture: ruleVelFxTexture ?? (routing.useWebGPU && webgpuStateRef.current\n        ? getWebGPUFxBridgeTexture(webgpuStateRef.current)\n        : null),'));
  check('the receiver still keys the pose supply off the same argument',
    visuals.includes('drawMat.uniforms.uRulePoseEnabled.value = !!args.ruleVelFxTexture;')
    && visuals.includes('drawMat.uniforms.uRuleVelFxTex.value = args.ruleVelFxTexture ?? null;'));
  check('the points pose read is unchanged (thirds of the carrier)',
    points.includes('vec4 poseA = texture2D(uRuleVelFxTex, vec2(particleUv.x, particleUv.y / 3.0));')
    && points.includes('vec4 poseB = texture2D(uRuleVelFxTex, vec2(particleUv.x, (particleUv.y + 1.0) / 3.0));'));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
