'use strict';

/**
 * 审计日志：记录管理员的所有写操作，便于追责与回溯。
 */

const { db, nowIso } = require('../db');

async function log({ adminId = null, adminAccount = '', action, target = '', targetId = '', detail = '', ip = '' }) {
  try {
    await db.run(
      'INSERT INTO audit_logs (admin_id, admin_account, action, target, target_id, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [adminId, adminAccount, action, target, String(targetId), typeof detail === 'string' ? detail : JSON.stringify(detail), ip, nowIso()]
    );
  } catch (e) {
    console.error('[audit] 写入失败:', e.message);
  }
}

/**
 * 在路由里便捷调用：audit(req, 'user.disable', 'user', id, {...})
 * 也支持直接传管理员信息（用于登录等还没有 req.admin 的场景）：
 *   audit({ admin: {id, account}, clientIp }, 'admin.login', 'user', id, '...')
 */
async function audit(req, action, target, targetId, detail) {
  const a = (req && req.admin) || {};
  await log({
    adminId: a.id || null,
    adminAccount: a.account || '',
    action,
    target,
    targetId,
    detail,
    ip: (req && req.clientIp) || '',
  });
}

module.exports = { log, audit };
