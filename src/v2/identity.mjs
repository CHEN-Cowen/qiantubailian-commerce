/**
 * V2.0 W02：身份、空间与邀请领域规则（PRD R01/R02；验收 T02/T03/T04/T16）。
 *
 * 边界：
 * - 纯函数，不依赖 HTTP 与持久化实现，便于确定性与并发语义测试。
 * - 演示（demo）身份不构成正式 principal；正式链路的 actor_id 必须是真实 account_id。
 * - 邀请凭证明文只在创建响应中出现一次，落盘只存 sha256 哈希；绑定目标邮箱与过期时间。
 * - 不补造历史事实：旧成员记录没有 v2_role 时按 legacy 角色别名裁决，保持兼容。
 * - 店铺邀请「不以拿到链接即入店」：接受时重新校验登录身份、凭证、邀请人权限与席位。
 */
import { createHash, randomBytes } from 'node:crypto';
import { normalizeEmail } from '../auth.mjs';
import { normalizeV2Role, decideV2 } from './role-contract.mjs';

export const WORKSPACE_TYPES = Object.freeze(['personal', 'shop']);
/** 邀请只能授予管理员或编辑人员；店主只能通过转让流程产生（需目标接受）。 */
export const INVITATION_TARGET_ROLES = Object.freeze(['admin', 'editor']);
export const INVITATION_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITATION_MIN_TTL_MS = 60 * 1000;
/** V2 三角色 → 现有四角色兼容值：写 members.role 时用，避免 resolveRole 判 null。 */
export const V2_ROLE_TO_LEGACY = Object.freeze({ shop_owner: 'owner', admin: 'reviewer', editor: 'editor' });

const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;

/**
 * 需要叠加 V2 三角色裁决的既有细粒度 action。
 * 只列与 T04 直接相关、且现有 can() 偏宽的动作；叠加语义是「只收紧、不放宽」，
 * 因此不会让任何历史角色获得原本没有的权限（见 DECISIONS.md D12）。
 * member:manage 不在表内：一次成员变更可能对应「邀请编辑」或「任免管理员」，
 * 目标角色不同、裁决不同，改由 /api/v2/members 端点显式调用 requireV2Operation。
 */
export const SENSITIVE_ACTION_OPERATION = Object.freeze({
  'version:activate': 'publish_and_adopt',
  'billing:manage': 'billing_and_refund',
});

/** 旧 tenant 记录没有 workspace_type 时返回 unknown，不擅自判定为个人或店铺。 */
export function workspaceTypeOf(tenant) {
  if (!tenant || typeof tenant !== 'object') return 'unknown';
  return WORKSPACE_TYPES.includes(tenant.workspace_type) ? tenant.workspace_type : 'unknown';
}

/** 成员记录的 V2 角色：新记录用显式 v2_role，旧记录回落到四角色别名。 */
export function resolveV2Role(member) {
  if (!member || typeof member !== 'object') return null;
  return normalizeV2Role(member.v2_role) ?? normalizeV2Role(member.role);
}

/** session 模式的 principal 恒为 account_id；demo 身份返回 null。 */
export function principalOf(ctx) {
  return ctx && ctx.mode === 'session' && typeof ctx.accountId === 'string' && ctx.accountId
    ? ctx.accountId : null;
}

/** 校验目标 actor_id 是已注册且启用中的账户，返回判定而非抛错（保持纯函数）。 */
export function checkAccountPrincipal(data, actorId) {
  const id = typeof actorId === 'string' ? actorId.trim() : '';
  if (!id) return { ok: false, code: 'PRINCIPAL_NOT_ACCOUNT' };
  const account = data?.accounts?.[id] ?? null;
  if (!account || account.status !== 'active') return { ok: false, code: 'PRINCIPAL_NOT_ACCOUNT' };
  return { ok: true, code: null, account_id: id };
}

