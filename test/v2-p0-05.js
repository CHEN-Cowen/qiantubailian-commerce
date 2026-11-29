/**
 * V2.0 W05 验收：素材来源约束（PRD R05 / C05 / C06；04 文档 P0-03、T08；补 T03/T04 负例）。
 *
 * 性质：确定性领域规则测试 + 本地 HTTP 集成（临时数据目录、session 模式真实账户、
 * 真实 PNG 文件头、可注入 clock、模拟额度、无真实费用、不触碰生产数据）。
 * 真实模型 / OCR / 支付 / 生产迁移 / 浏览器走查 / 多进程事务边界均未验证。
 * 与 test/r01.js–r12.js 等 V1.0 商业化编号同名不同义，不得按文件名判定需求已实现。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import {
  ERROR_CATALOG, ASSET_ERROR_CATALOG, lookupErrorCode,
} from '../src/v2/error-contract.mjs';
import {
  SOURCE_TYPES, SOURCE_TYPE_LABELS, ASSET_ROLES, ASSET_ROLE_LABELS,
  UPLOAD_STATES, REFERENCEABLE_STATE, FACT_SOURCE_TYPE, MERCHANT_ORIGIN, AI_ORIGIN,
  ASSET_TABLES, V2_ASSET_LIMITS,
  validateAssetInput, createSourceAsset, beginAssetUpload, completeAssetUpload,
  failAssetUpload, replaceAssetVersion, assertReferenceable, assertFactEvidence,
  recordDependency, recordAiReference, archiveAsset,
  getAsset, getVersion, listAssets, listVersions, listDependencies, listAiReferences,
  assetContentRef, presentAsset,
} from '../src/v2/source-assets.mjs';

// ---------------- 领域规则 ----------------

const D = () => ({
  v2_source_assets: {}, v2_asset_versions: {}, v2_asset_dependencies: {}, v2_ai_references: {},
});
const T0 = new Date('2026-11-29T03:00:00.000Z');
const F1 = { sha256: 'a'.repeat(64), mime: 'image/png', ext: 'png', size_bytes: 1234, width: 1200, height: 1200 };
const F2 = { sha256: 'b'.repeat(64), mime: 'image/jpeg', ext: 'jpg', size_bytes: 2345, width: 1000, height: 1000 };
const BASE = {
  tenantId: 't1', spuId: 'spu1', sourceType: 'product_fact', role: 'subject',
  authorization: '自有实拍授权', at: T0,
};

/** 造一个已 succeeded 的「商品事实」素材版本，返回 data / asset / version。 */
function seededFact(data = D(), overrides = {}) {
  const created = createSourceAsset(data, { ...BASE, ...overrides });
  assert.equal(created.ok, true);
  const begun = beginAssetUpload(data, { tenantId: 't1', assetId: created.asset_id, at: T0 });
  assert.equal(begun.ok, true);
  const done = completeAssetUpload(data, {
    tenantId: 't1', assetId: created.asset_id, versionId: begun.version_id, file: F1, at: T0,
  });
  assert.equal(done.ok, true);
  return { data, asset: created.asset, version: done.version };
}

test('W05 领域：契约常量正交、错误码分表登记、store 缺表补齐不 bump schema', async t => {
  assert.deepEqual(SOURCE_TYPES, ['product_fact', 'visual_reference', 'production_reference']);
  assert.deepEqual(ASSET_ROLES, ['subject', 'packaging', 'detail', 'other']);
  assert.equal(SOURCE_TYPE_LABELS.product_fact, '商品事实');
  assert.equal(ASSET_ROLE_LABELS.packaging, '包装');
  assert.ok(UPLOAD_STATES.includes('selected') && UPLOAD_STATES.includes('failed'));
  assert.equal(REFERENCEABLE_STATE, 'succeeded');
  assert.equal(FACT_SOURCE_TYPE, 'product_fact');
  assert.equal(V2_ASSET_LIMITS.testing, true);
  assert.match(V2_ASSET_LIMITS.note, /V04/);
  assert.equal(Object.keys(ERROR_CATALOG).length, 13, 'R10 十三码键集合不变');
  assert.equal(Object.keys(ASSET_ERROR_CATALOG).length, 18);
  assert.equal(lookupErrorCode('AI_CONTENT_AS_FACT_FORBIDDEN').status, 403);
  assert.equal(lookupErrorCode('UPLOAD_INVALID').status, 422, '复用 R10 已有码，不重复登记');
  assert.deepEqual(ASSET_TABLES, [
    'v2_source_assets', 'v2_asset_versions', 'v2_asset_dependencies', 'v2_ai_references',
  ]);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w05-store-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const store = createStore({ dir });
  const snapshot = await store.read(data => data);
  assert.equal(ASSET_TABLES.filter(table => Object.hasOwn(snapshot, table)).length, 4);
  assert.equal(snapshot.schema_version, 1, '新增表不 bump schema_version');
});

