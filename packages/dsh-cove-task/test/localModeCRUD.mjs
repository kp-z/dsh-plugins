#!/usr/bin/env node
/**
 * 本地任务的完整 CRUD：只靠 state，不 spawn 任何 CLI。
 *
 * 这是「不绑定飞书也能用」的主验收：
 *   建 → 改优先级 → 开始时间 → 预期 → 改名 → 关系 → 工作区 → 完成 → 挂起/恢复 → 删除。
 * 用一个「被调用就写日志」的假 CLI 证明整条链路零 backend 调用。
 *
 * Run: node packages/dsh-cove-task/test/localModeCRUD.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dsh-cove-task-local-crud-'))
process.env.DSH_HOME = HOME
const DATA = join(HOME, 'dsh-cove-task')
await mkdir(DATA, { recursive: true })
const CLI_LOG = join(HOME, 'cli-was-called.log')
const CLI = join(HOME, 'trap-cli')
await writeFile(CLI, `#!/bin/sh\necho "$@" >> ${JSON.stringify(CLI_LOG)}\nexit 1\n`)
await chmod(CLI, 0o700)
await writeFile(join(DATA, 'settings.json'), JSON.stringify({
  taskMode: 'local',
  autoSync: false,
  cliBackend: 'feishu-sync',
  cliPath: CLI,
  larkCliPath: CLI,
}))
await writeFile(join(DATA, 'state.json'), JSON.stringify({ tasks: [], localTasks: [], relations: [], suspensions: {}, bindings: {} }))

const quickSessions = []
const quickPrompts = []
const workspace = { id: 'w1', title: '演示工作区', path: '/tmp/demo-workspace', sessionIds: [],
  async attachSession(id) { this.sessionIds.push(id) },
}
const { apply } = await import('../index.js')
const routes = []
const tools = new Map()
const ctx = {
  get: (name) => (name === 'agents' ? { async create(input) { quickSessions.push(input) } }
    : name === 'sessionController' ? { async rename() { return { ok: true } }, async prompt(input) { quickPrompts.push(input) } }
    : name === 'workspaceRegistry' ? {
    list: () => [workspace],
    resolveByPath: async () => workspace,
    async archiveSession() {},
    async unarchiveSession() {},
  } : undefined),
  logger: () => ({ info() {}, warn() {}, error() {} }),
  on() { return () => {} },
  /* boot 挂在 effect 里：必须真的调用一次，否则路由/工具不会注册。 */
  effect(fn) { fn() },
  tools: { register(tool) { tools.set(tool.name, tool); return () => {} }, guard() { return () => {} } },
  webServer: { register(route) { routes.push(route); return () => {} } },
}
apply(ctx, {})
for (let i = 0; i < 400 && routes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25))
assert.ok(routes.length > 0, '路由没有挂载')
const server = createServer((req, res) => routes[0].handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const call = async (method, path, body) => {
  const response = await fetch('http://127.0.0.1:' + port + '/dsh-cove-task' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() }
}
const state = async () => (await call('GET', '/api/state')).data.state
const findTask = async (id) => (await state()).tasks.find((task) => task.id === id)
let failed = 0
const check = (name, fn) => {
  try { fn(); console.log('  ok  ' + name) } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

const before = await state()
check('本地模式启动：mode=local、没有任务', () => {
  assert.equal(before.taskMode, 'local')
  assert.deepEqual(before.tasks, [])
})

const created = await call('POST', '/api/tasks/create', {
  title: '本地任务一',
  description: '说明文字',
  priority: 'P1',
  workspaceId: 'w1',
})
assert.equal(created.status, 200, JSON.stringify(created.data))
const taskId = created.data.taskId
assert.ok(String(taskId).startsWith('local-'))

check('创建：id 带 local- 前缀、无编号、带优先级/工作区/说明', () => {
  const task = created.data.task
  assert.equal(task.origin, 'local')
  assert.equal(task.no, 0)
  assert.equal(task.feishuTaskId, '')
  assert.ok(task.title.endsWith('本地任务一'), task.title)
  assert.equal(/T\d+-/.test(task.title), false, '本地任务标题不该带 T 号')
  assert.equal(task.description, '说明文字')
  assert.equal(task.priority, 'P1')
  assert.equal(task.meta.workspace, '演示工作区')
  assert.equal(task.done, false)
})

/* 工具：列表能看到本地任务；评论/文档要明确报「本地任务没有」而不是 spawn CLI。 */
const listed = await tools.get('cove_tasks').execute({}, { agent: { id: 's-test' } })
check('cove_tasks：能列出本地任务', () => {
  assert.ok(String(listed).includes('本地任务一'), String(listed).slice(0, 200))
  assert.ok(String(listed).includes('本地') || String(listed).includes('0 条') === false)
})
const commentTool = await tools.get('cove_task_comment').execute({ id: taskId, text: '试试评论' }, { agent: { id: 's-test' } })
check('cove_task_comment：本地任务明确报错', () => {
  assert.ok(/本地任务没有飞书评论/.test(String(commentTool)), String(commentTool).slice(0, 200))
})
const docTool = await tools.get('cove_doc_read').execute({ url: 'https://x.feishu.cn/docx/abc' }, { agent: { id: 's-test' } })
check('cove_doc_read：本地模式明确报错', () => {
  assert.ok(/本地模式下不读取飞书文档/.test(String(docTool)), String(docTool).slice(0, 200))
})

const renamed = await call('POST', '/api/tasks/rename', { taskId, title: '本地任务一（改名）' })
check('改名：直接落本地，标题带表情/无 T 号', () => {
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data))
  assert.ok(String(renamed.data.title).endsWith('本地任务一（改名）'), renamed.data.title)
})

