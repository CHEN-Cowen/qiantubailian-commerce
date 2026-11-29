/**
 * V2.0 W01：统一错误契约与任务状态契约（PRD R10）。
 *
 * 边界：
 * - 只描述应用内部错误码与状态，不是任何供应商 API 参数。
 * - 错误体保留既有 {error, message, details?} 兼容字段，新增 R10 要求的
 *   code / action / retryable / trace_id / field；不输出堆栈、文件路径或密钥。
 * - 未知错误码安全回退，绝不把内部异常细节透给客户端。
 * - 任务状态、审核结论、账本状态分别表达；本模块只定义任务公共状态与迁移规则。
 */
import { randomUUID } from 'node:crypto';

/** R10 异常码注册表：每条都给出用户能执行的下一步与是否可安全重试。 */
export const ERROR_CATALOG = Object.freeze({
  VERSION_CONFLICT: Object.freeze({ status: 409, action: '资料已更新，查看差异后重新提交', retryable: false }),
  UPLOAD_INVALID: Object.freeze({ status: 422, action: '更换符合格式与大小要求的文件后重新上传', retryable: true }),
  FACT_UNCONFIRMED: Object.freeze({ status: 422, action: '确认指定字段后再提交正式生产', retryable: true }),
  INSUFFICIENT_CREDITS: Object.freeze({ status: 402, action: '减少生成数量或获取额度后再试', retryable: true }),
  QUOTE_EXPIRED: Object.freeze({ status: 409, action: '重新计算费用并获取新报价', retryable: true }),
  PROVIDER_TIMEOUT_UNKNOWN: Object.freeze({ status: 503, action: '正在核实结果，请查询任务状态，不要重复提交', retryable: false }),
  PROVIDER_FAILED: Object.freeze({ status: 502, action: '系统会在安全重试后释放预留；仍失败可重新发起任务', retryable: true }),
  REVIEW_UNAVAILABLE: Object.freeze({ status: 503, action: '转人工检查，草稿已保留', retryable: false }),
  REVISION_LIMIT: Object.freeze({ status: 409, action: '已达到修订上限，可新建续修任务并重新确认来源与预算', retryable: false }),
  PERMISSION_REVOKED: Object.freeze({ status: 403, action: '联系空间管理员确认成员权限', retryable: false }),
  EXPORT_FAILED: Object.freeze({ status: 502, action: '重试下载；失败不消耗高清权益', retryable: true }),
  PAYMENT_PENDING: Object.freeze({ status: 202, action: '查询订单状态，系统会对账，不会重复发放', retryable: false }),
  MIGRATION_INCOMPLETE: Object.freeze({ status: 409, action: '从断点恢复保存流程，源资产保留', retryable: true }),
});

/**
 * W02：身份、空间与邀请的业务错误码。与 R10 十三码分表登记——R10 注册表是稳定契约
 * （W01 断言其键集合），扩展表可随工作包增长；两表都给出可执行下一步与重试边界。
 */
export const IDENTITY_ERROR_CATALOG = Object.freeze({
  WORKSPACE_NOT_SHOP: Object.freeze({ status: 409, action: '个人空间不开放成员邀请，请先在空间设置中切换为店铺空间', retryable: false }),
  WORKSPACE_TYPE_UNKNOWN: Object.freeze({ status: 409, action: '该空间缺少可确认的历史归属，联系支持完成存量核对后再变更空间类型', retryable: false }),
  INVITATION_TARGET_INVALID: Object.freeze({ status: 422, action: '选择管理员或编辑人员后重新发送邀请', retryable: true }),
  INVITATION_TTL_INVALID: Object.freeze({ status: 422, action: '设置合法的有效期后重新发送邀请', retryable: true }),
  INVITATION_EMAIL_INVALID: Object.freeze({ status: 422, action: '填写受邀人有效邮箱后重新发送邀请', retryable: true }),
  INVITATION_FORBIDDEN: Object.freeze({ status: 403, action: '联系店主发送邀请；管理员只能邀请编辑人员', retryable: false }),
  INVITATION_NOT_FOUND: Object.freeze({ status: 404, action: '向空间管理员索取新的邀请链接', retryable: false }),
  INVITATION_EXPIRED: Object.freeze({ status: 410, action: '邀请已过期，请联系空间管理员重新发送', retryable: false }),
  INVITATION_REVOKED: Object.freeze({ status: 410, action: '邀请已撤销，请联系空间管理员重新发送', retryable: false }),
  INVITATION_INVALID_TOKEN: Object.freeze({ status: 403, action: '请使用完整的邀请链接或向管理员索取新链接', retryable: false }),
  INVITATION_CLAIMED: Object.freeze({ status: 409, action: '该邀请已被其他账户接受，请联系空间管理员重新发送', retryable: false }),
  INVITATION_IDENTITY_MISMATCH: Object.freeze({ status: 403, action: '使用受邀邮箱对应的账户登录后接受邀请', retryable: false }),
  INVITATION_INVITER_REVOKED: Object.freeze({ status: 409, action: '邀请人权限已变化或空间状态已变更，请联系店主重新发送邀请', retryable: false }),
  PRINCIPAL_NOT_ACCOUNT: Object.freeze({ status: 422, action: '成员必须绑定已注册账户，请通过邀请流程添加', retryable: false }),
  TRANSFER_REQUIRES_ACCEPTANCE: Object.freeze({ status: 409, action: '店主转让须由目标账户先接受转让邀请', retryable: false }),
  MEMBER_ROLE_INVALID: Object.freeze({ status: 422, action: '选择店主/管理员/编辑人员之一后重试', retryable: true }),
  MEMBER_MANAGE_FORBIDDEN: Object.freeze({ status: 403, action: '联系店主执行成员变更', retryable: false }),
  MEMBER_SELF_ELEVATION: Object.freeze({ status: 403, action: '管理员不能提升自己，请由店主操作', retryable: false }),
  MEMBER_LAST_OWNER: Object.freeze({ status: 409, action: '先完成店主转让，再移除原店主', retryable: false }),
  SESSION_REVOKED: Object.freeze({ status: 401, action: '成员权限已撤销，请重新登录或联系空间管理员', retryable: false }),
});