export function makeInvitation({
  tenantId, workspaceType, targetEmail, targetRole, invitedBy,
  at = new Date(), ttlMs = INVITATION_DEFAULT_TTL_MS, id = null, token = null,
} = {}) {
  const createdAt = new Date(at).toISOString();
  const plainToken = token ?? randomBytes(24).toString('hex');
  const record = {
    id: id ?? newId('inv'),
    tenant_id: tenantId,
    workspace_type: workspaceType,
    target_email: normalizeEmail(targetEmail),
    target_role: targetRole,
    token_hash: sha256(plainToken),
    status: 'pending',
    invited_by: invitedBy,
    created_at: createdAt,
    expires_at: new Date(new Date(at).getTime() + ttlMs).toISOString(),
    accepted_by: null,
    accepted_at: null,
    member_id: null,
    revoked_at: null,
    revoked_by: null,
  };
  return { record, token: plainToken };
}

export function invitationStatus(invitation, at = new Date()) {
  if (!invitation || typeof invitation !== 'object') return 'not_found';
  if (invitation.status === 'accepted') return 'accepted';
  if (invitation.status === 'revoked') return 'revoked';
  if (new Date(invitation.expires_at).getTime() <= new Date(at).getTime()) return 'expired';
  return 'pending';
}

/** 对外视图：绝不返回 token_hash / 明文凭证。 */
export function invitationView(invitation, at = new Date()) {
  if (!invitation) return null;
  return {
    id: invitation.id,
    tenant_id: invitation.tenant_id,
    target_email: invitation.target_email,
    target_role: invitation.target_role,
    status: invitation.status,
    effective_status: invitationStatus(invitation, at),
    invited_by: invitation.invited_by,
    created_at: invitation.created_at,
    expires_at: invitation.expires_at,
    accepted_by: invitation.accepted_by,
    accepted_at: invitation.accepted_at,
  };
}

/**
 * 创建邀请的服务端裁决。管理员只能邀请编辑人员（不能邀请管理员/店主、不能提升自己），
 * 编辑人员与只读角色一律拒绝；个人空间不开放邀请。
 */
export function validateInvitationCreate({ workspaceType = 'unknown', actorV2Role = null, targetRole = '', targetEmail = '', ttlMs = INVITATION_DEFAULT_TTL_MS } = {}) {
  if (workspaceType !== 'shop') {
    return { ok: false, code: 'WORKSPACE_NOT_SHOP', message: '个人空间只有本人，不开放成员邀请' };
  }
  if (!INVITATION_TARGET_ROLES.includes(targetRole)) {
    return { ok: false, code: 'INVITATION_TARGET_INVALID', message: '邀请目标角色只能是管理员或编辑人员' };
  }
  if (!Number.isInteger(ttlMs) || ttlMs < INVITATION_MIN_TTL_MS) {
    return { ok: false, code: 'INVITATION_TTL_INVALID', message: '邀请有效期不合法' };
  }
  const normalizedEmail = normalizeEmail(targetEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: false, code: 'INVITATION_EMAIL_INVALID', message: '请填写受邀人的有效邮箱' };
  }
  // 邀请管理员＝任免管理员，只有店主有 manage_admins_transfer；邀请编辑＝invite_remove_editor。
  const operation = targetRole === 'admin' ? 'manage_admins_transfer' : 'invite_remove_editor';
  const decision = decideV2(actorV2Role, operation);
  if (!decision.allowed) {
    return { ok: false, code: 'INVITATION_FORBIDDEN', message: '当前角色无权发送该邀请', decision };
  }
  return { ok: true, code: null, message: '', target_email: normalizedEmail, operation };
}

/**
 * 接受邀请：幂等 + 一个邀请只能被一个账户认领 + 接受时重新验权限/席位。
 * 纯函数，返回计划；持久化与会话由调用方在同一事务内完成。
 */
