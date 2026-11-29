/**
 * V2.0 W08 / P0-05 验收：基础文生图生产链
 * （PRD R07 / R08 基础 / R05 / R10；04 文档 P0-05、T07；01 文档 C05/C06/C08/C13、
 * A01/A04、第 65/72-76/86 行；03 文档 3/4.2/6 节）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 可注入 clock、模拟额度、无真实费用、不触碰生产数据）。
 * 与 test/r01.js-r12.js 等 V1.0 商业化编号同名不同义，不得按文件名判定需求已实现。
 *
 * 如实边界（不得宣称已解决）：模拟 Provider 确定性样本，无真实模型/视觉质量/OCR/
 * 真实账单/对象存储/CDN；未与 W04 账本预留/结算串联（统一映射属 P0-09）；未接真实
 * 异步生产调度；三轮 Agent/蒙版/多图/透明背景/特定分辨率属 P1 或未验证能力；界面贯通
 * 属 P0-10；V03/V08 未冻结、F04/V01/V02 外部阻塞；全量 npm test 未跑、无浏览器走查、
 * 独立多写进程/进程级崩溃恢复与生产迁移多进程事务边界未验证。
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
  ERROR_CATALOG, PRODUCTION_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import { quoteFromInput, validateQuoteForSubmit } from '../src/v2/quote-v2.mjs';
import {
  createSourceAsset, beginAssetUpload, completeAssetUpload, replaceAssetVersion,
  recordAiReference,
} from '../src/v2/source-assets.mjs';
import {
  W08_TABLES, PRODUCTION_RULE_VERSION, REVIEW_RULE_VERSION,
  DEFAULT_MAX_GENERATION_ATTEMPTS, PRODUCTION_JOB_STATES, REVIEW_DIMENSIONS,
  WAIVER_ROLES, MIN_CONFIRM_REASON, PRODUCTION_CAPABILITY_MATRIX,
  assertRequestedCapabilities, capabilityView, assertProviderReady,
  createProductionJob, runGeneration, runDeterministicReview, confirmProduction,
  getJob, getOutput, listJobs, listGenerations, listReviews, listOutputs,
  productionContract,
} from '../src/v2/production.mjs';

const T0 = new Date('2026-11-29T13:00:00.000Z');
const TENANT = 'tenant_w08';
const LIMITS = { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 };
const PROVIDER_INFO = { mode: 'mock', acceptance: 'simulated_only', note: 'QTB_PROVIDER=mock 确定性模拟' };
const F1 = { sha256: 'a'.repeat(64), mime: 'image/png', ext: 'png', size_bytes: 1234, width: 1200, height: 1200 };
const F2 = { sha256: 'b'.repeat(64), mime: 'image/jpeg', ext: 'jpg', size_bytes: 2345, width: 1000, height: 1000 };
const SCOPE_REASON = 'SPU 级通用主图，不区分 SKU';

const blank = () => ({
  v2_source_assets: {}, v2_asset_versions: {}, v2_asset_dependencies: {}, v2_ai_references: {},
  v2_production_jobs: {}, v2_generation_records: {}, v2_review_reports: {}, v2_production_outputs: {},
});

/** 构造一个 succeeded 的「商品事实」素材版本（W05 领域夹具，供 T07 引用冻结）。 */
function makeFact(data, tenantId = TENANT, file = F1) {
  const created = createSourceAsset(data, {
    tenantId, spuId: 'spu1', sourceType: 'product_fact', role: 'subject',
    authorization: '自有实拍授权', at: T0,
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const begun = beginAssetUpload(data, { tenantId, assetId: created.asset_id, at: T0 });
  assert.equal(begun.ok, true, JSON.stringify(begun));
  const done = completeAssetUpload(data, {
    tenantId, assetId: created.asset_id, versionId: begun.version_id, file, at: T0,
  });
  assert.equal(done.ok, true, JSON.stringify(done));
  return { asset_id: created.asset_id, version_id: begun.version_id, sha256: file.sha256 };
}

/** 完整 R07 输入；workspace_id 故意不传，工作空间由服务端裁决。 */
function quoteInput(overrides = {}) {
  return {
    purpose: 'main_image_generation',
    deliverables: [{ id: 'd1', type: 'main_image', count: 1, width: 800, height: 800, formats: ['png'], text_blocks: [] }],
    hd_downloads: [],
    bindings: {
      spu_id: 'spu1', spu_version: 3, sku_id: '', sku_version: null,
      context_hash: 'ctx_hash_v3',
      asset_versions: [], content_versions: [], ai_input_versions: [],
      brand_version: 'brand_v1', strategy_version: 'strategy_v1', template_version: 'tpl_v1',
      model_id: 'mock_text2image', config_hash: 'cfg_hash_v1',
    },
    revision: { max_business_rounds: 1, included_revisions: 0 },
    ...overrides,
  };
}

function makeQuote(tenantId, input, at = T0) {
  const q = quoteFromInput({ tenantId, input, at });
  assert.equal(q.ok, true, JSON.stringify(q));
  return q.quote;
}

function createJob(data, tenantId, quote, input, extra = {}) {
  const result = createProductionJob(data, {
    tenantId, quote, input, providerInfo: PROVIDER_INFO, skuScopeReason: SCOPE_REASON, at: T0, ...extra,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.job;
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w08-'));
  let now = T0.getTime();
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    allowScenarioInjection: true, guestLimits: LIMITS,
  });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir, app, store: app.store, advance: ms => { now += ms; } };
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

async function httpQuote(port, session, input) {
  const res = await request(port, '/api/v2/quotes', { method: 'POST', headers: auth(session), body: { input } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.quote;
}

async function httpCreateJob(port, session, quoteId, input, extra = {}) {
  const res = await request(port, '/api/v2/production/jobs', {
    method: 'POST', headers: auth(session),
    body: { quote_id: quoteId, input, sku_scope_reason: SCOPE_REASON, ...extra },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.job;
}

// ---------------------------------------------------------------- 领域层

test('W08 领域：契约常量、错误码分表接入、R10 十三码不变、store 缺表补齐不 bump schema', async t => {
  assert.deepEqual(W08_TABLES, [
    'v2_production_jobs', 'v2_generation_records', 'v2_review_reports', 'v2_production_outputs',
  ]);
  assert.equal(PRODUCTION_RULE_VERSION, 'v2-production-rule.1');
  assert.equal(REVIEW_RULE_VERSION, 'v2-production-review.1');
  assert.equal(DEFAULT_MAX_GENERATION_ATTEMPTS, 3);
  assert.equal(MIN_CONFIRM_REASON, 8);
  assert.deepEqual(PRODUCTION_JOB_STATES, ['planned', 'generated', 'reviewed', 'confirmed', 'rejected']);
  assert.deepEqual(REVIEW_DIMENSIONS, ['fact_consistency', 'reference_consistency', 'visual_quality']);
  assert.deepEqual(WAIVER_ROLES, ['shop_owner', 'admin']);

  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 十三码键集合不变');
  assert.equal(Object.keys(PRODUCTION_ERROR_CATALOG).length, 17);
  assert.equal(lookupErrorCode('PRODUCTION_CAPABILITY_UNAVAILABLE').status, 422);
  assert.equal(lookupErrorCode('PRODUCTION_PROVIDER_NOT_VERIFIED').status, 503);
  assert.equal(lookupErrorCode('PRODUCTION_CONFIRM_FORBIDDEN').status, 403);
  assert.equal(lookupErrorCode('PRODUCTION_REVIEW_NOT_READY').status, 409);
  assert.equal(lookupErrorCode('PRODUCTION_OUTPUT_NOT_FOUND').status, 404);
  assert.equal(lookupErrorCode('QUOTE_INPUT_MISMATCH').status, 409, '复用 W04 已登记码');
  assert.equal(lookupErrorCode('COST_VALUE_INVALID').status, 422);
  assert.equal(lookupErrorCode('AI_REFERENCE_NOT_FACT').status, 422);
  assert.equal(lookupErrorCode('__UNREGISTERED__').status, 500, '未知码安全回退');

  // store 新增 4 表：缺表按空表补齐，schema_version 仍为 1
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w08-store-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const store = createStore({ dir });
  const snapshot = await store.read(data => data);
  assert.equal(W08_TABLES.filter(table => Object.hasOwn(snapshot, table)).length, 4);
  assert.equal(snapshot.schema_version, 1, '新增表不 bump schema_version');

  const contract = productionContract(PROVIDER_INFO);
  assert.equal(contract.module, 'V2-W08');
  assert.equal(contract.testing, true);
  assert.equal(contract.capability_view.verified, false);
  assert.equal(contract.capability_view.simulated, true);
  assert.equal(contract.capability_view.testing, true);
  assert.equal(contract.tables.length, 4);
  assert.equal(contract.max_generation_attempts, 3);
  assert.match(contract.note, /F04/);
});

test('W08 领域/R07：适配器能力矩阵、别名归一、真实未验收 Provider 入口不可用', () => {
  const entries = Object.entries(PRODUCTION_CAPABILITY_MATRIX);
  assert.equal(entries.length, 12);
  const available = entries.filter(([, value]) => value.entry_available === true).map(([key]) => key).sort();
  assert.deepEqual(available, [
    'adapter_capability_check', 'cost_record', 'deterministic_rule_check',
    'human_confirmation', 'text_to_image', 'version_binding',
  ]);
  for (const [key, value] of entries) {
    assert.equal(value.verified, false, `${key} 真实能力未经 F04/V01/V02 验证`);
  }
  assert.equal(PRODUCTION_CAPABILITY_MATRIX.mask_inpaint.entry_available, false);
  assert.equal(PRODUCTION_CAPABILITY_MATRIX.agent_three_rounds.entry_available, false);

  for (const alias of ['mask', 'inpaint', 'multi_image', 'transparent', 'resolution',
    'img2img', 'agent', 'three_rounds', 'unknown_ability']) {
    const result = assertRequestedCapabilities([alias]);
    assert.equal(result.code, 'PRODUCTION_CAPABILITY_UNAVAILABLE', alias);
  }
  assert.equal(assertRequestedCapabilities('mask').code, 'PRODUCTION_CAPABILITY_UNAVAILABLE');
  const allowed = assertRequestedCapabilities(['text_to_image', 'version_binding', 'cost_record']);
  assert.equal(allowed.ok, true);
  assert.deepEqual(allowed.requested, ['text_to_image', 'version_binding', 'cost_record']);

  const unverified = assertProviderReady({ mode: 'seedream', acceptance: 'not_verified' });
  assert.equal(unverified.code, 'PRODUCTION_PROVIDER_NOT_VERIFIED');
  assert.equal(assertProviderReady(PROVIDER_INFO).ok, true);
  const view = capabilityView(PROVIDER_INFO);
  assert.equal(view.mode, 'mock');
  assert.equal(view.acceptance, 'simulated_only');
  assert.equal(view.verified, false);
  assert.equal(view.testing, true);
  assert.equal(view.capabilities.find(item => item.key === 'fixed_resolution').entry_available, false);
});

test('W08 领域/R07/T07：冻结全字段绑定快照；提交后替换素材、改商品仍用提交时版本与哈希', () => {
  const data = blank();
  const fact = makeFact(data);
  const input = quoteInput();
  input.bindings.asset_versions = [fact.version_id];
  const quote = makeQuote(TENANT, input);
  const job = createJob(data, TENANT, quote, input, {
    factEvidenceRefs: [fact.version_id],
    productSnapshot: { title: '示例商品', effective: { color: '红' } },
  });

  const b = job.binding_snapshot;
  assert.equal(b.workspace_id, TENANT);
  assert.equal(b.spu_id, 'spu1');
  assert.equal(b.spu_version, 3);
  assert.equal(b.sku_id, null);
  assert.equal(b.sku_scope_reason, SCOPE_REASON);
  assert.equal(b.context_hash, 'ctx_hash_v3');
  assert.equal(b.product_snapshot.title, '示例商品');
  assert.deepEqual(b.asset_versions.map(item => ({ version_id: item.version_id, sha256: item.sha256 })),
    [{ version_id: fact.version_id, sha256: fact.sha256 }]);
  assert.equal(b.brand_version, 'brand_v1');
  assert.equal(b.strategy_version, 'strategy_v1');
  assert.equal(b.template_version, 'tpl_v1');
  assert.equal(b.purpose, 'main_image_generation');
  assert.equal(b.model_id, 'mock_text2image');
  assert.equal(b.config_hash, 'cfg_hash_v1');
  assert.equal(b.quote_id, quote.quote_id);
  assert.equal(b.rate_version, quote.rate_version);
  assert.equal(b.input_hash, quote.input_hash);
  assert.equal(b.fact_confirmed, true);
  assert.equal(b.concept_draft, false);
  assert.equal(b.capability_view.verified, false);
  assert.equal(b.immutable, true);
  assert.equal(job.binding_hash.length, 64);
  assert.equal(job.concept_draft, false);
  assert.equal(job.testing, true);

  const frozenHash = job.binding_hash;
  // T07：替换素材（新增 succeeded 版本 + 推进 current_version），旧版本与哈希不动
  const replaced = replaceAssetVersion(data, { tenantId: TENANT, assetId: fact.asset_id, file: F2, at: T0 });
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.equal(replaced.version.original.sha256, F2.sha256);
  assert.equal(replaced.version.version_id !== fact.version_id, true);

  const after = getJob(data, TENANT, job.id);
  assert.equal(after.binding_hash, frozenHash);
  assert.equal(after.binding_snapshot.asset_versions[0].version_id, fact.version_id);
  assert.equal(after.binding_snapshot.asset_versions[0].sha256, fact.sha256);
  assert.equal(after.binding_snapshot.context_hash, 'ctx_hash_v3');
  assert.equal(after.binding_snapshot.spu_version, 3);

  // 生成只读冻结快照，不重查当前素材
  const generation = runGeneration(data, { tenantId: TENANT, jobId: job.id, at: T0 });
  assert.equal(generation.ok, true, JSON.stringify(generation));
  assert.equal(generation.generation.input_hash, quote.input_hash);
  assert.equal(generation.generation.binding_hash, frozenHash);
  assert.equal(generation.generation.sample.simulated, true);

  // 输入改变必须另建任务重新报价（旧 quote 不可提交）
  const changed = structuredClone(input);
  changed.bindings.context_hash = 'ctx_hash_v9';
  changed.bindings.spu_version = 4;
  changed.bindings.asset_versions = [replaced.version.version_id];
  assert.equal(validateQuoteForSubmit({ quote, input: changed, tenantId: TENANT, at: T0 }).code,
    'QUOTE_INPUT_MISMATCH');
  const retry = createProductionJob(data, {
    tenantId: TENANT, quote, input: changed, providerInfo: PROVIDER_INFO,
    skuScopeReason: SCOPE_REASON, at: T0,
  });
  assert.equal(retry.code, 'QUOTE_INPUT_MISMATCH');
});

test('W08 领域/R07：商品快照不可省略、SPU 级原因必填、workspace 服务端裁决、概念草稿与 AI 提权拒绝', () => {
  const data = blank();

  const noCtx = quoteInput();
  noCtx.bindings.context_hash = '';
  assert.equal(createProductionJob(data, {
    tenantId: TENANT, quote: makeQuote(TENANT, noCtx), input: noCtx,
    providerInfo: PROVIDER_INFO, skuScopeReason: SCOPE_REASON, at: T0,
  }).code, 'PRODUCTION_CONTEXT_SNAPSHOT_REQUIRED');

  const plain = quoteInput();
  const plainQuote = makeQuote(TENANT, plain);
  assert.equal(createProductionJob(data, {
    tenantId: TENANT, quote: plainQuote, input: plain, providerInfo: PROVIDER_INFO, at: T0,
  }).code, 'PRODUCTION_SKU_SCOPE_REASON_REQUIRED');

  const wrongWorkspace = quoteInput();
  wrongWorkspace.workspace_id = 'other_tenant';
  assert.equal(createProductionJob(data, {
    tenantId: TENANT, quote: makeQuote(TENANT, wrongWorkspace), input: wrongWorkspace,
    providerInfo: PROVIDER_INFO, skuScopeReason: SCOPE_REASON, at: T0,
  }).code, 'PRODUCTION_WORKSPACE_MISMATCH');

  // 事实未确认仅形成概念草稿，不授予商品真实性通过
  const concept = createJob(data, TENANT, plainQuote, plain);
  assert.equal(concept.concept_draft, true);
  assert.equal(concept.fact_confirmed, false);
  assert.deepEqual(concept.binding_snapshot.fact_evidence, []);
  assert.equal(concept.binding_snapshot.concept_draft, true);

  // AI 内容引用不能升级为商品事实依据（服务端权威，不接受客户端声明）
  const aiRef = recordAiReference(data, {
    tenantId: TENANT, contentVersionId: 'cv_fake', sourceSpuId: 'spu1', purpose: 'test', at: T0,
  });
  assert.equal(aiRef.ok, true);
  const asFact = createProductionJob(data, {
    tenantId: TENANT, quote: plainQuote, input: plain, providerInfo: PROVIDER_INFO,
    skuScopeReason: SCOPE_REASON, factEvidenceRefs: [aiRef.reference.ref_id], at: T0,
  });
  assert.equal(asFact.code, 'AI_REFERENCE_NOT_FACT');

  // 引用非商家事实素材同样被拒绝
  assert.equal(createProductionJob(data, {
    tenantId: TENANT, quote: plainQuote, input: plain, providerInfo: PROVIDER_INFO,
    skuScopeReason: SCOPE_REASON, factEvidenceRefs: ['asv_missing'], at: T0,
  }).code, 'ASSET_VERSION_NOT_FOUND');

  // 缺少报价
  assert.equal(createProductionJob(data, {
    tenantId: TENANT, quote: null, input: plain, providerInfo: PROVIDER_INFO,
    skuScopeReason: SCOPE_REASON, at: T0,
  }).code, 'PRODUCTION_QUOTE_REQUIRED');
});

test('W08 领域/R08：三维度 + 用途确定性检查；硬事实失败不被美学高分覆盖；视觉质量恒 unavailable', () => {
  const data = blank();
  const input = quoteInput();
  const quote = makeQuote(TENANT, input);
  const job = createJob(data, TENANT, quote, input);
  assert.equal(runGeneration(data, { tenantId: TENANT, jobId: job.id, at: T0 }).ok, true);

  const hard = runDeterministicReview(data, {
    tenantId: TENANT, jobId: job.id, hardFactFailed: true, aestheticScore: 99, at: T0,
  });
  assert.equal(hard.ok, true, JSON.stringify(hard));
  const report = hard.report;
  assert.equal(report.conclusion, 'not_passed');
  assert.equal(report.hard_fact_failed, true);
  assert.equal(report.aesthetic_score, 99);
  assert.equal(report.dimensions.fact_consistency.status, 'failed');
  assert.equal(report.dimensions.fact_consistency.hard_gate, true);
  assert.equal(report.dimensions.reference_consistency.status, 'passed');
  assert.equal(report.dimensions.visual_quality.status, 'unavailable');
  assert.equal(report.dimensions.visual_quality.model_version, null);
  assert.deepEqual(Object.keys(report.dimensions).sort(), [...REVIEW_DIMENSIONS].sort());
  assert.equal(report.deterministic_checks.some(item => item.check === 'size_spec'), true);
  assert.equal(report.deterministic_checks.some(item => item.check === 'text_blocks'), true);
  assert.equal(report.rule_version, REVIEW_RULE_VERSION);
  assert.equal(report.model_version, null);
  assert.equal(report.review_unavailable, true);
  assert.ok(report.visible_evidence.length > 0);
  assert.ok(report.problem_areas.length > 0);
  assert.ok(report.failure_reasons.length > 0);
  assert.ok(report.retained_items.length > 0);
  assert.ok(report.next_steps.length > 0);
  assert.match(report.conclusion_label, /硬事实/);

  // 无硬事实失败也不自动通过：视觉质量模型未配置 → needs_human
  const soft = runDeterministicReview(data, { tenantId: TENANT, jobId: job.id, at: T0 });
  assert.equal(soft.ok, true);
  assert.equal(soft.report.conclusion, 'needs_human');
  assert.equal(soft.report.hard_fact_failed, false);
  assert.equal(soft.report.dimensions.visual_quality.status, 'unavailable');
  assert.equal(soft.report.aesthetic_score, null);
  assert.equal(soft.report.dimensions.fact_consistency.status, 'unavailable');
  assert.equal(getJob(data, TENANT, job.id).state, 'reviewed');
  assert.equal(listReviews(data, TENANT, { jobId: job.id }).length, 2);
});

test('W08 领域/R08：人工确认仅店主/管理员、需理由与报告、硬事实阻断、AI 内容引用不提权', () => {
  const data = blank();
  const input = quoteInput();
  const quote = makeQuote(TENANT, input);
  const base = { tenantId: TENANT, actorId: 'owner1', at: T0 };

  // A：硬事实失败不得采用（人工确认也不能绕过）
  const jobA = createJob(data, TENANT, quote, input);
  runGeneration(data, { tenantId: TENANT, jobId: jobA.id, at: T0 });
  const hardReport = runDeterministicReview(data, { ...base, jobId: jobA.id, hardFactFailed: true }).report;
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobA.id, reportId: hardReport.id, decision: 'adopt',
    reason: '店主人确认采用此图', actorV2Role: 'shop_owner',
  }).code, 'PRODUCTION_REVIEW_NOT_READY');
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobA.id, reportId: hardReport.id, decision: 'adopt',
    reason: '店主人确认采用此图', actorV2Role: 'admin',
  }).code, 'PRODUCTION_REVIEW_NOT_READY');
  // 驳回硬事实结果是允许的
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobA.id, reportId: hardReport.id, decision: 'reject',
    reason: '硬事实冲突，驳回重做', actorV2Role: 'shop_owner',
  }).ok, true);
  assert.equal(getJob(data, TENANT, jobA.id).state, 'rejected');

  // B：无报告不得通过、编辑越权、理由过短、结论非法
  const jobB = createJob(data, TENANT, quote, input);
  runGeneration(data, { tenantId: TENANT, jobId: jobB.id, at: T0 });
  const reportB = runDeterministicReview(data, { ...base, jobId: jobB.id }).report;
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobB.id, reportId: 'nope', decision: 'adopt',
    reason: '店主确认采用概念草稿', actorV2Role: 'shop_owner',
  }).code, 'PRODUCTION_REVIEW_REQUIRED');
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobB.id, reportId: reportB.id, decision: 'adopt',
    reason: '店主确认采用概念草稿', actorV2Role: 'editor',
  }).code, 'PRODUCTION_CONFIRM_FORBIDDEN');
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobB.id, reportId: reportB.id, decision: 'adopt',
    reason: '太短', actorV2Role: 'shop_owner',
  }).code, 'PRODUCTION_CONFIRM_REASON_REQUIRED');
  assert.equal(confirmProduction(data, {
    ...base, jobId: jobB.id, reportId: reportB.id, decision: 'maybe',
    reason: '店主确认采用概念草稿', actorV2Role: 'shop_owner',
  }).code, 'PRODUCTION_DECISION_INVALID');

  // 正常采用：仅登记 AI 内容引用，不写入正式商品素材、不授予真实性
  const adopted = confirmProduction(data, {
    ...base, jobId: jobB.id, reportId: reportB.id, decision: 'adopt',
    reason: '店主确认采用概念草稿用于内部审阅', actorV2Role: 'shop_owner',
  });
  assert.equal(adopted.ok, true, JSON.stringify(adopted));
  const output = adopted.output;
  assert.equal(output.authenticity_passed, false);
  assert.equal(output.promoted_to_asset, false);
  assert.equal(output.fact_trust, 'not_fact');
  assert.equal(output.kind, 'concept_draft');
  assert.equal(output.concept_marker, true);
  assert.equal(output.fact_confirmed, false);
  assert.equal(output.testing, true);
  assert.equal(output.immutable, true);
  assert.equal(output.confirmation.v2_role, 'shop_owner');
  assert.equal(output.confirmation.report_id, reportB.id);
  assert.equal(getJob(data, TENANT, jobB.id).state, 'confirmed');
  const aiRef = data.v2_ai_references[output.ai_reference_id];
  assert.ok(aiRef, 'AI 引用已登记');
  assert.equal(aiRef.fact_trust, 'not_fact');
  assert.equal(aiRef.promoted_to_asset, false);
  assert.equal(aiRef.content_version_id, output.id);
  assert.equal(Object.keys(data.v2_source_assets).length, 0, '不写入正式商品素材表');
  assert.equal(Object.keys(data.v2_asset_versions).length, 0, '不写入正式素材版本表');
  assert.equal(getOutput(data, TENANT, output.id).immutable, true);
  assert.equal(getOutput(data, 'other_tenant', output.id), null, '跨租户不泄漏');
  assert.equal(listOutputs(data, TENANT).length, 1);
});

