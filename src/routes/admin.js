'use strict';

/**
 * 管理端路由：/api/admin/*
 * 全部接口要求 role=admin 且使用 admin 通道 token。
 * 写操作一律记审计日志（audit_logs）。
 */

const express = require('express');
const { z } = require('zod');

const { db, toJson, fromJson, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap, errors } = require('../lib/respond');
const auth = require('../lib/auth');
const settings = require('../lib/settings');
const users = require('../lib/users');
const llm = require('../lib/llm');
const { audit } = require('../lib/audit');
const { hashPassword, redeemCode } = require('../lib/crypto');
const { deliver } = require('./pay');

const router = express.Router();
router.use(auth.requireAdmin);

/* ============================ 数据看板 ============================ */
router.get('/stats', wrap(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const todayStart = today + 'T00:00:00.000Z';
  const d7 = new Date(Date.now() - 7 * 86400000).toISOString();
  const d30 = new Date(Date.now() - 30 * 86400000).toISOString();

  const one = async (sql, p = []) => Number((await db.get(sql, p))?.c || 0);

  const [
    totalUsers, activeUsers, vipUsers, disabledUsers, newToday, new7, new30,
    dau, active7, aiToday, ai7, aiFailToday, energyOut7, onlineNow,
  ] = await Promise.all([
    one('SELECT COUNT(*) c FROM users'),
    one("SELECT COUNT(*) c FROM users WHERE status = 'active'"),
    one('SELECT COUNT(*) c FROM users WHERE vip = 1'),
    one("SELECT COUNT(*) c FROM users WHERE status = 'disabled'"),
    one('SELECT COUNT(*) c FROM users WHERE registered_at >= ?', [todayStart]),
    one('SELECT COUNT(*) c FROM users WHERE registered_at >= ?', [d7]),
    one('SELECT COUNT(*) c FROM users WHERE registered_at >= ?', [d30]),
    one('SELECT COUNT(DISTINCT user_id) c FROM ai_logs WHERE created_at >= ?', [todayStart]),
    one('SELECT COUNT(*) c FROM users WHERE last_active_at >= ?', [d7]),
    one('SELECT COUNT(*) c FROM ai_logs WHERE created_at >= ?', [todayStart]),
    one('SELECT COUNT(*) c FROM ai_logs WHERE created_at >= ?', [d7]),
    one('SELECT COUNT(*) c FROM ai_logs WHERE ok = 0 AND created_at >= ?', [todayStart]),
    one('SELECT COALESCE(SUM(ABS(change)),0) c FROM energy_logs WHERE change < 0 AND created_at >= ?', [d7]),
    one('SELECT COUNT(*) c FROM tokens WHERE revoked = 0 AND expires_at > ?', [nowIso()]),
  ]);

  // 近 14 天趋势
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    days.push(d);
  }
  const regRows = await db.query('SELECT substr(registered_at,1,10) d, COUNT(*) c FROM users WHERE registered_at >= ? GROUP BY d', [days[0] + 'T00:00:00.000Z']);
  const aiRows = await db.query('SELECT substr(created_at,1,10) d, COUNT(*) c FROM ai_logs WHERE created_at >= ? GROUP BY d', [days[0] + 'T00:00:00.000Z']);
  const regMap = Object.fromEntries(regRows.map((r) => [r.d, Number(r.c)]));
  const aiMap = Object.fromEntries(aiRows.map((r) => [r.d, Number(r.c)]));

  // 模型分布
  const modelRows = await db.query(
    'SELECT provider, model, COUNT(*) c FROM ai_logs WHERE created_at >= ? GROUP BY provider, model ORDER BY c DESC LIMIT 8',
    [d30]
  );

  // 收入
  const paidSum = await db.get("SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM orders WHERE status = 'paid'");
  const pendingCount = await one("SELECT COUNT(*) c FROM orders WHERE status = 'pending'");

  return ok(res, {
    overview: {
      totalUsers, activeUsers, vipUsers, disabledUsers,
      newToday, new7, new30, dau, active7, onlineNow,
      aiToday, ai7, aiFailToday, energyOut7,
      revenue: Number(paidSum.s || 0), paidOrders: Number(paidSum.c || 0), pendingOrders: pendingCount,
    },
    trend: days.map((d) => ({ date: d, registers: regMap[d] || 0, aiCalls: aiMap[d] || 0 })),
    models: modelRows.map((r) => ({ provider: r.provider, model: r.model, calls: Number(r.c) })),
    llm: llm.resolveConfig(),
  });
}));

