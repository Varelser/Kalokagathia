import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CouplingRegistry,
  productPairsAsRegistered,
  productCouplingRegistry,
  couplingCalibrationScale,
  demFlipGridPair,
  gridTrilinearWeights,
  gridCellCenter,
  gridCellIndex,
  stepDemFlipGridTwin,
  totalGridTwinMomentum,
  norm,
  sub,
  type CouplingPairRegistration,
  type GridTwinWorld,
  type Vec3,
} from '../lib/coupling.ts';

const err = (a: Vec3, b: Vec3) => norm(sub(a, b));
const ZERO: Vec3 = [0, 0, 0];

// --- 登録 ---------------------------------------------------------------

test('登録: dem-flip-grid は two-way の最低条件を通り、既存登録の内容は不変', () => {
  // 製品登録のスナップショット（配線単位の着手時点の productPairsAsRegistered() の実物）。
  // 先行単位時点の4件は1文字も変えず、本対の登録を末尾へ加えた形であり、
  // 先行4件がこの形で残っていること自体が「既存登録の内容は不変」の実証になる。
  const snapshot: CouplingPairRegistration[] = [
    {
      id: 'field-rigid-curl',
      a: 'field',
      b: 'rigid',
      direction: 'one-way',
      exchanged: [
        { kind: 'acceleration-sample', to: 'rigid', hasReaction: false },
        { kind: 'torque-impulse', to: 'rigid', hasReaction: false },
      ],
      dtPolicy: { mode: 'independent' },
      stageOrder: 1,
      enabled: true,
      calibration: {
        scale: 20.0 * 60.0,
        note: 'stage 1/1b の実物: a = sample * curlStrength * 20.0 * 60.0 * forceScale。forceScale が校正ダイヤル',
      },
    },
    {
      id: 'rigid-particle-contact-legacy',
      a: 'particle',
      b: 'rigid',
      direction: 'one-way',
      exchanged: [{ kind: 'impulse', to: 'particle', hasReaction: false }],
      dtPolicy: { mode: 'independent' },
      stageOrder: 2,
      enabled: true,
      calibration: {
        scale: 1,
        note: 'stage 2 の実物: 押し出し＋速度反射は粒子側のみ。剛体への反作用なし（= 本 twin の対照版）',
      },
    },
    {
      id: 'grid-particle-flip-pyro',
      a: 'grid',
      b: 'particle',
      direction: 'one-way',
      exchanged: [{ kind: 'force', to: 'particle', hasReaction: false }],
      dtPolicy: { mode: 'independent' },
      stageOrder: 3,
      enabled: true,
      calibration: {
        scale: 1,
        note: 'FLIP G2P / Phlox 格子連成キーの実物: 格子→粒子が主。粒子→格子は FLIP 内部 P2G 止まり',
      },
    },
    {
      id: 'rigid-particle-contact',
      a: 'particle',
      b: 'rigid',
      direction: 'two-way',
      exchanged: [
        { kind: 'impulse', to: 'particle', hasReaction: true },
        { kind: 'torque-impulse', to: 'rigid', hasReaction: true },
      ],
      dtPolicy: { mode: 'shared', dt: 1 / 60 },
      stageOrder: 2,
      enabled: true,
      calibration: {
        scale: 60,
        note: '製品配線（U3-1）: 自由粒子が剛体の球に当たった時の速度変化（m=1）と等大逆符号の並進撃力を、次の剛体ステップで一度だけ剛体へ加える（scale は solver で一度だけ掛ける。角撃力は加えない。反作用キー gpgpuRigidFreeReaction が ON・WebGL 経路のときだけ）。twin（collideParticleWithBodiesTwin）は接触点の角インパルスも記録するが、製品配線は返さない',
      },
    },
    {
      id: 'dem-flip-grid',
      a: 'dem',
      b: 'grid',
      direction: 'two-way',
      exchanged: [
        { kind: 'impulse', to: 'grid', hasReaction: true },
        { kind: 'impulse', to: 'dem', hasReaction: true },
      ],
      dtPolicy: { mode: 'shared', dt: 1 / 60 },
      stageOrder: 3,
      enabled: true,
      calibration: {
        scale: 1,
        note: 'DEM⇄FLIP 格子連成（基-1 第2対）: DEM の質量はプラン由来の製品単位、格子の質量は ρ×セル体積×占有率で同じ単位に定義でき、寄せる変換定数は無い。場面ごとの利得が必要になったら第1対の作法（登録簿へ寄せ＋校正ラダー）で扱う',
      },
    },
  ];
  assert.deepEqual(productPairsAsRegistered(), snapshot);

  const pair = demFlipGridPair();
  assert.equal(pair.id, 'dem-flip-grid');
  assert.equal(pair.a, 'dem');
  assert.equal(pair.b, 'grid');
  assert.equal(pair.direction, 'two-way');
  assert.deepEqual(pair.dtPolicy, { mode: 'shared', dt: 1 / 60 });
  assert.equal(pair.stageOrder, 3);
  assert.equal(pair.calibration.scale, 1);
  assert.deepEqual(pair.exchanged, [
    { kind: 'impulse', to: 'grid', hasReaction: true },
    { kind: 'impulse', to: 'dem', hasReaction: true },
  ]);

  // 製品登録簿（本対を含む）をそのまま登録しても two-way の最低条件を
  // 通り、実行順は stageOrder 昇順（同順なら id 順）で格子連成の帯（3）
  // に並ぶ。
  const reg = new CouplingRegistry();
  for (const p of productPairsAsRegistered()) reg.register(p);
  assert.deepEqual(
    reg.list().map((p) => p.id),
    [
      'field-rigid-curl',
      'rigid-particle-contact',
      'rigid-particle-contact-legacy',
      'dem-flip-grid',
      'grid-particle-flip-pyro',
    ],
  );
  // 重複 ID は例外（既存の検証が本対にも効く）
  assert.throws(() => reg.register(demFlipGridPair()), /duplicate/);

  // 配線単位で製品配線が成立したため、実行時参照口（製品登録簿）にも
  // 収載済みで、校正係数は登録どおり 1 が引ける。
  assert.equal(productCouplingRegistry().get('dem-flip-grid')?.id, 'dem-flip-grid');
  assert.equal(couplingCalibrationScale('dem-flip-grid'), 1);
});

