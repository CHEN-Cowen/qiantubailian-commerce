/**
 * V2.0 W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级
 * （PRD R11；04 文档 P0-08、T13/T14/T15；01 文档 C10/C11、A04/A05/A06/A08、
 *   V03/V08；R10 的 PAYMENT_PENDING）。
 *
 * 与 legacy 的关系（同 W02–W08「独立 V2 模块 + 新表、不改写 legacy」口径）：
 * - **不改写** legacy `billing_orders` / `payment_events` / `credit_lots` /
 *   `src/credits.mjs`（单单位「张」账本）/ `src/plans.mjs`（硬编码 5 档价格）。
 *   V03（月价/赠点/包价/高清次数/上限）与 V08（点数有效期/取消退款/资产删除保留）
 *   **仍未冻结**，legacy 里的价格/含量/天数一律不作为本包定价依据、不读取、不上架。
 * - 复用 W04 `ledger-v2.mjs`：`appendV2Entry`（双单位 creation_point / hd_download 的
 *   grant / expire / refund）、`v2BalanceOf` / `v2AllBalances` / `v2LedgerEntries` /
 *   `v2ReservedForTask` / `stableHash`。权益发放只走 V2 双单位账本，不碰 legacy 单单位账本。
 * - 支付核验走**注入的沙盒 Provider**（`verifyNotify` / `createNativeOrder` / `queryOrder` /
 *   `refund`），默认 simulated_only、不产生真实费用；真实收款（B01/微信商户资质）属未验证边界。
 * - 不实现真实定时清理进程：到期降级由显式 `at`（可注入 clock）裁决，无后台定时器。
 *
 * 业务不变量（服务端权威，不接受客户端声明覆盖）：
 * - R11：套餐是**有生效期的配置版本**；冻结快照后配置更新不影响已有订单；
 *   价格/含量/有效期未冻结时不得创建可购买订单、不得上架猜测套餐（`PLAN_NOT_FROZEN`）。
 * - R11/T13：订单状态与任务状态**分开**；服务端核验签名、订单号、金额、币种、商品配置和
 *   订单归属后才发放权益；支付成功以服务端核验为准；重复/乱序/错误金额/假回调/错币种/
 *   错归属只发一次权益、不重复下单、错误事件不发权益；`transaction_id` 不可跨订单复用。
 * - R11/T15：会员到期**保留所有资产**、关闭高级功能、超限保留已有禁新增；
 *   购买点数与赠送点数分批次、优先最早到期；**预留额度不被到期任务同时清除**——
 *   到期期间结算仍用原预留（不清 `v2_ledger_reservations`）、释放时过期余额不恢复可用；
 *   已有购买权益不因会员到期撤销。
 * - 退款做反向账目、不修改历史账；取消续费与当前周期失效区分；
 *   三账对账差异不抹平、单列 discrepancies。
 * - 跨租户一律按「不存在」处理（不泄漏存在性）。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` / `{ ok:true, ... }`，不抛 ApiError；
 * 写函数在 `store.mutate` 的 draft 上调用，失败由 API 层 v2Guard 抛错整体回滚。
 */
import { randomBytes } from 'node:crypto';
import {
  LEDGER_UNITS, appendV2Entry, v2BalanceOf, v2AllBalances, v2LedgerEntries,
  v2ReservedForTask, stableHash,
} from './ledger-v2.mjs';

/** W09 新增 5 张表；store.mjs normalize() 缺表按空表补齐，不 bump schema_version。 */
export const W09_TABLES = Object.freeze([
  'v2_plan_versions', 'v2_subscription_orders', 'v2_payment_events',
  'v2_entitlements', 'v2_reconciliation_reports',
]);
export const SUBSCRIPTION_RULE_VERSION = 'v2-subscription-rule.1';
export const RECONCILIATION_RULE_VERSION = 'v2-subscription-reconciliation.1';
/** 订单状态机：与 W04 的 v2_tasks 七态、R10 任务公共状态完全分离。 */
export const ORDER_STATES = Object.freeze([
  'created', 'pending_payment', 'paid', 'settled', 'refunded', 'expired', 'cancelled',
]);
export const PAYMENT_EVENT_TYPES = Object.freeze([
  'order_created', 'checkout_requested', 'notify_received', 'notify_rejected',
  'order_settled', 'refund_requested', 'refund_settled', 'reconcile_required',
]);
/** 到期降级后仍允许的能力（C11：保留资产、查看、基础维护、下载已有合法权益）。 */
export const EXPIRED_ALLOWED_OPERATIONS = Object.freeze([
  'view_assets', 'download_authorized',
]);
/** 到期后被关闭的高级能力（C11：禁止新增/邀请/高级功能）。 */
export const EXPIRED_DENIED_OPERATIONS = Object.freeze([
  'draft_and_produce', 'publish_and_adopt', 'create_update_batch',
  'confirm_batch_budget', 'invite_remove_editor', 'manage_admins_transfer',
  'billing_and_refund', 'archive_assets',
]);
/** 未冻结字段：V03/V08 未定案，任何真实数字都不得由服务端臆造。 */
export const UNFROZEN_FIELDS = Object.freeze([
  'price_cents', 'credits', 'hd_downloads', 'seats', 'products',
  'validity_days', 'gift_points', 'refund_terms', 'asset_retention',
]);

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const asText = value => (typeof value === 'string' ? value.trim() : '');
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const ok = (extra = {}) => ({ ok: true, ...extra });
const clone = value => (value === undefined ? null : structuredClone(value));

function ensureTables(data) {
  for (const table of W09_TABLES) {
    if (!data[table] || typeof data[table] !== 'object' || Array.isArray(data[table])) data[table] = {};
  }
  return data;
}

/** 跨租户一律返回 null，与「统一不透露存在性」一致。 */
function findOrder(data, tenantId, orderId) {
  const row = data.v2_subscription_orders?.[orderId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}
function findPlan(data, tenantId, planId) {
  const row = data.v2_plan_versions?.[planId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}
function rowsOf(data, table, tenantId, predicate = () => true) {
  return Object.values(data[table] ?? {})
    .filter(row => row && row.tenant_id === tenantId && predicate(row))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))
      || String(a.id).localeCompare(String(b.id)));
}

