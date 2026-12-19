import assert from 'node:assert/strict'
import { createAskDsh } from '../askDsh.js'

function fakeAdapter(options = {}) {
  const calls = []
  const sessions = new Map()
  let clock = 1000
  const adapter = {
    now: () => clock,
    sleep: async (ms) => { clock += Math.max(1, ms) },
    pollMs: 10,
    timeoutMs: 500,
    workspace: async () => ({ ok: true, dir: '/cove' }),
    ensureSession: async ({ sessionId, cwd, title, policy }) => {
      calls.push(['ensure', sessionId, cwd, title, policy])
      if (!sessions.has(sessionId)) {
        sessions.set(sessionId, { phase: { kind: 'idle' }, messages: [] })
        return { ok: true, created: true }
      }
      return { ok: true, created: false }
    },
    getAgent: async (sessionId) => sessions.get(sessionId),
    prompt: async ({ sessionId, requestId, text }) => {
      calls.push(['prompt', sessionId, requestId, text])
      if (options.promptError) throw new Error(options.promptError)
      const session = sessions.get(sessionId)
      session.phase = { kind: 'running' }
      session.delivered = false
      // 模拟下一轮 assistant 文本：轮询时给出，running 结束由 readSnapshot 的轮次控制
      session.pending = options.reply !== undefined ? options.reply : 'AI 结果'
    },
    readSnapshot: async (sessionId) => {
      const session = sessions.get(sessionId)
      if (session.pending && !session.delivered) {
        session.messages.push(session.pending)
        session.pending = ''
        session.delivered = true
        session.phase = { kind: 'idle' }
      }
      return { count: session.messages.length, last: session.messages.at(-1) || '' }
    },
    archiveSession: async (sessionId) => { calls.push(['archive', sessionId]) },
  }
  return { adapter, calls, sessions }
}

// 1. run 会话：每次新建，成功后归档，输出文本。
{
  const { adapter, calls } = fakeAdapter({ reply: '优化后的 Prompt' })
  const askDsh = createAskDsh(adapter)
  const result = await askDsh({
    jobId: 'job-1',
    capability: 'task.prompt.optimize',
    system: '系统指令',
    text: '任务材料',
    output: { type: 'text' },
    session: { policy: 'run', title: 'Cove · Prompt 优化' },
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.text, '优化后的 Prompt')
  assert.equal(result.jobId, 'job-1')
  assert.match(result.sessionId, /^cove-ai-task-prompt-optimize-/)
  assert.equal(calls.filter(([kind]) => kind === 'archive').length, 1, 'run 成功后归档')
  const promptCall = calls.find(([kind]) => kind === 'prompt')
  assert.equal(promptCall[2], 'job-1')
  assert.match(promptCall[3], /系统指令\n\n任务材料/)
}

// 2. feature 会话：同一天复用同一会话，不归档；不同 capability 不串会话。
{
  const { adapter, calls } = fakeAdapter({ reply: '洞察结果' })
  const askDsh = createAskDsh(adapter)
  const first = await askDsh({ jobId: 'f1', capability: 'insight.run', text: '材料1', output: { type: 'text' }, session: { policy: 'feature', key: 'insight' } })
  const second = await askDsh({ jobId: 'f2', capability: 'insight.run', text: '材料2', output: { type: 'text' }, session: { policy: 'feature', key: 'insight' } })
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(first.sessionId, second.sessionId, 'feature 同日复用')
  assert.equal(calls.filter(([kind]) => kind === 'archive').length, 0, 'feature 不归档')
  assert.equal(calls.filter(([kind]) => kind === 'ensure').length, 2)
}

// 3. 需求澄清：出题 keepOpen，最终合成复用同一 session 并归档。
{
  const { adapter, calls } = fakeAdapter({ reply: '{"questions":[{"question":"Q","options":["A","B"]}]}' })
  const askDsh = createAskDsh(adapter)
  const questions = await askDsh({
    jobId: 'c1',
    capability: 'task.clarify.questions',
    text: '标题',
    output: { type: 'json', validate: (value) => Array.isArray(value.questions) },
    session: { policy: 'run', title: 'Cove · 需求澄清', keepOpen: true },
  })
  assert.equal(questions.ok, true)
  assert.equal(questions.data.questions[0].question, 'Q')
  assert.equal(calls.filter(([kind]) => kind === 'archive').length, 0, 'keepOpen 不归档')
  const sessionId = questions.sessionId
  const merged = await askDsh({
    jobId: 'c2',
    capability: 'task.prompt.optimize',
    text: '结合回答',
    output: { type: 'text' },
    session: { policy: 'run', title: 'Cove · 需求澄清', sessionId },
  })
  assert.equal(merged.ok, true)
  assert.equal(merged.sessionId, sessionId, '复用同一条澄清会话')
  assert.deepEqual(calls.filter(([kind]) => kind === 'archive'), [['archive', sessionId]])
}

// 4. 失败：坏 JSON 返回 INVALID_OUTPUT，不归档；超时返回 TIMEOUT；取消返回 CANCELLED。
{
  const { adapter, calls } = fakeAdapter({ reply: 'not json' })
  const askDsh = createAskDsh(adapter)
  const bad = await askDsh({ jobId: 'j1', capability: 'task.clarify.questions', text: 'x', output: { type: 'json' }, session: { policy: 'run' } })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'INVALID_OUTPUT')
  assert.equal(calls.filter(([kind]) => kind === 'archive').length, 0, '失败保留会话排查')

  const timeoutAdapter = fakeAdapter({ reply: '' })
  timeoutAdapter.adapter.timeoutMs = 20
  timeoutAdapter.adapter.pollMs = 5
  const timeoutDsh = createAskDsh(timeoutAdapter.adapter)
  const timedOut = await timeoutDsh({ jobId: 'j2', capability: 'task.prompt.optimize', text: 'x', output: { type: 'text' }, session: { policy: 'run' }, timeoutMs: 20 })
  assert.equal(timedOut.ok, false)
  assert.equal(timedOut.code, 'TIMEOUT')

  const { adapter: cancelAdapter, calls: cancelCalls } = fakeAdapter()
  const cancelDsh = createAskDsh(cancelAdapter)
  const controller = new AbortController()
  controller.abort()
  const cancelled = await cancelDsh({ jobId: 'j3', capability: 'task.prompt.optimize', text: 'x', output: { type: 'text' }, session: { policy: 'run' }, signal: controller.signal })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'CANCELLED')
  assert.equal(cancelCalls.filter(([kind]) => kind === 'prompt').length, 0)
}

