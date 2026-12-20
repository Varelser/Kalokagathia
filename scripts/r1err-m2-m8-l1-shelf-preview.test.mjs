// R1 M-2 / M-8 / L-1 — shelf hover preview (components/controlPanelShelfPreview.tsx).
//  M-2 : getInterLayerContactAmount(config) was evaluated in
//        ShelfPreviewFrame's own render, i.e. OUTSIDE PreviewErrorBoundary,
//        so a throwing config took the whole panel (and, with no boundary
//        above, the app) down on hover. Now evaluated by a child component
//        inside the boundary, and failure degrades to 0.
//  M-8 : each hover target mounted a new AppScene (own WebGL context).
//        R3F disposes + forceContextLoss on unmount (evidence is in the
//        report); the remaining burst is bounded by a settle delay,
//        selectable through localStorage key kalokagathia.shelfPreviewDebounceMs.
//  L-1 : the boundary logged nothing, showed raw long messages and could
//        not recover when the same preset id received a new config.
import { build } from 'esbuild';
import { readFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.R1_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

// Bundle the REAL component; stub only its heavy collaborators.
const stubPlugin = {
  name: 'stub-heavy',
  setup(b) {
    b.onResolve({ filter: /^\.\/AppScene$/ }, () => ({ path: 'AppScene', namespace: 'stub' }));
    b.onResolve({ filter: /^\.\.\/lib\/appState$/ }, () => ({ path: 'appState', namespace: 'stub' }));
    b.onLoad({ filter: /^AppScene$/, namespace: 'stub' }, () => ({
      contents: 'export const AppScene = function AppScene() { return null; };', loader: 'js',
    }));
    b.onLoad({ filter: /^appState$/, namespace: 'stub' }, () => ({
      contents: `export function getInterLayerContactAmount(config) {
        if (globalThis.__r1ContactThrows) throw new Error('contact boom');
        return 0.5;
      }`, loader: 'js',
    }));
  },
};

const BUNDLE = join(ROOT, 'scripts', `.r1-shelf-test-${process.pid}.mjs`);
let mod = null;
try {
  await build({
    stdin: {
      contents: `
        export { ShelfPreviewFrame } from './components/controlPanelShelfPreview.tsx';
        export * from './lib/shelfPreviewGuard.ts';
        export { default as React } from 'react';
      `,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime'], plugins: [stubPlugin],
  });
  mod = await import(pathToFileURL(BUNDLE).href);
  unlinkSync(BUNDLE);
} catch (error) {
  check(`shelf preview bundles (${String(error.message).split('\n')[0]})`, false);
}

if (mod) {
  const { ShelfPreviewFrame, React } = mod;
  // Drive the function component with a stub dispatcher (no DOM, no
  // reconciler available in this tree): hooks run against plain closures
  // and we receive the element tree the component RETURNS. Child
  // components are not invoked, so anything thrown here is thrown by
  // ShelfPreviewFrame's own render — exactly the "outside the boundary" case.
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const renderFrame = (props) => {
    const prev = internals.H;
    internals.H = {
      useRef: (init) => ({ current: init }),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useMemo: (fn) => fn(),
      useEffect: () => {}, useLayoutEffect: () => {}, useCallback: (fn) => fn,
    };
    try { return ShelfPreviewFrame(props); } finally { internals.H = prev; }
  };
  const findAll = (node, pred, out = []) => {
    if (node === null || typeof node !== 'object') return out;
    if (Array.isArray(node)) { node.forEach((n) => findAll(n, pred, out)); return out; }
    if (pred(node)) out.push(node);
    findAll(node.props?.children, pred, out);
    return out;
  };
  const config = { id: 'cfg-a' };
  const preset = { id: 'p1', name: 'P1', config };

  globalThis.__r1ContactThrows = true;
  let tree = null; let threw = null;
  try { tree = renderFrame({ preset }); } catch (e) { threw = e; }
  check('M-2: a throwing contact-amount does NOT throw from the frame render', threw === null);
  globalThis.__r1ContactThrows = false;
  if (tree) {
    const boundaries = findAll(tree, (n) => typeof n.type === 'function' && n.type.name === 'PreviewErrorBoundary');
    check('M-2: frame returns one PreviewErrorBoundary', boundaries.length === 1);
    const inside = boundaries.length === 1
      ? findAll(boundaries[0].props.children, (n) => typeof n.type === 'function' && n.type.name === 'PreviewScene')
      : [];
    check('M-2: the scene child (which computes the contact amount) is inside the boundary', inside.length === 1);
    check('L-1: boundary receives a resetToken derived from the config identity',
      boundaries.length === 1 && typeof boundaries[0].props.resetToken === 'number' && boundaries[0].props.resetToken > 0);
  } else {
    check('M-2: boundary structure', false); check('M-2: scene inside boundary', false); check('L-1: resetToken', false);
  }

  // safeContactAmount
  check('safeContactAmount passes a finite value', mod.safeContactAmount({}, () => 0.25) === 0.25);
  const warn = console.warn; console.warn = () => {};
  check('safeContactAmount: throw -> 0', mod.safeContactAmount({}, () => { throw new Error('x'); }) === 0);
  console.warn = warn;
  check('safeContactAmount: NaN -> 0', mod.safeContactAmount({}, () => Number.NaN) === 0);

  // L-1 boundary behaviour (real class, extracted from the real tree)
  const Boundary = findAll(renderFrame({ preset }), (n) => typeof n.type === 'function' && n.type.name === 'PreviewErrorBoundary')[0]?.type;
  if (Boundary) {
    const long = 'x'.repeat(500);
    const d = Boundary.getDerivedStateFromError(new Error(long));
    check('L-1: long messages are truncated to <= 80 chars', d.error.length <= 80 && d.error.endsWith('…'));
    check('L-1: multi-line messages are flattened', !Boundary.getDerivedStateFromError(new Error('a\n  b\tc')).error.includes('\n'));
    const inst = new Boundary({ children: null, resetToken: 1 });
    const errs = []; const ce = console.error; console.error = (...a) => errs.push(a);
    check('L-1: componentDidCatch exists', typeof inst.componentDidCatch === 'function');
    inst.componentDidCatch?.(new Error('render failed'));
    console.error = ce;
    check('L-1: the error is recorded (console.error)', errs.length === 1);
    let reset = 0; inst.setState = () => { reset += 1; };
    inst.state = { error: 'x' };
    inst.props = { children: null, resetToken: 2 };
    inst.componentDidUpdate?.({ resetToken: 1 });
    check('L-1: a new config for the same id clears the failed state', reset === 1);
    reset = 0; inst.componentDidUpdate?.({ resetToken: 2 });
    check('L-1: same config does not reset', reset === 0);
    inst.state = { error: null }; inst.componentDidUpdate?.({ resetToken: 1 });
    check('L-1: healthy boundary never resets', reset === 0);
  } else { check('L-1: boundary class found', false); }

  // identity token + debounce reader
  const a = {}; const b = {};
  check('configIdentityToken: stable per object', mod.configIdentityToken(a) === mod.configIdentityToken(a));
  check('configIdentityToken: differs per object', mod.configIdentityToken(a) !== mod.configIdentityToken(b));
  check('configIdentityToken: null -> 0', mod.configIdentityToken(null) === 0);
  const ls = (v) => ({ getItem: () => v });
  check('M-8: default settle delay is 100ms', mod.readShelfPreviewDebounceMs(ls(null)) === 100 && mod.readShelfPreviewDebounceMs(null) === 100);
  check('M-8: key "0" restores the immediate behaviour', mod.readShelfPreviewDebounceMs(ls('0')) === 0);
  check('M-8: key is honoured and capped at 1000', mod.readShelfPreviewDebounceMs(ls('250')) === 250 && mod.readShelfPreviewDebounceMs(ls('99999')) === 1000);
  check('M-8: junk / negative falls back to default', mod.readShelfPreviewDebounceMs(ls('abc')) === 100 && mod.readShelfPreviewDebounceMs(ls('-5')) === 100);
  check('M-8: throwing storage falls back to default', mod.readShelfPreviewDebounceMs({ getItem() { throw new Error('x'); } }) === 100);
}

const src = readFileSync(join(ROOT, 'components/controlPanelShelfPreview.tsx'), 'utf8');
check('source: ShelfPreviewFrame no longer calls getInterLayerContactAmount in its own JSX props',
  !/interLayerContactAmount=\{getInterLayerContactAmount\(config\)\}/.test(src));

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
