/**
 * V2.0 W07：高清交付（PRD R11 / A08；04 文档 P0-07「下载交付」、T14；03 文档 4.4 / export_deliveries）。
 *
 * 与 legacy `src/jobs.mjs` exports 的关系（DECISIONS D37 待登记）：
 * - legacy exports 是固定 download_url、无权益/无凭证/无预留结算，**不改写**它（M08/e02 回归依据）。
 * - 本模块新建独立 `v2_export_deliveries` 表 + 复用 W04 双单位账本的 `hd_download` 单位
 *   （appendV2Entry 的 reserve/capture/release），不碰 legacy credits.mjs / exports 表。
 * - W04 `quote-v2.mjs:76` 注释明确把「同版本同规格重复不重扣」留给交付层，本模块正是该交付层。
 *
 * R11 / A08 业务不变量：
 * 1. 顺序：先检查权限（API 层）与当前内容有效性（assertExportable）→ 预留高清权益 → 生成/校验文件
 *    → 发放可重取交付凭证 → 最后结算。影响分析确认冲突的旧图不允许作为当前商品内容导出。
 * 2. 相同内容版本 + 相同规格再次获取**不重复扣**（幂等重取，charged=false）；新版本/新规格需重新确认。
 * 3. 响应丢失可按 delivery_id 或幂等键查询 / 重新签发凭证；明文凭证一次性返回，只存哈希。
 * 4. **导出失败不消耗高清权益**（EXPORT_FAILED）：reserve 已发生则 release 回款，consumed 不增，可重试。
 * 5. 金额为内部演示点数/次数（testing:true），非真实货币；文件为确定性哈希引用，未接真实对象存储/CDN。
 *
 * 事务边界：所有动作在调用方传入的 draft 上完成，包在单个 store.mutate 里。
 * 领域函数返回 `{ok:false,code}`（API 层 v2Guard 抛错回滚）或 `{ok:true,...}`；
 * **导出失败是正常业务结果**（`ok:true` + `failed:true`），因为它必须落盘 failed 记录并释放预留，
 * 不能靠抛错回滚把已发生的 reserve 变成悬挂；API 层在 mutate 之外再抛 EXPORT_FAILED 错误体。
 */
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { appendV2Entry, stableHash } from './ledger-v2.mjs';
import { assertExportable, presentContent } from './impact-analysis.mjs';

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const asText = value => (typeof value === 'string' ? value.trim() : '');

const HD_UNIT = 'hd_download';
const HD_AMOUNT = 1;

function ensureTable(data) {
  if (!data.v2_export_deliveries) data.v2_export_deliveries = {};
}

/** 规范化导出规格；只保留影响「同规格」判定的字段，顺序固定。 */
export function normalizeSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, code: 'DELIVERY_SPEC_INVALID' };
  }
  const width = Number.isInteger(spec.width) && spec.width > 0 ? spec.width : null;
  const height = Number.isInteger(spec.height) && spec.height > 0 ? spec.height : null;
  const format = asText(spec.format) || 'png';
  if (width === null || height === null) return { ok: false, code: 'DELIVERY_SPEC_INVALID' };
  return { ok: true, spec: { width, height, format }, spec_hash: stableHash({ width, height, format }) };
}

/** 交付凭证明文一次性返回、只存哈希；重取会重新签发并作废旧 token。 */
function newCredential() {
  const token = randomBytes(24).toString('hex');
  return { token, credential_hash: sha256(token) };
}

