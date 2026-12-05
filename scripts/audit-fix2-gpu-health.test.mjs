// Audit fix unit 2 (audit 1-1) dedicated test: GPU device
// health store behaviour + wiring pins.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const require = createRequire(join(process.cwd(), 'package.json'));
const esbuild = require('esbuild');
const CWD = process.cwd();
const entry = join(tmpdir(), 'audit-fix2-entry.ts');
fs.writeFileSync(entry, `
export {
  getGpuDeviceHealthState, subscribeGpuDeviceHealth,
  reportWebgpuDeviceLost, reportWebgpuUncapturedError,
  reportWebglContextLost, reportWebglContextRestored,
  dismissGpuDeviceNotice, gpuDeviceNoticeVisible,
} from ${JSON.stringify(join(CWD, 'lib/gpuDeviceHealth.ts'))};
`);
const out = join(tmpdir(), 'audit-fix2-bundle.mjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
const M = await import(out);

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const S = () => M.getGpuDeviceHealthState();

// --- store behaviour ---
ok('initial state is quiet', S().epoch === 0 && !M.gpuDeviceNoticeVisible(S()));
let notifications = 0;
const unsub = M.subscribeGpuDeviceHealth(() => { notifications++; });
M.reportWebgpuDeviceLost('device reset');
ok('webgpu loss is recorded', S().webgpuLost?.message === 'device reset');
ok('epoch bumped', S().epoch === 1);
ok('notice visible after loss', M.gpuDeviceNoticeVisible(S()));
ok('subscriber notified', notifications === 1);
M.dismissGpuDeviceNotice();
ok('dismiss hides the notice', !M.gpuDeviceNoticeVisible(S()));
M.reportWebgpuUncapturedError('shader compile blew up');
ok('uncaptured error is recorded', S().lastUncapturedError?.message === 'shader compile blew up');
ok('new event re-shows the notice', M.gpuDeviceNoticeVisible(S()));
M.dismissGpuDeviceNotice();
ok('dismiss hides again', !M.gpuDeviceNoticeVisible(S()));
M.reportWebglContextLost();
ok('webgl loss shows even after dismiss', M.gpuDeviceNoticeVisible(S()) && S().webglLost);
M.reportWebglContextLost();
const epochAfterDup = S().epoch;
M.reportWebglContextLost();
ok('duplicate webgl loss does not bump epoch', S().epoch === epochAfterDup);
M.reportWebglContextRestored();
ok('restore clears the webgl flag', !S().webglLost && !M.gpuDeviceNoticeVisible(S()));
unsub();
const before = notifications;
M.reportWebgpuDeviceLost('again');
ok('unsubscribed listener stays silent', notifications === before);

// --- wiring pins ---
const read = (rel) => fs.readFileSync(join(CWD, rel), 'utf8');
const compute = read('lib/webgpuCompute.ts');
ok('device.lost receiver attached', compute.includes('device.lost.then((info) => {'));
ok('destroyed losses are not reported', compute.includes("if (info.reason === 'destroyed') return;"));
ok('onuncapturederror receiver attached', compute.includes('device.onuncapturederror = (event) => {'));
ok('only the latest device reports', compute.includes('latestWebgpuDevice = device;') && compute.includes('if (device !== latestWebgpuDevice) return;'));
ok('reporters imported', compute.includes("from './gpuDeviceHealth'"));
const runtime = read('components/useGpgpuRuntime.ts');
ok('recovery nonce exists', runtime.includes('const [gpuRecoveryNonce, setGpuRecoveryNonce] = useState(0);'));
ok('nonce is a seed dep', runtime.includes('gpuRecoveryNonce]);'));
ok('health subscription bumps the nonce', runtime.includes('subscribeGpuDeviceHealth(() => {') && runtime.includes('setGpuRecoveryNonce((n) => n + 1);'));
ok('automatic recovery is capped', runtime.includes('attempts.length >= 3'));
ok('webglcontextlost listener', runtime.includes("canvas.addEventListener('webglcontextlost', onLost);"));
ok('context loss is preventDefaulted', runtime.includes('event.preventDefault();'));
ok('webglcontextrestored listener', runtime.includes("canvas.addEventListener('webglcontextrestored', onRestored);"));
const layout = read('components/AppRootLayout.tsx');
ok('banner reads the health store', layout.includes('useGpuDeviceHealth()') && layout.includes('gpuDeviceNoticeVisible(gpuHealth)'));
ok('banner has a dismiss action', layout.includes('dismissGpuDeviceNotice()'));
const strings = read('lib/uiStrings.ts');
for (const key of ['app.gpuDeviceLost', 'app.webglContextLost', 'app.gpuUncapturedError', 'app.gpuNoticeDismiss']) {
  ok(`ui string ${key}`, strings.includes(`'${key}':`));
}

console.log(`${pass} passed, ${fail} failed`);
console.log(fail === 0 ? 'ALL PASS' : 'FAILURES PRESENT');
process.exit(fail === 0 ? 0 : 1);
