/**
 * V2.0 W14 / W02-R2 验收：店主转让完整流程（PRD R02「至少一名店主，转让需目标接受成功后再撤旧店主权限」）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、模拟 Provider / 模拟支付，
 * 不产生真实费用、不触碰生产数据）。真实模型、真实支付、生产迁移与浏览器走查均未验证。
 *
 * 与 test/r01.js–r12.js 的区别：那些是 V1.0 商业化编号，与本文件 R 编号同名不同义。
 * 与 test/v2-p0-02.js 的关系：W02 建立了邀请/成员/撤权；W14 补齐「店主转让」这一此前只有
 * TRANSFER_REQUIRES_ACCEPTANCE 规则拦截、没有端点的缺口（BLOCKERS W02-R2）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { IDENTITY_ERROR_CATALOG, ERROR_CATALOG, lookupErrorCode } from '../src/v2/error-contract.mjs';
import {
  OWNER_TRANSFER_DEFAULT_TTL_MS, OWNER_TRANSFER_MIN_TTL_MS, OWNER_TRANSFER_DEMOTED_ROLE,
  makeOwnerTransfer, ownerTransferStatus, ownerTransferView,
  planOwnerTransferStart, planOwnerTransferAccept, planOwnerTransferReject, planOwnerTransferRevoke,
} from '../src/v2/identity.mjs';

// ---------- 领域规则 ----------

test('W14 转让凭证：明文只出现一次、只存哈希；视图不泄漏 token_hash；状态机穷举', () => {
  assert.equal(OWNER_TRANSFER_DEFAULT_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(OWNER_TRANSFER_MIN_TTL_MS, 60 * 1000);
  assert.equal(OWNER_TRANSFER_DEMOTED_ROLE, 'admin', '原店主降为管理员；不臆造移除');
  const at = new Date('2026-11-30T10:00:00.000Z');
  const { record, token } = makeOwnerTransfer({
    tenantId: 'tnt_1', fromAccount: 'acc_owner', toAccount: 'acc_b', at, ttlMs: 60_000,
  });
  assert.equal(record.token_hash.length, 64);
  assert.notEqual(record.token_hash, token, '落盘不得是明文凭证');
  assert.equal(record.token_hash, createHash('sha256').update(token).digest('hex'));
  assert.equal(record.status, 'pending');
  assert.equal(record.demoted_role, 'admin');
  assert.deepEqual(record.history.map(h => h.event), ['created']);
  assert.equal(ownerTransferStatus(record, at), 'pending');
  assert.equal(ownerTransferStatus(record, new Date(at.getTime() + 60_000)), 'expired');
  assert.equal(ownerTransferStatus({ ...record, status: 'accepted' }, at), 'accepted', 'accepted 优先于过期');
  assert.equal(ownerTransferStatus({ ...record, status: 'rejected' }, at), 'rejected');
  assert.equal(ownerTransferStatus({ ...record, status: 'revoked' }, at), 'revoked');
  assert.equal(ownerTransferStatus(null), 'not_found');
  const view = ownerTransferView(record, at);
  assert.equal(JSON.stringify(view).includes('token_hash'), false);
  assert.equal(JSON.stringify(view).includes(token), false);
  assert.equal(view.effective_status, 'pending');
  assert.equal(view.demoted_role, 'admin');
  // 两条转让即使同参数也生成不同凭证
  const second = makeOwnerTransfer({
    tenantId: 'tnt_1', fromAccount: 'acc_owner', toAccount: 'acc_b', at, ttlMs: 60_000,
  });
  assert.notEqual(second.token, token);
});

test('W14 发起转让裁决：个人空间/非店主/自己/非成员/已有 pending 均拒绝，店主可发起', () => {
  const members = [
    { id: 'm1', actor_id: 'acc_owner', v2_role: 'shop_owner' },
    { id: 'm2', actor_id: 'acc_admin', v2_role: 'admin' },
    { id: 'm3', actor_id: 'acc_editor', v2_role: 'editor' },
  ];
  const base = { workspaceType: 'shop', actorV2Role: 'shop_owner', actorAccountId: 'acc_owner', members };
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_admin' }).ok, true);
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_editor' }).ok, true,
    '目标可以是管理员或编辑人员');
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_admin' }).target_member_id, 'm2');
  assert.equal(planOwnerTransferStart({ ...base, workspaceType: 'personal', targetAccountId: 'acc_admin' }).code,
    'WORKSPACE_NOT_SHOP');
  assert.equal(planOwnerTransferStart({ ...base, workspaceType: 'unknown', targetAccountId: 'acc_admin' }).code,
    'WORKSPACE_NOT_SHOP', '旧空间归属未知时不擅自开放转让');
  assert.equal(planOwnerTransferStart({
    ...base, actorV2Role: 'admin', actorAccountId: 'acc_admin', targetAccountId: 'acc_editor',
  }).code, 'MEMBER_MANAGE_FORBIDDEN', '管理员不能发起店主转让');
  assert.equal(planOwnerTransferStart({
    ...base, actorV2Role: 'editor', actorAccountId: 'acc_editor', targetAccountId: 'acc_admin',
  }).code, 'MEMBER_MANAGE_FORBIDDEN', '编辑人员不能发起店主转让');
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: '' }).code, 'TRANSFER_TARGET_NOT_MEMBER');
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_owner' }).code,
    'TRANSFER_SELF_FORBIDDEN', '不能把店主转让给自己');
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_ghost' }).code,
    'TRANSFER_TARGET_NOT_MEMBER', '店外账户须先经邀请入店');
  assert.equal(planOwnerTransferStart({ ...base, targetAccountId: 'acc_admin', pendingTransfer: { id: 'otr_x' } }).code,
    'TRANSFER_ALREADY_PENDING', '同一空间只允许一个 pending 转让');
  assert.equal(planOwnerTransferStart({ ...base, actorAccountId: 'acc_ghost', targetAccountId: 'acc_admin' }).code,
    'MEMBER_MANAGE_FORBIDDEN', '操作者必须在成员表中且为店主');
});

test('W14 接受转让裁决：凭证/身份/状态/发起人有效性；已接受幂等，目标已是店主不重复降级', () => {
  const at = new Date('2026-11-30T10:00:00.000Z');
  const { record, token } = makeOwnerTransfer({
    tenantId: 'tnt_1', fromAccount: 'acc_owner', toAccount: 'acc_b', at, ttlMs: 60_000,
  });
  const members = [
    { id: 'm1', actor_id: 'acc_owner', v2_role: 'shop_owner' },
    { id: 'm2', actor_id: 'acc_b', v2_role: 'admin' },
  ];
  const account = { id: 'acc_b', status: 'active' };
  const ok = { transfer: record, account, token, members, at };
  const acceptedPlan = planOwnerTransferAccept(ok);
  assert.equal(acceptedPlan.ok, true);
  assert.equal(acceptedPlan.idempotent, false);
  assert.equal(acceptedPlan.from_member_id, 'm1');
  assert.equal(acceptedPlan.target_member_id, 'm2');
  assert.equal(planOwnerTransferAccept({ ...ok, transfer: null }).code, 'TRANSFER_NOT_FOUND');
  assert.equal(planOwnerTransferAccept({ ...ok, account: null }).code, 'UNAUTHENTICATED');
  assert.equal(planOwnerTransferAccept({ ...ok, token: 'wrong' }).code, 'TRANSFER_INVALID_TOKEN');
  assert.equal(planOwnerTransferAccept({ ...ok, token: '' }).code, 'TRANSFER_INVALID_TOKEN');
  assert.equal(planOwnerTransferAccept({ ...ok, account: { id: 'acc_c', status: 'active' } }).code,
    'TRANSFER_IDENTITY_MISMATCH', '只有目标本人可以接受');
  assert.equal(planOwnerTransferAccept({ ...ok, at: new Date(at.getTime() + 60_001) }).code, 'TRANSFER_EXPIRED');
  assert.equal(planOwnerTransferAccept({ ...ok, transfer: { ...record, status: 'rejected' } }).code, 'TRANSFER_REJECTED');
  assert.equal(planOwnerTransferAccept({ ...ok, transfer: { ...record, status: 'revoked' } }).code, 'TRANSFER_REVOKED');
  const idem = planOwnerTransferAccept({ ...ok, transfer: { ...record, status: 'accepted' } });
  assert.equal(idem.ok, true);
  assert.equal(idem.idempotent, true, '重复接受返回同一结果');
  // 发起人已非店主 → 转让失效
  assert.equal(planOwnerTransferAccept({
    ...ok, members: [{ id: 'm2', actor_id: 'acc_b', v2_role: 'admin' }],
  }).code, 'TRANSFER_STALE');
  // 目标已不是成员 → 失效
  assert.equal(planOwnerTransferAccept({
    ...ok, members: [{ id: 'm1', actor_id: 'acc_owner', v2_role: 'shop_owner' }],
  }).code, 'TRANSFER_STALE');
  // 目标已是店主 → 幂等，不重复降级
  const targetOwner = planOwnerTransferAccept({
    ...ok,
    members: [{ id: 'm1', actor_id: 'acc_owner', v2_role: 'shop_owner' }, { id: 'm2', actor_id: 'acc_b', v2_role: 'shop_owner' }],
  });
  assert.equal(targetOwner.idempotent, true);
});

test('W14 拒绝与撤销：身份/状态/幂等；非店主或非发起人不能撤销', () => {
  const at = new Date('2026-11-30T10:00:00.000Z');
  const { record } = makeOwnerTransfer({
    tenantId: 'tnt_1', fromAccount: 'acc_owner', toAccount: 'acc_b', at, ttlMs: 60_000,
  });
  const target = { id: 'acc_b', status: 'active' };
  const okReject = { transfer: record, account: target, at };
  assert.equal(planOwnerTransferReject(okReject).ok, true);
  assert.equal(planOwnerTransferReject({ ...okReject, transfer: null }).code, 'TRANSFER_NOT_FOUND');
  assert.equal(planOwnerTransferReject({ ...okReject, account: null }).code, 'UNAUTHENTICATED');
  assert.equal(planOwnerTransferReject({ ...okReject, account: { id: 'acc_owner', status: 'active' } }).code,
    'TRANSFER_IDENTITY_MISMATCH');
  assert.equal(planOwnerTransferReject({ ...okReject, transfer: { ...record, status: 'accepted' } }).code,
    'TRANSFER_NOT_PENDING');
  assert.equal(planOwnerTransferReject({ ...okReject, transfer: { ...record, status: 'rejected' } }).idempotent, true);
  assert.equal(planOwnerTransferReject({ ...okReject, transfer: { ...record, status: 'revoked' } }).code, 'TRANSFER_REVOKED');
  assert.equal(planOwnerTransferReject({ ...okReject, at: new Date(at.getTime() + 60_001) }).code, 'TRANSFER_EXPIRED');

  const okRevoke = { transfer: record, actorV2Role: 'shop_owner', actorAccountId: 'acc_owner', at };
  assert.equal(planOwnerTransferRevoke(okRevoke).ok, true);
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, transfer: null }).code, 'TRANSFER_NOT_FOUND');
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, actorV2Role: 'admin', actorAccountId: 'acc_admin' }).code,
    'MEMBER_MANAGE_FORBIDDEN');
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, actorAccountId: 'acc_other' }).code,
    'MEMBER_MANAGE_FORBIDDEN', '只有发起转让的店主可以撤销');
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, transfer: { ...record, status: 'accepted' } }).code,
    'TRANSFER_NOT_PENDING');
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, transfer: { ...record, status: 'revoked' } }).idempotent, true);
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, transfer: { ...record, status: 'rejected' } }).code, 'TRANSFER_REJECTED');
  assert.equal(planOwnerTransferRevoke({ ...okRevoke, at: new Date(at.getTime() + 60_001) }).code, 'TRANSFER_EXPIRED');
});

test('W14 错误码：R10 十三码不扩容，转让码独立登记且都给出可执行下一步', () => {
  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'W01 契约不得被 W14 破坏');
  const codes = [
    'TRANSFER_ALREADY_PENDING', 'TRANSFER_NOT_FOUND', 'TRANSFER_TARGET_NOT_MEMBER',
    'TRANSFER_SELF_FORBIDDEN', 'TRANSFER_INVALID_TOKEN', 'TRANSFER_IDENTITY_MISMATCH',
    'TRANSFER_EXPIRED', 'TRANSFER_REJECTED', 'TRANSFER_REVOKED', 'TRANSFER_STALE', 'TRANSFER_NOT_PENDING',
  ];
  for (const code of codes) {
    assert.ok(Object.hasOwn(IDENTITY_ERROR_CATALOG, code), code);
    const meta = lookupErrorCode(code);
    assert.equal(meta, IDENTITY_ERROR_CATALOG[code], code);
    assert.equal(Number.isInteger(meta.status), true, code);
    assert.ok(meta.action.length > 0, code);
    assert.equal(typeof meta.retryable, 'boolean', code);
  }
  assert.equal(lookupErrorCode('TRANSFER_ALREADY_PENDING').status, 409);
  assert.equal(lookupErrorCode('TRANSFER_NOT_FOUND').status, 404);
  assert.equal(lookupErrorCode('TRANSFER_TARGET_NOT_MEMBER').status, 422);
  assert.equal(lookupErrorCode('TRANSFER_INVALID_TOKEN').status, 403);
  assert.equal(lookupErrorCode('TRANSFER_EXPIRED').status, 410);
  assert.equal(lookupErrorCode('TRANSFER_STALE').status, 409);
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

function cookieOf(response) {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const value = list.find(item => item.startsWith('qtb_session=')) ?? '';
  const match = /qtb_session=([^;]*)/.exec(value);
  return match ? match[1] : '';
}

async function running(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w14-'));
  const app = createApp({ port: 0, storeDir: dir, demoMode: false, ...options });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir };
}

async function register(port, { email, tenantName, password = 'correct horse battery' }) {
  const res = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { email, password, display_name: email.split('@')[0], tenant_name: tenantName },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return {
    token: cookieOf(res), csrf: res.json.csrf_token,
    account: res.json.account, tenant: res.json.tenant,
  };
}

const auth = (session, extra = {}) => ({
  Cookie: `qtb_session=${session.token}`,
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

/** 把账户升级为店铺空间并返回会话。 */
async function shopSession(port, label) {
  const session = await register(port, { email: `${label}@example.test`, tenantName: `${label} 空间` });
  const before = await request(port, '/api/v2/workspace', { headers: auth(session) });
  assert.equal(before.status, 200, JSON.stringify(before.json));
  assert.equal(before.json.workspace_type, 'personal');
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(session), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  assert.equal(upgraded.json.workspace_type, 'shop');
  return session;
}

