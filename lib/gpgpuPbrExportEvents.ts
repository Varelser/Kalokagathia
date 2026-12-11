/**
 * PBR export wiring: the window event names shared by the
 * capture path (components/sceneCapture.tsx, the requester)
 * and the GPGPU system (components/sceneGpgpuSystem.tsx, the
 * answerer). A separate zero-import module so neither side
 * pulls the other's dependency chain in for two strings.
 *
 * Protocol: the requester dispatches
 * PBR_EXPORT_POSITIONS_REQUEST_EVENT; the answerer replies
 * (once per request) with PBR_EXPORT_POSITIONS_EVENT whose
 * detail is { positions: Float32Array | null } — the diag
 * snapshot's raw RGBA positions (xyz + age per particle), or
 * null when no WebGPU snapshot can be served. Mask unit 2
 * adds an optional velocities field to the same detail
 * (Float32Array, xyz per particle, aligned with positions)
 * so the export can feed speed / age layer masks; answerers
 * without it simply omit the field.
 */
export const PBR_EXPORT_POSITIONS_REQUEST_EVENT = 'kalokagathia:pbr-export-positions-request';
export const PBR_EXPORT_POSITIONS_EVENT = 'kalokagathia:pbr-export-positions';

/**
 * Progress + cancel for a running export (unit 2). The
 * capture path dispatches PBR_EXPORT_PROGRESS_EVENT with
 * detail { active: boolean, done: number, total: number }
 * (samples) while an export runs, and a final
 * { active: false } when it ends for any reason. The deck
 * footer renders the progress from these events and
 * dispatches PBR_EXPORT_CANCEL_EVENT (no detail) when the
 * user asks to stop; the capture path polls it between
 * accumulation batches.
 */
export const PBR_EXPORT_PROGRESS_EVENT = 'kalokagathia:pbr-export-progress';
export const PBR_EXPORT_CANCEL_EVENT = 'kalokagathia:pbr-export-cancel';
