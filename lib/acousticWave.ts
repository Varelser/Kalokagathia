/**
 * 追272・独立した一次元線形音響。0 ≤ x ≤ length、一定媒質、SI 単位。
 * p は平衡圧力からの偏差 [Pa]。u は媒質の粒子速度 [m/s]。観測点は質量を持たない。
 * p_t = -ρc² u_x - σp,  u_t = -p_x/ρ - σu.
 * 共通の減衰率 σ [1/s] は検証用の簡易モデルであり粘性の周波数依存則ではない。
 */
export type AcousticBoundary = 'rigid' | 'release';
export interface AcousticConfig {
  readonly cells: number;
  readonly length: number;
  readonly dt: number;
  readonly density: number;
  readonly soundSpeed: number;
  readonly damping?: number;
  readonly left: AcousticBoundary;
  readonly right: AcousticBoundary;
}
export interface AcousticState {
  readonly config: Readonly<Required<AcousticConfig>>;
  readonly step: number;
  /** 圧力の時刻 n·dt [s]。 */
  readonly time: number;
  /** セル中心 (j+1/2)·dx、時刻 n·dt。 */
  readonly pressure: Float64Array;
  /** セル面 f·dx、時刻 (n−1/2)·dt。 */
  readonly velocityHalf: Float64Array;
}

function acousticCoefficients(c: Required<AcousticConfig>) {
  const dx = c.length / c.cells;
  const courant = c.soundSpeed * c.dt / dx;
  const impedance = c.density * c.soundSpeed;
  const a = Math.exp(-c.damping * c.dt);
  const b = Math.exp(-c.damping * c.dt / 2);
  const kick = b * courant / impedance;
  const drift = b * courant * impedance;
  if (!(dx > 0 && courant > 0 && courant <= 1)) {
    throw new RangeError('Acoustics requires dx > 0 and 0 < c·dt/dx ≤ 1');
  }
  if (![impedance, a, b, kick, drift].every(x => Number.isFinite(x) && x > 0)) {
    throw new RangeError('Acoustic coefficients exceed floating-point range');
  }
  return {a, kick, drift};
}

export function validateAcousticConfig(config: AcousticConfig): Required<AcousticConfig> {
  const {cells, length, dt, density, soundSpeed, damping = 0, left, right} = config;
  if (!Number.isSafeInteger(cells) || cells < 2 || !Number.isSafeInteger(cells + 1)) {
    throw new RangeError('cells must be an integer ≥ 2');
  }
  if (![length, dt, density, soundSpeed].every(x => Number.isFinite(x) && x > 0)
      || !Number.isFinite(damping) || damping < 0) {
    throw new RangeError('Require positive finite length, dt, density, soundSpeed and nonnegative finite damping');
  }
  if (![left, right].every(x => x === 'rigid' || x === 'release')) {
    throw new RangeError('Unknown acoustic boundary');
  }
  const c = Object.freeze({cells, length, dt, density, soundSpeed, damping, left, right});
  acousticCoefficients(c);
  return c;
}

function validateAcousticFields(c: AcousticConfig, p: Float64Array, u: Float64Array): void {
  if (!(p instanceof Float64Array) || !(u instanceof Float64Array)
      || p.length !== c.cells || u.length !== c.cells + 1) {
    throw new RangeError('Expected Float64Array pressure[N] and velocityHalf[N+1]');
  }
  if (!p.every(Number.isFinite) || !u.every(Number.isFinite)) {
    throw new RangeError('Non-finite acoustic field');
  }
  if ((c.left === 'rigid' && u[0] !== 0) || (c.right === 'rigid' && u[c.cells] !== 0)) {
    throw new RangeError('Rigid face velocity must be zero');
  }
}

// At Courant=1 a release/release checkerboard can be marginal.
function requireStaggeredMargin(c: Required<AcousticConfig>): void {
  if (!(c.soundSpeed*c.dt/(c.length/c.cells)<1))
    throw new RangeError('staggered update requires Courant < 1');
}

