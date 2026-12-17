import assert from 'node:assert/strict'
import { LarkAdapter } from '../larkAdapter.js'

assert.equal(LarkAdapter.taskStatusFromRemote({ completed_at: '1700000000000', status: 'todo' }), 'completed')
assert.equal(LarkAdapter.taskStatusFromRemote({ completed_at: '0', status: 'done' }), 'completed')
assert.equal(LarkAdapter.taskStatusFromRemote({ completed_at: '0', status: 'in_progress' }), 'in_progress')
assert.equal(LarkAdapter.taskStatusFromRemote({ completed_at: '0', status: 'todo' }), 'todo')
assert.equal(LarkAdapter.taskStatusFromRemote({ completed_at: '0', status: 'unknown_remote_state' }), 'todo')
assert.equal(LarkAdapter.taskStatusFromRemote(null), 'todo')

console.log('LARK_ADAPTER_OK')
