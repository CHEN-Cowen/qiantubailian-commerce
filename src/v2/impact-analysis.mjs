/**
 * V2.0 W07：内容影响分析（PRD R06 / C08；04 文档 P0-07、T09；03 文档 impact_assessments）。
 *
 * 与 legacy `src/change.mjs` / `src/depgraph.mjs` 的关系（DECISIONS D37 待登记）：
 * - legacy 的 classifyImpact/computeImpactList 服务 E02/E03 历史任务依据，状态机与产物不同；
 *   本模块**不改写**它们，只沿用「确定性优先、无记录进 needs_review、人工覆盖需理由」的语义。
 * - 采用独立 V2 模块 + 独立新表（同 W02–W06 增量策略），不写 legacy 任何表（除下方显式
 *   承接的 catalog_events「影响分析事件」，该表本就是 W03 的影响事件表，仅追加带 W07 标记的事件）。
 *
 * R06 业务不变量（必须保留）：
 * 1. 三分类：必须更新 must_update / 建议检查 needs_review / 无需更新 no_update。
 * 2. 确定性依赖规则优先，AI 只补充解释；**不用 AI 无依据判「无需更新」**；无内容记录/未知恒 needs_review。
 * 3. 逐项记录变更版本、旧内容版本、命中字段、证据、规则/模型版本、置信、人工结论。
 * 4. 图仍绑定旧版本，影响结论是 append-only 新记录，不改历史依赖；多次结论保留。
 * 5. 分析期间显示待分析（pending_analysis），不视为无需更新；分析失败可重跑。
 * 6. 人工豁免必须理由 + 权限 + 审计；**明确事实冲突不能仅改标签绕过**，需纠正依据或重做。
 * 7. T09：商品容量改变、旧图含原容量 → must_update，禁止当「当前可用内容」新导出，保留历史。
 *
 * 领域函数统一在调用方传入的 `data` draft 上操作，返回 `{ok:false,code}` / `{ok:true,...}`，
 * 不抛 ApiError；由 API 层 v2Guard 转成统一错误体、包在单个 store.mutate 里保证原子。
 */
import { randomBytes } from 'node:crypto';
import { stableHash } from './ledger-v2.mjs';

/** W07 新增 5 张表（store.mjs 缺表补齐、不 bump schema_version）。 */
export const W07_TABLES = Object.freeze([
  'v2_content_versions', 'v2_impact_assessments', 'v2_export_deliveries',
  'v2_worker_jobs', 'v2_worker_runs',
]);

export const IMPACT_CLASSIFICATIONS = Object.freeze(['must_update', 'needs_review', 'no_update']);
export const IMPACT_CLASSIFICATION_LABELS = Object.freeze({
  must_update: '必须更新', needs_review: '建议检查', no_update: '无需更新',
});
/** 确定性规则版本：结论随规则版本固化，不用客户端自报。 */
export const IMPACT_RULE_VERSION = 'v2-impact-rule.1';
export const IMPACT_RULE_NOTE = '确定性依赖规则；AI/视觉模型未接入，model_version 恒 null，不据无依据判无需更新。';

/** 直接事实冲突字段（新确认值与图上呈现值不一致即 must_update，含 T09 容量语义）。 */
export const FACT_CONFLICT_KEYS = Object.freeze([
  '容量', '净含量', '含量', '数量', '件数', '个数', '支数', '片数', '粒数', '颗数', '枚数',
  '套装', '件装', '装量', '规格', '包装', '颜色', '尺寸',
]);
/** 视觉/质感不确定字段（改材质可能影响质感 → needs_review，不自动宣称可用）。 */
export const VISUAL_UNCERTAINTY_KEYS = Object.freeze(['材质', '质感', '工艺', '纹理']);
/** 仅内部备注：确认不被画面/文案引用时才可 no_update。 */
export const INTERNAL_NOTE_KEYS = Object.freeze(['internal_note', 'remark', 'internal_remark', '备注', '内部备注']);

const FACT_CONFLICT_PATTERN = /容量|净含量|含量|数量|件数|个数|支数|片数|粒数|颗数|枚数|套装|件装|装量|规格|包装|颜色|尺寸/;
const VISUAL_UNCERTAINTY_PATTERN = /材质|质感|工艺|纹理/;

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();
const asText = value => (typeof value === 'string' ? value.trim() : '');

function ensureTables(data) {
  for (const table of W07_TABLES) if (!data[table]) data[table] = {};
}

