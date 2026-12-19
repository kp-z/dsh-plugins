/**
 * 流程 1：任务文本、标题编号、表情、任务档案与任务草稿纯函数。
 *
 * 不依赖插件状态与 IO；index.js 通过显式 import 复用，测试可直接导入。
 */
import { taskStatusOf } from './src/overview/model.js'

export function asString(value) {
  return typeof value === 'string' ? value : ''
}

/**
 * 模型给的任务引用 → 任务：guid 精确 > 编号（T3 / 3）> 唯一标题片段。
 * 命中多条时不替人选，把候选报回去。
 */
export function resolveTaskRef(tasks, ref) {
  const list = Array.isArray(tasks) ? tasks : []
  const text = String(ref ?? '').trim()
  if (!text) return { error: '需要 taskId' }
  const exact = list.find((task) => task?.id === text)
  if (exact) return { task: exact }
  const numbered = /^T?(\d+)$/i.exec(text)
  if (numbered) {
    const no = Number(numbered[1])
    const hit = list.find((task) => Number(task?.no) === no)
      || list.find((task) => new RegExp(`^\\s*T${no}\\s*[-.、·：:]`, 'i').test(String(task?.title ?? '')))
    if (hit) return { task: hit }
    return { error: `没找到编号 T${no} 的任务：先用 cove_tasks 查一遍。` }
  }
  const needle = text.toLowerCase()
  const hits = list.filter((task) => String(task?.title ?? '').toLowerCase().includes(needle))
  if (hits.length === 1) return { task: hits[0] }
  if (hits.length > 1) {
    return { error: `「${text}」命中 ${hits.length} 条任务，请用编号或 guid 指定：\n${hits.slice(0, 8).map((task) => `- ${String(task.title).slice(0, 40)}（${task.id}）`).join('\n')}` }
  }
  return { error: `没找到任务「${text}」：先用 cove_tasks 查一遍，再传 guid 或编号。` }
}

