/**
 * V2.0 W04：统一任务 + 幂等提交 + outbox + 租约/fencing + 待核实恢复
 * （PRD R10/R11；03 文档 4.1–4.3；P0-04；验收 T10/T11/T12）。
 *
 * 与 legacy `src/jobs.mjs` 的关系（DECISIONS D19/X14）：
 * - legacy 是另一套状态机（completed/needs_attention…）且是 M05/M08 大量回归依据；本模块**不改写它**。
 * - 本模块复用 W01 `error-contract.mjs` 的七态契约（TASK_STATES/TASK_TRANSITIONS/CANCEL_FLAG/RECONCILE_FLAG），
 *   新建独立 V2 任务表。任务状态 / 审核结论 / 账本状态分别存储，各有服务端权威来源。
 *
 * 事务边界（DECISIONS D21/D24/X16）：所有写函数都在调用方传入的 `data` draft 上操作；
 * 由调用方包在**同一个 store.mutate** 里。领域函数返回 `{ok:false, code}` 时 API 层必须
 * `throw v2Fail(code)` —— store.mutate 只在 mutator 抛错时丢弃 draft，因此失败路径整体回滚，
 * 「检查余额 + 预留 + 建任务 + outbox」是原子的。单进程 JSON 串行化即本环境事务边界；
 * 多进程/真实事务库属未解决风险（BLOCKERS），不宣称生产可用。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` / `{ ok:true, ... }`，不抛 ApiError。
 */
import { randomBytes } from 'node:crypto';
import {
  TASK_STATES, TASK_STAGES, TASK_TERMINAL_STATES,
  CANCEL_FLAG, RECONCILE_FLAG, canTransitionTaskState, isTerminalTaskState,
} from './error-contract.mjs';
import {
  appendV2Entry, v2BalanceOf, v2ReservedForTask, stableHash, normalizeCost,
} from './ledger-v2.mjs';
import { validateQuoteForSubmit } from './quote-v2.mjs';

export { TASK_STATES, TASK_STAGES, TASK_TERMINAL_STATES, CANCEL_FLAG, RECONCILE_FLAG };

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();

export const DEFAULT_LEASE_TTL_MS = 30_000;
export const DEFAULT_MAX_TECHNICAL_ATTEMPTS = 3;
export const DEFAULT_MAX_BUSINESS_ROUNDS = 3;
/** 超时未知后的「按政策释放」窗口：可注入验证，属待冻结策略但要有可执行配置。 */
export const DEFAULT_RECONCILE_RELEASE_MS = 60_000;

export const TASK_ITEM_STATES = Object.freeze(['pending', 'running', 'succeeded', 'failed']);
export const OUTBOX_EVENT_TYPES = Object.freeze([
  'task_submitted', 'task_claimed', 'lease_taken_over', 'item_settled',
  'provider_timeout_unknown', 'reconcile_required', 'timeout_released',
  'late_result_isolated', 'task_cancelled', 'task_terminal', 'review_recorded',
]);

function ensureTables(data) {
  if (!data.v2_tasks) data.v2_tasks = {};
  if (!data.v2_task_items) data.v2_task_items = {};
  if (!data.v2_task_attempts) data.v2_task_attempts = {};
  if (!data.v2_outbox_events) data.v2_outbox_events = {};
}

/** 跨租户一律按不存在处理，不泄漏对象存在性。 */
function findTask(data, tenantId, taskId) {
  const task = data.v2_tasks?.[taskId] ?? null;
  return task && task.tenant_id === tenantId ? task : null;
}

function outboxSequence(data, tenantId) {
  return Object.values(data.v2_outbox_events ?? {})
    .filter(event => event.tenant_id === tenantId)
    .reduce((max, event) => Math.max(max, event.sequence ?? 0), 0) + 1;
}

/** 事件与任务同事务写出；消费者按 event_id 去重（publishOutboxEvent）。 */
function pushOutbox(data, { tenantId, taskId, eventType, payload = {}, at }) {
  ensureTables(data);
  const event = {
    id: newId('v2evt'),
    event_id: newId('evid'),
    tenant_id: tenantId,
    task_id: taskId,
    event_type: eventType,
    sequence: outboxSequence(data, tenantId),
    payload,
    status: 'pending',
    created_at: nowAt(at),
    published_at: null,
    published_by: null,
  };
  data.v2_outbox_events[event.id] = event;
  return event;
}

