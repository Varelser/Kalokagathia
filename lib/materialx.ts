// ki15-materialx — MaterialX subset read/write (isolated prototype)
// TypeScript twin of materialx.mjs (the tested runtime) — keep both in sync.

export type Color3 = [number, number, number];
export interface InternalMaterial {
  name?: string;
  metalness: number;
  roughness: number;
  envMapIntensity: number;
  baseColor?: Color3;
}
export interface UnsupportedEntry {
  node?: string;
  kind: string;
  name?: string;
  type?: string;
  value?: string;
  reason: string;
}
export interface MtlxReadResult { materials: InternalMaterial[]; unsupported: UnsupportedEntry[]; }
interface XmlEl { tag: string; attrs: Record<string, string>; children: XmlEl[]; }
//
// Subset definition (see README.md):
//   WRITE: one <standard_surface> + one <surfacematerial> per material.
//     Supported standard_surface inputs written:
//       base_color          color3  <- baseColor (only when present)
//       metalness           float   <- metalness
//       specular_roughness  float   <- roughness
//     envMapIntensity has NO standard_surface (or OpenPBR) equivalent:
//     it is a renderer/scene-level intensity in the product (three.js).
//     It is preserved losslessly via an extension property on the
//     standard_surface node:
//       <property name="x-kalokagathia-env-map-intensity" type="float" .../>
//     External tools will ignore that property; our reader restores it.
//     The original material name (when sanitisation changed it, or
//     always when a name is given) is preserved via:
//       <property name="x-kalokagathia-material-name" type="string" .../>
//   READ: <standard_surface> nodes as above, plus <open_pbr_surface>
//     nodes with inputs base_color / base_metalness / specular_roughness
//     mapped back onto the same internal shape.
//     EVERYTHING else is reported in `unsupported` — never silently
//     dropped: unknown inputs, nodegraph/interface connections instead
//     of literal values, unknown node types, unknown top-level elements.

export const MTLX_VERSION = '1.38';
export const ENV_INTENSITY_PROPERTY = 'x-kalokagathia-env-map-intensity';
export const MATERIAL_NAME_PROPERTY = 'x-kalokagathia-material-name';

// Verbatim copy of the product's MATERIAL_STYLE_PBR_TABLE
// (lib/materialGrammar.ts, the single source of truth in the product).
// Copied, not imported: this prototype must not depend on product code.
export const MATERIAL_STYLE_PBR_TABLE = Object.freeze({
  classic:  { metalness: 0.12, roughness: 0.46, envMapIntensity: 1 },
  glass:    { metalness: 0.24, roughness: 0.08, envMapIntensity: 1 },
  hologram: { metalness: 0.12, roughness: 0.46, envMapIntensity: 1 },
  chrome:   { metalness: 0.92, roughness: 0.16, envMapIntensity: 1 },
  halftone: { metalness: 0.12, roughness: 0.46, envMapIntensity: 1 },
});
export const MATERIAL_STYLES = Object.freeze(Object.keys(MATERIAL_STYLE_PBR_TABLE));

export function materialFromStyle(style: string, baseColor?: Color3): InternalMaterial {
  const table = (MATERIAL_STYLE_PBR_TABLE as Record<string, { metalness: number; roughness: number; envMapIntensity: number }>)[style];
  if (!table) throw new RangeError(`unknown material style: ${String(style)}`);
  const m: InternalMaterial = { name: style, ...table };
  if (baseColor !== undefined) m.baseColor = [...baseColor];
  return m;
}

// ---------- validation ----------

function checkUnit(name: string, v: unknown): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new TypeError(`${name} must be a finite number, got ${String(v)}`);
  }
  if (v < 0 || v > 1) throw new RangeError(`${name} must be in [0,1], got ${v}`);
}

