import React from 'react';
import { Workflow } from 'lucide-react';
import type { ParticleConfig } from '../types';
import { useT } from '../lib/i18n';
import type { ControlPanelContentProps } from './controlPanelTabsShared';
import { SectionTitle } from './controlPanelPlayTabShared';
import {
  buildDesignerBlockModelFromConfig,
  createDesignerBlockRecord,
  defaultDesignerBlocksStorage,
  designerBlockModelDeformOps,
  designerBlockModelEmitters,
  designerBlockModelHasDeformOps,
  designerBlockModelHasEmitters,
  designerBlockModelHasNamedLists,
  designerBlockModelNamedLists,
  designerBlockModelHasAttrDefinitions,
  designerBlockModelAttrDefinitions,
  designerBlockModelHasCurveAssets,
  designerBlockModelCurveAssets,
  designerBlockModelHasGroupAssets,
  designerBlockModelGroupAssets,
  designerBlockModelToConfigUpdates,
  layoutDesignerBlockModel,
  loadDesignerBlockRecords,
  persistDesignerBlockRecords,
  DESIGNER_BLOCKS_MAX_RECORDS,
  type DesignerBlockLayout,
  type DesignerBlockModel,
  type DesignerBlockRecord,
} from '../lib/designerBlocks';
import { attrDefinitionsUnslotted } from '../lib/gpgpuAttrDefs';
import {
  designerBlocksFromPipelineGraph,
  parsePipelineGraph,
  pipelineGraphFromDesignerBlocks,
  serializePipelineGraph,
} from '../lib/pipelineGraph';

/**
 * Designer section (limit plan stage 4, slice S7, first
 * instalment — STAGE4_DECISIONS 案3 ハイブリッド): the current
 * rule list + group definitions projected as a block
 * composition (lib/designerBlocks.ts), shown as a small
 * READ-ONLY flow diagram, with named save / load / delete of
 * compositions into their own storage key.
 *
 * Read-only is deliberate: in stage 4 the diagram only shows
 * the flow (pool -> groups -> rules, list order = evaluation
 * order); assembly still happens in the existing editors
 * (particle rules / groups), and the diagram follows them
 * live because the model is rebuilt from config on every
 * render. Stage 5 grows this same view into the editable
 * canvas — the saved format (designer-blocks-v1) is already
 * the graph form (nodes / edges) that stage 5 consumes.
 *
 * Applying a composition writes back ONLY the two serialised
 * entity keys (gpgpuParticleRules / gpgpuGroupsData) through
 * the entities' own serializers — the same write-back the
 * rule editor performs — so nothing else in the config, the
 * render path or the preset library is touched.
 *
 * Layer 1 WP10 phase C wires the phase-B extension through
 * this section: the live model is now built from all four
 * keys, so a composition saved while the config carries an
 * emitter configuration (gpgpuEmitters) or an emission
 * deform stack (gpgpuEmitDeform) carries them on its source
 * node, and applying writes those two keys back too — only
 * when the composition speaks for them. With both keys at
 * their '' defaults the model, the saved form and the
 * write-back are exactly the pre-WP10 behaviour.
 *
 * #476 (Particular §6 Designer, J-1 determination 案A) wires
 * the Designer ⇄ pipeline-canvas conversion into this
 * section: the conversion functions in lib/pipelineGraph.ts
 * (pipelineGraphFromDesignerBlocks /
 * designerBlocksFromPipelineGraph) previously had no caller
 * on any screen. The canonical store for the canvas form is
 * the config key gpgpuPipelineGraph — sending a composition
 * (the live model or a saved record) converts it and writes
 * the serialised graph back to that key, where the pipeline
 * canvas edits it. Importing reads the config graph back;
 * a graph the designer model can represent lands here as a
 * draft record in the localStorage store (the draft
 * workspace), and one it cannot represent is refused with a
 * status message instead of being dropped silently. No new
 * config keys: gpgpuPipelineGraph is the only key the
 * conversion writes.
 */

const KIND_LABEL: Record<DesignerBlockModel['nodes'][number]['kind'], string> = {
  source: 'SOURCE',
  group: 'GROUP',
  rule: 'RULE',
};

