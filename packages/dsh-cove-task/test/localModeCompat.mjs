#!/usr/bin/env node
/**
 * 本地模式的兼容红线：
 *   1. 老 settings 没有 taskMode → 仍是飞书模式（升级不改变行为）；
 *   2. 老 state 没有 origin/localTasks → 任务按飞书任务加载；
 *   3. 只有本地任务时，绝不能把「tasks 为空」误判成新端口去继承旧状态文件；
 *   4. 落盘拆成 tasks / localTasks 两把 key，本地任务不会写进 tasks。
 *
 * 离线：假 ctx、不存在的 CLI 路径，不碰真飞书。
 * Run: node packages/dsh-cove-task/test/localModeCompat.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dsh-cove-task-local-compat-'))
process.env.DSH_HOME = HOME
const DATA = join(HOME, 'dsh-cove-task')
await mkdir(DATA, { recursive: true })
const CLI = join(HOME, 'nonexistent-feishu-sync-cli')
await writeFile(join(DATA, 'settings.json'), JSON.stringify({ autoSync: false, cliBackend: 'feishu-sync', cliPath: CLI }))
const base = { done: false, members: [], customFields: [], meta: {}, docs: [] }
await writeFile(join(DATA, 'state.json'), JSON.stringify({
  tasks: [{ ...base, id: 'g1', title: '飞书任务' }],
  localTasks: [{ ...base, id: 'local-a', title: '本地任务', origin: 'local' }],
  relations: [],
  suspensions: {},
  bindings: {},
}))
/* 旧端口状态文件：带绑定任务，正常情况下会被 adoptPreviousState 选中。
   只有本地任务时如果误判「tasks 为空」，这份文件的 legacy 任务就会顶掉本地任务。 */
await writeFile(join(DATA, 'state-9999.json'), JSON.stringify({
  tasks: [{ ...base, id: 'legacy', title: '旧端口任务', sessionId: 's-legacy' }],
}))

const { apply } = await import('../index.js')
const routes = []
const effects = []
const ctx = {
  get: () => undefined,
  logger: () => ({ info() {}, warn() {}, error() {} }),
  on() { return () => {} },
  effect(fn) { effects.push(fn()) },
  tools: { register() { return () => {} }, guard() { return () => {} } },
  webServer: { register(route) { routes.push(route); return () => {} } },
}
apply(ctx, {})
/* apply() 里的 boot 是异步的：等路由挂上再起服务，否则第一个请求会打在 undefined 上。 */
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
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('timeout')
}

let failed = 0
const check = (name, fn) => {
  try { fn(); console.log('  ok  ' + name) } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

let snapshot = null
await until(async () => {
  try {
    const res = await call('GET', '/api/state')
    if (res.status !== 200 || !res.data.ok) return false
    snapshot = res.data
    return Array.isArray(res.data.state?.tasks) && res.data.state.tasks.length > 0
  } catch { return false }
})

check('老 settings 没有 taskMode → 按飞书模式', () => {
  assert.equal(snapshot.settings.taskMode, 'feishu')
})

check('老 state 与 localTasks 合并：飞书任务 origin=feishu，本地任务 origin=local', () => {
  const byId = new Map(snapshot.state.tasks.map((task) => [task.id, task]))
  assert.equal(byId.get('g1')?.origin, 'feishu')
  assert.equal(byId.get('local-a')?.origin, 'local')
})

check('只有本地任务时不会继承旧端口状态文件', () => {
  assert.equal(snapshot.state.tasks.some((task) => task.id === 'legacy'), false)
})

check('/api/state 不重复暴露 localTasks', () => {
  assert.equal('localTasks' in snapshot.state, false)
})

/* 触发一次 persistState：dismiss 只改 isNew 然后落盘。 */
const dismissed = await call('POST', '/api/tasks/dismiss', { id: 'local-a' })
assert.equal(dismissed.status, 200)
await new Promise((resolve) => setTimeout(resolve, 300))
const disk = JSON.parse(await readFile(join(DATA, 'state.json'), 'utf8'))

check('落盘：飞书任务进 tasks，本地任务进 localTasks', () => {
  assert.deepEqual(disk.tasks.map((task) => task.id), ['g1'])
  assert.deepEqual(disk.localTasks.map((task) => task.id), ['local-a'])
})

check('落盘：本地任务不丢字段（isNew 已更新），origin 保留', () => {
  const local = disk.localTasks.find((task) => task.id === 'local-a')
  assert.equal(local.origin, 'local')
  assert.equal(local.isNew, false)
  assert.equal(local.title, '本地任务')
})

check('落盘：被继承风险挡住的 legacy 任务没有出现', () => {
  assert.equal(disk.tasks.some((task) => task.id === 'legacy'), false)
  assert.equal(disk.localTasks.some((task) => task.id === 'legacy'), false)
})

server.close()
effects.forEach((dispose) => { try { if (typeof dispose === 'function') dispose() } catch {} })
if (failed) {
  console.log('\nLOCAL_MODE_COMPAT_FAILED: ' + failed)
  process.exit(1)
}
console.log('\nLOCAL_MODE_COMPAT_OK')