export function validateAcousticState(s: AcousticState): void {
  const c = validateAcousticConfig(s.config);
  requireStaggeredMargin(c);
  if (s.config.damping === undefined || !Number.isSafeInteger(s.step) || s.step < 0
      || !Number.isFinite(s.time) || s.time !== s.step * c.dt) {
    throw new RangeError('Invalid acoustic state: require resolved damping and time = step·dt');
  }
  validateAcousticFields(c, s.pressure, s.velocityHalf);
}

/** 入力を複製する。uMinusHalf は時刻 0 の速度ではなく −dt/2 の値。 */
export function createAcoustic(config: AcousticConfig, p: Float64Array, uMinusHalf: Float64Array): AcousticState {
  const c = validateAcousticConfig(config);
  requireStaggeredMargin(c);
  validateAcousticFields(c, p, uMinusHalf);
  return {config: c, step: 0, time: 0, pressure: p.slice(), velocityHalf: uMinusHalf.slice()};
}

// e^(σt) を掛けた場で leapfrog し、物理変数へ戻す。端面は剛壁 u=0 または
// 理想圧力開放 p=0（圧力を奇延長したため、端面の差分に係数 2 が付く）。
function acousticKick(c: AcousticConfig, p: Float64Array, u: Float64Array,
                      coef: ReturnType<typeof acousticCoefficients>): void {
  const n = c.cells;
  const {a, kick} = coef;
  u[0] = c.left === 'rigid' ? 0 : a * u[0]! - kick * p[0]! * 2;
  for (let f = 1; f < n; ++f) {
    u[f] = a * u[f]! - kick * (p[f]! - p[f - 1]!);
  }
  u[n] = c.right === 'rigid' ? 0 : a * u[n]! + kick * p[n - 1]! * 2;
  if (!u.every(Number.isFinite)) throw new RangeError('Acoustic velocity became non-finite');
}

/** (n+1/2)·dt の面速度を得る。状態を進めない。 */
export function previewNextVelocity(state: AcousticState): Float64Array {
  validateAcousticState(state);
  const result = state.velocityHalf.slice();
  acousticKick(state.config, state.pressure, result, acousticCoefficients(state.config));
  return result;
}

/** 指定ステップだけ更新した独立なコピーを返す。入力は変更しない。 */
export function advanceAcoustic(state: AcousticState, steps = 1): AcousticState {
  validateAcousticState(state);
  const config = Object.freeze({...state.config});
  const step = state.step + steps;
  const time = step * config.dt;
  if (!Number.isSafeInteger(steps) || steps < 0 || !Number.isSafeInteger(step)
      || !Number.isFinite(time) || (steps > 0 && time <= state.time)) {
    throw new RangeError('Invalid acoustic time increment');
  }
  const coef = acousticCoefficients(config);
  const p = state.pressure.slice();
  const u = state.velocityHalf.slice();
  for (let k = 0; k < steps; ++k) {
    acousticKick(config, p, u, coef);
    for (let j = 0; j < config.cells; ++j) {
      p[j] = coef.a * p[j]! - coef.drift * (u[j + 1]! - u[j]!);
    }
    if (!p.every(Number.isFinite)) throw new RangeError('Acoustic pressure became non-finite');
  }
  return {config, step, time, pressure: p, velocityHalf: u};
}

// 観測点は質量を運ばず、音源や時間更新へのフィードバックを持たない。
export interface AcousticReading {
  readonly time: number;      // s、整数時刻 n·dt
  readonly pressure: number;  // Pa、平衡圧力からの偏差 p′
  readonly velocity: number;  // m/s、+x 方向を正とする粒子速度
}

/**
 * 音圧はセル中心から線形補間。剛壁では偶延長、理想開口端では奇延長。
 * 速度は独立な面速度の前後半ステップを平均し、面間を線形補間する。
 * 同一位置・同一時刻 (x, n·dt) に揃えるため補間誤差を含む。p′/Z から u を逆算しない。
 * 観測点が複数でも次半ステップの速度は一度だけ計算する。
 */
