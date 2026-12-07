'use strict';

/**
 * JWT 签发与校验 + 登录态管理。
 *
 * 双通道：
 *   kind=client  桌面客户端使用（有效期长，30 天）
 *   kind=admin   管理后台使用（有效期短，12 小时）
 * token 的 sha256 存库（tokens 表），支持「踢下线」「全部设备下线」与过期清理。
 */

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { env } = require('../env');
const { db, nowIso } = require('../db');
const { sha256 } = require('./crypto');
const { errors } = require('./respond');

/** 签发 token 并落库，返回 { token, expiresAt } */
async function issue(user, { kind = 'client', req = null, expiresIn } = {}) {
  const exp = expiresIn || (kind === 'admin' ? env.adminJwtExpiresIn : env.jwtExpiresIn);
  const token = jwt.sign(
    {
      uid: user.id,
      account: user.account,
      role: user.role,
      kind,
      // jti：保证同一秒内多次签发也互不相同（否则 JWT 内容相同 → token_hash 唯一约束冲突）
      jti: crypto.randomBytes(12).toString('hex'),
    },
    env.jwtSecret,
    { expiresIn: exp }
  );
  const decoded = jwt.decode(token);
  const expiresAt = new Date(decoded.exp * 1000).toISOString();

  await db.run(
    'INSERT INTO tokens (user_id, token_hash, kind, user_agent, ip, expires_at, revoked, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
    [
      user.id,
      sha256(token),
      kind,
      req ? String(req.headers['user-agent'] || '').slice(0, 250) : '',
      req ? String(req.clientIp || '') : '',
      expiresAt,
      nowIso(),
    ]
  );
  return { token, expiresAt };
}

/** 校验 token 有效性（签名 + 库内未撤销 + 未过期 + 用户未被封禁） */
async function verify(token, { kind } = {}) {
  if (!token) throw errors.unauthorized('缺少登录凭证');
  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch (e) {
    throw errors.unauthorized(e.name === 'TokenExpiredError' ? '登录已过期，请重新登录' : '登录凭证无效');
  }
  if (kind && payload.kind !== kind) throw errors.forbidden('凭证类型不符');

  const row = await db.get('SELECT id, revoked, expires_at FROM tokens WHERE token_hash = ?', [sha256(token)]);
  if (!row) throw errors.unauthorized('登录凭证已失效，请重新登录');
  if (row.revoked) throw errors.unauthorized('登录凭证已被撤销，请重新登录');
  if (new Date(row.expires_at).getTime() < Date.now()) throw errors.unauthorized('登录已过期，请重新登录');

  const user = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
  if (!user) throw errors.unauthorized('账号不存在');
  if (user.status !== 'active') throw errors.forbidden('账号已被停用，请联系管理员');
  return { user, payload };
}

/** 从请求头/查询参数取出 Bearer token */
function extract(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  if (req.headers['x-access-token']) return String(req.headers['x-access-token']);
  if (req.query && req.query.token) return String(req.query.token);
  return '';
}

/** 客户端鉴权中间件：req.user = 用户行 */
function requireUser(req, _res, next) {
  verify(extract(req), { kind: 'client' })
    .then(({ user }) => {
      req.user = user;
      next();
    })
    .catch(next);
}

/** 允许客户端 token 或管理端 token（用于用户自查类接口） */
function requireAny(req, _res, next) {
  verify(extract(req))
    .then(({ user, payload }) => {
      req.user = user;
      req.tokenKind = payload.kind;
      next();
    })
    .catch(next);
}

/** 管理端鉴权中间件：必须是 role=admin 且用 kind=admin 的 token */
function requireAdmin(req, _res, next) {
  verify(extract(req), { kind: 'admin' })
    .then(({ user }) => {
      if (user.role !== 'admin') throw errors.forbidden('需要管理员权限');
      req.admin = user;
      req.user = user;
      next();
    })
    .catch(next);
}

/** 撤销单个 token（退出登录） */
async function revoke(token) {
  await db.run('UPDATE tokens SET revoked = 1 WHERE token_hash = ?', [sha256(token)]);
}

/** 撤销用户全部 token（封禁/改密/踢下线） */
async function revokeAll(userId, kind = null) {
  if (kind) {
    await db.run('UPDATE tokens SET revoked = 1 WHERE user_id = ? AND kind = ?', [userId, kind]);
  } else {
    await db.run('UPDATE tokens SET revoked = 1 WHERE user_id = ?', [userId]);
  }
}

/** 清理过期 token（定时任务调用） */
async function purgeExpired() {
  const r = await db.run('DELETE FROM tokens WHERE expires_at < ?', [nowIso()]);
  return r.changes;
}

/** 清理过期登录失败记录 */
async function purgeLoginFails(keepMinutes = 60) {
  const cutoff = new Date(Date.now() - keepMinutes * 60000).toISOString();
  const r = await db.run('DELETE FROM login_fails WHERE created_at < ?', [cutoff]);
  return r.changes;
}

module.exports = { issue, verify, extract, requireUser, requireAny, requireAdmin, revoke, revokeAll, purgeExpired, purgeLoginFails };
