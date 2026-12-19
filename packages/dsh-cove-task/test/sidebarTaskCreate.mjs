import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { createBackendScope } from '../backendScope.js'
import { createCreationLedger } from '../creationLedger.js'
import { isLocalTask, makeLocalTask, remapTaskId } from '../localTasks.js'
import { projectOf } from '../workspaceGroups.js'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const extract = name => {
  const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([^]*?\\n  }'))
  assert.ok(match, name)
  return match[0]
}

/* 后台链路（void promoteCreatedTaskToFeishu）没法被 create() 直接 await：轮询状态直到落定。
   全部是内存里的假实现，最多几十毫秒。 */
const waitFor = async (check, limit = 500) => {
  const started = Date.now()
  for (;;) {
    if (check()) return true
    if (Date.now() - started > limit) return false
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function harness({ taskMode = 'feishu', remoteError, attachError, createResult, gateRemote = false } = {}) {
  const calls = []
  const sessions = new Set()
  let releaseRemote = () => {}
  const remoteGate = new Promise(resolve => { releaseRemote = resolve })
  const context = new AsyncLocalStorage()
  const workspace = {
    id: 'registered', title: '[Other] Workspace', path: '/test/workspace', sessionIds: [],
    async attachSession(id) {
      calls.push(['attach', id])
      if (attachError) throw new Error('attach failed')
      this.sessionIds.push(id)
    },
  }
  const services = {
    workspaceRegistry: {
      list: () => [{ id: workspace.id, path: workspace.path, title: workspace.title }],
      resolveByPath: async path => path === workspace.path ? workspace : undefined,
    },
    agents: { async create(input) { calls.push(['session', input]); sessions.add(input.sessionId) } },
  }
  const backend = {
    async createTask(_settings, input) {
      calls.push(['remote', input])
      /* gateRemote：把一个可控的闸门放在远端创建上，验证「返回时飞书还没建完」。 */
      if (gateRemote) await remoteGate
      return remoteError || createResult || { ok: true, guid: 'remote-guid', tasklistGuid: 'list' }
    },
    async actions(_settings, actions) {
      calls.push(['actions', actions.map(action => action.op)])
      return {
        ok: true,
        actions: actions.map(action => action.op === 'task_get'
          ? { op: 'task_get', ok: true, task: { task_id: 't42', url: 'https://x.feishu.cn/task/remote-guid' } }
          : { op: action.op, ok: true }),
      }
    },
    async updateTask(_settings, guid, patch) { calls.push(['update', guid, patch]); return { ok: true } },
  }
  const forbidden = () => assert.fail('sidebar creation must skip sync, prompts and regular binding')
  const state = {
    tasks: [], workspaceLinks: {}, workspaceWrites: {}, relations: [], relationSync: {}, taskCreationReceipts: {},
    workspaceGroups: [{ name: 'Mapped', members: [workspace.id] }],
  }
  const h = {
    ctx: {}, state, settings: { taskMode, cliBackend: 'A', managedTasklist: { guid: 'list', name: 'DSH' }, taskFields: {} },
    sidebarCreations: new Map(), activeCreationKeys: new Set(), localCreationSeen: new Map(), LOCAL_CREATE_TTL: 600_000,
    asString: value => typeof value === 'string' ? value : '', createHash, projectOf, isLocalTask, makeLocalTask, remapTaskId,
    backend: () => backend, linkFlights: new Map(),
    service: (_ctx, name) => services[name], localMode: () => h.settings.taskMode === 'local', nowMs: Date.now,
    updateRelations: () => ({ ok: true, edges: [] }), ensureManagedTasklist: async () => ({ ok: true, guid: 'list' }),
    defaultsFromState: () => ({ assignee: 'self', tasklistGuid: 'list' }), feishuTaskNo: id => Number(String(id || '').replace(/^t/, '')) || 0,
    decorateTitle: (raw, task) => (task && task.no ? 'T' + task.no + '-' + raw : raw),
    stripTaskNo: text => String(text || '').replace(/^T\d+-/, ''),
    extractDocLinks: () => [], persistState: async () => {},
    writeTaskRelations: async () => ({ ok: true }), writeProjectFields: async task => { calls.push(['project', task.project]) },
    writeEtaToFeishu: async () => ({ ok: true }), writeWorkspaceField: async () => ({ ok: true }),
    activityFeed: { changed: () => {} },
    liveSessionIds: () => sessions, canReadSessions: () => false, sessionExists: async () => false,
    renameSession: async (...args) => { calls.push(['rename', ...args]) }, log() {}, relationView: () => ({}),
    queueWorkspaceWrite: async () => {}, syncTasks: forbidden, linkTask: forbidden, notifySession: forbidden,
    /* 优先级是建完之后的独立写回：这里只记调用，验证「和会话任务条同一处收尾」。 */
    setTaskPriority: async (taskId, value) => {
      calls.push(['priority', taskId, value])
      const task = state.tasks.find(item => String(item.id) === String(taskId))
      if (task) task.priority = value
      return { ok: true }
    },
    /* 创建收尾（预期完成 / 定时）同样只记调用：这轮验证的是「mode 选对了、参数传对了」。 */
    setTaskEta: async (taskId, options) => { calls.push(['eta', taskId, options.at]); return { ok: true } },
    setTaskSchedule: async (taskId, options) => { calls.push(['schedule', taskId, options.spec]); return { ok: true } },
    tzOf: () => 'Asia/Shanghai',
    /* 模块级常量不是函数，extract() 抓不到：按同一份值注入。 */
    CREATE_MODES: ['draft', 'run', 'schedule'],
    CREATE_PROMPT_MAX: 8000,
  }
  h.captureBackendScope = () => context.getStore()
  h.taskCreationLedger = createCreationLedger({ load: async () => state.taskCreationReceipts, save: async rows => { state.taskCreationReceipts = rows } })
  vm.createContext(h)
  /* 起手消息走 startInSession（另有用例覆盖）；这里只验证「新建后被调用，且带对了 id」。 */
  h.startQuickSession = (taskId, sessionId) => {
    calls.push(['start', taskId, sessionId])
    return Promise.resolve({ ok: true })
  }
  const names = ['createAndBindTask', 'createSidebarTask', 'createTaskFromSession', 'createLocalTaskFromSession',
    'applyCreatedPriority', 'applyCreateFollowUp', 'pickCreateModel', 'taskPriorityOptions',
    'promoteCreatedTaskToFeishu', 'linkLocalTaskToFeishu', 'applyLinkLocalTaskToFeishu',
    'quickStartPrompt']
  vm.runInContext(names.map(extract).join('\n'), h)
  const create = async input => {
    const scope = createBackendScope({ getSettings: () => h.settings, getGeneration: () => 0, isDisposed: () => false, resolveBackend: () => backend })
    return structuredClone(await context.run(scope, () => h.createAndBindTask(input)))
  }
  /* 等后台链路落定：飞书卡换好 id（或标成同步失败）。 */
  const settled = () => waitFor(() => state.tasks.length > 0 && state.tasks.every(task => task.creationPending !== true))
  return { create, settled, calls, state, workspace, settings: h.settings, release: releaseRemote, quickStartPrompt: h.quickStartPrompt }
}

const input = { title: '  Fix\n bug ', workspaceId: 'registered', requestId: 'confirmed-1' }

/* 1. 本地模式：没有远端要等，创建返回时卡就已经落好。 */
{
  const { create, state, workspace, calls } = harness({ taskMode: 'local' })
  const [first, concurrent] = await Promise.all([create(input), create({ ...input, title: 'Fix bug' })])
  assert.equal(first.ok, true, first.error)
  assert.deepEqual(Object.keys(first).sort(), ['ok', 'sessionId', 'taskId'])
  assert.deepEqual(first, concurrent)
  assert.deepEqual(await create(input), first)
  assert.equal(state.tasks.length, 1, '同一个 requestId 重试只认那一条卡')
  const [task] = state.tasks
  assert.equal(task.id, first.taskId)
  assert.equal(isLocalTask(task), true)
  assert.equal(task.title, 'Fix bug')
  assert.equal(task.project, 'Mapped')
  assert.equal(task.sessionId, first.sessionId)
  assert.equal(task.boundOnly, true)
  assert.equal(task.started, false)
  assert.equal(Boolean(task.startedAt || task.startAt), false)
  assert.equal(state.workspaceLinks[task.id].id, workspace.id)
  assert.deepEqual(workspace.sessionIds, [first.sessionId])
  assert.deepEqual(structuredClone(calls), [
    ['session', { sessionId: first.sessionId, meta: { cwd: workspace.path } }],
    ['attach', first.sessionId],
    ['rename', first.sessionId, 'Fix bug'],
    ['start', first.taskId, first.sessionId],
  ])
}

/* 2. 飞书模式：先开会话、先落卡，返回时还没碰飞书；后台再建远端任务并换 id。 */
{
  /* 远端创建挂在一个可控闸门上：这样能确定地看到「返回那一刻」的状态。 */
  const { create, settled, state, calls, workspace, release } = harness({ taskMode: 'feishu', gateRemote: true })
  const first = await create(input)
  assert.equal(first.ok, true, first.error)
  assert.equal(first.syncing, true, '先返回并告诉界面「还在同步」')
  assert.match(first.taskId, /^local-/, '返回的是本地卡 id，不是飞书 guid')
  assert.equal(isLocalTask(state.tasks[0]), true, '返回时是一条本地卡，飞书还没建完')
  assert.equal(state.tasks[0].creationPending, true)
  assert.equal(state.tasks[0].sessionId, first.sessionId)
  assert.deepEqual(workspace.sessionIds, [first.sessionId], '会话在卡片之前就建好了')
  assert.deepEqual(calls.filter(([kind]) => kind === 'start'), [['start', first.taskId, first.sessionId]],
    '起手话投进刚建的空会话')
  /* 同一个 requestId 再点一次：认这条还在同步的卡，不会建第二条。 */
  const again = await create(input)
  assert.equal(again.taskId, first.taskId)
  assert.equal(again.syncing, true)

  release()
  assert.equal(await settled(), true, '后台同步要落定')
  const [task] = state.tasks
  assert.equal(state.tasks.length, 1, '换 id 不是新建第二条')
  assert.equal(task.id, 'remote-guid')
  assert.equal(task.origin, 'feishu')
  assert.equal(task.creationPending, false)
  assert.equal(task.sessionId, first.sessionId)
  assert.equal(task.project, 'Mapped')
  assert.equal(isLocalTask(task), false)
  /* 同一个 requestId 再点一次：认这条已经同步好的卡，不会重复建。 */
  const repeat = await create(input)
  assert.equal(repeat.ok, true)
  assert.equal(repeat.taskId, 'remote-guid')
  assert.equal(repeat.syncing, undefined)
  assert.equal(state.tasks.length, 1)
  assert.deepEqual(calls.filter(([kind]) => kind === 'remote').length, 1)
}

/* 2.5 Lark 可选项：飞书模式下不勾选只落本地任务、不碰远端；本地模式勾选要明确拒绝。 */
{
  const local = harness({ taskMode: 'feishu' })
  const created = await local.create({ ...input, requestId: 'local-only-1', lark: false })
  assert.equal(created.ok, true, created.error)
  assert.equal(created.syncing, undefined, '不勾 Lark 不进后台同步')
  assert.equal(local.state.tasks.length, 1)
  assert.equal(isLocalTask(local.state.tasks[0]), true, '不勾 Lark 落本地任务')
  assert.equal(local.state.tasks[0].creationPending, undefined)
  assert.equal(local.calls.filter(([kind]) => kind === 'remote').length, 0, '不调用飞书创建')
  assert.equal(local.calls.filter(([kind]) => kind === 'sync').length, 0)
  const blocked = harness({ taskMode: 'local' })
  const refused = await blocked.create({ ...input, requestId: 'local-lark-1', lark: true })
  assert.equal(refused.ok, false)
  assert.match(refused.error, /本地模式/)
  assert.equal(blocked.state.tasks.length, 0)
  assert.deepEqual(blocked.calls, [])
}

/* 3. 校验：非法输入在开工之前就被挡住。 */
{
  const { create, calls } = harness({ taskMode: 'local' })
  for (const invalid of [
    { ...input, workspaceId: '/test/workspace' },
    { ...input, title: '  ' },
    { ...input, requestId: '' },
    { ...input, project: 'Override' },
    { ...input, start: true },
    { ...input, priority: 'P9' },
  ]) {
    const result = await create(invalid)
    assert.equal(result.ok, false)
    assert.equal(typeof result.error, 'string')
  }
  assert.deepEqual(calls, [])
}

/* 4. 远端建失败：卡还在（本地），标成同步失败，用户可重试。 */
{
  const { create, settled, state, calls } = harness({ remoteError: { ok: false, unknownDelivery: true, detail: 'timed out' } })
  const first = await create(input)
  assert.equal(first.ok, true, '卡已经落好，不该因为远端失败而报错')
  assert.equal(await settled(), true)
  const [task] = state.tasks
  assert.equal(state.tasks.length, 1)
  assert.equal(isLocalTask(task), true, '远端失败时卡留在本地')
  assert.match(task.creationError, /结果不明|timed out/)
  assert.deepEqual(calls.map(([kind]) => kind).filter(kind => kind === 'remote'), ['remote'])
}

/* 5. 会话建不出来：直接失败，不落卡、不碰飞书。 */
{
  const { create, calls, state } = harness({ attachError: true })
  const result = await create(input)
  assert.equal(result.ok, false)
  assert.match(result.error, /attach failed/)
  assert.deepEqual(calls.map(([kind]) => kind), ['session', 'attach'])
  assert.equal(state.tasks.length, 0)
}

/* 6. 优先级：建完再写回（和「新建话题后的任务条」同一处收尾）；写回失败不撤销任务。 */
{
  const ok = harness({ taskMode: 'local' })
  const created = await ok.create({ ...input, priority: 'p1' })
  assert.equal(created.ok, true, created.error)
  assert.deepEqual(ok.calls.filter(([kind]) => kind === 'priority'), [['priority', created.taskId, 'P1']])
  assert.equal(created.priorityError, undefined)

  const feishu = harness({ taskMode: 'feishu' })
  const quick = await feishu.create({ ...input, priority: 'P1' })
  assert.equal(quick.ok, true)
  assert.deepEqual(feishu.calls.filter(([kind]) => kind === 'priority'), [['priority', quick.taskId, 'P1']])
  await feishu.settled()
  assert.equal(feishu.state.tasks[0].priority, 'P1', '换 id 后优先级跟着走')
}

/* 7. 起手话：只要一次取舍，不塞整份开工档案。 */
{
  const { quickStartPrompt } = harness({ taskMode: 'local' })
  assert.equal(quickStartPrompt({ title: 'T12 修登录跳转' }), 'T12 修登录跳转 · 先给我两个做法和各自代价，我选一个你再动手。')
  assert.equal(quickStartPrompt({}), '这条任务 · 先给我两个做法和各自代价，我选一个你再动手。')
}


/* 8. 创建后行为：draft 只留卡不投话，schedule 只排期，run 才投那句 Prompt。 */
{
  const draft = harness({ taskMode: 'local' })
  const held = await draft.create({ ...input, mode: 'draft' })
  assert.equal(held.ok, true, held.error)
  assert.deepEqual(draft.calls.filter(([kind]) => kind === 'start'), [], '仅创建不投起手话')

  const run = harness({ taskMode: 'local' })
  const started = await run.create({ ...input, mode: 'run', prompt: '先复现再改' })
  assert.equal(started.ok, true, started.error)
  assert.deepEqual(run.calls.filter(([kind]) => kind === 'start'), [['start', started.taskId, started.sessionId]])

  const scheduled = harness({ taskMode: 'local' })
  /* 定时规则原样来自卡片那个浮层：后端不解析、不重拼，直接交给排期落地。 */
  const specJson = JSON.stringify({ kind: 'at', at: '2026-12-20T09:30:00.000Z', tz: 'Asia/Shanghai' })
  const planned = await scheduled.create({ ...input, mode: 'schedule', scheduleSpec: specJson })
  assert.equal(planned.ok, true, planned.error)
  const scheduleCall = scheduled.calls.find(([kind]) => kind === 'schedule')
  assert.equal(scheduleCall[1], planned.taskId)
  assert.equal(JSON.stringify(scheduleCall[2]), specJson)
  assert.deepEqual(scheduled.calls.filter(([kind]) => kind === 'start'), [], '定时运行不立刻投话')
}

/* 9. 预期完成与负责人：和优先级一样是建完之后的独立写回。 */
{
  const { create, calls, state } = harness({ taskMode: 'local' })
  const created = await create({
    ...input,
    eta: '2026-12-16T18:00',
    humanExecutor: { id: 'ou_self', name: '林', avatar: '' },
  })
  assert.equal(created.ok, true, created.error)
  assert.deepEqual(calls.filter(([kind]) => kind === 'eta'), [['eta', created.taskId, '2026-12-16T18:00']])
  const [task] = state.tasks
  /* vm 上下文里的数组和宿主不是同一个 realm：用 JSON 比，才不会被原型差异绊住。 */
  assert.equal(JSON.stringify(task.members.map(member => [member.id, member.role])), JSON.stringify([]))
  assert.equal(JSON.stringify(task.humanExecutor), JSON.stringify({ id: 'ou_self', name: '林', avatar: '' }))
}

/* 10. 新参数同样要校验：未知字段、非法 mode、定时缺时间、负责人缺 id、模型形状不对都在开工前挡住。 */
{
  const { create, calls } = harness({ taskMode: 'local' })
  for (const invalid of [
    { ...input, mode: 'later' },
    { ...input, mode: 'schedule' },
    { ...input, scheduleSpec: 'not-json' },
    { ...input, humanExecutor: { name: '没有 id' } },
    { ...input, model: { provider: 'p' } },
    { ...input, extraField: true },
  ]) {
    const result = await create(invalid)
    assert.equal(result.ok, false, JSON.stringify(invalid))
  }
  assert.deepEqual(calls, [])
}

/* 11. 执行模型：面板给了就用面板的，没给就现场读宿主默认。 */
{
  const picked = harness({ taskMode: 'local' })
  const created = await picked.create({ ...input, model: { provider: 'vendor', model: 'm-1', reasoningEffort: 'high' } })
  assert.equal(created.ok, true, created.error)
  const session = picked.calls.find(([kind]) => kind === 'session')
  assert.equal(JSON.stringify(session[1].agentOptions), JSON.stringify({ provider: 'vendor', model: 'm-1', reasoningEffort: 'high' }))

  const fallback = harness({ taskMode: 'local' })
  fallback.service = (_ctx, _name) => undefined
  await fallback.create(input)
  const plain = fallback.calls.find(([kind]) => kind === 'session')
  assert.equal(plain[1].agentOptions, undefined, '没有选择时不塞 agentOptions')
}

/* 12. 权限档：选了就随 agents.create 交给宿主，没选就不动会话的默认权限。 */
{
  const picked = harness({ taskMode: 'local' })
  const created = await picked.create({ ...input, permissionMode: 'workspace' })
  assert.equal(created.ok, true, created.error)
  const session = picked.calls.find(([kind]) => kind === 'session')
  assert.equal(session[1].permissionMode, 'workspace')

  const plain = harness({ taskMode: 'local' })
  await plain.create(input)
  assert.equal(plain.calls.find(([kind]) => kind === 'session')[1].permissionMode, undefined)

  const invalid = harness({ taskMode: 'local' })
  const result = await invalid.create({ ...input, permissionMode: 'x'.repeat(80) })
  assert.equal(result.ok, false)
  assert.deepEqual(invalid.calls, [])
}

console.log('SIDEBAR_TASK_CREATE_OK: validation, source selection, instant card, background sync, retries, priority, per-mode follow-up, executor model and the opener message')
