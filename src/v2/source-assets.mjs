/**
 * V2.0 W05：素材来源约束（PRD R05 / C05 / C06；04 文档 P0-03、T08；03 文档 3、4.1、5 节）。
 *
 * 与 legacy `data.assets` 的关系（DECISIONS D25）：
 * - legacy 是单表、单一 `source:'upload'`、`role` 单维度，且被 computeReadiness /
 *   image_dependencies / 导出链大量依赖。本模块**不改写它**，新建独立 V2 表与语义。
 * - V2 把「来源类型」与「职责」建成两个正交维度，并显式记录授权声明、归属、
 *   原始文件与处理版本、上传状态机、版本 append-only、引用依赖与 AI 内容引用。
 *
 * 业务不变量（C06 / T08，服务端权威，不接受客户端声明覆盖）：
 * - AI 结果只能登记为 ai_content 引用，禁止写入正式商品素材（任何 source_type），
 *   更不能成为商品事实依据；禁止用 AI 结果自动填写事实。
 * - 只有 `upload_state === 'succeeded'` 且素材未归档的版本可被任务/报价引用。
 * - 替换只新增版本并推进当前指针，旧版本记录与文件内容永不改写、永不物理删除。
 * - 跨租户资源一律按「不存在」处理（不泄漏存在性）；私有内容只返回内部 object_key。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` / `{ ok:true, ... }`，不抛 ApiError；
 * 写函数在 `store.mutate` 的 draft 上调用，失败由 API 层 v2Guard 抛错回滚整个事务。
 *
 * 边界：格式/大小/数量上限属 V04 待冻结配置，本模块只做真实文件结构校验，
 * 不把 legacy 的 6 张 / 20MB 当成 V2.0 定案；无真实模型/OCR/支付调用。
 */
import { randomBytes } from 'node:crypto';
import { IMAGE_TYPES } from '../images.mjs';

/** R05：来源类型与职责是不同维度，正交组合，不互相替代。 */
export const SOURCE_TYPES = Object.freeze(['product_fact', 'visual_reference', 'production_reference']);
export const SOURCE_TYPE_LABELS = Object.freeze({
  product_fact: '商品事实',
  visual_reference: '视觉参考',
  production_reference: '生产参考',
});
export const ASSET_ROLES = Object.freeze(['subject', 'packaging', 'detail', 'other']);
export const ASSET_ROLE_LABELS = Object.freeze({
  subject: '主体',
  packaging: '包装',
  detail: '细节',
  other: '其他',
});
export const FACT_SOURCE_TYPE = 'product_fact';
export const MERCHANT_ORIGIN = 'merchant_upload';
export const AI_ORIGIN = 'ai_generated';

/** R05 上传状态机：签发/校验/传输/处理都不等于完成，只有 succeeded 可被引用。 */
export const UPLOAD_STATES = Object.freeze([
  'selected', 'validating', 'transferring', 'processing', 'succeeded', 'failed',
]);
export const REFERENCEABLE_STATE = 'succeeded';

export const ASSET_TABLES = Object.freeze([
  'v2_source_assets', 'v2_asset_versions', 'v2_asset_dependencies', 'v2_ai_references',
]);

/** V04 未冻结：只登记当前真实能力与可配置项，不承诺固定大小/数量上限。 */
export const V2_ASSET_LIMITS = Object.freeze({
  testing: true,
  accepted_mime: Object.freeze(Object.keys(IMAGE_TYPES)),
  note: '格式/大小/数量由实际能力与 V04 配置决定；当前仅做真实文件头、类型与尺寸校验，不把 legacy 6 张/20MB 视为定案',
});

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const asText = value => (typeof value === 'string' ? value.trim() : '');
const fail = (code, extra = {}) => ({ ok: false, code, ...extra });
const ok = (extra = {}) => ({ ok: true, ...extra });

/** 写操作前补表：旧 data.json 缺表时按空表补齐，不需要 bump schema_version。 */
function ensureTables(data) {
  for (const table of ASSET_TABLES) {
    if (!data[table] || typeof data[table] !== 'object' || Array.isArray(data[table])) data[table] = {};
  }
  return data;
}

