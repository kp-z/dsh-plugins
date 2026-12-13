/**
 * 洞察页的纯函数层：`buildInsight(snapshot)`。
 *
 * 纯函数、零副作用（不读 store、不碰 DOM、不联网），所以能离线单测。
 * 输入就是宿主快照里的那份数据（见 index.js 的 overview 组装）：
 *   tasks:     { id, no, title, done, project, workspaceKey, workspaceTitle, blocked, ready,
 *                started, suspended, sessionId, running, sessionTurn,
 *                predecessors[], successors[], sourceTasks[], derivedTasks[], blockedBy[] }
 *   relations: { from, to, kind: 'depends_on' | 'derived_from' }
 *   workspaces:{ key, title }[]
 *
 * 口径（和宿主 index.js 保持一致，别自己发明）：
 * - `blocked` = 有未完成前置；`ready` 是宿主字段，但**已完成的任务**也会是 ready=true，
 *   所以状态分布要自己算互斥桶：完成 → 阻塞 → 挂起 → 就绪。
 * - `running` 是「这条会话此刻真的在跑」（宿主内存态），`sessionTurn` 是跑到第几轮。
 * - 任务级时间戳由宿主投影（毫秒）：`createdAt` / `startedAt` / `completedAt` / `suspendedAt`，
 *   取不到就是 0。0 一律视为「没有时间」，排序时排最后，不拿编号冒充时间。
 */

import { projectNameOf, taskStatusOf } from '../overview/model.js'

const DECO = [0, 1, 2, 3, 4, 5]

const isObj = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const arr = (value) => (Array.isArray(value) ? value : [])
const str = (value) => (typeof value === 'string' ? value : (value == null ? '' : String(value)))
const num = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : (fallback == null ? 0 : fallback)
}
export const TONES = ['done', 'blocked', 'suspended', 'ready']

/** 状态桶（互斥）：一个任务恰好落一个桶。 */
export function bucketOf(task) {
  const t = isObj(task) ? task : {}
  const status = taskStatusOf(t)
  if (status === 'completed') return 'done'
  const blockers = arr(t.blockedBy)
  if (blockers.length > 0 || t.blocked === true) return 'blocked'
  if (status === 'suspended') return 'suspended'
  return 'ready'
}

/**
 * 整数百分比，和**恰好** 100（总量为 0 时全 0）。
 * 用最大余数法分配，避免 33+33+33=99 这种。
 */
export function sharePct(values) {
  const list = arr(values).map((value) => Math.max(0, num(value, 0)))
  const total = list.reduce((sum, value) => sum + value, 0)
  if (!total) return list.map(() => 0)
  const raw = list.map((value) => (value / total) * 100)
  const out = raw.map((value) => Math.floor(value))
  let rest = 100 - out.reduce((sum, value) => sum + value, 0)
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value), positive: list[index] > 0 }))
    .filter((row) => row.positive)
    .sort((a, b) => (b.frac - a.frac) || (a.index - b.index))
  for (let i = 0; i < order.length && rest > 0; i += 1) {
    out[order[i].index] += 1
    rest -= 1
  }
  return out
}

/** 相对时间：刚刚 / 3 分钟前 / 2 小时前 / 3 天前。 */
export function formatAgo(ms) {
  const value = num(ms, 0)
  if (value <= 0) return '刚刚'
  const sec = Math.floor(value / 1000)
  if (sec < 60) return '刚刚'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const day = Math.floor(hour / 24)
  if (day < 30) return `${day} 天前`
  return `${Math.floor(day / 30)} 个月前`
}

/** 本地日历日 0 点（今日完成的口径边界，跟运行页同一套）。 */
export function startOfDay(nowMs) {
  const d = new Date(num(nowMs, Date.now()))
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 依赖链最长深度（沿 depends_on 的 from → to 走，带环保护）。 */
export function longestDepChain(relations) {
  const next = new Map()
  const nodes = new Set()
  arr(relations).forEach((edge) => {
    if (!isObj(edge) || edge.kind !== 'depends_on') return
    const from = str(edge.from)
    const to = str(edge.to)
    if (!from || !to || from === to) return
    nodes.add(from)
    nodes.add(to)
    if (!next.has(from)) next.set(from, [])
    next.get(from).push(to)
  })
  const memo = new Map()
  const walk = (id, seen) => {
    if (memo.has(id)) return memo.get(id)
    if (seen.has(id)) return 1
    seen.add(id)
    let best = 1
    for (const to of next.get(id) || []) best = Math.max(best, 1 + walk(to, seen))
    seen.delete(id)
    memo.set(id, best)
    return best
  }
  let max = 0
  nodes.forEach((id) => { max = Math.max(max, walk(id, new Set())) })
  return max
}

function kpiOf(id, label, value, total, tone, suffix) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, value / total)) : 0
  return {
    id,
    label,
    value: Math.round(value),
    total: Math.round(total),
    ratio,
    pct: Math.round(ratio * 100),
    tone,
    text: suffix ? `${Math.round(value)}${suffix}` : String(Math.round(value)),
  }
}

