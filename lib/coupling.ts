/**
 * 基-1 統一連成 — 連成登録簿＋交換形式＋剛体⇄粒子 CPU twin
 *
 * 製品の既存個別連成3配線（rigidBodies.ts coupling stage 1/1b = 場→剛体、
 * stage 2 = 粒子⇄剛体押し出し、webgpuCompute.ts FLIP/Pyro = 格子→粒子）は
 * 共通の交換規約と登録簿を持たず、全て片方向か片側だけ補正する疑似双方向
 * である（lane2 基-1節）。本モジュールは:
 *   (1) 連成ペアの登録簿型と登録簿
 *   (2) 運動量・力の受け渡しを表す共通交換レコード
 *   (3) stage 2 の接触量（法線・貫入・相対速度）をそのまま使い、剛体側へ
 *       逆符号インパルスを返す「真の2-way」の CPU twin
 * を実装する。隔離実装として作られ、波Bで製品ツリーへ移植された。
 * 基-1 の残り（2026-12-01）で、field-rigid-curl の変換定数は
 * rigidBodies.ts の実行側が本登録簿の calibration を正本として
 * 参照する形へ寄せた（couplingCalibrationScale 経由）。
 *
 * 接触の粒子側の法則は製品の CPU twin `collideFreeParticleWithBodies`
 * （rigidBodies.ts）と同一: 球への押し出し＋接近時の速度反射（反発 bounce）。
 * 違いは、粒子が受けたインパルス J = m_p (v' - v) と同量・逆符号の
 * インパルス -J を、接触点を作用点として剛体へ返す点だけである。
 * 剛体の回転は製品の場トルクと同じ等方球スカラー慣性 I = (2/5) M R^2。
 */

export type Vec3 = [number, number, number];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

// ---------------------------------------------------------------------------
// (1) 連成登録簿
// ---------------------------------------------------------------------------

/** 連成の相手になりうるソルバ／場の種別。製品の実在に合わせた集合。 */
export type SolverKind =
  | 'rigid' // rigidBodies.ts（CPU, ≤64→256体）
  | 'particle' // 自由粒子群（gpgpu 全般）
  | 'grid' // FLIP / Pyro 格子
  | 'field' // 解析 curl 場（他ソルバではない。stage 1/1b の相手）
  | 'sph'
  | 'dem'
  | 'cloth';

export type CouplingDirection = 'one-way' | 'two-way';

/** 交換される物理量の種別。力とインパルスを混ぜないための明示。 */
export type ExchangeKind =
  | 'impulse' // 運動量そのもの [kg·m/s 相当の製品単位]
  | 'force' // 継続力（dt を掛けて初めてインパルスになる）
  | 'acceleration-sample' // 場のサンプル加速度（stage 1 の実物）
  | 'torque-impulse'; // 角運動量の受け渡し（impulse と対で使う）

/** 時間刻みの付き合い方。製品では剛体（CPU substep）と GPU 粒子で別だった。 */
export type DtPolicy =
  | { mode: 'shared'; dt: number } // 同じ dt で同時に進む
  | { mode: 'substep'; ratio: number } // 片方が他方の ratio 倍の細かさで進む
  | { mode: 'independent' }; // 現行の個別配線の状態（登録はできるが 2-way 不可）

export interface ExchangeSpec {
  kind: ExchangeKind;
  /** 交換量を受け取る側。 */
  to: SolverKind;
  /** 2-way のとき、逆符号の受け渡しが対で存在することを宣言する。 */
  hasReaction: boolean;
}

export interface CouplingPairRegistration {
  /** 一意な ID（例: 'rigid-particle-contact'）。 */
  id: string;
  a: SolverKind;
  b: SolverKind;
  direction: CouplingDirection;
  exchanged: ExchangeSpec[];
  dtPolicy: DtPolicy;
  /** 実行順（小さいほど先）。製品では stage 番号がこれに相当していた。 */
  stageOrder: number;
  enabled: boolean;
  /**
   * 変換・校正係数。製品では配線ごとに個別定数が散在していた
   * （例: curl→剛体 `curlStrength * 20.0 * 60.0 * forceScale`）ものを、
   * 登録簿の1箇所へ寄せるための置き場。
   */
  calibration: { scale: number; note: string };
}

export class CouplingRegistry {
  private pairs = new Map<string, CouplingPairRegistration>();

  register(reg: CouplingPairRegistration): CouplingPairRegistration {
    if (this.pairs.has(reg.id)) throw new Error(`duplicate coupling pair id: ${reg.id}`);
    if (reg.a === reg.b) throw new Error(`coupling pair ${reg.id}: a and b must differ`);
    if (reg.exchanged.length === 0) throw new Error(`coupling pair ${reg.id}: exchanged must not be empty`);
    if (reg.direction === 'two-way') {
      // 真の 2-way の最低条件: インパルスの反作用対と、共有/細分された時間刻み。
      const imp = reg.exchanged.find((e) => e.kind === 'impulse');
      if (!imp?.hasReaction) {
        throw new Error(`coupling pair ${reg.id}: two-way requires an impulse exchange with hasReaction`);
      }
      if (reg.dtPolicy.mode === 'independent') {
        throw new Error(`coupling pair ${reg.id}: two-way requires a shared or substep dt policy`);
      }
    }
    const frozen = Object.freeze({
      ...reg,
      exchanged: Object.freeze(reg.exchanged.map((e) => Object.freeze({ ...e }))),
      calibration: Object.freeze({ ...reg.calibration }),
    }) as unknown as CouplingPairRegistration;
    this.pairs.set(reg.id, frozen);
    return frozen;
  }

