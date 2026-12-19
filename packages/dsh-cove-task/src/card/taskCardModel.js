/**
 * 任务卡模型（纯函数）—— 卡片「画什么」的唯一来源。
 *
 * 这一层从 panel.html 的 taskNode() 搬出来，但**不碰 DOM、不读 app、不发请求**：
 * 输入是任务对象 + 上下文，输出是一份可断言的卡片模型。渲染层（taskCardView.js）
 * 只负责把模型拼成 DOM，不再做任何业务判断 —— 这样侧边栏和关系画布共用同一份
 * 显隐规则，不会再各自长一套。
 *
 * 模型形状（稳定契约，改要先改文档）：
 *   {
 *     version, id, no, title, isCurrent, suspended,
 *     priority: { value, empty, running, unread },
 *     session: { id, lamp, label, larkSynced } | null,
 *     badges:  [{ key, label, cls }],              // 例如「新 / 已完成 / 里程碑」
 *     people:  [{ role, label, emoji, items: [{ name, initial, avatar, anon }], more }],
 *     executors: null | { role:'executor', label, emoji, items: [{ key, name, icon }], tip },
 *     chips:   [{ key, label, cls, title, action, disabled, parts? }],
 *     docs:    [{ url, title, label }],
 *     relations: { predecessors, successors, sourceTasks, derivedTasks },  // 都是 { id, title, count } 摘要
 *     actions: [{ key, label, cls, title, disabled, primary }],
 *     comments: null | { supported, count, open },
 *   }
 *
 * 所有「空就不画」的判断都在这里；渲染层拿到空数组就不渲染那一行。
 */

import { buildCommentsModel } from './taskCardComments.js'
import { executorIconOf, normalizeExecutor } from '../overview/executors.js'
import { taskStatusOf } from '../overview/model.js'

export const CARD_MODEL_VERSION = 1

export const PRIORITY_OPTIONS = ['P0', 'P1', 'P2', 'P3']

export const PRIORITY_LABEL = { P0: 'P0 最紧急', P1: 'P1 高', P2: 'P2 中', P3: 'P3 低' }

/** 自定义字段名 → emoji 前缀（O = Objective 目标，KR = Key Result 关键结果）。 */
export const FIELD_EMOJI = { O: '🎯', KR: '🔑' }

export const TRIGGER_TEXT = { manual: '人工触发', auto: '自动执行', scheduled: '按时执行' }

/** 时间轴每一格的文案（状态由 dshSchedule.scheduleTimeline 判定）。 */
export const TIMELINE_STATE_TEXT = {
  ok: '准点',
  late: '迟到',
  miss: '漏跑',
  fail: '失败',
  run: '正在跑',
  idle: '未到点',
  nodata: '无记录',
}

const TIMELINE_CELL_BUDGET = 24
const TIMELINE_DAY = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })
const TIMELINE_CLOCK = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function timelineStamp(at, now) {
  const year = new Date(at).getFullYear()
  return (year === new Date(now).getFullYear() ? '' : year + '/') + TIMELINE_DAY.format(at) + ' ' + TIMELINE_CLOCK.format(at)
}

function timelineCell(cell, now) {
  const { at, state, deliveredAt } = cell
  const forecast = state === 'idle' ? cell.forecast : undefined
  const status = forecast === 'confirmed' ? '下一次' : forecast === 'estimated' ? '预计' : TIMELINE_STATE_TEXT[state] || state
  const label = status + ' · ' + timelineStamp(at, now)
  if (forecast === 'confirmed') return { state, forecast, label, detail: cell.afterExpected ? '宿主已确认 · 晚于预期完成' : '宿主已确认' }
  if (forecast === 'estimated') return { state, forecast, label, detail: '按当前排期规则推算' }
  if (state === 'miss') return { state, label, detail: '确认应投递，但未找到这轮回执' }
  /* 流程 4：执行失败的轮次单独成态，悬停给出失败原因。 */
  if (state === 'fail') {
    const reason = str(cell.error).replace(/\s+/g, ' ').trim()
    const short = reason.length > 140 ? reason.slice(0, 139) + '…' : reason
    return { state, label, detail: '本轮执行失败' + (short ? '：' + short : '') }
  }
  if (state === 'nodata') return { state, label, detail: '这段历史不足以判定是否投递' }
  if (Number.isFinite(deliveredAt)) {
    const actual = new Date(deliveredAt).toDateString() === new Date(at).toDateString()
      ? TIMELINE_CLOCK.format(deliveredAt) : timelineStamp(deliveredAt, now)
    const lateMinutes = Math.floor((deliveredAt - at) / 60_000)
    const lateness = state === 'late' && lateMinutes > 0 ? ' · 晚 ' + lateMinutes + ' 分钟' : ''
    return { state, label, detail: '实际投递 ' + actual + lateness }
  }
  return { state, label }
}