/* ============================ 用户管理 ============================ */
router.get('/users', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const vip = String(req.query.vip || '').trim();
  const role = String(req.query.role || '').trim();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
  const offset = (page - 1) * pageSize;

  const where = [];
  const params = [];
  if (q) {
    where.push('(account LIKE ? OR nickname LIKE ? OR phone LIKE ? OR email LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (status) { where.push('status = ?'); params.push(status); }
  if (vip === '1' || vip === '0') { where.push('vip = ?'); params.push(Number(vip)); }
  if (role) { where.push('role = ?'); params.push(role); }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = Number((await db.get(`SELECT COUNT(*) c FROM users ${whereSql}`, params))?.c || 0);
  const rows = await db.query(
    `SELECT * FROM users ${whereSql} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return ok(res, {
    total, page, pageSize,
    users: rows.map((u) => ({
      ...users.publicUser(u),
      remark: u.remark,
      lastLoginIp: u.last_login_ip,
      lastActiveAt: u.last_active_at,
      createdAt: u.created_at,
      updatedAt: u.updated_at,
    })),
  });
}));

router.get('/users/:id', wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  const energyLogs = await db.query('SELECT change, balance, reason, ref, operator, remark, created_at FROM energy_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]);
  const aiLogs = await db.query('SELECT id, kind, provider, model, energy_cost, tokens_in, tokens_out, latency_ms, ok, error, created_at FROM ai_logs WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]);
  const orders = await db.query('SELECT order_no, plan, amount, status, created_at, paid_at FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 30', [u.id]);
  const sessions = await db.query('SELECT session_id, kind, title, created_at, updated_at FROM ai_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 20', [u.id]);
  const devices = await db.query('SELECT id, kind, user_agent, ip, expires_at, revoked, created_at FROM tokens WHERE user_id = ? ORDER BY id DESC LIMIT 20', [u.id]);

  return ok(res, {
    user: { ...users.publicUser(u), remark: u.remark, lastLoginIp: u.last_login_ip, lastActiveAt: u.last_active_at, createdAt: u.created_at },
    energyLogs: energyLogs.map((r) => ({ change: r.change, balance: r.balance, reason: r.reason, ref: r.ref, operator: r.operator, remark: r.remark, createdAt: r.created_at })),
    aiLogs: aiLogs.map((r) => ({ id: r.id, kind: r.kind, provider: r.provider, model: r.model, energyCost: r.energy_cost, tokensIn: r.tokens_in, tokensOut: r.tokens_out, latencyMs: r.latency_ms, ok: !!r.ok, error: r.error, createdAt: r.created_at })),
    orders: orders.map((r) => ({ orderNo: r.order_no, plan: r.plan, amount: r.amount, status: r.status, createdAt: r.created_at, paidAt: r.paid_at })),
    sessions: sessions.map((r) => ({ sessionId: r.session_id, kind: r.kind, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at })),
    devices: devices.map((r) => ({ id: r.id, kind: r.kind, userAgent: r.user_agent, ip: r.ip, expiresAt: r.expires_at, revoked: !!r.revoked, createdAt: r.created_at })),
  });
}));

const createUserSchema = z.object({
  account: z.string().trim().min(3).max(64),
  password: z.string().min(6).max(64),
  nickname: z.string().trim().max(64).optional().default(''),
  role: z.enum(['user', 'admin']).optional().default('user'),
  energy: z.number().int().min(0).optional().default(0),
  vipDays: z.number().int().min(0).optional().default(0),
  remark: z.string().max(500).optional().default(''),
});

router.post('/users', wrap(async (req, res) => {
  const body = createUserSchema.parse(req.body || {});
  const account = body.account.toLowerCase();
  if (await db.get('SELECT id FROM users WHERE account = ?', [account])) throw errors.badRequest('账号已存在');
  const now = nowIso();
  const r = await db.run(
    `INSERT INTO users (account, password_hash, nickname, role, status, energy, plan, remark, registered_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', 0, 'free', ?, ?, ?, ?)`,
    [account, hashPassword(body.password), body.nickname || account, body.role, body.remark, now, now, now]
  );
  if (body.energy > 0) {
    await users.changeEnergy(r.insertId, body.energy, { reason: 'admin_grant', operator: req.admin.account, remark: '创建账号赠送' });
  }
  if (body.vipDays > 0) await users.grantVip(r.insertId, body.vipDays, { operator: req.admin.account });
  await audit(req, 'user.create', 'user', r.insertId, { account, role: body.role, energy: body.energy, vipDays: body.vipDays });
  const u = await db.get('SELECT * FROM users WHERE id = ?', [r.insertId]);
  return ok(res, { user: users.publicUser(u) }, 201);
}));

const patchUserSchema = z.object({
  nickname: z.string().trim().max(64).optional(),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().max(128).optional(),
  remark: z.string().max(500).optional(),
  quotaTotal: z.number().int().min(0).optional(),
  quotaUsed: z.number().int().min(0).optional(),
});

router.patch('/users/:id', wrap(async (req, res) => {
  const body = patchUserSchema.parse(req.body || {});
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');

  const sets = [];
  const params = [];
  if (body.nickname !== undefined) { sets.push('nickname = ?'); params.push(body.nickname); }
  if (body.phone !== undefined) { sets.push('phone = ?'); params.push(body.phone); }
  if (body.email !== undefined) { sets.push('email = ?'); params.push(body.email); }
  if (body.remark !== undefined) { sets.push('remark = ?'); params.push(body.remark); }
  if (body.quotaTotal !== undefined) { sets.push('quota_total = ?'); params.push(body.quotaTotal); }
  if (body.quotaUsed !== undefined) { sets.push('quota_used = ?'); params.push(body.quotaUsed); }
  if (!sets.length) throw errors.badRequest('没有需要更新的字段');
  sets.push('updated_at = ?'); params.push(nowIso()); params.push(u.id);
  await db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
  await audit(req, 'user.update', 'user', u.id, body);
  const fresh = await db.get('SELECT * FROM users WHERE id = ?', [u.id]);
  return ok(res, { user: users.publicUser(fresh) });
}));

/** 封禁 / 解封 */
router.post('/users/:id/status', wrap(async (req, res) => {
  const status = String((req.body && req.body.status) || '');
  if (!['active', 'disabled'].includes(status)) throw errors.badRequest('status 必须是 active 或 disabled');
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  if (u.id === req.admin.id && status === 'disabled') throw errors.badRequest('不能停用自己的账号');
  await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', [status, nowIso(), u.id]);
  if (status === 'disabled') await auth.revokeAll(u.id);
  await audit(req, status === 'disabled' ? 'user.disable' : 'user.enable', 'user', u.id, { account: u.account });
  return ok(res, { id: u.id, status });
}));

/** 重置密码 */
router.post('/users/:id/reset-password', wrap(async (req, res) => {
  const pwd = String((req.body && req.body.password) || '').trim();
  if (pwd.length < 6) throw errors.badRequest('新密码至少 6 位');
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(pwd), nowIso(), u.id]);
  await auth.revokeAll(u.id, 'client');
  await audit(req, 'user.reset_password', 'user', u.id, { account: u.account });
  return ok(res, { id: u.id, reset: true });
}));

