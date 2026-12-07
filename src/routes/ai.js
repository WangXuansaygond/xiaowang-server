'use strict';

/**
 * AI 接口路由：/api/v1/ai/*
 * 严格对齐桌面客户端 src/main/cloud.js 的约定：
 *   POST /ai/chat    { message, sessionId, model?, deepThink?, onlineSearch? } → { reply, sessionId, model, energy }
 *   POST /ai/todo    { message, deepThink?, onlineSearch? }                    → { reply, energy }
 *   POST /ai/report  { message, deepThink?, onlineSearch? }                    → { reply, energy }
 * 计费：先扣能量再调用模型；调用失败自动退回能量。
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');

const { db, nowIso } = require('../db');
const { env } = require('../env');
const { ok, wrap, errors } = require('../lib/respond');
const { requireUser } = require('../lib/auth');
const llm = require('../lib/llm');
const prompts = require('../lib/prompts');
const users = require('../lib/users');
const settings = require('../lib/settings');
const { randomToken } = require('../lib/crypto');

const router = express.Router();

const aiLimiter = rateLimit({
  windowMs: env.limits.rateWindowMs,
  max: env.limits.aiRateMax,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ code: 4290, message: 'AI 调用过于频繁，请稍后再试', data: null }),
});

const chatSchema = z.object({
  message: z.string().min(1, '消息不能为空').max(8000),
  sessionId: z.string().max(64).optional().default(''),
  model: z.string().max(64).optional().default(''),
  deepThink: z.boolean().optional().default(false),
  onlineSearch: z.boolean().optional().default(false),
});
const genSchema = z.object({
  message: z.string().min(1, '内容不能为空').max(8000),
  deepThink: z.boolean().optional().default(false),
  onlineSearch: z.boolean().optional().default(false),
});

/** 读取会话历史（仅 chat 场景） */
async function loadHistory(sessionId, userId) {
  if (!sessionId) return [];
  const owns = await db.get('SELECT id FROM ai_sessions WHERE session_id = ? AND user_id = ?', [sessionId, userId]);
  if (!owns) return [];
  const rows = await db.query('SELECT role, content FROM ai_messages WHERE session_id = ? ORDER BY id ASC LIMIT 40', [sessionId]);
  return rows.map((r) => ({ role: r.role, content: r.content }));
}

