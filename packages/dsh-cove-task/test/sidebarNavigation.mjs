import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSidebarHalf } from '../src/client/sidebar-tab.js'
import { createStateStore } from '../src/client/stateStore.js'

// ① 从真实 apply 入口捕获消息桥，用受控定时器核对跳转和回执的顺序。
function mountBridge({ sidebar, openError, selectedSession, resumeError, completion, selectionAfterComplete = "" } = {}) {
  const listeners = new Map()
  const cleanups = []
  const timers = []
  const calls = []
  const stateStore = createStateStore({ host: { sessionId: 'old-session' } })
  const revealedSelections = []
  const replies = []
  let selection = 'old-session'
  const posts = []
  const original = { window: globalThis.window, document: globalThis.document, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, fetch: globalThis.fetch }
  /* 跳会话前先请宿主加载会话：这里记下请求，返回成功。 */
  globalThis.fetch = (url, init) => {
    posts.push([String(url), JSON.parse(String(init?.body || '{}'))])
    if (String(url).endsWith('/tasks/complete')) {
      return Promise.resolve({ json: async () => {
        if (completion?.ok && selectionAfterComplete) selection = selectionAfterComplete
        return completion
      } })
    }
    return Promise.resolve({ ok: !resumeError, json: async () => resumeError ? { ok: false, error: resumeError } : { ok: true } })
  }
  globalThis.window = {
    location: { origin: 'http://localhost' },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  }
  globalThis.document = { getElementById: () => ({}), title: '', baseURI: 'http://localhost/' }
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
  const sidebarRight = sidebar === undefined ? { openTab(kind) {
    calls.push(['tab', kind])
    revealedSelections.push(stateStore.getSnapshot().selection)
  } } : sidebar
  const registeredTabs = []
  const sidebarRightTabs = { register: definition => { registeredTabs.push([definition]); return () => {} } }
  const slots = {
    inject(_name, factory) { return factory() || (() => {}) },
    register(options, component) {
      if (options.key === 'cove-task') {
        const frame = component({ sessionId: selection })
        source = { postMessage: (message) => replies.push(message) }
        frame.ref.current = { contentWindow: source }
        frame.onLoad()
        replies.length = 0
      }
      return () => {}
    },
  }
  const ctx = {
    get: (name) => ({ uiWorkspace, sidebarRight, sidebarRightTabs, slots })[name],
    effect(fn) { cleanups.push(fn()) },
  }
  let source
  const react = { useState: (value) => [value, () => {}], useRef: (current) => ({ current }), useEffect: () => {}, useCallback: (fn) => fn }
  const half = createSidebarHalf({ React: react, h: (_tag, props) => props })
  half.setStateStore(stateStore)
  half.apply(ctx)
  return {
    calls, replies, posts, registeredTabs, revealedSelections,
    /* 处理是异步的（先加载会话再切视图）：等一轮微任务再断言。 */
    async send(data, origin = 'http://localhost') {
      listeners.get('message')({ origin, data: { type: 'dsh-cove-task:open-session', sessionId: 'new-session', ...data }, source: source || { postMessage: (message) => replies.push(message) } })
      await new Promise((resolve) => setImmediate(resolve))
    },
    settle() { for (const fn of timers.splice(0)) fn() },
    setSource(value) { source = value },
    dispose() {
      for (const cleanup of cleanups) cleanup?.()
      half.setStateStore(null)
      Object.assign(globalThis, original)
    },
  }
}

async function withBridge(options, run) {
  const bridge = mountBridge(options)
  try { return await run(bridge) } finally { bridge.dispose() }
}

test('Cove 页签启用宿主的 keepMounted，切 session 不卸载 body', async () => {
  await withBridge({}, async (bridge) => {
    const definition = bridge.registeredTabs.find(([item]) => item.id === 'cove-task')?.[0];
    assert.equal(definition.keepMounted, true);
  });
});

test('先让宿主加载会话，再切视图并展开 Cove Task', async () => {
  await withBridge({}, async (bridge) => {
    await bridge.send({ openCoveSidebar: true })
    /* ① DSH 重启后 agent 都关了：跳视图之前必须先把会话加载回来，否则卡片点进去是空会话。 */
    assert.deepEqual(bridge.posts, [
      ['http://localhost/dsh-cove-task/api/sessions/resume', { sessionId: 'new-session' }],
    ])
    assert.deepEqual(bridge.calls, [
      ['session', 'new-session'],
      ['tab', 'cove-task'],
    ])
    assert.equal(bridge.replies.length, 0)
    bridge.settle()
    assert.equal(bridge.replies[0].ok, true)
    assert.equal(bridge.replies[0].sessionId, 'new-session')
    assert.deepEqual(bridge.calls.slice(2), [['tab', 'cove-task']], '切换完成后再次定位原生页签')
  })
})

test('目标会话确认后先写卡片选中，再显示 Cove 页签', async () => {
  await withBridge({}, async (bridge) => {
    await bridge.send({ openCoveSidebar: true, taskId: 't-2', filterViewId: '' })
    bridge.settle()
    assert.deepEqual(bridge.revealedSelections.at(-1), { sessionId: 'new-session', taskId: 't-2', filterViewId: '' })
  })
})

