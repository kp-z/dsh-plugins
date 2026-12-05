import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { createBackendScope } from '../backendScope.js'
import { createCreationLedger } from '../creationLedger.js'
import { isLocalTask, makeLocalTask } from '../localTasks.js'
import { projectOf } from '../workspaceGroups.js'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const extract = name => {
  const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([^]*?\\n  }'))
  assert.ok(match, name)
  return match[0]
}

function harness({ taskMode = 'feishu', remoteError, attachError, snapshot, delayedMetadata = false } = {}) {
  const calls = []
  const sessions = new Set()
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
      return remoteError || { ok: true, guid: 'remote-guid', tasklistGuid: 'list' }
    },
    async actions() { return { ok: true, actions: [] } },
  }
  const forbidden = () => assert.fail('sidebar creation must skip sync, prompts and regular binding')
  const state = snapshot || {
    tasks: [], workspaceLinks: {}, workspaceWrites: {}, relations: [], relationSync: {}, taskCreationReceipts: {},
    workspaceGroups: [{ name: 'Mapped', members: [workspace.id] }],
  }
  const h = {
    ctx: {}, state, settings: { taskMode, managedTasklist: { guid: 'list' } },
    sidebarCreations: new Map(), activeCreationKeys: new Set(), localCreationSeen: new Map(), LOCAL_CREATE_TTL: 600_000,
    asString: value => typeof value === 'string' ? value : '', createHash, projectOf, isLocalTask, makeLocalTask,
    service: (_ctx, name) => services[name], localMode: () => h.settings.taskMode === 'local', nowMs: Date.now,
    updateRelations: () => ({ ok: true, edges: [] }), ensureManagedTasklist: async () => ({ ok: true, guid: 'list' }),
    defaultsFromState: () => ({ assignee: 'self', tasklistGuid: 'list' }), feishuTaskNo: () => 0,
    decorateTitle: title => title, extractDocLinks: () => [], persistState: async () => {},
    writeTaskRelations: async () => delayedMetadata ? new Promise(() => {}) : ({ ok: true }), writeProjectFields: async task => { calls.push(['project', task.project]); if (delayedMetadata) return new Promise(() => {}) },
    liveSessionIds: () => sessions, canReadSessions: () => false, sessionExists: async () => false,
    renameSession: async (...args) => { calls.push(['rename', ...args]) }, log() {}, relationView: () => ({}),
    queueWorkspaceWrite: async () => {}, syncTasks: forbidden, linkTask: forbidden, notifySession: forbidden,
  }
  h.captureBackendScope = () => context.getStore()
  h.taskCreationLedger = createCreationLedger({ load: async () => state.taskCreationReceipts, save: async rows => { state.taskCreationReceipts = rows } })
  vm.createContext(h)
  vm.runInContext(['createAndBindTask', 'createSidebarTask', 'createTaskFromSession', 'createLocalTaskFromSession'].map(extract).join('\n'), h)
  const create = async input => {
    const scope = createBackendScope({ getSettings: () => h.settings, getGeneration: () => 0, isDisposed: () => false, resolveBackend: () => backend })
    return structuredClone(await context.run(scope, () => h.createAndBindTask(input)))
  }
  return { create, calls, state, workspace, settings: h.settings }
}

const input = { title: '  Fix\n bug ', workspaceId: 'registered', requestId: 'confirmed-1' }
for (const taskMode of ['feishu', 'local']) {
  const { create, state, workspace, calls } = harness({ taskMode })
  const [first, concurrent] = await Promise.all([create(input), create({ ...input, title: 'Fix bug' })])
  assert.equal(first.ok, true, first.error)
  assert.deepEqual(Object.keys(first).sort(), ['ok', 'sessionId', 'taskId'])
  assert.deepEqual(first, concurrent)
  assert.deepEqual(await create(input), first)
  assert.deepEqual(await harness({ taskMode, snapshot: structuredClone(state) }).create(input), first)
  assert.equal(state.tasks.length, 1)
  const [task] = state.tasks
  assert.equal(task.id, first.taskId)
  assert.equal(isLocalTask(task), taskMode === 'local')
  assert.equal(task.title, 'Fix bug')
  assert.equal(task.project, 'Mapped')
  assert.equal(task.sessionId, first.sessionId)
  assert.equal(task.boundOnly, true)
  assert.equal(task.started, false)
  assert.equal(Boolean(task.startedAt || task.startAt), false)
  assert.equal(state.workspaceLinks[task.id].id, workspace.id)
  assert.deepEqual(workspace.sessionIds, [first.sessionId])
  assert.deepEqual(structuredClone(calls), [
    ...(taskMode === 'feishu' ? [['remote', { summary: 'Fix bug', description: '', assignee: 'self', tasklistGuid: 'list' }]] : []),
    ['session', { sessionId: first.sessionId, meta: { cwd: workspace.path } }],
    ['attach', first.sessionId],
    ...(taskMode === 'feishu' ? [['project', 'Mapped']] : []),
    ['rename', first.sessionId, 'Fix bug'],
  ])
}

{
  const { create, state, calls } = harness({ taskMode: 'local' })
  for (const invalid of [{ ...input, workspaceId: '/test/workspace' }, { ...input, title: '  ' }, { ...input, requestId: '' }, { ...input, project: 'Override' }, { ...input, start: true }]) {
    const result = await create(invalid)
    assert.equal(result.ok, false)
    assert.equal(typeof result.error, 'string')
  }
  assert.deepEqual(calls, [])
  state.workspaceGroups = []
  const valid = await create(input)
  assert.equal(valid.ok, true)
  assert.equal(state.tasks[0].project, '', 'workspace title prefix does not assign a project')
}

{
  const { create, calls, state, settings } = harness({ remoteError: { ok: false, unknownDelivery: true, detail: 'timed out' } })
  const first = await create(input)
  assert.equal(first.ok, false)
  assert.match(first.error, /timed out/)
  assert.equal((await create(input)).ok, false)
  settings.taskMode = 'local'
  assert.equal((await create(input)).ok, false, 'changing the mode cannot duplicate an unresolved remote request')
  assert.deepEqual(calls.map(([kind]) => kind), ['remote'])
  assert.equal(state.tasks.length, 0)
  assert.equal(Object.values(state.taskCreationReceipts)[0].status, 'unknown')
}

{
  const { create, calls, state } = harness({ attachError: true })
  const first = await create(input)
  assert.equal(first.ok, false)
  assert.match(first.error, /attach failed/)
  assert.equal((await create(input)).ok, false)
  assert.deepEqual(calls.map(([kind]) => kind), ['remote', 'session', 'attach'])
  assert.equal(Object.values(state.taskCreationReceipts)[0].status, 'partial')
}

{
  const { create, state, calls, workspace } = harness({ delayedMetadata: true })
  const result = await create(input)
  assert.equal(result.ok, true, 'remote relation/project latency must not block quick-create response')
  assert.equal(state.tasks[0].sessionId, result.sessionId)
  assert.equal(state.tasks[0].boundOnly, true)
  assert.equal(workspace.sessionIds.includes(result.sessionId), true)
  assert.equal(Object.values(state.taskCreationReceipts)[0].status, 'done')
  assert.ok(calls.some(([kind]) => kind === 'project'), 'project sync is started after persistence')
}

console.log('SIDEBAR_TASK_CREATE_OK: validation, source selection, idle binding, explicit project mapping, retries, partial guards and deferred writes')