const str = (value) => (value == null ? '' : String(value))

const arr = (value) => (Array.isArray(value) ? value : [])

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** 优先级只认 P0-P3，其它一律当没设（面板同口径）。 */
export function normPriority(value) {
  const v = str(value).trim().toUpperCase()
  return PRIORITY_OPTIONS.indexOf(v) >= 0 ? v : ''
}

/** 同年省年份：'2026-11-05' → '11-05'。 */
export function shortDayText(text, now) {
  const s = str(text).trim()
  if (!s) return ''
  const year = String(new Date(num(now) || Date.now()).getFullYear())
  return s.indexOf(year + '-') === 0 ? s.slice(year.length + 1) : s
}

/** 排期「下次」的统一口径：一次性已跑过/无效时返回空串（不把破折号拼进 chip）。 */
export function scheduleNextText(schedule, now) {
  const next = schedule ? str(schedule.nextText).trim() : ''
  if (!next || next === '—' || next === '-') return ''
  return shortDayText(next, now)
}

/** 排期有没有效：形状不对或没摘要都当「没排期」。 */
export function taskSchedule(task) {
  const s = task && task.schedule
  if (!s || typeof s !== 'object') return null
  if (!str(s.summary).trim() && !str(s.nextText).trim()) return null
  return s
}

/** 预期完成的短文案：'11-18 18:00'。 */
export function etaShortText(text) {
  return shortDayText(text).replace(/^\d{4}-/, '')
}

/** 头像只认真名/真照片：没名字时给中性人形，不许拿 ou_ 首字母冒充。 */
function personView(member, roleLabel) {
  const m = member && typeof member === 'object' ? member : {}
  const name = str(m.name).trim()
  const avatar = /^https?:\/\//i.test(str(m.avatar)) ? str(m.avatar) : ''
  return {
    id: str(m.id),
    name,
    avatar,
    initial: name ? name.slice(0, 1).toUpperCase() : '',
    anon: !name && !avatar,
    ariaLabel: roleLabel + '：' + (name || '未知成员'),
    tip: name || roleLabel,
  }
}

function peopleGroups(task) {
  const members = arr(task && task.members)
  if (!members.length) return []
  const assignees = members.filter((m) => m && m.role === 'assignee')
  const assigneeIds = new Set(assignees.map((m) => str(m && m.id)))
  const followers = members.filter((m) => m && m.role !== 'assignee' && !assigneeIds.has(str(m.id)))
  const groups = []
  for (const [role, label, list] of [['assignee', '负责人', assignees], ['follower', '关注人', followers]]) {
    if (!list.length) continue
    const items = list.slice(0, 4).map((m) => personView(m, label))
    groups.push({
      role,
      label,
      /* 角色标记用 emoji（和 📅 📁 ⏰ 同一套语言）：负责人 👤，关注人 👥。 */
      emoji: role === 'assignee' ? '👤' : '👥',
      items,
      more: list.length > items.length ? list.length - items.length : 0,
      moreTip: list.slice(items.length).map((m) => str(m && m.name) || '未知成员').join('、'),
      tip: label + '：' + list.map((m) => str(m && m.name) || '未知成员').join('、'),
    })
  }
  return groups
}

/**
 * 执行者一条：{ key, name, icon }。
 *
 * icon 是**图标 id**（'claude' / 'openai' …），不是 URL —— 地址由渲染层按 document.baseURI 拼，
 * 否则桌面端（dsh-app://）会把绝对路径解析到错误的主机上。
 * 不认识的名字直接丢掉：没有「退成首字母」这条分支，选项集之外的输入就是没配好。
 */
