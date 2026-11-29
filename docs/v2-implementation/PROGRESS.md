# V2.0 实施进度（PROGRESS）

更新：2026-11-29 21:48（**W08 = P0-05 基础文生图生产链已完成本地开发与验证：新增验收 11/11、三组受影响回归 545 项 / 544 pass / 0 fail / 1 skipped；尚未 commit/push，等待用户逐次单独授权；断点 W09**）。本文件不硬编码 W07 SHA，确切值见 `.workbuddy/memory/2026-11-29.md` / `git log -1`。**恢复工作时先读本文件，再核对代码实际状态，从断点继续。**

规格：`../../../outputs/千图百炼V2.0-产品与开发规格/00-阅读索引与编制说明.md` 至 `04-P0-P1-P2实施计划与验收矩阵.md`；R 编号见 02-PRD，T 编号见 04 第 7 节。
授权边界：本地代码/依赖/测试/迁移演练/文档可自主；**推送远端、生产部署/数据、真实支付、收费模型真实调用需另行明确授权**（用户 2026-11-29 指令 + 项目分阶段约束 B）。

## 新窗口恢复指引（2026-11-29 21:48）
1. 先读本文件 + 项目 `.workbuddy/memory/MEMORY.md` 与当天日志，确认断点 **W09**、**最新 commit SHA（W07 `9a8aa079b02fdc1085c74dc9bfb3ba547e006fc7`）** 与授权状态。**W08 已完成本地开发但尚未 commit/push**；确切命令、改动清单、测试证据见 `.workbuddy/memory/2026-11-29.md`（21:29 / 21:33 / 21:38 / 21:43 / 21:48 各段）。
2. 再核对代码实际状态：`git -C E:/游戏/千图百炼/qiantubailian-commerce status -sb`、`git rev-parse HEAD`、`git ls-remote origin refs/heads/product-rebuild-20261107`。**W08 未提交时**：HEAD/远端应一致为 W07 SHA，ahead/behind 0/0，工作区应有 W08 的 13 个改动文件（2 新增 + 11 修改，见下）+ `audit-report/`、`audit-work/` 两个未跟踪目录（用户确认不入库、不得覆盖/删除/提交），暂存区为空；**若 HEAD 已变为 W08 SHA，说明已按逐次单独授权提交，此时工作区应只剩两个审计目录**。任何情况都不要重复实现 W01–W08。
3. 再读 `REQUIREMENTS-MATRIX.md`、`DECISIONS.md`、`VALIDATION.md`、`BLOCKERS.md`、`MIGRATION.md` 补齐已完成包、验证证据与已知限制；各文件中「工作区未提交」均为撰写时状态，已随对应 commit 入库。
4. 从 **W09** 继续（按 04 文档第 3 节剩余候选：**P0-08** 套餐/订单/支付核验对账/权益周期及到期降级、**P0-09** 旧数据映射/legacy 兼容/演练/增量切换与回滚、**P0-10** 前后端贯通/刷新恢复/可访问性/上线开关及监控；**具体起点须先由用户/规格确认**，先读 02-PRD 与 04 原文再定可观察完成条件，不得凭记忆编造验收细节），不重复建设 W01–W08。
5. 两条强制约束继续生效：**约束 A** 全量操作/命令即时落盘到当天日志（append-only），**约束 B** 任何 commit/push 必须逐次单独授权；继续开发本身不需额外开工授权。W04（14:34）、W05（15:33）、W06（16:39）、W07（20:42）四次提交授权均已执行且用尽；**W08 及后续任何 commit/push 仍需逐次单独授权，授权不延伸到下一阶段或修复提交**。