/** 设为管理员 / 取消管理员 */
router.post('/users/:id/role', wrap(async (req, res) => {
  const role = String((req.body && req.body.role) || '');
  if (!['user', 'admin'].includes(role)) throw errors.badRequest('role 必须是 user 或 admin');
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  if (u.id === req.admin.id && role !== 'admin') throw errors.badRequest('不能取消自己的管理员权限');
  await db.run('UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [role, nowIso(), u.id]);
  await auth.revokeAll(u.id, 'admin');
  await audit(req, 'user.role', 'user', u.id, { account: u.account, role });
  return ok(res, { id: u.id, role });
}));

/** 踢下线（撤销全部设备 token） */
router.post('/users/:id/kick', wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  await auth.revokeAll(u.id);
  await audit(req, 'user.kick', 'user', u.id, { account: u.account });
  return ok(res, { id: u.id, kicked: true });
}));

/** 删除用户（连同关联数据） */
router.delete('/users/:id', wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  if (u.id === req.admin.id) throw errors.badRequest('不能删除自己的账号');
  await db.transaction(async (t) => {
    await t.run('DELETE FROM ai_messages WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM ai_sessions WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM ai_logs WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM energy_logs WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM sync_data WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM tokens WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM orders WHERE user_id = ?', [u.id]);
    await t.run('DELETE FROM users WHERE id = ?', [u.id]);
  });
  await audit(req, 'user.delete', 'user', u.id, { account: u.account });
  return ok(res, { id: u.id, deleted: true });
}));

