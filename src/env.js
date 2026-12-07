'use strict';

/**
 * 环境变量集中读取与校验。
 * 所有可调参数都来自 .env，代码里不写死任何域名、密钥或阈值。
 */

require('dotenv').config();

function bool(v, def = false) {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}
function int(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}
function str(v, def = '') {
  return v === undefined || v === '' ? def : String(v);
}

const env = {
  nodeEnv: str(process.env.NODE_ENV, 'development'),
  port: int(process.env.PORT, 3080),
  publicBaseUrl: str(process.env.PUBLIC_BASE_URL, '').replace(/\/+$/, ''),
  corsOrigin: str(process.env.CORS_ORIGIN, '*'),

  jwtSecret: str(process.env.JWT_SECRET, ''),
  jwtExpiresIn: str(process.env.JWT_EXPIRES_IN, '30d'),
  adminJwtExpiresIn: str(process.env.ADMIN_JWT_EXPIRES_IN, '12h'),

  db: {
    driver: str(process.env.DB_DRIVER, 'sqlite').toLowerCase(),
    sqlitePath: str(process.env.SQLITE_PATH, './data/xiaowang.db'),
    mysql: {
      host: str(process.env.MYSQL_HOST),
      port: int(process.env.MYSQL_PORT, 3306),
      user: str(process.env.MYSQL_USER),
      password: str(process.env.MYSQL_PASSWORD),
      database: str(process.env.MYSQL_DATABASE),
      ssl: bool(process.env.MYSQL_SSL, false),
    },
  },

  admin: {
    account: str(process.env.ADMIN_ACCOUNT, 'admin'),
    password: str(process.env.ADMIN_PASSWORD, ''),
    nickname: str(process.env.ADMIN_NICKNAME, '超级管理员'),
  },

  signup: {
    allow: bool(process.env.ALLOW_REGISTER, true),
    energy: int(process.env.SIGNUP_ENERGY, 100),
    dailyFree: int(process.env.DAILY_FREE_ENERGY, 0),
  },

  llm: {
    provider: str(process.env.LLM_PROVIDER, 'mock').toLowerCase(),
    timeoutMs: int(process.env.LLM_TIMEOUT_MS, 60000),
    bailian: {
      baseUrl: str(process.env.BAILIAN_BASE_URL, 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
      apiKey: str(process.env.BAILIAN_API_KEY),
      model: str(process.env.BAILIAN_MODEL, 'qwen-plus'),
    },
    deepseek: {
      baseUrl: str(process.env.DEEPSEEK_BASE_URL, 'https://api.deepseek.com/v1'),
      apiKey: str(process.env.DEEPSEEK_API_KEY),
      model: str(process.env.DEEPSEEK_MODEL, 'deepseek-chat'),
    },
    openai: {
      baseUrl: str(process.env.OPENAI_BASE_URL, 'https://api.openai.com/v1'),
      apiKey: str(process.env.OPENAI_API_KEY),
      model: str(process.env.OPENAI_MODEL, 'gpt-4o-mini'),
    },
  },

  energyCost: {
    chat: int(process.env.ENERGY_COST_CHAT, 2),
    todo: int(process.env.ENERGY_COST_TODO, 3),
    report: int(process.env.ENERGY_COST_REPORT, 5),
    deepThinkExtra: int(process.env.ENERGY_COST_DEEP_THINK_EXTRA, 3),
    onlineSearchExtra: int(process.env.ENERGY_COST_ONLINE_SEARCH_EXTRA, 2),
  },

  weather: {
    provider: str(process.env.WEATHER_PROVIDER, 'open-meteo').toLowerCase(),
    qweatherKey: str(process.env.QWEATHER_API_KEY),
    qweatherBase: str(process.env.QWEATHER_BASE_URL, 'https://devapi.qweather.com/v7'),
  },

  limits: {
    rateWindowMs: int(process.env.RATE_LIMIT_WINDOW_MS, 60000),
    rateMax: int(process.env.RATE_LIMIT_MAX, 120),
    aiRateMax: int(process.env.AI_RATE_LIMIT_MAX, 20),
    loginFailLimit: int(process.env.LOGIN_FAIL_LIMIT, 8),
    loginFailWindowMin: int(process.env.LOGIN_FAIL_WINDOW_MIN, 15),
    maxSyncBytes: int(process.env.MAX_SYNC_BYTES, 1048576),
  },

  logLevel: str(process.env.LOG_LEVEL, 'info'),
};

/** 启动前校验关键配置，返回问题列表（空数组表示通过） */
function validate() {
  const problems = [];
  if (!env.jwtSecret || env.jwtSecret.length < 32 || env.jwtSecret.startsWith('CHANGE_ME')) {
    problems.push('JWT_SECRET 未配置或过短（需 >=32 位随机串）：openssl rand -hex 32');
  }
  if (env.db.driver === 'mysql') {
    const m = env.db.mysql;
    if (!m.host || !m.user || !m.database) problems.push('DB_DRIVER=mysql 时必须配置 MYSQL_HOST / MYSQL_USER / MYSQL_DATABASE');
  }
  if (env.llm.provider !== 'mock') {
    const p = env.llm[env.llm.provider];
    if (!p || !p.apiKey) problems.push(`LLM_PROVIDER=${env.llm.provider} 时必须配置对应 API Key`);
  }
  return problems;
}

module.exports = { env, validate };
