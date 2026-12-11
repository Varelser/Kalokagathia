/**
 * ki17-capability — 基-17 第1スライス「WebGPU 能力登録簿」(隔離実装)
 *
 * 製品ツリーには一切触れない純ロジックモジュール。
 * GPUAdapter / GPUDevice の実物には依存せず、モック可能なスナップショット
 * (機能名の集合・WGSL 言語機能の集合・制限値の表) を入力に取り、
 * 「要求 → 利用可否 → フォールバック方針」を返す。
 *
 * 製品側の現況 (実コードで確認済み、2026-11-29):
 *   - lib/webgpuCompute.ts の initWebGPUCompute() は
 *     adapter.requestDevice({ requiredLimits: { storage 系 2 件 } }) のみで、
 *     requiredFeatures の指定は無く、adapter.features を読む層も無い。
 *   - ソルバ feature の解決は lib/webgpuComputeFoundation.ts の
 *     WEBGPU_COMPUTE_SUPPORTED_FEATURES + resolve…() が正本で、
 *     「対応を宣言し、非対応は WebGL へ回す」流儀が既にある。
 *   本モジュールはその隣に置く「ハードウェア能力」側の登録簿であり、
 *   ソルバ feature の解決を置き換えるものではない (README 参照)。
 *
 * 精度規律 (台帳 基-17 の使い分けをそのまま符号化したもの):
 *   - f16 可: SH (球面調和) / 色 / 密度
 *   - f32 厳守: 位置 / 積分 / PCG 内積
 *   厳守対象には、shader-f16 が利用可能でも絶対に f16 を割り当てない。
 *   未知の用途は安全側で f32 厳守として扱う (fail-safe)。
 *
 * 依存なし・副作用なし。入力スナップショットは変更しない。
 */

/** 能力の出所。requiredFeatures に入れられるのは device-feature のみ。 */
export type CapabilityKind =
  | 'device-feature' // GPUAdapter.features / GPUDevice.features、requestDevice で要求可
  | 'wgsl-language-feature' // adapter.wgslLanguageFeatures、WGSL の enable 指令で使う
  | 'limit' // adapter.limits の数値
  | 'watch'; // Draft / 様子見枠。現行ブラウザでは要求対象にしない

export interface CapabilityDef {
  id: string;
  kind: CapabilityKind;
  /** 人間向けの説明 (何に使う能力か)。 */
  description: string;
  /** 非対応時の既定フォールバック方針 (識別子)。 */
  defaultFallback: string;
  /** 成熟度メモ。watch は「不足ではなく様子見が正解」の項目。 */
  maturity: 'stable' | 'watch' | 'na';
}

/**
 * 既知の能力カタログ。製品が今後試す候補と、台帳で様子見/N/A と
 * 切り分け済みの項目を同居させる (後者は要求対象にしないことが分かる形)。
 */
