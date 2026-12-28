/**
 * Node colour compiler (node bundle, node→GLSL stage 1):
 * the pure transform from the authoring graph
 * (lib/gpgpuNodeColorGraph.ts) to the GLSL the points
 * fragment splices into its colour decision. The generated
 * function is `vec3 kaloNodeColor()`, built from fully
 * parenthesised inline expressions (the expression
 * engine's own GLSL discipline), so the output string is
 * stable and pinnable by tests. While the output node's
 * material inputs (metallic / roughness, stage 2) are
 * wired, the chunk also defines `float
 * kaloNodeMetallic()` / `float kaloNodeRoughness()` and
 * the result flags say which ones stand; unwired, the
 * generated string is exactly the stage-1 form.
 *
 * Failure discipline (the placement sheet's fixed rule):
 * any problem — a cycle, a missing or duplicated output,
 * a type mismatch, an expression the engine cannot emit
 * faithfully — is returned as a named error. The caller
 * shows the errors in the editor and does NOT inject;
 * the draw keeps the conventional colour decision. There
 * is no silent fallback and no partial injection.
 */
import type { ParticleConfig } from '../types';
import { compileExpression } from './expression';
import { astToGlsl } from './expressionGlsl';
import {
  nodeColorNodePorts,
  parseNodeColorGraph,
  type NodeColorGraph,
  type NodeColorNode,
  type NodeColorValueType,
} from './gpgpuNodeColorGraph';

export type NodeColorCompileResult =
  | { ok: true; glsl: string; usesLut: boolean; hasMetallic: boolean; hasRoughness: boolean }
  | { ok: false; errors: string[] };

function fmtNum(value: number): string {
  if (!Number.isFinite(value)) return '0.0';
  const s = String(value);
  return s.includes('.') || s.includes('e') || s.includes('E') ? s : `${s}.0`;
}

const INPUT_GLSL: Record<string, string> = {
  age: 'vNormAge',
  speed: 'vSpeed',
  seed: 'vSeed',
  ageSeconds: 'vAge',
  attrColor: 'vAttrColor',
};

const BINARY_GLSL: Record<string, (a: string, b: string) => string> = {
  add: (a, b) => `(${a} + ${b})`,
  sub: (a, b) => `(${a} - ${b})`,
  mul: (a, b) => `(${a} * ${b})`,
  div: (a, b) => `(${a} / ${b})`,
  min: (a, b) => `min(${a}, ${b})`,
  max: (a, b) => `max(${a}, ${b})`,
  pow: (a, b) => `pow(${a}, ${b})`,
  mod: (a, b) => `mod(${a}, ${b})`,
  atan2: (a, b) => `atan(${a}, ${b})`,
};

const UNARY_GLSL: Record<string, (a: string) => string> = {
  neg: (a) => `(-${a})`,
  abs: (a) => `abs(${a})`,
  sqrt: (a) => `sqrt(${a})`,
  sin: (a) => `sin(${a})`,
  cos: (a) => `cos(${a})`,
  tan: (a) => `tan(${a})`,
  floor: (a) => `floor(${a})`,
  ceil: (a) => `ceil(${a})`,
  fract: (a) => `fract(${a})`,
  exp: (a) => `exp(${a})`,
  log: (a) => `log(${a})`,
  sign: (a) => `sign(${a})`,
};

