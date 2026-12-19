/**
 * askDsh：插件唯一的 AI 生成网关（流程 1）。
 *
 * 所有 AI 能力都通过 DSH 会话执行；本模块不直接调用 llm.stream，不做后台回退。
 * 依赖由 index.js 注入，便于单测会话策略、排队、超时、取消与输出校验。
 */

function asText(value) {
  return typeof value === 'string' ? value : ''
}

function dayStamp(now) {
  const d = new Date(now)
  const pad = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
}

function parseJsonText(text) {
  const raw = asText(text).trim()
  if (!raw) return { ok: false }
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fence ? fence[1].trim() : raw]
  const start = raw.search(/[\[{]/)
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'))
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate)
      if (value !== null && value !== undefined) return { ok: true, value }
    } catch {
      /* 试下一个候选 */
    }
  }
  return { ok: false }
}

function adaptOutput(output, text) {
  const type = output && output.type === 'json' ? 'json' : 'text'
  if (type === 'text') return { ok: true, data: text, text }
  const parsed = parseJsonText(text)
  if (!parsed.ok) return { ok: false, error: '模型返回的 JSON 无法解析' }
  if (output && typeof output.validate === 'function') {
    let valid = false
    try {
      valid = output.validate(parsed.value) !== false
    } catch {
      valid = false
    }
    if (!valid) return { ok: false, error: '模型返回的数据不符合要求' }
  }
  return { ok: true, data: parsed.value, text }
}

