/**
 * 卡66-4：代理内核测试（**不联网、不起服务**）：fetch 用注入的打桩替身。
 *
 * 覆盖的是"权限面 + 失败面"，这两块正是监控插件唯一有风险的地方：
 * - 白名单外的端点必须 404；上游只转发 world / command / lifecycle（GET+POST）/ tokens；
 * - token 缺失 503、超时 504、连不上 502、未知目标 404；
 * - token 不出现在任何返回体里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ERROR, createProxy } from '../lib/proxy.js'
import { resolveConfig } from '../lib/config.js'

const SNAPSHOT = {
  v: '1',
  type: 'snapshot',
  seq: 7,
  world: { tick: 3, agents: [] },
  runtime: { paused: false, intentStats: { byDriver: {} } },
}

/** 假的 fetch 响应：只满足 status + text()，与生产的窄契约一致。 */
function reply(payload, status = 200) {
  return { status, text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)) }
}

function build(targets, options = {}) {
  const config = resolveConfig({ targets })
  const calls = []
  const fetchImpl =
    options.fetchImpl ??
    (async (url, init) => {
      calls.push({ url, init })
      return reply(SNAPSHOT)
    })
  const proxy = createProxy({
    config,
    fetchImpl,
    localBaseUrl: options.localBaseUrl ?? (() => null),
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  })
  return { proxy, calls, config }
}

function request(over = {}) {
  return { method: 'GET', pathname: '/api/world', query: new URLSearchParams(), body: undefined, ...over }
}

const cloud = { id: 'cloud', name: '云端', kind: 'remote', baseUrl: 'https://xcity.test' }

test('GET /api/world：透传上游 JSON，形状不变', async () => {
  const { proxy, calls } = build([cloud], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply(SNAPSHOT)
    },
  })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, SNAPSHOT)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://xcity.test/agent-world/api/world')
  assert.equal(calls[0].init.method, 'GET')
})

test('POST /api/command：原样转发请求体与内容类型', async () => {
  const { proxy, calls } = build([cloud], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply({ ok: true, command: 'pause' })
    },
  })
  const body = { command: { kind: 'pause' } }
  const result = await proxy.handle(
    request({ method: 'POST', pathname: '/api/command', body, query: new URLSearchParams({ target: 'cloud' }) }),
  )
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { ok: true, command: 'pause' })
  assert.equal(calls[0].url, 'https://xcity.test/agent-world/api/command')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), body)
})

test('GET /api/lifecycle：透传上游状态（running / paused / tickMs）', async () => {
  const lifecycle = { running: true, paused: false, tickMs: 250, autoStart: true }
  const { proxy, calls } = build([cloud], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply(lifecycle)
    },
  })
  const result = await proxy.handle(
    request({ pathname: '/api/lifecycle', query: new URLSearchParams({ target: 'cloud' }) }),
  )
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, lifecycle)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://xcity.test/agent-world/api/lifecycle')
  assert.equal(calls[0].init.method, 'GET')
})

test('POST /api/lifecycle：把 {action} 原样发给上游', async () => {
  const { proxy, calls } = build([cloud], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply({ running: false, paused: false, tickMs: 1000, autoStart: true })
    },
  })
  const body = { action: 'stop' }
  const result = await proxy.handle(
    request({
      method: 'POST',
      pathname: '/api/lifecycle',
      body,
      query: new URLSearchParams({ target: 'cloud' }),
    }),
  )
  assert.equal(result.status, 200)
  assert.equal(result.body.running, false)
  assert.equal(calls[0].url, 'https://xcity.test/agent-world/api/lifecycle')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), body)
})

test('GET /api/tokens：透传 window，且不把 target 漏给上游', async () => {
  const tokens = {
    billableTokens: 1234,
    inputTokens: 1000,
    outputTokens: 234,
    cacheReadTokens: 9000,
    turns: 12,
    turnsWithUsage: 10,
    turnsEstimated: 2,
    windowHours: 24,
    since: '2026-01-01T00:00:00.000Z',
    until: '2026-01-02T00:00:00.000Z',
    scannedFiles: 3,
  }
  const { proxy, calls } = build([cloud], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply(tokens)
    },
  })
  const result = await proxy.handle(
    request({ pathname: '/api/tokens', query: new URLSearchParams({ target: 'cloud', window: 'all' }) }),
  )
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, tokens)
  assert.equal(calls[0].url, 'https://xcity.test/agent-world/api/tokens?window=all')
  assert.ok(!calls[0].url.includes('target'), 'target 只用于夹取目标，不该进上游 URL')
})

test('token：从 tokenEnv 读到 Authorization，且绝不出现在返回体里', async () => {
  const target = { ...cloud, tokenEnv: 'XCITY_MONITOR_TEST_TOKEN' }
  const { proxy, calls } = build([target], {
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply(SNAPSHOT)
    },
  })
  process.env.XCITY_MONITOR_TEST_TOKEN = 'secret-token-value'
  try {
    const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
    assert.equal(calls[0].init.headers.authorization, 'Bearer secret-token-value')
    assert.ok(!JSON.stringify(result.body).includes('secret-token-value'))
  } finally {
    delete process.env.XCITY_MONITOR_TEST_TOKEN
  }
})

test('token 缺失：503 target-token-missing，且不向上游发请求', async () => {
  const target = { ...cloud, tokenEnv: 'XCITY_MONITOR_TOKEN_NOT_SET' }
  const { proxy, calls } = build([target])
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 503)
  assert.equal(result.body.error.code, ERROR.tokenMissing)
  assert.equal(calls.length, 0)
})

