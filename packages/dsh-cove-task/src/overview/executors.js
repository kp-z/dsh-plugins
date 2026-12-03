// ① 会话模型只显示大类；未知型号不猜、不占位。
export const EXECUTOR_ICONS = {
  Claude: 'claude',
  GPT: 'openai',
  Gemini: 'gemini',
  DeepSeek: 'deepseek',
  Qwen: 'qwen',
  GLM: 'glm',
  Kimi: 'kimi',
  MiniMax: 'minimax',
  豆包: 'doubao',
  MiMo: 'mimo',
}

const MODEL_FAMILIES = [
  [/^claude(?:$|[-_.])/i, 'Claude'],
  [/^(?:gpt|codex|o[134])(?:$|[-_.])/i, 'GPT'],
  [/^gemini(?:$|[-_.])/i, 'Gemini'],
  [/^deepseek(?:$|[-_.])/i, 'DeepSeek'],
  [/^qwen(?:$|[0-9_.-])/i, 'Qwen'],
  [/^(?:chat)?glm(?:$|[0-9_.-])/i, 'GLM'],
  [/^(?:kimi|moonshot)(?:$|[0-9_.-])/i, 'Kimi'],
  [/^minimax(?:$|[0-9_.-])/i, 'MiniMax'],
  [/^(?:豆包|doubao|seed)(?:$|[0-9_.-])/i, '豆包'],
  [/^mimo(?:$|[0-9_.-])/i, 'MiMo'],
]

export function normalizeExecutor(model) {
  if (typeof model !== 'string') return ''
  const name = model.trim().split('/').pop()
  return MODEL_FAMILIES.find(([pattern]) => pattern.test(name))?.[1] ?? ''
}

// ② 只读助手消息的实际模型；undefined 表示该事件没有模型证据。
export function executorFromEvent(event) {
  if (event?.type !== 'assistant/message') return undefined
  const model = event.data?.message?.source?.model
  if (typeof model === 'string' && model.trim()) return normalizeExecutor(model)
  return undefined
}

export function executorIconOf(name) {
  return EXECUTOR_ICONS[normalizeExecutor(name)] || ''
}
