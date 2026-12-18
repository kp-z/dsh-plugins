/**
 * 人设→system prompt 的**装配**测试（M6-2 最后一段）。
 *
 * ## 为什么光有纯函数测试不够
 *
 * `test/bridge-persona.test.js` 证明了模板是纯函数、内容一变 prompt 就变。
 * 但它**没**证明这些东西真的被**接上**了：`src/index.ts` 里的解析器
 * （世界角色 → 场景 → 花名册 → 座位 → prompt）一行都没被测到。
 *
 * 装配错了的症状是"面板能说话，但角色说话像路人"——纯函数全绿，功能全错。
 * 这正是"单测很齐但接线断了一根"那一类缺陷，所以这里从**最外面**进：
 *
 *     POST /api/say  →  bridge 唤醒角色  →  agentLoop.createAgent(seed)
 *
 * 然后断言 `createAgent` 收到的 `seed` 里**真的是那份内容的人设**。
 * 这条路径上没有一个假的人设文本：期望值是从**真实内置内容**里独立读出来的。
 *
 * ## 不碰时间
 *
 * 没有固定 sleep：等 `createAgent` 被调用用「轮询 + 截止时间」，
 * 所以负载高的时候只会慢一点，不会假红。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { apply } from '../lib/index.js'
import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'

const PREFIX = '/agent-world'

/**
 * R517：每个用例用自己的 stateDir。
 *
 * 不这么做的话，node --test 会并行跑多个测试**进程**，它们共用默认的 `.agent-world`，
 * 于是 R509 的进程锁把后来者判成"只读旁观者"并 warn 一条——断言"不该有警告"就假红。
 * 用临时目录既符合真实语义（不同实例不同库），也让测试彼此隔离。
 */
const freshStateDir = () => mkdtempSync(join(tmpdir(), 'aw-wiring-'))

/** 注册过的清理函数（`apply` 的 effect 是"先挂、卸载时跑"，假 ctx 必须照抄这个语义）。 */
const disposers = []
after(() => {
  for (const dispose of disposers.splice(0)) dispose()
})

/** 轮询到条件成立为止；超时就报"等什么超时了"。**不用固定 sleep**。 */
async function until(predicate, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = predicate()
    if (value !== undefined && value !== false && value !== null) return value
    assert.ok(Date.now() < deadline, `等「${what}」超时（${timeoutMs}ms）`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * 一个"像样的"假 ctx：**镜像真实 cordis 的 API 面**，并额外提供
 * `get`（服务查询）与 `on`（事件订阅）——这两条是对话桥需要的。
 *
 * 与 `test/smoke.test.js` 的 `fakeCtx` 同源；差别只在多了 `get`/`on` 与 webServer。
 */
function fakeCtx({ agentLoop, sessionController, cleanup = disposers }) {
  const routes = []
  const registered = []
  const logs = { info: [], warn: [], error: [] }

  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    logger: () => ({
      info: (message) => logs.info.push(message),
      warn: (message) => logs.warn.push(message),
      error: (message) => logs.error.push(message),
    }),
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') cleanup.push(dispose)
    },
    inject: (names, cb) => {
      const webServer = { register: (route) => {
        if (route.kind === 'prefix') routes.push(route)
        return () => {}
      } }
      const host = { webServer, sessionController, effect: ctx.effect }
      if (names.every((name) => host[name] !== undefined)) cb(host)
    },
    get: (name) => (name === 'agentLoop' ? agentLoop : name === 'sessionController' ? sessionController : undefined),
    on: () => () => {},
  }

  return { ctx, routes, registered, logs }
}