/** 一条任务在「文档」字段里应有的值：本地文档链接去重后一行一个。 */
export function docFieldValue(task) {
  const seen = new Set()
  const urls = []
  for (const doc of Array.isArray(task?.docs) ? task.docs : []) {
    const url = asString(doc?.url).trim()
    if (!url || seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls.join('\n')
}


/**
 * 一轮进展 → 评论正文。
 *
 * 去掉代码围栏（评论里贴大段代码没有意义）与 dsh-ui 组件块，压掉多余空行，
 * 正文最多 600 字；这一轮失败时单独标出来，没文本但有失败原因就写原因。
 */
export function progressCommentBody(text, meta = {}, now = Date.now()) {
  const raw = asString(text)
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const time = new Date(now).toLocaleTimeString('zh-CN', { hour12: false })
  const head = meta.failed ? `【进度 · 本轮失败】${time}` : `【进度】${time}`
  const limit = 600
  if (cleaned) {
    const body = cleaned.length > limit ? `${cleaned.slice(0, limit)}…（已截断，原文 ${cleaned.length} 字）` : cleaned
    return `${head}\n\n${body}`
  }
  if (!meta.failed) return ''
  return `${head}\n\n这一轮没有产出文本${meta.reason ? `，原因：${asString(meta.reason).slice(0, 200)}` : ''}`
}

/**
 * `turn/end` 的 reason 是**对象**（`{ kind: 'stop' | 'max-tokens' | 'error', error?: { message } }`），
 * 不是布尔。以前直接 `Boolean(reason)` 判断，于是每一轮都被标成「本轮失败」——
 * 真实评论里看到「【进度 · 本轮失败】」但那一轮其实好好的，就是这个 bug。
 */
export function turnFailureOf(reason) {
  if (!reason || typeof reason !== 'object' || Array.isArray(reason)) return { failed: false, text: '' }
  const kind = asString(reason.kind)
  if (kind !== 'error') return { failed: false, text: kind }
  const message = asString(reason.error?.message ?? reason.failure?.message ?? reason.error ?? '')
  return { failed: true, text: message || '未知错误' }
}

/**
 * 一轮里的「实际进展」→ 一条第一人称的 AI 进度评论。
 *
 * 为什么要判据：以前每轮都写，模型只是回了一句话也会留下一条评论，评论列表很快变成噪音。
 * 现在只认这三种硬证据：改了文件、产生了 commit、跑了测试。都没有就返回空串（不写评论）。
 *
 * 出站统一加 AI 回复身份行，正文用第一人称（「我改了…」「我提交了…」），别人一眼知道是 AI 写的。
 */
export function progressDigest(input = {}, now = Date.now()) {
  const text = asString(input.text)
  const edits = [...new Set((input.edits ?? []).map((item) => asString(item)).filter(Boolean))].slice(0, 6)
  const commands = [...new Set((input.commands ?? []).map((item) => asString(item)).filter(Boolean))]
  const commits = new Set((input.commits ?? []).map((item) => asString(item)).filter(Boolean))

  /* 正文里出现的短码：只有上下文提到 commit/提交 时才算数，避免把随机十六进制当哈希 */
  if (/(commit|提交)/i.test(text)) {
    for (const raw of text.match(/\b[0-9a-f]{7,40}\b/gi) ?? []) commits.add(raw.slice(0, 7))
  }

  const testCmds = commands.filter((cmd) => /\b(test|pytest|jest|vitest)\b|node\s+--test/i.test(cmd))
  const gitCmds = commands.filter((cmd) => /\bgit\s+commit\b/i.test(cmd))
  const failed = input.failed === true

  /* 空转轮次（只是说了几句话）不写评论 */
  if (!edits.length && !commits.size && !testCmds.length && !gitCmds.length) return ''

  const time = new Date(now).toLocaleTimeString('zh-CN', { hour12: false })
  const lines = [failed ? `进度 · ${time}（这一轮出错了）` : `进度 · ${time}`]
  const bullets = []
  if (edits.length) {
    const shown = edits.slice(0, 3).map((file) => file.split('/').pop() || file).join('、')
    bullets.push(`- 我改了 ${edits.length} 个文件：${shown}${edits.length > 3 ? ' 等' : ''}`)
  }
  if (commits.size) bullets.push(`- 我提交了 commit：${[...commits].slice(0, 3).join('、')}`)
  if (testCmds.length) bullets.push(`- 我跑了测试：${testCmds.slice(0, 2).map((cmd) => cmd.slice(0, 60)).join('；')}`)
  if (!commits.size && gitCmds.length) bullets.push('- 我执行了 git commit')
  if (bullets.length) lines.push('', ...bullets)

  const summary = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (summary) lines.push('', `这一轮的结论：${summary.slice(0, 240)}${summary.length > 240 ? '…' : ''}`)

  const body = lines.join('\n')
  return body.length > 700 ? `${body.slice(0, 700)}…（已截断）` : body
}

/**
 * 自动命名用的表情前缀。
 *
 * 目的不是卖萌，是让人在任务列表里一眼分得出「这是修复 / 新功能 / 文档 / 测试」。
 * 先按关键词挑，挑不到就用标题哈希落在一个固定集合里——同一标题永远同一个表情，不会每次刷新都变。
 */
const TASK_EMOJI_RULES = [
  { emoji: '🐛', re: /(修复|修掉|bug|故障|报错|异常|crash|hotfix)/i },
  { emoji: '🧪', re: /(测试|联调|验证|回归|test|qa)/i },
  { emoji: '📄', re: /(文档|说明|readme|doc|手册)/i },
  { emoji: '🎮', re: /(游戏|场景|仿真|渲染|dviz|game|sim|render)/i },
  { emoji: '📊', re: /(数据|指标|报表|统计|性能|perf|metric|data)/i },
  { emoji: '🔍', re: /(排查|定位|分析|调研|review|investigate)/i },
  { emoji: '🚀', re: /(发布|上线|部署|release|deploy)/i },
  { emoji: '🔧', re: /(重构|优化|调整|配置|接入|refactor|tune|config)/i },
  { emoji: '✨', re: /(新增|实现|开发|支持|feature|add|build)/i },
]
const TASK_EMOJI_FALLBACK = ['📌', '🗂️', '🧩', '🛠️', '📎', '🎯']
/* 已有的表情前缀（含变体选择符与零宽连接符） */
const LEADING_EMOJI = /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D)+\s*/u

export function pickTaskEmoji(text) {
  const value = asString(text)
  for (const rule of TASK_EMOJI_RULES) if (rule.re.test(value)) return rule.emoji
  let hash = 0
  for (const ch of value) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 1_000_003
  return TASK_EMOJI_FALLBACK[hash % TASK_EMOJI_FALLBACK.length]
}

/** 去掉标题开头的表情，避免反复命名把表情叠成一串。 */
export function stripLeadingEmoji(text) {
  return asString(text).replace(LEADING_EMOJI, '').trim()
}

/**
 * 分配任务编号（`T<n>`），并把结果记进 `numbers`（taskId → n）。
 *
 * 编号必须比「这一轮同步到的任务列表」活得更久：任务被删/被归档/被关键词过滤掉时，
 * 它就从 `state.tasks` 里消失了；等它回来（或重新同步到）如果重新分配，就会：
 *   1) 自己换了个编号，标题被 `repairTitleNumbers` 改写；
 *   2) 占掉别的任务原本的号，两个任务撞号。
 * 所以用一张 id→编号 的表兜底，任务回来时优先拿回原来的号。
 */
/**
 * 飞书任务号（`t516027`）→ 数字（516027）；解析不出来返回 0。
 *
 * 编号的唯一来源是**飞书自己发的任务号**：全局唯一、改名不变、重建本地状态也不变。
 * 本地不再自己发号——那套计数器出过重号（多个 T1）和 65→1 的漂移。
 */
/**
 * 会话最近一次改名的**来源**：`session/title` 事件里的 `source.kind`。
 *
 * `user` = 人改的（面板、侧栏、插件改名都算）；`provider` = 宿主用模型重新生成的名字；
 * `fallback` = 拿首条消息凑的兜底名。返回空 title 表示这条会话没有标题事件可查。
 */
export function sessionTitleOrigin(events) {
  const rows = Array.isArray(events) ? events : []
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const event = rows[index]
    if (event?.type !== 'session/title') continue
    const title = asString(event?.data?.title).trim()
    if (!title) continue
    return { title, source: asString(event?.data?.source?.kind) }
  }
  return { title: '', source: '' }
}

