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
  // W14 / W02-R2：店主转让完整流程（PRD R02「至少一名店主，转让需目标接受成功后再撤旧店主权限」）
  TRANSFER_ALREADY_PENDING: Object.freeze({ status: 409, action: '已有待接受的店主转让，先撤销或等待目标处理后重新发起', retryable: false }),
  TRANSFER_NOT_FOUND: Object.freeze({ status: 404, action: '确认转让 ID 或由店主重新发起转让', retryable: false }),
  TRANSFER_TARGET_NOT_MEMBER: Object.freeze({ status: 422, action: '先把目标账户邀请为店铺成员（管理员/编辑人员），再发起转让', retryable: true }),
  TRANSFER_SELF_FORBIDDEN: Object.freeze({ status: 422, action: '选择另一名店铺成员作为新的店主', retryable: true }),
  TRANSFER_INVALID_TOKEN: Object.freeze({ status: 403, action: '使用店主提供的完整转让凭证接受', retryable: false }),
  TRANSFER_IDENTITY_MISMATCH: Object.freeze({ status: 403, action: '仅被指定的目标账户本人可接受或拒绝该转让', retryable: false }),
  TRANSFER_EXPIRED: Object.freeze({ status: 410, action: '转让已过期，请由店主重新发起', retryable: false }),
  TRANSFER_REJECTED: Object.freeze({ status: 410, action: '该转让已被目标拒绝，请由店主重新发起', retryable: false }),
  TRANSFER_REVOKED: Object.freeze({ status: 410, action: '该转让已被店主撤销', retryable: false }),
  TRANSFER_STALE: Object.freeze({ status: 409, action: '发起人或目标成员状态已变化，请重新发起转让', retryable: false }),
  TRANSFER_NOT_PENDING: Object.freeze({ status: 409, action: '该转让已结束，不能重复处理', retryable: false }),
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
  VERSION_NOT_ARCHIVED: Object.freeze({ status: 409, action: '该版本未归档，无需解除归档；请确认版本状态', retryable: false }),
  VERSION_HAS_DEPENDENTS: Object.freeze({ status: 409, action: '该版本被内容或任务引用，只能软删除归档，不能物理删除', retryable: false }),
  CATALOG_EVENT_NOT_FOUND: Object.freeze({ status: 404, action: '确认事件 ID 或返回变更单查看事件列表', retryable: false }),
  CATALOG_EVENT_SETTLED: Object.freeze({ status: 409, action: '该事件已结束，如需重跑请创建新的影响分析事件', retryable: false }),
});

/**
 * W04：账本分账、报价绑定、统一任务与租约的业务错误码。
 * 与 R10 十三码、W02 身份码、W03 catalog 码分表登记，保持 R10 注册表键集合稳定
 * （W01 有断言）。INSUFFICIENT_CREDITS / QUOTE_EXPIRED / PROVIDER_TIMEOUT_UNKNOWN /
 * REVISION_LIMIT 等直接复用 R10 已有码，不重复登记。
 */
