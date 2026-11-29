/**
 * V2.0 W04：双单位分账账本（PRD R11；P0-04）。
 *
 * 与 legacy `src/credits.mjs` 的关系（DECISIONS D19/X13）：
 * - legacy 是单单位「内部演示额度（张）」，服务 M05/M07 已验证回归；本模块**不改写它**。
 * - 本模块新增独立 V2 表，单位固定为 `creation_point`（创作点）与 `hd_download`（高清下载次数），
 *   两套账本各自独立余额、批次、流水、预留，绝不互相串单位。
 * - 沿用 credits.mjs 已验证的四条硬规则：台账只追加、唯一操作键幂等、可用不为负、
 *   所有改动在调用方传入的 draft 上完成（由调用方包在同一个 store.mutate 里保证原子性）。
 *
 * 金额口径（PRD R11 / 03 文档 3 节 / 用户第四节）：
 * - 点数与次数按各自整数单位；人民币金额一律用整数分（cents）。
 * - 估算成本 estimated_cost 与实际成本 actual_cost 分开记录；**缺失记 null，不填 0 冒充真实数据**，
 *   由 `normalizeCost` 校验：cost_status='unknown' 时两个金额必须为 null。
 *
 * 领域函数统一返回 `{ ok:false, code, ... }` 或 `{ ok:true, ... }`，不抛 ApiError、
 * 不依赖 errors.mjs；由 API 层用 v2Fail(code) 转成统一错误体。
 */
import { randomBytes, createHash } from 'node:crypto';

/** 两个独立账本单位，顺序稳定（W04 断言键集合）。 */
export const LEDGER_UNITS = Object.freeze(['creation_point', 'hd_download']);
export const LEDGER_UNIT_LABELS = Object.freeze({
  creation_point: '创作点',
  hd_download: '高清下载次数',
});
export const V2_LEDGER_TYPES = Object.freeze([
  'grant', 'reserve', 'capture', 'release', 'refund', 'expire',
]);

const newId = prefix => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowAt = at => new Date(at).toISOString();

export function isLedgerUnit(unit) {
  return LEDGER_UNITS.includes(unit);
}

/** 复合主键：账本按 (租户, 单位) 分账，杜绝跨单位串账。 */
const accountKey = (tenantId, unit) => `${tenantId}::${unit}`;

function ensureTables(data) {
  if (!data.v2_ledger_accounts) data.v2_ledger_accounts = {};
  if (!data.v2_ledger_lots) data.v2_ledger_lots = {};
  if (!data.v2_ledger_entries) data.v2_ledger_entries = {};
  if (!data.v2_ledger_reservations) data.v2_ledger_reservations = {};
}

function ensureAccount(data, tenantId, unit, at) {
  ensureTables(data);
  const key = accountKey(tenantId, unit);
  let account = data.v2_ledger_accounts[key];
  if (!account) {
    account = {
      key,
      tenant_id: tenantId,
      unit,
      available: 0,
      reserved: 0,
      consumed: 0,
      granted_total: 0,
      // 明确标注：这是本地模拟/测试账本，不是真实可购买权益或真实货币余额。
      testing: true,
      currency: null,
      created_at: nowAt(at),
      updated_at: nowAt(at),
    };
    data.v2_ledger_accounts[key] = account;
  }
  return account;
}

/**
 * 成本记录规范化（用户第四节「估算/实际分开、缺失成本不填零」）。
 * - cost_status='recorded'：必须提供非负整数分（可为 0，但需是真实记录值）。
 * - cost_status='unknown'（默认）：两个金额必须为 null，禁止 0/undefined 冒充真实数据。
 */
export function normalizeCost(cost) {
  const status = cost?.status ?? 'unknown';
  if (!['recorded', 'unknown'].includes(status)) return { ok: false, code: 'COST_VALUE_INVALID' };
  const check = value => value === null || (Number.isInteger(value) && value >= 0);
  const estimated = cost?.estimated_cost_cents ?? null;
  const actual = cost?.actual_cost_cents ?? null;
  if (!check(estimated) || !check(actual)) return { ok: false, code: 'COST_VALUE_INVALID' };
  if (status === 'unknown' && (estimated !== null || actual !== null)) {
    return { ok: false, code: 'COST_VALUE_INVALID', reason: '未知成本不得填数字（含 0）' };
  }
  return {
    ok: true,
    cost: {
      status,
      estimated_cost_cents: estimated,
      actual_cost_cents: actual,
      // 估算与实际分列，缺失一律 null；货币最小单位为分。
      currency: 'CNY',
      amount_unit: 'cent',
    },
  };
}

