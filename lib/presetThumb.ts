/**
 * LIVEQA-FIX P-7 (2026-12-06, isolated unit): catalog thumbnail URLs
 * for preset cards.
 *
 * Cards in the shelf link to /catalog/thumbs/<id>.jpg, a static asset
 * that exists only for library / generated-collection ids (the deploy
 * tree's catalog is built from those collections). A preset the user
 * saves locally gets a locally minted id from createPresetId()
 * (lib/appStateLibrary.ts): `preset-<epoch millis>-<base36 random>`.
 * No thumbnail file is ever published for such an id, so rendering
 * the <img> fired a guaranteed-404 request on every card paint (the
 * card's onError hid the broken image, but the request still went
 * out). presetThumbUrl returns null for locally minted ids so the
 * card renders no <img> at all and the request never fires; every
 * other id keeps the exact URL it had before.
 *
 * The pattern is anchored to the createPresetId shape on purpose:
 * library ids are slugs ('starter-…', 'product-pack-…') and generated
 * ids are slugs too ('chua-att-double-scroll' style) — none of the
 * 2,106 generated-collection ids matches this pattern (checked
 * against public/generated-collection.json at unit time).
 */
export const LOCALLY_MINTED_PRESET_ID_PATTERN = /^preset-\d+-[0-9a-z]+$/;

export function isLocallyMintedPresetId(id: string): boolean {
  return LOCALLY_MINTED_PRESET_ID_PATTERN.test(id);
}

export function presetThumbUrl(id: string): string | null {
  if (isLocallyMintedPresetId(id)) return null;
  return `/catalog/thumbs/${id}.jpg`;
}