export const LEDGER_ERROR_CATALOG = Object.freeze({
  LEDGER_UNIT_INVALID: Object.freeze({ status: 422, action: '账本单位只能是创作点或高清下载次数', retryable: true }),
  LEDGER_AMOUNT_INVALID: Object.freeze({ status: 422, action: '额度数量必须是正整数，请核对后重试', retryable: true }),
  LEDGER_OPERATION_KEY_CONFLICT: Object.freeze({ status: 409, action: '该操作键已用于另一笔不同的账目，请更换操作键', retryable: false }),
  LEDGER_RESERVE_EXHAUSTED: Object.freeze({ status: 409, action: '可结算或释放的预留不足，请查询任务账本状态', retryable: false }),
  LEDGER_BALANCE_INCONSISTENT: Object.freeze({ status: 409, action: '账本账面不一致已中止写入，请联系支持并保留追踪号', retryable: false }),
  QUOTE_NOT_FOUND: Object.freeze({ status: 404, action: '报价不存在或已失效，请重新计算费用', retryable: false }),
  QUOTE_INPUT_INVALID: Object.freeze({ status: 422, action: '填写完整的任务输入（用途与交付清单）后再获取报价', retryable: true }),
  QUOTE_INPUT_MISMATCH: Object.freeze({ status: 409, action: '输入已改变，旧报价不可提交，请重新报价', retryable: true }),
  QUOTE_TTL_INVALID: Object.freeze({ status: 422, action: '报价有效期配置无效，请稍后重试', retryable: true }),
  TASK_NOT_FOUND: Object.freeze({ status: 404, action: '任务不存在或已结束，请返回任务列表确认', retryable: false }),
  TASK_ITEM_NOT_FOUND: Object.freeze({ status: 404, action: '交付项不存在，请查询任务详情', retryable: false }),
  TASK_STATE_INVALID: Object.freeze({ status: 409, action: '当前任务状态不允许该操作，请按状态机流程操作', retryable: false }),
  TASK_TERMINAL_IMMUTABLE: Object.freeze({ status: 409, action: '任务已处于终态不可修改；需要重试请新建任务并引用来源', retryable: false }),
  TASK_IDEMPOTENCY_KEY_REQUIRED: Object.freeze({ status: 400, action: '提交任务必须提供 Idempotency-Key，避免重复提交重复扣费', retryable: true }),
  TASK_IDEMPOTENCY_CONFLICT: Object.freeze({ status: 409, action: '该幂等键已用于另一份不同的请求，请更换后再提交', retryable: false }),
  TASK_QUOTE_MISMATCH: Object.freeze({ status: 409, action: '任务绑定的报价或输入摘要与提交内容不一致，请重新报价', retryable: false }),
  TASK_BUDGET_MISMATCH: Object.freeze({ status: 422, action: '任务预算必须覆盖报价最大消耗，请重新报价', retryable: false }),
  LEASE_HELD: Object.freeze({ status: 409, action: '任务已被其他工作者领取且租约未到期，请稍后再试', retryable: true }),
  LEASE_NOT_HELD: Object.freeze({ status: 409, action: '任务当前没有有效租约，请先领取任务', retryable: true }),
  LEASE_OWNER_MISMATCH: Object.freeze({ status: 409, action: '工作者身份与当前租约不一致，请重新领取', retryable: false }),
  FENCING_TOKEN_REJECTED: Object.freeze({ status: 409, action: '该写入来自已失效的工作者，已被拒绝；任务未重复结算或扣费', retryable: false }),
  RECONCILE_REQUIRED: Object.freeze({ status: 409, action: '供应商调用结果未知正在核实，不会自动重发，请等待人工对账', retryable: false }),
  RECONCILE_BLOCKED: Object.freeze({ status: 409, action: '任务处于待核实状态，不能自动认领、重发或改写结果', retryable: false }),
  LATE_RESULT_ISOLATED: Object.freeze({ status: 409, action: '迟到的供应商结果已隔离存档，未改任务状态，也不会迟到追扣', retryable: false }),
  TECHNICAL_RETRY_LIMIT: Object.freeze({ status: 409, action: '已达到技术重试上限，不再自动重试；可新建任务', retryable: false }),
  BUSINESS_REVISION_LIMIT: Object.freeze({ status: 409, action: '已达到业务修订轮数上限，可新建续修任务并重新确认来源与预算', retryable: false }),
  ATTEMPT_NOT_FOUND: Object.freeze({ status: 404, action: '调用尝试记录不存在，请查询任务详情', retryable: false }),
  OUTBOX_EVENT_NOT_FOUND: Object.freeze({ status: 404, action: '事件不存在，请查询任务事件列表', retryable: false }),
  OUTBOX_EVENT_SETTLED: Object.freeze({ status: 409, action: '该事件已发布，不可重复发布', retryable: false }),
  REVIEW_CONCLUSION_INVALID: Object.freeze({ status: 422, action: '审核结论只能是待审核/通过/驳回，且通过需绑定输出与报告', retryable: true }),
  REVIEW_FORBIDDEN: Object.freeze({ status: 403, action: '审核结论只能由店主或管理员裁决', retryable: false }),
  COST_VALUE_INVALID: Object.freeze({ status: 422, action: '成本金额必须是非负整数分或留空（未知），不得填零冒充真实成本', retryable: true }),
});

/**
 * W05：素材来源约束、上传状态机、引用与 AI 内容裁决的业务错误码。
 * 与 R10 十三码、W02 身份码、W03 catalog 码、W04 ledger 码分表登记，
 * 保持 R10 注册表键集合稳定（W01 有断言）。UPLOAD_INVALID 直接复用 R10 已有码。
 */
