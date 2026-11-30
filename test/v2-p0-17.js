/**
 * V2.0 W17 / P0-10 切片验收：转让历史「append-only 只读时间线」（W14-R2 / W15-R3 子切片）。
 *
 * 性质：确定性领域/结构测试 + 本地 HTTP 集成（临时数据目录、沙盒口径，
 * 不产生真实费用、不触碰生产数据）。浏览器渲染与键盘可达性由仓库外真实 Chrome 走查补证，
 * 不把本文件的通过当成界面验收通过。
 *
 * 与 test/r01.js–r12.js 的区别：那些是 V1.0 编号，与本文件 R 编号同名不同义。
 * W12 / W16 无测试文件，编号 12 / 16 空缺不补造；本文件按工作包号取 17。
 *
 * 范围（用户确认的 W17 起点边界）：复用 owner_transfers.history 与既有 GET 端点，
 * 在 W15 成员页做 append-only 只读时间线；不新增表/端点/错误码/V2_OPERATIONS、
 * 不改写 legacy、不碰生产数据；不含通知、批量、支付待核实明细、多店主语义。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createApp, STATIC_FILES } from '../src/server.mjs';
import { continuityContract } from '../src/v2/continuity.mjs';
import { ERROR_CATALOG, IDENTITY_ERROR_CATALOG } from '../src/v2/error-contract.mjs';
import { makeOwnerTransfer, ownerTransferView } from '../src/v2/identity.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ---------- C1：领域视图白名单只读 history ----------

test('W17 领域 C1：ownerTransferView 只透出 event/at/by 三键，不泄漏任何其它字段与凭证', () => {
  const at = new Date('2026-11-30T18:00:00.000Z');
  const { record, token } = makeOwnerTransfer({
    tenantId: 'tnt_w17', fromAccount: 'acc_owner', toAccount: 'acc_b', at, ttlMs: 60_000,
  });
  // 模拟一条既有 append-only 链：created → accepted，并人为塞入额外字段验证白名单。
  record.history.push({
    event: 'accepted', at: '2026-11-30T18:01:00.000Z', by: 'acc_b',
    token_hash: record.token_hash, token, secret_note: 'must-not-leak',
  });
  const view = ownerTransferView(record, at);

  assert.equal(view.history.length, 2, '时间线两条事件');
  assert.deepEqual(view.history.map(h => h.event), ['created', 'accepted']);
  assert.deepEqual(Object.keys(view.history[0]).sort(), ['at', 'by', 'event']);
  assert.deepEqual(Object.keys(view.history[1]).sort(), ['at', 'by', 'event']);
  assert.equal(view.history[0].by, 'acc_owner');
  assert.equal(view.history[1].by, 'acc_b');
  assert.equal(view.history[1].at, '2026-11-30T18:01:00.000Z');
  // 白名单：额外字段（含 token_hash / 明文 token / 任意 note）一律不外泄。
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes('token_hash'), false);
  assert.equal(serialized.includes(token), false, '明文凭证绝不出现在视图');
  assert.equal(serialized.includes('secret_note'), false, '白名单之外的字段不外泄');
  assert.equal(serialized.includes('must-not-leak'), false);
  assert.equal(Object.hasOwn(view, 'token_hash'), false);
  assert.equal(Object.hasOwn(view, 'token'), false);

  // 未知 event 原样透出，不编造标签、不丢弃事件。
  record.history.push({ event: 'future_kind', at: '2026-11-30T18:02:00.000Z', by: 'acc_c' });
  const view2 = ownerTransferView(record, at);
  assert.equal(view2.history.length, 3);
  assert.equal(view2.history[2].event, 'future_kind');

  // 无 history / 非数组：返回空数组，不虚构事件、不抛错。
  const bare = ownerTransferView({ ...record, history: undefined }, at);
  assert.deepEqual(bare.history, []);
  const malformed = ownerTransferView({ ...record, history: 'not-an-array' }, at);
  assert.deepEqual(malformed.history, []);
});

// ---------- C3 / C4 / C5：页面结构、只读、契约 ----------

test('W17 结构 C3/C4：时间线容器与渲染函数齐全；只读、不虚构、失败态分离；R12 契约不变', async () => {
  const html = await readFile(path.join(ROOT, 'frontend', 'v2.html'), 'utf8');
  const script = await readFile(path.join(ROOT, 'frontend', 'v2-members.js'), 'utf8');
  const css = await readFile(path.join(ROOT, 'frontend', 'v2-console.css'), 'utf8');

  // 新增容器：状态栏 + 有序列表（时间线语义）+ 只读说明 + aria-live。
  assert.ok(html.includes('id="mem-transfer-timeline-out"'), '缺少时间线状态栏');
  assert.ok(html.includes('<ol id="mem-transfer-timeline" class="timeline" aria-live="polite">'), '缺少 append-only 时间线 ol');
  assert.ok(html.includes('转让历史（append-only，只读）'), '缺少只读标题');
  assert.ok(html.includes('页面不新增、不修改、不删除任何事件'), '缺少只读说明');
  assert.ok(html.includes('不提供编辑、批量、通知或支付明细操作'), '缺少边界说明');
  assert.ok(html.includes('转让历史为 append-only 只读视图（W17）'), 'honest-note 未反映 W17');

  // 只读：从「转让历史」标题到紧随其后的第一个表单 field 之前，是纯只读区；
  // 不得含任何按钮 / 输入框 / data-action 控件（后续「接受/拒绝」表单不属于此区）。
  const start = html.indexOf('<h4 class="subhead">转让历史');
  const end = html.indexOf('<div class="field">', start);
  assert.ok(start > 0 && end > start, 'HTML 切片定位失败');
  const segment = html.slice(start, end);
  assert.ok(segment.includes('<ol id="mem-transfer-timeline"'), '切片须含时间线容器');
  assert.equal((segment.match(/<button\b/g) ?? []).length, 0, '时间线只读，不得有按钮');
  assert.equal((segment.match(/<input\b/g) ?? []).length, 0, '时间线只读，不得有输入框');
  assert.equal((segment.match(/data-action/g) ?? []).length, 0, '时间线不得挂可写操作');

  // 渲染实现：函数名齐全；确有 list.append(li)（防止首轮漏 append 的实现缺陷回归）；
  // 按 at 排序、复用 state.transfers、失败走 R10 统一错误体。
  for (const fn of ['collectTransferEvents', 'renderTransferTimeline', 'renderTransferTimelineFailure']) {
    assert.ok(script.includes(`function ${fn}(`), `缺少渲染函数 ${fn}`);
  }
  assert.ok(script.includes('list.append(li)'), '事件必须真正加入时间线 DOM，不能只构造不挂载');
  assert.ok(script.includes('events.sort((a, b) => String(a.at).localeCompare(String(b.at)))'), '按 at 升序');
  assert.ok(script.includes('Array.isArray(transfer.history)'), '只读读取服务端 history，不本地推算');
  assert.ok(script.includes('renderTransferTimelineFailure(error)'), '失败态单独渲染');
  assert.ok(script.includes('renderError(out, error,'), '失败按 R10 统一错误体');
  assert.ok(script.includes('读取失败（不等于无历史'), '失败不得显示成无历史');
  assert.ok(/共 \$\{totalTransfers\}/.test(script), '状态栏给出具体数字');

  // W15 既有安全约束不退化：不写持久存储、不拼 innerHTML、不新增前端文件。
  assert.equal(/localStorage\s*[.[]/.test(script), false);
  assert.equal(/sessionStorage\s*[.[]/.test(script), false);
  assert.equal(script.includes('innerHTML'), false);
  assert.ok(STATIC_FILES.includes('v2-members.js'), '既有静态文件登记不变');
  assert.equal(STATIC_FILES.includes('v2-timeline.js'), false, 'W17 不新增前端文件');
  assert.ok(css.includes('ol.timeline'), 'CSS 补时间线排版');

  // 契约层：R12 仍 8 页、members_billing 仍 implemented、P1 延期页与出口不变。
  const contract = continuityContract();
  assert.equal(contract.pages.length, 8);
  assert.equal(contract.pages.find(page => page.id === 'members_billing').status, 'implemented');
  const deferred = contract.pages.filter(page => page.status === 'deferred');
  assert.equal(deferred.length, 1);
  assert.equal(deferred[0].id, 'content_editor');
  assert.equal(contract.p0_exit_reachable, false, 'P0 出口仍不可达');

  // 零新增错误码 / 十三码键集合不变。
  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'ERROR_CATALOG R10 十三码不动');
  assert.equal(Object.hasOwn(IDENTITY_ERROR_CATALOG, 'TRANSFER_ALREADY_PENDING'), true, '沿用 W14 已登记码');
  assert.equal(Object.hasOwn(ERROR_CATALOG, 'TRANSFER_ALREADY_PENDING'), false, 'W14 码不混入 R10 主表');
});

// ---------- HTTP 集成夹具（沿用 W14 范式，独立临时目录） ----------

function request(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: {
        ...(payload ? { 'Content-Length': payload.length, 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: (() => {
        try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
      })() }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function cookieOf(response) {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const value = list.find(item => item.startsWith('qtb_session=')) ?? '';
  const match = /qtb_session=([^;]*)/.exec(value);
  return match ? match[1] : '';
}

async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w17-'));
  const app = createApp({ port: 0, storeDir: dir, demoMode: false });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, dir };
}

async function register(port, { email, tenantName, password = 'correct horse battery' }) {
  const res = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { email, password, display_name: email.split('@')[0], tenant_name: tenantName },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return { token: cookieOf(res), csrf: res.json.csrf_token, account: res.json.account, tenant: res.json.tenant };
}

const auth = (session, extra = {}) => ({
  Cookie: `qtb_session=${session.token}`,
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

async function shopSession(port, label) {
  const session = await register(port, { email: `${label}@example.test`, tenantName: `${label} 空间` });
  const upgraded = await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(session), body: { confirm: true },
  });
  assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
  assert.equal(upgraded.json.workspace_type, 'shop');
  return session;
}

async function addMember(port, owner, account, role) {
  const res = await request(port, '/api/v2/members', {
    method: 'POST', headers: auth(owner), body: { account_id: account.id, role },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
}

const startTransfer = (port, owner, targetId, extra = {}) => request(port, '/api/v2/workspace/owner-transfer', {
  method: 'POST', headers: auth(owner), body: { target_account_id: targetId, ...extra },
});

const decideTransfer = (port, session, transferId, action, token) => request(port,
  `/api/v2/workspace/owner-transfer/${transferId}/${action}`, {
    method: 'POST', headers: auth(session), body: { token },
  });

const revokeTransfer = (port, session, transferId) => request(port,
  `/api/v2/workspace/owner-transfer/${transferId}/revoke`, {
    method: 'POST', headers: auth(session), body: {},
  });

/** 逐项比对视图 history 与落盘 data.json 的 owner_transfers[id].history（不恒真）。 */
function assertHistoryMatchesDisk(label, viewHistory, diskHistory) {
  assert.ok(Array.isArray(viewHistory), `${label}: 视图 history 必须是数组`);
  assert.equal(viewHistory.length, diskHistory.length, `${label}: 事件条数须与落盘一致`);
  for (let i = 0; i < diskHistory.length; i += 1) {
    assert.deepEqual(viewHistory[i], {
      event: diskHistory[i].event, at: diskHistory[i].at, by: diskHistory[i].by,
    }, `${label}: 第 ${i + 1} 条事件逐项一致（仅白名单三键）`);
  }
}