export function readAcousticBatch(
  state: AcousticState, positions: readonly number[],
): AcousticReading[] {
  const { cells: n, length, left, right } = state.config;
  const p = state.pressure, past = state.velocityHalf;
  const next = previewNextVelocity(state);
  const face = (i: number) => 0.5 * past[i]! + 0.5 * next[i]!;
  const centre = (i: number) => {
    if (i < 0) return left === 'rigid' ? p[0]! : -p[0]!;
    if (i >= n) return right === 'rigid' ? p[n - 1]! : -p[n - 1]!;
    return p[i]!;
  };
  return positions.map(x => {
    if (!Number.isFinite(x) || x < 0 || x > length) {
      throw new RangeError('Acoustic observation must lie in [0,length].');
    }
    const z = (x / length) * n;
    const i = Math.floor(z - 0.5), a = z - 0.5 - i;
    const j = Math.min(n - 1, Math.floor(z)), b = z - j;
    const pressure = (1 - a) * centre(i) + a * centre(i + 1);
    const velocity = (1 - b) * face(j) + b * face(j + 1);
    if (!Number.isFinite(pressure) || !Number.isFinite(velocity)) {
      throw new RangeError('Non-finite acoustic reading.');
    }
    return { time: state.time, pressure, velocity };
  });
}

export function readAcoustic(state: AcousticState, x: number): AcousticReading {
  return readAcousticBatch(state, [x])[0]!;
}

/**
 * 単位断面積あたりの全エネルギー [J/m²]。端面の速度の積分幅は dx/2。
 * 無駆動・完全反射・両場同率減衰なら、u⁻u⁺ を使う離散量は厳密演算で
 * E(0)exp(−2σt) となる。一方、((u⁻+u⁺)/2)² を使う同時刻推定量は
 * その離散保存則を厳密に満たすとは限らない。
 */
export function acousticEnergy(state: AcousticState): {
  discrete: number; collocated: number;
} {
  const { cells: n, length, density: rho, soundSpeed: c } = state.config;
  const dx = length / n, bulk = rho * c * c;
  if (!Number.isFinite(bulk) || bulk <= 0) throw new RangeError('Invalid acoustic bulk modulus.');
  const next = previewNextVelocity(state);
  let compression = 0, paired = 0, centred = 0;
  for (let i = 0; i < n; ++i) {
    const p = state.pressure[i]!;
    compression += p * (p / bulk);
  }
  for (let j = 0; j <= n; ++j) {
    const weight = (j === 0 || j === n) ? 0.5 : 1;
    const before = state.velocityHalf[j]!, after = next[j]!;
    const atTime = 0.5 * before + 0.5 * after;
    paired += weight * before * after;
    centred += weight * atTime * atTime;
  }
  const discrete = 0.5 * dx * (compression + rho * paired);
  const collocated = 0.5 * dx * (compression + rho * centred);
  if (!Number.isFinite(discrete) || !Number.isFinite(collocated)) {
    throw new RangeError('Non-finite acoustic energy.');
  }
  return { discrete, collocated };
}

/**
 * 司令塔の枝の区分。符号付き p′、または区間全体なら対象時空間の最大 |p′| を渡す。
 * 1% ちょうどは音響。精度・安定性の判定ではなく、状態の変更や自動切替もしない。
 */
export function selectAcousticBranch(
  equilibriumPressure: number, pressureChange: number,
): 'acoustic' | 'compressible' {
  if (!Number.isFinite(equilibriumPressure) || equilibriumPressure <= 0 ||
      !Number.isFinite(pressureChange)) {
    throw new RangeError('Expected finite p₀ > 0 and finite Δp in the same unit.');
  }
  return Math.abs(pressureChange) <= equilibriumPressure / 100
    ? 'acoustic' : 'compressible';
}

/** Same-cell, same-clock pressure and particle velocity per 追266. */
export interface CollocatedAcousticState {
  readonly config: Readonly<Required<AcousticConfig>>;
  readonly step: number;
  readonly time: number;
  readonly pressure: Float64Array;
  readonly velocity: Float64Array;
}

function checkCollocated(s: CollocatedAcousticState): void {
  const cfg = validateAcousticConfig(s.config);
  if (s.config.damping===undefined || !Number.isSafeInteger(s.step) || s.step < 0 || s.time !== s.step * cfg.dt ||
      !Number.isFinite(s.time) || !(s.pressure instanceof Float64Array) ||
      !(s.velocity instanceof Float64Array) || s.pressure.length !== cfg.cells ||
      s.velocity.length !== cfg.cells || !s.pressure.every(Number.isFinite) ||
      !s.velocity.every(Number.isFinite))
    throw new RangeError("invalid collocated fields or clock");
}

