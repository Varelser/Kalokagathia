/**
 * App feature list — the data behind the feature-list part of the
 * settings page's 「アップデートと機能」 pane (env group B18, #494).
 *
 * The list is generated from the app's registered data, never kept
 * as a hand-maintained table: the kinds of expression come from the
 * preset shelf's tag derivation (lib/presetTags, derived from each
 * preset's config), and the remaining groups come from the catalog /
 * registry modules (solver families, render modes, the operator
 * recipe library, the parameter catalog). When a registry gains or
 * loses an entry, the list follows on the next build — there are no
 * hand-counted figures and no copied name lists in this module.
 * The pane (components/controlPanelSettingsFeatureList.tsx) only
 * reads the generated groups.
 */

import type { PresetRecord } from '../types';
import { getPresetTagCounts } from './presetTags';
import { SOLVER_FAMILIES, type SolverFamilyDef } from './solverFamilyRegistry';
import { RENDER_MODE_REGISTRY } from './renderModeRegistry';
import type { RenderModeDefinition } from './renderModeRegistryShared';
import { OPERATOR_RECIPE_LIBRARY } from './operatorMatrix';
import type { OperatorRecipe } from './operatorMatrixTypes';
import { PARAMETER_CATALOG, type ParameterCatalogEntry } from './parameterCatalog';

export interface AppFeatureListSources {
  presets: readonly PresetRecord[];
  solverFamilies: readonly SolverFamilyDef[];
  renderModes: readonly RenderModeDefinition[];
  operatorRecipes: readonly OperatorRecipe[];
  parameters: readonly ParameterCatalogEntry[];
}

export interface AppFeatureGroup {
  id: string;
  title: { ja: string; en: string };
  /** Registered names, in registry order, duplicates removed. */
  items: string[];
}

export const APP_FEATURE_LIST_TITLE = { ja: '機能一覧', en: 'Feature list' } as const;

const uniqueInOrder = (names: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
};

/** Generate the feature list from the given registered data. */
export function buildAppFeatureList(sources: AppFeatureListSources): AppFeatureGroup[] {
  return [
    {
      id: 'expression',
      title: { ja: '表現の種類', en: 'Kinds of expression' },
      items: getPresetTagCounts([...sources.presets]).map((entry) => entry.tag),
    },
    {
      id: 'simulation',
      title: { ja: '物理の方式', en: 'Simulation methods' },
      items: uniqueInOrder(sources.solverFamilies.map((family) => family.label)),
    },
    {
      id: 'rendering',
      title: { ja: '描画の方式', en: 'Rendering modes' },
      items: uniqueInOrder(sources.renderModes.map((mode) => mode.label)),
    },
    {
      id: 'operators',
      title: { ja: '演算子', en: 'Operators' },
      items: uniqueInOrder(sources.operatorRecipes.map((recipe) => recipe.label)),
    },
    {
      id: 'parameters',
      title: { ja: '調整できる項目', en: 'Adjustable parameters' },
      items: uniqueInOrder(sources.parameters.map((entry) => entry.label)),
    },
  ];
}

/** Generate the feature list from the app's own registries. */
export function buildAppFeatureListFromRegistries(
  presets: readonly PresetRecord[],
): AppFeatureGroup[] {
  return buildAppFeatureList({
    presets,
    solverFamilies: SOLVER_FAMILIES,
    renderModes: RENDER_MODE_REGISTRY,
    operatorRecipes: OPERATOR_RECIPE_LIBRARY,
    parameters: PARAMETER_CATALOG,
  });
}
