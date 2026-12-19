/**
 * 看板筛选 —— **只有一套词表**：筛选条件的键 = 任务自己的字段名，值 = 该字段的真实取值。
 *
 * 为什么会重做：旧模型自己造了 open / blocked / suspended / done 四个布尔 + days 一个档位，
 * 与任务的字段（done / priority / expectedAt / objective …）是两套词，于是每加一个维度都要
 * 回答「对应哪个字段、默认值、四个视图里有几套口径、存储怎么迁移」四个问题。
 * 现在这四个问题一起消失：映射是恒等、默认只有一份、四个视图共用同一份条件、迁移只是换字段名。
 *
 * 唯一的特例是时间字段：时间本质是区间，取值只能是时间桶（近一周 / 近一月 / 全部 / 已过期）。
 * 除此外没有一个筛选专用词。
 */

import { taskStatusOf } from '../overview/model.js'

export const FILTER_VERSION = 2
export const FILTER_STORAGE_KEY = 'dsh-cove-task:filters:v2'
const LEGACY_STORAGE_KEY = 'dsh-cove-task:filters:v1'

/** 任务字段为空也是真实取值：它是「未标优先级 / 未归 O」这一档，不能筛不到。 */
export const EMPTY_VALUE = '(空)'

export const TIME_BUCKETS = [
  { value: '7d', label: '近一周', days: 7 },
  { value: '30d', label: '近一月', days: 30 },
  { value: 'expired', label: '已过期', days: 0 },
  /* 时间字段没值也是一档：新任务常常还没设预期，不能因为没日期就被藏起来。 */
  { value: '(空)', label: '(空)', days: 0 },
  { value: 'all', label: '全部', days: 0 },
]

/**
 * 默认条件：未完成 + 预期完成在近一周内（含已逾期、含还没设预期）。
 *
 * 为什么要把「已逾期」也算进来：本周在办的工作里，逾期的那几条恰恰最该被看见；
 * 只留「近一周」会把它们藏掉，看板一打开就缺东西。
 * 改默认只改这一处——四个视图读到的是同一份。
 */
export const DEFAULT_FILTERS = { status: ['todo', 'suspended'], expectedAt: ['expired', '7d', '(空)'] }

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value))

/** 可筛字段 = 任务对象上真实存在的字段。顺序即面板顺序。 */
export const FILTER_FIELDS = [
  {
    field: 'status', label: '状态',
    /* 挂起是任务自己的状态位（suspension.active），本来就在数据里，不该漏出筛选。 */
    read: (task) => {
      const status = taskStatusOf(task)
      if (status === 'completed') return 'done'
      if (status === 'suspended') return 'suspended'
      if (status === 'deprecated') return 'deprecated'
      return 'todo'
    },
    labels: { todo: '未完成', suspended: '已挂起', done: '已完成', deprecated: '已废弃' },
    fixed: ['todo', 'suspended', 'done', 'deprecated'],
  },
  { field: 'priority', label: '优先级', read: (task) => text(task.priority) },
  /* Objective 不放「(空)」这一档：不选就是全部，空值不该变成一个可点的筛选项。 */
  { field: 'objective', label: 'Objective', read: (task) => text(task.objective), hideEmpty: true },
  { field: 'expectedAt', label: '预期完成', time: true },
  { field: 'completedAt', label: '完成时间', time: true },
  { field: 'createdAt', label: '创建时间', time: true },
]

export function fieldOf(field) {
  return FILTER_FIELDS.find((item) => item.field === field) || null
}

/** 这个字段在数据里出现过哪些取值（按出现次数降序，含空值），供面板渲染 chips。 */
export function valuesOfField(field, tasks) {
  const def = fieldOf(field)
  if (!def) return []
  if (def.time) return TIME_BUCKETS
  const counts = new Map()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || typeof task !== 'object') continue
    const raw = def.read(task)
    /* hideEmpty：空值不进候选（不选 = 全部），但仍参与任务计数之外的数据。 */
    if (!raw && def.hideEmpty) continue
    const value = raw || EMPTY_VALUE
    counts.set(value, (counts.get(value) || 0) + 1)
  }
  const order = new Map()
  for (const [index, value] of (def.fixed || []).entries()) order.set(value, index)
  return [...counts.entries()]
    .sort((a, b) => {
      const ai = order.has(a[0]) ? order.get(a[0]) : 99
      const bi = order.has(b[0]) ? order.get(b[0]) : 99
      if (ai !== bi) return ai - bi
      if (b[1] !== a[1]) return b[1] - a[1]
      return a[0].localeCompare(b[0])
    })
    .map(([value, count]) => ({ value, label: (def.labels || {})[value] || value, count }))
}

