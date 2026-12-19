#!/usr/bin/env node
/**
 * 本地任务 → 飞书：创建成功后，本地 id 必须换成飞书 guid，且所有按 id 存的关系一起搬。
 *
 * 用生产的 linkLocalTaskToFeishu（从 index.js 抽取）+ 真的 remapTaskId，
 * 后端与持久化全是假实现；不碰真 CLI / 真飞书。
 *
 * Run: node packages/dsh-cove-task/test/localModeLink.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { isLocalTask, remapTaskId } from '../localTasks.js'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const wrapper = source.match(/  function linkLocalTaskToFeishu\([^]*?\n  }/)?.[0]
const fn = source.match(/  async function applyLinkLocalTaskToFeishu\([^]*?\n  }/)?.[0]
assert.ok(wrapper && fn, 'linkLocalTaskToFeishu / applyLinkLocalTaskToFeishu 必须存在')

function harness(options = {}) {
  const calls = []
  const localTask = {
    id: 'local-a', origin: 'local', title: '📄 本地任务', description: '说明',
    priority: 'P1', expectedAt: Date.now() + 86_400_000, startTs: 1_700_000_000_000, dueTs: 1_700_100_000_000,
    no: 0, tasklistGuid: '', listName: '', members: [], customFields: [], docs: [],
    meta: { workspace: '演示项目' }, sessionId: 's1', started: true, startedAt: 1, bindings: {},
  }
  const state = {
    tasks: [localTask, { id: 'g2', title: '另一条飞书任务' }],
    relations: [{ from: 'local-a', to: 'g2', kind: 'depends_on', source: 'manual', createdAt: 1 }],
    bindings: { 'local-a': { sessionId: 's1', started: true } },
    suspensions: { 'local-a': { active: false } },
    workspaceLinks: { 'local-a': { id: 'w1', path: '/tmp/demo', title: '演示项目' } },
    workspaceWrites: { 'local-a': { pending: true, title: '演示项目', revision: 1 } },
    relationSync: { 'local-a': { pending: true } },
    schedules: { 'local-a': { spec: { kind: 'at', at: Date.now() + 1000 } } },
    delayAttributions: { 'local-a': { reason: '旧归因' } },
    delayAttempts: { 'local-a': { at: 1 } },
    organizeSuggestions: { b1: { items: [{ id: 'i1', from: 'local-a', to: 'g2' }] } },
  }
  const impl = {
    createTask: async (_settings, input) => {
      calls.push(['create', input])
      if (options.createFails) return { ok: false, unknownDelivery: options.unknown !== false, detail: 'network' }
      return options.createResult || { ok: true, guid: 'g-new', tasklistGuid: 'list' }
    },
    actions: async (_settings, actions) => {
      calls.push(['actions', actions])
      return {
        ok: true,
        actions: actions.map((action) => action.op === 'task_get'
          ? { op: 'task_get', ok: true, task: { task_id: 't42', url: 'https://x.feishu.cn/task/g-new' } }
          : { op: action.op, ok: true }),
      }
    },
    updateTask: async (_settings, guid, patch) => { calls.push(['update', guid, patch]); return { ok: true } },
  }
  const ledgerRows = new Map()
  const taskCreationLedger = {
    async begin(request) {
      const prev = ledgerRows.get(request.key)
      if (prev?.status === 'done') return { ok: true, reused: true, receipt: { ...prev } }
      if (prev && ['prepared', 'sending', 'created', 'partial', 'unknown'].includes(prev.status)) return { ok: false, receipt: { ...prev }, error: 'unresolved' }
      const row = { ...request, status: 'prepared' }
      ledgerRows.set(request.key, row)
      return { ok: true, receipt: { ...row } }
    },
    async sending(key) { const row = ledgerRows.get(key); if (!row || row.status !== 'prepared') return { ok: false, error: 'bad state' }; row.status = 'sending'; return { ok: true, receipt: { ...row } } },
    async created(key, data) { const row = ledgerRows.get(key); if (!row || row.status !== 'sending') return { ok: false, error: 'bad state' }; Object.assign(row, { status: 'created', ...data }); return { ok: true, receipt: { ...row } } },
    async fail(key, { definitive = false, error } = {}) { const row = ledgerRows.get(key); if (!row || row.status !== 'sending') return { ok: false, error: 'bad state' }; row.status = definitive ? 'failed' : 'unknown'; row.error = error; return { ok: true, receipt: { ...row } } },
    async finish(key, result) { const row = ledgerRows.get(key); if (!row || !['created', 'partial'].includes(row.status)) return { ok: false, error: 'bad state' }; row.status = 'done'; row.result = result; return { ok: true, receipt: { ...row } } },
    async markPartial(key, error) { const row = ledgerRows.get(key); if (!row) return { ok: false, error: 'missing' }; row.status = 'partial'; row.error = error; return { ok: true, receipt: { ...row } } },
  }
  const context = {
    state,
    settings: { taskMode: options.taskMode || 'feishu', cliBackend: 'A', managedTasklist: { guid: 'list', name: 'DSH' }, taskFields: { workspace: '工作区', eta: '预期完成' } },
    localMode: () => (options.taskMode || 'feishu') === 'local',
    isLocalTask,
    remapTaskId,
    backend: () => impl,
    ensureManagedTasklist: async () => (options.listFails ? { ok: false, error: '清单没建出来' } : { ok: true, guid: 'list' }),
    defaultsFromState: () => ({ assignee: 'ou_self', tasklistGuid: 'list' }),
    stripTaskNo: (text) => String(text || '').replace(/^T\d+-/, ''),
    decorateTitle: (raw, task) => (task && task.no ? 'T' + task.no + '-' + raw : raw),
    feishuTaskNo: (id) => Number(String(id || '').replace(/^t/, '')) || 0,
    asString: (value) => (value == null ? '' : String(value)),
    nowMs: Date.now,
    log: () => {},
    ctx: {},
    setTaskPriority: async () => ({ ok: true }),
    writeEtaToFeishu: async () => ({ ok: true }),
    writeWorkspaceField: async () => ({ ok: true }),
    writeTaskRelations: async () => ({ ok: true }),
    renameSession: async () => ({ ok: true }),
    persistState: async () => { calls.push(['persist']) },
    activityFeed: { changed: () => {} },
    taskCreationLedger,
    /* 生产里是 engine 内的 const；VM 抽取只拿到函数体，这里补一个同形状的 Map。 */
    linkFlights: new Map(),
  }
  vm.createContext(context)
  vm.runInContext(wrapper + '\n' + fn, context)
  return { context, calls, state, localTask }
}