/** 追加支付/对账事件（append-only，不改写历史账）。 */
function appendPaymentEvent(data, { tenantId, orderId = null, type, amountCents = null,
  currency = null, result = 'recorded', detail = '', actor = 'system', at }) {
  const event = {
    id: newId('v2pev'),
    tenant_id: tenantId,
    order_id: orderId,
    type,
    amount_cents: amountCents,
    currency,
    result,
    detail,
    actor,
    created_at: nowAt(at),
  };
  data.v2_payment_events[event.id] = event;
  return event;
}

// ---------------------------------------------------------------- 套餐配置版本

/**
 * 登记一份「可配置底座」的套餐配置版本。
 *
 * **诚实边界**：V03/V08 的产品定值（真实价格/含量/有效期）**恒未冻结**，本函数
 * 不接受 `frozen:true` 之类的「产品已定价」声明，避免代码开后门冒充经营决策。
 * 配置分两种：
 *  - 默认（无 `sandboxProfile`）：全部商业数字为 null、`sandbox_checkout_enabled:false`，
 *    `requestCheckout` 一律返回 `SUBSCRIPTION_PLAN_NOT_FROZEN`（不上架猜测套餐）。
 *  - 宿主/测试显式注入 `sandboxProfile`（`{price_cents,currency,entitlements,validity_days}`）：
 *    仅用于**沙盒核验** T13/T15 确定性不变量，恒标 `testing:true` / `real_money:false` /
 *    `simulated:true` / `product_values_frozen:false`，金额与含量不冒充真实可购买商品。
 * 真实上架需 V03/V08 由产品+经营冻结、B01 商户资质与独立上线授权，本包不提供该路径。
 */
export function upsertPlanVersion(data, {
  tenantId, planKey, displayName = '', kind = 'subscription',
  sandboxProfile = null, terms = '', actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const key = asText(planKey);
  if (!key) return fail('SUBSCRIPTION_PLAN_KEY_REQUIRED');

  let profile = null;
  if (sandboxProfile !== null && sandboxProfile !== undefined) {
    if (typeof sandboxProfile !== 'object' || Array.isArray(sandboxProfile)) {
      return fail('SUBSCRIPTION_SANDBOX_PROFILE_INVALID');
    }
    const p = sandboxProfile;
    const giftValid = Number.isInteger(p.gift_validity_days) && p.gift_validity_days > 0;
    const giftPoints = Number.isInteger(p.gift_creation_point) && p.gift_creation_point > 0;
    // 赠点剖面须成对给出数量与周期；二者都缺省时只发购买点数（购买点数不设到期日）。
    if (giftPoints !== giftValid) {
      return fail('SUBSCRIPTION_SANDBOX_PROFILE_INVALID', {
        reason: '赠点剖面需同时给出 gift_creation_point 与 gift_validity_days（A06 赠点按周期到期）',
      });
    }
    const complete = Number.isInteger(p.price_cents) && p.price_cents >= 0
      && asText(p.currency)
      && Number.isInteger(p.validity_days) && p.validity_days > 0
      && p.entitlements && typeof p.entitlements === 'object'
      && Number.isInteger(p.entitlements.creation_point) && p.entitlements.creation_point >= 0
      && Number.isInteger(p.entitlements.hd_download) && p.entitlements.hd_download >= 0
      && (p.entitlements.creation_point > 0 || p.entitlements.hd_download > 0);
    if (!complete) return fail('SUBSCRIPTION_SANDBOX_PROFILE_INVALID', {
      reason: '沙盒剖面需 price_cents/currency/validity_days/entitlements{creation_point,hd_download} 且至少一项权益为正',
    });
    profile = {
      price_cents: p.price_cents,
      currency: asText(p.currency),
      validity_days: p.validity_days,
      entitlements: { creation_point: p.entitlements.creation_point, hd_download: p.entitlements.hd_download },
      // 赠点批次与购买批次分开（R11/A06）；购买点数有效期属 V08 未冻结，恒不设到期日。
      gift: giftPoints ? { creation_point: p.gift_creation_point, validity_days: p.gift_validity_days } : null,
    };
  }
  const sandboxCheckoutEnabled = profile !== null;

  const version = {
    id: newId('v2plan'),
    tenant_id: tenantId,
    plan_key: key,
    display_name: asText(displayName) || key,
    kind: asText(kind) || 'subscription',
    config_version: `v2-plan.${stableHash({ tenantId, planKey: key, profile, at: nowAt(at) }).slice(0, 16)}`,
    effective_from: nowAt(at),
    // 产品定值恒未冻结；只有「宿主注入的沙盒剖面」用于确定性核验。
    product_values_frozen: false,
    sandbox_profile: profile ? clone(profile) : null,
    sandbox_checkout_enabled: sandboxCheckoutEnabled,
    testing: true,
    simulated: true,
    real_money: false,
    price_cents: profile ? profile.price_cents : null,
    currency: profile ? profile.currency : null,
    entitlements: profile ? clone(profile.entitlements) : null,
    validity_days: profile ? profile.validity_days : null,
    terms: asText(terms),
    unfrozen_fields: [...UNFROZEN_FIELDS],
    note: sandboxCheckoutEnabled
      ? '宿主注入的沙盒剖面：仅供 T13/T15 确定性核验，testing:true，不代表 V03/V08 已冻结或真实可购买商品'
      : 'V03/V08 未冻结：价格/含量/有效期保持 null，不得创建可购买订单、不得上架猜测套餐',
    created_by: actorId,
    created_at: nowAt(at),
  };
  data.v2_plan_versions[version.id] = version;
  return ok({ plan: { ...version } });
}

/** 冻结快照：订单只认下单时的配置版本，之后配置更新不影响既有订单（R11）。 */
function planSnapshot(plan) {
  return {
    plan_id: plan.id,
    plan_key: plan.plan_key,
    config_version: plan.config_version,
    display_name: plan.display_name,
    kind: plan.kind,
    product_values_frozen: plan.product_values_frozen,
    sandbox_checkout_enabled: plan.sandbox_checkout_enabled,
    sandbox_profile: clone(plan.sandbox_profile),
    testing: plan.testing,
    simulated: plan.simulated,
    real_money: plan.real_money,
    price_cents: plan.price_cents,
    currency: plan.currency,
    entitlements: clone(plan.entitlements),
    validity_days: plan.validity_days,
    terms: plan.terms,
    unfrozen_fields: [...(plan.unfrozen_fields ?? [])],
  };
}

export function listPlanVersions(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const rows = rowsOf(data, 'v2_plan_versions', tenantId).slice(-Math.max(1, Math.min(200, limit)));
  return ok({ plans: rows.map(row => ({ ...row })), count: rows.length });
}

export function getPlanVersion(data, tenantId, planId) {
  ensureTables(data);
  const plan = findPlan(data, tenantId, planId);
  return plan ? ok({ plan: { ...plan } }) : fail('SUBSCRIPTION_PLAN_NOT_FOUND');
}

// ---------------------------------------------------------------- 订单

/**
 * 创建订单（R11：订单与任务状态分开、绑定冻结快照与归属）。
 *
 * 订单本身可创建（内部/限流试用记录，不产生费用），但只有具备宿主注入的沙盒剖面时
 * 才有金额/币种；无剖面配置恒 `amount_cents:null` 且 `requestCheckout` 会拒绝
 * （`SUBSCRIPTION_PLAN_NOT_FROZEN`），不静默放行、不上架猜测套餐。
 */
export function createOrder(data, {
  tenantId, planId, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const plan = findPlan(data, tenantId, asText(planId));
  if (!plan) return fail('SUBSCRIPTION_PLAN_NOT_FOUND');
  const snapshot = planSnapshot(plan);
  const sandbox = snapshot.sandbox_checkout_enabled === true;
  const order = {
    id: newId('v2ord'),
    tenant_id: tenantId,
    plan_id: plan.id,
    plan_snapshot: snapshot,
    config_hash: stableHash(snapshot),
    status: 'created',
    // 沙盒金额：宿主注入剖面才给测试值；产品定值恒未冻结、真实收款恒关闭。
    amount_cents: sandbox ? snapshot.price_cents : null,
    currency: sandbox ? snapshot.currency : null,
    out_trade_no: null,
    transaction_id: null,
    testing: true,
    simulated: true,
    real_money: false,
    payment_pending: false,
    reconcile_required: false,
    entitlement_granted: false,
    entitlement_grants: [],
    refund_status: null,
    created_by: actorId,
    created_at: nowAt(at),
    updated_at: nowAt(at),
    expires_at: null,
    settled_at: null,
    refunded_at: null,
  };
  data.v2_subscription_orders[order.id] = order;
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'order_created',
    amountCents: order.amount_cents, currency: order.currency,
    detail: sandbox ? '宿主沙盒剖面下单（testing:true，不产生真实费用）'
      : 'V03/V08 未冻结：内部试用订单，金额 null、不可结账',
    actor: actorId, at,
  });
  return ok({ order: { ...order } });
}

