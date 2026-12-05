/**
 * 启停路由（task-68）：`GET/POST /agent-world/api/lifecycle`。
 *
 * ## 这个文件在钉什么
 *
 * 1. **形状**：GET 回 `{running, paused, tickMs, autoStart}`，四个字段缺一不可——
 *    面板要按 `paused` 区分"停了"和"暂停中"，少一个就分不出来。
 * 2. **幂等**：已经在跑再 start、已经停了再 stop，都必须 200，不能报错
 *    （连点按钮报错不算"失败可解释"，只能算噪音）。
 * 3. **不是 owner 就拒**：409 + `{error:{code:"not-owner"}}`，且**不许**偷偷启动。
 * 4. **没接就 503**：headless 场景里没有可启停的推进，不能让面板拿到 200 假状态。
 *
 * 用**真 HTTP 服务器**（与 `http.test.js` 同一种做法）：这一层的活儿就是
 * "把请求变成响应"，用假的 req/res 等于把要测的东西替换掉了。
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, test } from 'node:test'

import { resolveConfig } from '../lib/config.js'
import { createPluginState } from '../lib/state.js'
import { createEventHub, createRuntime } from '../lib/runtime/index.js'
import { createHandler } from '../lib/routes/index.js'

const PREFIX = '/agent-world'
/** 真运行时的 tick 间隔：测"起停真的改变了 tick"用得到，别调太小（CI 上会抖）。 */
const TICK_MS = 20

const cleanups = []
after(async () => {
  for (const dispose of cleanups) dispose()
})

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

/** 真世界 + 真运行时（不 autoStart：正好是面板要"启动"的那种部署）。 */
function makeWorld() {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  service.ensureWorld()
  const runtime = createRuntime({ service, tickMs: TICK_MS })
  const hub = createEventHub()
  cleanups.push(() => runtime.stop())
  return { service, runtime, hub }
}

/**
 * 与组合根同形的启停口（`src/index.ts`）：这里手写一份是刻意的——
 * 路由测试要的是"端口满足契约时路由怎么应答"，而组合根那份还牵着 owner lock 与看门狗。
 */
function makeLifecycle(service, runtime, owned = true) {
  const calls = { start: 0, stop: 0 }
  const status = () => ({
    running: runtime.running,
    paused: service.currentWorld()?.paused === true,
    tickMs: TICK_MS,
    autoStart: false,
    // R558：前端地址也是契约的一部分（null = 没开 slowvale，面板据此置灰按钮）。
    frontendUrl: null,
    // task-72：内置前端的**相对**地址；null = lib/web 没就位（静态服务不可用）。
    frontendPath: '/agent-world/web/',
  })
  return {
    calls,
    port: {
      status,
      start: () => {
        if (!owned) return { ok: false, reason: 'not-owner' }
        calls.start += 1
        runtime.start()
        return { ok: true, status: status() }
      },
      stop: () => {
        if (!owned) return { ok: false, reason: 'not-owner' }
        calls.stop += 1
        runtime.stop()
        return { ok: true, status: status() }
      },
    },
  }
}

const post = (base, action) =>
  fetch(base + PREFIX + '/api/lifecycle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  })

// ── GET 形状 ────────────────────────────────────────────────────────────────

test('GET /api/lifecycle：五个字段齐全，且 running 反映的是运行时', async () => {
  const { service, runtime } = makeWorld()
  const { port } = makeLifecycle(service, runtime)
  const handler = createHandler(PREFIX, {
    service,
    runtime,
    source: createEventHub(),
    tickMs: TICK_MS,
    lifecycle: port,
  })
  await withServer(handler, async (base) => {
    const res = await fetch(base + PREFIX + '/api/lifecycle')
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.deepEqual(Object.keys(body).sort(), [
      'autoStart',
      'frontendPath',
      'frontendUrl',
      'paused',
      'running',
      'tickMs',
    ])
    assert.equal(body.frontendPath, '/agent-world/web/', 'task-72：内置前端地址跟着宿主前缀走')
    assert.equal(body.running, false, 'autoStart:false 的部署里运行时一开始没跑')
    assert.equal(body.paused, false)
    assert.equal(body.tickMs, TICK_MS)
    assert.equal(body.autoStart, false)
  })
})

test('paused 与 running 是两个维度：暂停中的世界也可以"在跑"', async () => {
  const { service, runtime } = makeWorld()
  const { port } = makeLifecycle(service, runtime)
  service.currentWorld().paused = true
  runtime.start()
  const status = port.status()
  assert.equal(status.paused, true, '暂停 → paused')
  assert.equal(status.running, true, '定时器在转 → running；两者不是一回事')
})

// ── POST 启停 + 幂等 ────────────────────────────────────────────────────────

test('POST start：真让 tick 动起来；已经在跑再 start 仍 200（幂等）', async () => {
  const { service, runtime } = makeWorld()
  const { port, calls } = makeLifecycle(service, runtime)
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: TICK_MS, lifecycle: port })
  await withServer(handler, async (base) => {
    const first = await post(base, 'start')
    assert.equal(first.status, 200)
    assert.equal((await first.json()).running, true)
    assert.equal(calls.start, 1)

    // 真的在推进：等 tick 越过 0。
    await new Promise((resolve) => setTimeout(resolve, TICK_MS * 4))
    assert.ok(service.currentWorld().tick > 0, 'start 之后世界没动，那就是本卡要修的那个 bug')

    const again = await post(base, 'start')
    assert.equal(again.status, 200, '连点"启动"不该报错')
    assert.equal((await again.json()).running, true)
    assert.equal(calls.start, 2, '幂等由 runtime.start() 保证，路由不许自己加一道"已经在跑"的闸')
  })
})

