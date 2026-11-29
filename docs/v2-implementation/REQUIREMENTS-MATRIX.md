# V2.0 需求实现映射（REQUIREMENTS-MATRIX）

更新：2026-11-29 15:12（含 W05 后的状态更新节）。R 编号 → 实现位置 → 验收用例 → 结果。
**判定纪律**：表名/接口/页面存在 ≠ 功能完成；须追踪真实调用链与持久化。状态：已实现且有验证证据 / 已有基础需扩展 / 尚未实现 / 外部条件阻塞 / 部分完成。

规格链接：`../../../outputs/千图百炼V2.0-产品与开发规格/02-PRD-千图百炼V2.0.md`、`04-P0-P1-P2实施计划与验收矩阵.md`。

## R01–R12 映射
| R | 需求 | 状态 | 现有实现位置（真实调用链证据） | 验收用例 | 结果 |
|---|---|---|---|---|---|
| R01 | 游客会话与注册迁移 | **尚未实现** | 无 guest_session/migration_job/认领端点；`frontend/home.js:5-6,60-69,145-152` 四步演示纯内存 + sessionStorage 意图；`src/api.mjs:1318-1363` register 只新建 account/tenant/owner + 体验额度 | T01/T02 | 未验证 |
| R02 | 空间与三角色 | **部分完成（P0-01 子集已验收）** | `src/v2/role-contract.mjs`（三角色矩阵）、`src/v2/identity.mjs`（邀请/成员变更/撤权）、`src/api.mjs` requireAction 叠加层 + `requireV2Operation` + `/api/v2/{workspace,invitations,members}` 七个端点 + `resolveContext` stillMember 复核；`test/v2-p0-02.js` 12 项 + 467 项回归。凭证哈希落盘、过期/幂等/一邀请一账户/接受时复验权限、撤权即时撤销会话均有证据。**仍缺**：游客会话（R01）、店主转让完整流程、demo 四角色仍为测试替身、席位上限待冻结 | T03/T04/T16 | 部分完成；T04/T16 HTTP 级通过，T03 邀请面通过；全站三角色收口未完 |
| R03 | SPU/SKU 继承覆盖 | **部分完成（W03 已验收，两套模型并存）** | `src/v2/spu-sku.mjs`（三态/恢复继承/来源层级/固化快照）、`src/api.mjs` `/api/v2/catalog/*`、`src/store.mjs` 6 张新表；`test/v2-p0-03.js` T05 HTTP 全链 + 477 项回归。legacy 两条版本链保留且发布不触碰。**仍缺**：V2 与 legacy 商品模型统一（P0-09）、UI 展示（P0-10） | T05 | **已实现且有验证证据（HTTP 级，W03）**；整体仍属部分完成 |
| R04 | 变更单/发布/恢复 | **部分完成（W03 已验收新四态链）** | `src/v2/change-order-v2.mjs`（四态/检查裁决/冲突差异/恢复计划）、`src/api.mjs` `/api/v2/catalog/change-orders/*`、`change_orders_v2`/`published_versions`/`catalog_events`；`test/v2-p0-03.js` T06 并发发布、幂等、恢复生成新版本、归档软删除。legacy E03 变更单保持 8 态未改写。**仍缺**：影响分析事件真实异步消费与重跑、解除归档端点、AI 检查真实接入 | T06 | **已实现且有验证证据（HTTP 级，W03）**；整体仍属部分完成 |
| R05 | 素材与 AI 内容边界 | **部分完成（W05 已验收 V2 素材链；与 legacy 两套并存）** | `src/v2/source-assets.mjs`（来源类型×职责正交、六态上传、append-only 版本、引用依赖、AI 引用登记、归档）、`src/api.mjs` `/api/v2/assets/*`、`src/store.mjs` 4 张 `v2_*` 表、`src/v2/error-contract.mjs` ASSET 18 码；`test/v2-p0-05.js` 14/14 + 503 项回归。legacy `images.mjs`/`data.assets` 保持只读不改。**仍缺**：V2 与 legacy 素材模型统一（P0-09）、真实 OCR/视觉模型与病毒扫描、对象存储/CDN、上传上限冻结（V04）、AI 结果正式发布为商品内容的生产链 | T08 | **已实现且有验证证据（HTTP 级 + 领域级，模拟）**；整体仍属部分完成 |
| R06 | 内容影响分析 | 已实现且有验证证据（P0 确定性子集） | `src/depgraph.mjs:15-16,33-87`、`src/change.mjs:91-166,183-276`、`src/api.mjs:3460-3598,3861-3986`；`test/e02.js`、`test/e03.js`、`test/acceptance.js`。无记录→needs_review 而非「无需更新」；人工覆盖需理由 | T09、T23 | 部分完成（P0 子集通过） |
| R07 | 生产与版本绑定 | 已有基础需扩展 | `src/spec.mjs:10-14,499+`、`src/product-context.mjs:252-291`、`src/jobs.mjs:243-441`、`src/pricing.mjs:104-140`；spec_ref/context_binding/source_version/generation_records 真实（`test/r04.js`、`test/e02.js`、`test/m08.js`）。缺 workspace_id、SPU/SKU 双标识、AI 输入版本 | T07 | 部分完成 |
| R08 | Agent 三轮与审核 | 已实现且有验证证据（视觉维度外部阻塞） | `src/m08.mjs:15,18` REVISION_MAX_ROUNDS=3、`src/jobs.mjs:110-123,581-590,1770-1970`、`src/m07.mjs:7-10,862+`；`test/ai05.js`、`test/m07.js`、`test/m08.js`。硬失败不被美学分覆盖、unknown 不重提；视觉质量模型未配置全 unknown | T19/T20 | 部分完成 |
| R09 | 局部编辑与草稿链 | 已有基础需扩展 | `src/text-edits.mjs:1-49`（免费文字层）、`src/m06.mjs:330-394`、`src/raster.mjs:20-35`、`frontend/workbench.js:458-533`。无 parent_version 草稿父链、无蒙版 inpaint、无并排/滑动对比 | T21/T22 | 未验证 |
| R10 | 统一任务与异常码 | 已有基础需扩展 | `src/errors.mjs:6-20`、`src/jobs.mjs:61-95,2098-2138`、`src/api.mjs:267,5080-5137`；Idempotency-Key/fingerprint、event_id+sequence、SSE 单一 message 事件名、Last-Event-ID 续传均有 `test/m05.js`/`test/r02.js` 验证。**四套状态机并存、无异常码注册表/trace_id/action/retryable、无 outbox/租约/fencing/reconcile_required** | T10/T11/T12 | 部分完成（W01 补齐错误契约与状态契约） |
| R11 | 订阅/点数/高清权益 | 已有基础需扩展（真实收款外部阻塞） | `src/credits.mjs:20-22,127-160,222-425,431-455`、`src/plans.mjs:30-129`、`src/api.mjs:6575-6760`；预留/捕获/释放/退款/到期、重复回调幂等真实（`test/r03.js`/`r08.js`/`r09.js`/`fixes.js`）。**无 subscription/entitlement、无创作点与高清次数分账、无到期降级** | T13/T14/T15 | 部分完成 |
| R12 | 页面与状态 | 已有基础需扩展 | `frontend/index.html:26-29,52-55,264-475,516-652`、`frontend/workbench.js:360-397`、`frontend/wizard.js:1666`；进度与预计消耗来自服务端且文案诚实。缺空间切换、成员/权益页、版本对比、游客体验真实状态 | T01/T03/T16 | 部分完成 |

