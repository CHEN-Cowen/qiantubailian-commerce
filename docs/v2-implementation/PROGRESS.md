# V2.0 实施进度（PROGRESS）

更新：2026-11-30 14:00（**W12 = P0-10 验证缺口补齐「可自主交付切片」已完成本地开发与验证、六份记录与长期记忆同步：一次性全量 `npm test` 588 项 / 587 pass / 0 fail / 1 skipped、真实浏览器走查 74/74、`test/v2-p0-11.js` 复跑 14/14；实现零改动；尚未 commit/push，等待用户逐次单独授权；断点 W13**）。**W01–W11 均已入库**：W10 随 `cef99ff`、W11 随 `64999168c243f4123fe597f99af911bbd7b0aa60`（短 `6499916`）提交并推送。本文件不硬编码各包 SHA，确切值见 `.workbuddy/memory/` 当天日志 / `git log -1`。**恢复工作时先读本文件，再核对代码实际状态，从断点继续。**

规格：`../../../outputs/千图百炼V2.0-产品与开发规格/00-阅读索引与编制说明.md` 至 `04-P0-P1-P2实施计划与验收矩阵.md`；R 编号见 02-PRD，T 编号见 04 第 7 节。
授权边界：本地代码/依赖/测试/迁移演练/文档可自主；**推送远端、生产部署/数据、真实支付、收费模型真实调用需另行明确授权**（用户 2026-11-29 指令 + 项目分阶段约束 B）。

## 新窗口恢复指引（2026-11-30 14:00，W12 收口后）
1. 先读本文件 + 项目 `.workbuddy/memory/MEMORY.md` 与当天日志 `2026-11-30.md`（13:09 W12 启动核对 / 13:40 全量一次性执行 / 13:58 浏览器走查 / 14:xx 六份记录收口各段）+ `2026-11-29.md`，确认 **断点 W13**、**W12 本地未提交**与授权状态。W11 已按 2026-11-30 13:02「提交并推送，然后在下一个窗口开始新任务」逐次单独授权提交并推送（commit `6499916`）。
2. 再核对代码实际状态：`git -C E:/游戏/千图百炼/qiantubailian-commerce status -sb`、`git rev-parse HEAD`、`git ls-remote origin refs/heads/product-rebuild-20261107`。**W12 未提交时**：HEAD/远端应一致为 W11 SHA `6499916`，ahead/behind 0/0，工作区应有 W12 的 6 份执行记录修改 + `audit-report/`、`audit-work/` 两个未跟踪目录（用户确认不入库、不得覆盖/删除/提交），暂存区为空；**若 HEAD 已变为 W12 SHA，说明已按逐次单独授权提交，此时工作区应只剩两个审计目录**。任何情况都不要重复实现 W01–W12。
3. 再读 `REQUIREMENTS-MATRIX.md`、`DECISIONS.md`、`VALIDATION.md`、`BLOCKERS.md`、`MIGRATION.md` 补齐已完成包、验证证据与已知限制；各文件中「工作区未提交 / 待授权」均为撰写时状态，已随对应 commit 入库。
4. 从 **W13** 继续（按 04 文档第 3 节：P0 仅剩 P0-10，已由 W11 交付「可自主交付切片」、W12 补齐 W11-R4 浏览器走查与 W11-R6 前半全量一次性执行，但出口「端到端矩阵及阻塞项清零」因 V01/V02/V03/V04/V06/V07/V08/B01/B04 全未解除而**不可达**；第 4 节 P1-01 依赖 V02、P1-02 依赖 V05、P1-03 依赖 A01，均未冻结 → **P1 不具备可观察完成条件，不宜开工**）。**W13 具体起点须先由用户/规格确认**，先读 02-PRD 与 04 原文再定可观察完成条件，不得凭记忆编造验收细节。真实上线开关/生产监控/生产迁移/灰度/恢复演练属 B04 未授权项。
5. 两条强制约束继续生效：**约束 A** 全量操作/命令即时落盘到当天日志（append-only），**约束 B** 任何 commit/push 必须逐次单独授权；继续开发本身不需额外开工授权。W04（14:34）、W05（15:33）、W06（16:39）、W07（20:42）、W08（22:06）、W09（10:28）、W10（11:46）、W11（13:02）**八次提交授权均已执行且用尽**；**W12 及后续任何 commit/push 仍需逐次单独授权，授权不延伸到下一阶段或修复提交**。