test('POST stop：tick 停下；已经停了再 stop 仍 200；应答里同时给 paused', async () => {
  const { service, runtime } = makeWorld()
  const { port, calls } = makeLifecycle(service, runtime)
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: TICK_MS, lifecycle: port })
  await withServer(handler, async (base) => {
    await post(base, 'start')
    await new Promise((resolve) => setTimeout(resolve, TICK_MS * 4))

    const stopped = await post(base, 'stop')
    assert.equal(stopped.status, 200)
    const body = await stopped.json()
    assert.equal(body.running, false)
    assert.equal(body.paused, false, 'stop 不是 pause：世界没被冻结，只是没人推进了')
    assert.equal(calls.stop, 1)

    const tickAtStop = service.currentWorld().tick
    await new Promise((resolve) => setTimeout(resolve, TICK_MS * 4))
    assert.equal(service.currentWorld().tick, tickAtStop, 'stop 之后 tick 还在涨：定时器没清掉')

    const again = await post(base, 'stop')
    assert.equal(again.status, 200, '连点"停止"不该报错')
    assert.equal((await again.json()).running, false)
    assert.equal(calls.stop, 2)
  })
})

// ── 拒绝 ────────────────────────────────────────────────────────────────────

test('不是 owner：start / stop 都 409 + {error:{code:"not-owner"}}，且不调实现', async () => {
  const { service, runtime } = makeWorld()
  const { port, calls } = makeLifecycle(service, runtime, false)
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: TICK_MS, lifecycle: port })
  await withServer(handler, async (base) => {
    for (const action of ['start', 'stop']) {
      const res = await post(base, action)
      assert.equal(res.status, 409, action + ' 该被拒：硬启动会两个推进者各写一份存档')
      assert.deepEqual(await res.json(), { error: { code: 'not-owner' } }, '面板要按码分支，不要靠中文消息匹配')
    }
    assert.equal(calls.start, 0)
    assert.equal(calls.stop, 0)
    assert.equal(runtime.running, false, '被拒之后不许偷偷启起来')
  })
})

test('POST 参数不对：400，且不会碰运行时', async () => {
  const { service, runtime } = makeWorld()
  const { port, calls } = makeLifecycle(service, runtime)
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: TICK_MS, lifecycle: port })
  await withServer(handler, async (base) => {
    const empty = await fetch(base + PREFIX + '/api/lifecycle', { method: 'POST' })
    assert.equal(empty.status, 400)
    assert.match((await empty.json()).error, /action/)

    const wrong = await post(base, 'resume')
    assert.equal(wrong.status, 400, 'resume 是 /api/command 的事，不是启停：别静默当成 start')

    assert.equal(calls.start + calls.stop, 0)
    assert.equal(runtime.running, false)
  })
})

test('没注入 lifecycle：GET 与 POST 都是 503（不许谎报 200）', async () => {
  const { service, runtime } = makeWorld()
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: TICK_MS })
  await withServer(handler, async (base) => {
    const get = await fetch(base + PREFIX + '/api/lifecycle')
    assert.equal(get.status, 503)
    const postRes = await post(base, 'start')
    assert.equal(postRes.status, 503)
    assert.equal(runtime.running, false)
  })
})

// ── R550：start 顺手解冻所依赖的机制 ────────────────────────────────────────
//
// 组合根（src/index.ts）在 start 时对"已暂停"的世界先 enqueue 一条 resume。
// 这能成立的前提是：**暂停中 ingest 仍然执行**（sim/step.ts 的 ingest 在 paused 判断之前）。
// 这条测试钉的就是这个前提——哪天有人把 ingest 挪到暂停判断之后，面板的"启动"会再次变成假按钮。
test('暂停中 enqueue 的 resume 会被第一拍 ingest 掉（start 解冻的前提）', async () => {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  service.ensureWorld()
  const runtime = createRuntime({ service, tickMs: TICK_MS })
  const world = service.currentWorld()
  world.paused = true
  const before = world.tick
  runtime.enqueue({ kind: 'resume' })
  runtime.start()
  await new Promise((r) => setTimeout(r, TICK_MS * 8))
  runtime.stop()
  assert.equal(service.currentWorld().paused, false, 'resume 必须被 ingest 掉')
  assert.ok(service.currentWorld().tick > before, '暂停中的世界在 start 之后必须真的推进')
})
