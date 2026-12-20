// med18r-share-residuals.test.mjs — MED-18R dedicated tests.
// MED-18R is the reduced re-expression of MED-18 (recovery block 2,
// #140): of the three residuals left over after REVIEW2 S5 landed
// the same findings in a different form, two were verified absent
// from the current code and are fixed here; the third (scene-stamp
// staleness refusal) was verified already satisfied by the caller
// side currency guard, so this file also pins that guard's shape as
// the basis for dropping it.
//
// 2026-12-14 fix (residual-1 follow-up): the retry opened by
// residual 1 gets two guards, pinned in Part D as behaviour.
// Path 2 — a late hit must not morph over a scene the visitor has
// started editing: the pending application is withdrawn (the hash
// is settled, so the retry stops) instead. Path 1 — the retry has
// no count/interval cap by design; it continues only while the
// preset is still missing, the scene is unedited, and the visitor
// is still in shared view (leaving shared view withdraws the
// pending application rather than pulling the visitor back in).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
let failures = 0;
const check = (name, cond) => {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name}`); }
};

// Extract the brace-balanced body that starts at `startIdx`
// (which must point just past the opening brace).
const extractBody = (src, startIdx) => {
  let depth = 1;
  let i = startIdx;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') depth -= 1;
    i += 1;
  }
  return src.slice(startIdx, i - 1);
};

// ---------------------------------------------------------------------------
// Residual 1 (App.tsx): a catalog miss must not settle the share hash,
// so a later pass can land the link when the preset appears in the
// local library. The .then((rec) => ...) handler is extracted from
// the real source and executed against stubs.
// ---------------------------------------------------------------------------
{
  const app = readFileSync(join(root, 'App.tsx'), 'utf8');
  const callIdx = app.indexOf('fetchCatalogPreset(parsed.id)');
  check('App still resolves unresolved #p= links via fetchCatalogPreset', callIdx >= 0);
  const thenIdx = app.indexOf('.then((rec) => {', callIdx);
  check('catalog completion handler found', thenIdx >= 0);
  const body = extractBody(app, thenIdx + '.then((rec) => {'.length);
  check('handler body extracted (mentions the handled marker)',
    body.includes('shareHandledHashRef'));

  const runHandler = (rec, opts = {}) => {
    const state = {
      marker: null,
      morphs: [],
      presetAdds: 0,
      decls: 0,
      resets: 0,
      pending: { hash: '#p=xyz', scene: { tag: 'scene-at-open' } },
    };
    const shareHandledHashRef = {
      get current() { return state.marker; },
      set current(v) { state.marker = v; },
    };
    const sharePendingRef = {
      get current() { return state.pending; },
      set current(v) { state.pending = v; },
    };
    const fn = new Function(
      'rec', 'cancelled', 'shareHandledHashRef', 'sharePendingRef', 'shareHash',
      'setPresets', 'applyConfigMorph', 'presetBlendDuration', 'applyPresetDeclarations',
      'isSharedView', 'shareSceneEdited', 'requestSceneAutoRotationReset',
      'safeApplySharedConfig', 'notifyShareFailure',
      body,
    );
    fn(
      rec, false, shareHandledHashRef, sharePendingRef, '#p=xyz',
      () => { state.presetAdds += 1; },
      (config, dur, id) => { state.morphs.push(id); },
      0,
      () => { state.decls += 1; },
      () => opts.shared !== false,
      () => opts.edited === true,
      () => { state.resets += 1; },
      (config, apply) => { apply(config); return true; },
      () => {},
    );
    return state;
  };

  const miss = runHandler(null);
  check('catalog miss (rec = null) does NOT settle the hash', miss.marker === null);
  check('catalog miss applies nothing', miss.morphs.length === 0 && miss.presetAdds === 0);
  check('catalog miss keeps the pending application open', miss.pending !== null);
  check('catalog miss requests no auto-rotation reset (#292)', miss.resets === 0);

  const hit = runHandler({ id: 'xyz', config: { a: 1 } });
  check('catalog hit settles the hash', hit.marker === '#p=xyz');
  check('catalog hit applies the resolved preset', hit.morphs.length === 1 && hit.morphs[0] === 'xyz');
  check('catalog hit clears the pending application', hit.pending === null);
  check('catalog hit requests the auto-rotation reset exactly once (#292)', hit.resets === 1);

  // The retry vehicle: the share effect re-runs when `presets` changes.
  check('share effect still re-runs on presets changes (the retry path)',
    app.includes('presets, setLibraryNotice, setPresets, shareHash]'));

  // -------------------------------------------------------------------------
  // Part D (2026-12-14 fix): the late-application guards, as behaviour.
  // The same extracted handler is driven through the two-pass flow:
  // a miss first (the wait opens), then a late hit under each guard
  // condition.
  // -------------------------------------------------------------------------
  const lateHitEdited = runHandler({ id: 'xyz', config: { a: 1 } }, { edited: true });
  check('late hit + scene edited: the preset is NOT applied',
    lateHitEdited.morphs.length === 0 && lateHitEdited.presetAdds === 0);
  check('late hit + scene edited: the pending application is withdrawn (hash settled, retry stops)',
    lateHitEdited.marker === '#p=xyz' && lateHitEdited.pending === null);
  check('late hit + scene edited: no auto-rotation reset is requested (#292: the guard returns before the issuance)',
    lateHitEdited.resets === 0);

  const lateHitExited = runHandler({ id: 'xyz', config: { a: 1 } }, { shared: false });
  check('late hit + shared view left: the preset is NOT applied',
    lateHitExited.morphs.length === 0 && lateHitExited.presetAdds === 0);
  check('late hit + shared view left: the pending application is withdrawn',
    lateHitExited.marker === '#p=xyz' && lateHitExited.pending === null);
  check('late hit + shared view left: no auto-rotation reset is requested (#292)',
    lateHitExited.resets === 0);

  const lateHitClean = runHandler({ id: 'xyz', config: { a: 1 } }, { edited: false, shared: true });
  check('late hit + scene untouched + still in shared view: the preset IS applied',
    lateHitClean.morphs.length === 1 && lateHitClean.morphs[0] === 'xyz');
  check('late hit + scene untouched + still in shared view: the auto-rotation reset is requested exactly once (#292)',
    lateHitClean.resets === 1);

  // The edit guard itself, extracted from the real source and
  // executed: identity against the scene at open, with the app's
  // own untouched defaults (initial placeholder / starter fill-in)
  // exempted — the same identity test those installs use.
  const guardIdx = app.indexOf('const shareSceneEdited = (): boolean => {');
  check('shareSceneEdited guard is defined in the share effect', guardIdx >= 0);
  if (guardIdx >= 0) {
    const guardBody = extractBody(app, guardIdx + 'const shareSceneEdited = (): boolean => {'.length);
    const guard = new Function(
      'sharePendingRef', 'shareHash', 'latestConfigRef', 'initialConfigRef', 'starterConfigRef',
      guardBody,
    );
    const sceneAtOpen = { tag: 'open' };
    const initialScene = { tag: 'initial' };
    const starterScene = { tag: 'starter' };
    const editedScene = { tag: 'edited' };
    const runGuard = (pending, scene) => guard(
      { current: pending },
      '#p=xyz',
      { current: scene },
      { current: initialScene },
      { current: starterScene },
    );
    check('guard: no pending application -> not edited',
      runGuard(null, editedScene) === false);
    check('guard: pending for a different hash -> not edited',
      runGuard({ hash: '#p=other', scene: sceneAtOpen }, editedScene) === false);
    check('guard: scene unchanged since the link opened -> not edited',
      runGuard({ hash: '#p=xyz', scene: sceneAtOpen }, sceneAtOpen) === false);
    check('guard: scene is the untouched initial placeholder -> not edited',
      runGuard({ hash: '#p=xyz', scene: sceneAtOpen }, initialScene) === false);
    check('guard: scene is the starter fill-in object -> not edited',
      runGuard({ hash: '#p=xyz', scene: sceneAtOpen }, starterScene) === false);
    check('guard: scene replaced by a new object -> edited',
      runGuard({ hash: '#p=xyz', scene: sceneAtOpen }, editedScene) === true);
  }

  // Wiring pins for the paths that cannot be extracted as a unit:
  // the withdrawal on leaving shared view happens before the
  // effect can re-enter it, the pending record is taken when the
  // wait begins, and every preset apply site honours the guard.
  check('App imports isSharedView from lib/shareLink',
    /import \{[^}]*\bisSharedView\b[^}]*\} from '\.\/lib\/shareLink'/.test(app));
  const withdrawIdx = app.indexOf('pending.hash === shareHash && !isSharedView()');
  const enterIdx = app.indexOf('enterSharedView();');
  check('leaving shared view withdraws the pending application before any re-entry',
    withdrawIdx >= 0 && enterIdx >= 0 && withdrawIdx < enterIdx);
  check('the pending record captures the scene when the wait begins',
    app.includes('sharePendingRef.current = { hash: shareHash, scene: latestConfigRef.current }'));
  const localIdx = app.indexOf('const local = presets.find');
  const localMorphIdx = app.indexOf('safeApplySharedConfig(local.config', localIdx);
  const localGuardIdx = app.indexOf('if (shareSceneEdited())', localIdx);
  check('the local-library apply site honours the edit guard before morphing',
    localIdx >= 0 && localGuardIdx > localIdx && localGuardIdx < localMorphIdx);
  const starterIdx = app.indexOf('const hit = starter.presets.find');
  const starterMorphIdx = app.indexOf('safeApplySharedConfig(hit.config', starterIdx);
  const starterGuardIdx = app.indexOf('!isSharedView() || shareSceneEdited()', starterIdx);
  check('the starter-library apply site honours both guards before morphing',
    starterIdx >= 0 && starterGuardIdx > starterIdx && starterGuardIdx < starterMorphIdx);
  check('the retry claim limit is stated in the source (no count/interval cap, bounded by library changes)',
    app.includes('no retry count or interval cap'));
}

// ---------------------------------------------------------------------------
// Residual 2 (ControlPanel.tsx): the preset-record classification in
// resolveSceneLink must match the content type case-insensitively.
// The real condition expression is extracted and evaluated.
// ---------------------------------------------------------------------------
{
  const panel = readFileSync(join(root, 'components/ControlPanel.tsx'), 'utf8');
  const m = panel.match(/if \((r\.ok && \(r\.headers\.get\('content-type'\) \|\| ''\)[^)]*\)\.includes\('json'\))\) \{/);
  check('classification condition found in resolveSceneLink', !!m);
  const expr = m[1];
  check('classification lowercases the content type (the MED-18R fix)',
    expr.includes('.toLowerCase()'));
  const classify = new Function('r', `return (${expr});`);
  const resp = (ok, ct) => ({ ok, headers: { get: (n) => (n === 'content-type' ? ct : null) } });
  check('200 + application/json parses', classify(resp(true, 'application/json; charset=utf-8')) === true);
  check("200 + Application/JSON (mixed case) parses", classify(resp(true, 'Application/JSON')) === true);
  check('200 + APPLICATION/JSON (upper case) parses', classify(resp(true, 'APPLICATION/JSON')) === true);
  check('404 + application/json does NOT parse', classify(resp(false, 'application/json')) === false);
  check('200 + text/html does not parse', classify(resp(true, 'text/html')) === false);
  check('200 + missing content-type does not parse', classify(resp(true, null)) === false);
}

// ---------------------------------------------------------------------------
// Residual 3 basis pin: the scene-stamp staleness refusal was dropped
// from MED-18R because the successor form's caller-side currency
// guard (beginShareAction) already discards a resolution whose scene
// changed mid-flight, at every call site. Pin that shape so a future
// change that removes the guard fails loudly here.
// ---------------------------------------------------------------------------
{
  const panel = readFileSync(join(root, 'components/ControlPanel.tsx'), 'utf8');
  check('beginShareAction guard is defined', panel.includes('const beginShareAction'));
  const callSites = [...panel.matchAll(/await resolveSceneLink\(\)/g)];
  check('resolveSceneLink has exactly 3 call sites', callSites.length === 3);
  const allGuarded = callSites.every((mm) => {
    const before = panel.slice(Math.max(0, mm.index - 200), mm.index);
    const after = panel.slice(mm.index, mm.index + 80);
    // U1 finding 7: the OBS-URL copy site takes the guard with an explicit
    // { sceneBound: false } option (latest-action-only), so match the call, not the empty arg list.
    return before.includes('beginShareAction(') && after.includes('if (!isCurrentAction()) return;');
  });
  check('every call site takes the guard first and checks it right after resolving', allGuarded);
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