## 当前断点
**W01–W07 已完成、验证并推送；W08（P0-05 基础文生图生产链）已完成本地开发、验证与六份记录更新，但尚未 commit/push，等待用户逐次单独授权。断点 W09（具体起点按 04 文档由用户/规格确认）。** 本窗口提交前只完成交接与证据展示，**不自行 commit/push**。
基线：分支 `product-rebuild-20261107`，**当前 HEAD/远端一致为 W07 SHA `9a8aa079b02fdc1085c74dc9bfb3ba547e006fc7`**，ahead/behind 0/0；`runtime/data.json` 为空初始态；F0 基线测试子集 128 项 / 127 pass / 0 fail / 1 skipped。工作区：`audit-report/`、`audit-work/` 未跟踪（不入库、不得覆盖/删除/提交）+ W08 的 13 个改动文件（未提交、暂存区为空）。
- W01 证据：新增验收 5/5；受影响回归 148 项 / 147 pass / 0 fail / 1 skipped。
- W02 证据：新增验收 `test/v2-p0-02.js` **12/12**；受影响回归三组合计 **467 项 / 466 pass / 0 fail / 1 skipped**。
- W03 证据：新增验收 `test/v2-p0-03.js` **10/10**；受影响回归三组合计 **477 项 / 476 pass / 0 fail / 1 skipped**。
- W04 证据：新增验收 `test/v2-p0-04.js` **12/12**；三组受影响回归合计 **489 项 / 488 pass / 0 fail / 1 skipped**。首轮两组各 1 个 `hookFailed` 已归因宿主 `safe-delete` 护栏，非退化；提高测试进程阈值后 0 fail。详见 VALIDATION.md W04 节。
- W05 证据：新增验收 `test/v2-p0-05.js` **14/14**；三组受影响回归合计 **503 项 / 502 pass / 0 fail / 1 skipped**。
- W06 证据：新增验收 `test/v2-p0-06.js` **15/15**；三组受影响回归合计 **518 项 / 517 pass / 0 fail / 1 skipped**。
- **W07 证据**：新增验收 `test/v2-p0-07.js` **16/16**（首跑 15/16，修两个真实实现缺陷后复跑 16/16）；三组受影响回归（G1 增 `test/v2-p0-07.js`）合计 **534 项 / 533 pass / 0 fail / 1 skipped**（+16 且全 pass，无退化、无 hookFailed）。详见 VALIDATION.md W07 节。
- **W08 证据（本窗口，本地未提交）**：新增验收 `test/v2-p0-08.js` **11/11**（首跑 8/11，3 处均为测试断言期望值写错、非实现缺陷，修正后复跑 11/11）；三组受影响回归（G1 增 `test/v2-p0-08.js`，文件组合与 W07 相同、仅多 1 文件）合计 **545 项 / 544 pass / 0 fail / 1 skipped**（+11 全 pass，G1 199 / G2 159 / G3 187，`not ok` 行 0、无 `hookFailed`、三组 EXIT=0）。领域冒烟 13 组 + HTTP 冒烟 12 组亦全绿；`data.json` 持久化含 4 张新表且 `schema_version` 仍 1。详见 VALIDATION.md W08 节。
- **提交记录**：W01–W03 单 commit `5e459a6`；W04 `79fe8ed`；W05 `5fdc330`；W06 `9a1503c`（14 文件 +1322/−45）；W07 `9a8aa07`（16 文件 +2595/−53，20:42 逐次单独授权），均已推送。**W08 尚未提交**。W04（14:34）/W05（15:33）/W06（16:39）/W07（20:42）四次提交授权均已执行且用尽，**W08 及后续 commit/push 仍需逐次单独授权**。

## F0 状态
| 包 | 状态 | 证据/说明 |
|---|---|---|
| F01 代码与指导盘点 | 完成 | 只读盘点：48 张表、全路由清单、认证/角色/支付/前端/测试逐项追踪；见 REQUIREMENTS-MATRIX.md |
| F02 C/A/V 与冲突评审 | 完成 | 见 DECISIONS.md；争议项保持暂定/待验证，未冒充已确认 |
| F03 数据/订单/余额/文件盘点 | 完成 | data.json 空初始态，无存量业务记录；见 MIGRATION.md |
| F04 模型供应商与能力/价格验证 | **阻塞（外部）** | V01/V02 未验证；适配层存在性与「未配置即不可用」状态已确认；见 BLOCKERS.md。**W08 用模拟 Provider 实现 P0 基础入口，不代表真实能力/价格已验证** |
| F05 状态契约/表约束/异常原型/测试映射 | 完成 | W01 统一错误/任务/三角色契约，W02 完成接入，W03 完成版本与变更单契约；DECISIONS.md D11–D18 |

