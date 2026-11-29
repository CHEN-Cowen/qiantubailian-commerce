/**
 * V2.0 W07：真实进程内异步事件循环 worker（PRD R04/R06/R11；04 文档 P0-07 / T17；
 * 03 文档 4.1「提交事务后才派发」、4.2「领取租约 + fencing token」、6 节「后台任务带租户」）。
 *
 * 解除的阻塞：W03-R2（影响分析事件只有 pending/done/failed 与手工 settle，无真实异步消费
 * worker 与重跑端点）、W04-R2（W04 已建 outbox + 租约/fencing 状态机，但未启动真实 worker，
 * 崩溃恢复为模拟故障注入）。
 *
 * 与 legacy / W03 / W04 的关系（DECISIONS D37）：
 * - **不扫描** W03 发布产生的 `catalog_events`：其 payload 无 W07 标记，保持 W03 手工 settle
 *   行为与 `test/v2-p0-03.js` 归档/失败用例不变。worker 只消费 `v2_worker_jobs` 里的作业，
 *   作业来源有三：W07 自建影响分析请求（source=impact_analysis）、显式桥接的 W03 既有
 *   pending 事件（source=bridge）、显式纳管的 W04 outbox 事件（source=outbox）。
 * - 不改写 W04 `v2_outbox_events` 的语义：消费只调 `publishOutboxEvent`（幂等发布），
 *   不改变 `test/v2-p0-04.js` 对 outbox 的断言。
 * - 不碰 legacy `jobs.mjs` / `runs` / `events`。
 *
 * 边界（必须如实标注，不得冒充）：
 * - 这是**单进程内真实异步事件循环**：start() 后由 setTimeout 事件循环后台自动 tick，
 *   经 `store.mutate` 串行化消费，stop() await 在途 Promise。它解决「没有真实 worker 进程」，
 *   但**独立多写进程 / 进程级 kill 崩溃恢复**仍属 W04-R3 / X16 未验证（多进程写会绕过
 *   单进程 JSON 串行化事务边界）。
 * - T17 的「生产数据迁移重跑」属 P0-09；本模块只做事件/影响分析作业的失败重跑与
 *   「不重复、不伪造、不清零、未知隔离、原始证据保留」，不冒充生产迁移演练。
 *
 * 领域函数统一在调用方传入的 `data` draft 上操作，返回 `{ok:false,code}` / `{ok:true,...}`，
 * 不抛 ApiError；失败是正常业务结果（必须落盘 failed 记录供重跑），不能靠抛错回滚。
 */
import { randomBytes } from 'node:crypto';
import {
  W07_TABLES, classifyContent, findContent, writeAssessment,
  requestImpactAnalysis,
} from './impact-analysis.mjs';
import { publishOutboxEvent } from './task-v2.mjs';

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const atTime = at => new Date(at).getTime();

export const WORKER_SOURCES = Object.freeze(['impact_analysis', 'bridge', 'outbox']);
export const WORKER_JOB_STATES = Object.freeze(['pending', 'running', 'succeeded', 'failed', 'dead_letter']);
export const WORKER_RERUNNABLE_STATES = Object.freeze(['failed', 'dead_letter']);
/** 复用 W04 LEDGER_ERROR_CATALOG 已登记的码，不重复登记（R10 十三码键集合不变）。 */
export const FENCING_TOKEN_REJECTED = 'FENCING_TOKEN_REJECTED';
export const LEASE_HELD = 'LEASE_HELD';

function ensureTables(data) {
  if (!data.v2_worker_jobs) data.v2_worker_jobs = {};
  if (!data.v2_worker_runs) data.v2_worker_runs = {};
}

