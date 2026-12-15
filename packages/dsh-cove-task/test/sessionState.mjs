#!/usr/bin/env node
/**
 * 会话状态两件事：
 *  1. 谁在看谁清 —— markSessionSeen 省略 turn 时用宿主当前轮次，且「正在跑」不清；
 *  2. 卡住要能被看见 —— sampleSessionPending 把「等审批 / 等回话」采出来（observeState.pendingInput）。
 *
 * 用生产的两个函数（从 index.js 抽取），sessionController / agents 全是假实现。
 *
 * Run: node packages/dsh-cove-task/test/sessionState.mjs
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const extract = (name) => {
  const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([^]*?\\n  }'))
  assert.ok(match, name)
  return match[0]
}

const flat = (value) => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value)

function harness({ live = [], pending = {}, observeThrows = false } = {}) {
  const calls = []
  const liveMap = new Map(live.map(([id, kind, turn]) => [id, { kind, turn }]))
  const sessionPending = new Map()
  const state = { sessionSeen: {} }
  const sessions = {
    observeState: async ({ sessionId }) => {
      calls.push(['observe', sessionId])
      if (observeThrows) throw new Error('boom')
      return { pendingInput: pending[sessionId] || [] }
    },
  }
  const ctx = {
    asString: (value) => (value == null ? '' : String(value)),
    service: (_ctx, name) => (name === 'sessionController' ? sessions : undefined),
    liveSessionState: () => liveMap,
    sessionPending,
    state,
    activityFeed: { changed: () => calls.push(['changed']) },
    persistState: async () => calls.push(['persist']),
    log: () => {},
    ctx: {},
  }
  vm.createContext(ctx)
  vm.runInContext([extract('markSessionSeen'), extract('sampleSessionPending')].join('\n'), ctx)
  return { ctx, calls, state, sessionPending, liveMap }
}

// ① 用宿主当前的 status 驱动活动快照；轮次事件只能推进未读水位。
{
  const agent = { id: 's1', status: 'idle', phase: { kind: 'running', turn: 1 }, isRunning: true }
  const agents = [agent]
  const ctx = vm.createContext({
    state: { tasks: [{ sessionId: 's1' }] }, ctx: {}, lifecycleDisposed: false,
    service: (_ctx, name) => name === 'agents' ? { list: () => agents } : undefined,
    activityTurns: new Map(), sessionPending: new Map(), activityFeed: { changed() {} },
  })
  vm.runInContext(['liveSessionState', 'activitySessions', 'noteActivityTurn'].map(extract).join('\n'), ctx)
  assert.equal(ctx.activitySessions()[0].phase, 'idle', 'canonical status wins against legacy flags')
  agent.status = 'running'
  ctx.noteActivityTurn('s1', 2, true)
  ctx.sessionPending.set('s1', 'approval')
  assert.deepEqual(flat(ctx.activitySessions()[0]), { id: 's1', alive: true, phase: 'running', turn: 2, unread: false, pending: 'approval' })
  agent.status = 'idle'
  ctx.sessionPending.clear()
  ctx.noteActivityTurn('s1', 1, false)
  assert.deepEqual(flat(ctx.activitySessions()[0]), { id: 's1', alive: true, phase: 'idle', turn: 2, unread: true, pending: '' })
  agents.length = 0
  assert.equal(ctx.activitySessions()[0].alive, false, 'old turn data cannot resurrect a disposed agent')
}

let failed = 0
const check = async (name, run) => {
  try { await run(); console.log('  ok  ' + name) } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 6).map((line) => '       ' + line).join('\n'))
  }
}

await check('看的那条会话：按宿主当前轮次清未读', async () => {
  const { ctx, state, calls } = harness({ live: [['s1', 'idle', 7]] })
  assert.deepEqual(flat(await ctx.markSessionSeen('s1')), { ok: true, turn: 7 })
  assert.equal(state.sessionSeen.s1, 7)
  assert.ok(calls.some(([kind]) => kind === 'persist'), '水位变了要落盘')
})

await check('正在跑的会话不清（跑完才算一条新回复）', async () => {
  const { ctx, state } = harness({ live: [['s1', 'running', 7]] })
  assert.deepEqual(flat(await ctx.markSessionSeen('s1')), { ok: true, skipped: true })
  assert.equal(state.sessionSeen.s1, undefined)
})

await check('已经清过的不重复落盘', async () => {
  const { ctx, calls } = harness({ live: [['s1', 'idle', 5]] })
  await ctx.markSessionSeen('s1', 5)
  calls.length = 0
  assert.deepEqual(flat(await ctx.markSessionSeen('s1')), { ok: true, skipped: true })
  assert.deepEqual(calls, [], '没有新轮次就不该再写盘')
})

await check('没加载的会话：不该凭空调水位', async () => {
  const { ctx, state } = harness()
  assert.deepEqual(flat(await ctx.markSessionSeen('gone')), { ok: true, skipped: true })
  assert.deepEqual(state.sessionSeen, {})
})

await check('采「在等谁」：审批 / 提问 / 其他，变了才推', async () => {
  const { ctx, sessionPending, calls } = harness({
    live: [['a', 'running', 1], ['b', 'idle', 2], ['c', 'idle', 3]],
    pending: { a: ['approval'], b: ['question', 'other'], c: [] },
  })
  assert.equal(await ctx.sampleSessionPending(), true)
  assert.deepEqual([...sessionPending.entries()].sort(), [['a', 'approval'], ['b', 'question']])
  assert.ok(calls.some(([kind]) => kind === 'changed'), '变了要推 SSE')

  calls.length = 0
  assert.equal(await ctx.sampleSessionPending(), false, '没变就别推')
  assert.deepEqual(calls.filter(([kind]) => kind === 'changed'), [])
})

await check('没人等了：黄点要自己消失', async () => {
  const { ctx, sessionPending } = harness({ live: [['a', 'idle', 1]], pending: { a: ['approval'] } })
  assert.equal(await ctx.sampleSessionPending(), true)
  assert.equal(sessionPending.get('a'), 'approval')
  /* 下一轮宿主已经没人等了 */
  const second = harness({ live: [['a', 'idle', 1]], pending: {} })
  second.sessionPending.set('a', 'approval')
  assert.equal(await second.ctx.sampleSessionPending(), true)
  assert.equal(second.sessionPending.size, 0)
})

await check('宿主没有 observeState / 读失败：安静地当作没人等', async () => {
  const { ctx } = harness({ live: [['a', 'idle', 1]], observeThrows: true })
  assert.equal(await ctx.sampleSessionPending(), false)
})

if (failed) {
  console.error('\nsessionState.mjs: ' + failed + ' failed')
  process.exit(1)
}
console.log('\nsessionState.mjs: 7 passed, 0 failed')
