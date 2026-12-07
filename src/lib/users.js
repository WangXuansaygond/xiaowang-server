'use strict';

/**
 * 用户与能量/额度业务逻辑。
 * 所有能量变动都写 energy_logs 流水，保证可对账。
 */

const { db, nowIso } = require('../db');
const { env } = require('../env');
const settings = require('./settings');
const { errors } = require('./respond');

/** 对外暴露的用户信息（去掉密码等敏感字段） */
function publicUser(u) {
  if (!u) return null;
  const vipValid = isVipValid(u);
  return {
    id: u.id,
    account: u.account,
    nickname: u.nickname || u.account,
    avatar: u.avatar || '',
    phone: u.phone || '',
    email: u.email || '',
    role: u.role,
    status: u.status,
    vip: vipValid,
    vipExpireAt: u.vip_expire_at || null,
    energy: u.energy,
    quotaTotal: u.quota_total,
    quotaUsed: u.quota_used,
    quotaRemaining: u.quota_total > 0 ? Math.max(0, u.quota_total - u.quota_used) : null,
    aiCalls: u.ai_calls,
    plan: u.plan,
    lastLoginAt: u.last_login_at || null,
    registeredAt: u.registered_at,
  };
}

function isVipValid(u) {
  if (!u.vip) return false;
  if (!u.vip_expire_at) return true; // 无到期时间 = 永久
  return new Date(u.vip_expire_at).getTime() > Date.now();
}

/** 能量变动（事务内调用，t 为事务句柄；不传则自动开事务） */
async function changeEnergy(userId, delta, { reason = '', ref = '', operator = '', remark = '' } = {}, t = null) {
  const run = t || db;
  const u = await run.get('SELECT id, energy FROM users WHERE id = ?', [userId]);
  if (!u) throw errors.notFound('用户不存在');
  const next = u.energy + delta;
  if (next < 0) throw errors.forbidden('AI 能量不足，请充值或联系管理员');
  await run.run('UPDATE users SET energy = ?, updated_at = ? WHERE id = ?', [next, nowIso(), userId]);
  await run.run(
    'INSERT INTO energy_logs (user_id, change, balance, reason, ref, operator, remark, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [userId, delta, next, reason, String(ref || ''), operator, remark, nowIso()]
  );
  return next;
}

/** 计算一次 AI 调用的能量消耗 */
function calcAiCost(kind, { deepThink = false, onlineSearch = false } = {}) {
  const base = kind === 'report'
    ? settings.getNumber('energy_cost_report', env.energyCost.report)
    : kind === 'todo'
      ? settings.getNumber('energy_cost_todo', env.energyCost.todo)
      : settings.getNumber('energy_cost_chat', env.energyCost.chat);
  let cost = base;
  if (deepThink) cost += settings.getNumber('energy_cost_deep_think_extra', env.energyCost.deepThinkExtra);
  if (onlineSearch) cost += settings.getNumber('energy_cost_online_search_extra', env.energyCost.onlineSearchExtra);
  return Math.max(0, Math.round(cost));
}

/** 额度校验与扣减（quota_total=0 表示不限） */
async function consumeQuota(userId, t = null) {
  const run = t || db;
  const u = await run.get('SELECT id, quota_total, quota_used FROM users WHERE id = ?', [userId]);
  if (!u) throw errors.notFound('用户不存在');
  if (u.quota_total > 0 && u.quota_used >= u.quota_total) {
    throw errors.forbidden('您的额度已用尽，升级 VIP 可获取更多额度');
  }
  await run.run('UPDATE users SET quota_used = quota_used + 1, ai_calls = ai_calls + 1, updated_at = ? WHERE id = ?', [nowIso(), userId]);
}

/** 每日免费能量（按自然日，每用户每天一次） */
async function grantDailyFree(userId) {
  const amount = settings.getNumber('daily_free_energy', env.signup.dailyFree);
  if (amount <= 0) return 0;
  const today = new Date().toISOString().slice(0, 10);
  const ref = `daily:${today}`;
  const already = await db.get('SELECT id FROM energy_logs WHERE user_id = ? AND ref = ? LIMIT 1', [userId, ref]);
  if (already) return 0;
  await changeEnergy(userId, amount, { reason: 'daily', ref, remark: '每日免费能量' });
  return amount;
}

/** 开通/延长 VIP（days 天；0 = 永久） */
async function grantVip(userId, days, { operator = '', remark = '' } = {}) {
  const u = await db.get('SELECT id, vip, vip_expire_at FROM users WHERE id = ?', [userId]);
  if (!u) throw errors.notFound('用户不存在');
  let expire = null;
  if (days > 0) {
    const base = u.vip && u.vip_expire_at && new Date(u.vip_expire_at).getTime() > Date.now()
      ? new Date(u.vip_expire_at).getTime()
      : Date.now();
    expire = new Date(base + days * 86400000).toISOString();
  }
  await db.run('UPDATE users SET vip = 1, vip_expire_at = ?, plan = ?, updated_at = ? WHERE id = ?',
    [expire, days > 0 ? 'vip' : 'lifetime', nowIso(), userId]);
  return { vip: true, vipExpireAt: expire };
}

/** 取消 VIP */
async function revokeVip(userId) {
  await db.run('UPDATE users SET vip = 0, vip_expire_at = NULL, plan = ?, updated_at = ? WHERE id = ?',
    ['free', nowIso(), userId]);
  return { vip: false, vipExpireAt: null };
}

/** VIP 过期巡检（定时任务调用）：到期自动降级 */
async function expireVip() {
  const now = nowIso();
  const r = await db.run(
    'UPDATE users SET vip = 0, plan = ?, updated_at = ? WHERE vip = 1 AND vip_expire_at IS NOT NULL AND vip_expire_at < ?',
    ['free', now, now]
  );
  return r.changes;
}

/** 活跃度打点（不阻塞主流程，失败忽略） */
async function touchActive(userId, ip = '') {
  try {
    await db.run('UPDATE users SET last_active_at = ? WHERE id = ?', [nowIso(), userId]);
  } catch (_) { /* ignore */ }
}

module.exports = {
  publicUser, isVipValid, changeEnergy, calcAiCost, consumeQuota,
  grantDailyFree, grantVip, revokeVip, expireVip, touchActive,
};