export const ASSET_ERROR_CATALOG = Object.freeze({
  ASSET_SOURCE_TYPE_INVALID: Object.freeze({ status: 422, action: '来源类型只能是商品事实/视觉参考/生产参考', retryable: true }),
  ASSET_ROLE_INVALID: Object.freeze({ status: 422, action: '素材职责只能是主体/包装/细节/其他', retryable: true }),
  ASSET_SPU_REQUIRED: Object.freeze({ status: 422, action: '素材必须绑定商品（SPU）标识', retryable: true }),
  ASSET_AUTHORIZATION_REQUIRED: Object.freeze({ status: 422, action: '上传素材必须填写授权声明', retryable: true }),
  ASSET_NOT_FOUND: Object.freeze({ status: 404, action: '确认素材 ID 或返回素材列表重新选择', retryable: false }),
  ASSET_VERSION_NOT_FOUND: Object.freeze({ status: 404, action: '确认素材版本 ID 或返回版本列表查看', retryable: false }),
  ASSET_FILE_INVALID: Object.freeze({ status: 422, action: '更换符合真实格式、文件头与尺寸要求的图片后重新上传', retryable: true }),
  ASSET_UPLOAD_STATE_INVALID: Object.freeze({ status: 409, action: '当前上传状态不允许该操作，请按上传流程重新发起', retryable: false }),
  ASSET_VERSION_NOT_REFERENCEABLE: Object.freeze({ status: 409, action: '只有上传成功的素材版本可被任务或报价引用', retryable: false }),
  ASSET_ARCHIVED: Object.freeze({ status: 409, action: '该素材已归档，不能作为新任务依据；历史版本仍可查看', retryable: false }),
  ASSET_ALREADY_ARCHIVED: Object.freeze({ status: 409, action: '该素材已归档，无需重复操作', retryable: false }),
  ASSET_CROSS_PRODUCT_PURPOSE_REQUIRED: Object.freeze({ status: 422, action: '跨商品引用必须说明用途', retryable: true }),
  ASSET_CROSS_PRODUCT_CONFLICT: Object.freeze({ status: 409, action: '跨商品引用需先重新检查事实冲突并显式确认', retryable: true }),
  ASSET_FACT_EVIDENCE_REQUIRED: Object.freeze({ status: 422, action: '事实依据只能来自商家上传的商品事实素材', retryable: false }),
  ASSET_PURPOSE_INVALID: Object.freeze({ status: 422, action: '填写明确的引用用途', retryable: true }),
  AI_CONTENT_AS_FACT_FORBIDDEN: Object.freeze({ status: 403, action: 'AI 内容不得写入事实素材或正式商品素材，请仅作为内容引用', retryable: false }),
  AI_FACT_AUTO_FILL_FORBIDDEN: Object.freeze({ status: 403, action: '禁止用 AI 结果自动填写商品事实，需人工确认真实依据', retryable: false }),
  AI_REFERENCE_NOT_FACT: Object.freeze({ status: 422, action: 'AI 内容引用仍为 AI 内容，不能升级为商品事实依据', retryable: false }),
});

/**
 * W06：游客会话、注册认领迁移与清理互斥的业务错误码。
 * 与 R10 十三码及 W02/W03/W04/W05 扩展码分表登记，保持 R10 注册表键集合稳定。
 * 特别注意：`GUEST_CREDENTIAL_REQUIRED` / `GUEST_CREDENTIAL_INVALID` 用于落实
 * R01「ID 本身不能作为访问凭证、缓存丢失不得靠文件名/邮箱猜测认领」。
 */
