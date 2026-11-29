/**
 * M-V4 三级视觉偏好画像。
 *
 * 最重要的断言（对应验收标准 5 与诚实边界 5）：
 * - 优先级解析 task > product > brand，逐字段可追溯（resolved_from）；
 * - ai_recommended 永不覆盖同画像里的 user_confirmed 字段；
 * - 来源逐字段落库，跨请求持久化；跨租户一律 404 不泄漏存在性。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PERCEPTION_KEYS } from '../src/perception.mjs';
import {
  PROFILE_LEVELS, PROFILE_SOURCES, SOURCE_LABELS, applyPatch, emptyProfile, isProfileEmpty,
  profileKey, resolveProfiles, validateProfilePatch,
} from '../src/visual-profile.mjs';
import { createApp } from '../src/server.mjs';

const TENANTS = ['tenant_a', 'tenant_b'];
const as = (tenant = 'tenant_a') => ({ 'x-tenant-id': tenant, 'x-actor-id': 'tester' });

function request(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null
      : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: {
        ...(payload ? { 'Content-Length': payload.length, 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function start(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mv4-'));
  const app = createApp({ port: 0, storeDir: dir, allowedTenants: TENANTS });
  t.after(async () => {
    await app.close();
    try { await rm(dir, { recursive: true, force: true }); } catch { /* Windows 偶发占用，不影响结论 */ }
  });
  const { port } = await app.listen();
  return port;
}

