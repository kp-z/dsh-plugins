#!/usr/bin/env node
/**
 * 飞书模式下的同步不能吞掉本地任务。
 *
 * 场景：本地模式建过任务，后来连上飞书切回飞书模式。同步只应该替换「飞书任务」，
 * 本地任务必须原样保留；落盘仍然分两把 key。
 *
 * 离线：假 feishu-sync-cli 只回 task list，不碰真飞书。
 * Run: node packages/dsh-cove-task/test/localModeSync.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = await mkdtemp(join(tmpdir(), 'dsh-cove-task-local-sync-'))
process.env.DSH_HOME = HOME
const DATA = join(HOME, 'dsh-cove-task')
await mkdir(DATA, { recursive: true })
const LOG = join(HOME, 'cli.log')
const CLI = join(HOME, 'fake-feishu-sync-cli')
const REMOTE = [
  { guid: 'g-remote', task_id: 't100', summary: '远端任务', description: '', completed_at: '0', created_at: '1700000000', members: [], custom_fields: [], tasklists: [], status: 'todo' },
]
await writeFile(CLI, `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(args) + '\\n')
if (args[0] === 'version') { console.log('feishu-sync 0.0.0-offline'); process.exit(0) }
if (args[0] === 'task' && args[1] === 'list') { console.log(JSON.stringify(${JSON.stringify(REMOTE)})); process.exit(0) }
console.error('offline fixture: unsupported ' + args.join(' '))
process.exit(1)
`)
await chmod(CLI, 0o700)
await writeFile(join(DATA, 'settings.json'), JSON.stringify({
  taskMode: 'feishu',
  autoSync: false,
  cliBackend: 'feishu-sync',
  cliPath: CLI,
  managedTasklist: { enabled: false, name: 'DSH 任务', guid: '' },
  comments: { enabled: false },
}))
const base = { done: false, members: [], customFields: [], meta: {}, docs: [] }
await writeFile(join(DATA, 'state.json'), JSON.stringify({
  tasks: [{ ...base, id: 'g-old', title: '旧飞书任务', origin: 'feishu' }],
  localTasks: [{ ...base, id: 'local-a', title: '本地任务', origin: 'local', priority: 'P1' }],
  relations: [{ from: 'local-a', to: 'g-old', kind: 'depends_on', source: 'manual', createdAt: 1 }],
  suspensions: {},
  bindings: {},
}))

const { apply } = await import('../index.js')
const routes = []
/* 给一个空的工作区登记表：applyTaskSync 末尾会等它（awaitService 默认要等 15 秒）。 */
const registry = { list: () => [], resolveByPath: async () => undefined, async archiveSession() {}, async unarchiveSession() {} }
const ctx = {
  get: (name) => (name === 'workspaceRegistry' ? registry : undefined),
  logger: () => ({ info() {}, warn() {}, error() {} }),
  on() { return () => {} },
  effect(fn) { fn() },
  tools: { register() { return () => {} }, guard() { return () => {} } },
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
const until = async (fn, ms = 30000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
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

const before = await state()
check('飞书模式启动：本地任务是本地来源', () => {
  const local = before.tasks.find((task) => task.id === 'local-a')
  assert.equal(local.origin, 'local')
  const remote = before.tasks.find((task) => task.id === 'g-old')
  assert.equal(remote.origin, 'feishu')
})

const sync = await call('POST', '/api/sync')
assert.equal(sync.status, 200, JSON.stringify(sync.data))
await until(async () => {
  const current = await state()
  return current.syncing === false && Boolean(current.syncHistory?.[0]?.finishedAt)
})

const after = await state()
check('同步后：远端任务进来', () => {
  assert.ok(after.tasks.some((task) => task.id === 'g-remote'))
})
check('同步后：本地任务原样保留（字段不丢）', () => {
  const local = after.tasks.find((task) => task.id === 'local-a')
  assert.ok(local, 'local task disappeared after sync')
  assert.equal(local.origin, 'local')
  assert.equal(local.title, '本地任务')
  assert.equal(local.priority, 'P1')
})
check('跨来源关系仍在本地关系表里', () => {
  assert.ok(after.relations.some((edge) => edge.from === 'local-a' && edge.to === 'g-old'))
})

const disk = JSON.parse(await readFile(join(DATA, 'state.json'), 'utf8'))
check('落盘：飞书任务在 tasks、本地任务在 localTasks', () => {
  assert.deepEqual(disk.tasks.map((task) => task.id), ['g-remote'])
  assert.deepEqual(disk.localTasks.map((task) => task.id), ['local-a'])
})

const log = await readFile(LOG, 'utf8').catch(() => '')
check('CLI 没有被传过 local- 任务 id', () => {
  assert.equal(/local-a/.test(log), false, log.slice(0, 400))
})

server.close()
if (failed) {
  console.log('\nLOCAL_MODE_SYNC_FAILED: ' + failed)
  process.exit(1)
}
console.log('\nLOCAL_MODE_SYNC_OK')