export const GUEST_ERROR_CATALOG = Object.freeze({
  GUEST_LIMITS_INVALID: Object.freeze({ status: 422, action: '游客保留期与限额必须由服务端注入正整数配置（V04 未冻结）', retryable: false }),
  GUEST_DEMO_SEPARATION: Object.freeze({ status: 403, action: '演示样例与真实体验必须分开，演示入口不创建真实游客会话', retryable: false }),
  GUEST_SESSION_NOT_FOUND: Object.freeze({ status: 404, action: '游客会话不存在或已清理，请重新创建会话', retryable: false }),
  GUEST_CREDENTIAL_REQUIRED: Object.freeze({ status: 401, action: '必须提供会话恢复凭证；会话 ID 本身不是访问凭证', retryable: false }),
  GUEST_CREDENTIAL_INVALID: Object.freeze({ status: 401, action: '恢复凭证不正确，不能靠文件名或邮箱猜测认领', retryable: false }),
  GUEST_SESSION_EXPIRED: Object.freeze({ status: 409, action: '游客会话已过期，已停止新生产并进入清理待办', retryable: false }),
  GUEST_SESSION_PURGED: Object.freeze({ status: 409, action: '游客会话已清理，临时数据不可恢复', retryable: false }),
  GUEST_SESSION_LOCKED: Object.freeze({ status: 409, action: '会话已被迁移任务锁定，请等待迁移完成或续跑', retryable: true }),
  GUEST_ALREADY_CLAIMED: Object.freeze({ status: 409, action: '一个游客会话只能被一个账户认领', retryable: false }),
  GUEST_ITEM_KIND_INVALID: Object.freeze({ status: 422, action: '临时条目类型只能是商品/素材/任务/结果/事实', retryable: true }),
  GUEST_ITEM_LIMIT_REACHED: Object.freeze({ status: 429, action: '已达到游客临时条目上限（V04 待冻结配置）', retryable: false }),
  GUEST_CALL_LIMIT_REACHED: Object.freeze({ status: 429, action: '已达到游客调用限额（V04 待冻结配置）', retryable: false }),
  GUEST_FILE_HASH_MISMATCH: Object.freeze({ status: 409, action: '文件哈希不一致或格式非法，迁移已暂停且不删除源', retryable: false }),
  GUEST_IDENTITY_REQUIRED: Object.freeze({ status: 401, action: '注册/登录后才能认领游客会话', retryable: false }),
  GUEST_WORKSPACE_FORBIDDEN: Object.freeze({ status: 403, action: '迁移目标只能是个人空间或经确认的店铺空间', retryable: false }),
  GUEST_SHOP_TRANSFER_REQUIRES_CONFIRM: Object.freeze({ status: 422, action: 'A03：转店铺需有权限并明确选择后复制新建关系，默认迁移到个人空间', retryable: true }),
  GUEST_MIGRATION_NOT_FOUND: Object.freeze({ status: 404, action: '迁移任务不存在，请重新发起认领', retryable: false }),
  GUEST_MIGRATION_INVALID_STATE: Object.freeze({ status: 409, action: '迁移任务当前状态不允许该操作', retryable: false }),
  GUEST_MIGRATION_AWAITING_TASKS: Object.freeze({ status: 409, action: '存在运行中的游客任务，迁移暂缓；待任务终态后自动续跑', retryable: true }),
});

/**
 * W07：内容影响分析的业务错误码（R06 / T09）。
 * 与 R10 十三码及 W02–W06 扩展码分表登记，保持 R10 注册表键集合稳定（W01 有断言）。
 * 导出闸口三类阻断分别对应：待分析 / 需人工复核 / 事实冲突（明确冲突不得靠豁免绕过）。
 */
export const IMPACT_ERROR_CATALOG = Object.freeze({
  IMPACT_CONTENT_ID_REQUIRED: Object.freeze({ status: 422, action: '登记内容版本必须提供 content_version_id', retryable: true }),
  IMPACT_DEPICTED_FACTS_INVALID: Object.freeze({ status: 422, action: 'depicted_facts 必须是对象', retryable: true }),
  IMPACT_CONTENT_DUPLICATE: Object.freeze({ status: 409, action: '该内容版本已登记；替换请登记新版本，历史版本保留', retryable: false }),
  IMPACT_REQUEST_INVALID: Object.freeze({ status: 422, action: '影响分析请求需提供内容版本列表与合法事实对象', retryable: true }),
  IMPACT_ASSESSMENT_NOT_FOUND: Object.freeze({ status: 404, action: '确认评估结论 ID 或返回影响列表重新选择', retryable: false }),
  IMPACT_WAIVER_FORBIDDEN: Object.freeze({ status: 403, action: '人工豁免只能由店主或管理员完成', retryable: false }),
  IMPACT_FACT_CONFLICT_WAIVER_FORBIDDEN: Object.freeze({ status: 409, action: '明确事实冲突不能仅改标签绕过，请纠正依据或重做后重新评估', retryable: false }),
  IMPACT_WAIVER_NOT_ALLOWED: Object.freeze({ status: 409, action: '只有建议检查项可人工豁免', retryable: false }),
  IMPACT_WAIVER_REASON_REQUIRED: Object.freeze({ status: 422, action: '人工豁免需填写不少于 8 个字的理由并留审计', retryable: true }),
  IMPACT_ALREADY_SETTLED: Object.freeze({ status: 409, action: '该结论已有人工处置，不能重复豁免', retryable: false }),
  IMPACT_CORRECTION_INVALID: Object.freeze({ status: 422, action: '纠正依据必须提供 corrected_facts 对象', retryable: true }),
  IMPACT_CONTENT_NOT_FOUND: Object.freeze({ status: 404, action: '找不到该内容版本，请返回内容列表确认', retryable: false }),
  IMPACT_ANALYSIS_PENDING: Object.freeze({ status: 409, action: '分析期间显示待分析，不视为无需更新；请等待异步分析完成或重跑', retryable: true }),
  IMPACT_CONFLICT_EXPORT_BLOCKED: Object.freeze({ status: 409, action: '事实冲突旧图禁止作为当前商品内容新导出；可查看历史或纠正依据后重评', retryable: false }),
  IMPACT_REVIEW_REQUIRED: Object.freeze({ status: 409, action: '建议检查项需人工复核或豁免后才能导出', retryable: true }),
  IMPACT_ANALYSIS_TRANSIENT_FAILURE: Object.freeze({ status: 503, action: '影响分析暂时失败，事件保持待分析，可对失败作业发起重跑', retryable: true }),
});

