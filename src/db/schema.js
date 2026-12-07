'use strict';

/**
 * 表结构定义（SQLite 与 MySQL 双版本）。
 * 用法：npm run init-db（幂等，已存在的表不会重建）
 */

const { db } = require('./index');

/* ------------------------------------------------------------------ */
/*  SQLite                                                            */
/* ------------------------------------------------------------------ */
const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account       TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nickname      TEXT NOT NULL DEFAULT '',
  avatar        TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'user',      -- user | admin
  status        TEXT NOT NULL DEFAULT 'active',    -- active | disabled
  vip           INTEGER NOT NULL DEFAULT 0,
  vip_expire_at TEXT,
  energy        INTEGER NOT NULL DEFAULT 0,
  quota_total   INTEGER NOT NULL DEFAULT 0,        -- 0 = 不限
  quota_used    INTEGER NOT NULL DEFAULT 0,
  ai_calls      INTEGER NOT NULL DEFAULT 0,
  plan          TEXT NOT NULL DEFAULT 'free',
  remark        TEXT NOT NULL DEFAULT '',
  last_login_at TEXT,
  last_login_ip TEXT NOT NULL DEFAULT '',
  last_active_at TEXT,
  registered_at TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_vip ON users(vip, vip_expire_at);

CREATE TABLE IF NOT EXISTS tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'client',       -- client | admin
  user_agent TEXT NOT NULL DEFAULT '',
  ip         TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id, revoked);
CREATE INDEX IF NOT EXISTS idx_tokens_expire ON tokens(expires_at);