## 首批可执行工作包
| 包 | 状态 | 对应 R / T | 依赖 | 修改范围 | 可观察完成条件 |
|---|---|---|---|---|---|
| **W01** P0-01 契约切片 | **完成** | R02/R10；T03/T04 子集 | 无 | `src/v2/` 两个模块；`src/api.mjs` 错误出口 + `/api/v2/contract`；`test/v2-p0-01.js` | 全站错误体带契约字段；三角色服务端裁决；回归无退化 |
| **W02** P0-01 身份与邀请 | **完成** | R01/R02 子集；T02/T03/T04/T16 | W01 | `src/v2/identity.mjs`、错误扩展码；`store.mjs` invitations；`auth.mjs` workspace_type；`api.mjs` 闸口/端点；`server.mjs`、`frontend/api.js`；`test/v2-p0-02.js` | 邀请哈希/过期/幂等/一邀请一账户；principal 统一；三角色接入写接口；撤权会话失效；467 项回归无退化 |
| **W03** P0-02 继承与发布 | **完成** | R03/R04；T05/T06 + T03/T04 负例 | W02 | `src/v2/spu-sku.mjs`、`src/v2/change-order-v2.mjs`、错误扩展码；`store.mjs` 6 张表；`api.mjs` `/api/v2/catalog/*`；`frontend/api.js`；`test/v2-p0-03.js` | 三态继承/恢复继承/有效值来源层级/固化快照；四态变更单；AI 不可用不显示通过；并发发布冲突带差异；恢复生成新版本；历史快照与 legacy 依据表不动；477 项回归无退化 |
| **W04** P0-04 账本分账与幂等 | **完成并已提交推送（`79fe8ed`）** | R10/R11；T10/T11/T12 | W01 | 新增 `src/v2/ledger-v2.mjs`/`quote-v2.mjs`/`task-v2.mjs`、`test/v2-p0-04.js`；改 `error-contract.mjs`、`store.mjs`（9 张表）、`api.mjs`、`frontend/api.js`、`package.json`；六份执行记录 | 双单位分账、报价绑定 `input_hash`/有效期、七态任务 + outbox + 租约/fencing + `reconcile_required`；12/12 + 489 项回归无退化 |
| **W05** P0-03 素材来源约束 | **完成并已提交推送（`5fdc330`）** | R05；T08；C05/C06 | W02 | 新增 `src/v2/source-assets.mjs`、`test/v2-p0-05.js`；改 `error-contract.mjs`（ASSET 18 码）、`store.mjs`（4 张表）、`api.mjs`、`frontend/api.js`、`package.json`；六份执行记录 | 来源类型×职责正交、六态上传、版本 append-only、私有内容无公开 URL、AI 不升级为事实；14/14 + 503 项回归无退化 |
| **W06** P0-06 游客会话与认领 | **完成并已提交推送（`9a1503c`）** | R01；T01/T02；A03/C01/V04 | W02 | 新增 `src/v2/guest-session.mjs`、`test/v2-p0-06.js`；改 `error-contract.mjs`（GUEST 19 码）、`store.mjs`（3 张表）、`api.mjs`、`server.mjs`、`frontend/api.js`、`package.json`；六份执行记录 | 凭证只存哈希且 ID 不能当凭证、V04 配置注入、演示与真实分开；认领同事务锁定 + 迁移作业、ID 映射闭合/断点续跑不重复发权益；清理两阶段；15/15 + 518 项回归无退化 |
| **W07** P0-07 影响分析与交付 | **完成并已提交推送（`9a8aa07`，20:42 逐次单独授权）** | R04/R06/R11/R12；T09/T17；BLOCKERS W04-R2/W03-R2 | W03/W04 | 新增 `src/v2/impact-analysis.mjs`、`src/v2/delivery.mjs`、`src/v2/async-worker.mjs`、`test/v2-p0-07.js`；改 `error-contract.mjs`（IMPACT 16 / DELIVERY 5 / WORKER 6 三分表）、`store.mjs`（5 张表）、`api.mjs`（19 端点）、`server.mjs`（worker 生命周期）、`frontend/api.js`（16 封装）、`package.json`；六份执行记录 | R06 三分类确定性（未知恒 needs_review、AI 不无依据判无需更新）、结论 append-only、人工豁免理由+权限+审计、事实冲突不得改标签（须纠正依据重做）、T09 容量冲突阻断导出且历史保留；R11 预留→校验→凭证→结算、同规格不重扣、凭证可重取、导出失败不扣高清（EXPORT_FAILED）；真实进程内异步 worker 自动消费 + 租约/fencing 拒绝迟到写 + 失败重跑不重复不伪造不清零；16/16 + 534 项回归无退化 |
| **W08** P0-05 基础文生图生产链 | **完成本地开发与验证，未提交（等待逐次单独授权）** | R07/R08 基础、R05/R10；T07；C05/C06/C08/C13、A01/A04 | W03/W04/W05（不含 W07，按 04 依赖图） | 新增 `src/v2/production.mjs`（733 行）、`test/v2-p0-08.js`；改 `error-contract.mjs`（PRODUCTION 17 码 + `lookupErrorCode` 接入）、`store.mjs`（4 张表）、`api.mjs`（11 端点 + 统一主链）、`frontend/api.js`（12 封装）、`package.json`（53 文件）；六份执行记录 | R07/T07 冻结全字段绑定快照（商品快照 `context_hash`、素材版本 + `sha256`、报价/费率版本、用途、模型、配置哈希），提交后替换素材/改商品仍用提交时版本与哈希、输入改变 `QUOTE_INPUT_MISMATCH` 需另建任务重新报价；适配器能力矩阵（未验证能力入口不可用、真实未验收 Provider 503）；R08 三维度 + 用途确定性检查、硬事实失败不被美学高分覆盖、视觉质量恒 `unavailable`→`needs_human`、人工确认仅店主/管理员且需理由 + 报告；成本估算≠实际、未知两金额 `null` 不填 0、故障注入落盘 failed、attempt 上限 3；AI 结果只登记 AI 内容引用、不授予商品真实性通过、不写入正式素材；11/11 + 545 项回归无退化 |
| W09（待定，见「下一步」） | **下一步** | 04 文档 P0-08 / P0-09 / P0-10 | 按规格 | 待用户/规格确认 | 不重复建设 W01–W08；提交仍需逐次单独授权 |

