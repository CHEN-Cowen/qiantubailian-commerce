# V2.0 迁移与兼容（MIGRATION）

更新：2026-11-29 20:20（含 W07 增量兼容）。**本文件是方案与演练记录；未执行任何生产迁移，未改动生产数据。**
依据：`../../../outputs/千图百炼V2.0-产品与开发规格/03-技术架构与数据迁移设计.md` 第 7 节；用户第五节第 14 条、第八节安全与迁移。

## 当前数据状态（F03 盘点）
- `runtime/data.json`：`schema_version: 1`，F03 盘点时 47 个表键全部为空对象（`{}`），**本地无存量商品/作品/订单/余额/文件记录**。随 V2 增量 W02–W07 新增 28 张表（`src/store.mjs` 当前 `TABLES` 共 76 张：W02 1 + W03 6 + W04 9 + W05 4 + W06 3 + W07 5），均由 `normalize()` 缺表补齐、**不 bump `schema_version`**，旧 data.json 可直接打开。
- `runtime/blobs/`、`runtime/demo-data/`、`runtime/ai-refs/` 等目录存在；`runtime/` 已被 `.gitignore` 排除，不入 git。
- 缺 `visual_profiles` 键时，`src/store.mjs` 的 `normalize()` 会按空表补齐，不 bump schema_version。
- 结论：**本地无真实存量样本**；迁移演练只能使用构造的 legacy 夹具，必须标注为模拟。生产迁移的数据盘点、备份、切换与回滚均需独立授权（B04）。

## 映射原则（不补造历史事实）
| 旧结构 | V2 目标 | 保留规则 |
|---|---|---|
| `accounts`/`tenants`/`members` | 账户 / 工作区 / 成员 | 有证据才判个人/店铺；未知进隔离队列，不默认合并 |
| `projects`/`truth_versions`/`sku_profiles` | 商品 / SPU / SKU / 有效快照 | project 不必等于真实 SPU；无法归组先一项目一 SPU |
| `assets`/blobs | 商家素材 或 内容版本 | 按原始来源判定；**AI 生成不得当实拍**；未知来源标 unknown |
| `runs`/`specs`/`generation_records`/`quality_reports` | 任务 / 尝试 / 审核 / 依赖 | 保留原始记录与 legacy_id，不补造缺失版本或模型参数 |
| `image_dependencies`/`change_orders` | 新依赖与变更单 | 原依据缺失标 `legacy_unresolved`，不绑当前最新版冒充历史 |
| `credit_accounts`/`credit_lots`/`credit_entries`/`credit_reservations` | 按原单位的历史余额 + 新账本 | **旧「成品/任务额度」不得直接当创作点或高清次数**；兑换比率未确认时保留 `legacy_unit` 与兼容消费路径，禁止清零 |
| `billing_orders`/`payment_events`/`exports` | 历史订单/支付/交付授权 | 区分演示订单与真实付款，保留已购权益 |

缺失历史事实版本的任务建立**只读 legacy 快照**，字段标未知并保留原始证据；无法确认租户的文件不发给任一新账户。

## W02 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 `invitations` 表 | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump schema_version**，旧 data.json 可直接打开 | `test/v2-p0-02.js` 读临时目录 data.json 验证 |
| `tenant.workspace_type` | 新注册默认 `personal`；旧记录缺字段时 `workspaceTypeOf()` 返回 `unknown`，**不补造个人/店铺归属**；升级端点对 unknown 返回 `WORKSPACE_TYPE_UNKNOWN` 要求先核对存量归属 | `src/v2/identity.mjs`、`test/v2-p0-02.js` 单元测试 |
| `member.v2_role` / `account_id` | 新成员写显式三角色 + `account_id`；旧成员无这些字段时 `resolveV2Role()` 回落到四角色别名（owner→shop_owner、reviewer→admin、editor→editor、viewer→viewer），`listV2Members` 标 `legacy_unresolved`/`legacy` | `src/v2/identity.mjs`、`src/api.mjs` listV2MembersRoute；r01/m11/m12/r12 回归通过 |
| 四角色 `PERMISSIONS` | **未改写**；V2 裁决作为 session 模式的叠加层，demo 身份保留历史行为 | 三组回归 467 项 / 0 fail |
| `billing/wechat/notify` 死分支 | 删除不可达重复分支；保留支付回调前置验签入口，行为不变 | 回归中支付相关测试通过 |

## W03 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 6 张表 `spu_versions`/`sku_overrides`/`sku_effective_snapshots`/`change_orders_v2`/`published_versions`/`catalog_events` | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump schema_version**，旧 data.json 可直接打开 | `test/v2-p0-03.js` 读临时目录 data.json 与 477 项回归 |
| legacy 商品链保持只读 | V2 发布**不写** `truth_versions`/`sku_profiles`/`specs`/`image_dependencies`/`runs`/`change_orders`；`serializeProject` 未改动，`ui-contract` 断言不受影响 | T05 HTTP 用例逐表比对发布前后记录数；三组回归无退化 |
| E03 `change_orders` 与 V2 `change_orders_v2` 并存 | 不复用同名表、不改写 E03 八态状态机；新表独立，避免混淆历史变更单 | `test/e03.js` 等 legacy 回归通过 |
| `sku_head_version` 可见性 | 不改 legacy 序列化，改由 `/api/v2/catalog/projects/:id/state` 暴露 V2 head 与快照 | `test/v2-p0-03.js` state 断言 |
| 商品档案初始化 | bootstrap 幂等；初始化发布版本的 `change_order_id=null`，**不伪造审批历史**；旧数据无 V2 档案时访问变更单返回 `CATALOG_NOT_BOOTSTRAPPED` | `test/v2-p0-03.js` bootstrap 与错误码断言 |

## W04 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 9 张表 `v2_ledger_accounts`/`v2_ledger_lots`/`v2_ledger_entries`/`v2_ledger_reservations`/`v2_quotes`/`v2_tasks`/`v2_task_items`/`v2_task_attempts`/`v2_outbox_events` | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump schema_version**（冒烟验证 9 表齐全、schema_version 仍为 1），旧 data.json 可直接打开 | `test/v2-p0-04.js`、`createStore.init/read` 冒烟 |
| legacy 单单位账本保持只读 | 不改写 `credit_accounts`/`credit_lots`/`credit_entries`/`credit_reservations` 与 `src/credits.mjs`；V2 分账是独立新表，**旧「张」余额不自动兑换为创作点或高清次数**（兑换比率未冻结，禁止臆造） | `test/v2-p0-04.js`；r03/r08/r09/fixes 回归 |
| legacy 报价/任务状态机保持只读 | 不改写 `src/pricing.mjs`（CommerceSpec 冻结快照报价）与 `src/jobs.mjs`（completed/needs_attention 状态机）；V2 报价绑定 `input_hash`、任务用 W01 七态，均为独立新表与模块 | W04 决策 D19/X14/X15 |
| 统一映射未执行 | V2 双单位账本/七态任务与 legacy 单单位账本/旧状态机**两套语义并存**，不互写、不迁移；历史任务依据与已验证回归不受影响 | REQUIREMENTS-MATRIX W04 节如实标注 |

