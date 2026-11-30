/**
 * V2.0 W11 / P0-10：前后端贯通「可自主交付切片」（独立 V2 模块，不改写 legacy）。
 *
 * 依据：04 文档第 3 节 P0-10「前后端贯通、刷新恢复、基础可访问性、上线开关及监控」
 * 与 P0 出口；02-PRD R12 页面清单 / R10 统一错误体 / 第 8 节发布门禁；
 * 04 第 7 节 T01–T18「每例至少验证界面结果和服务端记录」。
 *
 * 边界（不得越过，也不得改写为「已完成」）：
 * - 出口「本阶段端到端矩阵及阻塞项清零」因 V01/V02/V03/V04/V06/V07/V08/B01/B04
 *   全未解除而 **不可能满足**；本包只交付可自主验证的部分，按「部分完成」如实登记。
 * - 真实上线开关、灰度切换、生产监控、生产迁移/恢复演练属 B04 独立上线授权项：
 *   上线开关状态恒 enabled:false / production_launch:false / monitoring:'unavailable'，
 *   任何启用尝试落 append-only 审计后以 CONSOLE_ROLLOUT_FORBIDDEN 403 拒绝。
 * - 只写 3 张贯通表（会话/事件/草稿），不写 W01–W10 业务 V2 表、不改写 legacy、
 *   不触碰生产 runtime/data.json；恒标 rehearsal:true / real_money:false /
 *   production_data_touched:false，不虚构余额、订单、任务、模型能力或真实指标。
 * - 恢复快照一律从服务端真实会话/契约/草稿/事件重建，不补造历史事实；
 *   跨租户一律 404（不泄漏存在性），草稿按 tenant + actor 隔离。
 */
import { createHash } from 'node:crypto';

export const CONSOLE_TABLES = Object.freeze([
  'v2_console_sessions', 'v2_console_events', 'v2_console_drafts',
]);

export const CONTINUITY_RULE_VERSION = 'v2-console-continuity.1';
export const CONSOLE_MODULE = 'V2-W11';
export const CONSOLE_PACKAGE = 'P0-10';

/** 02-PRD R12 页面清单：本切片只贯通「契约/状态只读 + 统一错误 + 刷新恢复」，不冒充业务界面完成。 */
export const R12_PAGES = Object.freeze([
  Object.freeze({ id: 'guest_home', label: '游客首页/体验', phase: 'P0', module: 'V2-W06', contract: 'v2GuestContract', status: 'console_slice' }),
  Object.freeze({ id: 'workspace_home', label: '空间首页/切换', phase: 'P0', module: 'V2-W01/W02', contract: 'v2Workspace', status: 'console_slice' }),
  Object.freeze({ id: 'catalog', label: '商品列表/详情', phase: 'P0', module: 'V2-W03', contract: 'v2BootstrapCatalog', status: 'console_slice' }),
  Object.freeze({ id: 'change_orders', label: '变更单与影响列表', phase: 'P0', module: 'V2-W03/W07', contract: 'v2ImpactContract', status: 'console_slice' }),
  Object.freeze({ id: 'asset_library', label: '素材库', phase: 'P0', module: 'V2-W05', contract: 'v2AssetContract', status: 'console_slice' }),
  Object.freeze({ id: 'creation_wizard', label: '创作向导/任务详情', phase: 'P0', module: 'V2-W04/W08', contract: 'v2ProductionContract', status: 'console_slice' }),
  Object.freeze({ id: 'content_editor', label: '内容详情/编辑', phase: 'P1', module: 'P1', contract: null, status: 'deferred' }),
  Object.freeze({ id: 'members_billing', label: '成员/账单权益', phase: 'P0', module: 'V2-W02/W04/W09/W14', contract: 'v2Workspace', status: 'implemented' }),
]);

