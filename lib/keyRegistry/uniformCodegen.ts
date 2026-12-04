// Uniform block code generator — TypeScript port of the Phase
// 1C codegen (registry-phase45 impl1c/codegen.mjs), implementing
// the spec §1.1 conventions for WebGPU uniform blocks:
//   sort by (align DESC, size DESC, key ASC), greedily fill the
//   4B gap after a vec3 with one scalar, round the total size up
//   to a multiple of 16, f32/u32/i32 scalars only.
// The 'declaration' order (plan A, decided 2026-11-29) keeps the
// original declaration order for existing blocks. Adoption rule:
// generated layouts are for NEW blocks; existing shader blocks
// are not retrofitted. The generator is a tool — no product
// shader is generated through it yet. Its layout rules were
// verified against real-GPU readback in Phase 1C (the Fluid and
// DEM pilot blocks matched bit-for-bit).

export interface WgslTypeInfo {
  align: number;
  size: number;
}

export const TYPE_INFO: Record<string, WgslTypeInfo> = {
  f32: { align: 4, size: 4 }, u32: { align: 4, size: 4 }, i32: { align: 4, size: 4 },
  vec2f: { align: 8, size: 8 }, vec3f: { align: 16, size: 12 }, vec4f: { align: 16, size: 16 },
  mat4x4f: { align: 16, size: 64 },
};

const alignUp = (v: number, a: number) => Math.ceil(v / a) * a;

export interface UniformField {
  name: string;
  wgslType?: string;
  arrayOf?: string;
  count?: number;
}

export interface UniformMember {
  name: string;
  wgslType: string;
  align: number;
  size: number;
  offset: number;
  packedArray?: { elem: string; count: number };
}

export interface UniformLayout {
  blockName: string;
  members: UniformMember[];
  totalSize: number;
  order: 'sorted' | 'declaration';
}

export function layoutBlock(blockName: string, fields: UniformField[], opts: { order?: 'sorted' | 'declaration' } = {}): UniformLayout {
  const order = opts.order ?? 'sorted';
  if (order !== 'sorted' && order !== 'declaration') throw new Error(`unknown order ${order}`);
  const norm = fields.map((f) => {
    if (f.arrayOf) {
      const count = f.count ?? 0;
      const n = Math.ceil(count / 4);
      return { name: f.name, wgslType: `array<vec4<f32>, ${n}>`, align: 16, size: 16 * n, packedArray: { elem: f.arrayOf, count } };
    }
    const info = TYPE_INFO[f.wgslType ?? ''];
    if (!info) throw new Error(`unknown wgslType ${f.wgslType}`);
    return { name: f.name, wgslType: f.wgslType as string, ...info };
  });
  const sorted = order === 'declaration'
    ? [...norm]
    : [...norm].sort((a, b) => b.align - a.align || b.size - a.size || a.name.localeCompare(b.name));
  const placed: UniformMember[] = [];
  let offset = 0;
  const pool = [...sorted];
  while (pool.length) {
    const f = pool.shift() as typeof norm[number];
    offset = alignUp(offset, f.align);
    placed.push({ ...f, offset });
    offset += f.size;
    // Greedily fill the 4B gap right after a vec3 with one align-4 scalar.
    // Sorted order only: in declaration order the fill would pull a later
    // scalar forward and destroy the order plan A promises to keep.
    if (order === 'sorted' && f.wgslType === 'vec3f') {
      const idx = pool.findIndex((p) => p.align === 4 && p.size === 4);
      if (idx >= 0) {
        const s = pool.splice(idx, 1)[0];
        placed.push({ ...s, offset });
        offset += 4;
      }
    }
  }
  const totalSize = alignUp(offset, 16);
  return { blockName, members: placed, totalSize, order };
}

export function emitWgsl(layout: UniformLayout): string {
  const lines = layout.members.map((m) => `  ${m.name} : ${m.wgslType},`);
  return `struct ${layout.blockName} {\n${lines.join('\n')}\n};`;
}

export function emitPackerTs(layout: UniformLayout): string {
  const body = layout.members.map((m) => {
    const idx = m.offset / 4;
    if (m.packedArray) {
      return `  // ${m.name}: packed array<f32,${m.packedArray.count}> at word ${idx} (vec4 stride)\n  for (let i = 0; i < ${m.packedArray.count}; i++) dv.setFloat32((${idx} + i) * 4, values.${m.name}[i] ?? 0, true);`;
    }
    if (m.wgslType === 'u32' || m.wgslType === 'i32') return `  dv.set${m.wgslType === 'u32' ? 'Uint32' : 'Int32'}(${m.offset}, values.${m.name}, true);`;
    if (m.wgslType === 'f32') return `  dv.setFloat32(${m.offset}, values.${m.name}, true);`;
    if (m.wgslType.startsWith('vec')) {
      const n = Number(m.wgslType[3]);
      return Array.from({ length: n }, (_, i) => `  dv.setFloat32(${m.offset + i * 4}, values.${m.name}[${i}], true);`).join('\n');
    }
    if (m.wgslType === 'mat4x4f') {
      // WGSL mat4x4f is 4 columns of vec4f; a 16-element array in
      // column-major order writes sequentially at the member offset.
      return Array.from({ length: 16 }, (_, i) => `  dv.setFloat32(${m.offset + i * 4}, values.${m.name}[${i}], true);`).join('\n');
    }
    return `  // TODO ${m.name} ${m.wgslType}`;
  }).join('\n');
  return `export function pack${layout.blockName}(values, dv = new DataView(new ArrayBuffer(${layout.totalSize}))) {\n${body}\n  return dv;\n}`;
}

/** Independent check: naive declaration-order layout in WGSL uniform address space (no sorting). */
export function layoutDeclarationOrder(fields: UniformField[]): { members: UniformMember[]; totalSize: number } {
  let offset = 0;
  const out: UniformMember[] = [];
  for (const f of fields) {
    const info = f.arrayOf
      ? { align: 16, size: 16 * Math.ceil((f.count ?? 0) / 4) }
      : TYPE_INFO[f.wgslType ?? ''];
    if (!info) throw new Error(`unknown wgslType ${f.wgslType}`);
    offset = alignUp(offset, info.align);
    out.push({ name: f.name, wgslType: f.wgslType ?? '', offset, ...info });
    offset += info.size;
  }
  return { members: out, totalSize: alignUp(offset, 16) };
}