## W05 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 4 张表 `v2_source_assets`/`v2_asset_versions`/`v2_asset_dependencies`/`v2_ai_references` | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump schema_version**（冒烟验证 4 表齐全、schema_version 仍为 1），旧 data.json 可直接打开 | `test/v2-p0-05.js`、`createStore.init/read` 冒烟 |
| legacy 素材链保持只读 | 不改写 `data.assets`/`image_dependencies`/`src/images.mjs`/`src/jobs.mjs`；`/api/v2/assets/*` 只读写 V2 4 表，**不回填、不迁移、不删除** legacy assets 记录与 blob；历史任务引用与 legacy 上传端点行为不变 | `test/v2-p0-05.js`；三组回归 503 项 / 0 fail |
| 版本与引用语义独立 | V2 版本 append-only（只新增版本 + 推进 `current_version`）、引用固定 `version_id`；legacy `assets` 单表无版本链，两者不互相解释、不共用 `version_id` | W05 决策 D27/X18 |
| AI 内容与事实依据隔离 | `v2_ai_references` 独立登记，固定 `ai_origin=ai_generated`/`fact_trust=not_fact`；不得写入 `product_fact` 素材或升级事实可信度，也不写 legacy 事实版本链 | W05 决策 D28、T08 三类拒绝测试 |
| 统一映射未执行 | V2 素材链与 legacy `assets`/`image_dependencies` **两套语义并存**，不互写、不迁移；跨模型统一映射与历史来源判定（原始来源未知标 unknown）仍属 P0-09，需先决定存量归属 V06 | REQUIREMENTS-MATRIX W05 节、BLOCKERS W05-R1 |

## W06 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 3 张表 `v2_guest_sessions`/`v2_guest_items`/`v2_guest_migrations` | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump schema_version**（冒烟验证 3 表齐全、schema_version 仍为 1），旧 data.json 可直接打开 | `test/v2-p0-06.js`、`createStore.init/read` 冒烟 |
| **游客会话独立表，不塞进 `sessions`** | `pruneAuthState` 会在 register 前清理 `sessions`；游客会话若混入会在认领前被误删，故单独建表。V2 端点**不改写 legacy `accounts`/`tenants`/`sessions`/注册主流程**，注册仍按 W02 语义新建 account/tenant/owner | W06 决策 D31；`test/v2-p0-06.js` HTTP/T01 注册→认领全链 |
| 会话内认领迁移 vs 生产数据迁移划界 | `applyMigration` 是**同一游客会话内**的临时资产归属迁移：只产出 `id_map`/`copied`/`file_hashes` 与 `grants_issued` 标志，`private_file_copied:false`，不搬移 blob 地址、不写 legacy 商品/素材/账本表、不回填历史事实。清理只删未 `migrated_item_id` 的临时项，已迁移资产与迁移记录保留。**不等同于 P0-09 的跨模型/跨系统生产数据迁移，也不等同于 T17 迁移重跑** | W06 决策 D33/D35；`test/v2-p0-06.js` T01/T02 |
| 统一映射未执行 | V2 游客语义与 legacy `sessions`/`frontend/home.js` 四步演示**两套并存**，不互写、不迁移；`frontend/home.js` 仍为纯内存 + sessionStorage 意图，未接入真实游客会话。跨模型统一与真实体验贯通属 P0-09/P0-10 | REQUIREMENTS-MATRIX W06 节、BLOCKERS W06-R1 |

## W07 已落地的增量兼容（代码级，非生产迁移）
| 变更 | 兼容处理 | 证据 |
|---|---|---|
| 新增 5 张表 `v2_content_versions`/`v2_impact_assessments`/`v2_export_deliveries`/`v2_worker_jobs`/`v2_worker_runs` | `src/store.mjs` TABLES/EMPTY_DATA 增加；`normalize()` 对旧数据缺表按空表补齐，**不 bump `schema_version`**（冒烟验证 5 表齐全、schema_version 仍为 1），旧 data.json 可直接打开 | `test/v2-p0-07.js` 表断言、`createStore.init/read` 冒烟 |
| 3 个独立 V2 模块，不改写 legacy | 新增 `src/v2/impact-analysis.mjs`/`delivery.mjs`/`async-worker.mjs`；**未改写** `src/change.mjs`/`src/depgraph.mjs`/`src/jobs.mjs`/`src/credits.mjs`/`src/pricing.mjs`，也未改写 W03 `catalog_events` 既有 `settle` 端点与 `writePublishedVersion` 发布行为；W07 全部读写落在 5 张新表 + 复用 W04 `appendV2Entry`（`hd_download` 单位）、`publishOutboxEvent`（幂等发布），legacy 商品/素材/账本/任务/变更单表不被回填或迁移 | `test/v2-p0-03.js`/`test/v2-p0-04.js` 归档·失败·分账用例不变；三组回归 534 项 / 0 fail |
| W03/W04 事件语义兼容（显式纳管，不自动扫描） | 真实异步 worker **只消费 `v2_worker_jobs`**，绝不自动扫描 W03 发布产生的 `catalog_events`（其 payload 无 W07 标记），W03 手工 settle 与 `test/v2-p0-03.js` 归档/失败用例保持不变；W03 既有 pending 事件须经 `POST /api/v2/worker/bridge/:eventId` **显式桥接**（复用 `requestImpactAnalysis` 传 `eventId`，不重复写结论），W04 outbox 须经 `POST /api/v2/worker/outbox/:eventId` **显式纳管**、消费只调 `publishOutboxEvent` 幂等发布不改 W04 语义；`tickOnce` 先 `store.read` 判有无待消费作业，**无作业不触发写盘**，W01–W06 回归零副作用 | `test/v2-p0-07.js` W03 兼容断言：注入无 W07 标记的 W03 风格 pending 事件，`waitIdle` 后仍 `pending`、无对应评估；W07 决策 D40/D41、X25 |
| 错误码分表扩展，不动 R10 | `src/v2/error-contract.mjs` 新增 `IMPACT_ERROR_CATALOG`(16)/`DELIVERY_ERROR_CATALOG`(5)/`WORKER_ERROR_CATALOG`(6) 三分表并接入 `lookupErrorCode`；`ERROR_CATALOG` 的 R10 十三码键集合**保持不变**；`EXPORT_FAILED`/`INSUFFICIENT_CREDITS`/`LEASE_HELD`/`FENCING_TOKEN_REJECTED` 复用既有码 | `test/v2-p0-07.js` 契约断言、W07 决策 D43 |
| worker 生命周期与既有 `jobs` 并存 | `src/server.mjs` 在 `listen()` 中 `api.jobs.start()` 后显式 `api.v2Worker.start()`；`close()` 顺序 `api.jobs.stop()` → `api.v2Worker?.stop?.()`（await 在途 `Promise.allSettled`，复用 `jobs.mjs` 范式）→ `paymentRecovery` → `api.drain?.()`；未 listening 分支同样收口。**不新起子进程、不改 `src/jobs.mjs` 的 exports 与状态机**，W07 worker 是同一进程内独立事件循环 | `src/server.mjs`、`test/v2-p0-07.js` 真实异步自动消费用例、三组回归无退化 |
| T17 重跑范围（划界，不冒充生产迁移演练） | 只实现 **事件/作业消费失败重跑**：failed/dead_letter 作业置回 pending，但**不清零** `attempts`/`lease_epoch`/history、**不删** `v2_impact_assessments`/`v2_worker_runs`（原始证据保留），同 attempt 不重复写结论；已成功作业拒 `WORKER_JOB_ALREADY_SUCCEEDED`；跨租户/未知作业 404。**生产数据迁移重跑仍属 P0-09，本包未执行、不得冒充迁移演练** | W07 决策 D42、BLOCKERS W07-R5、`test/v2-p0-07.js` T17 用例 |
| 统一映射未执行 | V2 影响分析/高清交付/worker 链与 legacy `change.mjs`/`depgraph.mjs`/`catalog_events` 手工 settle、`src/jobs.mjs` 旧状态机 **两套语义并存**，不互写、不迁移；真实高清文件生成/对象存储/CDN、真实 OCR/视觉模型、独立多写进程/进程级 kill 崩溃恢复（W04-R3/X16）、影响分析/交付界面贯通（P0-10）均未实现或未验证 | REQUIREMENTS-MATRIX W07 节、VALIDATION W07 边界、BLOCKERS W07-R1..R6 |

