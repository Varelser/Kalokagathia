import type { UiStringId } from '../lib/uiStrings';
import type { ProceduralGuide, ProceduralMode } from './proceduralModeSettingsTypes';

export const PROCEDURAL_LABELS: Partial<Record<ProceduralMode, string>> = {
  sheet: 'Membrane Surface',
  surface_shell: 'Surface Shell',
  surface_patch: 'Surface Patch',
  brush_surface: 'Brush Surface',
  fiber_field: 'Fiber Field',
  growth_field: 'Growth Field',
  deposition_field: 'Deposition Field',
  crystal_aggregate: 'Crystal Aggregate',
  erosion_trail: 'Erosion Trail',
  voxel_lattice: 'Voxel Lattice',
  crystal_deposition: 'Crystal Deposition',
  reaction_diffusion: 'Reaction Diffusion',
  volume_fog: 'Volume Fog',
  cloth_membrane: 'Cloth Membrane',
  viscous_flow: 'Viscous Flow',
  granular_fall: 'Granular Fall',
  fracture_grammar: 'Fracture Grammar',
  growth_grammar: 'Growth Grammar',
  elastic_sheet: 'Elastic Sheet',
  capillary_sheet: 'Capillary Sheet',
  sediment_stack: 'Sediment Stack',
  cellular_front: 'Cellular Front',
  biofilm_skin: 'Biofilm Skin',
  elastic_lattice: 'Elastic Lattice',
  viscoelastic_membrane: 'Viscoelastic Membrane',
  percolation_sheet: 'Percolation Sheet',
  talus_heap: 'Talus Heap',
  corrosion_front: 'Corrosion Front',
  creep_lattice: 'Creep Lattice',
  advection_flow: 'Advection Flow',
  vortex_transport: 'Vortex Transport',
  pressure_cells: 'Pressure Cells',
  avalanche_field: 'Avalanche Field',
  jammed_pack: 'Jammed Pack',
  melt_front: 'Melt Front',
  freeze_skin: 'Freeze Skin',
  condense_field: 'Condense Field',
  evaporative_sheet: 'Evaporative Sheet',
  sublimate_cloud: 'Sublimate Cloud',
};

export type ProceduralGuideText = {
  summary: UiStringId;
  bestSources: string[];
  useCases: UiStringId[];
  tips: UiStringId[];
  recommendedRanges: Array<{ label: string; value: string }>;
};

