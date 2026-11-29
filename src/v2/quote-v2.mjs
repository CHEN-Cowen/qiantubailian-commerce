/**
 * V2.0 W04：报价绑定输入摘要与有效期（PRD R11；03 文档 4.1；P0-04）。
 *
 * 与 legacy `src/pricing.mjs` 的关系（DECISIONS D19/X15）：
 * - legacy 报价绑定的是 CommerceSpec 冻结快照（spec_ref），服务 M05 已验证回归；本模块**不改写它**。
 * - 本模块按 R11 绑定「服务端重新计算的输入摘要 input_hash」+ 费率版本 + 有效期，
 *   输入改变必须重新报价（QUOTE_INPUT_MISMATCH / QUOTE_EXPIRED）。
 *
 * 费率口径（D09/D20）：本模块所有额度是**内部演示点数/次数**，不是真实货币、
 * 不是可购买套餐、不承诺任何模型真实价格或能力。V03/V08 冻结前不得上架猜测套餐。
 * 点数与次数按各自整数单位；金额（若有）用整数分。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` / `{ ok:true, ... }`，不抛 ApiError。
 */
import { randomBytes } from 'node:crypto';
import { stableHash } from './ledger-v2.mjs';

/** 内部演示费率版本：只用于确定性测试，不代表任何供应商真实价格。 */
export const V2_RATE_VERSION = 'v2-demo-rate.1';
export const DEFAULT_QUOTE_TTL_MS = 15 * 60 * 1000;
export const MIN_QUOTE_TTL_MS = 1000;
export const DEFAULT_MAX_BUSINESS_ROUNDS = 3;

/** 内部演示：按交付项类型给基础创作点。明确为演示值，不移植 V1 价格。 */
const DEMO_BASE_POINTS = Object.freeze({
  main_image: 4,
  selling_point: 4,
  scene_image: 5,
  detail_image: 3,
  ad_vertical: 5,
  ad_horizontal: 5,
});
const DEMO_FALLBACK_POINTS = 6;
const DEMO_PER_TEXT_BLOCK = 1;
const DEMO_PER_EXTRA_COPY = 3;

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();

const asText = value => (typeof value === 'string' ? value.trim() : '');
const asInt = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);

/**
 * 规范化报价输入：只保留影响「依据绑定」与「费用」的结构，剔除执行细节与未知字段，
 * 数组排序、键顺序固定，保证同一业务输入得到稳定 input_hash（服务端重算，不信客户端摘要）。
 * 输入摘要包含 R07 要求的版本绑定（商品/素材/内容/AI 输入/品牌等），提交后资料更新不影响执行。
 */