  get(id: string): CouplingPairRegistration | undefined {
    return this.pairs.get(id);
  }

  /** stageOrder 昇順（同順なら id 順）の一覧 = 実行順の正本。 */
  list(): CouplingPairRegistration[] {
    return [...this.pairs.values()].sort(
      (x, y) => x.stageOrder - y.stageOrder || (x.id < y.id ? -1 : 1),
    );
  }

  listEnabled(): CouplingPairRegistration[] {
    return this.list().filter((p) => p.enabled);
  }
}

/**
 * 製品の既存3配線を登録簿へ載せた姿。
 * 現行の性質を正直に写す: 3本とも one-way である。
 * 剛体⇄粒子だけは、本モジュールの twin が示す reaction 付き形を
 * 別 ID で two-way として併記する（現行配線の書き換えではない）。
 * field-rigid-curl の calibration.scale は rigidBodies.ts の
 * fillRigidCurlAccel／fillRigidCurlAngAccel が実行時に参照する正本
 * （基-1 の残り、2026-12-01）。
 */
export function productPairsAsRegistered(): CouplingPairRegistration[] {
  return [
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
        scale: 1,
        note: '本 twin の形: stage 2 の接触量から剛体へ逆符号インパルス＋接触点トルクを返す',
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// 製品実行側からの参照口（基-1 の残り: 変換定数の寄せ）
// ---------------------------------------------------------------------------

let productRegistryCache: CouplingRegistry | null = null;

/** 製品の既存配線を載せた登録簿（プロセス内で1回だけ構築する）。 */
export function productCouplingRegistry(): CouplingRegistry {
  if (!productRegistryCache) {
    const reg = new CouplingRegistry();
    for (const p of productPairsAsRegistered()) reg.register(p);
    productRegistryCache = reg;
  }
  return productRegistryCache;
}

/**
 * 登録簿に載ったペアの変換・校正係数（calibration.scale）を返す。
 * 製品の実行側は変換定数を個別に持たず、ここを正本として参照する。
 * 未登録の ID は黙って既定値へ落とさず例外にする（寄せ漏れの検出）。
 */
export function couplingCalibrationScale(id: string): number {
  const pair = productCouplingRegistry().get(id);
  if (!pair) throw new Error(`coupling pair not registered: ${id}`);
  return pair.calibration.scale;
}

// ---------------------------------------------------------------------------
// (2) 交換形式（共通レコード）
// ---------------------------------------------------------------------------

/**
 * 1回の接触で受け渡された運動量の共通レコード。
 * 不変条件: impulseOnB = -impulseOnA（生成関数 applyRigidParticleContact が保証）。
 * 力でなくインパルスで記録するため、dt の解釈は記録側に閉じる。
 */
export interface MomentumExchange {
  pairId: string;
  step: number;
  /** 接触点（ワールド）。トルクの作用点。 */
  contactPoint: Vec3;
  /** 接触法線（剛体中心→粒子、単位ベクトル）。 */
  normal: Vec3;
  /** 粒子（= 登録の a 側）が受けたインパルス。 */
  impulseOnParticle: Vec3;
  /** 剛体（= 登録の b 側）が受けたインパルス。反作用なし版では [0,0,0]。 */
  impulseOnBody: Vec3;
  /**
   * 剛体が受けた角インパルス = (contactPoint - bodyCentre) × impulseOnBody。
   * 注意: 球×法線のみの接触ではレバーとインパルスが平行で恒等的に 0 になる
   * （剛体のスピンはこの対では変わらない）。OBB／摩擦ありの対のための置き場。
   */
  angularImpulseOnBody: Vec3;
  particleIndex: number;
  bodyIndex: number;
  restitution: number;
}

// ---------------------------------------------------------------------------
// (3) CPU twin: 剛体⇄粒子（反作用あり／なし切替つき）
// ---------------------------------------------------------------------------

export interface TwinParticle {
  pos: Vec3;
  vel: Vec3;
  mass: number;
}

export interface TwinBody {
  pos: Vec3;
  vel: Vec3;
  /** 角速度 ω。慣性は等方球スカラー I = (2/5) M R^2（製品の場トルクと同流儀）。 */
  angVel: Vec3;
  mass: number;
  radius: number;
}

export const bodyInvInertia = (b: TwinBody): number =>
  1 / (0.4 * b.mass * b.radius * b.radius);

/**
 * 製品 stage 2 と同じ接触解決を粒子へ適用し、reaction=true のとき
 * 同じ接触量から剛体へ反作用を返す。位置は粒子のみ押し出す
 * （製品と同じ。位置補正は運動量を持たないため保存検証には影響しない）。
 * 純粋ではない: particles / bodies をその場で進める（製品の solver 流儀）。
 * 返り値はこの呼び出しで発生した交換レコード列。
 */
export function collideParticleWithBodiesTwin(
  particle: TwinParticle,
  particleIndex: number,
  bodies: TwinBody[],
  opts: { bounce: number; reaction: boolean; pairId: string; step: number },
): MomentumExchange[] {
  const exchanges: MomentumExchange[] = [];
  const p = particle.pos;
  const v = particle.vel;
  for (let bi = 0; bi < bodies.length; bi++) {
    const body = bodies[bi];
    const d = sub(p, body.pos);
    const r = body.radius;
    const d2 = dot(d, d);
    if (d2 >= r * r) continue;
    const dist = Math.sqrt(d2);
    // 製品と同一の縮退扱い: 中心一致は +Y へ抜ける。
    const n: Vec3 = dist > 1e-6 ? scale(d, 1 / dist) : [0, 1, 0];
    // 押し出し（粒子のみ、製品と同一）
    particle.pos = add(body.pos, scale(n, r));
    const vn = dot(v, n);
    if (vn >= 0) continue; // 接近していない接触は速度を変えない（製品と同一）
    const velBefore: Vec3 = [...v];
    // 速度反射（製品と同一の法則）
    const reflected = sub(v, scale(n, vn * (1 + opts.bounce)));
    particle.vel = reflected;
    const impulseOnParticle = scale(sub(reflected, velBefore), particle.mass);
    const contactPoint: Vec3 = add(body.pos, scale(n, r));
    let impulseOnBody: Vec3 = [0, 0, 0];
    let angularImpulseOnBody: Vec3 = [0, 0, 0];
    if (opts.reaction) {
      impulseOnBody = scale(impulseOnParticle, -1);
      angularImpulseOnBody = cross(sub(contactPoint, body.pos), impulseOnBody);
      body.vel = add(body.vel, scale(impulseOnBody, 1 / body.mass));
      body.angVel = add(body.angVel, scale(angularImpulseOnBody, bodyInvInertia(body)));
    }
    exchanges.push({
      pairId: opts.pairId,
      step: opts.step,
      contactPoint,
      normal: n,
      impulseOnParticle,
      impulseOnBody,
      angularImpulseOnBody,
      particleIndex,
      bodyIndex: bi,
      restitution: opts.bounce,
    });
  }
  return exchanges;
}

export interface TwinWorld {
  particles: TwinParticle[];
  bodies: TwinBody[];
  exchanges: MomentumExchange[];
}

/** 外力なしの1ステップ: 自由飛行 → 接触解決。運動量が変わるのは接触だけ。 */
export function stepTwin(
  world: TwinWorld,
  opts: { dt: number; bounce: number; reaction: boolean; step: number },
): MomentumExchange[] {
  for (const p of world.particles) p.pos = add(p.pos, scale(p.vel, opts.dt));
  for (const b of world.bodies) b.pos = add(b.pos, scale(b.vel, opts.dt));
  const out: MomentumExchange[] = [];
  world.particles.forEach((p, i) => {
    out.push(
      ...collideParticleWithBodiesTwin(p, i, world.bodies, {
        bounce: opts.bounce,
        reaction: opts.reaction,
        pairId: opts.reaction ? 'rigid-particle-contact' : 'rigid-particle-contact-legacy',
        step: opts.step,
      }),
    );
  });
  world.exchanges.push(...out);
  return out;
}

export function totalLinearMomentum(world: TwinWorld): Vec3 {
  let m: Vec3 = [0, 0, 0];
  for (const p of world.particles) m = add(m, scale(p.vel, p.mass));
  for (const b of world.bodies) m = add(m, scale(b.vel, b.mass));
  return m;
}

/** 原点まわりの全角運動量（粒子: r×mv、剛体: r×Mv + Iω）。 */
export function totalAngularMomentum(world: TwinWorld): Vec3 {
  let l: Vec3 = [0, 0, 0];
  for (const p of world.particles) l = add(l, cross(p.pos, scale(p.vel, p.mass)));
  for (const b of world.bodies) {
    l = add(l, cross(b.pos, scale(b.vel, b.mass)));
    l = add(l, scale(b.angVel, 1 / bodyInvInertia(b)));
  }
  return l;
}

export function totalKineticEnergy(world: TwinWorld): number {
  let e = 0;
  for (const p of world.particles) e += 0.5 * p.mass * dot(p.vel, p.vel);
  for (const b of world.bodies) {
    e += 0.5 * b.mass * dot(b.vel, b.vel);
    e += 0.5 * (1 / bodyInvInertia(b)) * dot(b.angVel, b.angVel);
  }
  return e;
}