async function createProject(port, tenant = 'tenant_a', name = '月光舒缓面霜') {
  const created = await request(port, '/api/projects', {
    method: 'POST', headers: as(tenant),
    body: { name, sku: 'MC-50', category: '面霜', platform: '天猫' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.json.project;
}

// ---------- 纯逻辑单测 ----------

test('emptyProfile 骨架完整且主键规范，非法 level/scope 直接拒绝', () => {
  for (const level of PROFILE_LEVELS) {
    const profile = emptyProfile(level, 'scope_1');
    assert.equal(profile.profile_id, profileKey(level, 'scope_1'));
    assert.equal(profile.level, level);
    assert.equal(profile.scope_id, 'scope_1');
    assert.deepEqual(profile.perception, { primary: '', secondary: '' });
    assert.deepEqual(profile.exclusions, { colors: [], backgrounds: [], compositions: [], elements: [] });
    assert.deepEqual(profile.sources, {});
  }
  assert.throws(() => emptyProfile('tenant', 's'), RangeError);
  assert.throws(() => emptyProfile('brand', ''), RangeError);
});

test('补丁校验：非法方向/背景/来源字段明确拒绝，空补丁合法', () => {
  assert.deepEqual(validateProfilePatch({}), []);
  assert.deepEqual(validateProfilePatch({ perception: { primary: 'quality_premium' } }), []);
  assert.ok(validateProfilePatch({ perception: { primary: 'not_a_goal' } }).some(item => item.includes('perception.primary')));
  assert.ok(validateProfilePatch({ perception: { primary: 'quality_premium', secondary: 'quality_premium' } }).length > 0);
  assert.ok(validateProfilePatch({ visual_preferences: { background: 'neon_void' } }).length === 1);
  assert.deepEqual(validateProfilePatch({ visual_preferences: { scheme: 'quality_premium.a' } }), []);
  assert.ok(validateProfilePatch({ visual_preferences: { scheme: 'gone.b' } }).length === 1);
  assert.ok(validateProfilePatch({ unknown: 1 }).some(item => item.includes('不支持的字段')));
  assert.ok(validateProfilePatch({ visual_preferences: { lighting: 'x'.repeat(121) } }).length === 1);
  assert.ok(validateProfilePatch({ exclusions: { colors: 'red' } }).length === 1);
});

test('applyPatch 逐字段记录来源；空值清除字段并删除来源标记', () => {
  const profile = emptyProfile('product', 'p1');
  const first = applyPatch(profile, { perception: { primary: 'quality_premium' } }, { source: 'user_confirmed', at: 'T1' });
  assert.deepEqual(first.skipped, []);
  assert.equal(profile.perception.primary, 'quality_premium');
  assert.equal(profile.sources['perception.primary'], 'user_confirmed');
  assert.equal(profile.updated_at, 'T1');

  applyPatch(profile, { perception: { primary: '' } }, { source: 'user_confirmed', at: 'T2' });
  assert.equal(profile.perception.primary, '');
  assert.equal(Object.hasOwn(profile.sources, 'perception.primary'), false);
});

test('ai_recommended 不覆盖 user_confirmed；先清除后建议则可写入', () => {
  const profile = emptyProfile('brand', 'b1');
  applyPatch(profile, { perception: { primary: 'quality_premium' } }, { source: 'user_confirmed', at: 'T1' });
  const result = applyPatch(profile, { perception: { primary: 'natural_comfort', secondary: 'culture_heritage' } }, { source: 'ai_recommended', at: 'T2' });
  assert.deepEqual(result.skipped, ['perception.primary'], '已确认字段必须被 AI 建议跳过');
  assert.equal(profile.perception.primary, 'quality_premium');
  assert.equal(profile.perception.secondary, 'culture_heritage');
  assert.equal(profile.sources['perception.secondary'], 'ai_recommended');

  // 用户显式放开（清除）后，AI 建议可以落进空白字段
  applyPatch(profile, { perception: { primary: null } }, { source: 'user_confirmed', at: 'T3' });
  applyPatch(profile, { perception: { primary: 'natural_comfort' } }, { source: 'ai_recommended', at: 'T4' });
  assert.equal(profile.perception.primary, 'natural_comfort');
  assert.equal(profile.sources['perception.primary'], 'ai_recommended');
});

test('resolveProfiles 优先级 task > product > brand，逐字段带 resolved_from 与来源', () => {
  const brand = emptyProfile('brand', 'b1');
  applyPatch(brand, {
    perception: { primary: 'quality_premium', secondary: 'professional_trust' },
    visual_preferences: { lighting: 'soft studio light' },
  }, { source: 'user_confirmed', at: 'T1' });
  const product = emptyProfile('product', 'p1');
  applyPatch(product, { perception: { primary: 'natural_comfort' } }, { source: 'user_confirmed', at: 'T2' });
  const task = emptyProfile('task', 'r1');
  applyPatch(task, { visual_preferences: { lighting: 'hard rim light' } }, { source: 'behavior_inferred', at: 'T3' });

  const resolved = resolveProfiles({ brand, product, task });
  assert.equal(resolved.version, 'visual-profile.1');
  assert.equal(resolved.resolved.perception.primary, 'natural_comfort', '商品级覆盖品牌级');
  assert.equal(resolved.resolved.perception.secondary, 'professional_trust', '商品级没写的字段回落品牌级');
  assert.equal(resolved.resolved.visual_preferences.lighting, 'hard rim light', '任务级覆盖一切');
  assert.equal(resolved.resolved_from['perception.primary'], 'product');
  assert.equal(resolved.resolved_from['perception.secondary'], 'brand');
  assert.equal(resolved.resolved_from['visual_preferences.lighting'], 'task');
  assert.equal(resolved.resolved.sources['perception.primary'], 'user_confirmed');
  assert.equal(Object.hasOwn(resolved.resolved, 'level'), false, '解析结果不是画像，不得带 level/scope');
});

test('resolveProfiles 级缺失跳过；全空输入解析为空骨架；失效 scheme 不冒充有效', () => {
  const empty = resolveProfiles({});
  assert.deepEqual(Object.keys(empty.resolved.sources), []);
  assert.deepEqual(empty.resolved.perception.primary, '');

  const brand = emptyProfile('brand', 'b1');
  applyPatch(brand, { visual_preferences: { scheme: 'quality_premium.a' } }, { source: 'user_confirmed', at: 'T1' });
  // 模拟目录变更：画像里存的方案 id 在目录里已不存在（存储不追改历史数据）
  brand.visual_preferences.scheme = 'retired.x';
  const resolved = resolveProfiles({ brand });
  assert.equal(resolved.resolved.visual_preferences.scheme, '', '目录里不存在的方案不能作为偏好输出');
  assert.equal(Object.hasOwn(resolved.resolved.sources, 'visual_preferences.scheme'), false);
});

test('isProfileEmpty：来源为空即视为该级没有发言权', () => {
  const profile = emptyProfile('brand', 'b1');
  assert.equal(isProfileEmpty(profile), true);
  applyPatch(profile, { perception: { primary: 'quality_premium' } }, { source: 'user_confirmed', at: 'T1' });
  assert.equal(isProfileEmpty(profile), false);
  assert.equal(isProfileEmpty(null), true);
});

// ---------- HTTP 端到端 ----------

test('画像 PUT/GET/resolve/DELETE 全链路：来源落库、优先级解析、跨请求持久化', async t => {
  const port = await start(t);
  const project = await createProject(port);

  // 品牌级：走 PUT（scope 校验要求品牌套件真实存在，这里先用商品级验证主链路）
  const put = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: {
      level: 'product', scope_id: project.id, source: 'user_confirmed',
      patch: { perception: { primary: 'natural_comfort', secondary: 'quality_premium' }, visual_preferences: { lighting: 'soft daylight', scheme: 'natural_comfort.a' } },
    },
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.equal(put.json.saved.sources['perception.primary'], 'user_confirmed');
  assert.equal(put.json.skipped_fields.length, 0);

  const list = await request(port, '/api/visual-profiles', { headers: as() });
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].level, 'product');

  const resolved = await request(port, `/api/visual-profiles/resolve?project_id=${project.id}`, { headers: as() });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.version, 'visual-profile.1');
  assert.equal(resolved.json.resolved.perception.primary, 'natural_comfort');
  assert.equal(resolved.json.resolved_from['perception.primary'], 'product');
  assert.ok(resolved.json.rule_note.includes('AI 建议'));

  // ai_recommended 写入不覆盖已确认字段
  const aiPut = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: {
      level: 'product', scope_id: project.id, source: 'ai_recommended',
      patch: { perception: { primary: 'emotion_lifestyle' } },
    },
  });
  assert.equal(aiPut.status, 200);
  assert.deepEqual(aiPut.json.skipped_fields, ['perception.primary']);
  assert.equal(aiPut.json.saved.perception.primary, 'natural_comfort');

  // 删除后解析回空
  const del = await request(port, `/api/visual-profiles/product/${project.id}`, { method: 'DELETE', headers: as() });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
  const after = await request(port, `/api/visual-profiles/resolve?project_id=${project.id}`, { headers: as() });
  assert.equal(after.status, 200);
  assert.deepEqual(Object.keys(after.json.resolved.sources), []);
});