export function publishOutboxEvent(data, { tenantId, eventId, consumerId = 'worker', at = new Date() } = {}) {
  const event = data.v2_outbox_events?.[eventId] ?? null;
  if (!event || event.tenant_id !== tenantId) return { ok: false, code: 'OUTBOX_EVENT_NOT_FOUND' };
  if (event.status === 'published') {
    return { ok: true, event: { ...event }, applied: false, idempotent: true };
  }
  event.status = 'published';
  event.published_at = nowAt(at);
  event.published_by = consumerId;
  return { ok: true, event: { ...event }, applied: true };
}

export function listOutboxEvents(data, tenantId, { taskId = null, limit = 100 } = {}) {
  const events = Object.values(data.v2_outbox_events ?? {})
    .filter(event => event.tenant_id === tenantId && (taskId === null || event.task_id === taskId))
    .sort((a, b) => a.sequence - b.sequence)
    .slice(0, limit)
    .map(event => ({ ...event }));
  return { ok: true, events, count: events.length };
}

/** 幂等指纹：绑定报价与输入摘要；相同 key 不同输入直接冲突。 */
function submitFingerprint({ quoteId, inputHash, maxCharge }) {
  return stableHash({ quote_id: quoteId, input_hash: inputHash, max_charge: maxCharge });
}

/**
 * T10 核心：提交任务。幂等键 + 报价校验 + 分单位预留 + 任务/交付项 + outbox 全在同一 draft。
 * 相同 key 重放返回同一 task 且 applied=false（响应丢失再提不重扣）；不同 key 并发由
 * store.mutate 串行化保证第二个看到余额不足 → INSUFFICIENT_CREDITS，不出现负余额或重复预留。
 */
export function submitTask(data, {
  tenantId, quote, input, idempotencyKey, actorId = 'system', at = new Date(),
  maxTechnicalAttempts = DEFAULT_MAX_TECHNICAL_ATTEMPTS,
} = {}) {
  ensureTables(data);
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
    return { ok: false, code: 'TASK_IDEMPOTENCY_KEY_REQUIRED' };
  }
  const key = idempotencyKey.trim();
  const checked = validateQuoteForSubmit({ quote, input, tenantId, at });
  if (!checked.ok) return checked;

  const maxCharge = { ...quote.max_charge };
  const fingerprint = submitFingerprint({ quoteId: quote.quote_id, inputHash: quote.input_hash, maxCharge });

  // 幂等检查：先于任何写入。
  const existing = Object.values(data.v2_tasks)
    .find(task => task.tenant_id === tenantId && task.idempotency_key === key);
  if (existing) {
    if (existing.idempotency_fingerprint !== fingerprint) {
      return { ok: false, code: 'TASK_IDEMPOTENCY_CONFLICT', task_id: existing.id };
    }
    return { ok: true, task: presentTask(data, existing), applied: false, idempotent: true };
  }

  // 预算必须覆盖报价最坏消耗，且为单位整数。
  for (const unit of Object.keys(maxCharge)) {
    if (!Number.isInteger(maxCharge[unit]) || maxCharge[unit] < 0) {
      return { ok: false, code: 'TASK_BUDGET_MISMATCH' };
    }
  }

  // 预检：所有单位余额都必须足够，避免「第一单位预留成功、第二单位失败」的半笔预留。
  for (const unit of Object.keys(maxCharge)) {
    if (maxCharge[unit] <= 0) continue;
    const balance = v2BalanceOf(data, tenantId, unit);
    if (!balance.ok) return balance;
    if (balance.available < maxCharge[unit]) {
      return {
        ok: false, code: 'INSUFFICIENT_CREDITS', unit,
        available: balance.available, required: maxCharge[unit],
        shortfall: maxCharge[unit] - balance.available,
      };
    }
  }

  const taskId = newId('v2task');
  const createdAt = nowAt(at);
  const task = {
    id: taskId,
    tenant_id: tenantId,
    quote_id: quote.quote_id,
    rate_version: quote.rate_version,
    input_hash: quote.input_hash,
    idempotency_key: key,
    idempotency_fingerprint: fingerprint,
    state: 'pending',
    stage: 'queued',
    // 三个状态分别表达，绝不互相代替。
    cancel_flag: null,
    reconcile: null,
    review_state: { status: 'not_required', conclusion: null, report_ref: null, decided_at: null, decided_by: null },
    // 技术重试与业务修订分别计数，各有边界，互不重置。
    technical_attempt: 0,
    business_round: 0,
    max_technical_attempts: Number.isInteger(maxTechnicalAttempts) && maxTechnicalAttempts > 0
      ? maxTechnicalAttempts : DEFAULT_MAX_TECHNICAL_ATTEMPTS,
    max_business_rounds: quote.revision?.max_business_rounds ?? DEFAULT_MAX_BUSINESS_ROUNDS,
    budget: { max_charge: maxCharge, reserved: {}, captured: {}, released: {} },
    // 租约与 fencing token：每次领取/接管单调递增，旧进程迟到写按 token 拒绝。
    lease_epoch: 0,
    lease: null,
    created_at: createdAt,
    created_by: actorId,
    updated_at: createdAt,
    terminal_at: null,
    terminal_reason: null,
  };
  data.v2_tasks[taskId] = task;

  // 交付项：每个可交付项独立结算（R11）。
  for (const line of quote.lines) {
    const item = {
      id: newId('v2item'),
      tenant_id: tenantId,
      task_id: taskId,
      line_id: line.line_id,
      deliverable_id: line.deliverable_id ?? line.content_version_id ?? null,
      unit: line.unit,
      credits: line.credits,
      status: 'pending',
      ledger_state: 'reserved',
      created_at: createdAt,
      settled_at: null,
    };
    data.v2_task_items[item.id] = item;
  }

  // 同一事务：按单位预留（uniqueOperationKey 保证重试不重复预留）。
  for (const unit of Object.keys(maxCharge)) {
    if (maxCharge[unit] <= 0) continue;
    const res = appendV2Entry(data, {
      type: 'reserve', unit, amount: maxCharge[unit], tenantId,
      taskId, uniqueOperationKey: `reserve:${taskId}:${unit}`,
      memo: `任务 ${taskId} 预留 ${maxCharge[unit]} ${unit}`,
      actor: actorId, at,
    });
    if (!res.ok) return res;
    task.budget.reserved[unit] = maxCharge[unit];
  }

  pushOutbox(data, {
    tenantId, taskId, eventType: 'task_submitted', at,
    payload: { quote_id: quote.quote_id, input_hash: quote.input_hash, max_charge: maxCharge },
  });
  return { ok: true, task: presentTask(data, task), applied: true, idempotent: false };
}

