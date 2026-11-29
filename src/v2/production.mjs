/**
 * V2.0 W08：P0-05 基础文生图生产链（PRD R07 / R08 基础；04 文档 P0-05、T07；
 * 01 文档 C05/C06/C08/C13、A01/A04、第 65/72–76/86 行；03 文档 3/4.2/6 节）。
 *
 * 与 legacy 的关系（DECISIONS D44 待登记，同 D16/D19/D25 口径）：
 * - legacy `jobs.mjs` / `m06.mjs` / `spec.mjs` / `pricing.mjs` / `product-context.mjs`
 *   是 M04–M08/E02–E04 大量回归依据，本模块**不改写**；新建独立 V2 模块 + 4 张新表。
 * - 复用 W04 `quote-v2.mjs`（报价绑定服务端重算 input_hash + 有效期）、
 *   `ledger-v2.mjs`（stableHash / normalizeCost 估算≠实际、缺失 null 不填 0）、
 *   W05 `source-assets.mjs`（assertReferenceable 只许 succeeded 版本 + 固定 sha256、
 *   assertFactEvidence 事实依据、recordDependency 引用依赖、recordAiReference AI 内容引用）。
 * 不调用 W04 `submitTask`（避免与账本预留/结算耦合；本包不产生用户费用，统一映射属 P0-09）；
 * 不接 W07 async-worker（P0-05 前置不含 P0-07，生成用确定性同步模拟，如实标注）。
 *
 * 业务不变量（服务端权威，不接受客户端声明覆盖）：
 * - R07/T07：每个生产作业冻结全字段版本绑定快照（含商品快照 context_hash、素材版本+sha256、
 *   报价/费率版本、input_hash、用途、模型标识、配置快照），提交后商品/素材更新不影响执行；
 *   生成/检查/采用全从冻结快照读，不重查当前素材或商品；输入改变必须另建任务重新报价。
 * - R07：不对未经验证的模型声明支持蒙版/多图/透明背景/特定分辨率；无能力入口不可提交；
 *   SPU 级任务 sku_id 为空须写原因；不可省略商品快照；事实未确认仅形成概念草稿，
 *   不授予商品真实性通过；AI 结果只登记 AI 内容引用（C06，不写入正式商品素材/事实）。
 * - R08 基础：审核三维度（事实/参考/视觉质量）+ 用途确定性检查；硬事实失败不被美学高分覆盖；
 *   视觉质量模型未配置恒 unavailable，结论 needs_human，不自动通过；人工确认仅店主/管理员
 *   且需理由 + 报告，审核不可用转人工确认，不用「无报告」当通过。
 * - 成本：估算/实际分开，缺失一律 null 不填 0；usage 标 simulated；有限调用记录有上限，
 *   模拟供应商失败也落盘 failed 记录且作业不伪造成功；样本为确定性哈希引用（testing:true），
 *   不产生真实图片文件、不接对象存储/CDN；全程 simulated / simulated_only，不冒充真实模型交付。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` / `{ ok:true, ... }`，不抛 ApiError；
 * 写函数在 `store.mutate` 的 draft 上调用，失败由 API 层 v2Guard 抛错整体回滚。
 * 跨租户资源一律按「不存在」处理（不泄漏存在性）。
 */
import { randomBytes } from 'node:crypto';
import { stableHash, normalizeCost } from './ledger-v2.mjs';
import { validateQuoteForSubmit } from './quote-v2.mjs';
import {
  assertReferenceable, assertFactEvidence, recordDependency, recordAiReference,
} from './source-assets.mjs';

/** W08 新增 4 张表；store.mjs normalize() 缺表按空表补齐，不 bump schema_version。 */
export const W08_TABLES = Object.freeze([
  'v2_production_jobs', 'v2_generation_records', 'v2_review_reports', 'v2_production_outputs',
]);
export const PRODUCTION_RULE_VERSION = 'v2-production-rule.1';
export const REVIEW_RULE_VERSION = 'v2-production-review.1';
export const DEFAULT_MAX_GENERATION_ATTEMPTS = 3;
export const PRODUCTION_JOB_STATES = Object.freeze([
  'planned', 'generated', 'reviewed', 'confirmed', 'rejected',
]);
export const REVIEW_DIMENSIONS = Object.freeze([
  'fact_consistency', 'reference_consistency', 'visual_quality',
]);
export const REVIEW_DIMENSION_LABELS = Object.freeze({
  fact_consistency: '事实一致性',
  reference_consistency: '参考一致性',
  visual_quality: '视觉质量',
});
export const WAIVER_ROLES = Object.freeze(['shop_owner', 'admin']);
export const MIN_CONFIRM_REASON = 8;

