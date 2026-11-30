/**
 * V2.0 W11 / P0-10 前后端贯通切片：独立工作台脚本（不加载 legacy 的 auth.js/app.js）。
 *
 * 原则：
 * - 所有业务数据来自服务端；不使用 localStorage 伪造余额、订单、任务或完成状态。
 * - 本地只保存非敏感界面偏好（当前面板 / 贯通会话 ID 引用），凭证绝不落盘。
 * - 失败一律按服务端统一错误体渲染（code / message / action / retryable / trace_id / field），
 *   不把 401/403/422 渲染成成功或「没有数据」。
 * - 上线开关启用恒 403，页面如实展示拒绝；不产生真实切换或监控数据。
 */
import { api, setSession, ApiFailure, currentTenantId } from './api.js';
import { initMembersPanel, activateMembersPanel } from './v2-members.js';

const $ = id => document.getElementById(id);
const UI_KEY = 'v2.ui.active_panel';
const SESSION_KEY = 'v2.console.session_id';

const state = {
  ready: false,
  authenticated: false,
  sessionId: null,
  activePanel: 'contract',
  contract: null,
  modules: null,
};

function tone(kind) {
  return { ok: 'ok', bad: 'bad', warn: 'warn', busy: 'busy' }[kind] ?? '';
}

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  if (kind) el.dataset.tone = tone(kind);
  else delete el.dataset.tone;
}

/** R10 统一错误体：从 ApiFailure.body 读取完整字段，失败不渲染成成功。 */
function errorFields(error) {
  const body = error instanceof ApiFailure ? (error.body ?? {}) : {};
  return {
    code: body.code ?? body.error ?? error?.code ?? 'REQUEST_FAILED',
    message: body.message ?? error?.message ?? '请求失败',
    action: body.action ?? '请稍后重试',
    retryable: typeof body.retryable === 'boolean' ? (body.retryable ? '是' : '否') : '未提供',
    trace_id: body.trace_id ?? '未提供',
    field: body.field ?? '未提供',
    status: error?.status ?? '未提供',
  };
}

function renderError(container, error, intro) {
  if (!container) return;
  const f = errorFields(error);
  container.replaceChildren();
  const dl = document.createElement('dl');
  dl.className = 'error-grid';
  const rows = [
    ['结果', intro ?? `请求被拒绝（HTTP ${f.status}）`],
    ['error code', f.code],
    ['说明', f.message],
    ['可执行下一步', f.action],
    ['retryable', f.retryable],
    ['trace_id', f.trace_id],
    ['字段定位', f.field],
  ];
  for (const [key, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    dd.textContent = String(value);
    dl.append(dt, dd);
  }
  container.append(dl);
}

function summary(text, limit = 420) {
  return text.length > limit ? `${text.slice(0, limit)}…（已截断）` : text;
}

function renderTable(tbody, rows, columns) {
  tbody.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = columns.length;
    td.textContent = '服务端未返回记录（不虚构数据）。';
    tr.append(td);
    tbody.append(tr);
    return;
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const column of columns) {
      const td = document.createElement('td');
      td.textContent = String(row[column] ?? '—');
      tr.append(td);
    }
    tbody.append(tr);
  }
}

// ---------------------------------------------------------------- 面板切换（刷新恢复）

