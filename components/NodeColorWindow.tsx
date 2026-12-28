import React from 'react';
import {
  NODE_COLOR_BINARY_OPS,
  NODE_COLOR_INPUT_SOURCES,
  NODE_COLOR_KINDS,
  NODE_COLOR_UNARY_OPS,
  nodeColorNodePorts,
  parseNodeColorGraph,
  serializeNodeColorGraph,
  type NodeColorGraph,
  type NodeColorNode,
} from '../lib/gpgpuNodeColorGraph';
import { compileNodeColorGraph } from '../lib/gpgpuNodeColorCompile';
import {
  NODE_COLOR_WINDOW_SESSION_PARAM,
  isNodeColorWindowHostMessage,
  type NodeColorWindowClientMessage,
} from '../lib/nodeColorWindow';

/**
 * Node colour graph editor window (node→GLSL stage 1):
 * the standalone window that authors the colour graph
 * (config keys gpgpuNodeColorGraph / gpgpuNodeColorEnabled).
 * The host owns the config; this window edits the slice
 * and sends patches back, per lib/nodeColorWindow.ts.
 *
 * Editing follows the graph window's discipline in
 * structured form: every node declares typed ports, and
 * each input port is wired by choosing a compatible
 * output. The compile result is always visible — a graph
 * with errors is NOT injected into the draw (the sheet's
 * fixed rule), and the errors are listed here, never
 * silently dropped.
 */
const KIND_LABELS: Record<string, string> = {
  'const-scalar': '定数（数）',
  'const-color': '定数（色）',
  math: '演算',
  expression: '式',
  ramp: 'ランプ（グラデーション）',
  input: '入力',
  output: '出力',
};

const SOURCE_LABELS: Record<string, string> = {
  age: '年齢（0〜1）',
  speed: '速度（0〜1）',
  seed: 'シード',
  ageSeconds: '年齢（秒）',
  attrColor: '属性の色',
};

function defaultParams(kind: string): Record<string, unknown> {
  switch (kind) {
    case 'const-scalar': return { value: 1 };
    case 'const-color': return { r: 1, g: 1, b: 1 };
    case 'math': return { op: 'mul' };
    case 'expression': return { expr: 'a' };
    case 'input': return { source: 'age' };
    default: return {};
  }
}

