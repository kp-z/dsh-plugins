/**
 * token 用量统计（task-68）。
 *
 * ## 这个文件在钉什么
 *
 * 不是"能跑通"，而是**口径**：夹具里同时放了带 provider usage 的轮次、缺 usage 的轮次、
 * 坏行、窗口外的事件、以及 cacheRead——每一项的期望值都是手算出来的。改口径时这里必须一起
 * 改，否则"billable 到底含不含缓存"会在两处（measure-tokens 与这里）慢慢漂开。
 *
 * 数据源用临时目录里的**未压缩 jsonl**（最省事），压缩路径单独测一次（机器上没有 zstd 就跳过）。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { createServer } from 'node:http'

import { resolveConfig } from '../lib/config.js'
import { createPluginState } from '../lib/state.js'
import { createEventHub, createRuntime } from '../lib/runtime/index.js'
import { createHandler } from '../lib/routes/index.js'
import { createTokenUsage } from '../lib/usage/token-usage.js'

const HOUR = 60 * 60 * 1000
/** 夹具里的"现在"。用真实的现在，好让新写出的文件 mtime 落在 24h 窗口里。 */
const NOW = Date.now()

const tempDirs = []
after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

/** 路由测试用的前缀（与插件默认一致）。 */
const PREFIX = '/agent-world'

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

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'xcity-tokens-'))
  tempDirs.push(home)
  return home
}

/** 造一篇会话日志：`<home>/sessions/<slug>/<sessionId>/session.v4.jsonl`。 */
async function writeSession(home, slug, sessionId, lines) {
  const dir = join(home, 'sessions', slug, sessionId)
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl')
  await writeFile(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'), 'utf8')
  return file
}

const text = (value) => ({ type: 'text', text: value })

/** 一轮**带** provider usage 的调用。 */
function turnWithUsage(turn, time, usage) {
  return [
    { type: 'turn/start', time, data: { turn } },
    // 输入字符即使很长也不该参与估算：这一轮走的是真值。
    { type: 'user/message', time, data: { turn, content: [text('x'.repeat(400))] } },
    {
      type: 'assistant/message',
      time,
      data: {
        turn,
        message: { role: 'assistant', content: [text('hello')] },
        usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cacheReadTokens },
      },
    },
  ]
}

/** 一轮**缺** usage 的调用：估算 = ceil((该轮输入字符 + 本条输出字符) / 4)。 */
function turnWithoutUsage(turn, time, inputChars, outputChars) {
  return [
    { type: 'turn/start', time, data: { turn } },
    { type: 'user/message', time, data: { turn, content: [text('x'.repeat(inputChars))] } },
    {
      type: 'assistant/message',
      time,
      data: { turn, message: { role: 'assistant', content: [text('y'.repeat(outputChars))] } },
    },
  ]
}

/**
 * 主夹具。
 *
 * sess-1：
 *   轮 1 带 usage：input 100 / output 50 / cacheRead 1000（它的 400 字输入**不**参与估算）
 *   轮 2 缺 usage：输入 40 字 + 输出 4 字 → ceil(44/4) = 11
 *   一行坏行
 *   轮 3 发生在 48 小时前（窗口外：24h 读数不该看到它）
 * sess-2：
 *   轮 1 带 usage：input 7 / output 3 / cacheRead 0
 */
async function makeFixture() {
  const home = await makeHome()
  await writeSession(home, 'ws-a', 'sess-1', [
    ...turnWithUsage(1, NOW - 2000, { inputTokens: 100, outputTokens: 50, cacheReadTokens: 1000 }),
    ...turnWithoutUsage(2, NOW - 1500, 40, 4),
    'not json at all {',
    ...turnWithUsage(3, NOW - 48 * HOUR, { inputTokens: 9999, outputTokens: 111, cacheReadTokens: 0 }),
  ])
  await writeSession(home, 'ws-a', 'sess-2', [
    ...turnWithUsage(1, NOW - 1000, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0 }),
  ])
  return home
}

const REPORT_KEYS = [
  'badLines',
  'billableTokens',
  'cacheReadTokens',
  'inputTokens',
  'outputTokens',
  'scannedFiles',
  'since',
  'totalFiles',
  'turns',
  'turnsEstimated',
  'turnsWithUsage',
  'unreadableFiles',
  'until',
  'windowHours',
]