export function createAskDsh(adapter) {
  const locks = new Map()
  const now = typeof adapter?.now === 'function' ? adapter.now : Date.now
  const sleep = typeof adapter?.sleep === 'function'
    ? adapter.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const pollMs = Math.max(1, Number(adapter?.pollMs) || 1200)
  const defaultTimeoutMs = Math.max(1, Number(adapter?.timeoutMs) || 120000)

  function cancelled(jobId, sessionId) {
    return { ok: false, jobId, code: 'CANCELLED', error: 'AI 生成已取消', ...(sessionId ? { sessionId } : {}) }
  }

  function failure(jobId, code, error, sessionId, started) {
    return {
      ok: false,
      jobId,
      code,
      error: String(error || 'AI 生成失败'),
      ...(sessionId ? { sessionId } : {}),
      durationMs: Math.max(0, now() - started),
    }
  }

  async function withSessionLock(sessionId, run) {
    const previous = locks.get(sessionId) || Promise.resolve()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const tail = previous.then(() => gate)
    locks.set(sessionId, tail)
    await previous
    try {
      return await run()
    } finally {
      release()
      if (locks.get(sessionId) === tail) locks.delete(sessionId)
    }
  }

  async function executeAskDsh(request = {}) {
    const started = now()
    const jobId = asText(request.jobId).trim() || ('ai-' + started.toString(36) + '-' + Math.random().toString(36).slice(2, 8))
    const capability = asText(request.capability).trim() || 'unknown'
    const policy = request.session && request.session.policy === 'feature' ? 'feature' : 'run'
    const featureKey = asText(request.session && request.session.key).trim()
    const reuseSessionId = asText(request.session && request.session.sessionId).trim()
    const keepOpen = Boolean(request.session && request.session.keepOpen === true)
    const title = asText(request.session && request.session.title).trim()
    const timeoutMs = Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : defaultTimeoutMs
    const deadline = started + timeoutMs
    const signal = request.signal

    if (policy === 'feature' && !featureKey) return failure(jobId, 'SESSION_FAILED', 'feature 会话缺少 key', '', started)
    if (signal && signal.aborted) return cancelled(jobId)
    const promptText = [asText(request.system).trim(), asText(request.text).trim()].filter(Boolean).join('\n\n')
    if (!promptText) return failure(jobId, 'SESSION_FAILED', '缺少 AI 输入', '', started)

    const workspace = await adapter.workspace().catch((error) => ({ ok: false, error: String(error && error.message || error) }))
    if (!workspace || workspace.ok === false) {
      return failure(jobId, 'SESSION_FAILED', workspace && workspace.error || 'cove 项目不可用', '', started)
    }

    const sessionId = reuseSessionId || (policy === 'feature'
      ? 'cove-ai-' + featureKey.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40) + '-' + dayStamp(now())
      : 'cove-ai-' + capability.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) + '-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 6))

    return withSessionLock(sessionId, async () => {
      if (signal && signal.aborted) return cancelled(jobId, sessionId)
      try {
        const ensured = await adapter.ensureSession({ sessionId, cwd: workspace.dir, title, policy })
        if (!ensured || ensured.ok === false) {
          return failure(jobId, ensured && ensured.code || 'SESSION_FAILED', ensured && ensured.error || '创建会话失败', sessionId, started)
        }
      } catch (error) {
        return failure(jobId, 'SESSION_FAILED', String(error && error.message || error), sessionId, started)
      }

      /* 复用会话先等空闲，避免把上一轮未完成的回复算成本轮结果。 */
      let idle = false
      while (now() < deadline) {
        if (signal && signal.aborted) return cancelled(jobId, sessionId)
        let agent
        try { agent = await adapter.getAgent(sessionId) } catch { agent = undefined }
        const running = Boolean(agent && (agent.phase?.kind === 'running' || agent.isRunning === true))
        if (!running) { idle = true; break }
        await sleep(Math.min(pollMs, Math.max(0, deadline - now())))
      }
      if (!idle) return failure(jobId, 'TIMEOUT', '等待会话空闲超时', sessionId, started)

      let baseline = { count: 0, last: '' }
      try {
        const snapshot = await adapter.readSnapshot(sessionId)
        if (snapshot && typeof snapshot === 'object') baseline = snapshot
      } catch {
        /* 无历史时按 0 条起算 */
      }

      try {
        await adapter.prompt({ sessionId, requestId: jobId, text: promptText, signal })
      } catch (error) {
        return failure(jobId, 'SESSION_FAILED', '投递提示失败：' + String(error && error.message || error), sessionId, started)
      }

      while (now() < deadline) {
        if (signal && signal.aborted) return cancelled(jobId, sessionId)
        await sleep(Math.min(pollMs, Math.max(1, deadline - now())))
        if (signal && signal.aborted) return cancelled(jobId, sessionId)
        if (now() >= deadline) break
        let agent
        try { agent = await adapter.getAgent(sessionId) } catch { agent = undefined }
        const running = Boolean(agent && (agent.phase?.kind === 'running' || agent.isRunning === true))
        let snapshot = { count: 0, last: '' }
        try {
          const value = await adapter.readSnapshot(sessionId)
          if (value && typeof value === 'object') snapshot = value
        } catch {
          /* 读取暂时失败继续轮询 */
        }
        if (snapshot.count > baseline.count && asText(snapshot.last).trim() && !running) {
          const adapted = adaptOutput(request.output, snapshot.last)
          if (!adapted.ok) return failure(jobId, 'INVALID_OUTPUT', adapted.error, sessionId, started)
          if (policy === 'run' && !keepOpen) {
            try { await adapter.archiveSession(sessionId) } catch { /* 归档失败不影响结果 */ }
          }
          return {
            ok: true,
            jobId,
            data: adapted.data,
            text: adapted.text,
            sessionId,
            durationMs: Math.max(0, now() - started),
          }
        }
      }
      return failure(jobId, 'TIMEOUT', '会话在限定时间内没有给出结果', sessionId, started)
    })
  }

  const metrics = new Map()
  function recordMetric(capability, result, durationMs) {
    const key = asText(capability).trim() || 'unknown'
    const row = metrics.get(key) || { calls: 0, ok: 0, error: 0, timeout: 0, cancelled: 0, totalDurationMs: 0 }
    row.calls += 1
    if (result && result.ok === true) row.ok += 1
    else if (result && result.code === 'TIMEOUT') row.timeout += 1
    else if (result && result.code === 'CANCELLED') row.cancelled += 1
    else row.error += 1
    row.totalDurationMs += Math.max(0, Number(durationMs) || 0)
    metrics.set(key, row)
  }

  /* 流程 1：所有 AI 生成经此入口，统一记录调用量、成功率、超时率与耗时。 */
  async function askDsh(request = {}) {
    const started = now()
    const capability = asText(request && request.capability).trim() || 'unknown'
    const result = await executeAskDsh(request)
    recordMetric(capability, result, result && result.durationMs != null ? result.durationMs : now() - started)
    return result
  }

  askDsh.metrics = () => {
    const byCapability = {}
    const total = { calls: 0, ok: 0, error: 0, timeout: 0, cancelled: 0, totalDurationMs: 0 }
    for (const [capability, row] of metrics) {
      const calls = row.calls || 0
      byCapability[capability] = {
        ...row,
        successRate: calls ? row.ok / calls : 0,
        timeoutRate: calls ? row.timeout / calls : 0,
        avgDurationMs: calls ? Math.round(row.totalDurationMs / calls) : 0,
      }
      total.calls += row.calls
      total.ok += row.ok
      total.error += row.error
      total.timeout += row.timeout
      total.cancelled += row.cancelled
      total.totalDurationMs += row.totalDurationMs
    }
    return {
      ...total,
      successRate: total.calls ? total.ok / total.calls : 0,
      timeoutRate: total.calls ? total.timeout / total.calls : 0,
      avgDurationMs: total.calls ? Math.round(total.totalDurationMs / total.calls) : 0,
      byCapability,
    }
  }

  /* 流程 2：清理过期的 AI 会话：feature 按日轮换；run 失败保留超过 24 小时后归档。 */
  askDsh.cleanupStale = async ({ now: at = now(), maxRunAgeMs = 24 * 60 * 60_000 } = {}) => {
    if (typeof adapter.listSessions !== 'function') return { archived: [] }
    const ids = await adapter.listSessions().catch(() => [])
    const today = dayStamp(at)
    const archived = []
    for (const raw of Array.isArray(ids) ? ids : []) {
      const id = asText(raw).trim()
      if (!id) continue
      let stale = false
      if (id.startsWith('cove-ai-insight-') || id.startsWith('cove-insight-')) {
        const match = /(\d{8})$/.exec(id)
        stale = !match || match[1] < today
      } else if (id.startsWith('cove-ai-')) {
        const parts = id.split('-')
        const stamp = parseInt(parts[parts.length - 2] || '', 36)
        stale = Number.isFinite(stamp) && stamp > 0 && at - stamp > maxRunAgeMs
      } else {
        continue
      }
      if (!stale) continue
      try {
        await adapter.archiveSession(id)
        archived.push(id)
      } catch {
        /* 归档失败下次清理再试 */
      }
    }
    return { archived }
  }

  askDsh.close = async (sessionId) => {
    const id = asText(sessionId).trim()
    if (!id) return { ok: false, error: '缺少 sessionId' }
    try {
      await adapter.archiveSession(id)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: String(error && error.message || error) }
    }
  }

  return askDsh
}