test('上游超时：504 target-timeout（stub 不理会 signal 也要超时）', async () => {
  const target = { ...cloud, timeoutMs: 10 }
  const { proxy } = build([target], { fetchImpl: () => new Promise(() => {}) })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 504)
  assert.equal(result.body.error.code, ERROR.timeout)
})

test('连不上上游：502 target-unreachable', async () => {
  const { proxy } = build([cloud], {
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    },
  })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 502)
  assert.equal(result.body.error.code, ERROR.unreachable)
})

test('未知 target / 缺 target：404 target-unknown，并列出可用 id', async () => {
  const { proxy } = build([cloud])
  const unknown = await proxy.handle(request({ query: new URLSearchParams({ target: 'ghost' }) }))
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.error.code, ERROR.targetUnknown)
  assert.deepEqual(unknown.body.error.targets, ['cloud'])

  const missing = await proxy.handle(request())
  assert.equal(missing.status, 404)
  assert.equal(missing.body.error.code, ERROR.targetUnknown)
})

test('白名单外的端点：404 route-not-found（监控插件不该有别的能力）', async () => {
  const { proxy, calls } = build([cloud])
  for (const [method, pathname] of [
    ['GET', '/api/say'],
    ['POST', '/api/world'],
    ['GET', '/api/events'],
    ['GET', '/'],
    // 卡69-3：新白名单是逐条放的，不是「以 /api 开头就放行」。
    ['POST', '/api/tokens'],
    ['GET', '/api/command'],
    ['DELETE', '/api/lifecycle'],
    ['GET', '/api/lifecycle/start'],
  ]) {
    const result = await proxy.handle(request({ method, pathname }))
    assert.equal(result.status, 404, method + ' ' + pathname)
    assert.equal(result.body.error.code, ERROR.routeNotFound)
  }
  assert.equal(calls.length, 0)
})

test('local 目标：baseUrl 留空时用宿主同源地址', async () => {
  const { proxy, calls } = build([{ id: 'local', kind: 'local' }], {
    localBaseUrl: () => 'http://127.0.0.1:49970',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return reply(SNAPSHOT)
    },
  })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'local' }) }))
  assert.equal(result.status, 200)
  assert.equal(calls[0].url, 'http://127.0.0.1:49970/agent-world/api/world')
})

test('local 目标：拿不到宿主端口时用 loopback Host 兜底，非 loopback 一律不认', async () => {
  const fromHost = build([{ id: 'local', kind: 'local' }], {
    fetchImpl: async (url) => {
      assert.equal(url, 'http://127.0.0.1:5000/agent-world/api/world')
      return reply(SNAPSHOT)
    },
  })
  const ok = await fromHost.proxy.handle(
    request({ query: new URLSearchParams({ target: 'local' }), host: '127.0.0.1:5000' }),
  )
  assert.equal(ok.status, 200)

  const remoteHost = build([{ id: 'local', kind: 'local' }])
  const denied = await remoteHost.proxy.handle(
    request({ query: new URLSearchParams({ target: 'local' }), host: 'attacker.example.com' }),
  )
  assert.equal(denied.status, 500)
  assert.equal(denied.body.error.code, ERROR.config)
})

test('上游非 2xx：状态码与体原样透传（监控插件不解释业务）', async () => {
  const { proxy } = build([cloud], { fetchImpl: async () => reply({ error: '世界还没建出来。' }, 503) })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 503)
  assert.deepEqual(result.body, { error: '世界还没建出来。' })
})

test('上游回的不是 JSON：502 target-bad-response', async () => {
  const { proxy } = build([cloud], { fetchImpl: async () => reply('<html>nginx</html>') })
  const result = await proxy.handle(request({ query: new URLSearchParams({ target: 'cloud' }) }))
  assert.equal(result.status, 502)
  assert.equal(result.body.error.code, ERROR.badResponse)
})

test('GET /api/health：自身存活（不碰上游）', async () => {
  const { proxy, calls } = build([cloud])
  const result = await proxy.handle(request({ pathname: '/api/health' }))
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.targets, 1)
  assert.equal(calls.length, 0)
})

test('GET /api/targets：探测成功带协议版本与延迟', async () => {
  const { proxy } = build([cloud], { fetchImpl: async () => reply(SNAPSHOT) })
  const result = await proxy.handle(request({ pathname: '/api/targets' }))
  assert.equal(result.status, 200)
  assert.ok(Array.isArray(result.body), '目标是数组：前端按下标遍历')
  assert.equal(result.body.length, 1)
  const row = result.body[0]
  assert.equal(row.id, 'cloud')
  assert.equal(row.kind, 'remote')
  assert.equal(row.ok, true)
  assert.equal(row.protocol, '1')
  assert.equal(typeof row.latencyMs, 'number')
  assert.equal(row.lastAt, '2026-01-01T00:00:00.000Z')
  assert.ok(!('error' in row), '成功时不该有 error 字段')
})

test('GET /api/targets：离线与上游非 2xx 都降级成 ok:false + 错误码', async () => {
  const offline = build([cloud], {
    fetchImpl: async () => {
      throw new TypeError('connect ECONNREFUSED')
    },
  })
  const down = await offline.proxy.handle(request({ pathname: '/api/targets' }))
  assert.equal(down.body[0].ok, false)
  assert.equal(down.body[0].error, ERROR.unreachable)
  assert.equal(down.body[0].protocol, null)

  const unauthorized = build([cloud], { fetchImpl: async () => reply({ error: 'unauthorized' }, 401) })
  const denied = await unauthorized.proxy.handle(request({ pathname: '/api/targets' }))
  assert.equal(denied.body[0].ok, false)
  assert.equal(denied.body[0].error, 'target-http-401')
})
