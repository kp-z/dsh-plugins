/**
 * 执行者（executor）：这件事**哪个 AI 在动手**。
 *
 * 只收模型，不收「人」—— 用户口径：执行者这一栏全是 AI。
 * 人自己要做的事不在这套看板上表达（负责人/关注人仍然是飞书成员，那是另一回事）。
 *
 * 为什么只到**大类**（Claude / GPT / …）而不是 sonnet-4.6、gpt-6-sol 这种子型号：
 *   ① 飞书是多人协作的地方，子型号每天都在变，写进字段只会让选项爆炸；
 *   ② 真正跑了哪个型号，会话记录里有（建会话时就带了 provider/model），需要时读会话，不存第二份。
 *
 * 本模块是**纯数据**（不碰 DOM、不碰 node），后端读字段、卡片画 logo 都用它，
 * 两边共用同一份「选项名 ↔ 图标」表，不会各写一套。
 */

/** 飞书多选字段「执行者」的选项集，顺序即下拉里的顺序。 */
export const EXECUTOR_OPTIONS = [
  'Claude', 'GPT', 'Gemini', 'DeepSeek', 'Qwen', 'GLM', 'Kimi', 'MiniMax', '豆包', 'MiMo',
]

/** 选项 → 图标 id（对应 assets/models/<id>.svg）。 */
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

/**
 * 读字段时认的别名（一律小写比较）。
 * 人可能直接把选项改名成「claude」「智谱」「月之暗面」，读的时候不该认不出来。
 */
const ALIASES = {
  claude: 'Claude', anthropic: 'Claude', '克劳德': 'Claude',
  gpt: 'GPT', openai: 'GPT', chatgpt: 'GPT', codex: 'GPT',
  gemini: 'Gemini', google: 'Gemini', '谷歌': 'Gemini',
  deepseek: 'DeepSeek', ds: 'DeepSeek', '深度求索': 'DeepSeek',
  qwen: 'Qwen', tongyi: 'Qwen', '通义': 'Qwen', '千问': 'Qwen',
  glm: 'GLM', zhipu: 'GLM', chatglm: 'GLM', '智谱': 'GLM',
  kimi: 'Kimi', moonshot: 'Kimi', '月之暗面': 'Kimi',
  minimax: 'MiniMax', '稀宇': 'MiniMax',
  doubao: '豆包', '豆包': '豆包', bytedance: '豆包', '字节': '豆包',
  mimo: 'MiMo', xiaomi: 'MiMo', '小米': 'MiMo',
}

/** 选项名 → 标准名；不认识（含「人」这类非模型选项）返回空串，宁可不画也不猜。 */
export function normalizeExecutor(raw) {
  const text = raw == null ? '' : String(raw).trim()
  if (!text) return ''
  if (EXECUTOR_OPTIONS.includes(text)) return text
  const key = text.toLowerCase()
  if (ALIASES[key]) return ALIASES[key]
  /* 大小写不同的标准名（claude → Claude） */
  return EXECUTOR_OPTIONS.find((name) => name.toLowerCase() === key) || ''
}

/**
 * 字段值 → 标准名数组。
 * 多选读出来是「Claude、GPT」（customFieldValue 用顿号拼的），单选可能是单个名字；
 * 数组也接住，方便调用方不用先判类型。**去重并保持原顺序**。
 */
export function parseExecutors(value) {
  const list = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(/[、,，;；/|]+/)
  const out = []
  for (const item of list) {
    const name = normalizeExecutor(typeof item === 'string' ? item : item && item.name)
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** 图标 id（不含目录）：'claude' / 'openai' … */
export function executorIconOf(name) {
  return EXECUTOR_ICONS[normalizeExecutor(name)] || ''
}
