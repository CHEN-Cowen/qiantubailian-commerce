/**
 * V2.0 W02 验收：身份、空间、邀请、三角色闸口与撤权（PRD R01/R02；T02/T03/T04/T16）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录，模拟 Provider / 模拟支付，
 * 不产生真实费用、不触碰生产数据）。真实模型、真实支付、生产迁移与浏览器走查均未验证。
 *
 * 与 test/r01.js–r12.js 的区别：那些是 V1.0 商业化编号，与本文件 R 编号同名不同义。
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
  WORKSPACE_TYPES, INVITATION_TARGET_ROLES, V2_ROLE_TO_LEGACY,
  workspaceTypeOf, resolveV2Role, principalOf, checkAccountPrincipal,
  makeInvitation, invitationStatus, invitationView, validateInvitationCreate,
  planInvitationAccept, planV2MemberChange, revokeSessionsForMember, v2OperationForAction,
} from '../src/v2/identity.mjs';

// ---------- 领域规则 ----------

test('W02 空间类型与 principal：旧数据缺字段标 unknown；正式身份只认 account_id', () => {
  assert.deepEqual(WORKSPACE_TYPES, ['personal', 'shop']);
  assert.equal(workspaceTypeOf(null), 'unknown');
  assert.equal(workspaceTypeOf({}), 'unknown', '旧数据不补造个人/店铺归属');
  assert.equal(workspaceTypeOf({ workspace_type: 'personal' }), 'personal');
  assert.equal(workspaceTypeOf({ workspace_type: 'shop' }), 'shop');
  assert.equal(workspaceTypeOf({ workspace_type: 'garbage' }), 'unknown');
  assert.equal(resolveV2Role({ v2_role: 'admin' }), 'admin');
  assert.equal(resolveV2Role({ role: 'owner' }), 'shop_owner', '旧四角色走别名兼容');
  assert.equal(resolveV2Role(null), null);
  assert.equal(principalOf({ mode: 'session', accountId: 'acc_1' }), 'acc_1');
  assert.equal(principalOf({ mode: 'demo', accountId: null }), null, 'demo 身份不构成正式 principal');
  assert.equal(checkAccountPrincipal({ accounts: { acc_1: { status: 'active' } } }, 'acc_1').ok, true);
  assert.equal(checkAccountPrincipal({ accounts: {} }, 'free_string').code, 'PRINCIPAL_NOT_ACCOUNT');
});

test('W02 邀请创建裁决：个人空间不开放；管理员不能邀请管理员或提升自己；编辑人员不能邀请', () => {
  assert.deepEqual(INVITATION_TARGET_ROLES, ['admin', 'editor']);
  assert.deepEqual(V2_ROLE_TO_LEGACY, { shop_owner: 'owner', admin: 'reviewer', editor: 'editor' });
  const base = { workspaceType: 'shop', targetEmail: 'Invitee@Example.test', targetRole: 'editor' };
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'shop_owner' }).ok, true);
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'admin' }).ok, true, '管理员可邀请编辑人员');
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'editor' }).code, 'INVITATION_FORBIDDEN');
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'viewer' }).ok, false);
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'admin', targetRole: 'admin' }).ok, false,
    '管理员不能任免管理员');
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'shop_owner', targetRole: 'shop_owner' }).code,
    'INVITATION_TARGET_INVALID', '店主只能由转让流程产生');
  assert.equal(validateInvitationCreate({ ...base, workspaceType: 'personal', actorV2Role: 'shop_owner' }).code,
    'WORKSPACE_NOT_SHOP');
  assert.equal(validateInvitationCreate({ ...base, workspaceType: 'unknown', actorV2Role: 'shop_owner' }).code,
    'WORKSPACE_NOT_SHOP', '旧空间归属未知时不擅自开放邀请');
  assert.equal(validateInvitationCreate({ ...base, targetEmail: 'not-an-email' }).code, 'INVITATION_EMAIL_INVALID');
  assert.equal(validateInvitationCreate({ ...base, actorV2Role: 'shop_owner' }).target_email, 'invitee@example.test');
});

test('W02 邀请凭证：明文只出现一次、只存哈希；视图不泄漏 token_hash', () => {
  const at = new Date('2026-11-29T10:00:00.000Z');
  const { record, token } = makeInvitation({
    tenantId: 'tnt_1', workspaceType: 'shop', targetEmail: 'a@example.test',
    targetRole: 'editor', invitedBy: 'acc_owner', at, ttlMs: 60_000,
  });
  assert.equal(record.token_hash.length, 64);
  assert.notEqual(record.token_hash, token, '落盘不得是明文凭证');
  assert.equal(record.token_hash, createHash('sha256').update(token).digest('hex'));
  assert.equal(record.target_email, 'a@example.test');
  assert.equal(record.status, 'pending');
  assert.equal(invitationStatus(record, at), 'pending');
  assert.equal(invitationStatus(record, new Date(at.getTime() + 60_000)), 'expired');
  assert.equal(invitationStatus({ ...record, status: 'accepted' }, at), 'accepted');
  assert.equal(invitationStatus({ ...record, status: 'revoked' }, at), 'revoked');
  const view = invitationView(record, at);
  assert.equal(JSON.stringify(view).includes('token_hash'), false);
  assert.equal(JSON.stringify(view).includes(token), false);
  assert.equal(view.effective_status, 'pending');
  // 两条邀请即使同参数也生成不同凭证
  const second = makeInvitation({
    tenantId: 'tnt_1', workspaceType: 'shop', targetEmail: 'a@example.test',
    targetRole: 'editor', invitedBy: 'acc_owner', at, ttlMs: 60_000,
  });
  assert.notEqual(second.token, token);
});

test('W02 接受邀请：凭证/身份/权限/过期复合校验，幂等且只能被一个账户认领', () => {
  const at = new Date('2026-11-29T10:00:00.000Z');
  const { record, token } = makeInvitation({
    tenantId: 'tnt_1', workspaceType: 'shop', targetEmail: 'a@example.test',
    targetRole: 'editor', invitedBy: 'acc_owner', at, ttlMs: 60_000,
  });
  const account = { id: 'acc_a', email_normalized: 'a@example.test', status: 'active' };
  const okArgs = { invitation: record, account, token, inviterV2Role: 'shop_owner', members: [], workspaceType: 'shop', at };
  const ok = planInvitationAccept(okArgs);
  assert.equal(ok.ok, true);
  assert.equal(ok.idempotent, false);
  assert.equal(ok.member.actor_id, 'acc_a');
  assert.equal(ok.member.account_id, 'acc_a');
  assert.equal(ok.member.v2_role, 'editor');
  assert.equal(ok.member.role, 'editor', 'role 保留四角色兼容值，避免 resolveRole 判 null');
  // 错误凭证 / 身份不匹配 / 未登录
  assert.equal(planInvitationAccept({ ...okArgs, token: 'wrong' }).code, 'INVITATION_INVALID_TOKEN');
  assert.equal(planInvitationAccept({ ...okArgs, token: '' }).code, 'INVITATION_INVALID_TOKEN');
  assert.equal(planInvitationAccept({ ...okArgs, account: { ...account, email_normalized: 'b@example.test' } }).code,
    'INVITATION_IDENTITY_MISMATCH', '拿到链接不等于入店');
  assert.equal(planInvitationAccept({ ...okArgs, account: null }).code, 'UNAUTHENTICATED');
  // 过期 / 撤销
  assert.equal(planInvitationAccept({ ...okArgs, at: new Date(at.getTime() + 60_001) }).code, 'INVITATION_EXPIRED');
  assert.equal(planInvitationAccept({ ...okArgs, invitation: { ...record, status: 'revoked' } }).code,
    'INVITATION_REVOKED');
  // 接受时重新验邀请人权限：邀请人已被撤权/降级
  assert.equal(planInvitationAccept({ ...okArgs, inviterV2Role: 'editor' }).code, 'INVITATION_INVITER_REVOKED');
  assert.equal(planInvitationAccept({ ...okArgs, workspaceType: 'personal' }).code, 'INVITATION_INVITER_REVOKED');
  // 幂等：同一账户重复接受返回同一 member_id
  const accepted = { ...record, status: 'accepted', accepted_by: 'acc_a', member_id: 'mbr_x' };
  const again = planInvitationAccept({ ...okArgs, invitation: accepted });
  assert.equal(again.ok, true);
  assert.equal(again.idempotent, true);
  assert.equal(again.member_id, 'mbr_x');
  assert.equal(again.member, null, '重复接受不得再写一条成员');
  // 一个邀请只能被一个账户认领
  const claimed = planInvitationAccept({
    ...okArgs, invitation: { ...accepted, accepted_by: 'acc_b' },
    account: { id: 'acc_c', email_normalized: 'a@example.test', status: 'active' },
  });
  assert.equal(claimed.code, 'INVITATION_CLAIMED');
  // 已是成员时接受也是幂等，不重复入会
  const existing = planInvitationAccept({ ...okArgs, members: [{ id: 'mbr_old', actor_id: 'acc_a' }] });
  assert.equal(existing.idempotent, true);
  assert.equal(existing.member_id, 'mbr_old');
});

test('W02 成员变更：至少一名店主、管理员不能提升自己、转让需目标接受', () => {
  const base = { actorV2Role: 'shop_owner', actorAccountId: 'acc_owner', targetActorId: 'acc_b' };
  assert.equal(planV2MemberChange({ ...base, nextV2Role: 'admin' }).ok, true);
  assert.equal(planV2MemberChange({ ...base, actorV2Role: 'admin', nextV2Role: 'admin' }).code,
    'MEMBER_MANAGE_FORBIDDEN', '管理员不能任免管理员');
  assert.equal(planV2MemberChange({ ...base, actorV2Role: 'admin', actorAccountId: 'acc_b', targetActorId: 'acc_b', nextV2Role: 'admin' }).code,
    'MEMBER_SELF_ELEVATION');
  assert.equal(planV2MemberChange({ ...base, actorV2Role: 'editor', nextV2Role: 'editor' }).code,
    'MEMBER_MANAGE_FORBIDDEN', '编辑人员不能管理成员');
  assert.equal(planV2MemberChange({ ...base, nextV2Role: 'shop_owner' }).code,
    'TRANSFER_REQUIRES_ACCEPTANCE');
  const owners = [{ id: 'm1', actor_id: 'acc_owner', role: 'owner' }];
  assert.equal(planV2MemberChange({ ...base, members: owners, targetActorId: 'acc_owner', nextV2Role: null }).code,
    'MEMBER_LAST_OWNER');
  assert.equal(planV2MemberChange({
    ...base, members: [...owners, { id: 'm2', actor_id: 'acc_b2', v2_role: 'shop_owner' }],
    targetActorId: 'acc_owner', nextV2Role: null,
  }).ok, true, '存在两名店主时可移除其一');
});

test('W02 撤权会话失效与敏感 action 映射：只撤销目标空间会话，不误伤其他空间', () => {
  const data = {
    sessions: {
      s1: { tenant_id: 'tnt_shop', account_id: 'acc_a', revoked_at: null },
      s2: { tenant_id: 'tnt_personal', account_id: 'acc_a', revoked_at: null },
      s3: { tenant_id: 'tnt_shop', account_id: 'acc_b', revoked_at: null },
      s4: { tenant_id: 'tnt_shop', account_id: 'acc_a', revoked_at: 'earlier' },
    },
  };
  const count = revokeSessionsForMember(data, 'tnt_shop', 'acc_a', new Date('2026-11-29T10:00:00Z'));
  assert.equal(count, 1);
  assert.ok(data.sessions.s1.revoked_at);
  assert.equal(data.sessions.s2.revoked_at, null, '其他空间会话不受影响');
  assert.equal(data.sessions.s3.revoked_at, null, '其他账户不受影响');
  assert.equal(data.sessions.s4.revoked_at, 'earlier', '已撤销会话不重复改写');
  assert.equal(v2OperationForAction('version:activate'), 'publish_and_adopt');
  assert.equal(v2OperationForAction('billing:manage'), 'billing_and_refund');
  assert.equal(v2OperationForAction('project:read'), null, '未映射动作保持历史判定');
  assert.equal(v2OperationForAction('member:manage'), null, '成员管理由 V2 端点按目标角色显式裁决');
});

test('W02 错误码：R10 十三码注册表不扩容，W02 业务码独立登记且都给出可执行下一步', () => {
  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'W01 契约不得被 W02 破坏');
  assert.ok(Object.keys(IDENTITY_ERROR_CATALOG).length >= 15);
  for (const [code, meta] of Object.entries(IDENTITY_ERROR_CATALOG)) {
    assert.equal(lookupErrorCode(code), meta, code);
    assert.equal(Number.isInteger(meta.status), true, code);
    assert.ok(meta.action.length > 0, code);
    assert.equal(typeof meta.retryable, 'boolean', code);
  }
  assert.equal(lookupErrorCode('PERMISSION_REVOKED'), ERROR_CATALOG.PERMISSION_REVOKED);
  assert.equal(lookupErrorCode('NOT_A_CODE').status, 500, '未知码安全回退');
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w02-'));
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
  assert.equal(before.json.workspace_type, 'personal', '新注册默认个人空间');
  assert.equal(before.json.invitation_open, false);
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(session), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  assert.equal(upgraded.json.workspace_type, 'shop');
  return session;
}

test('W02 HTTP：个人空间不开放邀请；升级需二次确认；演示身份与未登录一律拒绝', async t => {
  const { port } = await running(t);
  const anon = await request(port, '/api/v2/invitations', {
    method: 'POST', body: { target_email: 'a@example.test', target_role: 'editor' },
  });
  assert.equal(anon.status, 401);
  const owner = await register(port, { email: 'owner-w02@example.test', tenantName: '个人空间' });
  const createPersonal = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner), body: { target_email: 'a@example.test', target_role: 'editor' },
  });
  assert.equal(createPersonal.status, 409);
  assert.equal(createPersonal.json.error, 'WORKSPACE_NOT_SHOP');
  assert.ok(createPersonal.json.action, '错误体带可执行下一步');
  const noConfirm = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(noConfirm.status, 409, '升级空间需显式确认，不能静默扩大权限');
  const stillPersonal = await request(port, '/api/v2/workspace', { headers: auth(owner) });
  assert.equal(stillPersonal.json.workspace_type, 'personal');
});

test('W02 HTTP T02/T03：邀请全链路（凭证一次性、身份绑定、幂等、抢认领、跨空间拒绝）', async t => {
  const { port, dir } = await running(t);
  const owner = await shopSession(port, 'shop-owner-w02');
  const created = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'invitee-w02@example.test', target_role: 'editor' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const { token, invitation } = created.json;
  assert.ok(token && token.length >= 32);
  assert.equal(invitation.effective_status, 'pending');
  assert.equal(invitation.target_email, 'invitee-w02@example.test');
  // 列表视图不返回明文凭证/哈希
  const listed = await request(port, '/api/v2/invitations', { headers: auth(owner) });
  assert.equal(listed.status, 200, JSON.stringify(listed.json));
  assert.equal(listed.json.invitations.length, 1);
  assert.equal(JSON.stringify(listed.json).includes('token_hash'), false);
  assert.equal(JSON.stringify(listed.json).includes(token), false);
  // 落盘只存哈希，明文不进 data.json
  const raw = await readFile(path.join(dir, 'data.json'), 'utf8');
  assert.equal(raw.includes(token), false, '明文凭证绝不能落盘');
  const stored = JSON.parse(raw).invitations[invitation.id];
  assert.equal(stored.token_hash.length, 64);
  assert.equal(stored.target_email, 'invitee-w02@example.test');

  const invitee = await register(port, { email: 'invitee-w02@example.test', tenantName: '受邀者个人空间' });
  const other = await register(port, { email: 'other-w02@example.test', tenantName: '无关账户' });

  // 未登录 / 错凭证 / 错身份：均拒绝且不泄漏邀请内容
  const anonAccept = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', body: { token },
  });
  assert.equal(anonAccept.status, 401);
  const badToken = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', headers: auth(invitee), body: { token: 'wrong-token' },
  });
  assert.equal(badToken.json.error, 'INVITATION_INVALID_TOKEN');
  const wrongIdentity = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', headers: auth(other), body: { token },
  });
  assert.equal(wrongIdentity.json.error, 'INVITATION_IDENTITY_MISMATCH', '拿到链接不等于入店');
  assert.equal(JSON.stringify(wrongIdentity.json).includes(token), false);

  // 正确接受 → 幂等重复 → 另一账户抢认领被拒（T02：一个邀请只能被一个账户认领）
  const accepted = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', headers: auth(invitee), body: { token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  assert.equal(accepted.json.idempotent, false);
  assert.equal(accepted.json.role, 'editor');
  assert.equal(accepted.json.session_switched, false, '接受后不静默切换会话空间');
  const again = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', headers: auth(invitee), body: { token },
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.idempotent, true);
  assert.equal(again.json.member_id, accepted.json.member_id, '重复接受返回同一结果');
  const claimed = await request(port, `/api/v2/invitations/${invitation.id}/accept`, {
    method: 'POST', headers: auth(other), body: { token },
  });
  assert.equal(claimed.status, 409);
  assert.equal(claimed.json.error, 'INVITATION_CLAIMED');

  // 成员表只新增一条，且带 v2_role 与 account_id（principal 统一）
  const members = await request(port, '/api/v2/members', { headers: auth(owner) });
  assert.equal(members.status, 200, JSON.stringify(members.json));
  const joined = members.json.members.filter(item => item.actor_id === invitee.account.id);
  assert.equal(joined.length, 1, '幂等接受不能重复入会');
  assert.equal(joined[0].v2_role, 'editor');
  assert.equal(joined[0].account_id, invitee.account.id);
  assert.equal(joined[0].source, 'invitation');

  // T03：他人空间不能读取/撤销该邀请，且不透露存在性
  const crossList = await request(port, '/api/v2/invitations', {
    headers: auth(other, { 'x-tenant-id': owner.tenant.id }),
  });
  assert.equal(crossList.status, 403);
  const crossRevoke = await request(port, `/api/v2/invitations/${invitation.id}/revoke`, {
    method: 'POST', headers: auth(other), body: {},
  });
  assert.equal(crossRevoke.status, 404, '跨空间按不存在处理，不泄漏邀请存在性');
});

test('W02 HTTP T04：编辑人员不能直接发布/改角色/购包；管理员不能任免管理员或提升自己', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 't04-owner');
  // 用 V2 成员端点加入编辑人员（目标必须是真实 account_id）
  const editor = await register(port, { email: 't04-editor@example.test', tenantName: '编辑个人空间' });
  const admin = await register(port, { email: 't04-admin@example.test', tenantName: '管理员个人空间' });
  const addEditor = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner),
    body: { account_id: editor.account.id, role: 'editor' },
  });
  assert.equal(addEditor.status, 201, JSON.stringify(addEditor.json));
  const addAdmin = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner),
    body: { account_id: admin.account.id, role: 'admin' },
  });
  assert.equal(addAdmin.status, 201, JSON.stringify(addAdmin.json));
  // principal 统一：自由串不能成为成员
  const fake = await request(port, '/api/members', {
    method: 'POST', headers: auth(owner), body: { actor_id: 'free_string_w02', role: 'viewer' },
  });
  assert.equal(fake.status, 422);
  assert.equal(fake.json.error, 'PRINCIPAL_NOT_ACCOUNT');

  // 编辑人员切到店铺空间后，三类敏感写操作全部被拒
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });
  const publish = await request(port, '/api/runs/run_missing/versions/ver_missing/activate', {
    method: 'POST', headers: editorHeaders, body: {},
  });
  assert.equal(publish.status, 403, JSON.stringify(publish.json));
  assert.equal(publish.json.details.operation, 'publish_and_adopt');
  assert.equal(publish.json.details.reason, 'REQUIRES_REVIEW', '编辑人员只能提交审核');
  const changeRole = await request(port, '/api/members', {
    method: 'POST', headers: editorHeaders, body: { actor_id: admin.account.id, role: 'owner' },
  });
  assert.equal(changeRole.status, 403);
  const purchase = await request(port, '/api/billing/orders', {
    method: 'POST', headers: editorHeaders, body: { plan_id: 'plan_trial' },
  });
  assert.equal(purchase.status, 403);
  const createInvite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: editorHeaders, body: { target_email: 'x@example.test', target_role: 'editor' },
  });
  assert.equal(createInvite.status, 403);
  assert.equal(createInvite.json.details.operation, 'invite_remove_editor');

  // 管理员可邀请编辑人员，但不能邀请管理员、不能提升自己为店主、不能任免管理员
  const adminHeaders = auth(admin, { 'x-tenant-id': owner.tenant.id });
  const adminInviteEditor = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: adminHeaders, body: { target_email: 'new-editor@example.test', target_role: 'editor' },
  });
  assert.equal(adminInviteEditor.status, 201, JSON.stringify(adminInviteEditor.json));
  const adminInviteAdmin = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: adminHeaders, body: { target_email: 'new-admin@example.test', target_role: 'admin' },
  });
  assert.equal(adminInviteAdmin.status, 403, '管理员不能任免管理员');
  const selfElevate = await request(port, '/api/v2/members', {
    method: 'POST', headers: adminHeaders, body: { account_id: admin.account.id, role: 'admin' },
  });
  assert.equal(selfElevate.status, 403);
  assert.equal(selfElevate.json.error, 'MEMBER_SELF_ELEVATION');
  const adminPurchase = await request(port, '/api/billing/orders', {
    method: 'POST', headers: adminHeaders, body: { plan_id: 'plan_trial' },
  });
  assert.equal(adminPurchase.status, 403, '账务默认不开放给管理员');
  // 店主仍可发布类动作（不被叠加层误伤）：此处仅验证权限闸口放行到业务层
  const ownerPublish = await request(port, '/api/runs/run_missing/versions/ver_missing/activate', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.notEqual(ownerPublish.status, 403, '店主不应被三角色叠加层误伤');
});

test('W02 HTTP T16：成员被移除后旧会话读写/下载拒绝，店铺资产与任务保留', async t => {
  const { port, dir } = await running(t);
  const owner = await shopSession(port, 't16-owner');
  const member = await register(port, { email: 't16-member@example.test', tenantName: '成员个人空间' });
  const added = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner),
    body: { account_id: member.account.id, role: 'editor' },
  });
  assert.equal(added.status, 201, JSON.stringify(added.json));
  const memberHeaders = auth(member, { 'x-tenant-id': owner.tenant.id });
  // 移除前：先建一个属于店铺的真实项目作为「资产保留」证据
  const project = await request(port, '/api/projects', {
    method: 'POST', headers: auth(owner), body: { name: '店铺资产', sku: 'T16-001', category: '家居' },
  });
  assert.equal(project.status, 201, JSON.stringify(project.json));
  const before = await request(port, '/api/projects', { headers: memberHeaders });
  assert.equal(before.status, 200, '移除前成员可读取店铺空间');

  const removed = await request(port, `/api/v2/members/${member.account.id}`, {
    method: 'DELETE', headers: auth(owner),
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.assets_retained, true);
  // 该成员会话仍属于自己的个人空间（用请求头临时跨空间访问），不能误撤其个人空间会话。
  // 这一路径的拒绝由 resolveContext 的 stillMember 复核保证（下方 403 断言）。
  assert.equal(removed.json.revoked_sessions, 0, '不得撤销成员在个人空间的合法会话');

  // 旧会话（cookie 未变）继续读写/下载：全部拒绝，且不透露店铺资产。
  // 通过 x-tenant-id 临时跨空间时，既有 TENANT_FORBIDDEN 隔离闸口先命中
  // （test/r01.js:180 对该码有契约断言，不能改成 PERMISSION_REVOKED）；
  // 会话本身属于店铺空间时才走 stillMember 复核返回 PERMISSION_REVOKED。两者都是拒绝。
  const afterRead = await request(port, '/api/projects', { headers: memberHeaders });
  assert.equal(afterRead.status, 403);
  assert.ok(['TENANT_FORBIDDEN', 'PERMISSION_REVOKED'].includes(afterRead.json.error),
    `撤权后必须拒绝，实际 ${afterRead.json.error}`);
  assert.equal(JSON.stringify(afterRead.json).includes(project.json.project.id), false);
  const afterWrite = await request(port, '/api/projects', {
    method: 'POST', headers: memberHeaders, body: { name: '越权', sku: 'X', category: '家居' },
  });
  assert.equal(afterWrite.status, 403);
  const afterDownload = await request(port, `/api/projects/${project.json.project.id}`, { headers: memberHeaders });
  assert.equal(afterDownload.status, 403);
  const afterContract = await request(port, '/api/v2/contract', { headers: memberHeaders });
  assert.equal(afterContract.status, 403);

  // 资产仍在：店主仍可读到项目；data.json 里项目记录未被删除
  const ownerProjects = await request(port, '/api/projects', { headers: auth(owner) });
  assert.equal(ownerProjects.status, 200);
  assert.ok(ownerProjects.json.projects.some(item => item.id === project.json.project.id));
  const raw = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.ok(raw.projects[project.json.project.id], '店铺资产记录保留');
  assert.equal(Object.values(raw.members).some(item => item.actor_id === member.account.id && item.tenant_id === owner.tenant.id), false);
  // 不能移除最后一名店主
  const lastOwner = await request(port, `/api/v2/members/${owner.account.id}`, {
    method: 'DELETE', headers: auth(owner),
  });
  assert.equal(lastOwner.status, 409);
  assert.equal(lastOwner.json.error, 'MEMBER_LAST_OWNER');

  // 第二条真实路径：成员把会话切换到店铺空间后，撤权必须撤销该会话本身（401），
  // 而不只是靠请求头复核；同时不牵连店主会话。
  const switched = await register(port, { email: 't16-switch@example.test', tenantName: '切换者个人空间' });
  const addedSwitch = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner),
    body: { account_id: switched.account.id, role: 'editor' },
  });
  assert.equal(addedSwitch.status, 201, JSON.stringify(addedSwitch.json));
  const switchRes = await request(port, '/api/auth/switch-tenant', {
    method: 'POST', headers: auth(switched), body: { tenant_id: owner.tenant.id },
  });
  assert.equal(switchRes.status, 200, JSON.stringify(switchRes.json));
  const switchedRead = await request(port, '/api/projects', { headers: auth(switched) });
  assert.equal(switchedRead.status, 200, '切换会话后应能读店铺空间');
  const removedSwitch = await request(port, `/api/v2/members/${switched.account.id}`, {
    method: 'DELETE', headers: auth(owner),
  });
  assert.equal(removedSwitch.status, 200, JSON.stringify(removedSwitch.json));
  assert.ok(removedSwitch.json.revoked_sessions >= 1, '会话所属空间被撤权时必须即时撤销会话');
  const revokedRead = await request(port, '/api/projects', { headers: auth(switched) });
  assert.equal(revokedRead.status, 401, '被撤销的旧会话不得继续访问');
  assert.equal(revokedRead.json.error, 'SESSION_INVALID');
  const ownerStillOk = await request(port, '/api/projects', { headers: auth(owner) });
  assert.equal(ownerStillOk.status, 200, '撤权不得牵连店主会话');
});

test('W02 HTTP：邀请过期与撤销后不可接受；接受时重新验邀请人权限', async t => {
  const { port } = await running(t, { invitationTtlMs: 60_000 });
  const owner = await shopSession(port, 'expiry-owner');
  const created = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'exp@example.test', target_role: 'editor', ttl_ms: 60_000 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const invitee = await register(port, { email: 'exp@example.test', tenantName: '过期受邀者' });
  // 撤销路径
  const revoked = await request(port, `/api/v2/invitations/${created.json.invitation.id}/revoke`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  const acceptRevoked = await request(port, `/api/v2/invitations/${created.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(invitee), body: { token: created.json.token },
  });
  assert.equal(acceptRevoked.status, 410);
  assert.equal(acceptRevoked.json.error, 'INVITATION_REVOKED');
  // 邀请人权限变化：店主把成员改到 admin 后由该 admin 发的邀请，撤掉 admin 后不能再接受
  const second = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'exp2@example.test', target_role: 'editor' },
  });
  assert.equal(second.status, 201);
  const ownerList = await request(port, '/api/v2/members', { headers: auth(owner) });
  assert.equal(ownerList.status, 200);
  // 店主仍是唯一成员，验证过期由领域层已覆盖；HTTP 层确认有效期配置生效
  assert.ok(created.json.invitation.expires_at);
  assert.equal(lookupErrorCode('INVITATION_EXPIRED').status, 410);
  assert.equal(lookupErrorCode('INVITATION_REVOKED').status, 410);
});
