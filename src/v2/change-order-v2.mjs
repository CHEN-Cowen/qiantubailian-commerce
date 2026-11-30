/**
 * V2.0 W03：商品变更单四态、检查裁决、发布乐观锁与恢复（PRD R04 / C04）。
 *
 * 纯函数、无 IO。状态机与「检查结论」分离：AI 检查不可用/失败时绝不显示通过，
 * 有理由的人工检查只能把单推进到 pending_confirmation，**不自动发布**。
 * 发布与影响分析事件分离：事件为 pending 不改变版本已发布的事实。
 */
import { diffSpuFields } from './spu-sku.mjs';

export const CHANGE_ORDER_STATES = Object.freeze([
  'draft', 'checking', 'pending_confirmation', 'published', 'cancelled',
]);
export const CHANGE_ORDER_EVENTS = Object.freeze([
  'submit_check', 'check_complete', 'reject', 'cancel', 'publish',
]);
export const AI_CHECK_STATUSES = Object.freeze(['passed', 'unavailable', 'failed']);
export const MANUAL_REVIEW_ROLES = Object.freeze(['shop_owner', 'admin']);
export const MANUAL_REVIEW_MIN_REASON = 8;

const TRANSITIONS = Object.freeze({
  draft: Object.freeze({ submit_check: 'checking', cancel: 'cancelled' }),
  checking: Object.freeze({ check_complete: 'pending_confirmation', reject: 'draft', cancel: 'cancelled' }),
  pending_confirmation: Object.freeze({ publish: 'published', reject: 'draft', cancel: 'cancelled' }),
  published: Object.freeze({}),
  cancelled: Object.freeze({}),
});