test('W05 领域/T08：服务端拒绝 AI 提权与自动填事实，元数据校验完整', () => {
  assert.equal(validateAssetInput({ ...BASE, origin: 'ai_content' }).code, 'AI_CONTENT_AS_FACT_FORBIDDEN');
  assert.equal(validateAssetInput({ ...BASE, autoFillFacts: true }).code, 'AI_FACT_AUTO_FILL_FORBIDDEN');
  assert.equal(validateAssetInput({ ...BASE, origin: MERCHANT_ORIGIN }).ok, true);
  assert.equal(validateAssetInput({ ...BASE, sourceType: 'unknown' }).code, 'ASSET_SOURCE_TYPE_INVALID');
  assert.equal(validateAssetInput({ ...BASE, role: 'unknown' }).code, 'ASSET_ROLE_INVALID');
  assert.equal(validateAssetInput({ ...BASE, spuId: '' }).code, 'ASSET_SPU_REQUIRED');
  assert.equal(validateAssetInput({ ...BASE, authorization: '' }).code, 'ASSET_AUTHORIZATION_REQUIRED');
});

test('W05 领域：来源类型与职责正交、授权声明、归属与服务端权威 origin', () => {
  const data = D();
  const visual = createSourceAsset(data, {
    ...BASE, sourceType: 'visual_reference', role: 'packaging', authorization: '参考图授权',
  });
  assert.equal(visual.ok, true);
  assert.equal(visual.asset.source_type, 'visual_reference');
  assert.equal(visual.asset.role, 'packaging', '来源类型与职责是独立维度，可任意组合');
  assert.equal(visual.asset.origin, MERCHANT_ORIGIN, 'origin 由服务端写死，不接受客户端声明');
  assert.equal(visual.asset.authorization.statement, '参考图授权');
  assert.equal(visual.asset.authorization.verified, false);
  assert.equal(visual.asset.tenant_id, 't1');
  assert.equal(visual.asset.spu_id, 'spu1');
  assert.equal(visual.asset.current_version, 0, '尚无成功上传版本时指针为 0');
  assert.equal(createSourceAsset(data, { ...BASE, origin: AI_ORIGIN }).code, 'AI_CONTENT_AS_FACT_FORBIDDEN');
  assert.equal(createSourceAsset(data, { ...BASE, autoFillFacts: true }).code, 'AI_FACT_AUTO_FILL_FORBIDDEN');
  const shown = presentAsset(data, visual.asset);
  assert.equal(shown.testing, true);
  assert.deepEqual(shown.referenceable_version_ids, []);
});

test('W05 领域：上传状态机只有 succeeded 可引用，失败版本不推进指针、版本号不撞号', () => {
  const data = D();
  const created = createSourceAsset(data, BASE);
  const begun = beginAssetUpload(data, { tenantId: 't1', assetId: created.asset_id, filename: 'a.png', at: T0 });
  assert.equal(begun.version.upload_state, 'validating');
  assert.equal(assertReferenceable(data, 't1', [begun.version_id]).code, 'ASSET_VERSION_NOT_REFERENCEABLE');
  const done = completeAssetUpload(data, {
    tenantId: 't1', assetId: created.asset_id, versionId: begun.version_id, file: F1, at: T0,
  });
  assert.equal(done.ok, true);
  assert.equal(done.version.upload_state, 'succeeded');
  assert.equal(done.version.original.object_key, `${F1.sha256}.png`, 'object_key 由服务端按 hash+ext 构造');
  assert.equal(data.v2_source_assets[created.asset_id].current_version, 1);
  assert.equal(assertReferenceable(data, 't1', [begun.version_id]).ok, true);
  assert.equal(completeAssetUpload(data, {
    tenantId: 't1', assetId: created.asset_id, versionId: begun.version_id, file: F1,
  }).code, 'ASSET_UPLOAD_STATE_INVALID', 'succeeded 版本不可重复完成');

  const second = beginAssetUpload(data, { tenantId: 't1', assetId: created.asset_id, at: T0 });
  assert.equal(second.version.version, 2, '已存在 v1 时新签发版本号为 2，不撞号');
  const failed = failAssetUpload(data, {
    tenantId: 't1', assetId: created.asset_id, versionId: second.version_id, reason: '解码失败', at: T0,
  });
  assert.equal(failed.ok, true);
  assert.equal(failed.version.upload_state, 'failed');
  assert.equal(failed.version.failure_reason, '解码失败');
  assert.equal(data.v2_source_assets[created.asset_id].current_version, 1, '失败版本不推进当前指针');
  assert.equal(assertReferenceable(data, 't1', [second.version_id]).code, 'ASSET_VERSION_NOT_REFERENCEABLE');
  const listing = listVersions(data, 't1', created.asset_id);
  assert.equal(listing.count, 2);
  assert.equal(listing.current_version, 1);
  assert.deepEqual(listing.versions.map(v => v.version), [1, 2]);
});