/**
 * 主入口。坏数据一律降级成「空」，不抛（面板崩了比少两块图更糟）。
 * 返回：
 *   empty      是否没有任何任务
 *   totals     { tasks, done, open, blocked, suspended, ready, running }
 *   kpis       6 个气泡指标卡（总数 / 完成率 / 阻塞 / 就绪 / 挂起 / 今日完成）
 *   statusMix  互斥四桶 + 百分比（和恰好 100）
 *   workspaces 按任务数倒序，Top 8 + 「其他」
 *   relations  { dependencyEdges, provenanceEdges, ghosts, maxChain }
 *   blockers   阻塞榜 Top 5（标题 + 等谁）
 *   recent     { done, started, suspended } 各 Top 5（按编号倒序，无时间戳）
 */
export function buildInsight(snapshot) {
  const snap = isObj(snapshot) ? snapshot : {}
  const tasks = arr(snap.tasks).filter((task) => isObj(task) && str(task.id) && taskStatusOf(task) !== 'deprecated')
  const relations = arr(snap.relations).filter((edge) => isObj(edge) && str(edge.from) && str(edge.to))
  const workspaces = arr(snap.workspaces).filter(isObj)

  const ids = new Set(tasks.map((task) => str(task.id)))
  const buckets = { done: 0, blocked: 0, suspended: 0, ready: 0 }
  let running = 0
  tasks.forEach((task) => {
    buckets[bucketOf(task)] += 1
    if (task.running === true) running += 1
  })
  const total = tasks.length
  const done = buckets.done
  const open = total - done

  const statusLabels = { done: '已完成', blocked: '阻塞', suspended: '挂起', ready: '就绪' }
  const statusTones = { done: 'ok', blocked: 'danger', suspended: 'warn', ready: 'idle' }
  const mixValues = TONES.map((key) => buckets[key])
  const pcts = sharePct(mixValues)
  const statusMix = TONES.map((key, index) => ({
    key,
    label: statusLabels[key],
    tone: statusTones[key],
    count: buckets[key],
    pct: pcts[index],
    ratio: total > 0 ? buckets[key] / total : 0,
  }))

  /* 今日完成：completedAt 落在今天 0 点之后；一个时间都没有时退化为「累计已完成」 */
  const nowMs = num(snap.now, 0)
  const todayStart = nowMs > 0 ? startOfDay(nowMs) : 0
  const doneTasks = tasks.filter((task) => taskStatusOf(task) === 'completed')
  const completedTimes = doneTasks.map((task) => num(task.completedAt, 0)).filter((at) => at > 0)
  const hasCompletionTime = completedTimes.length > 0
  const doneToday = hasCompletionTime && todayStart > 0
    ? completedTimes.filter((at) => at >= todayStart).length
    : (hasCompletionTime ? 0 : done)

  const kpis = [
    kpiOf('total', '任务总数', total, Math.max(total, 1), 'brand'),
    kpiOf('done', '完成率', done, Math.max(total, 1), 'ok', ''),
    kpiOf('blocked', '阻塞中', buckets.blocked, Math.max(total, 1), 'danger'),
    kpiOf('ready', '就绪', buckets.ready, Math.max(total, 1), 'idle'),
    kpiOf('suspended', '挂起', buckets.suspended, Math.max(total, 1), 'warn'),
    kpiOf('todayDone', hasCompletionTime ? '今日完成' : '已完成', doneToday, Math.max(total, 1), 'ok'),
  ]
  /* 每张卡的一句话口径（组件直接显示，不再各自算） */
  kpis[1].note = `${done}/${total} 已完成`
  kpis[2].note = buckets.blocked ? '在等前置任务' : '没有被阻塞的任务'
  kpis[3].note = `${buckets.ready} 个可以开工`
  kpis[4].note = buckets.suspended ? '需要人看一眼' : '没有挂起的任务'
  kpis[5].note = hasCompletionTime ? '按完成时间统计' : '快照无完成时间，暂为累计'
  /* 「完成率」卡显示百分比，其余显示条数（text 是卡片上的主数字） */
  kpis[1].text = `${kpis[1].pct}%`
  kpis[1].value = kpis[1].pct
  kpis[1].total = 100

  /* ---- 项目分布：按任务数倒序，Top 8 + 其他 ---- */
  const byProject = new Map()
  tasks.forEach((task) => {
    const key = projectNameOf(task)
    const label = key || '未归属项目'
    let row = byProject.get(key)
    if (!row) {
      row = { key, label, total: 0, done: 0, blocked: 0, running: 0 }
      byProject.set(key, row)
    }
    row.total += 1
    if (taskStatusOf(task) === 'completed') row.done += 1
    if (bucketOf(task) === 'blocked') row.blocked += 1
    if (task.running === true) row.running += 1
  })
  const allProjects = Array.from(byProject.values())
    .sort((a, b) => (b.total - a.total) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
  const projectCount = allProjects.filter((row) => row.key).length
  kpis[0].note = `${projectCount} 个项目 · ${running} 个会话在跑`
  const topN = 8
  const head = allProjects.slice(0, topN).map((row, index) => ({
    key: row.key,
    label: row.label,
    total: row.total,
    done: row.done,
    blocked: row.blocked,
    running: row.running,
    ratio: row.total > 0 ? row.done / row.total : 0,
    pct: row.total > 0 ? Math.round((row.done / row.total) * 100) : 0,
    deco: DECO[index % DECO.length],
  }))
  const tail = allProjects.slice(topN)
  const projectRows = tail.length
    ? head.concat([{
      key: '__other__',
      label: tail.some((row) => !row.key) ? '其他项目及未归属任务' : `其他 ${tail.length} 个项目`,
      total: tail.reduce((sum, row) => sum + row.total, 0),
      done: tail.reduce((sum, row) => sum + row.done, 0),
      blocked: tail.reduce((sum, row) => sum + row.blocked, 0),
      running: tail.reduce((sum, row) => sum + row.running, 0),
      ratio: 0,
      pct: 0,
      deco: DECO[topN % DECO.length],
      other: true,
    }])
    : head
  projectRows.forEach((row) => {
    if (row.other) {
      row.ratio = row.total > 0 ? row.done / row.total : 0
      row.pct = Math.round(row.ratio * 100)
    }
    row.share = total > 0 ? row.total / total : 0
    row.sharePct = Math.round(row.share * 100)
  })

  /* ---- 关系概览 ---- */
  const dependencyEdges = relations.filter((edge) => edge.kind === 'depends_on').length
  const provenanceEdges = relations.filter((edge) => edge.kind === 'derived_from').length
  const ghosts = relations.filter((edge) => !ids.has(str(edge.from)) || !ids.has(str(edge.to))).length
  const maxChain = longestDepChain(relations)
  const relationsView = {
    dependencyEdges,
    provenanceEdges,
    ghosts,
    maxChain,
    total: dependencyEdges + provenanceEdges,
    ghostPct: relations.length ? Math.round((ghosts / relations.length) * 100) : 0,
    rows: [
      { key: 'dep', label: '依赖边', value: dependencyEdges, tone: 'brand', hint: '前置 → 后置' },
      { key: 'prov', label: '来源边', value: provenanceEdges, tone: 'idle', hint: '任务 → 派生任务' },
      { key: 'ghost', label: '未同步端点', value: ghosts, tone: ghosts ? 'warn' : 'ok', hint: '关系里有、任务表里没有' },
      { key: 'chain', label: '最长依赖链', value: maxChain, tone: 'ok', hint: '一条链上最多经过几个任务' },
    ],
  }

  /* ---- 阻塞榜 Top 5 ---- */
  const blockerTitle = new Map(tasks.map((task) => [str(task.id), str(task.title) || str(task.id)]))
  const blockers = tasks
    .filter((task) => bucketOf(task) === 'blocked')
    .map((task) => {
      const waiting = arr(task.blockedBy).map((item) => {
        const ref = isObj(item) ? item : {}
        const id = str(ref.id)
        return {
          id,
          title: str(ref.title) || blockerTitle.get(id) || id || '未知任务',
          no: num(ref.no, 0),
        }
      })
      return {
        id: str(task.id),
        no: num(task.no, 0),
        title: str(task.title) || str(task.id),
        workspaceTitle: str(task.workspaceTitle),
        waiting,
        waitingText: waiting.length ? waiting.map((row) => row.title).join('、') : '未知原因',
        count: waiting.length,
      }
    })
    .sort((a, b) => (b.count - a.count) || (a.no - b.no) || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map((row, index) => ({ ...row, rank: index + 1 }))

  /* ---- 最近动态：真时间戳倒序（0 视为没时间，排最后），没有时间戳的退化为编号倒序 ---- */
  const byNoDesc = (a, b) => (num(b.no, 0) - num(a.no, 0)) || str(a.id).localeCompare(str(b.id))
  const byTimeDesc = (field) => (a, b) => {
    const ta = num(a[field], 0)
    const tb = num(b[field], 0)
    if (ta !== tb) return tb - ta
    return byNoDesc(a, b)
  }
  const clock = num(snap.now, 0)
  const brief = (task, field) => {
    const at = num(task[field], 0)
    return {
      id: str(task.id),
      no: num(task.no, 0),
      title: str(task.title) || str(task.id),
      workspaceTitle: str(task.workspaceTitle),
      running: task.running === true,
      turn: num(task.sessionTurn, 0),
      at,
      atText: at > 0 && clock > 0 ? formatAgo(clock - at) : '',
    }
  }
  const recent = {
    orderBy: '完成 / 开始 / 挂起时间倒序',
    /* 没有时间戳的照样列出来（排最后），面板会显示「时间未记录」 */
    done: tasks.filter((task) => taskStatusOf(task) === 'completed').sort(byTimeDesc('completedAt')).slice(0, 5).map((task) => brief(task, 'completedAt')),
    started: tasks.filter((task) => task.started === true && taskStatusOf(task) !== 'completed').sort(byTimeDesc('startedAt')).slice(0, 5).map((task) => brief(task, 'startedAt')),
    suspended: tasks.filter((task) => taskStatusOf(task) === 'suspended').sort(byTimeDesc('suspendedAt')).slice(0, 5).map((task) => brief(task, 'suspendedAt')),
  }

  return {
    empty: total === 0,
    totals: { tasks: total, done, open, blocked: buckets.blocked, suspended: buckets.suspended, ready: buckets.ready, running, projects: projectCount },
    kpis,
    statusMix,
    workspaces: projectRows,
    projectCount,
    relations: relationsView,
    blockers,
    recent,
    todayDone: doneToday,
    hasCompletionTime,
    /* 统计面板之外的口径：运行中的任务（洞察页只做计数，运行页才是主战场） */
    runningTasks: tasks.filter((task) => task.running === true).slice(0, 5).map(brief),
    workspaceRows: workspaces.length,
  }
}

/**
 * 「活跃日历」（GitHub 贡献图）：把宿主给的扁平日期序列排成「周列 × 7 行」。
 *
 * 布局规则（和 GitHub 一致）：
 *   - 一列 = 一周，周一在上、周日在下；
 *   - 第一天不是周一时，首列前面留空格（不让整个日历错位）；
 *   - 月份标签放在「该月第一次出现」的那一列上方（不重复标）；
 *   - 颜色档位 0~4 按当天事件数相对**最大值**分档；0 是空格子。
 *
 * 纯函数：不读 DOM、不联网，能离线单测。
 */
export function buildCalendar(payload, now) {
  const rows = arr(payload && payload.days).filter((row) => isObj(row) && str(row.day))
  if (!rows.length) return { weeks: [], months: [], max: 0, total: 0, empty: true }
  const max = Math.max(1, num(payload && payload.max, 0) || rows.reduce((top, row) => Math.max(top, num(row.total, 0)), 0))
  const cells = rows.map((row) => {
    const day = str(row.day)
    /* 只用来算星期几：加 T00:00:00 走本地时区，和宿主 dayKey 的口径一致 */
    const at = new Date(day + 'T00:00:00')
    const dow = Number.isNaN(at.getTime()) ? 0 : (at.getDay() + 6) % 7
    const total = num(row.total, 0)
    return {
      day,
      dow,
      total,
      done: num(row.done, 0),
      created: num(row.created, 0),
      started: num(row.started, 0),
      level: total <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((total / max) * 4))),
    }
  })
  const weeks = []
  let current = null
  cells.forEach((cell) => {
    if (!current || cell.dow === 0) {
      current = { key: 'w' + cell.day, cells: new Array(7).fill(null) }
      weeks.push(current)
    }
    current.cells[cell.dow] = cell
  })
  /* 月份标签：某列里第一个真实日期换月了就打一个（最多 12 个，够半年） */
  const months = []
  let lastMonth = ''
  weeks.forEach((week, column) => {
    const first = week.cells.find((cell) => cell)
    if (!first) return
    const month = first.day.slice(0, 7)
    if (month === lastMonth) return
    lastMonth = month
    months.push({ key: month, column, label: month.slice(5).replace(/^0/, '') + ' 月' })
  })
  return {
    weeks,
    months,
    max,
    total: cells.reduce((sum, cell) => sum + cell.total, 0),
    activeDays: cells.filter((cell) => cell.total > 0).length,
    empty: false,
  }
}