// ---------- C2：GET 端点返回真实 history，全链与落盘逐项比对 ----------

test('W17 HTTP C2：created→rejected/revoked/accepted 全链 history 经既有 GET 端点返回并与落盘逐项一致', async t => {
  const { port, dir } = await running(t);
  const owner = await shopSession(port, 'w17-chain-owner');
  const b = await register(port, { email: 'w17-chain-b@example.test', tenantName: 'B' });
  const c = await register(port, { email: 'w17-chain-c@example.test', tenantName: 'C' });
  await addMember(port, owner, b.account, 'admin');
  await addMember(port, owner, c.account, 'editor');

  // 业务顺序：同一空间仅一个 pending；accepted 后原店主降 admin、B 升店主 → 必须放最后。
  // ① rejected 链：created → rejected（目标 B 本人拒绝；owner 仍是店主）
  const s1 = await startTransfer(port, owner, b.account.id);
  assert.equal(s1.status, 201, JSON.stringify(s1.json));
  const t1 = s1.json.transfer.id;
  assert.deepEqual(s1.json.transfer.history.map(h => h.event), ['created'], '创建响应也带 created');
  const r1 = await decideTransfer(port, b, t1, 'reject', s1.json.token);
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.deepEqual(r1.json.transfer.history.map(h => h.event), ['created', 'rejected']);

  // ② revoked 链：created → revoked（店主本人撤销）
  const s2 = await startTransfer(port, owner, c.account.id);
  assert.equal(s2.status, 201, JSON.stringify(s2.json));
  const t2 = s2.json.transfer.id;
  const v2 = await revokeTransfer(port, owner, t2);
  assert.equal(v2.status, 200, JSON.stringify(v2.json));
  assert.deepEqual(v2.json.transfer.history.map(h => h.event), ['created', 'revoked']);

  // 接受前：owner 仍是店主，既有 GET 端点返回 2 条转让、各 2 条事件（具体数字）。
  const mid = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(owner) });
  assert.equal(mid.status, 200, JSON.stringify(mid.json));
  assert.equal(mid.json.transfers.length, 2, '接受前两条转让');
  assert.deepEqual(mid.json.transfers.map(row => row.history.length).sort(), [2, 2]);

  // ③ accepted 链：created → accepted（放最后；此后 owner 降 admin、B 升店主）
  const s3 = await startTransfer(port, owner, b.account.id);
  assert.equal(s3.status, 201, JSON.stringify(s3.json));
  const t3 = s3.json.transfer.id;
  const a3 = await decideTransfer(port, b, t3, 'accept', s3.json.token);
  assert.equal(a3.status, 200, JSON.stringify(a3.json));
  assert.deepEqual(a3.json.transfer.history.map(h => h.event), ['created', 'accepted']);
  assert.equal(a3.json.owner_count, 1, 'W14 不变量：仍恰一名店主');

  // 权限不变量：接受后原店主降为 admin，不能再读店主专属列表（视图补字段不放宽权限）。
  const demoted = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(owner) });
  assert.equal(demoted.status, 403, '原店主降级后读列表 403');
  assert.equal(demoted.json.details.operation, 'manage_admins_transfer');

  // 最终 GET 用「接受后的新店主 B」带 x-tenant-id 切到店铺空间读；
  // 这同时验证：店主转让完成后，新店主仍能看到完整 append-only 历史。
  const bHeaders = auth(b, { 'x-tenant-id': owner.tenant.id });
  const list = await request(port, '/api/v2/workspace/owner-transfer', { headers: bHeaders });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.transfers.length, 3, '三条转让记录全部可见');
  const expectedEvents = { [t1]: 2, [t2]: 2, [t3]: 2 };
  const totalEvents = Object.values(expectedEvents).reduce((sum, n) => sum + n, 0);
  assert.equal(totalEvents, 6, '三条链共 6 条 append-only 事件（具体数字）');
  let observedEvents = 0;
  for (const row of list.json.transfers) {
    assert.ok(expectedEvents[row.id] != null, `列表出现未知转让 ${row.id}`);
    assert.equal(row.history.length, expectedEvents[row.id], `${row.id} 事件条数`);
    observedEvents += row.history.length;
  }
  assert.equal(observedEvents, totalEvents, '视图事件总数 = 落盘事件总数');

  // 与落盘 data.json 逐项比对（视图白名单三键 == 落盘三键）；同时确认不泄漏凭证。
  const rawText = await readFile(path.join(dir, 'data.json'), 'utf8');
  const raw = JSON.parse(rawText);
  assert.equal(raw.schema_version, 1, '不 bump schema_version');
  for (const row of list.json.transfers) {
    assertHistoryMatchesDisk(row.id, row.history, raw.owner_transfers[row.id].history);
  }
  assert.deepEqual(
    Object.values(raw.owner_transfers).map(rec => rec.history.map(h => h.event)).sort(),
    [['created', 'accepted'], ['created', 'rejected'], ['created', 'revoked']].sort(),
    '落盘三条链事件序列具体比对',
  );
  const listSerialized = JSON.stringify(list.json);
  assert.equal(listSerialized.includes('token_hash'), false, '列表不回显凭证哈希');
  for (const token of [s1.json.token, s2.json.token, s3.json.token]) {
    assert.equal(listSerialized.includes(token), false, '列表不回显任何明文凭证');
    assert.equal(rawText.includes(token), false, '明文凭证不落盘');
  }
  // 落盘哈希仍是 sha256(token)，与 W14 语义一致。
  assert.equal(raw.owner_transfers[t2].token_hash, createHash('sha256').update(s2.json.token).digest('hex'));

  // pending（仅 created）单独验证：新建独立空间起一条未终结转让。
  const pOwner = await shopSession(port, 'w17-pending-owner');
  const pB = await register(port, { email: 'w17-pending-b@example.test', tenantName: 'PB' });
  await addMember(port, pOwner, pB.account, 'admin');
  const p = await startTransfer(port, pOwner, pB.account.id);
  assert.equal(p.status, 201, JSON.stringify(p.json));
  const pList = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(pOwner) });
  assert.equal(pList.status, 200, JSON.stringify(pList.json));
  const pRow = pList.json.transfers.find(row => row.id === p.json.transfer.id);
  assert.ok(pRow, 'pending 转让可见');
  assert.deepEqual(pRow.history.map(h => h.event), ['created'], 'pending 链只有 created，不虚构后续事件');
  assert.equal(pRow.history[0].by, pOwner.account.id, 'created 事件操作者是发起店主');
});