/**
 * W03：SPU/SKU 商品档案、变更单、发布与恢复的业务错误码。
 * 与 R10 十三码、W02 身份码分表登记，保持 R10 注册表键集合稳定（W01 有断言）。
 */
export const CATALOG_ERROR_CATALOG = Object.freeze({
  PROJECT_NOT_FOUND: Object.freeze({ status: 404, action: '确认商品项目 ID 或返回商品列表重新选择', retryable: false }),
  CATALOG_NOT_BOOTSTRAPPED: Object.freeze({ status: 409, action: '先初始化该商品的 V2 商品档案，再创建变更单', retryable: false }),
  CATALOG_ALREADY_BOOTSTRAPPED: Object.freeze({ status: 409, action: '该商品档案已初始化，请直接查看当前状态', retryable: false }),
  SPU_FIELD_INVALID: Object.freeze({ status: 422, action: '只修改已登记的可继承字段（名称/类目/材质/包装/卖点）', retryable: true }),
  SPU_FIELD_MODE_INVALID: Object.freeze({ status: 422, action: 'SPU 字段只能填 override 或 empty', retryable: true }),
  SPU_FIELD_VALUE_INVALID: Object.freeze({ status: 422, action: '覆盖值需为非空文本或非空文本数组', retryable: true }),
  SPU_FIELD_CONFIRMATION_INVALID: Object.freeze({ status: 422, action: '确认状态只能是未确认/已确认/暂不提供', retryable: true }),
  SKU_FIELD_INVALID: Object.freeze({ status: 422, action: '只修改已登记的可继承字段；SKU 标识请用 sku_code', retryable: true }),
  SKU_FIELD_MODE_INVALID: Object.freeze({ status: 422, action: 'SKU 字段模式只能是 inherit / override / empty', retryable: true }),
  SKU_FIELD_VALUE_INVALID: Object.freeze({ status: 422, action: '覆盖值需为非空文本或非空文本数组', retryable: true }),
  SKU_FIELD_CONFIRMATION_INVALID: Object.freeze({ status: 422, action: '确认状态只能是未确认/已确认/暂不提供', retryable: true }),
  SKU_IDENTITY_INVALID: Object.freeze({ status: 422, action: 'SKU 标识字段需为非空文本', retryable: true }),
  SKU_CODE_INVALID: Object.freeze({ status: 422, action: '填写合法的 SKU 编码（字母数字开头，允许 . _ -）', retryable: true }),
  SKU_CODE_DUPLICATE: Object.freeze({ status: 409, action: '同一商品内 SKU 编码不能重复（大小写不敏感）', retryable: false }),
  CHANGE_ORDER_NOT_FOUND: Object.freeze({ status: 404, action: '确认变更单 ID 或返回列表重新选择', retryable: false }),
  CHANGE_ORDER_IN_PROGRESS: Object.freeze({ status: 409, action: '该商品已有未完成的变更单，先发布或取消后再新建', retryable: false }),
  CHANGE_ORDER_STATE_INVALID: Object.freeze({ status: 409, action: '当前状态不允许该操作，请按草稿→检查→待确认→已发布流程操作', retryable: false }),
  CHECK_NOT_APPROVED: Object.freeze({ status: 409, action: '先完成检查并获得通过结论，再执行发布', retryable: false }),
  AI_CHECK_STATUS_INVALID: Object.freeze({ status: 422, action: '检查状态只能是 passed / unavailable / failed', retryable: true }),
  AI_CHECK_EVIDENCE_REQUIRED: Object.freeze({ status: 422, action: '通过结论必须附检查报告引用；AI 检查不可用请转人工检查', retryable: false }),
  MANUAL_REVIEW_REQUIRED: Object.freeze({ status: 409, action: 'AI 检查不可用或失败，需由店主/管理员填写理由完成人工检查', retryable: false }),
  MANUAL_REVIEW_REASON_REQUIRED: Object.freeze({ status: 422, action: '人工检查需填写不少于 8 个字的理由', retryable: true }),
  MANUAL_REVIEW_FORBIDDEN: Object.freeze({ status: 403, action: '人工检查只能由店主或管理员完成；编辑人员可提交检查', retryable: false }),
  RESTORE_VERSION_NOT_FOUND: Object.freeze({ status: 404, action: '确认要恢复的已发布版本号', retryable: false }),
  RESTORE_VERSION_ARCHIVED: Object.freeze({ status: 409, action: '归档版本需先解除归档再恢复', retryable: false }),
  SNAPSHOT_NOT_FOUND: Object.freeze({ status: 404, action: '确认有效值快照 ID 或返回版本列表查看', retryable: false }),
  VERSION_ALREADY_ARCHIVED: Object.freeze({ status: 409, action: '该版本已归档，无需重复操作', retryable: false }),
  VERSION_HAS_DEPENDENTS: Object.freeze({ status: 409, action: '该版本被内容或任务引用，只能软删除归档，不能物理删除', retryable: false }),
  CATALOG_EVENT_NOT_FOUND: Object.freeze({ status: 404, action: '确认事件 ID 或返回变更单查看事件列表', retryable: false }),
  CATALOG_EVENT_SETTLED: Object.freeze({ status: 409, action: '该事件已结束，如需重跑请创建新的影响分析事件', retryable: false }),
});