/**
 * 从快照任务列表直接算「活跃日历」（不需要宿主新开路由）。
 *
 * 口径：某天的 total = 当天 新建 + 开工 + 完成 的事件数（同一条任务可能进两格）。
 * 时间戳用任务自己的 createdAt / startedAt / completedAt —— 和洞察页其它面板同源，
 * 所以老宿主也能立刻有数据，不用等新接口。
 */
export function calendarFromTasks(tasks, now, days = 182) {
  const span = Math.max(7, Math.min(371, Number(days) || 182))
  const at = num(now, Date.now())
  const today = startOfDay(at)
  const DAY = 86_400_000
  const rows = []
  let max = 0
  for (let i = span - 1; i >= 0; i -= 1) {
    const from = today - i * DAY
    const to = from + DAY
    const inRange = (value) => {
      const time = num(value, 0)
      return time >= from && time < to
    }
    const created = arr(tasks).filter((task) => isObj(task) && inRange(task.createdAt)).length
    const started = arr(tasks).filter((task) => isObj(task) && inRange(task.startedAt)).length
    const done = arr(tasks).filter((task) => isObj(task) && inRange(task.completedAt)).length
    const total = created + started + done
    if (total > max) max = total
    const date = new Date(from)
    const day = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
    rows.push({ day, created, started, done, total })
  }
  return buildCalendar({ days: rows, max }, at)
}

