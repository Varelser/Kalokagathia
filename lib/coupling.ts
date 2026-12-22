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
 *
 * 第2対（DEM⇄FLIP、基-1 の残作業・別段、2026-12-07）では、本モジュール
 * 末尾の節 (4) に格子経由の two-way 登録 `dem-flip-grid` と格子形の交換
 * レコード、その CPU twin を追加した。設計の正本は
 * `WC_KI1_DEM_FLIP_DESIGN_20261207.md`。先行単位では登録を専用ファクトリ
 * demFlipGridPair() で定義し、既存配線の正直な記録である
 * productPairsAsRegistered() へは混ぜなかった。配線単位（WC-KI1 配線、
 * 2026-12-07）で webgpuCompute.ts 側の製品配線（DEM 専用 deposit
 * チャネル＋質量加重 composite＋DEM 境界適用＋反応 deposit、粒子分割は
 * 既存の属性／スコープ枠組み上のグループ指定）が成立したため、登録は
 * 製品登録簿側へ移してある（productPairsAsRegistered() の末尾）。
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
 * 末尾の dem-flip-grid は第2対の配線単位（2026-12-07）で製品配線が
 * 成立したため、専用ファクトリから移して収載した。既存4件の内容は
 * 先行単位時点から不変である。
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
        // 注記（U3-1、司令塔の確定 2026-12-21「注記を足す」）: この torque-impulse の宣言は
        // 既存の用途（twin の collideParticleWithBodiesTwin が記録する接触点の角インパルス）のために
        // 意図的に残している。U3-1 の製品配線は剛体へ並進撃力だけを返し、トルクの反作用は
        // 意図的に生まない（確定 D-4: 球接触では接触法線が球の中心を通るので角撃力は 0）。
        // 宣言と製品配線の受け渡しが食い違って見えるが、直すべきずれではない。
        // 偏心した子球（単一剛体に複数の子球）を扱う時は、配線と試験を同時に足して見直すこと。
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
    // 第2対（DEM⇄FLIP）: 配線単位で製品配線が成立したため収載。
    // 定義の正本は demFlipGridPair()（節 (4)）。
    demFlipGridPair(),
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
 * 不変条件: impulseOnB = -impulseOnA（生成関数 collideParticleWithBodiesTwin が保証）。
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

// ---------------------------------------------------------------------------
// (4) 第2対: DEM⇄FLIP 格子連成（登録＋格子形交換形式＋CPU twin）
// ---------------------------------------------------------------------------

/**
 * 第2対 `dem-flip-grid` の登録定義（設計 §3.5、関所の確認点2で承認）。
 *
 * 置き場の判断（先行単位の型設計）: 先行単位の時点では本対に製品配線が
 * 無かったため、productPairsAsRegistered()（「製品の既存配線を正直に
 * 写す」記録であり、第1対のテストがその内容を厳密に assert している）
 * へは混ぜず、専用ファクトリで定義した。配線単位（2026-12-07）で
 * webgpuCompute.ts 側の製品配線が成立したため、登録は
 * productPairsAsRegistered() の末尾へ移してあり、
 * productCouplingRegistry()（実行時参照口）からも引ける。本ファクトリは
 * 定義の正本として残す。
 */
export function demFlipGridPair(): CouplingPairRegistration {
  return {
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
  };
}

/**
 * 格子経由の交換レコード（MomentumExchange の格子形プロファイル、設計 §3.4）。
 *
 * 型の置き方（本単位の型設計、関所の確認点3の条件つき承認）: 接触形の
 * MomentumExchange は法線・剛体インデックス・反発係数・角インパルスを
 * 必須フィールドとし、その不変条件は接触の生成関数が保証する。格子形では
 * 相手はセルであり法線は意味を持たず、格子からの角インパルスの交換は
 * 本対の範囲外であるため、接触形へ任意フィールドを足す拡張はせず、
 * 格子専用レコードを新設した。これにより接触形の型と第1対のテストは
 * 構成上無影響になる（実施記録で実測を示す）。
 *
 * 不変条件: impulseOnBody = -impulseOnParticle（生成関数
 * stepDemFlipGridTwin が保証する）。
 */
export interface GridMomentumExchange {
  pairId: string;
  step: number;
  /** インパルスを受けた DEM 粒子のインデックス。 */
  particleIndex: number;
  /**
   * 代表セルの線形インデックス = x + n * (y + n * z)。
   * 寄与重心（contactPoint）を含むセルを代表とする。既存フィールド
   * bodyIndex の再解釈はしない（設計 §3.4）。
   */
  cellIndex: number;
  /**
   * 粒子の寄与重心 = deposit の三線形重みの重心（ワールド座標）。
   * トルクの作用点としては使わない（格子からの角交換は範囲外）。
   */
  contactPoint: Vec3;
  /** DEM 粒子が受けたインパルス J [製品単位]。 */
  impulseOnParticle: Vec3;
  /** 格子が受けたインパルス。= -impulseOnParticle。 */
  impulseOnBody: Vec3;
}