**未执行的迁移演练**：构造 legacy 夹具的批量映射/校验/对账脚本、双读比较、回滚保留增量资产，均仍未执行（属 **P0-09** 与发布前条件；W06 只实现游客会话内的临时资产认领、W07 只实现事件/作业消费重跑，二者都不是生产数据迁移）；本轮只完成了「新增字段不破坏旧数据」的代码级兼容。**V2 商品档案与 legacy 两条商品链的统一映射、V2 双单位账本与 legacy 单单位余额的兑换映射、V2 游客链与 legacy 会话/前端演示的统一、V2 影响分析/交付/worker 链与 legacy 变更·依赖·手工 settle 的统一，均未执行**（需先决定存量归属 V06 与兑换比率，再在演练中映射并保留原始依据，禁止补造历史版本或臆造兑换；T17 生产迁移重跑须在 P0-09 演练中另行验证）。

## W08 已落地的增量兼容（代码级，非生产迁移）
- `src/store.mjs`：`TABLES` 在 W07 5 表之后新增 W08 4 表（`v2_production_jobs`/`v2_generation_records`/`v2_review_reports`/`v2_production_outputs`），`EMPTY_DATA()` 同步补 4 个 `{}`；`normalize()` 缺表按空表补齐，**`schema_version` 仍为 1**，不 bump、不改 `assertTableKeys` 逻辑。HTTP 冒烟与 `test/v2-p0-08.js` 均验证旧结构读入后 4 表齐备且 `schema_version=1`。
- 新表全部为「只增不改」：生成记录、检查报告、内容产出 append-only；生产作业是独立子状态机（`planned/generated/reviewed/confirmed/rejected`），**不改写 W04 `v2_tasks` 七态、不改写 legacy `runs`/`events`/`jobs.mjs`**。
- 冻结绑定快照 `binding_snapshot` 保存商品快照引用 `context_hash`、素材版本 `version_id` + `sha256`、报价/费率版本、`input_hash`、用途、模型标识、配置哈希；提交后商品/素材更新不影响执行（T07），旧资料不被改写。引用依赖通过 W05 `recordDependency` 记入 `v2_asset_dependencies`；AI 产出只写 `v2_ai_references`，**不写入 `v2_source_assets`/`v2_asset_versions`**。
- 本包**未做任何生产数据迁移/删除/重写**；本地无存量样本，演练只用模拟夹具。V2 与 legacy 生产链统一映射、`v2_production_jobs` 与 W04 `v2_tasks` 的状态/账本对账、生产切换与回滚仍属 P0-09，需独立上线授权（B04）。

## 执行顺序（03 文档 7.2）
1. 只读盘点运行路径、数据/文件数量、哈希、租户、余额、订单状态、运行任务与配置 → 保留源备份与清单。
2. 编写版本化迁移与**反向兼容读取**；复制脱敏快照在隔离环境演练。顺序：身份/空间映射 → 商品与素材 → 快照/任务/内容 → 账本与订单。
3. 每批写映射与 checkpoint，重复执行结果一致；非法引用、未知归属、金额不平衡单列报告，不吞错误。
4. 校验逐空间数量、文件哈希、版本引用闭合、任务与订单关联、各原始单位余额及已购权限；财务逐笔可解释，差异不得以「迁移调整」无依据抹平。
5. 灰度读新库、双读比较；短期写冻结/排空任务后做增量；支付 webhook 写入持久接收队列，切换后去重处理。
6. 切换前记录最后事件号与备份点；保留旧库只读与兼容路由。观察窗与回滚时限由演练后确定。

## 回滚
- 切换前失败：停迁移，保留新旧映射重跑，旧系统继续。
- 切换后尚无新写：可回原入口并恢复队列处理。
- 切换后已有新订单/任务/权益写：**禁止简单恢复旧备份**；先暂停新写与发放，导出切换后增量，按唯一 ID 回放/补偿或保留新账本路由，核对订单与余额后才回切；不具备安全反向兼容时优先修复前进。

