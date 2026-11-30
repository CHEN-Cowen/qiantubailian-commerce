/**
 * V2.0 W10 / P0-09：存量迁移演练（本地模拟 legacy 夹具口径）。
 *
 * 依据：04 文档第 3 节 P0-09「旧数据映射、legacy 兼容、演练、增量切换和回滚」、
 * 出口「文件/引用/余额/权益对账报告、恢复演练」；第 7 节 T17 / T18；
 * 03 文档第 7 节 7.1 映射表 / 7.2 执行顺序 / 7.3 回滚；MIGRATION.md。
 *
 * 边界（不得越过）：
 * - 只写 4 张迁移演练表，不改写 legacy 表、不写业务 V2 表、不触碰生产 runtime/data.json。
 * - V06 存量归属与历史订单权益、旧额度单位兑换比率未冻结 → 不决定归属、不臆造兑换、
 *   不补造历史版本/模型参数；未知归属进隔离队列且不发给任一新账户。
 * - 差异单列 discrepancies 不抹平，禁止以「迁移调整」无依据填平。
 * - 本模块全部动作恒标 rehearsal:true / real_money:false / production_data_touched:false；
 *   生产数据迁移/删除/重写、真实灰度切换、真实恢复演练属 B04 独立上线授权项。
 */
import { createHash } from 'node:crypto';

export const W10_TABLES = Object.freeze([
  'v2_migration_jobs', 'v2_migration_maps', 'v2_migration_checkpoints', 'v2_migration_reports',
]);

export const MIGRATION_RULE_VERSION = 'v2-migration-rehearsal.1';
export const MIGRATION_JOB_STATES = Object.freeze([
  'planned', 'applying', 'verified', 'cutover', 'failed',
]);
export const MIGRATION_MAP_STATUSES = Object.freeze([
  'mapped', 'quarantined', 'legacy_unresolved',
]);

/** 03 文档 7.2：身份/空间映射 → 商品与素材 → 快照/任务/内容 → 账本与订单。 */
export const MIGRATION_BATCHES = Object.freeze([
  Object.freeze({ id: 'identity', label: '身份 / 空间 / 成员', tables: Object.freeze(['accounts', 'tenants', 'members']) }),
  Object.freeze({ id: 'product_asset', label: '商品与素材', tables: Object.freeze(['projects', 'truth_versions', 'sku_profiles', 'assets', 'blobs']) }),
  Object.freeze({
    id: 'content', label: '快照 / 任务 / 内容 / 依赖',
    tables: Object.freeze(['specs', 'runs', 'generation_records', 'quality_reports', 'image_dependencies', 'change_orders']),
  }),
  Object.freeze({
    id: 'ledger_order', label: '账本与订单',
    tables: Object.freeze(['credit_accounts', 'credit_lots', 'credit_entries', 'credit_reservations', 'billing_orders', 'payment_events', 'exports']),
  }),
]);

/** 03 文档 7.1 七类旧数据 → 目标命名空间（只产出映射，不写业务表）。 */
export const MIGRATION_NAMESPACES = Object.freeze({
  accounts: 'identity', tenants: 'identity', members: 'identity',
  projects: 'product', truth_versions: 'product', sku_profiles: 'product',
  assets: 'asset', blobs: 'asset',
  specs: 'content', runs: 'content', generation_records: 'content', quality_reports: 'content',
  image_dependencies: 'dependency', change_orders: 'dependency',
  credit_accounts: 'ledger', credit_lots: 'ledger', credit_entries: 'ledger', credit_reservations: 'ledger',
  billing_orders: 'order', payment_events: 'order', exports: 'order',
});

/** 引用闭合规则：原依据缺失标 legacy_unresolved，不绑当前最新版冒充历史。 */
const REFERENCE_RULES = Object.freeze({
  members: [{ field: 'tenant_id', target: 'tenants' }, { field: 'account_id', target: 'accounts' }],
  truth_versions: [{ field: 'project_id', target: 'projects' }],
  sku_profiles: [{ field: 'project_id', target: 'projects' }],
  assets: [{ field: 'tenant_id', target: 'tenants' }],
  specs: [{ field: 'project_id', target: 'projects' }],
  runs: [{ field: 'project_id', target: 'projects' }, { field: 'spec_id', target: 'specs' }],
  generation_records: [{ field: 'run_id', target: 'runs' }],
  quality_reports: [{ field: 'run_id', target: 'runs' }],
  image_dependencies: [{ field: 'version_id', target: 'truth_versions' }, { field: 'asset_id', target: 'assets' }],
  change_orders: [{ field: 'project_id', target: 'projects' }, { field: 'base_version_id', target: 'truth_versions' }],
  credit_lots: [{ field: 'account_id', target: 'credit_accounts' }],
  credit_entries: [{ field: 'lot_id', target: 'credit_lots' }],
  credit_reservations: [{ field: 'lot_id', target: 'credit_lots' }],
  billing_orders: [{ field: 'tenant_id', target: 'tenants' }],
  payment_events: [{ field: 'order_id', target: 'billing_orders' }],
  exports: [{ field: 'run_id', target: 'runs' }, { field: 'tenant_id', target: 'tenants' }],
});