/** W01–W11 模块口径：全部为 testing / simulated / sandbox / rehearsal，不得读成已上线能力。 */
export const V2_MODULES = Object.freeze([
  Object.freeze({ module: 'V2-W01', package: 'P0-01', section: 'contract', mode: 'testing', label: '统一契约/错误码/三角色矩阵' }),
  Object.freeze({ module: 'V2-W02', package: 'P0-01', section: 'identity', mode: 'testing', label: '身份/空间/邀请' }),
  Object.freeze({ module: 'V2-W03', package: 'P0-02', section: 'catalog', mode: 'testing', label: 'SPU/SKU 继承与变更单' }),
  Object.freeze({ module: 'V2-W04', package: 'P0-04', section: 'ledger', mode: 'sandbox', label: '双单位账本/报价/任务/outbox' }),
  Object.freeze({ module: 'V2-W05', package: 'P0-03', section: 'assets', mode: 'testing', label: '素材来源约束' }),
  Object.freeze({ module: 'V2-W06', package: 'P0-06', section: 'guest', mode: 'testing', label: '游客会话/认领/清理' }),
  Object.freeze({ module: 'V2-W07', package: 'P0-07', section: 'impact', mode: 'testing', label: '影响分析/交付/异步 worker' }),
  Object.freeze({ module: 'V2-W08', package: 'P0-05', section: 'production', mode: 'simulated', label: '基础文生图（模拟 Provider）' }),
  Object.freeze({ module: 'V2-W09', package: 'P0-08', section: 'subscription', mode: 'sandbox', label: '订阅/支付核验/三账对账（沙盒）' }),
  Object.freeze({ module: 'V2-W10', package: 'P0-09', section: 'migration', mode: 'rehearsal', label: '存量迁移演练（模拟夹具）' }),
  Object.freeze({ module: 'V2-W11', package: 'P0-10', section: 'console', mode: 'rehearsal', label: '前后端贯通切片/只读上线开关' }),
]);

/** 未解除阻塞（BLOCKERS.md / 01 文档 C/A/V）：出口「阻塞项清零」不可达的逐项证据。 */
export const UNRESOLVED_BLOCKERS = Object.freeze([
  'V01', 'V02', 'V03', 'V04', 'V05', 'V06', 'V07', 'V08', 'B01', 'B02', 'B03', 'B04',
]);

/** 草稿只存非敏感 UI 偏好：禁止凭证/密钥/身份断言字段落盘（R10「不显示凭据」）。 */
export const CONSOLE_DRAFT_FORBIDDEN_KEYS = Object.freeze([
  'password', 'csrf', 'csrf_token', 'token', 'secret', 'api_key', 'private_key',
  'guest_token', 'cookie', 'authorization', 'session', 'credential',
]);
export const CONSOLE_DRAFT_MAX_BYTES = 4096;
export const CONSOLE_EVENT_KINDS = Object.freeze([
  'session_opened', 'recovery_viewed', 'draft_saved', 'draft_rejected',
  'page_event', 'rollout_enable_rejected',
]);

function ok(extra) { return { ok: true, ...extra }; }
function fail(code, extra) { return { ok: false, code, ...(extra ?? {}) }; }
function atOf(options) { return options.at ?? new Date().toISOString(); }
function rowsOf(source, table) {
  const rows = source?.[table];
  return rows && typeof rows === 'object' && !Array.isArray(rows) ? rows : {};
}
function stableId(prefix, parts) {
  const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
  return `${prefix}_${digest}`;
}
function scopedKey(tenantId, actorId, key) {
  return `${tenantId}:${actorId}:${key}`;
}

/** 契约：模块、页面、表、口径、未解除阻塞与不可达出口，全部如实标注。 */
export function continuityContract() {
  return {
    module: CONSOLE_MODULE, package: CONSOLE_PACKAGE,
    rule_version: CONTINUITY_RULE_VERSION,
    testing: true, rehearsal: true, real_money: false, production_data_touched: false,
    tables: [...CONSOLE_TABLES],
    modules: V2_MODULES.map(item => ({ ...item })),
    pages: R12_PAGES.map(item => ({ ...item })),
    event_kinds: [...CONSOLE_EVENT_KINDS],
    draft_forbidden_keys: [...CONSOLE_DRAFT_FORBIDDEN_KEYS],
    draft_max_bytes: CONSOLE_DRAFT_MAX_BYTES,
    unresolved_blockers: [...UNRESOLVED_BLOCKERS],
    p0_exit_reachable: false,
    note: 'P0-10 已交付前后端贯通切片（只读契约/状态 + 统一错误 + 刷新恢复 + 基础可访问性）；W15 另实现 R12「成员/账单权益」一个可操作页面（沙盒账单口径，不代表真实套餐/支付）。端到端矩阵与阻塞项清零出口因外部阻塞未解除而不可达，不得宣称已上线。',
  };
}