## 演练命令（W10 已实现 `scripts/v2-migrate.mjs`，2026-11-30）
```
# 演练（模拟夹具，隔离目录；不触碰 runtime/data.json 生产数据）
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --plan
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --apply --batch <id>
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --verify
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --all
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --report
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --rerun --batch <id>
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --cutover
QTB_DATA_DIR=runtime/v2-migration-rehearsal node scripts/v2-migrate.mjs --rollback
```
- CLI 支持 `--plan/--all/--apply --batch/--rerun/--verify/--report/--jobs/--maps/--quarantine/--checkpoints/--cutover/--rollback/--help`，`--fixture <json>` 只接受 JSON 对象模拟夹具；数据目录可由 `--data-dir` 或 `QTB_DATA_DIR` 指定。**`--all` = plan → 四批次 apply → verify → report**，一步生成完整演练证据。
- **B04 守卫**：数据目录 `path.basename(path.resolve(dir))` 必须以 `v2-migration-rehearsal` 开头，否则返回 `MIGRATION_PRODUCTION_DIR_FORBIDDEN` 403 且**不写任何文件**；输出恒标 `rehearsal:true`/`real_money:false`/`production_data_touched:false`。
- 实际演练证据：`test/v2-p0-10.js` 第 15 项（隔离目录 `--all` 全链成功、生产目录被守卫拒绝）、VALIDATION.md W10 节、`.workbuddy/memory/2026-11-30.md` 10:52 / 11:16 段。**生产数据迁移/删除/重写、真实灰度切换与恢复演练仍需 B04 独立上线授权，本 CLI 不执行。**

## W09 增量兼容（2026-11-30，P0-08 订阅支付底座，沙盒口径）
- **本包未执行任何生产迁移、未改动 `runtime/data.json` 生产数据、未创建 `scripts/v2-migrate.mjs`**（命令占位仍为空，属 P0-09 范围）。W09 只新增 5 张 V2 表 `v2_plan_versions`/`v2_subscription_orders`/`v2_payment_events`/`v2_entitlements`/`v2_reconciliation_reports`，`store.normalize()` 缺表按空表补齐、**不 bump `schema_version`**；旧数据（含 W08 4 表）保持可读，`test/v2-p0-09.js` 已断言 5 表落盘且 `schema_version=1`、W08 表保留。
- **两套语义并存，不在 W09 做统一映射**：legacy `billing_orders`/`payment_events`/`credit_lots`、`src/credits.mjs` 单单位「张」账本、`src/plans.mjs` 硬编码 5 档价格，与 W09 独立 V2 订阅链 + W04 双单位账本并存。W09 **不读写 legacy 表、不把硬编码价当定价依据**；旧订单/余额/权益的映射、兑换规则、历史订单权益归属（V06）均留待 P0-09 决定后执行。
- **P0-09 迁移时需新增的对账维度（本包已提供确定性口径，但无存量样本）**：① 订单账（`v2_subscription_orders` 状态/金额/币种/`transaction_id`/冻结 `plan_snapshot`）与 legacy `billing_orders` 映射；② 权益账（W04 `v2_ledger_entries` 双单位 grant/expire + `v2_entitlements` 周期，购买批次 `expires_at:null`、赠点批次独立周期）与 legacy `credit_lots` 单单位余额映射，兑换规则未确认前**保留兼容账目、不臆造兑换**；③ 支付事件账（`v2_payment_events` append-only，含 `notify_rejected`/`reconcile_required`/`refund_settled`）与 legacy `payment_events` 去重映射；④ `v2_reconciliation_reports` 的 `discrepancies` **单列不抹平**，禁止以「迁移调整」无依据填平差异。
- **真实商业化边界**：V03/V08/B01 未冻结，W09 沙盒金额（宿主注入剖面）**不得作为真实应收/已收/退款或可购买商品的迁移依据**；真实支付回调的持久接收队列、切换后去重处理（本文件第 5 条）需 B01 解除与独立上线授权后演练；生产数据迁移/删除/重写属**未授权项**。

## W10 已落地的迁移演练（2026-11-30，P0-09，**本地模拟 legacy 夹具口径，非生产迁移**）
- **范围与边界**：新增 `src/v2/migration.mjs`（独立 V2 领域模块）+ `scripts/v2-migrate.mjs`（CLI）+ `test/v2-p0-10.js`（15 项验收）；`src/store.mjs` 增 4 张演练表 `v2_migration_jobs`/`v2_migration_maps`/`v2_migration_checkpoints`/`v2_migration_reports`（`normalize()` 缺表补齐、**不 bump `schema_version`**）；`src/v2/error-contract.mjs` 增 `MIGRATION_ERROR_CATALOG` 16 码接入 `lookupErrorCode`（R10 十三码不变）；`src/api.mjs` 14 个 `/api/v2/migration/*` 端点（统一主链 + `requireV2Operation('dissolve_and_delete')` 仅店主）；`frontend/api.js` 14 封装；`package.json` 54→55 文件。**只写 4 张演练表，不写业务 V2 表、不改写 legacy、不触碰 `runtime/data.json`**；所有产出恒 `rehearsal:true`/`real_money:false`/`production_data_touched:false`。
- **只读盘点与版本化映射计划**：`buildMigrationPlan` 按 03 文档 7.1 七类旧数据 + 7.2 四批次顺序（identity → product_asset → content → ledger_order）生成计划，`source_snapshot_hash` + `MIGRATION_RULE_VERSION='v2-migration-rehearsal.1'`；`resolveOwner` 沿 `REFERENCE_RULES` 引用链间接确认归属（legacy 大量表不自带 `tenant_id`），整链不可解析才进隔离队列；缺字段 `unknown`、缺失版本引用 `legacy_unresolved`；旧额度保留 `legacy_unit` + `exchange_rate:null` + `deferred_until_V06_frozen`；文件只核 `sha256`、`private_file_copied:false`。映射目标 ID `v2mig:<namespace>:<source_id>` 只落演练表。
- **反向兼容读取**：`readLegacyCompatible` 对缺表/缺字段旧数据返回 `unknown`/`legacy_unresolved`，不补造历史事实；`test/v2-p0-10.js` 断言 4 表补齐且 `schema_version=1`、W08/W09 表保留。
- **T17 失败重跑**：`applyMigrationBatch` checkpoint 幂等（已 `applied` 返回 `idempotent` 不重复写映射）；`injectFailure` 作为正常业务结果落盘 `state:'failed'` 并保留已写映射/history/原始证据（沿用 W07 `EXPORT_FAILED` / W09 D57 范式，**不在 `store.mutate` 内抛错**，避免整体回滚吞掉证据）；`rerunMigrationBatch` 把 failed 置回 pending，但不清零 `attempts`/`history`/`maps`、不伪造半份结论。
- **四类对账报告**：`verifyMigration` 逐笔核对文件哈希、版本引用闭合、各原始单位余额、已购权益/订单；差异单列 `discrepancies` **不抹平**、不以「迁移调整」填平；`balanced` 仅无差异时为 true；报告幂等且标 `rehearsal:true`。`sampleLegacyFixture` 可注入 `unknownOwner`/`unknownWorkspace`/`missingVersion`/`imbalancedOrder`/`hashMismatch` 形成可复查差异证据。
- **T18 增量切换与回滚**：`simulateCutover` 仅 `balanced` 时记录切换点，差异未解一律 `MIGRATION_DISCREPANCIES_UNRESOLVED` 409；`planRollback` 按本文「回滚」三情形裁决，切换后已有新写时 `backup_restore_forbidden:true`、导出增量按唯一 ID 回放/补偿、核对订单与余额后才回切且**不改 `job.state`**，禁止盲恢复旧备份。
- **权限与守卫**：HTTP 统一主链 + `requireV2Operation('dissolve_and_delete')`（仅 `shop_owner`=A，不新增 `V2_OPERATIONS` 以免改变 W01 契约键集合）；未认证 401、CSRF 拒绝、跨租户 404 不泄漏存在性；CLI 数据目录 basename 必须以 `v2-migration-rehearsal` 开头，否则 `MIGRATION_PRODUCTION_DIR_FORBIDDEN` 403 且不写任何文件；`--fixture` 只接受 JSON 对象模拟夹具。
- **证据**：`test/v2-p0-10.js` **15/15**（首跑 10/15：修 1 个真实实现缺口 `resolveOwner` + 1 个测试夹具 `d_bad` 后复跑全绿，未删测试未降断言）；三组受影响回归 **574 项 / 573 pass / 0 fail / 1 skipped**（G1 20 / G2 17 / G3 18 = 55 文件全量清单，三组 `EXIT=0`、`not ok` 行 0、无 `hookFailed`）。详见 VALIDATION.md W10 节与 `.workbuddy/memory/2026-11-30.md` 10:52 / 10:56 / 11:08 / 11:16 段。
- **未执行（B04 未授权项）**：生产数据迁移/删除/重写、真实存量样本盘点与对账、真实灰度读新库/双读比较、写冻结与任务排空、支付 webhook 持久接收队列与切换后去重、真实备份点/最后事件号与旧库只读兼容路由、观察窗与回滚时限、生产恢复演练、真实统一映射写入业务表。**本地演练不得冒充生产迁移或恢复演练。**

