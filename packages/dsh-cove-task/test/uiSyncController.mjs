import assert from 'node:assert/strict'
import { createStateStore } from '../src/client/stateStore.js'
import { createUi } from '../src/client/ui.js'
import { notifySharedChange } from '../src/client/changeSync.js'

const original = { window: globalThis.window, document: globalThis.document, EventSource: globalThis.EventSource }
const sources = []
let overviewReads = 0
let revision = 'r1'
class FakeEventSource {
  constructor(url) { this.url = url; this.listeners = {}; this.closed = false; sources.push(this) }
  addEventListener(name, listener) { this.listeners[name] = listener }
  close() { this.closed = true }
}
const window = Object.assign(new EventTarget(), { CustomEvent, localStorage: { setItem() {} } })
const document = Object.assign(new EventTarget(), { hidden: false, baseURI: 'https://example.test/' })
globalThis.window = window
globalThis.document = document
globalThis.EventSource = FakeEventSource

try {
  const stateStore = createStateStore()
  const api = {
    async overview() { overviewReads += 1; return { ok: true, revision, tasks: [{ id: 't' + overviewReads }] } },
    async revision() { return revision },
  }
  const ui = createUi({ React: { createElement() {} }, api, stateStore, pollMs: 60000 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(overviewReads, 1, 'controller takes one initial snapshot')
  assert.equal(stateStore.getSnapshot().overview.data.tasks[0].id, 't1')
  assert.equal(sources.length, 1, 'one activity stream per UI owner')
  assert.equal(sources[0].url, 'https://example.test/dsh-cove-task/api/sessions/activity')

  revision = 'r2'
  notifySharedChange('/api/tasks/status', { ok: true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(overviewReads, 2, 'one committed shared write is handled by the controller')
  assert.equal(stateStore.getSnapshot().overview.data.tasks[0].id, 't2')

  sources[0].listeners.activity({ data: JSON.stringify({ sessions: [{ id: 's1', alive: true, phase: 'running', turn: 2, unread: false }] }) })
  assert.equal(stateStore.getSnapshot().sessionActivity.s1.phase, 'running')
  sources[0].listeners.activity({ data: '不是 JSON' })
  assert.equal(stateStore.getSnapshot().sessionActivity.s1.phase, 'running', 'bad frames keep the last good snapshot')
  sources[0].listeners.error()
  assert.equal(Object.keys(stateStore.getSnapshot().sessionActivity).length, 0, 'disconnect falls back to the task snapshot')
  ui.dispose()
  assert.equal(sources[0].closed, true, 'dispose closes the single activity stream')
  console.log('UI_SYNC_CONTROLLER_OK')
} finally {
  if (original.window === undefined) delete globalThis.window
  else globalThis.window = original.window
  if (original.document === undefined) delete globalThis.document
  else globalThis.document = original.document
  if (original.EventSource === undefined) delete globalThis.EventSource
  else globalThis.EventSource = original.EventSource
}