export const CAPABILITY_CATALOG: readonly CapabilityDef[] = [
  {
    id: 'subgroups',
    kind: 'device-feature',
    description: 'WGSL subgroup 操作 (近傍総和・リダクションの高速路)',
    defaultFallback: 'workgroup-shared-memory-reduction',
    maturity: 'stable',
  },
  {
    id: 'shader-f16',
    kind: 'device-feature',
    description: 'WGSL f16 型。WebGPU 仕様では device feature (adapter.features) であり、requestDevice の requiredFeatures と WGSL の enable f16; の両方が要る。精度規律の対象は resolvePrecision が決める',
    defaultFallback: 'f32-arithmetic',
    maturity: 'stable',
  },
  {
    id: 'timestamp-query',
    kind: 'device-feature',
    description: 'GPU タイムスタンプ計測 (パスごとの実時間計測)',
    defaultFallback: 'cpu-timing-or-none',
    maturity: 'stable',
  },
  {
    id: 'float32-filterable',
    kind: 'device-feature',
    description: 'float32 テクスチャのフィルタリング',
    defaultFallback: 'float16-or-unfilterable-path',
    maturity: 'stable',
  },
  {
    id: 'float32-blendable',
    kind: 'device-feature',
    description: 'float32 レンダーターゲットへのブレンディング',
    defaultFallback: 'float16-render-target',
    maturity: 'stable',
  },
  {
    id: 'indirect-first-instance',
    kind: 'device-feature',
    description: '間接描画での firstInstance 対応 (基-2 間接描画の補助)',
    defaultFallback: 'indirect-without-first-instance',
    maturity: 'stable',
  },
  {
    id: 'texture-compression-bc',
    kind: 'device-feature',
    description: 'BC 圧縮テクスチャ',
    defaultFallback: 'uncompressed-textures',
    maturity: 'stable',
  },
  {
    id: 'depth32float-stencil8',
    kind: 'device-feature',
    description: 'depth32float-stencil8 フォーマット',
    defaultFallback: 'depth24plus-stencil8',
    maturity: 'stable',
  },
  {
    id: 'bindless',
    kind: 'watch',
    description: 'Bindless 資源アクセス (Draft 段階、台帳で様子見枠)',
    defaultFallback: 'bound-bind-groups',
    maturity: 'watch',
  },
  {
    id: 'subgroup-matrix',
    kind: 'watch',
    description: 'SubgroupMatrix (Draft 段階、台帳で様子見枠)',
    defaultFallback: 'scalar-or-shared-memory-matmul',
    maturity: 'watch',
  },
  {
    id: 'webnn-zero-copy',
    kind: 'watch',
    description: 'WebNN / ONNX Runtime Web とのゼロコピー連携 (連携先自体が未成立)',
    defaultFallback: 'copy-based-or-no-inference',
    maturity: 'watch',
  },
] as const;

const CATALOG_BY_ID = new Map<string, CapabilityDef>(
  CAPABILITY_CATALOG.map((d) => [d.id, d]),
);

export function capabilityDef(id: string): CapabilityDef | null {
  return CATALOG_BY_ID.get(id) ?? null;
}

/** f16 を使ってよい用途 (台帳の規律 + 候補5 ニューラル・マテリアル粒子の latent / MLP 重み)。 */
export const F16_ELIGIBLE_USAGES = ['sh', 'color', 'density', 'neural-latent', 'neural-weight'] as const;
/** f32 厳守の用途 (台帳の規律 + 候補5 MLP 内積累積・HDR 出力スケール)。ここには絶対に f16 を割り当てない。 */
export const F32_STRICT_USAGES = ['position', 'integration', 'pcg-dot', 'neural-accum'] as const;

export type PrecisionUsage =
  | (typeof F16_ELIGIBLE_USAGES)[number]
  | (typeof F32_STRICT_USAGES)[number]
  | string; // 未知の用途も受け取り、安全側 (f32) で解決する

export function isF32StrictUsage(usage: string): boolean {
  return (F32_STRICT_USAGES as readonly string[]).includes(usage);
}
export function isF16EligibleUsage(usage: string): boolean {
  return (F16_ELIGIBLE_USAGES as readonly string[]).includes(usage);
}

/**
 * モック可能なアダプタ・スナップショット。
 * 実物からは次のように作る (製品統合時の写像、README にも記載):
 *   features: [...adapter.features]
 *   wgslLanguageFeatures: [...(adapter.wgslLanguageFeatures ?? [])]
 *   limits: { maxStorageBuffersPerShaderStage: adapter.limits.… , … }
 * Set や forEach を持つ実物の集合も受けられるよう、反復可能なら何でも受ける。
 */
export interface AdapterSnapshot {
  features?: Iterable<string> | null;
  wgslLanguageFeatures?: Iterable<string> | null;
  limits?: Record<string, number | undefined> | null;
  info?: { vendor?: string; architecture?: string; isFallbackAdapter?: boolean } | null;
}

export interface CapabilityRequirement {
  /** 能力 id。制限値の要求は id を能力ではなく limit 名にし minLimit を併記する形も可 (下記)。 */
  id: string;
  /** true なら非対応時に decision='fail' (呼び出し側は WebGPU 路を諦める)。省略時は任意 (fallback)。 */
  required?: boolean;
  /** フォールバック方針の上書き。省略時はカタログの既定を使う。 */
  fallback?: string;
  /** 制限値要求の場合の最小値。この場合 id は制限値名として解釈される。 */
  minLimit?: number;
  /** 精度を伴う要求の場合の用途 (基-17 の精度規律で解決される)。 */
  usage?: string;
}

