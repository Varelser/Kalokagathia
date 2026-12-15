// gpgpuCrowdOrca.ts — ORCA (Optimal Reciprocal Collision Avoidance) の
// CPU 双子 (E04-S1a、2026-12-02)。設計: expanded-ruler/
// e04-s1a-orca-twin-design-20261202.md。
//
// 定式化は van den Berg, Guy, Lin & Manocha, "Reciprocal n-body
// Collision Avoidance" (2011) に従う。参照実装のコードは複写せず、
// 論文の定義から独自に実装した。
//
// 形: XZ 平面の純関数。近傍はインデックス順に列挙し決定的に解く。
// 障害物は扱わない (対エージェント専用。静的障害物との併存形は
// S1b の判断点)。製品への接続も本モジュールの範囲外 (双子のみ)。

export type OrcaVec2 = [number, number];

export interface OrcaAgentState {
  /** XZ 平面の位置 [x, z] */
  position: OrcaVec2;
  /** 現在速度 [x, z] */
  velocity: OrcaVec2;
  /** 希望速度 [x, z]（ステアリング側が与える） */
  preferredVelocity: OrcaVec2;
  radius: number;
  maxSpeed: number;
  /** E04-S1b: whether this agent performs its own ORCA
   *  correction. While false, the OTHER side takes the full
   *  share (1.0) against this agent instead of half. Absent
   *  reads as true (the S1a registered form). */
  reciprocates?: boolean;
}

export interface OrcaParams {
  /** VO の時間ホライズン τ（秒）。登録形は 2.0 */
  timeHorizon: number;
}

/** 半平面を表す直線: 許容速度 v は det(direction, point - v) <= 0 を満たす */
export interface OrcaLine {
  point: OrcaVec2;
  direction: OrcaVec2;
}

const EPSILON = 1e-5;

function det(a: OrcaVec2, b: OrcaVec2): number {
  return a[0] * b[1] - a[1] * b[0];
}
function dot(a: OrcaVec2, b: OrcaVec2): number {
  return a[0] * b[0] + a[1] * b[1];
}
function sub(a: OrcaVec2, b: OrcaVec2): OrcaVec2 {
  return [a[0] - b[0], a[1] - b[1]];
}
function lengthSq(a: OrcaVec2): number {
  return a[0] * a[0] + a[1] * a[1];
}
function length(a: OrcaVec2): number {
  return Math.sqrt(lengthSq(a));
}

/**
 * エージェント対 (self, other) の ORCA 半平面を作る。
 * 重なっていない対は VO^τ、重なっている対は VO^dt（その歩の刻みで
 * 作る速度障害物）を使う（論文の扱いどおり。ただし引数境界
 * （E04S1A-2）と重なり分岐のゼロガード（E04S1A-1）は論文の扱いに
 * 含まれない、本実装が退化入力に対して足した逃げである。
 * 2026-12-14 申告訂正で明記）
 */
