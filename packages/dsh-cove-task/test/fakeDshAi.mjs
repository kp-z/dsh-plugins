/**
 * 测试用 DSH AI 会话假实现：让集成测试走真实 askDsh 网关而不联网。
 */
export function createFakeDshAi(options = {}) {
  const sessions = new Map()
  const calls = []
  const archived = []
  let reply = options.reply || (() => '')
  const workspace = {
    id: 'cove-ai-workspace',
    title: 'cove',
    path: '/tmp/cove-ai-test',
    sessionIds: [],
    async attachSession(id) {
      if (!this.sessionIds.includes(id)) this.sessionIds.push(id)
    },
  }
  const workspaceRegistry = {
    async resolveByPath() { return workspace },
    async create() { return workspace },
    async archiveSession(id) {
      archived.push(id)
      workspace.sessionIds = workspace.sessionIds.filter((item) => item !== id)
    },
    async unarchiveSession(id) {
      if (!workspace.sessionIds.includes(id)) workspace.sessionIds.push(id)
    },
    list() { return [] },
  }
  const agents = {
    async create({ sessionId }) {
      if (sessions.has(sessionId)) throw new Error('session exists')
      sessions.set(sessionId, { id: sessionId, phase: { kind: 'idle' }, messages: [] })
      return {}
    },
    get(sessionId) { return sessions.get(sessionId) },
    list() { return [...sessions.values()] },
  }
  const sessionController = {
    async prompt({ sessionId, requestId, content }) {
      const text = (Array.isArray(content) ? content : []).map((part) => String(part?.text || '')).join('\n')
      calls.push({ sessionId, requestId, text })
      const value = typeof reply === 'function' ? reply({ sessionId, requestId, text, calls }) : reply
      const session = sessions.get(sessionId)
      if (session) session.messages.push({ role: 'assistant', content: [{ type: 'text', text: String(value ?? '') }] })
      return {}
    },
    async inspect(sessionId) {
      const session = sessions.get(sessionId)
      if (!session) return undefined
      return { session: { id: sessionId }, messages: session.messages }
    },
  }
  return {
    services: { workspaceRegistry, agents, sessionController },
    calls,
    sessions,
    archived,
    workspace,
    setReply(next) { reply = next },
  }
}
