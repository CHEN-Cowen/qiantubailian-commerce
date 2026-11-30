#!/usr/bin/env node
/**
 * V2.0 W10 / P0-09：存量迁移演练 CLI（本地模拟 legacy 夹具口径）。
 *
 * 命令占位来自 docs/v2-implementation/MIGRATION.md：
 *   QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --plan
 *   QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --apply --batch <id>
 *   QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --verify
 *
 * 边界（B04）：只允许作用于 basename 以 v2-migration-rehearsal 开头的隔离目录；
 * 拒绝生产 runtime/data.json；只接受构造的模拟 legacy 夹具；不产生真实费用；
 * 不改写 legacy、不写业务 V2 表、不触碰生产数据。生产迁移/删除/重写需独立上线授权。
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createStore } from '../src/store.mjs';
import {
  MIGRATION_BATCHES, sampleLegacyFixture, buildMigrationPlan, applyMigrationBatch,
  rerunMigrationBatch, verifyMigration, simulateCutover, planRollback,
  listMigrationReports, listMigrationJobs, listMigrationMaps, listQuarantine,
  listMigrationCheckpoints,
} from '../src/v2/migration.mjs';
import { lookupErrorCode } from '../src/v2/error-contract.mjs';

function parseArgs(argv) {
  const flags = new Set(['plan', 'apply', 'verify', 'report', 'jobs', 'maps', 'quarantine',
    'checkpoints', 'cutover', 'rollback', 'rerun', 'all', 'help']);
  const result = {};
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;
    const key = raw.slice(2);
    if (flags.has(key)) { result[key] = true; continue; }
    result[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '';
  }
  return result;
}

function output(payload, exitCode = 0) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = exitCode;
}

function fail(code, extra = {}) {
  const meta = lookupErrorCode(code);
  output({ ok: false, code, status: meta.status, action: meta.action, rehearsal: true, ...extra }, 1);
}

async function loadFixture(args) {
  if (!args.fixture) return sampleLegacyFixture();
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path.resolve(args.fixture), 'utf8'));
  } catch {
    return { error: 'MIGRATION_FIXTURE_INVALID' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'MIGRATION_FIXTURE_INVALID' };
  return parsed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || Object.keys(args).length === 0) {
    output({
      ok: true, module: 'V2-W10 / P0-09 迁移演练 CLI', rehearsal: true, real_money: false,
      usage: 'QTB_DATA_DIR=<隔离目录> node scripts/v2-migrate.mjs [--plan|--all|--apply --batch <id>|--verify|--report|--cutover|--rollback|--jobs|--maps|--quarantine|--checkpoints]',
      batches: MIGRATION_BATCHES.map(b => b.id),
      guard: '数据目录 basename 必须以 v2-migration-rehearsal 开头；生产数据目录被拒绝（B04）',
    });
    return;
  }

  // B04 守卫：只允许隔离演练目录，绝不碰生产 runtime/data.json。
  const dir = args['data-dir'] ?? process.env.QTB_DATA_DIR ?? '';
  if (!dir || !/^v2-migration-rehearsal/i.test(path.basename(path.resolve(dir)))) {
    fail('MIGRATION_PRODUCTION_DIR_FORBIDDEN', { data_dir: dir || null });
    return;
  }

  const fixture = await loadFixture(args);
  if (fixture?.error) { fail(fixture.error); return; }
  const tenantId = args.tenant ?? process.env.QTB_MIGRATION_TENANT ?? 'rehearsal_scope';
  const actorId = 'migration_cli';
  const at = args.at ?? new Date().toISOString();
  const jobId = args['job-id'] ?? undefined;
  const plan = buildMigrationPlan(fixture, { jobId, at });
  if (!plan.ok) { fail(plan.code); return; }
  const id = plan.job_id;
  const store = createStore({ dir: path.resolve(dir) });
  const mutate = fn => store.mutate(fn);
  const base = { jobId: id, tenantId, actorId, at };

  const commands = [];
  if (args.all) {
    commands.push('plan', ...MIGRATION_BATCHES.map(b => `apply:${b.id}`), 'verify', 'report');
  } else {
    if (args.plan) commands.push('plan');
    if (args.apply) commands.push(`apply:${args.batch ?? ''}`);
    if (args.rerun) commands.push(`rerun:${args.batch ?? ''}`);
    if (args.verify) commands.push('verify');
    if (args.report) commands.push('report');
    if (args.jobs) commands.push('jobs');
    if (args.maps) commands.push('maps');
    if (args.quarantine) commands.push('quarantine');
    if (args.checkpoints) commands.push('checkpoints');
    if (args.cutover) commands.push('cutover');
    if (args.rollback) commands.push('rollback');
  }
  if (commands.length === 0) commands.push('plan');

  const results = [];
  for (const command of commands) {
    const [name, batchId] = command.split(':');
    let result;
    if (name === 'plan') {
      result = { ok: true, command: 'plan', rehearsal: true, job_id: id, plan };
    } else if (name === 'apply') {
      result = await mutate(data => applyMigrationBatch(data, {
        ...base, plan, batchId, injectFailure: args['inject-failure'] === 'true',
      }));
    } else if (name === 'rerun') {
      result = await mutate(data => rerunMigrationBatch(data, { ...base, batchId }));
    } else if (name === 'verify') {
      result = await mutate(data => verifyMigration(data, { ...base, plan }));
    } else if (name === 'report') {
      result = await store.read(data => listMigrationReports(data, tenantId));
    } else if (name === 'jobs') {
      result = await store.read(data => listMigrationJobs(data, tenantId));
    } else if (name === 'maps') {
      result = await store.read(data => listMigrationMaps(data, tenantId, id, { status: args.status || null }));
    } else if (name === 'quarantine') {
      result = await store.read(data => listQuarantine(data, tenantId, id));
    } else if (name === 'checkpoints') {
      result = await store.read(data => listMigrationCheckpoints(data, tenantId, id));
    } else if (name === 'cutover') {
      result = await mutate(data => simulateCutover(data, base));
    } else if (name === 'rollback') {
      let newWrites = [];
      if (args['new-writes']) {
        try { newWrites = JSON.parse(args['new-writes']); } catch { newWrites = [{ id: String(args['new-writes']) }]; }
      }
      if (!Array.isArray(newWrites)) newWrites = [newWrites];
      result = await mutate(data => planRollback(data, { ...base, newWrites }));
    } else {
      result = { ok: false, code: 'MIGRATION_BATCH_NOT_FOUND', command };
    }
    results.push({ command, ...result });
    if (!result.ok) {
      output({
        ok: false, code: result.code, status: lookupErrorCode(result.code).status,
        failed_command: command, results, rehearsal: true, real_money: false,
        production_data_touched: false,
      }, 1);
      return;
    }
  }

  output({
    ok: true, module: 'V2-W10 / P0-09', job_id: id, tenant_id: tenantId,
    data_dir: path.resolve(dir),
    rehearsal: true, real_money: false, production_data_touched: false,
    source_snapshot_hash: plan.source_snapshot_hash,
    commands: commands.length, results,
    note: '四类对账与回滚策略均为模拟夹具演练；生产迁移/删除/重写、真实灰度切换需 B04 独立上线授权',
  });
}

main().catch(error => {
  output({ ok: false, code: 'MIGRATION_FIXTURE_INVALID', message: String(error?.message ?? error), rehearsal: true }, 1);
});
