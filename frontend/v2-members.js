/**
 * V2.0 W15 / P0-10 切片：R12「成员/账单权益」页面（独立脚本，不改写 legacy 前端）。
 *
 * 需求依据（02-PRD 原文）：
 * - R12 第 8 行「成员/账单权益｜邀请、角色、周期、三类余额、流水｜邀请失效/到期/支付待核实」；
 * - R02 权限矩阵「邀请/移除编辑人员：店主 是 / 管理员 是 / 编辑 否」「任免管理员、转让店主：店主 是 / 管理员 否 / 编辑 否」；
 * - R12 通用要求「禁止固定计时器伪造完成、空按钮和虚构余额」。
 *
 * 原则：
 * - 所有成员、邀请、转让、余额、权益、流水均来自服务端；页面不做本地推算、不虚构记录。
 * - 明文凭证（邀请 token / 转让 token）只在创建响应出现一次，页面显示后即丢弃，不写入
 *   localStorage / sessionStorage / 草稿。
 * - 权限不足时不隐藏事实：按钮按 PRD 矩阵禁用并给出原因，真正的拒绝仍由服务端裁决，
 *   失败一律按 R10 统一错误体（code / message / action / retryable / trace_id / field）渲染。
 * - 沙盒/未冻结口径（testing、未定案价格与权益）在界面上显式标注，不冒充真实余额或已购套餐。
 */
import { api, setSession, ApiFailure } from './api.js';

const $ = id => document.getElementById(id);

const ROLE_LABELS = Object.freeze({
  shop_owner: '店主',
  admin: '管理员',
  editor: '编辑人员',
  legacy_unresolved: '历史记录（未收敛）',
});
const INVITE_STATUS_LABELS = Object.freeze({
  pending: '待接受', accepted: '已接受', revoked: '已撤销', expired: '已过期',
});
const TRANSFER_STATUS_LABELS = Object.freeze({
  pending: '待目标接受', accepted: '已接受', rejected: '已拒绝', revoked: '已撤销', expired: '已过期',
});
/** W17：append-only 事件标签。未知事件原样显示，不编造、不补全。 */
const TRANSFER_EVENT_LABELS = Object.freeze({
  created: '发起转让', accepted: '目标接受', rejected: '目标拒绝', revoked: '店主撤销',
});
const UNIT_FALLBACK_LABELS = Object.freeze({ creation_point: '创作点', hd_download: '高清下载次数' });
const MANAGE_ROLES = new Set(['shop_owner', 'admin']);

const state = {
  workspace: null,
  tenants: [],
  members: [],
  invitations: [],
  transfers: [],
  balances: null,
  entries: [],
  entitlements: [],
  policy: null,
  loaded: false,
  pendingRemove: null,
};

let bound = false;

// ---------------------------------------------------------------- 通用渲染

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  if (kind) el.dataset.tone = kind;
  else delete el.dataset.tone;
}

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

/** 统一错误体按字段逐条渲染；失败绝不显示成成功或「没有数据」。 */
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

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text == null || text === '' ? '—' : String(text);
  if (className) td.className = className;
  return td;
}

function fillEmptyRow(tbody, columns, message) {
  tbody.replaceChildren();
  const tr = document.createElement('tr');
  const td = document.createElement('td');
  td.colSpan = columns;
  td.textContent = message;
  tr.append(td);
  tbody.append(tr);
}

function badge(text, mode) {
  const span = document.createElement('span');
  span.className = 'badge';
  span.textContent = text;
  if (mode) span.dataset.mode = mode;
  return span;
}

function roleOfRow(row) {
  return row?.v2_role ?? 'legacy_unresolved';
}

function myRole() {
  return state.workspace?.v2_role ?? null;
}

function isOwner() {
  return myRole() === 'shop_owner';
}

function canManageMembers() {
  return MANAGE_ROLES.has(myRole());
}

function isShop() {
  return state.workspace?.workspace_type === 'shop';
}

function shortAccount(id) {
  if (!id) return '—';
  const text = String(id);
  return text.length > 16 ? `${text.slice(0, 10)}…${text.slice(-4)}` : text;
}

// ---------------------------------------------------------------- 读取