export function planInvitationAccept({
  invitation, account, token = '', inviterV2Role = null, members = [],
  workspaceType = 'unknown', at = new Date(),
} = {}) {
  const status = invitationStatus(invitation, at);
  if (status === 'not_found') return { ok: false, code: 'INVITATION_NOT_FOUND' };
  if (status === 'expired') return { ok: false, code: 'INVITATION_EXPIRED' };
  if (status === 'revoked') return { ok: false, code: 'INVITATION_REVOKED' };
  if (!token || invitation.token_hash !== sha256(token)) {
    return { ok: false, code: 'INVITATION_INVALID_TOKEN' };
  }
  const accountId = principalFromAccount(account);
  if (!accountId) return { ok: false, code: 'UNAUTHENTICATED' };
  // 已接受：同一账户重复请求返回同一结果（幂等），不同账户不得抢认领。
  if (status === 'accepted') {
    if (invitation.accepted_by === accountId) {
      return { ok: true, idempotent: true, member_id: invitation.member_id, member: null, code: null };
    }
    return { ok: false, code: 'INVITATION_CLAIMED' };
  }
  // 绑定目标身份：拿到链接不等于入店，登录账户邮箱必须与邀请一致。
  const accountEmail = normalizeEmail(account.email_normalized ?? account.email ?? '');
  if (accountEmail !== invitation.target_email) {
    return { ok: false, code: 'INVITATION_IDENTITY_MISMATCH' };
  }
  // 接受时重新验权限：邀请人若已被撤权/降级，或空间不再是可邀请的店铺，拒绝入店。
  const revalidated = validateInvitationCreate({
    workspaceType, actorV2Role: inviterV2Role,
    targetRole: invitation.target_role, targetEmail: invitation.target_email,
  });
  if (!revalidated.ok) return { ok: false, code: 'INVITATION_INVITER_REVOKED', cause: revalidated.code };
  // 席位：同一账户不能重复成为成员；已是成员则返回既有记录（幂等）。
  const rows = Array.isArray(members) ? members : [];
  const existing = rows.find(item => item.actor_id === accountId) ?? null;
  if (existing) {
    return { ok: true, idempotent: true, member_id: existing.id, member: null, code: null };
  }
  const timestamp = new Date(at).toISOString();
  const memberId = newId('mbr');
  const member = {
    id: memberId,
    tenant_id: invitation.tenant_id,
    actor_id: accountId,
    account_id: accountId,
    role: V2_ROLE_TO_LEGACY[invitation.target_role] ?? 'editor',
    v2_role: invitation.target_role,
    invitation_id: invitation.id,
    created_by: invitation.invited_by,
    created_at: timestamp,
    updated_at: timestamp,
  };
  return { ok: true, idempotent: false, member, member_id: memberId, code: null };
}

function principalFromAccount(account) {
  if (!account || typeof account !== 'object') return null;
  const id = typeof account.id === 'string' ? account.id : null;
  return id && account.status === 'active' ? id : null;
}

/**
 * V2 成员变更裁决（改角色/移除）。
 * - 任免管理员、转让店主：只有店主；管理员不能提升自己；编辑人员不能管理成员。
 * - 至少一名店主；转让店主必须先由目标接受，不允许直接把别人写成店主。
 */
export function planV2MemberChange({
  members = [], actorV2Role = null, actorAccountId = '', targetActorId = '',
  nextV2Role = null, at = new Date(),
} = {}) {
  const rows = Array.isArray(members) ? members : [];
  const target = rows.find(item => item.actor_id === targetActorId) ?? null;
  const ownerCount = rows.filter(item => resolveV2Role(item) === 'shop_owner').length;
  if (nextV2Role === 'shop_owner') {
    return { ok: false, code: 'TRANSFER_REQUIRES_ACCEPTANCE', message: '转让店主须由目标接受成功后才能撤旧店主权限' };
  }
  if (nextV2Role !== null && !['admin', 'editor'].includes(nextV2Role)) {
    return { ok: false, code: 'MEMBER_ROLE_INVALID' };
  }
  // 「管理员不可提升自己」（PRD R02）是独立规则，必须前置到泛化权限裁决之前，
  // 否则会被 MEMBER_MANAGE_FORBIDDEN 笼统盖住，用户拿不到精确的下一步。
  // 非店主一律不能变更自己的成员角色（含把已是的角色再确认一遍），由店主操作。
  const targetV2 = target ? resolveV2Role(target) : null;
  if (actorV2Role && actorV2Role !== 'shop_owner'
      && actorAccountId && actorAccountId === targetActorId
      && nextV2Role !== null) {
    return { ok: false, code: 'MEMBER_SELF_ELEVATION', message: '管理员不能提升自己或变更自己的角色，请由店主操作' };
  }
  const elevated = nextV2Role === 'admin' || (targetV2 !== 'editor' && targetV2 !== null);
  const operation = elevated ? 'manage_admins_transfer' : 'invite_remove_editor';
  const decision = decideV2(actorV2Role, operation);
  if (!decision.allowed) {
    return { ok: false, code: 'MEMBER_MANAGE_FORBIDDEN', message: '当前角色无权变更该成员', decision };
  }
  if (nextV2Role === null && targetV2 === 'shop_owner' && ownerCount <= 1) {
    return { ok: false, code: 'MEMBER_LAST_OWNER', message: '空间必须至少保留一名店主' };
  }
  const memberId = target?.id ?? newId('mbr');
  return {
    ok: true, code: null, message: '', operation,
    action: target ? (nextV2Role === null ? 'remove' : 'update') : 'add',
    member_id: memberId,
    role: nextV2Role === null ? null : (V2_ROLE_TO_LEGACY[nextV2Role] ?? 'editor'),
    v2_role: nextV2Role,
    updated_at: new Date(at).toISOString(),
  };
}

