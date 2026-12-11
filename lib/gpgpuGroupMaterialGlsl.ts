/**
 * PM-G: the GLSL chunks and string rewrites for the
 * group-material variant of the draw / geometry shaders.
 *
 * The variant stands only when an assigned group defines
 * an in-scope channel (lib/gpgpuGroupMaterialResolve.ts);
 * with the variant off, both builders assemble the stock
 * strings byte-identically (no chunk below is spliced).
 *
 * The vertex samples the four resolved data textures at
 * the particle's texel and passes the values as varyings.
 * The fragment resolves each channel as
 * mix(scene uniform, group value, mask bit). The PBR
 * chunk's five channel uniforms are rewritten to mutable
 * globals (declarations protected), which the assign
 * chunk sets at the top of main — the shade functions
 * then read the resolved values without signature
 * changes.
 */

export const GM_VERT_UNIFORMS = /* glsl */ `  // Group materials (PM-G): the per-particle resolved
  // channel textures (CPU resolution over the bake
  // attributes; mask bit per channel).
  uniform sampler2D uGmTex0;
  uniform sampler2D uGmTex1;
  uniform sampler2D uGmTex2;
  uniform sampler2D uGmMaskTex;
  uniform bool      uGmEnabled;
`;

export const GM_VERT_VARYING = /* glsl */ `  varying vec4  vGm0;
  varying vec4  vGm1;
  varying vec4  vGm2;
  varying float vGmMask;
`;

/** The vertex compute chunk; `uv` is the particle texel
 *  coordinate expression of the host shader. */
export function gmVertCompute(uv: string): string {
  return /* glsl */ `    // Group materials (PM-G): sample the resolved
    // channels for this particle.
    vGm0 = vec4(0.0);
    vGm1 = vec4(0.0);
    vGm2 = vec4(0.0);
    vGmMask = 0.0;
    if (uGmEnabled) {
      vGm0 = texture2D(uGmTex0, ${uv});
      vGm1 = texture2D(uGmTex1, ${uv});
      vGm2 = texture2D(uGmTex2, ${uv});
      vGmMask = texture2D(uGmMaskTex, ${uv}).x;
    }
`;
}

export const GM_FRAG_VARYING = /* glsl */ `  varying vec4  vGm0;
  varying vec4  vGm1;
  varying vec4  vGm2;
  varying float vGmMask;
  float kaloGmOpacity;
  float gmBit(float m, float b) { return mod(floor(m * exp2(-b)), 2.0); }
  float gmMix(float scene, float gm, float m, float b) { return mix(scene, gm, gmBit(m, b)); }
`;

/** The geometry fragment's extra scene-factor uniforms
 *  (its uOpacity is the product of the two). */
export const GM_FRAG_GEOM_UNIFORMS = /* glsl */ `  uniform float uGmSceneOpacity;
  uniform float uGmSceneGeomOpacity;
`;

/** Draw assign: the shared opacity channel (bit 5). */
export const GM_ASSIGN_OPACITY = /* glsl */ `    kaloGmOpacity = gmMix(uOpacity, vGm1.y, vGmMask, 5.0);
`;

/** The PBR channels (bits 0-4), set into the rewritten
 *  chunk's globals. */
export const GM_ASSIGN_PBR = /* glsl */ `    kaloGmMetallic = gmMix(uPbrMetallic, vGm0.x, vGmMask, 0.0);
    kaloGmRoughness = gmMix(uPbrRoughness, vGm0.y, vGmMask, 1.0);
    kaloGmSpecularLevel = gmMix(uPbrSpecularLevel, vGm0.z, vGmMask, 2.0);
    kaloGmClearcoat = gmMix(uPbrClearcoat, vGm0.w, vGmMask, 3.0);
    kaloGmClearcoatRoughness = gmMix(uPbrClearcoatRoughness, vGm1.x, vGmMask, 4.0);
`;

/** Geometry assign: the legacy metalness / roughness
 *  (bits 6-7) and the two-factor opacity (bits 5, 8). */
export const GM_ASSIGN_GEOM = /* glsl */ `    kaloGmGeomMetalness = gmMix(uMetalness, vGm1.z, vGmMask, 6.0);
    kaloGmGeomRoughness = gmMix(uRoughness, vGm1.w, vGmMask, 7.0);
    kaloGmOpacity = gmMix(uGmSceneOpacity, vGm1.y, vGmMask, 5.0)
      * gmMix(uGmSceneGeomOpacity, vGm2.x, vGmMask, 8.0);
`;

const PBR_GM_CHANNELS = [
  'uPbrMetallic',
  'uPbrRoughness',
  'uPbrSpecularLevel',
  'uPbrClearcoat',
  'uPbrClearcoatRoughness',
] as const;

/**
 * Rewrite the PBR chunk for the variant: the five
 * channel uniforms keep their declarations (the scene
 * still uploads them; the assign chunk reads them) and
 * gain a mutable global beside each; every other read
 * of those uniforms becomes the global.
 */
export function gmRewritePbrChunk(chunk: string): string {
  let out = chunk;
  PBR_GM_CHANNELS.forEach((name, idx) => {
    const decl = `uniform float ${name};`;
    const global = name.replace('uPbr', 'kaloGm');
    const marker = `%%GMDECL${idx}%%`;
    out = out.split(decl).join(marker);
    out = out.replace(new RegExp(`${name}(?![A-Za-z0-9_])`, 'g'), global);
    out = out.split(marker).join(`${decl}\nfloat ${global};`);
  });
  return out;
}

/**
 * Rewrite an assembled fragment for the variant:
 * protect the given uniform declarations, rewrite the
 * remaining reads to the paired globals, restore the
 * declarations with the globals declared beside them.
 * Pairs: [uniformName, globalName].
 */
export function gmRewriteFragment(
  frag: string,
  pairs: ReadonlyArray<readonly [string, string]>,
): string {
  let out = frag;
  pairs.forEach(([name, global], idx) => {
    const decl = `uniform float ${name};`;
    const marker = `%%GMDECL${idx}%%`;
    out = out.split(decl).join(marker);
    out = out.replace(new RegExp(`${name}(?![A-Za-z0-9_])`, 'g'), global);
    out = out.split(marker).join(`${decl}\n  float ${global};`);
  });
  return out;
}