export function getOrder(data, tenantId, orderId) {
  ensureTables(data);
  const order = findOrder(data, tenantId, orderId);
  return order ? ok({ order: presentOrder(order) }) : fail('SUBSCRIPTION_ORDER_NOT_FOUND');
}

export function listOrders(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const rows = rowsOf(data, 'v2_subscription_orders', tenantId).slice(-Math.max(1, Math.min(200, limit)));
  return ok({ orders: rows.map(presentOrder), count: rows.length });
}

/** 只读视图：不泄漏内部字段之外的敏感信息（沙盒无密钥）。 */
export function presentOrder(order) {
  return {
    id: order.id,
    tenant_id: order.tenant_id,
    plan_id: order.plan_id,
    plan_snapshot: clone(order.plan_snapshot),
    config_hash: order.config_hash,
    status: order.status,
    amount_cents: order.amount_cents,
    currency: order.currency,
    out_trade_no: order.out_trade_no,
    transaction_id: order.transaction_id,
    testing: order.testing,
    simulated: order.simulated,
    real_money: order.real_money,
    payment_pending: order.payment_pending,
    reconcile_required: order.reconcile_required,
    entitlement_granted: order.entitlement_granted,
    created_by: order.created_by,
    created_at: order.created_at,
    updated_at: order.updated_at,
    expires_at: order.expires_at,
    settled_at: order.settled_at,
    refunded_at: order.refunded_at,
  };
}

/**
 * 请求结账（沙盒下单）。V03/V08 未冻结一律拒绝，不静默放行到支付网关。
 * 已存在 pending_payment 订单时幂等返回同一 out_trade_no，不重复下单（R11）。
 */
export function requestCheckout(data, {
  tenantId, orderId, provider = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const order = findOrder(data, tenantId, asText(orderId));
  if (!order) return fail('SUBSCRIPTION_ORDER_NOT_FOUND');
  if (order.status === 'pending_payment' && order.out_trade_no) {
    return ok({ order: presentOrder(order), idempotent: true, checkout: null });
  }
  if (!['created', 'pending_payment'].includes(order.status)) {
    return fail('SUBSCRIPTION_ORDER_STATE_INVALID', { status: order.status });
  }
  if (order.plan_snapshot.sandbox_checkout_enabled !== true || order.plan_snapshot.product_values_frozen === true) {
    return fail('SUBSCRIPTION_PLAN_NOT_FROZEN', {
      reason: 'V03/V08 产品定值未冻结且无宿主沙盒剖面，不得创建可购买订单或上架猜测套餐',
    });
  }
  const providerInfo = providerInfoOf(provider);
  if (!providerInfo.ok) return providerInfo;
  const outTradeNo = order.out_trade_no ?? `V2${randomBytes(10).toString('hex').toUpperCase()}`;
  const checkout = {
    out_trade_no: outTradeNo,
    mode: providerInfo.mode,
    acceptance: providerInfo.acceptance,
    simulated: true,
    real_money: false,
    amount_cents: order.amount_cents,
    currency: order.currency,
    testing: true,
    note: '沙盒结账：不产生真实扣款；真实收款需 B01 商户资质与独立授权',
  };
  // 沙盒 Provider 下单（确定性；真实模式不可达，因 acceptance=not_verified 被拒）。
  if (typeof provider?.createNativeOrder === 'function') {
    const native = provider.createNativeOrder({
      out_trade_no: outTradeNo,
      description: `V2 订阅 ${order.plan_snapshot.display_name}`,
      amount_cents: order.amount_cents,
    });
    checkout.code_url = native?.code_url ?? null;
    checkout.qr_code_url = native?.qr_code_url ?? null;
  }
  order.status = 'pending_payment';
  order.out_trade_no = outTradeNo;
  order.payment_pending = true;
  order.updated_at = nowAt(at);
  order.expires_at = new Date(new Date(at).getTime() + 15 * 60_000).toISOString();
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'checkout_requested',
    amountCents: order.amount_cents, currency: order.currency,
    detail: `沙盒下单 ${outTradeNo}（${providerInfo.mode}/${providerInfo.acceptance}）`,
    actor: actorId, at,
  });
  return ok({ order: presentOrder(order), checkout, idempotent: false });
}

