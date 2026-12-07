'use strict';

/**
 * 初始化数据库（建表 + 创建初始管理员）。幂等，可重复执行。
 * 用法：npm run init-db
 */

const { env, validate } = require('../src/env');
const { db } = require('../src/db');
const { migrate } = require('../src/db/schema');
const settings = require('../src/lib/settings');
const { hashPassword } = require('../src/lib/crypto');

async function main() {
  const problems = validate().filter((p) => !p.includes('JWT_SECRET'));
  if (problems.length) {
    console.error('配置问题：');
    problems.forEach((p) => console.error('  - ' + p));
    process.exit(1);
  }

  await migrate();
  console.log(`[init-db] 表结构已创建/校验（驱动：${db.driver}）`);

  await settings.load(true);
  // 写入默认系统配置（不覆盖已有值）
  for (const [k, v] of Object.entries(settings.DEFAULTS)) {
    const row = await db.get(
      db.driver === 'mysql' ? 'SELECT `key` FROM settings WHERE `key` = ?' : 'SELECT key FROM settings WHERE key = ?',
      [k]
    );
    if (!row) await settings.set(k, v, 'system');
  }
  console.log('[init-db] 系统配置默认值已写入');

  const exists = await db.get("SELECT id, account FROM users WHERE role = 'admin' LIMIT 1");
  if (exists) {
    console.log(`[init-db] 已存在管理员：${exists.account}（id=${exists.id}），跳过创建`);
  } else {
    const { account, password, nickname } = env.admin;
    if (!password || password.startsWith('CHANGE_ME')) {
      console.warn('[init-db] ADMIN_PASSWORD 未配置或仍是占位值，未创建初始管理员。');
      console.warn('           请在 .env 中设置 ADMIN_PASSWORD 后重新执行，或使用 npm run reset-admin');
    } else {
      const now = new Date().toISOString();
      const r = await db.run(
        `INSERT INTO users (account, password_hash, nickname, role, status, energy, plan, registered_at, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', 'active', 0, 'lifetime', ?, ?, ?)`,
        [account.toLowerCase(), hashPassword(password), nickname, now, now, now]
      );
      console.log(`[init-db] 已创建初始管理员：${account}（id=${r.insertId}）`);
    }
  }

  const counts = {};
  for (const t of ['users', 'tokens', 'ai_logs', 'energy_logs', 'orders', 'redeem_codes', 'announcements', 'app_versions']) {
    counts[t] = Number((await db.get(`SELECT COUNT(*) c FROM ${t}`))?.c || 0);
  }
  console.log('[init-db] 当前数据量：', counts);

  await db.close();
  console.log('[init-db] 完成');
}

main().catch((e) => {
  console.error('[init-db] 失败：', e);
  process.exit(1);
});
