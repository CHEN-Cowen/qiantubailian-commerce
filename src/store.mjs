import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';

/**
 * M03 持久化：原生 JSON 文件 + 文件体（blob）目录，零依赖。
 * - 读操作返回结构化克隆，调用方无法绕过 store 修改内存数据。
 * - 写操作进程内串行化，并额外用跨进程独占锁文件（writeFile wx 原子创建）互斥；
 *   锁内写前重读磁盘，避免长驻进程用陈旧内存副本覆盖其他进程已提交的数据
 *   （W18 / W16-R1..R4）。
 * - 写盘在临时文件上原子替换，避免部分写入；读操作读已提交快照（磁盘指纹快速路径，
 *   指纹失配时重读并同步进程内副本）。
 * - 写失败时内存与磁盘都保持上一个已提交状态。
 * - 锁是本机 advisory lock：解决同机多进程 lost update / 双 lease holder，
 *   不解决网络分区或共享文件系统语义差异（如实记未验证）。
 */
const TABLES = Object.freeze([
  'projects', 'assets', 'truth_versions', 'brand_kits', 'brand_kit_versions', 'specs',
  // M05：报价、任务与事件（attempt 内嵌于 run）、额度账户与只增台账
  'quotes', 'runs', 'events', 'credit_accounts', 'credit_entries',
  // M06：生成记录（模型、请求、用量、成本、版本与输出哈希），只增不改
  'generation_records',
  // M07：Commerce QA 报告（检查项、证据、机器结论与人工复核），只增不改
  'quality_reports',
  // M08：正式导出记录（清单、摘要、包哈希），只增不改
  'exports',
  // M09：授权评测集、评测报告与模型候选（冠军由当前 Provider 决定）
  'eval_dataset_items', 'eval_reports', 'model_candidates', 'model_routing',
  // M10：结构化详情页与视频分镜/帧检查（只增不改，失效按当前上下文另算）
  'detail_pages', 'video_plans',
  // M11：批量任务与条目、团队成员、品牌配方与版本、配方引用
  'batches', 'batch_items', 'members', 'recipes', 'recipe_versions', 'recipe_usages',
  // M12：结果回流、授权效果、实验、演示订单与支付事件、租户备份索引
  'feedback', 'outcome_imports', 'experiments', 'billing_orders', 'payment_events', 'backups',
  // R01：账户、租户、会话与登录限流（旧数据缺表时按空表迁移，无需改 schema_version）
  'accounts', 'tenants', 'sessions', 'auth_throttle',
  // R03：成品额度批次与按任务预留记录（旧数据缺表时按空表迁移，并在首次访问时补一个遗留批次）
  'credit_lots', 'credit_reservations',
  // E01：SKU 档案版本（差异属性与包装包含物，只增不改；旧数据按空表迁移）
  'sku_profiles',
  // E02：图片版本依赖记录与导出渠道标签（只增不改 / 更新保留历史；旧数据按空表迁移）
  'image_dependencies', 'export_channels',
  // E03：商品变更单（逐项状态持久化）与旧导出替换待办（旧数据按空表迁移）
  'change_orders', 'replacement_todos',
  // E04：SKU 核对问题（三层：ownership/structure/visual；复核绑定版本；旧数据按空表迁移）
  'check_issues',
  // E05：售前问题组（脱敏输入、归类、频次来源、五类分流结果与信息缺口；旧数据按空表迁移）
  'question_groups',
  // E06：说明图（三种确定性排版、版本、事实审计、复核、选用与采用反馈；旧数据按空表迁移）
  'explainers',
  // P3：修订规划建议（绑定报告与成品版本；人工确认后才执行，幂等键防重复提交）
  'revision_plans',
  // M-V4：三级视觉偏好画像（品牌/商品/任务；逐字段带来源标记，主键 `${level}:${scopeId}`）
  'visual_profiles',
  // V2-W02：店铺邀请（凭证只存哈希，绑定目标邮箱/角色/过期；旧数据缺表按空表迁移）
  'invitations',
  // V2-W14：店主转让（目标接受后升店主、原店主降管理员；凭证只存哈希，append-only history）
  'owner_transfers',
  // V2-W03：商品档案（SPU/SKU 继承覆盖、固化有效值快照、四态变更单、已发布版本、审计与影响事件）
  // 与 legacy truth_versions/sku_profiles/change_orders 并存，不改写历史任务依据。
  'spu_versions', 'sku_overrides', 'sku_effective_snapshots',
  'change_orders_v2', 'published_versions', 'catalog_events',
  // V2-W04：双单位分账账本（创作点/高清下载次数，各自独立批次、只追加台账、按任务预留）
  'v2_ledger_accounts', 'v2_ledger_lots', 'v2_ledger_entries', 'v2_ledger_reservations',
  // V2-W04：报价（绑定服务端重算的 input_hash + 费率版本 + 有效期）
  'v2_quotes',
  // V2-W04：统一七态任务、交付项、尝试记录、事务事件 outbox（与 legacy runs/events 并存）
  'v2_tasks', 'v2_task_items', 'v2_task_attempts', 'v2_outbox_events',
  // V2-W05：素材来源约束（来源类型×职责、授权、版本 append-only、引用依赖、AI 内容引用）
  // 与 legacy assets 单表并存，不改写历史任务依据；旧数据缺表按空表补齐。
  'v2_source_assets', 'v2_asset_versions', 'v2_asset_dependencies', 'v2_ai_references',
  // V2-W06：游客会话（独立表，不塞进 sessions 以免被 pruneAuthState 在注册前误清理）、
  // 临时条目与注册认领迁移任务；与 legacy sessions/accounts 并存，旧数据缺表按空表补齐。
  'v2_guest_sessions', 'v2_guest_items', 'v2_guest_migrations',
  // V2-W07：内容影响分析与交付（内容版本、append-only 评估结论、高清交付凭证与结算）、
  // 真实异步 worker 作业与 tick 审计；与 legacy/W01–W06 各表并存，旧数据缺表按空表补齐，
  // 不 bump schema_version（normalize 用 EMPTY_DATA 补齐）。
  'v2_content_versions', 'v2_impact_assessments', 'v2_export_deliveries',
  'v2_worker_jobs', 'v2_worker_runs',
  // V2-W08：P0-05 基础文生图生产链（生产作业、生成记录、检查报告、内容产出；只增不改，
  // 冻结绑定快照；与 legacy/W01–W07 各表并存，旧数据缺表按空表补齐，不 bump schema_version）。
  'v2_production_jobs', 'v2_generation_records', 'v2_review_reports', 'v2_production_outputs',
  // V2-W09：P0-08 订阅 / 订单 / 支付核验 / 三账对账 / 权益周期（套餐配置版本、订单、
  // append-only 支付事件、权益周期、对账报告；与 legacy billing_orders/payment_events/
  // credit_lots 及 W01–W08 各表并存，旧数据缺表按空表补齐，不 bump schema_version）。
  'v2_plan_versions', 'v2_subscription_orders', 'v2_payment_events',
  'v2_entitlements', 'v2_reconciliation_reports',
  // V2-W10：P0-09 迁移演练（作业 / ID 映射 / 批次断点 / 四类对账报告）。
  // 只写演练表，不改写 legacy、不写业务 V2 表；旧数据缺表按空表补齐，不 bump schema_version。
  'v2_migration_jobs', 'v2_migration_maps', 'v2_migration_checkpoints', 'v2_migration_reports',
  // V2-W11：P0-10 前后端贯通切片（贯通会话 / append-only 页面事件 / 非敏感 UI 草稿）。
  // 只写贯通表，不写 W01–W10 业务 V2 表、不改写 legacy、不触碰生产数据；缺表补齐不 bump schema_version。
  'v2_console_sessions', 'v2_console_events', 'v2_console_drafts',
]);
const EMPTY_DATA = () => ({
  schema_version: 1,
  projects: {}, assets: {}, truth_versions: {}, brand_kits: {}, brand_kit_versions: {}, specs: {},
  quotes: {}, runs: {}, events: {}, credit_accounts: {}, credit_entries: {}, generation_records: {},
  quality_reports: {}, exports: {},
  eval_dataset_items: {}, eval_reports: {}, model_candidates: {}, model_routing: {},
  detail_pages: {}, video_plans: {},
  batches: {}, batch_items: {}, members: {}, recipes: {}, recipe_versions: {}, recipe_usages: {},
  feedback: {}, outcome_imports: {}, experiments: {}, billing_orders: {}, payment_events: {}, backups: {},
  accounts: {}, tenants: {}, sessions: {}, auth_throttle: {},
  credit_lots: {}, credit_reservations: {},
  sku_profiles: {},
  image_dependencies: {}, export_channels: {},
  change_orders: {}, replacement_todos: {},
  check_issues: {},
  question_groups: {},
  explainers: {},
  revision_plans: {},
  visual_profiles: {},
  invitations: {},
  owner_transfers: {},
  spu_versions: {}, sku_overrides: {}, sku_effective_snapshots: {},
  change_orders_v2: {}, published_versions: {}, catalog_events: {},
  v2_ledger_accounts: {}, v2_ledger_lots: {}, v2_ledger_entries: {}, v2_ledger_reservations: {},
  v2_quotes: {},
  v2_tasks: {}, v2_task_items: {}, v2_task_attempts: {}, v2_outbox_events: {},
  v2_source_assets: {}, v2_asset_versions: {}, v2_asset_dependencies: {}, v2_ai_references: {},
  v2_guest_sessions: {}, v2_guest_items: {}, v2_guest_migrations: {},
  v2_content_versions: {}, v2_impact_assessments: {}, v2_export_deliveries: {},
  v2_worker_jobs: {}, v2_worker_runs: {},
  v2_production_jobs: {}, v2_generation_records: {}, v2_review_reports: {}, v2_production_outputs: {},
  v2_plan_versions: {}, v2_subscription_orders: {}, v2_payment_events: {},
  v2_entitlements: {}, v2_reconciliation_reports: {},
  v2_migration_jobs: {}, v2_migration_maps: {}, v2_migration_checkpoints: {}, v2_migration_reports: {},
  v2_console_sessions: {}, v2_console_events: {}, v2_console_drafts: {},
});