/** 模块清单（只读静态契约，供前端按 R12 逐页调用对应 V2 端点）。 */
export function consoleModules() {
  return ok({ modules: V2_MODULES.map(item => ({ ...item })), pages: R12_PAGES.map(item => ({ ...item })) });
}

/**
 * 只读上线开关与监控状态：恒关闭，且不可通过本模块启用。
 * 真实开关/监控属 B04 未授权项；这里只把「未就绪」这件事变成可复查的服务端事实。
 */
export function rolloutState(data, options = {}) {
  const at = atOf(options);
  const rejected = Object.values(rowsOf(data, 'v2_console_events'))
    .filter(event => event.kind === 'rollout_enable_rejected').length;
  return ok({
    module: CONSOLE_MODULE, package: CONSOLE_PACKAGE,
    rule_version: CONTINUITY_RULE_VERSION,
    enabled: false,
    production_launch: false,
    rehearsal: true,
    monitoring: 'unavailable',
    monitoring_note: '无真实指标采集/告警/备份；进程内开发计数不构成生产监控（V07 未冻结，B04 未授权）。',
    gate: 'B04_UNRESOLVED',
    unresolved_blockers: [...UNRESOLVED_BLOCKERS],
    blocker_count: UNRESOLVED_BLOCKERS.length,
    enable_attempts_rejected: rejected,
    p0_exit_reachable: false,
    checked_at: at,
    note: '上线开关恒关闭；任何启用尝试先落 append-only 审计再以 CONSOLE_ROLLOUT_FORBIDDEN 403 拒绝，不产生真实切换或监控数据。',
  });
}

/**
 * 启用上线开关：业务失败，但必须在 mutate 内先落审计（沿用 W07/W09/W10 范式），
 * 由路由在 mutate 之外抛统一错误体，避免 store.mutate 抛错整体回滚吞掉证据。
 */
export function attemptRolloutEnable(data, options = {}) {
  const at = atOf(options);
  const tenantId = options.tenantId ?? null;
  const actorId = options.actorId ?? null;
  const events = rowsOf(data, 'v2_console_events');
  const id = stableId('cev', [tenantId, actorId, at, 'rollout_enable_rejected', Object.keys(events).length]);
  events[id] = {
    id, tenant_id: tenantId, actor_id: actorId, session_id: options.sessionId ?? null,
    kind: 'rollout_enable_rejected', at,
    payload: { requested_scope: options.scope ?? 'production_launch', gate: 'B04_UNRESOLVED' },
    rule_version: CONTINUITY_RULE_VERSION,
    append_only: true,
  };
  return fail('CONSOLE_ROLLOUT_FORBIDDEN', {
    event_id: id, rejected_at: at, gate: 'B04_UNRESOLVED',
    unresolved_blockers: [...UNRESOLVED_BLOCKERS],
  });
}

