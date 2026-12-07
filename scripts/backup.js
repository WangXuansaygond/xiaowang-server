'use strict';

/**
 * 数据库备份脚本。
 *
 * 用法：
 *   npm run backup                      # 备份到 ./backups/
 *   npm run backup -- /data/backup      # 指定输出目录
 *   KEEP_BACKUPS=14 npm run backup      # 只保留最近 14 份（默认 7）
 *
 * SQLite：使用 better-sqlite3 的在线备份（不中断服务，WAL 安全）。
 * MySQL ：调用 mysqldump（需已安装 mysql-client）；未安装时导出为 JSON 兜底。
 *
 * 退出码：0 成功；1 失败。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { env } = require('../src/env');
const { db } = require('../src/db');

const TABLES = [
  'users', 'tokens', 'login_fails', 'ai_sessions', 'ai_messages', 'ai_logs',
  'energy_logs', 'sync_data', 'orders', 'redeem_codes', 'settings',
  'announcements', 'app_versions', 'audit_logs', 'weather_cache',
];

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function rotate(dir, prefix, keep) {
  const files = fs.readdirSync(dir)
    .filter((f) => f.startsWith(prefix))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  const extra = files.slice(keep);
  for (const e of extra) {
    fs.unlinkSync(path.join(dir, e.f));
    console.log(`[backup] 清理旧备份：${e.f}`);
  }
}

async function backupSqlite(outDir) {
  const src = path.resolve(env.db.sqlitePath);
  if (!fs.existsSync(src)) throw new Error(`SQLite 文件不存在：${src}`);
  const Database = require('better-sqlite3');
  const conn = new Database(src, { readonly: true });
  const file = path.join(outDir, `xiaowang-sqlite-${stamp()}.db`);
  try {
    await conn.backup(file);           // 在线热备份，不阻塞写入
  } finally {
    conn.close();
  }
  return file;
}

async function backupMysql(outDir) {
  const name = `xiaowang-mysql-${stamp()}`;
  const dumpFile = path.join(outDir, `${name}.sql`);
  const args = [
    `-h${env.db.mysql.host}`,
    `-P${env.db.mysql.port}`,
    `-u${env.db.mysql.user}`,
    '--single-transaction',
    '--routines',
    '--triggers',
    '--no-tablespaces',
    env.db.mysql.database,
  ];
  const r = spawnSync('mysqldump', args, {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 512,
    env: { ...process.env, MYSQL_PWD: env.db.mysql.password },
  });
  if (r.error && r.error.code === 'ENOENT') {
    console.warn('[backup] 未找到 mysqldump，改用 JSON 导出兜底');
    return backupJson(outDir, name);
  }
  if (r.status !== 0) {
    throw new Error(`mysqldump 失败：${(r.stderr || '').trim().slice(0, 500)}`);
  }
  fs.writeFileSync(dumpFile, r.stdout, 'utf8');
  return dumpFile;
}

/** 兜底：逐表导出为 JSON（无 mysqldump 时使用） */
async function backupJson(outDir, name) {
  const file = path.join(outDir, `${name}.json`);
  const data = {};
  for (const t of TABLES) {
    try {
      data[t] = await db.query(`SELECT * FROM ${t}`);
    } catch (e) {
      data[t] = { error: e.message };
    }
  }
  fs.writeFileSync(file, JSON.stringify({
    driver: db.driver,
    createdAt: new Date().toISOString(),
    tables: data,
  }, null, 2), 'utf8');
  return file;
}

async function main() {
  const outDir = path.resolve(process.argv[2] || './backups');
  const keep = Math.max(1, parseInt(process.env.KEEP_BACKUPS || '7', 10));
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`[backup] 驱动：${db.driver}，输出目录：${outDir}`);
  const file = db.driver === 'mysql' ? await backupMysql(outDir) : await backupSqlite(outDir);

  const size = fs.statSync(file).size;
  console.log(`[backup] 完成：${file}（${(size / 1024).toFixed(1)} KB）`);

  rotate(outDir, `xiaowang-${db.driver}-`, keep);
  console.log(`[backup] 保留最近 ${keep} 份`);
  process.exit(0);
}

main().catch((e) => {
  console.error('[backup] 失败：', e.message);
  process.exit(1);
});
