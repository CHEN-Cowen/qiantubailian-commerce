/**
 * W07 / P0-07 验收：内容影响分析与交付 / 真实异步 worker 与事件重跑
 * （PRD R04/R06/R11/R12；04 文档 P0-07 / T09 / T17；03 文档 4.1/4.2/4.4）。
 *
 * 全部为本地临时数据目录 + 真实 HTTP + 真实代码行为（模拟 clock / 文件生成 / 故障注入），
 * 无真实模型、无真实上传、无真实支付、无真实对象存储、无生产迁移。
 * 边界如实标注：单进程内真实异步事件循环；独立多写进程 / 进程级崩溃恢复未验证；
 * T17 生产数据迁移重跑属 P0-09，本文件只验证事件/作业消费重跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import {
  ERROR_CATALOG, IMPACT_ERROR_CATALOG, DELIVERY_ERROR_CATALOG,
  WORKER_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import {
  W07_TABLES, IMPACT_RULE_VERSION, classifyContent, registerContent, findContent,
  requestImpactAnalysis, writeAssessment, latestAssessment, listAssessments,
  waiveAssessment, correctImpact, assertExportable, listContents,
} from '../src/v2/impact-analysis.mjs';
import {
  normalizeSpec, createDelivery, getDelivery, reissueCredential, fetchDelivery, listDeliveries,
} from '../src/v2/delivery.mjs';
import {
  WORKER_SOURCES, claimJob, assertFencing, commitJob, processJob, rerunJob,
  enqueueBridgeJob, enqueueOutboxJob, listJobs, listRuns,
} from '../src/v2/async-worker.mjs';
import { appendV2Entry, v2BalanceOf, v2LedgerEntries } from '../src/v2/ledger-v2.mjs';

const T0 = Date.parse('2026-11-29T04:00:00.000Z');
const LIMITS = { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 };
const TENANT = 'tenant_w07';
const SPEC = { width: 2048, height: 2048, format: 'png' };

const blank = () => ({
  catalog_events: {}, v2_outbox_events: {},
  v2_content_versions: {}, v2_impact_assessments: {}, v2_export_deliveries: {},
  v2_worker_jobs: {}, v2_worker_runs: {},
  v2_ledger_accounts: {}, v2_ledger_lots: {}, v2_ledger_entries: {}, v2_ledger_reservations: {},
});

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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w07-'));
  let now = T0;
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    allowScenarioInjection: true, guestLimits: LIMITS,
  });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return {
    port: address.port, dir, app, store: app.store, worker: app.v2Worker,
    advance: ms => { now += ms; }, clock,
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
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

async function grantHd(port, session, amount = 5, key = 'w07-hd') {
  return request(port, '/api/v2/ledger/grant', {
    method: 'POST', headers: auth(session),
    body: { unit: 'hd_download', amount, operation_key: key },
  });
}

async function requestImpact(port, session, body) {
  return request(port, '/api/v2/impact/requests', {
    method: 'POST', headers: auth(session), body,
  });
}

async function createDeliveryHttp(port, session, body) {
  return request(port, '/api/v2/deliveries', {
    method: 'POST', headers: auth(session), body,
  });
}

// ---------------------------------------------------------------- 领域层

test('W07 领域：5 张新表缺表补齐不 bump schema、3 错误码分表接入且 R10 十三码不变', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w07-store-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dir });
  await store.init();
  const raw = await store.read(data => structuredClone(data));
  for (const table of W07_TABLES) assert.ok(Object.hasOwn(raw, table), `missing ${table}`);
  assert.equal(raw.schema_version, 1);
  assert.equal(Object.keys(ERROR_CATALOG).length, 13);
  assert.equal(Object.keys(IMPACT_ERROR_CATALOG).length, 16);
  assert.equal(Object.keys(DELIVERY_ERROR_CATALOG).length, 5);
  assert.equal(Object.keys(WORKER_ERROR_CATALOG).length, 6);
  assert.equal(lookupErrorCode('IMPACT_CONFLICT_EXPORT_BLOCKED').status, 409);
  assert.equal(lookupErrorCode('DELIVERY_CREDENTIAL_INVALID').status, 403);
  assert.equal(lookupErrorCode('WORKER_JOB_ALREADY_SUCCEEDED').status, 409);
  assert.equal(lookupErrorCode('FENCING_TOKEN_REJECTED').status, 409);
  assert.equal(lookupErrorCode('EXPORT_FAILED').status, 502);
  assert.equal(WORKER_SOURCES.length, 3);
});

test('W07 领域/R06：三分类确定性规则（事实冲突 / 建议检查 / 无需更新 / 未知不判无需更新）', () => {
  const conflict = classifyContent({
    content: { depicted_facts: { '容量': '500ml' }, spec_snapshot_present: true, dependencies_complete: true },
    newFacts: { '容量': '750ml' }, changedFields: ['容量'],
  });
  assert.equal(conflict.classification, 'must_update');
  assert.ok(conflict.hit_fields.includes('容量'));
  assert.equal(conflict.evidence.find(e => e.field === '容量')?.verdict, 'direct_conflict');
  assert.equal(conflict.rule_version, IMPACT_RULE_VERSION);
  assert.equal(conflict.model_version, null, 'AI/视觉模型未接入，不得伪造模型结论');
  assert.equal(conflict.confidence, 'deterministic');

  for (const field of ['颜色', '规格', '包装', '净含量', '数量']) {
    const hit = classifyContent({
      content: { depicted_facts: { [field]: '旧值' }, spec_snapshot_present: true, dependencies_complete: true },
      newFacts: { [field]: '新值' }, changedFields: [field],
    });
    assert.equal(hit.classification, 'must_update', `${field} 应判必须更新`);
  }

  const material = classifyContent({
    content: { depicted_facts: {}, spec_snapshot_present: true, dependencies_complete: true },
    newFacts: {}, changedFields: ['材质'],
  });
  assert.equal(material.classification, 'needs_review');
  assert.ok(material.reason.includes('material_visual_uncertainty'));
  assert.equal(classifyContent({
    content: { depicted_facts: {}, spec_snapshot_present: false, dependencies_complete: true },
    newFacts: {}, changedFields: ['名称'],
  }).classification, 'needs_review');
  assert.equal(classifyContent({
    content: { depicted_facts: {}, spec_snapshot_present: true, dependencies_complete: false },
    newFacts: {}, changedFields: ['名称'],
  }).classification, 'needs_review');

  const internal = classifyContent({
    content: { depicted_facts: {}, spec_snapshot_present: true, dependencies_complete: true, referenced_by_picture_or_text: false },
    newFacts: {}, changedFields: ['internal_note'],
  });
  assert.equal(internal.classification, 'no_update');
  assert.equal(internal.reason, 'internal_note_only');

  // R06「不用 AI 无依据判无需更新」：无内容记录/未知恒 needs_review
  const unknown = classifyContent({ content: null, newFacts: { '容量': '750ml' }, changedFields: ['容量'] });
  assert.equal(unknown.classification, 'needs_review');
  assert.equal(unknown.confidence, 'unknown');
  assert.equal(unknown.reason, 'content_record_missing');
  // 有事实字段但图上无记录可核对 → 建议检查，不自动宣称可用
  const noDepicted = classifyContent({
    content: { depicted_facts: {}, spec_snapshot_present: true, dependencies_complete: true },
    newFacts: { '容量': '750ml' }, changedFields: ['容量'],
  });
  assert.equal(noDepicted.classification, 'needs_review');
  assert.ok(noDepicted.reason.includes('depicted_facts_unknown'));
});

test('W07 领域/R06：结论 append-only 多次保留、图仍绑定旧版本、字段逐项可核对', () => {
  const data = blank();
  const registered = registerContent(data, {
    tenantId: TENANT, contentVersionId: 'cv1', boundSpuVersion: 3,
    depictedFacts: { '容量': '500ml' }, at: T0,
  });
  assert.equal(registered.ok, true);
  assert.equal(registerContent(data, { tenantId: TENANT, contentVersionId: 'cv1', at: T0 }).code, 'IMPACT_CONTENT_DUPLICATE');
  const first = writeAssessment(data, {
    tenantId: TENANT, eventId: 'ev1', jobId: 'job1', contentVersionId: 'cv1',
    boundSpuVersion: 3, changeVersion: 4, attempt: 1, at: T0,
    classification: classifyContent({ content: findContent(data, TENANT, 'cv1'), newFacts: { '容量': '750ml' } }),
  });
  const second = writeAssessment(data, {
    tenantId: TENANT, eventId: 'ev1', jobId: 'job1', contentVersionId: 'cv1',
    boundSpuVersion: 3, changeVersion: 4, attempt: 2, supersedes: first.id, at: T0 + 1000,
    classification: classifyContent({ content: findContent(data, TENANT, 'cv1'), newFacts: { '容量': '500ml' } }),
  });
  assert.equal(Object.keys(data.v2_impact_assessments).length, 2, '多次结论保留，不覆盖历史');
  assert.equal(first.superseded_by, second.id);
  assert.equal(second.bound_spu_version, 3, '图仍绑定旧商品版本');
  assert.equal(latestAssessment(data, TENANT, 'cv1').id, second.id);
  assert.equal(findContent(data, TENANT, 'cv1').immutable, true);
  const listed = listAssessments(data, TENANT, { contentVersionId: 'cv1' });
  assert.equal(listed.count, 2);
  for (const row of listed.assessments) {
    for (const key of ['event_id', 'job_id', 'content_version_id', 'old_content_version', 'bound_spu_version',
      'change_version', 'hit_fields', 'evidence', 'rule_version', 'model_version', 'confidence', 'human_conclusion']) {
      assert.ok(Object.hasOwn(row, key), `评估记录缺少 ${key}`);
    }
    assert.equal(row.immutable, true);
  }
  assert.equal(listContents(data, TENANT).count, 1);
});

test('W07 领域/R06：人工豁免需理由+权限+审计，事实冲突不得仅改标签绕过（须纠正依据重做）', () => {
  const data = blank();
  registerContent(data, {
    tenantId: TENANT, contentVersionId: 'cvReview',
    depictedFacts: {}, spec_snapshot_present: true, dependencies_complete: true, at: T0,
  });
  const review = writeAssessment(data, {
    tenantId: TENANT, eventId: 'ev', jobId: 'job', contentVersionId: 'cvReview', attempt: 1, at: T0,
    classification: classifyContent({ content: findContent(data, TENANT, 'cvReview'), newFacts: {}, changedFields: ['材质'] }),
  });
  assert.equal(review.classification, 'needs_review');
  assert.equal(waiveAssessment(data, { tenantId: TENANT, assessmentId: review.id, reason: '理由充分可豁免', actorV2Role: 'editor' }).code, 'IMPACT_WAIVER_FORBIDDEN');
  assert.equal(waiveAssessment(data, { tenantId: TENANT, assessmentId: review.id, reason: '短', actorV2Role: 'admin' }).code, 'IMPACT_WAIVER_REASON_REQUIRED');
  const waived = waiveAssessment(data, {
    tenantId: TENANT, assessmentId: review.id, reason: '已人工核对画面未引用该字段', actorV2Role: 'shop_owner', actorId: 'owner1', at: T0 + 1000,
  });
  assert.equal(waived.ok, true);
  assert.equal(waived.assessment.human_conclusion.type, 'waived');
  assert.equal(waived.assessment.human_conclusion.by, 'owner1');
  assert.equal(waived.assessment.classification, 'no_update');
  assert.equal(data.v2_impact_assessments[review.id].superseded_by, waived.assessment.assessment_id);
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvReview' }).ok, true);

  // 事实冲突：容量改变 + 旧图含原容量 → must_update，禁止当当前内容新导出
  registerContent(data, {
    tenantId: TENANT, contentVersionId: 'cvConflict', boundSpuVersion: 2,
    depictedFacts: { '容量': '500ml' }, at: T0,
  });
  const mustUpdate = writeAssessment(data, {
    tenantId: TENANT, eventId: 'ev', jobId: 'job', contentVersionId: 'cvConflict',
    boundSpuVersion: 2, changeVersion: 3, attempt: 1, at: T0,
    classification: classifyContent({ content: findContent(data, TENANT, 'cvConflict'), newFacts: { '容量': '750ml' }, changedFields: ['容量'] }),
  });
  assert.equal(mustUpdate.classification, 'must_update');
  assert.equal(waiveAssessment(data, {
    tenantId: TENANT, assessmentId: mustUpdate.id, reason: '想直接改成无需更新', actorV2Role: 'shop_owner',
  }).code, 'IMPACT_FACT_CONFLICT_WAIVER_FORBIDDEN');
  const gate = assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvConflict' });
  assert.equal(gate.code, 'IMPACT_CONFLICT_EXPORT_BLOCKED');
  assert.ok(gate.hit_fields.includes('容量'));
  // 纠正依据/重做：新增内容版本并按新事实重评，仍冲突则继续阻断
  const corrected = correctImpact(data, {
    tenantId: TENANT, assessmentId: mustUpdate.id,
    correctedFacts: { '容量': '750ml' }, newFacts: { '容量': '750ml' }, at: T0 + 2000,
  });
  assert.equal(corrected.ok, true);
  assert.equal(corrected.still_conflicted, false);
  assert.equal(corrected.assessment.old_content_version, 'cvConflict');
  assert.equal(findContent(data, TENANT, corrected.corrected_content_version_id).depicted_facts['容量'], '750ml');
  assert.equal(Object.keys(data.v2_content_versions).length, 3, '历史内容版本保留可读');
  // 若纠正后仍与新事实冲突 → 继续阻断导出
  const stillBad = correctImpact(data, {
    tenantId: TENANT, assessmentId: corrected.assessment.assessment_id,
    correctedFacts: { '容量': '300ml' }, newFacts: { '容量': '750ml' }, at: T0 + 3000,
  });
  assert.equal(stillBad.still_conflicted, true);
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: stillBad.corrected_content_version_id }).code,
    'IMPACT_CONFLICT_EXPORT_BLOCKED');
});

test('W07 领域/R06：导出闸口四态（待分析 / 需人工 / 事实冲突阻断 / 可导出）', () => {
  const data = blank();
  registerContent(data, { tenantId: TENANT, contentVersionId: 'cvP', at: T0 });
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvP' }).code, 'IMPACT_ANALYSIS_PENDING');
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'missing' }).code, 'IMPACT_CONTENT_NOT_FOUND');
  const pendingReview = writeAssessment(data, {
    tenantId: TENANT, eventId: 'e', jobId: 'j', contentVersionId: 'cvP', attempt: 1, at: T0,
    classification: classifyContent({ content: null }),
  });
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvP' }).code, 'IMPACT_REVIEW_REQUIRED');
  waiveAssessment(data, { tenantId: TENANT, assessmentId: pendingReview.id, reason: '人工已核对无画面引用', actorV2Role: 'admin' });
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvP' }).ok, true);
});

test('W07 领域/R11：高清交付预留→校验→凭证→结算；同规格不重复扣；导出失败不扣高清', () => {
  const data = blank();
  appendV2Entry(data, {
    type: 'grant', unit: 'hd_download', amount: 3, tenantId: TENANT,
    uniqueOperationKey: 'g-hd', at: T0,
  });
  registerContent(data, { tenantId: TENANT, contentVersionId: 'cvOk', referencedByPictureOrText: false, at: T0 });
  writeAssessment(data, {
    tenantId: TENANT, eventId: 'e', jobId: 'j', contentVersionId: 'cvOk', attempt: 1, at: T0,
    classification: classifyContent({
      content: findContent(data, TENANT, 'cvOk'), newFacts: {}, changedFields: ['internal_note'],
    }),
  });
  assert.equal(assertExportable(data, { tenantId: TENANT, contentVersionId: 'cvOk' }).ok, true);

  assert.equal(normalizeSpec({ width: 0, height: 10 }).code, 'DELIVERY_SPEC_INVALID');
  const ok = createDelivery(data, { tenantId: TENANT, contentVersionId: 'cvOk', spec: SPEC, at: T0 });
  assert.equal(ok.ok, true);
  assert.equal(ok.charged, true);
  assert.equal(ok.delivery.status, 'succeeded');
  assert.equal(ok.delivery.consumed_hd, 1);
  assert.equal(typeof ok.credential, 'string');
  assert.ok(!JSON.stringify(data).includes(ok.credential), '明文凭证不得落盘，只存哈希');
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').consumed, 1);

  const replay = createDelivery(data, { tenantId: TENANT, contentVersionId: 'cvOk', spec: SPEC, at: T0 + 1000 });
  assert.equal(replay.charged, false);
  assert.equal(replay.idempotent, true);
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').consumed, 1, '同内容版本+同规格重取不重复扣');
  const idempotent = createDelivery(data, {
    tenantId: TENANT, contentVersionId: 'cvOk', spec: SPEC, idempotencyKey: 'idem-1', at: T0 + 2000,
  });
  assert.equal(idempotent.idempotent, true);
  assert.equal(idempotent.charged, false);

  const reissued = reissueCredential(data, { tenantId: TENANT, deliveryId: ok.delivery.delivery_id, at: T0 + 3000 });
  assert.equal(reissued.charged, false);
  assert.equal(fetchDelivery(data, { tenantId: TENANT, deliveryId: ok.delivery.delivery_id, token: reissued.credential }).ok, true);
  assert.equal(fetchDelivery(data, { tenantId: TENANT, deliveryId: ok.delivery.delivery_id, token: 'bad' }).code, 'DELIVERY_CREDENTIAL_INVALID');
  assert.equal(fetchDelivery(data, { tenantId: TENANT, deliveryId: ok.delivery.delivery_id }).code, 'DELIVERY_CREDENTIAL_REQUIRED');

  // 新规格需重新结算（capture 计数 +1）
  const newSpec = createDelivery(data, {
    tenantId: TENANT, contentVersionId: 'cvOk', spec: { width: 1024, height: 1024, format: 'png' }, at: T0 + 4000,
  });
  assert.equal(newSpec.charged, true);
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').consumed, 2);

  // 导出失败：release 回款、consumed 不增、落盘 failed 记录可重试
  const failed = createDelivery(data, {
    tenantId: TENANT, contentVersionId: 'cvOk', spec: { width: 800, height: 800, format: 'png' },
    failGeneration: true, at: T0 + 5000,
  });
  assert.equal(failed.failed, true);
  assert.equal(failed.export_error, 'EXPORT_FAILED');
  assert.equal(failed.consumed_hd, 0);
  assert.equal(failed.delivery.status, 'failed');
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').consumed, 2, '导出失败不消耗高清权益');
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').reserved, 0, '失败预留已释放');
  const retry = createDelivery(data, {
    tenantId: TENANT, contentVersionId: 'cvOk', spec: { width: 800, height: 800, format: 'png' }, at: T0 + 6000,
  });
  assert.equal(retry.charged, true, '失败后重试仍可成功结算');
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').consumed, 3);
  const entries = v2LedgerEntries(data, TENANT, { unit: 'hd_download' }).entries;
  assert.equal(entries.filter(e => e.type === 'capture').length, 3);
  assert.equal(entries.filter(e => e.type === 'release').length, 1);
  assert.equal(getDelivery(data, TENANT, 'nope').code, 'DELIVERY_NOT_FOUND');
  assert.equal(listDeliveries(data, TENANT).count, 4);
});

test('W07 领域/R11：事实冲突旧图不允许作为当前内容导出（导出闸口优先于预留）', () => {
  const data = blank();
  appendV2Entry(data, { type: 'grant', unit: 'hd_download', amount: 2, tenantId: TENANT, uniqueOperationKey: 'g', at: T0 });
  registerContent(data, { tenantId: TENANT, contentVersionId: 'cvT09', depictedFacts: { '容量': '500ml' }, at: T0 });
  writeAssessment(data, {
    tenantId: TENANT, eventId: 'e', jobId: 'j', contentVersionId: 'cvT09', attempt: 1, at: T0,
    classification: classifyContent({ content: findContent(data, TENANT, 'cvT09'), newFacts: { '容量': '750ml' } }),
  });
  const blocked = createDelivery(data, { tenantId: TENANT, contentVersionId: 'cvT09', spec: SPEC, at: T0 });
  assert.equal(blocked.code, 'IMPACT_CONFLICT_EXPORT_BLOCKED');
  assert.equal(v2BalanceOf(data, TENANT, 'hd_download').available, 2, '闸口拒绝不产生任何预留');
  assert.equal(Object.keys(data.v2_export_deliveries).length, 0);
});

test('W07 领域/worker：租约/fencing 拒绝迟到旧 token 写入，不重复消费/结算', () => {
  const data = blank();
  const made = requestImpactAnalysis(data, {
    tenantId: TENANT, contentVersions: [{ content_version_id: 'cvW', depicted_facts: { '容量': '500ml' } }],
    newFacts: { '容量': '750ml' }, changedFields: ['容量'], at: T0,
  });
  assert.equal(made.ok, true);
  const jobId = made.job_id;
  const first = claimJob(data, { tenantId: TENANT, jobId, at: T0 });
  assert.equal(first.ok, true);
  assert.equal(first.token, 1);
  assert.equal(claimJob(data, { tenantId: TENANT, jobId, at: T0 }).code, 'LEASE_HELD');
  // 租约过期后被新工作者接管：fencing token 递增
  data.v2_worker_jobs[jobId].lease.expires_at = new Date(T0 - 1).toISOString();
  const takeover = claimJob(data, { tenantId: TENANT, jobId, at: T0 + 1000 });
  assert.equal(takeover.token, 2);
  // 迟到旧 token 的提交一律拒绝
  const stale = commitJob(data, { tenantId: TENANT, jobId, token: 1, at: T0 + 2000 });
  assert.equal(stale.code, 'FENCING_TOKEN_REJECTED');
  assert.equal(listRuns(data, TENANT).count, 0, '被拒绝的迟到写不得落盘消费审计');
  const processed = processJob(data, { tenantId: TENANT, jobId, token: 2, at: T0 + 2000 });
  assert.equal(processed.ok, true);
  assert.equal(processed.event_settled, true);
  assert.equal(data.catalog_events[made.event_id].status, 'done');
  assert.equal(Object.keys(data.v2_impact_assessments).length, 1);
  assert.equal(listRuns(data, TENANT).count, 1);
  assert.equal(listJobs(data, TENANT).jobs[0].status, 'succeeded');
  assert.equal(rerunJob(data, { tenantId: TENANT, jobId }).code, 'WORKER_JOB_ALREADY_SUCCEEDED');
  assert.equal(assertFencing(data, { tenantId: 'other', jobId, token: 2 }).code, 'WORKER_JOB_NOT_FOUND');
});

test('W07 领域/T17：失败重跑不重复、不伪造、不清零、原始证据保留', () => {
  const data = blank();
  const made = requestImpactAnalysis(data, {
    tenantId: TENANT, contentVersions: [{ content_version_id: 'cvF', depicted_facts: { '容量': '500ml' } }],
    newFacts: { '容量': '750ml' }, changedFields: ['容量'], failUntilAttempt: 1, at: T0,
  });
  const jobId = made.job_id;
  const c1 = claimJob(data, { tenantId: TENANT, jobId, at: T0 });
  const f1 = processJob(data, { tenantId: TENANT, jobId, token: c1.token, at: T0 });
  assert.equal(f1.status, 'failed');
  assert.equal(f1.event_preserved, true);
  assert.equal(data.catalog_events[made.event_id].status, 'pending', '分析失败事件保持待分析/待恢复');
  assert.equal(Object.keys(data.v2_impact_assessments).length, 0, '失败不伪造半份结论');
  assert.equal(rerunJob(data, { tenantId: TENANT, jobId }).ok, true);
  assert.equal(data.v2_worker_jobs[jobId].status, 'pending');
  assert.equal(data.v2_worker_jobs[jobId].attempts, 1, '重跑不清零 attempts');
  assert.equal(data.v2_worker_jobs[jobId].history.some(h => h.action === 'rerun'), true);
  assert.equal(listRuns(data, TENANT).count, 1, '原始 tick 证据保留');
  const c2 = claimJob(data, { tenantId: TENANT, jobId, at: T0 + 1000 });
  assert.equal(c2.attempt, 2);
  const ok = processJob(data, { tenantId: TENANT, jobId, token: c2.token, at: T0 + 1000 });
  assert.equal(ok.status, 'succeeded');
  assert.equal(Object.keys(data.v2_impact_assessments).length, 1, '重跑不重复写已成功结论');
  assert.equal(data.catalog_events[made.event_id].status, 'done');
  assert.equal(listRuns(data, TENANT).count, 2, '重跑追加新 run，不删旧 run');
  // 已成功作业不可重跑；未知/跨租户按 404
  assert.equal(rerunJob(data, { tenantId: TENANT, jobId }).code, 'WORKER_JOB_ALREADY_SUCCEEDED');
  assert.equal(rerunJob(data, { tenantId: 'other', jobId }).code, 'WORKER_JOB_NOT_FOUND');
});

test('W07 领域/worker：桥接 W03 事件不重复写事件；outbox 只做幂等发布', () => {
  const data = blank();
  data.catalog_events.evt_w03 = {
    id: 'evt_w03', tenant_id: TENANT, project_id: null,
    kind: 'impact_analysis_requested', status: 'pending',
    payload: { affected_skus: ['sku1'], check_items: [] },
    created_at: new Date(T0).toISOString(), settled_at: null, settle_note: null,
  };
  const bridged = enqueueBridgeJob(data, {
    tenantId: TENANT, eventId: 'evt_w03',
    contentVersions: [{ content_version_id: 'cvB', depicted_facts: { '容量': '500ml' } }],
    newFacts: { '容量': '750ml' }, changedFields: ['容量'], at: T0,
  });
  assert.equal(bridged.ok, true);
  assert.equal(Object.keys(data.catalog_events).length, 1, '桥接不重复写事件');
  assert.equal(enqueueBridgeJob(data, { tenantId: TENANT, eventId: 'evt_w03', contentVersions: ['cvB'], at: T0 }).idempotent, true);
  const c = claimJob(data, { tenantId: TENANT, jobId: bridged.job_id, at: T0 });
  assert.equal(processJob(data, { tenantId: TENANT, jobId: bridged.job_id, token: c.token, at: T0 }).ok, true);
  assert.equal(data.catalog_events.evt_w03.status, 'done');
  assert.equal(listAssessments(data, TENANT, { eventId: 'evt_w03' }).count, 1);

  data.v2_outbox_events.evt_ob = {
    id: 'evt_ob', event_id: 'evid_ob', tenant_id: TENANT, task_id: null,
    event_type: 'task_submitted', sequence: 1, payload: {}, status: 'pending',
    created_at: new Date(T0).toISOString(), published_at: null, published_by: null,
  };
  const enqueued = enqueueOutboxJob(data, { tenantId: TENANT, eventId: 'evt_ob', at: T0 });
  assert.equal(enqueued.ok, true);
  assert.equal(enqueueOutboxJob(data, { tenantId: TENANT, eventId: 'evt_ob', at: T0 }).idempotent, true);
  const c2 = claimJob(data, { tenantId: TENANT, jobId: enqueued.job_id, at: T0 });
  const published = processJob(data, { tenantId: TENANT, jobId: enqueued.job_id, token: c2.token, at: T0 });
  assert.equal(published.ok, true);
  assert.equal(data.v2_outbox_events.evt_ob.status, 'published');
  assert.equal(data.v2_outbox_events.evt_ob.published_by, 'v2-async-worker');
  assert.equal(enqueueOutboxJob(data, { tenantId: 'other', eventId: 'evt_ob', at: T0 }).code, 'WORKER_EVENT_NOT_FOUND');
});

// ---------------------------------------------------------------- HTTP 层

test('W07 HTTP：契约、未认证 401、CSRF 拒绝、跨租户隔离、编辑人员越权 403', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w07-owner@example.test', 'W07 店主空间');
  const contract = await request(port, '/api/v2/impact/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200);
  assert.deepEqual(contract.json.classifications, ['must_update', 'needs_review', 'no_update']);
  assert.equal(contract.json.rule_version, IMPACT_RULE_VERSION);
  assert.equal(contract.json.tables.length, 5);

  const unauth = await request(port, '/api/v2/impact/requests', { method: 'POST', body: {} });
  assert.equal(unauth.status, 401, JSON.stringify(unauth.json));
  const noCsrf = await request(port, '/api/v2/impact/requests', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}` }, body: {},
  });
  assert.ok([401, 403].includes(noCsrf.status), `CSRF 应拒绝：${JSON.stringify(noCsrf.json)}`);

  const other = await register(port, 'w07-other@example.test', 'W07 他人空间');
  const cross = await request(port, '/api/v2/impact/requests', {
    method: 'POST', headers: auth(other, { 'x-tenant-id': owner.tenant.id }),
    body: { content_versions: [{ content_version_id: 'x', depicted_facts: {} }] },
  });
  assert.ok([403, 404].includes(cross.status), `跨租户写入未被拒绝：${JSON.stringify(cross.json)}`);

  // 编辑人员：publish_and_adopt 为 submit_review，不能做人工豁免（显式三角色裁决）
  await request(port, '/api/v2/workspace', { method: 'POST', headers: auth(owner), body: { confirm: true } });
  const editor = await register(port, 'w07-editor@example.test', 'W07 编辑空间');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w07-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorWaive = await request(port, '/api/v2/impact/assessments/whatever/waive', {
    method: 'POST', headers: auth(editor, { 'x-tenant-id': owner.tenant.id }),
    body: { reason: '编辑人员试图豁免' },
  });
  assert.equal(editorWaive.status, 403, JSON.stringify(editorWaive.json));
  assert.equal(editorWaive.json.details?.operation, 'publish_and_adopt');
});

test('W07 HTTP/R06/T09：真实异步 worker 自动消费（无需手工端点），容量冲突阻断导出', async t => {
  const { port, worker, store } = await running(t);
  const owner = await register(port, 'w07-t09@example.test', 'W07 T09');

  // 兼容关键：无 W07 标记的 W03 风格事件不应被 worker 自动扫描
  await store.mutate(data => {
    data.catalog_events.evt_unbridged = {
      id: 'evt_unbridged', tenant_id: owner.tenant.id, project_id: null,
      kind: 'impact_analysis_requested', status: 'pending',
      payload: { affected_skus: ['sku1'], check_items: [] },
      created_at: new Date(T0).toISOString(), settled_at: null, settle_note: null,
    };
  });

  const made = await requestImpact(port, owner, {
    project_id: null,
    content_versions: [{ content_version_id: 'cv_t09', depicted_facts: { '容量': '500ml' }, bound_spu_version: 2 }],
    new_facts: { '容量': '750ml' }, changed_fields: ['容量'], change_version: 3,
  });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  assert.equal(made.json.status, 'pending_analysis');
  assert.ok(made.json.job_id);
  assert.equal((await request(port, '/api/v2/worker/state', { headers: auth(owner) })).json.worker.running, true);

  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true, 'worker 应自动消费完成');
  const assessments = await request(port, '/api/v2/impact/assessments', { headers: auth(owner) });
  assert.equal(assessments.status, 200);
  assert.equal(assessments.json.count, 1);
  const row = assessments.json.assessments[0];
  assert.equal(row.classification, 'must_update');
  assert.equal(row.bound_spu_version, 2, '图仍绑定旧商品版本');
  assert.equal(row.model_version, null);
  assert.equal(row.rule_version, IMPACT_RULE_VERSION);
  assert.ok(row.evidence.some(e => e.verdict === 'direct_conflict'));

  const jobs = await request(port, '/api/v2/worker/jobs', { headers: auth(owner) });
  assert.equal(jobs.json.jobs[0].status, 'succeeded');
  assert.equal(jobs.json.jobs[0].attempts, 1);
  const runs = await request(port, '/api/v2/worker/runs', { headers: auth(owner) });
  assert.equal(runs.json.count, 1);
  assert.equal(runs.json.runs[0].outcome, 'succeeded');
  assert.equal(runs.json.runs[0].event_settled, true);

  const gate = await request(port, '/api/v2/impact/export-gate?content_version_id=cv_t09', { headers: auth(owner) });
  assert.equal(gate.json.gate.code, 'IMPACT_CONFLICT_EXPORT_BLOCKED');
  const blocked = await createDeliveryHttp(port, owner, { content_version_id: 'cv_t09', spec: SPEC });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.equal(blocked.json.code, 'IMPACT_CONFLICT_EXPORT_BLOCKED');
  const ledger = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(ledger.json.balances.hd_download.available, 0, '闸口阻断不产生任何预留');

  // W03 未桥接事件保持 pending，未被 worker 自动消费（W03-R2 兼容）
  const raw = await store.read(data => structuredClone(data));
  assert.equal(raw.catalog_events.evt_unbridged.status, 'pending');
  assert.equal(raw.catalog_events[made.json.event_id].status, 'done', 'W07 请求事件已被真实异步消费结算');
  assert.equal(Object.values(raw.v2_impact_assessments).filter(a => a.event_id === 'evt_unbridged').length, 0);
});

test('W07 HTTP/R11：高清交付全链（权限→有效性→预留→校验→凭证→结算）、重取不扣、失败不扣', async t => {
  const { port, worker } = await running(t);
  const owner = await register(port, 'w07-r11@example.test', 'W07 R11');
  assert.equal((await grantHd(port, owner, 5, 'r11-hd')).status, 201);

  // no_update：仅内部备注变化且确认不被画面/文案引用
  const made = await requestImpact(port, owner, {
    content_versions: [{ content_version_id: 'cv_ok', depicted_facts: {}, referenced_by_picture_or_text: false }],
    new_facts: {}, changed_fields: ['internal_note'], change_version: 2,
  });
  assert.equal(made.status, 201);
  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true);
  const gate = await request(port, '/api/v2/impact/export-gate?content_version_id=cv_ok', { headers: auth(owner) });
  assert.equal(gate.json.gate.ok, true);
  assert.equal(gate.json.gate.classification, 'no_update');

  const created = await createDeliveryHttp(port, owner, {
    content_version_id: 'cv_ok', spec: SPEC, idempotency_key: 'r11-idem',
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.charged, true);
  assert.equal(created.json.delivery.status, 'succeeded');
  assert.equal(typeof created.json.credential, 'string');
  assert.equal(created.json.delivery.testing, true);
  assert.ok(!JSON.stringify(created.json.delivery).includes(created.json.credential), '响应外只存哈希');
  const deliveryId = created.json.delivery.delivery_id;

  const replay = await createDeliveryHttp(port, owner, {
    content_version_id: 'cv_ok', spec: SPEC, idempotency_key: 'r11-idem',
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.charged, false);
  const sameSpec = await createDeliveryHttp(port, owner, { content_version_id: 'cv_ok', spec: SPEC });
  assert.equal(sameSpec.json.charged, false, '同内容版本+同规格重取不重复扣');

  const reissued = await request(port, `/api/v2/deliveries/${deliveryId}/credential`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(reissued.status, 200);
  assert.equal(reissued.json.charged, false);
  const fetched = await request(port, `/api/v2/deliveries/${deliveryId}/fetch`, {
    method: 'POST', headers: auth(owner), body: { token: reissued.json.credential },
  });
  assert.equal(fetched.status, 200, JSON.stringify(fetched.json));
  assert.equal(fetched.json.file_hash.length, 64);
  assert.equal(fetched.json.testing, true);
  const badToken = await request(port, `/api/v2/deliveries/${deliveryId}/fetch`, {
    method: 'POST', headers: auth(owner), body: { token: 'invalid' },
  });
  assert.equal(badToken.status, 403);
  assert.equal(badToken.json.code, 'DELIVERY_CREDENTIAL_INVALID');
  const queried = await request(port, `/api/v2/deliveries/${deliveryId}`, { headers: auth(owner) });
  assert.equal(queried.status, 200, '响应丢失可查询交付记录');
  assert.equal(queried.json.delivery.credential_reissued >= 2, true);

  let balance = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(balance.json.balances.hd_download.consumed, 1);
  const entries = await request(port, '/api/v2/ledger/entries?unit=hd_download', { headers: auth(owner) });
  assert.equal(entries.json.entries.filter(e => e.type === 'capture').length, 1);

  // 导出失败：502 EXPORT_FAILED、release 回款、consumed 不增、可重试
  const failed = await createDeliveryHttp(port, owner, {
    content_version_id: 'cv_ok', spec: { width: 1024, height: 1024, format: 'png' }, fail_generation: true,
  });
  assert.equal(failed.status, 502, JSON.stringify(failed.json));
  assert.equal(failed.json.code, 'EXPORT_FAILED');
  assert.equal(failed.json.retryable, true);
  assert.equal(failed.json.details.consumed_hd, 0);
  balance = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(balance.json.balances.hd_download.consumed, 1, '导出失败不扣高清');
  assert.equal(balance.json.balances.hd_download.reserved, 0, '失败预留已释放');
  const failedList = await request(port, '/api/v2/deliveries', { headers: auth(owner) });
  assert.equal(failedList.json.deliveries.filter(d => d.status === 'failed').length, 1);
  const retried = await createDeliveryHttp(port, owner, {
    content_version_id: 'cv_ok', spec: { width: 1024, height: 1024, format: 'png' },
  });
  assert.equal(retried.status, 201, JSON.stringify(retried.json));
  assert.equal(retried.json.charged, true);
  balance = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(balance.json.balances.hd_download.consumed, 2);

  // 无效规格 / 交付不存在 / 跨租户不泄漏
  assert.equal((await createDeliveryHttp(port, owner, { content_version_id: 'cv_ok', spec: { width: 0 } })).status, 422);
  assert.equal((await request(port, '/api/v2/deliveries/nope', { headers: auth(owner) })).status, 404);
});

test('W07 HTTP/T17：分析失败可重跑，不重复写结论、不伪造、原始证据保留、事件恢复', async t => {
  const { port, worker, store } = await running(t);
  const owner = await register(port, 'w07-t17@example.test', 'W07 T17');
  const made = await requestImpact(port, owner, {
    content_versions: [{ content_version_id: 'cv_fail', depicted_facts: { '容量': '500ml' } }],
    new_facts: { '容量': '750ml' }, changed_fields: ['容量'], fail_until_attempt: 1,
  });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const jobId = made.json.job_id;
  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true);

  let jobs = await request(port, '/api/v2/worker/jobs', { headers: auth(owner) });
  assert.equal(jobs.json.jobs[0].status, 'failed');
  assert.equal(jobs.json.jobs[0].last_error, 'IMPACT_ANALYSIS_TRANSIENT_FAILURE');
  let assessments = await request(port, '/api/v2/impact/assessments', { headers: auth(owner) });
  assert.equal(assessments.json.count, 0, '分析失败不伪造结论');
  const rawBefore = await store.read(data => structuredClone(data));
  assert.equal(rawBefore.catalog_events[made.json.event_id].status, 'pending', '失败显示待分析/待恢复');
  const runsBefore = (await request(port, '/api/v2/worker/runs', { headers: auth(owner) })).json.count;
  assert.equal(runsBefore, 1);

  const rerun = await request(port, `/api/v2/worker/jobs/${jobId}/rerun`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(rerun.status, 200, JSON.stringify(rerun.json));
  assert.equal(rerun.json.status, 'pending');
  assert.equal(rerun.json.evidence_retained, true);
  assert.equal(rerun.json.attempts, 1, '重跑不清零 attempts');

  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true, '重跑后 worker 自动继续消费');
  jobs = await request(port, '/api/v2/worker/jobs', { headers: auth(owner) });
  assert.equal(jobs.json.jobs[0].status, 'succeeded');
  assert.equal(jobs.json.jobs[0].attempts, 2);
  assert.ok(jobs.json.jobs[0].history.some(h => h.action === 'rerun'));
  assessments = await request(port, '/api/v2/impact/assessments', { headers: auth(owner) });
  assert.equal(assessments.json.count, 1, '重跑后只产生一份结论，不重复');
  assert.equal(assessments.json.assessments[0].classification, 'must_update');
  const runsAfter = await request(port, '/api/v2/worker/runs', { headers: auth(owner) });
  assert.equal(runsAfter.json.count, 2, '原始 run 保留，重跑追加新 run');
  const rawAfter = await store.read(data => structuredClone(data));
  assert.equal(rawAfter.catalog_events[made.json.event_id].status, 'done', '重跑成功后事件恢复');
  // 已成功作业不可再重跑
  const rerunAgain = await request(port, `/api/v2/worker/jobs/${jobId}/rerun`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(rerunAgain.status, 409);
  assert.equal(rerunAgain.json.code, 'WORKER_JOB_ALREADY_SUCCEEDED');
});

test('W07 HTTP：显式桥接 W03 事件、纳管 W04 outbox、手动 tick 与状态可复查', async t => {
  const { port, worker, store } = await running(t);
  const owner = await register(port, 'w07-bridge@example.test', 'W07 桥接');
  const tenantId = owner.tenant.id;

  await store.mutate(data => {
    data.catalog_events.evt_w03 = {
      id: 'evt_w03', tenant_id: tenantId, project_id: null,
      kind: 'impact_analysis_requested', status: 'pending',
      payload: { affected_skus: ['sku1'], check_items: [] },
      created_at: new Date(T0).toISOString(), settled_at: null, settle_note: null,
    };
    data.v2_outbox_events.evt_ob = {
      id: 'evt_ob', event_id: 'evid_ob', tenant_id: tenantId, task_id: null,
      event_type: 'task_submitted', sequence: 1, payload: {}, status: 'pending',
      created_at: new Date(T0).toISOString(), published_at: null, published_by: null,
    };
  });

  const bridge = await request(port, '/api/v2/worker/bridge/evt_w03', {
    method: 'POST', headers: auth(owner),
    body: {
      content_versions: [{ content_version_id: 'cv_bridge', depicted_facts: { '容量': '500ml' } }],
      new_facts: { '容量': '750ml' }, changed_fields: ['容量'],
    },
  });
  assert.equal(bridge.status, 201, JSON.stringify(bridge.json));
  assert.equal(bridge.json.event_id, 'evt_w03');
  const bridgeAgain = await request(port, '/api/v2/worker/bridge/evt_w03', {
    method: 'POST', headers: auth(owner), body: { content_versions: ['cv_bridge'] },
  });
  assert.equal(bridgeAgain.status, 201);
  assert.equal(bridgeAgain.json.idempotent, true, '桥接幂等，不重复建作业');

  const outbox = await request(port, '/api/v2/worker/outbox/evt_ob', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(outbox.status, 201, JSON.stringify(outbox.json));
  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true);

  const raw = await store.read(data => structuredClone(data));
  assert.equal(raw.catalog_events.evt_w03.status, 'done', 'W03 既有事件经真实异步消费结算');
  assert.equal(raw.v2_outbox_events.evt_ob.status, 'published', 'W04 outbox 事件被幂等发布');
  assert.equal(raw.v2_outbox_events.evt_ob.published_by, 'v2-async-worker');
  const jobs = await request(port, '/api/v2/worker/jobs', { headers: auth(owner) });
  assert.equal(jobs.json.count, 2);
  assert.ok(jobs.json.jobs.every(j => j.status === 'succeeded'));
  assert.deepEqual(jobs.json.jobs.map(j => j.source).sort(), ['bridge', 'outbox']);
  const runs = await request(port, '/api/v2/worker/runs', { headers: auth(owner) });
  assert.equal(runs.json.count, 2);
  assert.ok(runs.json.runs.some(r => r.outbox_published === true));
  const assessments = await request(port, '/api/v2/impact/assessments?event_id=evt_w03', { headers: auth(owner) });
  assert.equal(assessments.json.count, 1);
  assert.equal(assessments.json.assessments[0].classification, 'must_update');

  // 手动 tick 幂等：无待消费作业时不写盘、不重复结算
  const tick = await request(port, '/api/v2/worker/tick', { method: 'POST', headers: auth(owner), body: {} });
  assert.equal(tick.status, 200, JSON.stringify(tick.json));
  assert.equal(tick.json.tick.processed, 0);
  const tick2 = await request(port, '/api/v2/worker/tick', { method: 'POST', headers: auth(owner), body: {} });
  assert.equal(tick2.json.tick.processed, 0);
  const state = await request(port, '/api/v2/worker/state', { headers: auth(owner) });
  assert.equal(state.json.worker.mode, 'in-process-async');
  assert.equal(state.json.pending_jobs, 0);
  // 桥接不存在的事件拒绝；已由其它路径结算且**没有桥接作业**的事件拒绝
  // （已有作业的场景走幂等返回，见上方 bridgeAgain 断言）。
  assert.equal((await request(port, '/api/v2/worker/bridge/nope', {
    method: 'POST', headers: auth(owner), body: { content_versions: ['x'] },
  })).json.code, 'WORKER_EVENT_NOT_FOUND');
  await store.mutate(data => {
    data.catalog_events.evt_settled = {
      id: 'evt_settled', tenant_id: tenantId, project_id: null,
      kind: 'impact_analysis_requested', status: 'done',
      payload: { affected_skus: [], check_items: [] },
      created_at: new Date(T0).toISOString(), settled_at: new Date(T0).toISOString(),
      settle_note: 'manual settle (W03 既有路径)',
    };
  });
  assert.equal((await request(port, '/api/v2/worker/bridge/evt_settled', {
    method: 'POST', headers: auth(owner), body: { content_versions: ['x'] },
  })).json.code, 'WORKER_EVENT_NOT_PENDING');
});

test('W07 HTTP：人工豁免事实冲突被拒、纠正依据后可导出、历史结论 append-only 保留', async t => {
  const { port, worker } = await running(t);
  const owner = await register(port, 'w07-waive@example.test', 'W07 豁免');
  assert.equal((await grantHd(port, owner, 2, 'waive-hd')).status, 201);
  const made = await requestImpact(port, owner, {
    content_versions: [{ content_version_id: 'cv_conflict', depicted_facts: { '容量': '500ml' } }],
    new_facts: { '容量': '750ml' }, changed_fields: ['容量'],
  });
  assert.equal(made.status, 201);
  assert.equal(await worker.waitIdle({ timeoutMs: 5000 }), true);
  const list = await request(port, '/api/v2/impact/assessments', { headers: auth(owner) });
  const assessmentId = list.json.assessments[0].assessment_id;
  assert.equal(list.json.assessments[0].classification, 'must_update');

  const waived = await request(port, `/api/v2/impact/assessments/${assessmentId}/waive`, {
    method: 'POST', headers: auth(owner), body: { reason: '试图直接改标签绕过事实冲突' },
  });
  assert.equal(waived.status, 409, JSON.stringify(waived.json));
  assert.equal(waived.json.code, 'IMPACT_FACT_CONFLICT_WAIVER_FORBIDDEN');

  const corrected = await request(port, `/api/v2/impact/assessments/${assessmentId}/correct`, {
    method: 'POST', headers: auth(owner),
    body: { corrected_facts: { '容量': '750ml' }, new_facts: { '容量': '750ml' } },
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.json));
  assert.equal(corrected.json.still_conflicted, false);
  const all = await request(port, '/api/v2/impact/assessments', { headers: auth(owner) });
  assert.equal(all.json.count, 2, '纠正依据追加新结论，历史结论保留');
  const contents = await request(port, '/api/v2/impact/contents', { headers: auth(owner) });
  assert.equal(contents.json.count, 2, '旧图版本保留可读');
  const gate = await request(port, `/api/v2/impact/export-gate?content_version_id=${corrected.json.corrected_content_version_id}`, { headers: auth(owner) });
  assert.equal(gate.json.gate.ok, true);
  const delivered = await createDeliveryHttp(port, owner, {
    content_version_id: corrected.json.corrected_content_version_id, spec: SPEC,
  });
  assert.equal(delivered.status, 201, JSON.stringify(delivered.json));
  assert.equal(delivered.json.charged, true);
});
