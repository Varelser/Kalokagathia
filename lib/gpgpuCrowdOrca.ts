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
 * 作る速度障害物）を使う（論文の扱いどおり）。
 */
export function orcaLineForPair(
  self: OrcaAgentState,
  other: OrcaAgentState,
  timeHorizon: number,
  timeStep: number,
  share = 0.5,
): OrcaLine {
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
      relVel[0] - relPos[0] / timeHorizon,
      relVel[1] - relPos[1] / timeHorizon,
    ];
    const wLengthSq = lengthSq(w);
    const dotProduct1 = dot(w, relPos);
    if (dotProduct1 < 0 && dotProduct1 * dotProduct1 > combinedRadiusSq * wLengthSq) {
      // 円の切断面
      const wLength = Math.sqrt(wLengthSq);
      const unitW: OrcaVec2 = [w[0] / wLength, w[1] / wLength];
      direction = [unitW[1], -unitW[0]];
      const s = combinedRadius / timeHorizon - wLength;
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
      relVel[0] - relPos[0] / timeStep,
      relVel[1] - relPos[1] / timeStep,
    ];
    const wLength = length(w);
    const unitW: OrcaVec2 = [w[0] / wLength, w[1] / wLength];
    direction = [unitW[1], -unitW[0]];
    const s = combinedRadius / timeStep - wLength;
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
  for (let j = 0; j < agents.length; j++) {
    if (j === selfIndex) continue;
    lines.push(orcaLineForPair(self, agents[j], params.timeHorizon, timeStep, agents[j].reciprocates === false ? 1 : 0.5));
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
