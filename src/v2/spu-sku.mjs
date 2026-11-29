/**
 * V2.0 W03：SPU/SKU 字段继承覆盖与有效值快照（PRD R03 / C03）。
 *
 * 纯函数、无 IO。与既有 truth_versions / sku_profiles 两条 legacy 版本链并存：
 * 本模块只负责 V2 商品档案的字段语义，不改写 legacy 记录，历史任务依据不受影响。
 * 之所以不把 inherit/override 塞进 skus[]，是因为那会同时冲击 diffSkuProfiles、
 * skucheck 结构核对、E06 说明图 stale 判定与 compileDependencies 的 sku 命中
 * （见 docs/v2-implementation/DECISIONS.md D16）。
 *
 * R03 不变量：
 * - 每个可继承字段显式记录 inherit / override / empty 三态；空值与继承不同。
 * - 删除覆盖必须是显式「恢复继承」（mode: 'inherit'）；省略字段不产生任何变更
 *   （禁止静默覆盖），SPU 更新不能静默覆盖 SKU。
 * - 有效值由明确 SPU 版本 + SKU 版本解析并固化，快照只增不改。
 * - sku_code 是不可继承标识，空间内大小写不敏感唯一。
 */
import { createHash } from 'node:crypto';

export const HASH_ALGORITHM = 'sha256-v2-catalog.1';
export const INHERITABLE_FIELDS = Object.freeze([
  'name', 'category', 'material', 'packaging', 'selling_points',
]);
export const SKU_ONLY_FIELDS = Object.freeze(['sku_code', 'label', 'color', 'size']);
export const FIELD_MODES = Object.freeze(['inherit', 'override', 'empty']);
export const CONFIRMATION_STATUSES = Object.freeze(['unconfirmed', 'confirmed', 'not_provided']);
export const SOURCE_LEVELS = Object.freeze(['spu', 'sku_override', 'sku_explicit_empty']);

const SKU_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 稳定序列化：对象键排序、数组保序，保证同一语义输入得到同一哈希。 */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).sort()
    .map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}

export function catalogHash(value) {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function textValue(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(item => typeof item === 'string' && item.trim().length > 0);
  }
  return false;
}

function normalizeValue(value) {
  return typeof value === 'string' ? value.trim() : value.map(item => item.trim());
}

function normalizeEvidence(evidence) {
  if (evidence === undefined || evidence === null) return null;
  if (typeof evidence === 'string') {
    const note = evidence.trim().slice(0, 500);
    return note ? { note } : null;
  }
  if (!isPlainObject(evidence)) return null;
  const out = {};
  if (typeof evidence.source_asset_id === 'string' && evidence.source_asset_id) {
    out.source_asset_id = evidence.source_asset_id.slice(0, 128);
  }
  if (typeof evidence.note === 'string' && evidence.note.trim()) out.note = evidence.note.trim().slice(0, 500);
  if (typeof evidence.confidence === 'number' && Number.isFinite(evidence.confidence)) {
    out.confidence = Math.min(1, Math.max(0, evidence.confidence));
  }
  return Object.keys(out).length ? out : null;
}

/** SPU 是字段源头：无继承态，缺省为「暂不提供」的显式空值。 */
function baseSpuField() {
  return { mode: 'empty', value: null, evidence: null, confirmation_status: 'not_provided' };
}
/** SKU 缺省为继承；恢复继承就是把字段显式写回这个态。 */
function baseSkuField() {
  return { mode: 'inherit', value: null, evidence: null, confirmation_status: 'unconfirmed' };
}

export function defaultSpuFields() {
  const fields = {};
  for (const key of INHERITABLE_FIELDS) fields[key] = baseSpuField();
  return fields;
}

export function defaultSkuFields() {
  const fields = {};
  for (const key of INHERITABLE_FIELDS) fields[key] = baseSkuField();
  return fields;
}

/**
 * SPU 字段增量规范化。input 中未出现的字段保留 base 值（不静默清空）。
 * 返回 { ok, fields } 或 { ok:false, code, field }。
 */
