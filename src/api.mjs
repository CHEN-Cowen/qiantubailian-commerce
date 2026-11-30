import { compileRevisionInstruction, describeVisualColor, formatFactText } from './execution.mjs';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ApiError, toApiError } from './errors.mjs';
import {
  buildErrorBody, ERROR_CATALOG, TASK_STATES, TASK_STAGES, TASK_TRANSITIONS,
  CANCEL_FLAG, RECONCILE_FLAG, lookupErrorCode,
} from './v2/error-contract.mjs';
import {
  V2_ROLES, ROLE_ALIASES, V2_OPERATIONS, V2_OPERATION_LABELS,
  normalizeV2Role, decideV2, v2RoleMatrix,
} from './v2/role-contract.mjs';
import {
  INVITATION_DEFAULT_TTL_MS, INVITATION_MIN_TTL_MS, V2_ROLE_TO_LEGACY,
  workspaceTypeOf, resolveV2Role, principalOf, checkAccountPrincipal,
  makeInvitation, invitationStatus, invitationView, validateInvitationCreate,
  planInvitationAccept, planV2MemberChange, revokeSessionsForMember, v2OperationForAction,
  OWNER_TRANSFER_DEFAULT_TTL_MS, OWNER_TRANSFER_MIN_TTL_MS, OWNER_TRANSFER_DEMOTED_ROLE,
  makeOwnerTransfer, ownerTransferStatus, ownerTransferView,
  planOwnerTransferStart, planOwnerTransferAccept, planOwnerTransferReject, planOwnerTransferRevoke,
} from './v2/identity.mjs';
import {
  INHERITABLE_FIELDS, HASH_ALGORITHM, catalogHash,
  normalizeSpuFields, normalizeSkuFields, normalizeSkuOnly,
  validateSkuCode, skuCodeKey, duplicateSkuCodes,
  previewSpuChange, resolveEffective, makeSnapshotRecord,
} from './v2/spu-sku.mjs';
import {
  CHANGE_ORDER_STATES, canTransition, evaluateCheck, planPublish,
  planRestore, planArchive, planUnarchive, presentChangeOrder,
} from './v2/change-order-v2.mjs';
import {
  LEDGER_UNITS, LEDGER_UNIT_LABELS, appendV2Entry, v2BalanceOf, v2AllBalances, v2LedgerEntries,
} from './v2/ledger-v2.mjs';
import {
  V2_RATE_VERSION, DEFAULT_QUOTE_TTL_MS, quoteFromInput, presentQuote,
} from './v2/quote-v2.mjs';
import {
  submitTask, claimTask, heartbeatTask, completeItem, markTimeoutUnknown, releaseByPolicy,
  recordLateResult, applyTechnicalRetry, applyBusinessRevision, cancelTask, recordReview,
  getTask, listTasks, listAttempts, listOutboxEvents, publishOutboxEvent,
  DEFAULT_LEASE_TTL_MS, DEFAULT_RECONCILE_RELEASE_MS,
} from './v2/task-v2.mjs';
import {
  SOURCE_TYPES, SOURCE_TYPE_LABELS,
  ASSET_ROLES as V2_ASSET_ROLES, ASSET_ROLE_LABELS as V2_ASSET_ROLE_LABELS,
  FACT_SOURCE_TYPE, MERCHANT_ORIGIN, AI_ORIGIN, UPLOAD_STATES, REFERENCEABLE_STATE,
  ASSET_TABLES, V2_ASSET_LIMITS,
  validateAssetInput, createSourceAsset, beginAssetUpload, completeAssetUpload,
  failAssetUpload, replaceAssetVersion, assertReferenceable, assertFactEvidence,
  recordDependency, recordAiReference, archiveAsset,
  getAsset, getVersion, listAssets as listV2Assets, listVersions, listDependencies, listAiReferences,
  assetContentRef, presentAsset,
} from './v2/source-assets.mjs';
// V2-W06：游客会话、注册认领迁移与清理互斥。全部加 v2 前缀别名，
// 避免与 createApi 内部同名函数/常量冲突（DECISIONS X19/X20）。
import {
  GUEST_TABLES as V2_GUEST_TABLES,
  GUEST_ITEM_KINDS as V2_GUEST_ITEM_KINDS,
  normalizeGuestLimits as v2NormalizeGuestLimits,
  makeGuestSession as v2MakeGuestSession,
  resolveGuestByToken as v2ResolveGuestByToken,
  addGuestItem as v2AddGuestItem,
  listGuestItems as v2ListGuestItems,
  guestMigrationManifest as v2GuestMigrationManifest,
  planGuestClaim as v2PlanGuestClaim,
  applyMigration as v2ApplyMigration,
  runGuestCleanup as v2RunGuestCleanup,
  getMigration as v2GetMigration,
  presentGuestSession as v2PresentGuestSession,
  presentMigration as v2PresentMigration,
} from './v2/guest-session.mjs';
// V2-W07：内容影响分析、高清交付、真实异步 worker。全部加 v2 前缀别名，
// 避免与 createApi 内部同名函数/常量冲突（同 W06 的 X19/X20 口径）。
import {
  W07_TABLES as V2_W07_TABLES,
  IMPACT_CLASSIFICATIONS as V2_IMPACT_CLASSIFICATIONS,
  IMPACT_CLASSIFICATION_LABELS as V2_IMPACT_CLASSIFICATION_LABELS,
  IMPACT_RULE_VERSION as V2_IMPACT_RULE_VERSION,
  IMPACT_RULE_NOTE as V2_IMPACT_RULE_NOTE,
  FACT_CONFLICT_KEYS as V2_FACT_CONFLICT_KEYS,
  requestImpactAnalysis as v2RequestImpactAnalysis,
  listAssessments as v2ListAssessments,
  waiveAssessment as v2WaiveAssessment,
  correctImpact as v2CorrectImpact,
  assertExportable as v2AssertExportable,
  listContents as v2ListContents,
} from './v2/impact-analysis.mjs';
import {
  createDelivery as v2CreateDelivery,
  getDelivery as v2GetDelivery,
  reissueCredential as v2ReissueCredential,
  fetchDelivery as v2FetchDelivery,
  listDeliveries as v2ListDeliveries,
} from './v2/delivery.mjs';
import {
  WORKER_SOURCES as V2_WORKER_SOURCES,
  createAsyncWorker as v2CreateAsyncWorker,
  listJobs as v2ListWorkerJobs,
  listRuns as v2ListWorkerRuns,
  rerunJob as v2RerunWorkerJob,
  enqueueBridgeJob as v2EnqueueBridgeJob,
  enqueueOutboxJob as v2EnqueueOutboxJob,
} from './v2/async-worker.mjs';
// V2-W08：P0-05 基础文生图生产链（R07 / R08 基础 / T07）。全部加 v2 前缀别名，
// 避免与 createApi 内部同名函数/常量冲突（同 W06/W07 的 X19/X20 口径）。
import {
  W08_TABLES as V2_W08_TABLES,
  DEFAULT_MAX_GENERATION_ATTEMPTS as V2_MAX_GENERATION_ATTEMPTS,
  PRODUCTION_RULE_VERSION as V2_PRODUCTION_RULE_VERSION,
  REVIEW_RULE_VERSION as V2_REVIEW_RULE_VERSION,
  PRODUCTION_CAPABILITY_MATRIX as V2_PRODUCTION_CAPABILITY_MATRIX,
  productionContract as v2ProductionContract,
  createProductionJob as v2CreateProductionJob,
  runGeneration as v2RunGeneration,
  runDeterministicReview as v2RunDeterministicReview,
  confirmProduction as v2ConfirmProduction,
  getJob as v2GetProductionJob,
  listJobs as v2ListProductionJobs,
  listGenerations as v2ListProductionGenerations,
  listReviews as v2ListProductionReviews,
  listOutputs as v2ListProductionOutputs,
  getOutput as v2GetProductionOutput,
  presentJob as v2PresentProductionJob,
  presentOutput as v2PresentProductionOutput,
} from './v2/production.mjs';
// V2-W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级（R11 / T13 / T15）。
// 全部加 v2 前缀别名，避免与 createApi 内部同名函数/常量冲突（同 W06/W07/W08 口径）。
import {
  W09_TABLES as V2_W09_TABLES,
  SUBSCRIPTION_RULE_VERSION as V2_SUBSCRIPTION_RULE_VERSION,
  RECONCILIATION_RULE_VERSION as V2_RECONCILIATION_RULE_VERSION,
  ORDER_STATES as V2_ORDER_STATES,
  PAYMENT_EVENT_TYPES as V2_PAYMENT_EVENT_TYPES,
  UNFROZEN_FIELDS as V2_UNFROZEN_FIELDS,
  EXPIRED_ALLOWED_OPERATIONS as V2_EXPIRED_ALLOWED_OPERATIONS,
  EXPIRED_DENIED_OPERATIONS as V2_EXPIRED_DENIED_OPERATIONS,
  subscriptionContract as v2SubscriptionContract,
  upsertPlanVersion as v2UpsertPlanVersion,
  listPlanVersions as v2ListPlanVersions,
  getPlanVersion as v2GetPlanVersion,
  createOrder as v2CreateSubscriptionOrder,
  getOrder as v2GetSubscriptionOrder,
  listOrders as v2ListSubscriptionOrders,
  requestCheckout as v2RequestSubscriptionCheckout,
  settlePaymentNotification as v2SettlePaymentNotification,
  requestRefund as v2RequestSubscriptionRefund,
  evaluateExpiry as v2EvaluateSubscriptionExpiry,
  operationAllowedAfterExpiry as v2SubscriptionOperationAllowed,
  buildReconciliation as v2BuildReconciliation,
  getReconciliation as v2GetReconciliation,
  listReconciliations as v2ListReconciliations,
  listPaymentEvents as v2ListPaymentEvents,
  listEntitlements as v2ListEntitlements,
  v2SandboxPaymentProvider as v2MakeSandboxPaymentProvider,
} from './v2/subscription.mjs';
// V2-W10：P0-09 存量迁移演练（映射计划 / 批次断点 / 四类对账 / T17 重跑 / T18 回滚）。
// 全部加 v2 前缀别名，避免与 createApi 内部同名函数/常量冲突（同 W06–W09 口径）。
import {
  migrationContract as v2MigrationContract,
  sampleLegacyFixture as v2MakeMigrationFixture,
  buildMigrationPlan as v2BuildMigrationPlan,
  applyMigrationBatch as v2ApplyMigrationBatch,
  rerunMigrationBatch as v2RerunMigrationBatch,
  verifyMigration as v2VerifyMigration,
  simulateCutover as v2SimulateCutover,
  planRollback as v2PlanRollback,
  getMigrationJob as v2GetMigrationJob,
  listMigrationJobs as v2ListMigrationJobs,
  listMigrationMaps as v2ListMigrationMaps,
  listQuarantine as v2ListMigrationQuarantine,
  listMigrationCheckpoints as v2ListMigrationCheckpoints,
  getMigrationReport as v2GetMigrationReport,
  listMigrationReports as v2ListMigrationReports,
} from './v2/migration.mjs';
// V2-W11：P0-10 前后端贯通切片（只读契约/状态 + 刷新恢复 + 只读上线开关 + append-only 审计）。
// 全部加 v2 前缀别名，避免与 createApi 内部同名函数/常量冲突（同 W06–W10 口径）。
// 只写 3 张贯通表，不写 W01–W10 业务 V2 表、不改写 legacy、不触碰生产数据。
import {
  continuityContract as v2ContinuityContract,
  consoleModules as v2ConsoleModules,
  rolloutState as v2RolloutState,
  attemptRolloutEnable as v2AttemptRolloutEnable,
  openConsoleSession as v2OpenConsoleSession,
  getConsoleSession as v2GetConsoleSession,
  listConsoleSessions as v2ListConsoleSessions,
  buildRecoverySnapshot as v2BuildRecoverySnapshot,
  putConsoleDraft as v2PutConsoleDraft,
  getConsoleDraft as v2GetConsoleDraft,
  listConsoleDrafts as v2ListConsoleDrafts,
  recordConsoleEvent as v2RecordConsoleEvent,
  listConsoleEvents as v2ListConsoleEvents,
} from './v2/continuity.mjs';
import {
  SESSION_COOKIE, SESSION_TTL_MS, assertLoginAllowed, clearAuthFailures, clearedSessionCookie,
  clientIp, createSession, findSession, makeAccountRecord, makeOwnerMember, makeTenantRecord,
  normalizeEmail, parseCookies, pruneAuthState, recordAuthFailure, revokeSession, sessionCookie,
  sessionView, throttleKey, throttleStatus, touchSession, validateRegistration, verifyPassword,
} from './auth.mjs';
import { IMAGE_TYPES, inspectImage } from './images.mjs';
import { createSubjectMask, normalizeSubjectBox } from './m06.mjs';
import {
  auditProductContext, buildContextBinding, inspectAssetUsability,
} from './product-context.mjs';
import { createOcrFromEnv, extractionCandidates } from './ocr.mjs';
import { PERCEPTION_KEYS, buildDirectionCards, recommendPerceptions, resolveVisualStrategy } from './perception.mjs';
import {
  PROFILE_LEVELS, PROFILE_SOURCES, applyPatch, emptyProfile, isProfileEmpty, profileKey,
  resolveProfiles, validateProfilePatch,
} from './visual-profile.mjs';
import { createVisualReviewerFromEnv } from './visual-review.mjs';
import {
  buildRevisionRequest, createRevisionPlannerFromEnv, loadRefinerRules,
  planRevisionAction, presentRevisionPlan,
} from './revision-planner.mjs';
import { prepareSubjectMask, renderSvgPng } from './raster.mjs';
import {
  ASSET_ROLES, LIMITS, activeAssets, computeReadiness, sha256,
  truthContentHash, validateFilename, validateProjectInput, validateRole, validateTruthInput,
} from './domain.mjs';
import { getTemplate, listChannelRules, listTemplates, matchChannelRule } from './catalog.mjs';
import {
  simplifiedSkuView, skuProfileContentHash, validateSkuProfilesInput, diffSkuProfiles,
} from './sku.mjs';
import {
  computeImpactList, deriveChangeStatus, diffIsEmpty, diffTruth, presentChange, quoteChange,
} from './change.mjs';
import { DEPENDENCY_KINDS, mergeManualEntries, presentDependency } from './depgraph.mjs';
import {
  AUTO_CLEAR_ACTION, CHECK_LAYERS, evaluateSkuChecks, presentCheckIssue,
  validateResolveInput,
} from './skucheck.mjs';
import {
  OUT_OF_SCOPE_CATEGORIES, QUESTION_CATEGORIES, QUESTION_RESULTS, QUESTION_LIMITS,
  analyzeQuestion, presentQuestionGroup, suggestCategory, validateQuestionInput,
} from './question.mjs';
import {
  EXPLAINER_KINDS, EXPLAINER_KIND_LABELS, applyExplainerEdits, auditExplainerPlan, buildExplainerPlan,
  dependencyEntriesFor, explainerPath, explainerStale, planFingerprint, presentExplainer,
  renderExplainerSvg, replacementListFor, validateExplainerFeedback, validateExplainerReview,
} from './explainer.mjs';
import { EXPORT_SCHEMA_VERSION, VISUAL_REVISION_MAX_ROUNDS, buildZip, exportRecordId, zipSha256 } from './m08.mjs';
import {
  assembleSpec, brandKitContentHash, computeSpecValidity, specContentHash, validateBrandKitInput,
} from './spec.mjs';
import { PRICE_VERSION, quoteFromSpec, quoteMatchesSpec, quoteStatus } from './pricing.mjs';
import { listCommercePlans as _listCommercePlans, commercePlanById as _commercePlanById, planSnapshot, expiryFromSnapshot } from './plans.mjs';
import { planById as legacyPlanById } from './m12.mjs'; // 旧 M12 内部 planById 保留（演示模式）

// 统一的 plan 解析：先查商业化 plans，找不到再查 M12 内部 plans（兼容既有演示测试）
function resolvePlanById(planId) {
  const commercial = _commercePlanById(planId);
  if (commercial) return commercial;
  const legacy = legacyPlanById(planId);
  if (legacy) return {
    id: legacy.id,
    name: legacy.name,
    kind: legacy.billable ? 'billable_legacy' : 'legacy_demo',
    credits: legacy.credits,
    products: legacy.seats ?? null,
    price_cents: legacy.price_cents,
    currency: legacy.currency ?? 'CNY',
    validity_days: null,
    auto_renew: false,
    rollover: false,
    includes_batch: false,
    priority_queue: false,
    seats: legacy.seats,
    note: legacy.note,
    terms: legacy.note,
  };
  return null;
}
// /api/plans 同时返回商业化 + legacy 演示 plan（向后兼容）
function listAllPlans() {
  const commercial = _listCommercePlans();
  return commercial;
}
import { appendEntry, balanceOf, grantExperienceCredits, ledgerEntries, refundableCreditsForOrder, sweepExpiredLots } from './credits.mjs';
import { RETRYABLE_CODES } from './provider.mjs';
import { createProviderFromEnv } from './providers/index.mjs';
import { createJobs, ACTIVE_STATES, TERMINAL_STATES } from './jobs.mjs';
import {
  MAX_CANARY_PERCENT, MIN_CANARY_PERCENT, DEFAULT_CANARY_THRESHOLDS, summarizeDataset,
  summarizeEvaluation, evaluateCanaryHealth, planCanary,
} from './m09.mjs';
import {
  buildDetailPage, checkDetailPageValidity, planPlatformDelivery,
} from './m10.mjs';
import {
  applyRecipeApproval, batchSummary, can, describePermissions, evaluateRecipeUseValidity, isRecipeVisible,
  makeRecipeVersion, planBatch, planMemberChange, previewImportRows,
  resolveRole, summarizeCatalogConsole, validateRecipeInput,
} from './m11.mjs';
import {
  BACKUP_FORMAT_VERSION, buildBackupManifest, buildExperimentReport, buildObservabilitySnapshot,
  evaluateFeedbackEligibility, evaluatePaymentCapability, mergeTenantSnapshot,
  previewOutcomeRows, summarizeFeedback, summarizeOutcomeMetrics, tenantSnapshot,
  validateFeedbackInput, validateOutcomeImportInput, verifyBackupManifest,
} from './m12.mjs';

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
// P3：能复用现有重生成流程执行的动作。其余动作（格式转换/缩画布/文字重排）本阶段没有安全入口，
// 规划可以建议，但服务端明确拒绝执行，避免"点了确认却做了另一件事"。
const EXECUTABLE_REVISION_ACTIONS = Object.freeze([
  'regenerate_image', 'regenerate_background', 'recompose_subject', 'recompose_text',
]);
const now = () => new Date().toISOString();
const fingerprintOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * M03 项目、素材与商品事实 + M04 模板、品牌套件、平台规则与 CommerceSpec
 * + M05 报价、额度账本与任务执行骨架（Provider 为确定性模拟，真实 Adapter 属 M06）。
 * 约束：
 * - 所有查询强制带租户条件；跨租户对象一律按不存在处理，避免泄漏对象是否存在。
 * - 事实版本与 spec 版本都只追加，不原地覆盖；写入用 base_version 乐观锁。
 * - 额度由服务端判定：预留不足不入队、不调供应商；同一操作键不重复结算。
 */
export function createApi({
  store,
  allowedTenants = ['tenant_demo'],
  defaultTenant = 'tenant_demo',
  defaultActor = 'demo_operator',
  maxUploadBytes = LIMITS.maxBytes,
  clock = () => new Date(),
  initialCredits = 0,
  attemptTimeoutMs = 30_000,
  maxConcurrency = 2,
  tickMs = 25,
  allowScenarioInjection = false,
  // M08：自动修订轮数上限可在测试或宿主侧收紧/放宽，默认 3
  revisionMaxRounds = 3,
  providerMaxConcurrency = 4,
  tenantMaxConcurrency = 2,
  unknownReconcileMs = null,
  // M06：Provider 可注入（测试或宿主自建 Adapter）；不注入时按环境变量选择，默认 mock
  provider: injectedProvider = null,
  // R04：OCR 可注入；不注入时按环境变量判断是否已配置
  ocr: injectedOcr = null,
  // P2：视觉评审可注入；不注入时按环境变量判断，未配置则评审项保持 unknown
  visualReviewer: injectedReviewer = null,
  // P3：修订规划可注入；不注入时按环境变量判断，未配置则使用确定性建议
  revisionPlanner: injectedPlanner = null,
  providerOptions = {},
  // M12：支付 Provider 默认未配置；只有宿主显式注入真实能力时才允许真实收款
  paymentProvider = null,
  // R01：演示身份只在非生产环境可用；生产默认拒绝未认证访问
  demoMode = true,
  sessionTtlMs = SESSION_TTL_MS,
  secureCookies = false,
  emailRecoveryConfigured = false,
  // V2-W02：邀请有效期可由宿主配置；店铺邀请过期策略当前仍属待冻结项 A02。
  invitationTtlMs = INVITATION_DEFAULT_TTL_MS,
  // V2-W06：游客保留期/上传与调用限额属 V04 待冻结，必须由宿主注入；
  // 未注入时使用测试保护值并标 testing:true，不冒充产品定值。
  guestLimits: injectedGuestLimits = null,
  // V2-W07：真实异步 worker 可由宿主注入（测试可替换）；不注入时由 createApi 自建，
  // 但**默认不自动 start**，由 server.mjs 的 listen()/close() 显式管理生命周期，
  // 避免 W01–W06 既有测试被额外定时器/写盘影响。
  v2Worker: injectedV2Worker = null,
} = {}) {
  if (!store) throw new Error('API 缺少存储实例');
  // V2-W06：V04 未冻结，所有游客限额与保留期由宿主注入；默认值仅为测试保护值。
  const guestLimitsCheck = v2NormalizeGuestLimits(injectedGuestLimits ?? {
    ttlMs: 6 * 60 * 60 * 1000, maxItems: 20, maxCalls: 20,
  });
  if (!guestLimitsCheck.ok) throw new Error('游客限额配置无效（V04 待冻结，需注入正整数 ttlMs/maxItems/maxCalls）');
  const guestLimits = guestLimitsCheck.limits;
  if (!Array.isArray(allowedTenants) || allowedTenants.length === 0) throw new Error('API 租户配置无效');
  if (!Number.isInteger(initialCredits) || initialCredits < 0) throw new Error('初始额度配置无效');
  if (!Number.isInteger(invitationTtlMs) || invitationTtlMs < INVITATION_MIN_TTL_MS) throw new Error('邀请有效期配置无效');
  if (process.env.NODE_ENV === 'production' && demoMode === true) throw new Error('生产环境不允许开启演示身份');
  const resolvedProvider = injectedProvider
    ? {
      provider: injectedProvider,
      mode: 'injected',
      acceptance: injectedProvider.capabilities?.().acceptance ?? 'not_verified',
      note: '外部注入的 Provider；验收状态由注入方负责',
    }
    : createProviderFromEnv(process.env, providerOptions);
  const provider = resolvedProvider.provider;
  const providerInfo = {
    mode: resolvedProvider.mode,
    acceptance: resolvedProvider.acceptance,
    note: resolvedProvider.note,
  };
  // R04/E04：OCR 适配器在 api 作用域保留一份（E04 三层核对的视觉层直接调用），
  // 与注入 jobs 的是同一实例；未配置（null）时视觉项保持未知，绝不伪造已核对。
  const ocrAdapter = injectedOcr ?? createOcrFromEnv(process.env);
  // P2：视觉评审适配器与注入 jobs 的是同一实例；未配置时报告会明确写"未配置"，不伪造看图结论
  const visualReviewer = injectedReviewer ?? createVisualReviewerFromEnv(process.env);
  const visualReviewInfo = {
    configured: visualReviewer.configured === true,
    mode: visualReviewer.mode ?? 'not_configured',
    acceptance: visualReviewer.acceptance ?? 'not_available',
    model: visualReviewer.model ?? null,
    note: visualReviewer.note ?? null,
  };
  // P3：修订规划器与注入的是同一实例；未配置时只输出确定性建议，不调用模型
  const revisionPlanner = injectedPlanner ?? createRevisionPlannerFromEnv(process.env);
  const revisionPlannerInfo = {
    configured: revisionPlanner.configured === true,
    mode: revisionPlanner.mode ?? 'not_configured',
    acceptance: revisionPlanner.acceptance ?? 'not_available',
    model: revisionPlanner.model ?? null,
    note: revisionPlanner.note ?? null,
    // 阶段 3 的边界：规划只产出建议，执行必须人工确认；不启用自动循环
    auto_loop: false,
    requires_confirmation: true,
    executable_actions: [...EXECUTABLE_REVISION_ACTIONS],
  };
  const jobs = createJobs({
    store, provider, clock, initialCredits, attemptTimeoutMs, maxConcurrency, tickMs, revisionMaxRounds,
    providerMaxConcurrency, tenantMaxConcurrency, unknownReconcileMs,
    // R04：注入 OCR 时才会对成品做真实文字核对，否则文字项保持 unknown
    ocr: ocrAdapter,
    // P2：注入视觉评审时才会对成品图追加评审项，否则既有检查与结论不变
    visualReviewer,
  });
  // M12：进程内指标只保留聚合计数，不记录请求体、素材或提示词
  const metrics = { total: 0, by_status: {}, errors: 0, by_error: {} };
  const startedAt = new Date(clock()).toISOString();
  const recordMetric = (status, body) => {
    metrics.total += 1;
    metrics.by_status[status] = (metrics.by_status[status] ?? 0) + 1;
    if (status >= 400) {
      metrics.errors += 1;
      const code = body?.error ?? 'UNKNOWN';
      metrics.by_error[code] = (metrics.by_error[code] ?? 0) + 1;
    }
  };

  publish.jobs = jobs;
  // V2-W07：const 声明必须在下方提前 return publish 之前，否则被提升的函数访问时落入 TDZ。
  // 真实异步 worker 默认不自动 start；server.mjs listen() 显式 start、close() await stop()；
  // 测试可通过 createApp 返回的 app.v2Worker 显式 start / waitIdle。
  const v2Worker = injectedV2Worker ?? v2CreateAsyncWorker({ store, clock, tickMs });
  publish.v2Worker = v2Worker;
  publish.reconcilePayments = async () => {
    if (!paymentProvider) return;
    const orders = await store.read(data => Object.values(data.billing_orders).filter(o => o.real_money &&
      (o.status === 'pending_wechat_checkout' || o.refund_status === 'processing')).slice(0, 10));
    for (const order of orders) {
      try {
        if (order.refund_status === 'processing' && paymentProvider.queryRefund) {
          const result = await paymentProvider.queryRefund({ out_refund_no: order.refund_out_refund_no });
          await store.mutate(data => finishRefund(data, data.billing_orders[order.id], result));
        } else if (paymentProvider.queryOrder) {
          const result = await paymentProvider.queryOrder({ out_trade_no: order.out_trade_no });
          if (result.trade_state === 'SUCCESS') {
            await store.mutate(data => settlePayment(data, data.billing_orders[order.id], result, 'payment_recovery'));
          } else if (order.expires_at && Date.parse(order.expires_at) <= new Date(clock()).getTime() && paymentProvider.closeOrder) {
            let closed = await paymentProvider.closeOrder({ out_trade_no: order.out_trade_no });
            if (closed.trade_state === 'SUCCESS') closed = await paymentProvider.queryOrder({ out_trade_no: order.out_trade_no });
            await store.mutate(data => {
              const current = data.billing_orders[order.id];
              if (closed.trade_state === 'SUCCESS') return settlePayment(data, current, closed, 'payment_recovery');
              if (closed.closed !== false && current.status === 'pending_wechat_checkout') {
                current.status = 'wechat_closed'; current.wechat_trade_state = 'CLOSED';
              }
            });
          }
        }
      } catch (error) {
        await store.mutate(data => { data.billing_orders[order.id].reconcile_error = error.message; });
      }
    }
  };
  publish.provider = { ...providerInfo, capabilities: () => provider.capabilities() };
  publish.credits = { balanceOf: tenantId => store.read(data => balanceOf(data, tenantId, { initialCredits })) };
  // 暴露 drain：关闭服务时先排空写队列，再让调用方清理数据目录
  publish.drain = () => (typeof store.drain === 'function' ? store.drain() : Promise.resolve());
  const backupDirOf = backupId => path.join(store.dir, 'backups', backupId);
  // R01：状态变更方法集合。createApi 在下方提前 return publish，所有 const 声明必须在此之前，
  // 否则被提升的函数访问时会处于暂时性死区（ReferenceError）。
  const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  // E04：一次核对最多识别的版本数。OCR/视觉是有成本服务，超出预算的版本保持未知。
  // 声明必须位于上方提前 return publish 之前，否则处理器执行时处于暂时性死区。
  const SKU_CHECK_OCR_BUDGET = 8;
  // E06：说明图本身是免费确定性排版；没有合法照片而要照片时只报价，不自动生成、不扣费。
  const EXPLAINER_PHOTO_QUOTE = Object.freeze({
    price_version: 'finished-image.1', estimated_credits: 1, max_credits: 1, regenerate_count: 1,
    note: '说明图为免费排版；需要新照片时按单张成品计价，请先确认报价再另行发起生成。',
  });

  return publish;

  async function publish(req, res, route, send) {
    const tracked = (status, body, type, extraHeaders) => {
      recordMetric(status, body);
      return send(status, body, type, extraHeaders);
    };
    try {
      await dispatch(req, res, route, tracked);
    } catch (error) {
      const failure = toApiError(error);
      // 非预期错误必须留痕但不外泄细节（NFR-05）；Apierror 属于业务分支，不打堆栈
      if (failure.status >= 500) {
        console.error('[api] 未预期错误', route, failure.code, error?.stack ?? error?.message ?? error);
      }
      if (res.headersSent) { res.destroy(); return; }
      if (failure.allow) res.setHeader('Allow', failure.allow);
      // V2.0 W01：统一错误契约。保留 error/message/details 兼容字段，
      // 补齐 R10 要求的 code/action/retryable/trace_id/field；不外泄堆栈或密钥。
      const body = buildErrorBody(failure);
      tracked(failure.status, body);
    }
  }

  /**
   * M-V1：感知方向推荐（纯计算）。
   *
   * 边界：
   * - 不接受图片，也不声称分析过图片；只按传入的档案字段做确定性匹配。
   * - 不写 store、不产生账本记录、不缓存：同一入参永远同一结果。
   * - limit 非法直接 422，不静默截断。
   */
  async function recommendPerceptionRoute(req, send) {
    const body = await readJson(req).catch(() => ({}));
    const rawLimit = body.limit === undefined ? 3 : body.limit;
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > PERCEPTION_KEYS.length) {
      throw new ApiError(422, 'INVALID_LIMIT', `limit 必须是 1 到 ${PERCEPTION_KEYS.length} 之间的整数`);
    }
    const text = value => (typeof value === 'string' ? value : '');
    const recommendation = recommendPerceptions({
      category: text(body.category),
      selling_points: body.selling_points,
      facts: Array.isArray(body.facts) ? body.facts : undefined,
      price_positioning: text(body.price_positioning),
      purpose: text(body.purpose),
    }, { limit });
    const deck = buildDirectionCards(recommendation, { limit });
    send(200, {
      ...deck,
      // 方向 → 背景/光线只由服务端映射，前端不复制一份规则。
      cards: deck.cards.map(card => ({
        ...card,
        strategy: resolveVisualStrategy(card.key)?.creative_direction ?? null,
        // 展示用中文色彩短语，与执行指令的【色彩】行同一真源（describeVisualColor）。
        color_label: describeVisualColor(resolveVisualStrategy(card.key)?.creative_direction?.color),
      })),
      basis: recommendation.basis,
    });
  }

  // ---------- M-V4 三级视觉偏好画像 ----------

  /**
   * scope 归属校验：不存在或跨租户一律 404（不泄漏存在性，与既有契约一致）。
   * brand 锚定品牌套件；product 锚定项目；task 锚定 run（M-V5 修订链路写入，这里先支持存储）。
   */
  function assertProfileScope(data, ctx, level, scopeId) {
    if (level === 'brand') return findBrandKit(data, ctx, scopeId);
    if (level === 'product') return findProject(data, ctx, scopeId);
    const run = data.runs?.[scopeId];
    if (!run || run.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
    return run;
  }

  /** M-V4：查看画像列表（租户内全部，条目很小，不做分页）。 */
  function listVisualProfilesRoute(ctx, send) {
    return store.read(data => {
      const items = Object.values(data.visual_profiles)
        .filter(profile => profile.tenant_id === ctx.tenantId)
        .map(profile => ({ ...profile }));
      send(200, {
        items,
        note: '画像逐字段记录来源；「AI 建议，未确认」不等于你确认过的偏好。',
      });
    });
  }

  /**
   * M-V4：按项目解析生效画像（brand + product；task 级按 run 锚定，在修订链路里合并）。
   * 品牌套件未指定或不属于租户时只降级不报错——读端点不泄漏套件存在性。
   */
  function resolveVisualProfileRoute(ctx, query, send) {
    const projectId = String(query?.get('project_id') ?? '').trim();
    const brandKitId = String(query?.get('brand_kit_id') ?? '').trim();
    if (!projectId) throw new ApiError(422, 'INVALID_PROJECT', 'project_id 必填');
    return store.read(data => {
      const project = findProject(data, ctx, projectId);
      const product = data.visual_profiles[profileKey('product', project.id)] ?? null;
      let brand = null;
      if (brandKitId) {
        const found = data.visual_profiles[profileKey('brand', brandKitId)];
        if (found && found.tenant_id === ctx.tenantId) brand = found;
      }
      const effectiveBrand = isProfileEmpty(brand) ? null : brand;
      const effectiveProduct = isProfileEmpty(product) ? null : product;
      const resolved = resolveProfiles({ brand: effectiveBrand, product: effectiveProduct });
      send(200, {
        ...resolved,
        levels: { brand, product, task: null },
        rule_note: '画像逐字段按 任务 > 商品 > 品牌 取值并保留来源；AI 建议未经你确认不作为已确认偏好。',
      });
    });
  }

  /** M-V4：写入/更新画像。来源必填且只能三种；补丁字段非法 422，不静默丢弃。 */
  async function putVisualProfileRoute(ctx, req, send) {
    const body = await readJson(req).catch(() => ({}));
    const level = body?.level;
    const scopeId = typeof body?.scope_id === 'string' ? body.scope_id.trim() : '';
    const source = body?.source ?? 'user_confirmed';
    const patch = body?.patch ?? {};
    if (!PROFILE_LEVELS.includes(level)) {
      throw new ApiError(422, 'INVALID_LEVEL', `level 只能是 ${PROFILE_LEVELS.join(' / ')}`);
    }
    if (!scopeId) throw new ApiError(422, 'INVALID_SCOPE', 'scope_id 必填');
    if (!PROFILE_SOURCES.includes(source)) {
      throw new ApiError(422, 'INVALID_SOURCE', `source 只能是 ${PROFILE_SOURCES.join(' / ')}`);
    }
    const problems = validateProfilePatch(patch);
    if (problems.length > 0) {
      throw new ApiError(422, 'INVALID_PROFILE_PATCH', '画像字段不合法', { problems });
    }
    const result = await store.mutate(data => {
      assertProfileScope(data, ctx, level, scopeId);
      const key = profileKey(level, scopeId);
      const existing = data.visual_profiles[key] ?? null;
      const at = clock();
      const profile = existing ?? { ...emptyProfile(level, scopeId), tenant_id: ctx.tenantId, created_at: at };
      if (profile.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '画像不存在');
      const applied = applyPatch(profile, patch, { source, at });
      data.visual_profiles[key] = profile;
      return { profile, skipped: applied.skipped };
    });
    send(200, {
      saved: result.profile,
      skipped_fields: result.skipped,
      note: result.skipped.length > 0
        ? '部分字段你已确认过，AI 建议未覆盖；需要修改请先清除再保存。'
        : '画像已保存，逐字段来源见 sources。',
    });
  }

  /** M-V4：删除画像（编辑 UI 的"清除"）。删除也要求 scope 归属校验，防止探测。 */
  async function deleteVisualProfileRoute(ctx, level, scopeId, send) {
    if (!PROFILE_LEVELS.includes(level)) {
      throw new ApiError(422, 'INVALID_LEVEL', `level 只能是 ${PROFILE_LEVELS.join(' / ')}`);
    }
    const scope = typeof scopeId === 'string' ? scopeId.trim() : '';
    if (!scope) throw new ApiError(422, 'INVALID_SCOPE', 'scope_id 必填');
    await store.mutate(data => {
      assertProfileScope(data, ctx, level, scope);
      const existing = data.visual_profiles[profileKey(level, scope)];
      if (!existing || existing.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '画像不存在');
      delete data.visual_profiles[profileKey(level, scope)];
      return true;
    });
    send(200, { deleted: true, level, scope_id: scope });
  }

  async function dispatch(req, res, route, send) {
    const query = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
    const rest = route.split('/').filter(part => part !== '').slice(1);
    const method = req.method;
    if (rest.length === 0) throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    // R01：认证接口在解析身份之前处理（登录/注册本身还没有会话）
    if (rest[0] === 'auth') return handleAuth(req, res, rest, method, send);
    // V2-W02：接受邀请必须前置——受邀者此刻按定义还不是该空间成员，
    // 走 resolveContext 的「当前空间成员复核」会被正确拦截。此路由不使用 demo 身份，
    // 而是自备 findSession + account + CSRF 校验（acceptInvitationRoute 内），
    // 属于协议所需的最小前置，不是可复制的鉴权旁路（见 DECISIONS.md D13）。
    if (rest.length === 4 && rest[0] === 'v2' && rest[1] === 'invitations' && rest[3] === 'accept') {
      requireMethod(method, ['POST']);
      return acceptInvitationRoute(req, rest[2], send);
    }
    // V2-W14：店主转让的接受/拒绝同样必须前置——目标账户的会话可能仍属于其个人空间，
    // 需按转让记录自身的 tenant 定位（对称 D13 的邀请接受）。自备 会话 → 账户 → 同源 → CSRF 校验，
    // 不使用 demo 身份，也不是可复制的通用鉴权旁路：任何其它新增端点仍走统一主链。
    if (rest.length === 5 && rest[0] === 'v2' && rest[1] === 'workspace' && rest[2] === 'owner-transfer'
        && (rest[4] === 'accept' || rest[4] === 'reject')) {
      requireMethod(method, ['POST']);
      return ownerTransferDecisionRoute(req, rest[3], rest[4], send);
    }
    // V2-W06 / R01：游客会话端点无需注册即可调用，故前置到 resolveContext 之前。
    // 与 D13/X05 同口径：这不是可复制的鉴权旁路——不使用 demo 身份、不解析会话，
    // 自备 assertSameOrigin + 凭证哈希校验（明文凭证走 X-Guest-Token 头，绝不落盘）。
    // 登录后的认领/迁移查询/清理端点 rest[2] 不是 'sessions'，仍走下面的统一主链。
    if (rest[0] === 'v2' && rest[1] === 'guest' && rest[2] === 'sessions') {
      return guestPublicRoute(req, rest, method, send);
    }
    // V2-W02：微信支付回调是唯一允许前置的路由——支付网关不带会话凭证，
    // 验签/解密是服务端第一闸口（wechatNotifyRoute 内 verifyNotify），ctx 刻意传 null。
    // 这是支付协议所需，不是通用模式：任何新增端点都不得复制此前置旁路，
    // 必须走下面的 resolveContext → assertSameOrigin → assertCsrf → requireAction。
    if (rest.join('/') === 'billing/wechat/notify') {
      requireMethod(method, ['POST']);
      return wechatNotifyRoute(null, req, send);
    }
    // SSE 订阅走 EventSource，浏览器无法带自定义头，因此允许用 query 传租户
    const isEventStream = rest.length === 3 && rest[0] === 'runs' && rest[2] === 'events';
    const ctx = await resolveContext(req, { allowQueryTenant: isEventStream, query });
    assertSameOrigin(req);
    assertCsrf(req, ctx);
    // 统一权限闸口：主链路与商业化接口都由服务端角色矩阵判定，前端不能自授权
    const action = actionForRoute(rest, method);
    if (action) await requireAction(ctx, action);
    const [resource, projectId, section, third] = rest;

    // V2.0 W01：契约只读端点。角色由服务端 members/session 裁决，忽略任何客户端自报角色。
    if (resource === 'v2' && rest.length === 2 && rest[1] === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      const resolved = await store.read(data => roleOf(data, ctx));
      const v2Role = normalizeV2Role(resolved.role);
      const permissions = {};
      for (const operation of V2_OPERATIONS) permissions[operation] = decideV2(v2Role, operation);
      const errorCatalog = {};
      for (const [code, meta] of Object.entries(ERROR_CATALOG)) {
        errorCatalog[code] = { status: meta.status, action: meta.action, retryable: meta.retryable };
      }
      return send(200, {
        module: 'V2-W01',
        tenant_id: ctx.tenantId,
        workspace_id: ctx.tenantId,
        actor_id: ctx.actorId,
        mode: ctx.mode,
        role: resolved.role ?? null,
        v2_role: v2Role,
        bootstrap: resolved.bootstrap,
        roles: V2_ROLES,
        role_aliases: ROLE_ALIASES,
        operation_labels: V2_OPERATION_LABELS,
        role_matrix: v2RoleMatrix(),
        permissions,
        task_states: TASK_STATES,
        task_stages: TASK_STAGES,
        task_transitions: TASK_TRANSITIONS,
        cancel_flag: CANCEL_FLAG,
        reconcile_flag: RECONCILE_FLAG,
        error_catalog: errorCatalog,
        strict_permissions_note: 'W02 已完成三角色矩阵接入：session 模式敏感 action 叠加裁决，成员/邀请端点显式裁决；demo 身份为测试替身。',
        workspace_type: await store.read(data => workspaceTypeOf(data.tenants?.[ctx.tenantId])),
      });
    }

    // V2-W02：空间、邀请与成员（正式能力只在 session 模式开放）。
    if (resource === 'v2' && rest.length === 2 && rest[1] === 'workspace') {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      if (method === 'POST') return upgradeWorkspaceRoute(ctx, req, send);
      return workspaceRoute(ctx, send);
    }
    if (resource === 'v2' && rest[1] === 'invitations') {
      if (rest.length === 2) {
        if (method === 'POST') return createInvitationRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listInvitationsRoute(ctx, send);
      }
      if (rest.length === 4 && rest[3] === 'revoke') {
        requireMethod(method, ['POST']);
        return revokeInvitationRoute(ctx, rest[2], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'v2' && rest[1] === 'members') {
      if (rest.length === 2) {
        if (method === 'POST') return upsertV2MemberRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listV2MembersRoute(ctx, send);
      }
      if (rest.length === 3 && method === 'DELETE') return removeV2MemberRoute(ctx, rest[2], send);
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // V2-W14：店主转让的发起 / 查询 / 撤销走统一主链（接受、拒绝已在 dispatch 顶部前置）。
    // 写权限由端点内 requireV2Operation('manage_admins_transfer') 收紧到店主，不复制前置旁路。
    if (resource === 'v2' && rest[1] === 'workspace' && rest[2] === 'owner-transfer') {
      if (rest.length === 3) {
        if (method === 'POST') return startOwnerTransferRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listOwnerTransferRoute(ctx, send);
      }
      if (rest.length === 5 && rest[4] === 'revoke') {
        requireMethod(method, ['POST']);
        return revokeOwnerTransferRoute(ctx, rest[3], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // V2-W03：商品档案（SPU/SKU 继承覆盖、四态变更单、发布、恢复、固化快照）。
    // 与 W01/W02 一样走 resolveContext → assertSameOrigin → assertCsrf → requireAction 主链；
    // 写权限由端点内 requireV2Operation 按三角色矩阵裁决，不复制前置旁路。
    if (resource === 'v2' && rest[1] === 'catalog') {
      return catalogRoute(ctx, req, rest, method, send);
    }
    // V2-W04：双单位分账账本、报价绑定输入摘要、统一七态任务与幂等。
    // 与 W01/W02/W03 一样走统一主链；写裁决在端点内 requireV2Operation，不复制前置旁路。
    if (resource === 'v2' && ['ledger', 'quotes', 'tasks', 'outbox'].includes(rest[1])) {
      return v2BillingRoute(ctx, req, rest, method, send);
    }
    // V2-W05：素材来源约束（来源类型×职责、上传状态机、版本 append-only、AI 来源不提升）。
    // 与 W01–W04 一样走统一主链；写裁决在端点内 requireV2Operation，不复制前置旁路。
    if (resource === 'v2' && rest[1] === 'assets') {
      return v2AssetRoute(ctx, req, rest, method, send);
    }
    // V2-W06：注册认领迁移、迁移查询与清理（登录后），走统一主链 + requireV2Operation。
    if (resource === 'v2' && rest[1] === 'guest') {
      return v2GuestRoute(ctx, req, rest, method, send);
    }
    // V2-W07：内容影响分析、高清交付、真实异步 worker。与 W01–W06 一样走统一主链
    // （resolveContext → assertSameOrigin → assertCsrf → requireAction），
    // 写裁决在端点内 requireV2Operation，不复制任何前置鉴权旁路。
    if (resource === 'v2' && ['impact', 'deliveries', 'worker'].includes(rest[1])) {
      return v2W07Route(ctx, req, rest, method, send);
    }
    // V2-W08：P0-05 基础文生图生产链。与 W01–W07 一样走统一主链
    // （resolveContext → assertSameOrigin → assertCsrf → requireAction），
    // 写裁决在端点内 requireV2Operation，不复制任何前置鉴权旁路。
    if (resource === 'v2' && rest[1] === 'production') {
      return v2ProductionRoute(ctx, req, rest, method, send);
    }
    // V2-W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级。
    // 与 W01–W08 一样走统一主链（resolveContext → assertSameOrigin → assertCsrf → requireAction），
    // 写裁决在端点内 requireV2Operation('billing_and_refund')（矩阵仅 shop_owner 为 true），
    // 不复制任何前置鉴权旁路（微信真实回调前置验签是 legacy 唯一例外，本包不新增）。
    if (resource === 'v2' && rest[1] === 'subscription') {
      return v2SubscriptionRoute(ctx, req, rest, method, send);
    }
    // V2-W10：P0-09 存量迁移演练（模拟 legacy 夹具）。与 W01–W09 一样走统一主链
    // （resolveContext → assertSameOrigin → assertCsrf → requireAction），
    // 写裁决在端点内 requireV2Operation('dissolve_and_delete')（仅 shop_owner），
    // 不复制任何前置鉴权旁路；只写 4 张迁移演练表，不改写 legacy、不触碰生产数据。
    if (resource === 'v2' && rest[1] === 'migration') {
      return v2MigrationRoute(ctx, req, rest, method, send);
    }
    // V2-W11：P0-10 前后端贯通切片（独立 V2 模块 + 3 张贯通表）。
    // 与 W01–W10 一样走统一主链；只读端点用 case 'v2' 的 project:read 闸口，
    // 写端点（草稿/事件/会话）在端点内 requireV2Operation('draft_and_produce') 裁决；
    // 上线开关启用属未授权项：业务失败先 mutate 落审计、mutate 之外抛统一错误体（W07/W09/W10 范式）。
    if (resource === 'v2' && rest[1] === 'console') {
      return v2ConsoleRoute(ctx, req, rest, method, send);
    }

    if (resource === 'tenant' && rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return send(200, {
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        mode: ctx.mode,
        module: 'R01',
        authenticated: ctx.mode === 'session',
      });
    }
    if (resource === 'credits' && rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return getCredits(ctx, send);
    }
    // M-V1/V2：感知方向推荐是纯计算端点——确定性规则，不调模型、不读图片、不写任何状态。
    if (resource === 'perceptions' && rest.length === 2 && rest[1] === 'recommend') {
      requireMethod(method, ['POST']);
      return recommendPerceptionRoute(req, send);
    }
    // M-V4：三级视觉偏好画像（品牌/商品/任务）。读写都锚定租户内真实存在的项目/品牌/任务。
    if (resource === 'visual-profiles') {
      if (rest.length === 2 && rest[1] === 'resolve') {
        requireMethod(method, ['GET', 'HEAD']);
        return resolveVisualProfileRoute(ctx, query, send);
      }
      if (rest.length === 1 && method === 'PUT') return putVisualProfileRoute(ctx, req, send);
      if (rest.length === 1) { requireMethod(method, ['GET', 'HEAD', 'PUT']); return listVisualProfilesRoute(ctx, send); }
      if (rest.length === 3) {
        requireMethod(method, ['DELETE']);
        return deleteVisualProfileRoute(ctx, rest[1], rest[2], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // E07：首页待办聚合（变更 / 替换 / 核对 / 问题 / 说明图 / 任务），按未知、失败、待复核、已采用分组
    if (resource === 'todos' && rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return listTodos(ctx, send);
    }
    if (resource === 'quotes') {
      if (rest.length === 1 && method === 'POST') return createQuote(ctx, req, send);
      if (rest.length === 1) { requireMethod(method, ['GET', 'HEAD', 'POST']); return listQuotes(ctx, send); }
      if (rest.length === 2) { requireMethod(method, ['GET', 'HEAD']); return getQuote(ctx, rest[1], send); }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'runs') {
      if (rest.length === 5 && rest[2] === 'versions' && rest[4] === 'content') {
        requireMethod(method, ['GET', 'HEAD']);
        const file = await jobs.readVersionContent(ctx, rest[1], rest[3]);
        return send(200, file.bytes, file.mime, { 'X-Content-Preview': String(file.preview) });
      }
      if (rest.length === 1 && method === 'POST') return createRun(ctx, req, send);
      if (rest.length === 1) { requireMethod(method, ['GET', 'HEAD', 'POST']); return listRunsRoute(ctx, query, send); }
      if (rest.length === 2) { requireMethod(method, ['GET', 'HEAD']); return jobs.getRun(ctx, rest[1]).then(result => send(200, result)); }
      if (rest.length === 5 && rest[2] === 'versions' && rest[4] === 'activate') {
        requireMethod(method, ['POST']);
        return activateVersionRoute(ctx, req, rest[1], rest[3], send);
      }
      // M13：文字排版修改（免费）与文字层只读预览
      if (rest.length === 5 && rest[2] === 'deliverables' && rest[4] === 'text-layers') {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.textLayersOfDeliverable(ctx, rest[1], rest[3]).then(result => send(200, result));
      }
      if (rest.length === 5 && rest[2] === 'deliverables' && rest[4] === 'text-edits') {
        requireMethod(method, ['POST']);
        return textEditRoute(ctx, req, rest[1], rest[3], send);
      }
      // E02：图片版本依赖（deterministic 由系统编译写入，manual 由商家补关联）
      if (rest.length === 5 && rest[2] === 'deliverables' && rest[4] === 'dependencies') {
        if (method === 'POST') return postManualDependency(ctx, req, rest[1], rest[3], send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return getDeliverableDependencies(ctx, rest[1], rest[3], send);
      }
      if (rest.length === 6 && rest[2] === 'deliverables' && rest[4] === 'dependencies') {
        requireMethod(method, ['DELETE']);
        return deleteManualDependency(ctx, req, rest[1], rest[3], rest[5], query, send);
      }
      // P3：修订建议与人工确认执行（规划不扣费、不执行；执行走既有重生成）
      if (rest.length === 3 && rest[2] === 'revision-plans') {
        if (method === 'POST') return createRevisionPlanRoute(ctx, req, rest[1], send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listRevisionPlansRoute(ctx, rest[1], send);
      }
      if (rest.length === 5 && rest[2] === 'revision-plans' && rest[4] === 'execute') {
        requireMethod(method, ['POST']);
        return executeRevisionPlanRoute(ctx, req, rest[1], rest[3], send);
      }
      if (rest.length !== 3) throw new ApiError(404, 'NOT_FOUND', '接口不存在');
      if (rest[2] === 'dependencies') {
        requireMethod(method, ['GET', 'HEAD']);
        return getRunDependencies(ctx, rest[1], send);
      }
      // P5—P6：套图 manifest 与跨图规则检查（只读，不触发重生成）
      if (rest[2] === 'suite') {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.getRunSuite(ctx, rest[1]).then(result => send(200, result));
      }
      if (rest[2] === 'regenerate') { requireMethod(method, ['POST']); return regenerateRunRoute(ctx, req, rest[1], send); }
      if (rest[2] === 'cancel') { requireMethod(method, ['POST']); return cancelRunRoute(ctx, req, rest[1], send); }
      if (rest[2] === 'budget-confirmation') { requireMethod(method, ['POST']); return confirmBudgetRoute(ctx, req, rest[1], send); }
      if (rest[2] === 'reconcile') { requireMethod(method, ['POST']); return reconcileRunRoute(ctx, req, rest[1], send); }
      if (rest[2] === 'events') {
        requireMethod(method, ['GET', 'HEAD']);
        return streamRunEvents(ctx, req, res, rest[1], query, send);
      }
      if (rest[2] === 'generation-records') {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.listGenerationRecords(ctx, { runId: rest[1] }).then(result => send(200, result));
      }
      if (rest[2] === 'quality-reports') {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.listQualityReports(ctx, { runId: rest[1] }).then(result => send(200, result));
      }
      if (rest[2] === 'versions') {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.listRunVersions(ctx, rest[1]).then(result => send(200, result));
      }
      if (rest[2] === 'exports') {
        if (method === 'POST') return createExportRoute(ctx, req, rest[1], send);
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.listExports(ctx, { runId: rest[1] }).then(result => send(200, result));
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'exports') {
      if (rest.length === 1) {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.listExports(ctx, {
          runId: String(query?.get('run_id') ?? '').trim() || null,
          projectId: String(query?.get('project_id') ?? '').trim() || null,
        }).then(result => send(200, result));
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.getExport(ctx, rest[1]).then(result => send(200, result));
      }
      if (rest.length === 3 && rest[2] === 'download') return downloadExportRoute(ctx, rest[1], res, send);
      // E02：导出渠道标签（可更新，保留历史）
      if (rest.length === 3 && rest[2] === 'channels') {
        if (method === 'PUT') return putExportChannels(ctx, req, rest[1], send);
        requireMethod(method, ['GET', 'HEAD', 'PUT']);
        return getExportChannels(ctx, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'quality-reports') {
      if (rest.length === 1) {
        requireMethod(method, ['GET', 'HEAD']);
        return listQualityReportsRoute(ctx, query, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.getQualityReport(ctx, rest[1]).then(result => send(200, result));
      }
      if (rest.length === 3 && rest[2] === 'reviews') {
        requireMethod(method, ['POST']);
        return reviewQualityReportRoute(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'detail-pages') return handleDetailPages(ctx, method, rest, req, send);
    if (resource === 'video-plans') return handleVideoPlans(ctx, method, rest, req, send);
    if (resource === 'batches') {
      if (rest.length === 1) {
        if (method === 'POST') return createBatchRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listBatchesRoute(ctx, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getBatchRoute(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'preview') {
        requireMethod(method, ['POST']);
        return previewBatchRoute(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'start') {
        requireMethod(method, ['POST']);
        return startBatchRoute(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'exports') {
        requireMethod(method, ['POST']);
        return batchExportRoute(ctx, rest[1], req, send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'members') {
      if (rest.length === 1) {
        if (method === 'POST') return upsertMemberRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listMembersRoute(ctx, send);
      }
      if (rest.length === 2 && method === 'DELETE') return removeMemberRoute(ctx, rest[1], send);
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'recipes') {
      if (rest.length === 1) {
        if (method === 'POST') return createRecipeRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listRecipesRoute(ctx, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getRecipeRoute(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'approve') {
        requireMethod(method, ['POST']);
        return approveRecipeRoute(ctx, rest[1], req, send);
      }
      if (rest.length === 3 && rest[2] === 'usages') {
        if (method === 'POST') return recordRecipeUsageRoute(ctx, rest[1], req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listRecipeUsagesRoute(ctx, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'feedback') {
      if (rest.length === 1) {
        if (method === 'POST') return createFeedbackRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listFeedbackRoute(ctx, query, send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'outcomes') {
      if (rest.length === 1) {
        if (method === 'POST') return createOutcomeImportRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listOutcomesRoute(ctx, query, send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'experiments') {
      if (rest.length === 1) {
        if (method === 'POST') return createExperimentRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listExperimentsRoute(ctx, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getExperimentRoute(ctx, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'plans' && rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      await requireAction(ctx, 'billing:read');
      return send(200, {
        ...listAllPlans(),
        payment: evaluatePaymentCapability({ provider: paymentProvider }),
      });
    }
    if (resource === 'billing') {
      // V2-W02：删除同路径不可达分支。billing/wechat/notify 已在 dispatch 入口
      // 由验签回调处理并 return，此处若再保留会形成永不执行的鉴权后死代码。
      if (rest.length === 2 && rest[1] === 'orders') {
        if (method === 'POST') return createBillingOrderRoute(ctx, req, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listBillingOrdersRoute(ctx, send);
      }
      if (rest.length === 4 && rest[1] === 'orders' && rest[3] === 'pay') {
        requireMethod(method, ['POST']);
        return payBillingOrderRoute(ctx, rest[2], send);
      }
      if (rest.length === 4 && rest[1] === 'orders' && rest[3] === 'query') {
        requireMethod(method, ['GET', 'HEAD']);
        return queryBillingOrderRoute(ctx, rest[2], send);
      }
      if (rest.length === 4 && rest[1] === 'orders' && rest[3] === 'close') {
        requireMethod(method, ['POST']);
        return closeBillingOrderRoute(ctx, rest[2], send);
      }
      if (rest.length === 4 && rest[1] === 'orders' && rest[3] === 'settle') {
        requireMethod(method, ['POST']);
        return settleBillingOrderRoute(ctx, rest[2], send);
      }
      if (rest.length === 4 && rest[1] === 'orders' && rest[3] === 'refund') {
        requireMethod(method, ['POST']);
        return refundBillingOrderRoute(ctx, rest[2], req, send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'backups') {
      if (rest.length === 1) {
        if (method === 'POST') return createBackupRoute(ctx, send);
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return listBackupsRoute(ctx, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getBackupRoute(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'verify') {
        requireMethod(method, ['POST']);
        return verifyBackupRoute(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'restore') {
        requireMethod(method, ['POST']);
        return restoreBackupRoute(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'metrics' && rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return metricsRoute(ctx, send);
    }
    if (resource === 'eval') return handleEval(ctx, method, rest, req, query, send);
    if (resource === 'models') {
      if (rest.length === 1) {
        requireMethod(method, ['GET', 'HEAD']);
        return getModelRouting(ctx, send);
      }
      if (rest.length === 3 && rest[1] === 'canary' && rest[2] === 'health') {
        requireMethod(method, ['POST']);
        return evaluateCanaryRoute(ctx, req, send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'provider' && rest.length === 2 && rest[1] === 'capabilities') {
      requireMethod(method, ['GET', 'HEAD']);
      return send(200, {
        mode: providerInfo.mode,
        acceptance: providerInfo.acceptance,
        note: providerInfo.note,
        capabilities: provider.capabilities(),
        // P2：视觉评审是否真的接入。未接入时评审项保持 unknown，不用规则文字冒充看图结论
        visual_review: visualReviewInfo,
        // P3：修订规划是否真的接入；未接入时只给确定性建议，不能声称模型规划质量
        revision_planner: revisionPlannerInfo,
        // P4：自动修订控制面。视觉评审未验收时明确关闭，不把"未启用"写成"已验收"
        revision_control: {
          mode: 'hard_failure_only',
          automatic_rounds: revisionMaxRounds,
          visual_auto_loop: visualReviewInfo.configured === true && visualReviewInfo.acceptance === 'verified',
          visual_max_rounds: VISUAL_REVISION_MAX_ROUNDS,
          visual_gate: visualReviewInfo.configured !== true
            ? 'visual_review_not_configured'
            : (visualReviewInfo.acceptance === 'verified' ? null : 'visual_review_not_verified'),
          note: '首版只自动修订可修复的机器硬失败；视觉驱动自动修订最多一轮且仅在评审验收通过后开放',
        },
      });
    }
    if (resource === 'generation-records') {
      if (rest.length === 1) {
        requireMethod(method, ['GET', 'HEAD']);
        return listGenerationRecordsRoute(ctx, query, send);
      }
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return jobs.getGenerationRecord(ctx, rest[1]).then(result => send(200, result));
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource === 'catalog') return handleCatalog(method, rest, query, send);
    if (resource === 'brand-kits') return handleBrandKits(ctx, method, rest, req, send);
    // E03：商品变更更新助手（变更单详情/执行/重试/视觉核对）
    if (resource === 'changes') {
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getChange(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'execute') {
        requireMethod(method, ['POST']);
        return executeChange(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'retry') {
        requireMethod(method, ['POST']);
        return retryChange(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'cancel') {
        requireMethod(method, ['POST']);
        return cancelChange(ctx, req, rest[1], send);
      }
      if (rest.length === 5 && rest[2] === 'items' && rest[4] === 'visual-check') {
        requireMethod(method, ['POST']);
        return visualCheckItem(ctx, req, rest[1], rest[3], send);
      }
      if (rest.length === 5 && rest[2] === 'items' && rest[4] === 'material') {
        requireMethod(method, ['POST']);
        return attachChangeItemMaterial(ctx, req, rest[1], rest[3], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // E03：旧导出替换待办（只记商家确认已替换，不做平台同步）
    if (resource === 'replacement-todos') {
      if (rest.length === 1) {
        requireMethod(method, ['GET', 'HEAD']);
        return listReplacementTodos(ctx, query, send);
      }
      if (rest.length === 3 && rest[2] === 'confirm') {
        requireMethod(method, ['POST']);
        return confirmReplacementTodo(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // E04：SKU 核对问题（人工复核/更正归属；复核绑定版本与依据）
    if (resource === 'check-issues') {
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getCheckIssue(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'resolve') {
        requireMethod(method, ['POST']);
        return resolveCheckIssue(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // E05：售前问题组（归类改正/确认；确认不等于事实已补齐）
    if (resource === 'question-groups') {
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getQuestionGroup(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'review') {
        requireMethod(method, ['POST']);
        return reviewQuestionGroup(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    // E06：说明图（详情/改版/复核/选版/下载/采用反馈/内容）
    if (resource === 'explainers') {
      if (rest.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        return getExplainer(ctx, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'content') {
        requireMethod(method, ['GET', 'HEAD']);
        return sendExplainerContent(ctx, rest[1], query, send);
      }
      if (rest.length === 3 && rest[2] === 'edits') {
        requireMethod(method, ['POST']);
        return editExplainer(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'review') {
        requireMethod(method, ['POST']);
        return reviewExplainer(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'select') {
        requireMethod(method, ['POST']);
        return selectExplainerVersion(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'feedback') {
        requireMethod(method, ['POST']);
        return addExplainerFeedback(ctx, req, rest[1], send);
      }
      if (rest.length === 3 && rest[2] === 'package') {
        requireMethod(method, ['POST']);
        return createExplainerPackage(ctx, req, rest[1], send);
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    if (resource !== 'projects') throw new ApiError(404, 'NOT_FOUND', '接口不存在');

    if (rest.length === 1) {
      if (method === 'POST') return createProject(ctx, req, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listProjects(ctx, send);
    }
    if (rest.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return getProject(ctx, projectId, send);
    }
    if (rest.length === 3 && section === 'assets') {
      if (method === 'POST') return uploadAsset(ctx, req, projectId, query, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listAssets(ctx, projectId, send);
    }
    if (rest.length === 3 && section === 'truth-versions') {
      if (method === 'POST') return createTruthVersion(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listTruthVersions(ctx, projectId, send);
    }
    // E01：SKU 档案与包装包含物（版本化 + 乐观锁；权限走 projects 默认 project:read/write）
    if (rest.length === 3 && section === 'skus') {
      if (method === 'PUT') return putSkuProfiles(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'PUT']);
      return getSkuProfiles(ctx, projectId, send);
    }
    if (rest.length === 4 && section === 'skus' && third === 'versions') {
      requireMethod(method, ['GET', 'HEAD']);
      return listSkuVersions(ctx, projectId, send);
    }
    if (rest.length === 5 && section === 'skus' && third === 'versions') {
      requireMethod(method, ['GET', 'HEAD']);
      return getSkuVersion(ctx, projectId, rest[4], send);
    }
    // E03：商品变更更新助手（预览不落库；确认在同一事务内建事实版本+变更单）
    if (rest.length === 4 && section === 'changes' && third === 'preview') {
      requireMethod(method, ['POST']);
      return previewChange(ctx, req, projectId, send);
    }
    if (rest.length === 3 && section === 'changes') {
      if (method === 'POST') return confirmChange(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listChanges(ctx, projectId, send);
    }
    // E04：SKU 防串图三层核对（发起/查询）与按 SKU 导出
    if (rest.length === 3 && section === 'sku-checks') {
      if (method === 'POST') return runSkuChecks(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listSkuChecks(ctx, projectId, send);
    }
    if (rest.length === 3 && section === 'sku-exports') {
      if (method === 'POST') return createSkuExportRoute(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listSkuExportsRoute(ctx, projectId, send);
    }
    // E05：售前问题分析（幂等入库）与问题组列表
    if (rest.length === 4 && section === 'questions' && third === 'analyze') {
      requireMethod(method, ['POST']);
      return analyzeQuestionRoute(ctx, req, projectId, send);
    }
    if (rest.length === 3 && section === 'question-groups') {
      requireMethod(method, ['GET', 'HEAD']);
      return listQuestionGroups(ctx, projectId, query, send);
    }
    // E06：说明图（预览不落库；创建幂等，免费排版，不调用生图模型）
    if (rest.length === 4 && section === 'explainers' && third === 'plan') {
      requireMethod(method, ['POST']);
      return previewExplainerRoute(ctx, req, projectId, send);
    }
    if (rest.length === 3 && section === 'explainers') {
      if (method === 'POST') return createExplainerRoute(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listExplainers(ctx, projectId, send);
    }
    if (rest.length === 3 && section === 'readiness') {
      requireMethod(method, ['GET', 'HEAD']);
      return getReadiness(ctx, projectId, send);
    }
    if (rest.length === 3 && section === 'specs') {
      if (method === 'POST') return createSpec(ctx, projectId, req, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listSpecs(ctx, projectId, send);
    }
    if (rest.length === 4 && section === 'specs' && third === 'preview') {
      requireMethod(method, ['POST']);
      return previewSpec(ctx, projectId, req, send);
    }
    if (rest.length === 4 && section === 'specs') {
      requireMethod(method, ['GET', 'HEAD']);
      return getSpec(ctx, projectId, third, send);
    }
    if (rest.length === 4 && section === 'truth-versions') {
      requireMethod(method, ['GET', 'HEAD']);
      return getTruthVersion(ctx, projectId, third, send);
    }
    if (rest.length === 5 && section === 'assets' && rest[4] === 'content') {
      requireMethod(method, ['GET', 'HEAD']);
      return sendAssetContent(ctx, projectId, third, send);
    }
    if (rest.length === 5 && section === 'assets' && rest[4] === 'mask-preview') {
      requireMethod(method, ['GET', 'HEAD']);
      return sendSubjectMaskPreview(ctx, projectId, third, query, send);
    }
    if (rest.length === 5 && section === 'assets' && rest[4] === 'subject-box') {
      requireMethod(method, ['PUT', 'PATCH']);
      return updateAssetSubjectBox(ctx, req, projectId, third, send);
    }
    if (rest.length === 5 && section === 'assets' && rest[4] === 'fact-extraction') {
      requireMethod(method, ['POST']);
      return extractAssetFacts(ctx, req, projectId, third, send);
    }
    // E02：素材被哪些图片版本依赖（替换/删除前的影响可见性；空数组也要明确返回）
    if (rest.length === 5 && section === 'assets' && rest[4] === 'dependents') {
      requireMethod(method, ['GET', 'HEAD']);
      return getAssetDependents(ctx, projectId, third, send);
    }
    if (rest.length === 3 && section === 'detail-pages') {
      if (method === 'POST') return createDetailPage(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listDetailPages(ctx, projectId, send);
    }
    if (rest.length === 5 && section === 'detail-pages' && rest[4] === 'recheck') {
      requireMethod(method, ['POST']);
      return recheckDetailPage(ctx, rest[3], req, send);
    }
    if (rest.length === 3 && section === 'video-plans') {
      if (method === 'POST') return createVideoPlanRoute(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return jobs.listVideoPlans(ctx, { projectId }).then(result => send(200, result));
    }
    if (rest.length === 3 && section === 'joint-exports') {
      if (method === 'POST') return createJointExportRoute(ctx, req, projectId, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return jobs.listExports(ctx, { projectId }).then(result => send(200, result));
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  /**
   * R01：身份只从可信来源解析。
   * - 有会话：账户与租户来自服务端会话；x-tenant-id 仅能在本人所属租户间切换。
   * - 无会话：非生产演示模式回落到服务端配置的演示身份；生产环境直接 401。
   * - 任何模式下 x-actor-id 都不能冒充他人（会话模式完全忽略，演示模式只用于本地角色演练）。
   */
  async function resolveContext(req, { allowQueryTenant = false, query = null } = {}) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    const session = token
      ? await store.read(data => findSession(data, token, new Date(clock())))
      : null;
    if (token && !session) {
      throw new ApiError(401, 'SESSION_INVALID', '登录状态已失效，请重新登录');
    }
    if (session) {
      const account = await store.read(data => data.accounts?.[session.account_id] ?? null);
      if (!account || account.status !== 'active') {
        throw new ApiError(401, 'ACCOUNT_DISABLED', '账户不可用，请重新登录');
      }
      const requestedTenant = req.headers['x-tenant-id'] !== undefined
        ? String(req.headers['x-tenant-id']).trim()
        : allowQueryTenant && query?.get('tenant_id') ? String(query.get('tenant_id')).trim() : null;
      let tenantId = session.tenant_id;
      if (requestedTenant && requestedTenant !== tenantId) {
        const member = await store.read(data => Object.values(data.members ?? {}).some(item =>
          item.tenant_id === requestedTenant && item.actor_id === session.account_id));
        if (!member) throw new ApiError(403, 'TENANT_FORBIDDEN', '当前账户无权访问该工作区');
        tenantId = requestedTenant;
      }
      // V2-W02 / T16：成员退出或被移除后，即时撤销会话在该空间的权限。
      // 前端隐藏按钮、旧页面缓存、未过期 cookie 都不能代替服务端成员关系复核。
      const stillMember = await store.read(data => Object.values(data.members ?? {}).some(item =>
        item.tenant_id === tenantId && item.actor_id === session.account_id));
      if (!stillMember) {
        throw new ApiError(403, 'PERMISSION_REVOKED', '你已不是该空间成员，旧会话不能继续读写或下载', {
          tenant_id: tenantId, account_id: session.account_id,
        });
      }
      // 会话只读：每次请求都落盘 last_seen 会把整份数据重写，代价远高于收益
      return {
        tenantId,
        actorId: session.account_id,
        accountId: session.account_id,
        session,
        csrf: session.csrf_token,
        mode: 'session',
      };
    }
    if (!demoMode) {
      throw new ApiError(401, 'UNAUTHENTICATED', '请先登录后再访问工作区');
    }
    const tenantHeader = req.headers['x-tenant-id'];
    // 浏览器 EventSource 不能自定义请求头，SSE 订阅必须能通过 query 传租户。
    // 只在显式允许的路由上放宽，且请求头优先；租户白名单校验不变。
    const queryTenant = allowQueryTenant ? query?.get('tenant_id') : undefined;
    const rawTenant = tenantHeader !== undefined ? tenantHeader : queryTenant;
    const tenantId = rawTenant === undefined ? defaultTenant : String(rawTenant).trim();
    if (!allowedTenants.includes(tenantId)) {
      throw new ApiError(403, 'TENANT_FORBIDDEN', '当前租户无权访问该工作区');
    }
    const actorHeader = req.headers['x-actor-id'];
    const actorId = actorHeader === undefined ? defaultActor : String(actorHeader).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(actorId)) {
      throw new ApiError(400, 'INVALID_ACTOR', '操作人标识无效');
    }
    return { tenantId, actorId, accountId: null, session: null, csrf: null, mode: 'demo' };
  }

  /** 拒绝跨站写请求：浏览器带 Origin 时必须与当前 Host 一致。 */
  function assertSameOrigin(req) {
    if (!STATE_CHANGING.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin === undefined || origin === '') return;
    let host;
    try { host = new URL(origin).host; } catch { throw new ApiError(403, 'CROSS_ORIGIN_DENIED', '请求来源无效'); }
    if (!req.headers.host || host !== req.headers.host) {
      throw new ApiError(403, 'CROSS_ORIGIN_DENIED', '不接受跨站写请求');
    }
  }

  /** 会话模式的状态变更必须带 CSRF 令牌；演示模式保留本地演练行为。 */
  function assertCsrf(req, ctx) {
    if (ctx.mode !== 'session' || !STATE_CHANGING.has(req.method)) return;
    const token = req.headers['x-csrf-token'];
    if (typeof token !== 'string' || token.length === 0) {
      throw new ApiError(403, 'CSRF_REQUIRED', '缺少 CSRF 令牌，请刷新页面后重试');
    }
    const provided = Buffer.from(token);
    const expected = Buffer.from(ctx.csrf ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new ApiError(403, 'CSRF_INVALID', 'CSRF 令牌无效，请刷新页面后重试');
    }
  }

  /**
   * 路由到权限动作的集中映射。处理函数内的细粒度检查继续保留，
   * 这里保证主链路没有“漏挂权限”的接口。
   */
  function actionForRoute([resource, second, third, fourth, fifth], method) {
    const write = STATE_CHANGING.has(method);
    switch (resource) {
      case 'credits': return 'credits:read';
      // V2-W01/W02：v2 端点统一走「成员可读」闸口。刻意不升级为 project:write——
      // 现有四角色里 reviewer（映射 V2 admin）没有 project:write，但 PRD R02 允许
      // 管理员邀请编辑人员。权威裁决由端点内 requireV2Operation 完成（叠加收紧），
      // 不用统一闸口误伤合法的三角色管理员；demo 身份由 requireSession 另行拒绝。
      case 'v2': return 'project:read';
      // M-V1：感知方向推荐只做纯计算，读项目信息即可，不需要写权限
      case 'perceptions': return 'project:read';
      // M-V4：画像读走 project:read；写入/清除画像影响后续默认风格，需要 project:write
      case 'visual-profiles': return write ? 'project:write' : 'project:read';
      case 'quotes': return write ? 'quote:create' : 'quote:read';
      case 'runs': {
        if (second === undefined) return write ? 'run:create' : 'run:read';
        if (third === 'regenerate') return write ? 'run:create' : 'run:read';
        if (third === 'cancel') return 'run:cancel';
        if (third === 'budget-confirmation') return 'run:budget';
        if (third === 'reconcile') return 'run:reconcile';
        // P3：规划虽然不扣费，但会落一条待确认建议；读列表只需读权限，提交与执行需要建任务权限
        if (third === 'revision-plans') return write ? 'run:create' : 'run:read';
        if (third === 'exports' && write) return 'export:create';
        // V2-W02：修正既有映射错误。URL 形如 /runs/:runId/versions/:versionId/activate，
        // fourth 是版本 ID、fifth 才是 'activate'；原判断 fourth === 'activate' 永不命中，
        // 使发布/采用接口长期只受 run:read 保护，三角色 publish_and_adopt 闸口形同虚设。
        if (third === 'versions' && fifth === 'activate' && write) return 'version:activate';
        // M13：文字层预览是读动作；提交文字修改是内容写动作，复核/只读角色不可用
        if (third === 'deliverables' && fifth === 'text-layers') return 'run:read';
        if (third === 'deliverables' && fifth === 'text-edits') return write ? 'run:create' : 'run:read';
        // E02：依赖查询走 run:read；人工关联/删除是内容写操作
        if (third === 'dependencies') return write ? 'project:write' : 'run:read';
        if (third === 'deliverables' && fifth === 'dependencies') return write ? 'project:write' : 'run:read';
        return 'run:read';
      }
      case 'exports':
        // E02：渠道标签：写走 export:create，读走 export:read
        if (second !== undefined && third === 'channels') return write ? 'export:create' : 'export:read';
        return second !== undefined && third === 'download' ? 'export:download' : 'export:read';
      case 'quality-reports': return third === 'reviews' && write ? 'quality:review' : 'quality:read';
      case 'detail-pages':
      case 'video-plans':
      case 'brand-kits':
        return write ? 'project:write' : 'project:read';
      case 'members': return write ? 'member:manage' : 'member:read';
      case 'recipes':
        if (third === 'approve' && write) return 'recipe:approve';
        return write ? 'recipe:write' : 'recipe:read';
      case 'feedback': return write ? 'feedback:write' : 'feedback:read';
      case 'outcomes': case 'experiments': return write ? 'outcome:write' : 'outcome:read';
      case 'plans': return 'billing:read';
      case 'billing': return write ? 'billing:manage' : 'billing:read';
      case 'backups': return 'backup:manage';
      case 'metrics': return 'metrics:read';
      case 'eval': case 'models': case 'provider': return 'metrics:read';
      case 'generation-records': return 'run:read';
      case 'catalog': return 'project:read';
      // E03：变更单与替换待办走项目读写权限
      case 'changes':
      case 'replacement-todos':
        return write ? 'project:write' : 'project:read';
      // E04：核对问题查询走 project:read；人工复核/更正归属是内容写操作
      case 'check-issues': return write ? 'project:write' : 'project:read';
      // E05：售前问题组查询走 project:read；分析入库/归类改正/确认是内容写操作
      case 'question-groups': return write ? 'project:write' : 'project:read';
      // E06：说明图查询走 project:read；生成/改版/复核/选版/反馈是内容写操作
      case 'explainers': return write ? 'project:write' : 'project:read';
      // E07：跨模块待办聚合只读
      case 'todos': return 'project:read';
      case 'projects': {
        if (second === undefined) return write ? 'project:create' : 'project:read';
        if (third === 'assets') return write ? 'asset:write' : 'project:read';
        if (third === 'truth-versions') return write ? 'truth:write' : 'project:read';
        if (third === 'specs') return write ? 'spec:write' : 'project:read';
        if (third === 'changes') return write ? 'project:write' : 'project:read';
        // E04：SKU 核对是项目级读写；按 SKU 导出与正式导出同权（创建计费语义一致）
        if (third === 'sku-checks') return write ? 'project:write' : 'project:read';
        if (third === 'sku-exports') return write ? 'export:create' : 'export:read';
        if (third === 'joint-exports') return write ? 'export:create' : 'export:read';
        return write ? 'project:write' : 'project:read';
      }
      default: return null;
    }
  }

  // ---------- R01：账户、会话与登录 ----------

  async function handleAuth(req, res, rest, method, send) {
    const action = rest[1] ?? '';
    if (rest.length !== 2) throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    if (action === 'config') {
      requireMethod(method, ['GET', 'HEAD']);
      return send(200, {
        demo_mode: demoMode,
        registration: true,
        email_recovery: emailRecoveryConfigured,
        session_ttl_seconds: Math.floor(sessionTtlMs / 1000),
        password_min_length: 10,
      });
    }
    if (action === 'register') {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      return registerRoute(req, res, send);
    }
    if (action === 'login') {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      return loginRoute(req, res, send);
    }
    if (action === 'logout') {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      return logoutRoute(req, res, send);
    }
    if (action === 'session') {
      requireMethod(method, ['GET', 'HEAD']);
      return sessionRoute(req, send);
    }
    if (action === 'tenants') {
      requireMethod(method, ['GET', 'HEAD']);
      return tenantsRoute(req, send);
    }
    if (action === 'switch-tenant') {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      return switchTenantRoute(req, res, send);
    }
    if (action === 'password-reset') {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      if (!emailRecoveryConfigured) {
        throw new ApiError(503, 'EMAIL_SERVICE_NOT_CONFIGURED',
          '账户恢复依赖邮件服务，当前部署未配置，暂不可用；请联系管理员或使用本地账户重置流程');
      }
      throw new ApiError(501, 'EMAIL_RECOVERY_NOT_IMPLEMENTED', '邮件恢复通道已启用配置但尚未接通发送服务');
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function currentSession(req) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? null;
    if (!token) return { token: null, session: null };
    const session = await store.read(data => findSession(data, token, new Date(clock())));
    return { token, session };
  }

  function assertSessionCsrf(req, session) {
    const token = req.headers['x-csrf-token'];
    if (typeof token !== 'string' || token.length === 0) {
      throw new ApiError(403, 'CSRF_REQUIRED', '缺少 CSRF 令牌，请刷新页面后重试');
    }
    const provided = Buffer.from(token);
    const expected = Buffer.from(session.csrf_token ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new ApiError(403, 'CSRF_INVALID', 'CSRF 令牌无效，请刷新页面后重试');
    }
  }

  async function sessionPayload(session) {
    return store.read(data => {
      const account = data.accounts?.[session.account_id] ?? null;
      const tenant = data.tenants?.[session.tenant_id] ?? null;
      const member = Object.values(data.members ?? {}).find(item =>
        item.tenant_id === session.tenant_id && item.actor_id === session.account_id) ?? null;
      const role = member && ['owner', 'editor', 'reviewer', 'viewer'].includes(member.role) ? member.role : null;
      return {
        ...sessionView({
          account, tenant, role,
          permissions: role ? describePermissions(role).permissions : [],
          demoMode,
        }),
        csrf_token: session.csrf_token,
      };
    });
  }

  async function registerRoute(req, res, send) {
    const checked = validateRegistration(await readJson(req));
    if (!checked.ok) throw new ApiError(422, checked.code, checked.message);
    const ip = clientIp(req);
    const created = await store.mutate(data => {
      const duplicate = Object.values(data.accounts ?? {}).some(item =>
        item.email_normalized === checked.payload.email);
      if (duplicate) throw new ApiError(409, 'EMAIL_EXISTS', '该邮箱已注册，请直接登录');
      pruneAuthState(data, new Date(clock()));
      const account = makeAccountRecord({
        email: checked.payload.email,
        password: checked.payload.password,
        displayName: checked.payload.displayName,
        at: clock(),
      });
      const tenant = makeTenantRecord({ name: checked.payload.tenantName, accountId: account.id, at: clock() });
      data.accounts[account.id] = account;
      data.tenants[tenant.id] = tenant;
      const member = makeOwnerMember({ tenantId: tenant.id, accountId: account.id, at: clock() });
      data.members[member.id] = member;
      // R03：新账户发一次体验额度（3 张、90 天、仅限 1 个商品），不发现金等价物。
      // 不发放旧的"开通演示额度"；套餐权益只能通过订单流程到账（R07/R08）。
      const experience = grantExperienceCredits(data, {
        tenantId: tenant.id, actor: 'system', at: clock(),
      });
      const session = createSession(data, {
        accountId: account.id, tenantId: tenant.id, ttlMs: sessionTtlMs,
        at: clock(), ip, userAgent: req.headers['user-agent'],
      });
      return {
        account, tenant, role: 'owner', token: session.token, session: session.session,
        experience_credits: experience.entry.amount,
      };
    });
    res.setHeader('Set-Cookie', sessionCookie(created.token, {
      maxAgeSeconds: Math.floor(sessionTtlMs / 1000), secure: secureCookies,
    }));
    return send(201, {
      account: { id: created.account.id, email: created.account.email, display_name: created.account.display_name },
      tenant: { id: created.tenant.id, name: created.tenant.name },
      role: created.role,
      csrf_token: created.session.csrf_token,
      experience_credits: created.experience_credits,
      demo_mode: demoMode,
    });
  }

  async function loginRoute(req, res, send) {
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(422, 'EMAIL_INVALID', '邮箱格式无效');
    }
    const ip = clientIp(req);
    const key = throttleKey(ip, email);
    await store.read(data => {
      assertLoginAllowed(throttleStatus(data, key, new Date(clock())));
      return true;
    });
    const account = await store.read(data =>
      Object.values(data.accounts ?? {}).find(item => item.email_normalized === email) ?? null);
    const valid = Boolean(account) && account.status === 'active' && verifyPassword(body.password, account);
    if (!valid) {
      await store.mutate(data => {
        recordAuthFailure(data, key, new Date(clock()));
        pruneAuthState(data, new Date(clock()));
      });
      throw new ApiError(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确');
    }
    const membership = await store.read(data => Object.values(data.members ?? {})
      .filter(item => item.actor_id === account.id)
      .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))[0] ?? null);
    if (!membership) throw new ApiError(403, 'NO_TENANT', '该账户尚未加入任何工作区');
    const created = await store.mutate(data => {
      clearAuthFailures(data, key);
      const current = data.accounts[account.id];
      current.last_login_at = new Date(clock()).toISOString();
      current.updated_at = current.last_login_at;
      const tenant = data.tenants?.[membership.tenant_id] ?? null;
      if (!tenant || tenant.status !== 'active') {
        throw new ApiError(403, 'TENANT_DISABLED', '所属工作区不可用');
      }
      const session = createSession(data, {
        accountId: account.id, tenantId: tenant.id, ttlMs: sessionTtlMs,
        at: clock(), ip, userAgent: req.headers['user-agent'],
      });
      return { token: session.token, session: session.session };
    });
    res.setHeader('Set-Cookie', sessionCookie(created.token, {
      maxAgeSeconds: Math.floor(sessionTtlMs / 1000), secure: secureCookies,
    }));
    const payload = await sessionPayload(created.session);
    return send(200, payload);
  }

  async function logoutRoute(req, res, send) {
    const { session } = await currentSession(req);
    if (session) {
      assertSessionCsrf(req, session);
      await store.mutate(data => revokeSession(data, session.id, new Date(clock())));
    }
    res.setHeader('Set-Cookie', clearedSessionCookie({ secure: secureCookies }));
    return send(200, { ok: true });
  }

  async function sessionRoute(req, send) {
    const { session } = await currentSession(req);
    if (session) return send(200, await sessionPayload(session));
    return send(200, {
      authenticated: false,
      demo_mode: demoMode,
      email_recovery: emailRecoveryConfigured,
      demo_identity: demoMode ? { tenant_id: defaultTenant, actor_id: defaultActor } : null,
      account: null,
      tenant: null,
      role: null,
      permissions: [],
    });
  }

  async function tenantsRoute(req, send) {
    const { session } = await currentSession(req);
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
    const rows = await store.read(data => Object.values(data.members ?? {})
      .filter(item => item.actor_id === session.account_id)
      .map(item => ({
        tenant_id: item.tenant_id,
        role: item.role,
        name: data.tenants?.[item.tenant_id]?.name ?? item.tenant_id,
        active: item.tenant_id === session.tenant_id,
      })));
    return send(200, { tenants: rows });
  }

  async function switchTenantRoute(req, res, send) {
    const { session } = await currentSession(req);
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
    assertSessionCsrf(req, session);
    const body = await readJson(req);
    const tenantId = String(body.tenant_id ?? '').trim();
    if (!tenantId) throw new ApiError(422, 'TENANT_REQUIRED', '需要提供 tenant_id');
    const updated = await store.mutate(data => {
      const member = Object.values(data.members ?? {}).find(item =>
        item.tenant_id === tenantId && item.actor_id === session.account_id) ?? null;
      if (!member) throw new ApiError(403, 'TENANT_FORBIDDEN', '当前账户无权访问该工作区');
      const tenant = data.tenants?.[tenantId] ?? null;
      if (!tenant || tenant.status !== 'active') throw new ApiError(403, 'TENANT_DISABLED', '该工作区不可用');
      const record = data.sessions[session.id];
      if (!record || record.revoked_at) throw new ApiError(401, 'SESSION_INVALID', '登录状态已失效');
      record.tenant_id = tenantId;
      return { ...record };
    });
    return send(200, await sessionPayload(updated));
  }

  async function createProject(ctx, req, send) {
    const input = validateProjectInput(await readJson(req));
    const project = await store.mutate(data => {
      const duplicate = Object.values(data.projects).find(item =>
        item.tenant_id === ctx.tenantId && item.sku.toLowerCase() === input.sku.toLowerCase());
      if (duplicate) {
        throw new ApiError(409, 'SKU_EXISTS', `SKU ${input.sku} 已存在于同租户项目「${duplicate.name}」，不会覆盖原项目`, {
          existing_project_id: duplicate.id,
        });
      }
      const timestamp = now();
      const record = {
        id: newId('prj'),
        tenant_id: ctx.tenantId,
        name: input.name,
        sku: input.sku,
        category: input.category,
        platform: input.platform,
        status: 'drafting',
        truth_head_version: 0,
        spec_head_version: 0,
        confirmation_status: null,
        created_at: timestamp,
        updated_at: timestamp,
        created_by: ctx.actorId,
      };
      data.projects[record.id] = record;
      return record;
    });
    send(201, { project: serializeProject(project), readiness: computeReadiness(project, [], null) });
  }

  async function listProjects(ctx, send) {
    const projects = await store.read(data => Object.values(data.projects)
      .filter(project => project.tenant_id === ctx.tenantId)
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
      .map(project => {
        const assets = Object.values(data.assets).filter(asset => asset.project_id === project.id);
        const truth = latestTruth(data, project.id);
        return {
          ...serializeProject(project),
          asset_count: assets.length,
          active_asset_count: activeAssets(assets).length,
          readiness: computeReadiness(project, assets, truth),
        };
      }));
    send(200, { tenant_id: ctx.tenantId, projects });
  }

  async function getProject(ctx, projectId, send) {
    const detail = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const assets = Object.values(data.assets)
        .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId)
        .sort((left, right) => left.created_at.localeCompare(right.created_at));
      const truth = latestTruth(data, project.id);
      const spec = latestSpec(data, project.id);
      // P1：品牌版本以当前冻结规格引用的那一版为准；没有规格就没有品牌绑定
      const brandKitVersion = spec?.brand_kit
        ? Object.values(data.brand_kit_versions).find(item =>
          item.tenant_id === ctx.tenantId && item.brand_kit_id === spec.brand_kit.id
          && item.version === spec.brand_kit.version) ?? null
        : null;
      // 详情页不读二进制：可用性按上传时已校验的元数据判断，解码状态保持 unverified
      const usability = activeAssets(assets).map(asset => inspectAssetUsability({ asset }));
      const assetAudit = auditProductContext({ project, assets, truth, usability });
      return {
        project: serializeProject(project),
        assets: assets.map(asset => serializeAsset(asset, project.id)),
        truth_head: truth,
        readiness: computeReadiness(project, assets, truth),
        // P1：素材可用性与补拍提示，前端据此展示"缺什么、补什么"
        asset_audit: assetAudit,
        asset_usability: usability,
        // P1：上下文冻结哈希，素材/事实/品牌/规格任一变化都会失效
        context_binding: buildContextBinding({ project, assets, truth, brandKitVersion, spec }),
      };
    });
    send(200, detail);
  }

  async function listAssets(ctx, projectId, send) {
    const assets = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      return Object.values(data.assets)
        .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId)
        .sort((left, right) => left.created_at.localeCompare(right.created_at))
        .map(asset => serializeAsset(asset, project.id));
    });
    send(200, { project_id: projectId, assets });
  }

  async function uploadAsset(ctx, req, projectId, query, send) {
    await store.read(data => findProject(data, ctx, projectId));
    const role = validateRole(query.get('role') ?? req.headers['x-asset-role']);
    const onConflict = String(query.get('on_conflict') ?? 'reject').trim().toLowerCase();
    if (!['reject', 'replace'].includes(onConflict)) {
      throw new ApiError(422, 'INVALID_CONFLICT_POLICY', 'on_conflict 仅支持 reject 或 replace');
    }
    const buffer = await readBody(req, maxUploadBytes);
    const info = inspectImage(buffer);
    const declared = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (declared && declared !== 'application/octet-stream' && declared !== info.mime) {
      throw new ApiError(415, 'TYPE_MISMATCH', `声明的类型 ${declared} 与真实文件类型 ${info.mime} 不一致`);
    }
    const filename = validateFilename(
      query.get('filename') ?? req.headers['x-asset-filename'],
      `${role}-${Date.now()}.${info.ext}`,
    );
    const dotIndex = filename.lastIndexOf('.');
    const extension = dotIndex === -1 ? '' : filename.slice(dotIndex + 1).toLowerCase();
    const normalizedExtension = extension === 'jpeg' ? 'jpg' : extension;
    if (normalizedExtension && normalizedExtension !== info.ext) {
      throw new ApiError(415, 'EXTENSION_MISMATCH', `扩展名 .${extension} 与真实类型 ${IMAGE_TYPES[info.mime].label} 不一致`);
    }

    const hash = sha256(buffer);
    const warnings = [];
    const shortSide = Math.min(info.width, info.height);
    if (shortSide < LIMITS.minShortSide) {
      warnings.push({
        code: 'LOW_RESOLUTION',
        message: `最短边 ${shortSide}px 低于建议 ${LIMITS.minShortSide}px，可先保存但建议补图`,
      });
    }
    // P1：上传即做真实解码与掩码来源判断，补拍提示随响应返回
    const usability = inspectAssetUsability({
      asset: {
        id: null, filename, role, mime: info.mime, ext: info.ext,
        width: info.width, height: info.height, subject_box: null,
      },
      bytes: buffer,
    });
    await store.putBlob(buffer, hash, info.ext);

    const result = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const siblings = Object.values(data.assets).filter(asset =>
        asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
      const active = siblings.filter(asset => asset.role_status === 'active');
      if (active.length >= LIMITS.maxAssetsPerProject) {
        throw new ApiError(409, 'ASSET_LIMIT', `每个项目最多 ${LIMITS.maxAssetsPerProject} 张生效素材，请先替换或调整职责`);
      }
      if (siblings.some(asset => asset.sha256 === hash)) {
        warnings.push({ code: 'DUPLICATE_CONTENT', message: '该项目已存在内容完全相同的素材' });
      }
      const conflicts = active.filter(asset => asset.role === role && ASSET_ROLES[role].exclusive);
      if (conflicts.length > 0 && onConflict !== 'replace') {
        throw new ApiError(409, 'REFERENCE_CONFLICT', `「${ASSET_ROLES[role].label}」职责已有素材，请确认保留哪一张，不能静默取一张`, {
          role,
          resolution: 'replace',
          candidates: conflicts.map(asset => ({ asset_id: asset.id, filename: asset.filename, created_at: asset.created_at })),
        });
      }
      const timestamp = now();
      const record = {
        id: newId('ast'),
        tenant_id: ctx.tenantId,
        project_id: project.id,
        filename,
        role,
        role_status: 'active',
        mime: info.mime,
        ext: info.ext,
        size_bytes: buffer.length,
        sha256: hash,
        content_hash: hash,
        width: info.width,
        height: info.height,
        warnings,
        source: 'upload',
        created_at: timestamp,
        updated_at: timestamp,
        created_by: ctx.actorId,
        superseded_by: null,
      };
      for (const conflict of conflicts) {
        conflict.role_status = 'superseded';
        conflict.superseded_by = record.id;
        conflict.updated_at = timestamp;
      }
      data.assets[record.id] = record;
      project.updated_at = timestamp;
      project.status = 'collecting_assets';
      const assets = Object.values(data.assets).filter(asset => asset.project_id === project.id);
      return {
        asset: record,
        readiness: computeReadiness(project, assets, latestTruth(data, project.id)),
        replaced: conflicts.map(asset => asset.id),
      };
    });

    send(201, {
      asset: serializeAsset(result.asset, projectId),
      warnings: result.asset.warnings,
      // P1：真实解码结果、掩码来源与补拍建议
      usability: { ...usability, asset_id: result.asset.id },
      replaced_asset_ids: result.replaced,
      readiness: result.readiness,
    });
  }

  async function sendAssetContent(ctx, projectId, assetId, send) {
    const asset = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const item = data.assets[assetId];
      if (!item || item.project_id !== project.id || item.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在');
      }
      return item;
    });
    const blob = await store.readBlob(asset.sha256, asset.ext);
    if (!blob) throw new ApiError(410, 'CONTENT_MISSING', '素材文件已不可用，请重新上传');
    send(200, blob, asset.mime);
  }

  /** R04：主体掩码预览。PNG 自动推导；JPEG/WebP 需要卖家确认的矩形，未给矩形时明确说明。 */
  async function sendSubjectMaskPreview(ctx, projectId, assetId, query, send) {
    const { asset, bytes } = await store.read(async data => {
      const project = findProject(data, ctx, projectId);
      const item = data.assets[assetId];
      if (!item || item.project_id !== project.id || item.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在');
      }
      if (item.role !== 'subject') {
        throw new ApiError(422, 'NOT_SUBJECT_ASSET', '只有主体素材可以生成掩码预览');
      }
      return { asset: item, bytes: await store.readBlob(item.sha256, item.ext) };
    });
    if (!bytes) throw new ApiError(410, 'CONTENT_MISSING', '素材文件已不可用，请重新上传');
    const box = query?.get('x') !== null && query?.get('x') !== undefined
      ? {
        x: Number(query.get('x')), y: Number(query.get('y')),
        width: Number(query.get('width')), height: Number(query.get('height')),
      }
      : asset.subject_box ?? null;
    const mask = await prepareSubjectMask({ bytes, mime: asset.mime, box });
    if (!mask.available) {
      throw new ApiError(422, mask.reason ?? 'MASK_UNAVAILABLE', mask.message ?? '无法生成主体掩码', {
        method: mask.method ?? null,
        accepted_formats: ['image/png', 'image/jpeg', 'image/webp（需确认商品矩形）'],
      });
    }
    send(200, mask.maskBytes, 'image/png', {
      'X-Mask-Method': mask.method,
      'X-Mask-Coverage': String(mask.coverage),
      'X-Mask-Has-Cutout': mask.has_cutout === false ? 'false' : 'true',
    });
  }

  /** R04：卖家调整商品矩形。只存归一化坐标，不修改原始素材像素。 */
  async function updateAssetSubjectBox(ctx, req, projectId, assetId, send) {
    const body = await readJson(req);
    const box = normalizeSubjectBox(body?.subject_box ?? body);
    if (!box) {
      throw new ApiError(422, 'INVALID_SUBJECT_BOX', '商品矩形需为 0—1 的归一化坐标，且宽高不小于画布 2%');
    }
    const updated = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const asset = data.assets[assetId];
      if (!asset || asset.project_id !== project.id || asset.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在');
      }
      if (asset.role !== 'subject') throw new ApiError(422, 'NOT_SUBJECT_ASSET', '只有主体素材可以设置商品矩形');
      if (asset.role_status !== 'active') throw new ApiError(409, 'ASSET_INACTIVE', '该素材已被替代，不能继续调整');
      asset.subject_box = box;
      asset.subject_box_updated_at = now();
      asset.subject_box_updated_by = ctx.actorId;
      project.updated_at = now();
      return serializeAsset(asset, project.id);
    });
    send(200, { asset: updated });
  }

  /**
   * R04：从素材提取候选事实。结果只是"候选"，一律 confirmed=false 交给用户逐项确认；
   * 未配置 OCR 时返回 configured=false 且不给任何候选，绝不用样例数据冒充识别。
   */
  async function extractAssetFacts(ctx, req, projectId, assetId, send) {
    await readJson(req).catch(() => ({}));
    const { asset, bytes } = await store.read(async data => {
      const project = findProject(data, ctx, projectId);
      const item = data.assets[assetId];
      if (!item || item.project_id !== project.id || item.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在');
      }
      if (item.role === 'style') {
        throw new ApiError(422, 'STYLE_NOT_FACT_SOURCE', '风格图不作为商品事实来源');
      }
      if (item.role_status !== 'active') throw new ApiError(409, 'ASSET_INACTIVE', '该素材已被替换');
      return { asset: item, bytes: await store.readBlob(item.sha256, item.ext) };
    });
    if (!bytes) throw new ApiError(410, 'CONTENT_MISSING', '素材文件已不可用，请重新上传');
    const ocr = injectedOcr ?? createOcrFromEnv(process.env);
    if (!ocr.configured) {
      send(200, {
        configured: false,
        mode: ocr.mode,
        note: ocr.note,
        candidates: [],
        asset_id: asset.id,
        acceptance: 'not_available',
      });
      return;
    }
    const result = await ocr.recognize({
      bytes, mime: asset.mime,
    });
    const candidates = result.status === 'ok'
      ? extractionCandidates({ lines: result.lines, assetId: asset.id })
      : [];
    send(200, {
      configured: true,
      mode: ocr.mode,
      acceptance: ocr.acceptance,
      note: ocr.acceptance === 'contract_only'
        ? 'OCR 已配置但识别准确率尚未用授权样本验收；候选值需逐项确认'
        : ocr.note,
      status: result.status,
      reason: result.reason ?? null,
      engine: result.engine ?? null,
      asset_id: asset.id,
      candidates,
    });
  }

  /**
   * 在既有 mutate 内追加一个事实版本（E03 变更确认与 M03 提交共用同一核心）。
   * 调用方必须已完成 validateTruthInput；乐观锁与确认闸口都在这里判定。
   */
  function applyTruthVersionIn(data, ctx, project, payload) {
    const assets = Object.values(data.assets)
      .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
    if (payload.base_version !== project.truth_head_version) {
      throw new ApiError(409, 'VERSION_CONFLICT', `事实版本已更新到 v${project.truth_head_version}，请基于最新版本重新提交`, {
        current_version: project.truth_head_version,
      });
    }
    const timestamp = now();
    const facts = payload.facts.map(fact => ({
      ...fact,
      confirmed_by: fact.confirmed ? ctx.actorId : null,
      confirmed_at: fact.confirmed ? timestamp : null,
    }));
    const version = project.truth_head_version + 1;
    const provisional = {
      version,
      sku: payload.sku,
      category: payload.category,
      facts,
      immutable_regions: payload.immutable_regions,
      critical_text: payload.critical_text,
      confirmation_status: payload.confirm ? 'confirmed' : 'draft',
    };
    const readiness = computeReadiness(project, assets, provisional);
    if (payload.confirm && readiness.blockers.length > 0) {
      throw new ApiError(409, 'CONFIRMATION_BLOCKED', '关键项未全部确认，无法确认商品事实版本', {
        blockers: readiness.blockers,
      });
    }
    const record = {
      id: newId('tv'),
      tenant_id: ctx.tenantId,
      project_id: project.id,
      version,
      base_version: payload.base_version,
      sku: payload.sku,
      category: payload.category,
      facts,
      immutable_regions: payload.immutable_regions,
      critical_text: payload.critical_text,
      confirmation_status: provisional.confirmation_status,
      blockers: readiness.blockers,
      warnings: readiness.warnings,
      content_hash: truthContentHash(provisional),
      created_by: ctx.actorId,
      created_at: timestamp,
    };
    data.truth_versions[record.id] = record;
    project.truth_head_version = version;
    project.confirmation_status = record.confirmation_status;
    project.status = record.confirmation_status === 'confirmed' ? 'ready' : 'drafting';
    project.updated_at = timestamp;
    return { record, readiness };
  }

  async function createTruthVersion(ctx, req, projectId, send) {
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const assets = Object.values(data.assets)
        .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
      const payload = validateTruthInput(body, { project, assets });
      return applyTruthVersionIn(data, ctx, project, payload);
    });
    send(201, { truth_version: result.record, readiness: result.readiness });
  }

  async function listTruthVersions(ctx, projectId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const versions = Object.values(data.truth_versions)
        .filter(item => item.project_id === project.id && item.tenant_id === ctx.tenantId)
        .sort((left, right) => left.version - right.version)
        .map(item => ({
          version: item.version,
          base_version: item.base_version,
          confirmation_status: item.confirmation_status,
          content_hash: item.content_hash,
          created_by: item.created_by,
          created_at: item.created_at,
          blocker_count: item.blockers.length,
        }));
      return { project_id: project.id, head_version: project.truth_head_version, versions };
    });
    send(200, result);
  }

  async function getTruthVersion(ctx, projectId, rawVersion, send) {
    const version = Number(rawVersion);
    if (!Number.isInteger(version) || version < 1) throw new ApiError(404, 'NOT_FOUND', '事实版本不存在');
    const found = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const item = Object.values(data.truth_versions).find(candidate =>
        candidate.project_id === project.id && candidate.tenant_id === ctx.tenantId && candidate.version === version);
      return item ?? null;
    });
    if (!found) throw new ApiError(404, 'NOT_FOUND', '事实版本不存在');
    send(200, { truth_version: found });
  }

  // ---------- E01：SKU 档案与包装包含物 ----------

  function skuProfilesOf(data, project) {
    return Object.values(data.sku_profiles ?? {})
      .filter(item => item.project_id === project.id && item.tenant_id === project.tenant_id)
      .sort((left, right) => left.version - right.version);
  }

  async function getSkuProfiles(ctx, projectId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const versions = skuProfilesOf(data, project);
      const head = versions[versions.length - 1] ?? null;
      if (!head) {
        // 单规格简化入口：无档案时返回派生视图，不伪造已确认档案
        return {
          project_id: project.id,
          head_version: 0,
          profile: null,
          view: simplifiedSkuView(project),
        };
      }
      return { project_id: project.id, head_version: head.version, profile: head, view: null };
    });
    send(200, result);
  }

  /** 在既有 mutate 内追加一个 SKU 档案版本（E01 提交与 E03 变更确认共用同一核心）。 */
  function applySkuProfilesIn(data, ctx, project, payload) {
    const head = project.sku_head_version ?? 0;
    if (payload.base_version !== head) {
      throw new ApiError(409, 'VERSION_CONFLICT', `SKU 档案已更新到 v${head}，请刷新后基于最新版本重新提交`, {
        current_version: head,
      });
    }
    if (payload.confirm && (payload.skus.length === 0 || payload.skus.some(sku => !sku.confirmed))) {
      throw new ApiError(409, 'CONFIRMATION_BLOCKED', '存在未确认的 SKU，无法确认档案：请逐项确认后再提交', {
        unconfirmed: payload.skus.filter(sku => !sku.confirmed).map(sku => sku.sku_code),
      });
    }
    const timestamp = now();
    const skus = payload.skus.map(sku => ({
      ...sku,
      id: sku.id ?? newId('sku'),
      confirmed_by: sku.confirmed ? ctx.actorId : null,
      confirmed_at: sku.confirmed ? timestamp : null,
    }));
    const version = head + 1;
    const entry = {
      id: newId('sp'),
      tenant_id: ctx.tenantId,
      project_id: project.id,
      version,
      base_version: payload.base_version,
      skus,
      confirmation_status: payload.confirm ? 'confirmed' : 'draft',
      content_hash: skuProfileContentHash({ skus }),
      created_by: ctx.actorId,
      created_at: timestamp,
    };
    data.sku_profiles[entry.id] = entry;
    project.sku_head_version = version;
    project.updated_at = timestamp;
    return entry;
  }

  async function putSkuProfiles(ctx, req, projectId, send) {
    const body = await readJson(req);
    const record = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const assets = Object.values(data.assets)
        .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
      const payload = validateSkuProfilesInput(body, { project, assets });
      return applySkuProfilesIn(data, ctx, project, payload);
    });
    send(201, { sku_profile: record });
  }

  async function listSkuVersions(ctx, projectId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const versions = skuProfilesOf(data, project).map(item => ({
        version: item.version,
        base_version: item.base_version,
        confirmation_status: item.confirmation_status,
        sku_count: item.skus.length,
        content_hash: item.content_hash,
        created_by: item.created_by,
        created_at: item.created_at,
      }));
      return { project_id: project.id, head_version: project.sku_head_version ?? 0, versions };
    });
    send(200, result);
  }

  async function getSkuVersion(ctx, projectId, rawVersion, send) {
    const version = Number(rawVersion);
    if (!Number.isInteger(version) || version < 1) throw new ApiError(404, 'NOT_FOUND', 'SKU 档案版本不存在');
    const found = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      return skuProfilesOf(data, project).find(item => item.version === version) ?? null;
    });
    if (!found) throw new ApiError(404, 'NOT_FOUND', 'SKU 档案版本不存在');
    send(200, { sku_profile: found });
  }

  // ---------- E04：SKU 防串图三层核对 ----------

  function headSkuProfileOf(data, project) {
    return skuProfilesOf(data, project).at(-1) ?? null;
  }

  function headTruthOf(data, project) {
    return Object.values(data.truth_versions ?? {})
      .filter(item => item.project_id === project.id && item.tenant_id === project.tenant_id)
      .sort((left, right) => left.version - right.version).at(-1) ?? null;
  }

  /**
   * 发起 SKU 三层核对（归属/结构/视觉）：
   * - 幂等：同版本同指纹的 open 问题不重复开立；已复核的问题不随重核复开（复核绑定版本持续有效）；
   * - 自动收口：复核时条件已不存在的 review 项与 structure blocker 记 recheck_clear；
   *   ownership blocker 永不自动收口（删除关联不能解除确定阻断）；
   * - 问题绑定 version_id：新版本必须重核，一次人工确认不能永久放行后续版本。
   */
  async function runSkuChecks(ctx, req, projectId, send) {
    const body = await readJson(req);
    const runIdFilter = typeof body?.run_id === 'string' && body.run_id.trim() !== ''
      ? body.run_id.trim() : null;
    const outcome = await store.mutate(async data => {
      const project = findProject(data, ctx, projectId);
      const profile = headSkuProfileOf(data, project);
      const truth = headTruthOf(data, project);
      const runs = Object.values(data.runs ?? {})
        .filter(run => run.tenant_id === ctx.tenantId && run.project_id === project.id)
        .filter(run => !runIdFilter || run.id === runIdFilter)
        .sort((left, right) => String(left.created_at ?? '').localeCompare(String(right.created_at ?? '')));
      if (runIdFilter && runs.length === 0) throw new ApiError(404, 'NOT_FOUND', '指定的任务不存在');
      const assetsById = new Map(Object.values(data.assets ?? {})
        .filter(asset => asset.tenant_id === ctx.tenantId && asset.project_id === project.id)
        .map(asset => [asset.id, asset]));
      const dependencies = Object.values(data.image_dependencies ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id);
      const existingIssues = Object.values(data.check_issues ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id);
      const timestamp = now();
      // 未配置的适配器（createOcrFromEnv 的 not_configured 形态）不消耗预算、不发起调用：视觉层保持未知
      const ocrConfigured = Boolean(ocrAdapter) && ocrAdapter.configured !== false;
      let ocrBudget = SKU_CHECK_OCR_BUDGET;
      let checked = 0;
      let created = 0;
      let autoCleared = 0;
      for (const run of runs) {
        for (const deliverable of run.deliverables ?? []) {
          const version = (run.versions ?? []).find(item =>
            item.deliverable_id === deliverable.deliverable_id && item.active === true) ?? null;
          if (!version) continue;
          checked += 1;
          const dependencyRecord = dependencies.find(item =>
            item.run_id === run.id && item.deliverable_id === deliverable.deliverable_id
            && item.version_id === version.id) ?? null;
          // 版本冻结文字层优先；旧版本无冻结层时回落编译计划层；都没有 → 结构层保持未知
          let textLayers = Array.isArray(version.text_layers) && version.text_layers.length > 0
            ? version.text_layers : null;
          if (!textLayers) {
            const planTarget = (run.execution?.plan?.deliverables ?? [])
              .find(item => item.deliverable_id === deliverable.deliverable_id) ?? null;
            textLayers = Array.isArray(planTarget?.text_layers) && planTarget.text_layers.length > 0
              ? planTarget.text_layers : null;
          }
          // 视觉层：未配置 OCR 保持未知；配置了则在单次请求预算内识别，超预算同样保持未知
          let ocr = null;
          if (ocrConfigured) {
            if (ocrBudget > 0) {
              ocrBudget -= 1;
              try {
                const bytes = await store.readBlob(version.hash, version.format ?? 'png');
                ocr = bytes
                  ? await ocrAdapter.recognize({
                      bytes, mime: version.format === 'jpg' ? 'image/jpeg' : `image/${version.format ?? 'png'}` })
                  : { status: 'error', reason: 'FILE_MISSING' };
              } catch (error) {
                ocr = { status: 'error', reason: error?.message ?? 'OCR_CALL_FAILED' };
              }
            } else {
              ocr = { status: 'error', reason: 'BUDGET_LIMIT' };
            }
          }
          const drafts = evaluateSkuChecks({
            run, version, dependencyRecord, skuProfile: profile, truth,
            project, assetsById, textLayers, ocr,
            priorIssues: existingIssues.filter(item => item.version_id === version.id),
          });
          const fresh = new Map(drafts.map(draft => [draft.fingerprint, draft]));
          const ofVersion = existingIssues.filter(item => item.version_id === version.id);
          for (const old of ofVersion.filter(item => item.status === 'open' && !fresh.has(item.fingerprint))) {
            const clearable = old.severity === 'review' || old.layer === 'structure';
            if (!clearable) continue;
            old.status = 'resolved';
            old.resolution = {
              action: AUTO_CLEAR_ACTION, actor: ctx.actorId, at: timestamp,
              reason: '再次核对时该问题的条件已不存在（档案/事实已修正）',
              version_id: old.version_id,
              truth_version: truth?.version ?? null,
              sku_profile_version: profile?.version ?? null,
            };
            autoCleared += 1;
          }
          for (const [fingerprint, draft] of fresh) {
            if (ofVersion.some(item => item.fingerprint === fingerprint)) continue;
            const id = newId('chk');
            const record = {
              id, fingerprint,
              tenant_id: ctx.tenantId, project_id: project.id,
              run_id: run.id, deliverable_id: deliverable.deliverable_id, version_id: version.id,
              layer: draft.layer, code: draft.code, severity: draft.severity,
              message: draft.message, evidence: draft.evidence,
              truth_version: truth?.version ?? null,
              sku_profile_version: profile?.version ?? null,
              status: 'open', resolution: null,
              created_by: ctx.actorId, created_at: timestamp,
            };
            data.check_issues[id] = record;
            existingIssues.push(record);
            created += 1;
          }
        }
      }
      return { checked, created, auto_cleared: autoCleared, ocr_configured: ocrConfigured };
    });
    const listed = await readSkuChecks(ctx, projectId);
    send(200, { ...outcome, ...listed });
  }

  /** 项目核对问题查询：补展示辅助（交付物名、版本号、是否当前选用），按层分组计数。 */
  async function readSkuChecks(ctx, projectId) {
    return store.read(data => {
      const project = findProject(data, ctx, projectId);
      const runsById = new Map(Object.values(data.runs ?? {})
        .filter(run => run.tenant_id === ctx.tenantId && run.project_id === project.id)
        .map(run => [run.id, run]));
      const issues = Object.values(data.check_issues ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id)
        .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))
        .map(item => {
          const run = runsById.get(item.run_id) ?? null;
          const target = run?.deliverables?.find(d => d.deliverable_id === item.deliverable_id) ?? null;
          const version = run?.versions?.find(v => v.id === item.version_id) ?? null;
          return presentCheckIssue({
            ...item,
            deliverable_label: target?.label ?? item.deliverable_id,
            version_number: version?.number ?? null,
            version_active: version ? target?.active_version_id === version.id : null,
          });
        });
      const summary = Object.fromEntries(CHECK_LAYERS.map(layer => [layer, {
        open: issues.filter(item => item.layer === layer && item.status === 'open').length,
        blocker: issues.filter(item => item.layer === layer && item.status === 'open' && item.severity === 'blocker').length,
      }]));
      return { project_id: project.id, issues, summary };
    });
  }

  async function listSkuChecks(ctx, projectId, send) {
    send(200, await readSkuChecks(ctx, projectId));
  }

  async function getCheckIssue(ctx, issueId, send) {
    const found = await store.read(data => {
      const issue = data.check_issues?.[issueId] ?? null;
      if (!issue || issue.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '核对问题不存在');
      return presentCheckIssue(issue);
    });
    send(200, { issue: found });
  }

  /**
   * 人工复核/更正归属：依据必填；blocker 不能用「确认无误」放行（满意不覆盖硬错误）；
   * 更正归属（reassign）仅限归属层，目标 SKU 必须在当前档案内，并在依赖记录留 manual 痕迹。
   */
  async function resolveCheckIssue(ctx, req, issueId, send) {
    const body = await readJson(req);
    const outcome = await store.mutate(data => {
      const issue = data.check_issues?.[issueId] ?? null;
      if (!issue || issue.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '核对问题不存在');
      const project = data.projects?.[issue.project_id] ?? null;
      if (!project) throw new ApiError(404, 'NOT_FOUND', '核对问题所属项目不存在');
      const profile = headSkuProfileOf(data, project);
      const input = validateResolveInput(body, issue, profile);
      const timestamp = now();
      issue.status = 'resolved';
      issue.resolution = {
        action: input.action, actor: ctx.actorId, reason: input.reason, at: timestamp,
        version_id: issue.version_id,
        truth_version: issue.truth_version ?? null,
        sku_profile_version: profile?.version ?? null,
        target_sku_id: input.target_sku_id ?? null,
      };
      if (input.action === 'reassign') {
        // 可追溯：在依赖记录并入 manual sku 条目；deterministic 条目不删不动
        const entry = {
          kind: 'sku', ref: input.target_sku_id, evidence: 'manual',
          note: `E04 归属更正（原问题 ${issue.code}）`, reason: input.reason,
          actor: ctx.actorId, at: timestamp,
        };
        const record = Object.values(data.image_dependencies ?? {}).find(item =>
          item.run_id === issue.run_id && item.deliverable_id === issue.deliverable_id
          && item.version_id === issue.version_id) ?? null;
        if (record) {
          record.entries = mergeManualEntries(record.entries, [entry]);
        } else {
          const id = newId('dep');
          data.image_dependencies[id] = {
            id, tenant_id: ctx.tenantId, project_id: issue.project_id,
            run_id: issue.run_id, deliverable_id: issue.deliverable_id, version_id: issue.version_id,
            entries: [entry], status: 'active', created_by: ctx.actorId, created_at: timestamp,
          };
        }
      }
      return issue;
    });
    send(200, { issue: presentCheckIssue(outcome) });
  }

  // ---------- E04：按 SKU 导出 ----------

  async function createSkuExportRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    const skuId = typeof body?.sku_id === 'string' ? body.sku_id.trim() : '';
    if (!skuId) throw new ApiError(422, 'INVALID_FIELD', 'sku_id 必填：按 SKU 导出必须指明目标 SKU');
    const result = await jobs.createSkuExport(ctx, projectId, { skuId });
    send(201, result);
  }

  async function listSkuExportsRoute(ctx, projectId, send) {
    const result = await jobs.listExports(ctx, { projectId });
    send(200, { ...result, exports: result.exports.filter(item => item.kind === 'sku_export') });
  }

  // ---------- E05：售前问题分流 ----------

  /**
   * 问题组引用的 SKU 在当前档案里重新定位。档案更新会重生成 SKU id，
   * 因此 id 失效时按商家 SKU 编号回落；都找不到返回 null（不伪造归属）。
   */
  function resolveQuestionSku(profile, group) {
    const skus = profile?.skus ?? [];
    const byId = group.sku_id ? skus.find(item => item.id === group.sku_id) ?? null : null;
    if (byId) return byId;
    if (group.sku_code) return skus.find(item => item.sku_code === group.sku_code) ?? null;
    return null;
  }

  /** 复用候选只取当前通过全部导出闸口的版本；非商品图问题与无 SKU 问题不列。 */
  async function reusableVersionsFor(ctx, projectId, skuId, category) {
    if (!skuId || OUT_OF_SCOPE_CATEGORIES.includes(category)) return [];
    const plan = await jobs.planSkuAvailability(ctx, projectId, skuId);
    return plan.ok ? plan.included : [];
  }

  /** 分析结果绑定的档案/事实版本；之后任一版本更新都提示需要重新分析，旧确认不自动放行。 */
  function questionStale(data, project, group) {
    const truth = headTruthOf(data, project);
    if ((group.facts_snapshot?.truth_version ?? null) !== (truth?.version ?? null)) return true;
    if (!group.sku_id) return false;
    const profile = headSkuProfileOf(data, project);
    return (group.facts_snapshot?.sku_profile_version ?? null) !== (profile?.version ?? null);
  }

  /**
   * 分析售前问题：输入先脱敏校验（含个人信息直接拒绝入库），再按当前 SKU/事实做五类分流。
   * 幂等键必填：同一键重放返回原问题组；键被不同请求复用 → 409。
   * 分析入库不消耗生图额度，也不自动补事实。
   */
  async function analyzeQuestionRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey === '') {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '分析售前问题必须带 Idempotency-Key，避免同一问题重复入库');
    }
    const input = validateQuestionInput(body);
    const fingerprint = fingerprintOf({ project_id: projectId, body });
    // 先只读确认项目与 SKU 身份，再用导出闸口算出「已有图可复用」候选
    const scoped = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const profile = headSkuProfileOf(data, project);
      let sku = null;
      if (input.skuId) {
        sku = (profile?.skus ?? []).find(item => item.id === input.skuId) ?? null;
        if (!sku) throw new ApiError(404, 'NOT_FOUND', '指定的 SKU 不在当前档案内');
      }
      return { projectId: project.id, sku };
    });
    const category = suggestCategory(input.text);
    const reusableVersions = await reusableVersionsFor(ctx, scoped.projectId, scoped.sku?.id ?? null, category);
    const outcome = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const existing = Object.values(data.question_groups ?? {}).find(item =>
        item.tenant_id === ctx.tenantId && item.idempotency_key === idempotencyKey) ?? null;
      if (existing) {
        if (existing.idempotency_fingerprint !== fingerprint) {
          throw new ApiError(409, 'IDEMPOTENCY_KEY_CONFLICT',
            '该 Idempotency-Key 已用于另一条不同的问题，请更换后再提交', { group_id: existing.id });
        }
        return { group: existing, replayed: true };
      }
      const profile = headSkuProfileOf(data, project);
      const truth = headTruthOf(data, project);
      const sku = input.skuId ? (profile?.skus ?? []).find(item => item.id === input.skuId) ?? null : null;
      if (input.skuId && !sku) throw new ApiError(404, 'NOT_FOUND', '指定的 SKU 不在当前档案内');
      const analysis = analyzeQuestion({ category, sku, skuProfile: profile, truth, reusableVersions });
      // 同一项目同一问题文本再次出现：关联到最近一条，提示先看现有适用图（不合并、不覆盖历史）
      const prior = Object.values(data.question_groups ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id
          && item.text.trim() === input.text)
        .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))[0] ?? null;
      const id = newId('qg');
      const timestamp = now();
      const record = {
        id,
        tenant_id: ctx.tenantId,
        project_id: project.id,
        text: input.text,
        sku_id: sku?.id ?? null,
        sku_code: sku?.sku_code ?? null,
        category_suggested: category,
        category_final: category,
        frequency: input.frequency,
        frequency_source: input.frequency ? 'manual' : null,
        result: analysis.result,
        detail: analysis.detail,
        duplicate_of: prior?.id ?? null,
        facts_snapshot: {
          truth_version: truth?.version ?? null,
          sku_profile_version: profile?.version ?? null,
        },
        status: 'open',
        confirmed_at: null,
        confirmed_by: null,
        review_history: [],
        idempotency_key: idempotencyKey,
        idempotency_fingerprint: fingerprint,
        created_by: ctx.actorId,
        created_at: timestamp,
        updated_at: timestamp,
      };
      data.question_groups[id] = record;
      return { group: record, replayed: false, stale: false };
    });
    send(outcome.replayed ? 200 : 201, {
      group: presentQuestionGroup(outcome.group),
      facts_stale: outcome.stale ?? false,
      replayed: outcome.replayed,
    });
  }

  async function listQuestionGroups(ctx, projectId, query, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const statusFilter = typeof query?.get === 'function' ? query.get('status') ?? null : null;
      const groups = Object.values(data.question_groups ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id)
        .filter(item => !statusFilter || item.status === statusFilter)
        .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))
        .map(item => ({
          ...presentQuestionGroup(item),
          facts_stale: questionStale(data, project, item),
        }));
      const summary = {
        total: groups.length,
        open: groups.filter(item => item.status === 'open').length,
        confirmed: groups.filter(item => item.status === 'confirmed').length,
        by_result: Object.fromEntries(QUESTION_RESULTS.map(key =>
          [key, groups.filter(item => item.result === key).length])),
      };
      return { project_id: project.id, groups, summary };
    });
    send(200, result);
  }

  async function getQuestionGroup(ctx, groupId, send) {
    const result = await store.read(data => {
      const group = data.question_groups?.[groupId] ?? null;
      if (!group || group.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '售前问题不存在');
      const project = data.projects?.[group.project_id] ?? null;
      if (!project) throw new ApiError(404, 'NOT_FOUND', '售前问题所属项目不存在');
      return {
        group: presentQuestionGroup(group),
        facts_stale: questionStale(data, project, group),
      };
    });
    send(200, result);
  }

  /**
   * 归类改正 / 确认结果：
   * - correct：按当前档案与事实重跑确定性分析（商家可改正系统归类），并清掉旧确认；
   * - confirm：确认推荐图种与提纲；分析所依据的档案/事实已更新（stale）时拒绝确认，要求重新分析。
   */
  async function reviewQuestionGroup(ctx, req, groupId, send) {
    const body = await readJson(req);
    const action = String(body?.action ?? '').trim();
    if (action !== 'confirm' && action !== 'correct') {
      throw new ApiError(422, 'INVALID_FIELD', 'action 必须为 confirm（确认结果）或 correct（改正归类）');
    }
    const allowed = [...QUESTION_CATEGORIES, ...OUT_OF_SCOPE_CATEGORIES];
    let category = null;
    if (action === 'correct') {
      category = String(body?.category ?? '').trim();
      if (!allowed.includes(category)) {
        throw new ApiError(422, 'INVALID_FIELD', `category 必须为 ${allowed.join(' / ')} 之一`, { allowed });
      }
    }
    const scoped = await store.read(data => {
      const group = data.question_groups?.[groupId] ?? null;
      if (!group || group.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '售前问题不存在');
      const project = data.projects?.[group.project_id] ?? null;
      if (!project) throw new ApiError(404, 'NOT_FOUND', '售前问题所属项目不存在');
      const sku = resolveQuestionSku(headSkuProfileOf(data, project), group);
      return { projectId: project.id, sku, group };
    });
    const reusableVersions = action === 'correct'
      ? await reusableVersionsFor(ctx, scoped.projectId, scoped.sku?.id ?? null, category)
      : [];
    const outcome = await store.mutate(data => {
      const group = data.question_groups?.[groupId] ?? null;
      if (!group || group.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '售前问题不存在');
      const project = findProject(data, ctx, group.project_id);
      if (action === 'confirm' && questionStale(data, project, group)) {
        throw new ApiError(409, 'QUESTION_STALE',
          '该问题的分析基于旧的档案/事实版本，确认已不可信；请改正归类以按当前版本重新分析', {
            facts_snapshot: group.facts_snapshot ?? null,
          });
      }
      const timestamp = now();
      if (action === 'correct') {
        const profile = headSkuProfileOf(data, project);
        const truth = headTruthOf(data, project);
        const sku = resolveQuestionSku(profile, group);
        const analysis = analyzeQuestion({ category, sku, skuProfile: profile, truth, reusableVersions });
        group.category_final = category;
        group.result = analysis.result;
        group.detail = analysis.detail;
        group.sku_id = sku?.id ?? group.sku_id ?? null;
        group.sku_code = sku?.sku_code ?? group.sku_code ?? null;
        group.facts_snapshot = {
          truth_version: truth?.version ?? null,
          sku_profile_version: profile?.version ?? null,
        };
        group.status = 'open';
        group.confirmed_at = null;
        group.confirmed_by = null;
      } else {
        group.status = 'confirmed';
        group.confirmed_at = timestamp;
        group.confirmed_by = ctx.actorId;
      }
      group.review_history = [...(group.review_history ?? []).slice(-9), {
        action, category, actor: ctx.actorId, at: timestamp, result: group.result,
      }];
      group.updated_at = timestamp;
      return { group: { ...group }, stale: questionStale(data, project, group) };
    });
    send(200, { group: presentQuestionGroup(outcome.group), facts_stale: outcome.stale });
  }

  // ---------- E06：三种说明图（确定性排版 / 事实审计 / 复核选版 / 替换清单 / 采用反馈） ----------

  function explainerRecordsOf(data, project) {
    return Object.values(data.explainers ?? {})
      .filter(item => item.tenant_id === project.tenant_id && item.project_id === project.id);
  }

  function findExplainer(data, ctx, explainerId) {
    const record = data.explainers?.[explainerId] ?? null;
    if (!record || record.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '说明图不存在');
    const project = data.projects?.[record.project_id] ?? null;
    if (!project) throw new ApiError(404, 'NOT_FOUND', '说明图所属项目不存在');
    return { record, project };
  }

  function activeExplainerVersion(record) {
    const versions = record?.versions ?? [];
    return versions.find(item => item.active === true) ?? versions[versions.length - 1] ?? null;
  }

  function explainerInputOf(body) {
    const kind = String(body?.kind ?? '').trim();
    if (!EXPLAINER_KINDS.includes(kind)) {
      throw new ApiError(422, 'INVALID_FIELD', `kind 必须为 ${EXPLAINER_KINDS.join(' / ')}`);
    }
    return {
      kind,
      skuId: String(body?.sku_id ?? '').trim() || null,
      peerSkuId: body?.peer_sku_id ? String(body.peer_sku_id).trim() : null,
      edits: body?.edits && typeof body.edits === 'object' && !Array.isArray(body.edits) ? body.edits : {},
      basePhoto: body?.base_photo && typeof body.base_photo === 'object' && !Array.isArray(body.base_photo) ? body.base_photo : null,
      requirePhoto: body?.require_photo === true,
      force: body?.force === true,
    };
  }

  function buildExplainerPlanIn(data, ctx, projectId, input) {
    const project = findProject(data, ctx, projectId);
    const skuProfile = headSkuProfileOf(data, project);
    const truth = headTruthOf(data, project);
    const built = buildExplainerPlan({
      kind: input.kind, skuProfile, skuId: input.skuId, peerSkuId: input.peerSkuId, truth,
    });
    if (!built.ok) return { project, skuProfile, truth, plan: built, issues: [] };
    const applied = applyExplainerEdits({ plan: built, edits: input.edits });
    return { project, skuProfile, truth, plan: applied.plan, issues: applied.issues };
  }

  /** 说明图身份：以商家编号为准（档案重写可能换内部 ID，编号才是稳定标识）。 */
  function explainerIdentityOf(kind, sku, peer = null) {
    const key = value => String(value?.sku_code ?? value?.id ?? '');
    return `${kind}|${key(sku)}|${key(peer)}`;
  }

  /** 底图身份：同一张底图才算同一张成品图；换底图是另一次制作。 */
  function basePhotoKey(basePhoto) {
    if (!basePhoto) return 'none';
    const type = String(basePhoto.type ?? '').trim();
    if (type === 'asset') return `asset:${String(basePhoto.asset_id ?? '').trim()}`;
    if (type === 'version') {
      return `version:${String(basePhoto.run_id ?? '').trim()}:${String(basePhoto.deliverable_id ?? '').trim()}:${String(basePhoto.version_id ?? '').trim()}`;
    }
    return `invalid:${type}`;
  }

  /** 同一 SKU、同一档案版本、同一排版 = 同一张图：不重复制作。 */
  function findDuplicateExplainer(data, project, plan, skuProfile, truth) {
    const identity = explainerIdentityOf(plan.kind, plan.sku, plan.peer_sku);
    const same = explainerRecordsOf(data, project).filter(item =>
      explainerIdentityOf(item.kind, item.sku, item.peer_sku) === identity);
    for (const record of same) {
      const active = activeExplainerVersion(record);
      if (!active || active.plan?.plan_hash !== plan.plan_hash) continue;
      if (explainerStale({ version: active, skuProfile, truth }).stale) continue;
      return { record, version: active };
    }
    return null;
  }

  /**
   * 底图来源只接受两种合法来源：
   * - 商家自己上传且生效中的素材（免费复用）；
   * - 已通过按 SKU 导出闸口的图片版本（等于继承该版本权益，未付费/未通过检查的版本一律拒绝）。
   */
  async function resolveExplainerBasePhoto(ctx, projectId, skuId, basePhoto) {
    if (!basePhoto) return { source: null, dataUri: null };
    const type = String(basePhoto.type ?? '').trim();
    if (type === 'asset') {
      const assetId = String(basePhoto.asset_id ?? '').trim();
      if (!assetId) throw new ApiError(422, 'INVALID_FIELD', 'base_photo.asset_id 必填');
      const asset = await store.read(data => {
        const project = findProject(data, ctx, projectId);
        const found = data.assets?.[assetId] ?? null;
        if (!found || found.tenant_id !== ctx.tenantId || found.project_id !== project.id) {
          throw new ApiError(404, 'NOT_FOUND', '底图素材不存在');
        }
        return { ...found };
      });
      if (asset.role_status !== 'active') {
        throw new ApiError(409, 'BASE_PHOTO_INACTIVE', '底图素材已失效，请改用生效中的素材');
      }
      if (asset.role === 'style') {
        throw new ApiError(422, 'BASE_PHOTO_INVALID', '风格参考图只用于氛围参考，不能作为说明图底图');
      }
      const bytes = await store.readBlob(asset.sha256, asset.ext);
      if (!bytes) throw new ApiError(409, 'BASE_PHOTO_MISSING', '底图素材文件已不可读取');
      return {
        source: { type: 'asset', asset_id: asset.id, sha256: asset.sha256 },
        dataUri: `data:${asset.mime};base64,${bytes.toString('base64')}`,
      };
    }
    if (type !== 'version') {
      throw new ApiError(422, 'INVALID_FIELD', 'base_photo.type 必须为 asset（商家素材）或 version（已过闸口的图片版本）');
    }
    const runId = String(basePhoto.run_id ?? '').trim();
    const deliverableId = String(basePhoto.deliverable_id ?? '').trim();
    const versionId = String(basePhoto.version_id ?? '').trim();
    if (!runId || !deliverableId || !versionId) {
      throw new ApiError(422, 'INVALID_FIELD', '选择图片版本作底图时必须提供 run_id / deliverable_id / version_id');
    }
    const found = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const run = data.runs?.[runId] ?? null;
      if (!run || run.tenant_id !== ctx.tenantId || run.project_id !== project.id) {
        throw new ApiError(404, 'NOT_FOUND', '底图任务不存在');
      }
      const version = (run.versions ?? []).find(item => item.id === versionId && item.deliverable_id === deliverableId) ?? null;
      if (!version) throw new ApiError(404, 'NOT_FOUND', '底图版本不存在');
      return { hash: version.hash, format: version.format ?? 'png' };
    });
    const availability = await jobs.planSkuAvailability(ctx, projectId, skuId);
    const included = (availability.included ?? []).some(item => item.version_id === versionId);
    if (!included) {
      const excluded = (availability.excluded ?? []).find(item => item.version_id === versionId) ?? null;
      throw new ApiError(422, 'SOURCE_NOT_ENTITLED',
        excluded?.reason === 'ENTITLEMENT_NOT_SETTLED'
          ? '该底图版本的成品额度尚未结算：未付费底图不能免费用于说明图导出'
          : '该底图版本未通过导出闸口（归属/检查/权益），不能作为说明图底图；免费排版只继承合法可导出版本的权益',
        { version_id: versionId, reason: excluded?.reason ?? availability.code ?? 'NOT_INCLUDED' });
    }
    const bytes = await store.readBlob(found.hash, found.format);
    if (!bytes) throw new ApiError(409, 'BASE_PHOTO_MISSING', '底图版本文件已不可读取');
    return {
      source: { type: 'version', run_id: runId, deliverable_id: deliverableId, version_id: versionId, sha256: found.hash },
      dataUri: `data:image/${found.format === 'jpg' ? 'jpeg' : 'png'};base64,${bytes.toString('base64')}`,
    };
  }

  async function renderExplainer(plan, base) {
    const svg = renderExplainerSvg(plan, { baseDataUri: base?.dataUri ?? null });
    const png = await renderSvgPng(svg, plan.canvas);
    const hash = sha256(png);
    await store.putBlob(png, hash, 'png');
    return { svg, hash, bytes: png };
  }

  function makeExplainerVersion({ record, plan, base, rendered, ctx, truth, at, edits = null }) {
    const audit = auditExplainerPlan(plan, { truth });
    const version = {
      id: newId('exv'),
      number: ((record.versions ?? []).at(-1)?.number ?? 0) + 1,
      active: true,
      superseded_at: null,
      plan,
      svg_hash: sha256(Buffer.from(rendered.svg)),
      hash: rendered.hash,
      format: 'png',
      width: plan.canvas.width,
      height: plan.canvas.height,
      checks: { audit, claims: audit.claims, source_photo: base.source ?? null },
      review: { decision: 'pending', reason: null, by: null, at: null },
      dependencies: dependencyEntriesFor({ plan, truth, basePhoto: base.source }),
      base_photo: base.source ?? null,
      edits: edits ?? { from_version_id: null, changes: [] },
      created_by: ctx.actorId,
      created_at: at,
    };
    for (const previous of record.versions ?? []) {
      if (previous.active !== true) continue;
      previous.active = false;
      previous.superseded_at = at;
    }
    record.versions = [...(record.versions ?? []), version];
    record.status = audit.ok ? 'checked' : 'needs_review';
    record.updated_at = at;
    return version;
  }

  function presentExplainerIn(data, ctx, record) {
    const project = data.projects?.[record.project_id] ?? null;
    return presentExplainer({
      record,
      skuProfile: project ? headSkuProfileOf(data, project) : null,
      truth: project ? headTruthOf(data, project) : null,
    });
  }

  async function listExplainers(ctx, projectId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const skuProfile = headSkuProfileOf(data, project);
      const truth = headTruthOf(data, project);
      const items = explainerRecordsOf(data, project)
        .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')))
        .map(record => presentExplainer({ record, skuProfile, truth }));
      return {
        project_id: project.id,
        explainers: items,
        summary: {
          total: items.length,
          active: items.filter(item => item.status === 'active').length,
          awaiting_review: items.filter(item => item.status === 'awaiting_review').length,
          stale: items.filter(item => item.status === 'stale').length,
        },
      };
    });
    send(200, result);
  }

  /** 预览：只计算排版与重复项，不落库、不渲染、不生图。 */
  async function previewExplainerRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    const input = explainerInputOf(body);
    const result = await store.read(data => {
      const { project, skuProfile, truth, plan, issues } = buildExplainerPlanIn(data, ctx, projectId, input);
      if (!plan.ok) {
        return { project_id: project.id, plan, issues, duplicate: null, photo_quote: input.requirePhoto ? EXPLAINER_PHOTO_QUOTE : null };
      }
      const duplicate = findDuplicateExplainer(data, project, plan, skuProfile, truth);
      const audit = plan.ok ? auditExplainerPlan(plan, { truth }) : null;
      return {
        project_id: project.id,
        plan,
        issues,
        audit,
        ready: Boolean(plan.ok && audit?.ok && issues.length === 0),
        duplicate: duplicate ? {
          explainer_id: duplicate.record.id,
          version_id: duplicate.version.id,
          version_number: duplicate.version.number,
          message: `同一档案版本已有同排版说明图（v${duplicate.version.number}）：可直接下载/微调，确需重做请显式重做`,
        } : null,
        needs_photo: input.requirePhoto && !input.basePhoto,
        photo_quote: input.requirePhoto && !input.basePhoto ? EXPLAINER_PHOTO_QUOTE : null,
        credit_cost: 0,
      };
    });
    send(200, result);
  }

  async function createExplainerRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey === '') {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '创建说明图必须带 Idempotency-Key，避免重复制作与重复版本');
    }
    const input = explainerInputOf(body);
    const fingerprint = fingerprintOf({ project_id: projectId, body });

    const replay = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const existing = explainerRecordsOf(data, project).find(item => item.idempotency_key === idempotencyKey) ?? null;
      if (!existing) return null;
      if (existing.idempotency_fingerprint && existing.idempotency_fingerprint !== fingerprint) {
        throw new ApiError(409, 'IDEMPOTENCY_KEY_CONFLICT',
          '该 Idempotency-Key 已用于另一份不同的说明图请求，请更换后再提交', { explainer_id: existing.id });
      }
      return { explainer: presentExplainerIn(data, ctx, existing), replayed: true };
    });
    if (replay) return send(200, replay);

    const prepared = await store.read(data => {
      const { project, skuProfile, truth, plan, issues } = buildExplainerPlanIn(data, ctx, projectId, input);
      if (!plan.ok) throw new ApiError(422, plan.code, plan.message, { missing: plan.missing ?? [] });
      if (issues.length > 0) {
        throw new ApiError(422, issues[0].code ?? 'INVALID_FIELD', issues[0].message, { issues });
      }
      if (plan.claims?.blocked?.length > 0) {
        throw new ApiError(422, 'CLAIM_NOT_ALLOWED', '文案含未经验证的承诺表达，说明图不能替商家下结论', { blocked: plan.claims.blocked });
      }
      const audit = auditExplainerPlan(plan, { truth });
      if (!audit.ok) {
        throw new ApiError(409, 'FACT_CONFLICT', 'SKU 档案与已确认事实存在矛盾，不能生成说明图', { mismatches: audit.mismatches });
      }
      const found = input.force ? null : findDuplicateExplainer(data, project, plan, skuProfile, truth);
      // 底图不同就是另一次制作：不能把旧底图成品当作本次结果返回
      const duplicate = found && basePhotoKey(found.version.base_photo) === basePhotoKey(input.basePhoto)
        ? found : null;
      return {
        project_id: project.id,
        plan,
        duplicate: duplicate ? { record_id: duplicate.record.id, version_id: duplicate.version.id, number: duplicate.version.number } : null,
      };
    });
    if (prepared.duplicate) {
      const result = await store.read(data => {
        const record = data.explainers[prepared.duplicate.record_id] ?? null;
        if (!record) throw new ApiError(404, 'NOT_FOUND', '说明图不存在');
        return {
          explainer: presentExplainerIn(data, ctx, record),
          duplicate: true,
          message: `已有同排版说明图 v${prepared.duplicate.number}，未重复制作；如需重做请显式传 force=true`,
        };
      });
      return send(200, result);
    }
    if (input.requirePhoto && !input.basePhoto) {
      throw new ApiError(409, 'PHOTO_SOURCE_REQUIRED',
        '没有可用的合法底图：说明图排版免费，但新照片需要先确认报价并单独发起生成',
        { quote: EXPLAINER_PHOTO_QUOTE });
    }
    const base = await resolveExplainerBasePhoto(ctx, projectId, prepared.plan.sku?.id ?? input.skuId, input.basePhoto);
    const rendered = await renderExplainer(prepared.plan, base);

    const outcome = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const existing = explainerRecordsOf(data, project).find(item => item.idempotency_key === idempotencyKey) ?? null;
      if (existing) {
        if (existing.idempotency_fingerprint && existing.idempotency_fingerprint !== fingerprint) {
          throw new ApiError(409, 'IDEMPOTENCY_KEY_CONFLICT', '该 Idempotency-Key 已用于另一份不同的说明图请求，请更换后再提交', { explainer_id: existing.id });
        }
        return { explainer: presentExplainerIn(data, ctx, existing), replayed: true };
      }
      const truth = headTruthOf(data, project);
      const timestamp = now();
      const sameIdentity = explainerRecordsOf(data, project).find(item =>
        explainerIdentityOf(item.kind, item.sku, item.peer_sku)
        === explainerIdentityOf(prepared.plan.kind, prepared.plan.sku, prepared.plan.peer_sku)) ?? null;
      const record = sameIdentity ?? {
        id: newId('ex'),
        schema_version: 1,
        tenant_id: ctx.tenantId,
        project_id: project.id,
        kind: prepared.plan.kind,
        kind_label: EXPLAINER_KIND_LABELS[prepared.plan.kind],
        sku: prepared.plan.sku,
        peer_sku: prepared.plan.peer_sku,
        status: 'checked',
        versions: [],
        selected_version_id: null,
        adoption: [],
        idempotency_key: idempotencyKey,
        idempotency_fingerprint: fingerprint,
        created_by: ctx.actorId,
        created_at: timestamp,
        updated_at: timestamp,
      };
      // 复用时同步当前档案里的 SKU 快照（内部 ID 可能已变，商家编号不变）
      record.sku = prepared.plan.sku;
      record.peer_sku = prepared.plan.peer_sku;
      record.kind_label = EXPLAINER_KIND_LABELS[prepared.plan.kind];
      const version = makeExplainerVersion({ record, plan: prepared.plan, base, rendered, ctx, truth, at: timestamp });
      data.explainers[record.id] = record;
      return { explainer: presentExplainerIn(data, ctx, record), version_id: version.id, replayed: false };
    });
    send(201, outcome);
  }

  async function getExplainer(ctx, explainerId, send) {
    const result = await store.read(data => {
      const { record } = findExplainer(data, ctx, explainerId);
      return { explainer: presentExplainerIn(data, ctx, record) };
    });
    send(200, result);
  }

  async function sendExplainerContent(ctx, explainerId, query, send) {
    const found = await store.read(data => {
      const { record } = findExplainer(data, ctx, explainerId);
      const versionId = typeof query?.get === 'function' ? query.get('version_id') : null;
      const version = versionId
        ? (record.versions ?? []).find(item => item.id === versionId) ?? null
        : activeExplainerVersion(record);
      if (!version) throw new ApiError(404, 'VERSION_NOT_FOUND', '说明图版本不存在');
      return { hash: version.hash, format: version.format ?? 'png' };
    });
    const bytes = await store.readBlob(found.hash, found.format);
    if (!bytes) throw new ApiError(409, 'FILE_MISSING', '说明图文件已不可读取');
    send(200, bytes, 'image/png', { 'X-Content-SHA256': found.hash });
  }

  /** 改版：只允许改标题/副标题/脚注，生成新版本并保留旧版。 */
  async function editExplainer(ctx, req, explainerId, send) {
    const body = await readJson(req);
    const baseVersionId = String(body?.base_version_id ?? '').trim();
    const prepared = await store.read(data => {
      const { record, project } = findExplainer(data, ctx, explainerId);
      const baseVersion = (record.versions ?? []).find(item => item.id === baseVersionId) ?? null;
      if (!baseVersion) throw new ApiError(404, 'VERSION_NOT_FOUND', '改版基准版本不存在');
      const applied = applyExplainerEdits({ plan: baseVersion.plan, edits: body?.edits ?? {} });
      if (applied.issues.length > 0) {
        throw new ApiError(422, applied.issues[0].code ?? 'INVALID_FIELD', applied.issues[0].message, { issues: applied.issues });
      }
      if (!applied.changed) throw new ApiError(409, 'NO_CHANGES', '标题/副标题/脚注没有变化，未生成新版本');
      const changes = ['title', 'subtitle', 'footnote']
        .filter(key => applied.plan[key] !== baseVersion.plan[key])
        .map(key => ({ field: key, from: baseVersion.plan[key], to: applied.plan[key] }));
      return {
        projectId: project.id,
        plan: applied.plan,
        basePhoto: baseVersion.base_photo ?? null,
        baseVersionId: baseVersion.id,
        changes,
      };
    });
    const base = prepared.basePhoto
      ? await resolveExplainerBasePhoto(ctx, prepared.projectId, prepared.plan.sku?.id ?? null, prepared.basePhoto)
      : { source: null, dataUri: null };
    const rendered = await renderExplainer(prepared.plan, base);
    const outcome = await store.mutate(data => {
      const { record, project } = findExplainer(data, ctx, explainerId);
      const timestamp = now();
      const version = makeExplainerVersion({
        record, plan: prepared.plan, base, rendered, ctx, truth: headTruthOf(data, project), at: timestamp,
        edits: { from_version_id: prepared.baseVersionId, changes: prepared.changes },
      });
      return { explainer: presentExplainerIn(data, ctx, record), version_id: version.id, number: version.number };
    });
    send(200, outcome);
  }

  async function reviewExplainer(ctx, req, explainerId, send) {
    const body = await readJson(req);
    const outcome = await store.mutate(data => {
      const { record } = findExplainer(data, ctx, explainerId);
      const versionId = String(body?.version_id ?? '').trim() || activeExplainerVersion(record)?.id;
      const version = (record.versions ?? []).find(item => item.id === versionId) ?? null;
      if (!version) throw new ApiError(404, 'VERSION_NOT_FOUND', '说明图版本不存在');
      const validated = validateExplainerReview(body, version);
      version.review = {
        decision: validated.action === 'confirm' ? 'confirmed' : 'rejected',
        reason: validated.reason,
        by: ctx.actorId,
        at: now(),
      };
      record.updated_at = version.review.at;
      return { explainer: presentExplainerIn(data, ctx, record), version_id: version.id };
    });
    send(200, outcome);
  }

  async function selectExplainerVersion(ctx, req, explainerId, send) {
    const body = await readJson(req);
    const versionId = String(body?.version_id ?? '').trim();
    const outcome = await store.mutate(data => {
      const { record, project } = findExplainer(data, ctx, explainerId);
      const version = (record.versions ?? []).find(item => item.id === versionId) ?? null;
      if (!version) throw new ApiError(404, 'VERSION_NOT_FOUND', '说明图版本不存在');
      if (version.review?.decision !== 'confirmed') {
        throw new ApiError(409, 'REVIEW_REQUIRED', '选版前需人工复核确认该说明图');
      }
      const audit = auditExplainerPlan(version.plan, { truth: headTruthOf(data, project) });
      if (!audit.ok) {
        throw new ApiError(409, 'AUDIT_FAILED', '事实一致性审计未通过，不能选用该版本', { mismatches: audit.mismatches });
      }
      const stale = explainerStale({ version, skuProfile: headSkuProfileOf(data, project), truth: headTruthOf(data, project) });
      if (stale.stale) {
        throw new ApiError(409, 'EXPLAINER_STALE', '说明图基于旧的档案/事实版本，请先按最新事实重排', { reasons: stale.reasons });
      }
      const timestamp = now();
      for (const item of record.versions) {
        if (item.id === version.id) { item.active = true; item.superseded_at = null; continue; }
        if (item.active === true) { item.active = false; item.superseded_at = timestamp; }
      }
      record.selected_version_id = version.id;
      record.updated_at = timestamp;
      return { explainer: presentExplainerIn(data, ctx, record), version_id: version.id };
    });
    send(200, outcome);
  }

  async function addExplainerFeedback(ctx, req, explainerId, send) {
    const body = await readJson(req);
    const validated = validateExplainerFeedback(body);
    const outcome = await store.mutate(data => {
      const { record } = findExplainer(data, ctx, explainerId);
      const timestamp = now();
      const entry = {
        id: newId('exf'),
        version_id: activeExplainerVersion(record)?.id ?? null,
        used: validated.used,
        channel: validated.channel,
        reason: validated.reason,
        note: validated.note,
        by: ctx.actorId,
        at: timestamp,
      };
      record.adoption = [...(record.adoption ?? []).slice(-19), entry];
      record.updated_at = timestamp;
      return { explainer: presentExplainerIn(data, ctx, record), feedback: entry };
    });
    send(201, outcome);
  }

  /** 下载替换包：要求已复核、审计通过且未过期；只打包文件与替换清单，不伪装平台发布。 */
  async function createExplainerPackage(ctx, req, explainerId, send) {
    const result = await store.mutate(async data => {
      const { record, project } = findExplainer(data, ctx, explainerId);
      const version = activeExplainerVersion(record);
      if (!version) throw new ApiError(409, 'NO_VERSION', '说明图还没有可导出版本');
      if (version.review?.decision !== 'confirmed') {
        throw new ApiError(409, 'REVIEW_REQUIRED', '导出前需人工复核确认该说明图');
      }
      const audit = auditExplainerPlan(version.plan, { truth: headTruthOf(data, project) });
      if (!audit.ok) {
        throw new ApiError(409, 'AUDIT_FAILED', '事实一致性审计未通过，不能导出', { mismatches: audit.mismatches });
      }
      const stale = explainerStale({ version, skuProfile: headSkuProfileOf(data, project), truth: headTruthOf(data, project) });
      if (stale.stale) {
        throw new ApiError(409, 'EXPLAINER_STALE', '说明图基于旧的档案/事实版本，请先重排后再导出', { reasons: stale.reasons });
      }
      const bytes = await store.readBlob(version.hash, version.format ?? 'png');
      if (!bytes) throw new ApiError(409, 'FILE_MISSING', '说明图文件已不可读取');
      const at = clock();
      const filePath = explainerPath(record, version);
      const manifest = {
        package_format: 'qtb-explainer-package.1',
        schema_version: 1,
        generated_at: new Date(at).toISOString(),
        tenant_id: ctx.tenantId,
        project_id: project.id,
        explainer_id: record.id,
        kind: record.kind,
        kind_label: EXPLAINER_KIND_LABELS[record.kind] ?? record.kind,
        sku: record.sku ?? null,
        peer_sku: record.peer_sku ?? null,
        version: {
          id: version.id, number: version.number, width: version.width, height: version.height, sha256: version.hash,
        },
        files: [{ path: filePath, sha256: version.hash, bytes: bytes.length }],
        replace_list: replacementListFor(record),
        change_note: version.edits?.changes ?? [],
        sources: version.plan?.sources ?? null,
        checks: version.checks ?? null,
        platform_compliance: 'not_claimed',
        note: '说明图为确定性排版，未接入店铺发布；替换清单需商家手工替换。采用反馈不代表平台曝光、点击或转化收益。',
      };
      const entries = [
        { name: filePath, bytes },
        { name: 'explainer-manifest.json', bytes: Buffer.from(JSON.stringify(manifest, null, 2)) },
      ];
      const zip = buildZip(entries, { now: at });
      const packageHash = zipSha256(zip);
      const file = await store.putBlob(zip, packageHash, 'zip');
      const exportId = exportRecordId();
      data.exports[exportId] = {
        id: exportId,
        schema_version: EXPORT_SCHEMA_VERSION,
        package_format: 'qtb-explainer-package.1',
        kind: 'explainer_package',
        tenant_id: ctx.tenantId,
        project_id: project.id,
        run_id: null,
        explainer_id: record.id,
        scope: 'explainer',
        complete: true,
        status: 'PACKAGE_COMPLETE',
        message: `说明图导出：${EXPLAINER_KIND_LABELS[record.kind] ?? record.kind} v${version.number}`,
        package_filename: `qtb-explainer-${record.id}-v${version.number}.zip`,
        package_sha256: packageHash,
        package_bytes: zip.length,
        package_path: file,
        manifest,
        qa_summary: null,
        included: [{
          deliverable_id: `explainer:${record.id}`,
          label: EXPLAINER_KIND_LABELS[record.kind] ?? record.kind,
          file: filePath,
          sha256: version.hash,
          format: 'png',
          width: version.width,
          height: version.height,
          version_id: version.id,
        }],
        missing: [],
        platform_compliance: 'not_claimed',
        content_hash_scope: '清单与文件哈希；不含图片二进制',
        created_by: ctx.actorId,
        created_at: new Date(at).toISOString(),
      };
      return {
        export_id: exportId,
        filename: `qtb-explainer-${record.id}-v${version.number}.zip`,
        sha256: packageHash,
        replace_list: replacementListFor(record),
      };
    });
    send(201, result);
  }

  /** E03 说明图重排：按最新档案确定性重排，不扣费、不调用生图模型。 */
  async function runRecomposeExplainerItem(ctx, order, item) {
    const prepared = await store.read(data => {
      const record = data.explainers?.[item.explainer_id] ?? null;
      if (!record || record.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '说明图不存在');
      const project = findProject(data, ctx, record.project_id);
      const skuProfile = headSkuProfileOf(data, project);
      const truth = headTruthOf(data, project);
      const built = buildExplainerPlan({
        kind: record.kind,
        skuProfile,
        skuId: record.sku?.id ?? null,
        skuCode: record.sku?.sku_code ?? null,
        peerSkuId: record.peer_sku?.id ?? null,
        peerSkuCode: record.peer_sku?.sku_code ?? null,
        truth,
      });
      if (!built.ok) throw new ApiError(422, built.code, built.message, { missing: built.missing ?? [] });
      const audit = auditExplainerPlan(built, { truth });
      if (!audit.ok) {
        throw new ApiError(409, 'FACT_CONFLICT',
          '最新事实与 SKU 档案中的同名属性矛盾：先更新档案或人工核对后再重排，不能选一边照排',
          { mismatches: audit.mismatches });
      }
      return {
        projectId: project.id,
        plan: built,
        basePhoto: activeExplainerVersion(record)?.base_photo ?? null,
      };
    });
    const base = prepared.basePhoto
      ? await resolveExplainerBasePhoto(ctx, prepared.projectId, prepared.plan.sku?.id ?? null, prepared.basePhoto)
      : { source: null, dataUri: null };
    const rendered = await renderExplainer(prepared.plan, base);
    const outcome = await store.mutate(data => {
      const { record, project } = findExplainer(data, ctx, item.explainer_id);
      const version = makeExplainerVersion({
        record, plan: prepared.plan, base, rendered, ctx, truth: headTruthOf(data, project), at: now(),
      });
      return { version_id: version.id, number: version.number };
    });
    await store.mutate(data => {
      const order2 = findChangeOrder(data, ctx, order.id);
      mutateChangeItem(data, ctx, order2.id, item.id, target => {
        target.status = 'done';
        target.result_version_id = outcome.version_id;
        target.result_version_number = outcome.number;
        target.charged_credits = 0;
        target.pending_adoption = true;
        target.error = null;
        target.error_code = null;
        target.note = '说明图已按最新档案确定性重排并通过事实审计；导出前仍需人工复核确认';
      });
      finalizeChangeOrder(data, order2);
    });
  }

  // ---------- E02：图片版本依赖与导出渠道 ----------

  function findRun(data, ctx, runId) {
    const run = data.runs?.[runId] ?? null;
    if (!run || run.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
    return run;
  }

  function dependencyRecordsOf(data, run) {
    return Object.values(data.image_dependencies ?? {})
      .filter(item => item.run_id === run.id && item.tenant_id === run.tenant_id);
  }

  /** 版本依赖的证据档位：无记录 = unknown（前端只能提示"关联信息不足，待人工关联"，不得显示"无需更新"）。 */
  function recordEvidence(record) {
    if (!record || (record.entries ?? []).length === 0) return 'unknown';
    if (record.entries.some(item => item.evidence === 'deterministic')) return 'deterministic';
    return 'manual';
  }

  async function getRunDependencies(ctx, runId, send) {
    const result = await store.read(data => {
      const run = findRun(data, ctx, runId);
      const byVersion = new Map(dependencyRecordsOf(data, run).map(item => [item.version_id, item]));
      return {
        run_id: run.id,
        project_id: run.project_id,
        deliverables: (run.deliverables ?? []).map(target => {
          const versionId = target.active_version_id ?? null;
          const record = versionId ? byVersion.get(versionId) ?? null : null;
          return {
            deliverable_id: target.deliverable_id,
            label: target.label ?? target.deliverable_id,
            version_id: versionId,
            evidence: recordEvidence(record),
            entries: record ? record.entries.map(item => ({ ...item })) : [],
          };
        }),
      };
    });
    send(200, result);
  }

  async function getDeliverableDependencies(ctx, runId, deliverableId, send) {
    const result = await store.read(data => {
      const run = findRun(data, ctx, runId);
      const target = (run.deliverables ?? []).find(item => item.deliverable_id === deliverableId);
      if (!target) throw new ApiError(404, 'NOT_FOUND', '交付物不存在');
      const byVersion = new Map(
        dependencyRecordsOf(data, run)
          .filter(item => item.deliverable_id === deliverableId)
          .map(item => [item.version_id, item]),
      );
      return {
        run_id: run.id,
        deliverable_id: deliverableId,
        active_version_id: target.active_version_id ?? null,
        versions: (run.versions ?? [])
          .filter(item => item.deliverable_id === deliverableId)
          .map(version => {
            const record = byVersion.get(version.id) ?? null;
            return {
              version_id: version.id,
              number: version.number,
              active: version.active === true,
              created_at: version.created_at,
              evidence: recordEvidence(record),
              record_id: record?.id ?? null,
              entries: record ? record.entries.map(item => ({ ...item })) : [],
            };
          }),
      };
    });
    send(200, result);
  }

  async function postManualDependency(ctx, req, runId, deliverableId, send) {
    const body = await readJson(req);
    const record = await store.mutate(data => {
      const run = findRun(data, ctx, runId);
      const target = (run.deliverables ?? []).find(item => item.deliverable_id === deliverableId);
      if (!target) throw new ApiError(404, 'NOT_FOUND', '交付物不存在');
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
      }
      const versionId = typeof body.version_id === 'string' ? body.version_id.trim() : '';
      const version = (run.versions ?? []).find(item => item.id === versionId && item.deliverable_id === deliverableId);
      if (!version) throw new ApiError(404, 'NOT_FOUND', '指定的图片版本不存在或不属于该交付物');
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 300) {
        throw new ApiError(422, 'INVALID_FIELD', 'reason 必填且不超过 300 字符：人工关联必须留下依据');
      }
      if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 20) {
        throw new ApiError(422, 'INVALID_FIELD', 'entries 必须为 1—20 项的数组');
      }
      // ref 范围校验：fact 在当前事实版本内；asset/sku 属于该项目；brand 属于该租户；text_layer 真实存在
      const truthHead = Object.values(data.truth_versions ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === run.project_id)
        .sort((left, right) => left.version - right.version).at(-1) ?? null;
      const skuHead = Object.values(data.sku_profiles ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === run.project_id)
        .sort((left, right) => left.version - right.version).at(-1) ?? null;
      const knownLayerIds = new Set();
      for (const item of run.versions ?? []) for (const layer of item.text_layers ?? []) knownLayerIds.add(layer.id);
      for (const item of run.execution?.plan?.deliverables ?? []) for (const layer of item.text_layers ?? []) knownLayerIds.add(layer.id);
      const timestamp = now();
      const manual = body.entries.map((item, index) => {
        const at = `entries[${index}]`;
        const kind = item?.kind;
        if (!DEPENDENCY_KINDS.includes(kind)) {
          throw new ApiError(422, 'INVALID_FIELD', `${at}.kind 必须是 ${DEPENDENCY_KINDS.join(' / ')} 之一`);
        }
        const ref = typeof item?.ref === 'string' ? item.ref.trim() : '';
        if (!ref) throw new ApiError(422, 'INVALID_FIELD', `${at}.ref 必填`);
        const note = item?.note === undefined || item?.note === null || item?.note === '' ? null : String(item.note).trim();
        if (note && note.length > 300) throw new ApiError(422, 'INVALID_FIELD', `${at}.note 不能超过 300 字符`);
        if (kind === 'fact') {
          const ok = ref === 'critical_text' || (truthHead?.facts ?? []).some(fact => fact.key === ref);
          if (!ok) throw new ApiError(422, 'INVALID_FIELD', `${at}.ref「${ref}」不在该项目当前事实版本内`);
        }
        if (kind === 'asset') {
          const asset = data.assets?.[ref];
          if (!asset || asset.tenant_id !== ctx.tenantId || asset.project_id !== run.project_id) {
            throw new ApiError(422, 'INVALID_FIELD', `${at}.ref 指向的素材不属于该项目`);
          }
        }
        if (kind === 'brand') {
          const kit = data.brand_kits?.[ref];
          if (!kit || kit.tenant_id !== ctx.tenantId) {
            throw new ApiError(422, 'INVALID_FIELD', `${at}.ref 指向的品牌套件不存在`);
          }
        }
        if (kind === 'sku') {
          const ok = (skuHead?.skus ?? []).some(sku => sku.id === ref);
          if (!ok) throw new ApiError(422, 'INVALID_FIELD', `${at}.ref 指向的 SKU 不在该项目当前档案内`);
        }
        if (kind === 'text_layer' && !knownLayerIds.has(ref)) {
          throw new ApiError(422, 'INVALID_FIELD', `${at}.ref 指向的文字层不存在`);
        }
        return { kind, ref, evidence: 'manual', note, reason, actor: ctx.actorId, at: timestamp };
      });
      const existing = Object.values(data.image_dependencies ?? {}).find(item =>
        item.run_id === run.id && item.deliverable_id === deliverableId && item.version_id === version.id) ?? null;
      if (existing) {
        existing.entries = mergeManualEntries(existing.entries, manual);
        return existing;
      }
      const id = newId('dep');
      const created = {
        id, tenant_id: ctx.tenantId, project_id: run.project_id,
        run_id: run.id, deliverable_id: deliverableId, version_id: version.id,
        entries: manual, status: 'active', created_by: ctx.actorId, created_at: timestamp,
      };
      data.image_dependencies[id] = created;
      return created;
    });
    send(201, { dependency: presentDependency(record) });
  }

  async function deleteManualDependency(ctx, req, runId, deliverableId, rawRef, query, send) {
    const decoded = decodeURIComponent(String(rawRef ?? ''));
    const sep = decoded.indexOf(':');
    const kind = sep >= 0 ? decoded.slice(0, sep) : decoded;
    const ref = sep >= 0 ? decoded.slice(sep + 1) : '';
    let reason = String(query?.get('reason') ?? '').trim();
    if (!reason && Number(req.headers['content-length'] ?? 0) > 0) {
      const body = await readJson(req);
      reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    }
    if (!reason || reason.length > 300) {
      throw new ApiError(422, 'INVALID_FIELD', '删除人工关联必须带 reason（query 或请求体），且不超过 300 字符');
    }
    const record = await store.mutate(data => {
      const run = findRun(data, ctx, runId);
      const target = (run.deliverables ?? []).find(item => item.deliverable_id === deliverableId);
      if (!target) throw new ApiError(404, 'NOT_FOUND', '交付物不存在');
      const holders = dependencyRecordsOf(data, run).filter(item => item.deliverable_id === deliverableId);
      const holder = holders.find(item => (item.entries ?? []).some(entry => entry.kind === kind && entry.ref === ref)) ?? null;
      if (!holder) throw new ApiError(404, 'NOT_FOUND', '该依赖条目不存在');
      const entry = holder.entries.find(item => item.kind === kind && item.ref === ref);
      if (entry.evidence !== 'manual') {
        throw new ApiError(409, 'DEPENDENCY_LOCKED', '系统编译的确定依赖不可删除；如有异议请修正事实或素材后重新生成版本');
      }
      holder.entries = holder.entries.filter(item => !(item.kind === kind && item.ref === ref));
      // 删除也留痕：谁、何时、为什么移除了这条人工关联
      (holder.removals ??= []).push({ kind, ref, actor: ctx.actorId, at: now(), reason });
      return holder;
    });
    send(200, { dependency: presentDependency(record) });
  }

  function findExportRecord(data, ctx, exportId) {
    const found = data.exports?.[exportId] ?? null;
    if (!found || found.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '导出记录不存在');
    return found;
  }

  function presentChannels(record, exportId) {
    return {
      export_id: exportId,
      labels: record?.labels ?? [],
      note: record?.note ?? null,
      updated_by: record?.updated_by ?? null,
      updated_at: record?.updated_at ?? null,
    };
  }

  async function putExportChannels(ctx, req, exportId, send) {
    const body = await readJson(req);
    const record = await store.mutate(data => {
      findExportRecord(data, ctx, exportId);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
      }
      if (!Array.isArray(body.labels) || body.labels.length > 8) {
        throw new ApiError(422, 'INVALID_FIELD', 'labels 必须为不超过 8 个的数组');
      }
      const labels = [...new Set(body.labels.map((label, index) => {
        if (typeof label !== 'string' || label.trim() === '') {
          throw new ApiError(422, 'INVALID_FIELD', `labels[${index}] 不能为空`);
        }
        const trimmed = label.trim();
        if (trimmed.length > 40) throw new ApiError(422, 'INVALID_FIELD', `labels[${index}] 不能超过 40 个字符`);
        return trimmed;
      }))];
      const note = body.note === undefined || body.note === null || body.note === '' ? null : String(body.note).trim();
      if (note && note.length > 300) throw new ApiError(422, 'INVALID_FIELD', 'note 不能超过 300 字符');
      const timestamp = now();
      const existing = data.export_channels?.[exportId] ?? null;
      const record = existing ?? {
        id: newId('exc'), tenant_id: ctx.tenantId, export_id: exportId, history: [],
      };
      if (existing) {
        // 保留更新历史：labels/note/updated_by/at 每次都进 history
        record.history.push({
          labels: existing.labels, note: existing.note,
          updated_by: existing.updated_by, updated_at: existing.updated_at,
        });
      }
      record.labels = labels;
      record.note = note;
      record.updated_by = ctx.actorId;
      record.updated_at = timestamp;
      data.export_channels[exportId] = record;
      return record;
    });
    send(200, { channels: presentChannels(record, exportId) });
  }

  async function getExportChannels(ctx, exportId, send) {
    const result = await store.read(data => {
      findExportRecord(data, ctx, exportId);
      return presentChannels(data.export_channels?.[exportId] ?? null, exportId);
    });
    send(200, { channels: result });
  }

  async function getAssetDependents(ctx, projectId, assetId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const asset = data.assets?.[assetId] ?? null;
      if (!asset || asset.tenant_id !== ctx.tenantId || asset.project_id !== project.id) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在');
      }
      const dependents = Object.values(data.image_dependencies ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id
          && (item.entries ?? []).some(entry => entry.kind === 'asset' && entry.ref === assetId))
        .map(item => ({
          run_id: item.run_id,
          deliverable_id: item.deliverable_id,
          version_id: item.version_id,
          evidence: item.entries.find(entry => entry.kind === 'asset' && entry.ref === assetId)?.evidence ?? 'unknown',
          status: item.status,
          created_at: item.created_at,
        }));
      // 空数组也明确返回：由前端区分"无依赖"与"未检查"
      return { asset_id: assetId, project_id: project.id, dependents };
    });
    send(200, result);
  }

  // ---------- E03：商品变更更新助手 ----------

  function findChangeOrder(data, ctx, changeId) {
    const order = data.change_orders?.[changeId] ?? null;
    if (!order || order.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '变更单不存在');
    return order;
  }

  function truthVersionOf(data, project, version) {
    return Object.values(data.truth_versions ?? {}).find(item =>
      item.tenant_id === project.tenant_id && item.project_id === project.id && item.version === version) ?? null;
  }

  /** 单项重生成计价：按该项源任务冻结 spec 的单张成品报价；算不出来时回落 1 点。 */
  function changePriceOfItem(data, project) {
    return item => {
      const run = data.runs?.[item.run_id] ?? null;
      if (!run) return 1;
      try {
        const spec = resolveSpecRecord(data, project.id, run.spec_ref?.version);
        return quoteFromSpec({
          spec, finishedImages: true, includeOptional: true,
          onlyDeliverableIds: [item.deliverable_id], at: new Date(clock()),
        }).estimated_credits;
      } catch {
        return 1;
      }
    };
  }

  /**
   * 解析变更载荷：事实部分复用 validateTruthInput（含 SKU 一致性、素材依据校验），
   * SKU 档案部分（可选）复用 validateSkuProfilesInput。预览不传 confirm，落库才确认。
   */
  function parseChangePayload(data, ctx, project, body, { confirm }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
    }
    const assets = Object.values(data.assets)
      .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
    const baseTruth = Number.isInteger(body.base_truth_version) && body.base_truth_version >= 0
      ? body.base_truth_version : project.truth_head_version;
    const truthPayload = validateTruthInput({
      base_version: baseTruth,
      sku: body.sku,
      category: body.category,
      facts: body.facts,
      immutable_regions: body.immutable_regions,
      critical_text: body.critical_text,
      confirm,
    }, { project, assets });
    let skuPayload = null;
    if (body.skus !== undefined) {
      if (!Array.isArray(body.skus)) throw new ApiError(422, 'INVALID_FIELD', 'skus 必须为数组');
      skuPayload = validateSkuProfilesInput({
        base_version: project.sku_head_version ?? 0,
        confirm,
        skus: body.skus,
      }, { project, assets });
    }
    return { truthPayload, skuPayload };
  }

  function computeChangeImpactIn(data, project, diff, skuDiff) {
    const items = computeImpactList(data, project, diff, skuDiff)
      .map(item => ({ id: newId('itm'), ...item }));
    const quote = quoteChange(items, { priceOfItem: changePriceOfItem(data, project) });
    return { items, quote };
  }

  /** 项目当前是否存在未完成变更单：有则新变更必须等它完成或取消。 */
  function openChangeOf(data, project) {
    const open = Object.values(data.change_orders ?? {})
      .filter(item => item.tenant_id === project.tenant_id && item.project_id === project.id)
      .filter(item => !['completed', 'cancelled'].includes(item.status))
      .sort((left, right) => String(right.created_at ?? '').localeCompare(String(left.created_at ?? '')));
    return open[0] ?? null;
  }

  /** 预览：只算差异与影响，不落任何数据、不触发任何生成。 */
  async function previewChange(ctx, req, projectId, send) {
    const body = await readJson(req);
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const oldTruth = truthVersionOf(data, project, project.truth_head_version);
      if (!oldTruth) throw new ApiError(409, 'NO_TRUTH_VERSION', '项目尚无事实版本，无法做变更预检');
      const { truthPayload, skuPayload } = parseChangePayload(data, ctx, project, body, { confirm: false });
      const diff = diffTruth(oldTruth, { ...truthPayload, changed_asset_ids: body.changed_asset_ids, brand_kit_changed: body.brand_kit_changed });
      const skuDiff = skuPayload
        ? diffSkuProfiles(headSkuProfileOf(data, project)?.skus ?? [], skuPayload.skus)
        : [];
      const { items, quote } = computeChangeImpactIn(data, project, diff, skuDiff);
      const blocking = openChangeOf(data, project);
      return {
        project_id: project.id,
        base_truth_version: project.truth_head_version,
        diff,
        sku_diff: skuDiff,
        impact_items: items.map(item => ({ ...item, status: 'pending' })),
        quote,
        empty: diffIsEmpty(diff, skuDiff),
        // P5：执行中再次变更会与未完成变更单重复处理同一批图片；
        // 预览直接暴露阻塞单，确认时再硬拒，避免静默覆盖。
        blocking_change: blocking ? { id: blocking.id, status: blocking.status } : null,
        can_confirm: blocking === null,
      };
    });
    send(200, result);
  }

  /**
   * 确认变更：同一 mutate 内创建新事实版本（可选同时创建新 SKU 档案版本）+ 变更单。
   * Idempotency-Key 必需；重放返回同一单；键被不同请求复用 → 409。
   */
  async function confirmChange(ctx, req, projectId, send) {
    const body = await readJson(req);
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey === '') {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '创建变更单必须带 Idempotency-Key，避免重复提交产生重复变更');
    }
    const fingerprint = fingerprintOf({ project_id: projectId, body });
    const outcome = await store.mutate(data => {
      const project = findProject(data, ctx, projectId);
      const existing = Object.values(data.change_orders ?? {})
        .find(item => item.tenant_id === ctx.tenantId && item.idempotency_key === idempotencyKey) ?? null;
      if (existing) {
        if (existing.idempotency_fingerprint && existing.idempotency_fingerprint !== fingerprint) {
          throw new ApiError(409, 'IDEMPOTENCY_KEY_CONFLICT',
            '该 Idempotency-Key 已用于另一份不同的变更请求，请更换后再提交', { change_id: existing.id });
        }
        return { order: existing, replayed: true };
      }
      if (!Number.isInteger(body?.base_truth_version) || body.base_truth_version < 1) {
        throw new ApiError(422, 'INVALID_FIELD', 'base_truth_version 必须为不小于 1 的整数（当前事实版本号）');
      }
      if (body.base_truth_version !== project.truth_head_version) {
        throw new ApiError(409, 'VERSION_CONFLICT',
          `事实版本已更新到 v${project.truth_head_version}，旧变更单不能覆盖新确认版本，请基于最新版本重新预检`, {
            current_version: project.truth_head_version,
          });
      }
      const oldTruth = truthVersionOf(data, project, body.base_truth_version);
      if (!oldTruth) throw new ApiError(404, 'NOT_FOUND', '基准事实版本不存在');
      const { truthPayload, skuPayload } = parseChangePayload(data, ctx, project, body, { confirm: true });
      const diff = diffTruth(oldTruth, { ...truthPayload, changed_asset_ids: body.changed_asset_ids, brand_kit_changed: body.brand_kit_changed });
      const oldSkus = headSkuProfileOf(data, project)?.skus ?? [];
      const skuDiff = skuPayload ? diffSkuProfiles(oldSkus, skuPayload.skus) : [];
      if (diffIsEmpty(diff, skuDiff)) {
        throw new ApiError(409, 'NO_CHANGES', '本次提交与当前版本没有差异，未创建变更单');
      }
      // P5：同一项目只允许一个未完成变更单，避免执行中再次变更重复处理同一批图片。
      // 旧单已确认但未执行也算未完成：此时其影响清单仍基于旧版本，不能叠第二份。
      const open = openChangeOf(data, project);
      if (open) {
        throw new ApiError(409, 'CHANGE_IN_PROGRESS',
          '项目已有未完成的变更单，请先完成或取消后再提交新的变更', {
            change_id: open.id, status: open.status,
            pending_items: (open.impact_items ?? []).filter(row =>
              ['pending', 'running'].includes(row.status)).length,
          });
      }
      // 同一 mutate 内先落新事实版本（乐观锁在 applyTruthVersionIn 内），再按需落 SKU 档案版本
      const { record: truthRecord } = applyTruthVersionIn(data, ctx, project, truthPayload);
      const skuRecord = skuPayload ? applySkuProfilesIn(data, ctx, project, skuPayload) : null;
      const { items, quote } = computeChangeImpactIn(data, project, diff, skuDiff);
      const timestamp = now();
      const order = {
        id: newId('chg'),
        schema_version: 1,
        tenant_id: ctx.tenantId,
        project_id: project.id,
        base_truth_version: body.base_truth_version,
        new_truth_version: truthRecord.version,
        sku_profile_version: skuRecord?.version ?? null,
        diff,
        sku_diff: skuDiff,
        status: 'confirmed',
        impact_items: items.map(item => ({
          ...item, status: 'pending', result_version_id: null, error: null, charged_credits: 0,
        })),
        quote,
        idempotency_key: idempotencyKey,
        idempotency_fingerprint: fingerprint,
        created_by: ctx.actorId,
        created_at: timestamp,
        confirmed_at: timestamp,
        finished_at: null,
      };
      data.change_orders[order.id] = order;
      return { order, replayed: false };
    });
    send(outcome.replayed ? 200 : 201, {
      change: presentChange(outcome.order),
      replayed: outcome.replayed,
    });
  }

  async function listChanges(ctx, projectId, send) {
    const result = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const items = Object.values(data.change_orders ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === project.id)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(presentChange);
      return { changes: items, total: items.length };
    });
    send(200, result);
  }

  /**
   * 逐项状态回写（reconcile）：regenerate 项的异步子任务到终态后，把结果回写到变更项。
   * 结果绑定该子任务的实际产物（源任务 regenerations 登记中的 adopted_version_id），
   * 不以源交付物上任意 activeId 变化冒充本变更完成。
   * 子任务完成且其产物已被选用 → done；完成但未自动选用（质检待复核）→ failed 且明确不必重试；
   * 子任务失败/取消/超限 → failed（失败子任务已释放预留，重试才产生新预留）。
   * running 但子任务缺失（如重启中断在认领与子任务创建之间）→ failed，可安全重试。
   */
  function reconcileChangeOrder(data, order) {
    if (order.status === 'cancelled') return false;
    // 不按整单状态白名单跳过：confirmed 单也可能存在中断遗留的 running 认领项，
    // 只要读变更单就逐项核对子任务；收口后的整单状态由 finalizeChangeOrder 重算
    let touched = false;
    for (const item of order.impact_items ?? []) {
      if (item.status !== 'running') continue;
      const child = item.child_run_id ? data.runs?.[item.child_run_id] ?? null : null;
      if (!child) {
        // 已认领但子任务不存在：重启/中断恢复，按失败处理（预留未产生或已随子任务生命周期处理），可重试
        touched = true;
        item.status = 'failed';
        item.error = '执行中断（服务重启或子任务缺失），未产生有效生成；可重试，重试才产生新预留';
        item.error_code = 'EXECUTION_INTERRUPTED';
        continue;
      }
      if (!TERMINAL_STATES.has(child.status)) continue;
      touched = true;
      if (child.status === 'completed') {
        const sourceRun = data.runs?.[item.run_id] ?? null;
        const target = sourceRun?.deliverables?.find(entry => entry.deliverable_id === item.deliverable_id) ?? null;
        const registration = (sourceRun?.regenerations ?? []).find(entry => entry.run_id === child.id) ?? null;
        const adoptedId = registration?.adopted_version_id ?? null;
        if (adoptedId && target?.active_version_id === adoptedId) {
          item.status = 'done';
          item.result_version_id = adoptedId;
          item.error = null;
        } else {
          item.status = 'failed';
          item.error = '重生成完成但新版本质检待人工复核，未自动选用；请在任务详情复核放行，无需重试扣费';
          item.error_code = 'REGENERATION_NEEDS_REVIEW';
        }
      } else {
        item.status = 'failed';
        item.error = `重生成子任务终态为 ${child.status}，预留额度已释放，可重试`;
        item.error_code = 'REGENERATION_FAILED';
      }
    }
    if (touched) finalizeChangeOrder(data, order);
    return touched;
  }

  /** 按逐项状态推导整单状态；终态时生成替换待办（按旧版本匹配历史导出）。 */
  function finalizeChangeOrder(data, order) {
    if (order.status === 'cancelled') return order;
    const derived = deriveChangeStatus(order.impact_items);
    order.status = derived.status;
    if (derived.status === 'completed' || derived.status === 'partial_failed'
      || derived.status === 'awaiting_material' || derived.status === 'awaiting_review') {
      order.finished_at ??= now();
      createReplacementTodosIn(data, order);
    }
    return order;
  }

  function createReplacementTodosIn(data, order) {
    const exportsOfProject = Object.values(data.exports ?? {})
      .filter(item => item.tenant_id === order.tenant_id && item.project_id === order.project_id);
    const existing = new Set(Object.values(data.replacement_todos ?? {})
      .map(item => `${item.export_id}:${item.old_version_id}`));
    for (const item of order.impact_items ?? []) {
      if (item.status !== 'done' || !item.result_version_id) continue;
      for (const exported of exportsOfProject) {
        const hit = (exported.included ?? []).some(row =>
          row.deliverable_id === item.deliverable_id && row.version_id === item.version_id);
        if (!hit) continue;
        const key = `${exported.id}:${item.version_id}`;
        if (existing.has(key)) continue;
        existing.add(key);
        const todo = {
          id: newId('rt'),
          tenant_id: order.tenant_id,
          project_id: order.project_id,
          change_id: order.id,
          export_id: exported.id,
          channel_labels: [...(data.export_channels?.[exported.id]?.labels ?? [])],
          deliverable_id: item.deliverable_id,
          old_version_id: item.version_id,
          new_version_id: item.result_version_id,
          status: 'pending',
          confirmed_by: null,
          confirmed_at: null,
          created_at: now(),
        };
        data.replacement_todos[todo.id] = todo;
      }
    }
  }

  async function getChange(ctx, changeId, send) {
    const order = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      return found;
    });
    send(200, { change: presentChange(order) });
  }

  function mutateChangeItem(data, ctx, changeId, itemId, updater) {
    const order = findChangeOrder(data, ctx, changeId);
    const item = (order.impact_items ?? []).find(entry => entry.id === itemId) ?? null;
    if (!item) throw new ApiError(404, 'NOT_FOUND', '变更项不存在');
    updater(item, order);
    return item;
  }

  /** 执行单个文字重合成项：免费路径，复用既有底图（或变更项登记的补拍新实拍）重合成 + 重跑质检。 */
  async function runRecomposeItem(ctx, order, item) {
    const factTexts = {};
    for (const change of order.diff?.facts ?? []) {
      if (change.change === 'removed' || !change.to) continue;
      factTexts[change.key] = formatFactText(change.to);
    }
    const result = await jobs.recomposeVersionFacts({
      ctx,
      runId: item.run_id,
      deliverableId: item.deliverable_id,
      baseVersionId: item.version_id,
      factTexts,
      truthVersion: order.new_truth_version,
      baseAssetId: item.material_asset_id ?? null,
      note: `变更单 ${order.id} 文字重合成`,
    });
    await store.mutate(data => {
      mutateChangeItem(data, ctx, order.id, item.id, target => {
        target.result_version_id = result.version.id;
        if (result.activated) {
          target.status = 'done';
          target.error = null;
        } else if (result.report?.decision === 'blocked') {
          // 硬失败：不能靠人工核对绕过，记为失败，可重试或改用重生成
          target.status = 'failed';
          target.error = '文字重合成后质检存在硬失败，新版本未选用且不能靠核对放行；请调整事实后重试或改用重生成';
          target.error_code = 'RECOMPOSE_QA_BLOCKED';
        } else {
          // needs_review：新版本已生成但未自动选用。不算失败（无需重试、未产生费用），
          // 改为要求人工视觉核对；核对通过时一并选用新版本（见 visualCheckItem）。
          target.status = 'done';
          target.error = null;
          target.visual_check = 'required';
          target.pending_adoption = true;
        }
        // 补拍素材作为新底图时，把素材关联写进新版本的依赖记录（人工关联档位，含依据）
        if (item.material_asset_id) {
          const depRecord = Object.values(data.image_dependencies ?? {}).find(entry =>
            entry.run_id === item.run_id && entry.deliverable_id === item.deliverable_id
            && entry.version_id === result.version.id) ?? null;
          if (depRecord) {
            depRecord.entries = mergeManualEntries(depRecord.entries ?? [], [{
              kind: 'asset', ref: item.material_asset_id, evidence: 'manual', note: null,
              reason: '变更单补拍新实拍素材作为底图', actor: ctx.actorId, at: now(),
            }]);
          }
        }
      });
    });
  }

  /**
   * 执行单个重生成项：幂等键绑定变更单项（重试加 :rN 后缀）。
   * 与 M13 普通单张重做的差别：变更单重生成按「变更单的新事实版本」单独冻结一份
   * 生产配置快照（新事实 / 当前 SKU 档案版本 / 品牌套件当前版本 / 模板平台沿用源 spec），
   * 不复用源任务旧 spec 的内容语义；子任务输出、依赖与质检因此对齐新事实。
   * 价格口径沿用源任务单张成品报价（changePriceOfItem）；新 spec 实际报价超出确认价时拒绝执行。
   */
  async function runRegenerateItem(ctx, order, item, retryNo, { expectedCredits = null } = {}) {
    const key = retryNo > 0
      ? `chg:${order.id}:${item.id}:r${retryNo}`
      : `chg:${order.id}:${item.id}`;
    // 同一 mutate 内冻结新事实快照 spec（版本只增，乐观锁沿用 spec_head_version）
    const specVersion = await store.mutate(data => {
      const project = findProject(data, ctx, order.project_id);
      const sourceRun = data.runs?.[item.run_id] ?? null;
      if (!sourceRun) throw new ApiError(404, 'NOT_FOUND', '源任务不存在');
      const sourceSpec = resolveSpecRecord(data, project.id, sourceRun.spec_ref?.version);
      // 沿用源 spec 已裁决的冲突处理（商家在源任务冻结时已做选择）；新事实若引入新冲突，
      // buildSpecDraft 会抛 SPEC_CONFLICTS_PENDING，该项如实失败并提示人工处理，不静默放行
      const sourceResolutions = Object.fromEntries(
        (sourceSpec.provenance?.resolutions ?? []).map(entry => [entry.key, entry.option]));
      const draft = buildSpecDraft(data, ctx, project.id, {
        template_id: sourceSpec.template?.id,
        platform: sourceSpec.channel?.platform ?? project.platform,
        brand_kit_id: sourceSpec.brand_kit?.id ?? null,
        conflict_resolutions: sourceResolutions,
        base_version: project.spec_head_version,
      }, { persist: true, truthVersion: order.new_truth_version });
      const timestamp = now();
      const version = project.spec_head_version + 1;
      const previous = resolveSpecRecord(data, project.id, project.spec_head_version);
      const record = {
        id: newId('spec'),
        tenant_id: ctx.tenantId,
        project_id: project.id,
        version,
        base_version: project.spec_head_version,
        ...draft.payload,
        requires_requote: previous ? previous.deliverable_hash !== draft.payload.deliverable_hash : false,
        deliverable_changes: previous ? diffDeliverables(previous.deliverables, draft.payload.deliverables) : [],
        content_hash: specContentHash(draft.payload),
        created_by: ctx.actorId,
        created_at: timestamp,
        change_id: order.id,
        change_item_id: item.id,
        note: `变更单 ${order.id} 按事实 v${order.new_truth_version} 冻结的重生成快照`,
      };
      data.specs[record.id] = record;
      project.spec_head_version = version;
      project.updated_at = timestamp;
      return record.version;
    });
    const { created, prepared } = await launchRegeneration({
      ctx,
      sourceRunId: item.run_id,
      deliverableId: item.deliverable_id,
      sourceVersionId: item.version_id,
      idempotencyKey: key,
      specVersion,
      expectedCredits,
    });
    await store.mutate(data => {
      mutateChangeItem(data, ctx, order.id, item.id, target => {
        target.status = 'running';
        target.child_run_id = created.run.id;
        target.charged_credits = prepared.quote.estimated_credits ?? 0;
        target.retry_count = retryNo;
        target.spec_version = specVersion;
        target.error = null;
        target.error_code = null;
      });
    });
  }

  async function markItemFailed(ctx, orderId, itemId, error) {
    await store.mutate(data => {
      mutateChangeItem(data, ctx, orderId, itemId, target => {
        target.status = 'failed';
        target.error = error instanceof ApiError ? error.message : `执行失败：${error?.message ?? '未知错误'}`;
        target.error_code = error instanceof ApiError ? error.code : null;
      });
    });
  }

  /**
   * 执行变更单。body: {
   *   item_ids?: [...],                                   // 限定本次执行的项
   *   actions?: { [item_id]: 'text_recompose'|'regenerate'|'skip' },  // 商家对单项动作的明确选定
   *   override_reasons?: { [item_id]: string },           // needs_review 项覆盖动作的确切依据（必填）
   *   quote_confirm?: { price_version, estimated_credits } // 含重生成项时必须与服务器当前报价一致
   * }
   * 原子性：认领在同一 mutate 内完成（pending→running / skipped），并发重复执行只会成功一次；
   * 重生成在扣费前校验确认报价，余额不足 402 在认领前拒绝，不产生任何预留。
   */
  async function executeChange(ctx, req, changeId, send) {
    const body = await readJson(req).catch(() => ({}));
    const itemIds = Array.isArray(body?.item_ids) ? body.item_ids.map(String) : null;
    const actionOverrides = body?.actions && typeof body.actions === 'object' && !Array.isArray(body.actions)
      ? body.actions : {};
    const overrideReasons = body?.override_reasons && typeof body.override_reasons === 'object' && !Array.isArray(body.override_reasons)
      ? body.override_reasons : {};

    const claim = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      if (found.status === 'cancelled') {
        throw new ApiError(409, 'CHANGE_CANCELLED', '变更单已取消，不能执行');
      }
      if (!['confirmed', 'partial_failed', 'executing', 'awaiting_material', 'awaiting_review', 'completed'].includes(found.status)) {
        throw new ApiError(409, 'CHANGE_NOT_EXECUTABLE', `变更单当前状态为 ${found.status}，不能执行`, { status: found.status });
      }
      const items = found.impact_items ?? [];
      if (itemIds) {
        const known = new Set(items.map(item => item.id));
        const missing = itemIds.filter(id => !known.has(id));
        if (missing.length > 0) throw new ApiError(404, 'NOT_FOUND', `变更项不存在：${missing.join('、')}`);
      }
      for (const [itemId, action] of Object.entries(actionOverrides)) {
        if (!['text_recompose', 'regenerate', 'skip'].includes(action)) {
          throw new ApiError(422, 'INVALID_FIELD', `actions.${itemId} 只能是 text_recompose / regenerate / skip`);
        }
      }
      // 可执行候选：pending；或 awaiting 的跳过项且商家本次给出明确动作（补资料后继续处理）。
      // 商家看过原因后显式选 skip：转为 user 跳过（知情放弃），不再阻塞整单完成。
      const candidates = items.filter(item => {
        if (itemIds && !itemIds.includes(item.id)) return false;
        if (item.status === 'pending') return true;
        if (item.status === 'skipped' && (item.awaiting === 'material' || item.awaiting === 'review')
          && actionOverrides[item.id]) {
          if (actionOverrides[item.id] === 'skip') return true;
          if (item.awaiting === 'material' && !item.material_asset_id) return false; // 缺新实拍不能执行
          return true;
        }
        return false;
      });
      if (candidates.length === 0) {
        throw new ApiError(409, 'NO_EXECUTABLE_ITEMS', '没有可执行的待处理变更项（可能都已处理或不在本次选择内）');
      }

      // 覆盖守卫：硬冲突（必须新实拍）不能靠选「改文字/重生成」绕过；未知项覆盖必须有确切依据
      const timestamp = now();
      const plan = candidates.map(item => {
        const action = actionOverrides[item.id] ?? item.action;
        if (item.action === 'needs_new_photo' && (action === 'text_recompose' || action === 'regenerate') && !item.material_asset_id) {
          throw new ApiError(409, 'HARD_OVERRIDE_BLOCKED',
            '该项实物已变化（如换包装），必须先补新实拍素材；不能用改文字或重绘冒充实物变化', { item_id: item.id });
        }
        if (item.action === 'needs_review' && action !== item.action && action !== 'skip') {
          const reason = typeof overrideReasons[item.id] === 'string' ? overrideReasons[item.id].trim() : '';
          if (reason === '') {
            throw new ApiError(422, 'OVERRIDE_REASON_REQUIRED',
              '该项证据不足（未知/待核对）：选择处理动作时必须给出确切依据，不能靠选择动作绕过人工判断', { item_id: item.id });
          }
          if (reason.length > 300) throw new ApiError(422, 'INVALID_FIELD', 'override_reasons 每项不能超过 300 个字符');
        }
        return { item, action };
      });

      // 重生成报价确认：预览默认 0 额度，商家选定重生成后必须确认最终报价（冻结口径）
      const regenPlan = plan.filter(entry => entry.action === 'regenerate');
      if (regenPlan.length > 0) {
        const priceOfItem = changePriceOfItem(data, findProject(data, ctx, found.project_id));
        const lines = regenPlan.map(entry => ({
          item_id: entry.item.id,
          run_id: entry.item.run_id,
          deliverable_id: entry.item.deliverable_id,
          credits: Math.max(0, Number(priceOfItem(entry.item)) || 0),
        }));
        const estimated = lines.reduce((sum, line) => sum + line.credits, 0);
        const serverQuote = { price_version: 'finished-image.1', estimated_credits: estimated, lines };
        const confirmQuote = body?.quote_confirm;
        if (!confirmQuote || typeof confirmQuote !== 'object') {
          throw new ApiError(409, 'QUOTE_CONFIRMATION_REQUIRED',
            '本次执行包含重生成项：请先确认最终报价（quote_confirm）后再执行', { quote: serverQuote });
        }
        if (confirmQuote.price_version !== serverQuote.price_version
          || Number(confirmQuote.estimated_credits) !== serverQuote.estimated_credits) {
          throw new ApiError(409, 'QUOTE_STALE',
            '报价已变化或与服务端不一致，请按最新报价重新确认', { quote: serverQuote });
        }
        const balance = balanceOf(data, ctx.tenantId, { initialCredits });
        if (balance.available < estimated) {
          throw new ApiError(402, 'INSUFFICIENT_CREDITS',
            `可用额度 ${balance.available} 不足以支付本次重生成 ${estimated}，请先充值或调整执行范围`, {
              available: balance.available, required: estimated,
            });
        }
        found.quote_confirm = { ...serverQuote, confirmed_by: ctx.actorId, confirmed_at: timestamp };
      }

      // 原子认领：同一 mutate 内逐项落定状态，并发重复执行只会有一批认领成功
      const claimed = [];
      for (const { item, action } of plan) {
        const autoSkip = action === 'skip'
          || (action === item.action && (item.action === 'needs_new_photo' || item.action === 'needs_review'));
        if (autoSkip) {
          item.status = 'skipped';
          item.skip_reason = action === 'skip'
            ? '商家选择跳过该项'
            : item.action === 'needs_new_photo'
              ? '需要重新实拍照片：请上传新实拍素材后继续处理'
              : '证据不足需人工核对，本流程不自动执行';
          item.awaiting = action === 'skip' ? 'user' : item.action === 'needs_new_photo' ? 'material' : 'review';
          item.executed_action = null;
          continue;
        }
        item.status = 'running';
        item.executed_action = action;
        item.claimed_at = timestamp;
        item.claimed_by = ctx.actorId;
        if (item.action === 'needs_review' && action !== item.action) {
          item.override_reason = String(overrideReasons[item.id]).trim();
          item.override_by = ctx.actorId;
          item.override_at = timestamp;
        }
        item.error = null;
        item.error_code = null;
        claimed.push({ itemId: item.id, action, run_id: item.run_id, deliverable_id: item.deliverable_id, version_id: item.version_id });
      }
      finalizeChangeOrder(data, found);
      return { order: found, claimed };
    });

    // 认领成功后逐项执行（重合成同步、重生成异步子任务）；单项失败不拖垮其他项
    for (const entry of claim.claimed) {
      const item = claim.order.impact_items.find(candidate => candidate.id === entry.itemId);
      try {
        if (entry.action === 'text_recompose') {
          // E03 集成：说明图项走确定性重排，普通交付物走文字层重合成
          if (item?.source === 'explainer') await runRecomposeExplainerItem(ctx, claim.order, item);
          else await runRecomposeItem(ctx, claim.order, item);
        } else if (entry.action === 'regenerate') {
          await runRegenerateItem(ctx, claim.order, item, item.retry_count ?? 0, {
            expectedCredits: claim.order.quote_confirm?.lines?.find(line => line.item_id === item.id)?.credits ?? null,
          });
        }
      } catch (error) {
        await markItemFailed(ctx, claim.order.id, entry.itemId, error);
      }
    }

    const finalOrder = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      return finalizeChangeOrder(data, found);
    });
    send(200, {
      change: presentChange(finalOrder),
      balance: await store.read(data => balanceOf(data, ctx.tenantId, { initialCredits })),
    });
  }

  /** 只重试 failed 项：文字重合成不产生费用；重生成用 :rN 新幂等键，失败子任务已释放预留，成功只结算一次。 */
  async function retryChange(ctx, req, changeId, send) {
    await readJson(req).catch(() => ({}));
    // 原子认领失败项（failed→running），并发重复重试只会成功认领一次
    const claim = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      if (found.status !== 'partial_failed') {
        throw new ApiError(409, 'CHANGE_NOT_RETRYABLE', `变更单当前状态为 ${found.status}，只有部分失败的变更单才能重试`, { status: found.status });
      }
      // 排除 REGENERATION_NEEDS_REVIEW：子任务已 completed 但版本未选用，其预留仍冻结待人工复核释放，
      // 若重试会按新幂等键再预留一次造成泄漏；该类项应走任务详情人重复核放行，不在这里重试扣费。
      const failed = found.impact_items.filter(item =>
        item.status === 'failed'
        && ['text_recompose', 'regenerate'].includes(item.executed_action ?? item.action)
        && item.error_code !== 'REGENERATION_NEEDS_REVIEW');
      if (failed.length === 0) {
        throw new ApiError(409, 'NO_RETRYABLE_ITEMS', '没有可重试的失败项（质检待复核的项请走人工复核，不要重试）');
      }
      const timestamp = now();
      for (const item of failed) {
        item.status = 'running';
        item.claimed_at = timestamp;
        item.claimed_by = ctx.actorId;
        item.error = null;
        item.error_code = null;
      }
      finalizeChangeOrder(data, found);
      return { order: found, items: failed.map(item => ({ id: item.id, action: item.executed_action ?? item.action })) };
    });
    for (const entry of claim.items) {
      const item = claim.order.impact_items.find(candidate => candidate.id === entry.id);
      try {
        if (entry.action === 'text_recompose') {
          if (item?.source === 'explainer') await runRecomposeExplainerItem(ctx, claim.order, item);
          else await runRecomposeItem(ctx, claim.order, item);
        } else await runRegenerateItem(ctx, claim.order, item, (item.retry_count ?? 0) + 1, {
          // 仅对「已实际发生过预留」的项校验确认价；从未扣到费的项（如中断恢复）按当前报价重新预留
          expectedCredits: Number(item.charged_credits) > 0 ? item.charged_credits : null,
        });
      } catch (error) {
        await markItemFailed(ctx, claim.order.id, entry.id, error);
      }
    }
    const finalOrder = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      return finalizeChangeOrder(data, found);
    });
    send(200, {
      change: presentChange(finalOrder),
      balance: await store.read(data => balanceOf(data, ctx.tenantId, { initialCredits })),
    });
  }

  /**
   * 取消变更单：仅 confirmed/partial_failed/awaiting_* 可取消；运行中的重生成子任务一并请求取消
   * （取消走 jobs.cancelRun，预留额度随子任务终态释放；重复取消幂等）。
   */
  async function cancelChange(ctx, req, changeId, send) {
    const body = await readJson(req).catch(() => ({}));
    const reason = typeof body?.reason === 'string' && body.reason.trim() !== ''
      ? body.reason.trim().slice(0, 300) : '商家取消';
    const order = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      if (found.status === 'cancelled') return found; // 重复取消幂等
      if (!['confirmed', 'partial_failed', 'awaiting_material', 'awaiting_review', 'executing'].includes(found.status)) {
        throw new ApiError(409, 'CHANGE_NOT_CANCELLABLE', `变更单当前状态为 ${found.status}，不能取消`, { status: found.status });
      }
      if ((found.impact_items ?? []).some(item => item.status === 'running' && !item.child_run_id)) {
        throw new ApiError(409, 'CHANGE_ITEMS_CLAIMED', '存在正在同步执行的变更项，请稍后待其落定后再取消');
      }
      return found;
    });
    // 取消运行中的重生成子任务（在锁外逐个请求，取消结果由 reconcile 回收）
    for (const item of order.impact_items ?? []) {
      if (item.status !== 'running' || !item.child_run_id) continue;
      try {
        await jobs.cancelRun({ ctx, runId: item.child_run_id, reason: `change_order_cancelled:${order.id}` });
      } catch { /* 子任务可能已到终态，取消失败不阻断整单取消 */ }
    }
    const cancelled = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      if (found.status === 'cancelled') return found;
      const timestamp = now();
      for (const item of found.impact_items ?? []) {
        if (item.status === 'pending' || item.status === 'running') {
          item.status = 'skipped';
          item.skip_reason = '已随变更单取消';
          item.awaiting = null;
          item.executed_action = null;
        }
      }
      found.status = 'cancelled';
      found.cancelled_at = timestamp;
      found.cancelled_by = ctx.actorId;
      found.cancel_reason = reason;
      return found;
    });
    send(200, {
      change: presentChange(cancelled),
      note: '变更单已取消；运行中的重生成子任务已请求取消，其预留额度随子任务终态释放，不会重复扣费',
    });
  }

  /**
   * 补拍素材登记：needs_new_photo 跳过项（awaiting=material）上传新实拍后，项恢复为可执行的
   * 文字重合成（以新素材为底图）；不伪造「实物已由模型更新」。
   */
  async function attachChangeItemMaterial(ctx, req, changeId, itemId, send) {
    const body = await readJson(req);
    const assetId = typeof body?.asset_id === 'string' ? body.asset_id.trim() : '';
    if (assetId === '') throw new ApiError(422, 'INVALID_FIELD', 'asset_id 必填：请上传新实拍照片并登记其素材 ID');
    const order = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      reconcileChangeOrder(data, found);
      if (found.status === 'cancelled') throw new ApiError(409, 'CHANGE_CANCELLED', '变更单已取消');
      const asset = data.assets?.[assetId] ?? null;
      if (!asset || asset.tenant_id !== ctx.tenantId || asset.project_id !== found.project_id) {
        throw new ApiError(404, 'NOT_FOUND', '素材不存在或不属于该项目');
      }
      if (asset.role_status !== 'active') {
        throw new ApiError(409, 'ASSET_INACTIVE', '该素材已被替换，请使用当前有效素材');
      }
      mutateChangeItem(data, ctx, changeId, itemId, item => {
        if (item.status !== 'skipped' || item.awaiting !== 'material') {
          throw new ApiError(409, 'ITEM_NOT_AWAITING_MATERIAL', '该项当前不处于待补实拍状态', { status: item.status, awaiting: item.awaiting ?? null });
        }
        item.material_asset_id = assetId;
        item.material_added_by = ctx.actorId;
        item.material_added_at = now();
        // 恢复为可执行：以新实拍为底图重合成文字层（数量类视觉核对要求保留）
        item.status = 'pending';
        item.action = 'text_recompose';
        item.awaiting = null;
        item.skip_reason = null;
      });
      return finalizeChangeOrder(data, found);
    });
    send(200, { change: presentChange(order) });
  }

  /** 数量/套装类变化的人工视觉核对：未确认前整单不允许 completed。
   *  重合成质检 needs_review 的项（pending_adoption=true）：核对通过即选用新版本；
   *  若报告存在硬失败（blocked）则拒绝——质检硬失败不能靠人工核对放行。 */
  async function visualCheckItem(ctx, req, changeId, itemId, send) {
    const body = await readJson(req);
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (reason === '') throw new ApiError(422, 'INVALID_FIELD', 'reason 必填：请说明视觉数量核对结论');
    if (reason.length > 300) throw new ApiError(422, 'INVALID_FIELD', 'reason 不能超过 300 个字符');
    // 预检：判断核对通过时是否需要一并选用重合成产生的新版本
    const precheck = await store.read(data => {
      const found = findChangeOrder(data, ctx, changeId);
      const item = (found.impact_items ?? []).find(entry => entry.id === itemId) ?? null;
      if (!item) throw new ApiError(404, 'NOT_FOUND', '变更项不存在');
      if (item.status !== 'done' || item.visual_check !== 'required') {
        throw new ApiError(409, 'VISUAL_CHECK_NOT_REQUIRED', '该项无需视觉数量核对，或尚未执行完成');
      }
      if (!item.pending_adoption) return { adopt: false };
      const run = data.runs?.[item.run_id] ?? null;
      const version = run?.versions?.find(entry => entry.id === item.result_version_id) ?? null;
      if (!run || !version) {
        throw new ApiError(409, 'ADOPTION_STATE_INVALID', '重合成结果版本已不可用，请重试该项');
      }
      const deliverable = run.deliverables.find(entry => entry.deliverable_id === version.deliverable_id);
      if (deliverable?.active_version_id === version.id) return { adopt: false };
      const report = version.report_id ? data.quality_reports?.[version.report_id] ?? null : null;
      if (!report) {
        throw new ApiError(409, 'VERSION_REPORT_MISSING', '新版本没有关联的质量报告，不能选用；请重试该项');
      }
      if (report.decision === 'blocked') {
        throw new ApiError(409, 'QA_BLOCKED_NOT_ADOPTABLE',
          '新版本质检存在硬失败，不能靠人工核对放行；请改用重生成或调整事实后重试');
      }
      return { adopt: true, run_id: item.run_id, version_id: version.id };
    });
    if (precheck.adopt) {
      await jobs.activateVersion(ctx, precheck.run_id, precheck.version_id);
    }
    const order = await store.mutate(data => {
      const found = findChangeOrder(data, ctx, changeId);
      mutateChangeItem(data, ctx, changeId, itemId, item => {
        if (item.status !== 'done' || item.visual_check !== 'required') {
          throw new ApiError(409, 'VISUAL_CHECK_NOT_REQUIRED', '该项无需视觉数量核对，或尚未执行完成');
        }
        item.visual_check = 'passed';
        item.visual_check_by = ctx.actorId;
        item.visual_check_at = now();
        item.visual_check_reason = reason;
        item.pending_adoption = false;
      });
      return finalizeChangeOrder(data, found);
    });
    send(200, { change: presentChange(order) });
  }

  async function listReplacementTodos(ctx, query, send) {
    const projectId = String(query?.get('project_id') ?? '').trim() || null;
    const result = await store.read(data => {
      if (projectId) findProject(data, ctx, projectId);
      const items = Object.values(data.replacement_todos ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .filter(item => !projectId || item.project_id === projectId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
      return { replacement_todos: items, total: items.length };
    });
    send(200, result);
  }

  /**
   * E07：跨模块待办聚合。
   * 只读、按租户过滤；四组分开：未知 / 失败 / 待复核 / 已采用。
   * 每条都带真实入口（项目详情对应区块或工作台），不做“假按钮”。
   */
  async function listTodos(ctx, send) {
    const result = await store.read(data => {
      const projectOf = id => {
        const project = data.projects?.[id] ?? null;
        return project && project.tenant_id === ctx.tenantId ? project : null;
      };
      const groups = { unknown: [], failed: [], awaiting_review: [], adopted: [] };
      const push = (group, item) => {
        const project = projectOf(item.project_id);
        if (!project) return; // 跨租户或已删除项目不进入任何人的待办
        groups[group].push({ ...item, project_name: project.name });
      };
      const stamp = item => String(item.updated_at ?? item.created_at ?? '');

      // E03：变更单
      for (const order of Object.values(data.change_orders ?? {})) {
        if (order.tenant_id !== ctx.tenantId) continue;
        const pending = (order.impact_items ?? []).filter(item => ['pending', 'running', 'failed'].includes(item.status)).length;
        const base = {
          kind: 'change', record_id: order.id, project_id: order.project_id, status: order.status,
          action: 'truth', section: 'change-section', created_at: stamp(order),
        };
        if (order.status === 'partial_failed') {
          push('failed', { ...base, title: '变更单部分失败', detail: `${pending} 项待处理；重试只做未成功项，成功项不会重复扣费` });
        } else if (order.status === 'awaiting_material') {
          push('unknown', { ...base, title: '变更项缺实拍素材', detail: '补齐素材后才继续；其余项不受影响' });
        } else if (order.status === 'awaiting_review') {
          push('awaiting_review', { ...base, title: '变更结果待人工复核', detail: '需对照补图确认后才进入采用' });
        } else if (order.status === 'completed') {
          push('adopted', { ...base, title: '变更单已完成', detail: '旧图仍需你在各渠道手动替换并确认' });
        }
      }
      // E03：旧导出替换待办
      for (const todo of Object.values(data.replacement_todos ?? {})) {
        if (todo.tenant_id !== ctx.tenantId) continue;
        const base = {
          kind: 'replacement', record_id: todo.id, project_id: todo.project_id, status: todo.status,
          action: 'truth', section: 'change-section', created_at: stamp(todo),
        };
        if (todo.status === 'pending') {
          push('awaiting_review', { ...base, title: '旧图需要你在各渠道手动替换', detail: '确认已替换后才算完成；系统不会自动同步平台' });
        } else {
          push('adopted', { ...base, title: '旧图替换已由你确认', detail: '确认记录不代表平台回执' });
        }
      }
      // E04：未解决的核对问题（已复核的 resolved 不再列为待办）
      for (const issue of Object.values(data.check_issues ?? {})) {
        if (issue.tenant_id !== ctx.tenantId || issue.status !== 'open') continue;
        push(issue.severity === 'blocker' ? 'failed' : 'unknown', {
          kind: 'check', record_id: issue.id, project_id: issue.project_id, status: issue.status,
          action: 'truth', section: 'check-section', created_at: stamp(issue),
          title: issue.severity === 'blocker' ? 'SKU 核对存在阻断项' : 'SKU 核对存在未知项',
          detail: issue.message ?? '需核对归属或包含物后处理',
        });
      }
      // E05：售前问题组
      for (const group of Object.values(data.question_groups ?? {})) {
        if (group.tenant_id !== ctx.tenantId) continue;
        const base = {
          kind: 'question', record_id: group.id, project_id: group.project_id, status: group.status,
          action: 'truth', section: 'question-section', created_at: stamp(group),
        };
        const excerpt = String(group.text ?? '').slice(0, 40);
        if (group.status === 'open') {
          push('unknown', { ...base, title: '售前问题待确认归类', detail: excerpt || '先核对归类；缺资料时不会用推测补上' });
        } else {
          push('adopted', { ...base, title: '售前问题分流已确认', detail: '确认不等于事实已补齐' });
        }
      }
      // E06：说明图
      for (const record of Object.values(data.explainers ?? {})) {
        if (record.tenant_id !== ctx.tenantId) continue;
        const project = projectOf(record.project_id);
        if (!project) continue;
        const presented = presentExplainer({
          record, skuProfile: headSkuProfileOf(data, project), truth: headTruthOf(data, project),
        });
        const label = `${record.kind_label ?? record.kind}${record.sku?.sku_code ? ` · ${record.sku.sku_code}` : ''}`;
        const base = {
          kind: 'explainer', record_id: record.id, project_id: record.project_id, status: presented.status,
          action: 'truth', section: 'explainer-section', created_at: stamp(record),
        };
        if (presented.status === 'awaiting_review') {
          push('awaiting_review', { ...base, title: `说明图待复核：${label}`, detail: '复核必须留下依据；通过后才能选版与下载' });
        } else if (presented.status === 'stale' || presented.status === 'needs_review') {
          push('unknown', {
            ...base, title: `说明图需要更新：${label}`,
            detail: presented.status === 'stale' ? '事实或档案已变化，可免费确定性重排' : '事实审计未通过，先修正事实再重排',
          });
        } else if (presented.status === 'active') {
          push('adopted', { ...base, title: `说明图已采用：${label}`, detail: '下载包可直接使用；平台同步需你手动完成' });
        } else {
          push('awaiting_review', { ...base, title: `说明图已通过、待选用：${label}`, detail: '选定要发布的版本后才会标记为已采用' });
        }
      }
      // 制作任务：进行中可恢复；失败如实列出；检查未过单独提示
      for (const run of Object.values(data.runs ?? {})) {
        if (run.tenant_id !== ctx.tenantId) continue;
        const base = {
          kind: 'run', record_id: run.id, project_id: run.project_id, status: run.status,
          quality_status: run.quality_status ?? null, action: 'workbench', section: null, created_at: stamp(run),
        };
        if (ACTIVE_STATES.has(run.status)) {
          push('unknown', { ...base, title: '制作任务进行中', detail: '可回到工作台继续查看；刷新或重启后仍会恢复状态' });
        } else if (['failed', 'cancelled', 'needs_attention'].includes(run.status)) {
          push('failed', { ...base, title: `制作任务未完成（${run.status}）`, detail: '失败或取消的预留额度会释放，未成功项不重复扣费' });
        } else if (run.quality_status === 'needs_review' || run.quality_status === 'blocked') {
          push('unknown', { ...base, title: '成图检查未通过或待确认', detail: '需人工复核或修订后才能导出' });
        } else if (run.status === 'completed') {
          push('adopted', { ...base, title: '制作任务已完成', detail: '检查通过的版本可导出；过期报告不能当有效交付' });
        }
      }

      const labels = {
        unknown: '未知 / 待补资料', failed: '失败 / 待重试',
        awaiting_review: '待复核', adopted: '已采用 / 已完成',
      };
      const summary = Object.fromEntries(Object.entries(groups).map(([key, list]) => [key, list.length]));
      return {
        generated_at: now(),
        summary: { total: Object.values(groups).reduce((sum, list) => sum + list.length, 0), ...summary },
        groups: Object.entries(groups).map(([key, list]) => ({
          key,
          label: labels[key],
          total: list.length,
          items: [...list]
            .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
            .slice(0, 20),
        })),
        // E07：批量规模 / 并发 / 服务预算限制，如实取自当前服务配置
        limits: {
          max_upload_bytes: maxUploadBytes,
          max_assets_per_project: LIMITS.maxAssetsPerProject,
          max_facts: LIMITS.maxFacts,
          worker_concurrency: maxConcurrency,
          tenant_concurrency: tenantMaxConcurrency,
          provider_concurrency: providerMaxConcurrency,
          revision_max_rounds: revisionMaxRounds,
          note: '超过并发上限的任务排队执行；批量逐项保留状态与费用，重试只处理未成功项',
        },
        budget: balanceOf(data, ctx.tenantId, { initialCredits }),
      };
    });
    send(200, result);
  }

  /** 只记录「商家确认已在各渠道完成替换」；不接平台回执，绝不写「店铺同步成功」。 */
  async function confirmReplacementTodo(ctx, req, todoId, send) {
    const body = await readJson(req).catch(() => ({}));
    const todo = await store.mutate(data => {
      const found = data.replacement_todos?.[todoId] ?? null;
      if (!found || found.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '替换待办不存在');
      if (found.status === 'replaced') return found; // 重复确认幂等
      found.status = 'replaced';
      found.confirmed_by = ctx.actorId;
      found.confirmed_at = now();
      const note = typeof body?.note === 'string' ? body.note.trim() : '';
      if (note) found.note = note.slice(0, 300);
      return found;
    });
    send(200, { replacement_todo: todo });
  }

  async function getReadiness(ctx, projectId, send) {
    const readiness = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const assets = Object.values(data.assets).filter(asset => asset.project_id === project.id);
      return computeReadiness(project, assets, latestTruth(data, project.id));
    });
    send(200, readiness);
  }

  // ---------- M04：目录、品牌套件、CommerceSpec ----------

  function handleCatalog(method, rest, query, send) {
    requireMethod(method, ['GET', 'HEAD']);
    if (rest.length === 2 && rest[1] === 'templates') {
      return send(200, { templates: listTemplates() });
    }
    if (rest.length === 3 && rest[1] === 'templates') {
      const template = getTemplate(rest[2]);
      if (!template) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', '模板不存在');
      return send(200, { template });
    }
    if (rest.length === 2 && rest[1] === 'channel-rules') {
      const at = clock();
      const rules = listChannelRules().map(rule => {
        const matched = matchChannelRule({ platform: rule.platform, category: query.get('category') ?? '', at });
        return {
          id: rule.id,
          platform: rule.platform,
          version: rule.version,
          source: rule.source,
          effective_at: rule.effective_at,
          review_due_at: rule.review_due_at,
          status: matched.status,
          days_to_review: matched.days_to_review ?? null,
          categories: rule.categories,
          constraints: rule.constraints,
          notes: rule.notes,
        };
      });
      return send(200, { catalog_ready: true, rules });
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function handleBrandKits(ctx, method, rest, req, send) {
    if (rest.length === 1) {
      if (method === 'POST') return createBrandKit(ctx, req, send);
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      return listBrandKits(ctx, send);
    }
    if (rest.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return getBrandKit(ctx, rest[1], send);
    }
    if (rest.length === 3 && rest[2] === 'versions') {
      requireMethod(method, ['POST']);
      return createBrandKitVersion(ctx, rest[1], req, send);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  function validateLogoAsset(data, ctx, payload) {
    const id = payload.logo?.asset_id;
    if (!id) return;
    const asset = data.assets[id];
    if (!asset || asset.tenant_id !== ctx.tenantId) throw new ApiError(422, 'INVALID_LOGO_ASSET', 'Logo 必须来自当前账户上传的素材');
    if (payload.logo.asset_sha256 && payload.logo.asset_sha256 !== asset.sha256) throw new ApiError(422, 'LOGO_HASH_MISMATCH', 'Logo 素材与摘要不匹配');
  }

  async function createBrandKit(ctx, req, send) {
    const payload = validateBrandKitInput(await readJson(req));
    const result = await store.mutate(data => {
      validateLogoAsset(data, ctx, payload);
      const count = Object.values(data.brand_kits).filter(kit => kit.tenant_id === ctx.tenantId).length;
      if (count >= 20) throw new ApiError(409, 'BRAND_KIT_LIMIT', '每个租户最多 20 个品牌套件');
      const duplicated = Object.values(data.brand_kits).find(kit =>
        kit.tenant_id === ctx.tenantId && kit.name.toLowerCase() === payload.name.toLowerCase());
      if (duplicated) throw new ApiError(409, 'BRAND_KIT_EXISTS', `品牌套件「${payload.name}」已存在，请改用新版本追加`);
      const timestamp = now();
      const kit = {
        id: newId('bk'),
        tenant_id: ctx.tenantId,
        name: payload.name,
        head_version: 1,
        created_at: timestamp,
        updated_at: timestamp,
        created_by: ctx.actorId,
      };
      const version = {
        id: newId('bkv'),
        tenant_id: ctx.tenantId,
        brand_kit_id: kit.id,
        version: 1,
        base_version: 0,
        ...payload,
        content_hash: brandKitContentHash(payload),
        created_at: timestamp,
        created_by: ctx.actorId,
      };
      data.brand_kits[kit.id] = kit;
      data.brand_kit_versions[version.id] = version;
      return { kit, version };
    });
    send(201, { brand_kit: serializeBrandKit(result.kit), version: result.version });
  }

  async function createBrandKitVersion(ctx, kitId, req, send) {
    const body = await readJson(req);
    const payload = validateBrandKitInput(body);
    const result = await store.mutate(data => {
      const kit = findBrandKit(data, ctx, kitId);
      validateLogoAsset(data, ctx, payload);
      const baseVersion = body.base_version;
      if (!Number.isInteger(baseVersion) || baseVersion < 1) {
        throw new ApiError(422, 'INVALID_BASE_VERSION', 'base_version 必须为不小于 1 的整数，用于乐观锁');
      }
      if (baseVersion !== kit.head_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', `品牌套件已更新到 v${kit.head_version}，请基于最新版本重新提交`, {
          current_version: kit.head_version,
        });
      }
      const timestamp = now();
      const version = {
        id: newId('bkv'),
        tenant_id: ctx.tenantId,
        brand_kit_id: kit.id,
        version: kit.head_version + 1,
        base_version: baseVersion,
        ...payload,
        content_hash: brandKitContentHash(payload),
        created_at: timestamp,
        created_by: ctx.actorId,
      };
      data.brand_kit_versions[version.id] = version;
      kit.head_version = version.version;
      kit.updated_at = timestamp;
      return { kit, version };
    });
    send(201, { brand_kit: serializeBrandKit(result.kit), version: result.version });
  }

  async function listBrandKits(ctx, send) {
    const kits = await store.read(data => Object.values(data.brand_kits)
      .filter(kit => kit.tenant_id === ctx.tenantId)
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
      .map(kit => {
        const head = latestBrandKitVersion(data, kit.id);
        return {
          ...serializeBrandKit(kit),
          colors: head ? [head.palette.primary, ...head.palette.secondary] : [],
          logo_present: head?.logo?.present ?? false,
          font_count: head?.fonts?.length ?? 0,
          banned_expression_count: head?.banned_expressions?.length ?? 0,
          content_hash: head?.content_hash ?? null,
        };
      }));
    send(200, { tenant_id: ctx.tenantId, brand_kits: kits });
  }

  async function getBrandKit(ctx, kitId, send) {
    const detail = await store.read(data => {
      const kit = findBrandKit(data, ctx, kitId);
      const versions = Object.values(data.brand_kit_versions)
        .filter(item => item.brand_kit_id === kit.id && item.tenant_id === ctx.tenantId)
        .sort((left, right) => left.version - right.version)
        .map(item => ({
          version: item.version,
          content_hash: item.content_hash,
          created_at: item.created_at,
          created_by: item.created_by,
          palette: item.palette,
          logo: item.logo,
          fonts: item.fonts,
          tone: item.tone,
          banned_expressions: item.banned_expressions,
        }));
      return { brand_kit: serializeBrandKit(kit), versions };
    });
    send(200, detail);
  }

  async function previewSpec(ctx, projectId, req, send) {
    const body = await readJson(req);
    const result = await store.read(data => buildSpecDraft(data, ctx, projectId, body, { persist: false }));
    send(200, result);
  }

  async function createSpec(ctx, projectId, req, send) {
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const draft = buildSpecDraft(data, ctx, projectId, body, { persist: true });
      const project = findProject(data, ctx, projectId);
      const timestamp = now();
      const version = project.spec_head_version + 1;
      const previous = latestSpec(data, project.id);
      const changed = previous ? previous.deliverable_hash !== draft.payload.deliverable_hash : false;
      const record = {
        id: newId('spec'),
        tenant_id: ctx.tenantId,
        project_id: project.id,
        version,
        base_version: body.base_version,
        ...draft.payload,
        requires_requote: changed,
        deliverable_changes: previous ? diffDeliverables(previous.deliverables, draft.payload.deliverables) : [],
        content_hash: specContentHash(draft.payload),
        created_by: ctx.actorId,
        created_at: timestamp,
      };
      data.specs[record.id] = record;
      project.spec_head_version = version;
      project.status = 'spec_frozen';
      project.updated_at = timestamp;
      return { record, readiness: draft.readiness };
    });
    send(201, {
      spec: { ...result.record, validity: { validity: 'current', reasons: [] } },
      readiness: result.readiness,
      requires_requote: result.record.requires_requote,
      deliverable_changes: result.record.deliverable_changes,
    });
  }

  async function listSpecs(ctx, projectId, send) {
    const payload = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const truth = latestTruth(data, project.id);
      const specs = Object.values(data.specs)
        .filter(item => item.project_id === project.id && item.tenant_id === ctx.tenantId)
        .sort((left, right) => left.version - right.version)
        .map(item => {
          const channel = item.channel.rule_id
            ? matchChannelRule({ platform: item.channel.platform, category: project.category, at: clock() })
            : { status: 'missing', rule: null };
          const brandHead = item.brand_kit ? latestBrandKitVersion(data, item.brand_kit.id) : null;
          return {
            version: item.version,
            base_version: item.base_version,
            content_hash: item.content_hash,
            created_at: item.created_at,
            created_by: item.created_by,
            template: { id: item.template.id, name: item.template.name, version: item.template.version },
            brand_kit: item.brand_kit ? { id: item.brand_kit.id, name: item.brand_kit.name, version: item.brand_kit.version } : null,
            channel: { platform: item.channel.platform, version: item.channel.version, platform_coverage: item.channel.platform_coverage },
            deliverable_count: item.deliverables.length,
            requires_requote: item.requires_requote,
            validity: computeSpecValidity(item, {
              truthVersion: truth?.version ?? 0,
              brandKitVersion: brandHead?.version ?? null,
              channel,
              at: clock(),
            }),
          };
        });
      return { project_id: project.id, head_version: project.spec_head_version, specs };
    });
    send(200, payload);
  }

  async function getSpec(ctx, projectId, rawVersion, send) {
    const version = Number(rawVersion);
    if (!Number.isInteger(version) || version < 1) throw new ApiError(404, 'NOT_FOUND', 'spec 版本不存在');
    const payload = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const item = Object.values(data.specs).find(candidate =>
        candidate.project_id === project.id && candidate.tenant_id === ctx.tenantId && candidate.version === version);
      if (!item) throw new ApiError(404, 'NOT_FOUND', 'spec 版本不存在');
      const truth = latestTruth(data, project.id);
      const brandHead = item.brand_kit ? latestBrandKitVersion(data, item.brand_kit.id) : null;
      const channel = item.channel.rule_id
        ? matchChannelRule({ platform: item.channel.platform, category: project.category, at: clock() })
        : { status: 'missing', rule: null };
      return {
        spec: {
          ...item,
          validity: computeSpecValidity(item, {
            truthVersion: truth?.version ?? 0,
            brandKitVersion: brandHead?.version ?? null,
            channel,
            at: clock(),
          }),
        },
      };
    });
    send(200, payload);
  }

  /** 组装 draft 并做齐全部校验；persist 区分预览与冻结；truthVersion 指定冻结的事实版本（默认当前 head）。 */
  function buildSpecDraft(data, ctx, projectId, body, { persist, truthVersion = null }) {
    const project = findProject(data, ctx, projectId);
    const assets = Object.values(data.assets)
      .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
    const truth = truthVersion === null || truthVersion === undefined
      ? latestTruth(data, project.id)
      : Object.values(data.truth_versions ?? {}).find(item =>
          item.tenant_id === ctx.tenantId && item.project_id === project.id && item.version === Number(truthVersion)) ?? null;
    if (truthVersion !== null && truthVersion !== undefined && !truth) {
      throw new ApiError(404, 'NOT_FOUND', `指定事实版本 v${truthVersion} 不存在`);
    }
    const readiness = computeReadiness(project, assets, truth);
    if (!truth) {
      throw new ApiError(409, 'READINESS_BLOCKED', '尚未确认商品事实，无法冻结生产配置', { blockers: readiness.blockers });
    }
    if (persist && !readiness.can_start_production) {
      throw new ApiError(409, 'READINESS_BLOCKED', '商品事实或素材未达到可生产条件，无法冻结生产配置', {
        blockers: readiness.blockers,
      });
    }
    if (typeof body.template_id !== 'string' || !body.template_id.trim()) {
      throw new ApiError(422, 'INVALID_FIELD', 'template_id 必填');
    }
    const template = getTemplate(body.template_id.trim());
    if (!template) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', `模板 ${body.template_id} 不存在`);

    let brandKit = null;
    if (body.brand_kit_id) {
      const kit = findBrandKit(data, ctx, String(body.brand_kit_id));
      const wanted = body.brand_kit_version ?? kit.head_version;
      const version = Object.values(data.brand_kit_versions).find(item =>
        item.brand_kit_id === kit.id && item.tenant_id === ctx.tenantId && item.version === wanted);
      if (!version) throw new ApiError(404, 'BRAND_KIT_VERSION_NOT_FOUND', `品牌套件版本 v${wanted} 不存在`);
      brandKit = { ...version, id: kit.id, name: kit.name };
    }
    if (persist) {
      if (!Number.isInteger(body.base_version)) {
        throw new ApiError(422, 'INVALID_BASE_VERSION', 'base_version 必填，用于避免覆盖他人刚冻结的配置');
      }
      if (body.base_version !== project.spec_head_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', `生产配置已更新到 v${project.spec_head_version}，请基于最新版本重新提交`, {
          current_version: project.spec_head_version,
        });
      }
    }

    const platform = typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim() : project.platform;
    const channel = matchChannelRule({ platform, category: project.category, at: clock() });
    const resolutions = body.conflict_resolutions ?? {};
    if (resolutions !== null && typeof resolutions !== 'object') {
      throw new ApiError(422, 'INVALID_RESOLUTIONS', 'conflict_resolutions 必须为对象');
    }
    const payload = assembleSpec({ project, truth, template, brandKit, channel, resolutions, textLayout: body.text_layout ?? null, perception: body.perception ?? null, scheme: body.scheme ?? null, at: clock() });

    if (payload.conflicts.unresolvable.length > 0) {
      throw new ApiError(409, 'SPEC_CONFLICT_UNRESOLVABLE', '存在无法满足的平台硬约束，需要先修改商品事实或换模板', {
        conflicts: payload.conflicts.unresolvable,
      });
    }
    if (persist && payload.conflicts.pending.length > 0) {
      throw new ApiError(409, 'SPEC_CONFLICTS_PENDING', '存在未处理的规则冲突，必须显式选择处理方式', {
        conflicts: payload.conflicts.pending,
      });
    }
    return {
      payload,
      readiness,
      project_id: project.id,
      base_version: project.spec_head_version,
      template: { id: template.id, name: template.name, version: template.version },
      would_freeze: payload.conflicts.pending.length === 0,
      frozen: persist,
    };
  }

  function findBrandKit(data, ctx, kitId) {
    const kit = data.brand_kits[kitId];
    if (!kit || kit.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '品牌套件不存在');
    return kit;
  }

  // ---------- M05 额度、报价与任务 ----------
  async function getCredits(ctx, send) {
    // R03：读取前先回收已到期未使用的批次，避免把过期额度继续算作可用
    await store.mutate(data => sweepExpiredLots(data, ctx.tenantId, new Date(clock()), { initialCredits }));
    return store.read(data => send(200, {
      tenant_id: ctx.tenantId,
      balance: balanceOf(data, ctx.tenantId, { initialCredits }),
      recent: ledgerEntries(data, ctx.tenantId, { limit: 20 }),
      note: '演示额度，不代表真实货币或可计费权益；能否生成由服务端判定，不信任前端余额。',
    }));
  }

  // M06：生成记录查询。租户过滤在 jobs 内部完成，跨租户一律按不存在处理。
  function listGenerationRecordsRoute(ctx, query, send) {
    const runId = String(query?.get('run_id') ?? '').trim() || null;
    const projectId = String(query?.get('project_id') ?? '').trim() || null;
    return jobs.listGenerationRecords(ctx, { runId, projectId })
      .then(result => send(200, { ...result, provider: providerInfo }));
  }

  // M07：质量报告与人工复核。人工裁决的校验与证据校验在 m07 内完成，
  // 这里只负责解析请求体并禁止客户端伪造复核人（复核人取自租户上下文）。
  function listQualityReportsRoute(ctx, query, send) {
    const runId = String(query?.get('run_id') ?? '').trim() || null;
    const projectId = String(query?.get('project_id') ?? '').trim() || null;
    return jobs.listQualityReports(ctx, { runId, projectId }).then(result => send(200, result));
  }

  async function reviewQualityReportRoute(ctx, req, reportId, send) {
    const body = await readJson(req);
    if (body && Object.prototype.hasOwnProperty.call(body, 'reviewer')) {
      throw new ApiError(400, 'REVIEWER_NOT_CLIENT_SUPPLIED', '复核人由租户上下文确定，不能由客户端填写');
    }
    const result = await jobs.reviewQualityReport(ctx, reportId, {
      decisions: body?.decisions ?? [],
      note: body?.note ?? null,
    });
    send(200, result);
  }

  // M08：版本回退与正式导出。导出资格（完整性、可发布、stale）全部由 jobs 在锁内重算。
  async function activateVersionRoute(ctx, req, runId, versionId, send) {
    const hasBody = Number(req.headers['content-length']) > 0 || Boolean(req.headers['transfer-encoding']);
    const body = hasBody ? await readJson(req) : null;
    const result = await jobs.activateVersion(ctx, runId, versionId, { requireCurrent: body?.require_current === true });
    send(200, result);
  }

  // M13：免费文字排版修改。权限走 run:create（owner/editor），复核者与只读角色不能改内容。
  async function textEditRoute(ctx, req, runId, deliverableId, send) {
    const body = await readJson(req);
    const result = await jobs.editDeliverableText({
      ctx,
      runId,
      deliverableId,
      baseVersionId: typeof body?.base_version_id === 'string' ? body.base_version_id.trim() || null : null,
      edits: Array.isArray(body?.edits) ? body.edits : [],
    });
    send(200, result);
  }

  async function createExportRoute(ctx, req, runId, send) {
    const body = await readJson(req);
    const scope = String(body?.scope ?? 'complete').trim();
    const result = await jobs.createExport(ctx, runId, { scope, changeId: body?.change_id });
    send(201, result);
  }

  async function downloadExportRoute(ctx, exportId, res, send) {
    const pkg = await jobs.readExportPackage(ctx, exportId);
    res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
    res.setHeader('X-Package-SHA256', pkg.sha256);
    send(200, pkg.bytes, 'application/zip');
  }

  async function createQuote(ctx, req, send) {
    const body = await readJson(req);
    const projectId = String(body.project_id ?? '').trim();
    if (!projectId) throw new ApiError(422, 'MISSING_PROJECT', '报价需要指定项目');
    const quoted = await store.read(data => {
      const project = findProject(data, ctx, projectId);
      const spec = resolveSpecRecord(data, project.id, body.spec_version);
      const quote = quoteFromSpec({ spec, at: clock(), finishedImages: ctx.mode === 'session', includeOptional: body.include_optional === true });
      return { quote: { ...quote, tenant_id: ctx.tenantId, project_id: project.id } };
    });
    const record = await store.mutate(data => {
      data.quotes[quoted.quote.quote_id] = quoted.quote;
      return quoted.quote;
    });
    send(201, { quote: record, status: quoteStatus(record, clock()) });
  }

  function listQuotes(ctx, send) {
    return store.read(data => send(200, {
      quotes: Object.values(data.quotes ?? {})
        .filter(quote => quote.tenant_id === ctx.tenantId)
        .sort((left, right) => right.created_at.localeCompare(left.created_at))
        .slice(0, 20)
        .map(quote => ({
          quote_id: quote.quote_id, project_id: quote.project_id, price_version: quote.price_version,
          spec_ref: quote.spec_ref, estimated_credits: quote.estimated_credits, max_credits: quote.max_credits,
          max_attempts: quote.max_attempts, created_at: quote.created_at, expires_at: quote.expires_at,
          status: quoteStatus(quote, clock()),
        })),
    }));
  }

  function getQuote(ctx, quoteId, send) {
    return store.read(data => {
      const quote = data.quotes?.[quoteId];
      if (!quote || quote.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '报价不存在');
      send(200, { quote, status: quoteStatus(quote, clock()) });
    });
  }

  async function createRun(ctx, req, send) {
    const body = await readJson(req);
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey === '') {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '创建任务必须带 Idempotency-Key，避免重复提交产生重复费用');
    }
    const scenario = body.scenario;
    if (scenario !== undefined && !allowScenarioInjection) {
      throw new ApiError(400, 'SCENARIO_NOT_ALLOWED', '当前环境不允许注入 Provider 场景');
    }
    const prepared = await store.read(data => {
      const project = findProject(data, ctx, String(body.project_id ?? '').trim());
      const spec = resolveSpecRecord(data, project.id, body.spec_version);
      const quoteId = String(body.quote_id ?? '').trim();
      const quote = quoteId ? data.quotes?.[quoteId] : null;
      if (!quote || quote.tenant_id !== ctx.tenantId || quote.project_id !== project.id) {
        throw new ApiError(422, 'QUOTE_REQUIRED', '必须先基于冻结的 spec 取得有效报价，再创建任务');
      }
      if (quoteStatus(quote, clock()) === 'expired') {
        throw new ApiError(409, 'QUOTE_EXPIRED', '报价已过期，请重新取价后再执行');
      }
      if (!quoteMatchesSpec(quote, spec)) {
        throw new ApiError(409, 'QUOTE_SPEC_MISMATCH', '报价与所选冻结快照不一致，请重新报价');
      }
      const readiness = computeReadiness(project, Object.values(data.assets).filter(asset => asset.project_id === project.id), latestTruth(data, project.id));
      if (!readiness.can_start_production) {
        throw new ApiError(409, 'READINESS_BLOCKED', readiness.blocker_count > 0
          ? `生产前置未满足：${readiness.blockers[0]?.message ?? '请检查商品事实与素材'}`
          : '生产前置未满足', { blockers: readiness.blockers });
      }
      return { project, spec, quote };
    });

    const runId = newId('run');
    const createdAt = new Date(clock()).toISOString();
    const created = await jobs.createRun({
      ctx,
      run: { id: runId, created_at: createdAt },
      project: prepared.project,
      spec: prepared.spec,
      quote: prepared.quote,
      idempotencyKey,
      scenario: allowScenarioInjection && scenario ? String(scenario) : 'success',
      fingerprint: fingerprintOf({
        project_id: prepared.project.id,
        quote_id: prepared.quote.quote_id,
        spec_version: prepared.spec.version,
        scenario: allowScenarioInjection && scenario ? String(scenario) : 'success',
      }),
    });
    send(created.replayed ? 200 : 201, {
      run: created.run,
      replayed: created.replayed,
      balance: await store.read(data => balanceOf(data, ctx.tenantId, { initialCredits })),
    });
  }

  function listRunsRoute(ctx, query, send) {
    const projectId = String(query?.get('project_id') ?? '').trim() || null;
    return jobs.listRuns(ctx, projectId).then(result => send(200, result));
  }

  /**
   * 指定图片重生成发起核心：从源 run 恢复冻结 spec 并自算单张报价。
   * M13 路由与 E03 变更单执行共用；幂等键由调用方给出。
   * specVersion（E03）：变更单重生成使用按新事实冻结的快照，而非源任务旧 spec。
   * expectedCredits（E03）：实际报价高于已确认报价时拒绝（在预留额度之前）。
   */
  async function launchRegeneration({ ctx, sourceRunId, deliverableId, sourceVersionId = null, idempotencyKey, specVersion = null, expectedCredits = null, revisionInstruction = null }) {
    const prepared = await store.read(data => {
      const sourceRun = Object.values(data.runs ?? {})
        .find(item => item.tenant_id === ctx.tenantId && item.id === sourceRunId);
      if (!sourceRun) throw new ApiError(404, 'NOT_FOUND', '源任务不存在');
      const project = data.projects?.[sourceRun.project_id];
      if (!project || project.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '源任务所属项目不存在');
      if (!sourceRun.deliverables.some(item => item.deliverable_id === deliverableId)) {
        throw new ApiError(404, 'NOT_FOUND', '源任务中不存在该交付物');
      }
      // 默认用源任务创建时冻结的 spec 版本，配置不会漂移；E03 变更单重生成用显式指定的新快照
      const spec = specVersion === null || specVersion === undefined
        ? resolveSpecRecord(data, project.id, sourceRun.spec_ref?.version)
        : resolveSpecRecord(data, project.id, specVersion);
      let quote;
      try {
        quote = quoteFromSpec({
          spec,
          finishedImages: true,
          includeOptional: true,
          onlyDeliverableIds: [deliverableId],
          at: new Date(clock()),
        });
      } catch (error) {
        throw new ApiError(404, 'NOT_FOUND', `该交付物无法单独计价：${error.message}`);
      }
      if (expectedCredits !== null && expectedCredits !== undefined
        && (quote.estimated_credits ?? 0) > expectedCredits) {
        throw new ApiError(409, 'QUOTE_STALE',
          `重生成实际报价 ${quote.estimated_credits} 超出已确认报价 ${expectedCredits}，请刷新报价并重新确认后再执行`, {
            confirmed_credits: expectedCredits, actual_credits: quote.estimated_credits,
          });
      }
      return { project, spec, quote };
    });

    const childRunId = newId('run');
    const createdAt = new Date(clock()).toISOString();
    const scenario = 'success';
    const created = await jobs.createRun({
      ctx,
      run: { id: childRunId, created_at: createdAt },
      project: prepared.project,
      spec: prepared.spec,
      quote: prepared.quote,
      idempotencyKey,
      scenario,
      fingerprint: fingerprintOf({
        kind: 'regeneration',
        source_run_id: sourceRunId,
        deliverable_id: deliverableId,
        source_version_id: sourceVersionId,
        spec_version: prepared.spec.version,
        scenario,
        ...(revisionInstruction ? { revision_instruction_hash: revisionInstruction.hash } : {}),
      }),
      regeneration: {
        source_run_id: sourceRunId,
        deliverable_id: deliverableId,
        source_version_id: sourceVersionId,
        // E03：变更单重生成显式冻结了新 spec 快照，报价一致性对照新快照而非源任务旧 spec
        spec_override: specVersion != null,
        revision_instruction: revisionInstruction,
      },
    });
    return { created, prepared };
  }

  // M13（模块 05）：指定图片重生成。服务端从源 run 恢复冻结 spec 并自算单张报价，
  // 客户端不需要（也不允许）先建报价；required 与 optional 交付物都可重生成。
  async function regenerateRunRoute(ctx, req, runId, send) {
    const body = await readJson(req);
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey === '') {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '重生成必须带 Idempotency-Key，避免重复提交产生重复费用');
    }
    const deliverableId = String(body?.deliverable_id ?? '').trim();
    if (deliverableId === '') {
      throw new ApiError(422, 'DELIVERABLE_REQUIRED', '必须指定要重生成的交付物');
    }
    const sourceVersionId = typeof body?.source_version_id === 'string' && body.source_version_id.trim() !== ''
      ? body.source_version_id.trim() : null;
    const { created, prepared } = await launchRegeneration({
      ctx, sourceRunId: runId, deliverableId, sourceVersionId, idempotencyKey,
    });
    send(created.replayed ? 200 : 201, {
      run: created.run,
      replayed: created.replayed,
      source_run_id: runId,
      quote_id: prepared.quote.quote_id,
      balance: await store.read(data => balanceOf(data, ctx.tenantId, { initialCredits })),
    });
  }

  async function cancelRunRoute(ctx, req, runId, send) {
    const body = await readJson(req).catch(() => ({}));
    const result = await jobs.cancelRun({ ctx, runId, reason: String(body.reason ?? 'user_cancelled') });
    send(200, { run: result.run, note: '重复取消幂等；已请求取消后供应商的迟到结果不会再改变任务状态。' });
  }

  async function confirmBudgetRoute(ctx, req, runId, send) {
    const body = await readJson(req);
    const result = await jobs.confirmBudget({
      ctx, runId,
      extraCredits: Number(body.extra_credits ?? 0),
      confirm: body.confirm !== false,
    });
    send(200, { run: result.run });
  }

  /** R02：供应商结果长期未知时的人工核对收口。 */
  async function reconcileRunRoute(ctx, req, runId, send) {
    const body = await readJson(req);
    const result = await jobs.reconcileRun({
      ctx, runId,
      outcome: String(body.outcome ?? '').trim(),
      note: typeof body.note === 'string' ? body.note.slice(0, 500) : '',
    });
    send(200, { run: result.run });
  }

  /**
   * SSE 事件流：支持 Last-Event-ID 续传（断线后不丢事件）与按 event_id 去重。
   * 至少一次投递，客户端负责去重；超出保留期则返回需要刷新快照的提示事件。
   */
  async function streamRunEvents(ctx, req, res, runId, query, send) {
    const header = Number(req.headers['last-event-id'] ?? query.get('last_event_id') ?? 0);
    const since = Number.isInteger(header) && header >= 0 ? header : 0;
    let snapshot = [];
    let runState = null;
    try {
      snapshot = await jobs.eventsSince(ctx, runId, since);
      runState = await jobs.getRun(ctx, runId);
    } catch (error) {
      const failure = toApiError(error);
      send(failure.status, { error: failure.code, message: failure.message });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (req.socket) req.socket.setTimeout(0);
    // 事件名用规范的 message：EventSource 只把 message 映射到 onmessage/addEventListener('message')。
    // 自定义事件名（如 run）不会触发 message 监听，导致浏览器端"连上了但收不到事件"。
    const write = event => {
      res.write(`id: ${event.sequence}\nevent: message\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // 终态标记不占用 sequence 空间：它不是一条领域事件，只是给客户端的收尾信号。
    // 刻意不写 "id:" 行——按 SSE 规范，只有携带 id 的事件才更新客户端的 Last-Event-ID 游标。
    // 若复用 last_sequence 当 id，会与最后一条真实事件重号，破坏游标语义（断线续传时错位）；
    // 若写一个非数字 id（如 terminal-xxx），同样会让游标变成非法值。
    const writeTerminal = payload => {
      res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    for (const event of snapshot) write(event);
    if (runState.run && !['queued', 'running', 'evaluating', 'awaiting_confirmation'].includes(runState.run.status)) {
      // 终态也用 message 类型：前端靠同一条链路拿到终态事件，不依赖额外的事件名
      writeTerminal({ terminal: runState.run.status, terminal_reason: runState.run.terminal_reason });
      res.end();
      return;
    }

    const heartbeat = setInterval(() => res.write(': 心跳\n\n'), 10_000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
    let unsubscribe = null;
    const cleanup = () => {
      clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      unsubscribe = null;
    };
    unsubscribe = jobs.subscribe(runId, event => {
      write(event);
      if (TERMINAL_STATES.has(String(event.payload?.status)) || event.status === 'released') {
        writeTerminal({ terminal: 'settled', status: event.status });
        res.end();
        cleanup();
      }
    });
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  // ---------- M09：授权评测集、冠军—挑战者与灰度计划 ----------

  /**
   * 评测集只接受显式授权的样本：未授权或缺少授权凭据的条目直接拒绝，
   * 不进入数据集，避免"用未授权素材算出评测结论"。
   */
  async function importEvalDataset(ctx, req, send) {
    const body = await readJson(req);
    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new ApiError(422, 'DATASET_ITEMS_REQUIRED', '需要至少 1 条评测集条目');
    }
    if (items.length > 500) throw new ApiError(422, 'DATASET_TOO_LARGE', '单次最多导入 500 条，超过请分批');
    const seen = new Set();
    const prepared = items.map((item, index) => {
      const skuId = String(item?.sku_id ?? '').trim();
      if (!skuId) throw new ApiError(422, 'DATASET_ITEM_INVALID', `第 ${index + 1} 条缺少 sku_id`);
      if (seen.has(skuId)) throw new ApiError(422, 'DATASET_DUPLICATE_SKU', `sku_id 重复：${skuId}`);
      seen.add(skuId);
      const split = String(item?.split ?? 'eval').trim();
      if (!['eval', 'holdout'].includes(split)) {
        throw new ApiError(422, 'DATASET_SPLIT_INVALID', `第 ${index + 1} 条 split 只能是 eval 或 holdout`);
      }
      if (item?.licensed !== true) {
        throw new ApiError(422, 'DATASET_LICENSE_REQUIRED', `第 ${index + 1} 条未声明授权，不得进入评测集`);
      }
      const licenseRef = String(item?.license_ref ?? '').trim();
      if (!licenseRef) {
        throw new ApiError(422, 'DATASET_LICENSE_REQUIRED', `第 ${index + 1} 条缺少授权凭据 license_ref`);
      }
      return {
        sku_id: skuId,
        split,
        licensed: true,
        license_ref: licenseRef,
        note: String(item?.note ?? '').slice(0, 200),
      };
    });

    const result = await store.mutate(data => {
      const timestamp = now();
      for (const item of prepared) {
        const key = `${ctx.tenantId}:${item.sku_id}`;
        const existing = data.eval_dataset_items[key];
        data.eval_dataset_items[key] = existing
          ? { ...existing, ...item, updated_at: timestamp }
          : {
            id: newId('eds'),
            tenant_id: ctx.tenantId,
            ...item,
            created_at: timestamp,
            updated_at: timestamp,
            created_by: ctx.actorId,
          };
      }
      return datasetSnapshot(data, ctx.tenantId);
    });
    send(201, {
      tenant_id: ctx.tenantId,
      imported: prepared.length,
      dataset_hash: result.hash,
      summary: result.summary,
      items: result.items,
    });
  }

  async function listEvalDataset(ctx, query, send) {
    const snapshot = await store.read(data => datasetSnapshot(data, ctx.tenantId));
    const split = String(query?.get('split') ?? '').trim();
    const items = split ? snapshot.items.filter(item => item.split === split) : snapshot.items;
    send(200, {
      tenant_id: ctx.tenantId,
      dataset_hash: snapshot.hash,
      summary: snapshot.summary,
      items,
    });
  }

  async function createEvalReport(ctx, req, send) {
    const body = await readJson(req);
    const championModelId = String(body.champion_model_id ?? provider.capabilities().id ?? '').trim();
    const candidateModelId = String(body.candidate_model_id ?? '').trim();
    if (!candidateModelId) throw new ApiError(422, 'CANDIDATE_MODEL_REQUIRED', '需要指定候选模型');
    if (championModelId && candidateModelId === championModelId) {
      throw new ApiError(422, 'CANDIDATE_EQUALS_CHAMPION', '候选模型不能与冠军相同');
    }
    const samples = body.samples;
    if (!Array.isArray(samples)) throw new ApiError(422, 'SAMPLES_REQUIRED', '需要提供评测样本');
    if (samples.length > 5_000) throw new ApiError(422, 'SAMPLES_TOO_LARGE', '单次最多 5000 条评测样本');

    const report = await store.mutate(data => {
      const snapshot = datasetSnapshot(data, ctx.tenantId);
      const summary = summarizeEvaluation({
        datasetItems: snapshot.items,
        samples,
        championModelId: championModelId || null,
        candidateModelId,
      });
      const record = {
        id: newId('evr'),
        tenant_id: ctx.tenantId,
        dataset_hash: snapshot.hash,
        created_at: now(),
        created_by: ctx.actorId,
        ...summary,
      };
      data.eval_reports[record.id] = record;
      return record;
    });
    send(201, { report });
  }

  async function listEvalReports(ctx, query, send) {
    const status = String(query?.get('status') ?? '').trim();
    const candidate = String(query?.get('candidate_model_id') ?? '').trim();
    const reports = await store.read(data => Object.values(data.eval_reports)
      .filter(item => item.tenant_id === ctx.tenantId)
      .filter(item => (status ? item.status === status : true))
      .filter(item => (candidate ? item.candidate_model_id === candidate : true))
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .map(item => ({ ...item, dataset_stale: item.dataset_hash !== datasetHash(data, ctx.tenantId) })));
    send(200, { tenant_id: ctx.tenantId, reports });
  }

  async function getEvalReport(ctx, reportId, send) {
    const report = await store.read(data => {
      const found = data.eval_reports[reportId];
      if (!found || found.tenant_id !== ctx.tenantId) return null;
      return { ...found, dataset_stale: found.dataset_hash !== datasetHash(data, ctx.tenantId) };
    });
    if (!report) throw new ApiError(404, 'NOT_FOUND', '评测报告不存在');
    send(200, { report });
  }

  /**
   * 模型路由视图。冠军永远是当前实际注册并按环境选中的 Provider；
   * 候选只有在该 Provider 就是候选本身时才视为"Adapter 已注册"，否则灰度必须被阻断。
   */
  async function getModelRouting(ctx, send) {
    const capabilities = provider.capabilities();
    const championModelId = String(capabilities.id ?? 'unknown');
    const data = await store.read(data => {
      const currentHash = datasetHash(data, ctx.tenantId);
      const byCandidate = new Map();
      for (const report of Object.values(data.eval_reports)) {
        if (report.tenant_id !== ctx.tenantId) continue;
        const previous = byCandidate.get(report.candidate_model_id);
        if (!previous || report.created_at > previous.created_at) byCandidate.set(report.candidate_model_id, report);
      }
      return { currentHash, byCandidate: [...byCandidate.values()] };
    });

    const candidates = data.byCandidate.map(report => {
      const adapterRegistered = report.candidate_model_id === championModelId;
      return {
        model_id: report.candidate_model_id,
        latest_report_id: report.id,
        report_status: report.status,
        dataset_stale: report.dataset_hash !== data.currentHash,
        decision: report.decision,
        adapter_registered: adapterRegistered,
        canary: planCanary({
          decision: report.dataset_hash !== data.currentHash ? { promote: false } : report.decision,
          adapterAvailable: adapterRegistered,
        }),
      };
    });
    const championCanary = planCanary({ decision: { promote: false }, adapterAvailable: false });
    send(200, {
      tenant_id: ctx.tenantId,
      champion: {
        model_id: championModelId,
        mode: providerInfo.mode,
        acceptance: providerInfo.acceptance,
        simulated: capabilities.simulated === true,
        capabilities,
      },
      candidates,
      canary: {
        max_percent: MAX_CANARY_PERCENT,
        min_percent: MIN_CANARY_PERCENT,
        active: false,
        plan: championCanary,
      },
      note: '灰度最多 5%；候选未胜出或没有真实 Adapter 时不启用灰度，也不能把候选写成默认模型。',
    });
  }

  /** 灰度健康检查：任一阈值触达即要求回滚；样本不足同样不能判定健康。 */
  async function evaluateCanaryRoute(ctx, req, send) {
    const body = await readJson(req);
    const samples = body.samples;
    if (!Array.isArray(samples)) throw new ApiError(422, 'SAMPLES_REQUIRED', '需要提供灰度观测样本');
    if (samples.length > 5_000) throw new ApiError(422, 'SAMPLES_TOO_LARGE', '单次最多 5000 条灰度样本');
    const thresholds = { ...DEFAULT_CANARY_THRESHOLDS };
    for (const key of Object.keys(thresholds)) {
      if (body.thresholds?.[key] === undefined) continue;
      const value = Number(body.thresholds[key]);
      if (!Number.isFinite(value) || value < 0) {
        throw new ApiError(422, 'CANARY_THRESHOLD_INVALID', `阈值 ${key} 必须是非负数`);
      }
      thresholds[key] = value;
    }
    const health = evaluateCanaryHealth({ samples, thresholds });
    send(200, {
      tenant_id: ctx.tenantId,
      health,
      rollback_required: health.healthy === false,
      note: health.healthy
        ? '灰度指标未触达回滚阈值；样本量足够前不得据此宣布候选可转正。'
        : '灰度已触达回滚阈值，必须停止候选并回退到冠军模型。',
    });
  }

  function datasetSnapshot(data, tenantId) {
    const items = Object.values(data.eval_dataset_items)
      .filter(item => item.tenant_id === tenantId)
      .sort((left, right) => left.sku_id.localeCompare(right.sku_id))
      .map(item => ({
        sku_id: item.sku_id,
        split: item.split,
        licensed: item.licensed,
        license_ref: item.license_ref,
        note: item.note ?? '',
        updated_at: item.updated_at,
      }));
    return { items, summary: summarizeDataset(items), hash: datasetHash(data, tenantId) };
  }

  function datasetHash(data, tenantId) {
    const items = Object.values(data.eval_dataset_items)
      .filter(item => item.tenant_id === tenantId)
      .map(item => [item.sku_id, item.split, item.license_ref])
      .sort((left, right) => left[0].localeCompare(right[0]));
    return fingerprintOf(items);
  }

  function handleEval(ctx, method, rest, req, query, send) {
    if (rest.length === 2 && rest[1] === 'dataset') {
      if (method === 'POST') return importEvalDataset(ctx, req, send);
      requireMethod(method, ['GET', 'HEAD']);
      return listEvalDataset(ctx, query, send);
    }
    if (rest.length === 2 && rest[1] === 'reports') {
      if (method === 'POST') return createEvalReport(ctx, req, send);
      requireMethod(method, ['GET', 'HEAD']);
      return listEvalReports(ctx, query, send);
    }
    if (rest.length === 3 && rest[1] === 'reports') {
      requireMethod(method, ['GET', 'HEAD']);
      return getEvalReport(ctx, rest[2], send);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ---------- M10：结构化详情页与首帧视频 ----------

  function detailContext(data, ctx, projectId, specVersion) {
    const project = findProject(data, ctx, projectId);
    const truth = latestTruth(data, project.id);
    if (!truth) throw new ApiError(409, 'TRUTH_REQUIRED', '需要先确认商品事实，详情页参数必须能引用事实');
    const spec = resolveSpecRecord(data, project.id, specVersion);
    const brandKit = spec.brand_kit ? latestBrandKitVersion(data, spec.brand_kit.id) : null;
    const assets = Object.values(data.assets)
      .filter(asset => asset.tenant_id === ctx.tenantId && asset.project_id === project.id);
    const channel = matchChannelRule({
      platform: spec.channel?.platform ?? project.platform,
      category: project.category ?? '',
      at: clock(),
    });
    return { project, truth, spec, brandKit, assets, channel };
  }

  function detailPageView(page, context) {
    return {
      ...page,
      validity: checkDetailPageValidity({
        page,
        truth: context.truth,
        spec: context.spec,
        brandKit: context.brandKit,
        assets: context.assets,
        channel: context.channel,
      }),
      platform_delivery: planPlatformDelivery({ channel: context.channel }),
    };
  }

  function normalizeSections(sections) {
    if (!Array.isArray(sections)) {
      throw new ApiError(422, 'DETAIL_SECTIONS_REQUIRED', 'sections 必须是数组');
    }
    return sections;
  }

  async function createDetailPage(ctx, req, projectId, send) {
    const body = await readJson(req);
    const sections = normalizeSections(body.sections);
    const result = await store.mutate(data => {
      const context = detailContext(data, ctx, projectId, body.spec_version);
      const page = buildDetailPage({
        tenantId: ctx.tenantId,
        projectId: context.project.id,
        spec: context.spec,
        truth: context.truth,
        brandKit: context.brandKit,
        assets: context.assets,
        sections,
        copyVersion: body.copy_version,
        platform: context.project.platform,
        channel: context.channel,
        at: clock(),
      });
      const sameProject = Object.values(data.detail_pages)
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === context.project.id);
      const record = {
        id: newId('dtp'),
        tenant_id: ctx.tenantId,
        project_id: context.project.id,
        version: sameProject.length + 1,
        previous_page_id: null,
        created_at: now(),
        created_by: ctx.actorId,
        ...page,
      };
      data.detail_pages[record.id] = record;
      return { record, decision: page.decision };
    });
    send(201, {
      detail_page: { ...result.record, validity: { validity: 'current', reasons: [] } },
    });
  }

  async function listDetailPages(ctx, projectId, send) {
    const payload = await store.read(data => {
      const context = detailContext(data, ctx, projectId, undefined);
      const pages = Object.values(data.detail_pages)
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === projectId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(item => detailPageView(item, context));
      return { project_id: projectId, detail_pages: pages, total: pages.length };
    });
    send(200, payload);
  }

  async function getDetailPageRoute(ctx, pageId, send) {
    const payload = await store.read(data => {
      const page = data.detail_pages?.[pageId] ?? null;
      if (!page || page.tenant_id !== ctx.tenantId) return null;
      const context = detailContext(data, ctx, page.project_id, undefined);
      return { detail_page: detailPageView(page, context) };
    });
    if (!payload) throw new ApiError(404, 'NOT_FOUND', '详情页不存在');
    send(200, payload);
  }

  /**
   * 重检：默认按当前最新事实与配置重建。未变化的参数复用上次来源快照，
   * 但六模块、事实值、素材生效、文案版本与平台覆盖每次都全量检查（PDP-02）。
   */
  async function recheckDetailPage(ctx, pageId, req, send) {
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const previous = data.detail_pages?.[pageId] ?? null;
      if (!previous || previous.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '详情页不存在');
      }
      const context = detailContext(data, ctx, previous.project_id, body.spec_version);
      const sections = body.sections === undefined
        ? previous.sections.map(section => ({
          key: section.key,
          params: (section.params ?? []).map(param => ({
            key: param.key, label: param.label, value: param.value, source: param.source,
          })),
        }))
        : normalizeSections(body.sections);
      const page = buildDetailPage({
        tenantId: ctx.tenantId,
        projectId: previous.project_id,
        spec: context.spec,
        truth: context.truth,
        brandKit: context.brandKit,
        assets: context.assets,
        sections,
        copyVersion: body.copy_version ?? previous.copy_version,
        platform: context.project.platform,
        channel: context.channel,
        previousPage: previous,
        at: clock(),
      });
      const sameProject = Object.values(data.detail_pages)
        .filter(item => item.tenant_id === ctx.tenantId && item.project_id === previous.project_id);
      const record = {
        ...page,
        id: newId('dtp'),
        tenant_id: ctx.tenantId,
        project_id: previous.project_id,
        version: sameProject.length + 1,
        previous_page_id: previous.id,
        created_at: now(),
        created_by: ctx.actorId,
      };
      data.detail_pages[record.id] = record;
      return record;
    });
    send(201, {
      detail_page: { ...result, validity: { validity: 'current', reasons: [] } },
    });
  }

  function handleDetailPages(ctx, method, rest, req, send) {
    if (rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return store.read(data => Object.values(data.detail_pages)
        .filter(item => item.tenant_id === ctx.tenantId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at))))
        .then(items => send(200, { tenant_id: ctx.tenantId, detail_pages: items, total: items.length }));
    }
    if (rest.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return getDetailPageRoute(ctx, rest[1], send);
    }
    if (rest.length === 3 && rest[2] === 'recheck') {
      requireMethod(method, ['POST']);
      return recheckDetailPage(ctx, rest[1], req, send);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function createVideoPlanRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    if (body.first_frame !== undefined && (body.first_frame === null || typeof body.first_frame !== 'object')) {
      throw new ApiError(422, 'FIRST_FRAME_INVALID', 'first_frame 必须是对象');
    }
    const result = await jobs.createVideoPlan(ctx, projectId, body);
    send(201, result);
  }

  function handleVideoPlans(ctx, method, rest, req, send) {
    if (rest.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      return jobs.listVideoPlans(ctx).then(result => send(200, result));
    }
    if (rest.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return jobs.getVideoPlan(ctx, rest[1]).then(result => send(200, result));
    }
    if (rest.length === 3 && rest[2] === 'frames') {
      requireMethod(method, ['POST']);
      return readJson(req).then(body => jobs.evaluateVideoPlanFrames(ctx, rest[1], body)).then(result => send(200, result));
    }
    if (rest.length === 3 && rest[2] === 'generate') {
      requireMethod(method, ['POST']);
      return jobs.generateVideo(ctx, rest[1]).then(result => send(200, result));
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function createJointExportRoute(ctx, req, projectId, send) {
    const body = await readJson(req);
    const result = await jobs.createJointExport(ctx, projectId, {
      run_id: body.run_id ?? null,
      scope: body.scope ?? 'partial',
      detail_page_id: body.detail_page_id ?? null,
      video_plan_id: body.video_plan_id ?? null,
    });
    send(201, result);
  }

  // ---------- M11：批量、团队与品牌配方 ----------

  function tenantMembers(data, tenantId) {
    return Object.values(data.members ?? {}).filter(item => item.tenant_id === tenantId);
  }

  /**
   * 权限闸口。零成员的租户把当前操作者视为 owner（引导路径）；
   * 一旦登记过成员，未登记的操作者一律 403，不靠"默认放行"兜底。
   */
  async function requireAction(ctx, action) {
    const resolved = await store.read(data => resolveRole({
      members: tenantMembers(data, ctx.tenantId),
      actorId: ctx.actorId,
    }));
    // 空成员表的 bootstrap 只允许演示模式；真实会话必须存在成员记录
    if (resolved.bootstrap && ctx.mode === 'session') {
      throw new ApiError(403, 'FORBIDDEN', '该账户不是当前工作区成员');
    }
    if (!can(resolved.role, action)) {
      throw new ApiError(403, 'FORBIDDEN', `当前角色${resolved.role ? `（${resolved.role}）` : ''}没有 ${action} 权限`, {
        action, role: resolved.role ?? null,
      });
    }
    // V2-W02：正式会话下叠加三角色矩阵裁决。只收紧、不放宽——demo 身份是测试替身，
    // 不构成正式能力，保留既有四角色语义；未映射的 action 沿用历史判定。
    // 有条件的 mode（submit_review / draft / granted_by_owner / default_no）一律不算允许。
    if (ctx.mode === 'session') {
      const operation = v2OperationForAction(action);
      if (operation) {
        const v2Role = resolveV2Role(resolved.member) ?? normalizeV2Role(resolved.role);
        const decision = decideV2(v2Role, operation);
        if (!decision.allowed) {
          throw new ApiError(403, 'FORBIDDEN', `当前角色（${v2Role ?? '未知'}）不能执行 ${operation}`, {
            action, operation, v2_role: v2Role, mode: decision.mode, reason: decision.reason,
            next_step: decision.reason === 'REQUIRES_REVIEW' ? '提交审核，由管理员发布或采用' : '联系店主确认权限',
          });
        }
      }
    }
    return resolved.role;
  }

  /** V2-W02：显式三角色裁决，用于成员/邀请等粒度与 requireAction 不对应的端点。 */
  async function requireV2Operation(ctx, operation) {
    const resolved = await store.read(data => roleOf(data, ctx));
    const v2Role = resolveV2Role(resolved.member) ?? normalizeV2Role(resolved.role);
    const decision = decideV2(v2Role, operation);
    if (!decision.allowed) {
      throw new ApiError(403, 'FORBIDDEN', `当前角色（${v2Role ?? '未知'}）不能执行 ${operation}`, {
        operation, v2_role: v2Role, mode: decision.mode, reason: decision.reason,
      });
    }
    return { v2Role, decision, resolved };
  }

  function roleOf(data, ctx) {
    return resolveRole({ members: tenantMembers(data, ctx.tenantId), actorId: ctx.actorId });
  }

  function batchItemsOf(data, ctx, batchId) {
    return Object.values(data.batch_items ?? {})
      .filter(item => item.batch_id === batchId && item.tenant_id === ctx.tenantId)
      .sort((left, right) => left.index - right.index);
  }

  function runStateOf(data, item) {
    if (!item.run_id) return null;
    const run = data.runs?.[item.run_id] ?? null;
    if (!run || run.tenant_id !== item.tenant_id) return 'failed';
    if (ACTIVE_STATES.has(run.status)) return 'running';
    if (run.status === 'completed') return 'completed';
    if (run.status === 'cancelled') return 'cancelled';
    return 'failed';
  }

  /** 条目状态：已产生运行的按运行状态回写，未开始的按当前上下文重算阻断。 */
  function itemStatusOf(data, item) {
    const runState = runStateOf(data, item);
    if (runState) return runState;
    if (item.status === 'invalid') return 'invalid';
    return item.status === 'ready' || item.status === 'blocked' ? item.status : 'imported';
  }

  /**
   * 批量状态只反映"是否已开始执行"，不把"预览后就绪"误判成执行中：
   * running 必须真的有在途任务；就绪未开始记为 ready。
   */
  function batchStatusOf(items) {
    const terminal = new Set(['completed', 'failed', 'cancelled', 'blocked', 'invalid']);
    if (items.some(item => item.status === 'running')) return 'running';
    if (items.length > 0 && items.every(item => terminal.has(item.status))) {
      return items.every(item => item.status === 'completed') ? 'completed' : 'partial';
    }
    if (items.some(item => item.status === 'completed' || item.status === 'failed')) return 'partial';
    if (items.some(item => item.status === 'ready')) return 'ready';
    if (items.some(item => item.status === 'blocked' || item.status === 'invalid')) return 'blocked';
    return 'imported';
  }

  /**
   * 逐项评估：事实、素材、冻结配置、报价能力与额度都在这里判定。
   * 任何一项不满足只标记该条目，不影响批内其他条目。
   */
  function evaluateBatchItem(data, ctx, item) {
    if (!item.project_id) {
      return { status: 'invalid', blockers: item.blockers ?? [], quote: null };
    }
    const project = data.projects?.[item.project_id] ?? null;
    if (!project || project.tenant_id !== ctx.tenantId) {
      return { status: 'blocked', blockers: [{ code: 'PROJECT_MISSING', message: '导入的项目已不存在' }], quote: null };
    }
    const blockers = [];
    const assets = Object.values(data.assets ?? {})
      .filter(asset => asset.project_id === project.id && asset.tenant_id === ctx.tenantId);
    const truth = latestTruth(data, project.id);
    const readiness = computeReadiness(project, assets, truth);
    for (const blocker of readiness.blockers ?? []) {
      blockers.push({ code: blocker.code, message: blocker.message });
    }
    const spec = latestSpec(data, project.id);
    if (!spec) blockers.push({ code: 'SPEC_REQUIRED', message: '请先保存该商品的出图设置' });
    if (spec && ((item.template_id && spec.template?.id !== item.template_id)
      || (item.brand_kit_id && spec.brand_kit?.id !== item.brand_kit_id))) {
      blockers.push({ code: 'BATCH_PRESET_NOT_APPLIED', message: '请应用并保存此批次的共用方案' });
    }
    let quote = null;
    if (spec) {
      try {
        quote = quoteFromSpec({ spec, at: clock(), finishedImages: ctx.mode === 'session' });
      } catch (error) {
        blockers.push({ code: 'QUOTE_UNAVAILABLE', message: error?.message ?? '报价不可用' });
      }
    }
    if (blockers.length > 0) return { status: 'blocked', blockers, quote, spec };
    return { status: 'ready', blockers: [], quote, spec };
  }

  function refreshBatch(data, ctx, batch) {
    const items = batchItemsOf(data, ctx, batch.id);
    for (const item of items) {
      const runState = runStateOf(data, item);
      if (runState) {
        item.status = runState;
        continue;
      }
      if (item.status === 'invalid' || item.status === 'running') continue;
      const evaluated = evaluateBatchItem(data, ctx, item);
      item.status = evaluated.status;
      item.blockers = evaluated.blockers;
      item.estimated_credits = evaluated.quote?.estimated_credits ?? 0;
      item.max_credits = evaluated.quote?.max_credits ?? 0;
      item.spec_version = evaluated.spec?.version ?? item.spec_version ?? null;
    }
    batch.items = items;
    batch.summary = batchSummary(items);
    batch.status = batchStatusOf(items);
    batch.updated_at = new Date(clock()).toISOString();
    return items;
  }

  function batchView(data, ctx, batch) {
    const items = batch.items ?? batchItemsOf(data, ctx, batch.id);
    return {
      ...batch,
      items,
      summary: batchSummary(items),
      status: batchStatusOf(items),
      console: summarizeCatalogConsole({ items }),
    };
  }

  function normalizeImportRows({ rows = [], columns = [] } = {}) {
    if (!Array.isArray(rows)) throw new ApiError(422, 'IMPORT_ROWS_INVALID', 'rows 必须是数组');
    if (rows.length > 0 && Array.isArray(rows[0]) && Array.isArray(columns) && columns.length > 0) {
      return rows.map(cells => Object.fromEntries(columns.map((column, index) => [column, cells[index] ?? ''])));
    }
    return rows;
  }

  async function createBatchRoute(ctx, req, send) {
    await requireAction(ctx, 'batch:create');
    const body = await readJson(req);
    const rows = normalizeImportRows({ rows: body.rows, columns: body.columns });
    const projectIds = Array.isArray(body.project_ids) ? [...new Set(body.project_ids.map(String))] : [];
    if (projectIds.length && projectIds.length + rows.length > 200) {
      throw new ApiError(422, 'IMPORT_ROW_LIMIT', '一个批次最多包含 200 个商品');
    }
    const created = await store.mutate(data => {
      const existingSkus = Object.values(data.projects ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .map(item => item.sku);
      const brandKitIds = Object.values(data.brand_kits ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .map(item => item.id);
      const templateId = String(body.template_id ?? '');
      const brandKitId = String(body.brand_kit_id ?? '');
      if ((templateId && !listTemplates().some(item => item.id === templateId)) || (brandKitId && !brandKitIds.includes(brandKitId))) {
        throw new ApiError(422, 'BATCH_PRESET_INVALID', '所选的共用图种方案或品牌风格已不可用');
      }
      const selectedProjects = projectIds.map(id => {
        const project = data.projects?.[id];
        if (!project || project.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '所选商品已不可用');
        return project;
      });
      let preview;
      try {
        preview = previewImportRows({
          rows, columns: body.columns, mapping: body.mapping, existingSkus,
          templateIds: listTemplates().map(item => item.id), brandKitIds,
        });
      } catch (error) {
        throw new ApiError(422, 'IMPORT_INVALID', error?.message ?? '导入数据无效');
      }
      if (!preview.ok && preview.rows.length === 0 && (!selectedProjects.length || rows.length)) {
        throw new ApiError(422, 'IMPORT_MAPPING_INVALID', preview.issues[0]?.message ?? '导入字段映射无效', {
          issues: preview.issues,
        });
      }
      const timestamp = now();
      const batchId = newId('bat');
      const items = [];
      const selectedRows = selectedProjects.map((project, index) => ({
        ...project, index: preview.rows.length + index, valid: true, facts: [], warnings: [], existingId: project.id,
      }));
      for (const row of [...preview.rows, ...selectedRows]) {
        const item = {
          id: newId('bit'),
          tenant_id: ctx.tenantId,
          batch_id: batchId,
          index: row.index,
          sku: row.sku,
          name: row.name,
          category: row.category,
          platform: row.platform,
          template_id: templateId || row.template_id || null,
          brand_kit_id: brandKitId || row.brand_kit_id || null,
          facts: row.facts,
          status: row.valid ? 'imported' : 'invalid',
          project_id: null,
          run_id: null,
          quote_id: null,
          spec_version: null,
          blockers: row.valid ? [] : row.errors,
          warnings: row.warnings,
          estimated_credits: 0,
          max_credits: 0,
          last_error: null,
          created_at: timestamp,
        };
        if (row.existingId) {
          item.project_id = row.existingId;
        } else if (row.valid) {
          const duplicate = Object.values(data.projects ?? {}).find(existing =>
            existing.tenant_id === ctx.tenantId && existing.sku.toLowerCase() === row.sku.toLowerCase());
          if (duplicate) {
            item.status = 'invalid';
            item.blockers = [{ code: 'IMPORT_SKU_EXISTS', message: `SKU ${row.sku} 已存在` }];
          } else {
            const project = {
              id: newId('prj'),
              tenant_id: ctx.tenantId,
              name: row.name,
              sku: row.sku,
              category: row.category,
              platform: row.platform ?? '',
              status: 'drafting',
              truth_head_version: 0,
              spec_head_version: 0,
              confirmation_status: null,
              created_at: timestamp,
              updated_at: timestamp,
              created_by: ctx.actorId,
              batch_id: batchId,
            };
            data.projects[project.id] = project;
            item.project_id = project.id;
          }
        }
        data.batch_items[item.id] = item;
        items.push(item);
      }
      const batch = {
        id: batchId,
        schema_version: 1,
        tenant_id: ctx.tenantId,
        name: String(body.name ?? '').trim() || `批量导入 ${timestamp.slice(0, 10)}`,
        status: batchStatusOf(items),
        columns: Array.isArray(body.columns) ? body.columns : [],
        mapping: preview.mapping,
        items,
        summary: batchSummary(items),
        budget: {
          confirmed: false,
          confirmed_by: null,
          confirmed_at: null,
          estimated_credits: 0,
          max_credits: 0,
        },
        export_ids: [],
        created_by: ctx.actorId,
        created_at: timestamp,
        updated_at: timestamp,
      };
      data.batches[batch.id] = batch;
      return { batch, issues: preview.issues, summary: preview.summary };
    });
    send(201, {
      batch: batchView(await store.read(data => data), ctx, created.batch),
      import_issues: created.issues,
      import_summary: created.summary,
    });
  }

  async function listBatchesRoute(ctx, send) {
    await requireAction(ctx, 'batch:read');
    const payload = await store.read(data => {
      const batches = Object.values(data.batches ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(item => {
          const items = batchItemsOf(data, ctx, item.id).map(item2 => ({ ...item2, status: itemStatusOf(data, item2) }));
          return batchView(data, ctx, { ...item, items });
        });
      return { tenant_id: ctx.tenantId, batches, total: batches.length };
    });
    send(200, payload);
  }

  async function getBatchRoute(ctx, batchId, send) {
    await requireAction(ctx, 'batch:read');
    const payload = await store.read(data => {
      const batch = data.batches?.[batchId] ?? null;
      if (!batch || batch.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '批量任务不存在');
      const items = batchItemsOf(data, ctx, batch.id).map(item => ({ ...item, status: itemStatusOf(data, item) }));
      return { batch: batchView(data, ctx, { ...batch, items }) };
    });
    send(200, payload);
  }

  async function previewBatchRoute(ctx, batchId, send) {
    await requireAction(ctx, 'batch:preview');
    const payload = await store.mutate(data => {
      const batch = data.batches?.[batchId] ?? null;
      if (!batch || batch.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '批量任务不存在');
      if (batch.status === 'running') throw new ApiError(409, 'BATCH_RUNNING', '批量正在执行，不能重复预览');
      const items = refreshBatch(data, ctx, batch);
      const balance = balanceOf(data, ctx.tenantId, { initialCredits });
      const plan = planBatch({
        items: items.map(item => ({
          item_id: item.id, sku: item.sku, status: item.status, blockers: item.blockers,
          estimated_credits: item.estimated_credits, max_credits: item.max_credits,
        })),
        availableCredits: balance.available,
        // 预览回答"确认预算后能否开始"，因此这里按已确认计算，并单独标出是否仍需确认
        confirmed: true,
      });
      batch.preview = {
        at: new Date(clock()).toISOString(),
        estimated_credits: plan.estimated_credits,
        max_credits: plan.max_credits,
        can_start: plan.can_start,
        budget_confirmed: batch.budget?.confirmed === true,
        requires_budget_confirmation: batch.budget?.confirmed !== true,
        reasons: plan.reasons,
      };
      return {
        batch: batchView(data, ctx, batch),
        preview: {
          ...plan,
          budget_confirmed: batch.preview.budget_confirmed,
          requires_budget_confirmation: batch.preview.requires_budget_confirmation,
        },
        balance,
      };
    });
    send(200, payload);
  }

  async function startBatchRoute(ctx, req, batchId, send) {
    await requireAction(ctx, 'batch:start');
    const body = await readJson(req).catch(() => ({}));
    if (body.confirm_budget !== true) {
      throw new ApiError(422, 'BATCH_BUDGET_UNCONFIRMED', '开始批量前必须显式确认预算（confirm_budget: true）');
    }
    const prepared = await store.mutate(data => {
      const batch = data.batches?.[batchId] ?? null;
      if (!batch || batch.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '批量任务不存在');
      if (batch.status === 'running') throw new ApiError(409, 'BATCH_RUNNING', '批量正在执行，不能重复开始');
      const items = refreshBatch(data, ctx, batch);
      const balance = balanceOf(data, ctx.tenantId, { initialCredits });
      const plan = planBatch({
        items: items.map(item => ({
          item_id: item.id, sku: item.sku, status: item.status, blockers: item.blockers,
          estimated_credits: item.estimated_credits, max_credits: item.max_credits,
        })),
        availableCredits: balance.available,
        confirmed: true,
      });
      if (!plan.can_start) {
        throw new ApiError(409, 'BATCH_NOT_STARTABLE', plan.reasons[0]?.message ?? '批量暂不可开始', {
          reasons: plan.reasons,
        });
      }
      const readyIds = items.filter(item => item.status === 'ready').map(item => item.id).sort();
      if (body.expected_max_credits !== undefined && (body.expected_max_credits !== plan.max_credits
        || JSON.stringify(readyIds) !== JSON.stringify(Array.isArray(body.expected_item_ids) ? [...body.expected_item_ids].sort() : null))) {
        throw new ApiError(409, 'BATCH_PREVIEW_CHANGED', '可制作商品或费用已变化，请重新检查并确认');
      }
      batch.budget = {
        confirmed: true,
        confirmed_by: ctx.actorId,
        confirmed_at: new Date(clock()).toISOString(),
        estimated_credits: plan.estimated_credits,
        max_credits: plan.max_credits,
      };
      batch.status = 'running';
      batch.updated_at = new Date(clock()).toISOString();
      const ready = items.filter(item => item.status === 'ready');
      batch.items = items;
      return {
        batchId: batch.id,
        ready: ready.map(item => ({ itemId: item.id, projectId: item.project_id, sku: item.sku })),
      };
    });

    const failures = [];
    for (const entry of prepared.ready) {
      try {
        const context = await store.read(data => {
          const project = data.projects?.[entry.projectId] ?? null;
          if (!project || project.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
          const spec = latestSpec(data, project.id);
          if (!spec) throw new ApiError(409, 'SPEC_REQUIRED', '缺少冻结配置');
          return { project, spec };
        });
        const quote = await store.mutate(data => {
          const record = { ...quoteFromSpec({ spec: context.spec, at: clock(), finishedImages: ctx.mode === 'session' }), tenant_id: ctx.tenantId, project_id: context.project.id };
          data.quotes[record.quote_id] = record;
          return record;
        });
        const runId = newId('run');
        await jobs.createRun({
          ctx,
          run: { id: runId, created_at: new Date(clock()).toISOString() },
          project: context.project,
          spec: context.spec,
          quote,
          idempotencyKey: `batch:${prepared.batchId}:${entry.itemId}`,
          scenario: 'success',
          fingerprint: fingerprintOf({
            batch_id: prepared.batchId, item_id: entry.itemId,
            project_id: context.project.id, spec_version: context.spec.version, quote_id: quote.quote_id,
          }),
        });
        await store.mutate(data => {
          const item = data.batch_items?.[entry.itemId] ?? null;
          if (!item || item.tenant_id !== ctx.tenantId) return;
          item.run_id = runId;
          item.quote_id = quote.quote_id;
          item.status = 'running';
          item.spec_version = context.spec.version;
          item.blockers = [];
          item.last_error = null;
          item.updated_at = new Date(clock()).toISOString();
        });
      } catch (error) {
        failures.push({ item_id: entry.itemId, sku: entry.sku, code: error?.code ?? 'INTERNAL_ERROR', message: error?.message ?? '未知错误' });
        await store.mutate(data => {
          const item = data.batch_items?.[entry.itemId] ?? null;
          if (!item || item.tenant_id !== ctx.tenantId) return;
          item.status = 'failed';
          item.last_error = { code: error?.code ?? 'INTERNAL_ERROR', message: error?.message ?? '未知错误' };
          item.updated_at = new Date(clock()).toISOString();
        });
      }
    }

    const view = await store.read(data => {
      const batch = data.batches?.[batchId] ?? null;
      if (!batch || batch.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '批量任务不存在');
      const items = batchItemsOf(data, ctx, batch.id).map(item => ({ ...item, status: itemStatusOf(data, item) }));
      batch.items = items;
      batch.summary = batchSummary(items);
      return batchView(data, ctx, batch);
    });
    send(201, { batch: view, started: prepared.ready.length - failures.length, failures });
  }

  async function batchExportRoute(ctx, batchId, req, send) {
    await requireAction(ctx, 'batch:export');
    const body = await readJson(req).catch(() => ({}));
    const scope = body.scope ?? 'partial';
    const result = await jobs.createBatchExport(ctx, batchId, { scope });
    send(201, result);
  }

  async function listMembersRoute(ctx, send) {
    const payload = await store.read(data => {
      const resolved = roleOf(data, ctx);
      if (!resolved.role) throw new ApiError(403, 'FORBIDDEN', '当前操作者不是该租户成员');
      return {
        tenant_id: ctx.tenantId,
        role: resolved.role,
        bootstrap: resolved.bootstrap === true,
        permissions: describePermissions(resolved.role).permissions,
        members: tenantMembers(data, ctx.tenantId)
          .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))
          .map(item => ({ actor_id: item.actor_id, role: item.role, created_at: item.created_at })),
      };
    });
    send(200, payload);
  }

  async function upsertMemberRoute(ctx, req, send) {
    const actorRole = await requireAction(ctx, 'member:manage');
    const body = await readJson(req);
    const targetActorId = String(body.actor_id ?? '').trim();
    if (!targetActorId) throw new ApiError(422, 'MEMBER_ACTOR_REQUIRED', '需要提供 actor_id');
    const role = String(body.role ?? '').trim();
    // V2-W02：正式会话下成员标识必须是真实 account_id，杜绝自由串伪造身份。
    // demo 身份是测试替身，保留历史引导行为（m11/m12/r12 依赖）。
    if (ctx.mode === 'session') {
      const principalCheck = await store.read(data => checkAccountPrincipal(data, targetActorId));
      if (!principalCheck.ok) throw v2Fail(principalCheck.code, '成员必须绑定已注册账户，请通过邀请流程添加');
    }
    const result = await store.mutate(data => {
      // 首次登记成员时，把当前操作者固化为 owner：否则引导期一加人就没人能管理租户。
      // V2-W02：该兜底只对 demo 引导路径开放；session 模式注册时已写入 owner member，
      // 空成员表属于异常数据，不能再凭空固化 owner（盘点坑 1）。
      if (ctx.mode === 'demo' && tenantMembers(data, ctx.tenantId).length === 0 && actorRole === 'owner') {
        const bootstrap = {
          id: newId('mbr'),
          tenant_id: ctx.tenantId,
          actor_id: ctx.actorId,
          role: 'owner',
          created_by: ctx.actorId,
          created_at: now(),
          updated_at: now(),
        };
        data.members[bootstrap.id] = bootstrap;
      }
      const members = tenantMembers(data, ctx.tenantId);
      const plan = planMemberChange({ members, targetActorId, nextRole: role, actorRole });
      if (!plan.ok) throw new ApiError(409, plan.code, plan.message);
      const existing = members.find(item => item.actor_id === targetActorId) ?? null;
      if (existing) {
        existing.role = role;
        existing.updated_at = new Date(clock()).toISOString();
        return { member: existing, action: 'update' };
      }
      const record = {
        id: newId('mbr'),
        tenant_id: ctx.tenantId,
        actor_id: targetActorId,
        role,
        created_by: ctx.actorId,
        created_at: new Date(clock()).toISOString(),
        updated_at: new Date(clock()).toISOString(),
      };
      data.members[record.id] = record;
      return { member: record, action: 'add' };
    });
    send(201, { member: { actor_id: result.member.actor_id, role: result.member.role }, action: result.action });
  }

  async function removeMemberRoute(ctx, actorId, send) {
    const actorRole = await requireAction(ctx, 'member:manage');
    const result = await store.mutate(data => {
      const members = tenantMembers(data, ctx.tenantId);
      const plan = planMemberChange({ members, targetActorId: actorId, nextRole: null, actorRole });
      if (!plan.ok) throw new ApiError(409, plan.code, plan.message);
      const existing = members.find(item => item.actor_id === actorId);
      delete data.members[existing.id];
      // V2-W02 / T16：移除成员即时撤销其在该空间的会话；店铺资产与任务一律保留。
      const revokedSessions = ctx.mode === 'session'
        ? revokeSessionsForMember(data, ctx.tenantId, actorId, new Date(clock())) : 0;
      return { removed: actorId, revoked_sessions: revokedSessions, assets_retained: true };
    });
    send(200, result);
  }

  // ---------- V2-W02：空间、邀请与成员（正式能力只在 session 模式开放） ----------

  /** 用错误码注册表得到 HTTP 状态与可执行下一步，避免各处硬编码。 */
  function v2Fail(code, message, details) {
    const meta = lookupErrorCode(code);
    return new ApiError(meta.status, code, message ?? meta.action, details);
  }

  function requireSession(ctx) {
    if (ctx.mode !== 'session' || !principalOf(ctx)) {
      throw new ApiError(401, 'UNAUTHENTICATED', '邀请与成员管理需要登录账户，演示身份不可操作');
    }
    return principalOf(ctx);
  }

  async function v2WorkspaceState(ctx) {
    return store.read(data => {
      const tenant = data.tenants?.[ctx.tenantId] ?? null;
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === ctx.actorId) ?? null;
      return {
        tenant,
        workspaceType: workspaceTypeOf(tenant),
        members,
        me,
        v2Role: resolveV2Role(me) ?? normalizeV2Role(roleOf(data, ctx).role),
      };
    });
  }

  async function workspaceRoute(ctx, send) {
    const state = await v2WorkspaceState(ctx);
    send(200, {
      tenant_id: ctx.tenantId,
      workspace_type: state.workspaceType,
      v2_role: state.v2Role,
      principal: principalOf(ctx),
      member_count: state.members.length,
      invitation_open: state.workspaceType === 'shop',
      mode: ctx.mode,
    });
  }

  /**
   * 个人空间 → 店铺空间。会开放成员邀请，属于权限边界变化：
   * 只有店主可执行，且必须显式二次确认；旧数据缺 workspace_type 时拒绝，不补造历史归属。
   */
  async function upgradeWorkspaceRoute(ctx, req, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'dissolve_and_delete');
    const body = await readJson(req);
    if (body.confirm !== true) throw v2Fail('WORKSPACE_NOT_SHOP', '升级为店铺空间需要显式确认');
    const result = await store.mutate(data => {
      const tenant = data.tenants?.[ctx.tenantId] ?? null;
      const current = workspaceTypeOf(tenant);
      if (current === 'shop') return { workspace_type: 'shop', changed: false };
      if (current !== 'personal') throw v2Fail('WORKSPACE_TYPE_UNKNOWN', '该空间缺少可确认的空间类型，需先完成存量归属核对');
      tenant.workspace_type = 'shop';
      tenant.updated_at = new Date(clock()).toISOString();
      return { workspace_type: 'shop', changed: true };
    });
    send(200, { tenant_id: ctx.tenantId, ...result });
  }

  async function listInvitationsRoute(ctx, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'invite_remove_editor');
    const rows = await store.read(data => Object.values(data.invitations ?? {})
      .filter(item => item.tenant_id === ctx.tenantId)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map(item => invitationView(item, new Date(clock()))));
    send(200, { invitations: rows });
  }

  async function createInvitationRoute(ctx, req, send) {
    const principal = requireSession(ctx);
    const state = await v2WorkspaceState(ctx);
    const body = await readJson(req);
    const targetRole = String(body.target_role ?? '').trim();
    // 过期策略以服务端配置为准，客户端只能在配置上限内缩短。
    const requestedTtl = Number(body.ttl_ms ?? invitationTtlMs);
    const ttlMs = Math.min(Math.max(Number.isInteger(requestedTtl) ? requestedTtl : invitationTtlMs, INVITATION_MIN_TTL_MS), invitationTtlMs);
    const checked = validateInvitationCreate({
      workspaceType: state.workspaceType, actorV2Role: state.v2Role,
      targetRole, targetEmail: body.target_email, ttlMs,
    });
    if (!checked.ok) throw v2Fail(checked.code, checked.message, checked.decision ?? undefined);
    const created = await store.mutate(data => {
      // 事务内重新裁决，防止创建过程中店主被撤权或空间被改回个人空间。
      const tenant = data.tenants?.[ctx.tenantId] ?? null;
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === principal) ?? null;
      const rechecked = validateInvitationCreate({
        workspaceType: workspaceTypeOf(tenant),
        actorV2Role: resolveV2Role(me) ?? normalizeV2Role(me?.role),
        targetRole, targetEmail: body.target_email, ttlMs,
      });
      if (!rechecked.ok) throw v2Fail(rechecked.code, rechecked.message);
      if (!data.invitations) data.invitations = {};
      const { record, token } = makeInvitation({
        tenantId: ctx.tenantId, workspaceType: 'shop',
        targetEmail: rechecked.target_email, targetRole,
        invitedBy: principal, at: clock(), ttlMs,
      });
      data.invitations[record.id] = record;
      return { record, token };
    });
    // 明文凭证只在创建响应中出现一次；列表/详情永远不返回。
    send(201, {
      invitation: invitationView(created.record, new Date(clock())),
      token: created.token,
      target_role: targetRole,
      note: '凭证仅本次返回，请通过受邀人本人账户接受；店铺资产与任务归属不变。',
    });
  }

  async function revokeInvitationRoute(ctx, invitationId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'invite_remove_editor');
    const result = await store.mutate(data => {
      const invitation = data.invitations?.[invitationId] ?? null;
      if (!invitation || invitation.tenant_id !== ctx.tenantId) {
        throw v2Fail('INVITATION_NOT_FOUND', '邀请不存在');
      }
      const status = invitationStatus(invitation, new Date(clock()));
      if (status === 'accepted') throw v2Fail('INVITATION_CLAIMED', '邀请已被接受，不能撤销');
      if (status === 'revoked') return { id: invitationId, status: 'revoked', changed: false };
      invitation.status = 'revoked';
      invitation.revoked_at = new Date(clock()).toISOString();
      invitation.revoked_by = principalOf(ctx);
      return { id: invitationId, status: 'revoked', changed: true };
    });
    send(200, result);
  }

  /**
   * 接受邀请：前置路由，受邀者按定义还不是该空间成员。
   * 自备会话 → 账户 → 同源 → CSRF 校验，凭证与身份绑定后才在事务内跨空间写入成员，
   * 不自动切换会话所属空间（避免静默跨空间入店）。
   */
  async function acceptInvitationRoute(req, invitationId, send) {
    const cookies = parseCookies(req.headers.cookie);
    const sessionToken = cookies[SESSION_COOKIE];
    const session = sessionToken
      ? await store.read(data => findSession(data, sessionToken, new Date(clock())))
      : null;
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录后再接受邀请');
    const account = await store.read(data => data.accounts?.[session.account_id] ?? null);
    if (!account || account.status !== 'active') {
      throw new ApiError(401, 'ACCOUNT_DISABLED', '账户不可用，请重新登录');
    }
    assertSameOrigin(req);
    assertCsrf(req, { mode: 'session', csrf: session.csrf_token });
    const body = await readJson(req);
    const credential = typeof body.token === 'string' ? body.token : '';
    const result = await store.mutate(data => {
      const invitation = data.invitations?.[invitationId] ?? null;
      if (!invitation) throw v2Fail('INVITATION_NOT_FOUND', '邀请不存在或已失效');
      const tenant = data.tenants?.[invitation.tenant_id] ?? null;
      const members = tenantMembers(data, invitation.tenant_id);
      const inviter = members.find(item => item.actor_id === invitation.invited_by) ?? null;
      const plan = planInvitationAccept({
        invitation, account, token: credential,
        inviterV2Role: resolveV2Role(inviter),
        members, workspaceType: workspaceTypeOf(tenant),
        at: new Date(clock()),
      });
      if (!plan.ok) throw v2Fail(plan.code, undefined, plan.cause ? { cause: plan.cause } : undefined);
      if (plan.idempotent) {
        return { tenant_id: invitation.tenant_id, member_id: plan.member_id, idempotent: true, accepted_by: account.id };
      }
      data.members[plan.member.id] = plan.member;
      const current = data.invitations[invitation.id];
      current.status = 'accepted';
      current.accepted_by = account.id;
      current.accepted_at = new Date(clock()).toISOString();
      current.member_id = plan.member.id;
      return {
        tenant_id: invitation.tenant_id, member_id: plan.member.id,
        idempotent: false, accepted_by: account.id,
        role: plan.member.v2_role,
        session_switched: false,
        note: '已加入该空间；当前会话仍属于原空间，请显式切换空间后使用店铺资产。',
      };
    });
    send(200, result);
  }

  async function listV2MembersRoute(ctx, send) {
    requireSession(ctx);
    const rows = await store.read(data => tenantMembers(data, ctx.tenantId)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .map(item => ({
        actor_id: item.actor_id,
        account_id: item.account_id ?? null,
        role: item.role,
        v2_role: resolveV2Role(item) ?? 'legacy_unresolved',
        source: item.invitation_id ? 'invitation' : (item.v2_role ? 'v2' : 'legacy'),
        created_at: item.created_at,
      })));
    send(200, { tenant_id: ctx.tenantId, members: rows });
  }

  /** V2 成员变更：目标必须是真实 account_id；按目标角色选择三角色裁决。 */
  async function upsertV2MemberRoute(ctx, req, send) {
    const principal = requireSession(ctx);
    const state = await v2WorkspaceState(ctx);
    const body = await readJson(req);
    const targetActorId = String(body.account_id ?? body.actor_id ?? '').trim();
    const nextV2Role = String(body.role ?? '').trim();
    const result = await store.mutate(data => {
      const principalCheck = checkAccountPrincipal(data, targetActorId);
      if (!principalCheck.ok) throw v2Fail(principalCheck.code, '成员必须绑定已注册账户');
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === principal) ?? null;
      const plan = planV2MemberChange({
        members, actorV2Role: resolveV2Role(me) ?? normalizeV2Role(me?.role),
        actorAccountId: principal, targetActorId, nextV2Role, at: new Date(clock()),
      });
      if (!plan.ok) throw v2Fail(plan.code, plan.message, plan.decision ?? undefined);
      const existing = members.find(item => item.actor_id === targetActorId) ?? null;
      if (existing) {
        existing.role = plan.role;
        existing.v2_role = plan.v2_role;
        existing.updated_at = plan.updated_at;
        return { action: 'update', member_id: existing.id, actor_id: targetActorId, role: plan.v2_role };
      }
      data.members[plan.member_id] = {
        id: plan.member_id, tenant_id: ctx.tenantId,
        actor_id: targetActorId, account_id: targetActorId,
        role: plan.role, v2_role: plan.v2_role,
        created_by: principal, created_at: plan.updated_at, updated_at: plan.updated_at,
      };
      return { action: 'add', member_id: plan.member_id, actor_id: targetActorId, role: plan.v2_role };
    });
    send(201, result);
  }

  /** V2 撤权：删除成员关系 + 即时撤销该账户在该空间的全部会话；店铺资产与任务保留。 */
  async function removeV2MemberRoute(ctx, actorId, send) {
    const principal = requireSession(ctx);
    const result = await store.mutate(data => {
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === principal) ?? null;
      const plan = planV2MemberChange({
        members, actorV2Role: resolveV2Role(me) ?? normalizeV2Role(me?.role),
        actorAccountId: principal, targetActorId: actorId, nextV2Role: null, at: new Date(clock()),
      });
      if (!plan.ok) throw v2Fail(plan.code, plan.message, plan.decision ?? undefined);
      const target = members.find(item => item.actor_id === actorId);
      if (!target) throw v2Fail('MEMBER_ROLE_INVALID', '成员不存在');
      delete data.members[target.id];
      const revokedSessions = revokeSessionsForMember(data, ctx.tenantId, actorId, new Date(clock()));
      return { removed: actorId, revoked_sessions: revokedSessions, assets_retained: true };
    });
    send(200, result);
  }

  // ---------- V2-W14 / W02-R2：店主转让完整流程 ----------
  // PRD R02「至少一名店主，转让需目标接受成功后再撤旧店主权限」。
  // 发起/查询/撤销走统一主链；接受/拒绝在 dispatch 顶部前置（目标会话可能仍在个人空间）。

  /** 店主发起转让：只有店铺空间店主可发起；目标必须是本空间既有 admin/editor 成员。 */
  async function startOwnerTransferRoute(ctx, req, send) {
    const principal = requireSession(ctx);
    await requireV2Operation(ctx, 'manage_admins_transfer');
    const body = await readJson(req);
    const targetAccountId = String(body.target_account_id ?? body.account_id ?? '').trim();
    const requestedTtl = Number(body.ttl_ms ?? OWNER_TRANSFER_DEFAULT_TTL_MS);
    const ttlMs = Math.min(
      Math.max(Number.isInteger(requestedTtl) ? requestedTtl : OWNER_TRANSFER_DEFAULT_TTL_MS, OWNER_TRANSFER_MIN_TTL_MS),
      OWNER_TRANSFER_DEFAULT_TTL_MS,
    );
    const created = await store.mutate(data => {
      const tenant = data.tenants?.[ctx.tenantId] ?? null;
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === principal) ?? null;
      const now = new Date(clock());
      const pending = Object.values(data.owner_transfers ?? {}).find(item =>
        item.tenant_id === ctx.tenantId && ownerTransferStatus(item, now) === 'pending') ?? null;
      const plan = planOwnerTransferStart({
        workspaceType: workspaceTypeOf(tenant),
        actorV2Role: resolveV2Role(me) ?? normalizeV2Role(me?.role),
        actorAccountId: principal, targetAccountId,
        members, pendingTransfer: pending, at: now,
      });
      if (!plan.ok) throw v2Fail(plan.code, plan.message, plan.decision ?? undefined);
      if (!data.owner_transfers) data.owner_transfers = {};
      const { record, token } = makeOwnerTransfer({
        tenantId: ctx.tenantId, fromAccount: principal, toAccount: targetAccountId,
        at: clock(), ttlMs,
      });
      data.owner_transfers[record.id] = record;
      return { record, token };
    });
    // 明文凭证只在创建响应中出现一次；查询/视图永远不返回。
    send(201, {
      transfer: ownerTransferView(created.record, new Date(clock())),
      token: created.token,
      note: '凭证仅本次返回；目标账户本人登录后凭此凭证接受，接受前原店主权限不变。',
    });
  }

  async function listOwnerTransferRoute(ctx, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'manage_admins_transfer');
    const rows = await store.read(data => Object.values(data.owner_transfers ?? {})
      .filter(item => item.tenant_id === ctx.tenantId)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map(item => ownerTransferView(item, new Date(clock()))));
    send(200, { tenant_id: ctx.tenantId, transfers: rows });
  }

  /** 发起转让的店主撤销该转让；已接受/已拒绝不可撤销，重复撤销幂等。 */
  async function revokeOwnerTransferRoute(ctx, transferId, send) {
    const principal = requireSession(ctx);
    const result = await store.mutate(data => {
      const transfer = data.owner_transfers?.[transferId] ?? null;
      if (!transfer || transfer.tenant_id !== ctx.tenantId) {
        throw v2Fail('TRANSFER_NOT_FOUND', '转让不存在');
      }
      const members = tenantMembers(data, ctx.tenantId);
      const me = members.find(item => item.actor_id === principal) ?? null;
      const plan = planOwnerTransferRevoke({
        transfer, actorV2Role: resolveV2Role(me) ?? normalizeV2Role(me?.role),
        actorAccountId: principal, at: new Date(clock()),
      });
      if (!plan.ok) throw v2Fail(plan.code, plan.message, plan.decision ?? undefined);
      if (!plan.idempotent) {
        transfer.status = 'revoked';
        transfer.revoked_at = plan.at;
        if (!Array.isArray(transfer.history)) transfer.history = [];
        transfer.history.push({ event: 'revoked', at: plan.at, by: principal });
      }
      return { transfer: ownerTransferView(transfer, new Date(clock())), idempotent: plan.idempotent };
    });
    send(200, result);
  }

  /**
   * 接受 / 拒绝转让。前置路由：目标账户的会话可能仍属于其个人空间，故按转让记录的 tenant 定位，
   * 自备 findSession + account + assertSameOrigin + assertCsrf（对称 acceptInvitationRoute，D13）。
   * 接受在同一 store.mutate 内原子完成「目标升店主 + 原店主降管理员 + 状态与 append-only history」。
   */
  async function ownerTransferDecisionRoute(req, transferId, action, send) {
    const cookies = parseCookies(req.headers.cookie);
    const sessionToken = cookies[SESSION_COOKIE];
    const session = sessionToken
      ? await store.read(data => findSession(data, sessionToken, new Date(clock())))
      : null;
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录后再处理店主转让');
    const account = await store.read(data => data.accounts?.[session.account_id] ?? null);
    if (!account || account.status !== 'active') {
      throw new ApiError(401, 'ACCOUNT_DISABLED', '账户不可用，请重新登录');
    }
    assertSameOrigin(req);
    assertCsrf(req, { mode: 'session', csrf: session.csrf_token });
    const body = await readJson(req);
    const credential = typeof body.token === 'string' ? body.token : '';
    const result = await store.mutate(data => {
      const transfer = data.owner_transfers?.[transferId] ?? null;
      if (!transfer) throw v2Fail('TRANSFER_NOT_FOUND', '转让不存在或已失效');
      const members = tenantMembers(data, transfer.tenant_id);
      const now = new Date(clock());
      if (action === 'accept') {
        const plan = planOwnerTransferAccept({ transfer, account, token: credential, members, at: now });
        if (!plan.ok) throw v2Fail(plan.code, plan.message);
        if (plan.idempotent) {
          return {
            tenant_id: transfer.tenant_id,
            transfer: ownerTransferView(transfer, new Date(clock())),
            idempotent: true,
            previous_owner_role: transfer.demoted_role ?? OWNER_TRANSFER_DEMOTED_ROLE,
          };
        }
        const from = members.find(item => item.id === plan.from_member_id) ?? null;
        const target = members.find(item => item.id === plan.target_member_id) ?? null;
        if (!from || !target) throw v2Fail('TRANSFER_STALE', '成员关系已变化，请重新发起转让');
        // 目标升店主、原店主降管理员：保持「至少一名店主」，不删除成员、不迁移店铺资产。
        target.v2_role = 'shop_owner';
        target.role = V2_ROLE_TO_LEGACY.shop_owner;
        target.updated_at = plan.at;
        from.v2_role = OWNER_TRANSFER_DEMOTED_ROLE;
        from.role = V2_ROLE_TO_LEGACY[OWNER_TRANSFER_DEMOTED_ROLE] ?? 'reviewer';
        from.updated_at = plan.at;
        transfer.status = 'accepted';
        transfer.accepted_at = plan.at;
        if (!Array.isArray(transfer.history)) transfer.history = [];
        transfer.history.push({ event: 'accepted', at: plan.at, by: transfer.to_account });
        const owners = tenantMembers(data, transfer.tenant_id).filter(item => resolveV2Role(item) === 'shop_owner');
        return {
          tenant_id: transfer.tenant_id,
          transfer: ownerTransferView(transfer, new Date(clock())),
          idempotent: false,
          new_owner: transfer.to_account,
          previous_owner_role: OWNER_TRANSFER_DEMOTED_ROLE,
          owner_count: owners.length,
          note: '已转让店主：目标成为店主，原店主降为管理员，其店主专属权限即时失效；店铺资产与任务归属不变。',
        };
      }
      const plan = planOwnerTransferReject({ transfer, account, at: now });
      if (!plan.ok) throw v2Fail(plan.code, plan.message);
      if (!plan.idempotent) {
        transfer.status = 'rejected';
        transfer.rejected_at = plan.at;
        if (!Array.isArray(transfer.history)) transfer.history = [];
        transfer.history.push({ event: 'rejected', at: plan.at, by: transfer.to_account });
      }
      return {
        tenant_id: transfer.tenant_id,
        transfer: ownerTransferView(transfer, new Date(clock())),
        idempotent: plan.idempotent,
      };
    });
    send(200, result);
  }

  // ---------- V2-W03：SPU/SKU 商品档案、四态变更单、发布与恢复 ----------
  // 所有记录只增不改；legacy truth_versions / sku_profiles / specs / image_dependencies
  // 完全不写入，历史任务依据不受 V2 发布影响（见 DECISIONS.md D16）。

  // 注意：createApi 在后段 return 后仍有函数声明（hoist 生效），但 const 不会初始化。
  // 因此这里必须用函数声明，不能用 const 箭头函数，否则运行时落入 TDZ。
  function catalogAt() {
    return new Date(clock()).toISOString();
  }

  function requireCatalogProject(data, ctx, projectId) {
    const project = data.projects?.[projectId] ?? null;
    if (!project || project.tenant_id !== ctx.tenantId) {
      throw v2Fail('PROJECT_NOT_FOUND', '商品项目不存在');
    }
    return project;
  }

  function catalogRows(data, table, ctx, projectId) {
    return Object.values(data[table] ?? {}).filter(row =>
      row.tenant_id === ctx.tenantId && (!projectId || row.project_id === projectId));
  }

  function catalogSpuVersions(data, ctx, projectId) {
    return catalogRows(data, 'spu_versions', ctx, projectId).sort((a, b) => a.version - b.version);
  }

  function catalogHead(data, ctx, projectId) {
    return catalogSpuVersions(data, ctx, projectId).at(-1) ?? null;
  }

  /** 每个 sku_code 取最新覆盖版本（大小写不敏感归一）。 */
  function catalogSkuHeads(data, ctx, projectId) {
    const map = new Map();
    for (const row of catalogRows(data, 'sku_overrides', ctx, projectId)) {
      const key = skuCodeKey(row.sku_code);
      const current = map.get(key);
      if (!current || row.version > current.version) map.set(key, row);
    }
    return [...map.values()].sort((a, b) => skuCodeKey(a.sku_code).localeCompare(skuCodeKey(b.sku_code)));
  }

  function catalogPublished(data, ctx, projectId) {
    return catalogRows(data, 'published_versions', ctx, projectId).sort((a, b) => a.version - b.version);
  }

  function catalogOrder(data, ctx, orderId) {
    const order = data.change_orders_v2?.[orderId] ?? null;
    if (!order || order.tenant_id !== ctx.tenantId) {
      throw v2Fail('CHANGE_ORDER_NOT_FOUND', '变更单不存在');
    }
    return order;
  }

  /**
   * SKU 输入规划：省略字段保持原状（禁止静默覆盖）；mode:'inherit' 记入恢复继承审计；
   * 新 sku_code 走默认全继承；sku_code 大小写不敏感唯一。
   */
  function planCatalogSkus({ currentSkus, inputs }) {
    const duplicates = duplicateSkuCodes(inputs ?? []);
    if (duplicates.length) throw v2Fail('SKU_CODE_DUPLICATE', undefined, { duplicates });
    const map = new Map();
    for (const row of currentSkus) {
      map.set(skuCodeKey(row.sku_code), {
        sku_code: row.sku_code, sku_only: { ...(row.sku_only ?? {}) },
        fields: { ...row.fields }, version: row.version ?? 0, id: row.id ?? null,
      });
    }
    const restoredFields = [];
    for (const raw of inputs ?? []) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw v2Fail('SKU_IDENTITY_INVALID', 'SKU 输入必须是对象');
      }
      const code = String(raw.sku_code ?? '').trim();
      if (!validateSkuCode(code)) throw v2Fail('SKU_CODE_INVALID', undefined, { field: 'sku_code' });
      const key = skuCodeKey(code);
      const base = map.get(key) ?? null;
      const identityInput = { sku_code: code, ...(raw.sku_only ?? {}) };
      if (base) {
        for (const field of ['label', 'color', 'size']) {
          if (identityInput[field] === undefined && base.sku_only?.[field] !== undefined) {
            identityInput[field] = base.sku_only[field];
          }
        }
      }
      const identity = normalizeSkuOnly(identityInput);
      if (!identity.ok) throw v2Fail(identity.code, undefined, { field: identity.field ?? null });
      const fields = normalizeSkuFields(raw.fields, base?.fields);
      if (!fields.ok) throw v2Fail(fields.code, undefined, { field: fields.field ?? null });
      for (const field of fields.restored_fields) restoredFields.push({ sku_code: code, field });
      map.set(key, {
        sku_code: code, sku_only: identity.sku_only, fields: fields.fields,
        version: base?.version ?? 0, id: base?.id ?? null,
      });
    }
    return { skus: [...map.values()], restored_fields: restoredFields };
  }

  /** 发布时为所有 SKU 固化新有效值快照（含继承 SKU 的新上下文）。 */
  function writePublishedVersion(data, { ctx, projectId, order, head, principal, at }) {
    const nextVersion = head.version + 1;
    // 建档初始化不是审批流程，不能伪造一个 change_order_id 指向不存在的变更单。
    const changeOrderId = order.kind === 'bootstrap' ? null : order.id;
    const spuVersion = {
      id: newId('spu'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
      version: nextVersion, base_version: head.version,
      fields: order.proposed_spu_fields,
      content_hash: catalogHash({ fields: order.proposed_spu_fields, version: nextVersion }),
      hash_algorithm: HASH_ALGORITHM,
      change_order_id: changeOrderId, immutable: true, created_by: principal, created_at: at,
    };
    data.spu_versions[spuVersion.id] = spuVersion;

    const skuVersions = [];
    const snapshots = [];
    for (const sku of order.proposed_skus) {
      const skuVersion = {
        id: newId('sko'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
        sku_code: sku.sku_code, version: (sku.version ?? 0) + 1,
        base_version: sku.version ?? 0, sku_only: sku.sku_only, fields: sku.fields,
        content_hash: catalogHash({ sku_code: sku.sku_code, sku_only: sku.sku_only, fields: sku.fields }),
        hash_algorithm: HASH_ALGORITHM,
        bound_spu_version: nextVersion, change_order_id: changeOrderId,
        immutable: true, created_by: principal, created_at: at,
      };
      data.sku_overrides[skuVersion.id] = skuVersion;
      skuVersions.push(skuVersion);
      const snapshot = makeSnapshotRecord({
        id: newId('snap'), tenantId: ctx.tenantId, projectId,
        spuVersion, skuVersion, publishedVersion: nextVersion, actorId: principal, at,
      });
      data.sku_effective_snapshots[snapshot.id] = snapshot;
      snapshots.push(snapshot);
    }

    const published = {
      id: newId('pub'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
      version: nextVersion, base_version: head.version,
      kind: order.kind ?? 'change',
      spu_version_id: spuVersion.id, spu_version: nextVersion,
      spu_snapshot: { fields: spuVersion.fields },
      sku_snapshots: skuVersions.map(version => ({
        sku_code: version.sku_code, sku_version_id: version.id, sku_version: version.version,
        sku_only: version.sku_only, fields: version.fields,
      })),
      snapshot_ids: snapshots.map(snapshot => snapshot.id),
      change_order_id: changeOrderId, restored_from: order.restored_from ?? null,
      immutable: true, archived_at: null, archived_by: null, archived_reason: null,
      created_by: principal, created_at: at,
    };
    data.published_versions[published.id] = published;

    // 版本已发布是立即事实；影响分析事件单独记录为 pending，异步处理失败不改变该事实。
    const publishedEvent = {
      id: newId('cev'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
      change_order_id: changeOrderId, published_version_id: published.id,
      kind: 'version_published', status: 'done',
      payload: { version: nextVersion, snapshot_count: snapshots.length },
      created_by: principal, created_at: at, settled_at: at, settle_note: null,
    };
    const impactEvent = {
      id: newId('cev'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
      change_order_id: changeOrderId, published_version_id: published.id,
      kind: 'impact_analysis_requested', status: 'pending',
      payload: { affected_skus: order.affected_skus ?? [], check_items: order.check_items ?? [] },
      created_by: principal, created_at: at, settled_at: null, settle_note: null,
    };
    data.catalog_events[publishedEvent.id] = publishedEvent;
    data.catalog_events[impactEvent.id] = impactEvent;

    order.state = 'published';
    order.published_version_id = published.id;
    order.approved_by = principal;
    order.updated_at = at;
    return { published, spuVersion, skuVersions, snapshots, impactEvent };
  }

  async function catalogRoute(ctx, req, rest, method, send) {
    const parts = rest.slice(2);
    if (parts[0] === 'projects' && parts.length === 3) {
      const section = parts[2];
      if (section === 'state') {
        requireMethod(method, ['GET', 'HEAD']);
        return catalogStateRoute(ctx, parts[1], send);
      }
      if (section === 'versions') {
        requireMethod(method, ['GET', 'HEAD']);
        return catalogVersionsRoute(ctx, parts[1], send);
      }
      if (section === 'change-orders') {
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        return method === 'POST'
          ? createChangeOrderV2Route(ctx, req, parts[1], send)
          : catalogOrdersRoute(ctx, parts[1], send);
      }
      if (section === 'bootstrap' || section === 'restore') {
        requireMethod(method, ['POST']);
        return section === 'bootstrap'
          ? bootstrapCatalogRoute(ctx, req, parts[1], send)
          : restoreCatalogRoute(ctx, req, parts[1], send);
      }
    }
    if (parts[0] === 'projects' && parts[2] === 'versions' && parts.length === 5
      && (parts[4] === 'archive' || parts[4] === 'unarchive')) {
      requireMethod(method, ['POST']);
      return parts[4] === 'archive'
        ? archiveCatalogVersionRoute(ctx, req, parts[1], Number(parts[3]), send)
        : unarchiveCatalogVersionRoute(ctx, req, parts[1], Number(parts[3]), send);
    }
    if (parts[0] === 'projects' && parts[2] === 'versions' && parts.length === 4 && method === 'DELETE') {
      return deleteCatalogVersionRoute(ctx, parts[1], Number(parts[3]), send);
    }
    if (parts[0] === 'change-orders' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return catalogOrderRoute(ctx, parts[1], send);
    }
    if (parts[0] === 'change-orders' && parts.length === 3) {
      requireMethod(method, ['POST']);
      const action = parts[2];
      if (action === 'submit') return submitCheckRoute(ctx, req, parts[1], send);
      if (action === 'check') return checkChangeOrderV2Route(ctx, req, parts[1], send);
      if (action === 'reject') return rejectChangeOrderV2Route(ctx, req, parts[1], send);
      if (action === 'cancel') return cancelChangeOrderV2Route(ctx, req, parts[1], send);
      if (action === 'publish') return publishChangeOrderV2Route(ctx, req, parts[1], send);
    }
    if (parts[0] === 'snapshots' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      return catalogSnapshotRoute(ctx, parts[1], send);
    }
    if (parts[0] === 'events' && parts.length === 3 && parts[2] === 'settle') {
      requireMethod(method, ['POST']);
      return settleCatalogEventRoute(ctx, req, parts[1], send);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  /** 当前空间、版本、有效值来源、快照、影响分析状态均可见（PRD R12）。 */
  async function catalogStateRoute(ctx, projectId, send) {
    const state = await store.read(data => {
      const project = requireCatalogProject(data, ctx, projectId);
      const head = catalogHead(data, ctx, projectId);
      const skus = catalogSkuHeads(data, ctx, projectId);
      const published = catalogPublished(data, ctx, projectId);
      const snapshots = catalogRows(data, 'sku_effective_snapshots', ctx, projectId);
      const events = catalogRows(data, 'catalog_events', ctx, projectId)
        .filter(event => event.kind === 'impact_analysis_requested');
      const orders = catalogRows(data, 'change_orders_v2', ctx, projectId);
      const impactStatus = events.some(event => event.status === 'failed') ? 'analysis_failed'
        : events.some(event => event.status === 'pending') ? 'pending_analysis' : 'done';
      return {
        project_sku: project.sku, head, skus, published, snapshots, orders, impactStatus,
        legacy_tables_untouched: true,
      };
    });
    const skus = state.head ? state.skus.map(sku => {
      const effective = resolveEffective({ spuVersion: state.head, skuVersion: sku });
      return {
        sku_code: sku.sku_code, sku_only: sku.sku_only, version: sku.version,
        fields: sku.fields, effective: effective.fields, context_hash: effective.context_hash,
      };
    }) : [];
    send(200, {
      module: 'V2-W03', tenant_id: ctx.tenantId, project_id: projectId,
      project_sku: state.project_sku,
      initialized: Boolean(state.head),
      head_version: state.head?.version ?? 0,
      spu: state.head ? { id: state.head.id, version: state.head.version, fields: state.head.fields } : null,
      skus,
      published_versions: state.published.map(row => ({
        id: row.id, version: row.version, kind: row.kind,
        snapshot_ids: row.snapshot_ids, restored_from: row.restored_from,
        archived_at: row.archived_at, created_at: row.created_at,
      })),
      snapshot_count: state.snapshots.length,
      change_orders: state.orders.map(presentChangeOrder),
      impact_status: state.impactStatus,
      legacy_tables_untouched: state.legacy_tables_untouched,
    });
  }

  /** 建档初始化：幂等；生成 v1 SPU + SKU + 固化快照，不经过变更单检查。 */
  async function bootstrapCatalogRoute(ctx, req, projectId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'draft_and_produce');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const project = requireCatalogProject(data, ctx, projectId);
      const existingHead = catalogHead(data, ctx, projectId);
      if (existingHead) {
        return { idempotent: true, version: existingHead.version, project_id: projectId };
      }
      const spuFields = normalizeSpuFields(body?.fields);
      if (!spuFields.ok) throw v2Fail(spuFields.code, undefined, { field: spuFields.field ?? null });
      if (body?.skus !== undefined && !Array.isArray(body.skus)) {
        throw v2Fail('SKU_IDENTITY_INVALID', 'skus 必须是数组');
      }
      const skuInputs = Array.isArray(body?.skus) && body.skus.length
        ? body.skus : [{ sku_code: project.sku }];
      const planned = planCatalogSkus({ currentSkus: [], inputs: skuInputs });
      const at = catalogAt();
      // 建档初始化不经过变更单审批；此处 order 只是写入函数的输入结构，不落 change_orders_v2 表。
      const order = {
        id: newId('cov'), proposed_spu_fields: spuFields.fields, proposed_skus: planned.skus,
        kind: 'bootstrap', affected_skus: [], check_items: [], restored_from: null,
      };
      const head = { version: 0, id: null, fields: {} };
      const written = writePublishedVersion(data, { ctx, projectId, order, head, principal, at });
      return {
        idempotent: false, project_id: projectId, published_version: written.published.version,
        published_version_id: written.published.id, snapshot_ids: written.snapshots.map(item => item.id),
        restored_inherit: planned.restored_fields,
      };
    });
    send(result.idempotent ? 200 : 201, result);
  }

  /**
   * 创建变更单（draft）。允许多个草稿并存——两人基于同一基准协作时，
   * 由发布时的乐观锁裁决谁先成功（T06），不用「单未完成单互斥」掩盖并发。
   */
  async function createChangeOrderV2Route(ctx, req, projectId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'draft_and_produce');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const result = await store.mutate(data => {
      requireCatalogProject(data, ctx, projectId);
      const head = catalogHead(data, ctx, projectId);
      if (!head) throw v2Fail('CATALOG_NOT_BOOTSTRAPPED');
      const currentSkus = catalogSkuHeads(data, ctx, projectId);
      const spuFields = normalizeSpuFields(body?.fields, head.fields);
      if (!spuFields.ok) throw v2Fail(spuFields.code, undefined, { field: spuFields.field ?? null });
      if (body?.skus !== undefined && !Array.isArray(body.skus)) {
        throw v2Fail('SKU_IDENTITY_INVALID', 'skus 必须是数组');
      }
      const planned = planCatalogSkus({ currentSkus, inputs: body?.skus ?? [] });
      const preview = previewSpuChange({
        currentSpu: head, proposedSpu: { fields: spuFields.fields }, skus: planned.skus,
      });
      const at = catalogAt();
      const order = {
        id: newId('cov'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
        kind: 'change', state: 'draft', base_version: head.version,
        spu_fields_at_base: head.fields,
        proposed_spu_fields: spuFields.fields,
        proposed_skus: planned.skus,
        restored_inherit: planned.restored_fields,
        field_diff: preview.field_diff,
        affected_skus: preview.affected_skus,
        check_items: preview.check_items,
        asset_changes: Array.isArray(body?.asset_changes) ? body.asset_changes.slice(0, 100) : [],
        ai_check: null, manual_check: null, check_state: null,
        submitted_by: null, approved_by: null, published_version_id: null,
        reject_reason: null, restored_from: null,
        created_by: principal, created_at: at, updated_at: at,
      };
      data.change_orders_v2[order.id] = order;
      return presentChangeOrder(order);
    });
    send(201, result);
  }

  async function catalogOrdersRoute(ctx, projectId, send) {
    const orders = await store.read(data => {
      requireCatalogProject(data, ctx, projectId);
      return catalogRows(data, 'change_orders_v2', ctx, projectId)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .map(presentChangeOrder);
    });
    send(200, { change_orders: orders });
  }

  async function catalogOrderRoute(ctx, orderId, send) {
    const order = await store.read(data => presentChangeOrder(catalogOrder(data, ctx, orderId)));
    send(200, order);
  }

  async function catalogVersionsRoute(ctx, projectId, send) {
    const versions = await store.read(data => {
      requireCatalogProject(data, ctx, projectId);
      return catalogPublished(data, ctx, projectId).map(row => ({
        id: row.id, version: row.version, kind: row.kind, base_version: row.base_version,
        spu_snapshot: row.spu_snapshot, sku_snapshots: row.sku_snapshots,
        snapshot_ids: row.snapshot_ids, restored_from: row.restored_from,
        archived_at: row.archived_at, created_by: row.created_by, created_at: row.created_at,
      }));
    });
    send(200, { versions });
  }

  async function catalogSnapshotRoute(ctx, snapshotId, send) {
    const snapshot = await store.read(data => {
      const row = data.sku_effective_snapshots?.[snapshotId] ?? null;
      if (!row || row.tenant_id !== ctx.tenantId) throw v2Fail('SNAPSHOT_NOT_FOUND');
      return row;
    });
    send(200, snapshot);
  }

  /** draft → checking（提交检查）。编辑人员可提交，不能自行批准。 */
  async function submitCheckRoute(ctx, req, orderId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'draft_and_produce');
    const principal = principalOf(ctx);
    const result = await store.mutate(data => {
      const order = catalogOrder(data, ctx, orderId);
      const transition = canTransition(order.state, 'submit_check');
      if (!transition.ok) throw v2Fail(transition.code, undefined, { state: order.state });
      order.state = transition.next;
      order.submitted_by = principal;
      order.updated_at = catalogAt();
      return presentChangeOrder(order);
    });
    send(200, result);
  }

  /** checking → pending_confirmation；AI 不可用不得显示通过，人工复核且不自动发布。 */
  async function checkChangeOrderV2Route(ctx, req, orderId, send) {
    requireSession(ctx);
    const draftDecision = await requireV2Operation(ctx, 'draft_and_produce');
    const body = await readJson(req);
    if (body?.manual_review) await requireV2Operation(ctx, 'publish_and_adopt');
    const principal = principalOf(ctx);
    const result = await store.mutate(data => {
      const order = catalogOrder(data, ctx, orderId);
      const transition = canTransition(order.state, 'check_complete');
      if (!transition.ok) throw v2Fail(transition.code, undefined, { state: order.state });
      const checked = evaluateCheck({
        aiCheck: body?.ai_check, manualReview: body?.manual_review,
        actorV2Role: draftDecision.v2Role,
      });
      if (!checked.ok) throw v2Fail(checked.code, undefined, { ai_status: checked.ai_status ?? null });
      const at = catalogAt();
      order.state = transition.next;
      order.ai_check = checked.patch.ai_check;
      order.manual_check = checked.patch.manual_check
        ? { ...checked.patch.manual_check, at, reviewer: principal } : null;
      order.check_state = checked.patch.check_state;
      order.updated_at = at;
      return presentChangeOrder(order);
    });
    send(200, result);
  }

  async function rejectChangeOrderV2Route(ctx, req, orderId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'publish_and_adopt');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 2) throw v2Fail('MANUAL_REVIEW_REASON_REQUIRED', '驳回需填写理由');
    const result = await store.mutate(data => {
      const order = catalogOrder(data, ctx, orderId);
      const transition = canTransition(order.state, 'reject');
      if (!transition.ok) throw v2Fail(transition.code, undefined, { state: order.state });
      order.state = transition.next;
      order.reject_reason = reason;
      order.ai_check = null;
      order.manual_check = null;
      order.check_state = null;
      order.approved_by = principal;
      order.updated_at = catalogAt();
      return presentChangeOrder(order);
    });
    send(200, result);
  }

  async function cancelChangeOrderV2Route(ctx, req, orderId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'draft_and_produce');
    const result = await store.mutate(data => {
      const order = catalogOrder(data, ctx, orderId);
      const transition = canTransition(order.state, 'cancel');
      if (!transition.ok) throw v2Fail(transition.code, undefined, { state: order.state });
      order.state = transition.next;
      order.updated_at = catalogAt();
      return presentChangeOrder(order);
    });
    send(200, result);
  }

  /**
   * 发布（乐观锁）。冲突返回字段级差异；同一变更单重复发布幂等返回已发布版本。
   * 一个 store.mutate 内提交新 SPU 版本、SKU 版本、固化快照、已发布版本、
   * 变更单状态与审计/影响事件；不触碰 legacy 历史任务依据表。
   */
  async function publishChangeOrderV2Route(ctx, req, orderId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'publish_and_adopt');
    const principal = principalOf(ctx);
    const result = await store.mutate(data => {
      const order = catalogOrder(data, ctx, orderId);
      if (order.state === 'published') {
        const published = data.published_versions?.[order.published_version_id] ?? null;
        return {
          idempotent: true, change_order_id: order.id,
          published_version_id: published?.id ?? null, version: published?.version ?? null,
          impact_status: 'pending_analysis',
        };
      }
      const head = catalogHead(data, ctx, order.project_id);
      const plan = planPublish({ order, currentHead: head?.version ?? 0, currentSpuFields: head?.fields ?? {} });
      if (!plan.ok) {
        throw v2Fail(plan.code, plan.note ?? undefined, {
          current_version: plan.current_version ?? null,
          expected_version: plan.expected_version ?? null,
          diff: plan.diff ?? [], check_state: plan.check_state ?? null, state: plan.state ?? null,
        });
      }
      const written = writePublishedVersion(data, {
        ctx, projectId: order.project_id, order, head, principal, at: catalogAt(),
      });
      return {
        idempotent: false, change_order_id: order.id,
        published_version: written.published.version,
        published_version_id: written.published.id,
        snapshot_ids: written.snapshots.map(item => item.id),
        impact_event_id: written.impactEvent.id,
        impact_status: 'pending_analysis',
        legacy_tables_untouched: true,
      };
    });
    send(result.idempotent ? 200 : 201, result);
  }

  /** 恢复旧版本内容 → 新变更单草稿；发布后产生新版本 ID，历史不改写。 */
  async function restoreCatalogRoute(ctx, req, projectId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'draft_and_produce');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const result = await store.mutate(data => {
      requireCatalogProject(data, ctx, projectId);
      const currentHead = catalogHead(data, ctx, projectId);
      if (!currentHead) throw v2Fail('CATALOG_NOT_BOOTSTRAPPED');
      const target = catalogPublished(data, ctx, projectId)
        .find(row => row.version === Number(body?.version)) ?? null;
      const planned = planRestore({ version: target, currentHead: currentHead.version });
      if (!planned.ok) throw v2Fail(planned.code, planned.note ?? undefined);
      const skuHeads = catalogSkuHeads(data, ctx, projectId);
      const restoredSkus = planned.draft.sku_overrides.map(sku => ({
        sku_code: sku.sku_code, sku_only: sku.sku_only, fields: sku.fields,
        version: skuHeads.find(row => skuCodeKey(row.sku_code) === skuCodeKey(sku.sku_code))?.version ?? 0,
        id: null,
      }));
      // 恢复单同样要给出「当前 head → 拟恢复内容」的继承影响预览，供重新检查与确认。
      const preview = previewSpuChange({
        currentSpu: currentHead, proposedSpu: { fields: planned.draft.spu_fields }, skus: restoredSkus,
      });
      const at = catalogAt();
      const order = {
        id: newId('cov'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
        kind: planned.draft.kind, state: 'draft', base_version: planned.draft.base_version,
        spu_fields_at_base: currentHead.fields,
        proposed_spu_fields: planned.draft.spu_fields,
        proposed_skus: restoredSkus,
        restored_inherit: [],
        field_diff: preview.field_diff,
        affected_skus: preview.affected_skus, check_items: preview.check_items, asset_changes: [],
        ai_check: null, manual_check: null, check_state: null,
        submitted_by: null, approved_by: null, published_version_id: null,
        reject_reason: null, restored_from: planned.draft.restored_from,
        created_by: principal, created_at: at, updated_at: at,
      };
      data.change_orders_v2[order.id] = order;
      return presentChangeOrder(order);
    });
    send(201, result);
  }

  /** 归档 = 软删除标记，不删除记录。 */
  async function archiveCatalogVersionRoute(ctx, req, projectId, version, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'archive_assets');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const row = catalogPublished(data, ctx, projectId).find(item => item.version === version) ?? null;
      const plan = planArchive({ version: row });
      if (!plan.ok) throw v2Fail(plan.code);
      row.archived_at = catalogAt();
      row.archived_by = principal;
      row.archived_reason = String(body?.reason ?? '').trim().slice(0, 500) || null;
      return { id: row.id, version: row.version, soft_deleted: true, archived_at: row.archived_at };
    });
    send(200, result);
  }

  /**
   * 解除归档（W13 / W03-R4）：与归档对称，沿用 archive_assets 权限（店主/管理员，编辑拒绝）。
   * 只清软删除标记并写 append-only `version_unarchived` 审计事件；不删除记录、不倒改历史。
   * 解除后该版本可再次被 restore（PRD R04「恢复选定旧版本作为新变更单」）。
   */
  async function unarchiveCatalogVersionRoute(ctx, req, projectId, version, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'archive_assets');
    const principal = principalOf(ctx);
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const row = catalogPublished(data, ctx, projectId).find(item => item.version === version) ?? null;
      const plan = planUnarchive({ version: row });
      if (!plan.ok) throw v2Fail(plan.code);
      const at = catalogAt();
      const previous = {
        archived_at: row.archived_at ?? null,
        archived_by: row.archived_by ?? null,
        archived_reason: row.archived_reason ?? null,
      };
      row.archived_at = null;
      row.archived_by = null;
      row.archived_reason = null;
      const event = {
        id: newId('cev'), schema_version: 1, tenant_id: ctx.tenantId, project_id: projectId,
        change_order_id: row.change_order_id ?? null, published_version_id: row.id,
        kind: 'version_unarchived', status: 'done',
        payload: {
          version: row.version,
          previous_archived_at: previous.archived_at,
          previous_archived_by: previous.archived_by,
          previous_archived_reason: previous.archived_reason,
          reason: String(body?.reason ?? '').trim().slice(0, 500) || null,
        },
        created_by: principal, created_at: at, settled_at: at, settle_note: null,
      };
      data.catalog_events[event.id] = event;
      return {
        id: row.id, version: row.version, archived_at: null,
        unarchived_at: at, unarchived_by: principal, audit_event_id: event.id,
      };
    });
    send(200, result);
  }

  /** 物理删除一律拒绝：有依赖的版本禁止物理删除，只能软删除归档。 */
  async function deleteCatalogVersionRoute(ctx, projectId, version, send) {
    requireSession(ctx);
    const dependents = await store.read(data => {
      const row = catalogPublished(data, ctx, projectId).find(item => item.version === version) ?? null;
      if (!row) throw v2Fail('RESTORE_VERSION_NOT_FOUND');
      const events = catalogRows(data, 'catalog_events', ctx, projectId)
        .filter(event => event.published_version_id === row.id);
      const restores = catalogRows(data, 'change_orders_v2', ctx, projectId)
        .filter(order => order.restored_from?.published_version_id === row.id);
      return events.length + restores.length;
    });
    throw v2Fail('VERSION_HAS_DEPENDENTS',
      '商品版本只支持软删除归档，不支持物理删除；请改用 archive 端点',
      { dependents, soft_delete_endpoint: 'POST /api/v2/catalog/projects/:id/versions/:version/archive' });
  }

  /** 影响分析事件结算：失败状态在 state 端点显示为 analysis_failed，可重跑。 */
  async function settleCatalogEventRoute(ctx, req, eventId, send) {
    requireSession(ctx);
    await requireV2Operation(ctx, 'publish_and_adopt');
    const body = await readJson(req);
    const status = String(body?.status ?? '').trim();
    if (!['done', 'failed'].includes(status)) {
      throw v2Fail('AI_CHECK_STATUS_INVALID', '事件状态只能是 done 或 failed');
    }
    const result = await store.mutate(data => {
      const event = data.catalog_events?.[eventId] ?? null;
      if (!event || event.tenant_id !== ctx.tenantId) throw v2Fail('CATALOG_EVENT_NOT_FOUND');
      if (event.kind !== 'impact_analysis_requested') throw v2Fail('CATALOG_EVENT_NOT_FOUND');
      if (event.status !== 'pending') throw v2Fail('CATALOG_EVENT_SETTLED');
      event.status = status;
      event.settled_at = catalogAt();
      event.settle_note = String(body?.note ?? '').trim().slice(0, 500) || null;
      return { id: event.id, kind: event.kind, status: event.status, settled_at: event.settled_at };
    });
    send(200, result);
  }

  // ==================== V2.0 W04：分账账本 / 报价绑定 / 统一任务 ====================
  // 所有函数均为「函数声明」以确保在 304 行提前 return publish 之后仍可提升访问（W03 的 TDZ 坑）。
  // 所有写操作包在单个 store.mutate 里；领域函数返回 {ok:false,code} 时立即 throw，
  // mutate 抛错会丢弃整个 draft —— 这是「检查余额 + 预留 + 建任务 + outbox」原子的关键。

  function v2Guard(result) {
    if (result && result.ok) return result;
    const { ok, code, ...details } = result ?? {};
    throw v2Fail(code ?? 'TASK_STATE_INVALID', undefined,
      Object.keys(details).length ? details : undefined);
  }

  function clampInt(value, min, max, fallback) {
    return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
  }

  function v2IdempotencyKey(req) {
    const raw = req.headers['idempotency-key'];
    return typeof raw === 'string' ? raw.trim() : '';
  }

  async function v2BillingRoute(ctx, req, rest, method, send) {
    // rest = ['v2', <section>, ...]；slice(1) 保留 section 前缀，
    // 使 parts[0] 为 ledger/quotes/tasks/outbox，parts[1] 起为对象 id / 动作。
    const parts = rest.slice(1);
    const at = clock();
    // --- 双单位账本 ---
    if (parts[0] === 'ledger' && parts.length === 2 && parts[1] === 'balance') {
      requireMethod(method, ['GET', 'HEAD']);
      const result = await store.read(data => v2AllBalances(data, ctx.tenantId));
      return send(200, { module: 'V2-W04', ...result });
    }
    if (parts[0] === 'ledger' && parts.length === 2 && parts[1] === 'entries') {
      requireMethod(method, ['GET', 'HEAD']);
      const unit = new URL(req.url, 'http://localhost').searchParams.get('unit');
      const result = await store.read(data => v2LedgerEntries(data, ctx.tenantId, { unit: unit || null }));
      v2Guard(result);
      return send(200, { module: 'V2-W04', ...result });
    }
    if (parts[0] === 'ledger' && parts.length === 2 && parts[1] === 'grant') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      return v2GrantRoute(ctx, req, send, at);
    }
    // --- 报价（绑定 input_hash）---
    if (parts[0] === 'quotes' && parts.length === 1) {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2CreateQuoteRoute(ctx, req, send, at);
    }
    if (parts[0] === 'quotes' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return v2GetQuoteRoute(ctx, parts[1], send, at);
    }
    // --- 统一任务 ---
    if (parts[0] === 'tasks' && parts.length === 1) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      requireSession(ctx);
      if (method === 'POST') {
        await requireV2Operation(ctx, 'draft_and_produce');
        return v2SubmitTaskRoute(ctx, req, send, at);
      }
      const result = await store.read(data => listTasks(data, ctx.tenantId));
      return send(200, { module: 'V2-W04', ...result });
    }
    if (parts[0] === 'tasks' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const task = await store.read(data => getTask(data, ctx.tenantId, parts[1], at));
      if (!task) throw v2Fail('TASK_NOT_FOUND');
      return send(200, { module: 'V2-W04', task });
    }
    if (parts[0] === 'tasks' && parts.length === 3 && parts[2] === 'outbox') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => listOutboxEvents(data, ctx.tenantId, { taskId: parts[1] }));
      return send(200, { module: 'V2-W04', ...result });
    }
    if (parts[0] === 'tasks' && parts.length === 3 && parts[2] === 'attempts') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => listAttempts(data, ctx.tenantId, { taskId: parts[1] }));
      return send(200, { module: 'V2-W04', ...result });
    }
    if (parts[0] === 'tasks' && parts.length === 5 && parts[2] === 'items' && parts[4] === 'complete') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2CompleteItemRoute(ctx, req, parts[1], parts[3], send, at);
    }
    if (parts[0] === 'tasks' && parts.length === 3 && method === 'POST') {
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2TaskActionRoute(ctx, req, parts[1], parts[2], send, at);
    }
    // --- outbox 消费去重 ---
    if (parts[0] === 'outbox' && parts.length === 3 && parts[2] === 'publish') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2PublishOutboxRoute(ctx, req, parts[1], send, at);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function v2GrantRoute(ctx, req, send, at) {
    const body = await readJson(req);
    const unit = body?.unit;
    const amount = body?.amount;
    const opKey = typeof body?.operation_key === 'string' && body.operation_key.trim()
      ? body.operation_key.trim() : `grant:${newId('op')}`;
    const result = await store.mutate(data => v2Guard(appendV2Entry(data, {
      type: 'grant', unit, amount, tenantId: ctx.tenantId,
      uniqueOperationKey: `grant:api:${opKey}`,
      memo: 'V2 双单位账本测试额度发放（内部演示，不代表真实权益或货币）',
      actor: principalOf(ctx), at,
      lot: { kind: 'testing_grant', expires_at: body?.expires_at ?? null, source_id: opKey },
      cost: body?.cost ?? null,
    })));
    const balance = await store.read(data => v2BalanceOf(data, ctx.tenantId, unit));
    send(result.applied ? 201 : 200, {
      module: 'V2-W04', testing: true, entry: result.entry, applied: result.applied, balance,
    });
  }

  async function v2CreateQuoteRoute(ctx, req, send, at) {
    const body = await readJson(req);
    const ttlMs = clampInt(body?.ttl_ms, 1000, DEFAULT_QUOTE_TTL_MS, DEFAULT_QUOTE_TTL_MS);
    const result = quoteFromInput({ tenantId: ctx.tenantId, input: body?.input, ttlMs, at });
    v2Guard(result);
    const quote = result.quote;
    await store.mutate(data => {
      if (!data.v2_quotes) data.v2_quotes = {};
      data.v2_quotes[quote.quote_id] = quote;
    });
    send(201, { module: 'V2-W04', rate_version: V2_RATE_VERSION, quote: presentQuote(quote, at) });
  }

  async function v2GetQuoteRoute(ctx, quoteId, send, at) {
    const quote = await store.read(data => {
      const row = data.v2_quotes?.[quoteId] ?? null;
      return row && row.tenant_id === ctx.tenantId ? row : null;
    });
    if (!quote) throw v2Fail('QUOTE_NOT_FOUND');
    send(200, { module: 'V2-W04', quote: presentQuote(quote, at) });
  }

  async function v2SubmitTaskRoute(ctx, req, send, at) {
    const body = await readJson(req);
    const idempotencyKey = v2IdempotencyKey(req);
    const result = await store.mutate(data => {
      const quote = data.v2_quotes?.[body?.quote_id] ?? null;
      if (!quote || quote.tenant_id !== ctx.tenantId) throw v2Fail('QUOTE_NOT_FOUND');
      return v2Guard(submitTask(data, {
        tenantId: ctx.tenantId, quote, input: body?.input,
        idempotencyKey, actorId: principalOf(ctx), at,
      }));
    });
    send(result.applied ? 201 : 200, { module: 'V2-W04', ...result });
  }

  async function v2CompleteItemRoute(ctx, req, taskId, itemId, send, at) {
    const body = await readJson(req);
    const result = await store.mutate(data => v2Guard(completeItem(data, {
      tenantId: ctx.tenantId, taskId, itemId,
      workerId: body?.worker_id, fencingToken: body?.fencing_token,
      outcome: body?.outcome, at, cost: body?.cost ?? null,
    })));
    send(200, { module: 'V2-W04', ...result });
  }

  async function v2TaskActionRoute(ctx, req, taskId, action, send, at) {
    const body = await readJson(req);
    const common = { tenantId: ctx.tenantId, taskId, at };
    // 审核结论是独立权威来源：编辑人员只能提交审核（submit_review 不算允许），
    // 故 review 动作在写事务前单独做一次更严格的 publish_and_adopt 异步裁决。
    let reviewRole = null;
    if (action === 'review') {
      const decision = await requireV2Operation(ctx, 'publish_and_adopt');
      reviewRole = decision.v2Role;
    }
    const result = await store.mutate(data => {
      switch (action) {
        case 'claim':
          return v2Guard(claimTask(data, { ...common,
            workerId: body?.worker_id,
            leaseTtlMs: clampInt(body?.lease_ttl_ms, 1000, 600_000, DEFAULT_LEASE_TTL_MS) }));
        case 'heartbeat':
          return v2Guard(heartbeatTask(data, { ...common,
            workerId: body?.worker_id, fencingToken: body?.fencing_token,
            leaseTtlMs: clampInt(body?.lease_ttl_ms, 1000, 600_000, DEFAULT_LEASE_TTL_MS) }));
        case 'timeout-unknown':
          return v2Guard(markTimeoutUnknown(data, { ...common,
            workerId: body?.worker_id, fencingToken: body?.fencing_token,
            providerRequestId: body?.provider_request_id ?? null,
            queryCapability: Boolean(body?.query_capability),
            providerReceived: body?.provider_received !== false,
            releasePolicyMs: clampInt(body?.release_policy_ms, 1000, 600_000, DEFAULT_RECONCILE_RELEASE_MS) }));
        case 'release-by-policy':
          return v2Guard(releaseByPolicy(data, { ...common,
            actorId: principalOf(ctx), reason: body?.reason ?? 'provider_timeout_unknown' }));
        case 'late-result':
          return v2Guard(recordLateResult(data, { ...common,
            workerId: body?.worker_id ?? null, fencingToken: body?.fencing_token ?? null,
            providerRequestId: body?.provider_request_id ?? null, outcome: body?.outcome ?? 'succeeded' }));
        case 'cancel':
          return v2Guard(cancelTask(data, { ...common,
            actorId: principalOf(ctx), reason: body?.reason ?? 'user_cancelled' }));
        case 'technical-retry':
          return v2Guard(applyTechnicalRetry(data, { ...common, workerId: body?.worker_id ?? null }));
        case 'business-revision':
          return v2Guard(applyBusinessRevision(data, { ...common, workerId: body?.worker_id ?? null }));
        case 'review':
          return v2Guard(recordReview(data, { ...common,
            actorV2Role: reviewRole, conclusion: body?.conclusion,
            reportRef: body?.report_ref ?? null, actorId: principalOf(ctx) }));
        default:
          throw new ApiError(404, 'NOT_FOUND', '接口不存在');
      }
    });
    send(200, { module: 'V2-W04', ...result });
  }

  async function v2PublishOutboxRoute(ctx, req, eventId, send, at) {
    const body = await readJson(req);
    const result = await store.mutate(data => v2Guard(publishOutboxEvent(data, {
      tenantId: ctx.tenantId, eventId, consumerId: body?.consumer_id ?? 'worker', at,
    })));
    send(200, { module: 'V2-W04', ...result });
  }

  async function createRecipeRoute(ctx, req, send) {
    await requireAction(ctx, 'recipe:write');
    const body = await readJson(req);
    const checked = validateRecipeInput(body);
    if (!checked.ok) {
      throw new ApiError(422, 'RECIPE_INVALID', checked.issues[0]?.message ?? '配方参数无效', { issues: checked.issues });
    }
    const result = await store.mutate(data => {
      const kit = data.brand_kits?.[checked.payload.brand_kit_id] ?? null;
      if (!kit || kit.tenant_id !== ctx.tenantId) {
        throw new ApiError(422, 'RECIPE_BRAND_KIT_UNKNOWN', '品牌套件不存在或不属于当前租户');
      }
      const template = listTemplates().find(item => item.id === checked.payload.template_id);
      if (!template) throw new ApiError(422, 'RECIPE_TEMPLATE_UNKNOWN', '模板不存在');
      const recipeId = newId('rcp');
      const recipe = {
        id: recipeId,
        schema_version: 1,
        tenant_id: ctx.tenantId,
        name: checked.payload.name,
        scope: checked.payload.scope,
        head_version: 1,
        created_by: ctx.actorId,
        created_at: now(),
        updated_at: now(),
      };
      data.recipes[recipeId] = recipe;
      const version = {
        id: newId('rcv'),
        tenant_id: ctx.tenantId,
        recipe_id: recipeId,
        ...makeRecipeVersion({
          recipeId, previousVersions: [], payload: checked.payload, actorId: ctx.actorId, at: new Date(clock()),
        }),
      };
      data.recipe_versions[version.id] = version;
      return { recipe, version };
    });
    send(201, {
      recipe: result.recipe,
      version: result.version,
      note: result.version.status === 'pending'
        ? '共享配方需要 owner 审批后才能用于生产'
        : '私有配方仅创建者可用，版本已生效',
    });
  }

  async function listRecipesRoute(ctx, send) {
    await requireAction(ctx, 'recipe:read');
    const payload = await store.read(data => {
      const recipes = Object.values(data.recipes ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && isRecipeVisible({ recipe: item, actorId: ctx.actorId }))
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(item => {
          const versions = Object.values(data.recipe_versions ?? {})
            .filter(version => version.recipe_id === item.id)
            .sort((left, right) => left.version - right.version);
          const latest = versions[versions.length - 1] ?? null;
          return {
            ...item,
            latest_version: latest ? { version: latest.version, status: latest.status } : null,
            approved_version: versions.filter(v => v.status === 'approved')
              .sort((l, r) => r.version - l.version)[0]?.version ?? null,
          };
        });
      return { tenant_id: ctx.tenantId, recipes, total: recipes.length };
    });
    send(200, payload);
  }

  async function getRecipeRoute(ctx, recipeId, send) {
    await requireAction(ctx, 'recipe:read');
    const payload = await store.read(data => {
      const recipe = data.recipes?.[recipeId] ?? null;
      if (!recipe || recipe.tenant_id !== ctx.tenantId || !isRecipeVisible({ recipe, actorId: ctx.actorId })) {
        throw new ApiError(404, 'NOT_FOUND', '配方不存在');
      }
      const versions = Object.values(data.recipe_versions ?? {})
        .filter(item => item.recipe_id === recipe.id)
        .sort((left, right) => left.version - right.version);
      return { recipe, versions };
    });
    send(200, payload);
  }

  async function approveRecipeRoute(ctx, recipeId, req, send) {
    const actorRole = await requireAction(ctx, 'recipe:approve');
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const recipe = data.recipes?.[recipeId] ?? null;
      if (!recipe || recipe.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '配方不存在');
      const versionNumber = Number(body.version);
      if (!Number.isInteger(versionNumber)) throw new ApiError(422, 'RECIPE_VERSION_REQUIRED', '需要指定要审批的版本号');
      const versions = Object.values(data.recipe_versions ?? {})
        .filter(item => item.recipe_id === recipe.id)
        .sort((left, right) => left.version - right.version);
      const target = versions.find(item => item.version === versionNumber) ?? null;
      if (!target) throw new ApiError(404, 'NOT_FOUND', '配方版本不存在');
      const applied = applyRecipeApproval({
        version: target,
        decision: body.decision,
        actorRole,
        actorId: ctx.actorId,
        note: body.note ?? '',
        at: new Date(clock()),
      });
      if (!applied.ok) throw new ApiError(409, applied.code, applied.message);
      const updated = { ...applied.version, tenant_id: ctx.tenantId, recipe_id: recipe.id, id: target.id };
      const superseded = [];
      if (applied.supersede_previous_approved) {
        for (const version of versions) {
          if (version.id === target.id) continue;
          if (version.status !== 'approved') continue;
          version.status = 'superseded';
          version.superseded_at = applied.at;
          superseded.push(version.version);
        }
      }
      data.recipe_versions[target.id] = updated;
      recipe.updated_at = applied.at;
      return { version: updated, superseded, recipe };
    });
    send(200, {
      recipe: result.recipe,
      version: result.version,
      superseded_versions: result.superseded,
      invalidation_note: result.superseded.length > 0
        ? '新版本已批准，引用旧版本的记录会变为 stale，需要重新按新版本生产'
        : null,
    });
  }

  async function recordRecipeUsageRoute(ctx, recipeId, req, send) {
    await requireAction(ctx, 'recipe:write');
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const recipe = data.recipes?.[recipeId] ?? null;
      if (!recipe || recipe.tenant_id !== ctx.tenantId || !isRecipeVisible({ recipe, actorId: ctx.actorId })) {
        throw new ApiError(404, 'NOT_FOUND', '配方不存在');
      }
      const versions = Object.values(data.recipe_versions ?? {})
        .filter(item => item.recipe_id === recipe.id);
      const targetVersion = Number(body.version ?? 0);
      const version = targetVersion
        ? versions.find(item => item.version === targetVersion) ?? null
        : versions.filter(item => item.status === 'approved').sort((l, r) => r.version - l.version)[0] ?? null;
      if (!version || version.status !== 'approved') {
        throw new ApiError(409, 'RECIPE_NOT_APPROVED', '配方版本尚未批准，不能用于生产');
      }
      const usage = {
        id: newId('rus'),
        tenant_id: ctx.tenantId,
        recipe_id: recipe.id,
        recipe_version: version.version,
        actor_id: ctx.actorId,
        target_type: String(body.target_type ?? 'spec').trim() || 'spec',
        target_id: String(body.target_id ?? '').trim() || null,
        created_at: now(),
      };
      data.recipe_usages[usage.id] = usage;
      return { usage, version };
    });
    const validity = evaluateRecipeUseValidity({
      usage: result.usage,
      recipe: { ...result.version, scope: result.version.payload.scope, created_by: result.version.created_by },
      versions: await store.read(data => Object.values(data.recipe_versions ?? {})
        .filter(item => item.recipe_id === recipeId)),
    });
    send(201, { usage: result.usage, validity });
  }

  async function listRecipeUsagesRoute(ctx, recipeId, send) {
    await requireAction(ctx, 'recipe:read');
    const payload = await store.read(data => {
      const recipe = data.recipes?.[recipeId] ?? null;
      if (!recipe || recipe.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '配方不存在');
      const versions = Object.values(data.recipe_versions ?? {}).filter(item => item.recipe_id === recipe.id);
      const head = versions.filter(item => item.status === 'approved').sort((l, r) => r.version - l.version)[0] ?? null;
      const usages = Object.values(data.recipe_usages ?? {})
        .filter(item => item.recipe_id === recipe.id && item.tenant_id === ctx.tenantId)
        .map(item => ({
          ...item,
          validity: evaluateRecipeUseValidity({
            usage: item,
            recipe: { ...head, scope: recipe.scope, created_by: recipe.created_by, brand_kit_id: head?.payload?.brand_kit_id ?? null },
            versions,
          }),
        }));
      return { recipe_id: recipe.id, usages, total: usages.length };
    });
    send(200, payload);
  }

  // ---------- M12：结果回流、效果导入、实验、商业化、可观测性与备份 ----------

  async function createFeedbackRoute(ctx, req, send) {
    await requireAction(ctx, 'feedback:write');
    const body = await readJson(req);
    const checked = validateFeedbackInput(body);
    if (!checked.ok) {
      throw new ApiError(422, 'FEEDBACK_INVALID', checked.issues[0].message, { issues: checked.issues });
    }
    const runId = String(body.run_id ?? '').trim();
    if (!runId) throw new ApiError(422, 'FEEDBACK_RUN_REQUIRED', '需要提供 run_id');
    const versionIdIn = body.version_id ? String(body.version_id) : null;
    const target = await store.read(data => {
      const run = data.runs?.[runId] ?? null;
      if (!run || run.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
      const versions = Array.isArray(run.versions) ? run.versions : [];
      const version = versionIdIn
        ? versions.find(item => item.id === versionIdIn) ?? null
        : versions.find(item => item.active === true) ?? null;
      return {
        run: { status: run.status, project_id: run.project_id },
        version: version ? {
          id: version.id, active: version.active === true,
          report_id: version.report_id ?? null, deliverable_id: version.deliverable_id ?? null,
        } : null,
      };
    });
    let report = null;
    let reportValidity = null;
    if (target.version?.report_id) {
      const view = await jobs.getQualityReport(ctx, target.version.report_id);
      report = { decision: view.report.decision };
      reportValidity = view.report.validity;
    }
    const eligibility = evaluateFeedbackEligibility({
      decision: checked.value.decision, run: target.run, version: target.version, report, reportValidity,
    });
    if (!eligibility.ok) {
      const first = eligibility.blockers[0];
      throw new ApiError(409, first.code, first.message, { blockers: eligibility.blockers });
    }
    if (checked.value.experiment_id) {
      await store.read(data => {
        const experiment = data.experiments?.[checked.value.experiment_id] ?? null;
        if (!experiment || experiment.tenant_id !== ctx.tenantId) {
          throw new ApiError(404, 'NOT_FOUND', '实验不存在');
        }
        return experiment;
      });
    }
    const record = await store.mutate(data => {
      const item = {
        id: newId('fbk'),
        tenant_id: ctx.tenantId,
        run_id: runId,
        project_id: target.run.project_id ?? null,
        version_id: target.version.id,
        deliverable_id: target.version.deliverable_id ?? null,
        decision: checked.value.decision,
        reason_code: checked.value.reason_code,
        note: checked.value.note,
        experiment_id: checked.value.experiment_id,
        arm: checked.value.arm,
        report_id: target.version.report_id ?? null,
        evidence: report ? { report_decision: report.decision, report_validity: reportValidity } : null,
        actor_id: ctx.actorId,
        created_at: new Date(clock()).toISOString(),
      };
      data.feedback[item.id] = item;
      return item;
    });
    send(201, { feedback: record });
  }

  async function listFeedbackRoute(ctx, query, send) {
    await requireAction(ctx, 'feedback:read');
    const runId = query.get('run_id');
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 100) || 100, 1), 500);
    const payload = await store.read(data => {
      const scoped = Object.values(data.feedback ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .filter(item => !runId || item.run_id === runId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
      return {
        tenant_id: ctx.tenantId,
        feedback: scoped.slice(0, limit),
        total: scoped.length,
        summary: summarizeFeedback(scoped),
      };
    });
    send(200, payload);
  }

  async function createOutcomeImportRoute(ctx, req, send) {
    await requireAction(ctx, 'outcome:write');
    const body = await readJson(req);
    const checked = validateOutcomeImportInput(body);
    if (!checked.ok) {
      const first = checked.issues[0];
      const status = first.code === 'OUTCOME_AUTHORIZATION_REQUIRED' ? 403 : 422;
      throw new ApiError(status, first.code, first.message, { issues: checked.issues });
    }
    if (checked.value.experiment_id) {
      await store.read(data => {
        const experiment = data.experiments?.[checked.value.experiment_id] ?? null;
        if (!experiment || experiment.tenant_id !== ctx.tenantId) {
          throw new ApiError(404, 'NOT_FOUND', '实验不存在');
        }
        return experiment;
      });
    }
    const preview = previewOutcomeRows({ rows: body.rows });
    if (preview.summary.valid === 0) {
      throw new ApiError(422, 'OUTCOME_NO_VALID_ROWS', '没有任何可用行，请修正后再导入', {
        rows: preview.rows, issues: checked.issues,
      });
    }
    const record = await store.mutate(data => {
      const item = {
        id: newId('imp'),
        tenant_id: ctx.tenantId,
        source: checked.value.source,
        authorization_reference: checked.value.authorization_reference,
        experiment_id: checked.value.experiment_id,
        arm: checked.value.arm,
        rows: preview.accepted.map(row => ({
          ...row, experiment_id: checked.value.experiment_id, arm: checked.value.arm,
        })),
        rejected: preview.rows.filter(row => !row.valid).map(row => ({
          index: row.index, sku: row.sku ?? null, errors: row.errors,
        })),
        summary: preview.summary,
        imported_by: ctx.actorId,
        imported_at: new Date(clock()).toISOString(),
      };
      data.outcome_imports[item.id] = item;
      return item;
    });
    send(201, { import: record, rows_preview: preview.rows });
  }

  async function listOutcomesRoute(ctx, query, send) {
    await requireAction(ctx, 'outcome:read');
    const experimentId = query.get('experiment_id');
    const payload = await store.read(data => {
      const imports = Object.values(data.outcome_imports ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .filter(item => !experimentId || item.experiment_id === experimentId)
        .sort((left, right) => String(right.imported_at).localeCompare(String(left.imported_at)));
      const rows = imports.flatMap(item => item.rows);
      const sources = [...new Set(imports.map(item => `${item.source}｜${item.authorization_reference}`))];
      return {
        tenant_id: ctx.tenantId,
        imports: imports.map(item => ({
          id: item.id, source: item.source, authorization_reference: item.authorization_reference,
          experiment_id: item.experiment_id, arm: item.arm, summary: item.summary,
          imported_at: item.imported_at,
        })),
        metrics: summarizeOutcomeMetrics(rows),
        sources,
      };
    });
    send(200, payload);
  }

  async function createExperimentRoute(ctx, req, send) {
    await requireAction(ctx, 'outcome:write');
    const body = await readJson(req);
    const name = String(body.name ?? '').trim();
    if (!name) throw new ApiError(422, 'EXPERIMENT_NAME_REQUIRED', '实验名称不能为空');
    if (name.length > 80) throw new ApiError(422, 'EXPERIMENT_NAME_TOO_LONG', '实验名称不能超过 80 字');
    const metrics = ['ctr', 'cvr', 'cost_per_order', 'adoption_rate'];
    const primaryMetric = String(body.primary_metric ?? 'cvr').trim();
    if (!metrics.includes(primaryMetric)) {
      throw new ApiError(422, 'EXPERIMENT_METRIC_INVALID', `primary_metric 必须是 ${metrics.join(' / ')} 之一`);
    }
    const experiment = await store.mutate(data => {
      const item = {
        id: newId('exp'),
        tenant_id: ctx.tenantId,
        name,
        hypothesis: body.hypothesis ? String(body.hypothesis).trim().slice(0, 500) : null,
        primary_metric: primaryMetric,
        status: 'collecting',
        created_by: ctx.actorId,
        created_at: new Date(clock()).toISOString(),
      };
      data.experiments[item.id] = item;
      return item;
    });
    send(201, { experiment });
  }

  async function listExperimentsRoute(ctx, send) {
    await requireAction(ctx, 'outcome:read');
    const payload = await store.read(data => ({
      tenant_id: ctx.tenantId,
      experiments: Object.values(data.experiments ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(item => ({ ...item })),
    }));
    send(200, payload);
  }

  async function getExperimentRoute(ctx, experimentId, send) {
    await requireAction(ctx, 'outcome:read');
    const payload = await store.read(data => {
      const experiment = data.experiments?.[experimentId] ?? null;
      if (!experiment || experiment.tenant_id !== ctx.tenantId) {
        throw new ApiError(404, 'NOT_FOUND', '实验不存在');
      }
      const imports = Object.values(data.outcome_imports ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.experiment_id === experiment.id);
      const outcomes = imports.flatMap(item => item.rows);
      const feedback = Object.values(data.feedback ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.experiment_id === experiment.id);
      return {
        experiment,
        report: buildExperimentReport({ experiment, outcomes, feedback }),
        provenance: {
          imports: imports.length,
          sources: [...new Set(imports.map(item => item.source))],
          authorization_references: [...new Set(imports.map(item => item.authorization_reference))],
        },
      };
    });
    send(200, payload);
  }

  function grantOrder(data, order, actor) {
    if (order.plan_snapshot.kind === 'experience') return grantExperienceCredits(data, { tenantId: order.tenant_id, actor, at: clock(), initialCredits });
    const snapshot = order.plan_snapshot;
    return appendEntry(data, { type: 'grant', amount: order.credits, tenantId: order.tenant_id,
      uniqueOperationKey: `billing-order:${order.id}`, actor, initialCredits, at: clock(),
      memo: `套餐到账：${snapshot.name}`,
      lot: { order_id: order.id, kind: snapshot.kind,
        expires_at: snapshot.validity_days ? expiryFromSnapshot(snapshot, clock()) : null, version_snapshot: snapshot } });
  }

  function validatePayment(order, result) {
    const identity = paymentProvider?.identity;
    if (identity && (result.mchid !== identity.mchid || result.appid !== identity.appid)) throw new ApiError(400, 'PAYMENT_IDENTITY_MISMATCH', '支付商户或 AppID 不匹配');
    if (result.out_trade_no !== order.out_trade_no || result.amount?.total !== order.price_cents || result.amount?.currency !== order.currency || !result.transaction_id) throw new ApiError(400, 'PAYMENT_AMOUNT_MISMATCH', '支付订单、金额或币种不匹配');
  }

  function settlePayment(data, order, result, actor) {
    validatePayment(order, result);
    if (['settled_real', 'refunded'].includes(order.status) || order.refund_status) return order;
    const reused = Object.values(data.billing_orders).some(o => o.id !== order.id && o.transaction_id === result.transaction_id);
    if (reused) throw new ApiError(409, 'PAYMENT_TRANSACTION_REUSED', '支付交易已关联其他订单');
    grantOrder(data, order, actor);
    order.status = 'settled_real'; order.settled_at = new Date(clock()).toISOString();
    order.settled_by = actor; order.transaction_id = result.transaction_id; order.wechat_trade_state = 'SUCCESS';
    const id = newId('pay'); data.payment_events[id] = { id, tenant_id: order.tenant_id, order_id: order.id, type: 'real_order_settled', amount_cents: order.price_cents, created_at: order.settled_at };
    return order;
  }

  function finishRefund(data, order, result) {
    if (order.refund_status !== 'processing') return;
    if (paymentProvider?.identity && (result.out_refund_no !== order.refund_out_refund_no ||
      result.amount?.refund !== order.refund_amount_cents || result.amount?.total !== order.price_cents)) {
      throw new ApiError(400, 'REFUND_AMOUNT_MISMATCH', '退款订单或金额不匹配');
    }
    const status = result.status ?? result.refund_status;
    if (status === 'ABNORMAL') {
      order.refund_requires_manual = true;
      order.refund_error = '微信退款异常，需在商户平台处理；对应权益继续冻结';
      return;
    }
    if (!['SUCCESS', 'CLOSED', 'ABNORMAL'].includes(status)) return;
    // 只在最终结果确定后解除冻结；成功后同步回收原订单批次。
    for (const allocation of order.refund_allocations ?? []) {
      const lot = data.credit_lots[allocation.lot_id];
      if (!lot || (lot.refund_frozen ?? 0) < allocation.amount) throw new Error('退款冻结批次不一致');
      lot.refund_frozen -= allocation.amount;
      data.credit_accounts[order.tenant_id].available += allocation.amount;
    }
    if (status === 'SUCCESS') {
      appendEntry(data, { type: 'revoke', amount: order.refund_credits, tenantId: order.tenant_id,
        uniqueOperationKey: `billing-refund:${order.refund_out_refund_no}`, actor: 'refund_result', initialCredits, at: order.refund_started_at ?? clock(), lot: { order_id: order.id } });
      order.status = 'refunded'; order.refund_status = 'success'; order.refunded_at = new Date(clock()).toISOString();
    } else { order.refund_status = 'failed'; order.refund_error = status; }
    order.refund_allocations = []; order.refund_transaction_id = result.refund_id ?? null;
    sweepExpiredLots(data, order.tenant_id, clock(), { initialCredits });
  }

  async function createBillingOrderRoute(ctx, req, send) {
    await requireAction(ctx, 'billing:manage');
    const body = await readJson(req), plan = resolvePlanById(String(body.plan_id ?? ''));
    if (!plan) throw new ApiError(422, 'PLAN_UNKNOWN', '套餐不存在');
    const capability = evaluatePaymentCapability({ provider: paymentProvider });
    const free = plan.kind === 'experience';
    if (!free && !capability.can_checkout) throw new ApiError(409, capability.blockers[0]?.code ?? 'PAYMENT_UNAVAILABLE', '支付通道尚未开放');
    let order = await store.mutate(data => {
      const existing = Object.values(data.billing_orders).find(o => o.tenant_id === ctx.tenantId && o.plan_id === plan.id &&
        (free || o.status === 'pending_wechat_checkout'));
      if (existing) return existing;
      const live = capability.real_money && capability.supports_native_qr && !free;
      const item = { id: newId('ord'), tenant_id: ctx.tenantId, plan_id: plan.id, plan_snapshot: planSnapshot(plan),
        credits: plan.credits, seats: plan.seats ?? 1, price_cents: plan.price_cents, currency: plan.currency ?? 'CNY',
        out_trade_no: live ? 'TB' + randomBytes(12).toString('hex') : null,
        status: live ? 'pending_wechat_checkout' : 'pending_demo_settlement', real_money: live, simulated: !live,
        settlement: live ? 'wechat_native' : 'internal_demo_credits', pay_provider: live ? 'wechat_native' : 'mock',
        notice: plan.terms ?? plan.note, created_by: ctx.actorId, created_at: new Date(clock()).toISOString(),
        expires_at: new Date(new Date(clock()).getTime() + 15 * 60_000).toISOString() };
      data.billing_orders[item.id] = item;
      if (free) {
        grantOrder(data, item, ctx.actorId); item.status = 'settled_real'; item.real_money = false; item.simulated = false;
        item.pay_provider = 'free_trial'; item.settled_at = new Date(clock()).toISOString();
      }
      const id = newId('pay'); data.payment_events[id] = { id, tenant_id: ctx.tenantId, order_id: item.id,
        type: 'order_created', amount_cents: item.price_cents, created_at: item.created_at };
      return item;
    });
    // 站内订单先落盘，外部下单不占写队列，重试沿用同一商户单号。
    if (order.real_money && !order.code_url) {
      let native;
      try { native = await paymentProvider.createNativeOrder({ out_trade_no: order.out_trade_no,
        description: '千图百炼 ' + order.plan_snapshot.name, amount_cents: order.price_cents,
        attach: JSON.stringify({ order_id: order.id }), expires_at: order.expires_at }); }
      catch (error) { throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', '支付下单暂不可用，请查询原订单后重试'); }
      order = await store.mutate(data => { const o = data.billing_orders[order.id];
        o.code_url = native.code_url; o.pay_qr = native.qr_code_url ?? null; o.prepay_id = native.prepay_id ?? null;
        o.wechat_trade_state = native.trade_state; return o; });
    }
    send(201, { order, payment: capability });
  }

  async function listBillingOrdersRoute(ctx, send) {
    await requireAction(ctx, 'billing:read');
    const payload = await store.read(data => ({
      tenant_id: ctx.tenantId,
      orders: Object.values(data.billing_orders ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
        .map(item => ({ ...item })),
      payment: evaluatePaymentCapability({ provider: paymentProvider }),
    }));
    send(200, payload);
  }

  async function settleBillingOrderRoute(ctx, orderId, send) {
    await requireAction(ctx, 'billing:manage');
    const capability = evaluatePaymentCapability({ provider: paymentProvider });
    const result = await store.mutate(data => {
      const order = data.billing_orders?.[orderId] ?? null;
      if (!order || order.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '订单不存在');
      // 真实支付订单：只允许回调结算（状态机保护），手动 settle 拦截
      if (order.real_money === true && order.pay_provider === 'wechat_native') {
        throw new ApiError(409, 'ORDER_SETTLE_VIA_CALLBACK', '微信支付订单只能通过回调自动结算，不允许手动结算');
      }
      // 已结算订单：无论 demo 还是 real，手动再调都返回 409
      if (order.status === 'settled_demo' || order.status === 'settled_real') {
        throw new ApiError(409, 'ORDER_STATE_INVALID', `订单当前状态为 ${order.status}，不能重复结算`);
      }
      if (order.status !== 'pending_demo_settlement') {
        throw new ApiError(409, 'ORDER_STATE_INVALID', `订单当前状态为 ${order.status}，不能结算`);
      }
      const entry = grantOrder(data, order, ctx.actorId);
      order.status = 'settled_demo';
      order.settled_at = new Date(clock()).toISOString();
      order.settled_by = ctx.actorId;
      const event = {
        id: newId('pay'), tenant_id: ctx.tenantId, order_id: order.id,
        type: 'demo_order_settled', amount_cents: 0, currency: order.plan_snapshot.currency,
        actor_id: ctx.actorId, created_at: order.settled_at,
      };
      data.payment_events[event.id] = event;
      return { order, balance: entry.balance, applied: entry.applied, idempotent: false };
    });
    send(200, {
      ...result,
      notice: result.order.real_money ? '额度已通过回调发放'
        : '演示额度已到账；未发生真实收款，不能作为生产计费依据',
    });
  }

  async function refundBillingOrderRoute(ctx, orderId, req, send) {
    await requireAction(ctx, 'billing:manage');
    const body = await readJson(req).catch(() => ({}));
    const order = await store.mutate(data => {
      const o = data.billing_orders[orderId];
      if (!o || o.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '订单不存在');
      if (!o.real_money) throw new ApiError(409, 'ORDER_NOT_REAL_MONEY', '演示订单不能退真实资金');
      if (o.status === 'refunded') throw new ApiError(409, 'ORDER_ALREADY_REFUNDED', '订单已退款');
      if (o.status !== 'settled_real') throw new ApiError(409, 'ORDER_NOT_SETTLED', '订单尚未到账');
      if (!paymentProvider?.refund || !evaluatePaymentCapability({ provider: paymentProvider }).can_refund) throw new ApiError(409, 'PAYMENT_REFUND_UNIMPLEMENTED', '退款通道未配置');
      if (o.refund_status === 'processing') return o;
      sweepExpiredLots(data, ctx.tenantId, clock(), { initialCredits });
      const credits = refundableCreditsForOrder(data, ctx.tenantId, o.id);
      if (!credits) throw new ApiError(409, 'NO_REFUNDABLE_CREDITS', '没有可退额度');
      o.refund_credits = credits; o.refund_amount_cents = Math.min(o.price_cents, Math.floor(o.price_cents * credits / o.credits));
      if (!o.refund_amount_cents) throw new ApiError(409, 'REFUND_AMOUNT_ZERO', '可退金额为零');
      o.refund_out_refund_no = 'RF_' + randomBytes(12).toString('hex');
      o.refund_status = 'processing'; o.refund_started_at = new Date(clock()).toISOString(); o.refund_allocations = [];
      for (const lot of Object.values(data.credit_lots).filter(l => l.tenant_id === ctx.tenantId && l.source_order_id === o.id)) {
        const amount = Math.max(0, lot.total - lot.consumed - lot.reserved - lot.expired - (lot.revoked ?? 0) - (lot.refund_frozen ?? 0));
        if (!amount) continue;
        lot.refund_frozen = (lot.refund_frozen ?? 0) + amount;
        data.credit_accounts[ctx.tenantId].available -= amount;
        o.refund_allocations.push({ lot_id: lot.id, amount });
      }
      return o;
    });
    let result;
    try {
      // 同一退款号重入安全；未知响应保留冻结，之后通过查退款补偿。
      result = await paymentProvider.refund({ out_trade_no: order.out_trade_no, out_refund_no: order.refund_out_refund_no,
        refund_amount_cents: order.refund_amount_cents, total_amount_cents: order.price_cents, reason: body.reason ?? '用户申请退款' });
    } catch (error) {
      await store.mutate(data => { data.billing_orders[order.id].refund_error = error.message; });
      throw new ApiError(502, 'PAYMENT_REFUND_FAILED', '退款结果尚未确定，权益保持冻结，请刷新订单查询');
    }
    const updated = await store.mutate(data => { const o = data.billing_orders[order.id]; finishRefund(data, o, result); return o; });
    send(200, { order: updated, refunded_credits: updated.refund_status === 'success' ? updated.refund_credits : 0, refund_amount_cents: updated.refund_amount_cents, balance: await store.read(data => balanceOf(data, ctx.tenantId, { initialCredits })) });
  }

  async function wechatNotifyRoute(ctx, req, send) {
    if (!paymentProvider?.verifyNotify) throw new ApiError(503, 'PAYMENT_UNAVAILABLE', '支付通道未配置');
    const body = (await readBody(req, 1024 * 1024)).toString('utf8');
    const verified = paymentProvider.verifyNotify({ headers: req.headers, body });
    if (!verified?.ok) throw new ApiError(401, 'PAYMENT_SIGNATURE_INVALID', '支付通知验签或解密失败');
    const result = verified.data;
    await store.mutate(data => {
      if (result?.out_refund_no) {
        const order = Object.values(data.billing_orders).find(o => o.refund_out_refund_no === result.out_refund_no);
        if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', '退款订单不存在');
        if (paymentProvider.identity && result.mchid !== paymentProvider.identity.mchid) throw new ApiError(400, 'PAYMENT_IDENTITY_MISMATCH', '退款商户不匹配');
        if (result.amount?.refund !== order.refund_amount_cents || result.amount?.total !== order.price_cents) throw new ApiError(400, 'REFUND_AMOUNT_MISMATCH', '退款金额不匹配');
        finishRefund(data, order, result); return;
      }
      const order = Object.values(data.billing_orders).find(o => o.out_trade_no && o.out_trade_no === result?.out_trade_no);
      if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', '支付订单不存在');
      if (result.trade_state === 'SUCCESS') settlePayment(data, order, result, 'wechat_callback');
      else if (['CLOSED', 'REVOKED', 'PAYERROR'].includes(result.trade_state) && order.status === 'pending_wechat_checkout') {
        order.status = 'wechat_' + result.trade_state.toLowerCase(); order.wechat_trade_state = result.trade_state;
      }
    });
    send(200, { code: 'SUCCESS', message: '成功' });
  }

  async function payBillingOrderRoute(ctx, orderId, send) {
    await requireAction(ctx, 'billing:manage');
    const order = await store.read(data => {
      const item = data.billing_orders?.[orderId] ?? null;
      if (!item || item.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '订单不存在');
      return item;
    });
    if (order.real_money !== true || order.pay_provider !== 'wechat_native') {
      throw new ApiError(409, 'ORDER_NOT_WECHAT', '该订单不涉及微信支付 Native 下单');
    }
    if (order.status !== 'pending_wechat_checkout') {
      throw new ApiError(409, 'ORDER_STATE_INVALID', `订单当前状态为 ${order.status}`);
    }
    const provider = paymentProvider;
    if (!provider?.createNativeOrder) throw new ApiError(501, 'PAYMENT_UNIMPLEMENTED', '支付 Provider 未配置');
    let result;
    try {
      result = await provider.createNativeOrder({
        out_trade_no: order.out_trade_no,
        description: `千图百炼 ${order.plan_snapshot.name} ${order.credits}张额度`,
        amount_cents: order.price_cents,
        attach: JSON.stringify({ order_id: order.id, tenant_id: ctx.tenantId }),
      });
    } catch (err) {
      throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', `下单失败：${err.message}`);
    }
    await store.mutate(data => {
      const o = data.billing_orders?.[order.id];
      if (!o) return;
      o.code_url = result.code_url ?? o.code_url;
      o.prepay_id = result.prepay_id ?? o.prepay_id;
      o.pay_qr = result.qr_code_url ?? o.pay_qr;
      o.wechat_trade_state = result.trade_state;
      o.updated_at = new Date(clock()).toISOString();
    });
    send(200, { order: { ...order, code_url: result.code_url }, provider: provider.id });
  }

  /** 查单。 */
  async function queryBillingOrderRoute(ctx, orderId, send) {
    await requireAction(ctx, 'billing:read');
    let order = await store.read(data => { const o = data.billing_orders[orderId];
      if (!o || o.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '订单不存在'); return o; });
    let result = null;
    if (order.refund_status === 'processing' && paymentProvider?.queryRefund) {
      result = await paymentProvider.queryRefund({ out_refund_no: order.refund_out_refund_no });
      order = await store.mutate(data => { const o = data.billing_orders[orderId]; finishRefund(data, o, result); return o; });
    } else if (order.out_trade_no && paymentProvider?.queryOrder) {
      result = await paymentProvider.queryOrder({ out_trade_no: order.out_trade_no });
      if (result.trade_state === 'SUCCESS') order = await store.mutate(data => settlePayment(data, data.billing_orders[orderId], result, 'query_order'));
    }
    send(200, { order, provider_state: result });
  }

  async function closeBillingOrderRoute(ctx, orderId, send) {
    await requireAction(ctx, 'billing:manage');
    const order = await store.read(data => {
      const item = data.billing_orders?.[orderId] ?? null;
      if (!item || item.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '订单不存在');
      return item;
    });
    if (!order.out_trade_no) {
      throw new ApiError(409, 'ORDER_NO_OUT_TRADE_NO', '订单无商户号，不能通过微信关单');
    }
    const provider = paymentProvider;
    if (!provider?.closeOrder) throw new ApiError(501, 'PAYMENT_UNIMPLEMENTED', '支付 Provider 未配置');
    let providerResult;
    try { providerResult = await provider.closeOrder({ out_trade_no: order.out_trade_no }); }
    catch (err) { throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', `关单失败：${err.message}`); }
    if (providerResult.trade_state === 'SUCCESS') providerResult = await provider.queryOrder({ out_trade_no: order.out_trade_no });
    const updatedOrder = await store.mutate(data => {
      const o = data.billing_orders?.[order.id];
      if (!o) return null;
      if (providerResult.trade_state === 'SUCCESS') return settlePayment(data, o, providerResult, 'close_order_race');
      if (providerResult.closed === false) throw new ApiError(409, 'ORDER_CLOSE_UNCONFIRMED', '关单未成功，请刷新订单查询支付结果');
      if (o.status === 'pending_wechat_checkout') {
        o.status = 'wechat_closed';
        o.wechat_trade_state = 'CLOSED';
        o.settled_at = new Date(clock()).toISOString();
      }
      return o;
    });
    send(200, { order: updatedOrder ?? order, provider_state: providerResult });
  }

  async function metricsRoute(ctx, send) {
    await requireAction(ctx, 'metrics:read');
    const payload = await store.read(data => buildObservabilitySnapshot({
      data,
      tenantId: ctx.tenantId,
      counters: metrics,
      startedAt,
      at: new Date(clock()).toISOString(),
      provider: publish.provider,
      balance: balanceOf(data, ctx.tenantId, { initialCredits }),
    }));
    send(200, payload);
  }

  // ---------- M12：租户级备份与恢复 ----------

  async function presentBlobNames() {
    try {
      const names = await readdir(path.join(store.dir, 'blobs'));
      return names.filter(name => !name.endsWith('.tmp'));
    } catch {
      return [];
    }
  }

  async function loadBackupFiles(ctx, backupId) {
    if (!/^bkp_[0-9a-f]{16}$/.test(backupId)) {
      throw new ApiError(400, 'BACKUP_ID_INVALID', '备份编号无效');
    }
    const record = await store.read(data => {
      const item = data.backups?.[backupId] ?? null;
      if (!item || item.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '备份不存在');
      return item;
    });
    let manifest = null;
    let snapshot = null;
    try {
      manifest = JSON.parse(await readFile(path.join(backupDirOf(backupId), 'manifest.json'), 'utf8'));
      snapshot = JSON.parse(await readFile(path.join(backupDirOf(backupId), 'data.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { record, manifest, snapshot };
  }

  async function createBackupRoute(ctx, send) {
    await requireAction(ctx, 'backup:manage');
    const backupId = newId('bkp');
    const createdAt = new Date(clock()).toISOString();
    const snapshot = await store.read(data => tenantSnapshot(data, ctx.tenantId));
    const manifest = buildBackupManifest({
      backupId, tenantId: ctx.tenantId, snapshot, createdAt, createdBy: ctx.actorId,
      formatVersion: BACKUP_FORMAT_VERSION,
    });
    const dir = backupDirOf(backupId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'data.json'), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const record = await store.mutate(data => {
      const item = {
        id: backupId,
        tenant_id: ctx.tenantId,
        format_version: manifest.format_version,
        data_sha256: manifest.data_sha256,
        blob_refs_sha256: manifest.blob_refs_sha256,
        counts: manifest.counts,
        blob_count: manifest.blob_refs.length,
        created_by: ctx.actorId,
        created_at: createdAt,
        restored_at: null,
      };
      data.backups[item.id] = item;
      return item;
    });
    send(201, {
      backup: record,
      manifest: {
        data_sha256: manifest.data_sha256, blob_refs_sha256: manifest.blob_refs_sha256,
        counts: manifest.counts, blob_refs: manifest.blob_refs.length,
      },
    });
  }

  async function listBackupsRoute(ctx, send) {
    await requireAction(ctx, 'backup:manage');
    const payload = await store.read(data => ({
      tenant_id: ctx.tenantId,
      backups: Object.values(data.backups ?? {})
        .filter(item => item.tenant_id === ctx.tenantId)
        .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at))),
    }));
    send(200, payload);
  }

  async function getBackupRoute(ctx, backupId, send) {
    await requireAction(ctx, 'backup:manage');
    const loaded = await loadBackupFiles(ctx, backupId);
    send(200, {
      backup: loaded.record,
      manifest: loaded.manifest
        ? {
          format_version: loaded.manifest.format_version, tenant_id: loaded.manifest.tenant_id,
          created_at: loaded.manifest.created_at, data_sha256: loaded.manifest.data_sha256,
          counts: loaded.manifest.counts, blob_refs: loaded.manifest.blob_refs.length,
        }
        : null,
    });
  }

  async function verifyBackupRoute(ctx, backupId, send) {
    await requireAction(ctx, 'backup:manage');
    const loaded = await loadBackupFiles(ctx, backupId);
    const presentBlobs = await presentBlobNames();
    const verdict = verifyBackupManifest({
      manifest: loaded.manifest, snapshot: loaded.snapshot, tenantId: ctx.tenantId, presentBlobs,
    });
    send(verdict.ok ? 200 : 409, {
      backup: loaded.record,
      ok: verdict.ok,
      issues: verdict.issues,
      checked: { blobs_present: presentBlobs.length },
    });
  }

  async function restoreBackupRoute(ctx, req, backupId, send) {
    await requireAction(ctx, 'backup:manage');
    const body = await readJson(req).catch(() => ({}));
    if (body.confirm !== true) {
      throw new ApiError(422, 'BACKUP_CONFIRM_REQUIRED', '恢复会覆盖本租户当前数据，必须显式确认（confirm: true）');
    }
    const loaded = await loadBackupFiles(ctx, backupId);
    const presentBlobs = await presentBlobNames();
    const verdict = verifyBackupManifest({
      manifest: loaded.manifest, snapshot: loaded.snapshot, tenantId: ctx.tenantId, presentBlobs,
    });
    if (!verdict.ok) {
      throw new ApiError(409, verdict.issues[0]?.code ?? 'BACKUP_INVALID', '备份校验未通过，未执行恢复', {
        issues: verdict.issues,
      });
    }
    const restored = await store.mutate(draft => {
      mergeTenantSnapshot(draft, loaded.snapshot, ctx.tenantId);
      const record = draft.backups?.[backupId] ?? null;
      if (record) {
        record.restored_at = new Date(clock()).toISOString();
        record.restored_by = ctx.actorId;
      }
      return { counts: loaded.manifest.counts };
    });
    send(200, {
      restored: true,
      backup_id: backupId,
      counts: restored.counts,
      notice: '仅恢复本租户数据；其他租户记录未被覆盖',
    });
  }

  // ---------- P3：修订建议（只给建议）与人工确认后的单步执行 ----------
  /**
   * 生成一份可读修订建议。服务端只做规划：不扣费、不改图、不写版本。
   * 报告必须仍然有效，避免拿旧证据去改图；建议重复请求复用同一条待确认记录。
   */
  async function createRevisionPlanRoute(ctx, req, runId, send) {
    const body = await readJson(req).catch(() => ({}));
    const reportId = String(body?.report_id ?? '').trim();
    if (!reportId) throw new ApiError(422, 'REPORT_REQUIRED', '修订规划需要指定质量报告');
    const input = await jobs.revisionPlanningInput(ctx, { runId, reportId });
    if (input.validity.validity !== 'current') {
      throw new ApiError(409, 'REPORT_STALE', '质量报告已失效，请重新检查后再规划修订', {
        validity: input.validity.validity,
        reasons: input.validity.reasons,
      });
    }
    const planRequest = buildRevisionRequest({
      project: input.project,
      run: input.run,
      deliverable: input.deliverable,
      report: input.report,
      truth: input.truth,
      spec: input.spec,
      brandKitVersion: input.kitVersion,
      providerCapabilities: provider.capabilities(),
      hasTextLayers: Array.isArray(input.version?.text_layers) && input.version.text_layers.length > 0,
      hasSubjectProtection: input.run?.subject_context?.available === true,
      compositeAvailable: input.run?.subject_context?.mode === 'composite',
      maxRounds: revisionMaxRounds,
    });
    const rules = await loadRefinerRules();
    const planning = await planRevisionAction({ planner: revisionPlanner, rules, request: planRequest });
    const view = presentRevisionPlan({ plan: planning, report: input.report });
    const createdAt = new Date(clock()).toISOString();
    const record = await store.mutate(data => {
      // 同一报告 + 同一商品上下文 + 同一成品版本只保留一条待确认建议，避免重复点击堆积
      const existing = Object.values(data.revision_plans ?? {}).find(item =>
        item.tenant_id === ctx.tenantId && item.run_id === runId
        && item.report_id === reportId && item.context_hash === planRequest.context_hash
        && item.source_version_id === planRequest.source_version_id && item.status === 'proposed');
      if (existing) return { ...existing, replayed: true };
      const item = {
        id: newId('rplan'),
        tenant_id: ctx.tenantId,
        project_id: input.run?.project_id ?? input.project?.id ?? null,
        run_id: runId,
        report_id: reportId,
        deliverable_id: input.deliverable?.deliverable_id ?? null,
        report_hash: planRequest.report_hash,
        context_hash: planRequest.context_hash,
        source_version_id: planRequest.source_version_id,
        artifact_hash: planRequest.artifact_hash,
        decision: view.decision,
        action: view.action,
        target_check_codes: [...view.target_check_codes],
        status: 'proposed',
        plan: view,
        planning: {
          status: planning.status,
          reason: planning.reason ?? null,
          rules_hash: planning.rules_hash ?? rules.rules_hash,
          model: planning.model ?? null,
          latency_ms: planning.latency_ms ?? null,
        },
        created_by: ctx.actorId,
        created_at: createdAt,
        executed_at: null,
        executed_by: null,
        child_run_id: null,
        execution: null,
      };
      data.revision_plans[item.id] = item;
      return { ...item, replayed: false };
    });
    send(record.replayed ? 200 : 201, {
      plan_id: record.id,
      plan: record.plan,
      run_id: runId,
      report_id: reportId,
      replayed: record.replayed === true,
      executed: false,
      // 只有通过校验/确定性兜底的动作才给出执行入口；超时或非法输出只能人工处理
      execution: {
        available: ['proposed', 'deterministic'].includes(record.plan?.status)
          && record.decision === 'propose_action'
          && EXECUTABLE_REVISION_ACTIONS.includes(record.action),
        action: record.action,
        executable_actions: [...EXECUTABLE_REVISION_ACTIONS],
        reason: !['proposed', 'deterministic'].includes(record.plan?.status)
          ? '规划未通过可信校验，请重试或人工处理'
          : (record.decision !== 'propose_action'
            ? '该建议不是可执行动作'
            : (EXECUTABLE_REVISION_ACTIONS.includes(record.action)
              ? null : `动作 ${record.action} 在本阶段没有安全执行入口`)),
      },
      note: '这是建议，不会自动改图或扣费；人工确认后才执行',
    });
  }

  async function listRevisionPlansRoute(ctx, runId, send) {
    const payload = await store.read(data => {
      const run = data.runs?.[runId] ?? null;
      if (!run || run.tenant_id !== ctx.tenantId) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
      const plans = Object.values(data.revision_plans ?? {})
        .filter(item => item.tenant_id === ctx.tenantId && item.run_id === runId)
        .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))
        .map(item => ({
          plan_id: item.id,
          report_id: item.report_id,
          deliverable_id: item.deliverable_id,
          decision: item.decision,
          action: item.action,
          target_check_codes: [...(item.target_check_codes ?? [])],
          status: item.status,
          executed: item.status === 'executed',
          child_run_id: item.child_run_id ?? null,
          created_at: item.created_at,
          executed_at: item.executed_at ?? null,
          plan: item.plan,
        }));
      return { run_id: runId, total: plans.length, plans };
    });
    send(200, payload);
  }

  /**
   * 人工确认执行：只接受可复用现有重生成流程的动作，执行前后都重新核对证据。
   * 幂等键 + 记录状态保证重复点击不会重复扣费。
   */
  async function executeRevisionPlanRoute(ctx, req, runId, planId, send) {
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (!idempotencyKey) {
      throw new ApiError(400, 'MISSING_IDEMPOTENCY_KEY', '修订执行必须提供 Idempotency-Key');
    }
    const body = await readJson(req).catch(() => ({}));
    if (body.confirm !== true) {
      throw new ApiError(428, 'CONFIRMATION_REQUIRED', '修订执行必须由人工显式确认（confirm: true）');
    }
    const record = await store.read(data => {
      const item = data.revision_plans?.[planId] ?? null;
      if (!item || item.tenant_id !== ctx.tenantId || item.run_id !== runId) {
        throw new ApiError(404, 'NOT_FOUND', '修订建议不存在');
      }
      return structuredClone(item);
    });
    if (record.status === 'executed') {
      return send(200, {
        plan_id: planId, plan: record.plan, child_run_id: record.child_run_id, version_id: record.execution?.version_id,
        executed: true, replayed: true, note: '同一确认已执行过，未重复提交',
      });
    }
    if (record.decision !== 'propose_action') {
      throw new ApiError(409, 'PLAN_NOT_EXECUTABLE', '该建议不是可执行动作，不能执行', {
        decision: record.decision,
      });
    }
    if (!['proposed', 'deterministic'].includes(record.plan?.status)) {
      throw new ApiError(409, 'PLAN_NOT_TRUSTED', '规划未通过可信校验，不能直接执行；请重试规划或人工处理', {
        status: record.plan?.status ?? null,
      });
    }
    if (!EXECUTABLE_REVISION_ACTIONS.includes(record.action)) {
      throw new ApiError(409, 'ACTION_NOT_EXECUTABLE',
        `动作 ${record.action} 在本阶段没有安全执行入口，请按建议人工处理`, {
          action: record.action,
          executable_actions: [...EXECUTABLE_REVISION_ACTIONS],
        });
    }
    // 执行前重新读取证据：报告仍有效、目标问题仍存在、商品上下文未漂移
    const input = await jobs.revisionPlanningInput(ctx, { runId, reportId: record.report_id });
    if (input.validity.validity !== 'current') {
      throw new ApiError(409, 'REPORT_STALE', '质量报告已失效，不能基于旧证据执行修订', {
        validity: input.validity.validity,
        reasons: input.validity.reasons,
      });
    }
    const targets = [...(record.target_check_codes ?? [])];
    const stillOpen = (input.report.checks ?? []).filter(item =>
      targets.includes(item.code) && (item.status === 'fail' || (item.status === 'unknown' && item.required === true)));
    if (stillOpen.length === 0) {
      throw new ApiError(409, 'TARGET_ALREADY_RESOLVED', '目标问题已不再失败，不需要执行修订', { targets });
    }
    if (record.context_hash && input.run?.product_context?.context_hash
      && input.run.product_context.context_hash !== record.context_hash) {
      throw new ApiError(409, 'CONTEXT_CHANGED', '商品上下文已变化，请重新规划修订', {
        planned: record.context_hash,
        current: input.run.product_context.context_hash,
      });
    }
    if (record.action === 'recompose_text') {
      if (!input.version || input.version.report_id !== record.report_id || !input.truth) {
        throw new ApiError(409, 'VERSION_CONFLICT', '请在当前选用版本上重新检查文字后再修复');
      }
      const factTexts = Object.fromEntries((input.truth.facts ?? [])
        .filter(fact => fact.confirmed === true)
        .map(fact => [fact.key, formatFactText(fact)]));
      const result = await jobs.recomposeVersionFacts({
        ctx, runId, deliverableId: record.deliverable_id, baseVersionId: input.version.id,
        factTexts, truthVersion: input.truth.version, note: '按已确认商品事实修复文字',
      });
      const plan = { ...record.plan, executed: true, version_id: result.version.id };
      await store.mutate(data => {
        const item = data.revision_plans[planId];
        item.status = 'executed';
        item.executed_at = new Date(clock()).toISOString();
        item.executed_by = ctx.actorId;
        item.execution = { action: record.action, idempotency_key: idempotencyKey, version_id: result.version.id };
        item.plan = plan;
      });
      return send(201, {
        plan_id: planId, plan, version_id: result.version.id, activated: result.activated,
        executed: true, requires_recheck: true,
      });
    }
    const revisionInstruction = compileRevisionInstruction({
      actions: stillOpen.map(check => ({
        code: check.code,
        instruction: record.plan.instruction,
        region: check.evidence?.region ?? null,
      })),
      preserveChecks: (input.report.checks ?? []).filter(check => check.status === 'pass'),
    });
    const sourceVersionId = record.source_version_id?.startsWith('ver_') ? record.source_version_id : null;
    const { created, prepared } = await launchRegeneration({
      ctx, sourceRunId: runId, deliverableId: record.deliverable_id, revisionInstruction,
      sourceVersionId, idempotencyKey,
    });
    const executedAt = new Date(clock()).toISOString();
    await store.mutate(data => {
      const item = data.revision_plans?.[planId];
      if (!item) return null;
      item.status = 'executed';
      item.executed_at = executedAt;
      item.executed_by = ctx.actorId;
      item.child_run_id = created.run.id;
      item.execution = {
        idempotency_key: idempotencyKey,
        quote_id: prepared.quote.quote_id,
        action: record.action,
        report_id: record.report_id,
        requires_recheck: true,
        note: '执行后必须等待新任务完成并重新检查，比较通过项是否退步',
      };
      item.plan = { ...item.plan, executed: true, executed_at: executedAt, child_run_id: created.run.id };
      return null;
    });
    send(created.replayed ? 200 : 201, {
      plan_id: planId,
      plan: { ...record.plan, executed: true, child_run_id: created.run.id },
      child_run_id: created.run.id,
      quote_id: prepared.quote.quote_id,
      executed: true,
      requires_recheck: true,
      note: '已按确认提交单步重生成；新任务会重新评审，仍需人工比较通过项是否退步',
    });
  }

  function resolveSpecRecord(data, projectId, rawVersion) {
    const version = rawVersion === undefined || rawVersion === null || rawVersion === '' ? null : Number(rawVersion);
    if (version !== null && (!Number.isInteger(version) || version < 1)) {
      throw new ApiError(422, 'INVALID_SPEC_VERSION', 'spec 版本无效');
    }
    const candidates = Object.values(data.specs ?? {})
      .filter(item => item.project_id === projectId)
      .sort((left, right) => left.version - right.version);
    const spec = version === null ? candidates[candidates.length - 1] : candidates.find(item => item.version === version);
    if (!spec) throw new ApiError(404, 'NOT_FOUND', '未找到该版本的冻结生产配置');
    return spec;
  }

  function findProject(data, ctx, projectId) {
    const project = data.projects[projectId];
    if (!project || project.tenant_id !== ctx.tenantId) {
      throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    }
    return project;
  }

  // ---------- V2-W05：素材来源约束（R05 / C05 / C06；P0-03；T08） ----------

  /** 二进制上传的元数据走 query / 自定义头；body 只放真实文件字节。 */
  function v2AssetMeta(req) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const header = name => {
      const value = req.headers[name];
      return typeof value === 'string' ? value.trim() : '';
    };
    const pick = (queryKey, headerName) => query.get(queryKey) || header(headerName);
    return {
      spuId: pick('spu_id', 'x-v2-spu-id'),
      sourceType: pick('source_type', 'x-v2-source-type'),
      role: pick('role', 'x-v2-role'),
      authorization: pick('authorization', 'x-v2-authorization'),
      filename: pick('filename', 'x-v2-filename'),
      origin: pick('origin', 'x-v2-origin') || undefined,
      autoFillFacts: pick('auto_fill_facts', 'x-v2-auto-fill-facts') === 'true',
    };
  }

  /**
   * 先做元数据裁决（T08 的 AI 提权先于任何文件 IO），再读真实字节：
   * inspectImage 做文件头 + 尺寸的真实解码校验，sha256 内容寻址落盘。
   * 大小上限复用宿主 maxUploadBytes 做保护性截断，但明确是 V04 待冻结配置、非 V2 定案。
   */
  async function v2ReadUploadedImage(req, { validate = true } = {}) {
    const meta = v2AssetMeta(req);
    // 分段上传的 complete 只需文件校验，不重复裁决素材元数据；create/replace 必须完整裁决。
    if (validate) {
      v2Guard(validateAssetInput({
        spuId: meta.spuId, sourceType: meta.sourceType, role: meta.role,
        authorization: meta.authorization, origin: meta.origin,
        autoFillFacts: meta.autoFillFacts,
      }));
    }
    const buffer = await readBody(req, maxUploadBytes);
    const info = inspectImage(buffer);
    const declared = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (declared && declared !== 'application/octet-stream' && declared !== info.mime) {
      throw v2Fail('ASSET_FILE_INVALID', `声明类型 ${declared} 与真实文件类型 ${info.mime} 不一致`);
    }
    const extInName = meta.filename.includes('.')
      ? meta.filename.slice(meta.filename.lastIndexOf('.') + 1).toLowerCase() : '';
    const normalizedExt = extInName === 'jpeg' ? 'jpg' : extInName;
    if (normalizedExt && normalizedExt !== info.ext) {
      throw v2Fail('ASSET_FILE_INVALID', `文件名扩展名 .${extInName} 与真实类型 ${info.mime} 不一致`);
    }
    const hash = sha256(buffer);
    await store.putBlob(buffer, hash, info.ext);
    return {
      meta,
      file: {
        sha256: hash, ext: info.ext, mime: info.mime,
        size_bytes: buffer.length, width: info.width, height: info.height,
      },
    };
  }

  async function v2AssetRoute(ctx, req, rest, method, send) {
    // rest = ['v2', 'assets', ...]；slice(2) 后 parts[0] 为素材 id / 保留动作 / 'versions'。
    const parts = rest.slice(2);
    const at = clock();
    const JSON_ACTIONS = new Set(['references', 'validate-reference', 'fact-evidence', 'ai-references']);

    if (parts.length === 0) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      requireSession(ctx);
      if (method === 'POST') {
        await requireV2Operation(ctx, 'draft_and_produce');
        return v2CreateAssetRoute(ctx, req, send, at);
      }
      const query = new URL(req.url, 'http://localhost').searchParams;
      const result = await store.read(data => listV2Assets(data, ctx.tenantId, {
        spuId: query.get('spu_id') || null,
        sourceType: query.get('source_type') || null,
        role: query.get('role') || null,
        includeArchived: query.get('include_archived') === 'true',
      }));
      v2Guard(result);
      return send(200, { module: 'V2-W05', limits: V2_ASSET_LIMITS, ...result });
    }

    // 契约自描述端点：把「来源类型×职责正交 / 只有 succeeded 可引用 / AI 不提权」显式暴露。
    if (parts.length === 1 && parts[0] === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, {
        module: 'V2-W05', testing: true,
        source_types: SOURCE_TYPES, source_type_labels: SOURCE_TYPE_LABELS,
        asset_roles: V2_ASSET_ROLES, asset_role_labels: V2_ASSET_ROLE_LABELS,
        upload_states: UPLOAD_STATES, referenceable_state: REFERENCEABLE_STATE,
        fact_source_type: FACT_SOURCE_TYPE, merchant_origin: MERCHANT_ORIGIN, ai_origin: AI_ORIGIN,
        tables: ASSET_TABLES, limits: V2_ASSET_LIMITS,
        note: '来源类型与职责是正交维度；只有 succeeded 版本可引用；AI 内容不得写入正式商品素材或升级为事实依据；格式/大小/数量上限属 V04 待冻结配置',
      });
    }

    // 私有内容：/api/v2/assets/versions/:vid/content
    if (parts.length === 3 && parts[0] === 'versions' && parts[2] === 'content') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return v2AssetContentRoute(ctx, parts[1], send);
    }
    // 单版本详情：/api/v2/assets/versions/:vid
    if (parts.length === 2 && parts[0] === 'versions') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const version = await store.read(data => getVersion(data, ctx.tenantId, parts[1]));
      if (!version) throw v2Fail('ASSET_VERSION_NOT_FOUND');
      return send(200, { module: 'V2-W05', version });
    }

    if (parts.length === 1 && JSON_ACTIONS.has(parts[0])) {
      if ((method === 'GET' || method === 'HEAD') && parts[0] === 'ai-references') {
        requireSession(ctx);
        const result = await store.read(data => listAiReferences(data, ctx.tenantId));
        v2Guard(result);
        return send(200, { module: 'V2-W05', ...result });
      }
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2AssetJsonActionRoute(ctx, req, parts[0], send, at);
    }

    const assetId = parts[0];
    if (parts.length === 1) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => {
        const asset = getAsset(data, ctx.tenantId, assetId);
        return asset ? { ok: true, asset: presentAsset(data, asset) } : { ok: false, code: 'ASSET_NOT_FOUND' };
      });
      v2Guard(result);
      return send(200, { module: 'V2-W05', asset: result.asset });
    }
    if (parts.length === 2 && parts[1] === 'versions') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => listVersions(data, ctx.tenantId, assetId));
      v2Guard(result);
      return send(200, { module: 'V2-W05', ...result });
    }
    if (parts.length === 2 && parts[1] === 'references') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => listDependencies(data, ctx.tenantId, { assetId }));
      v2Guard(result);
      return send(200, { module: 'V2-W05', ...result });
    }
    if (parts.length === 2 && parts[1] === 'replace') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2ReplaceAssetRoute(ctx, req, assetId, send, at);
    }
    // R05 分段上传：begin 只签发 validating 版本（不可引用），complete 才标 succeeded，fail 标失败。
    if (parts.length === 2 && parts[1] === 'begin') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2BeginUploadRoute(ctx, req, assetId, send, at);
    }
    if (parts.length === 4 && parts[1] === 'versions' && parts[3] === 'complete') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2CompleteUploadRoute(ctx, req, assetId, parts[2], send, at);
    }
    if (parts.length === 2 && parts[1] === 'archive') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'archive_assets');
      return v2ArchiveAssetRoute(ctx, req, assetId, send, at);
    }
    if (parts.length === 2 && parts[1] === 'fail') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      return v2FailAssetRoute(ctx, req, assetId, send, at);
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function v2CreateAssetRoute(ctx, req, send, at) {
    const { meta, file } = await v2ReadUploadedImage(req);
    const actor = principalOf(ctx);
    const result = await store.mutate(data => {
      const created = v2Guard(createSourceAsset(data, {
        tenantId: ctx.tenantId, spuId: meta.spuId, sourceType: meta.sourceType,
        role: meta.role, authorization: meta.authorization,
        origin: meta.origin, autoFillFacts: meta.autoFillFacts, actorId: actor, at,
      }));
      const begun = v2Guard(beginAssetUpload(data, {
        tenantId: ctx.tenantId, assetId: created.asset_id,
        filename: meta.filename, actorId: actor, at,
      }));
      const done = v2Guard(completeAssetUpload(data, {
        tenantId: ctx.tenantId, assetId: created.asset_id,
        versionId: begun.version_id, file, actorId: actor, at,
      }));
      return { ok: true, asset: presentAsset(data, done.asset), version: done.version };
    });
    send(201, { module: 'V2-W05', testing: true, limits: V2_ASSET_LIMITS, ...result });
  }

  async function v2ReplaceAssetRoute(ctx, req, assetId, send, at) {
    const { meta, file } = await v2ReadUploadedImage(req);
    const result = await store.mutate(data => {
      const replaced = v2Guard(replaceAssetVersion(data, {
        tenantId: ctx.tenantId, assetId, file,
        filename: meta.filename,
        authorization: meta.authorization || null,
        actorId: principalOf(ctx), at,
      }));
      return {
        ok: true, asset: presentAsset(data, replaced.asset),
        version: replaced.version, previous_version: replaced.previous_version,
        note: '旧版本记录与文件未改写，历史引用仍指向原 version_id',
      };
    });
    send(201, { module: 'V2-W05', testing: true, ...result });
  }

  async function v2ArchiveAssetRoute(ctx, req, assetId, send, at) {
    const body = await readJson(req);
    const result = await store.mutate(data => {
      const archived = v2Guard(archiveAsset(data, {
        tenantId: ctx.tenantId, assetId, reason: body?.reason,
        actorId: principalOf(ctx), at,
      }));
      return {
        ok: true, asset: presentAsset(data, archived.asset),
        dependent_count: archived.dependent_count,
        physical_delete: archived.physical_delete, note: archived.note,
      };
    });
    send(200, { module: 'V2-W05', ...result });
  }

  async function v2FailAssetRoute(ctx, req, assetId, send, at) {
    const body = await readJson(req);
    const result = await store.mutate(data => v2Guard(failAssetUpload(data, {
      tenantId: ctx.tenantId, assetId, versionId: body?.version_id,
      reason: body?.reason, actorId: principalOf(ctx), at,
    })));
    send(200, { module: 'V2-W05', version: result.version });
  }

  /** 分段上传第一步：签发 validating 版本，此时不可被任务或报价引用。 */
  async function v2BeginUploadRoute(ctx, req, assetId, send, at) {
    const body = await readJson(req);
    const result = await store.mutate(data => v2Guard(beginAssetUpload(data, {
      tenantId: ctx.tenantId, assetId, filename: body?.filename,
      actorId: principalOf(ctx), at,
    })));
    send(201, {
      module: 'V2-W05', version: result.version,
      note: '版本处于 validating，尚不可被任务引用；需服务端完成文件校验后才标 succeeded',
    });
  }

  /** 分段上传完成：只做真实文件校验，把已签发的版本标 succeeded 并推进当前指针。 */
  async function v2CompleteUploadRoute(ctx, req, assetId, versionId, send, at) {
    const { file } = await v2ReadUploadedImage(req, { validate: false });
    const result = await store.mutate(data => {
      const done = v2Guard(completeAssetUpload(data, {
        tenantId: ctx.tenantId, assetId, versionId, file,
        actorId: principalOf(ctx), at,
      }));
      return { ok: true, version: done.version, asset: presentAsset(data, done.asset) };
    });
    send(200, { module: 'V2-W05', ...result });
  }

  async function v2AssetJsonActionRoute(ctx, req, action, send, at) {
    const body = await readJson(req);
    const tenantId = ctx.tenantId;
    const actor = principalOf(ctx);
    if (action === 'references') {
      const result = await store.mutate(data => v2Guard(recordDependency(data, {
        tenantId, versionId: body?.version_id,
        consumerType: body?.consumer_type, consumerId: body?.consumer_id,
        purpose: body?.purpose, sourceSpuId: body?.source_spu_id,
        targetSpuId: body?.target_spu_id,
        conflictChecked: Boolean(body?.conflict_checked),
        conflictNote: body?.conflict_note, actorId: actor, at,
      })));
      return send(201, { module: 'V2-W05', dependency: result.dependency });
    }
    if (action === 'validate-reference') {
      const result = await store.read(data => assertReferenceable(data, tenantId,
        body?.version_ids ?? [], {
          purpose: body?.purpose, targetSpuId: body?.target_spu_id,
          conflictChecked: Boolean(body?.conflict_checked), at,
        }));
      v2Guard(result);
      return send(200, { module: 'V2-W05', ...result });
    }
    if (action === 'fact-evidence') {
      const result = await store.read(data => assertFactEvidence(data, tenantId, body?.version_ids ?? []));
      v2Guard(result);
      return send(200, { module: 'V2-W05', ...result });
    }
    if (action === 'ai-references') {
      const result = await store.mutate(data => v2Guard(recordAiReference(data, {
        tenantId, contentVersionId: body?.content_version_id,
        sourceSpuId: body?.source_spu_id, purpose: body?.purpose,
        consumerTaskId: body?.consumer_task_id, actorId: actor, at,
      })));
      return send(201, { module: 'V2-W05', reference: result.reference });
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  async function v2AssetContentRoute(ctx, versionId, send) {
    const ref = await store.read(data => assetContentRef(data, ctx.tenantId, versionId));
    if (!ref) throw new ApiError(404, 'NOT_FOUND', '素材版本内容不存在或不可访问');
    const blob = await store.readBlob(ref.sha256, ref.ext);
    if (!blob) throw new ApiError(410, 'CONTENT_MISSING', '素材文件已不可用，请重新上传');
    // 私有交付：不带公开 Content-Disposition、不设可缓存头，越权在 assetContentRef 已按 404 处理。
    send(200, blob, ref.mime, { 'Cache-Control': 'no-store', 'X-V2-Private-Asset': 'true' });
  }

  // ============ V2-W06：游客会话、注册认领迁移与清理互斥 ============
  function guestTokenOf(req) {
    const raw = req.headers['x-guest-token'];
    return typeof raw === 'string' ? raw.trim() : '';
  }

  function guestV2Guard(result) {
    if (result?.ok) return result;
    throw v2Fail(result?.code ?? 'INTERNAL_ERROR');
  }

  async function guestReadBody(req) {
    try {
      const body = await readJson(req);
      return body && typeof body === 'object' ? body : {};
    } catch {
      return {}; // 创建会话允许无 body
    }
  }

  /** 未登录的游客公开端点：自备 Origin + 凭证哈希校验，不使用 demo 身份、不复制鉴权旁路。 */
  async function guestPublicRoute(req, rest, method, send) {
    const at = new Date(clock());
    if (rest.length === 3) {
      requireMethod(method, ['POST']);
      assertSameOrigin(req);
      const body = await guestReadBody(req);
      const result = await store.mutate(data => v2MakeGuestSession(data, {
        limits: guestLimits, at,
        source: body?.source ?? undefined,
        clientTag: body?.client_tag ?? null,
      }));
      guestV2Guard(result);
      return send(201, {
        module: 'V2-W06', testing: true,
        guest_id: result.guest_id,
        token: result.token,
        expires_at: result.expires_at,
        limits: result.session.limits,
        note: '明文凭证只在此响应出现一次，请保存用于刷新恢复与注册认领；会话 ID 本身不是访问凭证。',
      });
    }
    const guestId = rest[3];
    const token = guestTokenOf(req);
    if (rest.length === 4) {
      requireMethod(method, ['GET', 'HEAD']);
      // 用 mutate 而非 read：过期要把 session.status/cleanup_pending 真正落盘，
      // 否则「过期先禁止新生产并进入清理待办」只停留在只读副本上。
      const result = await store.mutate(data => {
        const resolved = v2ResolveGuestByToken(data, guestId, token, at);
        if (!resolved.ok) return resolved;
        return { ok: true, session: v2PresentGuestSession(resolved.session, at), state: resolved.status };
      });
      guestV2Guard(result);
      return send(200, { module: 'V2-W06', ...result });
    }
    if (rest.length === 5 && rest[4] === 'items') {
      if (method === 'POST') {
        assertSameOrigin(req);
        const body = await guestReadBody(req);
        const result = await store.mutate(data => v2AddGuestItem(data, {
          guestId, token, kind: body?.kind, payload: body?.payload ?? {},
          objectKey: body?.object_key ?? null, sha256Hex: body?.sha256 ?? null, at,
        }));
        guestV2Guard(result);
        return send(201, { module: 'V2-W06', item: result.item });
      }
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      const result = await store.read(data => v2ListGuestItems(data, guestId, token, at));
      guestV2Guard(result);
      return send(200, { module: 'V2-W06', ...result });
    }
    if (rest.length === 5 && rest[4] === 'manifest') {
      requireMethod(method, ['GET', 'HEAD']);
      const result = await store.read(data => v2GuestMigrationManifest(data, guestId, token, at));
      guestV2Guard(result);
      return send(200, { module: 'V2-W06', ...result });
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  /** 登录后的游客能力：认领迁移、迁移查询、清理触发。统一主链 + requireV2Operation。 */
  async function v2GuestRoute(ctx, req, rest, method, send) {
    const at = new Date(clock());
    const parts = rest.slice(2);
    if (parts.length === 1 && parts[0] === 'claims') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await guestReadBody(req);
      const guestId = String(body?.guest_id ?? '').trim();
      const token = guestTokenOf(req);
      // 锁定会话 → 建 migration_job → 断点续跑迁移必须在同一个 store.mutate draft 内，
      // 避免「清理与认领并发」出现 TOCTOU（T02）。
      const result = await store.mutate(data => {
        const planned = v2PlanGuestClaim(data, {
          guestId, token, accountId: ctx.accountId, tenantId: ctx.tenantId,
          targetWorkspaceType: body?.target_workspace_type ?? 'personal',
          shopTransferConfirmed: Boolean(body?.shop_transfer_confirmed),
          claimKey: body?.claim_key ?? null, at,
        });
        if (!planned.ok) return planned;
        const applied = v2ApplyMigration(data, {
          migrationId: planned.migration.migration_id, accountId: ctx.accountId,
          at, taskStates: body?.task_states ?? null,
        });
        return {
          ok: true,
          migration: v2PresentMigration(v2GetMigration(data, planned.migration.migration_id)),
          claim_idempotent: Boolean(planned.idempotent),
          migration_result: {
            ok: Boolean(applied.ok), code: applied.code ?? null,
            deferred: Boolean(applied.deferred),
            mapped_count: applied.mapped_count ?? null,
          },
        };
      });
      guestV2Guard(result);
      return send(result.claim_idempotent ? 200 : 201, { module: 'V2-W06', ...result });
    }
    if (parts.length === 2 && parts[0] === 'migrations') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const migration = await store.read(data => v2GetMigration(data, parts[1]));
      // 跨账户按 404 处理，不泄漏迁移任务存在性。
      if (!migration || migration.account_id !== ctx.accountId) {
        throw new ApiError(404, 'NOT_FOUND', '接口不存在');
      }
      return send(200, { module: 'V2-W06', migration: v2PresentMigration(migration) });
    }
    if (parts.length === 1 && parts[0] === 'cleanup') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'archive_assets');
      const body = await guestReadBody(req);
      const result = await store.mutate(data => v2RunGuestCleanup(data, {
        at, guestIds: Array.isArray(body?.guest_ids) ? body.guest_ids : null,
        confirm: Boolean(body?.confirm),
      }));
      guestV2Guard(result);
      return send(200, { module: 'V2-W06', ...result });
    }
    if (parts.length === 1 && parts[0] === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, {
        module: 'V2-W06', testing: true,
        limits: guestLimits, item_kinds: V2_GUEST_ITEM_KINDS, tables: V2_GUEST_TABLES,
        note: '游客保留期/上传与调用限额属 V04 待冻结配置；会话 ID 不是访问凭证，需保存明文凭证用于刷新恢复与注册认领。',
      });
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ==================== V2.0 W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 到期降级 ====================
  // 全部走统一主链（resolveContext → assertSameOrigin → assertCsrf → requireAction），
  // 写裁决在端点内 requireV2Operation('billing_and_refund')（矩阵仅 shop_owner 为 true）；
  // 函数声明（hoist）确保在提前 return publish 之后仍可访问，不新增前置鉴权旁路。
  // 所有写操作包在单个 store.mutate 且在 mutate 内 v2Guard 抛错整体回滚。
  // 支付 Provider 用 W09 自带确定性沙盒替身（不依赖 env、不产生真实费用、不接真实收款）；
  // 回调报文由服务端 verifyNotify 产出 verified，客户端不能直接声明 ok:true 绕过核验。

  function v2W09At() {
    return new Date(clock());
  }

  /** W09 支付 Provider：默认沙盒替身；宿主注入真实 Provider 时由领域层拒绝。 */
  function v2W09Provider() {
    return paymentProvider ?? v2MakeSandboxPaymentProvider();
  }

  function v2W09Limit(query) {
    return clampInt(Number(query.get('limit')), 1, 200, 100);
  }

  /** 故障注入只在宿主显式开启 allowScenarioInjection 时生效（演示/测试环境）。 */
  function v2W09Scenario(body, key, fallback = null) {
    return allowScenarioInjection ? (body?.[key] ?? fallback) : fallback;
  }

  async function v2SubscriptionRoute(ctx, req, rest, method, send) {
    const at = v2W09At();
    const parts = rest.slice(1); // ['subscription', <section>, <id?>, <action?>]
    const section = parts[1];
    const query = new URL(req.url, 'http://localhost').searchParams;
    const tenantId = ctx.tenantId;
    const actorId = ctx.actorId;

    // ---- 契约（只读）：规则版本、表、状态机、未冻结字段与如实边界 ----
    if (parts.length === 2 && section === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const caps = typeof v2W09Provider()?.capabilities === 'function'
        ? v2W09Provider().capabilities() : {};
      return send(200, {
        ...v2SubscriptionContract({
          mode: v2W09Provider()?.id ?? 'v2_sandbox_payment',
          acceptance: caps.acceptance ?? 'simulated_only',
        }),
      });
    }

    // ---- 套餐配置版本 ----
    if (section === 'plans' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      if (method === 'GET' || method === 'HEAD') {
        requireSession(ctx);
        const result = await store.read(data => v2ListPlanVersions(data, tenantId, { limit: v2W09Limit(query) }));
        return send(200, { module: 'V2-W09', testing: true, ...result });
      }
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const body = await readJson(req);
      const result = await store.mutate(data => v2Guard(v2UpsertPlanVersion(data, {
        tenantId,
        planKey: body?.plan_key,
        displayName: body?.display_name ?? '',
        kind: body?.kind ?? 'subscription',
        // 沙盒剖面只接受宿主注入；未注入即「未冻结配置」，不可结账。
        sandboxProfile: v2W09Scenario(body, 'sandbox_profile', null),
        terms: body?.terms ?? '',
        actorId, at,
      })));
      return send(201, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'plans' && parts.length === 3) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetPlanVersion(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code); // 跨租户一律 404，不泄漏存在性
      return send(200, { module: 'V2-W09', ...result });
    }

    // ---- 订单 ----
    if (section === 'orders' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      if (method === 'GET' || method === 'HEAD') {
        requireSession(ctx);
        const result = await store.read(data => v2ListSubscriptionOrders(data, tenantId, { limit: v2W09Limit(query) }));
        return send(200, { module: 'V2-W09', testing: true, ...result });
      }
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const body = await readJson(req);
      const result = await store.mutate(data => v2Guard(v2CreateSubscriptionOrder(data, {
        tenantId, planId: body?.plan_id, actorId, at,
      })));
      return send(201, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'orders' && parts.length === 3) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetSubscriptionOrder(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W09', ...result });
    }
    if (section === 'orders' && parts.length === 4 && parts[3] === 'checkout') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const result = await store.mutate(data => v2Guard(v2RequestSubscriptionCheckout(data, {
        tenantId, orderId: parts[2], provider: v2W09Provider(), actorId, at,
      })));
      return send(201, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'orders' && parts.length === 4 && parts[3] === 'notify') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      // 原始回调报文 → 服务端 verifyNotify 产出 verified（客户端不能声明 ok:true 绕过）。
      // legacy 真实支付回调的前置验签是唯一例外，本端点不复制该旁路，仍走统一主链。
      const raw = (await readBody(req, 1024 * 1024)).toString('utf8');
      const provider = v2W09Provider();
      const verified = typeof provider.verifyNotify === 'function'
        ? provider.verifyNotify({ headers: req.headers, body: raw }) : null;
      // T13：错误回调（假签名/错金额/错币种/错配置/错归属/缺交易号/交易号复用）是
      // **正常业务结果**，核验链已把 notify_received / notify_rejected 写进 draft，
      // 必须落盘作 append-only 审计，不能用 v2Guard 在 mutate 内抛错整体回滚吞掉证据
      // （store.mutate 在 mutator 抛错时不 persist）。沿用 W07 EXPORT_FAILED 范式：
      // 先 mutate 落盘，再在 mutate 之外抛统一错误体，HTTP 状态码与错误体格式不变。
      const result = await store.mutate(data => v2SettlePaymentNotification(data, {
        tenantId, orderId: parts[2], verified, actorId, at,
      }));
      if (!result.ok) {
        const details = { ...result };
        delete details.ok;
        delete details.code;
        throw v2Fail(result.code, undefined, Object.keys(details).length ? details : undefined);
      }
      return send(200, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'orders' && parts.length === 4 && parts[3] === 'refund') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const body = await readJson(req).catch(() => ({}));
      // 故障注入：可让沙盒 refund 返回未知/异常状态，验证 reconcile_required 不盲重试。
      const provider = v2W09Provider();
      const injectedStatus = v2W09Scenario(body, 'inject_refund_status', null);
      const effectiveProvider = injectedStatus
        ? { ...provider, refund: args => ({ ...provider.refund?.(args), status: String(injectedStatus) }) }
        : provider;
      const result = await store.mutate(data => v2Guard(v2RequestSubscriptionRefund(data, {
        tenantId, orderId: parts[2], reason: body?.reason ?? '',
        provider: effectiveProvider, actorId, at,
      })));
      return send(200, { module: 'V2-W09', testing: true, ...result });
    }

    // ---- 到期降级裁决 ----
    if (section === 'expiry' && parts.length === 3 && parts[2] === 'evaluate') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const result = await store.mutate(data => v2Guard(v2EvaluateSubscriptionExpiry(data, {
        tenantId, actorId, at,
      })));
      return send(200, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'policy' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const operation = query.get('operation') ?? '';
      const result = await store.read(data => v2SubscriptionOperationAllowed(data, tenantId, operation, at));
      return send(200, {
        module: 'V2-W09', testing: true, operation,
        allowed_operations: [...V2_EXPIRED_ALLOWED_OPERATIONS],
        denied_operations: [...V2_EXPIRED_DENIED_OPERATIONS],
        ...result,
      });
    }

    // ---- 三账对账 ----
    if (section === 'reconciliations' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      if (method === 'GET' || method === 'HEAD') {
        requireSession(ctx);
        const result = await store.read(data => v2ListReconciliations(data, tenantId, { limit: v2W09Limit(query) }));
        return send(200, { module: 'V2-W09', testing: true, ...result });
      }
      requireSession(ctx);
      await requireV2Operation(ctx, 'billing_and_refund');
      const result = await store.mutate(data => v2Guard(v2BuildReconciliation(data, {
        tenantId, actorId, at,
      })));
      return send(201, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'reconciliations' && parts.length === 3) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetReconciliation(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W09', ...result });
    }

    // ---- 支付事件 / 权益周期（只读） ----
    if (section === 'events' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListPaymentEvents(data, tenantId, {
        orderId: query.get('order_id') || null, limit: v2W09Limit(query),
      }));
      return send(200, { module: 'V2-W09', testing: true, ...result });
    }
    if (section === 'entitlements' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListEntitlements(data, tenantId, { limit: v2W09Limit(query) }));
      return send(200, { module: 'V2-W09', testing: true, ...result });
    }

    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ==================== V2.0 W10：P0-09 存量迁移演练（T17 / T18 / 四类对账） ====================
  // 与 W01–W09 一样走统一主链；写裁决在端点内 requireV2Operation('dissolve_and_delete')
  // （矩阵仅 shop_owner 为 true；迁移/回滚属资产归属与不可逆动作，不新增 operation，
  // 以免改动 W01 契约键集合 test/v2-p0-01.js 的断言）。
  // route/helper 一律函数声明防 TDZ；写操作沿用 W07/W09 范式：领域函数先 mutate 落盘，
  // 失败在 mutate 之外抛统一错误体，避免回滚吞掉已写映射 / checkpoint 历史 / 原始证据。
  // 只写 4 张迁移演练表，不改写 legacy、不写业务 V2 表、不触碰生产 runtime/data.json。

  function v2W10At() {
    return new Date(clock()).toISOString();
  }

  /** 模拟 legacy 夹具；故障注入仅在宿主显式 allowScenarioInjection 时生效。 */
  function v2W10Fixture(body) {
    const options = allowScenarioInjection ? (body?.fixture_options ?? {}) : {};
    return v2MakeMigrationFixture({
      unknownOwner: Boolean(options.unknown_owner),
      unknownWorkspace: Boolean(options.unknown_workspace),
      missingVersion: Boolean(options.missing_version),
      imbalancedOrder: Boolean(options.imbalanced_order),
      hashMismatch: Boolean(options.hash_mismatch),
    });
  }

  function v2W10Plan(body) {
    return v2BuildMigrationPlan(v2W10Fixture(body), {
      jobId: body?.job_id ?? undefined, at: v2W10At(),
    });
  }

  function v2W10JobId(body, query) {
    const explicit = query.get('job_id') || body?.job_id;
    if (explicit) return explicit;
    const plan = v2W10Plan({});
    return plan.ok ? plan.job_id : '';
  }

  function v2W10Limit(query) {
    return clampInt(Number(query.get('limit')), 1, 200, 100);
  }

  function v2W10FailDetails(result) {
    const details = { ...result };
    delete details.ok;
    delete details.code;
    return Object.keys(details).length ? details : undefined;
  }

  async function v2MigrationRoute(ctx, req, rest, method, send) {
    const parts = rest.slice(1); // ['migration', <section>, <id?>, <action?>]
    const section = parts[1];
    const query = new URL(req.url, 'http://localhost').searchParams;
    const tenantId = ctx.tenantId;
    const actorId = ctx.actorId;
    const at = v2W10At();

    // ---- 契约（只读） ----
    if (parts.length === 2 && section === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, { ...v2MigrationContract() });
    }

    // ---- 映射计划（只读计算，不落盘） ----
    if (parts.length === 2 && section === 'plans') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'dissolve_and_delete');
      const body = await readJson(req).catch(() => ({}));
      const plan = v2W10Plan(body);
      if (!plan.ok) throw v2Fail(plan.code, undefined, v2W10FailDetails(plan));
      return send(200, { module: 'V2-W10', testing: true, rehearsal: true, plan });
    }

    // ---- 批次应用 / 失败重跑（T17） ----
    if (section === 'batches' && parts.length === 4 && (parts[3] === 'apply' || parts[3] === 'rerun')) {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'dissolve_and_delete');
      const body = await readJson(req).catch(() => ({}));
      const plan = v2W10Plan(body);
      if (!plan.ok) throw v2Fail(plan.code, undefined, v2W10FailDetails(plan));
      const base = { jobId: plan.job_id, batchId: parts[2], plan, tenantId, actorId, at };
      const injectFailure = parts[3] === 'apply' && allowScenarioInjection
        && Boolean(body?.inject_failure);
      const result = parts[3] === 'apply'
        ? await store.mutate(data => v2ApplyMigrationBatch(data, { ...base, injectFailure }))
        : await store.mutate(data => v2RerunMigrationBatch(data, { ...base }));
      if (!result.ok) throw v2Fail(result.code, undefined, v2W10FailDetails(result));
      return send(200, { module: 'V2-W10', testing: true, rehearsal: true, ...result });
    }

    // ---- 四类对账报告 ----
    if (parts.length === 2 && section === 'verify') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'dissolve_and_delete');
      const body = await readJson(req).catch(() => ({}));
      const plan = v2W10Plan(body);
      if (!plan.ok) throw v2Fail(plan.code, undefined, v2W10FailDetails(plan));
      const result = await store.mutate(data => v2VerifyMigration(data, {
        jobId: plan.job_id, plan, actorId, at,
      }));
      if (!result.ok) throw v2Fail(result.code, undefined, v2W10FailDetails(result));
      return send(200, { module: 'V2-W10', testing: true, rehearsal: true, ...result });
    }

    // ---- 增量切换 / 回滚演练（T18） ----
    if (parts.length === 2 && (section === 'cutover' || section === 'rollback')) {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'dissolve_and_delete');
      const body = await readJson(req).catch(() => ({}));
      const jobId = v2W10JobId(body, query);
      const newWrites = section === 'rollback' && Array.isArray(body?.new_writes) ? body.new_writes : [];
      const result = await store.mutate(data => (section === 'cutover'
        ? v2SimulateCutover(data, { jobId, actorId, at })
        : v2PlanRollback(data, { jobId, actorId, at, newWrites })));
      if (!result.ok) throw v2Fail(result.code, undefined, v2W10FailDetails(result));
      return send(200, { module: 'V2-W10', testing: true, rehearsal: true, ...result });
    }

    // ---- 只读查询：作业 / 映射 / 隔离队列 / 断点 / 报告（跨租户一律 404 不泄漏存在性） ----
    if (parts.length === 2 && section === 'jobs') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListMigrationJobs(data, tenantId, { limit: v2W10Limit(query) }));
      return send(200, { module: 'V2-W10', testing: true, ...result });
    }
    if (parts.length === 3 && section === 'jobs') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetMigrationJob(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W10', ...result });
    }
    if (parts.length === 2 && section === 'maps') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListMigrationMaps(data, tenantId, v2W10JobId({}, query), {
        status: query.get('status') || null, limit: v2W10Limit(query),
      }));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W10', testing: true, ...result });
    }
    if (parts.length === 2 && section === 'quarantine') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListMigrationQuarantine(data, tenantId, v2W10JobId({}, query)));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W10', testing: true, ...result });
    }
    if (parts.length === 2 && section === 'checkpoints') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListMigrationCheckpoints(data, tenantId, v2W10JobId({}, query)));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W10', testing: true, ...result });
    }
    if (parts.length === 2 && section === 'reports') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListMigrationReports(data, tenantId, { limit: v2W10Limit(query) }));
      return send(200, { module: 'V2-W10', testing: true, ...result });
    }
    if (parts.length === 3 && section === 'reports') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetMigrationReport(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W10', ...result });
    }

    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ==================== V2.0 W11：P0-10 前后端贯通切片（独立 V2 模块 + 3 张贯通表） ====================
  // 与 W01–W10 一样走统一主链（resolveContext → assertSameOrigin → assertCsrf → requireAction）；
  // 只读端点 requireSession，写端点叠加 requireV2Operation('draft_and_produce')；
  // 上线开关启用恒 403：业务失败先 mutate 落 append-only 审计、mutate 之外抛统一错误体
  // （W07/W09/W10 范式，避免 store.mutate 抛错整体回滚吞掉证据）。
  // 函数声明（hoist）确保在提前 return publish 之后仍可访问，不新增任何前置鉴权旁路。

  function v2W11At() {
    return new Date(clock()).toISOString();
  }

  function v2W11Limit(query) {
    return clampInt(Number(query.get('limit')), 1, 200, 50);
  }

  function v2W11SessionId(body, query) {
    return query.get('session_id') || body?.session_id || null;
  }

  function v2W11FailDetails(result) {
    const details = { ...result };
    delete details.ok;
    delete details.code;
    return Object.keys(details).length ? details : undefined;
  }

  async function v2ConsoleRoute(ctx, req, rest, method, send) {
    const parts = rest.slice(1); // ['console', <section>, <id?>, <action?>]
    const section = parts[1];
    const query = new URL(req.url, 'http://localhost').searchParams;
    const tenantId = ctx.tenantId;
    const actorId = ctx.actorId;
    const at = v2W11At();

    // ---- 契约 / 模块与 R12 页面清单（只读） ----
    if (parts.length === 2 && section === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, { ...v2ContinuityContract() });
    }
    if (parts.length === 2 && section === 'modules') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, { module: 'V2-W11', testing: true, ...v2ConsoleModules() });
    }

    // ---- 只读上线开关与监控状态 ----
    if (parts.length === 2 && section === 'rollout' && (method === 'GET' || method === 'HEAD')) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2RolloutState(data, { at }));
      return send(200, { module: 'V2-W11', ...result });
    }
    // 任何启用尝试恒拒 403：先落审计（mutate 内，不抛错），再在 mutate 之外抛统一错误体。
    if (parts.length === 3 && section === 'rollout' && parts[2] === 'enable' && method === 'POST') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      const body = await readJson(req).catch(() => ({}));
      const result = await store.mutate(data => v2AttemptRolloutEnable(data, {
        tenantId, actorId, at, sessionId: v2W11SessionId(body, query),
        scope: body?.scope ?? 'production_launch',
      }));
      throw v2Fail('CONSOLE_ROLLOUT_FORBIDDEN', undefined, v2W11FailDetails(result));
    }

    // ---- 刷新恢复：GET 只读快照；POST 打开/复用会话后重建 ----
    if (parts.length === 2 && section === 'recovery') {
      if (method === 'GET' || method === 'HEAD') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const resolved = await store.read(data => roleOf(data, ctx));
        const result = await store.read(data => v2BuildRecoverySnapshot(data, {
          tenantId, actorId, at, sessionId: v2W11SessionId({}, query),
          v2Role: normalizeV2Role(resolved?.role), mode: ctx.mode,
          errorCatalogCodes: Object.keys(ERROR_CATALOG),
        }));
        if (!result.ok) throw v2Fail(result.code);
        return send(200, { module: 'V2-W11', testing: true, ...result });
      }
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req).catch(() => ({}));
      const result = await store.mutate(data => {
        const opened = v2OpenConsoleSession(data, {
          tenantId, actorId, at, sessionId: v2W11SessionId(body, query),
        });
        if (!opened.ok) return opened;
        const resolved = roleOf(data, ctx);
        const snapshot = v2BuildRecoverySnapshot(data, {
          tenantId, actorId, at, sessionId: opened.session.id,
          v2Role: normalizeV2Role(resolved?.role), mode: ctx.mode,
          errorCatalogCodes: Object.keys(ERROR_CATALOG),
        });
        return { ...opened, snapshot };
      });
      if (!result.ok) throw v2Fail(result.code, undefined, v2W11FailDetails(result));
      return send(200, { module: 'V2-W11', testing: true, rehearsal: true, ...result });
    }

    // ---- 贯通会话（只读，跨租户 404） ----
    if (parts.length === 2 && section === 'sessions') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListConsoleSessions(data, tenantId, { limit: v2W11Limit(query) }));
      return send(200, { module: 'V2-W11', testing: true, ...result });
    }
    if (parts.length === 3 && section === 'sessions') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2GetConsoleSession(data, tenantId, parts[2]));
      if (!result.ok) throw v2Fail(result.code);
      return send(200, { module: 'V2-W11', ...result });
    }

    // ---- 非敏感 UI 草稿（GET 只读；PUT 幂等，按 tenant + actor 隔离） ----
    if (parts.length === 2 && section === 'drafts') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const result = await store.read(data => v2ListConsoleDrafts(data, tenantId, actorId, { limit: v2W11Limit(query) }));
      return send(200, { module: 'V2-W11', testing: true, ...result });
    }
    if (parts.length === 3 && section === 'drafts') {
      if (method === 'GET' || method === 'HEAD') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2GetConsoleDraft(data, tenantId, actorId, parts[2]));
        if (!result.ok) throw v2Fail(result.code);
        return send(200, { module: 'V2-W11', ...result });
      }
      requireMethod(method, ['PUT']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req).catch(() => ({}));
      const result = await store.mutate(data => v2PutConsoleDraft(data, {
        tenantId, actorId, at, key: parts[2], value: body?.value ?? null,
        sessionId: v2W11SessionId(body, query),
      }));
      if (!result.ok) throw v2Fail(result.code, undefined, v2W11FailDetails(result));
      return send(200, { module: 'V2-W11', testing: true, ...result });
    }

    // ---- 页面事件 append-only 审计 ----
    if (parts.length === 2 && section === 'events') {
      if (method === 'GET' || method === 'HEAD') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2ListConsoleEvents(data, tenantId, {
          limit: v2W11Limit(query), actorId,
        }));
        return send(200, { module: 'V2-W11', testing: true, ...result });
      }
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req).catch(() => ({}));
      const result = await store.mutate(data => v2RecordConsoleEvent(data, {
        tenantId, actorId, at, kind: body?.kind,
        payload: body?.payload ?? {}, sessionId: v2W11SessionId(body, query),
      }));
      if (!result.ok) throw v2Fail(result.code, undefined, v2W11FailDetails(result));
      return send(200, { module: 'V2-W11', testing: true, ...result });
    }

    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ==================== V2.0 W08：P0-05 基础文生图生产链（R07 / R08 基础 / T07） ====================
  // 全部走统一主链（resolveContext → assertSameOrigin → assertCsrf → requireAction），
  // 写裁决在端点内 requireV2Operation；函数声明（hoist）确保在提前 return publish 之后仍可访问。
  // 所有写操作包在单个 store.mutate 且在 mutate 内 v2Guard 抛错整体回滚，避免半成品作业落盘。
  // providerInfo 取自 createApi 闭包：默认 mock / simulated_only 可用；真实未验收 Provider
  // （mode≠mock 且 acceptance='not_verified'）由领域层 assertProviderReady 拒绝，不冒充真实模型交付。

  function v2W08At() {
    return new Date(clock());
  }

  /** 故障注入参数只在宿主显式开启 allowScenarioInjection 时生效（演示/测试环境）。 */
  function v2W08Scenario(body, key, fallback = null) {
    return allowScenarioInjection ? (body?.[key] ?? fallback) : fallback;
  }

  function v2W08Limit(query) {
    return clampInt(Number(query.get('limit')), 1, 200, 100);
  }

  async function v2ProductionRoute(ctx, req, rest, method, send) {
    const at = v2W08At();
    const parts = rest.slice(1); // ['production', <section>, <id?>, <action?>]
    const section = parts[1];
    const query = new URL(req.url, 'http://localhost').searchParams;

    // ---- 契约（只读）：能力矩阵、规则版本、表与如实边界 ----
    if (parts.length === 2 && section === 'contract') {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      return send(200, {
        module: 'V2-W08', testing: true,
        tables: [...V2_W08_TABLES],
        production_rule_version: V2_PRODUCTION_RULE_VERSION,
        review_rule_version: V2_REVIEW_RULE_VERSION,
        capability_matrix: Object.entries(V2_PRODUCTION_CAPABILITY_MATRIX)
          .map(([key, value]) => ({ key, ...value })),
        ...v2ProductionContract(providerInfo),
      });
    }

    // ---- 生产作业 ----
    if (section === 'jobs' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD', 'POST']);
      if (method === 'GET' || method === 'HEAD') {
        requireSession(ctx);
        const jobs = await store.read(data => v2ListProductionJobs(data, ctx.tenantId, { limit: v2W08Limit(query) }));
        return send(200, { module: 'V2-W08', jobs });
      }
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req);
      const result = await store.mutate(data => {
        const quote = data.v2_quotes?.[body?.quote_id] ?? null;
        if (!quote || quote.tenant_id !== ctx.tenantId) throw v2Fail('QUOTE_NOT_FOUND');
        // 传 v2_quotes 原始对象（含 input_snapshot），不用 presentQuote 脱敏视图。
        return v2Guard(v2CreateProductionJob(data, {
          tenantId: ctx.tenantId, quote, input: body?.input, providerInfo,
          requestedCapabilities: body?.requested_capabilities ?? [],
          skuScopeReason: body?.sku_scope_reason ?? '',
          factEvidenceRefs: body?.fact_evidence_refs ?? [],
          productSnapshot: body?.product_snapshot ?? null,
          actorId: ctx.actorId, at,
        }));
      });
      return send(201, { module: 'V2-W08', testing: true, ...result });
    }
    if (section === 'jobs' && parts.length === 3) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const job = await store.read(data => v2GetProductionJob(data, ctx.tenantId, parts[2]));
      if (!job) throw v2Fail('PRODUCTION_JOB_NOT_FOUND'); // 跨租户一律 404，不泄漏存在性
      return send(200, { module: 'V2-W08', job: v2PresentProductionJob(job) });
    }
    if (section === 'jobs' && parts.length === 4 && parts[3] === 'generate') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req);
      const result = await store.mutate(data => v2Guard(v2RunGeneration(data, {
        tenantId: ctx.tenantId, jobId: parts[2],
        failGeneration: Boolean(v2W08Scenario(body, 'fail_generation', false)),
        cost: v2W08Scenario(body, 'cost', null),
        maxAttempts: clampInt(v2W08Scenario(body, 'max_attempts', V2_MAX_GENERATION_ATTEMPTS),
          1, 10, V2_MAX_GENERATION_ATTEMPTS),
        actorId: ctx.actorId, at,
      })));
      return send(201, { module: 'V2-W08', testing: true, ...result });
    }
    if (section === 'jobs' && parts.length === 4 && parts[3] === 'review') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      await requireV2Operation(ctx, 'draft_and_produce');
      const body = await readJson(req);
      const result = await store.mutate(data => v2Guard(v2RunDeterministicReview(data, {
        tenantId: ctx.tenantId, jobId: parts[2],
        hardFactFailed: Boolean(v2W08Scenario(body, 'hard_fact_failed', false)),
        aestheticScore: v2W08Scenario(body, 'aesthetic_score', null),
        actorId: ctx.actorId, at,
      })));
      return send(201, { module: 'V2-W08', testing: true, ...result });
    }
    if (section === 'jobs' && parts.length === 4 && parts[3] === 'confirm') {
      requireMethod(method, ['POST']);
      requireSession(ctx);
      const { v2Role } = await requireV2Operation(ctx, 'publish_and_adopt');
      const body = await readJson(req);
      const result = await store.mutate(data => v2Guard(v2ConfirmProduction(data, {
        tenantId: ctx.tenantId, jobId: parts[2],
        reportId: body?.report_id ?? null,
        decision: body?.decision ?? 'adopt',
        reason: body?.reason ?? '',
        actorV2Role: v2Role, actorId: ctx.actorId, at,
      })));
      return send(200, { module: 'V2-W08', testing: true, ...result });
    }

    // ---- 生成记录 / 检查报告 / 内容产出（只读） ----
    if (section === 'generations' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const generations = await store.read(data => v2ListProductionGenerations(data, ctx.tenantId, {
        jobId: query.get('job_id') || null, limit: v2W08Limit(query),
      }));
      return send(200, { module: 'V2-W08', generations });
    }
    if (section === 'reviews' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const reviews = await store.read(data => v2ListProductionReviews(data, ctx.tenantId, {
        jobId: query.get('job_id') || null, limit: v2W08Limit(query),
      }));
      return send(200, { module: 'V2-W08', reviews });
    }
    if (section === 'outputs' && parts.length === 2) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const outputs = await store.read(data => v2ListProductionOutputs(data, ctx.tenantId, {
        jobId: query.get('job_id') || null, limit: v2W08Limit(query),
      }));
      return send(200, { module: 'V2-W08', outputs });
    }
    if (section === 'outputs' && parts.length === 3) {
      requireMethod(method, ['GET', 'HEAD']);
      requireSession(ctx);
      const output = await store.read(data => v2GetProductionOutput(data, ctx.tenantId, parts[2]));
      if (!output) throw v2Fail('PRODUCTION_OUTPUT_NOT_FOUND');
      return send(200, { module: 'V2-W08', output: v2PresentProductionOutput(output) });
    }

    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  // ==================== V2.0 W07：内容影响分析 / 高清交付 / 真实异步 worker ====================
  // 全部走统一主链（resolveContext → assertSameOrigin → assertCsrf → requireAction），
  // 写裁决在端点内 requireV2Operation；函数声明（hoist）确保在提前 return publish 之后仍可访问。
  // 所有写操作包在单个 store.mutate；领域函数返回 {ok:false,code} 由 v2Guard 抛错整体回滚。
  // 唯一例外：高清交付「导出失败」是正常业务结果（需落盘 failed 记录 + 释放预留），
  // 故在 mutate 之外再抛 EXPORT_FAILED，不能靠抛错回滚把已发生的 reserve 变成悬挂。

  function v2W07At() {
    return new Date(clock());
  }

  /** 故障注入参数只在宿主显式开启 allowScenarioInjection 时生效（演示/测试环境）。 */
  function v2W07Scenario(body, key, fallback = null) {
    return allowScenarioInjection ? (body?.[key] ?? fallback) : fallback;
  }

  async function v2W07Route(ctx, req, rest, method, send) {
    const at = v2W07At();
    const parts = rest.slice(1);
    const section = parts[0];
    const query = new URL(req.url, 'http://localhost').searchParams;

    // ---------------- 内容影响分析（R06 / T09） ----------------
    if (section === 'impact') {
      if (parts.length === 2 && parts[1] === 'contract') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        return send(200, {
          module: 'V2-W07', testing: true,
          classifications: [...V2_IMPACT_CLASSIFICATIONS],
          classification_labels: { ...V2_IMPACT_CLASSIFICATION_LABELS },
          fact_conflict_keys: [...V2_FACT_CONFLICT_KEYS],
          rule_version: V2_IMPACT_RULE_VERSION, rule_note: V2_IMPACT_RULE_NOTE,
          tables: [...V2_W07_TABLES],
          note: '确定性依赖规则优先，AI/视觉模型未接入（model_version 恒 null）；无内容记录/未知恒为建议检查，不据无依据判无需更新。',
        });
      }
      if (parts.length === 2 && parts[1] === 'requests') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'draft_and_produce');
        const body = await readJson(req);
        const result = await store.mutate(data => v2RequestImpactAnalysis(data, {
          tenantId: ctx.tenantId,
          projectId: body?.project_id ?? null,
          contentVersions: body?.content_versions ?? [],
          newFacts: body?.new_facts ?? {},
          changedFields: body?.changed_fields ?? [],
          changeVersion: body?.change_version ?? null,
          failUntilAttempt: v2W07Scenario(body, 'fail_until_attempt', 0),
          actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(201, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2 && parts[1] === 'contents') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2ListContents(data, ctx.tenantId));
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2 && parts[1] === 'assessments') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2ListAssessments(data, ctx.tenantId, {
          contentVersionId: query.get('content_version_id') || null,
          eventId: query.get('event_id') || null,
        }));
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 4 && parts[1] === 'assessments' && parts[3] === 'waive') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        const { v2Role } = await requireV2Operation(ctx, 'publish_and_adopt');
        const body = await readJson(req);
        const result = await store.mutate(data => v2WaiveAssessment(data, {
          tenantId: ctx.tenantId, assessmentId: parts[2],
          reason: body?.reason, actorV2Role: v2Role, actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 4 && parts[1] === 'assessments' && parts[3] === 'correct') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'draft_and_produce');
        const body = await readJson(req);
        const result = await store.mutate(data => v2CorrectImpact(data, {
          tenantId: ctx.tenantId, assessmentId: parts[2],
          correctedFacts: body?.corrected_facts, newFacts: body?.new_facts,
          correctedVersionId: body?.corrected_version_id, actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2 && parts[1] === 'export-gate') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const gate = await store.read(data => v2AssertExportable(data, {
          tenantId: ctx.tenantId, contentVersionId: query.get('content_version_id') ?? '',
        }));
        return send(200, { module: 'V2-W07', gate });
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }

    // ---------------- 高清交付（R11 / A08） ----------------
    if (section === 'deliveries') {
      if (parts.length === 1) {
        requireMethod(method, ['GET', 'HEAD', 'POST']);
        requireSession(ctx);
        if (method === 'POST') {
          await requireV2Operation(ctx, 'download_authorized');
          const body = await readJson(req);
          const result = await store.mutate(data => v2CreateDelivery(data, {
            tenantId: ctx.tenantId,
            contentVersionId: body?.content_version_id,
            spec: body?.spec,
            idempotencyKey: body?.idempotency_key ?? null,
            failGeneration: Boolean(v2W07Scenario(body, 'fail_generation', false)),
            fileHashOverride: v2W07Scenario(body, 'file_hash_override', null),
            actorId: ctx.actorId, at,
          }));
          v2Guard(result);
          if (result.failed) {
            throw v2Fail('EXPORT_FAILED', '文件生成/校验失败：已释放预留，高清权益未消耗，可重试', {
              delivery_id: result.delivery?.delivery_id ?? null,
              consumed_hd: 0, retryable: true,
            });
          }
          return send(result.idempotent ? 200 : 201, { module: 'V2-W07', ...result });
        }
        const result = await store.read(data => v2ListDeliveries(data, ctx.tenantId));
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2) {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2GetDelivery(data, ctx.tenantId, parts[1]));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 3 && parts[2] === 'credential') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'download_authorized');
        const result = await store.mutate(data => v2ReissueCredential(data, {
          tenantId: ctx.tenantId, deliveryId: parts[1], at,
        }));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 3 && parts[2] === 'fetch') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'download_authorized');
        const body = await readJson(req);
        const result = await store.read(data => v2FetchDelivery(data, {
          tenantId: ctx.tenantId, deliveryId: parts[1], token: body?.token,
        }));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }

    // ---------------- 真实异步 worker（P0-07 / T17） ----------------
    if (section === 'worker') {
      if (parts.length === 2 && parts[1] === 'state') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const pendingJobs = await store.read(data => Object.values(data.v2_worker_jobs ?? {})
          .filter(job => job.tenant_id === ctx.tenantId && job.status === 'pending').length);
        return send(200, {
          module: 'V2-W07', worker: v2Worker.state(), pending_jobs: pendingJobs,
          sources: [...V2_WORKER_SOURCES],
          note: '单进程内真实异步事件循环；start 后后台自动 tick，不依赖手工端点。',
        });
      }
      if (parts.length === 2 && parts[1] === 'jobs') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2ListWorkerJobs(data, ctx.tenantId));
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2 && parts[1] === 'runs') {
        requireMethod(method, ['GET', 'HEAD']);
        requireSession(ctx);
        const result = await store.read(data => v2ListWorkerRuns(data, ctx.tenantId));
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 4 && parts[1] === 'jobs' && parts[3] === 'rerun') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'draft_and_produce');
        const result = await store.mutate(data => v2RerunWorkerJob(data, {
          tenantId: ctx.tenantId, jobId: parts[2], actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(200, { module: 'V2-W07', ...result });
      }
      if (parts.length === 3 && parts[1] === 'bridge') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'publish_and_adopt');
        const body = await readJson(req);
        const result = await store.mutate(data => v2EnqueueBridgeJob(data, {
          tenantId: ctx.tenantId, eventId: parts[2],
          contentVersions: body?.content_versions ?? [],
          newFacts: body?.new_facts ?? {},
          changedFields: body?.changed_fields ?? [],
          changeVersion: body?.change_version ?? null,
          failUntilAttempt: v2W07Scenario(body, 'fail_until_attempt', 0),
          actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(201, { module: 'V2-W07', ...result });
      }
      if (parts.length === 3 && parts[1] === 'outbox') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'draft_and_produce');
        const result = await store.mutate(data => v2EnqueueOutboxJob(data, {
          tenantId: ctx.tenantId, eventId: parts[2], actorId: ctx.actorId, at,
        }));
        v2Guard(result);
        return send(201, { module: 'V2-W07', ...result });
      }
      if (parts.length === 2 && parts[1] === 'tick') {
        requireMethod(method, ['POST']);
        requireSession(ctx);
        await requireV2Operation(ctx, 'draft_and_produce');
        const tick = await v2Worker.tickOnce();
        return send(200, {
          module: 'V2-W07', tick,
          note: '手动 tick 仅用于确定性测试；worker start 后的后台自动消费不依赖此端点。',
        });
      }
      throw new ApiError(404, 'NOT_FOUND', '接口不存在');
    }
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }
}

function latestTruth(data, projectId) {
  let latest = null;
  for (const item of Object.values(data.truth_versions)) {
    if (item.project_id !== projectId) continue;
    if (!latest || item.version > latest.version) latest = item;
  }
  return latest;
}

function latestBrandKitVersion(data, kitId) {
  let latest = null;
  for (const item of Object.values(data.brand_kit_versions)) {
    if (item.brand_kit_id !== kitId) continue;
    if (!latest || item.version > latest.version) latest = item;
  }
  return latest;
}

function latestSpec(data, projectId) {
  let latest = null;
  for (const item of Object.values(data.specs)) {
    if (item.project_id !== projectId) continue;
    if (!latest || item.version > latest.version) latest = item;
  }
  return latest;
}

/** 交付清单变化摘要：用于提示"改了清单要重新报价"（FR-013）。 */
function diffDeliverables(previous, next) {
  const changes = [];
  const before = new Map(previous.map(item => [item.id, item]));
  const after = new Map(next.map(item => [item.id, item]));
  for (const [id, item] of after) {
    const old = before.get(id);
    if (!old) { changes.push({ deliverable_id: id, change: 'added', label: item.label }); continue; }
    if (old.required !== item.required) changes.push({ deliverable_id: id, change: 'required_changed', label: item.label });
    if (old.ratio !== item.ratio || old.width !== item.width || old.height !== item.height) {
      changes.push({ deliverable_id: id, change: 'size_changed', label: item.label, from: `${old.width}×${old.height} ${old.ratio}`, to: `${item.width}×${item.height} ${item.ratio}` });
    }
    if (JSON.stringify(old.text_blocks) !== JSON.stringify(item.text_blocks)) {
      changes.push({ deliverable_id: id, change: 'text_blocks_changed', label: item.label });
    }
  }
  for (const [id, item] of before) {
    if (!after.has(id)) changes.push({ deliverable_id: id, change: 'removed', label: item.label });
  }
  return changes;
}

function serializeBrandKit(kit) {
  return {
    id: kit.id,
    tenant_id: kit.tenant_id,
    name: kit.name,
    head_version: kit.head_version,
    created_at: kit.created_at,
    updated_at: kit.updated_at,
    created_by: kit.created_by,
  };
}

function serializeProject(project) {
  return {
    id: project.id,
    tenant_id: project.tenant_id,
    name: project.name,
    sku: project.sku,
    category: project.category,
    platform: project.platform,
    status: project.status,
    truth_head_version: project.truth_head_version,
    spec_head_version: project.spec_head_version ?? 0,
    confirmation_status: project.confirmation_status ?? null,
    created_at: project.created_at,
    updated_at: project.updated_at,
    created_by: project.created_by,
  };
}

function serializeAsset(asset, projectId) {
  return {
    id: asset.id,
    tenant_id: asset.tenant_id,
    project_id: asset.project_id,
    filename: asset.filename,
    role: asset.role,
    role_label: ASSET_ROLES[asset.role]?.label ?? asset.role,
    role_status: asset.role_status,
    mime: asset.mime,
    ext: asset.ext,
    size_bytes: asset.size_bytes,
    sha256: asset.sha256,
    content_hash: asset.content_hash,
    width: asset.width,
    height: asset.height,
    warnings: asset.warnings,
    source: asset.source,
    // R04：卖家确认的商品矩形（归一化坐标），仅用于生成主体掩码，不改动原始像素
    subject_box: asset.subject_box ?? null,
    created_at: asset.created_at,
    created_by: asset.created_by,
    superseded_by: asset.superseded_by,
    content_url: `/api/projects/${projectId}/assets/${asset.id}/content`,
  };
}

function requireMethod(method, allowed) {
  if (!allowed.includes(method)) {
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', `该接口仅支持 ${allowed.join(' / ')}`, undefined, { allow: allowed.join(', ') });
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let overflow = false;
    let settled = false;
    const finish = (handler, value) => {
      if (settled) return;
      settled = true;
      handler(value);
    };
    req.on('data', chunk => {
      if (overflow) return;
      size += chunk.length;
      if (size > limit) {
        overflow = true;
        chunks.length = 0;
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (overflow) return finish(reject, new ApiError(413, 'PAYLOAD_TOO_LARGE', `请求内容超过上限 ${limit} 字节`));
      finish(resolve, Buffer.concat(chunks));
    });
    req.on('error', () => finish(reject, new ApiError(400, 'INVALID_BODY', '请求体读取失败')));
    req.on('aborted', () => finish(reject, new ApiError(400, 'INVALID_BODY', '请求被中断')));
  });
}

async function readJson(req, limit = LIMITS.maxJsonBytes) {
  const buffer = await readBody(req, limit);
  if (buffer.length === 0) throw new ApiError(400, 'INVALID_BODY', '请求体不能为空');
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new ApiError(400, 'INVALID_JSON', '请求体不是合法 JSON');
  }
}
