import assert from 'node:assert/strict'
import { createStateStore } from '../src/client/stateStore.js'

const store = createStateStore()
let calls = 0
const unsubscribe = store.subscribe(() => { calls += 1 })
const first = store.update({ host: { sessionId: 's-1', workspace: { id: 'w-1', path: '/repo' } } })
assert.equal(first.revision, 1)
assert.deepEqual(first.host, { sessionId: 's-1', workspace: { id: 'w-1', path: '/repo' } })
assert.equal(calls, 1)
assert.equal(store.update({ host: { sessionId: 's-1', workspace: { id: 'w-1', path: '/repo' } } }), first)
assert.equal(calls, 1, 'identical updates do not fan out')
const second = store.update({ selection: { sessionId: 's-1', taskId: 't-1', filterViewId: 'qviz' } })
assert.equal(second.revision, 2)
assert.equal(second.selection.taskId, 't-1')
store.update({ sessions: { 's-1': { running: true, unread: true } } })
assert.deepEqual(store.getSnapshot().sessions['s-1'], { running: true, unread: true })
unsubscribe()
store.update({ selection: { taskId: '', filterViewId: '' } })
assert.equal(calls, 3)
console.log('STATE_STORE_OK')
