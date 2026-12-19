/**
 * 流程 1：任务元信息解析与自动开工规则（纯函数）。
 *
 * 仅依赖 taskText 的纯文本/完成态判断，不读取插件状态或执行 IO。
 */
import { asString, completedTask } from './taskText.js'

const META_WORKSPACE_KEYS = new Set(['workspace', 'ws', '工作区'])
const META_PROJECT_KEYS = new Set(['project', '项目'])
const META_AUTO_KEYS = new Set(['auto', 'auto-start', 'autostart', 'autostartup', '自动开工', '自动'])

const TRUE_WORDS = /^(1|true|yes|y|on|enable|enabled|开|开启|自动|是|好)$/i
const FALSE_WORDS = /^(0|false|no|n|off|disable|disabled|关|关闭|否|不要)$/i

export function parseAutoFlag(value) {
  const text = asString(value).trim()
  if (!text) return undefined
  if (TRUE_WORDS.test(text)) return true
  if (FALSE_WORDS.test(text)) return false
  return undefined
}

export function parseTaskMeta(raw) {
  const meta = { workspace: '', project: '', auto: undefined, source: '' }
  const text = `${asString(raw?.summary)}\n${asString(raw?.description)}`

  for (const line of text.split(/\r?\n/)) {
    // `工作区: xxx` / `- auto = true` / `WS：xxx` 都认
    const match = /^\s*[-*·]?\s*([A-Za-z\u4e00-\u9fa5_-]{2,16})\s*[:：=]\s*(.+?)\s*$/.exec(line)
    if (!match) continue
    const key = match[1].trim().toLowerCase()
    const value = match[2].trim().replace(/^["'`]|["'`]$/g, '')
    if (META_WORKSPACE_KEYS.has(key) && !meta.workspace && value) {
      meta.workspace = value
      meta.source = 'description'
    }
    if (META_PROJECT_KEYS.has(key) && !meta.project && value) meta.project = value
    if (META_AUTO_KEYS.has(key) && meta.auto === undefined) meta.auto = parseAutoFlag(value)
  }

  // 标题里的 [ws:名字] 轻量写法
  if (!meta.workspace) {
    const tag = /\[(?:ws|workspace|工作区)[:：]\s*([^\]]+)\]/i.exec(asString(raw?.summary))
    if (tag) {
      meta.workspace = tag[1].trim()
      meta.source = 'title'
    }
  }

  return meta
}

/** 纯函数：这一轮该自动开工哪些任务。抽出来是为了能在测试里直接喂合成任务。 */
/**
 * 触发条件三态（清单字段「触发条件」）：
 *   人工触发 manual    —— 只有人点开工
 *   自动执行 auto      —— 同步发现就开工
 *   按时执行 scheduled —— 到「开始时间」自动开工（超过结束时间就不再开）
 * 兼容旧的「自动开工」是/否字段与描述里的 auto 键。
 */
export function parseTrigger(value) {
  const text = asString(value).trim().toLowerCase()
  if (!text) return undefined
  if (/人工|手动|manual|never|否|^no$|^false$|^off$/.test(text)) return 'manual'
  if (/按时|定时|scheduled?|schedule|at_time|时间/.test(text)) return 'scheduled'
  if (/自动|auto|yes|^true$|^on$|开|是|好/.test(text)) return 'auto'
  return undefined
}

/** 纯函数：一条任务此刻该不该自动开工。返回原因，便于面板/日志解释。
 *
 * 第四个参数是可选的「排期视图」（`scheduleView`，由引擎用 schedule.js 算好传进来）。
 * 为什么它优先于总开关：排期是一次**显式**的「到这个点开工」授权（人说的，或人让 AI 排的），
 * 而 autoStartMode 管的是「没被点名的新任务要不要自动开」。把两者混在一起，
 * 会导致「我明明排了明天 9 点，到点却因为总开关是关的什么都没发生」——静默失约比烧 token 更糟。
 * 仍然受 maxAutoStartPerRun 限制，所以不会一次冒出十条会话。
 */
export function evaluateAutoStart(task, settings, now = Date.now(), pinnedView = null) {
  if (!task) return { start: false, reason: '没有任务' }
  if (completedTask(task)) return { start: false, reason: '已完成' }
  if (pinnedView) {
    if (pinnedView.paused) return { start: false, reason: '排期已暂停' }
    /* 有 DSH 自动化任务 = 到点由宿主任往会话里投指令，插件不再自己开会话。
       这里必须明确返回「不归我触发」：两边都触发会同一个点开出两条会话。 */
    return { start: false, reason: `由 DSH 自动化任务投递（${pinnedView.summary || '一次性'}）` }
  }
  if (task.started) return { start: false, reason: '已开工' }
  const mode = settings?.autoStartMode ?? 'off'
  if (mode === 'off') return { start: false, reason: '总开关关闭' }
  if (!task.isNew) return { start: false, reason: '非新任务' }
  if (task.boundOnly) return { start: false, reason: '只绑定了会话，未开工' }
  const trigger = task.meta?.trigger
  if (trigger === 'manual') return { start: false, reason: '人工触发' }
  if (trigger === 'auto') return { start: true, reason: '自动执行' }
  if (trigger === 'scheduled') {
    const startAt = Number(task.startTs) || 0
    const endAt = Number(task.endTs) || 0
    if (!startAt) return { start: false, reason: '未设置开始时间' }
    if (now < startAt) return { start: false, reason: '未到开始时间', waitMs: startAt - now }
    if (endAt && now > endAt) return { start: false, reason: '已过结束时间' }
    return { start: true, reason: '按时执行' }
  }
  // 没写触发条件
  if (mode === 'all') return { start: true, reason: '未标注，按所有新任务处理' }
  return { start: false, reason: '未标注触发条件' }
}

export function selectAutoStartCandidates(tasks, settings, now = Date.now(), scheduleViewOf = null) {
  const limit = Math.max(1, Number(settings?.maxAutoStartPerRun) || 1)
  const list = (Array.isArray(tasks) ? tasks : []).filter(
    (task) => evaluateAutoStart(task, settings, now, scheduleViewOf ? scheduleViewOf(task) : null).start,
  )
  /* 有排期时按「P0 先、再按到点时间先后」排：同一轮只能开 N 条，先开最该开的。 */
  if (typeof scheduleViewOf === 'function') {
    const rank = (task) => {
      const index = ['P0', 'P1', 'P2', 'P3'].indexOf(asString(task?.priority))
      return index === -1 ? 9 : index
    }
    list.sort((a, b) => {
      const byPriority = rank(a) - rank(b)
      if (byPriority !== 0) return byPriority
      const av = scheduleViewOf(a)?.nextAt ?? Number.POSITIVE_INFINITY
      const bv = scheduleViewOf(b)?.nextAt ?? Number.POSITIVE_INFINITY
      return av - bv
    })
  }
  return list.slice(0, limit)
}