/** 独立地（不走插件的代码路径）从真实内容里读出每个角色的 persona。 */
function realPersonas() {
  const content = new ContentRegistry()
  const issues = content.loadAll(builtinPacks())
  assert.equal(issues.filter((i) => i.level === 'error').length, 0, '内置内容必须是干净的')

  const world = createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z' })
  const scene = content.require('scenes', world.origin.scene)
  const roster = content.require('rosters', scene.roster)

  const byAgentId = new Map()
  world.agents.forEach((agent, index) => {
    const seat = roster.seats[index]
    assert.ok(seat, `${agent.id} 应当有对应的座位`)
    byAgentId.set(agent.id, { seat, name: agent.name })
  })
  return byAgentId
}

test('装配：/api/say 搭话后，角色 agent 的人设 section 里是**那份内容的人设**', async () => {
  const created = []
  const agentLoop = {
    async createAgent(ownerCtx, options) {
      created.push(options)
      return { agent: { id: options.sessionId }, async dispose() {} }
    },
  }
  const sessionController = {
    async modelCatalog() {
      return { routableProviders: ['p'], groups: [{ id: 'p' }], failures: [] }
    },
    async prompt() {
      return { accepted: true }
    },
  }

  const { ctx, routes, logs } = fakeCtx({ agentLoop, sessionController })
  // R37：这两个用例测的是**手写那套**（native）的行为，所以要显式选它。
  // 默认后端已经是 agent-teams 的套壳（角色不再由我们建会话）。
  apply(ctx, { stateDir: freshStateDir(), persistTicks: 0, persistEveryTicks: 0, autoStart: false, maxLiveSessions: 8, dialogueBackend: 'native' })

  assert.equal(routes.length, 1, '应当注册了一个（且只有一个）前缀路由')
  const route = routes[0]
  assert.equal(route.path, PREFIX)
  assert.equal(logs.warn.length, 0, `不该有警告日志：${logs.warn.join(' | ')}`)

  const server = createServer(route.handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  const personas = realPersonas()
  const firstId = 'agent-1'
  const secondId = 'agent-2'
  const firstSeat = personas.get(firstId)
  const secondSeat = personas.get(secondId)
  assert.ok(firstSeat && secondSeat, '默认世界至少有 2 个角色')

  try {
    // 先拉快照确认世界真的建起来了（否则下面的失败会被误读成"人设坏了"）。
    const snapshot = await fetch(`${base}${PREFIX}/api/world`)
    assert.equal(snapshot.status, 200)

    for (const id of [firstId, secondId]) {
      const response = await fetch(`${base}${PREFIX}/api/say`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: id, text: '你好，你是谁？' }),
      })
      assert.equal(response.status, 200)
      const body = await response.json()
      assert.equal(body.accepted, true, `${id} 的搭话应当被接收：${JSON.stringify(body)}`)
    }

    // 唤醒是异步的（发送同步、回复走 SSE），所以这里轮询到两次 createAgent 都发生。
    await until(() => created.length >= 2, '两次 agentLoop.createAgent 调用')

    // R33：人设不再走 seed，而是 setup 在 agent 自己的作用域里注册 `deployment:persona` section
    // （真机上 seed 被 agent 每轮重新组装的 system prompt 覆盖，角色说成了别人的预设人格）。
    const seedTextOf = (options) => {
      assert.equal(options.seed, undefined, '人设不能再走 seed')
      assert.equal(typeof options.setup, 'function')
      const sections = []
      options.setup({ systemPrompt: { section: (x) => (sections.push(x), () => {}), getSectionOrder: () => 0 } }, { id: options.sessionId })
      assert.equal(sections.length, 1, '只挂一个人设 section')
      assert.equal(sections[0].name, 'deployment:persona', '必须与第三方预设人格同名才能覆盖它')
      return sections[0].text
    }

    const firstText = seedTextOf(created[0])
    const secondText = seedTextOf(created[1])

    // ★ 核心断言：内容里的 persona 真的走到了 createAgent 的 seed 里。
    assert.ok(
      firstText.includes(firstSeat.seat.persona.trim()),
      `agent-1 的 system prompt 里应当有他自己的人设（来自内容库）。\n实际 prompt：\n${firstText}`,
    )
    assert.ok(
      firstText.includes(firstSeat.seat.speechStyle.trim()),
      'agent-1 的 system prompt 里应当有他自己的说话方式',
    )
    assert.ok(firstText.includes(firstSeat.name), 'agent-1 的 prompt 里应当有他的名字')

    assert.ok(secondText.includes(secondSeat.seat.persona.trim()), 'agent-2 同理')
    assert.notEqual(firstText, secondText, '★ 两个角色的 prompt 必须不同（否则"每个人有自己的语气"不成立）')

    // 会话 id 由插件生成，两个角色必须是两个会话（懒创建的复用别串了）。
    assert.notEqual(created[0].sessionId, created[1].sessionId)
    assert.equal(created[0].sessionId, 'agent-world:agent-1')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('W4-2 装配：无绑定与额度耗尽都回规则短信，只有额度内投递会话', async (t) => {
  const stateDir = freshStateDir()
  const cleanup = []
  t.after(async () => {
    for (const dispose of cleanup.reverse()) await dispose()
    rmSync(stateDir, { recursive: true })
  })

  // W4-2 ① 用真实 apply 挂两条本机 HTTP 入口，只有模型投递换成记录请求的桩。
  const prompts = []
  const { ctx, routes, logs } = fakeCtx({
    cleanup,
    sessionController: {
      async prompt(request) {
        prompts.push(request)
        return { accepted: true }
      },
    },
  })
  const socket = createServer()
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = socket.address().port
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()))
  const bindingsFile = join(stateDir, 'bindings.json')
  writeFileSync(join(stateDir, 'index.html'), '<!doctype html>')
  writeFileSync(join(stateDir, 'agents.json'), JSON.stringify({ 'agent-1': 'role.lin' }))
  writeFileSync(bindingsFile, JSON.stringify({ bindings: [] }))
  apply(ctx, {
    stateDir, persistEveryTicks: 0, autoStart: false, autoActivate: false,
    slowvale: { enabled: true, port, assetsDir: stateDir, pushMs: 0, bindingsFile, smsMaxCallsPerDay: { perRole: 1, global: 0 } },
  })
  const server = createServer(routes[0].handler)
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise((resolve) => server.close(resolve)))
  const host = `http://127.0.0.1:${server.address().port}${PREFIX}`
  const slowvale = `http://127.0.0.1:${port}`
  await until(() => logs.info.includes(`[slowvale] ${slowvale}/`), 'Slowvale 监听')

  const post = async (url, body) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.ok, true)
    return result
  }
  await post(host + '/api/activate', { sessionId: 'sms-fixture' })
  const send = async (content) => (await post(slowvale + '/api/game/player/message', { thread_id: 'thread:agent-1', content })).messages
  const usage = async () => {
    const response = await fetch(host + '/api/health')
    assert.equal(response.status, 200)
    return (await response.json()).budget.sms.usedToday
  }
  const budgetWarnings = () => logs.warn.filter((message) => message.includes('达到每日模型调用上限'))

  // W4-2 ② 已知角色没有绑定：不记账、不投递，但即时追加规则回复。
  const unbound = await send('在吗？')
  assert.deepEqual(unbound.map((message) => message.is_self), [true, false])
  assert.equal(unbound[0].content, '在吗？')
  assert.ok(unbound[1].content.trim())
  assert.equal(prompts.length, 0)
  assert.deepEqual(await usage(), { total: 0, byRole: {} })
  assert.deepEqual(budgetWarnings(), [])

  // W4-2 ③ 绑定后的第一条用完额度；宿主只受理，尚未回复。
  writeFileSync(bindingsFile, JSON.stringify({ bindings: [{ characterId: 'role.lin', sessionId: 'sms-resident' }] }))
  const content = '他说："今天好吗？"\n路径：C:\\notes'
  const accepted = await send(content)
  assert.deepEqual(accepted.map((message) => message.is_self), [true, false, true])
  assert.deepEqual(prompts.map((prompt) => prompt.sessionId), ['sms-resident'])
  assert.deepEqual(await usage(), { total: 1, byRole: { 'agent-1': 1 } })
  assert.deepEqual(budgetWarnings(), [])

  // R187：HTTP 200 不是入账证据，按行号回读原文；已受理也不是已回复。
  const threadResponse = await fetch(slowvale + '/api/game/phone/sms/thread?thread_id=thread%3Aagent-1')
  assert.equal(threadResponse.status, 200)
  const thread = await threadResponse.json()
  assert.deepEqual(thread.messages, accepted)
  assert.equal(thread.messages.at(-1).content, content)
  const snapshotResponse = await fetch(slowvale + '/api/game/state/world')
  assert.equal(snapshotResponse.status, 200)
  const snapshot = await snapshotResponse.json()
  assert.equal(snapshot.viewer.phone.sms.reply.state, 'awaiting')
  assert.equal(snapshot.viewer.phone.sms.reply.message_row_id, accepted.at(-1).message_row_id)

  // W4-2 ④ 再发一条：即时规则回复，不重复占额度，并留下超限原因。
  const exhausted = await send('最近忙吗？')
  assert.deepEqual(exhausted.map((message) => message.is_self), [true, false, true, true, false])
  assert.equal(exhausted[3].content, '最近忙吗？')
  assert.ok(exhausted[4].content.trim())
  assert.equal(prompts.length, 1)
  assert.deepEqual(await usage(), { total: 1, byRole: { 'agent-1': 1 } })
  assert.equal(budgetWarnings().length, 1)
  assert.ok(budgetWarnings()[0].includes('角色 已用 1/1）：peer=agent-1'))
  assert.ok(readFileSync(join(stateDir, 'sms-budget.log'), 'utf8').includes('peer=agent-1 limit=role role=1/1'))
})