export function feishuTaskNo(taskIdText) {
  const match = /^t?(\d{4,})$/i.exec(asString(taskIdText).trim())
  return match ? Number(match[1]) : 0
}

/** 标题里写的编号（`🐛 T8-xxx` → 8）；没有就返回 0。 */
export function taskNoInTitle(title) {
  const match = /^\s*T(\d+)\s*[-.、·：:]\s*/i.exec(stripLeadingEmoji(asString(title)))
  return match ? Number(match[1]) : 0
}

/** 拼成最终标题：`🐛 T8-修复登录`。 */
export function formatTaskTitle(text, no, emoji = '') {
  const body = asString(text) || '未命名任务'
  const lead = asString(emoji)
  /* 还不知道飞书号（新建后还没同步回来）就先不写编号，别写个假的 T0-。 */
  const head = Number(no) > 0 ? `T${no}-` : ''
  return lead ? `${lead} ${head}${body}` : `${head}${body}`
}

/**
 * 统一的「任务命名」：表情 + 编号。
 *
 * 创建（「同步为飞书任务」）、AI 起名、改名都走这里。以前创建那条链路自己拼编号、
 * 漏掉表情，于是同一条产品里两种名字观感不一致——现在只有这一处决定标题长什么样。
 * 用户自己打了表情就以他打的为准，不会叠两遍。
 */
export function buildTaskTitle(rawTitle, no, material = '') {
  const typed = leadingEmojiOf(rawTitle)
  const bare = stripTaskNo(rawTitle)
  const emoji = typed || pickTaskEmoji(`${bare} ${asString(material)}`)
  return formatTaskTitle(bare, no, emoji)
}