/**
 * 「AI 提示」：从日历和任务里算出来的几句结论。
 *
 * 为什么不让模型现编：面板里的数字必须可核对（仓库红线：数字不让模型编）。
 * 这里只有 3 条硬规则 —— 周对比 / 最忙的一天 / 连续活跃（或最近一次动静）/ 完成最多的项目，
 * 全部从 snapshot 的时间戳直接算，没有网络、没有概率。
 */
export function calendarHints(tasks, now, calendar) {
  const at = num(now, Date.now())
  const DAY = 86_400_000
  const today = startOfDay(at)
  const rows = arr(tasks).filter((task) => isObj(task))
  const doneAt = (task) => num(task.completedAt, 0)
  const hints = []

  /* 1) 本周 vs 上周（按完成时间；本周含今天） */
  const thisWeek = rows.filter((task) => {
    const done = doneAt(task)
    return done >= today - 6 * DAY && done < today + DAY
  }).length
  const lastWeek = rows.filter((task) => {
    const done = doneAt(task)
    return done >= today - 13 * DAY && done < today - 6 * DAY
  }).length
  if (thisWeek || lastWeek) {
    if (lastWeek > 0) {
      const pct = Math.round(((thisWeek - lastWeek) / lastWeek) * 100)
      hints.push({ key: 'week', text: '本周完成 ' + thisWeek + ' 件，上周 ' + lastWeek + ' 件（' + (pct >= 0 ? '+' : '') + pct + '%）' })
    } else {
      hints.push({ key: 'week', text: '本周完成 ' + thisWeek + ' 件，上周没有完成记录' })
    }
  }

  /* 2) 最忙的一天（用日历已经分好桶的格子，口径和热力图一致） */
  const cells = calendar && arr(calendar.weeks).length
    ? calendar.weeks.flatMap((week) => arr(week.cells)).filter(Boolean)
    : []
  const busiest = cells.reduce((top, cell) => (cell.total > (top ? top.total : 0) ? cell : top), null)
  if (busiest && busiest.total > 0) hints.push({ key: 'busiest', text: '最忙 ' + busiest.day.slice(5) + '：' + busiest.total + ' 个事件' })

  /* 3) 连续活跃天数；今天还没动静就退成「最近一次」 */
  let streak = 0
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    if (cells[i].total > 0) streak += 1
    else break
  }
  if (streak >= 2) hints.push({ key: 'streak', text: '连续 ' + streak + ' 天有动静' })
  else {
    const last = [...cells].reverse().find((cell) => cell.total > 0)
    if (last) hints.push({ key: 'last', text: '最近一次动静：' + last.day.slice(5) })
  }

  /* 4) 近 28 天完成最多的项目 */
  const since = today - 27 * DAY
  const byProject = new Map()
  rows.forEach((task) => {
    const done = doneAt(task)
    if (done < since || done >= today + DAY) return
    const name = projectNameOf(task)
    if (name) byProject.set(name, (byProject.get(name) || 0) + 1)
  })
  const top = [...byProject.entries()].sort((a, b) => b[1] - a[1])[0]
  if (top) hints.push({ key: 'workspace', text: '完成最多：' + top[0] + '（' + top[1] + ' 件）' })

  return hints.slice(0, 3)
}

