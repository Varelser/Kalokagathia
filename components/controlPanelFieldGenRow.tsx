import { useState } from 'react';

import type { GlobalDisplayEffectsSharedProps } from './controlPanelGlobalDisplayEffectsShared';
import {
  EMPTY_FIELD_GEN,
  FIELD_GEN_COMBINE_TYPES,
  FIELD_GEN_MAX_EXTRA_GENERATORS,
  FIELD_GEN_MAX_TRANSFORMS,
  FIELD_GEN_UNARY_TRANSFORM_TYPES,
  isFieldGenCombineTransform,
  parseFieldGenDefinition,
  serializeFieldGenDefinition,
  type FieldGenDefinition,
  type FieldGenGenerator,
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
  blend: 'Blend（混合）',
  add: 'Add（加算合成）',
  sub: 'Sub（減算合成）',
  mul: 'Mul（乗算合成）',
  max: 'Max（最大合成）',
  min: 'Min（最小合成）',
  diff: 'Diff（差分合成）',
  screen: 'Screen（スクリーン）',
};

const defaultTransform = (type: FieldGenTransformType): FieldGenTransform => {
  switch (type) {
    case 'gain': return { type, a: 1.5, b: 0 };
    case 'bias': return { type, a: 0.1, b: 0 };
    case 'pow': return { type, a: 2, b: 0 };
    case 'smooth': return { type, a: 0.2, b: 0.8 };
    case 'remap': return { type, a: 0, b: 1 };
    case 'blend': return { type, a: 0.5, b: 0, source: 0 };
    case 'add': return { type, a: 0.5, b: 0, source: 0 };
    case 'sub': return { type, a: 0.5, b: 0, source: 0 };
    case 'mul':
    case 'max':
    case 'min':
    case 'diff':
    case 'screen':
      return { type, a: 1, b: 0, source: 0 };
    default: return { type, a: 0, b: 0 };
  }
};

const defaultExtraGenerator = (index: number): FieldGenGenerator => ({
  kind: index % 2 === 0 ? 'ridge' : 'turbulence',
  scale: 0.04,
  octaves: 3,
  evolve: 0,
  seed: index + 1,
});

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

const renderGeneratorRow = (
  label: string,
  gen: FieldGenGenerator,
  onChange: (next: FieldGenGenerator) => void,
  onRemove?: () => void,
) => (
  <div className="flex flex-wrap items-center gap-2 text-[9px] text-white/50">
    <span>{label}</span>
    <select
      value={gen.kind}
      onChange={(e) => onChange({ ...gen, kind: e.target.value as FieldGenGenerator['kind'] })}
      className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
    >
      {NOISE_MAP_KINDS.map((k) => (
        <option key={k} value={k}>{k}</option>
      ))}
    </select>
    <span>Scale</span>
    {numInput(gen.scale, (v) => onChange({ ...gen, scale: v }), 0.005)}
    <span>Octaves</span>
    {numInput(gen.octaves, (v) => onChange({ ...gen, octaves: Math.round(v) }), 1)}
    <span>Evolve</span>
    {numInput(gen.evolve, (v) => onChange({ ...gen, evolve: v }))}
    <span>Seed</span>
    {numInput(gen.seed ?? 0, (v) => onChange({ ...gen, seed: v }), 1)}
    {onRemove && (
      <button
        type="button"
        onClick={onRemove}
        className="rounded border border-white/15 px-1.5 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
      >
        削除
      </button>
    )}
  </div>
);

/** Field generation (field-generation unit + batch3 td-noise-top):
 *  the panel row for the field generation definition — one primary
 *  generator plus optional additional generators over the noise
 *  field, followed by a value-transform and multi-generator
 *  combine chain held in the gpgpuFieldGen entity key. While a
 *  definition stands, the points shaders read the field through
 *  the generated kaloFieldGen01 at the stock sampling mouths
 *  (size / displacement / gradient noise driver). Clearing the
 *  definition returns the field handling to the stock one. */