let failed = 0
const check = (name, fnCheck) => {
  try { fnCheck(); console.log('  ok  ' + name) } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 6).map((line) => '       ' + line).join('\n'))
  }
}

/* 1. 成功：id 换成 guid，8 张表和关系一起搬，飞书侧字段尽量推。 */
{
  const { context, calls, state } = harness()
  const result = await context.linkLocalTaskToFeishu('local-a')
  check('链接成功：返回新 id 与旧 id', () => {
    assert.equal(result.ok, true, result.error)
    assert.equal(result.taskId, 'g-new')
    assert.equal(result.previousId, 'local-a')
    assert.equal(result.no, 42)
  })
  const task = state.tasks.find((item) => item.id === 'g-new')
  check('任务：id 换成飞书 guid，origin 改成 feishu，编号/清单/标题来自飞书', () => {
    assert.ok(task, '任务没有换 id')
    assert.equal(task.origin, 'feishu')
    assert.equal(task.no, 42)
    assert.equal(task.feishuTaskId, 't42')
    assert.equal(task.tasklistGuid, 'list')
    assert.equal(task.creationPending, false)
    assert.ok(task.title.startsWith('T42-'), task.title)
    assert.equal(task.url, 'https://x.feishu.cn/task/g-new')
  })
  check('关系与所有按 id 存表的引用都搬到新 id', () => {
    assert.equal(state.tasks.some((item) => item.id === 'local-a'), false)
    assert.equal(state.relations[0].from, 'g-new')
    for (const table of ['bindings', 'suspensions', 'workspaceLinks', 'workspaceWrites', 'relationSync', 'schedules', 'delayAttributions', 'delayAttempts']) {
      assert.equal(state[table]['local-a'], undefined, table + ' 还留着旧 key')
      assert.ok(state[table]['g-new'], table + ' 没搬过去')
    }
    assert.equal(state.organizeSuggestions.b1.items[0].from, 'g-new')
  })
  check('飞书侧调用：create（无 T 号的标题）、task_get、时间写回、改名', () => {
    const create = calls.find((row) => row[0] === 'create')
    assert.ok(create)
    assert.equal(create[1].summary, '📄 本地任务')
    assert.equal(create[1].tasklistGuid, 'list')
    assert.ok(calls.some((row) => row[0] === 'actions' && row[1].some((a) => a.op === 'task_get')))
    assert.ok(calls.some((row) => row[0] === 'actions' && row[1].some((a) => a.op === 'set_task_time' && a.due)))
    assert.ok(calls.some((row) => row[0] === 'update' && row[1] === 'g-new' && /T42-/.test(row[2].summary)))
  })
}