function makeLot(data, { tenantId, unit, amount, kind = 'grant', expiresAt = null, sourceId = null, at }) {
  const lot = {
    id: newId('v2lot'),
    tenant_id: tenantId,
    unit,
    kind,
    source_id: sourceId,
    total: amount,
    consumed: 0,
    reserved: 0,
    expired: 0,
    expires_at: expiresAt,
    status: 'active',
    created_at: nowAt(at),
  };
  data.v2_ledger_lots[lot.id] = lot;
  return lot;
}

/** 批次剩余可用量（不含已预留）。 */
export const lotAvailable = lot =>
  Math.max(0, lot.total - lot.consumed - lot.reserved - lot.expired);

function activeLots(data, tenantId, unit, at) {
  return Object.values(data.v2_ledger_lots ?? {})
    .filter(lot => lot.tenant_id === tenantId && lot.unit === unit)
    .filter(lot => lot.status === 'active')
    .filter(lot => !lot.expires_at || new Date(lot.expires_at).getTime() > new Date(at).getTime());
}

/** FEFO：最早到期优先，无到期日排最后；同到期日按批次创建时间。 */
function compareLots(left, right) {
  const le = left.expires_at ? new Date(left.expires_at).getTime() : Number.POSITIVE_INFINITY;
  const re = right.expires_at ? new Date(right.expires_at).getTime() : Number.POSITIVE_INFINITY;
  if (le !== re) return le - re;
  return String(left.created_at).localeCompare(String(right.created_at));
}

function allocateLots(data, tenantId, unit, amount, at) {
  const candidate = activeLots(data, tenantId, unit, at)
    .filter(lot => lotAvailable(lot) > 0)
    .sort(compareLots);
  const allocations = [];
  let remaining = amount;
  for (const lot of candidate) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lotAvailable(lot));
    lot.reserved += take;
    allocations.push({ lot_id: lot.id, planned: take, consumed: 0, released: 0 });
    remaining -= take;
  }
  return { allocations, shortfall: remaining };
}

/** 取该任务在该单位下仍有效的预留记录（FIFO），结算/释放都回到同一批批次。 */
function taskReservations(data, tenantId, unit, taskId) {
  return Object.values(data.v2_ledger_reservations ?? {})
    .filter(item => item.tenant_id === tenantId && item.unit === unit
      && item.task_id === taskId && item.status === 'reserved' && item.remaining > 0)
    .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
}

function drawAllocations(data, tenantId, unit, taskId, amount) {
  const draws = [];
  let remaining = amount;
  for (const reservation of taskReservations(data, tenantId, unit, taskId)) {
    if (remaining <= 0) break;
    for (const allocation of reservation.allocations) {
      if (remaining <= 0) break;
      const outstanding = allocation.planned - allocation.consumed - allocation.released;
      if (outstanding <= 0) continue;
      const take = Math.min(remaining, outstanding);
      const lot = data.v2_ledger_lots[allocation.lot_id];
      if (!lot || lot.reserved < take) return { draws: [], shortage: amount, inconsistent: true };
      draws.push({ lot, allocation, reservation, amount: take });
      remaining -= take;
    }
  }
  return { draws, shortage: remaining, inconsistent: false };
}

function replayCollision(data, tenantId, unit, operationKey, payload) {
  const existing = Object.values(data.v2_ledger_entries ?? {})
    .find(entry => entry.tenant_id === tenantId && entry.unit === unit
      && entry.unique_operation_key === operationKey);
  if (!existing) return null;
  const same = existing.type === payload.type && existing.amount === payload.amount
    && existing.task_id === payload.task_id && existing.item_id === payload.item_id;
  if (!same) {
    return {
      ok: false,
      code: 'LEDGER_OPERATION_KEY_CONFLICT',
      existing_type: existing.type,
      existing_amount: existing.amount,
    };
  }
  return { ok: true, replay: true, entry: { ...existing } };
}