export function orcaLineForPair(
  self: OrcaAgentState,
  other: OrcaAgentState,
  timeHorizon: number,
  timeStep: number,
  share = 0.5,
): OrcaLine {
  // Argument boundaries (E04S1A-2): both horizons divide below, so
  // a non-positive or non-finite value would poison every line
  // with NaN. An invalid timeHorizon falls back to the registered
  // form (2.0, see OrcaParams); an invalid timeStep floors to a
  // tiny positive step, whose overlap line degenerates to a
  // maximal separation that the LP still bounds by maxSpeed.
  // (Declaration correction 2026-12-14: no basis for the 1e-6
  // timeStep floor is recorded in this unit's source materials;
  // the value is kept as-is.)
  const tau = Number.isFinite(timeHorizon) && timeHorizon > 0 ? timeHorizon : 2.0;
  const dtSafe = Number.isFinite(timeStep) && timeStep > 0 ? timeStep : 1e-6;
  const relPos = sub(other.position, self.position);
  const relVel = sub(self.velocity, other.velocity);
  const distSq = lengthSq(relPos);
  const combinedRadius = self.radius + other.radius;
  const combinedRadiusSq = combinedRadius * combinedRadius;

  let u: OrcaVec2;
  let direction: OrcaVec2;

  if (distSq > combinedRadiusSq) {
    // 重なっていない: VO^τ の境界への最短ベクトル u を求める
    const w: OrcaVec2 = [
      relVel[0] - relPos[0] / tau,
      relVel[1] - relPos[1] / tau,
    ];
    const wLengthSq = lengthSq(w);
    const dotProduct1 = dot(w, relPos);
    if (dotProduct1 < 0 && dotProduct1 * dotProduct1 > combinedRadiusSq * wLengthSq) {
      // 円の切断面
      const wLength = Math.sqrt(wLengthSq);
      const unitW: OrcaVec2 = [w[0] / wLength, w[1] / wLength];
      direction = [unitW[1], -unitW[0]];
      const s = combinedRadius / tau - wLength;
      u = [s * unitW[0], s * unitW[1]];
    } else {
      // 脚の切断面
      const leg = Math.sqrt(distSq - combinedRadiusSq);
      if (det(relPos, w) > 0) {
        // 左脚
        direction = [
          (relPos[0] * leg - relPos[1] * combinedRadius) / distSq,
          (relPos[0] * combinedRadius + relPos[1] * leg) / distSq,
        ];
      } else {
        // 右脚
        direction = [
          -(relPos[0] * leg + relPos[1] * combinedRadius) / distSq,
          -(-relPos[0] * combinedRadius + relPos[1] * leg) / distSq,
        ];
      }
      const dotProduct2 = dot(relVel, direction);
      u = [dotProduct2 * direction[0] - relVel[0], dotProduct2 * direction[1] - relVel[1]];
    }
  } else {
    // 重なっている: VO^dt の円の切断面
    const w: OrcaVec2 = [
      relVel[0] - relPos[0] / dtSafe,
      relVel[1] - relPos[1] / dtSafe,
    ];
    const wLength = length(w);
    // Zero guard (E04S1A-1): the guard threshold is 1e-12,
    // applied to both wLength here and d below. When
    // wLength <= 1e-12, w / wLength is unusable: at w = 0
    // (relVel exactly cancels relPos / dt; coincident agents
    // at rest are the extreme case) it would NaN the whole
    // solve, and in the band 0 < wLength <= 1e-12 the direction
    // of w itself can be dominated by rounding. The guard
    // substitutes a fixed direction instead: the line of
    // centers (-relPos / d) when d > 1e-12 — escaping along
    // the line of centers keeps reciprocity, because the
    // partner's line takes the opposite direction — or a
    // fixed +x when d <= 1e-12 (a deterministic convention,
    // not derived from the pair's geometry). (Declaration
    // correction 2026-12-14: an earlier wording called the
    // line of centers "the continuous limit of unitW as
    // w -> 0 with relVel = 0"; that basis does not hold,
    // since with relVel = 0 and d > 0, w = -relPos / dt is
    // not 0 and no such limit exists. The basis is the
    // reciprocity-preserving escape above, and +x is a
    // fixed convention.)
    let unitW: OrcaVec2;
    if (wLength > 1e-12) {
      unitW = [w[0] / wLength, w[1] / wLength];
    } else {
      const d = length(relPos);
      unitW = d > 1e-12 ? [-relPos[0] / d, -relPos[1] / d] : [1, 0];
    }
    direction = [unitW[1], -unitW[0]];
    const s = combinedRadius / dtSafe - wLength;
    u = [s * unitW[0], s * unitW[1]];
  }

  return {
    point: [self.velocity[0] + share * u[0], self.velocity[1] + share * u[1]],
    direction,
  };
}

/**
 * LP1: 直線 lineNo 上の点のうち、速度円の内側にあり、直線
 * 0..lineNo-1 の半平面を全て満たし、optVelocity に最も近い点を返す。
 * directionOpt の時は optVelocity を方向として解釈し、その方向で
 * 最も遠い許容点を返す。解が無ければ false。
 */
