/**
 * V2.0 W03 验收：SPU/SKU 继承覆盖、有效值快照、四态变更单、发布与恢复
 * （PRD R03/R04；验收矩阵 T05/T06，并补 T03/T04 的 HTTP 级负例）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 无真实模型/支付调用、不产生费用、不触碰生产数据）。
 * 真实模型、真实支付、生产迁移与浏览器走查均未验证。
 *
 * 与 test/r03.js/r04.js 的区别：那些是 V1.0 商业化编号，与本文件 R 编号同名不同义。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { ERROR_CATALOG, CATALOG_ERROR_CATALOG, lookupErrorCode } from '../src/v2/error-contract.mjs';
import {
  INHERITABLE_FIELDS, FIELD_MODES, SOURCE_LEVELS, HASH_ALGORITHM,
  defaultSpuFields, defaultSkuFields, normalizeSpuFields, normalizeSkuFields,
  normalizeSkuOnly, validateSkuCode, duplicateSkuCodes, diffSpuFields,
  previewSpuChange, resolveEffective, makeSnapshotRecord, catalogHash,
} from '../src/v2/spu-sku.mjs';
import {
  CHANGE_ORDER_STATES, canTransition, evaluateCheck, planPublish,
  planRestore, planArchive, presentChangeOrder,
} from '../src/v2/change-order-v2.mjs';

// ---------- 领域规则 ----------

test('W03 三态字段：inherit/override/empty 可区分，恢复继承显式留痕，省略字段不静默覆盖', () => {
  assert.deepEqual(FIELD_MODES, ['inherit', 'override', 'empty']);
  assert.deepEqual(SOURCE_LEVELS, ['spu', 'sku_override', 'sku_explicit_empty']);
  assert.equal(INHERITABLE_FIELDS.includes('material'), true);
  const spu = normalizeSpuFields({
    material: { mode: 'override', value: ' 玻璃 ', confirmation_status: 'confirmed', evidence: { source_asset_id: 'ast_1' } },
    selling_points: { mode: 'override', value: [' 保湿 ', ' 不刺激 '] },
  });
  assert.equal(spu.ok, true);
  assert.equal(spu.fields.material.value, '玻璃');
  assert.equal(spu.fields.material.evidence.source_asset_id, 'ast_1');
  assert.deepEqual(spu.fields.selling_points.value, ['保湿', '不刺激']);
  assert.equal(spu.fields.category.mode, 'empty', '未提供的可继承字段是显式空值，不是继承');
  assert.equal(normalizeSpuFields({ material: { mode: 'inherit' } }).code, 'SPU_FIELD_MODE_INVALID',
    'SPU 是字段源头，不存在继承态');
  assert.equal(normalizeSpuFields({ material: { mode: 'override', value: '' } }).code, 'SPU_FIELD_VALUE_INVALID');
  assert.equal(normalizeSpuFields({ color: { mode: 'override', value: '红' } }).code, 'SPU_FIELD_INVALID');

  const overridden = normalizeSkuFields({ material: { mode: 'override', value: '铝合金' } });
  assert.equal(overridden.ok, true);
  assert.equal(overridden.fields.material.source_level, undefined);
  const restored = normalizeSkuFields({ material: { mode: 'inherit' } }, overridden.fields);
  assert.equal(restored.ok, true);
  assert.equal(restored.fields.material.mode, 'inherit');
  assert.deepEqual(restored.restored_fields, ['material'], '恢复继承是显式动作并留痕');
  const unchanged = normalizeSkuFields(undefined, overridden.fields);
  assert.equal(unchanged.fields.material.value, '铝合金', '省略字段保持原状，禁止静默覆盖');
  const explicitEmpty = normalizeSkuFields({ material: { mode: 'empty' } }, overridden.fields);
  assert.notEqual(explicitEmpty.fields.material.mode, restored.fields.material.mode,
    '显式空值与继承不同');
  assert.equal(normalizeSkuFields({ material: { mode: 'override' } }).code, 'SKU_FIELD_VALUE_INVALID');
  assert.equal(normalizeSkuFields({ material: { mode: 'unknown' } }).code, 'SKU_FIELD_MODE_INVALID');

  assert.equal(validateSkuCode('SKU-A'), true);
  assert.equal(validateSkuCode('a sku'), false);
  assert.equal(normalizeSkuOnly({ sku_code: 'SKU-A', label: 'A' }).ok, true);
  assert.equal(normalizeSkuOnly({ sku_code: '#' }).code, 'SKU_CODE_INVALID');
  assert.deepEqual(duplicateSkuCodes([{ sku_code: 'SKU-A' }, { sku_code: 'sku-a' }]), ['sku-a']);
});

test('W03 有效值解析：继承/覆盖/显式空值来源层级可追溯，固化快照不随新 SPU 变化', () => {
  const fields1 = { ...defaultSpuFields(), material: { mode: 'override', value: '玻璃', evidence: null, confirmation_status: 'confirmed' } };
  const spuV1 = { id: 'spu_1', version: 1, fields: fields1 };
  const skuA = { id: 'sko_1', sku_code: 'SKU-A', sku_only: { label: 'A' }, version: 1, fields: defaultSkuFields() };
  const skuB = { id: 'sko_2', sku_code: 'SKU-B', sku_only: { label: 'B' }, version: 1,
    fields: { ...defaultSkuFields(), material: { mode: 'override', value: '铝合金', evidence: null, confirmation_status: 'confirmed' } } };
  const skuC = { id: 'sko_3', sku_code: 'SKU-C', sku_only: {}, version: 1,
    fields: { ...defaultSkuFields(), material: { mode: 'empty', value: null, evidence: null, confirmation_status: 'confirmed' } } };

  const a1 = resolveEffective({ spuVersion: spuV1, skuVersion: skuA });
  const b1 = resolveEffective({ spuVersion: spuV1, skuVersion: skuB });
  const c1 = resolveEffective({ spuVersion: spuV1, skuVersion: skuC });
  assert.equal(a1.fields.material.value, '玻璃');
  assert.equal(a1.fields.material.source_level, 'spu');
  assert.equal(a1.fields.material.spu_version, 1);
  assert.equal(b1.fields.material.value, '铝合金');
  assert.equal(b1.fields.material.source_level, 'sku_override');
  assert.equal(c1.fields.material.value, null);
  assert.equal(c1.fields.material.source_level, 'sku_explicit_empty');
  assert.equal(a1.hash_algorithm, HASH_ALGORITHM);
  assert.equal(a1.context_hash, catalogHash({
    sku_code: 'SKU-A', sku_only: { label: 'A' }, fields: a1.fields,
    spu_version: 1, sku_version: 1, hash_algorithm: HASH_ALGORITHM,
  }));

  const spuV2 = { id: 'spu_2', version: 2,
    fields: { ...fields1, material: { mode: 'override', value: '陶瓷', evidence: null, confirmation_status: 'confirmed' } } };
  const a2 = resolveEffective({ spuVersion: spuV2, skuVersion: { ...skuA, version: 2 } });
  assert.equal(a2.fields.material.value, '陶瓷', 'SPU 发布只影响继承字段');
  assert.equal(resolveEffective({ spuVersion: spuV2, skuVersion: { ...skuB, version: 2 } }).fields.material.value,
    '铝合金', '覆盖 SKU 保留自有值');
  assert.equal(resolveEffective({ spuVersion: spuV1, skuVersion: skuA }).context_hash, a1.context_hash,
    '同一旧版本输入可复现，历史解析结果不随新 SPU 变化');

  const snap = makeSnapshotRecord({
    id: 'snap_1', tenantId: 'tnt_1', projectId: 'prj_1', spuVersion: spuV1, skuVersion: skuA,
    publishedVersion: 1, actorId: 'acc_1', at: '2026-11-29T00:00:00.000Z',
  });
  assert.equal(snap.immutable, true);
  assert.equal(snap.fields.material.value, '玻璃');
  assert.equal(snap.context_hash, a1.context_hash);
  assert.equal(snap.sku_version, 1);
  resolveEffective({ spuVersion: spuV2, skuVersion: { ...skuA, version: 2 } });
  assert.equal(snap.fields.material.value, '玻璃', '已固化快照不被后续 SPU 改写');
});

test('W03 影响预览：继承 SKU 标记随 SPU 更新，覆盖 SKU 保留并列入需检查项', () => {
  const current = { fields: { ...defaultSpuFields(),
    material: { mode: 'override', value: '玻璃', evidence: null, confirmation_status: 'confirmed' } } };
  const proposed = { fields: { ...current.fields,
    material: { mode: 'override', value: '陶瓷', evidence: null, confirmation_status: 'confirmed' } } };
  const skus = [
    { sku_code: 'SKU-A', fields: defaultSkuFields() },
    { sku_code: 'SKU-B', fields: { ...defaultSkuFields(),
      material: { mode: 'override', value: '铝合金', evidence: null, confirmation_status: 'confirmed' } } },
  ];
  const preview = previewSpuChange({ currentSpu: current, proposedSpu: proposed, skus });
  assert.equal(preview.field_diff.length, 1);
  assert.equal(preview.field_diff[0].field, 'material');
  assert.equal(preview.field_diff[0].from.value, '玻璃');
  assert.equal(preview.field_diff[0].to.value, '陶瓷');
  assert.equal(preview.affected_skus[0].verdict, 'will_update');
  assert.equal(preview.affected_skus[0].changes[0].effect, 'will_update');
  assert.equal(preview.affected_skus[1].verdict, 'needs_review');
  assert.equal(preview.affected_skus[1].changes[0].retained_value, '铝合金');
  assert.deepEqual(preview.check_items.map(item => item.sku_code), ['SKU-B']);
  assert.equal(diffSpuFields(current.fields, current.fields).length, 0);
});

test('W03 变更单四态与检查裁决：AI 不可用不显示通过，人工复核不自动发布', () => {
  assert.deepEqual(CHANGE_ORDER_STATES, ['draft', 'checking', 'pending_confirmation', 'published', 'cancelled']);
  assert.equal(canTransition('draft', 'submit_check').next, 'checking');
  assert.equal(canTransition('checking', 'check_complete').next, 'pending_confirmation');
  assert.equal(canTransition('pending_confirmation', 'publish').next, 'published');
  assert.equal(canTransition('checking', 'reject').next, 'draft');
  assert.equal(canTransition('published', 'publish').ok, false);
  assert.equal(canTransition('draft', 'publish').ok, false);

  assert.equal(evaluateCheck({ aiCheck: { status: 'passed' }, actorV2Role: 'admin' }).code,
    'AI_CHECK_EVIDENCE_REQUIRED', '客户端不能自报 AI 通过');
  assert.equal(evaluateCheck({ aiCheck: { status: 'unavailable' }, actorV2Role: 'admin' }).code,
    'MANUAL_REVIEW_REQUIRED');
  assert.equal(evaluateCheck({
    aiCheck: { status: 'unavailable' },
    manualReview: { decision: 'approve', reason: '太短' }, actorV2Role: 'admin',
  }).code, 'MANUAL_REVIEW_REASON_REQUIRED');
  assert.equal(evaluateCheck({
    aiCheck: { status: 'failed' },
    manualReview: { decision: 'approve', reason: '人工核对材质证据齐全，同意提交确认' },
    actorV2Role: 'editor',
  }).code, 'MANUAL_REVIEW_FORBIDDEN', '编辑人员不能完成人工复核');
  const manual = evaluateCheck({
    aiCheck: { status: 'unavailable' },
    manualReview: { decision: 'approve', reason: '人工核对材质证据齐全，同意提交确认' },
    actorV2Role: 'admin',
  });
  assert.equal(manual.ok, true);
  assert.equal(manual.patch.ai_check.display, 'not_passed', 'AI 不可用绝不显示通过');
  assert.equal(manual.patch.check_state, 'approved_manual');
  assert.equal(manual.patch.manual_check.reviewer_role, 'admin');
  const ai = evaluateCheck({ aiCheck: { status: 'passed', report_ref: 'report_w03' }, actorV2Role: 'editor' });
  assert.equal(ai.ok, true);
  assert.equal(ai.patch.ai_check.display, 'passed');
  // 检查通过后只推进到 pending_confirmation，发布是独立动作（不自动发布）
  assert.equal(canTransition('checking', 'check_complete').next, 'pending_confirmation');
  assert.equal(canTransition('checking', 'publish').ok, false);
});

test('W03 发布冲突、恢复与软删除计划：冲突带差异，恢复生成新草稿而非改写历史', () => {
  const fields1 = { ...defaultSpuFields(), material: { mode: 'override', value: '玻璃', evidence: null, confirmation_status: 'confirmed' } };
  const fields2 = { ...fields1, material: { mode: 'override', value: '陶瓷', evidence: null, confirmation_status: 'confirmed' } };
  const order = { state: 'pending_confirmation', check_state: 'approved_manual',
    base_version: 1, spu_fields_at_base: fields1 };
  assert.equal(planPublish({ order, currentHead: 1, currentSpuFields: fields1 }).next_version, 2);
  const conflict = planPublish({ order, currentHead: 2, currentSpuFields: fields2 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'VERSION_CONFLICT');
  assert.equal(conflict.current_version, 2);
  assert.equal(conflict.expected_version, 1);
  assert.equal(conflict.diff.length, 1, '冲突必须返回字段级差异供重新合并');
  assert.equal(conflict.diff[0].field, 'material');
  assert.equal(planPublish({ order: { ...order, check_state: null }, currentHead: 1, currentSpuFields: fields1 }).code,
    'CHECK_NOT_APPROVED');

  const version = { id: 'pub_1', version: 1, archived_at: null,
    spu_snapshot: { fields: fields1 },
    sku_snapshots: [{ sku_code: 'SKU-A', sku_only: {}, fields: defaultSkuFields() }] };
  const restored = planRestore({ version, currentHead: 2 });
  assert.equal(restored.ok, true);
  assert.equal(restored.draft.kind, 'restore');
  assert.equal(restored.draft.base_version, 2, '恢复单基于当前 head');
  assert.equal(restored.draft.restored_from.version, 1);
  assert.equal(restored.draft.spu_fields.material.value, '玻璃');
  assert.equal(planRestore({ version: { ...version, archived_at: 'x' }, currentHead: 2 }).code,
    'RESTORE_VERSION_ARCHIVED');
  assert.equal(planRestore({ version: null, currentHead: 2 }).code, 'RESTORE_VERSION_NOT_FOUND');

  assert.equal(planArchive({ version, dependents: [] }).ok, true);
  assert.equal(planArchive({ version, dependents: [{ id: 'dep_1' }] }).code, 'VERSION_HAS_DEPENDENTS');
  assert.equal(planArchive({ version: { ...version, archived_at: 'x' }, dependents: [] }).code,
    'VERSION_ALREADY_ARCHIVED');
  const view = presentChangeOrder({ ...order, id: 'cov_1', created_by: 'acc_1', created_at: 'x' });
  assert.equal(view.state, 'pending_confirmation');
  assert.equal(view.proposed_spu_fields, undefined, '视图不输出内部大字段');
  assert.deepEqual(view.restored_inherit, []);
  // R10 十三码注册表保持稳定；W03 扩展码可查且带可执行下一步
  assert.equal(Object.keys(ERROR_CATALOG).length, 13);
  assert.equal(lookupErrorCode('VERSION_CONFLICT').status, 409);
  assert.equal(CATALOG_ERROR_CATALOG.SKU_CODE_DUPLICATE.status, 409);
  assert.equal(typeof lookupErrorCode('CHANGE_ORDER_NOT_FOUND').action, 'string');
});

// ---------- HTTP 集成 ----------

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

async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w03-'));
  const app = createApp({ port: 0, storeDir: dir, demoMode: false });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir };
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

async function createProject(port, session, overrides = {}) {
  const res = await request(port, '/api/projects', {
    method: 'POST', headers: auth(session),
    body: { name: 'W03 面霜', sku: 'W03-001', category: '面霜', platform: '天猫旗舰店', ...overrides },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.project;
}

const MATERIAL = (value, status = 'confirmed') => ({
  mode: 'override', value, confirmation_status: status, evidence: { note: '商品包装实拍核对' },
});

async function bootstrap(port, session, projectId, body = {}) {
  const fields = body.fields ?? { name: MATERIAL('W03 面霜'), category: MATERIAL('面霜'), material: MATERIAL('玻璃') };
  const skus = body.skus ?? [
    { sku_code: 'SKU-A', sku_only: { label: 'A' }, fields: {} },
    { sku_code: 'SKU-B', sku_only: { label: 'B' }, fields: { material: MATERIAL('铝合金') } },
  ];
  const res = await request(port, `/api/v2/catalog/projects/${projectId}/bootstrap`, {
    method: 'POST', headers: auth(session), body: { fields, skus },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function createOrder(port, session, projectId, body) {
  const res = await request(port, `/api/v2/catalog/projects/${projectId}/change-orders`, {
    method: 'POST', headers: auth(session), body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

async function submitAndCheck(port, session, orderId, { aiPassed = false, skipSubmit = false } = {}) {
  if (!skipSubmit) {
    const submitted = await request(port, `/api/v2/catalog/change-orders/${orderId}/submit`, {
      method: 'POST', headers: auth(session), body: {},
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.json));
    assert.equal(submitted.json.state, 'checking');
  }
  const checkBody = aiPassed
    ? { ai_check: { status: 'passed', report_ref: 'mock-report-w03' } }
    : {
      ai_check: { status: 'unavailable' },
      manual_review: { decision: 'approve', reason: 'AI 检查未配置，管理员核对材质证据后人工确认' },
    };
  const checked = await request(port, `/api/v2/catalog/change-orders/${orderId}/check`, {
    method: 'POST', headers: auth(session), body: checkBody,
  });
  assert.equal(checked.status, 200, JSON.stringify(checked.json));
  assert.equal(checked.json.state, 'pending_confirmation');
  return checked.json;
}

async function publishOrder(port, session, orderId) {
  return request(port, `/api/v2/catalog/change-orders/${orderId}/publish`, {
    method: 'POST', headers: auth(session), body: {},
  });
}

async function state(port, session, projectId) {
  const res = await request(port, `/api/v2/catalog/projects/${projectId}/state`, { headers: auth(session) });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
}

async function dataOf(dir) {
  return JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
}

test('W03 HTTP T05：A 继承/B 覆盖 → 改 SPU 后 A 新上下文、B 保留覆盖、历史快照与 legacy 依据表不动', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w03-t05@example.test', 'W03 T05');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);

  const before = await state(port, owner, project.id);
  assert.equal(before.initialized, true);
  assert.equal(before.head_version, 1);
  assert.equal(before.skus.length, 2);
  assert.equal(before.skus[0].effective.material.value, '玻璃');
  assert.equal(before.skus[0].effective.material.source_level, 'spu');
  assert.equal(before.skus[1].effective.material.value, '铝合金');
  assert.equal(before.skus[1].effective.material.source_level, 'sku_override');
  assert.equal(before.snapshot_count, 2);
  const legacyBefore = await dataOf(dir);
  const oldVersions = await request(port, `/api/v2/catalog/projects/${project.id}/versions`, { headers: auth(owner) });
  assert.equal(oldVersions.status, 200, JSON.stringify(oldVersions.json));
  const oldSnapshotIds = oldVersions.json.versions[0].snapshot_ids;
  const oldSnapshots = [];
  for (const id of oldSnapshotIds) {
    const snap = await request(port, `/api/v2/catalog/snapshots/${id}`, { headers: auth(owner) });
    assert.equal(snap.status, 200);
    oldSnapshots.push(snap.json);
  }

  const order = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  assert.equal(order.state, 'draft');
  assert.equal(order.base_version, 1);
  assert.equal(order.field_diff[0].field, 'material');
  assert.equal(order.affected_skus.find(item => item.sku_code === 'SKU-A').verdict, 'will_update');
  assert.equal(order.affected_skus.find(item => item.sku_code === 'SKU-B').verdict, 'needs_review');
  assert.deepEqual(order.check_items.map(item => item.sku_code), ['SKU-B'], '覆盖 SKU 列入需检查项');

  const checked = await submitAndCheck(port, owner, order.id);
  assert.equal(checked.ai_check.display, 'not_passed', 'AI 不可用不得显示通过');
  assert.equal(checked.check_state, 'approved_manual');
  assert.equal(checked.state, 'pending_confirmation', '人工检查不自动发布');
  const published = await publishOrder(port, owner, order.id);
  assert.equal(published.status, 201, JSON.stringify(published.json));
  assert.equal(published.json.published_version, 2);
  assert.equal(published.json.snapshot_ids.length, 2, 'SPU 发布为两个 SKU 各建新有效上下文');
  assert.equal(published.json.legacy_tables_untouched, true);

  const after = await state(port, owner, project.id);
  assert.equal(after.head_version, 2);
  assert.equal(after.snapshot_count, 4, '历史快照只增不改');
  assert.equal(after.skus[0].effective.material.value, '陶瓷', '继承 SKU 解析到新 SPU');
  assert.equal(after.skus[0].effective.material.spu_version, 2);
  assert.equal(after.skus[1].effective.material.value, '铝合金', '覆盖 SKU 保留自有值');
  assert.equal(after.skus[1].effective.material.source_level, 'sku_override');
  assert.equal(after.impact_status, 'pending_analysis', '影响分析事件异步，不改变已发布事实');

  for (const old of oldSnapshots) {
    const again = await request(port, `/api/v2/catalog/snapshots/${old.id}`, { headers: auth(owner) });
    assert.equal(again.status, 200);
    assert.deepEqual(again.json, old, '历史有效值快照逐字段不变');
    assert.equal(again.json.immutable, true);
  }
  const legacyAfter = await dataOf(dir);
  for (const table of ['truth_versions', 'sku_profiles', 'specs', 'image_dependencies', 'runs', 'change_orders']) {
    assert.equal(Object.keys(legacyAfter[table] ?? {}).length, Object.keys(legacyBefore[table] ?? {}).length,
      `V2 发布不得写入 legacy 依据表 ${table}`);
  }
});

test('W03 HTTP T06：两人同基准并发发布最多一个成功，冲突返回差异；重复发布幂等', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w03-t06@example.test', 'W03 T06');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);

  const o1 = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  const o2 = await createOrder(port, owner, project.id, { fields: { category: MATERIAL('家居用品') } });
  assert.equal(o1.base_version, 1);
  assert.equal(o2.base_version, 1, '两张变更单基于同一基准');
  await submitAndCheck(port, owner, o1.id);
  await submitAndCheck(port, owner, o2.id);

  const [r1, r2] = await Promise.all([
    publishOrder(port, owner, o1.id),
    publishOrder(port, owner, o2.id),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409], `并发发布结果异常：${JSON.stringify([r1.json, r2.json])}`);
  const conflict = r1.status === 409 ? r1.json : r2.json;
  assert.equal(conflict.error, 'VERSION_CONFLICT');
  assert.equal(conflict.details.current_version, 2);
  assert.equal(conflict.details.expected_version, 1);
  assert.ok(Array.isArray(conflict.details.diff) && conflict.details.diff.length >= 1,
    '冲突响应必须带字段级差异');
  assert.equal(typeof conflict.action, 'string', '统一错误契约给出可执行下一步');
  assert.match(conflict.trace_id, /^tr_/);

  const winner = r1.status === 201 ? r1.json : r2.json;
  assert.equal(winner.published_version, 2);
  const again = await publishOrder(port, owner, (r1.status === 201 ? o1 : o2).id);
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.idempotent, true, '重复发布不产生第二个版本');
  assert.equal(again.json.published_version_id, winner.published_version_id);

  const versions = await request(port, `/api/v2/catalog/projects/${project.id}/versions`, { headers: auth(owner) });
  assert.equal(versions.json.versions.length, 2, '并发只允许生成一个新版本');
  const finalData = await dataOf(dir);
  const spuRows = Object.values(finalData.spu_versions ?? {});
  assert.equal(spuRows.length, 2);
});

test('W03 HTTP 恢复：旧版本生成新变更单与新版本 ID，中间历史不删、快照不变', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w03-restore@example.test', 'W03 恢复');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);
  const o2 = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  await submitAndCheck(port, owner, o2.id);
  const published = await publishOrder(port, owner, o2.id);
  assert.equal(published.status, 201, JSON.stringify(published.json));

  const versionsBefore = await request(port, `/api/v2/catalog/projects/${project.id}/versions`, { headers: auth(owner) });
  const v1 = versionsBefore.json.versions[0];
  const v2 = versionsBefore.json.versions[1];
  const oldSnap = await request(port, `/api/v2/catalog/snapshots/${v1.snapshot_ids[0]}`, { headers: auth(owner) });
  assert.equal(oldSnap.status, 200);

  const restored = await request(port, `/api/v2/catalog/projects/${project.id}/restore`, {
    method: 'POST', headers: auth(owner), body: { version: 1 },
  });
  assert.equal(restored.status, 201, JSON.stringify(restored.json));
  assert.equal(restored.json.kind, 'restore');
  assert.equal(restored.json.state, 'draft', '恢复先生成草稿，不直接发布');
  assert.equal(restored.json.base_version, 2);
  assert.equal(restored.json.restored_from.version, 1);
  assert.equal(restored.json.restored_from.published_version_id, v1.id);
  assert.ok(restored.json.id !== v1.id && restored.json.id !== v2.id);

  await submitAndCheck(port, owner, restored.json.id);
  const republished = await publishOrder(port, owner, restored.json.id);
  assert.equal(republished.status, 201, JSON.stringify(republished.json));
  assert.equal(republished.json.published_version, 3);
  assert.notEqual(republished.json.published_version_id, v1.id, '恢复产生新版本 ID');
  assert.notEqual(republished.json.published_version_id, v2.id);

  const versionsAfter = await request(port, `/api/v2/catalog/projects/${project.id}/versions`, { headers: auth(owner) });
  assert.deepEqual(versionsAfter.json.versions.map(row => row.version), [1, 2, 3], '中间历史不删除、不倒改');
  assert.equal(versionsAfter.json.versions[2].kind, 'restore');
  const final = await state(port, owner, project.id);
  assert.equal(final.head_version, 3);
  assert.equal(final.spu.fields.material.value, '玻璃', '恢复内容为选定旧版本');
  const sameSnap = await request(port, `/api/v2/catalog/snapshots/${v1.snapshot_ids[0]}`, { headers: auth(owner) });
  assert.deepEqual(sameSnap.json, oldSnap.json, '历史快照不因恢复改写');
  const finalData = await dataOf(dir);
  assert.equal(Object.values(finalData.sku_effective_snapshots ?? {}).length, 6);
});

test('W03 HTTP 权限与隔离：未认证 401、跨空间拒绝、编辑人员发布被拒、AI 自报通过与理由不足被拒', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w03-owner@example.test', 'W03 店主空间');
  const outsider = await register(port, 'w03-outsider@example.test', 'W03 外部空间');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);
  const order = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });

  const anon = await publishOrder(port, { token: '', csrf: '' }, order.id);
  assert.equal(anon.status, 401, JSON.stringify(anon.json));
  const cross = await request(port, `/api/v2/catalog/projects/${project.id}/state`, {
    headers: auth(outsider, { 'x-tenant-id': owner.tenant.id }),
  });
  assert.ok([403, 404].includes(cross.status), `跨空间访问未被拒绝：${JSON.stringify(cross.json)}`);

  const submitted = await request(port, `/api/v2/catalog/change-orders/${order.id}/submit`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(submitted.status, 200);
  const selfPassed = await request(port, `/api/v2/catalog/change-orders/${order.id}/check`, {
    method: 'POST', headers: auth(owner), body: { ai_check: { status: 'passed' } },
  });
  assert.equal(selfPassed.status, 422, JSON.stringify(selfPassed.json));
  assert.equal(selfPassed.json.error, 'AI_CHECK_EVIDENCE_REQUIRED');
  const noManual = await request(port, `/api/v2/catalog/change-orders/${order.id}/check`, {
    method: 'POST', headers: auth(owner), body: { ai_check: { status: 'unavailable' } },
  });
  assert.equal(noManual.status, 409);
  assert.equal(noManual.json.error, 'MANUAL_REVIEW_REQUIRED');
  const shortReason = await request(port, `/api/v2/catalog/change-orders/${order.id}/check`, {
    method: 'POST', headers: auth(owner), body: {
      ai_check: { status: 'unavailable' }, manual_review: { decision: 'approve', reason: '短' },
    },
  });
  assert.equal(shortReason.status, 422);
  assert.equal(shortReason.json.error, 'MANUAL_REVIEW_REASON_REQUIRED');
  // 前面已手动 submit 且三次失败检查都不改变状态，此处只做成功检查，不重复提交
  const checked = await submitAndCheck(port, owner, order.id, { skipSubmit: true });
  assert.equal(checked.state, 'pending_confirmation');

  // 升级为店铺空间 → 邀请编辑人员 → 接受 → 编辑人员切到店铺后尝试发布
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  const editor = await register(port, 'w03-editor@example.test', 'W03 编辑空间');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w03-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });
  const editorPublish = await request(port, `/api/v2/catalog/change-orders/${order.id}/publish`, {
    method: 'POST', headers: editorHeaders, body: {},
  });
  assert.equal(editorPublish.status, 403, JSON.stringify(editorPublish.json));
  assert.equal(editorPublish.json.details.operation, 'publish_and_adopt');
  assert.equal(editorPublish.json.details.reason, 'REQUIRES_REVIEW', '编辑人员只能提交审核');
  const editorDraft = await request(port, `/api/v2/catalog/projects/${project.id}/change-orders`, {
    method: 'POST', headers: editorHeaders, body: { fields: { material: MATERIAL('木质') } },
  });
  assert.equal(editorDraft.status, 201, JSON.stringify(editorDraft.json));
  assert.equal(editorDraft.json.state, 'draft', '编辑人员可起草，但不可发布');

  // owner 仍可发布，证明拒绝来自角色而非端点故障
  const ownerPublish = await publishOrder(port, owner, order.id);
  assert.equal(ownerPublish.status, 201, JSON.stringify(ownerPublish.json));
});

test('W03 HTTP 归档与影响事件：物理删除被拒、软删除生效、分析失败显示待恢复', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w03-archive@example.test', 'W03 归档');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);
  const order = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  await submitAndCheck(port, owner, order.id);
  const published = await publishOrder(port, owner, order.id);
  assert.equal(published.status, 201, JSON.stringify(published.json));

  const physical = await request(port,
    `/api/v2/catalog/projects/${project.id}/versions/1`, { method: 'DELETE', headers: auth(owner) });
  assert.equal(physical.status, 409, JSON.stringify(physical.json));
  assert.equal(physical.json.error, 'VERSION_HAS_DEPENDENTS');
  assert.equal(typeof physical.json.details.soft_delete_endpoint, 'string');

  const settledFail = await request(port, `/api/v2/catalog/events/${published.json.impact_event_id}/settle`, {
    method: 'POST', headers: auth(owner), body: { status: 'failed', note: '分析服务超时，待重跑' },
  });
  assert.equal(settledFail.status, 200, JSON.stringify(settledFail.json));
  const failedState = await state(port, owner, project.id);
  assert.equal(failedState.impact_status, 'analysis_failed', '失败显示分析待恢复');
  const settledAgain = await request(port, `/api/v2/catalog/events/${published.json.impact_event_id}/settle`, {
    method: 'POST', headers: auth(owner), body: { status: 'done' },
  });
  assert.equal(settledAgain.status, 409);
  assert.equal(settledAgain.json.error, 'CATALOG_EVENT_SETTLED');

  const archived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/archive`, {
    method: 'POST', headers: auth(owner), body: { reason: '历史版本归档保留' },
  });
  assert.equal(archived.status, 200, JSON.stringify(archived.json));
  assert.equal(archived.json.soft_deleted, true);
  const restoreArchived = await request(port, `/api/v2/catalog/projects/${project.id}/restore`, {
    method: 'POST', headers: auth(owner), body: { version: 1 },
  });
  assert.equal(restoreArchived.status, 409);
  assert.equal(restoreArchived.json.error, 'RESTORE_VERSION_ARCHIVED');
  const versions = await request(port, `/api/v2/catalog/projects/${project.id}/versions`, { headers: auth(owner) });
  assert.equal(versions.json.versions.length, 2, '软删除不删除历史记录');
  assert.ok(versions.json.versions[0].archived_at);
});
