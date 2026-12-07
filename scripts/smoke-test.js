'use strict';

/**
 * 端到端冒烟测试：真实起服务 + 真实 HTTP 请求，覆盖全部关键接口。
 * 用法：npm run smoke
 * 说明：使用独立的临时数据库，不会动生产数据。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// 独立库 + 测试配置（必须在 require 业务代码之前设置环境变量）
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-smoke-'));
process.env.SQLITE_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
process.env.ADMIN_ACCOUNT = 'admin';
process.env.ADMIN_PASSWORD = 'Admin@2026';
process.env.LLM_PROVIDER = 'mock';
process.env.PORT = '3999';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';

const { app } = require('../src/index');
const { db } = require('../src/db');
const { migrate } = require('../src/db/schema');
const settings = require('../src/lib/settings');
const { hashPassword } = require('../src/lib/crypto');

let server;
const BASE = 'http://127.0.0.1:3999';
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(name + (extra ? ' → ' + extra : ''));
    console.log(`  ✗ ${name}${extra ? ' → ' + extra : ''}`);
  }
}

async function req(method, url, { token, body, raw } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
  return { status: res.status, json, raw };
}

async function main() {
  await migrate();
  await settings.load(true);
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO users (account, password_hash, nickname, role, status, energy, plan, registered_at, created_at, updated_at)
     VALUES (?, ?, ?, 'admin', 'active', 0, 'lifetime', ?, ?, ?)`,
    ['admin', hashPassword('Admin@2026'), '超级管理员', now, now, now]
  );
  await settings.set('daily_free_energy', 20, 'test');

  server = app.listen(3999);

  console.log('\n=== 1. 健康检查与基础 ===');
  let r = await req('GET', '/health');
  check('GET /health 返回 200', r.status === 200 && r.json.data.status === 'healthy', JSON.stringify(r.json));

  r = await req('GET', '/api/v1/nope');
  check('未知接口返回 404 且结构统一', r.status === 404 && r.json.code === 4040);

  console.log('\n=== 2. 注册与登录 ===');
  r = await req('POST', '/api/v1/auth/register', { body: { account: 'tester01', password: 'pass1234', nickname: '测试用户' } });
  check('注册成功返回 token', r.status === 201 && !!r.json.data.token, JSON.stringify(r.json));
  const regEnergy = r.json.data?.user?.energy;
  check('新用户获赠能量', regEnergy === 100, `energy=${regEnergy}`);

  r = await req('POST', '/api/v1/auth/register', { body: { account: 'tester01', password: 'pass1234' } });
  check('重复注册被拒绝', r.status === 400);

  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'wrong' } });
  check('错误密码返回 401', r.status === 401);

  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'pass1234' } });
  check('登录成功返回 token/vip/energy', r.status === 200 && !!r.json.data.token && r.json.data.vip === false, JSON.stringify(r.json));
  let userToken = r.json.data.token;

  r = await req('GET', '/api/v1/auth/profile', { token: userToken });
  check('profile 返回用户信息', r.status === 200 && r.json.data.user.account === 'tester01');

  r = await req('GET', '/api/v1/auth/profile');
  check('无 token 访问被拒 401', r.status === 401);

  r = await req('POST', '/api/v1/auth/admin-login', { body: { account: 'tester01', password: 'pass1234' } });
  check('普通用户无法登录管理后台', r.status === 403);

  r = await req('POST', '/api/v1/auth/admin-login', { body: { account: 'admin', password: 'Admin@2026' } });
  check('管理员登录成功', r.status === 200 && !!r.json.data.token, JSON.stringify(r.json));
  const adminToken = r.json.data.token;

  console.log('\n=== 3. 额度与能量（对齐客户端 cloud.js） ===');
  r = await req('GET', '/api/v1/user/quota', { token: userToken });
  check('quota 含 used/total/vip/remaining', r.status === 200
    && 'used' in r.json.data && 'total' in r.json.data && 'vip' in r.json.data && 'remaining' in r.json.data,
    JSON.stringify(r.json.data));

  r = await req('GET', '/api/v1/user/energy', { token: userToken });
  check('energy 含 energy/vip', r.status === 200 && typeof r.json.data.energy === 'number' && 'vip' in r.json.data, JSON.stringify(r.json.data));
  const before = r.json.data.energy;

  console.log('\n=== 4. AI 接口（mock 模型） ===');
  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '你好', sessionId: '' } });
  check('chat 返回 reply/sessionId/energy', r.status === 200 && !!r.json.data.reply && !!r.json.data.sessionId && typeof r.json.data.energy === 'number', JSON.stringify(r.json));
  const sid = r.json.data.sessionId;
  const afterChat = r.json.data.energy;
  check('chat 扣减能量（2）', before - afterChat === 2, `${before} → ${afterChat}`);

  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '继续', sessionId: sid } });
  check('多轮对话沿用 sessionId', r.status === 200 && r.json.data.sessionId === sid);
  const afterChat2 = r.json.data.energy;
  check('第二次 chat 再扣 2', afterChat - afterChat2 === 2, `${afterChat} → ${afterChat2}`);

  r = await req('GET', `/api/v1/ai/sessions/${sid}`, { token: userToken });
  check('会话消息已落库（4 条）', r.status === 200 && r.json.data.messages.length === 4, `count=${r.json.data.messages?.length}`);

  r = await req('POST', '/api/v1/ai/todo', { token: userToken, body: { message: '明天要准备周会' } });
  check('todo 返回可解析的多行待办', r.status === 200 && r.json.data.reply.split('\n').length >= 3, JSON.stringify(r.json.data));
  const afterTodo = r.json.data.energy;
  const todoCost = afterChat2 - afterTodo;
  check('todo 扣减能量（3）', todoCost === 3, `${afterChat2} → ${afterTodo}（实扣 ${todoCost}）`);

  r = await req('POST', '/api/v1/ai/report', { token: userToken, body: { message: '写周报', deepThink: true } });
  check('report 返回周报内容', r.status === 200 && /本周工作/.test(r.json.data.reply), JSON.stringify(r.json.data).slice(0, 200));
  const afterReport = r.json.data.energy;
  check('report+深度思考扣减能量（5+3）', afterTodo - afterReport === 8, `${afterTodo} → ${afterReport}`);

  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '' } });
  check('空消息被参数校验拒绝', r.status === 400);

  console.log('\n=== 5. 每日免费能量 ===');
  // 注意：登录时已发放过一次当日免费能量，此处验证「同日不重复发放」
  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '再问一次' } });
  const e1 = r.json.data.energy;
  check('AI 调用仅扣费，不再重复发放每日能量（-2）', e1 === afterReport - 2, `${afterReport} → ${e1}`);
  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '第三次' } });
  check('同日不再重复发放每日能量', r.json.data.energy === e1 - 2, `${e1} → ${r.json.data.energy}`);

  console.log('\n=== 6. 云同步 ===');
  r = await req('POST', '/api/v1/user/sync/push', { token: userToken, body: { todos: [{ id: 't1', title: '测试待办' }], settings: { theme: 'cyan' } } });
  check('push 返回 version=1', r.status === 200 && r.json.data.version === 1, JSON.stringify(r.json));

  r = await req('POST', '/api/v1/user/sync/pull', { token: userToken, body: { scope: 'all' } });
  check('pull 返回推送的数据', r.status === 200 && r.json.data.data.todos?.[0]?.title === '测试待办', JSON.stringify(r.json));

  r = await req('POST', '/api/v1/user/sync/pull', { token: userToken, body: { scope: 'settings' } });
  check('按 scope 拉取只返回对应部分', r.status === 200 && r.json.data.data.theme === 'cyan' && !r.json.data.data.todos);

  r = await req('POST', '/api/v1/user/sync/push', { token: userToken, body: { settings: { theme: 'dark' } } });
  check('增量 push 递增 version=2', r.status === 200 && r.json.data.version === 2);

  r = await req('POST', '/api/v1/user/sync/pull', { token: userToken, body: { scope: 'all' } });
  check('增量合并保留未提交字段', r.status === 200 && r.json.data.data.todos?.length === 1 && r.json.data.data.settings.theme === 'dark');

  console.log('\n=== 7. 升级与订单（不直接置 VIP） ===');
  r = await req('POST', '/api/v1/user/upgrade', { token: userToken, body: { plan: 'vip' } });
  check('upgrade 创建 pending 订单', r.status === 200 && r.json.data.status === 'pending' && !!r.json.data.orderNo, JSON.stringify(r.json));
  const orderNo = r.json.data.orderNo;

  r = await req('GET', '/api/v1/user/quota', { token: userToken });
  check('未支付不会变成 VIP', r.json.data.vip === false);

  r = await req('POST', '/api/v1/pay/confirm', { token: userToken, body: { orderNo } });
  check('普通用户不能确认发货', r.status === 403);

  r = await req('POST', '/api/v1/pay/confirm', { token: adminToken, body: { orderNo } });
  check('管理员确认发货成功', r.status === 200 && r.json.data.delivered === true, JSON.stringify(r.json));

  r = await req('GET', '/api/v1/user/quota', { token: userToken });
  check('发货后成为 VIP', r.json.data.vip === true, JSON.stringify(r.json.data));

  r = await req('POST', '/api/v1/pay/confirm', { token: adminToken, body: { orderNo } });
  check('重复确认幂等（不重复发货）', r.status === 200 && r.json.data.delivered === false);

  console.log('\n=== 8. 天气 ===');
  r = await req('GET', '/api/v1/weather?city=' + encodeURIComponent('上海'));
  if (r.status === 200) {
    const d = r.json.data;
    check('天气含 current.temp/desc/icon', typeof d.current?.temp === 'number' && !!d.current?.desc && !!d.current?.icon, JSON.stringify(d.current));
    check('天气含 daily 数组（<=4 天）', Array.isArray(d.daily) && d.daily.length > 0 && d.daily.length <= 4, `len=${d.daily?.length}`);
    check('daily 每项含 max/min/desc/icon', d.daily.every((x) => 'max' in x && 'min' in x && !!x.desc && !!x.icon));
    r = await req('GET', '/api/v1/weather?city=' + encodeURIComponent('上海'));
    check('二次请求命中缓存', r.json.data.source === 'cache', `source=${r.json.data.source}`);
  } else {
    console.log(`  ! 天气接口依赖外网，本次跳过（${r.json.message}）`);
  }
  r = await req('GET', '/api/v1/weather');
  check('缺少 city 参数返回 400', r.status === 400);

  console.log('\n=== 9. 客户端引导 ===');
  r = await req('GET', '/api/v1/client/bootstrap?version=1.0.0&platform=win');
  check('bootstrap 无需登录即可访问', r.status === 200 && Array.isArray(r.json.data.announcements) && 'update' in r.json.data);

  console.log('\n=== 10. 管理端：用户管理 ===');
  r = await req('GET', '/api/admin/stats', { token: adminToken });
  check('stats 返回概览与趋势', r.status === 200 && typeof r.json.data.overview.totalUsers === 'number' && r.json.data.trend.length === 14, JSON.stringify(r.json.data?.overview));
  check('stats 统计到 AI 调用', r.json.data.overview.ai7 >= 5, `ai7=${r.json.data.overview.ai7}`);

  r = await req('GET', '/api/admin/users?q=tester01', { token: adminToken });
  check('用户搜索命中', r.status === 200 && r.json.data.total === 1 && r.json.data.users[0].account === 'tester01');
  const uid = r.json.data.users[0].id;

  r = await req('GET', `/api/admin/users/${uid}`, { token: adminToken });
  check('用户详情含能量/AI/订单流水', r.status === 200 && r.json.data.energyLogs.length > 0 && r.json.data.aiLogs.length > 0 && r.json.data.orders.length > 0);

  r = await req('POST', `/api/admin/users/${uid}/energy`, { token: adminToken, body: { delta: 500, remark: '测试发放' } });
  check('管理员发放能量 +500', r.status === 200 && typeof r.json.data.energy === 'number', JSON.stringify(r.json));

  r = await req('GET', '/api/v1/user/energy', { token: userToken });
  const eAfterGrant = r.json.data.energy;
  check('用户侧看到余额已增加', eAfterGrant === r.json.data.energy && eAfterGrant >= 500, `energy=${eAfterGrant}`);

  r = await req('POST', `/api/admin/users/${uid}/energy`, { token: adminToken, body: { delta: -100000, remark: '超额扣减' } });
  check('扣减到负数被拒绝', r.status === 403, JSON.stringify(r.json));

  r = await req('POST', `/api/admin/users/${uid}/status`, { token: adminToken, body: { status: 'disabled' } });
  check('封禁用户成功', r.status === 200 && r.json.data.status === 'disabled');

  r = await req('GET', '/api/v1/user/energy', { token: userToken });
  check('封禁后其 token 立即失效', r.status === 401 || r.status === 403, `status=${r.status}`);

  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'pass1234' } });
  check('封禁后无法登录', r.status === 403);

  r = await req('POST', `/api/admin/users/${uid}/status`, { token: adminToken, body: { status: 'active' } });
  check('解封成功', r.status === 200);

  r = await req('POST', `/api/admin/users/${uid}/vip`, { token: adminToken, body: { days: 30 } });
  check('开通 VIP 30 天', r.status === 200 && r.json.data.vip === true && !!r.json.data.vipExpireAt);

  r = await req('DELETE', `/api/admin/users/${uid}/vip`, { token: adminToken });
  check('撤销 VIP', r.status === 200 && r.json.data.vip === false);

  r = await req('POST', '/api/admin/users', { token: adminToken, body: { account: 'vipuser', password: 'pass1234', energy: 50, vipDays: 7 } });
  check('管理员创建用户', r.status === 201 && r.json.data.user.energy === 50 && r.json.data.user.vip === true, JSON.stringify(r.json));

  r = await req('POST', '/api/admin/users', { token: adminToken, body: { account: 'vipuser', password: 'pass1234' } });
  check('创建重复账号被拒绝', r.status === 400);

  r = await req('POST', '/api/admin/users/1/status', { token: adminToken, body: { status: 'disabled' } });
  check('不能停用自己', r.status === 400);

  console.log('\n=== 11. 管理端：日志/配置/公告/版本/兑换码 ===');
  r = await req('GET', '/api/admin/ai/logs?fail=1', { token: adminToken });
  check('AI 日志可按失败筛选', r.status === 200 && Array.isArray(r.json.data.logs));

  r = await req('GET', '/api/admin/energy/logs', { token: adminToken });
  check('能量流水可查询', r.status === 200 && r.json.data.logs.length > 0);

  r = await req('GET', '/api/admin/settings', { token: adminToken });
  check('系统配置可读取且密钥脱敏', r.status === 200 && !!r.json.data.settings && Array.isArray(r.json.data.providers));

  r = await req('PUT', '/api/admin/settings', { token: adminToken, body: { settings: { energy_cost_chat: 4, llm_api_key: 'sk-test-1234567890abcdef' } } });
  check('配置更新成功', r.status === 200 && r.json.data.settings.energy_cost_chat === 4);
  check('密钥回显已掩码', /\*\*\*\*/.test(r.json.data.settings.llm_api_key), r.json.data.settings.llm_api_key);

  // 用 client 通道 token 验证新费率（admin token 不能调用客户端接口）
  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'pass1234' } });
  userToken = r.json.data.token;
  r = await req('GET', '/api/v1/user/energy', { token: userToken });
  const eBeforeNewRate = r.json.data.energy;
  r = await req('POST', '/api/v1/ai/chat', { token: userToken, body: { message: '验证新费率' } });
  check('新费率立即生效（chat=4）', r.status === 200 && eBeforeNewRate - r.json.data.energy === 4, `${eBeforeNewRate} → ${r.json.data.energy}`);

  r = await req('PUT', '/api/admin/settings', { token: adminToken, body: { settings: { llm_api_key: 'sk-****cdef' } } });
  r = await req('GET', '/api/admin/settings', { token: adminToken });
  check('掩码值不会覆盖真实密钥（仍是 sk-test-...）', r.json.data.settings.llm_api_key === 'sk-t****cdef', r.json.data.settings.llm_api_key);

  r = await req('POST', '/api/admin/announcements', { token: adminToken, body: { title: '测试公告', body: '内容', level: 'warn', pinned: true } });
  check('创建公告', r.status === 201 && !!r.json.data.id);
  const annId = r.json.data.id;

  r = await req('GET', '/api/v1/client/bootstrap?version=1.0.0&platform=win');
  check('客户端可拉到公告', r.json.data.announcements.some((a) => a.title === '测试公告'));

  r = await req('PUT', `/api/admin/announcements/${annId}`, { token: adminToken, body: { enabled: false } });
  check('停用公告', r.status === 200);
  r = await req('GET', '/api/v1/client/bootstrap?version=1.0.0&platform=win');
  check('停用后客户端不再看到', !r.json.data.announcements.some((a) => a.title === '测试公告'));

  r = await req('POST', '/api/admin/versions', { token: adminToken, body: { version: '1.1.0', title: '新版本', changelog: '修复若干问题', downloadUrl: 'https://example.com/setup.exe', forceUpdate: false } });
  check('创建版本 1.1.0', r.status === 201);
  r = await req('POST', '/api/admin/versions', { token: adminToken, body: { version: '1.0.5', title: '补丁', changelog: '小修' } });
  check('创建版本 1.0.5', r.status === 201);
  r = await req('GET', '/api/v1/client/bootstrap?version=1.0.0&platform=win');
  check('旧版本收到更新提示（取最新版 1.1.0）', r.json.data.update?.version === '1.1.0' && r.json.data.update.force === false, JSON.stringify(r.json.data.update));  r = await req('GET', '/api/v1/client/bootstrap?version=1.2.0&platform=win');
  check('新版本不收到更新提示', r.json.data.update === null);

  r = await req('POST', '/api/admin/versions', { token: adminToken, body: { version: '1.2.0', forceUpdate: true, minVersion: '1.2.0' } });
  check('创建强制版本 1.2.0', r.status === 201);
  r = await req('GET', '/api/v1/client/bootstrap?version=1.0.0&platform=win');
  check('强制更新标记生效', r.json.data.update?.force === true, JSON.stringify(r.json.data.update));

  r = await req('POST', '/api/admin/redeem-codes', { token: adminToken, body: { type: 'energy', value: 200, count: 3 } });
  check('批量生成兑换码', r.status === 201 && r.json.data.codes.length === 3, JSON.stringify(r.json));
  const code = r.json.data.codes[0];

  // 前面封禁测试已撤销该用户全部 token，这里重新登录取新 token
  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'pass1234' } });
  check('解封后可重新登录', r.status === 200 && !!r.json.data.token, JSON.stringify(r.json));
  userToken = r.json.data.token;

  r = await req('GET', '/api/v1/user/energy', { token: userToken });
  const eBeforeRedeem = r.json.data.energy;
  r = await req('POST', '/api/v1/user/redeem', { token: userToken, body: { code } });
  check('兑换码兑换能量 +200', r.status === 200 && r.json.data.type === 'energy' && r.json.data.energy === eBeforeRedeem + 200, `${eBeforeRedeem} → ${r.json.data.energy}`);

  r = await req('POST', '/api/v1/user/redeem', { token: userToken, body: { code } });
  check('兑换码不可重复使用', r.status === 400, JSON.stringify(r.json));

  r = await req('POST', '/api/v1/user/redeem', { token: userToken, body: { code: 'AAAA-BBBB-CCCC-DDDD' } });
  check('不存在的兑换码被拒绝', r.status === 404);

  r = await req('GET', '/api/admin/audit-logs', { token: adminToken });
  check('审计日志已记录管理操作', r.status === 200 && r.json.data.logs.length >= 10, `count=${r.json.data.logs.length}`);
  check('审计含封禁动作', r.json.data.logs.some((l) => l.action === 'user.disable'));

  r = await req('POST', '/api/admin/ops/cleanup', { token: adminToken });
  check('运维清理接口可用', r.status === 200 && typeof r.json.data.tokensPurged === 'number');

  r = await req('GET', '/api/admin/ops/info', { token: adminToken });
  check('运维信息可读取', r.status === 200 && !!r.json.data.node && r.json.data.dbDriver === 'sqlite');

  console.log('\n=== 12. 越权与安全 ===');
  r = await req('GET', '/api/admin/users', { token: userToken });
  check('普通用户访问管理端被拒', r.status === 401 || r.status === 403, `status=${r.status}`);

  r = await req('GET', '/api/admin/users');
  check('无 token 访问管理端被拒', r.status === 401);

  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: "' OR '1'='1" } });
  check('SQL 注入式输入不会绕过登录', r.status === 401);

  r = await req('POST', '/api/v1/auth/password', { token: userToken, body: { oldPassword: 'pass1234', newPassword: 'newpass123' } });
  check('修改密码成功', r.status === 200 && r.json.data.changed === true, JSON.stringify(r.json));

  r = await req('GET', '/api/v1/auth/profile', { token: userToken });
  check('改密后当前会话仍有效', r.status === 200, JSON.stringify(r.json));

  r = await req('POST', '/api/v1/auth/login', { body: { account: 'tester01', password: 'newpass123' } });
  check('新密码可登录', r.status === 200 && !!r.json.data.token, JSON.stringify(r.json));
  const freshToken = r.json.data.token;

  console.log('\n=== 13. 退出登录 ===');
  r = await req('POST', '/api/v1/auth/logout', { token: freshToken });
  check('退出登录成功', r.status === 200 && r.json.data.loggedOut === true, JSON.stringify(r.json));
  r = await req('GET', '/api/v1/auth/profile', { token: freshToken });
  check('退出后 token 失效', r.status === 401);

  console.log('\n' + '='.repeat(52));
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) {
    console.log('\n失败项：');
    failures.forEach((f) => console.log('  - ' + f));
  }
  console.log('='.repeat(52) + '\n');
}

main()
  .catch((e) => {
    console.error('\n[smoke] 异常中断：', e);
    fail++;
  })
  .finally(async () => {
    try { if (server) server.close(); } catch (_) { /* ignore */ }
    try { await db.close(); } catch (_) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    process.exit(fail ? 1 : 0);
  });