function isConflictField(key) {
  const text = String(key ?? '').trim();
  return FACT_CONFLICT_KEYS.includes(text) || FACT_CONFLICT_PATTERN.test(text);
}
function isVisualUncertaintyField(key) {
  const text = String(key ?? '').trim();
  return VISUAL_UNCERTAINTY_KEYS.includes(text) || VISUAL_UNCERTAINTY_PATTERN.test(text);
}
function isInternalNoteField(key) {
  const text = String(key ?? '').trim().toLowerCase();
  return INTERNAL_NOTE_KEYS.includes(text) || text === 'note';
}
function normalizeFact(value) {
  if (value === null || value === undefined) return '';
  const raw = Array.isArray(value) ? value.join('|') : String(value);
  return raw.trim().replace(/\s+/g, '').toLowerCase();
}

/**
 * 单内容版本的确定性分类（纯函数，R06 / T09）。
 * 优先级：must_update（事实冲突） > needs_review（不确定/缺依赖/未知） > no_update（仅内部备注且未引用）。
 * 返回结构直接作为评估记录主体，evidence 逐字段可核对。
 */
export function classifyContent({ content, newFacts = {}, changedFields = [], ruleVersion = IMPACT_RULE_VERSION } = {}) {
  const evidence = [];
  const hitFields = [];
  if (!content) {
    // 无内容记录/未知：绝不能判「无需更新」（R06「不用 AI 无依据判无需更新」+ legacy unknown→needs_review）。
    return {
      classification: 'needs_review', hit_fields: [], confidence: 'unknown',
      reason: 'content_record_missing',
      evidence: [{ verdict: 'unknown', note: '找不到内容版本或依赖记录，待分析，不视为无需更新' }],
      rule_version: ruleVersion, model_version: null,
    };
  }
  const depicted = content.depicted_facts && typeof content.depicted_facts === 'object' ? content.depicted_facts : {};
  // 1) 事实直接冲突：图上呈现的字段与新确认值不同 → must_update。
  for (const [key, confirmed] of Object.entries(newFacts)) {
    if (!isConflictField(key)) continue;
    if (!Object.hasOwn(depicted, key)) continue;
    const shown = depicted[key];
    if (normalizeFact(shown) === normalizeFact(confirmed)) {
      evidence.push({ field: key, depicted: shown, confirmed, verdict: 'consistent' });
    } else {
      hitFields.push(key);
      evidence.push({ field: key, depicted: shown, confirmed, verdict: 'direct_conflict' });
    }
  }
  if (hitFields.length > 0) {
    return {
      classification: 'must_update', hit_fields: hitFields, confidence: 'deterministic',
      reason: 'fact_conflict', evidence, rule_version: ruleVersion, model_version: null,
    };
  }
  // 2) 建议检查：缺冻结快照 / 依赖不完整 / 材质质感不确定 / 有事实字段但图上无记录可核对。
  const reviewReasons = [];
  if (content.spec_snapshot_present === false) reviewReasons.push('spec_snapshot_missing');
  if (content.dependencies_complete === false) reviewReasons.push('dependencies_incomplete');
  for (const field of changedFields) {
    if (isVisualUncertaintyField(field)) reviewReasons.push('material_visual_uncertainty');
  }
  const hasUnknownFactField = Object.keys(newFacts).some(key => isConflictField(key));
  if (hasUnknownFactField && Object.keys(depicted).length === 0) reviewReasons.push('depicted_facts_unknown');
  if (reviewReasons.length > 0) {
    return {
      classification: 'needs_review', hit_fields: [], confidence: 'deterministic',
      reason: [...new Set(reviewReasons)].join(','), evidence, rule_version: ruleVersion, model_version: null,
    };
  }
  // 3) 纠正依据/重做后：所有可核对的事实字段逐项与新确认值一致、且无不确定项 → 无需更新。
  //    这是确定性逐字段比对（evidence 全 consistent），不是「AI 无依据判无需更新」，
  //    也不改历史依赖；仍冲突的场景已在第 1 步判 must_update 并阻断导出。
  const comparableFactKeys = Object.keys(newFacts)
    .filter(key => isConflictField(key) && Object.hasOwn(depicted, key));
  const factsConsistent = comparableFactKeys.length > 0
    && evidence.some(item => item.verdict === 'consistent')
    && evidence.every(item => item.verdict !== 'direct_conflict');
  if (factsConsistent) {
    return {
      classification: 'no_update', hit_fields: [], confidence: 'deterministic',
      reason: 'facts_consistent', evidence, rule_version: ruleVersion, model_version: null,
    };
  }
  // 4) 无需更新：仅内部备注变化，且确认不被画面/文案引用。
  const onlyInternal = changedFields.length > 0
    && changedFields.every(field => isInternalNoteField(field))
    && content.referenced_by_picture_or_text !== true;
  if (onlyInternal) {
    return {
      classification: 'no_update', hit_fields: [], confidence: 'deterministic',
      reason: 'internal_note_only', evidence, rule_version: ruleVersion, model_version: null,
    };
  }
  // 5) 其它（有变化但无冲突、又非纯内部备注）保守进 needs_review，不自动宣称可用。
  return {
    classification: 'needs_review', hit_fields: [], confidence: 'deterministic',
    reason: changedFields.length ? 'unclassified_change_requires_review' : 'no_change_but_manual_review',
    evidence, rule_version: ruleVersion, model_version: null,
  };
}