// ---------------------------------------------------------------------------
// (4b) CPU twin: DEM 粒子＋FLIP 格子（格子形交換）
// ---------------------------------------------------------------------------

export interface GridTwinParticle {
  pos: Vec3;
  vel: Vec3;
  mass: number;
  /**
   * 粒子の種別。格子形の交換レコードが立つのは dem のみ。
   * liquid は液体自身の deposit として composite の合成へ参加し、
   * return で合成速度を受け取る（既存の FLIP G2P と同じ側）。
   */
  kind: 'dem' | 'liquid';
}

export interface GridTwinWorld {
  particles: GridTwinParticle[];
  /** 格子解像度（各軸のセル数）。ドメインは [-extent, extent]^3 の立方体。 */
  n: number;
  extent: number;
  /**
   * 液体密度 ρ（製品単位）。液体粒子の質量は場面側が ρ × 粒子体積として
   * 与える（twin は粒子の質量そのものを受け取る）。圧力射影の密度には
   * これを使う。
   */
  density: number;
  exchanges: GridMomentumExchange[];
}

export interface GridTwinStepReport {
  /** このステップで生成された格子形交換レコード（DEM 粒子分のみ）。 */
  exchanges: GridMomentumExchange[];
  /** deposit の帳簿: 格子が受けた運動量の総和 Σ_c P_c。粒子側の総和と一致する。 */
  depositTotal: Vec3;
  /**
   * 格子解自身が作った運動量変化 Σ_c M_c (u'_c − u_c)。
   * 格子解は交換ではなく外力（壁・圧力場）として帳簿を分けるための量
   * （設計 §3.4）。解が恒等（project=false）のとき厳密に 0。
   */
  solveDelta: Vec3;
  /** 粒子側の受け取り総和 Σ_i J_i（全粒子 = DEM＋液体）。 */
  returnTotal: Vec3;
  /** 反応の帳簿: Σ impulseOnBody（DEM レコード分）= −(DEM 粒子が受けた J の総和)。 */
  reactionTotal: Vec3;
  /** return に使った合成後のセル速度場（射影適用後）。検証・比較用。 */
  cellVelocity: Vec3[];
  /** composite に使ったセル質量 M_c = Σ_i w_ic m_i。検証・比較用。 */
  cellMass: number[];
}

const gridCellSize = (world: GridTwinWorld): number => (2 * world.extent) / world.n;

/** セル座標の線形化 = x + n * (y + n * z)。 */
export const gridCellIndex = (n: number, x: number, y: number, z: number): number =>
  x + n * (y + n * z);

export function gridCellCenter(world: GridTwinWorld, cellIndex: number): Vec3 {
  const n = world.n;
  const x = cellIndex % n;
  const y = Math.floor(cellIndex / n) % n;
  const z = Math.floor(cellIndex / (n * n));
  const h = gridCellSize(world);
  const e = world.extent;
  return [-e + (x + 0.5) * h, -e + (y + 0.5) * h, -e + (z + 0.5) * h];
}

/**
 * セル中心格子に対する三線形の deposit 重み。軸ごとに中心の範囲へ
 * クランプするため、ドメイン外の粒子でも重みの総和は 1 になる。
 * deposit と return で同じ重みを使う限り、保存の恒等式は保たれる。
 * 固定小数点の量子化は配線段の性質として分け、twin は float64 で行う
 * （設計 §4）。
 */
export function gridTrilinearWeights(
  world: GridTwinWorld,
  pos: Vec3,
): { cellIndex: number; weight: number }[] {
  const n = world.n;
  const h = gridCellSize(world);
  const e = world.extent;
  const clampI = (i: number) => Math.min(Math.max(i, 0), n - 1);
  const idx: number[][] = [];
  const wgt: number[][] = [];
  for (let a = 0; a < 3; a++) {
    const g = (pos[a] + e) / h - 0.5;
    const i0 = Math.floor(g);
    const f = g - i0;
    idx.push([clampI(i0), clampI(i0 + 1)]);
    wgt.push([1 - f, f]);
  }
  const out: { cellIndex: number; weight: number }[] = [];
  for (let xi = 0; xi < 2; xi++)
    for (let yi = 0; yi < 2; yi++)
      for (let zi = 0; zi < 2; zi++) {
        const w = wgt[0][xi] * wgt[1][yi] * wgt[2][zi];
        if (w === 0) continue;
        out.push({
          cellIndex: gridCellIndex(n, idx[0][xi], idx[1][yi], idx[2][zi]),
          weight: w,
        });
      }
  return out;
}