/** 跨租户一律返回 null，与「统一不透露存在性」一致。 */
function findAsset(data, tenantId, assetId) {
  const row = data.v2_source_assets?.[assetId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}
function findVersion(data, tenantId, versionId) {
  const row = data.v2_asset_versions?.[versionId] ?? null;
  return row && row.tenant_id === tenantId ? row : null;
}

/**
 * 版本号按「该素材已有最大版本 + 1」分配，而不是 current_version + 1：
 * 多次签发 validating 版本、或存在失败版本时，current_version 会落后于实际版本数，
 * 用 current_version + 1 会产生重复版本号，破坏 append-only 版本链。
 */
function nextAssetVersion(data, tenantId, asset, assetId) {
  return Object.values(data.v2_asset_versions ?? {})
    .filter(version => version.tenant_id === tenantId && version.asset_id === assetId)
    .reduce((max, version) => Math.max(max, version.version), asset.current_version) + 1;
}

/**
 * 文件结构服务端复核：不信任客户端声明，只接受真实文件头校验后给出的 mime，
 * 哈希必须是 64 位小写 hex，扩展名由 mime 推导，尺寸/字节数为正整数。
 * object_key 由服务端用 hash+ext 构造（内容寻址），不接受客户端传入。
 */
function normalizeFile(file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) return null;
  const { sha256, mime, size_bytes: sizeBytes, width, height } = file;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (!Object.hasOwn(IMAGE_TYPES, mime)) return null;
  const ext = IMAGE_TYPES[mime].ext;
  if (typeof file.ext === 'string' && file.ext !== ext) return null;
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) return null;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) return null;
  return { sha256, ext, mime, size_bytes: sizeBytes, width, height, object_key: `${sha256}.${ext}` };
}

/**
 * 上传/创建请求的纯校验（API 层在读二进制前先裁决，避免无谓 IO，也保证 T08 先于文件校验）。
 * origin / autoFillFacts 是攻击面参数：服务端不接受把 AI 内容提为正式素材或自动填事实。
 */
export function validateAssetInput({
  spuId, sourceType, role, authorization,
  origin = MERCHANT_ORIGIN, autoFillFacts = false,
} = {}) {
  if (origin !== MERCHANT_ORIGIN) {
    return fail('AI_CONTENT_AS_FACT_FORBIDDEN', {
      reason: 'C06/T08：AI 结果不得写入正式商品素材或商品事实素材',
      origin,
    });
  }
  if (autoFillFacts) {
    return fail('AI_FACT_AUTO_FILL_FORBIDDEN', {
      reason: 'C06/T08：禁止用 AI 结果自动填写商品事实，需人工确认真实依据',
    });
  }
  if (!SOURCE_TYPES.includes(sourceType)) return fail('ASSET_SOURCE_TYPE_INVALID');
  if (!ASSET_ROLES.includes(role)) return fail('ASSET_ROLE_INVALID');
  const spu = asText(spuId);
  if (!spu) return fail('ASSET_SPU_REQUIRED');
  const statement = asText(authorization);
  if (!statement) return fail('ASSET_AUTHORIZATION_REQUIRED');
  return ok({ spu_id: spu, source_type: sourceType, role, statement });
}