export function normalizeQuoteInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'QUOTE_INPUT_INVALID', reason: '输入必须是对象' };
  }
  const deliverables = Array.isArray(input.deliverables) ? input.deliverables : [];
  if (deliverables.length === 0) {
    return { ok: false, code: 'QUOTE_INPUT_INVALID', reason: '交付清单不能为空' };
  }
  const normalizedDeliverables = deliverables.map((item, index) => {
    if (!item || typeof item !== 'object') return null;
    const id = asText(item.id) || `item_${index + 1}`;
    return {
      id,
      type: asText(item.type) || 'main_image',
      count: asInt(item.count, 1),
      width: Number.isInteger(item.width) ? item.width : null,
      height: Number.isInteger(item.height) ? item.height : null,
      ratio: asText(item.ratio) || null,
      formats: Array.isArray(item.formats) ? item.formats.map(asText).filter(Boolean).sort() : [],
      text_blocks: Array.isArray(item.text_blocks)
        ? item.text_blocks.map(asText).filter(Boolean).sort() : [],
    };
  });
  if (normalizedDeliverables.some(item => item === null)) {
    return { ok: false, code: 'QUOTE_INPUT_INVALID', reason: '交付项必须是对象' };
  }
  normalizedDeliverables.sort((a, b) => a.id.localeCompare(b.id));

  // 高清下载权益：按「内容版本 + 规格」列项，同版本同规格重复不重扣由交付层判定。
  const hdDownloads = Array.isArray(input.hd_downloads) ? input.hd_downloads.map((item, index) => {
    if (!item || typeof item !== 'object') return null;
    return {
      content_version_id: asText(item.content_version_id) || `cv_${index + 1}`,
      spec: {
        width: Number.isInteger(item.spec?.width) ? item.spec.width : null,
        height: Number.isInteger(item.spec?.height) ? item.spec.height : null,
        format: asText(item.spec?.format) || 'png',
      },
    };
  }) : [];
  if (hdDownloads.some(item => item === null)) {
    return { ok: false, code: 'QUOTE_INPUT_INVALID', reason: '高清项必须是对象' };
  }
  hdDownloads.sort((a, b) => a.content_version_id.localeCompare(b.content_version_id)
    || String(a.spec.width).localeCompare(String(b.spec.width)));

  const bindings = input.bindings && typeof input.bindings === 'object' ? input.bindings : {};
  const sortedRefs = value => Array.isArray(value)
    ? value.map(asText).filter(Boolean).sort() : [];
  const normalizedBindings = {
    workspace_id: asText(input.workspace_id) || null,
    spu_id: asText(bindings.spu_id) || null,
    spu_version: Number.isInteger(bindings.spu_version) ? bindings.spu_version : null,
    sku_id: asText(bindings.sku_id) || null,
    sku_version: Number.isInteger(bindings.sku_version) ? bindings.sku_version : null,
    context_hash: asText(bindings.context_hash) || null,
    asset_versions: sortedRefs(bindings.asset_versions),
    content_versions: sortedRefs(bindings.content_versions),
    ai_input_versions: sortedRefs(bindings.ai_input_versions),
    brand_version: asText(bindings.brand_version) || null,
    strategy_version: asText(bindings.strategy_version) || null,
    template_version: asText(bindings.template_version) || null,
    model_id: asText(bindings.model_id) || null,
    config_hash: asText(bindings.config_hash) || null,
  };

  const revision = input.revision && typeof input.revision === 'object' ? input.revision : {};
  const normalized = {
    purpose: asText(input.purpose) || 'generation',
    deliverables: normalizedDeliverables,
    hd_downloads: hdDownloads,
    bindings: normalizedBindings,
    revision: {
      max_business_rounds: asInt(revision.max_business_rounds, DEFAULT_MAX_BUSINESS_ROUNDS),
      included_revisions: Number.isInteger(revision.included_revisions) && revision.included_revisions >= 0
        ? revision.included_revisions : 0,
    },
  };
  return { ok: true, input: normalized, input_hash: stableHash(normalized) };
}

/** 内部演示确定性计价：按交付项结构给创作点，与执行细节（背景/Logo）无关。 */
export function demoPointsOfDeliverable(item) {
  const base = DEMO_BASE_POINTS[item.type] ?? DEMO_FALLBACK_POINTS;
  const withText = base + (item.text_blocks?.length ?? 0) * DEMO_PER_TEXT_BLOCK;
  return item.count === 1 ? withText : withText + (item.count - 1) * DEMO_PER_EXTRA_COPY;
}

/**
 * 生成报价。返回对象含按单位分列的 lines / estimated / max_charge。
 * 最坏预算覆盖约定修订轮数；技术重试不增加用户点数（由任务层保证）。
 */