function matchesTimeBucket(stamp, selected, now) {
  if (selected.includes('all')) return true
  /* 没有时间戳：只有显式选了「空」这一档才算命中，避免拿空值冒充「近一周」。 */
  if (!stamp) return selected.includes(EMPTY_VALUE)
  for (const bucket of selected) {
    if (bucket === 'expired') { if (stamp < now) return true; continue }
    const def = TIME_BUCKETS.find((item) => item.value === bucket)
    if (!def || !def.days) continue
    /* 距离今天 N 天以内：往前往后都算，预期完成这种未来时间也能落在桶里。 */
    if (Math.abs(stamp - now) <= def.days * 86400000) return true
  }
  return false
}

/** 一条任务是否通过筛选：字段之间 AND，同一字段的取值之间 OR，空条件 = 不限。 */
export function matchesFilters(task, conditions, now) {
  const current = Number(now) || Date.now()
  const filters = conditions && typeof conditions === 'object' && !Array.isArray(conditions) ? conditions : {}
  const row = task && typeof task === 'object' ? task : {}
  for (const [field, selected] of Object.entries(filters)) {
    if (!Array.isArray(selected) || !selected.length) continue
    const def = fieldOf(field)
    if (!def) continue
    if (def.time) {
      if (!matchesTimeBucket(Number(row[field]) || 0, selected, current)) return false
      continue
    }
    const value = def.read(row) || EMPTY_VALUE
    if (!selected.includes(value)) return false
  }
  return true
}

export function filterTasks(tasks, conditions, now) {
  return (Array.isArray(tasks) ? tasks : []).filter((task) => matchesFilters(task, conditions, now))
}

/** 条件摘要：按钮上一行字，说明「现在看到的是什么」。 */
export function filterSummary(conditions, limit = 3) {
  const parts = []
  for (const [field, selected] of Object.entries(conditions || {})) {
    if (!Array.isArray(selected) || !selected.length) continue
    const def = fieldOf(field)
    if (!def) continue
    const values = def.time
      ? selected.map((value) => (TIME_BUCKETS.find((item) => item.value === value) || {}).label || value)
      : selected.map((value) => (def.labels || {})[value] || value)
    parts.push(def.label + ' ' + values.join('/'))
  }
  if (!parts.length) return '全部'
  if (parts.length <= limit) return parts.join(' · ')
  return parts.slice(0, limit).join(' · ') + ' +' + (parts.length - limit)
}

/** 旧模型（v1：open/blocked/suspended/done + days）→ 新模型（任务字段）。 */
export function migrateLegacyFilters(legacy) {
  const out = {}
  for (const [key, value] of Object.entries(legacy && typeof legacy === 'object' ? legacy : {})) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const status = ['todo']
    if (value.done === true) status.push('done')
    const days = Number(value.days) || 0
    const bucket = days >= 30 ? '30d' : days > 0 ? '7d' : 'all'
    out[key] = { status, expectedAt: [bucket] }
  }
  return out
}

/** 读本地筛选：优先 v2；只有 v1 时迁移一次（迁移后仍写回 v2，回滚不受影响）。 */
export function readFilterMap() {
  try {
    const store = globalThis.localStorage
    if (!store) return {}
    const raw = store.getItem(FILTER_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      const projects = parsed && typeof parsed === 'object' && parsed.projects && typeof parsed.projects === 'object' ? parsed.projects : {}
      return projects
    }
    const legacy = store.getItem(LEGACY_STORAGE_KEY)
    if (!legacy) return {}
    const migrated = migrateLegacyFilters(JSON.parse(legacy))
    writeFilterMap(migrated)
    return migrated
  } catch {
    return {}
  }
}

export function writeFilterMap(projectMap) {
  try {
    const store = globalThis.localStorage
    if (!store) return
    store.setItem(FILTER_STORAGE_KEY, JSON.stringify({ v: FILTER_VERSION, projects: projectMap || {} }))
  } catch {
    /* 隐私模式 / 配额满：筛选仍在本次生效 */
  }
}

/** 这个项目的条件：没存过就用默认（每个项目各自一份，互不影响）。 */
export function conditionsFor(projectMap, key) {
  const saved = projectMap && projectMap[key]
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    const out = {}
    for (const [field, selected] of Object.entries(saved)) {
      if (Array.isArray(selected) && selected.length && fieldOf(field)) out[field] = selected.slice()
    }
    return out
  }
  return { ...DEFAULT_FILTERS }
}


