'use strict';

/**
 * 系统配置（settings 表）读写。
 * 后台可改的运行时参数都放这里，优先级高于 .env 的同名项。
 */

const { db, toJson, fromJson, nowIso } = require('../db');

/** 默认值（首次写入 settings 表时使用） */
const DEFAULTS = {
  // AI
  llm_provider: 'mock',
  llm_model: '',
  llm_base_url: '',
  llm_api_key: '',
  llm_system_prompt: '你是小王智能桌面内置的 AI 助手，擅长待办规划、周报撰写与日常问答。回答简洁、使用简体中文。',
  llm_temperature: 0.7,
  llm_max_tokens: 1200,
  // 能量
  energy_cost_chat: 2,
  energy_cost_todo: 3,
  energy_cost_report: 5,
  energy_cost_deep_think_extra: 3,
  energy_cost_online_search_extra: 2,
  signup_energy: 100,
  daily_free_energy: 20,
  // 注册与安全
  allow_register: true,
  login_fail_limit: 8,
  // 天气
  weather_provider: 'open-meteo',
  qweather_api_key: '',
  // 客户端
  client_force_update: false,
  client_min_version: '1.0.0',
  maintenance_mode: false,
  maintenance_message: '服务维护中，请稍后再试。',
};

/** 需要脱敏的配置键（后台返回时只给掩码） */
const SECRET_KEYS = new Set(['llm_api_key', 'qweather_api_key']);

const cache = new Map();
let loaded = false;

async function load(force = false) {
  if (loaded && !force) return;
  const rows = await db.query('SELECT `key`, value FROM settings'.replace('`key`', db.driver === 'mysql' ? '`key`' : 'key'));
  cache.clear();
  for (const r of rows) cache.set(r.key, fromJson(r.value, r.value));
  loaded = true;
}

function get(key, def) {
  if (cache.has(key)) return cache.get(key);
  return key in DEFAULTS ? DEFAULTS[key] : def;
}

function getNumber(key, def = 0) {
  const v = get(key, def);
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function getBool(key, def = false) {
  const v = get(key, def);
  return v === true || v === 'true' || v === 1 || v === '1';
}

async function set(key, value, operator = '') {
  const now = nowIso();
  const val = toJson(value);
  const exists = await db.get(
    db.driver === 'mysql'
      ? 'SELECT `key` FROM settings WHERE `key` = ?'
      : 'SELECT key FROM settings WHERE key = ?',
    [key]
  );
  if (exists) {
    await db.run('UPDATE settings SET value = ?, updated_at = ?, updated_by = ? WHERE ' + (db.driver === 'mysql' ? '`key`' : 'key') + ' = ?',
      [val, now, operator, key]);
  } else {
    await db.run('INSERT INTO settings (' + (db.driver === 'mysql' ? '`key`' : 'key') + ', value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
      [key, val, now, operator]);
  }
  cache.set(key, value);
  return value;
}

async function setMany(patch, operator = '') {
  for (const [k, v] of Object.entries(patch)) await set(k, v, operator);
}

/** 导出全部（敏感项掩码），供管理后台展示 */
function exportAll({ mask = true } = {}) {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) {
    const v = get(k, DEFAULTS[k]);
    out[k] = mask && SECRET_KEYS.has(k) && v ? maskSecret(String(v)) : v;
  }
  return out;
}

function maskSecret(s) {
  if (!s) return '';
  if (s.length <= 8) return '********';
  return s.slice(0, 4) + '****' + s.slice(-4);
}

/**
 * 判断一个字符串是否就是 maskSecret 生成的掩码值。
 * 用于避免后台回显的掩码把真实密钥覆盖掉。
 * 规则：包含连续 4 个以上星号即视为掩码（掩码值只可能是后台回显的，不可能是用户真填的密钥）。
 */
function isMasked(s) {
  if (typeof s !== 'string' || !s) return false;
  return /\*{4,}/.test(s);
}

/** 供客户端/服务端内部读取真实密钥（不掩码） */
function getSecret(key) {
  return String(get(key, '') || '');
}

module.exports = { DEFAULTS, SECRET_KEYS, load, get, getNumber, getBool, set, setMany, exportAll, maskSecret, isMasked, getSecret };
