/**
 * Display metadata for the GPGPU force chunks (TD §7 stage 2,
 * Phase 34). The chunk set and default order live in
 * lib/gpgpuForceOrder.ts; this module adds, per chunk, the
 * panel label, whether the chunk is variant-gated (spliced
 * into the shader only while its enable key is on), a note
 * for the chunks whose relative order changes the result,
 * and a pure readout of whether the force is currently
 * active under a given config.
 *
 * Activity is governed by keys that are independent of the
 * order key — the order editor only permutes; it never
 * enables or disables. 'derived' means the panel cannot
 * decide activity from config alone (slope follows the
 * terrain texture's existence at runtime).
 */
import type { ParticleConfig } from '../types';
import type { GpgpuExtendedForceChunkName, GpgpuForceChunkName } from './gpgpuForceOrder';
import { fieldInstancesActive, resolveFieldInstances, type FieldInstanceKind } from './gpgpuFieldInstances';
import { relDragActive } from './gpgpuSpeedDragSpin';
import { meanderStandaloneActive } from './gpgpuMeander';
import { genericSurfaceTensionActive } from './gpgpuLifecycle';
import { pathFollowActive } from './gpgpuPathFollow';
import { sheeterActive } from './gpgpuSheeter';
import { densityRepelActive } from './gpgpuDensityRepel';
import { groupForceActive } from './gpgpuGroupForce';

export type ForceChunkActivity = 'active' | 'inactive' | 'derived';

export interface GpgpuForceChunkMeta<N extends string = GpgpuForceChunkName> {
  name: N;
  label: string;
  /** Spliced into the shader string only while its enable key is on. */
  variantGated: boolean;
  /** Why this chunk's relative order matters, when it does. */
  orderNote?: string;
}

const ASSIGN_NOTE = 'vel を代入で置き換えるため、このチャンクより前に蓄積された速度は捨てられます（space mode 1/2 のとき）';
const READ_NOTE = '現在の vel を読むため、前に置いたフォースの蓄積が効き方に影響します';

export const GPGPU_FORCE_CHUNK_META: readonly GpgpuForceChunkMeta[] = [
  { name: 'pyro-buoyancy', label: 'Phlox Buoyancy', variantGated: false },
  { name: 'turbulence', label: 'Turbulence', variantGated: false },
  { name: 'audio-blast', label: 'Audio Blast', variantGated: false },
  // Golden Showcase GS-01 (candidate E): the tangential
  // twin of 'audio-blast', gated by the gpgpuAudioSwirl key.
  { name: 'audio-swirl', label: 'Audio Swirl', variantGated: true },
  { name: 'nbody', label: 'N-Body', variantGated: false },
  { name: 'curl', label: 'Curl', variantGated: false },
  { name: 'pyro-disturbance', label: 'Phlox Disturbance', variantGated: false },
  { name: 'boids', label: 'Boids', variantGated: false },
  { name: 'kuramoto', label: 'Kuramoto', variantGated: false },
  { name: 'particle-life', label: 'Particle Life', variantGated: false, orderNote: '蓄積した vel を減衰させ、上限を超えるとクランプします。前にあるフォースだけが対象になります' },
  { name: 'attractor', label: 'Attractor', variantGated: false, orderNote: ASSIGN_NOTE },
  { name: 'attractor-2', label: 'Attractor 2', variantGated: true, orderNote: ASSIGN_NOTE },
  { name: 'attractor-3', label: 'Attractor 3', variantGated: true, orderNote: ASSIGN_NOTE },
  { name: 'attractor-4', label: 'Attractor 4', variantGated: true, orderNote: ASSIGN_NOTE },
  { name: 'levy', label: 'Lévy', variantGated: false },
  { name: 'vortex', label: 'Vortex', variantGated: false },
  { name: 'wind', label: 'Wind', variantGated: false },
  { name: 'wind-volume', label: 'Wind Volume', variantGated: false },
  { name: 'slope', label: 'Slope', variantGated: false },
  { name: 'well', label: 'Well', variantGated: false },
  { name: 'elastic', label: 'Elastic', variantGated: false },
  { name: 'magnetic', label: 'Magnetic', variantGated: false, orderNote: READ_NOTE },
  { name: 'steer-avoid', label: 'Steer Avoid', variantGated: false },
  { name: 'steer-seek', label: 'Steer Seek', variantGated: true, orderNote: READ_NOTE },
  { name: 'field-instances', label: 'Field Instances', variantGated: true },
  { name: 'rel-drag', label: 'Relative Drag', variantGated: true },
  { name: 'meander', label: 'Meander', variantGated: true },
  { name: 'surface-tension', label: 'Surface Tension (generic)', variantGated: true, orderNote: READ_NOTE },
  // GS-07 premise work: the optical-flow chunk, gated by the
  // gpgpuFlowForceEnabled key (appended last, like every
  // variant-gated chunk before it).
  { name: 'flow', label: 'Optical Flow', variantGated: true },
  // PATH-FOLLOW: the body path-follow chunk, gated by the
  // gpgpuPathFollowEnabled / gpgpuPathFollowAttachEnabled
  // keys (appended last, like every variant-gated chunk
  // before it). The meta entry was added at integration:
  // the PATH-FOLLOW manifest did not list this file, but
  // the coverage invariant (phase34) requires the meta to
  // cover exactly the resolver's chunk set.
  { name: 'path-follow', label: 'Path Follow', variantGated: true },
  // Surface force family: the Sheeter chunk, gated by the
  // gpgpuSheeterStrength key (appended last, like every
  // variant-gated chunk before it).
  { name: 'sheeter', label: 'Sheeter', variantGated: true },
  // XP §2-08: the density repulsion operator, gated by
  // the gpgpuDensityRepelEnabled key (appended last,
  // like every variant-gated chunk before it).
  { name: 'density-repel', label: 'Density Repulsion', variantGated: true },
  // Unit U2-2: the group force house, gated by the
  // gpgpuGroupForceEnabled key + at least one declared
  // pair reaching the tables (appended last, like every
  // variant-gated chunk before it).
  { name: 'group-force', label: 'Group Force', variantGated: true },
];

