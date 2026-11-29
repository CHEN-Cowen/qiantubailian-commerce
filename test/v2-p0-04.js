/**
 * V2.0 W04 验收：双单位分账、报价绑定输入摘要、统一七态任务与幂等
 * （PRD R10/R11；04 文档 P0-04；验收矩阵 T10/T11/T12，补 T03/T04 的 HTTP 级负例）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 可注入 clock 做时间推进、模拟额度/模拟 Provider、无真实费用、不触碰生产数据）。
 * 真实模型、真实支付、生产迁移、真实异步 worker 与浏览器走查均未验证。
 *
 * 与 test/r03.js/r08.js/r09.js/r10.js 等 V1.0 商业化编号同名不同义，不得按文件名判定。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import {
  ERROR_CATALOG, LEDGER_ERROR_CATALOG, lookupErrorCode,
  TASK_STATES, TASK_TERMINAL_STATES, CANCEL_FLAG, RECONCILE_FLAG,
  canTransitionTaskState,
} from '../src/v2/error-contract.mjs';
import {
  LEDGER_UNITS, appendV2Entry, v2BalanceOf, v2AllBalances, v2LedgerEntries,
  v2ReservedForTask, normalizeCost, stableHash,
} from '../src/v2/ledger-v2.mjs';
import {
  V2_RATE_VERSION, normalizeQuoteInput, quoteFromInput, validateQuoteForSubmit,
  quoteStatus, presentQuote, demoPointsOfDeliverable,
} from '../src/v2/quote-v2.mjs';
import {
  submitTask, claimTask, heartbeatTask, assertFencing, completeItem,
  markTimeoutUnknown, releaseByPolicy, recordLateResult,
  planTechnicalRetry, applyTechnicalRetry, planBusinessRevision, applyBusinessRevision,
  cancelTask, recordReview, presentTask, getTask, listOutboxEvents, publishOutboxEvent,
  DEFAULT_LEASE_TTL_MS, DEFAULT_RECONCILE_RELEASE_MS,
} from '../src/v2/task-v2.mjs';

// ---------------- 领域规则 ----------------

const D = () => ({
  v2_ledger_accounts: {}, v2_ledger_lots: {}, v2_ledger_entries: {}, v2_ledger_reservations: {},
  v2_tasks: {}, v2_task_items: {}, v2_task_attempts: {}, v2_outbox_events: {},
});
const T0 = new Date('2026-11-29T00:00:00.000Z');
const INPUT = {
  purpose: 'generation',
  deliverables: [
    { id: 'd1', type: 'main_image', count: 1 },
    { id: 'd2', type: 'scene_image', count: 1 },
  ],
  hd_downloads: [{ content_version_id: 'cv1', spec: { width: 1200, height: 1200, format: 'png' } }],
  bindings: { spu_id: 'spu1', spu_version: 1, sku_id: 'sku1', sku_version: 2 },
};
const grantBoth = (data, cp, hd, tag = 'g') => {
  for (const [unit, amount] of [['creation_point', cp], ['hd_download', hd]]) {
    const r = appendV2Entry(data, {
      type: 'grant', unit, amount, tenantId: 't1',
      uniqueOperationKey: `grant:${tag}:${unit}`, at: T0,
    });
    assert.equal(r.ok, true);
  }
};
const mkQuote = (overrides = {}) => {
  const q = quoteFromInput({ tenantId: 't1', input: INPUT, at: T0, ...overrides });
  assert.equal(q.ok, true);
  return q.quote;
};

test('W04 领域：双单位分账、只追加台账、操作键幂等、可用不为负、跨单位不串账', () => {
  assert.deepEqual(LEDGER_UNITS, ['creation_point', 'hd_download']);
  const data = D();
  grantBoth(data, 10, 3);
  const cp = v2BalanceOf(data, 't1', 'creation_point');
  const hd = v2BalanceOf(data, 't1', 'hd_download');
  assert.equal(cp.available, 10);
  assert.equal(hd.available, 3, '发放创作点不影响高清次数，两个账本独立');
  assert.equal(cp.testing, true, '明确标注测试账本，不冒充真实权益');

  // 非法单位 / 非法数量
  assert.equal(appendV2Entry(data, { type: 'grant', unit: 'credit_zhang', amount: 1, tenantId: 't1', uniqueOperationKey: 'x' }).code,
    'LEDGER_UNIT_INVALID');
  assert.equal(appendV2Entry(data, { type: 'grant', unit: 'creation_point', amount: 1.5, tenantId: 't1', uniqueOperationKey: 'x' }).code,
    'LEDGER_AMOUNT_INVALID');
  assert.equal(v2BalanceOf(data, 't1', 'unknown_unit').code, 'LEDGER_UNIT_INVALID');
  assert.equal(v2LedgerEntries(data, 't1', { unit: 'bad' }).code, 'LEDGER_UNIT_INVALID');

  // 唯一操作键幂等：同 key 重放不重复发放；同 key 不同内容冲突
  const again = appendV2Entry(data, {
    type: 'grant', unit: 'creation_point', amount: 10, tenantId: 't1',
    uniqueOperationKey: 'grant:g:creation_point', at: T0,
  });
  assert.equal(again.ok, true);
  assert.equal(again.applied, false, '重放返回已有条目，不再加余额');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 10);
  const conflict = appendV2Entry(data, {
    type: 'grant', unit: 'creation_point', amount: 99, tenantId: 't1',
    uniqueOperationKey: 'grant:g:creation_point', at: T0,
  });
  assert.equal(conflict.code, 'LEDGER_OPERATION_KEY_CONFLICT');

  // 预留不足：不产生半笔预留、余额不变
  const before = v2BalanceOf(data, 't1', 'creation_point').available;
  const bad = appendV2Entry(data, {
    type: 'reserve', unit: 'creation_point', amount: 11, tenantId: 't1', taskId: 'task_x',
    uniqueOperationKey: 'reserve:task_x:creation_point', at: T0,
  });
  assert.equal(bad.code, 'INSUFFICIENT_CREDITS');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, before);
  assert.equal(v2ReservedForTask(data, 't1', 'creation_point', 'task_x'), 0);

  // 预留/结算/释放回到同一批次，账面不负
  const reserve = appendV2Entry(data, {
    type: 'reserve', unit: 'creation_point', amount: 4, tenantId: 't1', taskId: 'task_y',
    uniqueOperationKey: 'reserve:task_y:creation_point', at: T0,
  });
  assert.equal(reserve.ok, true);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 6);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').reserved, 4);
  const capture = appendV2Entry(data, {
    type: 'capture', unit: 'creation_point', amount: 4, tenantId: 't1', taskId: 'task_y',
    uniqueOperationKey: 'capture:task_y:creation_point', at: T0,
  });
  assert.equal(capture.ok, true);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 4);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').reserved, 0);
  assert.equal(v2BalanceOf(data, 't1', 'hd_download').consumed, 0, '创作点结算不动高清账本');
  // 台账只追加：该单位下 grant + reserve + capture 共 3 条（重放/冲突/失败预留均未新增）
  assert.equal(v2LedgerEntries(data, 't1', { unit: 'creation_point' }).count, 3);

  const all = v2AllBalances(data, 't1');
  assert.deepEqual(all.units, ['creation_point', 'hd_download']);
});

test('W04 领域：估算/实际成本分开，缺失记 null 不填 0 冒充真实数据', () => {
  const unknown = normalizeCost(null);
  assert.equal(unknown.ok, true);
  assert.equal(unknown.cost.status, 'unknown');
  assert.equal(unknown.cost.estimated_cost_cents, null);
  assert.equal(unknown.cost.actual_cost_cents, null, '缺失成本是 null，不是 0');
  assert.equal(unknown.cost.amount_unit, 'cent', '金额最小单位为分');

  assert.equal(normalizeCost({ status: 'unknown', estimated_cost_cents: 0 }).code,
    'COST_VALUE_INVALID', '未知成本不得填 0 冒充真实记录');
  assert.equal(normalizeCost({ status: 'recorded', estimated_cost_cents: -1 }).code, 'COST_VALUE_INVALID');
  assert.equal(normalizeCost({ status: 'recorded', actual_cost_cents: 1.5 }).code, 'COST_VALUE_INVALID');
  const recorded = normalizeCost({ status: 'recorded', estimated_cost_cents: 20, actual_cost_cents: 25 });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.cost.estimated_cost_cents, 20);
  assert.equal(recorded.cost.actual_cost_cents, 25, '估算与实际分列');

  // 账本条目携带成本分列字段
  const data = D();
  grantBoth(data, 5, 1);
  const r = appendV2Entry(data, {
    type: 'grant', unit: 'creation_point', amount: 1, tenantId: 't1',
    uniqueOperationKey: 'grant:cost', at: T0,
    cost: { status: 'unknown' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.entry.cost.estimated_cost_cents, null);
  assert.equal(r.entry.cost.actual_cost_cents, null);
});

test('W04 领域：报价绑定 input_hash 与有效期，输入改变/过期必须重新报价', () => {
  const n1 = normalizeQuoteInput(INPUT);
  const n2 = normalizeQuoteInput({ ...INPUT, bindings: { ...INPUT.bindings, spu_version: 2 } });
  assert.equal(n1.ok, true);
  assert.notEqual(n1.input_hash, n2.input_hash, '绑定版本改变 → 输入摘要改变');
  assert.equal(normalizeQuoteInput({ purpose: 'x', deliverables: [] }).code, 'QUOTE_INPUT_INVALID');
  assert.equal(stableHash({ a: 1 }), stableHash({ a: 1 }), '规范化序列化稳定');

  const quote = mkQuote();
  assert.equal(quote.rate_version, V2_RATE_VERSION);
  assert.equal(quote.testing, true, '内部演示费率，不冒充真实价格');
  assert.equal(quote.input_hash, n1.input_hash);
  assert.deepEqual(quote.estimated, { creation_point: 9, hd_download: 1 });
  assert.deepEqual(quote.max_charge, { creation_point: 9, hd_download: 1 });
  const view = presentQuote(quote, T0);
  assert.equal(view.status, 'current');
  assert.equal(quoteStatus(quote, new Date(T0.getTime() + 16 * 60 * 1000)), 'expired');

  assert.equal(validateQuoteForSubmit({ quote, input: INPUT, tenantId: 't1', at: T0 }).ok, true);
  const mismatch = validateQuoteForSubmit({
    quote, input: { ...INPUT, bindings: { ...INPUT.bindings, spu_version: 2 } }, tenantId: 't1', at: T0,
  });
  assert.equal(mismatch.code, 'QUOTE_INPUT_MISMATCH', '输入改变旧报价不可提交');
  assert.equal(validateQuoteForSubmit({ quote, input: INPUT, tenantId: 't2', at: T0 }).code,
    'QUOTE_NOT_FOUND', '跨租户报价按不存在处理');
  assert.equal(validateQuoteForSubmit({ quote, input: INPUT, tenantId: 't1', at: new Date(T0.getTime() + 16 * 60 * 1000) }).code,
    'QUOTE_EXPIRED');
  assert.equal(demoPointsOfDeliverable({ type: 'main_image', count: 1, text_blocks: [] }), 4);
});

test('W04 领域：七态契约、幂等指纹、outbox 与任务同事务、三类状态分别表达', () => {
  assert.equal(TASK_STATES.length, 7);
  assert.equal(TASK_TERMINAL_STATES.length, 4);
  assert.equal(canTransitionTaskState('pending', 'running'), true);
  assert.equal(canTransitionTaskState('running', 'succeeded'), true);
  assert.equal(canTransitionTaskState('succeeded', 'running'), false, '终态不可回退');
  assert.equal(canTransitionTaskState('pending', 'succeeded'), false);
  assert.equal(CANCEL_FLAG, 'cancel_requested');
  assert.equal(RECONCILE_FLAG, 'reconcile_required');
  // R10 十三码保持稳定；W04 扩展码独立可查
  assert.equal(Object.keys(ERROR_CATALOG).length, 13);
  assert.equal(lookupErrorCode('INSUFFICIENT_CREDITS').status, 402);
  assert.equal(lookupErrorCode('FENCING_TOKEN_REJECTED').status, 409);
  assert.equal(typeof lookupErrorCode('QUOTE_INPUT_MISMATCH').action, 'string');

  const data = D();
  grantBoth(data, 30, 5);
  const quote = mkQuote();
  const submitted = submitTask(data, {
    tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k1', actorId: 'acc1', at: T0,
  });
  assert.equal(submitted.ok, true);
  const task = submitted.task;
  assert.equal(task.state, 'pending');
  assert.equal(task.items.length, 3, '2 个创作点交付项 + 1 个高清项，每项独立结算');
  assert.equal(task.review_state.status, 'not_required', '审核结论独立表达');
  assert.equal(task.cancel_flag, null);
  assert.equal(task.reconcile, null);
  assert.ok(task.ledger_state.reserved.creation_point === 9);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 21);
  const outbox = listOutboxEvents(data, 't1', { taskId: task.id });
  assert.equal(outbox.events[0].event_type, 'task_submitted', 'outbox 与任务同事务写出');

  // 幂等重放：返回同一任务、不再预留
  const replay = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k1', at: T0 });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.applied, false);
  assert.equal(replay.task.id, task.id);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 21, '不重复扣');
  // 同 key 不同输入 → 冲突
  const other = quoteFromInput({ tenantId: 't1', input: { ...INPUT, purpose: 'different' }, at: T0 });
  const conflict = submitTask(data, {
    tenantId: 't1', quote: other.quote, input: { ...INPUT, purpose: 'different' },
    idempotencyKey: 'k1', at: T0,
  });
  assert.equal(conflict.code, 'TASK_IDEMPOTENCY_CONFLICT');
  // 缺 key / 非法预算
  assert.equal(submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: '', at: T0 }).code,
    'TASK_IDEMPOTENCY_KEY_REQUIRED');
});

test('W04 领域 T10：余额仅够一项，两个并发提交只合法预留，不负余额', () => {
  const data = D();
  grantBoth(data, 9, 1); // 恰好够一个任务（max_charge = 9 点 + 1 次）
  const quote = mkQuote();
  // 模拟 store.mutate 串行化：两个不同 key 顺序执行，第二个看到第一个已预留
  const first = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'a', at: T0 });
  const second = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'b', at: T0 });
  assert.equal(first.ok, true);
  assert.equal(second.code, 'INSUFFICIENT_CREDITS');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 0);
  assert.ok(v2BalanceOf(data, 't1', 'creation_point').available >= 0, '余额不为负');
  assert.equal(v2ReservedForTask(data, 't1', 'creation_point', first.task.id), 9, '只一笔合法预留');
  assert.equal(v2ReservedForTask(data, 't1', 'creation_point', 'nonexistent'), 0);
  // 响应丢失再提（同 key）返回同任务
  const replay = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'a', at: T0 });
  assert.equal(replay.task.id, first.task.id);
  assert.equal(v2ReservedForTask(data, 't1', 'creation_point', first.task.id), 9, '仍只有一笔预留');
});

test('W04 领域 T11：崩溃接管、fencing 拒绝迟到写入、不重复扣费', () => {
  const data = D();
  grantBoth(data, 30, 5);
  const quote = mkQuote();
  const taskId = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k', at: T0 }).task.id;
  const c1 = claimTask(data, { tenantId: 't1', taskId, workerId: 'w1', at: T0, leaseTtlMs: 1000 });
  assert.equal(c1.ok, true);
  assert.equal(c1.fencing_token, 1);
  // 崩溃：时间推进超过租约；新 worker 接管，token 递增
  const T1 = new Date(T0.getTime() + 2000);
  const c2 = claimTask(data, { tenantId: 't1', taskId, workerId: 'w2', at: T1, leaseTtlMs: 1000 });
  assert.equal(c2.ok, true);
  assert.equal(c2.takeover, true);
  assert.equal(c2.fencing_token, 2);
  // 旧进程迟到写：fencing 拒绝
  const items = getTask(data, 't1', taskId, T1).items;
  const late = completeItem(data, {
    tenantId: 't1', taskId, itemId: items[0].id, workerId: 'w1',
    fencingToken: c1.fencing_token, outcome: 'succeeded', at: T1,
  });
  assert.equal(late.code, 'FENCING_TOKEN_REJECTED');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 0, '迟到写未结算');
  // worker 不符 / token 不符也拒绝
  assert.equal(assertFencing(data.v2_tasks[taskId], 'w3', 2, T1).code, 'LEASE_OWNER_MISMATCH');
  assert.equal(assertFencing(data.v2_tasks[taskId], 'w2', 1, T1).code, 'FENCING_TOKEN_REJECTED');
  // 新 worker 全量结算，正常推进终态
  let last;
  for (const item of items) {
    last = completeItem(data, {
      tenantId: 't1', taskId, itemId: item.id, workerId: 'w2',
      fencingToken: c2.fencing_token, outcome: 'succeeded', at: T1,
    });
    assert.equal(last.ok, true);
  }
  assert.equal(last.task.state, 'succeeded');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 9, '只结算一次，不重复扣费');
  assert.equal(v2BalanceOf(data, 't1', 'hd_download').consumed, 1);
  assert.equal(completeItem(data, {
    tenantId: 't1', taskId, itemId: items[0].id, workerId: 'w2',
    fencingToken: c2.fencing_token, outcome: 'succeeded', at: T1,
  }).code, 'TASK_TERMINAL_IMMUTABLE', '终态不可改写');
});

test('W04 领域 T12：超时未知标待核实、不盲重发、按政策释放且不迟到追扣', () => {
  const data = D();
  grantBoth(data, 30, 5);
  const quote = mkQuote();
  const taskId = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k', at: T0 }).task.id;
  const c = claimTask(data, { tenantId: 't1', taskId, workerId: 'w1', at: T0, leaseTtlMs: 60_000 });
  const marked = markTimeoutUnknown(data, {
    tenantId: 't1', taskId, workerId: 'w1', fencingToken: c.fencing_token, at: T0,
    providerRequestId: 'req1', queryCapability: false, releasePolicyMs: 1000,
  });
  assert.equal(marked.ok, true);
  assert.equal(marked.reconcile_required, true);
  assert.equal(marked.auto_retry, false, '不盲重发');
  assert.equal(marked.task.state, 'running', 'reconcile_required 是标记不是终态');
  assert.equal(marked.task.reconcile.flag, RECONCILE_FLAG);
  assert.equal(marked.task.reconcile.status, 'pending_verification');
  // 待核实期间技术重试被阻断
  assert.equal(planTechnicalRetry(data, { tenantId: 't1', taskId, at: T0 }).code, 'RECONCILE_BLOCKED');
  assert.equal(claimTask(data, { tenantId: 't1', taskId, workerId: 'w2', at: T0 }).code, 'RECONCILE_BLOCKED');
  // 成本缺失记 unknown
  const attempts = Object.values(data.v2_task_attempts).filter(a => a.status === 'timeout_unknown');
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].cost.status, 'unknown');
  assert.equal(attempts[0].cost.estimated_cost_cents, null);
  assert.equal(attempts[0].cost.actual_cost_cents, null);

  // 未到窗口不释放
  assert.equal(releaseByPolicy(data, { tenantId: 't1', taskId, at: T0 }).code, 'RECONCILE_BLOCKED');
  // 窗口内迟到结果只留痕、不追扣
  const mid = new Date(T0.getTime() + 500);
  const midLate = recordLateResult(data, { tenantId: 't1', taskId, at: mid, providerRequestId: 'req1' });
  assert.equal(midLate.isolated, true);
  assert.equal(midLate.captured, false);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 0);

  // 到点按政策释放
  const T1 = new Date(T0.getTime() + 2000);
  const released = releaseByPolicy(data, { tenantId: 't1', taskId, at: T1 });
  assert.equal(released.ok, true);
  assert.equal(released.task.state, 'failed');
  assert.deepEqual(released.released, { creation_point: 9, hd_download: 1 });
  assert.equal(released.late_result_policy, 'isolate_no_capture');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 30, '用户额度已回款');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 0, '未追扣');
  // 释放后迟到结果隔离
  const late = recordLateResult(data, { tenantId: 't1', taskId, at: T1, providerRequestId: 'req1', outcome: 'succeeded' });
  assert.equal(late.isolated, true);
  assert.equal(late.captured, false);
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').consumed, 0, '迟到结果不自动追扣');
  assert.equal(v2BalanceOf(data, 't1', 'creation_point').available, 30);
  assert.equal(getTask(data, 't1', taskId, T1).state, 'failed', '终态不被迟到结果改写');
});

test('W04 领域：技术重试与业务修订分别计数且有边界；取消释放预留；审核结论独立；partial 语义', () => {
  const data = D();
  grantBoth(data, 60, 10);
  const quote = mkQuote();
  const taskId = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k', at: T0 }).task.id;
  claimTask(data, { tenantId: 't1', taskId, workerId: 'w1', at: T0 });
  // 技术重试：独立计数、到上限
  for (let i = 1; i <= 3; i += 1) {
    const r = applyTechnicalRetry(data, { tenantId: 't1', taskId, at: T0 });
    assert.equal(r.ok, true);
    assert.equal(r.technical_attempt, i);
    assert.equal(r.business_round, 0, '技术重试不重置业务轮次');
  }
  assert.equal(applyTechnicalRetry(data, { tenantId: 't1', taskId, at: T0 }).code, 'TECHNICAL_RETRY_LIMIT');
  // 业务修订：独立计数、不重置技术重试
  for (let i = 1; i <= 3; i += 1) {
    const r = applyBusinessRevision(data, { tenantId: 't1', taskId, at: T0 });
    assert.equal(r.ok, true);
    assert.equal(r.business_round, i);
    assert.equal(r.technical_attempt, 3, '业务修订不重置技术重试');
  }
  assert.equal(planBusinessRevision(data, { tenantId: 't1', taskId }).code, 'BUSINESS_REVISION_LIMIT');
  assert.equal(planTechnicalRetry(data, { tenantId: 't1', taskId, at: T0 }).code, 'TECHNICAL_RETRY_LIMIT');

  // 审核结论独立：仅店主/管理员，通过需报告引用；不改任务状态
  assert.equal(recordReview(data, { tenantId: 't1', taskId, actorV2Role: 'editor', conclusion: 'approved' }).code,
    'REVIEW_FORBIDDEN');
  assert.equal(recordReview(data, { tenantId: 't1', taskId, actorV2Role: 'admin', conclusion: 'approved' }).code,
    'REVIEW_CONCLUSION_INVALID', '通过必须绑定报告');
  const reviewed = recordReview(data, {
    tenantId: 't1', taskId, actorV2Role: 'admin', conclusion: 'approved', reportRef: 'report_1', at: T0,
  });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.task.review_state.status, 'approved');
  assert.equal(reviewed.task.state, 'running', '审核结论不代替任务状态');
  assert.ok(reviewed.task.ledger_state.reserved.creation_point > 0, '账本状态独立表达');

  // partial：组合任务成功+失败混合
  const items = getTask(data, 't1', taskId, T0).items;
  assert.equal(items.length, 3);
  completeItem(data, {
    tenantId: 't1', taskId, itemId: items[0].id, workerId: 'w1', fencingToken: 1, outcome: 'succeeded', at: T0,
  });
  completeItem(data, {
    tenantId: 't1', taskId, itemId: items[1].id, workerId: 'w1', fencingToken: 1, outcome: 'failed', at: T0,
  });
  const partial = completeItem(data, {
    tenantId: 't1', taskId, itemId: items[2].id, workerId: 'w1', fencingToken: 1, outcome: 'failed', at: T0,
  });
  assert.equal(partial.task.state, 'partial', '存在成功与失败交付项的组合任务才是 partial');

  // 取消释放预留（另起任务）
  const tid2 = submitTask(data, { tenantId: 't1', quote, input: INPUT, idempotencyKey: 'k2', at: T0 }).task.id;
  const c2 = claimTask(data, { tenantId: 't1', taskId: tid2, workerId: 'w2', at: T0 });
  const beforeCancel = v2BalanceOf(data, 't1', 'creation_point').reserved;
  const cancelled = cancelTask(data, { tenantId: 't1', taskId: tid2, actorId: 'acc1', at: T0 });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.task.state, 'cancelled');
  assert.equal(cancelled.task.cancel_flag, CANCEL_FLAG);
  assert.ok(v2BalanceOf(data, 't1', 'creation_point').reserved < beforeCancel, '未结算预留已释放');
  assert.equal(cancelTask(data, { tenantId: 't1', taskId: tid2, at: T0 }).code, 'TASK_TERMINAL_IMMUTABLE');
  // outbox 消费去重
  const ev = listOutboxEvents(data, 't1', { taskId: tid2 }).events[0];
  assert.equal(publishOutboxEvent(data, { tenantId: 't1', eventId: ev.id, at: T0 }).applied, true);
  assert.equal(publishOutboxEvent(data, { tenantId: 't1', eventId: ev.id, at: T0 }).applied, false);
});

// ---------------- HTTP 集成 ----------------

function request(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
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
  const value = list.find(item => item.startsWith('qtb_session=')) ?? '';
  const match = /qtb_session=([^;]*)/.exec(value);
  return match ? match[1] : '';
}

/** 可注入 clock：HTTP 层用闭包变量推进时间，验证租约过期/报价过期/超时释放窗口。 */
async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w04-'));
  let now = new Date('2026-11-29T02:00:00.000Z').getTime();
  const clock = () => new Date(now);
  const app = createApp({ port: 0, storeDir: dir, demoMode: false, clock });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir, advance: ms => { now += ms; }, clock };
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
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

