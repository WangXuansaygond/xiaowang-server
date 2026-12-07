'use strict';

/**
 * 用户业务路由：/api/v1/user/*
 * 严格对齐桌面客户端 src/main/cloud.js 的约定：
 *   GET  /user/quota        → { used, total, vip, expired, remaining }
 *   GET  /user/energy       → { energy, vip }
 *   POST /user/sync/pull    { scope }        → { data }
 *   POST /user/sync/push    { ...payload }   → { ok }
 *   POST /user/upgrade      { plan }         → { orderNo, status, ... }（生成订单，不直接置 VIP）
 *   GET  /user/orders       订单列表
 *   POST /user/redeem       兑换码兑换
 */

const express = require('express');
const { z } = require('zod');

const { db, toJson, fromJson, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap, errors } = require('../lib/respond');
const { requireUser } = require('../lib/auth');
const users = require('../lib/users');
const settings = require('../lib/settings');
const { randomToken } = require('../lib/crypto');

const router = express.Router();

/** 套餐定义（可在后台通过 settings 覆盖价格，这里给默认） */
const PLANS = {
  vip: { label: 'VIP 会员（月）', amount: 990, vipDays: 30, energy: 500 },
  vip_year: { label: 'VIP 会员（年）', amount: 8990, vipDays: 365, energy: 8000 },
  energy: { label: 'AI 能量包（1000）', amount: 990, vipDays: 0, energy: 1000 },
  device: { label: '多设备授权（3 台）', amount: 1990, vipDays: 0, energy: 0 },
  redeem: { label: '兑换码', amount: 0, vipDays: 0, energy: 0 },
};

router.get('/plans', wrap(async (_req, res) => {
  return ok(res, {
    plans: Object.entries(PLANS).map(([key, p]) => ({ key, label: p.label, amount: p.amount, vipDays: p.vipDays, energy: p.energy })),
  });
}));

/* ------------------------------ 额度 ------------------------------ */
router.get('/quota', requireUser, wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  const vip = users.isVipValid(u);
  const total = u.quota_total > 0 ? u.quota_total : null;
  return ok(res, {
    used: u.quota_used,
    total,
    vip,
    expired: u.vip_expire_at || null,
    remaining: total === null ? null : Math.max(0, total - u.quota_used),
    aiCalls: u.ai_calls,
  });
}));

/* ------------------------------ 能量 ------------------------------ */
router.get('/energy', requireUser, wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  return ok(res, { energy: u.energy, vip: users.isVipValid(u) });
}));

/* ------------------------------ 能量流水 ------------------------------ */
router.get('/energy/logs', requireUser, wrap(async (req, res) => {
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const rows = await db.query(
    'SELECT change, balance, reason, ref, remark, created_at FROM energy_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?',
    [req.user.id, limit]
  );
  return ok(res, {
    logs: rows.map((r) => ({ change: r.change, balance: r.balance, reason: r.reason, ref: r.ref, remark: r.remark, createdAt: r.created_at })),
  });
}));

/* ------------------------------ 云同步：拉取 ------------------------------ */
router.post('/sync/pull', requireUser, wrap(async (req, res) => {
  const scope = (req.body && req.body.scope) || 'all';
  const row = await db.get('SELECT version, payload, updated_at FROM sync_data WHERE user_id = ?', [req.user.id]);
  if (!row) return ok(res, { scope, version: 0, updatedAt: null, data: {} });
  const payload = fromJson(row.payload, {});
  const data = scope === 'all' ? payload : (payload && payload[scope]) || {};
  return ok(res, { scope, version: row.version, updatedAt: row.updated_at, data });
}));

/* ------------------------------ 云同步：推送 ------------------------------ */
router.post('/sync/push', requireUser, wrap(async (req, res) => {
  const body = req.body || {};
  const raw = JSON.stringify(body);
  if (Buffer.byteLength(raw, 'utf8') > env.limits.maxSyncBytes) {
    throw errors.badRequest('同步数据过大（上限 ' + Math.round(env.limits.maxSyncBytes / 1024) + ' KB）');
  }
  const now = nowIso();
  const row = await db.get('SELECT version, payload FROM sync_data WHERE user_id = ?', [req.user.id]);

  if (!row) {
    await db.run('INSERT INTO sync_data (user_id, version, payload, size, updated_at) VALUES (?, 1, ?, ?, ?)',
      [req.user.id, raw, Buffer.byteLength(raw, 'utf8'), now]);
    return ok(res, { version: 1, updatedAt: now, merged: false });
  }

  // 增量合并：顶层按 key 覆盖；数组整体替换（客户端语义更清晰）
  const old = fromJson(row.payload, {}) || {};
  const merged = { ...old, ...body };
  const version = row.version + 1;
  const mergedRaw = JSON.stringify(merged);
  await db.run('UPDATE sync_data SET version = ?, payload = ?, size = ?, updated_at = ? WHERE user_id = ?',
    [version, mergedRaw, Buffer.byteLength(mergedRaw, 'utf8'), now, req.user.id]);
  users.touchActive(req.user.id, req.clientIp);
  return ok(res, { version, updatedAt: now, merged: true });
}));

