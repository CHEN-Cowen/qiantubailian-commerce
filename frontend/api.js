/**
 * M03 真实数据 API 客户端。
 * 只调用本机同源 /api/*，不使用 localStorage 伪装持久化，
 * 服务端错误按 code 透传给界面，避免把失败渲染成成功。
 */
const ACTOR_ID = 'demo_operator';
// 当前工作区的租户标识：普通请求走请求头，SSE 订阅必须走 query
// （浏览器 EventSource 不能自定义请求头，服务端因此在 SSE 路由上接受 tenant_id 参数）
let currentTenant = null;
// R01：会话模式下的 CSRF 令牌由登录/会话接口下发，所有写请求必须带上
let csrfToken = null;

export function currentTenantId() {
  return currentTenant;
}

export function setSession(session) {
  csrfToken = session?.csrf_token ?? null;
  if (session?.tenant?.id) currentTenant = session.tenant.id;
  // 会话模式下服务端只认 Cookie，不再发送可伪造的操作人头
  sessionBound = Boolean(session?.authenticated);
}

let sessionBound = false;

/** 认证接口不能等待“登录完成”这个 Promise，否则登录请求会自己把自己锁住。 */
async function authCall(route, { method = 'GET', json } = {}) {
  const response = await fetch(route, {
    method,
    credentials: 'same-origin',
    headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    throw new ApiFailure(
      response.status,
      payload?.error ?? 'REQUEST_FAILED',
      payload?.message ?? `请求失败（HTTP ${response.status}）`,
      payload?.details,
      payload,
    );
  }
  return payload;
}

export class ApiFailure extends Error {
  constructor(status, code, message, details, body = null) {
    super(message);
    this.name = 'ApiFailure';
    this.status = status;
    this.code = code;
    this.details = details;
    // V2-W11 / R10：保留服务端完整统一错误体，供贯通页面渲染
    // action / retryable / trace_id / field；既有前端只读前四个字段，不受影响。
    this.body = body && typeof body === 'object' ? body : null;
  }
}

/**
 * V2-W06：游客公开端点不能等待登录闸口（此时本来就没登录），也不带会话 CSRF。
 * 明文恢复凭证只走独立请求头 X-Guest-Token，不写 URL、不落 localStorage。
 */
async function guestCall(route, { method = 'GET', json, headers = {} } = {}) {
  const hasJson = json !== undefined;
  const response = await fetch(route, {
    method,
    credentials: 'same-origin',
    headers: { ...(hasJson ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: hasJson ? JSON.stringify(json) : undefined,
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    throw new ApiFailure(
      response.status,
      payload?.error ?? 'REQUEST_FAILED',
      payload?.message ?? `请求失败（HTTP ${response.status}）`,
      payload?.details,
      payload,
    );
  }
  return payload;
}

async function call(route, { json, headers = {}, ...rest } = {}) {
  // R01：生产模式下登录闸口未通过前，业务请求一律等待，避免刷出一屏 401
  if (window.__qtbAuthReady) await window.__qtbAuthReady;
  const hasJson = json !== undefined;
  const method = (rest.method ?? 'GET').toUpperCase();
  const needsCsrf = csrfToken && !['GET', 'HEAD'].includes(method);
  const response = await fetch(route, {
    ...rest,
    credentials: 'same-origin',
    headers: {
      ...(sessionBound ? {} : { 'x-actor-id': ACTOR_ID }),
      ...(currentTenant ? { 'x-tenant-id': currentTenant } : {}),
      ...(hasJson ? { 'Content-Type': 'application/json' } : {}),
      ...(needsCsrf ? { 'X-CSRF-Token': csrfToken } : {}),
      ...headers,
    },
    body: rest.body ?? (hasJson ? JSON.stringify(json) : undefined),
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  if (!response.ok) {
    throw new ApiFailure(
      response.status,
      payload?.error ?? 'REQUEST_FAILED',
      payload?.message ?? `请求失败（HTTP ${response.status}）`,
      payload?.details,
      payload,
    );
  }
  return payload;
}

export const api = {
  // R01：认证与会话
  authConfig: () => authCall('/api/auth/config'),
  session: () => authCall('/api/auth/session'),
  login: body => authCall('/api/auth/login', { method: 'POST', json: body }),
  register: body => authCall('/api/auth/register', { method: 'POST', json: body }),
  logout: () => authCall('/api/auth/logout', { method: 'POST' }),
  async tenant() {
    const result = await call('/api/tenant');
    if (result?.tenant_id) currentTenant = result.tenant_id;
    return result;
  },
  /** R02：当前账户可访问的空间列表（含 role 与 active）；用于成员页的空间切换。 */
  listMyTenants: () => call('/api/auth/tenants'),
  /** 切换会话所在空间：服务端校验成员关系，返回新的会话负载（含新 CSRF）。 */
  switchTenant: tenantId => call('/api/auth/switch-tenant', { method: 'POST', json: { tenant_id: tenantId } }),
  listProjects: () => call('/api/projects'),
  createProject: body => call('/api/projects', { method: 'POST', json: body }),
  getProject: id => call(`/api/projects/${encodeURIComponent(id)}`),
  uploadAsset(id, file, { role, onConflict } = {}) {
    const query = new URLSearchParams({ role: role ?? 'subject', filename: file.name || 'upload' });
    if (onConflict) query.set('on_conflict', onConflict);
    return call(`/api/projects/${encodeURIComponent(id)}/assets?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
  },
  listTruthVersions: id => call(`/api/projects/${encodeURIComponent(id)}/truth-versions`),
  extractAssetFacts: (project, asset) => call(`/api/projects/${encodeURIComponent(project)}/assets/${encodeURIComponent(asset)}/fact-extraction`, { method: 'POST', json: {} }),
  updateSubjectBox: (project, asset, subject_box) => call(`/api/projects/${encodeURIComponent(project)}/assets/${encodeURIComponent(asset)}/subject-box`, { method: 'PUT', json: { subject_box } }),
  createTruthVersion: (id, body) => call(`/api/projects/${encodeURIComponent(id)}/truth-versions`, { method: 'POST', json: body }),
  readiness: id => call(`/api/projects/${encodeURIComponent(id)}/readiness`),
  // E01：SKU 档案与包装包含物（版本化 + 乐观锁）
  getSkus: id => call(`/api/projects/${encodeURIComponent(id)}/skus`),
  putSkus: (id, body) => call(`/api/projects/${encodeURIComponent(id)}/skus`, { method: 'PUT', json: body }),
  listSkuVersions: id => call(`/api/projects/${encodeURIComponent(id)}/skus/versions`),
  // M04：目录、品牌套件与生产配置
  listBatches: () => call('/api/batches'),
  createBatch: json => call('/api/batches', { method: 'POST', json }),
  getBatch: id => call(`/api/batches/${encodeURIComponent(id)}`),
  previewBatch: id => call(`/api/batches/${encodeURIComponent(id)}/preview`, { method: 'POST' }),
  startBatch: (id, preview) => call(`/api/batches/${encodeURIComponent(id)}/start`, { method: 'POST', json: { confirm_budget: true, expected_max_credits: preview.max_credits, expected_item_ids: preview.items.filter(item => item.status === 'ready').map(item => item.item_id) } }),
  exportBatch: id => call(`/api/batches/${encodeURIComponent(id)}/exports`, { method: 'POST', json: { scope: 'partial' } }),
  listTemplates: () => call('/api/catalog/templates'),
  // M-V1：感知方向推荐是纯计算端点，不调模型、不写状态；入参为档案字段而非图片
  recommendPerceptions: payload => call('/api/perceptions/recommend', { method: 'POST', json: payload }),
  // M-V4：三级视觉偏好画像（品牌/商品/任务），服务端唯一存储，逐字段带来源标记
  resolveVisualProfile: query => call(`/api/visual-profiles/resolve?${new URLSearchParams(query)}`),
  listVisualProfiles: () => call('/api/visual-profiles'),
  putVisualProfile: payload => call('/api/visual-profiles', { method: 'PUT', json: payload }),
  deleteVisualProfile: (level, scopeId) => call(`/api/visual-profiles/${encodeURIComponent(level)}/${encodeURIComponent(scopeId)}`, { method: 'DELETE' }),
  getTemplate: id => call(`/api/catalog/templates/${encodeURIComponent(id)}`),
  listChannelRules: () => call('/api/catalog/channel-rules'),
  listBrandKits: () => call('/api/brand-kits'),
  getBrandKit: id => call(`/api/brand-kits/${encodeURIComponent(id)}`),
  createBrandKit: body => call('/api/brand-kits', { method: 'POST', json: body }),
  createBrandKitVersion: (id, body) => call(`/api/brand-kits/${encodeURIComponent(id)}/versions`, { method: 'POST', json: body }),
  previewSpec: (id, body) => call(`/api/projects/${encodeURIComponent(id)}/specs/preview`, { method: 'POST', json: body }),
  createSpec: (id, body) => call(`/api/projects/${encodeURIComponent(id)}/specs`, { method: 'POST', json: body }),
  listSpecs: id => call(`/api/projects/${encodeURIComponent(id)}/specs`),
  getSpec: (id, version) => call(`/api/projects/${encodeURIComponent(id)}/specs/${encodeURIComponent(version)}`),
  // M05：额度账本、报价、任务执行与事件流
  credits: () => call('/api/credits'),
  // 报价/任务列表暂不按项目过滤：后端未提供 project_id 参数，前端取回后本地过滤，
  // 不把"看似筛选"的假参数传给后端
  listQuotes: () => call('/api/quotes'),
  createQuote: body => call('/api/quotes', { method: 'POST', json: body }),
  getQuote: id => call(`/api/quotes/${encodeURIComponent(id)}`),
  listRuns: () => call('/api/runs'),
  getRun: id => call(`/api/runs/${encodeURIComponent(id)}`),
  /** 创建任务必须带 Idempotency-Key：同名重复点击不会重复扣费。 */
  createRun: (body, idempotencyKey) => call('/api/runs', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    json: body,
  }),
  cancelRun: (id, body = {}) => call(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', json: body }),
  /** 预算超出初始预留时，用户确认追加额度后继续执行。 */
  confirmRunBudget: (id, body = {}) => call(`/api/runs/${encodeURIComponent(id)}/budget-confirmation`, { method: 'POST', json: body }),
  /**
   * SSE 事件流：返回 EventSource，调用方负责关闭。
   * EventSource 不能自定义请求头，所以租户必须走 query 参数（服务端仅在 SSE 路由放开）。
   * lastEventId 用于断线续传：只取该序号之后的事件，不重放已消费的部分。
   */
  runEvents: (id, { lastEventId = 0 } = {}) => {
    const query = new URLSearchParams();
    if (currentTenant) query.set('tenant_id', currentTenant);
    if (lastEventId > 0) query.set('last_event_id', String(lastEventId));
    const suffix = query.toString() ? `?${query}` : '';
    return new EventSource(`/api/runs/${encodeURIComponent(id)}/events${suffix}`);
  },
  // R05：任务相关的产物、版本、质量报告和导出
  listRunsByProject: projectId => {
    const query = new URLSearchParams();
    if (projectId) query.set('project_id', String(projectId));
    const suffix = query.toString() ? `?${query}` : '';
    return call(`/api/runs${suffix}`);
  },
  listRunVersions: runId => call(`/api/runs/${encodeURIComponent(runId)}/versions`),
  activateVersion: (runId, versionId) => call(
    `/api/runs/${encodeURIComponent(runId)}/versions/${encodeURIComponent(versionId)}/activate`,
    { method: 'POST', json: { require_current: true } }),
  listQualityReports: runId => {
    const query = new URLSearchParams();
    if (runId) query.set('run_id', String(runId));
    const suffix = query.toString() ? `?${query}` : '';
    return call(`/api/quality-reports${suffix}`);
  },
  getQualityReport: reportId => call(`/api/quality-reports/${encodeURIComponent(reportId)}`),
  reviewQualityReport: (reportId, body = {}) => call(
    `/api/quality-reports/${encodeURIComponent(reportId)}/reviews`,
    { method: 'POST', json: body }),
  listExports: ({ runId, projectId } = {}) => {
    const query = new URLSearchParams();
    if (runId) query.set('run_id', String(runId));
    if (projectId) query.set('project_id', String(projectId));
    const suffix = query.toString() ? `?${query}` : '';
    return call(`/api/exports${suffix}`);
  },
  getExport: exportId => call(`/api/exports/${encodeURIComponent(exportId)}`),
  createExport: (runId, { scope = 'complete', changeId } = {}) => call(
    `/api/runs/${encodeURIComponent(runId)}/exports`,
    { method: 'POST', json: { scope, change_id: changeId } }),
  // R07：价格与计费
  listPlans: () => call('/api/plans'),
  createBillingOrder: body => call('/api/billing/orders', { method: 'POST', json: body }),
  queryBillingOrder: id => call(`/api/billing/orders/${encodeURIComponent(id)}/query`),
  refundBillingOrder: id => call(`/api/billing/orders/${encodeURIComponent(id)}/refund`, { method: 'POST', json: {} }),
  closeBillingOrder: id => call(`/api/billing/orders/${encodeURIComponent(id)}/close`, { method: 'POST', json: {} }),
  listBillingOrders: ({ status } = {}) => {
    const query = new URLSearchParams();
    if (status) query.set('status', String(status));
    const suffix = query.toString() ? `?${query}` : '';
    return call(`/api/billing/orders${suffix}`);
  },
  cancelBillingOrder: orderId => call(`/api/billing/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' }),
  // M13 / 模块 05：修改工作台（文字排版修改 + 指定图片重生成）
  /** 只读预览：当前选用版本的可编辑文字层与安全边界（run:read）。 */
  listTextLayers: (runId, deliverableId) => call(
    `/api/runs/${encodeURIComponent(runId)}/deliverables/${encodeURIComponent(deliverableId)}/text-layers`),
  /** 免费文字排版修改：成功返回 {version, previous_version_id, report, issues, activated}。 */
  applyTextEdits: (runId, deliverableId, body) => call(
    `/api/runs/${encodeURIComponent(runId)}/deliverables/${encodeURIComponent(deliverableId)}/text-edits`,
    { method: 'POST', json: body }),
  /**
   * 指定图片重生成：必须带 Idempotency-Key（重复点击/刷新不会重复扣费）。
   * 返回 {run, source_run_id}，run 为子任务，需轮询到终态。
   */
  regenerateDeliverable: (runId, body, idempotencyKey) => call(
    `/api/runs/${encodeURIComponent(runId)}/regenerate`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: body }),
  // R05 追加：listGenerationRecords / reconcileRun
  /**
   * 下载导出包：走同源直接打开即可，后端已经设置 attachment。
   * 浏览器会处理跨域/CORS和文件保存对话框。
   */
  downloadExportUrl: exportId => `/api/exports/${encodeURIComponent(exportId)}/download`,
  listGenerationRecords: runId => call(`/api/runs/${encodeURIComponent(runId)}/generation-records`),
  reconcileRun: (runId, body) => call(`/api/runs/${encodeURIComponent(runId)}/reconcile`, { method: 'POST', json: body }),
  // E03：商品变更更新助手（预览不落库；确认必须带 Idempotency-Key + base_truth_version 乐观锁）
  previewChange: (projectId, body) => call(
    `/api/projects/${encodeURIComponent(projectId)}/changes/preview`, { method: 'POST', json: body }),
  confirmChange: (projectId, body, idempotencyKey) => call(
    `/api/projects/${encodeURIComponent(projectId)}/changes`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: body }),
  listChanges: projectId => call(`/api/projects/${encodeURIComponent(projectId)}/changes`),
  getChange: changeId => call(`/api/changes/${encodeURIComponent(changeId)}`),
  executeChange: (changeId, body = {}) => call(
    `/api/changes/${encodeURIComponent(changeId)}/execute`, { method: 'POST', json: body }),
  retryChange: (changeId, body = {}) => call(
    `/api/changes/${encodeURIComponent(changeId)}/retry`, { method: 'POST', json: body }),
  cancelChange: (changeId, body = {}) => call(
    `/api/changes/${encodeURIComponent(changeId)}/cancel`, { method: 'POST', json: body }),
  visualCheckItem: (changeId, itemId, body) => call(
    `/api/changes/${encodeURIComponent(changeId)}/items/${encodeURIComponent(itemId)}/visual-check`,
    { method: 'POST', json: body }),
  attachChangeItemMaterial: (changeId, itemId, body) => call(
    `/api/changes/${encodeURIComponent(changeId)}/items/${encodeURIComponent(itemId)}/material`,
    { method: 'POST', json: body }),
  listReplacementTodos: ({ projectId } = {}) => {
    const query = new URLSearchParams();
    if (projectId) query.set('project_id', String(projectId));
    const suffix = query.toString() ? `?${query}` : '';
    return call(`/api/replacement-todos${suffix}`);
  },
  /** 只登记「商家确认已在各渠道手动替换旧图」，不代表平台已同步。 */
  confirmReplacementTodo: (todoId, body = {}) => call(
    `/api/replacement-todos/${encodeURIComponent(todoId)}/confirm`, { method: 'POST', json: body }),
  // E04：SKU 防串图核对与按 SKU 导出
  /** 发起一次三层核对（归属/结构/视觉候选）。返回 {checked, created, auto_cleared, issues, summary}。 */
  runSkuChecks: projectId => call(
    `/api/projects/${encodeURIComponent(projectId)}/sku-checks`, { method: 'POST', json: {} }),
  listSkuChecks: projectId => call(`/api/projects/${encodeURIComponent(projectId)}/sku-checks`),
  /** 人工复核：action=confirm（满意，不覆盖阻断）或 reassign（更正归属，需 target_sku_id）；reason 必填。 */
  resolveCheckIssue: (issueId, body) => call(
    `/api/check-issues/${encodeURIComponent(issueId)}/resolve`, { method: 'POST', json: body }),
  createSkuExport: (projectId, body) => call(
    `/api/projects/${encodeURIComponent(projectId)}/sku-exports`, { method: 'POST', json: body }),
  listSkuExports: projectId => call(`/api/projects/${encodeURIComponent(projectId)}/sku-exports`),
  // E05：售前问题分流（分析入库必须带 Idempotency-Key；改正归类后由服务端重跑确定性分析）
  analyzeQuestion: (projectId, body, idempotencyKey) => call(
    `/api/projects/${encodeURIComponent(projectId)}/questions/analyze`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: body }),
  listQuestionGroups: projectId => call(`/api/projects/${encodeURIComponent(projectId)}/question-groups`),
  getQuestionGroup: groupId => call(`/api/question-groups/${encodeURIComponent(groupId)}`),
  reviewQuestionGroup: (groupId, body) => call(
    `/api/question-groups/${encodeURIComponent(groupId)}/review`, { method: 'POST', json: body }),
  // E06：说明图（预览不落库；创建必须带 Idempotency-Key；排版确定性免费，不调用生图模型）
  previewExplainer: (projectId, body) => call(
    `/api/projects/${encodeURIComponent(projectId)}/explainers/plan`, { method: 'POST', json: body }),
  createExplainer: (projectId, body, idempotencyKey) => call(
    `/api/projects/${encodeURIComponent(projectId)}/explainers`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: body }),
  listExplainers: projectId => call(`/api/projects/${encodeURIComponent(projectId)}/explainers`),
  getExplainer: explainerId => call(`/api/explainers/${encodeURIComponent(explainerId)}`),
  /** 说明图原图：走服务端内容路由，可直接 <img>/<a download>。 */
  explainerContentUrl: (explainerId, versionId) => {
    const query = versionId ? `?version_id=${encodeURIComponent(versionId)}` : '';
    return `/api/explainers/${encodeURIComponent(explainerId)}/content${query}`;
  },
  editExplainer: (explainerId, body) => call(
    `/api/explainers/${encodeURIComponent(explainerId)}/edits`, { method: 'POST', json: body }),
  reviewExplainer: (explainerId, body) => call(
    `/api/explainers/${encodeURIComponent(explainerId)}/review`, { method: 'POST', json: body }),
  selectExplainer: (explainerId, body) => call(
    `/api/explainers/${encodeURIComponent(explainerId)}/select`, { method: 'POST', json: body }),
  explainerFeedback: (explainerId, body) => call(
    `/api/explainers/${encodeURIComponent(explainerId)}/feedback`, { method: 'POST', json: body }),
  explainerPackage: explainerId => call(
    `/api/explainers/${encodeURIComponent(explainerId)}/package`, { method: 'POST', json: {} }),
  // E07：首页待办聚合（按未知/失败/待复核/已采用分组，附服务限制与额度）
  todos: () => call('/api/todos'),
  // P3：修订建议（规划不扣费、不执行；执行必须人工确认并带 Idempotency-Key）
  createRevisionPlan: (runId, reportId) => call(
    `/api/runs/${encodeURIComponent(runId)}/revision-plans`,
    { method: 'POST', json: { report_id: reportId } }),
  listRevisionPlans: runId => call(`/api/runs/${encodeURIComponent(runId)}/revision-plans`),
  executeRevisionPlan: (runId, planId, idempotencyKey) => call(
    `/api/runs/${encodeURIComponent(runId)}/revision-plans/${encodeURIComponent(planId)}/execute`,
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: { confirm: true } }),
  // E02：作品依赖（版本级；deterministic 由系统编译，manual 由商家补关联）
  listRunDependencies: runId => call(`/api/runs/${encodeURIComponent(runId)}/dependencies`),
  listDeliverableDependencies: (runId, deliverableId) => call(
    `/api/runs/${encodeURIComponent(runId)}/deliverables/${encodeURIComponent(deliverableId)}/dependencies`),
  /** 人工关联必须带 reason；ref 必须是项目内真实存在的对象。 */
  addManualDependency: (runId, deliverableId, body) => call(
    `/api/runs/${encodeURIComponent(runId)}/deliverables/${encodeURIComponent(deliverableId)}/dependencies`,
    { method: 'POST', json: body }),
  /** 删除人工关联必须带 reason；系统编译的依赖会被服务端拒绝（DEPENDENCY_LOCKED）。 */
  removeManualDependency: (runId, deliverableId, kind, ref, reason) => {
    const query = new URLSearchParams({ reason });
    const encoded = encodeURIComponent(`${kind}:${ref}`);
    return call(
      `/api/runs/${encodeURIComponent(runId)}/deliverables/${encodeURIComponent(deliverableId)}/dependencies/${encoded}?${query}`,
      { method: 'DELETE' });
  },
  // V2-W02：空间、邀请与成员。凭证只在创建响应返回一次；接受邀请不切换当前空间。
  v2Workspace: () => call('/api/v2/workspace'),
  upgradeV2Workspace: () => call('/api/v2/workspace', { method: 'POST', json: { confirm: true } }),
  listInvitations: () => call('/api/v2/invitations'),
  createInvitation: body => call('/api/v2/invitations', { method: 'POST', json: body }),
  revokeInvitation: invitationId => call(
    `/api/v2/invitations/${encodeURIComponent(invitationId)}/revoke`, { method: 'POST', json: {} }),
  acceptInvitation: (invitationId, token) => call(
    `/api/v2/invitations/${encodeURIComponent(invitationId)}/accept`, { method: 'POST', json: { token } }),
  listV2Members: () => call('/api/v2/members'),
  upsertV2Member: body => call('/api/v2/members', { method: 'POST', json: body }),
  removeV2Member: accountId => call(`/api/v2/members/${encodeURIComponent(accountId)}`, { method: 'DELETE' }),
  // W14 / W02-R2：店主转让（发起/查询/撤销走登录会话；接受/拒绝由目标账户本人调用）
  startOwnerTransfer: body => call('/api/v2/workspace/owner-transfer', { method: 'POST', json: body }),
  listOwnerTransfers: () => call('/api/v2/workspace/owner-transfer'),
  revokeOwnerTransfer: transferId => call(`/api/v2/workspace/owner-transfer/${encodeURIComponent(transferId)}/revoke`, { method: 'POST', json: {} }),
  acceptOwnerTransfer: (transferId, token) => call(`/api/v2/workspace/owner-transfer/${encodeURIComponent(transferId)}/accept`, { method: 'POST', json: { token } }),
  rejectOwnerTransfer: (transferId, token) => call(`/api/v2/workspace/owner-transfer/${encodeURIComponent(transferId)}/reject`, { method: 'POST', json: { token } }),
  // V2-W03：SPU/SKU 商品档案、四态变更单、发布与恢复。凭证与 CSRF 由 call 统一处理。
  v2CatalogState: projectId => call(`/api/v2/catalog/projects/${encodeURIComponent(projectId)}/state`),
  v2BootstrapCatalog: (projectId, body) => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/bootstrap`, { method: 'POST', json: body }),
  v2CatalogVersions: projectId => call(`/api/v2/catalog/projects/${encodeURIComponent(projectId)}/versions`),
  v2CreateChangeOrder: (projectId, body) => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/change-orders`, { method: 'POST', json: body }),
  v2ListChangeOrders: projectId => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/change-orders`),
  v2GetChangeOrder: orderId => call(`/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}`),
  v2SubmitChangeOrderCheck: orderId => call(
    `/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}/submit`, { method: 'POST', json: {} }),
  v2CheckChangeOrder: (orderId, body) => call(
    `/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}/check`, { method: 'POST', json: body }),
  v2RejectChangeOrder: (orderId, reason) => call(
    `/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}/reject`, { method: 'POST', json: { reason } }),
  v2CancelChangeOrder: orderId => call(
    `/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', json: {} }),
  v2PublishChangeOrder: orderId => call(
    `/api/v2/catalog/change-orders/${encodeURIComponent(orderId)}/publish`, { method: 'POST', json: {} }),
  v2RestoreCatalogVersion: (projectId, version) => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/restore`, { method: 'POST', json: { version } }),
  v2CatalogSnapshot: snapshotId => call(`/api/v2/catalog/snapshots/${encodeURIComponent(snapshotId)}`),
  v2ArchiveCatalogVersion: (projectId, version, reason) => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(version)}/archive`,
    { method: 'POST', json: { reason } }),
  /** W13 / W03-R4：解除版本归档（与归档对称，沿用 archive_assets 权限）。 */
  v2UnarchiveCatalogVersion: (projectId, version, reason) => call(
    `/api/v2/catalog/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(version)}/unarchive`,
    { method: 'POST', json: { reason } }),
  v2SettleCatalogEvent: (eventId, body) => call(
    `/api/v2/catalog/events/${encodeURIComponent(eventId)}/settle`, { method: 'POST', json: body }),
  // V2-W04：双单位分账账本、报价绑定输入摘要、统一七态任务与幂等。
  v2LedgerBalance: () => call('/api/v2/ledger/balance'),
  v2LedgerEntries: (unit = null) => call(
    `/api/v2/ledger/entries${unit ? `?unit=${encodeURIComponent(unit)}` : ''}`),
  /** 发放测试额度：仅店主/管理员账务权限；凭证与 CSRF 由 call 统一处理。 */
  v2GrantCredits: body => call('/api/v2/ledger/grant', { method: 'POST', json: body }),
  v2CreateQuote: body => call('/api/v2/quotes', { method: 'POST', json: body }),
  v2GetQuote: quoteId => call(`/api/v2/quotes/${encodeURIComponent(quoteId)}`),
  /** 提交任务必须带 Idempotency-Key；响应丢失后用同一 key 重放返回同一任务、不重复扣费。 */
  v2SubmitTask: (body, idempotencyKey) => call('/api/v2/tasks', {
    method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, json: body,
  }),
  v2ListTasks: () => call('/api/v2/tasks'),
  v2GetTask: taskId => call(`/api/v2/tasks/${encodeURIComponent(taskId)}`),
  v2TaskOutbox: taskId => call(`/api/v2/tasks/${encodeURIComponent(taskId)}/outbox`),
  v2TaskAttempts: taskId => call(`/api/v2/tasks/${encodeURIComponent(taskId)}/attempts`),
  /** 交付项独立结算：需带 worker_id 与 fencing_token；迟到旧 token 会被服务端拒绝。 */
  v2CompleteTaskItem: (taskId, itemId, body) => call(
    `/api/v2/tasks/${encodeURIComponent(taskId)}/items/${encodeURIComponent(itemId)}/complete`,
    { method: 'POST', json: body }),
  v2TaskAction: (taskId, action, body = {}) => call(
    `/api/v2/tasks/${encodeURIComponent(taskId)}/${encodeURIComponent(action)}`,
    { method: 'POST', json: body }),
  v2PublishOutboxEvent: (eventId, body = {}) => call(
    `/api/v2/outbox/${encodeURIComponent(eventId)}/publish`, { method: 'POST', json: body }),
  // V2-W05：素材来源约束（来源类型×职责正交、上传状态机、版本 append-only、AI 来源不提升）。
  v2AssetContract: () => call('/api/v2/assets/contract'),
  v2ListAssets: (filters = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    const suffix = query.toString();
    return call(`/api/v2/assets${suffix ? `?${suffix}` : ''}`);
  },
  /** 二进制上传：body 是真实文件字节，元数据走 query；只有 succeeded 版本可被引用。 */
  v2CreateAsset: (bytes, meta, mime = 'application/octet-stream') => call(
    `/api/v2/assets?${new URLSearchParams(meta)}`, {
      method: 'POST', headers: { 'Content-Type': mime }, body: bytes,
    }),
  v2GetAsset: assetId => call(`/api/v2/assets/${encodeURIComponent(assetId)}`),
  v2ListAssetVersions: assetId => call(`/api/v2/assets/${encodeURIComponent(assetId)}/versions`),
  v2GetAssetVersion: versionId => call(`/api/v2/assets/versions/${encodeURIComponent(versionId)}`),
  /** 私有素材内容：同源凭证、无公开 URL，返回 Blob（不走 JSON 解析）。 */
  async v2AssetContent(versionId) {
    if (window.__qtbAuthReady) await window.__qtbAuthReady;
    const response = await fetch(`/api/v2/assets/versions/${encodeURIComponent(versionId)}/content`, {
      credentials: 'same-origin',
      headers: {
        ...(sessionBound ? {} : { 'x-actor-id': ACTOR_ID }),
        ...(currentTenant ? { 'x-tenant-id': currentTenant } : {}),
      },
    });
    if (!response.ok) {
      let payload = null;
      try { payload = await response.json(); } catch { payload = null; }
      throw new ApiFailure(response.status, payload?.error ?? 'REQUEST_FAILED',
        payload?.message ?? `请求失败（HTTP ${response.status}）`, payload?.details);
    }
    return response.blob();
  },
  /** 替换只新增版本、旧文件不改；metadata 仍需带授权声明。 */
  v2ReplaceAsset: (assetId, bytes, meta, mime = 'application/octet-stream') => call(
    `/api/v2/assets/${encodeURIComponent(assetId)}/replace?${new URLSearchParams(meta)}`, {
      method: 'POST', headers: { 'Content-Type': mime }, body: bytes,
    }),
  v2ArchiveAsset: (assetId, reason) => call(`/api/v2/assets/${encodeURIComponent(assetId)}/archive`, {
    method: 'POST', json: { reason },
  }),
  v2FailAssetUpload: (assetId, versionId, reason) => call(
    `/api/v2/assets/${encodeURIComponent(assetId)}/fail`,
    { method: 'POST', json: { version_id: versionId, reason } }),
  /** 分段上传：begin 签发 validating（不可引用），complete 完成文件校验后标 succeeded。 */
  v2BeginAssetUpload: (assetId, filename) => call(
    `/api/v2/assets/${encodeURIComponent(assetId)}/begin`,
    { method: 'POST', json: { filename } }),
  v2CompleteAssetUpload: (assetId, versionId, bytes, mime = 'application/octet-stream') => call(
    `/api/v2/assets/${encodeURIComponent(assetId)}/versions/${encodeURIComponent(versionId)}/complete`, {
      method: 'POST', headers: { 'Content-Type': mime }, body: bytes,
    }),
  v2ListAssetReferences: assetId => call(`/api/v2/assets/${encodeURIComponent(assetId)}/references`),
  v2RecordAssetReference: body => call('/api/v2/assets/references', { method: 'POST', json: body }),
  v2ValidateAssetReference: body => call('/api/v2/assets/validate-reference', { method: 'POST', json: body }),
  v2ValidateFactEvidence: body => call('/api/v2/assets/fact-evidence', { method: 'POST', json: body }),
  /** AI 结果只登记为内容引用：服务端固定 ai_generated、fact_trust=not_fact，不转存正式素材。 */
  v2RecordAiReference: body => call('/api/v2/assets/ai-references', { method: 'POST', json: body }),
  v2ListAiReferences: () => call('/api/v2/assets/ai-references'),

  // V2-W06：游客会话、注册认领迁移与清理（凭证走独立头；界面贯通属 P0-10）
  v2CreateGuestSession: (body = {}) => guestCall('/api/v2/guest/sessions', { method: 'POST', json: body }),
  v2GetGuestSession: (guestId, token) => guestCall(
    `/api/v2/guest/sessions/${encodeURIComponent(guestId)}`,
    { headers: { 'X-Guest-Token': token } }),
  v2AddGuestItem: (guestId, token, body) => guestCall(
    `/api/v2/guest/sessions/${encodeURIComponent(guestId)}/items`,
    { method: 'POST', headers: { 'X-Guest-Token': token }, json: body }),
  v2ListGuestItems: (guestId, token) => guestCall(
    `/api/v2/guest/sessions/${encodeURIComponent(guestId)}/items`,
    { headers: { 'X-Guest-Token': token } }),
  v2GuestMigrationManifest: (guestId, token) => guestCall(
    `/api/v2/guest/sessions/${encodeURIComponent(guestId)}/manifest`,
    { headers: { 'X-Guest-Token': token } }),
  // 认领发生在登录后，走统一主链（带 CSRF），凭证仍走独立头。
  v2ClaimGuestSession: (guestId, token, body = {}) => call('/api/v2/guest/claims', {
    method: 'POST', headers: { 'X-Guest-Token': token }, json: { guest_id: guestId, ...body },
  }),
  v2GetGuestMigration: migrationId => call(`/api/v2/guest/migrations/${encodeURIComponent(migrationId)}`),
  v2RunGuestCleanup: (body = {}) => call('/api/v2/guest/cleanup', { method: 'POST', json: body }),
  v2GuestContract: () => call('/api/v2/guest/contract'),

  // V2-W07：内容影响分析（R06 / T09）、高清交付（R11）与真实异步 worker（P0-07 / T17）。
  v2ImpactContract: () => call('/api/v2/impact/contract'),
  /** 创建影响分析请求：content_versions 可传对象（含 depicted_facts）或已登记 id；分析失败可重跑。 */
  v2RequestImpactAnalysis: body => call('/api/v2/impact/requests', { method: 'POST', json: body }),
  v2ListImpactContents: () => call('/api/v2/impact/contents'),
  v2ListImpactAssessments: (filters = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    const suffix = query.toString();
    return call(`/api/v2/impact/assessments${suffix ? `?${suffix}` : ''}`);
  },
  /** 人工豁免仅「建议检查」可操作，需理由 + 店主/管理员权限；明确事实冲突不可仅改标签绕过。 */
  v2WaiveImpactAssessment: (assessmentId, reason) => call(
    `/api/v2/impact/assessments/${encodeURIComponent(assessmentId)}/waive`,
    { method: 'POST', json: { reason } }),
  /** 纠正依据/重做：must_update 必须提供 corrected_facts，服务端新增内容版本后重新分类。 */
  v2CorrectImpactAssessment: (assessmentId, body) => call(
    `/api/v2/impact/assessments/${encodeURIComponent(assessmentId)}/correct`,
    { method: 'POST', json: body }),
  v2ImpactExportGate: contentVersionId => call(
    `/api/v2/impact/export-gate?content_version_id=${encodeURIComponent(contentVersionId)}`),
  /** 高清交付：明文凭证只在创建响应出现一次；响应丢失可查询/重新签发，同规格不重复扣。 */
  v2CreateDelivery: body => call('/api/v2/deliveries', { method: 'POST', json: body }),
  v2ListDeliveries: () => call('/api/v2/deliveries'),
  v2GetDelivery: deliveryId => call(`/api/v2/deliveries/${encodeURIComponent(deliveryId)}`),
  v2ReissueDeliveryCredential: deliveryId => call(
    `/api/v2/deliveries/${encodeURIComponent(deliveryId)}/credential`, { method: 'POST', json: {} }),
  v2FetchDelivery: (deliveryId, token) => call(
    `/api/v2/deliveries/${encodeURIComponent(deliveryId)}/fetch`, { method: 'POST', json: { token } }),
  v2WorkerState: () => call('/api/v2/worker/state'),
  v2WorkerJobs: () => call('/api/v2/worker/jobs'),
  v2WorkerRuns: () => call('/api/v2/worker/runs'),
  /** 失败/死信作业重跑：不重复写已成功结论、不清零、不删原始证据。 */
  v2RerunWorkerJob: jobId => call(
    `/api/v2/worker/jobs/${encodeURIComponent(jobId)}/rerun`, { method: 'POST', json: {} }),
  /** 把 W03 既有 pending 影响分析事件显式纳入真实异步消费（未桥接事件保持 W03 手工 settle）。 */
  v2BridgeCatalogEvent: (eventId, body) => call(
    `/api/v2/worker/bridge/${encodeURIComponent(eventId)}`, { method: 'POST', json: body }),
  v2EnqueueOutboxJob: eventId => call(
    `/api/v2/worker/outbox/${encodeURIComponent(eventId)}`, { method: 'POST', json: {} }),
  /** 手动 tick 仅用于确定性测试；worker start 后后台自动消费，不依赖此端点。 */
  v2WorkerTick: () => call('/api/v2/worker/tick', { method: 'POST', json: {} }),

  // V2-W08：P0-05 基础文生图生产链（R07 / R08 基础 / T07）。
  // 模拟 Provider 确定性样本；真实模型/视觉质量/OCR/账单/对象存储均未接入（testing:true）。
  v2ProductionContract: () => call('/api/v2/production/contract'),
  /** 创建作业：须先取 W04 报价，提交 quote_id + 原始 input；SPU 级任务 sku_id 为空须给 sku_scope_reason。 */
  v2CreateProductionJob: body => call('/api/v2/production/jobs', { method: 'POST', json: body }),
  v2ListProductionJobs: () => call('/api/v2/production/jobs'),
  v2GetProductionJob: jobId => call(`/api/v2/production/jobs/${encodeURIComponent(jobId)}`),
  /** 生成/检查/采用均只读冻结绑定快照；故障注入参数仅测试环境生效。 */
  v2GenerateProductionJob: (jobId, body = {}) => call(
    `/api/v2/production/jobs/${encodeURIComponent(jobId)}/generate`, { method: 'POST', json: body }),
  v2ReviewProductionJob: (jobId, body = {}) => call(
    `/api/v2/production/jobs/${encodeURIComponent(jobId)}/review`, { method: 'POST', json: body }),
  /** 人工确认采用仅店主/管理员；需 ≥8 字理由 + 有效检查报告，硬事实失败不得采用。 */
  v2ConfirmProductionJob: (jobId, body) => call(
    `/api/v2/production/jobs/${encodeURIComponent(jobId)}/confirm`, { method: 'POST', json: body }),
  v2ListProductionGenerations: (jobId) => {
    const query = jobId ? `?job_id=${encodeURIComponent(jobId)}` : '';
    return call(`/api/v2/production/generations${query}`);
  },
  v2ListProductionReviews: (jobId) => {
    const query = jobId ? `?job_id=${encodeURIComponent(jobId)}` : '';
    return call(`/api/v2/production/reviews${query}`);
  },
  v2ListProductionOutputs: (jobId) => {
    const query = jobId ? `?job_id=${encodeURIComponent(jobId)}` : '';
    return call(`/api/v2/production/outputs${query}`);
  },
  v2GetProductionOutput: outputId => call(
    `/api/v2/production/outputs/${encodeURIComponent(outputId)}`),

  // V2-W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期（R11、T13/T15）。
  // 全部 testing:true 沙盒口径：V03/V08/B01 未冻结，价格/含量/有效期恒未定案，
  // 不产生真实费用、不接真实收款。写操作仅店主可用，服务端统一主链裁决。
  v2SubscriptionContract: () => call('/api/v2/subscription/contract'),
  /** 登记配置版本：V03/V08 未冻结时商业数字恒 null；sandbox_profile 仅宿主/测试注入。 */
  v2ListSubscriptionPlans: () => call('/api/v2/subscription/plans'),
  v2CreateSubscriptionPlan: body => call('/api/v2/subscription/plans', { method: 'POST', json: body }),
  v2GetSubscriptionPlan: planId => call(`/api/v2/subscription/plans/${encodeURIComponent(planId)}`),
  v2ListSubscriptionOrders: () => call('/api/v2/subscription/orders'),
  v2CreateSubscriptionOrder: body => call('/api/v2/subscription/orders', { method: 'POST', json: body }),
  v2GetSubscriptionOrder: orderId => call(`/api/v2/subscription/orders/${encodeURIComponent(orderId)}`),
  /** 沙盒结账：未冻结配置一律 409 PLAN_NOT_FROZEN，不静默放行到支付网关。 */
  v2CheckoutSubscriptionOrder: orderId => call(
    `/api/v2/subscription/orders/${encodeURIComponent(orderId)}/checkout`, { method: 'POST', json: {} }),
  /** 回调报文按原始结构提交（{ event_type, data:{ out_trade_no, trade_state, amount, transaction_id } }）；
   *  verified 由服务端 verifyNotify 产出，客户端不能声明 ok:true 绕过核验。 */
  v2NotifySubscriptionOrder: (orderId, rawNotify) => call(
    `/api/v2/subscription/orders/${encodeURIComponent(orderId)}/notify`, { method: 'POST', json: rawNotify }),
  v2RefundSubscriptionOrder: (orderId, body = {}) => call(
    `/api/v2/subscription/orders/${encodeURIComponent(orderId)}/refund`, { method: 'POST', json: body }),
  /** 到期降级按可注入 clock 显式裁决，无后台定时器；购买权益不撤销、预留不清零。 */
  v2EvaluateSubscriptionExpiry: () => call('/api/v2/subscription/expiry/evaluate', { method: 'POST', json: {} }),
  v2SubscriptionPolicy: (operation) => {
    const query = operation ? `?operation=${encodeURIComponent(operation)}` : '';
    return call(`/api/v2/subscription/policy${query}`);
  },
  /** 三账对账逐笔核对，差异单列 discrepancies、不抹平。 */
  v2ListReconciliations: () => call('/api/v2/subscription/reconciliations'),
  v2BuildReconciliation: () => call('/api/v2/subscription/reconciliations', { method: 'POST', json: {} }),
  v2GetReconciliation: reportId => call(
    `/api/v2/subscription/reconciliations/${encodeURIComponent(reportId)}`),
  v2ListSubscriptionEvents: (orderId) => {
    const query = orderId ? `?order_id=${encodeURIComponent(orderId)}` : '';
    return call(`/api/v2/subscription/events${query}`);
  },
  v2ListEntitlements: () => call('/api/v2/subscription/entitlements'),

  // V2-W10：P0-09 存量迁移演练（模拟 legacy 夹具）。
  // 恒 rehearsal:true / real_money:false / production_data_touched:false；
  // 只写 4 张迁移演练表，不改写 legacy、不触碰生产数据；写操作仅店主（服务端裁决）。
  // B04/V06 未解除：未知归属进隔离队列、旧额度保留原始单位不臆造兑换、差异单列不抹平。
  v2MigrationContract: () => call('/api/v2/migration/contract'),
  /** 只读盘点产出确定性映射计划（不落盘）；fixture_options 仅演练环境可注入故障。 */
  v2BuildMigrationPlan: (body = {}) => call('/api/v2/migration/plans', { method: 'POST', json: body }),
  /** 按 03 文档 7.2 顺序 apply 四个批次：identity / product_asset / content / ledger_order。 */
  v2ApplyMigrationBatch: (batchId, body = {}) => call(
    `/api/v2/migration/batches/${encodeURIComponent(batchId)}/apply`, { method: 'POST', json: body }),
  /** T17：只把失败批次置回 pending，attempts/history/maps 不清零不删除；随后再次 apply 续跑。 */
  v2RerunMigrationBatch: (batchId, body = {}) => call(
    `/api/v2/migration/batches/${encodeURIComponent(batchId)}/rerun`, { method: 'POST', json: body }),
  /** 四类对账：文件 / 引用 / 余额 / 权益，差异单列 discrepancies 不抹平。 */
  v2VerifyMigration: (body = {}) => call('/api/v2/migration/verify', { method: 'POST', json: body }),
  /** 增量切换演练：仅四类对账 balanced 时记录切换点，不触碰生产数据。 */
  v2SimulateMigrationCutover: (body = {}) => call('/api/v2/migration/cutover', { method: 'POST', json: body }),
  /** T18 回滚：切换后已有新写时 backup_restore_forbidden:true，禁止盲恢复旧备份。 */
  v2PlanMigrationRollback: (body = {}) => call('/api/v2/migration/rollback', { method: 'POST', json: body }),
  v2ListMigrationJobs: () => call('/api/v2/migration/jobs'),
  v2GetMigrationJob: jobId => call(`/api/v2/migration/jobs/${encodeURIComponent(jobId)}`),
  v2ListMigrationMaps: (jobId, status) => {
    const params = new URLSearchParams();
    if (jobId) params.set('job_id', jobId);
    if (status) params.set('status', status);
    const query = params.toString() ? `?${params.toString()}` : '';
    return call(`/api/v2/migration/maps${query}`);
  },
  v2ListMigrationQuarantine: jobId => call(
    `/api/v2/migration/quarantine${jobId ? `?job_id=${encodeURIComponent(jobId)}` : ''}`),
  v2ListMigrationCheckpoints: jobId => call(
    `/api/v2/migration/checkpoints${jobId ? `?job_id=${encodeURIComponent(jobId)}` : ''}`),
  v2ListMigrationReports: () => call('/api/v2/migration/reports'),
  v2GetMigrationReport: reportId => call(
    `/api/v2/migration/reports/${encodeURIComponent(reportId)}`),
  // V2-W11 / P0-10：前后端贯通切片。只读契约/状态 + 刷新恢复 + 只读上线开关；
  // 启用上线开关恒 403（B04 未授权）；草稿只存非敏感界面偏好；rehearsal:true、无真实监控数据。
  v2ConsoleContract: () => call('/api/v2/console/contract'),
  v2ConsoleModules: () => call('/api/v2/console/modules'),
  v2ConsoleRollout: () => call('/api/v2/console/rollout'),
  v2ConsoleEnableRollout: (body = {}) => call('/api/v2/console/rollout/enable', { method: 'POST', json: body }),
  v2ConsoleRecovery: sessionId => call(
    `/api/v2/console/recovery${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''}`),
  v2ConsoleOpenRecovery: (body = {}) => call('/api/v2/console/recovery', { method: 'POST', json: body }),
  v2ConsoleSessions: () => call('/api/v2/console/sessions'),
  v2ConsoleSession: sessionId => call(`/api/v2/console/sessions/${encodeURIComponent(sessionId)}`),
  v2ConsoleDrafts: () => call('/api/v2/console/drafts'),
  v2ConsoleDraft: key => call(`/api/v2/console/drafts/${encodeURIComponent(key)}`),
  v2ConsolePutDraft: (key, body = {}) => call(
    `/api/v2/console/drafts/${encodeURIComponent(key)}`, { method: 'PUT', json: body }),
  v2ConsoleEvents: () => call('/api/v2/console/events'),
  v2ConsoleRecordEvent: (body = {}) => call('/api/v2/console/events', { method: 'POST', json: body }),
};
