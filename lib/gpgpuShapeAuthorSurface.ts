/**
 * Shape authoring surfacing (SHAPE-AUTHOR stage 3): evaluate
 * an authored operation sequence into a mesh through the
 * product's CSG worker path, so the host can take the result
 * into the morph path exactly the way the CSG section's own
 * take-in does (OBJ text into gpgpuMorphObjSource, with the
 * shared backup/restore plan in lib/csgSceneImport.ts).
 *
 * A def with two or more steps folds through
 * evaluateShapeAuthoring. A single-step def has no
 * operation to run; its operand is materialised by a union
 * with itself through the same worker path (A ∪ A = A for a
 * closed solid), which covers every operand kind the
 * grammar carries — primitives, extrusions and lofts —
 * without a second mesh builder.
 */
import { runCsgOperation } from './csg';
import type { CsgFinishKind, CsgMeshData, CsgResultData } from './csgCore';
import {
  evaluateShapeAuthoring,
  shapeAuthoringOperandToCsg,
  type ShapeAuthoringDef,
  type ShapeAuthoringRunner,
} from './gpgpuShapeAuthoring';

export interface ShapeAuthorSurfaceResult {
  mesh: CsgMeshData;
  /** Volume of the evaluated result (worker's measure). */
  volume: number;
  /** Triangle count of the evaluated result. */
  triangles: number;
  /** CSG operations actually run (a single-step def runs 1:
   *  the self-union that materialises its operand). */
  operationsRun: number;
}

type CsgRunLike = Pick<CsgResultData, 'positions' | 'indices' | 'volume' | 'triangles'>;

export type ShapeAuthorSurfaceRunOp = (
  ...args: Parameters<ShapeAuthoringRunner>
) => Promise<CsgRunLike>;

/** The evaluation with an injected run-op (the test seam). */
export async function evaluateShapeAuthoringForSurfaceWith(
  def: ShapeAuthoringDef,
  runOp: ShapeAuthorSurfaceRunOp,
): Promise<ShapeAuthorSurfaceResult | null> {
  if (def.steps.length === 0) return null;
  if (def.steps.length === 1) {
    const operand = shapeAuthoringOperandToCsg(def.steps[0].operand);
    const out = await runOp(operand, operand, 'union');
    return {
      mesh: { positions: out.positions, indices: out.indices },
      volume: out.volume,
      triangles: out.triangles,
      operationsRun: 1,
    };
  }
  let last: CsgRunLike | null = null;
  const tracking: ShapeAuthoringRunner = async (a, b, op) => {
    const out = await runOp(a, b, op);
    last = out;
    return { positions: out.positions, indices: out.indices };
  };
  const { mesh, operationsRun } = await evaluateShapeAuthoring(def, tracking);
  if (!mesh || !last) return null;
  const finalRun: CsgRunLike = last;
  return {
    mesh,
    volume: finalRun.volume,
    triangles: finalRun.triangles,
    operationsRun,
  };
}

/** Production evaluation: the CSG worker path with the
 *  scene's standing finish / refine settings. */
export async function evaluateShapeAuthoringForSurface(
  def: ShapeAuthoringDef,
  finish: CsgFinishKind,
  refineDivisions: number,
): Promise<ShapeAuthorSurfaceResult | null> {
  return evaluateShapeAuthoringForSurfaceWith(def, (a, b, op) =>
    runCsgOperation(a, b, op, finish, refineDivisions),
  );
}