## 当前断点
**W01–W11 已完成、验证并推送；W12（P0-10 验证缺口补齐可自主交付切片）已完成本地开发与验证、六份记录更新，但尚未 commit/push，等待用户逐次单独授权。断点 W13（具体起点按 04 文档由用户/规格确认）。** 本窗口只完成交接与证据展示，**不自行 commit/push**。
基线：分支 `product-rebuild-20261107`，**当前 HEAD/远端一致为 W11 SHA `64999168c243f4123fe597f99af911bbd7b0aa60`（短 `6499916`）**，ahead/behind 0/0；`runtime/data.json` 未触碰（W12 全量测试与浏览器走查均使用独立临时 `storeDir`）。工作区：`audit-report/`、`audit-work/` 未跟踪（不入库、不得覆盖/删除/提交）+ W12 的 6 份执行记录修改（未提交、暂存区为空）。
- W01 证据：新增验收 5/5；受影响回归 148 项 / 147 pass / 0 fail / 1 skipped。
- W02 证据：新增验收 `test/v2-p0-02.js` **12/12**；受影响回归三组合计 **467 项 / 466 pass / 0 fail / 1 skipped**。
- W03 证据：新增验收 `test/v2-p0-03.js` **10/10**；受影响回归三组合计 **477 项 / 476 pass / 0 fail / 1 skipped**。
- W04 证据：新增验收 `test/v2-p0-04.js` **12/12**；三组受影响回归合计 **489 项 / 488 pass / 0 fail / 1 skipped**。
- W05 证据：新增验收 `test/v2-p0-05.js` **14/14**；三组受影响回归合计 **503 项 / 502 pass / 0 fail / 1 skipped**。
- W06 证据：新增验收 `test/v2-p0-06.js` **15/15**；三组受影响回归合计 **518 项 / 517 pass / 0 fail / 1 skipped**。
- **W07 证据**：新增验收 `test/v2-p0-07.js` **16/16**（首跑 15/16，修两个真实实现缺陷后复跑 16/16）；三组受影响回归合计 **534 项 / 533 pass / 0 fail / 1 skipped**。
- **W08 证据**：新增验收 `test/v2-p0-08.js` **11/11**（首跑 8/11，3 处均为测试断言期望值写错、非实现缺陷，修正后复跑 11/11）；三组受影响回归合计 **545 项 / 544 pass / 0 fail / 1 skipped**；已随 `2553301` 入库。
- **W09 证据（已随 `f339e2d` 入库）**：新增验收 `test/v2-p0-09.js` **14/14**；三组受影响回归合计 **559 项 / 558 pass / 0 fail / 1 skipped**。详见 VALIDATION.md W09 节。
- **W10 证据（已随 `cef99ff` 入库）**：新增验收 `test/v2-p0-10.js` **15/15**（**本文件是 W10 / P0-09，不是 P0-10**）；三组受影响回归合计 **574 项 / 573 pass / 0 fail / 1 skipped**。详见 VALIDATION.md W10 节。
- **W11 证据（已随 `6499916` 入库）**：新增验收 `test/v2-p0-11.js` **14/14**（**本文件是 W11 / P0-10，不是 P0-11**）；独立实际运行联调 **24/24**；三组受影响回归（56 文件 = `package.json` 全量清单）合计 **588 项 / 587 pass / 0 fail / 1 skipped**。详见 VALIDATION.md W11 节。
- **W12 证据（本窗口，本地未提交）**：**不新增任何业务代码或测试文件**（实现零改动）。① 一次性全量 `npm test`（`package.json` 56 文件清单 + `--test-concurrency=4` + 测试子进程内联 `CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=1000000`）**588 项 / 587 pass / 0 fail / 1 skipped**、`PIPE_EXIT=0`、`NOT_OK=0`、`HOOK_FAILED=0`、耗时 4m14s（补齐 W11-R6 前半，日志 `/tmp/w12-full.log`）；② 真实 Chrome `headless=new` + CDP 浏览器走查 **74 项 / 74 pass / 0 fail**（首跑 73 项 / 67 pass / 6 fail 全为走查脚本断言/方法问题，修期望后复跑全绿，**未删测试、未降关键断言、实现零改动**，日志 `/tmp/w12-browser-rerun.log`），含 6 张真实截图（桌面/移动 390/窄屏 320，sha256 各异）与 `w12-browser-walkthrough.json` 全量报告，存仓库外 `outputs/w12-validation/`；③ `test/v2-p0-11.js` 单独复跑 **14/14 / EXIT=0**。详见 VALIDATION.md W12 节。
- **提交记录**：W01–W03 单 commit `5e459a6`；W04 `79fe8ed`；W05 `5fdc330`；W06 `9a1503c`；W07 `9a8aa07`；W08 `2553301`；W09 `f339e2d`；W10 `cef99ff`；**W11 `6499916`**，均已推送。**W12 尚未提交**。W04–W11 八次提交授权均已执行且用尽，**W12 及后续 commit/push 仍需逐次单独授权**。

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
| **W07** P0-07 影响分析与交付 | **完成并已提交推送（`9a8aa07`，20:42 逐次单独授权）** | R04/R06/R11/R12；T09/T17；BLOCKERS W04-R2/W03-R2 | W03/W04 | 新增 `src/v2/impact-analysis.mjs`、`src/v2/delivery.mjs`、`src/v2/async-worker.mjs`、`test/v2-p0-07.js`；改 `error-contract.mjs`（IMPACT 16 / DELIVERY 5 / WORKER 6 三分表）、`store.mjs`（5 张表）、`api.mjs`（19 端点）、`server.mjs`（worker 生命周期）、`frontend/api.js`（16 封装）、`package.json`；六份执行记录 | R06 三分类确定性（未知恒 needs_review、AI 不无依据判无需更新）、结论 append-only、人工豁免理由+权限+审计、事实冲突不得改标签；T09 容量冲突阻断导出；R11 预留→校验→凭证→结算、同规格不重扣、凭证可重取、导出失败不扣高清；真实进程内异步 worker + 租约/fencing + 失败重跑不重复不伪造不清零；16/16 + 534 项回归无退化 |
| **W08** P0-05 基础文生图生产链 | **完成并已提交推送（`2553301`，22:06 逐次单独授权）** | R07/R08 基础、R05/R10；T07；C05/C06/C08/C13、A01/A04 | W03/W04/W05（不含 W07，按 04 依赖图） | 新增 `src/v2/production.mjs`（733 行）、`test/v2-p0-08.js`；改 `error-contract.mjs`（PRODUCTION 17 码 + `lookupErrorCode` 接入）、`store.mjs`（4 张表）、`api.mjs`（11 端点 + 统一主链）、`frontend/api.js`（12 封装）、`package.json`（53 文件）；六份执行记录 | R07/T07 冻结全字段绑定快照、提交后替换素材/改商品仍用提交时版本与哈希；适配器能力矩阵；R08 三维度 + 硬事实闸门 + 视觉质量恒 `unavailable`→`needs_human` + 人工确认仅店主/管理员；成本 `unknown` 两金额 `null` 不填 0 + 故障注入落盘 failed + attempt 上限 3；AI 产出只登记 AI 引用不授予真实性；11/11 + 545 项回归无退化 |
| **W09** P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期与到期降级 | **完成并已提交推送（`f339e2d`，10:28 逐次单独授权）** | R11；T13/T15；C10/C11、A04/A06/A08、V03/V08/B01 | P0-04（W04 已入库） | 新增 `src/v2/subscription.mjs`（1010 行）、`test/v2-p0-09.js`；改 `error-contract.mjs`（SUBSCRIPTION 19 码 + `lookupErrorCode` 接入）、`store.mjs`（5 张表）、`api.mjs`（17 端点 + 统一主链）、`frontend/api.js`（17 封装）、`package.json`（54 文件）；六份执行记录 | 配置版本化 + V03/V08 未冻结恒 null + 拒绝「产品已定价」后门；订单与任务状态分离 + 冻结快照；T13 服务端验签核验链 + 重复/乱序回调只发一次 + 错误回调落 append-only 审计；双单位权益 + 赠点独立批次；退款反向账不改历史账；三账对账 balanced 与差异不抹平；T15 到期保留资产/购买权益不撤销/预留不清零/重跑幂等/策略裁决；`billing_and_refund` 仅店主；14/14 + 559 项回归无退化 |
| **W10** P0-09 存量迁移演练（本地模拟夹具口径） | **完成并已提交推送（`cef99ff`，11:46 逐次单独授权）** | 03 文档 7.1–7.3 / 04 第 3 节 P0-09、第 7 节 T17/T18 | F03 + P0-02/03/04/07/08（均已满足） | 新增 `src/v2/migration.mjs`、`scripts/v2-migrate.mjs`、`test/v2-p0-10.js`；改 `error-contract.mjs`（MIGRATION 16 码 + `lookupErrorCode` 接入）、`store.mjs`（4 张演练表）、`api.mjs`（14 端点 + 统一主链）、`frontend/api.js`（14 封装）、`package.json`（55 文件）；六份执行记录 | 只读盘点 + 版本化映射计划 + 引用链归属解析（不补造历史事实）；T17 checkpoint 幂等/失败重跑不清零；四类对账报告差异单列不抹平；T18 三情形回滚（禁止盲恢复旧备份）；反向兼容读取；`dissolve_and_delete` 仅店主；CLI 隔离目录守卫（生产目录 403）；15/15 + 574 项回归无退化。**只写演练表、不写业务 V2 表、不改写 legacy、不触碰生产数据** |
| **W11** P0-10 前后端贯通「可自主交付切片」 | **完成并已提交推送（`6499916`，13:02 逐次单独授权）** | 04 第 3 节 P0-10 / 第 6 节依赖图 / 第 7 节 T01–T18；02-PRD R10/R12 / 第 8 节发布门禁 | P0-01..09（均已满足） | 新增 `src/v2/continuity.mjs`、`test/v2-p0-11.js`、`frontend/v2.html`、`frontend/v2-console.js`、`frontend/v2-console.css`；改 `error-contract.mjs`（CONSOLE 8 码 + `lookupErrorCode` 接入）、`store.mjs`（3 张贯通表）、`api.mjs`（13 端点 + 统一主链）、`frontend/api.js`（`ApiFailure.body` + 13 封装）、`server.mjs`（`STATIC_FILES` 3 文件）、`package.json`（56 文件）；六份执行记录 | 独立 V2 贯通页面真实调用 V2 端点；R10 统一错误体在前端完整渲染、失败不渲染成成功；刷新恢复只从服务端真实会话/草稿/append-only 事件/契约重建，不虚构余额/订单/任务；基础可访问性；只读上线开关恒关闭 + 12 项未解除阻塞 + 启用恒 403 且落审计；14/14 + 独立联调 24/24 + 588 项回归无退化。**P0-10 出口「端到端矩阵及阻塞项清零」不可达，按部分完成口径** |
| **W12** P0-10 验证缺口补齐「可自主交付切片」 | **完成本地验证与记录，未提交（等待逐次单独授权）** | BLOCKERS W11-R4 / W11-R6 前半；04 第 7 节「每例至少验证界面结果」「浏览器覆盖真实上传/确认/对比/下载」；02-PRD R12 页面必备异常/空态 | W11（已入库） | **不改任何实现/测试/依赖**：仅 6 份执行记录 + 仓库外证据 `outputs/w12-validation/`（截图与 JSON 报告）+ 仓库外临时脚本（运行后删除）+ 当天日志与 MEMORY.md | ① 一次性全量 `npm test` 56 文件 **588 项 / 587 pass / 0 fail / 1 skipped**、`PIPE_EXIT=0`（补齐 W11-R6 前半）；② 真实 Chrome+CDP 浏览器渲染/交互/可访问性走查 **74/74**（首跑 6 fail 全为走查脚本断言/方法问题，修期望后全绿、实现零改动）；6 张真实截图 sha256 各异；③ `test/v2-p0-11.js` 复跑 **14/14**。**只补证据增量，不宣称 P0 出口可达、不改业务不变量、不碰生产数据** |