async function grant(port, session, unit, amount, operationKey) {
  return request(port, '/api/v2/ledger/grant', {
    method: 'POST', headers: auth(session),
    body: { unit, amount, operation_key: operationKey },
  });
}

async function createQuote(port, session, input = INPUT, extra = {}) {
  return request(port, '/api/v2/quotes', {
    method: 'POST', headers: auth(session), body: { input, ...extra },
  });
}

async function submit(port, session, quoteId, key, input = INPUT) {
  return request(port, '/api/v2/tasks', {
    method: 'POST', headers: auth(session, { 'Idempotency-Key': key }),
    body: { quote_id: quoteId, input },
  });
}

async function balance(port, session) {
  return request(port, '/api/v2/ledger/balance', { headers: auth(session) });
}

async function taskOf(port, session, taskId) {
  return request(port, `/api/v2/tasks/${taskId}`, { headers: auth(session) });
}

async function dataOf(dir) {
  return JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
}

test('W04 HTTP T10：并发不超花、响应丢失不重扣、输入改变重新报价、缺 key 拒绝', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w04-t10@example.test', 'W04 T10');
  // 余额恰好只够一个任务
  const g1 = await grant(port, owner, 'creation_point', 9, 'g-cp');
  assert.equal(g1.status, 201, JSON.stringify(g1.json));
  const g2 = await grant(port, owner, 'hd_download', 1, 'g-hd');
  assert.equal(g2.status, 201);
  const q = await createQuote(port, owner);
  assert.equal(q.status, 201, JSON.stringify(q.json));
  assert.equal(q.json.quote.testing, true);
  const quoteId = q.json.quote.quote_id;

  // 两个并发提交（不同 key）→ 恰一成功一拒绝；store.mutate 串行化保证不超花
  const [a, b] = await Promise.all([
    submit(port, owner, quoteId, 'concurrent-a'),
    submit(port, owner, quoteId, 'concurrent-b'),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [201, 402], `并发结果：${a.status}/${b.status} ${JSON.stringify(a.json)} ${JSON.stringify(b.json)}`);
  const winner = a.status === 201 ? a : b;
  const loser = a.status === 402 ? a : b;
  assert.equal(loser.json.error, 'INSUFFICIENT_CREDITS');
  assert.equal(loser.json.retryable, true, '统一错误体带 retryable');
  assert.equal(typeof loser.json.trace_id, 'string', '统一错误体带 trace_id');
  assert.ok(loser.json.details.unit === 'creation_point' || loser.json.details.unit === 'hd_download');

  const bal = await balance(port, owner);
  assert.equal(bal.json.balances.creation_point.available, 0);
  assert.equal(bal.json.balances.hd_download.available, 0);
  assert.ok(bal.json.balances.creation_point.available >= 0, '余额不为负');
  assert.ok(bal.json.balances.hd_download.available >= 0);

  // 响应丢失再提：相同 Idempotency-Key 返回同一任务、不重复扣
  const replay = await submit(port, owner, quoteId, 'concurrent-a');
  assert.equal(replay.status, 200);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.applied, false);
  assert.equal(replay.json.task.id, winner.json.task.id, '幂等返回同一任务');
  const bal2 = await balance(port, owner);
  assert.equal(bal2.json.balances.creation_point.reserved, 9, '仍只有一笔合法预留');

  // 同 key 不同输入 → 冲突；输入改变须重新报价
  const changed = { ...INPUT, bindings: { ...INPUT.bindings, spu_version: 99 } };
  const conflict = await submit(port, owner, quoteId, 'concurrent-a-changed', changed);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.error, 'QUOTE_INPUT_MISMATCH');
  // 缺幂等键
  const noKey = await request(port, '/api/v2/tasks', {
    method: 'POST', headers: auth(owner), body: { quote_id: quoteId, input: INPUT },
  });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.json.error, 'TASK_IDEMPOTENCY_KEY_REQUIRED');
  // 落盘核对：账本条目只追加且分单位
  const data = await dataOf(dir);
  const reserveEntries = Object.values(data.v2_ledger_entries)
    .filter(e => e.type === 'reserve');
  assert.equal(reserveEntries.length, 2, '两个单位各一笔预留，无第三笔');
  assert.deepEqual(reserveEntries.map(e => e.unit).sort(), ['creation_point', 'hd_download']);
});