test('W17 HTTP C2：跨租户 0 条、匿名 401、非店主 403；视图不因新增 history 放宽权限', async t => {
  const { port } = await running(t);
  const owner = await shopSession(port, 'w17-acl-owner');
  const b = await register(port, { email: 'w17-acl-b@example.test', tenantName: 'B' });
  const outsider = await shopSession(port, 'w17-acl-other');
  await addMember(port, owner, b.account, 'admin');
  const started = await startTransfer(port, owner, b.account.id);
  assert.equal(started.status, 201, JSON.stringify(started.json));
  const transferId = started.json.transfer.id;

  const anon = await request(port, '/api/v2/workspace/owner-transfer');
  assert.equal(anon.status, 401, '匿名读列表 401');
  const bList = await request(port, '/api/v2/workspace/owner-transfer', {
    headers: auth(b, { 'x-tenant-id': owner.tenant.id }),
  });
  assert.equal(bList.status, 403, '管理员读列表 403');
  assert.equal(bList.json.details.operation, 'manage_admins_transfer', '仍沿用既有写裁决操作');
  const cross = await request(port, '/api/v2/workspace/owner-transfer', { headers: auth(outsider) });
  assert.equal(cross.status, 200);
  assert.equal(cross.json.transfers.length, 0, '跨租户不可见');
  assert.equal(JSON.stringify(cross.json).includes(transferId), false, '跨租户不泄漏转让 ID');
  const crossRevoke = await revokeTransfer(port, outsider, transferId);
  assert.equal(crossRevoke.status, 404, '跨租户撤销按不存在处理');
  assert.equal(crossRevoke.json.error, 'TRANSFER_NOT_FOUND');
});