async function loadTenants() {
  const select = $('mem-tenant-select');
  try {
    const data = await api.listMyTenants();
    state.tenants = data.tenants ?? [];
    select.replaceChildren();
    for (const tenant of state.tenants) {
      const option = document.createElement('option');
      option.value = tenant.tenant_id;
      option.textContent = `${tenant.name ?? tenant.tenant_id}（${ROLE_LABELS[tenant.role] ?? tenant.role}）${tenant.active ? ' · 当前空间' : ''}`;
      if (tenant.active) option.selected = true;
      select.append(option);
    }
    if (!state.tenants.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '服务端未返回可访问空间';
      select.append(option);
    }
    let note = `可访问空间 ${state.tenants.length} 个。`;
    if (state.tenants.length > 1) note += '切换空间会改变会话所在租户，页面随后重新从服务端读取。';
    setStatus($('mem-tenant-out'), note, 'ok');
  } catch (error) {
    const f = errorFields(error);
    setStatus($('mem-tenant-out'), `空间列表读取失败：${f.code} · ${f.message} · ${f.action}`, 'bad');
  }
}

async function loadWorkspace() {
  const out = $('mem-ws-out');
  setStatus(out, '读取中。', 'busy');
  try {
    const data = await api.v2Workspace();
    state.workspace = data;
    const lines = [
      `空间：${data.tenant_id} · 类型 ${data.workspace_type === 'shop' ? '店铺空间' : '个人空间'}`,
      `我的角色：${ROLE_LABELS[data.v2_role] ?? data.v2_role ?? '未提供'} · 模式 ${data.mode}`,
      `成员数：${data.member_count} · 邀请开放：${data.invitation_open ? '是' : '否'}`,
    ];
    setStatus(out, lines.join('\n'), 'ok');
    const upgradeCard = $('mem-upgrade-card');
    if (upgradeCard) upgradeCard.hidden = data.workspace_type === 'shop';
    if (data.workspace_type !== 'shop') {
      setStatus($('mem-upgrade-note'),
        '个人空间只有本人，首期不开放成员邀请。升级为店铺空间会开放成员邀请，属于权限边界变化：仅店主可执行、需显式确认。',
        'warn');
    }
  } catch (error) {
    const f = errorFields(error);
    setStatus(out, `空间信息读取失败：${f.code} · ${f.message} · ${f.action}`, 'bad');
  }
}

async function loadMembers() {
  const tbody = $('mem-members-body');
  try {
    const data = await api.listV2Members();
    state.members = data.members ?? [];
    renderMembers();
  } catch (error) {
    const f = errorFields(error);
    fillEmptyRow(tbody, 5, `成员读取失败：${f.code} · ${f.message} · ${f.action}`);
    setStatus($('mem-members-out'), `成员读取失败（HTTP ${f.status}）：${f.code} · ${f.action}`, 'bad');
  }
}

function renderMembers() {
  const tbody = $('mem-members-body');
  tbody.replaceChildren();
  if (!state.members.length) {
    fillEmptyRow(tbody, 5, '服务端未返回成员记录（不虚构成员）。');
    return;
  }
  const me = state.workspace?.principal ?? null;
  for (const row of state.members) {
    const role = roleOfRow(row);
    const isSelf = me && row.actor_id === me;
    const tr = document.createElement('tr');

    tr.append(cell(shortAccount(row.actor_id), 'mono'));
    const roleCell = document.createElement('td');
    roleCell.append(document.createTextNode(ROLE_LABELS[role] ?? role));
    roleCell.append(document.createTextNode(' '));
    roleCell.append(badge(role, role === 'legacy_unresolved' ? 'testing' : null));
    tr.append(roleCell);
    tr.append(cell(row.source));
    tr.append(cell(row.created_at));

    const actions = document.createElement('td');
    const disabledReason = (() => {
      if (!canManageMembers()) return '编辑人员无成员管理权限';
      if (isSelf) return '不能修改自己的角色';
      if (role === 'shop_owner') return '店主转让请用下方「店主转让」';
      if (role === 'admin' && !isOwner()) return '任免管理员仅店主可操作';
      if (role === 'legacy_unresolved') return '历史记录需先完成归属收敛（P0-09）';
      return null;
    })();

    if (disabledReason) {
      const span = document.createElement('span');
      span.className = 'muted-note';
      span.textContent = disabledReason;
      actions.append(span);
    } else {
      const select = document.createElement('select');
      select.dataset.actor = row.actor_id;
      select.setAttribute('aria-label', `修改 ${shortAccount(row.actor_id)} 的角色`);
      for (const option of ['admin', 'editor']) {
        const opt = document.createElement('option');
        opt.value = option;
        opt.textContent = ROLE_LABELS[option];
        if (option === role) opt.selected = true;
        select.append(opt);
      }
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'ghost';
      save.textContent = '保存角色';
      save.dataset.action = 'save-role';
      save.dataset.actor = row.actor_id;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'quiet';
      const confirming = state.pendingRemove === row.actor_id;
      remove.textContent = confirming ? '确认移除' : '移除成员';
      remove.dataset.action = 'remove-member';
      remove.dataset.actor = row.actor_id;
      if (confirming) remove.dataset.confirm = '1';

      const wrap = document.createElement('div');
      wrap.className = 'row-actions';
      wrap.append(select, save, remove);
      actions.append(wrap);
    }
    tr.append(actions);
    tbody.append(tr);
  }
}