/** 去掉标题里的 `T<n>-` 编号与 `Task-xxxxxx` 短码，以及编号前后的表情。 */
export function stripTaskNo(title) {
  const once = stripLeadingEmoji(asString(title))
    .replace(/^\s*Task-[0-9a-z]{6}\s*[-—·]?\s*/i, '')
    .replace(/\s*[·\-—]\s*Task-[0-9a-z]{6}\s*$/i, '')
    .replace(/^\s*T\d+\s*[-.、·：:]\s*/i, '')
  /* 「T8-🐛 标题」这种旧格式：编号剥掉之后表情才露出来，再剥一次。 */
  return stripLeadingEmoji(once).trim()
}

/** 取标题开头的表情（没有就返回空串）。 */
export function leadingEmojiOf(text) {
  return (asString(text).match(LEADING_EMOJI) ?? [''])[0].trim()
}

/** 状态枚举 → 人话。 */
export const STATUS_TEXT = { todo: '待办', in_progress: '进行中', completed: '已完成', suspended: '已挂起', deprecated: '已废弃' }
/* 流程 1：生命周期判定统一走 taskStatusOf（兼容旧快照 done 与现行 status）。 */
export const completedTask = (task) => taskStatusOf(task) === 'completed'

/**
 * 把一条任务渲染成「任务档案」：模型一眼看全的结构化摘要。
 *
 * 提示词（开工时）和 cove_task_detail（按需）共用这一份渲染，
 * 免得两处字段对不上——以前提示词只有标题/截止/链接，工具又只有另一套摘要。
 */
export function describeTask(task, options = {}) {
  const lines = []
  const add = (key, value) => {
    const text = asString(value).trim()
    if (text) lines.push(`- ${key}：${text}`)
  }
  const members = Array.isArray(task?.members) ? task.members : []
  const people = (list) => list.map((item) => item.name || item.id).filter(Boolean).join('、')
  const assignees = members.filter((item) => item.role === 'assignee')
  const followers = members.filter((item) => item.role !== 'assignee')

  add('标题', task?.title)
  add('状态', completedTask(task) ? '已完成' : (STATUS_TEXT[asString(task?.status)] ?? asString(task?.status)))
  if (task?.suspension?.active) add('处理状态', `挂起${task.suspension.reason ? `（${task.suspension.reason}）` : ''}`)
  add('清单', task?.listName)
  add('负责人', people(assignees))
  add('关注人', people(followers))
  if (task?.creator?.name || task?.creator?.id) add('创建人', task.creator.name || task.creator.id)
  add('开始', task?.start)
  add('截止', task?.end || task?.due)
  if (task?.completedAt) add('完成于', formatDay(task.completedAt))
  if (task?.createdAt) add('创建于', formatDay(task.createdAt))
  for (const field of Array.isArray(task?.customFields) ? task.customFields : []) {
    if (field?.value) add(field.name || '字段', field.value)
  }
  if (task?.subtaskCount) add('子任务', `${task.subtaskCount} 条`)
  if (task?.isMilestone) add('里程碑', '是')
  if (task?.relations) {
    for (const [key, label] of [['predecessors', '前置任务'], ['successors', '后置任务'], ['sourceTasks', '来源任务'], ['derivedTasks', '派生任务']]) {
      const items = task.relations[key] ?? []
      if (items.length) add(label, items.map((item) => `${item.title || item.id} [${item.id}]${item.missing ? '（未同步）' : item.done ? '（已完成）' : ''}`).join('；'))
    }
    if (task.relations.blockedBy?.length) add('依赖阻塞', task.relations.blockedBy.map((item) => item.title || item.id).join('；'))
  } else if (task?.dependencyCount) add('依赖任务', `${task.dependencyCount} 条`)
  if (task?.origin?.title) add('来源', task.origin.title)
  if (task?.repeatRule) add('重复', task.repeatRule)
  const docs = options.includeDocs === false ? [] : (Array.isArray(task?.docs) ? task.docs : []).filter((doc) => doc?.url)
  if (docs.length) {
    add('文档', docs.map((doc) => (doc.title && doc.title !== doc.url ? `${doc.title}（${doc.url}）` : doc.url)).join('；'))
  }
  add('任务链接', task?.url)
  if (options.includeDescription && task?.description) {
    const text = asString(task.description)
    const limit = options.descriptionLimit ?? 2000
    lines.push('', '任务说明：', text.length > limit ? `${text.slice(0, limit)}…（已截断，原文 ${text.length} 字）` : text)
  }
  return lines.join('\n')
}