function linearProgram1(
  lines: OrcaLine[],
  lineNo: number,
  radius: number,
  optVelocity: OrcaVec2,
  directionOpt: boolean,
  result: OrcaVec2,
): boolean {
  const line = lines[lineNo];
  const dotProduct = dot(line.point, line.direction);
  const discriminant = dotProduct * dotProduct + radius * radius - lengthSq(line.point);
  if (discriminant < 0) {
    return false; // 最大速度の円と直線が交わらない
  }
  const sqrtDiscriminant = Math.sqrt(discriminant);
  let tLeft = -dotProduct - sqrtDiscriminant;
  let tRight = -dotProduct + sqrtDiscriminant;
  for (let i = 0; i < lineNo; i++) {
    const denominator = det(line.direction, lines[i].direction);
    const numerator = det(lines[i].direction, sub(line.point, lines[i].point));
    if (Math.abs(denominator) <= EPSILON) {
      // 平行
      if (numerator < 0) {
        return false;
      }
      continue;
    }
    const t = numerator / denominator;
    if (denominator >= 0) {
      tRight = Math.min(tRight, t);
    } else {
      tLeft = Math.max(tLeft, t);
    }
    if (tLeft > tRight) {
      return false;
    }
  }
  if (directionOpt) {
    if (dot(optVelocity, line.direction) > 0) {
      result[0] = line.point[0] + tRight * line.direction[0];
      result[1] = line.point[1] + tRight * line.direction[1];
    } else {
      result[0] = line.point[0] + tLeft * line.direction[0];
      result[1] = line.point[1] + tLeft * line.direction[1];
    }
  } else {
    const t = Math.max(tLeft, Math.min(tRight, dot(line.direction, sub(optVelocity, line.point))));
    result[0] = line.point[0] + t * line.direction[0];
    result[1] = line.point[1] + t * line.direction[1];
  }
  return true;
}

/**
 * LP2: 全半平面と速度円を満たす範囲で optVelocity に最も近い速度を
 * 求める。失敗した場合は失敗した直線の番号を返す（成功時は
 * lines.length）。
 */
function linearProgram2(
  lines: OrcaLine[],
  radius: number,
  optVelocity: OrcaVec2,
  directionOpt: boolean,
  result: OrcaVec2,
): number {
  if (directionOpt) {
    result[0] = optVelocity[0] * radius;
    result[1] = optVelocity[1] * radius;
  } else if (lengthSq(optVelocity) > radius * radius) {
    const l = length(optVelocity);
    result[0] = (optVelocity[0] / l) * radius;
    result[1] = (optVelocity[1] / l) * radius;
  } else {
    result[0] = optVelocity[0];
    result[1] = optVelocity[1];
  }
  for (let i = 0; i < lines.length; i++) {
    if (det(lines[i].direction, sub(lines[i].point, result)) > 0) {
      const temp0 = result[0];
      const temp1 = result[1];
      if (!linearProgram1(lines, i, radius, optVelocity, directionOpt, result)) {
        result[0] = temp0;
        result[1] = temp1;
        return i;
      }
    }
  }
  return lines.length;
}

/**
 * LP3: 半平面の集合が実行不能な場合の緩和。違反した直線への
 * 侵入量の最大値を最小化する（論文の第3段）。双子には障害物直線が
 * 無いため、射影の土台は常に空集合から始める。
 */
function linearProgram3(
  lines: OrcaLine[],
  failLine: number,
  radius: number,
  result: OrcaVec2,
): void {
  let distance = 0;
  for (let i = failLine; i < lines.length; i++) {
    if (det(lines[i].direction, sub(lines[i].point, result)) > distance) {
      const projectedLines: OrcaLine[] = [];
      for (let j = 0; j < i; j++) {
        const line: OrcaLine = { point: [0, 0], direction: [0, 0] };
        const determinant = det(lines[i].direction, lines[j].direction);
        if (Math.abs(determinant) <= EPSILON) {
          if (dot(lines[i].direction, lines[j].direction) > 0) {
            continue; // 同方向の平行線は射影不要
          }
          line.point = [
            0.5 * (lines[i].point[0] + lines[j].point[0]),
            0.5 * (lines[i].point[1] + lines[j].point[1]),
          ];
        } else {
          const t =
            det(lines[i].direction, sub(lines[i].point, lines[j].point)) / determinant;
          line.point = [
            lines[j].point[0] + t * lines[j].direction[0],
            lines[j].point[1] + t * lines[j].direction[1],
          ];
        }
        const d = sub(lines[j].direction, lines[i].direction);
        const dl = length(d);
        line.direction = [d[0] / dl, d[1] / dl];
        projectedLines.push(line);
      }
      const temp0 = result[0];
      const temp1 = result[1];
      const optDirection: OrcaVec2 = [-lines[i].direction[1], lines[i].direction[0]];
      if (
        linearProgram2(projectedLines, radius, optDirection, true, result) <
        projectedLines.length
      ) {
        result[0] = temp0;
        result[1] = temp1;
      }
      distance = det(lines[i].direction, sub(lines[i].point, result));
    }
  }
}

/**
 * 1エージェントの新しい速度を計算する。他エージェントはインデックス
 * 順に走査する（決定性のため）。同時更新は呼び出し側の責務。
 */