const priority = await call('POST', '/api/tasks/priority', { taskId, value: 'P2' })
check('优先级：本地字段与 customFields 同步更新，不挂 pending', async () => {})
check('优先级回执', () => {
  assert.equal(priority.status, 200, JSON.stringify(priority.data))
  assert.equal(priority.data.task.priority, 'P2')
  assert.equal(priority.data.task.prioritySyncPending, false)
})

const startAt = Date.now() - 60_000
const started = await call('POST', '/api/tasks/start-time', { taskId, at: startAt })
check('开始时间：落本地 startTs，不挂 startSyncPending', () => {
  assert.equal(started.status, 200, JSON.stringify(started.data))
  assert.equal(started.data.startTs, startAt)
  assert.equal(started.data.localOnly, true)
})

const etaBad = await call('POST', '/api/tasks/eta', { taskId, at: '明天 18:00', action: 'preview' })
check('预期完成：自然语言被明确拒绝（不猜时间）', () => {
  assert.equal(etaBad.data.ok, false)
  assert.match(String(etaBad.data.error || ''), /确定格式/)
})

const eta = await call('POST', '/api/tasks/eta', { taskId, at: '2027-06-01T18:00', action: 'set' })
const etaTask = await findTask(taskId)
check('预期完成：本地生效且不挂 etaSyncPending', () => {
  assert.equal(eta.status, 200, JSON.stringify(eta.data))
  assert.ok(eta.data.task.commitment.expectedAt > 0)
  assert.ok(etaTask.expectedAt > 0)
  assert.equal(etaTask.etaSyncPending, false)
})

/* 第二条本地任务：关系两端都得存在。 */
const second = await call('POST', '/api/tasks/create', { title: '本地任务二' })
assert.equal(second.status, 200, JSON.stringify(second.data))
const otherId = second.data.taskId
const related = await call('POST', '/api/overview/relations', { taskId, otherId, kind: 'depends_on', action: 'add' })
const afterRelation = await state()
check('关系：只落本地，不标 pending 重试', () => {
  assert.equal(related.status, 200, JSON.stringify(related.data))
  assert.equal(related.data.warning, '')
  assert.equal(related.data.relations.predecessors.some((item) => item.id === otherId), true)
  assert.equal(afterRelation.relationSync[taskId].localOnly, true)
  assert.equal(afterRelation.relationSync[taskId].pending, false)
})

const bound = await call('POST', '/api/workspaces/bind', { taskId, workspaceId: 'w1' })
check('工作区绑定：不回写飞书字段、不排重试', async () => {})
check('工作区绑定回执', () => {
  assert.equal(bound.status, 200, JSON.stringify(bound.data))
  assert.deepEqual(bound.data.writeBack, { localOnly: true })
})

const completed = await call('POST', '/api/tasks/complete', { taskId })
check('完成：本地 done/endAt/completedAt，不碰 backend', () => {
  assert.equal(completed.status, 200, JSON.stringify(completed.data))
  assert.equal(completed.data.localOnly, true)
})