/* ------------------------------ 升级（生成订单） ------------------------------ */
router.post('/upgrade', requireUser, wrap(async (req, res) => {
  const plan = String((req.body && req.body.plan) || '').trim();
  const def = PLANS[plan];
  if (!def) throw errors.badRequest('未知的套餐类型：' + plan);

  const now = nowIso();
  const orderNo = 'XW' + Date.now().toString(36).toUpperCase() + randomToken(3).toUpperCase();
  await db.run(
    `INSERT INTO orders (order_no, user_id, plan, amount, status, energy_grant, vip_days, remark, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    [orderNo, req.user.id, plan, def.amount, def.energy, def.vipDays, def.label, now, now]
  );

  // 注意：这里只创建订单，不直接置 VIP。
  // 支付成功请走 /api/v1/pay/notify（或管理员在后台「订单管理」中确认），由其完成发货。
  return ok(res, {
    orderNo,
    plan,
    amount: def.amount,
    status: 'pending',
    vip: users.isVipValid(req.user),
    message: '订单已创建，请完成支付后自动开通；如需人工开通请联系管理员。',
  });
}));

/* ------------------------------ 订单列表 ------------------------------ */
router.get('/orders', requireUser, wrap(async (req, res) => {
  const rows = await db.query(
    'SELECT order_no, plan, amount, status, pay_channel, energy_grant, vip_days, remark, paid_at, created_at FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 50',
    [req.user.id]
  );
  return ok(res, {
    orders: rows.map((r) => ({
      orderNo: r.order_no, plan: r.plan, amount: r.amount, status: r.status,
      payChannel: r.pay_channel, energyGrant: r.energy_grant, vipDays: r.vip_days,
      remark: r.remark, paidAt: r.paid_at, createdAt: r.created_at,
    })),
  });
}));

/* ------------------------------ 兑换码 ------------------------------ */
router.post('/redeem', requireUser, wrap(async (req, res) => {
  const code = String((req.body && req.body.code) || '').trim().toUpperCase();
  if (!code) throw errors.badRequest('请输入兑换码');

  const out = await db.transaction(async (t) => {
    const c = await t.get('SELECT * FROM redeem_codes WHERE code = ?', [code]);
    if (!c) throw errors.notFound('兑换码不存在');
    if (c.status === 'used') throw errors.badRequest('兑换码已被使用');
    if (c.status === 'disabled') throw errors.badRequest('兑换码已失效');
    if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) throw errors.badRequest('兑换码已过期');

    const now = nowIso();
    await t.run('UPDATE redeem_codes SET status = ?, used_by = ?, used_at = ? WHERE id = ?', ['used', req.user.id, now, c.id]);

    let energy = 0;
    let vipDays = 0;
    if (c.type === 'energy') {
      energy = await users.changeEnergy(req.user.id, c.value, { reason: 'redeem', ref: code, remark: '兑换码兑换能量' }, t);
    } else {
      vipDays = c.value;
      const u = await t.get('SELECT vip, vip_expire_at FROM users WHERE id = ?', [req.user.id]);
      let expire = null;
      if (vipDays > 0) {
        const base = u.vip && u.vip_expire_at && new Date(u.vip_expire_at).getTime() > Date.now()
          ? new Date(u.vip_expire_at).getTime() : Date.now();
        expire = new Date(base + vipDays * 86400000).toISOString();
      }
      await t.run('UPDATE users SET vip = 1, vip_expire_at = ?, plan = ?, updated_at = ? WHERE id = ?',
        [expire, vipDays > 0 ? 'vip' : 'lifetime', now, req.user.id]);
    }
    return { type: c.type, value: c.value, energy, vipDays };
  });

  const fresh = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  return ok(res, { ...out, user: users.publicUser(fresh) });
}));

module.exports = router;
module.exports.PLANS = PLANS;
