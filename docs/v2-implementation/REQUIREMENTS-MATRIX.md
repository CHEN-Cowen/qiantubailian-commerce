# V2.0 需求实现映射（REQUIREMENTS-MATRIX）

更新：2026-11-29 20:20（含 W06 后的状态更新节 + 下方「W07 后的状态更新」专节，该节优先于上方表格对应行）。R 编号 → 实现位置 → 验收用例 → 结果。
**判定纪律**：表名/接口/页面存在 ≠ 功能完成；须追踪真实调用链与持久化。状态：已实现且有验证证据 / 已有基础需扩展 / 尚未实现 / 外部条件阻塞 / 部分完成。

规格链接：`../../../outputs/千图百炼V2.0-产品与开发规格/02-PRD-千图百炼V2.0.md`、`04-P0-P1-P2实施计划与验收矩阵.md`。

## R01–R12 映射
| R | 需求 | 状态 | 现有实现位置（真实调用链证据） | 验收用例 | 结果 |
|---|---|---|---|---|---|
| R01 | 游客会话与注册迁移 | **部分完成（W06 已建立独立 V2 游客会话/认领迁移/清理链，与 legacy 演示两套并存）** | `src/v2/guest-session.mjs`、`src/store.mjs` 3 张 `v2_guest_*` 表、`src/api.mjs` `/api/v2/guest/*`、`src/v2/error-contract.mjs` GUEST 19 码；`test/v2-p0-06.js` 15/15 + 518 项回归。**仍缺**：V04 保留期/限额/恢复手段冻结、真实定时清理、真实文件/权益迁移、前端演示接入（P0-10） | T01/T02 | **T01/T02 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；R01 整体仍部分完成 |
| R02 | 空间与三角色 | **部分完成（P0-01 子集已验收；W14 补齐店主转让 API 全流程）** | `src/v2/role-contract.mjs`（三角色矩阵）、`src/v2/identity.mjs`（邀请/成员变更/撤权/**店主转让 7 个纯函数**）、`src/api.mjs` requireAction 叠加层 + `requireV2Operation` + `/api/v2/{workspace,invitations,members,workspace/owner-transfer}` 端点 + `resolveContext` stillMember 复核；`test/v2-p0-02.js` 12 项 + `test/v2-p0-14.js` 9 项 + 602 项回归。凭证哈希落盘、过期/幂等/一邀请一账户/接受时复验权限、撤权即时撤销会话、**转让需目标接受后角色互换（原店主降管理员、`owner_count` 恒 1）**均有证据。**仍缺**：转让站内/邮件通知与转让历史列表页（W15 已补可操作的转让 UI 入口）、demo 四角色仍为测试替身、席位上限待冻结；W15 另实现 R12「成员/账单权益」页（成员/邀请/角色/三类余额/流水/周期） | T03/T04/T16 | 部分完成；T04/T16 HTTP 级通过，T03 邀请面通过；全站三角色收口未完 |
| R03 | SPU/SKU 继承覆盖 | **部分完成（W03 已验收，两套模型并存）** | `src/v2/spu-sku.mjs`（三态/恢复继承/来源层级/固化快照）、`src/api.mjs` `/api/v2/catalog/*`、`src/store.mjs` 6 张新表；`test/v2-p0-03.js` T05 HTTP 全链 + 477 项回归。legacy 两条版本链保留且发布不触碰。**仍缺**：V2 与 legacy 商品模型统一（P0-09）、UI 展示（P0-10） | T05 | **已实现且有验证证据（HTTP 级，W03）**；整体仍属部分完成 |
| R04 | 变更单/发布/恢复 | **部分完成（W03 已验收新四态链）** | `src/v2/change-order-v2.mjs`（四态/检查裁决/冲突差异/恢复计划）、`src/api.mjs` `/api/v2/catalog/change-orders/*`、`change_orders_v2`/`published_versions`/`catalog_events`；`test/v2-p0-03.js` T06 并发发布、幂等、恢复生成新版本、归档软删除。legacy E03 变更单保持 8 态未改写。**仍缺**：影响分析事件真实异步消费与重跑、解除归档端点、AI 检查真实接入 | T06 | **已实现且有验证证据（HTTP 级，W03）**；整体仍属部分完成 |
| R05 | 素材与 AI 内容边界 | **部分完成（W05 已验收 V2 素材链；与 legacy 两套并存）** | `src/v2/source-assets.mjs`（来源类型×职责正交、六态上传、append-only 版本、引用依赖、AI 引用登记、归档）、`src/api.mjs` `/api/v2/assets/*`、`src/store.mjs` 4 张 `v2_*` 表、`src/v2/error-contract.mjs` ASSET 18 码；`test/v2-p0-05.js` 14/14 + 503 项回归。legacy `images.mjs`/`data.assets` 保持只读不改。**仍缺**：V2 与 legacy 素材模型统一（P0-09）、真实 OCR/视觉模型与病毒扫描、对象存储/CDN、上传上限冻结（V04）、AI 结果正式发布为商品内容的生产链 | T08 | **已实现且有验证证据（HTTP 级 + 领域级，模拟）**；整体仍属部分完成 |
| R06 | 内容影响分析 | 已实现且有验证证据（P0 确定性子集） | `src/depgraph.mjs:15-16,33-87`、`src/change.mjs:91-166,183-276`、`src/api.mjs:3460-3598,3861-3986`；`test/e02.js`、`test/e03.js`、`test/acceptance.js`。无记录→needs_review 而非「无需更新」；人工覆盖需理由 | T09、T23 | 部分完成（P0 子集通过） |
| R07 | 生产与版本绑定 | 已有基础需扩展 | `src/spec.mjs:10-14,499+`、`src/product-context.mjs:252-291`、`src/jobs.mjs:243-441`、`src/pricing.mjs:104-140`；spec_ref/context_binding/source_version/generation_records 真实（`test/r04.js`、`test/e02.js`、`test/m08.js`）。缺 workspace_id、SPU/SKU 双标识、AI 输入版本 | T07 | 部分完成 |
| R08 | Agent 三轮与审核 | 已实现且有验证证据（视觉维度外部阻塞） | `src/m08.mjs:15,18` REVISION_MAX_ROUNDS=3、`src/jobs.mjs:110-123,581-590,1770-1970`、`src/m07.mjs:7-10,862+`；`test/ai05.js`、`test/m07.js`、`test/m08.js`。硬失败不被美学分覆盖、unknown 不重提；视觉质量模型未配置全 unknown | T19/T20 | 部分完成 |
| R09 | 局部编辑与草稿链 | 已有基础需扩展 | `src/text-edits.mjs:1-49`（免费文字层）、`src/m06.mjs:330-394`、`src/raster.mjs:20-35`、`frontend/workbench.js:458-533`。无 parent_version 草稿父链、无蒙版 inpaint、无并排/滑动对比 | T21/T22 | 未验证 |
| R10 | 统一任务与异常码 | 已有基础需扩展 | `src/errors.mjs:6-20`、`src/jobs.mjs:61-95,2098-2138`、`src/api.mjs:267,5080-5137`；Idempotency-Key/fingerprint、event_id+sequence、SSE 单一 message 事件名、Last-Event-ID 续传均有 `test/m05.js`/`test/r02.js` 验证。**四套状态机并存、无异常码注册表/trace_id/action/retryable、无 outbox/租约/fencing/reconcile_required** | T10/T11/T12 | 部分完成（W01 补齐错误契约与状态契约） |
| R11 | 订阅/点数/高清权益 | 已有基础需扩展（真实收款外部阻塞） | `src/credits.mjs:20-22,127-160,222-425,431-455`、`src/plans.mjs:30-129`、`src/api.mjs:6575-6760`；预留/捕获/释放/退款/到期、重复回调幂等真实（`test/r03.js`/`r08.js`/`r09.js`/`fixes.js`）。**无 subscription/entitlement、无创作点与高清次数分账、无到期降级** | T13/T14/T15 | 部分完成 |
| R12 | 页面与状态 | 已有基础需扩展（**W15 已实现「成员/账单权益」一个可操作页面**） | `frontend/index.html:26-29,52-55,264-475,516-652`、`frontend/workbench.js:360-397`、`frontend/wizard.js:1666`；进度与预计消耗来自服务端且文案诚实。W15 新增独立 `frontend/v2-members.js` + `v2.html` 的 `#panel-members`（成员/邀请/角色/转让/三类余额/权益周期/流水/异常空态）。**仍缺**：其余 7 个 R12 页面真实实现、legacy 前端贯通、空间首页/切换独立页、版本对比、游客体验真实状态 | T01/T03/T16 | 部分完成；不宣称 R12 八页面完成 |

## 横切能力状态
- 已验证可复用：额度预留/捕获/释放 + FEFO + 唯一操作键幂等；任务 unknown 不重提/取消迟到不复活/重启恢复；乐观锁版本链 + 内容哈希冻结；确定性依赖图与影响分析；会话/CSRF/租户隔离/角色矩阵服务端裁决。
- W01/W02/W03 已新增：异常码注册表（R10 13 码 + W02 身份码 + W03 catalog 扩展码）、三角色矩阵与身份邀请领域模块、`invitations` 表、`tenant.workspace_type`、`member.v2_role`、`requireAction` 三角色叠加层、V2 邀请/成员/空间端点；`spu-sku.mjs` + `change-order-v2.mjs` + 6 张商品档案表 + `/api/v2/catalog/*` 端点（三态继承、固化有效值快照、四态变更单、乐观锁发布带差异、恢复新版本、软删除）。
- W06 已新增：独立游客领域模块 `guest-session.mjs` + 3 张 `v2_guest_*` 表 + 9 个 `/api/v2/guest/*` 端点 + `GUEST_ERROR_CATALOG` 19 码；凭证只存哈希、ID 不能当凭证、V04 配置注入 `testing:true`、演示与真实分开；认领同事务锁定 + `migration_job`、ID 映射/哈希核对/断点续跑/权益只发一次/运行任务暂缓、A03 默认个人空间；清理两阶段 + 迁移/运行任务延期 + 已迁移资产保留。
- 尚未实现：`workspace_id` 统一字段（workspace_type 只是类型标注）、订阅与权益分账（P0-08）、店主转让端点、**V2 与 legacy 商品/素材/账本/状态机/游客/影响分析/交付语义统一映射（P0-09）、解除归档端点、AI 检查真实接入、真实 OCR/视觉模型与文件安全扫描、真实高清文件生成与对象存储/CDN、批量影响分析/AI 辅助/预算分批（P1-05）**、V04 游客保留期/限额/恢复手段冻结与真实定时清理、前端演示接入真实游客会话。**W07 已建立单进程内真实异步事件循环 worker 与事件/作业重跑端点**（见下方 W07 节），但独立多写进程/进程级崩溃恢复（W04-R3）与 T17 生产数据迁移重跑（P0-09）仍未验证。W03 已建商品档案 6 表、W04 已建账本/任务/outbox 9 表、W05 已建素材 4 表、W06 已建游客 3 表、W07 已建影响分析/交付/worker 5 表；上文「全仓 0 命中」的历史表述已不适用。
- W07 已新增：`impact-analysis.mjs`（R06 三分类确定性规则 + append-only 评估 + 豁免/纠正 + 导出闸口）、`delivery.mjs`（R11 高清交付预留/校验/凭证/结算 + 同规格幂等重取 + 导出失败 release）、`async-worker.mjs`（真实异步消费 + 租约/fencing + 失败重跑 + tick 审计）、5 张 `v2_*` 表、`IMPACT`/`DELIVERY`/`WORKER` 三分表错误码、19 个 `/api/v2/{impact,deliveries,worker}/*` 端点、`frontend/api.js` 16 封装、`server.mjs` worker 生命周期。
- 外部条件阻塞：真实 Seedream 密钥与验收、微信商户资质与 APIv3 证书、OCR/视觉评审模型、邮件服务（password-reset 为 501 失效入口）、平台官方规则（内置基线 `verified:false`）。详见 BLOCKERS.md。

## T01–T24 状态
| T | 阶段 | 状态 | T | 阶段 | 状态 |
|---|---|---|---|---|---|
| T01 游客迁移 | P0 | **已实现且有验证证据（HTTP 级 + 领域级，W06）**：凭证哈希恢复、ID 冒充被拒、迁移清单默认个人空间、ID 映射闭合、文件哈希一致、结果与事实保留、断点重复迁移不重复商品 | T13 支付回调 | P0 | 部分完成（模拟支付通过；真实未验证） |
| T02 抢认领 | P0 | **已实现且有验证证据（HTTP 级 + 领域级，W06）**：双账户并发抢认领恰一 201 一 409、同账户幂等重放返回同一迁移结果、清理与认领并发不丢、运行任务延期清理、已迁移资产不随清理删除 | T14 高清交付 | P0 | 未验证（无高清权益账本） |
| T03 跨空间越权 | P0 | **部分完成（W02 补邀请面：跨空间读取/撤销拒绝、不泄漏存在性、明文凭证不外泄；r01/r12 原有隔离保持）** | T15 到期降级 | P0 | 未验证 |
| T04 角色越权 | P0 | **已实现且有验证证据（HTTP 级，W02）**：编辑发布/改角色/购包/邀请全拒、管理员任免/自升/账务拒绝、店主不误伤 | T16 撤权 | P0 | **已实现且有验证证据（HTTP 级，W02）**：旧会话读写/下载/契约 403、切换会话 401 即时撤销、店铺资产与店主会话保留 |
| T05 SKU 继承 | P0 | **已实现且有验证证据（HTTP 级，W03）**：A 继承更新新上下文、B 覆盖保留并列需检查、历史快照与 legacy 依据表不动 | T17 迁移重跑 | P0 | 未验证（跨系统演练未执行；W06 的 `migration_job` 断点续跑是会话内迁移，不等同 T17 生产迁移重跑） |
| T06 并发发布/恢复 | P0 | **已实现且有验证证据（HTTP 级，W03）**：同基准并发恰一 201 一 409 且带字段差异、重复发布幂等、恢复产生新版本 ID 且中间历史保留 | T18 切换后回滚 | P0 | 未验证 |
| T07 任务版本绑定 | P0 | 部分完成 | T19 三轮停止 | P1 | 部分完成（模拟 Provider 验证） |
| T08 AI 内容边界 | P0 | **已实现且有验证证据（HTTP 级 + 领域级，W05）**：AI 结果只登记 `ai_content` 引用，写入正式素材/自动填事实/升级可信度均被拒 | T20 异常停止 | P1 | 部分完成 |
| T09 影响分析阻断 | P0 | 部分完成（确定性子集通过） | T21 蒙版/原图 | P1 | 未验证 |
| T10 并发不超花 | P0 | 已实现且有验证证据（`test/m05.js`、W04 `test/v2-p0-04.js`） | T22 版本对比 | P1 | 未验证 |
| T11 崩溃迟到写 | P0 | 已实现且有验证证据（HTTP 级 + 领域级，W04 租约/fencing） | T23 批次部分失败 | P1 | 未验证 |
| T12 超时未知 | P0 | 部分完成（unknown 窗口转人工；W04 已建 `reconcile_required` V2 实现，legacy 未统一） | T24 大租户公平调度 | P2 | 未验证 |

「已实现且有验证证据」仅指现有测试在模拟 Provider/模拟支付/模拟临时资产下的确定性规则通过，不代表真实模型、真实支付、真实对象存储或生产迁移已验收。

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

## W06 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R01 | **部分完成（W06 建立独立 V2 游客会话/认领迁移/清理互斥链；与 legacy `sessions` 与前端演示两套并存）** | `src/v2/guest-session.mjs`；`src/store.mjs` 的 `v2_guest_sessions`/`v2_guest_items`/`v2_guest_migrations` 3 表；`src/api.mjs` `/api/v2/guest/*` 9 端点；`src/server.mjs` `guestLimits` 注入；`src/v2/error-contract.mjs` `GUEST_ERROR_CATALOG` 19 码 | `test/v2-p0-06.js` 15/15（9 领域 + 6 HTTP）+ 三组回归 518 项 / 517 pass / 0 fail / 1 skipped | **T01/T02 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；R01 整体仍部分完成（V04 未冻结、无真实定时清理/文件权益迁移、前端演示未接入） |
| T01 | **已实现且有验证证据（HTTP 级 + 领域级，W06）** | `makeGuestSession`（明文 token 一次性返回、落盘只存 `token_hash`）、`resolveGuestByToken`、`addGuestItem`、`guestMigrationManifest`、`planGuestClaim` + `applyMigration`（同 `store.mutate` draft） | 凭证恢复/ID 冒充被拒/明文不落盘、迁移清单默认 `personal`、ID 映射闭合 + 文件哈希一致 + 结果与事实保留、断点重复迁移 `idempotent:true` 不重复商品、注册后查询迁移 | 通过（模拟） |
| T02 | **已实现且有验证证据（HTTP 级 + 领域级，W06）** | `planGuestClaim`（`existing` 幂等优先）、`applyMigration`（`grants_issued` 只一次、`awaiting_tasks` 暂缓）、`runGuestCleanup`（两阶段 + `deferred`） | 双账户并发 `[201,409]` 恰一成功 + 同账户重放同一 migration、清理与认领并发不丢、运行任务延期清理、已迁移资产不随 guest 清理删除 | 通过（模拟） |
| A03/C01 | **已实现且有验证证据（W06）** | `planGuestClaim` 默认 `personal`、转店铺须 `shopTransferConfirmed`、只产出 ID 映射不跨租户共用私有文件地址 | 转店铺未确认 `GUEST_SHOP_TRANSFER_REQUIRES_CONFIRM`、确认后 `target_workspace_type=shop`、过期未清理仍可认领且 `claimed_after_expiry=true`、已清理拒绝 | 通过（模拟） |
| R10 | 保持 W01/W04 契约；W06 新增 `GUEST_ERROR_CATALOG` 19 码并接入 `lookupErrorCode`，**R10 十三码键集合不变** | `src/v2/error-contract.mjs` | `test/v2-p0-06.js` 第 1 项断言 13/19 码与三类状态 | 通过（静态 + 领域） |
| R02/T03/T04 | 保持 W02–W05 已验收状态；W06 新增游客端点的未登录认领 401、缺/错误凭证、CSRF 拒绝、跨账户查迁移 404、写操作 `requireV2Operation` 角色裁决 | `src/api.mjs` `guestPublicRoute`（前置自备 `assertSameOrigin` + 凭证哈希）、`v2GuestRoute`（统一主链） | `test/v2-p0-06.js` 第 15 项 | 通过（模拟） |
| R03/R04/R05/R06/R07/R08/R09/R11/R12 | 未变化（本包无商品/素材/账本/生产链/界面改动） | — | — | 保持既有状态 |

**如实边界（不得宣称已解决）**：① W06 的 V2 游客链与 legacy `sessions`/`accounts` 及 `frontend/home.js` 四步演示是**两套并存语义**，V2 端点不改写 legacy 注册主流程，前端演示未接入真实游客会话；② **V04 保留期/上传/调用限额/恢复手段未冻结**，当前 `guestLimits` 由宿主注入、缺省测试保护值并标 `testing:true`，**无真实定时清理进程、无凭证找回/恢复链路**；③ `applyMigration` 只产出 ID 映射与 `sha256` 核对，`private_file_copied:false`、`grants_issued` 只置标志不真实发放，**未接真实对象存储/文件复制/权益账本**；④ 清理是显式调用的两阶段动作（过期先 `pending`、`confirm:true` 才删未迁移临时项），**不是生产调度器**；⑤ 双账户并发恰一成功、清理与认领并发不丢均在**单进程 JSON `store.mutate` 串行化**前提下验证，多进程/事务数据库并发未验证；⑥ 全量 `npm test`、浏览器走查、真实模型/支付/生产迁移均未验证。

## W07 后的状态更新（2026-11-29，本节优先于上方表格对应行）
| 编号 | 更新后状态 | 新增实现位置 | 验收证据 | 结果 |
|---|---|---|---|---|
| R06 | **部分完成（W07 建立独立 V2 内容影响分析链：三分类确定性规则、append-only 评估、人工豁免/纠正、导出闸口、真实异步消费；与 legacy `depgraph.mjs`/`change.mjs` 规则两套并存）** | `src/v2/impact-analysis.mjs`、`src/v2/async-worker.mjs`；`src/store.mjs` 的 `v2_content_versions`/`v2_impact_assessments`/`v2_worker_jobs`/`v2_worker_runs`；`src/api.mjs` `/api/v2/impact/*` 与 `/api/v2/worker/*`；`src/v2/error-contract.mjs` `IMPACT_ERROR_CATALOG` 16 码 | `test/v2-p0-07.js` 16/16（10 领域 + 6 HTTP）+ 三组回归 534 项 / 533 pass / 0 fail / 1 skipped | **T09 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；R06 整体仍部分完成（真实视觉/OCR 比对、AI 辅助、批量分析、统一映射未做） |
| R04 | **部分完成（W07 补齐影响分析事件的真实异步消费与失败重跑；发布事实不被异步处理改变；解除归档端点与真实 AI 检查仍未做）** | `src/v2/async-worker.mjs`（`claimJob`/`assertFencing`/`processJob`/`commitJob`/`failJob`/`rerunJob`）、`src/server.mjs` worker start/stop | W03 未桥接 pending 事件在 `waitIdle` 后仍 pending（兼容断言）；W07 请求事件自动 settle `done`；失败事件保持 pending 待恢复 | 部分完成 |
| R11 | **部分完成（W07 建立高清交付链：权限+当前内容有效性→预留 `hd_download`→生成/校验→可重取凭证→结算；同规格不重扣、响应丢失可重取、导出失败不扣高清、事实冲突旧图不得导出）** | `src/v2/delivery.mjs`（复用 W04 `appendV2Entry` reserve/capture/release）、`src/store.mjs` `v2_export_deliveries`、`src/api.mjs` `/api/v2/deliveries/*`、`DELIVERY_ERROR_CATALOG` 5 码 | `test/v2-p0-07.js`：capture 只 1 条（同规格重放 + 幂等键）、`EXPORT_FAILED` 502 + release 回款 + consumed 不增、凭证只存哈希、错误 token 403 | **T14 已实现且有验证证据（HTTP 级 + 领域级，模拟）**；订阅/套餐/支付/到期降级（T13/T15，P0-08）仍未实现，高清次数为内部演示权益 |
| R10 | 保持 W01/W04 契约；W07 新增 `IMPACT`/`DELIVERY`/`WORKER` 三分表并接入 `lookupErrorCode`，**R10 十三码键集合不变** | `src/v2/error-contract.mjs` | `test/v2-p0-07.js` 第 1 项断言 13/16/5/6 码与 `EXPORT_FAILED` 502 | 通过（静态 + 领域） |
| R12 | 保持既有状态（W07 的「待分析 / 检查失败 / 基准过期」由 `catalogStateRoute` 事件状态与 worker 作业状态体现，**界面贯通属 P0-10 未做**） | `src/v2/async-worker.mjs` 作业状态 + `catalog_events` 状态 | `test/v2-p0-07.js` 失败重跑用例：失败事件保持 pending、成功后恢复 done | 部分完成 |
| T09 | **已实现且有验证证据（HTTP 级 + 领域级，W07）** | `classifyContent` 事实冲突优先、`assertExportable` 导出闸口、`correctImpact` 纠正依据重做 | 容量改变 + 旧图含原容量 → `must_update` + `hit_fields=['容量']`；导出闸口 `IMPACT_CONFLICT_EXPORT_BLOCKED`；历史内容版本与快照保留可读；豁免事实冲突被 `IMPACT_FACT_CONFLICT_WAIVER_FORBIDDEN` 拒绝；纠正后 `facts_consistent → no_update` 可导出 | 通过（模拟） |
| T14 | **已实现且有验证证据（HTTP 级 + 领域级，W07）** | `createDelivery`/`reissueCredential`/`fetchDelivery` | 全链 201 + `charged:true`；同规格重放 `charged:false`；凭证重签发 + 取件成功 / 错误 token 403；`EXPORT_FAILED` 502 不扣高清且 release 回款；失败后重试成功 | 通过（模拟） |
| T17 | **部分完成（W07 已验证事件/影响分析作业失败重跑：不重复、不伪造、不清零、未知隔离、原始证据保留、事件恢复；生产数据迁移重跑属 P0-09 未做）** | `rerunJob`（已成功拒 `WORKER_JOB_ALREADY_SUCCEEDED`、failed/dead_letter 置回 pending 但保留 history/attempts/runs）、`processJob`（同 attempt 不重复写评估）、`commitJob`/`failJob` fencing 校验 | `test/v2-p0-07.js`：首跑 failed（assessments=0、事件 pending）→ rerun → 自动消费成功（assessments=1、runs=2、history 含 rerun、事件 done）；迟到旧 token `FENCING_TOKEN_REJECTED` 且不落盘 run | 部分完成（模拟） |
| R02/T03/T04 | 保持 W02–W06 已验收状态；W07 新增 impact/deliveries/worker 端点的未认证 401、CSRF 拒绝、跨租户 403/404、编辑人员 `publish_and_adopt` 403 负例 | `src/api.mjs` `v2W07Route` 走统一主链 + `requireV2Operation` | `test/v2-p0-07.js` 第 11 项 | 通过（模拟） |
| R03/R05/R07/R08/R09 | 未变化（本包无商品档案/素材/生产链/局部编辑/审核改动） | — | — | 保持既有状态 |

**如实边界（不得宣称已解决）**：① W07 的 V2 影响分析/交付链与 legacy `src/change.mjs`/`src/depgraph.mjs` 影响规则、`src/jobs.mjs` exports（固定 URL、无权益/凭证/预留结算）是**两套并存语义**，不改写 legacy，统一映射属 P0-09；② 三分类基于**确定性字段规则**（容量/净含量/数量/规格/包装/颜色/尺寸等），**未接真实视觉比对/OCR/AI 模型**（`model_version` 恒 null），复杂画面文字/构图变化仍需人工复核，批量影响分析/AI 辅助/只重试失败项/预算分批属 **P1-05** 未做；③ 高清交付文件为**确定性哈希引用、标 `testing:true`**，未接真实高清文件生成/对象存储/CDN，高清次数为内部演示权益非真实货币或可购买套餐；④ **真实异步 worker 是单进程内事件循环**（`setTimeout` 后台 tick + `store.mutate` 串行化），**独立多写进程 / 进程级 kill 崩溃恢复未验证**（W04-R3/X16）；启动于 `server.mjs listen()`、`close()` await `stop()`，无作业时 `tickOnce` 只读不写盘以保证 W01–W06 回归零副作用；⑤ worker **只消费 `v2_worker_jobs`**，W03 发布产生的 `catalog_events` 须 `/api/v2/worker/bridge/:eventId` 显式桥接，W04 outbox 事件须 `/api/v2/worker/outbox/:eventId` 显式纳管，未桥接事件保持 W03 手工 settle 行为；⑥ **T17 本轮只覆盖事件/作业消费重跑**，本地无存量样本，**生产数据迁移重跑属 P0-09**，未冒充生产迁移演练；⑦ `EXPORT_FAILED` 为 R10 定义的 502，`api.mjs` 既有逻辑对 status≥500 的 ApiError 打日志堆栈（非 W07 缺陷）；⑧ 全量 `npm test` 未跑（三组回归实为 52 文件全量清单分三组）、浏览器走查、真实模型/支付/生产迁移、多进程事务并发边界均未验证。

## W08 后的状态更新（2026-11-29 21:48，本节优先于上方表格对应行）
| 需求 | 状态 | 实现 | 验证证据 | 结论 |
|---|---|---|---|---|
| R07 | **部分完成（W08 建立 P0 基础文生图生产链的版本绑定与能力校验：冻结全字段快照、商品快照不可省略、SPU 级原因必填、提交后资料更新不影响执行、未验证能力入口不可用、事实未确认仅概念草稿；与 legacy 生产链及 W04 任务状态机仍两套并存，统一映射属 P0-09）** | `src/v2/production.mjs` `createProductionJob`（复用 W04 `validateQuoteForSubmit`/`normalizeQuoteInput` 的 `input_hash`、W05 `assertReferenceable`/`assertFactEvidence`/`recordDependency`）、`PRODUCTION_CAPABILITY_MATRIX`、`assertProviderReady`；`src/store.mjs` 4 表；`src/api.mjs` `/api/v2/production/*` | `test/v2-p0-08.js` 第 3 项（T07：替换素材 + 改商品后 `binding_hash`/`version_id`/`sha256`/`context_hash` 不变；改 input 旧 quote → `QUOTE_INPUT_MISMATCH`）、第 2/4 项（能力矩阵、context_hash/sku_scope_reason/workspace 裁决）、HTTP 第 9 项 | 通过（模拟）；**部分完成** |
| R08 | **部分完成（W08 建立 P0 基础规则检查：三维度 + 用途确定性检查、硬事实失败不被美学高分覆盖、视觉质量模型未配置恒 `unavailable`→`needs_human`、报告含结论/可见证据/问题区域/失败原因/保留项/下一步、人工确认仅店主/管理员且需理由 + 报告；三轮 Agent/局部编辑/图生图属 P1 或未验证，未做）** | `runDeterministicReview`/`confirmProduction`、`REVIEW_RULE_VERSION`、`WAIVER_ROLES` | `test/v2-p0-08.js` 第 5/6 项（硬事实 + 美学 99 仍 `not_passed`；编辑越权 403；reason<8 字 422；无报告 409；硬事实 adopt 409）、HTTP 第 10 项 | 通过（模拟）；**部分完成** |
| T07 | **已实现且有验证证据（HTTP 级 + 领域级，W08；模拟 Provider）** | 冻结 `binding_snapshot` + `binding_hash`；生成/检查/采用全从冻结快照读，不重查当前素材/商品 | 替换素材版本 + 改 `context_hash`/`spu_version` 后冻结快照与生成记录 `input_hash`/`binding_hash` 不变；输入改变需另建任务重新报价 | 通过（模拟） |
| R10 | 保持 W01/W04 契约；W08 新增 `PRODUCTION_ERROR_CATALOG` 17 码并接入 `lookupErrorCode`，**R10 十三码键集合不变** | `src/v2/error-contract.mjs` | `test/v2-p0-08.js` 第 1 项断言 13/17 码、`QUOTE_INPUT_MISMATCH`/`COST_VALUE_INVALID`/`AI_REFERENCE_NOT_FACT` 复用码与未知码回退 500 | 通过（静态 + 领域） |
| R05 | 保持 W05 边界；W08 AI 产出只登记 `v2_ai_references`（`fact_trust:'not_fact'`/`promoted_to_asset:false`）、`authenticity_passed:false`、概念草稿标记，不写入 `v2_source_assets`/`v2_asset_versions` | `confirmProduction` 复用 `recordAiReference` | `test/v2-p0-08.js` 第 6 项 | 通过（模拟） |
| R02/T03/T04 | 保持 W02–W07 已验收状态；W08 新增 production 端点的未认证 401、CSRF 拒绝、跨租户 404、编辑人员 `publish_and_adopt` 403 负例 | `src/api.mjs` `v2ProductionRoute` 走统一主链 + `requireV2Operation` | `test/v2-p0-08.js` 第 8/10 项 | 通过（模拟） |
| R01/R03/R04/R06/R09/R11/R12 | 未变化（本包无身份/商品档案/影响分析/订阅/界面改动） | — | — | 保持既有状态 |

**如实边界（W08，不得宣称已解决）**：① W08 生产链是独立 V2 模块 + 4 张新表，与 legacy `jobs.mjs`/`m06.mjs`/`spec.mjs`/`pricing.mjs`/`product-context.mjs` 及 W04 统一任务状态机**多套并存**，不改写 legacy、不新建第五套任务状态机，统一映射属 P0-09；② **模拟 Provider 确定性样本**（`sample_hash` 哈希引用、`object_key:null`、`testing:true`），无真实模型/视觉质量/OCR/真实账单/真实图片文件/对象存储/CDN，视觉质量维度恒 `unavailable`，**不得宣称真实生成质量或真实交付已验收**；③ `cost.status:'unknown'` 时估算/实际两金额恒 `null` 不填 0，usage 标 `simulated`，**未与 W04 账本预留/结算串联**（不调用 `submitTask`、不产生用户费用，统一属 P0-09/P0-10）；④ **未接真实异步生产调度**（生成为确定性同步模拟，不接 W07 `async-worker`，因 04 依赖图 P0-05 前置不含 P0-07）；⑤ 商品快照由 `bindings.context_hash` 引用冻结，**未重建 W03 `resolveEffective` 全链**（业务不变量「不可省略 + 提交后不变」已保留）；⑥ 三轮 Agent/修订/图生图/蒙版/多图/透明背景/特定分辨率属 P1 或未验证能力，入口保持不可用；真实未验收 Provider（`acceptance:'not_verified'` 且 mode≠mock）入口返回 `PRODUCTION_PROVIDER_NOT_VERIFIED`；⑦ 界面贯通属 P0-10；⑧ 全量 `npm test` 未跑（三组回归实为 53 文件全量清单分三组）、无浏览器走查、真实模型/支付/生产迁移、独立多写进程/进程级崩溃恢复、多进程事务并发边界均未验证。

## W09 后的状态更新（2026-11-30，本节优先于上方表格对应行）
> W09 = P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级。**沙盒口径底座**（`testing:true`、宿主注入剖面、无真实费用）；V03/V08/B01 仍未冻结，故 R11 记**部分完成**，不得改写为「订阅/支付已实现」。

| R / T | 状态 | 现有实现位置（真实调用链证据） | 验收用例 | 结果 |
|---|---|---|---|---|
| R11 | **部分完成（W09 建立 P0-08 可配置底座：套餐配置版本 + 订单 + 沙盒支付核验 + 三账对账 + 权益周期/到期降级；订单七态与 W04 任务状态机分离；不改写 legacy 支付链与 V1.0 单单位账本）** | `src/v2/subscription.mjs`（1010 行：配置版本/冻结快照/结账/T13 核验链/退款/到期/三账对账/沙盒 Provider）、`src/store.mjs` 5 表、`src/api.mjs` 17 个 `/api/v2/subscription/*` 端点、`frontend/api.js` 17 封装、`SUBSCRIPTION_ERROR_CATALOG` 19 码 | `test/v2-p0-09.js` 14 项（领域 10 + HTTP 4） | 通过（模拟/沙盒）；**真实收款、真实套餐上架、真实价格/含量/有效期仍未实现或冻结** |
| T13 | **已实现且有验证证据（HTTP 级 + 领域级，W09；沙盒 Provider）**：服务端 `verifyNotify` 验签产出 `verified` → 逐项核验订单号/交易状态/金额/币种/商品配置/归属/交易号复用；假回调、错金额/币种/配置/归属、缺交易号、交易号跨订单复用一律拒绝且**错误回调落 `notify_rejected` append-only 审计**；重复/乱序回调只发一次权益；未知交易状态标 `reconcile_required` 不盲重试；退款异常/未知结果同样标待核实 | `settlePaymentNotification`、`requestRefund`、`v2SandboxPaymentProvider`；`src/api.mjs` notify 端点沿用 W07 `EXPORT_FAILED` 范式（业务失败 mutate 落盘、mutate 之外抛统一错误体） | `test/v2-p0-09.js` 第 5/6/7/12 项：9 类拒绝 + 双发防护 + 错误回调后 `GET /events` 含 `notify_rejected` 且订单仍 `pending_payment` | 通过（模拟）；真实支付验签/解密与微信商户资质（B01）**未验证** |
| T15 | **已实现且有验证证据（HTTP 级 + 领域级，W09；可注入 clock 显式裁决）**：会员到期保留资产、关闭高级功能、超限保留已有禁新增；购买点数/高清批次 `expires_at:null` 不因会员到期撤销；赠点批次按独立周期回收；`v2_ledger_reservations` 不清零、过期余额释放不恢复可用；重跑幂等不重复扣减；到期后策略只读放行/高级拒绝 | `evaluateExpiry`、`operationAllowedAfterExpiry`、`EXPIRED_ALLOWED_OPERATIONS`/`EXPIRED_DENIED_OPERATIONS` | `test/v2-p0-09.js` 第 9/14 项：赠点到期回收 3 / 购买 10 保留 / `purchased_lots_skipped=2` / `reservations_untouched=true` / `advance(31天)` 后 `draft_and_produce=false`、`view_assets=true`、三账仍 balanced | 通过（模拟）；**无真实定时清理进程**，V08 购买点数有效期未冻结 |
| T14 | 保持 W07 已验证状态（高清交付模拟口径）；W09 复用 W04 `appendV2Entry` 双单位账本发放 `hd_download`，不改写 W07 交付链 | `src/v2/delivery.mjs`（只读，未改） | W07 `test/v2-p0-07.js` 保持通过（W09 三组回归含 159/187 项） | 通过（模拟） |
| R10 | 保持 W01/W04 契约；W09 新增 `SUBSCRIPTION_ERROR_CATALOG` 19 码并接入 `lookupErrorCode`，**R10 十三码键集合不变**，`PAYMENT_PENDING` 继续复用已登记的 202 | `src/v2/error-contract.mjs` | `test/v2-p0-09.js` 第 1 项断言 13/19 码、各码 status 与未知码回退 500 | 通过（静态 + 领域） |
| R02/T03/T04 | 保持 W02–W08 已验收状态；W09 新增 subscription 端点走统一主链 + `requireV2Operation('billing_and_refund')`；同租户 editor 写操作 403、只读契约 200、跨租户 404、未认证 401、CSRF 拒绝 | `src/api.mjs` `v2SubscriptionRoute` + `requireV2Operation` | `test/v2-p0-09.js` 第 11/13 项 | 通过（模拟） |
| R01/R03/R04/R05/R06/R07/R08/R09/R12 | 未变化（本包无身份/商品/素材/影响分析/生产链/界面改动） | — | — | 保持既有状态 |

**如实边界（W09，不得宣称已解决）**：① W09 是「独立 V2 模块 + 5 张新表」，与 legacy `billing_orders`/`payment_events`/`credit_lots`、`src/credits.mjs` 单单位账本、`src/plans.mjs` 硬编码 5 档价格**两套并存**，不改写 legacy、不把硬编码价当定价依据，统一映射属 P0-09；② **V03/V08/B01 未冻结** → 默认配置商业数字恒 `null`、`product_values_frozen:false`、`testing:true`、**无剖面结账一律 `SUBSCRIPTION_PLAN_NOT_FROZEN` 409**，不上架猜测套餐、不产生真实费用；宿主/测试注入的沙盒剖面仅供 T13/T15 确定性核验，恒标 `testing:true`/`real_money:false`，不得冒充真实可购买商品；③ 沙盒 Provider `verifyNotify` 只解析原始回调报文结构，**不声称完成真实验签/解密**；真实收款 Provider（`acceptance:'not_verified'` 或 `real_money:true`）由 `providerInfoOf` 一律拒绝（`SUBSCRIPTION_REAL_PAYMENT_NOT_VERIFIED` 503）；④ 购买点数有效期属 V08 未冻结 → 购买批次 `expires_at:null`、不臆造到期日；退款只登记反向账目支付事件 + `ledger_history_modified:false` + 权益回收 `deferred_until_V08_frozen`，**不臆造扣回比例、不修改历史账**；⑤ 到期降级为显式 `at` 裁决（可注入 clock），**无真实定时清理进程**；三账对账金额只用于沙盒确定性核对、`real_money:false`，差异单列 `discrepancies` 不抹平；⑥ 界面贯通属 P0-10（本包只改 `frontend/api.js` 17 封装）；⑦ 全量 `npm test` 一次性执行未跑（三组回归实为 54 文件全量清单分三组）、无浏览器走查、真实支付/生产迁移/部署、独立多写进程/进程级 kill 崩溃恢复、多进程事务并发边界均未验证。

## W10 后的状态更新（2026-11-30，本节优先于上方表格对应行）
> W10 = **P0-09 存量迁移演练（本地模拟 legacy 夹具口径）**。交付物：版本化映射计划、文件/引用/余额/权益四类对账报告、T17 失败重跑、T18 增量切换与回滚演练、反向兼容读取、CLI 隔离目录守卫。所有产出恒 `rehearsal:true`/`real_money:false`/`production_data_touched:false`，**只写 4 张迁移演练表，不写业务 V2 表、不改写 legacy、不触碰 `runtime/data.json`**；B04/V06/V08 未冻结部分不得改写为已确认。

| R / T | 状态 | 现有实现位置（真实调用链证据） | 验收用例 | 结果 |
|---|---|---|---|---|
| T17 | **部分完成 → 迁移演练口径已验证（W10）**：checkpoint 幂等续跑不重复写映射；失败批次可重跑且不清零 `attempts`/`history`/`maps`、不伪造半份结论；未知归属隔离、缺失版本引用 `legacy_unresolved`、原始证据保留；`injectFailure` 作为正常业务结果落盘 failed（不在 `store.mutate` 内抛错回滚） | `src/v2/migration.mjs` `applyMigrationBatch`/`rerunMigrationBatch`、`v2_migration_checkpoints` | `test/v2-p0-10.js` 第 5/6/14 项（领域 + HTTP 故障注入与重跑） | 通过（模拟夹具）；**生产数据迁移重跑与断点恢复仍需 B04 独立上线授权** |
| T18 | **已实现且有验证证据（W10；隔离演练）**：仅四类对账 `balanced` 时允许记录切换点；切换前失败→停迁移保留映射旧系统继续；切换后尚无新写→回原入口恢复队列；切换后已有新写→`backup_restore_forbidden:true`、导出增量按唯一 ID 回放/补偿、核对订单与余额后才回切、禁止盲恢复旧备份且不改 `job.state` | `simulateCutover`/`planRollback`、`v2_migration_jobs` | `test/v2-p0-10.js` 第 9 项（三情形回滚）+ 第 8 项（差异未解拒绝切换） | 通过（模拟夹具）；**真实灰度切换/上线开关属 B04 未授权项** |
| 03 文档 7.1 / 7.2（P0-09 出口） | **演练口径已实现（W10）**：七类旧数据只读盘点 + `source_snapshot_hash` + `MIGRATION_RULE_VERSION`；四批次按身份/空间 → 商品与素材 → 快照/任务/内容 → 账本与订单顺序；`resolveOwner` 沿引用链间接确认归属，整链不可解析才进隔离队列；缺字段 `unknown`、缺失版本引用 `legacy_unresolved`、旧额度 `legacy_unit` + `exchange_rate:null` + `deferred_until_V06_frozen`；文件只核 `sha256`、`private_file_copied:false` | `buildMigrationPlan`/`readLegacyCompatible`/`sampleLegacyFixture`、`v2_migration_maps` | `test/v2-p0-10.js` 第 2/3/4 项 | 通过（模拟夹具）；**真实存量归属与兑换比率未冻结，禁止臆造** |
| 四类对账报告（P0-09 出口） | **已实现且有验证证据（W10）**：文件哈希、版本引用闭合、各原始单位余额、已购权益/订单逐笔可解释；差异单列 `discrepancies` 不抹平、不以「迁移调整」填平；`balanced` 仅无差异时为 true；报告幂等、标 `rehearsal:true` | `verifyMigration`、`v2_migration_reports` | `test/v2-p0-10.js` 第 7/8 项（balanced / `hashMismatch` / `imbalancedOrder` 差异单列 + 重复 verify 幂等） | 通过（模拟夹具）；**无存量样本，未对真实账本对账** |
| R10 | 保持 W01/W04 契约；W10 新增 `MIGRATION_ERROR_CATALOG` 16 码并接入 `lookupErrorCode`，**R10 十三码键集合不变**；`MIGRATION_INCOMPLETE`(409)/`PAYMENT_PENDING`(202) 复用已登记码不重复登记 | `src/v2/error-contract.mjs` | `test/v2-p0-10.js` 第 1 项断言 13/16 码、各码 status、未知码回退 500 | 通过（静态 + 领域） |
| R02/T03/T04 | 保持 W02–W09 已验收状态；W10 新增 14 个 `/api/v2/migration/*` 端点走统一主链 `resolveContext → assertSameOrigin → assertCsrf → requireAction` + 端点内 `requireV2Operation('dissolve_and_delete')`（矩阵仅 shop_owner=A）；未认证 401、CSRF 拒绝、跨租户 404 不泄漏存在性；**不新增 `V2_OPERATIONS`**（`test/v2-p0-01.js:95,123` 断言 owner 对所有 op 允许且矩阵列数 == op 数） | `src/api.mjs` `v2MigrationRoute` + 全部函数声明（防 `createApi` 447 行 TDZ）、`frontend/api.js` 14 封装 | `test/v2-p0-10.js` 第 1/11/12/13 项 | 通过（模拟） |
| R01/R03/R04/R05/R06/R07/R08/R09/R11/R12 | 未变化（本包无身份/商品/素材/影响分析/生产链/订阅/界面改动；只写 4 张迁移演练表） | — | — | 保持既有状态 |

**如实边界（W10，不得宣称已解决）**：① W10 是「独立 V2 模块 + 4 张演练表」的**本地演练**，只写 `v2_migration_jobs`/`v2_migration_maps`/`v2_migration_checkpoints`/`v2_migration_reports`，**不写任何业务 V2 表、不改写 legacy、不执行统一映射**；R01/R03/R04/R05/R06/R10/R11 的「两套语义并存」状态不变，统一映射仍需 V06 存量归属与旧额度兑换比率冻结后由生产迁移执行；② 本地 `runtime/data.json` 为空初始态（F03），**只接受构造的模拟 legacy 夹具**，CLI 数据目录 basename 必须以 `v2-migration-rehearsal` 开头、否则 `MIGRATION_PRODUCTION_DIR_FORBIDDEN` 403 且不写任何文件；③ 生产数据迁移/删除/重写、真实灰度切换/上线开关与监控、真实支付回调持久队列、生产备份与恢复演练均属 **B04 独立上线授权项**，本包未执行；④ 旧「成品/任务额度」保留 `legacy_unit` 与 `exchange_rate:null`/`deferred_until_V06_frozen`，**不臆造兑换比率、不清零余额**；无法确认租户的文件不发给任一新账户；⑤ 四类对账差异单列 `discrepancies` 不抹平，金额恒 `real_money:false`，不得作为真实财务依据；⑥ 界面贯通（P0-10）、全量 `npm test` 一次性执行（55 文件分三组）、浏览器走查、独立多写进程/进程级崩溃恢复、多进程事务并发边界均未验证；⑦ `test/v2-p0-10.js` 是 **W10 / P0-09**，不是 P0-10；`package.json` 显式清单 54 → 55 文件。

## W11 后的状态更新（P0-10 前后端贯通「可自主交付切片」；本节优先于上方表格对应行）

| 需求 / 用例 | W11 状态 | 实现位置 | 验证证据 | 结果 / 边界 |
|---|---|---|---|---|
| P0-10 前后端贯通 | **部分完成**：新增独立 V2 贯通页面/脚本/样式，真实调用 V2 端点，补齐 W01–W10「只加封装、无界面调用」缺口；不改写 legacy 前端 | `frontend/v2.html`、`frontend/v2-console.js`、`frontend/v2-console.css`；`src/server.mjs` `STATIC_FILES` 3 文件；`frontend/api.js` 13 封装 | `test/v2-p0-11.js` 第 12/13/14 项 + 独立实际运行联调 24/24 | 通过（真实 HTTP 服务）；**R12 八个页面只在契约面板登记，内容详情/编辑仍 `phase:'P1'`/`status:'deferred'`，不等于页面全部实现** |
| R10 统一错误体 | **已实现且有验证证据（W11 前端侧）**：`ApiFailure` 保留完整 `body`，前端 `errorFields()` 渲染 `code/message/action/retryable/trace_id/field/status`，401/403/422 不冒充「没有数据」，失败不渲染成成功 | `frontend/api.js` `ApiFailure.body`；`frontend/v2-console.js` `errorFields()`/`renderError()` | `test/v2-p0-11.js` 第 13 项（静态）+ 第 9/11 项（403/422/413 错误体） | 通过；`ERROR_CATALOG` R10 十三码键集合不变 |
| R10 错误码分表 | 新增 `CONSOLE_ERROR_CATALOG` **8 码**接入 `lookupErrorCode`，`CONSOLE_ROLLOUT_FORBIDDEN`(403)/`CONSOLE_DRAFT_TOO_LARGE`(413)/`CONSOLE_SESSION_NOT_FOUND`(404) 等；未知码回退 500；`PAYMENT_PENDING`(202)、`MIGRATION_INCOMPLETE`(409) 复用不重复登记 | `src/v2/error-contract.mjs` | `test/v2-p0-11.js` 第 1 项断言 13/8 码与各 status | 通过（静态 + 领域） |
| R12 页面清单 / 刷新恢复 / 禁止虚构 | **部分完成**：`buildRecoverySnapshot()` 只从服务端真实会话、草稿、append-only 事件、只读契约与 rollout 状态重建，`real_money:false`/`production_data_touched:false`/`rehearsal:true`，不虚构余额、订单、任务或真实指标；`sessionStorage` 仅存非敏感 UI 面板与会话 ID 引用 | `src/v2/continuity.mjs` `buildRecoverySnapshot()`；`frontend/v2-console.js` | `test/v2-p0-11.js` 第 5/10 项 + 独立联调刷新恢复 | 通过；**快照 `note` 含「不虚构余额、订单、任务或真实指标」属诚实边界声明，不是数据** |
| 上线开关及监控（04 第 3 节 P0-10 / 第 8 节发布门禁） | **部分完成（只读）**：`rolloutState()` 恒 `enabled:false`/`production_launch:false`/`rehearsal:true`/`monitoring:'unavailable'`/`p0_exit_reachable:false`，列 V01–V08/B01–B04 共 12 项；任何启用尝试先在 mutate 内落 `rollout_enable_rejected` append-only 审计，再于 mutate 之外抛 `CONSOLE_ROLLOUT_FORBIDDEN` 403 | `src/v2/continuity.mjs` `rolloutState()`/`attemptRolloutEnable()`；`src/api.mjs` `v2ConsoleRoute()` | `test/v2-p0-11.js` 第 2/3/9 项 + 独立联调 `data.json` 审计落盘 | 通过（只读状态 + 拒绝审计）；**无真实上线开关/灰度切换/生产监控/生产迁移与恢复演练（B04 未授权）** |
| R02/T03/T04 权限主链 | 新增 13 个 `/api/v2/console/*` 端点走统一主链 `resolveContext → assertSameOrigin → assertCsrf → requireAction`（`case 'v2'` 仍 `project:read`），写端点 `requireSession(ctx)` + `requireV2Operation(ctx,'draft_and_produce')`；未认证 401、CSRF 拒绝、跨租户 404 不泄漏存在性；**不新增 `V2_OPERATIONS`** | `src/api.mjs` `v2ConsoleRoute()` + 全部函数声明（防 `createApi` 466 行 TDZ） | `test/v2-p0-11.js` 第 8/10/11 项 | 通过 |
| T01–T18 / P0 出口 | **保持既有状态，出口不可达**：W11 不新增业务用例，不改写 W01–W10 业务表；`p0_exit_reachable:false` 如实标注 | `src/v2/continuity.mjs` `UNRESOLVED_BLOCKERS` | BLOCKERS.md 发布前条件 + `test/v2-p0-11.js` 第 2 项 | **端到端矩阵及阻塞项清零出口不可达** |
| store 兼容 | 新增 3 张贯通表 `v2_console_sessions`/`v2_console_events`/`v2_console_drafts`，`normalize()` 缺表补齐且**不 bump `schema_version`**（仍为 1），W08/W09/W10 表保留 | `src/store.mjs` `TABLES`/`EMPTY_DATA()` | `test/v2-p0-11.js` 第 1/10 项 + 独立联调 `data.json` | 通过（真实本环境） |

**如实边界（W11，不得宣称已解决）**：① W11 只交付「可自主交付切片」，**P0-10 出口「端到端矩阵及阻塞项清零」因 V01/V02/V03/V04/V06/V07/V08/B01/B04 全未解除而不可达**，按部分完成口径，不得宣称 P0 已完成或可生产上线；② 独立新页面不改写 legacy `index.html`/`home.js`/`wizard.js`/`workbench.js`，R12 八页面只在契约面板登记，内容详情/编辑仍 `deferred`，**不等于 R12 页面全部实现**；③ 无真实上线开关/灰度切换/生产监控/生产迁移/恢复演练（B04 未授权），只读 `monitoring:'unavailable'` 与 12 项阻塞清单；④ 无浏览器渲染/截图/交互走查，只有真实 HTTP 实际运行联调 24/24 与静态可访问性标记断言（**该缺口已由 W12 补齐，见下节**）；⑤ V2 与 legacy 多套语义并存、W01–W10 业务表与状态机不改写；⑥ 全量 `npm test` 未一次性执行（56 文件分三组，该缺口已由 W12 补齐）、独立多写进程/事务并发边界未验证；⑦ `test/v2-p0-11.js` 是 **W11 / P0-10**，不是 P0-11；`package.json` 显式清单 55 → 56 文件。

## W12 后的状态更新（P0-10 验证缺口补齐；2026-11-30 14:00）

**本包不新增需求实现、不改任何业务代码/测试/依赖**，只把 W11 遗留的两项「未验证」转为「真实（本环境）」证据，并更新对应矩阵行的验证列。

| 需求 / 验收点 | W12 变更 | 验证证据 | 状态 |
|---|---|---|---|
| 04 第 7 节「每例至少验证界面结果」「浏览器覆盖真实上传/确认/对比/下载」；02-PRD R12 页面必备异常/空态 | **证据补齐（非新实现）**：W11 独立 `v2.html` 经真实 Chrome `headless=new` + CDP 走查 74/74，覆盖首屏未登录态、页面表单真实注册、五面板切换、8 模块端点探测、403 完整统一错误体、422 敏感草稿拒绝、草稿 revision 递增、刷新恢复、可访问性（字号 ≥12px / `:focus-visible` / `prefers-reduced-motion` / skip-link 显形 / 真实 Tab 迁移 / 状态带文字）、移动 390 与窄屏 320 无横向溢出 | `outputs/w12-validation/w12-browser-walkthrough.json` + `shots/` 6 张截图（仓库外、不入库）；`/tmp/w12-browser-rerun.log` | **部分完成 → 证据已补齐**；仍不等于 T01–T18 全用例浏览器覆盖、不等于读屏器/真机/跨浏览器验证 |
| W11-R6 前半：全量 `npm test` 一次性执行 | **证据补齐（非新实现）**：托管 Node 22.22.2 一次性执行 `package.json` 56 文件清单 + `--test-concurrency=4` + 内联 `CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=1000000`，`588 项 / 587 pass / 0 fail / 1 skipped`、`PIPE_EXIT=0`、`NOT_OK=0`、`HOOK_FAILED=0`、耗时 4m14s | `/tmp/w12-full.log`；与 W11 三组回归 588 项一致 | **未验证 → 真实（本环境）**；不等于多进程事务并发边界验证 |
| `test/v2-p0-11.js` 正式测试 | 单独复跑确认 **14/14 / `EXIT=0`** | `/tmp/w12-p0-11.log` | 通过（零退化） |
| R10 统一错误体 / 上线开关只读 / R12 刷新恢复 / 权限主链 / T01–T18 / P0 出口 | **状态不变**：W12 未改任何实现，矩阵 W11 各行的「部分完成 / 出口不可达 / 12 项阻塞」结论全部保留 | 走查 F/G/I 段实测：403 `CONSOLE_ROLLOUT_FORBIDDEN` 完整字段、422 `CONSOLE_DRAFT_SENSITIVE` 且凭证不落盘、刷新恢复 `rehearsal:true`/`real_money:false`/`production_data_touched:false`、不虚构余额/订单 | **不宣称 P0 出口可达** |

**如实边界（W12，不得宣称已解决）**：① W12 只补两项验证证据，**不新增业务能力**，R/A/V/T 编号对应关系不变；② 浏览器走查为 Chrome `headless=new` 单浏览器，**未做读屏器实测、真机触摸、跨浏览器验证**；③ 一次性全量 `npm test` 是单进程 `--test-concurrency=4`，**独立多写进程 / 进程级崩溃恢复 / 多进程事务并发边界仍未验证**（W11-R6 后半保留）；④ 真实上线开关/灰度切换/生产监控/生产迁移/删除/重写/恢复演练仍属 B04 未授权；⑤ V01–V08/B01–B04 全未解除，P0 端到端矩阵及阻塞项清零出口**仍不可达**；⑥ R12 八页面仍只在契约面板登记、内容详情/编辑 `deferred`，**不等于 R12 页面全部实现**；⑦ V2 与 legacy 多套语义并存状态不变；⑧ `package.json` 仍 56 文件、`schema_version` 仍 1，W12 未新增/删除任何测试。

## W13 后的状态更新（W03-R4 解除归档端点 + 归档版本恢复路径）

| 需求/待办 | 状态 | 证据 |
|---|---|---|
| **W03-R4 解除归档端点 / 归档版本恢复路径** | **未实现 → 已实现（本地，未提交待授权）** | `POST /api/v2/catalog/projects/:id/versions/:v/unarchive`：`archive_assets` 权限（店主/管理员允许、编辑 403）、跨租户 404 不泄漏、未归档 409 `VERSION_NOT_ARCHIVED`、清 `archived_at`/`archived_by`/`archived_reason`、写 append-only `catalog_events` `kind:'version_unarchived'`（含 previous_* 与 reason）；`test/v2-p0-13.js` **5/5**；独立实际运行联调 **16/16** |
| R04「归档使用软删除」「恢复选定旧版本的内容作为新变更单」 | **部分补强**：归档 → 解除 → 恢复链路可走通；恢复先生成草稿、发布产生新版本 ID、历史与快照不删不改 | 联调 v1 → 归档 → 解除 → restore 草稿（base_version=当前 head）→ 发布 v3（新 ID ≠ v1）；测试断言 v1 的 `spu_snapshot`/`sku_snapshots`/`created_at` 不变 |
| T06（恢复旧版产生新版本 / 并发冲突） | **恢复路径已验证**；并发发布冲突仍由 W03 既有 `VERSION_CONFLICT` 覆盖，未改动 | `test/v2-p0-03.js` + `test/v2-p0-13.js` |
| 物理删除「有依赖禁止」闸口 | **不退化**：`DELETE .../versions/:v` 仍 409 `VERSION_HAS_DEPENDENTS`，提示改用 archive | 测试与独立联调均断言 |
| R10 统一错误体 / `ERROR_CATALOG` 十三码键集合 | **不变**：新码只进 `CATALOG_ERROR_CATALOG` 分表，`lookupErrorCode` 自动覆盖 | `test/v2-p0-13.js` 断言 `Object.keys(ERROR_CATALOG).length === 13` 且不含新码 |
| R12 八页面 / legacy 前端贯通（W11-R3） | **状态不变**：仍只在契约面板登记、内容详情/编辑 `deferred` | 不宣称 R12 完成 |
| 独立多写进程 / 进程级崩溃恢复 / 多进程并发（W12-R2） | **状态不变：仍未验证** | 一次性全量是单进程 `--test-concurrency=4` |
| 真实上线开关 / 生产监控 / 生产迁移 / 灰度 / 恢复演练（B04） | **状态不变：未授权、未执行** | `p0_exit_reachable:false` |

**如实边界（W13，不得宣称已解决）**：① W13 只闭环 W03-R4 一个实现缺口，**不新增业务表**（复用 `published_versions` + `catalog_events`）、不改写 legacy、不触碰生产数据；② 解除归档沿用 `archive_assets` 权限，**未新增 `V2_OPERATIONS`**、未扩 `ERROR_CATALOG` 十三码；③ 未归档再次解除是明确 409 `VERSION_NOT_ARCHIVED`，**不静默成功**；④ 解除只清软删除标记，**不删除记录、不倒改历史时间、不改变历史任务绑定**；⑤ **不等于 R04 全量验收、不等于 R12 八页面完成、不等于 P0 出口可达**；⑥ 无浏览器界面改动（仅 `frontend/api.js` 封装），浏览器证据沿用 W12 的 74/74（产物未变）；⑦ 独立多写进程/进程级崩溃恢复/多进程并发边界仍未验证；⑧ 真实上线开关/生产监控/生产迁移/灰度/恢复演练仍属 B04 未授权；⑨ `package.json` 显式清单 **56 → 57**（新增 `test/v2-p0-13.js`），`schema_version` 仍 1。

## W14 后的状态更新（W02-R2 店主转让完整流程）

| 需求/待办 | 状态 | 证据 |
|---|---|---|
| **W02-R2 店主转让完整流程** | **未实现 → 已实现（本地，未提交待授权）** | `POST /api/v2/workspace/owner-transfer` 发起（`manage_admins_transfer`：店主允许、管理员/编辑 403、个人空间 409、自己 422、店外账户 422、同空间仅一个 pending）；`GET` 查询；`POST …/:id/revoke` 撤销；`POST …/:id/accept|reject` 目标处置（前置路由，自备会话+同源+CSRF）；`test/v2-p0-14.js` **9/9**；独立真实 HTTP 联调 **24/24** |
| R02「至少一名店主」 | **两侧均成立**：① 移除最后一名店主沿用 W02 `MEMBER_LAST_OWNER` 409；② 转让时目标升店主 + 原店主降 `admin`，`owner_count` 恒为 1 | 测试断言 `owner_count === 1` 且成员行 `B=shop_owner/owner`、`A=admin/reviewer`；落盘复核 |
| R02「转让需目标接受成功后再撤旧店主权限」 | **已实现且顺序正确**：接受前原店主权限不变（拒绝/撤销路径断言原店主仍为 `shop_owner`）；接受后原店主**即时**失去店主专属权限（403 `details.v2_role:'admin'`，无需重新登录） | `test/v2-p0-14.js` 第 3/4 项；联调 L13–L17 |
| 权限矩阵「转让店主：店主 是 / 管理员 否 / 编辑 否」 | **一致**：复用 `manage_admins_transfer`，**未新增 `V2_OPERATIONS`**（保持 `test/v2-p0-01.js` 矩阵列数断言） | `src/v2/role-contract.mjs` 未改动；`test/v2-p0-14.js` 领域与 HTTP 负例 |
| R10 统一错误体 / `ERROR_CATALOG` 十三码键集合 | **不变**：11 个新码只进 `IDENTITY_ERROR_CATALOG`，`lookupErrorCode` 自动覆盖 | `test/v2-p0-14.js` 断言 `ERROR_CATALOG` 长度 13 且不含转让码 |
| 凭证不落盘 | **成立**：明文 token 只在 201 响应出现一次，落盘仅 `token_hash`（sha256，`randomBytes(24)`）；列表/详情视图不返回 `token_hash` | 测试与联调均遍历 `data.json` 断言明文 0 处 |
| R12 八页面 / legacy 前端贯通（W11-R3） | **状态不变（W14 撰写时）**：仍只在契约面板登记、内容详情/编辑 `deferred`；**W15 已把「成员/账单权益」一页改为可操作，见下方 W15 节** | 不宣称 R12 完成 |
| 转让 UI 入口 / 站内通知 / 转让历史列表页 | **W14 撰写时未做**；**W15 已补「发起/查询/撤销 + 目标接受/拒绝」可操作入口**，通知与历史列表页仍未做 | 见 W15 节 |
| 独立多写进程 / 进程级崩溃恢复 / 多进程并发（W12-R2） | **状态不变：仍未验证** | 一次性全量是单进程 `--test-concurrency=4` |
| 真实上线开关 / 生产监控 / 生产迁移 / 灰度 / 恢复演练（B04） | **状态不变：未授权、未执行** | `p0_exit_reachable:false` |

**如实边界（W14，不得宣称已解决）**：① W14 只闭环 W02-R2 一个实现缺口，新增 `owner_transfers` **一张表**且**不 bump `schema_version`**（仍 1，靠 `normalize()` 缺表补齐）、不改写 legacy、不触碰 `runtime/data.json`；② 复用 `manage_admins_transfer`、**未新增 `V2_OPERATIONS`**、未扩 `ERROR_CATALOG` 十三码；③ **转让 ≠ 移除原店主**：原店主降为 `admin`，保留成员身份与店铺访问，资产/任务归属不变；④ **转让 ≠ 版本回滚**，不删改任何历史；⑤ 接受/拒绝为协议所需预路由（目标会话可能仍在个人空间），与 D13 邀请接受同口径，**不是可复制的通用鉴权旁路**；⑥ **零 UI 改动，未做浏览器走查**；⑦ 独立多写进程/进程级崩溃恢复/多进程并发边界仍未验证；⑧ 真实上线开关/生产监控/生产迁移/灰度/恢复演练仍属 B04 未授权；⑨ `package.json` 显式清单 **57 → 58**（新增 `test/v2-p0-14.js`）；⑩ **不等于 R02 全量验收，不等于 P0 出口可达**。

## W15 后的状态更新（R12「成员/账单权益」页面完整实现）

| 需求/待办 | 状态 | 证据 |
|---|---|---|
| **R12 第 8 行「成员/账单权益」页面** | **已实现（本地，未提交待授权）**：独立前端模块 + 真实面板，不改写 legacy 前端 | `frontend/v2-members.js`（新增）、`frontend/v2.html` 的 `#panel-members`（14 个容器 id + `aria-labelledby`）、`frontend/v2-console.js` 导航与懒加载、`frontend/v2-console.css` 页面排版；`src/server.mjs` `STATIC_FILES` 登记 |
| R12「邀请、角色」 | **已落地**：成员列表（角色/来源/时间）、角色变更、两步确认移除、邀请创建/列表/撤销；按 R02 矩阵禁用越权按钮并写明原因 | `test/v2-p0-15.js` 第 3/4/5 项（编辑 403 `invite_remove_editor`、管理员邀请管理员 403 `INVITATION_FORBIDDEN`、店外 403 `TENANT_FORBIDDEN`）；真实 Chrome 走查 W2/W7/W9/W10 |
| R12「周期」 | **已落地（只读）**：订阅权益列表（plan/status/period_start/period_end/grants，`testing`/`simulated` 徽标）+ 到期后允许/禁止操作策略；未购买时显示空态而非虚构套餐 | `GET /api/v2/subscription/entitlements`、`/policy`；走查 W5/W6 |
| R12「三类余额、流水」 | **已落地（只读）**：创作点/高清次数分账展示（可用/预留/已消耗/累计发放 + lots），第三类订阅权益单列；append-only 流水逐行展示 | `GET /api/v2/ledger/balance`、`/entries`；走查 W3/W4/W17（页面数字与服务端账本逐项比对） |
| R12「必备异常/空态：邀请失效/到期/支付待核实」 | **部分落地**：邀请 `expired`/`revoked`、到期策略、权益空态、流水空态均由服务端状态渲染；**支付待核实**只在订阅沙盒契约中存在，本页未接入订单/支付明细视图（未编造界面） | 走查 W5/W6/W9/W10；`test/v2-p0-15.js` 第 3 项撤销态 |
| R02「任免管理员、转让店主仅店主」 | **保持**：页面按钮禁用只是提示，服务端仍唯一裁决；管理员发起转让 403、原店主降级后再发起 403 | `test/v2-p0-15.js` 第 4 项；走查 W16（降级后 403） |
| W14-R1「转让 UI 入口」 | **已闭环（UI 入口口径）**：成员页提供发起/查询/撤销 + 目标账户接受/拒绝输入；凭证只在创建响应显示一次 | 走查 W7/W8/W11/W12/W13/W14；`v2-members.js` 无 localStorage/sessionStorage 真实调用、无 innerHTML |
| W11-R3「R12 八页面」 | **1/8 已实现**：契约 `members_billing` 由 `console_slice` 改为 `implemented`，其余 7 页仍只读登记、`content_editor` 仍 P1 deferred | `src/v2/continuity.mjs` `R12_PAGES`；`test/v2-p0-15.js` 第 2 项断言 8 页数量不变 |
| R10 统一错误体在前端渲染 | **沿用 W11 契约**：成员页失败按 code/message/action/retryable/trace_id/field 逐项渲染，不把 403/422 显示成成功或「没有数据」 | `frontend/v2-members.js` `renderError()`；`ApiFailure.body`（`frontend/api.js`） |
| 既有阻塞项 V01–V08 / B01–B04 | **状态不变：全未解除** | `p0_exit_reachable:false` |

**如实边界（W15，不得宣称已解决）**：① 只实现 R12 八页面中的**一个**页面，**不等于 R12 全部完成、不等于 P0 出口可达**；② **不新增后端端点/业务表/`V2_OPERATIONS`/`ERROR_CATALOG` 十三码**，只复用 W02/W04/W09/W14 既有读数与写裁决；③ 三类余额与流水是**沙盒口径**（`testing:true`、内部演示点数），价格/含量/有效期仍属 V03/V08 未冻结项，**不得读成真实余额或真实套餐**；④ 空间切换走 `/api/auth/switch-tenant` 后 `location.reload()` 重建，面板偏好仍在 sessionStorage；⑤ 转让的站内/邮件通知、历史列表页、批量操作、多店主并发与「主动放弃店主」**仍未做**（W14-R1..R3 剩余部分）；⑥ **读屏器实测/真机触摸/跨浏览器未验证**，走查仅 Chrome `headless=new` 单浏览器；⑦ 独立多写进程/进程级崩溃恢复/多进程并发边界仍未验证（一次性全量 ≠ 并发边界）；⑧ 真实上线开关/灰度/生产监控/生产迁移与恢复演练仍属 B04 未授权。

## W16 后的状态更新（W12-R2 / T11 进程级并发边界验证；本节优先于上方表格对应行）

| 需求 / 条目 | W16 后状态 | 证据 |
|---|---|---|
| 04 第 7 节 T11「工作者领取后崩溃 → 租约接管 → 旧写被 fencing 拒绝 → 不重复扣费」 | **部分验证通过**：单进程内（V2）与「每进程写完即退出、下一进程重启 `init()` 重读磁盘」的顺序跨进程（V5）全链成立；**长驻多进程并发不成立** | `outputs/w16-validation/concurrency.json` V2 / V5 |
| 04 第 3 节 P0-04 出口「并发不超花、响应丢失不重扣、故障恢复」 | **仅单进程内成立**；跨进程并发不保证 | V2 / V3 / V5 / V6 |
| BLOCKERS W12-R2「独立多写进程 / 进程级崩溃恢复 / 多进程事务并发边界」 | **未通过 / 部分闭环**：并发多写 lost update（V3 lost=12）、长驻进程陈旧内存覆盖（V4 sentinel 消失）、并发 claim 双 holder（V6 两进程各 token=1）；只验证了顺序跨进程的崩溃接管 | V3 / V4 / V5 / V6 |
| `src/store.mjs` 持久化语义 | **未改动**：`init()` 一次性读盘 + 进程内 `queue` + `structuredClone(data)` + `writeFile/rename` 全量覆盖；**无跨进程锁 / 无写前重读 / 无版本 CAS** | `src/store.mjs` 158–289；`git diff --stat` 空 |
| R10 十三码 / V2 端点 / 业务表 / `V2_OPERATIONS` / `package.json` 测试清单 | **零改动**：W16 是纯验证包，不改实现、不新增测试文件、不写业务 V2 表 | `git status -sb` / `git diff --stat` |
| 既有阻塞项 V01–V08 / B01–B04 | **状态不变：全未解除** | `p0_exit_reachable:false` |

**如实边界（W16，不得宣称已解决）**：① 只做故障注入验证，**不修复** `store` 跨进程一致性（登记 W16-R1..R4，留独立工作包与逐次授权）；② **不宣称**多进程部署安全、不宣称 T11 在长驻多进程下成立、不宣称 W12-R2 已解除；③ 单进程一次性全量 **608 项**不是并发边界证据；④ **未验证**：`async-worker.mjs` `claimJob` 并发竞态、`writeFile/rename` 中途崩溃、EPERM 重试与跨进程交错、`putBlob` 竞态、真实生产多进程部署与网络分区；⑤ W16 **零实现文件改动**，仓库内仅六份文档更新；⑥ 落盘只有一份 capture 是「后写覆盖先写」的 lost update 结果，**不是** `uniqueOperationKey` 幂等保护的胜利。

## W17 后的状态更新（W14-R2 / W15-R3 转让历史 append-only 只读时间线；本节优先于上方表格对应行）

| 需求 / 条目 | W17 后状态 | 证据 |
|---|---|---|
| 02-PRD R02「至少一名店主，转让需目标接受成功后再撤旧店主权限」 | 转让 API（W14）与 UI 入口（W15）已闭环；**W17 补齐「历史可见性」**：`ownerTransferView` 补白名单只读 `history`（仅 event/at/by），既有 GET `/api/v2/workspace/owner-transfer` 每条转让带 append-only 事件链（created→accepted/rejected/revoked），与落盘逐项一致；店主切换后新店主可见完整历史 | `test/v2-p0-17.js` 4/4（HTTP 全链 7 事件与落盘逐项比对）；走查 W7/W18 |
| 02-PRD R12「成员/账单权益」通用要求「禁止…空按钮和虚构余额」 | 时间线**只读**：零控件（ol 与每 li 无 button/input/select/[data-action]）、不编造事件（未知 event 原样透出）、失败态按 R10 统一错误体渲染并与「无历史」明确区分、不回显明文凭证/`token_hash` | 走查 22/22（W9/W10/W11/W14/W20）；`test/v2-p0-17.js` C1 白名单断言 |
| BLOCKERS W14-R2「转让历史列表页与批量操作」 / W15-R3「批量操作 / 支付待核实界面明细」 | **仅「历史时间线」子切片闭环、两项均未完全解除**：批量撤销/转让与支付待核实明细 02-PRD 未定义语义，需产品确认，不擅自编造 | 本节 + BLOCKERS W17 节 |
| R10 十三码 / `V2_OPERATIONS` / 端点 / 业务表 / `schema_version` / `ERROR_CATALOG` | **零新增**：唯一后端改动是 `ownerTransferView` 视图纯函数补只读字段；不新增端点/表/错误码、不 bump `schema_version`（仍 1） | `git diff --stat`（5 个 ` M` + 1 个 `??`） |
| `package.json` 测试清单 | **59 → 60**（末位 `test/v2-p0-17.js`；W12/W16 编号空缺不补造） | `package.json:13` |
| 既有阻塞项 V01–V08 / B01–B04 | **状态不变：全未解除** | `p0_exit_reachable:false` |

**如实边界（W17，不得宣称已解决）**：① `ownerTransferView` 补字段**不是零后端改动**（改了一个视图纯函数），不得宣称纯前端增量；② 只闭环「历史时间线」子切片，**不宣称 W14-R2 / W15-R3 完全解除**（通知/批量/支付明细/多店主仍未做）；③ 读屏器/真机/跨浏览器未验证；④ `store` 跨进程一致性缺口（W16-R1..R4）未修复。

## W18 后的状态更新（W16-R1..R4 `store` 跨进程一致性；本节优先于上方表格对应行）

| 项 | W18 后状态 | 依据 |
|---|---|---|
| W16-R1 `store` 跨进程一致性 | **本地已修**：并发多写由 `lost=12` → `lost=0`（C3 落盘 24 条、按 pid 各 12 条、seq 各 0..11） | `src/store.mjs` 文件锁 + 锁内写前强制重读；`outputs/w18-validation/concurrency-w18.json` C3 |
| W16-R2 并发 claim 竞态 | **本地已修**：双 `ok/token=1` → 恰 1 个 holder + 1 个 `LEASE_HELD`，恰 1 份结算生效 | C6；`claimTask`/`claimJob` 业务层零改动，均由锁串行化自然收敛 |
| W16-R3 W12-R2「仅部分闭环」 | **三类时序本地均实测通过**（单进程 C2、顺序跨进程 T11 C5 六项条件全 true、并发跨进程 C3/C4/C6/C7d），但**真实生产多进程部署未验证，不宣称完全解除、不宣称可生产上线** | W18 验证为 `os.tmpdir()` 本地故障注入；B04 未授权 |
| W16-R4 未覆盖并发面 | **部分补齐**：`claimJob` 并发（C7a）、`putBlob` 并发（C7b）、持锁进程崩溃后 stale 锁恢复（C7c）、多轮跨进程交错（C7d 90/90） | EPERM 精确注入 / `writeFile`+`rename` 字节级中途崩溃 / 网络分区仍未验证，见 DECISIONS「W18 追加未验证」 |
| 04 第 3 节 P0-04 / 第 7 节 T10/T11 | **并发不超花、租约接管、旧写被 fencing 拒绝、不重复扣费**在修复后并发场景下仍成立（C5/C6） | C5 六项条件全 true；C6 `capture=1` / `item_settled=1` / consumed 恰等于 credits 且另一账本不误扣 |
| `data.json` 结构与 `schema_version` | **不变**（仍 1）；不新增表/字段/错误码/`V2_OPERATIONS`，`ERROR_CATALOG` R10 十三码键集合不变 | 锁是 `storeDir` 下的运行时目录，不写入 `data.json` |
| `package.json` 测试清单 | **仍 60 文件**（W18 不新增测试文件，验证脚本在仓库外） | 与 W16 一致，编号空缺不补造 |
| 既有阻塞项 V01–V08 / B01–B04 | **状态不变：全未解除** | `p0_exit_reachable:false` 不变 |

**如实边界（W18，不得宣称已解决）**：① 锁是**本机同 `storeDir` 的 advisory lock**，不解决网络分区、共享文件系统语义差异、真实生产多进程部署；② **不宣称 W12-R2 完全解除、不宣称多进程部署已可生产上线、不宣称 P0 出口可达**；③ 写路径性能退化约 **2.6×**（E03 单文件 452 秒 vs W17 约 170 秒），是「跨进程锁 + 写前强制重读」的固有代价，未做性能基准优化，不靠降断言或概率性跳过重读掩盖；④ `read()` 磁盘指纹快速路径在极端碰撞下可能返回上一快照，**写一致性不受影响**；⑤ 首跑 C7d = **X54 实现缺陷**（非断言错误）已修并复跑 10/10；⑥ 读屏器/真机/跨浏览器未验证；⑦ 一次性全量回归结果见 VALIDATION.md W18 节。

**状态更新（W18 收口后，以本段为准）**：前文「写路径性能退化约 2.6×」「锁目录」「一次性全量结果见 VALIDATION.md W18 节」为**目录锁首版**撰写时状态。最终实现＝**单文件 wx 锁**（`data.json.lock` 单文件 + `writeFile(flag:'wx')` + `rm` 释放），D123 锁内 `loadFromDisk({force:true})` 强制重读未改；新增 X55（夹具错误）/ X56（释放失败不冒泡，实现缺陷）与 D129–D134。最终验证：真实多进程故障注入 **10/10**、快速冒烟 24/24 lost=0、单文件复跑 m05 22/22 / r02 5/5 / r05 7/7、**一次性全量 60 文件 `612 / 611 pass / 0 fail / 1 skipped / PIPE_EXIT=0 / 522.6s`**（`311 ok`）。W16-R1 / W16-R2 本地已修、W16-R3 仍标记未完全解除（真实生产多进程部署未验证）、W16-R4 并发面部分补齐（C7a–C7d）；`schema_version` 仍 1、清单仍 60 文件、V01–V08/B01–B04 全未解除、`p0_exit_reachable:false` 不变。**不得宣称**：稳定零退化（311 在 `--test-concurrency=4` 下 1 次失败 / 1 次通过的非确定性波动）、性能零退化（约 2.05× 全量耗时）、W12-R2 完全解除、多进程部署可生产上线、P0 出口可达。