test('明确恢复失败：显示原错误且不切换会话', async () => {
  await withBridge({ resumeError: '未找到原会话记录' }, async (bridge) => {
    await bridge.send({ openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [])
    assert.equal(bridge.replies[0].ok, false)
    assert.equal(bridge.replies[0].reason, '未找到原会话记录')
  })
})

test('完成 → 直接打开目标 → 核验选择后再归档，不覆盖手动切换', async () => {
  const completion = { ok: true, archiveDeferred: true, archived: false, sessionId: 'old-session' }
  const message = { type: 'dsh-cove-task:complete-current', taskId: 't1', sessionId: 'old-session', nextSessionId: 'next-session' }
  for (const selectionAfterComplete of ['', 'another-session']) {
    await withBridge({ completion, selectionAfterComplete }, async (bridge) => {
      await bridge.send(message)
      assert.deepEqual(bridge.posts[0], ['/dsh-cove-task/api/tasks/complete', { taskId: 't1', deferArchiveFor: 'old-session' }])
      assert.equal(bridge.replies[0].ok, true)
      assert.deepEqual(bridge.calls.filter(([kind]) => kind === 'session'), selectionAfterComplete ? [] : [['session', 'next-session']])
      assert.equal(bridge.posts.length, selectionAfterComplete ? 1 : 2, '核验前不能归档')
      bridge.settle()
      if (selectionAfterComplete) assert.equal(bridge.posts.length, 1)
      else assert.deepEqual(bridge.posts[2], ['/dsh-cove-task/api/tasks/archive-completed-session', { taskId: 't1', sessionId: 'old-session' }])
    })
  }
  for (const failure of [{ resumeError: '会话不可用' }, { selectedSession: 'wrong-session' }]) {
    await withBridge({ completion, ...failure }, async (bridge) => {
      await bridge.send(message)
      bridge.settle()
      assert.equal(bridge.posts.length, 2, '目标加载或切换失败时不归档')
      assert.equal(bridge.replies.at(-1).ok, false)
    })
  }
})

test('没有相邻任务时打开 Cove 主页；完成失败时不导航', async () => {
  const message = { type: 'dsh-cove-task:complete-current', taskId: 't1', sessionId: 'old-session' }
  await withBridge({ completion: { ok: true, archived: true, sessionId: 'old-session' } }, async (bridge) => {
    await bridge.send(message)
    assert.deepEqual(bridge.calls, [['tab', 'cove-page']])
  })
  await withBridge({ completion: { ok: false, error: '写入失败' } }, async (bridge) => {
    await bridge.send({ ...message, nextSessionId: 'next-session' })
    assert.equal(bridge.replies[0].error, '写入失败')
    assert.equal(bridge.posts.length, 1)
    assert.deepEqual(bridge.calls, [])
  })
})

test('ordinary navigation and non-boolean opt-ins leave the sidebar alone', async () => {
  for (const value of [undefined, false, 'true', 1]) {
    await withBridge({}, async (bridge) => {
      await bridge.send({ openCoveSidebar: value })
      assert.deepEqual(bridge.calls, [['session', 'new-session']])
      bridge.settle()
      assert.equal(bridge.replies[0].ok, true)
    })
  }
})

test('optional sidebar absence, missing method, or thrown open preserves navigation receipt', async () => {
  for (const sidebar of [null, {}, { openTab() { throw new Error('sidebar failed') } }]) {
    await withBridge({ sidebar }, async (bridge) => {
      await bridge.send({ openCoveSidebar: true })
      assert.deepEqual(bridge.calls, [['session', 'new-session']])
      bridge.settle()
      assert.equal(bridge.replies[0].ok, true)
    })
  }
})

test('failed session open never opens the sidebar and reports the failure', async () => {
  await withBridge({ openError: 'session failed' }, async (bridge) => {
    await bridge.send({ openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [['session', 'new-session']])
    assert.equal(bridge.replies[0].ok, false)
    assert.equal(bridge.replies[0].reason, 'session failed')
  })
})

test('session verification still reports a selection mismatch', async () => {
  await withBridge({ selectedSession: 'wrong-session' }, async (bridge) => {
    await bridge.send({ openCoveSidebar: true })
    bridge.settle()
    assert.equal(bridge.replies[0].ok, false)
    assert.match(bridge.replies[0].reason, /wrong-session/)
    assert.equal(bridge.calls.length, 2, '切错了就不再亮页签')
  })
})

test('cross-origin and empty-session messages trigger no navigation or reveal', async () => {
  await withBridge({}, async (bridge) => {
    await bridge.send({ openCoveSidebar: true }, 'https://other.example')
    await bridge.send({ sessionId: '', openCoveSidebar: true })
    assert.deepEqual(bridge.calls, [])
    assert.deepEqual(bridge.replies, [])
    assert.deepEqual(bridge.posts, [], '没会话就没有加载请求')
  })
})