依赖图与完整工作包顺序以 04 文档第 3–6 节为准；P0-08..P0-10、P1、P2 在对应前置满足后启动。

## 阶段状态
- F0：完成（F04 外部阻塞）。
- P0：**进行中**，P0-01（W01+W02）、P0-02（W03）、P0-04（W04）、P0-03（W05）、P0-06（W06）、P0-07（W07）完成并已入库；**P0-05（W08）完成本地开发、验证与记录，尚未提交**；P0-08..P0-10 未开始。
- P1 / P2：未开始。
- 每包闭环：读需求与代码 → 定完成条件 → 实现 → 测试（权限/版本/账本/异常/故障注入） → 界面验证（涉及界面时） → 修复与回归 → 更新本文件与 REQUIREMENTS-MATRIX / VALIDATION。

## 当前已知限制（不得宣称已解决）
1. **V2 商品档案与 legacy 事实版本链是两套并存语义**：`/api/v2/catalog/*` 使用新建的 6 张表，不读写 `truth_versions`/`sku_profiles`/`specs`/`image_dependencies`。历史任务依据不受影响，但「统一商品模型」要到 P0-09 迁移处理，R03/R04 只记**部分完成**。
2. W06 已建立**独立 V2 游客链**，但 `frontend/home.js` 四步演示仍是纯内存 + sessionStorage 意图、未接入真实游客会话；R01 只记**部分完成**。T01/T02 已在 V2 链上验证（模拟），未做真实资产/权益/对象存储迁移。
3. 三角色矩阵已接入 session 模式敏感 action 与 V2 端点，但 **demo 四角色仍作测试替身保留**；`member:manage` 在 legacy `/api/members` 仍走四角色判定，不是全站三角色收口。店主转让完整流程仍只做规则拦截。
4. **W07 已建立真实进程内异步事件循环 worker**（start 后后台自动 tick 消费 `v2_worker_jobs`、settle 影响分析事件、幂等发布 W04 outbox、租约/fencing 拒绝迟到写、失败可重跑、tick 审计落盘），解决了 W04-R2/W03-R2 的「无真实 worker」；但这是**单进程内**事件循环，**独立多写进程 / 进程级 kill 崩溃恢复仍未验证**（W04-R3/X16，多进程写会绕过单进程 JSON `store.mutate` 串行化事务边界）。worker 只消费 `v2_worker_jobs`，**不自动扫描 W03 发布产生的 `catalog_events`**（须经 `POST /api/v2/worker/bridge/:eventId` 显式桥接），W03 手工 settle 行为保持不变。
5. W03 的 AI 检查 `report_ref` 是外部报告引用字段，**真实 AI/OCR 检查未接入**；W07 影响分析同样**确定性规则优先、无 AI/视觉模型接入**（`model_version` 恒 null），不据无依据判「无需更新」；**W08 视觉质量维度同样恒 `unavailable`**。
6. 归档为软删除且提供「有依赖禁止物理删除」闸口，但**解除归档端点未实现**（W03-R4 列 P0-07 或 P0-10，本轮未做）；`RESTORE_VERSION_ARCHIVED` 只提示需先解除归档。
7. **两套语义并存**：W04 已新建 V2 统一七态任务 + outbox/租约/fencing token/`reconcile_required` 持久化与创作点/高清下载双单位分账，W07 复用 `hd_download` 单位做交付预留/结算，但 legacy `credits.mjs` 单单位账本与 `jobs.mjs` 旧状态机仍是另一套、**四套状态机未统一**，统一映射属 P0-09（R10/R11 只记部分完成）；**订阅/套餐/支付核验/到期降级（T13/T14/T15）仍属 P0-08 未实现**，报价费率为内部演示点数非真实定价（V03/V08 未冻结）。
8. 全量 `npm test` 未在本环境执行（沙箱限制；W08 三组回归实为 53 文件全量清单分三组）；W01–W08 均无界面改动（仅 `frontend/api.js` 封装），**未做浏览器走查**；多进程/事务数据库并发边界未达生产要求；真实模型、真实支付、生产迁移均未验证；本地无存量数据，迁移演练只能用模拟 legacy 夹具。
9. `workspace_type` 升级 shop 后不可回退；邀请有效期 7 天与店铺席位上限属待冻结 A02/V04。
10. **W05 素材是独立 V2 模块 + 4 张新表**，与 legacy `data.assets`/`image_dependencies`/`src/images.mjs` 上传链**两套并存**；「统一素材模型」属 P0-09，R05 只记部分完成。W05 未接入真实 OCR/视觉模型、无真实病毒扫描；私有内容只提供同源凭证下的内部 `object_key`/`sha256`，未接对象存储或 CDN；上传上限标注 `testing:true` 属 V04 待冻结配置。
11. **W06 游客是独立 V2 模块 + 3 张新表**，与 legacy `sessions`/`accounts` 及前端演示**两套并存**；**V04 保留期/上传/调用限额/恢复手段未冻结**，当前由 `createApp/createApi` 注入 `guestLimits`、缺省为测试保护值并标 `testing:true`，**无真实定时清理进程、无凭证找回/恢复链路**；`applyMigration` 只产出 ID 映射与哈希核对，`private_file_copied:false`、`grants_issued` 不真实发放，未接真实对象存储/权益账本/文件复制。
12. **W07 高清交付与影响分析均为独立 V2 模块 + 5 张新表**，与 legacy `jobs.mjs` exports（固定 download_url、无权益/凭证/预留结算）及 `src/change.mjs`/`src/depgraph.mjs`（legacy 影响规则）**两套并存**，不改写 legacy；**文件为确定性哈希引用、标 `testing:true`，未接真实高清文件生成/对象存储/CDN**；高清次数为内部演示权益，非真实货币或可购买套餐。影响分析三分类基于确定性字段规则（容量/净含量/规格/包装/颜色/尺寸等），**未接真实视觉比对/OCR**，复杂场景（画面文字、构图变化）仍需人工复核。
13. **T17 本轮只实现「事件/影响分析作业消费失败重跑」**（不重复、不伪造、不清零、未知隔离、原始证据保留）；**生产数据迁移重跑与断点恢复属 P0-09**，本地无存量样本，未冒充生产迁移演练。批量影响分析、AI 辅助、只重试失败项、预算分批属 P1-05，本轮未做。
14. **W08 生产链是「独立 V2 模块 + 4 张新表」**（`v2_production_jobs`/`v2_generation_records`/`v2_review_reports`/`v2_production_outputs`），与 legacy `jobs.mjs`/`m06.mjs`/`spec.mjs`/`pricing.mjs`/`product-context.mjs` 及 W04 统一任务状态机**多套并存**，不改写 legacy、不新建第五套任务状态机（统一映射属 P0-09）。**模拟 Provider 确定性样本**（`sample.sample_hash` 哈希引用、`object_key:null`、`testing:true`），**无真实模型/视觉质量/OCR/真实账单/真实图片文件/对象存储/CDN**；`cost.status:'unknown'` 时两金额恒 `null`；**未与 W04 账本预留/结算串联**（不调用 `submitTask`、不产生用户费用，统一属 P0-09/P0-10）；**未接真实异步生产调度**（生成为确定性同步模拟，不接 W07 `async-worker`，因 04 依赖图 P0-05 前置不含 P0-07）；商品快照由 `bindings.context_hash` 引用冻结，**未在本包重建 W03 `resolveEffective` 全链**（业务不变量「不可省略 + 提交后不变」已保留）；三轮 Agent/修订/图生图/蒙版/多图/透明背景/特定分辨率属 P1 或未验证能力，入口保持不可用；界面贯通属 P0-10。F04/V01/V02 外部阻塞未解除，**不得宣称真实模型能力或真实交付已验收**。

