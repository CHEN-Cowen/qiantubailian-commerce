/**
 * V2.0 W13 验收：W03-R4 解除归档端点与归档版本恢复路径
 * （PRD R04「归档使用软删除」「恢复选定旧版本作为新变更单」；04 第 7 节 T06）。
 *
 * 性质：确定性领域规则 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 无真实模型/支付调用、不产生费用、不触碰生产数据 runtime/data.json）。
 *
 * 编号说明：test/v2-p0-13.js 是 W13 窗口号（不是 P0-13）；W12 为纯验证包、
 * 无新增测试文件，故编号从 11 跳到 13。详见 DECISIONS.md W13 节与
 * PROGRESS.md「W12 为纯验证包」的登记。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { ERROR_CATALOG, CATALOG_ERROR_CATALOG, lookupErrorCode } from '../src/v2/error-contract.mjs';
import { planUnarchive, planArchive, planRestore } from '../src/v2/change-order-v2.mjs';

// ---------- 领域规则与错误码 ----------

test('W13 领域规则：planUnarchive 仅解除已归档版本；未归档/不存在明确拒绝且不静默成功', () => {
  assert.equal(planUnarchive({ version: null }).code, 'RESTORE_VERSION_NOT_FOUND');
  assert.equal(planUnarchive({ version: undefined }).code, 'RESTORE_VERSION_NOT_FOUND');
  assert.equal(
    planUnarchive({ version: { id: 'pub_1', version: 1, archived_at: null } }).code,
    'VERSION_NOT_ARCHIVED',
    '未归档版本再次解除必须明确拒绝，不静默成功',
  );
  const ok = planUnarchive({
    version: {
      id: 'pub_1', version: 1, archived_at: '2026-11-30T00:00:00.000Z',
      archived_by: 'acc_1', archived_reason: '历史版本归档保留',
    },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.patch, { archived_at: null, archived_by: null, archived_reason: null });

  // 与既有归档/恢复纯函数不冲突：归档仍拒绝重复归档，恢复仍拦截归档版本。
  assert.equal(planArchive({ version: { archived_at: 'x' } }).code, 'VERSION_ALREADY_ARCHIVED');
  assert.equal(planArchive({ version: { archived_at: null }, dependents: [{ id: 'e' }] }).code,
    'VERSION_HAS_DEPENDENTS');
  assert.equal(planRestore({ version: { id: 'p', version: 1, archived_at: 'x' }, currentHead: 2 }).code,
    'RESTORE_VERSION_ARCHIVED');
});

test('W13 错误码：VERSION_NOT_ARCHIVED 登记在 CATALOG 分表且接入 lookupErrorCode，R10 十三码键集合不变', () => {
  assert.equal(CATALOG_ERROR_CATALOG.VERSION_NOT_ARCHIVED.status, 409);
  assert.equal(CATALOG_ERROR_CATALOG.VERSION_NOT_ARCHIVED.retryable, false);
  assert.equal(lookupErrorCode('VERSION_NOT_ARCHIVED').status, 409);
  assert.equal(lookupErrorCode('VERSION_NOT_ARCHIVED').retryable, false);
  assert.equal(typeof lookupErrorCode('VERSION_NOT_ARCHIVED').action, 'string');
  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 注册表仍是十三码，扩表不改它');
  assert.equal(Object.hasOwn(ERROR_CATALOG, 'VERSION_NOT_ARCHIVED'), false);
});

// ---------- HTTP 辅助（与 v2-p0-03.js 同构） ----------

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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w13-'));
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
    body: { name: 'W13 面霜', sku: 'W13-001', category: '面霜', platform: '天猫旗舰店', ...overrides },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.project;
}

const MATERIAL = (value, status = 'confirmed') => ({
  mode: 'override', value, confirmation_status: status, evidence: { note: '商品包装实拍核对' },
});

async function bootstrap(port, session, projectId, body = {}) {
  const fields = body.fields ?? { name: MATERIAL('W13 面霜'), category: MATERIAL('面霜'), material: MATERIAL('玻璃') };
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
    ? { ai_check: { status: 'passed', report_ref: 'mock-report-w13' } }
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

async function versions(port, session, projectId) {
  const res = await request(port, `/api/v2/catalog/projects/${projectId}/versions`, { headers: auth(session) });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json.versions;
}

async function dataOf(dir) {
  return JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
}

// ---------- HTTP：归档 → 解除 → 审计 ----------

test('W13 HTTP 解除归档：归档后解除可回读，写 append-only 审计事件，历史记录与快照不删除', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w13-unarchive@example.test', 'W13 解除归档');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);
  const order = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  await submitAndCheck(port, owner, order.id);
  const published = await publishOrder(port, owner, order.id);
  assert.equal(published.status, 201, JSON.stringify(published.json));

  const beforeSnapshots = await dataOf(dir);
  const snapshotCountBefore = Object.values(beforeSnapshots.sku_effective_snapshots ?? {}).length;

  // 归档 v1：软删除
  const archived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/archive`, {
    method: 'POST', headers: auth(owner), body: { reason: '历史版本归档保留' },
  });
  assert.equal(archived.status, 200, JSON.stringify(archived.json));
  assert.equal(archived.json.soft_deleted, true);
  // 归档状态下恢复仍被拦截（既有行为不退化）
  const blocked = await request(port, `/api/v2/catalog/projects/${project.id}/restore`, {
    method: 'POST', headers: auth(owner), body: { version: 1 },
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.error, 'RESTORE_VERSION_ARCHIVED');

  // 解除归档
  const unarchived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: auth(owner), body: { reason: '需要恢复旧版内容，解除归档' },
  });
  assert.equal(unarchived.status, 200, JSON.stringify(unarchived.json));
  assert.equal(unarchived.json.version, 1);
  assert.equal(unarchived.json.archived_at, null);
  assert.equal(typeof unarchived.json.audit_event_id, 'string');
  assert.ok(unarchived.json.unarchived_by, '解除归档必须记录操作人');

  // 回读：archived_at 清空，历史记录仍在
  const rows = await versions(port, owner, project.id);
  assert.equal(rows.length, 2, '解除归档不删除版本记录');
  assert.equal(rows.find(row => row.version === 1).archived_at, null);
  assert.ok(rows.find(row => row.version === 2), '其它版本不受影响');

  // 审计 append-only 落盘：kind=version_unarchived，含 previous_* 与 reason，且 created_by 与接口一致
  const data = await dataOf(dir);
  const audits = Object.values(data.catalog_events).filter(event => event.kind === 'version_unarchived');
  assert.equal(audits.length, 1, '解除归档写一条 append-only 审计事件');
  const audit = audits[0];
  assert.equal(audit.id, unarchived.json.audit_event_id);
  assert.equal(audit.published_version_id, rows.find(row => row.version === 1).id);
  assert.equal(audit.status, 'done');
  assert.equal(audit.created_by, unarchived.json.unarchived_by);
  assert.equal(audit.payload.previous_archived_reason, '历史版本归档保留');
  assert.equal(audit.payload.reason, '需要恢复旧版内容，解除归档');
  assert.ok(audit.payload.previous_archived_at, '保留解除前的归档时间供追溯');

  // 软删除/解除都不删除固化快照
  const afterSnapshots = await dataOf(dir);
  assert.equal(Object.values(afterSnapshots.sku_effective_snapshots ?? {}).length, snapshotCountBefore,
    '解除归档不改动历史有效值快照');
});

// ---------- HTTP：边界与权限 ----------

test('W13 HTTP 边界与权限：重复解除/不存在版本/跨空间/匿名/编辑人员均按契约拒绝', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w13-owner@example.test', 'W13 店主空间');
  const outsider = await register(port, 'w13-outsider@example.test', 'W13 外部空间');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);

  // 未归档直接解除 → 409 VERSION_NOT_ARCHIVED + 完整统一错误体
  const notArchived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(notArchived.status, 409, JSON.stringify(notArchived.json));
  assert.equal(notArchived.json.error, 'VERSION_NOT_ARCHIVED');
  assert.equal(notArchived.json.code, 'VERSION_NOT_ARCHIVED');
  assert.equal(notArchived.json.retryable, false);
  assert.equal(typeof notArchived.json.action, 'string');
  assert.equal(typeof notArchived.json.trace_id, 'string');

  // 不存在版本 → 404
  const missing = await request(port, `/api/v2/catalog/projects/${project.id}/versions/99/unarchive`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(missing.status, 404, JSON.stringify(missing.json));
  assert.equal(missing.json.error, 'RESTORE_VERSION_NOT_FOUND');

  // 跨空间：外部空间账户用自己的租户访问 → 404，不泄漏版本是否存在
  const cross = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: auth(outsider), body: {},
  });
  assert.equal(cross.status, 404, JSON.stringify(cross.json));
  assert.equal(cross.json.error, 'RESTORE_VERSION_NOT_FOUND');
  assert.equal(cross.json.details, undefined, '不透露目标版本存在性等私有细节');

  // 匿名 → 401
  const anon = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', body: {},
  });
  assert.equal(anon.status, 401, JSON.stringify(anon.json));
  assert.equal(anon.json.error, 'UNAUTHENTICATED');

  // 升级店铺 → 邀请编辑人员 → 接受 → 编辑人员解除归档被拒（archive_assets 对 editor 为 false）
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  const editor = await register(port, 'w13-editor@example.test', 'W13 编辑空间');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w13-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));

  // 店主先归档 v1，再让编辑人员尝试解除
  const archived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/archive`, {
    method: 'POST', headers: auth(owner), body: { reason: '归档后验证编辑权限' },
  });
  assert.equal(archived.status, 200, JSON.stringify(archived.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });
  const editorUnarchive = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: editorHeaders, body: {},
  });
  assert.equal(editorUnarchive.status, 403, JSON.stringify(editorUnarchive.json));
  assert.equal(editorUnarchive.json.error, 'FORBIDDEN');
  assert.equal(editorUnarchive.json.details.operation, 'archive_assets');
  assert.equal(editorUnarchive.json.details.v2_role, 'editor');

  // 店主仍可解除，证明拒绝来自角色而非端点故障
  const ownerUnarchive = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(ownerUnarchive.status, 200, JSON.stringify(ownerUnarchive.json));
  assert.equal(ownerUnarchive.json.archived_at, null);
});

// ---------- HTTP：解除后恢复路径 + 物理删除闸口回归 ----------

test('W13 HTTP 解除归档后恢复：生成 restore 草稿，发布产生新版本 ID，历史与快照不删不改', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w13-restore@example.test', 'W13 恢复路径');
  const project = await createProject(port, owner);
  await bootstrap(port, owner, project.id);
  const order = await createOrder(port, owner, project.id, { fields: { material: MATERIAL('陶瓷') } });
  await submitAndCheck(port, owner, order.id);
  const published = await publishOrder(port, owner, order.id);
  assert.equal(published.status, 201, JSON.stringify(published.json));

  // 物理删除一律拒绝（有依赖闸口不退化）
  const physical = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1`, {
    method: 'DELETE', headers: auth(owner),
  });
  assert.equal(physical.status, 409, JSON.stringify(physical.json));
  assert.equal(physical.json.error, 'VERSION_HAS_DEPENDENTS');
  assert.equal(typeof physical.json.details.soft_delete_endpoint, 'string');

  // 归档 → 解除
  await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/archive`, {
    method: 'POST', headers: auth(owner), body: { reason: '恢复前先归档再解除' },
  });
  const unarchived = await request(port, `/api/v2/catalog/projects/${project.id}/versions/1/unarchive`, {
    method: 'POST', headers: auth(owner), body: { reason: '解除后恢复旧版' },
  });
  assert.equal(unarchived.status, 200, JSON.stringify(unarchived.json));

  const before = await versions(port, owner, project.id);
  const v1 = before.find(row => row.version === 1);
  const v2 = before.find(row => row.version === 2);
  const snapshotsBefore = await dataOf(dir);

  // 解除后恢复：生成新变更单草稿（不直接发布）
  const restored = await request(port, `/api/v2/catalog/projects/${project.id}/restore`, {
    method: 'POST', headers: auth(owner), body: { version: 1 },
  });
  assert.equal(restored.status, 201, JSON.stringify(restored.json));
  assert.equal(restored.json.kind, 'restore');
  assert.equal(restored.json.state, 'draft');
  assert.equal(restored.json.base_version, 2, '恢复单基于当前 head');
  assert.equal(restored.json.restored_from.published_version_id, v1.id);
  assert.ok(restored.json.id !== v1.id && restored.json.id !== v2.id);

  await submitAndCheck(port, owner, restored.json.id);
  const republished = await publishOrder(port, owner, restored.json.id);
  assert.equal(republished.status, 201, JSON.stringify(republished.json));
  assert.notEqual(republished.json.published_version_id, v1.id, '恢复发布必须产生新版本 ID，不复用旧 ID');
  assert.notEqual(republished.json.published_version_id, v2.id);
  assert.equal(republished.json.published_version, 3, '恢复发布为第 3 版（新版本，非复用旧版）');

  // 历史不删、快照不改：v1 的冻结快照与发布记录保持原样
  const after = await versions(port, owner, project.id);
  assert.equal(after.length, 3, '历史版本不删，新版本追加');
  assert.ok(after.find(row => row.id === v1.id), '被恢复的旧版本记录仍在');
  const snapshotsAfter = await dataOf(dir);
  assert.deepEqual(snapshotsAfter.published_versions[v1.id].spu_snapshot, snapshotsBefore.published_versions[v1.id].spu_snapshot,
    '恢复不改变旧版本的冻结快照');
  assert.deepEqual(snapshotsAfter.published_versions[v1.id].sku_snapshots, snapshotsBefore.published_versions[v1.id].sku_snapshots,
    '恢复不改变旧版本 SKU 快照');
  assert.equal(snapshotsAfter.published_versions[v1.id].created_at, snapshotsBefore.published_versions[v1.id].created_at,
    '不倒改历史时间');
});