// --- deposit 重み -----------------------------------------------------------

test('deposit 重み: 総和は 1（ドメイン外でも）、セルは範囲内', () => {
  const w: GridTwinWorld = { particles: [], n: 4, extent: 1, density: 2, exchanges: [] };
  const positions: Vec3[] = [
    [0, 0, 0],
    [0.37, -0.62, 0.91],
    [-0.99, 0.99, -0.99],
    [5, 0, 0], // ドメイン外（クランプで境界セルへ寄る）
    [0, -7.5, 2.25],
  ];
  for (const pos of positions) {
    const ws = gridTrilinearWeights(w, pos);
    const sum = ws.reduce((s, e) => s + e.weight, 0);
    assert.ok(Math.abs(sum - 1) < 1e-15, `weight sum for ${pos}: ${sum}`);
    for (const e of ws) {
      assert.ok(e.cellIndex >= 0 && e.cellIndex < 64, `cellIndex ${e.cellIndex}`);
      assert.ok(e.weight > 0 && e.weight <= 1);
    }
  }
});

// --- 場面の生成 ---------------------------------------------------------------

// 液体粒子の質量 0.125 は ρ=2 × 粒子体積 0.0625（設計 §4 の定義どおり、
// 場面側が ρ × 粒子体積として与える）。
function mixedWorld(): GridTwinWorld {
  return {
    n: 4,
    extent: 1,
    density: 2,
    particles: [
      { pos: [-0.6, -0.2, 0.1], vel: [1.5, 0.5, -0.25], mass: 2, kind: 'dem' },
      { pos: [0.3, 0.55, -0.4], vel: [-1, 2, 0.75], mass: 3, kind: 'dem' },
      { pos: [0.75, -0.65, 0.6], vel: [0.25, -1.5, 1], mass: 1.5, kind: 'dem' },
      { pos: [-0.15, 0.3, 0.45], vel: [2, -0.5, 0.5], mass: 0.125, kind: 'liquid' },
      { pos: [0.5, 0.1, -0.7], vel: [-0.75, 1, -2], mass: 0.125, kind: 'liquid' },
      { pos: [-0.8, 0.8, -0.15], vel: [1, 1, 1], mass: 0.125, kind: 'liquid' },
      { pos: [0.05, -0.45, -0.55], vel: [-2, 0.25, 1.5], mass: 0.125, kind: 'liquid' },
    ],
    exchanges: [],
  };
}

