// Custom GLSL at the spawn stage (U7-2 stage 3, UE5 #29).
//
// The eighth GLSL injection point, and the first on the
// spawn stage: a snippet spliced at particle birth, in the
// position pass's shared respawn block (age wrap / spawn-gate
// activation / kill), where the birth position and the
// initial velocity are decided. Before this unit the
// foundation's stage vocabulary had no spawn stage at all
// (seven points: update and drawing only), so a module
// could not hold an entry for the spawn stage.
//
// The point follows the custom force's shape exactly (Phase
// BX): the shared validation core, the shared compile check
// and a per-point status store, with this module keeping its
// own forbidden-token list and harness builder. The
// documented interface is the birth seam's own values:
//
//   pos (vec3, readwrite — the birth position),
//   vel (vec3, readwrite — the initial velocity),
//   uTime (float, read), uDelta (float, read)
//
// Scope of this unit (recorded honestly): the contract, the
// validation and the harness land here and the contract is
// registered on the shared foundation; the multi-stage
// module form (lib/glslModules.ts) authors against it. The
// position pass does not splice this point yet — the swap
// wiring into the respawn block is the consuming slice that
// follows, the same foundation-first order the pipeline
// graph and the solver family registry landed in. No config
// key is added by this unit.

import {
  createGlslInjectionStatusStore,
  registerGlslInjection,
  resolveGlslSnippet,
  validateGlslSnippet,
  type GlslInjectionContract,
  type GlslInjectionStatus,
  type GlslSnippetResolution,
} from './glslInjection';
import type { GlslSharedSnippetSet } from './glslSharedSnippets';

export const SPAWN_GLSL_MAX_LENGTH = 4000;

const FORBIDDEN_TOKENS: Array<{ token: string; reason: string }> = [
  { token: '#', reason: 'プリプロセッサ指令（#）は使えません' },
  { token: 'gl_FragColor', reason: 'gl_FragColor への書き込みはできません（pos / vel を書き換えてください）' },
  { token: 'void main', reason: 'main 関数は定義できません（断片だけを書いてください）' },
  { token: 'uniform', reason: 'uniform は宣言できません（pos / vel / uTime / uDelta が使えます）' },
  { token: 'attribute', reason: 'attribute は宣言できません' },
  { token: 'varying', reason: 'varying は宣言できません' },
  { token: 'precision', reason: 'precision は宣言できません' },
  { token: 'texture2D', reason: 'テクスチャのサンプリングはできません' },
  { token: 'texture(', reason: 'テクスチャのサンプリングはできません' },
];

export interface SpawnGlslValidation {
  ok: boolean;
  error?: string;
}

export function validateSpawnGlslCode(code: string): SpawnGlslValidation {
  return validateGlslSnippet(code, FORBIDDEN_TOKENS, SPAWN_GLSL_MAX_LENGTH);
}

/**
 * Resolve the stored snippet against the shared definition
 * set: `// @use` directives expand under this point's own
 * forbidden-token list and length cap (the Layer 1 WP11
 * discipline, as at the custom force). A snippet without
 * directives resolves to the identical string.
 */
export function resolveSpawnGlslSnippet(
  code: string,
  defs: GlslSharedSnippetSet,
): GlslSnippetResolution {
  return resolveGlslSnippet(code, defs, FORBIDDEN_TOKENS, SPAWN_GLSL_MAX_LENGTH);
}

export const SPAWN_GLSL_EXAMPLE = `// 出生時の散開: 初速度へ放射方向のばらつきを足す
vec3 dir = normalize(pos + vec3(0.001, 0.0, 0.0));
vel += dir * 6.0;`;

// ---------------------------------------------------------------------------
// Compile status, shared between the (future) consuming pass
// and the panel UI, as at every other point.

export type SpawnGlslStatus = GlslInjectionStatus;

const statusStore = createGlslInjectionStatusStore();

export const setSpawnGlslStatus = statusStore.set;

export const getSpawnGlslStatus = statusStore.get;

export const useSpawnGlslStatus = statusStore.useStatus;

// Builds the harness fragment shader used for the compile
// check: the snippet sits in the same block scope it will
// occupy at the birth seam, with the documented interface
// as locals/uniforms.
export function buildSpawnGlslHarness(customCode: string): string {
  return `
  precision highp float;
  uniform float uTime;
  uniform float uDelta;
  void main() {
    vec3 pos = vec3(0.0);
    vec3 vel = vec3(0.0);
    {
${customCode}
    }
    gl_FragColor = vec4(pos + vel, 1.0);
  }
`;
}

// ---------------------------------------------------------------------------
// The contract, registered on the shared foundation.
// Backends: the snippet is GLSL for the WebGL position pass;
// user GLSL cannot be compiled to WGSL, and the CPU path
// runs no position shader — both declare 'unsupported' (the
// capability registry routes such configs to WebGL instead
// of dropping the effect).

export const SPAWN_GLSL_CONTRACT: GlslInjectionContract = {
  id: 'gpgpu-spawn-glsl',
  stage: 'spawn-fragment',
  variables: [
    { name: 'pos', type: 'vec3', access: 'readwrite' },
    { name: 'vel', type: 'vec3', access: 'readwrite' },
    { name: 'uTime', type: 'float', access: 'read' },
    { name: 'uDelta', type: 'float', access: 'read' },
  ],
  backends: { webgl: 'supported', webgpu: 'unsupported', cpu: 'unsupported' },
  maxLength: SPAWN_GLSL_MAX_LENGTH,
  buildHarness: buildSpawnGlslHarness,
};

registerGlslInjection(SPAWN_GLSL_CONTRACT);