async function addMember(port, owner, account, role) {
  const res = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner), body: { account_id: account.id, role },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res;
}

test('W14 HTTP 发起：个人空间/自己/非成员拒绝；管理员不可发起；一个空间仅一个 pending；明文不落盘', async t => {
  const { port, dir } = await running(t);
  const personal = await register(port, { email: 'w14-personal@example.test', tenantName: '个人空间' });
  const personalAttempt = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(personal), body: { target_account_id: personal.account.id },
  });
  assert.equal(personalAttempt.status, 409);
  assert.equal(personalAttempt.json.error, 'WORKSPACE_NOT_SHOP');
  assert.ok(personalAttempt.json.action, '错误体带可执行下一步');

  const owner = await shopSession(port, 'w14-owner');
  const b = await register(port, { email: 'w14-b@example.test', tenantName: 'B 个人空间' });

  const self = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: owner.account.id },
  });
  assert.equal(self.status, 422);
  assert.equal(self.json.error, 'TRANSFER_SELF_FORBIDDEN');

  const notMember = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(notMember.status, 422);
  assert.equal(notMember.json.error, 'TRANSFER_TARGET_NOT_MEMBER');

  await addMember(port, owner, b.account, 'admin');

  // 管理员 B 不能发起；匿名不能发起
  const bHeaders = auth(b, { 'x-tenant-id': owner.tenant.id });
  const bStart = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: bHeaders, body: { target_account_id: owner.account.id },
  });
  assert.equal(bStart.status, 403);
  assert.equal(bStart.json.details.operation, 'manage_admins_transfer', '复用已有操作，不新增 V2_OPERATIONS');
  const anon = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', body: { target_account_id: b.account.id },
  });
  assert.equal(anon.status, 401);

  // 店主发起
  const started = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id, ttl_ms: 60_000 },
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  assert.ok(started.json.token && started.json.token.length >= 32);
  assert.equal(started.json.transfer.effective_status, 'pending');
  assert.equal(started.json.transfer.to_account, b.account.id);
  assert.equal(started.json.transfer.demoted_role, 'admin');
  const transferId = started.json.transfer.id;

  // 同一空间第二个 pending 被拒
  const second = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(second.status, 409);
  assert.equal(second.json.error, 'TRANSFER_ALREADY_PENDING');

  // 列表不泄漏凭证/哈希
  const listed = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(owner) });
  assert.equal(listed.status, 200, JSON.stringify(listed.json));
  assert.equal(listed.json.transfers.length, 1);
  assert.equal(JSON.stringify(listed.json).includes('token_hash'), false);
  assert.equal(JSON.stringify(listed.json).includes(started.json.token), false);

  // 落盘：明文绝不落盘、只存 64 位哈希、history 初始仅 created、schema_version 仍 1
  const rawText = await readFile(path.join(dir, 'data.json'), 'utf8');
  assert.equal(rawText.includes(started.json.token), false, '明文凭证绝不能落盘');
  const raw = JSON.parse(rawText);
  assert.equal(raw.schema_version, 1);
  const stored = raw.owner_transfers[transferId];
  assert.ok(stored, 'owner_transfers 表已落盘');
  assert.equal(stored.token_hash.length, 64);
  assert.equal(stored.tenant_id, owner.tenant.id);
  assert.deepEqual(stored.history.map(h => h.event), ['created']);
});

