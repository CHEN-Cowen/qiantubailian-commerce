/**
 * V2.0 W01 验收：统一错误契约、任务状态契约、三角色权限矩阵（R02/R10；T03/T04 负例准备）。
 *
 * 性质：确定性规则测试 + 本地 HTTP 集成（模拟 Provider/模拟支付未参与本文件）。
 * 不制造真实费用、不触碰生产数据；createApp 使用临时数据目录。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import {
  ERROR_CATALOG, UNKNOWN_ERROR_FALLBACK, lookupErrorCode, buildErrorBody,
  TASK_STATES, TASK_TERMINAL_STATES, TASK_STAGES, TASK_TRANSITIONS,
  isTerminalTaskState, canTransitionTaskState, CANCEL_FLAG, RECONCILE_FLAG,
} from '../src/v2/error-contract.mjs';
import {
  V2_ROLES, ROLE_ALIASES, V2_OPERATIONS, V2_PERMISSIONS,
  normalizeV2Role, decideV2, v2RoleMatrix,
} from '../src/v2/role-contract.mjs';

const R10_CODES = [
  'VERSION_CONFLICT', 'UPLOAD_INVALID', 'FACT_UNCONFIRMED', 'INSUFFICIENT_CREDITS',
  'QUOTE_EXPIRED', 'PROVIDER_TIMEOUT_UNKNOWN', 'PROVIDER_FAILED', 'REVIEW_UNAVAILABLE',
  'REVISION_LIMIT', 'PERMISSION_REVOKED', 'EXPORT_FAILED', 'PAYMENT_PENDING', 'MIGRATION_INCOMPLETE',
];

test('W01 异常码注册表覆盖 R10 全部 13 个码，且每条都给出可执行动作与重试边界', () => {
  assert.deepEqual(Object.keys(ERROR_CATALOG).sort(), [...R10_CODES].sort());
  for (const [code, meta] of Object.entries(ERROR_CATALOG)) {
    assert.equal(Number.isInteger(meta.status), true, code);
    assert.equal(typeof meta.action, 'string', code);
    assert.ok(meta.action.length > 0, code);
    assert.equal(typeof meta.retryable, 'boolean', code);
  }
  assert.equal(lookupErrorCode('NOT_REGISTERED'), UNKNOWN_ERROR_FALLBACK);
  assert.equal(lookupErrorCode('PROVIDER_TIMEOUT_UNKNOWN').retryable, false, '未知结果不得诱导盲目重试');
  assert.equal(lookupErrorCode('EXPORT_FAILED').retryable, true, '导出失败应可重试且不扣高清');
});

test('W01 错误体兼容旧字段并补齐 code/action/retryable/trace_id/field，不泄漏内部细节', () => {
  const fixed = 'tr_fixed_trace';
  const body = buildErrorBody({
    code: 'VERSION_CONFLICT', message: '基准版本已变化',
    details: { field: 'base_version', expected: 2 },
    stack: 'SECRET_STACK_TRACE',
    api_key: 'must-not-leak',
  }, fixed);
  assert.equal(body.error, 'VERSION_CONFLICT');
  assert.equal(body.code, 'VERSION_CONFLICT');
  assert.equal(body.message, '基准版本已变化');
  assert.equal(body.action, ERROR_CATALOG.VERSION_CONFLICT.action);
  assert.equal(body.retryable, false);
  assert.equal(body.trace_id, fixed);
  assert.equal(body.field, 'base_version');
  assert.deepEqual(body.details, { field: 'base_version', expected: 2 });
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes('SECRET_STACK_TRACE'));
  assert.ok(!serialized.includes('must-not-leak'));
  const fallback = buildErrorBody({ code: 'MYSTERY', message: 'x' }, fixed);
  assert.equal(fallback.action, UNKNOWN_ERROR_FALLBACK.action);
  assert.equal(fallback.retryable, false);
  const autoTrace = buildErrorBody({ code: 'QUOTE_EXPIRED', message: '过期' });
  assert.match(autoTrace.trace_id, /^tr_/);
  assert.notEqual(autoTrace.trace_id, fixed);
});

test('W01 任务状态契约：七个公共状态、终态不可变、stage 与标记不冒充状态', () => {
  assert.equal(TASK_STATES.length, 7);
  assert.deepEqual(TASK_TERMINAL_STATES, ['succeeded', 'partial', 'failed', 'cancelled']);
  assert.equal(TASK_STAGES.includes('generating'), true);
  assert.equal(TASK_STATES.includes('cancel_requested'), false);
  assert.equal(TASK_STATES.includes('reconcile_required'), false);
  assert.equal(CANCEL_FLAG, 'cancel_requested');
  assert.equal(RECONCILE_FLAG, 'reconcile_required');
  assert.equal(canTransitionTaskState('pending', 'running'), true);
  assert.equal(canTransitionTaskState('pending', 'succeeded'), false, '不得跳过执行直接成功');
  assert.equal(canTransitionTaskState('running', 'awaiting_confirmation'), true);
  assert.equal(canTransitionTaskState('awaiting_confirmation', 'running'), true);
  for (const terminal of TASK_TERMINAL_STATES) {
    assert.equal(isTerminalTaskState(terminal), true);
    for (const next of TASK_STATES) assert.equal(canTransitionTaskState(terminal, next), false, terminal);
  }
  assert.equal(canTransitionTaskState('unknown_state', 'running'), false);
});

test('W01 T04 负例：编辑人员不得直接发布/改角色/购包；管理员不得任免管理员或转让店主', () => {
  assert.deepEqual(V2_ROLES, ['shop_owner', 'admin', 'editor']);
  assert.equal(ROLE_ALIASES.owner, 'shop_owner');
  assert.equal(ROLE_ALIASES.reviewer, 'admin');
  assert.equal(ROLE_ALIASES.editor, 'editor');
  // 店主：全部直接允许
  for (const op of V2_OPERATIONS) assert.equal(decideV2('owner', op).allowed, true, op);
  // 编辑人员：发布只能提交审核，起草批次只能起草，账务/成员/归档/注销一律拒绝
  assert.deepEqual(
    { ...decideV2('editor', 'publish_and_adopt'), operation: 'publish_and_adopt' },
    { allowed: false, mode: 'submit_review', role: 'editor', operation: 'publish_and_adopt', reason: 'REQUIRES_REVIEW' },
  );
  assert.equal(decideV2('editor', 'create_update_batch').mode, 'draft');
  for (const op of ['confirm_batch_budget', 'invite_remove_editor', 'manage_admins_transfer', 'billing_and_refund', 'archive_assets', 'dissolve_and_delete']) {
    assert.equal(decideV2('editor', op).allowed, false, op);
  }
  assert.equal(decideV2('editor', 'view_assets').allowed, true);
  assert.equal(decideV2('editor', 'download_authorized').allowed, true);
  // 管理员：可邀请移除编辑，但任免/转让/注销被拒；确认预算需店主授予
  assert.equal(decideV2('admin', 'invite_remove_editor').allowed, true);
  assert.equal(decideV2('admin', 'manage_admins_transfer').allowed, false);
  assert.equal(decideV2('admin', 'dissolve_and_delete').allowed, false);
  assert.equal(decideV2('admin', 'confirm_batch_budget').allowed, false);
  assert.equal(decideV2('admin', 'confirm_batch_budget').mode, 'granted_by_owner');
  assert.equal(decideV2('admin', 'billing_and_refund').mode, 'default_no');
  // 未知角色 / 未知操作 / 兼容 viewer：零信任
  assert.equal(decideV2(' intruder ', 'view_assets').allowed, false);
  assert.equal(decideV2('owner', 'grant_myself_admin').allowed, false);
  assert.equal(decideV2('viewer', 'publish_and_adopt').allowed, false);
  assert.equal(normalizeV2Role('owner'), 'shop_owner');
  assert.equal(normalizeV2Role(''), null);
  // 矩阵形状稳定
  const matrix = v2RoleMatrix();
  assert.equal(Object.keys(matrix).length, 4);
  for (const role of Object.keys(matrix)) assert.equal(Object.keys(matrix[role]).length, V2_OPERATIONS.length);
  assert.equal(V2_PERMISSIONS.shop_owner.dissolve_and_delete, true);
});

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
        const buffer = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buffer.toString('utf8')); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w01-'));
  const app = createApp({ port: 0, storeDir: dir, demoMode: false });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port };
}

function cookieOf(response) {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const value = list.find(item => item.startsWith('qtb_session=')) ?? '';
  const match = /qtb_session=([^;]*)/.exec(value);
  return match ? match[1] : '';
}

test('W01 HTTP：全站错误出口带统一契约字段；角色由服务端裁决；未认证与跨空间被拒', async t => {
  const { port } = await running(t);
  // 未认证访问契约端点：拒绝，且错误体具备统一契约字段
  const anon = await request(port, '/api/v2/contract');
  assert.equal(anon.status, 401);
  assert.equal(anon.json.error, 'UNAUTHENTICATED');
  assert.match(anon.json.trace_id, /^tr_/);
  assert.equal(typeof anon.json.action, 'string');
  assert.equal(typeof anon.json.retryable, 'boolean');
  // 不存在的接口在未认证时同样不透露存在性，错误体仍走统一出口
  const missingAnon = await request(port, '/api/v2/not-exist');
  assert.equal(missingAnon.status, 401);
  assert.match(missingAnon.json.trace_id, /^tr_/);

  const registered = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { email: 'w01-owner@example.test', password: 'correct horse battery', display_name: '店主', tenant_name: 'W01 空间' },
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.json));
  const token = cookieOf(registered);
  const missing = await request(port, '/api/v2/not-exist', { headers: { Cookie: `qtb_session=${token}` } });
  assert.equal(missing.status, 404);
  assert.match(missing.json.trace_id, /^tr_/);
  const contract = await request(port, '/api/v2/contract', { headers: { Cookie: `qtb_session=${token}` } });
  assert.equal(contract.status, 200, JSON.stringify(contract.json));
  assert.equal(contract.json.module, 'V2-W01');
  assert.equal(contract.json.mode, 'session');
  assert.equal(contract.json.role, 'owner');
  assert.equal(contract.json.v2_role, 'shop_owner');
  assert.equal(contract.json.workspace_id, contract.json.tenant_id);
  assert.equal(Object.keys(contract.json.error_catalog).length, 13);
  assert.equal(contract.json.task_states.length, 7);
  assert.equal(contract.json.permissions.publish_and_adopt.allowed, true);
  assert.equal(contract.json.permissions.manage_admins_transfer.allowed, true);
  // 契约端点不允许客户端自报角色绕过服务端判定
  const spoof = await request(port, '/api/v2/contract?role=editor', { headers: { Cookie: `qtb_session=${token}` } });
  assert.equal(spoof.json.v2_role, 'shop_owner');
  assert.equal(spoof.json.role, 'owner');
  // T03 子集：另一账户携带他人空间 ID 不能读取该空间的契约数据
  const other = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { email: 'w01-other@example.test', password: 'correct horse battery', display_name: '其他账户', tenant_name: '其他空间' },
  });
  assert.equal(other.status, 201, JSON.stringify(other.json));
  const cross = await request(port, '/api/v2/contract', {
    headers: { Cookie: `qtb_session=${cookieOf(other)}`, 'x-tenant-id': registered.json.tenant.id },
  });
  assert.equal(cross.status, 403);
  assert.equal(typeof cross.json.error, 'string');
  assert.match(cross.json.trace_id, /^tr_/);
});