// 中心から外向きに広がる速度場（発散を持つ。射影が実際に働く場面）。
function radialWorld(): GridTwinWorld {
  const out = (pos: Vec3, speed: number, mass: number, kind: 'dem' | 'liquid') => {
    const l = Math.hypot(pos[0], pos[1], pos[2]);
    return {
      pos,
      vel: [(pos[0] / l) * speed, (pos[1] / l) * speed, (pos[2] / l) * speed] as Vec3,
      mass,
      kind,
    };
  };
  return {
    n: 4,
    extent: 1,
    density: 2,
    particles: [
      out([0.45, 0.1, -0.2], 2.0, 2, 'dem'),
      out([-0.5, -0.3, 0.25], 1.6, 3, 'dem'),
      out([0.1, -0.55, -0.45], 2.4, 1.5, 'dem'),
      out([-0.2, 0.5, 0.5], 1.8, 0.125, 'liquid'),
      out([0.55, 0.4, 0.15], 2.2, 0.125, 'liquid'),
      out([-0.35, -0.6, -0.3], 1.4, 0.125, 'liquid'),
    ],
    exchanges: [],
  };
}

// --- 交換レコード -------------------------------------------------------------

test('交換レコード: 不変条件 impulseOnBody = -impulseOnParticle、重心と代表セルが重みから再現できる', () => {
  const w = mixedWorld();
  const report = stepDemFlipGridTwin(w, { dt: 1 / 240, project: false, step: 0 });
  // DEM 粒子 3 件分だけレコードが立つ（液体分は既存 FLIP G2P 側の話）
  assert.equal(report.exchanges.length, 3);
  for (const e of report.exchanges) {
    assert.equal(e.pairId, 'dem-flip-grid');
    assert.equal(e.step, 0);
    for (let a = 0; a < 3; a++) {
      // 符号反転は IEEE 754 で厳密（x + (-x) = 0、ゼロの符号含む）
      assert.equal(e.impulseOnBody[a] + e.impulseOnParticle[a], 0);
    }
    // 寄与重心と代表セルは、ステップ後の粒子位置から重みで独立に再現できる
    const p = w.particles[e.particleIndex];
    assert.equal(p.kind, 'dem');
    const ws = gridTrilinearWeights(w, p.pos);
    let centroid: Vec3 = [0, 0, 0];
    for (const { cellIndex, weight } of ws) {
      const c = gridCellCenter(w, cellIndex);
      centroid = [centroid[0] + c[0] * weight, centroid[1] + c[1] * weight, centroid[2] + c[2] * weight];
    }
    assert.ok(err(e.contactPoint, centroid) < 1e-12, `centroid mismatch: ${err(e.contactPoint, centroid)}`);
    const h = (2 * w.extent) / w.n;
    const clampI = (i: number) => Math.min(Math.max(i, 0), w.n - 1);
    const expectedCell = gridCellIndex(
      w.n,
      clampI(Math.floor((centroid[0] + w.extent) / h)),
      clampI(Math.floor((centroid[1] + w.extent) / h)),
      clampI(Math.floor((centroid[2] + w.extent) / h)),
    );
    assert.equal(e.cellIndex, expectedCell);
  }
  // 反応の帳簿: Σ impulseOnBody = −(DEM 粒子が受けた J の総和)
  let sumJ: Vec3 = [0, 0, 0];
  for (const e of report.exchanges) {
    sumJ = [sumJ[0] + e.impulseOnParticle[0], sumJ[1] + e.impulseOnParticle[1], sumJ[2] + e.impulseOnParticle[2]];
  }
  assert.ok(err(report.reactionTotal, [-sumJ[0], -sumJ[1], -sumJ[2]]) < 1e-12);
});