## W11 已落地的兼容与贯通（P0-10 可自主交付切片；未执行任何生产迁移，未改动生产数据）

- **范围**：新增 `src/v2/continuity.mjs` 独立模块 + 3 张贯通表（`v2_console_sessions`/`v2_console_events`/`v2_console_drafts`）+ 独立前端页面 `frontend/v2.html`/`v2-console.js`/`v2-console.css`；**只写这 3 张表，不写 W01–W10 业务表、不改写 legacy、不触碰 `runtime/data.json`、不执行统一映射**。`src/server.mjs` `STATIC_FILES` 登记 3 个新前端文件（`/readyz` 逐个读取白名单，三文件真实存在，探针 200）。
- **store 反向兼容**：`src/store.mjs` `TABLES` / `EMPTY_DATA()` 成对追加 3 表，`normalize()` 缺表补齐且**不 bump `schema_version`**（仍为 1）；W08/W09/W10 表保留。`data.json` 实测 3 表齐备且 `schema_version=1`。
- **迁移/上线开关边界（沿用 B04）**：只读 `rolloutState()` 恒 `enabled:false`/`production_launch:false`/`rehearsal:true`/`monitoring:'unavailable'`/`p0_exit_reachable:false`，列 V01–V08/B01–B04 共 12 项未解除阻塞；`POST /api/v2/console/rollout/enable` 恒 403 `CONSOLE_ROLLOUT_FORBIDDEN`，先在 mutate 内落 `rollout_enable_rejected` append-only 审计、再在 mutate 之外抛统一错误体（避免 `store.mutate` 整体回滚吞证据）。**无真实上线开关/灰度切换/生产监控/生产迁移与恢复演练**。
- **刷新恢复兼容**：`buildRecoverySnapshot()` 只从服务端真实会话、草稿、append-only 事件、只读契约与 rollout 状态重建，`sessionStorage` 仅存非敏感 UI 面板与会话 ID 引用；恒 `real_money:false`/`production_data_touched:false`，不虚构余额、订单、任务或真实指标。
- **权限与守卫**：13 个 `/api/v2/console/*` 端点统一主链 + `requireSession(ctx)` + 写端点 `requireV2Operation(ctx,'draft_and_produce')`；未认证 401、CSRF 拒绝、跨租户 404 不泄漏存在性；**不新增 `V2_OPERATIONS`**（不改动 W01 契约键集合）。
- **证据**：`test/v2-p0-11.js` **14/14**（首跑 13/14，唯一失败为测试断言写错，修期望后复跑全绿，实现零改动、未删测试未降断言）；独立实际运行联调 **24/24**；三组受影响回归 **588 项 / 587 pass / 0 fail / 1 skipped**（G1 21 / G2 17 / G3 18 = 56 文件全量清单，三组 `EXIT=0`、`not ok` 行 0、无 `hookFailed`）。详见 VALIDATION.md W11 节与 `.workbuddy/memory/2026-11-30.md` 12:42 / 12:46 / 12:48 / 12:50 / 12:52 / 12:53 段。
- **未执行（B04 未授权项）**：真实上线开关与灰度切换、生产监控与指标采集/告警/备份、生产数据迁移/删除/重写、真实灰度读新库/双读比较、生产恢复演练、V2 与 legacy 统一映射写入业务表、浏览器渲染与交互走查。**本地贯通演练不得冒充生产上线或恢复演练。**

## W12 验证缺口补齐对迁移/回退的影响（2026-11-30 14:00）

**结论：W12 不产生任何新的迁移、兼容或回退约束，也不改变既有结论。**

