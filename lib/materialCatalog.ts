// #491 — the materials catalog (the constitutive-law shelf).
//
// The shelf's content is DERIVED from the layer-2 registry
// (lib/gpgpuMpmMaterials.ts): every registered constitutive
// law appears on the shelf exactly once, in registry order,
// under the name the registry itself carries for users
// (nameJa / nameEn). There is no hand-kept list here — when a
// later unit registers another law in the registry, it joins
// the shelf by derivation alone (pinned by
// scripts/material-catalog-491.test.mjs, including a
// synthetic-registry pass-through check).
//
// Selecting an entry hands the law's legacy preset number to
// the existing application path — the config key
// gpgpuMpmMaterialPreset, which resolveMpm
// (lib/gpgpuMpm.ts) identifies through the same registry.
// This module adds no new application path and no new config
// key; it is the display-side data of the shelf, separated
// from the component that renders it (the #493 form).

import {
  MPM_MATERIAL_REGISTRY,
  type MpmMaterialRegistration,
} from './gpgpuMpmMaterials';

/** One entry of the materials shelf, in the user's words. */
export interface MaterialCatalogEntry {
  /** Registration id (stable identity for the shelf row). */
  id: string;
  /** The value handed to the existing application path:
   *  the legacy preset number the config key carries. */
  preset: number;
  /** Display name in the user's words (the registry's own
   *  user-facing names — no internal law ids, no numbers). */
  nameJa: string;
  nameEn: string;
}

/** Derive the shelf from a registry. Pure: the same registry
 *  always yields the same shelf, and the shelf follows the
 *  registry's content and order exactly. */
export function deriveMaterialCatalog(
  registry: ReadonlyArray<MpmMaterialRegistration>,
): MaterialCatalogEntry[] {
  return registry.map((material) => ({
    id: material.id,
    preset: material.preset,
    nameJa: material.nameJa,
    nameEn: material.nameEn,
  }));
}

/** The shelf as shipped: the derivation over the product
 *  registry (landed constitutive laws only — the registry
 *  itself holds nothing else). */
export const MATERIAL_CATALOG_ENTRIES: MaterialCatalogEntry[] =
  deriveMaterialCatalog(MPM_MATERIAL_REGISTRY);
