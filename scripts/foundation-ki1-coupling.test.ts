import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CouplingRegistry,
  productPairsAsRegistered,
  collideParticleWithBodiesTwin,
  stepTwin,
  totalLinearMomentum,
  totalAngularMomentum,
  totalKineticEnergy,
  norm,
  sub,
  type TwinWorld,
  type Vec3,
} from '../lib/coupling.ts';

const err = (a: Vec3, b: Vec3) => norm(sub(a, b));

// --- 登録簿 ---------------------------------------------------------------

test('登録簿: 製品配線＋2-way形が stageOrder 順に並び、検証が効く', () => {
  const reg = new CouplingRegistry();
  for (const p of productPairsAsRegistered()) reg.register(p);
  const list = reg.listEnabled();
  // stage 1 (field-rigid) → stage 2 (2件, id順) → stage 3 (2件, id順)
  assert.deepEqual(
    list.map((p) => p.id),
    ['field-rigid-curl', 'rigid-particle-contact', 'rigid-particle-contact-legacy', 'dem-flip-grid', 'grid-particle-flip-pyro'],
  );
  // 現行3配線は全て one-way、2-way は rigid-particle-contact（twin の形）と
  // dem-flip-grid（第2対、配線単位で収載）
  assert.equal(list.filter((p) => p.direction === 'one-way').length, 3);
  assert.equal(reg.get('rigid-particle-contact')?.direction, 'two-way');
  // 重複 ID は例外
  assert.throws(() => reg.register(productPairsAsRegistered()[0]), /duplicate/);
  // 反作用なしで two-way を名乗る登録は例外
  assert.throws(
    () =>
      reg.register({
        id: 'fake-two-way',
        a: 'sph',
        b: 'cloth',
        direction: 'two-way',
        exchanged: [{ kind: 'impulse', to: 'cloth', hasReaction: false }],
        dtPolicy: { mode: 'shared', dt: 1 / 60 },
        stageOrder: 9,
        enabled: true,
        calibration: { scale: 1, note: '' },
      }),
    /two-way requires/,
  );
  // two-way で時間刻み independent も例外
  assert.throws(
    () =>
      reg.register({
        id: 'fake-two-way-2',
        a: 'sph',
        b: 'cloth',
        direction: 'two-way',
        exchanged: [{ kind: 'impulse', to: 'cloth', hasReaction: true }],
        dtPolicy: { mode: 'independent' },
        stageOrder: 9,
        enabled: true,
        calibration: { scale: 1, note: '' },
      }),
    /dt policy/,
  );
});

// --- 交換形式 ---------------------------------------------------------------

test('交換レコード: 反作用ありでは impulseOnBody = -impulseOnParticle', () => {
  const particle = { pos: [0.5, 0, 0] as Vec3, vel: [-4, 1, 0] as Vec3, mass: 2 };
  const bodies = [{ pos: [0, 0, 0] as Vec3, vel: [0, 0, 0] as Vec3, angVel: [0, 0, 0] as Vec3, mass: 10, radius: 1 }];
  const ex = collideParticleWithBodiesTwin(particle, 0, bodies, {
    bounce: 1,
    reaction: true,
    pairId: 'rigid-particle-contact',
    step: 0,
  });
  assert.equal(ex.length, 1);
  const e = ex[0];
  assert.ok(err(e.impulseOnBody, [-e.impulseOnParticle[0], -e.impulseOnParticle[1], -e.impulseOnParticle[2]]) < 1e-12);
  assert.ok(norm(e.impulseOnParticle) > 0);
  // 球×法線のみの接触ではレバー (n·R) とインパルス (n 方向) が平行なので
  // 角インパルスは恒等的に 0 になる（剛体のスピンはこの対では変わらない）。
  // トルクが出るのは OBB 形状や摩擦を持つ対で、本レコード形式はその場合の置き場。
  assert.ok(norm(e.angularImpulseOnBody) < 1e-12);
  assert.deepEqual(bodies[0].angVel, [0, 0, 0]);
});

// --- 運動量保存の対照 ---------------------------------------------------------

function headOnWorld(): TwinWorld {
  return {
    particles: [{ pos: [0.9, 0, 0], vel: [-6, 0, 0], mass: 2 }],
    bodies: [{ pos: [0, 0, 0], vel: [1, 0, 0], angVel: [0, 0, 0], mass: 10, radius: 1 }],
    exchanges: [],
  };
}

test('正面衝突: 反作用なしでは運動量が保存せず、ありでは保存する', () => {
  for (const reaction of [false, true]) {
    const w = headOnWorld();
    const p0 = totalLinearMomentum(w);
    const ex = collideParticleWithBodiesTwin(w.particles[0], 0, w.bodies, {
      bounce: 1,
      reaction,
      pairId: reaction ? 'rigid-particle-contact' : 'rigid-particle-contact-legacy',
      step: 0,
    });
    assert.equal(ex.length, 1);
    const drift = err(totalLinearMomentum(w), p0);
    if (!reaction) {
      // 粒子は m=2, vn=-7(相対) → Δp は 2*(1+1)*7 = 28 のオーダーで系から消える
      assert.ok(drift > 10, `no-reaction drift should be large, got ${drift}`);
      console.log(`  [head-on] reaction=OFF total momentum drift = ${drift}`);
    } else {
      assert.ok(drift < 1e-12, `reaction drift should be ~0, got ${drift}`);
      console.log(`  [head-on] reaction=ON  total momentum drift = ${drift}`);
    }
  }
});