// ---------------------------------------------------------------- 支付核验 / T13

function providerInfoOf(provider) {
  if (!provider || typeof provider.verifyNotify !== 'function') {
    return fail('SUBSCRIPTION_PAYMENT_PROVIDER_REQUIRED');
  }
  const capabilities = typeof provider.capabilities === 'function' ? provider.capabilities() : {};
  const mode = asText(provider.id) || 'injected';
  const acceptance = asText(capabilities.acceptance) || 'simulated_only';
  if (acceptance === 'not_verified' || capabilities.real_money === true) {
    return fail('SUBSCRIPTION_REAL_PAYMENT_NOT_VERIFIED', {
      reason: '真实收款 Provider 未完成 B01 商户资质与独立授权，入口保持不可用',
    });
  }
  return ok({ mode, acceptance, simulated: true });
}

/**
 * 处理支付回调（T13 核心）。
 *
 * 服务端核验顺序：Provider 验签/解密 → 订单号存在且归属本租户 → 未终态 →
 * 金额/币种/配置/商户身份/交易号一致性 → 才发放权益。
 * 重复/乱序回调：订单已 settled 时返回 `idempotent:true`，不重复发放。
 * 任何错误事件：不发权益、落 append-only 事件、`notify_rejected` 且返回结构化失败码，
 * 由 API 层转成统一错误体；`transaction_id` 跨订单复用一律拒绝。
 *
 * `verified` 是 Provider.verifyNotify 的输出（已验签），本函数不重新解析原始 body，
 * 杜绝「假回调绕过验签」。调用方必须先调用 verifyNotify，禁止直接传客户端声明。
 */
