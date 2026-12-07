'use strict';

/**
 * 认证路由：/api/v1/auth/*
 *   POST /auth/register   注册（可选开放）
 *   POST /auth/login      登录换 token（客户端 config.json → cloud.endpoints.login）
 *   POST /auth/logout     退出（撤销当前 token）
 *   GET  /auth/profile    当前用户信息
 *   POST /auth/password   修改密码
 *   POST /auth/admin-login 管理后台登录（要求 role=admin）
 */

const express = require('express');
const { z } = require('zod');

const { db, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap, errors } = require('../lib/respond');
const auth = require('../lib/auth');
const settings = require('../lib/settings');
const users = require('../lib/users');
const { hashPassword, verifyPassword } = require('../lib/crypto');
const { audit } = require('../lib/audit');

const router = express.Router();

const registerSchema = z.object({
  account: z.string().trim().min(3, '账号至少 3 位').max(64),
  password: z.string().min(6, '密码至少 6 位').max(64),
  nickname: z.string().trim().max(64).optional().default(''),
  phone: z.string().trim().max(32).optional().default(''),
  email: z.string().trim().max(128).optional().default(''),
});
const loginSchema = z.object({
  account: z.string().trim().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码'),
});
const passwordSchema = z.object({
  oldPassword: z.string().min(1),
  newPassword: z.string().min(6, '新密码至少 6 位').max(64),
});

/** 登录失败限流（按账号 + IP） */
async function checkLoginFails(account, ip) {
  const limit = settings.getNumber('login_fail_limit', env.limits.loginFailLimit);
  const windowMin = env.limits.loginFailWindowMin;
  const cutoff = new Date(Date.now() - windowMin * 60000).toISOString();
  const row = await db.get(
    'SELECT COUNT(*) AS c FROM login_fails WHERE account = ? AND created_at > ?',
    [account, cutoff]
  );
  const ipRow = await db.get(
    'SELECT COUNT(*) AS c FROM login_fails WHERE ip = ? AND created_at > ?',
    [ip, cutoff]
  );
  if (Number(row.c) >= limit || Number(ipRow.c) >= limit * 4) {
    throw errors.tooMany(`登录失败次数过多，请 ${windowMin} 分钟后再试`);
  }
}
async function recordFail(account, ip) {
  await db.run('INSERT INTO login_fails (account, ip, created_at) VALUES (?, ?, ?)', [account, ip, nowIso()]);
}
async function clearFails(account) {
  await db.run('DELETE FROM login_fails WHERE account = ?', [account]);
}

/* ------------------------------ 注册 ------------------------------ */
router.post('/register', wrap(async (req, res) => {
  if (!settings.getBool('allow_register', env.signup.allow)) {
    throw errors.forbidden('当前未开放注册，请联系管理员开通账号');
  }
  const body = registerSchema.parse(req.body || {});
  const account = body.account.toLowerCase();

  const exists = await db.get('SELECT id FROM users WHERE account = ?', [account]);
  if (exists) throw errors.badRequest('该账号已被注册');

  const now = nowIso();
  const signupEnergy = settings.getNumber('signup_energy', env.signup.energy);

  const userId = await db.transaction(async (t) => {
    const r = await t.run(
      `INSERT INTO users (account, password_hash, nickname, phone, email, role, status, vip, energy, quota_total, quota_used,
        plan, registered_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'user', 'active', 0, 0, 0, 0, 'free', ?, ?, ?)`,
      [account, hashPassword(body.password), body.nickname || body.account, body.phone, body.email, now, now, now]
    );
    const id = r.insertId;
    if (signupEnergy > 0) {
      await users.changeEnergy(id, signupEnergy, { reason: 'signup', remark: '新用户赠送能量' }, t);
    }
    return id;
  });

  const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
  const tk = await auth.issue(user, { kind: 'client', req });
  return ok(res, { token: tk.token, expiresAt: tk.expiresAt, vip: false, user: users.publicUser(user) }, 201);
}));

