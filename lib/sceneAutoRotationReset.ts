// Scene auto-rotation reset channel (GS-14 product fix).
//
// SceneGroup (components/sceneGroup.tsx) auto-rotates the scene by
// ACCUMULATING config.rotationSpeedX/Y into a ref on every useFrame
// call while playing. Until now the accumulation was only ever
// cleared by a scene remount (its mount-time initial value), so
// applying a recipe / shared link started the new config from
// whatever rotation the previous config had accumulated - the
// sub-pixel registration drift GS-14's axis-1 measurement chased:
// the #c= initial application is asynchronous, so the default
// config's speeds accumulated from the very first frame, and a
// speed-0 recipe kept the leftover offset forever.
//
// Decided form (Sugi, 2026-12-11): a recipe / link application
// resets the accumulated auto-rotation. The preset transition
// (lib/usePresetTransition.ts) requests a reset at the same moment
// it bumps the DEM config epoch, in BOTH the instant and the morph
// path; each mounted SceneGroup consumes the request on its next
// live frame and restarts its accumulation from zero. The async
// shape of the #c= initial application is unchanged - the reset
// rides the morph it already uses.
//
// The channel is a plain epoch counter, the same module-level
// pattern as lib/sceneGeneration and lib/sceneRotationDeterminism.
// Consumption is per SceneGroup (each group keeps its own cursor),
// so the main scene and a Compare Preview scene each honour the
// request independently. While a deterministic render job feeds a
// step index, the accumulated value is DERIVED from the index on
// every frame, so a pending request is absorbed with no effect -
// the derivation is never disturbed.

let resetEpoch = 0;

export function requestSceneAutoRotationReset(): number {
  resetEpoch += 1;
  return resetEpoch;
}

export function getSceneAutoRotationResetEpoch(): number {
  return resetEpoch;
}

export interface SceneAutoRotationResetCursor {
  epoch: number;
}

// A cursor starts at the current epoch: a group mounted after a
// request was made does not replay it (its accumulation starts at
// zero anyway).
export function createSceneAutoRotationResetCursor(): SceneAutoRotationResetCursor {
  return { epoch: resetEpoch };
}

// Returns true exactly once per request for a given cursor when a
// request is pending; the cursor is synced either way. Requests
// made between two frames coalesce: the accumulation restarts
// once, which is all a restart can mean.
export function takeSceneAutoRotationReset(cursor: SceneAutoRotationResetCursor): boolean {
  if (cursor.epoch === resetEpoch) return false;
  cursor.epoch = resetEpoch;
  return true;
}

export interface SceneAutoRotationFrame {
  rotationSpeedX: number;
  rotationSpeedY: number;
  isPlaying: boolean;
  detFrame: number | null;
}

// One frame of the SceneGroup accumulation, factored out so the
// behaviour is testable without a renderer. Mutates `acc` and
// `cursor`. With no reset pending this is bit-identical to the
// legacy inline form: deterministic frames derive, live frames
// accumulate while playing, stopped frames leave the value alone.
export function advanceSceneAutoRotation(
  acc: { x: number; y: number },
  cursor: SceneAutoRotationResetCursor,
  frame: SceneAutoRotationFrame,
): void {
  if (frame.detFrame !== null) {
    // Deterministic render job: derive the accumulated rotation
    // from the job's step index instead of counting useFrame calls
    // (see lib/sceneRotationDeterminism for why). The +1 is the
    // remounted group's mount frame: a freshly mounted group has
    // already accumulated once by the time the job's first advance
    // renders. A pending reset is absorbed here: the derived value
    // replaces the accumulation wholesale, so consuming the
    // request changes nothing, and no stale request can fire when
    // the job ends.
    takeSceneAutoRotationReset(cursor);
    acc.x = frame.rotationSpeedX * (frame.detFrame + 1);
    acc.y = frame.rotationSpeedY * (frame.detFrame + 1);
    return;
  }
  if (takeSceneAutoRotationReset(cursor)) {
    acc.x = 0;
    acc.y = 0;
  }
  if (frame.isPlaying) {
    acc.x += frame.rotationSpeedX;
    acc.y += frame.rotationSpeedY;
  }
}