function normalize(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('存储结构无效');
  if (raw.schema_version !== 1) throw new Error('存储版本不支持');
  const data = EMPTY_DATA();
  for (const key of TABLES) {
    const table = raw[key];
    if (table === undefined) continue;
    if (table === null || typeof table !== 'object' || Array.isArray(table)) throw new Error('存储结构无效');
    data[key] = table;
  }
  assertTableKeys(data);
  return data;
}

/**
 * 表主键必须是非空字符串。
 * 这一道防线是为了拦住"用对象里不存在的字段当主键"这类错误：
 * 一旦主键是 undefined，所有记录会写到同一个键上，表看起来有数据，
 * 落盘后却只剩最后一条，很难从表面症状定位。
 */
function assertTableKeys(data) {
  for (const table of TABLES) {
    const rows = data[table];
    if (!rows || typeof rows !== 'object') continue;
    for (const key of Object.keys(rows)) {
      if (typeof key !== 'string' || key === '' || key === 'undefined' || key === 'null') {
        throw new Error(`表 ${table} 存在非法主键：${String(key)}`);
      }
    }
  }
}

export function createStore({ dir } = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') throw new Error('存储目录无效');
  const base = path.resolve(dir);
  const dataFile = path.join(base, 'data.json');
  const blobDir = path.join(base, 'blobs');
  let data = null;
  let queue = Promise.resolve();
  let initializing = null;

  // 临时文件名每次写入都带唯一随机后缀：并发写入不会抢占同一个临时文件，
  // 错误分支的清理也不会误删别人正在写的临时文件
  const tempTag = `${process.pid}.${randomBytes(4).toString('hex')}`;
  let tempCounter = 0;

  const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

  /**
   * Windows 上对同一文件的高频写入偶尔会返回 EPERM/ENOENT（杀毒软件或索引器
   * 短暂占用文件句柄）。这类错误是瞬时的，重试即可恢复；不做重试会让一次
   * 无关的写失败把整条业务链打断。
   */
  const TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'EAGAIN']);

  // ---- W18：磁盘指纹（read 快速路径） ----
  // 单进程内 persist 后 knownStamp 与磁盘一致，read 可直接用内存副本（避免每次
  // 请求都 readFile + JSON.parse + normalize + 全表 assertTableKeys）。
  // 其他进程写入会改变 mtimeMs/size，使指纹失配并触发重读。
  // 已知限制：若外部写入与本进程上次读盘恰好同一 mtimeMs 且字节数相同，
  // read 可能返回上一快照（写一致性不受影响，mutate 强制重读）。
  let knownStamp = null;
  async function diskStamp() {
    try {
      const st = await stat(dataFile);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  // ---- W18：跨进程独占锁（advisory lock，单文件 wx） ----
  // 用 writeFile(flag:'wx') 原子独占创建固定名单锁文件：同一时刻只有一个进程能成功。
  // 锁文件内容即持有者信息（pid / nonce / acquired_at），一次写入完成，无 owner.json 子文件。
  // 相比首版「锁目录 + owner.json + rename 目录 + 递归 rm」，单次 mutate 省掉约 30ms fs IO
  // （见 outputs/w18-validation/profile.json），且不改变锁内写前强制重读的一致性语义。
  // 锁只覆盖本机同一 storeDir 的多个进程；不解决网络分区或共享文件系统语义差异。
  const lockFile = path.join(base, 'data.json.lock');
  const lockNonce = `${process.pid}.${randomBytes(8).toString('hex')}`;
  const LOCK_ACQUIRE_TIMEOUT_MS = 30_000;
  const LOCK_HELD_STALE_MS = 60_000; // pid 仍存活时的兜底上限，远超任何正常 mutate
  const LOCK_HALF_CREATED_MS = 2_000; // wx 创建后内容未写完 / 半写非法 JSON 的宽限期

  /**
   * 三态返回：owner 对象 = 正常持有；null = 锁文件不存在 / 空文件 / 半写非法 JSON /
   * W18 首版遗留的同名锁目录（无有效持有者）；undefined = 读取失败、状态未知 ——
   * 此时禁止清理，避免误删活锁。单文件 wx 一次写入完整 JSON，半创建窗口仅在
   * 进程于创建与写入之间被 SIGKILL 时出现。
   */
  async function readLockOwner() {
    let raw;
    try {
      raw = await readFile(lockFile, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') return null;
      return undefined;
    }
    if (raw.trim() === '') return null;
    try {
      const owner = JSON.parse(raw);
      return owner && typeof owner === 'object' && !Array.isArray(owner) ? owner : null;
    } catch {
      return null;
    }
  }

  function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM 表示进程存在但无权限查询：仍视为存活，绝不清理活锁
      return error.code !== 'ESRCH';
    }
  }

  /**
   * 释放/清理单文件锁：删前复核 nonce（防误删易主后的新锁），然后 rm 单文件。
   * Windows 上另一进程短暂打开锁文件读取时 rm 可能返回 EPERM/EBUSY，按
   * TRANSIENT_CODES 退避重试；仍失败则返回 false，由 releaseLock 写 released:true
   * 或 acquire 的 pid/60s stale 兜底。
   * preOwner 由 releaseLock 传入已读过的 owner，避免同一次释放重复 readFile。
   * expectedNonce 传 null 表示「半创建空文件 / 非法 JSON / 旧目录残留」，复核要求仍无 owner。
   * recursive:true 仅用于兼容清理 W18 首版遗留的 data.json.lock/ 目录。
   *
   * X56：删除失败一律不冒泡 —— 业务写入已 persist 成功，一次锁清理失败绝不能
   * 让 mutate 的 finally 抛错把请求变成 500。
   */
  async function retireLock(expectedNonce, preOwner = undefined) {
    let current = preOwner === undefined ? await readLockOwner() : preOwner;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt > 0) current = await readLockOwner();
      const unchanged = expectedNonce
        ? Boolean(current && current.nonce === expectedNonce)
        : current === null;
      if (!unchanged) return false; // 锁已易主或已写入有效 owner，绝不误删
      try {
        await rm(lockFile, { recursive: true, force: true });
        return true;
      } catch (error) {
        // 任何删除失败都不抛给调用方：返回 false 让既有兜底接管。
        if (TRANSIENT_CODES.has(error.code) || error.code === 'ENOTEMPTY') {
          await sleep(15 * (attempt + 1));
          continue;
        }
        return false;
      }
    }
    return false;
  }

  async function acquireLock() {
    const deadline = Date.now() + LOCK_ACQUIRE_TIMEOUT_MS;
    // 正常竞争下锁只短暂存在（一次 mutate 约几十 ms）：这段窗口内不读 owner、
    // 不做 stat，只重试 wx + 更短退避，避免等待者与持锁者的 rm 争用文件句柄
    // （也减少环境 safe-delete guard 的并发触发）。持续存在才进入 stale 检查。
    const ownerCheckAfter = Date.now() + 100;
    let attempt = 0;
    for (;;) {
      try {
        // wx = O_CREAT|O_EXCL：原子独占创建并一次写入完整持有者信息。
        await writeFile(lockFile, JSON.stringify({
          pid: process.pid, nonce: lockNonce, acquired_at: Date.now(),
        }), { flag: 'wx' });
        return;
      } catch (error) {
        // EISDIR = W18 首版遗留的同名锁目录，交由下方 owner===null 分支递归清理。
        if (error.code !== 'EEXIST' && error.code !== 'EISDIR'
          && !TRANSIENT_CODES.has(error.code)) throw error;
      }

      if (Date.now() < ownerCheckAfter) {
        // 短时竞争：不读锁文件，直接退避重试 wx。
        await sleep(Math.min(8, 1 + (attempt += 1)));
        continue;
      }

      // 锁持续存在：仅在「自己上次释放失败的残留 / 持有者已显式标记释放 /
      // 持有者已死 / 超时兜底 / 半创建或旧目录残留」时清理，绝不误删他人活锁。
      const owner = await readLockOwner();
      if (owner && owner.nonce === lockNonce) {
        // 自己上次释放失败的残留锁：自己知道已释放，直接清理，避免自锁。
        await retireLock(lockNonce);
      } else if (owner && owner.released === true) {
        const current = await readLockOwner();
        if (current && current.nonce === owner.nonce && current.released === true) {
          await retireLock(owner.nonce);
        }
      } else if (owner) {
        const dead = !pidAlive(owner.pid);
        const stale = Number.isFinite(owner.acquired_at)
          && Date.now() - owner.acquired_at > LOCK_HELD_STALE_MS;
        if (dead || stale) {
          const current = await readLockOwner();
          if (current && current.nonce === owner.nonce && current.pid === owner.pid) {
            await retireLock(owner.nonce);
          }
        }
      } else if (owner === null) {
        const info = await stat(lockFile).catch(() => null);
        if (info?.isDirectory()) {
          // W18 首版目录锁残留：wx 无法覆盖目录，且无合法 owner，直接递归清理。
          await rm(lockFile, { recursive: true, force: true }).catch(() => {});
        } else if (info && Date.now() - info.mtimeMs > LOCK_HALF_CREATED_MS) {
          // 半创建空文件 / 半写非法 JSON：宽限后清理，避免误删正在写的进程。
          await retireLock(null);
        }
      }

      if (Date.now() >= deadline) throw new Error('存储锁获取超时');
      await sleep(Math.min(8, 1 + (attempt += 1)));
    }
  }

  async function releaseLock() {
    const owner = await readLockOwner();
    if (!owner || owner.nonce !== lockNonce) return; // 不是自己的锁，绝不误删
    const ok = await retireLock(lockNonce, owner); // 复用已读 owner，省一次 readFile
    if (!ok) {
      // 兜底：删除失败时显式标记已释放，让后续 acquire 按 released 清理，避免活锁。
      // 只有 nonce 仍匹配才覆盖写自己的锁文件，绝不覆盖易主后的新 owner。
      try {
        const current = await readLockOwner();
        if (current && current.nonce === lockNonce) {
          await writeFile(lockFile, JSON.stringify({
            ...current, released: true, released_at: Date.now(),
          }), 'utf8');
        }
      } catch { /* 忽略：acquire 的 60s 兜底仍会处理 */ }
    }
  }

  /**
   * 读磁盘最新已提交快照。force=true 用于 mutate（锁内写前强制重读，保证写一致性）：
   * 既不读磁盘指纹也不改进程内 data，mutator 抛错时的整体回滚语义（W07）不受影响。
   * 默认用于 read：磁盘指纹未变时直接用进程内副本；指纹失配则重读并同步
   * knownStamp 与 data，避免下一次 read 命中快速路径返回本进程上次提交的陈旧副本。
   * data.json 不存在时回退到进程内副本（init 首次会建空库）。
   */
  async function loadFromDisk({ force = false } = {}) {
    if (!force && data) {
      const stamp = await diskStamp();
      if (stamp && stamp === knownStamp) return structuredClone(data);
    }
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const parsed = normalize(JSON.parse(await readFile(dataFile, 'utf8')));
        if (!force) {
          knownStamp = await diskStamp();
          data = structuredClone(parsed); // 与 reader 拿到的 parsed 隔离
        }
        return parsed;
      } catch (error) {
        if (error.code === 'ENOENT') return structuredClone(data);
        if (!TRANSIENT_CODES.has(error.code)) throw new Error('存储文件读取失败');
        lastError = error;
        await sleep(15 * (attempt + 1));
      }
    }
    throw lastError;
  }

  async function persist(snapshot) {
    const payload = `${JSON.stringify(snapshot, null, 2)}\n`;
    const temporary = `${dataFile}.${tempTag}.${tempCounter += 1}.tmp`;
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await writeFile(temporary, payload, 'utf8');
        await rename(temporary, dataFile);
        knownStamp = await diskStamp();
        return;
      } catch (error) {
        lastError = error;
        await rm(temporary, { force: true }).catch(() => {});
        if (!TRANSIENT_CODES.has(error.code)) throw error;
        await sleep(15 * (attempt + 1));
      }
    }
    throw lastError;
  }

  async function init() {
    if (data) return;
    if (initializing) return initializing;
    initializing = (async () => {
      await mkdir(blobDir, { recursive: true });
      await acquireLock();
      try {
        try {
          data = normalize(JSON.parse(await readFile(dataFile, 'utf8')));
          knownStamp = await diskStamp();
        } catch (error) {
          if (error.code !== 'ENOENT') throw new Error('存储文件读取失败');
          data = EMPTY_DATA();
          await persist(data);
        }
      } finally {
        await releaseLock();
      }
    })();
    try {
      await initializing;
    } finally {
      initializing = null;
    }
  }

  return {
    dir: base,
    init,
    async read(reader) {
      await init();
      await queue;
      // W18：读已提交快照。磁盘指纹未变时用进程内副本（避免每次读全量解析），
      // 其他进程写入改变指纹则触发重读 —— 长驻进程不再返回陈旧内存副本。
      // 写一致性由 mutate 的 force 重读保证，不依赖此快速路径。
      return reader(await loadFromDisk());
    },
    /**
     * 等待所有排队中的写入完成。
     * 关闭服务或删除数据目录前必须调用：否则正在进行的落盘会与目录清理竞态，
     * 在 Windows 上表现为删除失败或读到半截文件。
     */
    async drain() {
      await init();
      await queue;
    },
    async mutate(mutator) {
      await init();
      const run = queue.then(async () => {
        await acquireLock();
        try {
          // W18：锁内写前重读磁盘，避免用陈旧内存副本全量覆盖其他进程的已提交数据。
          // loadFromDisk() 返回从磁盘解析出的全新对象（快速路径/ENOENT 回退时本身也是 clone），
          // 不与进程内 data 共享，无需再次 structuredClone；force=true 保证写前强制重读。
          const draft = await loadFromDisk({ force: true });
          const result = await mutator(draft);
          assertTableKeys(draft);
          await persist(draft);
          data = draft;
          return result;
        } finally {
          await releaseLock();
        }
      });
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
    async putBlob(buffer, hash, ext) {
      await init();
      const file = path.join(blobDir, `${hash}.${ext}`);
      try {
        await readFile(file);
        return file;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      // 临时名同样唯一化，避免并发写同一 blob 时互相抢占
      const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await writeFile(temporary, buffer);
        await rename(temporary, file);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        // 内容寻址：并发写入同一 blob 时，另一个写者可能已先完成 rename；
        // Windows 上覆盖已存在目标会返回 EEXIST/EPERM，此时文件内容已一致，视为成功。
        if (error.code === 'EEXIST' || error.code === 'EPERM') {
          try {
            await access(file);
            return file;
          } catch { /* 目标确实不存在则按原错误抛出 */ }
        }
        throw error;
      }
      return file;
    },
    async readBlob(hash, ext) {
      await init();
      if (!/^[0-9a-f]{64}$/.test(hash) || !/^[a-z0-9]{2,5}$/.test(ext)) return null;
      try {
        return await readFile(path.join(blobDir, `${hash}.${ext}`));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}
