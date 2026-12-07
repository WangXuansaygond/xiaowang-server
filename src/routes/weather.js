'use strict';

/**
 * 天气路由：/api/v1/weather
 * 严格对齐桌面客户端 src/main/weather.js 的 fetchFromCloud 约定：
 *   GET /weather?city=上海
 *   响应：{ code:0, data:{ current:{temp,code,desc,icon,humidity,wind}, daily:[{date,iso,max,min,code,desc,icon}] } }
 * 数据源可在后台切换：open-meteo（免费无密钥）| qweather（和风天气）| custom。
 * 服务端带缓存（30 分钟），客户端切换城市时会强制刷新（带 force=1）。
 */

const express = require('express');
const { db, toJson, fromJson, nowIso } = require('../db');
const { ok, wrap, errors } = require('../lib/respond');
const settings = require('../lib/settings');

const router = express.Router();

const CACHE_TTL_MS = 30 * 60 * 1000;

/** WMO 天气代码 → 中文描述 + 图标（与客户端保持一致） */
const WMO = {
  0: ['晴', '☀️'], 1: ['晴间多云', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
  45: ['雾', '🌫️'], 48: ['雾凇', '🌫️'],
  51: ['毛毛雨', '🌦️'], 53: ['毛毛雨', '🌦️'], 55: ['毛毛雨', '🌦️'],
  56: ['冻毛毛雨', '🌧️'], 57: ['冻毛毛雨', '🌧️'],
  61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
  66: ['冻雨', '🌧️'], 67: ['冻雨', '🌧️'],
  71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '❄️'], 77: ['雪粒', '🌨️'],
  80: ['阵雨', '🌦️'], 81: ['阵雨', '🌧️'], 82: ['强阵雨', '⛈️'],
  85: ['阵雪', '🌨️'], 86: ['强阵雪', '❄️'],
  95: ['雷阵雨', '⛈️'], 96: ['雷阵雨伴冰雹', '⛈️'], 99: ['雷阵雨伴冰雹', '⛈️'],
};
function decodeWmo(code) {
  const hit = WMO[Number(code)];
  return hit ? { desc: hit[0], icon: hit[1] } : { desc: '未知', icon: '🌡️' };
}

async function fetchJson(url, timeoutMs = 12000, headers = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalize(current, daily) {
  const cur = current || {};
  const cw = cur.desc && cur.icon ? { desc: cur.desc, icon: cur.icon } : decodeWmo(cur.code);
  const list = (daily || []).slice(0, 4).map((d) => {
    const dw = d.desc && d.icon ? { desc: d.desc, icon: d.icon } : decodeWmo(d.code);
    return {
      date: d.date,
      iso: d.iso || '',
      max: Math.round(Number(d.max)),
      min: Math.round(Number(d.min)),
      code: Number(d.code),
      desc: dw.desc,
      icon: dw.icon,
    };
  });
  return {
    current: {
      temp: Math.round(Number(cur.temp)),
      code: Number(cur.code),
      desc: cw.desc,
      icon: cw.icon,
      humidity: cur.humidity != null ? Number(cur.humidity) : null,
      wind: cur.wind != null ? Number(cur.wind) : null,
    },
    daily: list,
  };
}

/* -------------------- 数据源 1：Open-Meteo（免费） -------------------- */
async function fromOpenMeteo(city) {
  const geo = await fetchJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&language=zh&count=1&format=json`
  );
  const hit = geo && Array.isArray(geo.results) && geo.results[0];
  if (!hit) throw errors.notFound(`未找到城市：${city}`);

  const fc = await fetchJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}` +
    '&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    '&timezone=Asia%2FShanghai&forecast_days=4'
  );
  const cur = fc.current || {};
  const times = (fc.daily && fc.daily.time) || [];
  const codes = (fc.daily && fc.daily.weather_code) || [];
  const maxs = (fc.daily && fc.daily.temperature_2m_max) || [];
  const mins = (fc.daily && fc.daily.temperature_2m_min) || [];
  const daily = [];
  for (let i = 0; i < Math.min(4, times.length); i++) {
    const [, m, d] = String(times[i]).split('-');
    daily.push({ date: `${Number(m)}/${Number(d)}`, iso: times[i], code: codes[i], max: maxs[i], min: mins[i] });
  }
  return normalize(
    { temp: cur.temperature_2m, code: cur.weather_code, humidity: cur.relative_humidity_2m, wind: cur.wind_speed_10m },
    daily
  );
}