/** W07：高清交付的业务错误码（R11 / A08）；EXPORT_FAILED 与 INSUFFICIENT_CREDITS 复用 R10 已登记码。 */
export const DELIVERY_ERROR_CATALOG = Object.freeze({
  DELIVERY_SPEC_INVALID: Object.freeze({ status: 422, action: '导出规格需提供正整数 width/height 与合法 format', retryable: true }),
  DELIVERY_NOT_FOUND: Object.freeze({ status: 404, action: '确认 delivery_id 或返回交付列表查询', retryable: false }),
  DELIVERY_NOT_SUCCEEDED: Object.freeze({ status: 409, action: '该交付未成功，不能取件或重新签发凭证；失败交付可重试', retryable: false }),
  DELIVERY_CREDENTIAL_REQUIRED: Object.freeze({ status: 422, action: '取件必须提供一次性交付凭证', retryable: true }),
  DELIVERY_CREDENTIAL_INVALID: Object.freeze({ status: 403, action: '交付凭证不正确，可重新签发；只存哈希、明文不落盘', retryable: true }),
});

/** W07：真实异步 worker 的业务错误码（P0-07 / T17）；LEASE_HELD 与 FENCING_TOKEN_REJECTED 复用 W04 LEDGER 表已登记码。 */
export const WORKER_ERROR_CATALOG = Object.freeze({
  WORKER_JOB_NOT_FOUND: Object.freeze({ status: 404, action: '确认作业 ID 或返回作业列表重新选择', retryable: false }),
  WORKER_JOB_NOT_RERUNNABLE: Object.freeze({ status: 409, action: '只有失败或死信作业可重跑，进行中/已成功作业不可重跑', retryable: false }),
  WORKER_JOB_ALREADY_SUCCEEDED: Object.freeze({ status: 409, action: '该作业已成功，重跑不会重复写结论或重复结算', retryable: false }),
  WORKER_EVENT_NOT_FOUND: Object.freeze({ status: 404, action: '确认事件 ID 或返回事件列表查询', retryable: false }),
  WORKER_EVENT_NOT_PENDING: Object.freeze({ status: 409, action: '只有待处理的影响分析事件可桥接；已结算事件请新建分析请求', retryable: false }),
  WORKER_UNEXPECTED_ERROR: Object.freeze({ status: 502, action: '异步消费异常已落盘为失败作业，原始证据保留，可重跑', retryable: true }),
});

/**
 * W08：P0-05 基础文生图生产链的业务错误码（R07 / R08 基础 / T07）。
 * 与 R10 十三码及 W02–W07 扩展码分表登记，保持 R10 注册表键集合稳定（W01 有断言）。
 * QUOTE_INPUT_MISMATCH / QUOTE_EXPIRED / QUOTE_NOT_FOUND（W04 LEDGER 表）、
 * COST_VALUE_INVALID（W04）、ASSET_*（W05）等复用已登记码，不重复登记。
 */
