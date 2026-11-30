/**
 * V2.0 W09 / P0-08 验收：订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级
 * （PRD R11；04 文档 P0-08、T13/T15；01 文档 C10/C11、A04/A06/A08、V03/V08/B01；
 *  R10 的 PAYMENT_PENDING）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 可注入 clock、自带沙盒支付 Provider、testing:true、不产生真实费用、不触碰生产数据）。
 * 与 test/r01.js-r12.js 等 V1.0 商业化编号同名不同义，不得按文件名判定需求已实现。
 * 注意：test/v2-p0-05.js 是 W05/P0-03、test/v2-p0-08.js 是 W08/P0-05，本文件是 W09/P0-08。
 *
 * 如实边界（不得宣称已解决）：V03/V08/B01 未冻结 → 价格/含量/有效期恒 null（沙盒剖面
 * 由宿主/测试注入且恒 testing:true），无真实支付/真实收款/真实验签/真实套餐上架；
 * 不改写 legacy billing_orders/payment_events/credit_lots/plans.mjs；不实现真实定时清理
 * 进程（到期按显式 at 裁决）；无生产迁移/部署、无界面贯通（P0-10）；全量 npm test 未跑、
 * 无浏览器走查、多进程崩溃恢复与生产迁移事务边界未验证。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import {
  ERROR_CATALOG, SUBSCRIPTION_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import {
  LEDGER_UNITS, appendV2Entry, v2BalanceOf, v2AllBalances,
  v2LedgerEntries, v2ReservedForTask, stableHash,
} from '../src/v2/ledger-v2.mjs';
import {
  W09_TABLES, SUBSCRIPTION_RULE_VERSION, RECONCILIATION_RULE_VERSION,
  ORDER_STATES, PAYMENT_EVENT_TYPES, EXPIRED_ALLOWED_OPERATIONS,
  EXPIRED_DENIED_OPERATIONS, UNFROZEN_FIELDS,
  upsertPlanVersion, listPlanVersions, getPlanVersion,
  createOrder, getOrder, listOrders, requestCheckout, settlePaymentNotification,
  requestRefund, evaluateExpiry, operationAllowedAfterExpiry,
  buildReconciliation, getReconciliation, listReconciliations,
  listPaymentEvents, listEntitlements,
  v2SandboxPaymentProvider, subscriptionContract,
} from '../src/v2/subscription.mjs';

const T0 = new Date('2026-11-30T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const TENANT = 'tenant_w09';
const OTHER = 'tenant_w09_other';
const LIMITS = { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 };
/** 宿主注入的沙盒剖面：仅用于 T13/T15 确定性核验，不代表 V03/V08 已冻结或真实可购买商品。 */
const PROFILE = Object.freeze({
  price_cents: 1900,
  currency: 'CNY',
  validity_days: 30,
  entitlements: { creation_point: 10, hd_download: 2 },
  gift_creation_point: 3,
  gift_validity_days: 7,
});

const blank = () => ({
  schema_version: 1,
  v2_plan_versions: {}, v2_subscription_orders: {}, v2_payment_events: {},
  v2_entitlements: {}, v2_reconciliation_reports: {},
  v2_ledger_accounts: {}, v2_ledger_lots: {}, v2_ledger_entries: {},
  v2_ledger_reservations: {},
});

const provider = () => v2SandboxPaymentProvider();