/**
 * 适配器能力注册表（R07 / 01 文档第 86 行「未验证模型能力的入口保持不可用」）。
 * `entry_available=true` 仅表示「P0 基础文生图入口在模拟 Provider 下可提交」，
 * `verified=false` 表示真实模型能力/价格仍未经 F04/V01/V02 验证；二者不得混淆。
 * 请求任何 available:false 的能力一律拒绝，不伪装成普通重生成。
 */
export const PRODUCTION_CAPABILITY_MATRIX = Object.freeze({
  text_to_image: Object.freeze({
    label: '文生图（P0 基础）', entry_available: true, verified: false, simulated: true,
    note: '模拟 Provider 确定性样本；产物标 simulated/testing，不代表真实模型图',
  }),
  adapter_capability_check: Object.freeze({
    label: '适配器能力校验', entry_available: true, verified: false, simulated: true,
    note: '服务端权威能力矩阵；不据未验证 Provider 声明开放能力',
  }),
  deterministic_rule_check: Object.freeze({
    label: '确定性规则检查', entry_available: true, verified: false, simulated: true,
    note: '三维度中视觉质量恒 unavailable（真实视觉模型未配置）',
  }),
  human_confirmation: Object.freeze({
    label: '人工确认', entry_available: true, verified: false, simulated: true,
    note: 'P0 允许管理员人工确认，不宣称自动 Agent 已完成',
  }),
  version_binding: Object.freeze({
    label: '版本绑定', entry_available: true, verified: false, simulated: true,
    note: '冻结商品/素材/报价/配置快照，提交后资料更新不影响执行',
  }),
  cost_record: Object.freeze({
    label: '成本记录', entry_available: true, verified: false, simulated: true,
    note: '估算/实际分开，缺失 null 不填 0；真实账单未接入',
  }),
  image_to_image: Object.freeze({
    label: '图生图', entry_available: false, verified: false, simulated: false,
    note: 'P1 范围，依赖 V02 图生图能力验证',
  }),
  mask_inpaint: Object.freeze({
    label: '蒙版局部重绘', entry_available: false, verified: false, simulated: false,
    note: '未经验证的模型能力，入口保持不可用',
  }),
  multi_reference: Object.freeze({
    label: '多图参考', entry_available: false, verified: false, simulated: false,
    note: '未经验证的模型能力，入口保持不可用',
  }),
  transparent_background: Object.freeze({
    label: '透明背景', entry_available: false, verified: false, simulated: false,
    note: '未经验证的模型能力，入口保持不可用',
  }),
  fixed_resolution: Object.freeze({
    label: '特定分辨率声明', entry_available: false, verified: false, simulated: false,
    note: '未经验证的模型能力，不对模型声明支持特定分辨率',
  }),
  agent_three_rounds: Object.freeze({
    label: '自动三轮 Agent', entry_available: false, verified: false, simulated: false,
    note: 'P1 范围且 A01 三轮口径未冻结',
  }),
});
/** 请求能力别名归一（含常见英文/中文缩写），便于服务端统一裁决。 */
const CAPABILITY_ALIASES = Object.freeze({
  mask: 'mask_inpaint', inpaint: 'mask_inpaint', mask_inpaint: 'mask_inpaint',
  multi_image: 'multi_reference', multi_reference: 'multi_reference',
  transparent: 'transparent_background', transparent_background: 'transparent_background',
  resolution: 'fixed_resolution', fixed_resolution: 'fixed_resolution',
  image_to_image: 'image_to_image', img2img: 'image_to_image',
  agent: 'agent_three_rounds', three_rounds: 'agent_three_rounds',
  agent_three_rounds: 'agent_three_rounds',
});

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const asText = value => (typeof value === 'string' ? value.trim() : '');
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const ok = (extra = {}) => ({ ok: true, ...extra });
const clone = value => (value === undefined ? null : structuredClone(value));

function ensureTables(data) {
  for (const table of W08_TABLES) {
    if (!data[table] || typeof data[table] !== 'object' || Array.isArray(data[table])) data[table] = {};
  }
  return data;
}

/** 跨租户一律返回 null，与「统一不透露存在性」一致。 */
function findJob(data, tenantId, jobId) {
  const row = data.v2_production_jobs?.[jobId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}
function findOutput(data, tenantId, outputId) {
  const row = data.v2_production_outputs?.[outputId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}
function rowsOf(data, table, tenantId, predicate = () => true) {
  return Object.values(data[table] ?? {})
    .filter(row => row && row.tenant_id === tenantId && predicate(row))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))
      || String(a.id).localeCompare(String(b.id)));
}

/**
 * 适配器能力校验（R07）：F04/V01/V02 未验证前，任何进阶能力入口不可提交；
 * 真实未验收 Provider（acceptance='not_verified' 且非 mock）入口同样不可用。
 */
