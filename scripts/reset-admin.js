'use strict';

/**
 * 重置管理员密码（忘记后台密码时使用）。
 * 用法：npm run reset-admin -- [账号] [新密码]
 *   不带参数时：重置 .env 中 ADMIN_ACCOUNT 的密码为 ADMIN_PASSWORD；
 *   带参数时：把该账号提升为 admin 并设置新密码（账号不存在则创建）。
 */

const { env } = require('../src/env');
const { db } = require('../src/db');
const { migrate } = require('../src/db/schema');
const { hashPassword } = require('../src/lib/crypto');

async function main() {
  await migrate();

  const args = process.argv.slice(2);
  const account = (args[0] || env.admin.account).toLowerCase();
  const password = args[1] || env.admin.password;

  if (!password || password.length < 6) {
    console.error('密码不能为空且至少 6 位。');
    console.error('用法：npm run reset-admin -- [账号] [新密码]');
    process.exit(1);
  }

  const now = new Date().toISOString();
  const user = await db.get('SELECT * FROM users WHERE account = ?', [account]);

  if (user) {
    await db.run(
      "UPDATE users SET password_hash = ?, role = 'admin', status = 'active', updated_at = ? WHERE id = ?",
      [hashPassword(password), now, user.id]
    );
    // 撤销该账号所有旧登录态
    await db.run('UPDATE tokens SET revoked = 1 WHERE user_id = ?', [user.id]);
    console.log(`[reset-admin] 已重置管理员密码并提升权限：${account}（id=${user.id}）`);
  } else {
    const r = await db.run(
      `INSERT INTO users (account, password_hash, nickname, role, status, energy, plan, registered_at, created_at, updated_at)
       VALUES (?, ?, ?, 'admin', 'active', 0, 'lifetime', ?, ?, ?)`,
      [account, hashPassword(password), env.admin.nickname || '超级管理员', now, now, now]
    );
    console.log(`[reset-admin] 已创建管理员：${account}（id=${r.insertId}）`);
  }

  await db.close();
  console.log('[reset-admin] 完成，请使用新密码登录 /admin');
}

main().catch((e) => {
  console.error('[reset-admin] 失败：', e);
  process.exit(1);
});