/**
 * 筛选面板（两个渲染器共用一份）：字段 = 任务属性，取值 = 数据里真实出现过的值。
 * 只负责画，不持有状态：open / conditions 由调用方给，改动通过回调回去。
 */
export function renderFilterPanel(h, input) {
  const o = input && typeof input === 'object' ? input : {}
  const conditions = o.conditions && typeof o.conditions === 'object' ? o.conditions : {}
  const rows = Array.isArray(o.rows) ? o.rows : []
  const open = o.open === true
  const configured = !isDefaultConditions(conditions)
  const toggle = typeof o.onToggleOpen === 'function' ? o.onToggleOpen : () => {}
  const change = typeof o.onChange === 'function' ? o.onChange : () => {}
  const reset = typeof o.onReset === 'function' ? o.onReset : () => {}
  const clear = typeof o.onClear === 'function' ? o.onClear : () => {}

  const fields = FILTER_FIELDS.map((def) => {
    const options = valuesOfField(def.field, rows)
    if (!options.length) return null
    const selected = Array.isArray(conditions[def.field]) ? conditions[def.field] : []
    return h('div', { key: def.field, className: 'fo-filter-row' },
      h('span', { className: 'fo-filter-label' }, def.label),
      h('div', { className: 'fo-view-switch fo-filter-seg' },
        ...options.map((option) => {
          const active = selected.includes(option.value)
          const label = option.count === undefined ? option.label : option.label + ' ' + option.count
          return h('button', {
            key: option.value,
            type: 'button',
            className: 'fo-view-btn',
            'data-action': 'filter-' + def.field + '-' + option.value,
            'data-active': active ? '1' : '0',
            'aria-pressed': active ? 'true' : 'false',
            onClick: () => change(toggleFilterValue(conditions, def.field, option.value)),
          }, label)
        }),
      ),
    )
  })

  /* 两组：属性在前、时间在后，中间一条细分割线——字段变多时也能一眼分段。 */
  const attrCount = FILTER_FIELDS.filter((def) => !def.time).length
  const attrFields = fields.slice(0, attrCount).filter(Boolean)
  const timeFields = fields.slice(attrCount).filter(Boolean)

  return h('div', { className: 'fo-filter-wrap is-title-filter' },
    h('button', {
      type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
      'data-action': 'open-filter',
      'data-active': configured ? '1' : '0',
      'aria-pressed': configured ? 'true' : 'false',
      'aria-expanded': open ? 'true' : 'false',
      title: '筛选：' + filterSummary(conditions, 4),
      onClick: () => toggle(!open),
    }, '筛选'),
    open ? h('div', { className: 'fo-filter-pop', role: 'group', 'aria-label': '筛选条件' },
      h('div', { className: 'fo-filter-head' },
        h('span', { className: 'fo-filter-title' }, '筛选'),
        h('span', { className: 'fo-filter-summary', title: filterSummary(conditions, 6) }, filterSummary(conditions, 3)),
        h('button', {
          type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
          'data-action': 'close-filter',
          'aria-label': '关闭筛选',
          onClick: () => toggle(false),
        }, '×'),
      ),
      h('div', { className: 'fo-filter-body' },
        ...attrFields,
        timeFields.length ? h('div', { key: 'time-divider', className: 'fo-filter-divider' },
          h('span', { className: 'fo-filter-divider-label' }, '时间')) : null,
        ...timeFields,
      ),
      h('div', { className: 'fo-filter-foot' },
        h('button', {
          type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
          'data-action': 'filter-default',
          onClick: reset,
        }, '默认'),
        h('button', {
          type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
          'data-action': 'filter-clear',
          onClick: clear,
        }, '全部'),
      ),
    ) : null,
  )
}
/** 现在是不是默认条件（按钮的 pressed 状态只看这个：默认不算「筛过」）。 */
export function isDefaultConditions(conditions) {
  const normalize = (input) => {
    const rows = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
    return JSON.stringify(Object.keys(rows)
      .filter((field) => Array.isArray(rows[field]) && rows[field].length)
      .sort()
      .map((field) => [field, rows[field].slice().sort()]))
  }
  return normalize(conditions) === normalize(DEFAULT_FILTERS)
}

/** 切换一个取值：选中/取消，取消到空就删掉这个字段（空 = 不限）。 */
export function toggleFilterValue(conditions, field, value) {
  const next = { ...(conditions || {}) }
  const current = Array.isArray(next[field]) ? next[field].slice() : []
  const at = current.indexOf(value)
  if (at >= 0) current.splice(at, 1)
  else current.push(value)
  if (current.length) next[field] = current
  else delete next[field]
  return next
}