export function validateMaterial(m: InternalMaterial): InternalMaterial {
  if (!m || typeof m !== 'object') throw new TypeError('material must be an object');
  checkUnit('metalness', m.metalness);
  checkUnit('roughness', m.roughness);
  if (typeof m.envMapIntensity !== 'number' || !Number.isFinite(m.envMapIntensity)) {
    throw new TypeError(`envMapIntensity must be a finite number, got ${String(m.envMapIntensity)}`);
  }
  if (m.envMapIntensity < 0) throw new RangeError(`envMapIntensity must be >= 0, got ${m.envMapIntensity}`);
  if (m.baseColor !== undefined) {
    if (!Array.isArray(m.baseColor) || m.baseColor.length !== 3) {
      throw new TypeError('baseColor must be [r,g,b]');
    }
    m.baseColor.forEach((c: number, i: number) => checkUnit(`baseColor[${i}]`, c));
  }
  if (m.name !== undefined && typeof m.name !== 'string') throw new TypeError('name must be a string');
  return m;
}

// ---------- XML helpers ----------

function escapeXml(s: unknown): string {
  return String(s)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}
function unescapeXml(s: string): string {
  return String(s)
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m: string, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m: string, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replaceAll('&amp;', '&');
}
function fmtNum(v: number): string {
  // String() round-trips every finite double exactly in JS.
  return String(v);
}
export function sanitizeMtlxName(name: unknown, fallback = 'material'): string {
  let s = String(name ?? '').replace(/[^A-Za-z0-9_]/g, '_');
  if (!s) s = fallback;
  if (/^[0-9]/.test(s)) s = `_${s}`;
  return s;
}

// Minimal XML parser for the .mtlx subset (elements + attributes only).
// Throws on malformed input instead of returning an empty document.
export function parseXml(xml: string): XmlEl {
  if (typeof xml !== 'string') throw new TypeError('xml must be a string');
  const root: XmlEl = { tag: '#root', attrs: {} as Record<string, string>, children: [] as XmlEl[] };
  const stack = [root];
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) throw new SyntaxError('unterminated XML comment');
      i = end + 3; continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) throw new SyntaxError('unterminated XML declaration');
      i = end + 2; continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) throw new SyntaxError('unterminated XML declaration');
      i = end + 1; continue;
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) throw new SyntaxError('unterminated XML tag');
    let inside = xml.slice(lt + 1, gt).trim();
    if (inside.startsWith('/')) {
      const tag = inside.slice(1).trim();
      const open = stack.pop();
      if (!open || open.tag !== tag) throw new SyntaxError(`mismatched closing tag </${tag}>`);
      i = gt + 1; continue;
    }
    const selfClose = inside.endsWith('/');
    if (selfClose) inside = inside.slice(0, -1).trim();
    const sp = inside.search(/\s/);
    const tag = sp === -1 ? inside : inside.slice(0, sp);
    if (!tag) throw new SyntaxError('empty XML tag');
    const attrText = sp === -1 ? '' : inside.slice(sp + 1);
    const attrs: Record<string, string> = {};
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"|([A-Za-z_][\w:.-]*)\s*=\s*'([^']*)'/g;
    const consumed = attrText.replace(attrRe, (_m: string, k1: string, v1: string, k2: string, v2: string) => {
      attrs[k1 ?? k2] = unescapeXml(v1 ?? v2); return '';
    });
    if (consumed.trim() !== '') throw new SyntaxError(`malformed attributes on <${tag}>: ${consumed.trim()}`);
    const el: XmlEl = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
    i = gt + 1;
  }
  if (stack.length !== 1) throw new SyntaxError(`unclosed XML element <${stack[stack.length - 1].tag}>`);
  return root;
}

// ---------- writer ----------

