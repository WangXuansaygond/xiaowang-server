'use strict';

/**
 * 客户端引导路由：/api/v1/client/*
 *   GET /client/bootstrap?version=1.0.0&platform=win
 *       → 公告、版本更新、是否维护、客户端功能开关（无登录态也可调用）
 *   POST /client/heartbeat  在线心跳（可选，用于日活统计）
 */

const express = require('express');
const { z } = require('zod');

const { db, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap } = require('../lib/respond');
const { requireUser } = require('../lib/auth');
const settings = require('../lib/settings');
const users = require('../lib/users');

const router = express.Router();

/** 语义化版本比较：a > b 返回 1 */
function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

router.get('/bootstrap', wrap(async (req, res) => {
  const version = String(req.query.version || '0.0.0');
  const platform = String(req.query.platform || 'win');
  const channel = String(req.query.channel || 'stable');
  const now = nowIso();

  const announcements = await db.query(
    `SELECT id, title, body, level, pinned, created_at FROM announcements
     WHERE enabled = 1 AND (start_at IS NULL OR start_at <= ?) AND (end_at IS NULL OR end_at >= ?)
     ORDER BY pinned DESC, id DESC LIMIT 10`,
    [now, now]
  );

  const versions = await db.query(
    'SELECT version, platform, channel, force_update, min_version, title, changelog, download_url, size, sha256, created_at FROM app_versions WHERE enabled = 1 AND platform = ? AND channel = ?',
    [platform, channel]
  );
  // 取比当前版本新的所有版本中版本号最高的一个（不能依赖插入顺序）
  const newer = versions.filter((v) => cmpVersion(v.version, version) > 0);
  const latest = newer.sort((a, b) => cmpVersion(b.version, a.version))[0] || null;
  const forceUpdate = !!latest && (
    latest.force_update === 1 ||
    (!!latest.min_version && cmpVersion(version, latest.min_version) < 0)
  );

  return ok(res, {
    serverTime: now,
    maintenance: settings.getBool('maintenance_mode', false),
    maintenanceMessage: String(settings.get('maintenance_message', '') || ''),
    announcements: announcements.map((a) => ({
      id: a.id, title: a.title, body: a.body, level: a.level, pinned: !!a.pinned, createdAt: a.created_at,
    })),
    update: latest ? {
      version: latest.version,
      title: latest.title,
      changelog: latest.changelog,
      downloadUrl: latest.download_url,
      size: latest.size,
      sha256: latest.sha256,
      force: forceUpdate,
      minVersion: latest.min_version || '',
      releasedAt: latest.created_at,
    } : null,
    features: {
      ai: true,
      sync: true,
      weather: true,
    },
  });
}));

const heartbeatSchema = z.object({
  version: z.string().max(32).optional().default(''),
  platform: z.string().max(16).optional().default('win'),
});

router.post('/heartbeat', requireUser, wrap(async (req, res) => {
  const body = heartbeatSchema.parse(req.body || {});
  await users.touchActive(req.user.id, req.clientIp);
  return ok(res, { serverTime: nowIso(), version: body.version, ok: true });
}));

module.exports = router;
module.exports.cmpVersion = cmpVersion;