export function compileNodeColorGraph(graph: NodeColorGraph): NodeColorCompileResult {
  const errors: string[] = [];
  const outputs = graph.nodes.filter((n) => n.kind === 'output');
  if (outputs.length === 0) return { ok: false, errors: ['出力ノードがありません'] };
  if (outputs.length > 1) return { ok: false, errors: ['出力ノードが複数あります'] };
  const outputNode = outputs[0];

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  let usesLut = false;

  const memo = new Map<string, string>();
  const visiting = new Set<string>();

  const portType = (node: NodeColorNode, direction: 'input' | 'output', port: string): NodeColorValueType | null => {
    const ports = nodeColorNodePorts(node)[direction === 'input' ? 'inputs' : 'outputs'];
    return ports.find((p) => p.name === port)?.type ?? null;
  };

  const resolveOutput = (node: NodeColorNode, port: string): string => {
    const key = `${node.id}.${port}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    if (visiting.has(key)) {
      errors.push(`循環が検出されました（${node.id}）`);
      return '0.0';
    }
    visiting.add(key);
    let expr = '0.0';
    switch (node.kind) {
      case 'const-scalar':
        expr = fmtNum(typeof node.params.value === 'number' ? node.params.value : 0);
        break;
      case 'const-color':
        expr = `vec3(${fmtNum(typeof node.params.r === 'number' ? node.params.r : 1)}, ${fmtNum(typeof node.params.g === 'number' ? node.params.g : 1)}, ${fmtNum(typeof node.params.b === 'number' ? node.params.b : 1)})`;
        break;
      case 'input': {
        const source = typeof node.params.source === 'string' ? node.params.source : 'age';
        expr = INPUT_GLSL[source] ?? 'vNormAge';
        break;
      }
      case 'ramp': {
        usesLut = true;
        const t = resolveInput(node, 't', 'Scalar');
        expr = `texture2D(uNodeColorLut, vec2(clamp(${t}, 0.0, 1.0), 0.5)).rgb`;
        break;
      }
      case 'math': {
        const op = typeof node.params.op === 'string' ? node.params.op : 'add';
        const a = resolveInput(node, 'a', 'Scalar');
        if (UNARY_GLSL[op]) {
          expr = UNARY_GLSL[op](a);
        } else if (BINARY_GLSL[op]) {
          const b = resolveInput(node, 'b', 'Scalar');
          expr = BINARY_GLSL[op](a, b);
        } else {
          errors.push(`未知の演算です（${node.id}: ${op}）`);
        }
        break;
      }
      case 'expression': {
        const text = typeof node.params.expr === 'string' ? node.params.expr : '';
        const compiled = compileExpression(text, ['a', 'b', 'c']);
        if (!compiled.ok) {
          errors.push(`式がコンパイルできません（${node.id}: ${compiled.error ?? '不明なエラー'}）`);
          break;
        }
        const vars: Record<string, string> = {
          a: resolveInput(node, 'a', 'Scalar'),
          b: resolveInput(node, 'b', 'Scalar'),
          c: resolveInput(node, 'c', 'Scalar'),
        };
        const glsl = astToGlsl(compiled.ast, (name) => vars[name] ?? null);
        if (glsl === null) {
          errors.push(`式をGLSLへ変換できません（${node.id}）`);
          break;
        }
        expr = glsl;
        break;
      }
      default:
        errors.push(`出力を持たないノードが参照されました（${node.id}）`);
        break;
    }
    visiting.delete(key);
    memo.set(key, expr);
    return expr;
  };

  const resolveInput = (node: NodeColorNode, port: string, want: NodeColorValueType): string => {
    const edge = graph.edges.find((e) => e.to === node.id && e.toPort === port);
    if (!edge) return want === 'Color' ? 'vec3(0.0)' : '0.0';
    const fromNode = byId.get(edge.from);
    if (!fromNode) {
      errors.push(`配線の参照先がありません（${node.id}.${port}）`);
      return want === 'Color' ? 'vec3(0.0)' : '0.0';
    }
    const fromType = portType(fromNode, 'output', edge.fromPort);
    if (fromType !== want) {
      errors.push(`型が一致しません（${edge.from}.${edge.fromPort} → ${node.id}.${port}）`);
      return want === 'Color' ? 'vec3(0.0)' : '0.0';
    }
    return resolveOutput(fromNode, edge.fromPort);
  };

  const outEdge = graph.edges.find((e) => e.to === outputNode.id && e.toPort === 'color');
  if (!outEdge) return { ok: false, errors: ['出力ノードに何も繋がっていません'] };
  const sourceNode = byId.get(outEdge.from);
  if (!sourceNode) return { ok: false, errors: ['出力の参照先がありません'] };
  const sourceType = portType(sourceNode, 'output', outEdge.fromPort);
  const sourceExpr = resolveOutput(sourceNode, outEdge.fromPort);
  if (errors.length > 0) return { ok: false, errors };
  const finalExpr = sourceType === 'Color' ? sourceExpr : `vec3(${sourceExpr})`;
  // Material outputs (stage 2): each is compiled only
  // while its input is wired, under the same failure
  // discipline as the colour (a bad wire fails the whole
  // compile; nothing is injected).
  const metallicExpr = graph.edges.some((e) => e.to === outputNode.id && e.toPort === 'metallic')
    ? resolveInput(outputNode, 'metallic', 'Scalar')
    : null;
  const roughnessExpr = graph.edges.some((e) => e.to === outputNode.id && e.toPort === 'roughness')
    ? resolveInput(outputNode, 'roughness', 'Scalar')
    : null;
  if (errors.length > 0) return { ok: false, errors };
  let glsl = `${usesLut ? 'uniform sampler2D uNodeColorLut;\n' : ''}vec3 kaloNodeColor() {\n  return ${finalExpr};\n}`;
  if (metallicExpr !== null) glsl += `\nfloat kaloNodeMetallic() {\n  return ${metallicExpr};\n}`;
  if (roughnessExpr !== null) glsl += `\nfloat kaloNodeRoughness() {\n  return ${roughnessExpr};\n}`;
  return { ok: true, glsl, usesLut, hasMetallic: metallicExpr !== null, hasRoughness: roughnessExpr !== null };
}

/**
 * The injection the draw uses, or null when the feature
 * must not stand: the enable is off (the caller passes the
 * colour-master-resolved config), the graph is empty, or
 * the compile failed (the errors live in the editor; the
 * draw keeps the conventional colour decision).
 */
export function nodeColorInjection(
  config: Pick<ParticleConfig, 'gpgpuNodeColorEnabled' | 'gpgpuNodeColorGraph'>,
): { glsl: string; usesLut: boolean; hasMetallic: boolean; hasRoughness: boolean } | null {
  if (!config.gpgpuNodeColorEnabled) return null;
  const graph = parseNodeColorGraph(config.gpgpuNodeColorGraph);
  if (graph.nodes.length === 0) return null;
  const compiled = compileNodeColorGraph(graph);
  if (!compiled.ok) return null;
  return { glsl: compiled.glsl, usesLut: compiled.usesLut, hasMetallic: compiled.hasMetallic, hasRoughness: compiled.hasRoughness };
}