function findDelivery(data, tenantId, deliveryId) {
  const row = data.v2_export_deliveries?.[deliveryId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}

/** 同租户 + 内容版本 + 规格 已成功交付的记录（幂等重取依据）。 */
function findSucceeded(data, tenantId, contentVersionId, specHash) {
  return Object.values(data.v2_export_deliveries ?? {})
    .find(row => row.tenant_id === tenantId && row.status === 'succeeded'
      && row.content_version_id === contentVersionId && row.spec_hash === specHash) ?? null;
}

function findByIdempotencyKey(data, tenantId, key) {
  if (!key) return null;
  return Object.values(data.v2_export_deliveries ?? {})
    .find(row => row.tenant_id === tenantId && row.idempotency_key === key) ?? null;
}

export function presentDelivery(row) {
  if (!row) return null;
  return {
    delivery_id: row.id, tenant_id: row.tenant_id,
    content_version_id: row.content_version_id,
    spec: { ...row.spec }, spec_hash: row.spec_hash,
    status: row.status, captured: row.captured, consumed_hd: row.consumed_hd,
    file_hash: row.file_hash, file_ref: row.file_ref,
    credential_hash: row.credential_hash,
    credential_reissued: row.credential_reissued,
    idempotency_key: row.idempotency_key,
    reservation_key: row.reservation_key, capture_key: row.capture_key, release_key: row.release_key,
    export_error: row.export_error, testing: true,
    retryable: row.status === 'failed',
    created_at: row.created_at, created_by: row.created_by, settled_at: row.settled_at,
    note: '文件为确定性哈希引用（testing:true），未接真实对象存储/CDN；高清次数为内部演示权益。',
  };
}

/**
 * 创建/重取一次高清交付。返回 `{ok:true, delivery, charged, idempotent, credential?, failed?}`。
 * - `charged:true` 表示本次真正 capture 了 1 次高清权益；重取/重放恒 false。
 * - `failed:true` 表示生成/校验失败（EXPORT_FAILED），已 release 回款、consumed 不增，可重试。
 * - 前置校验失败返回 `{ok:false,code}`，由 API 抛错整体回滚，不产生半笔预留。
 */
export function createDelivery(data, {
  tenantId, contentVersionId, spec, idempotencyKey = null,
  actorId = 'system', at = new Date(),
  // 故障注入（testing）：让文件生成/校验失败，验证「导出失败不扣高清」。
  failGeneration = false, fileHashOverride = null,
} = {}) {
  ensureTable(data);
  const cvId = asText(contentVersionId);
  if (!cvId) return { ok: false, code: 'IMPACT_CONTENT_NOT_FOUND' };
  const normalized = normalizeSpec(spec);
  if (!normalized.ok) return normalized;
  const specHash = normalized.spec_hash;

  // 1) 幂等优先于一切：同幂等键重放 / 同内容版本+规格已成功交付 → 重新签发凭证，不重复扣。
  const replay = findByIdempotencyKey(data, tenantId, idempotencyKey)
    ?? findSucceeded(data, tenantId, cvId, specHash);
  if (replay && replay.status === 'succeeded') {
    const credential = newCredential();
    replay.credential_hash = credential.credential_hash;
    replay.credential_reissued += 1;
    return {
      ok: true, delivery: presentDelivery(replay), credential: credential.token,
      charged: false, idempotent: true,
      note: '相同内容版本/规格或幂等键重放：重新签发可重取凭证，不重复扣高清权益',
    };
  }

  // 2) 内容有效性闸口（R06 事实冲突阻断 / R11 影响分析确认冲突旧图不得作为当前内容导出）。
  const gate = assertExportable(data, { tenantId, contentVersionId: cvId });
  if (!gate.ok) return gate;

  const deliveryId = newId('ved');
  const reservationKey = `delivery:reserve:${deliveryId}`;
  const captureKey = `delivery:capture:${deliveryId}`;
  const releaseKey = `delivery:release:${deliveryId}`;

  // 3) 预留高清权益（不足 → 整体回滚，不创建记录）。
  const reserved = appendV2Entry(data, {
    type: 'reserve', unit: HD_UNIT, amount: HD_AMOUNT, tenantId,
    taskId: deliveryId, itemId: null, uniqueOperationKey: reservationKey,
    memo: '高清交付预留（失败释放，不消耗高清权益）', actor: actorId, at,
  });
  if (!reserved.ok) return reserved;

  const record = {
    id: deliveryId, tenant_id: tenantId,
    content_version_id: cvId, spec: normalized.spec, spec_hash: specHash,
    status: 'pending', captured: false, consumed_hd: 0,
    file_hash: null, file_ref: null,
    credential_hash: null, credential_reissued: 0,
    idempotency_key: idempotencyKey ? asText(idempotencyKey) : null,
    reservation_key: reservationKey, capture_key: captureKey, release_key: releaseKey,
    export_error: null,
    created_at: nowAt(at), created_by: actorId, settled_at: null,
  };
  data.v2_export_deliveries[record.id] = record;

  // 4) 生成并校验文件：确定性哈希引用（testing:true，不真实写 blob / 不接对象存储）。
  //    fileHashOverride 非法字符 / failGeneration 触发导出失败路径。
  const generatedHash = fileHashOverride === null
    ? sha256(`v2-delivery:${tenantId}:${cvId}:${specHash}:${record.id}`)
    : asText(fileHashOverride);
  const fileValid = !failGeneration && /^[a-f0-9]{64}$/.test(generatedHash);
  const fileRef = `v2-blob-ref:${generatedHash}:${normalized.spec.format}`;
  record.file_hash = generatedHash;
  record.file_ref = fileRef;

  if (!fileValid) {
    // 5a) 导出失败：release 回款，consumed 不增，落盘 failed 记录供重试；不抛错回滚。
    const released = appendV2Entry(data, {
      type: 'release', unit: HD_UNIT, amount: HD_AMOUNT, tenantId,
      taskId: deliveryId, itemId: null, uniqueOperationKey: releaseKey,
      memo: '高清交付失败释放预留（不消耗高清权益）', actor: actorId, at,
    });
    if (!released.ok) return released;
    record.status = 'failed';
    record.export_error = 'EXPORT_FAILED';
    record.settled_at = nowAt(at);
    return {
      ok: true, delivery: presentDelivery(record), charged: false, failed: true,
      export_error: 'EXPORT_FAILED', idempotent: false,
      consumed_hd: 0,
      note: '文件生成/校验失败：已释放预留、未结算，高清权益未消耗，可重试',
    };
  }

  // 5b) 校验通过 → 结算 capture + 发放凭证。
  const captured = appendV2Entry(data, {
    type: 'capture', unit: HD_UNIT, amount: HD_AMOUNT, tenantId,
    taskId: deliveryId, itemId: null, uniqueOperationKey: captureKey,
    memo: '高清交付成功结算（1 次高清下载权益）', actor: actorId, at,
  });
  if (!captured.ok) return captured;
  const credential = newCredential();
  record.status = 'succeeded';
  record.captured = true;
  record.consumed_hd = HD_AMOUNT;
  record.credential_hash = credential.credential_hash;
  record.settled_at = nowAt(at);
  return {
    ok: true, delivery: presentDelivery(record), credential: credential.token,
    charged: true, idempotent: false, failed: false,
    note: '明文交付凭证只在此响应出现一次；响应丢失可按 delivery_id 重新签发，不重复扣',
  };
}

export function getDelivery(data, tenantId, deliveryId) {
  const row = findDelivery(data, tenantId, deliveryId);
  if (!row) return { ok: false, code: 'DELIVERY_NOT_FOUND' };
  return { ok: true, delivery: presentDelivery(row) };
}

/** 响应丢失后重新签发凭证：仅已成功交付可重取，不碰账本、不重复扣。 */
export function reissueCredential(data, { tenantId, deliveryId, at = new Date() } = {}) {
  const row = findDelivery(data, tenantId, deliveryId);
  if (!row) return { ok: false, code: 'DELIVERY_NOT_FOUND' };
  if (row.status !== 'succeeded') return { ok: false, code: 'DELIVERY_NOT_SUCCEEDED', status: row.status };
  const credential = newCredential();
  row.credential_hash = credential.credential_hash;
  row.credential_reissued += 1;
  return {
    ok: true, delivery: presentDelivery(row), credential: credential.token,
    charged: false, reissued_at: nowAt(at),
    note: '重新签发明文凭证（旧 token 作废），已结算权益不重复扣',
  };
}

/** 凭凭证取件：hash 比对（不落明文），返回确定性文件引用；测试替身不返回真实二进制。 */
export function fetchDelivery(data, { tenantId, deliveryId, token } = {}) {
  const row = findDelivery(data, tenantId, deliveryId);
  if (!row) return { ok: false, code: 'DELIVERY_NOT_FOUND' };
  if (row.status !== 'succeeded') return { ok: false, code: 'DELIVERY_NOT_SUCCEEDED', status: row.status };
  const supplied = asText(token);
  if (!supplied) return { ok: false, code: 'DELIVERY_CREDENTIAL_REQUIRED' };
  const expected = Buffer.from(row.credential_hash, 'hex');
  const actual = Buffer.from(sha256(supplied), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, code: 'DELIVERY_CREDENTIAL_INVALID' };
  }
  return {
    ok: true, delivery_id: row.id, content_version_id: row.content_version_id,
    spec: { ...row.spec }, file_hash: row.file_hash, file_ref: row.file_ref,
    testing: true, charged: false,
    note: '凭证校验通过；返回确定性文件引用（未接真实对象存储/CDN），重取不重复扣',
  };
}

export function listDeliveries(data, tenantId, { limit = 100 } = {}) {
  const rows = Object.values(data.v2_export_deliveries ?? {})
    .filter(row => row.tenant_id === tenantId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(row => presentDelivery(row));
  return { ok: true, deliveries: rows, count: rows.length };
}