// --- 場面A: 解が恒等なら交換のみで運動量が保存する ----------------------------

test('場面A（解=恒等）: deposit の閉じと全系の線運動量保存', () => {
  const w = mixedWorld();
  const p0 = totalGridTwinMomentum(w);
  const report = stepDemFlipGridTwin(w, { dt: 1 / 240, project: false, step: 0 });
  const p1 = totalGridTwinMomentum(w);
  // deposit の帳簿: 格子が受けた総和 = 粒子側の総和
  const depErr = err(report.depositTotal, p0);
  assert.ok(depErr < 1e-9, `deposit closure: ${depErr}`);
  // 解は恒等なので solveDelta は厳密に 0
  assert.deepEqual(report.solveDelta, ZERO);
  // 全系の線運動量は保存し、粒子側の受け取り総和もその帰結として ~0
  const drift = err(p1, p0);
  assert.ok(drift < 1e-9, `scene A drift: ${drift}`);
  assert.ok(norm(report.returnTotal) < 1e-9, `returnTotal: ${norm(report.returnTotal)}`);
  console.log(`  [scene A] depositErr=${depErr} drift=${drift} |returnTotal|=${norm(report.returnTotal)}`);
});

test('場面A 多ステップ: 120 step 通して運動量が保存し、全レコードが不変条件を満たす', () => {
  const w = mixedWorld();
  const p0 = totalGridTwinMomentum(w);
  for (let s = 0; s < 120; s++) {
    stepDemFlipGridTwin(w, { dt: 1 / 240, project: false, step: s });
  }
  const drift = err(totalGridTwinMomentum(w), p0);
  assert.ok(drift < 1e-9, `multi-step drift: ${drift}`);
  assert.equal(w.exchanges.length, 120 * 3);
  for (const e of w.exchanges) {
    for (let a = 0; a < 3; a++) assert.equal(e.impulseOnBody[a] + e.impulseOnParticle[a], 0);
  }
  console.log(`  [scene A multi] drift=${drift} exchanges=${w.exchanges.length}`);
});

// --- 場面B: 射影ありでは、射影自身の変化を差し引いた残差で示す -------------------

function meanAbsDivergence(w: GridTwinWorld, u: Vec3[]): number {
  const n = w.n;
  const h = (2 * w.extent) / n;
  const at = (x: number, y: number, z: number) => gridCellIndex(n, x, y, z);
  const inside = (x: number, y: number, z: number) =>
    x >= 0 && y >= 0 && z >= 0 && x < n && y < n && z < n;
  let sum = 0;
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const vel = (xx: number, yy: number, zz: number, comp: number): number =>
          inside(xx, yy, zz) ? u[at(xx, yy, zz)][comp] : 0;
        const d =
          (vel(x + 1, y, z, 0) - vel(x - 1, y, z, 0)) / (2 * h) +
          (vel(x, y + 1, z, 1) - vel(x, y - 1, z, 1)) / (2 * h) +
          (vel(x, y, z + 1, 2) - vel(x, y, z - 1, 2)) / (2 * h);
        sum += Math.abs(d);
      }
  return sum / (n * n * n);
}