async function loadInvitations() {
  const tbody = $('mem-invites-body');
  try {
    const data = await api.listInvitations();
    state.invitations = data.invitations ?? [];
    renderInvitations();
  } catch (error) {
    const f = errorFields(error);
    if (error?.status === 403) {
      fillEmptyRow(tbody, 5, `无权读取邀请（${f.code}）：${f.message} · ${f.action}`);
    } else {
      fillEmptyRow(tbody, 5, `邀请读取失败：${f.code} · ${f.message} · ${f.action}`);
    }
  }
}

function renderInvitations() {
  const tbody = $('mem-invites-body');
  tbody.replaceChildren();
  if (!isShop()) {
    fillEmptyRow(tbody, 5, '当前是个人空间：首期不开放成员邀请。');
    return;
  }
  if (!state.invitations.length) {
    fillEmptyRow(tbody, 5, '服务端未返回邀请记录（不虚构邀请）。');
    return;
  }
  for (const row of state.invitations) {
    const status = row.effective_status ?? row.status;
    const tr = document.createElement('tr');
    tr.append(cell(row.target_email, 'mono'));
    tr.append(cell(ROLE_LABELS[row.target_role] ?? row.target_role));
    const statusCell = document.createElement('td');
    statusCell.append(document.createTextNode(INVITE_STATUS_LABELS[status] ?? status));
    if (status === 'expired' || status === 'revoked') statusCell.append(document.createTextNode(' '));
    if (status === 'expired') statusCell.append(badge('已失效', 'testing'));
    tr.append(statusCell);
    tr.append(cell(row.expires_at));
    const actions = document.createElement('td');
    if (status === 'pending' && canManageMembers()) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'quiet';
      revoke.textContent = '撤销邀请';
      revoke.dataset.action = 'revoke-invite';
      revoke.dataset.invite = row.id;
      actions.append(revoke);
    } else if (status === 'pending') {
      const span = document.createElement('span');
      span.className = 'muted-note';
      span.textContent = '编辑人员无撤销权限';
      actions.append(span);
    } else {
      actions.append(document.createTextNode('—'));
    }
    tr.append(actions);
    tbody.append(tr);
  }
}

async function loadTransfers() {
  const tbody = $('mem-transfers-body');
  try {
    const data = await api.listOwnerTransfers();
    state.transfers = data.transfers ?? [];
    renderTransfers();
    renderTransferTimeline();
  } catch (error) {
    const f = errorFields(error);
    fillEmptyRow(tbody, 6, `转让记录读取失败：${f.code} · ${f.message} · ${f.action}`);
    renderTransferTimelineFailure(error);
  }
}