function makePlan(data, { tenantId = TENANT, profile = null, planKey = 'w09_month', at = T0 } = {}) {
  const result = upsertPlanVersion(data, {
    tenantId, planKey, displayName: 'W09 沙盒月卡', sandboxProfile: profile, at,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.plan;
}

function makeOrder(data, plan, { tenantId = TENANT, at = T0 } = {}) {
  const result = createOrder(data, { tenantId, planId: plan.id, at });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.order;
}

function checkout(data, order, { tenantId = TENANT, at = T0, injected = provider() } = {}) {
  const result = requestCheckout(data, { tenantId, orderId: order.id, provider: injected, at });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

/** 原始回调报文 → 服务端 verifyNotify 产出 verified（客户端不能声明 ok:true 绕过）。 */
function verifiedFromRaw(order, overrides = {}) {
  const data = {
    out_trade_no: order.out_trade_no,
    trade_state: 'SUCCESS',
    amount: { total: order.amount_cents, currency: order.currency },
    transaction_id: `txn_${order.id}`,
    ...overrides,
  };
  const raw = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', data });
  return provider().verifyNotify({ body: raw });
}

/** 建一个「已创建、未结账」的领域夹具（status=created，用于测结账门槛/provider 校验）。 */
function createdFixture({ profile = PROFILE, at = T0 } = {}) {
  const data = blank();
  const plan = makePlan(data, { profile, at });
  const order = makeOrder(data, plan, { at });
  return { data, plan, order, at };
}

/** 建一个已结账、可接收回调的领域夹具。 */
function settledFixture({ profile = PROFILE, at = T0 } = {}) {
  const data = blank();
  const plan = makePlan(data, { profile, at });
  const order = makeOrder(data, plan, { at });
  const co = checkout(data, order, { at });
  return { data, plan, order: co.order, at };
}

function assertNoGrant(data, tenantId = TENANT) {
  const cp = v2BalanceOf(data, tenantId, 'creation_point');
  const hd = v2BalanceOf(data, tenantId, 'hd_download');
  assert.equal(cp.available, 0, '错误回调不得发放创作点');
  assert.equal(hd.available, 0, '错误回调不得发放高清次数');
}

// ---------------------------------------------------------------- HTTP 脚手架

function request(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: {
        ...(payload ? { 'Content-Length': payload.length, 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function cookieOf(response) {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const match = /qtb_session=([^;]*)/.exec(list.find(item => item.startsWith('qtb_session=')) ?? '');
  return match ? match[1] : '';
}

async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w09-'));
  let now = T0.getTime();
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    allowScenarioInjection: true, guestLimits: LIMITS,
    // T15 到期演练需把可注入 clock 推进 31 天；默认 sessionTtlMs 仅 7 天会让会话失效
    // （首跑 10/14 的失败 14 即 SESSION_INVALID 401）。仅放宽测试会话，不改产品默认值。
    sessionTtlMs: 400 * DAY,
  });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return {
    port: address.port, dir, app, store: app.store,
    advance: ms => { now += ms; },
  };
}

async function register(port, email, tenantName) {
  const res = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { email, password: 'correct horse battery', display_name: email.split('@')[0], tenant_name: tenantName },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return { token: cookieOf(res), csrf: res.json.csrf_token, account: res.json.account, tenant: res.json.tenant };
}

const auth = (session, extra = {}) => ({
  Cookie: `qtb_session=${session.token}`,
  'X-CSRF-Token': session.csrf,
  ...extra,
});

function notifyBody(order, overrides = {}) {
  return {
    event_type: 'TRANSACTION.SUCCESS',
    data: {
      out_trade_no: order.out_trade_no,
      trade_state: 'SUCCESS',
      amount: { total: order.amount_cents, currency: order.currency },
      transaction_id: `txn_${order.id}`,
      ...overrides,
    },
  };
}

async function httpCreatePlan(port, session, { sandboxProfile = null, planKey = 'w09_month' } = {}) {
  const body = { plan_key: planKey, display_name: 'W09 沙盒月卡' };
  if (sandboxProfile !== null) body.sandbox_profile = sandboxProfile;
  const res = await request(port, '/api/v2/subscription/plans', {
    method: 'POST', headers: auth(session), body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.plan;
}

async function httpCreateOrder(port, session, planId) {
  const res = await request(port, '/api/v2/subscription/orders', {
    method: 'POST', headers: auth(session), body: { plan_id: planId },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.order;
}

async function httpCheckout(port, session, orderId) {
  const res = await request(port, `/api/v2/subscription/orders/${orderId}/checkout`, {
    method: 'POST', headers: auth(session), body: {},
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function httpNotify(port, session, orderId, body) {
  return request(port, `/api/v2/subscription/orders/${orderId}/notify`, {
    method: 'POST', headers: auth(session), body,
  });
}

// ================================================================ 领域层

test('W09 领域：契约常量、错误码分表接入、R10 十三码不变、store 5 表补齐不 bump schema', async t => {
  assert.deepEqual([...W09_TABLES], [
    'v2_plan_versions', 'v2_subscription_orders', 'v2_payment_events',
    'v2_entitlements', 'v2_reconciliation_reports',
  ]);
  assert.equal(SUBSCRIPTION_RULE_VERSION, 'v2-subscription-rule.1');
  assert.equal(RECONCILIATION_RULE_VERSION, 'v2-subscription-reconciliation.1');
  assert.deepEqual([...ORDER_STATES], [
    'created', 'pending_payment', 'paid', 'settled', 'refunded', 'expired', 'cancelled',
  ]);
  assert.deepEqual([...PAYMENT_EVENT_TYPES], [
    'order_created', 'checkout_requested', 'notify_received', 'notify_rejected',
    'order_settled', 'refund_requested', 'refund_settled', 'reconcile_required',
  ]);
  assert.equal(ORDER_STATES.includes('PAYMENT_PENDING'), false,
    'R10 任务公共状态 PAYMENT_PENDING 不是订单状态：订单状态机与任务状态机分离');
  assert.deepEqual([...LEDGER_UNITS], ['creation_point', 'hd_download']);

  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 十三码键集合不变');
  assert.equal(Object.keys(SUBSCRIPTION_ERROR_CATALOG).length, 19);
  assert.equal(lookupErrorCode('SUBSCRIPTION_NOTIFY_AMOUNT_MISMATCH').status, 422);
  assert.equal(lookupErrorCode('SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID').status, 401);
  assert.equal(lookupErrorCode('SUBSCRIPTION_REAL_PAYMENT_NOT_VERIFIED').status, 503);
  assert.equal(lookupErrorCode('SUBSCRIPTION_PLAN_NOT_FROZEN').status, 409);
  assert.equal(lookupErrorCode('SUBSCRIPTION_RECONCILIATION_NOT_FOUND').status, 404);
  assert.equal(lookupErrorCode('PAYMENT_PENDING').status, 202, '复用 R10 已登记码');
  assert.equal(lookupErrorCode('__UNREGISTERED__').status, 500, '未知码安全回退');

  const contract = subscriptionContract({ mode: 'v2_sandbox_payment', acceptance: 'simulated_only' });
  assert.equal(contract.module, 'V2-W09');
  assert.equal(contract.testing, true);
  assert.equal(contract.real_money, false);
  assert.equal(contract.tables.length, 5);
  assert.deepEqual(contract.order_states, [...ORDER_STATES]);
  assert.deepEqual(contract.unfrozen_fields, [...UNFROZEN_FIELDS]);
  assert.equal(contract.provider.acceptance, 'simulated_only');
  assert.match(contract.note, /V03\/V08\/B01/);

  // store 新增 5 表：缺表按空表补齐，schema_version 仍为 1
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w09-store-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const store = createStore({ dir });
  const snapshot = await store.read(data => data);
  assert.equal(W09_TABLES.filter(table => Object.hasOwn(snapshot, table)).length, 5);
  assert.equal(snapshot.schema_version, 1, '新增表不 bump schema_version');
});

test('W09 领域/R11：配置版本化、V03/V08 未冻结恒 null、拒绝「产品已定价」后门、沙盒剖面校验', () => {
  const data = blank();
  const missing = upsertPlanVersion(data, { tenantId: TENANT, planKey: '', at: T0 });
  assert.equal(missing.code, 'SUBSCRIPTION_PLAN_KEY_REQUIRED');

  // 默认（无沙盒剖面）：商业数字恒 null、不可结账、testing:true；不接受 frozen/purchasable 后门。
  const def = makePlan(data, { planKey: 'w09_default', at: T0 });
  assert.equal(def.price_cents, null);
  assert.equal(def.currency, null);
  assert.equal(def.entitlements, null);
  assert.equal(def.validity_days, null);
  assert.equal(def.sandbox_checkout_enabled, false);
  assert.equal(def.product_values_frozen, false, '代码不得声明产品已定价');
  assert.equal(def.testing, true);
  assert.equal(def.simulated, true);
  assert.equal(def.real_money, false);
  assert.equal(def.sandbox_profile, null);
  assert.match(def.config_version, /^v2-plan\./);
  assert.equal(def.effective_from, T0.toISOString());
  assert.deepEqual(def.unfrozen_fields, [...UNFROZEN_FIELDS]);

  // 试图用顶层字段开后门（upsertPlanVersion 不接收 frozen/purchasable/price_cents），结果仍恒未冻结。
  const backdoor = upsertPlanVersion(data, {
    tenantId: TENANT, planKey: 'w09_backdoor', frozen: true, purchasable: true,
    price_cents: 999, currency: 'CNY', at: T0,
  });
  assert.equal(backdoor.ok, true);
  assert.equal(backdoor.plan.product_values_frozen, false);
  assert.equal(backdoor.plan.sandbox_checkout_enabled, false);
  assert.equal(backdoor.plan.price_cents, null);

  // 沙盒剖面校验：结构不完整 / 权益非正 / 赠点不成对一律拒绝。
  const cases = [
    { price_cents: 1900, currency: 'CNY', validity_days: 30, entitlements: { creation_point: 10, hd_download: 2 } }, // 合法
    { currency: 'CNY', validity_days: 30, entitlements: { creation_point: 10, hd_download: 2 } },
    { price_cents: 1900, currency: '', validity_days: 30, entitlements: { creation_point: 10, hd_download: 2 } },
    { price_cents: 1900, currency: 'CNY', validity_days: 0, entitlements: { creation_point: 10, hd_download: 2 } },
    { price_cents: 1900, currency: 'CNY', validity_days: 30, entitlements: { creation_point: 0, hd_download: 0 } },
    { price_cents: 1900, currency: 'CNY', validity_days: 30, entitlements: { creation_point: 10, hd_download: 2 }, gift_creation_point: 3 },
    { ...PROFILE, gift_creation_point: 0, gift_validity_days: 7 },
  ];
  const expected = [true, false, false, false, false, false, false];
  cases.forEach((profile, index) => {
    const r = upsertPlanVersion(data, {
      tenantId: TENANT, planKey: `w09_profile_${index}`, sandboxProfile: profile, at: T0,
    });
    assert.equal(r.ok, expected[index], `case ${index}: ${JSON.stringify(r)}`);
    if (!r.ok) assert.equal(r.code, 'SUBSCRIPTION_SANDBOX_PROFILE_INVALID');
  });

  // 合法剖面：金额/含量来自宿主注入，恒标 testing:true / 未冻结。
  const sandbox = makePlan(data, { profile: PROFILE, planKey: 'w09_sandbox', at: T0 });
  assert.equal(sandbox.price_cents, 1900);
  assert.equal(sandbox.currency, 'CNY');
  assert.deepEqual(sandbox.entitlements, { creation_point: 10, hd_download: 2 });
  assert.equal(sandbox.validity_days, 30);
  assert.equal(sandbox.sandbox_checkout_enabled, true);
  assert.equal(sandbox.product_values_frozen, false);
  assert.equal(sandbox.testing, true);
  assert.equal(sandbox.sandbox_profile.gift.creation_point, 3);
  assert.equal(sandbox.sandbox_profile.gift.validity_days, 7);
  assert.notEqual(sandbox.config_version, def.config_version, '不同配置版本有独立版本号');

  // 列表 / 详情 / 跨租户隔离
  const listed = listPlanVersions(data, TENANT);
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 4, 'default / backdoor / 1 个合法剖面 / sandbox');
  assert.equal(getPlanVersion(data, TENANT, sandbox.id).ok, true);
  assert.equal(getPlanVersion(data, OTHER, sandbox.id).code, 'SUBSCRIPTION_PLAN_NOT_FOUND');
});

test('W09 领域/R11：订单绑定冻结快照、配置更新不影响既有订单、订单与任务状态分离、跨租户隔离', () => {
  const data = blank();
  const plan = makePlan(data, { profile: PROFILE, at: T0 });
  const order = makeOrder(data, plan, { at: T0 });
  assert.equal(order.status, 'created');
  assert.equal(order.amount_cents, 1900);
  assert.equal(order.currency, 'CNY');
  assert.equal(order.payment_pending, false, 'PAYMENT_PENDING 不改变订单状态');
  assert.equal(order.testing, true);
  assert.equal(order.real_money, false);
  assert.equal(order.plan_snapshot.config_version, plan.config_version);
  assert.equal(order.config_hash, stableHash(order.plan_snapshot));
  assert.equal(order.plan_snapshot.sandbox_checkout_enabled, true);

  // 配置更新（同 planKey 新版本）不影响既有订单冻结快照。
  const configHashBefore = order.config_hash;
  const snapshotBefore = structuredClone(order.plan_snapshot);
  makePlan(data, { profile: { ...PROFILE, price_cents: 9900 }, planKey: 'w09_month', at: T0 });
  const after = getOrder(data, TENANT, order.id);
  assert.equal(after.ok, true);
  assert.equal(after.order.config_hash, configHashBefore, '既有订单冻结快照不变');
  assert.deepEqual(after.order.plan_snapshot, snapshotBefore);

  // 无剖面配置：订单可创建（内部试用记录），但金额恒 null、不可结账。
  const unfrozen = makePlan(data, { planKey: 'w09_unfrozen', at: T0 });
  const plainOrder = makeOrder(data, unfrozen, { at: T0 });
  assert.equal(plainOrder.amount_cents, null);
  assert.equal(plainOrder.currency, null);
  assert.equal(plainOrder.plan_snapshot.sandbox_checkout_enabled, false);
  const refused = requestCheckout(data, {
    tenantId: TENANT, orderId: plainOrder.id, provider: provider(), at: T0,
  });
  assert.equal(refused.code, 'SUBSCRIPTION_PLAN_NOT_FROZEN', '不得上架猜测套餐 / 不得静默放行');

  // 跨租户：不泄漏存在性
  assert.equal(createOrder(data, { tenantId: OTHER, planId: plan.id, at: T0 }).code,
    'SUBSCRIPTION_PLAN_NOT_FOUND');
  assert.equal(getOrder(data, OTHER, order.id).code, 'SUBSCRIPTION_ORDER_NOT_FOUND');
  assert.equal(listOrders(data, OTHER).count, 0);
  assert.equal(listOrders(data, TENANT).count, 2);

  // 订单创建事件已落 append-only 审计
  const events = listPaymentEvents(data, TENANT, { orderId: order.id });
  assert.equal(events.ok, true);
  assert.ok(events.events.some(event => event.type === 'order_created'));
});

test('W09 领域/R11/T13：结账门槛、幂等下单、真实未验收 Provider 入口不可用', () => {
  const data = blank();
  const plan = makePlan(data, { profile: PROFILE, at: T0 });
  const order = makeOrder(data, plan, { at: T0 });

  const first = checkout(data, order, { at: T0 });
  assert.equal(first.idempotent, false);
  assert.equal(first.order.status, 'pending_payment');
  assert.equal(first.order.payment_pending, true);
  assert.ok(first.order.out_trade_no, '沙盒下单产出商户订单号');
  assert.equal(first.checkout.out_trade_no, first.order.out_trade_no);
  assert.equal(first.checkout.real_money, false);
  assert.equal(first.checkout.simulated, true);
  assert.equal(first.checkout.testing, true);
  assert.equal(first.checkout.amount_cents, 1900);
  assert.equal(first.checkout.currency, 'CNY');
  assert.equal(first.checkout.acceptance, 'simulated_only');

  const again = checkout(data, order, { at: T0 });
  assert.equal(again.idempotent, true, '重复结账不重复下单');
  assert.equal(again.checkout, null);
  assert.equal(again.order.out_trade_no, first.order.out_trade_no);

  // 真实收款 Provider（acceptance=not_verified / real_money=true）一律拒绝，绝不接真实通道。
  // 注意：必须用「未结账」订单 —— 已 pending_payment 且带 out_trade_no 的订单会命中
  // requestCheckout 的幂等短路，根本走不到 providerInfoOf 校验（首跑 10/14 的失败 4 即此因）。
  const unverified = { ...provider(), id: 'wechat_native', capabilities: () => ({ acceptance: 'not_verified', real_money: true }) };
  const fresh = createdFixture();
  assert.equal(requestCheckout(fresh.data, {
    tenantId: TENANT, orderId: fresh.order.id, provider: unverified, at: T0,
  }).code, 'SUBSCRIPTION_REAL_PAYMENT_NOT_VERIFIED');
  const noProvider = createdFixture();
  assert.equal(requestCheckout(noProvider.data, {
    tenantId: TENANT, orderId: noProvider.order.id, provider: null, at: T0,
  }).code, 'SUBSCRIPTION_PAYMENT_PROVIDER_REQUIRED');

  const events = listPaymentEvents(data, TENANT, { orderId: order.id });
  assert.ok(events.events.some(event => event.type === 'checkout_requested'));
});

test('W09 领域/T13：核验链逐项拒绝（假签名/错单号/错金额/错币种/错配置/错归属/缺交易号/交易号复用）不发权益', () => {
  const rejectCases = [
    ['假签名：verified 缺失', () => null, 'SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID'],
    ['假签名：verified.ok=false', () => ({ ok: false }), 'SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID'],
    ['假签名：verified.data 缺失', () => ({ ok: true }), 'SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID'],
    ['错订单号', o => verifiedFromRaw(o, { out_trade_no: 'WRONG_TRADE_NO' }), 'SUBSCRIPTION_NOTIFY_ORDER_MISMATCH'],
    ['错金额', o => verifiedFromRaw(o, { amount: { total: 1901, currency: 'CNY' } }), 'SUBSCRIPTION_NOTIFY_AMOUNT_MISMATCH'],
    ['错币种', o => verifiedFromRaw(o, { amount: { total: 1900, currency: 'USD' } }), 'SUBSCRIPTION_NOTIFY_CURRENCY_MISMATCH'],
    ['错商品配置', o => verifiedFromRaw(o, { plan_id: 'v2plan_other' }), 'SUBSCRIPTION_NOTIFY_CONFIG_MISMATCH'],
    ['错订单归属', o => verifiedFromRaw(o, { tenant_id: OTHER }), 'SUBSCRIPTION_NOTIFY_TENANT_MISMATCH'],
    ['缺交易号', o => verifiedFromRaw(o, { transaction_id: '' }), 'SUBSCRIPTION_NOTIFY_TRANSACTION_REQUIRED'],
  ];
  for (const [label, build, expectedCode] of rejectCases) {
    const fixture = settledFixture();
    const verified = build(fixture.order);
    const result = settlePaymentNotification(fixture.data, {
      tenantId: TENANT, orderId: fixture.order.id, verified, at: T0,
    });
    assert.equal(result.ok, false, `${label}: ${JSON.stringify(result)}`);
    assert.equal(result.code, expectedCode, label);
    assertNoGrant(fixture.data);
    const order = getOrder(fixture.data, TENANT, fixture.order.id).order;
    assert.equal(order.status, 'pending_payment', `${label}: 订单不得被结算`);
    assert.equal(order.entitlement_granted, false);
    const events = listPaymentEvents(fixture.data, TENANT, { orderId: fixture.order.id });
    assert.ok(events.events.some(e => e.type === 'notify_rejected'), `${label}: 拒绝事件落 append-only 审计`);
  }

  // 交易号跨订单复用一律拒绝，且不发第二份权益。
  {
    const data = blank();
    const plan = makePlan(data, { profile: PROFILE, at: T0 });
    const o1 = checkout(data, makeOrder(data, plan, { at: T0 }), { at: T0 }).order;
    const o2 = checkout(data, makeOrder(data, plan, { at: T0 }), { at: T0 }).order;
    const shared = 'txn_shared_001';
    const s1 = settlePaymentNotification(data, {
      tenantId: TENANT, orderId: o1.id, verified: verifiedFromRaw(o1, { transaction_id: shared }), at: T0,
    });
    assert.equal(s1.ok, true);
    assert.equal(s1.granted, true);
    const s2 = settlePaymentNotification(data, {
      tenantId: TENANT, orderId: o2.id, verified: verifiedFromRaw(o2, { transaction_id: shared }), at: T0,
    });
    assert.equal(s2.code, 'SUBSCRIPTION_TRANSACTION_REUSED');
    const cp = v2BalanceOf(data, TENANT, 'creation_point');
    assert.equal(cp.available, 13, '复用交易号不得发放第二份权益');
  }
});

test('W09 领域/T13：未知交易状态标待核实不盲重试；正确核验发放双单位权益；重复/乱序只发一次', () => {
  // 未知状态：不发权益、不盲重试、落 reconcile_required 事件。
  {
    const fixture = settledFixture();
    const result = settlePaymentNotification(fixture.data, {
      tenantId: TENANT, orderId: fixture.order.id,
      verified: verifiedFromRaw(fixture.order, { trade_state: 'USERPAYING' }), at: T0,
    });
    assert.equal(result.ok, true);
    assert.equal(result.settled, false);
    assert.equal(result.granted, false);
    assert.equal(result.reconcile_required, true);
    assertNoGrant(fixture.data);
    assert.equal(getOrder(fixture.data, TENANT, fixture.order.id).order.reconcile_required, true);
    const events = listPaymentEvents(fixture.data, TENANT, { orderId: fixture.order.id });
    assert.ok(events.events.some(e => e.type === 'reconcile_required'));
  }

  // 正确核验：发放购买双单位 + 独立赠点批次，购买批次 expires_at 恒 null。
  const fixture = settledFixture();
  const settled = settlePaymentNotification(fixture.data, {
    tenantId: TENANT, orderId: fixture.order.id,
    verified: verifiedFromRaw(fixture.order), at: T0,
  });
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.equal(settled.settled, true);
  assert.equal(settled.granted, true);
  assert.equal(settled.idempotent, false);
  assert.equal(settled.grants.length, 3);
  const purchased = settled.grants.filter(g => g.lot_kind === 'purchased');
  const gift = settled.grants.filter(g => g.lot_kind === 'gift');
  assert.equal(purchased.length, 2);
  assert.equal(gift.length, 1);
  for (const grant of purchased) assert.equal(grant.lot_expires_at, null, '购买权益不臆造有效期（V08 未冻结）');
  assert.ok(gift[0].lot_expires_at, '赠点按独立周期到期（A06）');

  const entitlements = listEntitlements(fixture.data, TENANT);
  assert.equal(entitlements.count, 1);
  assert.equal(entitlements.entitlements[0].status, 'active');
  assert.ok(entitlements.entitlements[0].period_end, '会员资格周期只控制高级功能');
  assert.equal(entitlements.entitlements[0].testing, true);

  const cp = v2BalanceOf(fixture.data, TENANT, 'creation_point');
  const hd = v2BalanceOf(fixture.data, TENANT, 'hd_download');
  assert.equal(cp.available, 13, '10 购买 + 3 赠点');
  assert.equal(hd.available, 2);
  assert.equal(cp.lots.filter(l => l.kind === 'purchased').length, 1);
  assert.equal(cp.lots.filter(l => l.kind === 'gift').length, 1);

  // 重复回调（同交易号）与乱序回调（不同交易号）均幂等，只发一次权益。
  const duplicate = settlePaymentNotification(fixture.data, {
    tenantId: TENANT, orderId: fixture.order.id,
    verified: verifiedFromRaw(fixture.order), at: T0,
  });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.settled, true);
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.granted, false);
  const outOfOrder = settlePaymentNotification(fixture.data, {
    tenantId: TENANT, orderId: fixture.order.id,
    verified: verifiedFromRaw(fixture.order, { transaction_id: 'txn_later' }), at: T0,
  });
  assert.equal(outOfOrder.ok, true);
  assert.equal(outOfOrder.idempotent, true);
  assert.equal(v2BalanceOf(fixture.data, TENANT, 'creation_point').available, 13, '重复/乱序不双发');

  // 历史账只含 3 条订阅 grant，无重复条目。
  const entries = v2LedgerEntries(fixture.data, TENANT, { limit: 200 });
  const grantEntries = entries.entries.filter(e => String(e.unique_operation_key).startsWith('v2-subscription-order:'));
  assert.equal(grantEntries.length, 3);
});

test('W09 领域/R11：退款做反向账目不改历史账、异常/未知结果标待核实、V08 未冻结不臆造扣回', () => {
  const good = settledFixture();
  settlePaymentNotification(good.data, {
    tenantId: TENANT, orderId: good.order.id, verified: verifiedFromRaw(good.order), at: T0,
  });
  const before = v2LedgerEntries(good.data, TENANT, { limit: 200 }).entries.length;
  const refunded = requestRefund(good.data, {
    tenantId: TENANT, orderId: good.order.id, reason: '沙盒退款核验', provider: provider(), at: T0,
  });
  assert.equal(refunded.ok, true, JSON.stringify(refunded));
  assert.equal(refunded.refunded, true);
  assert.equal(refunded.reversal.mode, 'reverse_entry_only');
  assert.equal(refunded.reversal.ledger_history_modified, false);
  assert.equal(refunded.reversal.entitlement_recovery, 'deferred_until_V08_frozen');
  assert.equal(getOrder(good.data, TENANT, good.order.id).order.status, 'refunded');
  const after = v2LedgerEntries(good.data, TENANT, { limit: 200 }).entries;
  assert.equal(after.length, before, '退款不追加账本 entry、不改写历史账');
  assert.equal(after.some(e => e.type === 'refund'), false);
  const events = listPaymentEvents(good.data, TENANT, { orderId: good.order.id });
  assert.ok(events.events.some(e => e.type === 'refund_requested'));
  assert.ok(events.events.some(e => e.type === 'refund_settled'));

  // 未结算订单不得退款
  const pending = settledFixture();
  assert.equal(requestRefund(pending.data, {
    tenantId: TENANT, orderId: pending.order.id, provider: provider(), at: T0,
  }).code, 'SUBSCRIPTION_ORDER_STATE_INVALID');

  // 故障注入：ABNORMAL 与未知结果均不盲重试、权益继续冻结。
  for (const status of ['ABNORMAL', 'WEIRD_UNKNOWN']) {
    const fixture = settledFixture();
    settlePaymentNotification(fixture.data, {
      tenantId: TENANT, orderId: fixture.order.id, verified: verifiedFromRaw(fixture.order), at: T0,
    });
    const injected = { ...provider(), refund: args => ({ ...provider().refund(args), status }) };
    const result = requestRefund(fixture.data, {
      tenantId: TENANT, orderId: fixture.order.id, provider: injected, at: T0,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.refunded, false);
    assert.equal(v2BalanceOf(fixture.data, TENANT, 'creation_point').available, 13, '异常退款不撤销已发权益');
    const evs = listPaymentEvents(fixture.data, TENANT, { orderId: fixture.order.id });
    if (status === 'WEIRD_UNKNOWN') {
      assert.equal(result.reconcile_required, true);
      assert.ok(evs.events.some(e => e.type === 'reconcile_required'), '未知结果标待核实不盲重试');
    }
  }
});

test('W09 领域/T13/T15：三账对账 balanced 与差异不抹平、报告隔离', () => {
  const fixture = settledFixture();
  settlePaymentNotification(fixture.data, {
    tenantId: TENANT, orderId: fixture.order.id, verified: verifiedFromRaw(fixture.order), at: T0,
  });
  const rec = buildReconciliation(fixture.data, { tenantId: TENANT, at: T0 });
  assert.equal(rec.ok, true);
  assert.equal(rec.balanced, true);
  assert.deepEqual(rec.report.discrepancies, []);
  assert.equal(rec.report.rule_version, RECONCILIATION_RULE_VERSION);
  assert.equal(rec.report.order_ledger.orders_total, 1);
  assert.equal(rec.report.order_ledger.expected_cents, 1900);
  assert.equal(rec.report.order_ledger.received_cents, 1900);
  assert.equal(rec.report.order_ledger.real_money, false);
  assert.equal(rec.report.order_ledger.testing, true);
  assert.equal(rec.report.entitlement_ledger.units.creation_point.available, 13);
  assert.equal(rec.report.entitlement_ledger.units.hd_download.available, 2);
  assert.equal(rec.report.entitlement_ledger.grants_from_orders, 3);
  assert.equal(rec.report.payment_event_ledger.append_only, true);
  assert.ok(rec.report.payment_event_ledger.by_type.order_settled >= 1);
  assert.equal(getReconciliation(fixture.data, TENANT, rec.report.id).ok, true);
  assert.equal(getReconciliation(fixture.data, OTHER, rec.report.id).code,
    'SUBSCRIPTION_RECONCILIATION_NOT_FOUND');
  assert.equal(listReconciliations(fixture.data, OTHER).count, 0);

  // 差异不抹平：人为破坏账目后必须单列 discrepancies、balanced=false。
  // 场景 A：破坏订单字段（缺交易号 + 缺权益发放标记，entitlement_granted=false）。
  const broken = settledFixture();
  settlePaymentNotification(broken.data, {
    tenantId: TENANT, orderId: broken.order.id, verified: verifiedFromRaw(broken.order), at: T0,
  });
  const row = Object.values(broken.data.v2_subscription_orders)[0];
  row.transaction_id = null;              // 已结算订单缺交易号
  row.entitlement_granted = false;        // 已结算订单缺权益发放标记
  const diff = buildReconciliation(broken.data, { tenantId: TENANT, at: T0 });
  assert.equal(diff.balanced, false);
  const kindsA = diff.report.discrepancies.map(item => item.kind);
  assert.ok(kindsA.includes('order_missing_transaction'));
  assert.ok(kindsA.includes('order_settled_without_entitlement'));
  assert.match(diff.report.note, /禁止|不得|不/);

  // 场景 B：保留 entitlement_granted=true，但删掉该订单的 grant 台账条目 ——
  // entitlement_grant_missing 只针对「标记为已发放」的订单逐单位核对，
  // 故须让订单仍在检查集合内（首跑 10/14 的失败 8 即把标记改 false 反而排除了订单）。
  const broken2 = settledFixture();
  settlePaymentNotification(broken2.data, {
    tenantId: TENANT, orderId: broken2.order.id, verified: verifiedFromRaw(broken2.order), at: T0,
  });
  const prefix = `v2-subscription-order:${broken2.order.id}:`;
  for (const [entryId, entry] of Object.entries(broken2.data.v2_ledger_entries)) {
    if (String(entry.unique_operation_key).startsWith(prefix)) {
      delete broken2.data.v2_ledger_entries[entryId];
    }
  }
  const diff2 = buildReconciliation(broken2.data, { tenantId: TENANT, at: T0 });
  assert.equal(diff2.balanced, false);
  const kindsB = diff2.report.discrepancies.map(item => item.kind);
  assert.ok(kindsB.includes('entitlement_grant_missing'));
  assert.ok(kindsB.filter(k => k === 'entitlement_grant_missing').length >= 2,
    '双单位各自逐笔核对，差异不合并抹平');
});

test('W09 领域/T15：赠点独立到期、购买权益不撤销、会员到期降级、预留不清零、重跑幂等', () => {
  const fixture = settledFixture();
  settlePaymentNotification(fixture.data, {
    tenantId: TENANT, orderId: fixture.order.id, verified: verifiedFromRaw(fixture.order), at: T0,
  });

  // 模拟任务预留（T15「预留额度不被到期任务同时清除」）：预留 2 个高清次数。
  const reserved = appendV2Entry(fixture.data, {
    type: 'reserve', unit: 'hd_download', amount: 2, tenantId: TENANT,
    taskId: 'task_t15', uniqueOperationKey: 'w09-t15-reserve-hd', at: T0,
  });
  assert.equal(reserved.ok, true, JSON.stringify(reserved));
  assert.equal(v2ReservedForTask(fixture.data, TENANT, 'hd_download', 'task_t15'), 2);

  // 未到期：高级功能放行
  assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, 'draft_and_produce', T0).allowed, true);
  assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, 'unknown_operation', T0).reason,
    'UNKNOWN_OPERATION');

  // 赠点到期（+8 天，会员 30 天周期未到）：只回收赠点批次，购买批次跳过。
  const giftAt = new Date(T0.getTime() + 8 * DAY);
  const giftExpiry = evaluateExpiry(fixture.data, { tenantId: TENANT, at: giftAt });
  assert.equal(giftExpiry.ok, true);
  assert.equal(giftExpiry.deactivated, 0, '会员未到期不降级');
  assert.equal(giftExpiry.expired_by_unit.creation_point, 3, '只回收赠点 3');
  assert.equal(giftExpiry.purchased_lots_skipped, 2, '购买 cp + 购买 hd 两个批次跳过');
  assert.equal(giftExpiry.reservations_untouched, true);
  assert.equal(giftExpiry.assets_retained, true);
  assert.equal(v2BalanceOf(fixture.data, TENANT, 'creation_point').available, 10, '购买 10 保留');
  assert.equal(v2ReservedForTask(fixture.data, TENANT, 'hd_download', 'task_t15'), 2, '预留不清零');

  // 会员到期（+31 天）：关闭高级功能、保留资产、购买权益不撤销、预留仍不清零。
  const memberAt = new Date(T0.getTime() + 31 * DAY);
  const memberExpiry = evaluateExpiry(fixture.data, { tenantId: TENANT, at: memberAt });
  assert.equal(memberExpiry.deactivated, 1);
  assert.equal(memberExpiry.expired_by_unit.creation_point, 0, '赠点已回收，不重复扣减');
  assert.equal(memberExpiry.purchased_lots_skipped, 2);
  assert.equal(memberExpiry.reservations_untouched, true);
  assert.equal(memberExpiry.reserved_snapshot.hd_download, 2);
  assert.equal(v2BalanceOf(fixture.data, TENANT, 'creation_point').available, 10,
    'R11：已有购买权益不因会员到期撤销');
  assert.equal(v2BalanceOf(fixture.data, TENANT, 'hd_download').available, 0);
  assert.equal(v2ReservedForTask(fixture.data, TENANT, 'hd_download', 'task_t15'), 2);
  const entitlements = listEntitlements(fixture.data, TENANT);
  assert.equal(entitlements.entitlements[0].status, 'expired');
  assert.equal(entitlements.entitlements[0].assets_retained, true);
  assert.equal(entitlements.entitlements[0].advanced_features_closed, true);
  assert.equal(entitlements.entitlements[0].new_creation_blocked, true);

  // 重跑幂等：不重复降级、不重复扣减。
  const replay = evaluateExpiry(fixture.data, { tenantId: TENANT, at: memberAt });
  assert.equal(replay.deactivated, 0);
  assert.equal(replay.expired_by_unit.creation_point, 0);
  assert.equal(v2BalanceOf(fixture.data, TENANT, 'creation_point').available, 10);

  // 到期降级后的能力裁决：只读/已有合法权益下载放行，高级功能一律拒绝。
  assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, 'view_assets', memberAt).allowed, true);
  assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, 'view_assets', memberAt).reason,
    'EXPIRED_READ_ONLY_ALLOWED');
  assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, 'download_authorized', memberAt).allowed, true);
  for (const operation of EXPIRED_DENIED_OPERATIONS) {
    const decision = operationAllowedAfterExpiry(fixture.data, TENANT, operation, memberAt);
    assert.equal(decision.allowed, false, `${operation} 到期后必须关闭`);
    assert.equal(decision.reason, 'EXPIRED_ADVANCED_CLOSED');
  }
  for (const operation of EXPIRED_ALLOWED_OPERATIONS) {
    assert.equal(operationAllowedAfterExpiry(fixture.data, TENANT, operation, memberAt).allowed, true);
  }

  // 到期后三账仍可核对（沙盒口径），无「迁移调整」抹平。
  const after = buildReconciliation(fixture.data, { tenantId: TENANT, at: memberAt });
  assert.equal(after.balanced, true);
  assert.deepEqual(after.report.discrepancies, []);
});

