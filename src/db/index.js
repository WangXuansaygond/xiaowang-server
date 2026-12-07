'use strict';

/**
 * 数据访问层抽象。
 * 上层业务只用 db.query / db.get / db.run / db.transaction，不关心底层是 SQLite 还是 MySQL。
 * 切换腾讯云数据库 MySQL 只需把 .env 的 DB_DRIVER 改成 mysql 并填写连接信息。
 *
 * 统一约定：
 *   - SQL 一律使用 `?` 占位符（两种驱动都支持）
 *   - 时间字段一律存 ISO8601 字符串（UTC），避免时区歧义
 *   - JSON 字段：SQLite 存 TEXT，MySQL 存 JSON；读写都经 JSON.parse/stringify
 */

const fs = require('fs');
const path = require('path');
const { env } = require('../env');

let impl = null;
let driver = 'sqlite';

function nowIso() {
  return new Date().toISOString();
}

/* ============================ SQLite ============================ */
function createSqlite() {
  const Database = require('better-sqlite3');
  const file = path.resolve(env.db.sqlitePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const conn = new Database(file);
  conn.pragma('journal_mode = WAL');
  conn.pragma('foreign_keys = ON');
  conn.pragma('busy_timeout = 5000');

  return {
    name: 'sqlite',
    async query(sql, params = []) {
      return conn.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      const row = conn.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    async run(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return { insertId: Number(info.lastInsertRowid), changes: info.changes };
    },
    async exec(sql) {
      conn.exec(sql);
    },
    async transaction(fn) {
      // 手工 BEGIN/COMMIT，兼容 async 回调（回调内只做串行 await）；better-sqlite3 单连接串行执行
      conn.exec('BEGIN IMMEDIATE');
      const scoped = {
        query: async (sql, params = []) => conn.prepare(sql).all(...params),
        get: async (sql, params = []) => { const r = conn.prepare(sql).get(...params); return r === undefined ? null : r; },
        run: async (sql, params = []) => { const i = conn.prepare(sql).run(...params); return { insertId: Number(i.lastInsertRowid), changes: i.changes }; },
      };
      try {
        const out = await fn(scoped);
        conn.exec('COMMIT');
        return out;
      } catch (e) {
        try { conn.exec('ROLLBACK'); } catch (_) { /* 已回滚 */ }
        throw e;
      }
    },
    async close() {
      conn.close();
    },
    raw: conn,
  };
}

/* ============================ MySQL ============================ */
function createMysql() {
  const mysql = require('mysql2/promise');
  const cfg = env.db.mysql;
  const pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: 'Z',
    ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
  });

  return {
    name: 'mysql',
    async query(sql, params = []) {
      const [rows] = await pool.query(sql, params);
      return rows;
    },
    async get(sql, params = []) {
      const [rows] = await pool.query(sql, params);
      return rows && rows.length ? rows[0] : null;
    },
    async run(sql, params = []) {
      const [res] = await pool.query(sql, params);
      return { insertId: res.insertId, changes: res.affectedRows };
    },
    async exec(sql) {
      // MySQL 的 DDL 需逐条执行
      const statements = sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
      for (const s of statements) await pool.query(s);
    },
    async transaction(fn) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const scoped = {
          query: async (sql, params = []) => { const [r] = await conn.query(sql, params); return r; },
          get: async (sql, params = []) => { const [r] = await conn.query(sql, params); return r && r.length ? r[0] : null; },
          run: async (sql, params = []) => { const [r] = await conn.query(sql, params); return { insertId: r.insertId, changes: r.affectedRows }; },
        };
        const out = await fn(scoped);
        await conn.commit();
        return out;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    },
    async close() {
      await pool.end();
    },
    raw: pool,
  };
}

/* ============================ 对外接口 ============================ */
function init() {
  if (impl) return impl;
  driver = env.db.driver === 'mysql' ? 'mysql' : 'sqlite';
  impl = driver === 'mysql' ? createMysql() : createSqlite();
  return impl;
}

const db = {
  init,
  get driver() { return driver; },
  get impl() { return init(); },
  query: (sql, params) => init().query(sql, params),
  get: (sql, params) => init().get(sql, params),
  run: (sql, params) => init().run(sql, params),
  exec: (sql) => init().exec(sql),
  transaction: (fn) => init().transaction(fn),
  close: () => (impl ? impl.close() : Promise.resolve()),
  nowIso,
};

/** JSON 字段读写辅助（两种驱动通用） */
function toJson(v) {
  return v === undefined || v === null ? null : JSON.stringify(v);
}
function fromJson(v, def = null) {
  if (v === null || v === undefined || v === '') return def;
  if (typeof v === 'object') return v; // MySQL JSON 列已自动解析
  try { return JSON.parse(v); } catch (_) { return def; }
}

module.exports = { db, toJson, fromJson, nowIso };