## 横切能力状态
- 已验证可复用：额度预留/捕获/释放 + FEFO + 唯一操作键幂等；任务 unknown 不重提/取消迟到不复活/重启恢复；乐观锁版本链 + 内容哈希冻结；确定性依赖图与影响分析；会话/CSRF/租户隔离/角色矩阵服务端裁决。
- W01/W02/W03 已新增：异常码注册表（R10 13 码 + W02 身份码 + W03 catalog 扩展码）、三角色矩阵与身份邀请领域模块、`invitations` 表、`tenant.workspace_type`、`member.v2_role`、`requireAction` 三角色叠加层、V2 邀请/成员/空间端点；`spu-sku.mjs` + `change-order-v2.mjs` + 6 张商品档案表 + `/api/v2/catalog/*` 端点（三态继承、固化有效值快照、四态变更单、乐观锁发布带差异、恢复新版本、软删除）。
- 尚未实现：`workspace_id` 统一字段（workspace_type 只是类型标注）、游客会话/迁移（R01/P0-06）、订阅与权益分账（P0-08）、店主转让端点、**V2 与 legacy 商品/素材/账本/状态机统一映射（P0-09）、影响分析事件真实异步 worker 与重跑端点、解除归档端点、AI 检查真实接入、真实 OCR/视觉模型与文件安全扫描**。W03 已建商品档案 6 表、W04 已建账本/任务/outbox 9 表（含租约与 fencing token、`reconcile_required` 持久化）、W05 已建素材 4 表（含来源/职责/版本/引用/AI 引用登记，但无 content_version 正式发布链）；上文「全仓 0 命中」的历史表述已不适用。
- 外部条件阻塞：真实 Seedream 密钥与验收、微信商户资质与 APIv3 证书、OCR/视觉评审模型、邮件服务（password-reset 为 501 失效入口）、平台官方规则（内置基线 `verified:false`）。详见 BLOCKERS.md。