export function createCollocatedAcoustic(
  input:AcousticConfig, pressure:Float64Array, velocity:Float64Array,
): CollocatedAcousticState {
  const config=Object.freeze(validateAcousticConfig(input));
  const s={config,step:0,time:0,pressure,velocity};
  checkCollocated(s);
  return {...s,pressure:pressure.slice(),velocity:velocity.slice()};
}

/** For one uniform medium, the signed characteristics (p±ρc u)/2
 * advance with speeds ±c. Lax–Wendroff on a cell-centered common grid.
 * Mirrored ghosts swap the two characteristics with pressure sign +1
 * at a rigid wall and -1 at a pressure-release boundary. Uniform damping
 * commutes with this linear homogeneous update. No physical-time switch
 * to a different solver, no automatic gain or clipping. */
export function advanceCollocatedAcoustic(s:CollocatedAcousticState,steps=1):CollocatedAcousticState {
  checkCollocated(s);
  const config=s.config,{cells:n,length,dt,density,soundSpeed:c,damping,left,right}=config;
  const end=s.step+steps;
  if (!Number.isSafeInteger(steps)||steps<0||!Number.isSafeInteger(end)||
      !Number.isFinite(end*dt)||(steps>0&&end*dt<=s.time))
    throw new RangeError("invalid collocated step count");
  const Z=density*c, C=c*dt/(length/n), high=C*(1+C)/2, low=C*(C-1)/2, same=1-C*C;
  const atten=Math.exp(-damping*dt), L=left==="rigid"?1:-1, R=right==="rigid"?1:-1;
  let plus=new Float64Array(n),minus=new Float64Array(n);
  let np=new Float64Array(n),nm=new Float64Array(n);
  if(steps===0)return {...s,pressure:s.pressure.slice(),velocity:s.velocity.slice()};
  for(let j=0;j<n;j++){
    plus[j]=s.pressure[j]!/2+(Z/2)*s.velocity[j]!;
    minus[j]=s.pressure[j]!/2-(Z/2)*s.velocity[j]!;
  }
  for(let i=0;i<steps;i++){
    for(let j=0;j<n;j++){
      const pl=j===0?L*minus[0]!:plus[j-1]!, pr=j===n-1?R*minus[n-1]!:plus[j+1]!;
      const ml=j===0?L*plus[0]!:minus[j-1]!, mr=j===n-1?R*plus[n-1]!:minus[j+1]!;
      np[j]=atten*(same*plus[j]!+high*pl+low*pr);
      nm[j]=atten*(same*minus[j]!+low*ml+high*mr);
    }
    [np,plus]=[plus,np];[nm,minus]=[minus,nm];
  }
  const pressure=new Float64Array(n),velocity=new Float64Array(n);
  for(let j=0;j<n;j++){
    pressure[j]=plus[j]!+minus[j]!;velocity[j]=(plus[j]!-minus[j]!)/Z;
  }
  const next={config,step:end,time:end*dt,pressure,velocity};
  checkCollocated(next);
  return next;
}

/** Probe on the same physical clock. In each half cell adjacent to an
 * endpoint, interpolate using the parity of the mirrored ghost. */
export function readCollocatedAcoustic(s:CollocatedAcousticState,x:number):
    {time:number;pressure:number;velocity:number} {
  checkCollocated(s);
  const {cells:n,length,left,right}=s.config;
  if(!Number.isFinite(x)||x<0||x>length)throw new RangeError("probe outside acoustic domain");
  const a=(x/length)*n-0.5, j=Math.floor(a), f=a-j;
  function interp(values:Float64Array,pressure:boolean):number {
    const get=(i:number)=>{
      if(i>=0&&i<n)return values[i]!;
      const rigid=(i<0?left:right)==="rigid";
      return (rigid===pressure?1:-1)*values[i<0?0:n-1]!;
    };
    return (1-f)*get(j)+f*get(j+1);
  }
  return {time:s.time,pressure:interp(s.pressure,true),velocity:interp(s.velocity,false)};
}