test('装配：人设读不到时**退化而不是静默**——/api/say 仍被接收，失败原因走 SSE', async () => {
  // 这个 profile 有 agentLoop 但没有会话服务：桥建不起来，但登记照旧。
  const agentLoop = { async createAgent() { throw new Error('不该走到这里') } }

  const { ctx, routes, logs } = fakeCtx({ agentLoop, sessionController: undefined })
  apply(ctx, { stateDir: freshStateDir(), persistEveryTicks: 0, autoStart: false, dialogueBackend: 'native' })

  assert.equal(routes.length, 1)
  // R30 起建桥是**惰性**的（真宿主上会话服务往往在插件之后才挂上）：
  // 加载时**不该**下结论，所以加载时没有警告。警告在第一次真正要说话时发出。
  assert.equal(logs.warn.length, 0, `加载时不该对一个可能稍后才出现的服务下结论，实际：${logs.warn.join(' | ')}`)

  const server = createServer(routes[0].handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/api/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'agent-1', text: '你好' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.accepted, true, '话收到了就是收到了；失败通过 SSE 的 failed 事件说清楚')
    assert.equal(typeof body.turnId, 'string')

    // 第一次搭话时才尝试建桥 → 此时才该有那条警告（有 agentLoop 却拿不到会话服务 = 真装错了）。
    // 用轮询 + 截止时间等它出现，不用固定 sleep（R27 的规矩）。
    const deadline = Date.now() + 2000
    while (logs.warn.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    assert.equal(logs.warn.length, 1, `第一次搭话后应当正好一条警告，实际：${logs.warn.join(' | ')}`)
    assert.match(logs.warn[0], /会话服务/)

    // 再说一句：同一种失败**不再重复写日志**（否则日志会被同一句话淹没），但原因照样可下手。
    await fetch(`http://127.0.0.1:${port}${PREFIX}/api/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'agent-1', text: '再问一次' }),
    })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(logs.warn.length, 1, '同一种失败只记一次日志')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
