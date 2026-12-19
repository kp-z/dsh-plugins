/**
 * 本地任务：形状、身份与落盘拆分。**纯函数，无 IO、无宿主依赖**。
 *
 * ## 为什么要单独一层
 *
 * 1. 任务身份分两种：飞书的 guid，和完全本地的 `local-<短id>`。
 *    面板/关系/排期/挂起/会话绑定全按 `task.id` 存，所以本地 id 必须**一眼可辨**，
 *    不能长得像 guid，否则回退/脏数据时分不清该写回谁。
 * 2. 落盘要拆成两把 key（`tasks` / `localTasks`）：旧版本只读 `tasks`，
 *    看不到也不会删掉本地任务——升级/降级都不丢数据。
 * 3. 内存里仍然只有一份 `state.tasks`，100+ 处查找/统计/渲染不用改。
 *
 * 约定：`origin` 缺失一律按 `'feishu'` 处理（v0.25 之前的状态文件没有这个字段）。
 */

import { randomUUID } from 'node:crypto'

/** 本地任务 id 前缀：既是身份标记，也是落盘归类的兜底（origin 丢了也能认出来）。 */
export const LOCAL_ID_PREFIX = 'local-'

/** 看着像本地任务 id（用于脏数据兜底，不替代 origin）。 */
export function isLocalTaskId(id) {
  return String(id ?? '').startsWith(LOCAL_ID_PREFIX)
}

/** 生成一个新的本地任务 id：`local-xxxxxxxx`（去掉 uuid 里的横线，短一点好读）。 */
export function newLocalTaskId() {
  return LOCAL_ID_PREFIX + randomUUID().replace(/-/g, '').slice(0, 10)
}

/** 这条任务是不是本地任务（origin 优先，id 前缀兜底）。 */
export function isLocalTask(task) {
  if (!task || typeof task !== 'object') return false
  return task.origin === 'local' || isLocalTaskId(task.id)
}

/**
 * 本地任务的初始形状。
 *
 * 字段与飞书任务 `normalizeTask()` 的输出对齐（面板/卡片/统计只认这些）：
 * 没有清单、没有负责人、没有编号；`no=0` 时标题天然不带 `T<n>-`。
 *
 * @param {object} input
 * @param {string} input.title 已经装饰过的标题（表情在 index.js 里加，本模块不管）
 * @param {string} [input.description]
 * @param {string} [input.priority] P0-P3，空串 = 未设置
 * @param {string} [input.workspace] 项目名（面板按名字展示；绑定 id 另存 workspaceLinks）
 * @param {number} [input.dueAt] 截止时刻（0 = 无）
 * @param {string} [input.dueText] 截止的展示文本（与飞书 side 的 formatDay 口径一致）
 * @param {string} [input.startText] 开始的展示文本
 * @param {string|null} [input.sessionId] 建任务时就绑定的会话
 * @param {boolean} [input.started] 是否已开工（从会话创建 = true）
 * @param {string|null} [input.linkSource] 'current' | 'manual' | 'auto' | null
 * @param {number} [input.now]
 */
export function makeLocalTask(input = {}) {
  const ts = Number(input.now) || Date.now()
  const due = Number(input.dueAt) || 0
  const started = input.started === true
  return {
    id: String(input.id || newLocalTaskId()),
    origin: 'local',
    /* 编号只有一个来源：飞书任务号。本地任务没有号，标题里也不写 T0。 */
    no: 0,
    feishuTaskId: '',
    title: String(input.title ?? ''),
    description: String(input.description ?? ''),
    status: 'todo',
    priority: String(input.priority ?? ''),
    /* 项目：上游新增的卡片字段；本地任务同样保留（没有飞书项目写回，pending 恒为 false）。 */
    project: String(input.project ?? ''),
    projectSyncPending: false,
    /* meta.source 与飞书的 'field' 区分开；workspace 供面板直接读。 */
    meta: { workspace: String(input.workspace ?? ''), source: 'local' },
    members: [],
    customFields: [],
    docs: [],
    listName: '',
    tasklistGuid: '',
    due: due ? String(input.dueText ?? '') : '',
    dueTs: due,
    end: due ? String(input.dueText ?? '') : '',
    endTs: due,
    start: started ? String(input.startText ?? '') : '',
    startTs: started ? ts : 0,
    url: '',
    isNew: input.isNew !== false,
    started,
    sessionId: input.sessionId || null,
    startedAt: started ? ts : null,
    linkSource: input.linkSource || null,
    createdAt: ts,
    localUpdatedAt: ts,
    error: null,
  }
}

/**
 * 读盘后合并：`tasks`（飞书）+ `localTasks`（本地）→ 内存里的单一数组。
 *
 * - 本地 id 出现在飞书列表里属于脏数据：以本地为准，从飞书列表里剔掉。
 * - 重复 id 只留第一条，避免一张卡片画两次。
 * - 老状态文件没有 origin → 一律标 `'feishu'`。
 */