/** 从链接里取 docx 的 document_id；wiki / sheets / docs 这类返回空串。 */
export function docxIdOf(url) {
  const match = /\/docx\/([A-Za-z0-9_-]+)/.exec(asString(url))
  return match ? match[1] : ''
}

export function formatStamp(ts, allDay) {
  if (!ts) return ''
  if (allDay) return formatDay(ts)
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${formatDay(ts)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatDay(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 飞书任务描述会校验 Markdown 链接：`[文字](目标)` 里目标不是 http/https/applink 就 400
 * （典型来源是 agent 输出里的 `[file](/Users/...)`、`[x](#L24)`）。这里把非 http 链接降级成纯文字，
 * 合法链接保留文字 + 地址，避免整条创建失败。
 */
export function sanitizeTaskDescription(text) {
  return asString(text)
    .replace(/\[([^\]]*)\]\(([^)\s]*)\)/g, (whole, label, target) => {
      if (/^(https?:|applink:)/i.test(target)) return `${label} ${target}`.trim()
      return asString(label).trim()
    })
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .trim()
}

/** 纯函数：把会话里最后一段回复变成任务标题 + 描述。 */
export function deriveTaskDraft(text, sessionId = '') {
  /* 去掉代码围栏（尤其是 dsh-ui 的 JSON 块）：它们对任务描述没有意义。 */
  const cleaned = asString(text)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\s]+/, '').replace(/[`*_]/g, '').trim())
    .filter(Boolean)
  let title = (lines[0] ?? '').slice(0, 30).trim()
  if (!title) title = `会话工作整理${sessionId ? `（${asString(sessionId).slice(-6)}）` : ''}`
  return { title, description: sanitizeTaskDescription(cleaned).slice(0, 2000) }
}

/**
 * 「同步为飞书任务」的标题兜底：**只要会话存在就一定能建任务**。
 *
 * 优先级：正文抽出的标题 → 会话自己的标题 → 项目名 + 「新任务」→ 短 id。
 * 占位符（历史上的「会话工作整理（xxxx）」、DSH 新会话的「新会话」）一律跳过，
 * 免得把垃圾名继续传下去。
 */
const GENERIC_SESSION_TITLE = /^(?:会话工作整理.*|新会话|新对话|未命名(?:会话|对话)?|无标题|会话|对话|untitled(?:\s+(?:chat|session))?|new\s+(?:chat|session))$/i

/** 这个标题是不是「还没起名」的占位符（空、旧占位、DSH 新会话默认名）。 */
export function isPlaceholderTaskTitle(value) {
  const text = asString(value).trim()
  return !text || GENERIC_SESSION_TITLE.test(text)
}

/** 完全没有会话内容时，用项目名给一个不假的兜底任务名。 */
export function autoTaskTitleFromProject(projectTitle) {
  const text = asString(projectTitle).trim()
  return text ? `${text} · 新任务` : ''
}

export function resolveTaskCreateTitle(draftTitle, sessionTitle, sessionId, projectTitle = '') {
  const usable = (value) => {
    const text = asString(value).trim()
    return text && !isPlaceholderTaskTitle(text) ? text : ''
  }
  return usable(draftTitle)
    || usable(sessionTitle)
    || autoTaskTitleFromProject(projectTitle)
    || `会话任务（${asString(sessionId).slice(-6)}）`
}
