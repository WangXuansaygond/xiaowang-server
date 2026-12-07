'use strict';

/**
 * 小王智能桌面 管理后台前端逻辑（原生 JS，无构建依赖）。
 * 所有接口统一走 /api/admin/*，登录走 /api/v1/auth/admin-login。
 */

const API = '';
const TOKEN_KEY = 'xw_admin_token';
const ADMIN_KEY = 'xw_admin_info';

let token = localStorage.getItem(TOKEN_KEY) || '';
let adminInfo = JSON.parse(localStorage.getItem(ADMIN_KEY) || '{}');
let currentPage = 'dashboard';

/* ============================ 工具 ============================ */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtDate(iso) {
  if (!iso) return '-';
  return fmtTime(iso).slice(0, 10);
}
function fmtMoney(fen) {
  return '¥' + (Number(fen || 0) / 100).toFixed(2);
}
function fmtBytes(n) {
  if (!n) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function fmtUptime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`;
}

let toastTimer = null;
function toast(msg, type = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast ' + type; }, 2600);
}

async function api(method, url, body) {
  const res = await fetch(API + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = { code: -1, message: text.slice(0, 200) }; }

  if (res.status === 401) {
    logout('登录已过期，请重新登录');
    throw new Error('unauthorized');
  }
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw new Error(json.message || `请求失败（${res.status}）`);
  }
  return json.data;
}

/* ============================ 弹窗 ============================ */
function openModal(title, bodyHtml, footHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalFoot').innerHTML = footHtml || '<button class="btn" onclick="closeModal()">关闭</button>';
  $('#modalMask').classList.remove('hidden');
}
function closeModal() {
  $('#modalMask').classList.add('hidden');
}
window.closeModal = closeModal;

function openDrawer(title, html) {
  $('#drawerTitle').textContent = title;
  $('#drawerBody').innerHTML = html;
  $('#drawerMask').classList.remove('hidden');
}
function closeDrawer() {
  $('#drawerMask').classList.add('hidden');
}

function confirmDialog(title, text, okText, onOk, danger = true) {
  openModal(
    title,
    `<div style="line-height:1.8;font-size:13px;">${text}</div>`,
    `<button class="btn" onclick="closeModal()">取消</button>
     <button class="btn ${danger ? 'danger' : 'primary'}" id="modalOk">${esc(okText)}</button>`
  );
  $('#modalOk').onclick = async () => {
    const btn = $('#modalOk');
    btn.disabled = true;
    try {
      await onOk();
      closeModal();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
}

/* ============================ 分页 ============================ */
function renderPager(el, { total, page, pageSize }, onPage) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  el.innerHTML = `
    <span>共 ${total} 条 · 第 ${page} / ${pages} 页</span>
    <button class="btn sm" ${page <= 1 ? 'disabled' : ''} data-act="prev">上一页</button>
    <button class="btn sm" ${page >= pages ? 'disabled' : ''} data-act="next">下一页</button>
  `;
  el.querySelector('[data-act="prev"]').onclick = () => page > 1 && onPage(page - 1);
  el.querySelector('[data-act="next"]').onclick = () => page < pages && onPage(page + 1);
}

/* ============================ 登录 / 登出 ============================ */
function showLogin() {
  $('#loginView').classList.remove('hidden');
  $('#appView').classList.add('hidden');
}
function showApp() {
  $('#loginView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  $('#adminName').textContent = adminInfo.nickname || adminInfo.account || '管理员';
  $('#adminAvatar').textContent = (adminInfo.nickname || adminInfo.account || 'A').slice(0, 1).toUpperCase();
  switchPage(currentPage);
}
function logout(msg) {
  token = '';
  adminInfo = {};
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ADMIN_KEY);
  showLogin();
  if (msg) toast(msg, 'error');
}

$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#loginBtn');
  const err = $('#loginError');
  err.textContent = '';
  btn.disabled = true;
  btn.textContent = '登录中…';
  try {
    const data = await api('POST', '/api/v1/auth/admin-login', {
      account: $('#loginAccount').value.trim(),
      password: $('#loginPassword').value,
    });
    token = data.token;
    adminInfo = { account: data.account, nickname: data.nickname };
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(ADMIN_KEY, JSON.stringify(adminInfo));
    $('#loginPassword').value = '';
    showApp();
    toast('登录成功', 'success');
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '登 录';
  }
};

$('#btnLogout').onclick = () => {
  confirmDialog('退出登录', '确定要退出管理后台吗？', '退出', async () => {
    try { await api('POST', '/api/v1/auth/logout'); } catch (_) { /* 忽略 */ }
    logout();
  });
};

/* ============================ 页面切换 ============================ */
const PAGE_TITLES = {
  dashboard: '数据看板', users: '用户管理', energy: '能量流水', ailogs: 'AI 调用日志',
  orders: '订单管理', redeem: '兑换码', announcements: '公告管理', versions: '版本管理',
  settings: '系统配置', audit: '审计日志',
};
const LOADERS = {
  dashboard: loadDashboard, users: loadUsers, energy: loadEnergyLogs, ailogs: loadAiLogs,
  orders: loadOrders, redeem: loadRedeem, announcements: loadAnnouncements, versions: loadVersions,
  settings: loadSettings, audit: loadAudit,
};

function switchPage(page) {
  currentPage = page;
  $$('#sideNav a').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  $$('.page').forEach((p) => p.classList.toggle('hidden', p.dataset.page !== page));
  $('#pageTitle').textContent = PAGE_TITLES[page] || '';
  $('#content').scrollTop = 0;
  const fn = LOADERS[page];
  if (fn) fn().catch((e) => { if (e.message !== 'unauthorized') toast(e.message, 'error'); });
}

$$('#sideNav a').forEach((a) => { a.onclick = () => switchPage(a.dataset.page); });
$('#btnRefresh').onclick = () => { const fn = LOADERS[currentPage]; if (fn) fn().catch((e) => toast(e.message, 'error')); };
$('#modalClose').onclick = closeModal;
$('#drawerClose').onclick = closeDrawer;
$('#modalMask').onclick = (e) => { if (e.target.id === 'modalMask') closeModal(); };
$('#drawerMask').onclick = (e) => { if (e.target.id === 'drawerMask') closeDrawer(); };

/* ============================ 数据看板 ============================ */
async function loadDashboard() {
  const [d, ops] = await Promise.all([
    api('GET', '/api/admin/stats'),
    api('GET', '/api/admin/ops/info'),
  ]);
  const o = d.overview;

  $('#serverTime').textContent = '服务器 ' + fmtTime(new Date().toISOString());

  $('#statGrid').innerHTML = [
    { label: '注册用户', value: o.totalUsers, sub: `今日 +${o.newToday} · 7 天 +${o.new7}`, cls: 'primary' },
    { label: '活跃用户（7 天）', value: o.active7, sub: `今日活跃 ${o.dau}`, cls: 'success' },
    { label: 'VIP 会员', value: o.vipUsers, sub: `在线会话 ${o.onlineNow}`, cls: 'warn' },
    { label: 'AI 调用（今日）', value: o.aiToday, sub: `7 天 ${o.ai7} · 失败 ${o.aiFailToday}`, cls: 'primary' },
    { label: '能量消耗（7 天）', value: o.energyOut7, sub: 'AI 调用合计', cls: '' },
    { label: '累计收入', value: fmtMoney(o.revenue), sub: `已付 ${o.paidOrders} 单 · 待付 ${o.pendingOrders}`, cls: 'success' },
    { label: '已停用账号', value: o.disabledUsers, sub: `正常 ${o.activeUsers}`, cls: o.disabledUsers > 0 ? 'danger' : '' },
  ].map((s) => `
    <div class="stat ${s.cls}">
      <div class="label">${esc(s.label)}</div>
      <div class="value">${esc(s.value)}</div>
      <div class="sub">${esc(s.sub)}</div>
    </div>
  `).join('');

  // 趋势柱状图
  const maxVal = Math.max(1, ...d.trend.map((t) => Math.max(t.registers, t.aiCalls)));
  $('#trendChart').innerHTML = d.trend.map((t) => `
    <div class="bar-col" title="${t.date}｜新增注册 ${t.registers}｜AI 调用 ${t.aiCalls}">
      <div class="bar-pair">
        <div class="bar reg" style="height:${Math.max(2, (t.registers / maxVal) * 170)}px"></div>
        <div class="bar ai" style="height:${Math.max(2, (t.aiCalls / maxVal) * 170)}px"></div>
      </div>
      <div class="bar-label">${t.date.slice(5)}</div>
    </div>
  `).join('');

  const maxCalls = Math.max(1, ...d.models.map((m) => m.calls));
  $('#modelList').innerHTML = d.models.length
    ? d.models.map((m) => `
        <div class="model-row">
          <div class="name" title="${esc(m.provider)} / ${esc(m.model)}">${esc(m.model || m.provider || '未知')}</div>
          <div class="barwrap"><div class="barfill" style="width:${(m.calls / maxCalls) * 100}%"></div></div>
          <div class="cnt">${m.calls}</div>
        </div>`).join('')
    : '<div class="mini-empty">暂无调用记录</div>';

  $('#llmStatus').innerHTML = `
    当前模型：<b>${esc(d.llm.label)}</b><br/>
    模型名：${esc(d.llm.model || '-')}　API Key：${d.llm.hasKey ? '<span class="tag ok">已配置</span>' : '<span class="tag warn">未配置</span>'}<br/>
    接口地址：${esc(d.llm.baseUrl || '-')}
  `;

  $('#opsInfo').innerHTML = [
    ['Node 版本', ops.node],
    ['运行平台', ops.platform],
    ['运行时长', fmtUptime(ops.uptimeSec)],
    ['内存占用', ops.memoryMB + ' MB'],
    ['数据库驱动', ops.dbDriver],
    ['数据库大小', fmtBytes(ops.dbSize)],
    ['运行环境', ops.env],
  ].map(([k, v]) => `<div><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('');
}