test('W05 领域/P0-03：文件结构服务端复核，非法哈希/类型/扩展名/尺寸一律拒绝', () => {
  const data = D();
  const created = createSourceAsset(data, BASE);
  const begun = beginAssetUpload(data, { tenantId: 't1', assetId: created.asset_id, at: T0 });
  const attempt = file => completeAssetUpload(data, {
    tenantId: 't1', assetId: created.asset_id, versionId: begun.version_id, file, at: T0,
  });
  assert.equal(attempt({ ...F1, sha256: 'xyz' }).code, 'ASSET_FILE_INVALID');
  assert.equal(attempt({ ...F1, mime: 'image/gif' }).code, 'ASSET_FILE_INVALID');
  assert.equal(attempt({ ...F1, ext: 'jpg' }).code, 'ASSET_FILE_INVALID');
  assert.equal(attempt({ ...F1, width: 0 }).code, 'ASSET_FILE_INVALID');
  assert.equal(attempt({ ...F1, size_bytes: -1 }).code, 'ASSET_FILE_INVALID');
  assert.equal(data.v2_asset_versions[begun.version_id].upload_state, 'validating', '失败校验不改状态');
  assert.equal(attempt(F1).ok, true);
  assert.equal(data.v2_asset_versions[begun.version_id].processed, null, '衍生处理版本未生成，不冒充已处理');
});

