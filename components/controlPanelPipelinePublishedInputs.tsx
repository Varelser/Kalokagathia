import React from 'react';
import { useT } from '../lib/i18n';
import type { PipelinePublishedInputsResult } from '../lib/pipelineInputPublish';

/**
 * The published-inputs surface (units INPUT-PUBLISH B-γ /
 * GRAPH-SURFACE B-α; the embed reach is unit
 * gh-input-params): the graph definition's declared
 * controls — one row per published input. This component
 * only renders and reports intent; the host owns the graph
 * and the write-back (the canvas section commits through
 * the graph save, the embed player applies through its
 * script-API value path), both via B-γ's pure
 * applyPipelinePublishedInputValues.
 */
export const PipelinePublishedInputsSurface: React.FC<{
  published: PipelinePublishedInputsResult;
  disabled?: boolean;
  onChange: (name: string, value: number | boolean) => void;
}> = ({ published, disabled, onChange }) => {
  const t = useT();
  return (
    <>
      <p className="text-[10px] uppercase tracking-widest text-white/40 mb-2">
        {t('graph.pipeline.publishedHeading')}
      </p>
      <div className="flex flex-col gap-1.5">
        {published.inputs.map((input) => (
          <div key={input.nodeId} className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-white/85">{input.name}</span>
            <span className="text-[9px] text-white/30">{input.label}</span>
            {input.group && <span className="text-[9px] text-white/30">{input.group}</span>}
            {input.kind === 'number' && typeof input.min === 'number' && typeof input.max === 'number' && (
              <input type="range" min={input.min} max={input.max} step={input.integer ? 1 : 'any'}
                value={typeof input.value === 'number' ? input.value : 0}
                disabled={disabled} aria-label={input.name}
                onChange={(event) => onChange(input.name, Number(event.target.value))}
                className="w-32 accent-white"
              />
            )}
            {input.kind === 'number' && (
              <input type="number" min={input.min} max={input.max} step={input.integer ? 1 : 'any'}
                key={`${input.nodeId}:${String(input.value)}`}
                defaultValue={typeof input.value === 'number' ? input.value : 0}
                disabled={disabled} aria-label={input.name}
                onBlur={(event) => {
                  const v = Number(event.target.value);
                  if (Number.isFinite(v) && v !== input.value) onChange(input.name, v);
                }}
                className="w-24 rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80 disabled:opacity-40"
              />
            )}
            {input.kind === 'toggle' && (
              <input type="checkbox" checked={input.value === true}
                disabled={disabled} aria-label={input.name}
                onChange={(event) => onChange(input.name, event.target.checked)}
                className="h-3.5 w-3.5 accent-white"
              />
            )}
            {input.kind === 'list' && (
              <select value={String(input.value)} disabled={disabled} aria-label={input.name}
                onChange={(event) => onChange(input.name, Number(event.target.value))}
                className="rounded border border-white/15 bg-neutral-900 px-2 py-1 text-[10px] text-white/80">
                {(input.values ?? []).map((choice) => (
                  <option key={choice} value={String(choice)} className="bg-neutral-900">{choice}</option>
                ))}
              </select>
            )}
          </div>
        ))}
        {published.problems.map((problem, i) => (
          <p key={i} className="text-[10px] text-amber-200/70">
            {t('graph.pipeline.publishedProblem', { name: problem.name ?? problem.nodeId ?? '', reason: problem.reason })}
          </p>
        ))}
      </div>
    </>
  );
};