test('斜め衝突: 線運動量も角運動量も、反作用ありでのみ保存する', () => {
  // 粒子は表面から 1e-7 だけ内側に置く。押し出し変位が有限だと、その変位×
  // 接線運動量の分だけ「位置の瞬間移動」として角運動量の帳簿が動いてしまう
  // （初版テストで実測 0.124）。インパルス自体の保存を見るため変位を潰す。
  const n0 = Math.hypot(0.3, 0.9, 0.2);
  const surf: Vec3 = [(0.3 / n0) * (1 - 1e-7), (0.9 / n0) * (1 - 1e-7), (0.2 / n0) * (1 - 1e-7)];
  // 剛体中心は原点からずらす。中心が原点にあると接触インパルスが原点に対しても
  // 中心衝突になり、反作用なしでも角運動量が保存してしまい対照にならない。
  const centre: Vec3 = [2, -1, 0.5];
  for (const reaction of [false, true]) {
    const w: TwinWorld = {
      particles: [
        {
          pos: [centre[0] + surf[0], centre[1] + surf[1], centre[2] + surf[2]],
          vel: [-3, -2, 1],
          mass: 1.5,
        },
      ],
      bodies: [{ pos: [...centre] as Vec3, vel: [0.5, 0, -0.25], angVel: [0, 0.3, 0], mass: 8, radius: 1 }],
      exchanges: [],
    };
    const p0 = totalLinearMomentum(w);
    const l0 = totalAngularMomentum(w);
    collideParticleWithBodiesTwin(w.particles[0], 0, w.bodies, {
      bounce: 0.8,
      reaction,
      pairId: 'x',
      step: 0,
    });
    const dp = err(totalLinearMomentum(w), p0);
    const dl = err(totalAngularMomentum(w), l0);
    if (!reaction) {
      assert.ok(dp > 0.5 && dl > 0.1, `no-reaction should break both, got dp=${dp} dl=${dl}`);
      console.log(`  [oblique] reaction=OFF dp=${dp} dL=${dl}`);
    } else {
      // dl の許容は押し出し変位 1e-7 × 接線運動量のオーダーに合わせる
      assert.ok(dp < 1e-12 && dl < 1e-5, `reaction should conserve both, got dp=${dp} dl=${dl}`);
      console.log(`  [oblique] reaction=ON  dp=${dp} dL=${dl}`);
    }
  }
});

test('多粒子・多ステップ: 反作用ありでは 300 step 通して運動量が保存する', () => {
  const make = (): TwinWorld => ({
    particles: [
      { pos: [2.5, 0.3, 0], vel: [-4, 0.7, 0.2], mass: 1 },
      { pos: [-2, 1.5, 0.5], vel: [3, -1, 0], mass: 2 },
      { pos: [0.5, -2.5, -0.5], vel: [1, 3.5, -1], mass: 0.5 },
      { pos: [-1, -1, 2.2], vel: [0.5, 1, -4], mass: 1.2 },
    ],
    bodies: [
      { pos: [0, 0, 0], vel: [0.4, -0.2, 0.1], angVel: [0, 0, 0], mass: 12, radius: 1.2 },
      { pos: [3, 2, -1], vel: [-0.6, 0.3, 0], angVel: [0.1, 0, 0], mass: 6, radius: 0.8 },
    ],
    exchanges: [],
  });
  for (const reaction of [false, true]) {
    const w = make();
    const p0 = totalLinearMomentum(w);
    let contacts = 0;
    for (let s = 0; s < 300; s++) {
      contacts += stepTwin(w, { dt: 1 / 240, bounce: 0.9, reaction, step: s }).length;
    }
    const drift = err(totalLinearMomentum(w), p0);
    assert.ok(contacts >= 3, `scene must actually collide, got ${contacts} contacts`);
    if (!reaction) {
      assert.ok(drift > 0.5, `no-reaction multi-step drift should be large, got ${drift}`);
      console.log(`  [multi] reaction=OFF contacts=${contacts} drift=${drift}`);
    } else {
      assert.ok(drift < 1e-9, `reaction multi-step drift should be ~0, got ${drift}`);
      console.log(`  [multi] reaction=ON  contacts=${contacts} drift=${drift}`);
    }
  }
});

test('反発 0.5: 線運動量は保存し、運動エネルギーは減る（増えない）', () => {
  const w = headOnWorld();
  const p0 = totalLinearMomentum(w);
  const e0 = totalKineticEnergy(w);
  collideParticleWithBodiesTwin(w.particles[0], 0, w.bodies, {
    bounce: 0.5,
    reaction: true,
    pairId: 'rigid-particle-contact',
    step: 0,
  });
  const dp = err(totalLinearMomentum(w), p0);
  const e1 = totalKineticEnergy(w);
  assert.ok(dp < 1e-12, `dp=${dp}`);
  assert.ok(e1 < e0, `KE should decrease: ${e0} -> ${e1}`);
  console.log(`  [restitution 0.5] dp=${dp} KE ${e0} -> ${e1}`);
});

test('決定性: 同じ初期条件からは同じ最終状態・同じ交換列になる', () => {
  const run = () => {
    const w: TwinWorld = {
      particles: [{ pos: [1.5, 0.2, 0], vel: [-5, 0.5, 0], mass: 1 }],
      bodies: [{ pos: [0, 0, 0], vel: [0, 0, 0], angVel: [0, 0, 0], mass: 5, radius: 1 }],
      exchanges: [],
    };
    for (let s = 0; s < 60; s++) stepTwin(w, { dt: 1 / 240, bounce: 1, reaction: true, step: s });
    return JSON.stringify(w);
  };
  assert.equal(run(), run());
});