function renderTransfers() {
  const tbody = $('mem-transfers-body');
  tbody.replaceChildren();
  if (!isShop()) {
    fillEmptyRow(tbody, 6, '当前是个人空间：无店主转让。');
    renderTransferTargets();
    return;
  }
  if (!state.transfers.length) {
    fillEmptyRow(tbody, 6, '服务端未返回转让记录（不虚构转让）。');
    renderTransferTargets();
    return;
  }
  for (const row of state.transfers) {
    const status = row.effective_status ?? row.status;
    const tr = document.createElement('tr');
    tr.append(cell(shortAccount(row.from_account), 'mono'));
    tr.append(cell(shortAccount(row.to_account), 'mono'));
    const statusCell = document.createElement('td');
    statusCell.append(document.createTextNode(TRANSFER_STATUS_LABELS[status] ?? status));
    tr.append(statusCell);
    tr.append(cell(row.created_at));
    tr.append(cell(row.expires_at));
    const actions = document.createElement('td');
    if (status === 'pending' && isOwner()) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'quiet';
      revoke.textContent = '撤销转让';
      revoke.dataset.action = 'revoke-transfer';
      revoke.dataset.transfer = row.id;
      actions.append(revoke);
    } else if (status === 'pending') {
      const span = document.createElement('span');
      span.className = 'muted-note';
      span.textContent = '仅店主可撤销';
      actions.append(span);
    } else {
      actions.append(document.createTextNode('—'));
    }
    tr.append(actions);
    tbody.append(tr);
  }
  renderTransferTargets();
}

/**
 * W17：append-only 转让历史只读时间线。
 * - 事件只来自 state.transfers（服务端 GET 端点返回的 history），按 at 升序展示；
 * - 不新增/修改/删除事件，不本地推算状态，不虚构记录，不回显凭证；
 * - 未知 event 原样显示，不编造标签；无 history 或空列表走明确空态；
 * - 读取失败走 R10 统一错误体，绝不显示成「无历史」。
 */
function collectTransferEvents() {
  const events = [];
  for (const transfer of state.transfers) {
    const history = Array.isArray(transfer.history) ? transfer.history : [];
    for (const entry of history) {
      events.push({
        event: entry?.event ?? '',
        at: entry?.at ?? '',
        by: entry?.by ?? '',
        transferId: transfer.id ?? '',
        from: transfer.from_account ?? '',
        to: transfer.to_account ?? '',
      });
    }
  }
  events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return events;
}

function renderTransferTimeline() {
  const out = $('mem-transfer-timeline-out');
  const list = $('mem-transfer-timeline');
  list.replaceChildren();
  const totalTransfers = state.transfers.length;
  const events = collectTransferEvents();
  const withHistory = state.transfers.filter(item => Array.isArray(item.history)).length;
  out.dataset.state = 'ok';
  setStatus(out,
    `共 ${totalTransfers} 条转让记录、${withHistory} 条附带事件链、${events.length} 条 append-only 事件；按时间升序只读展示，不提供编辑或批量操作。`, 'ok');
  if (!events.length) {
    const li = document.createElement('li');
    li.dataset.state = 'empty';
    li.textContent = totalTransfers
      ? '服务端返回的转让记录未附带事件链（不虚构事件）。'
      : '服务端未返回转让记录（不虚构历史）。';
    list.append(li);
    return;
  }
  for (const entry of events) {
    const li = document.createElement('li');
    li.dataset.event = entry.event;
    li.dataset.at = entry.at;
    li.dataset.by = entry.by;
    li.dataset.transfer = entry.transferId;
    const at = document.createElement('time');
    at.dateTime = entry.at;
    at.textContent = entry.at || '时间未提供';
    const label = TRANSFER_EVENT_LABELS[entry.event] ?? (entry.event || '未标注事件');
    li.append(at, document.createTextNode(` · ${label} · 操作者 ${shortAccount(entry.by)}`));
    const ref = document.createElement('span');
    ref.className = 'mono';
    ref.textContent = ` · 转让 ${entry.transferId || '未提供'}（${shortAccount(entry.from)} → ${shortAccount(entry.to)}）`;
    li.append(ref);
    list.append(li);
  }
}

/** 读取失败：按 R10 统一错误体逐字段渲染，明确区别于「无历史」。 */
function renderTransferTimelineFailure(error) {
  const out = $('mem-transfer-timeline-out');
  const list = $('mem-transfer-timeline');
  out.dataset.state = 'failure';
  renderError(out, error, '转让历史读取失败（不等于无历史，不虚构事件）');
  list.replaceChildren();
  const li = document.createElement('li');
  li.dataset.state = 'failure';
  li.textContent = '服务端事件链未返回：本次读取失败，按上方统一错误体处理，不显示成「无历史」。';
  list.append(li);
}