- **零数据变更**：W12 不新增表、不改写表结构、不 bump `schema_version`（仍 1）、不触碰 `runtime/data.json`；一次性全量测试与浏览器走查均使用 `os.tmpdir()` 下的独立临时 `storeDir`，服务关闭后删除。仓库内 `data.json` 状态与 W11 入库时一致。
- **零实现变更**：不改前端、不改 API、不改 store、不改错误码分表、不改 `package.json`（仍 56 文件）。因此 W11 章节「3 张贯通表补齐不 bump schema」「B04 上线开关边界」「刷新恢复」「权限守卫」全部继续有效，无新增兼容读法或回退步骤。
- **验证证据增量**：一次性全量 `npm test` 56 文件 / 588 项全绿（`/tmp/w12-full.log`）；真实 Chrome + CDP 浏览器走查 74/74（含刷新恢复从服务端重建、草稿 revision 递增、403 审计真实落盘、422 敏感字段不落盘、移动/窄屏无横向溢出），证据 `outputs/w12-validation/`（仓库外、不入库）。`test/v2-p0-11.js` 复跑 14/14。
- **未执行项不变**：真实上线开关与灰度切换、生产监控与指标采集/告警/备份、生产数据迁移/删除/重写、真实灰度读新库/双读比较、生产恢复演练、V2 与 legacy 统一映射写入业务表均属 **B04 未授权项**。W12 的浏览器走查与全量测试**不得冒充生产上线、生产迁移或恢复演练**。
- **仍未验证**：独立多写进程 / 进程级崩溃恢复 / 多进程事务并发边界（单进程 `--test-concurrency=4` 的一次性全量不等于并发边界验证）；读屏器实测 / 真机触摸 / 跨浏览器验证。

## W13（2026-11-30，W03-R4 解除归档端点）

**结论：W13 不产生任何新的迁移、兼容或回退约束，也不改变既有结论。**

- **零表结构变更**：W13 不新增表、不加列、不改索引、不 bump `schema_version`（仍 1）。解除归档只把 `published_versions` 上已有的三个软删除字段 `archived_at`/`archived_by`/`archived_reason` 置回 `null`；审计写入复用已有的 `catalog_events` append-only 表，仅新增 `kind:'version_unarchived'` 这一**取值**，不新增字段。因此**无需任何数据迁移脚本、无需回填、无需双读写**。
- **零数据变更（生产语义）**：W13 不改写 `created_at`、`spu_snapshot`、`sku_snapshots`、`published_version` 或任何既有事件行；解除归档是**恢复可见性**，不是版本回滚、不是记录重建、不产生新版本（新版本只能由后续 publish 产生且为新 ID）。全量测试与联调均使用 `os.tmpdir()` 下的独立临时 `storeDir`，仓库内 `runtime/data.json` 未被触碰。
- **兼容性**：`VERSION_NOT_ARCHIVED` 登记进 `CATALOG_ERROR_CATALOG` 并经 `lookupErrorCode` 合并解析，`ERROR_CATALOG` R10 十三码键集合未变 → 既有调用方错误码解析不受影响。未归档版本调用 unarchive 得 409（旧行为是路径不存在 404），属**新增路径**，不改变既有归档/恢复/物理删除端点的行为，无破坏性变更。
- **回退步骤**：W13 的改动可纯代码回退（移除路由分支与 handler、移除 `planUnarchive` 与 `VERSION_NOT_ARCHIVED`、`package.json` 清单 57→56、删除 `test/v2-p0-13.js`）。回退**无需**数据回滚：已解除归档的版本会停留在「未归档」状态，语义仍有效（相当于 W12 之前就在未归档状态），不会产生孤立引用或账目不平。若需让某版本重新归档，调用既有 `archive` 端点即可。
- **与 legacy 的边界**：W13 不碰 legacy 表、不做 V2↔legacy 映射、不写业务表；`W03-R1`（双模型统一映射）仍属 P0-09 生产迁移范围（未授权）。
- **未执行项不变**：生产数据迁移/删除/重写、真实灰度读新库与双读比较、生产备份与恢复演练、归档保留期与到期物理销毁、V2 与 legacy 统一映射写入业务表均属 **B04 / V04 未授权项**。W13 的解除归档**不得**冒充「生产数据恢复演练」——它只翻转三个软删除字段。

## W14（2026-11-30，W02-R2 店主转让完整流程）

- **表结构增量（1 张表，不 bump `schema_version`）**：`store.mjs` 的 `TABLES` 与 `EMPTY_DATA()` 新增 `owner_transfers`（对象字典，键为 `otr_…`）。按 W04–W13 惯例，`store.normalize()` 对缺表自动补齐，**`schema_version` 仍为 1**；旧数据文件（无该表）加载后自动获得空字典，无需迁移脚本、无需停机。
- **行结构**：`{ id, tenant_id, from_account, to_account, token_hash(64, sha256), status('pending'|'accepted'|'rejected'|'revoked'), created_at, expires_at, accepted_at|null, rejected_at|null, revoked_at|null, demoted_role('admin'), history[] }`，`history` 元素为 `{ event, at, by }`，事件为 `created`/`accepted`/`rejected`/`revoked`。**`history` 为 append-only**，不得覆盖写最终态而不留过程。
- **敏感字段**：只存 `token_hash`，**不存明文凭证**（明文只在 201 响应出现一次）。列表与详情视图经 `ownerTransferView` 输出，**永不回显 `token_hash`**；审计/导出若读取该表，必须沿用视图口径。
- **零数据变更（生产语义）**：W14 不改写 legacy 表、不写 W01–W13 业务表、不迁移店铺资产或任务归属；接受转让只更新 `members` 中**两条**成员行的 `v2_role`/`role`/`updated_at`（目标升 `shop_owner`、原店主降 `admin`），并写一条转让记录状态与 `history`。全量测试与联调均使用 `os.tmpdir()` 下的独立临时 `storeDir`，仓库内 `runtime/data.json` 未被触碰。
- **兼容性**：11 个新错误码登记进 `IDENTITY_ERROR_CATALOG` 并经 `lookupErrorCode` 合并解析，**`ERROR_CATALOG` R10 十三码键集合未变** → 既有调用方错误码解析不受影响。`POST/GET /api/v2/workspace/owner-transfer` 与 `/:id/{accept,reject,revoke}` 是**新增路径**，不改变既有 members/invitations/workspace 端点行为；原「直接把成员写成 `shop_owner` 一律 409 `TRANSFER_REQUIRES_ACCEPTANCE`」的拦截**保持不变**（转让必须走新端点），因此旧调用方不会因升级而获得新权限。
- **回退步骤**：W14 改动可纯代码回退（移除 4 个 handler 与前置路由分支、移除 7 个纯函数与 3 个常量、移除 11 个错误码、`package.json` 清单 58→57、删除 `test/v2-p0-14.js`）。**已发生的转让不能靠回退代码自动还原**：若某空间已完成转让，回退后成员行仍停在「新店主 / 原店主=admin」——这是**已生效的真实权限变更**，语义仍自洽（空间仍有恰一名店主），不需要也不得自动改写成员角色。若业务上需还原，必须由现任店主**再发起一次反向转让**（同一端点、同一凭证/接受流程），而不是改数据文件。`owner_transfers` 表可保留（回退后成为无写入路径的历史表，不影响既有逻辑）。
- **与 legacy 的边界**：`role` 字段同步写四角色兼容值（`shop_owner→owner`、`admin→reviewer`），供 legacy 路径继续读取，但**不改变** legacy `/api/members` 的四角色判定逻辑；全站三角色收口仍属 W02-R3 / P0-10。
- **未执行项不变**：生产数据迁移/删除/重写、真实灰度切换、生产备份与恢复演练、多店主场景下的数据模型调整、转让通知投递均属 **B04 / 未冻结 V/A 未授权项**。W14 **不得**冒充「生产权限迁移演练」。