/* ------------------------------ 登录 ------------------------------ */
router.post('/login', wrap(async (req, res) => {
  const body = loginSchema.parse(req.body || {});
  const account = body.account.toLowerCase();
  const ip = req.clientIp || '';

  await checkLoginFails(account, ip);

  const user = await db.get('SELECT * FROM users WHERE account = ?', [account]);
  if (!user || !verifyPassword(body.password, user.password_hash)) {
    await recordFail(account, ip);
    throw errors.unauthorized('账号或密码错误');
  }
  if (user.status !== 'active') throw errors.forbidden('账号已被停用，请联系管理员');

  await clearFails(account);
  await db.run('UPDATE users SET last_login_at = ?, last_login_ip = ?, last_active_at = ? WHERE id = ?',
    [nowIso(), ip, nowIso(), user.id]);

  // 每日免费能量（登录时顺带发放）
  try { await users.grantDailyFree(user.id); } catch (e) { console.error('[auth] 每日能量发放失败:', e.message); }

  const fresh = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
  const tk = await auth.issue(fresh, { kind: 'client', req });

  return ok(res, {
    token: tk.token,
    expiresAt: tk.expiresAt,
    vip: users.isVipValid(fresh),
    vipExpireAt: fresh.vip_expire_at || null,
    energy: fresh.energy,
    nickname: fresh.nickname || fresh.account,
    avatar: fresh.avatar || '',
    user: users.publicUser(fresh),
  });
}));

/* ------------------------------ 管理后台登录 ------------------------------ */
router.post('/admin-login', wrap(async (req, res) => {
  const body = loginSchema.parse(req.body || {});
  const account = body.account.toLowerCase();
  const ip = req.clientIp || '';

  await checkLoginFails(account, ip);

  const user = await db.get('SELECT * FROM users WHERE account = ?', [account]);
  if (!user || !verifyPassword(body.password, user.password_hash)) {
    await recordFail(account, ip);
    throw errors.unauthorized('账号或密码错误');
  }
  if (user.role !== 'admin') {
    await recordFail(account, ip);
    throw errors.forbidden('该账号不是管理员');
  }
  if (user.status !== 'active') throw errors.forbidden('账号已被停用');

  await clearFails(account);
  await db.run('UPDATE users SET last_login_at = ?, last_login_ip = ? WHERE id = ?', [nowIso(), ip, user.id]);

  const tk = await auth.issue(user, { kind: 'admin', req });
  await audit(
    { admin: { id: user.id, account: user.account }, clientIp: ip },
    'admin.login', 'user', user.id, '管理后台登录'
  );

  return ok(res, {
    token: tk.token,
    expiresAt: tk.expiresAt,
    account: user.account,
    nickname: user.nickname || user.account,
    role: user.role,
  });
}));

/* ------------------------------ 退出 ------------------------------ */
router.post('/logout', auth.requireAny, wrap(async (req, res) => {
  const token = auth.extract(req);
  if (token) await auth.revoke(token);
  return ok(res, { loggedOut: true });
}));

/* ------------------------------ 当前用户 ------------------------------ */
router.get('/profile', auth.requireAny, wrap(async (req, res) => {
  const fresh = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  return ok(res, { user: users.publicUser(fresh) });
}));

/* ------------------------------ 改密码 ------------------------------ */
router.post('/password', auth.requireAny, wrap(async (req, res) => {
  const body = passwordSchema.parse(req.body || {});
  const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPassword(body.oldPassword, user.password_hash)) throw errors.badRequest('原密码不正确');
  await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [hashPassword(body.newPassword), nowIso(), user.id]);
  // 改密后其它设备全部下线（保留当前 token）
  const current = auth.extract(req);
  await db.run('UPDATE tokens SET revoked = 1 WHERE user_id = ? AND token_hash <> ?', [user.id, require('../lib/crypto').sha256(current)]);
  return ok(res, { changed: true });
}));

module.exports = router;