/** ワールド座標を含むセルの線形インデックス（軸ごとにクランプ）。 */
function gridCellIndexOfPoint(world: GridTwinWorld, pos: Vec3): number {
  const n = world.n;
  const h = gridCellSize(world);
  const e = world.extent;
  const clampI = (i: number) => Math.min(Math.max(i, 0), n - 1);
  return gridCellIndex(
    n,
    clampI(Math.floor((pos[0] + e) / h)),
    clampI(Math.floor((pos[1] + e) / h)),
    clampI(Math.floor((pos[2] + e) / h)),
  );
}

/**
 * セル中心速度場への圧力射影（twin 用の最小形）。
 * Poisson 方程式 ∇²p = (ρ/dt) ∇·u を通常の7点ラプラシアンで
 * Neumann 境界（壁）の下で Jacobi 反復により解き、u' = u − (dt/ρ) ∇p
 * を返す。発散と勾配は中心差分で取るため、合成作用素は広い
 * ラプラシアンになるが、各フーリエモードの発散は cos²(θ/2) の重みで
 * 減る側にしか動かず（チェッカーボード成分は中心差分の発散から見えず、
 * その勾配も 0 になるため無害）、射影として安定である。広い
 * ラプラシアン自体を Jacobi で解く形は高周波モードで反復が減衰しない
 * ため採らない（実施記録に実測の経緯を残す）。
 * 反復回数は固定（決定性のため）。射影が作る運動量変化そのものは
 * 呼び出し側がセル質量の重みで独立に数える（本関数は速度場だけを返す）。
 */
function projectGridVelocity(world: GridTwinWorld, u: Vec3[], dt: number): Vec3[] {
  const n = world.n;
  const h = gridCellSize(world);
  const rho = world.density;
  const N = n * n * n;
  const at = (x: number, y: number, z: number) => gridCellIndex(n, x, y, z);
  const decode = (c: number): [number, number, number] => [
    c % n,
    Math.floor(c / n) % n,
    Math.floor(c / (n * n)),
  ];
  const inside = (x: number, y: number, z: number) =>
    x >= 0 && y >= 0 && z >= 0 && x < n && y < n && z < n;
  // 発散（ドメイン外の速度は 0 = 壁として扱う）
  const div = new Float64Array(N);
  for (let c = 0; c < N; c++) {
    const [x, y, z] = decode(c);
    const vel = (xx: number, yy: number, zz: number, comp: number): number =>
      inside(xx, yy, zz) ? u[at(xx, yy, zz)][comp] : 0;
    div[c] =
      (vel(x + 1, y, z, 0) - vel(x - 1, y, z, 0)) / (2 * h) +
      (vel(x, y + 1, z, 1) - vel(x, y - 1, z, 1)) / (2 * h) +
      (vel(x, y, z + 1, 2) - vel(x, y, z - 1, 2)) / (2 * h);
  }
  // 7点ラプラシアンへの Jacobi 反復。ドメイン外の p は内側端と同値
  // （Neumann）。
  const rhsScale = rho / dt;
  let p = new Float64Array(N);
  let pNext = new Float64Array(N);
  const ITER = 400;
  for (let it = 0; it < ITER; it++) {
    for (let c = 0; c < N; c++) {
      const [x, y, z] = decode(c);
      const pv = (xx: number, yy: number, zz: number): number =>
        inside(xx, yy, zz) ? p[at(xx, yy, zz)] : p[c];
      let s = 0;
      s += pv(x + 1, y, z) + pv(x - 1, y, z);
      s += pv(x, y + 1, z) + pv(x, y - 1, z);
      s += pv(x, y, z + 1) + pv(x, y, z - 1);
      pNext[c] = (s - h * h * rhsScale * div[c]) / 6;
    }
    const tmp = p;
    p = pNext;
    pNext = tmp;
  }
  const out: Vec3[] = new Array<Vec3>(N);
  const dtOverRho = dt / rho;
  for (let c = 0; c < N; c++) {
    const [x, y, z] = decode(c);
    const pv = (xx: number, yy: number, zz: number): number =>
      inside(xx, yy, zz) ? p[at(xx, yy, zz)] : p[c];
    const gx = (pv(x + 1, y, z) - pv(x - 1, y, z)) / (2 * h);
    const gy = (pv(x, y + 1, z) - pv(x, y - 1, z)) / (2 * h);
    const gz = (pv(x, y, z + 1) - pv(x, y, z - 1)) / (2 * h);
    out[c] = [u[c][0] - dtOverRho * gx, u[c][1] - dtOverRho * gy, u[c][2] - dtOverRho * gz];
  }
  return out;
}