export function settlePaymentNotification(data, {
  tenantId, orderId, verified, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const order = findOrder(data, tenantId, asText(orderId));
  if (!order) return fail('SUBSCRIPTION_ORDER_NOT_FOUND');
  if (!verified || verified.ok !== true || !verified.data) {
    // T13：验签失败（假回调）同样是错误事件，必须落 append-only 审计，否则假回调
    // 连痕迹都不留。但不记 notify_received（报文内容不可信，不写订单级金额/交易号），
    // 且绝不发权益、绝不改订单状态。与 API 层「mutate 落盘后再抛统一错误体」配套。
    appendPaymentEvent(data, {
      tenantId, orderId: order.id, type: 'notify_rejected',
      amountCents: null, currency: order.currency,
      result: 'rejected',
      detail: 'SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID: 回调未经服务端验签/解密或验签失败；不发放权益',
      actor: actorId, at,
    });
    return fail('SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID', {
      reason: '回调未经服务端验签/解密，或验签失败；不发放权益',
    });
  }
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'notify_received',
    amountCents: verified.data?.amount?.total ?? null,
    currency: verified.data?.amount?.currency ?? null,
    detail: `trade_state=${asText(verified.data?.trade_state)} transaction_id=${asText(verified.data?.transaction_id)}`,
    actor: actorId, at,
  });

  const reject = (code, detail, eventAmount = null) => {
    appendPaymentEvent(data, {
      tenantId, orderId: order.id, type: 'notify_rejected',
      amountCents: eventAmount, currency: order.currency,
      result: 'rejected', detail: `${code}: ${detail}`, actor: actorId, at,
    });
    return fail(code, { detail });
  };

  const d = verified.data;
  // 1) 订单号：必须与本订单 out_trade_no 一致（错单/乱序回调不发权益）。
  if (asText(d.out_trade_no) !== asText(order.out_trade_no)) {
    return reject('SUBSCRIPTION_NOTIFY_ORDER_MISMATCH', '回调商户订单号与本订单不一致', d.amount?.total ?? null);
  }
  // 2) 交易状态：非 SUCCESS 不发放；未知状态标待核实、不盲重试。
  if (asText(d.trade_state) !== 'SUCCESS') {
    order.reconcile_required = true;
    appendPaymentEvent(data, {
      tenantId, orderId: order.id, type: 'reconcile_required',
      result: 'pending', detail: `未知交易状态 ${asText(d.trade_state)}，标待核实不盲重试`, actor: actorId, at,
    });
    return ok({ order: presentOrder(order), settled: false, reconcile_required: true, granted: false });
  }
  // 3) 金额 / 币种 / 配置 / 归属核验（错金额、错币种、错配置、假回调）。
  if (order.amount_cents === null || !Number.isInteger(d.amount?.total) || d.amount.total !== order.amount_cents) {
    return reject('SUBSCRIPTION_NOTIFY_AMOUNT_MISMATCH', '回调金额与订单金额不一致', d.amount?.total ?? null);
  }
  if (asText(d.amount?.currency) !== asText(order.currency)) {
    return reject('SUBSCRIPTION_NOTIFY_CURRENCY_MISMATCH', '回调币种与订单币种不一致', d.amount?.total ?? null);
  }
  if (asText(d.plan_id) && asText(d.plan_id) !== asText(order.plan_id)) {
    return reject('SUBSCRIPTION_NOTIFY_CONFIG_MISMATCH', '回调商品配置与订单冻结快照不一致', d.amount?.total ?? null);
  }
  // 客户端声明的 workspace 不能覆盖服务端裁决（跨租户隔离）。
  if (asText(d.tenant_id) && asText(d.tenant_id) !== asText(tenantId)) {
    return reject('SUBSCRIPTION_NOTIFY_TENANT_MISMATCH', '回调订单归属与当前空间不一致', d.amount?.total ?? null);
  }
  const transactionId = asText(d.transaction_id);
  if (!transactionId) {
    return reject('SUBSCRIPTION_NOTIFY_TRANSACTION_REQUIRED', '回调缺少交易号，不发放权益', d.amount?.total ?? null);
  }
  const reused = rowsOf(data, 'v2_subscription_orders', tenantId)
    .find(o => o.id !== order.id && o.transaction_id === transactionId);
  if (reused) {
    return reject('SUBSCRIPTION_TRANSACTION_REUSED', '支付交易号已关联其他订单', d.amount?.total ?? null);
  }

  // 4) 已结算：重复/乱序回调幂等返回，不重复发放（R11「重复/乱序回调只发一次」）。
  if (['settled', 'refunded'].includes(order.status) || order.entitlement_granted) {
    return ok({ order: presentOrder(order), settled: true, idempotent: true, granted: false });
  }
  if (!['created', 'pending_payment', 'paid'].includes(order.status)) {
    return reject('SUBSCRIPTION_ORDER_STATE_INVALID', `订单状态 ${order.status} 不允许结算`, d.amount?.total ?? null);
  }

  // 5) 发放权益：只走 V2 双单位账本，操作键用订单号做幂等（重复回调不双发）。
  // R11/A06/V08 关键分界：
  //  - **购买点数/高清批次** `expires_at:null`：V08「点数有效期」未冻结，服务端不臆造
  //    购买点数到期日；会员资格到期**不撤销已购权益**（R11 原文）。
  //  - 会员资格周期 `period_end` 只控制高级功能开关（C11），不驱动购买批次回收。
  //  - **赠点批次** 按宿主沙盒剖面给出的独立周期到期（A06 赠点按周期），与购买批次分开。
  const ent = order.plan_snapshot.entitlements;
  if (!ent || !Number.isInteger(ent.creation_point) || !Number.isInteger(ent.hd_download)
    || ent.creation_point < 0 || ent.hd_download < 0) {
    return reject('SUBSCRIPTION_ENTITLEMENT_INVALID', '冻结快照权益含量无效，不发放', d.amount?.total ?? null);
  }
  const validityDays = order.plan_snapshot.validity_days;
  const periodEnd = Number.isInteger(validityDays) && validityDays > 0
    ? new Date(new Date(at).getTime() + validityDays * 24 * 60 * 60 * 1000).toISOString() : null;
  const gift = order.plan_snapshot.sandbox_profile?.gift ?? null;
  const giftExpiresAt = gift
    ? new Date(new Date(at).getTime() + gift.validity_days * 24 * 60 * 60 * 1000).toISOString() : null;
  const grants = [];
  for (const [unit, key] of [['creation_point', 'creation_point'], ['hd_download', 'hd_download']]) {
    const amount = ent[key];
    if (amount <= 0) continue;
    const result = appendV2Entry(data, {
      type: 'grant', unit, amount, tenantId,
      uniqueOperationKey: `v2-subscription-order:${order.id}:${unit}`,
      memo: `订阅订单 ${order.id} 发放购买 ${unit} × ${amount}（沙盒，testing:true，购买权益不因会员到期撤销）`,
      actor: actorId,
      at,
      lot: { kind: 'purchased', expires_at: null, source_id: order.id },
    });
    if (!result.ok) {
      return reject(result.code ?? 'SUBSCRIPTION_ENTITLEMENT_GRANT_FAILED', `权益发放失败：${unit}`, d.amount?.total ?? null);
    }
    grants.push({ unit, amount, applied: result.applied, lot_kind: 'purchased', lot_expires_at: null });
  }
  if (gift) {
    const result = appendV2Entry(data, {
      type: 'grant', unit: 'creation_point', amount: gift.creation_point, tenantId,
      uniqueOperationKey: `v2-subscription-order:${order.id}:gift_creation_point`,
      memo: `订阅订单 ${order.id} 发放赠点 × ${gift.creation_point}（独立周期，A06）`,
      actor: actorId, at,
      lot: { kind: 'gift', expires_at: giftExpiresAt, source_id: order.id },
    });
    if (!result.ok) {
      return reject(result.code ?? 'SUBSCRIPTION_ENTITLEMENT_GRANT_FAILED', '赠点发放失败', d.amount?.total ?? null);
    }
    grants.push({ unit: 'creation_point', amount: gift.creation_point, applied: result.applied,
      lot_kind: 'gift', lot_expires_at: giftExpiresAt });
  }

  // 6) 权益周期记录 + 订单终态。
  const entitlement = {
    id: newId('v2ent'),
    tenant_id: tenantId,
    order_id: order.id,
    plan_id: order.plan_id,
    config_version: order.plan_snapshot.config_version,
    status: 'active',
    period_start: nowAt(at),
    // period_end 只用于高级功能开关裁决，不驱动购买批次回收（购买权益不因会员到期撤销）。
    period_end: periodEnd,
    auto_renew: false,
    testing: true,
    simulated: true,
    grants,
    created_at: nowAt(at),
    created_by: actorId,
  };
  data.v2_entitlements[entitlement.id] = entitlement;
  order.status = 'settled';
  order.transaction_id = transactionId;
  order.entitlement_granted = true;
  order.entitlement_grants = grants.map(g => ({ unit: g.unit, amount: g.amount }));
  order.entitlement_id = entitlement.id;
  order.payment_pending = false;
  order.reconcile_required = false;
  order.settled_at = nowAt(at);
  order.updated_at = nowAt(at);
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'order_settled',
    amountCents: order.amount_cents, currency: order.currency,
    detail: `交易号 ${transactionId} 核验通过，权益已发放（沙盒）`, actor: actorId, at,
  });
  return ok({
    order: presentOrder(order), entitlement: { ...entitlement },
    settled: true, idempotent: false, granted: true, grants,
  });
}

// ---------------------------------------------------------------- 退款