/** 租约是否仍有效（未过期）。 */
export function leaseActive(task, at = new Date()) {
  if (!task.lease) return false;
  return new Date(task.lease.expires_at).getTime() > new Date(at).getTime();
}

/**
 * T11：领取/续租租约。崩溃恢复＝租约过期后由新 worker 接管，lease_epoch（fencing token）递增。
 * 待核实（reconcile_required）任务不允许自动认领或重发。
 */
export function claimTask(data, {
  tenantId, taskId, workerId, at = new Date(), leaseTtlMs = DEFAULT_LEASE_TTL_MS,
} = {}) {
  ensureTables(data);
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE', state: task.state };
  if (task.cancel_flag === CANCEL_FLAG) return { ok: false, code: 'TASK_STATE_INVALID', state: task.state };
  if (task.reconcile?.flag === RECONCILE_FLAG) return { ok: false, code: 'RECONCILE_BLOCKED' };
  if (!Number.isInteger(leaseTtlMs) || leaseTtlMs <= 0) return { ok: false, code: 'LEASE_NOT_HELD' };

  const takeover = Boolean(task.lease) && !leaseActive(task, at);
  const sameWorker = task.lease?.worker_id === workerId;
  if (task.lease && leaseActive(task, at) && !sameWorker) {
    return { ok: false, code: 'LEASE_HELD', lease_expires_at: task.lease.expires_at };
  }

  const epoch = (task.lease_epoch ?? 0) + 1;
  task.lease = {
    worker_id: workerId,
    fencing_token: epoch,
    acquired_at: nowAt(at),
    heartbeat_at: nowAt(at),
    expires_at: new Date(new Date(at).getTime() + leaseTtlMs).toISOString(),
  };
  task.lease_epoch = epoch;
  task.updated_at = nowAt(at);

  if (task.state === 'pending' && canTransitionTaskState('pending', 'running')) {
    task.state = 'running';
    task.stage = 'generating';
  }
  pushOutbox(data, {
    tenantId, taskId, eventType: takeover ? 'lease_taken_over' : 'task_claimed', at,
    payload: { worker_id: workerId, fencing_token: epoch, takeover, lease_expires_at: task.lease.expires_at },
  });
  return {
    ok: true, task: presentTask(data, task, at),
    fencing_token: epoch, takeover, lease_expires_at: task.lease.expires_at,
  };
}