export const PRODUCTION_ERROR_CATALOG = Object.freeze({
  PRODUCTION_QUOTE_REQUIRED: Object.freeze({ status: 422, action: '提供有效的报价 ID 与完整输入，先获取报价再创建生产作业', retryable: true }),
  PRODUCTION_CONTEXT_SNAPSHOT_REQUIRED: Object.freeze({ status: 422, action: '每个任务必须固化有效商品快照（context_hash），补齐后重新报价', retryable: false }),
  PRODUCTION_SKU_SCOPE_REASON_REQUIRED: Object.freeze({ status: 422, action: 'SPU 级任务 sku_id 为空时须写明原因，例如「SPU 级通用主图，不区分 SKU」', retryable: true }),
  PRODUCTION_WORKSPACE_MISMATCH: Object.freeze({ status: 409, action: '工作空间由服务端按会话裁决，客户端声明不一致，请重新选择空间后提交', retryable: false }),
  PRODUCTION_CAPABILITY_UNAVAILABLE: Object.freeze({ status: 422, action: '该模型能力尚未验证，入口保持不可用；请移除请求或改用 P0 基础文生图，不伪装为普通重生成', retryable: false }),
  PRODUCTION_PROVIDER_NOT_VERIFIED: Object.freeze({ status: 503, action: '真实模型 Provider 尚未完成能力/价格验收，入口保持不可用', retryable: false }),
  PRODUCTION_JOB_NOT_FOUND: Object.freeze({ status: 404, action: '确认生产作业 ID 或返回作业列表重新选择', retryable: false }),
  PRODUCTION_JOB_STATE_INVALID: Object.freeze({ status: 409, action: '当前作业状态不允许该操作，请按冻结绑定→生成→检查→人工确认流程操作', retryable: false }),
  PRODUCTION_ATTEMPT_LIMIT: Object.freeze({ status: 409, action: '已达到有限调用记录上限，禁止无上限模型试验；需新资料请另建任务重新报价', retryable: false }),
  PRODUCTION_GENERATION_REQUIRED: Object.freeze({ status: 409, action: '先完成一次成功的生成调用，再进行规则检查', retryable: true }),
  PRODUCTION_REVIEW_REQUIRED: Object.freeze({ status: 409, action: '须先完成规则检查并持有有效报告，审核不可用转人工确认，不用「无报告」当通过', retryable: true }),
  PRODUCTION_REVIEW_NOT_READY: Object.freeze({ status: 409, action: '硬事实失败不得采用，也不能靠美学高分或人工确认绕过；请纠正依据后重做', retryable: false }),
  PRODUCTION_CONFIRM_REASON_REQUIRED: Object.freeze({ status: 422, action: '人工确认需填写不少于 8 个字的理由并留审计', retryable: true }),
  PRODUCTION_CONFIRM_FORBIDDEN: Object.freeze({ status: 403, action: '人工确认采用仅店主或管理员可操作；编辑人员可起草与生成', retryable: false }),
  PRODUCTION_DECISION_INVALID: Object.freeze({ status: 422, action: '人工确认结论只能是 adopt（采用）或 reject（驳回）', retryable: true }),
  PRODUCTION_OUTPUT_NOT_FOUND: Object.freeze({ status: 404, action: '确认内容版本 ID 或返回内容列表查看', retryable: false }),
  PRODUCTION_OUTPUT_IMMUTABLE: Object.freeze({ status: 409, action: '内容版本不可改写；需要新资料请另建任务重新报价', retryable: false }),
});

/**
 * W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级的业务错误码（R11 / T13 / T15）。
 * 与 R10 十三码及 W02–W08 扩展码分表登记，**不改 ERROR_CATALOG 的 R10 十三码键集合**（W01 有断言）。
 * `PAYMENT_PENDING`（R10 已登记，202）复用不重复登记；V03/V08/B01 未冻结相关的拒绝码
 * 一律标 retryable:false，避免客户端反复重试到真实收款通道。
 */