## T01–T24 状态
| T | 阶段 | 状态 | T | 阶段 | 状态 |
|---|---|---|---|---|---|
| T01 游客迁移 | P0 | 未验证（R01 未实现） | T13 支付回调 | P0 | 部分完成（模拟支付通过；真实未验证） |
| T02 抢认领 | P0 | 部分完成（W02 验证「一邀请只被一账户认领 + 幂等」；**游客会话抢认领/迁移与清理并发仍未验证**） | T14 高清交付 | P0 | 未验证（无高清权益账本） |
| T03 跨空间越权 | P0 | **部分完成（W02 补邀请面：跨空间读取/撤销拒绝、不泄漏存在性、明文凭证不外泄；r01/r12 原有隔离保持）** | T15 到期降级 | P0 | 未验证 |
| T04 角色越权 | P0 | **已实现且有验证证据（HTTP 级，W02）**：编辑发布/改角色/购包/邀请全拒、管理员任免/自升/账务拒绝、店主不误伤 | T16 撤权 | P0 | **已实现且有验证证据（HTTP 级，W02）**：旧会话读写/下载/契约 403、切换会话 401 即时撤销、店铺资产与店主会话保留 |
| T05 SKU 继承 | P0 | **已实现且有验证证据（HTTP 级，W03）**：A 继承更新新上下文、B 覆盖保留并列需检查、历史快照与 legacy 依据表不动 | T17 迁移重跑 | P0 | 未验证（演练未执行） |
| T06 并发发布/恢复 | P0 | **已实现且有验证证据（HTTP 级，W03）**：同基准并发恰一 201 一 409 且带字段差异、重复发布幂等、恢复产生新版本 ID 且中间历史保留 | T18 切换后回滚 | P0 | 未验证 |
| T07 任务版本绑定 | P0 | 部分完成 | T19 三轮停止 | P1 | 部分完成（模拟 Provider 验证） |
| T08 AI 内容边界 | P0 | **已实现且有验证证据（HTTP 级 + 领域级，W05）**：AI 结果只登记 `ai_content` 引用，写入正式素材/自动填事实/升级可信度均被拒 | T20 异常停止 | P1 | 部分完成 |
| T09 影响分析阻断 | P0 | 部分完成（确定性子集通过） | T21 蒙版/原图 | P1 | 未验证 |
| T10 并发不超花 | P0 | 已实现且有验证证据（`test/m05.js`） | T22 版本对比 | P1 | 未验证 |
| T11 崩溃迟到写 | P0 | 未验证（无租约/fencing） | T23 批次部分失败 | P1 | 未验证 |
| T12 超时未知 | P0 | 部分完成（unknown 窗口转人工；无 reconcile_required 字段） | T24 大租户公平调度 | P2 | 未验证 |

「已实现且有验证证据」仅指现有测试在模拟 Provider/模拟支付下的确定性规则通过，不代表真实模型、真实支付或生产迁移已验收。

## W01 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R02 | **部分完成**（三角色矩阵与服务端契约端点已建立；接入现有写接口闸口待 W02） | `src/v2/role-contract.mjs`；`src/api.mjs` 的 `/api/v2/contract` 与 `actionForRoute` case 'v2' | `test/v2-p0-01.js` T04 负例、客户端自报角色无效、跨空间 403 | 部分完成；不宣称权限已全站强制 |
| R10 | **部分完成**（统一错误契约与任务状态契约已落地；四套状态机/outbox/租约/fencing 仍缺） | `src/v2/error-contract.mjs`；`src/api.mjs` 全站错误出口 `publish()` | `test/v2-p0-01.js` 5/5 + 回归 148 项 147 pass/0 fail/1 skipped | 部分完成 |
| T03 | 部分完成（W01 补 x-tenant-id 跨空间 HTTP 负例；事件订阅/导出地址/对象 ID 仍待 W02） | 同上 | 同上 | 部分完成 |
| T04 | 部分完成（W01 三角色矩阵负例通过；HTTP 级写接口强制闸口待 W02） | 同上 | 同上 | 部分完成 |

全站错误体新增 `code/action/retryable/trace_id/field`，保留 `error/message/details` 兼容；未知错误码安全回退，不泄漏堆栈或密钥。