## 下一步
1. **W08 尚未提交**：本地 13 个改动文件（2 新增 + 11 修改）+ 六份执行记录已就绪，需**用户逐次单独授权**后精确 `git add` → commit → push；未授权不提交、不推送，授权仅对 W08 当次有效，不延伸到 W09 或修复提交。展示改动与检查证据后等待授权。
2. **W09 起点（待用户/规格确认，本窗口不自行开工）**：按 04 文档第 3 节，P0-05 已完成，剩余 P0-08（套餐配置/订单/支付核验对账/权益周期及到期降级；依赖 P0-04 + V03/V08 未冻结）、P0-09（旧数据映射/legacy 兼容/演练/增量切换与回滚；依赖 F03 + P0-02/03/04/07/08，生产数据迁移需独立授权）、P0-10（前后端贯通/刷新恢复/可访问性/上线开关与监控；依赖 P0-01..09，出口要求阻塞项清零）。**新窗口须先由用户确认具体起点**，先读 02-PRD / 04 实施计划原文再定可观察完成条件，不得凭记忆编造验收细节；候选优先级建议结合 BLOCKERS W07-R1..R6 / W08-R1..R5 与 V03/V08/F04 冻结状态判断。
3. 另见 BLOCKERS W04-R1..R5、W05-R1..R4、W06-R1..R4、W07-R1..R6、W08-R1..R5；全量 `npm test` 在沙箱会卡死，跑受影响子集并如实标注；任何 commit/push 仍需逐次单独授权。