export const SUBSCRIPTION_ERROR_CATALOG = Object.freeze({
  SUBSCRIPTION_PLAN_KEY_REQUIRED: Object.freeze({ status: 422, action: '提供套餐配置标识后重新提交', retryable: true }),
  SUBSCRIPTION_SANDBOX_PROFILE_INVALID: Object.freeze({ status: 422, action: '沙盒剖面需完整给出金额、币种、周期与双单位权益含量；赠点数量与周期须成对提供', retryable: false }),
  SUBSCRIPTION_PLAN_NOT_FOUND: Object.freeze({ status: 404, action: '确认套餐配置版本 ID 或返回配置列表重新选择', retryable: false }),
  SUBSCRIPTION_PLAN_NOT_FROZEN: Object.freeze({ status: 409, action: 'V03/V08 定价与有效期未冻结，暂不可创建可购买订单；请等待产品与经营确认，不擅自上架猜测套餐', retryable: false }),
  SUBSCRIPTION_ORDER_NOT_FOUND: Object.freeze({ status: 404, action: '确认订单 ID 或返回订单列表重新选择', retryable: false }),
  SUBSCRIPTION_ORDER_STATE_INVALID: Object.freeze({ status: 409, action: '当前订单状态不允许该操作，请按创建→结账→回调核验→结算流程操作', retryable: false }),
  SUBSCRIPTION_PAYMENT_PROVIDER_REQUIRED: Object.freeze({ status: 503, action: '沙盒支付 Provider 未配置，暂不开放结账与核验', retryable: false }),
  SUBSCRIPTION_REAL_PAYMENT_NOT_VERIFIED: Object.freeze({ status: 503, action: '真实收款 Provider 未完成商户资质与独立授权，入口保持不可用', retryable: false }),
  SUBSCRIPTION_NOTIFY_SIGNATURE_INVALID: Object.freeze({ status: 401, action: '支付通知验签或解密失败，不发放权益', retryable: false }),
  SUBSCRIPTION_NOTIFY_ORDER_MISMATCH: Object.freeze({ status: 422, action: '回调商户订单号与本订单不一致，已记录拒绝事件且不发权益', retryable: false }),
  SUBSCRIPTION_NOTIFY_AMOUNT_MISMATCH: Object.freeze({ status: 422, action: '回调金额与订单金额不一致，已记录拒绝事件且不发权益', retryable: false }),
  SUBSCRIPTION_NOTIFY_CURRENCY_MISMATCH: Object.freeze({ status: 422, action: '回调币种与订单币种不一致，已记录拒绝事件且不发权益', retryable: false }),
  SUBSCRIPTION_NOTIFY_CONFIG_MISMATCH: Object.freeze({ status: 422, action: '回调商品配置与订单冻结快照不一致，已记录拒绝事件且不发权益', retryable: false }),
  SUBSCRIPTION_NOTIFY_TENANT_MISMATCH: Object.freeze({ status: 403, action: '回调订单归属与当前空间不一致，工作空间由服务端裁决', retryable: false }),
  SUBSCRIPTION_NOTIFY_TRANSACTION_REQUIRED: Object.freeze({ status: 422, action: '回调缺少交易号，不发放权益；请查询订单状态等待对账', retryable: false }),
  SUBSCRIPTION_TRANSACTION_REUSED: Object.freeze({ status: 409, action: '支付交易号已关联其他订单，不重复发放权益', retryable: false }),
  SUBSCRIPTION_ENTITLEMENT_INVALID: Object.freeze({ status: 422, action: '冻结快照中的权益含量无效，不发放；请核对配置版本', retryable: false }),
  SUBSCRIPTION_ENTITLEMENT_GRANT_FAILED: Object.freeze({ status: 409, action: '权益发放失败，订单保持未结算；请查询订单状态或联系支持', retryable: false }),
  SUBSCRIPTION_RECONCILIATION_NOT_FOUND: Object.freeze({ status: 404, action: '确认对账报告 ID 或返回报告列表重新选择', retryable: false }),
});

/**
 * W10：P0-09 存量迁移演练的业务错误码（04 第 3 节 P0-09 / T17 / T18；03 第 7 节）。
 * 与 R10 十三码及 W02–W09 扩展码分表登记，**不改 ERROR_CATALOG 的 R10 十三码键集合**；
 * `MIGRATION_INCOMPLETE`（R10 已登记 409）复用不重复登记。生产数据/真实收款/未冻结
 * 兑换相关拒绝一律 retryable:false，避免客户端反复重试到未授权通道。
 */
export const MIGRATION_ERROR_CATALOG = Object.freeze({
  MIGRATION_SOURCE_INVALID: Object.freeze({ status: 422, action: '提供结构合法的模拟 legacy 夹具（JSON 对象）后重试', retryable: true }),
  MIGRATION_FIXTURE_INVALID: Object.freeze({ status: 422, action: '夹具文件必须是可解析的 JSON 对象，且不得冒充真实存量数据', retryable: true }),
  MIGRATION_PLAN_MISMATCH: Object.freeze({ status: 409, action: '映射计划与该作业绑定的源快照不一致，请重新生成计划或换用作业 ID', retryable: false }),
  MIGRATION_BATCH_NOT_FOUND: Object.freeze({ status: 404, action: '确认批次 ID（identity / product_asset / content / ledger_order）', retryable: false }),
  MIGRATION_BATCH_NOT_RERUNNABLE: Object.freeze({ status: 409, action: '只有失败批次可重跑；已成功批次不重复写映射', retryable: false }),
  MIGRATION_CHECKPOINT_NOT_FOUND: Object.freeze({ status: 404, action: '先对该批次执行 apply 生成断点，再发起重跑', retryable: false }),
  MIGRATION_JOB_NOT_FOUND: Object.freeze({ status: 404, action: '确认迁移作业 ID 或返回作业列表重新选择', retryable: false }),
  MIGRATION_JOB_STATE_INVALID: Object.freeze({ status: 409, action: '当前作业状态不允许该操作，请按计划→批次→校验→切换顺序执行', retryable: false }),
  MIGRATION_BATCHES_INCOMPLETE: Object.freeze({ status: 409, action: '仍有批次未完成，先按 03 文档 7.2 顺序应用全部批次再校验', retryable: true }),
  MIGRATION_REPORT_NOT_FOUND: Object.freeze({ status: 404, action: '确认对账报告 ID 或返回报告列表重新选择', retryable: false }),
  MIGRATION_REPORT_REQUIRED: Object.freeze({ status: 409, action: '先执行四类对账生成报告，再演练增量切换', retryable: true }),
  MIGRATION_DISCREPANCIES_UNRESOLVED: Object.freeze({ status: 409, action: '对账报告存在未解释差异，差异单列不抹平；先核对文件/引用/余额/权益再切换', retryable: false }),
  MIGRATION_EXCHANGE_RATE_FORBIDDEN: Object.freeze({ status: 409, action: 'V06 未冻结，禁止臆造旧额度兑换比率或清零余额', retryable: false }),
  MIGRATION_PRODUCTION_DIR_FORBIDDEN: Object.freeze({ status: 403, action: '迁移演练只能作用于隔离的 v2-migration-rehearsal 目录，生产数据目录属未授权项', retryable: false }),
  MIGRATION_REAL_DATA_FORBIDDEN: Object.freeze({ status: 403, action: '本地无存量样本，演练只接受构造的模拟 legacy 夹具；生产迁移需 B04 独立上线授权', retryable: false }),
  MIGRATION_CUTOVER_NOT_REHEARSAL: Object.freeze({ status: 403, action: '真实灰度切换与上线开关属未授权项，本包只做隔离演练', retryable: false }),
});

