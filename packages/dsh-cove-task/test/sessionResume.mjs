#!/usr/bin/env node
/**
 * 会话唤醒：DSH 重启后 agent 都关了，会话还在磁盘上。
 *
 * 从卡片点「打开会话」时只切视图不会加载会话 —— 表现就是「卡片点开的会话没开工，
 * 要点侧栏里的会话才会加载」。所以跳视图之前先叫 resumeSession 把会话加载回来。
 *
 * 用生产的 resumeSession（从 index.js 抽取）+ 假 agents / 假记录，不碰真宿主。
 *
 * Run: node packages/dsh-cove-task/test/sessionResume.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const fn = source.match(/  async function resumeSession\([^]*?\n  }/)
assert.ok(fn, 'resumeSession 必须存在')

function harness({ live = false, record = { session: { cwd: '/work/demo' } }, createError, exists = true } = {}) {
  const calls = []
  const agents = {
    get: () => (live ? { id: 's1' } : undefined),
    create: async (input) => {
      calls.push(['create', input])
      if (createError) throw new Error(createError)
    },
  }
  const ctx = {
    asString: (value) => (value == null ? '' : String(value)),
    service: (_ctx, name) => ({
      agents,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' }) },
    })[name],
    ctx: {},
    log: () => {},
    readSessionRecord: async () => record,
    sessionExists: async () => exists,
    attachSessionToWorkspace: async (id, cwd) => { calls.push(['attach', id, cwd]) },
  }
  vm.createContext(ctx)
  vm.runInContext(fn[0], ctx)
  return { resume: (id) => ctx.resumeSession(id), calls }
}

/* vm 里造出来的对象换了个 realm，deepEqual 会因为原型不同判不等：先拍平成普通对象。 */
const flat = (value) => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value)

let failed = 0
const check = async (name, run) => {
  try { await run(); console.log('  ok  ' + name) } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 6).map((line) => '       ' + line).join('\n'))
  }
}

await check('新建会话已加载但未写历史：直接打开，不改归档', async () => {
  const { resume, calls } = harness({ live: true, record: null })
  assert.deepEqual(flat(await resume('s1')), { ok: true, already: true })
  assert.deepEqual(calls, [])
})

await check('重启后没加载的会话：按会话头里的 cwd 挂回项目再加载回来', async () => {
  const { resume, calls } = harness()
  assert.deepEqual(flat(await resume('s1')), { ok: true, loaded: true })
  assert.deepEqual(flat(calls), [
    ['attach', 's1', '/work/demo'],
    ['create', { sessionId: 's1', meta: { cwd: '/work/demo' }, agentOptions: { provider: 'p', model: 'm', reasoningEffort: 'high' } }],
  ])
})

await check('缺少原会话记录：不创建空会话', async () => {
  const { resume, calls } = harness({ record: null })
  assert.match((await resume('s1')).error, /未找到原会话记录/)
  assert.deepEqual(calls, [])
})

/* 有些宿主用拒绝重复 create 表示「会话记录已存在」；卡片恢复必须保持幂等。 */
await check('宿主拒绝重复 create 但原记录仍在：恢复可继续切换', async () => {
  const { resume } = harness({ createError: 'session already exists', exists: true })
  assert.deepEqual(flat(await resume('s1')), { ok: true, already: true })
})

await check('已有历史但宿主加载失败：如实报错', async () => {
  const { resume } = harness({ createError: 'boom' })
  const result = await resume('s1')
  assert.equal(result.ok, false)
  assert.match(result.error, /会话加载失败/)
})

await check('空 id：直接拒绝，不问宿主', async () => {
  const { resume, calls } = harness()
  assert.equal((await resume('  ')).ok, false)
  assert.deepEqual(flat(calls), [])
})

if (failed) {
  console.error('\nsessionResume.mjs: ' + failed + ' failed')
  process.exit(1)
}
console.log('\nsessionResume.mjs: 6 passed, 0 failed')