test('W04 HTTP T11：崩溃接管 + fencing 拒绝迟到写 + 不重复扣费（HTTP 全链 + 落盘）', async t => {
  const { port, dir, advance } = await running(t);
  const owner = await register(port, 'w04-t11@example.test', 'W04 T11');
  assert.equal((await grant(port, owner, 'creation_point', 30, 'g-cp')).status, 201);
  assert.equal((await grant(port, owner, 'hd_download', 5, 'g-hd')).status, 201);
  const q = await createQuote(port, owner);
  const quoteId = q.json.quote.quote_id;
  const submitted = await submit(port, owner, quoteId, 'k11');
  assert.equal(submitted.status, 201);
  const taskId = submitted.json.task.id;
  const items = submitted.json.task.items;

  const c1 = await request(port, `/api/v2/tasks/${taskId}/claim`, {
    method: 'POST', headers: auth(owner), body: { worker_id: 'w1', lease_ttl_ms: 1000 },
  });
  assert.equal(c1.status, 200, JSON.stringify(c1.json));
  assert.equal(c1.json.fencing_token, 1);
  assert.equal(c1.json.task.state, 'running');

  // 工作者崩溃：时间推进超过租约 → 新工作者接管
  advance(2000);
  const c2 = await request(port, `/api/v2/tasks/${taskId}/claim`, {
    method: 'POST', headers: auth(owner), body: { worker_id: 'w2', lease_ttl_ms: 60_000 },
  });
  assert.equal(c2.status, 200);
  assert.equal(c2.json.takeover, true);
  assert.equal(c2.json.fencing_token, 2, 'fencing token 单调递增');

  // 旧进程迟到写 → fencing 拒绝，不结算不扣费
  const late = await request(port, `/api/v2/tasks/${taskId}/items/${items[0].id}/complete`, {
    method: 'POST', headers: auth(owner),
    body: { worker_id: 'w1', fencing_token: 1, outcome: 'succeeded' },
  });
  assert.equal(late.status, 409);
  assert.equal(late.json.error, 'FENCING_TOKEN_REJECTED');
  assert.equal(late.json.details.expected_token, 2);
  assert.equal(late.json.details.received_token, 1);
  const balAfterLate = await balance(port, owner);
  assert.equal(balAfterLate.json.balances.creation_point.consumed, 0, '迟到写未扣费');

  // 新工作者正常结算全部交付项 → 终态 succeeded
  let lastState;
  for (const item of items) {
    const done = await request(port, `/api/v2/tasks/${taskId}/items/${item.id}/complete`, {
      method: 'POST', headers: auth(owner),
      body: { worker_id: 'w2', fencing_token: 2, outcome: 'succeeded' },
    });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    lastState = done.json.task.state;
  }
  assert.equal(lastState, 'succeeded');
  const bal = await balance(port, owner);
  assert.equal(bal.json.balances.creation_point.consumed, 9, '只结算一次，不重复扣费');
  assert.equal(bal.json.balances.hd_download.consumed, 1);
  // 终态不可改写
  const afterTerminal = await request(port, `/api/v2/tasks/${taskId}/items/${items[0].id}/complete`, {
    method: 'POST', headers: auth(owner),
    body: { worker_id: 'w2', fencing_token: 2, outcome: 'succeeded' },
  });
  assert.equal(afterTerminal.status, 409);
  assert.equal(afterTerminal.json.error, 'TASK_TERMINAL_IMMUTABLE');
  // 事件落盘：lease_taken_over 存在，且迟到写没有产生 item_settled
  const data = await dataOf(dir);
  const events = Object.values(data.v2_outbox_events).filter(e => e.task_id === taskId).map(e => e.event_type);
  assert.ok(events.includes('lease_taken_over'));
  assert.equal(events.filter(e => e === 'item_settled').length, items.length, '只有合法结算产生结算事件');
});