function switchPanel(name, { announce = true } = {}) {
  if (!['contract', 'pages', 'members', 'rollout', 'recovery', 'drafts'].includes(name)) return;
  state.activePanel = name;
  for (const panel of document.querySelectorAll('.panel')) {
    panel.classList.toggle('is-active', panel.id === `panel-${name}`);
  }
  for (const button of document.querySelectorAll('.nav button')) {
    if (button.dataset.panel === name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  try { sessionStorage.setItem(UI_KEY, name); } catch { /* 隐私模式忽略 */ }
  // W15：成员/账单权益页首次进入时按需从服务端读取（已读则不重复请求）。
  if (name === 'members') void activateMembersPanel();
  if (announce) setStatus($('global-status'), `已切换到「${name}」面板；数据一律从服务端读取。`, 'ok');
}

function restorePanel() {
  try {
    const saved = sessionStorage.getItem(UI_KEY);
    if (saved) switchPanel(saved, { announce: false });
  } catch { /* 隐私模式忽略 */ }
}

// ---------------------------------------------------------------- 认证（独立，不依赖 legacy auth.js）

async function publishSession(session) {
  state.authenticated = Boolean(session?.authenticated);
  const identity = $('identity-text');
  if (state.authenticated) {
    const tenant = session.tenant?.name ?? session.tenant?.id ?? '未知空间';
    const role = session.role ?? '未提供';
    identity.replaceChildren();
    const strong = document.createElement('b');
    strong.textContent = `${session.account?.display_name ?? session.account?.email ?? '已登录账户'}`;
    identity.append('当前会话：', strong, ` · 空间 ${tenant} · 角色 ${role} · 模式 session`);
    $('auth-gate').hidden = true;
    $('phase-label').textContent = '已登录 · 只读贯通';
  } else {
    identity.textContent = '当前未登录（服务端会话模式）。请在下方登录后读取贯通状态；未登录期间不发起业务请求。';
    $('auth-gate').hidden = false;
    $('phase-label').textContent = '未登录';
  }
}

async function bootAuth() {
  let session;
  try { session = await api.session(); } catch (error) {
    setStatus($('auth-status'), `会话读取失败：${errorFields(error).message}（${errorFields(error).code}）`, 'bad');
    await publishSession(null);
    return;
  }
  setSession(session);
  await publishSession(session);
  if (state.authenticated) await initConsole();
}

async function authenticate(kind) {
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const tenantName = $('auth-tenant').value.trim();
  if (!email || !password) {
    setStatus($('auth-status'), '请填写邮箱与口令。', 'warn');
    return;
  }
  setStatus($('auth-status'), '正在提交，结果以服务端裁决为准。', 'busy');
  try {
    if (kind === 'register') {
      if (!tenantName) { setStatus($('auth-status'), '注册需要填写空间名称。', 'warn'); return; }
      await api.register({ email, password, display_name: email.split('@')[0], tenant_name: tenantName });
    } else {
      await api.login({ email, password });
    }
    const session = await api.session();
    setSession(session);
    await publishSession(session);
    setStatus($('auth-status'), '登录成功，正在读取贯通状态。', 'ok');
    if (state.authenticated) await initConsole();
  } catch (error) {
    const f = errorFields(error);
    setStatus($('auth-status'), `${kind === 'register' ? '注册' : '登录'}失败：${f.code} · ${f.message} · ${f.action}`, 'bad');
  }
}

// ---------------------------------------------------------------- 初始化（全部服务端数据）

async function initConsole() {
  if (!state.authenticated || state.ready) return;
  state.ready = true;
  restorePanel();
  setStatus($('global-status'), '正在从服务端读取贯通契约与恢复快照。', 'busy');
  await Promise.allSettled([
    loadContract(),
    loadModules(),
    loadPages(),
    loadRollout(),
    openRecovery(),
    loadSessions(),
    initMembersPanel(),
  ]);
  setStatus($('global-status'), '贯通状态已从服务端读取完成；开关恒关闭，阻塞项未清零。', 'ok');
}

async function loadContract() {
  const out = $('contract-out');
  setStatus(out, '读取中。', 'busy');
  try {
    const data = await api.v2ConsoleContract();
    state.contract = data;
    const lines = [
      `模块 ${data.module} / ${data.package} · 规则 ${data.rule_version}`,
      `testing:${data.testing} · rehearsal:${data.rehearsal} · real_money:${data.real_money} · production_data_touched:${data.production_data_touched}`,
      `贯通表：${(data.tables ?? []).join('、')}`,
      `未解除阻塞（${(data.unresolved_blockers ?? []).length}）：${(data.unresolved_blockers ?? []).join('、')}`,
      `P0 出口可达：${data.p0_exit_reachable}（不可达，如实标注）`,
      `说明：${data.note}`,
    ];
    setStatus(out, lines.join('\n'), 'ok');
  } catch (error) {
    setStatus(out, `契约读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function loadModules() {
  const out = $('modules-out');
  setStatus(out, '读取中。', 'busy');
  try {
    const data = await api.v2ConsoleModules();
    state.modules = data;
    const lines = (data.modules ?? []).map(item =>
      `${item.module} · ${item.package} · ${item.section} · ${item.mode} · ${item.label}`);
    setStatus(out, lines.join('\n') || '服务端未返回模块。', 'ok');
  } catch (error) {
    setStatus(out, `模块清单读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function loadPages() {
  const tbody = $('pages-body');
  try {
    const data = state.contract ?? await api.v2ConsoleContract();
    const rows = (data.pages ?? []).map(page => ({
      page: page.label, phase: page.phase, module: page.module,
      status: page.status === 'console_slice' ? '贯通切片（只读）'
        : page.status === 'implemented' ? '已实现（可操作）'
        : '延期（P1）',
    }));
    renderTable(tbody, rows, ['page', 'phase', 'module', 'status']);
  } catch (error) {
    renderTable(tbody, [{ page: `读取失败：${errorFields(error).code}`, phase: '—', module: '—', status: errorFields(error).message }], ['page', 'phase', 'module', 'status']);
  }
}

async function loadRollout() {
  const out = $('rollout-out');
  setStatus(out, '读取中。', 'busy');
  try {
    const data = await api.v2ConsoleRollout();
    const lines = [
      `上线开关 enabled：${data.enabled}（恒关闭）`,
      `production_launch：${data.production_launch} · rehearsal：${data.rehearsal}`,
      `监控：${data.monitoring} · ${data.monitoring_note}`,
      `门禁：${data.gate} · 未解除阻塞 ${data.blocker_count} 项：${(data.unresolved_blockers ?? []).join('、')}`,
      `启用尝试被拒次数：${data.enable_attempts_rejected}`,
      `P0 出口可达：${data.p0_exit_reachable}`,
      `说明：${data.note}`,
    ];
    setStatus(out, lines.join('\n'), 'warn');
  } catch (error) {
    setStatus(out, `状态读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function attemptEnable() {
  const container = $('rollout-error');
  container.replaceChildren();
  const p = document.createElement('dd');
  p.textContent = '正在提交启用请求，结果以服务端裁决为准。';
  container.append(p);
  try {
    await api.v2ConsoleEnableRollout({ scope: 'production_launch' });
    // 服务端若意外返回 2xx，也如实标注为「与契约不符」，绝不渲染成启用成功。
    renderError(container, { status: 200, code: 'UNEXPECTED_SUCCESS', message: '服务端未按恒拒契约拒绝，需人工核查' },
      '异常：启用请求未返回 403');
  } catch (error) {
    renderError(container, error, `启用请求被拒绝（HTTP ${error?.status ?? '未提供'}）`);
  }
  await loadRollout();
}

// ---------------------------------------------------------------- 刷新恢复 / 会话 / 事件

function recoveryText(snapshot) {
  if (!snapshot) return '服务端未返回恢复快照。';
  const lines = [
    `重建时间：${snapshot.rebuilt_at} · 规则 ${snapshot.rule_version}`,
    `rehearsal:${snapshot.rehearsal} · real_money:${snapshot.real_money} · production_data_touched:${snapshot.production_data_touched}`,
    `身份：${snapshot.identity?.tenant_id ?? '—'} / ${snapshot.identity?.actor_id ?? '—'} · v2_role ${snapshot.identity?.v2_role ?? '—'} · mode ${snapshot.identity?.mode ?? '—'}`,
    `贯通会话：${snapshot.session?.id ?? '未建立'} · 恢复次数 ${snapshot.session?.recovery_count ?? 0}`,
    `草稿数：${(snapshot.drafts ?? []).length} · 最近事件数：${(snapshot.recent_events ?? []).length}`,
    `上线开关 enabled：${snapshot.rollout?.enabled}（恒关闭）`,
    `说明：${snapshot.note}`,
  ];
  return lines.join('\n');
}

async function openRecovery() {
  const out = $('recovery-out');
  setStatus(out, '正在建立 / 复用贯通会话并从服务端重建快照。', 'busy');
  try {
    const prior = state.sessionId ?? readSessionRef();
    const result = await api.v2ConsoleOpenRecovery(prior ? { session_id: prior } : {});
    state.sessionId = result.session?.id ?? null;
    if (state.sessionId) writeSessionRef(state.sessionId);
    setStatus(out, `${result.resumed ? '已复用会话并从服务端重建' : '已建立会话并重建'}：\n${recoveryText(result.snapshot)}`, 'ok');
    await loadSessions();
  } catch (error) {
    setStatus(out, `恢复失败：${errorFields(error).code} · ${errorFields(error).message} · ${errorFields(error).action}`, 'bad');
  }
}

async function readRecovery() {
  const out = $('recovery-out');
  setStatus(out, '只读重建快照中。', 'busy');
  try {
    const result = await api.v2ConsoleRecovery(readSessionRef());
    setStatus(out, recoveryText(result), 'ok');
  } catch (error) {
    setStatus(out, `只读重建失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function loadSessions() {
  const out = $('sessions-out');
  try {
    const [sessions, events] = await Promise.all([api.v2ConsoleSessions(), api.v2ConsoleEvents()]);
    const lines = [
      `贯通会话数：${sessions.total ?? 0}`,
      ...(sessions.items ?? []).map(item => `  ${item.id} · 打开 ${item.opened_at} · 恢复 ${item.recovery_count} 次`),
      `append-only 事件数：${events.total ?? 0}（只新增，不修改 / 删除）`,
      ...(events.items ?? []).slice(0, 8).map(item => `  ${item.kind} · ${item.at}`),
    ];
    setStatus(out, lines.join('\n'), 'ok');
  } catch (error) {
    setStatus(out, `会话 / 事件读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

function readSessionRef() {
  try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; }
}
function writeSessionRef(id) {
  try { sessionStorage.setItem(SESSION_KEY, id); } catch { /* 隐私模式忽略 */ }
}

// ---------------------------------------------------------------- 草稿 / 事件 / 探测

async function saveDraft() {
  const key = $('draft-key').value.trim() || 'v2.ui.active_panel';
  const value = $('draft-value').value;
  try {
    const result = await api.v2ConsolePutDraft(key, { value, session_id: readSessionRef() });
    setStatus($('drafts-out'), `草稿已保存：${result.draft?.key} · revision ${result.draft?.revision} · ${result.bytes} 字节（只含非敏感界面偏好）`, 'ok');
  } catch (error) {
    const f = errorFields(error);
    setStatus($('drafts-out'), `草稿保存失败：${f.code} · ${f.message} · ${f.action}`, 'bad');
  }
}

async function listDrafts() {
  try {
    const result = await api.v2ConsoleDrafts();
    const lines = (result.items ?? []).map(item =>
      `${item.key} · revision ${item.revision} · 更新 ${item.updated_at} · 值 ${JSON.stringify(item.value)}`);
    setStatus($('drafts-out'), lines.join('\n') || '服务端暂无草稿（不虚构数据）。', 'ok');
  } catch (error) {
    setStatus($('drafts-out'), `草稿读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function listEvents() {
  try {
    const result = await api.v2ConsoleEvents();
    const lines = (result.items ?? []).map(item => `${item.kind} · ${item.at} · append_only:${item.append_only}`);
    setStatus($('drafts-out'), lines.join('\n') || '服务端暂无事件。', 'ok');
  } catch (error) {
    setStatus($('drafts-out'), `事件读取失败：${errorFields(error).code} · ${errorFields(error).message}`, 'bad');
  }
}

async function saveSensitiveDraft() {
  try {
    await api.v2ConsolePutDraft('v2.ui.should_reject', { value: { password: 'not-a-real-secret', theme: 'dark' }, session_id: readSessionRef() });
    setStatus($('draft-sensitive-out'), '异常：服务端未按契约拒绝含凭证字段的草稿，需人工核查。', 'bad');
  } catch (error) {
    const f = errorFields(error);
    setStatus($('draft-sensitive-out'), `已按契约拒绝：${f.code} · ${f.message} · ${f.action}（凭证字段未落盘）`, 'ok');
  }
}

// 真实端点探测：逐个调用各模块只读契约；成功与失败都按服务端原样呈现。
async function probeContracts() {
  const out = $('probe-out');
  setStatus(out, '正在逐个探测只读契约端点。', 'busy');
  const calls = [
    ['V2-W01 contract', () => callContract('/api/v2/contract')],
    ['V2-W05 素材契约', () => api.v2AssetContract()],
    ['V2-W06 游客契约', () => api.v2GuestContract()],
    ['V2-W07 影响分析契约', () => api.v2ImpactContract()],
    ['V2-W08 生产链契约', () => api.v2ProductionContract()],
    ['V2-W09 订阅契约', () => api.v2SubscriptionContract()],
    ['V2-W10 迁移契约', () => api.v2MigrationContract()],
    ['V2-W11 贯通契约', () => api.v2ConsoleContract()],
  ];
  const lines = [];
  for (const [label, invoke] of calls) {
    try {
      const data = await invoke();
      lines.push(`${label}：HTTP 200 · module ${data?.module ?? '—'} · testing ${String(data?.testing ?? '未提供')} · ${summary(JSON.stringify(data))}`);
    } catch (error) {
      const f = errorFields(error);
      lines.push(`${label}：HTTP ${f.status} · ${f.code} · ${f.message} · 下一步 ${f.action}`);
    }
  }
  setStatus(out, lines.join('\n'), 'ok');
}

async function callContract(route) {
  // W01 契约端点不在 api.js 封装里，直接用同源 fetch（带会话 cookie 与租户头由 cookie 决定）。
  const response = await fetch(route, { credentials: 'same-origin', headers: { 'x-tenant-id': currentTenantId() ?? '' } });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) throw new ApiFailure(response.status, payload?.error ?? 'REQUEST_FAILED',
    payload?.message ?? `请求失败（HTTP ${response.status}）`, payload?.details, payload);
  return payload;
}

// ---------------------------------------------------------------- 事件绑定

function bind() {
  for (const button of document.querySelectorAll('.nav button')) {
    button.addEventListener('click', () => switchPanel(button.dataset.panel));
  }
  $('btn-login').addEventListener('click', () => void authenticate('login'));
  $('btn-register').addEventListener('click', () => void authenticate('register'));
  $('btn-contract').addEventListener('click', () => void loadContract());
  $('btn-modules').addEventListener('click', () => void loadModules());
  $('btn-probe').addEventListener('click', () => void probeContracts());
  $('btn-rollout').addEventListener('click', () => void loadRollout());
  $('btn-enable').addEventListener('click', () => void attemptEnable());
  $('btn-recovery').addEventListener('click', () => void openRecovery());
  $('btn-recovery-read').addEventListener('click', () => void readRecovery());
  $('btn-draft-save').addEventListener('click', () => void saveDraft());
  $('btn-draft-list').addEventListener('click', () => void listDrafts());
  $('btn-events').addEventListener('click', () => void listEvents());
  $('btn-draft-sensitive').addEventListener('click', () => void saveSensitiveDraft());
}

// currentTenantId 由 api.js 导出；同源会话下租户头为空时服务端按会话租户裁决。
bind();
void bootAuth();
