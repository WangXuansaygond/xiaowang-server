'use strict';

/**
 * 管理后台页面自检：在 Node 中加载 admin.js 做语法检查，
 * 并对 index.html 做结构完整性校验（不依赖浏览器）。
 * 用法：node scripts/check-admin.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = path.join(__dirname, '..', 'public', 'admin');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(dir, 'admin.js'), 'utf8');
const css = fs.readFileSync(path.join(dir, 'admin.css'), 'utf8');

let fail = 0;
function check(name, cond, extra = '') {
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : (extra ? ' → ' + extra : '')}`);
  if (!cond) fail++;
}

console.log('\n=== 1. JS 语法 ===');
try {
  new vm.Script(js, { filename: 'admin.js' });
  check('admin.js 语法正确', true);
} catch (e) {
  check('admin.js 语法正确', false, e.message);
}

console.log('\n=== 2. 页面结构 ===');
const requiredIds = [
  'loginView', 'appView', 'loginForm', 'loginAccount', 'loginPassword', 'loginError', 'loginBtn',
  'sideNav', 'adminName', 'adminAvatar', 'btnLogout', 'pageTitle', 'content', 'btnRefresh',
  'statGrid', 'trendChart', 'modelList', 'llmStatus', 'opsInfo',
  'userSearch', 'userStatus', 'userVip', 'userRole', 'btnUserSearch', 'btnUserReset', 'btnNewUser', 'userTable', 'userPager',
  'energyUserId', 'btnEnergySearch', 'btnBatchEnergy', 'energyTable', 'energyPager',
  'aiUserId', 'aiKind', 'aiOnlyFail', 'btnAiSearch', 'aiTable', 'aiPager',
  'orderStatus', 'btnOrderSearch', 'orderTable', 'orderPager',
  'redeemStatus', 'redeemBatch', 'btnRedeemSearch', 'btnGenCodes', 'redeemTable', 'redeemPager',
  'btnNewAnn', 'annTable',
  'btnNewVersion', 'versionTable',
  'formLlm', 'formEnergy', 'formSecurity', 'formMisc', 'btnReloadSettings', 'btnSaveSettings',
  'auditAction', 'btnAuditSearch', 'auditTable', 'auditPager',
  'modalMask', 'modalTitle', 'modalBody', 'modalFoot', 'modalClose',
  'drawerMask', 'drawerTitle', 'drawerBody', 'drawerClose', 'toast',
];
const missing = requiredIds.filter((id) => !html.includes(`id="${id}"`));
check(`页面包含全部 ${requiredIds.length} 个必需元素`, missing.length === 0, missing.join(', '));

const pages = ['dashboard', 'users', 'energy', 'ailogs', 'orders', 'redeem', 'announcements', 'versions', 'settings', 'audit'];
const missingPages = pages.filter((p) => !html.includes(`data-page="${p}"`));
check('10 个页面区块齐全', missingPages.length === 0, missingPages.join(', '));
check('侧边栏导航 10 项齐全', pages.every((p) => html.includes(`data-page="${p}" class="active"`) || html.includes(`data-page="${p}">`)));

console.log('\n=== 3. 样式 ===');
check('CSS 包含布局类', css.includes('.sidebar') && css.includes('.table') && css.includes('.modal'));
check('CSS 包含统计卡与图表类', css.includes('.stat-grid') && css.includes('.chart') && css.includes('.bar'));
check('CSS 包含 Toast 与抽屉', css.includes('.toast') && css.includes('.drawer'));

console.log('\n=== 4. 脚本与页面绑定一致性 ===');
// 脚本里引用的所有 ID 都应存在于 HTML（弹窗内动态生成的 ID 除外）
const idRefs = [...js.matchAll(/\$\('#([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]);
const dynIds = new Set(['modalOk', 'modalCopy', 'modalRevoke', 'mDelta', 'mRemark', 'mDays', 'mNick', 'mPhone', 'mEmail',
  'mQuotaTotal', 'mQuotaUsed', 'mAccount', 'mPwd', 'mEnergy', 'mVipDays', 'mRole', 'mScope', 'mType', 'mValue', 'mCount',
  'mBatch', 'mExpires', 'mTitle', 'mBody', 'mLevel', 'mStart', 'mEnd', 'mPinned', 'mEnabled', 'mVersion',
  'mChannel', 'mChangelog', 'mUrl', 'mSize', 'mSha', 'mMin', 'mForce', 'mLogin', 'loginPassword']);
const unknownRefs = [...new Set(idRefs)].filter((id) => !html.includes(`id="${id}"`) && !dynIds.has(id) && !id.startsWith('set_'));
check('脚本引用的页面 ID 均存在', unknownRefs.length === 0, unknownRefs.join(', '));

// 页面里注册的 LOADERS 都要有对应函数
const loaders = [...js.matchAll(/^\s*(\w+):\s*load(\w+)/gm)].map((m) => m[2]);
const missingLoaders = loaders.filter((fn) => !js.includes(`async function load${fn}(`));
check('所有页面加载函数均已实现', missingLoaders.length === 0, missingLoaders.join(', '));

// onclick 调用的全局函数必须挂在 window 上
const onclicks = [...html.matchAll(/onclick="(\w+)\(/g)].map((m) => m[1]);
const unexposed = [...new Set(onclicks)].filter((fn) => !js.includes(`window.${fn} =`));
check('onclick 调用的函数均已暴露', unexposed.length === 0, unexposed.join(', '));

console.log('\n=== 5. 接口路径 ===');
// 同时匹配普通字符串与模板字符串（如 `/api/admin/users/${id}`）
const apiPaths = [...new Set([
  ...[...js.matchAll(/api\('(\w+)',\s*'([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`),
  ...[...js.matchAll(/api\('(\w+)',\s*`([^`]+)`/g)].map((m) => `${m[1]} ${m[2]}`),
])];
check('共调用 ' + apiPaths.length + ' 个接口', apiPaths.length >= 30, '实际 ' + apiPaths.length);
const badPaths = apiPaths.filter((p) => !p.includes('/api/'));
check('接口路径均以 /api/ 开头', badPaths.length === 0, badPaths.join(', '));

console.log('\n' + '='.repeat(46));
console.log(fail === 0 ? '后台页面自检全部通过' : `自检失败 ${fail} 项`);
console.log('='.repeat(46) + '\n');
process.exit(fail ? 1 : 0);