function findJob(data, tenantId, jobId) {
  const row = data.v2_worker_jobs?.[jobId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}

function leaseExpired(job, at) {
  return !job.lease || atTime(job.lease.expires_at) <= atTime(at);
}

/** 跨租户一律按不存在处理，不泄漏作业存在性。 */
export function getJob(data, tenantId, jobId) {
  return findJob(data, tenantId, jobId);
}

export function presentJob(row) {
  if (!row) return null;
  return {
    job_id: row.id, tenant_id: row.tenant_id, project_id: row.project_id,
    source: row.source, event_id: row.event_id, event_ref: row.event_ref,
    status: row.status, lease: row.lease ? { ...row.lease } : null,
    lease_epoch: row.lease_epoch, attempts: row.attempts, max_attempts: row.max_attempts,
    payload: structuredClone(row.payload ?? {}),
    last_error: row.last_error, result: row.result ? structuredClone(row.result) : null,
    history: structuredClone(row.history ?? []),
    created_at: row.created_at, created_by: row.created_by,
    settled_at: row.settled_at, terminal_reason: row.terminal_reason,
  };
}

export function listJobs(data, tenantId, { limit = 100 } = {}) {
  const rows = Object.values(data.v2_worker_jobs ?? {})
    .filter(row => row.tenant_id === tenantId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(row => presentJob(row));
  return { ok: true, jobs: rows, count: rows.length };
}

export function listRuns(data, tenantId, { jobId = null, limit = 100 } = {}) {
  const rows = Object.values(data.v2_worker_runs ?? {})
    .filter(row => row.tenant_id === tenantId)
    .filter(row => jobId === null || row.job_id === jobId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(row => ({ ...row }));
  return { ok: true, runs: rows, count: rows.length };
}

function writeRun(data, { job, token, outcome, at, extra = {} }) {
  ensureTables(data);
  const run = {
    id: newId('vwr'), tenant_id: job.tenant_id, project_id: job.project_id ?? null,
    job_id: job.id, event_id: job.event_id ?? null, source: job.source,
    worker_id: extra.worker_id ?? 'v2-async-worker',
    token, attempt: job.attempts, outcome,
    assessments_written: extra.assessments_written ?? 0,
    event_settled: Boolean(extra.event_settled),
    outbox_published: Boolean(extra.outbox_published),
    error: extra.error ?? null,
    // 原始证据保留：run 是 append-only 审计，重跑追加新 run，不删不改旧 run。
    immutable: true, created_at: nowAt(at),
  };
  data.v2_worker_runs[run.id] = run;
  return run;
}

/**
 * 领取租约：仅 pending 或「running 且租约已过期」可接管；fencing token 单调递增。
 * 相同 token 的迟到写会被 assertFencing 拒绝，不会重复消费/重复结算。
 */
export function claimJob(data, {
  tenantId, jobId, workerId = 'v2-async-worker', at = new Date(), leaseTtlMs = 30_000,
} = {}) {
  ensureTables(data);
  const job = findJob(data, tenantId, jobId);
  if (!job) return { ok: false, code: 'WORKER_JOB_NOT_FOUND' };
  if (job.status === 'succeeded') return { ok: false, code: 'WORKER_JOB_ALREADY_SUCCEEDED', job_id: jobId };
  if (job.status === 'running' && !leaseExpired(job, at)) {
    return { ok: false, code: LEASE_HELD, job_id: jobId, lease_epoch: job.lease_epoch };
  }
  if (job.status === 'failed' || job.status === 'dead_letter') {
    return { ok: false, code: 'WORKER_JOB_NOT_RERUNNABLE', job_id: jobId, status: job.status };
  }
  job.lease_epoch = (job.lease_epoch ?? 0) + 1;
  const token = job.lease_epoch;
  job.lease = {
    owner: workerId, token,
    acquired_at: nowAt(at),
    expires_at: new Date(atTime(at) + leaseTtlMs).toISOString(),
  };
  job.status = 'running';
  job.attempts = (job.attempts ?? 0) + 1;
  job.history = [...(job.history ?? []), { action: 'claimed', token, attempt: job.attempts, at: nowAt(at) }];
  return { ok: true, job_id: jobId, token, attempt: job.attempts };
}

/** fencing 校验：迟到旧 token / 非 running 状态一律拒绝，不重复消费、不重复结算。 */
export function assertFencing(data, { tenantId, jobId, token } = {}) {
  const job = findJob(data, tenantId, jobId);
  if (!job) return { ok: false, code: 'WORKER_JOB_NOT_FOUND' };
  if (job.status !== 'running' || job.lease_epoch !== token) {
    return {
      ok: false, code: FENCING_TOKEN_REJECTED, job_id: jobId,
      lease_epoch: job.lease_epoch, supplied_token: token, status: job.status,
      note: '迟到的旧工作者写入被拒绝，任务未重复结算或扣费',
    };
  }
  return { ok: true, job };
}

/** 同一次尝试不重复写评估结论（T17「不重复、不伪造」的可观察落点）。 */
function hasAssessmentForAttempt(data, job, contentVersionId) {
  return Object.values(data.v2_impact_assessments ?? {})
    .some(row => row.job_id === job.id && row.attempt === job.attempts
      && row.content_version_id === contentVersionId);
}

/**
 * 执行一次作业的业务（在已 claim 的同一 draft 内）：
 * - impact_analysis / bridge：逐内容版本做确定性三分类并 append-only 写结论；
 *   `fail_until_attempt` 是测试故障注入（testing），模拟分析失败以验证可重跑。
 * - outbox：调 W04 publishOutboxEvent 幂等发布，不改变其语义。
 * 失败先于任何评估写入，保证「失败不产生半份结论」。
 */
function runJobBusiness(data, job, at) {
  const payload = job.payload ?? {};
  if (job.source === 'outbox') {
    const published = publishOutboxEvent(data, {
      tenantId: job.tenant_id, eventId: job.event_ref,
      consumerId: 'v2-async-worker', at,
    });
    if (!published.ok) return { failed: true, error: published.code, outbox_published: false };
    return {
      failed: false, assessments_written: 0,
      outbox_published: published.applied === true,
      outbox_idempotent: published.idempotent === true,
    };
  }
  const failUntilAttempt = Number.isInteger(payload.fail_until_attempt) ? payload.fail_until_attempt : 0;
  if (job.attempts <= failUntilAttempt) {
    return { failed: true, error: 'IMPACT_ANALYSIS_TRANSIENT_FAILURE', assessments_written: 0 };
  }
  const ids = Array.isArray(payload.content_version_ids) ? payload.content_version_ids : [];
  let written = 0;
  for (const cvId of ids) {
    if (hasAssessmentForAttempt(data, job, cvId)) continue;
    const content = findContent(data, job.tenant_id, cvId);
    const classified = classifyContent({
      content, newFacts: payload.new_facts ?? {}, changedFields: payload.changed_fields ?? [],
    });
    writeAssessment(data, {
      tenantId: job.tenant_id, projectId: job.project_id,
      eventId: job.event_id, jobId: job.id,
      contentVersionId: cvId, oldContentVersion: cvId,
      boundSpuVersion: content?.bound_spu_version ?? null,
      changeVersion: payload.change_version ?? null,
      classification: classified, attempt: job.attempts,
      actorId: 'v2-async-worker', at,
    });
    written += 1;
  }
  return { failed: false, assessments_written: written, outbox_published: false };
}

/** 成功提交：校验 fencing → 置 succeeded → settle 关联影响事件 done → 写 append-only run。 */
export function commitJob(data, {
  tenantId, jobId, token, at = new Date(), business = {},
} = {}) {
  const fence = assertFencing(data, { tenantId, jobId, token });
  if (!fence.ok) return fence;
  const job = fence.job;
  let eventSettled = false;
  const event = data.catalog_events?.[job.event_id] ?? null;
  if (event && event.tenant_id === tenantId && event.kind === 'impact_analysis_requested'
    && event.status === 'pending') {
    event.status = 'done';
    event.settled_at = nowAt(at);
    event.settle_note = `v2-async-worker consumed (attempt=${job.attempts}, token=${token})`;
    eventSettled = true;
  }
  job.status = 'succeeded';
  job.lease = null;
  job.result = {
    assessments_written: business.assessments_written ?? 0,
    outbox_published: Boolean(business.outbox_published),
    outbox_idempotent: Boolean(business.outbox_idempotent),
    event_settled: eventSettled, attempt: job.attempts, token,
  };
  job.settled_at = nowAt(at);
  job.terminal_reason = 'succeeded';
  job.last_error = null;
  job.history = [...(job.history ?? []), { action: 'succeeded', token, attempt: job.attempts, at: nowAt(at) }];
  writeRun(data, {
    job, token, at, outcome: 'succeeded',
    extra: {
      assessments_written: business.assessments_written ?? 0,
      event_settled: eventSettled, outbox_published: business.outbox_published,
    },
  });
  return {
    ok: true, job_id: jobId, status: 'succeeded', token,
    assessments_written: business.assessments_written ?? 0,
    event_settled: eventSettled, outbox_published: Boolean(business.outbox_published),
  };
}

/** 失败提交：fencing 校验 → failed/dead_letter → 事件保持 pending（分析待恢复）→ 写 run。 */
export function failJob(data, {
  tenantId, jobId, token, at = new Date(), error = 'IMPACT_ANALYSIS_TRANSIENT_FAILURE',
} = {}) {
  const fence = assertFencing(data, { tenantId, jobId, token });
  if (!fence.ok) return fence;
  const job = fence.job;
  const deadLetter = job.attempts >= (job.max_attempts ?? 3);
  job.status = deadLetter ? 'dead_letter' : 'failed';
  job.lease = null;
  job.last_error = error;
  job.result = { failed: true, error, attempt: job.attempts, token };
  job.history = [...(job.history ?? []), {
    action: deadLetter ? 'dead_letter' : 'failed', token,
    attempt: job.attempts, error, at: nowAt(at),
  }];
  if (deadLetter) {
    job.settled_at = nowAt(at);
    job.terminal_reason = 'technical_retry_limit';
  }
  writeRun(data, { job, token, at, outcome: job.status, extra: { error } });
  // 关键：失败不 settle 事件，catalogStateRoute 继续显示 pending_analysis / 待恢复。
  return {
    ok: true, job_id: jobId, status: job.status, dead_letter: deadLetter,
    error, event_preserved: true, evidence_retained: true,
  };
}

/** 消费一个作业（claim → 执行 → 提交/失败），全部在同一 draft 内。 */
export function processJob(data, {
  tenantId, jobId, token, at = new Date(),
} = {}) {
  const fence = assertFencing(data, { tenantId, jobId, token });
  if (!fence.ok) return fence;
  let business;
  try {
    business = runJobBusiness(data, fence.job, at);
  } catch {
    business = { failed: true, error: 'WORKER_UNEXPECTED_ERROR', assessments_written: 0 };
  }
  if (business.failed) {
    return failJob(data, { tenantId, jobId, token, at, error: business.error });
  }
  return commitJob(data, { tenantId, jobId, token, at, business });
}

/**
 * 失败重跑（T17）：仅 failed/dead_letter 可重跑；已成功一律拒绝（不重复写已成功结论）；
 * 不删 assessments、不删 runs、不清零 history/attempts/lease_epoch（原始证据保留）；
 * 未知租户/跨租户按 404，不伪造、不隔离篡改。
 */
export function rerunJob(data, {
  tenantId, jobId, actorId = 'system', at = new Date(),
} = {}) {
  const job = findJob(data, tenantId, jobId);
  if (!job) return { ok: false, code: 'WORKER_JOB_NOT_FOUND' };
  if (job.status === 'succeeded') return { ok: false, code: 'WORKER_JOB_ALREADY_SUCCEEDED', job_id: jobId };
  if (!WORKER_RERUNNABLE_STATES.includes(job.status)) {
    return { ok: false, code: 'WORKER_JOB_NOT_RERUNNABLE', job_id: jobId, status: job.status };
  }
  job.status = 'pending';
  job.lease = null;
  job.last_error = null;
  job.result = null;
  job.settled_at = null;
  job.terminal_reason = null;
  job.history = [...(job.history ?? []), {
    action: 'rerun', by: actorId, from_attempt: job.attempts, at: nowAt(at),
  }];
  return {
    ok: true, job_id: jobId, status: 'pending', attempts: job.attempts,
    lease_epoch: job.lease_epoch, evidence_retained: true,
    note: '重跑只把作业置回 pending；评估结论与 tick 审计 append-only 保留，不清零、不伪造',
  };
}

/**
 * 显式桥接 W03 既有 pending 影响分析事件：创建一条 source=bridge 作业，
 * **不重复写事件**（requestImpactAnalysis 传 eventId 时只建作业），worker 消费后 settle 该事件。
 * W03 未被桥接的事件保持原样的手工 settle 行为，回归不受影响。
 */
export function enqueueBridgeJob(data, {
  tenantId, eventId, contentVersions = [], newFacts = {}, changedFields = [],
  changeVersion = null, failUntilAttempt = 0, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const event = data.catalog_events?.[eventId] ?? null;
  if (!event || event.tenant_id !== tenantId || event.kind !== 'impact_analysis_requested') {
    return { ok: false, code: 'WORKER_EVENT_NOT_FOUND' };
  }
  // 幂等检查优先于状态拒绝（同 W06 planGuestClaim 修复口径）：worker 可能已在两次桥接
  // 请求之间把事件结算为 done，此时已存在的作业仍应幂等返回，不能误报「事件已结束」。
  const existing = Object.values(data.v2_worker_jobs)
    .find(row => row.tenant_id === tenantId && row.event_ref === eventId && row.source === 'bridge'
      && ['pending', 'running', 'succeeded'].includes(row.status));
  if (existing) return { ok: true, job_id: existing.id, event_id: eventId, idempotent: true };
  if (event.status !== 'pending') {
    return { ok: false, code: 'WORKER_EVENT_NOT_PENDING', status: event.status };
  }
  return requestImpactAnalysis(data, {
    tenantId, projectId: event.project_id, contentVersions,
    newFacts, changedFields, changeVersion, failUntilAttempt,
    source: 'bridge', eventId, actorId, at,
  });
}

/** 显式纳管 W04 outbox 事件：幂等建 source=outbox 作业，消费时只做幂等发布。 */
export function enqueueOutboxJob(data, {
  tenantId, eventId, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const event = data.v2_outbox_events?.[eventId] ?? null;
  if (!event || event.tenant_id !== tenantId) return { ok: false, code: 'WORKER_EVENT_NOT_FOUND' };
  const existing = Object.values(data.v2_worker_jobs)
    .find(row => row.tenant_id === tenantId && row.event_ref === eventId && row.source === 'outbox'
      && ['pending', 'running', 'succeeded'].includes(row.status));
  if (existing) return { ok: true, job_id: existing.id, event_id: eventId, idempotent: true };
  const job = {
    id: newId('vwj'), tenant_id: tenantId, project_id: null,
    source: 'outbox', event_id: eventId, event_ref: eventId,
    status: 'pending', lease: null, lease_epoch: 0,
    attempts: 0, max_attempts: 3, payload: {},
    last_error: null, result: null, history: [],
    created_by: actorId, created_at: nowAt(at), settled_at: null, terminal_reason: null,
  };
  data.v2_worker_jobs[job.id] = job;
  return { ok: true, job_id: job.id, event_id: eventId, idempotent: false };
}

/**
 * 真实进程内异步事件循环 worker。start 后由 setTimeout 后台自动 tick，
 * 无需任何手工端点即产出评估 / settle 事件 / 发布 outbox；stop() await 在途 Promise。
 */
export function createAsyncWorker({
  store, clock = () => new Date(), tickMs = 25, leaseTtlMs = 30_000,
  workerId = 'v2-async-worker',
} = {}) {
  if (!store || typeof store.mutate !== 'function') throw new Error('异步 worker 缺少 store 实例');
  let running = false;
  let timer = null;
  let tickCount = 0;
  let lastError = null;
  const inFlight = new Set();
  const readAt = () => new Date(clock());

  function consumeOne(data, at) {
    ensureTables(data);
    const candidates = Object.values(data.v2_worker_jobs)
      .filter(job => job.status === 'pending' || (job.status === 'running' && leaseExpired(job, at)))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
    const job = candidates[0];
    if (!job) return { processed: false, reason: 'no_pending_job' };
    const claimed = claimJob(data, {
      tenantId: job.tenant_id, jobId: job.id, workerId, at, leaseTtlMs,
    });
    if (!claimed.ok) return { processed: false, reason: claimed.code, job_id: job.id };
    const outcome = processJob(data, {
      tenantId: job.tenant_id, jobId: job.id, token: claimed.token, at,
    });
    return { processed: true, job_id: job.id, source: job.source, token: claimed.token, outcome };
  }

  /** 一次 tick：先只读判断有无待消费作业，无作业不触发写盘（保证 W01–W06 回归零副作用）。 */
  async function tickOnce() {
    const hasWork = await store.read(data => Object.values(data.v2_worker_jobs ?? {})
      .some(job => job.status === 'pending' || (job.status === 'running' && leaseExpired(job, readAt()))));
    tickCount += 1;
    if (!hasWork) return { processed: 0, idle: true, tick_count: tickCount };
    const outcome = await store.mutate(data => consumeOne(data, readAt()));
    return { processed: outcome.processed ? 1 : 0, idle: false, tick_count: tickCount, ...outcome };
  }

  function schedule() {
    if (!running) return;
    timer = setTimeout(() => {
      const promise = (async () => {
        try { await tickOnce(); } catch (error) { lastError = error?.message ?? 'unknown'; }
      })();
      inFlight.add(promise);
      void promise.finally(() => { inFlight.delete(promise); schedule(); });
    }, tickMs);
    timer.unref?.();
  }

  function start() {
    if (running) return { started: false, already_running: true, tick_count: tickCount };
    running = true;
    // 立即消费一次，不等第一个定时周期；随后由 schedule() 持续后台自动 tick。
    const first = (async () => {
      try { await tickOnce(); } catch (error) { lastError = error?.message ?? 'unknown'; }
    })();
    inFlight.add(first);
    void first.finally(() => inFlight.delete(first));
    schedule();
    return { started: true, tick_ms: tickMs, worker_id: workerId, mode: 'in-process-async' };
  }

  /** 停止调度并 await 在途 Promise（jobs.mjs:2174 范式），之后才能安全清理数据目录。 */
  async function stop() {
    running = false;
    if (timer) { clearTimeout(timer); timer = null; }
    await Promise.allSettled([...inFlight]);
    return { stopped: true, tick_count: tickCount, in_flight: inFlight.size };
  }

  /** 等待所有作业离开 pending/running 且在途 tick 收尾（测试确定性等待）。 */
  async function waitIdle({ timeoutMs = 5_000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const busy = await store.read(data => Object.values(data.v2_worker_jobs ?? {})
        .some(job => job.status === 'pending' || job.status === 'running'));
      if (!busy && inFlight.size === 0) return true;
      await new Promise(resolve => setTimeout(resolve, Math.max(5, Math.floor(tickMs / 2))));
    }
    return false;
  }

  function state() {
    return {
      running, tick_count: tickCount, in_flight: inFlight.size,
      last_error: lastError, tick_ms: tickMs, worker_id: workerId,
      mode: 'in-process-async', testing: true,
      note: '单进程内真实异步事件循环；独立多写进程/进程级 kill 崩溃恢复未验证（W04-R3/X16）',
    };
  }

  return { start, stop, tickOnce, waitIdle, state, workerId };
}

export { W07_TABLES };