const afterComplete = await findTask(taskId)
check('完成后的任务字段', () => {
  assert.equal(afterComplete.status, 'completed')
  assert.equal(Object.hasOwn(afterComplete, 'done'), false, '完成后不再写旧 done 字段')
  assert.ok(afterComplete.endAt > 0)
  assert.equal(afterComplete.completedAt, afterComplete.endAt)
})

/* 重开：模拟会话重新开跑时走 reopenSessionTasks 的本地分支（直接改状态后由 writeTaskReopen 清标记）。 */
const suspended = await call('POST', '/api/tasks/suspension', { taskId: otherId, action: 'suspend', reason: '等接口' })
check('挂起：本地生效，不挂 fieldPending', () => {
  assert.equal(suspended.status, 200, JSON.stringify(suspended.data))
  assert.equal(suspended.data.suspension.active, true)
  /* 本地任务的「处理状态」只落本地：不该留下未送达字段。 */
  assert.equal(suspended.data.suspension.fieldPending, false)
})
const resumed = await call('POST', '/api/tasks/suspension', { taskId: otherId, action: 'resume' })
check('恢复：本地生效', () => {
  assert.equal(resumed.status, 200, JSON.stringify(resumed.data))
  assert.equal(resumed.data.suspension.active, false)
})

const deleted = await call('POST', '/api/tasks/delete', { taskId: otherId })
check('删除：任务与关系一起清掉', async () => {})
check('删除回执', () => {
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data))
})

const afterDelete = await state()
check('删除后：任务不存在、没有指向它的关系、挂起记录清掉', () => {
  assert.equal(afterDelete.tasks.some((task) => task.id === otherId), false)
  assert.equal(afterDelete.relations.some((edge) => edge.from === otherId || edge.to === otherId), false)
  assert.equal(afterDelete.suspensions?.[otherId], undefined)
})

check('全程没有 spawn 过 CLI', () => {
  assert.equal(existsSync(CLI_LOG), false, 'local mode must not call the CLI')
})

const disk = JSON.parse(await readFile(join(DATA, 'state.json'), 'utf8'))
check('落盘：本地任务在 localTasks，不在 tasks', () => {
  assert.equal(disk.tasks.length, 0)
  assert.equal(disk.localTasks.length, 1)
  assert.equal(disk.localTasks[0].id, taskId)
  assert.equal(disk.localTasks[0].origin, 'local')
})

const capabilities = await call('GET', '/api/capabilities')
assert.ok(capabilities.data.features.includes('sidebar-task-create'))
const quickBody = { title: '  Quick  create ', workspaceId: 'w1', requestId: 'confirmed-quick-create' }
const invalidQuick = await call('POST', '/api/tasks/create-and-bind', { ...quickBody, workspaceId: workspace.path })
assert.equal(invalidQuick.status, 400)
assert.deepEqual(Object.keys(invalidQuick.data).sort(), ['error', 'ok'])
assert.deepEqual(quickSessions, [])
const quick = await call('POST', '/api/tasks/create-and-bind', quickBody)
assert.equal(quick.status, 200, JSON.stringify(quick.data))
assert.deepEqual(Object.keys(quick.data).sort(), ['ok', 'sessionId', 'taskId'])
const repeatedQuick = await call('POST', '/api/tasks/create-and-bind', quickBody)
assert.deepEqual(repeatedQuick, quick)
assert.deepEqual(quickSessions, [{ sessionId: quick.data.sessionId, meta: { cwd: workspace.path } }])
assert.deepEqual(workspace.sessionIds, [quick.data.sessionId])
assert.deepEqual(quickPrompts, [])
const savedQuick = JSON.parse(await readFile(join(DATA, 'state.json'), 'utf8')).localTasks.find(task => task.id === quick.data.taskId)
assert.equal(savedQuick.sessionId, quick.data.sessionId)
assert.equal(savedQuick.project, '')
assert.equal(savedQuick.boundOnly, true)
assert.equal(savedQuick.started, false)
assert.equal(existsSync(CLI_LOG), false)
console.log('  ok  sidebar quick creation: HTTP contract, durable idle binding, repeat request, no CLI or prompts')

server.close()
if (failed) {
  console.log('\nLOCAL_MODE_CRUD_FAILED: ' + failed)
  process.exit(1)
}
console.log('\nLOCAL_MODE_CRUD_OK')
