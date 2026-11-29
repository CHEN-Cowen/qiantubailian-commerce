/**
 * W06 / P0-06：游客会话、注册认领迁移与清理互斥（R01 / T01 / T02）。
 *
 * 设计约束（与 W02–W05 一致的增量策略）：
 * 1. 独立 V2 模块 + 独立新表，**不改写** legacy `sessions`/`accounts`/注册主流程。
 *    `pruneAuthState` 会在 register 前清理 `sessions`，游客会话塞进去会在认领前被误删。
 * 2. R01「身份使用不可猜测凭证，ID 本身不能作为访问凭证」：明文 token 只在创建时返回一次，
 *    落盘只存 `token_hash`；所有读写/认领都必须同时给出 guest_id + 明文 token 做哈希比对。
 * 3. V04（游客保留期/上传/调用限额/恢复手段）**未冻结**：所有限额与 TTL 由调用方注入，
 *    本模块不硬编码任何产品定值，视图一律带 `testing:true` 与待冻结说明。
 * 4. A03：注册认领默认目标为账户**个人空间**；转店铺必须显式确认，且只复制新建关系，
 *    不跨租户直接共用私有文件地址（本模块只产出 ID 映射，不搬移 blob 地址）。
 * 5. 「迁移与清理并发不丢失」：读状态→裁决→写→标记必须在**同一个 store.mutate draft** 内完成；
 *    本模块所有函数都是同步纯 draft 操作，由调用方包在同一事务里，不做跨事务的 TOCTOU 判定。
 * 6. 演示样例与真实体验明确分开：`source` 固定 `guest_real`，显式拒绝 demo 会话。
 * 7. 所有函数返回 `{ ok, code?, ... }`，错误码由 `error-contract.mjs` 的 GUEST_ERROR_CATALOG 裁决，
 *    不抛异常、不生成公开 URL、不假装已完成真实文件/模型/权益发放。
 */
import { createHash, randomBytes } from 'node:crypto';

const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const newToken = () => randomBytes(32).toString('hex');