// ── 口径 ────────────────────────────────────────────────────────────────────

test('24h 窗口：真实 usage 优先、缺 usage 的轮次按 chars/4 估算、坏行只计数', async () => {
  const home = await makeFixture()
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')

  assert.deepEqual(Object.keys(report).sort(), REPORT_KEYS, '字段表变了要同步面板与文档')
  // sess-1 轮 1（真值）+ sess-2 轮 1（真值）
  assert.equal(report.inputTokens, 107)
  assert.equal(report.outputTokens, 53)
  // cacheRead **单列**，不进主口径
  assert.equal(report.cacheReadTokens, 1000)
  assert.equal(report.turns, 3)
  assert.equal(report.turnsWithUsage, 2)
  // sess-1 轮 2 缺 usage：ceil((40 + 4) / 4) = 11
  assert.equal(report.turnsEstimated, 1)
  // 主口径 = input + output + 估算，**不含** cacheRead
  assert.equal(report.billableTokens, 107 + 53 + 11)
  assert.ok(report.billableTokens < report.inputTokens + report.cacheReadTokens, 'cacheRead 混进主口径的话这里会翻倍')
  assert.equal(report.badLines, 1, '坏行要计数，不能静默')
  assert.equal(report.unreadableFiles, 0)
  assert.equal(report.scannedFiles, 2)
  assert.equal(report.totalFiles, 2)
  assert.equal(report.windowHours, 24)
  assert.equal(report.since, new Date(NOW - 24 * HOUR).toISOString())
  assert.equal(report.until, new Date(NOW).toISOString())
})

test('all 窗口：把窗口外那轮也算进来，windowHours / since 是 null', async () => {
  const home = await makeFixture()
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('all')

  assert.equal(report.windowHours, null)
  assert.equal(report.since, null, '没有窗口就没有起点，不能编一个')
  assert.equal(report.turns, 4, '48 小时前那一轮在 all 里要算')
  assert.equal(report.turnsWithUsage, 3)
  assert.equal(report.inputTokens, 107 + 9999)
  assert.equal(report.outputTokens, 53 + 111)
  assert.equal(report.billableTokens, 107 + 9999 + 53 + 111 + 11)
})

test('窗口裁剪：窗口外的事件连"输入字符"也不该计入估算', async () => {
  const home = await makeHome()
  // 轮 1 在窗口外（带 usage），轮 2 在窗口内（缺 usage，输入只有 8 字）。
  await writeSession(home, 'ws', 'sess', [
    ...turnWithUsage(1, NOW - 30 * HOUR, { inputTokens: 5000, outputTokens: 500, cacheReadTokens: 0 }),
    ...turnWithoutUsage(2, NOW - 1000, 8, 4),
  ])
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.turns, 1)
  assert.equal(report.inputTokens, 0)
  // 若窗口外那轮的输入字符被算进了 turnChars，这里会远大于 3。
  assert.equal(report.billableTokens, Math.ceil((8 + 4) / 4))
})

test('data.message.usage 也认（兼容路径），不重复计数', async () => {
  const home = await makeHome()
  await writeSession(home, 'ws', 'sess', [
    { type: 'turn/start', time: NOW - 1000, data: { turn: 1 } },
    {
      type: 'assistant/message',
      time: NOW - 1000,
      data: {
        turn: 1,
        message: { role: 'assistant', content: [text('hi')], usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 2 } },
      },
    },
  ])
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.turnsWithUsage, 1)
  assert.equal(report.turnsEstimated, 0)
  assert.equal(report.inputTokens, 20)
  assert.equal(report.billableTokens, 25)
})

test('窗口外的日志文件根本不读：mtime 早于窗口起点就跳过', async () => {
  const home = await makeFixture()
  const stale = join(home, 'sessions', 'ws-b', 'sess-old', 'session.v4.jsonl')
  await mkdir(join(stale, '..'), { recursive: true })
  await writeFile(stale, JSON.stringify({ type: 'assistant/message', time: NOW - 72 * HOUR, data: { usage: { inputTokens: 1 } } }), 'utf8')
  const old = new Date(NOW - 72 * HOUR)
  await utimes(stale, old, old)

  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.totalFiles, 2, '老文件不在窗口内，不该出现在窗口内的文件数里')
  assert.equal(report.scannedFiles, 2)
})

