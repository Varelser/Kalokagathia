import { useState } from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import {
  EMPTY_FIELD_GEN,
  FIELD_GEN_MAX_TRANSFORMS,
  parseFieldGenDefinition,
  serializeFieldGenDefinition,
  type FieldGenDefinition,
  type FieldGenTransform,
  type FieldGenTransformType,
} from '../lib/gpgpuFieldGen';
import { NOISE_MAP_KINDS } from '../lib/noiseFieldMap';

const TRANSFORM_LABELS: Record<FieldGenTransformType, string> = {
  gain: 'Gain（倍率）',
  bias: 'Bias（加算）',
  invert: 'Invert（反転）',
  pow: 'Pow（冪）',
  smooth: 'Smooth（平滑段）',
  remap: 'Remap（範囲）',
};

const defaultTransform = (type: FieldGenTransformType): FieldGenTransform => {
  switch (type) {
    case 'gain': return { type, a: 1.5, b: 0 };
    case 'bias': return { type, a: 0.1, b: 0 };
    case 'pow': return { type, a: 2, b: 0 };
    case 'smooth': return { type, a: 0.2, b: 0.8 };
    case 'remap': return { type, a: 0, b: 1 };
    default: return { type, a: 0, b: 0 };
  }
};

const numInput = (
  value: number,
  onChange: (v: number) => void,
  step = 0.05,
) => (
  <input
    type="number"
    value={Number.isFinite(value) ? value : 0}
    step={step}
    onChange={(e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v)) onChange(v);
    }}
    className="w-16 rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
  />
);

/** Field generation (field-generation unit): the panel row
 *  for the field generation definition — one generator over
 *  the noise field plus a transform chain, held in the
 *  gpgpuFieldGen entity key. While a definition stands, the
 *  points shaders read the field through the generated
 *  kaloFieldGen01 at the stock sampling mouths (size /
 *  displacement / gradient noise driver). Clearing the
 *  definition returns the field handling to the stock one.
 *  Chain editing beyond this row belongs to the node
 *  authoring surface's evolution (per the placement sheet);
 *  no new window is made here. */
export function FieldGenRow({ config, updateConfig }: GlobalDisplayEffectsSharedProps) {
  const [open, setOpen] = useState(false);
  const def = parseFieldGenDefinition(config.gpgpuFieldGen);
  const write = (next: FieldGenDefinition | null) =>
    updateConfig('gpgpuFieldGen', serializeFieldGenDefinition(next));
  const edit = (fn: (d: FieldGenDefinition) => FieldGenDefinition) =>
    write(fn(def ?? EMPTY_FIELD_GEN));

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-white/70">Field Generation（場の生成）</span>
        {def ? (
          <button
            type="button"
            onClick={() => write(null)}
            className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
          >
            定義を消す
          </button>
        ) : (
          <button
            type="button"
            onClick={() => write(EMPTY_FIELD_GEN)}
            className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
          >
            定義を作る
          </button>
        )}
      </div>
      <div className="mt-0.5 text-[9px] leading-relaxed text-white/40">
        {def
          ? `生成器 ${def.generator.kind}／変換 ${def.transforms.length} 段。場の標本化の口（サイズ・変位・グラデーションのノイズドライバ）はこの定義の場を読みます。`
          : '未使用 — 場は従来のノイズ場マップのままです。'}
      </div>
      {def && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="mt-1 text-[9px] text-white/50 underline underline-offset-2 hover:text-white/80"
          >
            {open ? '生成の編集を閉じる' : '生成を編集する'}
          </button>
          {open && (
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[9px] text-white/50">
                <span>生成器</span>
                <select
                  value={def.generator.kind}
                  onChange={(e) => edit((d) => ({
                    ...d,
                    generator: { ...d.generator, kind: e.target.value as FieldGenDefinition['generator']['kind'] },
                  }))}
                  className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                >
                  {NOISE_MAP_KINDS.map((k) => (
                    <option key={k} value={k}>{k}</option>
                  ))}
                </select>
                <span>Scale</span>
                {numInput(def.generator.scale, (v) => edit((d) => ({ ...d, generator: { ...d.generator, scale: v } })), 0.005)}
                <span>Octaves</span>
                {numInput(def.generator.octaves, (v) => edit((d) => ({ ...d, generator: { ...d.generator, octaves: Math.round(v) } })), 1)}
                <span>Evolve</span>
                {numInput(def.generator.evolve, (v) => edit((d) => ({ ...d, generator: { ...d.generator, evolve: v } })))}
              </div>
              <div className="space-y-1">
                {def.transforms.map((t, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2 text-[9px] text-white/50">
                    <span className="w-24">{TRANSFORM_LABELS[t.type]}</span>
                    {t.type !== 'invert' && numInput(t.a, (v) => edit((d) => ({
                      ...d,
                      transforms: d.transforms.map((x, j) => (j === i ? { ...x, a: v } : x)),
                    })))}
                    {(t.type === 'smooth' || t.type === 'remap') && numInput(t.b, (v) => edit((d) => ({
                      ...d,
                      transforms: d.transforms.map((x, j) => (j === i ? { ...x, b: v } : x)),
                    })))}
                    <button
                      type="button"
                      onClick={() => edit((d) => ({ ...d, transforms: d.transforms.filter((_, j) => j !== i) }))}
                      className="rounded border border-white/15 px-1.5 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
                    >
                      削除
                    </button>
                  </div>
                ))}
                {def.transforms.length < FIELD_GEN_MAX_TRANSFORMS && (
                  <div className="flex items-center gap-2">
                    <select
                      id="fieldgen-add-transform"
                      defaultValue="gain"
                      className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                    >
                      {(Object.keys(TRANSFORM_LABELS) as FieldGenTransformType[]).map((t) => (
                        <option key={t} value={t}>{TRANSFORM_LABELS[t]}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        const sel = document.getElementById('fieldgen-add-transform') as HTMLSelectElement | null;
                        const type = (sel?.value ?? 'gain') as FieldGenTransformType;
                        edit((d) => ({ ...d, transforms: [...d.transforms, defaultTransform(type)] }));
                      }}
                      className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
                    >
                      変換を追加
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
