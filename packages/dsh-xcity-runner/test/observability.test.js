/**
 * 可观测三端点（W5 / task-83，流程 1–3）。
 *
 * ## 这个文件在钉什么
 *
 * 1. `/api/tasks` 的投影与过滤（世界是唯一真相；没有世界时是**结构完整的空态**，不是 404）；
 * 2. `/api/health` 在「全接上」与「全没接」两种情况下都不撒谎：读不到的字段为 null 并进 unknown；
 * 3. `/api/usage` 的**映射链**：日志目录 = 会话 id → 绑定表 → agents.json → 角色，
 *    映射不到的不丢：进 unmapped 且给原因。
 *
 * 用真 HTTP 服务器 + 真世界（不起 ticker）：这一层的活儿就是「解析 → 拼装 → 序列化」，
 * 用假的 req/res 等于把要测的东西替换掉了。
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { resolveConfig } from '../lib/config.js'
import { createPluginState } from '../lib/state.js'
import { createEventHub, createRuntime } from '../lib/runtime/index.js'
import { createHandler } from '../lib/routes/index.js'
import { createObservability } from '../lib/observability.js'
import { createTokenUsage } from '../lib/usage/token-usage.js'
import { step } from '../lib/sim/step.js'

const PREFIX = '/agent-world'
const HOUR = 60 * 60 * 1000
const NOW = Date.now()

const tempDirs = []
after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

async function tempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** 起一个真服务器，跑完关掉。 */
async function withServer(handler, fn) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn('http://127.0.0.1:' + String(port))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

/** 一个装了默认小镇、派了一套工单的世界（不起 ticker）。 */
function makeService() {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  return service
}

function makeHandler(deps) {
  return createHandler(PREFIX, { runtime: createRuntime({ service: deps.service, tickMs: 100 }), source: createEventHub(), tickMs: 100, ...deps })
}

/** 启停的假实现：health 只读它的三个布尔/数字，不需要真 ticker。 */
function lifecycleOf(running, paused) {
  return { status: () => ({ running, paused, tickMs: 100, autoStart: false, frontendUrl: null }) }
}

/** 造一篇会话日志：<home>/sessions/<slug>/<sessionId>/session.v4.jsonl。 */
async function writeSession(home, slug, sessionId, lines) {
  const dir = join(home, 'sessions', slug, sessionId)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8')
}

/** 一轮带 provider usage 的模型调用（含型号：报表要按角色报它）。 */
function turn(turnNo, time, model, usage) {
  return [
    { type: 'turn/start', time, data: { turn: turnNo } },
    { type: 'user/message', time, data: { turn: turnNo, content: [{ type: 'text', text: 'hello' }] } },
    {
      type: 'assistant/message',
      time,
      data: {
        turn: turnNo,
        message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], source: { kind: 'model', provider: 'mmt', model } },
        usage,
      },
    },
  ]
}

// ── 流程 1：任务列表 ────────────────────────────────────────────────────────

test('GET /api/tasks：世界里的工单原样可见，字段表固定', async () => {
  const service = makeService()
  service.ensureWorld()
  service.dispatch('task.quick-fix')
  const handler = makeHandler({ service })
  await withServer(handler, async (base) => {
      const res = await fetch(base + PREFIX + '/api/tasks')
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.world.id, service.currentWorld().id)
      assert.equal(body.world.tick, service.currentWorld().tick)
      assert.ok(body.total > 0, '派了一套任务集，列表不该是空的')
      assert.equal(body.count, body.total)
      const row = body.tasks[0]
      assert.deepEqual(Object.keys(row).sort(), [
        'assignee', 'attemptId', 'createdTick', 'failureCode', 'failureReason', 'id',
        'output', 'station', 'status', 'title', 'updatedTick', 'usage', 'waitingFor',
      ], '字段表变了要同步面板与文档')
      // R581：没跑过的单 usage 是 null（"没记到"），不能被读成 0。
      assert.equal(row.usage, null)
      // R587：没失败就没有码；失败的码来自原因前缀，不认识就是 null。
      assert.equal(row.failureCode, null)
      assert.equal(typeof row.id, 'string')
      assert.ok(row.assignee === null || typeof row.assignee.agentId === 'string')
      assert.equal(row.updatedTick, row.createdTick, '刚派进来的单没有结单 tick，updatedTick 就取创建 tick')
  })
})

