'use strict';

/**
 * AI 提示词模板。
 * 按场景（chat / todo / report）组装 system + 历史 + 用户输入。
 */

const settings = require('./settings');

const BASE_PERSONA = () => String(settings.get('llm_system_prompt', '') || '');

const SCENES = {
  chat: {
    system: () => [
      BASE_PERSONA(),
      '你在「小王智能桌面」中以桌面助手身份回答用户问题。',
      '回答使用简体中文，条理清晰，避免过度铺垫；不确定时直接说不确定。',
    ].filter(Boolean).join('\n'),
  },
  todo: {
    system: () => [
      BASE_PERSONA(),
      '你的任务是把用户的描述拆解成可执行的待办清单。',
      '输出要求：',
      '1. 只输出待办条目，每行一条，不要编号、不要额外说明、不要 Markdown 标题；',
      '2. 每条不超过 30 个字，动词开头，具体可执行；',
      '3. 最多 10 条，按执行顺序排列。',
    ].filter(Boolean).join('\n'),
  },
  report: {
    system: () => [
      BASE_PERSONA(),
      '你的任务是根据用户提供的内容撰写工作周报。',
      '输出要求：',
      '1. 使用简体中文，结构清晰（本周工作 / 成果与数据 / 问题与风险 / 下周计划）；',
      '2. 语气专业克制，避免空话套话；',
      '3. 适当使用要点列表，不要输出代码块。',
    ].filter(Boolean).join('\n'),
  },
};

function sceneSystem(kind) {
  const s = SCENES[kind] || SCENES.chat;
  // 首行带场景标记，供 mock 模式精确识别（真实模型会忽略它）
  return `[[SCENE:${SCENES[kind] ? kind : 'chat'}]]\n` + s.system();
}

/**
 * 组装消息数组
 * @param {string} kind chat | todo | report
 * @param {string} userText
 * @param {Array<{role:string,content:string}>} history 历史对话（仅 chat 场景使用）
 */
function buildMessages(kind, userText, history = []) {
  const messages = [{ role: 'system', content: sceneSystem(kind) }];
  // 多轮上下文：最多带最近 10 条，避免 token 爆炸
  for (const m of history.slice(-10)) {
    if (!m || !m.content) continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    messages.push({ role: m.role, content: String(m.content).slice(0, 4000) });
  }
  messages.push({ role: 'user', content: String(userText).slice(0, 8000) });
  return messages;
}

module.exports = { SCENES, sceneSystem, buildMessages };
