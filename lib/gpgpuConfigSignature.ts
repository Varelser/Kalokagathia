/**
 * gpgpuConfigSignature — HOTSPOT-04 (B2).
 *
 * The runtime's reseed / bake signatures ride on
 * `JSON.stringify(config)` — a full serialization of a ~700-key
 * config object, recomputed up to three times per render (the
 * emission signature and the two attribute-bake signatures in
 * useGpgpuRuntime). The config object for a given render is one
 * immutable object identity, so the serialized string is cached
 * per object identity in a WeakMap: a hit returns the identical
 * string `JSON.stringify(config)` would produce for that object,
 * and entries die with the config object (nothing accumulates).
 *
 * Identity discipline: configs are never mutated in place by the
 * app (every update builds a new object — morph / temporal
 * included), so identity is a sound key. A caller that mutated a
 * config after stringifying it would already be racing the
 * render it belongs to.
 */

const cache = new WeakMap<object, string>();

export const configSignatureCacheStats = { hits: 0, misses: 0 };

export function stringifyConfigSignature(config: object): string {
  const hit = cache.get(config);
  if (hit !== undefined) {
    configSignatureCacheStats.hits += 1;
    return hit;
  }
  configSignatureCacheStats.misses += 1;
  const out = JSON.stringify(config);
  cache.set(config, out);
  return out;
}