export function normalizeSpuFields(input, baseFields = defaultSpuFields()) {
  if (input !== undefined && !isPlainObject(input)) return { ok: false, code: 'SPU_FIELD_INVALID' };
  const fields = { ...baseFields };
  for (const [key, raw] of Object.entries(input ?? {})) {
    if (!INHERITABLE_FIELDS.includes(key)) return { ok: false, code: 'SPU_FIELD_INVALID', field: key };
    if (!isPlainObject(raw)) return { ok: false, code: 'SPU_FIELD_MODE_INVALID', field: key };
    const mode = raw.mode;
    if (mode !== 'override' && mode !== 'empty') {
      return { ok: false, code: 'SPU_FIELD_MODE_INVALID', field: key, note: 'SPU 是字段源头，只能 override 或 empty' };
    }
    const confirmation = raw.confirmation_status ?? 'unconfirmed';
    if (!CONFIRMATION_STATUSES.includes(confirmation)) {
      return { ok: false, code: 'SPU_FIELD_CONFIRMATION_INVALID', field: key };
    }
    if (mode === 'override') {
      if (!textValue(raw.value)) return { ok: false, code: 'SPU_FIELD_VALUE_INVALID', field: key };
      fields[key] = {
        mode: 'override', value: normalizeValue(raw.value),
        evidence: normalizeEvidence(raw.evidence), confirmation_status: confirmation,
      };
    } else {
      fields[key] = {
        mode: 'empty', value: null,
        evidence: normalizeEvidence(raw.evidence), confirmation_status: confirmation,
      };
    }
  }
  return { ok: true, fields };
}

/**
 * SKU 字段增量规范化。三态齐备；mode:'inherit' 是显式「恢复继承」动作，
 * 会记入 restored_fields 供审计。省略字段保持 base（禁止静默覆盖）。
 */
export function normalizeSkuFields(input, baseFields = defaultSkuFields()) {
  if (input !== undefined && !isPlainObject(input)) return { ok: false, code: 'SKU_FIELD_INVALID' };
  const fields = { ...baseFields };
  const restoredFields = [];
  for (const [key, raw] of Object.entries(input ?? {})) {
    if (!INHERITABLE_FIELDS.includes(key)) return { ok: false, code: 'SKU_FIELD_INVALID', field: key };
    if (!isPlainObject(raw)) return { ok: false, code: 'SKU_FIELD_MODE_INVALID', field: key };
    const mode = raw.mode;
    if (!FIELD_MODES.includes(mode)) return { ok: false, code: 'SKU_FIELD_MODE_INVALID', field: key };
    const confirmation = raw.confirmation_status ?? 'unconfirmed';
    if (!CONFIRMATION_STATUSES.includes(confirmation)) {
      return { ok: false, code: 'SKU_FIELD_CONFIRMATION_INVALID', field: key };
    }
    if (mode === 'inherit') {
      const previous = fields[key]?.mode ?? 'inherit';
      if (previous !== 'inherit') restoredFields.push(key);
      fields[key] = { mode: 'inherit', value: null, evidence: null, confirmation_status: 'unconfirmed' };
      continue;
    }
    if (mode === 'override') {
      if (!textValue(raw.value)) return { ok: false, code: 'SKU_FIELD_VALUE_INVALID', field: key };
      fields[key] = {
        mode: 'override', value: normalizeValue(raw.value),
        evidence: normalizeEvidence(raw.evidence), confirmation_status: confirmation,
      };
      continue;
    }
    fields[key] = {
      mode: 'empty', value: null,
      evidence: normalizeEvidence(raw.evidence), confirmation_status: confirmation,
    };
  }
  return { ok: true, fields, restored_fields: restoredFields };
}

export function validateSkuCode(code) {
  return typeof code === 'string' && SKU_CODE_PATTERN.test(code);
}

export function skuCodeKey(code) {
  return String(code ?? '').toLowerCase();
}

/** 不可继承的 SKU 标识字段；sku_code 唯一约束由调用方在事务内检查。 */
export function normalizeSkuOnly(input, base = {}) {
  if (input !== undefined && !isPlainObject(input)) return { ok: false, code: 'SKU_IDENTITY_INVALID' };
  const out = { ...base };
  for (const [key, raw] of Object.entries(input ?? {})) {
    if (!SKU_ONLY_FIELDS.includes(key)) return { ok: false, code: 'SKU_IDENTITY_INVALID', field: key };
    if (typeof raw !== 'string' || !raw.trim()) return { ok: false, code: 'SKU_IDENTITY_INVALID', field: key };
    out[key] = raw.trim().slice(0, 128);
  }
  if (!validateSkuCode(out.sku_code)) return { ok: false, code: 'SKU_CODE_INVALID', field: 'sku_code' };
  return { ok: true, sku_only: out };
}

/** SPU 字段级差异，用于变更单差异、预览与发布冲突返回。 */
export function diffSpuFields(baseFields, nextFields) {
  const diff = [];
  for (const key of INHERITABLE_FIELDS) {
    const from = baseFields?.[key] ?? baseSpuField();
    const to = nextFields?.[key] ?? baseSpuField();
    if (from.mode !== to.mode || JSON.stringify(from.value) !== JSON.stringify(to.value)
        || from.confirmation_status !== to.confirmation_status) {
      diff.push({
        field: key,
        from: { mode: from.mode, value: from.value, confirmation_status: from.confirmation_status },
        to: { mode: to.mode, value: to.value, confirmation_status: to.confirmation_status },
      });
    }
  }
  return diff;
}

