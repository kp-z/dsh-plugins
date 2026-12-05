import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSidebarHalf } from '../src/client/sidebar-tab.js'

// ① 从真实 apply 入口捕获消息桥，用受控定时器核对跳转和回执的顺序。
function mountBridge({ sidebar, openError, selectedSession } = {}) {
  const listeners = new Map()
  const cleanups = []
  const timers = []
  const calls = []
  const replies = []
  let selection = 'old-session'
  const original = { window: globalThis.window, document: globalThis.document, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  globalThis.window = {
    location: { origin: 'http://localhost' },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  }
  globalThis.document = { getElementById: () => ({}), title: '' }
  globalThis.setTimeout = (fn) => { timers.push(fn); return timers.length }
  globalThis.clearTimeout = () => {}
  const uiWorkspace = {
    openSession(id) {
      calls.push(['session', id])
      if (openError) throw new Error(openError)
      selection = selectedSession || id
    },
    selection: { getSnapshot: () => ({ sessionId: selection }) },
  }
  const betterSidebar = sidebar === undefined ? {
    registerTab: () => () => {},
    openTab: (seed, scope) => calls.push(['tab', seed, scope]),
  } : sidebar
  const ctx = {
    get: (name) => ({ uiWorkspace, betterSidebar })[name],
    effect(fn) { cleanups.push(fn()) },
  }
  createSidebarHalf({ React: {}, h: () => ({}) }).apply(ctx)
  return {
    calls, replies,
    send(data, origin = 'http://localhost') {
      listeners.get('message')({ origin, data: { type: 'dsh-cove-task:open-session', sessionId: 'new-session', ...data }, source: { postMessage: (message) => replies.push(message) } })
    },
    settle() { for (const fn of timers.splice(0)) fn() },
    dispose() {
      for (const cleanup of cleanups) cleanup?.()
      Object.assign(globalThis, original)
    },
  }
}

function withBridge(options, run) {
  const bridge = mountBridge(options)
  try { run(bridge) } finally { bridge.dispose() }
}

test('explicit true opens and reveals Cove Task in the requested session before verification', () => {
  withBridge({}, (bridge) => {
    bridge.send({ openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [
      ['session', 'new-session'],
      ['tab', { type: 'cove-task', id: 'cove-task', title: 'Cove Task', reveal: true }, { sessionId: 'new-session' }],
    ])
    assert.equal(bridge.replies.length, 0)
    bridge.settle()
    assert.equal(bridge.replies[0].ok, true)
    assert.equal(bridge.replies[0].sessionId, 'new-session')
  })
})

test('ordinary navigation and non-boolean opt-ins leave the sidebar alone', () => {
  for (const value of [undefined, false, 'true', 1]) {
    withBridge({}, (bridge) => {
      bridge.send({ openCoveSidebar: value })
      assert.deepEqual(bridge.calls, [['session', 'new-session']])
      bridge.settle()
      assert.equal(bridge.replies[0].ok, true)
    })
  }
})

test('optional sidebar absence, missing method, or thrown open preserves navigation receipt', () => {
  for (const sidebar of [null, { registerTab: () => () => {} }, { registerTab: () => () => {}, openTab() { throw new Error('sidebar failed') } }]) {
    withBridge({ sidebar }, (bridge) => {
      bridge.send({ openCoveSidebar: true })
      assert.deepEqual(bridge.calls, [['session', 'new-session']])
      bridge.settle()
      assert.equal(bridge.replies[0].ok, true)
    })
  }
})

test('failed session open never opens the sidebar and reports the failure', () => {
  withBridge({ openError: 'session failed' }, (bridge) => {
    bridge.send({ openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [['session', 'new-session']])
    assert.equal(bridge.replies[0].ok, false)
    assert.equal(bridge.replies[0].reason, 'session failed')
  })
})

test('session verification still reports a selection mismatch', () => {
  withBridge({ selectedSession: 'wrong-session' }, (bridge) => {
    bridge.send({ openCoveSidebar: true })
    bridge.settle()
    assert.equal(bridge.replies[0].ok, false)
    assert.match(bridge.replies[0].reason, /wrong-session/)
  })
})

test('cross-origin and empty-session messages trigger no navigation or reveal', () => {
  withBridge({}, (bridge) => {
    bridge.send({ openCoveSidebar: true }, 'https://other.example')
    bridge.send({ sessionId: '', openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [])
    assert.deepEqual(bridge.replies, [])
  })
})
