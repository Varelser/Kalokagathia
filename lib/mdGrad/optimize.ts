/**
 * U6-3 — groundwork for gradient-based optimisation over the
 * initial positions and velocities. Specific inverse problems
 * belong to the consuming units, not here.
 *
 * J24: a component whose derivative is unusable is left out of that
 * iteration's step and the search continues with the others. Why
 * the search stopped is a separate vocabulary from why a derivative
 * is unusable: "the target was not reached" is never reported as
 * "not differentiable", or the other way round.
 */

import {
  DERIVATIVE_REASONS, isUsable, type DerivativeReason, type GradientResult,
} from './contract.ts';
import {
  allParameters, finalStateOf, forwardGradient, initialParameterDefect, problemDefect, runToEnd,
  type MdGradProblem, type MdObjective,
} from './forward.ts';
import { adjointGradient, type AdjointOptions } from './adjoint.ts';

export interface ComputeGradientOptions extends AdjointOptions {
  /** 'auto' (default): forward mode up to 2 parameters, adjoint
   *  above. Pair loops per step: forward mode one per parameter;
   *  adjoint two (full record) or three (checkpoint) in total. */
  method?: 'auto' | 'forward' | 'adjoint';
}

export function computeGradient(
  p: MdGradProblem, objective: MdObjective, parameters: Int32Array, options: ComputeGradientOptions = {},
): GradientResult {
  const method = options.method ?? 'auto';
  return method === 'forward' || (method === 'auto' && parameters.length <= 2)
    ? forwardGradient(p, objective, parameters, options)
    : adjointGradient(p, objective, options, parameters);
}

export type OptimizeStop =
  | 'target-reached'
  | 'gradient-vanished'      // every usable component is (a valid) zero
  | 'iteration-limit'
  | 'no-improvement'         // no step along the gradient lowers the objective
  | 'no-usable-component'
  | 'invalid-input';

export interface OptimizeOptions extends ComputeGradientOptions {
  /** Default: all initial positions and velocities. Only those can
   *  be moved here; physical parameters are refused. */
  parameters?: Int32Array;
  maxIterations?: number;
  /** Stop once the objective is at or below this value. */
  target?: number;
  /** First trial step length; later ones adapt. */
  initialStep?: number;
}

export interface OptimizeIteration {
  objective: number;
  usedComponents: number;
  /** Components left out of this step, counted by reason. */
  excluded: Partial<Record<DerivativeReason, number>>;
}

export interface OptimizeResult {
  stop: OptimizeStop;
  detail: string | null;
  /** The best problem found (initial state updated). */
  problem: MdGradProblem;
  objective: number;
  iterations: OptimizeIteration[];
}

/** Move the selected initial values by -step * direction, folding
 *  positions back into the box and recording the fold in `images`. */
function moved(p: MdGradProblem, parameters: Int32Array, direction: Float64Array, step: number): MdGradProblem {
  const size = p.system.n * 3;
  const { L } = p.system;
  const pos = Float64Array.from(p.system.pos), vel = Float64Array.from(p.system.vel);
  const images = p.images ? Int32Array.from(p.images) : new Int32Array(size);
  for (let c = 0; c < parameters.length; c++) {
    const q = parameters[c];
    if (q >= size) { vel[q - size] -= step * direction[c]; continue; }
    let x = pos[q] - step * direction[c];
    const turns = Math.floor(x / L);
    x -= turns * L;
    if (x >= L) x = 0; // rounding of a tiny negative x
    images[q] += turns;
    pos[q] = x;
  }
  return { ...p, system: { ...p.system, pos, vel }, images };
}

/** Steepest descent with Barzilai–Borwein step lengths and
 *  backtracking: every accepted step lowers the objective. */
export function optimizeInitialState(
  problem: MdGradProblem, objective: MdObjective, options: OptimizeOptions = {},
): OptimizeResult {
  const iterations: OptimizeIteration[] = [];
  const invalid = (detail: string): OptimizeResult =>
    ({ stop: 'invalid-input', detail, problem, objective: NaN, iterations });
  const defect = problemDefect(problem, objective)
    ?? (options.parameters ? initialParameterDefect(problem, options.parameters) : null);
  if (defect !== null) return invalid(defect);

  const parameters = options.parameters ?? allParameters(problem.system.n);
  const maxIterations = options.maxIterations ?? 50;
  const target = options.target ?? -Infinity;
  const evaluate = (q: MdGradProblem): number => objective.value(finalStateOf(runToEnd(q, false)));

  let current = problem;
  let value = evaluate(current);
  let step = options.initialStep ?? 1;
  let previous: Float64Array | null = null;
  let lastStep = 0;
  const done = (stop: OptimizeStop): OptimizeResult =>
    ({ stop, detail: null, problem: current, objective: value, iterations });

  for (;;) {
    if (value <= target) return done('target-reached');
    if (iterations.length >= maxIterations) return done('iteration-limit');
    const g = computeGradient(current, objective, parameters, options);
    if (g.detail !== null) return invalid(g.detail);

    const direction = new Float64Array(parameters.length);
    const excluded: OptimizeIteration['excluded'] = {};
    let used = 0, norm2 = 0;
    for (let c = 0; c < parameters.length; c++) {
      if (isUsable(g.status[c])) {
        direction[c] = g.gradient[c];
        norm2 += direction[c] * direction[c];
        used++;
      } else {
        const reason = DERIVATIVE_REASONS[g.reason[c]] as DerivativeReason;
        excluded[reason] = (excluded[reason] ?? 0) + 1;
      }
    }
    iterations.push({ objective: value, usedComponents: used, excluded });
    if (used === 0) return done('no-usable-component');
    if (norm2 === 0) return done('gradient-vanished');

    if (previous !== null) {
      // s = -lastStep * previous, y = direction - previous.
      let sy = 0, ss = 0;
      for (let c = 0; c < direction.length; c++) {
        const s = -lastStep * previous[c];
        ss += s * s;
        sy += s * (direction[c] - previous[c]);
      }
      if (sy > 0) step = ss / sy;
    }

    let accepted = false;
    for (let halvings = 0; halvings < 40; halvings++) {
      const trial = moved(current, parameters, direction, step);
      const trialValue = evaluate(trial);
      if (trialValue <= value - 1e-4 * step * norm2 && trialValue < value) {
        current = trial; value = trialValue; accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) return done('no-improvement');
    previous = direction;
    lastStep = step;
  }
}