/** 心跳续租：仍持有当前 fencing token 才能续。 */
export function heartbeatTask(data, {
  tenantId, taskId, workerId, fencingToken, at = new Date(), leaseTtlMs = DEFAULT_LEASE_TTL_MS,
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  const fence = assertFencing(task, workerId, fencingToken, at);
  if (!fence.ok) return fence;
  task.lease.heartbeat_at = nowAt(at);
  task.lease.expires_at = new Date(new Date(at).getTime() + leaseTtlMs).toISOString();
  task.updated_at = nowAt(at);
  return { ok: true, task: presentTask(data, task, at), fencing_token: task.lease.fencing_token };
}

/** fencing 校验：token 过期 / worker 不符 / 租约已失活，一律拒绝迟到写入。 */
export function assertFencing(task, workerId, fencingToken, at = new Date()) {
  if (!task.lease) return { ok: false, code: 'LEASE_NOT_HELD' };
  if (!Number.isInteger(fencingToken) || fencingToken !== task.lease.fencing_token) {
    return {
      ok: false, code: 'FENCING_TOKEN_REJECTED',
      expected_token: task.lease.fencing_token, received_token: fencingToken ?? null,
      note: '写入来自失效工作者，已拒绝；未产生重复结算或扣费',
    };
  }
  if (task.lease.worker_id !== workerId) return { ok: false, code: 'LEASE_OWNER_MISMATCH' };
  if (!leaseActive(task, at)) return { ok: false, code: 'LEASE_NOT_HELD', note: '租约已过期，请重新领取' };
  return { ok: true, fencing_token: task.lease.fencing_token };
}

function taskItems(data, tenantId, taskId) {
  return Object.values(data.v2_task_items ?? {})
    .filter(item => item.tenant_id === tenantId && item.task_id === taskId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
}

function reconcileTerminalState(items) {
  if (items.length === 0) return 'failed';
  const succeeded = items.filter(item => item.status === 'succeeded').length;
  const failed = items.filter(item => item.status === 'failed').length;
  if (succeeded === items.length) return 'succeeded';
  if (failed === items.length) return 'failed';
  // partial 只用于「存在成功和未成功交付项的组合任务」；单交付项不算部分成功。
  return items.length > 1 && succeeded > 0 && (succeeded + failed === items.length) ? 'partial' : 'failed';
}

/**
 * 交付项结算：先过 fencing，再在一个 draft 内 capture/release + 更新 item + 可能推进终态。
 * 迟到写入（旧 token）被拒，绝不重复扣费；终态不可改写。
 */
export function completeItem(data, {
  tenantId, taskId, itemId, workerId, fencingToken, outcome, at = new Date(),
  cost = null,
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  // R10「任一终态不修改」是最高优先级不变量：终态守卫必须先于 fencing 裁决。
  // 终态时 lease 已被清空，若先跑 assertFencing 会误报 LEASE_NOT_HELD，使终态守卫形同虚设。
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE', state: task.state };
  const fence = assertFencing(task, workerId, fencingToken, at);
  if (!fence.ok) return fence;
  if (task.reconcile?.flag === RECONCILE_FLAG) return { ok: false, code: 'RECONCILE_BLOCKED' };
  if (!['succeeded', 'failed'].includes(outcome)) return { ok: false, code: 'TASK_STATE_INVALID' };

  const item = data.v2_task_items?.[itemId] ?? null;
  if (!item || item.tenant_id !== tenantId || item.task_id !== taskId) {
    return { ok: false, code: 'TASK_ITEM_NOT_FOUND' };
  }
  if (item.status !== 'pending' && item.status !== 'running') {
    return { ok: true, task: presentTask(data, task, at), item: { ...item }, applied: false, idempotent: true };
  }
  const costCheck = normalizeCost(cost);
  if (!costCheck.ok) return costCheck;

  const type = outcome === 'succeeded' ? 'capture' : 'release';
  const res = appendV2Entry(data, {
    type, unit: item.unit, amount: item.credits, tenantId,
    taskId, itemId, uniqueOperationKey: `${type}:${itemId}`,
    memo: `交付项 ${itemId} ${outcome === 'succeeded' ? '结算' : '失败释放'} ${item.credits} ${item.unit}`,
    actor: workerId, at, cost,
  });
  if (!res.ok) return res;

  item.status = outcome;
  item.ledger_state = outcome === 'succeeded' ? 'settled' : 'released';
  item.settled_at = nowAt(at);
  const key = outcome === 'succeeded' ? 'captured' : 'released';
  task.budget[key][item.unit] = (task.budget[key][item.unit] ?? 0) + item.credits;
  task.updated_at = nowAt(at);

  recordAttempt(data, {
    tenantId, taskId, itemId, workerId, fencingToken, at,
    kind: 'provider', status: outcome,
    businessRound: task.business_round, technicalAttempt: task.technical_attempt,
    cost: costCheck.cost,
  });

  const items = taskItems(data, tenantId, taskId);
  const allSettled = items.every(row => ['succeeded', 'failed'].includes(row.status));
  if (allSettled) {
    const target = reconcileTerminalState(items);
    if (canTransitionTaskState(task.state, target)) {
      task.state = target;
      task.stage = 'delivering';
      task.terminal_at = nowAt(at);
      task.terminal_reason = target === 'succeeded' ? 'all_items_delivered'
        : target === 'partial' ? 'partial_items_delivered' : 'all_items_failed';
      // 终态后清租约：迟到写入将因无有效租约被拒。
      task.lease = null;
      pushOutbox(data, {
        tenantId, taskId, eventType: 'task_terminal', at,
        payload: { state: target, budget: { ...task.budget } },
      });
    }
  }
  pushOutbox(data, {
    tenantId, taskId, eventType: 'item_settled', at,
    payload: { item_id: itemId, outcome, unit: item.unit, credits: item.credits },
  });
  return { ok: true, task: presentTask(data, task, at), item: { ...item }, applied: true };
}

function recordAttempt(data, {
  tenantId, taskId, itemId, workerId, fencingToken, at,
  kind, status, businessRound, technicalAttempt, cost, providerRequestId = null,
}) {
  ensureTables(data);
  const attempt = {
    id: newId('v2att'),
    tenant_id: tenantId,
    task_id: taskId,
    item_id: itemId ?? null,
    kind,
    status,
    business_round: businessRound,
    technical_attempt: technicalAttempt,
    provider_request_id: providerRequestId,
    fencing_token: fencingToken ?? null,
    worker_id: workerId ?? null,
    // 估算与实际成本分列；缺失 null，不填 0。
    cost: cost ?? { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
    created_at: nowAt(at),
    ended_at: nowAt(at),
  };
  data.v2_task_attempts[attempt.id] = attempt;
  return attempt;
}

/**
 * T12 前半：超时但供应商已接收且无可查询能力 → 标 reconcile_required、保持状态、不盲重发。
 * 不新建 attempt、不重新提交供应商请求；缺失成本记 unknown（null），不填零冒充真实数据。
 */
export function markTimeoutUnknown(data, {
  tenantId, taskId, workerId, fencingToken, at = new Date(),
  providerRequestId = null, queryCapability = false, providerReceived = true,
  releasePolicyMs = DEFAULT_RECONCILE_RELEASE_MS,
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  // 终态守卫先于 fencing（同上：终态时 lease 已清空，先跑 fencing 会误报 LEASE_NOT_HELD）。
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE', state: task.state };
  const fence = assertFencing(task, workerId, fencingToken, at);
  if (!fence.ok) return fence;
  if (task.reconcile?.flag === RECONCILE_FLAG) {
    return { ok: true, task: presentTask(data, task, at), applied: false, idempotent: true };
  }

  task.reconcile = {
    flag: RECONCILE_FLAG,
    status: 'pending_verification',
    provider_request_id: providerRequestId,
    provider_received: providerReceived,
    query_capability: queryCapability,
    marked_at: nowAt(at),
    release_policy_ms: releasePolicyMs,
    resolved_at: null,
    resolution: null,
    note: '供应商调用结果未知：正在核实，不自动重发；查询能力存在时先按 request_id 对账，无查询能力进入有限人工对账',
  };
  task.stage = 'awaiting_reconciliation';
  task.updated_at = nowAt(at);
  recordAttempt(data, {
    tenantId, taskId, itemId: null, workerId, fencingToken, at,
    kind: 'provider', status: 'timeout_unknown',
    businessRound: task.business_round, technicalAttempt: task.technical_attempt,
    providerRequestId,
    cost: { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
  });
  pushOutbox(data, {
    tenantId, taskId, eventType: 'provider_timeout_unknown', at,
    payload: { provider_request_id: providerRequestId, query_capability: queryCapability, auto_retry: false },
  });
  pushOutbox(data, {
    tenantId, taskId, eventType: 'reconcile_required', at,
    payload: { flag: RECONCILE_FLAG, release_policy_ms: releasePolicyMs, auto_retry: false },
  });
  return { ok: true, task: presentTask(data, task, at), applied: true, reconcile_required: true, auto_retry: false };
}

/**
 * T12 后半：按已配置超时策略停止任务、平台承担未决供应商风险、释放用户预留。
 * 迟到结果之后由 recordLateResult 隔离，不自动追扣。未到策略窗口不得提前释放。
 */
export function releaseByPolicy(data, {
  tenantId, taskId, at = new Date(), actorId = 'system', reason = 'provider_timeout_unknown',
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (task.reconcile?.flag !== RECONCILE_FLAG || task.reconcile.status !== 'pending_verification') {
    return { ok: false, code: 'RECONCILE_REQUIRED' };
  }
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE', state: task.state };
  const marked = new Date(task.reconcile.marked_at).getTime();
  const due = marked + (task.reconcile.release_policy_ms ?? DEFAULT_RECONCILE_RELEASE_MS);
  if (new Date(at).getTime() < due) {
    return { ok: false, code: 'RECONCILE_BLOCKED', release_due_at: new Date(due).toISOString(), note: '未到公示超时释放窗口' };
  }

  // 释放该任务所有单位仍活动的预留；幂等操作键保证重复执行不重复释放。
  const released = {};
  for (const unit of Object.keys(task.budget.reserved)) {
    const remaining = v2ReservedForTask(data, tenantId, unit, taskId);
    if (remaining <= 0) continue;
    const res = appendV2Entry(data, {
      type: 'release', unit, amount: remaining, tenantId, taskId,
      uniqueOperationKey: `release:timeout:${taskId}:${unit}`,
      memo: `超时未知按政策释放 ${remaining} ${unit}（平台承担未决供应商风险）`,
      actor: actorId, at,
    });
    if (!res.ok) return res;
    released[unit] = remaining;
    task.budget.released[unit] = (task.budget.released[unit] ?? 0) + remaining;
  }
  for (const item of taskItems(data, tenantId, taskId)) {
    if (item.status === 'pending' || item.status === 'running') {
      item.status = 'failed';
      item.ledger_state = 'released';
      item.settled_at = nowAt(at);
    }
  }
  task.reconcile.status = 'released_pending_manual';
  task.reconcile.resolved_at = nowAt(at);
  task.reconcile.resolution = 'user_reservation_released_late_results_isolated';
  task.state = 'failed';
  task.stage = 'awaiting_reconciliation';
  task.terminal_at = nowAt(at);
  task.terminal_reason = reason;
  task.lease = null;
  task.updated_at = nowAt(at);
  pushOutbox(data, {
    tenantId, taskId, eventType: 'timeout_released', at,
    payload: { released, late_result_policy: 'isolate_no_capture', reason },
  });
  return { ok: true, task: presentTask(data, task, at), released, late_result_policy: 'isolate_no_capture' };
}

/**
 * 迟到供应商结果：已终态 / 待核实释放后一律隔离存档，不改终态、不结算、不迟到追扣。
 * 未终态且仍持有有效 fencing token 的正常结果走 completeItem。
 */
export function recordLateResult(data, {
  tenantId, taskId, workerId = null, fencingToken = null, at = new Date(),
  providerRequestId = null, outcome = 'succeeded',
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  const isolated = isTerminalTaskState(task.state)
    || task.reconcile?.status === 'released_pending_manual'
    || task.cancel_flag === CANCEL_FLAG;
  if (isolated) {
    const attempt = recordAttempt(data, {
      tenantId, taskId, itemId: null, workerId, fencingToken, at,
      kind: 'provider', status: 'late_isolated',
      businessRound: task.business_round, technicalAttempt: task.technical_attempt,
      providerRequestId,
      cost: { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
    });
    pushOutbox(data, {
      tenantId, taskId, eventType: 'late_result_isolated', at,
      payload: { provider_request_id: providerRequestId, outcome, captured: false, note: '迟到结果隔离，不改终态、不追扣' },
    });
    return { ok: true, isolated: true, attempt: { ...attempt }, captured: false, task: presentTask(data, task, at) };
  }
  // 非隔离场景：仍待核实未释放时，迟到结果只留痕，不自动改写任务或结算（防盲重发/盲追扣）。
  if (task.reconcile?.flag === RECONCILE_FLAG) {
    const attempt = recordAttempt(data, {
      tenantId, taskId, itemId: null, workerId, fencingToken, at,
      kind: 'provider', status: 'late_isolated',
      businessRound: task.business_round, technicalAttempt: task.technical_attempt,
      providerRequestId,
      cost: { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
    });
    return {
      ok: true, isolated: true, applied: false, attempt: { ...attempt }, captured: false,
      note: '待核实期间迟到结果只留痕，等待人工对账结论', task: presentTask(data, task, at),
    };
  }
  return { ok: false, code: 'LEASE_NOT_HELD', note: '正常结果请走交付项结算接口' };
}

/** 技术重试：独立计数、独立上限；待核实状态禁止自动重发。 */
export function planTechnicalRetry(data, { tenantId, taskId, at = new Date() } = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (task.reconcile?.flag === RECONCILE_FLAG) return { ok: false, code: 'RECONCILE_BLOCKED', note: '超时未知不盲重发' };
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE' };
  if (task.technical_attempt >= task.max_technical_attempts) {
    return { ok: false, code: 'TECHNICAL_RETRY_LIMIT', technical_attempt: task.technical_attempt };
  }
  return { ok: true, next_technical_attempt: task.technical_attempt + 1, max: task.max_technical_attempts, business_round: task.business_round };
}

export function applyTechnicalRetry(data, { tenantId, taskId, workerId = null, at = new Date() } = {}) {
  const plan = planTechnicalRetry(data, { tenantId, taskId, at });
  if (!plan.ok) return plan;
  const task = findTask(data, tenantId, taskId);
  task.technical_attempt = plan.next_technical_attempt;
  task.updated_at = nowAt(at);
  recordAttempt(data, {
    tenantId, taskId, itemId: null, workerId, fencingToken: task.lease?.fencing_token ?? null, at,
    kind: 'technical_retry', status: 'started',
    businessRound: task.business_round, technicalAttempt: task.technical_attempt,
    cost: { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
  });
  return { ok: true, task: presentTask(data, task, at), technical_attempt: task.technical_attempt, business_round: task.business_round };
}

/** 业务修订：独立计数、独立上限；不重置技术重试计数。 */
export function planBusinessRevision(data, { tenantId, taskId } = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE' };
  if (task.business_round >= task.max_business_rounds) {
    return { ok: false, code: 'BUSINESS_REVISION_LIMIT', business_round: task.business_round };
  }
  return { ok: true, next_business_round: task.business_round + 1, max: task.max_business_rounds, technical_attempt: task.technical_attempt };
}

export function applyBusinessRevision(data, { tenantId, taskId, at = new Date(), workerId = null } = {}) {
  const plan = planBusinessRevision(data, { tenantId, taskId });
  if (!plan.ok) return plan;
  const task = findTask(data, tenantId, taskId);
  task.business_round = plan.next_business_round;
  task.updated_at = nowAt(at);
  recordAttempt(data, {
    tenantId, taskId, itemId: null, workerId, fencingToken: task.lease?.fencing_token ?? null, at,
    kind: 'business_revision', status: 'started',
    businessRound: task.business_round, technicalAttempt: task.technical_attempt,
    cost: { status: 'unknown', estimated_cost_cents: null, actual_cost_cents: null, currency: 'CNY', amount_unit: 'cent' },
  });
  return { ok: true, task: presentTask(data, task, at), business_round: task.business_round, technical_attempt: task.technical_attempt };
}

/** 用户取消：cancel_flag 标记 + 释放未结算预留；终态不可改。 */
export function cancelTask(data, { tenantId, taskId, actorId = 'system', reason = 'user_cancelled', at = new Date() } = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (isTerminalTaskState(task.state)) return { ok: false, code: 'TASK_TERMINAL_IMMUTABLE', state: task.state };
  if (task.cancel_flag === CANCEL_FLAG) {
    return { ok: true, task: presentTask(data, task, at), applied: false, idempotent: true };
  }
  if (!canTransitionTaskState(task.state, 'cancelled')) return { ok: false, code: 'TASK_STATE_INVALID', state: task.state };
  task.cancel_flag = CANCEL_FLAG;
  for (const unit of Object.keys(task.budget.reserved)) {
    const remaining = v2ReservedForTask(data, tenantId, unit, taskId);
    if (remaining <= 0) continue;
    const res = appendV2Entry(data, {
      type: 'release', unit, amount: remaining, tenantId, taskId,
      uniqueOperationKey: `release:cancel:${taskId}:${unit}`,
      memo: `用户取消释放 ${remaining} ${unit}`, actor: actorId, at,
    });
    if (!res.ok) return res;
    task.budget.released[unit] = (task.budget.released[unit] ?? 0) + remaining;
  }
  for (const item of taskItems(data, tenantId, taskId)) {
    if (item.status === 'pending' || item.status === 'running') {
      item.status = 'failed';
      item.ledger_state = 'released';
      item.settled_at = nowAt(at);
    }
  }
  task.state = 'cancelled';
  task.terminal_at = nowAt(at);
  task.terminal_reason = reason;
  task.lease = null;
  task.updated_at = nowAt(at);
  pushOutbox(data, { tenantId, taskId, eventType: 'task_cancelled', at, payload: { reason, actor: actorId } });
  return { ok: true, task: presentTask(data, task, at), applied: true };
}

/** 审核结论独立存储：只由店主/管理员裁决，不改任务状态、不代替账本状态。 */
export function recordReview(data, {
  tenantId, taskId, actorV2Role, conclusion, reportRef = null, actorId = null, at = new Date(),
} = {}) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
  if (!['shop_owner', 'admin'].includes(actorV2Role)) return { ok: false, code: 'REVIEW_FORBIDDEN' };
  if (!['pending', 'approved', 'rejected'].includes(conclusion)) {
    return { ok: false, code: 'REVIEW_CONCLUSION_INVALID' };
  }
  if (conclusion === 'approved' && (typeof reportRef !== 'string' || reportRef.trim() === '')) {
    return { ok: false, code: 'REVIEW_CONCLUSION_INVALID', reason: '审核通过必须绑定输出与报告引用' };
  }
  task.review_state = {
    status: conclusion,
    conclusion,
    report_ref: reportRef,
    decided_at: nowAt(at),
    decided_by: actorId,
  };
  task.updated_at = nowAt(at);
  pushOutbox(data, { tenantId, taskId, eventType: 'review_recorded', at, payload: { conclusion, report_ref: reportRef } });
  return { ok: true, task: presentTask(data, task, at) };
}

/** 任务对外视图：三类状态分别表达，不输出内部大字段。 */
export function presentTask(data, task, at = new Date()) {
  const items = taskItems(data, task.tenant_id, task.id).map(item => ({
    id: item.id,
    deliverable_id: item.deliverable_id,
    unit: item.unit,
    credits: item.credits,
    status: item.status,
    ledger_state: item.ledger_state,
    settled_at: item.settled_at,
  }));
  return {
    id: task.id,
    tenant_id: task.tenant_id,
    quote_id: task.quote_id,
    rate_version: task.rate_version,
    input_hash: task.input_hash,
    idempotency_key: task.idempotency_key,
    state: task.state,
    stage: task.stage,
    // 三类状态分别表达，各有权威来源。
    cancel_flag: task.cancel_flag,
    reconcile: task.reconcile ? { ...task.reconcile } : null,
    review_state: { ...task.review_state },
    ledger_state: { ...task.budget },
    technical_attempt: task.technical_attempt,
    business_round: task.business_round,
    max_technical_attempts: task.max_technical_attempts,
    max_business_rounds: task.max_business_rounds,
    lease: task.lease ? {
      worker_id: task.lease.worker_id,
      fencing_token: task.lease.fencing_token,
      expires_at: task.lease.expires_at,
      active: leaseActive(task, at),
    } : null,
    lease_epoch: task.lease_epoch,
    items,
    created_at: task.created_at,
    created_by: task.created_by,
    updated_at: task.updated_at,
    terminal_at: task.terminal_at,
    terminal_reason: task.terminal_reason,
  };
}

export function getTask(data, tenantId, taskId, at = new Date()) {
  const task = findTask(data, tenantId, taskId);
  if (!task) return null;
  return presentTask(data, task, at);
}

export function listTasks(data, tenantId, { limit = 100 } = {}) {
  const tasks = Object.values(data.v2_tasks ?? {})
    .filter(task => task.tenant_id === tenantId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
    .map(task => presentTask(data, task));
  return { ok: true, tasks, count: tasks.length };
}

export function listAttempts(data, tenantId, { taskId = null, limit = 100 } = {}) {
  const attempts = Object.values(data.v2_task_attempts ?? {})
    .filter(attempt => attempt.tenant_id === tenantId && (taskId === null || attempt.task_id === taskId))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(0, limit)
    .map(attempt => ({ ...attempt }));
  return { ok: true, attempts, count: attempts.length };
}