/* ============================ 能量与额度 ============================ */
const energySchema = z.object({
  delta: z.number().int().refine((n) => n !== 0, '变动值不能为 0'),
  remark: z.string().max(200).optional().default(''),
});

router.post('/users/:id/energy', wrap(async (req, res) => {
  const body = energySchema.parse(req.body || {});
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  const balance = await users.changeEnergy(u.id, body.delta, {
    reason: 'admin_grant',
    operator: req.admin.account,
    remark: body.remark || (body.delta > 0 ? '管理员发放' : '管理员扣减'),
  });
  await audit(req, 'energy.adjust', 'user', u.id, { account: u.account, delta: body.delta, balance, remark: body.remark });
  return ok(res, { id: u.id, energy: balance });
}));

/** 批量发放能量（按条件） */
const batchEnergySchema = z.object({
  delta: z.number().int().min(1),
  remark: z.string().max(200).optional().default('批量发放'),
  scope: z.enum(['all', 'active', 'vip', 'free']).optional().default('active'),
});

router.post('/energy/batch', wrap(async (req, res) => {
  const body = batchEnergySchema.parse(req.body || {});
  let sql = 'SELECT id FROM users WHERE status = ?';
  const params = ['active'];
  if (body.scope === 'vip') sql += ' AND vip = 1';
  if (body.scope === 'free') sql += ' AND vip = 0';
  if (body.scope === 'all') { sql = 'SELECT id FROM users'; params.length = 0; }
  const rows = await db.query(sql, params);
  let done = 0;
  for (const r of rows) {
    try {
      await users.changeEnergy(r.id, body.delta, { reason: 'admin_grant', operator: req.admin.account, remark: body.remark });
      done++;
    } catch (e) { console.error('[energy/batch]', r.id, e.message); }
  }
  await audit(req, 'energy.batch', 'users', '', { delta: body.delta, scope: body.scope, count: done });
  return ok(res, { total: rows.length, granted: done });
}));