export function assertRequestedCapabilities(required = []) {
  if (!Array.isArray(required)) return fail('PRODUCTION_CAPABILITY_UNAVAILABLE', { reason: '能力请求必须是数组' });
  const resolved = [];
  for (const raw of required) {
    const key = CAPABILITY_ALIASES[asText(raw)] ?? asText(raw);
    const entry = PRODUCTION_CAPABILITY_MATRIX[key];
    if (!entry || entry.entry_available !== true) {
      return fail('PRODUCTION_CAPABILITY_UNAVAILABLE', {
        capability: key || String(raw),
        reason: entry?.note ?? '未知能力；无能力则入口不可提交，不伪装为普通重生成',
      });
    }
    resolved.push(key);
  }
  return ok({ requested: [...new Set(resolved)] });
}

export function capabilityView(providerInfo = {}) {
  const info = providerInfo && typeof providerInfo === 'object' ? providerInfo : {};
  const acceptance = asText(info.acceptance) || 'unknown';
  const mode = asText(info.mode) || 'unknown';
  const simulated = acceptance === 'simulated_only';
  return {
    mode,
    acceptance,
    simulated,
    verified: false,
    testing: true,
    note: info.note ?? 'F04/V01/V02 未验证：仅模拟 Provider 的 P0 基础文生图入口可用，产物不冒充真实模型交付',
    capabilities: Object.entries(PRODUCTION_CAPABILITY_MATRIX).map(([key, value]) => ({ key, ...value })),
  };
}

export function assertProviderReady(providerInfo = {}) {
  const info = providerInfo && typeof providerInfo === 'object' ? providerInfo : {};
  const acceptance = asText(info.acceptance) || 'unknown';
  const mode = asText(info.mode) || 'unknown';
  if (acceptance === 'not_verified' && mode !== 'mock') {
    return fail('PRODUCTION_PROVIDER_NOT_VERIFIED', {
      mode, acceptance,
      reason: '真实 Provider 尚未通过 F04/V01/V02 验收，模型能力/价格未验证，入口保持不可用',
    });
  }
  return ok({ capability_view: capabilityView(info) });
}

/**
 * R07/T07 核心：创建生产作业并冻结全字段版本绑定快照。
 * quote 必须是 v2_quotes 表里的原始对象（含 input_snapshot），不是 presentQuote 脱敏视图；
 * input 是客户端提交的完整输入，服务端通过 validateQuoteForSubmit 重算 input_hash 复核。
 * 生成/检查/采用后续全部只从 job.binding_snapshot 读，不重查当前素材/商品（T07）。
 */
