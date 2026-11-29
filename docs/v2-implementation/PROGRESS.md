# V2.0 实施进度（PROGRESS）

更新：2026-11-29 16:39（W06 已随本次 commit 提交推送；W01–W05 均已入库；断点 W07，等待新窗口继续）。**恢复工作时先读本文件，再核对代码实际状态，从断点继续。**

规格：`../../../outputs/千图百炼V2.0-产品与开发规格/00-阅读索引与编制说明.md` 至 `04-P0-P1-P2实施计划与验收矩阵.md`；R 编号见 02-PRD，T 编号见 04 第 7 节。
授权边界：本地代码/依赖/测试/迁移演练/文档可自主；**推送远端、生产部署/数据、真实支付、收费模型真实调用需另行明确授权**（用户 2026-11-29 指令 + 项目分阶段约束 B）。

## 新窗口恢复指引（2026-11-29 16:39）
1. 先读本文件 + 项目 `.workbuddy/memory/MEMORY.md` 与当天日志，确认断点、**最新 commit SHA** 与授权状态（本文件不硬编码 W06 SHA，确切值见 MEMORY.md / 当天日志 / `git log -1`）。
2. 再核对代码实际状态：`git -C E:/游戏/千图百炼/qiantubailian-commerce status -sb`、`git rev-parse HEAD`、`git ls-remote origin refs/heads/product-rebuild-20261107`，确认 HEAD/远端一致、ahead/behind 0/0，且等于 W06 提交后的最新 SHA；工作区应只剩 `audit-report/`、`audit-work/` 两个未跟踪目录（用户确认不入库、不得覆盖/删除/提交）。
3. 再读 `REQUIREMENTS-MATRIX.md`、`DECISIONS.md`、`VALIDATION.md`、`BLOCKERS.md`、`MIGRATION.md` 补齐已完成包、验证证据与已知限制；各文件中「工作区未提交」均为撰写时状态，现已随对应 commit 入库。
4. 从 **W07（P0-07 影响分析与交付 / 真实异步 worker 与事件重跑，见 BLOCKERS W04-R2、W03-R2）** 继续，不重复建设 W01–W06。
5. 两条强制约束继续生效：**约束 A** 全量操作/命令即时落盘到当天日志（append-only），**约束 B** 任何 commit/push 必须逐次单独授权；继续开发本身不需额外开工授权。W04（14:34）、W05（15:33）、W06（16:39）的提交授权均已执行且用尽，**W07 及后续仍需逐次单独授权**。

## 当前断点
**W01–W03 已完成并推送（`5e459a6`）；W04（`79fe8ed`）、W05（`5fdc330`）、W06（本次 commit）均已完成、验证通过并推送；下一步 W07（P0-07 影响分析与交付 / 真实异步 worker 与事件重跑，R01/T01/T02 已由 W06 收口）。** 按用户长指令「持续推进」继续推进工作包，但任何 commit + push 仍须单独取得授权。
基线：分支 `product-rebuild-20261107`，HEAD/远端一致且为 W06 本次提交后的最新 SHA（确切值见 `.workbuddy/memory/2026-11-29.md` 与 `git log -1`），ahead/behind 0/0；`runtime/data.json` 为空初始态；F0 基线测试子集 128 项 / 127 pass / 0 fail / 1 skipped。工作区：`audit-report/`、`audit-work/` 未跟踪（用户确认不入库、不得覆盖/删除/提交），W06 的 14 个文件已全部入库、暂存区为空。
- W01 证据：新增验收 5/5；受影响回归 148 项 / 147 pass / 0 fail / 1 skipped。
- W02 证据：新增验收 `test/v2-p0-02.js` **12/12**；受影响回归三组合计 **467 项 / 466 pass / 0 fail / 1 skipped**。
- W03 证据：新增验收 `test/v2-p0-03.js` **10/10**；受影响回归三组合计 **477 项 / 476 pass / 0 fail / 1 skipped**（含 W03 新增 10 项）。
- **W04 证据**：新增验收 `test/v2-p0-04.js` **12/12**；三组受影响回归合计 **489 项 / 488 pass / 0 fail / 1 skipped**。首轮两组各出现 1 个 `hookFailed` 已归因宿主 `safe-delete` 护栏拦截测试 `t.after` 清理，非业务断言失败/非退化；隔离单跑全绿、提高测试进程阈值后干净汇总 0 fail。详见 VALIDATION.md W04 节。
- **W05 证据**：新增验收 `test/v2-p0-05.js` **14/14**（首跑 13/14，修 `v2AssetRoute` complete 路由缺陷后复跑）；三组受影响回归合计 **503 项 / 502 pass / 0 fail / 1 skipped**（+14 且全 pass，无退化、无 hookFailed）。详见 VALIDATION.md W05 节。
- **W06 证据**：新增验收 `test/v2-p0-06.js` **15/15**（首跑 9/15 → 复跑 14/15 → 修两个真实实现缺陷后 15/15）；三组受影响回归（G1 增 `test/v2-p0-06.js`）合计 **518 项 / 517 pass / 0 fail / 1 skipped**（+15 且全 pass，无退化、无 hookFailed）。详见 VALIDATION.md W06 节。
- **提交记录**：W01–W03 单 commit `5e459a6`（20 文件 +3969/−13）；W04 `79fe8ed`（15 文件 +2662/−21）；W05 `5fdc330`（13 文件 +1729/−24）；**W06 单 commit（14 文件：2 新增 + 6 修改代码 + 6 份执行记录，`git diff --stat` +400/−43 及 2×460 行新增文件）**，均已推送；本次 push 为 `5fdc330..<W06 SHA>`，确切 SHA 见 `.workbuddy/memory/2026-11-29.md` 与 `git log -1`。**四次提交授权均已用尽，W07 及后续 commit/push 仍需逐次单独授权**。