export type ResolutionStatus = 'available' | 'unavailable' | 'watch';
export type ResolutionDecision = 'use' | 'fallback' | 'fail';

export interface CapabilityResolution {
  id: string;
  kind: CapabilityKind | 'unknown';
  status: ResolutionStatus;
  /** 実際にその能力を使ってよいか。 */
  usable: boolean;
  decision: ResolutionDecision;
  /** decision='use' のとき null、それ以外は適用するフォールバック方針。 */
  fallback: string | null;
  reason: string;
  /** usage を伴う要求でのみ解決される採用精度。厳守用途では常に 'f32'。 */
  precision?: 'f16' | 'f32';
  /** 制限値要求での実測値 (あれば)。 */
  limitValue?: number;
}

export interface DeviceRequestPlan {
  /** requestDevice に渡してよい device-feature のみ (非対応・WGSL 機能は絶対に含めない)。 */
  requiredFeatures: string[];
  /** WGSL 側で有効化が要る指令 (例: 'enable f16;')。 */
  wgslEnableDirectives: string[];
  /** 必須なのに非対応で、計画が成立しない能力 id。 */
  missingRequired: string[];
  /** 全要求の解決結果。 */
  resolutions: CapabilityResolution[];
}

export interface PrecisionPolicy {
  /** プリセット・バッファでの保存精度 (ホワイトリスト該当用途は常に f16、厳守・未知用途は f32)。 */
  storage: 'f16' | 'f32';
  /** シェーダ内の演算・レジスタ精度 (ホワイトリスト該当かつ shader-f16 対応時のみ f16)。 */
  compute: 'f16' | 'f32';
  /** 内積累積・正規化・HDR スケールの精度 (規律上常に f32 厳守)。 */
  accumulate: 'f32';
  /** 保存が f16 で演算が f32 の場合、シェーダ内で u16 -> f32 展開が必要。 */
  unpackInShader: boolean;
}

export interface CapabilityRegistry {
  /** navigator.gpu / adapter が存在し、WebGPU 路を試せるか。 */
  webgpuAvailable: boolean;
  isFallbackAdapter: boolean;
  has(id: string): boolean;
  limit(name: string): number | undefined;
  resolve(req: CapabilityRequirement): CapabilityResolution;
  resolveAll(reqs: readonly CapabilityRequirement[]): CapabilityResolution[];
  /** 用途に対する採用精度。厳守用途は shader-f16 の有無によらず常に 'f32'。 */
  precisionFor(usage: string): 'f16' | 'f32';
  /** 保存精度と演算精度の二軸ポリシーを返す (厳守・未知用途は常に f32 fail-safe)。 */
  precisionPolicyFor(usage: string): PrecisionPolicy;
  planDeviceRequest(reqs: readonly CapabilityRequirement[]): DeviceRequestPlan;
}

function toNameSet(src: Iterable<string> | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!src) return out;
  for (const v of src) out.add(String(v));
  return out;
}

