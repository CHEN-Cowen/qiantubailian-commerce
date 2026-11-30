/**
 * V2.0 W10 / P0-09 验收：存量迁移演练（旧数据映射、legacy 兼容、演练、增量切换和回滚）
 * （04 文档第 3 节 P0-09、第 7 节 T17/T18；03 文档第 7 节 7.1/7.2/7.3；MIGRATION.md）。
 *
 * 性质：确定性领域规则 + 本地 HTTP 集成 + CLI 子进程（临时隔离数据目录、
 * 构造的模拟 legacy 夹具、rehearsal:true、不产生真实费用、不触碰生产数据）。
 * 命名注意：本文件是 **W10 / P0-09**；test/v2-p0-05.js 是 W05/P0-03、
 * test/v2-p0-08.js 是 W08/P0-05、test/v2-p0-09.js 是 W09/P0-08；
 * test/r01.js–r12.js 是 V1.0 商业化编号，与 V2.0 PRD R 编号同名不同义。
 *
 * 如实边界（不得宣称已解决）：本地无存量样本（F03），全部为模拟夹具演练；
 * 生产数据迁移/删除/重写、真实灰度切换/上线、真实支付回调持久队列、生产恢复演练
 * 均属 B04 独立上线授权项；V06 存量归属与旧额度兑换比率未冻结 → 不臆造归属/兑换；
 * 真实统一映射写入业务表、界面贯通（P0-10）、全量 npm test、浏览器走查、
 * 多进程/事务数据库并发边界均未验证。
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
import {
  ERROR_CATALOG, MIGRATION_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import {
  W10_TABLES, MIGRATION_RULE_VERSION, MIGRATION_BATCHES, MIGRATION_NAMESPACES,
  MIGRATION_UNFROZEN, migrationContract, sampleLegacyFixture, readLegacyCompatible,
  buildMigrationPlan, applyMigrationBatch, rerunMigrationBatch, verifyMigration,
  simulateCutover, planRollback, getMigrationJob, listMigrationJobs, listMigrationMaps,
  listQuarantine, listMigrationCheckpoints, getMigrationReport, listMigrationReports,
} from '../src/v2/migration.mjs';

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL('../scripts/v2-migrate.mjs', import.meta.url));
const T0 = new Date('2026-11-30T11:00:00.000Z');
const AT = T0.toISOString();
const DAY = 24 * 60 * 60 * 1000;
const TENANT = 'tenant_w10';
const OTHER = 'tenant_w10_other';
const LIMITS = { ttlMs: 3600_000, maxItems: 20, maxCalls: 20 };
const BATCH_IDS = MIGRATION_BATCHES.map(b => b.id);

const blank = () => ({
  schema_version: 1,
  v2_migration_jobs: {}, v2_migration_maps: {}, v2_migration_checkpoints: {}, v2_migration_reports: {},
});

function planOf(fixture = sampleLegacyFixture(), jobId = 'w10_domain') {
  const result = buildMigrationPlan(fixture, { jobId, at: AT });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function applyAll(data, plan, { tenantId = TENANT, actorId = 'tester' } = {}) {
  for (const batchId of BATCH_IDS) {
    const result = applyMigrationBatch(data, { jobId: plan.job_id, batchId, plan, tenantId, actorId, at: AT });
    assert.equal(result.ok, true, `${batchId}: ${JSON.stringify(result)}`);
  }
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w10-'));
  let now = T0.getTime();
  const clock = () => new Date(now);
  const app = createApp({
    port: 0, storeDir: dir, demoMode: false, clock,
    allowScenarioInjection: true, guestLimits: LIMITS,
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

test('W10 领域：契约常量、错误码分表接入、R10 十三码不变、store 4 表补齐不 bump schema', async t => {
  assert.deepEqual([...W10_TABLES], [
    'v2_migration_jobs', 'v2_migration_maps', 'v2_migration_checkpoints', 'v2_migration_reports',
  ]);
  assert.equal(MIGRATION_RULE_VERSION, 'v2-migration-rehearsal.1');
  assert.deepEqual(BATCH_IDS, ['identity', 'product_asset', 'content', 'ledger_order']);
  assert.equal(Object.keys(MIGRATION_NAMESPACES).length >= 20, true);
  assert.ok(MIGRATION_UNFROZEN.some(item => item.includes('V06')));

  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 十三码键集合不变');
  assert.equal(Object.keys(MIGRATION_ERROR_CATALOG).length, 16);
  assert.equal(lookupErrorCode('MIGRATION_DISCREPANCIES_UNRESOLVED').status, 409);
  assert.equal(lookupErrorCode('MIGRATION_PRODUCTION_DIR_FORBIDDEN').status, 403);
  assert.equal(lookupErrorCode('MIGRATION_INCOMPLETE').status, 409, '复用 R10 已登记码');
  assert.equal(lookupErrorCode('PAYMENT_PENDING').status, 202);
  assert.equal(lookupErrorCode('__UNREGISTERED__').status, 500, '未知码安全回退');

  const contract = migrationContract();
  assert.equal(contract.module, 'V2-W10');
  assert.equal(contract.package, 'P0-09');
  assert.equal(contract.rehearsal, true);
  assert.equal(contract.real_money, false);
  assert.equal(contract.production_data_touched, false);
  assert.deepEqual(contract.tables, [...W10_TABLES]);
  assert.deepEqual(contract.batches.map(b => b.id), BATCH_IDS);
  assert.ok(contract.unfrozen.some(item => item.includes('B04')));

  const fixture = sampleLegacyFixture();
  assert.equal(fixture.rehearsal, true);
  assert.match(fixture.note, /模拟/);

  // store 新增 4 表：缺表按空表补齐，schema_version 仍为 1；W08/W09 表保留。
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w10-store-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const store = createStore({ dir });
  await store.init();
  const inMemory = await store.read(data => ({
    schema_version: data.schema_version,
    tables: W10_TABLES.map(table => Object.hasOwn(data, table)),
    w09: Object.hasOwn(data, 'v2_subscription_orders'),
    w08: Object.hasOwn(data, 'v2_production_jobs'),
  }));
  assert.equal(inMemory.schema_version, 1);
  assert.deepEqual(inMemory.tables, [true, true, true, true]);
  assert.equal(inMemory.w09, true);
  assert.equal(inMemory.w08, true);
  await store.mutate(data => { data.v2_migration_jobs.smoke = { id: 'smoke' }; });
  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.schema_version, 1);
  for (const table of W10_TABLES) assert.equal(typeof onDisk[table], 'object', `${table} 落盘`);
  assert.equal(typeof onDisk.v2_subscription_orders, 'object', 'W09 表保留');
});

test('W10 领域：只读盘点生成版本化映射计划（七类旧数据 / 四批次 / 确定性哈希 / 不写业务表）', () => {
  const fixture = sampleLegacyFixture();
  const first = planOf(fixture);
  const second = planOf(fixture);
  assert.equal(first.job_id, second.job_id, '同一夹具生成同一作业 ID');
  assert.equal(first.source_snapshot_hash, second.source_snapshot_hash, '源快照哈希确定性');
  assert.equal(first.rule_version, MIGRATION_RULE_VERSION);
  assert.equal(first.rehearsal, true);
  assert.equal(first.real_money, false);
  assert.equal(first.production_data_touched, false);
  assert.deepEqual(first.batches.map(b => b.id), BATCH_IDS, '03 文档 7.2 执行顺序');
  assert.ok(first.maps.length > 20);
  assert.equal(first.counts.quarantined, 0);
  assert.equal(first.counts.legacy_unresolved, 0);
  assert.equal(first.counts.mapped, first.maps.length);

  const namespaces = new Set(first.maps.map(map => map.target_namespace));
  for (const ns of ['identity', 'product', 'asset', 'content', 'dependency', 'ledger', 'order']) {
    assert.ok(namespaces.has(ns), `七类旧数据覆盖 ${ns}`);
  }
  for (const map of first.maps) {
    assert.equal(map.job_id, first.job_id);
    assert.ok(BATCH_IDS.includes(map.batch_id));
    assert.ok(map.target_id.startsWith('v2mig:'), '目标 ID 只在演练命名空间，不写业务表');
    assert.equal(map.evidence.private_file_copied, false, '文件只核对哈希、不复制 blob');
    assert.equal(map.evidence.rehearsal, true);
  }
  assert.ok(first.checks.files.length >= 3);
  assert.ok(first.checks.references.length >= 15);
  assert.ok(first.checks.balances.length >= 2);
  assert.ok(first.checks.orders.length >= 2);
  assert.equal(first.checks.quarantine.length, 0);
});

test('W10 领域：不补造历史事实（未知归属隔离 / 缺失引用 unresolved / 旧单位不兑换 / 演示订单分离）', () => {
  const fixture = sampleLegacyFixture({
    unknownOwner: true, unknownWorkspace: true, missingVersion: true,
    imbalancedOrder: true, hashMismatch: true,
  });
  const plan = planOf(fixture, 'w10_facts');
  assert.ok(plan.counts.quarantined >= 1, '未知归属进隔离队列');
  assert.ok(plan.counts.legacy_unresolved >= 1, '缺失版本引用标 legacy_unresolved');
  const quarantined = plan.maps.find(map => map.status === 'quarantined');
  assert.equal(quarantined.owner, null);
  assert.equal(quarantined.quarantine_reason, 'OWNER_UNKNOWN_V06_UNFROZEN');
  assert.ok(plan.checks.quarantine.some(item => item.reason === 'WORKSPACE_TYPE_UNKNOWN'));
  const unresolved = plan.maps.find(map => map.status === 'legacy_unresolved');
  assert.ok(unresolved.legacy_unresolved.some(item => !item.resolved && item.target === 'truth_versions'));

  const lotMap = plan.maps.find(map => map.source_namespace === 'credit_lots');
  assert.equal(lotMap.evidence.exchange_rate, null, 'V06 未冻结不臆造兑换比率');
  assert.equal(lotMap.evidence.exchange_deferred, 'until_V06_frozen');
  assert.ok(['张', 'unknown'].includes(lotMap.evidence.legacy_unit));
  for (const balance of plan.checks.balances) {
    assert.equal(balance.exchange_rate, null);
    assert.equal(balance.legacy_unit_retained, true);
    assert.equal(balance.exchange_deferred, 'until_V06_frozen');
  }
  const orders = plan.checks.orders;
  assert.ok(orders.some(order => order.demo === true && order.real_money === false));
  assert.ok(orders.some(order => order.demo === false && order.real_money === true));
  assert.ok(orders.every(order => order.purchased_entitlement_retained === true), '已购权益保留');
  assert.ok(plan.checks.files.some(file => !/^[0-9a-f]{64}$/.test(file.sha256)), '故障注入的非法文件哈希被记录');
});

test('W10 领域：反向兼容读取缺字段标 unknown、缺失引用标 legacy_unresolved、不存在不补造', () => {
  const fixture = sampleLegacyFixture({ missingVersion: true });
  const normal = readLegacyCompatible(fixture, 'truth_versions', 'tv1');
  assert.equal(normal.ok, true);
  assert.equal(normal.found, true);
  assert.equal(normal.namespace, 'product');
  assert.deepEqual(normal.unknown_fields, []);
  assert.deepEqual(normal.legacy_unresolved, []);

  const partial = readLegacyCompatible({ projects: { pX: { id: 'pX' } } }, 'projects', 'pX');
  assert.equal(partial.found, true);
  assert.ok(partial.unknown_fields.includes('tenant_id'), '缺字段标 unknown，不补造归属');

  const broken = readLegacyCompatible(fixture, 'image_dependencies', 'd_bad');
  assert.equal(broken.found, true);
  assert.equal(broken.legacy_unresolved.length, 1);
  assert.equal(broken.legacy_unresolved[0].target, 'truth_versions');

  const missing = readLegacyCompatible(fixture, 'projects', 'does_not_exist');
  assert.equal(missing.found, false);
  assert.match(missing.note, /不补造/);
});

test('W10 领域/T17：checkpoint 幂等续跑不重复写映射', () => {
  const data = blank();
  const plan = planOf(sampleLegacyFixture(), 'w10_idempotent');
  const first = applyMigrationBatch(data, { jobId: plan.job_id, batchId: 'identity', plan, tenantId: TENANT, actorId: 'tester', at: AT });
  assert.equal(first.ok, true);
  assert.equal(first.applied, true);
  assert.ok(first.written_maps > 0);
  const mapCount = Object.keys(data.v2_migration_maps).length;
  const second = applyMigrationBatch(data, { jobId: plan.job_id, batchId: 'identity', plan, tenantId: TENANT, actorId: 'tester', at: AT });
  assert.equal(second.ok, true);
  assert.equal(second.idempotent, true);
  assert.equal(second.applied, false);
  assert.equal(Object.keys(data.v2_migration_maps).length, mapCount, '重复执行结果一致，不重复写映射');
  const ck = data.v2_migration_checkpoints[`${plan.job_id}:identity`];
  assert.equal(ck.state, 'applied');
  assert.equal(ck.attempts, 1, '幂等重放不增加 attempt');
});

test('W10 领域/T17：失败批次落盘、重跑不清零 attempts/history/maps、不伪造半份结论', () => {
  const data = blank();
  const plan = planOf(sampleLegacyFixture(), 'w10_rerun');
  applyMigrationBatch(data, { jobId: plan.job_id, batchId: 'identity', plan, tenantId: TENANT, actorId: 'tester', at: AT });
  const failed = applyMigrationBatch(data, {
    jobId: plan.job_id, batchId: 'content', plan, tenantId: TENANT, actorId: 'tester', at: AT,
    injectFailure: true,
  });
  assert.equal(failed.ok, true, '业务失败是正常结果，落盘而不是抛错回滚吞掉证据');
  assert.equal(failed.failed, true);
  const ckId = `${plan.job_id}:content`;
  const ck = data.v2_migration_checkpoints[ckId];
  assert.equal(ck.state, 'failed');
  assert.equal(ck.failure.code, 'MIGRATION_BATCH_INJECTED_FAILURE');
  const mapsBefore = Object.keys(data.v2_migration_maps).length;
  const attemptsBefore = ck.attempts;
  const historyBefore = ck.history.length;
  assert.ok(mapsBefore > 0, '失败前已写映射与原始证据保留');
  const jobState = data.v2_migration_jobs[plan.job_id].state;
  assert.equal(jobState, 'failed');

  const rerun = rerunMigrationBatch(data, { jobId: plan.job_id, batchId: 'content', actorId: 'tester', at: AT });
  assert.equal(rerun.ok, true);
  assert.equal(rerun.rerun, true);
  const ckAfterRerun = data.v2_migration_checkpoints[ckId];
  assert.equal(ckAfterRerun.state, 'pending');
  assert.equal(ckAfterRerun.attempts, attemptsBefore, 'attempts 不清零');
  assert.ok(ckAfterRerun.history.length > historyBefore, 'history append 不删除');
  assert.equal(Object.keys(data.v2_migration_maps).length, mapsBefore, '映射不删除');

  const reapplied = applyMigrationBatch(data, { jobId: plan.job_id, batchId: 'content', plan, tenantId: TENANT, actorId: 'tester', at: AT });
  assert.equal(reapplied.ok, true);
  assert.equal(reapplied.applied, true);
  assert.equal(reapplied.written_maps, 0, '重跑不重复写映射');
  assert.equal(Object.keys(data.v2_migration_maps).length, mapsBefore);

  const already = rerunMigrationBatch(data, { jobId: plan.job_id, batchId: 'content', actorId: 'tester', at: AT });
  assert.equal(already.rerun, false);
  assert.equal(already.idempotent, true, '已成功批次不重跑');
  const notRerunnable = rerunMigrationBatch(data, { jobId: plan.job_id, batchId: 'ledger_order', actorId: 'tester', at: AT });
  assert.equal(notRerunnable.ok, false);
  assert.equal(notRerunnable.code, 'MIGRATION_CHECKPOINT_NOT_FOUND');
});

test('W10 领域：四类对账报告 balanced、差异单列不抹平、重复 verify 幂等', () => {
  const data = blank();
  const plan = planOf(sampleLegacyFixture(), 'w10_verify');
  applyAll(data, plan);
  const verified = verifyMigration(data, { jobId: plan.job_id, plan, actorId: 'tester', at: AT });
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.idempotent, false);
  const report = verified.report;
  assert.equal(report.rehearsal, true);
  assert.equal(report.real_money, false);
  assert.equal(report.production_data_touched, false);
  assert.equal(report.balanced, true);
  assert.deepEqual(report.discrepancies, []);
  assert.ok(report.dimensions.files.checked >= 3);
  assert.equal(report.dimensions.files.private_file_copied, false);
  assert.equal(report.dimensions.references.unresolved, 0);
  assert.equal(report.dimensions.balances.exchange_rate, null);
  assert.equal(report.dimensions.balances.exchange_deferred, 'until_V06_frozen');
  assert.ok(report.dimensions.entitlements.demo_orders >= 1);
  assert.ok(report.dimensions.entitlements.real_money_orders >= 1);
  assert.equal(report.dimensions.entitlements.purchased_entitlement_retained, true);

  const again = verifyMigration(data, { jobId: plan.job_id, plan, actorId: 'tester', at: AT });
  assert.equal(again.idempotent, true);
  assert.deepEqual(again.report, report, '不重写历史结论、不抹平差异');

  // 未完成全部批次时拒绝校验，不伪造半份报告。
  const partialData = blank();
  const partialPlan = planOf(sampleLegacyFixture(), 'w10_partial');
  applyMigrationBatch(partialData, { jobId: partialPlan.job_id, batchId: 'identity', plan: partialPlan, tenantId: TENANT, actorId: 'tester', at: AT });
  const incomplete = verifyMigration(partialData, { jobId: partialPlan.job_id, plan: partialPlan, actorId: 'tester', at: AT });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.code, 'MIGRATION_BATCHES_INCOMPLETE');
  assert.ok(incomplete.pending_batches.includes('ledger_order'));
});

test('W10 领域：差异不抹平（文件/引用/余额/权益/隔离队列单列）且差异未解拒绝切换', () => {
  const fixture = sampleLegacyFixture({
    unknownOwner: true, missingVersion: true, imbalancedOrder: true, hashMismatch: true,
  });
  fixture.credit_lots.l1.exchange_rate = 2;
  const data = blank();
  const plan = planOf(fixture, 'w10_discrepancies');
  applyAll(data, plan);
  const verified = verifyMigration(data, { jobId: plan.job_id, plan, actorId: 'tester', at: AT });
  assert.equal(verified.ok, true);
  const report = verified.report;
  assert.equal(report.balanced, false);
  const codes = report.discrepancies.map(item => item.code);
  for (const code of ['FILE_HASH_INVALID', 'LEGACY_REFERENCE_UNRESOLVED', 'EXCHANGE_RATE_FORBIDDEN',
    'ORDER_AMOUNT_MISMATCH', 'UNKNOWN_OWNER_ISOLATED']) {
    assert.ok(codes.includes(code), `差异单列 ${code}`);
  }
  assert.ok(report.discrepancies.every(item => item.detail && item.dimension), '逐笔可解释，不以迁移调整无依据抹平');

  const cutover = simulateCutover(data, { jobId: plan.job_id, actorId: 'tester', at: AT });
  assert.equal(cutover.ok, false);
  assert.equal(cutover.code, 'MIGRATION_DISCREPANCIES_UNRESOLVED');
  assert.equal(cutover.discrepancy_count, report.discrepancies.length);
});

test('W10 领域/T18：切换演练与三情形回滚（禁止盲恢复旧备份、增量按唯一 ID 回放）', () => {
  const data = blank();
  const plan = planOf(sampleLegacyFixture(), 'w10_rollback');
  applyAll(data, plan);
  verifyMigration(data, { jobId: plan.job_id, plan, actorId: 'tester', at: AT });

  // 情形 1：切换前失败 → 停迁移、映射保留、旧系统继续。
  const before = planRollback(data, { jobId: plan.job_id, actorId: 'tester', at: AT });
  assert.equal(before.ok, true);
  assert.equal(before.strategy, 'stop_and_keep_maps');
  assert.equal(before.old_system_continues, true);
  assert.equal(before.backup_restore_forbidden, false);
  assert.ok(before.maps_retained > 0);
  assert.equal(before.production_data_touched, false);

  const cut = simulateCutover(data, { jobId: plan.job_id, actorId: 'tester', at: AT });
  assert.equal(cut.ok, true);
  assert.equal(data.v2_migration_jobs[plan.job_id].state, 'cutover');
  assert.ok(cut.cutover.last_event_id.startsWith('evt_'));
  assert.ok(cut.cutover.backup_point.startsWith('bak_'));
  assert.equal(cut.cutover.rehearsal, true);
  const repeat = simulateCutover(data, { jobId: plan.job_id, actorId: 'tester', at: AT });
  assert.equal(repeat.idempotent, true, '重复切换不产生第二个切换点');

  // 情形 2：切换后尚无新写 → 回原入口并恢复队列。
  const noWrites = planRollback(data, { jobId: plan.job_id, actorId: 'tester', at: AT, newWrites: [] });
  assert.equal(noWrites.strategy, 'direct_return_to_old_entry');
  assert.equal(noWrites.resume_queue, true);
  assert.equal(noWrites.backup_restore_forbidden, false);

  // 情形 3：切换后已有新订单/任务/权益写 → 禁止简单恢复旧备份。
  const withWrites = planRollback(data, {
    jobId: plan.job_id, actorId: 'tester', at: AT,
    newWrites: [{ id: 'new_order_1' }, { id: 'new_task_2' }, { id: 'new_entitlement_3' }],
  });
  assert.equal(withWrites.strategy, 'incremental_preservation_required');
  assert.equal(withWrites.backup_restore_forbidden, true);
  assert.equal(withWrites.replay_required, true);
  assert.equal(withWrites.reconcile_orders_and_balances_required, true);
  assert.equal(withWrites.incremental_count, 3);
  assert.deepEqual(withWrites.incremental_ids, ['new_order_1', 'new_task_2', 'new_entitlement_3']);
  assert.equal(withWrites.production_data_touched, false);
  assert.equal(data.v2_migration_jobs[plan.job_id].state, 'cutover', '已有新写时不盲目回切');
  assert.ok(Object.keys(data.v2_migration_maps).length > 0, '原始映射与证据保留');
  assert.ok(data.v2_migration_jobs[plan.job_id].history.some(item => item.action === 'rollback_plan'));
});

test('W10 领域：跨租户隔离（作业/报告按 404 不泄漏存在性）', () => {
  const data = blank();
  const plan = planOf(sampleLegacyFixture(), 'w10_tenant');
  applyAll(data, plan);
  const verified = verifyMigration(data, { jobId: plan.job_id, plan, actorId: 'tester', at: AT });
  const reportId = verified.report.id;

  assert.equal(getMigrationJob(data, TENANT, plan.job_id).ok, true);
  assert.equal(getMigrationJob(data, OTHER, plan.job_id).ok, false);
  assert.equal(getMigrationJob(data, OTHER, plan.job_id).code, 'MIGRATION_JOB_NOT_FOUND');
  assert.equal(getMigrationReport(data, OTHER, reportId).ok, false);
  assert.equal(getMigrationReport(data, OTHER, reportId).code, 'MIGRATION_REPORT_NOT_FOUND');
  assert.equal(listMigrationJobs(data, OTHER).total, 0);
  assert.equal(listMigrationReports(data, OTHER).total, 0);
  assert.equal(listMigrationMaps(data, OTHER, plan.job_id).ok, false);
  assert.equal(listQuarantine(data, OTHER, plan.job_id).ok, false);
  assert.equal(listMigrationCheckpoints(data, OTHER, plan.job_id).ok, false);
  assert.equal(listMigrationMaps(data, TENANT, plan.job_id).total, plan.maps.length);

  // 计划与作业绑定不一致一律拒绝，防止用另一份夹具覆盖同一作业。
  const otherPlan = planOf(sampleLegacyFixture({ unknownOwner: true }), plan.job_id);
  const mismatch = applyMigrationBatch(data, {
    jobId: plan.job_id, batchId: 'identity', plan: otherPlan, tenantId: TENANT, actorId: 'tester', at: AT,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'MIGRATION_PLAN_MISMATCH');
});

// ================================================================ HTTP 集成

test('W10 HTTP：契约、未认证 401、CSRF 拒绝、跨租户 404 不泄漏存在性', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w10-owner@example.test', 'W10 店主空间');
  const other = await register(port, 'w10-other@example.test', 'W10 另一空间');

  const contract = await request(port, '/api/v2/migration/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200);
  assert.equal(contract.json.module, 'V2-W10');
  assert.equal(contract.json.rehearsal, true);
  assert.equal(contract.json.real_money, false);

  const anon = await request(port, '/api/v2/migration/contract');
  assert.equal(anon.status, 401);
  const noCsrf = await request(port, '/api/v2/migration/plans', {
    method: 'POST', headers: { Cookie: `qtb_session=${owner.token}` }, body: { job_id: 'w10_csrf' },
  });
  assert.equal(noCsrf.status, 403, 'CSRF 拒绝');

  const planRes = await request(port, '/api/v2/migration/plans', {
    method: 'POST', headers: auth(owner), body: { job_id: 'w10_cross' },
  });
  assert.equal(planRes.status, 200, JSON.stringify(planRes.json));
  const apply = await request(port, '/api/v2/migration/batches/identity/apply', {
    method: 'POST', headers: auth(owner), body: { job_id: 'w10_cross' },
  });
  assert.equal(apply.status, 200, JSON.stringify(apply.json));
  const cross = await request(port, '/api/v2/migration/jobs/w10_cross', { headers: auth(other) });
  assert.equal(cross.status, 404, '跨租户作业 404 不泄漏存在性');
  assert.equal(cross.json.code, 'MIGRATION_JOB_NOT_FOUND');
});

test('W10 HTTP：dissolve_and_delete 仅店主 — 同租户 editor 写操作 403、只读契约 200', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w10-role@example.test', 'W10 权限店主');
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  const editor = await register(port, 'w10-editor@example.test', 'W10 权限编辑');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w10-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port,
    `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
      method: 'POST', headers: auth(editor), body: { token: invite.json.token },
    });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });

  const writes = [
    ['/api/v2/migration/plans', { job_id: 'w10_editor' }],
    ['/api/v2/migration/batches/identity/apply', { job_id: 'w10_editor' }],
    ['/api/v2/migration/verify', { job_id: 'w10_editor' }],
    ['/api/v2/migration/cutover', { job_id: 'w10_editor' }],
    ['/api/v2/migration/rollback', { job_id: 'w10_editor' }],
  ];
  for (const [route, body] of writes) {
    const res = await request(port, route, { method: 'POST', headers: editorHeaders, body });
    assert.equal(res.status, 403, `${route}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.code, 'FORBIDDEN');
    assert.equal(res.json.details?.operation, 'dissolve_and_delete');
    assert.equal(res.json.details?.v2_role, 'editor');
    assert.equal(res.json.details?.mode, false);
  }
  const read = await request(port, '/api/v2/migration/contract', { headers: editorHeaders });
  assert.equal(read.status, 200);
  const jobs = await request(port, '/api/v2/migration/jobs', { headers: editorHeaders });
  assert.equal(jobs.status, 200);
});

test('W10 HTTP：计划→四批次→四类对账→报告→切换→回滚全链 + 4 表持久化 schema_version=1', async t => {
  const { port, dir } = await running(t);
  const owner = await register(port, 'w10-chain@example.test', 'W10 全链空间');
  const body = { job_id: 'w10_http_chain' };

  const plan = await request(port, '/api/v2/migration/plans', { method: 'POST', headers: auth(owner), body });
  assert.equal(plan.status, 200, JSON.stringify(plan.json));
  assert.equal(plan.json.plan.rehearsal, true);
  assert.equal(plan.json.plan.production_data_touched, false);
  assert.deepEqual(plan.json.plan.batches.map(b => b.id), BATCH_IDS);

  for (const batchId of BATCH_IDS) {
    const res = await request(port, `/api/v2/migration/batches/${batchId}/apply`, {
      method: 'POST', headers: auth(owner), body,
    });
    assert.equal(res.status, 200, `${batchId}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.applied, true);
  }
  const maps = await request(port, '/api/v2/migration/maps?job_id=w10_http_chain', { headers: auth(owner) });
  assert.equal(maps.status, 200);
  assert.ok(maps.json.total > 20);
  const quarantine = await request(port, '/api/v2/migration/quarantine?job_id=w10_http_chain', { headers: auth(owner) });
  assert.equal(quarantine.json.total, 0);
  const checkpoints = await request(port, '/api/v2/migration/checkpoints?job_id=w10_http_chain', { headers: auth(owner) });
  assert.equal(checkpoints.json.total, 4);
  assert.ok(checkpoints.json.checkpoints.every(ck => ck.state === 'applied'));

  const verify = await request(port, '/api/v2/migration/verify', { method: 'POST', headers: auth(owner), body });
  assert.equal(verify.status, 200, JSON.stringify(verify.json));
  assert.equal(verify.json.report.balanced, true);
  assert.deepEqual(verify.json.report.discrepancies, []);
  const reports = await request(port, '/api/v2/migration/reports', { headers: auth(owner) });
  assert.equal(reports.json.total, 1);
  const reportDetail = await request(port, `/api/v2/migration/reports/${verify.json.report.id}`, { headers: auth(owner) });
  assert.equal(reportDetail.status, 200);
  assert.equal(reportDetail.json.report.rehearsal, true);

  const cutover = await request(port, '/api/v2/migration/cutover', { method: 'POST', headers: auth(owner), body });
  assert.equal(cutover.status, 200, JSON.stringify(cutover.json));
  assert.equal(cutover.json.cutover.rehearsal, true);
  const rollback = await request(port, '/api/v2/migration/rollback', {
    method: 'POST', headers: auth(owner),
    body: { job_id: 'w10_http_chain', new_writes: [{ id: 'new_order_1' }] },
  });
  assert.equal(rollback.status, 200);
  assert.equal(rollback.json.strategy, 'incremental_preservation_required');
  assert.equal(rollback.json.backup_restore_forbidden, true);

  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.schema_version, 1);
  for (const table of W10_TABLES) assert.equal(typeof onDisk[table], 'object', `${table} 落盘`);
  assert.equal(Object.keys(onDisk.v2_migration_jobs).length, 1);
  assert.equal(Object.keys(onDisk.v2_migration_reports).length, 1);
  assert.equal(typeof onDisk.v2_subscription_orders, 'object', 'W09 表保留');
  assert.equal(typeof onDisk.v2_production_jobs, 'object', 'W08 表保留');
});

test('W10 HTTP：故障注入批次失败落盘、T17 重跑续跑、差异未解拒绝切换', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w10-fault@example.test', 'W10 故障空间');

  // 故障注入：content 批次失败但映射/断点/证据落盘，rerun 后 apply 完成。
  const failedBody = { job_id: 'w10_fault_job' };
  const failed = await request(port, '/api/v2/migration/batches/content/apply', {
    method: 'POST', headers: auth(owner), body: { ...failedBody, inject_failure: true },
  });
  assert.equal(failed.status, 200, JSON.stringify(failed.json));
  assert.equal(failed.json.failed, true);
  assert.equal(failed.json.checkpoint.state, 'failed');
  const ck = await request(port, '/api/v2/migration/checkpoints?job_id=w10_fault_job', { headers: auth(owner) });
  assert.equal(ck.json.checkpoints[0].state, 'failed');
  const rerun = await request(port, '/api/v2/migration/batches/content/rerun', {
    method: 'POST', headers: auth(owner), body: failedBody,
  });
  assert.equal(rerun.status, 200);
  assert.equal(rerun.json.rerun, true);
  const reapplied = await request(port, '/api/v2/migration/batches/content/apply', {
    method: 'POST', headers: auth(owner), body: failedBody,
  });
  assert.equal(reapplied.status, 200);
  assert.equal(reapplied.json.applied, true);
  assert.equal(reapplied.json.written_maps, 0, '重跑不重复写映射');

  // 差异夹具：四类对账 balanced=false，切换被拒绝。
  const diffBody = { job_id: 'w10_diff_job', fixture_options: { imbalanced_order: true, unknown_owner: true } };
  for (const batchId of BATCH_IDS) {
    const res = await request(port, `/api/v2/migration/batches/${batchId}/apply`, {
      method: 'POST', headers: auth(owner), body: diffBody,
    });
    assert.equal(res.status, 200, `${batchId}: ${JSON.stringify(res.json)}`);
  }
  const verify = await request(port, '/api/v2/migration/verify', { method: 'POST', headers: auth(owner), body: diffBody });
  assert.equal(verify.status, 200);
  assert.equal(verify.json.report.balanced, false);
  assert.ok(verify.json.report.discrepancies.some(item => item.code === 'ORDER_AMOUNT_MISMATCH'));
  const cutover = await request(port, '/api/v2/migration/cutover', { method: 'POST', headers: auth(owner), body: diffBody });
  assert.equal(cutover.status, 409);
  assert.equal(cutover.json.code, 'MIGRATION_DISCREPANCIES_UNRESOLVED');
});

// ================================================================ CLI 演练

test('W10 CLI：隔离目录 --all 全链成功；生产数据目录被守卫拒绝（B04）', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-migration-rehearsal-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, '--data-dir', dir, '--all'], {
    env: { ...process.env, CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD: '1000000' },
  });
  assert.equal(stderr, '');
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 600));
  assert.equal(result.rehearsal, true);
  assert.equal(result.real_money, false);
  assert.equal(result.production_data_touched, false);
  assert.equal(result.commands, 7, 'plan + 4 apply + verify + report');
  assert.equal(result.results.length, 7);
  assert.ok(result.results.every(item => item.ok === true));
  const reportResult = result.results[result.results.length - 1];
  assert.ok(reportResult.total >= 1, '四类对账报告落盘');
  const onDisk = JSON.parse(await readFile(path.join(dir, 'data.json'), 'utf8'));
  assert.equal(onDisk.schema_version, 1);
  assert.equal(Object.keys(onDisk.v2_migration_reports).length >= 1, true);

  // B04 守卫：非隔离目录一律拒绝，绝不触碰生产数据。
  const prodDir = await mkdtemp(path.join(os.tmpdir(), 'production-data-'));
  t.after(async () => rm(prodDir, { recursive: true, force: true }));
  let rejected = null;
  try {
    await execFileAsync(process.execPath, [CLI, '--data-dir', prodDir, '--plan']);
  } catch (error) {
    rejected = error;
  }
  assert.ok(rejected, '生产目录必须被拒绝');
  const rejectedBody = JSON.parse(rejected.stdout);
  assert.equal(rejectedBody.ok, false);
  assert.equal(rejectedBody.code, 'MIGRATION_PRODUCTION_DIR_FORBIDDEN');
  assert.equal(rejectedBody.status, 403);
  const untouched = await readFile(path.join(prodDir, 'data.json'), 'utf8').catch(() => null);
  assert.equal(untouched, null, '守卫拒绝时未写入任何数据文件');
});