/** 写入会话与消息 */
async function persistMessages(sessionId, userId, kind, userText, reply) {
  const now = nowIso();
  const exists = await db.get('SELECT id FROM ai_sessions WHERE session_id = ?', [sessionId]);
  if (!exists) {
    await db.run(
      'INSERT INTO ai_sessions (user_id, session_id, kind, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, sessionId, kind, String(userText).slice(0, 60), now, now]
    );
  } else {
    await db.run('UPDATE ai_sessions SET updated_at = ? WHERE session_id = ?', [now, sessionId]);
  }
  await db.run('INSERT INTO ai_messages (session_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    [sessionId, userId, 'user', String(userText).slice(0, 8000), now]);
  await db.run('INSERT INTO ai_messages (session_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    [sessionId, userId, 'assistant', String(reply).slice(0, 20000), now]);
}

/** 统一执行：校验 → 扣能量 → 调模型 → 记录 → 失败退回 */
async function runAi({ req, kind, userText, sessionId, deepThink, onlineSearch, modelOverride }) {
  const user = req.user;
  const cost = users.calcAiCost(kind, { deepThink, onlineSearch });

  // 1) 事务内：每日免费能量 + 预扣能量 + 额度
  let balance;
  try {
    balance = await db.transaction(async (t) => {
      // 每日免费能量（幂等）
      const daily = settings.getNumber('daily_free_energy', env.signup.dailyFree);
      if (daily > 0) {
        const today = new Date().toISOString().slice(0, 10);
        const ref = `daily:${today}`;
        const had = await t.get('SELECT id FROM energy_logs WHERE user_id = ? AND ref = ? LIMIT 1', [user.id, ref]);
        if (!had) await users.changeEnergy(user.id, daily, { reason: 'daily', ref, remark: '每日免费能量' }, t);
      }
      await users.consumeQuota(user.id, t);
      if (cost > 0) {
        return await users.changeEnergy(user.id, -cost, { reason: `ai_${kind}`, remark: 'AI 调用消耗' }, t);
      }
      const u = await t.get('SELECT energy FROM users WHERE id = ?', [user.id]);
      return u.energy;
    });
  } catch (e) {
    throw e;
  }

  // 2) 调模型
  const started = Date.now();
  let result;
  let errText = '';
  try {
    const history = kind === 'chat' ? await loadHistory(sessionId, user.id) : [];
    const messages = prompts.buildMessages(kind, userText, history);
    result = await llm.chat(messages, { deepThink, onlineSearch, model: modelOverride });
  } catch (e) {
    errText = e.message || '模型调用失败';
    // 3) 失败退回能量
    if (cost > 0) {
      try {
        balance = await users.changeEnergy(user.id, cost, { reason: 'ai_refund', remark: `调用失败退回：${errText.slice(0, 80)}` });
      } catch (_) { /* 退回失败不影响主流程 */ }
    }
  }

  const latencyMs = result ? result.latencyMs : Date.now() - started;

  // 4) 记录日志
  try {
    await db.run(
      `INSERT INTO ai_logs (user_id, account, kind, provider, model, deep_think, online_search, prompt_chars, reply_chars,
        tokens_in, tokens_out, energy_cost, latency_ms, ok, error, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        user.id, user.account, kind,
        result ? result.provider : llm.currentProvider(),
        result ? result.model : (modelOverride || ''),
        deepThink ? 1 : 0, onlineSearch ? 1 : 0,
        String(userText).length,
        result ? result.reply.length : 0,
        result ? result.tokensIn : 0,
        result ? result.tokensOut : 0,
        cost, latencyMs,
        result ? 1 : 0, errText.slice(0, 500),
        req.clientIp || '', nowIso(),
      ]
    );
  } catch (e) {
    console.error('[ai] 写日志失败:', e.message);
  }

  if (!result) throw errors.server(errText || 'AI 服务暂时不可用');

  // 5) 持久化会话
  if (kind === 'chat') {
    const sid = sessionId || randomToken(16);
    try { await persistMessages(sid, user.id, kind, userText, result.reply); } catch (e) { console.error('[ai] 存会话失败:', e.message); }
    return { reply: result.reply, sessionId: sid, model: result.model, energy: balance };
  }
  return { reply: result.reply, model: result.model, energy: balance };
}

/* ------------------------------ 路由 ------------------------------ */

// AI 对话（多轮）
router.post('/chat', aiLimiter, requireUser, wrap(async (req, res) => {
  const body = chatSchema.parse(req.body || {});
  const out = await runAi({
    req,
    kind: 'chat',
    userText: body.message,
    sessionId: body.sessionId,
    deepThink: body.deepThink,
    onlineSearch: body.onlineSearch,
    modelOverride: body.model,
  });
  users.touchActive(req.user.id, req.clientIp);
  return ok(res, out);
}));

// AI 写待办
router.post('/todo', aiLimiter, requireUser, wrap(async (req, res) => {
  const body = genSchema.parse(req.body || {});
  const out = await runAi({ req, kind: 'todo', userText: body.message, deepThink: body.deepThink, onlineSearch: body.onlineSearch });
  users.touchActive(req.user.id, req.clientIp);
  return ok(res, out);
}));

// AI 写周报
router.post('/report', aiLimiter, requireUser, wrap(async (req, res) => {
  const body = genSchema.parse(req.body || {});
  const out = await runAi({ req, kind: 'report', userText: body.message, deepThink: body.deepThink, onlineSearch: body.onlineSearch });
  users.touchActive(req.user.id, req.clientIp);
  return ok(res, out);
}));

// 会话列表（客户端可选调用）
router.get('/sessions', requireUser, wrap(async (req, res) => {
  const rows = await db.query(
    'SELECT session_id, kind, title, created_at, updated_at FROM ai_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50',
    [req.user.id]
  );
  return ok(res, { sessions: rows.map((r) => ({ sessionId: r.session_id, kind: r.kind, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at })) });
}));

// 会话消息
router.get('/sessions/:id', requireUser, wrap(async (req, res) => {
  const owns = await db.get('SELECT id FROM ai_sessions WHERE session_id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!owns) throw errors.notFound('会话不存在');
  const rows = await db.query('SELECT role, content, created_at FROM ai_messages WHERE session_id = ? ORDER BY id ASC LIMIT 200', [req.params.id]);
  return ok(res, { messages: rows.map((r) => ({ role: r.role, content: r.content, createdAt: r.created_at })) });
}));

// 删除会话
router.delete('/sessions/:id', requireUser, wrap(async (req, res) => {
  const owns = await db.get('SELECT id FROM ai_sessions WHERE session_id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!owns) throw errors.notFound('会话不存在');
  await db.run('DELETE FROM ai_messages WHERE session_id = ?', [req.params.id]);
  await db.run('DELETE FROM ai_sessions WHERE session_id = ?', [req.params.id]);
  return ok(res, { deleted: true });
}));

module.exports = router;