/** 转让目标只能是本空间既有 admin/editor 成员；不虚构「邀请即转让」。 */
function renderTransferTargets() {
  const select = $('mem-transfer-target');
  if (!select) return;
  const me = state.workspace?.principal ?? null;
  const previous = select.value;
  select.replaceChildren();
  const candidates = state.members.filter(row =>
    row.actor_id !== me && ['admin', 'editor'].includes(roleOfRow(row)));
  if (!candidates.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '暂无可转让的既有成员（需先邀请并接受入店）';
    select.append(option);
    return;
  }
  for (const row of candidates) {
    const option = document.createElement('option');
    option.value = row.actor_id;
    option.textContent = `${shortAccount(row.actor_id)}（${ROLE_LABELS[roleOfRow(row)]}）`;
    if (row.actor_id === previous) option.selected = true;
    select.append(option);
  }
}

async function loadBilling() {
  renderBalances();
  renderEntitlements();
  try {
    const [balance, entries, entitlements, policy] = await Promise.all([
      api.v2LedgerBalance(),
      api.v2LedgerEntries(),
      api.v2ListEntitlements(),
      api.v2SubscriptionPolicy(),
    ]);
    state.balances = balance;
    state.entries = entries.entries ?? [];
    state.entitlements = entitlements.entitlements ?? [];
    state.policy = policy;
    renderBalances();
    renderEntitlements();
    renderPolicy();
    renderEntries();
    setStatus($('mem-billing-out'), '账户、权益与流水均来自服务端；沙盒口径（testing:true）已标注。', 'ok');
  } catch (error) {
    const f = errorFields(error);
    setStatus($('mem-billing-out'), `账单读取失败（HTTP ${f.status}）：${f.code} · ${f.message} · ${f.action}`, 'bad');
    fillEmptyRow($('mem-entries-body'), 7, `流水读取失败：${f.code} · ${f.message} · ${f.action}`);
  }
}

function renderBalances() {
  const out = $('mem-balances');
  if (!out) return;
  const balances = state.balances?.balances ?? null;
  if (!balances) {
    out.textContent = '读取中。';
    return;
  }
  out.replaceChildren();
  for (const unit of state.balances.units ?? []) {
    const balance = balances[unit];
    if (!balance) continue;
    const card = document.createElement('div');
    card.className = 'metric';
    const title = document.createElement('div');
    title.className = 'metric-title';
    title.append(document.createTextNode(balance.unit_label ?? UNIT_FALLBACK_LABELS[unit] ?? unit));
    if (balance.testing) title.append(document.createTextNode(' '), badge('testing', 'testing'));
    card.append(title);
    const detail = document.createElement('div');
    detail.className = 'metric-body';
    detail.textContent = `可用 ${balance.available} · 预留 ${balance.reserved} · 已消耗 ${balance.consumed} · 累计发放 ${balance.granted_total}`;
    card.append(detail);
    if (Array.isArray(balance.lots) && balance.lots.length) {
      const lots = document.createElement('ul');
      lots.className = 'plain';
      for (const lot of balance.lots) {
        const item = document.createElement('li');
        item.textContent = `${lot.kind} · 总计 ${lot.total} · 可用 ${lot.available} · 到期 ${lot.expires_at ?? '未定案（V08 未冻结）'} · ${lot.status}`;
        lots.append(item);
      }
      card.append(lots);
    }
    out.append(card);
  }
  if (!out.childElementCount) out.textContent = '服务端未返回余额单位。';
}

function renderEntitlements() {
  const out = $('mem-entitlements');
  if (!out) return;
  out.replaceChildren();
  const list = state.entitlements ?? [];
  if (!list.length) {
    out.textContent = '服务端未返回权益记录：未购买、未结算或沙盒未发放（不虚构套餐与周期）。';
    return;
  }
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['套餐配置', '状态', '周期开始', '周期结束', '发放权益', '口径']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const row of list) {
    const tr = document.createElement('tr');
    tr.append(cell(row.plan_id));
    tr.append(cell(row.status));
    tr.append(cell(row.period_start));
    tr.append(cell(row.period_end ?? '未定案'));
    tr.append(cell((row.grants ?? []).map(grant => `${UNIT_FALLBACK_LABELS[grant.unit] ?? grant.unit} ${grant.amount}`).join('、') || '—'));
    const modeCell = document.createElement('td');
    modeCell.append(badge(row.simulated ? 'simulated' : 'testing', row.simulated ? 'simulated' : 'testing'));
    tr.append(modeCell);
    tbody.append(tr);
  }
  table.append(tbody);
  out.append(table);
}