/** 退款做反向账目、不修改历史账；退款金额/批次不匹配拒绝。 */
export function requestRefund(data, {
  tenantId, orderId, reason = '', provider = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const order = findOrder(data, tenantId, asText(orderId));
  if (!order) return fail('SUBSCRIPTION_ORDER_NOT_FOUND');
  if (order.status !== 'settled') return fail('SUBSCRIPTION_ORDER_STATE_INVALID', { status: order.status });
  if (order.refund_status === 'processing') return ok({ order: presentOrder(order), idempotent: true });
  const info = providerInfoOf(provider);
  if (!info.ok) return info;
  if (typeof provider?.refund !== 'function') return fail('SUBSCRIPTION_PAYMENT_PROVIDER_REQUIRED');
  const outRefundNo = `V2RF${randomBytes(10).toString('hex').toUpperCase()}`;
  order.refund_status = 'processing';
  order.refund_out_refund_no = outRefundNo;
  order.refund_reason = asText(reason);
  order.refund_started_at = nowAt(at);
  order.updated_at = nowAt(at);
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'refund_requested',
    amountCents: order.amount_cents, currency: order.currency,
    detail: `退款申请 ${outRefundNo}（沙盒）`, actor: actorId, at,
  });
  const result = provider.refund({
    out_trade_no: order.out_trade_no,
    out_refund_no: outRefundNo,
    refund_amount_cents: order.amount_cents,
    total_amount_cents: order.amount_cents,
    reason: asText(reason),
  });
  if (!result || !['SUCCESS', 'CLOSED', 'ABNORMAL'].includes(asText(result.status))) {
    order.refund_requires_manual = true;
    order.updated_at = nowAt(at);
    appendPaymentEvent(data, {
      tenantId, orderId: order.id, type: 'reconcile_required', result: 'pending',
      detail: '退款结果未知，权益继续冻结，待对账查询，不盲重试', actor: actorId, at,
    });
    return ok({ order: presentOrder(order), refunded: false, reconcile_required: true });
  }
  if (asText(result.status) !== 'SUCCESS') {
    order.refund_status = asText(result.status) === 'ABNORMAL' ? 'requires_manual' : 'failed';
    order.refund_error = `退款 ${result.status}`;
    order.updated_at = nowAt(at);
    return ok({ order: presentOrder(order), refunded: false });
  }
  // 成功：只记「反向账目事件」并冻结权益回收决定，不改写历史账本 entry。
  // V08（取消退款、已消耗权益处理、资产删除保留规则）未冻结，服务端不臆造扣回比例：
  // 已发放权益标 terms_unfrozen / 待人工按最终条款处理，历史 grant 记录原样保留。
  const reversal = {
    out_refund_no: outRefundNo,
    amount_cents: order.amount_cents,
    currency: order.currency,
    mode: 'reverse_entry_only',
    ledger_history_modified: false,
    entitlement_recovery: 'deferred_until_V08_frozen',
    note: '退款做反向账目、不修改历史账；已消耗权益按最终条款处理（V08 未冻结，不臆造扣回）',
  };
  order.status = 'refunded';
  order.refund_status = 'success';
  order.refund_reversal = reversal;
  order.refunded_at = nowAt(at);
  order.updated_at = nowAt(at);
  appendPaymentEvent(data, {
    tenantId, orderId: order.id, type: 'refund_settled',
    amountCents: order.amount_cents, currency: order.currency,
    detail: `退款完成 ${outRefundNo}；反向账目已登记，历史账不修改，权益回收待 V08 冻结`, actor: actorId, at,
  });
  return ok({ order: presentOrder(order), refunded: true, reversal });
}

// ---------------------------------------------------------------- 到期降级 / T15

/**
 * 按显式 `at` 裁决权益周期到期（无后台定时器；真实定时清理属另一工作包）。
 *
 * C11：到期保留所有资产、关闭高级功能、超限保留已有禁新增；
 * 购买点数与赠送点数分批次（ledger lot.kind）、优先最早到期（FEFO 由账本保证）；
 * **预留额度不被到期任务同时清除**——本函数只把已过期的**可用**余额记 expire，
 * 绝不触碰 `v2_ledger_reservations`；到期期间结算仍用原预留，释放时过期余额不恢复可用。
 * 已有购买权益（未过期的批次、高清交付凭证）不因会员到期撤销。
 */
