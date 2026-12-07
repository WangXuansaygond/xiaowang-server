'use strict';

/**
 * 统一响应与错误处理。
 * 与桌面客户端 src/main/cloud.js 的约定完全一致：
 *   成功：{ code: 0, data: {...} }
 *   失败：{ code: <非0>, message: "可读错误", data: null }（HTTP 状态码同时置为对应值）
 */

class AppError extends Error {
  constructor(message, status = 400, code = 4000) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

const errors = {
  badRequest: (m = '参数错误') => new AppError(m, 400, 4000),
  unauthorized: (m = '未登录或登录已过期') => new AppError(m, 401, 4010),
  forbidden: (m = '无权限') => new AppError(m, 403, 4030),
  notFound: (m = '资源不存在') => new AppError(m, 404, 4040),
  tooMany: (m = '请求过于频繁') => new AppError(m, 429, 4290),
  server: (m = '服务器内部错误') => new AppError(m, 500, 5000),
};

function ok(res, data = {}, status = 200) {
  return res.status(status).json({ code: 0, message: 'ok', data });
}

function fail(res, err) {
  const e = err instanceof AppError ? err : errors.server(err && err.message ? err.message : '未知错误');
  return res.status(e.status).json({ code: e.code, message: e.message, data: null });
}

/** 包装 async 路由，异常自动交给错误中间件 */
function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/** 全局错误中间件 */
function errorHandler(err, req, res, _next) {
  if (err && err.type === 'entity.too.large') {
    return fail(res, errors.badRequest('请求体过大'));
  }
  if (err instanceof SyntaxError && 'body' in err) {
    return fail(res, errors.badRequest('JSON 格式错误'));
  }
  if (err && err.name === 'ZodError') {
    const first = err.issues && err.issues[0];
    return fail(res, errors.badRequest(first ? `${first.path.join('.')}：${first.message}` : '参数校验失败'));
  }
  if (!(err instanceof AppError)) {
    console.error('[error]', req.method, req.originalUrl, err);
  }
  return fail(res, err);
}

module.exports = { AppError, errors, ok, fail, wrap, errorHandler };