function executorItems(task) {
  const list = Array.isArray(task && task.executors) ? task.executors : []
  const out = []
  for (const raw of list) {
    const human = raw && typeof raw === 'object' && raw.type === 'human' && str(raw.id)
    const name = human ? (str(raw.name) || '人类') : normalizeExecutor(raw)
    if (!name) continue
    if (out.some((item) => item.name === name)) continue
    out.push({ key: human ? 'executor:human:' + str(raw.id) : 'executor:' + name, name, icon: human ? '' : executorIconOf(name), avatar: human ? str(raw.avatar) : '' })
  }
  return out
}

/** 执行者分组；没配就不渲染（不占位、不留空行）。 */
function executorGroup(task) {
  const items = executorItems(task)
  if (!items.length) return null
  return {
    role: 'executor',
    label: '执行者',
    /* 🧠 = 动脑的那一方（不用机器人，用户口径） */
    emoji: '🧠',
    items,
    /* 悬停提示把全部名字列全：logo 叠起来以后只看得到半张脸，提示要能补足。 */
    tip: '执行者：' + items.map((item) => item.name).join('、'),
  }
}

function relationSummary(task) {
  const rel = (task && task.relations) || {}
  const build = (key) => {
    const list = arr(rel[key]).map((item) => ({
      id: str(item && item.id),
      title: str(item && item.title) || str(item && item.id),
    }))
    return list
  }
  const predecessors = build('predecessors')
  const successors = build('successors')
  const sourceTasks = build('sourceTasks')
  const derivedTasks = build('derivedTasks')
  if (!predecessors.length && !successors.length && !sourceTasks.length && !derivedTasks.length) return null
  return { predecessors, successors, sourceTasks, derivedTasks }
}

/**
 * 构建卡片模型。
 * @param {object} task 任务对象（/api/tasks 或 overviewView 的项）
 * @param {object} context
 *   - now: 毫秒时间戳（测试注入）
 *   - currentSessionId: 当前对话的会话 id
 *   - busy: 该任务是否在请求中（动作禁用）
 *   - sharedListName: 共享清单名（不显示清单 chip）
 *   - echoFieldNames: 写回列名（这些自定义字段不重复展示）
 *   - hiddenFieldNames: 设置里隐藏的字段名
 *   - canStart: 是否允许「开工/绑定」（宿主能力、当前有没有会话等）
 */
