import http from 'node:http';
import { open, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOPBACK_HOSTS, PUBLIC_HOSTS } from './config.mjs';
import { createStore } from './store.mjs';
import { createApi } from './api.mjs';
import { createPaymentProviderFromEnv } from './providers/payment.mjs';

export const SERVICE = Object.freeze({ status: 'ok', service: 'qiantubailian-commerce', version: '0.23.0', module: 'R12' });
export const STATIC_FILES = Object.freeze([
  'index.html', 'app.js', 'api.js', 'auth.js', 'real-data.js', 'home.js', 'm04.js', 'm05.js', 'workbench.js', 'pricing.js', 'wizard.js', 'style.css', 'm03.css', 'm04.css', 'm05.css', 'workbench.css', 'pricing.css', 'viewport.css', 'home.css', 'icon.svg', 'architecture.svg',
  // V2-W11 / P0-10：独立贯通工作台页面（不改写 legacy 前端）。
  // /readyz 会逐个读取白名单文件，三个文件必须真实存在，否则就绪探针返回 503。
  'v2.html', 'v2-console.js', 'v2-console.css',
  // V2-W15 / R12：成员与账单权益页（独立模块，不改写 legacy 前端）。
  'v2-members.js',
  'assets/demo/diffuser-hero.jpg', 'assets/demo/diffuser-white.jpg', 'assets/demo/diffuser-scene.jpg',
  'assets/demo/diffuser-detail.jpg', 'assets/demo/diffuser-autumn.jpg',
  'data/demo.json', 'assets/demo/image-01.jpg', 'assets/demo/image-02.jpg', 'assets/demo/image-03.jpg',
  'assets/demo/sample-cream-original.jpg', 'assets/demo/sample-cream-hero.jpg', 'assets/demo/sample-cream-scene.jpg',
  'assets/demo/sample-cream-benefit.jpg', 'assets/demo/sample-cream-detail.jpg', 'assets/demo/sample-lamp-hero.jpg',
  'assets/style-refs/manifest.json',
  'assets/style-refs/quality_premium/1.jpg', 'assets/style-refs/quality_premium/2.jpg',
  'assets/style-refs/natural_comfort/1.jpg', 'assets/style-refs/natural_comfort/2.jpg',
  'assets/style-refs/professional_trust/1.jpg', 'assets/style-refs/professional_trust/2.jpg',
  'assets/style-refs/emotion_lifestyle/1.jpg', 'assets/style-refs/emotion_lifestyle/2.jpg',
  'assets/style-refs/vital_innovation/1.jpg', 'assets/style-refs/vital_innovation/2.jpg',
  'assets/style-refs/practical_value/1.jpg', 'assets/style-refs/practical_value/2.jpg',
  'assets/style-refs/culture_heritage/1.jpg', 'assets/style-refs/culture_heritage/2.jpg',
]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg' };
const defaultRoot = fileURLToPath(new URL('../frontend/', import.meta.url));
const defaultDataDir = fileURLToPath(new URL('../runtime/', import.meta.url));

async function readAsset(root, name) {
  let current = root;
  for (const part of ['', ...name.split('/')]) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('资源不可用');
  }
  const base = await realpath(root);
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (normalize(base) !== normalize(root)) throw new Error('资源不可用');
  const target = await realpath(current);
  if (!target.startsWith(base + path.sep)) throw new Error('资源不可用');
  const handle = await open(target, 'r');
  try {
    if (!(await handle.stat()).isFile()) throw new Error('资源不可用');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function pathname(raw) {
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\#\u0000-\u0020\u007f]/.test(raw)) throw new Error('路径无效');
  decodeURIComponent(raw);
  const decoded = decodeURIComponent(raw.split('?')[0]);
  if (/[\\%#?\u0000-\u0020\u007f]/.test(decoded) || decoded.startsWith('//')) throw new Error('路径无效');
  if (decoded.split('/').some(part => part === '.' || part === '..')) throw new Error('路径无效');
  return decoded;
}

export function createApp({
  host = '127.0.0.1',
  port = 3000,
  staticRoot = defaultRoot,
  storeDir = process.env.QTB_DATA_DIR || defaultDataDir,
  allowedTenants = ['tenant_demo'],
  defaultTenant = 'tenant_demo',
  defaultActor = 'demo_operator',
  maxUploadBytes,
  clock,
  initialCredits = 240,
  attemptTimeoutMs = 30_000,
  maxConcurrency = 2,
  // R02：供应商级/租户级并发与未知调用对账窗口
  providerMaxConcurrency = 4,
  tenantMaxConcurrency = 2,
  unknownReconcileMs = null,
  tickMs = 25,
  // 空闲套接字超时：默认与原行为一致；接入真实评审/规划等长耗时同步调用时才允许调大
  socketTimeoutMs = 20_000,
  allowScenarioInjection = false,
  revisionMaxRounds = 3,
  provider = null,
  ocr = null,
  visualReviewer = null,
  revisionPlanner = null,
  providerOptions = {},
  paymentProvider = null,
  demoMode = process.env.NODE_ENV !== 'production',
  sessionTtlMs = 7 * 24 * 60 * 60 * 1000,
  secureCookies = process.env.NODE_ENV === 'production',
  emailRecoveryConfigured = false,
  // V2-W02：店铺邀请有效期（测试可注入短 TTL 验证过期；默认 7 天）
  invitationTtlMs,
  // V2-W06：游客保留期/上传与调用限额（V04 待冻结，测试可注入短 TTL 验证过期与清理）
  guestLimits,
} = {}) {
  if (!LOOPBACK_HOSTS.includes(host) && !PUBLIC_HOSTS.includes(host)) {
    throw new Error('HOST 必须为 loopback 地址或显式 0.0.0.0');
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 配置无效');
  if (process.env.NODE_ENV === 'production' && demoMode === true) throw new Error('生产环境不允许开启演示身份');
  const root = path.resolve(staticRoot);
  const store = createStore({ dir: storeDir });
  const api = createApi({
    store, allowedTenants, defaultTenant, defaultActor, maxUploadBytes, clock,
    initialCredits, attemptTimeoutMs, maxConcurrency, tickMs, allowScenarioInjection, revisionMaxRounds,
    providerMaxConcurrency, tenantMaxConcurrency, unknownReconcileMs,
    provider, ocr, visualReviewer, revisionPlanner, providerOptions, paymentProvider: paymentProvider ?? createPaymentProviderFromEnv().provider,
    demoMode, sessionTtlMs, secureCookies, emailRecoveryConfigured,
    ...(invitationTtlMs === undefined ? {} : { invitationTtlMs }),
    ...(guestLimits === undefined ? {} : { guestLimits }),
  });
  const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000, keepAliveTimeout: 1_000 }, (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // R01：禁止被第三方站点内嵌，收敛浏览器能力，避免点击劫持类风险
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const send = (status, body, type = 'application/json; charset=utf-8', extraHeaders = null) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      res.writeHead(status, {
        'Content-Type': type, 'Content-Length': bytes.length, ...(extraHeaders ?? {}),
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    };
    const handle = async () => {
      let route;
      try { route = pathname(req.url); } catch { send(400, { error: 'BAD_REQUEST' }); return; }
      if (route === '/api' || route.startsWith('/api/')) {
        await api(req, res, route, send);
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD');
        send(405, { error: 'METHOD_NOT_ALLOWED' });
        return;
      }
      if (route === '/healthz') { send(200, SERVICE); return; }
      if (route === '/readyz') {
        try {
          await Promise.all(STATIC_FILES.map(name => readAsset(root, name)));
          send(200, { ...SERVICE, status: 'ready' });
        } catch { send(503, { ...SERVICE, status: 'not_ready' }); }
        return;
      }
      const name = route === '/' ? 'index.html' : route.slice(1);
      if (!STATIC_FILES.includes(name)) { send(404, { error: 'NOT_FOUND' }); return; }
      try { send(200, await readAsset(root, name), TYPES[path.extname(name)]); }
      catch { send(404, { error: 'NOT_FOUND' }); }
    };
    handle().catch(() => {
      if (!res.headersSent) send(500, { error: 'INTERNAL_ERROR' });
      else res.destroy();
    });
  });
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('connect', (req, socket) => {
    const res = new http.ServerResponse(req);
    res.shouldKeepAlive = false;
    res.assignSocket(socket);
    res.once('finish', () => socket.end());
    server.emit('request', req, res);
  });
  server.setTimeout(socketTimeoutMs, socket => socket.destroy());
  let closing;
  let paymentTimer, paymentRecovery = null;
  return {
    server,
    jobs: api.jobs,
    // V2-W07：测试可通过 app.v2Worker 显式 start / waitIdle / stop 观察真实异步消费。
    v2Worker: api.v2Worker,
    // 测试挂钩：集成测试用 store.mutate 模拟崩溃现场（如变更项已认领但子任务未落库）
    store,
    listen() {
      return new Promise((resolve, reject) => {
        const onError = error => { server.off('listening', onListen); reject(error); };
        const onListen = () => {
          server.off('error', onError);
          api.jobs.start();
          // V2-W07：真实异步 worker 与 jobs 同在 listen 时启动；start 后由进程内事件循环
          // 后台自动 tick 消费持久化作业，无需手工端点。createApi 内默认不自动 start，
          // 避免给 W01–W06 既有测试引入额外定时器/写盘。
          api.v2Worker.start();
          const recover = () => {
            if (!paymentRecovery) paymentRecovery = api.reconcilePayments().catch(() => {}).finally(() => { paymentRecovery = null; });
          };
          paymentTimer = setInterval(recover, 30_000); paymentTimer.unref(); recover();
          resolve(server.address());
        };
        server.once('error', onError);
        server.once('listening', onListen);
        server.listen(port, host);
      });
    },
    close({ deadlineMs = 3_000 } = {}) {
      if (closing) return closing;
      clearInterval(paymentTimer);
      closing = new Promise((resolve, reject) => {
        if (!server.listening) {
          // 同样要等飞行中的 tick 收尾：先 jobs，再 W07 异步 worker（stop 内部 await 在途 Promise）。
          Promise.resolve(api.jobs.stop())
            .then(() => api.v2Worker?.stop?.())
            .then(() => resolve(), () => resolve());
          return;
        }
        const timer = setTimeout(() => {
          server.closeAllConnections();
          for (const socket of sockets) socket.destroy();
        }, deadlineMs);
        timer.unref();
        server.close(error => {
          clearTimeout(timer);
          // 顺序很重要：先停 jobs 与 W07 异步 worker 并等各自在途 tick 收尾，
          // 再等对账、再排空写队列，最后调用方才能安全清理数据目录。
          Promise.resolve(api.jobs.stop())
            .then(() => api.v2Worker?.stop?.())
            .then(() => paymentRecovery)
            .then(() => api.drain?.())
            .then(() => { error ? reject(error) : resolve(); })
            .catch(() => { error ? reject(error) : resolve(); });
        });
        server.closeIdleConnections();
      });
      return closing;
    },
  };
}