test('W04 HTTP T12：超时未知标待核实不盲重发 + 按政策释放 + 迟到结果不追扣', async t => {
  const { port, dir, advance } = await running(t);
  const owner = await register(port, 'w04-t12@example.test', 'W04 T12');
  assert.equal((await grant(port, owner, 'creation_point', 30, 'g-cp')).status, 201);
  assert.equal((await grant(port, owner, 'hd_download', 5, 'g-hd')).status, 201);
  const q = await createQuote(port, owner);
  const submitted = await submit(port, owner, q.json.quote.quote_id, 'k12');
  assert.equal(submitted.status, 201);
  const taskId = submitted.json.task.id;
  const c = await request(port, `/api/v2/tasks/${taskId}/claim`, {
    method: 'POST', headers: auth(owner), body: { worker_id: 'w1', lease_ttl_ms: 600_000 },
  });
  assert.equal(c.status, 200);

  // 超时但供应商已接收、无可查询能力
  const marked = await request(port, `/api/v2/tasks/${taskId}/timeout-unknown`, {
    method: 'POST', headers: auth(owner),
    body: {
      worker_id: 'w1', fencing_token: c.json.fencing_token,
      provider_request_id: 'req-t12', query_capability: false,
      provider_received: true, release_policy_ms: 1000,
    },
  });
  assert.equal(marked.status, 200, JSON.stringify(marked.json));
  assert.equal(marked.json.reconcile_required, true);
  assert.equal(marked.json.auto_retry, false, '不盲重发');
  assert.equal(marked.json.task.state, 'running', '保持状态，不新增矛盾终态');
  assert.equal(marked.json.task.reconcile.flag, RECONCILE_FLAG);
  assert.equal(marked.json.task.reconcile.status, 'pending_verification');
  // 待核实期间技术重试与自动认领被阻断
  const retry = await request(port, `/api/v2/tasks/${taskId}/technical-retry`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(retry.status, 409);
  assert.equal(retry.json.error, 'RECONCILE_BLOCKED');
  const reClaim = await request(port, `/api/v2/tasks/${taskId}/claim`, {
    method: 'POST', headers: auth(owner), body: { worker_id: 'w2' },
  });
  assert.equal(reClaim.status, 409);
  assert.equal(reClaim.json.error, 'RECONCILE_BLOCKED');
  // 未到窗口不得释放
  const early = await request(port, `/api/v2/tasks/${taskId}/release-by-policy`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(early.status, 409);
  assert.equal(early.json.error, 'RECONCILE_BLOCKED');
  const balBefore = await balance(port, owner);
  assert.equal(balBefore.json.balances.creation_point.reserved, 9, '未到窗口仍保留预留');

  // 到点按政策释放
  advance(2000);
  const released = await request(port, `/api/v2/tasks/${taskId}/release-by-policy`, {
    method: 'POST', headers: auth(owner), body: { reason: 'provider_timeout_unknown' },
  });
  assert.equal(released.status, 200, JSON.stringify(released.json));
  assert.equal(released.json.task.state, 'failed');
  assert.equal(released.json.late_result_policy, 'isolate_no_capture');
  assert.deepEqual(released.json.released, { creation_point: 9, hd_download: 1 });
  const balAfter = await balance(port, owner);
  assert.equal(balAfter.json.balances.creation_point.available, 30, '用户额度回款');
  assert.equal(balAfter.json.balances.creation_point.consumed, 0, '未追扣');

  // 迟到结果隔离，不改终态不追扣
  const late = await request(port, `/api/v2/tasks/${taskId}/late-result`, {
    method: 'POST', headers: auth(owner),
    body: { provider_request_id: 'req-t12', outcome: 'succeeded' },
  });
  assert.equal(late.status, 200, JSON.stringify(late.json));
  assert.equal(late.json.isolated, true);
  assert.equal(late.json.captured, false);
  const balLate = await balance(port, owner);
  assert.equal(balLate.json.balances.creation_point.consumed, 0, '迟到结果不自动追扣');
  const detail = await taskOf(port, owner, taskId);
  assert.equal(detail.json.task.state, 'failed', '终态不被迟到结果改写');
  // 落盘：成本缺失记 unknown/null，不填 0
  const data = await dataOf(dir);
  const unknown = Object.values(data.v2_task_attempts).find(a => a.status === 'timeout_unknown');
  assert.ok(unknown);
  assert.equal(unknown.cost.status, 'unknown');
  assert.equal(unknown.cost.estimated_cost_cents, null);
  assert.equal(unknown.cost.actual_cost_cents, null);
  assert.ok(Object.values(data.v2_task_attempts).some(a => a.status === 'late_isolated'));
});

test('W04 HTTP 权限/隔离/契约负例：未认证 401、跨空间 404、编辑人员账务 403、报价过期、统一错误体', async t => {
  const { port, advance } = await running(t);
  const owner = await register(port, 'w04-sec@example.test', 'W04 安全');
  assert.equal((await grant(port, owner, 'creation_point', 30, 'g-cp')).status, 201);
  assert.equal((await grant(port, owner, 'hd_download', 5, 'g-hd')).status, 201);

  // 未认证访问 W04 端点 → 401（resolveContext 先于路由匹配）
  const unauth = await request(port, '/api/v2/ledger/balance');
  assert.equal(unauth.status, 401);
  // 跨空间：注册另一账户，用 x-tenant-id 指向他人空间读取余额 → 拒绝且不泄漏
  const other = await register(port, 'w04-other@example.test', 'W04 他人');
  const crossGrant = await request(port, '/api/v2/ledger/grant', {
    method: 'POST', headers: auth(other, { 'x-tenant-id': owner.tenant.id }),
    body: { unit: 'creation_point', amount: 100, operation_key: 'cross' },
  });
  assert.ok([403, 404].includes(crossGrant.status), `跨空间写入未被拒绝：${JSON.stringify(crossGrant.json)}`);

  // 编辑人员：draft_and_produce 可报价/提交，但 billing_and_refund（发放额度）默认拒绝
  await request(port, '/api/v2/workspace', { method: 'POST', headers: auth(owner), body: { confirm: true } });
  const editor = await register(port, 'w04-editor@example.test', 'W04 编辑空间');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w04-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });
  const editorGrant = await request(port, '/api/v2/ledger/grant', {
    method: 'POST', headers: editorHeaders,
    body: { unit: 'creation_point', amount: 100, operation_key: 'editor-grant' },
  });
  assert.equal(editorGrant.status, 403, JSON.stringify(editorGrant.json));
  assert.equal(editorGrant.json.details.operation, 'billing_and_refund');
  const editorQuote = await createQuote(port, { ...editor, csrf: editor.csrf }, INPUT);
  // 编辑人员在自己的空间报价合法，但用他人空间头提交任务应被隔离拒绝
  const editorSubmit = await request(port, '/api/v2/tasks', {
    method: 'POST', headers: auth(editor, { 'x-tenant-id': owner.tenant.id, 'Idempotency-Key': 'editor-k' }),
    body: { quote_id: editorQuote.json.quote?.quote_id, input: INPUT },
  });
  assert.ok([403, 404, 409].includes(editorSubmit.status), '跨空间引用报价被拒');

  // 报价过期：短 TTL + 时间推进后不可提交
  const q = await createQuote(port, owner, INPUT, { ttl_ms: 1000 });
  assert.equal(q.status, 201);
  advance(2000);
  const expired = await submit(port, owner, q.json.quote.quote_id, 'expired-k');
  assert.equal(expired.status, 409);
  assert.equal(expired.json.error, 'QUOTE_EXPIRED');
  assert.equal(typeof expired.json.action, 'string', '统一错误体带可执行 action');
  assert.equal(expired.json.retryable, true);
  assert.equal(typeof expired.json.trace_id, 'string');
  // 契约端点仍暴露七态与新增错误码说明
  const contract = await request(port, '/api/v2/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200);
  assert.equal(contract.json.task_states.length, 7);
});
