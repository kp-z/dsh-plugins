/**
 * DSH 客户端侧的「独立页要切会话」接收器。
 *
 * 独立页在系统浏览器里，只能 POST 给宿主；宿主用 SSE 把 { sessionId, title } 推给
 * 正在运行的 DSH 客户端。这里连上 /api/nav/events，收到事件就调 uiWorkspace.openSession。
 *
 * 只在 DSH 客户端里安装（client.js）；独立页不会执行本文件。
 */
export const NAV_EVENT_ENDPOINT = '/dsh-cove-task/api/nav/events'

export function installSessionBridge(options = {}) {
  const openSession = options.openSession
  const enabled = options.enabled !== false
  const ES = options.EventSourceImpl || (typeof EventSource === 'function' ? EventSource : null)
  const url = options.endpoint || NAV_EVENT_ENDPOINT
  if (!enabled || typeof openSession !== 'function' || !ES || !url) return () => {}
  let source = null
  try {
    source = new ES(url)
  } catch (error) {
    return () => {}
  }
  let active = null
  let queued = null
  const drain = () => {
    if (active || !queued) return
    const next = queued
    queued = null
    active = next
    let result
    try { result = openSession(next.sessionId, next.title, next) } catch (error) { result = Promise.reject(error) }
    Promise.resolve(result).catch(() => undefined).then(() => {
      if (active === next) active = null
      drain()
    })
  }
  source.addEventListener('open-session', (event) => {
    let payload = null
    try { payload = JSON.parse(event && event.data ? event.data : '{}') } catch { payload = null }
    const sessionId = payload && typeof payload.sessionId === 'string' ? payload.sessionId : String(payload && payload.sessionId || '')
    if (!sessionId) return
    const next = { ...payload, sessionId, title: String(payload.title || '') }
    /* 流程 2：同一目标只保留一个切换；不同目标排队，避免并发 openSession 互相 dispose。 */
    if (active?.sessionId === sessionId || queued?.sessionId === sessionId) return
    queued = next
    drain()
  })
  source.addEventListener('error', () => {
    /* EventSource 自带重连；这里只需要别让 error 冒到控制台。 */
  })
  return () => {
    try { source.close() } catch { /* 已关闭 */ }
  }
}
