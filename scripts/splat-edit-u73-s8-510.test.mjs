// U7-3 S8 (#510) — 3DGS splat editing: the crop and align
// grammar additions, the edit session wiring (commit /
// restore over the shared splat-columns store), and the
// edit document (save / re-open under the S1 common
// contract). The pre-existing eight operations are pinned
// by scripts/layer1-wp10-splat-edit.test.mjs; this file
// pins what S8 adds:
//  (a) crop: a named box removes the outside rows, keeps
//      the inside rows verbatim, identity when the box
//      holds everything, null when it holds nothing;
//  (b) align: point (centroid onto the point, default the
//      origin), plane (centroid's normal coordinate onto
//      the offset), axis (each splat's principal axis onto
//      the named axis line, centres unmoved);
//  (c) session: a grammar result committed through the
//      session is what the store — and therefore the draw
//      side, which consumes the store — holds; undo /
//      redo / restore-base walk the history, and rows a
//      crop removed come back through undo; an identity
//      no-op commits nothing; a set replaced outside the
//      session re-bases it;
//  (d) document: save carries the common contract
//      (asset id, revision, provenance), refuses an
//      incomplete provenance, a continued save bumps the
//      revision under the same id, re-opening rebuilds a
//      set whose payloads equal the saved set's, and a
//      malformed document is refused whole;
//  (e) wiring: the Data Source pane renders the edit
//      surface and the surface drives all ten operations
//      plus the session and the document (source anchors).
import { build } from 'esbuild';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(mkdtempSync(join(tmpdir(), 'splat-edit-u73-s8-510-')), 'bundle.mjs');
let failures = 0;
let checks = 0;
const check = (name, cond, detail = '') => {
  checks += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
  if (!cond) failures += 1;
};
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const arrApprox = (a, b, eps = 1e-6) => a.length === b.length && a.every((v, i) => approx(v, b[i], eps));
const arrExact = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
/** The store wraps every write, so set equality is payload
 *  equality, not object identity. */
const payloadsEqual = (a, b) => !!a && !!b && a.count === b.count
  && arrExact(Array.from(a.centerData), Array.from(b.centerData))
  && arrExact(Array.from(a.paramData), Array.from(b.paramData))
  && arrExact(Array.from(a.rotData), Array.from(b.rotData))
  && arrExact(Array.from(a.colorData), Array.from(b.colorData));
const centersOf = (cols) => {
  const out = [];
  for (let i = 0; i < cols.count; i++) out.push([cols.centerData[i * 4], cols.centerData[i * 4 + 1], cols.centerData[i * 4 + 2]]);
  return out;
};
const centersApprox = (cols, expected) => {
  const actual = centersOf(cols);
  return actual.length === expected.length
    && actual.every((c, i) => arrApprox(c, expected[i], 1e-6));
};
/** Apply unit quaternion q (x,y,z,w) to vector v. */
const rotateByQuat = (v, q) => {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
};