export function quoteFromInput({
  tenantId,
  input,
  rateVersion = V2_RATE_VERSION,
  ttlMs = DEFAULT_QUOTE_TTL_MS,
  at = new Date(),
} = {}) {
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_QUOTE_TTL_MS) return { ok: false, code: 'QUOTE_TTL_INVALID' };
  const normalized = normalizeQuoteInput(input);
  if (!normalized.ok) return normalized;

  const lines = [];
  for (const item of normalized.input.deliverables) {
    lines.push({
      line_id: newId('v2line'),
      kind: 'creation_point',
      unit: 'creation_point',
      deliverable_id: item.id,
      type: item.type,
      count: item.count,
      credits: demoPointsOfDeliverable(item),
    });
  }
  // 高清下载次数独立单位；每项交付内容版本+规格计 1 次。
  for (const item of normalized.input.hd_downloads) {
    lines.push({
      line_id: newId('v2line'),
      kind: 'hd_download',
      unit: 'hd_download',
      content_version_id: item.content_version_id,
      spec: item.spec,
      credits: 1,
    });
  }

  const estimated = { creation_point: 0, hd_download: 0 };
  for (const line of lines) estimated[line.unit] += line.credits;
  // 最坏预算：业务修订轮数带来的额外创作点；高清次数不随修订放大。
  const rounds = 1 + normalized.input.revision.included_revisions;
  const maxCharge = {
    creation_point: estimated.creation_point * rounds,
    hd_download: estimated.hd_download,
  };

  const createdAt = new Date(at).toISOString();
  const expiresAt = new Date(new Date(at).getTime() + ttlMs).toISOString();
  const quote = {
    quote_id: newId('v2qte'),
    tenant_id: tenantId,
    rate_version: rateVersion,
    testing: true,
    testing_note: '内部演示费率，不代表真实货币、模型价格或可购买套餐；V03/V08 未冻结前不得上架。',
    input_hash: normalized.input_hash,
    input_snapshot: normalized.input,
    lines,
    estimated,
    max_charge: maxCharge,
    revision: { ...normalized.input.revision },
    created_at: createdAt,
    expires_at: expiresAt,
    status: 'current',
  };
  return { ok: true, quote };
}

/** 报价状态：只有 current 可提交。 */
export function quoteStatus(quote, at = new Date()) {
  if (!quote) return 'missing';
  if (new Date(quote.expires_at).getTime() <= new Date(at).getTime()) return 'expired';
  return 'current';
}

/**
 * 提交前校验报价：存在 + 未过期 + 输入摘要一致 + 同一租户。
 * 输入改变（哪怕只改了一个无关绑定的版本）也必须重新报价。
 */
export function validateQuoteForSubmit({ quote, input, tenantId, at = new Date() } = {}) {
  if (!quote) return { ok: false, code: 'QUOTE_NOT_FOUND' };
  if (quote.tenant_id !== tenantId) return { ok: false, code: 'QUOTE_NOT_FOUND' };
  const normalized = normalizeQuoteInput(input);
  if (!normalized.ok) return normalized;
  if (quoteStatus(quote, at) === 'expired') {
    return { ok: false, code: 'QUOTE_EXPIRED', expires_at: quote.expires_at };
  }
  if (quote.input_hash !== normalized.input_hash) {
    return {
      ok: false, code: 'QUOTE_INPUT_MISMATCH',
      expected_hash: quote.input_hash, actual_hash: normalized.input_hash,
      note: '输入已改变，旧报价不可提交，请重新报价',
    };
  }
  return { ok: true, quote };
}

/** 报价对外视图：不输出内部大字段以外的执行细节，保留可核对信息。 */
export function presentQuote(quote, at = new Date()) {
  if (!quote) return null;
  return {
    quote_id: quote.quote_id,
    tenant_id: quote.tenant_id,
    rate_version: quote.rate_version,
    testing: quote.testing,
    testing_note: quote.testing_note,
    input_hash: quote.input_hash,
    lines: quote.lines.map(line => ({ ...line })),
    estimated: { ...quote.estimated },
    max_charge: { ...quote.max_charge },
    revision: { ...quote.revision },
    created_at: quote.created_at,
    expires_at: quote.expires_at,
    status: quoteStatus(quote, at),
  };
}
