'use strict';

/**
 * 统一 LLM 适配层。
 * 所有厂商都走 OpenAI 兼容的 /chat/completions 协议，差异只在 baseUrl / apiKey / model。
 * 运行时参数（provider / model / baseUrl / key）可在管理后台动态修改，优先级高于 .env。
 *
 * 返回：{ reply, model, provider, tokensIn, tokensOut, latencyMs }
 */

const { env } = require('../env');
const settings = require('./settings');
const { errors } = require('./respond');

/** 厂商预设（baseUrl 与默认模型可在后台覆盖） */
const PROVIDERS = {
  bailian: {
    label: '阿里云百炼（通义千问）',
    baseUrl: env.llm.bailian.baseUrl,
    model: env.llm.bailian.model,
    apiKey: () => settings.getSecret('llm_api_key') || env.llm.bailian.apiKey,
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: env.llm.deepseek.baseUrl,
    model: env.llm.deepseek.model,
    apiKey: () => settings.getSecret('llm_api_key') || env.llm.deepseek.apiKey,
  },
  openai: {
    label: 'OpenAI 兼容接口',
    baseUrl: env.llm.openai.baseUrl,
    model: env.llm.openai.model,
    apiKey: () => settings.getSecret('llm_api_key') || env.llm.openai.apiKey,
  },
  mock: {
    label: '本地模板（不调用真实模型）',
    baseUrl: '',
    model: 'mock',
    apiKey: () => 'mock',
  },
};

/** 当前生效的 provider */
function currentProvider() {
  const name = String(settings.get('llm_provider', env.llm.provider) || 'mock').toLowerCase();
  return PROVIDERS[name] ? name : 'mock';
}

/** 供管理后台展示的可选厂商 */
function listProviders() {
  return Object.entries(PROVIDERS).map(([key, p]) => ({ key, label: p.label, defaultModel: p.model }));
}

/** 解析实际使用的 baseUrl / model / apiKey */
function resolveConfig() {
  const name = currentProvider();
  const p = PROVIDERS[name];
  const baseUrl = String(settings.get('llm_base_url', '') || p.baseUrl || '').replace(/\/+$/, '');
  const model = String(settings.get('llm_model', '') || p.model || '');
  const apiKey = p.apiKey();
  return { provider: name, baseUrl, model, apiKey, label: p.label };
}

/**
 * 调用大模型
 * @param {Array<{role:string,content:string}>} messages
 * @param {{deepThink?:boolean, onlineSearch?:boolean, temperature?:number, maxTokens?:number}} opts
 */
async function chat(messages, opts = {}) {
  const cfg = resolveConfig();
  const started = Date.now();

  if (cfg.provider === 'mock') {
    const reply = mockReply(messages, opts);
    return { reply, model: 'mock', provider: 'mock', tokensIn: 0, tokensOut: 0, latencyMs: Date.now() - started };
  }

  if (!cfg.apiKey) throw errors.server(`未配置 ${cfg.label} 的 API Key，请在管理后台「系统配置」中填写`);
  if (!cfg.baseUrl) throw errors.server(`未配置 ${cfg.label} 的接口地址`);

  const temperature = opts.temperature ?? settings.getNumber('llm_temperature', 0.7);
  const maxTokens = opts.maxTokens ?? settings.getNumber('llm_max_tokens', 1200);

  const body = {
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false,
  };
  // 深度思考：部分模型支持 reasoning_effort；不支持的模型会忽略该字段
  if (opts.deepThink) body.reasoning_effort = 'high';

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), env.llm.timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });

    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }

    if (!res.ok) {
      const msg = (json && (json.error?.message || json.message)) || `HTTP ${res.status}`;
      throw errors.server(`模型调用失败：${msg}`);
    }

    const choice = json.choices && json.choices[0];
    const reply = (choice && (choice.message?.content || choice.text)) || '';
    const usage = json.usage || {};
    return {
      reply: String(reply).trim(),
      model: json.model || cfg.model,
      provider: cfg.provider,
      tokensIn: Number(usage.prompt_tokens || 0),
      tokensOut: Number(usage.completion_tokens || 0),
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    if (e.name === 'AbortError') throw errors.server(`模型响应超时（${env.llm.timeoutMs}ms）`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** mock 模式：按场景生成可用的模板内容，便于先打通链路 */
function mockReply(messages, opts) {
  const last = messages.filter((m) => m.role === 'user').pop();
  const q = last ? last.content : '';
  // 用场景标记精确匹配，避免提示词里出现「待办」「周报」字样导致误判
  const scene = messages.find((m) => m.role === 'system' && m.content.startsWith('[[SCENE:'));
  const tag = scene ? scene.content.slice(8, scene.content.indexOf(']]')) : 'chat';

  if (tag === 'todo') {
    return [
      '1. 明确本次任务目标与验收标准',
      '2. 拆分为可执行的子步骤并排期',
      '3. 准备所需资料与工具',
      '4. 完成后复盘并归档结果',
    ].join('\n') + `\n\n（以上为 mock 模式示例，输入：${q.slice(0, 40)}）`;
  }
  if (tag === 'report') {
    return [
      '【本周工作】',
      '1. 完成主要功能开发与联调',
      '2. 修复问题并优化体验',
      '',
      '【下周计划】',
      '1. 推进剩余模块',
      '2. 补充测试与文档',
      '',
      `（mock 模式示例，输入：${q.slice(0, 40)}）`,
    ].join('\n');
  }
  return `【mock 模式】当前未配置真实大模型，已收到你的问题：${q.slice(0, 80)}\n` +
    '请在管理后台「系统配置 → AI 大模型」中选择厂商并填写 API Key 后重试。' +
    (opts.deepThink ? '\n（深度思考已开启）' : '') +
    (opts.onlineSearch ? '\n（联网搜索已开启）' : '');
}

module.exports = { chat, currentProvider, listProviders, resolveConfig, PROVIDERS };