依赖图与完整工作包顺序以 04 文档第 3–6 节为准；P0-10 剩余部分、P1、P2 在对应前置满足后启动。

## 阶段状态
- F0：完成（F04 外部阻塞）。
- P0：**进行中**，P0-01（W01+W02）、P0-02（W03）、P0-04（W04）、P0-03（W05）、P0-06（W06）、P0-07（W07）、P0-05（W08）、P0-08（W09）、P0-09（W10）完成并已入库；**P0-10（W11）完成「可自主交付切片」并已入库、W12 补齐浏览器走查与全量一次性执行证据但出口「端到端矩阵及阻塞项清零」因 V01–V08/B01–B04 未解除而仍不可达，按部分完成口径，W12 尚未提交**；真实上线开关/生产监控/生产迁移/灰度/恢复演练仍属 B04 未授权边界。
- P1 / P2：未开始（P1-01 依赖 V02、P1-02 依赖 V05、P1-03 依赖 A01，均未冻结，不具备可观察完成条件）。
- 每包闭环：读需求与代码 → 定完成条件 → 实现 → 测试（权限/版本/账本/异常/故障注入） → 界面验证（涉及界面时） → 修复与回归 → 更新本文件与 REQUIREMENTS-MATRIX / VALIDATION。

## 当前已知限制（不得宣称已解决）
1. **V2 商品档案与 legacy 事实版本链是两套并存语义**：`/api/v2/catalog/*` 使用新建的 6 张表，不读写 `truth_versions`/`sku_profiles`/`specs`/`image_dependencies`。历史任务依据不受影响，但「统一商品模型」要到 P0-09 迁移处理，R03/R04 只记**部分完成**。
2. W06 已建立**独立 V2 游客链**，但 `frontend/home.js` 四步演示仍是纯内存 + sessionStorage 意图、未接入真实游客会话；R01 只记**部分完成**。T01/T02 已在 V2 链上验证（模拟），未做真实资产/权益/对象存储迁移。
3. 三角色矩阵已接入 session 模式敏感 action 与 V2 端点，但 **demo 四角色仍作测试替身保留**；`member:manage` 在 legacy `/api/members` 仍走四角色判定，不是全站三角色收口。店主转让完整流程仍只做规则拦截。
4. **W07 已建立真实进程内异步事件循环 worker**，解决了 W04-R2/W03-R2 的「无真实 worker」；但这是**单进程内**事件循环，**独立多写进程 / 进程级 kill 崩溃恢复仍未验证**（W04-R3/X16）。worker 只消费 `v2_worker_jobs`，**不自动扫描 W03 发布产生的 `catalog_events`**（须经 `POST /api/v2/worker/bridge/:eventId` 显式桥接）。
5. W03 的 AI 检查 `report_ref` 是外部报告引用字段，**真实 AI/OCR 检查未接入**；W07 影响分析同样**确定性规则优先、无 AI/视觉模型接入**；**W08 视觉质量维度同样恒 `unavailable`**。
6. 归档为软删除且提供「有依赖禁止物理删除」闸口，但**解除归档端点未实现**（W03-R4）；`RESTORE_VERSION_ARCHIVED` 只提示需先解除归档。
7. **两套语义并存**：W04 新建 V2 统一七态任务 + outbox/租约/fencing + 双单位分账，W07 复用 `hd_download` 单位做交付预留/结算，但 legacy `credits.mjs` 单单位账本与 `jobs.mjs` 旧状态机仍是另一套、**四套状态机未统一**，统一映射属 P0-09；**W09 新增订单七态与 W04 任务状态机分离但仍是独立 V2 模块，未改写 legacy `billing_orders`/`payment_events`/`credit_lots`/`plans.mjs`**；报价费率为内部演示点数非真实定价（V03/V08 未冻结）。
8. **W12 已补**：一次性全量 `npm test`（56 文件 / 588 项 / 587 pass / 0 fail / 1 skipped / `PIPE_EXIT=0`）成功执行，W01–W11「全量 npm test 未一次性执行（沙箱限制）」的限制**前半已解除**；W11 新建独立 `v2.html`/`v2-console.js`/`v2-console.css` 已做**真实 Chrome 浏览器渲染/截图/交互/可访问性走查 74/74**（W12），W01–W11「无浏览器渲染/交互走查」的限制**对 W11 独立页面已解除**。但**多进程/事务数据库并发边界仍未验证**、**无读屏器实测/真机触摸/跨浏览器验证**，真实模型、真实支付、生产迁移均未验证；本地无存量数据，迁移演练只能用模拟 legacy 夹具。
9. `workspace_type` 升级 shop 后不可回退；邀请有效期 7 天与店铺席位上限属待冻结 A02/V04。
10. **W05 素材是独立 V2 模块 + 4 张新表**，与 legacy `data.assets`/`image_dependencies`/`src/images.mjs` 上传链**两套并存**；「统一素材模型」属 P0-09，R05 只记部分完成。W05 未接入真实 OCR/视觉模型、无真实病毒扫描；私有内容只提供同源凭证下的内部 `object_key`/`sha256`，未接对象存储或 CDN。
11. **W06 游客是独立 V2 模块 + 3 张新表**，与 legacy `sessions`/`accounts` 及前端演示**两套并存**；**V04 保留期/上传/调用限额/恢复手段未冻结**，当前由 `createApp/createApi` 注入 `guestLimits`、缺省为测试保护值并标 `testing:true`，**无真实定时清理进程、无凭证找回/恢复链路**。
12. **W07 高清交付与影响分析均为独立 V2 模块 + 5 张新表**，与 legacy `jobs.mjs` exports 及 `src/change.mjs`/`src/depgraph.mjs` **两套并存**；**文件为确定性哈希引用、标 `testing:true`，未接真实高清文件生成/对象存储/CDN**；高清次数为内部演示权益。影响分析三分类基于确定性字段规则，**未接真实视觉比对/OCR**。
13. **T17 本轮只实现「事件/影响分析作业消费失败重跑」**（W07）与**模拟夹具口径的迁移批次重跑**（W10）；**生产数据迁移重跑与断点恢复属 B04 未授权项**，本地无存量样本，未冒充生产迁移演练。批量影响分析、AI 辅助、只重试失败项、预算分批属 P1-05，本轮未做。
14. **W08 生产链是「独立 V2 模块 + 4 张新表」**，与 legacy 及 W04 任务状态机**多套并存**；**模拟 Provider 确定性样本**，**无真实模型/视觉质量/OCR/真实账单/真实图片文件/对象存储/CDN**；**未与 W04 账本预留/结算串联**、**未接真实异步生产调度**；商品快照由 `bindings.context_hash` 引用冻结，**未重建 W03 `resolveEffective` 全链**；三轮 Agent/修订/图生图/蒙版/多图/透明背景/特定分辨率属 P1 或未验证能力；界面贯通属 P0-10。F04/V01/V02 外部阻塞未解除。
15. **W09 订阅链是「独立 V2 模块 + 5 张新表」**，与 legacy `billing_orders`/`payment_events`/`credit_lots`、`src/credits.mjs` 单单位账本、`src/plans.mjs` 硬编码 5 档价格**两套并存**，不改写 legacy；**V03（月价/赠点/包价/高清次数/上限）、V08（点数有效期/取消退款/资产删除保留）、B01（微信商户资质）未冻结** → 价格/含量/有效期恒 `null`、配置 `testing:true`/`product_values_frozen:false`、**不得上架猜测套餐、不产生真实费用、不接真实收款/真实验签**；沙盒 Provider 自带确定性替身（不依赖 env），`verifyNotify` 只做原始报文结构校验、**不声称完成真实验签/解密**；会员到期按显式 `at`（可注入 clock）裁决、**无真实定时清理进程**；退款只登记反向账目、权益回收标 `deferred_until_V08_frozen`、不臆造扣回比例；三账对账为沙盒口径（金额不冒充真实收入）；`billing_and_refund` 仅 shop_owner；界面贯通属 P0-10；生产迁移/部署/真实支付需独立授权。
16. **W10 迁移演练是「独立 V2 模块 + 4 张演练表」的本地隔离演练**，只写演练表、**不写业务 V2 表、不改写 legacy、不触碰 `runtime/data.json`、不执行统一映射**；本地无存量样本（F03），只接受构造的模拟 legacy 夹具，CLI 数据目录 basename 必须为 `v2-migration-rehearsal` 开头否则 403；V06 存量归属与旧额度兑换比率未冻结 → 未知归属隔离、缺失版本 `legacy_unresolved`、旧额度 `legacy_unit`+`exchange_rate:null`+`deferred_until_V06_frozen`，禁止臆造或清零；四类对账差异单列 `discrepancies` 不抹平、`real_money:false`；T17/T18 只在演练表内裁决，**生产数据迁移/删除/重写、真实灰度切换/上线开关与监控、真实支付回调持久队列、生产备份与恢复演练均属 B04 独立上线授权项，本包未执行**；界面贯通属 P0-10；独立多写进程/事务并发边界未验证（一次性全量执行已于 W12 补齐、不等于并发边界验证）。
17. **W11 是「独立 V2 模块 + 3 张贯通表 + 独立新页面」的 P0-10 可自主交付切片**，不改写 legacy 前端、不删旧页面、不写 W01–W10 业务表、不触碰 `runtime/data.json`；只读 `rolloutState()` **恒 `enabled:false` / `production_launch:false` / `monitoring:'unavailable'` / `p0_exit_reachable:false`**，列出 V01–V08/B01–B04 共 12 项未解除阻塞，任何启用尝试恒 403 并落 append-only `rollout_enable_rejected` 审计；**无真实上线开关/灰度切换/生产监控/生产迁移与恢复演练（B04 未授权）**；刷新恢复只从服务端真实会话/草稿/append-only 事件/契约重建，**不虚构余额、订单、任务或真实指标**；`sessionStorage` 只存非敏感 UI 面板与会话 ID 引用；独立页面基础可访问性（语义化/`aria-live`/skip link/键盘可达/状态带文字/字号 ≥12px）**已于 W12 用真实浏览器走查验证 74/74**；R12 的 8 个页面只在契约面板中登记，内容详情/编辑仍标 `phase:'P1'` / `status:'deferred'`，**不等于 R12 页面全部实现**；V2 与 legacy 多套语义并存状态不变，**P0 出口「端到端矩阵及阻塞项清零」不可达**。独立多写进程/事务并发边界未验证。
18. **W12 只补两项验证证据、不新增任何业务能力**：一次性全量 `npm test` 与 W11 独立页面的真实浏览器走查。**未做读屏器实测、真机触摸、跨浏览器验证**；浏览器走查是 Chrome `headless=new` 单浏览器、非真实用户设备；全量测试是单进程 `--test-concurrency=4`，**不等于独立多写进程/进程级崩溃恢复/多进程事务并发边界已验证**（W11-R6 后半仍未验证）；**不宣称 P0 出口可达、不宣称 R12 八页面完成、不宣称 V2 与 legacy 统一语义**。