/* ============================ 用户管理 ============================ */
let userPage = 1;
async function loadUsers(page = userPage) {
  userPage = page;
  const q = new URLSearchParams({
    q: $('#userSearch').value.trim(),
    status: $('#userStatus').value,
    vip: $('#userVip').value,
    role: $('#userRole').value,
    page: String(page),
    pageSize: '15',
  });
  const d = await api('GET', '/api/admin/users?' + q.toString());

  const tbody = $('#userTable tbody');
  if (!d.users.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="empty">没有符合条件的用户</td></tr>';
  } else {
    tbody.innerHTML = d.users.map((u) => `
      <tr>
        <td>${u.id}</td>
        <td class="link" onclick="showUserDetail(${u.id})">${esc(u.account)}</td>
        <td>${esc(u.nickname || '-')}</td>
        <td>${u.role === 'admin' ? '<span class="tag admin">管理员</span>' : '<span class="tag">用户</span>'}</td>
        <td>${u.status === 'active' ? '<span class="tag ok">正常</span>' : '<span class="tag danger">已停用</span>'}</td>
        <td>${u.vip ? `<span class="tag vip">VIP</span><div class="text-muted" style="font-size:11px">${u.vipExpireAt ? fmtDate(u.vipExpireAt) + ' 到期' : '永久'}</div>` : '<span class="tag">普通</span>'}</td>
        <td class="num"><b>${u.energy}</b></td>
        <td class="num">${u.quotaTotal > 0 ? `${u.quotaUsed}/${u.quotaTotal}` : '<span class="text-muted">不限</span>'}</td>
        <td class="num">${u.aiCalls}</td>
        <td>${fmtTime(u.lastLoginAt)}</td>
        <td>
          <div class="acts">
            <button class="btn sm" onclick="showUserDetail(${u.id})">详情</button>
            <button class="btn sm" onclick="openEnergyModal(${u.id}, '${esc(u.account)}', ${u.energy})">能量</button>
          </div>
        </td>
      </tr>
    `).join('');
  }
  renderPager($('#userPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadUsers);
}

$('#btnUserSearch').onclick = () => loadUsers(1);
$('#btnUserReset').onclick = () => {
  $('#userSearch').value = '';
  $('#userStatus').value = '';
  $('#userVip').value = '';
  $('#userRole').value = '';
  loadUsers(1);
};
$('#userSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadUsers(1); });

/* ---- 用户详情抽屉 ---- */
window.showUserDetail = async function (id) {
  openDrawer('用户详情', '<div class="mini-empty">加载中…</div>');
  try {
    const d = await api('GET', `/api/admin/users/${id}`);
    const u = d.user;

    const kv = (k, v) => `<div class="kv"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`;
    const section = (title, body) => `<div class="drawer-section"><h4>${title}</h4>${body}</div>`;

    const base = `
      <div class="kv-grid">
        ${kv('账号', esc(u.account))}
        ${kv('昵称', esc(u.nickname || '-'))}
        ${kv('ID', u.id)}
        ${kv('角色', u.role === 'admin' ? '<span class="tag admin">管理员</span>' : '<span class="tag">用户</span>')}
        ${kv('状态', u.status === 'active' ? '<span class="tag ok">正常</span>' : '<span class="tag danger">已停用</span>')}
        ${kv('会员', u.vip ? `<span class="tag vip">VIP</span> ${u.vipExpireAt ? fmtDate(u.vipExpireAt) + ' 到期' : '永久'}` : '普通')}
        ${kv('AI 能量', `<b>${u.energy}</b>`)}
        ${kv('额度', u.quotaTotal > 0 ? `${u.quotaUsed} / ${u.quotaTotal}` : '不限')}
        ${kv('AI 调用次数', u.aiCalls)}
        ${kv('注册时间', fmtTime(u.registeredAt))}
        ${kv('最近登录', fmtTime(u.lastLoginAt))}
        ${kv('登录 IP', esc(u.lastLoginIp || '-'))}
        ${kv('最近活跃', fmtTime(u.lastActiveAt))}
        ${kv('备注', esc(u.remark || '-'))}
      </div>
      <div class="toolbar" style="margin-top:12px">
        <button class="btn sm" onclick="openEnergyModal(${u.id}, '${esc(u.account)}', ${u.energy})">调整能量</button>
        <button class="btn sm" onclick="openVipModal(${u.id}, '${esc(u.account)}')">开通 VIP</button>
        <button class="btn sm" onclick="openEditUserModal(${u.id})">编辑资料</button>
        <button class="btn sm" onclick="openResetPwdModal(${u.id}, '${esc(u.account)}')">重置密码</button>
        <button class="btn sm danger" onclick="kickUser(${u.id}, '${esc(u.account)}')">踢下线</button>
        ${u.status === 'active'
          ? `<button class="btn sm danger" onclick="toggleUserStatus(${u.id}, 'disabled', '${esc(u.account)}')">停用账号</button>`
          : `<button class="btn sm primary" onclick="toggleUserStatus(${u.id}, 'active', '${esc(u.account)}')">恢复账号</button>`}
        ${u.role === 'admin'
          ? `<button class="btn sm" onclick="setUserRole(${u.id}, 'user', '${esc(u.account)}')">取消管理员</button>`
          : `<button class="btn sm" onclick="setUserRole(${u.id}, 'admin', '${esc(u.account)}')">设为管理员</button>`}
        <button class="btn sm danger" onclick="deleteUser(${u.id}, '${esc(u.account)}')">删除</button>
      </div>
    `;

    const energyRows = d.energyLogs.length
      ? d.energyLogs.map((l) => `
          <tr>
            <td class="${l.change > 0 ? 'text-success' : 'text-danger'}"><b>${l.change > 0 ? '+' : ''}${l.change}</b></td>
            <td>${l.balance}</td>
            <td>${esc(l.reason)}</td>
            <td>${esc(l.operator || '-')}</td>
            <td class="ellip" title="${esc(l.remark)}">${esc(l.remark || '-')}</td>
            <td>${fmtTime(l.createdAt)}</td>
          </tr>`).join('')
      : '<tr><td colspan="6" class="mini-empty">暂无记录</td></tr>';

    const aiRows = d.aiLogs.length
      ? d.aiLogs.map((l) => `
          <tr>
            <td>${esc(l.kind)}</td>
            <td>${esc(l.model || l.provider || '-')}</td>
            <td>${l.energyCost}</td>
            <td>${l.tokensIn}/${l.tokensOut}</td>
            <td>${l.latencyMs}ms</td>
            <td>${l.ok ? '<span class="tag ok">成功</span>' : `<span class="tag danger" title="${esc(l.error)}">失败</span>`}</td>
            <td>${fmtTime(l.createdAt)}</td>
          </tr>`).join('')
      : '<tr><td colspan="7" class="mini-empty">暂无记录</td></tr>';

    const orderRows = d.orders.length
      ? d.orders.map((o) => `
          <tr>
            <td class="mono">${esc(o.orderNo)}</td>
            <td>${esc(o.plan)}</td>
            <td>${fmtMoney(o.amount)}</td>
            <td>${renderOrderStatus(o.status)}</td>
            <td>${fmtTime(o.createdAt)}</td>
          </tr>`).join('')
      : '<tr><td colspan="5" class="mini-empty">暂无订单</td></tr>';

    const deviceRows = d.devices.length
      ? d.devices.map((v) => `
          <tr>
            <td>${v.kind === 'admin' ? '管理端' : '客户端'}</td>
            <td>${esc(v.ip || '-')}</td>
            <td class="ellip" title="${esc(v.userAgent)}">${esc(v.userAgent || '-')}</td>
            <td>${v.revoked ? '<span class="tag danger">已撤销</span>' : '<span class="tag ok">有效</span>'}</td>
            <td>${fmtTime(v.expiresAt)}</td>
          </tr>`).join('')
      : '<tr><td colspan="5" class="mini-empty">暂无登录设备</td></tr>';

    $('#drawerBody').innerHTML =
      section('基本信息', base) +
      section('能量流水（最近 50 条）', `<table class="mini-table"><thead><tr><th>变动</th><th>余额</th><th>原因</th><th>操作人</th><th>备注</th><th>时间</th></tr></thead><tbody>${energyRows}</tbody></table>`) +
      section('AI 调用（最近 50 条）', `<table class="mini-table"><thead><tr><th>场景</th><th>模型</th><th>能量</th><th>Token</th><th>耗时</th><th>结果</th><th>时间</th></tr></thead><tbody>${aiRows}</tbody></table>`) +
      section('订单（最近 30 条）', `<table class="mini-table"><thead><tr><th>订单号</th><th>套餐</th><th>金额</th><th>状态</th><th>创建时间</th></tr></thead><tbody>${orderRows}</tbody></table>`) +
      section('登录设备（最近 20 条）', `<table class="mini-table"><thead><tr><th>通道</th><th>IP</th><th>UA</th><th>状态</th><th>过期时间</th></tr></thead><tbody>${deviceRows}</tbody></table>`);
  } catch (e) {
    $('#drawerBody').innerHTML = `<div class="mini-empty">加载失败：${esc(e.message)}</div>`;
  }
};

function renderOrderStatus(s) {
  if (s === 'paid') return '<span class="tag ok">已支付</span>';
  if (s === 'pending') return '<span class="tag warn">待支付</span>';
  if (s === 'canceled') return '<span class="tag">已取消</span>';
  return `<span class="tag">${esc(s)}</span>`;
}

/* ---- 用户操作 ---- */
window.openEnergyModal = function (id, account, energy) {
  openModal(
    `调整能量 · ${account}`,
    `<div class="field"><label>当前余额</label><div style="font-size:20px;font-weight:700">${energy}</div></div>
     <div class="field"><label>变动值（正数发放，负数扣减）</label><input id="mDelta" class="input" type="number" value="100" /></div>
     <div class="field"><label>备注</label><input id="mRemark" class="input" placeholder="如：活动奖励 / 人工补偿" /></div>`,
    `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">确认调整</button>`
  );
  $('#modalOk').onclick = async () => {
    const delta = parseInt($('#mDelta').value, 10);
    if (!delta) return toast('变动值不能为 0', 'error');
    try {
      await api('POST', `/api/admin/users/${id}/energy`, { delta, remark: $('#mRemark').value.trim() });
      closeModal();
      toast('能量已调整', 'success');
      refreshUserViews(id);
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.openVipModal = function (id, account) {
  openModal(
    `开通 VIP · ${account}`,
    `<div class="field"><label>开通天数（0 = 永久）</label><input id="mDays" class="input" type="number" value="30" min="0" /></div>
     <div class="field"><label>快捷选择</label>
       <div style="display:flex;gap:6px;flex-wrap:wrap">
         <button class="btn sm" onclick="document.getElementById('mDays').value=7">7 天</button>
         <button class="btn sm" onclick="document.getElementById('mDays').value=30">30 天</button>
         <button class="btn sm" onclick="document.getElementById('mDays').value=90">90 天</button>
         <button class="btn sm" onclick="document.getElementById('mDays').value=365">365 天</button>
         <button class="btn sm" onclick="document.getElementById('mDays').value=0">永久</button>
       </div>
     </div>
     <div class="field"><label>备注</label><input id="mRemark" class="input" placeholder="如：线下付款开通" /></div>`,
    `<button class="btn" onclick="closeModal()">取消</button>
     <button class="btn danger" id="modalRevoke">撤销 VIP</button>
     <button class="btn primary" id="modalOk">确认开通</button>`
  );
  $('#modalOk').onclick = async () => {
    try {
      await api('POST', `/api/admin/users/${id}/vip`, { days: parseInt($('#mDays').value, 10) || 0, remark: $('#mRemark').value.trim() });
      closeModal();
      toast('VIP 已开通', 'success');
      refreshUserViews(id);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#modalRevoke').onclick = async () => {
    try {
      await api('DELETE', `/api/admin/users/${id}/vip`);
      closeModal();
      toast('VIP 已撤销', 'success');
      refreshUserViews(id);
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.openEditUserModal = async function (id) {
  try {
    const d = await api('GET', `/api/admin/users/${id}`);
    const u = d.user;
    openModal(
      `编辑资料 · ${u.account}`,
      `<div class="field"><label>昵称</label><input id="mNick" class="input" value="${esc(u.nickname || '')}" /></div>
       <div class="field"><label>手机号</label><input id="mPhone" class="input" value="${esc(u.phone || '')}" /></div>
       <div class="field"><label>邮箱</label><input id="mEmail" class="input" value="${esc(u.email || '')}" /></div>
       <div class="field"><label>总额度（0 = 不限）</label><input id="mQuotaTotal" class="input" type="number" min="0" value="${u.quotaTotal || 0}" /></div>
       <div class="field"><label>已用额度</label><input id="mQuotaUsed" class="input" type="number" min="0" value="${u.quotaUsed || 0}" /></div>
       <div class="field"><label>备注</label><textarea id="mRemark" rows="2">${esc(u.remark || '')}</textarea></div>`,
      `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">保存</button>`
    );
    $('#modalOk').onclick = async () => {
      try {
        await api('PATCH', `/api/admin/users/${id}`, {
          nickname: $('#mNick').value.trim(),
          phone: $('#mPhone').value.trim(),
          email: $('#mEmail').value.trim(),
          quotaTotal: parseInt($('#mQuotaTotal').value, 10) || 0,
          quotaUsed: parseInt($('#mQuotaUsed').value, 10) || 0,
          remark: $('#mRemark').value.trim(),
        });
        closeModal();
        toast('资料已保存', 'success');
        refreshUserViews(id);
      } catch (e) { toast(e.message, 'error'); }
    };
  } catch (e) { toast(e.message, 'error'); }
};

window.openResetPwdModal = function (id, account) {
  openModal(
    `重置密码 · ${account}`,
    `<div class="field"><label>新密码（至少 6 位）</label><input id="mPwd" class="input" type="text" placeholder="请输入新密码" /></div>
     <div class="hint">重置后该用户的客户端登录状态会全部失效。</div>`,
    `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">确认重置</button>`
  );
  $('#modalOk').onclick = async () => {
    const pwd = $('#mPwd').value.trim();
    if (pwd.length < 6) return toast('密码至少 6 位', 'error');
    try {
      await api('POST', `/api/admin/users/${id}/reset-password`, { password: pwd });
      closeModal();
      toast('密码已重置', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.toggleUserStatus = function (id, status, account) {
  confirmDialog(
    status === 'disabled' ? '停用账号' : '恢复账号',
    status === 'disabled'
      ? `确定停用 <b>${esc(account)}</b> 吗？<br/>停用后该账号将无法登录，且已登录的设备会立即下线。`
      : `确定恢复 <b>${esc(account)}</b> 的正常使用吗？`,
    status === 'disabled' ? '确认停用' : '确认恢复',
    async () => {
      await api('POST', `/api/admin/users/${id}/status`, { status });
      toast(status === 'disabled' ? '账号已停用' : '账号已恢复', 'success');
      refreshUserViews(id);
    },
    status === 'disabled'
  );
};

window.setUserRole = function (id, role, account) {
  confirmDialog(
    role === 'admin' ? '设为管理员' : '取消管理员',
    role === 'admin'
      ? `确定把 <b>${esc(account)}</b> 设为管理员吗？该账号将可登录本后台并管理所有数据。`
      : `确定取消 <b>${esc(account)}</b> 的管理员权限吗？`,
    '确认',
    async () => {
      await api('POST', `/api/admin/users/${id}/role`, { role });
      toast('权限已更新', 'success');
      refreshUserViews(id);
    }
  );
};

window.kickUser = function (id, account) {
  confirmDialog('踢下线', `确定让 <b>${esc(account)}</b> 的所有设备重新登录吗？`, '确认踢下线', async () => {
    await api('POST', `/api/admin/users/${id}/kick`);
    toast('已踢下线', 'success');
    refreshUserViews(id);
  });
};

window.deleteUser = function (id, account) {
  confirmDialog(
    '删除用户',
    `确定永久删除 <b>${esc(account)}</b> 吗？<br/><span class="text-danger">该用户的待办同步数据、AI 会话、能量流水、订单都会被一并删除，且不可恢复。</span>`,
    '确认删除',
    async () => {
      await api('DELETE', `/api/admin/users/${id}`);
      closeDrawer();
      toast('用户已删除', 'success');
      loadUsers();
    }
  );
};

function refreshUserViews(id) {
  if (!$('#drawerMask').classList.contains('hidden')) window.showUserDetail(id);
  loadUsers(userPage);
}

/* ---- 新建用户 ---- */
$('#btnNewUser').onclick = () => {
  openModal(
    '新建用户',
    `<div class="field"><label>账号（至少 3 位）</label><input id="mAccount" class="input" placeholder="如：user001" /></div>
     <div class="field"><label>密码（至少 6 位）</label><input id="mPwd" class="input" type="text" /></div>
     <div class="field"><label>昵称</label><input id="mNick" class="input" placeholder="留空则用账号" /></div>
     <div class="field"><label>初始能量</label><input id="mEnergy" class="input" type="number" value="100" min="0" /></div>
     <div class="field"><label>VIP 天数（0 = 不开通）</label><input id="mVipDays" class="input" type="number" value="0" min="0" /></div>
     <div class="field"><label>角色</label><select id="mRole" class="select"><option value="user">普通用户</option><option value="admin">管理员</option></select></div>
     <div class="field"><label>备注</label><input id="mRemark" class="input" /></div>`,
    `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">创建</button>`
  );
  $('#modalOk').onclick = async () => {
    try {
      await api('POST', '/api/admin/users', {
        account: $('#mAccount').value.trim(),
        password: $('#mPwd').value,
        nickname: $('#mNick').value.trim(),
        energy: parseInt($('#mEnergy').value, 10) || 0,
        vipDays: parseInt($('#mVipDays').value, 10) || 0,
        role: $('#mRole').value,
        remark: $('#mRemark').value.trim(),
      });
      closeModal();
      toast('用户已创建', 'success');
      loadUsers(1);
    } catch (e) { toast(e.message, 'error'); }
  };
};

/* ============================ 能量流水 ============================ */
let energyPage = 1;
async function loadEnergyLogs(page = energyPage) {
  energyPage = page;
  const q = new URLSearchParams({ page: String(page), pageSize: '30' });
  const uid = $('#energyUserId').value.trim();
  if (uid) q.set('userId', uid);
  const d = await api('GET', '/api/admin/energy/logs?' + q.toString());

  const REASON = {
    signup: '注册赠送', daily: '每日免费', ai_chat: 'AI 对话', ai_todo: 'AI 写待办', ai_report: 'AI 写周报',
    ai_refund: '调用失败退回', admin_grant: '管理员调整', redeem: '兑换码', upgrade: '订单发货',
  };
  const tbody = $('#energyTable tbody');
  tbody.innerHTML = d.logs.length
    ? d.logs.map((l) => `
        <tr>
          <td>${l.id}</td>
          <td class="link" onclick="showUserDetail(${l.userId})">${esc(l.account)}</td>
          <td class="num ${l.change > 0 ? 'text-success' : 'text-danger'}"><b>${l.change > 0 ? '+' : ''}${l.change}</b></td>
          <td class="num">${l.balance}</td>
          <td>${esc(REASON[l.reason] || l.reason)}</td>
          <td class="mono ellip" title="${esc(l.ref)}">${esc(l.ref || '-')}</td>
          <td>${esc(l.operator || '-')}</td>
          <td class="ellip" title="${esc(l.remark)}">${esc(l.remark || '-')}</td>
          <td>${fmtTime(l.createdAt)}</td>
        </tr>`).join('')
    : '<tr><td colspan="9" class="empty">暂无流水</td></tr>';
  renderPager($('#energyPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadEnergyLogs);
}
$('#btnEnergySearch').onclick = () => loadEnergyLogs(1);

$('#btnBatchEnergy').onclick = () => {
  openModal(
    '批量发放能量',
    `<div class="field"><label>发放数量</label><input id="mDelta" class="input" type="number" value="100" min="1" /></div>
     <div class="field"><label>发放范围</label>
       <select id="mScope" class="select">
         <option value="active">所有正常账号</option>
         <option value="vip">仅 VIP</option>
         <option value="free">仅普通用户</option>
         <option value="all">全部账号（含已停用）</option>
       </select>
     </div>
     <div class="field"><label>备注</label><input id="mRemark" class="input" value="活动发放" /></div>`,
    `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">确认发放</button>`
  );
  $('#modalOk').onclick = async () => {
    try {
      const r = await api('POST', '/api/admin/energy/batch', {
        delta: parseInt($('#mDelta').value, 10),
        scope: $('#mScope').value,
        remark: $('#mRemark').value.trim(),
      });
      closeModal();
      toast(`已为 ${r.granted}/${r.total} 个账号发放能量`, 'success');
      loadEnergyLogs(1);
    } catch (e) { toast(e.message, 'error'); }
  };
};

/* ============================ AI 日志 ============================ */
let aiPage = 1;
async function loadAiLogs(page = aiPage) {
  aiPage = page;
  const q = new URLSearchParams({ page: String(page), pageSize: '30' });
  const uid = $('#aiUserId').value.trim();
  if (uid) q.set('userId', uid);
  if ($('#aiKind').value) q.set('kind', $('#aiKind').value);
  if ($('#aiOnlyFail').checked) q.set('fail', '1');
  const d = await api('GET', '/api/admin/ai/logs?' + q.toString());

  const KIND = { chat: '对话', todo: '写待办', report: '写周报' };
  const tbody = $('#aiTable tbody');
  tbody.innerHTML = d.logs.length
    ? d.logs.map((l) => `
        <tr>
          <td>${l.id}</td>
          <td class="link" onclick="showUserDetail(${l.userId})">${esc(l.account)}</td>
          <td>${esc(KIND[l.kind] || l.kind)}</td>
          <td class="ellip" title="${esc(l.provider)} / ${esc(l.model)}">${esc(l.model || l.provider || '-')}</td>
          <td>${l.deepThink ? '<span class="tag info">深度</span> ' : ''}${l.onlineSearch ? '<span class="tag info">联网</span>' : '-'}</td>
          <td class="num">${l.promptChars} → ${l.replyChars}</td>
          <td class="num">${l.tokensIn}/${l.tokensOut}</td>
          <td class="num">${l.energyCost}</td>
          <td class="num">${l.latencyMs}ms</td>
          <td>${l.ok ? '<span class="tag ok">成功</span>' : `<span class="tag danger" title="${esc(l.error)}">失败</span>`}</td>
          <td>${fmtTime(l.createdAt)}</td>
        </tr>`).join('')
    : '<tr><td colspan="11" class="empty">暂无调用记录</td></tr>';
  renderPager($('#aiPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadAiLogs);
}
$('#btnAiSearch').onclick = () => loadAiLogs(1);
$('#aiOnlyFail').onchange = () => loadAiLogs(1);

/* ============================ 订单 ============================ */
let orderPage = 1;
async function loadOrders(page = orderPage) {
  orderPage = page;
  const q = new URLSearchParams({ page: String(page), pageSize: '30' });
  if ($('#orderStatus').value) q.set('status', $('#orderStatus').value);
  const d = await api('GET', '/api/admin/orders?' + q.toString());

  const tbody = $('#orderTable tbody');
  tbody.innerHTML = d.orders.length
    ? d.orders.map((o) => `
        <tr>
          <td class="mono">${esc(o.orderNo)}</td>
          <td class="link" onclick="showUserDetail(${o.userId})">${esc(o.account)}</td>
          <td>${esc(o.remark || o.plan)}</td>
          <td class="num">${fmtMoney(o.amount)}</td>
          <td>${renderOrderStatus(o.status)}</td>
          <td class="num">${o.energyGrant || '-'}</td>
          <td class="num">${o.vipDays || '-'}</td>
          <td>${fmtTime(o.createdAt)}</td>
          <td>${fmtTime(o.paidAt)}</td>
          <td>
            ${o.status === 'pending' ? `
              <div class="acts">
                <button class="btn sm primary" onclick="confirmOrder('${esc(o.orderNo)}')">确认收款并发货</button>
                <button class="btn sm" onclick="cancelOrder('${esc(o.orderNo)}')">取消</button>
              </div>` : '<span class="text-muted">-</span>'}
          </td>
        </tr>`).join('')
    : '<tr><td colspan="10" class="empty">暂无订单</td></tr>';
  renderPager($('#orderPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadOrders);
}
$('#btnOrderSearch').onclick = () => loadOrders(1);

window.confirmOrder = function (orderNo) {
  confirmDialog(
    '确认收款并发货',
    `确定订单 <b>${esc(orderNo)}</b> 已收到款项吗？<br/>确认后将自动为用户开通 VIP 天数并发放能量，此操作不可撤销。`,
    '确认发货',
    async () => {
      await api('POST', '/api/v1/pay/confirm', { orderNo });
      toast('已发货', 'success');
      loadOrders(orderPage);
    },
    false
  );
};

window.cancelOrder = function (orderNo) {
  confirmDialog('取消订单', `确定取消订单 <b>${esc(orderNo)}</b> 吗？`, '确认取消', async () => {
    await api('POST', '/api/v1/pay/cancel', { orderNo });
    toast('订单已取消', 'success');
    loadOrders(orderPage);
  });
};

/* ============================ 兑换码 ============================ */
let redeemPage = 1;
async function loadRedeem(page = redeemPage) {
  redeemPage = page;
  const q = new URLSearchParams({ page: String(page), pageSize: '50' });
  if ($('#redeemStatus').value) q.set('status', $('#redeemStatus').value);
  if ($('#redeemBatch').value.trim()) q.set('batch', $('#redeemBatch').value.trim());
  const d = await api('GET', '/api/admin/redeem-codes?' + q.toString());

  const ST = { unused: '<span class="tag ok">未使用</span>', used: '<span class="tag">已使用</span>', disabled: '<span class="tag danger">已作废</span>' };
  const tbody = $('#redeemTable tbody');
  tbody.innerHTML = d.codes.length
    ? d.codes.map((c) => `
        <tr>
          <td>${c.id}</td>
          <td class="mono">${esc(c.code)}</td>
          <td>${c.type === 'energy' ? '能量' : 'VIP'}</td>
          <td class="num">${c.type === 'energy' ? c.value + ' 能量' : c.value + ' 天'}</td>
          <td>${ST[c.status] || esc(c.status)}</td>
          <td>${c.usedBy ? `<span class="link" onclick="showUserDetail(${c.usedBy})">${esc(c.usedAccount || 'ID ' + c.usedBy)}</span>` : '-'}</td>
          <td>${fmtTime(c.usedAt)}</td>
          <td>${esc(c.batch || '-')}</td>
          <td>${c.expiresAt ? fmtDate(c.expiresAt) : '永久'}</td>
          <td>${c.status === 'unused' ? `<button class="btn sm danger" onclick="disableCode(${c.id})">作废</button>` : '<span class="text-muted">-</span>'}</td>
        </tr>`).join('')
    : '<tr><td colspan="10" class="empty">暂无兑换码</td></tr>';
  renderPager($('#redeemPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadRedeem);
}
$('#btnRedeemSearch').onclick = () => loadRedeem(1);

$('#btnGenCodes').onclick = () => {
  openModal(
    '批量生成兑换码',
    `<div class="field"><label>类型</label>
       <select id="mType" class="select"><option value="energy">能量</option><option value="vip">VIP 天数</option></select></div>
     <div class="field"><label>面值（能量数 或 VIP 天数）</label><input id="mValue" class="input" type="number" value="100" min="1" /></div>
     <div class="field"><label>数量（1–500）</label><input id="mCount" class="input" type="number" value="10" min="1" max="500" /></div>
     <div class="field"><label>批次号（留空自动生成）</label><input id="mBatch" class="input" placeholder="如：2026春节活动" /></div>
     <div class="field"><label>过期时间（留空永久有效）</label><input id="mExpires" class="input" type="date" /></div>
     <div class="field"><label>备注</label><input id="mRemark" class="input" /></div>`,
    `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">生成</button>`
  );
  $('#modalOk').onclick = async () => {
    try {
      const expires = $('#mExpires').value;
      const r = await api('POST', '/api/admin/redeem-codes', {
        type: $('#mType').value,
        value: parseInt($('#mValue').value, 10),
        count: parseInt($('#mCount').value, 10),
        batch: $('#mBatch').value.trim(),
        expiresAt: expires ? new Date(expires + 'T23:59:59').toISOString() : null,
        remark: $('#mRemark').value.trim(),
      });
      openModal(
        `已生成 ${r.codes.length} 个兑换码`,
        `<div class="field"><label>批次：${esc(r.batch)}</label></div>
         <div class="codes-box">${r.codes.map(esc).join('\n')}</div>
         <div class="hint">可复制分发给用户，用户在客户端「个人中心 → 兑换」中输入即可。</div>`,
        `<button class="btn" onclick="closeModal()">关闭</button><button class="btn primary" id="modalCopy">复制全部</button>`
      );
      $('#modalCopy').onclick = () => {
        navigator.clipboard?.writeText(r.codes.join('\n'));
        toast('已复制到剪贴板', 'success');
      };
      loadRedeem(1);
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.disableCode = function (id) {
  confirmDialog('作废兑换码', '作废后该兑换码将无法使用，确定吗？', '确认作废', async () => {
    await api('POST', `/api/admin/redeem-codes/${id}/disable`);
    toast('已作废', 'success');
    loadRedeem(redeemPage);
  });
};

/* ============================ 公告 ============================ */
async function loadAnnouncements() {
  const d = await api('GET', '/api/admin/announcements');
  const LV = { info: '<span class="tag info">普通</span>', warn: '<span class="tag warn">重要</span>', urgent: '<span class="tag danger">紧急</span>' };
  const tbody = $('#annTable tbody');
  tbody.innerHTML = d.list.length
    ? d.list.map((a) => `
        <tr>
          <td>${a.id}</td>
          <td class="ellip" title="${esc(a.title)}">${esc(a.title)}</td>
          <td>${LV[a.level] || esc(a.level)}</td>
          <td>${a.pinned ? '<span class="tag warn">置顶</span>' : '-'}</td>
          <td>${a.enabled ? '<span class="tag ok">启用</span>' : '<span class="tag">停用</span>'}</td>
          <td>${a.startAt || a.endAt ? `${fmtDate(a.startAt)} ~ ${fmtDate(a.endAt)}` : '长期'}</td>
          <td>${fmtTime(a.createdAt)}</td>
          <td>
            <div class="acts">
              <button class="btn sm" onclick="editAnn(${a.id})">编辑</button>
              <button class="btn sm" onclick="toggleAnn(${a.id}, ${!a.enabled})">${a.enabled ? '停用' : '启用'}</button>
              <button class="btn sm danger" onclick="delAnn(${a.id})">删除</button>
            </div>
          </td>
        </tr>`).join('')
    : '<tr><td colspan="8" class="empty">暂无公告</td></tr>';
}

function annForm(a = {}) {
  return `
    <div class="field"><label>标题</label><input id="mTitle" class="input" value="${esc(a.title || '')}" /></div>
    <div class="field"><label>内容</label><textarea id="mBody" rows="4">${esc(a.body || '')}</textarea></div>
    <div class="field"><label>级别</label>
      <select id="mLevel" class="select">
        <option value="info" ${a.level === 'info' ? 'selected' : ''}>普通</option>
        <option value="warn" ${a.level === 'warn' ? 'selected' : ''}>重要</option>
        <option value="urgent" ${a.level === 'urgent' ? 'selected' : ''}>紧急</option>
      </select></div>
    <div class="field"><label>生效时间（留空立即生效）</label><input id="mStart" class="input" type="date" value="${a.startAt ? a.startAt.slice(0, 10) : ''}" /></div>
    <div class="field"><label>失效时间（留空长期有效）</label><input id="mEnd" class="input" type="date" value="${a.endAt ? a.endAt.slice(0, 10) : ''}" /></div>
    <div class="field"><label class="switch"><input type="checkbox" id="mPinned" ${a.pinned ? 'checked' : ''} />置顶显示</label></div>
    <div class="field"><label class="switch"><input type="checkbox" id="mEnabled" ${a.enabled === false ? '' : 'checked'} />启用</label></div>
  `;
}
function annPayload() {
  const s = $('#mStart').value;
  const e = $('#mEnd').value;
  return {
    title: $('#mTitle').value.trim(),
    body: $('#mBody').value.trim(),
    level: $('#mLevel').value,
    pinned: $('#mPinned').checked,
    enabled: $('#mEnabled').checked,
    startAt: s ? new Date(s + 'T00:00:00').toISOString() : null,
    endAt: e ? new Date(e + 'T23:59:59').toISOString() : null,
  };
}

$('#btnNewAnn').onclick = () => {
  openModal('发布公告', annForm(), `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">发布</button>`);
  $('#modalOk').onclick = async () => {
    const p = annPayload();
    if (!p.title) return toast('请填写标题', 'error');
    try {
      await api('POST', '/api/admin/announcements', p);
      closeModal();
      toast('公告已发布', 'success');
      loadAnnouncements();
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.editAnn = async function (id) {
  try {
    const d = await api('GET', '/api/admin/announcements');
    const a = d.list.find((x) => x.id === id);
    if (!a) return toast('公告不存在', 'error');
    openModal('编辑公告', annForm(a), `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">保存</button>`);
    $('#modalOk').onclick = async () => {
      try {
        await api('PUT', `/api/admin/announcements/${id}`, annPayload());
        closeModal();
        toast('已保存', 'success');
        loadAnnouncements();
      } catch (e) { toast(e.message, 'error'); }
    };
  } catch (e) { toast(e.message, 'error'); }
};

window.toggleAnn = async function (id, enabled) {
  try {
    await api('PUT', `/api/admin/announcements/${id}`, { enabled });
    toast(enabled ? '已启用' : '已停用', 'success');
    loadAnnouncements();
  } catch (e) { toast(e.message, 'error'); }
};

window.delAnn = function (id) {
  confirmDialog('删除公告', '确定删除该公告吗？', '确认删除', async () => {
    await api('DELETE', `/api/admin/announcements/${id}`);
    toast('已删除', 'success');
    loadAnnouncements();
  });
};

/* ============================ 版本 ============================ */
async function loadVersions() {
  const d = await api('GET', '/api/admin/versions');
  const tbody = $('#versionTable tbody');
  tbody.innerHTML = d.list.length
    ? d.list.map((v) => `
        <tr>
          <td>${v.id}</td>
          <td class="mono"><b>${esc(v.version)}</b></td>
          <td>${v.channel === 'beta' ? '<span class="tag warn">测试</span>' : '<span class="tag info">正式</span>'}</td>
          <td>${v.forceUpdate ? '<span class="tag danger">强制</span>' : '-'}</td>
          <td class="mono">${esc(v.minVersion || '-')}</td>
          <td class="ellip" title="${esc(v.title)}">${esc(v.title || '-')}</td>
          <td class="ellip" title="${esc(v.downloadUrl)}">${v.downloadUrl ? `<a href="${esc(v.downloadUrl)}" target="_blank">${esc(v.downloadUrl)}</a>` : '-'}</td>
          <td>${v.enabled ? '<span class="tag ok">启用</span>' : '<span class="tag">停用</span>'}</td>
          <td>${fmtTime(v.createdAt)}</td>
          <td>
            <div class="acts">
              <button class="btn sm" onclick="editVersion(${v.id})">编辑</button>
              <button class="btn sm danger" onclick="delVersion(${v.id})">删除</button>
            </div>
          </td>
        </tr>`).join('')
    : '<tr><td colspan="10" class="empty">暂无版本</td></tr>';
}

function versionForm(v = {}) {
  return `
    <div class="field"><label>版本号</label><input id="mVersion" class="input" placeholder="如：1.1.0" value="${esc(v.version || '')}" ${v.id ? 'disabled' : ''} /></div>
    <div class="field"><label>渠道</label>
      <select id="mChannel" class="select">
        <option value="stable" ${v.channel === 'stable' ? 'selected' : ''}>正式</option>
        <option value="beta" ${v.channel === 'beta' ? 'selected' : ''}>测试</option>
      </select></div>
    <div class="field"><label>标题</label><input id="mTitle" class="input" value="${esc(v.title || '')}" /></div>
    <div class="field"><label>更新说明</label><textarea id="mChangelog" rows="4">${esc(v.changelog || '')}</textarea></div>
    <div class="field"><label>下载链接</label><input id="mUrl" class="input" placeholder="https://你的域名/download/小王智能桌面-Setup-1.1.0.exe" value="${esc(v.downloadUrl || '')}" /></div>
    <div class="field"><label>安装包大小（字节）</label><input id="mSize" class="input" type="number" value="${v.size || 0}" /></div>
    <div class="field"><label>SHA256（可选）</label><input id="mSha" class="input" value="${esc(v.sha256 || '')}" /></div>
    <div class="field"><label>最低兼容版本（低于此版本强制更新）</label><input id="mMin" class="input" placeholder="如：1.0.0" value="${esc(v.minVersion || '')}" /></div>
    <div class="field"><label class="switch"><input type="checkbox" id="mForce" ${v.forceUpdate ? 'checked' : ''} />强制更新</label></div>
    <div class="field"><label class="switch"><input type="checkbox" id="mEnabled" ${v.enabled === false ? '' : 'checked'} />启用</label></div>
  `;
}
function versionPayload() {
  return {
    version: $('#mVersion').value.trim(),
    channel: $('#mChannel').value,
    title: $('#mTitle').value.trim(),
    changelog: $('#mChangelog').value.trim(),
    downloadUrl: $('#mUrl').value.trim(),
    size: parseInt($('#mSize').value, 10) || 0,
    sha256: $('#mSha').value.trim(),
    minVersion: $('#mMin').value.trim(),
    forceUpdate: $('#mForce').checked,
    enabled: $('#mEnabled').checked,
  };
}

$('#btnNewVersion').onclick = () => {
  openModal('发布版本', versionForm(), `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">发布</button>`);
  $('#modalOk').onclick = async () => {
    const p = versionPayload();
    if (!p.version) return toast('请填写版本号', 'error');
    try {
      await api('POST', '/api/admin/versions', p);
      closeModal();
      toast('版本已发布', 'success');
      loadVersions();
    } catch (e) { toast(e.message, 'error'); }
  };
};

window.editVersion = async function (id) {
  try {
    const d = await api('GET', '/api/admin/versions');
    const v = d.list.find((x) => x.id === id);
    if (!v) return toast('版本不存在', 'error');
    openModal('编辑版本 ' + v.version, versionForm(v), `<button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="modalOk">保存</button>`);
    $('#modalOk').onclick = async () => {
      const p = versionPayload();
      delete p.version; // 版本号创建后不可改
      try {
        await api('PUT', `/api/admin/versions/${id}`, p);
        closeModal();
        toast('已保存', 'success');
        loadVersions();
      } catch (e) { toast(e.message, 'error'); }
    };
  } catch (e) { toast(e.message, 'error'); }
};

window.delVersion = function (id) {
  confirmDialog('删除版本', '确定删除该版本记录吗？删除后客户端将不再收到此更新提示。', '确认删除', async () => {
    await api('DELETE', `/api/admin/versions/${id}`);
    toast('已删除', 'success');
    loadVersions();
  });
};

/* ============================ 系统配置 ============================ */
let settingsCache = null;

const FORM_GROUPS = {
  formLlm: [
    { key: 'llm_provider', label: '模型厂商', type: 'select', options: 'providers', hint: '切换后立即生效，无需重启' },
    { key: 'llm_model', label: '模型名', hint: '留空使用厂商默认模型，如 qwen-plus / deepseek-chat' },
    { key: 'llm_base_url', label: '接口地址', hint: '留空使用厂商默认地址' },
    { key: 'llm_api_key', label: 'API Key', type: 'secret', hint: '保存后只显示掩码；留空保持原值' },
    { key: 'llm_temperature', label: '采样温度', type: 'number', step: '0.1', hint: '0–2，越高越发散' },
    { key: 'llm_max_tokens', label: '最大输出 Token', type: 'number' },
    { key: 'llm_system_prompt', label: '系统提示词', type: 'textarea', full: true, hint: '所有 AI 场景共用的基础人设' },
  ],
  formEnergy: [
    { key: 'energy_cost_chat', label: 'AI 对话（每次）', type: 'number' },
    { key: 'energy_cost_todo', label: 'AI 写待办（每次）', type: 'number' },
    { key: 'energy_cost_report', label: 'AI 写周报（每次）', type: 'number' },
    { key: 'energy_cost_deep_think_extra', label: '深度思考加价', type: 'number' },
    { key: 'energy_cost_online_search_extra', label: '联网搜索加价', type: 'number' },
    { key: 'signup_energy', label: '新用户赠送能量', type: 'number' },
    { key: 'daily_free_energy', label: '每日免费能量', type: 'number', hint: '0 = 关闭' },
  ],
  formSecurity: [
    { key: 'allow_register', label: '开放注册', type: 'switch', hint: '关闭后只能由管理员在「用户管理」中创建账号' },
    { key: 'login_fail_limit', label: '登录失败上限', type: 'number', hint: '超过后锁定 15 分钟' },
    { key: 'maintenance_mode', label: '维护模式', type: 'switch', hint: '开启后客户端会提示维护中' },
    { key: 'maintenance_message', label: '维护提示语', full: true },
  ],
  formMisc: [
    { key: 'weather_provider', label: '天气数据源', type: 'select', options: [['open-meteo', 'Open-Meteo（免费）'], ['qweather', '和风天气（需 Key）']] },
    { key: 'qweather_api_key', label: '和风天气 Key', type: 'secret' },
    { key: 'client_min_version', label: '客户端最低版本', hint: '低于此版本的客户端会被提示强制更新' },
  ],
};

function renderField(f, value, providers) {
  const id = 'set_' + f.key;
  let control = '';
  if (f.type === 'switch') {
    control = `<label class="switch"><input type="checkbox" id="${id}" data-key="${f.key}" ${value ? 'checked' : ''} />启用</label>`;
  } else if (f.type === 'select') {
    const opts = f.options === 'providers'
      ? providers.map((p) => [p.key, p.label + (p.defaultModel ? `（默认 ${p.defaultModel}）` : '')])
      : f.options;
    control = `<select id="${id}" class="select" data-key="${f.key}">${opts.map(([k, l]) => `<option value="${esc(k)}" ${String(value) === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    control = `<textarea id="${id}" rows="3" data-key="${f.key}">${esc(value)}</textarea>`;
  } else if (f.type === 'number') {
    control = `<input id="${id}" class="input" type="number" step="${f.step || '1'}" data-key="${f.key}" value="${esc(value)}" />`;
  } else if (f.type === 'secret') {
    control = `<input id="${id}" class="input" type="text" data-key="${f.key}" value="${esc(value)}" placeholder="留空表示不修改" autocomplete="off" />`;
  } else {
    control = `<input id="${id}" class="input" data-key="${f.key}" value="${esc(value)}" />`;
  }
  return `<div class="field ${f.full ? 'full' : ''}"><label>${esc(f.label)}</label>${control}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}</div>`;
}

async function loadSettings() {
  const d = await api('GET', '/api/admin/settings');
  settingsCache = d;
  for (const [containerId, fields] of Object.entries(FORM_GROUPS)) {
    $(`#${containerId}`).innerHTML = fields.map((f) => renderField(f, d.settings[f.key], d.providers)).join('');
  }
}

$('#btnReloadSettings').onclick = () => loadSettings().then(() => toast('已重新载入', 'success')).catch((e) => toast(e.message, 'error'));

$('#btnSaveSettings').onclick = async () => {
  const patch = {};
  $$('[data-key]').forEach((el) => {
    const k = el.dataset.key;
    if (el.type === 'checkbox') patch[k] = el.checked;
    else if (el.type === 'number') patch[k] = Number(el.value);
    else patch[k] = el.value;
  });
  try {
    await api('PUT', '/api/admin/settings', { settings: patch });
    toast('配置已保存并生效', 'success');
    loadSettings();
  } catch (e) { toast(e.message, 'error'); }
};

/* ============================ 审计日志 ============================ */
let auditPage = 1;
async function loadAudit(page = auditPage) {
  auditPage = page;
  const q = new URLSearchParams({ page: String(page), pageSize: '30' });
  const act = $('#auditAction').value.trim();
  if (act) q.set('action', act);
  const d = await api('GET', '/api/admin/audit-logs?' + q.toString());

  const tbody = $('#auditTable tbody');
  tbody.innerHTML = d.logs.length
    ? d.logs.map((l) => `
        <tr>
          <td>${l.id}</td>
          <td>${esc(l.adminAccount || '-')}</td>
          <td><span class="tag">${esc(l.action)}</span></td>
          <td>${esc(l.target || '-')}</td>
          <td class="mono">${esc(l.targetId || '-')}</td>
          <td class="ellip" title="${esc(l.detail)}">${esc(l.detail || '-')}</td>
          <td class="mono">${esc(l.ip || '-')}</td>
          <td>${fmtTime(l.createdAt)}</td>
        </tr>`).join('')
    : '<tr><td colspan="8" class="empty">暂无审计记录</td></tr>';
  renderPager($('#auditPager'), { total: d.total, page: d.page, pageSize: d.pageSize }, loadAudit);
}
$('#btnAuditSearch').onclick = () => loadAudit(1);

/* ============================ 启动 ============================ */
(async function boot() {
  if (!token) return showLogin();
  try {
    // 校验 token 是否仍然有效
    await api('GET', '/api/admin/ops/info');
    showApp();
  } catch (_) {
    logout();
  }
})();