/**
 * 记一笔额度变动。与 credits.mjs 的 appendEntry 同构，但按单位分账 + 成本记录。
 * @returns {{ok:true, entry, applied, balance} | {ok:false, code, ...}}
 */
export function appendV2Entry(data, {
  type,
  unit,
  amount,
  tenantId,
  taskId = null,
  itemId = null,
  uniqueOperationKey,
  memo = '',
  actor = 'system',
  at = new Date(),
  lot = null,
  cost = null,
}) {
  if (!isLedgerUnit(unit)) return { ok: false, code: 'LEDGER_UNIT_INVALID' };
  if (!V2_LEDGER_TYPES.includes(type)) return { ok: false, code: 'LEDGER_AMOUNT_INVALID' };
  if (!Number.isInteger(amount) || amount <= 0) return { ok: false, code: 'LEDGER_AMOUNT_INVALID' };
  if (typeof uniqueOperationKey !== 'string' || uniqueOperationKey.trim() === '') {
    return { ok: false, code: 'LEDGER_AMOUNT_INVALID', reason: '缺少唯一操作键' };
  }
  const costCheck = normalizeCost(cost);
  if (!costCheck.ok) return costCheck;

  ensureTables(data);
  const operationKey = uniqueOperationKey.trim();
  const payload = { type, amount, task_id: taskId, item_id: itemId };
  const replay = replayCollision(data, tenantId, unit, operationKey, payload);
  if (replay) {
    if (!replay.ok) return replay;
    return { ok: true, entry: replay.entry, applied: false, balance: v2BalanceOf(data, tenantId, unit) };
  }

  const account = ensureAccount(data, tenantId, unit, at);
  const delta = { available: 0, reserved: 0, consumed: 0 };
  let lotId = null;

  if (type === 'grant') {
    const created = makeLot(data, {
      tenantId, unit, amount,
      kind: lot?.kind ?? 'grant',
      expiresAt: lot?.expires_at ?? null,
      sourceId: lot?.source_id ?? null,
      at,
    });
    lotId = created.id;
    delta.available = amount;
    account.granted_total += amount;
  }

  if (type === 'reserve') {
    if (account.available < amount) {
      return {
        ok: false, code: 'INSUFFICIENT_CREDITS',
        available: account.available, required: amount, shortfall: amount - account.available, unit,
      };
    }
    const { allocations, shortfall } = allocateLots(data, tenantId, unit, amount, at);
    if (shortfall > 0 || allocations.length === 0) {
      // 失败时回滚刚分配的批次预留，保证账面不动、不产生半笔预留。
      for (const allocation of allocations) {
        const target = data.v2_ledger_lots[allocation.lot_id];
        if (target) target.reserved -= allocation.planned;
      }
      return {
        ok: false, code: 'INSUFFICIENT_CREDITS',
        available: account.available, required: amount, shortfall, unit,
      };
    }
    data.v2_ledger_reservations[operationKey] = {
      id: newId('v2res'),
      tenant_id: tenantId,
      unit,
      task_id: taskId,
      operation_key: operationKey,
      allocations,
      remaining: amount,
      status: 'reserved',
      created_at: nowAt(at),
    };
    delta.available = -amount;
    delta.reserved = amount;
  }

  if (type === 'capture' || type === 'release') {
    if (account.reserved < amount) return { ok: false, code: 'LEDGER_RESERVE_EXHAUSTED', reserved: account.reserved, requested: amount };
    const { draws, shortage, inconsistent } = drawAllocations(data, tenantId, unit, taskId, amount);
    if (inconsistent) return { ok: false, code: 'LEDGER_BALANCE_INCONSISTENT' };
    if (shortage > 0) return { ok: false, code: 'LEDGER_RESERVE_EXHAUSTED', reserved: account.reserved, requested: amount, shortage };
    for (const draw of draws) {
      draw.lot.reserved -= draw.amount;
      if (type === 'capture') {
        draw.lot.consumed += draw.amount;
        if (draw.allocation) draw.allocation.consumed += draw.amount;
      } else if (draw.allocation) {
        draw.allocation.released += draw.amount;
      }
      draw.reservation.remaining -= draw.amount;
      if (draw.reservation.remaining === 0) draw.reservation.status = type === 'capture' ? 'settled' : 'released';
    }
    delta.reserved = -amount;
    if (type === 'capture') delta.consumed = amount;
    else delta.available = amount;
  }

  if (type === 'refund') {
    if (account.consumed < amount) return { ok: false, code: 'LEDGER_RESERVE_EXHAUSTED', consumed: account.consumed, requested: amount };
    const created = makeLot(data, { tenantId, unit, amount, kind: 'refund', at });
    lotId = created.id;
    delta.consumed = -amount;
    delta.available = amount;
  }

  if (type === 'expire') {
    if (account.available < amount) return { ok: false, code: 'LEDGER_BALANCE_INCONSISTENT' };
    delta.available = -amount;
  }

  account.available += delta.available;
  account.reserved += delta.reserved;
  account.consumed += delta.consumed;
  account.updated_at = nowAt(at);
  if (account.available < 0 || account.reserved < 0 || account.consumed < 0) {
    return { ok: false, code: 'LEDGER_BALANCE_INCONSISTENT' };
  }

  const entry = {
    id: newId('v2cre'),
    tenant_id: tenantId,
    unit,
    type,
    amount,
    available_delta: delta.available,
    reserved_delta: delta.reserved,
    consumed_delta: delta.consumed,
    unique_operation_key: operationKey,
    task_id: taskId,
    item_id: itemId,
    lot_id: lotId,
    // 估算成本与实际成本分开；缺失为 null（由 normalizeCost 保证不填 0 冒充）。
    cost: costCheck.cost,
    memo,
    created_at: account.updated_at,
    created_by: actor,
  };
  data.v2_ledger_entries[entry.id] = entry;
  return { ok: true, entry: { ...entry }, applied: true, balance: v2BalanceOf(data, tenantId, unit) };
}