test('W05 领域/P0-03：替换生成新版本、旧版记录与文件不变、引用固定 version_id', () => {
  const { data, asset, version } = seededFact();
  const rep = replaceAssetVersion(data, {
    tenantId: 't1', assetId: asset.asset_id, file: F2, authorization: '替换后授权', at: T0,
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.version.version, 2);
  assert.equal(data.v2_asset_versions[version.version_id].original.sha256, F1.sha256, '旧版本哈希不变');
  assert.equal(data.v2_asset_versions[version.version_id].upload_state, 'succeeded', '旧版本状态不变');
  assert.equal(data.v2_source_assets[asset.asset_id].current_version, 2);
  assert.equal(assertReferenceable(data, 't1', [version.version_id]).refs[0].version, 1, '历史引用仍指向旧版本');
  assert.equal(assertReferenceable(data, 't1', [rep.version.version_id]).refs[0].version, 2);
  assert.equal(assertFactEvidence(data, 't1', [version.version_id]).ok, true, '商品事实素材可作事实依据');
  // 未传新授权声明时沿用既有授权，不强制重复填写
  const again = replaceAssetVersion(data, { tenantId: 't1', assetId: asset.asset_id, file: F2, at: T0 });
  assert.equal(again.ok, true);
  assert.equal(again.version.version, 3, '存在未成功版本时按最大版本递增，不撞号');
});

test('W05 领域/T08：AI 引用不转存正式素材、不升级事实可信度', () => {
  const { data, version } = seededFact();
  const visual = createSourceAsset(data, {
    ...BASE, sourceType: 'visual_reference', role: 'subject', authorization: '参考授权',
  });
  const vb = beginAssetUpload(data, { tenantId: 't1', assetId: visual.asset_id, at: T0 });
  completeAssetUpload(data, {
    tenantId: 't1', assetId: visual.asset_id, versionId: vb.version_id, file: F1, at: T0,
  });
  assert.equal(assertFactEvidence(data, 't1', [vb.version_id]).code, 'ASSET_FACT_EVIDENCE_REQUIRED',
    '视觉参考素材不能当商品事实依据');

  const air = recordAiReference(data, {
    tenantId: 't1', contentVersionId: 'cv_ai_1', sourceSpuId: 'spu1', purpose: '下一任务氛围参考', at: T0,
  });
  assert.equal(air.ok, true);
  assert.equal(air.reference.ai_origin, AI_ORIGIN);
  assert.equal(air.reference.fact_trust, 'not_fact');
  assert.equal(air.reference.promoted_to_asset, false);
  assert.equal(air.reference.source_spu_id, 'spu1', '保留原商品关系');
  assert.equal(Object.keys(data.v2_source_assets).length, 2, 'AI 引用没有新增正式商品素材');
  assert.equal(getAsset(data, 't1', air.reference.ref_id), null, 'AI 引用不是素材');
  assert.equal(assertFactEvidence(data, 't1', [air.reference.ref_id]).code, 'AI_REFERENCE_NOT_FACT');
  assert.equal(assertReferenceable(data, 't1', [air.reference.ref_id]).code, 'ASSET_VERSION_NOT_FOUND');
  assert.equal(recordAiReference(data, {
    tenantId: 't1', contentVersionId: 'cv2', sourceSpuId: '', purpose: 'x',
  }).code, 'ASSET_SPU_REQUIRED');
  assert.equal(recordAiReference(data, {
    tenantId: 't1', contentVersionId: 'cv2', sourceSpuId: 'spu1', purpose: '',
  }).code, 'ASSET_PURPOSE_INVALID');
  assert.equal(listAiReferences(data, 't1').count, 1);
  assert.equal(assertFactEvidence(data, 't1', [version.version_id]).count, 1);
});

test('W05 领域：跨商品引用须用途与冲突确认、有依赖先归档、跨租户 404、私有内容', () => {
  const { data, asset, version } = seededFact();
  const v = version.version_id;
  assert.equal(assertReferenceable(data, 't1', [v], { targetSpuId: 'spu2' }).code,
    'ASSET_CROSS_PRODUCT_PURPOSE_REQUIRED');
  assert.equal(assertReferenceable(data, 't1', [v], { targetSpuId: 'spu2', purpose: '场景图参考' }).code,
    'ASSET_CROSS_PRODUCT_CONFLICT');
  assert.equal(assertReferenceable(data, 't1', [v], {
    targetSpuId: 'spu2', purpose: '场景图参考', conflictChecked: true,
  }).refs[0].cross_product, true);
  assert.equal(assertReferenceable(data, 't1', [v], { targetSpuId: 'spu1' }).refs[0].cross_product, false);

  const dep = recordDependency(data, {
    tenantId: 't1', versionId: v, consumerType: 'task', consumerId: 'task1',
    purpose: '主图事实依据', at: T0,
  });
  assert.equal(dep.ok, true);
  assert.equal(listDependencies(data, 't1', { assetId: asset.asset_id }).count, 1);

  const ref = assetContentRef(data, 't1', v);
  assert.equal(ref.private, true);
  assert.equal(ref.object_key, `${F1.sha256}.png`);
  assert.equal(ref.sha256, F1.sha256);
  assert.equal(Object.hasOwn(ref, 'url'), false, '不生成公开 URL');
  assert.equal(assetContentRef(data, 't1', 'missing'), null);

  const arch = archiveAsset(data, { tenantId: 't1', assetId: asset.asset_id, reason: '替换完毕', at: T0 });
  assert.equal(arch.ok, true);
  assert.equal(arch.dependent_count, 1);
  assert.equal(arch.physical_delete, false, '有依赖只软删除归档，不物理删文件');
  assert.equal(data.v2_asset_versions[v].original.sha256, F1.sha256, '归档不改历史版本文件');
  assert.equal(assertReferenceable(data, 't1', [v]).code, 'ASSET_ARCHIVED');
  assert.equal(archiveAsset(data, { tenantId: 't1', assetId: asset.asset_id }).code, 'ASSET_ALREADY_ARCHIVED');

  // 跨租户一律按「不存在」处理，不泄漏存在性
  assert.equal(getAsset(data, 't2', asset.asset_id), null);
  assert.equal(getVersion(data, 't2', v), null);
  assert.equal(assertReferenceable(data, 't2', [v]).code, 'ASSET_VERSION_NOT_FOUND');
  assert.equal(assetContentRef(data, 't2', v), null);
  assert.equal(listAssets(data, 't2').count, 0);
  assert.equal(listVersions(data, 't2', asset.asset_id).code, 'ASSET_NOT_FOUND');
  assert.equal(archiveAsset(data, { tenantId: 't2', assetId: asset.asset_id }).code, 'ASSET_NOT_FOUND');
});

// ---------------- HTTP 集成 ----------------

/** 最小合法 PNG：文件头 + IHDR + 宽高，足以通过 inspectImage 的真实文件头/尺寸校验。 */
function png(width, height, tag) {
  const buffer = Buffer.alloc(24 + tag.length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.write('IHDR', 12, 'latin1');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer.write(tag, 24, 'latin1');
  return buffer;
}

function request(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null
      : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const req = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: {
        ...(payload ? {
          'Content-Length': payload.length,
          'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
        } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function cookieOf(response) {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const match = /qtb_session=([^;]*)/.exec(list.find(item => item.startsWith('qtb_session=')) ?? '');
  return match ? match[1] : '';
}

/** 可注入 clock：与 W03/W04 相同的临时目录 + session 真实账户脚手架。 */
async function running(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-w05-'));
  let now = new Date('2026-11-29T04:00:00.000Z').getTime();
  const clock = () => new Date(now);
  const app = createApp({ port: 0, storeDir: dir, demoMode: false, clock });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const address = await app.listen();
  return { port: address.port, advance: ms => { now += ms; }, clock };
}

async function register(port, email, tenantName) {
  const res = await request(port, '/api/auth/register', {
    method: 'POST',
    body: {
      email, password: 'correct horse battery',
      display_name: email.split('@')[0], tenant_name: tenantName,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return {
    token: cookieOf(res), csrf: res.json.csrf_token,
    account: res.json.account, tenant: res.json.tenant,
  };
}

const auth = (session, extra = {}) => ({
  Cookie: `qtb_session=${session.token}`,
  ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
  ...extra,
});

const META = {
  spu_id: 'spu1', source_type: 'product_fact', role: 'subject',
  authorization: '自有实拍授权', filename: 'subject.png',
};
const assetQuery = (extra = {}) => new URLSearchParams({ ...META, ...extra }).toString();

function createAsset(port, session, {
  tag = 'A', width = 1200, height = 1200, extra = {}, contentType = null,
} = {}) {
  return request(port, `/api/v2/assets?${assetQuery(extra)}`, {
    method: 'POST',
    headers: auth(session, contentType ? { 'Content-Type': contentType } : {}),
    body: png(width, height, tag),
  });
}

test('W05 HTTP：契约自描述、二进制上传 succeeded、列表/详情/版本可读', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-main@example.test', 'W05 主空间');
  const contract = await request(port, '/api/v2/assets/contract', { headers: auth(owner) });
  assert.equal(contract.status, 200);
  assert.deepEqual(contract.json.source_types, [...SOURCE_TYPES]);
  assert.deepEqual(contract.json.asset_roles, [...ASSET_ROLES]);
  assert.equal(contract.json.referenceable_state, 'succeeded');
  assert.match(contract.json.note, /AI 内容/);

  const up = await createAsset(port, owner);
  assert.equal(up.status, 201, JSON.stringify(up.json));
  assert.equal(up.json.testing, true);
  assert.equal(up.json.version.upload_state, 'succeeded');
  assert.equal(up.json.version.original.mime, 'image/png');
  assert.equal(up.json.version.original.width, 1200);
  assert.ok(/^[0-9a-f]{64}$/.test(up.json.version.original.sha256));
  assert.equal(up.json.version.processed, null, '衍生处理版本未生成，不冒充已处理');
  assert.equal(up.json.asset.current_version, 1);
  assert.equal(up.json.asset.source_type, 'product_fact');
  assert.equal(up.json.asset.role, 'subject');
  assert.equal(up.json.asset.origin, 'merchant_upload');
  const assetId = up.json.asset.asset_id;
  const v1 = up.json.version.version_id;

  const list = await request(port, '/api/v2/assets', { headers: auth(owner) });
  assert.equal(list.status, 200);
  assert.equal(list.json.count, 1);
  assert.equal(list.json.assets[0].asset_id, assetId);
  const detail = await request(port, `/api/v2/assets/${assetId}`, { headers: auth(owner) });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.asset.current_version, 1);
  assert.deepEqual(detail.json.asset.referenceable_version_ids, [v1]);
  const versions = await request(port, `/api/v2/assets/${assetId}/versions`, { headers: auth(owner) });
  assert.equal(versions.json.count, 1);
  assert.equal(versions.json.current_version, 1);
  const single = await request(port, `/api/v2/assets/versions/${v1}`, { headers: auth(owner) });
  assert.equal(single.status, 200);
  assert.equal(single.json.version.version_id, v1);
  const filtered = await request(port, '/api/v2/assets?source_type=visual_reference', { headers: auth(owner) });
  assert.equal(filtered.json.count, 0, '按来源类型过滤生效');
});

test('W05 HTTP/P0-03：真实文件头校验，坏图与声明类型/扩展名不一致一律拒绝', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-file@example.test', 'W05 文件校验');
  const bad = await request(port, `/api/v2/assets?${assetQuery()}`, {
    method: 'POST', headers: auth(owner), body: Buffer.from('not an image'),
  });
  assert.equal(bad.status, 415, JSON.stringify(bad.json));
  assert.equal(bad.json.error, 'UNSUPPORTED_FILE_TYPE');
  const mismatch = await createAsset(port, owner, { contentType: 'image/jpeg', tag: 'M' });
  assert.equal(mismatch.status, 422, JSON.stringify(mismatch.json));
  assert.equal(mismatch.json.error, 'ASSET_FILE_INVALID');
  const extMismatch = await createAsset(port, owner, { extra: { filename: 'subject.jpg' }, tag: 'E' });
  assert.equal(extMismatch.status, 422, JSON.stringify(extMismatch.json));
  assert.equal(extMismatch.json.error, 'ASSET_FILE_INVALID');
  // 元数据裁决先于文件 IO：缺授权 / 非法来源类型
  assert.equal((await createAsset(port, owner, { extra: { authorization: '' }, tag: 'N' })).json.error,
    'ASSET_AUTHORIZATION_REQUIRED');
  assert.equal((await createAsset(port, owner, { extra: { source_type: 'unknown' }, tag: 'T' })).json.error,
    'ASSET_SOURCE_TYPE_INVALID');
  assert.equal((await createAsset(port, owner, { tag: 'OK' })).status, 201);
  const list = await request(port, '/api/v2/assets', { headers: auth(owner) });
  assert.equal(list.json.count, 1, '被拒绝的上传没有落库');
});

test('W05 HTTP/T08：AI 写入事实素材与自动填事实被拒，后续引用仍标 AI 内容', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-t08@example.test', 'W05 T08');
  const up = await createAsset(port, owner, { tag: 'FACT' });
  assert.equal(up.status, 201);
  const v1 = up.json.version.version_id;

  const fact = await request(port, '/api/v2/assets/fact-evidence', {
    method: 'POST', headers: auth(owner), body: { version_ids: [v1] },
  });
  assert.equal(fact.status, 200, JSON.stringify(fact.json));

  const aiAsFact = await createAsset(port, owner, { tag: 'AI1', extra: { origin: 'ai_content' } });
  assert.equal(aiAsFact.status, 403, JSON.stringify(aiAsFact.json));
  assert.equal(aiAsFact.json.error, 'AI_CONTENT_AS_FACT_FORBIDDEN');
  assert.ok(aiAsFact.json.action, '统一错误体带可执行下一步');
  assert.equal(aiAsFact.json.retryable, false);
  const autoFill = await createAsset(port, owner, { tag: 'AI2', extra: { auto_fill_facts: 'true' } });
  assert.equal(autoFill.status, 403, JSON.stringify(autoFill.json));
  assert.equal(autoFill.json.error, 'AI_FACT_AUTO_FILL_FORBIDDEN');

  const air = await request(port, '/api/v2/assets/ai-references', {
    method: 'POST', headers: auth(owner),
    body: { content_version_id: 'cv_ai_1', source_spu_id: 'spu1', purpose: '下一任务氛围参考' },
  });
  assert.equal(air.status, 201, JSON.stringify(air.json));
  const refId = air.json.reference.ref_id;
  assert.equal(air.json.reference.ai_origin, 'ai_generated');
  assert.equal(air.json.reference.fact_trust, 'not_fact');
  assert.equal(air.json.reference.promoted_to_asset, false);
  const asFact = await request(port, '/api/v2/assets/fact-evidence', {
    method: 'POST', headers: auth(owner), body: { version_ids: [refId] },
  });
  assert.equal(asFact.status, 422, JSON.stringify(asFact.json));
  assert.equal(asFact.json.error, 'AI_REFERENCE_NOT_FACT');
  const refs = await request(port, '/api/v2/assets/ai-references', { headers: auth(owner) });
  assert.equal(refs.json.count, 1);
  const assets = await request(port, '/api/v2/assets', { headers: auth(owner) });
  assert.equal(assets.json.count, 1, 'AI 引用没有转存为正式商品素材');
});

test('W05 HTTP：引用校验/跨商品冲突/记录依赖/分段上传 validating→succeeded 与 failed', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-ref@example.test', 'W05 引用');
  const up = await createAsset(port, owner, { tag: 'R' });
  const assetId = up.json.asset.asset_id;
  const v1 = up.json.version.version_id;

  const validate = await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner), body: { version_ids: [v1], purpose: '主图事实依据' },
  });
  assert.equal(validate.status, 200, JSON.stringify(validate.json));
  assert.equal(validate.json.refs[0].sha256, up.json.version.original.sha256);
  assert.equal((await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner), body: { version_ids: [v1], target_spu_id: 'spu2' },
  })).json.error, 'ASSET_CROSS_PRODUCT_PURPOSE_REQUIRED');
  assert.equal((await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner),
    body: { version_ids: [v1], target_spu_id: 'spu2', purpose: '场景图参考' },
  })).json.error, 'ASSET_CROSS_PRODUCT_CONFLICT');
  const crossOk = await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner),
    body: { version_ids: [v1], target_spu_id: 'spu2', purpose: '场景图参考', conflict_checked: true },
  });
  assert.equal(crossOk.status, 200);
  assert.equal(crossOk.json.refs[0].cross_product, true);

  const dep = await request(port, '/api/v2/assets/references', {
    method: 'POST', headers: auth(owner),
    body: { version_id: v1, consumer_type: 'task', consumer_id: 'task1', purpose: '主图事实依据' },
  });
  assert.equal(dep.status, 201, JSON.stringify(dep.json));
  const deps = await request(port, `/api/v2/assets/${assetId}/references`, { headers: auth(owner) });
  assert.equal(deps.json.count, 1);

  // 分段上传：begin 签发 validating，不可引用
  const begun = await request(port, `/api/v2/assets/${assetId}/begin`, {
    method: 'POST', headers: auth(owner), body: { filename: 'second.png' },
  });
  assert.equal(begun.status, 201, JSON.stringify(begun.json));
  const pendingId = begun.json.version.version_id;
  assert.equal(begun.json.version.upload_state, 'validating');
  assert.equal((await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner), body: { version_ids: [pendingId], purpose: 'x' },
  })).json.error, 'ASSET_VERSION_NOT_REFERENCEABLE');
  // 另一条 begin 走失败分支
  const begun2 = await request(port, `/api/v2/assets/${assetId}/begin`, {
    method: 'POST', headers: auth(owner), body: { filename: 'failed.png' },
  });
  assert.equal(begun2.json.version.version, 3, '多次 begin 版本号递增不撞号');
  const failed = await request(port, `/api/v2/assets/${assetId}/fail`, {
    method: 'POST', headers: auth(owner),
    body: { version_id: begun2.json.version.version_id, reason: '服务端解码失败' },
  });
  assert.equal(failed.status, 200, JSON.stringify(failed.json));
  assert.equal(failed.json.version.upload_state, 'failed');
  // complete 完成第一个分段版本
  const completed = await request(port, `/api/v2/assets/${assetId}/versions/${pendingId}/complete`, {
    method: 'POST', headers: auth(owner), body: png(1000, 1000, 'C'),
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.json));
  assert.equal(completed.json.version.upload_state, 'succeeded');
  assert.equal(completed.json.asset.current_version, 2);
  const versions = await request(port, `/api/v2/assets/${assetId}/versions`, { headers: auth(owner) });
  assert.equal(versions.json.count, 3, 'v1 succeeded + v2 succeeded + v3 failed');
  assert.deepEqual(versions.json.versions.map(v => v.version), [1, 2, 3]);
});

