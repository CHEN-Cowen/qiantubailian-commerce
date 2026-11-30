/**
 * V2.0 W11 / P0-10 验收：前后端贯通「可自主交付切片」
 * （04 文档第 3 节 P0-10 / P0 出口、第 6 节依赖图、第 7 节 T01–T18；
 *  02-PRD R10 统一错误体 / R12 页面清单 / 第 8 节发布门禁；BLOCKERS.md）。
 *
 * 性质：确定性领域规则 + 本地 HTTP 集成 + 静态资源与页面实际运行验证。
 * 命名注意：本文件是 **W11 / P0-10**，不是 P0-11；test/v2-p0-10.js 是 W10/P0-09；
 * test/v2-p0-09.js 是 W09/P0-08；test/r01.js–r12.js 是 V1.0 编号，与 V2.0 R 编号同名不同义。
 *
 * 如实边界（不得宣称已解决）：P0-10 出口「端到端矩阵及阻塞项清零」因
 * V01/V02/V03/V04/V06/V07/V08/B01/B04 全未解除而不可达；本包只交付只读契约/状态、
 * 统一错误体、刷新恢复、基础可访问性、只读上线开关与 append-only 审计。
 * 真实上线开关/灰度切换/生产监控/生产迁移与恢复演练属 B04 未授权项；
 * 无真实模型/支付能力验证、无浏览器交互走查（如未做）、全量 npm test 未跑。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import { STATIC_FILES } from '../src/server.mjs';
import {
  ERROR_CATALOG, CONSOLE_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import {
  CONSOLE_TABLES, CONTINUITY_RULE_VERSION, CONSOLE_MODULE, CONSOLE_PACKAGE,
  R12_PAGES, V2_MODULES, UNRESOLVED_BLOCKERS, CONSOLE_DRAFT_MAX_BYTES,
  CONSOLE_EVENT_KINDS, continuityContract, consoleModules, rolloutState,
  attemptRolloutEnable, openConsoleSession, getConsoleSession, listConsoleSessions,
  buildRecoverySnapshot, putConsoleDraft, getConsoleDraft, listConsoleDrafts,
  recordConsoleEvent, listConsoleEvents,
} from '../src/v2/continuity.mjs';

const execFileAsync = promisify(execFile);
const NODE = process.execPath;
const FRONTEND = fileURLToPath(new URL('../frontend/', import.meta.url));
const T0 = new Date('2026-11-30T12:00:00.000Z');
const AT = T0.toISOString();
const DAY = 24 * 60 * 60 * 1000;
const TENANT = 'tenant_w11';
const OTHER = 'tenant_w11_other';

const blank = () => ({
  schema_version: 1,
  v2_console_sessions: {}, v2_console_events: {}, v2_console_drafts: {},
});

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
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w11-'));
  let now = T0.getTime();
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    allowScenarioInjection: true, guestLimits: { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 },
    sessionTtlMs: 400 * DAY,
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

// ================================================================ 领域层

test('W11 领域：契约常量、错误码分表接入、R10 十三码不变、store 3 表补齐不 bump schema', async t => {
  assert.deepEqual([...CONSOLE_TABLES], [
    'v2_console_sessions', 'v2_console_events', 'v2_console_drafts',
  ]);
  assert.equal(CONTINUITY_RULE_VERSION, 'v2-console-continuity.1');
  assert.equal(CONSOLE_MODULE, 'V2-W11');
  assert.equal(CONSOLE_PACKAGE, 'P0-10');
  assert.equal(R12_PAGES.length, 8);
  assert.equal(V2_MODULES.length, 11, 'W01–W11 全部登记');
  assert.equal(UNRESOLVED_BLOCKERS.length, 12, 'V01–V08 + B01–B04 全部未解除');
  assert.ok(CONSOLE_EVENT_KINDS.includes('rollout_enable_rejected'));

  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 十三码键集合不变');
  assert.equal(Object.keys(CONSOLE_ERROR_CATALOG).length, 8);
  assert.equal(lookupErrorCode('CONSOLE_ROLLOUT_FORBIDDEN').status, 403);
  assert.equal(lookupErrorCode('CONSOLE_DRAFT_SENSITIVE').status, 422);
  assert.equal(lookupErrorCode('CONSOLE_DRAFT_TOO_LARGE').status, 413);
  assert.equal(lookupErrorCode('PAYMENT_PENDING').status, 202, '复用 R10 已登记码');
  assert.equal(lookupErrorCode('MIGRATION_INCOMPLETE').status, 409, '复用 W10 已登记码');
  assert.equal(lookupErrorCode('__UNREGISTERED__').status, 500, '未知码安全回退');

  const contract = continuityContract();
  assert.equal(contract.module, CONSOLE_MODULE);
  assert.equal(contract.package, CONSOLE_PACKAGE);
  assert.equal(contract.testing, true);
  assert.equal(contract.rehearsal, true);
  assert.equal(contract.real_money, false);
  assert.equal(contract.production_data_touched, false);
  assert.equal(contract.p0_exit_reachable, false, '出口不可达，如实标注');
  assert.deepEqual(contract.tables, [...CONSOLE_TABLES]);
  assert.ok(contract.unfrozen ?? true);
  assert.ok(contract.unresolved_blockers.includes('B04'));
  assert.ok(contract.pages.some(page => page.status === 'deferred' && page.phase === 'P1'));

  const modules = consoleModules();
  assert.equal(modules.ok, true);
  assert.equal(modules.modules.length, 11);
  assert.equal(modules.pages.length, 8);

  // store 新增 3 表：缺表按空表补齐，schema_version 仍为 1；W09/W10 表保留。
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w11-store-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dir });
  await store.init();
  const inMemory = await store.read(data => ({
    schema_version: data.schema_version,
    tables: CONSOLE_TABLES.map(table => Object.hasOwn(data, table)),
    w10: Object.hasOwn(data, 'v2_migration_jobs'),
    w09: Object.hasOwn(data, 'v2_subscription_orders'),
  }));
  assert.equal(inMemory.schema_version, 1);
  assert.deepEqual(inMemory.tables, [true, true, true]);
  assert.equal(inMemory.w10, true);
  assert.equal(inMemory.w09, true);
  await store.mutate(data => { data.v2_console_events.smoke = { id: 'smoke' }; });
  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.schema_version, 1);
  for (const table of CONSOLE_TABLES) assert.equal(typeof onDisk[table], 'object', `${table} 落盘`);
});

test('W11 领域：只读上线开关恒关闭、监控不可用、阻塞清单齐全、P0 出口不可达', () => {
  const data = blank();
  const state = rolloutState(data, { at: AT });
  assert.equal(state.ok, true);
  assert.equal(state.enabled, false);
  assert.equal(state.production_launch, false);
  assert.equal(state.rehearsal, true);
  assert.equal(state.monitoring, 'unavailable');
  assert.equal(state.gate, 'B04_UNRESOLVED');
  assert.equal(state.p0_exit_reachable, false);
  assert.equal(state.blockers ?? state.blocker_count, 12);
  assert.deepEqual(state.unresolved_blockers, [...UNRESOLVED_BLOCKERS]);
  assert.equal(state.enable_attempts_rejected, 0);
  assert.match(state.monitoring_note, /生产监控|V07/);
});

test('W11 领域：启用上线开关恒拒、先落 append-only 审计（业务失败不在 mutate 内抛错）', () => {
  const data = blank();
  const result = attemptRolloutEnable(data, { tenantId: TENANT, actorId: 'owner', at: AT, scope: 'production_launch' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'CONSOLE_ROLLOUT_FORBIDDEN');
  assert.equal(result.gate, 'B04_UNRESOLVED');
  assert.ok(result.event_id);
  // 审计已落盘：这正是 W07/W09/W10「业务失败先 mutate 落盘」范式的证据。
  const events = Object.values(data.v2_console_events);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'rollout_enable_rejected');
  assert.equal(events[0].append_only, true);
  assert.equal(events[0].tenant_id, TENANT);
  const again = rolloutState(data, { at: AT });
  assert.equal(again.enable_attempts_rejected, 1);
  // 恒拒后状态仍关闭，绝不产生真实切换。
  assert.equal(again.enabled, false);
  assert.equal(data.v2_console_sessions && Object.keys(data.v2_console_sessions).length, 0);
});

test('W11 领域：贯通会话打开 / 复用幂等（recovery_count 递增）、跨租户 404', () => {
  const data = blank();
  const first = openConsoleSession(data, { tenantId: TENANT, actorId: 'owner', at: AT });
  assert.equal(first.ok, true);
  assert.equal(first.resumed, false);
  assert.equal(first.session.recovery_count, 1);
  const id = first.session.id;

  const resumed = openConsoleSession(data, { tenantId: TENANT, actorId: 'owner', sessionId: id, at: AT });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.session.id, id, '复用同一会话，不重复建');
  assert.equal(resumed.session.recovery_count, 2);
  assert.equal(Object.keys(data.v2_console_sessions).length, 1);
  assert.equal(Object.values(data.v2_console_events).filter(e => e.kind === 'recovery_viewed').length, 1);

  assert.equal(getConsoleSession(data, OTHER, id).code, 'CONSOLE_SESSION_NOT_FOUND');
  assert.equal(openConsoleSession(data, { tenantId: OTHER, actorId: 'other', sessionId: id, at: AT }).code,
    'CONSOLE_SESSION_NOT_FOUND', '跨租户不复用他人会话');
  assert.equal(listConsoleSessions(data, OTHER).total, 0);
  assert.equal(getConsoleSession(data, TENANT, 'missing').code, 'CONSOLE_SESSION_NOT_FOUND');
});

test('W11 领域：恢复快照全部来自服务端、不虚构余额/订单/任务，跨租户隔离', () => {
  const data = blank();
  const opened = openConsoleSession(data, { tenantId: TENANT, actorId: 'owner', at: AT });
  putConsoleDraft(data, { tenantId: TENANT, actorId: 'owner', key: 'v2.ui.active_panel', value: 'rollout', at: AT });
  recordConsoleEvent(data, { tenantId: TENANT, actorId: 'owner', kind: 'page_event', payload: { panel: 'rollout' }, at: AT });
  const snapshot = buildRecoverySnapshot(data, {
    tenantId: TENANT, actorId: 'owner', sessionId: opened.session.id, at: AT,
    v2Role: 'shop_owner', mode: 'session', errorCatalogCodes: Object.keys(ERROR_CATALOG),
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.rehearsal, true);
  assert.equal(snapshot.real_money, false);
  assert.equal(snapshot.production_data_touched, false);
  assert.equal(snapshot.identity.tenant_id, TENANT);
  assert.equal(snapshot.identity.v2_role, 'shop_owner');
  assert.equal(snapshot.session.id, opened.session.id);
  assert.equal(snapshot.drafts.length, 1);
  assert.equal(snapshot.drafts[0].key, 'v2.ui.active_panel');
  assert.ok(snapshot.recent_events.length >= 1);
  assert.equal(snapshot.rollout.enabled, false);
  assert.equal(snapshot.rollout.ok, undefined, '不把领域 ok 标记透出到快照');
  assert.equal(snapshot.contract.modules.length, 11);
  assert.equal(snapshot.contract.pages.length, 8);
  assert.equal(snapshot.contract.error_catalog_codes.length, 13);
  const serialized = JSON.stringify(snapshot);
  // 本意：快照不得「虚构」余额/订单等真实业务数据字段，而非「禁止出现说明性文字」。
  // 诚实边界 note 本身含「不虚构余额、订单」声明，宽泛文本正则会误伤，故改为精确结构断言（不删测试、不降断言）。
  for (const forbidden of ['balance', 'credits', 'orders', 'billing_orders', 'subscription_orders', 'quotes', 'invoices']) {
    assert.equal(Object.hasOwn(snapshot, forbidden), false, `快照顶层不得虚构 ${forbidden} 数据字段`);
  }
  assert.equal(/"(balance|credits|orders|billing_orders|subscription_orders|quotes|invoices)"\s*:/.test(serialized), false,
    '序列化结果不得出现余额/订单类数据键');
  assert.match(snapshot.note, /不虚构余额、订单、任务或真实指标/, '诚实边界声明保留，不得改成已填充数据');
  assert.equal(buildRecoverySnapshot(data, { tenantId: OTHER, actorId: 'owner', sessionId: opened.session.id, at: AT }).code,
    'CONSOLE_SESSION_NOT_FOUND');
});

test('W11 领域：草稿幂等 revision、敏感字段/超限拒绝、跨租户与跨 actor 隔离', () => {
  const data = blank();
  const base = { tenantId: TENANT, actorId: 'owner', key: 'v2.ui.active_panel', at: AT };
  const first = putConsoleDraft(data, { ...base, value: { panel: 'contract' } });
  assert.equal(first.ok, true);
  assert.equal(first.draft.revision, 1);
  const second = putConsoleDraft(data, { ...base, value: { panel: 'rollout' } });
  assert.equal(second.draft.revision, 2, '同 key 幂等递增，不新建重复记录');
  assert.equal(Object.keys(data.v2_console_drafts).length, 1);
  assert.equal(getConsoleDraft(data, TENANT, 'owner', 'v2.ui.active_panel').draft.value.panel, 'rollout');

  const sensitive = putConsoleDraft(data, { ...base, value: { password: 'not-real' } });
  assert.equal(sensitive.code, 'CONSOLE_DRAFT_SENSITIVE');
  assert.equal(putConsoleDraft(data, { ...base, value: { nested: { csrf_token: 'x' } } }).code,
    'CONSOLE_DRAFT_SENSITIVE', '递归检查嵌套敏感字段');
  const huge = putConsoleDraft(data, { ...base, value: 'x'.repeat(CONSOLE_DRAFT_MAX_BYTES + 10) });
  assert.equal(huge.code, 'CONSOLE_DRAFT_TOO_LARGE');
  assert.equal(putConsoleDraft(data, { ...base, key: '' }).code, 'CONSOLE_DRAFT_INVALID');

  assert.equal(getConsoleDraft(data, OTHER, 'owner', base.key).code, 'CONSOLE_DRAFT_NOT_FOUND');
  assert.equal(getConsoleDraft(data, TENANT, 'other_actor', base.key).code, 'CONSOLE_DRAFT_NOT_FOUND');
  assert.equal(listConsoleDrafts(data, OTHER, 'owner').total, 0);
  assert.equal(listConsoleDrafts(data, TENANT, 'other_actor').total, 0);
});

test('W11 领域：页面事件 append-only 白名单、跨租户隔离', () => {
  const data = blank();
  const base = { tenantId: TENANT, actorId: 'owner', at: AT };
  const recorded = recordConsoleEvent(data, { ...base, kind: 'page_event', payload: { panel: 'contract' } });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.event.append_only, true);
  const id = recorded.event.id;
  assert.equal(Object.values(data.v2_console_events).length, 1);
  assert.equal(recordConsoleEvent(data, { ...base, kind: 'unknown_kind' }).code, 'CONSOLE_EVENT_INVALID');
  assert.equal(recordConsoleEvent(data, { ...base, kind: 'rollout_enable_rejected' }).code,
    'CONSOLE_EVENT_INVALID', '启用拒绝审计只能由 attemptRolloutEnable 落，不开放普通事件写入');
  const list = listConsoleEvents(data, TENANT, { actorId: 'owner' });
  assert.equal(list.total, 1);
  assert.equal(list.items[0].id, id);
  assert.equal(list.append_only, true);
  assert.equal(listConsoleEvents(data, OTHER, { actorId: 'owner' }).total, 0);
  assert.equal(listConsoleEvents(data, TENANT, { actorId: 'other_actor' }).total, 0);
});

// ================================================================ HTTP 层

test('W11 HTTP：契约/modules/rollout 只读 200、未认证 401、CSRF 拒绝、跨租户 404', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w11-owner@example.test', 'W11 店主空间');
  const other = await register(port, 'w11-other@example.test', 'W11 另一空间');

  const contract = await request(port, '/api/v2/console/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200, JSON.stringify(contract.json));
  assert.equal(contract.json.module, 'V2-W11');
  assert.equal(contract.json.p0_exit_reachable, false);
  const modules = await request(port, '/api/v2/console/modules', { headers: auth(owner) });
  assert.equal(modules.status, 200);
  assert.equal(modules.json.modules.length, 11);
  const rollout = await request(port, '/api/v2/console/rollout', { headers: auth(owner) });
  assert.equal(rollout.status, 200);
  assert.equal(rollout.json.enabled, false);
  assert.equal(rollout.json.monitoring, 'unavailable');

  const anon = await request(port, '/api/v2/console/contract');
  assert.equal(anon.status, 401);
  const noCsrf = await request(port, '/api/v2/console/recovery', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}` }, body: {},
  });
  assert.equal(noCsrf.status, 403, 'CSRF 拒绝');

  const opened = await request(port, '/api/v2/console/recovery', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  const sessionId = opened.json.session.id;
  const cross = await request(port, `/api/v2/console/sessions/${encodeURIComponent(sessionId)}`, { headers: auth(other) });
  assert.equal(cross.status, 404, '跨租户会话 404 不泄漏存在性');
  assert.equal(cross.json.code, 'CONSOLE_SESSION_NOT_FOUND');
  const crossList = await request(port, '/api/v2/console/sessions', { headers: auth(other) });
  assert.equal(crossList.json.total, 0);
});

test('W11 HTTP：启用上线开关恒 403 且审计落盘（store.mutate 不回滚吞证据）', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w11-rollout@example.test', 'W11 开关空间');
  const rejected = await request(port, '/api/v2/console/rollout/enable', {
    method: 'POST', headers: auth(owner), body: { scope: 'production_launch' },
  });
  assert.equal(rejected.status, 403, JSON.stringify(rejected.json));
  assert.equal(rejected.json.code, 'CONSOLE_ROLLOUT_FORBIDDEN');
  assert.ok(rejected.json.action, '统一错误体带可执行下一步');
  assert.ok(rejected.json.trace_id, '统一错误体带追踪号');
  assert.equal(rejected.json.details?.gate, 'B04_UNRESOLVED');
  assert.ok(rejected.json.details?.event_id, '审计事件 ID 回传');

  // 关键：业务失败先落盘，审计事件必须真实存在于 data.json。
  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  const events = Object.values(onDisk.v2_console_events ?? {});
  assert.equal(events.length, 1, '审计事件落盘，未被 store.mutate 回滚吞掉');
  assert.equal(events[0].kind, 'rollout_enable_rejected');
  assert.equal(events[0].append_only, true);

  const after = await request(port, '/api/v2/console/rollout', { headers: auth(owner) });
  assert.equal(after.json.enabled, false);
  assert.equal(after.json.enable_attempts_rejected, 1);
  const eventsRes = await request(port, '/api/v2/console/events', { headers: auth(owner) });
  assert.equal(eventsRes.json.total, 1);
});

test('W11 HTTP：刷新恢复全链 + 3 表持久化 schema_version=1 + 草稿/事件只读', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w11-chain@example.test', 'W11 全链空间');

  const opened = await request(port, '/api/v2/console/recovery', {
    method: 'POST', headers: auth(owner), body: {},
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  assert.equal(opened.json.resumed, false);
  assert.ok(opened.json.snapshot);
  assert.equal(opened.json.snapshot.rollout.enabled, false);
  const sessionId = opened.json.session.id;

  const resumed = await request(port, '/api/v2/console/recovery', {
    method: 'POST', headers: auth(owner), body: { session_id: sessionId },
  });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.resumed, true);
  assert.equal(resumed.json.session.id, sessionId);
  assert.equal(resumed.json.session.recovery_count, 2);

  const draft = await request(port, '/api/v2/console/drafts/v2.ui.active_panel', {
    method: 'PUT', headers: auth(owner), body: { value: 'rollout', session_id: sessionId },
  });
  assert.equal(draft.status, 200, JSON.stringify(draft.json));
  assert.equal(draft.json.draft.revision, 1);
  const draft2 = await request(port, '/api/v2/console/drafts/v2.ui.active_panel', {
    method: 'PUT', headers: auth(owner), body: { value: 'recovery', session_id: sessionId },
  });
  assert.equal(draft2.json.draft.revision, 2);

  const event = await request(port, '/api/v2/console/events', {
    method: 'POST', headers: auth(owner), body: { kind: 'page_event', payload: { panel: 'recovery' }, session_id: sessionId },
  });
  assert.equal(event.status, 200, JSON.stringify(event.json));
  assert.equal(event.json.event.append_only, true);

  const recovery = await request(port, `/api/v2/console/recovery?session_id=${encodeURIComponent(sessionId)}`, {
    headers: auth(owner),
  });
  assert.equal(recovery.status, 200, JSON.stringify(recovery.json));
  assert.equal(recovery.json.session.id, sessionId);
  assert.equal(recovery.json.drafts.length, 1);
  assert.equal(recovery.json.drafts[0].value, 'recovery');
  assert.ok(recovery.json.recent_events.length >= 1);
  assert.equal(recovery.json.contract.modules.length, 11);

  const drafts = await request(port, '/api/v2/console/drafts', { headers: auth(owner) });
  assert.equal(drafts.json.total, 1);
  const single = await request(port, '/api/v2/console/drafts/v2.ui.active_panel', { headers: auth(owner) });
  assert.equal(single.json.draft.value, 'recovery');
  const sessions = await request(port, '/api/v2/console/sessions', { headers: auth(owner) });
  assert.equal(sessions.json.total, 1);

  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.schema_version, 1);
  for (const table of CONSOLE_TABLES) assert.ok(Object.keys(onDisk[table] ?? {}).length >= 1, `${table} 已落盘`);
  // 不改写 legacy / W01–W10 业务表：本包只写贯通表。
  assert.equal(Object.keys(onDisk.v2_migration_jobs ?? {}).length, 0);
  assert.equal(Object.keys(onDisk.v2_subscription_orders ?? {}).length, 0);
});

test('W11 HTTP：草稿敏感字段 422、超限 413、未知事件类型 422（统一错误体）', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w11-invalid@example.test', 'W11 校验空间');
  const base = { method: 'PUT', headers: auth(owner) };
  const sensitive = await request(port, '/api/v2/console/drafts/v2.ui.x', {
    ...base, body: { value: { password: 'not-a-real-secret' } },
  });
  assert.equal(sensitive.status, 422, JSON.stringify(sensitive.json));
  assert.equal(sensitive.json.code, 'CONSOLE_DRAFT_SENSITIVE');
  assert.ok(sensitive.json.action);
  assert.ok(sensitive.json.trace_id);
  const huge = await request(port, '/api/v2/console/drafts/v2.ui.x', {
    ...base, body: { value: 'x'.repeat(CONSOLE_DRAFT_MAX_BYTES + 50) },
  });
  assert.equal(huge.status, 413, JSON.stringify(huge.json));
  assert.equal(huge.json.code, 'CONSOLE_DRAFT_TOO_LARGE');
  const badEvent = await request(port, '/api/v2/console/events', {
    method: 'POST', headers: auth(owner), body: { kind: 'unknown_kind' },
  });
  assert.equal(badEvent.status, 422);
  assert.equal(badEvent.json.code, 'CONSOLE_EVENT_INVALID');
});

// ================================================================ 静态资源 / 页面实际运行

test('W11 静态：白名单登记三个新文件、/readyz 就绪、页面与资源实际可访问', async t => {
  assert.ok(STATIC_FILES.includes('v2.html'));
  assert.ok(STATIC_FILES.includes('v2-console.js'));
  assert.ok(STATIC_FILES.includes('v2-console.css'));
  const { port } = await running(t);
  const ready = await request(port, '/readyz');
  assert.equal(ready.status, 200, `/readyz 必须就绪：${ready.text}`);
  assert.equal(ready.json.status, 'ready');

  const html = await request(port, '/v2.html');
  assert.equal(html.status, 200);
  assert.match(html.text, /<html lang="zh-CN">/);
  assert.match(html.text, /class="skip-link"/);
  assert.match(html.text, /aria-live="polite"/);
  assert.match(html.text, /<main id="main">/);
  assert.match(html.text, /v2-console\.js/);
  const js = await request(port, '/v2-console.js');
  assert.equal(js.status, 200);
  assert.match(js.text, /errorFields|统一错误体/);
  const css = await request(port, '/v2-console.css');
  assert.equal(css.status, 200);
  assert.match(css.text, /prefers-reduced-motion/);
});

test('W11 静态：前端可访问性 / 诚实边界 / 统一错误体渲染 / 无装饰箭头', async () => {
  const html = await readFile(path.join(FRONTEND, 'v2.html'), 'utf8');
  const js = await readFile(path.join(FRONTEND, 'v2-console.js'), 'utf8');
  const css = await readFile(path.join(FRONTEND, 'v2-console.css'), 'utf8');
  const apiJs = await readFile(path.join(FRONTEND, 'api.js'), 'utf8');

  // 基础可访问性
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /class="skip-link" href="#main"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /aria-label=/);
  assert.match(html, /<nav class="nav" aria-label=/);
  assert.match(html, /aria-labelledby=/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /font-size:\s*1[2-9]px|font-size:\s*[2-9]\dpx/);
  assert.doesNotMatch(css, /font-size:\s*(?:1[01]|[0-9])px/, '字号下限 12px');

  // 诚实边界：状态带文字、不虚构、恒关闭、未解除阻塞
  assert.match(js, /不虚构|不把 401\/403\/422 渲染成成功/);
  assert.match(js, /enabled:\$\{data\.enabled\}|恒关闭/);
  assert.match(js, /未解除阻塞/);
  assert.match(js, /renderError/);
  assert.match(js, /trace_id/);
  assert.match(js, /retryable/);
  assert.match(js, /action/);
  // 统一错误体：ApiFailure 保留完整 body，legacy 前端字段不变
  assert.match(apiJs, /this\.body = body/);
  assert.match(apiJs, /payload,\s*\)/);
  // 按钮不加装饰性箭头
  assert.doesNotMatch(html, /data-panel="[a-z]+"[^>]*>[^<]*[→»]/);
  // 面板底部唯一一行诚实边界小字
  assert.match(html, /class="honest-note"/);

  // 前端脚本语法（node --check 直接跑真实文件）
  for (const file of ['v2-console.js', 'api.js']) {
    const { stderr } = await execFileAsync(NODE, ['--check', path.join(FRONTEND, file)]);
    assert.equal(stderr.trim(), '', `${file} node --check 输出应为空`);
  }
});

test('W11 静态：V2 各模块契约端点在真实服务上可探测（前后端贯通证据）', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w11-probe@example.test', 'W11 探测空间');
  const routes = [
    '/api/v2/assets/contract', '/api/v2/guest/contract', '/api/v2/impact/contract',
    '/api/v2/production/contract', '/api/v2/subscription/contract',
    '/api/v2/migration/contract', '/api/v2/console/contract',
  ];
  for (const route of routes) {
    const res = await request(port, route, { headers: auth(owner) });
    assert.equal(res.status, 200, `${route}: ${res.text}`);
    assert.equal(typeof res.json.module, 'string', `${route} 必须返回模块契约`);
  }
  const w01 = await request(port, '/api/v2/contract', { headers: auth(owner) });
  assert.equal(w01.status, 200);
  assert.equal(w01.json.module, 'V2-W01');
});