## F0 状态
| 包 | 状态 | 证据/说明 |
|---|---|---|
| F01 代码与指导盘点 | 完成 | 只读盘点：48 张表、全路由清单、认证/角色/支付/前端/测试逐项追踪；见 REQUIREMENTS-MATRIX.md |
| F02 C/A/V 与冲突评审 | 完成 | 见 DECISIONS.md；争议项保持暂定/待验证，未冒充已确认 |
| F03 数据/订单/余额/文件盘点 | 完成 | data.json 空初始态，无存量业务记录；见 MIGRATION.md |
| F04 模型供应商与能力/价格验证 | **阻塞（外部）** | V01/V02 未验证；适配层存在性与「未配置即不可用」状态已确认；见 BLOCKERS.md |
| F05 状态契约/表约束/异常原型/测试映射 | 完成 | W01 统一错误/任务/三角色契约，W02 完成接入，W03 完成版本与变更单契约；DECISIONS.md D11–D18 |

## 首批可执行工作包
| 包 | 状态 | 对应 R / T | 依赖 | 修改范围 | 可观察完成条件 |
|---|---|---|---|---|---|
| **W01** P0-01 契约切片 | **完成** | R02/R10；T03/T04 子集 | 无 | `src/v2/` 两个模块；`src/api.mjs` 错误出口 + `/api/v2/contract`；`test/v2-p0-01.js` | 全站错误体带契约字段；三角色服务端裁决；回归无退化 |
| **W02** P0-01 身份与邀请 | **完成** | R01/R02 子集；T02/T03/T04/T16 | W01 | `src/v2/identity.mjs`、错误扩展码；`store.mjs` invitations；`auth.mjs` workspace_type；`api.mjs` 闸口/端点；`server.mjs`、`frontend/api.js`；`test/v2-p0-02.js` | 邀请哈希/过期/幂等/一邀请一账户；principal 统一；三角色接入写接口；撤权会话失效；467 项回归无退化 |
| **W03** P0-02 继承与发布 | **完成** | R03/R04；T05/T06 + T03/T04 负例 | W02 | `src/v2/spu-sku.mjs`、`src/v2/change-order-v2.mjs`、错误扩展码；`store.mjs` 6 张表；`api.mjs` `/api/v2/catalog/*`；`frontend/api.js`；`test/v2-p0-03.js` | 三态继承/恢复继承/有效值来源层级/固化快照；四态变更单；AI 不可用不显示通过；并发发布冲突带差异；恢复生成新版本；历史快照与 legacy 依据表不动；477 项回归无退化 |
| **W04** P0-04 账本分账与幂等 | **完成并已提交推送（`79fe8ed`）** | R10/R11；T10/T11/T12 | W01 | 新增 `src/v2/ledger-v2.mjs`/`quote-v2.mjs`/`task-v2.mjs`、`test/v2-p0-04.js`；改 `error-contract.mjs`（LEDGER 扩展码）、`store.mjs`（9 张表）、`api.mjs`（端点）、`frontend/api.js`、`package.json`；六份执行记录 | 双单位分账、报价绑定 `input_hash`/有效期、七态任务 + outbox + 租约/fencing + `reconcile_required`、崩溃接管/迟到写拒绝、超时未知不盲重发/按政策释放；`test/v2-p0-04.js` 12/12、三组回归 489 项无退化（详见 VALIDATION.md） |
| **W05** P0-03 素材来源约束 | **完成并已提交推送（`5fdc330`）** | R05；T08；C05/C06 | W02 | 新增 `src/v2/source-assets.mjs`、`test/v2-p0-05.js`；改 `error-contract.mjs`（ASSET 18 码）、`store.mjs`（4 张表）、`api.mjs`（`/api/v2/assets/*`）、`frontend/api.js`（17 封装）、`package.json`；六份执行记录 | 来源类型×职责正交、六态上传（只 `succeeded` 可引用）、版本 append-only + 引用固定 `version_id`、私有内容无公开 URL、跨商品用途+显式冲突确认、有依赖先软删除归档、AI 结果只登记 `ai_content` 引用不写入正式素材/不自动填事实/不升级可信度；`test/v2-p0-05.js` 14/14、三组回归 503 项无退化（详见 VALIDATION.md） |
| **W06** P0-06 游客会话与认领 | **完成并已提交推送（本次 commit）** | R01；T01/T02；A03/C01/V04 | W02 | 新增 `src/v2/guest-session.mjs`、`test/v2-p0-06.js`；改 `error-contract.mjs`（GUEST 19 码）、`store.mjs`（3 张表）、`api.mjs`（`/api/v2/guest/*`）、`server.mjs`（`guestLimits` 注入）、`frontend/api.js`（9 封装）、`package.json`；六份执行记录 | 游客会话凭证只存哈希且 ID 不能当凭证、V04 配置注入 `testing:true`、演示与真实分开；认领锁定 + `migration_job` 同事务、ID 映射闭合/哈希一致/断点续跑不重复发权益、运行任务暂缓不无主化、A03 默认个人空间且转店铺显式确认；清理两阶段（过期先进待办、`confirm:true` 才删未迁移项）+ 迁移/运行任务延期 + 已迁移资产不删 + 认领与清理并发不丢；`test/v2-p0-06.js` 15/15、三组回归 518 项无退化（详见 VALIDATION.md） |
| W07 P0-07 影响分析与交付 | **下一步** | R06/R07；T09/T17；W04-R2/W03-R2 | W03/W04 | 待盘点 | 真实异步 worker 与事件消费/重跑、影响分析与交付链贯通（BLOCKERS W04-R2、W03-R2） |

