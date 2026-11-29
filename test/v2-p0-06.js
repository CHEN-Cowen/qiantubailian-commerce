/**
 * W06 / P0-06 验收：游客会话、注册认领迁移、清理互斥（R01 / T01 / T02）。
 *
 * 全部为本地临时数据目录 + 真实 HTTP + 真实代码行为（模拟凭证/限额/clock），无真实模型、
 * 无真实上传、无真实支付、无生产迁移。V04 未冻结，限额一律由测试注入并标 testing。
 * 约定：游客明文凭证走 X-Guest-Token 头；认领/清理需已登录会话（Cookie + CSRF）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import { ERROR_CATALOG, GUEST_ERROR_CATALOG, lookupErrorCode } from '../src/v2/error-contract.mjs';
import {
  GUEST_TABLES, makeGuestSession, resolveGuestByToken, assertGuestWritable,
  addGuestItem, listGuestItems, guestMigrationManifest, planGuestClaim,
  applyMigration, runGuestCleanup, getMigration, presentGuestSession, normalizeGuestLimits,
} from '../src/v2/guest-session.mjs';

const LIMITS = { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 };
const T0 = Date.parse('2026-11-29T04:00:00.000Z');
const T_EXPIRED = T0 + 3600_001;
const HASH_A = 'a'.repeat(64);
const mk = () => ({ v2_guest_sessions: {}, v2_guest_items: {}, v2_guest_migrations: {} });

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

async function running(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w06-'));
  let now = T0;
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    guestLimits: options.guestLimits ?? LIMITS,
  });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir, advance: ms => { now += ms; }, clock };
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
const gh = (token, extra = {}) => ({ 'X-Guest-Token': token, ...extra });

async function createGuest(port) {
  const res = await request(port, '/api/v2/guest/sessions', { method: 'POST', body: {} });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(res.json.testing, true);
  return res.json;
}
async function addItem(port, guest, kind, payload = {}, sha256 = null) {
  return request(port, `/api/v2/guest/sessions/${guest.guest_id}/items`, {
    method: 'POST', headers: gh(guest.token),
    body: { kind, payload, ...(sha256 ? { sha256 } : {}) },
  });
}
const claimBody = (guest, extra = {}) => ({ guest_id: guest.guest_id, ...extra });

// ---------------------------------------------------------------- 领域层

test('W06 领域：3 张新表缺表补齐不 bump schema、错误码分表且 R10 十三码不变', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w06-store-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dir });
  await store.init();
  const raw = await store.read(data => structuredClone(data));
  for (const table of GUEST_TABLES) assert.ok(Object.hasOwn(raw, table), `missing ${table}`);
  assert.equal(raw.schema_version, 1);
  assert.equal(Object.keys(ERROR_CATALOG).length, 13);
  assert.equal(Object.keys(GUEST_ERROR_CATALOG).length, 19);
  assert.equal(lookupErrorCode('GUEST_CREDENTIAL_REQUIRED').status, 401);
  assert.equal(lookupErrorCode('GUEST_ALREADY_CLAIMED').status, 409);
  assert.equal(lookupErrorCode('GUEST_MIGRATION_AWAITING_TASKS').status, 409);
  assert.equal(normalizeGuestLimits({}).code, 'GUEST_LIMITS_INVALID');
  assert.equal(normalizeGuestLimits({ ttlMs: 1000, maxItems: 1, maxCalls: 1 }).limits.testing, true);
});

test('W06 领域：凭证只存哈希、ID 不能当凭证、演示与真实分开、脱敏视图', () => {
  const d = mk();
  const made = makeGuestSession(d, { limits: LIMITS, at: T0 });
  assert.equal(made.ok, true);
  const { guest_id: gid, token } = made;
  assert.equal(token.length, 64);
  assert.equal(d.v2_guest_sessions[gid].token_hash.length, 64);
  assert.ok(!JSON.stringify(d).includes(token), '明文凭证不得落盘');
  assert.equal(presentGuestSession(d.v2_guest_sessions[gid]).token_hash, undefined);
  assert.equal(resolveGuestByToken(d, gid, '', T0).code, 'GUEST_CREDENTIAL_REQUIRED');
  assert.equal(resolveGuestByToken(d, gid, gid, T0).code, 'GUEST_CREDENTIAL_INVALID'); // 用 ID 冒充凭证
  assert.equal(resolveGuestByToken(d, gid, 'x'.repeat(64), T0).code, 'GUEST_CREDENTIAL_INVALID');
  assert.equal(resolveGuestByToken(d, 'gst_missing', token, T0).code, 'GUEST_SESSION_NOT_FOUND');
  assert.equal(resolveGuestByToken(d, gid, token, T0).ok, true);
  assert.equal(makeGuestSession(mk(), { limits: LIMITS, at: T0, source: 'demo' }).code, 'GUEST_DEMO_SEPARATION');
});

test('W06 领域：刷新恢复、跨会话隔离、条目类型/限额/哈希校验', () => {
  const d = mk();
  const a = makeGuestSession(d, { limits: LIMITS, at: T0 });
  const b = makeGuestSession(d, { limits: LIMITS, at: T0 });
  assert.equal(addGuestItem(d, { guestId: a.guest_id, token: a.token, kind: 'product', payload: { name: 'A' }, sha256Hex: HASH_A, at: T0 }).ok, true);
  assert.equal(addGuestItem(d, { guestId: a.guest_id, token: a.token, kind: 'fact', payload: { material: '棉' }, at: T0 }).ok, true);
  assert.equal(addGuestItem(d, { guestId: a.guest_id, token: a.token, kind: 'bogus', at: T0 }).code, 'GUEST_ITEM_KIND_INVALID');
  assert.equal(addGuestItem(d, { guestId: a.guest_id, token: a.token, kind: 'asset', sha256Hex: 'xyz', at: T0 }).code, 'GUEST_FILE_HASH_MISMATCH');
  assert.equal(addGuestItem(d, { guestId: b.guest_id, token: a.token, kind: 'product', at: T0 }).code, 'GUEST_CREDENTIAL_INVALID');
  assert.equal(listGuestItems(d, a.guest_id, a.token, T0).count, 2);
  assert.equal(listGuestItems(d, b.guest_id, b.token, T0).count, 0, '跨会话不可见');

  const tight = mk();
  const tm = makeGuestSession(tight, { limits: { ttlMs: 1000, maxItems: 1, maxCalls: 5 }, at: T0 });
  assert.equal(addGuestItem(tight, { guestId: tm.guest_id, token: tm.token, kind: 'product', at: T0 }).ok, true);
  assert.equal(addGuestItem(tight, { guestId: tm.guest_id, token: tm.token, kind: 'asset', at: T0 }).code, 'GUEST_ITEM_LIMIT_REACHED');
  const calls = mk();
  const cm = makeGuestSession(calls, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 1 }, at: T0 });
  assert.equal(assertGuestWritable(calls, cm.guest_id, cm.token, T0, { consumeCall: true }).ok, true);
  assert.equal(assertGuestWritable(calls, cm.guest_id, cm.token, T0, { consumeCall: true }).code, 'GUEST_CALL_LIMIT_REACHED');
});

test('W06 领域：迁移清单默认个人空间、文件哈希与运行任务可追踪', () => {
  const d = mk();
  const g = makeGuestSession(d, { limits: LIMITS, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'product', sha256Hex: HASH_A, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'task', payload: { state: 'running' }, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'result', at: T0 });
  const manifest = guestMigrationManifest(d, g.guest_id, g.token, T0);
  assert.equal(manifest.ok, true);
  assert.equal(manifest.default_target, 'personal', 'A03 默认个人空间');
  assert.equal(manifest.item_count, 3);
  assert.deepEqual(manifest.file_hashes, [HASH_A]);
  assert.equal(manifest.running_task_ids.length, 1);
  assert.equal(manifest.items.filter(item => item.has_private_file).length, 0);
});

test('W06 领域/T02：双账户抢认领恰一成功、同账户幂等重放、锁定后冻结新提交', () => {
  const d = mk();
  const g = makeGuestSession(d, { limits: LIMITS, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'product', at: T0 });
  const first = planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', claimKey: 'k1', at: T0 });
  assert.equal(first.ok, true);
  assert.equal(first.idempotent, false);
  const replay = planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', claimKey: 'k1', at: T0 });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.migration.migration_id, first.migration.migration_id, '重复请求返回同一迁移结果');
  assert.equal(planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_b', tenantId: 'ten_b', at: T0 }).code, 'GUEST_ALREADY_CLAIMED');
  assert.equal(assertGuestWritable(d, g.guest_id, g.token, T0).code, 'GUEST_SESSION_LOCKED');
});

test('W06 领域/T01：断点续跑不重复商品、ID 映射闭合、哈希一致、权益只发一次', () => {
  const d = mk();
  const g = makeGuestSession(d, { limits: LIMITS, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'product', sha256Hex: HASH_A, at: T0 });
  addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'fact', payload: { material: '棉' }, at: T0 });
  const claim = planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', at: T0 });
  const applied = applyMigration(d, { migrationId: claim.migration.migration_id, at: T0 });
  assert.equal(applied.mapped_count, 2);
  const migration = getMigration(d, claim.migration.migration_id);
  assert.equal(Object.keys(migration.id_map).length, 2, 'ID 映射闭合');
  assert.deepEqual(migration.file_hashes, [HASH_A], '文件哈希一致');
  assert.equal(migration.copied.length, 2);
  assert.equal(migration.grants_issued, true);
  assert.equal(migration.status, 'succeeded');
  assert.equal(d.v2_guest_sessions[g.guest_id].status, 'claimed');
  // 断点重复迁移：不新增映射、不重复商品、不重复发权益
  const again = applyMigration(d, { migrationId: claim.migration.migration_id, at: T0 });
  assert.equal(again.idempotent, true);
  assert.equal(Object.keys(getMigration(d, claim.migration.migration_id).id_map).length, 2);
  assert.equal(getMigration(d, claim.migration.migration_id).copied.length, 2);
  assert.equal(guestMigrationManifest(d, g.guest_id, g.token, T0).items.every(item => item.migrated_item_id), true);
});

test('W06 领域：运行中任务暂缓迁移、终态后续跑、不把任务转入无归属状态', () => {
  const d = mk();
  const g = makeGuestSession(d, { limits: LIMITS, at: T0 });
  const task = addGuestItem(d, { guestId: g.guest_id, token: g.token, kind: 'task', payload: { state: 'running' }, at: T0 });
  const claim = planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', at: T0 });
  assert.equal(claim.migration.status, 'awaiting_tasks');
  assert.equal(claim.migration.new_submissions_frozen, true);
  const deferred = applyMigration(d, { migrationId: claim.migration.migration_id, at: T0 });
  assert.equal(deferred.code, 'GUEST_MIGRATION_AWAITING_TASKS');
  assert.equal(d.v2_guest_sessions[g.guest_id].status, 'locked', '任务仍归属原会话，不无主化');
  const resumed = applyMigration(d, {
    migrationId: claim.migration.migration_id, at: T0,
    taskStates: { [task.item.item_id]: 'succeeded' },
  });
  assert.equal(resumed.ok, true);
  assert.equal(getMigration(d, claim.migration.migration_id).status, 'succeeded');
  assert.equal(d.v2_guest_sessions[g.guest_id].status, 'claimed');
});

test('W06 领域：清理两阶段、迁移中/运行任务延期、已迁移资产不随清理删除', () => {
  // 过期禁止新生产 + 首次清理只进入待办
  const d1 = mk();
  const g1 = makeGuestSession(d1, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  addGuestItem(d1, { guestId: g1.guest_id, token: g1.token, kind: 'product', at: T0 });
  assert.equal(assertGuestWritable(d1, g1.guest_id, g1.token, T_EXPIRED, { consumeCall: true }).code, 'GUEST_SESSION_EXPIRED');
  const staged = runGuestCleanup(d1, { at: T_EXPIRED });
  assert.deepEqual(staged.pending, [g1.guest_id]);
  assert.equal(staged.purged.length, 0, '未确认不物理删除');
  assert.equal(Object.keys(d1.v2_guest_items).length, 1);
  const confirmed = runGuestCleanup(d1, { at: T_EXPIRED, confirm: true });
  assert.deepEqual(confirmed.purged, [g1.guest_id]);
  assert.equal(Object.keys(d1.v2_guest_items).length, 0);

  // 迁移中延期清理（不丢数据）
  const d2 = mk();
  const g2 = makeGuestSession(d2, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  addGuestItem(d2, { guestId: g2.guest_id, token: g2.token, kind: 'product', at: T0 });
  const claim2 = planGuestClaim(d2, { guestId: g2.guest_id, token: g2.token, accountId: 'acct_a', tenantId: 'ten_a', at: T0 });
  const defer2 = runGuestCleanup(d2, { at: T_EXPIRED, confirm: true });
  assert.equal(defer2.purged.length, 0);
  assert.equal(defer2.deferred[0].reason, 'migration_in_progress');
  assert.equal(Object.keys(d2.v2_guest_items).length, 1);
  applyMigration(d2, { migrationId: claim2.migration.migration_id, at: T_EXPIRED });
  assert.equal(claim2.migration.claimed_after_expiry === undefined || claim2.migration.claimed_after_expiry === false, true);
  const after2 = runGuestCleanup(d2, { at: T_EXPIRED + 100000, confirm: true });
  assert.equal(after2.purged.length, 0, '已迁移会话不被清理');
  assert.equal(Object.keys(d2.v2_guest_items).length, 1, '已迁移资产保留');

  // 运行任务延期清理
  const d3 = mk();
  const g3 = makeGuestSession(d3, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  addGuestItem(d3, { guestId: g3.guest_id, token: g3.token, kind: 'task', payload: { state: 'running' }, at: T0 });
  const defer3 = runGuestCleanup(d3, { at: T_EXPIRED, confirm: true });
  assert.equal(defer3.purged.length, 0);
  assert.equal(defer3.deferred[0].reason, 'running_task');
  assert.equal(Object.keys(d3.v2_guest_items).length, 1);
});

test('W06 领域/A03：转店铺需显式确认，过期未清理仍可认领，已清理则拒绝', () => {
  const d = mk();
  const g = makeGuestSession(d, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  assert.equal(planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', targetWorkspaceType: 'shop', at: T0 }).code, 'GUEST_SHOP_TRANSFER_REQUIRES_CONFIRM');
  const ok = planGuestClaim(d, { guestId: g.guest_id, token: g.token, accountId: 'acct_a', tenantId: 'ten_a', targetWorkspaceType: 'shop', shopTransferConfirmed: true, at: T0 });
  assert.equal(ok.ok, true);
  assert.equal(ok.migration.target_workspace_type, 'shop');

  const d2 = mk();
  const g2 = makeGuestSession(d2, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  const expired = planGuestClaim(d2, { guestId: g2.guest_id, token: g2.token, accountId: 'acct_a', tenantId: 'ten_a', at: T_EXPIRED });
  assert.equal(expired.ok, true);
  assert.equal(expired.migration.claimed_after_expiry, true);
  applyMigration(d2, { migrationId: expired.migration.migration_id, at: T_EXPIRED });
  const d3 = mk();
  const g3 = makeGuestSession(d3, { limits: { ttlMs: 1000, maxItems: 10, maxCalls: 10 }, at: T0 });
  runGuestCleanup(d3, { at: T_EXPIRED, confirm: true });
  assert.equal(planGuestClaim(d3, { guestId: g3.guest_id, token: g3.token, accountId: 'acct_a', tenantId: 'ten_a', at: T_EXPIRED }).code, 'GUEST_SESSION_PURGED');
});

// ---------------------------------------------------------------- HTTP 层

test('W06 HTTP：未登录创建会话、凭证恢复、明文凭证不落盘与负例', async t => {
  const { port, dir } = await running(t);
  const guest = await createGuest(port);
  const resumed = await request(port, `/api/v2/guest/sessions/${guest.guest_id}`, { headers: gh(guest.token) });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(resumed.json.state, 'active');
  assert.equal(resumed.json.session.token_hash, undefined);
  assert.equal((await request(port, `/api/v2/guest/sessions/${guest.guest_id}`)).json.error, 'GUEST_CREDENTIAL_REQUIRED');
  assert.equal((await request(port, `/api/v2/guest/sessions/${guest.guest_id}`, { headers: gh(guest.guest_id) })).json.error, 'GUEST_CREDENTIAL_INVALID');
  assert.equal((await request(port, '/api/v2/guest/sessions/gst_missing', { headers: gh(guest.token) })).json.error, 'GUEST_SESSION_NOT_FOUND');
  assert.equal((await request(port, '/api/v2/guest/sessions', { method: 'POST', body: { source: 'demo' } })).json.error, 'GUEST_DEMO_SEPARATION');
  const raw = await readFile(path.join(dir, 'data.json'), 'utf8');
  assert.ok(!raw.includes(guest.token), '明文凭证不得落盘');
  assert.ok(raw.includes(guest.guest_id), '会话记录应落盘');
});

test('W06 HTTP：游客条目读写、跨会话隔离、类型/哈希/限额负例', async t => {
  const { port } = await running(t);
  const a = await createGuest(port);
  const b = await createGuest(port);
  const added = await addItem(port, a, 'product', { name: '连衣裙' }, HASH_A);
  assert.equal(added.status, 201, JSON.stringify(added.json));
  assert.equal(added.json.item.kind, 'product');
  assert.equal((await addItem(port, a, 'bogus')).json.error, 'GUEST_ITEM_KIND_INVALID');
  assert.equal((await addItem(port, a, 'asset', {}, 'not-a-hash')).json.error, 'GUEST_FILE_HASH_MISMATCH');
  assert.equal((await addItem(port, a, 'asset', {}, null)).status, 201);
  assert.equal((await request(port, `/api/v2/guest/sessions/${a.guest_id}/items`, { headers: gh(a.token) })).json.count, 2);
  assert.equal((await request(port, `/api/v2/guest/sessions/${b.guest_id}/items`, { headers: gh(b.token) })).json.count, 0);
  assert.equal((await request(port, `/api/v2/guest/sessions/${a.guest_id}/items`, { headers: gh(b.token) })).json.error, 'GUEST_CREDENTIAL_INVALID');
  assert.equal((await request(port, `/api/v2/guest/sessions/${a.guest_id}/manifest`, { headers: gh(a.token) })).json.default_target, 'personal');
});

test('W06 HTTP/T01：游客数据 → 注册 → 迁移清单 → 认领 → ID 映射闭合与哈希一致', async t => {
  const { port } = await running(t);
  const guest = await createGuest(port);
  assert.equal((await addItem(port, guest, 'product', { name: '连衣裙' }, HASH_A)).status, 201);
  assert.equal((await addItem(port, guest, 'fact', { material: '棉' })).status, 201);
  assert.equal((await addItem(port, guest, 'result', { note: '初稿' })).status, 201);
  const manifest = await request(port, `/api/v2/guest/sessions/${guest.guest_id}/manifest`, { headers: gh(guest.token) });
  assert.equal(manifest.status, 200);
  assert.equal(manifest.json.item_count, 3);
  assert.deepEqual(manifest.json.file_hashes, [HASH_A]);
  const owner = await register(port, 'w06-t01@example.test', 'W06 T01');
  const claimed = await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner, gh(guest.token)), body: claimBody(guest, { claim_key: 'c1' }),
  });
  assert.equal(claimed.status, 201, JSON.stringify(claimed.json));
  const migration = claimed.json.migration;
  assert.equal(migration.target_workspace_type, 'personal');
  assert.equal(migration.status, 'succeeded');
  assert.equal(Object.keys(migration.id_map).length, 3, 'ID 映射闭合');
  assert.deepEqual(migration.file_hashes, [HASH_A], '文件哈希一致');
  assert.equal(migration.copied.length, 3, '结果与事实保留');
  assert.equal(migration.grants_issued, true);
  assert.equal(claimed.json.migration_result.mapped_count, 3);
  const query = await request(port, `/api/v2/guest/migrations/${migration.migration_id}`, { headers: auth(owner) });
  assert.equal(query.status, 200);
  assert.equal(query.json.migration.account_id, owner.account.id);
  const after = await request(port, `/api/v2/guest/sessions/${guest.guest_id}`, { headers: gh(guest.token) });
  assert.equal(after.json.state, 'claimed');
  // 断点重复迁移：返回同一结果，不重复商品
  const replay = await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner, gh(guest.token)), body: claimBody(guest, { claim_key: 'c1' }),
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.json));
  assert.equal(replay.json.claim_idempotent, true);
  assert.equal(replay.json.migration.migration_id, migration.migration_id);
  assert.equal(Object.keys(replay.json.migration.id_map).length, 3);
});

test('W06 HTTP/T02：双账户并发抢认领恰一成功，迁移目标不被清理', async t => {
  const { port } = await running(t);
  const guest = await createGuest(port);
  await addItem(port, guest, 'product', { name: '连衣裙' }, HASH_A);
  const a = await register(port, 'w06-a@example.test', 'W06 A');
  const b = await register(port, 'w06-b@example.test', 'W06 B');
  const [r1, r2] = await Promise.all([
    request(port, '/api/v2/guest/claims', { method: 'POST', headers: auth(a, gh(guest.token)), body: claimBody(guest) }),
    request(port, '/api/v2/guest/claims', { method: 'POST', headers: auth(b, gh(guest.token)), body: claimBody(guest) }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409], `恰一成功：${JSON.stringify([r1.json, r2.json])}`);
  const rejected = r1.status === 409 ? r1 : r2;
  assert.equal(rejected.json.error, 'GUEST_ALREADY_CLAIMED');
  const winner = r1.status === 201 ? r1 : r2;
  assert.equal(winner.json.migration.status, 'succeeded');
  // 并发后触发清理（带确认），已迁移会话与目标资产不得被清理
  const cleanup = await request(port, '/api/v2/guest/cleanup', {
    method: 'POST', headers: auth(a), body: { confirm: true, guest_ids: [guest.guest_id] },
  });
  assert.equal(cleanup.status, 200, JSON.stringify(cleanup.json));
  assert.equal(cleanup.json.purged.length, 0);
  const still = await request(port, `/api/v2/guest/sessions/${guest.guest_id}`, { headers: gh(guest.token) });
  assert.equal(still.json.state, 'claimed');
  assert.equal(still.json.session.claimed_by, winner.json.migration.account_id);
});

test('W06 HTTP：清理与认领并发、过期禁止新生产、运行任务延期清理', async t => {
  const { port, advance } = await running(t);
  const guest = await createGuest(port);
  await addItem(port, guest, 'product', { name: '连衣裙' }, HASH_A);
  const owner = await register(port, 'w06-cleanup@example.test', 'W06 清理');
  advance(3600_001); // 会话过期：先禁止新生产并进入清理待办
  assert.equal((await addItem(port, guest, 'asset')).json.error, 'GUEST_SESSION_EXPIRED');
  // 认领与清理同时触发：清理未确认只进待办，认领锁定会话并成功
  const [claimed, staged] = await Promise.all([
    request(port, '/api/v2/guest/claims', { method: 'POST', headers: auth(owner, gh(guest.token)), body: claimBody(guest) }),
    request(port, '/api/v2/guest/cleanup', { method: 'POST', headers: auth(owner), body: { guest_ids: [guest.guest_id] } }),
  ]);
  assert.equal(claimed.status, 201, JSON.stringify(claimed.json));
  assert.equal(claimed.json.migration.claimed_after_expiry, true);
  assert.equal(staged.json.purged.length, 0);
  assert.equal(claimed.json.migration.status, 'succeeded');
  // 运行任务延期清理（另一个未认领会话）
  const g2 = await createGuest(port);
  await addItem(port, g2, 'task', { state: 'running' });
  advance(3600_001);
  const deferred = await request(port, '/api/v2/guest/cleanup', {
    method: 'POST', headers: auth(owner), body: { confirm: true, guest_ids: [g2.guest_id] },
  });
  assert.equal(deferred.status, 200);
  assert.equal(deferred.json.purged.length, 0);
  assert.equal(deferred.json.deferred[0].reason, 'running_task');
  assert.equal(deferred.json.deferred[0].guest_id, g2.guest_id);
});

test('W06 HTTP：权限与负例（未登录认领、CSRF、转店铺确认、跨账户查迁移、契约）', async t => {
  const { port } = await running(t);
  const guest = await createGuest(port);
  await addItem(port, guest, 'product', {}, HASH_A);
  const owner = await register(port, 'w06-neg@example.test', 'W06 负例');
  const other = await register(port, 'w06-other@example.test', 'W06 其他');
  // 未登录认领
  const anon = await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: gh(guest.token), body: claimBody(guest),
  });
  assert.equal(anon.status, 401);
  // 缺游客凭证 / 用 ID 冒充凭证
  assert.equal((await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner), body: claimBody(guest),
  })).json.error, 'GUEST_CREDENTIAL_REQUIRED');
  assert.equal((await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner, gh(guest.guest_id)), body: claimBody(guest),
  })).json.error, 'GUEST_CREDENTIAL_INVALID');
  // A03 转店铺需确认
  assert.equal((await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner, gh(guest.token)),
    body: claimBody(guest, { target_workspace_type: 'shop' }),
  })).json.error, 'GUEST_SHOP_TRANSFER_REQUIRES_CONFIRM');
  // 缺 CSRF
  const noCsrf = await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}`, ...gh(guest.token) }, body: claimBody(guest),
  });
  assert.ok(noCsrf.status === 403 || noCsrf.status === 401, `CSRF 应拒绝：${JSON.stringify(noCsrf.json)}`);
  // 正常认领后，跨账户查迁移按 404
  const claimed = await request(port, '/api/v2/guest/claims', {
    method: 'POST', headers: auth(owner, gh(guest.token)), body: claimBody(guest),
  });
  assert.equal(claimed.status, 201);
  const mid = claimed.json.migration.migration_id;
  assert.equal((await request(port, `/api/v2/guest/migrations/${mid}`, { headers: auth(other) })).status, 404);
  // 契约端点
  const contract = await request(port, '/api/v2/guest/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200);
  assert.equal(contract.json.testing, true);
  assert.equal(contract.json.limits.testing, true);
  assert.ok(contract.json.tables.includes('v2_guest_sessions'));
});
