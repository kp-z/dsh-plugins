/**
 * DSH 自动化任务（`@deepseek-ai/dsh-schedule`）桥接层。
 *
 * 为什么要有这一层：
 *   插件的「定时」不再自己记时间——**唯一真相源是 DSH 的自动化任务**。
 *   面板上看到的那一条、点开改的那一条，都是这个服务里的记录。
 *
 * 三层职责（对齐 DSH 的 schema，本文件是唯一的翻译点）：
 *   1. 编译层：自然语言 → 插件 spec（`schedule.js` 的纯算术，只做中间表示，不持久化）；
 *   2. 写入层：spec → DSH selector（at / every / daily / weekly / cron），见 `toDshRequest`；
 *   3. 读取层：DSH record → **排期视图**（`scheduleView`），卡片/工具/HTTP 只认这一份形状。
 *
 * DSH 记录形状（见 dsh-schedule 的 domain）：
 *   { id, kind: 'at'|'after'|'every'|'daily'|'weekly'|'cron'|'rrule', title, prompt,
 *     scheduledAt: ISO, everySeconds?, time?: 'HH:mm:ss', timeZone?, weekdays?,
 *     expression?, rrule?, lastDelivery? }
 *   归属会话：老记录在 row.sessionId；带 target 的记录（`schedule_create` 建的）在
 *   row.target.sessionId —— 一律走 `recordSessionId()`，不要在调用方各写一份。
 */
import { nextFireAt, shortNextText, zonedParts } from './schedule.js'

/** DSH 侧固定间隔的下限（服务端要求 ≥ 60 秒）。 */
export const DSH_MIN_EVERY_SECONDS = 60

const WEEKDAY_CN = ['', '一', '二', '三', '四', '五', '六', '日']

/** 'HH:mm' / 'HH:mm:ss' → 'HH:mm:ss'。DSH 的钟点规则要秒级文本。 */
export function dshTime(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw)
  if (!m) return ''
  const h = Math.min(23, Math.max(0, Number(m[1])))
  const mi = Math.min(59, Math.max(0, Number(m[2])))
  const s = Math.min(59, Math.max(0, Number(m[3] || 0)))
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** 周一到周日 1..7 → '每周一、三 09:00'；1-5 收成「工作日」。 */
export function weeklyLabel(weekdays, time) {
  const days = (Array.isArray(weekdays) ? weekdays : []).map(Number).filter((n) => n >= 1 && n <= 7)
  if (days.length === 0) return ''
  if (days.length === 5 && [1, 2, 3, 4, 5].every((n) => days.includes(n))) return `工作日 ${time}`
  const text = days.map((n) => `周${WEEKDAY_CN[n] || n}`).join('、')
  return `每${text} ${time}`
}