test('W14 HTTP 接受：非目标拒绝、token 校验、角色互换、幂等、原店主降级即时失效、审计落盘', async t => {
  const { port, dir } = await running(t);
  const owner = await shopSession(port, 'w14-accept-owner');
  const b = await register(port, { email: 'w14-accept-b@example.test', tenantName: 'B' });
  const c = await register(port, { email: 'w14-accept-c@example.test', tenantName: 'C' });
  await addMember(port, owner, b.account, 'admin');
  const started = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  const { token } = started.json;
  const transferId = started.json.transfer.id;

  // 非目标 C / 错 token / 匿名：全部拒绝
  const wrongIdentity = await request(port, `/api/v2/workspace/owner-transfer/${transferId}/accept`, {
    method: 'POST', headers: auth(c), body: { token },
  });
  assert.equal(wrongIdentity.status, 403);
  assert.equal(wrongIdentity.json.error, 'TRANSFER_IDENTITY_MISMATCH');
  assert.equal(JSON.stringify(wrongIdentity.json).includes(token), false);
  const badToken = await request(port, `/api/v2/workspace/owner-transfer/${transferId}/accept`, {
    method: 'POST', headers: auth(b), body: { token: 'not-the-token' },
  });
  assert.equal(badToken.status, 403);
  assert.equal(badToken.json.error, 'TRANSFER_INVALID_TOKEN');
  const anon = await request(port, `/api/v2/workspace/owner-transfer/${transferId}/accept`, {
    method: 'POST', body: { token },
  });
  assert.equal(anon.status, 401);

  // B 正确接受：目标升店主、原店主降管理员、至少一名店主
  const accepted = await request(port, `/api/v2/workspace/owner-transfer/${transferId}/accept`, {
    method: 'POST', headers: auth(b), body: { token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.idempotent, false);
  assert.equal(accepted.json.new_owner, b.account.id);
  assert.equal(accepted.json.previous_owner_role, 'admin');
  assert.equal(accepted.json.owner_count, 1, '转让后仍恰有一名店主');

  // 重复接受幂等
  const again = await request(port, `/api/v2/workspace/owner-transfer/${transferId}/accept`, {
    method: 'POST', headers: auth(b), body: { token },
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.idempotent, true);

  // 成员角色互换（v2_role 与四角色兼容值一致）
  const members = await request(port, '/api/v2/members', { headers: auth(owner) });
  assert.equal(members.status, 200);
  const mB = members.json.members.find(x => x.actor_id === b.account.id);
  const mA = members.json.members.find(x => x.actor_id === owner.account.id);
  assert.equal(mB.v2_role, 'shop_owner');
  assert.equal(mB.role, 'owner');
  assert.equal(mA.v2_role, 'admin');
  assert.equal(mA.role, 'reviewer');
  assert.equal(members.json.members.filter(x => x.v2_role === 'shop_owner').length, 1);

  // 原店主降级后：店主专属端点实时 403（角色按请求实时判定，无需重新登录）
  const aStart = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(aStart.status, 403);
  assert.equal(aStart.json.details.operation, 'manage_admins_transfer');
  assert.equal(aStart.json.details.v2_role, 'admin');

  // 落盘审计：status accepted、history created→accepted、accepted_at 与响应一致
  const raw = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  const rec = raw.owner_transfers[transferId];
  assert.equal(rec.status, 'accepted');
  assert.equal(rec.accepted_at, accepted.json.transfer.accepted_at);
  assert.deepEqual(rec.history.map(h => h.event), ['created', 'accepted']);
  // 同一账户在个人空间与店铺空间各有一条成员记录，必须按 tenant_id 精确定位店铺那条。
  const storedB = Object.values(raw.members).find(x => x.actor_id === b.account.id && x.tenant_id === owner.tenant.id);
  const storedA = Object.values(raw.members).find(x => x.actor_id === owner.account.id && x.tenant_id === owner.tenant.id);
  assert.ok(storedB && storedA, '店铺成员记录存在');
  assert.equal(storedB.v2_role, 'shop_owner', '目标成员落盘为店主');
  assert.equal(storedA.v2_role, 'admin', '原店主落盘为管理员');
});

test('W14 HTTP 拒绝与撤销：拒绝后原店主不变；撤销后目标不能接受；跨租户不可见', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 'w14-rej-owner');
  const b = await register(port, { email: 'w14-rej-b@example.test', tenantName: 'B' });
  await addMember(port, owner, b.account, 'admin');

  // 拒绝路径
  const s1 = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(s1.status, 201, JSON.stringify(s1.json));
  const rejected = await request(port, `/api/v2/workspace/owner-transfer/${s1.json.transfer.id}/reject`, {
    method: 'POST', headers: auth(b), body: { token: s1.json.token },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
  assert.equal(rejected.json.transfer.status, 'rejected');
  // 拒绝后再接受 → 410
  const acceptAfterReject = await request(port, `/api/v2/workspace/owner-transfer/${s1.json.transfer.id}/accept`, {
    method: 'POST', headers: auth(b), body: { token: s1.json.token },
  });
  assert.equal(acceptAfterReject.status, 410);
  assert.equal(acceptAfterReject.json.error, 'TRANSFER_REJECTED');
  // 原店主仍为店主
  const m1 = await request(port, '/api/v2/members', { headers: auth(owner) });
  assert.equal(m1.json.members.find(x => x.actor_id === owner.account.id).v2_role, 'shop_owner');

  // 撤销路径
  const s2 = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id },
  });
  assert.equal(s2.status, 201, JSON.stringify(s2.json));
  const revoked = await request(port, `/api/v2/workspace/owner-transfer/${s2.json.transfer.id}/revoke`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  assert.equal(revoked.json.transfer.status, 'revoked');
  // 撤销后 B 接受 → 410
  const acceptAfterRevoke = await request(port, `/api/v2/workspace/owner-transfer/${s2.json.transfer.id}/accept`, {
    method: 'POST', headers: auth(b), body: { token: s2.json.token },
  });
  assert.equal(acceptAfterRevoke.status, 410);
  assert.equal(acceptAfterRevoke.json.error, 'TRANSFER_REVOKED');
  // 非店主（B，admin）不能撤销
  const bRevoke = await request(port, `/api/v2/workspace/owner-transfer/${s2.json.transfer.id}/revoke`, {
    method: 'POST', headers: auth(b, { 'x-tenant-id': owner.tenant.id }), body: {},
  });
  assert.equal(bRevoke.status, 403);

  // 跨租户：另一店铺看不到、也不能撤销本店铺的转让
  const other = await shopSession(port, 'w14-other-shop');
  const crossList = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(other) });
  assert.equal(crossList.status, 200);
  assert.equal(crossList.json.transfers.length, 0, '跨租户不可见');
  const crossRevoke = await request(port, `/api/v2/workspace/owner-transfer/${s2.json.transfer.id}/revoke`, {
    method: 'POST', headers: auth(other), body: {},
  });
  assert.equal(crossRevoke.status, 404);
  assert.equal(crossRevoke.json.error, 'TRANSFER_NOT_FOUND', '按不存在处理，不泄漏存在性');
});

test('W14 HTTP 过期：超过有效期后接受被拒（可注入 clock）', async t => {
  let nowMs = Date.parse('2026-11-30T10:00:00.000Z');
  const clock = () => nowMs;
  const { port } = await running(t, { clock });
  const owner = await shopSession(port, 'w14-exp-owner');
  const b = await register(port, { email: 'w14-exp-b@example.test', tenantName: 'B' });
  await addMember(port, owner, b.account, 'admin');
  const started = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: b.account.id, ttl_ms: 60_000 },
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  assert.equal(started.json.transfer.effective_status, 'pending');
  nowMs += 2 * 60 * 1000; // 推进 2 分钟，超过 60s 有效期
  const expired = await request(port, `/api/v2/workspace/owner-transfer/${started.json.transfer.id}/accept`, {
    method: 'POST', headers: auth(b), body: { token: started.json.token },
  });
  assert.equal(expired.status, 410);
  assert.equal(expired.json.error, 'TRANSFER_EXPIRED');
});