export function materialToMtlx(materials: InternalMaterial | InternalMaterial[]): string {
  const list = Array.isArray(materials) ? materials : [materials];
  if (list.length === 0) throw new RangeError('at least one material is required');
  const used = new Set();
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<materialx version="${MTLX_VERSION}">`];
  list.forEach((raw: InternalMaterial, idx: number) => {
    const m = validateMaterial(raw);
    let base = sanitizeMtlxName(m.name ?? `material_${idx + 1}`);
    let nodeName = `${base}_ss`;
    let suffix = 2;
    while (used.has(nodeName) || used.has(base)) { base = `${sanitizeMtlxName(m.name ?? 'material')}_${suffix++}`; nodeName = `${base}_ss`; }
    used.add(nodeName); used.add(base);
    lines.push(`  <standard_surface name="${escapeXml(nodeName)}" type="surfaceshader">`);
    if (m.baseColor !== undefined) {
      lines.push(`    <input name="base_color" type="color3" value="${m.baseColor.map(fmtNum).join(' ')}" />`);
    }
    lines.push(`    <input name="metalness" type="float" value="${fmtNum(m.metalness)}" />`);
    lines.push(`    <input name="specular_roughness" type="float" value="${fmtNum(m.roughness)}" />`);
    lines.push(`    <property name="${ENV_INTENSITY_PROPERTY}" type="float" value="${fmtNum(m.envMapIntensity)}" />`);
    if (m.name !== undefined) {
      lines.push(`    <property name="${MATERIAL_NAME_PROPERTY}" type="string" value="${escapeXml(m.name)}" />`);
    }
    lines.push('  </standard_surface>');
    lines.push(`  <surfacematerial name="${escapeXml(base)}" type="material">`);
    lines.push(`    <input name="surface" type="surfaceshader" nodename="${escapeXml(nodeName)}" />`);
    lines.push('  </surfacematerial>');
  });
  lines.push('</materialx>');
  return lines.join('\n') + '\n';
}

// ---------- reader ----------

const STD_SUPPORTED = new Set(['base_color', 'metalness', 'specular_roughness']);
const OPENPBR_SUPPORTED = new Set(['base_color', 'base_metalness', 'specular_roughness']);
const KNOWN_PROPERTIES = new Set([ENV_INTENSITY_PROPERTY, MATERIAL_NAME_PROPERTY]);

function parseFloatStrict(v: string | undefined, ctx: string): number {
  const x = Number(v);
  if (v === undefined || v === '' || !Number.isFinite(x)) throw new SyntaxError(`invalid float for ${ctx}: ${String(v)}`);
  return x;
}
function parseColor3(v: string | undefined, ctx: string): Color3 {
  const parts = String(v ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (parts.length !== 3 || parts.some((p) => !Number.isFinite(p))) {
    throw new SyntaxError(`invalid color3 for ${ctx}: ${String(v)}`);
  }
  return parts as Color3;
}

function readShaderNode(node: XmlEl, kind: string, unsupported: UnsupportedEntry[]): InternalMaterial | null {
  const supported = kind === 'standard_surface' ? STD_SUPPORTED : OPENPBR_SUPPORTED;
  const material: { metalness?: number; roughness?: number; envMapIntensity: number; baseColor?: Color3 } = { envMapIntensity: 1 };
  let originalName: string | undefined;
  for (const child of node.children) {
    if (child.tag === 'property') {
      if (!KNOWN_PROPERTIES.has(child.attrs.name)) {
        unsupported.push({ node: node.attrs.name, kind: 'property', name: child.attrs.name, reason: 'unknown property (not part of the subset)' });
      } else if (child.attrs.name === ENV_INTENSITY_PROPERTY) {
        material.envMapIntensity = parseFloatStrict(child.attrs.value, `${node.attrs.name}.${ENV_INTENSITY_PROPERTY}`);
      } else if (child.attrs.name === MATERIAL_NAME_PROPERTY) {
        originalName = child.attrs.value;
      }
      continue;
    }
    if (child.tag !== 'input') {
      unsupported.push({ node: node.attrs.name, kind: 'element', name: child.tag, reason: `unexpected <${child.tag}> inside ${kind}` });
      continue;
    }
    const inputName = child.attrs.name;
    const where = `${node.attrs.name}.${inputName ?? '?'}`;
    if (child.attrs.nodename !== undefined || child.attrs.interfacename !== undefined ||
        child.attrs.nodegraph !== undefined || child.attrs.output !== undefined) {
      unsupported.push({ node: node.attrs.name, kind: 'input-connection', name: inputName,
        reason: 'input is connected (nodename/interfacename/nodegraph) instead of a literal value; connections are outside the subset' });
      continue;
    }
    if (!supported.has(inputName)) {
      unsupported.push({ node: node.attrs.name, kind: 'input', name: inputName, type: child.attrs.type, value: child.attrs.value,
        reason: `input "${inputName}" on ${kind} is outside the supported subset` });
      continue;
    }
    if (inputName === 'base_color') material.baseColor = parseColor3(child.attrs.value, where);
    else if (inputName === 'metalness' || inputName === 'base_metalness') material.metalness = parseFloatStrict(child.attrs.value, where);
    else if (inputName === 'specular_roughness') material.roughness = parseFloatStrict(child.attrs.value, where);
  }
  if (material.metalness === undefined || material.roughness === undefined) {
    unsupported.push({ node: node.attrs.name, kind: 'incomplete', name: node.attrs.name,
      reason: `node is missing ${material.metalness === undefined ? 'metalness/base_metalness' : 'specular_roughness'}; material skipped` });
    return null;
  }
  const out: InternalMaterial = { name: originalName ?? node.attrs.name, metalness: material.metalness as number, roughness: material.roughness as number, envMapIntensity: material.envMapIntensity };
  if (material.baseColor !== undefined) out.baseColor = material.baseColor;
  return validateMaterial(out);
}

export function mtlxToMaterials(xml: string): MtlxReadResult {
  const root = parseXml(xml);
  const doc = root.children.find((c) => c.tag === 'materialx');
  if (!doc) throw new SyntaxError('no <materialx> root element');
  const unsupported: UnsupportedEntry[] = [];
  const materials: InternalMaterial[] = [];
  const shaderNames = new Map<string, number>(); // nodename -> material index
  const pendingSurfaces: XmlEl[] = [];
  for (const child of doc.children) {
    if (child.tag === 'standard_surface' || child.tag === 'open_pbr_surface') {
      const m = readShaderNode(child, child.tag, unsupported);
      if (m) { shaderNames.set(child.attrs.name, materials.length); materials.push(m); }
    } else if (child.tag === 'surfacematerial') {
      pendingSurfaces.push(child);
    } else {
      unsupported.push({ node: child.attrs.name, kind: 'element', name: child.tag,
        reason: `top-level <${child.tag}> is outside the supported subset` });
    }
  }
  // Resolve surfacematerial names: a surfacematerial pointing at a
  // shader node gives that material its public name, unless the shader
  // carried an explicit original-name property.
  for (const sm of pendingSurfaces) {
    const surfaceInput = sm.children.find((c) => c.tag === 'input' && c.attrs.name === 'surface');
    for (const c of sm.children) {
      if (c.tag === 'input' && c.attrs.name !== 'surface') {
        unsupported.push({ node: sm.attrs.name, kind: 'input', name: c.attrs.name,
          reason: `surfacematerial input "${c.attrs.name}" (e.g. displacement) is outside the supported subset` });
      } else if (c.tag !== 'input') {
        unsupported.push({ node: sm.attrs.name, kind: 'element', name: c.tag, reason: `unexpected <${c.tag}> inside surfacematerial` });
      }
    }
    if (!surfaceInput || surfaceInput.attrs.nodename === undefined) {
      unsupported.push({ node: sm.attrs.name, kind: 'input', name: 'surface', reason: 'surfacematerial without a nodename surface input' });
      continue;
    }
    const idx = shaderNames.get(surfaceInput.attrs.nodename);
    if (idx === undefined) {
      unsupported.push({ node: sm.attrs.name, kind: 'input', name: 'surface', reason: `surface nodename "${surfaceInput.attrs.nodename}" does not resolve to a supported shader node` });
      continue;
    }
    const hasExplicitName: boolean | undefined = undefined;
    // The shader reader set name = original-name property ?? node name.
    // If it fell back to the node name ("<base>_ss"), prefer the
    // surfacematerial name as the public material name.
    if (String(materials[idx].name) === String(surfaceInput.attrs.nodename)) {
      materials[idx] = { ...materials[idx], name: sm.attrs.name };
    }
    void hasExplicitName;
  }
  return { materials, unsupported };
}