/** 打开/复用贯通会话：刷新恢复的可观察锚点（session_id 由前端存非敏感引用）。 */
export function openConsoleSession(data, options = {}) {
  const at = atOf(options);
  const tenantId = options.tenantId;
  const actorId = options.actorId;
  if (!tenantId || !actorId) return fail('CONSOLE_SESSION_INVALID');
  const sessions = rowsOf(data, 'v2_console_sessions');
  const events = rowsOf(data, 'v2_console_events');
  const priorId = options.sessionId && Object.hasOwn(sessions, options.sessionId)
    ? options.sessionId : null;
  if (priorId) {
    const prior = sessions[priorId];
    if (prior.tenant_id !== tenantId || prior.actor_id !== actorId) {
      return fail('CONSOLE_SESSION_NOT_FOUND');
    }
    prior.last_seen_at = at;
    prior.recovery_count = (prior.recovery_count ?? 1) + 1;
    const eventId = stableId('cev', [tenantId, actorId, at, 'recovery_viewed', Object.keys(events).length]);
    events[eventId] = {
      id: eventId, tenant_id: tenantId, actor_id: actorId, session_id: priorId,
      kind: 'recovery_viewed', at, payload: { recovery_count: prior.recovery_count },
      rule_version: CONTINUITY_RULE_VERSION, append_only: true,
    };
    return ok({ session: { ...prior }, resumed: true, event_id: eventId });
  }
  const id = stableId('csess', [tenantId, actorId, at, Object.keys(sessions).length]);
  const session = {
    id, tenant_id: tenantId, actor_id: actorId,
    opened_at: at, last_seen_at: at, recovery_count: 1,
    rule_version: CONTINUITY_RULE_VERSION,
  };
  sessions[id] = session;
  const eventId = stableId('cev', [tenantId, actorId, at, 'session_opened', Object.keys(events).length]);
  events[eventId] = {
    id: eventId, tenant_id: tenantId, actor_id: actorId, session_id: id,
    kind: 'session_opened', at, payload: { rule_version: CONTINUITY_RULE_VERSION },
    rule_version: CONTINUITY_RULE_VERSION, append_only: true,
  };
  return ok({ session: { ...session }, resumed: false, event_id: eventId });
}

export function getConsoleSession(data, tenantId, sessionId) {
  const sessions = rowsOf(data, 'v2_console_sessions');
  const session = sessions[sessionId];
  if (!session || session.tenant_id !== tenantId) return fail('CONSOLE_SESSION_NOT_FOUND');
  return ok({ session: { ...session } });
}

export function listConsoleSessions(data, tenantId, options = {}) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const items = Object.values(rowsOf(data, 'v2_console_sessions'))
    .filter(row => row.tenant_id === tenantId)
    .sort((a, b) => String(b.last_seen_at ?? '').localeCompare(String(a.last_seen_at ?? '')))
    .slice(0, limit)
    .map(row => ({ ...row }));
  return ok({ items, total: items.length, tenant_id: tenantId });
}

/**
 * 刷新恢复快照：全部从服务端真实数据重建（会话、契约、草稿、append-only 事件、
 * 只读上线开关），不虚构余额/订单/任务；跨租户由调用方按 tenantId 过滤。
 */
export function buildRecoverySnapshot(data, options = {}) {
  const at = atOf(options);
  const tenantId = options.tenantId;
  const actorId = options.actorId;
  if (!tenantId || !actorId) return fail('CONSOLE_SESSION_INVALID');
  const sessionResult = options.sessionId
    ? getConsoleSession(data, tenantId, options.sessionId)
    : ok({ session: null });
  if (!sessionResult.ok) return fail(sessionResult.code);
  const drafts = listConsoleDrafts(data, tenantId, actorId, { limit: 100 });
  const events = listConsoleEvents(data, tenantId, { limit: 20, actorId });
  const rollout = rolloutState(data, { at });
  const { ok: _rolloutOk, ...rolloutView } = rollout;
  return ok({
    module: CONSOLE_MODULE, package: CONSOLE_PACKAGE,
    rule_version: CONTINUITY_RULE_VERSION,
    rehearsal: true, real_money: false, production_data_touched: false,
    rebuilt_at: at,
    identity: { tenant_id: tenantId, actor_id: actorId, v2_role: options.v2Role ?? null, mode: options.mode ?? null },
    session: sessionResult.session,
    contract: {
      modules: V2_MODULES.map(item => ({ ...item })),
      pages: R12_PAGES.map(item => ({ ...item })),
      error_catalog_codes: options.errorCatalogCodes ?? null,
    },
    rollout: rolloutView,
    drafts: drafts.items,
    recent_events: events.items,
    note: '数据全部来自服务端真实存储（会话/草稿/append-only 事件/只读契约）；刷新与重开据此重建，不虚构余额、订单、任务或真实指标。',
  });
}