/**
 * 格子形交換の1ステップ（設計 §4）: 自由飛行 → deposit（全粒子が
 * 三線形重みでセルへ運動量を渡す）→ 格子解（場面により恒等／圧力射影）
 * → return（各粒子が J = m (û − v) を受け取る。û は合成後のセル速度の
 * 補間値）。
 *
 * 保存の構造: deposit と return で同じ重みを使い、セル速度を質量加重
 * 平均で作るため、解が恒等なら全系の線運動量は浮動小数の丸めの範囲で
 * 保存する。解が運動量を変える場合は、その変化は solveDelta として
 * 独立に数えて返す（交換の帳簿とは分ける）。角運動量の帳簿は主張しない
 * （格子はオイラー型で、格子からの角交換は本対の範囲外）。
 * 純粋ではない: world.particles をその場で進める（製品の solver 流儀）。
 */
export function stepDemFlipGridTwin(
  world: GridTwinWorld,
  opts: { dt: number; project: boolean; step: number },
): GridTwinStepReport {
  const n = world.n;
  const N = n * n * n;
  // 自由飛行（運動量は変えない）
  for (const p of world.particles) p.pos = add(p.pos, scale(p.vel, opts.dt));
  // deposit
  const weightsPerParticle = world.particles.map((p) => gridTrilinearWeights(world, p.pos));
  const cellMom: Vec3[] = Array.from({ length: N }, () => [0, 0, 0] as Vec3);
  const cellMass = new Array<number>(N).fill(0);
  world.particles.forEach((p, i) => {
    for (const { cellIndex, weight } of weightsPerParticle[i]) {
      cellMom[cellIndex] = add(cellMom[cellIndex], scale(p.vel, p.mass * weight));
      cellMass[cellIndex] += p.mass * weight;
    }
  });
  let depositTotal: Vec3 = [0, 0, 0];
  for (let c = 0; c < N; c++) depositTotal = add(depositTotal, cellMom[c]);
  // composite: 質量加重でセル速度を作る（設計 §3.2 の twin 形）
  let u: Vec3[] = cellMom.map((pc, c) =>
    cellMass[c] > 0 ? scale(pc, 1 / cellMass[c]) : ([0, 0, 0] as Vec3),
  );
  // 格子解（交換ではなく外力として帳簿を分ける）
  let solveDelta: Vec3 = [0, 0, 0];
  if (opts.project) {
    const up = projectGridVelocity(world, u, opts.dt);
    for (let c = 0; c < N; c++) {
      if (cellMass[c] > 0) {
        solveDelta = add(solveDelta, scale(sub(up[c], u[c]), cellMass[c]));
      }
    }
    u = up;
  }
  // return
  const exchanges: GridMomentumExchange[] = [];
  let returnTotal: Vec3 = [0, 0, 0];
  let reactionTotal: Vec3 = [0, 0, 0];
  world.particles.forEach((p, i) => {
    const ws = weightsPerParticle[i];
    let uHat: Vec3 = [0, 0, 0];
    let centroid: Vec3 = [0, 0, 0];
    for (const { cellIndex, weight } of ws) {
      uHat = add(uHat, scale(u[cellIndex], weight));
      centroid = add(centroid, scale(gridCellCenter(world, cellIndex), weight));
    }
    const J = scale(sub(uHat, p.vel), p.mass);
    p.vel = uHat;
    returnTotal = add(returnTotal, J);
    if (p.kind === 'dem') {
      const impulseOnBody = scale(J, -1);
      reactionTotal = add(reactionTotal, impulseOnBody);
      exchanges.push({
        pairId: 'dem-flip-grid',
        step: opts.step,
        particleIndex: i,
        cellIndex: gridCellIndexOfPoint(world, centroid),
        contactPoint: centroid,
        impulseOnParticle: J,
        impulseOnBody,
      });
    }
  });
  world.exchanges.push(...exchanges);
  return { exchanges, depositTotal, solveDelta, returnTotal, reactionTotal, cellVelocity: u, cellMass };
}

/** 粒子側（DEM＋液体）の全線運動量。格子はステップ間に運動量を持たない。 */
export function totalGridTwinMomentum(world: GridTwinWorld): Vec3 {
  let m: Vec3 = [0, 0, 0];
  for (const p of world.particles) m = add(m, scale(p.vel, p.mass));
  return m;
}