export default buildInsight

/* ==========================================================================================
 * 历史指标（宿主 /api/insight/stats）——同样是零 IO 纯函数，组件只负责取数与渲染。
 * 降级口径：任何一段缺字段/形状怪，对应的 builder 都返回「hasData:false + 人话空文案」，
 * 绝不返回 NaN / 0% 假装有数据。
 * ========================================================================================== */

/** 数字安全转换：非有限值一律 null（用来区分「0」和「没有数据」）。 */
function finiteOrNull(value) {
  /* 注意：Number(null) === 0，所以「缺值」必须显式排除，否则 — 会变成 0 天 */
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 天数的中文人话：5.63 → 5.6 天；0.4 → 0.4 天。 */
export function formatDays(value) {
  const n = finiteOrNull(value)
  if (n === null) return '—'
  if (Math.abs(n) >= 10) return `${Math.round(n)} 天`
  return `${Math.round(n * 10) / 10} 天`
}

/** 毫秒 → 「早/晚 X 天」人话（负数是提前完成）。 */
export function formatSlack(ms) {
  const n = finiteOrNull(ms)
  if (n === null) return ''
  const days = n / 86400000
  if (Math.abs(days) < 0.05) return '正好卡在承诺时间'
  const text = formatDays(Math.abs(n) / 86400000)
  return days > 0 ? `平均比承诺晚 ${text}` : `平均比承诺早 ${text}`
}

export const TREND_BOX = { width: 320, height: 128, top: 8, bottom: 20, left: 2, right: 2 }

/**
 * 吞吐趋势：近 N 天 done / created 双色柱 + active 折线（手绘 SVG 几何也在这里算，组件不碰数学）。
 * 返回 `{ hasData, days, width, height, max, bars:{done,created}, line, ticks, totals, peak, emptyText }`。
 */
export function buildTrend(stats) {
  const src = isObj(stats) ? stats : {}
  const raw = arr(src.series).filter(isObj)
  const box = TREND_BOX
  const days = raw.length
  const rows = raw.map((row, index) => {
    const day = str(row.day)
    return {
      index,
      day,
      label: day.length >= 10 ? day.slice(5) : day,
      done: Math.max(0, num(row.done, 0)),
      created: Math.max(0, num(row.created, 0)),
      started: Math.max(0, num(row.started, 0)),
      active: Math.max(0, num(row.active, 0)),
      wip: Math.max(0, num(row.wip, 0)),
      cycleMedianDays: finiteOrNull(row.cycleMedianDays),
    }
  })
  const totals = rows.reduce((acc, row) => ({
    done: acc.done + row.done,
    created: acc.created + row.created,
    active: acc.active + row.active,
  }), { done: 0, created: 0, active: 0 })
  const maxValue = Math.max(1, ...rows.map((row) => Math.max(row.done, row.created, row.active)))
  const innerW = box.width - box.left - box.right
  const innerH = box.height - box.top - box.bottom
  const slot = days > 0 ? innerW / days : innerW
  const barW = Math.max(2, Math.min(10, slot * 0.3))
  const yOf = (value) => box.top + innerH - (Math.max(0, value) / maxValue) * innerH
  const bars = { done: [], created: [] }
  const points = []
  rows.forEach((row) => {
    const x0 = box.left + row.index * slot
    bars.done.push({ key: `d:${row.day}`, day: row.day, value: row.done, x: x0 + slot * 0.16, y: yOf(row.done), w: barW, h: Math.max(0, box.top + innerH - yOf(row.done)) })
    bars.created.push({ key: `c:${row.day}`, day: row.day, value: row.created, x: x0 + slot * 0.52, y: yOf(row.created), w: barW, h: Math.max(0, box.top + innerH - yOf(row.created)) })
    points.push({ x: x0 + slot / 2, y: yOf(row.active), value: row.active, day: row.day })
  })
  const path = points.length
    ? points.map((point, index) => `${index === 0 ? 'M' : 'L'}${Math.round(point.x * 100) / 100} ${Math.round(point.y * 100) / 100}`).join(' ')
    : ''
  const ticks = days > 0
    ? [0, Math.floor((days - 1) / 2), days - 1]
      .filter((index, position, list) => list.indexOf(index) === position)
      .map((index) => ({ key: `t:${index}`, x: box.left + index * slot + slot / 2, label: rows[index].label }))
    : []
  const peak = rows.reduce((best, row) => (row.done > best.done ? { day: row.day, done: row.done } : best), { day: '', done: 0 })
  return {
    hasData: days > 0,
    days,
    width: box.width,
    height: box.height,
    max: maxValue,
    rows,
    bars,
    line: { points, path, latest: points.length ? points[points.length - 1].value : 0 },
    ticks,
    totals,
    peak,
    baseline: box.top + innerH,
    emptyText: days > 0 ? '' : '还没有历史记录（宿主每天记一条）',
  }
}

/**
 * 履约：准时率大数字 + 逾期 + 追踪中 + 「平均比承诺早/晚 X 天」。
 * 0 样本时 `onTimeRate` 返回 null（面板显示「还没有已完成的承诺」，不显示 0%）。
 */
export function buildFulfillment(stats, now) {
  const src = isObj(stats) ? stats : {}
  const f = isObj(src.fulfillment) ? src.fulfillment : {}
  const tracked = Math.max(0, num(f.tracked, 0))
  const completed = Math.max(0, num(f.completed, 0))
  const pending = Math.max(0, num(f.pending, 0))
  const overdue = Math.max(0, num(f.overdue, 0))
  const lateCount = Math.max(0, num(f.lateCount, 0))
  const rateRaw = finiteOrNull(f.onTimeRate)
  const rate = completed > 0 ? Math.max(0, Math.min(1, rateRaw === null ? 0 : rateRaw)) : null
  const slackMs = finiteOrNull(f.avgSlackMs)
  const slackText = completed > 0 ? formatSlack(slackMs) : ''
  const circ = 2 * Math.PI * 26
  return {
    hasData: tracked > 0,
    tracked,
    completed,
    pending,
    overdue,
    lateCount,
    onTimeRate: rate,
    onTimePct: rate === null ? null : Math.round(rate * 100),
    onTimeText: rate === null ? '—' : `${Math.round(rate * 100)}%`,
    slackMs,
    slackDays: slackMs === null ? null : Math.round((slackMs / 86400000) * 10) / 10,
    slackText: slackText || (completed === 0 ? '还没有已完成的承诺' : '缺少完成时间'),
    ring: { circ: Math.round(circ * 100) / 100, dash: Math.round(circ * (rate === null ? 0 : rate) * 100) / 100 },
    rows: [
      { key: 'tracked', label: '追踪中', value: tracked, text: String(tracked), tone: 'brand', hint: '有预期完成时间的任务' },
      { key: 'completed', label: '已完成', value: completed, text: String(completed), tone: 'ok', hint: '近 28 天完成' },
      { key: 'overdue', label: '逾期', value: overdue, text: String(overdue), tone: overdue > 0 ? 'danger' : 'ok', hint: '过了承诺时间还没完成' },
      { key: 'late', label: '延期记录', value: lateCount, text: String(lateCount), tone: lateCount > 0 ? 'warn' : 'ok', hint: '写过原因的延期次数' },
    ],
    emptyText: tracked > 0 ? '' : '还没有设过「预期完成时间」的任务',
  }
}

/**
 * 延期原因：`delayBuckets` → 横向条（label + 次数 + 平均天数 + 涉及任务）。
 * `days` 是这些记录的总天数，面板显示的是**平均**（totalDays / count），另附总数。
 */
export function buildDelayReasons(stats) {
  const src = isObj(stats) ? stats : {}
  const raw = arr(src.delayBuckets).filter(isObj)
  const rows = raw
    .map((row, index) => {
      const count = Math.max(0, num(row.count, 0))
      const totalDays = Math.max(0, num(row.days, 0))
      return {
        key: str(row.bucket) || `bucket-${index}`,
        label: str(row.label) || str(row.bucket) || '未分类',
        count,
        totalDays: Math.round(totalDays * 10) / 10,
        avgDays: count > 0 ? Math.round((totalDays / count) * 10) / 10 : null,
        avgDaysText: count > 0 ? formatDays(totalDays / count) : '—',
        tasks: arr(row.tasks).filter(isObj).slice(0, 5).map((task) => ({ id: str(task.id), no: num(task.no, 0), title: str(task.title) || str(task.id) })),
        ai: Math.max(0, num(row.ai, 0)),
        samples: arr(row.samples).map((sample) => str(sample)).filter(Boolean).slice(0, 2),
      }
    })
    .filter((row) => row.count > 0)
    .sort((a, b) => (b.count - a.count) || (b.totalDays - a.totalDays) || a.key.localeCompare(b.key))
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  const max = rows.reduce((best, row) => Math.max(best, row.count), 0)
  return {
    hasData: rows.length > 0,
    rows: rows.map((row) => ({ ...row, ratio: max > 0 ? row.count / max : 0, pct: total > 0 ? Math.round((row.count / total) * 100) : 0 })),
    total,
    max,
    emptyText: rows.length ? '' : '还没有延期记录（延期时写一句原因就会出现在这里）',
  }
}

/**
 * 质量 / 周期：提前 / 准时 / 延迟三档 + 周期中位数 / P85。
 * 百分比用最大余数法保证和恰好 100；0 样本时三档都是 null（面板显示「样本不足」）。
 */
export function buildQuality(stats) {
  const src = isObj(stats) ? stats : {}
  const q = isObj(src.quality) ? src.quality : {}
  const completed = Math.max(0, num(q.completed, 0))
  const early = Math.max(0, num(q.early, 0))
  const onTime = Math.max(0, num(q.onTime, 0))
  const late = Math.max(0, num(q.late, 0))
  const samples = Math.max(0, num(q.cycleSamples, 0))
  const sum = early + onTime + late
  const pcts = sum > 0 ? sharePct([early, onTime, late]) : [0, 0, 0]
  const median = finiteOrNull(q.cycleMedianDays)
  const p85 = finiteOrNull(q.cycleP85Days)
  return {
    hasData: completed > 0 || sum > 0,
    completed,
    samples,
    segments: [
      { key: 'early', label: '提前', count: early, pct: pcts[0], tone: 'ok' },
      { key: 'onTime', label: '准时', count: onTime, pct: pcts[1], tone: 'brand' },
      { key: 'late', label: '延迟', count: late, pct: pcts[2], tone: 'danger' },
    ],
    cycleMedianDays: median,
    cycleP85Days: p85,
    cycleMedianText: median === null ? '—' : formatDays(median),
    cycleP85Text: p85 === null ? '—' : formatDays(p85),
    samplesText: samples > 0 ? `${samples} 个样本` : '样本不足',
    emptyText: completed > 0 || sum > 0 || samples > 0 ? '' : '还没有完成的样本（需要开始时间 + 完成时间）',
  }
}

/**
 * 把接口回包整成一个面板可直接用的结构（也是降级判定的唯一入口）：
 *   { ok:true, trend, fulfillment, delay, quality, hasAnything, lastRecordAt }
 *   { ok:false, reason:'unsupported'|'empty'|'bad-shape'|'failed' }
 * 组件不猜形状：这里说 ok 才渲染新面板，否则只保留快照口径的六个面板。
 */
export function buildHistory(payload, now) {
  if (!isObj(payload)) return { ok: false, reason: 'bad-shape' }
  if (payload.ok === false) return { ok: false, reason: 'failed' }
  const stats = isObj(payload.stats) ? payload.stats : (isObj(payload) && (Array.isArray(payload.series) || isObj(payload.fulfillment) || isObj(payload.quality)) ? payload : null)
  if (!stats) return { ok: false, reason: 'bad-shape' }
  const trend = buildTrend(stats)
  const fulfillment = buildFulfillment(stats, now)
  const delay = buildDelayReasons(stats)
  const quality = buildQuality(stats)
  const hasAnything = trend.hasData || fulfillment.hasData || delay.hasData || quality.hasData
  if (!hasAnything) return { ok: false, reason: 'empty' }
  return {
    ok: true,
    trend,
    fulfillment,
    delay,
    quality,
    hasAnything,
    lastRecordAt: Math.max(0, num(stats.lastRecordAt, 0)),
    file: str(stats.file),
  }
}