/**
 * SPU 修改的继承影响预览（PRD R03「SPU 改材质时预览继承 SKU 影响」）。
 * - 继承该字段的 SKU：随 SPU 更新，标记为 will_update。
 * - 覆盖或显式置空的 SKU：保留自有值，标记 needs_review 并列入需检查项。
 */
export function previewSpuChange({ currentSpu, proposedSpu, skus = [] }) {
  const fieldDiff = diffSpuFields(currentSpu?.fields ?? defaultSpuFields(), proposedSpu?.fields ?? defaultSpuFields());
  const affectedSkus = skus.map(sku => {
    const changes = [];
    for (const item of fieldDiff) {
      const skuField = sku.fields?.[item.field] ?? baseSkuField();
      if (skuField.mode === 'inherit') {
        changes.push({ field: item.field, effect: 'will_update', from: item.from, to: item.to });
      } else {
        changes.push({
          field: item.field, effect: 'retained_override', needs_review: true,
          retained_mode: skuField.mode, retained_value: skuField.value,
        });
      }
    }
    const needsReview = changes.some(change => change.needs_review);
    return {
      sku_code: sku.sku_code,
      verdict: needsReview ? 'needs_review' : (changes.length ? 'will_update' : 'unchanged'),
      changes,
    };
  });
  return {
    field_diff: fieldDiff,
    affected_skus: affectedSkus,
    check_items: affectedSkus.filter(item => item.verdict === 'needs_review'),
  };
}

/**
 * 解析有效值：明确 SPU 版本 + SKU 版本 → 值、来源层级、确认状态、证据、版本。
 * 同一输入可复现；哈希覆盖全部有效值与版本，供固化快照比对。
 */
export function resolveEffective({ spuVersion, skuVersion }) {
  if (!spuVersion || !skuVersion) throw new Error('resolveEffective 需要明确的 SPU 版本与 SKU 版本');
  const fields = {};
  for (const key of INHERITABLE_FIELDS) {
    const spu = spuVersion.fields?.[key] ?? baseSpuField();
    const sku = skuVersion.fields?.[key] ?? baseSkuField();
    let value = null;
    let sourceLevel = 'spu';
    let evidence = spu.evidence ?? null;
    let confirmationStatus = spu.confirmation_status ?? 'not_provided';
    if (sku.mode === 'override') {
      value = sku.value;
      sourceLevel = 'sku_override';
      evidence = sku.evidence ?? null;
      confirmationStatus = sku.confirmation_status ?? 'unconfirmed';
    } else if (sku.mode === 'empty') {
      value = null;
      sourceLevel = 'sku_explicit_empty';
      evidence = sku.evidence ?? null;
      confirmationStatus = sku.confirmation_status ?? 'unconfirmed';
    } else {
      value = spu.mode === 'override' ? spu.value : null;
    }
    fields[key] = {
      value, source_level: sourceLevel, confirmation_status: confirmationStatus,
      evidence, spu_version: spuVersion.version, sku_version: skuVersion.version,
    };
  }
  const payload = {
    sku_code: skuVersion.sku_code,
    sku_only: skuVersion.sku_only ?? {},
    fields,
    spu_version: spuVersion.version,
    sku_version: skuVersion.version,
    hash_algorithm: HASH_ALGORITHM,
  };
  return { ...payload, context_hash: catalogHash(payload) };
}

/** 固化快照记录（只增不改）。id 由调用方在事务内生成，避免领域层依赖 IO。 */
export function makeSnapshotRecord({ id, tenantId, projectId, spuVersion, skuVersion, publishedVersion, actorId, at }) {
  const effective = resolveEffective({ spuVersion, skuVersion });
  return {
    id,
    schema_version: 1,
    tenant_id: tenantId,
    project_id: projectId,
    sku_code: skuVersion.sku_code,
    spu_version_id: spuVersion.id,
    sku_version_id: skuVersion.id,
    spu_version: spuVersion.version,
    sku_version: skuVersion.version,
    published_version: publishedVersion,
    sku_only: skuVersion.sku_only ?? {},
    fields: effective.fields,
    context_hash: effective.context_hash,
    hash_algorithm: HASH_ALGORITHM,
    immutable: true,
    created_by: actorId,
    created_at: at,
  };
}

/** 同一项目内 sku_code 大小写不敏感去重，返回重复键列表。 */
export function duplicateSkuCodes(skus) {
  const seen = new Set();
  const duplicates = [];
  for (const sku of skus) {
    const key = skuCodeKey(sku?.sku_code);
    if (seen.has(key)) duplicates.push(key);
    seen.add(key);
  }
  return duplicates;
}