test('W08 领域：成本估算≠实际且未知不填 0、故障注入落盘、有限调用记录上限、跨租户隔离', () => {
  const data = blank();
  const input = quoteInput();
  const quote = makeQuote(TENANT, input);
  const job = createJob(data, TENANT, quote, input);

  // 未知成本不得填 0（含 0 本身）
  assert.equal(runGeneration(data, {
    tenantId: TENANT, jobId: job.id, cost: { status: 'unknown', estimated_cost_cents: 0 }, at: T0,
  }).code, 'COST_VALUE_INVALID');
  assert.equal(runGeneration(data, {
    tenantId: TENANT, jobId: job.id, cost: { status: 'recorded', estimated_cost_cents: -1 }, at: T0,
  }).code, 'COST_VALUE_INVALID');

  // 故障注入是正常业务结果：落盘 failed 记录，作业不伪造成功
  const failed = runGeneration(data, { tenantId: TENANT, jobId: job.id, failGeneration: true, at: T0 });
  assert.equal(failed.ok, true);
  assert.equal(failed.failed, true);
  assert.equal(failed.generation.status, 'failed');
  assert.equal(failed.generation.cost.status, 'unknown');
  assert.equal(failed.generation.cost.estimated_cost_cents, null);
  assert.equal(failed.generation.cost.actual_cost_cents, null);
  assert.equal(failed.generation.usage.simulated, true);
  assert.equal(failed.generation.model_version, null);
  assert.equal(failed.generation.sample.object_key, null);
  assert.equal(getJob(data, TENANT, job.id).state, 'planned');
  assert.equal(getJob(data, TENANT, job.id).latest_generation_id, null);

  // 记录成本可显式给 recorded（模拟 Provider 也不伪造真实账单）
  const recorded = runGeneration(data, {
    tenantId: TENANT, jobId: job.id,
    cost: { status: 'recorded', estimated_cost_cents: 20, actual_cost_cents: 20 }, at: T0,
  });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.generation.cost.status, 'recorded');
  assert.equal(recorded.generation.cost.estimated_cost_cents, 20);
  assert.equal(recorded.generation.cost.actual_cost_cents, 20);

  // 有限调用上限（默认 3）
  assert.equal(runGeneration(data, { tenantId: TENANT, jobId: job.id, at: T0 }).ok, true);
  const over = runGeneration(data, { tenantId: TENANT, jobId: job.id, at: T0 });
  assert.equal(over.code, 'PRODUCTION_ATTEMPT_LIMIT');
  assert.equal(over.attempts, 3);
  // 两次 cost 校验失败与 attempt 超限都不落盘；仅 failed / recorded / 成功共 3 条
  assert.equal(listGenerations(data, TENANT, { jobId: job.id }).length, 3);

  // 跨租户隔离
  assert.equal(getJob(data, 'other_tenant', job.id), null);
  assert.equal(runGeneration(data, { tenantId: 'other_tenant', jobId: job.id, at: T0 }).code,
    'PRODUCTION_JOB_NOT_FOUND');
  assert.equal(runDeterministicReview(data, { tenantId: 'other_tenant', jobId: job.id, at: T0 }).code,
    'PRODUCTION_JOB_NOT_FOUND');
  assert.equal(confirmProduction(data, {
    tenantId: 'other_tenant', jobId: job.id, decision: 'adopt', reason: '跨租户尝试采用',
    actorV2Role: 'shop_owner', at: T0,
  }).code, 'PRODUCTION_JOB_NOT_FOUND');
  assert.equal(listJobs(data, 'other_tenant').length, 0);
  assert.equal(listGenerations(data, 'other_tenant').length, 0);
  assert.equal(listReviews(data, 'other_tenant').length, 0);
  assert.equal(listOutputs(data, 'other_tenant').length, 0);
});