test('GET /api/tasks：?status= ?id= ?limit= ?assignee= 过滤；非法 status/limit 400', async () => {
  const service = makeService()
  service.ensureWorld()
  service.dispatch('task.quick-fix')
  const world = service.currentWorld()
  const handler = makeHandler({ service })
  await withServer(handler, async (base) => {
    const base_ = base + PREFIX + '/api/tasks'
    const done = await (await fetch(base_ + '?status=done')).json()
    assert.equal(done.total, 0, '刚派进来的单不可能已经 done')
    assert.deepEqual(done.tasks, [])

    const first = world.tasks[0]
    const one = await (await fetch(base_ + '?id=' + encodeURIComponent(first.id))).json()
    assert.equal(one.total, 1)
    assert.equal(one.tasks[0].id, first.id)

    const limited = await (await fetch(base_ + '?limit=1')).json()
    assert.equal(limited.count, 1)
    assert.ok(limited.total > 1, 'total 是截断前的真实条数，不然看不出被截了')

    // ?assignee= 认插槽 id 也认角色名：调试时手上有什么就用什么。
    const agentId = world.tasks.find((task) => task.owner !== null)?.owner
    if (agentId) {
      const byId = await (await fetch(base_ + '?assignee=' + encodeURIComponent(agentId))).json()
      assert.ok(byId.total > 0)
      const name = world.agents.find((agent) => agent.id === agentId).name
      const byName = await (await fetch(base_ + '?assignee=' + encodeURIComponent(name))).json()
      assert.equal(byName.total, byId.total)
    }

    const badStatus = await fetch(base_ + '?status=搞错了')
    assert.equal(badStatus.status, 400)
    assert.match((await badStatus.json()).error, /in_progress/, '要列出合法取值，不能只说错了')
    const badLimit = await fetch(base_ + '?limit=0')
    assert.equal(badLimit.status, 400)
  })
})

test('GET /api/tasks：没有世界时是结构完整的空态（不是 404）', async () => {
  const service = makeService()
  const handler = makeHandler({ service })
  await withServer(handler, async (base) => {
    const res = await fetch(base + PREFIX + '/api/tasks')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { world: null, total: 0, count: 0, tasks: [] })
  })
})

test('R183：前置工单收到失败事件后，接口仍报告下游等待', async () => {
  const service = makeService()
  service.ensureWorld()
  service.dispatch('task.quick-fix')
  const world = service.currentWorld()
  const [upstream, downstream, verify] = world.tasks
  assert.deepEqual(verify.blockedBy, [downstream.id])
  const agent = world.agents[0]
  world.mode = 'live'
  upstream.externalId = 'external-upstream'
  upstream.status = 'in_progress'
  upstream.owner = agent.id
  upstream.attemptId = 'attempt-1'
  agent.carrying = upstream.id
  agent.state = 'working'
  downstream.blockedBy = [upstream.id]
  step(world, [{ kind: 'taskFail', taskId: upstream.id, attemptId: upstream.attemptId, reason: '[budget] 工单额度已用完' }])
  await withServer(makeHandler({ service }), async (base) => {
    const url = base + PREFIX + '/api/tasks?id='
    const failed = await fetch(url + encodeURIComponent(upstream.id))
    assert.equal(failed.status, 200)
    const failedBody = await failed.json()
    assert.equal(failedBody.tasks[0].failureCode, 'budget')
    assert.equal(failedBody.stuckOnFailed, 1)
    const waiting = await fetch(url + encodeURIComponent(downstream.id))
    assert.equal(waiting.status, 200)
    const waitingBody = await waiting.json()
    assert.equal(waitingBody.stuckOnFailed, 1)
    assert.equal(waitingBody.tasks[0].status, 'pending')
    assert.equal(waitingBody.tasks[0].waitingFor, 'deps')
    assert.equal(waitingBody.tasks[0].failureCode, null)

    // 流程 1：间接阻塞仍显示为等待，但不计入直接依赖失败的工单数。
    const indirect = await fetch(url + encodeURIComponent(verify.id))
    assert.equal(indirect.status, 200)
    const indirectBody = await indirect.json()
    assert.equal(indirectBody.stuckOnFailed, 1)
    assert.equal(indirectBody.tasks[0].status, 'pending')
    assert.equal(indirectBody.tasks[0].waitingFor, 'deps')
  })
})