/**
 * 撤权后即时撤销该成员在该空间的全部有效会话（T16）。
 * 直接修改传入的 data（调用方在 store.mutate 事务内执行），返回被撤销数量。
 */
export function revokeSessionsForMember(data, tenantId, accountId, at = new Date()) {
  let count = 0;
  const timestamp = new Date(at).toISOString();
  for (const session of Object.values(data?.sessions ?? {})) {
    if (session.tenant_id !== tenantId || session.account_id !== accountId) continue;
    if (session.revoked_at) continue;
    session.revoked_at = timestamp;
    count += 1;
  }
  return count;
}

/** 供 requireAction 叠加层使用：把既有 action 映射为 V2 操作（无映射返回 null）。 */
export function v2OperationForAction(action) {
  return SENSITIVE_ACTION_OPERATION[action] ?? null;
}

// ---------- W14 / W02-R2：店主转让完整流程 ----------
// PRD R02：「至少一名店主，转让需目标接受成功后再撤旧店主权限。」
// 边界：转让只改变两名成员的角色（目标升店主、原店主降管理员），不删除成员、不改写店铺资产与任务归属；
// 一次只允许一个 pending 转让；目标必须是本空间既有成员（admin/editor），店外账户须先经邀请入店；
// 接受由目标账户本人以「会话 + 一次性凭证」完成，原店主降级后店主专属权限按请求实时失效（不缓存角色）。

export const OWNER_TRANSFER_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const OWNER_TRANSFER_MIN_TTL_MS = 60 * 1000;
/** 原店主转让后降为管理员：撤销店主专属权限，但保留成员身份与店铺访问（不臆造移除）。 */
export const OWNER_TRANSFER_DEMOTED_ROLE = 'admin';

export function makeOwnerTransfer({
  tenantId, fromAccount, toAccount, at = new Date(),
  ttlMs = OWNER_TRANSFER_DEFAULT_TTL_MS, id = null, token = null,
} = {}) {
  const createdAt = new Date(at).toISOString();
  const plainToken = token ?? randomBytes(24).toString('hex');
  const record = {
    id: id ?? newId('otr'),
    tenant_id: tenantId,
    from_account: fromAccount,
    to_account: toAccount,
    token_hash: sha256(plainToken),
    status: 'pending',
    created_at: createdAt,
    expires_at: new Date(new Date(at).getTime() + ttlMs).toISOString(),
    accepted_at: null,
    rejected_at: null,
    revoked_at: null,
    demoted_role: OWNER_TRANSFER_DEMOTED_ROLE,
    history: [{ event: 'created', at: createdAt, by: fromAccount }],
  };
  return { record, token: plainToken };
}

export function ownerTransferStatus(transfer, at = new Date()) {
  if (!transfer || typeof transfer !== 'object') return 'not_found';
  if (transfer.status === 'accepted') return 'accepted';
  if (transfer.status === 'rejected') return 'rejected';
  if (transfer.status === 'revoked') return 'revoked';
  if (new Date(transfer.expires_at).getTime() <= new Date(at).getTime()) return 'expired';
  return 'pending';
}

/**
 * 对外视图：绝不返回 token_hash / 明文凭证。
 * W17：附既有 append-only 事件链供成员页只读时间线展示；白名单仅透出 event/at/by 三键，
 * 即使落盘 history 元素未来被塞入其它字段也不会外泄。未知 event 原样透出，不编造、不补全。
 */