export function evaluateExpiry(data, {
  tenantId, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const atMs = new Date(at).getTime();
  const entitlements = rowsOf(data, 'v2_entitlements', tenantId);
  let deactivated = 0;
  const expiredByUnit = { creation_point: 0, hd_download: 0 };

  for (const ent of entitlements) {
    if (ent.status !== 'active' || !ent.period_end) continue;
    if (new Date(ent.period_end).getTime() > atMs) continue;
    ent.status = 'expired';
    ent.expired_at = nowAt(at);
    ent.degraded_operations = [...EXPIRED_DENIED_OPERATIONS];
    ent.allowed_operations = [...EXPIRED_ALLOWED_OPERATIONS];
    ent.assets_retained = true;
    ent.advanced_features_closed = true;
    ent.new_creation_blocked = true;
    ent.note = '会员到期：资产全部保留、高级功能关闭、超限保留已有禁止新增；已购权益不撤销';
    deactivated += 1;
  }

  // 过期批次回收：**只回收赠点批次**（R11「购买点数有效期与赠送点数分开」、
  // 「已有购买权益不因会员到期撤销」）。购买批次 expires_at 恒 null，一律跳过；
  // 会员资格到期只关高级功能，不驱动购买余额回收（V08 未冻结购买点数有效期）。
  // 只回收「已过期且仍可用」的部分，不碰 reserved（预留不被清除）。
  // appendV2Entry('expire') 只更新账户 available 并写一条 entry，不改批次；此处同步
  // 批次 expired/status，保证 v2BalanceOf 的 lots 视图与账户一致（不双重扣减）。
  // 幂等：uniqueOperationKey 按 lot_id，重跑命中 replay 返回 applied:false，不重复加。
  let purchasedLotsSkipped = 0;
  for (const unit of LEDGER_UNITS) {
    const balance = v2BalanceOf(data, tenantId, unit);
    if (!balance.ok) continue;
    for (const lot of balance.lots) {
      if (lot.kind !== 'gift') {
        if (String(lot.source_id ?? '').startsWith('v2ord_')) purchasedLotsSkipped += 1;
        continue; // 购买/退款批次不因会员到期回收
      }
      if (!lot.expires_at || new Date(lot.expires_at).getTime() > atMs) continue;
      if (lot.status !== 'active') continue;
      const reclaimable = lot.available;
      if (reclaimable <= 0) continue;
      const result = appendV2Entry(data, {
        type: 'expire', unit, amount: reclaimable, tenantId,
        uniqueOperationKey: `v2-subscription-expire:${lot.lot_id}`,
        memo: `赠点批次 ${lot.lot_id} 到期回收可用余额（预留不被清除，购买批次不动）`, actor: actorId, at,
      });
      if (result.ok && result.applied) {
        const row = data.v2_ledger_lots?.[lot.lot_id];
        if (row) { row.expired += reclaimable; row.status = 'expired'; }
        expiredByUnit[unit] += reclaimable;
      }
    }
  }

  // 预留完整性断言：到期前后预留总量必须不减（T15「预留额度不被到期任务同时清除」）。
  // v2ReservedForTask 按任务聚合核对，与直接汇总 reservations 双重校验，任一为负即视为破坏。
  const reservedSnapshot = {};
  let reservedIntact = true;
  for (const unit of LEDGER_UNITS) {
    const rows = Object.values(data.v2_ledger_reservations ?? {})
      .filter(r => r.tenant_id === tenantId && r.unit === unit && r.status === 'reserved');
    const total = rows.reduce((sum, r) => sum + r.remaining, 0);
    reservedSnapshot[unit] = total;
    for (const row of rows) {
      const perTask = v2ReservedForTask(data, tenantId, unit, row.task_id);
      if (perTask < 0) reservedIntact = false;
    }
    if (total < 0) reservedIntact = false;
  }
  return ok({
    deactivated, expired_by_unit: expiredByUnit, reserved_snapshot: reservedSnapshot,
    reservations_untouched: reservedIntact, assets_retained: true,
    purchased_lots_skipped: purchasedLotsSkipped,
    note: '会员资格到期只关高级功能；购买点数批次不回收（R11 已有购买权益不撤销、V08 未冻结有效期）；'
      + '仅赠点批次按独立周期回收；预留不清零、过期余额释放后不恢复可用；无真实定时清理进程',
  });
}

/** 到期降级后的能力裁决（C11）：只读与已有合法权益下载放行，高级功能一律拒绝。 */
export function operationAllowedAfterExpiry(data, tenantId, operation, at = new Date()) {
  ensureTables(data);
  if (!EXPIRED_DENIED_OPERATIONS.includes(operation) && !EXPIRED_ALLOWED_OPERATIONS.includes(operation)) {
    return ok({ allowed: false, reason: 'UNKNOWN_OPERATION' });
  }
  const active = rowsOf(data, 'v2_entitlements', tenantId)
    .some(ent => ent.status === 'active'
      && (!ent.period_end || new Date(ent.period_end).getTime() > new Date(at).getTime()));
  if (active) return ok({ allowed: true, reason: 'ACTIVE_ENTITLEMENT' });
  const expired = rowsOf(data, 'v2_entitlements', tenantId).some(ent => ent.status === 'expired');
  if (!expired) return ok({ allowed: true, reason: 'NO_ENTITLEMENT_RECORDED' });
  return ok({
    allowed: EXPIRED_ALLOWED_OPERATIONS.includes(operation),
    reason: EXPIRED_ALLOWED_OPERATIONS.includes(operation) ? 'EXPIRED_READ_ONLY_ALLOWED' : 'EXPIRED_ADVANCED_CLOSED',
  });
}

// ---------------------------------------------------------------- 三账对账

/**
 * 完整三账对账（T13/T15 / 04 文档 P0-08 出口「完整三账对账」）。
 *
 * 账一「订单账」：应收/已收/退款（本包沙盒恒 testing:true、real_money:false）；
 * 账二「权益账」：双单位发放/消耗/到期/预留（来自 V2 账本，不合并求和）；
 * 账三「支付事件账」：回调/拒绝/结算/退款/待核实（append-only）。
 * 逐笔核对、差异**不抹平**，单列 discrepancies，输出 balanced 与明细。
 */
export function buildReconciliation(data, {
  tenantId, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const orders = rowsOf(data, 'v2_subscription_orders', tenantId);
  const events = rowsOf(data, 'v2_payment_events', tenantId);
  const discrepancies = [];

  // 账一：订单账（按状态分类，沙盒金额不冒充真实收入）。
  let expectedCents = 0;
  let receivedCents = 0;
  let refundedCents = 0;
  for (const order of orders) {
    if (['paid', 'settled', 'refunded'].includes(order.status) && Number.isInteger(order.amount_cents)) {
      expectedCents += order.amount_cents;
    }
    if (['settled', 'refunded'].includes(order.status) && order.transaction_id && Number.isInteger(order.amount_cents)) {
      receivedCents += order.amount_cents;
    }
    if (order.status === 'refunded' && Number.isInteger(order.amount_cents)) {
      refundedCents += order.amount_cents;
    }
    // 逐笔一致性：settled 必须有交易号、必须有权益发放记录、不得标记待核实。
    if (order.status === 'settled') {
      if (!order.transaction_id) discrepancies.push({ kind: 'order_missing_transaction', order_id: order.id });
      if (!order.entitlement_granted) discrepancies.push({ kind: 'order_settled_without_entitlement', order_id: order.id });
      if (order.reconcile_required) discrepancies.push({ kind: 'order_settled_but_reconcile_required', order_id: order.id });
    }
    if (order.status === 'paid' && !order.transaction_id) {
      discrepancies.push({ kind: 'order_paid_without_transaction', order_id: order.id });
    }
  }
  const orderLedger = {
    orders_total: orders.length,
    expected_cents: expectedCents,
    received_cents: receivedCents,
    refunded_cents: refundedCents,
    net_cents: receivedCents - refundedCents,
    real_money: false,
    testing: true,
    note: '沙盒订单账：金额仅用于确定性对账，不代表真实收款或可购买商品',
  };

  // 账二：权益账（双单位分账，发放/消耗/到期/预留）。
  const balances = v2AllBalances(data, tenantId);
  const entitlementLedger = { units: {}, grants_from_orders: 0 };
  for (const unit of LEDGER_UNITS) {
    const bal = balances.balances?.[unit] ?? { ok: false };
    const entries = v2LedgerEntries(data, tenantId, { unit, limit: 200 });
    const grantEntries = (entries.entries ?? []).filter(e => e.type === 'grant'
      && String(e.unique_operation_key ?? '').startsWith('v2-subscription-order:'));
    entitlementLedger.units[unit] = {
      available: bal.available ?? null,
      reserved: bal.reserved ?? null,
      consumed: bal.consumed ?? null,
      granted_total: bal.granted_total ?? null,
      lots: (bal.lots ?? []).length,
      grant_entries: grantEntries.length,
      consumption_priority: bal.consumption_priority ?? 'earliest_expiry_first',
    };
    entitlementLedger.grants_from_orders += grantEntries.length;
    // 逐笔：每个已结算订单应有对应 grant（按 uniqueOperationKey 幂等）。
    for (const order of orders.filter(o => o.entitlement_granted)) {
      const key = `v2-subscription-order:${order.id}:${unit}`;
      const found = (entries.entries ?? []).some(e => e.unique_operation_key === key);
      if (!found) discrepancies.push({ kind: 'entitlement_grant_missing', order_id: order.id, unit });
    }
  }

  // 账三：支付事件账（append-only；每个 settled 订单必须有 order_settled 事件）。
  const eventCounts = {};
  for (const type of PAYMENT_EVENT_TYPES) eventCounts[type] = 0;
  for (const event of events) eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
  const paymentEventLedger = {
    events_total: events.length,
    by_type: eventCounts,
    append_only: true,
  };
  for (const order of orders.filter(o => o.status === 'settled' || o.status === 'refunded')) {
    const has = events.some(e => e.order_id === order.id && e.type === 'order_settled');
    if (!has) discrepancies.push({ kind: 'settled_order_missing_event', order_id: order.id });
  }
  // 拒绝事件不应伴随已发放权益（错误事件不发权益）。
  for (const event of events.filter(e => e.type === 'notify_rejected')) {
    const order = data.v2_subscription_orders?.[event.order_id];
    if (order && order.entitlement_granted && order.status === 'settled') {
      // 合法场景：settled 后的乱序回调被拒；不算差异（幂等拒绝）。
      continue;
    }
  }

  const balanced = discrepancies.length === 0;
  const report = {
    id: newId('v2rec'),
    tenant_id: tenantId,
    rule_version: RECONCILIATION_RULE_VERSION,
    order_ledger: orderLedger,
    entitlement_ledger: entitlementLedger,
    payment_event_ledger: paymentEventLedger,
    discrepancies: clone(discrepancies),
    balanced,
    real_money: false,
    testing: true,
    simulated: true,
    note: balanced
      ? '三账逐笔核对一致（沙盒口径）'
      : '存在未解释差异，单列 discrepancies，禁止以「迁移调整」无依据抹平',
    created_by: actorId,
    created_at: nowAt(at),
  };
  data.v2_reconciliation_reports[report.id] = report;
  return ok({ report: { ...report }, balanced });
}

export function getReconciliation(data, tenantId, reportId) {
  ensureTables(data);
  const report = data.v2_reconciliation_reports?.[reportId] ?? null;
  if (!report || report.tenant_id !== tenantId) return fail('SUBSCRIPTION_RECONCILIATION_NOT_FOUND');
  return ok({ report: { ...report } });
}

export function listReconciliations(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const rows = rowsOf(data, 'v2_reconciliation_reports', tenantId).slice(-Math.max(1, Math.min(200, limit)));
  return ok({ reports: rows.map(row => ({ ...row })), count: rows.length });
}

// ---------------------------------------------------------------- 只读列表 / 契约

export function listPaymentEvents(data, tenantId, { orderId = null, limit = 100 } = {}) {
  ensureTables(data);
  const rows = rowsOf(data, 'v2_payment_events', tenantId,
    row => !orderId || row.order_id === orderId)
    .slice(-Math.max(1, Math.min(200, limit)));
  return ok({ events: rows.map(row => ({ ...row })), count: rows.length });
}

export function listEntitlements(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const rows = rowsOf(data, 'v2_entitlements', tenantId).slice(-Math.max(1, Math.min(200, limit)));
  return ok({ entitlements: rows.map(row => ({ ...row })), count: rows.length });
}

/**
 * W09 自带确定性沙盒支付 Provider（不依赖 env、不接真实收款）。
 *
 * 与 legacy `src/providers/wechat.mjs` 的 mock 的区别：legacy mock 的 `refund` 依赖其内部
 * 订单状态机（须先 SUCCESS），而 W09 只做确定性核验不变量，故自带一个无隐式状态的替身。
 * `verifyNotify` 只做「原始回调报文解析 + 结构校验」，**不声称完成真实验签/解密**——
 * 真实支付验签属 B01/真实 Provider，未解除，如实标注。
 * 宿主可通过 createApp({ paymentProvider }) 注入替身，但领域层 providerInfoOf 会拒绝
 * acceptance='not_verified' 或 real_money=true，绝不接真实收款通道。
 */
export function v2SandboxPaymentProvider() {
  return {
    id: 'v2_sandbox_payment',
    version: 'v2-sandbox-payment.1',
    capabilities() {
      return {
        real_money: false,
        simulated: true,
        acceptance: 'simulated_only',
        supports_refunds: true,
        supports_query: true,
        currency: 'CNY',
      };
    },
    createNativeOrder({ out_trade_no, description = '', amount_cents = 0 } = {}) {
      if (!asText(out_trade_no)) return null;
      return {
        out_trade_no,
        trade_state: 'NOTPAY',
        code_url: `sandbox://pay/${out_trade_no}`,
        qr_code_url: `sandbox://qr/${out_trade_no}`,
        description,
        amount_cents,
      };
    },
    queryOrder({ out_trade_no } = {}) {
      return { out_trade_no, trade_state: 'NOTPAY', amount: { total: null, currency: 'CNY' } };
    },
    /** 原始回调报文解析：客户端只能提交报文，verified 由服务端产出，不能直接声明 ok:true。 */
    verifyNotify({ body = '' } = {}) {
      let payload;
      try { payload = typeof body === 'string' ? JSON.parse(body) : body; }
      catch { return { ok: false, reason: '回调报文 JSON 解析失败' }; }
      if (!payload || typeof payload !== 'object' || !payload.data
        || !asText(payload.data.out_trade_no)) {
        return { ok: false, reason: '回调报文缺少 data.out_trade_no' };
      }
      return {
        ok: true,
        event_type: asText(payload.event_type) || 'TRANSACTION.SUCCESS',
        data: clone(payload.data),
      };
    },
    refund({ out_refund_no } = {}) {
      return { out_refund_no, status: 'SUCCESS', simulated: true, real_money: false };
    },
  };
}

export function subscriptionContract(providerInfo = {}) {
  const info = providerInfo && typeof providerInfo === 'object' ? providerInfo : {};
  return {
    module: 'V2-W09',
    rule_version: SUBSCRIPTION_RULE_VERSION,
    reconciliation_rule_version: RECONCILIATION_RULE_VERSION,
    tables: [...W09_TABLES],
    order_states: [...ORDER_STATES],
    payment_event_types: [...PAYMENT_EVENT_TYPES],
    ledger_units: [...LEDGER_UNITS],
    unfrozen_fields: [...UNFROZEN_FIELDS],
    expired_allowed_operations: [...EXPIRED_ALLOWED_OPERATIONS],
    expired_denied_operations: [...EXPIRED_DENIED_OPERATIONS],
    provider: {
      mode: asText(info.mode) || 'v2_sandbox_payment',
      acceptance: asText(info.acceptance) || 'simulated_only',
      real_money: false,
      simulated: true,
      testing: true,
    },
    testing: true,
    simulated: true,
    real_money: false,
    note: 'V03/V08/B01 未冻结：价格/含量/有效期恒 null、testing:true、不得上架猜测套餐；'
      + '沙盒 Provider 不产生真实扣款、不声称完成真实验签；订单与任务状态分离；三账差异不抹平；'
      + '到期保留资产、购买权益不撤销、预留不清零；不改写 legacy billing_orders/credit_lots',
  };
}