// ---------------------------------------------------------------- HTTP 层

test('W08 HTTP：契约、未认证 401、CSRF 拒绝、跨租户 404、错误码分表', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w08-contract@example.test', 'W08 契约空间');

  const contract = await request(port, '/api/v2/production/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200, JSON.stringify(contract.json));
  assert.equal(contract.json.module, 'V2-W08');
  assert.equal(contract.json.testing, true);
  assert.equal(contract.json.tables.length, 4);
  assert.equal(contract.json.capability_matrix.length, 12);
  assert.equal(contract.json.capability_view.verified, false);
  assert.equal(contract.json.production_rule_version, PRODUCTION_RULE_VERSION);
  assert.equal(contract.json.review_rule_version, REVIEW_RULE_VERSION);

  const unauth = await request(port, '/api/v2/production/contract');
  assert.equal(unauth.status, 401, JSON.stringify(unauth.json));
  const noCsrf = await request(port, '/api/v2/production/jobs', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}` }, body: {},
  });
  assert.ok([401, 403].includes(noCsrf.status), `CSRF 应拒绝：${JSON.stringify(noCsrf.json)}`);

  const other = await register(port, 'w08-other@example.test', 'W08 他人空间');
  const input = quoteInput();
  const quote = await httpQuote(port, owner, input);
  const job = await httpCreateJob(port, owner, quote.quote_id, input);
  const cross = await request(port, `/api/v2/production/jobs/${job.id}`, { headers: auth(other) });
  assert.equal(cross.status, 404, JSON.stringify(cross.json));
  assert.equal(cross.json.code, 'PRODUCTION_JOB_NOT_FOUND');

  // 未验证能力入口不可提交（错误码分表接入生效）
  const cap = await request(port, '/api/v2/production/jobs', {
    method: 'POST', headers: auth(owner),
    body: { quote_id: quote.quote_id, input, sku_scope_reason: SCOPE_REASON, requested_capabilities: ['mask'] },
  });
  assert.equal(cap.status, 422, JSON.stringify(cap.json));
  assert.equal(cap.json.code, 'PRODUCTION_CAPABILITY_UNAVAILABLE');

  // 不存在的报价复用 W04 已登记码
  const missingQuote = await request(port, '/api/v2/production/jobs', {
    method: 'POST', headers: auth(owner),
    body: { quote_id: 'v2qte_missing', input, sku_scope_reason: SCOPE_REASON },
  });
  assert.equal(missingQuote.status, 404);
  assert.equal(missingQuote.json.code, 'QUOTE_NOT_FOUND');
});

test('W08 HTTP/R07/T07：完整链路、冻结快照、提交后替换素材与改商品仍用提交时版本', async t => {
  const { port, store } = await running(t);
  const owner = await register(port, 'w08-t07@example.test', 'W08 T07 空间');

  // 用 W05 领域夹具在 store 内构造一个 succeeded 商品事实素材版本
  let seeded;
  await store.mutate(data => {
    const created = createSourceAsset(data, {
      tenantId: owner.tenant.id, spuId: 'spu1', sourceType: 'product_fact', role: 'subject',
      authorization: '自有实拍授权', at: T0,
    });
    const begun = beginAssetUpload(data, { tenantId: owner.tenant.id, assetId: created.asset_id, at: T0 });
    const done = completeAssetUpload(data, {
      tenantId: owner.tenant.id, assetId: created.asset_id, versionId: begun.version_id, file: F1, at: T0,
    });
    if (!created.ok || !begun.ok || !done.ok) throw new Error('素材夹具创建失败');
    seeded = { asset_id: created.asset_id, version_id: begun.version_id, sha256: F1.sha256 };
  });
  assert.ok(seeded.version_id);

  const input = quoteInput();
  input.bindings.asset_versions = [seeded.version_id];
  const quote = await httpQuote(port, owner, input);
  const job = await httpCreateJob(port, owner, quote.quote_id, input, {
    fact_evidence_refs: [seeded.version_id],
    product_snapshot: { title: '示例商品', effective: { color: '红' } },
  });
  assert.equal(job.state, 'planned');
  assert.equal(job.concept_draft, false, '有商家事实依据时不是概念草稿');
  assert.equal(job.binding_snapshot.asset_versions[0].sha256, seeded.sha256);
  assert.equal(job.binding_snapshot.input_hash, quote.input_hash);
  assert.equal(job.binding_snapshot.context_hash, 'ctx_hash_v3');
  const frozenHash = job.binding_hash;

  // T07：替换素材 + 改商品后，冻结快照不变
  await store.mutate(data => {
    const res = replaceAssetVersion(data, {
      tenantId: owner.tenant.id, assetId: seeded.asset_id, file: F2, at: T0,
    });
    if (!res.ok) throw new Error('替换素材版本失败');
  });
  const frozen = await request(port, `/api/v2/production/jobs/${job.id}`, { headers: auth(owner) });
  assert.equal(frozen.status, 200);
  assert.equal(frozen.json.job.binding_hash, frozenHash);
  assert.equal(frozen.json.job.binding_snapshot.asset_versions[0].version_id, seeded.version_id);
  assert.equal(frozen.json.job.binding_snapshot.asset_versions[0].sha256, seeded.sha256);
  assert.equal(frozen.json.job.binding_snapshot.context_hash, 'ctx_hash_v3');

  // 改 input 后旧报价不可提交
  const changed = structuredClone(input);
  changed.bindings.context_hash = 'ctx_hash_v9';
  const mismatch = await request(port, '/api/v2/production/jobs', {
    method: 'POST', headers: auth(owner),
    body: { quote_id: quote.quote_id, input: changed, sku_scope_reason: SCOPE_REASON },
  });
  assert.equal(mismatch.status, 409, JSON.stringify(mismatch.json));
  assert.equal(mismatch.json.code, 'QUOTE_INPUT_MISMATCH');

  // 生成 / 检查 / 采用全链路
  const gen = await request(port, `/api/v2/production/jobs/${job.id}/generate`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(gen.status, 201, JSON.stringify(gen.json));
  assert.equal(gen.json.generation.input_hash, quote.input_hash);
  assert.equal(gen.json.generation.binding_hash, frozenHash);
  assert.equal(gen.json.generation.cost.estimated_cost_cents, null);
  assert.equal(gen.json.generation.cost.actual_cost_cents, null);

  const review = await request(port, `/api/v2/production/jobs/${job.id}/review`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(review.status, 201, JSON.stringify(review.json));
  assert.equal(review.json.report.conclusion, 'needs_human');
  assert.equal(review.json.report.dimensions.visual_quality.status, 'unavailable');

  const adopted = await request(port, `/api/v2/production/jobs/${job.id}/confirm`, {
    method: 'POST', headers: auth(owner),
    body: { report_id: review.json.report.id, decision: 'adopt', reason: '店主确认采用该内容用于内审' },
  });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.json));
  assert.equal(adopted.json.output.authenticity_passed, false);
  assert.equal(adopted.json.output.promoted_to_asset, false);
  assert.equal(adopted.json.output.fact_trust, 'not_fact');
  assert.equal(adopted.json.output.kind, 'content_version');
  assert.equal(adopted.json.output.concept_marker, false);

  const outputs = await request(port, '/api/v2/production/outputs', { headers: auth(owner) });
  assert.equal(outputs.status, 200);
  assert.equal(outputs.json.outputs.length, 1);
  const one = await request(port, `/api/v2/production/outputs/${adopted.json.output.id}`, { headers: auth(owner) });
  assert.equal(one.status, 200);
  assert.equal(one.json.output.id, adopted.json.output.id);
});

test('W08 HTTP/R08：编辑人员可起草生成但人工确认 403，硬事实闸门不被绕过', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w08-r08@example.test', 'W08 R08 店主');
  await request(port, '/api/v2/workspace', { method: 'POST', headers: auth(owner), body: { confirm: true } });
  const editor = await register(port, 'w08-r08-editor@example.test', 'W08 R08 编辑');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w08-r08-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));

  const input = quoteInput();
  const quote = await httpQuote(port, owner, input);
  const job = await httpCreateJob(port, owner, quote.quote_id, input);
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });

  // 编辑人员可起草与生成（draft_and_produce 允许）
  const editorGen = await request(port, `/api/v2/production/jobs/${job.id}/generate`, {
    method: 'POST', headers: editorHeaders, body: {},
  });
  assert.equal(editorGen.status, 201, JSON.stringify(editorGen.json));
  const editorReview = await request(port, `/api/v2/production/jobs/${job.id}/review`, {
    method: 'POST', headers: editorHeaders, body: { hard_fact_failed: true, aesthetic_score: 99 },
  });
  assert.equal(editorReview.status, 201, JSON.stringify(editorReview.json));
  assert.equal(editorReview.json.report.conclusion, 'not_passed');

  // 编辑人员不可人工确认（publish_and_adopt 为 submit_review）
  const editorConfirm = await request(port, `/api/v2/production/jobs/${job.id}/confirm`, {
    method: 'POST', headers: editorHeaders,
    body: { report_id: editorReview.json.report.id, decision: 'adopt', reason: '编辑人员试图采用' },
  });
  assert.equal(editorConfirm.status, 403, JSON.stringify(editorConfirm.json));
  assert.equal(editorConfirm.json.details?.operation, 'publish_and_adopt');

  // 店主也不能靠人工确认绕过硬事实失败
  const ownerConfirm = await request(port, `/api/v2/production/jobs/${job.id}/confirm`, {
    method: 'POST', headers: auth(owner),
    body: { report_id: editorReview.json.report.id, decision: 'adopt', reason: '店主试图采用硬事实失败结果' },
  });
  assert.equal(ownerConfirm.status, 409, JSON.stringify(ownerConfirm.json));
  assert.equal(ownerConfirm.json.code, 'PRODUCTION_REVIEW_NOT_READY');

  // 驳回是允许的（不自动采用）
  const reject = await request(port, `/api/v2/production/jobs/${job.id}/confirm`, {
    method: 'POST', headers: auth(owner),
    body: { report_id: editorReview.json.report.id, decision: 'reject', reason: '硬事实冲突，驳回重做' },
  });
  assert.equal(reject.status, 200, JSON.stringify(reject.json));
  assert.equal(reject.json.rejected, true);
  assert.equal(reject.json.output, null);
});

test('W08 HTTP：故障注入、有限调用上限、只读列表、持久化 4 表且 schema_version 仍 1', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w08-persist@example.test', 'W08 持久化空间');
  const input = quoteInput();
  const quote = await httpQuote(port, owner, input);

  // 故障注入落盘 failed 且作业不推进
  const jobA = await httpCreateJob(port, owner, quote.quote_id, input);
  const failed = await request(port, `/api/v2/production/jobs/${jobA.id}/generate`, {
    method: 'POST', headers: auth(owner), body: { fail_generation: true },
  });
  assert.equal(failed.status, 201, JSON.stringify(failed.json));
  assert.equal(failed.json.failed, true);
  assert.equal(failed.json.generation.status, 'failed');
  assert.equal(failed.json.job.state, 'planned');
  assert.equal(failed.json.job.latest_generation_id, null);

  // 成本填 0 被拒
  const badCost = await request(port, `/api/v2/production/jobs/${jobA.id}/generate`, {
    method: 'POST', headers: auth(owner), body: { cost: { status: 'unknown', estimated_cost_cents: 0 } },
  });
  assert.equal(badCost.status, 422, JSON.stringify(badCost.json));
  assert.equal(badCost.json.code, 'COST_VALUE_INVALID');

  // max_attempts=1 触达上限
  const jobB = await httpCreateJob(port, owner, quote.quote_id, input);
  assert.equal((await request(port, `/api/v2/production/jobs/${jobB.id}/generate`, {
    method: 'POST', headers: auth(owner), body: { max_attempts: 1 },
  })).status, 201);
  const over = await request(port, `/api/v2/production/jobs/${jobB.id}/generate`, {
    method: 'POST', headers: auth(owner), body: { max_attempts: 1 },
  });
  assert.equal(over.status, 409, JSON.stringify(over.json));
  assert.equal(over.json.code, 'PRODUCTION_ATTEMPT_LIMIT');

  // 正常链路补齐一条报告
  const jobC = await httpCreateJob(port, owner, quote.quote_id, input);
  assert.equal((await request(port, `/api/v2/production/jobs/${jobC.id}/generate`, {
    method: 'POST', headers: auth(owner), body: {},
  })).status, 201);
  assert.equal((await request(port, `/api/v2/production/jobs/${jobC.id}/review`, {
    method: 'POST', headers: auth(owner), body: {},
  })).status, 201);

  // 只读列表
  const jobs = await request(port, '/api/v2/production/jobs', { headers: auth(owner) });
  assert.equal(jobs.status, 200);
  assert.equal(jobs.json.jobs.length, 3);
  const generations = await request(port, `/api/v2/production/generations?job_id=${jobA.id}`, { headers: auth(owner) });
  assert.equal(generations.json.generations.length, 1, '失败记录也保留，不因失败删除');
  const reviews = await request(port, `/api/v2/production/reviews?job_id=${jobC.id}`, { headers: auth(owner) });
  assert.equal(reviews.json.reviews.length, 1);
  const outputs = await request(port, '/api/v2/production/outputs', { headers: auth(owner) });
  assert.equal(outputs.json.outputs.length, 0, '尚未人工采用，不应有内容产出');

  // 持久化：data.json 含 4 张新表，schema_version 仍 1
  const raw = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(raw.schema_version, 1);
  for (const table of W08_TABLES) {
    assert.ok(raw[table] && typeof raw[table] === 'object' && !Array.isArray(raw[table]),
      `持久化缺少表 ${table}`);
  }
  assert.equal(Object.keys(raw.v2_production_jobs).length, 3);
  // jobA 失败 1 条（cost 校验失败不落盘）+ jobB 1 条 + jobC 1 条
  assert.equal(Object.keys(raw.v2_generation_records).length, 3);
  assert.equal(Object.keys(raw.v2_review_reports).length, 1);
});