## 兼容与回退约束
- 旧额度单位保持可解释；兑换规则未确认时保留兼容账目，不臆造兑换。
- 切换后有新写入时，回滚必须保留增量资产与财务记录。
- 所有迁移步骤先备份、演练、校验、对账，再准备切换；**生产动作为未授权项**。

## W15（2026-11-30，R12「成员/账单权益」页面完整实现）

- **零数据迁移**：W15 **不新增任何表、不修改 `TABLES`/`EMPTY_DATA()`、不 bump `schema_version`（仍 1）、不写业务 V2 表、不改写 legacy、不触碰 `runtime/data.json`**。改动全部在前端静态文件与只读契约状态：新增 `frontend/v2-members.js`；改 `frontend/v2.html`/`v2-console.js`/`v2-console.css`/`api.js`；`src/server.mjs` 的 `STATIC_FILES` 登记新文件；`src/v2/continuity.mjs` 把 `R12_PAGES` 中 `members_billing` 的 `status` 由 `console_slice` 改为 `implemented` 并更新 `continuityContract().note`。`package.json` 测试清单 58→59（新增 `test/v2-p0-15.js`）。
- **`/readyz` 契约**：W11 起就绪探针逐个读取 `STATIC_FILES`，新增前端文件必须**同时登记且真实存在**，否则 503。W15 已登记 `v2-members.js`；`test/index.js` 遍历白名单逐文件请求 200，浏览器走查 W0 也实测 `/readyz` 返回 `status:'ready'`。
- **后端语义不变**：页面只读调用 W02（`workspace`/`members`/`invitations`/`owner-transfer`）、W04（`ledger/balance`/`ledger/entries`）、W09（`subscription/entitlements`/`policy`）与 `/api/auth/tenants`；写操作仍走既有统一主链 `resolveContext → assertSameOrigin → assertCsrf → requireAction` + `requireV2Operation`，**不新增路由、不新增 `V2_OPERATIONS`、不改 `ERROR_CATALOG` R10 十三码**。新增的两个 `frontend/api.js` 封装（`listMyTenants`/`switchTenant`）指向既有 `/api/auth/tenants` 与 `/api/auth/switch-tenant`，服务端校验成员关系后只改 `sessions.tenant_id`，不迁移任何资产。
- **契约字段兼容**：`continuityContract().pages` 仍为 8 项，`content_editor` 仍 `deferred`，只把 `members_billing.status` 改为新值 `implemented`；前端 `loadPages()` 同步支持该状态的中文标签。既有 `test/v2-p0-11.js` 断言（8 页、至少 1 个 deferred P1 页）**未放宽**且实测 31/31 通过。
- **凭证与本地存储**：邀请/转让明文 token 只在创建响应显示一次，页面用 `textContent` 渲染，不写 `localStorage`/`sessionStorage`、不经草稿接口；`sessionStorage` 仍只存 W11 既有的非敏感 UI 面板与贯通会话 ID 引用。落盘侧（服务端）沿用 W02/W14 的只存 sha256 契约，未改变。
- **回退步骤**：纯前端代码回退即可——移除 `#panel-members` 与导航按钮、删除 `frontend/v2-members.js`、从 `STATIC_FILES` 移除该文件名、还原 `v2-console.js`/`v2-console.css`/`api.js` 的 W15 增量、把 `members_billing.status` 改回 `console_slice`、还原 note、删除 `test/v2-p0-15.js`、`package.json` 清单 59→58。**不需要数据回退**：W15 未写入任何业务数据；已发生的邀请/转让/额度发放是 W02/W04/W14 的真实状态变更，回退前端不会也不得改写这些记录。
- **未执行项不变**：生产数据迁移/删除/重写、真实灰度切换、生产监控与备份/恢复演练、真实支付/真实套餐上架（B01/V03/V08）、多店主数据模型调整、转让通知投递均属 **B04 / 未冻结 V/A 未授权项**。W15 **不得**冒充「生产界面切换演练」或「权限迁移演练」。

## W16（2026-11-30，W12-R2 / T11 进程级并发边界验证）

- **零数据迁移**：不新增表、不改 `TABLES` / `EMPTY_DATA()`、不 bump `schema_version`（仍 1）、不写任何**业务 V2 表**。故障注入只在 `os.tmpdir()` 的临时 `storeDir` 里写 `catalog_events` 的 `w16:*` 标记行，运行后随目录 `rm` 删除；**不触碰 `runtime/data.json`、不触碰任何仓库数据文件**。
- **零实现改动**：不改 `src/store.mjs`、不改任何领域函数、不新增端点 / 错误码 / `V2_OPERATIONS`、不新增测试文件、不改 `package.json` 测试清单（仍 59 文件）；`git diff --stat` 空、暂存区空、HEAD 仍 `91a450c`。
- **发现但不修**：`store` 跨进程一致性缺口（W16-R1..R4）——`init()` 一次性读盘 + 进程内 `queue` + 全量覆盖 `persist`，导致并发多写 lost update、长驻进程陈旧内存覆盖、并发 claim 双 holder。属**架构决策**，需独立工作包 + 逐次单独授权；**不得在本包内顺手改 `read` / `mutate` 语义或全部写路径**。
- **回退步骤**：纯文档回退——移除六份记录中的 W16 章节即可；仓库外 `outputs/w16-validation/` 证据与脚本删除即可，**不影响任何运行时状态、不需要数据回退**。
- **契约兼容**：`STATIC_FILES` / `/readyz` / `continuityContract()` 页面清单 / R10 十三码 / `schema_version` 全部不变；既有测试（59 文件 608 项）未重跑，因零实现改动、零测试清单变更。
- **未执行项不变**：生产数据迁移 / 删除 / 重写、真实灰度切换、生产监控与备份恢复演练、真实支付 / 真实套餐上架（B01/V03/V08）、真实多进程部署与网络分区验证均属 **B04 / 未冻结 V/A 未授权项**。W16 **不得**冒充「生产部署演练」或「并发边界已修复」。