// ── 流程 2：健康摘要 ────────────────────────────────────────────────────────

test('GET /api/health：不启动世界也能读；没接的字段为 null 并进 unknown', async () => {
  const service = makeService()
  const handler = makeHandler({ service })
  await withServer(handler, async (base) => {
    const res = await fetch(base + PREFIX + '/api/health')
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.tick, null, '没建世界就没有 tick')
    assert.equal(body.running, null)
    assert.equal(body.paused, null)
    assert.deepEqual(body.agents, { total: 0, byState: {} })
    assert.equal(body.sessions.bound, null)
    assert.equal(body.sessions.active, 0, '没有唤醒过任何会话：这是 0，不是 null')
    assert.deepEqual(body.budget, { sms: null, task: null })
    assert.equal(body.lastError, null)
    assert.equal(typeof body.uptimeSeconds, 'number')
    assert.deepEqual(body.unknown.sort(), ['budget.sms', 'budget.task', 'paused', 'running', 'sessions.bound'])
  })
})

test('GET /api/health：全接上时给真读数（tick/启停/绑定会话/两本额度/最近错误）', async () => {
  const service = makeService()
  service.ensureWorld()
  const port = {
    boundSessions: () => 3,
    budgets: () => ({
      sms: { perRole: 40, global: 150, usedToday: { total: 5, byRole: { 'agent-1': 3, 'agent-2': 2 } } },
      task: { perRole: 20, usedToday: { total: 1, byRole: { 'agent-1': 1 } } },
    }),
    usage: async () => { throw new Error('health 不该去扫日志') },
    lastError: () => '[xcity] agent/error session=agent-world:captain turn=3',
  }
  const handler = makeHandler({ service, lifecycle: lifecycleOf(true, false), observability: port })
  await withServer(handler, async (base) => {
    const body = await (await fetch(base + PREFIX + '/api/health')).json()
    assert.equal(body.tick, service.currentWorld().tick)
    assert.equal(body.running, true)
    assert.equal(body.paused, false)
    assert.equal(body.agents.total, service.currentWorld().agents.length)
    assert.ok(Object.keys(body.agents.byState).length > 0)
    assert.deepEqual(body.sessions, { bound: 3, active: 0 })
    assert.equal(body.budget.sms.perRole, 40)
    assert.equal(body.budget.sms.global, 150)
    assert.equal(body.budget.sms.usedToday.total, 5)
    assert.equal(body.budget.task.usedToday.byRole['agent-1'], 1)
    assert.match(body.lastError, /agent\/error/)
    assert.equal(body.unknown, undefined, '全接上时不该出现 unknown')
  })
})

// ── 流程 3：按角色的 token 报表 ─────────────────────────────────────────────

/**
 * 端到端夹具：真会话日志 + 真绑定表 + 真 agents.json + 真 token-usage。
 *
 * - xcity-rolelin-aaaa：绑 role.lin，agents.json 有对应 → 报表里的 agent-1；
 * - xcity-rolezzz-bbbb：绑 role.unknown，agents.json 没有 → unmapped（no-agent）；
 * - xcity-orphan-cccc：没绑定 → unmapped（no-binding）。
 *
 * 后两条也有 token：报表的 total 必须把它们算进去（不丢数据），只是不归给谁。
 */
async function makeUsageFixture() {
  const home = await tempDir('xcity-observe-home-')
  await writeSession(home, 'ws', 'xcity-rolelin-aaaa', turn(1, NOW - 1000, 'claude-x', { inputTokens: 100, outputTokens: 50, cacheReadTokens: 1000 })) 
  await writeSession(home, 'ws', 'xcity-rolezzz-bbbb', turn(1, NOW - 900, 'claude-y', { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0 }))
  await writeSession(home, 'ws', 'xcity-orphan-cccc', turn(1, NOW - 800, 'claude-z', { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0 }))

  const workdir = await tempDir('xcity-observe-bind-')
  const bindingsFile = join(workdir, 'bindings.json')
  await writeFile(bindingsFile, JSON.stringify({
    bindings: [
      { sessionId: 'xcity-rolelin-aaaa', characterId: 'role.lin', channel: 'all', boundAtTick: 0, archivedAtTick: null },
      { sessionId: 'xcity-rolezzz-bbbb', characterId: 'role.unknown', channel: 'all', boundAtTick: 0, archivedAtTick: null },
    ],
  }), 'utf8')
  const agentsFile = join(workdir, 'agents.json')
  await writeFile(agentsFile, JSON.stringify({ 'agent-1': 'role.lin' }), 'utf8')

  return { home, bindingsFile, agentsFile }
}