// ── 降级 ────────────────────────────────────────────────────────────────────

test('读不了的压缩日志只计数（unreadableFiles），不抛也不 500', async () => {
  const home = await makeHome()
  const dir = join(home, 'sessions', 'ws', 'sess-z')
  await mkdir(dir, { recursive: true })
  // 不是合法的 zstd 帧：无论机器上有没有 zstd，zstd -dc 都会失败 → 走降级分支。
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'definitely not a zstd frame', 'utf8')

  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.unreadableFiles, 1)
  assert.equal(report.scannedFiles, 0)
  assert.equal(report.billableTokens, 0, '读不到就是 0，不能因为读不到而崩')
})

test('同一会话的压缩与未压缩两份只算一次（压缩优先）', async () => {
  const home = await makeHome()
  const dir = join(home, 'sessions', 'ws', 'sess-both')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl'), JSON.stringify({ type: 'assistant/message', time: NOW - 1000, data: { usage: { inputTokens: 5, outputTokens: 5 } } }), 'utf8')
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'garbage', 'utf8')

  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.totalFiles, 1, '两份会被算成两个会话——那是同一份日志')
})

test('真正的压缩日志能读（机器上没有 zstd 就跳过）', async (t) => {
  const home = await makeHome()
  const dir = join(home, 'sessions', 'ws', 'sess-real')
  await mkdir(dir, { recursive: true })
  const plain = join(dir, 'session.v4.jsonl')
  await writeFile(plain, JSON.stringify({ type: 'assistant/message', time: NOW - 1000, data: { usage: { inputTokens: 42, outputTokens: 8, cacheReadTokens: 3 } } }), 'utf8')
  const target = join(dir, 'session.v4.jsonl.zstd')
  const made = spawnSync('zstd', ['-q', '-f', '-o', target, plain], { encoding: 'utf8' })
  if (made.error !== undefined || made.status !== 0) {
    t.skip('机器上没有 zstd：只测了降级路径')
    return
  }
  await rm(plain) // 只留压缩那份，才测得到解压路径

  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.scannedFiles, 1)
  assert.equal(report.unreadableFiles, 0)
  assert.equal(report.inputTokens, 42)
  assert.equal(report.outputTokens, 8)
  assert.equal(report.cacheReadTokens, 3)
  assert.equal(report.billableTokens, 50)
})

// ── 缓存与上限 ──────────────────────────────────────────────────────────────

test('结果缓存 30s：期内拿旧结果，过期后重扫', async () => {
  let clock = NOW
  const home = await makeHome()
  await writeSession(home, 'ws', 'sess', [
    ...turnWithUsage(1, NOW - 1000, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 }),
  ])
  const usage = createTokenUsage({ home, now: () => clock })

  assert.equal((await usage.read('24h')).billableTokens, 15)

  await writeSession(home, 'ws', 'sess', [
    ...turnWithUsage(1, NOW - 1000, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 }),
    ...turnWithUsage(2, NOW - 900, { inputTokens: 100, outputTokens: 100, cacheReadTokens: 0 }),
  ])
  clock += 10_000
  assert.equal((await usage.read('24h')).billableTokens, 15, '10 秒内不该重扫日志')

  clock += 21_000
  assert.equal((await usage.read('24h')).billableTokens, 215, '过了 30s 要重扫')
})

test('单次扫描上限：超过 maxFiles 的文件不读，但 totalFiles 报出真实窗口内数量', async () => {
  const home = await makeHome()
  for (let i = 0; i < 5; i += 1) {
    await writeSession(home, 'ws', 'sess-' + String(i), [
      ...turnWithUsage(1, NOW - 1000 - i, { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0 }),
    ])
  }
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0, maxFiles: 2 }).read('24h')
  assert.equal(report.totalFiles, 5, 'totalFiles 要说真话，人才知道有没有被截断')
  assert.equal(report.scannedFiles, 2)
  assert.equal(report.turns, 2)
})

test('没有 sessions 目录（全新 DSH_HOME）：零值，不抛', async () => {
  const home = await makeHome()
  const report = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).read('24h')
  assert.equal(report.billableTokens, 0)
  assert.equal(report.scannedFiles, 0)
  assert.equal(report.totalFiles, 0)
})
// ── 按会话拆开（R579：按角色的报表要用它）──────────────────────────────────

