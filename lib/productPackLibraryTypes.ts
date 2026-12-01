import type { ParticleConfig } from '../types';

export type ProductPackFamily = 'touchdesigner' | 'trapcode' | 'universe' | 'hybrid' | 'houdini' | 'niagara' | 'geometrynodes' | 'unityvfx';

/**
 * Display labels for the pack families. The family keys above are
 * internal identifiers (they persist in saved data) and stay as-is;
 * everything user-facing must render through this map instead of the
 * raw key (Greek-coined family names, RENAME_MAP_GREEK §1-4).
 */
export const PRODUCT_PACK_FAMILY_LABELS: Record<ProductPackFamily, string> = {
  touchdesigner: 'Praxis',
  trapcode: 'Konis',
  universe: 'Kosmos',
  hybrid: 'Hybrid',
  houdini: 'Physis',
  niagara: 'Rhoe',
  geometrynodes: 'Tekton',
  unityvfx: 'Mechane',
};

export function productPackFamilyLabel(family: string): string {
  return (PRODUCT_PACK_FAMILY_LABELS as Record<string, string>)[family] ?? family;
}

/**
 * Display labels for the specialist-family slugs. The slugs themselves
 * are internal identifiers: they are matched against
 * TARGET_SPECIALIST_FAMILIES for coverage scoring and persist inside
 * saved project manifests, so the values stay as-is and only the
 * rendered form goes through this map (same pattern as the pack family
 * labels above; names follow RENAME_MAP_GREEK §2). The slugs never
 * appear in URLs, routes, file names or share links.
 */
export const SPECIALIST_FAMILY_LABELS: Record<string, string> = {
  'touch-feedback-topology': 'Praxis Feedback Topology',
  'touch-pop-force-cloud': 'Praxis STI Force Cloud',
  'touch-curve-relief-feedback': 'Praxis Curve Relief Feedback',
  'touch-top-cop-signal-field': 'Praxis EIK SYN Signal Field',
  'trapcode-particular-noir': 'Konis Noir',
  'trapcode-particular-audio-sparks': 'Konis Audio Sparks',
  'trapcode-form-lattice': 'Schema Lattice',
  'trapcode-form-sdf-swarm': 'Schema SDF Swarm',
  'universe-retro-feedback': 'Kosmos Retro Feedback',
  'universe-broadcast-ghost': 'Kosmos Broadcast Ghost',
  'hybrid-audio-operator-stack': 'Hybrid Audio Operator Stack',
  'hybrid-pdg-variant-sweep': 'Hybrid Taxis Variant Sweep',
  'hybrid-contact-sdf-scatter': 'Hybrid Contact SDF Scatter',
  'houdini-pyro-vortex-column': 'Phlox Vortex Column',
  'houdini-vellum-granular-drape': 'Hypha Granular Drape',
  'houdini-growth-arbor': 'Growth Arbor',
  'houdini-mpm-slurry-stack': 'MPM Slurry Stack',
  'houdini-destruction-fracture-debris': 'Destruction Fracture Debris',
  'houdini-shell-metaball-volume': 'Shell Metaball Volume',
  'niagara-stateless-orbit-mesh': 'Rhoe Stateless Orbit Mesh',
  'niagara-collision-burst-field': 'Rhoe Collision Burst Field',
  'niagara-chaos-magnetic-tubes': 'Rhoe Chaos Magnetic Tubes',
  'geometrynodes-simulation-lattice': 'Tekton Simulation Lattice',
  'geometrynodes-reaction-growth-plate': 'Tekton Reaction Growth Plate',
  'unity-vfx-gpu-sheet': 'Mechane GPU Sheet',
};

export function specialistFamilyLabel(slug: string): string {
  return SPECIALIST_FAMILY_LABELS[slug] ?? slug;
}

/**
 * Display form for coverage target keys of the shape `specialist/<slug>`
 * (gap / missing lists). Other axes' keys pass through unchanged.
 */
export function coverageTargetKeyLabel(key: string): string {
  const prefix = 'specialist/';
  return key.startsWith(prefix) ? `${prefix}${specialistFamilyLabel(key.slice(prefix.length))}` : key;
}

export interface ProductPackBundle {
  id: string;
  label: string;
  family: ProductPackFamily;
  summary: string;
  emphasis: string[];
  postStackId: string;
  solverFamilies: string[];
  specialistFamilies: string[];
  patch: Partial<ParticleConfig>;
  signature: Partial<ParticleConfig>;
}