## W17（2026-11-30，W14-R2 / W15-R3 转让历史 append-only 只读时间线）

- **零数据迁移**：不新增表、不改 `TABLES` / `EMPTY_DATA()`、不 bump `schema_version`（仍 1）、不写任何业务 V2 表。新增测试与浏览器走查均使用 `os.tmpdir()` 独立临时目录（测试每例独立 mkdtemp、走查 storeDir 与 Chrome profile 运行后删除）；**不触碰 `runtime/data.json`、不触碰任何仓库数据文件**。
- **实现改动面（本地待提交）**：5 个 ` M`（`src/v2/identity.mjs` 视图纯函数补只读字段、`frontend/v2.html`、`frontend/v2-members.js`、`frontend/v2-console.css`、`package.json` 清单 59→60）+ 1 个 `??`（`test/v2-p0-17.js`）；**不新增端点/错误码/`V2_OPERATIONS`，不改任何写路径**（`owner_transfers` 表与 accept/reject/revoke 的 history 追加逻辑均为 W14 既有实现，零改动）。
- **API 兼容**：`GET /api/v2/workspace/owner-transfer` 及 start/revoke/accept/reject 响应中的 transfer 对象**新增只读字段 `history`**（仅 event/at/by 三键）——向后兼容的纯增量，既有消费者不读该字段不受影响；**绝不回显 `token_hash` 或明文凭证**（C1 白名单断言 + 走查 W11/W20 双重验证）。
- **回退步骤**：`git checkout -- src/v2/identity.mjs frontend/v2.html frontend/v2-members.js frontend/v2-console.css package.json` + 删除 `test/v2-p0-17.js` + 清单回 59 即可；前端回退为纯代码回退，**不需要任何数据回退**；仓库外 `outputs/w17-validation/` 证据与脚本删除即可。
- **契约兼容**：`STATIC_FILES`（无新增前端文件）/ `/readyz` / `continuityContract()` 页面清单（仍 8 页、`members_billing` implemented）/ R10 十三码 / `schema_version` 全部不变；一次性全量 60 文件 **612 项 / 611 pass / 0 fail / 1 skipped** 验证零退化。
- **未执行项不变**：生产数据迁移 / 删除 / 重写、真实灰度切换、生产监控与备份恢复演练、真实支付 / 真实套餐上架（B01/V03/V08）、`store` 跨进程一致性修复（W16-R1..R4）均属 **B04 / 未冻结 V/A 未授权项**。W17 **不得**冒充「生产上线切片」或「并发边界修复」。

## W18（`store` 跨进程一致性；唯一实现文件 `src/store.mjs`）

- **零数据迁移**：`data.json` 顶层键集合与 `schema_version`（仍 1）**完全不变**；W18 新增的 `data.json.lock/` 锁目录与 `data.json.lock.retired.*` 是**运行时临时产物**（每次写创建、释放时删除），不是持久化业务数据、不写入 `data.json`、不进备份索引。**W18 不迁移 / 不删除 / 不重写任何生产数据，未触碰 `runtime/data.json`**。
- **回退步骤**：`git checkout -- src/store.mjs` 即可（单文件纯代码回退），**不需要任何数据回退**；若服务正在运行，先停服、`drain()` 后回退，避免残留锁目录。仓库外 `outputs/w18-validation/`（脚本 + `concurrency-w18.json` + `c3|c5|c6-data.json`）删除即可，不入库。回退后 `store` 恢复 W17 语义（单进程内存副本 + 进程内 queue），已有 `data.json` 结构完全兼容、无需转换。
- **API 兼容**：`createStore()` 对外方法 `init / read / mutate / drain / putBlob / readBlob` 的签名与返回语义不变（仅 `read` 在高并发跨进程下改为读已提交快照、`mutate` 写前强制重读）；约 60 处 `store.mutate` 调用方与 `async-worker.mjs` 的 `claimJob`/`commitJob` 零改动；不新增端点/表/错误码/`V2_OPERATIONS`，`ERROR_CATALOG` R10 十三码键集合不变。
- **契约兼容**：`STATIC_FILES` / `/readyz` / `continuityContract()` 页面清单（仍 8 页）/ `package.json` 测试清单（仍 60 文件）全部不变；`schema_version` 不 bump，`normalize()` 缺表补齐逻辑未改。
- **部署与运维注意（如实登记）**：① 锁目录位于 `storeDir` 下，多实例若共享同一目录才生效；不同 `storeDir` 之间不互斥（符合原隔离语义）。② 运维清理 `storeDir` 时须避开正在写入的 `data.json.lock*`（W18 验证脚本用 `os.tmpdir()` 独立目录并在结束后整体删除，未触碰生产目录）。③ 写路径 IO 从约 2 次增至约 11 次，E03 单文件耗时约 2.6×，属正确性代价，未经性能基准优化，不得冒充「无性能影响」。④ 锁是本机 advisory lock，**不解决**网络分区 / 共享文件系统语义差异 / 真实生产多进程部署。
- **未执行项不变**：生产数据迁移 / 删除 / 重写、真实灰度切换、生产监控与备份恢复演练、真实支付 / 真实套餐上架（B01/V03/V08）、真实生产多进程部署验证（W18-R1）均属 **B04 / 未授权项**。W18 **不得**冒充「生产上线切片」「多进程部署已可生产」或「W12-R2 完全解除」。

**W18 收口后口径纠正（以本段为准）**：本文件 W18 节中 `data.json.lock/` **锁目录** / `owner.json` / `data.json.lock.retired.*` / 「写路径 IO 约 11 次、E03 约 2.6×」均为**目录锁首版**撰写时状态。最终实现为**单文件 `data.json.lock`**（`writeFile(flag:'wx')` 原子独占创建，锁文件内容即 `pid/nonce/acquired_at`；释放用 `rm` 单文件、`recursive:true` 仅兼容清理首版遗留目录），无 `owner.json` 子文件、无 retired 目录改名。运行时临时产物仍**不写入 `data.json`、不进备份索引、不是持久化业务数据**；零数据迁移、`schema_version` 仍 1、`git checkout -- src/store.mjs` 单文件纯代码回退（不需要数据回退）均不变。性能口径更新为：单进程 mutate `38.511ms` vs W17 `25.575ms`（1.51×）、一次性全量 `522.6s` vs W17 `255.1s`（约 2.05×），**性能退化仍存在**。X56 后释放失败不冒泡（走 `released:true` / pid+60s stale 兜底）；锁是本机 advisory lock，不解决网络分区 / 共享文件系统语义差异 / 真实生产多进程部署。未执行项（B04 等）不变。