test('W09 领域：沙盒 Provider 确定性、能力边界、回调报文结构校验', () => {
  const p = provider();
  const caps = p.capabilities();
  assert.equal(caps.real_money, false);
  assert.equal(caps.simulated, true);
  assert.equal(caps.acceptance, 'simulated_only');
  assert.equal(p.id, 'v2_sandbox_payment');

  assert.equal(p.verifyNotify({ body: '{not json' }).ok, false);
  assert.equal(p.verifyNotify({ body: JSON.stringify({ data: {} }) }).ok, false,
    '缺少 data.out_trade_no 的报文验签失败');
  const ok = p.verifyNotify({ body: JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', data: { out_trade_no: 'V2ABC' } }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.out_trade_no, 'V2ABC');
  assert.equal(ok.event_type, 'TRANSACTION.SUCCESS');

  const native = p.createNativeOrder({ out_trade_no: 'V2ABC', amount_cents: 1900 });
  assert.equal(native.trade_state, 'NOTPAY');
  assert.match(native.code_url, /^sandbox:\/\/pay\//);
  const refund = p.refund({ out_refund_no: 'V2RF1' });
  assert.equal(refund.simulated, true);
  assert.equal(refund.real_money, false);
});

// ================================================================ HTTP 层

test('W09 HTTP：契约、未认证 401、CSRF 拒绝、错误码分表状态、跨租户 404', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w09-contract@example.test', 'W09 契约空间');

  const contract = await request(port, '/api/v2/subscription/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200, JSON.stringify(contract.json));
  assert.equal(contract.json.module, 'V2-W09');
  assert.equal(contract.json.testing, true);
  assert.equal(contract.json.real_money, false);
  assert.equal(contract.json.tables.length, 5);
  assert.equal(contract.json.provider.acceptance, 'simulated_only');
  assert.equal(contract.json.order_states.length, 7);

  const unauth = await request(port, '/api/v2/subscription/contract');
  assert.equal(unauth.status, 401, JSON.stringify(unauth.json));
  const noCsrf = await request(port, '/api/v2/subscription/plans', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}` }, body: { plan_key: 'x' },
  });
  assert.ok([401, 403].includes(noCsrf.status), `CSRF 应拒绝：${JSON.stringify(noCsrf.json)}`);

  // 错误码分表接入生效：缺 plan_key → 422；无剖面结账 → 409 PLAN_NOT_FROZEN。
  const missingKey = await request(port, '/api/v2/subscription/plans', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(missingKey.status, 422);
  assert.equal(missingKey.json.code, 'SUBSCRIPTION_PLAN_KEY_REQUIRED');
  const plain = await httpCreatePlan(port, owner, { planKey: 'w09_plain' });
  const plainOrder = await httpCreateOrder(port, owner, plain.id);
  const blocked = await request(port, `/api/v2/subscription/orders/${plainOrder.id}/checkout`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.equal(blocked.json.code, 'SUBSCRIPTION_PLAN_NOT_FROZEN');

  // 跨租户订单/配置按「不存在」处理（不泄漏存在性）。
  const other = await register(port, 'w09-other@example.test', 'W09 他人空间');
  const crossOrder = await request(port, `/api/v2/subscription/orders/${plainOrder.id}`, { headers: auth(other) });
  assert.equal(crossOrder.status, 404);
  assert.equal(crossOrder.json.code, 'SUBSCRIPTION_ORDER_NOT_FOUND');
  const crossPlan = await request(port, `/api/v2/subscription/plans/${plain.id}`, { headers: auth(other) });
  assert.equal(crossPlan.status, 404);
  assert.equal(crossPlan.json.code, 'SUBSCRIPTION_PLAN_NOT_FOUND');
});

test('W09 HTTP/T13：完整链路 + 错误回调审计落盘回归 + 三账对账 + 只读列表 + 5 表持久化', async t => {
  const { port, dir, store } = await running(t);
  const owner = await register(port, 'w09-chain@example.test', 'W09 链路空间');

  const plan = await httpCreatePlan(port, owner, { sandboxProfile: PROFILE });
  assert.equal(plan.sandbox_checkout_enabled, true);
  assert.equal(plan.product_values_frozen, false);
  assert.equal(plan.testing, true);
  assert.equal(plan.price_cents, 1900);

  const order = await httpCreateOrder(port, owner, plan.id);
  assert.equal(order.status, 'created');
  assert.equal(order.amount_cents, 1900);
  assert.equal(order.currency, 'CNY');
  assert.equal(order.plan_snapshot.config_version, plan.config_version);

  const co = await httpCheckout(port, owner, order.id);
  assert.equal(co.order.status, 'pending_payment');
  assert.equal(co.checkout.real_money, false);
  assert.equal(co.checkout.testing, true);
  const target = co.order;

  // 假回调：缺 data.out_trade_no → 验签层拒绝（401），不发权益。
  const fake = await httpNotify(port, owner, order.id, { event_type: 'TRANSACTION.SUCCESS', data: {} });
  assert.equal(fake.status, 401, JSON.stringify(fake.json));
  assert.equal(fake.json.code, 'SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID');

  // 错误金额回调 → 422，且**必须落 notify_rejected 审计事件**（本次修复的回归断言：
  // store.mutate 在 mutator 抛错时会整体回滚，故错误回调不能再在 mutate 内 v2Guard 抛错）。
  const wrongAmount = await httpNotify(port, owner, order.id,
    notifyBody(target, { amount: { total: 1901, currency: 'CNY' } }));
  assert.equal(wrongAmount.status, 422, JSON.stringify(wrongAmount.json));
  assert.equal(wrongAmount.json.code, 'SUBSCRIPTION_NOTIFY_AMOUNT_MISMATCH');
  const rejectedEvents = await request(port,
    `/api/v2/subscription/events?order_id=${encodeURIComponent(order.id)}`, { headers: auth(owner) });
  assert.equal(rejectedEvents.status, 200);
  assert.ok(rejectedEvents.json.events.some(e => e.type === 'notify_received'),
    '错误回调的 notify_received 事件必须落盘');
  assert.ok(rejectedEvents.json.events.some(e => e.type === 'notify_rejected'),
    '错误回调的 notify_rejected 事件必须落盘（append-only 审计不被回滚吞掉）');
  const stillPending = await request(port, `/api/v2/subscription/orders/${order.id}`, { headers: auth(owner) });
  assert.equal(stillPending.json.order.status, 'pending_payment', '错误回调不得结算订单');
  assert.equal(stillPending.json.order.entitlement_granted, false);

  // 正确回调 → settled，发放 3 个权益批次。
  const settled = await httpNotify(port, owner, order.id, notifyBody(target));
  assert.equal(settled.status, 200, JSON.stringify(settled.json));
  assert.equal(settled.json.settled, true);
  assert.equal(settled.json.granted, true);
  assert.equal(settled.json.grants.length, 3);

  // 重复回调 → 幂等，不双发。
  const duplicate = await httpNotify(port, owner, order.id, notifyBody(target));
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.json.idempotent, true);
  assert.equal(duplicate.json.granted, false);

  // 三账对账 balanced=true，差异为空。
  const rec = await request(port, '/api/v2/subscription/reconciliations', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(rec.status, 201, JSON.stringify(rec.json));
  assert.equal(rec.json.balanced, true);
  assert.equal(rec.json.report.discrepancies.length, 0);
  assert.equal(rec.json.report.order_ledger.received_cents, 1900);
  assert.equal(rec.json.report.entitlement_ledger.units.creation_point.available, 13);

  // 只读列表：契约/订单/配置/报告/事件/权益/策略。
  for (const [route, key] of [
    ['/api/v2/subscription/plans', 'plans'],
    ['/api/v2/subscription/orders', 'orders'],
    ['/api/v2/subscription/reconciliations', 'reports'],
    ['/api/v2/subscription/events', 'events'],
    ['/api/v2/subscription/entitlements', 'entitlements'],
  ]) {
    const res = await request(port, route, { headers: auth(owner) });
    assert.equal(res.status, 200, `${route}: ${JSON.stringify(res.json)}`);
    assert.ok(Array.isArray(res.json[key]), `${route} 应返回 ${key} 数组`);
    assert.equal(res.json.module, 'V2-W09');
    assert.equal(res.json.testing, true);
  }
  const oneRec = await request(port, `/api/v2/subscription/reconciliations/${rec.json.report.id}`, { headers: auth(owner) });
  assert.equal(oneRec.status, 200);
  assert.equal(oneRec.json.report.id, rec.json.report.id);
  const oneEnt = await request(port, '/api/v2/subscription/entitlements', { headers: auth(owner) });
  assert.equal(oneEnt.json.entitlements[0].status, 'active');
  assert.equal(oneEnt.json.entitlements[0].testing, true);

  // 持久化：5 张新表落盘，schema_version 仍为 1，W08 表保留。
  const snapshot = await store.read(data => data);
  assert.equal(W09_TABLES.filter(table => Object.hasOwn(snapshot, table)).length, 5);
  assert.equal(snapshot.schema_version, 1);
  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  for (const table of W09_TABLES) assert.equal(Object.hasOwn(onDisk, table), true, `${table} 应落盘`);
  assert.equal(onDisk.schema_version, 1);
  assert.equal(Object.hasOwn(onDisk, 'v2_production_jobs'), true, 'W08 表保留');
  assert.ok(Object.keys(onDisk.v2_subscription_orders).length >= 1);
  assert.ok(Object.keys(onDisk.v2_payment_events).length >= 4, '审计事件落盘');
});

test('W09 HTTP：billing_and_refund 仅店主 — 同租户 editor 写操作 403、只读契约 200', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w09-role@example.test', 'W09 权限店主');
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  const editor = await register(port, 'w09-editor@example.test', 'W09 权限编辑');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w09-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port,
    `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
      method: 'POST', headers: auth(editor), body: { token: invite.json.token },
    });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });

  // 写裁决：创建配置 / 创建订单 / 生成三账对账一律 403。
  const writes = [
    ['/api/v2/subscription/plans', { plan_key: 'w09_editor_plan' }],
    ['/api/v2/subscription/orders', { plan_id: 'v2plan_missing' }],
    ['/api/v2/subscription/reconciliations', {}],
  ];
  for (const [route, body] of writes) {
    const res = await request(port, route, { method: 'POST', headers: editorHeaders, body });
    assert.equal(res.status, 403, `${route}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.code, 'FORBIDDEN');
    assert.equal(res.json.details?.operation, 'billing_and_refund');
    assert.equal(res.json.details?.v2_role, 'editor');
    assert.equal(res.json.details?.mode, false);
  }

  // 只读契约 / 列表放行。
  const read = await request(port, '/api/v2/subscription/contract', { headers: editorHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.json.module, 'V2-W09');
  const plans = await request(port, '/api/v2/subscription/plans', { headers: editorHeaders });
  assert.equal(plans.status, 200);

  // 跨租户 editor 请求订单按 404 处理（不泄漏存在性，而非 403）。
  const ownerPlan = await httpCreatePlan(port, owner, { sandboxProfile: PROFILE });
  const ownerOrder = await httpCreateOrder(port, owner, ownerPlan.id);
  const cross = await request(port, `/api/v2/subscription/orders/${ownerOrder.id}`, { headers: auth(editor) });
  assert.equal(cross.status, 404);
});

test('W09 HTTP/T15：故障注入退款待核实、未知交易状态、到期降级与策略裁决、时钟推进', async t => {
  const { port, store, advance } = await running(t);
  const owner = await register(port, 'w09-expiry@example.test', 'W09 到期空间');

  const plan = await httpCreatePlan(port, owner, { sandboxProfile: PROFILE });
  const order = await httpCreateOrder(port, owner, plan.id);
  const co = await httpCheckout(port, owner, order.id);
  const target = co.order;

  // 未知交易状态：标 reconcile_required，不发权益、不盲重试。
  const unknown = await httpNotify(port, owner, order.id, notifyBody(target, { trade_state: 'USERPAYING' }));
  assert.equal(unknown.status, 200, JSON.stringify(unknown.json));
  assert.equal(unknown.json.settled, false);
  assert.equal(unknown.json.reconcile_required, true);
  assert.equal(unknown.json.granted, false);
  const afterUnknown = await request(port, `/api/v2/subscription/orders/${order.id}`, { headers: auth(owner) });
  assert.equal(afterUnknown.json.order.reconcile_required, true);

  // 正确回调结算。
  const settled = await httpNotify(port, owner, order.id, notifyBody(target));
  assert.equal(settled.status, 200);
  assert.equal(settled.json.granted, true);

  // 故障注入：退款返回未知状态 → reconcile_required、权益保持。
  const abnormal = await request(port, `/api/v2/subscription/orders/${order.id}/refund`, {
    method: 'POST', headers: auth(owner), body: { reason: '演练异常退款', inject_refund_status: 'WEIRD_UNKNOWN' },
  });
  assert.equal(abnormal.status, 200, JSON.stringify(abnormal.json));
  assert.equal(abnormal.json.refunded, false);
  assert.equal(abnormal.json.reconcile_required, true);

  // 推进时钟到会员到期（+31 天）后显式裁决。
  advance(31 * DAY);
  const expiry = await request(port, '/api/v2/subscription/expiry/evaluate', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(expiry.status, 200, JSON.stringify(expiry.json));
  assert.equal(expiry.json.deactivated, 1);
  assert.equal(expiry.json.expired_by_unit.creation_point, 3, '赠点批次按独立周期回收');
  assert.equal(expiry.json.purchased_lots_skipped, 2, '购买批次不回收');
  assert.equal(expiry.json.reservations_untouched, true);
  assert.equal(expiry.json.assets_retained, true);

  const entitlements = await request(port, '/api/v2/subscription/entitlements', { headers: auth(owner) });
  assert.equal(entitlements.json.entitlements[0].status, 'expired');
  assert.equal(entitlements.json.entitlements[0].assets_retained, true);
  assert.equal(entitlements.json.entitlements[0].advanced_features_closed, true);

  const denied = await request(port, '/api/v2/subscription/policy?operation=draft_and_produce', { headers: auth(owner) });
  assert.equal(denied.status, 200);
  assert.equal(denied.json.allowed, false);
  assert.equal(denied.json.reason, 'EXPIRED_ADVANCED_CLOSED');
  assert.ok(denied.json.denied_operations.includes('billing_and_refund'));
  const allowed = await request(port, '/api/v2/subscription/policy?operation=view_assets', { headers: auth(owner) });
  assert.equal(allowed.json.allowed, true);
  assert.equal(allowed.json.reason, 'EXPIRED_READ_ONLY_ALLOWED');

  // 到期后购买权益仍在（10），三账仍 balanced。
  const snapshot = await store.read(data => data);
  const cpLots = Object.values(snapshot.v2_ledger_lots).filter(l => l.unit === 'creation_point');
  assert.ok(cpLots.some(l => l.kind === 'purchased' && l.expires_at === null));
  const rec = await request(port, '/api/v2/subscription/reconciliations', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(rec.status, 201);
  assert.equal(rec.json.balanced, true);
});
