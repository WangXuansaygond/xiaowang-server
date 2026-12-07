'use strict';

/**
 * 小王智能桌面 云端服务入口。
 *
 * 路由挂载：
 *   /api/v1/auth/*     认证（注册/登录/退出/profile/改密/后台登录）
 *   /api/v1/ai/*       AI（chat/todo/report + 会话）
 *   /api/v1/user/*     额度/能量/同步/升级/订单/兑换码
 *   /api/v1/weather    天气
 *   /api/v1/client/*   客户端引导（公告/版本/维护）
 *   /api/v1/pay/*      支付回调与发货
 *   /api/admin/*       管理后台 API
 *   /admin             管理后台页面（静态资源）
 *   /health            健康检查（供 Nginx / 负载均衡探活）
 */

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');

const { env, validate } = require('./env');
const { db } = require('./db');
const { migrate } = require('./db/schema');
const settings = require('./lib/settings');
const auth = require('./lib/auth');
const users = require('./lib/users');
const { errorHandler } = require('./lib/respond');

const app = express();

/* ------------------------------ 基础中间件 ------------------------------ */
app.set('trust proxy', 1); // Nginx 反向代理后取真实 IP
app.use(helmet({
  contentSecurityPolicy: false, // 管理后台用内联脚本与外链资源，放开 CSP
  crossOriginEmbedderPolicy: false,
}));
app.use(cors({
  origin: env.corsOrigin === '*' ? true : env.corsOrigin.split(',').map((s) => s.trim()),
  credentials: true,
  exposedHeaders: ['X-Total-Count'],
}));

// 记录真实客户端 IP（Nginx 透传）
app.use((req, _res, next) => {
  const xff = req.headers['x-forwarded-for'];
  req.clientIp = (Array.isArray(xff) ? xff[0] : String(xff || '').split(',')[0]).trim()
    || req.headers['x-real-ip']
    || req.socket.remoteAddress
    || '';
  next();
});

// 支付回调需要原始 body 验签，单独放在 json 解析之前
app.use('/api/v1/pay/notify', express.raw({ type: '*/*', limit: '1mb' }));

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

const apiLimiter = rateLimit({
  windowMs: env.limits.rateWindowMs,
  max: env.limits.rateMax,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ code: 4290, message: '请求过于频繁，请稍后再试', data: null }),
});
app.use('/api/', apiLimiter);

/* ------------------------------ 健康检查 ------------------------------ */
app.get('/health', async (_req, res) => {
  try {
    await db.get('SELECT 1 AS ok');
    res.json({ code: 0, message: 'ok', data: { status: 'healthy', driver: db.driver, uptime: Math.round(process.uptime()) } });
  } catch (e) {
    res.status(500).json({ code: 5000, message: 'db error: ' + e.message, data: null });
  }
});

/* ------------------------------ 业务路由 ------------------------------ */
app.use('/api/v1/auth', require('./routes/auth'));
app.use('/api/v1/ai', require('./routes/ai'));
app.use('/api/v1/user', require('./routes/user'));
app.use('/api/v1/weather', require('./routes/weather'));
app.use('/api/v1/client', require('./routes/client'));
app.use('/api/v1/pay', require('./routes/pay'));
app.use('/api/admin', require('./routes/admin'));

/* ------------------------------ 管理后台页面 ------------------------------ */
const publicDir = path.join(__dirname, '..', 'public');
const adminDir = path.join(publicDir, 'admin');
const adminIndex = path.join(adminDir, 'index.html');
// 静态资源优先（admin.css / admin.js 等）；index:false 关闭默认首页，redirect:false 关闭目录 301 跳转
app.use('/admin', express.static(adminDir, { index: false, redirect: false }));
// 访问 /admin 或 /admin/ 直接返回页面
app.get(['/admin', '/admin/'], (_req, res) => res.sendFile(adminIndex));
app.get('/', (_req, res) => res.redirect('/admin'));

/* ------------------------------ 404 与错误 ------------------------------ */
app.use((req, res) => {
  res.status(404).json({ code: 4040, message: `接口不存在：${req.method} ${req.originalUrl}`, data: null });
});
app.use(errorHandler);

/* ------------------------------ 启动 ------------------------------ */
let server = null;
let cron = null;

async function start() {
  const problems = validate();
  if (problems.length) {
    console.error('\n[启动失败] 配置校验未通过：');
    problems.forEach((p) => console.error('  - ' + p));
    console.error('\n请检查 server/.env，参考 server/.env.example\n');
    process.exit(1);
  }

  await migrate();
  console.log(`[db] 驱动=${db.driver} 表结构已就绪`);

  await settings.load(true);
  console.log('[settings] 系统配置已加载');

  await ensureAdmin();

  // 定时任务：每小时清理过期 token / 登录失败记录 / VIP 过期
  cron = setInterval(async () => {
    try {
      const t = await auth.purgeExpired();
      const f = await auth.purgeLoginFails();
      const v = await users.expireVip();
      if (t || f || v) console.log(`[cron] 清理 token=${t} 登录失败=${f} VIP过期=${v}`);
    } catch (e) {
      console.error('[cron] 失败:', e.message);
    }
  }, 3600000);
  cron.unref();

  server = app.listen(env.port, () => {
    console.log(`\n小王智能桌面 云端服务已启动`);
    console.log(`  本地访问:   http://127.0.0.1:${env.port}`);
    console.log(`  管理后台:   http://127.0.0.1:${env.port}/admin`);
    console.log(`  健康检查:   http://127.0.0.1:${env.port}/health`);
    console.log(`  客户端填:   cloud.baseUrl = ${env.publicBaseUrl || 'https://你的域名'}\n`);
  });
}

/** 首次启动自动创建初始管理员 */
async function ensureAdmin() {
  const exists = await db.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  if (exists) return;
  const { account, password, nickname } = env.admin;
  if (!password) {
    console.warn('[admin] 未配置 ADMIN_PASSWORD，已跳过创建初始管理员；请执行 npm run reset-admin');
    return;
  }
  const now = new Date().toISOString();
  const { hashPassword } = require('./lib/crypto');
  const r = await db.run(
    `INSERT INTO users (account, password_hash, nickname, role, status, energy, plan, registered_at, created_at, updated_at)
     VALUES (?, ?, ?, 'admin', 'active', 0, 'lifetime', ?, ?, ?)`,
    [account.toLowerCase(), hashPassword(password), nickname, now, now, now]
  );
  console.log(`[admin] 已创建初始管理员：${account}（id=${r.insertId}）`);
}

async function shutdown(sig) {
  console.log(`\n[${sig}] 正在关闭服务…`);
  if (cron) clearInterval(cron);
  if (server) await new Promise((r) => server.close(r));
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));

if (require.main === module) {
  start().catch((e) => {
    console.error('[启动异常]', e);
    process.exit(1);
  });
}

module.exports = { app, start };