export const NodeColorWindow: React.FC = () => {
  const sessionId = React.useMemo(() => {
    if (typeof window === 'undefined') return 'node-color-window-local';
    return new URLSearchParams(window.location.search).get(NODE_COLOR_WINDOW_SESSION_PARAM) ?? 'node-color-window-local';
  }, []);
  const hasOpener = typeof window !== 'undefined' && Boolean(window.opener);
  const [connected, setConnected] = React.useState(!hasOpener);
  const [graph, setGraph] = React.useState<NodeColorGraph>({ v: 1, nodes: [], edges: [] });
  const [enabled, setEnabled] = React.useState(false);
  const [addKind, setAddKind] = React.useState('input');
  const lastSentRef = React.useRef<string | null>(null);

  const postToHost = React.useCallback((message: NodeColorWindowClientMessage) => {
    if (typeof window === 'undefined' || !window.opener) return false;
    window.opener.postMessage(message, window.location.origin);
    return true;
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!isNodeColorWindowHostMessage(event.data)) return;
      if (event.data.sessionId !== sessionId) return;
      const incoming = event.data.slice.gpgpuNodeColorGraph ?? '';
      if (incoming !== lastSentRef.current) {
        lastSentRef.current = incoming;
        setGraph(parseNodeColorGraph(incoming));
      }
      setEnabled(Boolean(event.data.slice.gpgpuNodeColorEnabled));
      setConnected(true);
    };
    window.addEventListener('message', onMessage);
    postToHost({ type: 'node-color-window-ready', sessionId });
    return () => window.removeEventListener('message', onMessage);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUnload = () => postToHost({ type: 'node-color-window-closed', sessionId });
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    document.title = 'Kalokagathia — ノード色グラフ';
  }, []);

  const commitGraph = React.useCallback((next: NodeColorGraph) => {
    setGraph(next);
    const serialized = serializeNodeColorGraph(next);
    lastSentRef.current = serialized;
    postToHost({ type: 'node-color-window-patch', sessionId, patch: { gpgpuNodeColorGraph: serialized } });
  }, [postToHost, sessionId]);

  const commitEnabled = React.useCallback((next: boolean) => {
    setEnabled(next);
    postToHost({ type: 'node-color-window-patch', sessionId, patch: { gpgpuNodeColorEnabled: next } });
  }, [postToHost, sessionId]);

  const closeWindow = React.useCallback(() => {
    postToHost({ type: 'node-color-window-closed', sessionId });
    if (typeof window !== 'undefined') window.close();
  }, [postToHost, sessionId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeWindow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeWindow]);

  const compiled = React.useMemo(() => compileNodeColorGraph(graph), [graph]);

  const updateNode = (id: string, patch: Partial<NodeColorNode>) => {
    commitGraph({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
    });
  };
  const updateParams = (id: string, patch: Record<string, unknown>) => {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) return;
    updateNode(id, { params: { ...node.params, ...patch } });
  };
  const setWire = (to: string, toPort: string, value: string) => {
    const rest = graph.edges.filter((e) => !(e.to === to && e.toPort === toPort));
    if (!value) {
      commitGraph({ ...graph, edges: rest });
      return;
    }
    const [from, fromPort] = value.split('.');
    commitGraph({ ...graph, edges: [...rest, { from, fromPort, to, toPort }] });
  };
  const wireOf = (to: string, toPort: string): string => {
    const edge = graph.edges.find((e) => e.to === to && e.toPort === toPort);
    return edge ? `${edge.from}.${edge.fromPort}` : '';
  };
  const addNode = () => {
    let i = graph.nodes.length + 1;
    let id = `n${i}`;
    while (graph.nodes.some((n) => n.id === id)) { i += 1; id = `n${i}`; }
    commitGraph({
      ...graph,
      nodes: [...graph.nodes, { id, kind: addKind, params: defaultParams(addKind) }],
    });
  };
  const removeNode = (id: string) => {
    commitGraph({
      nodes: graph.nodes.filter((n) => n.id !== id),
      edges: graph.edges.filter((e) => e.from !== id && e.to !== id),
      v: 1,
    });
  };

  const numField = (label: string, value: number, onChange: (v: number) => void) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-neutral-400">{label}</span>
      <input
        type="number"
        step={0.05}
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => {
          const v = Number(event.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
        className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 w-full"
      />
    </label>
  );

  const selectClass = 'px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700';

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 p-4">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-sm font-semibold">ノード色グラフ（点描画の色）</h1>
        <button
          type="button"
          onClick={closeWindow}
          className="px-2 py-1 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          閉じる (Esc)
        </button>
      </div>
      <p className="text-xs text-neutral-400 mb-3">
        値のノードで色を組み立てる著述グラフです。有効化され、かつコンパイルが通ったときだけ、点描画の色の決定がこのグラフの出力に置き換わります。
        出力ノードの metallic／roughness 入力に数値を繋ぐと、PBR の素材値もグラフで組めます（PBR が有効なとき、色は上書きされず PBR の基礎色として使われます）。
        エラーがある間は差し込まれず、従来の色の決定のままになります（黙って落とすことはしません — エラーは下に表示されます）。
      </p>
      {!connected && (
        <p className="text-xs text-amber-300 mb-3">本体との接続を待っています…</p>
      )}
      <label className="flex items-center gap-2 text-xs mb-4">
        <input type="checkbox" checked={enabled} onChange={(event) => commitEnabled(event.target.checked)} />
        ノード色グラフを有効化（色マスターがオフのときは働きません）
      </label>

      <div className="flex flex-col gap-3 mb-4">
        {graph.nodes.map((node) => {
          const ports = nodeColorNodePorts(node);
          return (
            <div key={node.id} className="rounded border border-neutral-800 bg-neutral-900 p-3">
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <span className="text-xs font-semibold">{node.id}</span>
                <select
                  value={node.kind}
                  onChange={(event) => updateNode(node.id, { kind: event.target.value, params: defaultParams(event.target.value) })}
                  className={selectClass}
                >
                  {NODE_COLOR_KINDS.map((kind) => (
                    <option key={kind} value={kind}>{KIND_LABELS[kind] ?? kind}</option>
                  ))}
                </select>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => removeNode(node.id)}
                  className="px-2 py-0.5 text-xs rounded bg-neutral-800 hover:bg-red-900"
                >
                  削除
                </button>
              </div>
              {node.kind === 'const-scalar' && (
                <div className="grid grid-cols-3 gap-2">
                  {numField('値', typeof node.params.value === 'number' ? node.params.value : 0, (v) => updateParams(node.id, { value: v }))}
                </div>
              )}
              {node.kind === 'const-color' && (
                <div className="grid grid-cols-3 gap-2">
                  {numField('R', typeof node.params.r === 'number' ? node.params.r : 1, (v) => updateParams(node.id, { r: v }))}
                  {numField('G', typeof node.params.g === 'number' ? node.params.g : 1, (v) => updateParams(node.id, { g: v }))}
                  {numField('B', typeof node.params.b === 'number' ? node.params.b : 1, (v) => updateParams(node.id, { b: v }))}
                </div>
              )}
              {node.kind === 'math' && (
                <label className="flex flex-col gap-1 max-w-[200px]">
                  <span className="text-[11px] text-neutral-400">演算</span>
                  <select
                    value={typeof node.params.op === 'string' ? node.params.op : 'add'}
                    onChange={(event) => updateNode(node.id, { params: { op: event.target.value } })}
                    className={selectClass}
                  >
                    {[...NODE_COLOR_BINARY_OPS, ...NODE_COLOR_UNARY_OPS].map((op) => (
                      <option key={op} value={op}>{op}</option>
                    ))}
                  </select>
                </label>
              )}
              {node.kind === 'expression' && (
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-neutral-400">式（変数は a / b / c）</span>
                  <input
                    type="text"
                    value={typeof node.params.expr === 'string' ? node.params.expr : ''}
                    onChange={(event) => updateParams(node.id, { expr: event.target.value })}
                    className="px-1.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700"
                  />
                </label>
              )}
              {node.kind === 'input' && (
                <label className="flex flex-col gap-1 max-w-[220px]">
                  <span className="text-[11px] text-neutral-400">入力の量</span>
                  <select
                    value={typeof node.params.source === 'string' ? node.params.source : 'age'}
                    onChange={(event) => updateParams(node.id, { source: event.target.value })}
                    className={selectClass}
                  >
                    {NODE_COLOR_INPUT_SOURCES.map((source) => (
                      <option key={source} value={source}>{SOURCE_LABELS[source] ?? source}</option>
                    ))}
                  </select>
                </label>
              )}
              {node.kind === 'ramp' && (
                <p className="text-[11px] text-neutral-400">入力 t（0〜1）でグラデーション LUT を引いた色を出します。</p>
              )}
              {ports.inputs.length > 0 && (
                <div className="grid grid-cols-3 gap-2 mt-2">
                  {ports.inputs.map((port) => (
                    <label key={port.name} className="flex flex-col gap-1">
                      <span className="text-[11px] text-neutral-400">入力 {port.name}（{port.type === 'Color' ? '色' : '数'}）</span>
                      <select
                        value={wireOf(node.id, port.name)}
                        onChange={(event) => setWire(node.id, port.name, event.target.value)}
                        className={selectClass}
                      >
                        <option value="">未接続</option>
                        {graph.nodes.filter((other) => other.id !== node.id).flatMap((other) =>
                          nodeColorNodePorts(other).outputs
                            .filter((out) => out.type === port.type || (node.kind === 'output' && out.type === 'Scalar'))
                            .map((out) => (
                              <option key={`${other.id}.${out.name}`} value={`${other.id}.${out.name}`}>
                                {other.id}.{out.name}
                              </option>
                            )),
                        )}
                      </select>
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 mb-4">
        <select value={addKind} onChange={(event) => setAddKind(event.target.value)} className={selectClass}>
          {NODE_COLOR_KINDS.map((kind) => (
            <option key={kind} value={kind}>{KIND_LABELS[kind] ?? kind}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={addNode}
          className="px-3 py-1.5 text-xs rounded bg-neutral-800 hover:bg-neutral-700"
        >
          ノードを追加
        </button>
      </div>

      <div className="rounded border border-neutral-800 bg-neutral-900 p-3">
        <div className="text-xs font-semibold mb-2">コンパイル結果</div>
        {compiled.ok ? (
          <>
            <p className="text-xs text-emerald-300 mb-2">
              正常です{enabled ? '（有効化中：描画に差し込まれます）' : '（有効化すると描画に差し込まれます）'}
            </p>
            <pre className="text-[11px] text-neutral-300 whitespace-pre-wrap overflow-auto max-h-48">{compiled.glsl}</pre>
          </>
        ) : (
          <ul className="text-xs text-red-300 flex flex-col gap-1">
            {compiled.errors.map((error, i) => (
              <li key={i}>エラー: {error} — この間は差し込まれません</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