export function orcaComputeVelocity(
  selfIndex: number,
  agents: OrcaAgentState[],
  params: OrcaParams,
  timeStep: number,
): OrcaVec2 {
  const self = agents[selfIndex];
  const lines: OrcaLine[] = [];
  // Neighbor cutoff (E04-ORCA-SCAN, revised 2026-12-14; claim
  // wording corrected 2026-12-14): a pair with
  // d > R + tau * (|relVel| + 2 * maxSpeed_i + 2 * |v_i|) is
  // guaranteed to have its half-plane contain the whole speed
  // disc, so excluding it cannot change the LP result in exact
  // arithmetic. Bit-identity with the no-cutoff form is claimed
  // only for the scenes the dedicated test pins by measurement;
  // in floating point the d^2 > range^2 comparison can exclude
  // a pair that fails the condition mathematically when it sits
  // within a few ulp of the threshold. Every other pair builds
  // its line: the exclusion applies only where this sufficient
  // condition holds. The condition is sufficient, not
  // necessary — a pair that fails it may still never bind.
  // There is no monotone inclusion between this form's
  // exclusion set and the original (maxSpeed_i + maxSpeed_j)
  // form's: when maxSpeed_j is large this form's range is the
  // shorter one and it can exclude a pair the original form
  // kept. |v_i| is computed once outside the loop; |relVel|
  // costs one square root per pair. If an agent value
  // (position, velocity, radius or maxSpeed) is NaN, the range
  // is NaN, the comparison is false, and the pair is kept (the
  // safe side); a NaN timeHorizon is not covered by that
  // statement, because the horizon below falls back to 2.0 and
  // the range stays finite. tau is the horizon orcaLineForPair
  // actually uses: the fallback below returns the raw value
  // whenever timeHorizon is finite and positive, so the two
  // agree there unconditionally; for out-of-default values
  // (NaN, Infinity, 0, negative) the invariance above presumes
  // orcaLineForPair applies the same fallback, which is
  // FIX-R2-E04-ORCA's (#181) change and not this unit's — in
  // this standalone form orcaLineForPair receives the raw
  // timeHorizon. Lines still enter in index order, so the
  // determinism note above is intact; the saving is that the
  // LP no longer receives one line per agent in the scene.
  const horizon = Number.isFinite(params.timeHorizon) && params.timeHorizon > 0
    ? params.timeHorizon : 2.0;
  const selfSpeed = Math.sqrt(
    self.velocity[0] * self.velocity[0] + self.velocity[1] * self.velocity[1]);
  for (let j = 0; j < agents.length; j++) {
    if (j === selfIndex) continue;
    const other = agents[j];
    const dx = other.position[0] - self.position[0];
    const dy = other.position[1] - self.position[1];
    const relVx = self.velocity[0] - other.velocity[0];
    const relVy = self.velocity[1] - other.velocity[1];
    const relSpeed = Math.sqrt(relVx * relVx + relVy * relVy);
    const range = self.radius + other.radius
      + horizon * (relSpeed + 2 * self.maxSpeed + 2 * selfSpeed);
    if (dx * dx + dy * dy > range * range) continue;
    lines.push(orcaLineForPair(self, other, params.timeHorizon, timeStep, other.reciprocates === false ? 1 : 0.5));
  }
  const result: OrcaVec2 = [0, 0];
  const failLine = linearProgram2(lines, self.maxSpeed, self.preferredVelocity, false, result);
  if (failLine < lines.length) {
    linearProgram3(lines, failLine, self.maxSpeed, result);
  }
  return result;
}

/**
 * 全エージェントを1歩進める。同時更新（全員の新速度を同じ入力状態
 * から計算してから位置を進める）。入力は変更しない。
 */
export function orcaStepAgents(
  agents: OrcaAgentState[],
  params: OrcaParams,
  timeStep: number,
): OrcaAgentState[] {
  const velocities: OrcaVec2[] = agents.map((_, i) =>
    orcaComputeVelocity(i, agents, params, timeStep),
  );
  return agents.map((a, i) => ({
    position: [
      a.position[0] + velocities[i][0] * timeStep,
      a.position[1] + velocities[i][1] * timeStep,
    ] as OrcaVec2,
    velocity: velocities[i],
    preferredVelocity: [a.preferredVelocity[0], a.preferredVelocity[1]] as OrcaVec2,
    radius: a.radius,
    maxSpeed: a.maxSpeed,
  }));
}