/** 期望字段：缺字段标 unknown，不补造历史事实。 */
const EXPECTED_FIELDS = Object.freeze({
  tenants: ['workspace_type'], accounts: ['tenant_id'], members: ['tenant_id', 'account_id'],
  projects: ['tenant_id'], truth_versions: ['project_id'], sku_profiles: ['project_id'],
  assets: ['tenant_id', 'sha256'], blobs: ['tenant_id', 'hash'],
  credit_lots: ['account_id', 'unit'], billing_orders: ['tenant_id', 'amount_cents'],
});

export const MIGRATION_UNFROZEN = Object.freeze([
  'V06 实际存量归属与历史订单权益',
  '旧额度单位兑换比率（未批准时保留 legacy_unit 与兼容消费路径，禁止清零）',
  'V07 服务容量 / 延迟目标 / RPO / RTO',
  'V08 点数有效期 / 取消退款 / 资产删除保留',
  'B04 生产迁移与回滚窗口（生产动作为未授权项）',
]);

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function stableHash(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function ensureTables(data) {
  for (const table of W10_TABLES) {
    if (!data[table] || typeof data[table] !== 'object' || Array.isArray(data[table])) data[table] = {};
  }
  return data;
}

function ok(extra) { return { ok: true, ...extra }; }
function fail(code, extra) { return { ok: false, code, ...(extra ?? {}) }; }
function atOf(options) { return options.at ?? new Date().toISOString(); }

function ownerOf(row) {
  return row?.tenant_id ?? row?.workspace_id ?? row?.owner_tenant_id ?? null;
}

function rowsOf(source, table) {
  const rows = source?.[table];
  return rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : {};
}

/**
 * 归属解析（03 文档 7.1）：legacy 记录不一定自带 tenant_id，归属可沿引用链间接确认
 * （truth_versions → projects、runs → specs → projects、payment_events → billing_orders、
 * credit_lots → credit_accounts 等）。只有整条链都解析不到才判未知归属进隔离队列：
 * 既不把本可确认归属的历史记录误隔离，也不把无法确认租户的文件发给任一新账户。
 */
function resolveOwner(source, table, id, seen = new Set()) {
  const key = `${table}:${id}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const row = rowsOf(source, table)[id];
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const direct = ownerOf(row);
  if (direct) return direct;
  if (table === 'tenants') return row.id ?? null;
  for (const rule of REFERENCE_RULES[table] ?? []) {
    const value = row[rule.field];
    if (value === undefined || value === null || value === '') continue;
    const inherited = resolveOwner(source, rule.target, String(value), seen);
    if (inherited) return inherited;
  }
  return null;
}

/**
 * 构造的模拟 legacy 夹具（不是真实存量数据）。默认自洽（balanced=true）；
 * options 用于故障注入：unknownOwner / missingVersion / imbalancedOrder / hashMismatch / unknownWorkspace。
 */
export function sampleLegacyFixture(options = {}) {
  const h1 = 'a'.repeat(64);
  const h2 = 'b'.repeat(64);
  const fixture = {
    schema_version: 1,
    rehearsal: true,
    note: '构造的模拟 legacy 夹具，不是真实存量数据；本地无存量样本（F03）',
    accounts: {
      acc_a: { id: 'acc_a', tenant_id: 'tenant_a', email: 'a@example.test' },
      acc_b: { id: 'acc_b', tenant_id: 'tenant_b', email: 'b@example.test' },
    },
    tenants: {
      tenant_a: { id: 'tenant_a', name: '空间 A', workspace_type: 'personal' },
      tenant_b: { id: 'tenant_b', name: '空间 B', workspace_type: 'shop' },
    },
    members: {
      mem_a: { id: 'mem_a', tenant_id: 'tenant_a', account_id: 'acc_a', role: 'owner' },
      mem_b: { id: 'mem_b', tenant_id: 'tenant_b', account_id: 'acc_b', role: 'editor' },
    },
    projects: {
      p1: { id: 'p1', tenant_id: 'tenant_a', name: '商品一' },
      p2: { id: 'p2', tenant_id: 'tenant_b', name: '商品二' },
    },
    truth_versions: {
      tv1: { id: 'tv1', project_id: 'p1', version: 1, facts: { material: '棉' } },
      tv2: { id: 'tv2', project_id: 'p2', version: 1, facts: { material: '麻' } },
    },
    sku_profiles: { sp1: { id: 'sp1', project_id: 'p1', sku_code: 'RED-L' } },
    assets: {
      a1: { id: 'a1', tenant_id: 'tenant_a', sha256: h1, origin: 'merchant_upload' },
      a2: { id: 'a2', tenant_id: 'tenant_b', sha256: h2, origin: 'merchant_upload' },
    },
    blobs: { b1: { id: 'b1', tenant_id: 'tenant_a', hash: h1 } },
    specs: { s1: { id: 's1', project_id: 'p1' } },
    runs: { r1: { id: 'r1', project_id: 'p1', spec_id: 's1', state: 'completed' } },
    generation_records: { g1: { id: 'g1', run_id: 'r1', model_version: null } },
    quality_reports: { q1: { id: 'q1', run_id: 'r1', verdict: 'unknown' } },
    image_dependencies: { d1: { id: 'd1', version_id: 'tv1', asset_id: 'a1' } },
    change_orders: { c1: { id: 'c1', project_id: 'p1', base_version_id: 'tv1', state: 'published' } },
    credit_accounts: { ca1: { id: 'ca1', tenant_id: 'tenant_a', unit: '张', balance: 8 } },
    credit_lots: {
      l1: { id: 'l1', account_id: 'ca1', unit: '张', legacy_unit: '张', remaining: 5 },
      l2: { id: 'l2', account_id: 'ca1', unit: '张', legacy_unit: '张', remaining: 3 },
    },
    credit_entries: { e1: { id: 'e1', lot_id: 'l1', delta: 5 } },
    credit_reservations: { cr1: { id: 'cr1', lot_id: 'l2', amount: 1 } },
    billing_orders: {
      o1: { id: 'o1', tenant_id: 'tenant_a', amount_cents: 1900, currency: 'CNY', real_money: false, demo: true, status: 'paid' },
      o2: { id: 'o2', tenant_id: 'tenant_b', amount_cents: 6900, currency: 'CNY', real_money: true, demo: false, status: 'paid' },
    },
    payment_events: {
      pe1: { id: 'pe1', order_id: 'o1', amount_cents: 1900, currency: 'CNY' },
      pe2: { id: 'pe2', order_id: 'o2', amount_cents: 6900, currency: 'CNY' },
    },
    exports: { ex1: { id: 'ex1', run_id: 'r1', tenant_id: 'tenant_a', granted: true } },
  };
  if (options.unknownOwner) fixture.projects.p_unknown = { id: 'p_unknown', name: '归属未确认商品' };
  if (options.unknownWorkspace) fixture.tenants.tenant_b.workspace_type = 'unknown';
  // d_bad 自带 tenant_id：专测「缺失版本引用 → legacy_unresolved」，不混入未知归属隔离场景。
  if (options.missingVersion) fixture.image_dependencies.d_bad = { id: 'd_bad', tenant_id: 'tenant_a', version_id: 'tv_missing', asset_id: 'a1' };
  if (options.imbalancedOrder) fixture.payment_events.pe1.amount_cents = 999;
  if (options.hashMismatch) fixture.assets.a2.sha256 = 'not-a-sha256';
  return fixture;
}

/** 契约（只读）：规则版本、表、批次、命名空间与如实边界。 */
export function migrationContract() {
  return {
    module: 'V2-W10', package: 'P0-09',
    rule_version: MIGRATION_RULE_VERSION,
    testing: true, rehearsal: true, real_money: false, production_data_touched: false,
    tables: [...W10_TABLES],
    batches: MIGRATION_BATCHES.map(b => ({ id: b.id, label: b.label, tables: [...b.tables] })),
    namespaces: { ...MIGRATION_NAMESPACES },
    job_states: [...MIGRATION_JOB_STATES],
    map_statuses: [...MIGRATION_MAP_STATUSES],
    unfrozen: [...MIGRATION_UNFROZEN],
    note: '本地模拟 legacy 夹具演练；不改写 legacy、不写业务 V2 表、不触碰生产数据；差异单列不抹平；B04/V06 未解除。',
  };
}

/**
 * 反向兼容读取：旧记录缺字段标 unknown、缺失版本引用标 legacy_unresolved，不补造历史事实。
 */
export function readLegacyCompatible(source, table, id) {
  const rows = rowsOf(source, table);
  if (!Object.hasOwn(rows, id)) {
    return ok({ found: false, table, id, namespace: MIGRATION_NAMESPACES[table] ?? 'unknown', note: '记录不存在，不补造' });
  }
  const row = rows[id] ?? {};
  const unknown_fields = (EXPECTED_FIELDS[table] ?? [])
    .filter(field => row[field] === undefined || row[field] === null || row[field] === '');
  const legacy_unresolved = (REFERENCE_RULES[table] ?? [])
    .filter(rule => row[rule.field] !== undefined && row[rule.field] !== null && row[rule.field] !== ''
      && !Object.hasOwn(rowsOf(source, rule.target), String(row[rule.field])))
    .map(rule => ({ field: rule.field, target: rule.target, value: String(row[rule.field]) }));
  return ok({
    found: true, table, id, namespace: MIGRATION_NAMESPACES[table] ?? 'unknown',
    values: { ...row }, unknown_fields, legacy_unresolved,
    note: '缺字段标 unknown；原依据缺失标 legacy_unresolved，不绑当前最新版冒充历史',
  });
}

/**
 * 01｜只读盘点 + 版本化映射计划（纯计算，不落盘、不写业务表）。
 * 七类旧数据逐条产出确定性映射；未知归属进隔离队列；缺失引用标 legacy_unresolved；
 * 旧额度保留 legacy_unit + exchange_rate:null + deferred_until_V06_frozen；文件只核对哈希不复制。
 */
export function buildMigrationPlan(source, options = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return fail('MIGRATION_SOURCE_INVALID');
  const sourceHash = stableHash(source);
  const jobId = options.jobId ?? `mig_${sourceHash.slice(0, 20)}`;
  const at = atOf(options);
  const maps = [];
  const checks = { files: [], references: [], balances: [], orders: [], quarantine: [] };

  for (const batch of MIGRATION_BATCHES) {
    for (const table of batch.tables) {
      const rows = rowsOf(source, table);
      const rules = REFERENCE_RULES[table] ?? [];
      for (const [id, row] of Object.entries(rows)) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        const owner = resolveOwner(source, table, id);
        const unknownOwner = !owner || owner === 'unknown';
        const refs = [];
        for (const rule of rules) {
          const value = row[rule.field];
          if (value === undefined || value === null || value === '') continue;
          const resolved = Object.hasOwn(rowsOf(source, rule.target), String(value));
          refs.push({ field: rule.field, target: rule.target, value: String(value), resolved });
        }
        const unresolved = refs.filter(ref => !ref.resolved);
        const unknown_fields = (EXPECTED_FIELDS[table] ?? [])
          .filter(field => row[field] === undefined || row[field] === null || row[field] === '');
        const status = unknownOwner ? 'quarantined' : (unresolved.length ? 'legacy_unresolved' : 'mapped');
        const namespace = MIGRATION_NAMESPACES[table] ?? 'unknown';
        const fileHash = (table === 'assets' || table === 'blobs') ? (row.sha256 ?? row.hash ?? null) : null;
        const map = {
          map_key: `${jobId}:${table}:${id}`,
          job_id: jobId, batch_id: batch.id,
          source_namespace: table, source_id: id,
          target_namespace: namespace,
          target_id: `v2mig:${namespace}:${id}`,
          status,
          owner: owner ?? null,
          quarantine_reason: unknownOwner ? 'OWNER_UNKNOWN_V06_UNFROZEN' : null,
          legacy_unresolved: unresolved.map(ref => ({ ...ref, note: '原依据缺失，不绑当前最新版冒充历史' })),
          unknown_fields,
          evidence: {
            source_hash: stableHash(row),
            file_hash: fileHash,
            private_file_copied: false,
            legacy_unit: table.startsWith('credit_') ? (row.unit ?? row.legacy_unit ?? 'unknown') : null,
            exchange_rate: null,
            exchange_deferred: 'until_V06_frozen',
            demo_order: table === 'billing_orders' ? Boolean(row.demo) : null,
            real_money: table === 'billing_orders' ? Boolean(row.real_money) : null,
            purchased_entitlement_retained: table === 'exports' ? Boolean(row.granted) : null,
            rehearsal: true,
          },
        };
        maps.push(map);
        for (const ref of refs) checks.references.push({ map_key: map.map_key, ...ref });
        if (fileHash !== null) checks.files.push({ map_key: map.map_key, source_namespace: table, source_id: id, sha256: String(fileHash) });
        if (unknownOwner) checks.quarantine.push({ map_key: map.map_key, source_namespace: table, source_id: id, reason: 'OWNER_UNKNOWN_V06_UNFROZEN' });
        if (table === 'tenants' && (row.workspace_type === 'unknown' || !row.workspace_type)) {
          checks.quarantine.push({ map_key: map.map_key, source_namespace: table, source_id: id, reason: 'WORKSPACE_TYPE_UNKNOWN' });
        }
      }
    }
  }

  // 余额摘要：按原始单位分组，不做任何兑换（V06 未冻结）。
  for (const [lotId, lot] of Object.entries(rowsOf(source, 'credit_lots'))) {
    const account = rowsOf(source, 'credit_accounts')[lot?.account_id] ?? null;
    checks.balances.push({
      lot_id: lotId, account_id: lot?.account_id ?? null,
      unit: lot?.unit ?? lot?.legacy_unit ?? 'unknown',
      remaining: Number.isInteger(lot?.remaining) ? lot.remaining : null,
      account_balance: Number.isInteger(account?.balance) ? account.balance : null,
      exchange_rate: lot?.exchange_rate ?? null,
      legacy_unit_retained: true,
      exchange_deferred: 'until_V06_frozen',
    });
  }

  // 订单摘要：演示订单与真实付款分开；金额逐笔对照，不以总额相等掩盖差异。
  const events = Object.values(rowsOf(source, 'payment_events'));
  for (const [orderId, order] of Object.entries(rowsOf(source, 'billing_orders'))) {
    const event = events.find(item => item?.order_id === orderId) ?? null;
    checks.orders.push({
      order_id: orderId,
      amount_cents: Number.isInteger(order?.amount_cents) ? order.amount_cents : null,
      currency: order?.currency ?? null,
      event_amount_cents: Number.isInteger(event?.amount_cents) ? event.amount_cents : null,
      demo: Boolean(order?.demo),
      real_money: Boolean(order?.real_money),
      purchased_entitlement_retained: true,
    });
  }

  const counts = { mapped: 0, quarantined: 0, legacy_unresolved: 0 };
  for (const map of maps) counts[map.status] += 1;

  return ok({
    job_id: jobId,
    rule_version: MIGRATION_RULE_VERSION,
    source_snapshot_hash: sourceHash,
    at,
    rehearsal: true, real_money: false, production_data_touched: false,
    batches: MIGRATION_BATCHES.map(b => ({ id: b.id, label: b.label, tables: [...b.tables] })),
    maps, checks, counts,
    note: '只读盘点产出的确定性映射计划；未写任何业务表，未改写 legacy，未触碰生产数据',
  });
}

/**
 * 02｜按批次应用映射（同一 store.mutate 内）。checkpoint 幂等续跑：
 * 已 applied 直接返回 idempotent，不重复写映射；失败批次是正常业务结果（落盘 failed、
 * 保留已写映射与原始证据，可重跑），不在 mutate 内抛错回滚吞掉证据。
 */
export function applyMigrationBatch(data, options = {}) {
  ensureTables(data);
  const { jobId, batchId, plan, tenantId = 'rehearsal_scope', actorId = 'migration_cli' } = options;
  const at = atOf(options);
  const batch = MIGRATION_BATCHES.find(item => item.id === batchId);
  if (!batch) return fail('MIGRATION_BATCH_NOT_FOUND', { batch_id: batchId });
  if (!plan || plan.job_id !== jobId) return fail('MIGRATION_PLAN_MISMATCH');

  let job = data.v2_migration_jobs[jobId];
  if (!job) {
    job = {
      id: jobId, tenant_id: tenantId,
      source_snapshot_hash: plan.source_snapshot_hash,
      rule_version: MIGRATION_RULE_VERSION,
      state: 'planned', rehearsal: true, real_money: false, production_data_touched: false,
      created_at: at, created_by: actorId, attempts: 0, history: [],
    };
    data.v2_migration_jobs[jobId] = job;
  }
  if (job.source_snapshot_hash !== plan.source_snapshot_hash) return fail('MIGRATION_PLAN_MISMATCH');
  if (job.tenant_id !== tenantId) return fail('MIGRATION_JOB_NOT_FOUND');

  const checkpointId = `${jobId}:${batchId}`;
  const existing = data.v2_migration_checkpoints[checkpointId];
  if (existing && existing.state === 'applied') {
    return ok({ idempotent: true, applied: false, job_id: jobId, batch_id: batchId, checkpoint: existing });
  }
  const checkpoint = existing ?? {
    id: checkpointId, job_id: jobId, batch_id: batchId,
    state: 'pending', attempts: 0, history: [], written_maps: 0,
  };
  checkpoint.attempts += 1;
  checkpoint.history.push({ action: 'apply_attempt', at, actor_id: actorId });

  let written = 0;
  for (const map of plan.maps.filter(item => item.batch_id === batchId)) {
    // append-only：已有映射不覆盖（原始证据保留），重复执行结果一致。
    if (!Object.hasOwn(data.v2_migration_maps, map.map_key)) {
      data.v2_migration_maps[map.map_key] = { ...map, applied_at: at, applied_by: actorId };
      written += 1;
    }
  }
  checkpoint.written_maps = (checkpoint.written_maps ?? 0) + written;
  job.attempts += 1;

  const injectedFailure = Boolean(options.injectFailure);
  if (injectedFailure) {
    checkpoint.state = 'failed';
    checkpoint.failure = {
      code: 'MIGRATION_BATCH_INJECTED_FAILURE', at,
      note: '故障注入：批次失败，但已写映射、checkpoint 历史与原始证据全部保留，可重跑',
    };
    job.state = 'failed';
    job.history.push({ action: 'batch_failed', batch_id: batchId, at, actor_id: actorId, written_maps: written });
  } else {
    checkpoint.state = 'applied';
    checkpoint.applied_at = at;
    job.state = 'applying';
    job.history.push({ action: 'batch_applied', batch_id: batchId, at, actor_id: actorId, written_maps: written });
  }
  data.v2_migration_checkpoints[checkpointId] = checkpoint;
  return ok({
    applied: !injectedFailure, failed: injectedFailure, idempotent: false,
    written_maps: written, job_id: jobId, batch_id: batchId, checkpoint,
    rehearsal: true, production_data_touched: false,
  });
}

/**
 * T17｜失败批次重跑：只把 failed checkpoint 置回 pending，attempts/history/maps 不清零不删除；
 * 已成功批次拒绝重跑（不重复写映射）。调用方随后再次 apply 完成续跑。
 */
export function rerunMigrationBatch(data, options = {}) {
  ensureTables(data);
  const { jobId, batchId, actorId = 'migration_cli' } = options;
  const at = atOf(options);
  const job = data.v2_migration_jobs[jobId];
  if (!job) return fail('MIGRATION_JOB_NOT_FOUND');
  const checkpoint = data.v2_migration_checkpoints[`${jobId}:${batchId}`];
  if (!checkpoint) return fail('MIGRATION_CHECKPOINT_NOT_FOUND');
  if (checkpoint.state === 'applied') {
    return ok({ rerun: false, idempotent: true, checkpoint, note: '已成功批次不重跑，不重复写映射' });
  }
  if (checkpoint.state !== 'failed') return fail('MIGRATION_BATCH_NOT_RERUNNABLE');
  checkpoint.state = 'pending';
  checkpoint.history.push({
    action: 'rerun', at, actor_id: actorId,
    note: 'T17：attempts / history / 已写映射 / 原始证据全部保留，不清零、不删除、不伪造半份结论',
  });
  job.attempts += 1;
  job.state = 'applying';
  job.history.push({ action: 'rerun', batch_id: batchId, at, actor_id: actorId });
  return ok({ rerun: true, checkpoint, note: '随后再次 apply 完成断点续跑' });
}

/**
 * 03｜四类对账报告（文件 / 引用 / 余额 / 权益）。
 * 逐笔可解释、差异单列 discrepancies 不抹平、禁止以「迁移调整」无依据填平；
 * 同一计划重复 verify 幂等返回同一报告，不重写历史结论。
 */
export function verifyMigration(data, options = {}) {
  ensureTables(data);
  const { jobId, plan, actorId = 'migration_cli' } = options;
  const at = atOf(options);
  const job = data.v2_migration_jobs[jobId];
  if (!job) return fail('MIGRATION_JOB_NOT_FOUND');
  const pending = MIGRATION_BATCHES
    .filter(batch => data.v2_migration_checkpoints[`${jobId}:${batch.id}`]?.state !== 'applied')
    .map(batch => batch.id);
  if (pending.length) return fail('MIGRATION_BATCHES_INCOMPLETE', { pending_batches: pending });
  if (!plan || plan.job_id !== jobId || plan.source_snapshot_hash !== job.source_snapshot_hash) {
    return fail('MIGRATION_PLAN_MISMATCH');
  }
  const reportId = `migrpt_${stableHash({ jobId, snapshot: job.source_snapshot_hash, rule: MIGRATION_RULE_VERSION }).slice(0, 24)}`;
  if (Object.hasOwn(data.v2_migration_reports, reportId)) {
    return ok({ idempotent: true, report: data.v2_migration_reports[reportId] });
  }

  const discrepancies = [];
  const checks = plan.checks ?? { files: [], references: [], balances: [], orders: [], quarantine: [] };

  // 1) 文件：只核对哈希，不复制 blob（private_file_copied:false）。
  for (const file of checks.files ?? []) {
    if (!/^[0-9a-f]{64}$/.test(String(file.sha256))) {
      discrepancies.push({ code: 'FILE_HASH_INVALID', dimension: 'files', map_key: file.map_key, detail: '文件哈希不是 64 位小写十六进制，未复制文件、未发放给任一新账户' });
    }
  }
  // 2) 引用：原依据缺失不得绑当前最新版冒充历史。
  for (const ref of checks.references ?? []) {
    if (ref.resolved === false) {
      discrepancies.push({ code: 'LEGACY_REFERENCE_UNRESOLVED', dimension: 'references', map_key: ref.map_key, field: ref.field, target: ref.target, value: ref.value, detail: '原依据缺失，标 legacy_unresolved' });
    }
  }
  // 3) 余额：按原始单位逐笔核对，不做兑换；兑换比率未冻结时出现非 null 即差异。
  const balanceByAccount = new Map();
  for (const balance of checks.balances ?? []) {
    if (balance.exchange_rate !== null && balance.exchange_rate !== undefined) {
      discrepancies.push({ code: 'EXCHANGE_RATE_FORBIDDEN', dimension: 'balances', lot_id: balance.lot_id, detail: 'V06 未冻结，禁止臆造旧额度兑换比率' });
    }
    if (!Number.isInteger(balance.remaining) || balance.remaining < 0) {
      discrepancies.push({ code: 'BALANCE_INVALID', dimension: 'balances', lot_id: balance.lot_id, detail: '批次余额缺失或为负，原始单位余额不得清零' });
    }
    const key = balance.account_id ?? 'unknown';
    const acc = balanceByAccount.get(key) ?? { sum: 0, expected: balance.account_balance, unit: balance.unit };
    acc.sum += Number.isInteger(balance.remaining) ? balance.remaining : 0;
    balanceByAccount.set(key, acc);
  }
  for (const [accountId, acc] of balanceByAccount) {
    if (acc.expected !== null && acc.sum !== acc.expected) {
      discrepancies.push({ code: 'BALANCE_MISMATCH', dimension: 'balances', account_id: accountId, detail: `各原始单位余额合计 ${acc.sum} 与账户账面 ${acc.expected} 不一致，单列不抹平` });
    }
  }
  // 4) 权益 / 订单：演示订单与真实付款分开；逐笔金额核对，已购权益保留。
  for (const order of checks.orders ?? []) {
    if (order.event_amount_cents === null || order.amount_cents === null || order.event_amount_cents !== order.amount_cents) {
      discrepancies.push({ code: 'ORDER_AMOUNT_MISMATCH', dimension: 'entitlements', order_id: order.order_id, detail: '订单金额与支付事件金额不一致，单列不抹平；演示订单标 demo、不计入真实收入' });
    }
  }
  for (const item of checks.quarantine ?? []) {
    discrepancies.push({ code: 'UNKNOWN_OWNER_ISOLATED', dimension: 'identity', map_key: item.map_key, source_id: item.source_id, reason: item.reason, detail: '未知归属进隔离队列，不发给任一新账户；V06 未冻结不臆造归属' });
  }

  const report = {
    id: reportId, job_id: jobId, tenant_id: job.tenant_id,
    rule_version: MIGRATION_RULE_VERSION, reconciled_at: at, reconciled_by: actorId,
    rehearsal: true, real_money: false, production_data_touched: false,
    source_snapshot_hash: job.source_snapshot_hash,
    dimensions: {
      files: { checked: (checks.files ?? []).length, private_file_copied: false },
      references: { checked: (checks.references ?? []).length, unresolved: (checks.references ?? []).filter(r => !r.resolved).length },
      balances: { checked: (checks.balances ?? []).length, units_retained: [...new Set((checks.balances ?? []).map(b => b.unit))], exchange_rate: null, exchange_deferred: 'until_V06_frozen' },
      entitlements: { checked: (checks.orders ?? []).length, demo_orders: (checks.orders ?? []).filter(o => o.demo).length, real_money_orders: (checks.orders ?? []).filter(o => o.real_money).length, purchased_entitlement_retained: true },
    },
    discrepancies,
    balanced: discrepancies.length === 0,
    note: '文件/引用/余额/权益四类对账；差异单列 discrepancies 不抹平，禁止以迁移调整无依据填平',
  };
  data.v2_migration_reports[reportId] = report;
  job.state = job.state === 'cutover' ? 'cutover' : 'verified';
  job.history.push({ action: 'verified', report_id: reportId, balanced: report.balanced, discrepancies: discrepancies.length, at, actor_id: actorId });
  return ok({ report, idempotent: false });
}

/** 04｜增量切换演练：仅在四类对账 balanced 时记录切换点；不触碰生产数据。 */
export function simulateCutover(data, options = {}) {
  ensureTables(data);
  const { jobId, actorId = 'migration_cli' } = options;
  const at = atOf(options);
  const job = data.v2_migration_jobs[jobId];
  if (!job) return fail('MIGRATION_JOB_NOT_FOUND');
  const reports = Object.values(data.v2_migration_reports).filter(report => report.job_id === jobId);
  const report = reports[reports.length - 1] ?? null;
  if (!report) return fail('MIGRATION_REPORT_REQUIRED');
  if (!report.balanced) {
    return fail('MIGRATION_DISCREPANCIES_UNRESOLVED', { discrepancy_count: report.discrepancies.length });
  }
  if (job.state === 'cutover' && job.cutover) {
    return ok({ idempotent: true, cutover: job.cutover, note: '重复切换不产生第二个切换点' });
  }
  job.cutover = {
    at, last_event_id: `evt_${job.source_snapshot_hash.slice(0, 16)}`,
    backup_point: `bak_${stableHash({ jobId, report: report.id }).slice(0, 16)}`,
    rehearsal: true, real_money: false, production_data_touched: false,
    note: '03 文档 7.2 第 5/6 条：切换前记录最后事件号与备份点，保留旧库只读与兼容路由',
  };
  job.state = 'cutover';
  job.history.push({ action: 'cutover', at, actor_id: actorId, ...job.cutover });
  return ok({ cutover: job.cutover, report_id: report.id, rehearsal: true });
}

/**
 * 05｜T18 回滚演练（03 文档 7.3 三情形）：
 * - 切换前失败：停迁移、映射保留重跑、旧系统继续；
 * - 切换后尚无新写：可回原入口并恢复队列处理；
 * - 切换后已有新写：禁止简单恢复旧备份，导出切换后增量按唯一 ID 回放/补偿，
 *   核对订单与余额后才回切；不具备安全反向兼容时优先修复前进，不丢新资产与已付款。
 */
export function planRollback(data, options = {}) {
  ensureTables(data);
  const { jobId, actorId = 'migration_cli' } = options;
  const at = atOf(options);
  const newWrites = Array.isArray(options.newWrites) ? options.newWrites : [];
  const job = data.v2_migration_jobs[jobId];
  if (!job) return fail('MIGRATION_JOB_NOT_FOUND');
  const mapsRetained = Object.values(data.v2_migration_maps).filter(map => map.job_id === jobId).length;
  let decision;
  if (job.state !== 'cutover' || !job.cutover) {
    decision = {
      strategy: 'stop_and_keep_maps', old_system_continues: true,
      backup_restore_forbidden: false, maps_retained: mapsRetained,
      note: '切换前失败：停迁移，新旧映射保留重跑，旧系统继续；不删除源、不清零',
    };
  } else if (newWrites.length === 0) {
    decision = {
      strategy: 'direct_return_to_old_entry', resume_queue: true,
      backup_restore_forbidden: false, maps_retained: mapsRetained,
      note: '切换后尚无新写：可回原入口并恢复队列处理；不删除源、不清零',
    };
  } else {
    decision = {
      strategy: 'incremental_preservation_required',
      backup_restore_forbidden: true,
      replay_required: true,
      reconcile_orders_and_balances_required: true,
      incremental_ids: newWrites.map(item => (item && typeof item === 'object' ? (item.id ?? stableHash(item).slice(0, 12)) : String(item))),
      incremental_count: newWrites.length,
      maps_retained: mapsRetained,
      note: '切换后已有新订单/任务/权益写：禁止简单恢复旧备份；先暂停新写与发放，导出增量按唯一 ID 回放/补偿或保留新账本路由，核对订单和余额后才回切；不具备安全反向兼容时优先修复前进',
    };
  }
  decision.job_id = jobId;
  decision.rehearsal = true;
  decision.real_money = false;
  decision.production_data_touched = false;
  decision.at = at;
  // 已有新写时不改 job.state（禁止盲目回切）；原始证据与映射保留。
  job.history.push({ action: 'rollback_plan', actor_id: actorId, strategy: decision.strategy, at });
  return ok(decision);
}

// ---------------------------------------------------------------- 只读查询（租户隔离）

export function getMigrationJob(data, tenantId, jobId) {
  ensureTables(data);
  const job = data.v2_migration_jobs[jobId];
  if (!job || job.tenant_id !== tenantId) return fail('MIGRATION_JOB_NOT_FOUND');
  return ok({ job });
}

export function listMigrationJobs(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const jobs = Object.values(data.v2_migration_jobs)
    .filter(job => job.tenant_id === tenantId)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, limit);
  return ok({ jobs, total: jobs.length });
}

export function listMigrationMaps(data, tenantId, jobId, { status = null, limit = 200 } = {}) {
  ensureTables(data);
  const job = data.v2_migration_jobs[jobId];
  if (!job || job.tenant_id !== tenantId) return fail('MIGRATION_JOB_NOT_FOUND');
  const maps = Object.values(data.v2_migration_maps)
    .filter(map => map.job_id === jobId)
    .filter(map => !status || map.status === status)
    .slice(0, limit);
  return ok({ maps, total: maps.length });
}

export function listQuarantine(data, tenantId, jobId) {
  ensureTables(data);
  const job = data.v2_migration_jobs[jobId];
  if (!job || job.tenant_id !== tenantId) return fail('MIGRATION_JOB_NOT_FOUND');
  const items = Object.values(data.v2_migration_maps)
    .filter(map => map.job_id === jobId && (map.status === 'quarantined' || map.status === 'legacy_unresolved'));
  return ok({ items, total: items.length, note: '未知归属 / 缺失版本引用隔离队列，不发给任一新账户' });
}

export function listMigrationCheckpoints(data, tenantId, jobId) {
  ensureTables(data);
  const job = data.v2_migration_jobs[jobId];
  if (!job || job.tenant_id !== tenantId) return fail('MIGRATION_JOB_NOT_FOUND');
  const checkpoints = Object.values(data.v2_migration_checkpoints).filter(ck => ck.job_id === jobId);
  return ok({ checkpoints, total: checkpoints.length });
}

export function getMigrationReport(data, tenantId, reportId) {
  ensureTables(data);
  const report = data.v2_migration_reports[reportId];
  if (!report || report.tenant_id !== tenantId) return fail('MIGRATION_REPORT_NOT_FOUND');
  return ok({ report });
}

export function listMigrationReports(data, tenantId, { limit = 100 } = {}) {
  ensureTables(data);
  const reports = Object.values(data.v2_migration_reports)
    .filter(report => report.tenant_id === tenantId)
    .slice(0, limit);
  return ok({ reports, total: reports.length });
}