## W03 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R03 | **部分完成**（V2 三态继承/来源层级/固化快照/影响预览已验收；与 legacy 双链统一未做） | `src/v2/spu-sku.mjs`；`src/store.mjs` 的 `spu_versions`/`sku_overrides`/`sku_effective_snapshots`；`src/api.mjs` `/api/v2/catalog/*` | `test/v2-p0-03.js` T05 HTTP 全链：A 新上下文、B 覆盖保留、旧快照逐字段不变、legacy 六表记录数不变 | 部分完成；统一映射属 P0-09 |
| R04 | **部分完成**（四态、AI 不可用不显示通过、人工复核不自动发布、冲突带差异、恢复新版本、软删除已验收；异步 worker/解除归档/真实 AI 检查未做） | `src/v2/change-order-v2.mjs`；`change_orders_v2`/`published_versions`/`catalog_events`；`src/api.mjs` 发布/恢复/检查/归档端点 | `test/v2-p0-03.js` T06 并发 `[201,409]` + 幂等 + 恢复序列 `[1,2,3]` + 归档与事件结算 | 部分完成 |
| T05 | **已实现且有验证证据（HTTP 级）** | 同上 | 同上 | 通过（模拟） |
| T06 | **已实现且有验证证据（HTTP 级）** | 同上 | 同上 | 通过（模拟） |
| T03/T04 | 保持 W02 已验收状态，W03 新增 catalog 端点的未认证 401 / 跨空间拒绝 / 编辑人员发布 403 负例 | `src/api.mjs` catalogRoute + `requireV2Operation` | `test/v2-p0-03.js` 第 9 项 | 通过（模拟） |
| R10/R11 | 未变化：四套状态机、outbox/租约/fencing、订阅与创作点/高清分账仍未实现 | — | — | W04 范围 |

说明：`/api/v2/catalog/*` 与 legacy `/api/projects/:id/truth-versions`、`/skus`、`/changes` 是**两套并存的商品语义**；W03 端点发布时完全不写 legacy 依据表（有 HTTP 证据），但「存在新表/新端点」不等于商品模型已统一，也不等于真实生产链已贯通。真实模型、真实支付、生产迁移、浏览器走查均未验证。

## W04 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R10 | **部分完成（W04 已建立统一七态任务 + 幂等/outbox/租约/fencing/reconcile_required 的 V2 实现）** | `src/v2/task-v2.mjs`（复用 W01 `TASK_STATES/TASK_TRANSITIONS/CANCEL_FLAG/RECONCILE_FLAG`）、`src/v2/error-contract.mjs` 新增 `LEDGER_ERROR_CATALOG`（32 码）、9 张 `v2_*` 表、`src/api.mjs` `/api/v2/{ledger,quotes,tasks,outbox}/*` | `test/v2-p0-04.js` 12/12（T10/T11/T12 + 领域 + 权限/隔离） | **T10/T11/T12 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；但四套状态机**并存**未统一、真实异步 worker 未做，`R10` 整体仍属部分完成 |
| R11 | **部分完成（W04 建立创作点/高清次数双单位分账 + 报价绑定 input_hash/有效期 + 提交幂等与预留同事务）** | `src/v2/ledger-v2.mjs`（双单位批次/只追加台账/FEFO/操作键幂等/可用不负/`normalizeCost` 估算实际分开缺失 null）、`src/v2/quote-v2.mjs`、`src/v2/task-v2.mjs`（每项独立结算/失败释放/取消释放/按政策释放） | `test/v2-p0-04.js`：T10 并发 `[201,402]` + 幂等重放同任务 + 余额不负；成本缺失 null 不填 0；报价输入改变 `QUOTE_INPUT_MISMATCH`、过期 `QUOTE_EXPIRED` | 已实现且有验证证据（HTTP 级 + 落盘核对，模拟额度）；**订阅/套餐/支付/到期降级（P0-08）、真实收款未实现**，且价格为内部演示费率非真实定价 |
| R02/T04 | 保持 W02 已验收状态；W04 新增账本/任务端点的未认证 401、跨空间拒绝、编辑人员 `billing_and_refund` 账务 403 负例 | `src/api.mjs` v2BillingRoute 走主链 + `requireV2Operation` | `test/v2-p0-04.js` 第 12 项 | 通过（模拟） |
| T10 | **已实现且有验证证据（HTTP 级，W04）** | 同上 | 不同 key 并发恰一 201 一 402、只一笔合法预留、余额不负；同 key 重放返回同 task 且 `applied=false`；落盘核对仅 2 条 reserve | 通过（模拟） |
| T11 | **已实现且有验证证据（HTTP 级，W04）** | `claimTask`/`assertFencing`/`completeItem` | 崩溃接管 token 1→2、旧 token 迟到写 `FENCING_TOKEN_REJECTED` 且 consumed=0、新 worker 结算 consumed=9 不重复扣、终态不可改 | 通过（模拟） |
| T12 | **已实现且有验证证据（HTTP 级，W04）** | `markTimeoutUnknown`/`releaseByPolicy`/`recordLateResult` | 标 `reconcile_required` 保持 running 不盲重发、未到窗口拒绝释放、到点释放回款、迟到结果隔离且 captured=false/consumed=0、成本 unknown/null | 通过（模拟） |
| R03/R04/R05/R06/R07/R08/R09/R12 | 未变化（本包无商品/素材/生产链/界面改动） | — | — | 保持既有状态 |