test('W05 HTTP/P0-03：替换生成新版本且旧版不变、私有内容、有依赖先归档', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-replace@example.test', 'W05 替换');
  const up = await createAsset(port, owner, { tag: 'ORIG' });
  const assetId = up.json.asset.asset_id;
  const v1 = up.json.version.version_id;
  const originalSha = up.json.version.original.sha256;

  const dep = await request(port, '/api/v2/assets/references', {
    method: 'POST', headers: auth(owner),
    body: { version_id: v1, consumer_type: 'task', consumer_id: 'task1', purpose: '主图事实依据' },
  });
  assert.equal(dep.status, 201);
  const rep = await request(port, `/api/v2/assets/${assetId}/replace?${assetQuery()}`, {
    method: 'POST', headers: auth(owner), body: png(1000, 1000, 'NEW'),
  });
  assert.equal(rep.status, 201, JSON.stringify(rep.json));
  assert.equal(rep.json.version.version, 2);
  assert.equal(rep.json.previous_version, 1);
  const versions = await request(port, `/api/v2/assets/${assetId}/versions`, { headers: auth(owner) });
  assert.equal(versions.json.count, 2);
  assert.equal(versions.json.versions[0].version_id, v1);
  assert.equal(versions.json.versions[0].original.sha256, originalSha, '旧版本文件与哈希不变');
  assert.equal(versions.json.current_version, 2);
  const oldRef = await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner), body: { version_ids: [v1], purpose: '历史主图' },
  });
  assert.equal(oldRef.status, 200);
  assert.equal(oldRef.json.refs[0].version, 1, '历史引用仍指向旧版本');

  const content = await request(port, `/api/v2/assets/versions/${v1}/content`, { headers: auth(owner) });
  assert.equal(content.status, 200);
  assert.equal(content.headers['x-v2-private-asset'], 'true');
  assert.equal(content.headers['cache-control'], 'no-store');
  assert.equal(content.raw.length, png(1200, 1200, 'ORIG').length);

  const arch = await request(port, `/api/v2/assets/${assetId}/archive`, {
    method: 'POST', headers: auth(owner), body: { reason: '替换完毕' },
  });
  assert.equal(arch.status, 200, JSON.stringify(arch.json));
  assert.equal(arch.json.dependent_count, 1);
  assert.equal(arch.json.physical_delete, false);
  assert.match(arch.json.note, /未物理删除/);
  assert.equal((await request(port, '/api/v2/assets/validate-reference', {
    method: 'POST', headers: auth(owner), body: { version_ids: [v1], purpose: '主图' },
  })).json.error, 'ASSET_ARCHIVED');
  assert.equal((await request(port, '/api/v2/assets', { headers: auth(owner) })).json.count, 0,
    '归档后默认不出现在可用列表');
  assert.equal((await request(port, '/api/v2/assets?include_archived=true', { headers: auth(owner) })).json.count, 1,
    '历史归档仍可查');
  assert.equal((await request(port, `/api/v2/assets/versions/${v1}/content`, { headers: auth(owner) })).status, 200,
    '归档后历史版本文件仍可读');
});