/* 2. 本地模式下拒绝。 */
{
  const { context, calls, state } = harness({ taskMode: 'local' })
  const result = await context.linkLocalTaskToFeishu('local-a')
  check('本地模式：拒绝链接，任务不动', () => {
    assert.equal(result.ok, false)
    assert.match(result.error, /本地模式/)
    assert.equal(calls.length, 0)
    assert.equal(state.tasks[0].id, 'local-a')
  })
}

/* 3. 创建结果不明：不回滚、不改 id。 */
{
  const { context, state } = harness({ createFails: true, unknown: true })
  const result = await context.linkLocalTaskToFeishu('local-a')
  check('创建结果不明：报 unknownDelivery，本地任务保留', () => {
    assert.equal(result.ok, false)
    assert.equal(result.unknownDelivery, true)
    assert.equal(state.tasks[0].id, 'local-a')
  })
  const retry = await context.linkLocalTaskToFeishu('local-a')
  check('创建结果不明：重试被回执保护拦截，不重复创建', () => {
    assert.equal(retry.ok, false)
    assert.equal(retry.unknownDelivery, true)
    assert.match(retry.error, /不会重复创建/)
  })
}

/* 4. 飞书返回的 guid 已在本地：不覆盖已有任务。 */
{
  const { context, state } = harness({ createResult: { ok: true, guid: 'g2', tasklistGuid: 'list' } })
  const result = await context.linkLocalTaskToFeishu('local-a')
  check('guid 冲突：拒绝覆盖，本地任务保留', () => {
    assert.equal(result.ok, false)
    assert.match(result.error, /已经在本地快照里/)
    assert.equal(state.tasks.find((item) => item.id === 'local-a').id, 'local-a')
    assert.equal(state.tasks.find((item) => item.id === 'g2').id, 'g2')
  })
}

/* 5. 已经是飞书任务：不重复链接。 */
{
  const { context } = harness()
  const result = await context.linkLocalTaskToFeishu('g2')
  check('飞书任务：拒绝重复链接', () => {
    assert.equal(result.ok, false)
    assert.match(result.error, /已经在飞书里/)
  })
}

/* 6. 清单没就绪：不创建。 */
{
  const { context, calls } = harness({ listFails: true })
  const result = await context.linkLocalTaskToFeishu('local-a')
  check('清单未就绪：不创建飞书任务', () => {
    assert.equal(result.ok, false)
    assert.match(result.error, /任务清单未就绪/)
    assert.equal(calls.some((row) => row[0] === 'create'), false)
  })
}

/* 7. 并发链接：单飞，只建一条飞书任务。 */
{
  const { context, calls } = harness()
  const results = await Promise.all([context.linkLocalTaskToFeishu('local-a'), context.linkLocalTaskToFeishu('local-a')])
  check('并发链接：只创建一次，两次拿到同一个回执', () => {
    assert.equal(calls.filter((row) => row[0] === 'create').length, 1)
    assert.equal(results[0].ok, true)
    assert.deepEqual(results[0], results[1])
  })
}

if (failed) {
  console.log('\nLOCAL_MODE_LINK_FAILED: ' + failed)
  process.exit(1)
}
console.log('\nLOCAL_MODE_LINK_OK')
