'use strict';

/**
 * 支付回调与订单发货：/api/v1/pay/*
 *   POST /pay/notify   支付平台异步回调（需签名校验；未接入支付时仅管理员可手动调用）
 *   POST /pay/confirm  管理员手动确认已支付并发货（走管理端鉴权）
 * 发货逻辑：VIP 天数 + 能量，幂等（同一订单只发一次）。
 */

const express = require('express');
const { z } = require('zod');

const { db, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap, errors } = require('../lib/respond');
const { requireAdmin } = require('../lib/auth');
const users = require('../lib/users');
const { sha256 } = require('../lib/crypto');
const { audit } = require('../lib/audit');

const router = express.Router();

/** 发货（事务内完成，幂等） */
async function deliver(order, operator = '') {
  if (order.status === 'paid') return { already: true };

  await db.transaction(async (t) => {
    const fresh = await t.get('SELECT * FROM orders WHERE id = ?', [order.id]);
    if (fresh.status === 'paid') return;

    const now = nowIso();
    await t.run('UPDATE orders SET status = ?, paid_at = ?, updated_at = ? WHERE id = ?', ['paid', now, now, order.id]);

    if (order.vip_days > 0) {
      const u = await t.get('SELECT vip, vip_expire_at FROM users WHERE id = ?', [order.user_id]);
      if (u) {
        let expire = null;
        if (order.vip_days > 0) {
          const base = u.vip && u.vip_expire_at && new Date(u.vip_expire_at).getTime() > Date.now()
            ? new Date(u.vip_expire_at).getTime() : Date.now();
          expire = new Date(base + order.vip_days * 86400000).toISOString();
        }
        await t.run('UPDATE users SET vip = 1, vip_expire_at = ?, plan = ?, updated_at = ? WHERE id = ?',
          [expire, 'vip', now, order.user_id]);
      }
    }
    if (order.energy_grant > 0) {
      await users.changeEnergy(order.user_id, order.energy_grant,
        { reason: 'upgrade', ref: order.order_no, operator, remark: `订单发货：${order.remark || order.plan}` }, t);
    }
  });

  return { already: false };
}

const notifySchema = z.object({
  orderNo: z.string().min(4),
  channel: z.string().max(32).optional().default(''),
  sign: z.string().optional().default(''),
});

/**
 * 支付平台回调（预留）。
 * 生产接入时把 PAY_NOTIFY_SECRET 配好，并按所用支付渠道的签名算法校验 sign；
 * 未配置密钥时该接口直接拒绝，避免被伪造。
 */
router.post('/notify', wrap(async (req, res) => {
  const secret = process.env.PAY_NOTIFY_SECRET || '';
  if (!secret) throw errors.forbidden('未接入支付回调（请配置 PAY_NOTIFY_SECRET 后启用）');

  const body = notifySchema.parse(req.body || {});
  const expect = sha256(`${body.orderNo}|${body.channel}|${secret}`);
  if (body.sign !== expect) throw errors.forbidden('签名校验失败');

  const order = await db.get('SELECT * FROM orders WHERE order_no = ?', [body.orderNo]);
  if (!order) throw errors.notFound('订单不存在');
  if (body.channel) await db.run('UPDATE orders SET pay_channel = ? WHERE id = ?', [body.channel, order.id]);

  const r = await deliver(order, 'pay-notify');
  return ok(res, { orderNo: order.order_no, delivered: !r.already });
}));

/** 管理员手动确认支付并发货 */
router.post('/confirm', requireAdmin, wrap(async (req, res) => {
  const orderNo = String((req.body && req.body.orderNo) || '').trim();
  if (!orderNo) throw errors.badRequest('缺少 orderNo');
  const order = await db.get('SELECT * FROM orders WHERE order_no = ?', [orderNo]);
  if (!order) throw errors.notFound('订单不存在');

  const r = await deliver(order, req.admin.account);
  await audit(req, 'order.confirm', 'order', orderNo, { plan: order.plan, amount: order.amount, already: r.already });
  return ok(res, { orderNo, delivered: !r.already });
}));

/** 管理员取消订单 */
router.post('/cancel', requireAdmin, wrap(async (req, res) => {
  const orderNo = String((req.body && req.body.orderNo) || '').trim();
  const order = await db.get('SELECT * FROM orders WHERE order_no = ?', [orderNo]);
  if (!order) throw errors.notFound('订单不存在');
  if (order.status === 'paid') throw errors.badRequest('订单已支付，不可取消');
  await db.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', ['canceled', nowIso(), order.id]);
  await audit(req, 'order.cancel', 'order', orderNo, {});
  return ok(res, { orderNo, status: 'canceled' });
}));

module.exports = router;
module.exports.deliver = deliver;