export const PROCEDURAL_GUIDES: Partial<Record<ProceduralMode, ProceduralGuideText>> = {
  sheet: {
    summary: 'mode.labels.sheet.summary',
    bestSources: ['plane', 'grid', 'text'],
    useCases: ['mode.labels.sheet.useCase1', 'mode.labels.sheet.useCase2', 'mode.labels.sheet.useCase3'],
    tips: ['mode.labels.sheet.tip1', 'mode.labels.sheet.tip2'],
    recommendedRanges: [
      { label: 'Opacity', value: '0.35–0.80' },
      { label: 'Fresnel', value: '0.30–0.85' },
      { label: 'Audio', value: '0.00–0.35' },
    ],
  },
  surface_shell: {
    summary: 'mode.labels.surface_shell.summary',
    bestSources: ['sphere', 'cube'],
    useCases: ['mode.labels.surface_shell.useCase1', 'mode.labels.surface_shell.useCase2', 'mode.labels.surface_shell.useCase3'],
    tips: ['mode.labels.surface_shell.tip1', 'mode.labels.surface_shell.tip2'],
    recommendedRanges: [
      { label: 'Opacity', value: '0.30–0.75' },
      { label: 'Point Budget', value: '768–4096' },
      { label: 'Jitter', value: '0.03–0.18' },
    ],
  },
  surface_patch: {
    summary: 'mode.labels.surface_patch.summary',
    bestSources: ['plane', 'text'],
    useCases: ['mode.labels.surface_patch.useCase1', 'mode.labels.surface_patch.useCase2', 'mode.labels.surface_patch.useCase3'],
    tips: ['mode.labels.surface_patch.tip1', 'mode.labels.surface_patch.tip2'],
    recommendedRanges: [
      { label: 'Resolution', value: '24–72' },
      { label: 'Relax', value: '0.15–0.50' },
      { label: 'Opacity', value: '0.40–0.85' },
    ],
  },
  brush_surface: {
    summary: 'mode.labels.brush_surface.summary',
    bestSources: ['plane', 'text', 'image'],
    useCases: ['mode.labels.brush_surface.useCase1', 'mode.labels.brush_surface.useCase2', 'mode.labels.brush_surface.useCase3'],
    tips: ['mode.labels.brush_surface.tip1', 'mode.labels.brush_surface.tip2'],
    recommendedRanges: [
      { label: 'Layers', value: '3–8' },
      { label: 'Jitter', value: '0.10–0.40' },
      { label: 'Scale', value: '0.80–1.60' },
    ],
  },
  fiber_field: {
    summary: 'mode.labels.fiber_field.summary',
    bestSources: ['cylinder', 'sphere'],
    useCases: ['mode.labels.fiber_field.useCase1', 'mode.labels.fiber_field.useCase2', 'mode.labels.fiber_field.useCase3'],
    tips: ['mode.labels.fiber_field.tip1', 'mode.labels.fiber_field.tip2'],
    recommendedRanges: [
      { label: 'Length', value: '0.45–1.10' },
      { label: 'Density', value: '0.30–0.65' },
      { label: 'Curl', value: '0.15–0.50' },
    ],
  },
  growth_field: {
    summary: 'mode.labels.growth_field.summary',
    bestSources: ['sphere', 'plane'],
    useCases: ['mode.labels.growth_field.useCase1', 'mode.labels.growth_field.useCase2', 'mode.labels.growth_field.useCase3'],
    tips: ['mode.labels.growth_field.tip1', 'mode.labels.growth_field.tip2'],
    recommendedRanges: [
      { label: 'Branches', value: '4–9' },
      { label: 'Length', value: '0.70–1.15' },
      { label: 'Spread', value: '0.30–0.60' },
    ],
  },
  deposition_field: {
    summary: 'mode.labels.deposition_field.summary',
    bestSources: ['plane', 'image'],
    useCases: ['mode.labels.deposition_field.useCase1', 'mode.labels.deposition_field.useCase2', 'mode.labels.deposition_field.useCase3'],
    tips: ['mode.labels.deposition_field.tip1', 'mode.labels.deposition_field.tip2'],
    recommendedRanges: [
      { label: 'Relief', value: '0.25–0.65' },
      { label: 'Erosion', value: '0.10–0.35' },
      { label: 'Bands', value: '3–7' },
    ],
  },
  crystal_aggregate: {
    summary: 'mode.labels.crystal_aggregate.summary',
    bestSources: ['sphere', 'cube'],
    useCases: ['mode.labels.crystal_aggregate.useCase1', 'mode.labels.crystal_aggregate.useCase2', 'mode.labels.crystal_aggregate.useCase3'],
    tips: ['mode.labels.crystal_aggregate.tip1', 'mode.labels.crystal_aggregate.tip2'],
    recommendedRanges: [
      { label: 'Scale', value: '0.90–1.60' },
      { label: 'Density', value: '0.35–0.70' },
      { label: 'Spread', value: '0.18–0.45' },
    ],
  },
  erosion_trail: {
    summary: 'mode.labels.erosion_trail.summary',
    bestSources: ['plane', 'text'],
    useCases: ['mode.labels.erosion_trail.useCase1', 'mode.labels.erosion_trail.useCase2', 'mode.labels.erosion_trail.useCase3'],
    tips: ['mode.labels.erosion_trail.tip1', 'mode.labels.erosion_trail.tip2'],
    recommendedRanges: [
      { label: 'Density', value: '0.35–0.65' },
      { label: 'Length', value: '0.60–1.10' },
      { label: 'Drift', value: '0.12–0.38' },
    ],
  },
  voxel_lattice: {
    summary: 'mode.labels.voxel_lattice.summary',
    bestSources: ['cube', 'plane'],
    useCases: ['mode.labels.voxel_lattice.useCase1', 'mode.labels.voxel_lattice.useCase2', 'mode.labels.voxel_lattice.useCase3'],
    tips: ['mode.labels.voxel_lattice.tip1', 'mode.labels.voxel_lattice.tip2'],
    recommendedRanges: [
      { label: 'Scale', value: '1.00–1.40' },
      { label: 'Density', value: '0.30–0.55' },
      { label: 'Snap', value: '0.55–0.85' },
    ],
  },
  crystal_deposition: {
    summary: 'mode.labels.crystal_deposition.summary',
    bestSources: ['plane', 'image'],
    useCases: ['mode.labels.crystal_deposition.useCase1', 'mode.labels.crystal_deposition.useCase2', 'mode.labels.crystal_deposition.useCase3'],
    tips: ['mode.labels.crystal_deposition.tip1', 'mode.labels.crystal_deposition.tip2'],
    recommendedRanges: [
      { label: 'Crystal Scale', value: '1.05–1.50' },
      { label: 'Density', value: '0.42–0.66' },
      { label: 'Relief', value: '0.30–0.58' },
    ],
  },
  reaction_diffusion: {
    summary: 'mode.labels.reaction_diffusion.summary',
    bestSources: ['plane', 'text'],
    useCases: ['mode.labels.reaction_diffusion.useCase1', 'mode.labels.reaction_diffusion.useCase2', 'mode.labels.reaction_diffusion.useCase3'],
    tips: ['mode.labels.reaction_diffusion.tip1', 'mode.labels.reaction_diffusion.tip2'],
    recommendedRanges: [
      { label: 'Feed', value: '0.020–0.036' },
      { label: 'Kill', value: '0.045–0.062' },
      { label: 'Warp', value: '0.10–0.32' },
    ],
  },
  volume_fog: {
    summary: 'mode.labels.volume_fog.summary',
    bestSources: ['sphere', 'cube'],
    useCases: ['mode.labels.volume_fog.useCase1', 'mode.labels.volume_fog.useCase2', 'mode.labels.volume_fog.useCase3'],
    tips: ['mode.labels.volume_fog.tip1', 'mode.labels.volume_fog.tip2'],
    recommendedRanges: [
      { label: 'Density', value: '0.18–0.42' },
      { label: 'Depth', value: '0.45–0.90' },
      { label: 'Slices', value: '14–28' },
    ],
  },
  cloth_membrane: {
    summary: 'mode.labels.cloth_membrane.summary',
    bestSources: ['plane', 'text', 'cylinder'],
    useCases: ['mode.labels.cloth_membrane.useCase1', 'mode.labels.cloth_membrane.useCase2', 'mode.labels.cloth_membrane.useCase3'],
    tips: ['mode.labels.cloth_membrane.tip1', 'mode.labels.cloth_membrane.tip2'],
    recommendedRanges: [
      { label: 'Opacity', value: '0.38–0.78' },
      { label: 'Fresnel', value: '0.32–0.82' },
      { label: 'Audio', value: '0.00–0.28' },
    ],
  },
  viscous_flow: {
    summary: 'mode.labels.viscous_flow.summary',
    bestSources: ['plane', 'image', 'video'],
    useCases: ['mode.labels.viscous_flow.useCase1', 'mode.labels.viscous_flow.useCase2', 'mode.labels.viscous_flow.useCase3'],
    tips: ['mode.labels.viscous_flow.tip1', 'mode.labels.viscous_flow.tip2'],
    recommendedRanges: [
      { label: 'Layers', value: '4–9' },
      { label: 'Jitter', value: '0.10–0.34' },
      { label: 'Scale', value: '0.95–1.45' },
    ],
  },
  granular_fall: {
    summary: 'mode.labels.granular_fall.summary',
    bestSources: ['sphere', 'plane', 'video'],
    useCases: ['mode.labels.granular_fall.useCase1', 'mode.labels.granular_fall.useCase2', 'mode.labels.granular_fall.useCase3'],
    tips: ['mode.labels.granular_fall.tip1', 'mode.labels.granular_fall.tip2'],
    recommendedRanges: [
      { label: 'Scale', value: '0.78–1.25' },
      { label: 'Density', value: '0.48–0.82' },
      { label: 'Spread', value: '0.18–0.40' },
    ],
  },
  fracture_grammar: {
    summary: 'mode.labels.fracture_grammar.summary',
    bestSources: ['plane', 'text', 'grid'],
    useCases: ['mode.labels.fracture_grammar.useCase1', 'mode.labels.fracture_grammar.useCase2', 'mode.labels.fracture_grammar.useCase3'],
    tips: ['mode.labels.fracture_grammar.tip1', 'mode.labels.fracture_grammar.tip2'],
    recommendedRanges: [
      { label: 'Branches', value: '4–8' },
      { label: 'Length', value: '0.60–1.00' },
      { label: 'Spread', value: '0.20–0.46' },
    ],
  },
  growth_grammar: {
    summary: 'mode.labels.growth_grammar.summary',
    bestSources: ['sphere', 'plane', 'text'],
    useCases: ['mode.labels.growth_grammar.useCase1', 'mode.labels.growth_grammar.useCase2', 'mode.labels.growth_grammar.useCase3'],
    tips: ['mode.labels.growth_grammar.tip1', 'mode.labels.growth_grammar.tip2'],
    recommendedRanges: [
      { label: 'Branches', value: '5–10' },
      { label: 'Length', value: '0.72–1.18' },
      { label: 'Spread', value: '0.32–0.62' },
    ],
  },
  elastic_sheet: {
    summary: 'mode.labels.elastic_sheet.summary',
    bestSources: ['plane', 'cylinder', 'text'],
    useCases: ['mode.labels.elastic_sheet.useCase1', 'mode.labels.elastic_sheet.useCase2', 'mode.labels.elastic_sheet.useCase3'],
    tips: ['mode.labels.elastic_sheet.tip1'],
    recommendedRanges: [
      { label: 'Opacity', value: '0.40–0.78' },
      { label: 'Fresnel', value: '0.36–0.86' },
      { label: 'Audio', value: '0.00–0.30' },
    ],
  },
  capillary_sheet: {
    summary: 'mode.labels.capillary_sheet.summary',
    bestSources: ['text', 'image', 'plane'],
    useCases: ['mode.labels.capillary_sheet.useCase1', 'mode.labels.capillary_sheet.useCase2', 'mode.labels.capillary_sheet.useCase3'],
    tips: ['mode.labels.capillary_sheet.tip1'],
    recommendedRanges: [
      { label: 'Relief', value: '0.28–0.62' },
      { label: 'Erosion', value: '0.08–0.28' },
      { label: 'Bands', value: '4–8' },
    ],
  },
  sediment_stack: {
    summary: 'mode.labels.sediment_stack.summary',
    bestSources: ['plane', 'sphere', 'grid'],
    useCases: ['mode.labels.sediment_stack.useCase1', 'mode.labels.sediment_stack.useCase2', 'mode.labels.sediment_stack.useCase3'],
    tips: ['mode.labels.sediment_stack.tip1'],
    recommendedRanges: [
      { label: 'Scale', value: '0.72–1.08' },
      { label: 'Density', value: '0.56–0.84' },
      { label: 'Spread', value: '0.12–0.28' },
    ],
  },
  cellular_front: {
    summary: 'mode.labels.cellular_front.summary',
    bestSources: ['grid', 'text', 'plane'],
    useCases: ['mode.labels.cellular_front.useCase1', 'mode.labels.cellular_front.useCase2', 'mode.labels.cellular_front.useCase3'],
    tips: ['mode.labels.cellular_front.tip1'],
    recommendedRanges: [
      { label: 'Feed', value: '0.020–0.034' },
      { label: 'Kill', value: '0.044–0.058' },
      { label: 'Warp', value: '0.10–0.28' },
    ],
  },
  biofilm_skin: {
    summary: 'mode.labels.biofilm_skin.summary',
    bestSources: ['image', 'video', 'plane'],
    useCases: ['mode.labels.biofilm_skin.useCase1', 'mode.labels.biofilm_skin.useCase2', 'mode.labels.biofilm_skin.useCase3'],
    tips: ['mode.labels.biofilm_skin.tip1', 'mode.labels.biofilm_skin.tip2'],
    recommendedRanges: [
      { label: 'Feed', value: '0.018–0.030' },
      { label: 'Kill', value: '0.038–0.050' },
      { label: 'Warp', value: '0.18–0.40' },
    ],
  },
  elastic_lattice: {
    summary: 'mode.labels.elastic_lattice.summary',
    bestSources: ['grid', 'cube', 'cylinder'],
    useCases: ['mode.labels.elastic_lattice.useCase1', 'mode.labels.elastic_lattice.useCase2', 'mode.labels.elastic_lattice.useCase3'],
    tips: ['mode.labels.elastic_lattice.tip1'],
    recommendedRanges: [
      { label: 'Scale', value: '1.00–1.28' },
      { label: 'Density', value: '0.28–0.52' },
      { label: 'Snap', value: '0.38–0.72' },
    ],
  },
  viscoelastic_membrane: {
    summary: 'mode.labels.viscoelastic_membrane.summary',
    bestSources: ['plane', 'cylinder', 'text'],
    useCases: ['mode.labels.viscoelastic_membrane.useCase1', 'mode.labels.viscoelastic_membrane.useCase2', 'mode.labels.viscoelastic_membrane.useCase3'],
    tips: ['mode.labels.viscoelastic_membrane.tip1'],
    recommendedRanges: [
      { label: 'Opacity', value: '0.42–0.78' },
      { label: 'Fresnel', value: '0.42–0.86' },
      { label: 'Audio', value: '0.04–0.30' },
    ],
  },
  percolation_sheet: {
    summary: 'mode.labels.percolation_sheet.summary',
    bestSources: ['text', 'image', 'plane'],
    useCases: ['mode.labels.percolation_sheet.useCase1', 'mode.labels.percolation_sheet.useCase2', 'mode.labels.percolation_sheet.useCase3'],
    tips: ['mode.labels.percolation_sheet.tip1'],
    recommendedRanges: [
      { label: 'Relief', value: '0.34–0.68' },
      { label: 'Erosion', value: '0.06–0.24' },
      { label: 'Bands', value: '5–9' },
    ],
  },
  talus_heap: {
    summary: 'mode.labels.talus_heap.summary',
    bestSources: ['plane', 'sphere', 'grid'],
    useCases: ['mode.labels.talus_heap.useCase1', 'mode.labels.talus_heap.useCase2', 'mode.labels.talus_heap.useCase3'],
    tips: ['mode.labels.talus_heap.tip1'],
    recommendedRanges: [
      { label: 'Scale', value: '0.62–1.02' },
      { label: 'Density', value: '0.62–0.90' },
      { label: 'Spread', value: '0.10–0.24' },
    ],
  },
  corrosion_front: {
    summary: 'mode.labels.corrosion_front.summary',
    bestSources: ['grid', 'text', 'plane'],
    useCases: ['mode.labels.corrosion_front.useCase1', 'mode.labels.corrosion_front.useCase2', 'mode.labels.corrosion_front.useCase3'],
    tips: ['mode.labels.corrosion_front.tip1'],
    recommendedRanges: [
      { label: 'Feed', value: '0.018–0.030' },
      { label: 'Kill', value: '0.040–0.054' },
      { label: 'Warp', value: '0.14–0.34' },
    ],
  },
  creep_lattice: {
    summary: 'mode.labels.creep_lattice.summary',
    bestSources: ['grid', 'cube', 'cylinder'],
    useCases: ['mode.labels.creep_lattice.useCase1', 'mode.labels.creep_lattice.useCase2', 'mode.labels.creep_lattice.useCase3'],
    tips: ['mode.labels.creep_lattice.tip1'],
    recommendedRanges: [
      { label: 'Scale', value: '1.02–1.34' },
      { label: 'Density', value: '0.26–0.48' },
      { label: 'Snap', value: '0.24–0.56' },
    ],
  },
};

export const resolveProceduralGuide = (
  guide: ProceduralGuideText | undefined,
  t: (id: UiStringId) => string,
): ProceduralGuide | undefined =>
  guide
    ? {
        summary: t(guide.summary),
        bestSources: guide.bestSources,
        useCases: guide.useCases.map((id) => t(id)),
        tips: guide.tips.map((id) => t(id)),
        recommendedRanges: guide.recommendedRanges,
      }
    : undefined;