/**
 * 流程 1：读盘时把旧生命周期字段收敛为 canonical status。
 * - 旧 done / suspended / 旧 suspensions 表只在这里读一次；
 * - 任务对象只保留 status 与 suspension 元数据，不再回写 done/suspended；
 * - 幂等：已迁移任务返回 changed=false。
 */
function legacyTaskStatus(task) {
  const status = String(task.status ?? '').trim().toLowerCase()
  if (status === 'deprecated') return 'deprecated'
  if (task.done === true || status === 'completed') return 'completed'
  const suspended = task.suspended === true || (task.suspension && task.suspension.active === true) || status === 'suspended'
  if (suspended) return 'suspended'
  if (status === 'in_progress') return 'in_progress'
  return 'todo'
}

export function migrateTaskLifecycle(row, legacySuspension) {
  if (!row || typeof row !== 'object') return { task: row, changed: false }
  let task = row
  let changed = false
  const legacy = legacySuspension && typeof legacySuspension === 'object' ? legacySuspension : null
  if (!task.suspension && legacy) {
    task = { ...task, suspension: { active: legacy.active === true, reason: String(legacy.reason ?? ''), at: Number(legacy.at) || 0, resumedAt: Number(legacy.resumedAt) || 0 } }
    changed = true
  }
  const status = legacyTaskStatus(task)
  if (task.status !== status) {
    if (task === row) task = { ...task }
    task.status = status
    changed = true
  }
  if (Object.prototype.hasOwnProperty.call(task, 'done')) {
    if (task === row) task = { ...task }
    delete task.done
    changed = true
  }
  if (Object.prototype.hasOwnProperty.call(task, 'suspended')) {
    if (task === row) task = { ...task }
    delete task.suspended
    changed = true
  }
  return { task, changed }
}

export function mergeForLoad(syncedRows, localRows) {
  const list = (rows) => (Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object' && row.id) : [])
  const locals = list(localRows)
  const localIds = new Set(locals.map((row) => String(row.id)))
  const seen = new Set()
  const out = []
  for (const row of list(syncedRows)) {
    if (localIds.has(String(row.id)) || seen.has(String(row.id))) continue
    seen.add(String(row.id))
    out.push({ ...row, origin: 'feishu' })
  }
  for (const row of locals) {
    if (seen.has(String(row.id))) continue
    seen.add(String(row.id))
    out.push({ ...row, origin: 'local' })
  }
  return out
}

/**
 * 把一条本地任务的 id 换成飞书 guid（链接成功后，**以飞书 id 为准**）。
 *
 * 任务 id 不只是任务表的主键：关系边、会话绑定、挂起、工作区写回、排期、逾期归因
 * 都按它存。只改 `task.id` 会留下整片断链，所以这里一次把所有已知引用搬过去。
 *
 * 纯函数：只改传入的 state，不读盘、不调接口；失败（任务不存在/新 id 已被占用）返回 false。
 */
export function remapTaskId(state, from, to) {
  const oldId = String(from || '')
  const newId = String(to || '')
  if (!state || !oldId || !newId || oldId === newId) return false
  const tasks = Array.isArray(state.tasks) ? state.tasks : []
  const task = tasks.find((item) => item && item.id === oldId)
  if (!task) return false
  if (tasks.some((item) => item && item.id === newId)) return false
  task.id = newId
  for (const edge of Array.isArray(state.relations) ? state.relations : []) {
    if (!edge || typeof edge !== 'object') continue
    if (edge.from === oldId) edge.from = newId
    if (edge.to === oldId) edge.to = newId
  }
  /* 所有按 taskId 做 key 的表。漏一张就会出现幽灵：关系图空节点、排期指向不存在的任务。 */
  for (const table of ['bindings', 'suspensions', 'workspaceLinks', 'workspaceWrites', 'relationSync', 'schedules', 'delayAttributions', 'delayAttempts']) {
    const map = state[table]
    if (map && typeof map === 'object' && Object.prototype.hasOwnProperty.call(map, oldId)) {
      map[newId] = map[oldId]
      delete map[oldId]
    }
  }
  /* 一键整理的建议单里也有任务 id：已接受的建议不应该因为换 id 变成「找不到任务」。 */
  for (const batch of Object.values(state.organizeSuggestions || {})) {
    for (const item of (batch && Array.isArray(batch.items) ? batch.items : [])) {
      if (!item || typeof item !== 'object') continue
      if (item.from === oldId) item.from = newId
      if (item.to === oldId) item.to = newId
      if (item.taskId === oldId) item.taskId = newId
    }
  }
  return true
}

/**
 * 落盘前拆分：按 origin（id 前缀兜底）分回两把 key。
 *
 * 会就地补 `origin`（内存里只有一份对象，补上不影响展示）；
 * 返回的两组只用于写盘，调用方不要拿它们替换 `state.tasks`。
 */
export function splitForPersist(tasks) {
  const synced = []
  const local = []
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || typeof task !== 'object' || !task.id) continue
    if (task.origin === 'local' || isLocalTaskId(task.id)) {
      task.origin = 'local'
      local.push(task)
    } else {
      task.origin = 'feishu'
      synced.push(task)
    }
  }
  return { synced, local }
}