const FlowDiagram: React.FC<{ model: DesignerBlockModel }> = ({ model }) => {
  const t = useT();
  const layout: DesignerBlockLayout = React.useMemo(() => layoutDesignerBlockModel(model), [model]);
  const nodeById = React.useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model]);
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="w-full max-w-[640px] rounded border border-white/10 bg-black/30"
      role="img"
      aria-label={t('design.flowAriaLabel')}
    >
      <defs>
        <marker id="designer-arrow" viewBox="0 0 8 8" refX={7} refY={4} markerWidth={6} markerHeight={6} orient="auto-start-reverse">
          <path d="M0,0 L8,4 L0,8 z" fill="rgba(255,255,255,0.45)" />
        </marker>
      </defs>
      {layout.edges.map((edge) => (
        <polyline
          key={edge.id}
          points={edge.points.map((point) => `${point.x},${point.y}`).join(' ')}
          fill="none"
          stroke="rgba(255,255,255,0.35)"
          strokeWidth={1}
          strokeDasharray={edge.kind === 'reference' || edge.kind === 'composite' ? '3 3' : undefined}
          markerEnd="url(#designer-arrow)"
        />
      ))}
      {layout.nodes.map((placed) => {
        const node = nodeById.get(placed.id);
        if (!node) return null;
        const dimmed = !node.enabled || node.dangling === true;
        return (
          <g key={placed.id} opacity={dimmed ? 0.45 : 1}>
            <rect
              x={placed.x}
              y={placed.y}
              width={placed.width}
              height={placed.height}
              rx={4}
              fill="rgba(255,255,255,0.06)"
              stroke="rgba(255,255,255,0.3)"
            />
            <text x={placed.x + 8} y={placed.y + 14} fontSize={8} fill="rgba(255,255,255,0.5)" letterSpacing={1}>
              {KIND_LABEL[node.kind]}{node.dangling ? t('design.nodeUndefined') : ''}{node.enabled ? '' : t('design.nodeDisabled')}
            </text>
            <text x={placed.x + 8} y={placed.y + 28} fontSize={10} fill="rgba(255,255,255,0.9)">
              {node.label.length > 24 ? `${node.label.slice(0, 24)}…` : node.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

export const DesignerSection: React.FC<{
  config: ParticleConfig;
  updateConfig: ControlPanelContentProps['updateConfig'];
  isPublicLibrary: boolean;
}> = ({ config, updateConfig, isPublicLibrary }) => {
  const t = useT();
  const write = updateConfig as (key: keyof ParticleConfig, value: ParticleConfig[keyof ParticleConfig]) => void;
  const [records, setRecords] = React.useState<DesignerBlockRecord[]>(() => {
    const storage = defaultDesignerBlocksStorage();
    return storage ? loadDesignerBlockRecords(storage) : [];
  });
  const [name, setName] = React.useState('');
  const [status, setStatus] = React.useState('');

  const model = React.useMemo(
    () => buildDesignerBlockModelFromConfig({
      gpgpuParticleRules: config.gpgpuParticleRules,
      gpgpuGroupsData: config.gpgpuGroupsData,
      gpgpuEmitters: config.gpgpuEmitters,
      gpgpuEmitDeform: config.gpgpuEmitDeform,
      gpgpuNamedLists: config.gpgpuNamedLists,
      gpgpuAttrDefinitions: config.gpgpuAttrDefinitions,
      gpgpuCurveAssets: config.gpgpuCurveAssets,
      gpgpuPipelineGroupAssets: config.gpgpuPipelineGroupAssets,
    }),
    [config.gpgpuParticleRules, config.gpgpuGroupsData, config.gpgpuEmitters, config.gpgpuEmitDeform, config.gpgpuNamedLists, config.gpgpuAttrDefinitions, config.gpgpuCurveAssets, config.gpgpuPipelineGroupAssets],
  );
  const ruleCount = model.nodes.filter((node) => node.kind === 'rule').length;
  const groupCount = model.nodes.filter((node) => node.kind === 'group' && !node.dangling).length;
  const emitterCount = designerBlockModelEmitters(model).length;
  const deformCount = designerBlockModelDeformOps(model).length;
  const namedListCount = designerBlockModelNamedLists(model).length;
  const attrDefinitionCount = designerBlockModelAttrDefinitions(model).length;
  // U7-2 stage 1: definitions that do not fit in the eight
  // slots hold no value — surfaced here by name, never
  // hidden (the determination's on-screen notice).
  const unslottedAttrDefs = attrDefinitionsUnslotted(designerBlockModelAttrDefinitions(model));
  const curveAssetCount = designerBlockModelCurveAssets(model).length;
  const groupAssetCount = designerBlockModelGroupAssets(model).length;

  const persist = (next: DesignerBlockRecord[]): boolean => {
    const storage = defaultDesignerBlocksStorage();
    if (!storage) {
      setStatus(t('design.storageUnavailable'));
      return false;
    }
    const result = persistDesignerBlockRecords(storage, next);
    if (!result.ok) {
      setStatus(t('design.saveFailed', { reason: result.reason }));
      return false;
    }
    setRecords(next);
    return true;
  };

  const handleSave = () => {
    if (records.length >= DESIGNER_BLOCKS_MAX_RECORDS) {
      setStatus(t('design.saveLimit', { max: DESIGNER_BLOCKS_MAX_RECORDS }));
      return;
    }
    const record = createDesignerBlockRecord({ name: name || 'Designer Blocks', model });
    if (persist([record, ...records])) {
      setName('');
      const attachments = [
        designerBlockModelHasEmitters(record.model) ? t('design.countEmitters', { count: emitterCount }) : null,
        designerBlockModelHasDeformOps(record.model) ? t('design.countDeform', { count: deformCount }) : null,
        designerBlockModelHasNamedLists(record.model) ? t('design.countNamedLists', { count: namedListCount }) : null,
        designerBlockModelHasAttrDefinitions(record.model) ? t('design.countAttrDefinitions', { count: attrDefinitionCount }) : null,
        designerBlockModelHasCurveAssets(record.model) ? t('design.countCurves', { count: curveAssetCount }) : null,
        designerBlockModelHasGroupAssets(record.model) ? t('design.countGroupAssets', { count: groupAssetCount }) : null,
      ].filter(Boolean).join(t('design.listSeparator'));
      setStatus(t('design.savedStatus', {
        name: record.name,
        rules: ruleCount,
        groups: groupCount,
        attachments: attachments ? t('design.savedAttachments', { items: attachments }) : '',
      }));
    }
  };

  // #476: send a composition (the live model or a saved
  // record) to the pipeline canvas. The converted graph is
  // written back to config gpgpuPipelineGraph — the
  // canonical store for the canvas form.
  const handleSendToCanvas = (source: DesignerBlockModel, label: string) => {
    const converted = pipelineGraphFromDesignerBlocks(source);
    if (!converted.ok) {
      setStatus(t('design.canvasSendFailed', { reason: converted.reason }));
      return;
    }
    write('gpgpuPipelineGraph', serializePipelineGraph(converted.graph));
    setStatus(t('design.canvasSentStatus', {
      name: label,
      nodes: converted.graph.nodes.length,
      edges: converted.graph.edges.length,
    }));
  };

  // #476: import the canvas graph (config gpgpuPipelineGraph)
  // back into this section as a draft record. A graph that
  // is empty, unparsable or not designer-representable is
  // refused with a status message; nothing is written to
  // config by importing.
  const handleImportFromCanvas = () => {
    const graph = parsePipelineGraph(config.gpgpuPipelineGraph);
    if (!graph) {
      setStatus(t('design.canvasImportEmpty'));
      return;
    }
    const imported = designerBlocksFromPipelineGraph(graph);
    if (!imported) {
      setStatus(t('design.canvasImportNotDesigner'));
      return;
    }
    if (records.length >= DESIGNER_BLOCKS_MAX_RECORDS) {
      setStatus(t('design.saveLimit', { max: DESIGNER_BLOCKS_MAX_RECORDS }));
      return;
    }
    const record = createDesignerBlockRecord({ name: name || t('design.canvasImportName'), model: imported });
    if (persist([record, ...records])) {
      setName('');
      setStatus(t('design.canvasImportedStatus', {
        name: record.name,
        rules: imported.nodes.filter((node) => node.kind === 'rule').length,
        groups: imported.nodes.filter((node) => node.kind === 'group' && !node.dangling).length,
      }));
    }
  };

  const handleApply = (record: DesignerBlockRecord) => {
    const updates = designerBlockModelToConfigUpdates(record.model);
    if (updates.gpgpuGroupsData === null) {
      setStatus(t('design.applyBlocked'));
      return;
    }
    write('gpgpuParticleRules', updates.gpgpuParticleRules);
    write('gpgpuGroupsData', updates.gpgpuGroupsData);
    // WP10 phase C: the emitter / deform keys are written back
    // ONLY when the composition carries them (the lib omits
    // both fields otherwise) — a composition that does not
    // speak for them leaves both keys exactly as they are.
    const wrote: string[] = [];
    if (updates.gpgpuEmitters !== undefined) {
      write('gpgpuEmitters', updates.gpgpuEmitters);
      wrote.push(t('design.wroteEmitters'));
    }
    if (updates.gpgpuEmitDeform !== undefined) {
      write('gpgpuEmitDeform', updates.gpgpuEmitDeform);
      wrote.push(t('design.wroteDeform'));
    }
    if (updates.gpgpuNamedLists !== undefined) {
      write('gpgpuNamedLists', updates.gpgpuNamedLists);
      wrote.push(t('design.wroteNamedLists'));
    }
    if (updates.gpgpuAttrDefinitions !== undefined) {
      write('gpgpuAttrDefinitions', updates.gpgpuAttrDefinitions);
      wrote.push(t('design.wroteAttrDefinitions'));
    }
    if (updates.gpgpuCurveAssets !== undefined) {
      write('gpgpuCurveAssets', updates.gpgpuCurveAssets);
      wrote.push(t('design.wroteCurves'));
    }
    if (updates.gpgpuPipelineGroupAssets !== undefined) {
      write('gpgpuPipelineGroupAssets', updates.gpgpuPipelineGroupAssets);
      wrote.push(t('design.wroteGroupAssets'));
    }
    setStatus(
      wrote.length > 0
        ? t('design.appliedWithExtras', { name: record.name, items: wrote.join(t('design.joinAnd')) })
        : t('design.appliedPlain', { name: record.name }),
    );
  };

  const handleDelete = (record: DesignerBlockRecord) => {
    if (persist(records.filter((item) => item.id !== record.id))) {
      setStatus(t('design.deletedStatus', { name: record.name }));
    }
  };

  return (
    <section>
      <SectionTitle icon={<Workflow size={12} />}>{t('design.heading')}</SectionTitle>
      <p className="text-[11px] leading-relaxed text-white/45 mb-4">
        {t('design.description')}
      </p>
      <div className="mb-3">
        <FlowDiagram model={model} />
        <p className="text-[10px] text-white/35 mt-1">
          {t('design.caption', {
            rules: ruleCount,
            groups: groupCount,
            extras: [
              emitterCount > 0 ? t('design.countEmitters', { count: emitterCount }) : '',
              deformCount > 0 ? t('design.countDeform', { count: deformCount }) : '',
              namedListCount > 0 ? t('design.countNamedLists', { count: namedListCount }) : '',
              attrDefinitionCount > 0 ? t('design.countAttrDefinitions', { count: attrDefinitionCount }) : '',
              groupAssetCount > 0 ? t('design.countGroupAssets', { count: groupAssetCount }) : '',
            ].filter(Boolean).map((piece) => `${t('design.listSeparator')}${piece}`).join(''),
          })}
        </p>
        {unslottedAttrDefs.length > 0 ? (
          <p className="text-[10px] text-amber-300/80 mt-1">
            {t('design.attrDefinitionsUnslotted', {
              count: unslottedAttrDefs.length,
              names: unslottedAttrDefs.map((d) => d.name).join(', '),
            })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('design.namePlaceholder')}
          disabled={isPublicLibrary}
          className="w-44 bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[11px] outline-none focus:border-white/40 disabled:opacity-40"
        />
        <button
          onClick={handleSave}
          disabled={isPublicLibrary}
          className="px-4 py-2 rounded-full bg-white text-black text-[10px] font-bold uppercase tracking-widest disabled:opacity-30 hover:bg-gray-200 transition-colors"
        >
          {t('design.saveButton')}
        </button>
        <button
          onClick={() => handleSendToCanvas(model, t('design.currentCompositionName'))}
          disabled={isPublicLibrary}
          className="px-4 py-2 rounded-full border border-white/20 text-[10px] font-bold uppercase tracking-widest text-white/80 disabled:opacity-30 hover:bg-white/10 transition-colors"
        >
          {t('design.sendToCanvasButton')}
        </button>
        <button
          onClick={handleImportFromCanvas}
          disabled={isPublicLibrary}
          className="px-4 py-2 rounded-full border border-white/20 text-[10px] font-bold uppercase tracking-widest text-white/80 disabled:opacity-30 hover:bg-white/10 transition-colors"
        >
          {t('design.importFromCanvasButton')}
        </button>
      </div>
      {records.length > 0 ? (
        <div className="flex flex-col gap-1 mb-3">
          {records.map((record) => {
            const rules = record.model.nodes.filter((node) => node.kind === 'rule').length;
            const groups = record.model.nodes.filter((node) => node.kind === 'group' && !node.dangling).length;
            const emitters = designerBlockModelHasEmitters(record.model) ? designerBlockModelEmitters(record.model).length : 0;
            const deformOps = designerBlockModelHasDeformOps(record.model) ? designerBlockModelDeformOps(record.model).length : 0;
            const namedLists = designerBlockModelHasNamedLists(record.model) ? designerBlockModelNamedLists(record.model).length : 0;
            const attrDefs = designerBlockModelHasAttrDefinitions(record.model) ? designerBlockModelAttrDefinitions(record.model).length : 0;
            const curves = designerBlockModelHasCurveAssets(record.model) ? designerBlockModelCurveAssets(record.model).length : 0;
            const groupAssets = designerBlockModelHasGroupAssets(record.model) ? designerBlockModelGroupAssets(record.model).length : 0;
            return (
              <div key={record.id} className="flex flex-wrap items-center gap-2 rounded border border-white/10 px-2 py-1.5">
                <span className="text-[11px] text-white/85">{record.name}</span>
                <span className="text-[10px] text-white/40">
                  {t('design.recordMeta', {
                    kind: record.kind === 'template' ? t('design.recordKindTemplate') : t('design.recordKindComposition'),
                    rules,
                    groups,
                    extras:
                      (emitters > 0 ? t('design.recordExtraEmitters', { count: emitters }) : '') +
                      (deformOps > 0 ? t('design.recordExtraDeform', { count: deformOps }) : '') +
                      (namedLists > 0 ? t('design.recordExtraNamedLists', { count: namedLists }) : '') +
                      (attrDefs > 0 ? t('design.recordExtraAttrDefinitions', { count: attrDefs }) : '') +
                      (curves > 0 ? t('design.recordExtraCurves', { count: curves }) : '') +
                      (groupAssets > 0 ? t('design.recordExtraGroupAssets', { count: groupAssets }) : ''),
                    date: new Date(record.createdAt).toLocaleDateString(),
                  })}
                </span>
                <span className="flex-1" />
                <button
                  onClick={() => handleApply(record)}
                  disabled={isPublicLibrary}
                  className="px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
                >
                  {t('settings.apply')}
                </button>
                <button
                  onClick={() => handleSendToCanvas(record.model, record.name)}
                  disabled={isPublicLibrary}
                  className="px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
                >
                  {t('design.sendToCanvasButton')}
                </button>
                <button
                  onClick={() => handleDelete(record)}
                  disabled={isPublicLibrary}
                  className="px-3 py-1 rounded-full border border-white/20 text-[10px] uppercase tracking-widest text-white/70 hover:bg-white/10 disabled:opacity-30"
                >
                  {t('settings.delete')}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-white/35 mb-3">{t('design.emptyRecords')}</p>
      )}
      {status && <p className="text-[11px] text-white/55">{status}</p>}
    </section>
  );
};