router.get('/energy/logs', wrap(async (req, res) => {
  const userId = req.query.userId ? parseInt(req.query.userId, 10) : null;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;
  const where = userId ? 'WHERE e.user_id = ?' : '';
  const params = userId ? [userId] : [];
  const total = Number((await db.get(`SELECT COUNT(*) c FROM energy_logs e ${where}`, params))?.c || 0);
  const rows = await db.query(
    `SELECT e.id, e.user_id, u.account, e.change, e.balance, e.reason, e.ref, e.operator, e.remark, e.created_at
     FROM energy_logs e LEFT JOIN users u ON u.id = e.user_id
     ${where} ORDER BY e.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return ok(res, {
    total, page, pageSize,
    logs: rows.map((r) => ({ id: r.id, userId: r.user_id, account: r.account || '(已删除)', change: r.change, balance: r.balance, reason: r.reason, ref: r.ref, operator: r.operator, remark: r.remark, createdAt: r.created_at })),
  });
}));

/* ============================ VIP ============================ */
router.post('/users/:id/vip', wrap(async (req, res) => {
  const days = Math.max(0, parseInt((req.body && req.body.days) || 0, 10));
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  const r = await users.grantVip(u.id, days, { operator: req.admin.account, remark: (req.body && req.body.remark) || '' });
  await audit(req, 'vip.grant', 'user', u.id, { account: u.account, days, expireAt: r.vipExpireAt });
  return ok(res, { id: u.id, ...r });
}));

router.delete('/users/:id/vip', wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) throw errors.notFound('用户不存在');
  await users.revokeVip(u.id);
  await audit(req, 'vip.revoke', 'user', u.id, { account: u.account });
  return ok(res, { id: u.id, vip: false });
}));

/* ============================ AI 日志 ============================ */
router.get('/ai/logs', wrap(async (req, res) => {
  const userId = req.query.userId ? parseInt(req.query.userId, 10) : null;
  const kind = String(req.query.kind || '').trim();
  const onlyFail = req.query.fail === '1';
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;

  const where = [];
  const params = [];
  if (userId) { where.push('l.user_id = ?'); params.push(userId); }
  if (kind) { where.push('l.kind = ?'); params.push(kind); }
  if (onlyFail) where.push('l.ok = 0');
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = Number((await db.get(`SELECT COUNT(*) c FROM ai_logs l ${whereSql}`, params))?.c || 0);
  const rows = await db.query(
    `SELECT l.*, u.account FROM ai_logs l LEFT JOIN users u ON u.id = l.user_id
     ${whereSql} ORDER BY l.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return ok(res, {
    total, page, pageSize,
    logs: rows.map((r) => ({
      id: r.id, userId: r.user_id, account: r.account || '(已删除)', kind: r.kind, provider: r.provider, model: r.model,
      deepThink: !!r.deep_think, onlineSearch: !!r.online_search, promptChars: r.prompt_chars, replyChars: r.reply_chars,
      tokensIn: r.tokens_in, tokensOut: r.tokens_out, energyCost: r.energy_cost, latencyMs: r.latency_ms,
      ok: !!r.ok, error: r.error, ip: r.ip, createdAt: r.created_at,
    })),
  });
}));

/* ============================ 系统配置 ============================ */
router.get('/settings', wrap(async (_req, res) => {
  await settings.load(true);
  return ok(res, {
    settings: settings.exportAll({ mask: true }),
    providers: llm.listProviders(),
    llm: (() => { const c = llm.resolveConfig(); return { provider: c.provider, label: c.label, baseUrl: c.baseUrl, model: c.model, hasKey: !!c.apiKey }; })(),
  });
}));

router.put('/settings', wrap(async (req, res) => {
  const body = (req.body && req.body.settings) || {};
  const patch = {};
  for (const k of Object.keys(settings.DEFAULTS)) {
    if (!(k in body)) continue;
    let v = body[k];
    // 掩码值不覆盖真实密钥（后台回显形如 sk-t****cdef）
    if (settings.SECRET_KEYS.has(k) && typeof v === 'string' && settings.isMasked(v)) continue;
    patch[k] = v;
  }
  await settings.setMany(patch, req.admin.account);
  await settings.load(true);
  await audit(req, 'settings.update', 'settings', '', Object.keys(patch));
  return ok(res, { settings: settings.exportAll({ mask: true }) });
}));

/** 清空指定密钥 */
router.delete('/settings/:key', wrap(async (req, res) => {
  const key = req.params.key;
  if (!(key in settings.DEFAULTS)) throw errors.badRequest('未知的配置项');
  await settings.set(key, '', req.admin.account);
  await audit(req, 'settings.clear', 'settings', key, {});
  return ok(res, { key, cleared: true });
}));

/* ============================ 公告 ============================ */
router.get('/announcements', wrap(async (_req, res) => {
  const rows = await db.query('SELECT * FROM announcements ORDER BY pinned DESC, id DESC LIMIT 100');
  return ok(res, { list: rows.map((r) => ({ id: r.id, title: r.title, body: r.body, level: r.level, enabled: !!r.enabled, pinned: !!r.pinned, startAt: r.start_at, endAt: r.end_at, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at })) });
}));

const annSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(5000).optional().default(''),
  level: z.enum(['info', 'warn', 'urgent']).optional().default('info'),
  enabled: z.boolean().optional().default(true),
  pinned: z.boolean().optional().default(false),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
});

