// U1 finding 3 — dedicated test: the scene and the deck are each
// wrapped in their own error boundary (AppErrorBoundary), so one half
// throwing (incl. React #185) no longer blanks the whole editor.
// Before the fix: components/AppErrorBoundary.tsx did not exist and
// AppRootLayout had no boundary around AppScene / ControlPanel.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);

let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('PASS', l); } else { fail++; console.log('FAIL', l); } };

const boundaryPath = 'components/AppErrorBoundary.tsx';
ok(existsSync(boundaryPath), 'AppErrorBoundary.tsx exists');
const layout = readFileSync('components/AppRootLayout.tsx', 'utf8');
ok(layout.includes("import { AppErrorBoundary } from './AppErrorBoundary'"), 'AppRootLayout imports AppErrorBoundary');

// wiring: <AppScene ...> is inside the scene boundary, <ControlPanel ...> inside the deck boundary,
// and the two boundaries are separate elements.
const sceneOpen = layout.indexOf('<AppErrorBoundary label="scene">');
const sceneClose = layout.indexOf('</AppErrorBoundary>', sceneOpen);
const sceneAt = layout.indexOf('<AppScene', sceneOpen);
ok(sceneOpen > 0 && sceneAt > sceneOpen && sceneAt < sceneClose, 'AppScene is inside the scene boundary');
const deckOpen = layout.indexOf('<AppErrorBoundary label="deck"');
const deckClose = layout.indexOf('</AppErrorBoundary>', deckOpen);
const panelAt = layout.indexOf('<ControlPanel\n', deckOpen);
ok(deckOpen > sceneClose && panelAt > deckOpen && panelAt < deckClose, 'ControlPanel is inside a separate deck boundary');
ok(!/<ControlPanel[\s\S]{0,40}<\/AppErrorBoundary>[\s\S]*<AppScene/.test(layout.slice(sceneClose, deckClose)), 'scene is not nested in the deck boundary');

// behaviour: bundle the component and exercise the class directly (no DOM in node).
const out = await build({
  entryPoints: [boundaryPath], bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react'], jsx: 'automatic', logLevel: 'error',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { AppErrorBoundary } = mod.exports;

const derived = AppErrorBoundary.getDerivedStateFromError(new Error('Minified React error #185'));
ok(derived.error instanceof Error && derived.error.message.includes('#185'), 'getDerivedStateFromError keeps the error');
ok(AppErrorBoundary.getDerivedStateFromError('plain').error.message === 'plain', 'non-Error throwables are wrapped');

const child = { marker: 'child' };
const healthy = new AppErrorBoundary({ label: 'scene', children: child });
ok(healthy.render() === child, 'no error: children render unchanged');

const failed = new AppErrorBoundary({ label: 'deck', placement: 'bottom', children: child });
failed.state = derived;
const tree = failed.render();
ok(tree !== child && tree.props.role === 'alert' && tree.props['data-testid'] === 'app-error-boundary-deck', 'error: fallback alert replaces children');
ok(/fixed/.test(tree.props.className) && !/inset-0/.test(tree.props.className), 'deck fallback is a bottom bar (does not cover the scene)');
const sceneFail = new AppErrorBoundary({ label: 'scene', children: child });
sceneFail.state = derived;
ok(/absolute inset-0/.test(sceneFail.render().props.className), 'scene fallback fills the scene area');

// retry clears the error
let captured = null;
failed.setState = (s) => { captured = s; };
failed.handleRetry();
ok(captured && captured.error === null, 'Retry resets the boundary state');

// componentDidCatch forwards to onError
let seen = null;
const origErr = console.error; console.error = () => {};
const withHook = new AppErrorBoundary({ label: 'x', children: child, onError: (e) => { seen = e; } });
withHook.componentDidCatch(new Error('boom'), { componentStack: '' });
console.error = origErr;
ok(seen && seen.message === 'boom', 'componentDidCatch calls onError');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