/**
 * V2-W11 / P0-10：前后端贯通切片的错误码分表。
 * R10 十三码键集合保持不动；上线开关启用恒 403（B04 未授权），草稿/事件/会话为贯通表内校验。
 */
export const CONSOLE_ERROR_CATALOG = Object.freeze({
  CONSOLE_ROLLOUT_FORBIDDEN: Object.freeze({ status: 403, action: '真实上线开关/生产监控属 B04 未授权项；已记录审计，当前仅可查看只读未就绪状态', retryable: false }),
  CONSOLE_SESSION_INVALID: Object.freeze({ status: 422, action: '贯通会话需要有效的租户与登录身份，请刷新页面重新建立会话', retryable: true }),
  CONSOLE_SESSION_NOT_FOUND: Object.freeze({ status: 404, action: '会话不存在或不属于当前空间，请刷新页面重新建立贯通会话', retryable: false }),
  CONSOLE_DRAFT_INVALID: Object.freeze({ status: 422, action: '草稿键需为 1–120 字符且值可序列化，请修正后重试', retryable: true }),
  CONSOLE_DRAFT_SENSITIVE: Object.freeze({ status: 422, action: '草稿只保存非敏感界面偏好，不得包含口令/令牌/凭证等字段', retryable: false }),
  CONSOLE_DRAFT_TOO_LARGE: Object.freeze({ status: 413, action: '草稿超过 4 KiB 上限，请精简界面偏好后重试', retryable: false }),
  CONSOLE_DRAFT_NOT_FOUND: Object.freeze({ status: 404, action: '草稿不存在或不属于当前账户，请确认键名', retryable: false }),
  CONSOLE_EVENT_INVALID: Object.freeze({ status: 422, action: '页面事件类型不在白名单内，或缺少租户/登录身份', retryable: true }),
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
  if (Object.hasOwn(LEDGER_ERROR_CATALOG, code)) return LEDGER_ERROR_CATALOG[code];
  if (Object.hasOwn(ASSET_ERROR_CATALOG, code)) return ASSET_ERROR_CATALOG[code];
  if (Object.hasOwn(GUEST_ERROR_CATALOG, code)) return GUEST_ERROR_CATALOG[code];
  if (Object.hasOwn(IMPACT_ERROR_CATALOG, code)) return IMPACT_ERROR_CATALOG[code];
  if (Object.hasOwn(DELIVERY_ERROR_CATALOG, code)) return DELIVERY_ERROR_CATALOG[code];
  if (Object.hasOwn(WORKER_ERROR_CATALOG, code)) return WORKER_ERROR_CATALOG[code];
  if (Object.hasOwn(PRODUCTION_ERROR_CATALOG, code)) return PRODUCTION_ERROR_CATALOG[code];
  if (Object.hasOwn(SUBSCRIPTION_ERROR_CATALOG, code)) return SUBSCRIPTION_ERROR_CATALOG[code];
  if (Object.hasOwn(MIGRATION_ERROR_CATALOG, code)) return MIGRATION_ERROR_CATALOG[code];
  if (Object.hasOwn(CONSOLE_ERROR_CATALOG, code)) return CONSOLE_ERROR_CATALOG[code];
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
