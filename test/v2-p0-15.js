/**
 * V2.0 W15 / P0-10 切片验收：R12「成员/账单权益」页面（02-PRD R12 第 8 行）。
 *
 * 性质：确定性结构测试（静态资源、页面区块、契约状态）+ 本地 HTTP 集成
 * （临时数据目录、沙盒账本与模拟支付口径，不产生真实费用、不触碰生产数据）。
 *
 * 本文件验证「页面依赖的服务端契约」与「页面自身不含伪造/不安全写法」，
 * 浏览器渲染与键盘可达性由仓库外真实 Chrome 走查补证（VALIDATION 记录），
 * 不把本文件的通过当成界面验收通过。
 *
 * 与 test/r01.js–r12.js 的区别：那些是 V1.0 商业化编号，与 V2.0 PRD R 编号同名不同义。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, STATIC_FILES } from '../src/server.mjs';
import { continuityContract } from '../src/v2/continuity.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ---------- 结构与契约 ----------

test('W15 页面结构：v2-members.js 已登记且存在；R12 必备区块齐全；不落盘凭证、不拼 innerHTML', async () => {
  assert.ok(STATIC_FILES.includes('v2-members.js'), '/readyz 白名单必须登记 v2-members.js，否则 503');
  const script = await readFile(path.join(ROOT, 'frontend', 'v2-members.js'), 'utf8');
  const html = await readFile(path.join(ROOT, 'frontend', 'v2.html'), 'utf8');

  // R12 第 8 行：邀请、角色、周期、三类余额、流水 —— 每个都必须在页面上有真实容器。
  for (const id of [
    'panel-members', 'mem-members-body', 'mem-invites-body', 'mem-transfers-body',
    'mem-balances', 'mem-entitlements', 'mem-policy', 'mem-entries-body',
    'mem-invite-token', 'mem-transfer-token', 'mem-tx-id', 'mem-tx-token',
    'mem-tenant-select', 'mem-upgrade-confirm',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `页面缺少区块 #${id}`);
  }
  assert.ok(html.includes('data-panel="members"'), '导航必须提供成员与账单权益入口');
  assert.ok(/<section class="panel" id="panel-members" aria-labelledby="h-members">/.test(html));

  // 凭证只在响应中出现一次：脚本不得把凭证写入浏览器持久存储或草稿。
  // 注意：只匹配真实调用（带 . 或 [），文件头注释里说明「不写入 localStorage」不算违规。
  assert.equal(/localStorage\s*[.[]/.test(script), false, '成员页不得写 localStorage');
  assert.equal(/sessionStorage\s*[.[]/.test(script), false, '成员页不得把凭证或数据写入 sessionStorage');
  assert.equal(script.includes('innerHTML'), false, '一律用 textContent 渲染服务端数据');
  assert.equal(script.includes('v2ConsolePutDraft'), false, '凭证不得经草稿接口落盘');
});

test('W15 契约：R12 成员/账单权益标记为已实现；内容编辑仍延期；P0 出口仍不可达', () => {
  const contract = continuityContract();
  assert.equal(contract.pages.length, 8, 'R12 仍是八个页面，不因实现一个页面而删减');
  const members = contract.pages.find(page => page.id === 'members_billing');
  assert.equal(members.status, 'implemented', '成员/账单权益页已实现，不得继续标为只读切片');
  assert.equal(members.phase, 'P0');
  const deferred = contract.pages.filter(page => page.status === 'deferred');
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].id, 'content_editor', 'P1 内容详情/编辑仍延期');
  assert.equal(contract.p0_exit_reachable, false, '出口不可达，如实标注');
  assert.match(contract.note, /成员\/账单权益/);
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

async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w15-'));
  const app = createApp({ port: 0, storeDir: dir, demoMode: false });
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
  return { token: cookieOf(res), csrf: res.json.csrf_token, account: res.json.account, tenant: res.json.tenant, email };
}

const auth = (session, extra = {}) => ({
  Cookie: `qtb_session=${session.token}`,
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

async function shopSession(port, label) {
  const session = await register(port, { email: `${label}@example.test`, tenantName: `${label} 空间` });
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(session), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  assert.equal(upgraded.json.workspace_type, 'shop');
  return session;
}

async function inviteAndAccept(port, owner, target, role) {
  const created = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner), body: { target_email: target.email, target_role: role },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const accepted = await request(port, `/api/v2/invitations/${created.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(target), body: { token: created.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  return created.json;
}

test('W15 HTTP 店主视图：成员/邀请/余额/流水可读；邀请凭证只出现一次且不泄漏', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 'w15-owner');
  const editor = await register(port, { email: 'w15-editor@example.test', tenantName: 'editor 空间' });

  const invitation = await inviteAndAccept(port, owner, editor, 'editor');

  const members = await request(port, '/api/v2/members', { headers: auth(owner) });
  assert.equal(members.status, 200, JSON.stringify(members.json));
  const roles = members.json.members.map(row => row.v2_role).sort();
  assert.deepEqual(roles, ['editor', 'shop_owner'], '成员列表必须反映真实角色，不补造成员');

  const list = await request(port, '/api/v2/invitations', { headers: auth(owner) });
  assert.equal(list.status, 200);
  const row = list.json.invitations.find(item => item.id === invitation.invitation.id);
  assert.ok(row, '被接受的邀请必须仍可在列表追溯');
  assert.equal(row.effective_status, 'accepted');
  assert.equal(Object.hasOwn(row, 'token'), false, '列表不得返回明文凭证');
  assert.equal(Object.hasOwn(row, 'token_hash'), false, '列表不得返回凭证哈希');

  // 再建一个邀请并撤销：验证「失效」态是服务端事实，而不是界面猜测。
  const second = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner), body: { target_email: 'w15-pending@example.test', target_role: 'editor' },
  });
  assert.equal(second.status, 201);
  assert.equal(typeof second.json.token, 'string');
  assert.ok(second.json.token.length >= 32, '凭证需足够熵');
  const revoked = await request(port, `/api/v2/invitations/${second.json.invitation.id}/revoke`, {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  const afterRevoke = await request(port, '/api/v2/invitations', { headers: auth(owner) });
  assert.equal(afterRevoke.json.invitations.find(item => item.id === second.json.invitation.id).effective_status, 'revoked');

  const balance = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(balance.status, 200);
  assert.deepEqual(balance.json.units, ['creation_point', 'hd_download'], '双单位分账，不合并求和');
  assert.equal(balance.json.balances.creation_point.testing, true, '沙盒口径必须如实标注');

  const entries = await request(port, '/api/v2/ledger/entries', { headers: auth(owner) });
  assert.equal(entries.status, 200);
  assert.ok(Array.isArray(entries.json.entries));

  const policy = await request(port, '/api/v2/subscription/policy', { headers: auth(owner) });
  assert.equal(policy.status, 200);
  assert.equal(policy.json.testing, true);
  assert.ok(policy.json.allowed_operations.length > 0);
  assert.ok(policy.json.denied_operations.length > 0);
});

test('W15 HTTP 权限矩阵：编辑不能邀请/改角色；管理员不能邀请管理员、不能转让；店外账户拒绝', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 'w15-owner2');
  const admin = await register(port, { email: 'w15-admin@example.test', tenantName: 'admin 空间' });
  const editor = await register(port, { email: 'w15-editor2@example.test', tenantName: 'editor2 空间' });
  const outsider = await register(port, { email: 'w15-outsider@example.test', tenantName: 'outsider 空间' });

  await inviteAndAccept(port, owner, admin, 'admin');
  await inviteAndAccept(port, owner, editor, 'editor');

  // 编辑人员：可读成员，但不能邀请、不能改角色。
  const editorMembers = await request(port, '/api/v2/members', {
    headers: auth(editor, { 'x-tenant-id': owner.tenant.id }),
  });
  assert.equal(editorMembers.status, 200, JSON.stringify(editorMembers.json));
  const editorInvite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(editor, { 'x-tenant-id': owner.tenant.id }),
    body: { target_email: 'x@example.test', target_role: 'editor' },
  });
  assert.equal(editorInvite.status, 403, JSON.stringify(editorInvite.json));
  assert.equal(editorInvite.json.details.operation, 'invite_remove_editor');
  const editorMemberChange = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(editor, { 'x-tenant-id': owner.tenant.id }),
    body: { account_id: admin.account.id, role: 'editor' },
  });
  assert.equal(editorMemberChange.status, 403, JSON.stringify(editorMemberChange.json));

  // 管理员：可邀请编辑，但「邀请管理员＝任免管理员」只有店主可做。
  const adminInviteEditor = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(admin, { 'x-tenant-id': owner.tenant.id }),
    body: { target_email: 'w15-ok@example.test', target_role: 'editor' },
  });
  assert.equal(adminInviteEditor.status, 201, JSON.stringify(adminInviteEditor.json));
  const adminInviteAdmin = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(admin, { 'x-tenant-id': owner.tenant.id }),
    body: { target_email: 'w15-no@example.test', target_role: 'admin' },
  });
  assert.equal(adminInviteAdmin.status, 403, JSON.stringify(adminInviteAdmin.json));
  assert.equal(adminInviteAdmin.json.code, 'INVITATION_FORBIDDEN');

  // 管理员不能转让店主（页面按矩阵禁用，服务端仍必须拒绝）。
  const adminTransfer = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(admin, { 'x-tenant-id': owner.tenant.id }),
    body: { target_account_id: editor.account.id },
  });
  assert.equal(adminTransfer.status, 403, JSON.stringify(adminTransfer.json));
  assert.equal(adminTransfer.json.details.operation, 'manage_admins_transfer');

  // 店外账户不能通过请求头读取他店成员。
  const cross = await request(port, '/api/v2/members', {
    headers: auth(outsider, { 'x-tenant-id': owner.tenant.id }),
  });
  assert.equal(cross.status, 403, JSON.stringify(cross.json));
  assert.equal(cross.json.code, 'TENANT_FORBIDDEN');
});

test('W15 HTTP 空间切换：成员切到店铺后可读成员；个人空间不开放邀请', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 'w15-owner3');
  const admin = await register(port, { email: 'w15-admin2@example.test', tenantName: 'admin2 空间' });
  await inviteAndAccept(port, owner, admin, 'admin');

  const tenants = await request(port, '/api/auth/tenants', { headers: auth(admin) });
  assert.equal(tenants.status, 200);
  assert.equal(tenants.json.tenants.length, 2, '个人空间 + 受邀店铺');
  const shopTenant = tenants.json.tenants.find(item => item.tenant_id === owner.tenant.id);
  // /api/auth/tenants 返回 legacy 四角色兼容值（admin 对应 reviewer），
  // 三角色口径以切换后 /api/v2/workspace 的 v2_role 为准（不把两套角色名混为一谈）。
  assert.equal(shopTenant.role, 'reviewer');

  const switched = await request(port, '/api/auth/switch-tenant', {
    method: 'POST', headers: auth(admin), body: { tenant_id: owner.tenant.id },
  });
  assert.equal(switched.status, 200, JSON.stringify(switched.json));
  assert.equal(switched.json.tenant.id, owner.tenant.id);
  const session2 = { token: admin.token, csrf: switched.json.csrf_token };
  const wsInShop = await request(port, '/api/v2/workspace', { headers: auth(session2) });
  assert.equal(wsInShop.json.v2_role, 'admin', '切到店铺后三角色口径应为管理员');
  const membersInShop = await request(port, '/api/v2/members', { headers: auth(session2) });
  assert.equal(membersInShop.status, 200, JSON.stringify(membersInShop.json));
  assert.equal(membersInShop.json.members.length, 2);

  const back = await request(port, '/api/auth/switch-tenant', {
    method: 'POST', headers: auth(session2), body: { tenant_id: admin.tenant.id },
  });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  const personalSession = { token: admin.token, csrf: back.json.csrf_token };
  const workspace = await request(port, '/api/v2/workspace', { headers: auth(personalSession) });
  assert.equal(workspace.json.workspace_type, 'personal');
  assert.equal(workspace.json.invitation_open, false);
  const personalInvite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(personalSession),
    body: { target_email: 'someone@example.test', target_role: 'editor' },
  });
  assert.equal(personalInvite.status, 409, JSON.stringify(personalInvite.json));
  assert.equal(personalInvite.json.code, 'WORKSPACE_NOT_SHOP', '个人空间只有本人，不开放邀请');
});

test('W15 HTTP 账单与转让视图：额度发放进入余额与流水；转让视图不含凭证哈希', async t => {
  const { port, dir } = await running(t);
  const owner = await shopSession(port, 'w15-owner4');
  const admin = await register(port, { email: 'w15-admin3@example.test', tenantName: 'admin3 空间' });
  await inviteAndAccept(port, owner, admin, 'admin');

  const granted = await request(port, '/api/v2/ledger/grant', {
    method: 'POST', headers: auth(owner),
    body: { unit: 'creation_point', amount: 5, operation_key: 'w15-page-check' },
  });
  assert.equal(granted.status, 201, JSON.stringify(granted.json));
  assert.equal(granted.json.testing, true, '发放是内部演示额度，不代表真实权益');
  const balance = await request(port, '/api/v2/ledger/balance', { headers: auth(owner) });
  assert.equal(balance.json.balances.creation_point.available, 5);
  const entries = await request(port, '/api/v2/ledger/entries?unit=creation_point', { headers: auth(owner) });
  const grantEntry = entries.json.entries.find(item => item.type === 'grant');
  assert.ok(grantEntry, '发放必须出现在 append-only 流水里');
  assert.equal(grantEntry.amount, 5);

  const entitlements = await request(port, '/api/v2/subscription/entitlements', { headers: auth(owner) });
  assert.equal(entitlements.status, 200);
  assert.ok(Array.isArray(entitlements.json.entitlements), '未购买时应为空数组，不虚构权益');

  const started = await request(port, '/api/v2/workspace/owner-transfer', {
    method: 'POST', headers: auth(owner), body: { target_account_id: admin.account.id },
  });
  assert.equal(started.status, 201, JSON.stringify(started.json));
  const list = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(owner) });
  const view = list.json.transfers.find(item => item.id === started.json.transfer.id);
  assert.ok(view, '发起后必须能在列表追溯');
  assert.equal(view.effective_status, 'pending');
  assert.equal(Object.hasOwn(view, 'token_hash'), false, '视图不得回显凭证哈希');
  assert.equal(Object.hasOwn(view, 'token'), false, '视图不得回显明文凭证');

  const stored = await readFile(path.join(dir, 'data.json'), 'utf8');
  assert.equal(stored.includes(started.json.token), false, '落盘不得出现明文转让凭证');
});