/** 登记一个内容/图版本（append-only：绑定旧商品版本不变，替换须新增版本）。 */
export function registerContent(data, {
  tenantId, projectId, contentVersionId, boundSpuVersion = null, skuCode = null,
  depictedFacts = {}, specSnapshotPresent = true, dependenciesComplete = true,
  referencedByPictureOrText = true, contentHash = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const cvId = asText(contentVersionId);
  if (!cvId) return { ok: false, code: 'IMPACT_CONTENT_ID_REQUIRED' };
  if (depictedFacts && (typeof depictedFacts !== 'object' || Array.isArray(depictedFacts))) {
    return { ok: false, code: 'IMPACT_DEPICTED_FACTS_INVALID' };
  }
  // 同一业务 content_version_id 在同一租户内不可重复登记（append-only 版本链由调用方另给新 id）。
  const duplicate = Object.values(data.v2_content_versions)
    .find(row => row.tenant_id === tenantId && row.content_version_id === cvId);
  if (duplicate) return { ok: false, code: 'IMPACT_CONTENT_DUPLICATE', content_version_id: cvId };
  const record = {
    id: newId('vcv'), tenant_id: tenantId, project_id: asText(projectId) || null,
    content_version_id: cvId,
    bound_spu_version: Number.isInteger(boundSpuVersion) ? boundSpuVersion : null,
    sku_code: skuCode === null ? null : asText(skuCode) || null,
    depicted_facts: { ...depictedFacts },
    spec_snapshot_present: specSnapshotPresent !== false,
    dependencies_complete: dependenciesComplete !== false,
    referenced_by_picture_or_text: referencedByPictureOrText !== false,
    content_hash: asText(contentHash) || null,
    status: 'current', immutable: true,
    created_by: actorId, created_at: nowAt(at),
  };
  data.v2_content_versions[record.id] = record;
  return { ok: true, content: { ...record } };
}

export function findContent(data, tenantId, contentVersionId) {
  return Object.values(data.v2_content_versions ?? {})
    .find(row => row.tenant_id === tenantId && row.content_version_id === contentVersionId) ?? null;
}

/**
 * 创建「影响分析请求」：在单个 draft 内追加一条带 W07 标记的 catalog_events 影响分析事件
 * （承接 W03-R2 的真实异步消费）+ 一条 pending v2_worker_jobs 作业。
 * 不改写 W03 已发布的任何事件；W03 自身发布产生的事件（无 worker 标记）默认不被 worker 扫描。
 */
export function requestImpactAnalysis(data, {
  tenantId, projectId, contentVersions = [], newFacts = {}, changedFields = [],
  changeVersion = null, actorId = 'system', at = new Date(),
  failUntilAttempt = 0, source = 'impact_analysis', eventId = null,
} = {}) {
  ensureTables(data);
  if (!Array.isArray(contentVersions) || contentVersions.length === 0) {
    return { ok: false, code: 'IMPACT_REQUEST_INVALID', reason: 'content_versions 不能为空' };
  }
  if (newFacts && (typeof newFacts !== 'object' || Array.isArray(newFacts))) {
    return { ok: false, code: 'IMPACT_REQUEST_INVALID', reason: 'new_facts 必须是对象' };
  }
  const ids = [];
  for (const cv of contentVersions) {
    if (typeof cv === 'object' && cv !== null && cv.content_version_id) {
      const registered = registerContent(data, {
        tenantId, projectId, contentVersionId: cv.content_version_id,
        boundSpuVersion: cv.bound_spu_version, skuCode: cv.sku_code,
        depictedFacts: cv.depicted_facts ?? {}, specSnapshotPresent: cv.spec_snapshot_present,
        dependenciesComplete: cv.dependencies_complete,
        referencedByPictureOrText: cv.referenced_by_picture_or_text,
        contentHash: cv.content_hash, actorId, at,
      });
      if (!registered.ok) return registered;
      ids.push(registered.content.content_version_id);
    } else if (typeof cv === 'string' && cv.trim()) {
      ids.push(cv.trim());
    } else {
      return { ok: false, code: 'IMPACT_REQUEST_INVALID', reason: 'content_versions 项需为合法对象或已登记 id' };
    }
  }
  const cevId = eventId ?? newId('cev');
  const event = {
    id: cevId, schema_version: 1, tenant_id: tenantId, project_id: asText(projectId) || null,
    change_order_id: null, published_version_id: null,
    kind: 'impact_analysis_requested', status: 'pending',
    payload: {
      worker: 'v2-async', source,
      content_version_ids: ids, changed_fields: [...changedFields],
      change_version: changeVersion,
      note: 'W07 影响分析请求事件：由真实异步 worker 消费，失败可重跑；不改变版本已发布事实',
    },
    created_by: actorId, created_at: nowAt(at), settled_at: null, settle_note: null,
  };
  // 只有 W07 自建请求才追加事件；bridge 已有事件时不重复写。
  if (!eventId) {
    if (!data.catalog_events) data.catalog_events = {};
    data.catalog_events[event.id] = event;
  }
  const job = {
    id: newId('vwj'), tenant_id: tenantId, project_id: asText(projectId) || null,
    source, event_id: event.id, event_ref: event.id,
    status: 'pending', lease: null, lease_epoch: 0,
    attempts: 0, max_attempts: 3,
    payload: {
      content_version_ids: ids, new_facts: { ...newFacts },
      changed_fields: [...changedFields], change_version: changeVersion,
      rule_version: IMPACT_RULE_VERSION, fail_until_attempt: Number.isInteger(failUntilAttempt) ? failUntilAttempt : 0,
    },
    last_error: null, result: null, history: [],
    created_by: actorId, created_at: nowAt(at), settled_at: null, terminal_reason: null,
  };
  data.v2_worker_jobs[job.id] = job;
  return {
    ok: true, event_id: event.id, job_id: job.id, status: 'pending_analysis',
    content_version_ids: ids, rule_version: IMPACT_RULE_VERSION,
    note: '请求已入队，真实异步 worker 将自动消费；分析期间显示待分析，不视为无需更新',
  };
}

/** 写入一条评估结论（append-only；多次结论保留，不修改历史记录）。 */
export function writeAssessment(data, {
  tenantId, projectId, eventId, jobId, contentVersionId, oldContentVersion,
  boundSpuVersion, changeVersion, classification: classified, attempt = 1,
  humanConclusion = null, supersedes = null, actorId = 'system', at = new Date(),
} = {}) {
  ensureTables(data);
  const record = {
    id: newId('via'), tenant_id: tenantId, project_id: asText(projectId) || null,
    event_id: eventId, job_id: jobId,
    content_version_id: contentVersionId, old_content_version: oldContentVersion ?? contentVersionId,
    bound_spu_version: boundSpuVersion ?? null, change_version: changeVersion ?? null,
    classification: classified.classification,
    classification_label: IMPACT_CLASSIFICATION_LABELS[classified.classification],
    hit_fields: [...classified.hit_fields], evidence: structuredClone(classified.evidence),
    reason: classified.reason, confidence: classified.confidence,
    rule_version: classified.rule_version, model_version: null,
    human_conclusion: humanConclusion ? structuredClone(humanConclusion) : null,
    supersedes, superseded_by: null, attempt,
    immutable: true, created_by: actorId, created_at: nowAt(at),
  };
  data.v2_impact_assessments[record.id] = record;
  if (supersedes && data.v2_impact_assessments[supersedes]) {
    data.v2_impact_assessments[supersedes].superseded_by = record.id;
  }
  return record;
}

/** 某内容版本的最新有效结论（按 created_at + id；人工结论记录优先视作最新处置，但分类以最新重评为准）。 */
export function latestAssessment(data, tenantId, contentVersionId) {
  const rows = Object.values(data.v2_impact_assessments ?? {})
    .filter(row => row.tenant_id === tenantId && row.content_version_id === contentVersionId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
  return rows.length ? rows[rows.length - 1] : null;
}

export function listAssessments(data, tenantId, { contentVersionId = null, eventId = null, limit = 100 } = {}) {
  const rows = Object.values(data.v2_impact_assessments ?? {})
    .filter(row => row.tenant_id === tenantId)
    .filter(row => contentVersionId === null || row.content_version_id === contentVersionId)
    .filter(row => eventId === null || row.event_id === eventId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(row => presentAssessment(row));
  return { ok: true, assessments: rows, count: rows.length };
}

export function presentAssessment(row) {
  if (!row) return null;
  return {
    assessment_id: row.id, tenant_id: row.tenant_id, project_id: row.project_id,
    event_id: row.event_id, job_id: row.job_id,
    content_version_id: row.content_version_id, old_content_version: row.old_content_version,
    bound_spu_version: row.bound_spu_version, change_version: row.change_version,
    classification: row.classification, classification_label: row.classification_label,
    hit_fields: [...row.hit_fields], evidence: structuredClone(row.evidence),
    reason: row.reason, confidence: row.confidence,
    rule_version: row.rule_version, model_version: row.model_version,
    human_conclusion: row.human_conclusion ? structuredClone(row.human_conclusion) : null,
    supersedes: row.supersedes, superseded_by: row.superseded_by,
    attempt: row.attempt, immutable: true, created_at: row.created_at, created_by: row.created_by,
  };
}

const WAIVER_MIN_REASON = 8;
const WAIVER_ROLES = Object.freeze(['shop_owner', 'admin']);

/**
 * 人工豁免：仅 needs_review 可豁免，需理由 + 店主/管理员权限 + 审计，写 append-only 新结论。
 * **must_update（明确事实冲突）不能仅改标签绕过**（R06），必须走 correct 纠正依据/重做。
 */
export function waiveAssessment(data, {
  tenantId, assessmentId, reason, actorV2Role, actorId = 'system', at = new Date(),
} = {}) {
  const row = data.v2_impact_assessments?.[assessmentId] ?? null;
  if (!row || row.tenant_id !== tenantId) return { ok: false, code: 'IMPACT_ASSESSMENT_NOT_FOUND' };
  if (!WAIVER_ROLES.includes(actorV2Role)) return { ok: false, code: 'IMPACT_WAIVER_FORBIDDEN' };
  if (row.classification === 'must_update') {
    return { ok: false, code: 'IMPACT_FACT_CONFLICT_WAIVER_FORBIDDEN', assessment_id: row.id };
  }
  if (row.classification !== 'needs_review') {
    return { ok: false, code: 'IMPACT_WAIVER_NOT_ALLOWED', classification: row.classification };
  }
  const text = asText(reason);
  if (text.length < WAIVER_MIN_REASON) return { ok: false, code: 'IMPACT_WAIVER_REASON_REQUIRED' };
  if (row.human_conclusion) return { ok: false, code: 'IMPACT_ALREADY_SETTLED', assessment_id: row.id };
  const conclusion = { type: 'waived', reason: text, by: actorId, v2_role: actorV2Role, at: nowAt(at) };
  const record = writeAssessment(data, {
    tenantId, projectId: row.project_id, eventId: row.event_id, jobId: row.job_id,
    contentVersionId: row.content_version_id, oldContentVersion: row.old_content_version,
    boundSpuVersion: row.bound_spu_version, changeVersion: row.change_version,
    classification: { ...row, classification: 'no_update', hit_fields: [], evidence: row.evidence,
      reason: 'human_waiver', confidence: 'human', rule_version: row.rule_version },
    attempt: row.attempt, humanConclusion: conclusion, supersedes: row.id, actorId, at,
  });
  return { ok: true, assessment: presentAssessment(record), waived: true, note: '已留审计；明确事实冲突不得豁免' };
}

/**
 * 纠正依据/重做：must_update 必须提供纠正后的 depicted_facts，服务端新增内容版本并按当前
 * new_facts 重新分类；若仍冲突则导出闸口继续阻断。不是「改标签」，是真的换依据。
 */
export function correctImpact(data, {
  tenantId, assessmentId, correctedFacts, newFacts, correctedVersionId,
  actorId = 'system', at = new Date(),
} = {}) {
  const row = data.v2_impact_assessments?.[assessmentId] ?? null;
  if (!row || row.tenant_id !== tenantId) return { ok: false, code: 'IMPACT_ASSESSMENT_NOT_FOUND' };
  if (!correctedFacts || typeof correctedFacts !== 'object' || Array.isArray(correctedFacts)) {
    return { ok: false, code: 'IMPACT_CORRECTION_INVALID' };
  }
  const cvId = asText(correctedVersionId) || `${row.content_version_id}-corrected-${row.attempt + 1}`;
  const registered = registerContent(data, {
    tenantId, projectId: row.project_id, contentVersionId: cvId,
    boundSpuVersion: row.bound_spu_version, depictedFacts: correctedFacts,
    specSnapshotPresent: true, dependenciesComplete: true,
    referencedByPictureOrText: true, actorId, at,
  });
  if (!registered.ok) return registered;
  const facts = newFacts && typeof newFacts === 'object' && !Array.isArray(newFacts) ? newFacts : {};
  const classified = classifyContent({ content: registered.content, newFacts: facts, changedFields: [] });
  const record = writeAssessment(data, {
    tenantId, projectId: row.project_id, eventId: row.event_id, jobId: row.job_id,
    contentVersionId: cvId, oldContentVersion: row.content_version_id,
    boundSpuVersion: row.bound_spu_version, changeVersion: row.change_version,
    classification: classified, attempt: row.attempt + 1,
    humanConclusion: { type: 'corrected', corrected_facts: { ...correctedFacts }, by: actorId, at: nowAt(at) },
    supersedes: row.id, actorId, at,
  });
  return {
    ok: true, assessment: presentAssessment(record), corrected_content_version_id: cvId,
    still_conflicted: classified.classification === 'must_update',
    note: '纠正依据后重新分类；仍冲突则继续阻断导出，历史结论保留',
  };
}

/**
 * 导出闸口（R06「必须更新阻止按当前可用内容新导出」+ R11「影响分析确认冲突的旧图不允许作为当前商品内容导出」）。
 * 无评估/pending → 待分析阻断；needs_review 未豁免 → 需人工；must_update → 事实冲突阻断；no_update/waived/corrected-ok → 允许。
 */
export function assertExportable(data, { tenantId, contentVersionId } = {}) {
  const content = findContent(data, tenantId, contentVersionId);
  if (!content) return { ok: false, code: 'IMPACT_CONTENT_NOT_FOUND' };
  const latest = latestAssessment(data, tenantId, contentVersionId);
  if (!latest) return { ok: false, code: 'IMPACT_ANALYSIS_PENDING', content_version_id: contentVersionId };
  if (latest.classification === 'must_update') {
    return {
      ok: false, code: 'IMPACT_CONFLICT_EXPORT_BLOCKED', content_version_id: contentVersionId,
      hit_fields: [...latest.hit_fields], assessment_id: latest.id,
      note: '事实冲突旧图禁止作为当前商品内容新导出；可查看历史或纠正依据后重评',
    };
  }
  if (latest.classification === 'needs_review' && !latest.human_conclusion) {
    return { ok: false, code: 'IMPACT_REVIEW_REQUIRED', content_version_id: contentVersionId, assessment_id: latest.id };
  }
  return { ok: true, content_version_id: contentVersionId, classification: latest.classification, assessment_id: latest.id };
}

/** 内容版本对外视图（含历史可读）。 */
export function presentContent(row) {
  if (!row) return null;
  return {
    id: row.id, tenant_id: row.tenant_id, project_id: row.project_id,
    content_version_id: row.content_version_id, bound_spu_version: row.bound_spu_version,
    sku_code: row.sku_code, depicted_facts: structuredClone(row.depicted_facts),
    spec_snapshot_present: row.spec_snapshot_present, dependencies_complete: row.dependencies_complete,
    referenced_by_picture_or_text: row.referenced_by_picture_or_text,
    content_hash: row.content_hash, status: row.status, immutable: true,
    created_at: row.created_at, created_by: row.created_by,
  };
}

export function listContents(data, tenantId, { limit = 100 } = {}) {
  const rows = Object.values(data.v2_content_versions ?? {})
    .filter(row => row.tenant_id === tenantId)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map(row => presentContent(row));
  return { ok: true, contents: rows, count: rows.length };
}