router.post('/announcements', wrap(async (req, res) => {
  const body = annSchema.parse(req.body || {});
  const now = nowIso();
  const r = await db.run(
    'INSERT INTO announcements (title, body, level, enabled, pinned, start_at, end_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [body.title, body.body, body.level, body.enabled ? 1 : 0, body.pinned ? 1 : 0, body.startAt || null, body.endAt || null, req.admin.account, now, now]
  );
  await audit(req, 'announcement.create', 'announcement', r.insertId, { title: body.title });
  return ok(res, { id: r.insertId }, 201);
}));

router.put('/announcements/:id', wrap(async (req, res) => {
  const body = annSchema.partial().parse(req.body || {});
  const cur = await db.get('SELECT * FROM announcements WHERE id = ?', [req.params.id]);
  if (!cur) throw errors.notFound('公告不存在');
  const now = nowIso();
  await db.run(
    'UPDATE announcements SET title = ?, body = ?, level = ?, enabled = ?, pinned = ?, start_at = ?, end_at = ?, updated_at = ? WHERE id = ?',
    [
      body.title ?? cur.title,
      body.body ?? cur.body,
      body.level ?? cur.level,
      body.enabled === undefined ? cur.enabled : (body.enabled ? 1 : 0),
      body.pinned === undefined ? cur.pinned : (body.pinned ? 1 : 0),
      body.startAt === undefined ? cur.start_at : (body.startAt || null),
      body.endAt === undefined ? cur.end_at : (body.endAt || null),
      now, cur.id,
    ]
  );
  await audit(req, 'announcement.update', 'announcement', cur.id, body);
  return ok(res, { id: cur.id, updated: true });
}));

router.delete('/announcements/:id', wrap(async (req, res) => {
  await db.run('DELETE FROM announcements WHERE id = ?', [req.params.id]);
  await audit(req, 'announcement.delete', 'announcement', req.params.id, {});
  return ok(res, { deleted: true });
}));

/* ============================ 版本管理 ============================ */
router.get('/versions', wrap(async (_req, res) => {
  const rows = await db.query('SELECT * FROM app_versions ORDER BY id DESC LIMIT 100');
  return ok(res, { list: rows.map((r) => ({ id: r.id, version: r.version, platform: r.platform, channel: r.channel, forceUpdate: !!r.force_update, minVersion: r.min_version, title: r.title, changelog: r.changelog, downloadUrl: r.download_url, size: r.size, sha256: r.sha256, enabled: !!r.enabled, createdAt: r.created_at })) });
}));

const versionSchema = z.object({
  version: z.string().trim().min(1).max(32),
  platform: z.string().max(16).optional().default('win'),
  channel: z.enum(['stable', 'beta']).optional().default('stable'),
  forceUpdate: z.boolean().optional().default(false),
  minVersion: z.string().max(32).optional().default(''),
  title: z.string().max(200).optional().default(''),
  changelog: z.string().max(5000).optional().default(''),
  downloadUrl: z.string().max(500).optional().default(''),
  size: z.number().int().min(0).optional().default(0),
  sha256: z.string().max(128).optional().default(''),
  enabled: z.boolean().optional().default(true),
});