/** Opt-in composable chunk metadata (XP §4-17: per-kind field splits
 *  + custom-force). Kept separate from GPGPU_FORCE_CHUNK_META so the
 *  default 33-entry table stays unchanged while Force Order Graph can
 *  display and inspect orders that opt into these chunks. */
export const GPGPU_EXTENDED_FORCE_CHUNK_META: readonly GpgpuForceChunkMeta<GpgpuExtendedForceChunkName>[] = [
  { name: 'field-vortex', label: 'Field: Vortex', variantGated: true },
  { name: 'field-well', label: 'Field: Well', variantGated: true },
  { name: 'field-wind', label: 'Field: Wind', variantGated: true },
  { name: 'field-drag', label: 'Field: Drag', variantGated: true, orderNote: READ_NOTE },
  { name: 'field-crown', label: 'Field: Crown', variantGated: true },
  { name: 'custom-force', label: 'Custom Force', variantGated: true, orderNote: READ_NOTE },
];

const META_BY_NAME = new Map<string, GpgpuForceChunkMeta<GpgpuExtendedForceChunkName>>([
  ...GPGPU_FORCE_CHUNK_META.map((m) => [m.name, m] as const),
  ...GPGPU_EXTENDED_FORCE_CHUNK_META.map((m) => [m.name, m] as const),
]);

export function gpgpuForceChunkMeta(name: GpgpuExtendedForceChunkName): GpgpuForceChunkMeta<GpgpuExtendedForceChunkName> {
  return META_BY_NAME.get(name)!;
}

function fieldKindActive(config: ParticleConfig, kind: FieldInstanceKind): boolean {
  return resolveFieldInstances(config).instances.some((inst) => inst.kind === kind);
}

/**
 * Whether the force currently contributes, read from the
 * config keys that guard it (mirrors the survey table in
 * TD7_STAGE2_SURVEY_FORCE.md §3). This is a display readout
 * only; the shader guards remain the source of truth.
 */
export function resolveForceChunkActive(name: GpgpuExtendedForceChunkName, config: ParticleConfig): ForceChunkActivity {
  const on = (v: boolean) => (v ? 'active' : 'inactive') as ForceChunkActivity;
  switch (name) {
    case 'pyro-buoyancy': return on(config.gpgpuPyroEnabled);
    case 'turbulence': return on(config.gpgpuTurbulence > 0.001);
    case 'audio-blast': return on(config.gpgpuAudioReactive && config.audioEnabled);
    case 'audio-swirl': return on(config.gpgpuAudioReactive && config.audioEnabled && config.gpgpuAudioSwirl > 0);
    case 'nbody': return on(config.gpgpuNBodyEnabled);
    case 'curl': return on(config.gpgpuCurlEnabled);
    case 'pyro-disturbance': return on(config.gpgpuPyroEnabled && config.gpgpuPyroDisturbance > 0);
    case 'boids': return on(config.gpgpuBoidsEnabled);
    case 'kuramoto': return on(config.gpgpuKuramotoEnabled);
    case 'particle-life': return on(config.gpgpuParticleLifeEnabled);
    case 'attractor': return on(config.gpgpuAttractorEnabled);
    case 'attractor-2': return on(config.gpgpuAttractor2Enabled);
    case 'attractor-3': return on(config.gpgpuAttractor3Enabled);
    case 'attractor-4': return on(config.gpgpuAttractor4Enabled);
    case 'levy': return on(config.gpgpuLevyEnabled);
    case 'vortex': return on(config.gpgpuVortexEnabled);
    case 'wind': return on(config.gpgpuWindEnabled);
    case 'wind-volume': return on(config.gpgpuWindVolumeEnabled);
    case 'slope': return 'derived';
    case 'well': return on(config.gpgpuWellEnabled);
    case 'elastic': return on(config.gpgpuElasticEnabled);
    case 'magnetic': return on(config.gpgpuMagneticEnabled);
    case 'steer-avoid': return on(config.gpgpuSteerAvoid > 0 && config.gpgpuSdfEnabled);
    case 'steer-seek': return on(config.gpgpuSteerSeekEnabled);
    case 'field-instances': return on(fieldInstancesActive(config));
    case 'rel-drag': return on(relDragActive(config));
    case 'meander': return on(meanderStandaloneActive(config));
    case 'surface-tension': return on(genericSurfaceTensionActive(config));
    // Like 'slope': the force also needs the supplied field to
    // exist at runtime (an estimated flow field registered), so
    // the panel cannot decide activity from config alone.
    case 'flow': return 'derived';
    case 'path-follow': return on(pathFollowActive(config));
    case 'sheeter': return on(sheeterActive(config));
    case 'density-repel': return on(densityRepelActive(config));
    case 'group-force': return on(groupForceActive(config));
    case 'field-vortex': return on(fieldKindActive(config, 'vortex'));
    case 'field-well': return on(fieldKindActive(config, 'well'));
    case 'field-wind': return on(fieldKindActive(config, 'wind'));
    case 'field-drag': return on(fieldKindActive(config, 'drag'));
    case 'field-crown': return on(fieldKindActive(config, 'crown'));
    case 'custom-force': return on(Boolean(config.gpgpuCustomForceEnabled && (config.gpgpuCustomForceCode ?? '').trim().length > 0));
    default: return 'inactive';
  }
}