export function canTransition(state, event) {
  if (!CHANGE_ORDER_STATES.includes(state) || !CHANGE_ORDER_EVENTS.includes(event)) {
    return { ok: false, code: 'CHANGE_ORDER_STATE_INVALID', state, event };
  }
  const next = TRANSITIONS[state][event];
  return next ? { ok: true, next } : { ok: false, code: 'CHANGE_ORDER_STATE_INVALID', state, event };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 检查裁决（PRD R04「AI 检查不可用时不得显示通过；管理员可选有理由的人工检查，不自动发布」）。
 * - status=passed 必须携带 report_ref（真实检查报告引用），否则拒绝，防止客户端自报通过。
 * - unavailable/failed：display 恒为 'not_passed'，必须有店主/管理员的有理由人工复核。
 * - 任何路径都只把单推进到 pending_confirmation；发布是独立动作。
 */
export function evaluateCheck({ aiCheck, manualReview, actorV2Role }) {
  const status = isPlainObject(aiCheck) ? aiCheck.status : 'unavailable';
  if (!AI_CHECK_STATUSES.includes(status)) {
    return { ok: false, code: 'AI_CHECK_STATUS_INVALID', status };
  }
  if (status === 'passed' && !(typeof aiCheck.report_ref === 'string' && aiCheck.report_ref.trim())) {
    return { ok: false, code: 'AI_CHECK_EVIDENCE_REQUIRED', note: '通过结论必须附检查报告引用，不能自行宣称通过' };
  }
  const aiPatch = {
    status,
    report_ref: status === 'passed' ? aiCheck.report_ref.trim() : null,
    display: status === 'passed' ? 'passed' : 'not_passed',
  };
  if (status === 'passed') {
    return {
      ok: true, mode: 'ai',
      patch: { ai_check: aiPatch, manual_check: null, check_state: 'approved_ai' },
    };
  }
  if (!isPlainObject(manualReview) || manualReview.decision !== 'approve') {
    return { ok: false, code: 'MANUAL_REVIEW_REQUIRED', ai_status: status };
  }
  const reason = String(manualReview.reason ?? '').trim();
  if (reason.length < MANUAL_REVIEW_MIN_REASON) {
    return { ok: false, code: 'MANUAL_REVIEW_REASON_REQUIRED', ai_status: status };
  }
  if (!MANUAL_REVIEW_ROLES.includes(actorV2Role)) {
    return { ok: false, code: 'MANUAL_REVIEW_FORBIDDEN', ai_status: status };
  }
  return {
    ok: true, mode: 'manual',
    patch: {
      ai_check: { ...aiPatch, note: 'AI 检查不可用或失败，未显示通过' },
      manual_check: { reason, decision: 'approve', reviewer_role: actorV2Role, at: null },
      check_state: 'approved_manual',
    },
  };
}

/**
 * 发布计划（乐观锁）。基准版本变化时不覆盖别人更新，返回字段级差异供重新合并。
 * currentSpuFields 是当前 head 的完整 SPU 字段集。
 */
export function planPublish({ order, currentHead, currentSpuFields }) {
  if (!order || !CHANGE_ORDER_STATES.includes(order.state)) {
    return { ok: false, code: 'CHANGE_ORDER_STATE_INVALID', state: order?.state ?? null };
  }
  if (order.state !== 'pending_confirmation') {
    return { ok: false, code: 'CHANGE_ORDER_STATE_INVALID', state: order.state };
  }
  if (order.check_state !== 'approved_ai' && order.check_state !== 'approved_manual') {
    return { ok: false, code: 'CHECK_NOT_APPROVED', check_state: order.check_state ?? null };
  }
  if (order.base_version !== currentHead) {
    return {
      ok: false,
      code: 'VERSION_CONFLICT',
      current_version: currentHead,
      expected_version: order.base_version,
      diff: diffSpuFields(order.spu_fields_at_base ?? {}, currentSpuFields),
      note: '基准版本已变化，请查看差异并重新合并、检查、确认后再发布',
    };
  }
  return { ok: true, next_version: currentHead + 1 };
}

/**
 * 恢复计划：把选定旧版本的 SPU 字段与 SKU 覆盖作为**新变更单草稿**的内容，
 * base_version 取当前 head。不删除中间历史、不倒改时间、不改变历史任务绑定。
 * 新版本 ID 在后续发布时生成，必然不同于旧版本 ID。
 */
export function planRestore({ version, currentHead }) {
  if (!version || typeof version.version !== 'number') {
    return { ok: false, code: 'RESTORE_VERSION_NOT_FOUND' };
  }
  if (version.archived_at) {
    return { ok: false, code: 'RESTORE_VERSION_ARCHIVED', note: '归档版本需先解除归档' };
  }
  const skuOverrides = (version.sku_snapshots ?? []).map(snapshot => ({
    sku_code: snapshot.sku_code,
    sku_only: snapshot.sku_only ?? {},
    fields: snapshot.fields ?? {},
  }));
  return {
    ok: true,
    draft: {
      kind: 'restore',
      base_version: currentHead,
      spu_fields: version.spu_snapshot?.fields ?? {},
      sku_overrides: skuOverrides,
      restored_from: { published_version_id: version.id, version: version.version },
      note: '恢复生成新变更单；重新检查、确认后发布为新版本',
    },
  };
}

/** 归档 = 软删除标记；有依赖的版本禁止物理删除。 */
export function planArchive({ version, dependents = [] }) {
  if (!version) return { ok: false, code: 'RESTORE_VERSION_NOT_FOUND' };
  if (version.archived_at) return { ok: false, code: 'VERSION_ALREADY_ARCHIVED' };
  if (dependents.length > 0) {
    return { ok: false, code: 'VERSION_HAS_DEPENDENTS', dependents: dependents.length };
  }
  return { ok: true, patch: { soft_delete: true } };
}

/**
 * 解除归档（W13 / W03-R4，PRD R04「归档使用软删除」的反向动作）。
 * 只清软删除标记，不删除记录、不倒改历史；解除后该版本可再次被 restore。
 * 与 archive 对称：未归档版本再次解除返回明确错误，不静默成功。
 */
export function planUnarchive({ version }) {
  if (!version) return { ok: false, code: 'RESTORE_VERSION_NOT_FOUND' };
  if (!version.archived_at) return { ok: false, code: 'VERSION_NOT_ARCHIVED' };
  return {
    ok: true,
    patch: { archived_at: null, archived_by: null, archived_reason: null },
  };
}

/** 变更单对外视图：不输出内部大字段，避免把草稿缓存当正式内容。 */
export function presentChangeOrder(order) {
  if (!order) return null;
  return {
    id: order.id,
    tenant_id: order.tenant_id,
    project_id: order.project_id,
    kind: order.kind ?? 'change',
    state: order.state,
    base_version: order.base_version,
    check_state: order.check_state ?? null,
    ai_check: order.ai_check ?? null,
    manual_check: order.manual_check ?? null,
    field_diff: order.field_diff ?? [],
    asset_changes: order.asset_changes ?? [],
    affected_skus: order.affected_skus ?? [],
    check_items: order.check_items ?? [],
    restored_from: order.restored_from ?? null,
    restored_inherit: order.restored_inherit ?? [],
    submitted_by: order.submitted_by ?? null,
    approved_by: order.approved_by ?? null,
    published_version_id: order.published_version_id ?? null,
    reject_reason: order.reject_reason ?? null,
    created_by: order.created_by,
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}
