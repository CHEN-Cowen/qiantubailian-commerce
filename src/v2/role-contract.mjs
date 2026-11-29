/**
 * V2.0 W01：服务端三角色权限矩阵（PRD R02）。
 *
 * 边界：
 * - 这是服务端裁决依据，前端隐藏按钮不能替代鉴权；越权资源统一不透露存在性。
 * - 现有项目已有 owner/editor/reviewer/viewer 四角色（src/m11.mjs）。本模块不改写
 *   既有 PERMISSIONS，先建立 V2 权威矩阵与别名映射；接入 requireAction 属于 W02，
 *   与邀请流程和 principal 统一一起做（见 DECISIONS.md X02）。
 * - 'submit_review' / 'draft' / 'granted_by_owner' / 'default_no' 都不是「允许」，
 *   调用方必须按 mode 走对应流程，不能当成 true。
 */
export const V2_ROLES = Object.freeze(['shop_owner', 'admin', 'editor']);

/** 现有角色 → V2 角色。viewer 是历史兼容的只读角色，不在三角色内。 */
export const ROLE_ALIASES = Object.freeze({
  owner: 'shop_owner',
  reviewer: 'admin',
  editor: 'editor',
  viewer: 'viewer',
  shop_owner: 'shop_owner',
  admin: 'admin',
});

export const V2_OPERATIONS = Object.freeze([
  'view_assets',
  'draft_and_produce',
  'publish_and_adopt',
  'create_update_batch',
  'confirm_batch_budget',
  'download_authorized',
  'invite_remove_editor',
  'manage_admins_transfer',
  'billing_and_refund',
  'archive_assets',
  'dissolve_and_delete',
]);

export const V2_OPERATION_LABELS = Object.freeze({
  view_assets: '查看店铺商品/素材/内容',
  draft_and_produce: '起草商品、上传、生成、局部编辑',
  publish_and_adopt: '发布/恢复商品版本、正式采用内容',
  create_update_batch: '创建更新批次',
  confirm_batch_budget: '确认批次预算',
  download_authorized: '下载已有授权文件',
  invite_remove_editor: '邀请/移除编辑人员',
  manage_admins_transfer: '任免管理员、转让店主',
  billing_and_refund: '订阅、购包、退款申请、完整账务',
  archive_assets: '归档商品/资产',
  dissolve_and_delete: '注销店铺、永久删除/跨空间转移',
});

const A = true;
const N = false;

/**
 * R02 权限矩阵。除 true 外的值都是「有条件」，调用方不得当成直接允许：
 * submit_review=只能提交审核；draft=只能起草；granted_by_owner=需店主授予预算；
 * default_no=默认不开放（未冻结前不擅自扩大权限）。
 */
export const V2_PERMISSIONS = Object.freeze({
  shop_owner: Object.freeze({
    view_assets: A, draft_and_produce: A, publish_and_adopt: A, create_update_batch: A,
    confirm_batch_budget: A, download_authorized: A, invite_remove_editor: A,
    manage_admins_transfer: A, billing_and_refund: A, archive_assets: A, dissolve_and_delete: A,
  }),
  admin: Object.freeze({
    view_assets: A, draft_and_produce: A, publish_and_adopt: A, create_update_batch: A,
    confirm_batch_budget: 'granted_by_owner', download_authorized: A, invite_remove_editor: A,
    manage_admins_transfer: N, billing_and_refund: 'default_no', archive_assets: A, dissolve_and_delete: N,
  }),
  editor: Object.freeze({
    view_assets: A, draft_and_produce: A, publish_and_adopt: 'submit_review',
    create_update_batch: 'draft', confirm_batch_budget: N, download_authorized: A,
    invite_remove_editor: N, manage_admins_transfer: N, billing_and_refund: N,
    archive_assets: N, dissolve_and_delete: N,
  }),
  // 历史 viewer 的兼容降级：只读，不获得任何写权限。
  viewer: Object.freeze({
    view_assets: A, draft_and_produce: N, publish_and_adopt: N, create_update_batch: N,
    confirm_batch_budget: N, download_authorized: A, invite_remove_editor: N,
    manage_admins_transfer: N, billing_and_refund: N, archive_assets: N, dissolve_and_delete: N,
  }),
});

export function normalizeV2Role(role) {
  if (typeof role !== 'string' || !role) return null;
  return Object.hasOwn(ROLE_ALIASES, role) ? ROLE_ALIASES[role] : null;
}

const MODE_REASON = Object.freeze({
  submit_review: 'REQUIRES_REVIEW',
  draft: 'DRAFT_ONLY',
  granted_by_owner: 'REQUIRES_BUDGET_GRANT',
  default_no: 'NOT_GRANTED_BY_DEFAULT',
});

/**
 * 服务端权限判定。返回 { allowed, mode, role, operation, reason }。
 * allowed 仅在 mode === true 时为 true；未知角色/未知操作一律拒绝（不默认放行）。
 */
export function decideV2(role, operation) {
  const normalized = normalizeV2Role(role);
  if (!normalized) return { allowed: false, mode: null, role: normalized, operation, reason: 'UNKNOWN_ROLE' };
  if (!V2_OPERATIONS.includes(operation)) {
    return { allowed: false, mode: null, role: normalized, operation, reason: 'UNKNOWN_OPERATION' };
  }
  const matrix = V2_PERMISSIONS[normalized];
  if (!matrix) return { allowed: false, mode: null, role: normalized, operation, reason: 'UNKNOWN_ROLE' };
  const mode = matrix[operation];
  return {
    allowed: mode === true,
    mode,
    role: normalized,
    operation,
    reason: mode === true ? 'ALLOWED' : (MODE_REASON[mode] ?? 'FORBIDDEN'),
  };
}

export function v2RoleMatrix() {
  const result = {};
  for (const role of [...V2_ROLES, 'viewer']) {
    result[role] = {};
    for (const operation of V2_OPERATIONS) result[role][operation] = decideV2(role, operation).mode;
  }
  return result;
}
