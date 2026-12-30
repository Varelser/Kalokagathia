/**
 * Shows surface paint on the stock display material (U7-7 B): the
 * colour comes from a texture sampled at the atlas coordinate, not
 * from vertex colours, so its resolution does not depend on how
 * many vertices the mesh has. Only painted copies get this
 * injection; every other mesh keeps the stock program.
 */

export interface SurfacePaintUniforms {
  uSurfacePaintColor: { value: unknown };
  uSurfacePaintWetness: { value: unknown };
}

interface PatchedShader {
  uniforms: Record<string, { value: unknown }>;
  vertexShader: string;
  fragmentShader: string;
}

// centroid: with multisampling a pixel on a triangle's border is
// otherwise shaded at its centre, outside the triangle, and the
// extrapolated coordinate leaves the chart and its margin.
const VERTEX_HEAD = /* glsl */ `
attribute vec2 surfacePaintUv;
centroid varying vec2 vSurfacePaintUv;
`;

// Colour is stored unpremultiplied; the four taps are weighted by
// their coverage, so an unpainted (black, coverage 0) neighbour
// does not darken the edge of a stroke.
const FRAGMENT_HEAD = /* glsl */ `
uniform sampler2D uSurfacePaintColor;
uniform sampler2D uSurfacePaintWetness;
centroid varying vec2 vSurfacePaintUv;
vec3 surfacePaintDecode(vec3 c) {
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}
vec4 surfacePaintSample(vec2 uv, out float wetness) {
  ivec2 size = textureSize(uSurfacePaintColor, 0);
  vec2 p = uv * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(p));
  vec2 f = p - vec2(base);
  vec4 sum = vec4(0.0);
  wetness = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 o = ivec2(i & 1, i >> 1);
    ivec2 at = clamp(base + o, ivec2(0), size - 1);
    float w = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
    vec4 t = texelFetch(uSurfacePaintColor, at, 0);
    sum += vec4(surfacePaintDecode(t.rgb) * t.a, t.a) * w;
    wetness += texelFetch(uSurfacePaintWetness, at, 0).r * w;
  }
  return sum.a > 0.0 ? vec4(sum.rgb / sum.a, sum.a) : vec4(0.0);
}
`;

const FRAGMENT_COLOR = /* glsl */ `
  float surfacePaintWet;
  vec4 surfacePaint = surfacePaintSample(vSurfacePaintUv, surfacePaintWet);
  diffuseColor.rgb = mix(diffuseColor.rgb, surfacePaint.rgb, surfacePaint.a);
`;

// The wet-surface factor of the terrain paint (1 dry, 0.22 wet).
const FRAGMENT_ROUGHNESS = /* glsl */ `
  roughnessFactor *= clamp(1.0 - 0.78 * surfacePaintWet, 0.22, 1.0);
`;

export function injectSurfacePaint(shader: PatchedShader, uniforms: SurfacePaintUniforms): void {
  shader.uniforms.uSurfacePaintColor = uniforms.uSurfacePaintColor;
  shader.uniforms.uSurfacePaintWetness = uniforms.uSurfacePaintWetness;
  shader.vertexShader = VERTEX_HEAD + shader.vertexShader.replace(
    '#include <begin_vertex>',
    '#include <begin_vertex>\n  vSurfacePaintUv = surfacePaintUv;',
  );
  shader.fragmentShader = FRAGMENT_HEAD + shader.fragmentShader
    .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_COLOR}`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${FRAGMENT_ROUGHNESS}`);
}