export function createCapabilityRegistry(
  snapshot: AdapterSnapshot | null | undefined,
): CapabilityRegistry {
  const webgpuAvailable = snapshot != null;
  const features = toNameSet(snapshot?.features);
  const wgslFeatures = toNameSet(snapshot?.wgslLanguageFeatures);
  // 入力を変更しないため制限値は複写して保持する。
  const limits: Record<string, number> = {};
  if (snapshot?.limits) {
    for (const [k, v] of Object.entries(snapshot.limits)) {
      if (typeof v === 'number' && Number.isFinite(v)) limits[k] = v;
    }
  }
  const isFallbackAdapter = snapshot?.info?.isFallbackAdapter === true;

  function has(id: string): boolean {
    const def = CATALOG_BY_ID.get(id);
    if (def?.kind === 'wgsl-language-feature') return wgslFeatures.has(id);
    if (def?.kind === 'watch') return false; // 様子見枠は現行では「使える」とは言わない
    return features.has(id);
  }

  function precisionFor(usage: string): 'f16' | 'f32' {
    // 厳守用途と未知用途は、f16 の有無によらず常に f32。
    if (!isF16EligibleUsage(usage)) return 'f32';
    return has('shader-f16') ? 'f16' : 'f32';
  }

  function precisionPolicyFor(usage: string): PrecisionPolicy {
    if (!isF16EligibleUsage(usage)) {
      return { storage: 'f32', compute: 'f32', accumulate: 'f32', unpackInShader: false };
    }
    const nativeF16 = has('shader-f16');
    return {
      storage: 'f16',
      compute: nativeF16 ? 'f16' : 'f32',
      accumulate: 'f32',
      unpackInShader: !nativeF16,
    };
  }

  function resolve(req: CapabilityRequirement): CapabilityResolution {
    const fallback = req.fallback ?? CATALOG_BY_ID.get(req.id)?.defaultFallback ?? 'unsupported';

    // 制限値要求 (minLimit 併記): id は制限値名。
    if (req.minLimit !== undefined) {
      const value = limits[req.id];
      const ok = webgpuAvailable && value !== undefined && value >= req.minLimit;
      return {
        id: req.id,
        kind: 'limit',
        status: ok ? 'available' : 'unavailable',
        usable: ok,
        decision: ok ? 'use' : req.required ? 'fail' : 'fallback',
        fallback: ok ? null : fallback === 'unsupported' ? 'request-at-adapter-max-or-reduce' : fallback,
        reason: !webgpuAvailable
          ? 'no adapter snapshot (WebGPU unavailable)'
          : value === undefined
            ? `limit ${req.id} not reported`
            : ok
              ? `limit ${req.id}=${value} >= ${req.minLimit}`
              : `limit ${req.id}=${value} < required ${req.minLimit}`,
        limitValue: value,
      };
    }

    const def = CATALOG_BY_ID.get(req.id);
    if (def?.kind === 'watch' || def?.maturity === 'watch') {
      return {
        id: req.id,
        kind: 'watch',
        status: 'watch',
        usable: false,
        decision: req.required ? 'fail' : 'fallback',
        fallback,
        reason: 'draft / watch item: not a current requirement target',
      };
    }

    const present = webgpuAvailable && has(req.id);
    const res: CapabilityResolution = {
      id: req.id,
      kind: def?.kind ?? 'unknown',
      status: present ? 'available' : 'unavailable',
      usable: present,
      decision: present ? 'use' : req.required ? 'fail' : 'fallback',
      fallback: present ? null : fallback,
      reason: !webgpuAvailable
        ? 'no adapter snapshot (WebGPU unavailable)'
        : present
          ? `${req.id} reported by adapter`
          : `${req.id} not reported by adapter`,
    };
    if (req.usage !== undefined) res.precision = precisionFor(req.usage);
    return res;
  }

  function planDeviceRequest(reqs: readonly CapabilityRequirement[]): DeviceRequestPlan {
    const resolutions = reqs.map(resolve);
    const requiredFeatures: string[] = [];
    const wgslEnableDirectives: string[] = [];
    const missingRequired: string[] = [];
    reqs.forEach((req, i) => {
      const r = resolutions[i];
      if (r.decision === 'fail') missingRequired.push(req.id);
      if (!r.usable) return;
      const def = CATALOG_BY_ID.get(req.id);
      if (def?.kind === 'device-feature' && !requiredFeatures.includes(req.id)) {
        requiredFeatures.push(req.id);
      }
      if (!def && r.kind === 'unknown' && !requiredFeatures.includes(req.id)) {
        // カタログ未登録でも usable なのは adapter.features に現れた場合だけで、
        // それは device feature そのもの。計画から落とすと要求が成立しない。
        requiredFeatures.push(req.id);
      }
      if (req.id === 'shader-f16') {
        if (!wgslEnableDirectives.includes('enable f16;')) wgslEnableDirectives.push('enable f16;');
      }
    });
    return { requiredFeatures, wgslEnableDirectives, missingRequired, resolutions };
  }

  return {
    webgpuAvailable,
    isFallbackAdapter,
    has,
    limit: (name) => limits[name],
    resolve,
    resolveAll: (reqs) => reqs.map(resolve),
    precisionFor,
    precisionPolicyFor,
    planDeviceRequest,
  };
}