/** 某单位余额（含批次明细），独立于其它单位。 */
export function v2BalanceOf(data, tenantId, unit) {
  if (!isLedgerUnit(unit)) return { ok: false, code: 'LEDGER_UNIT_INVALID' };
  ensureTables(data);
  const account = ensureAccount(data, tenantId, unit, new Date());
  const lots = Object.values(data.v2_ledger_lots ?? {})
    .filter(lot => lot.tenant_id === tenantId && lot.unit === unit)
    .sort(compareLots)
    .map(lot => ({
      lot_id: lot.id,
      kind: lot.kind,
      total: lot.total,
      available: lotAvailable(lot),
      reserved: lot.reserved,
      consumed: lot.consumed,
      expired: lot.expired,
      expires_at: lot.expires_at,
      status: lot.status,
      source_id: lot.source_id,
    }));
  return {
    ok: true,
    tenant_id: tenantId,
    unit,
    unit_label: LEDGER_UNIT_LABELS[unit],
    available: account.available,
    reserved: account.reserved,
    consumed: account.consumed,
    granted_total: account.granted_total,
    testing: account.testing,
    lots,
    consumption_priority: 'earliest_expiry_first',
  };
}

/** 全部单位余额视图（分账，不合并求和）。 */
export function v2AllBalances(data, tenantId) {
  const balances = {};
  for (const unit of LEDGER_UNITS) balances[unit] = v2BalanceOf(data, tenantId, unit);
  return { ok: true, tenant_id: tenantId, units: LEDGER_UNITS, balances };
}

export function v2LedgerEntries(data, tenantId, { unit = null, limit = 100 } = {}) {
  if (unit !== null && !isLedgerUnit(unit)) return { ok: false, code: 'LEDGER_UNIT_INVALID' };
  const rows = Object.values(data.v2_ledger_entries ?? {})
    .filter(entry => entry.tenant_id === tenantId && (unit === null || entry.unit === unit))
    .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id))
    .slice(0, limit)
    .map(entry => ({ ...entry }));
  return { ok: true, entries: rows, count: rows.length };
}

/** 该任务在该单位下的活动预留总量（供幂等提交/释放核对）。 */
export function v2ReservedForTask(data, tenantId, unit, taskId) {
  return Object.values(data.v2_ledger_reservations ?? {})
    .filter(item => item.tenant_id === tenantId && item.unit === unit
      && item.task_id === taskId && item.status === 'reserved')
    .reduce((sum, item) => sum + item.remaining, 0);
}

/** 稳定输入摘要（报价与幂等指纹共用；JSON 键顺序由调用方规范化后传入）。 */
export function stableHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