await build({
  stdin: {
    contents: `
      export {
        parseSplatColumns, buildSplatColumns, createSplatColumnsTextures,
        getSplatColumns, setSplatColumns,
      } from './lib/gpgpuSplatColumns.ts';
      export {
        splatRowView, allSplatRows, selectSplatRowRange,
        translateSplatRows, deleteSplatRows,
        cropSplatRowsToBox, alignSplatRows,
      } from './lib/gpgpuSplatEdit.ts';
      export {
        beginSplatEditSession, endSplatEditSession,
        applySplatEdit, undoSplatEdit, redoSplatEdit, restoreSplatEditBase,
        splatEditSessionState, setSplatEditSessionDocument,
      } from './lib/gpgpuSplatEditSession.ts';
      export {
        serializeSplatEditDocument, parseSplatEditDocument,
        SPLAT_EDIT_DOCUMENT_KIND,
      } from './lib/gpgpuSplatEditDocument.ts';
    `,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: BUNDLE, logLevel: 'silent',
});
const m = await import(pathToFileURL(BUNDLE).href);
const {
  parseSplatColumns, createSplatColumnsTextures,
  getSplatColumns, setSplatColumns,
  splatRowView, allSplatRows, selectSplatRowRange,
  translateSplatRows, deleteSplatRows,
  cropSplatRowsToBox, alignSplatRows,
  beginSplatEditSession, endSplatEditSession,
  applySplatEdit, undoSplatEdit, redoSplatEdit, restoreSplatEditBase,
  splatEditSessionState, setSplatEditSessionDocument,
  serializeSplatEditDocument, parseSplatEditDocument,
  SPLAT_EDIT_DOCUMENT_KIND,
} = m;

const CSV = [
  'x,y,z,scaleX,scaleY,scaleZ,quatX,quatY,quatZ,quatW,opacity,colorR,colorG,colorB',
  '0,0,0,3,1,1,0,0,0,1,0.9,1,0.5,0.25',
  '2,0,0,1,2,1,0,0,0,1,0.8,0.2,0.4,0.6',
  '4,0,0,1,1,1,0,0,0,1,0.7,0.3,0.3,0.3',
  '10,5,5,1,1,4,0,0,0,1,0.6,0.9,0.1,0.2',
  '-3,2,1,2,2,2,0,0,0,1,0.5,0.5,0.5,0.5',
  '1,1,1,1,3,1,0,0,0,1,0.4,0.7,0.7,0.1',
].join('\n');

const base = parseSplatColumns(CSV);
check('土台: CSV から6点のスプラット列が組める', !!base && base.count === 6);

/* ---------------- (a) crop ---------------- */
{
  const cropped = cropSplatRowsToBox(base, { min: [-1, -1, -1], max: [5, 1, 1] });
  check('crop: 箱の内側の行だけが残る（4点）', !!cropped && cropped.count === 4);
  check(
    'crop: 残る中心は元の行0・1・2・5の順',
    !!cropped && centersApprox(cropped, [[0, 0, 0], [2, 0, 0], [4, 0, 0], [1, 1, 1]]),
  );
  check(
    'crop: 残った行の他チャネルが元のまま（行5の scale／opacity）',
    !!cropped && arrApprox(splatRowView(cropped, 3).scale, [1, 3, 1]) && approx(splatRowView(cropped, 3).opacity, 0.4),
  );
  check('crop: 結果の版は土台+1', !!cropped && cropped.version === base.version + 1);
  check('crop: 入力は書き換わらない', base.count === 6 && centersApprox(base, [[0, 0, 0], [2, 0, 0], [4, 0, 0], [10, 5, 5], [-3, 2, 1], [1, 1, 1]]));
  check(
    'crop: 全てを含む箱は恒等（同じオブジェクト）',
    cropSplatRowsToBox(base, { min: [-100, -100, -100], max: [100, 100, 100] }) === base,
  );
  check(
    'crop: 何も含まない箱は null（空の列形は無い）',
    cropSplatRowsToBox(base, { min: [100, 100, 100], max: [200, 200, 200] }) === null,
  );
}

/* ---------------- (b) align ---------------- */
{
  const first3 = selectSplatRowRange(base, 0, 3);
  const toPoint = alignSplatRows(base, first3, { kind: 'point', point: [2, 3, 0] });
  check(
    'align点: 選択の重心が指定点へ（中心が (0,3,0) (2,3,0) (4,3,0)）',
    !!toPoint && centersApprox(toPoint, [[0, 3, 0], [2, 3, 0], [4, 3, 0], [10, 5, 5], [-3, 2, 1], [1, 1, 1]]),
  );
  const toOrigin = alignSplatRows(base, first3, { kind: 'point' });
  check(
    'align点: 基準なしは原点（既定）',
    !!toOrigin && centersApprox(toOrigin, [[-2, 0, 0], [0, 0, 0], [2, 0, 0], [10, 5, 5], [-3, 2, 1], [1, 1, 1]]),
  );
  check(
    'align点: 既に重心が点の上なら恒等',
    alignSplatRows(base, first3, { kind: 'point', point: [2, 0, 0] }) === base,
  );
  const toPlane = alignSplatRows(base, allSplatRows(base), { kind: 'plane', plane: 'xy', offset: 2 });
  const centroidZ = toPlane ? centersOf(toPlane).reduce((s, c) => s + c[2], 0) / toPlane.count : NaN;
  check('align平面: 重心の法線座標がオフセットと一致', approx(centroidZ, 2, 1e-5), `centroidZ=${centroidZ}`);
  check(
    'align平面: 面内の位置は変わらない（x の重心は不変）',
    !!toPlane && approx(centersOf(toPlane).reduce((s, c) => s + c[0], 0) / toPlane.count, 14 / 6, 1e-5),
  );
  const row0 = selectSplatRowRange(base, 0, 1);
  const toAxis = alignSplatRows(base, row0, { kind: 'axis', axis: [0, 1, 0] });
  const view0 = toAxis ? splatRowView(toAxis, 0) : null;
  const principalAfter = view0 ? rotateByQuat([1, 0, 0], view0.quat) : null;
  check(
    'align軸: 主軸（scale最大の軸）が指定軸の線に乗る',
    !!principalAfter && approx(Math.abs(principalAfter[1]), 1, 1e-6) && approx(principalAfter[0], 0, 1e-6) && approx(principalAfter[2], 0, 1e-6),
    JSON.stringify(principalAfter),
  );
  check('align軸: 中心と scale は動かない', !!toAxis && centersApprox(toAxis, centersOf(base)) && arrApprox(splatRowView(toAxis, 0).scale, [3, 1, 1]));
  const row5 = selectSplatRowRange(base, 5, 6);
  check(
    'align軸: 既に軸に乗っている行だけの選択は恒等',
    alignSplatRows(base, row5, { kind: 'axis', axis: [0, 1, 0] }) === base,
  );
  check(
    'align軸: ゼロベクトルの軸は恒等（方向を名指さない）',
    alignSplatRows(base, row0, { kind: 'axis', axis: [0, 0, 0] }) === base,
  );
  check(
    'align: 空の選択は恒等',
    alignSplatRows(base, new Set(), { kind: 'point', point: [9, 9, 9] }) === base,
  );
}

/* ---------------- (c) session wiring ---------------- */
{
  setSplatColumns(base);
  const loaded = getSplatColumns();
  beginSplatEditSession();
  let state = splatEditSessionState();
  check('session: 開始直後は active・未変更・undo不可', state.active && !state.edited && !state.canUndo && state.current === loaded);

  const moved = translateSplatRows(loaded, allSplatRows(loaded), [1, 0, 0]);
  check('session: 文法結果の確定が true', applySplatEdit(moved) === true);
  const afterMove = getSplatColumns();
  check(
    'session: ストア（＝表示の消費先）が編集後の形を持つ',
    !!afterMove && centersApprox(afterMove, [[1, 0, 0], [3, 0, 0], [5, 0, 0], [11, 5, 5], [-2, 2, 1], [2, 1, 1]]),
  );
  check('session: 編集形は描画の消費（テクスチャ生成）に通る', !!afterMove && !!createSplatColumnsTextures(afterMove));
  state = splatEditSessionState();
  check('session: 確定後は変更あり・undo可', state.edited && state.canUndo && state.undoDepth === 1);

  const noop = translateSplatRows(afterMove, new Set(), [5, 5, 5]);
  check('session: 恒等 no-op は確定されない', noop === afterMove && applySplatEdit(noop) === false && splatEditSessionState().undoDepth === 1);

  const cropped = cropSplatRowsToBox(afterMove, { min: [-1, -1, -1], max: [6, 1, 1] });
  check('session: crop の確定で外側の行が場面から消える', applySplatEdit(cropped) === true && getSplatColumns()?.count === 4);
  check('session: undo で crop された行が戻る', undoSplatEdit() === true && getSplatColumns()?.count === 6
    && centersApprox(getSplatColumns(), [[1, 0, 0], [3, 0, 0], [5, 0, 0], [11, 5, 5], [-2, 2, 1], [2, 1, 1]]));
  check('session: redo で crop が再び効く', redoSplatEdit() === true && getSplatColumns()?.count === 4);
  check('session: undo を重ねると読み込み時点へ戻る', undoSplatEdit() === true && undoSplatEdit() === true
    && payloadsEqual(getSplatColumns(), loaded) && splatEditSessionState().edited === false);

  // restore-base in one step, after two commits
  applySplatEdit(translateSplatRows(loaded, allSplatRows(loaded), [0, 7, 0]));
  applySplatEdit(deleteSplatRows(getSplatColumns(), selectSplatRowRange(getSplatColumns(), 0, 2)));
  check('session: 復元（読み込み時点）で一括で戻る', restoreSplatEditBase() === true && payloadsEqual(getSplatColumns(), loaded));
  check('session: 復元自体も undo で戻せる', undoSplatEdit() === true && getSplatColumns()?.count === 4);

  // delete-all commit: the empty set is a real commit
  const all = getSplatColumns();
  const emptied = deleteSplatRows(all, allSplatRows(all));
  check('session: 全削除の文法結果は null', emptied === null);
  check('session: null の確定で場面が空になる', applySplatEdit(emptied) === true && getSplatColumns() === null);
  check('session: 空からの undo で集合が戻る', undoSplatEdit() === true && getSplatColumns()?.count === 4);

  // an outside replacement re-bases the session
  const other = parseSplatColumns(CSV);
  setSplatColumns(other);
  state = splatEditSessionState();
  check(
    'session: 外部からの差し替えで再土台化（履歴と変更印が消える）',
    state.current !== loaded && state.canUndo === false && state.edited === false,
  );
  endSplatEditSession();
  check('session: 終了で inactive', splatEditSessionState().active === false);
  setSplatColumns(null);
}

/* ---------------- (d) document ---------------- */
{
  const save = serializeSplatEditDocument(base, {
    provenance: { fileName: 'scene.ply', source: 'unit-test' },
    now: new Date(2026, 11, 25, 12, 0, 0),
  });
  check('文書: 保存ができる', !!save);
  check('文書: kind と版が固定形', !!save && save.document.kind === SPLAT_EDIT_DOCUMENT_KIND && save.document.version === 1);
  check('文書: 資産IDは取り込み日＋連番の形・版は1', !!save && /^\d{8}-\d{4}$/.test(save.asset.assetId) && save.asset.revision === 1, save?.asset.assetId);
  check(
    '文書: 来歴（元のファイル名・取得元・時刻）が残る',
    !!save && save.document.provenance.fileName === 'scene.ply'
      && save.document.provenance.source === 'unit-test'
      && save.document.provenance.ingestedAt === new Date(2026, 11, 25, 12, 0, 0).toISOString(),
  );
  check('文書: 座標規約は製品規約（右手・Y上・メートル）', !!save
    && save.document.coordinate.upAxis === 'y'
    && save.document.coordinate.handedness === 'right'
    && save.document.coordinate.unit === 'm');
  check('文書: 表は列と全行を保持する', !!save && save.document.table.columns.length === 14 && save.document.table.rows.length === 6);

  const reopened = save ? parseSplatEditDocument(save.text) : null;
  check('文書: 読み戻しができる', !!reopened && reopened.columns.count === 6);
  check(
    '文書: 読み戻した集合のペイロードが保存前と完全一致',
    !!reopened
      && arrExact(Array.from(reopened.columns.centerData), Array.from(base.centerData))
      && arrExact(Array.from(reopened.columns.paramData), Array.from(base.paramData))
      && arrExact(Array.from(reopened.columns.rotData), Array.from(base.rotData))
      && arrExact(Array.from(reopened.columns.colorData), Array.from(base.colorData)),
  );
  check('文書: 読み戻しで資産と来歴が引き継がれる', !!reopened
    && reopened.document.asset.assetId === save.asset.assetId
    && reopened.document.asset.revision === 1
    && reopened.document.provenance.fileName === 'scene.ply');

  const save2 = save
    ? serializeSplatEditDocument(reopened.columns, { asset: save.asset, provenance: { fileName: 'scene.ply', source: 'unit-test' } })
    : null;
  check('文書: 同じ資産の継続保存は版+1・ID不変', !!save2 && save2.asset.revision === 2 && save2.asset.assetId === save.asset.assetId);

  check('文書: 来歴なし（ファイル名空）は保存を拒否', serializeSplatEditDocument(base, { provenance: { fileName: '', source: 'x' } }) === null);
  check('文書: 来歴なし（取得元空）は保存を拒否', serializeSplatEditDocument(base, { provenance: { fileName: 'x', source: ' ' } }) === null);
  check('文書: 空の集合は保存を拒否', serializeSplatEditDocument(null, { provenance: { fileName: 'x', source: 'y' } }) === null);

  check('文書: JSONでない入力は拒否', parseSplatEditDocument('not json') === null);
  const tampered = (mutate) => {
    const doc = JSON.parse(save.text);
    mutate(doc);
    return JSON.stringify(doc);
  };
  check('文書: kind が違えば拒否', parseSplatEditDocument(tampered((d) => { d.kind = 'other'; })) === null);
  check('文書: 来歴の欠けた文書は拒否', parseSplatEditDocument(tampered((d) => { delete d.provenance.source; })) === null);
  check('文書: 版0の文書は拒否', parseSplatEditDocument(tampered((d) => { d.asset.revision = 0; })) === null);
  check('文書: 数値でないセルを含む文書は拒否', parseSplatEditDocument(tampered((d) => { d.table.rows[0][0] = 'x'; })) === null);
  check('文書: 行が空の文書は拒否', parseSplatEditDocument(tampered((d) => { d.table.rows = []; })) === null);

  const reedited = reopened ? translateSplatRows(reopened.columns, allSplatRows(reopened.columns), [0, 0, 3]) : null;
  check(
    '文書: 読み戻した集合は再編集できる（文法が効く）',
    !!reedited && reedited.count === 6 && centersApprox(reedited, [[0, 0, 3], [2, 0, 3], [4, 0, 3], [10, 5, 8], [-3, 2, 4], [1, 1, 4]]),
  );
}

/* ---------------- (e) wiring anchors ---------------- */
{
  const dataSource = readFileSync(join(ROOT, 'components/controlPanelDataSourceSection.tsx'), 'utf8');
  const panel = readFileSync(join(ROOT, 'components/controlPanelSplatEditSection.tsx'), 'utf8');
  check('配線: Data Source 面が編集小節を描画する', dataSource.includes("from './controlPanelSplatEditSection'") && dataSource.includes('<SplatEditSection'));
  const ops = [
    'selectSplatRowRange', 'selectSplatChannelRange', 'invertSplatSelection',
    'deleteSplatRows', 'duplicateSplatRows', 'translateSplatRows', 'rotateSplatRows',
    'scaleSplatRows', 'setSplatOpacity', 'multiplySplatOpacity', 'multiplySplatColor',
    'cropSplatRowsToBox', 'alignSplatRows',
  ];
  check('配線: 編集面が全操作（選択系＋8操作＋crop＋align）を駆動する', ops.every((name) => panel.includes(name)), ops.filter((n) => !panel.includes(n)).join(','));
  check(
    '配線: 編集面がセッション（確定・復元）と文書（保存・再編集）を駆動する',
    ['applySplatEdit', 'undoSplatEdit', 'redoSplatEdit', 'restoreSplatEditBase', 'serializeSplatEditDocument', 'parseSplatEditDocument']
      .every((name) => panel.includes(name)),
  );
}

console.log(`splat-edit-u73-s8-510: ${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