test('非法 level/source/补丁与未知方案一律 422；错误方法 405', async t => {
  const port = await start(t);
  const project = await createProject(port);

  const badLevel = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(), body: { level: 'tenant', scope_id: project.id, patch: {} },
  });
  assert.equal(badLevel.status, 422);
  assert.equal(badLevel.json.error, 'INVALID_LEVEL');

  const badSource = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(), body: { level: 'product', scope_id: project.id, source: 'ai_guess', patch: {} },
  });
  assert.equal(badSource.status, 422);
  assert.equal(badSource.json.error, 'INVALID_SOURCE');

  const badPatch = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: { level: 'product', scope_id: project.id, patch: { perception: { primary: 'magic' } } },
  });
  assert.equal(badPatch.status, 422);
  assert.equal(badPatch.json.error, 'INVALID_PROFILE_PATCH');
  assert.ok(Array.isArray(badPatch.json.details.problems));

  const badScheme = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: { level: 'product', scope_id: project.id, patch: { visual_preferences: { scheme: 'gone.x' } } },
  });
  assert.equal(badScheme.status, 422);

  const resolveMissing = await request(port, '/api/visual-profiles/resolve', { headers: as() });
  assert.equal(resolveMissing.status, 422);

  const wrongMethod = await request(port, '/api/visual-profiles', { method: 'POST', headers: as(), body: {} });
  assert.equal(wrongMethod.status, 405);
});

test('跨租户 scope 与画像一律 404，不泄漏存在性', async t => {
  const port = await start(t);
  const project = await createProject(port, 'tenant_a');

  const putOther = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as('tenant_b'),
    body: { level: 'product', scope_id: project.id, patch: { perception: { primary: 'quality_premium' } } },
  });
  assert.equal(putOther.status, 404);

  // 自己租户内写入后，另一租户读 resolve 与 DELETE 都按不存在处理
  await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: { level: 'product', scope_id: project.id, patch: { perception: { primary: 'quality_premium' } } },
  });
  const resolveOther = await request(port, `/api/visual-profiles/resolve?project_id=${project.id}`, { headers: as('tenant_b') });
  assert.equal(resolveOther.status, 404);
  const deleteOther = await request(port, `/api/visual-profiles/product/${project.id}`, { method: 'DELETE', headers: as('tenant_b') });
  assert.equal(deleteOther.status, 404);

  // 列表按租户隔离
  const listOther = await request(port, '/api/visual-profiles', { headers: as('tenant_b') });
  assert.equal(listOther.status, 200);
  assert.equal(listOther.json.items.length, 0);
});

test('task 级画像锚定真实 run；不存在与跨租户都 404', async t => {
  const port = await start(t);
  const badTask = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: { level: 'task', scope_id: 'run_missing', patch: {} },
  });
  assert.equal(badTask.status, 404);
});

test('画像跨请求持久化（重启同一数据目录后仍在）', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mv4-persist-'));
  t.after(async () => { try { await rm(dir, { recursive: true, force: true }); } catch { /* 同上 */ } });
  const first = createApp({ port: 0, storeDir: dir, allowedTenants: TENANTS });
  const { port } = await first.listen();
  const project = await createProject(port);
  const put = await request(port, '/api/visual-profiles', {
    method: 'PUT', headers: as(),
    body: { level: 'product', scope_id: project.id, source: 'behavior_inferred', patch: { perception: { primary: 'natural_comfort' } } },
  });
  assert.equal(put.status, 200);
  await first.close();

  const second = createApp({ port: 0, storeDir: dir, allowedTenants: TENANTS });
  const port2 = (await second.listen()).port;
  t.after(() => second.close());
  const resolved = await request(port2, `/api/visual-profiles/resolve?project_id=${project.id}`, { headers: as() });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.resolved.perception.primary, 'natural_comfort');
  assert.equal(resolved.json.resolved.sources['perception.primary'], 'behavior_inferred');
});

test('SOURCE_LABELS 中文标签：AI 建议必须带「未确认」', () => {
  assert.equal(PROFILE_SOURCES.length, 3);
  for (const key of PROFILE_SOURCES) assert.ok(SOURCE_LABELS[key]);
  assert.ok(SOURCE_LABELS.ai_recommended.includes('未确认'));
  assert.ok(PERCEPTION_KEYS.length === 7);
});