/** 未登记的错误码（含 INTERNAL_ERROR / FORBIDDEN 等通用码）统一回退，不猜测语义。 */
export const UNKNOWN_ERROR_FALLBACK = Object.freeze({
  status: 500,
  action: '请稍后重试；若持续失败请联系支持并提供追踪号',
  retryable: false,
});

export function lookupErrorCode(code) {
  if (Object.hasOwn(ERROR_CATALOG, code)) return ERROR_CATALOG[code];
  if (Object.hasOwn(IDENTITY_ERROR_CATALOG, code)) return IDENTITY_ERROR_CATALOG[code];
  if (Object.hasOwn(CATALOG_ERROR_CATALOG, code)) return CATALOG_ERROR_CATALOG[code];
  return UNKNOWN_ERROR_FALLBACK;
}

export function newTraceId() {
  return `tr_${randomUUID()}`;
}

/**
 * 构造对外错误体。输入一般是 toApiError() 归一化后的 ApiError。
 * 兼容：error / message / details 保持原语义；新增字段为附加信息，不改变 HTTP 状态。
 */
export function buildErrorBody(error, traceId = newTraceId()) {
  const source = error && typeof error === 'object' ? error : {};
  const code = typeof source.code === 'string' && source.code ? source.code : 'INTERNAL_ERROR';
  const meta = lookupErrorCode(code);
  const body = {
    error: code,
    code,
    message: typeof source.message === 'string' && source.message ? source.message : '服务内部错误',
    action: meta.action,
    retryable: meta.retryable,
    trace_id: traceId,
  };
  if (source.details !== undefined) {
    body.details = source.details;
    const details = source.details && typeof source.details === 'object' ? source.details : {};
    const field = details.field ?? details.asset_id ?? details.deliverable_id ?? null;
    if (field) body.field = field;
  }
  return body;
}

/** R10：任务公共状态只有这七个；排队/上传/生成/审核/修订/交付是 stage，不是状态。 */
export const TASK_STATES = Object.freeze([
  'pending', 'running', 'awaiting_confirmation', 'succeeded', 'partial', 'failed', 'cancelled',
]);
export const TASK_TERMINAL_STATES = Object.freeze(['succeeded', 'partial', 'failed', 'cancelled']);
export const TASK_STAGES = Object.freeze([
  'queued', 'uploading', 'generating', 'reviewing', 'revising', 'delivering',
]);
export const TASK_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['running', 'failed', 'cancelled']),
  running: Object.freeze(['awaiting_confirmation', 'succeeded', 'partial', 'failed', 'cancelled']),
  awaiting_confirmation: Object.freeze(['running', 'succeeded', 'partial', 'failed', 'cancelled']),
  succeeded: Object.freeze([]),
  partial: Object.freeze([]),
  failed: Object.freeze([]),
  cancelled: Object.freeze([]),
});

/** 取消中 / 调用未知是标记，不新增互相矛盾的终态。 */
export const CANCEL_FLAG = 'cancel_requested';
export const RECONCILE_FLAG = 'reconcile_required';

export function isTerminalTaskState(state) {
  return TASK_TERMINAL_STATES.includes(state);
}

export function canTransitionTaskState(from, to) {
  if (!TASK_STATES.includes(from) || !TASK_STATES.includes(to)) return false;
  return TASK_TRANSITIONS[from].includes(to);
}