/* -------------------- 数据源 2：和风天气（需 Key） -------------------- */
async function fromQWeather(city) {
  const key = settings.getSecret('qweather_api_key');
  if (!key) throw errors.server('未配置和风天气 API Key（后台 → 系统配置 → 天气）');
  const base = (process.env.QWEATHER_BASE_URL || 'https://devapi.qweather.com/v7').replace(/\/+$/, '');

  const geo = await fetchJson(
    `https://geoapi.qweather.com/v2/city/lookup?location=${encodeURIComponent(city)}&key=${key}`
  );
  const loc = geo && Array.isArray(geo.location) && geo.location[0];
  if (!loc) throw errors.notFound(`未找到城市：${city}`);

  const now = await fetchJson(`${base}/weather/now?location=${loc.id}&key=${key}`);
  const fc = await fetchJson(`${base}/weather/3d?location=${loc.id}&key=${key}`);
  if (now.code !== '200' || fc.code !== '200') throw errors.server('和风天气返回异常：' + (now.code || fc.code));

  const iconMap = {
    '晴': '☀️', '多云': '⛅', '阴': '☁️', '雾': '🌫️', '小雨': '🌦️', '中雨': '🌧️', '大雨': '🌧️',
    '小雪': '🌨️', '中雪': '🌨️', '大雪': '❄️', '阵雨': '🌦️', '雷阵雨': '⛈️',
  };
  const pick = (text) => iconMap[text] || '🌡️';

  const daily = (fc.daily || []).map((d) => {
    const [, m, dd] = String(d.fxDate).split('-');
    return {
      date: `${Number(m)}/${Number(dd)}`,
      iso: d.fxDate,
      max: d.tempMax,
      min: d.tempMin,
      code: 0,
      desc: d.textDay,
      icon: pick(d.textDay),
    };
  });
  return normalize(
    { temp: now.now.temp, code: 0, desc: now.now.text, icon: pick(now.now.text), humidity: now.now.humidity, wind: now.now.windScale },
    daily
  );
}

/* -------------------- 缓存 -------------------- */
async function readCache(city) {
  const row = await db.get('SELECT payload, expires_at FROM weather_cache WHERE city = ?', [city]);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return fromJson(row.payload, null);
}
async function writeCache(city, data) {
  const expires = new Date(Date.now() + CACHE_TTL_MS).toISOString();
  const exists = await db.get('SELECT city FROM weather_cache WHERE city = ?', [city]);
  const raw = toJson(data);
  if (exists) {
    await db.run('UPDATE weather_cache SET payload = ?, expires_at = ? WHERE city = ?', [raw, expires, city]);
  } else {
    await db.run('INSERT INTO weather_cache (city, payload, expires_at) VALUES (?, ?, ?)', [city, raw, expires]);
  }
}

/* -------------------- 路由 -------------------- */
router.get('/', wrap(async (req, res) => {
  const city = String(req.query.city || '').trim();
  if (!city) throw errors.badRequest('缺少 city 参数');
  const force = req.query.force === '1' || req.query.force === 'true';

  if (!force) {
    const cached = await readCache(city);
    if (cached) return ok(res, { ...cached, city, source: 'cache' });
  }

  const provider = String(settings.get('weather_provider', 'open-meteo') || 'open-meteo').toLowerCase();
  let data;
  let source = provider;
  try {
    data = provider === 'qweather' ? await fromQWeather(city) : await fromOpenMeteo(city);
  } catch (e) {
    // 外部源失败时返回过期缓存（若有），否则抛错
    const stale = await db.get('SELECT payload FROM weather_cache WHERE city = ?', [city]);
    if (stale) return ok(res, { ...fromJson(stale.payload, {}), city, source: 'stale-cache' });
    throw e instanceof Error && e.status ? e : errors.server('天气服务暂时不可用：' + (e.message || '未知错误'));
  }

  await writeCache(city, data);
  return ok(res, { ...data, city, source });
}));

module.exports = router;