/** 草稿：同 key 幂等递增 revision，禁止敏感字段与超限；跨租户 + actor 隔离。 */
export function putConsoleDraft(data, options = {}) {
  const at = atOf(options);
  const { tenantId, actorId } = options;
  const key = typeof options.key === 'string' ? options.key.trim() : '';
  if (!tenantId || !actorId || !key || key.length > 120) return fail('CONSOLE_DRAFT_INVALID');
  if (findForbiddenKey(options.value)) return fail('CONSOLE_DRAFT_SENSITIVE');
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(options.value ?? null), 'utf8'); } catch { return fail('CONSOLE_DRAFT_INVALID'); }
  if (size > CONSOLE_DRAFT_MAX_BYTES) return fail('CONSOLE_DRAFT_TOO_LARGE');
  const drafts = rowsOf(data, 'v2_console_drafts');
  const id = scopedKey(tenantId, actorId, key);
  const prior = drafts[id];
  const draft = {
    id, tenant_id: tenantId, actor_id: actorId, key,
    value: options.value ?? null,
    revision: (prior?.revision ?? 0) + 1,
    created_at: prior?.created_at ?? at,
    updated_at: at,
    rule_version: CONTINUITY_RULE_VERSION,
  };
  drafts[id] = draft;
  const events = rowsOf(data, 'v2_console_events');
  const eventId = stableId('cev', [tenantId, actorId, at, 'draft_saved', id, draft.revision, Object.keys(events).length]);
  events[eventId] = {
    id: eventId, tenant_id: tenantId, actor_id: actorId,
    session_id: options.sessionId ?? null, kind: 'draft_saved', at,
    payload: { draft_key: key, revision: draft.revision, bytes: size },
    rule_version: CONTINUITY_RULE_VERSION, append_only: true,
  };
  return ok({ draft: { ...draft }, event_id: eventId, bytes: size });
}

function findForbiddenKey(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  for (const [key, nested] of Object.entries(value)) {
    const lower = String(key).toLowerCase();
    if (CONSOLE_DRAFT_FORBIDDEN_KEYS.some(forbidden => lower.includes(forbidden))) return true;
    if (findForbiddenKey(nested, depth + 1)) return true;
  }
  return false;
}

export function getConsoleDraft(data, tenantId, actorId, key) {
  const draft = rowsOf(data, 'v2_console_drafts')[scopedKey(tenantId, actorId, key)];
  if (!draft || draft.tenant_id !== tenantId || draft.actor_id !== actorId) {
    return fail('CONSOLE_DRAFT_NOT_FOUND');
  }
  return ok({ draft: { ...draft } });
}

export function listConsoleDrafts(data, tenantId, actorId, options = {}) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const items = Object.values(rowsOf(data, 'v2_console_drafts'))
    .filter(row => row.tenant_id === tenantId && row.actor_id === actorId)
    .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
    .slice(0, limit)
    .map(row => ({ ...row }));
  return ok({ items, total: items.length, tenant_id: tenantId, actor_id: actorId });
}

/** 页面事件审计：append-only，只新增不修改/删除；事件类型白名单。 */
export function recordConsoleEvent(data, options = {}) {
  const at = atOf(options);
  const { tenantId, actorId } = options;
  const kind = typeof options.kind === 'string' ? options.kind : '';
  if (!tenantId || !actorId || !CONSOLE_EVENT_KINDS.includes(kind) || kind === 'rollout_enable_rejected') {
    return fail('CONSOLE_EVENT_INVALID');
  }
  const events = rowsOf(data, 'v2_console_events');
  const id = stableId('cev', [tenantId, actorId, at, kind, Object.keys(events).length]);
  const event = {
    id, tenant_id: tenantId, actor_id: actorId, session_id: options.sessionId ?? null,
    kind, at, payload: options.payload ?? {},
    rule_version: CONTINUITY_RULE_VERSION, append_only: true,
  };
  events[id] = event;
  return ok({ event: { ...event } });
}

export function listConsoleEvents(data, tenantId, options = {}) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const items = Object.values(rowsOf(data, 'v2_console_events'))
    .filter(row => row.tenant_id === tenantId)
    .filter(row => options.actorId ? row.actor_id === options.actorId : true)
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
    .slice(0, limit)
    .map(row => ({ ...row }));
  return ok({ items, total: items.length, tenant_id: tenantId, append_only: true });
}