function renderPolicy() {
  const out = $('mem-policy');
  if (!out) return;
  const policy = state.policy;
  if (!policy) { out.textContent = '读取中。'; return; }
  const lines = [
    `到期后仍允许：${(policy.allowed_operations ?? []).join('、') || '（服务端未返回）'}`,
    `到期后禁止：${(policy.denied_operations ?? []).join('、') || '（服务端未返回）'}`,
    `当前裁决：allowed=${policy.allowed} · reason=${policy.reason ?? '未提供'} · operation=${policy.operation || '（未指定）'}`,
    '说明：购买点数与赠送点数分开计时；到期只关闭高级功能，不撤销已购买权益、不清零预留。',
  ];
  out.textContent = lines.join('\n');
}

function renderEntries() {
  const tbody = $('mem-entries-body');
  tbody.replaceChildren();
  const rows = state.entries ?? [];
  if (!rows.length) {
    fillEmptyRow(tbody, 7, '服务端未返回流水（不虚构账目）。');
    return;
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.append(cell(row.created_at));
    tr.append(cell(UNIT_FALLBACK_LABELS[row.unit] ?? row.unit));
    tr.append(cell(row.type));
    tr.append(cell(row.amount));
    tr.append(cell(row.available_delta));
    tr.append(cell(shortAccount(row.task_id)));
    tr.append(cell(row.memo));
    tbody.append(tr);
  }
}

// ---------------------------------------------------------------- 写操作

async function switchTenant() {
  const select = $('mem-tenant-select');
  const tenantId = select?.value ?? '';
  const out = $('mem-tenant-out');
  if (!tenantId) { setStatus(out, '请选择一个可访问空间。', 'warn'); return; }
  setStatus(out, '正在切换空间，结果以服务端裁决为准。', 'busy');
  try {
    const session = await api.switchTenant(tenantId);
    setSession(session);
    setStatus(out, `已切换到 ${tenantId}；页面将重新从服务端读取该空间数据。`, 'ok');
    // 空间变化会改变身份与全部列表：重新加载页面（面板偏好保存在 sessionStorage，刷新后回到本页）。
    window.location.reload();
  } catch (error) {
    renderError(out, error, `切换空间被拒绝（HTTP ${error?.status ?? '未提供'}）`);
  }
}

async function upgradeWorkspace() {
  const out = $('mem-upgrade-note');
  const confirmBox = $('mem-upgrade-confirm');
  if (!confirmBox?.checked) { setStatus(out, '请先勾选确认项：升级属于权限边界变化。', 'warn'); return; }
  setStatus(out, '正在升级空间，结果以服务端裁决为准。', 'busy');
  try {
    const result = await api.upgradeV2Workspace();
    setStatus(out, `空间已升级为 ${result.workspace_type}${result.changed ? '' : '（原本已是店铺，无变化）'}；正在重新读取。`, 'ok');
    await loadWorkspace();
    await Promise.allSettled([loadInvitations(), loadTransfers(), loadMembers()]);
  } catch (error) {
    renderError(out, error, `升级空间被拒绝（HTTP ${error?.status ?? '未提供'}）`);
  }
}