router.post('/versions', wrap(async (req, res) => {
  const body = versionSchema.parse(req.body || {});
  if (await db.get('SELECT id FROM app_versions WHERE version = ?', [body.version])) throw errors.badRequest('该版本号已存在');
  const r = await db.run(
    'INSERT INTO app_versions (version, platform, channel, force_update, min_version, title, changelog, download_url, size, sha256, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [body.version, body.platform, body.channel, body.forceUpdate ? 1 : 0, body.minVersion, body.title, body.changelog, body.downloadUrl, body.size, body.sha256, body.enabled ? 1 : 0, nowIso()]
  );
  await audit(req, 'version.create', 'version', r.insertId, { version: body.version });
  return ok(res, { id: r.insertId }, 201);
}));

router.put('/versions/:id', wrap(async (req, res) => {
  const body = versionSchema.partial().parse(req.body || {});
  const cur = await db.get('SELECT * FROM app_versions WHERE id = ?', [req.params.id]);
  if (!cur) throw errors.notFound('版本不存在');
  await db.run(
    'UPDATE app_versions SET force_update = ?, min_version = ?, title = ?, changelog = ?, download_url = ?, size = ?, sha256 = ?, enabled = ? WHERE id = ?',
    [
      body.forceUpdate === undefined ? cur.force_update : (body.forceUpdate ? 1 : 0),
      body.minVersion ?? cur.min_version,
      body.title ?? cur.title,
      body.changelog ?? cur.changelog,
      body.downloadUrl ?? cur.download_url,
      body.size ?? cur.size,
      body.sha256 ?? cur.sha256,
      body.enabled === undefined ? cur.enabled : (body.enabled ? 1 : 0),
      cur.id,
    ]
  );
  await audit(req, 'version.update', 'version', cur.id, body);
  return ok(res, { id: cur.id, updated: true });
}));

router.delete('/versions/:id', wrap(async (req, res) => {
  await db.run('DELETE FROM app_versions WHERE id = ?', [req.params.id]);
  await audit(req, 'version.delete', 'version', req.params.id, {});
  return ok(res, { deleted: true });
}));

/* ============================ 订单 ============================ */
router.get('/orders', wrap(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;
  const where = status ? 'WHERE o.status = ?' : '';
  const params = status ? [status] : [];
  const total = Number((await db.get(`SELECT COUNT(*) c FROM orders o ${where}`, params))?.c || 0);
  const rows = await db.query(
    `SELECT o.*, u.account FROM orders o LEFT JOIN users u ON u.id = o.user_id ${where} ORDER BY o.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return ok(res, {
    total, page, pageSize,
    orders: rows.map((r) => ({ id: r.id, orderNo: r.order_no, userId: r.user_id, account: r.account || '(已删除)', plan: r.plan, amount: r.amount, status: r.status, payChannel: r.pay_channel, energyGrant: r.energy_grant, vipDays: r.vip_days, remark: r.remark, paidAt: r.paid_at, createdAt: r.created_at })),
  });
}));

/* ============================ 兑换码 ============================ */
router.get('/redeem-codes', wrap(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const batch = String(req.query.batch || '').trim();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 50));
  const offset = (page - 1) * pageSize;
  const where = [];
  const params = [];
  if (status) { where.push('c.status = ?'); params.push(status); }
  if (batch) { where.push('c.batch = ?'); params.push(batch); }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = Number((await db.get(`SELECT COUNT(*) c FROM redeem_codes c ${whereSql}`, params))?.c || 0);
  const rows = await db.query(
    `SELECT c.*, u.account AS used_account FROM redeem_codes c LEFT JOIN users u ON u.id = c.used_by
     ${whereSql} ORDER BY c.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return ok(res, {
    total, page, pageSize,
    codes: rows.map((r) => ({ id: r.id, code: r.code, type: r.type, value: r.value, status: r.status, usedBy: r.used_by, usedAccount: r.used_account, usedAt: r.used_at, expiresAt: r.expires_at, batch: r.batch, remark: r.remark, createdAt: r.created_at })),
  });
}));