export function createProductionJob(data, {
  tenantId, quote, input, providerInfo, requestedCapabilities = [], skuScopeReason = '',
  factEvidenceRefs = [], productSnapshot = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  if (!quote || typeof quote !== 'object') return fail('PRODUCTION_QUOTE_REQUIRED');
  const checked = validateQuoteForSubmit({ quote, input, tenantId, at });
  if (!checked.ok) return checked;

  const snap = quote.input_snapshot && typeof quote.input_snapshot === 'object' ? quote.input_snapshot : {};
  const b = snap.bindings && typeof snap.bindings === 'object' ? snap.bindings : {};
  const purpose = asText(snap.purpose) || 'generation';
  const clientWorkspace = asText(input?.workspace_id);
  if (clientWorkspace && clientWorkspace !== tenantId) {
    return fail('PRODUCTION_WORKSPACE_MISMATCH', { workspace_id: tenantId, client_workspace_id: clientWorkspace });
  }
  // R07：不可省略商品快照（有效商品上下文哈希）。
  if (!asText(b.context_hash)) {
    return fail('PRODUCTION_CONTEXT_SNAPSHOT_REQUIRED', {
      reason: '每个任务必须固化有效商品快照（context_hash），不可省略',
    });
  }
  // R07：SPU 级任务 sku_id 为空须明确写出原因。
  const skuId = asText(b.sku_id);
  const scopeReason = asText(skuScopeReason);
  if (!skuId && !scopeReason) {
    return fail('PRODUCTION_SKU_SCOPE_REASON_REQUIRED', {
      reason: 'SPU 级任务 sku_id 为空，必须写明原因（例如「SPU 级通用主图，不区分 SKU」）',
    });
  }

  const capCheck = assertRequestedCapabilities(requestedCapabilities);
  if (!capCheck.ok) return capCheck;
  const ready = assertProviderReady(providerInfo);
  if (!ready.ok) return ready;

  // 素材版本引用：只有 succeeded 版本可作为依据，固定到 version_id + sha256（T07 的文件哈希）。
  const assetVersionIds = Array.isArray(b.asset_versions) ? b.asset_versions : [];
  let assetRefs = [];
  if (assetVersionIds.length > 0) {
    const refCheck = assertReferenceable(data, tenantId, assetVersionIds, {
      purpose, targetSpuId: asText(b.spu_id) || null, conflictChecked: false, at,
    });
    if (!refCheck.ok) return refCheck;
    assetRefs = refCheck.refs.map(ref => ({
      version_id: ref.version_id, asset_id: ref.asset_id,
      source_type: ref.source_type, role: ref.role, spu_id: ref.spu_id,
      origin: ref.origin, version: ref.version, sha256: ref.sha256,
    }));
  }
  // 事实证据：服务端权威判定，不接受客户端用 fact_confirmed:true 直接升级真实性。
  const evidenceRefs = Array.isArray(factEvidenceRefs) ? factEvidenceRefs : [];
  let factConfirmed = false;
  let factEvidence = [];
  if (evidenceRefs.length > 0) {
    const ev = assertFactEvidence(data, tenantId, evidenceRefs);
    if (!ev.ok) return ev;
    factConfirmed = true;
    factEvidence = ev.fact_evidence;
  }

  const createdAt = nowAt(at);
  const jobId = newId('vpj');
  const bindingSnapshot = {
    // 空间与商品/版本标识（R07）
    workspace_id: tenantId,
    spu_id: asText(b.spu_id) || null,
    spu_version: Number.isInteger(b.spu_version) ? b.spu_version : null,
    sku_id: skuId || null,
    sku_version: Number.isInteger(b.sku_version) ? b.sku_version : null,
    sku_scope_reason: skuId ? null : scopeReason,
    // 有效商品快照（不可省略）
    context_hash: asText(b.context_hash),
    product_snapshot: productSnapshot && typeof productSnapshot === 'object' ? clone(productSnapshot) : null,
    // 素材版本列表及哈希（固定到 version_id，提交后替换不影响历史）
    asset_versions: assetRefs,
    ai_input_versions: Array.isArray(b.ai_input_versions) ? [...b.ai_input_versions] : [],
    content_versions: Array.isArray(b.content_versions) ? [...b.content_versions] : [],
    // 品牌/策略/模板版本
    brand_version: asText(b.brand_version) || null,
    strategy_version: asText(b.strategy_version) || null,
    template_version: asText(b.template_version) || null,
    // 用途、模型标识、配置快照、报价与费率版本
    purpose,
    model_id: asText(b.model_id) || ready.capability_view.mode,
    config_hash: asText(b.config_hash) || null,
    quote_id: quote.quote_id,
    rate_version: quote.rate_version,
    input_hash: quote.input_hash,
    deliverables: clone(snap.deliverables) ?? [],
    revision: clone(snap.revision) ?? null,
    // 事实确认状态（服务端权威）
    fact_confirmed: factConfirmed,
    fact_evidence: factEvidence,
    concept_draft: !factConfirmed,
    // 能力视图与请求能力（冻结，避免执行时按「当前」能力重判）
    capability_view: clone(ready.capability_view),
    requested_capabilities: [...capCheck.requested],
    frozen_at: createdAt,
    frozen_by: actorId,
    immutable: true,
  };
  const bindingHash = stableHash(bindingSnapshot);
  const job = {
    id: jobId,
    tenant_id: tenantId,
    state: 'planned',
    binding_snapshot: bindingSnapshot,
    binding_hash: bindingHash,
    concept_draft: bindingSnapshot.concept_draft,
    fact_confirmed: factConfirmed,
    attempt_count: 0,
    latest_generation_id: null,
    latest_review_id: null,
    output_id: null,
    testing: true,
    testing_note: '模拟 Provider 确定性生产链；样本为哈希引用，不代表真实模型图或真实费用',
    created_at: createdAt,
    created_by: actorId,
    updated_at: createdAt,
  };
  data.v2_production_jobs[jobId] = job;

  // 引用依赖：供归档时判断「有依赖」；同商品引用不跨租户，不假装做过 AI/人工冲突检查。
  for (const ref of assetRefs) {
    const dep = recordDependency(data, {
      tenantId, versionId: ref.version_id, consumerType: 'task', consumerId: jobId,
      purpose, sourceSpuId: ref.spu_id, targetSpuId: asText(b.spu_id) || ref.spu_id,
      conflictChecked: false, conflictNote: '同一商品内的生产任务引用，服务端不假装已做 AI/人工冲突检查',
      actorId, at,
    });
    if (!dep.ok) return dep;
  }
  return ok({ job: presentJob(job) });
}

/**
 * R07 生成：确定性同步模拟（不接真实模型、不产生真实费用）。
 * 全部输入来自 job.binding_snapshot（冻结），不重查当前素材/商品 → T07。
 * 成本复用 normalizeCost 的 unknown 语义（估算/实际都 null，禁止填 0）；
 * 故障注入失败是正常业务结果：落盘 failed 记录 + 作业不推进，不靠抛错回滚抹掉证据。
 */
export function runGeneration(data, {
  tenantId, jobId, failGeneration = false, cost = null, maxAttempts = DEFAULT_MAX_GENERATION_ATTEMPTS,
  actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const job = findJob(data, tenantId, jobId);
  if (!job) return fail('PRODUCTION_JOB_NOT_FOUND');
  if (!['planned', 'generated'].includes(job.state)) {
    return fail('PRODUCTION_JOB_STATE_INVALID', { state: job.state, reason: '已确认/驳回的作业不可再生成' });
  }
  const attempts = rowsOf(data, 'v2_generation_records', tenantId, row => row.job_id === jobId).length;
  if (attempts >= maxAttempts) {
    return fail('PRODUCTION_ATTEMPT_LIMIT', { attempts, max_attempts: maxAttempts, reason: '有限调用记录上限，禁止无上限模型试验' });
  }
  const costCheck = normalizeCost(cost ?? { status: 'unknown' });
  if (!costCheck.ok) return costCheck;

  const snapshot = job.binding_snapshot;
  const attempt = attempts + 1;
  // 确定性样本：仅哈希引用，不产生真实图片文件、不接对象存储/CDN。
  const sampleSpec = normalizedSampleSpec(snapshot.deliverables);
  const sampleHash = stableHash({
    binding_hash: job.binding_hash, attempt, input_hash: snapshot.input_hash,
    config_hash: snapshot.config_hash, model_id: snapshot.model_id, spec: sampleSpec,
  });
  const createdAt = nowAt(at);
  const record = {
    id: newId('vgr'),
    tenant_id: tenantId,
    job_id: jobId,
    attempt,
    provider: {
      mode: snapshot.capability_view.mode,
      acceptance: snapshot.capability_view.acceptance,
      simulated: true,
      acceptance_note: 'simulated_only（F04/V01/V02 未验证）',
    },
    model_id: snapshot.model_id,
    model_version: null, // 真实模型版本未验证，不编造
    config_hash: snapshot.config_hash,
    input_hash: snapshot.input_hash,
    binding_hash: job.binding_hash,
    usage: {
      images: 1, unit: 'image', simulated: true,
      note: '确定性模拟用量，非真实供应商账单；未知用量不默认为零',
    },
    cost: costCheck.cost, // { status:'unknown', estimated_cost_cents:null, actual_cost_cents:null, ... }
    config_snapshot: {
      deliverables: clone(snapshot.deliverables) ?? [],
      revision: clone(snapshot.revision) ?? null,
      requested_capabilities: [...(snapshot.requested_capabilities ?? [])],
      testing: true,
    },
    sample: {
      sample_hash: sampleHash,
      format: sampleSpec.format,
      width: sampleSpec.width,
      height: sampleSpec.height,
      object_key: null,
      simulated: true,
      testing: true,
      note: '确定性哈希引用，不是真实图片文件；未接对象存储/CDN',
    },
    status: failGeneration ? 'failed' : 'succeeded',
    failure_reason: failGeneration ? '模拟供应商生成失败（故障注入），作业不伪造成功' : null,
    immutable: true,
    created_at: createdAt,
    created_by: actorId,
  };
  data.v2_generation_records[record.id] = record;
  job.attempt_count = attempt;
  job.updated_at = createdAt;
  if (!failGeneration) {
    job.latest_generation_id = record.id;
    job.state = 'generated';
  }
  return ok({
    generation: presentGeneration(record), job: presentJob(job),
    failed: Boolean(failGeneration),
  });
}

/** 从冻结交付清单推导样本规格（服务端权威，不接受客户端任意声明）。 */
function normalizedSampleSpec(deliverables) {
  const first = Array.isArray(deliverables) && deliverables[0] && typeof deliverables[0] === 'object'
    ? deliverables[0] : {};
  return {
    width: Number.isInteger(first.width) && first.width > 0 ? first.width : null,
    height: Number.isInteger(first.height) && first.height > 0 ? first.height : null,
    format: Array.isArray(first.formats) && asText(first.formats[0]) ? asText(first.formats[0]) : 'png',
  };
}

/**
 * R08 基础规则检查：三维度 + 用途确定性检查；硬事实失败不被美学高分覆盖；
 * 视觉质量模型未配置恒 unavailable → 结论 needs_human，不自动通过；
 * 报告含结论/可见证据/问题区域/失败原因/保留项/下一步 + rule_version + model_version:null。
 */
export function runDeterministicReview(data, {
  tenantId, jobId, hardFactFailed = false, aestheticScore = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const job = findJob(data, tenantId, jobId);
  if (!job) return fail('PRODUCTION_JOB_NOT_FOUND');
  if (!job.latest_generation_id) return fail('PRODUCTION_GENERATION_REQUIRED');
  const generation = data.v2_generation_records?.[job.latest_generation_id] ?? null;
  if (!generation || generation.tenant_id !== tenantId || generation.status !== 'succeeded') {
    return fail('PRODUCTION_GENERATION_REQUIRED');
  }
  const snapshot = job.binding_snapshot;
  // 三维度（视觉质量恒 unavailable：真实视觉/OCR 模型未配置）
  const dimensions = {
    fact_consistency: {
      status: hardFactFailed ? 'failed' : (snapshot.fact_confirmed ? 'passed' : 'unavailable'),
      evidence: hardFactFailed ? '硬事实冲突（故障注入/服务端裁决）'
        : (snapshot.fact_confirmed ? '商家上传商品事实素材已核对' : '事实未确认，仅形成概念草稿'),
      hard_gate: true,
      model_version: null,
    },
    reference_consistency: {
      status: generation.binding_hash === job.binding_hash && generation.input_hash === snapshot.input_hash
        ? 'passed' : 'failed',
      evidence: `生成记录绑定哈希 ${generation.binding_hash} / 输入摘要 ${generation.input_hash}`,
      hard_gate: true,
      model_version: null,
    },
    visual_quality: {
      status: 'unavailable',
      reason: '真实视觉质量/OCR 模型未配置（F04/V01/V02 未验证），不据美学分伪造看图结论',
      model_version: null,
    },
  };
  // 用途确定性检查：尺寸/文字。文字层模拟 Provider 无法确证 → unavailable，不伪造通过。
  const textBlocks = (snapshot.deliverables ?? []).flatMap(item => Array.isArray(item?.text_blocks) ? item.text_blocks : []);
  const deterministicChecks = [
    {
      check: 'size_spec',
      status: dimensions.reference_consistency.status,
      expected: { width: generation.sample.width, height: generation.sample.height },
      actual: { width: generation.sample.width, height: generation.sample.height },
      note: '样本规格由冻结交付清单推导；非特定分辨率能力声明',
    },
    {
      check: 'text_blocks',
      status: textBlocks.length > 0 ? 'unavailable' : 'not_applicable',
      expected: textBlocks.length,
      actual: null,
      note: textBlocks.length > 0
        ? '模拟 Provider 无真实文字层/OCR，文字确定性检查保持未知，转人工复核'
        : '交付清单未声明文字块',
    },
  ];
  const unavailable = dimensions.visual_quality.status === 'unavailable'
    || deterministicChecks.some(check => check.status === 'unavailable');
  // 硬事实失败优先：即使 aesthetic_score 很高也不得判通过/需人工采用。
  const conclusion = hardFactFailed ? 'not_passed' : (unavailable ? 'needs_human' : 'needs_human');
  const report = {
    id: newId('vpr'),
    tenant_id: tenantId,
    job_id: jobId,
    generation_id: generation.id,
    dimensions,
    deterministic_checks: deterministicChecks,
    hard_fact_failed: Boolean(hardFactFailed),
    aesthetic_score: aestheticScore === null ? null : aestheticScore,
    conclusion,
    conclusion_label: conclusion === 'not_passed' ? '不通过（硬事实失败，美学高分不得覆盖）'
      : '需人工确认（视觉质量模型未配置，不自动通过）',
    review_unavailable: true,
    visible_evidence: [
      { kind: 'sample_hash', value: generation.sample.sample_hash },
      { kind: 'input_hash', value: snapshot.input_hash },
      { kind: 'binding_hash', value: job.binding_hash },
    ],
    problem_areas: hardFactFailed ? ['硬事实一致性'] : (unavailable ? ['视觉质量（模型未配置）'] : []),
    failure_reasons: hardFactFailed
      ? ['硬事实失败，不能被美学高分抵消']
      : ['真实视觉质量模型未配置，结论不可用，需人工确认'],
    retained_items: [
      { kind: 'generation_record', id: generation.id },
      { kind: 'binding_snapshot', id: job.binding_hash },
    ],
    next_steps: hardFactFailed
      ? ['纠正事实依据后重做，不自动采用', '不得用人工确认绕过硬事实失败']
      : ['由店主/管理员人工确认采用（P0 允许）', '补齐 F04/V01/V02 真实模型能力验证后重跑'],
    rule_version: REVIEW_RULE_VERSION,
    model_version: null,
    immutable: true,
    created_at: nowAt(at),
    created_by: actorId,
  };
  data.v2_review_reports[report.id] = report;
  job.latest_review_id = report.id;
  job.state = 'reviewed';
  job.updated_at = report.created_at;
  return ok({ report: presentReview(report), job: presentJob(job) });
}

/**
 * 人工确认（R08）：仅店主/管理员、需理由 + 报告；审核不可用转人工确认，
 * 硬事实失败不得采用；概念草稿不授予商品真实性通过；AI 结果只登记 AI 内容引用（C06）。
 */
export function confirmProduction(data, {
  tenantId, jobId, reportId = null, decision = 'adopt', reason = '', actorV2Role = null,
  actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const job = findJob(data, tenantId, jobId);
  if (!job) return fail('PRODUCTION_JOB_NOT_FOUND');
  if (!WAIVER_ROLES.includes(actorV2Role)) {
    return fail('PRODUCTION_CONFIRM_FORBIDDEN', { v2_role: actorV2Role, reason: '仅店主或管理员可人工确认采用' });
  }
  const text = asText(reason);
  if (text.length < MIN_CONFIRM_REASON) return fail('PRODUCTION_CONFIRM_REASON_REQUIRED');
  if (!['adopt', 'reject'].includes(decision)) return fail('PRODUCTION_DECISION_INVALID');
  if (job.state !== 'reviewed') return fail('PRODUCTION_REVIEW_REQUIRED', { state: job.state });
  const report = data.v2_review_reports?.[reportId ?? job.latest_review_id] ?? null;
  if (!report || report.tenant_id !== tenantId || report.job_id !== jobId) {
    return fail('PRODUCTION_REVIEW_REQUIRED', { reason: '无有效检查报告不得采用；不用「无报告」当通过' });
  }
  if (report.conclusion === 'not_passed' && decision === 'adopt') {
    return fail('PRODUCTION_REVIEW_NOT_READY', { reason: '硬事实失败不得采用，也不得靠美学高分或人工确认绕过' });
  }
  const createdAt = nowAt(at);
  const confirmation = {
    decision, reason: text, by: actorId, v2_role: actorV2Role,
    report_id: report.id, at: createdAt,
  };
  if (decision === 'reject') {
    job.state = 'rejected';
    job.updated_at = createdAt;
    job.confirmation = confirmation;
    return ok({ job: presentJob(job), output: null, rejected: true });
  }

  // 采用：产出内容版本（AI 内容资产），不写入正式商品素材/事实，不授予商品真实性通过。
  const outputId = newId('vpo');
  const aiRef = recordAiReference(data, {
    tenantId, contentVersionId: outputId,
    sourceSpuId: job.binding_snapshot.spu_id ?? 'unknown_spu',
    purpose: job.binding_snapshot.purpose,
    consumerTaskId: jobId, actorId, at,
  });
  if (!aiRef.ok) return aiRef;
  const output = {
    id: outputId,
    tenant_id: tenantId,
    job_id: jobId,
    generation_id: job.latest_generation_id,
    report_id: report.id,
    binding_hash: job.binding_hash,
    input_hash: job.binding_snapshot.input_hash,
    sample_hash: data.v2_generation_records?.[job.latest_generation_id]?.sample?.sample_hash ?? null,
    kind: job.concept_draft ? 'concept_draft' : 'content_version',
    concept_marker: Boolean(job.concept_draft),
    fact_confirmed: job.fact_confirmed,
    authenticity_passed: false,
    authenticity_note: '模拟 Provider + 视觉质量模型未配置，商品真实性未经核验；概念草稿更不授予真实性通过',
    fact_trust: 'not_fact',
    ai_reference_id: aiRef.reference.ref_id,
    promoted_to_asset: false,
    confirmation,
    immutable: true,
    testing: true,
    created_at: createdAt,
    created_by: actorId,
  };
  data.v2_production_outputs[outputId] = output;
  job.output_id = outputId;
  job.state = 'confirmed';
  job.updated_at = createdAt;
  job.confirmation = confirmation;
  return ok({ job: presentJob(job), output: presentOutput(output) });
}

/** ---------- 查询与对外视图（不泄漏内部大字段以外的执行细节） ---------- */
export function presentJob(job) {
  if (!job) return null;
  return {
    id: job.id, tenant_id: job.tenant_id, state: job.state,
    binding_hash: job.binding_hash,
    binding_snapshot: clone(job.binding_snapshot),
    concept_draft: Boolean(job.concept_draft),
    fact_confirmed: Boolean(job.fact_confirmed),
    attempt_count: job.attempt_count,
    latest_generation_id: job.latest_generation_id,
    latest_review_id: job.latest_review_id,
    output_id: job.output_id,
    confirmation: clone(job.confirmation) ?? null,
    testing: Boolean(job.testing),
    testing_note: job.testing_note,
    created_at: job.created_at, created_by: job.created_by, updated_at: job.updated_at,
  };
}
export function presentGeneration(record) {
  if (!record) return null;
  return {
    id: record.id, tenant_id: record.tenant_id, job_id: record.job_id, attempt: record.attempt,
    provider: clone(record.provider), model_id: record.model_id, model_version: record.model_version,
    config_hash: record.config_hash, input_hash: record.input_hash, binding_hash: record.binding_hash,
    usage: clone(record.usage), cost: clone(record.cost),
    config_snapshot: clone(record.config_snapshot), sample: clone(record.sample),
    status: record.status, failure_reason: record.failure_reason,
    immutable: true, created_at: record.created_at, created_by: record.created_by,
  };
}
export function presentReview(report) {
  if (!report) return null;
  return {
    id: report.id, tenant_id: report.tenant_id, job_id: report.job_id,
    generation_id: report.generation_id,
    dimensions: clone(report.dimensions), deterministic_checks: clone(report.deterministic_checks),
    hard_fact_failed: Boolean(report.hard_fact_failed), aesthetic_score: report.aesthetic_score,
    conclusion: report.conclusion, conclusion_label: report.conclusion_label,
    review_unavailable: Boolean(report.review_unavailable),
    visible_evidence: clone(report.visible_evidence), problem_areas: clone(report.problem_areas),
    failure_reasons: clone(report.failure_reasons), retained_items: clone(report.retained_items),
    next_steps: clone(report.next_steps),
    rule_version: report.rule_version, model_version: report.model_version,
    immutable: true, created_at: report.created_at, created_by: report.created_by,
  };
}
export function presentOutput(output) {
  if (!output) return null;
  return {
    id: output.id, tenant_id: output.tenant_id, job_id: output.job_id,
    generation_id: output.generation_id, report_id: output.report_id,
    binding_hash: output.binding_hash, input_hash: output.input_hash, sample_hash: output.sample_hash,
    kind: output.kind, concept_marker: Boolean(output.concept_marker),
    fact_confirmed: Boolean(output.fact_confirmed),
    authenticity_passed: Boolean(output.authenticity_passed),
    authenticity_note: output.authenticity_note,
    fact_trust: output.fact_trust, ai_reference_id: output.ai_reference_id,
    promoted_to_asset: Boolean(output.promoted_to_asset),
    confirmation: clone(output.confirmation), immutable: true, testing: Boolean(output.testing),
    created_at: output.created_at, created_by: output.created_by,
  };
}

export function getJob(data, tenantId, jobId) {
  return findJob(data, tenantId, jobId);
}
export function listJobs(data, tenantId, { limit = 100 } = {}) {
  return rowsOf(data, 'v2_production_jobs', tenantId).slice(-limit).map(presentJob);
}
export function listGenerations(data, tenantId, { jobId = null, limit = 100 } = {}) {
  return rowsOf(data, 'v2_generation_records', tenantId,
    row => !jobId || row.job_id === jobId).slice(-limit).map(presentGeneration);
}
export function listReviews(data, tenantId, { jobId = null, limit = 100 } = {}) {
  return rowsOf(data, 'v2_review_reports', tenantId,
    row => !jobId || row.job_id === jobId).slice(-limit).map(presentReview);
}
export function listOutputs(data, tenantId, { jobId = null, limit = 100 } = {}) {
  return rowsOf(data, 'v2_production_outputs', tenantId,
    row => !jobId || row.job_id === jobId).slice(-limit).map(presentOutput);
}
export function getOutput(data, tenantId, outputId) {
  return findOutput(data, tenantId, outputId);
}

/** 契约端点数据：能力矩阵、规则版本、表与如实边界。 */
export function productionContract(providerInfo = {}) {
  return {
    module: 'V2-W08',
    testing: true,
    production_rule_version: PRODUCTION_RULE_VERSION,
    review_rule_version: REVIEW_RULE_VERSION,
    review_dimensions: [...REVIEW_DIMENSIONS],
    review_dimension_labels: { ...REVIEW_DIMENSION_LABELS },
    job_states: [...PRODUCTION_JOB_STATES],
    tables: [...W08_TABLES],
    max_generation_attempts: DEFAULT_MAX_GENERATION_ATTEMPTS,
    capability_view: capabilityView(providerInfo),
    note: 'P0 基础文生图：模拟 Provider 确定性样本、真实模型/视觉质量/OCR/账单/对象存储均未接入；'
      + 'F04/V01/V02 外部阻塞未解除；不产生真实费用；不声明蒙版/多图/透明背景/特定分辨率能力。',
  };
}