export function ownerTransferView(transfer, at = new Date()) {
  if (!transfer) return null;
  const history = (Array.isArray(transfer.history) ? transfer.history : []).map(entry => ({
    event: entry?.event ?? null,
    at: entry?.at ?? null,
    by: entry?.by ?? null,
  }));
  return {
    id: transfer.id,
    tenant_id: transfer.tenant_id,
    from_account: transfer.from_account,
    to_account: transfer.to_account,
    status: transfer.status,
    effective_status: ownerTransferStatus(transfer, at),
    demoted_role: transfer.demoted_role ?? OWNER_TRANSFER_DEMOTED_ROLE,
    created_at: transfer.created_at,
    expires_at: transfer.expires_at,
    accepted_at: transfer.accepted_at,
    rejected_at: transfer.rejected_at,
    revoked_at: transfer.revoked_at,
    history,
  };
}

/**
 * 发起转让裁决（纯函数）。
 * - 只有店铺空间、只有店主（manage_admins_transfer）可发起；
 * - 目标必须是本空间既有 admin/editor 成员，且不能是自己；
 * - 同一空间同时只允许一个 pending 转让，避免两个转让分别接受后店主归属混乱。
 */
export function planOwnerTransferStart({
  workspaceType = 'unknown', actorV2Role = null, actorAccountId = '',
  targetAccountId = '', members = [], pendingTransfer = null, at = new Date(),
} = {}) {
  if (workspaceType !== 'shop') {
    return { ok: false, code: 'WORKSPACE_NOT_SHOP', message: '个人空间只有本人，无店主转让语义' };
  }
  const decision = decideV2(actorV2Role, 'manage_admins_transfer');
  if (!decision.allowed) {
    return { ok: false, code: 'MEMBER_MANAGE_FORBIDDEN', message: '只有店主可以发起店主转让', decision };
  }
  const rows = Array.isArray(members) ? members : [];
  const from = rows.find(item => item.actor_id === actorAccountId) ?? null;
  if (!from || resolveV2Role(from) !== 'shop_owner') {
    return { ok: false, code: 'MEMBER_MANAGE_FORBIDDEN', message: '当前账户不是该空间店主' };
  }
  if (!targetAccountId) {
    return { ok: false, code: 'TRANSFER_TARGET_NOT_MEMBER', message: '请选择要转让给的店铺成员' };
  }
  if (targetAccountId === actorAccountId) {
    return { ok: false, code: 'TRANSFER_SELF_FORBIDDEN', message: '不能把店主转让给自己' };
  }
  const target = rows.find(item => item.actor_id === targetAccountId) ?? null;
  if (!target || !['admin', 'editor'].includes(resolveV2Role(target))) {
    return { ok: false, code: 'TRANSFER_TARGET_NOT_MEMBER', message: '目标账户不是本空间成员，请先邀请其加入店铺' };
  }
  if (pendingTransfer) {
    return { ok: false, code: 'TRANSFER_ALREADY_PENDING', message: '已有待接受的店主转让，请先撤销或等待处理' };
  }
  return {
    ok: true, code: null, message: '',
    from_account: actorAccountId, target_account: targetAccountId,
    from_member_id: from.id, target_member_id: target.id,
    at: new Date(at).toISOString(),
  };
}

/**
 * 接受转让裁决（纯函数）。
 * 校验顺序：存在 → 登录 → 凭证 → 身份 → 状态 → 发起人/目标仍有效。
 * 已接受（或目标已是店主）时同账户重复请求幂等返回；角色变更由调用方在同一事务内落盘。
 */