依赖图与完整工作包顺序以 04 文档第 3–6 节为准；P0-05、P0-08..P0-10、P1、P2 在对应前置满足后启动。

## 阶段状态
- F0：完成（F04 外部阻塞）。
- P0：**进行中**，P0-01（W01+W02）、P0-02（W03）、P0-04（W04）、P0-03（W05）、P0-06（W06）完成并已入库；P0-05、P0-07..P0-10 未开始。
- P1 / P2：未开始。
- 每包闭环：读需求与代码 → 定完成条件 → 实现 → 测试（权限/版本/账本/异常） → 界面验证（涉及界面时） → 修复与回归 → 更新本文件与 REQUIREMENTS-MATRIX / VALIDATION。

## 当前已知限制（不得宣称已解决）
1. **V2 商品档案与 legacy 事实版本链是两套并存语义**：`/api/v2/catalog/*` 使用新建的 6 张表，不读写 `truth_versions`/`sku_profiles`/`specs`/`image_dependencies`。历史任务依据不受影响（T05 有 HTTP 证据），但「统一商品模型」要到 P0-09 迁移处理，R03/R04 只能记为**部分完成**。
2. W06 已建立**独立 V2 游客链**（3 张表 + 9 端点 + 15 项验收），但 `frontend/home.js` 四步演示仍是纯内存 + sessionStorage 意图、未接入真实游客会话；R01 只记**部分完成**（演示与真实分离、真实体验贯通属 P0-10）。T01/T02 已在 V2 链上验证（模拟），未做真实资产/权益/对象存储迁移。
3. 三角色矩阵已接入 session 模式敏感 action 与 V2 端点，但 **demo 四角色仍作测试替身保留**；`member:manage` 在 legacy `/api/members` 仍走四角色判定，不是全站三角色收口。店主转让完整流程仍只做规则拦截。
4. W03 的**影响分析事件只有 pending/done/failed 状态与 settle 端点，没有真实异步消费 worker 与重跑端点**；W04 虽已建立 V2 outbox 表 + 租约/fencing 持久化状态机，但**仍未启动真实异步 worker 进程**（崩溃恢复为可注入 clock + 显式持久化动作的模拟故障注入，非进程级实测），事件真实消费与重跑仍属 P0-07/W07（BLOCKERS W04-R2）。
5. W03 的 AI 检查 `report_ref` 是外部报告引用字段，**真实 AI/OCR 检查未接入**；验收走「不可用 → 有理由人工复核」路径，`aiPassed` 分支的 `report_ref` 为模拟证据，不得写成真实检查通过。
6. 归档为软删除且提供「有依赖禁止物理删除」闸口，但**解除归档端点未实现**；`RESTORE_VERSION_ARCHIVED` 只提示需先解除归档。
7. **两套语义并存**：W04 已新建 V2 统一七态任务 + outbox/租约/fencing token/`reconcile_required` 持久化（9 张 `v2_*` 表）与创作点/高清下载双单位分账，但 legacy `credits.mjs` 单单位「张」账本与 `jobs.mjs` 旧状态机仍是另一套、**四套状态机未统一**，统一映射属 P0-09 迁移（REQUIREMENTS-MATRIX 中 R10/R11 只记部分完成）；**订阅/套餐/支付核验/到期降级（T13/T14/T15）仍属 P0-08 未实现**，报价费率为内部演示点数非真实定价（V03/V08 未冻结）。
8. 全量 `npm test` 未在本环境执行；W01–W06 均无界面改动（仅 `frontend/api.js` 封装），**未做浏览器走查**；多进程/事务数据库并发边界未达生产要求（单进程 JSON `store.mutate` 串行化，T10/T02 并发恰一成功仅在该前提下成立）；真实模型、真实支付、生产迁移均未验证；本地无存量数据，迁移演练只能用模拟 legacy 夹具。
9. `workspace_type` 升级 shop 后不可回退；邀请有效期 7 天与店铺席位上限属待冻结 A02/V04。
10. **W05 素材是独立 V2 模块 + 4 张新表**，与 legacy `data.assets`/`image_dependencies`/`src/images.mjs` 上传链**两套并存**：`/api/v2/assets/*` 不读写 legacy assets 表，历史任务引用与 legacy 上传端点不受影响，但「统一素材模型」属 P0-09，R05 只记部分完成。W05 未接入真实 OCR/视觉模型、无真实病毒扫描，文件校验仅为文件头/尺寸/mime/哈希与声明一致性；私有内容只提供同源凭证下的内部 `object_key`/`sha256`，未接对象存储或 CDN；上传大小/数量上限标注 `testing:true` 属 V04 待冻结配置，未冒充已确认；AI 内容引用只是登记，未实现把 AI 结果正式发布为商品内容的生产链。
11. **W06 游客是独立 V2 模块 + 3 张新表**，与 legacy `sessions`/`accounts` 及前端演示**两套并存**：游客会话不塞 `sessions`（避免 `pruneAuthState` 在 register 前误清理），V2 端点不改写 legacy 注册主流程；但 **V04 保留期/上传/调用限额/恢复手段未冻结**，当前由 `createApp/createApi` 注入 `guestLimits`、缺省为测试保护值并标 `testing:true`，**无真实定时清理进程、无凭证找回/恢复链路**；`applyMigration` 只产出 ID 映射与哈希核对，`private_file_copied:false`、`grants_issued` 不真实发放，未接真实对象存储/权益账本/文件复制；`frontend/home.js` 演示未接入；游客体验界面与统一映射属 P0-09/P0-10。

## 下一步
1. **新窗口从 W07 继续**：P0-07 影响分析与交付 / 真实异步 worker 与事件消费重跑（BLOCKERS W04-R2、W03-R2），依赖 W03/W04 已满足，可直接开工，不需额外开工授权；但 W07 及后续任何 commit/push 仍需逐次单独授权。
2. **后续待办**（见 BLOCKERS W04-R1..R5、W05-R1..R4、W06-R1..R4）：V2 与 legacy 素材/商品/账本/状态机/游客语义统一映射（P0-09）、多进程事务并发边界（生产前）、订阅/支付/到期降级（P0-08）、V04 冻结与游客真实清理调度、素材/商品档案/任务/账本/游客界面贯通（P0-10）、真实 OCR/视觉模型与文件安全扫描接入。
3. 提交时精确 `git add`，不得夹带 `audit-report/`、`audit-work/`；全量 `npm test` 在沙箱会卡死，跑受影响子集并如实标注。