test('readSessions：每篇日志一行、带型号；聚合口径与 read() 逐项一致', async () => {
  const home = await makeHome()
  // sess-1 带型号（报表要按角色报型号），sess-2 没带（不能编一个）。
  await writeSession(home, 'ws', 'sess-1', [
    { type: 'turn/start', time: NOW - 1000, data: { turn: 1 } },
    {
      type: 'assistant/message',
      time: NOW - 1000,
      data: {
        turn: 1,
        message: { role: 'assistant', content: [text('hi')], source: { provider: 'mmt', model: 'claude-x' } },
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
      },
    },
  ])
  await writeSession(home, 'ws', 'sess-2', [
    ...turnWithUsage(1, NOW - 900, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0 }),
  ])

  const usage = createTokenUsage({ home, now: () => NOW, cacheMs: 0 })
  const scan = await usage.readSessions(24)
  assert.equal(scan.windowHours, 24)
  assert.deepEqual(scan.sessions.map((row) => row.sessionId), ['sess-1', 'sess-2'], '按计费量从大到小')
  assert.equal(scan.sessions[0].model, 'claude-x')
  assert.equal(scan.sessions[0].provider, 'mmt')
  assert.equal(scan.sessions[0].calls, 1)
  assert.equal(scan.sessions[0].billableTokens, 15)
  assert.equal(scan.sessions[1].model, null, '日志没带型号就是 null')

  // 同一份扫描：read() 与 readSessions() 的数字必须对得上（否则报表与总量会各说各话）。
  const report = await usage.read('24h')
  assert.equal(scan.sessions.reduce((sum, row) => sum + row.billableTokens, 0), report.billableTokens)
  assert.equal(scan.scannedFiles, report.scannedFiles)
})

test('readSessions：读不了的压缩日志仍然出行（readable:false），不能被读成「没花钱」', async () => {
  const home = await makeHome()
  const dir = join(home, 'sessions', 'ws', 'sess-bad')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'definitely not a zstd frame', 'utf8')

  const scan = await createTokenUsage({ home, now: () => NOW, cacheMs: 0 }).readSessions(null)
  assert.equal(scan.windowHours, null, 'null = 不限窗口')
  assert.equal(scan.unreadableFiles, 1)
  assert.equal(scan.sessions.length, 1, '读不了也要出行：少一行会被当成「这个会话没花钱」')
  assert.equal(scan.sessions[0].readable, false)
  assert.equal(scan.sessions[0].billableTokens, 0)
})

// ── HTTP 端点（GET /api/tokens）──────────────────────────────────────────────

/**
 * 路由层的三件事：默认窗口、非法窗口要 400、没注入要 503。
 * 真实扫描已经在上面测透了，这里只钉传输层的判断——所以注入一个假的 tokens()。
 */
test('GET /api/tokens：默认 24h、非法 window 400、没接 503', async () => {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  service.ensureWorld()
  const runtime = createRuntime({ service, tickMs: 100 })
  const asked = []
  const handler = createHandler(PREFIX, {
    service,
    runtime,
    source: createEventHub(),
    tickMs: 100,
    tokens: async (window) => {
      asked.push(window)
      return { billableTokens: window === 'all' ? 200 : 100, windowHours: window === 'all' ? null : 24 }
    },
  })
  const bare = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: 100 })
  try {
    await withServer(handler, async (base) => {
      const plain = await fetch(base + PREFIX + '/api/tokens')
      assert.equal(plain.status, 200)
      assert.equal((await plain.json()).billableTokens, 100, '不传 window 默认 24h')
      assert.deepEqual(asked, ['24h'])

      const all = await fetch(base + PREFIX + '/api/tokens?window=all')
      assert.equal((await all.json()).billableTokens, 200)

      const bad = await fetch(base + PREFIX + '/api/tokens?window=7d')
      assert.equal(bad.status, 400)
      assert.match((await bad.json()).error, /24h/)
      assert.deepEqual(asked, ['24h', 'all'], '非法窗口不该被当成默认值去扫日志')
    })
    await withServer(bare, async (base) => {
      const res = await fetch(base + PREFIX + '/api/tokens')
      assert.equal(res.status, 503, '没接就别给 0：0 token 会被当成事实')
    })
  } finally {
    runtime.stop()
  }
})
