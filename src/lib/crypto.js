'use strict';

/**
 * 密码与随机串工具（仅用 Node 内置 crypto，无额外依赖）。
 * 密码：scrypt + 随机盐，校验用 timingSafeEqual 防时序攻击。
 */

const crypto = require('crypto');

const SCRYPT_N = 16384;
const SCRYPT_KEYLEN = 64;

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, SCRYPT_KEYLEN, { N: SCRYPT_N }).toString('hex');
  return `scrypt$${SCRYPT_N}$${salt}$${derived}`;
}

function verifyPassword(plain, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
  const N = parseInt(parts[1], 10) || SCRYPT_N;
  const salt = parts[2];
  const expect = Buffer.from(parts[3], 'hex');
  const actual = crypto.scryptSync(String(plain), salt, expect.length, { N });
  if (actual.length !== expect.length) return false;
  return crypto.timingSafeEqual(actual, expect);
}

/** 随机 token（登录态/兑换码等） */
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** 兑换码：易读字符集，去掉易混淆字符 */
function redeemCode(len = 16) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
  return out.match(/.{1,4}/g).join('-');
}

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

module.exports = { hashPassword, verifyPassword, randomToken, redeemCode, sha256 };