**如实边界（不得宣称已解决）**：① W04 的 V2 双单位账本/统一七态任务与 legacy `credits.mjs` 单单位账本/`jobs.mjs` 状态机是**两套并存语义**（统一属 P0-09 迁移）；② 报价费率为 `v2-demo-rate.1` **内部演示点数**，`testing:true`，不移植任何 V1 价格或套餐含量，不代表真实货币/模型价格/可购买权益（V03/V08 未冻结）；③ 本包**未启动真实异步 worker 进程**，租约/接管/迟到写用可注入 clock + 显式持久化动作验证状态与账本不变量（D24/X17），事件真实消费与重跑仍属 P0-07；④ 单进程 JSON `store.mutate` 串行化是本地事务边界，**多进程/事务数据库并发未达生产要求**（X16/BLOCKERS）；⑤ 全量 `npm test`、浏览器走查、真实模型/真实支付/生产迁移均未验证。

## W05 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R05 | **部分完成（W05 建立独立 V2 素材链：来源类型×职责正交、授权/版本/引用/AI 内容边界；与 legacy assets 两套并存）** | `src/v2/source-assets.mjs`；`src/store.mjs` 的 `v2_source_assets`/`v2_asset_versions`/`v2_asset_dependencies`/`v2_ai_references` 4 表；`src/api.mjs` `/api/v2/assets/*`；`src/v2/error-contract.mjs` `ASSET_ERROR_CATALOG` 18 码 | `test/v2-p0-05.js` 14/14（8 领域 + 6 HTTP）+ 三组回归 503 项 / 502 pass / 0 fail / 1 skipped | **T08 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；统一素材模型属 P0-09，R05 整体仍部分完成 |
| T08 | **已实现且有验证证据（HTTP 级 + 领域级，W05）** | `validateAssetInput`（T08 裁决先于文件 IO）、`recordAiReference`（`ai_origin=ai_generated`/`fact_trust=not_fact`/`promoted_to_asset=false`）、`assertFactEvidence` | `AI_CONTENT_AS_FACT_FORBIDDEN`/`AI_FACT_AUTO_FILL_FORBIDDEN`/`AI_REFERENCE_NOT_FACT` 三类拒绝 + AI 引用只进 `v2_ai_references`、作事实依据被拒 | 通过（模拟） |
| R02/T03/T04 | 保持 W02/W03/W04 已验收状态；W05 新增素材端点的未认证 401、跨租户 404（不泄漏存在性）、写操作 `requireV2Operation` 角色裁决 | `src/api.mjs` `v2AssetRoute` 走主链 | `test/v2-p0-05.js` HTTP 负例 | 通过（模拟） |
| R03/R04/R06/R07/R08/R09/R10/R11/R12 | 未变化（本包无商品/生产链/账本/界面改动） | — | — | 保持既有状态 |

**如实边界（不得宣称已解决）**：① W05 的 V2 素材链与 legacy `data.assets`/`image_dependencies`/`src/images.mjs` 上传链是**两套并存语义**，`/api/v2/assets/*` 不读写 legacy assets 表，统一属 P0-09 迁移；② 文件校验仅为文件头/尺寸/mime/sha256 + 声明一致性，**未接入真实 OCR/视觉模型、无病毒扫描、无真实对象存储/CDN**，私有内容只返回同源凭证下的内部 `object_key`/`sha256` 与 `no-store` 头，不生成公开 URL；③ 上传大小/数量上限标注 `testing:true` 属 **V04 待冻结配置**，不冒充已确认；④ AI 内容引用只是登记，未实现把 AI 结果正式发布为商品内容的生产链，也未做真实生成；⑤ 六态上传中 `validating/transferring/processing` 为服务端状态，未接真实分片传输/断点续传；⑥ 全量 `npm test`、浏览器走查、真实模型/支付/生产迁移、多进程事务并发边界均未验证。