// 5. 投递失败：SESSION_FAILED，无后台回退。
{
  const { adapter } = fakeAdapter({ promptError: 'session offline' })
  const askDsh = createAskDsh(adapter)
  const failed = await askDsh({ jobId: 'j4', capability: 'task.prompt.optimize', text: 'x', output: { type: 'text' }, session: { policy: 'run' } })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'SESSION_FAILED')
  assert.match(failed.error, /session offline/)
}

// 6. close 用于取消澄清时归档临时会话。
{
  const { adapter, calls } = fakeAdapter()
  const askDsh = createAskDsh(adapter)
  const closed = await askDsh.close('cove-ai-clarify-1')
  assert.equal(closed.ok, true)
  assert.deepEqual(calls.filter(([kind]) => kind === 'archive'), [['archive', 'cove-ai-clarify-1']])
}

// 7. 指标：调用量 / 成功率 / 错误数 / 耗时。
{
  const { adapter } = fakeAdapter({ reply: 'ok' })
  const askDsh = createAskDsh(adapter)
  await askDsh({ capability: 'cap.a', text: 'x', output: { type: 'text' }, session: { policy: 'run' } })
  const metrics = askDsh.metrics()
  assert.equal(metrics.calls, 1)
  assert.equal(metrics.ok, 1)
  assert.equal(metrics.error, 0)
  assert.equal(metrics.successRate, 1)
  assert.equal(metrics.byCapability['cap.a'].calls, 1)
  assert.ok(metrics.avgDurationMs >= 0)

  const badAdapter = fakeAdapter({ reply: 'bad json' })
  const badDsh = createAskDsh(badAdapter.adapter)
  await badDsh({ capability: 'cap.b', text: 'x', output: { type: 'json' }, session: { policy: 'run' } })
  const badMetrics = badDsh.metrics()
  assert.equal(badMetrics.calls, 1)
  assert.equal(badMetrics.error, 1)
  assert.equal(badMetrics.successRate, 0)
  assert.equal(badMetrics.timeoutRate, 0)
}

// 7.1 没有可用模型：明确返回 NO_MODEL，不创建后台模型调用。
{
  const { adapter } = fakeAdapter()
  adapter.ensureSession = async () => ({ ok: false, code: 'NO_MODEL', error: '没有可用的模型' })
  const askDsh = createAskDsh(adapter)
  const result = await askDsh({ capability: 'cap.nomodel', text: 'x', output: { type: 'text' }, session: { policy: 'run' } })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_MODEL')
}

// 8. 会话清理：feature 跨日归档、run 失败保留超过 24h 归档。
{
  const { adapter } = fakeAdapter()
  const tsOld = Date.parse('2026-12-18T00:00:00Z')
  const tsNow = Date.parse('2026-12-20T12:00:00Z')
  const oldRun = 'cove-ai-task-prompt-optimize-' + tsOld.toString(36) + '-abcd'
  const todayInsight = 'cove-ai-insight-20261220'
  const oldInsight = 'cove-ai-insight-20261219'
  const askDsh = createAskDsh({ ...adapter, listSessions: async () => [oldRun, todayInsight, oldInsight] })
  const cleaned = await askDsh.cleanupStale({ now: tsNow })
  assert.equal(JSON.stringify(cleaned.archived.sort()), JSON.stringify([oldRun, oldInsight].sort()))
}

console.log('ASK_DSH_OK: run/feature sessions, reuse, archive, json, timeout, cancel, no fallback')