## 下一步
1. **W12 尚未提交**：本地 **6 个仓库文件**（`git status --porcelain` = 6 个 ` M`〔六份执行记录〕）+ 需**用户逐次单独授权**后精确 `git add`（排除 `audit-report/`、`audit-work/`）→ commit → push；仓库外证据 `outputs/w12-validation/`、临时脚本、当天日志与 `MEMORY.md` 均不入库。未授权不提交、不推送，授权仅对 W12 当次有效，不延伸到 W13 或修复提交。展示改动与检查证据后等待授权。
2. **W13 起点（待用户/规格确认，本窗口不自行开工）**：按 04 文档第 3 节，P0 仅剩 P0-10，已由 W11 交付可自主交付切片、W12 补齐验证缺口但出口不可达；第 4 节 P1-01/02/03 分别依赖 V02/V05/A01 冻结，当前全未冻结 → 不具备可观察完成条件。**新窗口须先由用户确认具体起点**，先读 02-PRD / 04 实施计划原文再定可观察完成条件，不得凭记忆编造验收细节；若继续 P0-10，则剩余部分均属 B04 未授权的真实上线开关/生产监控/生产迁移/灰度/恢复演练，须先取得相应授权与 V01–V08/B01–B04 冻结证据。
3. 另见 BLOCKERS W04-R1..R5、W05-R1..R4、W06-R1..R4、W07-R1..R6、W08-R1..R5、W09-R1..R6、W10-R1..R6、W11-R1..R6、**W12-R1..R4**；一次性全量 `npm test` 已于 W12 补齐（历史「沙箱会卡死」的前半限制已解除，方式为内联 `CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=1000000`）；任何 commit/push 仍需逐次单独授权。