test('GET /api/usage：会话按绑定表映射到角色，映射不到的不丢（unmapped + 原因）', async () => {
  const fixture = await makeUsageFixture()
  const service = makeService()
  service.ensureWorld()
  const port = createObservability({
    bindingsFile: fixture.bindingsFile,
    agentsFile: fixture.agentsFile,
    usage: createTokenUsage({ home: fixture.home, now: () => NOW, cacheMs: 0 }),
    sms: () => ({ day: '2026-01-01', globalUsed: 0, roleUsed: {}, limits: { perRole: 0, global: 0 } }),
    task: () => null,
    lastError: () => null,
  })
  const handler = makeHandler({ service, observability: port })
  await withServer(handler, async (base) => {
    const body = await (await fetch(base + PREFIX + '/api/usage')).json()
    assert.deepEqual(body.window.hours, 24)
    assert.equal(body.roles.length, 1, '只有 role.lin 能映射到世界里的插槽')

    const role = body.roles[0]
    assert.equal(role.agentId, 'agent-1')
    assert.equal(role.characterId, 'role.lin')
    assert.equal(role.name, service.currentWorld().agents.find((agent) => agent.id === 'agent-1').name)
    assert.equal(role.model, 'claude-x')
    assert.equal(role.calls, 1)
    assert.equal(role.input, 100)
    assert.equal(role.output, 50)
    assert.equal(role.cacheRead, 1000)
    assert.equal(role.total, 150, 'total = input + output，不含 cacheRead（与 /api/tokens 同口径）')
    assert.deepEqual(role.sessions, ['xcity-rolelin-aaaa'])

    assert.equal(body.unmappedCount, 2)
    const byReason = Object.fromEntries(body.unmapped.map((row) => [row.reason, row]))
    assert.equal(byReason['no-agent'].characterId, 'role.unknown')
    assert.equal(byReason['no-agent'].sessionId, 'xcity-ro', '前 8 位（同前缀会话会撞，所以另给 fullSessionId）')
    assert.equal(byReason['no-agent'].fullSessionId, 'xcity-rolezzz-bbbb')
    assert.equal(byReason['no-binding'].characterId, null)

    assert.equal(body.total.calls, 3, '总量必须把 unmapped 的会话也算进去')
    assert.equal(body.total.input, 108)
    assert.equal(body.total.output, 53)
    assert.equal(body.total.cacheRead, 1000)
    assert.equal(body.total.total, 150 + 10 + 1)
    assert.equal(body.scanned.files, 3)
    assert.equal(body.unknown, undefined)
  })
})

test('GET /api/usage：?hours=all 不限窗口、非法 hours 400；没接线时结构完整且标 unknown', async () => {
  const fixture = await makeUsageFixture()
  const service = makeService()
  const port = createObservability({
    bindingsFile: fixture.bindingsFile,
    agentsFile: fixture.agentsFile,
    usage: createTokenUsage({ home: fixture.home, now: () => NOW, cacheMs: 0 }),
  })
  const wired = makeHandler({ service, observability: port })
  const bare = makeHandler({ service })
  await withServer(wired, async (base) => {
    const url = base + PREFIX + '/api/usage'
    const all = await (await fetch(url + '?hours=all')).json()
    assert.equal(all.window.hours, null)
    assert.equal(all.window.since, null)
    assert.equal(all.total.calls, 3)

    const bad = await fetch(url + '?hours=0')
    assert.equal(bad.status, 400)
    assert.match((await bad.json()).error, /all/, '400 要说清合法写法')
    assert.equal((await fetch(url + '?hours=abc')).status, 400)
  })
  await withServer(bare, async (base) => {
    const res = await fetch(base + PREFIX + '/api/usage')
    assert.equal(res.status, 200, '没接不是坏了：不 503')
    const body = await res.json()
    assert.deepEqual(body.roles, [])
    assert.equal(body.unmappedCount, 0)
    assert.equal(body.total.total, 0)
    assert.deepEqual(body.unknown, ['usage'])
  })
})