/** 新建正式商品素材。origin 由服务端写死为商家上传，不接受客户端值。 */
export function createSourceAsset(data, {
  tenantId, spuId, sourceType, role, authorization,
  origin = MERCHANT_ORIGIN, autoFillFacts = false,
  actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const check = validateAssetInput({ spuId, sourceType, role, authorization, origin, autoFillFacts });
  if (!check.ok) return check;
  const assetId = newId('ast');
  const timestamp = nowAt(at);
  const asset = {
    asset_id: assetId,
    tenant_id: tenantId,
    spu_id: check.spu_id,
    source_type: check.source_type,
    role: check.role,
    authorization: {
      statement: check.statement,
      declared_by: actorId,
      declared_at: timestamp,
      verified: false,
    },
    origin: MERCHANT_ORIGIN,
    status: 'active',
    current_version: 0,
    created_at: timestamp,
    created_by: actorId,
    updated_at: timestamp,
    archived_at: null,
    archived_by: null,
    archive_reason: null,
  };
  data.v2_source_assets[assetId] = asset;
  return ok({ asset, asset_id: assetId });
}

/** 上传第一步：签发一个 validating 版本；此时不可被任务引用。 */
export function beginAssetUpload(data, {
  tenantId, assetId, filename, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  if (asset.status !== 'active') return fail('ASSET_ARCHIVED');
  const nextVersion = nextAssetVersion(data, tenantId, asset, assetId);
  const versionId = newId('asv');
  const version = {
    version_id: versionId,
    asset_id: assetId,
    tenant_id: tenantId,
    version: nextVersion,
    upload_state: 'validating',
    filename: asText(filename) || `asset-${nextVersion}`,
    original: null,
    processed: null,
    warnings: [],
    failure_reason: null,
    created_at: nowAt(at),
    created_by: actorId,
    succeeded_at: null,
    immutable: true,
  };
  data.v2_asset_versions[versionId] = version;
  return ok({ version, version_id: versionId });
}

/** 上传完成：服务端复核文件结构后标 succeeded，并推进当前指针（旧版本不动）。 */
export function completeAssetUpload(data, {
  tenantId, assetId, versionId, file, processed = null,
  warnings = [], actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  const version = findVersion(data, tenantId, versionId);
  if (!version || version.asset_id !== assetId) return fail('ASSET_VERSION_NOT_FOUND');
  if (!['selected', 'validating', 'transferring', 'processing'].includes(version.upload_state)) {
    return fail('ASSET_UPLOAD_STATE_INVALID', { upload_state: version.upload_state });
  }
  const original = normalizeFile(file);
  if (!original) return fail('ASSET_FILE_INVALID');
  let normalizedProcessed = null;
  if (processed != null) {
    normalizedProcessed = normalizeFile(processed);
    if (!normalizedProcessed) return fail('ASSET_FILE_INVALID');
  }
  const timestamp = nowAt(at);
  version.original = original;
  version.processed = normalizedProcessed;
  version.warnings = Array.isArray(warnings) ? warnings.slice() : [];
  version.upload_state = REFERENCEABLE_STATE;
  version.succeeded_at = timestamp;
  version.failure_reason = null;
  asset.current_version = version.version;
  asset.updated_at = timestamp;
  return ok({ asset, version });
}

/** 上传/处理失败：标 failed + 理由，失败版本永不推进 current_version，也永不可引用。 */
export function failAssetUpload(data, {
  tenantId, assetId, versionId, reason, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  const version = findVersion(data, tenantId, versionId);
  if (!version || version.asset_id !== assetId) return fail('ASSET_VERSION_NOT_FOUND');
  if (version.upload_state === REFERENCEABLE_STATE || version.upload_state === 'failed') {
    return fail('ASSET_UPLOAD_STATE_INVALID', { upload_state: version.upload_state });
  }
  version.upload_state = 'failed';
  version.failure_reason = asText(reason) || '上传或服务端处理失败';
  version.failed_at = nowAt(at);
  version.failed_by = actorId;
  return ok({ version });
}

/** R05 替换：只新增一个 succeeded 版本、推进当前指针，旧版本记录与文件永不改写。 */
export function replaceAssetVersion(data, {
  tenantId, assetId, file, processed = null, filename = '', warnings = [],
  authorization = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  if (asset.status !== 'active') return fail('ASSET_ARCHIVED');
  const original = normalizeFile(file);
  if (!original) return fail('ASSET_FILE_INVALID');
  let normalizedProcessed = null;
  if (processed != null) {
    normalizedProcessed = normalizeFile(processed);
    if (!normalizedProcessed) return fail('ASSET_FILE_INVALID');
  }
  const statement = asText(authorization?.statement ?? (typeof authorization === 'string' ? authorization : ''));
  if (!statement && !asText(asset.authorization?.statement)) return fail('ASSET_AUTHORIZATION_REQUIRED');
  const nextVersion = nextAssetVersion(data, tenantId, asset, assetId);
  const versionId = newId('asv');
  const timestamp = nowAt(at);
  const version = {
    version_id: versionId,
    asset_id: assetId,
    tenant_id: tenantId,
    version: nextVersion,
    upload_state: REFERENCEABLE_STATE,
    filename: asText(filename) || `asset-${nextVersion}`,
    original,
    processed: normalizedProcessed,
    warnings: Array.isArray(warnings) ? warnings.slice() : [],
    failure_reason: null,
    created_at: timestamp,
    created_by: actorId,
    succeeded_at: timestamp,
    immutable: true,
  };
  data.v2_asset_versions[versionId] = version;
  if (statement) {
    asset.authorization = { statement, declared_by: actorId, declared_at: timestamp, verified: false };
  }
  asset.current_version = nextVersion;
  asset.updated_at = timestamp;
  return ok({ asset, version, previous_version: asset.current_version - 1 });
}

/**
 * R05/T07：任务与报价引用校验。只有 succeeded 且素材未归档的版本可作为新任务依据；
 * 引用固定到具体 version_id，商品更新不影响已有引用。
 * R05：跨商品引用必须说明用途，并显式确认已重新检查事实冲突（服务端不假装检查过）。
 */
export function assertReferenceable(data, tenantId, refs, {
  purpose = '', targetSpuId = null, conflictChecked = false, at = new Date(),
} = {}) {
  ensureTables(data);
  if (!Array.isArray(refs) || refs.length === 0) {
    return fail('ASSET_PURPOSE_INVALID', { reason: '引用列表不能为空' });
  }
  const resolved = [];
  for (const ref of refs) {
    const versionId = typeof ref === 'string' ? ref : asText(ref?.version_id);
    const version = findVersion(data, tenantId, versionId);
    if (!version) return fail('ASSET_VERSION_NOT_FOUND', { version_id: versionId });
    const asset = findAsset(data, tenantId, version.asset_id);
    if (!asset) return fail('ASSET_NOT_FOUND', { version_id: versionId });
    if (asset.status !== 'active') return fail('ASSET_ARCHIVED', { version_id: versionId });
    if (version.upload_state !== REFERENCEABLE_STATE) {
      return fail('ASSET_VERSION_NOT_REFERENCEABLE', {
        version_id: versionId, upload_state: version.upload_state,
      });
    }
    const crossProduct = Boolean(targetSpuId) && targetSpuId !== asset.spu_id;
    if (crossProduct) {
      if (!asText(purpose)) return fail('ASSET_CROSS_PRODUCT_PURPOSE_REQUIRED', { version_id: versionId });
      if (!conflictChecked) return fail('ASSET_CROSS_PRODUCT_CONFLICT', { version_id: versionId });
    }
    resolved.push({
      version_id: version.version_id,
      asset_id: asset.asset_id,
      source_type: asset.source_type,
      role: asset.role,
      spu_id: asset.spu_id,
      origin: asset.origin,
      version: version.version,
      sha256: version.original.sha256,
      cross_product: crossProduct,
    });
  }
  return ok({ refs: resolved, count: resolved.length, checked_at: nowAt(at) });
}

/**
 * T08/C06：事实依据只能来自商家上传的商品事实素材；AI 内容引用 ID 直接拒绝，
 * 不因「被引用过」而升级事实可信度。
 */
export function assertFactEvidence(data, tenantId, refs) {
  ensureTables(data);
  if (!Array.isArray(refs) || refs.length === 0) return fail('ASSET_FACT_EVIDENCE_REQUIRED');
  const ids = refs.map(ref => (typeof ref === 'string' ? ref : asText(ref?.version_id)));
  for (const id of ids) {
    if (Object.hasOwn(data.v2_ai_references ?? {}, id)) {
      return fail('AI_REFERENCE_NOT_FACT', { ref_id: id });
    }
  }
  for (const id of ids) {
    const version = findVersion(data, tenantId, id);
    if (!version) return fail('ASSET_VERSION_NOT_FOUND', { version_id: id });
    const asset = findAsset(data, tenantId, version.asset_id);
    if (!asset || asset.source_type !== FACT_SOURCE_TYPE || asset.origin !== MERCHANT_ORIGIN
        || version.upload_state !== REFERENCEABLE_STATE || asset.status !== 'active') {
      return fail('ASSET_FACT_EVIDENCE_REQUIRED', { version_id: id });
    }
  }
  return ok({ fact_evidence: ids, count: ids.length });
}

/** 记录引用依赖（供归档时判断「有依赖」）。所有引用都要求明确用途。 */
export function recordDependency(data, {
  tenantId, versionId, consumerType, consumerId, purpose,
  sourceSpuId, targetSpuId, conflictChecked = false, conflictNote = '',
  actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const check = assertReferenceable(data, tenantId, [versionId], {
    purpose, targetSpuId, conflictChecked, at,
  });
  if (!check.ok) return check;
  const row = check.refs[0];
  if (!asText(purpose)) return fail('ASSET_PURPOSE_INVALID', { reason: '引用必须说明用途' });
  if (!['task', 'quote', 'content_version', 'manual'].includes(consumerType)) {
    return fail('ASSET_PURPOSE_INVALID', { reason: '引用消费方类型无效' });
  }
  const depId = newId('asd');
  const dependency = {
    dep_id: depId,
    tenant_id: tenantId,
    asset_id: row.asset_id,
    version_id: row.version_id,
    consumer_type: consumerType,
    consumer_id: asText(consumerId) || null,
    purpose: asText(purpose),
    source_spu_id: row.spu_id,
    target_spu_id: asText(targetSpuId) || asText(sourceSpuId) || row.spu_id,
    cross_product: row.cross_product,
    conflict_checked: Boolean(conflictChecked),
    conflict_note: asText(conflictNote),
    created_at: nowAt(at),
    created_by: actorId,
  };
  data.v2_asset_dependencies[depId] = dependency;
  return ok({ dependency });
}

/**
 * R05/C06：AI 结果只写内容版本引用，不写入 v2_source_assets / v2_asset_versions。
 * 引用上保留 AI 来源与原商品关系，fact_trust 固定 not_fact，永不升级事实可信度。
 */
export function recordAiReference(data, {
  tenantId, contentVersionId, sourceSpuId, purpose,
  consumerTaskId = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const contentVersion = asText(contentVersionId);
  if (!contentVersion) return fail('ASSET_PURPOSE_INVALID', { reason: 'AI 内容版本 ID 不能为空' });
  if (!asText(sourceSpuId)) return fail('ASSET_SPU_REQUIRED', { reason: 'AI 引用必须保留原商品关系' });
  if (!asText(purpose)) return fail('ASSET_PURPOSE_INVALID', { reason: 'AI 内容引用必须明确说明用途' });
  const refId = newId('air');
  const reference = {
    ref_id: refId,
    tenant_id: tenantId,
    content_version_id: contentVersion,
    source_spu_id: asText(sourceSpuId),
    ai_origin: AI_ORIGIN,
    fact_trust: 'not_fact',
    purpose: asText(purpose),
    consumer_task_id: asText(consumerTaskId) || null,
    promoted_to_asset: false,
    created_at: nowAt(at),
    created_by: actorId,
  };
  data.v2_ai_references[refId] = reference;
  return ok({ reference });
}

/** R05：删除有依赖素材先归档；V2 只提供软删除归档，不提供物理删除端点。 */
export function archiveAsset(data, {
  tenantId, assetId, reason = '', actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  if (asset.status === 'archived') return fail('ASSET_ALREADY_ARCHIVED');
  const dependentCount = Object.values(data.v2_asset_dependencies ?? {})
    .filter(dep => dep.tenant_id === tenantId && dep.asset_id === assetId)
    .length;
  const timestamp = nowAt(at);
  asset.status = 'archived';
  asset.archived_at = timestamp;
  asset.archived_by = actorId;
  asset.archive_reason = asText(reason) || '素材归档（保留文件与历史版本）';
  asset.updated_at = timestamp;
  return ok({
    asset,
    dependent_count: dependentCount,
    physical_delete: false,
    note: dependentCount > 0
      ? '该素材存在引用依赖，已软删除归档，未物理删除任何文件或历史版本'
      : '已软删除归档，原始文件与历史版本保留',
  });
}

// ---------------- 查询与展示（纯读，不补表，跨租户按不存在处理） ----------------

export function getAsset(data, tenantId, assetId) {
  return findAsset(data, tenantId, assetId);
}
export function getVersion(data, tenantId, versionId) {
  return findVersion(data, tenantId, versionId);
}

export function listAssets(data, tenantId, {
  spuId = null, sourceType = null, role = null, includeArchived = false,
} = {}) {
  const rows = Object.values(data.v2_source_assets ?? {})
    .filter(asset => asset.tenant_id === tenantId)
    .filter(asset => includeArchived || asset.status === 'active')
    .filter(asset => !spuId || asset.spu_id === spuId)
    .filter(asset => !sourceType || asset.source_type === sourceType)
    .filter(asset => !role || asset.role === role)
    .sort((left, right) => left.created_at.localeCompare(right.created_at)
      || left.asset_id.localeCompare(right.asset_id));
  return ok({ assets: rows.map(asset => presentAsset(data, asset)), count: rows.length });
}

export function listVersions(data, tenantId, assetId) {
  const asset = findAsset(data, tenantId, assetId);
  if (!asset) return fail('ASSET_NOT_FOUND');
  const rows = Object.values(data.v2_asset_versions ?? {})
    .filter(version => version.tenant_id === tenantId && version.asset_id === assetId)
    .sort((left, right) => left.version - right.version);
  return ok({
    asset_id: assetId,
    versions: rows,
    count: rows.length,
    current_version: asset.current_version,
  });
}

export function listDependencies(data, tenantId, { assetId = null } = {}) {
  const rows = Object.values(data.v2_asset_dependencies ?? {})
    .filter(dep => dep.tenant_id === tenantId && (!assetId || dep.asset_id === assetId))
    .sort((left, right) => left.created_at.localeCompare(right.created_at));
  return ok({ dependencies: rows, count: rows.length });
}

export function listAiReferences(data, tenantId) {
  const rows = Object.values(data.v2_ai_references ?? {})
    .filter(ref => ref.tenant_id === tenantId)
    .sort((left, right) => left.created_at.localeCompare(right.created_at));
  return ok({ references: rows, count: rows.length });
}

/** 私有内容：只返回内部 object_key（内容寻址文件名），绝不生成公开 URL。 */
export function assetContentRef(data, tenantId, versionId) {
  const version = findVersion(data, tenantId, versionId);
  if (!version || version.upload_state !== REFERENCEABLE_STATE) return null;
  const asset = findAsset(data, tenantId, version.asset_id);
  if (!asset) return null;
  return {
    object_key: version.original.object_key,
    sha256: version.original.sha256,
    ext: version.original.ext,
    mime: version.original.mime,
    private: true,
  };
}

export function presentAsset(data, asset) {
  const versions = Object.values(data.v2_asset_versions ?? {})
    .filter(version => version.tenant_id === asset.tenant_id && version.asset_id === asset.asset_id);
  return {
    asset_id: asset.asset_id,
    tenant_id: asset.tenant_id,
    spu_id: asset.spu_id,
    source_type: asset.source_type,
    source_type_label: SOURCE_TYPE_LABELS[asset.source_type] ?? 'unknown',
    role: asset.role,
    role_label: ASSET_ROLE_LABELS[asset.role] ?? 'unknown',
    authorization: asset.authorization,
    origin: asset.origin,
    status: asset.status,
    current_version: asset.current_version,
    version_count: versions.length,
    referenceable_version_ids: versions
      .filter(version => version.upload_state === REFERENCEABLE_STATE)
      .map(version => version.version_id),
    created_at: asset.created_at,
    updated_at: asset.updated_at,
    archived_at: asset.archived_at,
    testing: true,
  };
}