CREATE TABLE IF NOT EXISTS login_fails (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account    TEXT NOT NULL,
  ip         TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_fails ON login_fails(account, ip, created_at);

CREATE TABLE IF NOT EXISTS ai_sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'chat',         -- chat | todo | report
  title      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_sessions_user ON ai_sessions(user_id, updated_at);

CREATE TABLE IF NOT EXISTS ai_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  user_id    INTEGER NOT NULL,
  role       TEXT NOT NULL,                        -- user | assistant | system
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(session_id, id);

CREATE TABLE IF NOT EXISTS ai_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL,
  account       TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL DEFAULT 'chat',      -- chat | todo | report
  provider      TEXT NOT NULL DEFAULT '',
  model         TEXT NOT NULL DEFAULT '',
  deep_think    INTEGER NOT NULL DEFAULT 0,
  online_search INTEGER NOT NULL DEFAULT 0,
  prompt_chars  INTEGER NOT NULL DEFAULT 0,
  reply_chars   INTEGER NOT NULL DEFAULT 0,
  tokens_in     INTEGER NOT NULL DEFAULT 0,
  tokens_out    INTEGER NOT NULL DEFAULT 0,
  energy_cost   INTEGER NOT NULL DEFAULT 0,
  latency_ms    INTEGER NOT NULL DEFAULT 0,
  ok            INTEGER NOT NULL DEFAULT 1,
  error         TEXT NOT NULL DEFAULT '',
  ip            TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_logs_user ON ai_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_logs_time ON ai_logs(created_at);

CREATE TABLE IF NOT EXISTS energy_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  change     INTEGER NOT NULL,                     -- 正=发放 负=消耗
  balance    INTEGER NOT NULL,                     -- 变动后余额
  reason     TEXT NOT NULL DEFAULT '',             -- signup | daily | ai_chat | ai_todo | ai_report | admin_grant | redeem | upgrade
  ref        TEXT NOT NULL DEFAULT '',             -- 关联单号/日志 ID
  operator   TEXT NOT NULL DEFAULT '',             -- 管理员账号（人工调整时）
  remark     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_energy_logs_user ON energy_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_energy_logs_time ON energy_logs(created_at);

CREATE TABLE IF NOT EXISTS sync_data (
  user_id    INTEGER PRIMARY KEY,
  version    INTEGER NOT NULL DEFAULT 1,
  payload    TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no   TEXT NOT NULL UNIQUE,
  user_id    INTEGER NOT NULL,
  plan       TEXT NOT NULL,                        -- vip | energy | device | redeem
  amount     INTEGER NOT NULL DEFAULT 0,           -- 分
  status     TEXT NOT NULL DEFAULT 'pending',      -- pending | paid | canceled | refunded
  pay_channel TEXT NOT NULL DEFAULT '',
  energy_grant INTEGER NOT NULL DEFAULT 0,
  vip_days   INTEGER NOT NULL DEFAULT 0,
  remark     TEXT NOT NULL DEFAULT '',
  paid_at    TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);

CREATE TABLE IF NOT EXISTS redeem_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL UNIQUE,
  type       TEXT NOT NULL DEFAULT 'energy',       -- energy | vip
  value      INTEGER NOT NULL DEFAULT 0,           -- 能量数 或 VIP 天数
  status     TEXT NOT NULL DEFAULT 'unused',       -- unused | used | disabled
  used_by    INTEGER,
  used_at    TEXT,
  expires_at TEXT,
  batch      TEXT NOT NULL DEFAULT '',
  remark     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redeem_status ON redeem_codes(status, batch);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  level      TEXT NOT NULL DEFAULT 'info',         -- info | warn | urgent
  enabled    INTEGER NOT NULL DEFAULT 1,
  pinned     INTEGER NOT NULL DEFAULT 0,
  start_at   TEXT,
  end_at     TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ann_enabled ON announcements(enabled, pinned, created_at);

CREATE TABLE IF NOT EXISTS app_versions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  version       TEXT NOT NULL UNIQUE,
  platform      TEXT NOT NULL DEFAULT 'win',
  channel       TEXT NOT NULL DEFAULT 'stable',    -- stable | beta
  force_update  INTEGER NOT NULL DEFAULT 0,
  min_version   TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  changelog     TEXT NOT NULL DEFAULT '',
  download_url  TEXT NOT NULL DEFAULT '',
  size          INTEGER NOT NULL DEFAULT 0,
  sha256        TEXT NOT NULL DEFAULT '',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id   INTEGER,
  admin_account TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  target_id  TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '',
  ip         TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS weather_cache (
  city       TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

/* ------------------------------------------------------------------ */
/*  MySQL（腾讯云数据库 MySQL / TencentDB）                             */
/* ------------------------------------------------------------------ */
const MYSQL_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  account       VARCHAR(128) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nickname      VARCHAR(128) NOT NULL DEFAULT '',
  avatar        VARCHAR(512) NOT NULL DEFAULT '',
  phone         VARCHAR(32)  NOT NULL DEFAULT '',
  email         VARCHAR(128) NOT NULL DEFAULT '',
  role          VARCHAR(16)  NOT NULL DEFAULT 'user',
  status        VARCHAR(16)  NOT NULL DEFAULT 'active',
  vip           TINYINT      NOT NULL DEFAULT 0,
  vip_expire_at VARCHAR(40)  NULL,
  energy        INT          NOT NULL DEFAULT 0,
  quota_total   INT          NOT NULL DEFAULT 0,
  quota_used    INT          NOT NULL DEFAULT 0,
  ai_calls      INT          NOT NULL DEFAULT 0,
  plan          VARCHAR(32)  NOT NULL DEFAULT 'free',
  remark        VARCHAR(512) NOT NULL DEFAULT '',
  last_login_at VARCHAR(40)  NULL,
  last_login_ip VARCHAR(64)  NOT NULL DEFAULT '',
  last_active_at VARCHAR(40) NULL,
  registered_at VARCHAR(40)  NOT NULL,
  created_at    VARCHAR(40)  NOT NULL,
  updated_at    VARCHAR(40)  NOT NULL,
  INDEX idx_users_status (status),
  INDEX idx_users_vip (vip, vip_expire_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tokens (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  kind       VARCHAR(16) NOT NULL DEFAULT 'client',
  user_agent VARCHAR(255) NOT NULL DEFAULT '',
  ip         VARCHAR(64) NOT NULL DEFAULT '',
  expires_at VARCHAR(40) NOT NULL,
  revoked    TINYINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_tokens_user (user_id, revoked),
  INDEX idx_tokens_expire (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS login_fails (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  account    VARCHAR(128) NOT NULL,
  ip         VARCHAR(64) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_login_fails (account, ip, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_sessions (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  session_id VARCHAR(64) NOT NULL UNIQUE,
  kind       VARCHAR(16) NOT NULL DEFAULT 'chat',
  title      VARCHAR(255) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_ai_sessions_user (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_messages (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  session_id VARCHAR(64) NOT NULL,
  user_id    INT NOT NULL,
  role       VARCHAR(16) NOT NULL,
  content    MEDIUMTEXT NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_ai_messages_session (session_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_logs (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  user_id       INT NOT NULL,
  account       VARCHAR(128) NOT NULL DEFAULT '',
  kind          VARCHAR(16) NOT NULL DEFAULT 'chat',
  provider      VARCHAR(32) NOT NULL DEFAULT '',
  model         VARCHAR(64) NOT NULL DEFAULT '',
  deep_think    TINYINT NOT NULL DEFAULT 0,
  online_search TINYINT NOT NULL DEFAULT 0,
  prompt_chars  INT NOT NULL DEFAULT 0,
  reply_chars   INT NOT NULL DEFAULT 0,
  tokens_in     INT NOT NULL DEFAULT 0,
  tokens_out    INT NOT NULL DEFAULT 0,
  energy_cost   INT NOT NULL DEFAULT 0,
  latency_ms    INT NOT NULL DEFAULT 0,
  ok            TINYINT NOT NULL DEFAULT 1,
  error         VARCHAR(512) NOT NULL DEFAULT '',
  ip            VARCHAR(64) NOT NULL DEFAULT '',
  created_at    VARCHAR(40) NOT NULL,
  INDEX idx_ai_logs_user (user_id, created_at),
  INDEX idx_ai_logs_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS energy_logs (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  change     INT NOT NULL,
  balance    INT NOT NULL,
  reason     VARCHAR(32) NOT NULL DEFAULT '',
  ref        VARCHAR(64) NOT NULL DEFAULT '',
  operator   VARCHAR(128) NOT NULL DEFAULT '',
  remark     VARCHAR(255) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_energy_logs_user (user_id, created_at),
  INDEX idx_energy_logs_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sync_data (
  user_id    INT PRIMARY KEY,
  version    INT NOT NULL DEFAULT 1,
  payload    MEDIUMTEXT NOT NULL,
  size       INT NOT NULL DEFAULT 0,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  order_no     VARCHAR(64) NOT NULL UNIQUE,
  user_id      INT NOT NULL,
  plan         VARCHAR(32) NOT NULL,
  amount       INT NOT NULL DEFAULT 0,
  status       VARCHAR(16) NOT NULL DEFAULT 'pending',
  pay_channel  VARCHAR(32) NOT NULL DEFAULT '',
  energy_grant INT NOT NULL DEFAULT 0,
  vip_days     INT NOT NULL DEFAULT 0,
  remark       VARCHAR(255) NOT NULL DEFAULT '',
  paid_at      VARCHAR(40) NULL,
  created_at   VARCHAR(40) NOT NULL,
  updated_at   VARCHAR(40) NOT NULL,
  INDEX idx_orders_user (user_id, created_at),
  INDEX idx_orders_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS redeem_codes (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  code       VARCHAR(64) NOT NULL UNIQUE,
  type       VARCHAR(16) NOT NULL DEFAULT 'energy',
  value      INT NOT NULL DEFAULT 0,
  status     VARCHAR(16) NOT NULL DEFAULT 'unused',
  used_by    INT NULL,
  used_at    VARCHAR(40) NULL,
  expires_at VARCHAR(40) NULL,
  batch      VARCHAR(64) NOT NULL DEFAULT '',
  remark     VARCHAR(255) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_redeem_status (status, batch)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  \`key\`    VARCHAR(64) PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  updated_by VARCHAR(128) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS announcements (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  title      VARCHAR(255) NOT NULL,
  body       TEXT NOT NULL,
  level      VARCHAR(16) NOT NULL DEFAULT 'info',
  enabled    TINYINT NOT NULL DEFAULT 1,
  pinned     TINYINT NOT NULL DEFAULT 0,
  start_at   VARCHAR(40) NULL,
  end_at     VARCHAR(40) NULL,
  created_by VARCHAR(128) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_ann_enabled (enabled, pinned, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS app_versions (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  version      VARCHAR(32) NOT NULL UNIQUE,
  platform     VARCHAR(16) NOT NULL DEFAULT 'win',
  channel      VARCHAR(16) NOT NULL DEFAULT 'stable',
  force_update TINYINT NOT NULL DEFAULT 0,
  min_version  VARCHAR(32) NOT NULL DEFAULT '',
  title        VARCHAR(255) NOT NULL DEFAULT '',
  changelog    TEXT NOT NULL,
  download_url VARCHAR(512) NOT NULL DEFAULT '',
  size         INT NOT NULL DEFAULT 0,
  sha256       VARCHAR(128) NOT NULL DEFAULT '',
  enabled      TINYINT NOT NULL DEFAULT 1,
  created_at   VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  admin_id      INT NULL,
  admin_account VARCHAR(128) NOT NULL DEFAULT '',
  action        VARCHAR(64) NOT NULL,
  target        VARCHAR(64) NOT NULL DEFAULT '',
  target_id     VARCHAR(64) NOT NULL DEFAULT '',
  detail        TEXT NOT NULL,
  ip            VARCHAR(64) NOT NULL DEFAULT '',
  created_at    VARCHAR(40) NOT NULL,
  INDEX idx_audit_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weather_cache (
  city       VARCHAR(64) PRIMARY KEY,
  payload    TEXT NOT NULL,
  expires_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
`;

async function migrate() {
  db.init();
  const isMysql = db.driver === 'mysql';
  await db.exec(isMysql ? MYSQL_SCHEMA : SQLITE_SCHEMA);
  return { driver: db.driver };
}

module.exports = { migrate, SQLITE_SCHEMA, MYSQL_SCHEMA };