/** 步长秒 → '每 30 分钟' / '每 1 小时' / '每 2 天'。 */
export function everyLabel(everySeconds) {
  const seconds = Math.max(0, Math.round(Number(everySeconds) || 0))
  if (!seconds) return ''
  const minutes = Math.round(seconds / 60)
  if (minutes % 1440 === 0) return `每 ${minutes / 1440} 天`
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`
  return `每 ${minutes} 分钟`
}

/**
 * cron 表达式 → 人话（只认插件自己会写出的三种形状，其余原样显示）。
 * 认不出来的就显示 `cron <expr>`：宁可难看，也不能猜错。
 */
export function cronLabel(expression) {
  const text = String(expression || '').trim()
  if (!text) return ''
  const parts = text.split(/\s+/)
  if (parts.length !== 5) return `cron ${text}`
  const [minute, hour, dom, month, dow] = parts
  const isNum = (v) => /^\d{1,2}$/.test(v)
  const clock = isNum(hour) && isNum(minute) ? `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}` : ''
  if (clock && month === '*' && dow === '*' && /^\d{1,2}(,\d{1,2})*$/.test(dom)) {
    const days = dom.split(',').join('、')
    return `每月 ${days} 日 ${clock}`
  }
  if (clock && month === '*' && dow === '*' && dom === '*') return `每天 ${clock}`
  if (clock && month === '*' && dom === '*' && /^\d(,\d)*$/.test(dow)) {
    const days = dow.split(',').map((n) => Number(n) === 0 ? 7 : Number(n)).sort((a, b) => a - b)
    return weeklyLabel(days, clock)
  }
  return `cron ${text}`
}

/**
 * 插件 spec → DSH create 请求（一个 selector + 标题 + 提示词）。
 *
 * 返回 `{ ok, request, warnings }`。`warnings` 是这个映射里**丢掉**的能力：
 * DSH 的自动化只有「什么时候」，没有免打扰/时段/到某天为止/最多几次，
 * 这些不静默吞掉，交给调用方显示。
 */
export function toDshRequest(spec, opts = {}) {
  const tz = opts.tz || 'Asia/Shanghai'
  const title = String(opts.title || '').trim()
  const prompt = String(opts.prompt || '').trim()
  const warnings = []
  const kind = spec?.kind
  const clock = dshTime(spec?.time)

  let selector = null
  if (kind === 'at') {
    const at = Date.parse(spec.at || '')
    if (!Number.isFinite(at)) return { ok: false, error: '这条排期没有确定的绝对时间' }
    selector = { at: new Date(at).toISOString() }
  } else if (kind === 'interval') {
    const seconds = Math.round((Number(spec.everyMinutes) || 0) * 60)
    if (seconds < DSH_MIN_EVERY_SECONDS) return { ok: false, error: `DSH 的间隔至少 ${DSH_MIN_EVERY_SECONDS / 60} 分钟` }
    selector = { every_seconds: seconds }
  } else if (kind === 'daily') {
    if (!clock) return { ok: false, error: '每天规则缺少钟点' }
    selector = { daily: { time: clock, time_zone: tz } }
  } else if (kind === 'workdays') {
    if (!clock) return { ok: false, error: '工作日规则缺少钟点' }
    selector = { weekly: { time: clock, time_zone: tz, weekdays: [1, 2, 3, 4, 5] } }
  } else if (kind === 'weekly') {
    const weekdays = (Array.isArray(spec.weekdays) ? spec.weekdays : []).map(Number).filter((n) => n >= 1 && n <= 7)
    if (!clock || weekdays.length === 0) return { ok: false, error: '每周规则缺少星期或钟点' }
    selector = { weekly: { time: clock, time_zone: tz, weekdays } }
  } else if (kind === 'monthly') {
    const days = (Array.isArray(spec.monthDays) ? spec.monthDays : []).map(Number).filter((n) => n >= 1 && n <= 31)
    if (!clock || days.length === 0) return { ok: false, error: '每月规则缺少日期或钟点' }
    const [h, mi] = clock.split(':').map(Number)
    selector = { cron: { expression: `${mi} ${h} ${days.join(',')} * *`, time_zone: tz } }
  } else {
    return { ok: false, error: `DSH 自动化不认识的规则：${kind || '空'}` }
  }

  if (spec.window) warnings.push('DSH 自动化不支持「只在某时段」，这条限制不会生效')
  if (Array.isArray(spec.quiet) && spec.quiet.length) warnings.push('DSH 自动化不支持免打扰，这条限制不会生效')
  if (spec.until) warnings.push('DSH 自动化不支持「到某天为止」，需要时请手动删除')
  if (spec.maxRuns) warnings.push('DSH 自动化不支持「最多 N 次」，需要时请手动删除')

  const request = { title: dshTitle(title), prompt }
  Object.assign(request, selector)
  return { ok: true, request, warnings }
}

/** DSH 的 update 用带判别字段的 change：{kind:'daily', daily:{...}}。 */
export function toDshChange(spec, opts = {}) {
  const built = toDshRequest(spec, opts)
  if (!built.ok) return built
  const r = built.request
  let change
  if (r.at !== undefined) change = { kind: 'at', at: r.at }
  else if (r.every_seconds !== undefined) change = { kind: 'every', every_seconds: r.every_seconds }
  else if (r.daily !== undefined) change = { kind: 'daily', daily: r.daily }
  else if (r.weekly !== undefined) change = { kind: 'weekly', weekly: r.weekly }
  else if (r.cron !== undefined) change = { kind: 'cron', cron: r.cron }
  else return { ok: false, error: '无法把规则翻成 DSH 的时间变更' }
  return { ok: true, change, warnings: built.warnings }
}

/** DSH 要求标题非空且 ≤ 120 字；任务标题可能带 emoji/编号，原样保留、只做截断。 */
export function dshTitle(text) {
  const raw = String(text || '').trim() || '飞书任务自动化'
  return raw.length > 120 ? raw.slice(0, 119) + '…' : raw
}

/**
 * 自动化任务的提示词。默认写得「模糊但可执行」——到点被唤醒的 Agent 不需要
 * 重述任务全文（它在自己的会话里，上下文都在），只要知道「接着干」。
 *
 * 支持 settings.schedule.automationPrompt 自定义，占位符：{{title}} {{list}} {{workspace}}。
 */
export const DEFAULT_AUTOMATION_PROMPT = '继续这条任务：先制定计划，然后按计划开始执行。'

export function automationPrompt(settings, task) {
  const template = String(settings?.schedule?.automationPrompt || '').trim() || DEFAULT_AUTOMATION_PROMPT
  return template
    .replace(/\{\{title\}\}/g, String(task?.title || '').trim())
    .replace(/\{\{list\}\}/g, String(task?.listName || '').trim())
    .replace(/\{\{workspace\}\}/g, String(task?.workspaceName || '').trim())
    .trim()
}

/* ───────────────────── rrule（DSH 自动化任务的默认形态） ───────────────────── */

const RRULE_WEEKDAY = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 }

/** 'DTSTART;TZID=Asia/Shanghai:20261206T020000' → '02:00'；取不到就返回空串。 */
function dtstartClock(text) {
  const match = /T(\d{2})(\d{2})/.exec(String(text || ''))
  return match ? `${match[1]}:${match[2]}` : ''
}

/**
 * RRULE → 人话。只认插件会写出的骨架（FREQ / INTERVAL / BYDAY / BYMONTHDAY /
 * BYHOUR / BYMINUTE），认不出来就原样给 `rrule <FREQ>`——宁可难看，也不能猜错。
 */
export function rruleLabel(rrule) {
  const text = String(rrule || '').trim()
  if (!text) return ''
  const lines = text.split(/\r?\n/).map((line) => line.trim())
  const ruleLine = lines.find((line) => /^RRULE:/i.test(line))
  if (!ruleLine) return ''
  const fields = {}
  for (const part of ruleLine.replace(/^RRULE:/i, '').split(';')) {
    const [rawKey, rawValue] = part.split('=')
    const key = String(rawKey || '').trim().toUpperCase()
    if (key) fields[key] = String(rawValue || '').trim().toUpperCase()
  }
  const freq = fields.FREQ || ''
  const every = Math.max(1, Number(fields.INTERVAL) || 1)
  const dtstart = lines.find((line) => /^DTSTART/i.test(line)) || ''
  const clock = dtstartClock(dtstart)
  const byDay = String(fields.BYDAY || '')
    .split(',')
    .map((token) => RRULE_WEEKDAY[token.slice(0, 2)])
    .filter(Boolean)
    .sort((a, b) => a - b)
  const byHour = String(fields.BYHOUR || '').split(',').filter(Boolean)
  const byMinute = String(fields.BYMINUTE || '').split(',').filter(Boolean).map((n) => n.padStart(2, '0')).filter(Boolean)
  const clockAt = byHour.length === 1 ? `${byHour[0].padStart(2, '0')}:${byMinute[0] || '00'}` : clock

  if (freq === 'MINUTELY') return every > 1 ? `每 ${every} 分钟` : '每分钟'
  if (freq === 'HOURLY') return `${every > 1 ? `每 ${every} 小时` : '每小时'}${byMinute.length === 1 ? `:${byMinute[0]}` : ''}`
  if (freq === 'DAILY') return `${every > 1 ? `每 ${every} 天` : '每天'}${clockAt ? ` ${clockAt}` : ''}`
  if (freq === 'WEEKLY') {
    const week = every > 1 ? `每 ${every} 周` : ''
    if (byDay.length === 0) return `${week || '每周'}${clockAt ? ` ${clockAt}` : ''}`
    const label = weeklyLabel(byDay, clockAt)
    return week ? `${label}（${week}）` : label
  }
  if (freq === 'MONTHLY') {
    const monthDays = String(fields.BYMONTHDAY || '').split(',').filter(Boolean)
    const dayText = monthDays.length ? ` ${monthDays.join('、')} 日` : ''
    const week = every > 1 ? `每 ${every} 个月` : '每月'
    return `${week}${dayText}${clockAt ? ` ${clockAt}` : ''}`
  }
  return `rrule ${freq}`.trim()
}

/** 显示用的规则文本（DSH 记录 → '每天 09:00' / '每 1 小时' / '每月 1 日 10:00' / '每小时 09'）。 */
export function ruleOfRecord(record) {
  const kind = record?.kind
  if (kind === 'at' || kind === 'after') return ''
  if (kind === 'every') return everyLabel(record.everySeconds)
  if (kind === 'rrule') return rruleLabel(record.rrule)
  const time = String(record.time || '').slice(0, 5)
  if (kind === 'daily') return time ? `每天 ${time}` : ''
  if (kind === 'weekly') return weeklyLabel(record.weekdays, time)
  if (kind === 'cron') return cronLabel(record.expression)
  return ''
}

/**
 * 这条自动化归哪个会话：老记录在 row.sessionId，带 target 的在 row.target.sessionId。
 * 两处都没有 = 不属于任何会话（new / new_once 形态），调用方按「未归属」处理。
 */
export function recordSessionId(row) {
  const direct = String(row?.sessionId || '').trim()
  if (direct) return direct
  return String(row?.target?.sessionId || '').trim()
}


/* ─────────────── 运行时间轴：每轮一个点（基线 + 例外） ───────────────
 *
 * 1. deliveryHistory 是实际投递的回执；宿主 scheduledAt 是当前轮次。
 * 2. 从规则倒推的历史轮次只是候选，只有确认其应投且历史可用时才判漏。
 */

/** 超过这个宽限才算「迟到」；正常抖动（几秒）不算。 */
export const DELIVERY_LATE_GRACE_MS = 5 * 60_000
/** 两张时刻表比对时的容差：宿主的 scheduledAt 与推算值会差零点几秒。 */
const OCCURRENCE_MATCH_MS = 90_000
const DAY_MS = 86_400_000
/** 与宿主 deliveryHistory 的保留期对齐（默认 30 天）：时间轴不早于这个窗口。 */
const DELIVERY_HISTORY_WINDOW_MS = 30 * DAY_MS

function parseClock(text) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?$/.exec(String(text || '').trim())
  if (!match) return null
  return { h: Number(match[1]), mi: Number(match[2]) }
}

/** 目标时区里的星期几：1=周一 … 7=周日。 */
function weekdayOf(ts, tz) {
  const parts = zonedParts(ts, tz)
  const day = new Date(Date.UTC(parts.y, parts.mo - 1, parts.d)).getUTCDay()
  return day === 0 ? 7 : day
}

function dayNumber(ts, tz) {
  const parts = zonedParts(ts, tz)
  return Math.round(Date.UTC(parts.y, parts.mo - 1, parts.d) / DAY_MS)
}

function clockMatches(ts, tz, clock) {
  if (!clock) return true
  const parts = zonedParts(ts, tz)
  return parts.h === clock.h && parts.mi === clock.mi
}

/** 解开 DD 位：'1,15' → [1,15]。 */
function dayNumbers(text) {
  return String(text || '')
    .split(',')
    .map((item) => Number(item))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31)
}

/**
 * 从「下一次触发时刻」往前推，得到最近 count 个**应该跑**的时刻（升序）。
 *
 * covered=false 表示这套规则我们推不出时刻表（比如任意 cron 表达式）：此时调用方
 * **不能**声称「漏跑」，只能画出确实收到过的投递。
 */
export function occurrencesOf(record, opts = {}) {
  const count = Math.max(1, Math.min(96, Number(opts.count) || 24))
  const tz = String(opts.tz || record?.timeZone || 'Asia/Shanghai')
  const next = Date.parse(record?.scheduledAt || '')
  const kind = String(record?.kind || '')
  if (!Number.isFinite(next)) return { times: [], covered: false }
  if (kind === 'at' || kind === 'after') return { times: [next], covered: true }

  if (kind === 'every') {
    const step = (Number(record.everySeconds) || 0) * 1000
    if (step <= 0) return { times: [], covered: false }
    const times = []
    for (let k = 1; k <= count; k += 1) times.push(next - k * step)
    return { times: times.reverse(), covered: true }
  }

  if (kind === 'daily' || kind === 'weekly') {
    const clock = parseClock(record.time)
    if (!clock) return { times: [], covered: false }
    const weekdays = kind === 'weekly'
      ? (Array.isArray(record.weekdays) ? record.weekdays : []).map(Number).filter((n) => n >= 1 && n <= 7)
      : null
    if (kind === 'weekly' && (!weekdays || weekdays.length === 0)) return { times: [], covered: false }
    const out = []
    for (let k = 1; k <= count * 10 && out.length < count; k += 1) {
      const ts = next - k * DAY_MS
      if (!clockMatches(ts, tz, clock)) continue
      if (weekdays && !weekdays.includes(weekdayOf(ts, tz))) continue
      out.push(ts)
    }
    return { times: out.reverse(), covered: out.length > 0 }
  }

  if (kind === 'cron') {
    const pieces = String(record.expression || '').trim().split(/\s+/)
    /* 只推插件自己写出的形状 M H D[,D] * *；别的 cron 一律认输。 */
    if (pieces.length !== 5 || pieces[3] !== '*' || pieces[4] !== '*') return { times: [], covered: false }
    const clock = { h: Number(pieces[1]), mi: Number(pieces[0]) }
    if (!Number.isInteger(clock.h) || !Number.isInteger(clock.mi)) return { times: [], covered: false }
    const days = dayNumbers(pieces[2])
    const out = []
    for (let k = 1; k <= count * 40 && out.length < count; k += 1) {
      const ts = next - k * DAY_MS
      if (!clockMatches(ts, tz, clock)) continue
      const p = zonedParts(ts, tz)
      if (days.length && !days.includes(p.d)) continue
      out.push(ts)
    }
    return { times: out.reverse(), covered: out.length > 0 }
  }

  if (kind === 'rrule') {
    const lines = String(record.rrule || '').split(/\r?\n/).map((line) => line.trim())
    const ruleLine = lines.find((line) => /^RRULE:/i.test(line))
    if (!ruleLine) return { times: [], covered: false }
    const fields = {}
    for (const part of ruleLine.replace(/^RRULE:/i, '').split(';')) {
      const [key, value] = part.split('=')
      if (key) fields[key.trim().toUpperCase()] = String(value || '').trim().toUpperCase()
    }
    const freq = fields.FREQ || ''
    const every = Math.max(1, Number(fields.INTERVAL) || 1)
    const dtstart = lines.find((line) => /^DTSTART/i.test(line)) || ''
    const match = /T(\d{2})(\d{2})/.exec(dtstart)
    /* 钟点以规则为准：BYHOUR/BYMINUTE 优先，没写才用 DTSTART 的时刻。
       只认 DTSTART 会把「工作日 09:30」「每月 1 日 10:00」整条推空（DTSTART 常是 09:00）。 */
    const byHour = String(fields.BYHOUR || '').split(',').filter(Boolean)
    const byMinute = String(fields.BYMINUTE || '').split(',').filter(Boolean)
    const clock = byHour.length
      ? { h: Number(byHour[0]), mi: Number(byMinute[0] || 0) }
      : (match ? { h: Number(match[1]), mi: Number(match[2]) } : null)

    if (freq === 'MINUTELY') {
      const step = every * 60_000
      const out = []
      for (let k = 1; k <= count; k += 1) out.push(next - k * step)
      return { times: out.reverse(), covered: true }
    }
    if (freq === 'HOURLY') {
      const step = every * 3_600_000
      const minute = String(fields.BYMINUTE || '').split(',').filter(Boolean).map(Number)
      const out = []
      for (let k = 1; k <= count * 2 && out.length < count; k += 1) {
        const ts = next - k * step
        const piece = zonedParts(ts, tz)
        if (minute.length && !minute.includes(piece.mi)) continue
        out.push(ts)
      }
      return { times: out.reverse(), covered: out.length > 0 }
    }
    if (freq === 'DAILY') {
      const out = []
      for (let k = 1; k <= count * 2 && out.length < count; k += 1) {
        const ts = next - k * every * DAY_MS
        if (!clockMatches(ts, tz, clock)) continue
        out.push(ts)
      }
      return { times: out.reverse(), covered: out.length > 0 }
    }
    if (freq === 'WEEKLY') {
      const weekdays = String(fields.BYDAY || '')
        .split(',')
        .map((token) => RRULE_WEEKDAY[token.slice(0, 2)])
        .filter(Boolean)
      const out = []
      for (let k = 1; k <= count * 14 && out.length < count; k += 1) {
        const ts = next - k * DAY_MS
        if (weekdays.length && !weekdays.includes(weekdayOf(ts, tz))) continue
        if (!clockMatches(ts, tz, clock)) continue
        /* INTERVAL>1 的周步长：离 next 的天数差必须是 7*every 的整数倍。 */
        if (every > 1 && (dayNumber(next, tz) - dayNumber(ts, tz)) % (7 * every) !== 0) continue
        out.push(ts)
      }
      return { times: out.reverse(), covered: out.length > 0 }
    }
    if (freq === 'MONTHLY') {
      const days = dayNumbers(fields.BYMONTHDAY)
      const out = []
      for (let k = 1; k <= count * 40 && out.length < count; k += 1) {
        const ts = next - k * DAY_MS
        const piece = zonedParts(ts, tz)
        if (days.length && !days.includes(piece.d)) continue
        if (!clockMatches(ts, tz, clock)) continue
        out.push(ts)
      }
      return { times: out.reverse(), covered: out.length > 0 }
    }
    return { times: [], covered: false }
  }

  return { times: [], covered: false }
}

// 1. 未来推算只映射已知完整语义的规则，受限 RRULE 留给宿主下一格。
function forecastRule(record, tz) {
  const kind = record.kind
  if (kind === 'every') {
    const step = Number(record.everySeconds) * 1000
    return Number.isFinite(step) && step >= 60_000 ? { step } : null
  }
  if (kind === 'daily' || kind === 'weekly') {
    if (!/^\d{1,2}:\d{2}(?::\d{2}(?:\.0{1,3})?)?$/.test(record.time || '')) return null
    if (kind === 'weekly' && (!record.weekdays?.length || record.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))) return null
    return { spec: { kind, time: record.time.replace(/\.0+$/, ''), weekdays: record.weekdays, tz } }
  }
  if (kind === 'cron') {
    const match = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}(?:,\d{1,2})*) \* \*$/.exec(String(record.expression || '').trim())
    if (!match) return null
    const days = match[3] === '*' ? null : dayNumbers(match[3])
    if (days && days.length !== match[3].split(',').length) return null
    return { spec: { kind: days ? 'monthly' : 'daily', time: `${match[2]}:${match[1]}:00`, monthDays: days, tz } }
  }
  if (kind !== 'rrule') return null
  const lines = String(record.rrule || '').trim().split(/\r?\n/)
  if (lines.length !== 2) return null
  const start = /^DTSTART(?:;TZID=([^:]+))?:(\d{8})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(lines[0])
  if (!start || (!start[1] && !start[6]) || (start[1] && start[6]) || !lines[1].startsWith('RRULE:')) return null
  const fields = {}
  for (const part of lines[1].slice(6).split(';')) {
    const [key, value, extra] = part.split('=')
    if (!['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND'].includes(key) || !value || extra || fields[key]) return null
    fields[key] = value
  }
  const zone = start[1] || 'UTC'
  const interval = Number(fields.INTERVAL || 1)
  if (!Number.isInteger(interval) || interval < 1) return null
  if (fields.FREQ === 'MINUTELY' || fields.FREQ === 'HOURLY') {
    if (zone !== 'UTC' || Object.keys(fields).some((key) => !['FREQ', 'INTERVAL'].includes(key))) return null
    return { step: interval * (fields.FREQ === 'HOURLY' ? 3_600_000 : 60_000) }
  }
  if (interval !== 1 || !['DAILY', 'WEEKLY', 'MONTHLY'].includes(fields.FREQ)) return null
  const h = fields.BYHOUR || start[3]
  const mi = fields.BYMINUTE || start[4]
  const s = fields.BYSECOND || start[5]
  if (![h, mi, s].every((value) => /^\d{1,2}$/.test(value))) return null
  if (fields.BYDAY && fields.FREQ !== 'WEEKLY') return null
  if (fields.BYMONTHDAY && fields.FREQ !== 'MONTHLY') return null
  const weekdays = fields.BYDAY?.split(',').map((day) => RRULE_WEEKDAY[day])
  if (fields.FREQ === 'WEEKLY' && (!weekdays?.length || weekdays.some((day) => !day))) return null
  const monthDays = dayNumbers(fields.BYMONTHDAY)
  if (fields.FREQ === 'MONTHLY' && (!monthDays.length || monthDays.length !== fields.BYMONTHDAY.split(',').length)) return null
  return { spec: { kind: fields.FREQ.toLowerCase(), time: [h, mi, s].map((value) => value.padStart(2, '0')).join(':'), weekdays, monthDays, tz: zone } }
}

// 2. 复用日历求值，DST 空洞或重叠时停止，避免沿用宿主未承诺的选择。
function nextForecast(rule, after) {
  if (rule.step) return after + rule.step
  const candidate = nextFireAt(rule.spec, after)
  if (!(candidate > after)) return null
  const parts = zonedParts(candidate, rule.spec.tz)
  const clock = rule.spec.time.split(':').map(Number)
  if (parts.h !== clock[0] || parts.mi !== clock[1] || parts.s !== (clock[2] || 0)) return null
  const wall = (at) => {
    const p = zonedParts(at, rule.spec.tz)
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s)
  }
  const offset = wall(candidate) - candidate
  for (const neighbor of [candidate - DAY_MS, candidate + DAY_MS]) {
    const alternate = candidate + offset - (wall(neighbor) - neighbor)
    if (alternate !== candidate && wall(alternate) === wall(candidate)) return null
  }
  return candidate
}

/**
 * 从会话事件里找出「定时投递后那一轮执行失败」的 messageId → { error, at }。
 *
 * 只认 turn/end 的 reason.kind === 'error'；其他结束原因不算失败。
 * 定时投递在 user/message 里带 source.kind === 'schedule' 且 id 等于投递回执的 messageId。
 * 只返回失败项：没有记录就按原有投递口径显示，不把未知当成功或失败。
 */
/* 流程 4：定时投递后的执行结果只认会话里该消息所在 turn 的 reason。 */
export function scheduleTurnFailures(events) {
  const failures = {}
  const activeTurn = new Map()
  const pendingByTurn = new Map()
  const orphanMessages = new Map()
  const remember = (sessionId, turn, messageId) => {
    const key = sessionId + ':' + turn
    if (!pendingByTurn.has(key)) pendingByTurn.set(key, [])
    pendingByTurn.get(key).push(messageId)
  }
  for (const event of Array.isArray(events) ? events : []) {
    const type = event?.type
    const data = event?.data ?? {}
    const sessionId = String(data.sessionId ?? event?.sessionId ?? '')
    if (type === 'turn/start') {
      const turn = Number(data.turn)
      if (!Number.isFinite(turn)) continue
      activeTurn.set(sessionId, turn)
      for (const messageId of orphanMessages.get(sessionId) ?? []) remember(sessionId, turn, messageId)
      orphanMessages.delete(sessionId)
      continue
    }
    /* 切片可能从一轮中间开始：后续事件自己带 turn，就沿用这个 turn。 */
    if (type !== 'turn/end' && Number.isFinite(Number(data.turn))) activeTurn.set(sessionId, Number(data.turn))
    if (type === 'user/message') {
      const source = data.source ?? data.message?.source ?? {}
      const messageId = String(data.id ?? data.message?.id ?? '').trim()
      if (source?.kind !== 'schedule' || !messageId) continue
      const turn = activeTurn.get(sessionId)
      if (turn === undefined) {
        if (!orphanMessages.has(sessionId)) orphanMessages.set(sessionId, [])
        orphanMessages.get(sessionId).push(messageId)
      } else {
        remember(sessionId, turn, messageId)
      }
      continue
    }
    if (type !== 'turn/end') continue
    const turn = Number(data.turn)
    const key = sessionId + ':' + turn
    const messageIds = pendingByTurn.get(key) ?? []
    pendingByTurn.delete(key)
    const reason = data.reason
    if (!messageIds.length || !reason || typeof reason !== 'object' || reason.kind !== 'error') continue
    const raw = String(reason.error?.message ?? reason.failure?.message ?? reason.error ?? '').replace(/\s+/g, ' ').trim()
    const error = raw.length > 300 ? raw.slice(0, 299) + '…' : raw
    const at = Number(event?.time) || 0
    for (const messageId of messageIds) failures[messageId] = { error, at }
  }
  return failures
}

/**
 * 时间轴：每轮一个格子。
 *
 * cells[i].state 只有七种：ok / late / miss / fail / run / idle / nodata。
 * tally 是同样口径的计数，卡片悬停与浮层直接用，不在前端再数一遍。
 * opts.failures 是 scheduleTurnFailures() 的结果：有失败记录的一格显示 fail，
 * 不因投递准点就伪装成 ok。
 */
export function scheduleTimeline(record, opts = {}) {
  const now = Number(opts.now) || Date.now()
  const tz = String(opts.tz || record?.timeZone || 'Asia/Shanghai')
  const history = Array.isArray(opts.history?.records) ? opts.history : null
  const next = Date.parse(record?.scheduledAt || '')
  const oneShot = record?.kind === 'at' || record?.kind === 'after'
  const active = !['paused', 'ended', 'disabled', 'inactive'].includes(record?.status)
  if (oneShot && !Number.isFinite(next)) return null
  if (!history && (oneShot || !active || !(next > now))) return null

  // 1. 回执不依赖当前规则，改期后也保留原来的实际投递时间。
  const states = new Map()
  const delivered = new Map()
  const failureErrors = new Map()
  const failureOf = (messageId) => {
    if (!messageId) return null
    if (opts.failures instanceof Map) return opts.failures.get(messageId) || null
    return opts.failures && typeof opts.failures === 'object' ? opts.failures[messageId] || null : null
  }
  const windowFloor = now - DELIVERY_HISTORY_WINDOW_MS
  for (const receipt of history?.records ?? []) {
    const at = Date.parse(receipt.scheduledAt)
    const done = Date.parse(receipt.deliveredAt)
    if (!Number.isFinite(at) || !Number.isFinite(done)) continue
    if (oneShot ? Math.abs(at - next) > OCCURRENCE_MATCH_MS : at < windowFloor) continue
    const key = oneShot ? next : at
    const failure = failureOf(receipt.messageId)
    states.set(key, failure ? 'fail' : done - at > DELIVERY_LATE_GRACE_MS ? 'late' : 'ok')
    if (failure?.error) failureErrors.set(key, String(failure.error).slice(0, 200))
    delivered.set(key, done)
    if (oneShot) break
  }
  const receiptTimes = [...states.keys()]
  const oldestKnown = receiptTimes.length ? Math.min(...receiptTimes) : Infinity
  const truncated = history?.earlierRecordsUnavailable || history?.earlierRecordsPruned || history?.nextBefore
  const floorAt = Number(opts.floorAt) || Date.parse(record?.deliveryFloorEndsAt || '') || 0
  const targetKind = String(opts.targetKind ?? record?.target?.kind ?? '')
  const coalesced = targetKind !== '' && targetKind !== 'session'

  // 2. updatedAt 也随投递推进，只能作为当前规则已生效的保守边界，不能回证更早的轮次。
  const revisionAt = Date.parse(record?.updatedAt || '')
  const createdAt = Date.parse(record?.createdAt || '')
  const canProject = history && active && !oneShot && (receiptTimes.length > 0 || revisionAt < now)
  const { times, covered } = canProject ? occurrencesOf(record, { count: opts.count, tz }) : { times: [], covered: false }
  const addOccurrence = (at, confirmed) => {
    if (states.has(at)) return
    let state = 'nodata'
    if (active && at > now) state = 'idle'
    else if (active && history && !(truncated && at < oldestKnown) && (confirmed || at > revisionAt)) {
      state = coalesced && floorAt && at < floorAt ? 'idle' : 'miss'
    }
    states.set(at, state)
  }
  for (const at of times) {
    if (at < windowFloor || at > now || at <= createdAt) continue
    if (receiptTimes.length || at > revisionAt) addOccurrence(at, false)
  }

  // 3. 已到期的宿主轮次仍走原历史判定，一次性保留单轮行为。
  if (Number.isFinite(next) && (oneShot || (active && next <= now))) addOccurrence(next, true)

  // 4. executionActive 描述最近的实际投递，不是下一轮。
  if (opts.executionActive === true && receiptTimes.length) {
    const latest = Math.max(...receiptTimes)
    if (states.get(latest) !== 'fail') states.set(latest, 'run')
  }

  const count = Math.max(1, Math.min(96, Math.trunc(Number(opts.count) || 24)))
  let cells = [...states].sort(([left], [right]) => left - right).slice(-count).map(([at, state]) => ({
    at, state,
    ...(delivered.has(at) ? { deliveredAt: delivered.get(at) } : {}),
    ...(state === 'fail' && failureErrors.has(at) ? { error: failureErrors.get(at) } : {}),
  }))
  // 5. 未来独立追加，不进入漏跑推断。先留最多三格，再按实际未来数量保留最近历史。
  if (!oneShot && active && next > now) {
    const expectedAt = Number(opts.expectedAt) || 0
    const future = [{ at: next, state: 'idle', forecast: 'confirmed', ...(expectedAt && next > expectedAt ? { afterExpected: true } : {}) }]
    const futureLimit = expectedAt ? Math.min(3, count) : Math.min(count, Math.max(3, count - cells.length))
    const rule = futureLimit > 1 ? forecastRule(record, tz) : null
    let cursor = next
    while (rule && future.length < futureLimit) {
      const at = nextForecast(rule, cursor)
      if (!(at > cursor) || (expectedAt && at > expectedAt)) break
      future.push({ at, state: 'idle', forecast: 'estimated' })
      cursor = at
    }
    cells = count > future.length ? cells.slice(future.length - count) : []
    cells.push(...future)
  }
  if (!cells.length) return null
  const tally = { ok: 0, late: 0, miss: 0, fail: 0, run: 0, idle: 0, nodata: 0 }
  for (const cell of cells) tally[cell.state] += 1
  return { cells, tally, covered: oneShot || covered, count: cells.length }
}
/**
 * 排期视图 —— 卡片 / 工具 / HTTP 共用的**唯一形状**，别在调用方再拼一份。
 *
 * 字段契约：
 *   source        'dsh'（真相源永远是 DSH 自动化任务）
 *   recordId      自动化 id，写操作要用它做 CAS
 *   title/prompt  自动化自己的标题与提示词（不是在重述任务）
 *   kind          DSH 的 kind（at/after/every/daily/weekly/cron/rrule）
 *   rule          '每天 09:00' 这类规则文案；一次性为 ''（不要在这里编造）
 *   recurring     重复类为 true（at/after 为一次性）
 *   nextAt/nextText        下一次触发的 epoch ms 与短文案；无效为 null / '—'
 *   deliveredAt/deliveredText  上次实际投递时刻（DSH 的 lastDelivery）；没投过为 null
 *   status        'armed'（等待中）/ 'due'（已过点但还没投递）
 *   paused        恒 false：DSH 的自动化没有暂停语义，暂停就是删除
 *   short         '每天 09:00 · 明天'（卡片短文案：规则段 + 下次段）
 *   summary       规则段（一次性为 '一次性'），工具输出用它
 *   detail        规则 + 标题，浮层用
 *   extras        给人看的补充说明（条数异常、来源）
 *
 * opts.formatNext(ts, allDay) 由调用方注入时间格式（本文件不做本地化/时区展示）。
 */
export function scheduleView(record, opts = {}) {
  const now = Number(opts.now) || Date.now()
  const tz = String(opts.tz || record?.timeZone || 'Asia/Shanghai')
  const count = Number(opts.count) || 1
  const formatNext = typeof opts.formatNext === 'function' ? opts.formatNext : null
  const nextAt = Date.parse(record?.scheduledAt || '')
  const valid = Number.isFinite(nextAt)
  const rule = ruleOfRecord(record)
  const recurring = record?.kind !== 'at' && record?.kind !== 'after'
  const deliveredAt = Date.parse(record?.lastDelivery?.deliveredAt || '')
  const withClock = !recurring
  const dayText = valid ? shortNextText(nextAt, now, tz, { withClock }) : ''
  const extras = []
  if (count > 1) extras.push(`这个会话有 ${count} 条自动化（应只有一条，保存一次即可收敛）`)
  extras.push('来源：DSH 自动化任务')
  const timeline = scheduleTimeline(record, {
    now,
    tz,
    count: Number(opts.timelineCount) || 24,
    history: opts.history,
    executionActive: opts.executionActive === true,
    expectedAt: opts.expectedAt,
    targetKind: String(record?.target?.kind || ''),
    floorAt: Date.parse(record?.deliveryFloorEndsAt || '') || 0,
    failures: opts.failures,
  })
  return {
    source: 'dsh',
    recordId: String(record?.id || ''),
    title: String(record?.title || ''),
    prompt: String(record?.prompt || ''),
    kind: String(record?.kind || ''),
    rule,
    recurring,
    nextAt: valid ? nextAt : null,
    nextText: valid && formatNext ? formatNext(nextAt, false) : '—',
    deliveredAt: Number.isFinite(deliveredAt) ? deliveredAt : null,
    deliveredText: Number.isFinite(deliveredAt) && formatNext ? formatNext(deliveredAt, true) : '',
    status: valid && nextAt <= now ? 'due' : 'armed',
    paused: false,
    short: [rule, dayText].filter(Boolean).join(' · '),
    summary: rule || '一次性',
    detail: [rule, String(record?.title || '')].filter(Boolean).join(' · '),
    extras,
    timeline,
  }
}

/** 多条记录时取「最先到点」的那条：卡片上只看一条，剩下的在悬停里说数量。 */
export function primaryRecord(records) {
  const list = (Array.isArray(records) ? records : []).filter((r) => r && r.id)
  if (list.length === 0) return null
  return [...list].sort((a, b) => (Date.parse(a.scheduledAt) || Infinity) - (Date.parse(b.scheduledAt) || Infinity))[0]
}