const genCodesSchema = z.object({
  type: z.enum(['energy', 'vip']).default('energy'),
  value: z.number().int().min(1),
  count: z.number().int().min(1).max(500).default(10),
  batch: z.string().max(64).optional().default(''),
  expiresAt: z.string().nullable().optional(),
  remark: z.string().max(200).optional().default(''),
});

router.post('/redeem-codes', wrap(async (req, res) => {
  const body = genCodesSchema.parse(req.body || {});
  const batch = body.batch || `B${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  const now = nowIso();
  const created = [];
  await db.transaction(async (t) => {
    for (let i = 0; i < body.count; i++) {
      const code = redeemCode(16);
      await t.run(
        'INSERT INTO redeem_codes (code, type, value, status, expires_at, batch, remark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [code, body.type, body.value, 'unused', body.expiresAt || null, batch, body.remark, now]
      );
      created.push(code);
    }
  });
  await audit(req, 'redeem.generate', 'redeem', batch, { type: body.type, value: body.value, count: body.count });
  return ok(res, { batch, codes: created }, 201);
}));

router.post('/redeem-codes/:id/disable', wrap(async (req, res) => {
  const c = await db.get('SELECT * FROM redeem_codes WHERE id = ?', [req.params.id]);
  if (!c) throw errors.notFound('兑换码不存在');
  if (c.status === 'used') throw errors.badRequest('已使用的兑换码不可作废');
  await db.run("UPDATE redeem_codes SET status = 'disabled' WHERE id = ?", [c.id]);
  await audit(req, 'redeem.disable', 'redeem', c.code, {});
  return ok(res, { id: c.id, status: 'disabled' });
}));

/* ============================ 审计日志 ============================ */
router.get('/audit-logs', wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;
  const action = String(req.query.action || '').trim();
  const where = action ? 'WHERE action LIKE ?' : '';
  const params = action ? [`%${action}%`] : [];
  const total = Number((await db.get(`SELECT COUNT(*) c FROM audit_logs ${where}`, params))?.c || 0);
  const rows = await db.query(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}`, params);
  return ok(res, {
    total, page, pageSize,
    logs: rows.map((r) => ({ id: r.id, adminId: r.admin_id, adminAccount: r.admin_account, action: r.action, target: r.target, targetId: r.target_id, detail: r.detail, ip: r.ip, createdAt: r.created_at })),
  });
}));

/* ============================ 运维操作 ============================ */
router.post('/ops/cleanup', wrap(async (req, res) => {
  const tokens = await auth.purgeExpired();
  const fails = await auth.purgeLoginFails();
  const vip = await users.expireVip();
  await audit(req, 'ops.cleanup', 'system', '', { tokens, fails, vip });
  return ok(res, { tokensPurged: tokens, loginFailsPurged: fails, vipExpired: vip });
}));

router.post('/ops/maintenance', wrap(async (req, res) => {
  const on = !!(req.body && req.body.on);
  const msg = String((req.body && req.body.message) || '');
  await settings.set('maintenance_mode', on, req.admin.account);
  if (msg) await settings.set('maintenance_message', msg, req.admin.account);
  await audit(req, 'ops.maintenance', 'system', '', { on, message: msg });
  return ok(res, { maintenance: on });
}));

router.get('/ops/info', wrap(async (_req, res) => {
  const mem = process.memoryUsage();
  let dbSize = null;
  if (db.driver === 'sqlite') {
    const fs = require('fs');
    const path = require('path');
    try { dbSize = fs.statSync(path.resolve(env.db.sqlitePath)).size; } catch (_) { /* ignore */ }
  }
  return ok(res, {
    node: process.version,
    platform: process.platform,
    uptimeSec: Math.round(process.uptime()),
    memoryMB: Math.round(mem.rss / 1048576),
    dbDriver: db.driver,
    dbSize,
    env: env.nodeEnv,
  });
}));

module.exports = router;