export function buildTaskCardModel(task, context) {
  const ctx = context && typeof context === 'object' ? context : {}
  const t = task && typeof task === 'object' ? task : {}
  const now = num(ctx.now) || Date.now()
  const id = str(t.id)
  const no = num(t.no)
  const title = str(t.title) || '(无标题任务)'
  const priority = normPriority(t.priority)
  const busy = ctx.busy === true
  /* 本地任务 / 本地模式下的飞书任务：飞书专属动作（文档/同步/评论）不可用。
     禁用而不是隐藏：布局不跳，人能看到「为什么不能点」。 */
  const localTask = str(t.origin) === 'local'
  /* 流程 1：已经同步到飞书的任务（显式 feishu 来源且不在待创建/同步中）才用 Lark 标志替换会话胶囊的状态点。 */
  const larkSynced = str(t.origin) === 'feishu' && t.creationPending !== true
  const readOnly = t.readOnly === true
  const remoteBlocked = localTask || readOnly
  const remoteBlockedReason = localTask
    ? '本地任务没有飞书文档/评论；链接到飞书后可用'
    : '本地模式下飞书任务只读；连接飞书后可编辑'
  const taskStatus = taskStatusOf(t)
  const suspended = taskStatus === 'suspended'
  const sessionId = str(t.sessionId)
  const sessionState = t.sessionState && typeof t.sessionState === 'object' ? t.sessionState : {}
  const sessionAlive = sessionState.phase !== 'idle' || sessionState.turn > 0
  /* 流程 2：正在等审批或回复时，即使宿主轮次还在运行，也显示等待。 */
  const waiting = sessionState.phase === 'waiting'
  const running = sessionState.phase === 'running'
  const unread = sessionAlive && taskStatus !== 'completed' && !running && !waiting && sessionState.unread === true
  const isCurrent = !!(sessionId && str(ctx.currentSessionId) && sessionId === str(ctx.currentSessionId))

  const model = {
    version: CARD_MODEL_VERSION,
    id,
    no,
    title,
    isCurrent,
    suspended,
    priority: { value: priority, empty: !priority, running, unread },
    session: sessionId
      ? {
        id: sessionId,
        /* [C1] 悬停只给 session id 认不出是哪个目录的活：把工作区路径一起带出去 */
        workspacePath: str(t.workspacePath) || str(t.workspaceTitle) || str(t.workspaceName),
        running,
        unread,
        alive: sessionAlive,
        lamp: running ? 'running' : waiting ? 'waiting' : unread ? 'unread' : sessionAlive ? 'idle' : 'dead',
        waiting,
        larkSynced,
        label: 'Session',
      }
      : null,
    badges: [],
    people: peopleGroups(t),
    /* 执行者：谁动手（人 / 某个大模型）。和 people 分开：那边是飞书成员（有真名真头像），
       这里是「类别」—— 模型画厂商图标，人是画自己的头像。 */
    executors: executorGroup(t),
    chips: [],
    docs: [],
    relations: relationSummary(t),
    actions: [],
    comments: null,
  }

  /* ---- 徽标：与面板 task-meta 的 badge 顺序一致 ---- */
  const badges = model.badges
  /* 截止（飞书原生结束时间的旧字段口径）：面板在徽标行前先放一个 .due。 */
  if (str(t.due)) model.due = '截止 ' + str(t.due)
  /* 快速新建：卡片先出现，飞书那边在后台建。这枚徽标就是「还在同步」，不是错误。 */
  if (t.creationPending === true) {
    badges.push({ key: 'syncing', label: '同步中', cls: 'badge badge-sync', title: '正在把这条任务写进飞书：编号和标题前缀稍后补上' })
  }
  if (t.creationPending !== true && str(t.creationError)) {
    badges.push({ key: 'syncError', label: '同步失败', cls: 'badge badge-warn', title: str(t.creationError) })
  }
  if (t.isNew === true) badges.push({ key: 'new', label: '新', cls: 'badge badge-new' })
  /* 「已绑定」徽标已去掉：标题行右侧的 Session 胶囊本身就表达了「绑了会话」，再来一枚是重复。 */
  if (taskStatus === 'completed') badges.push({ key: 'done', label: '已完成', cls: 'badge badge-done' })
  if (taskStatus === 'deprecated') badges.push({ key: 'deprecated', label: '已废弃', cls: 'badge badge-done' })
  if (t.reopenPending === true) {
    badges.push({
      key: 'reopen',
      label: '已重开 · 飞书待同步',
      cls: 'hint',
      title: str(t.reopenError) || '正在将原任务重开状态写回飞书',
    })
  }
  /* 画布节点不是「任务快照」：状态与关系计数由调用方按 layout 口径算好传进来。 */
  if (Array.isArray(ctx.badges)) {
    model.badges = ctx.badges.map((item) => Object.assign({ cls: 'badge' }, item))
  }

  /* [M4] 列表和画布共用飞书原生里程碑标记。 */
  if (t.isMilestone === true) model.badges.push({ key: 'milestone', label: '里程碑', cls: 'badge badge-ok' })

  /* ---- chips：顺序与面板 task-meta 一致 = 清单/触发 → 时间 → 排期 → 预期 → 归因 → 自定义字段 → 工作区 ---- */
  const chips = model.chips
  {
    const listName = str(t.listName)
    if (listName && listName !== str(ctx.sharedListName)) {
      chips.push({ key: 'list', label: listName, cls: 'chip chip-list' })
    }
    const trigger = (t.meta || {}).trigger
    if (trigger && TRIGGER_TEXT[trigger]) {
      chips.push({ key: 'trigger', label: TRIGGER_TEXT[trigger], cls: 'chip chip-trigger chip-' + trigger })
    }
  }
  const sched = taskSchedule(t)
  const nextText = scheduleNextText(sched, now)
  const startText = str(t.start)
  const endText = str(t.end)
  if (startText && !nextText) {
    chips.push({ key: 'start', label: '开始 ' + shortDayText(startText, now), cls: 'chip chip-time', title: '任务开始时间：' + startText, action: 'start' })
  }
  if (endText) {
    chips.push({ key: 'end', label: '截止 ' + shortDayText(endText, now), cls: 'chip chip-time', title: '任务截止时间：' + endText, action: 'end' })
  }
  {
    const paused = !!(sched && sched.state === 'paused')
    const short = sched ? str(sched.short).trim() : ''
    const rule = sched ? (short || str(sched.summary).trim() || '已排期') : ''
    /* 有排期：⏰ 规则；没有排期：＋ 定时（动作，不是状态）。
       两者都用「⏰ 定时」会让「没设」和「设了但没读到」长得一模一样。 */
    const label = sched ? ('⏰ ' + rule + (paused ? ' · ⏸️' : '')) : '＋ 定时'
    chips.push({
      key: 'schedule',
      label,
      cls: 'chip chip-sched' + (sched ? '' : ' chip-sched-empty') + (paused ? ' is-paused' : ''),
      title: sched ? '下次 ' + (str(sched.nextText).trim() || rule) + ' · 点击修改排期' : '给这条任务排期（到点会自动开一条会话）',
      action: 'schedule',
      disabled: !sched && !sessionId,
    })
  }
  {
    const c = t.commitment && typeof t.commitment === 'object' ? t.commitment : null
    if (!c) {
      chips.push({ key: 'eta', label: '📅 预期', cls: 'chip chip-eta chip-eta-empty', title: '设置预期完成时间（承诺什么时候交，用于算履约）', action: 'eta' })
    } else {
      const text = etaShortText(c.expectedText) || (num(c.expectedAt) ? shortDayText(new Date(num(c.expectedAt)).toISOString().slice(0, 10), now) : '')
      const label = str(c.label).trim()
      const tone = c.state === 'late' ? ' is-late' : c.state === 'soon' ? ' is-soon' : ''
      const unsynced = c.syncState === 'failed' || c.syncState === 'pending'
      const titleParts = ['预期 ' + (str(c.expectedText).trim() || text)]
      if (label) titleParts.push(label)
      if (c.firstPromiseText) titleParts.push('首次承诺 ' + c.firstPromiseText)
      if (num(c.delayCount) > 0) titleParts.push('重承诺 ' + num(c.delayCount) + ' 次')
      if (c.syncState === 'failed') titleParts.push('写回飞书失败')
      else if (c.syncState === 'pending') titleParts.push('写回飞书未完成')
      titleParts.push('点击修改预期')
      chips.push({
        key: 'eta',
        label: '📅 预期 · ' + text + (label ? ' · ' + label : ''),
        cls: 'chip chip-eta' + tone,
        title: titleParts.join(' · '),
        action: 'eta',
        parts: unsynced ? [{ text: '未同步', cls: 'chip-eta-sync' }] : [],
      })
    }
  }
  {
    const attrib = t.delayAttribution
    if (attrib && attrib.reason) {
      chips.push({
        key: 'attribution',
        /* ⏳ = 延期。不用机器人：这枚标签说的是「为什么拖了」，不是「谁判的」。 */
        label: '⏳ ' + (attrib.label || '归因'),
        cls: 'chip chip-attrib',
        title: 'AI 归因：' + attrib.reason + (attrib.evidence ? '\n依据：' + attrib.evidence : ''),
      })
    }
  }
  {
    /* 自定义字段：跳过设置里隐藏的、写回列（它们已经是 chip 了）、优先级，最多 4 个。 */
    const hidden = new Set(arr(ctx.hiddenFieldNames).concat(arr(ctx.echoFieldNames)))
    const fields = arr(t.customFields)
    const project = typeof t.project === 'string' ? t.project.trim() : str(fields.find((field) => field && field.name === '项目')?.value).trim()
    if (project && !hidden.has('项目')) {
      chips.push({ key: 'project', label: '📁 ' + project, cls: 'chip chip-field', title: '项目：' + project })
    }
    let shown = 0
    for (const field of fields) {
      if (shown >= 4) break
      const name = str(field && field.name)
      const value = field && field.value != null ? str(field.value) : ''
      if (!value || hidden.has(name)) continue
      // 项目单独用图标展示；旧项目Key只隐藏，不擅自删除远端字段。
      if (name.trim() === '项目' || /^项目\s*key$/i.test(name.trim())) continue
      /* 优先级在卡片左上角已经是实心徽标了，自定义字段里再来一枚就是重复（面板同口径）。 */
      if (name === '优先级') continue
      // ① 旧飞书快照可能仍含已移除的列，不再展示。
      if (name.trim() === '执行者') continue
      if (field.type === 'datetime' && /开始|结束/.test(name)) continue
      /* O / KR 用 emoji 代替字母前缀：🎯 目标，🔑 关键结果（取默认字段名；改过名的字段退回「名字 值」）。 */
      const okr = FIELD_EMOJI[name.trim()]
      chips.push({
        key: 'field:' + (name || shown),
        label: okr ? okr + ' ' + value : (name ? name + ' ' : '') + value,
        cls: 'chip chip-field',
        title: okr ? name.trim() + '：' + value : str(field.type),
      })
      shown += 1
    }
  }
  {
    /* 画布 / 看板卡片把「工作区」列进了 hiddenFieldNames（那里有左树表达归属，
       卡片上再挂一枚「[Demo] 后端工作区 A」只是噪音），这个 chip 也必须遵守同一开关。
       详情面板不传该字段，切换工作区的入口照旧保留。 */
    const workspaceHidden = arr(ctx.hiddenFieldNames).includes('工作区')
    const resolved = workspaceHidden ? '' : (str(t.workspaceTitle) || str(t.workspaceName))
    if (resolved) {
      const write = t.workspaceWrite && typeof t.workspaceWrite === 'object' ? t.workspaceWrite : null
      const pending = !!(write && write.pending)
      const writeError = str(write && write.error)
      chips.push({
        key: 'workspace',
        label: resolved + (pending || writeError ? ' ·' : ''),
        cls: 'chip chip-field chip-workspace',
        title: (t.workspacePath ? t.workspacePath + ' · ' : '')
          + '点击切换工作区'
          + (pending ? ' · 飞书同步中' : writeError ? ' · 飞书待同步：' + writeError : ''),
        action: 'workspace',
      })
    }
  }
  if (t.workspaceError) {
    model.workspaceError = { text: str(t.workspaceError), canRegister: t.workspaceCanRegister === true }
  }
  model.error = [
    str(t.error),
    str(t.projectSyncError) ? '项目待同步：' + str(t.projectSyncError) : '',
    str(t.prioritySyncError) ? '优先级待同步：' + str(t.prioritySyncError) : '',
    str(t.startSyncError) ? '开始时间待同步：' + str(t.startSyncError) : '',
    str(t.okrSyncError) ? 'O/KR 待同步：' + str(t.okrSyncError) : '',
    str(t.workspaceWrite && t.workspaceWrite.error) ? '工作区待同步：' + str(t.workspaceWrite.error) : '',
  ].filter(Boolean).join(' · ')

  /* ---- 文档：去重、保序 ---- */
  const seenDoc = new Set()
  for (const doc of arr(t.docs)) {
    const url = str(doc && doc.url)
    if (!url || seenDoc.has(url)) continue
    seenDoc.add(url)
    const docTitle = str(doc && doc.title)
    const tail = url.split('/').pop().slice(-6)
    model.docs.push({ url, title: docTitle, label: docTitle || '文档 · ' + tail })
  }

  /* ---- 动作：默认是面板的动作行；画布传 ctx.actions 覆盖（只留打开会话 / 聚焦）。
     缺 handler 的动作由渲染层跳过，所以画布只要不给 handler 就不会出现写操作。 ---- */
  if (Array.isArray(ctx.actions)) {
    model.actions = ctx.actions.map((action) => Object.assign({ cls: 'task-text-action' }, action))
  } else {
  const canStart = ctx.canStart !== false
  if (!sessionId && !suspended && canStart) {
    model.actions.push({ key: 'start', label: '开工', cls: 'btn btn-primary btn-sm', title: readOnly ? remoteBlockedReason : '在当前会话开工（任务绑定到这条对话）', disabled: busy || readOnly })
    model.actions.push({ key: 'bind', label: '绑定', cls: 'btn btn-ghost btn-sm', title: readOnly ? remoteBlockedReason : '把当前会话绑定到这条任务并同步名称，但不开始工作', disabled: busy || readOnly || ctx.currentSessionId === '' })
  }
  model.actions.push({ key: 'complete', label: '完成', cls: 'task-text-action', title: readOnly ? remoteBlockedReason : undefined, disabled: busy || taskStatus === 'completed' || taskStatus === 'deprecated' || readOnly })
  model.actions.push({ key: 'deprecate', label: '废弃', cls: 'task-text-action', title: taskStatus === 'deprecated' ? '任务已废弃' : '仅将任务状态改为已废弃，不解绑会话', disabled: busy || taskStatus === 'completed' || taskStatus === 'deprecated' || readOnly })
  model.actions.push({ key: 'docs', label: '文档', cls: 'task-text-action', title: remoteBlocked ? remoteBlockedReason : undefined, disabled: busy || remoteBlocked })
  model.actions.push({ key: 'sync', label: '同步', cls: 'task-text-action', title: remoteBlocked ? remoteBlockedReason : undefined, disabled: busy || remoteBlocked })
  model.actions.push({ key: 'comments', label: '评论', cls: 'task-text-action', title: remoteBlocked ? remoteBlockedReason : undefined, disabled: busy || remoteBlocked })
  /* 已完成的任务不给「挂起/恢复」（面板 suspensionControlNode 的同口径：done 且没挂起就不出）。 */
  /* 面板的顺序是「评论 → 弹性空白 → 挂起/恢复 → ···」，所以挂起也放在 end 槽。 */
  if ((!['completed', 'deprecated'].includes(taskStatus)) || suspended) model.actions.push({ key: 'suspend', label: suspended ? '恢复' : '挂起', cls: 'task-text-action', disabled: busy || taskStatus === 'deprecated', slot: 'end' })
  model.actions.push({ key: 'more', label: '···', cls: 'task-text-action', title: '更多任务操作', disabled: busy, slot: 'end' })
  }

  /* ---- 评论区：宿主给了状态才建模型（画布上不传就是 null，渲染层自然不画） ---- */
  if (ctx.comments && typeof ctx.comments === 'object') {
    model.comments = buildCommentsModel(ctx.comments, {
      done: taskStatus === 'completed',
      suspended,
      hasSession: !!sessionId,
      supported: ctx.commentsSupported !== false,
      enabled: ctx.commentsEnabled !== false,
    })
  }

  /* [01] 周期任务在首次触发前也能用一格显示下一次排期；一次性任务不画色带。 */
  const tl = sched && sched.timeline
  if (tl && Array.isArray(tl.cells) && (tl.cells.length > 1 || (sched.recurring === true && tl.cells.length === 1))) {
    const tally = tl.tally || {}
    const cells = tl.cells.map((cell) => timelineCell(cell, now))
    const firstFuture = cells.findIndex((cell) => cell.forecast)
    const historyCount = firstFuture < 0 ? cells.length : firstFuture
    const parts = []
    if (num(tally.ok)) parts.push(num(tally.ok) + ' 准点')
    if (num(tally.late)) parts.push(num(tally.late) + ' 迟到')
    if (num(tally.miss)) parts.push(num(tally.miss) + ' 漏跑')
    if (num(tally.fail)) parts.push(num(tally.fail) + ' 失败')
    if (num(tally.run)) parts.push(num(tally.run) + ' 正在跑')
    model.timeline = {
      cells,
      splitAt: firstFuture > 0 ? firstFuture : -1,
      fill: cells.length === TIMELINE_CELL_BUDGET && cells.some((cell) => cell.forecast === 'estimated'),
      summary: historyCount === 0
        ? '排期预览'
        : cells.length === 1 && cells[0].state === 'idle'
          ? (sched.deliveredAt ? '' : '尚未触发 · ') + '下次 ' + sched.nextText
          : '最近 ' + historyCount + ' 轮：' + (parts.length ? parts.join(' · ') : '没有可判定的记录'),
      covered: tl.covered !== false,
    }
  }

  return model
}

export default buildTaskCardModel
