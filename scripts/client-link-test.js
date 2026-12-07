'use strict';

/**
 * 桌面客户端 ↔ 云端服务 联通测试。
 * 用法：node scripts/client-link-test.js [baseUrl] [account] [password]
 * 作用：按客户端 src/main/cloud.js 的调用方式逐个打接口，确认字段能对上。
 * 不会修改任何文件；会产生一个测试账号和若干调用记录。
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:3080').replace(/\/+$/, '');
const ACCOUNT = process.argv[3] || 'linktest' + Date.now().toString(36).slice(-4);
const PASSWORD = process.argv[4] || 'pass1234';
const PREFIX = '/api/v1';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (extra ? ' → ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}

async function call(method, pathKey, { token, body, ep } = {}) {
  const endpoint = ep || pathKey;
  const url = `${BASE}${PREFIX}${endpoint}`;
  const res = await fetch(url, {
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
  return { status: res.status, json, payload: (json && json.data) || json };
}

async function main() {
  console.log(`\n目标服务：${BASE}`);
  console.log(`测试账号：${ACCOUNT}\n`);

  console.log('=== 1. 健康检查 ===');
  let r = await fetch(BASE + '/health').then((x) => x.json()).catch((e) => ({ code: -1, message: e.message }));
  check('服务可达', r.code === 0, JSON.stringify(r));

  console.log('\n=== 2. 注册（对齐 cloud.login 之前的注册流程）===');
  r = await call('POST', '/auth/register', { body: { account: ACCOUNT, password: PASSWORD } });
  check('注册返回 token', r.status === 201 && !!r.payload.token, JSON.stringify(r.json).slice(0, 200));
  let token = r.payload.token;

  console.log('\n=== 3. 登录（cloud.login）===');
  r = await call('POST', '/auth/login', { body: { account: ACCOUNT, password: PASSWORD } });
  check('login 返回 token/vip/energy', r.status === 200 && !!r.payload.token && 'vip' in r.payload && typeof r.payload.energy === 'number', JSON.stringify(r.json).slice(0, 250));
  token = r.payload.token;

  console.log('\n=== 4. cloud.aiChat ===');
  r = await call('POST', '/ai/chat', { token, body: { message: '帮我规划今天的工作', sessionId: '' } });
  check('aiChat 返回 reply/sessionId/energy', r.status === 200 && typeof r.payload.reply === 'string' && !!r.payload.sessionId && typeof r.payload.energy === 'number', JSON.stringify(r.json).slice(0, 250));
  const sid = r.payload.sessionId;

  r = await call('POST', '/ai/chat', { token, body: { message: '再补充两点', sessionId: sid } });
  check('多轮对话 sessionId 保持一致', r.payload.sessionId === sid);

  console.log('\n=== 5. cloud.aiGenerate（todo / report）===');
  r = await call('POST', '/ai/todo', { token, body: { message: '明天上午开项目评审会' } });
  const todoLines = String(r.payload.reply || '').split('\n').map((s) => s.replace(/^[\d\-.*、)\s]+/, '').trim()).filter(Boolean);
  check('aiGenerate(todo) 返回可解析多行待办', r.status === 200 && todoLines.length >= 3, `lines=${todoLines.length}`);

  r = await call('POST', '/ai/report', { token, body: { message: '写一份本周周报', deepThink: true, onlineSearch: true } });
  check('aiGenerate(report) 返回周报文本', r.status === 200 && String(r.payload.reply || '').length > 30, JSON.stringify(r.json).slice(0, 200));

  console.log('\n=== 6. cloud.getQuota / getEnergy ===');
  r = await call('GET', '/user/quota', { token });
  const q = r.payload;
  check('getQuota 字段齐全（used/total/vip/expired/remaining）',
    r.status === 200 && 'used' in q && 'total' in q && 'vip' in q && 'expired' in q && 'remaining' in q,
    JSON.stringify(q));

  r = await call('GET', '/user/energy', { token });
  check('getEnergy 字段齐全（energy/vip）', r.status === 200 && typeof r.payload.energy === 'number' && 'vip' in r.payload, JSON.stringify(r.payload));

  console.log('\n=== 7. cloud.syncPush / syncPull ===');
  r = await call('POST', '/user/sync/push', { token, body: { todos: [{ id: 't1', title: '联通测试待办' }], settings: { theme: 'cyan' } } });
  check('syncPush 成功', r.status === 200 && !!r.payload.version, JSON.stringify(r.json).slice(0, 200));

  r = await call('POST', '/user/sync/pull', { token, body: { scope: 'all' } });
  check('syncPull 返回 data.todos', r.status === 200 && r.payload.data && r.payload.data.todos && r.payload.data.todos[0].title === '联通测试待办', JSON.stringify(r.json).slice(0, 250));

  console.log('\n=== 8. cloud.upgrade（只创建订单）===');
  r = await call('POST', '/user/upgrade', { token, body: { plan: 'vip' } });
  check('upgrade 返回 orderNo 且状态 pending', r.status === 200 && !!r.payload.orderNo && r.payload.status === 'pending', JSON.stringify(r.json).slice(0, 200));
  const orderNo = r.payload.orderNo;

  r = await call('GET', '/user/quota', { token });
  check('未支付不会变为 VIP', r.payload.vip === false, JSON.stringify(r.payload));

  console.log('\n=== 9. 兑换码 / 订单 ===');
  r = await call('GET', '/user/orders', { token });
  check('订单列表含刚创建的订单', r.status === 200 && r.payload.orders.some((o) => o.orderNo === orderNo), JSON.stringify(r.json).slice(0, 200));

  console.log('\n=== 10. 新增接口（profile / logout / plans / energyLogs）===');
  r = await call('GET', '/auth/profile', { token });
  check('getProfile 返回 user 对象', r.status === 200 && r.payload.user && r.payload.user.account === ACCOUNT, JSON.stringify(r.json).slice(0, 200));

  r = await call('GET', '/user/plans', { token });
  check('getPlans 返回套餐数组', r.status === 200 && Array.isArray(r.payload.plans) && r.payload.plans.length > 0);

  r = await call('GET', '/user/energy/logs?limit=10', { token });
  check('getEnergyLogs 返回流水', r.status === 200 && Array.isArray(r.payload.logs) && r.payload.logs.length > 0, JSON.stringify(r.json).slice(0, 200));

  console.log('\n=== 11. cloud.bootstrap（无需登录）===');
  r = await call('GET', '/client/bootstrap?version=1.0.0&platform=win');
  check('bootstrap 返回公告/更新/维护字段', r.status === 200 && Array.isArray(r.payload.announcements) && 'update' in r.payload && 'maintenance' in r.payload, JSON.stringify(r.json).slice(0, 250));

  console.log('\n=== 12. 天气（cloud.endpoints.weather）===');
  r = await call('GET', '/weather?city=' + encodeURIComponent('北京'));
  if (r.status === 200) {
    const w = r.payload;
    check('天气 current 含 temp/desc/icon', w.current && typeof w.current.temp === 'number' && !!w.current.desc && !!w.current.icon, JSON.stringify(w.current));
    check('天气 daily 为数组（<=4）', Array.isArray(w.daily) && w.daily.length > 0 && w.daily.length <= 4);
    check('daily 每项含 max/min/desc/icon', w.daily.every((d) => 'max' in d && 'min' in d && !!d.desc && !!d.icon));
  } else {
    console.log(`  ! 天气依赖外网，本次跳过（${r.json.message || r.status}）`);
  }

  console.log('\n=== 13. cloud.checkAdmin（普通用户）===');
  r = await call('GET', '/auth/profile', { token });
  check('普通用户 isAdmin=false', r.payload.user && r.payload.user.role !== 'admin');

  console.log('\n=== 14. cloud.logout ===');
  r = await call('POST', '/auth/logout', { token });
  check('logout 成功', r.status === 200 && r.payload.loggedOut === true, JSON.stringify(r.json).slice(0, 200));

  r = await call('GET', '/auth/profile', { token });
  check('logout 后 token 失效', r.status === 401);

  console.log('\n' + '='.repeat(52));
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) { console.log('\n失败项：'); failures.forEach((f) => console.log('  - ' + f)); }
  console.log('='.repeat(52) + '\n');
}

main().catch((e) => {
  console.error('\n[link-test] 异常：', e.message);
  process.exit(1);
}).finally(() => process.exit(fail ? 1 : 0));