async function saveRole(actorId, selectEl) {
  const out = $('mem-members-out');
  const nextRole = selectEl?.value;
  if (!actorId || !nextRole) { setStatus(out, '请选择角色后再保存。', 'warn'); return; }
  setStatus(out, `正在把 ${shortAccount(actorId)} 的角色改为 ${ROLE_LABELS[nextRole] ?? nextRole}。`, 'busy');
  try {
    const result = await api.upsertV2Member({ account_id: actorId, role: nextRole });
    setStatus(out, `成员 ${shortAccount(actorId)} 角色已更新为 ${ROLE_LABELS[result.role] ?? result.role}（${result.action}）。`, 'ok');
    await loadMembers();
  } catch (error) {
    renderError(out, error, `角色变更被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadMembers();
  }
}

async function removeMember(actorId) {
  const out = $('mem-members-out');
  setStatus(out, `正在移除成员 ${shortAccount(actorId)}：会即时撤销其在该空间的会话权限，店铺资产与任务保留。`, 'busy');
  try {
    const result = await api.removeV2Member(actorId);
    setStatus(out, `成员 ${shortAccount(actorId)} 已移除；撤销会话 ${result.revoked_sessions} 个；店铺资产保留：${result.assets_retained ? '是' : '否'}。`, 'ok');
    state.pendingRemove = null;
    await Promise.allSettled([loadMembers(), loadInvitations(), loadTransfers()]);
  } catch (error) {
    renderError(out, error, `移除成员被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadMembers();
  }
}

async function createInvitation() {
  const out = $('mem-invite-out');
  const tokenOut = $('mem-invite-token');
  const email = $('mem-invite-email').value.trim();
  const role = $('mem-invite-role').value;
  if (!email) { setStatus(out, '请填写受邀人邮箱。', 'warn'); return; }
  setStatus(out, '正在创建邀请，结果以服务端裁决为准。', 'busy');
  tokenOut.hidden = true;
  tokenOut.textContent = '';
  try {
    const result = await api.createInvitation({ target_email: email, target_role: role });
    setStatus(out, `邀请已创建：${result.invitation?.target_email} · ${ROLE_LABELS[result.invitation?.target_role] ?? result.invitation?.target_role} · 过期 ${result.invitation?.expires_at}。${result.note ?? ''}`, 'ok');
    if (result.token) {
      tokenOut.hidden = false;
      tokenOut.replaceChildren();
      const label = document.createElement('div');
      label.textContent = '邀请凭证（只显示这一次，页面不落盘；请通过受邀人本人账户接受）：';
      const code = document.createElement('code');
      code.className = 'token-value';
      code.textContent = result.token;
      tokenOut.append(label, code);
    }
    await loadInvitations();
  } catch (error) {
    renderError(out, error, `创建邀请被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadInvitations();
  }
}

async function revokeInvitation(invitationId) {
  const out = $('mem-invite-out');
  setStatus(out, '正在撤销邀请，结果以服务端裁决为准。', 'busy');
  try {
    await api.revokeInvitation(invitationId);
    setStatus(out, `邀请 ${invitationId} 已撤销；已接受入店的成员不受影响。`, 'ok');
    await loadInvitations();
  } catch (error) {
    renderError(out, error, `撤销邀请被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadInvitations();
  }
}

async function startTransfer() {
  const out = $('mem-transfer-out');
  const tokenOut = $('mem-transfer-token');
  const target = $('mem-transfer-target')?.value ?? '';
  if (!target) { setStatus(out, '请选择转让目标（必须是本空间既有成员）。', 'warn'); return; }
  setStatus(out, '正在发起店主转让，结果以服务端裁决为准。', 'busy');
  tokenOut.hidden = true;
  tokenOut.textContent = '';
  try {
    const result = await api.startOwnerTransfer({ target_account_id: target });
    setStatus(out, `转让已发起：${shortAccount(result.transfer?.from_account)} → ${shortAccount(result.transfer?.to_account)} · 过期 ${result.transfer?.expires_at}。目标接受前原店主权限不变。${result.note ?? ''}`, 'ok');
    if (result.token) {
      tokenOut.hidden = false;
      tokenOut.replaceChildren();
      const label = document.createElement('div');
      label.textContent = '转让凭证（只显示这一次；交给目标账户本人，由其在下方「接受/拒绝」提交）：';
      const code = document.createElement('code');
      code.className = 'token-value';
      code.textContent = result.token;
      tokenOut.append(label, code);
    }
    await loadTransfers();
  } catch (error) {
    renderError(out, error, `发起转让被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadTransfers();
  }
}

async function revokeTransfer(transferId) {
  const out = $('mem-transfer-out');
  setStatus(out, '正在撤销转让，结果以服务端裁决为准。', 'busy');
  try {
    await api.revokeOwnerTransfer(transferId);
    setStatus(out, `转让 ${transferId} 已撤销；原店主权限不变。`, 'ok');
    await loadTransfers();
  } catch (error) {
    renderError(out, error, `撤销转让被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadTransfers();
  }
}

async function decideTransfer(kind) {
  const out = $('mem-tx-out');
  const transferId = $('mem-tx-id').value.trim();
  const token = $('mem-tx-token').value.trim();
  if (!transferId || !token) { setStatus(out, '请填写转让 ID 与凭证；接受/拒绝必须由目标账户本人操作。', 'warn'); return; }
  setStatus(out, kind === 'accept' ? '正在接受转让，结果以服务端裁决为准。' : '正在拒绝转让，结果以服务端裁决为准。', 'busy');
  try {
    if (kind === 'accept') {
      const result = await api.acceptOwnerTransfer(transferId, token);
      setStatus(out, `转让已接受：新店主 ${shortAccount(result.new_owner)} · 原店主角色 ${result.previous_owner_role} · 当前店主数 ${result.owner_count}。${result.note ?? ''}`, 'ok');
    } else {
      await api.rejectOwnerTransfer(transferId, token);
      setStatus(out, '转让已拒绝；原店主权限不变。', 'ok');
    }
    $('mem-tx-token').value = '';
    await Promise.allSettled([loadTransfers(), loadMembers(), loadWorkspace()]);
  } catch (error) {
    renderError(out, error, `${kind === 'accept' ? '接受' : '拒绝'}转让被拒绝（HTTP ${error?.status ?? '未提供'}）`);
    await loadTransfers();
  }
}

// ---------------------------------------------------------------- 事件绑定

function onMembersClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const actor = button.dataset.actor;
  if (action === 'save-role') {
    const select = $('mem-members-body').querySelector(`select[data-actor="${actor}"]`);
    void saveRole(actor, select);
    return;
  }
  if (action === 'remove-member') {
    if (button.dataset.confirm === '1' && state.pendingRemove === actor) {
      void removeMember(actor);
      return;
    }
    state.pendingRemove = actor;
    renderMembers();
    setStatus($('mem-members-out'), `再次点击「确认移除」才会移除 ${shortAccount(actor)}：会即时撤销其会话权限，店铺资产与任务保留。`, 'warn');
    return;
  }
  if (action === 'revoke-invite') { void revokeInvitation(button.dataset.invite); return; }
  if (action === 'revoke-transfer') { void revokeTransfer(button.dataset.transfer); }
}

function bind() {
  $('mem-tenant-switch').addEventListener('click', () => void switchTenant());
  $('mem-upgrade-btn').addEventListener('click', () => void upgradeWorkspace());
  $('mem-members-body').addEventListener('click', onMembersClick);
  $('mem-invite-btn').addEventListener('click', () => void createInvitation());
  $('mem-invites-body').addEventListener('click', onMembersClick);
  $('mem-transfer-btn').addEventListener('click', () => void startTransfer());
  $('mem-transfers-body').addEventListener('click', onMembersClick);
  $('mem-tx-accept').addEventListener('click', () => void decideTransfer('accept'));
  $('mem-tx-reject').addEventListener('click', () => void decideTransfer('reject'));
  $('mem-refresh').addEventListener('click', () => void refresh());
}

/** 一次性读取本面板全部数据；供初始化与「重新读取」共用。 */
export async function loadMembersPanel() {
  const out = $('mem-global');
  setStatus(out, '正在从服务端读取空间、成员、邀请、转让与账单。', 'busy');
  const results = await Promise.allSettled([
    loadTenants(), loadWorkspace(), loadMembers(), loadInvitations(), loadTransfers(), loadBilling(),
  ]);
  const failed = results.filter(item => item.status === 'rejected').length;
  state.loaded = true;
  if (failed) setStatus(out, `面板已读取，但 ${failed} 个区块失败；失败原因按区块如实显示，不渲染成「没有数据」。`, 'warn');
  else setStatus(out, '面板数据已从服务端读取完成；沙盒与未冻结口径已标注。', 'ok');
}

export function activateMembersPanel() {
  if (!bound) return initMembersPanel();
  if (!state.loaded) return loadMembersPanel();
  return Promise.resolve();
}

export function initMembersPanel() {
  if (bound) return state.loaded ? Promise.resolve() : loadMembersPanel();
  bind();
  bound = true;
  return loadMembersPanel();
}

async function refresh() {
  state.loaded = false;
  await loadMembersPanel();
}