test('場面B（射影あり）: 残差 = (交換+射影の合計変化) − 射影自身の変化 が場面A並みに収まる', () => {
  const w = radialWorld();
  // テスト側で deposit を独立に再現し、射影前のセル速度場を作る
  const N = w.n * w.n * w.n;
  const cellMass = new Array<number>(N).fill(0);
  const cellMom: Vec3[] = Array.from({ length: N }, () => [0, 0, 0] as Vec3);
  const dt = 1 / 60;
  for (const p of w.particles) {
    const adv: Vec3 = [p.pos[0] + p.vel[0] * dt, p.pos[1] + p.vel[1] * dt, p.pos[2] + p.vel[2] * dt];
    for (const { cellIndex, weight } of gridTrilinearWeights(w, adv)) {
      cellMom[cellIndex] = [
        cellMom[cellIndex][0] + p.vel[0] * p.mass * weight,
        cellMom[cellIndex][1] + p.vel[1] * p.mass * weight,
        cellMom[cellIndex][2] + p.vel[2] * p.mass * weight,
      ];
      cellMass[cellIndex] += p.mass * weight;
    }
  }
  const uBefore: Vec3[] = cellMom.map((pc, c) =>
    cellMass[c] > 0 ? [pc[0] / cellMass[c], pc[1] / cellMass[c], pc[2] / cellMass[c]] as Vec3 : ([0, 0, 0] as Vec3),
  );
  const divBefore = meanAbsDivergence(w, uBefore);

  const p0 = totalGridTwinMomentum(w);
  const report = stepDemFlipGridTwin(w, { dt, project: true, step: 0 });
  const p1 = totalGridTwinMomentum(w);

  // 射影は実際に働いている（solveDelta は丸め誤差より十分大きい）
  const solveNorm = norm(report.solveDelta);
  assert.ok(solveNorm > 1e-6, `solveDelta should be non-trivial: ${solveNorm}`);
  // solveDelta はテスト側の再現（Σ_c M_c (u' − u)）と一致する
  let solveCheck: Vec3 = [0, 0, 0];
  for (let c = 0; c < N; c++) {
    if (cellMass[c] > 0) {
      solveCheck = [
        solveCheck[0] + cellMass[c] * (report.cellVelocity[c][0] - uBefore[c][0]),
        solveCheck[1] + cellMass[c] * (report.cellVelocity[c][1] - uBefore[c][1]),
        solveCheck[2] + cellMass[c] * (report.cellVelocity[c][2] - uBefore[c][2]),
      ];
    }
  }
  assert.ok(err(solveCheck, report.solveDelta) < 1e-9, `solveDelta cross-check: ${err(solveCheck, report.solveDelta)}`);
  // 残差: 全系の変化から射影自身の変化を差し引くと、交換分は ~0 に戻る
  const totalChange = sub(p1, p0);
  const residual = err(totalChange, report.solveDelta);
  assert.ok(residual < 1e-9, `scene B residual: ${residual}`);
  // 射影の実効: 平均 |発散| が下がる
  const divAfter = meanAbsDivergence(w, report.cellVelocity);
  assert.ok(divAfter < divBefore, `divergence should drop: ${divBefore} -> ${divAfter}`);
  console.log(
    `  [scene B] |solveDelta|=${solveNorm} residual=${residual} div ${divBefore} -> ${divAfter} (x${(divAfter / divBefore).toFixed(4)})`,
  );
});

// --- 決定性 ---------------------------------------------------------------------

test('決定性: 同じ初期条件からは同じ最終状態・同じ交換列になる（射影あり）', () => {
  const run = () => {
    const w = radialWorld();
    for (let s = 0; s < 30; s++) stepDemFlipGridTwin(w, { dt: 1 / 240, project: true, step: s });
    return JSON.stringify(w);
  };
  assert.equal(run(), run());
});