export function FieldGenRow({ config, updateConfig }: GlobalDisplayEffectsSharedProps) {
  const [open, setOpen] = useState(false);
  const def = parseFieldGenDefinition(config.gpgpuFieldGen);
  const write = (next: FieldGenDefinition | null) =>
    updateConfig('gpgpuFieldGen', serializeFieldGenDefinition(next));
  const edit = (fn: (d: FieldGenDefinition) => FieldGenDefinition) =>
    write(fn(def ?? EMPTY_FIELD_GEN));

  const extras = def?.extraGenerators ?? [];
  const availableTypes: readonly FieldGenTransformType[] = extras.length > 0
    ? [...FIELD_GEN_UNARY_TRANSFORM_TYPES, ...FIELD_GEN_COMBINE_TYPES]
    : FIELD_GEN_UNARY_TRANSFORM_TYPES;

  const removeExtraGenerator = (idx: number) => {
    edit((d) => {
      const nextExtras = (d.extraGenerators ?? []).filter((_, j) => j !== idx);
      const nextTransforms = d.transforms.flatMap((t) => {
        if (!isFieldGenCombineTransform(t.type)) return [t];
        const src = t.source ?? 0;
        if (src === idx) return [];
        return [{ ...t, source: src > idx ? src - 1 : src }];
      });
      return {
        ...d,
        extraGenerators: nextExtras.length > 0 ? nextExtras : undefined,
        transforms: nextTransforms,
      };
    });
  };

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
          ? extras.length > 0
            ? `生成器 ${1 + extras.length} 個（主 ${def.generator.kind}）／変換・合成 ${def.transforms.length} 段。場の標本化の口（サイズ・変位・グラデーションのノイズドライバ）はこの定義の場を読みます。`
            : `生成器 ${def.generator.kind}／変換 ${def.transforms.length} 段。場の標本化の口（サイズ・変位・グラデーションのノイズドライバ）はこの定義の場を読みます。`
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
              {renderGeneratorRow(
                extras.length > 0 ? '生成器 #1' : '生成器',
                def.generator,
                (next) => edit((d) => ({ ...d, generator: next })),
              )}
              {extras.map((eg, i) => (
                <div key={i}>
                  {renderGeneratorRow(
                    `生成器 #${i + 2}`,
                    eg,
                    (next) => edit((d) => ({
                      ...d,
                      extraGenerators: (d.extraGenerators ?? []).map((x, j) => (j === i ? next : x)),
                    })),
                    () => removeExtraGenerator(i),
                  )}
                </div>
              ))}
              {extras.length < FIELD_GEN_MAX_EXTRA_GENERATORS && (
                <div>
                  <button
                    type="button"
                    onClick={() => edit((d) => {
                      const prev = d.extraGenerators ?? [];
                      return { ...d, extraGenerators: [...prev, defaultExtraGenerator(prev.length)] };
                    })}
                    className="rounded border border-white/15 px-2 py-0.5 text-[9px] text-white/60 hover:bg-white/10"
                  >
                    生成器を追加（合成用）
                  </button>
                </div>
              )}
              <div className="space-y-1">
                {def.transforms.map((t, i) => {
                  const isCombine = isFieldGenCombineTransform(t.type);
                  const needsA = isCombine
                    ? (t.type === 'blend' || t.type === 'add' || t.type === 'sub')
                    : t.type !== 'invert';
                  return (
                    <div key={i} className="flex flex-wrap items-center gap-2 text-[9px] text-white/50">
                      <span className="w-28">{TRANSFORM_LABELS[t.type]}</span>
                      {isCombine && extras.length > 0 && (
                        <select
                          value={t.source ?? 0}
                          onChange={(e) => {
                            const src = Number(e.target.value);
                            if (Number.isFinite(src)) {
                              edit((d) => ({
                                ...d,
                                transforms: d.transforms.map((x, j) => (j === i ? { ...x, source: src } : x)),
                              }));
                            }
                          }}
                          className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                        >
                          {extras.map((eg, gi) => (
                            <option key={gi} value={gi}>{`#${gi + 2} (${eg.kind})`}</option>
                          ))}
                        </select>
                      )}
                      {needsA && numInput(t.a, (v) => edit((d) => ({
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
                  );
                })}
                {def.transforms.length < FIELD_GEN_MAX_TRANSFORMS && (
                  <div className="flex items-center gap-2">
                    <select
                      id="fieldgen-add-transform"
                      defaultValue="gain"
                      className="rounded border border-white/15 bg-black/40 px-1 py-0.5 text-[10px] text-white/85"
                    >
                      {availableTypes.map((t) => (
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