export function planOwnerTransferAccept({ transfer = null, account = null, token = '', members = [], at = new Date() } = {}) {
  const status = ownerTransferStatus(transfer, at);
  if (status === 'not_found') return { ok: false, code: 'TRANSFER_NOT_FOUND' };
  const accountId = principalFromAccount(account);
  if (!accountId) return { ok: false, code: 'UNAUTHENTICATED' };
  if (!token || transfer.token_hash !== sha256(token)) {
    return { ok: false, code: 'TRANSFER_INVALID_TOKEN', message: '转让凭证无效或缺失' };
  }
  if (accountId !== transfer.to_account) {
    return { ok: false, code: 'TRANSFER_IDENTITY_MISMATCH', message: '只有被转让的目标账户本人可以接受' };
  }
  if (status === 'expired') return { ok: false, code: 'TRANSFER_EXPIRED', message: '转让已过期，请由店主重新发起' };
  if (status === 'rejected') return { ok: false, code: 'TRANSFER_REJECTED', message: '该转让已被拒绝' };
  if (status === 'revoked') return { ok: false, code: 'TRANSFER_REVOKED', message: '该转让已被店主撤销' };
  if (status === 'accepted') {
    return {
      ok: true, idempotent: true, code: null, tenant_id: transfer.tenant_id,
      from_account: transfer.from_account, to_account: transfer.to_account,
    };
  }
  const rows = Array.isArray(members) ? members : [];
  const from = rows.find(item => item.actor_id === transfer.from_account) ?? null;
  const target = rows.find(item => item.actor_id === transfer.to_account) ?? null;
  if (!from || resolveV2Role(from) !== 'shop_owner') {
    return { ok: false, code: 'TRANSFER_STALE', message: '发起人已不是店主，转让已失效' };
  }
  if (!target) {
    return { ok: false, code: 'TRANSFER_STALE', message: '目标账户已不是本空间成员' };
  }
  if (resolveV2Role(target) === 'shop_owner') {
    // 目标已是店主（例如另一条路径先行完成）：不重复降级，按幂等处理。
    return {
      ok: true, idempotent: true, code: null, tenant_id: transfer.tenant_id,
      from_account: transfer.from_account, to_account: transfer.to_account,
    };
  }
  return {
    ok: true, idempotent: false, code: null,
    tenant_id: transfer.tenant_id,
    from_account: transfer.from_account, to_account: transfer.to_account,
    from_member_id: from.id, target_member_id: target.id,
    at: new Date(at).toISOString(),
  };
}

/** 目标拒绝转让（纯函数）。幂等：已拒绝重复请求返回同一结果。 */
export function planOwnerTransferReject({ transfer = null, account = null, at = new Date() } = {}) {
  const status = ownerTransferStatus(transfer, at);
  if (status === 'not_found') return { ok: false, code: 'TRANSFER_NOT_FOUND' };
  const accountId = principalFromAccount(account);
  if (!accountId) return { ok: false, code: 'UNAUTHENTICATED' };
  if (accountId !== transfer.to_account) {
    return { ok: false, code: 'TRANSFER_IDENTITY_MISMATCH', message: '只有被转让的目标账户本人可以拒绝' };
  }
  if (status === 'accepted') return { ok: false, code: 'TRANSFER_NOT_PENDING', message: '转让已被接受，不能拒绝' };
  if (status === 'rejected') return { ok: true, idempotent: true, code: null };
  if (status === 'revoked') return { ok: false, code: 'TRANSFER_REVOKED', message: '该转让已被店主撤销' };
  if (status === 'expired') return { ok: false, code: 'TRANSFER_EXPIRED', message: '转让已过期' };
  return { ok: true, idempotent: false, code: null, at: new Date(at).toISOString() };
}

/** 店主撤销自己发起的转让（纯函数）。仅发起人本人且仍是店主可撤销。 */
export function planOwnerTransferRevoke({ transfer = null, actorV2Role = null, actorAccountId = '', at = new Date() } = {}) {
  const status = ownerTransferStatus(transfer, at);
  if (status === 'not_found') return { ok: false, code: 'TRANSFER_NOT_FOUND' };
  const decision = decideV2(actorV2Role, 'manage_admins_transfer');
  if (!decision.allowed) {
    return { ok: false, code: 'MEMBER_MANAGE_FORBIDDEN', message: '只有店主可以撤销店主转让', decision };
  }
  if (transfer.from_account !== actorAccountId) {
    return { ok: false, code: 'MEMBER_MANAGE_FORBIDDEN', message: '只有发起转让的店主可以撤销' };
  }
  if (status === 'accepted') return { ok: false, code: 'TRANSFER_NOT_PENDING', message: '转让已被接受，不能撤销' };
  if (status === 'revoked') return { ok: true, idempotent: true, code: null };
  if (status === 'rejected') return { ok: false, code: 'TRANSFER_REJECTED', message: '该转让已被目标拒绝' };
  if (status === 'expired') return { ok: false, code: 'TRANSFER_EXPIRED', message: '转让已过期' };
  return { ok: true, idempotent: false, code: null, at: new Date(at).toISOString() };
}