function toMs(at) {
  if (at instanceof Date) return at.getTime();
  if (typeof at === 'number' && Number.isFinite(at)) return at;
  if (typeof at === 'string') {
    const parsed = Date.parse(at);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}
const iso = at => new Date(toMs(at)).toISOString();
const asText = value => (typeof value === 'string' ? value.trim() : '');

export const GUEST_TABLES = Object.freeze([
  'v2_guest_sessions', 'v2_guest_items', 'v2_guest_migrations',
]);

export const GUEST_ITEM_KINDS = Object.freeze(['product', 'asset', 'task', 'result', 'fact']);
export const GUEST_SESSION_STATES = Object.freeze([
  'active', 'locked', 'claimed', 'expired', 'purged',
]);
export const MIGRATION_STATES = Object.freeze([
  'pending', 'running', 'awaiting_tasks', 'succeeded', 'failed',
]);
export const GUEST_SOURCE = 'guest_real';
export const GUEST_DEMO_SOURCE = 'demo';

/** 运行中游客任务的终态（沿用 W01 七态语义，但不引入模块依赖）。 */
const TASK_TERMINAL = Object.freeze(new Set(['succeeded', 'partial', 'failed', 'cancelled']));

function hasRunningTask(data, guestId) {
  return Object.values(data.v2_guest_items ?? {}).some(item =>
    item.guest_id === guestId && item.kind === 'task'
    && !TASK_TERMINAL.has(String(item?.payload?.state ?? '')));
}

function activeMigrationFor(data, guestId) {
  return Object.values(data.v2_guest_migrations ?? {}).find(m =>
    m.guest_id === guestId && MIGRATION_STATES.slice(0, 3).includes(m.status)) ?? null;
}

function itemCountFor(data, guestId) {
  return Object.values(data.v2_guest_items ?? {}).filter(item => item.guest_id === guestId).length;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * 校验 V04 配置。未冻结的限额/保留期必须由调用方注入且为正整数；
 * 返回的 limits 快照会随会话落盘，保证「开始前说明」与后续裁决用的是同一份配置。
 */
export function normalizeGuestLimits(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  // 幂等：既接受宿主注入的 raw shape（ttlMs/maxItems/maxCalls），也接受本模块已规范化的
  // limits 快照（ttl_ms/max_items/max_calls）。createApi 启动时先规范化并校验一次配置，
  // guestPublicRoute 会把该快照再次传入 makeGuestSession；若此处只认 raw shape，二次规范化
  // 会把三个值读成 undefined，创建会话恒返回 GUEST_LIMITS_INVALID（HTTP 422）。
  const ttlMs = positiveInt(source.ttlMs ?? source.ttl_ms, null);
  const maxItems = positiveInt(source.maxItems ?? source.max_items, null);
  const maxCalls = positiveInt(source.maxCalls ?? source.max_calls, null);
  if (ttlMs === null || maxItems === null || maxCalls === null) {
    return { ok: false, code: 'GUEST_LIMITS_INVALID' };
  }
  return {
    ok: true,
    limits: Object.freeze({
      ttl_ms: ttlMs, max_items: maxItems, max_calls: maxCalls,
      testing: true,
      note: '游客保留期/上传与调用限额属 V04 待冻结配置，当前为测试环境注入值，不代表产品定值',
    }),
  };
}

/** 创建游客会话。明文 token 只在此返回值出现一次，落盘只有 token_hash。 */
export function makeGuestSession(data, {
  limits, at = new Date(), source = GUEST_SOURCE, clientTag = null,
} = {}) {
  if (asText(source) === GUEST_DEMO_SOURCE) {
    return { ok: false, code: 'GUEST_DEMO_SEPARATION' };
  }
  const checked = normalizeGuestLimits(limits);
  if (!checked.ok) return checked;

  const atMs = toMs(at);
  const guestId = newId('gst');
  const token = newToken();
  const session = {
    guest_id: guestId,
    token_hash: sha256(token),
    source: GUEST_SOURCE,
    status: 'active',
    limits: checked.limits,
    call_count: 0,
    created_at: iso(atMs),
    expires_at: iso(atMs + checked.limits.ttl_ms),
    last_seen_at: iso(atMs),
    cleanup_pending: false,
    claimed_by: null,
    claimed_at: null,
    migration_id: null,
    purged_at: null,
    client_tag: asText(clientTag) || null,
  };
  data.v2_guest_sessions[guestId] = session;
  return { ok: true, session, token, guest_id: guestId, expires_at: session.expires_at };
}

/** 读时惰性状态判定：过期不自动物理删除，只用于裁决与清理待办。 */
export function guestSessionStatus(session, at = new Date()) {
  if (!session) return 'missing';
  if (session.status === 'claimed' || session.status === 'purged' || session.status === 'locked') {
    return session.status;
  }
  if (toMs(at) >= Date.parse(session.expires_at)) return 'expired';
  return 'active';
}

/**
 * 凭证恢复：guest_id 本身不是访问凭证，必须给出明文 token 与落盘 hash 比对。
 * 缓存丢失且无恢复凭证时不得靠文件名/邮箱猜测认领（GUEST_CREDENTIAL_REQUIRED）。
 */
export function resolveGuestByToken(data, guestId, token, at = new Date()) {
  const id = asText(guestId);
  const session = data.v2_guest_sessions?.[id];
  if (!session) return { ok: false, code: 'GUEST_SESSION_NOT_FOUND' };
  if (!asText(token)) return { ok: false, code: 'GUEST_CREDENTIAL_REQUIRED' };
  const probe = createHash('sha256').update(String(token)).digest('hex');
  if (probe !== session.token_hash) return { ok: false, code: 'GUEST_CREDENTIAL_INVALID' };
  const status = guestSessionStatus(session, at);
  if (status === 'expired' && session.status === 'active') {
    session.status = 'expired';
    session.cleanup_pending = true;
  }
  return { ok: true, session, status };
}

/** 可写裁决：过期先禁止新生产并进入清理待办；锁定/已认领/已清理拒绝；限额由 V04 快照裁决。 */
export function assertGuestWritable(data, guestId, token, at = new Date(), { consumeCall = false } = {}) {
  const resolved = resolveGuestByToken(data, guestId, token, at);
  if (!resolved.ok) return resolved;
  const { session, status } = resolved;
  if (status === 'expired') return { ok: false, code: 'GUEST_SESSION_EXPIRED' };
  if (status === 'purged') return { ok: false, code: 'GUEST_SESSION_PURGED' };
  if (status === 'locked') return { ok: false, code: 'GUEST_SESSION_LOCKED' };
  if (status === 'claimed') return { ok: false, code: 'GUEST_ALREADY_CLAIMED' };
  if (session.call_count >= session.limits.max_calls) {
    return { ok: false, code: 'GUEST_CALL_LIMIT_REACHED' };
  }
  if (consumeCall) {
    session.call_count += 1;
    session.last_seen_at = iso(at);
  }
  return { ok: true, session };
}

/** 追加临时商品/素材/任务/结果/事实；跨会话不可见（凭证校验 + guest_id 绑定）。 */
export function addGuestItem(data, {
  guestId, token, kind, payload = {}, objectKey = null, sha256Hex = null, at = new Date(),
} = {}) {
  const writable = assertGuestWritable(data, guestId, token, at, { consumeCall: true });
  if (!writable.ok) return writable;
  const normalizedKind = asText(kind);
  if (!GUEST_ITEM_KINDS.includes(normalizedKind)) {
    return { ok: false, code: 'GUEST_ITEM_KIND_INVALID' };
  }
  const session = writable.session;
  if (itemCountFor(data, session.guest_id) >= session.limits.max_items) {
    return { ok: false, code: 'GUEST_ITEM_LIMIT_REACHED' };
  }
  const hash = asText(sha256Hex);
  if (hash && !/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, code: 'GUEST_FILE_HASH_MISMATCH' };
  }
  const itemId = newId('gitm');
  const item = {
    item_id: itemId,
    guest_id: session.guest_id,
    kind: normalizedKind,
    payload: structuredClone(payload ?? {}),
    object_key: asText(objectKey) || null,
    sha256: hash || null,
    created_at: iso(at),
    migrated_item_id: null,
  };
  data.v2_guest_items[itemId] = item;
  return { ok: true, item };
}

/** 只读回显（仍要凭证），用于刷新恢复与迁移清单。 */
export function listGuestItems(data, guestId, token, at = new Date()) {
  const resolved = resolveGuestByToken(data, guestId, token, at);
  if (!resolved.ok) return resolved;
  const items = Object.values(data.v2_guest_items ?? {})
    .filter(item => item.guest_id === resolved.session.guest_id)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return { ok: true, items, count: items.length, status: resolved.status };
}

/** 注册/登录后展示的迁移清单：默认目标个人空间；列出运行任务与文件哈希供核对。 */
export function guestMigrationManifest(data, guestId, token, at = new Date()) {
  const listed = listGuestItems(data, guestId, token, at);
  if (!listed.ok) return listed;
  const session = data.v2_guest_sessions[asText(guestId)];
  const runningTasks = listed.items.filter(item =>
    item.kind === 'task' && !TASK_TERMINAL.has(String(item?.payload?.state ?? '')));
  return {
    ok: true,
    guest_id: session.guest_id,
    status: listed.status,
    default_target: 'personal',
    target_note: 'A03：默认迁移到账户个人空间；转店铺需有权限并明确选择后另行复制新建关系',
    item_count: listed.count,
    items: listed.items.map(item => ({
      item_id: item.item_id, kind: item.kind,
      sha256: item.sha256, object_key: item.object_key,
      has_private_file: Boolean(item.object_key),
      migrated_item_id: item.migrated_item_id,
    })),
    running_task_ids: runningTasks.map(item => item.item_id),
    file_hashes: listed.items.filter(item => item.sha256).map(item => item.sha256),
    testing: true,
  };
}

/**
 * 认领裁决（双账户抢认领恰一成功；重复请求返回同一迁移结果）。
 * 调用方必须把本函数与 applyMigration 放进同一个 store.mutate draft。
 */
export function planGuestClaim(data, {
  guestId, token, accountId, tenantId, targetWorkspaceType = 'personal',
  shopTransferConfirmed = false, claimKey = null, at = new Date(),
} = {}) {
  const resolved = resolveGuestByToken(data, guestId, token, at);
  if (!resolved.ok) return resolved;
  const session = resolved.session;
  if (resolved.status === 'purged') return { ok: false, code: 'GUEST_SESSION_PURGED' };
  // R01「过期先禁止新生产并进入清理待办」：禁止的是新生产（assertGuestWritable 已裁决），
  // 不是禁止注册保存。只要尚未物理清理，仍可认领迁移；锁定后清理会延期。
  const claimedAfterExpiry = resolved.status === 'expired';

  const account = asText(accountId);
  if (!account) return { ok: false, code: 'GUEST_IDENTITY_REQUIRED' };

  // 幂等优先于状态拒绝：已有迁移记录时，同账户重复请求一律返回同一迁移结果
  // （即使会话已 claimed/locked），不同账户才按「一个会话只能被一个账户认领」拒绝。
  // 若把 claimed 判断前置，迁移完成后的重放会被误判为抢认领（409），违反 R01/T02。
  const existing = Object.values(data.v2_guest_migrations ?? {})
    .find(m => m.guest_id === session.guest_id);
  if (existing) {
    if (existing.account_id !== account) return { ok: false, code: 'GUEST_ALREADY_CLAIMED' };
    return { ok: true, migration: existing, idempotent: true, note: '重复请求返回同一迁移结果，不重复发权益' };
  }
  if (resolved.status === 'claimed') return { ok: false, code: 'GUEST_ALREADY_CLAIMED' };
  if (resolved.status === 'locked') return { ok: false, code: 'GUEST_SESSION_LOCKED' };

  const workspace = asText(targetWorkspaceType) || 'personal';
  if (workspace === 'shop' && !shopTransferConfirmed) {
    return { ok: false, code: 'GUEST_SHOP_TRANSFER_REQUIRES_CONFIRM' };
  }
  if (workspace !== 'personal' && workspace !== 'shop') {
    return { ok: false, code: 'GUEST_WORKSPACE_FORBIDDEN' };
  }

  const runningTasks = Object.values(data.v2_guest_items ?? {}).filter(item =>
    item.guest_id === session.guest_id && item.kind === 'task'
    && !TASK_TERMINAL.has(String(item?.payload?.state ?? '')));
  const migrationId = newId('gmig');
  const migration = {
    migration_id: migrationId,
    guest_id: session.guest_id,
    account_id: account,
    tenant_id: asText(tenantId) || null,
    target_workspace_type: workspace,
    status: runningTasks.length > 0 ? 'awaiting_tasks' : 'pending',
    claim_key: asText(claimKey) || null,
    id_map: {},
    copied: [],
    file_hashes: [],
    item_count: itemCountFor(data, session.guest_id),
    grants_issued: false,
    cleanup_blocked: true,
    claimed_after_expiry: claimedAfterExpiry,
    new_submissions_frozen: true,
    running_task_ids: runningTasks.map(item => item.item_id),
    started_at: iso(at),
    finished_at: null,
    last_error: null,
    source_note: 'R01：服务端锁定会话并建立 migration_job；失败可续跑、不删除源、不重复发权益',
  };
  data.v2_guest_migrations[migrationId] = migration;
  session.status = 'locked';
  session.migration_id = migrationId;
  session.last_seen_at = iso(at);
  return { ok: true, migration, idempotent: false };
}

/**
 * 断点续跑迁移：逐项建立 ID 映射、核对文件哈希、复制归属与依赖，最后原子完成认领。
 * 重复调用返回同一结果且不重复生成商品；grants_issued 只置一次（不重复发权益）。
 * 运行中任务先暂缓（awaiting_tasks），待任务终态后再继续；不把任务转入无归属状态。
 */
export function applyMigration(data, { migrationId, accountId = null, at = new Date(), taskStates = null } = {}) {
  const migration = data.v2_guest_migrations?.[asText(migrationId)];
  if (!migration) return { ok: false, code: 'GUEST_MIGRATION_NOT_FOUND' };
  if (accountId && asText(accountId) !== migration.account_id) {
    return { ok: false, code: 'GUEST_ALREADY_CLAIMED' };
  }
  if (migration.status === 'succeeded') {
    return { ok: true, migration, idempotent: true, note: '迁移已完成，重复请求不重复生成商品或发放权益' };
  }
  if (migration.status === 'awaiting_tasks') {
    const pending = Object.values(data.v2_guest_items ?? {}).filter(item =>
      item.guest_id === migration.guest_id && item.kind === 'task'
      && !TASK_TERMINAL.has(String(taskStates?.[item.item_id] ?? item?.payload?.state ?? '')));
    if (pending.length > 0) {
      migration.running_task_ids = pending.map(item => item.item_id);
      return { ok: true, migration, deferred: true, code: 'GUEST_MIGRATION_AWAITING_TASKS' };
    }
    migration.status = 'running';
  }
  if (migration.status !== 'running' && migration.status !== 'pending' && migration.status !== 'failed') {
    return { ok: false, code: 'GUEST_MIGRATION_INVALID_STATE' };
  }
  migration.status = 'running';

  const items = Object.values(data.v2_guest_items ?? {})
    .filter(item => item.guest_id === migration.guest_id)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  for (const item of items) {
    if (migration.id_map[item.item_id]) continue; // 断点续跑：已映射不重复
    if (item.sha256 && !/^[0-9a-f]{64}$/.test(String(item.sha256))) {
      migration.status = 'failed';
      migration.last_error = 'GUEST_FILE_HASH_MISMATCH';
      return { ok: false, code: 'GUEST_FILE_HASH_MISMATCH', migration };
    }
    // 复制归属与依赖：只产出 ID 映射与目标侧元数据，不改写源、不搬移 blob 地址。
    const targetId = newId('mig');
    migration.id_map[item.item_id] = targetId;
    migration.copied.push({
      source_item_id: item.item_id, target_item_id: targetId,
      kind: item.kind, sha256: item.sha256,
      target_tenant_id: migration.tenant_id,
      private_file_copied: false,
      note: 'A03/R01：私有文件地址不跨租户共用，需由目标空间复制新建关系（本轮未接真实对象存储）',
    });
    if (item.sha256) migration.file_hashes.push(item.sha256);
    item.migrated_item_id = targetId;
  }
  if (!migration.grants_issued) migration.grants_issued = true; // 权益只发一次（本轮不真实发放）
  migration.status = 'succeeded';
  migration.finished_at = iso(at);
  migration.cleanup_blocked = false;
  migration.last_error = null;

  const session = data.v2_guest_sessions?.[migration.guest_id];
  if (session) {
    session.status = 'claimed';
    session.claimed_by = migration.account_id;
    session.claimed_at = migration.finished_at;
    session.cleanup_pending = false;
  }
  return { ok: true, migration, mapped_count: Object.keys(migration.id_map).length };
}

/**
 * 清理互斥：只处理过期/清理待办会话；正在迁移或有运行任务时延期清理。
 * 已成功迁移的资产不随 guest 清理删除（迁移记录与 id_map 保留；已 mapped 的源项保留审计元数据）。
 * 必须在与认领同一个 store.mutate 串行边界内调用，避免 TOCTOU。
 */
export function runGuestCleanup(data, { at = new Date(), guestIds = null, confirm = false } = {}) {
  const atMs = toMs(at);
  const ids = Array.isArray(guestIds) ? guestIds.map(asText) : null;
  const purged = [];
  const deferred = [];
  const pending = [];
  for (const session of Object.values(data.v2_guest_sessions ?? {})) {
    if (ids && !ids.includes(session.guest_id)) continue;
    if (session.status === 'claimed' || session.status === 'purged') continue;
    // 过期按 expires_at 直接判断：locked 会话的 guestSessionStatus 会优先返回 locked，
    // 若走惰性判定会把「迁移中且已到期」误当成无需处理，从而漏掉延期清理记录。
    const expired = atMs >= Date.parse(session.expires_at);
    if (session.status === 'active' && expired) {
      session.status = 'expired';
      session.cleanup_pending = true;
    }

    const migration = activeMigrationFor(data, session.guest_id);
    const running = hasRunningTask(data, session.guest_id);
    if (session.status === 'locked' || migration || running) {
      if (expired || session.cleanup_pending) {
        deferred.push({
          guest_id: session.guest_id,
          reason: migration ? 'migration_in_progress' : running ? 'running_task' : 'session_locked',
        });
      }
      continue; // 延期清理，不删任何数据
    }
    if (!expired && !session.cleanup_pending) continue;
    // R01：过期先「进入清理待办」，物理删除是独立的显式确认动作。
    // 这保证「清理与认领同时触发」时认领能先锁定会话并使清理延期，不丢资产。
    if (!confirm) {
      pending.push(session.guest_id);
      continue;
    }
    // 只删除未迁移的临时项；已 mapped 的项保留审计元数据，目标侧资产不受影响。
    for (const [itemId, item] of Object.entries(data.v2_guest_items ?? {})) {
      if (item.guest_id === session.guest_id && !item.migrated_item_id) {
        delete data.v2_guest_items[itemId];
      }
    }
    session.status = 'purged';
    session.purged_at = iso(atMs);
    session.cleanup_pending = false;
    purged.push(session.guest_id);
  }
  return { ok: true, purged, deferred, pending, at: iso(atMs) };
}

export function getGuestSession(data, guestId) {
  return data.v2_guest_sessions?.[asText(guestId)] ?? null;
}
export function getMigration(data, migrationId) {
  return data.v2_guest_migrations?.[asText(migrationId)] ?? null;
}

/** 脱敏视图：绝不返回 token_hash 或明文凭证。 */
export function presentGuestSession(session, at = new Date()) {
  if (!session) return null;
  const { token_hash: _hidden, ...rest } = session;
  return { ...structuredClone(rest), state: guestSessionStatus(session, at) };
}
export function presentMigration(migration) {
  return migration ? structuredClone(migration) : null;
}