test('W05 HTTP/T03/T04：未认证 401、跨租户 404、编辑人员可上传但不可归档', async t => {
  const { port } = await running(t);
  const owner = await register(port, 'w05-sec@example.test', 'W05 安全');
  const up = await createAsset(port, owner, { tag: 'SEC' });
  const assetId = up.json.asset.asset_id;
  const v1 = up.json.version.version_id;

  assert.equal((await request(port, '/api/v2/assets')).status, 401, '未认证读取被拒');
  assert.equal((await request(port, `/api/v2/assets/${assetId}/archive`, {
    method: 'POST', body: { reason: 'x' },
  })).status, 401, '未认证写入被拒');

  const other = await register(port, 'w05-other@example.test', 'W05 他人');
  const crossRead = await request(port, `/api/v2/assets/${assetId}`, { headers: auth(other) });
  assert.equal(crossRead.status, 404);
  assert.equal(crossRead.json.error, 'ASSET_NOT_FOUND');
  assert.equal((await request(port, `/api/v2/assets/versions/${v1}/content`, {
    headers: auth(other),
  })).status, 404, '私有内容跨租户不泄漏存在性');
  const crossArchive = await request(port, `/api/v2/assets/${assetId}/archive`, {
    method: 'POST', headers: auth(other, { 'x-tenant-id': owner.tenant.id }), body: { reason: 'x' },
  });
  assert.ok([403, 404].includes(crossArchive.status), `跨空间写入未被拒绝：${JSON.stringify(crossArchive.json)}`);

  // 升级店铺空间 + 邀请编辑人员（沿用 W03/W04 权限负例脚手架）
  await request(port, '/api/v2/workspace', {
    method: 'POST', headers: auth(owner), body: { confirm: true },
  });
  const editor = await register(port, 'w05-editor@example.test', 'W05 编辑空间');
  const invite = await request(port, '/api/v2/invitations', {
    method: 'POST', headers: auth(owner),
    body: { target_email: 'w05-editor@example.test', target_role: 'editor' },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.json));
  const accepted = await request(port, `/api/v2/invitations/${invite.json.invitation.id}/accept`, {
    method: 'POST', headers: auth(editor), body: { token: invite.json.token },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const editorHeaders = auth(editor, { 'x-tenant-id': owner.tenant.id });
  const editorUpload = await request(port, `/api/v2/assets?${assetQuery({ spu_id: 'spu2' })}`, {
    method: 'POST', headers: editorHeaders, body: png(800, 800, 'ED'),
  });
  assert.equal(editorUpload.status, 201, JSON.stringify(editorUpload.json), '编辑人员可起草/上传素材');
  const editorArchive = await request(port, `/api/v2/assets/${assetId}/archive`, {
    method: 'POST', headers: editorHeaders, body: { reason: 'x' },
  });
  assert.equal(editorArchive.status, 403, JSON.stringify(editorArchive.json));
  assert.equal(editorArchive.json.details.operation, 'archive_assets', '编辑人员无归档权限');
});
